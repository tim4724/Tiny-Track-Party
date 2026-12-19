import os
import SwiftUI
import UIKit

/// A PNG out of the staged asset tree, by the same relative path the web serves
/// it from.
///
/// **WHY NOT `AssetStore`.** That one is the coordinator's and answers `Data`
/// asynchronously, with a remote fallback, because what it feeds is the
/// RENDERER — GLBs and textures handed across the C ABI. These are SwiftUI
/// images on a board that is already on screen, so what they need is a
/// synchronous answer and a process-lifetime cache, and going through an actor
/// to get one would put a blank frame in every seat card on every lobby render.
///
/// **AND NOT AN ASSET CATALOGUE.** `stage-assets.sh` is the one list of what
/// ships, deliberately (see its header) — the same list `display-abi.test.js`
/// pins for the web. Copying six PNGs into `Assets.xcassets` as well would make
/// two, and the second would be the one nothing checks.
enum StagedImage {

    /// Keyed by path and cap: each picture is decoded once per size it is drawn at.
    /// The alternative is decoding one on every render of every seat card. LOCKED,
    /// so a picture can be decoded off the main thread ahead of the body that
    /// draws it (`PitArt.prewarm`).
    private static let cache = OSAllocatedUnfairLock<[String: UIImage]>(initialState: [:])

    private static let root = Bundle.main.resourceURL?.appendingPathComponent("assets")

    /// `pit-pass/vehicle-racer.webp` and friends. Nil when the file is not in the
    /// bundle, which the callers draw as an empty slot rather than as a
    /// broken-image box.
    ///
    /// `maxPixels` is the widest the caller draws, in PIXELS, and a cap rather
    /// than the exact box.
    ///
    /// These bakes are sized for the WEB, where one file serves a phone picker
    /// and a 4K display and the browser scales on the GPU: the car pictures are
    /// hero stills far larger than any box this shell puts them in.
    ///
    /// Handing UIKit a megapixel bitmap to put in a seat card costs a full-size
    /// decode and a texture many times larger than any pixel it will ever fill,
    /// four times over in a dock of four. `PitArt` names a cap per use.
    ///
    /// (The item icons used to come through here as PNGs too. They are SVGs
    /// rasterized at runtime now — see `ItemIcon`, which sizes its own bitmap
    /// for the same reasons and lands on the same number.)
    ///
    /// It is a THUMBNAIL, not a resize: `preparingThumbnail` decodes straight
    /// to the target through ImageIO, so the full-size bitmap never exists.
    static func uiImage(_ relativePath: String, maxPixels: CGFloat) -> UIImage? {
        let key = "\(relativePath)@\(Int(maxPixels))"
        if let hit = cache.withLock({ $0[key] }) { return hit }
        guard let root else { return nil }
        guard let data = try? Data(contentsOf: root.appendingPathComponent(relativePath),
                                   options: .mappedIfSafe),
              let image = UIImage(data: data) else { return nil }
        // Decoded HERE in both arms, so asking early is how a caller prewarms.
        let ready = downsampled(image, maxPixels) ?? image.preparingForDisplay() ?? image
        cache.withLock { $0[key] = ready }
        return ready
    }

    /// Scale to fit `maxPixels` on the long edge, preserving aspect and alpha.
    /// Returns nil for anything already small enough, and if the thumbnail pass
    /// declines.
    private static func downsampled(_ image: UIImage, _ maxPixels: CGFloat) -> UIImage? {
        let w = image.size.width * image.scale, h = image.size.height * image.scale
        let longest = max(w, h)
        guard longest > maxPixels else { return nil }
        let k = maxPixels / longest
        return image.preparingThumbnail(of: CGSize(width: w * k, height: h * k))
    }

    static func image(_ relativePath: String, maxPixels: CGFloat) -> Image? {
        uiImage(relativePath, maxPixels: maxPixels).map { Image(uiImage: $0) }
    }

    /// Let go of every picture decoded wider than `pixels`.
    static func release(over pixels: CGFloat) {
        cache.withLock { $0 = $0.filter { max($0.value.size.width, $0.value.size.height) * $0.value.scale <= pixels } }
    }
}
