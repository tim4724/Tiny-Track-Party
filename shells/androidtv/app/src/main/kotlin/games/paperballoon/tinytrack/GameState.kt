package games.paperballoon.tinytrack

import android.graphics.Bitmap
import android.util.Log
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Rect
import org.json.JSONArray
import org.json.JSONObject

/**
 * Everything the Compose screens render from, and nothing else.
 *
 * The shape of this type is the shell's half of the project's central rule:
 * **C++ decides, the shell renders.** Every property below was produced by a
 * named `ttp_*` call and is stored verbatim — no view derives a rule, and nothing
 * in this file computes a game answer. When a value looks like it wants a
 * computed property, that is the signal the rule belongs in
 * `libttp-runtime/ttp/ui_model.cc` where the other shells can reach it too.
 *
 * Strings arriving from the model are KEYS plus data (`titleKey`, `racesKey`,
 * `newGameKey`), never composed English — see [Copy] for the tables that turn
 * them into words. That is why this holds `titleKey` and `cupName` as two fields
 * rather than one sentence.
 */
class GameState {

    /**
     * `ttp_ui.h`'s screen enum. The ORDER is the model's (`ui_model.cc`), and
     * `ttp_ui_back_effect` maps each to what BACK does.
     */
    enum class Screen { WELCOME, LOBBY, RACE }

    var screen by mutableStateOf(Screen.WELCOME)

    /**
     * What the 3D surface is doing behind the chrome. The lobby crossfades to the
     * live track preview once a scene is built.
     */
    var sceneVisible by mutableStateOf(false)

    /**
     * A cover holds the glass while the next scene builds under it, and how it will
     * leave ([DisplayHost.coverLift]); null from the moment it starts to. The race HUD
     * and the countdown wait it out: placed for the new scene's cells, they would sit
     * over the old one's picture.
     */
    var coverLift by mutableStateOf<DisplayHost.CoverLift?>(null)
    val stillUp: Boolean get() = coverLift != null

    /**
     * Whether the lobby's chrome stands. Over a race too while a START waits under its
     * cover, the only one that leaves with a cut: the lobby and the copy of its own
     * picture go in one frame, and the painted grid is under both. DERIVED, so whatever
     * takes that cover down takes the lobby with it.
     */
    val lobbyComposed: Boolean
        get() = screen != Screen.RACE || coverLift == DisplayHost.CoverLift.CUT

    /**
     * `ttp_ui_cover`'s answer — "none" | "boot". A full-bleed board over whichever
     * screen is up, and deliberately NOT a screen of its own: it is not navigable,
     * pushes nothing and has no back behaviour. See `ttp/ui_model.h`, and
     * [RootScreen]'s cover for why it never animates.
     *
     * The literal here is never the one a viewer sees: [GameCoordinator]'s init
     * asks the model for the real answer before the first composition, which it
     * has to because Compose draws long before `boot()` runs. Left to this
     * default the shell answered "no cover owed" for exactly the boot the cover
     * exists to cover, and what a viewer got was BLACK — the SurfaceView punches
     * through the paper windowBackground, so an undrawn surface is not paper, it
     * is a hole.
     */
    var cover by mutableStateOf("none")

    /**
     * The Filament backend the display came up on, "Vulkan" or "OpenGL", for the
     * info board's version line; empty until the first surface. [GameCoordinator.displayReady]
     * writes it from [DisplayHost.usingVulkan], which is the decision after any GL
     * retry — this shell picks the backend ([VulkanPolicy]), so the engine has
     * nothing to add.
     */
    var backend by mutableStateOf("")

    // -- the info branch -----------------------------------------------------

    /**
     * The lobby's ⓘ stack, deepest page last, empty when no legal board is up.
     *
     * **SHELL STATE, and the only navigation this app has that the model knows
     * nothing about.** `ttp_ui.h` owns the SCREENS a party moves through; this
     * branch is reachable only by the remote, pushes nothing on the wire, and no
     * phone can open or close it — so there is nothing here for the model to
     * decide. tvOS spells the same thing as a `NavigationStack` path
     * (`GameState.InfoRoute`); here it is a list because Compose has no stack of
     * its own and [RootScreen] renders the last entry.
     *
     * A LIST, not a single route, because BACK has to unwind: the license text
     * pops to the list, the list to the board, the board to the lobby, and only
     * an empty stack lets the press reach `ttp_ui_back_effect` (see
     * [MainActivity]).
     */
    var infoPath by mutableStateOf<List<InfoRoute>>(emptyList())

    /** A page on that stack: the info board, its license list, then one license's
     *  text (by index into [Legal.entries]). */
    sealed interface InfoRoute {
        data object Info : InfoRoute
        data object Licenses : InfoRoute
        data class License(val index: Int) : InfoRoute
    }

    /**
     * Where the licenses list is scrolled to, held ACROSS a drill-in.
     *
     * [RootScreen] composes only the deepest page, so the list leaves the
     * composition entirely while a license text is up and a `remember`ed state
     * goes with it — which put a viewer who read the 33rd row's licence back at
     * the 1st on the way out, thirty presses from where they were. tvOS gets this
     * from `NavigationStack`, which keeps a popped page's state; here the state
     * outlives the page by living on this object.
     *
     * A Compose type in the shell's state holder, which is what this class is:
     * it already holds a `Bitmap` and a screenful of `mutableStateOf`. Nothing in
     * the model knows the list exists.
     */
    val licensesList = LazyListState()

    // -- room (the join ticket) ---------------------------------------------

    var roomCode by mutableStateOf("")
    var joinUrl by mutableStateOf("")

    /**
     * Rendered by ZXing. The URL composition is shared C++ (`session.h`'s
     * `join_url`); only the bitmap is per-platform.
     */
    var joinQr by mutableStateOf<Bitmap?>(null)

    // -- the circuit ---------------------------------------------------------

    /**
     * The circuit on screen, by name: the one the lobby camera is on, and from the
     * launch to the end of its results board the one being raced. Null before any.
     */
    var track by mutableStateOf<Track?>(null)

    /** A catalogue track; [cupName] is null for one in no cup. */
    data class Track(val id: String, val name: String, val cupName: String?)

    // -- lobby ---------------------------------------------------------------

    /**
     * One entry per grid cell, already padded to `maxPlayers` with open seats by
     * `ttp_ui_seat_grid_json`. The padding is the model's job precisely so three
     * shells cannot pad differently. Compose compares the whole grid by value,
     * so an identical refresh publishes nothing.
     */
    var seats by mutableStateOf<List<Seat>>(emptyList())

    fun updateSeats(grid: JSONArray) {
        seats = (0 until grid.length()).mapNotNull { i ->
            grid.optJSONObject(i)?.let { Seat.from(it, i) }
        }
    }

    data class Seat(
        val index: Int,
        val open: Boolean,
        val name: String,
        val colorIndex: Int,
        val carIndex: Int,
        val modelIndex: Int,
        /**
         * A held seat whose phone dropped. Dimmed, deliberately NOT removed — the
         * seat is still theirs to come back to.
         */
        val off: Boolean,
        val host: Boolean,
        val ready: Boolean,
    ) {
        /**
         * The seat as `ttp_ui_seat_grid_json` wants it back — the padding rule is
         * the model's, so a shell that wants a padded grid hands its seats over
         * rather than padding them itself.
         */
        fun wire(): JSONObject = if (open) JSONObject().put("open", true) else JSONObject()
            .put("open", false)
            .put("name", name)
            .put("colorIndex", colorIndex)
            .put("carIndex", carIndex)
            // `connected`, NOT `off`. The grid model TAKES a roster row and
            // DERIVES the dimming from it (ttp_ui.h: roster_seats answers
            // `connected`, seat_grid answers `off`) — so sending `off` sends a key
            // it does not read, leaves `connected` absent, and every seat comes
            // back dimmed. On tvOS that cost every lobby and results photograph
            // the shell ever took: the whole dock at 50%, in the gallery that
            // exists to verify the look.
            .put("connected", !off)
            .put("modelIndex", modelIndex)
            .put("host", host)
            .put("ready", ready)

        companion object {
            fun open(index: Int) = Seat(index, true, "", 0, 0, 0, false, false, false)

            /** Transcription only: no field computed, defaulted to something the model did not say, or renamed. */
            fun from(d: JSONObject, index: Int) = Seat(
                index = index,
                // `open` is the model's own word for a padded placeholder;
                // everything else on the record is absent when it is true.
                open = d.optBoolean("open"),
                name = TtpJson.optStr(d, "name") ?: "",
                colorIndex = d.optInt("colorIndex"),
                carIndex = d.optInt("carIndex"),
                modelIndex = d.optInt("modelIndex"),
                off = d.optBoolean("off"),
                host = d.optBoolean("host"),
                ready = d.optBoolean("ready"),
            )
        }
    }

    /**
     * `CAR_MODELS`, from the protocol manifest, held once so a seat card can look
     * its baked thumbnail up by NAME. The seat grid answers a `modelIndex` and the
     * renders are filed under the model's id, and this is the table between them —
     * held here rather than re-read per seat because it never changes after boot.
     */
    var carModels: List<String> = emptyList()

    /**
     * The couch's RECORD: one row per cup, straight off `ttp_ui_catalogue_json`.
     *
     * **The lobby SHOWS the record** (`docs/native-port/shells.md`), and that is a
     * fourth obligation the other three do not imply: a shell can bank, persist and
     * publish stars correctly and still never show the couch a single one — the
     * reward arc then exists only on the phones, which is where nobody is looking.
     *
     * Every number here is DERIVED IN C++ off the stamped catalogue: the star
     * thresholds, the Playroom lock and the unlock progress. A shell that
     * recomputed one has copied a rule that will drift.
     */
    val cups = mutableStateListOf<CupRow>()

    /** The catalogue's `stars`: the couch's total over every cup, and the most it can hold. */
    var starsEarned by mutableStateOf(0)
    var starsTotal by mutableStateOf(0)

    data class CupRow(
        val id: String,
        val name: String,
        /** 0..3. */
        val stars: Int,
        val locked: Boolean,
        /** Only on a locked row: how far along its unlock is, in stars. */
        val unlockDone: Int,
        val unlockNeed: Int,
    ) {
        companion object {
            fun from(d: JSONObject): CupRow? {
                val id = d.optString("id").ifEmpty { return null }
                return CupRow(
                    id = id,
                    name = TtpJson.optStr(d, "name") ?: id,
                    stars = d.optInt("stars"),
                    locked = d.optBoolean("locked"),
                    unlockDone = d.optInt("unlockDone"),
                    unlockNeed = d.optInt("unlockNeed"),
                )
            }
        }
    }

    /**
     * `ttp_ui_shelf_mark_room_json`: the shelf row the pick stands on and the track
     * name under it. Both null when no row is marked.
     */
    var shelfMark by mutableStateOf(ShelfMark(null, null))

    data class ShelfMark(val cupId: String?, val subtitle: String?)

    /** `ttp_ui_cup_slot_json`. Null before the host has picked anything, and the whole card is hidden then.
     *  The live lobby fills it from `ttp_ui_cup_slot_room_json`. */
    var cupSlot by mutableStateOf<CupSlot?>(null)

    data class CupSlot(
        val nameKey: String,        // "random" | "cup" | "track" | "tour"
        val name: String?,
        val racesKey: String,       // "one" | "endless" | "count" -> Copy.races
        val raceCount: Int,
        val maps: List<Map>,
        val cupId: String?,
    ) {
        data class Map(
            val index: Int,
            /**
             * Null is an undrawn chip: random, the tour, and a locked rung. A cup
             * chip names its circuit.
             */
            val trackId: String?,
            /**
             * The race's running order on a fixed run (1..N); 0 stands in for absent
             * — an exact track and an endless run have nothing to number.
             */
            val n: Int,
            /**
             * The undrawn chip's own cup wash (the tour's ladder). Null on a "?"
             * chip means the picker's neutral grey — an unknown must not borrow the
             * drawn race's colour.
             */
            val cup: String?,
            /**
             * A LOCKED rung of the tour's ladder — `{trackId: null, cup, locked}`.
             * It is not an undrawn race: the chip shows the ladder without selling
             * the cup as a race, and the races pill never counts it.
             */
            val locked: Boolean,
            /** What a "?" chip shows: "?" unless the chip says otherwise (endless carries ∞). */
            val glyph: String,
        )

        companion object {
            fun from(d: JSONObject): CupSlot? {
                if (d.length() == 0) return null
                val rawMaps = d.optJSONArray("maps") ?: JSONArray()
                val maps = (0 until rawMaps.length()).map { i ->
                    val m = rawMaps.optJSONObject(i) ?: JSONObject()
                    Map(
                        index = i,
                        // Null/absent is an UNDRAWN race, and it must stay null: an
                        // empty-string id would ask the schematic for a track that
                        // does not exist instead of drawing the "?" chip.
                        // optStr: an UNDRAWN race is spelled JSON null, and
                        // optString would make it the string "null" — which is not
                        // empty, so the "?" chip would never draw and the tile would
                        // ask the schematic for a track named "null".
                        trackId = TtpJson.optStr(m, "trackId"),
                        // 0 stands in for absent (the web tests `m.n != null`):
                        // only a fixed run numbers its chips, and an i+1 default
                        // badges "1" onto single-map cards the web leaves bare.
                        n = m.optInt("n", 0),
                        cup = TtpJson.optStr(m, "cup"),
                        // The tour's ladder shows its LOCKED rungs. Undecoded, a
                        // locked cup painted as an ordinary undrawn "?" — the one
                        // distinction the chip row exists to draw.
                        locked = m.optBoolean("locked"),
                        // Endless random's lone undrawn chip carries ∞.
                        glyph = if (d.optString("racesKey") == "endless") "∞" else "?",
                    )
                }
                return CupSlot(
                    nameKey = d.optString("nameKey"),
                    name = TtpJson.optStr(d, "name"),
                    racesKey = d.optString("racesKey"),
                    raceCount = d.optInt("raceCount"),
                    maps = maps,
                    cupId = TtpJson.optStr(d, "cupId"),
                )
            }
        }
    }

    // NO `canStart` HERE, and its absence is the design. The readiness gate is
    // `ttp_ui_all_racers_ready`, and the thing it gates is the HOST'S PHONE — this
    // display re-checks it when a START_GAME arrives (`ttp_race_start_json` asks
    // again) and has nothing of its own to enable. A Start button on the TV was a
    // second road into startRace, i.e. a duplicate authority rather than a missing
    // affordance.

    // -- race ----------------------------------------------------------------

    /**
     * One per split-screen cell, in the order `ttp_display_cells` named them, with
     * the rect the RENDERER letterboxed for that cell.
     */
    val cells = mutableStateListOf<CellHUD>()

    /**
     * What a HUD tick can move in a cell. Its own object, kept across ticks, so a
     * place, a lap or an item invalidates only what READS it: read in a draw lambda,
     * it redraws one layer and recomposes nothing.
     */
    class CellLive {
        var place by mutableIntStateOf(0)
        var lap by mutableIntStateOf(0)
        var totalLaps by mutableIntStateOf(0)
        /** `TTP_ITEM_*` as a key, or null for an empty slot. Never shown while finished. */
        var item by mutableStateOf<String?>(null)
    }

    data class CellHUD(
        val index: Int,
        /**
         * Whose cell this is. Carried so the item slot can find this car's pickup
         * counter — the slot re-spins on a fresh PICKUP, not on the item changing,
         * and those differ when a box re-rolls the same id.
         */
        val car: EngineId,
        /** Top-left origin, in AUTHORED pixels: the ABI's fractions through [toAuthored]. */
        val rect: CellRect,
        val name: String,
        val colorIndex: Int,
        /**
         * The car MODEL index — what `--icon-car` paints the monster chip's cab
         * with. The MODEL's body tone, not the livery: the livery (`colorIndex`)
         * only ever paints the name chip.
         */
        val carIndex: Int,
        val live: CellLive,
        val finished: Boolean,
        /**
         * Null unless the row is TIMED. A forfeit resolved at the flag is
         * `finished` with no time, and printing "0.0s" for it would be a lie the
         * packed block deliberately makes distinguishable.
         */
        val finishTime: Double?,
        val reconnecting: Boolean,
        /** The claim URL this seat's phone should scan to come back. Only set while reconnecting. */
        val reconnectUrl: String?,
    ) {
        val place get() = live.place
        val lap get() = live.lap
        val totalLaps get() = live.totalLaps
        val item get() = live.item
    }

    /**
     * The three-player grid's free tile in AUTHORED pixels (`ttp_display_spare_rect`),
     * null at any other split. The renderer fills it with paper; [RacePanel] draws on it.
     */
    var spare by mutableStateOf<Rect?>(null)

    /**
     * The map's dots, `ttp_display_map_step`'s answer: slot, x, y, flags per cell in
     * [cells]' order, x and y in the schematic's 256-unit box. Written in place, so a
     * draw lambda reads [mapTick] first, which moves when the array has.
     */
    val mapDots = FloatArray(DisplayHost.MAP_DOTS * DisplayHost.MAP_DOT_STRIDE)
    var mapTick by mutableIntStateOf(0)

    /** "3" / "2" / "1" / "GO!" / null. */
    var countdown by mutableStateOf<String?>(null)

    /** The cup line under the start lights, null outside a cup. [final] is a
     *  cup's last race, which wears red. */
    data class CupRaceLine(val text: String, val final: Boolean) {
        companion object {
            /** `cupRace` as a show-countdown beat carries it, and as
             *  `ttp_race_preview_cup_race_json` answers it for the gallery;
             *  null without one. */
            fun of(c: JSONObject?): CupRaceLine? {
                if (c == null || !c.has("key")) return null
                val key = c.getString("key")
                return CupRaceLine(
                    Copy.cupRace(key, c.optInt("race"), if (c.has("of")) c.getInt("of") else null),
                    final = key == "final_race",
                )
            }
        }
    }
    var countdownCupRace by mutableStateOf<CupRaceLine?>(null)

    /** The last launch's count (`start-countdown`'s `seconds`), which the
     *  countdown strip lays its beats out from; 0 until a launch names one. */
    var countdownSteps by mutableStateOf(0)
    var paused by mutableStateOf(false)

    /**
     * The `set-link` payload: the display's OWN relay link as the viewer should
     * see it. `state` is connected | reconnecting | disconnected; the counter is
     * the kit's; `button` is whether a RECONNECT is on offer.
     */
    data class LinkView(val state: String, val attempt: Int, val max: Int, val button: Boolean) {
        companion object {
            fun from(e: JSONObject) = LinkView(
                e.optString("state", "connected"), e.optInt("attempt", 0),
                e.optInt("max", 0), e.optBoolean("button", false))
        }
    }

    /** The link while anything but connected, else null. Drawn by [LinkOverlay]
     *  over everything, the boot cover included: a boot with no relay must say so. */
    var link by mutableStateOf<LinkView?>(null)

    /**
     * The BOOST item icon's chevron accent for the biome the current scene
     * resolved to. `ttp_theme_boost_icon(biome)` answers it, and it is one of
     * exactly two colours a shell may ask the theme for. Wanting a third means the
     * look is being rebuilt in the UI layer instead of by the renderer.
     *
     * Kept as the ABI's own 0xRRGGBB rather than a Color: what consumes it is the
     * `--icon-accent` SUBSTITUTION into the shared SVG, which needs the hex back.
     */
    var boostAccent by mutableStateOf(ItemIcon.DEFAULT_ACCENT)

    // -- results -------------------------------------------------------------

    /**
     * `ttp_ui_results_view_json`. The same board goes on the wire to the phones
     * (`ttp_ui_standings_json`), so the TV and the phones can never tell different
     * stories.
     */
    var results by mutableStateOf<ResultsView?>(null)

    /** The results board is up. Over the race only: a return to the lobby emits no
     *  `hide-results`, so the board alone would stand on over the lobby. */
    val boardUp: Boolean get() = screen == Screen.RACE && results != null

    /**
     * Which car model each racer on the board drives, by [ResultsView.Row.id]. The
     * board itself does not say; a row with no entry gets no picture.
     */
    var carIndexes by mutableStateOf<Map<String, Int>>(emptyMap())

    /**
     * HARNESS ONLY: the board stays on its race rows instead of moving on to the
     * standings, so a card can photograph the first beat.
     */
    var boardHold by mutableStateOf(false)

    data class ResultsView(
        val podium: Boolean,
        val intermission: Boolean,
        /** PHASE 2's header. Phase 1 uses [raceTitleKey] — crowning a champion while rows can still overtake would mark the wrong one. */
        val titleKey: String,       // -> Copy.title
        /** PHASE 1's header: still just "race 4 of 4". */
        val raceTitleKey: String,
        val cupName: String?,
        val sub: Sub?,
        /**
         * **A CUP BOARD IS TWO PHASES** (`ttp_ui.h`). [raceRows] is who won the
         * RACE, in finishing order with lap times, and it holds for [racePhaseMs];
         * then it becomes [listRows], the cup table it rewrote, in standings order
         * with points. A shell that paints only listRows states the delta and never
         * shows the change.
         */
        val twoPhase: Boolean,
        val racePhaseMs: Double,
        val raceRows: List<Row>,
        val listRows: List<Row>,
        val next: Next?,
        val newGameKey: String,     // -> Copy.newGame
        /** The cup the series is about. The series' too, as [Next.trackId] is; a mixed one
         *  has an id of its own, which no cup in [cups] has. */
        val cupId: String?,
    ) {
        data class Sub(val key: String, val cupName: String, val race: Int, val of: Int?)

        /**
         * `secs` is a SNAPSHOT taken when the board was composed. What the board draws
         * off is [intermissionDeadline].
         *
         * [trackId] is the series', not the board's: whoever decodes the board hands it in.
         */
        data class Next(val trackName: String, val secs: Int, val trackId: String?)

        /**
         * One board row, exactly as `rowValue` emits it.
         *
         * Note what is NOT here: no `place` and no `dnf`. The model sends neither —
         * rank is the row's POSITION (which is why the podium's offset matters), and
         * "did not finish" is `finished == false`. A decoder that invented those two
         * fields would be re-deriving the model's answer in Kotlin.
         */
        data class Row(
            /** `playerId`, kept as the identity's JSON so it is stable across re-decodes. */
            val id: String,
            val name: String,
            val ai: Boolean,
            val colorIndex: Int,
            val finished: Boolean,
            val time: Double?,
            /**
             * A seat that joined mid-race and races next. Such a row carries NOTHING
             * ELSE — `rowValue` returns early — so every other field here is its
             * neutral value, by the model's design.
             */
            val joining: Boolean,
            val points: Int?,
            val gained: Int?,
            /**
             * What this row had coming IN.
             *
             * On every `time_gain` and `points` row, and it is the whole reason the
             * total can CLIMB rather than jump: phase 1 shows this, phase 2 counts
             * up to `points`. **No shell subtracts `gained` for itself** — the model
             * sends the before-value precisely so nobody has to.
             */
            val pointsBefore: Int?,
            /** 1|2|3 on the podium's top three. */
            val medal: Int?,
            /** `time` | `time_gain` | `points` | `joining` — which trailing cell. */
            val kind: String?,
        )

        companion object {
            fun from(d: JSONObject, nextTrackId: String?, cupId: String?): ResultsView? {
                if (d.length() == 0) return null
                val sub = d.optJSONObject("sub")?.let {
                    Sub(
                        it.optString("key"), TtpJson.optStr(it, "cupName") ?: "", it.optInt("race"),
                        if (it.has("of") && !it.isNull("of")) it.optInt("of") else null,
                    )
                }
                val next = d.optJSONObject("next")?.let {
                    Next(it.optString("trackName"), it.optInt("secs"), nextTrackId)
                }
                return ResultsView(
                    podium = d.optBoolean("podium"),
                    intermission = d.optBoolean("intermission"),
                    titleKey = d.optString("titleKey"),
                    raceTitleKey = d.optString("raceTitleKey"),
                    cupName = TtpJson.optStr(d, "cupName"),
                    sub = sub,
                    twoPhase = d.optBoolean("twoPhase"),
                    racePhaseMs = d.optDouble("racePhaseMs", 0.0),
                    // `raceRows`, NOT `podiumRows` — read ttp_ui.h, never a
                    // sibling shell's transcription of it. A key this ABI does
                    // not answer decodes to an EMPTY LIST rather than to an
                    // error, so the board it feeds is simply a phase short and
                    // says nothing about it.
                    raceRows = rows(d.optJSONArray("raceRows")),
                    listRows = rows(d.optJSONArray("listRows")),
                    next = next,
                    newGameKey = d.optString("newGameKey"),
                    cupId = cupId,
                )
            }

            private fun rows(a: JSONArray?): List<Row> {
                if (a == null) return emptyList()
                return (0 until a.length()).mapNotNull { i ->
                    val d = a.optJSONObject(i) ?: return@mapNotNull null
                    Row(
                        // `playerId`, not `id`. Falling back to the name keeps a row
                        // identifiable even if the model ever omitted it; a fresh
                        // random id would make every re-decode a new row and
                        // re-animate the board.
                        id = EngineId.from(d.opt("playerId"))?.json ?: (TtpJson.optStr(d, "name") ?: ""),
                        name = TtpJson.optStr(d, "name") ?: "",
                        ai = d.optBoolean("ai"),
                        colorIndex = d.optInt("colorIndex"),
                        finished = d.optBoolean("finished"),
                        // `time` is explicitly null for a car that did not finish,
                        // so null here IS the DNF signal — there is no separate flag.
                        time = if (d.has("time") && !d.isNull("time")) d.optDouble("time") else null,
                        joining = d.optBoolean("joining"),
                        points = if (d.has("points") && !d.isNull("points")) d.optInt("points") else null,
                        gained = if (d.has("gained") && !d.isNull("gained")) d.optInt("gained") else null,
                        pointsBefore = if (d.has("pointsBefore") && !d.isNull("pointsBefore"))
                            d.optInt("pointsBefore") else null,
                        medal = if (d.has("medal") && !d.isNull("medal")) d.optInt("medal") else null,
                        kind = d.optString("kind").ifEmpty { null },
                    )
                }
            }
        }
    }

    /**
     * When the next race starts by itself, in ms of `SystemClock.elapsedRealtime`;
     * null outside an intermission. What the "Next race" button fills towards.
     */
    var intermissionDeadline by mutableStateOf<Double?>(null)

    // -- diagnostics ---------------------------------------------------------

    /**
     * Bumped every time a car takes a FRESH pickup, keyed by identity.
     *
     * The item slot re-spins its slot machine even when the new item is the same id
     * as the old one, so "did the item change" is not the trigger — a pickup is.
     * The model decides when one happened (`item-pickup`); this is the counter the
     * HUD animates off.
     */
    val itemPickupTick = mutableStateMapOf<EngineId, Int>()

    /**
     * Bumped when the sim's reveal gate opens on a car's item (`item-ready`): a
     * slot still spinning lands on it, because a press buffered during the spin
     * fires on that same tick.
     */
    val itemReadyTick = mutableStateMapOf<EngineId, Int>()

    /**
     * The last thing that went wrong, and the ONLY channel this app has for saying
     * so.
     *
     * It logs as well as publishing, and that is not debug scaffolding: a TV has no
     * console, no devtools and no way for a viewer to report anything but "the
     * screen is black". Every failure path in this shell is a silent one by
     * construction — a missing material degrades quietly, a rejected scene build
     * leaves the previous frame up — so the one place they converge has to be
     * audible in `adb logcat`.
     */
    var lastError by mutableStateOf<String?>(null)
        private set

    fun fail(message: String) {
        lastError = message
        Log.e("ttp", message)
    }

    /** Whatever it said is no longer true. See the room-ready hook. */
    fun clearError() { lastError = null }
}
