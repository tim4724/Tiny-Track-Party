import SwiftUI

/// The two pieces of race chrome that are not per-cell state: the countdown and the
/// pause overlay. Both render from `GameState` and decide nothing.

// MARK: - The countdown

/// A white card along the top of every player's view: the beat as one big numeral,
/// a lamp for each second of the count lighting up red behind it, and in a cup the
/// race's place in it. GO turns the card mint and it fades as the cars leave.
///
/// ONE CARD PER CELL, at the TOP, in every player count, as the web's
/// `placeViews`: a count in the middle of the picture always lands on a car,
/// since each player's car sits low in the middle of their own view.
///
/// The string is already resolved: `ttp_race_countdown_tick_json` answers a beat
/// number, `Copy.countdown` turns it into text, and the race-flow performer puts
/// the result in `GameState.countdown` (nil is "the countdown is gone"). Nothing
/// here counts, and nothing here decides when GO happens — the beat's SOUND is
/// the wasm's too, tapped where the tick fires.
struct CountdownView: View {

    /// `GameState.countdown`.
    let text: String?
    /// How many lamps: the launch's own count, `COUNTDOWN_SECONDS` off the
    /// manifest.
    let steps: Int

    /// `GameState.countdownCupRace`: the cup line at the card's foot, nil outside a
    /// cup.
    let cupRace: GameState.CupRaceLine?

    /// Every cell's PICTURE rect and SAFE rect (`GameState.CellHUD`): a card
    /// centred on the picture, hung from the safe edge. Empty is the whole
    /// screen.
    let cells: [(rect: CGRect, safe: CGRect)]

    init(state: GameState, game: GameCoordinator) {
        text = state.countdown
        steps = game.proto.countdownSeconds
        cupRace = state.countdownCupRace
        cells = state.cells.map { ($0.rect, $0.safeRect) }
    }

    /// Drives the GO fade. A one-shot per countdown, reset by `.task(id:)`.
    @State private var goFaded = false

    private var isGo: Bool { text == Copy.go }

    /// The current beat's lamp and every earlier one; all of them on GO.
    private var lit: Int { isGo ? steps : steps + 1 - (Int(text ?? "") ?? 0) }

    var body: some View {
        if let text {
            GeometryReader { geo in
                let whole = CGRect(origin: .zero, size: geo.size)
                let boxes = cells.isEmpty ? [(rect: whole, safe: whole)] : cells
                ForEach(boxes.indices, id: \.self) { i in
                    let b = boxes[i]
                    // `.cd-view`'s `--unit`, which every size on the card is in.
                    let u = min(b.rect.height / 18, 38.4)
                    card(text, u)
                        // A PLAIN FADE over the second after the start, no grow. The
                        // gallery's GO card stands still, as the web's does.
                        .opacity(isGo && goFaded && Scenarios.requested != "countdown-go" ? 0 : 1)
                        .animation(isGo ? .easeOut(duration: 1) : nil, value: goFaded)
                        .position(x: b.rect.midX, y: b.safe.minY + 2.2 * u + height(u) / 2)
                }
            }
            // The rects describe the SURFACE, whose origin is the screen's
            // (RaceHUDView places its chips on the same ones).
            .ignoresSafeArea()
            .task(id: text) {
                goFaded = false
                if isGo { goFaded = true }
            }
            .allowsHitTesting(false)
        }
    }

    /// The cup line's strip is fused to the card's foot.
    private func height(_ u: CGFloat) -> CGFloat { (cupRace == nil ? 5.48 : 6.164) * u }

    /// FLATTENED BEFORE ANYTHING ANIMATES: the opacity of a live composited tree over
    /// the 4K Metal surface re-rasterizes it per frame, which cost the A10X
    /// 60 -> 7 fps for exactly the second a GO fade ran. The numeral is its own
    /// texture on the beats, where it moves and the card does not.
    private func card(_ text: String, _ u: CGFloat) -> some View {
        ZStack(alignment: .top) {
            ZStack(alignment: .top) {
                let foot = (cupRace == nil ? 0.72 : 0.6205) * u
                UnevenRoundedRectangle(topLeadingRadius: 0.72 * u, bottomLeadingRadius: foot,
                                       bottomTrailingRadius: foot, topTrailingRadius: 0.72 * u,
                                       style: .circular)
                    .fill(isGo ? Tokens.pit.mint : .white)
                HStack(spacing: 0.3 * u) {
                    ForEach(0..<steps, id: \.self) { i in
                        Circle()
                            .fill(isGo ? Tokens.pit.mintInk
                                  : i < lit ? Tokens.pit.red : Tokens.pit.role("lamp-off"))
                            .frame(width: 0.8 * u, height: 0.8 * u)
                    }
                }
                .offset(y: 3.64 * u)
                if let cupRace {
                    PitText(cupRace.text.uppercased(), size: 0.73 * u, weight: 1000,
                            tracking: 0.045 * 0.73 * u)
                        .fixedSize()
                        .offset(y: (5.0325 * u).rounded(.up))
                }
                if isGo {
                    numeral(text, 2.6 * u, color: Tokens.pit.mintInk).offset(y: 0.52 * u)
                }
            }
            .frame(width: 6.4 * u, height: height(u))
            .drawingGroup()

            if !isGo {
                numeral(text, 3.12 * u, color: Tokens.pit.ink)
                    .frame(width: 6.4 * u)
                    .drawingGroup()
                    .modifier(Slap())
                    .id(text)
                    .offset(y: 0.08 * 3.12 * u)
            }
        }
    }

    private func numeral(_ text: String, _ size: CGFloat, color: Color) -> some View {
        PitText(text, size: size, weight: 1000, color: color).fixedSize().skewX(-8)
    }
}

/// `sticker-slap` (`theme.css`), as a view arrives: 0.24 s in two ease-outs. With
/// Reduce Motion it simply stands there, as on the web. Put it on something flattened.
private struct Slap: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var pose = 0

    func body(content: Content) -> some View {
        let pose = reduceMotion ? 2 : pose
        content
            .scaleEffect([1.15, 0.96, 1][pose])
            .rotationEffect(.degrees([2, -0.6, 0][pose]))
            .opacity(pose == 0 ? 0 : 1)
            .onAppear {
                withAnimation(.easeOut(duration: 0.144), completionCriteria: .logicallyComplete) {
                    self.pose = 1
                } completion: {
                    withAnimation(.easeOut(duration: 0.096)) { self.pose = 2 }
                }
            }
    }
}

// MARK: - The pause overlay

/// The band over the frozen race: where the race is, and the two choices. A series is
/// not thrown away by one press: "End cup" puts a question on the same band, in place
/// of the card.
///
/// **The freeze itself is not here.** `ttp_ui_freeze_transition` is the ONE
/// writer of `ttp_pause`/`ttp_resume`, the display hold and the music pause, and
/// the coordinator performs its answer (`syncSessionFrozen`). This view is the
/// buttons and the band.
struct PauseOverlay: View {

    /// Resume. The caller owns the gate (`ttp_ui_can_resume`) and the three
    /// writes that follow it.
    let onContinue: () -> Void
    /// Quit to the lobby. A mid-race quit, and it cancels a cup too — which is
    /// `ttp_race_return_json`'s answer to make, not this view's.
    let onNewGame: () -> Void
    /// The same, once the question has been answered.
    let onEndCup: () -> Void

    /// "Beach Cup · Tidepool".
    let track: String
    let inSeries: Bool
    /// The display's link is down, and its overlay is over this one.
    let linkDown: Bool

    init(state: GameState, game: GameCoordinator) {
        track = state.raceTrack.map { Copy.pauseTrack(cupName: $0.cupName, trackName: $0.name) } ?? ""
        inSeries = game.inSeries
        linkDown = state.link != nil
        onContinue = { game.resumeRace() }
        onNewGame = { if state.paused { game.returnToLobby() } }
        onEndCup = { if state.paused, game.inSeries { game.returnToLobby() } }
    }

    /// The question is up. It goes with the overlay, so a phone that resumes or ends
    /// the race takes it down too.
    @State private var asking = false

    private enum Control: Hashable { case resume, quit, cancel, end }
    @FocusState private var focus: Control?

    /// The button a surface opens on, always the harmless one.
    private var first: Control { asking ? .cancel : .resume }

    var body: some View {
        PitBand {
            if asking {
                question
            } else {
                card
            }
        }
        // Continue is the default: the overlay exists because someone wants to
        // carry on, and on a TV the first click has to land on the harmless
        // option. `defaultFocus` rather than an `onAppear` write, because it
        // runs when the focus system ESTABLISHES focus here and again after
        // every reset, so it cannot lose the race the manual version can.
        .defaultFocus($focus, first)
        // …but only once the focus system looks again. The race's focus park
        // leaves as this fades in, and nothing above re-renders while a race is
        // frozen, so without a request focus stays NOWHERE and the next Menu
        // goes to tvOS (`RaceRemoteTests`). Past the fade, a pause with no focus
        // asks for Continue itself.
        .task {
            try? await Task.sleep(for: .milliseconds(300))
            if focus == nil { focus = first }
        }
        .onChange(of: asking) { focus = first }
        .onChange(of: linkDown) { if linkDown { asking = false } }
    }

    @ViewBuilder
    private var card: some View {
        heading(Copy.paused, size: 86)
        PitText(track, size: 36.1, weight: 830, line: nil, color: Tokens.pit.ink2)
            .offset(y: -0.4)
            .padding(.bottom, 26.8)
        HStack(spacing: 16) {
            PitButton(Copy.continueLabel, .action, size: 33.4, width: 300.7, height: 97.5,
                      action: onContinue)
                .focused($focus, equals: .resume)
            PitButton(inSeries ? Copy.endCup : Copy.newGameLabel, inSeries ? .danger : .choice,
                      size: 33.4, width: 300.7, height: 97.5) {
                if inSeries { asking = true } else { onNewGame() }
            }
            .focused($focus, equals: .quit)
        }
    }

    @ViewBuilder
    private var question: some View {
        heading(Copy.endCupTitle, size: 73.9)
        Text(Copy.endCupText)
            .font(Fonts.pit(36.1, 830))
            .foregroundStyle(Tokens.pit.ink2)
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
            .frame(width: 560, height: 93.8)   // narrow enough to break where the web balances it
            .padding(.bottom, 27.4)
        HStack(spacing: 16) {
            PitButton(Copy.cancel, .choice, size: 33.4, width: 300.7, height: 97.5) { asking = false }
                .focused($focus, equals: .cancel)
            PitButton(Copy.endCup, .danger, size: 33.4, width: 300.7, height: 97.5, action: onEndCup)
                .focused($focus, equals: .end)
        }
        // Menu answers the question, where on the card it resumes (`RootView.backAction`).
        .onExitCommand { asking = false }
    }

    /// The pause tile over the title, sized by it. One heading, so the two lean about one
    /// centre.
    private func heading(_ title: String, size: CGFloat) -> some View {
        let k = size / 86
        return VStack(spacing: 27.5 * k) {
            PitPauseBars().fill(Tokens.pit.role("pause-glyph"))
                .frame(width: 41.5 * k, height: 60 * k)
                .offset(x: 1.8 * k, y: -1.5 * k)   // where the web's typed glyph sits
                .frame(width: 139.3 * k, height: 139.3 * k)
                .background(RoundedRectangle(cornerRadius: 31 * k, style: .circular)
                    .fill(Tokens.pit.role("pause-tile")))
                .accessibilityHidden(true)
            PitText(title.uppercased(), size: size, weight: 1000, tracking: size * -0.05)
                .accessibilityLabel(title)   // what `RaceRemoteTests` finds
        }
        .skewX(-8)
    }
}
