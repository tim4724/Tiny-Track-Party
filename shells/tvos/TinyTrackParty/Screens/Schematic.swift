import SwiftUI

/// A track's mini-map: the circuit's centreline, projected top-down.
///
/// **WHERE THE GEOMETRY COMES FROM.** This shell asks
/// `ttp_track_schematic_json(trackId)`, which answers the track's map out of
/// the bake compiled into the engine (`generated/track_maps.h`): the centreline
/// projected into a padded 256-unit square as one closed SVG path, built by
/// nothing at runtime. The web display reads the same answer. The JS copy of
/// that bake (`public/shared/trackSchematics.js`) is the PHONE's and is
/// deliberately NOT staged into this bundle (`stage-assets.sh` says so at the
/// line that does not copy it): shipping it alongside would be a second source
/// for one fact. `Geometry.load` caches the parse: see its note.
///
/// The SVG rendering itself is shell-owned by decision (ledger 3.6), which is
/// what this file is. No rule is decided here — a projection came back, and it gets stroked.
struct Schematic: Shape {

    let geometry: Geometry

    /// A projected track: the closed polyline, the square it was projected into,
    /// and the start/finish point (absent for a track with no samples — the
    /// projection leaves `start` null rather than zeroing it).
    struct Geometry: Equatable {
        let viewBox: CGRect
        let points: [CGPoint]
        let start: CGPoint?

        /// The projection's own square, and the fallback for a malformed
        /// `viewBox` string. `schematic.cc` writes this literal.
        static let defaultViewBox = CGRect(x: 0, y: 0, width: 256, height: 256)
    }

    func path(in rect: CGRect) -> Path {
        var path = Path()
        guard let first = geometry.points.first else { return path }
        path.move(to: geometry.place(first, in: rect))
        for p in geometry.points.dropFirst() { path.addLine(to: geometry.place(p, in: rect)) }
        // The projection always emits a closed loop (`path_of` appends " Z"), and
        // a circuit IS closed — so closing here rather than leaning on the
        // parser having seen the Z keeps the join round instead of leaving a
        // butt-capped nick at the start/finish line.
        path.closeSubpath()
        return path
    }
}

// MARK: - Loading

extension Schematic.Geometry {

    /// Where the C ABI's answers are kept, keyed by track id.
    ///
    /// The C++ answer is a lookup; this keeps the JSON decode and the
    /// `ttp_schematic_points_json` parse, which a SwiftUI body (run many times
    /// per state change) would otherwise repeat on every redraw. A schematic is
    /// immutable for the life of the build, so one answer per track id is all
    /// there will ever be.
    ///
    /// The value is a DOUBLE optional on purpose — a cached `nil` (unknown track
    /// id, or a projection this parser could not read) must not be retried on
    /// every redraw.
    @MainActor private static var cache: [String: Schematic.Geometry?] = [:]

    /// Project `trackId`, or nil if the track is unknown to this build.
    @MainActor
    static func load(trackId: String) -> Schematic.Geometry? {
        if let hit = cache[trackId] { return hit }
        let answer = build(trackId)
        cache[trackId] = answer
        return answer
    }

    @MainActor
    private static func build(_ trackId: String) -> Schematic.Geometry? {
        guard !trackId.isEmpty else { return nil }
        let json = TTP.obj(ttp_track_schematic_json(trackId))
        guard let d = json["d"] as? String else { return nil }
        // The READER IS THE LIBRARY'S. `pack()` has always run one over a path;
        // it simply had no export, so this shell grew a second SVG parser for a
        // format the C++ both writes and reads. `ttp_schematic_points_json` is
        // that same reader — an empty answer still means "give up on the map"
        // rather than "draw a plausible wrong circuit".
        let points = TTP.arr(ttp_schematic_points_json(d)).compactMap { pair -> CGPoint? in
            guard let xy = pair as? [Any], xy.count == 2,
                  let x = xy[0] as? Double, let y = xy[1] as? Double else { return nil }
            return CGPoint(x: x, y: y)
        }
        guard !points.isEmpty else { return nil }
        var start: CGPoint?
        if let s = json["start"] as? [String: Any],
           let x = s["x"] as? Double, let y = s["y"] as? Double {
            start = CGPoint(x: x, y: y)
        }
        return Schematic.Geometry(viewBox: Schematic.parseViewBox(json["viewBox"] as? String),
                                  points: points, start: start)
    }

    /// viewBox coordinates to view coordinates: uniform scale, centred. Uniform
    /// because a schematic is a MAP — squashing one axis to fill a non-square
    /// box would draw a circuit that is not the shape of the circuit.
    func place(_ p: CGPoint, in rect: CGRect) -> CGPoint {
        guard viewBox.width > 0, viewBox.height > 0 else { return p }
        let k = min(rect.width / viewBox.width, rect.height / viewBox.height)
        let ox = rect.midX - viewBox.midX * k
        let oy = rect.midY - viewBox.midY * k
        return CGPoint(x: p.x * k + ox, y: p.y * k + oy)
    }

    /// The scale `place` applies, for anything sized in viewBox units — every
    /// stroke width and the start dot's radius are authored against the 256
    /// square, exactly as the CSS states ("stroke-widths are in viewBox units").
    func scale(in rect: CGRect) -> CGFloat {
        guard viewBox.width > 0, viewBox.height > 0 else { return 1 }
        return min(rect.width / viewBox.width, rect.height / viewBox.height)
    }
}

// MARK: - The path subset

extension Schematic {

    /// `"minX minY width height"`. Falls back to the projection's own square
    /// rather than to zero, since a zero box would divide the whole map away.
    static func parseViewBox(_ text: String?) -> CGRect {
        guard let text else { return Geometry.defaultViewBox }
        let parts = text.split(whereSeparator: { $0 == " " || $0 == "," }).compactMap { Double($0) }
        guard parts.count == 4, parts[2] > 0, parts[3] > 0 else { return Geometry.defaultViewBox }
        return CGRect(x: parts[0], y: parts[1], width: parts[2], height: parts[3])
    }
}

extension Schematic {
    /// The corner the results board's rows still share.
    static let tileRadius: CGFloat = 14
}

// MARK: - The outline

/// One circuit as the pick pill draws it: its outline in ink, with a red dot in a
/// white ring on the start line. No field behind it.
struct SchematicMap: View {

    let trackId: String

    /// Resolved off the C ABI in `.task`, never in `body`. A body must be cheap
    /// and may run at any time; a first load parses the full-resolution path.
    @State private var geometry: Schematic.Geometry?

    // viewBox units: `theme.css`'s `--track-map-*`, authored against the 256
    // square and read by all three surfaces.
    //
    // COMPUTED, NOT `let`s, and that is load-bearing: a `static let` initialises
    // lazily on first touch, which is not ordered against `Tokens.load()`, and the
    // one that lost the race would hold 0 for the life of the process and draw
    // an invisible map.
    private static var lineWidth: CGFloat { Tokens.number("track-map-casing") }
    private static var startRadius: CGFloat { Tokens.number("track-map-start-r") }
    private static var startRing: CGFloat { Tokens.number("track-map-start-ring") }

    var body: some View {
        GeometryReader { geo in
            let rect = CGRect(origin: .zero, size: geo.size)
            if let geometry {
                let k = geometry.scale(in: rect)
                Schematic(geometry: geometry)
                    .stroke(Tokens.pit.ink, style: StrokeStyle(lineWidth: Self.lineWidth * k,
                                                               lineCap: .round, lineJoin: .round))
                if let start = geometry.start {
                    Circle().fill(Tokens.pit.red)
                        // On the edge, as an SVG stroke is, so half of it is outside.
                        .overlay(Circle().stroke(.white, lineWidth: Self.startRing * k))
                        .frame(width: Self.startRadius * 2 * k, height: Self.startRadius * 2 * k)
                        .position(geometry.place(start, in: rect))
                }
            }
        }
        // `.task(id:)` and not `.onAppear`: the pill re-uses these as the host
        // changes their pick, so the load has to re-run when the id moves under a
        // view that never left the screen.
        .task(id: trackId) { geometry = Schematic.Geometry.load(trackId: trackId) }
        .accessibilityHidden(true)   // the pill names the pick in words
    }
}
