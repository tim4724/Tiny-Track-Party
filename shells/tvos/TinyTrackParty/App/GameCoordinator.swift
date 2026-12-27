import Foundation
import SwiftUI

/// The one object that owns the game on this platform: it boots the engine,
/// wires the four systems (display, net, audio, assets) to each other, and
/// performs what C++ decided.
///
/// It is the Swift counterpart of `public/display/main.js`, minus everything
/// that file no longer decides. The screen rules, the seat grid, the readiness
/// rule, the race orchestration, the pause arbitration and the results board are
/// all `libttp-runtime`; what is left here is boot order, timers, and turning an
/// answer into a `GameState` property or an ABI call.
///
/// If you find yourself writing an `if` about the game in this file, check
/// `ttp_ui.h` first. The rule is not stylistic: a rule written here is a rule
/// the Android shell has to find and reimplement, and one written in C++ is
/// covered by a corpus on four legs.
@MainActor
final class GameCoordinator: ObservableObject {

    // MARK: - The observable half

    let state = GameState()

    // MARK: - Systems

    let display: DisplayHost
    let net: PartyNet
    let audio: AudioDevice
    let assets: AssetStore
    /// Where blobs kept between runs live. Nil under a scenario: a screenshot
    /// harness must photograph what a build produces, not what a previous run
    /// left on disk.
    let blobs: BlobStore?
    let proto: GameProtocol
    let lobbyDemo: LobbyDemo
    let advertiser = RoomAdvertiser()

    lazy var performer = RaceFlowPerformer(game: self)

    // MARK: - Shell state the model threads but does not hold
    //
    // `ttp_race.h`'s shell-owned inputs, and only those. The series, the
    // launched field, the shuffle bag AND the race seed all ride the walks now
    // — nothing about a race roster or launch is mirrored here.

    /// Which reconnect cards actually attached, so the diff has a previous.
    var shownReconnectIds: Set<EngineIdentity> = []
    /// The cars in the scene, roster order. Every write re-dresses the name tags,
    /// which is what keeps a rename or a re-pick on them without a frame-path read,
    /// and republishes the boards' car pictures.
    var sceneCars: [SceneCar] = [] {
        didSet {
            display.nameTags.setField(sceneCars)
            let cars = Dictionary(sceneCars.map { ($0.id.json, $0.look) },
                                  uniquingKeysWith: { first, _ in first })
            if cars != state.carLooks { state.carLooks = cars }
        }
    }
    /// The claim URL each reconnecting seat's card shows. Composed in C++
    /// (`ttp_net_claim_url`); only the QR bitmap is per-platform.
    var reconnectURLs: [EngineIdentity: String] = [:]

    var sessionHandle: Int32 = 0
    var autoPaused = false
    var raceEnded = false
    /// The countdown waits for a full field build. In-place car changes can run freely.
    var sceneBuildPending = false
    /// A new request or a release cancels the previous build or car change.
    var sceneTask: Task<Void, Never>?
    /// What the last scene build was asked for, track and screen: a build for
    /// another one changes the picture and goes under a cover (`rebuildScene`).
    var builtTrack = ""
    var builtScreen: GameState.Screen?
    /// The cup's next circuit, from the moment it is staged under the results board
    /// (`prepareNext`) until that board is left; nil otherwise.
    var preparedTrack: String?
    var prepared: Bool { preparedTrack != nil }
    /// The launch effects a scene build stands between (`ttp_race.h`'s countdown
    /// gate): the held-back `start-countdown` plus the moment the walk ran, which
    /// is what the rule's backstop is measured from. Nil when nothing waits.
    var pendingCountdown: (effects: [Any], at: Double)?

    /// Keep the HUD stable across finish batches and suppress live
    /// effects until the final event drain has delivered the board.
    var fastForwarding = false
    /// THE FLAG FIRES ONCE. The race runs on through the flourish, so `racing`
    /// and humans-all-done are both still true on every poll inside it — without
    /// this the arm re-fires six times a second and leaves stale timers that then
    /// freeze the NEXT race.
    var flourishing = false

    /// Whether the app is off screen with its party wound up. Guards `suspend`
    /// and `resume` against being run twice: tvOS delivers `.inactive` between
    /// `.active` and `.background` in both directions, so an unguarded pair
    /// would close a room it had just opened.
    var suspended = false

    /// The lobby preview's pending track move (`refreshDemo`), and the two
    /// clocks its rule reads: when the last move was asked for and when the
    /// last scene build returned (`CACurrentMediaTime`, ms).
    var demoMove: Task<Void, Never>?
    var demoMoveAskedMs = -Double.infinity
    var sceneBuiltMs = -Double.infinity

    /// The stored lobby pick, read where the walks keep it (`ttp_net_pick_json`
    /// behind the room handle). One crossing per ask, at button-press frequency;
    /// the mirror two shells used to carry is gone, so there is nothing to
    /// drift. The walks are its only writers — the host's SELECT_MODE, the
    /// harness's `applyPick`, and the race flow's `set-track` swaps. Boot
    /// writes nothing here: the lobby PREVIEWS a circuit without picking.
    /// The object crosses back verbatim where a model takes the whole pick
    /// (`refreshCupSlot`), exactly as the web hands `ui.cupSlot(net.pick)`.
    var pick: [String: Any] { TTP.obj(ttp_net_pick_json(net.roomHandle)) }

    /// The circuit the next race builds and the current scene shows. Held here
    /// rather than read back from the display, because the pick exists before a
    /// scene does (the lobby names a track, then stages it).
    var trackId: String = "" {
        didSet {
            let track = tracks[trackId]
            if track != state.raceTrack { state.raceTrack = track }
        }
    }
    /// The catalogue's circuits by id, read once at boot: names do not change.
    var tracks: [String: GameState.Track] = [:]
    /// The circuit the LOBBY PICTURE is showing. The race still launches
    /// `trackId` — race 1 of the pick. Empty falls back to `trackId`, which
    /// is how a harness that assigns `trackId` directly keeps its scene.
    var previewTrackId: String = ""
    /// Which entry of the preview card is on screen. Handed back to the
    /// advance so a card that names one circuit twice stays in order.
    var previewIndex: Int = 0
    /// How long the lobby has shown the preview circuit (`rotatePreview`).
    var previewShownMs: Double = 0
    /// Laps per race — the manifest's `TOTAL_LAPS`, assigned at boot. The `3`
    /// is only the value before `boot()` runs, never what a race launches with.
    var laps: Int32 = 3

    /// The finish flourish: the hold between the flag and the results board.
    var resultsTask: Task<Void, Never>?
    var intermissionTask: Task<Void, Never>?

    // MARK: - Boot

    init(baseURL: URL) {
        assets = AssetStore(baseURL: baseURL)
        blobs = Scenarios.requested == nil ? BlobStore() : nil
        proto = GameProtocol.load(baseURL: baseURL)
        display = DisplayHost(maxPlayers: proto.maxPlayers)
        // The blob walk's write half is a frame beat, so the host needs the
        // store as well as the staging sequence — see DisplayHost.blobs.
        display.blobs = blobs
        net = PartyNet(proto: proto, socket: RelaySocket())
        audio = AudioDevice(
            baseURL: baseURL,
            bundled: { [weak assets] path in assets?.bundled(path) },
            bundledURL: { [weak assets] path in assets?.bundledURL(path) })
        lobbyDemo = LobbyDemo()
        // THE COVER, BEFORE THE FIRST BODY. SwiftUI evaluates a body before the
        // `.task` that runs `boot()`, so a splash raised by `boot()`'s own
        // `show(.lobby)` arrives a beat after the system launch image has gone —
        // and the lobby it is meant to hide is what fills that beat.
        //
        // NAMED, not `refreshCover()`. That reads `state.screen`, which is still
        // the model's root here — and WELCOME is exactly the board `coverFor`
        // exempts, so asking through it answers "none" and the splash never
        // raises. The board these frames actually show is the lobby (`boot()`
        // goes straight there, and `RootView` renders it for `.welcome` too), so
        // that is what gets asked about. The answer is still the model's.
        state.cover = TTP.strOrEmpty(ttp_ui_cover(GameState.Screen.lobby.rawValue, 0))
        BootClock.mark("coordinator")
    }

    /// A `ttp_*` call that reported failure, with the ENGINE's reason.
    ///
    /// `ttp_last_error()` carries why the last instrumented call refused (see
    /// ttp_error.h for the six that populate it, and why each clears on entry).
    /// Composing a message here instead would be guessing: "configure failed"
    /// cannot say whether the JSON was malformed or a field was missing, because
    /// this side was never told.
    ///
    /// A TV has no console, so this goes to `lastError`, which prints.
    @discardableResult
    func requireOK(_ ok: Bool, _ what: String) -> Bool {
        guard !ok else { return true }
        let why = TTP.strOrEmpty(ttp_last_error())
        state.lastError = why.isEmpty ? "\(what) (the engine gave no reason)" : "\(what): \(why)"
        return false
    }

    /// The boot order is `ttp_race.h` / `ttp_ui.h`'s, not a preference. Configure
    /// before you ask, and read the catalogue back rather than shipping a copy of
    /// it: `ttp_ui_configure` with no `cups`/`catalog` installs the world this
    /// BUILD ships, so the track names and the cup list come out of the wasm
    /// that already holds them.
    func boot() async {
        BootClock.mark("boot task")
        // Tokens.load() is NOT here: SwiftUI evaluates the first view body before
        // this task runs, so the palette has to be up before the App's body ever
        // does. TinyTrackPartyApp.init() owns it.

        _ = TTP.str(ttp_version())
        _ = TTP.str(ttp_party_version())
        #if DEBUG
        Tokens.assertLiveriesMatchEngine()
        #endif

        // The manifest's, not a constant of ours: TOTAL_LAPS is a number two
        // layers share, and re-declaring it here is the drift the manifest rule
        // exists to stop.
        laps = Int32(proto.totalLaps)

        // The two field sizes, and nothing else: passing no catalogue is what
        // asks for the shipped one.
        //
        // CHECKED, not discarded. These three ran as `_ = …` and a boot with a
        // malformed payload carried on into a game with no catalogue, no field
        // rules and no chooser — every symptom of which appears somewhere else
        // entirely.
        requireOK(ttp_ui_configure(TTP.json([
            "maxPlayers": proto.maxPlayers,
            "carCount": proto.carModels.count
        ])) != 0, "configuring the UI model")
        // The couch's progression record, BEFORE the catalogue is read: stars,
        // the Playroom lock and the unlock counts come out stamped on it.
        // The shell persists the blob and decides nothing about it (the web's
        // rule, NativeUiModel.js) — nothing stored loads a fresh couch.
        _ = ttp_ui_progress_load(UserDefaults.standard.string(forKey: Self.progressKey), 0)
        let catalogue = TTP.obj(ttp_ui_catalogue_json())
        // The lobby's shelf, from the catalogue that was just stamped with the
        // record above. A fresh couch is five zero-star rows and a locked
        // Playroom, which is a shelf worth drawing — it states the goal.
        refreshCupShelf(catalogue)
        let cups = catalogue["cups"] as? [[String: Any]] ?? []
        for row in catalogue["catalog"] as? [[String: Any]] ?? [] {
            guard let id = row["id"] as? String else { continue }
            let cup = cups.first { $0["id"] as? String == row["cup"] as? String }
            tracks[id] = GameState.Track(id: id, name: row["name"] as? String ?? "",
                                         cupName: cup?["name"] as? String)
        }

        // No `personas` key: absent asks for libttp-sim's own table (the single
        // source), so boot hands over nothing it read back.
        requireOK(ttp_race_configure(TTP.json([
            "fieldSize": proto.fieldSize,
            "carCount": proto.carModels.count,
            "colorCount": proto.carColors.count,
            "aiPrefix": "ai-",
            "carStats": proto.carStats,
            "cups": catalogue["cups"] ?? []
        ])) != 0, "configuring the race layer")

        // The boot proof the web shell runs at load: every op the race walks can
        // emit has a performer arm (a race answer may also carry net-vocabulary
        // ops, which fall through to PartyNet's switch). A port that grew a new
        // op fails HERE instead of dropping a step mid-race.
        let unperformable = TTP.arr(ttp_race_effect_ops_json())
            .compactMap { $0 as? String }
            .filter { !RaceFlowPerformer.performable.contains($0) }
        if !unperformable.isEmpty {
            requireOK(false, "race effect ops with no performer: \(unperformable.joined(separator: ", "))")
        }

        // The same proof over the NET vocabulary, which `ttp_net.h` asks for by
        // name. It is a SECOND walk with a second switch, so the race proof says
        // nothing about it: both are owed.
        let netMissing = TTP.arr(ttp_net_effect_ops_json())
            .compactMap { $0 as? String }
            .filter { !PartyNet.performable.contains($0) }
        if !netMissing.isEmpty {
            requireOK(false, "net effect ops with no performer: \(netMissing.joined(separator: ", "))")
        }

        // The chooser payload the phones pick from. Set ONCE here, and again
        // only when a banked cup moves its progress key (persistProgression).
        // The shape is a wire contract with the phone — see configureChooser.
        configureChooser("configuring the chooser payload")

        // THE CAMERA RIG FOR A SURFACE WITH NO CELLS, pushed once and never
        // again: with cells the renderer runs a chase cam per cell and this is
        // ignored, without them it is the whole picture.
        //
        // `TTP_CAM_COVERAGE` is the lobby's cuts between the race's battles
        // and chases on single cars (Coverage, camera.h). It is what the web
        // asks for at boot (`scene.coverage = true`, main.js). Pushed even though
        // it is the ABI's default: a lobby preview held motionless looks exactly
        // like a correct render of a track, which is why nobody spotted it was a
        // photograph for the whole of the port.
        display.camera(TTP_CAM_COVERAGE)

        // The frame-cost readout, OFF unless this launch asked for it with
        // `-ttpPerf 1` — the same default the web and Android now carry, and the
        // decision `docs/native-port/shells.md` had been holding open. A player
        // launching the app was getting four lines of green diagnostic over the
        // corner of the television with no way to remove them, and every race
        // shot in this shell's gallery column carried the panel.
        //
        // The MEASURING is not gated on this and must not be: the render scale
        // folds off the same monitor (`PerfOverlay.swift`), so the window is fed
        // on every tick whether or not anything is drawing it. What the panel
        // being down saves is the drawing, the readout fold and the CPU sample.
        if PerfMonitor.enabledAtLaunch { display.perf.show() }

        // LET THE BOARD PAINT BEFORE THE HEAVY WORK, which is the only thing in
        // this function that is not a call into the engine.
        //
        // This method is `async` and, until here, never suspended once: every
        // line above and below runs to completion on the MAIN ACTOR. SwiftUI
        // therefore cannot lay out or draw anything between `.task` starting and
        // `boot()` returning — so whatever the FIRST layout pass produced is what
        // stands on the television for the whole of staging, the track build and
        // the relay dial, and an unsettled first box would be held there with it.
        //
        // A suspension point is all it takes: the main actor drains, layout and
        // the CoreAnimation commit run, and the board on screen is the settled
        // one. It does NOT make the work below cheaper or move it off the main
        // thread — the engine calls have to stay here — it only stops the first
        // frame being held hostage by them.
        await Task.yield()

        do {
            try SceneStaging.materials(into: display, from: assets)
        } catch {
            state.lastError = "materials: \(error)"
        }
        BootClock.mark("materials")

        // The mute is REMEMBERED, like the web's, and is applied before the first
        // sound can play. Same key, same meaning, different store. A simulator
        // plays through the developer's Mac, so there it starts muted until
        // someone unmutes (a stored choice outranks this registered default).
        #if targetEnvironment(simulator)
        UserDefaults.standard.register(defaults: [Self.mutedKey: true])
        #endif
        audio.muted = UserDefaults.standard.bool(forKey: Self.mutedKey)
        try? audio.start()
        BootClock.mark("audio")
        // The host's Performance/Quality choice, remembered like the mute. A scenario
        // starts at full rate, as the web's test surfaces do.
        halfRate = Scenarios.requested == nil && UserDefaults.standard.bool(forKey: Self.halfRateKey)
        display.halfRate(halfRate)
        wireNet()

        // The room warms eagerly, and on THIS platform there is no board in
        // front of it: the app opens on the lobby.
        //
        // The web's welcome screen is not a design element, it is a BROWSER
        // WORKAROUND — the NEW GAME press is the user gesture that unlocks an
        // AudioContext and enters fullscreen, neither of which a TV app needs.
        // Keeping it here would put one remote press between the viewer and the
        // room code, for nothing. So the lobby is this shell's root, which is
        // also why Menu on it belongs to tvOS (see RootView.backAction).
        //
        // The board stands up before the room answers and simply shows open
        // seats until it does — which is exactly the web's own `lobby-empty`
        // state, not a special case.
        // THE SCREEN FIRST, then the preview. `previewLastCircuit` ends by
        // asking the attract demo to stand up, and the demo only runs while the
        // lobby is the current screen — previewing before `show` left the
        // backdrop lifted and NO scene ever built behind it.
        show(.lobby)
        // The second paint barrier, for the reason the first one states: the
        // lobby has just become the current screen and `previewLastCircuit` runs
        // the whole track build behind it, so without a suspension here the board
        // a viewer waits on is the one drawn before `show`, not the one it names.
        await Task.yield()
        previewLastCircuit()
        // NO RELAY UNDER A SCENARIO — the web's gallery pages are no-relay
        // surfaces for the same reason. The screenshot scenarios fabricate
        // their inputs (a scripted roster, a fake join ticket), so a live room
        // under them is not harmless background: the 1 Hz liveness sweep sees
        // four "players" who never ping, drops them one by one, and every race
        // photograph is of an emptying field. That was found from the shots
        // themselves — the launch stood up 4 cells and the picture showed none.
        if Scenarios.requested == nil { net.start() }
        BootClock.mark("boot done, relay dialled")
    }

    /// `localStorage`'s key on the web (`main.js`'s LAST_TRACK_KEY);
    /// UserDefaults carries it here.
    static let lastTrackKey = "tinytrack_last_track"

    /// What the lobby shows before anybody has picked anything: the last
    /// party's circuit, previewed under the attract race from the first frame.
    ///
    /// A PREVIEW, NEVER A PICK — the web's boot-time attract exactly
    /// (`main.js`, LAST_TRACK_KEY): the room pick stays null, so Start stays
    /// gated until the host's phone picks and the phones' picker opens on its
    /// own default (the 🎲 tile's World Tour). This replaces the seeded random
    /// pick this shell used to make; that seed existed because the web's lobby
    /// had no idle state to copy, and the web growing one took the rationale
    /// with it. The fallback is the catalogue's first track — the easy cup's
    /// race 1.
    private func previewLastCircuit() {
        let tracks = TTP.obj(ttp_ui_catalogue_json())["catalog"] as? [[String: Any]] ?? []
        let ids = tracks.compactMap { $0["id"] as? String }
        guard !ids.isEmpty else { return }
        let last = UserDefaults.standard.string(forKey: Self.lastTrackKey)
        // `setTrack` stages the scene; the lobby render below stands the
        // attract demo up on it, the way a join would.
        setTrack(last.flatMap { ids.contains($0) ? $0 : nil } ?? ids[0])
        syncLobbyAudio()
        refreshLobby()
    }

    /// `localStorage`'s key on the web (`display/audio/bus.js`'s MUTED_KEY).
    static let mutedKey = "tinytrack_sound_muted_v1"

    /// The display's mute, flipped by the host phone's Sound row (`set-sound`).
    ///
    /// ONE STATE, and the phones learn it the same way they learn `paused`: the
    /// republish puts it on the snapshot as `soundOn`, so the host's switch shows
    /// what the television is actually doing and a phone that joins later agrees.
    /// A TV has no corner for the web's mute button, so the phone is this
    /// platform's only flipper — which makes the echo the whole of the feedback.
    func setSoundOn(_ on: Bool) {
        // NO CHANGE, NO REPUBLISH. A phone re-sends its switch state freely and
        // the snapshot is the biggest object on the wire; the web guards the
        // same way at the same point (`main.js` setSoundOn).
        guard audio.muted == on else { return }
        audio.muted = !on
        UserDefaults.standard.set(!on, forKey: Self.mutedKey)
        net.publishSnapshot()
    }

    /// `localStorage`'s key on the web (`display/main.js` HALF_RATE_KEY).
    static let halfRateKey = "tinytrack_half_rate"

    /// The host's Performance/Quality choice. Stored here only so a repeat of the
    /// same choice republishes nothing; the rule holds the one that applies.
    private var halfRate = false

    /// The host phone's Graphics row (`set-frame-rate`): half the panel
    /// rate for a sharper picture. The engine applies it and decides whether
    /// the row is offered at all (the snapshot's `frameRate`, composed in
    /// C++); this shell remembers it and republishes so the row shows it.
    func setHalfRate(_ on: Bool) {
        guard halfRate != on else { return }   // no change, no republish
        halfRate = on
        UserDefaults.standard.set(on, forKey: Self.halfRateKey)
        display.halfRate(on)
        net.publishSnapshot()
    }

    /// Where the couch's progression blob persists (localStorage's peer).
    static let progressKey = "ttpProgress"

    /// The chooser's `progress` key, `boot.js progressChooser`'s shape: the
    /// per-cup stars and locks the phones' picker draws, and the star total.
    /// Composition only — every number was derived inside the engine, off the
    /// stamped catalogue.
    func progressChooser() -> [String: Any] {
        let catalogue = TTP.obj(ttp_ui_catalogue_json())
        let cups = catalogue["cups"] as? [[String: Any]] ?? []
        return ["stars": catalogue["stars"] ?? [:], "cups": cups.map { c -> [String: Any] in
            var e: [String: Any] = ["id": c["id"] ?? "",
                                    "stars": c["stars"] ?? 0,
                                    "locked": c["locked"] ?? false]
            if (c["locked"] as? Bool) == true {
                e["unlockDone"] = c["unlockDone"] ?? 0
                e["unlockNeed"] = c["unlockNeed"] ?? 0
            }
            return e
        }]
    }

    /// The lobby's "Cups" shelf, off the SAME stamped catalogue the chooser is
    /// composed from — so the television and the phones cannot disagree about
    /// how many stars the couch has.
    ///
    /// Takes the parsed catalogue rather than re-reading it: both callers have
    /// already paid for that parse, and this is the web's `refreshCupShelf`
    /// called at exactly its two points — boot, and the persist performer.
    func refreshCupShelf(_ catalogue: [String: Any]) {
        state.cups = (catalogue["cups"] as? [[String: Any]] ?? []).map(GameState.CupProgress.init)
        let stars = catalogue["stars"] as? [String: Any] ?? [:]
        state.starsEarned = Int(stars["earned"] as? Double ?? 0)
        state.starsTotal = Int(stars["total"] as? Double ?? 0)
    }

    /// `persist-progression`: the walk banked a finished cup's stars; the shell
    /// writes the blob it was handed and recomposes the snapshot's progress
    /// chooser, so the phones' pickers carry the new stars when the party is
    /// back in the lobby (the web's performer, main.js, does the same two).
    func persistProgression(_ progress: Any?) {
        if let p = progress, Scenarios.requested == nil {
            UserDefaults.standard.set(TTP.json(p), forKey: Self.progressKey)
        }
        // The web's setChooser: the same configure, recomposed, republished.
        // The catalogue is re-read because the BANK moved it — `ttp_ui_progress_load`
        // holds the record inside the engine and every star on these rows is
        // derived from it, so this is the one place the answer actually changes.
        let catalogue = TTP.obj(ttp_ui_catalogue_json())
        refreshCupShelf(catalogue)
        configureChooser("recomposing the chooser after a banked cup")
        net.publishSnapshot()
    }

    /// The ONE composition of the chooser payload, riding the LOBBY snapshot
    /// only. Called at boot and again by `persistProgression`, whose banked cup
    /// moves the `progress` key — the couch's stars/lock for the phones' picker,
    /// composed after the progression load so a returning couch's first
    /// snapshot already carries its record.
    ///
    /// ITS SHAPE IS A WIRE CONTRACT WITH THE PHONE, AND NOTHING HERE CHECKS
    /// IT. `ttp_net_configure` takes this blob OPAQUELY — the session model
    /// knows exactly one thing about it, that `tracks` ride the lobby
    /// snapshot — so a wrong key name travels the whole way to the handset
    /// with no error at any layer. It is not in the protocol manifest, no
    /// corpus covers it (the frozen session corpus carries a synthetic
    /// world), and `abi_check` cannot see it either. The ONLY reader is
    /// `public/controller/main.js`, and phones stay on that JS controller on
    /// all three TV platforms, so its field names are the specification:
    ///
    ///   cars   [{id, name, stats:{accel,vmax,turn,mass}}]  (line 98)
    ///   tracks [{id, name, svg, cup, cupName, cupDifficulty}]  (line 97)
    ///
    /// This shell shipped `cars` as bare model-id STRINGS and spelled the
    /// packed map `p` and the difficulty `level`, which is why a scanned
    /// phone drew a car picker with no images, a track list with no maps and
    /// no cup selector at all — the controller read `t.svg` and `t.cup` off
    /// records that had neither. `Start race` then did nothing because it
    /// stays disabled until a pick resolves a trackId, and nothing was
    /// pickable. Four symptoms, one shape.
    private func configureChooser(_ what: String) {
        requireOK(ttp_net_configure(TTP.json([
            "cars": chooserCars(),
            "colors": proto.carColors,
            "skins": proto.carSkins,
            // Packed maps and cup fields included, and built by nothing: the
            // engine's list, baked beside the track defs.
            "tracks": TTP.arr(ttp_ui_chooser_tracks_json()),
            "progress": progressChooser()
        ])) != 0, what)
    }

    /// The chooser's car list, as the phone's picker reads it: an id to load the
    /// image by, a name, and the four handling stats the picker bars show.
    ///
    /// The images are NOT bundled here and must not be — the controller loads
    /// them by id from the web host it was itself served from, so this list
    /// carries identifiers, never pixels.
    private func chooserCars() -> [[String: Any]] {
        proto.carModels.enumerated().map { i, id in
            let s = i < proto.carStats.count ? proto.carStats[i] : [:]
            return [
                "id": id,
                "name": i < proto.carNames.count ? proto.carNames[i] : id,
                // Exactly these four. The manifest's CAR_STATS also carries the
                // collision half-extents, which are the SIM's business and mean
                // nothing on a picker bar.
                "stats": [
                    "accel": s["accel"] ?? 0,
                    "vmax": s["vmax"] ?? 0,
                    "turn": s["turn"] ?? 0,
                    "mass": s["mass"] ?? 0
                ]
            ]
        }
    }

    // MARK: - Screens

    /// The picked cup's music, or with no pick the picture's, so that picking
    /// the cup already on screen leaves the song alone.
    func syncLobbyAudio() {
        guard Scenarios.requested == nil else { return }
        let id = pick["trackId"] is String ? trackId : previewTrackId
        audio.lobby(track: !suspended && state.screen == .lobby ? id : nil)
    }

    func show(_ screen: GameState.Screen) {
        guard state.screen != screen else { return }
        state.screen = screen
        syncLobbyAudio()
        // The info board is pushed on the LOBBY's stack, so leaving the lobby
        // takes it down with the board it stands on. Without this the path
        // outlives the stack that owned it, and the next return to the lobby
        // re-inserts a stack that already has pages on it — which either
        // photographs as a legal page over a fresh party or gets silently reset
        // by SwiftUI as it attaches. A race starting under the info board is the
        // live case: any phone can start one while the remote is reading.
        if screen != .lobby { state.infoPath = [] }
        refreshBackdrop()
        refreshCover()
        refreshLink()
    }

    /// The last `set-link` view, whether or not its overlay stands (`refreshLink`).
    var lastLink: LinkView?

    /// The lobby's photograph, or the live 3D behind it.
    ///
    /// The rule is the web's `backdropShow3D()` and it has THREE clauses, in
    /// this order: never before the surface has painted, never over the welcome
    /// board, and in the LOBBY only once a track is actually picked.
    ///
    /// Both of the last two were learned the same way. This shell had
    /// `screen != .welcome` alone, so a fresh lobby — the FIRST thing a viewer
    /// sees — showed the 3D surface with no scene built on it: a black screen
    /// where the web shows its photograph. Adding the pick clause fixed
    /// the empty lobby and left the BOOT, because a picked track is not a drawn
    /// one. `previewLastCircuit` sets the id, the build runs, and for the frames
    /// between them the photograph was fading off an undrawn Metal layer — the flash
    /// on every launch. `hasPainted` is the web's `sceneReady`, which exists for
    /// precisely this and is why its reveal waits two frames into the loop.
    ///
    /// It has to be re-evaluated on a PICK as well as on a screen change, which
    /// is why this is a function and not a line inside `show`: the track can
    /// arrive from a phone long after the lobby is already up. And on the first
    /// PAINT, which is `DisplayHost.onFirstPaint` — at boot the pick lands long
    /// before the pixels do, so nothing else would ever re-ask.
    func refreshBackdrop() {
        let racing = net.roomState != "lobby"
        state.sceneVisible = display.hasPainted
            && state.screen != .welcome && (!trackId.isEmpty || racing)
    }

    /// The boot cover, and a DIFFERENT rule from the backdrop above rather than a
    /// line inside it. This one is a function of the screen and of whether a
    /// frame has been painted, and of nothing else — a pick cannot move it,
    /// which is why it needs two triggers where the backdrop needs three.
    /// `tests/backdrop-rule.test.js` reads that function as ONE expression and
    /// fails on anything left over, which is how mixing the two was caught.
    ///
    /// `hasPainted` and not `hasScene`: a built scene is not a drawn one, and
    /// lifting on the build is the flash the cover exists to remove.
    ///
    /// SCENARIOS ARE EXEMPT, the same veto the web's `_isTestMode` applies to
    /// its own. A screenshot scenario dresses a board and deliberately has no
    /// scene behind it, so the honest answer for it is "boot" — and every
    /// reference shot in the gallery would become a picture of the splash.
    func refreshCover() {
        state.cover = Scenarios.requested != nil ? "none"
            : TTP.strOrEmpty(ttp_ui_cover(state.screen.rawValue,
                                          display.hasPainted ? 1 : 0))
    }

    /// The landing after the room itself died under us — host `close_room`
    /// never fires here (this shell has no UI road to it: Menu at the lobby
    /// root belongs to tvOS), so the callers are the relay's hostless grace, a
    /// refused rejoin and the fresh room after an ended party. `PartyNet` has
    /// already self-healed into a fresh room by the time this runs; the
    /// display's job is the boot landing again: the lobby previewing the
    /// remembered circuit, so the attract demo stands up exactly as a launch
    /// would stand it up (the race card stays down until the fresh party's host
    /// picks). Landing on `.welcome` instead is how this shell once wedged —
    /// that screen pins the backdrop down and nothing after `boot()` ever showed
    /// the lobby again.
    func landOnFreshLobby() {
        show(.lobby)
        previewLastCircuit()
    }

    // MARK: - App lifecycle

    /// The app left the screen (Home, an app switch, Menu at the lobby root).
    /// A room with a connected seat is KEPT: the socket detaches without
    /// `close_room`, the link reads down, and a live race stays frozen by the
    /// auto-pause until `resume()` rejoins — the frame loop only paused, so the
    /// scene is still there. An empty room ends (`PartyNet.shutdown()`), which
    /// it has to be wired to: that method once shipped called by nothing, and
    /// every exit leaked a room for the relay's ~2 min hostless grace. The
    /// background walk decides which.
    ///
    /// BACKGROUND, NOT TERMINATE, is the hook. tvOS suspends a backgrounded app
    /// and may kill it later without ever delivering `willTerminate`, so a
    /// termination hook alone would miss the ordinary case (the viewer presses
    /// Home). The socket dies on suspension either way — closing it ourselves
    /// hands the phones an immediate peer_left(0) instead of the relay's idle
    /// reap. A process killed while away regathers its phones into the lobby
    /// through the room file on the next launch; the race lived in memory.
    func suspend() {
        guard !suspended else { return }
        suspended = true
        syncLobbyAudio()
        lobbyDemo.stop()
        // A prepare still staging would build off screen. It stays owed (`resume`).
        if prepared && sceneBuildPending { sceneTask?.cancel() }
        // A scenario never started the net (see `boot`), so it has no room to
        // keep or end, and nothing to dial on the way back.
        if Scenarios.requested == nil { net.suspend() }
        if !net.roomKept { clearJoinTicket() }
    }

    /// The ticket comes down the moment its room is dead, not when the next one
    /// warms. `onRoomReady` only ever OVERWRITES the three fields, and tvOS
    /// wakes an app by showing its last frame first — so without this, every
    /// wake (and every relay teardown) advertises the closed room's QR for as
    /// long as the fresh create takes, and a phone that scans it lands on a
    /// terminal "Room not found". The blank ticket is the same "warming up"
    /// face boot shows.
    func clearJoinTicket() {
        state.roomCode = ""
        state.joinURL = ""
        state.joinQR = nil
        syncAdvertisement()
    }

    /// Publish or withdraw the LAN record so it tracks "this room is joinable"
    /// (CONTRACT.md §8). Every road that changes that answer calls this: the room
    /// warming, a roster movement, the ticket coming down.
    ///
    /// THE ROOM CODE COMES FROM `net`, NOT FROM `state`. `state.roomCode` is a
    /// display field, and the screenshot harness writes "TEST" straight into it
    /// to photograph a lobby — reading it here would put a fixture room on the
    /// air during every gallery capture. `net.roomCode` is only ever set by the
    /// walk that owns a real relay room, so the harness cannot reach it.
    ///
    /// BUT THE TICKET MUST BE UP: `net.roomCode` outlives a dropped link, and a
    /// room the relay has not confirmed again is not joinable.
    ///
    /// A FULL ROOM IS WITHDRAWN, and republished when a slot frees. Full is the
    /// relay's count, live phones: a dropped racer's reserved seat is one they
    /// come back to through this very card. The launcher
    /// does hide a full room when it resolves the code (it compares `clients`
    /// against `maxClients`), but it only re-resolves when a record APPEARS — so
    /// going quiet is what takes the stale card down promptly.
    ///
    /// `suspended` covers the background: the room may survive the wake, but
    /// nothing is watching it until the rejoin, and a discovered join would land
    /// a player in front of a dead display.
    func syncAdvertisement() {
        let seated = state.seats.filter { !$0.open && !$0.off }.count
        guard !suspended, let room = net.roomCode, !room.isEmpty, !state.joinURL.isEmpty,
              seated < proto.maxPlayers else {
            advertiser.withdraw()
            return
        }
        advertiser.advertise(room: room)
    }

    /// Back on screen. A kept room is rejoined and its race thaws on the
    /// relay's `joined`; an ended one comes back fresh, and its race goes with
    /// it through `net.onRoomGone` — as does a kept room that died while we
    /// were away.
    func resume() {
        // No frame was drawn meanwhile, so a held countdown waits from here. Ahead of
        // the guard: a system overlay stops the loop and never suspends.
        pendingCountdown?.at = nowMs()
        guard suspended else { return }
        suspended = false
        syncLobbyAudio()
        if Scenarios.requested == nil { net.resume() }
        if let preparedTrack, sceneBuildPending { stageScene(preparedTrack) }
        refreshLobby()
    }

    // MARK: - The race-flow entry points

    /// The launch knobs the walks cannot know (the web's `launchArgs`): a fresh
    /// seed per race from the shell's own RNG — the engine stays deterministic
    /// from the seed while rolls vary game to game — and the countdown budget.
    /// The overrides exist for the screenshot harness, which fabricates its
    /// INPUTS (a zero-length countdown and a fixed seed) but shares every step
    /// below the walk with the live game.
    ///
    /// The host pressed START. ONE walk: the go/no-go (room phase, scene, pick,
    /// connected players — all read off the room handle in C++), the bag draws a
    /// random pick needs, the cup series stood up behind the room, and the
    /// launch effects. The launch builds its own field on the attached display.
    /// A failed or pending preview must still let the host start.
    func startRace(countdownSeconds: Int? = nil,
                   seed: UInt32? = nil) {
        let d = TTP.obj(ttp_race_start_live_json(
            net.roomHandle,
            display.isAttached ? 1 : 0,
            Double(seed ?? UInt32.random(in: .min ... .max)),
            Double(countdownSeconds ?? proto.countdownSeconds),
            nil, nil))
        guard d["action"] as? String == "launch" else {
            // Same reason `announceRoomReady` prints: a TV has no console, and a
            // silently refused Start is indistinguishable from a dead button.
            print("[ttp] start refused: \(d["reason"] ?? "?")")
            return
        }
        run(d)
        armCountdown(d)
    }

    /// The cup chain: RESULTS straight into the next COUNTDOWN, with no lobby
    /// step in between. ONE walk: verdict, the series advanced, the pick
    /// re-aimed at the cup's next circuit (the net set-track tail merges into
    /// the answer) and the launch — nothing sequenced here.
    ///
    /// THE WALK IS ASKED FIRST, and nothing is touched on "none": a second press,
    /// the timer behind a press and a late phone all land here after the launch.
    /// The timer fires once. As at START, the launch builds the field even if the
    /// previous race or the prepared circuit failed to build.
    func advanceSeriesRace() {
        let d = TTP.obj(ttp_race_advance_live_json(
            net.roomHandle, display.isAttached ? 1 : 0,
            Double(UInt32.random(in: .min ... .max)),
            Double(proto.countdownSeconds), nil, nil))
        switch d["action"] as? String {
        case "return-to-lobby": returnToLobby()   // everyone left mid-intermission
        case "advance":
            endPrepare("advance")
            if Scenarios.coversScenes { display.raiseCover(.fade) }
            run(d)
            armCountdown(d)
        default: break                            // "none"
        }
    }

    /// Hold a launch's countdown until the scene it will be driven on has
    /// settled. Both launch paths arm through here, so a chained cup race waits
    /// exactly as a lobby start does.
    func armCountdown(_ answer: [String: Any]) {
        let effects = answer["countdownEffects"] as? [Any] ?? []
        pendingCountdown = effects.isEmpty ? nil : (effects, nowMs())
    }

    /// Asked once a frame while a launch waits. True on the frame the countdown
    /// actually starts, so the caller can skip the rest of that tick.
    ///
    /// The rule and everything it weighs are `ttp_race.h`'s: this side reports
    /// only the fact it owns (has my build returned) and its own clock. The
    /// frame evidence is read inside, off the window this shell is already
    /// feeding, so a countdown can never be gated on numbers the readout
    /// disagrees with.
    func releaseCountdown() -> Bool {
        guard let waiting = pendingCountdown else { return true }
        // `measuring` is 1 unconditionally here: this shell feeds
        // `ttp_perf_sample` on every tick of the display link, with no
        // automation or pinned-scale path that turns it off (the web has both).
        // The race's pause is read off the handle inside: a paused launch
        // stays held, though this loop keeps framing under the board.
        guard ttp_race_countdown_ready(sessionHandle, sceneBuildPending ? 0 : 1, 1,
                                       nowMs() - waiting.at) != 0 else { return false }
        pendingCountdown = nil
        // WHAT THE GATE ACTUALLY DID, and in RELEASE — the same reason
        // `adaptScale` prints, and tvOS-only for the same reason too: a shipped
        // television has no console, the bench discards its own opening six
        // seconds, and this is the one path whose behaviour cannot be seen from
        // a screenshot or reproduced on a desk. The web has devtools and Android
        // has logcat; this box has neither unless something says so out loud. A
        // wait near the backstop means the rule never got a steady window; a
        // short one means it did.
        print(String(format: "[ttp] countdown held %.0f ms", nowMs() - waiting.at))
        run(["effects": waiting.effects])
        return true
    }

    /// Back to the lobby from anywhere. The executor cancels a running cup and
    /// re-rolls a random pick's next preview from the room's bag; a call that
    /// is already a no-op draws nothing.
    func returnToLobby() {
        let d = TTP.obj(ttp_race_return_live_json(net.roomHandle))
        guard d["action"] as? String == "return" else { return }
        run(d)
    }

    /// Pull a player's car out of the live race (a seat freed for good: the room
    /// closing, or a peer the relay no longer knows). The removal happens inside
    /// the walk, against the live session; a removal that ends the race queues its end
    /// events, which the next frame's drain decides. sessionHandle 0 is legal
    /// (the no-car effects).
    func forfeit(_ id: EngineIdentity) {
        run(TTP.obj(ttp_race_forfeit_live_json(sessionHandle, id.json)))
    }

    func refreshAutoPause() {
        // The input, the consult gate, the synced participants read AND the
        // effects are one walk — one crossing where this shell used to make
        // four over two ABIs. `raceEnded` is the one input that stays: the
        // results-overlay latch, which no handle knows. Cheap on the lobby's
        // roster renders: the gate inside says no before anything is gathered.
        run(TTP.obj(ttp_race_auto_pause_live_json(sessionHandle, net.roomHandle, raceEnded ? 1 : 0)))
    }

    /// Walk whatever the layer answered. Every entry point above funnels through
    /// here so there is exactly one place effects are performed, in order.
    func run(_ answer: [String: Any]) {
        let effects = answer["effects"] as? [Any] ?? []
        do {
            try performer.perform(effects)
        } catch {
            // An unperformable effect is a missing capability. Surfacing it beats
            // continuing with a half-built race.
            state.lastError = String(describing: error)
            assertionFailure(String(describing: error))
        }
    }

}

