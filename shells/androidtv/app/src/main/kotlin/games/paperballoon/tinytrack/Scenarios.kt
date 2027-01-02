package games.paperballoon.tinytrack

import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject

/**
 * Stands each screen up from fake data, so it can be photographed without a relay,
 * a phone, or a party.
 *
 * The Android twin of `shells/tvos/TinyTrackParty/Harness/Scenarios.swift` and of
 * `public/display/TestHarness.js`, and the scenario NAMES are shared:
 * `public/shared/galleryScenarios.js` is the one list, read by the live web
 * gallery, by all three capture scripts and by the coverage test. A scenario that
 * exists here and not there is a screenshot nobody asks for; one that exists there
 * and not here shows up as a missing card, which is the failure mode you want
 * (visible) rather than the other one (silently stale).
 *
 * The performance runs (`bench` and `session`) and the `screen-tour` recording
 * have no still cards in that table.
 *
 * DEV-ONLY, reached by nothing on the shipping path: [read] finds no extra in a
 * normal launch, so [requested] stays null and `GameCoordinator.boot` takes the
 * ordinary road. It is compiled into the app rather than kept behind a build flag
 * because the screenshot has to be of the SHIPPING binary for the picture to mean
 * anything — a `debugImplementation`-only harness would photograph a build nobody
 * ships.
 *
 * ## What it may not do
 *
 * **It may fabricate its INPUTS; it must not own a second copy of the road.** Every
 * screen below is reached through the same `ttp_*` walk the live game takes:
 * [PartyNet.applyPick] for a pick, `ttp_room_add_player` for a party,
 * `ttp_race_start_live_json` for a launch, `ttp_ui_seat_grid_json` for padding,
 * `ttp_ui_results_view_json` for a board. The first tvOS harness reached
 * `ttp_race_launch_json` directly and photographed fifteen perfect race screens for
 * a build whose Start button had never once worked (`docs/native-port/shells.md`).
 *
 * ## Why there is no instrumentation test here
 *
 * tvOS needs XCUITest to take the picture at all — `devicectl` has no screenshot
 * verb. Android has `adb exec-out screencap`, which photographs the SurfaceView
 * composited under the Compose chrome from outside the process entirely, so the
 * whole runner is `scripts/capture-shots-androidtv.mjs` and this shell keeps no
 * `androidTest` source set. That also decides the readiness signal: it has to be
 * something adb can observe, so it is a LOG LINE (see [signal]) — which is already
 * this shell's idiom, since `scripts/androidtv-party-check.mjs` reads the room code
 * out of logcat the same way.
 */
object Scenarios {

    /**
     * The logcat tag the capture script greps. Deliberately not "ttp": a scenario's
     * two lines have to be findable in a log that a race fills at 6 Hz.
     */
    private const val TAG = "TtpShot"

    /**
     * The intent extras, spelled once. The capture script passes them as
     * `am start -n <activity> --es ttpScenario racing --es ttpTrack sidewinder
     * --ei ttpPlayers 2`, which is this platform's answer to the web's
     * `?scenario=` and tvOS's `-ttpScenario` launch argument. Note `--ei` for the
     * count: `--es` would hand `getIntExtra` a String and it would silently answer
     * the default.
     */
    const val EXTRA_SCENARIO = "ttpScenario"
    const val EXTRA_TRACK = "ttpTrack"
    const val EXTRA_PLAYERS = "ttpPlayers"
    const val EXTRA_HOLD = "ttpHold"
    const val EXTRA_SEED = "ttpSeed"
    const val EXTRA_BENCH = "ttpBench"
    const val EXTRA_ERROR = "ttpError"

    /** The scenario this launch was asked for. Null in every normal launch. */
    var requested: String? = null
        private set

    /**
     * `?track=` / `-ttpTrack`: pin the circuit for the race-family scenarios, which
     * is what the gallery's `racing-sidewinder` card is. An id the catalogue does
     * not hold is refused by the pick walk, same as any other wrong pick.
     */
    private var trackOverride: String? = null

    /**
     * `--es ttpHold <json>`: a card's race moment — the table's `hold`
     * (`galleryScenarios.js`), which `ttp_shot_hold` arms on the race. The shot
     * waits for the engine to report it held.
     */
    private var hold: String? = null

    /** `--ei ttpSeed N`: the seed a card pins (`params.seed`) for its race or its
     *  lobby's cars; null lets the launch draw its own, as live play does. */
    var seed: UInt? = null
        private set

    /** `--ez ttpBench true`: any scenario logs the perf line, as `bench` does. */
    private var bench = false

    /** In the cup chain, simulate a failed build before the host advances. */
    private var testMissingScene = false

    /** `--es ttpError <text>`: the error box over any scenario. */
    private var error: String? = null

    /** True while a scenario owns this launch, which is what gates the relay. */
    val active: Boolean get() = requested != null

    /** Whether a scene change goes under a cover and a cup's next circuit is built
     *  ahead. A card photographs the scene itself, so only a party and the
     *  scenarios that play one do. */
    val coversScenes: Boolean get() = requested in setOf(null, "chain", "session", "screen-tour")

    private val main = Handler(Looper.getMainLooper())

    // The fake party, identical to `public/display/TestHarness.js`'s FAKE_NAMES.
    // NOT a fresh set of names: the gallery exists to put this shell's
    // screen beside the browser's, and a column that renamed the players would
    // differ in a way that has nothing to do with the UI under inspection. (The
    // tvOS harness picked its own — Ann/Bo/Cy/Di — and every side-by-side since has
    // carried that as noise.)
    private val NAMES = listOf("Mia", "Theo", "Ava", "Leo", "Zoe", "Max", "Ivy", "Sam")

    /** The 2x2 grid the web's `racing` card photographs, and every gallery card here. */
    private const val DEFAULT_PLAYERS = 4

    /**
     * How many PLAYER seats a race scenario fills, from [EXTRA_PLAYERS].
     *
     * [DEFAULT_PLAYERS] unless asked, so every gallery card is the picture it
     * always was. The `bench` race takes it because a cell is a whole camera and a
     * whole pass: one player and four are two different frames, and pricing either
     * against the other is meaningless.
     *
     * Capped at the fake roster's own length; the launch tops the grid up to
     * FIELD_SIZE with CPUs behind whatever this asks for.
     */
    private var players = DEFAULT_PLAYERS

    private const val ROOM_CODE = "TEST"

    // Timings. Every one of these is a FLOOR on something that has already been
    // waited for, never a substitute for waiting — see [standUp].
    private const val POLL_MS = 50L
    private const val RELEASE_BEAT_MS = 300L
    private const val SCENE_TIMEOUT_MS = 20_000L
    private const val SETTLE_MS = 1_000L

    /** How long the frozen previews let the field spread before freezing it. */
    private const val SPIN_MS = 3_000L
    private const val SPIN_LONG_MS = 5_000L

    /** A board held on its first beat: the fade up, and nothing after it. */
    private const val BOARD_HOLD_MS = 900L

    /** How long `session` sits in the lobby before its cup starts. */
    private const val SESSION_LOBBY_MS = 45_000L

    /**
     * How many PRESENTED frames the dressed screen has to survive before the shot.
     *
     * A handful rather than one, because the compositor is a queue and a single
     * frame can still be in flight when the last one is counted.
     *
     * **THIS IS THE WHOLE REASON THE LATE BOARDS ARE PHOTOGRAPHABLE AT ALL.** On
     * this emulator the engine stops presenting for several seconds a little after
     * a scene lands — `ttp_display_frame` answers 0 for eight seconds straight —
     * and every card whose dressing runs a few seconds past the scene came back as
     * a perfectly drawn HUD over a BLACK surface. Screenshotting on a clock cannot
     * see that; screenshotting after N PRESENTS cannot miss it. The timeout is
     * therefore generous on purpose: it has to outlast the stall rather than expire
     * inside it, and expiring inside it is what produced the black boards. A host-GPU
     * 1080p AVD has been measured stalling 37 s after a four-cell scene build, and a
     * timeout is a FAILED shot rather than a ready one.
     *
     * (`display.hold(true)` appears nowhere in this file. The web's frozen previews
     * hold so wheels stop spinning in a preview that runs forever; a screenshot is
     * one frame, so a still of moving cars is a still either way. It was also the
     * first suspect for the black surface and was NOT the cause — removing it made
     * two more cards black, which is what identified the stall.)
     */
    private const val PRESENT_FRAMES = 4
    private const val PRESENT_TIMEOUT_MS = 120_000L

    /** A held card waits for its race moment, which can be most of a race in. */
    private const val HOLD_TIMEOUT_MS = 180_000L

    /**
     * After a HELD moment, the item slots' roulette: eight flicks (~0.86 s) and the
     * 0.5 s pop. A box taken just before the hold is still spinning when the race
     * stops, and a shot inside the spin shows whichever item the flick was on.
     * Nothing can be picked up after the hold, so one beat covers every slot.
     */
    private const val ROULETTE_MS = 1_500L

    /** Read the launch request. Called from `MainActivity.onCreate`, before anything. */
    fun read(intent: Intent?) {
        requested = intent?.getStringExtra(EXTRA_SCENARIO)?.ifEmpty { null }
        trackOverride = intent?.getStringExtra(EXTRA_TRACK)?.ifEmpty { null }
        hold = intent?.getStringExtra(EXTRA_HOLD)?.ifEmpty { null }
        seed = intent?.getIntExtra(EXTRA_SEED, 0)?.takeIf { active && it > 0 }?.toUInt()
        bench = intent?.getBooleanExtra(EXTRA_BENCH, false) == true
        testMissingScene = intent?.getBooleanExtra("ttpTestMissingScene", false) == true
        error = intent?.getStringExtra(EXTRA_ERROR)?.ifEmpty { null }
        players = (intent?.getIntExtra(EXTRA_PLAYERS, DEFAULT_PLAYERS) ?: DEFAULT_PLAYERS)
            .coerceIn(1, NAMES.size)
    }

    /**
     * Stand [requested] up and then say so, once, in logcat.
     *
     * WAIT ON THE APP, NEVER ON A CLOCK. A bare sleep photographs a cold shader
     * compile about one run in five and fills the gallery with half-loaded scenes
     * that look plausible enough that nobody catches them.
     *
     * And wait for THIS scenario's scene, not whichever was up before it: a race
     * scenario's launch releases the lobby preview and rebuilds, so `hasScene` is
     * briefly the previous build's answer. The release beat below is what separates
     * the two; without it every race shot is an empty overview, with the cells
     * naming cars the surface does not hold.
     */
    fun standUp(game: GameCoordinator) {
        val id = requested ?: return
        // THE FAKE PLAYERS DRIVE, and the latch is the whole of it: every race
        // below launches through the real walk, which hands each player seat an AI
        // controller from here on (`ttp_race.h`). Without it the seats are not
        // parked, they are UNSTEERED — throttle is automatic, so a scenario's cars
        // accelerate away, never turn and pile into the first corner, and every
        // screenshot and every perf reading taken on those races is of a picture
        // the game cannot produce.
        //
        // HERE and nowhere else. It is a property of a harness RUN, and a real
        // party must never reach a line that sets it. `MainActivity.onCreate`
        // clears it on every launch.
        Ttp.ttp_race_autopilot_players(1)
        if (bench) PerfMonitor.bench()
        val plan = try {
            apply(id, game)
        } catch (e: Throwable) {
            // A scenario that threw is a DEFECT, not a gap: say which, loudly, and
            // let the capture record a failure rather than photograph the lobby.
            Log.e(TAG, "failed $id: ${e.message}", e)
            game.state.fail("scenario $id: ${e.message}")
            return
        }
        error?.let { game.state.fail(it) }
        if (plan == null) {
            // A screen this PLATFORM does not have. The runner SKIPS it rather than
            // failing: a gallery card with one column is the honest record of a
            // deliberate difference, and a red capture would train everyone to
            // ignore the runner.
            Log.i(TAG, "unsupported $id")
            return
        }
        // A board on paper never presents, so its boot must not count against
        // the Vulkan driver (`VulkanPolicy.withdrawAttempt`). The cards that close
        // the table are such boards, and two strikes in a row put the box on GL for
        // every capture after them.
        if (!plan.needsScene) game.display.noVerdict()
        after(RELEASE_BEAT_MS) {
            waitFor("a scene", SCENE_TIMEOUT_MS, {
                !plan.needsScene || (game.display.hasScene && !game.state.stillUp)
            }) { ok ->
                after(SETTLE_MS) {
                    // A HELD card is a race moment, not a settle: the engine stops
                    // the race there itself, so wait until it says so.
                    val isHeld = { hold == null || Ttp.ttp_shot_held(game.sessionHandle) != 0 }
                    waitFor("the held race moment", HOLD_TIMEOUT_MS, isHeld) { held ->
                        after(if (hold != null) ROULETTE_MS else 0L) { settle(id, game) {
                            // AND THEN WAIT FOR THE GLASS. A scene that is BUILT is not
                            // a scene that has been PRESENTED, and the last thing most
                            // of these do is `hold(true)` — after which no further frame
                            // is submitted, so whatever the compositor happened to have
                            // is what the screenshot gets. Two boards came back with a
                            // black surface under a perfectly drawn HUD, reproducibly,
                            // while a shot taken by hand a second later was correct.
                            // A board on paper never presents (see noVerdict above), so
                            // it owes no frames: waiting for them only outlasts the
                            // capture's own timeout.
                            if (!plan.needsScene) {
                                Log.i(TAG, "${if (ok && held) "ready" else "failed"} $id")
                            } else presented(game, PRESENT_FRAMES) { shown ->
                                // A scene that never arrived is a FAILED shot, not a
                                // ready one. The capture reads this word, so saying
                                // "ready" over a board with a black hole where the
                                // circuit should be would put that picture in the
                                // gallery as evidence.
                                Log.i(TAG, "${if (ok && held && shown) "ready" else "failed"} $id")
                            }
                        } }
                    }
                }
            }
        }
    }

    /**
     * Wait until the engine has presented [n] more frames; false if it never did.
     * A scene idling under a board ([DisplayHost.covered]) presents nothing more,
     * and counts as presented: it idles only once its settled frame is on the glass.
     */
    private fun presented(game: GameCoordinator, n: Int, then: (Boolean) -> Unit) {
        val target = game.display.framesPresented + n
        waitFor("$n presented frames", PRESENT_TIMEOUT_MS,
            { game.display.framesPresented >= target || game.display.idling }) { ok -> then(ok) }
    }

    /** What [apply] answers: the screen is standing, and whether it owns 3D. */
    private class Plan(val needsScene: Boolean = true)

    /**
     * Stand [id] up. Null means this platform does not have that screen.
     *
     * Ordering rules that are NOT stylistic, and that both other shells learned the
     * expensive way, are called out at each site.
     */
    private fun apply(id: String, game: GameCoordinator): Plan? {
        val state = game.state

        // The open room nobody has picked in. The card's circuit (`--es ttpTrack`)
        // is put on the camera as boot puts the remembered one there: a preview, so
        // neither the pick pill nor the shelf has anything to show.
        fun openLobby() {
            previewProgress(game)
            game.show(GameState.Screen.LOBBY)
            trackOverride?.let { game.setTrack(it) }
            game.refreshLobby()
            game.net.fakeRoom(ROOM_CODE)
        }

        when (id) {
            // NOT A SCREEN ON THIS PLATFORM, and `RootScreen`'s own comment says why:
            // the web's title board exists to collect the user GESTURE that unlocks
            // an AudioContext and enters fullscreen. A TV has neither restriction, so
            // this app boots straight to the lobby and there is nothing here to
            // photograph. The gallery showing a web shot with no Android counterpart
            // is the correct record of that.
            "welcome" -> return null

            // THE FIRST THING A VIEWER EVER SEES, and the only lobby card without a
            // 3D picture in its window, so the only one that shows what stands there
            // before the first scene.
            //
            // The state is boot's, before anything has arrived: no circuit previewed
            // (which is what `refreshBackdrop` reads), no room, no seats, no pick.
            "lobby-loading" -> {
                previewProgress(game)
                game.show(GameState.Screen.LOBBY)
                game.releaseScene()
                state.seats = List(game.proto.maxPlayers) { GameState.Seat.open(it) }
                return Plan(needsScene = false)
            }

            // The cover `ttp_ui_cover` asks for at every boot, which a scenario is
            // otherwise exempt from (`GameCoordinator.refreshCover`).
            "boot-cover" -> {
                game.show(GameState.Screen.LOBBY)
                game.releaseScene()
                state.cover = "boot"
                return Plan(needsScene = false)
            }

            // [TypeProof], which `RootScreen` stands over everything.
            "type-proof" -> {
                game.show(GameState.Screen.LOBBY)
                game.releaseScene()
                return Plan(needsScene = false)
            }

            // THE INFO BRANCH, which the web does not have as a screen (its legal
            // links are the welcome board's footer, its licenses a page): the
            // gallery reads these two TV against TV. They are pages over the lobby
            // (`RootScreen`) and opaque paper, so nothing of the lobby under them
            // is dressed: no circuit (the surface is released, as `lobby-loading`
            // does), no room, no seats. The path is written the way the ⓘ writes
            // it: one page for the board, two for the list behind it, three for the
            // text of that list's first row.
            "info", "licenses", "license-text" -> {
                game.show(GameState.Screen.LOBBY)
                game.releaseScene()
                val pages = listOf(GameState.InfoRoute.Info, GameState.InfoRoute.Licenses,
                    GameState.InfoRoute.License(0))
                state.infoPath = pages.take(listOf("info", "licenses", "license-text").indexOf(id) + 1)
                return Plan(needsScene = false)
            }

            "lobby-empty" -> openLobby()

            // The scripted seats go on LAST, here and below: a refresh after this write
            // would read the empty, relay-less room and photograph four Open
            // placeholders instead of the party the scenario names.
            "lobby-joined" -> {
                openLobby()
                seat(state, scriptedSeats())
            }

            // The display's OWN link over the empty lobby: the two states of
            // [LinkOverlay] (the `set-link` effect), fabricated as the view the effect
            // would have set. The spent budget shows the button, which takes focus as
            // it does live — the card that shows the focus ring.
            "reconnecting", "disconnected" -> {
                openLobby()
                val gaveUp = id == "disconnected"
                state.link = GameState.LinkView(
                    if (gaveUp) "disconnected" else "reconnecting", if (gaveUp) 0 else 3, 5, gaveUp)
            }

            // THROUGH THE PICK WALK, not around it. A harness may fabricate its
            // INPUTS — a scripted roster, a named cup, WHICH random draw (its
            // privilege: a real one would make this a different circuit every
            // capture) — but everything downstream has to be the road the live lobby
            // drives: the same select-mode walk a host's pick takes, whose
            // track-change effect stages the preview and refreshes the card.
            //
            // Assigning `state.cupSlot` directly instead would photograph a cup card
            // floating on PAPER, and would hide the defect that costs most: a picked
            // lobby with no 3D preview behind it.
            "lobby-cup", "lobby-duo", "lobby-seats", "lobby-track",
            "lobby-tour", "lobby-random", "lobby-endless", "store-lobby", "screen-tour" -> {
                previewProgress(game)
                game.show(GameState.Screen.LOBBY)
                game.net.fakeRoom(if (id == "store-lobby") "PLAY" else ROOM_CODE)
                // WHICH circuit each card names is the SHARED TABLE's
                // (`galleryScenarios.js` carries `params.track`), arriving as
                // `--es ttpTrack`. Restating the ids here would be a second copy of the
                // gallery's own data, and the web column would drift off this one the
                // first time either changed.
                val drawn = when (id) {
                    "lobby-tour" -> JSONObject().put("mode", "tour")
                    "lobby-random" -> JSONObject().put("mode", "random").put("randomRaces", 4)
                    "lobby-endless" -> JSONObject().put("mode", "random").put("randomRaces", 0)
                    else -> null
                }
                game.net.applyPick(drawn ?: if (id == "lobby-track") trackPick() else cupPick())
                // The random pick's draw belongs to the ROOM BAG (entropy-seeded), so
                // the photographed circuit is pinned AFTER the pick, through the same
                // set-track walk a cup advance takes: the MODE stays what was picked,
                // only the preview is made deterministic. A cup previews its own
                // first race.
                if (drawn != null) game.net.setTrack(trackOverride ?: "powder")
                seat(state, when (id) {
                    "lobby-seats" -> mixedSeats()
                    // A guest hosts.
                    "lobby-duo" -> scriptedSeats(host = 1)
                    else -> scriptedSeats()
                })
            }

            // The race family. The pick carries the circuit, so `racing-sidewinder`
            // is the same code as `racing` with `--es ttpTrack sidewinder` — which is
            // also why the override goes through the pick rather than being written
            // onto the coordinator: a track this build does not ship is refused by
            // the walk, at the walk, instead of failing three steps later inside
            // ttp_session_begin.
            //
            // MATCHED ON `id`, NOT ON `key`, and `racing-sidewinder` is why the two
            // are worth keeping straight: the gallery's table gives every card a
            // unique `id` (the shot's filename) over a shared harness `key`, and this
            // switch is reached with the id. A case list that names only the keys
            // answers `unsupported` for every card that shares one — which is silent,
            // because unsupported is a legitimate answer.
            "countdown-1p", "countdown-2p", "countdown-3p", "countdown-4p",
            "countdown-final", "countdown-go",
            "racing", "racing-sidewinder", "race-1p", "race-2p", "race-3p",
            "race-beach", "race-snow", "race-backyard", "race-canyon", "race-playroom",
            "rocket", "monster", "hud-rocket", "hud-monster", "banana-aim",
            "paused", "paused-1p", "paused-3p",
            "reconnect", "reconnect-solo", "reconnect-2p", "reconnect-3p",
            "finished", "finished-1p", "finished-3p" -> {
                // UNLOCKED FIRST: the pick walk silently refuses a track in a
                // locked cup, and a fresh install has the Playroom locked, so its
                // card would photograph the attract race. `unlockAll` is the
                // engine's own dev override (the web's `?unlockAll=1`).
                Ttp.ttp_ui_progress_load(null, 1)
                game.show(GameState.Screen.RACE)
                // The web's paused card is a cup's: its way out reads "End cup".
                val pick = if (id.startsWith("paused")) cupPick() else trackPick()
                game.startDemoRace(pick, forceItem(id), players, seed)
                hold?.let {
                    if (Ttp.ttp_shot_hold(game.sessionHandle, TtpJson.arg(it)) == 0) {
                        Log.e(TAG, "the engine refused hold $it")
                    }
                }
            }

            // The boards. Fabricated rather than raced, and both halves of that are
            // deliberate:
            //
            //   the BOARD is fake, because the three dressings a viewer needs to
            //   compare (single race, mid-cup intermission, closing podium) are four
            //   races apart in a real cup, and a gallery that took ten minutes to
            //   capture would not be captured;
            //
            //   the VIEW is real. The board (`ttp_ui_preview_board_json`, the engine's
            //   fabrication over this same bench race) goes through
            //   `ttp_ui_results_view_json`, so the podium split, the AI suffix, the two phases, the row
            //   kinds and the footer are all the model's answers — a renamed field
            //   breaks the shot rather than quietly drawing a different board.
            //
            // THE BOARD IS BUILT IN `settle`, NOT HERE, and that is not tidiness: it
            // is composed from the RACE'S OWN FIELD, and the launch's grid top-up has
            // not run at this point in the walk — `sceneCars` still holds the four
            // seated cars. Fabricated here, all three boards photographed four rows
            // while the HUD frozen behind the glass showed places up to 8th, and the
            // two-column split and the late-joiner row were never drawn at all.
            "results", "results-1p", "results-dnf",
            "intermission", "intermission-1p", "intermission-times",
            "intermission-joiner", "intermission-endless",
            "podium", "podium-1p", "podium-crowded", "final-times" -> {
                // A card named after its first beat stays in it.
                state.boardHold = id == "intermission-times" || id == "final-times"
                game.show(GameState.Screen.RACE)
                game.startDemoRace(trackPick(), forceItem = null, humans = players, seed = seed)
            }

            // THE ONE CARD THAT IS A BEHAVIOUR RATHER THAN A PICTURE: results
            // straight into the next countdown, with no lobby step between. It is
            // raced for real (a cup pick, then the humans finished, then the live
            // race-over road, then the same advance walk the intermission's own
            // timer fires) precisely because a fabricated one would photograph a
            // countdown that proves nothing. If the cup chain is broken on this
            // shell, this card is what says so.
            "chain" -> {
                game.show(GameState.Screen.RACE)
                val cupId = firstCupId()
                    ?: throw IllegalStateException("the shipped catalogue has no cups")
                game.startDemoRace(
                    JSONObject().put("mode", "cup").put("cupId", cupId), null, players)
            }

            // THE PERF BENCH, and the one scenario that is NOT a gallery card:
            // there is no picture to photograph, so it is absent from
            // `galleryScenarios.js` on purpose. A live race — `players` autopiloted
            // seats starting at the back of an 8-car grid — with the readout
            // logging at 1 Hz and NO dressing at all: nothing freezes the field,
            // covers it with a board or hides a cell, because what is being priced
            // is a race being played. `debug.ttp.*` still pins the scale, the mask
            // and the rate over the top of it.
            //
            // It is bounded by the race itself: at the last lap the board goes up
            // and the numbers after that are a still. Measure inside it, and pin
            // the circuit (`--es ttpTrack`) — a lap's own cost varies by about 4 ms
            // here, so two runs on two tracks are two different questions.
            "bench" -> {
                PerfMonitor.bench()
                // Unlocked first, as the race cards are: a locked cup's track is
                // refused by the pick walk and the bench measures whatever screen
                // was up instead.
                Ttp.ttp_ui_progress_load(null, 1)
                game.show(GameState.Screen.RACE)
                game.startDemoRace(trackPick(), forceItem = null, humans = players)
            }

            // A CUP PLAYED THROUGH IN ONE PROCESS: the lobby, then every race of
            // the first cup chained by the live intermission, as a party plays it.
            // `bench` relaunches the app for every race, so it can never show
            // what one race leaves the next — which is the render-scale rule's
            // whole question about a cup (render_scale.h, kBarSec).
            "session" -> {
                PerfMonitor.bench()
                Ttp.ttp_ui_progress_load(null, 1)
                game.show(GameState.Screen.LOBBY)
                game.net.fakeRoom(ROOM_CODE)
                val pick = JSONObject().put("mode", "cup").put("cupId", firstCupId()
                    ?: throw IllegalStateException("the shipped catalogue has no cups"))
                game.net.applyPick(pick)
                after(SESSION_LOBBY_MS) {
                    game.show(GameState.Screen.RACE)
                    game.startDemoRace(pick, forceItem = null, humans = players)
                }
            }

            else -> return null
        }
        return Plan()
    }

    /**
     * What has to be written AFTER the screen has settled, immediately before the
     * shot — and the one place this harness is allowed to wait on real time, because
     * what it is waiting for is the race developing.
     *
     * [done] rather than a return, because three of these are themselves waits.
     */
    private fun settle(id: String, game: GameCoordinator, done: () -> Unit) {
        when (id) {
            "screen-tour" -> waitFor("live lobby", SCENE_TIMEOUT_MS, { game.display.hasPainted }) { painted ->
                if (!painted) return@waitFor
                after(3_500L) {
                    game.startDemoRace(cupPick(), null, players, seed, game.proto.countdownSeconds)
                    tourRace(game, done)
                }
            }
            // THE COUNTDOWN BANNER IS THE ONE PIECE OF CHROME THE RACE FLOW ALSO
            // WRITES, so it cannot be staged at stand-up. `startDemoRace` launches
            // with no countdown, which puts up GO the instant the race starts and
            // clears it about a second later — over the top of anything written
            // earlier. Writing it at stand-up + 1 s lands on the same beat as that
            // clear, and the clear usually wins, which reads as the view not
            // rendering rather than as a value being overwritten.
            //
            // Waiting past the clear makes it deterministic: after it, a running
            // race emits no further countdown effects, so nothing can take the
            // banner down again. Every countdown photograph the tvOS shell took
            // before it learned this was of no countdown at all.
            "countdown-1p", "countdown-2p", "countdown-3p", "countdown-4p",
            "countdown-final", "countdown-go" -> after(1_200L) {
                game.state.countdown = if (id == "countdown-go") Copy.go else "3"
                // The cup line a live cup puts up on this track: its place in its cup.
                game.state.countdownCupRace = GameState.CupRaceLine.of(TtpJson.obj(
                    Ttp.ttp_race_preview_cup_race_json(TtpJson.arg(raceTrack()))))
                done()
            }

            // Spin the field forward so it reads mid-race rather than as a start
            // grid, then FREEZE it: a held field spins no wheels and lays no rubber,
            // which is what makes a still photograph of a race look still.
            "paused", "paused-1p", "paused-3p" -> after(SPIN_MS) {
                // Through the real walk. `state.paused = true` would paint the
                // overlay over a race that is still running, and the pause the model
                // arbitrates (auto-pause, who may resume) would never have happened.
                game.pauseRace()
                done()
            }

            // `reconnect-solo` is the same card with one seat (`--ei ttpPlayers 1`
            // from the table's `players` param): the QR is sized off the CELL,
            // and the two arms of that rule are two pictures.
            "reconnect", "reconnect-solo", "reconnect-2p", "reconnect-3p" -> after(SPIN_MS) {
                dropOneSeat(game)
                done()
            }

            // One racer home while the rest race on. The FINISHER MUST BE A HUMAN:
            // the FINISHED card lives in a split-screen cell and the CPU fill has
            // none, so this asks the HUD which of the celled cars is leading rather
            // than assuming the roster's first.
            "finished", "finished-1p", "finished-3p" -> after(SPIN_LONG_MS) {
                finishLeader(game)
                waitFor("the finish card", POLL_MS * 100, { game.state.cells.any { it.finished } }) { _ ->
                    // With one player home everybody is, and the race's end would put
                    // its board over the card: stop asking, and drop the end it armed.
                    game.display.onSlowTick = null
                    game.clearIntermission()
                    done()
                }
            }

            // Race one of the cup, resolved: every human finished (their times are
            // the harness's fabricated input), which is exactly what the live
            // `allDone` road watches for. The slow tick then fast-forwards the bots,
            // the drain ends the race and the board goes up; the advance walk that
            // follows is the same one the intermission's own timer calls.
            "chain" -> after(SPIN_MS) {
                finishEveryHuman(game)
                waitFor("the cup board", SCENE_TIMEOUT_MS, { game.state.results != null }) { boarded ->
                    if (!boarded) {
                        Log.e(TAG, "failed $id: no cup board")
                        return@waitFor
                    }
                    if (testMissingScene) game.display.release()
                    game.advanceSeriesRace()
                    // A second press, into the launch, must change nothing.
                    after(200L) { game.advanceSeriesRace() }
                    // A fixed delay can expire while a slow surface is still covered.
                    waitFor("the next countdown", SCENE_TIMEOUT_MS, {
                        !game.state.stillUp && game.state.results == null && game.state.countdown != null
                    }) { counting ->
                        if (counting) done() else Log.e(TAG, "failed $id: no second countdown")
                    }
                }
            }

            else -> boardKind(id)?.let { showBoard(it, game, done) } ?: done()
        }
    }

    // Keep the penultimate race's full points tally and the final podium.
    private fun tourRace(game: GameCoordinator, done: () -> Unit) {
        waitFor("GO", SCENE_TIMEOUT_MS, { Ttp.ttp_racing(game.sessionHandle) != 0 }) { racing ->
            if (!racing) return@waitFor
            val series = TtpJson.obj(Ttp.ttp_race_series_state_json(game.net.roomHandle))
            val leg = series.optInt("raceIndex", -1)
            if (leg < 0) return@waitFor
            val final = leg + 1 == series.optInt("raceCount")
            val showStandings = leg + 2 == series.optInt("raceCount")
            if (leg == 0) {
                after(1_700L) { game.pauseRace() }
                after(3_000L) { game.resumeRace() }
            }
            val raceMs = when {
                leg == 0 -> 5_000L
                showStandings -> 3_000L
                final -> 4_000L
                else -> 0L
            }
            after(raceMs) {
                // Leave a CPU out on the road for the real batched finish.
                val field = game.sceneCars.sortedByDescending { it.cell }.toMutableList()
                // Mia finishes fourth and Theo takes the cup lead during the count.
                if (showStandings && field.size >= 4) field.add(3, field.removeAt(0))
                field.dropLast(if (final) 1 else 0).forEachIndexed { i, car ->
                    Ttp.ttp_force_finish(game.sessionHandle, TtpJson.arg(car.id.json), finishTime(i))
                }
                waitFor("tour results", SCENE_TIMEOUT_MS, { game.state.results != null }) results@{
                    val board = game.state.results ?: return@results
                    if (board.podium) {
                        after(board.racePhaseMs.toLong() + 2_200L) {
                            game.returnToLobby()
                            done()
                        }
                    } else if (showStandings) {
                        // Let the intermission advance itself after the rows have landed.
                        waitFor("final grid", SCENE_TIMEOUT_MS, { !game.state.boardUp }) { advanced ->
                            if (advanced) tourRace(game, done)
                        }
                    } else {
                        game.advanceSeriesRace()
                        tourRace(game, done)
                    }
                }
            }
        }
    }

    /**
     * Put a finished board up over the race.
     *
     * A PODIUM WAITS FOR ITS OWN REVEAL. `ResultsScreen` holds phase 1 for
     * `racePhaseMs` and then accounts the points out one at a time, and the title, the
     * medals and the footer all wait for the last one — so a shot taken before that is
     * a photograph of a board mid-sentence. The plain single-race board has no phases
     * and needs none of this.
     */
    private fun showBoard(kind: String, game: GameCoordinator, done: () -> Unit) {
        // The race stops with the board up: run on, its own end would put the live
        // board over this one a minute and a half later.
        Ttp.ttp_pause(game.sessionHandle)
        val board = previewBoard(kind)
        val series = TtpJson.obj(board).optJSONObject("series")
        val view = GameState.ResultsView.from(
            TtpJson.obj(Ttp.ttp_ui_results_view_json(board, Ttp.ttp_race_intermission_ms())),
            series?.let { TtpJson.optStr(it, "nextTrackId") }, series?.let { TtpJson.optStr(it, "cupId") })
        game.state.results = view
        // The preview numbers its drivers by the BENCH field, from 0; the room's seats,
        // and so the cars on the track, count from 1.
        game.state.carLooks = benchField().associate { EngineId.from(it.opt("peerIndex"))!!.json to game.state.look(it.optInt("carIndex"), it.optInt("colorIndex"), it.optInt("skinIndex")) }
        view?.next?.let {
            // No timer is armed on it, so the board stands however long it is up.
            game.state.intermissionDeadline = SystemClock.elapsedRealtime() + it.secs * 1_000.0
        }
        // phase 1 + the tally + a beat. The tally is bounded at the winner's gain times
        // a tick that is itself a fraction of phase 1, so twice the phase plus a second
        // clears it however slow the board.
        val settleMs = when {
            view?.twoPhase != true -> 0L
            game.state.boardHold -> BOARD_HOLD_MS
            else -> (view.racePhaseMs * 2 + 1_000).toLong()
        }
        after(settleMs, done)
    }

    /** The preview board a card shows (`ttp_ui_preview_board_json`'s kinds), or null
     *  for a card that is no board. */
    private fun boardKind(id: String): String? = when (id) {
        "results", "results-1p" -> "results"
        "intermission", "intermission-1p", "intermission-times" -> "intermission"
        "podium", "podium-1p", "final-times" -> "podium"
        "results-dnf", "intermission-joiner", "intermission-endless", "podium-crowded" -> id
        else -> null
    }

    // -- the fabricated inputs -------------------------------------------------

    /**
     * The pick a race scenario races: `--es ttpTrack` if given, else the CATALOGUE'S
     * FIRST circuit.
     *
     * NOT whatever boot previewed, and the difference is a whole capture. Boot
     * restores `tinytrack_last_track` from preferences, and a lobby scenario WRITES
     * that key as a side effect of its pick — so `lobby-random` (which pins its
     * preview to Powder) silently re-aimed every race card that followed it, and the
     * gallery's Race column came back a snow circuit while the web's was a beach.
     * Order-dependent, machine-dependent, and invisible: both pictures are of a
     * legitimate race.
     */
    private fun trackPick(): JSONObject {
        val id = trackOverride ?: firstTrackId()
        // No literal fallback. A hardcoded track id the catalogue does not hold
        // fails INSIDE the pick walk, a long way from the line that guessed it.
            ?: throw IllegalStateException("the shipped catalogue is empty — was ttp_ui_configure called?")
        return JSONObject().put("mode", "track").put("trackId", id)
    }

    /** The cup the card's circuit is in, else the catalogue's first. */
    private fun cupPick(): JSONObject {
        val catalog = TtpJson.obj(Ttp.ttp_ui_catalogue_json()).optJSONArray("catalog") ?: JSONArray()
        val cupId = (0 until catalog.length()).mapNotNull { catalog.optJSONObject(it) }
            .firstOrNull { it.optString("id") == trackOverride }?.let { TtpJson.optStr(it, "cup") }
            ?: firstCupId() ?: throw IllegalStateException("the shipped catalogue has no cups")
        return JSONObject().put("mode", "cup").put("cupId", cupId)
    }

    private fun firstTrackId(): String? {
        val catalog = TtpJson.obj(Ttp.ttp_ui_catalogue_json()).optJSONArray("catalog") ?: return null
        return catalog.optJSONObject(0)?.optString("id")?.ifEmpty { null }
    }

    /**
     * The couch the lobby cards dress: `ttp_ui_preview_progress_json`, loaded like a
     * saved record at the seam the live shell uses, so the stars and the lock are
     * still derived in C++ — and it touches no preference.
     */
    private fun previewProgress(game: GameCoordinator) {
        Ttp.ttp_ui_progress_load(Ttp.ttp_ui_preview_progress_json(), 0)
        // Through the LIVE road, which is the one place that re-reads the catalogue
        // and re-publishes the chooser. `null` skips the preference write.
        game.persistProgression(null)
    }

    /** The shipped catalogue's first cup. */
    private fun firstCupId(): String? {
        val cups = TtpJson.obj(Ttp.ttp_ui_catalogue_json()).optJSONArray("cups") ?: return null
        return cups.optJSONObject(0)?.let { TtpJson.optStr(it, "id") }
    }

    /**
     * The FROZEN previews force a boost: they spin the field for several seconds
     * before the shot, and a forced roulette is what fills their cells' item slots
     * on the way past the boxes. The web dresses its
     * frozen previews by hand for the same purpose ("so the cell item indicator
     * shows populated rather than a field of empty squares") — this reaches it
     * through the real pickup instead, which also exercises the filled slot's own
     * outline, shadow and icon.
     */
    private fun forceItem(id: String): String? = when (id) {
        "reconnect", "reconnect-solo", "reconnect-2p", "reconnect-3p",
        "finished", "finished-1p", "finished-3p" -> "boost"
        else -> null
    }

    /** The race the engine's bench field deals this card (`race_flow.h benchPlayers`). */
    private fun benchField(): List<JSONObject> {
        val field = TtpJson.obj(Ttp.ttp_race_bench_field_json(TtpJson.arg(raceTrack()), players, (seed ?: 1u).toDouble()))
            .optJSONArray("field") ?: JSONArray()
        return (0 until field.length()).map { field.getJSONObject(it) }
    }

    /** The scripted party's name for lobby seat [i]. */
    fun nameFor(i: Int): String = NAMES[i % NAMES.size]

    /** One scripted player per seat, each on its own livery and car model, so a
     *  photographed field shows different cars rather than several of the same. */
    private fun scriptedSeats(host: Int = 0): List<GameState.Seat> = benchField().filter { !it.optBoolean("ai") }.mapIndexed { i, row ->
        GameState.Seat(
            index = i, open = false, name = nameFor(i),
            colorIndex = i, carIndex = i, modelIndex = i, skinIndex = row.optInt("skinIndex"),
            // EVERYONE BUT THE HOST IS READY, which is the web harness's
            // `ready: s !== hostPeerIndex` and the state a real lobby sits in a beat
            // before Start. `ready = i != 1` instead left seat 1 with no mark at all
            // while seat 0 carried both eligibilities — so the dock photographed
            // three different card dressings and the ready check went unexercised on
            // the seat that should have had it.
            off = false, host = i == host, ready = i != host,
        )
    }

    /** Every state a seat can be in: a host, a ready driver, one still choosing, and
     *  a dropped seat under the longest name a phone can send. */
    private fun mixedSeats(): List<GameState.Seat> = scriptedSeats().map {
        when (it.index) {
            2 -> it.copy(ready = false)
            3 -> it.copy(name = "Maximiliane-Rose", off = true)
            else -> it
        }
    }

    /**
     * Publish the scripted party, PADDED BY THE MODEL.
     *
     * The padding rule is `ttp_ui_seat_grid_json`'s precisely so three shells cannot
     * pad differently, so this round-trips through it rather than topping the list
     * up here — the photographed grid is then the grid the live lobby draws.
     */
    private fun seat(state: GameState, seats: List<GameState.Seat>) {
        val wire = JSONArray()
        for (s in seats) wire.put(s.wire())
        val grid = TtpJson.arr(Ttp.ttp_ui_seat_grid_json(TtpJson.arg(wire.toString())))
        state.updateSeats(grid)
    }

    /** A finished board over the bench race this card launched — the engine's
     *  fabrication, shared with the web and tvOS harnesses. */
    private fun previewBoard(kind: String): ByteArray? =
        Ttp.ttp_ui_preview_board_json(
            TtpJson.arg(kind), TtpJson.arg(raceTrack()), players, (seed ?: 1u).toDouble(), -1)

    /** The circuit a race scenario launched on. */
    private fun raceTrack(): String = trackOverride ?: firstTrackId() ?: ""

    /** The preview boards' finishing time for place [i] (0 = the winner). */
    private fun finishTime(i: Int): Double =
        TtpJson.obj(previewBoard("results")).optJSONArray("order")?.optJSONObject(i)?.optDouble("time") ?: 0.0

    // -- the frozen previews' dressing ----------------------------------------

    /**
     * Float a reconnect QR over one racer's cell — the last one, so the leader's
     * card is not the one obscured.
     *
     * THROUGH THE PERFORMER, not around it. `show-reconnect` is a net-vocabulary
     * effect the walk emits when a seat drops, and `performNetEffect` is the switch
     * that performs it — already public, because the race walker hands it net ops in
     * place. What is fabricated is the INPUT (which seat dropped), which is the same
     * privilege every scenario here takes; the claim URL, the card payload and the
     * diff over the shown set all stay C++'s.
     */
    private fun dropOneSeat(game: GameCoordinator) {
        val dropped = game.sceneCars.filter { it.cell }.lastOrNull() ?: return
        val seat = JSONObject()
            .put("peerIndex", dropped.id.boxed())
            .put("name", dropped.name)
            .put("colorIndex", dropped.colorIndex)
        game.net.performNetEffect(JSONObject().put("op", "show-reconnect").put("seat", seat))
    }

    /** The leading car that owns a cell, home with a plausible time. */
    private fun finishLeader(game: GameCoordinator) {
        val cars = game.sceneCars
        val hud = game.display.hud()
        // The HUD's slot index is the ROSTER's (players grid at the back, behind the
        // CPU fill), so the celled cars are looked up by their roster index — not by
        // their index among themselves, which named some CPU's place.
        val best = cars.indices.filter { cars[it].cell }
            .minByOrNull { i -> hud.getOrNull(i)?.place ?: Int.MAX_VALUE } ?: return
        Ttp.ttp_force_finish(game.sessionHandle, TtpJson.arg(cars[best].id.json), finishTime(0))
    }

    /** Everybody home: the state the live `allDone` road watches for. */
    private fun finishEveryHuman(game: GameCoordinator) {
        for ((i, car) in game.sceneCars.filter { it.cell }.withIndex()) {
            Ttp.ttp_force_finish(game.sessionHandle, TtpJson.arg(car.id.json), finishTime(i))
        }
    }

    // -- waiting ---------------------------------------------------------------

    private fun after(ms: Long, block: () -> Unit) {
        main.postDelayed(block, ms)
    }

    /**
     * Poll [cond] on the main looper until it holds or the clock runs out, then run
     * [then] either way.
     *
     * A TIMEOUT IS NOT A FAILURE HERE, it is a warning plus a photograph: a shot of
     * whatever did come up is evidence, and a runner that gave up silently would
     * leave the gallery with a gap that looks like a deliberate one.
     *
     * On the main looper, and it has to be: every `ttp_*` call in this shell happens
     * on that thread (`shells/androidtv/CLAUDE.md` rule 1), and a poll thread reading
     * `hasScene` while the frame loop draws is a data race with no diagnostic.
     */
    private fun waitFor(what: String, timeoutMs: Long, cond: () -> Boolean, then: (Boolean) -> Unit) {
        val deadline = SystemClock.uptimeMillis() + timeoutMs
        fun poll() {
            if (cond()) { then(true); return }
            if (SystemClock.uptimeMillis() >= deadline) {
                Log.w(TAG, "timed out waiting for $what")
                then(false)
                return
            }
            after(POLL_MS) { poll() }
        }
        poll()
    }
}
