import Foundation
import SwiftUI

/// The coordinator's net edge: what a relay event makes the game do.
///
/// `PartyNet` owns the socket, its own three timers and the room state machine, and
/// decides nothing — every answer it acts on is a `ttp_room_*` / `ttp_net_*`
/// call. This file is the other side of that split: it takes the events PartyNet
/// raises and turns them into race-flow entry points and `GameState` writes.
///
/// The rule that keeps the two apart: PartyNet may not know what a race is, and
/// this file may not know what a socket is.
@MainActor
extension GameCoordinator {

    func wireNet() {
        // The room is warm; the join ticket can be drawn.
        net.onRoomReady = { [weak self] code, url in
            guard let self else { return }
            // A rejoin of the same room answers room-ready again: the ticket
            // already holds its code. A NEW room's must not show the old one.
            let fresh = self.state.joinURL != url
            if fresh { self.state.joinQR = nil }
            self.state.roomCode = code
            self.state.joinURL = url
            // And on the LAN, for a launcher's one-tap join (CONTRACT.md §8).
            // Same moment as the code by design: the two are one answer, "this
            // room is joinable", published two ways.
            self.syncAdvertisement()
            // The bitmap OFF the main thread, a beat behind: `createCGImage`
            // waits on a GPU readback (and the first one builds the CIContext),
            // which held the display link's thread while the lobby animates.
            // The ticket reserves the square until it lands; a ticket taken
            // down meanwhile (`clearJoinTicket`) keeps it from landing.
            guard fresh || self.state.joinQR == nil else { return }
            Task {
                let qr = await Task.detached(priority: .userInitiated) { QRCode.image(for: url) }.value
                if self.state.joinURL == url { self.state.joinQR = qr }
            }
        }

        // The room itself died under us (the relay's hostless grace, a refused
        // rejoin, or the fresh room `resume()` dials after an ended party).
        // Terminal for the ROOM, not for us: PartyNet is already dialling a
        // fresh one, so the display's job is a fresh party's lobby. A race the
        // dead room stranded is wound down first — the session is disposed and
        // the flow flipped before the lobby comes up — and the ticket comes
        // down before the replacement warms, so nobody scans a dead code.
        net.onRoomGone = { [weak self] in
            guard let self else { return }
            if self.sessionHandle != 0 { self.returnToLobby() }
            self.clearJoinTicket()
            self.landOnFreshLobby()
        }

        // Any roster movement: a join, a rename, a car pick, a ready toggle, a
        // drop. The seat grid is re-read off the ROOM HANDLE rather than from a
        // roster we carry, so there is no copy here to keep in step.
        net.onRosterChanged = { [weak self] in self?.refreshLobby() }

        // Every participant gone while someone waits, past the grace window.
        // The policy is RoomFlow's; performing it is returning to the lobby.
        net.onRaceAbandoned = { [weak self] in self?.returnToLobby() }

        // The display's OWN link (the `set-link` effect): the overlay, and a
        // re-ask of the auto-pause rule, which reads the link through its own
        // seam — a link that is down freezes a live race rather than letting
        // it run blind, and the relay's created/joined thaws it.
        net.onLink = { [weak self] link in
            guard let self else { return }
            self.state.link = link.state == "connected" ? nil : link
            self.refreshAutoPause()
        }

        // A phone said something. The ROUTING already happened (PartyNet asked
        // `ttp_net_message_action`); what arrives here is the "game" bucket.
        net.onControllerMessage = { [weak self] from, msg in
            self?.handleControllerMessage(from: from, msg)
        }

        // A seat finished its HELLO handshake and has been told its item.
        net.onPlayerWelcomed = { [weak self] id in
            self?.relightItem(for: id)
            self?.refreshLobby()
        }

        // A seat freed for good: outside the lobby only when the room closes or
        // the relay no longer knows the peer, and then its car leaves the race.
        // In the lobby the seat is simply gone and the roster refresh covers it.
        net.onPlayerLeave = { [weak self] id in
            guard let self else { return }
            if self.sessionHandle != 0 { self.forfeit(id) }
            self.refreshLobby()
        }

        // A dropped player came back on a DIFFERENT device: their car and their
        // banked cup points move to the new seat.
        net.onPlayerRekey = { [weak self] old, new in self?.rekey(old, new) }

        // A seated player renamed themselves mid-party.
        net.onPlayerRenamed = { [weak self] id, name in self?.renamePlayer(id, name) }

        // The dropped seats currently awaiting a rejoin, as reconnect cards. The
        // DIFF is the model's (`ttp_ui_reconnect_diff_json`); what the shell
        // holds is which cards actually attached.
        net.onReconnectSeats = { [weak self] seats in self?.applyReconnectCards(seats) }

        // The stored pick resolved a (possibly new) preview circuit — a host's
        // SELECT_MODE, the boot seed, or a cup advancing. The pick rules
        // themselves are the walk's (`ttp_net.h`'s selectModeWalk); what is
        // performed here is the scene swap and the lobby re-render, exactly the
        // web's `onTrackChange: (id) => { selectTrack(id); renderRoster(); }`.
        // The full lobby refresh, not just the race card: `lobbyDemo.refresh()`
        // rides it, and without that the attract race keeps driving the OLD
        // circuit — the board's preview never moves when the host picks.
        net.onTrackChange = { [weak self] id in
            // Remember every confirmed pick's resolved circuit: it is what the
            // NEXT party's lobby attracts on before anyone joins (the web's
            // LAST_TRACK_KEY rule; localStorage there, UserDefaults here). The
            // walk only ever resolves catalogue tracks, so no membership check.
            if !id.isEmpty {
                UserDefaults.standard.set(id, forKey: GameCoordinator.lastTrackKey)
            }
            self?.setTrack(id)
            self?.refreshLobby()
        }
        net.onRenderLobbyPick = { [weak self] in self?.refreshCupSlot() }

        // What PartyNet needs FROM the game, as closures rather than a back
        // reference, so the transport half stays unable to reach the race half.
        net.sessionHandle = { [weak self] in self?.sessionHandle ?? 0 }
        // Manual pause only: the silent auto-pause lifts on the reconnect itself
        // (refreshAutoPause fires on the roster change), before the WELCOME goes
        // out.
        net.isPaused = { [weak self] in self?.state.paused ?? false }
        // The display's mute, for the snapshot's `soundOn` — so the host phone's
        // Sound row shows the live state rather than guessing at it.
        net.isSoundOn = { [weak self] in !(self?.audio.muted ?? false) }
        net.onRelayError = { [weak self] why in self?.state.lastError = "relay: \(why)" }

        // The lobby's attract race drives the picked track behind the boards.
        lobbyDemo.room = { [weak self] in self?.net.roomHandle ?? 0 }
        lobbyDemo.trackId = { [weak self] in
            guard let self else { return "" }
            return self.previewTrackId.isEmpty ? self.trackId : self.previewTrackId
        }
        // THE ROSTER, THEN THE BIND. `onField` puts the attract grid into the
        // scene the renderer draws from; without it the demo raced invisibly.
        // `cell: false` throughout — the lobby keeps its single overview camera.
        lobbyDemo.onField = { [weak self] field in self?.setDemoSceneCars(field) }
        // Only the picks changed: re-dress the slots in place so the attract
        // race keeps driving and the preview camera keeps its orbit phase.
        lobbyDemo.onRedress = { [weak self] field in self?.redressDemoSceneCars(field) }
        lobbyDemo.onSession = { [weak self] handle in self?.display.bind(session: handle) }

        // The two loops. `onFrame` is the race tick; `onSlowTick` is the ~6 Hz
        // poll that paints the HUD and pushes items — nothing in either changes
        // faster than it has to.
        display.onFrame = { [weak self] dt in self?.frame(dt) }
        display.onSlowTick = { [weak self] in self?.slowTick() }
        // Fires once, when a built scene first reaches the panel. At boot the
        // preview pick lands long before the pixels do, so without this nothing
        // ever asks the backdrop question again and the paper would stay up for
        // the whole lobby (the mirror of the flash it exists to stop).
        display.onFirstPaint = { [weak self] in
            BootClock.mark("first paint")
            // THE PAPER GOES WITHOUT ITS FADE, UNDER THE SPLASH, AND THE SPLASH
            // LIFTS ON THE SAME PAINT. The reveal is otherwise a 0.45 s fade of
            // the paper off the live scene, and lifting the splash on it half-run
            // reads as THREE steps — title, wallpaper, track — where it should be
            // two. Holding the splash for the fade was the other answer, and it
            // spent that long on an animation nobody could see.
            var snap = Transaction()
            snap.disablesAnimations = true
            withTransaction(snap) { self?.refreshBackdrop() }
            self?.refreshCover()
        }
    }

    /// The connection overlay's RECONNECT button.
    func reconnectLink() { net.reconnect() }

    // MARK: - The two loops

    /// One race frame. THREE crossings and no more: the sim tick, the event
    /// drain, and the audio frame. Nothing about a car is serialized out.
    func frame(_ dt: Double) {
        if sessionHandle != 0 {
            // THE COUNTDOWN GATE. The grid is dressed, framed and painted by
            // now; "3, 2, 1" waits here until the scene has stopped assembling
            // itself. Skipping the update while it waits costs nothing — the
            // countdown holds the cars anyway, so this only extends the pose
            // they were already in.
            guard releaseCountdown() else { audio.frame(nowMs: nowMs()); return }
            // THE CURTAIN CALL: a finished race does not freeze behind its
            // board. Every car is home and drives its own victory lap, muted
            // and raising nothing, until the next race or the lobby takes the
            // scene.
            if raceEnded {
                ttp_coast(sessionHandle, dt * 1000)
            } else {
                ttp_update(sessionHandle, dt * 1000)
                // Drained IMMEDIATELY after the update: the event queue is
                // per-handle and a second update would overwrite it.
                drainRaceEvents()
            }
        } else {
            lobbyDemo.step(dt)
            rotatePreview(dt)
        }
        audio.frame(nowMs: nowMs())
    }

    /// The frame's one drain. WHICH events do what — the countdown routing, the
    /// GO beat, the intermediate board skipped when
    /// the last human is home, the whole end-of-race order (points banked
    /// against the room's series BEFORE the board effects) — is decided inside
    /// the wasm off the queued events and the two live handles
    /// (`ttp_race_events_live_json`). The lifecycle routing table this shell
    /// once owned — and once fed to the ordinary-event filter, where the beats
    /// vanished and the room sat in COUNTDOWN forever — is not a shell concern
    /// any more.
    ///
    /// NOTHING RIDES BESIDE THE EFFECTS. `endRace`'s ranked board used to, as
    /// the context the show-results / final broadcast-standings effects read;
    /// the walk banks the cup points and composes and RETAINS the standings
    /// against it now, so the rows never leave C++ and every effect here is
    /// self-contained.
    func drainRaceEvents() {
        guard sessionHandle != 0 else { return }
        let answer = ttp_race_events_live_json(
            sessionHandle, net.roomHandle,
            audio.ready ? 1 : 0, fastForwarding ? 1 : 0,
            ttp_race_intermission_ms(), nowMs())
        // Nothing fired, which is nearly every frame: performing an empty list
        // is a no-op, so skip the String, the parse and the dictionary.
        if let answer, strcmp(answer, TTP.noEffects) == 0 { return }
        run(TTP.obj(answer))
    }

    /// The ~6 Hz poll. Everything the DOM used to be written for per frame lives
    /// here instead, and the finish check rides it rather than asking sixty times
    /// a second whether anyone has crossed the line.
    func slowTick() {
        // Not once the race has ended: the coasting field is no longer the
        // race, and a cut-off car crossing the line behind the board would
        // flip its cell to a finish card the board does not show.
        guard sessionHandle != 0, state.screen == .race, !raceEnded else { return }
        // While a field is being replaced, its native HUD slots are empty.
        // Leave the previous chrome alone until the new roster is installed.
        if display.hasScene && !sceneBuildPending { paintHUD(display.hud()) }
        pushItems()

        // The finish. `ttp_ui_race_flow_live_json` answers {allDone} and is
        // ~11 us, which is why it is here and not on the frame.
        //
        // A dropped racer is NOT forfeited here: their car and cell stay, with
        // the reconnect card, until the lobby frees the seat. The flourish's
        // end bounds the race, and the sim's DNF ladder resolves the car.
        let flow = raceFlow()
        if flow["allDone"] as? Bool == true, !raceEnded, !flourishing {
            // THE FLAG — and the race does NOT stop here. Hold the sim's own end
            // open so the field keeps moving for the flourish (the cars that are
            // home drive themselves; Game's victory-lap autopilot), then let the
            // walk paint the cards and hand the phones the board. Without the
            // hold there is nothing to watch: when the last human is also the
            // last car, raceOver() is already true on this frame.
            flourishing = true
            ttp_hold_end(sessionHandle, 1)
            run(TTP.obj(ttp_race_flag_live_json(sessionHandle, net.roomHandle)))
        }
    }

    /// THE FLOURISH'S FAR END: stop holding the race open and resolve the rest
    /// of it at once.
    ///
    /// NOT COSMETIC, which is what made this worth porting rather than shrugging
    /// at. Calling `endRace()` straight from here — which is what this shell did
    /// — ends the race with the BOTS STILL MID-LAP, so they reach the results
    /// board unfinished and the standings a TV shows differ from the ones a
    /// browser shows for the same race. The burst runs the deterministic sim on
    /// to its own end with no rendering, so every car finishes (or DNFs) the way
    /// it would have, and `endRace` then fires from the sim's own `_raceEnd`.
    ///
    /// THE HOLD COMES FIRST. `ttp_fast_forward` advances the world with no
    /// frames, and a just-finished human keeps driving a victory lap — so
    /// without freezing the field at the finish moment the chase camera is seen
    /// whipping across the track to a far-away pose, through the translucent
    /// results glass. Released once the burst is drained, under the board's
    /// fade: from there the field coasts (`frame`).
    ///
    /// `fastForwarding` is read by `dispatch`: the burst is SKIPPING, not
    /// racing, so its events must not spawn visuals. The muting is already the
    /// wasm's (ttp_fast_forward runs silent).
    func endFlourish() {
        guard flourishing, sessionHandle != 0, ttp_racing(sessionHandle) != 0 else { return }
        flourishing = false
        ttp_hold_end(sessionHandle, 0)
        display.hold(true)
        fastForwarding = true
        ttp_fast_forward(sessionHandle)
        // Drained here rather than left for the next frame: the burst queues
        // every remaining finish AND the race's end, and the next `ttp_update`
        // would overwrite the queue. Decided muted — the burst is skipping,
        // not racing.
        drainRaceEvents()
        fastForwarding = false
        // Only if the burst ended the race: a paused session fast-forwards
        // nothing, and its hold is the pause's to lift.
        if raceEnded { display.hold(false) }
    }

    /// `{allDone, forfeit[]}` — both halves in ONE crossing, deliberately: the
    /// boundary is what costs here, not the rule. The role sets are GATHERED in
    /// C++ off the two handles (carIds and finishedIds off the engine, aiIds
    /// off the bot registry, disconnectedIds off the room) — this shell used to
    /// assemble them, misspelled the keys, and the absent sets read as legal.
    /// A relay-less demo race reads an EMPTY room: no seat is disconnected, so
    /// nothing forfeits, which is what the fabricated-players branch existed
    /// to fake. Humans-all-done on a FINISH event is read inside the drain now;
    /// what is left here is the slow tick's safety net for the paths that carry
    /// no finish event (a drop, a forfeit, a rekey).
    func raceFlow() -> [String: Any] {
        guard sessionHandle != 0 else { return [:] }
        return TTP.obj(ttp_ui_race_flow_live_json(sessionHandle, net.roomHandle))
    }

    // MARK: - What the loops paint

    private func paintHUD(_ slots: [DisplayHost.HudSlot]) {
        // The cell rects are re-read here rather than per frame: they change only
        // on a resize or a cell-count change, and re-laying SwiftUI chrome at
        // 60 Hz would be view-tree churn the web's `style.left` write is not.
        // The cars that own a view, in the order they were named to
        // `ttp_display_cells` — so index i here is cell i there, and there is no
        // per-car cell NUMBER to look up because the model never sends one.
        let viewed = sceneCars.filter(\.cell)
        let rects = display.cellRects(count: viewed.count)
        var cells: [GameState.CellHUD] = []
        var cardMask: UInt32 = 0

        for (i, pair) in rects.enumerated() {
            guard i < viewed.count else { break }
            let car = viewed[i]
            let slot = slots.first { display.roster.indices.contains($0.slot)
                                      && display.roster[$0.slot] == car.id }
            let reconnecting = shownReconnectIds.contains(car.id)
            let finished = slot?.finished ?? false
            // FINISHED wins if both, and the mask is what tells the RENDERER to
            // drop that cell's steer bar — pushed before the frame draws, or the
            // bar shows for one frame under the card.
            if finished || reconnecting { cardMask |= (1 << UInt32(i)) }

            cells.append(GameState.CellHUD(
                index: i,
                car: car.id,
                rect: pair.picture,
                safeRect: pair.safe,
                name: car.name,
                colorIndex: car.colorIndex,
                carIndex: car.carIndex ?? 0,
                place: Int(slot?.place ?? 0),
                lap: Int(slot?.lap ?? 0),
                totalLaps: Int(slot?.totalLaps ?? 0),
                item: slot.flatMap { itemKey($0.item) },
                finished: finished,
                // Kept optional: a forfeit resolved at the flag is finished with
                // no time, and the packed block distinguishes the two.
                finishTime: slot?.finishTime,
                reconnecting: reconnecting && !finished,
                reconnectURL: reconnectURLs[car.id]))
        }
        display.cellCards(mask: cardMask)
        // Nearly every tick repaints what is already up (a place or a lap moves
        // a few times a lap), so only a change is published.
        if cells != state.cells { state.cells = cells }
    }

    /// Relight a (re)joining phone's held item, once.
    ///
    /// A phone recovers all its room and results state from the retained
    /// snapshot replay, but the held ITEM is per-owner and rides its own message
    /// SENT ONLY ON CHANGE — so without this a driver who reconnects mid-race
    /// sits there with a dark USE button until their next pickup, holding an
    /// item they cannot see.
    ///
    /// The seat's held item comes off the live race in C++
    /// (`ttp_ui_welcome_item_live_json`) — one crossing, answering a bare JSON
    /// value (a quoted string, or null for no live car / an empty slot), so it
    /// is unwrapped through a one-element array rather than hand-parsed. It
    /// stamps the session's own outbox, so the next push tick does not repeat
    /// what this just said.
    private func relightItem(for id: EngineIdentity) {
        guard sessionHandle != 0 else { return }
        let answer = TTP.strOrEmpty(ttp_ui_welcome_item_live_json(sessionHandle, id.json))
        let value = TTP.arr("[\(answer)]").first ?? NSNull()
        net.sendTo(id, TTP.json(["type": proto.msgItem, "item": value]))
    }

    /// A held item crosses as a CODE, never a string. The table is DERIVED from
    /// `ttp_audio_cue_id`'s sibling `ttp_item_id` rather than mirrored, so a new
    /// item cannot be half-added.
    private func itemKey(_ code: Int32) -> String? {
        guard code >= 1 else { return nil }
        return TTP.str(ttp_item_id(code))
    }

    /// The per-phone ITEM push. All of it is the model's — it reads the live
    /// session itself (who holds a car, what each slot carries, which cars are
    /// bots) AND the outbox of what each phone was last told, which it stamps
    /// as it answers. This shell keeps no memory of any of it and only sends.
    ///
    /// The stamp therefore lands BEFORE the send, where this shell used to send
    /// first: a `sendTo` that fails now leaves the phone unaware until that
    /// seat's item changes again, instead of retrying on the next tick. See
    /// `ttp_ui.h` — the trade is deliberate, so do not "fix" it by re-adding a
    /// map here.
    func pushItems() {
        guard sessionHandle != 0 else { return }
        for push in TTP.arr(ttp_ui_item_pushes_live_json(sessionHandle)) {
            guard let p = push as? [String: Any], let id = EngineIdentity.from(p["id"]) else { continue }
            net.sendTo(id, TTP.json(["type": proto.msgItem, "item": p["item"] ?? NSNull()]))
        }
    }
}
