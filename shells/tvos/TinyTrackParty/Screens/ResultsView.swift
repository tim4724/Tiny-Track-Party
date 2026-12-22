import QuartzCore
import SwiftUI

/// The results board, in its three dressings: a single race, a cup's intermission
/// and the cup podium (`#results`, `raceOverlays.js`). Opaque paper over the race.
///
/// **A CUP BOARD IS TWO PHASES, and a shell that paints only one of them has
/// dropped the cup's whole story** (`ttp_ui.h`). `raceRows` is who won the RACE,
/// in finishing order with lap times, and it holds for `racePhaseMs`. Then an
/// intermission turns to `listRows`, the cup table, as it stood before this race,
/// and the points land while every row GLIDES ONCE to where they put it. The last
/// race goes straight to the podium with the final totals.
///
/// **Which dressing, which rows, and what each row's cells say are
/// `ttp_ui_results_view_json`'s answers**, off the same board
/// `ttp_ui_standings_json` puts on the wire to the phones. The TV and the phones
/// therefore cannot tell different stories. Everything below is markup and copy
/// tables, at the web's own boxes on a 1920 by 1080 screen.
///
/// The type is `RaceResultsView` rather than `ResultsView` because
/// `GameState.ResultsView` is the model's answer and a SwiftUI view of the same
/// name would shadow it at every use site in this file.
struct RaceResultsView: View {

    /// `GameState.results`.
    private let view: GameState.ResultsView
    /// The finished circuit, which titles a race outside a cup.
    private let trackName: String?
    /// The course whose miniature an intermission turns to.
    private let nextTrackId: String?
    /// The cup this board is about, nil for a mixed series.
    private let cupId: String?
    /// When the next race starts by itself (`GameState.intermissionDeadline`).
    private let deadline: Double?
    /// The screenshot harness's: stay on the race's own rows.
    private let hold: Bool

    /// The car models by index, and each row's index by its id.
    private let models: [String]
    /// The field as it finished: a player who leaves or changes phones under the board
    /// keeps their car on it.
    @State private var cars: [String: Int]
    /// A replacement phone's new row ID can arrive after this board opened.
    private let currentCars: [String: Int]

    /// Mid-cup: chain into the next race with no lobby step.
    private let onNextRace: () -> Void
    /// End of the road: back to the lobby (which also cancels a cup).
    private let onNewGame: () -> Void

    /// The board has stopped moving: the phones may tell the cup's result. WHICH
    /// boards it means anything for is the rule's (`ttp_ui_settle_standings`), so it
    /// fires on every cup board. Deliberately NOT on a cancelled reveal: a board torn
    /// down mid-flight never settled. The web twin is `raceOverlays.js`'s `onSettled`.
    private let onSettled: () -> Void

    /// `view` apart from `state`, whose own is already nil while this one fades out.
    init(view: GameState.ResultsView, state: GameState, game: GameCoordinator) {
        self.view = view
        trackName = state.raceTrack?.name
        nextTrackId = state.nextTrackId
        cupId = state.cups.first { $0.id == state.seriesCupId }?.id
        deadline = state.intermissionDeadline
        hold = state.boardHold
        models = game.proto.carModels
        _cars = State(initialValue: state.carIndexes)
        currentCars = state.carIndexes
        onNextRace = { game.advanceSeriesRace() }
        onNewGame = { game.returnToLobby() }
        onSettled = { game.settleStandings() }
    }

    /// Past the cut: the cup's own rows, or the podium.
    @State private var cup = false
    /// The cup's rows stand in their FINAL order. Flipped once, as the count starts.
    @State private var placed = false
    /// How much of each row's "+N" has moved into its total, 0...1.
    @State private var accounted: Double = 0
    /// The last point has landed.
    @State private var settled = false
    /// The cut's fade, which takes the list alone.
    @State private var listOpacity: Double = 1

    private enum Control: Hashable { case primary }
    @FocusState private var focus: Control?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var podium: Bool { cup && view.podium }
    /// New game waits for the podium, or an early press skips the cup's winner.
    private var held: Bool { view.podium && !cup }

    var body: some View {
        ZStack(alignment: .topLeading) {
            Tokens.pit.paper
            if podium {
                Podium(view: view, still: { still($0, width: $1) }, trophy: trophyCup.flatMap(PitArt.trophyAward))
            } else {
                heading.frame(width: 734.8).offset(x: 105.6)
                list.offset(x: 943, y: 108)
            }
            // One view in every dressing, so the cut to the podium cannot lose its focus.
            primaryButton
                // Masked rather than removed: with nothing to focus, Menu leaves the app.
                .mask { if !held { Color.black.padding(-40) } }
                .modifier(Slap(delay: 0.3))
                .offset(x: podium ? 780.3 : 293.3,
                        y: podium ? 927 : view.sub == nil ? 884.9 : 882.3)
        }
        .frame(width: 1920, height: 1080)
        .ignoresSafeArea()
        // One control on the board, and it must be focused the moment the board
        // appears: a TV has no pointer, so an unfocused screen is a dead screen.
        .defaultFocus($focus, .primary)
        // A default is only looked up when something re-renders, and with Reduce Motion
        // nothing here moves: without this the button got the remote most of a second late.
        .onAppear { focus = .primary }
        // The overlay lives for one board. Renaming a driver during the
        // reveal must leave its phase and next-race deadline alone.
        .task { await runPhases() }
        .onDisappear { PitArt.releaseBoards() }
    }

    // MARK: - The beats

    /// The count, and the glide that rides it, as a fraction of phase 1's hold.
    /// The WEB's number (`raceOverlays.js`); `tests/shell-parity.test.js` fails
    /// if this copy or Android's drifts from it.
    private static let tallyOfPhase = 0.28
    /// The cut's fade, likewise.
    private static let fadeOfPhase = 0.055
    /// From the last point to `onSettled`, so the totals and the fill's first frame
    /// are painted before anything blocks the main thread. Likewise.
    private static let settleDelayMs: Double = 250

    /// The race's order, the cup's before this race and the cup's after it are three
    /// orders. Between the first two the list CUTS: a slide there would be a move
    /// with nothing on screen to account for it. Between the last two each row
    /// travels once, straight to where it ends.
    private func runPhases() async {
        cup = false
        placed = false
        accounted = 0
        settled = false
        listOpacity = 1
        // A single race never settles, as on the web.
        guard view.twoPhase, !hold else { return }

        guard await sleep(ms: view.racePhaseMs) else { return }
        // Resolve the winning cars from the board's frozen roster on the main
        // actor. Only the image decoding belongs on a background thread.
        if view.podium {
            let pictures = view.listRows.compactMap { row -> (String, CGFloat)? in
                guard let medal = row.medal, let path = stillPath(row) else { return nil }
                return (path, Podium.carWidth(medal))
            }
            await Task.detached(priority: .userInitiated) { [trophyCup] in
                for (path, width) in pictures { _ = PitArt.car(path, width: width) }
                _ = trophyCup.flatMap(PitArt.trophyAward)
            }.value
        } else if let nextTrackId {
            await Task.detached(priority: .userInitiated) { _ = PitArt.trackFeature(nextTrackId) }.value
        }
        guard !Task.isCancelled else { return }

        let fadeMs = view.racePhaseMs * Self.fadeOfPhase
        withAnimation(.easeIn(duration: fadeMs / 1000)) { listOpacity = 0 }
        guard await sleep(ms: fadeMs) else { return }
        cup = true
        listOpacity = 1
        if view.podium { onSettled(); return }

        // The tally waits for the last row to have landed.
        let landing = reduceMotion ? 0 : Slap.row(view.listRows.count - 1) + Slap.length
        guard await sleep(ms: landing * 1000) else { return }
        placed = true
        if view.listRows.contains(where: { $0.owed > 0 }) {
            // From elapsed time, not from summed sleeps: a sleep is a floor, and a
            // starved main thread would stretch the count past the glide.
            let startedAt = CACurrentMediaTime()
            while accounted < 1 {
                guard await sleep(ms: 16) else { return }
                accounted = min(1, (CACurrentMediaTime() - startedAt) * 1000 / tallyMs)
            }
        }
        settled = true
        guard await sleep(ms: Self.settleDelayMs) else { return }
        onSettled()
    }

    private var tallyMs: Double { view.racePhaseMs * Self.tallyOfPhase }

    /// `Task.sleep`, answering whether it completed rather than throwing: a
    /// cancelled sleep means the board was replaced and there is nothing left to
    /// drive.
    private func sleep(ms: Double) async -> Bool {
        do {
            try await Task.sleep(nanoseconds: UInt64(max(0, ms) * 1_000_000))
            return true
        } catch {
            return false
        }
    }

    // MARK: - The left half

    /// Title, picture and caption, on the same pixels in both beats.
    private var heading: some View {
        // Without the cup's line above them they stand a little lower.
        let drop: CGFloat = view.sub == nil ? 5.3 : 0
        return ZStack(alignment: .top) {
            Color.clear
            if let sub = view.sub {
                PitText(Copy.sub(sub.key, cupName: sub.cupName, race: sub.race, of: sub.of).uppercased(),
                        size: 26.3, weight: 950, tracking: 2.37, line: nil, color: Tokens.pit.ink2)
                    .modifier(Slap(delay: 0.06))
                    .offset(y: 110.7)
            }
            PitText(title.uppercased(), size: 84.3, weight: 1000, tracking: -4.64)
                .fixedSize()
                .skewX(-8)
                .modifier(Slap())
                .offset(y: view.sub == nil ? 186.3 : 178.3)
            feature?.scaledToFit()
                .frame(width: Self.featureWidth, height: 460.8)
                .offset(y: 294 + drop)
            caption.offset(y: 783.6 + drop)
        }
    }

    private var title: String {
        Copy.title(cup || !view.twoPhase ? view.titleKey : view.raceTitleKey, cupName: view.cupName,
                   singleTrack: view.sub == nil ? trackName : nil)
    }

    /// `GameCoordinator.armResults` decodes the winner's car at it.
    nonisolated static let featureWidth: CGFloat = 614.4

    /// The winner's car, then the course to come.
    private var feature: Image? {
        cup ? nextTrackId.flatMap(PitArt.trackFeature) : winner.flatMap { still($0, width: Self.featureWidth) }
    }

    private var winner: GameState.ResultsView.Row? {
        (view.twoPhase ? view.raceRows : view.listRows).first { !$0.joining }
    }

    @ViewBuilder
    private var caption: some View {
        if cup {
            if let next = view.next {
                HStack(alignment: .firstTextBaseline, spacing: 1) {
                    PitText(Copy.nextUp, size: 31.7, weight: 820, line: nil, color: Tokens.pit.ink2)
                    PitText(next.trackName, size: 39.3, weight: 1000, line: nil)
                }
                .fixedSize()
            }
        } else if let winner, winner.finished {
            WinnerLine(name: winner.name, wins: Copy.wins, size: 46.1, tracking: -1.84)
                .frame(maxWidth: 698)
        }
    }

    /// A row's car, or nil for one nobody can name: the second step's faces right.
    private func stillPath(_ row: GameState.ResultsView.Row) -> String? {
        guard let index = cars[row.id] ?? currentCars[row.id],
              let model = models[safe: index % models.count] else { return nil }
        return "pit-pass/\(model)\(row.medal == 2 ? "-right" : "").webp"
    }

    private func still(_ row: GameState.ResultsView.Row, width: CGFloat = PitArt.seatWidth) -> Image? {
        stillPath(row).flatMap { PitArt.car($0, width: width) }
    }

    /// What the champion takes home. Only a human does.
    private var trophyCup: String? {
        view.listRows.contains(where: { $0.medal == 1 && !$0.ai }) ? cupId : nil
    }

    // MARK: - The list

    private static let listHeight: CGFloat = 864
    private static let rowGap: CGFloat = 7.104

    /// One column of equal rows, however many there are, each edge on a whole point
    /// as the browser paints it.
    private var list: some View {
        let rows = self.rows
        let pitch = (Self.listHeight + Self.rowGap) / CGFloat(max(1, rows.count))
        func top(_ i: Int) -> CGFloat { (CGFloat(i) * pitch).rounded() }
        func bottom(_ i: Int) -> CGFloat { (CGFloat(i + 1) * pitch - Self.rowGap).rounded() }
        // From the glide on the web rounds a row's type by its own unrounded place,
        // before it by the row's painted box.
        func middle(_ i: Int) -> CGFloat { (CGFloat(i) + 0.5) * pitch - Self.rowGap / 2 }
        return ZStack(alignment: .topLeading) {
            ForEach(Array(rows.enumerated()), id: \.element.id) { i, row in
                BoardRow(row: row, rank: i + 1, height: bottom(i) - top(i),
                         nudge: placed ? middle(i) - (top(i) + bottom(i)) / 2 : nil, done: done(row),
                         finalGain: view.podium, spent: settled,
                         still: row.ai ? nil : still(row))
                    // FLATTENED before it slaps or glides over the race still drawing
                    // behind: one texture moves, not a tree.
                    .drawingGroup()
                    // Its new place is written at once, not faded along with the glide.
                    .transaction { $0.animation = nil }
                    .modifier(Slap(delay: Slap.row(i)))
                    .geometryGroup()
                    .offset(y: top(i))
                    .animation(.easeInOut(duration: tallyMs / 1000), value: i)
                    // Of two rows that cross, the one ending higher passes in front.
                    .zIndex(Double(-i))
            }
        }
        .frame(width: BoardRow.width, height: Self.listHeight, alignment: .topLeading)
        // The cut brings new rows, which slap in again.
        .id(cup)
        .opacity(listOpacity)
    }

    /// The rows in the order they stand in RIGHT NOW.
    private var rows: [GameState.ResultsView.Row] {
        guard view.twoPhase else { return view.listRows }
        guard cup else { return view.raceRows }
        if placed { return view.listRows }
        // The cup as this race found it, the model's own order breaking a tie.
        // Joining rows raced nothing and stay under the field.
        return view.listRows.enumerated().sorted { a, b in
            let (p, q) = (a.element, b.element)
            if p.joining != q.joining { return q.joining }
            let (before, after) = (p.pointsBefore ?? 0, q.pointsBefore ?? 0)
            return before == after ? a.offset < b.offset : before > after
        }.map(\.element)
    }

    /// The WHOLE points a row has banked so far, each at its own rate. The floor
    /// holds everybody's last one for the end, so the totals land as the glide does.
    private func done(_ row: GameState.ResultsView.Row) -> Int {
        settled ? row.owed : Int(accounted * Double(row.owed))
    }

    // MARK: - The one button

    /// The LABEL and the ACTION come from the same key, so they cannot disagree.
    private var primaryButton: some View {
        let next = view.newGameKey == "next_race"
        return PitButton(Copy.newGame(view.newGameKey), .action,
                         size: 34.56, width: 359.4, height: 87.1,
                         deadline: next && settled ? deadline : nil) {
            if held { return }
            if next { onNextRace() } else { onNewGame() }
        }
        .focused($focus, equals: .primary)
    }
}

private extension GameState.ResultsView.Row {
    /// What this row still has to move out of its "+N" and into its total.
    var owed: Int {
        guard kind == "points", let points, let pointsBefore else { return 0 }
        return max(0, points - pointsBefore)
    }

    /// The driver's colour for their whole row. A bot's and a joiner's are the caller's.
    var tint: Color? { ai || joining ? nil : Tokens.pit.tint("rowTint", colorIndex) }
}

// MARK: - Pieces of both halves

/// "Mia wins!", where only the name is ever cut short.
private struct WinnerLine: View {
    let name: String
    let wins: String
    let size: CGFloat
    let tracking: CGFloat

    var body: some View {
        HStack(spacing: 0) {
            PitText(name, size: size, weight: 1000, tracking: tracking, line: 1.1)
                .padding(.trailing, size * 0.22)
            // The browser drops the copy's leading space here.
            PitText(wins.trimmingCharacters(in: .whitespaces), size: size, weight: 1000,
                    tracking: tracking, line: 1.1)
                .fixedSize()
        }
    }
}

/// `sticker-slap` (`theme.css`) as a view arrives, unseen until its turn comes. With
/// Reduce Motion it simply stands there, as on the web.
private struct Slap: ViewModifier {
    static let length = 0.24
    /// The list's stagger: 40 ms a row, the last ones together.
    static func row(_ i: Int) -> Double { min(0.1 + 0.04 * Double(i), 0.26) }

    var delay: Double = 0
    var anchor: UnitPoint = .center
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var progress: Double = 0

    func body(content: Content) -> some View {
        content
            .modifier(Pose(progress: reduceMotion ? 1 : progress, anchor: anchor))
            .onAppear { withAnimation(.linear(duration: Self.length).delay(delay)) { progress = 1 } }
    }

    /// One progress for both legs: chained on a completion, the second starts late.
    private struct Pose: ViewModifier, Animatable {
        var progress: Double
        let anchor: UnitPoint

        var animatableData: Double {
            get { progress }
            set { progress = newValue }
        }

        private static let ease = UnitCurve.bezier(startControlPoint: UnitPoint(x: 0.2, y: 1.5),
                                                   endControlPoint: UnitPoint(x: 0.35, y: 1))

        func body(content: Content) -> some View {
            // CSS runs the curve over each leg between two keyframes.
            let landing = progress > 0.6
            let t = Self.ease.value(at: landing ? (progress - 0.6) / 0.4 : progress / 0.6)
            content
                .scaleEffect(landing ? 0.96 + 0.04 * t : 1.15 - 0.19 * t, anchor: anchor)
                .rotationEffect(.degrees(landing ? 0.6 * t - 0.6 : 2 - 2.6 * t), anchor: anchor)
                .opacity(landing ? 1 : min(1, t))
        }
    }
}

// MARK: - A board row

/// `#results-list li`: rank, car, name, and the figures at the right edge.
///
/// Note what the model does NOT send and this therefore does not invent: no
/// `place` (rank is the row's POSITION) and no `dnf` (it is `finished == false`).
private struct BoardRow: View {
    static let width: CGFloat = 871

    let row: GameState.ResultsView.Row
    let rank: Int
    let height: CGFloat
    let nudge: CGFloat?
    /// How many of its gained points are in the total already.
    let done: Int
    /// A cup's last race says here what it paid: no tally follows it.
    let finalGain: Bool
    /// The gains are told. They keep their room, so no total moves.
    let spent: Bool
    let still: Image?

    /// `.res-trail`'s type, and the gain's share of it.
    private static let figure: CGFloat = 36.7
    private static let gain: CGFloat = 29.3
    /// The gain's column in its own type, wide enough for the widest the points
    /// ladder pays (`tests/points-ladder.test.js`), and not just for the "+0" the
    /// count ends on.
    private static let gainWidthEm: CGFloat = 2.7

    private var ink: Color { row.joining ? Tokens.pit.ink2 : Tokens.pit.ink }

    var body: some View {
        HStack(spacing: 14.8) {
            PitText(row.joining ? Copy.joinerRank : String(rank), size: 33.6, weight: 1000,
                    line: nil, color: ink)
                .fixedSize()
                .frame(width: 82)
            if !row.joining {
                ZStack {
                    if row.ai {
                        PitText(Copy.cpu, size: 21.1, weight: 960, line: nil, color: Tokens.pit.ink2)
                    } else {
                        still?.scaledToFit()
                    }
                }
                .frame(width: 115.2, height: min(73.1, height * 0.93))
            }
            PitText(row.name, size: 37.8, weight: 960, tracking: -1.13, line: nil, color: ink)
                .offset(y: nudge == nil ? -0.5 : 0)
                .frame(maxWidth: .infinity, alignment: .leading)
            HStack(spacing: 24.9) { figures }
        }
        .padding(.trailing, 21.7)
        .offset(y: nudge ?? 0)
        .frame(width: Self.width, height: height)
        .background(RoundedRectangle(cornerRadius: 13.8, style: .circular)
            .fill(row.tint ?? (row.joining ? .clear : .white)))
    }

    @ViewBuilder
    private var figures: some View {
        if row.joining {
            cell(Copy.nextRace)
        } else if row.kind == "points" {
            cell(Copy.gained((row.gained ?? 0) - done), size: Self.gain,
                 minWidth: Self.gainWidthEm * Self.gain)
                .opacity(spent ? 0 : 1)
            cell(Copy.points((row.pointsBefore ?? 0) + done), minWidth: 154)
        } else {
            let gained = finalGain ? row.gained ?? 0 : 0
            if gained > 0 {
                cell(Copy.gainedPoints(gained), size: Self.gain, minWidth: Self.gainWidthEm * Self.gain)
            }
            // In a column of its own only where the gains beside it have to line up.
            cell(row.finished ? Copy.seconds(row.time ?? 0) : Copy.dnf, minWidth: gained > 0 ? 137.5 : 0)
        }
    }

    private func cell(_ text: String, size: CGFloat = figure, minWidth: CGFloat = 0) -> some View {
        PitText(text, size: size, weight: 960, line: nil, color: ink)
            .fixedSize()
            .frame(minWidth: minWidth, alignment: .trailing)
    }
}

// MARK: - The podium

/// `#results.is-podium`: the champion in one big line, three steps with their cars,
/// and a card for everybody else.
private struct Podium: View {
    let view: GameState.ResultsView
    let still: (GameState.ResultsView.Row, CGFloat) -> Image?
    /// The champion's (`#cup-award`), nil when there is none to take home.
    let trophy: Image?

    private static let left: CGFloat = 172.8
    private static let width: CGFloat = 1574.4
    /// Where the steps stand, and the cards.
    private static let stepsFoot: CGFloat = 770
    private static let cardsFoot: CGFloat = 896
    private static let cardGap: CGFloat = 10.56

    private struct Step {
        let x: CGFloat, width: CGFloat, height: CGFloat
        let car: CGSize
        /// The middle of the car, as a share of the width.
        var carAt: CGFloat = 0.5
        let numeral: CGFloat, name: CGFloat, points: CGFloat
        /// Between the name and the points: the numeral is taller than the two, and
        /// the grid shares out what is left.
        let gap: CGFloat
    }

    nonisolated static func carWidth(_ medal: Int) -> CGFloat { medal == 1 ? 505 : 399.4 }

    /// By medal, the edges on whole points as the browser paints them. The first is
    /// wider where a trophy stands beside its car.
    private var steps: [Int: Step] {
        let award = trophy != nil
        return [
            1: Step(x: award ? 621 : 669, width: award ? 677 : 582, height: 256,
                    car: CGSize(width: Self.carWidth(1), height: 320.5), carAt: award ? 0.355 : 0.5,
                    numeral: 143, name: 61.1, points: 37.2, gap: 15.2),
            2: Step(x: 173, width: award ? 441 : 488, height: 184,
                    car: CGSize(width: Self.carWidth(2), height: 253.5),
                    numeral: 109.4, name: 47.6, points: 31.7, gap: 9.1),
            3: Step(x: award ? 1306 : 1259, width: award ? 441 : 488, height: 166,
                    car: CGSize(width: Self.carWidth(2), height: 253.5),
                    numeral: 109.4, name: 47.6, points: 31.7, gap: 9.1),
        ]
    }
    /// How far a car's picture reaches down over its step.
    private static let sink: CGFloat = 23.8
    private static let award: CGFloat = 245.8
    /// The trophy's corner, from the first step's and its car's top.
    private static let awardAt = CGSize(width: 392.8, height: 94.2)

    var body: some View {
        // Their places in the model's order are the stagger.
        let rows = Array(view.listRows.enumerated())
        let cards = rows.filter { $0.element.medal == nil }
        let pitch = (Self.width + Self.cardGap) / CGFloat(max(1, cards.count))
        // `.is-crowded`: past six of them they shrink together.
        let crowded = cards.count > 6
        let steps = self.steps
        return ZStack(alignment: .topLeading) {
            Confetti()
            VStack(spacing: 5) {
                PitText(Copy.title(view.titleKey, cupName: view.cupName).uppercased(), size: 25.5,
                        weight: 1000, tracking: 2.55, color: Tokens.pit.ink2)
                if let champion = view.listRows.first(where: { $0.medal == 1 }) {
                    WinnerLine(name: champion.name.uppercased(), wins: Copy.wins.uppercased(),
                               size: 102.1, tracking: -5.1)
                        .padding(.vertical, 5.1)
                        .padding(.horizontal, 13.3)
                        .frame(maxWidth: 1478)
                        .skewX(-8)
                }
            }
            .frame(width: 1920)
            .offset(y: 65.9)

            ForEach(rows, id: \.element.id) { i, row in
                if let medal = row.medal, let step = steps[medal] {
                    // NOT flattened, as a row of the list is: these are the boards' largest
                    // pieces, and nothing races behind them for the copies to save.
                    self.step(row, medal, step)
                        .overlay(alignment: .topLeading) {
                            if medal == 1, trophy != nil {
                                ChampionStars()
                                    .frame(width: Self.award, height: Self.award)
                                    .offset(x: Self.awardAt.width, y: Self.awardAt.height)
                            }
                        }
                        // About the step's own middle, as the car hangs off it.
                        .modifier(Slap(delay: Slap.row(i), anchor:
                            UnitPoint(x: 0.5, y: 1 - step.height / 2 / Self.tall(step))))
                        .offset(x: step.x, y: Self.stepsFoot - Self.tall(step))
                }
            }

            ForEach(Array(cards.enumerated()), id: \.element.element.id) { n, entry in
                let (i, row) = entry
                let x = (Self.left + CGFloat(n) * pitch).rounded()
                let height: CGFloat = crowded ? 81 : 101
                card(row, rank: i + 1, k: crowded ? 0.8 : 1)
                    .frame(width: (Self.left + CGFloat(n + 1) * pitch - Self.cardGap).rounded() - x,
                           height: height)
                    .background(RoundedRectangle(cornerRadius: crowded ? 11 : 13.8, style: .circular)
                        .fill(row.tint ?? (row.joining ? .clear : .white)))
                    .modifier(Slap(delay: Slap.row(i)))
                    .offset(x: x, y: Self.cardsFoot - height)
            }
        }
    }

    /// Step and car together.
    private static func tall(_ step: Step) -> CGFloat { step.height - sink + step.car.height }

    private func step(_ row: GameState.ResultsView.Row, _ medal: Int, _ step: Step) -> some View {
        let tracking = step.name * -0.03
        let natural = (row.name as NSString).size(withAttributes: [
            .font: Fonts.uiPit(step.name, 960), .kern: tracking,
        ]).width
        return HStack(spacing: 25) {
            PitText(String(medal), size: step.numeral, weight: 1000, color: Tokens.pit.ink)
                .fixedSize()
                .skewX(-8)
            VStack(alignment: .leading, spacing: step.gap) {
                PitText(row.name, size: step.name, weight: 960, tracking: tracking,
                        line: 1.1, color: Tokens.pit.ink)
                    // A name cut short still takes all the room there is.
                    .frame(maxWidth: natural.rounded(.up), alignment: .leading)
                total(row, size: step.points, ink: Tokens.pit.ink)
            }
            .offset(x: 0.25, y: -0.4)   // the browser's rounding
        }
        .padding(.top, 10.6)
        .padding(.horizontal, 26.9)
        .frame(width: step.width, height: step.height)
        .background(UnevenRoundedRectangle(topLeadingRadius: 29.8, bottomLeadingRadius: 10,
                                           bottomTrailingRadius: 10, topTrailingRadius: 29.8,
                                           style: .circular)
            .fill(row.tint ?? Tokens.pit.rowTintBot))
        .frame(height: Self.tall(step), alignment: .bottom)
        .overlay(alignment: .topLeading) {
            still(row, step.car.width)?.scaledToFit().frame(width: step.car.width, height: step.car.height)
                .shadow(color: Tokens.pit.ink.opacity(trophy == nil ? 0 : 0.15), radius: 3.1, y: 6.1)
                .offset(x: step.width * step.carAt - step.car.width / 2)
        }
        .overlay(alignment: .topLeading) {
            if medal == 1, let trophy {
                trophy.scaledToFit()
                    .frame(width: Self.award, height: Self.award)
                    // Not `.shadow`, which lands a hard one off its colour and its place.
                    .background {
                        trophy.renderingMode(.template).scaledToFit()
                            .foregroundStyle(Tokens.pit.ink.opacity(0.28))
                            .offset(x: 2.3, y: 3.84)
                    }
                    .background(alignment: .bottom) {
                        EllipticalGradient(colors: [Tokens.pit.ink.opacity(0.31), Tokens.pit.ink.opacity(0)])
                            .frame(width: 186.8, height: 25.9)
                            .offset(y: -0.4)
                    }
                    .offset(Self.awardAt)
            }
        }
    }

    private func card(_ row: GameState.ResultsView.Row, rank: Int, k: CGFloat) -> some View {
        let ink = row.joining ? Tokens.pit.ink2 : Tokens.pit.ink
        return HStack(spacing: 13.4 * k) {
            PitText(row.joining ? Copy.joinerRank : String(rank), size: 36.9 * k, weight: 1000, color: ink)
                .fixedSize()
                .skewX(-8)
                .frame(width: 62.6 * k)
            VStack(alignment: .leading, spacing: 4.2 * k) {
                PitText(row.name, size: 31.5 * k, weight: 960, tracking: -0.94 * k, line: 1.1, color: ink)
                total(row, size: 25.3 * k, ink: ink)
            }
            .offset(x: 0.25, y: -0.4)   // the browser's rounding
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, 10.56 * k)
    }

    /// The points and a bot's tag, or when a late arrival drives.
    private func total(_ row: GameState.ResultsView.Row, size: CGFloat, ink: Color) -> some View {
        HStack(spacing: size * 0.42) {
            PitText(row.joining ? Copy.nextRace : Copy.points(row.points ?? 0), size: size, weight: 960,
                    line: nil, color: ink)
            if row.ai {
                let tag = size * 0.68
                PitText(Copy.cpu, size: tag, weight: 950, line: nil, color: Tokens.pit.ink2)
                    .padding(.vertical, tag * 0.08)
                    .padding(.horizontal, tag * 0.34)
                    .background(RoundedRectangle(cornerRadius: tag * 0.3, style: .circular)
                        .fill(Tokens.pit.role("cpu-face")))
            }
        }
        .fixedSize()
    }
}

/// The three solid stars over a champion's trophy, in its box: they pop in once it
/// stands (`champion-star`), the tallest last.
private struct ChampionStars: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack {
            star(45.4, x: 64.5, y: -0.6, tilt: -14, delay: 0.32)
            star(60, x: 122.9, y: -18.1, tilt: 0, delay: 0.58)
            star(45.4, x: 181.3, y: -0.6, tilt: 14, delay: 0.45)
        }
    }

    private func star(_ size: CGFloat, x: CGFloat, y: CGFloat, tilt: Double, delay: Double) -> some View {
        ZStack {
            PitStar().fill(Tokens.pit.red)
            PitStar().stroke(Tokens.pit.red, style: StrokeStyle(lineWidth: size * 0.05, lineJoin: .round))
        }
        .frame(width: size, height: size)
        .rotationEffect(.degrees(tilt))
        .modifier(Pop(delay: delay, still: reduceMotion))
        .position(x: x, y: y)
    }

    private struct Pop: ViewModifier {
        let delay: Double
        let still: Bool
        @State private var progress: Double = 0

        func body(content: Content) -> some View {
            content
                .modifier(Pose(progress: progress))
                .onAppear {
                    withAnimation(still ? nil : .linear(duration: 0.32).delay(delay)) { progress = 1 }
                }
        }
    }

    private struct Pose: ViewModifier, Animatable {
        var progress: Double

        var animatableData: Double {
            get { progress }
            set { progress = newValue }
        }

        func body(content: Content) -> some View {
            let ease = UnitCurve.easeOut
            content.scaleEffect(progress < 0.55 ? 1.18 * ease.value(at: progress / 0.55)
                                : 1.18 - 0.18 * ease.value(at: (progress - 0.55) / 0.45))
        }
    }
}
