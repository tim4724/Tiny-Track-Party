import SwiftUI

/// The per-cell race chrome: driver plate, item slot, lap and place, the FINISHED
/// card and the rejoin card. The sizes are `display.css`'s at 1920 wide (`.cell-label`,
/// `.cell-rank`, `.cell-finish`, `.cell-reconnect`), the same at every split.
///
/// **EVERYTHING IS PLACED FROM `GameState.CellHUD`'s two rects, and nothing
/// else** — `rect` for what is centred on the picture, `safeRect` for what hangs
/// off an edge a television may be cropping (see `CellChrome`).
/// The first is `ttp_display_cell_rects`' answer divided back to points by
/// `DisplayHost` — the LETTERBOXED cell (`cellRectTopLeft`, capped at
/// `CELL_MAX_ASPECT` and centred as one piece), which is where the camera
/// actually rendered. A grid computed here, or the view's own bounds divided by
/// the cell count, is a second opinion and it will disagree: the renderer's own
/// steer bar drew off the RAW `ttp_grid_cell` tiling until 2026-07-29 and every
/// bar sat a fifth of a cell off, under a car that was not there. It is not an
/// ultrawide-only bug either — the 2-PLAYER layout is stacked, so its cells are
/// 3.56:1 and past the cap in ordinary play.
///
/// **WHAT THIS FILE MAY NOT DRAW.** The steer bar and the cell dividers are the
/// RENDERER's (`materials/voverlay.mat`, `TtpCellHudInput`), from these same
/// rects. Drawing them here would double them, and the second copy would drift.
/// The line is exact and worth keeping in mind before adding anything:
/// **cell-anchored AND textless goes to the renderer; anything carrying type or
/// card chrome stays here.** That is why the bar and the dividers are there
/// and the place ordinal, the plate, the item slot, the FINISHED card and the
/// rejoin QR are here.
///
/// Chrome over the live race view floats BARE — no `PaperStage`, no panel. Paper
/// backgrounds are for full-screen boards only (`theme.css`, and `Sticker.swift`
/// says it from the other side).
///
/// Nothing in here is focusable. A TV's focus engine drives the whole UI, and a
/// HUD element that could take focus would steal it from the pause overlay and
/// the results button, which are the only things on this screen a remote is
/// meant to reach.
struct RaceHUDView: View {

    /// One per split-screen cell, in the order `ttp_display_cells` named them.
    /// Rebuilt by the coordinator's ~6 Hz poll, not per frame: nothing here
    /// changes at 60 Hz since the steer bar moved into the renderer.
    let cells: [GameState.CellHUD]

    /// The BOOST icon's chevron accent for the biome this scene resolved to
    /// (`ttp_theme_boost_icon`, 0xRRGGBB — `ItemIcon` substitutes it into the
    /// shared SVG). Threaded down rather than read from a token: `Tokens` has
    /// no biome in it, and the accent is picked for contrast with THIS track's
    /// deck.
    let boostAccent: UInt32

    /// `GameState.itemPickupTick` — bumped by the coordinator's `item-pickup`
    /// effect, keyed by identity. Threaded as the PUBLISHED map rather than
    /// baked into `CellHUD`, because `cells` is rebuilt by the ~6 Hz poll and a
    /// baked tick would land up to a poll interval after the pickup it triggers.
    let itemPickupTick: [EngineIdentity: Int]
    /// `GameState.itemReadyTick`, threaded the same way for the same reason.
    let itemReadyTick: [EngineIdentity: Int]

    init(state: GameState, game: GameCoordinator) {
        cells = state.cells
        boostAccent = state.boostAccent
        itemPickupTick = state.itemPickupTick
        itemReadyTick = state.itemReadyTick
    }

    var body: some View {
        ZStack(alignment: .topLeading) {
            ForEach(cells) {
                CellChrome(cell: $0, solo: cells.count == 1, boostAccent: boostAccent,
                           itemTick: itemPickupTick[$0.car] ?? 0,
                           readyTick: itemReadyTick[$0.car] ?? 0)
            }
        }
        // The rects describe the SURFACE, whose origin is the screen's, so this
        // layer has to span the same box. A safe-area inset here would shift
        // every chip by the TV's overscan margin away from the picture it
        // labels — the same failure as placing off the wrong grid, arriving by a
        // different road.
        .ignoresSafeArea()
        .allowsHitTesting(false)
    }
}

// MARK: - One cell

private struct CellChrome: View {
    let cell: GameState.CellHUD
    /// The only view on the screen, whose rejoin card has no chips to stay clear of.
    let solo: Bool
    let boostAccent: UInt32
    /// This car's pickup counter, already resolved from the map by the caller.
    let itemTick: Int
    /// …and its reveal-gate counter, likewise.
    let readyTick: Int

    /// TWO BOXES, on the cell's two rects, because the chrome divides cleanly
    /// into two kinds and they want different ones.
    ///
    /// The chips hang off a CORNER, and a corner is exactly what a television
    /// that overscans crops, so they measure from `safeRect`. The cards are
    /// CENTRED, and what they are centred on is the picture: pulling them into the
    /// safe rect would shift them off the middle of the very thing they are
    /// covering, in any cell with one outer edge.
    ///
    /// Only the FINISHED card OWNS its cell: the race is over for them, so the live
    /// chrome has nothing left to say. The rejoin card does not: their car is still
    /// in the race and the HUD keeps reporting it around the card. FINISHED wins if
    /// a car is both, which the coordinator has already resolved.
    var body: some View {
        ZStack {
            ZStack(alignment: .topLeading) {
                DriverPlate(name: cell.name, colorIndex: cell.colorIndex)
                    .offset(x: 11.9, y: 11.9)
                if !cell.finished {
                    ItemSlot(item: cell.item, boostAccent: boostAccent,
                             carIndex: cell.carIndex, tick: itemTick, readyTick: readyTick)
                        .offset(x: 11.9, y: 85.4)
                    // A cell whose car has no live HUD row this tick reports 0:
                    // `DisplayHost.hud()` skips a slot no live car claims, which
                    // stops a Grand Prix swapping tracks under the HUD from
                    // painting "0th, lap 0".
                    if cell.totalLaps > 0 {
                        Standing(place: cell.place, lap: cell.lap, totalLaps: cell.totalLaps)
                            .frame(width: cell.safeRect.width - 12, alignment: .trailing)
                            .offset(y: 11)
                    }
                }
            }
            .frame(width: cell.safeRect.width, height: cell.safeRect.height, alignment: .topLeading)
            // `.position` centres its subject on the point, so the box lands
            // exactly on the rect it was given.
            .position(x: cell.safeRect.midX, y: cell.safeRect.midY)

            if cell.finished {
                FinishedCard(cell: cell)
                    .position(x: cell.rect.midX, y: cell.rect.midY)
            } else if cell.reconnecting {
                RejoinCard(url: cell.reconnectURL, cell: cell.rect.size)
                    // Lower in a split, clear of the chips along the cell's top.
                    .position(x: cell.rect.midX,
                              y: cell.rect.midY + (solo ? 0 : 0.07 * cell.rect.height))
            }
        }
    }
}

// MARK: - The corner chips

/// The player's name on a tint of their livery: whose picture this is, in the same
/// badge that floats over their car in everyone else's.
private struct DriverPlate: View {
    let name: String
    let colorIndex: Int

    var body: some View {
        PitText(name.isEmpty ? Copy.racer : name, size: 33.33, weight: 1000,
                color: Tokens.pit.role("badge-ink"))
            .padding(.vertical, 14)
            .padding(.horizontal, 23.33)
            .background(RoundedRectangle(cornerRadius: 14.67, style: .circular)
                .fill(Tokens.pit.tint("driverFill", colorIndex)))
            .skewX(-7)
            // Outside the plate, which hugs its name and only gives way at this width.
            .frame(maxWidth: 384, alignment: .leading)
    }
}

/// Lap and place in one chip. It hangs by its right edge, so a wider ordinal moves
/// only the left one.
private struct Standing: View {
    let place: Int
    let lap: Int
    let totalLaps: Int

    var body: some View {
        HStack(spacing: 0) {
            PitText(Copy.lap(lap, of: totalLaps), size: 29.76, weight: 1000)
                .padding(.horizontal, 21.43)
                .offset(x: 0.2)
            PitText(Copy.ordinal(place), size: 50, weight: 1000, tracking: -2.5)
                .padding(.vertical, 6.5)
                .offset(y: -1)   // the browser's rounding of the baseline
                .padding(.horizontal, 17.5)
                .background(RoundedRectangle(cornerRadius: 11, style: .circular).fill(.white))
        }
        .fixedSize()
        .background(RoundedRectangle(cornerRadius: 11, style: .circular)
            .fill(Tokens.pit.role("lap-well")))
        // A CSS outline: outside the box, and its corner that much rounder.
        .background(RoundedRectangle(cornerRadius: 13, style: .circular)
            .fill(Tokens.pit.hairline)
            .padding(-2))
        .skewX(-8)
    }
}

// MARK: - The item slot

/// The held-item slot: a FIXED reserved square (so nothing reflows when it is
/// empty) that SLOT-MACHINES on every pickup.
///
/// **A fresh pickup re-spins even on the same item id.** A box swap can re-roll
/// what you already had, and a slot that only animated on CHANGE would say
/// nothing at all on that pickup — so the trigger is the pickup, not the value.
/// `GameState.itemPickupTick` is the counter the coordinator bumps for exactly
/// this (`item-pickup`, `GameCoordinator.itemPickup`), found through
/// `CellHUD.car` — never the name, which two players may share.
private struct ItemSlot: View {
    /// `ttp_item_id`'s key for the held item, or nil for an empty slot.
    let item: String?
    /// The boost chevrons' accent, from `ttp_theme_boost_icon`. The other
    /// three icons ignore it.
    let boostAccent: UInt32
    /// This cell's car MODEL index — the monster chip's `--icon-car` body
    /// tone. The other three icons ignore it.
    let carIndex: Int
    /// This car's `itemPickupTick` entry, bumped once per fresh pickup.
    let tick: Int
    /// This car's `itemReadyTick` entry: the sim's reveal gate opened, so a
    /// spin still going lands now rather than on its own late timer.
    let readyTick: Int

    private static let side: CGFloat = 131.5
    private static let corner: CGFloat = 21.7

    /// Which key the roulette is showing right now, or nil when it is resting on
    /// `item`.
    @State private var rolling: String?
    /// Bumped when a spin LANDS, which is what fires the pop track.
    @State private var landed = 0

    private var shown: String? { rolling ?? item }

    /// `cellItemRoll` without its `filter: brightness()`, which would be another
    /// offscreen pass a frame over the live race.
    private struct Pose: Equatable {
        var scale: CGFloat = 1
        var tilt: Double = 0
    }

    var body: some View {
        let spinning = rolling != nil
        Group { if let key = shown { filled(key) } else { empty } }
        .frame(width: Self.side, height: Self.side)
        // `cellItemRoll`: 0.1s linear INFINITE, between scale(1.12) rotate(-4) and
        // scale(0.97) rotate(4).
        //
        // The pose is IGNORED once the roll stops. `repeating: false` does not
        // return the track to `initialValue`: it halts on whatever frame it was
        // drawing, so a slot that had rolled rested up to 12% oversized and 4°
        // tilted, eating the gap under the plate.
        .keyframeAnimator(initialValue: Pose(), repeating: spinning) { view, p in
            let p = spinning ? p : Pose()
            view.scaleEffect(p.scale).rotationEffect(.degrees(p.tilt))
        } keyframes: { _ in
            KeyframeTrack(\.scale) {
                MoveKeyframe(1.12)
                LinearKeyframe(0.97, duration: 0.05)
                LinearKeyframe(1.12, duration: 0.05)
            }
            KeyframeTrack(\.tilt) {
                MoveKeyframe(-4)
                LinearKeyframe(4, duration: 0.05)
                LinearKeyframe(-4, duration: 0.05)
            }
        }
        // `cellItemPop`: 0.5s, scale 1.8 -> 1.
        //
        // STARTING AT 1.8 is the part that needs a track. SwiftUI animates
        // FROM the current value, so "jump big, then settle" was two writes a
        // frame apart — which rendered a 20 ms hold at full size that the web
        // does not have. `MoveKeyframe` sets it with no frame of its own.
        //
        // The two never overlap: the web removes `.rolling` as it adds `.pop`,
        // and here `rolling` is nil by the time this fires, so the track above
        // is already back at rest.
        .keyframeAnimator(initialValue: CGFloat(1), trigger: landed) { view, scale in
            view.scaleEffect(scale)
        } keyframes: { _ in
            MoveKeyframe(1.8)
            SpringKeyframe(1, duration: 0.5, spring: .init(duration: 0.35, bounce: 0.35))
        }
        .task(id: Trigger(item: item, tick: tick)) { await spin() }
        .onChange(of: readyTick) { if rolling != nil { land() } }
    }

    /// Reserved, not a card: the race shows through it.
    private var empty: some View {
        RoundedRectangle(cornerRadius: Self.corner, style: .circular)
            .fill(Tokens.pit.role("slot-empty"))
            .overlay(PitDashedRing(radius: Self.corner).fill(.white))
            .overlay {
                PitArt.glyph("cube")?.scaledToFit()
                    .foregroundStyle(Tokens.pit.ink2)
                    .frame(width: 52.7, height: 52.7)
            }
            .skewX(-5)
    }

    /// The tile leans and the icon on it does not. One size for all four icons.
    private func filled(_ key: String) -> some View {
        let shape = RoundedRectangle(cornerRadius: Self.corner, style: .circular)
        return shape.fill(.white)
            .overlay(shape.strokeBorder(Tokens.pit.role("slot-edge"), lineWidth: 3))
            .skewX(-5)
            .overlay {
                ItemIcon(key: key, accent: boostAccent, carIndex: carIndex)
                    .frame(width: 111.7, height: 111.7)
            }
    }

    private struct Trigger: Equatable {
        let item: String?
        let tick: Int
    }

    /// The web's `_rouletteChip`, beat for beat: flick through the item keys,
    /// decelerating, then land on the real item with a pop. Self-driven because
    /// it animates far faster than the ~6 Hz HUD poll that feeds this view.
    @MainActor
    private func spin() async {
        // Nothing to spin to: the slot was used, so it just goes back to empty.
        guard item != nil, !ItemVocabulary.keys.isEmpty else {
            rolling = nil
            return
        }
        // 8 flicks then land, at 35 + 16n ms each: 51, 67 … 163. The
        // deceleration is what makes it read as a slot machine coming to rest
        // rather than as a flicker. `_rouletteChip`'s own schedule.
        for n in 1...8 {
            rolling = ItemVocabulary.keys[(n - 1) % ItemVocabulary.keys.count]
            try? await Task.sleep(nanoseconds: UInt64(35 + n * 16) * 1_000_000)
            // A cancelled spin (the item changed mid-roll) just stops: both
            // tracks return to their resting pose on their own, which is the
            // whole reason there is no state to put back any more.
            if Task.isCancelled { return }
            // `readyTick` already landed it.
            if rolling == nil { return }
        }
        land()
    }

    private func land() {
        rolling = nil
        landed += 1
    }
}

/// The item vocabulary, DERIVED from the ABI rather than mirrored.
///
/// `ttp_item_id(code)` names the id a box roll can yield for `TTP_ITEM_BOOST`
/// (1) through `TTP_ITEM_MONSTER` (4) and answers NULL past the end, so walking
/// it is the same move the audio device makes for its cue table. The browser
/// keeps its own `ITEM_IDS` mirror in `engine/contract.js` and pays for it with
/// a test that exists only to hold the two lists together; a shell that walks
/// the export cannot drift in the first place.
///
/// Not private: `ItemIcon.prewarm` walks the same list, and a second spelling of
/// "which items exist" is exactly what deriving it was for.
@MainActor
enum ItemVocabulary {
    static let keys: [String] = {
        var out: [String] = []
        var code: Int32 = 1
        // The bound is a guard against a corrupt artifact answering non-NULL
        // forever, not a claim about how many items there are.
        while code < 64, let id = TTP.str(ttp_item_id(code)) {
            out.append(id)
            code += 1
        }
        return out
    }()
}

// MARK: - The FINISHED card

/// Centred in the player's own cell the instant they cross the line, while the
/// rest of the field is still racing. Both of its values are fixed at that
/// moment, so this card is written once and then left alone.
///
/// The steer bar under it goes at the same time, one layer down: same predicate,
/// pushed to the renderer as `ttp_display_cell_cards`' bitmask by the
/// coordinator BEFORE the frame draws.
private struct FinishedCard: View {
    let cell: GameState.CellHUD

    var body: some View {
        VStack(spacing: 11.2) {
            PitText(Copy.finished, size: 20, weight: 700, tracking: 3.2, line: nil,
                    color: Tokens.pit.tint("finishedInk", cell.colorIndex))
                .offset(y: -0.5)
                .padding(.vertical, 3.2)
                .padding(.horizontal, 14.4)
                .background(Capsule().fill(Tokens.pit.tint("finishedFace", cell.colorIndex)))
            PitText(Copy.ordinal(cell.place), size: 54.4, weight: 1000).skewX(-8)
            // A car can be FINISHED with no recorded time: a forfeit resolved at the
            // flag prints nothing rather than "0.0s".
            if let time = cell.finishTime {
                PitText(Copy.seconds(time), size: 22.4, weight: 800, line: nil, color: Tokens.pit.ink2)
                    .offset(y: -0.5)
            }
        }
        .fixedSize()
        .padding(.vertical, 27.2)
        .padding(.horizontal, 41.6)
        .background(RoundedRectangle(cornerRadius: 24, style: .circular).fill(.white))
    }
}

// MARK: - The rejoin card

/// A dropped player's rejoin QR over their own cell while their car keeps its place
/// on track.
///
/// The URL is composed in C++ (`ttp_net_reconnect_card_json` over
/// `ttp_net_claim_url`) and carries `?claim=<peerIndex>`, which is what lets a
/// DIFFERENT device take the seat over. Only the bitmap is this platform's, and
/// that is decision D3, not a gap.
///
/// No name on it: the plate stays up in the corner and already says whose cell
/// this is.
private struct RejoinCard: View {
    let url: String?
    /// The cell's picture.
    let cell: CGSize

    /// `.cell-reconnect`'s `--qr`, which everything on the card is a share of.
    /// 1080 is the screen's height.
    private var qr: CGFloat { min(0.46 * cell.height, 0.39 * cell.width, 0.38 * 1080) }

    /// Kept WITH its URL: cells are keyed by index, so a card can change seats, and
    /// the last seat's code must not show while the new one renders.
    @State private var code: (url: String, image: CGImage)?

    var body: some View {
        VStack(spacing: 0.09 * qr) {
            ZStack {
                // FILTERED, for the reason at the lobby ticket's own QR.
                if let code, code.url == url {
                    Image(decorative: code.image, scale: 1).resizable().interpolation(.high)
                }
            }
            .frame(width: qr, height: qr)
            PitText(Copy.scanToRejoin, size: 0.145 * qr, weight: 1000, tracking: -0.04 * 0.145 * qr,
                    line: 1.1)
                .fixedSize()
        }
        .frame(width: qr)
        .padding(0.1 * qr)
        .background(RoundedRectangle(cornerRadius: 0.105 * qr, style: .circular).fill(.white))
        // Rendered OFF the main thread: `createCGImage` waits on a GPU readback,
        // and the main thread is the display link's, mid-race for everyone else.
        .task(id: url) {
            guard let url else { code = nil; return }
            let image = await Task.detached(priority: .userInitiated) { QRCode.image(for: url) }.value
            // A superseded render must not overwrite a newer URL's code.
            if !Task.isCancelled { code = image.map { (url, $0) } }
        }
    }
}
