import QuartzCore
import UIKit

/// The name tags over every other player's car in each cell: the tvOS half
/// of the web's `Stage._paintNameTags` and its `.name-tag` CSS, and the twin of
/// Android's `NameTags.kt`, method for method.
///
/// **THE ONE PER-FRAME CHROME, and it is not SwiftUI.** A tag rides a moving car,
/// so it moves on every presented frame; re-laying a SwiftUI tree at 60 Hz is the
/// churn `DisplayHost` exists to avoid. WHERE each tag goes is C++'s
/// (`ttp_display_name_tags_placed`, read by `DisplayHost` right after the frame it
/// describes); this decides nothing.
///
/// **A BADGE IS DRAWN ONCE, NOT PER FRAME.** Each car's badge and its pointer are
/// rasterized when its name or livery changes, and a frame only moves, scales and
/// fades pooled layers: Core Animation properties, no layout, no text shaping.
///
/// A SUBVIEW OF THE METAL SURFACE, which puts it under the SwiftUI cell chips:
/// they are the surface's siblings, above it in the ZStack. Nothing here syncs
/// with the Metal present; the update lands in the same main-thread tick as the
/// frame it was read off (user decision: simple, and never blocking the loop).
final class NameTagView: UIView {

    /// Floats per tag in `ttp_display_name_tags_placed`' answer (`ttp_display.h`).
    static let stride = 7
    /// The most tags a frame can hold: one cell per player, each naming every
    /// other player. From the protocol manifest's MAX_PLAYERS.
    let maxTags: Int

    /// `.name-tag`'s 1.41vw. Like the CSS, the CLOSEST size (C++'s scale 1), so the
    /// image is only ever scaled down.
    private static let fontSize: CGFloat = 27.07
    /// How far the badge's bottom edge stands above the projected point. The pointer
    /// hangs in the gap.
    private static let lift: CGFloat = 0.4 * fontSize
    private static let pointer = CGSize(width: 14, height: 7)
    /// Room around the badge for its shadow and the corners it leans out of its box.
    private static let margin: CGFloat = 12

    private struct TagImage {
        let name: String
        let colorIndex: Int
        let badge: CGImage
        let pointer: CGImage
        /// The badge's upright box: what C++ measures a tag's cover against.
        let box: CGSize
    }

    /// One shown tag: two sprites, because a badge slides sideways to stay inside its
    /// cell while its pointer stays on the car.
    private struct TagLayers {
        let badge = CALayer()
        let pointer = CALayer()
    }

    /// C++ writes into this directly (`DisplayHost`); `show` says how much of it is live.
    var tags: [Float]

    /// Slot i's car id, latched per scene build by `DisplayHost`.
    private var slots: [EngineIdentity] = []
    private var stickers: [EngineIdentity: TagImage] = [:]
    private var pool: [TagLayers] = []
    /// Which car each pooled layer's image is, so a frame swaps images only on a change.
    private var shown: [EngineIdentity?] = []
    private var visible = 0
    /// The slots' sticker sizes have moved since C++ was last told (`reportSizes`).
    private var sizesDirty = true

    override var bounds: CGRect {
        didSet { if bounds.size != oldValue.size { sizesDirty = true } }
    }

    init(frame: CGRect, maxPlayers: Int) {
        maxTags = maxPlayers * (maxPlayers - 1)
        tags = [Float](repeating: 0, count: maxTags * Self.stride)
        super.init(frame: frame)
        isUserInteractionEnabled = false
        backgroundColor = .clear
        autoresizingMask = [.flexibleWidth, .flexibleHeight]
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("NameTagView is created in code, by DisplayHost") }

    /// Who the field is: re-rasterizes only the stickers whose name or livery
    /// moved, and drops the ones whose car left. Called whenever the scene's cars
    /// change (a build, a rename), never per frame. Only a car with a cell can be
    /// named, so a CPU car gets no sticker.
    func setField(_ cars: [SceneCar]) {
        var next: [EngineIdentity: TagImage] = [:]
        for car in cars where car.cell {
            if let have = stickers[car.id], have.name == car.name, have.colorIndex == car.colorIndex {
                next[car.id] = have
            } else {
                next[car.id] = Self.draw(name: car.name, colorIndex: car.colorIndex)
            }
        }
        stickers = next
        shown = shown.map { _ in nil }  // a re-drawn sticker must reach its layer
        sizesDirty = true
    }

    /// The scene's slot order, off the built roster (`ttp_display_slot_ids_json`).
    func setSlots(_ ids: [EngineIdentity]) { slots = ids; sizesDirty = true }

    /// Hands each slot's sticker box to `report` as fractions of this view — the
    /// size C++ measures a tag's cover against (`ttp_display_name_tag_size`) —
    /// but only when a sticker, the slot order or the view moved. `DisplayHost`
    /// makes the call, as it makes every other.
    func reportSizes(_ report: (_ slot: Int, _ w: Float, _ h: Float, _ lift: Float) -> Void) {
        let w = bounds.width, h = bounds.height
        guard sizesDirty, w > 0, h > 0 else { return }
        sizesDirty = false
        for (slot, id) in slots.enumerated() {
            guard let s = stickers[id] else { continue }
            report(slot, Float(s.box.width / w), Float(s.box.height / h), Float(Self.lift / h))
        }
    }

    /// Place the `n` tags C++ just wrote into `tags`; 0 hides them all.
    func show(_ n: Int) {
        if n == 0 && visible == 0 { return }
        let w = bounds.width, h = bounds.height
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        var placed = 0
        for i in 0..<n where w > 0 && h > 0 {
            let o = i * Self.stride
            let slot = Int(tags[o + 1])
            guard slot >= 0, slot < slots.count, let s = stickers[slots[slot]] else { continue }
            let tag = placed < pool.count ? pool[placed] : grow()
            if shown[placed] != slots[slot] {
                // Both hang off the projected point, so it is each one's anchor.
                Self.dress(tag.badge, s.badge, CGSize(width: s.box.width + 2 * Self.margin,
                                                      height: s.box.height + 2 * Self.margin),
                           bottom: Self.lift - Self.margin)
                Self.dress(tag.pointer, s.pointer, Self.pointer, bottom: Self.lift - Self.pointer.height)
                shown[placed] = slots[slot]
            }
            let x = CGFloat(tags[o + 2]) * w, y = CGFloat(tags[o + 3]) * h
            let k = CGFloat(tags[o + 4])
            // The slide in whole points of the unscaled tag, as the web rounds it.
            let slide = (CGFloat(tags[o + 6]) * w / k).rounded() * k
            tag.badge.position = CGPoint(x: x + slide, y: y)
            tag.pointer.position = CGPoint(x: x, y: y)
            for layer in [tag.badge, tag.pointer] {
                layer.setAffineTransform(CGAffineTransform(scaleX: k, y: k))
                layer.opacity = tags[o + 5]
                if placed >= visible { layer.isHidden = false }
            }
            placed += 1
        }
        for j in placed..<max(placed, visible) {
            pool[j].badge.isHidden = true
            pool[j].pointer.isHidden = true
        }
        visible = placed
        CATransaction.commit()
    }

    private func grow() -> TagLayers {
        let tag = TagLayers()
        // In paint order: C++ lists a cell's tags far to near, so a later pair is a
        // nearer car and belongs on top.
        for l in [tag.badge, tag.pointer] {
            l.contentsScale = window?.screen.scale ?? UIScreen.main.scale
            l.isHidden = true
            layer.addSublayer(l)
        }
        pool.append(tag)
        shown.append(nil)
        return tag
    }

    /// `bottom`: how far the image's lower edge stands above the projected point.
    private static func dress(_ layer: CALayer, _ image: CGImage, _ size: CGSize, bottom: CGFloat) {
        layer.contents = image
        layer.bounds = CGRect(origin: .zero, size: size)
        layer.anchorPoint = CGPoint(x: 0.5, y: 1 + bottom / size.height)
    }

    /// `.name-tag`: the HUD plate's badge at the tag's size (`.driver-badge`, padding
    /// .28em .53em), with the one shadow on this screen, and the pointer under it.
    private static func draw(name: String, colorIndex: Int) -> TagImage {
        let em = fontSize
        let font = Fonts.uiPit(em, 1000)
        let cut = NSMutableParagraphStyle()
        cut.lineBreakMode = .byTruncatingTail
        let attrs: [NSAttributedString.Key: Any] = [
            .font: font, .foregroundColor: Tokens.pit.uiRole("badge-ink"), .paragraphStyle: cut
        ]
        let text = (name.isEmpty ? Copy.racer : name) as NSString
        let pad = CGSize(width: 0.53 * em, height: 0.28 * em)
        let textW = min(text.size(withAttributes: attrs).width, 11 * em - 2 * pad.width)
        let box = CGSize(width: textW + 2 * pad.width, height: em + 2 * pad.height)
        let fill = Tokens.pit.uiTint("driverFill", colorIndex)

        let format = UIGraphicsImageRendererFormat()
        format.scale = UIScreen.main.scale
        format.opaque = false
        let canvas = CGSize(width: box.width + 2 * margin, height: box.height + 2 * margin)
        let badge = UIGraphicsImageRenderer(size: canvas, format: format).image { ctx in
            let cg = ctx.cgContext
            cg.translateBy(x: canvas.width / 2, y: canvas.height / 2)
            cg.concatenate(CGAffineTransform(a: 1, b: 0, c: tan(-7 * .pi / 180), d: 1, tx: 0, ty: 0))
            cg.translateBy(x: -box.width / 2, y: -box.height / 2)
            cg.saveGState()
            cg.setShadow(offset: CGSize(width: 0, height: 0.1 * em), blur: 0.25 * em,
                         color: Tokens.pit.uiRole("tag-shadow").cgColor)
            fill.setFill()
            UIBezierPath(roundedRect: CGRect(origin: .zero, size: box), cornerRadius: 0.44 * em).fill()
            cg.restoreGState()
            // The baseline where `PitText` puts it.
            let ascent = (1.011 * em).rounded(), descent = (0.353 * em).rounded()
            let baseline = pad.height + ((em - ascent - descent) / 2).rounded(.down) + ascent
            text.draw(with: CGRect(x: pad.width, y: baseline - font.ascender,
                                   width: ceil(textW), height: font.lineHeight + 1),
                      options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine],
                      attributes: attrs, context: nil)
        }
        let tip = UIGraphicsImageRenderer(size: pointer, format: format).image { _ in
            let p = UIBezierPath()
            p.move(to: .zero)
            p.addLine(to: CGPoint(x: pointer.width, y: 0))
            p.addLine(to: CGPoint(x: pointer.width / 2, y: pointer.height))
            p.close()
            fill.setFill()
            p.fill()
        }
        return TagImage(name: name, colorIndex: colorIndex, badge: badge.cgImage!, pointer: tip.cgImage!,
                        box: box)
    }
}
