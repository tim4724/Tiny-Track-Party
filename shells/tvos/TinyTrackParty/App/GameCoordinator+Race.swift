import Foundation
import QuartzCore

/// The coordinator's race half: the inputs the orchestration layer takes, the
/// session's lifecycle, and the two loops (the frame, and the ~6 Hz poll).
///
/// Split from `GameCoordinator.swift` only for length. The rule is the same:
/// every shape below is `ttp_race.h`'s or `ttp_ui.h`'s, and building one wrong is
/// the likeliest way to get a plausible-looking race that is subtly not the
/// game.
@MainActor
extension GameCoordinator {

    // MARK: - The clock the walks take

    // The hand-built walk inputs are GONE: the executor walks gather the room
    // phase, the connected players, the stored pick, the bag and the series
    // off the room handle in C++ (`ttp_race.h`). What a walk still takes from
    // this shell is its clock, its latches and the launch knobs.
    func nowMs() -> Double { Date().timeIntervalSince1970 * 1000 }

    // MARK: - The session

    /// `create-session`. The FIELD rides the op (the executor composed it; the
    /// room retains its own copy for the boards), and the bots' personas arrive
    /// on it rather than being looked up: `race_flow.cc` is catalogue-agnostic,
    /// so it hands back the rows it was configured with.
    ///
    /// `ttp_session_begin_field` is begin plus the WHOLE field in one pass — the
    /// construction loop every shell used to hand-write (a spec'd entry becomes
    /// a bot, everything else a human, field order kept, and THE STATS ARE THE
    /// FIELD'S: this shell read them off the bot spec for a while, which has no
    /// stats, silently handing every bot the benchmark defaults). The field
    /// crosses verbatim — extra keys are ignored by contract. The race's
    /// item/wander SEED rides this op too (the set-track-seed effect is
    /// retired), so nothing about a launch is held between effects.
    func createSession(field: [Any], seed: UInt32, forceItem: String?, bots: [Any]) {
        disposeSession()
        sessionHandle = ttp_session_begin_field(trackId, seed, laps, forceItem,
                                                TTP.json(field), TTP.json(bots))
        guard sessionHandle != 0 else {
            // The REASON is the engine's — unknown track, refused lap count —
            // rather than this line guessing from the one bit it was handed.
            requireOK(false, "starting a race on '\(trackId)'")
            return
        }
    }

    func disposeSession() {
        // …and with it any countdown still waiting on that race's scene: an
        // abort mid-gate would otherwise start one over the lobby a beat later.
        pendingCountdown = nil
        // Nor does a race quit mid-count ever send the beat that takes its card down.
        if state.countdown != nil { state.countdown = nil }
        if state.countdownCupRace != nil { state.countdownCupRace = nil }
        guard sessionHandle != 0 else { return }
        // Unbind BOTH consumers before disposing: a disposed handle takes its
        // queued audio beats with it, and the display would otherwise read a
        // dead Game for one frame.
        if fastForwarding {
            fastForwarding = false
            display.hold(false)
        }
        display.bind(session: 0)
        audio.bind(session: 0)
        ttp_dispose(sessionHandle)
        sessionHandle = 0
    }

    func paintHUD() {
        // The renderer reads the poses straight off the engine; there is nothing
        // to copy across, at the grid or at the flag. The web's version of this
        // op exists because its Stage cached a per-car HUD row, and the packed
        // HUD poll replaced that. Kept as a named no-op rather than dropped, so
        // the op stays performable and a future HUD that DOES need priming has
        // a home.
    }

    /// The manual overlay pause/resume, as walks. The verdicts
    /// (`ttp_ui_can_pause` / `can_resume`) are asked INSIDE, and the op order is
    /// the contract — every pause road (the remote's Play/Pause, Menu on a live
    /// race, and a phone's PAUSE_GAME) ends here and none of them decides. These replaced three hand-kept
    /// writes that existed twice, once per road, with a note naming the
    /// duplication as the failure to watch for.
    func pauseRace() {
        run(TTP.obj(ttp_race_pause_live_json(sessionHandle, net.roomHandle,
                                             state.paused ? 1 : 0, autoPaused ? 1 : 0,
                                             raceEnded ? 1 : 0)))
    }

    func resumeRace() {
        run(TTP.obj(ttp_race_resume_live_json(sessionHandle, net.roomHandle,
                                              state.paused ? 1 : 0, autoPaused ? 1 : 0,
                                              raceEnded ? 1 : 0)))
    }

    /// A cup, or any other run of races, is under way.
    var inSeries: Bool { !TTP.obj(ttp_race_series_state_json(net.roomHandle)).isEmpty }

    /// The ONE writer of the sim's clock. Every pause road — the remote's
    /// Play/Pause, Menu on a live race, a phone's PAUSE_GAME — ends here, and
    /// none of them decides:
    /// `ttp_ui_freeze_plan_json` arbitrates, so a manual resume while every
    /// racer is still gone keeps the field frozen, and a reconnect during a
    /// manual pause keeps the overlay's authority.
    ///
    /// The answer is the transition AND its member ops in order — thaw is NOT
    /// freeze reversed (voices never restart on thaw; cars release before the
    /// music returns), and re-spelling the composition at the call site is how
    /// one shell already shipped frozen cars that kept squealing. Same
    /// walk-and-perform contract as the race flow: an op this build cannot
    /// perform is a missing capability, said loudly.
    func syncSessionFrozen() {
        let plan = TTP.obj(ttp_ui_freeze_plan_json(
            state.paused ? 1 : 0,
            autoPaused ? 1 : 0,
            sessionHandle != 0 && ttp_paused(sessionHandle) != 0 ? 1 : 0))
        for op in (plan["ops"] as? [Any] ?? []).compactMap({ $0 as? String }) {
            switch op {
            case "pause-session": if sessionHandle != 0 { ttp_pause(sessionHandle) }
            case "resume-session": if sessionHandle != 0 { ttp_resume(sessionHandle) }
            case "stop-voices": audio.stopVoices()
            case "pause-music": audio.setMusicPaused(true)
            case "resume-music": audio.setMusicPaused(false)
            case "hold-cars": display.hold(true)
            case "release-cars": if !fastForwarding { display.hold(false) }
            default:
                let why = "freeze op this build cannot perform: \(op)"
                state.lastError = why
                assertionFailure(why)
            }
        }
    }

    // MARK: - The scene

    /// `sceneCars` as the display's roster — ONE spelling of the livery/model
    /// fallback rule, shared by the full rebuild here and the lobby's in-place
    /// redress so the two paths cannot dress the same car differently.
    func sceneRoster() -> [RosterSlot] {
        sceneCars.map {
            RosterSlot(id: $0.id,
                       name: $0.name,
                       carIndex: $0.carIndex ?? 0,
                       color: proto.carColors[safe: $0.colorIndex] ?? "",
                       model: proto.carModels[safe: $0.carIndex ?? 0] ?? proto.carModels[0],
                       player: $0.player)
        }
    }

    /// The circuit a scene build should mesh. The lobby pictures
    /// `previewTrackId`; a launch has already shown the race screen, so the
    /// rebuild that follows uses `trackId` (race 1) without a separate snap.
    func sceneTrackId() -> String {
        if state.screen == .lobby, !previewTrackId.isEmpty { return previewTrackId }
        return trackId
    }

    func releaseScene() {
        sceneTask?.cancel()
        sceneTask = nil
        sceneBuildPending = false
        display.release()
        // No scene is coming to lift it.
        display.dropCover()
    }

    func rebuildScene(tryRedress: Bool = false) {
        // Under a board with the next circuit built, a rekey or a forfeit moves
        // `sceneCars` alone: a build would mesh the finished track over that circuit,
        // and the launch carries the roster.
        guard !prepared else { return }
        // A new pick can replace a pending redress, but must carry through
        // a track change even if the previous build hasn't started yet.
        let redress = tryRedress && !sceneBuildPending
        // Captured HERE, not inside the task: a preview swap that lands while
        // this build is in flight belongs to the next call, not this one.
        let building = sceneTrackId()
        // A build that changes the picture — another track, or another screen —
        // goes under a cover (`DisplayHost.buildUnderCover`), which a start leaves
        // with a cut and everything else with a fade. Anything else (a join, a
        // rekey) is a field rebuild in place, unless a cover is already up. Never a
        // redress: it builds nothing the cover could wait for.
        if Scenarios.coversScenes {
            if building != builtTrack || state.screen != builtScreen {
                display.buildUnderCover(state.screen == .race && builtScreen != .race ? .cut : .fade)
            } else if !redress, let lift = display.coverLift {
                display.buildUnderCover(lift)
            }
        }
        // The cells are the cars that own a split-screen view, in roster order —
        // which IS cell order, and is the only place that mapping exists.
        display.setCells(sceneCars.filter(\.cell).map(\.id))
        stageScene(building, redress: redress)
    }

    /// Build the cup's next circuit, if one is owed, under the settled results
    /// board: the launch then rebuilds the field alone. Nothing is bound to it and
    /// it is not drawn (`DisplayHost.prepared`); the board is the cover. Not for an app
    /// off screen, which may not drive Metal: the launch then builds the whole circuit.
    private func prepareNext() {
        guard !suspended, Scenarios.coversScenes, display.coverLift == nil else { return }
        let next = TTP.obj(ttp_race_prepare_next_live_json(
            net.roomHandle, builtTrack, display.hasScene && !sceneBuildPending ? 1 : 0))
        guard let id = next["trackId"] as? String else { return }
        display.bind(session: 0)
        preparedTrack = id
        stageScene(id)
    }

    /// The board is being left, so a prepared circuit is the launch's to take over
    /// or nobody's. Comes BEFORE the build that follows, which it would refuse.
    /// Cancelling the staging is what voids one still in flight: every step of it
    /// checks.
    func endPrepare(_ reason: String) {
        guard prepared else { return }
        // A launch takes over a circuit that stands, and nothing else does.
        if sceneBuildPending || state.screen == .lobby { print("[ttp] prepare void \(reason)") }
        preparedTrack = nil
        sceneTask?.cancel()
    }

    func stageScene(_ building: String, redress: Bool = false) {
        sceneTask?.cancel()
        let roster = sceneRoster()
        let asked = CACurrentMediaTime()
        builtTrack = building
        builtScreen = state.screen
        // Close the countdown gate synchronously. Until the task runs,
        // display.hasScene can still describe the lobby.
        sceneBuildPending = !redress
        sceneTask = Task { @MainActor in
            defer {
                // A superseded task never opens the next race's countdown gate.
                if !Task.isCancelled {
                    sceneBuildPending = false
                    sceneTask = nil
                }
            }
            do {
                try Task.checkCancellation()
                if redress {
                    let updated = try await SceneStaging.redress(roster: roster, display: display, store: assets)
                    try Task.checkCancellation()
                    if updated { return }
                    sceneBuildPending = true
                }
                await display.awaitCover()
                try Task.checkCancellation()
                try await SceneStaging.build(trackId: building,
                                             biome: nil,
                                             roster: roster,
                                             showcase: false,
                                             display: display,
                                             store: assets,
                                             blobs: blobs)
                // The boost icon's chevrons are the BIOME's accent, chosen for
                // contrast with this track's deck rather than to match the
                // scenery, so it can only be read once the build has resolved
                // which biome won. One of the two colours `biomes.js` allows a
                // shell to ask the theme for.
                let accent = ttp_theme_boost_icon(display.biomeName)
                if state.boostAccent != accent { state.boostAccent = accent }
                // And warm the item icons for it, here rather than mid-race:
                // the first bitmap for a variant costs a parse and a 512px
                // raster, and without this the bill lands on the frame an item
                // drops into a slot. This is the moment the accent becomes
                // known, and the lobby's attract build reaches it long before
                // any race does.
                ItemIcon.prewarm(accent: state.boostAccent)
                // After everything the build holds the main actor for: picks
                // that queued behind it are a burst (`refreshDemo`).
                sceneBuiltMs = CACurrentMediaTime() * 1000
                if prepared {
                    print(String(format: "[ttp] prepare %@ (%.0f ms)", building, sceneBuiltMs - asked * 1000))
                }
            } catch is CancellationError {
                return
            } catch {
                state.lastError = "scene: \(error)"
            }
        }
    }

    /// Swap the circuit the next race builds, and aim the lobby picture at it.
    ///
    /// The picture can already be somewhere else on a picked card (the tour
    /// cycles without moving `trackId`). A return whose launch id never
    /// changed still has to snap that picture back, so the early return is
    /// "neither id moved", not "the launch id did not".
    ///
    /// AND IT DOES NOT BUILD IN THE LOBBY, because the attract demo is about to.
    /// `refreshLobby` -> `lobbyDemo.refresh()` re-grids onto the new track and
    /// hands its field to `setDemoSceneCars`, which rebuilds with a roster the
    /// cars are actually in. Building here first meant every pick paid for TWO
    /// scene builds back to back, the first of them for an empty roster — which
    /// is what "switching cups hangs the lobby" was while each was a full track
    /// mesh and shadow bake.
    func setTrack(_ id: String) {
        let moved = id != trackId
        trackId = id
        let previewMoved = id != previewTrackId
        previewTrackId = id
        previewIndex = 0
        previewShownMs = 0
        if !moved && !previewMoved { return }
        // The pick is what lifts the paper off the lobby (see refreshBackdrop):
        // before it there is no scene to show, after it there is.
        if moved { refreshBackdrop() }
        // The lobby's build belongs to the demo; a race's belongs to the
        // launch's `reset-scene-cars`. What is left here is the boot seed and
        // the screenshot harness, neither of which has a demo running.
        if state.screen != .race && !lobbyDemo.willRebuild(for: id) { rebuildScene() }
    }

    /// The track is placed by the demo when it is about to build anyway (see `setTrack`).
    /// A cup return may not emit a track-change — the launch id never left
    /// race 1 — so the picture is snapped here too.
    func fadeToLobby(placeTrack shouldPlace: Bool) {
        // First: the lobby would mesh the next race's circuit.
        endPrepare("lobby")
        previewTrackId = trackId
        previewIndex = 0
        previewShownMs = 0
        refreshCupSlot()
        sceneCars = []
        // Nor is the race released under a demo that builds: a release says no scene
        // is coming, and drops the cover.
        if !lobbyDemo.willRebuild(for: trackId) { if shouldPlace { rebuildScene() } else { releaseScene() } }
        lobbyDemo.refresh()
    }

    func removeSceneCar(_ id: EngineIdentity) {
        sceneCars.removeAll { $0.id == id }
        rebuildScene()
    }

    func rekeySceneCar(_ old: EngineIdentity, _ new: EngineIdentity) {
        sceneCars = sceneCars.map {
            guard $0.id == old else { return $0 }
            return SceneCar(id: new, colorIndex: $0.colorIndex, name: $0.name,
                            cell: $0.cell, carIndex: $0.carIndex)
        }
        // The native field and the HUD both index cars by the built roster.
        // Rebuild the field on the resident track so both follow the new ID.
        rebuildScene()
    }

    /// A seated player changed their name.
    ///
    /// The LOBBY needs nothing: its seat grid is re-read off the room handle on
    /// the same announce that delivered this. A RACE's two frozen copies are
    /// both repaired inside the rename walk now — the room-retained field row
    /// every later board composes from, and the ROWS of the board already out
    /// (patched, not recomposed, so the re-push differs in the name and nothing
    /// else; the walk's own `announce` republishes it).
    ///
    /// What is left here is the one copy no handle knows about: the cell chip
    /// (`sceneCars`, which the HUD poll reads). A no-op for a seat with no car,
    /// since a late joiner is in neither. The name tags follow on the same
    /// write, through `sceneCars`' observer.
    func renamePlayer(_ id: EngineIdentity, _ name: String) {
        sceneCars = sceneCars.map {
            guard $0.id == id else { return $0 }
            return SceneCar(id: $0.id, colorIndex: $0.colorIndex, name: name,
                            cell: $0.cell, carIndex: $0.carIndex)
        }
    }

    /// The effect's own `item` is deliberately not taken: the slot-machine spin
    /// is the HUD's and it reads the held item off the packed HUD poll, so all
    /// this owes is the fact that a FRESH pickup happened — the slot re-spins
    /// even on the same item id, which a value compare could not tell it.
    ///
    /// Only a car with a CELL has a slot to spin. The engine emits these for
    /// every car, bots included, and a bot's tick would only re-evaluate the
    /// race chrome for a slot nobody draws.
    func itemPickup(_ id: EngineIdentity) {
        guard hasCell(id) else { return }
        state.itemPickupTick[id] = (state.itemPickupTick[id] ?? 0) + 1
    }

    func itemReady(_ id: EngineIdentity) {
        guard hasCell(id) else { return }
        state.itemReadyTick[id] = (state.itemReadyTick[id] ?? 0) + 1
    }

    private func hasCell(_ id: EngineIdentity) -> Bool {
        sceneCars.contains { $0.cell && $0.id == id }
    }

    // MARK: - Results

    // NOTHING ABOUT THE BOARD IS COMPOSED HERE. The cup points are banked and
    // the standings board is composed and RETAINED behind the room handle by the
    // EXECUTOR, inside the event drain, against the room's series and retained
    // field — before the board effects, the order the corpus pins. The
    // no-session refusal that used to be this file's `guard sessionHandle != 0`
    // is the seam's (`ttp_live_store_standings`), the `broadcast-standings`
    // effect is a republish, and the phones read the board off the lobby frame.

    /// The results overlay, off the ROOM-RETAINED board.
    ///
    /// A `null` answer — which `TTP.obj` gives back empty, and the failable init
    /// then turns into `nil` — means NO board is out. That is no overlay rather
    /// than a blank one, which is the whole reason the live form answers null
    /// instead of an empty board.
    func showResults() {
        let series = TTP.obj(ttp_race_series_state_json(net.roomHandle))
        state.nextTrackId = series["nextTrack"] as? String
        state.seriesCupId = (series["cup"] as? [String: Any])?["id"] as? String
        state.results = GameState.ResultsView(TTP.obj(ttp_ui_results_view_live_json(
            net.roomHandle, ttp_race_intermission_ms())))
    }

    /// The podium reveal has landed: stamp `settled` on the retained board and
    /// republish if it moved.
    ///
    /// The phones were handed this board the moment the race ended, which is the
    /// moment the TV STARTS revealing what the cup did with it — `settled` is
    /// their cue to stop reporting the race and report the cup. WHICH boards
    /// settle is the rule's, not this file's (only a cup's LAST), so this is
    /// armed on every results screen and the answer decides.
    ///
    /// The same moment is the one a build may block the main thread in: the totals
    /// and the first frame of the fill are on the glass (`settleDelayMs`).
    func settleStandings() {
        if ttp_ui_settle_standings(net.roomHandle) != 0 { net.publishSnapshot() }
        prepareNext()
    }

    // MARK: - Timers the effects arm

    /// THE FINISH FLOURISH. When this arrives the race is STILL RUNNING — the
    /// place cards are up, the song is playing and the field is moving. This is
    /// the timer that ends it: after `ms` (race_flow.h FINISH_FLOURISH_MS),
    /// endFlourish() drops the hold, freezes the picture and resolves whatever
    /// is left, and the sim's own _raceEnd lands the board.
    func armResults(ms: Double) {
        // The board opens on the winner's car: decode it while the flourish runs.
        if let lead = display.hud().first(where: { $0.place == 1 }),
           let car = sceneCars[safe: lead.slot]?.carIndex, let model = proto.carModels[safe: car % proto.carModels.count] {
            Task.detached { _ = PitArt.car("pit-pass/\(model).webp", width: RaceResultsView.featureWidth) }
        }
        resultsTask?.cancel()
        resultsTask = Task { @MainActor in
            try? await Task.sleep(nanoseconds: UInt64(ms * 1_000_000))
            guard !Task.isCancelled else { return }
            self.resultsTask = nil
            self.endFlourish()
        }
    }

    func armIntermission(ms: Double, deadline: Double) {
        clearIntermission()
        state.intermissionDeadline = deadline
        intermissionTask = Task { @MainActor in
            try? await Task.sleep(nanoseconds: UInt64(ms * 1_000_000))
            guard !Task.isCancelled else { return }
            self.advanceSeriesRace()
        }
    }

    /// Every exit from the results screen lands here, and the flourish's hold is
    /// one of the timers it kills: a reveal still pending when the host jumps to
    /// the next race (or back to the lobby) would paint the board over a
    /// countdown.
    func clearIntermission() {
        flourishing = false
        resultsTask?.cancel()
        resultsTask = nil
        intermissionTask?.cancel()
        intermissionTask = nil
        if state.intermissionDeadline != nil { state.intermissionDeadline = nil }
    }
}

extension Array {
    subscript(safe index: Int) -> Element? {
        indices.contains(index) ? self[index] : nil
    }
}

extension EngineIdentity {
    /// The identity as a JSON-encodable Swift value, for building a payload that
    /// `TTP.json` will re-encode. Round-tripping through the JSON text is what
    /// keeps a numeric seat numeric.
    var numericOrString: Any {
        if let n = Int(json) { return n }
        return description
    }
}
