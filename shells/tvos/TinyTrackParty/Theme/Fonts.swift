import SwiftUI
import UIKit

/// Nunito, the one family Pit Pass uses, as the static faces tvOS can actually
/// register.
///
/// `theme.css` ships ONE variable woff2 and lets the browser
/// interpolate the weight axis. Neither half of that survives the port:
/// CoreText cannot read woff2 at all, and reaching a weight on a variable font
/// from SwiftUI means building a `UIFontDescriptor` with an axis dictionary at
/// every call site. `shells/tvos/scripts/gen-fonts.py` bakes the weights the TV
/// shells ask for into named faces, `project.yml` registers them through
/// `UIAppFonts`, and this file is the only thing that spells a face name.
///
/// TV VIEWING DISTANCE: there is no scale factor in here. The web's sizes are
/// authored for a monitor at arm's length and would be timid across a room, but
/// baking a global multiplier would make every call site lie about what it
/// asked for. Callers pass the web's own size at 1920 wide.
enum Fonts {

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
        let weight = pitSnap.first { cssWeight <= $0.upTo }!.weight
        // The PostScript name gen-fonts.py writes into nameID 6.
        return "Nunito-\(nunito.first { $0.weight == weight }!.style)"
    }

    /// (usWeightClass, style name) for each BAKED face. Pinned to `gen-fonts.py`'s
    /// table and to `project.yml`'s `UIAppFonts`: a new weight is added in all three,
    /// and in the Android shell's `Fonts.kt`, which loads the same files.
    private static let nunito: [(weight: Int, style: String)] = [
        (700, "Bold"), (750, "W750"), (800, "ExtraBold"),
        (900, "Black"), (950, "W950"), (1000, "W1000"),
    ]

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
