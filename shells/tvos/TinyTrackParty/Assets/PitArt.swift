import SwiftUI

/// What a player drives: the kit model (its name is the still's), their
/// `CAR_COLORS` index and their `CAR_SKINS` index, 0 the car's own livery.
struct CarLook: Hashable, Sendable {
    let model: String
    let paint: Int
    let skin: Int

    init(carIndex: Int?, paint: Int, skin: Int) {
        let n = Self.models.count
        model = n > 0 ? Self.models[(((carIndex ?? 0) % n) + n) % n] : ""
        self.paint = paint
        self.skin = skin
    }

    private static let manifest = TTP.obj(ttp_protocol_manifest_json())
    private static let models = manifest["CAR_MODELS"] as? [String] ?? []

    /// The one skin with an ink of its own, and that ink over each paint.
    static let flames: (skin: Int, inks: [UIColor]) = {
        let row = manifest["CAR_FLAMES"] as? [String: Any]
        return ((row?["skin"] as? NSNumber)?.intValue ?? -2,
                (row?["inks"] as? [String] ?? []).map { hex in
                    let rgb = Int(hex.dropFirst(), radix: 16) ?? 0
                    return UIColor(red: CGFloat(rgb >> 16 & 255) / 255, green: CGFloat(rgb >> 8 & 255) / 255,
                                   blue: CGFloat(rgb & 255) / 255, alpha: 1)
                })
    }()
}

/// The Pit Pass pictures, each decoded at twice the largest box it is drawn in
/// (points; the panel is 2x at 4K). The one reader of `pit-pass/`, so no screen
/// decodes a file at the size the web ships it.
///
/// Every answer is resizable and nil when the file is not staged, which a screen
/// draws as an empty slot.
enum PitArt {

    /// A car as its driver dressed it; `right` is a render of its own, so the race
    /// number still reads. `width` is the box it is drawn in: the stills are the
    /// largest pictures the boards hold, and a seat needs a fraction of one.
    static func car(_ look: CarLook, right: Bool = false, width: CGFloat = seatWidth) -> Image? {
        let key = "\(look.model)\(right ? "-right" : "") \(look.paint) \(look.skin) \(Int(width))" as NSString
        if let hit = cars.object(forKey: key) { return Image(uiImage: hit).resizable() }
        guard let picture = painted(look, "pit-pass/\(look.model)\(right ? "-right" : "")", width * 2) else { return nil }
        cars.setObject(picture, forKey: key)
        return Image(uiImage: picture).resizable()
    }

    /// Bounded, since a player may walk through every paint and skin there is.
    private static let cars: NSCache<NSString, UIImage> = {
        let cache = NSCache<NSString, UIImage>()
        cache.countLimit = 24
        return cache
    }()

    /// `public/shared/carArt.js`'s compose: a car in white paint, times a layer
    /// holding the driver's colour where the skin's mask lets it through and white
    /// elsewhere. The flames' ink lies under the colour, wherever there is paint.
    private static func painted(_ look: CarLook, _ still: String, _ pixels: CGFloat) -> UIImage? {
        func layer(_ name: String) -> UIImage? { StagedImage.decode("\(still).\(name).webp", maxPixels: pixels) }
        guard let body = layer(look.skin == 0 ? "own" : "body"),
              let mask = layer(look.skin < 0 ? "bare" : String(look.skin)) else { return nil }
        let format = UIGraphicsImageRendererFormat()
        format.scale = body.scale
        format.preferredRange = .standard
        let box = CGRect(origin: .zero, size: body.size)
        return UIGraphicsImageRenderer(size: body.size, format: format).image { context in
            UIColor.white.setFill()
            context.fill(box)
            if look.skin == CarLook.flames.skin, let ink = CarLook.flames.inks[safe: look.paint] {
                layer("bare")?.withTintColor(ink).draw(in: box)
            }
            mask.withTintColor(Tokens.uiCar(look.paint)).draw(in: box)
            body.draw(in: box, blendMode: .multiply, alpha: 1)
            body.draw(in: box, blendMode: .destinationIn, alpha: 1)
        }
    }

    /// The lobby seat's car, the size every smaller one shares.
    static let seatWidth: CGFloat = 238

    /// A cup's trophy on the lobby's shelf, by cup id.
    static func trophyShelf(_ id: String) -> Image? { image("pit-pass/tv/trophy-\(id).png", 128) }

    /// The same trophy beside the champion.
    static func trophyAward(_ id: String) -> Image? { image("pit-pass/tv/trophy-\(id).png", 492) }

    /// A track's miniature as the board's feature picture.
    static func trackFeature(_ id: String) -> Image? { image("pit-pass/tracks/\(id).webp", 1042) }

    /// A mask that takes the foreground style.
    static func glyph(_ name: String) -> Image? {
        image("pit-pass/tv/\(name).png", 192)?.renderingMode(.template)
    }

    /// The lockup with its tilt and margins baked in: a mark the spec gives as
    /// W wide before its rotation is this picture on the same centre, W / 0.966 wide.
    static var wordmark: Image? { image("brand/wordmark.png", wordmarkPixels) }
    private static let wordmarkPixels: CGFloat = 541

    /// The photo in the lobby's window until the scene has drawn.
    static var photo: Image? { image("pit-pass/riptide.webp", 1920) }

    /// Decode what the lobby's first body draws, off the main thread. From the app's
    /// `init`: boot then holds the main thread for longer than all of them take. ONE thread, or they slow that boot down.
    static func prewarm() {
        guard let root = Bundle.main.resourceURL?.appendingPathComponent("assets/pit-pass") else { return }
        DispatchQueue.global(qos: .userInitiated).async {
            func files(_ dir: String, _ prefix: String) -> [String] {
                let all = (try? FileManager.default.contentsOfDirectory(atPath: root.appendingPathComponent(dir).path)) ?? []
                return all.filter { $0.hasPrefix(prefix) }
            }
            _ = wordmark
            for file in files("tv", "trophy-") { _ = trophyShelf(String(file.dropFirst(7).dropLast(4))) }
        }
    }

    /// Let go of the boards' large pictures. The lobby's stay, its largest the wordmark.
    static func releaseBoards() { StagedImage.release(over: wordmarkPixels); cars.removeAllObjects() }

    private static func image(_ path: String, _ maxPixels: CGFloat) -> Image? {
        StagedImage.image(path, maxPixels: maxPixels)?.resizable().interpolation(.high)
    }
}
