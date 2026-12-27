package games.paperballoon.tinytrack

import android.content.Context
import android.content.SharedPreferences
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import androidx.compose.ui.geometry.Rect
import org.json.JSONArray
import org.json.JSONObject
import kotlin.random.Random

/**
 * The one object that owns the game on this platform: it boots the engine, wires
 * the four systems (display, net, audio, assets) to each other, and performs what
 * C++ decided.
 *
 * It is the Kotlin counterpart of `public/display/main.js`, minus everything that
 * file no longer decides. The screen rules, the seat grid, the readiness rule, the
 * race orchestration, the pause arbitration and the results board are all
 * `libttp-runtime`; what is left here is boot order, timers, and turning an answer
 * into a [GameState] property or an ABI call.
 *
 * **If you find yourself writing an `if` about the game in this file, check
 * `ttp_ui.h` first.** The rule is not stylistic: a rule written here is a rule the
 * web and tvOS shells have to find and reimplement, and one written in C++ is
 * covered by a corpus on four legs.
 *
 * The tvOS twin is four files (`GameCoordinator` plus `+Lobby`, `+Net`, `+Race`
 * extensions); Kotlin has no cross-file extension of private state, so this is
 * one class with the same four section markers.
 */
class GameCoordinator(
    context: Context,
    /** The 3D surface. Built by the Activity, because only it owns a view tree. */
    surfaceView: android.view.SurfaceView,
    baseUrl: String = GameProtocol.DEFAULT_BASE_URL,
) {

    companion object {
        private const val TAG = "ttp"

        /** `localStorage`'s key on the web (`main.js`'s LAST_TRACK_KEY). */
        private const val LAST_TRACK_KEY = "tinytrack_last_track"

        /** Where the couch's progression blob persists (localStorage's peer). */
        private const val PROGRESS_KEY = "ttpProgress"

        /** `localStorage`'s key on the web (`display/audio/bus.js`'s MUTED_KEY). */
        private const val MUTED_KEY = "tinytrack_sound_muted_v1"
        private const val HALF_RATE_KEY = "tinytrack_half_rate"

        private const val PREFS = "tinytrack"
    }

    val state = GameState()

    // -- systems -------------------------------------------------------------

    val proto: GameProtocol
    val display: DisplayHost
    val net: PartyNet
    val audio: AudioDevice
    val assets: AssetStore

    /**
     * The Paper Balloon LAN room record (CONTRACT §8). Driven by [syncAdvertisement],
     * plus the direct withdraw in [release] — which may run without a [suspend]
     * before it, so it cannot go through the sync.
     */
    private val advertiser: RoomAdvertiser
    val lobbyDemo = LobbyDemo()
    private val prefs: SharedPreferences =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private val main = Handler(Looper.getMainLooper())

    private val performer: RaceFlowPerformer by lazy { RaceFlowPerformer(this) }

    // -- shell state the model threads but does not hold ---------------------

    /** Which reconnect cards actually attached, so the diff has a previous. */
    private val shownReconnectIds = LinkedHashSet<EngineId>()

    /**
     * The cars in the scene, roster order. Every write re-dresses the name tags,
     * which is what keeps a rename or a re-pick on them without a frame-path read.
     */
    var sceneCars: List<SceneCar> = emptyList()
        set(value) {
            field = value
            display.nameTags?.setField(value)
            state.carLooks = value.associate { it.id.json to lookOf(it) }
        }

    private fun lookOf(car: SceneCar) = state.look(car.carIndex, car.colorIndex, car.skinIndex)

    /** The claim URL each reconnecting seat's card shows. Composed in C++. */
    private val reconnectUrls = HashMap<EngineId, String>()

    var sessionHandle = 0
        private set
    var autoPaused = false
    var raceEnded = false

    /** Did the scene build a launch asked for land? The countdown gate's one
     *  shell-side fact — see [rebuildScene], which owns it. */
    private var sceneBuildOk = true

    /** The cup's next circuit, from the moment [prepareNext] claims it under the settled
     *  results board until that board is left; null otherwise. */
    private var preparedTrack: String? = null

    /** The launch effects a scene build stands between (`ttp_race.h`'s countdown
     *  gate): the held-back `start-countdown` paired with the moment the walk
     *  ran, which is what the rule's backstop is measured from. */
    private var pendingCountdown: Pair<JSONArray, Double>? = null

    // Keep the HUD stable across finish batches and suppress live
    // effects until the final event drain has delivered the board.
    private var fastForwarding = false

    /**
     * THE FLAG FIRES ONCE. The race runs on through the flourish, so `racing` and
     * humans-all-done are both still true on every poll inside it — without this
     * the arm re-fires six times a second and leaves stale callbacks that then
     * freeze the NEXT race.
     */
    private var flourishing = false

    /**
     * Whether any CONTROL has actually reached a car this session, and whether the
     * first failure has been reported. Both reset with the session — see the
     * `ttp_process_input` answer at the CONTROL short-circuit.
     */
    private var inputProven = false
    private var inputReported = false

    /**
     * Whether the app is off screen with its party wound up. Guards [suspend] and
     * [resume] against running twice.
     */
    private var suspended = false

    /** The window's FLAG_KEEP_SCREEN_ON, which only the Activity can set ([syncKeepAwake]). */
    var onKeepAwake: ((Boolean) -> Unit)? = null
    private var keptAwake = false

    /**
     * The circuit the next race builds and the current scene shows. Held here
     * rather than read back from the display, because the pick exists before a
     * scene does (the lobby names a track, then stages it).
     */
    var trackId = ""
        private set
    /** The circuit the lobby picture is showing. The race still launches [trackId]. */
    private var previewTrackId = ""
    /** Which entry of the preview card is on screen. */
    private var previewIndex = 0
    /** How long the lobby has shown the preview circuit ([rotatePreview]). */
    private var previewShownMs = 0.0

    /** The catalogue by track id, as [GameState.track] spells one. Read once, at boot. */
    private var tracks: Map<String, GameState.Track> = emptyMap()

    /** Laps per race — the manifest's TOTAL_LAPS, assigned at boot. */
    private var laps = 3

    /** The finish flourish: the hold between the flag and the results board. */
    private var resultsTask: Runnable? = null
    private var intermissionTask: Runnable? = null
    private var resultsDue = 0.0

    init {
        assets = AssetStore(context.assets)
        proto = GameProtocol.load(baseUrl)
        display = DisplayHost(surfaceView, proto.maxPlayers)
        // Where blobs kept between runs live. Constructed here because it needs
        // a Context and the display does not have one. Scenarios get none: a
        // screenshot harness must photograph what a build produces, not what a
        // previous run left on disk.
        if (!Scenarios.active) display.blobs = BlobStore(context)
        net = PartyNet(proto, RelaySocket(), context)
        advertiser = RoomAdvertiser(context)
        audio = AudioDevice(context.assets, baseUrl)
        ItemIcon.attach(context.assets)
        PitArt.attach(context.resources)
        // THE COVER, BEFORE THE FIRST COMPOSITION. Compose draws before `boot()`
        // runs — boot() needs a surface, which is a posted turn and then seconds
        // of engine away — so a cover raised by boot()'s own `show(LOBBY)` would
        // arrive long after the frames it is meant to hide.
        //
        // NAMED, not [refreshCover]. That reads `state.screen`, which is still the
        // model's root here — and WELCOME is exactly the board `coverFor` exempts,
        // so asking through it answers "none" and the cover never raises. The
        // board these frames actually show is the lobby (boot() goes straight
        // there). The answer is still the model's; only the question is ours.
        // tvOS asks the identical question in its own init, for the same reason.
        state.cover = TtpJson.str(Ttp.ttp_ui_cover(TtpJson.arg("lobby"), 0)) ?: "boot"
    }

    /** Post to the main looper — the `deferred` arm of `refresh-auto-pause`. */
    fun post(block: () -> Unit) { main.post(block) }

    /**
     * A `ttp_*` call that reported failure, with the ENGINE's reason.
     *
     * `ttp_last_error()` carries why the last instrumented call refused. Composing
     * a message here instead would be guessing: "configure failed" cannot say
     * whether the JSON was malformed or a field was missing, because this side was
     * never told. A TV has no console, so this goes to `lastError`, which logs.
     */
    private fun requireOK(ok: Boolean, what: String): Boolean {
        if (ok) return true
        val why = TtpJson.strOrEmpty(Ttp.ttp_last_error())
        state.fail(if (why.isEmpty()) "$what (the engine gave no reason)" else "$what: $why")
        return false
    }

    // -- boot ----------------------------------------------------------------

    /**
     * There is a display again. Idempotent, and called on EVERY surface create:
     * the first fire boots, every later one re-provisions the materials and
     * rebuilds the scene. [DisplayHost.onSurfaceReady] keeps the full
     * destroyed-surface story.
     */
    fun displayReady() {
        try {
            // BEFORE any build. `buildScene` reads the materials out of the asset
            // map as it goes, and one that arrives afterwards is a material for the
            // next scene.
            // The asset map is fresh, and so is the renderer's bake — a
            // destroyed surface took both. Nothing on this side has to be told:
            // the memo [SceneStaging.materials] clears is the only mirror left,
            // and the bake's residency is answered by the engine that holds it.
            SceneStaging.materials(display, assets)
        } catch (e: Exception) {
            state.fail("materials: ${e.message}")
        }
        // The debug knobs BEFORE the first build, not at the frame loop's first
        // slow tick after it: a scale pin or a mask set before launch (a
        // sweep's `debug.ttp.*`) is then in force from the scene's first frame.
        // (The renderer re-tags the feature layers after every build, so the
        // mask reaching an empty scene here is not lost.)
        PerfDebug.poll(display)
        state.backend = if (display.usingVulkan) "Vulkan" else "OpenGL"
        if (!booted) {
            booted = true
            boot()
        } else {
            // Home took the lobby's preview with the old surface.
            refreshBackdrop()
            if (state.screen == GameState.Screen.RACE && !state.boardUp && Scenarios.coversScenes) {
                display.raiseCover(restoringRace = true)
            }
            rebuildScene()
            // No frame was drawn meanwhile, so a held countdown waits from here.
            pendingCountdown = pendingCountdown?.let { it.first to nowMs() }
            rearmTimers()
        }
    }

    private var booted = false

    /**
     * The boot order is `ttp_race.h` / `ttp_ui.h`'s, not a preference. Configure
     * before you ask, and read the catalogue back rather than shipping a copy of
     * it: `ttp_ui_configure` with no `cups`/`catalog` installs the world this BUILD
     * ships, so the track names and the cup list come out of the engine that
     * already holds them.
     */
    fun boot() {
        // The manifest's, not a constant of ours: TOTAL_LAPS is a number two layers
        // share, and re-declaring it here is the drift the manifest rule stops.
        laps = proto.totalLaps

        // The two field sizes, and nothing else: passing no catalogue is what asks
        // for the shipped one.
        //
        // CHECKED, not discarded. On tvOS these ran as `_ = …` and a boot with a
        // malformed payload carried on into a game with no catalogue, no field
        // rules and no chooser — every symptom of which appears somewhere else.
        requireOK(
            Ttp.ttp_ui_configure(TtpJson.arg(JSONObject()
                .put("maxPlayers", proto.maxPlayers)
                .put("carCount", proto.carModels.size).toString())) != 0,
            "configuring the UI model")

        // The couch's progression record, BEFORE the catalogue is read: stars, the
        // Playroom lock and the unlock counts come out stamped on it. The shell
        // persists the blob and decides nothing about it — nothing stored loads a
        // fresh couch.
        Ttp.ttp_ui_progress_load(TtpJson.arg(prefs.getString(PROGRESS_KEY, null)), 0)
        val catalogue = TtpJson.obj(Ttp.ttp_ui_catalogue_json())

        // The seat card's thumbnail lookup table. From the manifest, held once.
        state.carModels = proto.carModels
        refreshCupShelf()
        val cupNames = state.cups.associate { it.id to it.name }
        val catalog = catalogue.optJSONArray("catalog") ?: JSONArray()
        tracks = (0 until catalog.length()).mapNotNull { catalog.optJSONObject(it) }.associate {
            val id = it.getString("id")
            id to GameState.Track(id, it.getString("name"), cupNames[TtpJson.optStr(it, "cup")])
        }

        // No `personas` key: absent asks for libttp-sim's own table (the single
        // source), so boot hands over nothing it read back.
        requireOK(
            Ttp.ttp_race_configure(TtpJson.arg(JSONObject()
                .put("fieldSize", proto.fieldSize)
                .put("carCount", proto.carModels.size)
                .put("colorCount", proto.carColors.size)
                .put("aiPrefix", "ai-")
                .put("carStats", proto.carStats)
                .put("cups", catalogue.optJSONArray("cups") ?: JSONArray())
                .toString())) != 0,
            "configuring the race layer")

        // The boot proof the web shell runs at load: every op the race walks can
        // emit has a performer arm (a race answer may also carry net-vocabulary
        // ops, which fall through to PartyNet's switch). A port that grew a new op
        // fails HERE instead of dropping a step mid-race.
        val ops = TtpJson.strings(Ttp.ttp_race_effect_ops_json())
        val unperformable = ops.filter { it !in RaceFlowPerformer.PERFORMABLE }
        if (unperformable.isNotEmpty()) {
            requireOK(false, "race effect ops with no performer: ${unperformable.joinToString(", ")}")
        }

        // The same proof over the NET vocabulary, which ttp_net.h asks for by name.
        val netOps = TtpJson.strings(Ttp.ttp_net_effect_ops_json())
        val netMissing = netOps.filter { it !in PartyNet.PERFORMABLE }
        if (netMissing.isNotEmpty()) {
            requireOK(false, "net effect ops with no performer: ${netMissing.joinToString(", ")}")
        }

        // The chooser payload the phones pick from. Set ONCE, and rides the LOBBY
        // snapshot only.
        //
        // ITS SHAPE IS A WIRE CONTRACT WITH THE PHONE, AND NOTHING HERE CHECKS IT.
        // `ttp_net_configure` takes this blob OPAQUELY, so a wrong key name travels
        // the whole way to the handset with no error at any layer. It is not in the
        // protocol manifest, no corpus covers it, and `abi_check` cannot see it
        // either. The ONLY reader is `public/controller/main.js`, and phones stay
        // on that JS controller on all three TV platforms, so its field names are
        // the specification:
        //
        //   cars   [{id, name, stats:{accel,vmax,turn,mass}}]
        //   tracks [{id, name, svg, cup, cupName, cupDifficulty}]  (C++'s, whole)
        //
        // The tvOS shell shipped `cars` as bare model-id STRINGS and spelled the
        // packed map `p` and the difficulty `level`, which is why a scanned phone
        // drew a car picker with no images, a track list with no maps and no cup
        // selector at all. Four symptoms, one shape.
        setChooser()

        // THE CAMERA RIG FOR A SURFACE WITH NO CELLS, pushed once and never again:
        // with cells the renderer runs a chase cam per cell and this is ignored,
        // without them it is the whole picture. TTP_CAM_COVERAGE is the lobby's
        // cuts between the race's battles and chases on single cars. Pushed
        // even though it is the ABI's default: a preview held motionless looks
        // exactly like a correct render of a track, which is why nobody spotted
        // the tvOS lobby preview was a photograph for the whole of the port.
        display.camera(5 /* TTP_CAM_COVERAGE */)

        // The mute is REMEMBERED, like the web's, and is applied before the first
        // sound can play. Same key, same meaning, different store. An emulator
        // plays through the developer's Mac, so there it starts muted until
        // someone unmutes (a stored choice outranks this default).
        // Gallery launches have no host phone. Silence them without changing the saved setting.
        audio.muted = Scenarios.active || prefs.getBoolean(MUTED_KEY, Build.HARDWARE == "ranchu")
        audio.start()
        // The host's Performance/Quality choice, remembered like the mute (the web's
        // key). A scenario starts at full rate, as the web's test surfaces do.
        halfRate = !Scenarios.active && prefs.getBoolean(HALF_RATE_KEY, false)
        display.halfRate(halfRate)
        wireNet()

        // THE RELAY IS THE ONE THING A SCENARIO MUST NOT HAVE, and this is the only
        // line that opens it. With a live room the 1 Hz liveness sweep sees four
        // scripted players who never ping and drops them one by one, so every race
        // photograph is of an emptying field — and seating a fake party is safe in
        // the first place ONLY because the liveness timer starts on a created/joined
        // walk that never runs. tvOS gates the same line for the same reason.
        //
        // DIALLED BEFORE THE PREVIEW BUILDS, so the TLS handshake runs on OkHttp's
        // threads under that long main-thread stretch instead of after it. Nothing
        // it answers can land early: every socket callback is posted to main, and
        // this whole boot is one turn of it.
        if (!Scenarios.active) net.start()

        // The room warms eagerly, and on THIS platform there is no board in front
        // of it: the app opens on the lobby. The web's welcome screen is not a
        // design element, it is a BROWSER WORKAROUND — the NEW GAME press is the
        // gesture that unlocks an AudioContext and enters fullscreen, neither of
        // which a TV app needs.
        //
        // THE SCREEN FIRST, then the preview. `previewLastCircuit` ends by asking
        // the attract demo to stand up, and the demo only runs while the lobby is
        // the current screen — previewing before `show` leaves the backdrop lifted
        // and NO scene ever builds behind it.
        show(GameState.Screen.LOBBY)
        previewLastCircuit()

        if (Scenarios.active) Scenarios.standUp(this)
    }

    /**
     * Back to no scene on the surface and no circuit previewed.
     *
     * The boot state before [previewLastCircuit] runs, which no other road returns
     * to — and it is the only condition under which the lobby's window shows its
     * photograph, so it is the only way to photograph that. `release()` stops the
     * renderer drawing the scene a previous boot left.
     */
    fun releaseScene() {
        trackId = ""
        previewTrackId = ""
        previewIndex = 0
        previewShownMs = 0.0
        display.release()
        refreshTrack()
        refreshBackdrop()
    }

    /**
     * What the lobby shows before anybody has picked anything: the last party's
     * circuit, previewed under the attract race from the first frame.
     *
     * A PREVIEW, NEVER A PICK — the web's boot-time attract exactly: the room pick
     * stays null, so Start stays gated until the host's phone picks. The fallback
     * is the catalogue's first track (the easy cup's race 1).
     */
    private fun previewLastCircuit() {
        val catalog = TtpJson.obj(Ttp.ttp_ui_catalogue_json()).optJSONArray("catalog")
            ?: return
        val ids = (0 until catalog.length())
            .mapNotNull { catalog.optJSONObject(it)?.optString("id")?.ifEmpty { null } }
        if (ids.isEmpty()) return
        val last = prefs.getString(LAST_TRACK_KEY, null)
        setTrack(if (last != null && ids.contains(last)) last else ids[0])
        syncLobbyAudio()
        refreshLobby()
    }

    /**
     * The chooser's `progress` key, `boot.js progressChooser`'s shape: the per-cup
     * stars and locks the phones' picker draws, and the star total. Composition only —
     * every number was derived inside the engine, off the stamped catalogue.
     */
    private fun progressChooser(): JSONObject {
        val catalogue = TtpJson.obj(Ttp.ttp_ui_catalogue_json())
        val cups = catalogue.optJSONArray("cups") ?: JSONArray()
        val out = JSONArray()
        for (i in 0 until cups.length()) {
            val c = cups.optJSONObject(i) ?: continue
            val e = JSONObject()
                .put("id", c.optString("id"))
                .put("stars", c.optInt("stars"))
                .put("locked", c.optBoolean("locked"))
            if (c.optBoolean("locked")) {
                e.put("unlockDone", c.optInt("unlockDone"))
                e.put("unlockNeed", c.optInt("unlockNeed"))
            }
            out.put(e)
        }
        return JSONObject().put("cups", out).put("stars", catalogue.optJSONObject("stars") ?: JSONObject())
    }

    private fun setChooser() {
        requireOK(
            Ttp.ttp_net_configure(TtpJson.arg(JSONObject()
                .put("cars", chooserCars())
                .put("colors", JSONArray(proto.carColors))
                .put("skins", proto.carSkins)
                // The track list, packed maps and cup fields included, is the
                // engine's: baked beside the track defs, so nothing is built here.
                .put("tracks", TtpJson.arr(Ttp.ttp_ui_chooser_tracks_json()))
                .put("progress", progressChooser())
                .toString())) != 0,
            "configuring the chooser payload")
    }

    /**
     * The display's mute, flipped by the host phone's Sound row (`set-sound`).
     *
     * ONE STATE, and the phones learn it the same way they learn `paused`: the
     * republish puts it on the snapshot as `soundOn`, so the host's switch shows
     * what the television is actually doing and a phone that joins later agrees.
     * A TV has no corner for the web's mute button (see `MainActivity.onKeyDown`
     * for the same argument about the pause button), so the phone is this
     * platform's only flipper — which makes the echo the whole of the feedback.
     */
    fun setSoundOn(on: Boolean) {
        // NO CHANGE, NO REPUBLISH. A phone re-sends its switch state freely and
        // the snapshot is the biggest object on the wire; the web guards the
        // same way at the same point (`main.js` setSoundOn).
        if (audio.muted != on) return
        audio.muted = !on
        prefs.edit().putBoolean(MUTED_KEY, !on).apply()
        net.publishSnapshot()
    }

    /**
     * The host phone's Graphics row (`set-frame-rate`): half the panel rate
     * for a sharper picture. The engine applies it and decides whether the row
     * is offered at all (the snapshot's `frameRate`, composed in C++); this
     * shell only remembers it, and republishes so the row shows the change.
     */
    private var halfRate = false

    fun setHalfRate(on: Boolean) {
        if (halfRate == on) return   // no change, no republish — as setSoundOn
        halfRate = on
        prefs.edit().putBoolean(HALF_RATE_KEY, on).apply()
        display.halfRate(on)
        net.publishSnapshot()
    }

    /**
     * `persist-progression`: the walk banked a finished cup's stars; the shell
     * writes the blob it was handed and recomposes the snapshot's progress chooser,
     * so the phones' pickers carry the new stars when the party is back in the
     * lobby.
     */
    fun persistProgression(progress: Any?) {
        if (progress != null && progress !== JSONObject.NULL && Scenarios.requested == null) {
            prefs.edit().putString(PROGRESS_KEY, progress.toString()).apply()
        }
        setChooser()
        // AND THE COUCH'S OWN SHELF. Publishing the new stars to four phones while
        // the television still shows the old ones is the shape of bug the ledger
        // warns about: the reward arc ends up existing only where nobody is looking.
        refreshCupShelf()
        net.publishSnapshot()
    }

    /**
     * Re-read the cups shelf off the catalogue.
     *
     * TWO CALLERS AND NO MORE, because there are exactly two moments the record can
     * move: boot, and the `persist-progression` performer above. Riding a render
     * would re-read a table that changes once a cup, on every roster twitch.
     */
    private fun refreshCupShelf() {
        val catalogue = TtpJson.obj(Ttp.ttp_ui_catalogue_json())
        val cups = catalogue.optJSONArray("cups") ?: JSONArray()
        val stars = catalogue.optJSONObject("stars")
        state.starsEarned = stars?.optInt("earned") ?: 0
        state.starsTotal = stars?.optInt("total") ?: 0
        state.cups.clear()
        for (i in 0 until cups.length()) {
            cups.optJSONObject(i)?.let { GameState.CupRow.from(it)?.let(state.cups::add) }
        }
    }

    /**
     * The chooser's car list, as the phone's picker reads it: an id to load the
     * image by, a name, and the four handling stats the picker bars show.
     *
     * The images are NOT bundled here and must not be — the controller loads them
     * by id from the web host it was itself served from, so this list carries
     * identifiers, never pixels.
     */
    private fun chooserCars(): JSONArray {
        val out = JSONArray()
        for ((i, id) in proto.carModels.withIndex()) {
            val s = proto.carStats.optJSONObject(i) ?: JSONObject()
            out.put(JSONObject()
                .put("id", id)
                .put("name", proto.carNames.getOrElse(i) { id })
                // Exactly these four. The manifest's CAR_STATS also carries the
                // collision half-extents, which are the SIM's business and mean
                // nothing on a picker bar.
                .put("stats", JSONObject()
                    .put("accel", s.optDouble("accel", 0.0))
                    .put("vmax", s.optDouble("vmax", 0.0))
                    .put("turn", s.optDouble("turn", 0.0))
                    .put("mass", s.optDouble("mass", 0.0))))
        }
        return out
    }

    // -- screens -------------------------------------------------------------

    /** The picked cup's music, or with no pick the picture's, so that picking the
     *  cup already on screen leaves the song alone. */
    private fun syncLobbyAudio(fadeOut: Boolean = false) {
        if (Scenarios.active) return
        val id = if (TtpJson.optStr(net.pick, "trackId") != null) trackId else previewTrackId
        audio.lobby(id.takeIf { !suspended && state.screen == GameState.Screen.LOBBY }, fadeOut)
    }

    fun show(screen: GameState.Screen) {
        if (state.screen == screen) return
        state.screen = screen
        syncLobbyAudio(fadeOut = screen == GameState.Screen.RACE)
        refreshTrack()
        refreshBackdrop()
        refreshCover()
        refreshLink()
    }

    /** The last `set-link` view, whether or not its overlay stands. */
    private var lastLink: GameState.LinkView? = null

    /** The connection overlay, on or off. WHERE it stands is `session.h`'s `link_overlay`,
     *  over the link, the screen and the roster. A scenario has no relay and dresses
     *  `state.link` itself. */
    private fun refreshLink() {
        if (Scenarios.active) return
        val on = Ttp.ttp_net_link_overlay(net.roomHandle,
            TtpJson.arg(state.screen.name.lowercase())) != 0
        state.link = if (on) lastLink else null
    }

    /** The lobby keeps its photograph until the current surface has a picture.
     *  A pick can precede that first frame, or arrive much later from a phone. */
    fun refreshBackdrop() {
        val racing = net.roomState != "lobby"
        state.sceneVisible = display.hasPainted &&
            state.screen != GameState.Screen.WELCOME && (trackId.isNotEmpty() || racing)
    }

    /**
     * The boot cover, and a DIFFERENT rule from the backdrop above rather than a
     * line inside it. This one is a function of the screen and of whether a frame
     * has been painted, and of nothing else — a pick cannot move it, which is why
     * it needs two triggers where the backdrop needs three.
     * `tests/backdrop-rule.test.js` reads that function as ONE expression and
     * fails on anything left over, which is how mixing the two was caught.
     *
     * `hasPainted` and not `hasScene`: a built scene is not a drawn one, and
     * lifting on the build is the flash the cover exists to remove.
     *
     * SCENARIOS ARE EXEMPT, the same veto the web's `_isTestMode` applies to its
     * own. A screenshot scenario dresses a board and deliberately has no scene
     * behind it, so the honest answer for it is "boot" — and every reference shot
     * in the gallery would become a picture of the splash.
     */
    fun refreshCover() {
        val was = state.cover
        state.cover = if (Scenarios.active) "none" else TtpJson.str(
            Ttp.ttp_ui_cover(TtpJson.arg(state.screen.name.lowercase()),
                             if (display.hasPainted) 1 else 0)) ?: "none"
        if (state.cover != was) Log.i(TAG, "cover $was -> ${state.cover}")
    }

    /**
     * The landing after the room itself died under us. [PartyNet] has already
     * self-healed into a fresh room by the time this runs; the display's job is the
     * boot landing again: the lobby previewing the remembered circuit, so the
     * attract demo stands up exactly as a launch would stand it up.
     */
    private fun landOnFreshLobby() {
        show(GameState.Screen.LOBBY)
        previewLastCircuit()
    }

    // -- app lifecycle -------------------------------------------------------

    /**
     * The app left the screen ([MainActivity.onStop]: Home, an app switch). A room
     * with a connected seat is KEPT — the socket detaches without `close_room`,
     * the link reads down, and a live race stays frozen by the auto-pause until
     * [resume] rejoins. An empty one ends ([PartyNet.shutdown]). The background
     * walk decides which; BACK ends the party on its own road ([endParty]).
     */
    fun suspend() {
        if (suspended) return
        suspended = true
        syncLobbyAudio()
        // THE LAN RECORD COMES DOWN FIRST. Nothing is watching the room until the
        // rejoin, and a record that outlives an ended one costs a player a tap
        // into a room that is already gone.
        syncAdvertisement()
        lobbyDemo.stop()
        holdTimers()
        // A scenario never started the net (see [boot]), so it has no
        // room to keep or end, and nothing to dial on the way back.
        if (!Scenarios.active) net.suspend()
        if (!net.roomKept) clearJoinTicket()
        // The mix goes with the frame loop: nothing will update a voice's level once
        // the Choreographer callback is gone, so a held one sounds forever. AFTER
        // the background walk, whose link-down freeze queues the music's pause:
        // this drain is the last one before the return, so it performs it.
        audio.suspend()
    }

    /**
     * BACK out of the lobby: the party ends HERE, explicitly. On API 31+ BACK at
     * the root moves the task to the back without finishing it, so the `onStop`
     * that follows cannot tell it from Home — and Home keeps the party.
     */
    fun endParty() = net.shutdown()

    /**
     * The process is going away for good — [MainActivity.onDestroy]. [suspend]
     * runs on every trip to the home screen and at most ends a PARTY; this
     * releases what outlives one.
     */
    fun release() {
        advertiser.withdraw()
        net.release()
        audio.release()
    }

    /**
     * The ticket comes down the moment its room is dead, not when the next one
     * warms. `onRoomReady` only ever OVERWRITES the three fields, and a TV wakes an
     * app by showing its last frame first — so without this, every wake advertises
     * the closed room's QR for as long as the fresh create takes, and a phone that
     * scans it lands on a terminal "Room not found".
     */
    private fun clearJoinTicket() {
        state.roomCode = ""
        state.joinUrl = ""
        state.joinQr = null
        syncAdvertisement()
    }

    /**
     * The LAN room record, resynced from the three roads that change whether this
     * room can be joined: the room warming, a roster movement, the ticket coming
     * down.
     *
     * THE ROOM CODE COMES FROM [net], NOT FROM [state]. `state.roomCode` is a
     * display field, and the screenshot harness writes "TEST" straight into it to
     * photograph a lobby — reading it here would put a fixture room on the air
     * during every gallery capture. The harness's fake room (`net.fakeRoom`)
     * does reach `net.roomCode` and the ticket, so a scenario withdraws outright.
     *
     * BUT THE TICKET MUST BE UP. `net.roomCode` also holds a crash-recovery code
     * the relay has not confirmed yet ([PartyNet.start] restores it, and [boot]
     * dials before the lobby's first roster render), and a dead one would put a
     * card on every launcher that lands on "Room not found". The join URL is
     * written only by `room-ready` and cleared with the ticket, so it gates; it
     * never supplies the code.
     *
     * A FULL ROOM IS WITHDRAWN, and republished when a slot frees. Full is the
     * relay's count, live phones: a dropped racer's reserved seat is one they come
     * back to through this very card. The launcher
     * does hide a full room when it resolves the code (it compares `clients`
     * against `maxClients`), but it only re-resolves when a record APPEARS — so
     * going quiet is what takes the stale card down promptly.
     *
     * [suspended] covers the background: the room may survive the wake, but
     * nothing is watching it until the rejoin, and a discovered join would land a
     * player in front of a dead display.
     */
    private fun syncAdvertisement() {
        val room = net.roomCode
        val seated = state.seats.count { !it.open && !it.off }
        if (suspended || Scenarios.active || room.isNullOrEmpty() || state.joinUrl.isEmpty()
            || seated >= proto.maxPlayers) {
            advertiser.withdraw()
            return
        }
        advertiser.advertise(room)
    }

    /**
     * The screen stays on while a party exists (`ttp_net_keep_awake`), and the
     * OS may dream over an empty lobby. A race is minutes of no input at all
     * from the TV's point of view — every button is on a phone — which is why
     * the flag exists; an attract loop nobody is watching is why it comes off.
     * Asked on every roster movement, performed only on a change.
     */
    private fun syncKeepAwake() {
        val on = Ttp.ttp_net_keep_awake(net.roomHandle) != 0
        if (on == keptAwake) return
        keptAwake = on
        onKeepAwake?.invoke(on)
    }

    /**
     * Back on screen. A kept room is rejoined and its race thaws on the relay's
     * `joined`; an ended one comes back fresh, and its race goes with it through
     * [PartyNet.onRoomGone] — as does a kept room that died while we were away.
     */
    fun resume() {
        if (!suspended) return
        suspended = false
        syncLobbyAudio()
        audio.resume()
        // If Home destroyed the surface, displayReady re-arms these instead.
        if (display.hasSurface) rearmTimers()
        if (!Scenarios.active) net.resume()
        refreshLobby()
    }

    // -- the race-flow entry points -------------------------------------------

    /**
     * The host pressed START. ONE walk: the go/no-go (room phase, scene, pick,
     * connected players — all read off the room handle in C++), the bag draws a
     * random pick needs, the cup series stood up behind the room, and the launch
     * effects. The launch builds its own field, so it only needs a live surface.
     * A failed preview must still let the host try to start.
     */
    fun startRace(countdownSeconds: Int? = null, forceItem: String? = null, seed: UInt? = null) {
        val d = TtpJson.obj(Ttp.ttp_race_start_live_json(
            net.roomHandle,
            if (display.hasSurface) 1 else 0,
            (seed ?: Random.nextInt().toUInt()).toDouble(),
            (countdownSeconds ?: proto.countdownSeconds).toDouble(),
            TtpJson.arg(forceItem), null))
        if (d.optString("action") != "launch") {
            // Same reason announceRoomReady logs: a TV has no console, and a
            // silently refused Start is indistinguishable from a dead button.
            Log.i(TAG, "start refused: ${d.opt("reason")}")
            return
        }
        run(d)
        armCountdown(d)
    }

    /**
     * Stand a race up with scripted players for [Scenarios].
     *
     * It is the SAME session the real race uses — a harness that faked the field
     * would photograph a screen the game cannot produce — and what it fabricates is
     * the pick, the seated players and the countdown. Stills skip the countdown.
     *
     * FAKE HUMANS, NOT AN EMPTY ROSTER. The launch gives a split-screen CELL to
     * human seats and none to the CPUs that top the grid up, so launching with
     * nobody seated produces a legal race rendered under ONE overview camera — a
     * pretty picture of the track, and not the screen the gallery is for. How many
     * is the harness's ([Scenarios] takes it from an intent extra); four is the 2x2
     * grid the web's `racing` card photographs.
     *
     * THE SEATS DRIVE THEMSELVES because [Scenarios] latches
     * `ttp_race_autopilot_players` before any of this — the launch is a real
     * launch, so an unsteered seat would pile into the first corner.
     *
     * THE PICK GOES ON FIRST, seats second, and the order is the walk's rule rather
     * than a preference: [PartyNet.applyPick] rides the null-sender road, which is
     * admitted only while the room has NO HOST, and the first seated player becomes
     * host. A pick applied after the seats is refused, and the refusal surfaces one
     * step later as `start refused: no-track` — i.e. as a photograph of the lobby
     * attract filed under the name of a race.
     *
     * PRESENCE IS FABRICATED WHERE IT LIVES. The live twins read the ROOM for who is
     * seated and who has dropped, so the scripted party is SEATED rather than
     * special-cased at each read; the tvOS shell tried the special case first, and
     * the post-GO auto-pause re-check walked straight past it, read an empty room as
     * a race with nobody in it, and returned every shot to the lobby.
     */
    fun startDemoRace(pick: JSONObject, forceItem: String?, humans: Int, seed: UInt? = null,
                      countdownSeconds: Int = 0) {
        net.applyPick(pick)
        // WHO the seats are is the engine's BENCH ROSTER (race_flow.h
        // benchPlayers), as on tvOS and the web preview: a car model carries its
        // stats, so a seat on its own model here raced a different race than the
        // same card on the other two platforms.
        val bench = TtpJson.obj(Ttp.ttp_race_bench_field_json(
            TtpJson.arg(TtpJson.optStr(pick, "trackId")), humans, 0.0))
        val rows = bench.optJSONArray("field") ?: JSONArray()
        var seat = 0
        for (r in 0 until rows.length()) {
            val row = rows.optJSONObject(r) ?: continue
            if (row.optBoolean("ai")) continue
            // A NUMERIC peer index, which is what a phone's seat really is —
            // `EngineId.string("1")` and `EngineId.number(1)` are two different
            // players to `ttp::parse_scalar_id`.
            val id = EngineId.number(++seat)
            Ttp.ttp_room_add_player(net.roomHandle, TtpJson.arg(id.json), TtpJson.arg(JSONObject()
                .put("name", TtpJson.optStr(row, "name") ?: "")
                .put("colorIndex", row.optInt("colorIndex", seat - 1))
                .put("carIndex", row.optInt("carIndex", seat - 1))
                .put("skinIndex", row.optInt("skinIndex"))
                .put("ready", seat > 1) // Match the guests' Ready badges in the tour lobby.
                .toString()))
        }
        // Seated straight onto the room, past every roster walk, so asked here: a
        // harness race (the bench, a long hold) must not dream either.
        syncKeepAwake()
        // THROUGH THE SAME WALK THE START BUTTON TAKES. Building a launch payload
        // here instead is how fifteen tvOS race screenshots looked perfect for a
        // build whose Start button had never once worked: the harness reached the
        // launch directly, so it photographed a countdown the only real road could
        // not produce.
        startRace(countdownSeconds = countdownSeconds, forceItem = forceItem, seed = seed)
    }

    /**
     * The cup chain: RESULTS straight into the next COUNTDOWN, with no lobby step
     * in between. ONE walk: verdict, the series advanced, the pick re-aimed at the
     * cup's next circuit (the net set-track tail merges into the answer) and the
     * launch — nothing sequenced here.
     *
     * THE WALK IS ASKED FIRST, and nothing is touched on "none": a second press, the
     * timer behind a press and a late phone all land here after the launch.
     */
    fun advanceSeriesRace() {
        val started = System.nanoTime()
        // The timer fires once. As at START, the launch builds the field even
        // if the previous race or the prepared circuit failed to build.
        val d = TtpJson.obj(Ttp.ttp_race_advance_live_json(
            net.roomHandle, if (display.hasSurface) 1 else 0,
            Random.nextInt().toUInt().toDouble(),
            proto.countdownSeconds.toDouble(), null, null))
        when (d.optString("action")) {
            "return-to-lobby" -> returnToLobby()   // everyone left mid-intermission
            "advance" -> {
                if (Scenarios.coversScenes) display.raiseCover()
                endPrepare("advance")
                run(d)
                armCountdown(d)
            }
            else -> Unit                            // "none"
        }
        logSlow("advance", started)
    }

    /**
     * Hold a launch's countdown until the scene it will be driven on has settled.
     * Both launch paths arm through here, so a chained cup race waits exactly as
     * a lobby start does.
     */
    private fun armCountdown(answer: JSONObject) {
        val effects = answer.optJSONArray("countdownEffects")
        pendingCountdown =
            if (effects == null || effects.length() == 0) null else effects to nowMs()
    }

    /**
     * Asked once a frame while a launch waits. True on the frame the countdown
     * actually starts, so the caller can skip the rest of that tick.
     *
     * The rule and everything it weighs are `ttp_race.h`'s: this side reports only
     * the fact it owns (did my build land) and its own clock. The frame evidence is
     * read inside, off the window this shell is already feeding, so a countdown can
     * never be gated on numbers the readout disagrees with.
     */
    private fun releaseCountdown(): Boolean {
        val waiting = pendingCountdown ?: return true
        // `measuring` is 1 unconditionally here: this shell feeds ttp_perf_sample
        // on every frame, with no automation or pinned-scale path that turns it
        // off (the web has both).
        // The race's pause is read off the handle inside: a paused launch stays
        // held, though this loop keeps framing under the board.
        if (Ttp.ttp_race_countdown_ready(sessionHandle, if (sceneBuildOk) 1 else 0, 1,
                                         nowMs() - waiting.second) == 0) return false
        pendingCountdown = null
        run(JSONObject().put("effects", waiting.first))
        return true
    }

    /** Whether the race is one of a series, whose points leaving it throws away. */
    fun inSeries(): Boolean =
        TtpJson.obj(Ttp.ttp_race_series_state_json(net.roomHandle)).length() > 0

    /**
     * Back to the lobby from anywhere. The executor cancels a running cup and
     * re-rolls a random pick's next preview from the room's bag.
     */
    fun returnToLobby() {
        val d = TtpJson.obj(Ttp.ttp_race_return_live_json(net.roomHandle))
        if (d.optString("action") != "return") return
        run(d)
    }

    /**
     * Pull a player's car out of the live race (a seat freed for good: the room
     * closing, or a peer the relay no longer knows). sessionHandle 0 is legal
     * (the no-car effects).
     */
    fun forfeit(id: EngineId) =
        run(TtpJson.obj(Ttp.ttp_race_forfeit_live_json(sessionHandle, TtpJson.arg(id.json))))

    /** The connection overlay's RECONNECT button. */
    fun reconnectLink() = net.reconnect()

    fun refreshAutoPause() {
        // The input, the consult gate, the synced participants read AND the effects
        // are one walk. `raceEnded` is the one input that stays: the results-overlay
        // latch, which no handle knows. Cheap on the lobby's roster renders: the
        // gate inside says no before anything is gathered.
        run(TtpJson.obj(Ttp.ttp_race_auto_pause_live_json(
            sessionHandle, net.roomHandle, if (raceEnded) 1 else 0)))
    }

    /**
     * Walk whatever the layer answered. Every entry point above funnels through
     * here so there is exactly one place effects are performed, in order.
     */
    fun run(answer: JSONObject) {
        performer.perform(answer.optJSONArray("effects") ?: JSONArray())
    }

    // -- the net edge ---------------------------------------------------------

    private fun wireNet() {
        net.onRoomReady = { code, url ->
            state.roomCode = code
            state.joinUrl = url
            state.joinQr = QRCode.bitmap(url)
            // A WARM ROOM MEANS WHATEVER WENT WRONG RECOVERED. Leaving a red error
            // on screen for a condition the app healed trains everyone to ignore
            // the one channel this app has for saying something is actually wrong.
            state.clearError()
            syncAdvertisement()
        }
        // The room died under us (the relay's 4001, a refused rejoin, or the
        // fresh room [resume] dials after an ended party). Its phones are gone,
        // so a race it was running goes first — a HUD over cars nobody can steer
        // is the alternative — then the fresh party's lobby.
        net.onRoomGone = {
            if (sessionHandle != 0) returnToLobby()
            clearJoinTicket()
            landOnFreshLobby()
        }
        net.onRosterChanged = { refreshLobby() }
        net.onRaceAbandoned = { returnToLobby() }
        // The display's OWN link (`set-link`): the ticket back to "Loading…" while it
        // is down, the overlay, and a re-ask of the auto-pause rule, which reads the
        // link through its own seam — a link that is down freezes a live race rather
        // than letting it run blind, and the relay's created/joined thaws it.
        net.onLink = { link ->
            lastLink = link
            if (link.state != "connected") clearJoinTicket()
            refreshLink()
            refreshAutoPause()
        }
        net.onControllerMessage = { from, msg -> handleControllerMessage(from, msg) }
        net.onPlayerWelcomed = { id -> relightItem(id); refreshLobby() }
        net.onPlayerLeave = { id ->
            if (sessionHandle != 0) forfeit(id)
            refreshLobby()
        }
        net.onPlayerRekey = { effects ->
            run(effects)
            if (state.boardUp) showResults()
        }
        net.onPlayerRenamed = { id, name -> renamePlayer(id, name) }
        net.onReconnectSeats = { seats -> applyReconnectCards(seats) }
        net.onTrackChange = { id ->
            // Remember every confirmed pick's resolved circuit: it is what the NEXT
            // party's lobby attracts on before anyone joins. The walk only ever
            // resolves catalogue tracks, so no membership check. A scenario's pinned
            // track is not a party's pick, so the harness leaves it unremembered.
            if (id.isNotEmpty() && !Scenarios.active) prefs.edit().putString(LAST_TRACK_KEY, id).apply()
            setTrack(id)
            syncLobbyAudio()
            refreshLobby()
        }
        net.onRenderLobbyPick = { refreshCupSlot(); syncLobbyAudio() }

        // What PartyNet needs FROM the game, as closures rather than a back
        // reference, so the transport half stays unable to reach the race half.
        net.sessionHandle = { sessionHandle }
        // Manual pause only: the silent auto-pause lifts on the reconnect itself.
        net.isPaused = { state.paused }
        // The display's mute, for the snapshot's `soundOn` — so the host phone's
        // Sound row shows the live state rather than guessing at it.
        net.isSoundOn = { !audio.muted }
        net.onNetError = { why -> state.fail(why) }

        lobbyDemo.room = { net.roomHandle }
        lobbyDemo.trackId = { previewTrackId.ifEmpty { trackId } }
        // THE ROSTER, THEN THE BIND. `onField` puts the attract grid into the scene
        // the renderer draws from; without it the demo races invisibly.
        lobbyDemo.onField = { field -> setDemoSceneCars(field) }
        lobbyDemo.onRedress = { field -> redressDemoSceneCars(field) }
        lobbyDemo.onSession = { handle -> display.bind(handle) }

        display.onFrame = { dt -> frame(dt) }
        display.onSlowTick = { slowTick() }
        // What [RootScreen] stands over the whole 3D besides the results board: the
        // display's link anywhere, an info page over the lobby, the pause overlay.
        display.covered = {
            state.link != null || state.infoPath.isNotEmpty()
                || (state.screen == GameState.Screen.RACE && state.paused)
        }
        // Once per surface. At launch the cover lifts on the same frame.
        // After Home the lobby may have only its photograph over the surface.
        display.onFirstPaint = { refreshBackdrop(); refreshCover() }
        display.boardUp = { state.boardUp }
        display.prepared = { preparedTrack != null }
        display.onCover = { lift ->
            // The race chrome appears as its cover goes, so it needs its cells now: the
            // poll may have to wait 160 ms for its next turn.
            if (lift == null) slowTick()
            state.coverLift = lift
        }
    }

    /**
     * The clock every walk and the audio mix are told about.
     *
     * MONOTONIC (`ttp_audio.h` says so at `ttp_audio_frame`), so an NTP
     * correction — routine shortly after a TV box boots — cannot step it. Not
     * `System.currentTimeMillis()`, which the tvOS twin uses and which would jump
     * the one-shot spacing gates, the race-event dating and every liveness
     * deadline at once. Safe to change wholesale because every value in this
     * domain originates here: `race_flow.cc` computes its intermission deadline
     * as `nowMs + intermissionMs` from the value this hands it, so the deadline
     * and the reading against it are always the same clock.
     */
    private fun nowMs(): Double = SystemClock.elapsedRealtime().toDouble()

    /**
     * One race frame. THREE crossings and no more: the sim tick, the event drain,
     * and the audio frame. Nothing about a car is serialized out.
     */
    private fun frame(dt: Double) {
        if (sessionHandle != 0) {
            // THE COUNTDOWN GATE. The grid is dressed, framed and painted by now;
            // "3, 2, 1" waits here until the scene has stopped assembling itself.
            // Skipping the update while it waits costs nothing — the countdown
            // holds the cars anyway, so this only extends the pose they were
            // already in. Nor does a race run on under a cover (the surface came back).
            if (state.stillUp || !releaseCountdown()) { audio.frame(nowMs()); return }
            // THE CURTAIN CALL: a finished race does not freeze behind its board.
            // Every car is home and drives its own victory lap, muted and raising
            // nothing, until the next race or the lobby takes the scene.
            if (raceEnded) {
                Ttp.ttp_coast(sessionHandle, dt * 1000)
            } else if (fastForwarding) {
                val started = System.nanoTime()
                val more = Ttp.ttp_fast_forward_batch(sessionHandle) != 0
                Ttp.ttp_coast(sessionHandle, dt * 1000)
                logSlow("finish batch", started)
                if (more) {
                    audio.drain()
                    return
                }
                drainRaceEvents()
                fastForwarding = false
            } else {
                Ttp.ttp_update(sessionHandle, dt * 1000)
                // Drained IMMEDIATELY after the update: the event queue is
                // per-handle and a second update would overwrite it.
                drainRaceEvents()
            }
        } else {
            lobbyDemo.step(dt)
            rotatePreview(dt)
        }
        audio.frame(nowMs())
    }

    /**
     * The frame's one drain. WHICH events do what is decided inside the engine off
     * the queued events and the two live handles.
     *
     * NOTHING RIDES BESIDE THE EFFECTS. `endRace`'s ranked board used to, as the
     * context the show-results / final broadcast-standings effects read; the walk
     * banks the cup points and composes and RETAINS the standings against it now,
     * so the rows never leave C++ and every effect here is self-contained.
     */
    private fun drainRaceEvents() {
        if (sessionHandle == 0) return
        val answer = Ttp.ttp_race_events_live_json(
            sessionHandle, net.roomHandle,
            if (audio.ready) 1 else 0, if (fastForwarding) 1 else 0,
            Ttp.ttp_race_intermission_ms(), nowMs())
        // Nothing fired, which is nearly every frame: performing an empty list
        // is a no-op, so skip the String and the JSONObject that would carry it.
        if (answer != null && answer.contentEquals(TtpJson.NO_EFFECTS)) return
        run(TtpJson.obj(answer))
    }

    /**
     * The ~6 Hz poll. Everything the DOM used to be written for per frame lives
     * here instead, and the finish check rides it rather than asking sixty times a
     * second whether anyone has crossed the line.
     */
    private fun slowTick() {
        // Not once the race has ended: the coasting field is no longer the
        // race, and a cut-off car crossing the line behind the board would
        // flip its cell to a finish card the board does not show.
        if (sessionHandle == 0 || state.screen != GameState.Screen.RACE || raceEnded || fastForwarding) return
        paintHUD(display.hud())
        pushItems()

        // A dropped racer is NOT forfeited here: their car and cell stay, with the
        // reconnect card, until the lobby frees the seat. The flourish's end
        // bounds the race, and the sim's DNF ladder resolves the car.
        val flow = TtpJson.obj(Ttp.ttp_ui_race_flow_live_json(sessionHandle, net.roomHandle))
        if (flow.optBoolean("allDone") && !raceEnded && !flourishing) {
            // THE FLAG — and the race does NOT stop here. Hold the sim's own end
            // open so the field keeps moving for the flourish (the cars that are
            // home drive themselves; Game's victory-lap autopilot), then let the
            // walk paint the cards and hand the phones the board. Without the
            // hold there is nothing to watch: when the last human is also the
            // last car, raceOver() is already true on this frame.
            val started = System.nanoTime()
            flourishing = true
            Ttp.ttp_hold_end(sessionHandle, 1)
            run(TtpJson.obj(Ttp.ttp_race_flag_live_json(sessionHandle, net.roomHandle)))
            logSlow("flag", started)
        }
    }

    // Keep the field moving while the frame loop resolves the
    // remaining bots in batches. Only the final batch drains the board.
    private fun endFlourish() {
        if (!flourishing || sessionHandle == 0 || Ttp.ttp_racing(sessionHandle) == 0) return
        flourishing = false
        Ttp.ttp_hold_end(sessionHandle, 0)
        audio.stopVoices()
        fastForwarding = true
    }

    /**
     * The race-end and cup-advance walks' answer to [PartyNet.reportInbound]: a
     * timer or the remote starts them, so no inbound frame's timing names the
     * stall. A phone's series-next is also timed there; the advance logs anyway,
     * so its every caller is covered from one site.
     */
    private fun logSlow(label: String, startedNs: Long) {
        val ms = (System.nanoTime() - startedNs) / 1_000_000.0
        if (ms < PartyNet.SLOW_INBOUND_MS) return
        Log.w(TAG, String.format(java.util.Locale.ROOT, "slow %s: %.1f ms", label, ms))
    }

    private fun paintHUD(slots: List<DisplayHost.HudSlot>) {
        // The cars that own a view, in the order they were named to
        // `ttp_display_cells` — so index i here is cell i there, and there is no
        // per-car cell NUMBER to look up because the model never sends one.
        val viewed = sceneCars.filter { it.cell }
        // The ABI answers FRACTIONS of the surface, so these scale by the
        // AUTHORED canvas — 1920 by the window's own aspect — and by nothing
        // the render scale can move. The buffer width used to be the divisor,
        // and it reached Compose by a road Compose could not watch — see
        // TtpTheme.toAuthored for what that cost.
        val authoredH = display.authoredHeight()
        val rects = display.cellRects().map { it.toAuthored(authoredH) }
        val roster = display.roster
        val cells = ArrayList<GameState.CellHUD>()
        var cardMask = 0

        for ((i, rect) in rects.withIndex()) {
            if (i >= viewed.size) break
            val car = viewed[i]
            val slot = slots.firstOrNull { roster.getOrNull(it.slot) == car.id }
            val reconnecting = shownReconnectIds.contains(car.id)
            val finished = slot?.finished ?: false
            // Either card: the mask is what tells the RENDERER to
            // drop that cell's steer bar — pushed before the frame draws, or the
            // bar shows for one frame under the card.
            if (finished || reconnecting) cardMask = cardMask or (1 shl i)

            val live = state.cells.getOrNull(i)?.live ?: GameState.CellLive()
            live.place = slot?.place ?: 0
            live.lap = slot?.lap ?: 0
            live.totalLaps = slot?.totalLaps ?: 0
            live.item = slot?.let { itemKey(it.item) }
            cells.add(GameState.CellHUD(
                index = i,
                car = car.id,
                rect = rect,
                name = car.name,
                colorIndex = car.colorIndex,
                look = lookOf(car),
                live = live,
                finished = finished,
                finishTime = slot?.finishTime,
                reconnecting = reconnecting,
                reconnectUrl = reconnectUrls[car.id],
            ))
        }
        display.cellCards(cardMask)
        // WRITE ONLY WHAT MOVED. `clear()` then `addAll()` is two structural changes
        // to a SnapshotStateList, so every reader of it — which is the whole race
        // chrome — was invalidated six times a second whether or not one field
        // differed. Measured on the Streamer with `atrace`: ~4.5 ms of recomposition
        // on the frame after each poll, p95 39 ms, on the thread the renderer draws
        // on. `CellHUD` is a data class, so "did anything move" is `!=`, and a poll
        // that changed nothing now writes nothing and recomposes nothing.
        if (state.cells.size != cells.size) {
            state.cells.clear()
            state.cells.addAll(cells)
        } else {
            for (i in cells.indices) {
                if (state.cells[i] != cells[i]) state.cells[i] = cells[i]
            }
        }
        val spare = display.spareRect()
        state.spare = spare?.let {
            Rect(it.left * AUTHORED_WIDTH, it.top * authoredH, it.right * AUTHORED_WIDTH, it.bottom * authoredH)
        }
        if (spare != null && display.stepMap(state.mapDots)) state.mapTick++
    }

    /**
     * Relight a (re)joining phone's held item, once.
     *
     * A phone recovers all its room and results state from the retained snapshot
     * replay, but the held ITEM is per-owner and rides its own message SENT ONLY ON
     * CHANGE — so without this a driver who reconnects mid-race sits there with a
     * dark USE button until their next pickup, holding an item they cannot see.
     *
     * The call stamps the session's own outbox, so the next push tick does not
     * repeat what this just said.
     */
    private fun relightItem(id: EngineId) {
        if (sessionHandle == 0) return
        val answer = TtpJson.strOrEmpty(
            Ttp.ttp_ui_welcome_item_live_json(sessionHandle, TtpJson.arg(id.json)))
        val value = try { JSONArray("[$answer]").opt(0) } catch (_: Throwable) { null }
            ?: JSONObject.NULL
        net.sendTo(id, JSONObject().put("type", proto.msgItem).put("item", value).toString())
    }

    /**
     * A held item crosses as a CODE, never a string. The table is DERIVED from
     * `ttp_item_id` rather than mirrored, so a new item cannot be half-added.
     */
    private fun itemKey(code: Int): String? =
        if (code < 1) null else TtpJson.str(Ttp.ttp_item_id(code))

    /**
     * The per-phone ITEM push. All of it is the model's — it reads the live session
     * itself AND the outbox of what each phone was last told, which it stamps as it
     * answers. This shell keeps no memory of any of it and only sends.
     *
     * The stamp therefore lands BEFORE the send, where this shell used to send
     * first: a `sendTo` that fails now leaves the phone unaware until that seat's
     * item changes again, instead of retrying on the next tick. See `ttp_ui.h` —
     * the trade is deliberate, so do not "fix" it by re-adding a map here.
     */
    private fun pushItems() {
        if (sessionHandle == 0) return
        val pushes = TtpJson.arr(Ttp.ttp_ui_item_pushes_live_json(sessionHandle))
        for (i in 0 until pushes.length()) {
            val p = pushes.optJSONObject(i) ?: continue
            val id = EngineId.from(p.opt("id")) ?: continue
            val item = p.opt("item") ?: JSONObject.NULL
            net.sendTo(id, JSONObject().put("type", proto.msgItem).put("item", item).toString())
        }
    }

    // -- the lobby ------------------------------------------------------------

    /**
     * The empty lobby tours the catalogue, and a picked card tours the races it
     * will actually run (`ttp_race_demo_next_json`). The web's `rotatePreview`
     * has the why. A picked swap does not move [trackId]: Start still launches
     * race 1.
     */
    private fun rotatePreview(dt: Double) {
        if (state.screen != GameState.Screen.LOBBY || !lobbyDemo.active) { previewShownMs = 0.0; return }
        val before = Math.floor(previewShownMs / 1000)
        previewShownMs += dt * 1000
        if (Math.floor(previewShownMs / 1000) == before) return
        val next = TtpJson.obj(Ttp.ttp_race_demo_next_json(
            net.roomHandle, TtpJson.arg(previewTrackId.ifEmpty { trackId }),
            previewShownMs, (display.hud().maxOfOrNull { it.lap } ?: 0).toDouble(), previewIndex))
        if (next.has("index") && !next.isNull("index")) previewIndex = next.optInt("index")
        val id = TtpJson.optStr(next, "trackId")
        if (id == null) return
        if (TtpJson.optStr(net.pick, "trackId") != null) showPreview(id, previewIndex)
        else { setTrack(id); syncLobbyAudio(); refreshLobby() }
    }

    /** Move the lobby picture along a picked card. The launch track stays. */
    private fun showPreview(id: String, index: Int) {
        previewTrackId = id
        previewIndex = index
        previewShownMs = 0.0
        refreshTrack()
        lobbyDemo.refresh(force = true)
        refreshCupSlot()
    }

    /**
     * Re-read the lobby from the ROOM HANDLE. There is no roster copy in this shell
     * to keep in step: `ttp_ui_roster_seats_room_json` reads the room's own records
     * across the `ttp_room.h` seam, and `ttp_ui_seat_grid_json` pads the result to
     * `maxPlayers` with open placeholders.
     */
    fun refreshLobby() {
        val seats = TtpJson.strOrEmpty(Ttp.ttp_ui_roster_seats_room_json(
            net.roomHandle, TtpJson.arg(net.hostIdJson)))
        val grid = TtpJson.arr(Ttp.ttp_ui_seat_grid_json(TtpJson.arg(seats)))
        state.updateSeats(grid)

        // The join plink, and the attract demo's debounce. Both ride the roster
        // render on the web for the same reason they do here: this is the one place
        // that knows the roster moved.
        audio.roster(state.seats.count { !it.open }, state.screen == GameState.Screen.LOBBY)
        if (state.screen == GameState.Screen.LOBBY) refreshDemo()

        // The right rail's race card. It rides the ROSTER render for the same
        // reason the web's does: the pre-pick slot names the host, so a join or a
        // rename changes it. Nothing outside the screenshot harness called this on
        // tvOS, so on the live board the rail stayed empty through every pick.
        refreshCupSlot()

        // No publish here, deliberately: every road into this render is a walk that
        // already published.

        // The LAN record rides the roster too: a room that just filled must go off
        // the air, and one that just freed a slot must come back on.
        syncAdvertisement()

        syncKeepAwake()

        // An emptied lobby waits on its ticket, not under the link overlay.
        refreshLink()

        // THE SILENT AUTO-PAUSE RIDES THE ROSTER, exactly as on the web. Every
        // roster movement is a candidate: a disconnect, a reconnect, a rekey, a
        // leave, a seat expiry. Without this the freeze only ever ran from the
        // deferred post-GO re-check, so a party that walked away MID-RACE left the
        // cars driving themselves on a television nobody was holding a phone at.
        refreshAutoPause()
    }

    /**
     * The "game" bucket: everything the peer-message walk did not handle as a seat
     * rule. Every button press routes through `ttp_net_controller_action`, gates
     * included: START_GAME needs the host AND every other racer ready, SERIES_NEXT
     * is host-only, pause/resume are any player's, and re-deriving any of that here
     * is exactly the if-chain the verdict replaced.
     */
    private fun handleControllerMessage(from: EngineId, msg: JSONObject) {
        val type = msg.optString("type").ifEmpty { return }
        if (type == proto.msgControl) {
            // CONTROL stays on its own short-circuit: it is the relay-fallback INPUT
            // path, and adding a crossing there was measured and refuted.
            if (sessionHandle == 0) return
            // THE MASK IS DERIVED HERE, NEVER SENT. It is a PRESENCE bitmask over
            // the three fields (1 = s, 2 = b, 4 = u) and the ABI leaves an absent
            // field UNTOUCHED on the car — which is what makes a partial CONTROL
            // legal, and what makes a wrong mask silent.
            //
            // tvOS read `msg["mask"]` for a while. There is no such key on the wire
            // (`controller/Net.js` sends `{s, b, u, type}`), so the mask was 0 on
            // every sample: "nothing present", every field skipped, every car left
            // un-steered for the whole race. Nothing errored and the packets all
            // arrived.
            var mask = 0
            var s = 0.0; var b = 0.0; var u = 0.0; var h = 0.0; var d = 0.0
            if (msg.has("s") && !msg.isNull("s")) { mask = mask or 1; s = msg.optDouble("s") }
            // `b` is a number OR a bool, matching the reader this was ported from —
            // a phone that sends `true` must brake, not be ignored.
            if (msg.has("b") && !msg.isNull("b")) {
                mask = mask or 2
                // `Any?` SPELLED OUT, not inferred. `opt` is Java, so it hands
                // back the platform type `Any!`, and K2 then reports this very
                // `when` as needing "a 'null' or 'else' branch" while the else
                // below is right there. Naming the type is what silences it;
                // an added `null ->` branch also does, but it would be dead
                // code under the else and read as if null were special here.
                b = when (val v: Any? = msg.opt("b")) {
                    is Boolean -> if (v) 1.0 else 0.0
                    is Number -> v.toDouble()
                    else -> 0.0
                }
            }
            if (msg.has("u") && !msg.isNull("u")) { mask = mask or 4; u = msg.optDouble("u") }
            if (msg.has("h") && !msg.isNull("h")) { mask = mask or 8; h = msg.optDouble("h") }
            if (msg.has("d") && !msg.isNull("d")) { mask = mask or 16; d = msg.optDouble("d") }
            // Applied on ARRIVAL rather than queued for the next tick: the input
            // path is microseconds, and buffering it would add a frame of latency
            // to the one thing players feel.
            //
            // AND THE ANSWER IS CHECKED, ONCE PER SESSION. `ttp_process_input`
            // returns the mask it consumed, -1 for an identity matching no car,
            // 0 for a well-formed call carrying nothing — the three ways to steer
            // nothing, which used to be indistinguishable from success because it
            // returned void. That is not a hypothetical: the first TV shell read a
            // `mask` key off the message, got 0 on every sample, and steered
            // nothing for the life of the port with no error anywhere.
            //
            // ONCE, not per sample. The header is explicit that the hot path has
            // no error handling and that a shell should "assert on it once instead
            // of discovering the answer on a television" — so the first sample
            // that applies something latches, and the first that does not says so
            // and then goes quiet. Logging at sensor rate would bury the report in
            // its own repeats.
            val took = Ttp.ttp_process_input(sessionHandle, TtpJson.arg(from.json), mask, s, b, u, h, d)
            if (!inputProven) {
                if (took > 0) {
                    inputProven = true
                } else if (!inputReported) {
                    inputReported = true
                    state.fail(when (took) {
                        -1 -> "input: no car for ${from.text} — every CONTROL from this seat steers nothing"
                        else -> "input: CONTROL from ${from.text} carried nothing to apply (mask $mask)"
                    })
                }
            }
            return
        }
        when (TtpJson.strOrEmpty(Ttp.ttp_net_controller_action(
            net.roomHandle, sessionHandle, TtpJson.arg(from.json), TtpJson.arg(type)))) {
            "start-race" -> startRace()
            "series-next" -> advanceSeriesRace()
            "pause" -> pauseRace()
            "resume" -> resumeRace()
            "return-to-lobby" -> returnToLobby()
            // The host's Sound switch (the verdict re-checks host). The republish
            // inside setSoundOn echoes the new state back to every phone.
            "set-sound" -> setSoundOn(msg.optBoolean("on", true))
            "set-frame-rate" -> setHalfRate(msg.optBoolean("half", false))
            else -> Unit   // "none" — refused, or not a word this layer knows
        }
    }

    /**
     * The attract demo's refresh, and a NEW TRACK may wait for the picks to settle.
     *
     * Moving the demo to another track is a scene build, synchronous on this
     * thread, and every relay frame waits behind it. A host flicking through
     * cups paid one whole build per pick, back to back: on the Fire TV Stick
     * (~0.85 s a build) six picks a quarter second apart froze the lobby for
     * ~4.5 s, and each tap was confirmed up to 3 s late. So a refresh that
     * moves the track asks `ttp_race_preview_wait_ms`: a lone pick builds at
     * once, one hard on the heels of another move (or of a build, which is how
     * picks queued behind one arrive) waits, and a burst builds for its last
     * pick. The phones and the cup card do not wait: their answer is the pick's
     * publish, which is already out.
     *
     * Every other refresh (a join, a leave, a car pick) is a re-dress and runs
     * at once. One landing while a move waits waits with it, since the move's
     * refresh reads the roster too.
     */
    private val demoMove = Runnable {
        // A START walked meanwhile has taken the scene for its race, and a
        // suspended app stopped the demo on purpose.
        if (!suspended && state.screen == GameState.Screen.LOBBY) lobbyDemo.refresh()
    }

    /** When the last track move was asked for, and when the last scene build
     *  returned ([nowMs]): the two clocks [refreshDemo]'s rule reads. */
    private var demoMoveAskedMs = Double.NEGATIVE_INFINITY
    private var sceneBuiltMs = Double.NEGATIVE_INFINITY

    private fun refreshDemo() {
        if (lobbyDemo.trackMoving) {
            main.removeCallbacks(demoMove)
            val now = nowMs()
            val wait = Ttp.ttp_race_preview_wait_ms(now, demoMoveAskedMs, sceneBuiltMs)
            demoMoveAskedMs = now
            if (wait > 0) main.postDelayed(demoMove, wait.toLong()) else demoMove.run()
        } else {
            lobbyDemo.refresh()
        }
    }

    /**
     * The lobby's right rail: which name, how many races and which circuits to
     * draw as minis.
     *
     * EVERY FIELD IS `ttp_ui_cup_slot_json`'s, keys plus data and never composed
     * copy. Null before the host has picked, which the view renders as no card at
     * all rather than an empty one.
     */
    fun refreshCupSlot() {
        // The live card is the stored pick. Random and the tour stay undrawn.
        // The pure slot stays the gallery's.
        state.cupSlot = GameState.CupSlot.from(
            TtpJson.obj(Ttp.ttp_ui_cup_slot_room_json(net.roomHandle)))
        val mark = TtpJson.obj(Ttp.ttp_ui_shelf_mark_room_json(
            net.roomHandle, TtpJson.arg(previewTrackId.ifEmpty { trackId })))
        state.shelfMark = GameState.ShelfMark(
            TtpJson.optStr(mark, "current"), TtpJson.optStr(mark, "subtitle"))
    }

    private fun setDemoSceneCars(field: JSONArray) {
        sceneCars = demoSceneCars(field)
        rebuildScene()
    }

    /**
     * The demo's in-place swap: same slots, new liveries/models/names/drivers —
     * a car pick, or a join or leave on a full grid (the demo ids are slots).
     * `ttp_display_reroster` keeps the meshes, the baked shadows and the preview
     * camera's orbit phase — the full rebuild this used to pay is why choosing a car
     * on a phone visibly snapped the lobby camera back to its start bearing.
     */
    private fun redressDemoSceneCars(field: JSONArray) {
        sceneCars = demoSceneCars(field)
        if (!display.hasSurface) return
        // A build waiting on the cover would land over the redress with its older roster.
        if (display.coverBuildPending || !SceneStaging.redress(rosterSlots(), display, assets)) rebuildScene()
    }

    private fun demoSceneCars(field: JSONArray): List<SceneCar> =
        (0 until field.length()).mapNotNull { i ->
            val p = field.optJSONObject(i) ?: return@mapNotNull null
            val id = EngineId.from(p.opt("id")) ?: return@mapNotNull null
            SceneCar(
                id = id,
                colorIndex = p.optInt("colorIndex"),
                name = TtpJson.optStr(p, "name") ?: "",
                // `cell: false` throughout — the lobby keeps its single overview
                // camera.
                cell = false,
                carIndex = if (p.has("carIndex") && !p.isNull("carIndex"))
                    p.optInt("carIndex") else null,
                skinIndex = p.optInt("skinIndex"),
                player = p.optBoolean("player", true),
            )
        }

    /**
     * The dropped seats awaiting a rejoin. The DIFF is the model's: it answers
     * which cards to attach and which to drop, against the set this shell says is
     * currently shown.
     */
    private fun applyReconnectCards(seats: List<JSONObject>) {
        val shown = JSONArray()
        for (id in shownReconnectIds) shown.put(id.boxed())
        // `peerIndex`, NOT `id`. These are ttp_net_reconnect_card_json answers and
        // that payload is {peerIndex,name,colorIndex,url} — session.cc's copyKey
        // names the three keys and `id` is not among them. Reading `id` matched no
        // seat, so the diff answered an empty `add` and a dropped racer's cell never
        // showed its reconnect QR: their car kept racing with no way to rejoin it,
        // silently. tvOS has the identical bug; the WEB is the correct twin.
        //
        // Built POSITIONALLY, nulls included, because `add` carries POSITIONS into
        // this list — a compacted array would shift them.
        val wanted = JSONArray()
        for (s in seats) wanted.put(EngineId.from(s.opt("peerIndex"))?.boxed() ?: JSONObject.NULL)

        val diff = TtpJson.obj(Ttp.ttp_ui_reconnect_diff_json(
            TtpJson.arg(shown.toString()), TtpJson.arg(wanted.toString())))

        val remove = diff.optJSONArray("remove") ?: JSONArray()
        for (i in 0 until remove.length()) {
            EngineId.from(remove.opt(i))?.let { shownReconnectIds.remove(it); reconnectUrls.remove(it) }
        }
        // `add` carries POSITIONS into the seat list while `remove` carries IDS —
        // the mixed convention ttp_ui.h documents on the diff. Reading the positions
        // as ids matches no seat, and then no reconnect QR ever attaches: the
        // dropped racer's cell shows an empty card frame with nothing to scan.
        val add = diff.optJSONArray("add") ?: JSONArray()
        for (i in 0 until add.length()) {
            val pos = add.optInt(i, -1)
            if (pos < 0 || pos >= seats.size) continue
            val card = seats[pos]
            val id = EngineId.from(card.opt("peerIndex")) ?: continue
            // The card is used AS HANDED. Re-composing it here would overwrite its
            // `url` with the generic join URL and throw away the per-seat
            // `?claim=<peerIndex>` PartyNet spliced in — so the QR would drop the
            // player into a NEW seat instead of reclaiming theirs, leaving their
            // still-racing car unrekeyed.
            shownReconnectIds.add(id)
            TtpJson.optStr(card, "url")?.let { reconnectUrls[id] = it }
        }
    }

    // -- the race -------------------------------------------------------------

    /**
     * `create-session`. The FIELD rides the op (the executor composed it), and the
     * bots' personas arrive on it rather than being looked up.
     *
     * `ttp_session_begin_field` is begin plus the WHOLE field in one pass — the
     * construction loop every shell used to hand-write, and THE STATS ARE THE
     * FIELD'S: tvOS read them off the bot spec for a while, which has none, silently
     * handing every bot the benchmark defaults.
     */
    fun createSession(field: JSONArray, seed: Double, forceItem: String?, bots: JSONArray) {
        disposeSession()
        inputProven = false
        inputReported = false
        // The seed crosses the walk as a DOUBLE (it is JSON) and the session ABI as
        // a uint32. `toRawBits`-style truncation is what the tvOS twin spells as
        // `UInt32(truncatingIfNeeded:)`: the walk's own seed is already in range,
        // and a value that is not must wrap rather than saturate, or two different
        // seeds would produce the same race.
        sessionHandle = Ttp.ttp_session_begin_field(
            TtpJson.arg(trackId), seed.toLong().toInt(), laps, TtpJson.arg(forceItem),
            TtpJson.arg(field.toString()), TtpJson.arg(bots.toString()))
        if (sessionHandle == 0) {
            // The REASON is the engine's — unknown track, refused lap count —
            // rather than this line guessing from the one bit it was handed.
            requireOK(false, "starting a race on '$trackId'")
        }
    }

    fun disposeSession() {
        // …and with it any countdown still waiting on that race's scene: an abort
        // mid-gate would otherwise start one over the lobby a beat later.
        pendingCountdown = null
        // Nor does a race quit mid-count ever send the beat that takes its card down.
        state.countdown = null
        state.countdownCupRace = null
        if (sessionHandle == 0) return
        // Unbind BOTH consumers before disposing: a disposed handle takes its queued
        // audio beats with it, and the display would otherwise read a dead Game for
        // one frame.
        fastForwarding = false
        display.bind(0)
        audio.bind(0)
        Ttp.ttp_dispose(sessionHandle)
        sessionHandle = 0
    }

    /**
     * The manual overlay pause/resume, as walks. The verdicts are asked INSIDE, and
     * the op order is the contract — every pause road (the remote's Play/Pause,
     * BACK on a live race, a phone's PAUSE_GAME) ends here and none of them decides.
     */
    fun pauseRace() = run(TtpJson.obj(Ttp.ttp_race_pause_live_json(
        sessionHandle, net.roomHandle, if (state.paused) 1 else 0,
        if (autoPaused) 1 else 0, if (raceEnded) 1 else 0)))

    fun resumeRace() = run(TtpJson.obj(Ttp.ttp_race_resume_live_json(
        sessionHandle, net.roomHandle, if (state.paused) 1 else 0,
        if (autoPaused) 1 else 0, if (raceEnded) 1 else 0)))

    /**
     * The ONE writer of the sim's clock. `ttp_ui_freeze_plan_json` arbitrates, so a
     * manual resume while every racer is still gone keeps the field frozen, and a
     * reconnect during a manual pause keeps the overlay's authority.
     *
     * The answer is the transition AND its member ops in order — thaw is NOT freeze
     * reversed (voices never restart on thaw; cars release before the music
     * returns), and re-spelling the composition at the call site is how one shell
     * already shipped frozen cars that kept squealing.
     */
    fun syncSessionFrozen() {
        val plan = TtpJson.obj(Ttp.ttp_ui_freeze_plan_json(
            if (state.paused) 1 else 0,
            if (autoPaused) 1 else 0,
            if (sessionHandle != 0 && Ttp.ttp_paused(sessionHandle) != 0) 1 else 0))
        val ops = plan.optJSONArray("ops") ?: JSONArray()
        for (i in 0 until ops.length()) {
            when (ops.optString(i)) {
                "pause-session" -> if (sessionHandle != 0) Ttp.ttp_pause(sessionHandle)
                "resume-session" -> if (sessionHandle != 0) Ttp.ttp_resume(sessionHandle)
                "stop-voices" -> audio.stopVoices()
                "pause-music" -> audio.setMusicPaused(true)
                "resume-music" -> audio.setMusicPaused(false)
                "hold-cars" -> display.hold(true)
                "release-cars" -> display.hold(false)
                else -> state.fail("freeze op this build cannot perform: ${ops.optString(i)}")
            }
        }
    }

    private fun rosterSlots(): List<RosterSlot> = sceneCars.map {
        RosterSlot(
            id = it.id,
            name = it.name,
            carIndex = it.carIndex ?: 0,
            color = proto.carColors.getOrElse(it.colorIndex) { "" },
            paint = it.colorIndex,
            skin = it.skinIndex,
            model = proto.carModels.getOrElse(it.carIndex ?: 0) { proto.carModels[0] },
            player = it.player,
        )
    }

    /**
     * The circuit a scene build should mesh. The lobby pictures [previewTrackId];
     * a launch has already shown the race screen, so the rebuild that follows
     * uses [trackId] (race 1). Read before the build: [setDemoSceneCars] runs
     * while the demo handle is still 0, so "demo active" is too late.
     */
    private fun sceneTrackId(): String =
        if (state.screen == GameState.Screen.LOBBY && previewTrackId.isNotEmpty()) previewTrackId
        else trackId

    /** Every write of what [sceneTrackId] reads ends here. */
    private fun refreshTrack() { state.track = tracks[sceneTrackId()] }

    /** The screen the last build was for: a build for another one (a launch, a
     *  return) changes the picture even on the same track. */
    private var builtScreen: GameState.Screen? = null

    /**
     * A build that changes the picture — another track, or another screen — goes under
     * a cover ([DisplayHost.buildUnderCover]), which a start leaves with a cut and
     * everything else with a fade. Anything else (a join, a rekey) is a field rebuild
     * in place and builds bare, unless a cover is up already.
     */
    fun rebuildScene() {
        // onStart can restart the demo before SurfaceView has recreated the
        // display. Keep the new roster and let displayReady stage it once.
        if (!display.hasSurface) return
        // The cells are the cars that own a split-screen view, in roster order —
        // which IS cell order, and is the only place that mapping exists.
        display.setCells(sceneCars.filter { it.cell }.map { it.id })
        // Prepared only when a new surface asks: that one owes the board's next race.
        val building = preparedTrack ?: sceneTrackId()
        val roster = rosterSlots()
        val screen = state.screen
        val build = { buildScene(building, roster, screen) }
        val start = screen == GameState.Screen.RACE
            && (builtScreen != GameState.Screen.RACE || state.lobbyComposed)
        if (Scenarios.coversScenes
                && (state.stillUp || building != display.trackId || screen != builtScreen)
                && display.buildUnderCover(
                    if (start) DisplayHost.CoverLift.CUT else DisplayHost.CoverLift.FADE, build)) {
            // The build runs a frame or two later: until it has, the gate reads false.
            sceneBuildOk = false
            return
        }
        build()
    }

    /**
     * THE COUNTDOWN GATE'S HALF OF THE QUESTION is [sceneBuildOk]: whether the build
     * landed. A refused build leaves the surface without a field.
     */
    private fun buildScene(track: String, roster: List<RosterSlot>, screen: GameState.Screen) {
        // Decoded while the build runs, so the three-player panel cuts in with its cars.
        for (car in sceneCars) if (car.cell) {
            PitArt.bitmap(PitArt.carRow(lookOf(car)))
        }
        sceneBuildOk = display.build(track, roster, assets)
        if (!sceneBuildOk) return
        builtScreen = screen
        // The boost icon's chevrons are the BIOME's accent, chosen for contrast
        // with this track's deck rather than to match the scenery, so it can
        // only be read once the build has resolved which biome won.
        state.boostAccent = Ttp.ttp_theme_boost_icon(TtpJson.arg(display.biome))

        ItemIcon.prewarm()
        // After everything the build holds this thread for: picks that
        // queued behind it are a burst ([refreshDemo]).
        sceneBuiltMs = nowMs()
    }

    /**
     * Build the cup's next circuit, if one is owed, under the settled results board: the
     * launch then rebuilds the field alone. Nothing is bound to it and it is not drawn
     * ([DisplayHost.prepared]); the board is the cover.
     */
    private fun prepareNext() {
        if (!Scenarios.coversScenes || state.stillUp) return
        val next = TtpJson.optStr(TtpJson.obj(Ttp.ttp_race_prepare_next_live_json(
            net.roomHandle, TtpJson.arg(display.trackId),
            if (display.hasScene && sceneBuildOk) 1 else 0)), "trackId") ?: return
        display.bind(0)
        preparedTrack = next
        display.afterDraw {
            // The board was left meanwhile; or the surface was, and its next one builds this.
            if (preparedTrack != next || !display.hasScene) return@afterDraw
            val started = System.nanoTime()
            buildScene(next, rosterSlots(), state.screen)
            Log.i(DisplayHost.TAG, "prepare $next (${(System.nanoTime() - started) / 1_000_000} ms)")
        }
    }

    /**
     * The board is being left, so a prepared circuit is the launch's to take over or
     * nobody's. BEFORE the build that follows, which would mesh it again.
     */
    private fun endPrepare(reason: String) {
        val track = preparedTrack ?: return
        // A launch takes over a circuit that stands, and nothing else does.
        if (state.screen == GameState.Screen.LOBBY || display.trackId != track)
            Log.i(DisplayHost.TAG, "prepare void $reason")
        preparedTrack = null
    }

    /**
     * Swap the circuit the next race builds, and aim the lobby picture at it.
     *
     * The picture can already be somewhere else on a picked card. A return whose
     * launch id never changed still snaps that picture back, so the early return
     * is "neither id moved".
     *
     * AND IT DOES NOT BUILD IN THE LOBBY, because the attract demo is about to.
     * Building here first meant every pick paid for TWO scene builds back to
     * back, the first of them for an empty roster — which is what "switching cups
     * hangs the lobby" was while each was a full track mesh and shadow bake.
     */
    fun setTrack(id: String) {
        val moved = id != trackId
        trackId = id
        val previewMoved = id != previewTrackId
        previewTrackId = id
        previewIndex = 0
        previewShownMs = 0.0
        refreshTrack()
        if (!moved && !previewMoved) return
        // The pick is what lifts the paper off the lobby (see refreshBackdrop):
        // before it there is no scene to show, after it there is.
        if (moved) refreshBackdrop()
        if (state.screen != GameState.Screen.RACE && !lobbyDemo.willRebuild(id)) rebuildScene()
    }

    /** The track is placed by the demo when it is about to build anyway (see [setTrack]).
     *  A cup return may not emit a track-change — the launch id never left race 1.
     *  Nor is the race released under a demo that builds: a release says no scene is
     *  coming, and drops the cover. */
    fun fadeToLobby(shouldPlace: Boolean) {
        endPrepare("lobby")
        previewTrackId = trackId
        previewIndex = 0
        previewShownMs = 0.0
        refreshTrack()
        refreshCupSlot()   // the shelf's subtitle follows the picture back to race 1
        sceneCars = emptyList()
        if (!lobbyDemo.willRebuild(trackId)) { if (shouldPlace) rebuildScene() else display.release() }
        lobbyDemo.refresh()
    }

    // With the next circuit prepared these two move [sceneCars] alone: a build would
    // mesh that circuit again, and the launch carries the roster.

    fun removeSceneCar(id: EngineId) {
        sceneCars = sceneCars.filter { it.id != id }
        if (preparedTrack == null) rebuildScene()
    }

    fun rekeySceneCar(old: EngineId, new: EngineId) {
        sceneCars = sceneCars.map { if (it.id == old) it.copy(id = new) else it }
        // The camera and HUD resolve the new cell ID against the built roster.
        if (preparedTrack == null) rebuildScene()
    }

    /**
     * A seated player changed their name.
     *
     * The LOBBY needs nothing: its seat grid is re-read off the room handle on the
     * same announce that delivered this. A RACE's two frozen copies are both
     * repaired inside the rename walk now — the room-retained field row every
     * later board composes from, and the ROWS of the board already out (patched,
     * not recomposed, so the re-push differs in the name and nothing else; the
     * walk's own `announce` republishes it). Refresh the chip and any board
     * already on screen from that same result.
     *
     * The name tag over the car follows through [sceneCars]' setter.
     */
    private fun renamePlayer(id: EngineId, name: String) {
        sceneCars = sceneCars.map { if (it.id == id) it.copy(name = name) else it }
        if (state.boardUp) showResults()
    }

    fun itemPickup(id: EngineId) {
        // The slot-machine spin is the HUD's; this only marks that a FRESH pickup
        // happened, because the slot re-spins even on the same item id.
        state.itemPickupTick[id] = (state.itemPickupTick[id] ?: 0) + 1
    }

    fun itemReady(id: EngineId) {
        state.itemReadyTick[id] = (state.itemReadyTick[id] ?: 0) + 1
    }

    // -- results --------------------------------------------------------------

    // NOTHING ABOUT THE BOARD IS COMPOSED HERE. The cup points are banked and the
    // standings board is composed and RETAINED behind the room handle by the
    // EXECUTOR, inside the event drain, against the room's series and retained
    // field — before the board effects, the order the corpus pins. The no-session
    // refusal that used to be this file's `if (sessionHandle == 0) return` is the
    // seam's (`ttp_live_store_standings`), the `broadcast-standings` effect is a
    // republish, and the phones read the board off the lobby frame.

    /**
     * The results overlay, off the ROOM-RETAINED board.
     *
     * A `null` answer — which [TtpJson.obj] gives back empty, and
     * [GameState.ResultsView.from] then turns into null — means NO board is out.
     * That is no overlay rather than a blank one, which is the whole reason the
     * live form answers null instead of an empty board.
     */
    fun showResults() {
        val series = TtpJson.obj(Ttp.ttp_race_series_state_json(net.roomHandle))
        state.results = GameState.ResultsView.from(
            TtpJson.obj(Ttp.ttp_ui_results_view_live_json(net.roomHandle, Ttp.ttp_race_intermission_ms())),
            TtpJson.optStr(series, "nextTrack"), series.optJSONObject("cup")?.let { TtpJson.optStr(it, "id") })
    }

    /**
     * The podium reveal has landed: stamp `settled` on the retained board and
     * republish if it moved.
     *
     * The phones were handed this board the moment the race ended, which is the
     * moment the TV STARTS revealing what the cup did with it — `settled` is their
     * cue to stop reporting the race and report the cup. WHICH boards settle is the
     * rule's, not this file's (only a cup's LAST), so this is armed on every
     * results screen and the answer decides.
     *
     * The same moment is the one a build may block this thread in: the board calls it
     * once its totals are on the glass.
     */
    fun settleStandings() {
        if (Ttp.ttp_ui_settle_standings(net.roomHandle) != 0) net.publishSnapshot()
        prepareNext()
    }

    // -- timers the effects arm ------------------------------------------------

    /**
     * THE FINISH FLOURISH. The race's end arms the board rather than showing it:
     * the sim raises the last car's finish and raceOver in one update, so a board
     * painted at the flag would land on the same frame the flag does and the
     * finisher would never see the place card their own cell just earned. When
     * this arrives the race is STILL RUNNING; after [ms] (race_flow.h
     * FINISH_FLOURISH_MS) endFlourish starts resolving the rest of the field
     * while it coasts, and the sim's own _raceEnd lands the board.
     */
    fun armResults(ms: Double) {
        resultsTask?.let { main.removeCallbacks(it) }
        val end = Runnable {
            resultsTask = null
            endFlourish()
        }
        resultsTask = end
        resultsDue = nowMs() + ms
        main.postDelayed(end, ms.toLong())
    }

    fun armIntermission(ms: Double, deadline: Double) {
        clearIntermission()
        state.intermissionDeadline = deadline
        val advance = Runnable { advanceSeriesRace() }
        intermissionTask = advance
        main.postDelayed(advance, ms.toLong())
    }

    /**
     * The background: the main Looper keeps running these until the freezer
     * stops the process, and an intermission that fired then would launch the
     * next race with no surface and no phones. [rearmTimers] puts them back on
     * their own deadlines, and only once a surface is up: an advance with none
     * answers "none" and would never be asked again.
     */
    private fun holdTimers() {
        listOfNotNull(resultsTask, intermissionTask).forEach { main.removeCallbacks(it) }
    }

    private fun rearmTimers() {
        holdTimers()
        val now = nowMs()
        resultsTask?.let { main.postDelayed(it, maxOf(0.0, resultsDue - now).toLong()) }
        intermissionTask?.let { main.postDelayed(it, maxOf(0.0, (state.intermissionDeadline ?: now) - now).toLong()) }
    }

    /**
     * Every exit from the results screen lands here, and the flourish's hold is
     * one of the timers it kills: a reveal still pending when the host jumps to
     * the next race (or back to the lobby) would paint the board over a countdown.
     */
    fun clearIntermission() {
        flourishing = false
        resultsTask?.let { main.removeCallbacks(it) }
        resultsTask = null
        intermissionTask?.let { main.removeCallbacks(it) }
        intermissionTask = null
        state.intermissionDeadline = null
    }
}
