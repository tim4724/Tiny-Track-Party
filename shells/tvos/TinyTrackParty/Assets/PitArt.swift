import SwiftUI

/// The Pit Pass pictures, each decoded at twice the largest box it is drawn in
/// (points; the panel is 2x at 4K). The one reader of `pit-pass/`, so no screen
/// decodes a file at the size the web ships it.
///
/// Every answer is resizable and nil when the file is not staged, which a screen
/// draws as an empty slot.
enum PitArt {

    /// A car still by its staged path, `pit-pass/<model>.webp`, or
    /// `pit-pass/<model>-right.webp`: a render of its own, so the race number
    /// still reads. The path is the caller's because
    /// `tests/tvos-lobby-chrome.test.js` looks for it beside the model list.
    /// `width` is the box it is drawn in: the stills are the largest pictures the
    /// boards hold, and a seat needs a fraction of one.
    static func car(_ path: String, width: CGFloat = seatWidth) -> Image? { image(path, width * 2) }

    /// The lobby seat's car, the size every smaller one shares.
    static let seatWidth: CGFloat = 238

    /// A cup's miniature, by cup id.
    static func cup(_ id: String) -> Image? { image("pit-pass/\(id).webp", 256) }

    /// A cup's trophy on the lobby's shelf, by cup id.
    static func trophyShelf(_ id: String) -> Image? { image("pit-pass/tv/trophy-\(id).png", 128) }

    /// The same trophy beside the champion.
    static func trophyAward(_ id: String) -> Image? { image("pit-pass/tv/trophy-\(id).png", 492) }

    /// A track's miniature in the pick pill, by track id.
    static func trackPill(_ id: String) -> Image? { image("pit-pass/tracks/\(id).webp", 128) }

    /// The same miniature as the board's feature picture.
    static func trackFeature(_ id: String) -> Image? { image("pit-pass/tracks/\(id).webp", 1042) }

    /// `world-tour`, `random` or `endless`.
    static func mode(_ name: String) -> Image? { image("pit-pass/tv/\(name).png", 320) }

    /// `check`, `clock`, `crown`, `cube` or `next`, as a mask that takes the
    /// foreground style.
    static func glyph(_ name: String) -> Image? {
        image("pit-pass/tv/\(name).png", 192)?.renderingMode(.template)
    }

    /// The lockup with its tilt and margins baked in: a mark the spec gives as
    /// W wide before its rotation is this picture on the same centre, W / 0.966 wide.
    static var wordmark: Image? { image("brand/wordmark.png", wordmarkPixels) }
    private static let wordmarkPixels: CGFloat = 541

    /// The photo in the lobby's window until the scene has drawn.
    static var photo: Image? { image("pit-pass/riptide.webp", 1920) }

    /// Decode what the lobby's first body draws, and the cars its seats will, off the
    /// main thread. From the app's `init`: boot then holds the main thread for longer
    /// than all of them take. ONE thread, or they slow that boot down.
    static func prewarm() {
        guard let root = Bundle.main.resourceURL?.appendingPathComponent("assets/pit-pass") else { return }
        DispatchQueue.global(qos: .userInitiated).async {
            func files(_ dir: String, _ prefix: String) -> [String] {
                let all = (try? FileManager.default.contentsOfDirectory(atPath: root.appendingPathComponent(dir).path)) ?? []
                return all.filter { $0.hasPrefix(prefix) }
            }
            _ = wordmark
            for file in files("tv", "trophy-") { _ = trophyShelf(String(file.dropFirst(7).dropLast(4))) }
            for file in files("", "vehicle-") where !file.contains("-right") { _ = car("pit-pass/\(file)") }
        }
    }

    /// Let go of the boards' large pictures. The lobby's stay, its largest the wordmark.
    static func releaseBoards() { StagedImage.release(over: wordmarkPixels) }

    private static func image(_ path: String, _ maxPixels: CGFloat) -> Image? {
        StagedImage.image(path, maxPixels: maxPixels)?.resizable().interpolation(.high)
    }
}
