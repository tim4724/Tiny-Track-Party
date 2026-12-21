import SwiftUI

/// gen-item-icons.mjs resolves the two SVG colours into asset catalog variants.
/// The boost follows the biome. The monster cab follows the car model.
struct ItemIcon: View {
    let key: String
    let accent: UInt32
    let carIndex: Int

    /// The fallback in boost.svg, used before the first scene resolves a biome.
    static let defaultAccent: UInt32 = 0x12A99A

    var body: some View {
        if let image = Self.image(key, accent: accent, carIndex: carIndex) {
            Image(uiImage: image)
                .resizable()
                .scaledToFit()
                .accessibilityHidden(true)
        }
    }

    private static func image(_ key: String, accent: UInt32, carIndex: Int) -> UIImage? {
        let name: String
        switch key {
        case "boost": name = String(format: "item-boost-%06x", accent)
        case "monster": name = "item-monster-\(carIndex)"
        default: name = "item-\(key)"
        }
        let image = UIImage(named: name)
        assert(image != nil, "Missing item asset \(name)")
        return image
    }

    /// Let UIKit cache the current race's images before the first pickup.
    static func prewarm(accent: UInt32, carCount: Int) {
        for key in ItemVocabulary.keys {
            for index in 0..<(key == "monster" ? carCount : 1) {
                _ = image(key, accent: accent, carIndex: index)
            }
        }
    }
}
