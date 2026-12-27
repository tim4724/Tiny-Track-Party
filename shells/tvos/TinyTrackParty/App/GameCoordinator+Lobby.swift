import Foundation
import UIKit

/// The coordinator's lobby half: the seat grid, the host's pick, the reconnect
/// cards, and the controller messages that drive them.
@MainActor
extension GameCoordinator {

    // MARK: - The empty lobby's tour

    /// The empty lobby tours the catalogue, and a picked card tours the races
    /// it will actually run (`ttp_race_demo_next_json`). The web's
    /// `rotatePreview` has the why. A picked swap does not move `trackId`:
    /// Start still launches race 1.
    func rotatePreview(_ dt: Double) {
        guard state.screen == .lobby, lobbyDemo.active else { previewShownMs = 0; return }
        let before = (previewShownMs / 1000).rounded(.down)
        previewShownMs += dt * 1000
        guard (previewShownMs / 1000).rounded(.down) != before else { return }
        // The attract grid is bound to the display. Its packed HUD has the
        // same display laps as the full race snapshot, without the JSON.
        let leaderLap = display.hud().lazy.map(\.lap).max() ?? 0
        let next = TTP.obj(ttp_race_demo_next_json(
            net.roomHandle, previewTrackId.isEmpty ? trackId : previewTrackId,
            previewShownMs, Double(leaderLap), Int32(previewIndex)))
        if let n = next["index"] as? NSNumber { previewIndex = n.intValue }
        guard let id = next["trackId"] as? String, !id.isEmpty else { return }
        if let picked = pick["trackId"] as? String, !picked.isEmpty {
            showPreview(id, index: previewIndex)
        } else {
            setTrack(id)
            syncLobbyAudio()
            refreshLobby()
        }
    }

    /// Move the lobby picture along a picked card. The launch track stays.
    func showPreview(_ id: String, index: Int) {
        previewTrackId = id
        previewIndex = index
        previewShownMs = 0
        lobbyDemo.refresh(force: true)
        refreshCupSlot()
    }

    // MARK: - The seat grid

    /// The attract demo's refresh, and a NEW TRACK may wait for the picks to
    /// settle: `ttp_race_preview_wait_ms` builds a lone pick at once and makes
    /// one hard on the heels of another move (or of a build, which is how picks
    /// queued behind one arrive) wait, so a host flicking through cups builds
    /// for the last pick. Every other refresh (a join, a leave, a car pick) is a
    /// re-dress and runs at once; one landing while a move waits waits with it,
    /// since the move's refresh reads the roster too. The phones do not wait:
    /// the pick's snapshot is already out.
    func refreshDemo() {
        guard lobbyDemo.trackMoving else { lobbyDemo.refresh(); return }
        demoMove?.cancel()
        demoMove = nil
        let now = CACurrentMediaTime() * 1000
        let ms = ttp_race_preview_wait_ms(now, demoMoveAskedMs, sceneBuiltMs)
        demoMoveAskedMs = now
        guard ms > 0 else { lobbyDemo.refresh(); return }
        demoMove = Task { @MainActor [weak self] in
            // No tolerance: the default let the sleep land 14-82 ms late.
            try? await Task.sleep(for: .milliseconds(ms), tolerance: .zero)
            // A START walked meanwhile has taken the scene for its race, and a
            // suspended app stopped the demo on purpose.
            guard let self, !Task.isCancelled, !self.suspended,
                  self.state.screen == .lobby else { return }
            self.lobbyDemo.refresh()
        }
    }

    /// Re-read the lobby from the ROOM HANDLE. There is no roster copy in this
    /// shell to keep in step: `ttp_ui_roster_seats_room_json` reads the room's
    /// own records across the `ttp_room.h` seam, and `ttp_ui_seat_grid_json` pads
    /// the result to `maxPlayers` with open placeholders.
    ///
    /// The padding is the MODEL'S so that three shells cannot pad differently,
    /// which is also why this hands seats back rather than appending its own.
    func refreshLobby() {
        let seats = TTP.strOrEmpty(ttp_ui_roster_seats_room_json(net.roomHandle, net.hostIdJSON))
        let grid = TTP.arr(ttp_ui_seat_grid_json(seats))
        // Written only on a change, like `cells`: every write re-evaluates the
        // lobby, and this runs on every roster announce, mid-race included.
        let next = grid.enumerated().compactMap { GameState.Seat($0.element, index: $0.offset) }
        if next != state.seats { state.seats = next }

        // The join plink, and the attract demo's debounce. Both ride the roster
        // render on the web for the same reason they do here: this is the one
        // place that knows the roster moved.
        audio.roster(count: state.seats.filter { !$0.open }.count,
                     inLobby: state.screen == .lobby)
        if state.screen == .lobby { refreshDemo() }

        // THE SCREENSAVER waits while a party exists, and only then: the rule is
        // session.h's keep_screen_awake, the same one Android's keep-screen-on
        // and the web's wake lock ask (docs/native-port/shells.md).
        let hold = ttp_net_keep_awake(net.roomHandle) != 0
        if UIApplication.shared.isIdleTimerDisabled != hold {
            UIApplication.shared.isIdleTimerDisabled = hold
            print("[ttp] idle timer \(hold ? "held" : "released")")
        }

        // An emptied lobby waits on its ticket, not under the link overlay.
        refreshLink()

        // The LAN record tracks OCCUPANCY too (CONTRACT.md §8): a room that just
        // filled goes off the air, and one a leaver reopened comes back. This is
        // the one place that knows the roster moved, which is why it rides here
        // rather than owning a subscription of its own.
        syncAdvertisement()

        // The right rail's race card. It rides the ROSTER render for the same
        // reason the web's does (`renderRoster` calls `renderLobbyPick`): the
        // pre-pick slot names the host, so a join or a rename changes it.
        //
        // Nothing outside the screenshot harness called this, so on the live
        // board the rail stayed empty through every pick — a host chose a cup on
        // their phone and the TV showed no cup, no circuits, no difficulty.
        refreshCupSlot()

        // No publish here, deliberately: every road into this render is a walk
        // that already published (announce, the pick's own push, the created
        // frame) — the web's renderRoster doesn't republish either, and a
        // second retained-snapshot write per roster event is pure wire noise.

        // THE SILENT AUTO-PAUSE RIDES THE ROSTER, exactly as it does on the web
        // (`net.flow.on('rosterchange', refreshAutoPause)`). Every roster
        // movement is a candidate: a disconnect, a reconnect, a rekey, a leave,
        // a seat expiry. Without this the freeze only ever ran from the deferred
        // post-GO re-check, so a party that walked away MID-RACE left the cars
        // driving themselves on a television nobody was holding a phone at.
        //
        // Cheap by construction: the model's own `ttp_ui_auto_pause_asks` gate
        // is the first thing `refreshAutoPause` consults, and in the lobby it
        // says no before anything is gathered.
        refreshAutoPause()
    }

    // MARK: - What the phones say

    /// The "game" bucket: everything the peer-message walk did not handle as a
    /// seat rule (the routing — and the host's SELECT_MODE — already happened
    /// inside `PartyNet`'s walks); these are the messages that need a RACE.
    ///
    /// Every button press routes through `ttp_net_controller_action`, gates
    /// included: START_GAME needs the host AND every other racer ready,
    /// SERIES_NEXT is host-only, pause/resume are any player's, and re-deriving
    /// any of that here is exactly the if-chain the verdict replaced — it
    /// existed in two shells with the gates spelled twice.
    func handleControllerMessage(from: EngineIdentity, _ msg: [String: Any]) {
        guard let type = msg["type"] as? String else { return }
        if type == proto.msgControl {
            // CONTROL stays on its own short-circuit: it is the relay-fallback
            // INPUT path (sensor-rate when the fastlane is down), and adding a
            // crossing there was measured and refuted.
            guard sessionHandle != 0 else { return }
            // THE MASK IS DERIVED HERE, NEVER SENT. It is a PRESENCE bitmask over
            // the three fields (1 = s, 2 = b, 4 = u) and the ABI leaves an absent
            // field UNTOUCHED on the car — which is what makes a partial CONTROL
            // legal, and what makes a wrong mask silent.
            //
            // This used to read `msg["mask"]`. There is no such key on the wire
            // (`controller/Net.js` sends `{s, b, u, type}`), so the mask was 0 on
            // every sample: "nothing present", every field skipped, every car
            // left un-steered for the whole race. Nothing errored, the packets
            // all arrived, and the cars simply never answered the phones.
            var mask: Int32 = 0
            var s = 0.0, b = 0.0, u = 0.0, h = 0.0, d = 0.0
            if let v = msg["s"] as? Double { mask |= 1; s = v }
            // `b` is a number OR a bool, matching the reader this was ported
            // from — a phone that sends `true` must brake, not be ignored.
            if let v = msg["b"] as? Double { mask |= 2; b = v }
            else if let v = msg["b"] as? Bool { mask |= 2; b = v ? 1 : 0 }
            if let v = msg["u"] as? Double { mask |= 4; u = v }
            if let v = msg["h"] as? Double { mask |= 8; h = v }
            if let v = msg["d"] as? Double { mask |= 16; d = v }
            // Applied on ARRIVAL rather than queued for the next tick: the input
            // path is 4.6 us, and buffering it would add a frame of latency to
            // the one thing players feel.
            ttp_process_input(sessionHandle, from.json, mask, s, b, u, h, d)
            return
        }
        switch TTP.strOrEmpty(ttp_net_controller_action(net.roomHandle, sessionHandle,
                                                        from.json, type)) {
        case "start-race": startRace()
        case "series-next": advanceSeriesRace()
        case "pause": pauseRace()
        case "resume": resumeRace()
        case "return-to-lobby": returnToLobby()
        // The host's Sound switch (the verdict re-checks host). The republish
        // inside setSoundOn echoes the new state back to every phone.
        case "set-sound": setSoundOn((msg["on"] as? Bool) ?? true)
        case "set-frame-rate": setHalfRate((msg["half"] as? Bool) ?? false)
        default: break   // "none" — refused, or not a word this layer knows
        }
    }

    /// The lobby's right rail: which name, how many races and which circuits to
    /// draw as minis.
    ///
    /// EVERY FIELD IS `ttp_ui_cup_slot_json`'s, keys plus data and never composed
    /// copy — the two English strings live in `Copy`. Nil before the host has
    /// picked, which the view renders as no card at all rather than an empty one.
    func refreshCupSlot() {
        // The model answers a bare `null` before a pick, which `TTP.obj` reads
        // back as an empty dictionary and `CupSlot.init?` refuses. The live
        // card is the stored pick (`ttp_ui_cup_slot_room_json`). Random and the
        // tour stay undrawn; the pure slot stays the gallery's.
        let next = GameState.CupSlot(TTP.obj(ttp_ui_cup_slot_room_json(net.roomHandle)))
        if next != state.cupSlot { state.cupSlot = next }
        // The shelf's mark names the circuit on camera, so it moves with the
        // preview as well as with the pick.
        let mark = TTP.obj(ttp_ui_shelf_mark_room_json(
            net.roomHandle, previewTrackId.isEmpty ? trackId : previewTrackId))
        let shelf = GameState.ShelfMark(current: mark["current"] as? String,
                                        subtitle: mark["subtitle"] as? String)
        if shelf != state.shelfMark { state.shelfMark = shelf }
    }

    /// The attract grid, as the scene's roster. `cell: false` throughout: the
    /// lobby draws one overview camera over the whole track, not a split screen.
    ///
    /// The ids here are the demo layer's own grid slots (`demo-<slot>`),
    /// namespaced by `ttp_race_demo_live_json` precisely so they cannot
    /// collide with the integer phone slots the real race rebuilds its field from.
    func setDemoSceneCars(_ field: [Any]) {
        sceneCars = demoSceneCars(field)
        rebuildScene()
    }

    /// The demo's in-place swap: same slots, new liveries/models/names/drivers —
    /// a car pick, or a join or leave on a full grid (the demo ids are slots).
    /// `ttp_display_reroster` keeps the meshes, the baked shadows and the
    /// preview camera's orbit phase — the full rebuild this used to pay is why
    /// choosing a car on a phone visibly snapped the lobby camera back to its
    /// start bearing. A refusal (C++'s call) falls back to the full build.
    func redressDemoSceneCars(_ field: [Any]) {
        sceneCars = demoSceneCars(field)
        rebuildScene(tryRedress: true)
    }

    private func demoSceneCars(_ field: [Any]) -> [SceneCar] {
        field.compactMap { entry in
            guard let p = entry as? [String: Any],
                  let id = EngineIdentity.from(p["id"]) else { return nil }
            return SceneCar(id: id,
                            colorIndex: Int(p["colorIndex"] as? Double ?? 0),
                            name: p["name"] as? String ?? "",
                            cell: false,
                            carIndex: (p["carIndex"] as? Double).map(Int.init),
                            skinIndex: Int(p["skinIndex"] as? Double ?? 0),
                            player: p["player"] as? Bool ?? true)
        }
    }

    // MARK: - Reconnect cards

    /// The dropped seats awaiting a rejoin. The DIFF is the model's: it answers
    /// which cards to attach and which to drop, against the set this shell says
    /// is currently shown — which is one of the three pieces of state the model
    /// threads but does not hold.
    func applyReconnectCards(_ seats: [[String: Any]]) {
        // `peerIndex`, NOT `id`. These are ttp_net_reconnect_card_json answers
        // and that payload is {peerIndex,name,colorIndex,url} — session.cc's
        // copyKey names the three keys and `id` is not among them. Reading `id`
        // matched no seat, so the diff answered an empty `add` and a dropped
        // racer's cell never showed its reconnect QR: their car kept racing
        // with no way to rejoin it, silently. Android fixed the same bug; the
        // WEB is the correct twin.
        //
        // Built POSITIONALLY, nulls included, because `add` carries POSITIONS
        // into this list — a compacted array would shift them.
        let wanted: [Any] = seats.map { EngineIdentity.from($0["peerIndex"])?.numericOrString ?? NSNull() }
        let diff = TTP.obj(ttp_ui_reconnect_diff_json(
            TTP.json(shownReconnectIds.map { $0.numericOrString }),
            TTP.json(wanted)))

        for id in (diff["remove"] as? [Any] ?? []).compactMap(EngineIdentity.from) {
            shownReconnectIds.remove(id)
            reconnectURLs[id] = nil
        }
        // `add` carries POSITIONS into seatIds while `remove` carries IDS — the
        // mixed convention ttp_ui.h documents on the diff. This loop read the
        // positions as ids for a while, so the lookup below matched no seat and
        // no reconnect QR ever attached; the dropped racer's cell showed an
        // empty card frame with nothing to scan.
        for i in (diff["add"] as? [Any] ?? []).compactMap({ ($0 as? NSNumber)?.intValue }) {
            guard seats.indices.contains(i),
                  let id = EngineIdentity.from(seats[i]["peerIndex"]) else { continue }
            // The card is used AS HANDED. Re-composing it here overwrote its
            // `url` with the generic join URL and threw away the per-seat
            // `?claim=<peerIndex>` PartyNet spliced in — so the QR would drop
            // the player into a NEW seat instead of reclaiming theirs, leaving
            // their still-racing car unrekeyed.
            shownReconnectIds.insert(id)
            reconnectURLs[id] = seats[i]["url"] as? String
        }
    }

    // MARK: - The harness's demo race

    /// Stand a race up with scripted players. Still captures skip the
    /// countdown. The tour keeps it. This is the session the real race uses — a
    /// harness that faked the field would photograph a screen the game cannot
    /// produce. `pick` is the host's, nil for `trackId` alone.
    func startDemoRace(humans: Int, seed: UInt32? = nil, pick: [String: Any]? = nil,
                       countdownSeconds: Int = 0) {
        let catalogue = TTP.obj(ttp_ui_catalogue_json())
        if trackId.isEmpty {
            // No literal fallback: a hardcoded track id that the catalogue does
            // not contain fails INSIDE ttp_session_begin, which is a long way
            // from the line that guessed it.
            guard let first = (catalogue["catalog"] as? [[String: Any]] ?? [])
                    .first?["id"] as? String else {
                state.lastError = "the shipped catalogue is empty — was ttp_ui_configure called?"
                return
            }
            trackId = first
        }
        // FAKE HUMANS, not an empty roster. `buildField` gives a split-screen
        // CELL to human seats and none to the CPUs that top the grid up, so
        // launching with `players: []` produces a legal race that renders under
        // ONE overview camera — a pretty picture of the track, and not the
        // screen the gallery is supposed to be showing.
        //
        // WHO they are is the engine's BENCH ROSTER (race_flow.h benchPlayers),
        // not this file's: three shells photograph these screens side by side,
        // and the Ann/Bo/Cy/Di this used to spell made every comparison carry a
        // rename about nothing under inspection. Only the seat NUMBERS stay
        // here, because a screenshot party is seated in this room.
        let players: [[String: Any]] = Scenarios.benchRoster(humans, track: trackId)
            .enumerated().map { i, row in
                ["peerIndex": i + 1,
                 "name": row["name"] ?? "",
                 "colorIndex": row["colorIndex"] ?? i,
                 "carIndex": row["carIndex"] ?? i,
                 "skinIndex": row["skinIndex"] ?? 0]
            }
        // THE PICK GOES ON FIRST, seats after — the same order the lobby
        // scenarios document. `applyPick` rides the null-sender road, which
        // the walk only admits while the room has NO HOST; the first seated
        // player becomes host, so a pick applied after the seats is refused
        // and the launch below dies with `no-track` — which is exactly how
        // every "racing" photograph silently became a picture of the attract.
        net.applyPick(pick ?? ["mode": "track", "trackId": trackId])
        // PRESENCE IS FABRICATED WHERE IT LIVES: the live twins read the ROOM
        // (who is seated, who is disconnected), so the scripted party is
        // SEATED rather than special-cased at every read — the demoRace branch
        // in `connectedPlayers()` was that special case, and the twins walked
        // straight past it: the post-GO auto-pause re-check read an empty room
        // as a race with nobody in it and returned every shot to the lobby.
        // Relay-less is what makes seating safe: the liveness timer only ever
        // starts on a created/joined walk, so nothing sweeps seats that never
        // ping.
        for (index, p) in players.enumerated() {
            guard let id = EngineIdentity.from(p["peerIndex"]) else { continue }
            // Match the guests' Ready badges when the tour returns to the lobby.
            _ = ttp_room_add_player(net.roomHandle, id.json, TTP.json(
                ["name": p["name"] ?? "", "colorIndex": p["colorIndex"] ?? 0,
                 "carIndex": p["carIndex"] ?? 0,
                 "skinIndex": p["skinIndex"] ?? 0, "ready": index > 0]))
        }
        // THROUGH THE SAME WALK THE GAME CALLS. This used to build its own
        // launch payload inline, and that one shortcut is why fifteen race
        // screenshots looked perfect for a build whose Start button had never
        // once worked: the harness reached the launch directly, so it
        // photographed a countdown the only real road could not produce.
        //
        // A harness may fabricate its INPUTS — the seated party above, the pick
        // stored here, a countdown and a seed —
        // but it must not own a second copy of the road: the start below is
        // `ttp_race_start_live_json`, the one the live game runs, so a break in
        // the launch breaks the shots too.
        startRace(countdownSeconds: countdownSeconds, seed: seed)
    }
}
