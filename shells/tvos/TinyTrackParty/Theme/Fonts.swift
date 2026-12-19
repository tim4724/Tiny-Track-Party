import SwiftUI
import UIKit

/// The web's two families, as the static faces tvOS can actually register.
///
/// `theme.css` ships ONE variable woff2 per family and lets the browser
/// interpolate the weight axis. Neither half of that survives the port:
/// CoreText cannot read woff2 at all, and reaching a weight on a variable font
/// from SwiftUI means building a `UIFontDescriptor` with an axis dictionary at
/// every call site. `shells/tvos/scripts/gen-fonts.py` bakes the weights the TV
/// shells ask for into named faces, `project.yml` registers them through
/// `UIAppFonts`, and this file is the only thing that spells a face name.
///
/// `--font-display` is Fredoka (headings, numerals, buttons, chips, the
/// wordmark, the countdown — "everything display-ish"); `--font-body` is
/// Nunito, which the display uses for its rare running text.
///
/// TV VIEWING DISTANCE: there is no scale factor in here. The web's sizes are
/// authored for a monitor at arm's length and would be timid across a room, but
/// baking a global multiplier would make every call site lie about what it
/// asked for, and the two boards that need the most correction (the wordmark,
/// the countdown) already carry their own poster scale. Callers pass a
/// TV-appropriate size; `Sticker.swift`'s component defaults document where
/// each of theirs came from.
enum Fonts {

    /// Fredoka. Headings, numerals, buttons, chips, pills, the wordmark.
    static func display(_ size: CGFloat, weight: Font.Weight = .bold) -> Font {
        face(fredoka.face(for: cssWeight(weight)), size)
    }

    /// One line of `display(size, weight)`, as the FONT measures it.
    ///
    /// It exists because a hand-picked leading is a guess, and the guess was
    /// wrong: a `size * 1.15` box clipped every label on the lobby's seat dock,
    /// because Fredoka's line height at 26 is taller than 29.9. A reserved box
    /// has to come from the same metrics the text will be laid out with.
    ///
    /// UIFont rather than SwiftUI's Font: only the UIKit side exposes
    /// `lineHeight`, and this shell already loads the faces through it.
    static func lineHeight(_ size: CGFloat, weight: Font.Weight = .bold) -> CGFloat {
        uiDisplay(size, weight: weight).lineHeight
    }

    /// `display(size, weight)` as a UIFont, for the one place type is drawn
    /// outside SwiftUI: the name tags, rasterized once into a layer image.
    static func uiDisplay(_ size: CGFloat, weight: Font.Weight = .bold) -> UIFont {
        let name = fredoka.face(for: cssWeight(weight))
        return UIFont(name: name, size: size) ?? UIFont.systemFont(ofSize: size)
    }

    /// Nunito. Running text — the welcome tagline, the info board's prose.
    static func body(_ size: CGFloat, weight: Font.Weight = .bold) -> Font {
        face(nunito.face(for: cssWeight(weight)), size)
    }

    /// Pit Pass: Nunito at a CSS `font-weight`, snapped to the nearest baked face.
    static func pit(_ size: CGFloat, _ cssWeight: Int) -> Font {
        face(pitFace(cssWeight), size)
    }

    /// `pit(size, cssWeight)` as a UIFont, for type measured or rasterized
    /// outside SwiftUI.
    static func uiPit(_ size: CGFloat, _ cssWeight: Int) -> UIFont {
        UIFont(name: pitFace(cssWeight), size: size) ?? UIFont.systemFont(ofSize: size)
    }

    /// (CSS weight up to, baked weight). The same rows as `Fonts.kt`: each
    /// toolkit would resolve an unbaked weight its own way.
    private static let pitSnap: [(upTo: Int, weight: Int)] = [
        (725, 700), (775, 750), (850, 800), (925, 900), (980, 950), (1000, 1000),
    ]

    private static func pitFace(_ cssWeight: Int) -> String {
        nunito.face(for: pitSnap.first { cssWeight <= $0.upTo }!.weight)
    }

    // MARK: - Families

    private struct Family {
        let name: String
        /// (usWeightClass, style name) for each BAKED face, ascending. Pinned to
        /// `gen-fonts.py`'s FAMILIES table and to `project.yml`'s `UIAppFonts`.
        /// A new weight is added in all three, and in the Android shell's
        /// `Fonts.kt`, which loads the same files.
        let faces: [(weight: Int, style: String)]

        /// Nearest baked weight. Ties go to the HEAVIER face, because at TV
        /// distance the heavier of two equally-wrong choices reads better.
        func face(for wanted: Int) -> String {
            var best = faces[0]
            for f in faces.dropFirst() {
                let d = abs(f.weight - wanted), bd = abs(best.weight - wanted)
                if d < bd || (d == bd && f.weight > best.weight) { best = f }
            }
            // The PostScript name gen-fonts.py writes into nameID 6.
            return "\(name)-\(best.style)"
        }
    }

    /// Fredoka's variable axis stops at 700, so `gen-fonts.py` has nothing
    /// heavier to bake and `.heavy`/`.black` CLAMP to Bold here — exactly as the
    /// browser clamps a `font-weight: 800` past a declared `300 700` range.
    /// Do not "fix" this by faking a heavier face with a stroke; the wordmark's
    /// weight comes from its poster SIZE, not from a fatter axis.
    private static let fredoka = Family(name: "Fredoka", faces: [
        (600, "SemiBold"), (700, "Bold"),
    ])

    private static let nunito = Family(name: "Nunito", faces: [
        (700, "Bold"), (750, "W750"), (800, "ExtraBold"),
        (900, "Black"), (950, "W950"), (1000, "W1000"),
    ])

    // MARK: - Weight mapping

    /// `Font.Weight` → the CSS numeric weight it stands for, so "nearest face"
    /// is a comparison on the same scale the design system is authored in.
    ///
    /// Only the weights a call site asks for are baked, so anything lighter
    /// than `.semibold` lands on the family's lightest face: SemiBold for
    /// Fredoka, Bold for Nunito. Bake the face before asking for a lighter one.
    private static func cssWeight(_ w: Font.Weight) -> Int {
        switch w {
        case .ultraLight: return 100
        case .thin: return 200
        case .light: return 300
        case .regular: return 400
        case .medium: return 500
        case .semibold: return 600
        case .bold: return 700
        case .heavy: return 800
        case .black: return 900
        default: return 400
        }
    }

    // MARK: - Resolution

    /// `fixedSize:`, not `size:`. `Font.custom(_:size:)` rescales with Dynamic
    /// Type, and the race HUD's chips are anchored to cell rects the RENDERER
    /// computed in C++ (`ttp_display_cell_rects`) — type that grew under an
    /// accessibility setting would drift off geometry the shell does not own.
    private static func face(_ name: String, _ size: CGFloat) -> Font {
        #if DEBUG
        verifyRegistered(name)
        #endif
        return Font.custom(name, fixedSize: size)
    }

    #if DEBUG
    private static var verified = Set<String>()

    /// A face missing from `UIAppFonts` does not fail — `Font.custom` silently
    /// falls back to the system font, and the whole app just quietly stops
    /// looking like itself. This is the only thing that would notice, so it runs
    /// once per face name in debug builds.
    private static func verifyRegistered(_ name: String) {
        guard !verified.contains(name) else { return }
        verified.insert(name)
        assert(UIFont(name: name, size: 12) != nil,
               "\(name).ttf is not registered — check UIAppFonts in shells/tvos/project.yml")
    }
    #endif
}
