import SwiftUI
import UIKit

/// The three-player map panel, over the grid's free tile (`GameState.spareRect`):
/// the circuit with the drivers on it, and the three places (`.race-spare`,
/// `racePanels.js`). Its paper ground is the renderer's, and so are the rules beside
/// it, but for their halves inside this tile: the renderer draws them in each cell's
/// own pass, and the free tile has none.
struct RacePanel: View {

    private struct Driver: Equatable, Identifiable {
        let id: EngineIdentity
        let name: String
        let colorIndex: Int
        let carIndex: Int
        let place: Int
        /// The car's slot in the built roster, which is how a dot names it.
        let slot: Int?
    }

    /// Half of `TtpRendererFrame`'s 7/1080 divider.
    private static let halfRule: CGFloat = 3.5

    private let rect: CGRect?
    private let track: GameState.Track?
    /// In seat order, which the rows keep in the tree: they slide to their rank.
    private let drivers: [Driver]
    private let dots: MapDotsView
    /// With Reduce Motion the rows and the dots step, as on the web.
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    init(state: GameState, game: GameCoordinator) {
        rect = state.spareRect
        track = state.raceTrack
        drivers = state.spareRect == nil ? [] : state.cells.map { cell in
            Driver(id: cell.car, name: cell.name, colorIndex: cell.colorIndex,
                   carIndex: cell.carIndex, place: cell.place,
                   slot: game.display.roster.firstIndex(of: cell.car))
        }
        dots = game.display.mapDots
    }

    var body: some View {
        if let rect, let track {
            HStack(spacing: 34.8) {
                course(track).frame(width: 391.4)
                standings.frame(width: 443.6, alignment: .leading)
            }
            .frame(width: rect.width, height: rect.height)
            .background(alignment: .top) { Color.black.frame(height: Self.halfRule) }
            .background(alignment: .leading) { Color.black.frame(width: Self.halfRule) }
            .position(x: rect.midX, y: rect.midY)
            .ignoresSafeArea()
            .allowsHitTesting(false)
        }
    }

    private func course(_ track: GameState.Track) -> some View {
        VStack(spacing: 0) {
            PitText(track.name, size: 49.9, weight: 1000, tracking: -2, line: nil).skewX(-8)
            if let cup = track.cupName {
                PitText(cup, size: 28.03, weight: 750, line: nil)
            }
            PanelMap(trackId: track.id, dots: dots,
                     liveries: drivers.reduce(into: [:]) { map, d in d.slot.map { map[$0] = d.colorIndex } })
                .frame(width: 276.5, height: 276.5)
                .padding(.top, 11.2)
        }
    }

    private var standings: some View {
        // A car with no place yet ranks last.
        let order = drivers.indices.sorted { a, b in
            let (p, q) = (drivers[a].place, drivers[b].place)
            return p == q ? a < b : q == 0 || (p != 0 && p < q)
        }
        return VStack(alignment: .leading, spacing: 14) {
            PitText(Copy.players, size: 28.03, weight: 900, line: nil)
            ForEach(Array(drivers.enumerated()), id: \.element.id) { seat, driver in
                let rank = order.firstIndex(of: seat) ?? seat
                row(driver)
                    // The slide moves the row as one piece, and the new place is
                    // written at once: animated along, it would fade in by itself
                    // where the row is going to be.
                    .transaction { $0.animation = nil }
                    .geometryGroup()
                    .offset(y: CGFloat(rank - seat) * 126.14)
                    // The row ending higher passes in front.
                    .zIndex(Double(-rank))
                    .animation(reduceMotion ? nil : .timingCurve(0.22, 0.72, 0.26, 1, duration: 0.28), value: rank)
            }
        }
    }

    private func row(_ driver: Driver) -> some View {
        HStack(spacing: 0) {
            PitText(driver.place > 0 ? Copy.ordinal(driver.place) : Copy.noPlace,
                    size: 36.4, weight: 1000, line: nil)
                .fixedSize()
                .offset(x: 0.4)   // the browser's rounding
                .frame(width: 84.1, alignment: .leading)
            PitText(driver.name.isEmpty ? Copy.racer : driver.name, size: 28.03, weight: 1000, line: 1.2,
                    color: Tokens.pit.role("badge-ink"))
                .padding(.vertical, 4.1)
                .padding(.horizontal, 12.9)
                .background(RoundedRectangle(cornerRadius: 9, style: .circular)
                    .fill(Tokens.pit.tint("driverFill", driver.colorIndex)))
                .skewX(-7)
                .frame(width: 201, alignment: .leading)
            CarThumbnail(modelIndex: driver.carIndex).frame(width: 116.4, height: 73.9)
        }
        .padding(.leading, 25.2)
        .padding(.trailing, 16.8)
        .frame(width: 443.6, height: 112.1)
        .background(RoundedRectangle(cornerRadius: 11.2, style: .circular).fill(.white))
    }
}

/// The circuit as one thick ink line with a white start mark, the dots over it.
private struct PanelMap: View {
    let trackId: String
    let dots: MapDotsView
    let liveries: [Int: Int]

    /// Off the C ABI in `.task`, never in `body`, as `SchematicMap` does it.
    @State private var geometry: Schematic.Geometry?

    var body: some View {
        GeometryReader { geo in
            let rect = CGRect(origin: .zero, size: geo.size)
            if let geometry {
                let k = geometry.scale(in: rect)
                Schematic(geometry: geometry)
                    .stroke(Tokens.pit.ink, style: StrokeStyle(lineWidth: 12 * k, lineCap: .round,
                                                               lineJoin: .round))
                if let start = geometry.start {
                    Circle().fill(.white)
                        .overlay(Circle().stroke(Tokens.pit.ink, lineWidth: 4 * k))
                        .frame(width: 12 * k, height: 12 * k)
                        .position(geometry.place(start, in: rect))
                }
            }
            Dots(view: dots, liveries: liveries)
        }
        .task(id: trackId) { geometry = Schematic.Geometry.load(trackId: trackId) }
        .accessibilityHidden(true)
    }

    private struct Dots: UIViewRepresentable {
        let view: MapDotsView
        let liveries: [Int: Int]

        func makeUIView(context: Context) -> MapDotsView { view }
        func updateUIView(_ view: MapDotsView, context: Context) { view.liveries = liveries }
    }
}

/// The drivers' dots on the panel's map. `DisplayHost` owns the one instance and
/// moves it from its HUD tick, so a dot never goes through SwiftUI.
final class MapDotsView: UIView {

    /// A driver's `colorIndex` by roster slot.
    var liveries: [Int: Int] = [:] {
        didSet { if liveries != oldValue { for (slot, dot) in pool { paint(dot, slot) } } }
    }

    private var pool: [Int: CALayer] = [:]

    /// The dots live in the map's own 256-unit box.
    override func layoutSubviews() {
        super.layoutSubviews()
        let k = bounds.width / 256
        // About the layer's centre, hence the shift back to its corner.
        layer.sublayerTransform = CATransform3DMakeAffineTransform(
            CGAffineTransform(a: k, b: 0, c: 0, d: k, tx: (k - 1) * bounds.midX, ty: (k - 1) * bounds.midY))
    }

    /// `n` dots of `ttp_display_map_step`: roster slot, x and y in the map's
    /// 256-unit box, `TTP_MAP_DOT_*` flags.
    func show(_ dots: [Float], _ n: Int) {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        for i in 0..<n {
            let slot = Int(dots[i * 4]), flags = Int32(dots[i * 4 + 3])
            let dot = pool[slot] ?? grow(slot)
            let to = CGPoint(x: CGFloat(dots[i * 4 + 1]), y: CGFloat(dots[i * 4 + 2]))
            if flags & TTP_MAP_DOT_CUT != 0 || UIAccessibility.isReduceMotionEnabled {
                dot.removeAnimation(forKey: "glide")
            } else if to != dot.position {
                // One tick long and linear, so it arrives as the next one starts.
                let glide = CABasicAnimation(keyPath: "position")
                glide.fromValue = dot.presentation()?.position ?? dot.position
                glide.duration = 0.16
                dot.add(glide, forKey: "glide")
            }
            dot.position = to
            dot.isHidden = flags & TTP_MAP_DOT_SHOWN == 0
        }
        CATransaction.commit()
    }

    /// A livery disc in a white ring, `.track-map__driver`: radius 9, the ring 3 wide
    /// on its edge.
    private func grow(_ slot: Int) -> CALayer {
        let dot = Self.disc(10.5), face = Self.disc(7.5)
        dot.backgroundColor = UIColor.white.cgColor
        face.position = CGPoint(x: 10.5, y: 10.5)
        dot.addSublayer(face)
        layer.addSublayer(dot)
        pool[slot] = dot
        paint(dot, slot)
        return dot
    }

    private func paint(_ dot: CALayer, _ slot: Int) {
        dot.sublayers?.first?.backgroundColor = Tokens.uiCar(liveries[slot] ?? 0).cgColor
    }

    private static func disc(_ radius: CGFloat) -> CALayer {
        let l = CALayer()
        l.bounds = CGRect(x: 0, y: 0, width: 2 * radius, height: 2 * radius)
        l.cornerRadius = radius
        return l
    }
}
