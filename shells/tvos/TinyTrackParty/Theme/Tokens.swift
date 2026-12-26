import SwiftUI
import UIKit

/// The palette, read at boot from the SAME file the web's CSS is baked to.
///
/// `public/shared/theme.css` is the authored source of the look;
/// `scripts/gen-design-tokens.mjs` bakes its `:root` block to
/// `public/shared/design-tokens.json` (typed, aliases resolved), and
/// `shells/tvos/scripts/stage-assets.sh` copies that file verbatim into this
/// bundle. Reading it here rather than transcribing hex is not tidiness: it is
/// the mitigation `docs/native-port/architecture.md` accepted when it allowed
/// three implementations of the look. A hex literal in Swift is a fourth
/// source that nothing in the tree watches, and the tokens do move.
///
/// So: **no colour that exists in `design-tokens.json` may be spelled again in
/// Swift.** Screens draw from `pit`; of the `:root` half this shell reads only
/// the car liveries and the unitless numbers.
///
/// Not `@MainActor`: nothing here touches the C ABI or `GameState`, and the
/// palette has to be reachable from `ButtonStyle` bodies and `#Preview`s.
/// `load()` runs once on the main thread at boot, before any view exists, so
/// the static storage is written before it is ever read.
enum Tokens {

    // MARK: - Storage

    /// Unitless tokens (`type: "raw"`) — a fraction or a viewBox unit, not a
    /// length, so there is nothing to convert to points.
    private static var numbers: [String: CGFloat] = [:]
    /// The `car-*` group **in file order**. That order is the `colorIndex` a
    /// seat carries, so it may not be sorted or reordered.
    private static var liveries: [UIColor] = []
    private static var cpuPaints: [UIColor] = []
    private static var loaded = false

    /// The colour a missing token resolves to. Screaming magenta on purpose: it
    /// is in neither the chrome palette nor the livery palette, so a token that
    /// failed to load is unmistakable in a screenshot instead of quietly
    /// blending into the paper. Same reasoning as `Copy`'s `[key?]`.
    fileprivate static let missing = UIColor(red: 1, green: 0, blue: 1, alpha: 1)

    // MARK: - Loading

    /// Read `assets/design-tokens.json` out of the bundle. Call once at boot,
    /// on the main thread, before the first view is built.
    ///
    /// Failure `assert`s rather than `precondition`s: a missing token file is a
    /// build/staging bug that must stop a developer, but crashing a shipping TV
    /// app over chrome colour is worse than painting it magenta. Debug catches
    /// it; release limps and shows you where.
    static func load() {
        guard !loaded else { return }
        loaded = true

        guard let data = bundledTokenData() else {
            assertionFailure("design-tokens.json is not in the bundle — run shells/tvos/scripts/stage-assets.sh")
            return
        }
        guard let root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let entries = root["tokens"] as? [[String: Any]]
        else {
            assertionFailure("design-tokens.json did not parse as { tokens: [...] }")
            return
        }

        for entry in entries where entry["type"] as? String == "raw" {
            // A bare number in the CSS: a fraction of the surface, or a width in
            // the schematic's own viewBox. `resolved` is the authored text.
            guard let name = entry["name"] as? String,
                  let raw = entry["resolved"] as? String, let v = Double(raw) else { continue }
            numbers[name] = CGFloat(v)
        }

        // Order-preserving, and taken by PREFIX rather than by the group's
        // label so a reworded CSS comment cannot silently reshuffle the
        // liveries. (`--car`, the semantic role, does not match "car-".)
        func colors(_ prefix: String) -> [UIColor] {
            entries.compactMap { entry -> UIColor? in
                guard let name = entry["name"] as? String, name.hasPrefix(prefix) else { return nil }
                return uiColor(fromRGBA: entry["rgba"])
            }
        }
        liveries = colors("car-")
        cpuPaints = colors("cpu-")

        assertLoadedFileIsWhole(declaredCount: root["count"] as? Int, parsed: entries.count)
        pit.load(root["pitPass"] as? [String: Any] ?? [:])
    }

    /// Staged by `stage-assets.sh` into `Generated/assets/`, which `project.yml`
    /// bundles as a FOLDER REFERENCE (the renderer needs `toycar/Textures/…` to
    /// survive as a path), so it lands under `assets/` rather than at the
    /// bundle root. The flat lookup is the fallback for the day someone turns
    /// that folder reference back into a group and Xcode flattens it.
    private static func bundledTokenData() -> Data? {
        let url = Bundle.main.url(forResource: "design-tokens", withExtension: "json", subdirectory: "assets")
            ?? Bundle.main.url(forResource: "design-tokens", withExtension: "json")
        guard let url else { return nil }
        return try? Data(contentsOf: url)
    }

    /// A file that parses but is SHORT is the dangerous case: every token it
    /// dropped resolves to magenta, and a half-magenta screen looks like a
    /// theming mistake rather than a staging one. Two checks, because they
    /// catch different failures — the bake's own `count` catches a truncated
    /// copy, the required-name sweep catches a bake that renamed something.
    private static func assertLoadedFileIsWhole(declaredCount: Int?, parsed: Int) {
        assert(declaredCount == nil || declaredCount == parsed,
               "design-tokens.json declares \(declaredCount ?? -1) tokens but \(parsed) parsed — stale copy?")
        assert(liveries.count == 8, "expected 8 car liveries, got \(liveries.count)")
        for name in ["safe-frac-x", "safe-frac-y", "track-map-casing",
                     "track-map-start-r", "track-map-start-ring"] where numbers[name] == nil {
            assertionFailure("design-tokens.json is missing the number --\(name)")
        }
    }

    fileprivate static func uiColor(fromRGBA any: Any?) -> UIColor? {
        guard let parts = any as? [Double], parts.count == 4 else { return nil }
        // The bake writes r/g/b in 0...255 and alpha in 0...1, and UIColor's
        // component initialiser is sRGB — the same space a CSS hex is in.
        return UIColor(red: CGFloat(parts[0]) / 255, green: CGFloat(parts[1]) / 255,
                       blue: CGFloat(parts[2]) / 255, alpha: CGFloat(parts[3]))
    }

    // MARK: - Lookup

    /// A unitless token. Whatever unit the CSS authored it in is the caller's
    /// to know — the safe-zone tokens are fractions of the surface, the
    /// `--track-map-*` ones are the schematic's own viewBox units.
    static func number(_ name: String) -> CGFloat {
        if let v = numbers[name] { return v }
        assertionFailure("no number token --\(name)")
        return 0
    }

    /// The overscan margin of a 1920x1080 board, `--safe-frac-x/y`.
    static var safeMarginX: CGFloat { number("safe-frac-x") * 1920 }
    static var safeMarginY: CGFloat { number("safe-frac-y") * 1080 }

    /// A player's livery, by the `colorIndex` a seat carries. Wrapping, with the
    /// same negative-safe modulo `protocol.h`'s `car_stats` uses, so an index
    /// from anywhere can be handed straight in.
    ///
    /// **These are LIVERIES, not chrome.** Chrome in this design system is
    /// red / green / blue / purple ONLY — amber, pink, orange and cyan exist in
    /// this palette and nowhere else in the UI. Do not reach for `uiCar(1)`
    /// because a button wants to be yellow; that veto is the whole reason the
    /// two palettes are separate groups in `theme.css`.
    static func uiCar(_ index: Int) -> UIColor {
        guard !liveries.isEmpty else { return missing }
        let n = liveries.count
        return liveries[((index % n) + n) % n]
    }

    /// The neutral paint a computer's car races in (`car_paint.h`, kCpuPaints).
    static func uiCpuCar(_ index: Int) -> UIColor {
        cpuPaints.isEmpty ? missing : cpuPaints[abs(index) % cpuPaints.count]
    }

    // There is deliberately no hex parser for authored strings in this file —
    // `design-tokens.json` is the palette, and a hex typed in Swift is a fourth
    // copy of a colour. ItemIcon uses the packed value from
    // `ttp_theme_boost_icon` as part of the image name.

    // MARK: - Pit Pass

    /// What every Pit Pass screen draws from; see `Pit`.
    static let pit = Pit()

    /// The `.pit-pass` scope of `theme.css` (the file's `pitPass` key), which
    /// overrides the `:root` palette on the display and the phone.
    final class Pit {
        /// The scope's tokens and the named inline colours; the bake keeps the
        /// two disjoint.
        private var colors: [String: UIColor] = [:]
        private var numbers: [String: CGFloat] = [:]
        private var tints: [String: [UIColor]] = [:]

        fileprivate func load(_ pitPass: [String: Any]) {
            for key in ["tokens", "roles"] {
                for entry in pitPass[key] as? [[String: Any]] ?? [] {
                    guard let name = entry["name"] as? String else { continue }
                    colors[name] = Tokens.uiColor(fromRGBA: entry["rgba"])
                }
            }
            for (name, value) in pitPass["numbers"] as? [String: Double] ?? [:] {
                numbers[name] = CGFloat(value)
            }
            for (name, row) in pitPass["tints"] as? [String: Any] ?? [:] {
                if let one = Tokens.uiColor(fromRGBA: row) {
                    colors[name] = one
                } else {
                    tints[name] = (row as? [Any] ?? []).compactMap(Tokens.uiColor(fromRGBA:))
                }
            }

            for name in Tokens.PIT_REQUIRED where colors[name] == nil {
                assertionFailure("design-tokens.json pitPass is missing \(name)")
            }
            for name in ["driverFill", "rowTint", "finishedFace", "finishedInk"]
            where tints[name]?.count != 8 {
                assertionFailure("design-tokens.json pitPass has no 8 \(name) tints")
            }
            for name in ["preview-scale", "base-weight", "border-px"] where numbers[name] == nil {
                assertionFailure("design-tokens.json pitPass is missing the number \(name)")
            }
        }

        /// A colour the web spells inline in one rule, by the name
        /// `gen-design-tokens.mjs` gives it.
        func role(_ name: String) -> Color { Color(uiColor: uiRole(name)) }

        func uiRole(_ name: String) -> UIColor {
            if let c = colors[name] { return c }
            assertionFailure("no Pit Pass colour \(name)")
            return Tokens.missing
        }

        /// A seat's livery mixed as `kind` asks, by `colorIndex`; wraps like `car`.
        func tint(_ kind: String, _ colorIndex: Int) -> Color { Color(uiColor: uiTint(kind, colorIndex)) }

        func uiTint(_ kind: String, _ colorIndex: Int) -> UIColor {
            guard let row = tints[kind], !row.isEmpty else {
                assertionFailure("no Pit Pass tint \(kind)")
                return Tokens.missing
            }
            return row[((colorIndex % row.count) + row.count) % row.count]
        }

        func number(_ name: String) -> CGFloat {
            if let v = numbers[name] { return v }
            assertionFailure("no Pit Pass number \(name)")
            return 0
        }

        var paper: Color { role("paper") }
        var ink: Color { role("ink") }
        var ink2: Color { role("ink-2") }
        var ink3: Color { role("ink-3") }
        var red: Color { role("red") }
        var blue: Color { role("blue") }
        var green: Color { role("green") }
        var hairline: Color { role("hairline") }
        var surface2: Color { role("surface-2") }
        var sky: Color { role("sky") }
        var turnInk: Color { role("turn-ink") }
        var mint: Color { role("mint") }
        var mintInk: Color { role("mint-ink") }
        /// A bot's podium step. `role("bot-step")` is the colour it is mixed from.
        var rowTintBot: Color { role("rowTintBot") }
    }

    fileprivate static let PIT_REQUIRED = [
        "paper", "ink", "ink-2", "ink-3", "red", "blue", "green", "brand", "accent",
        "danger", "danger-ink", "hairline", "surface-2", "sky", "turn-ink", "brake-ink", "mint",
        "mint-ink", "dock", "dock-rule", "open-ring", "open-plus", "ready-disc",
        "ready-ink", "star-off", "action-ink", "next-fill", "badge-ink", "lap-well",
        "lamp-off", "slot-edge", "slot-empty", "pause-tile", "pause-glyph", "edge-pale",
        "wash", "checks-ink", "confetti-1", "confetti-2", "confetti-3", "confetti-4",
        "bot-step", "cpu-face", "tag-shadow", "pill-shadow"
    ]

    // MARK: - Drift gate

    /// Assert the livery palette still matches the engine's `CAR_COLORS`.
    ///
    /// There are two ABI-visible spellings of these eight colours in this app:
    /// this file's (via `theme.css`, whose own comment says it mirrors
    /// `CAR_COLORS`) and `ttp_protocol_manifest_json()`'s, which is the
    /// sanctioned port source named in CLAUDE.md. Two spellings of one fact is
    /// exactly what the manifest rule forbids, and the web resolves it with
    /// `tests/config-drift.test.js`. This is that check, in the only place a
    /// tvOS build can see both lists at once.
    ///
    /// Not called from `load()`: the engine is not up yet at that point. The
    /// boot sequence should call it once, after `ttp_version()` answers.
    @MainActor
    static func assertLiveriesMatchEngine() {
        #if DEBUG
        let manifest = TTP.obj(ttp_protocol_manifest_json())
        guard let engine = manifest["CAR_COLORS"] as? [String] else {
            assertionFailure("ttp_protocol_manifest_json() carries no CAR_COLORS")
            return
        }
        assert(engine.count == liveries.count,
               "CAR_COLORS has \(engine.count) entries, design-tokens.json has \(liveries.count)")
        for (i, hex) in engine.enumerated() where i < liveries.count {
            assert(liveries[i].hexRGB == hex.lowercased(),
                   "livery \(i): engine says \(hex), design-tokens.json says \(liveries[i].hexRGB)")
        }
        #endif
    }
}

private extension UIColor {
    /// `#rrggbb`, lowercase — the spelling `protocol.h` uses.
    var hexRGB: String {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        getRed(&r, green: &g, blue: &b, alpha: &a)
        return String(format: "#%02x%02x%02x",
                      Int((r * 255).rounded()), Int((g * 255).rounded()), Int((b * 255).rounded()))
    }
}
