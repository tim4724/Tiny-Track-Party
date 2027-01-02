import Foundation
import notify
import UIKit

/// Stands each screen up from fake data, so it can be photographed without a
/// relay, a phone, or a party.
///
/// The tvOS twin of `public/display/TestHarness.js`, and the scenario ids are
/// shared: `public/shared/galleryScenarios.js` is the one list, read by the live
/// web gallery, by both capture scripts and by the coverage test. A scenario that
/// exists here and not there is a screenshot nothing asks for; one that exists
/// there and not here shows up as a missing card, which is the failure mode you
/// want (visible) rather than the other one (silently stale).
///
/// MATCH THE TABLE'S `id`, NOT THE WEB'S `key`. Several cards share one web
/// harness key with different query params (the lobby, three ways), and this
/// switch reads the id — so `lobby-tour` is a case and `lobby` is not. Cases
/// named after keys drifted here unnoticed for four scenarios, because a case
/// nothing dispatches to just falls to `default` and reports the screen as one
/// this platform does not have.
///
/// The performance runs (`bench` and `session`) and the `screen-tour` recording
/// have no still cards in that table.
///
/// DEV-ONLY, reached by nothing on the shipping path: `GameCoordinator.boot()`
/// never calls this, and it runs only when the launch arguments carry
/// `-ttpScenario`. It is compiled into the app rather than kept behind a flag
/// because the screenshot test has to launch the SHIPPING binary for the picture
/// to mean anything.
///
/// WHAT IT MAY NOT DO is invent a rule. Every value below is either obviously
/// fake data (names, times) or comes from the same `ttp_*` call the live screen
/// uses. A harness that composed its own results board would photograph a screen
/// the game cannot produce.
@MainActor
enum Scenarios {

    /// The launch argument the screenshot runner passes. `nil` in normal use.
    static var requested: String? {
        UserDefaults.standard.string(forKey: "ttpScenario")
    }

    /// Whether a scene change goes under a cover and a cup's next circuit is built
    /// ahead. A card photographs the scene itself, so only a party and the
    /// scenarios that play one do.
    static var coversScenes: Bool { [nil, "chain", "session", "screen-tour"].contains(requested) }

    /// A card's race moment, from an optional `-ttpHold <json>` — the table's
    /// `hold` (`galleryScenarios.js`), which `ttp_shot_hold` arms on the race.
    ///
    /// READ OFF THE RAW ARGUMENTS, not `UserDefaults` like its neighbours: the
    /// argument domain parses a value as a property list, so `{"simMs":5000}`
    /// arrives as a dictionary and `string(forKey:)` answers nil — every held
    /// card then shot on the old clock with nothing saying why.
    static var hold: String? {
        let args = ProcessInfo.processInfo.arguments
        guard let i = args.firstIndex(of: "-ttpHold"), i + 1 < args.count,
              !args[i + 1].isEmpty else { return nil }
        return args[i + 1]
    }

    /// The circuit a card names (`params.track`), from an optional `-ttpTrack`.
    static var track: String? {
        UserDefaults.standard.string(forKey: "ttpTrack").flatMap { $0.isEmpty ? nil : $0 }
    }

    /// The seed a card pins (`params.seed`) for its race or its lobby's cars, from an
    /// optional `-ttpSeed N`; nil lets the launch draw its own, as live play does.
    static var seed: UInt32? {
        let n = UserDefaults.standard.integer(forKey: "ttpSeed")
        return requested != nil && n > 0 ? UInt32(n) : nil
    }

    /// How many PLAYER seats a scenario stands up, from an optional
    /// `-ttpPlayers N` (read the same way `-ttpScenario` and `-ttpTrack` are).
    ///
    /// Four is the 2x2 grid the web's `racing` card photographs, and is what the
    /// gallery wants everywhere. The BENCH is what varies it: a split-screen
    /// cell is most of the frame's cost, so a frame number for one player and a
    /// frame number for four are not the same measurement, and comparing the
    /// three platforms means driving each of them across the same set.
    static var playerCount: Int {
        let n = UserDefaults.standard.integer(forKey: "ttpPlayers")
        return n > 0 ? n : 4
    }

    /// Set once the screen has been standing for a few frames, and read by the
    /// UI test as an accessibility identifier.
    ///
    /// THIS IS THE PART THAT DECIDES WHETHER THE SHOTS ARE USABLE. A bare
    /// `sleep(2)` in the test would photograph a cold Metal shader compile about
    /// one run in five, and the gallery would fill with half-loaded scenes that
    /// nobody looks at closely enough to catch. The web capture waits on
    /// `__scene && __engine` then `document.fonts.ready` for exactly this reason.
    ///
    /// A plain static rather than @Published: an enum cannot hold one, and the
    /// only reader is an accessibility identifier the UI test polls.
    static var ready = false

    static let readyIdentifier = "ttp-ready"

    /// The link overlay over whatever the scenario stood up, on and off at each post of
    /// `ttp.link`: a scenario has no relay to lose, and `InfoBoardTests` needs the loss
    /// to come while a board has the remote.
    static func armLink(_ state: GameState) {
        var token: Int32 = 0
        notify_register_dispatch("ttp.link", &token, .main) { _ in
            MainActor.assumeIsolated {
                state.link = state.link == nil
                    ? LinkView(["state": "reconnecting", "attempt": 1, "max": 5, "button": false]) : nil
            }
        }
    }

    /// What the root reports when `apply` refuses a scenario. A screen this
    /// platform does not have is not a failure; it is a gap the gallery shows.
    static let unsupportedIdentifier = "ttp-unsupported"

    /// The BENCH ROSTER: `n` player seats for a field nobody joined, decided by
    /// the engine rather than invented here (`race_flow.h benchPlayers`, behind
    /// `ttp_race_bench_field_json`). Names, liveries and cars all come from it.
    ///
    /// This file used to spell its own — Ann/Bo/Cy/Di — and the screens gallery
    /// exists to put three platforms' columns side by side, where a renamed seat
    /// is a difference about nothing under inspection. It is the reason
    /// `benchPlayers` exists at all; its header names this harness.
    ///
    /// The answer is a whole launch (players plus the CPU fill that tops the
    /// grid up); the PLAYER rows are the ones it did not mark `ai`. The circuit
    /// does not reach the roster — the field is built from the configured world
    /// — but the call takes one because it IS the launch, so it is handed
    /// whatever is about to be raced.
    static func benchRoster(_ n: Int, track: String) -> [[String: Any]] {
        let bench = TTP.obj(TTP.strOrEmpty(ttp_race_bench_field_json(track, Int32(n), 0)))
        return (bench["field"] as? [[String: Any]] ?? []).filter { $0["ai"] as? Bool != true }
    }

    /// The same roster as lobby SEATS. One car model each, so a photographed
    /// dock shows different cars rather than four of the same.
    private static func players(_ n: Int, track: String, host: Int = 0) -> [GameState.Seat] {
        benchRoster(n, track: track).enumerated().map { i, row in
            GameState.Seat(index: i, open: false, name: row["name"] as? String ?? "",
                           colorIndex: int(row["colorIndex"]) ?? i,
                           carIndex: int(row["carIndex"]) ?? i,
                           modelIndex: i, skinIndex: int(row["skinIndex"]) ?? 0,
                           off: false, host: i == host, ready: i != host)
        }
    }

    /// Every state a seat can be in: a host, a ready driver, one still choosing,
    /// and a dropped seat under the longest name a phone can send (the web's
    /// `?seats=mixed`).
    private static func mixedSeats(track: String) -> [GameState.Seat] {
        players(4, track: track).map { s in
            GameState.Seat(index: s.index, open: false,
                           name: s.index == 3 ? "Maximiliane-Rose" : s.name,
                           colorIndex: s.colorIndex, carIndex: s.carIndex, modelIndex: s.modelIndex, skinIndex: s.skinIndex,
                           off: s.index == 3, host: s.host, ready: s.index == 1 || s.index == 3)
        }
    }

    /// The cup the card's circuit is in, else the first.
    private static func cupPick() -> [String: Any] {
        let catalogue = TTP.obj(ttp_ui_catalogue_json())
        let row = (catalogue["catalog"] as? [[String: Any]] ?? []).first { $0["id"] as? String == track }
        guard let cup = row?["cup"] ?? (catalogue["cups"] as? [[String: Any]])?.first?["id"] else {
            preconditionFailure("the shipped catalogue has no cups")
        }
        return ["mode": "cup", "cupId": cup]
    }

    /// A count out of a `ttp_*` JSON answer. `JSONSerialization` hands numbers
    /// back as `NSNumber`, and a null carIndex (a seat that never picked) has to
    /// stay absent rather than collapsing to 0.
    private static func int(_ v: Any?) -> Int? { (v as? NSNumber)?.intValue }

    /// Stand up `id`. Returns false for an unknown scenario, which the runner
    /// reports rather than photographing whatever was on screen.
    @discardableResult
    static func apply(_ id: String, to game: GameCoordinator) -> Bool {
        let state = game.state
        ready = false
        // THE FAKE PLAYERS DRIVE. Latched for the whole run rather than passed
        // per launch, because it is a property of the RUN and not of one race
        // (`ttp_race.h`), and this function is the only road into a harness
        // race. Without it an unsteered seat does not sit on the grid: throttle
        // is automatic, so it accelerates away, never turns, and piles into the
        // first corner — measured at 45.7 units of track in 900 frames against a
        // driving car's 151. Every race photograph in this column was of that.
        ttp_race_autopilot_players(1)

        switch id {
        case "welcome":
            // NOT A SCREEN ON THIS PLATFORM. The web's title board exists to
            // collect the user gesture that unlocks audio and fullscreen; tvOS
            // needs neither, so the app boots straight into the lobby and there
            // is nothing here to photograph. Returning false makes the capture
            // skip it and the gallery show the web shot with no tvOS counterpart
            // — which is the honest record of a deliberate difference, and
            // better than a lobby filed under the wrong name.
            return false

        case "lobby-loading":
            // THE FIRST THING A VIEWER EVER SEES: the photograph that stands in the
            // window while the engine warms up. Every other lobby scenario previews
            // a circuit, so the 3D surface covers it.
            //
            // The state is boot's, before anything has arrived: no circuit
            // previewed (which is what `refreshBackdrop` reads to keep the
            // photograph up), no room, no seats, no pick. `release()` drops any scene a
            // previous boot left in the renderer, so the backdrop is deciding
            // this picture rather than an empty 3D view happening to be black.
            previewProgress(game)
            game.show(.lobby)
            game.trackId = ""
            game.releaseScene()
            game.refreshBackdrop()
            state.seats = (0..<game.proto.maxPlayers).map(GameState.Seat.open(at:))
            state.cupSlot = nil

        case "boot-cover":
            // `refreshCover` exempts a scenario, so this is the card's own write.
            game.show(.lobby)
            game.trackId = ""
            game.releaseScene()
            state.cover = "boot"

        case "type-proof":
            game.trackId = ""
            game.releaseScene()

        case "info", "licenses", "license-text":
            // THE INFO BRANCH, which the web does not have as a screen (its
            // legal links are the welcome board's footer, its licenses a page):
            // the gallery reads these two TV against TV. They are pushed
            // destinations over the lobby and opaque paper, so nothing of the
            // lobby under them is dressed: no circuit (the surface is released,
            // as `lobby-loading` does), no room, no seats. The path is written
            // the way the ⓘ writes it: one page for the board, two for the list
            // behind it, three for the text of that list's first row.
            game.show(.lobby)
            game.trackId = ""
            game.releaseScene()
            state.infoPath = id == "info" ? [.info]
                : id == "licenses" ? [.info, .licenses] : [.info, .licenses, .license(0)]

        case "lobby-empty":
            openLobby(game)

        case "lobby-joined":
            openLobby(game)
            state.seats = padded(players(playerCount, track: game.trackId))

        case "reconnecting", "disconnected":
            // The display's OWN link over the empty lobby: the two states of
            // `LinkOverlay` (the `set-link` effect), fabricated as the view the
            // effect would have set. The spent budget shows the button, which
            // takes focus as it does live — the card that shows the focus ring.
            openLobby(game)
            let gaveUp = id == "disconnected"
            state.link = LinkView(["state": gaveUp ? "disconnected" : "reconnecting",
                                   "attempt": gaveUp ? 0 : 3, "max": 5, "button": gaveUp])

        case "lobby-cup", "lobby-duo", "lobby-seats", "lobby-track",
             "lobby-tour", "lobby-random", "lobby-endless", "store-lobby", "screen-tour":
            previewProgress(game)
            game.show(.lobby)
            fakeJoin(state, code: id == "store-lobby" ? "PLAY" : "TEST")
            // THROUGH THE PICK WALK, not around it. A harness may fabricate its
            // INPUTS — a scripted roster, a named cup, WHICH random draw (its
            // privilege: a real one would make this a different circuit every
            // capture) — but everything downstream has to be the road the live
            // lobby drives: the same select-mode walk a host's pick takes, whose
            // track-change effect stages the preview and refreshes the card.
            //
            // It used to assign `state.cupSlot` directly and never touch the
            // track, so every picked-lobby photograph was a cup card floating on
            // PAPER — and the live board's actual defect (no 3D preview, because
            // nothing ever called the cup slot either) was invisible to the one
            // surface that exists to catch it.
            let drawn: [String: Any]? = switch id {
            case "lobby-tour":
                ["mode": "tour"]
            case "lobby-random":
                ["mode": "random", "randomRaces": 4]
            case "lobby-endless":
                ["mode": "random", "randomRaces": 0]
            default:
                nil
            }
            game.net.applyPick(drawn ?? (id == "lobby-track"
                                         ? ["mode": "track", "trackId": track ?? game.trackId] : cupPick()))
            // The RANDOM FAMILY's draw is the ROOM BAG's now (entropy-seeded),
            // and the World Tour is in it — so the harness pins the photographed
            // circuit AFTER the pick, through the same set-track walk a cup
            // advance takes. The mode stays what was picked; only the preview is
            // made deterministic, which is what stops the gallery churning a
            // different card every capture.
            // A cup previews its own first race.
            if drawn != nil { game.net.setTrack(track ?? "powder") }
            // The scripted seats go on LAST: the pick's track-change refreshes
            // the lobby off the (empty, relay-less) room, and a refresh after
            // this write would photograph four Open placeholders instead of the
            // party the scenario names.
            state.seats = padded(id == "lobby-seats" ? mixedSeats(track: game.trackId)
                                 // A guest hosts.
                                 : players(playerCount, track: game.trackId, host: id == "lobby-duo" ? 1 : 0))

        case "countdown-1p", "countdown-2p", "countdown-3p", "countdown-4p",
             "countdown-final", "countdown-go",
             "racing", "racing-sidewinder", "race-1p", "race-2p", "race-3p",
             "race-beach", "race-snow", "race-backyard", "race-canyon", "race-playroom",
             "rocket", "monster", "hud-rocket", "hud-monster", "banana-aim",
             "paused", "paused-1p", "paused-3p",
             "reconnect", "reconnect-solo", "reconnect-2p", "reconnect-3p",
             "finished", "finished-1p", "finished-3p":
            // `racing-sidewinder` (the deck-decal card) and the store's cup
            // races are all this race on another circuit. The gallery table pins
            // it with a `track` param, which the runner passes as `-ttpTrack`.
            //
            // UNLOCKED FIRST: the launch goes through the pick walk, which
            // silently refuses a track in a locked cup, and a fresh install has
            // the Playroom locked — so its card photographed the attract race
            // instead. `unlockAll` is the engine's own dev override (the web's
            // `?unlockAll=1`), not a rule of the harness's.
            _ = ttp_ui_progress_load(nil, 1)
            pinTrack(game)
            game.show(.race)
            // The pause cards are a cup's, as the web's are: "End cup", not "New game".
            game.startDemoRace(humans: playerCount, seed: seed,
                               pick: id.hasPrefix("paused") ? cupPick() : nil)
            if let hold, ttp_shot_hold(game.sessionHandle, hold) == 0 {
                state.lastError = "the engine refused hold \(hold)"
            }
            state.paused = false

        case "results", "results-1p", "results-dnf",
             "intermission", "intermission-1p", "intermission-times",
             "intermission-joiner", "intermission-endless",
             "podium", "podium-1p", "podium-crowded", "final-times":
            pinTrack(game)
            game.show(.race)
            game.startDemoRace(humans: playerCount, seed: seed)
            // The field stays on its grid, as behind the web's card: run on, its own
            // end would put the live board over this one a minute and a half later.
            ttp_pause(game.sessionHandle)
            // A card named after its first beat stays in it.
            state.boardHold = id == "intermission-times" || id == "final-times"
            // The board is the engine's fabrication over the same bench race
            // (`ttp_ui_preview_board_json`), run through the real results view.
            let board = previewBoard(boardKind(id), game: game)
            let series = board["series"] as? [String: Any]
            state.nextTrackId = series?["nextTrackId"] as? String
            state.seriesCupId = series?["cupId"] as? String
            // The bench seats its players from 0 and this room from 1, so the live
            // join (`sceneCars`) would give every row its neighbour's car.
            state.carLooks = benchCars(track: game.trackId)
            Task { @MainActor in
                // Over a race that holds the focus, as live: a board's button comes in
                // clear, and only a focus already on the screen is handed to it.
                await until {
                    UIFocusSystem.focusSystem(for: game.display.surface)?.focusedItem != nil
                }
                state.results = GameState.ResultsView(
                    TTP.obj(ttp_ui_results_view_json(TTP.json(board), ttp_race_intermission_ms())))
                if let next = state.results?.next {
                    // No timer is armed on it, so the board stands however long it is up.
                    state.intermissionDeadline = game.nowMs() + Double(next.secs) * 1000
                }
            }

        case "chain":
            // THE ONE CARD THAT IS A BEHAVIOUR: a cup race finished early and then
            // left to the live road, so what it shows (the board's beats, the next
            // circuit, its countdown) is what a party sees. For films.
            _ = ttp_ui_progress_load(nil, 1)
            game.show(.race)
            game.startDemoRace(humans: playerCount, seed: seed, pick: cupPick())

        case "session":
            // NOT A GALLERY CARD: a whole cup in one process, as a party plays it,
            // with the readout logging. `bench` relaunches for every race, so it
            // cannot show what one race leaves the next. Android's twin.
            _ = ttp_ui_progress_load(nil, 1)
            game.display.perf.bench(track: "")
            game.show(.lobby)
            fakeJoin(state, code: "TEST")
            let pick = cupPick()
            game.net.applyPick(pick)
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(45))
                game.show(.race)
                game.startDemoRace(humans: playerCount, seed: seed, pick: pick)
            }

        case "bench":
            // NOT A GALLERY CARD, and deliberately not in `galleryScenarios.js`:
            // nothing here is photographed. It is a live race that keeps racing
            // with the frame-cost readout logging at 1 Hz, so a script can read
            // a number off an Apple TV — which nothing could do before.
            //
            // The SAME race the gallery's `racing` card runs, on the same road,
            // for the same reason a bench exists at all: a frame cost measured
            // on an arrangement the game cannot produce is worth nothing. The
            // player seats drive because `apply` latched autopilot above, and
            // the live launch grids humans at the back of an eight-car field
            // (race_flow.cc, `orderGrid`), which is exactly what
            // `ttp_race_bench_field_json` composes for a shell with no room.
            //
            // `-ttpPlayers N` picks how many cells are in the picture and
            // `-ttpTrack <id>` picks the circuit; both are the sweep's axes,
            // because a frame's cost scales with cells and pixels together and
            // a lap's own cost varies by circuit.
            //
            // Unlocked first, as the race cards above are and as the Android
            // bench is: the pick walk refuses a track in a locked cup, and the
            // bench then logs whatever screen was up under the named track's id.
            _ = ttp_ui_progress_load(nil, 1)
            pinTrack(game)
            game.show(.race)
            game.startDemoRace(humans: playerCount)
            // AFTER the launch: `startDemoRace` resolves an empty trackId to the
            // catalogue's first, and the readout names what is being driven.
            game.display.perf.bench(track: game.trackId)

        default:
            return false
        }
        return true
    }

    /// What has to be written AFTER the screen has settled, immediately before
    /// the shot.
    ///
    /// The countdown banner is the whole of it, and it needs this because it is
    /// the one piece of chrome the RACE FLOW also writes. `startDemoRace`
    /// launches with no countdown, so the flow puts up GO the instant the race
    /// starts and clears the banner about a second later — over the top of
    /// anything the scenario wrote at stand-up. A real 3-second countdown does
    /// not survive either: the runner waits for the Metal surface plus a settle
    /// before it looks, by which time the beats are long spent.
    ///
    /// THE SLEEP IS THE POINT, and it took three captures to see why. Writing
    /// the banner at stand-up + 1 s lands on exactly the same beat as the flow's
    /// own GO clear, so the two race and the clear usually wins — which looks
    /// like the view not rendering rather than like a value being overwritten
    /// (the write and the re-render both demonstrably happened). Waiting past
    /// the clear makes it deterministic: after it, a running race emits no
    /// further countdown effects, so nothing can take the banner down again.
    ///
    /// Every countdown photograph this shell had taken until now was of no
    /// countdown at all.
    ///
    /// THE THREE BOARDS NEED IT FOR THE OPPOSITE REASON. A cup board is TWO
    /// PHASES and the CARD IS THE SECOND ONE — the re-sort, the points counting
    /// up, the champion crowned. Shot on arrival they photograph phase 1, which
    /// is a "Cup podium" card that has not yet crowned anybody (the note on
    /// `settleMs` in `galleryScenarios.js` says the same thing for the web).
    /// The tally is bounded at the winner's gain times a tick that is itself a
    /// fraction of phase 1, so twice the phase plus a second clears it however
    /// slow the board; the Android twin waits exactly this.
    static func settle(_ id: String, to game: GameCoordinator) async {
        switch id {
        case "screen-tour":
            await screenTour(game)
        case "countdown-1p", "countdown-2p", "countdown-3p", "countdown-4p",
             "countdown-final", "countdown-go":
            try? await Task.sleep(nanoseconds: 1_200_000_000)
            game.state.countdown = id == "countdown-go" ? Copy.go : "3"
            // The cup line a live cup puts up on this track: its place in its cup.
            game.state.countdownCupRace =
                GameState.CupRaceLine(TTP.obj(ttp_race_preview_cup_race_json(game.trackId)))
            // Past the numeral's slap: a shot inside it shows a faint one, or none.
            try? await Task.sleep(nanoseconds: 500_000_000)
        case "racing" where UserDefaults.standard.bool(forKey: "ttpTestRejoin"):
            // Two phones reclaim one car before the renderer gets a turn.
            // Rename the final seat so the test can distinguish a fresh HUD
            // from the still-visible pre-reconnect lap and rank.
            guard let car = game.sceneCars.first(where: \.cell) else { return }
            // This scenario has no relay. Give the production performer the
            // same nested race effects the HELLO walk normally supplies.
            func rekey(_ old: EngineIdentity, _ new: EngineIdentity) {
                var effect = TTP.obj(ttp_race_rekey_live_json(
                    game.sessionHandle, game.net.roomHandle, old.json, new.json))
                effect["op"] = "rekey-player"
                effect["oldId"] = old.numericOrString
                effect["newId"] = new.numericOrString
                game.net.performNetEffect(effect)
            }
            rekey(car.id, .number(10))
            rekey(.number(10), .number(11))
            game.net.performNetEffect(["op": "player-renamed", "peerIndex": 11, "name": "Rejoined"])
        case "paused", "paused-1p", "paused-3p":
            // The pause goes up AFTER the hold: raised at stand-up it stopped the
            // race before the card's moment, so the hold was never reached.
            //
            // Through the real walk, as `Scenarios.kt` does: `state.paused = true`
            // painted the overlay without freezing the session, so the race only
            // held when the post-GO auto-pause sync happened to land after it —
            // and a launch whose countdown gate let go early ran on under the
            // board to its results. And only once the gate has let go (racing):
            // the card is a race under way, not the start grid a pause inside
            // the gate would hold.
            for _ in 0..<200 where ttp_racing(game.sessionHandle) == 0 {
                try? await Task.sleep(nanoseconds: 50_000_000)
            }
            game.pauseRace()
        case "finished", "finished-1p", "finished-3p":
            // One PLAYER home while the field races on: the best-placed car that
            // owns a cell, with the boards' winning time — the web preview's and
            // `Scenarios.kt`'s twin. This column had no finish at all, so the
            // card was a plain race. After the hold, so the field is spread out.
            let hud = game.display.hud()
            let celled = game.sceneCars.enumerated().filter { $0.element.cell }
            guard let lead = celled.min(by: {
                (hud[safe: $0.offset]?.place ?? .max) < (hud[safe: $1.offset]?.place ?? .max)
            }) else { return }
            let order = previewBoard("results", game: game)["order"] as? [[String: Any]]
            let time = (order?.first?["time"] as? NSNumber)?.doubleValue ?? 0
            ttp_force_finish(game.sessionHandle, lead.element.id.json, time)
            await until { game.state.cells.contains(where: \.finished) }
            // A lone finisher is the whole race, whose board would follow.
            if playerCount == 1 {
                game.flourishing = true
                game.resultsTask?.cancel()
            }
        case "reconnect", "reconnect-solo", "reconnect-2p", "reconnect-3p":
            // Float a reconnect QR over one racer's cell — the last one, so the
            // leader's card is not the one obscured. AFTER the field has spread
            // out, so it reads mid-race. THROUGH THE PERFORMER, not around it:
            // `show-reconnect` is the net-vocabulary effect the walk emits when
            // a seat drops, and what is fabricated is only the INPUT (which
            // seat); the claim URL, the card payload and the diff over the
            // shown set all stay C++'s. The Android twin does exactly this.
            // (This column photographed a plain race under this name before.)
            try? await Task.sleep(nanoseconds: 1_500_000_000)
            guard let dropped = game.sceneCars.filter(\.cell).last else { return }
            game.net.performNetEffect([
                "op": "show-reconnect",
                "seat": ["peerIndex": dropped.id.numericOrString,
                         "name": dropped.name, "colorIndex": dropped.colorIndex] as [String: Any]
            ])
            // One HUD poll, so the card is painted before the shutter.
            try? await Task.sleep(nanoseconds: 400_000_000)
        case "chain":
            await until { ttp_racing(game.sessionHandle) != 0 }
            try? await Task.sleep(for: .seconds(3))
            let times = (previewBoard("results", game: game)["order"] as? [[String: Any]] ?? [])
                .compactMap { ($0["time"] as? NSNumber)?.doubleValue }
            for (i, car) in game.sceneCars.filter(\.cell).enumerated() {
                ttp_force_finish(game.sessionHandle, car.id.json, times[safe: i] ?? 0)
            }
            await until { game.state.results != nil }
            if UserDefaults.standard.bool(forKey: "ttpTestMissingScene") {
                // A failed build leaves a live surface without a field. Let the
                // intermission timer try to launch the next race on its own.
                game.display.release()
            } else if UserDefaults.standard.bool(forKey: "ttpTestAdvance") {
                // The press a host is likeliest to make: right after the totals, into
                // the staging of the next circuit. And once more, into the launch.
                while game.state.results != nil, !(game.prepared && game.sceneBuildPending) {
                    try? await Task.sleep(for: .milliseconds(2))
                }
                print("[ttp] test advance")
                game.advanceSeriesRace()
                try? await Task.sleep(for: .milliseconds(200))
                print("[ttp] test advance again")
                game.advanceSeriesRace()
            }
            // The intermission's own timer ends it.
            await until { game.state.results == nil }
            try? await Task.sleep(for: .seconds(1.2))
        case "results", "results-1p", "results-dnf",
             "intermission", "intermission-1p", "intermission-joiner", "intermission-endless",
             "podium", "podium-1p", "podium-crowded":
            // `twoPhase` is the model's own word for it; `racePhaseMs > 0` is
            // this shell re-deriving the same answer from a number that only
            // happens to agree (ResultsView and the Android twin both read the
            // flag).
            await until { game.state.results != nil }
            guard let board = game.state.results, board.twoPhase else { return }
            try? await Task.sleep(
                nanoseconds: UInt64((board.racePhaseMs * 2 + 1_000) * 1_000_000))
        default:
            return
        }
    }

    // Keep the penultimate race's full points tally and the final podium.
    private static func screenTour(_ game: GameCoordinator) async {
        await until { game.display.hasPainted }
        guard game.display.hasPainted else { return }
        try? await Task.sleep(for: .seconds(3.5))
        game.startDemoRace(humans: playerCount, seed: seed, pick: cupPick(),
                           countdownSeconds: game.proto.countdownSeconds)
        let times = (previewBoard("results", game: game)["order"] as? [[String: Any]] ?? [])
            .compactMap { ($0["time"] as? NSNumber)?.doubleValue }
        while !Task.isCancelled {
            await until { ttp_racing(game.sessionHandle) != 0 }
            guard ttp_racing(game.sessionHandle) != 0 else { return }
            let series = TTP.obj(ttp_race_series_state_json(game.net.roomHandle))
            guard let leg = int(series["raceIndex"]), let count = int(series["raceCount"]) else { return }
            if leg == 0 {
                try? await Task.sleep(for: .seconds(1.7))
                game.pauseRace()
                try? await Task.sleep(for: .seconds(1.3))
                game.resumeRace()
                try? await Task.sleep(for: .seconds(2))
            }
            let final = leg + 1 == count
            let showStandings = leg + 2 == count
            if showStandings { try? await Task.sleep(for: .seconds(3)) }
            if final { try? await Task.sleep(for: .seconds(4)) }
            // Leave a CPU out on the road for the real batched finish.
            var field = game.sceneCars.filter(\.cell) + game.sceneCars.filter { !$0.cell }
            // Mia finishes fourth and Theo takes the cup lead during the count.
            if showStandings, field.count >= 4 {
                let leader = field.removeFirst()
                field.insert(leader, at: 3)
            }
            for (i, car) in field.dropLast(final ? 1 : 0).enumerated() {
                ttp_force_finish(game.sessionHandle, car.id.json, times[safe: i] ?? 0)
            }
            await until { game.state.results != nil }
            guard let board = game.state.results else { return }
            if board.podium {
                try? await Task.sleep(for: .milliseconds(board.racePhaseMs + 2200))
                game.returnToLobby()
                return
            }
            if showStandings {
                await until { game.state.results == nil }
            } else {
                game.advanceSeriesRace()
            }
        }
    }

    /// Poll `condition`, giving up after 30 s: a wrong picture says more than a hang.
    private static func until(_ condition: () -> Bool) async {
        for _ in 0..<600 where !condition() {
            try? await Task.sleep(for: .milliseconds(50))
        }
    }

    private static func padded(_ seats: [GameState.Seat]) -> [GameState.Seat] {
        // The PADDING is the model's job (ttp_ui_seat_grid_json), so that three
        // shells cannot pad differently. Round-tripping through it here keeps the
        // photographed grid the same grid the live lobby draws.
        let grid = TTP.arr(ttp_ui_seat_grid_json(TTP.json(seats.map(\.wire))))
        return grid.enumerated().compactMap { GameState.Seat($0.element, index: $0.offset) }
    }

    /// The lobby with a room and nobody in it. The circuit is PREVIEWED, never
    /// picked, as at boot: no card and no marked cup.
    private static func openLobby(_ game: GameCoordinator) {
        previewProgress(game)
        game.show(.lobby)
        if let track { game.setTrack(track) }
        game.refreshLobby()
        fakeJoin(game.state, code: "TEST")
    }

    private static func fakeJoin(_ state: GameState, code: String) {
        state.roomCode = code
        state.joinURL = "https://tinytrack.paperballoon.games/\(code)"
        state.joinQR = QRCode.image(for: state.joinURL)
    }

    /// An optional `-ttpTrack <id>`, the tvOS twin of the web scenarios' `track`
    /// param: it pins the circuit for a hand-driven run (SkidShotTests uses it)
    /// and is the bench's circuit axis. An id the catalogue does not contain
    /// fails inside ttp_session_begin, same as every other wrong pick.
    private static func pinTrack(_ game: GameCoordinator) {
        guard let track else { return }
        game.trackId = track
    }

    /// The couch the lobby cards dress: `ttp_ui_preview_progress_json`, loaded like
    /// a saved record, then through the live road that re-reads the catalogue
    /// (`persistProgression(nil)` writes no preference).
    private static func previewProgress(_ game: GameCoordinator) {
        _ = ttp_ui_progress_load(ttp_ui_preview_progress_json(), 0)
        game.persistProgression(nil)
    }

    /// The preview board a card shows (`ttp_ui_preview_board_json`'s kinds).
    private static func boardKind(_ id: String) -> String {
        switch id {
        case "results-1p": return "results"
        case "intermission-1p", "intermission-times": return "intermission"
        case "podium-1p", "final-times": return "podium"
        default: return id
        }
    }

    /// Each bench car by the identity a preview board's row carries.
    private static func benchCars(track: String) -> [String: CarLook] {
        let bench = TTP.obj(TTP.strOrEmpty(ttp_race_bench_field_json(track, Int32(playerCount), Double(seed ?? 1))))
        return (bench["field"] as? [[String: Any]] ?? []).reduce(into: [:]) { cars, row in
            if let id = EngineIdentity.from(row["peerIndex"]) {
                cars[id.json] = CarLook(carIndex: int(row["carIndex"]), paint: int(row["colorIndex"]) ?? 0,
                                        skin: int(row["skinIndex"]) ?? 0)
            }
        }
    }

    /// A finished board over the bench race this card launched — the engine's
    /// fabrication, shared with the web and Android harnesses.
    private static func previewBoard(_ kind: String, game: GameCoordinator) -> [String: Any] {
        TTP.obj(ttp_ui_preview_board_json(kind, game.trackId, Int32(playerCount), Double(seed ?? 1), -1))
    }
}
