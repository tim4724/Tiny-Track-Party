import SwiftUI

/// The lobby: a white ticket rail, a dock of four seats, and the window between
/// them that the live attract race is drawn into (`ttp_display_stage`). Rail and
/// dock are opaque and never reach into the window, so nothing but the pick pill
/// and the info key is composited over the 3D.
///
/// Geometry is the web's boxes at 1920x1080 (`public/display/display.css`), which
/// are points here. Every element stands at its own box: nothing on this board moves
/// when a player joins or the host picks.
///
/// **NOTHING ON THIS SCREEN IS DECIDED HERE.** Every value is a `GameState`
/// property some `ttp_*` call produced: the seat grid and its open-seat padding
/// are `ttp_ui_roster_seats_room_json` + `ttp_ui_seat_grid_json`, the pick is
/// `ttp_ui_cup_slot_room_json`, the marked cup `ttp_ui_shelf_mark_room_json`. If a
/// change to this file needs an `if` about the game, it belongs in
/// `libttp-runtime/ttp/ui_model.cc`.
///
/// THERE IS NO START BUTTON, by design: the host starts from their phone
/// (`MSG.START_GAME`). One here would skip the "who", since whoever holds the
/// remote would start the race, and be a second road into `startRace` that the web
/// has no twin for.
@MainActor
struct LobbyView: View {

    @ObservedObject var state: GameState

    /// Where the remote is. `parked` is a stop that draws nothing, see `focusPark`.
    @FocusState private var focus: Focus?

    private enum Focus: Hashable { case parked, info }

    /// The window's left and bottom edge on whole points: 460.8 and 820.8 in the
    /// web's layout, which its browser snaps the same way. The renderer's own
    /// window rounds outward, so it always reaches under both.
    fileprivate static let railWidth: CGFloat = 461
    fileprivate static let dockTop: CGFloat = 821
    fileprivate static let screen = CGSize(width: 1920, height: 1080)

    var body: some View {
        ZStack(alignment: .topLeading) {
            photo
            Color.white.frame(width: Self.railWidth, height: Self.screen.height)
            JoinTicket(joinURL: state.joinURL, roomCode: state.roomCode, qr: state.joinQR)
            // An empty catalogue means boot has not read one yet.
            if !state.cups.isEmpty {
                CupShelf(cups: state.cups, mark: state.shelfMark,
                         earned: state.starsEarned, total: state.starsTotal)
            }
            if let slot = state.cupSlot {
                PickPill(slot: slot)
                    .frame(width: 1459.2, height: 78.7)
                    .offset(x: 460.8, y: 713.3)
            }
            SeatDock(seats: state.seats)
            #if DEBUG
            if Scenarios.requested == nil { BuildTag().offset(x: 480, y: Tokens.safeMarginY) }
            #endif
            infoBand
            focusPark
        }
        .frame(width: Self.screen.width, height: Self.screen.height, alignment: .topLeading)
        .ignoresSafeArea()
        // The remote arrives PARKED, not on the info key. See `focusPark`.
        .defaultFocus($focus, .parked)
        .onAppear { focus = .parked }
    }

    // MARK: - The window before the 3D

    /// The photograph that stands in the window until a scene has drawn. Built only
    /// where it can be seen, not under the boot cover or behind a scene: its decode
    /// is the longest of them all.
    private var photo: some View {
        ZStack {
            if state.cover != "boot" && !state.sceneVisible {
                PitArt.photo?
                    .aspectRatio(contentMode: .fill)
                    .frame(width: Self.screen.width - Self.railWidth, height: Self.dockTop)
                    .clipped()
                    .offset(x: Self.railWidth)
                    .transition(.opacity)
            }
        }
        .animation(.easeInOut(duration: 0.45), value: state.sceneVisible)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    // MARK: - The info corner

    /// The only control on this board: the legal board (privacy, imprint,
    /// licenses), the one thing a TV app owes its viewer that no phone in the room
    /// can show them.
    ///
    /// The full-width `.focusSection()` is what makes a far corner REACHABLE:
    /// a d-pad Up from the bottom of the board projects a narrow vertical beam
    /// that misses a small target off in a corner, and a section spanning the
    /// top edge catches the move and routes it to its only focusable child.
    private var infoBand: some View {
        HStack(spacing: 0) {
            Spacer()
            NavigationLink(value: GameState.InfoRoute.info) { InfoGlyph() }
                .buttonStyle(InfoKeyStyle())
                .focusEffectDisabled()
                .fixedSize()
                .focused($focus, equals: .info)
                // Icon-only, so it has no visible label to be found by: this is
                // what a screen reader announces and what the UI test presses.
                .accessibilityIdentifier("info-button")
                .accessibilityLabel(Copy.info)
        }
        .padding(.top, Tokens.safeMarginY)
        .padding(.trailing, Tokens.safeMarginX)
        .focusSection()
    }

    /// A focus stop that draws nothing, holding the remote at the foot of the
    /// board while the lobby is just standing there.
    ///
    /// **THE INFO KEY MUST NOT BE FOCUSED WHEN THE LOBBY APPEARS**, and on tvOS
    /// that takes a second focusable view: the focus engine always seats focus
    /// somewhere, so a board with exactly one control opens with that control lit
    /// up, a permanent ring in the corner of a screen the room is reading a join
    /// code off. Parking focus on nothing means the first press of the remote
    /// lights the key, which is the moment a viewer is actually asking for it.
    ///
    /// It sits along the bottom edge so the geometry is honest: Up from here is
    /// the key's band, and there is nothing else to reach. Select on it does
    /// nothing, deliberately: the board has no default action.
    private var focusPark: some View {
        Color.clear
            .frame(width: Self.screen.width, height: 40)
            .focusable()
            .focusEffectDisabled()
            .focused($focus, equals: .parked)
            .accessibilityHidden(true)
            .offset(y: Self.screen.height - 40)
    }
}

// MARK: - The info key

/// Drawn, not typed: a dot over a stem, the same two shapes as Android's `InfoKey`.
private struct InfoGlyph: View {
    var body: some View {
        ZStack(alignment: .top) {
            Circle().frame(width: 9.7, height: 9.7)
            Capsule().frame(width: 9, height: 17.4).offset(y: 12.6)
        }
        .frame(width: 9.7, height: 30, alignment: .top)
    }
}

/// The web's corner row with one key on it: a white pill around a
/// 66-point key, which is what the focus washes.
private struct InfoKeyStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        // One level down, because @Environment resolves only inside a View's body.
        Face(configuration: configuration)
    }

    private struct Face: View {
        let configuration: InfoKeyStyle.Configuration
        @Environment(\.isFocused) private var isFocused

        var body: some View {
            configuration.label
                .foregroundStyle(isFocused ? Tokens.pit.turnInk : Tokens.pit.ink)
                .frame(width: 66, height: 66)
                .background(RoundedRectangle(cornerRadius: 16.3, style: .circular)
                    .fill(isFocused ? Tokens.pit.sky : .white))
                .frame(width: 77.6, height: 77.5)
                .background(RoundedRectangle(cornerRadius: 21.1, style: .circular).fill(.white))
                .overlay { if isFocused { FocusRing(radius: 21.1) } }
        }
    }
}

// MARK: - Join ticket

/// The wordmark, the QR in its red corner brackets, and the join URL with the room
/// code large on its own line: the only part that changes per party and the only
/// part worth reading from a sofa.
private struct JoinTicket: View {
    /// The WHOLE link, exactly as the QR encodes it. What is printed is the
    /// readable half of it, see `lines`.
    let joinURL: String
    let roomCode: String
    let qr: CGImage?

    /// The rail's centre is 230.4, not half of the drawn width.
    private static let width: CGFloat = 460.8

    var body: some View {
        ZStack(alignment: .topLeading) {
            // The tilt and the margins are in the file (`PitArt.wordmark`).
            PitArt.wordmark?
                .scaledToFit()
                .frame(width: 270.3, height: 123.9)
                .offset(x: 98.1, y: 12.2)
                .accessibilityHidden(true)

            Brackets()
                .fill(Tokens.pit.red)
                .frame(width: 341, height: 341)
                .offset(x: 60, y: 152)

            code.frame(width: 313, height: 313).offset(x: 74, y: 166)

            if qr != nil {
                PitText(Copy.scanPrompt, size: 30.7, weight: 960, tracking: -1.23, line: 1.15)
                    .frame(width: Self.width)
                    .offset(y: 510.6)
            }
            url
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(joinURL.isEmpty ? Copy.loading : joinURL)
    }

    /// FILTERED: the bitmap is a multiple of the module count and is drawn smaller
    /// than it is, at no integer ratio. Point-sampling that drops most of the
    /// source and staircases every module edge, which scans worse, not better.
    @ViewBuilder
    private var code: some View {
        if let qr {
            Image(decorative: qr, scale: 1).resizable().interpolation(.high)
        } else {
            Tokens.pit.surface2
        }
    }

    /// `host + pathname` with the room code split off its tail. The scheme, and the
    /// `#instance` fragment that pins the relay shard, travel in the QR and are
    /// noise to someone typing.
    private var lines: (host: String, code: String) {
        let whole = URL(string: joinURL).flatMap { u in
            u.host(percentEncoded: false).map { $0 + u.path(percentEncoded: false) }
        } ?? joinURL
        guard !roomCode.isEmpty, whole.hasSuffix(roomCode) else { return (whole, "") }
        return (String(whole.dropLast(roomCode.count)), roomCode)
    }

    private var url: some View {
        let open = !joinURL.isEmpty
        return ZStack(alignment: .top) {
            if !open {
                PitText(Copy.loading, size: 23.8, weight: 820, tracking: -0.83, line: 1.1,
                        color: Tokens.pit.ink2)
                    .offset(y: 28.3)
            }
            VStack(spacing: 4.3) {
                PitText(lines.host, size: 23.8, weight: 820, tracking: -0.83, line: 1.1,
                        color: Tokens.pit.ink2)
                PitText(lines.code, size: 47.6, weight: 1000, tracking: 3.81, line: 1.1)
            }
            .opacity(open ? 1 : 0)
            .animation(open ? .easeOut(duration: 0.25) : nil, value: open)
        }
        .frame(width: 423.9, height: 82.8, alignment: .top)
        .offset(x: 18.4, y: 553.2)
    }
}

/// Four corner brackets, each an L of two bars flush to the frame's corner.
private struct Brackets: Shape {
    func path(in rect: CGRect) -> Path {
        let arm: CGFloat = 34, bar: CGFloat = 5
        var p = Path()
        for right in [false, true] {
            for bottom in [false, true] {
                let x = right ? rect.maxX : rect.minX, y = bottom ? rect.maxY : rect.minY
                p.addRect(CGRect(x: right ? x - arm : x, y: bottom ? y - bar : y, width: arm, height: bar))
                // Short of the other bar: the two must not overlap.
                p.addRect(CGRect(x: right ? x - bar : x, y: bottom ? y - arm : y + bar,
                                 width: bar, height: arm - bar))
            }
        }
        return p
    }
}

// MARK: - Cup shelf

/// The couch's long game under the ticket: one row per cup with the stars it has
/// earned, or what a locked one still needs. The rows never move or reorder.
///
/// Every number is `ttp_ui_catalogue_json`'s. The star thresholds and the unlock
/// rule live in `libttp-runtime/ttp/progression.{h,cc}`, so there is no arithmetic
/// about them here.
private struct CupShelf: View {
    let cups: [GameState.CupProgress]
    let mark: GameState.ShelfMark
    let earned: Int
    let total: Int

    /// Where a thing `inset` below the top of row `i` lands: on a whole point, as
    /// the browser paints it. The rows are 66.32 apart.
    private static func y(_ i: Int, _ inset: CGFloat = 0) -> CGFloat {
        (721.4 + CGFloat(i) * 66.32 + inset).rounded()
    }

    var body: some View {
        ZStack(alignment: .topLeading) {
            Tokens.pit.hairline.frame(width: 377.7, height: 2).offset(x: 41.6, y: 659)
            HStack(spacing: 0) {
                PitText(Copy.cups, size: 32.6, weight: 1000, tracking: -1.31, line: nil)
                Spacer(minLength: 0)
                // The web types this star, in a face whose own is a little larger
                // than `starRow`'s.
                PitStar().fill(Tokens.pit.red).frame(width: 34, height: 34)
                PitText(Copy.starCount(earned, of: total), size: 28.1, weight: 1000, line: nil)
                    .padding(.leading, 7)
            }
            .frame(width: 377.7, height: 60.6)
            .offset(x: 41.6, y: 660.8)
            .accessibilityElement(children: .combine)

            ForEach(Array(cups.enumerated()), id: \.element.id) { i, cup in
                row(i, cup, selected: mark.current == cup.id)
            }
        }
    }

    private func row(_ i: Int, _ cup: GameState.CupProgress, selected: Bool) -> some View {
        ZStack(alignment: .topLeading) {
            if selected {
                RoundedRectangle(cornerRadius: 16.5, style: .circular).fill(Tokens.pit.sky)
                    .frame(width: 407, height: 66)
                    .offset(x: 26.9, y: Self.y(i))
            }
            // Until the cup has a star its trophy is a shadow of itself.
            ZStack {
                PitArt.trophyShelf(cup.id)?.renderingMode(cup.stars == 0 ? .template : .original)
                    .scaledToFit()
            }
            .foregroundStyle(.black.opacity(0.16))
            .frame(width: 82.4, height: 63.7)
            .offset(x: 34.6, y: Self.y(i, 1.3))
            .accessibilityHidden(true)
            PitText(Self.shortName(cup.name), size: 27.5, weight: 930, tracking: -0.69, line: nil,
                    color: selected ? Tokens.pit.turnInk : cup.locked ? Tokens.pit.ink2 : Tokens.pit.ink)
                .offset(x: 132, y: Self.y(i, selected ? 2.3 : 14.2))
            // The circuit on camera, which walks the cup as the preview does.
            if selected, let track = mark.subtitle {
                PitText(track, size: 21.4, weight: 830, tracking: -0.69, line: nil, color: Tokens.pit.ink2)
                    .offset(x: 132, y: Self.y(i, 32.4))
            }
            trail(cup)
                .frame(width: 418.9, alignment: .trailing)
                .offset(y: Self.y(i, cup.locked ? 15.1 : 19.6))
        }
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder
    private func trail(_ cup: GameState.CupProgress) -> some View {
        if cup.locked {
            HStack(spacing: 7.3) {
                Group {
                    PitLock().fill(Tokens.pit.ink)
                    PitStar().fill(Tokens.pit.red)
                }
                .frame(width: 26.1, height: 26.1)
                .offset(y: 0.5)
                PitText(Copy.starCount(cup.unlockDone, of: cup.unlockNeed), size: 26.1, weight: 930,
                        tracking: -0.69, line: nil, color: Tokens.pit.ink2)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Copy.cupsLocked(done: cup.unlockDone, need: cup.unlockNeed))
        } else {
            HStack(spacing: 3.8) {
                ForEach(0..<3, id: \.self) { i in
                    PitStar().fill(i < cup.stars ? Tokens.pit.red : Tokens.pit.role("star-off"))
                        .frame(width: 27.5, height: 27.5)
                }
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Copy.stars(earned: cup.stars, of: 3))
        }
    }

    /// Every row on this shelf is a cup, so " Cup" says nothing. Presentation, not
    /// data: `GameState` keeps the catalogue's real name.
    private static func shortName(_ name: String) -> String {
        name.hasSuffix(" Cup") ? String(name.dropLast(4)) : name
    }
}

// MARK: - Pick pill

/// What the host picked, over the foot of the window: its picture, its name and the
/// circuits it runs. A surprise pick shows only how many, never which.
private struct PickPill: View {
    let slot: GameState.CupSlot

    private var endless: Bool { slot.racesKey == "endless" }

    var body: some View {
        HStack(spacing: 14.4) {
            ZStack { picture?.scaledToFit() }.frame(width: 61.4, height: 57.6)
            PitText(name, size: 38.4, weight: 1000, tracking: -1.54).offset(x: 0.5)
            if surprise && !endless {
                PitText(Copy.races(slot.racesKey, count: slot.raceCount), size: 27.8, weight: 820,
                        line: nil, color: Tokens.pit.ink2)
            }
            HStack(spacing: 4.8) {
                ForEach(slot.maps) { map in
                    if let trackId = map.trackId {
                        SchematicMap(trackId: trackId).frame(width: 54.2, height: 54.2)
                    } else {
                        chip(map)
                    }
                }
            }
        }
        .fixedSize()
        .padding(.leading, 14.4)
        .padding(.trailing, 21.1)
        .frame(height: 78.7)
        .background(RoundedRectangle(cornerRadius: 26.9, style: .circular).fill(.white)
            // CSS blurs by 17.3, which is twice a Core Animation radius.
            .shadow(color: Tokens.pit.role("pill-shadow"), radius: 8.65, y: 4.8))
        .accessibilityElement(children: .combine)
    }

    /// The model answers a key plus data, never composed copy; random and the tour
    /// have no name to resolve.
    private var surprise: Bool { slot.nameKey == "random" || slot.nameKey == "tour" }

    private var name: String {
        switch slot.nameKey {
        case "random": return endless ? Copy.endlessRun : Copy.random
        case "tour": return Copy.worldTour
        default: return slot.name ?? Copy.unknownValue
        }
    }

    private var picture: Image? {
        switch slot.nameKey {
        case "random": return PitArt.mode(endless ? "endless" : "random")
        case "tour": return PitArt.mode("world-tour")
        case "track": return slot.maps.first?.trackId.flatMap(PitArt.trackPill)
        default: return slot.cupId.flatMap(PitArt.cup)
        }
    }

    /// A race whose circuit is not known yet, or a tour's rung still locked.
    private func chip(_ map: GameState.CupSlot.Map) -> some View {
        ZStack {
            Circle().fill(Tokens.pit.surface2)
            if map.locked {
                PitLock().fill(Tokens.pit.ink).frame(width: 25.3, height: 25.3)
            } else if endless {
                // Where Nunito's line box puts the web's, below the chip's middle.
                PitInfinity().fill(Tokens.pit.ink).frame(width: 25.3, height: 25.3).offset(y: 2)
            } else {
                PitText(Copy.unknownValue, size: 25.3, weight: 950, line: nil).offset(y: 1)
            }
        }
        .frame(width: 32.9, height: 32.9)
        .accessibilityHidden(true)   // the count says it in words
    }
}

// MARK: - Seat dock

/// The four seats along the foot of the board.
///
/// **ALREADY PADDED.** `ttp_ui_seat_grid_json` fills the row out to `maxPlayers`
/// with open placeholders, and the padding is the MODEL's job precisely so that
/// three shells cannot pad differently. Nothing here counts seats.
private struct SeatDock: View {
    let seats: [GameState.Seat]

    private static let top = LobbyView.dockTop

    var body: some View {
        ZStack(alignment: .topLeading) {
            Tokens.pit.role("dock")
                .frame(width: LobbyView.screen.width - LobbyView.railWidth,
                       height: LobbyView.screen.height - Self.top)
                .offset(x: LobbyView.railWidth, y: Self.top)
            ForEach(seats) { seat in
                let left = 460.8 + CGFloat(seat.index) * 360
                if seat.index > 0 {
                    Tokens.pit.role("dock-rule").frame(width: 3, height: 151)
                        .offset(x: left.rounded(), y: 875)
                }
                Group {
                    if seat.open { OpenSeat() } else { TakenSeat(seat: seat) }
                }
                .frame(width: 360, height: LobbyView.screen.height - Self.top, alignment: .top)
                .offset(x: left, y: Self.top)
            }
        }
    }
}

// Offsets inside a seat are from the dock's top, at 821.

private struct OpenSeat: View {
    var body: some View {
        ZStack(alignment: .top) {
            PitDashedRing(radius: 49.55).fill(Tokens.pit.role("open-ring"))
                .frame(width: 99.1, height: 99.1)
                .offset(y: 24.3)
            PitPlus().fill(Tokens.pit.role("open-plus"))
                .frame(width: 30, height: 30)
                .offset(y: 61.5)
            PitText(Copy.openSeat, size: 40.3, weight: 1000, tracking: -1.61, line: 1.16,
                    color: Tokens.pit.ink2)
                .offset(y: 151.8)
        }
    }
}

/// A dropped seat is drawn like any other, as on the web: it is still theirs.
private struct TakenSeat: View {
    let seat: GameState.Seat

    var body: some View {
        ZStack(alignment: .top) {
            CarThumbnail(modelIndex: seat.modelIndex)
                .frame(width: 238.1, height: 143)
                .offset(y: 1.8)
            PitText(seat.name, size: 40.3, weight: 1000, tracking: -1.61, line: 1.22,
                    color: Tokens.pit.role("badge-ink"))
                .padding(.vertical, 2.8)
                .padding(.horizontal, 18.5)
                .background(RoundedRectangle(cornerRadius: 12.9, style: .circular)
                    .fill(Tokens.pit.tint("driverFill", seat.colorIndex)))
                .skewX(-7)
                .frame(maxWidth: 338.4)
                .offset(y: 151)
            status.offset(y: 211.9)
        }
        .accessibilityElement(children: .combine)
    }

    /// The host never readies, so the two never compete.
    private var status: some View {
        HStack(spacing: 8.35) {
            if seat.host {
                line(Copy.host, Tokens.pit.ink2, mark("crown", 27.9))
            } else if seat.ready {
                line(Copy.ready, Tokens.pit.role("ready-ink"),
                     mark("check", 22.3)
                         .foregroundStyle(.white)
                         .frame(width: 27.9, height: 27.9)
                         .background(Circle().fill(Tokens.pit.role("ready-disc"))))
            } else {
                line(Copy.choosingCar, Tokens.pit.blue, mark("clock", 28.7))
            }
        }
    }

    @ViewBuilder
    private func line(_ text: String, _ color: Color, _ mark: some View) -> some View {
        mark.foregroundStyle(color).frame(height: 31.3)
        PitText(text, size: 26.1, weight: 930, tracking: -0.52, line: 1.2, color: color)
    }

    private func mark(_ glyph: String, _ size: CGFloat) -> some View {
        ZStack { PitArt.glyph(glyph)?.scaledToFit() }.frame(width: size, height: size)
    }
}

#if DEBUG
/// Dev-only build tag: the commit this binary was built from, read from
/// `assets/version.txt` (written by scripts/build.sh on every build). It exists
/// because a stale install is indistinguishable from a fresh one by looking —
/// the TV itself should answer "which commit is this?". Release compiles it out.
private struct BuildTag: View {
    private static let text: String? = {
        guard let url = Bundle.main.url(forResource: "version", withExtension: "txt",
                                        subdirectory: "assets"),
              let raw = try? String(contentsOf: url, encoding: .utf8) else { return nil }
        let tag = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        return tag.isEmpty ? nil : tag
    }()

    var body: some View {
        if let tag = Self.text {
            Text(tag)
                .font(.system(size: 20, weight: .medium, design: .monospaced))
                .foregroundStyle(Tokens.pit.ink)
                .padding(.horizontal, 10)
                .padding(.vertical, 4)
                .background(.white.opacity(0.85), in: Capsule())
                .allowsHitTesting(false)
                .accessibilityHidden(true)
        }
    }
}
#endif
