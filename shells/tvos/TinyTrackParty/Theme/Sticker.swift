import SwiftUI

/// The "Toy Box" component kit — `theme.css`'s `.card .btn .pill`, the
/// `.wordmark` lockup and the `.scene` paper stage, as SwiftUI.
///
/// The language is `theme.css`'s SIX ROLES, each meaning the same thing on the
/// phone, the web display and here, so what a thing looks like says what it
/// does: PAPER (white cards you read, `StickerCard`), FROST (every full-screen
/// layer, `Frost`), ACTION (the one solid colour button per screen), CHOICE
/// (white with a faint edge, everything else you press — the ghost
/// `StickerButton`), LABEL (a tinted pill, `StickerPill`) and GLASS (dark
/// readouts over the live 3D view, `Tokens.glass`). Everything is FLAT: no ink
/// outlines, no offset shadows, no ledges, and no tilt beyond the few the web's
/// own lockups carry (the wordmark, the champions label). Chrome is
/// red/green/blue/purple only; amber, pink, orange and cyan are liveries
/// (`Tokens.car`) and never chrome. Celebration is RED.
///
/// Build new screens out of these. Page code owns LAYOUT; this file owns
/// colour, type and surface — the same split the CSS keeps.
enum Sticker {

    static var radiusSmall: CGFloat { Tokens.radius("r-sm") }
    static var radius: CGFloat { Tokens.radius("r") }
    static var radiusLarge: CGFloat { Tokens.radius("r-lg") }

    /// A CHOICE's faint edge, `box-shadow: inset 0 0 0 2px var(--edge)`.
    static var edge: CGFloat { 2 }
    /// The picked choice's ring, `inset 0 0 0 3px`, and the focus ring's weight
    /// (`--focus-ring: 3px solid var(--blue)`).
    static var ring: CGFloat { 3 }

    /// The darkening ink a LABEL's text and a pick's ring are mixed toward
    /// (`color-mix(in srgb, var(--c) 78%, #1B1830)`). A literal in the CSS, not a
    /// `:root` token, so it is a literal here.
    static let labelInk = Color(red: 0x1B / 255.0, green: 0x18 / 255.0, blue: 0x30 / 255.0)

    /// How the web's pointer states map onto a TV.
    ///
    /// tvOS has no pointer, so `:hover` has no analogue and `:active` is not a
    /// state the user can dwell in. What replaces both is the FOCUS ENGINE:
    /// exactly one control on screen is focused, and the remote's click is a
    /// momentary press on that one. Focus is `:focus-visible`'s blue ring (an
    /// action) or the picked wash and ring (a choice), plus a LIFT that has no
    /// CSS ancestor: focus on a TV has to be legible from the sofa.
    static var focusScale: CGFloat { 1.06 }
    /// `transform: scale(0.96)` while pressed.
    static var pressScale: CGFloat { 0.96 }
}

// MARK: - Colour mixing

extension Color {
    /// `color-mix(in srgb, self <share>, other)`: a straight lerp on the ENCODED
    /// components, which is what `in srgb` means and what makes this reproduce
    /// the browser's answer (the same mix in linear light comes out darker).
    func mixed(_ share: Double, with other: Color) -> Color {
        var a = (r: CGFloat(0), g: CGFloat(0), b: CGFloat(0), al: CGFloat(0))
        var b = a
        UIColor(self).getRed(&a.r, green: &a.g, blue: &a.b, alpha: &a.al)
        UIColor(other).getRed(&b.r, green: &b.g, blue: &b.b, alpha: &b.al)
        let s = CGFloat(share)
        return Color(red: Double(a.r * s + b.r * (1 - s)),
                     green: Double(a.g * s + b.g * (1 - s)),
                     blue: Double(a.b * s + b.b * (1 - s)))
    }
}

// MARK: - Choice edge

extension Sticker {
    /// A CHOICE's faint edge, or the picked one's ring — the TV's pick is blue,
    /// mixed toward the label ink as the phone's tile ring is. Drawn INSIDE the
    /// shape's bounds: the CSS spells both as an inset box-shadow, which takes no
    /// layout, and `strokeBorder` is the same — it insets by half the line.
    static func choiceEdge<S: InsettableShape>(_ shape: S, picked: Bool) -> some View {
        shape.strokeBorder(picked ? Tokens.blue.mixed(0.82, with: labelInk) : Tokens.edge,
                           lineWidth: picked ? ring : edge)
    }
}

// MARK: - Card

/// `.card` — PAPER: the white panel everything you read sits on. Flat: no
/// outline, no shadow.
///
/// `theme.css`'s `.card` carries no padding on purpose (the page owns layout),
/// so the default here is this shell's rather than the design system's.
struct StickerCard<Content: View>: View {
    private let padding: CGFloat
    private let content: Content

    init(padding: CGFloat = 28, @ViewBuilder content: () -> Content) {
        self.padding = padding
        self.content = content()
    }

    var body: some View {
        content
            .padding(padding)
            .background(RoundedRectangle(cornerRadius: Sticker.radiusLarge, style: .continuous)
                .fill(Tokens.surface))
    }
}

// MARK: - Frost

/// FROST: every full-screen layer (pause, the display's link, the results
/// boards). The screen behind lightened, the content straight on it, never a
/// card on a scrim. The wash reaches the bezel; whatever stands on it stays
/// inside the safe area.
///
/// FLAT: no system material, because the system blurs the whole 4K picture again
/// for every new frame under one. `overLive` is the thicker wash, for the one
/// layer whose scene still draws (the results board).
struct Frost: View {
    var overLive = false

    var body: some View {
        Rectangle()
            .fill(overLive ? Tokens.frostFlat : Tokens.frost)
            .ignoresSafeArea()
            .allowsHitTesting(false)
    }
}

// MARK: - Button

/// `.btn` — an ACTION (a solid colour face, white type) or, as `ghost`, a
/// CHOICE (`.btn--ghost`: white, the faint edge, ink type). Driven by the focus
/// engine.
struct StickerButton: View {
    private let title: String
    private let style: StickerButtonStyle
    private let action: () -> Void

    /// - Parameter size: default 34, which is what the welcome board's CTA
    ///   resolves to on a 1920-wide web display (`clamp(22px, 2.6vw, 34px)`).
    ///   tvOS is always 1920x1080 POINTS whatever the box outputs (ledger 2.6),
    ///   so that number transfers unchanged.
    /// - Parameter ghost: the QUIET option beside an action. It exists because
    ///   the substitute was visibly not it: the pause board's second button was
    ///   once drawn as an INK-FILLED primary beside a green Continue, and a quiet
    ///   action drawn in the heaviest ink available reads as the louder one.
    init(_ title: String,
         tint: Color = Tokens.brand,
         size: CGFloat = 34,
         ghost: Bool = false,
         minWidth: CGFloat = 0,
         action: @escaping () -> Void) {
        self.title = title
        self.style = StickerButtonStyle(tint: tint, size: size, ghost: ghost, minWidth: minWidth)
        self.action = action
    }

    var body: some View {
        Button(action: action) { Text(title) }
            .buttonStyle(style)
            // THE SYSTEM FOCUS EFFECT IS OFF, and this is not a taste call.
            //
            // tvOS draws its own focus treatment UNDER a Button — a large rounded
            // slab sized to the button's layout frame, not to its drawn face. The
            // style already says everything about focus the design system wants
            // said, so the system slab is redundant AND it was the visible
            // defect: a dark rectangle spreading behind the button on every
            // screenshot this shell took.
            //
            // `fixedSize` is the other half. A Button on tvOS takes the width it
            // is offered, so inside a VStack the slab spanned the whole board.
            .focusEffectDisabled()
            .fixedSize()
    }
}

/// The face `StickerButton` draws, and the one a `NavigationLink` wears too:
/// tvOS restores focus onto a link when its page pops, which an
/// action-plus-state button does not get for free, so the info board's
/// Licenses link takes this style rather than forking the look.
struct StickerButtonStyle: ButtonStyle {
    var tint: Color = Tokens.brand
    var size: CGFloat = 34
    var ghost: Bool = false
    /// `.pause-card__btns .btn { min-width: 9em }` — a pair is one size.
    var minWidth: CGFloat = 0

    func makeBody(configuration: Configuration) -> some View {
        // The focus flag has to be read one level down: @Environment is only
        // resolved inside a View's body, and makeBody(configuration:) is not one.
        Face(configuration: configuration, style: self)
    }

    private struct Face: View {
        let configuration: StickerButtonStyle.Configuration
        let style: StickerButtonStyle

        @Environment(\.isFocused) private var isFocused

        var body: some View {
            let pressed = configuration.isPressed
            let shape = RoundedRectangle(cornerRadius: Sticker.radius, style: .continuous)
            // `.btn`'s padding is 0.85em 1.25em — em-relative, so it scales with
            // whatever size the caller picked.
            return configuration.label
                .font(Fonts.display(style.size, weight: .semibold))
                .foregroundStyle(style.ghost ? Tokens.ink : .white)
                .padding(.vertical, style.size * 0.85)
                .padding(.horizontal, style.size * 1.25)
                .frame(minWidth: style.minWidth)
                .background(shape.fill(face(pressed: pressed)))
                .overlay {
                    if style.ghost {
                        // A choice: the faint edge, turning into the pick's ring
                        // while focused — washed AND ringed, as a picked tile is.
                        Sticker.choiceEdge(shape, picked: isFocused)
                    } else if isFocused {
                        // An action: `.btn:focus-visible`'s blue ring, 4 out.
                        RoundedRectangle(cornerRadius: Sticker.radius + 7, style: .continuous)
                            .strokeBorder(Tokens.blue, lineWidth: Sticker.ring)
                            .padding(-7)
                    }
                }
                // A press DARKENS an action (`filter: brightness(0.9)`, which
                // multiplies where SwiftUI's adds) and washes a choice instead.
                .brightness(pressed && !style.ghost ? -0.08 : 0)
                .scaleEffect(pressed ? Sticker.pressScale : isFocused ? Sticker.focusScale : 1)
                // Down instantly, back up over `--press-up`; focus gets a touch
                // longer so the lift reads as movement rather than a jump.
                .animation(pressed ? nil : .easeOut(duration: 0.05), value: pressed)
                .animation(.easeOut(duration: 0.12), value: isFocused)
        }

        private func face(pressed: Bool) -> Color {
            guard style.ghost else { return style.tint }
            return pressed ? Tokens.press : isFocused ? Tokens.pick : Tokens.surface
        }
    }
}

// MARK: - Pill

/// `.pill` — a LABEL: uppercase caps in a colour on a pale tint of it. Never a
/// solid fill, so it never reads as something to press.
///
/// The uppercasing is `text-transform: uppercase` in the CSS, i.e. a look
/// decision applied at render, not something baked into the data.
struct StickerPill: View {
    private let text: String
    private let tint: Color
    private let size: CGFloat

    /// - Parameter tint: `--c`, `--ink-2` by default as in the CSS.
    /// - Parameter size: default 18. The web pill is 0.7rem (~11px) — the one
    ///   place a straight transfer would be unreadable across a room, so this is
    ///   the kit's largest deliberate departure from the CSS.
    init(_ text: String, tint: Color = Tokens.ink2, size: CGFloat = 18) {
        self.text = text
        self.tint = tint
        self.size = size
    }

    var body: some View {
        Text(text.uppercased())
            .font(Fonts.display(size, weight: .bold))
            .tracking(size * 0.1)          // letter-spacing: 0.1em
            .foregroundStyle(tint.mixed(0.78, with: Sticker.labelInk))
            .padding(.top, size * 0.32)
            .padding(.bottom, size * 0.38)
            .padding(.horizontal, size * 0.95)
            .background(Capsule().fill(tint.mixed(0.20, with: .white)))
    }
}

// MARK: - Wordmark

/// The ONE lockup: "TINY TRACK" in ink over a red "PARTY!" tipped against it.
/// Never a row of pills, never plain text. Flat, like everything else: the
/// sticker look's white die-cut edge is gone from the web's `.wordmark`, so it
/// is gone here.
struct Wordmark: View {
    private let size: CGFloat

    /// - Parameter size: default 130, the poster scale a 1920-wide web display
    ///   clamps `.welcome__wordmark` to. The lobby ticket's masthead is 38.
    init(size: CGFloat = 130) {
        self.size = size
    }

    var body: some View {
        VStack(spacing: 0) {
            line(Copy.wordmarkLine1, size, Tokens.ink)
            // `.wordmark .l2 { font-size: 1.24em; rotate: -3deg }` — PARTY! is
            // the louder half, and the only half that leans.
            line(Copy.wordmarkLine2, size * 1.24, Tokens.red)
                .rotationEffect(.degrees(-3))
        }
        .accessibilityElement()
        .accessibilityLabel("\(Copy.wordmarkLine1) \(Copy.wordmarkLine2)")
    }

    /// `line-height: 0.98` on a display face, which SwiftUI has no direct knob
    /// for: a Text given a height shorter than its natural line box still draws
    /// the glyphs in full and simply overhangs, which is exactly what a
    /// sub-1.0 line-height does in CSS.
    private func line(_ text: String, _ pt: CGFloat, _ color: Color) -> some View {
        Text(text)
            .font(Fonts.display(pt, weight: .bold))
            .tracking(pt * 0.01)               // letter-spacing: 0.01em
            .foregroundStyle(color)
            .fixedSize(horizontal: true, vertical: false)
            .frame(height: pt * 0.98)
    }
}

// MARK: - Paper stage

/// The full-screen backdrop that boards sit on: `theme.css`'s `.scene` — a pale
/// sky, two rolling hills, three soft clouds, a flat grass band. Decorative
/// only; it never takes focus and never eats a remote press.
///
/// **WHERE THIS MAY GO.** Paper backgrounds are for FULL-SCREEN BOARDS only —
/// the info and license boards, and the lobby before a track is picked. Chrome
/// that floats over the live 3D view floats BARE: no paper, no panel behind it.
/// And nothing inside the 3D scene is ever outlined or toon-shaded, which is the
/// same rule seen from the other side.
///
/// (There is no sun. It was yellow, and yellow is vetoed in chrome.)
struct PaperStage<Content: View>: View {
    private let content: Content

    init(@ViewBuilder content: () -> Content) {
        self.content = content()
    }

    var body: some View {
        ZStack {
            GeometryReader { geo in backdrop(geo.size) }
                .ignoresSafeArea()
                .allowsHitTesting(false)
                .accessibilityHidden(true)
            content
        }
        // The ShapeStyle overload, which ignores every safe-area edge by
        // default — the paper has to reach the bezel.
        .background(Tokens.paper)
    }

    // The sky's three stops and the two hill greens are authored inline in
    // `theme.css`'s `.scene__sky` rules rather than as `:root` tokens, and the
    // bake only carries `:root` — so they are literals here for the same reason
    // they are literals there: they are stage scenery, not the design system.
    private static func hex(_ rgb: UInt32) -> Color {
        Color(red: Double((rgb >> 16) & 0xFF) / 255, green: Double((rgb >> 8) & 0xFF) / 255,
              blue: Double(rgb & 0xFF) / 255)
    }

    private func backdrop(_ s: CGSize) -> some View {
        let w = s.width, h = s.height
        return ZStack(alignment: .topLeading) {
            // `linear-gradient(180deg, #CFE7F7 0%, #EAF4FB 55%, #F3F8FC 100%)`.
            LinearGradient(stops: [.init(color: Self.hex(0xCFE7F7), location: 0),
                                   .init(color: Self.hex(0xEAF4FB), location: 0.55),
                                   .init(color: Self.hex(0xF3F8FC), location: 1)],
                           startPoint: .top, endPoint: .bottom)
                .frame(width: w, height: h)

            // Rolling hills peeking over the grass band.
            hill(color: Self.hex(0xBFE3A6),
                 w: 0.74 * w, h: 0.30 * h, x: -0.16 * w, y: h - 0.11 * h - 0.30 * h)
            hill(color: Self.hex(0xA9D98C),
                 w: 0.82 * w, h: 0.36 * h, x: w + 0.20 * w - 0.82 * w, y: h - 0.09 * h - 0.36 * h)

            // Clouds, at the sizes and positions the CSS gives in px. Those px
            // are authored against a ~1920-wide display and tvOS is always
            // 1920x1080 POINTS, so they transfer 1:1 (ledger 2.6). Positioned
            // clear of the lobby's rails: the ticket on the left, the cup slot
            // on the right.
            cloud(w: 150, h: 42, x: 0.34 * w, y: 0.09 * h, rotation: -2,
                  humps: [Hump(size: 62, x: 24, y: -26), Hump(size: 46, x: 82, y: -16)])
            cloud(w: 104, h: 30, x: w - 0.23 * w - 104, y: 0.20 * h, rotation: 2,
                  humps: [Hump(size: 44, x: 18, y: -18), Hump(size: 34, x: 54, y: -11)])
            cloud(w: 84, h: 26, x: w - 0.09 * w - 84, y: 0.36 * h, rotation: -2,
                  humps: [Hump(size: 36, x: 14, y: -15), Hump(size: 28, x: 44, y: -9)])

            // The grass band bleeds 2% past each edge so its rounded top never
            // shows a corner.
            GrassBand(width: 1.04 * w, height: 0.24 * h)
                .foregroundStyle(Tokens.grass)
                .offset(x: -0.02 * w, y: 0.76 * h)
        }
    }

    private func hill(color: Color, w: CGFloat, h: CGFloat, x: CGFloat, y: CGFloat) -> some View {
        Ellipse().fill(color).frame(width: w, height: h).offset(x: x, y: y)
    }

    private struct Hump: Identifiable {
        let size: CGFloat
        let x: CGFloat
        let y: CGFloat
        var id: CGFloat { x }
    }

    /// A soft white pill with two circle humps, no outline: scenery, not chrome.
    ///
    /// The humps are masked to their top 60% (`clip-path: inset(0 0 40% 0)`) so
    /// their cut edge hides inside the pill's white body. `#fff`, not
    /// `--surface`: the CSS scene rules write the literal, because a cloud is
    /// scenery rather than a paper surface.
    private func cloud(w: CGFloat, h: CGFloat, x: CGFloat, y: CGFloat,
                       rotation: Double, humps: [Hump]) -> some View {
        Capsule()
            .fill(Color.white)
            .frame(width: w, height: h)
            .overlay(alignment: .topLeading) {
                ZStack(alignment: .topLeading) {
                    ForEach(humps) { hump in
                        Circle()
                            .fill(Color.white)
                            .frame(width: hump.size, height: hump.size)
                            .mask(alignment: .top) { Rectangle().frame(height: hump.size * 0.6) }
                            .offset(x: hump.x, y: hump.y)
                    }
                }
            }
            .rotationEffect(.degrees(rotation))
            .offset(x: x, y: y)
    }
}

/// `border-radius: 50% 50% 0 0 / 22% 22% 0 0` — a flat band with a gently
/// rounded top and square bottom corners.
///
/// Both top corners have rx = 50% of the width, so the two quarter-ellipses meet
/// in the middle and the entire top edge is ONE half-ellipse of height 22%.
/// Drawn as an ellipse and a rectangle that OVERLAP by that height rather than
/// as one Bezier-approximated path: same fill, no seam, no curve to get wrong.
private struct GrassBand: View {
    let width: CGFloat
    let height: CGFloat

    var body: some View {
        let ry = height * 0.22
        return ZStack(alignment: .top) {
            Ellipse().frame(width: width, height: ry * 2)
            Rectangle().frame(width: width, height: max(0, height - ry)).offset(y: ry)
        }
        .frame(width: width, height: height, alignment: .top)
    }
}

// MARK: - Pit Pass

// The kit the Pit Pass screens are built from, beside the Toy Box one above until
// the last screen has moved. Same names as the Android kit (`Sticker.kt`).
// Colours are `Tokens.pit`; sizes are the web's px at 1920 wide, which are points
// here. Corners are `.circular`: CSS arcs, not Apple's continuous curve.

/// One line of Pit Pass type in a CSS line box `size * line` high, the baseline
/// where the browser puts it. Ellipsis when the width runs out.
/// Figures need nothing extra: Nunito's are all one width.
struct PitText: View {
    private let text: String
    private let size: CGFloat
    private let weight: Int
    private let tracking: CGFloat
    private let line: CGFloat?
    private let color: Color
    @Environment(\.displayScale) private var displayScale

    /// - Parameter weight: the CSS `font-weight`, snapped by `Fonts.pit`.
    /// - Parameter tracking: in points, not em.
    /// - Parameter line: the CSS `line-height`; nil is `normal`.
    init(_ text: String, size: CGFloat, weight: Int, tracking: CGFloat = 0,
         line: CGFloat? = 1, color: Color = Tokens.pit.ink) {
        self.text = text
        self.size = size
        self.weight = weight
        self.tracking = tracking
        self.line = line
        self.color = color
    }

    var body: some View {
        Text(text)
            .font(Fonts.pit(size, weight))
            .tracking(tracking)
            .foregroundStyle(color)
            .lineLimit(1)
            .fixedSize(horizontal: false, vertical: true)
            // SwiftUI rounds a text's width up to a whole pixel and CSS does not:
            // off with the average, or a row of them drifts.
            .padding(.trailing, -0.5 / displayScale)
            .offset(y: halfLeading)
            .frame(height: box, alignment: .top)
    }

    /// Nunito's ascent and descent, which Chrome rounds before it uses them.
    private var glyphs: CGFloat { (1.011 * size).rounded() + (0.353 * size).rounded() }
    private var box: CGFloat { line.map { size * $0 } ?? glyphs }
    /// And it floors what is left over, so a centred line sits up to a pixel lower.
    private var halfLeading: CGFloat { ((box - glyphs) / 2).rounded(.down) }
}

/// What the remote points at: red, 4 wide, 4 clear of the control and following
/// its corner. `inset` is the form for a row inside a scroll clip, which would cut
/// the outer one. Drawn as an overlay; focus never scales anything.
struct FocusRing: View {
    let radius: CGFloat
    var inset = false

    var body: some View {
        RoundedRectangle(cornerRadius: inset ? radius : radius + 8, style: .circular)
            .strokeBorder(Tokens.pit.red, lineWidth: inset ? 3 : 4)
            .padding(inset ? 0 : -8)
            .allowsHitTesting(false)
    }
}

/// `.pit-pass .btn`.
struct PitButton: View {
    enum Kind {
        /// The one solid green button on a screen.
        case action
        /// Everything else to press: white, the hairline, ink type.
        case choice
        /// `Next race`: pale green, with `PitFill` growing under the label.
        case held
    }

    private let title: String
    private let style: PitButtonStyle
    private let action: () -> Void

    /// - Parameter deadline: `PitFill`'s, for a `.held` button.
    init(_ title: String, _ kind: Kind, size: CGFloat, width: CGFloat, height: CGFloat,
         deadline: Double? = nil, action: @escaping () -> Void) {
        self.title = title
        self.style = PitButtonStyle(kind: kind, size: size, width: width, height: height,
                                    deadline: deadline)
        self.action = action
    }

    var body: some View {
        Button(action: action) { Text(title) }
            .buttonStyle(style)
            // Both for the reasons `StickerButton` states.
            .focusEffectDisabled()
            .fixedSize()
    }
}

/// `PitButton`'s face, for a `NavigationLink` to wear too.
struct PitButtonStyle: ButtonStyle {
    let kind: PitButton.Kind
    let size: CGFloat
    let width: CGFloat
    let height: CGFloat
    var deadline: Double?

    func makeBody(configuration: Configuration) -> some View {
        // One level down, because @Environment resolves only inside a View's body.
        Face(configuration: configuration, style: self)
    }

    private struct Face: View {
        let configuration: PitButtonStyle.Configuration
        let style: PitButtonStyle

        @Environment(\.isFocused) private var isFocused

        var body: some View {
            let pressed = configuration.isPressed
            let choice = style.kind == .choice
            let shape = RoundedRectangle(cornerRadius: 22, style: .circular)
            configuration.label
                .font(Fonts.pit(style.size, 1000))
                .tracking(style.size * -0.025)
                .foregroundStyle(!choice ? Tokens.pit.role("action-ink")
                                 : isFocused ? Tokens.pit.turnInk : Tokens.pit.ink)
                .frame(width: style.width, height: style.height)
                .background {
                    switch style.kind {
                    case .action: shape.fill(Tokens.pit.green)
                    case .choice: shape.fill(isFocused ? Tokens.pit.sky : .white)
                    case .held:
                        Tokens.pit.role("held-action")
                            .overlay { PitFill(deadline: style.deadline) }
                            .clipShape(shape)
                    }
                }
                .overlay { if choice { shape.strokeBorder(Tokens.pit.hairline, lineWidth: 2) } }
                // `filter: brightness(0.9)`, which multiplies.
                .colorMultiply(pressed && !choice ? Color(white: 0.9) : .white)
                .overlay { if isFocused { FocusRing(radius: 22) } }
                .scaleEffect(pressed ? 0.96 : 1)
                // Down at once, back over 50 ms.
                .animation(pressed ? nil : .easeOut(duration: 0.05), value: pressed)
        }
    }
}

/// The green that fills `Next race` from the left and is full at `deadline`, in
/// epoch ms as `arm-intermission` hands it; nil is empty. It starts from empty
/// when the deadline is first given, which is the settle.
///
/// One Core Animation run, so it keeps moving while the next circuit's build
/// blocks the main thread under the board.
struct PitFill: UIViewRepresentable {
    let deadline: Double?

    func makeUIView(context: Context) -> Bar { Bar() }
    func updateUIView(_ bar: Bar, context: Context) { bar.run(to: deadline) }

    final class Bar: UIView {
        private let fill = CALayer()
        private var deadline: Double?

        init() {
            super.init(frame: .zero)
            isUserInteractionEnabled = false
            fill.backgroundColor = Tokens.pit.uiRole("green").cgColor
            fill.anchorPoint = .zero
            fill.setValue(0, forKeyPath: "transform.scale.x")
            layer.addSublayer(fill)
        }

        required init?(coder: NSCoder) { fatalError("not from a nib") }

        override func layoutSubviews() {
            super.layoutSubviews()
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            fill.bounds = bounds
            CATransaction.commit()
        }

        func run(to deadline: Double?) {
            guard deadline != self.deadline else { return }
            self.deadline = deadline
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            fill.setValue(deadline == nil ? 0 : 1, forKeyPath: "transform.scale.x")
            CATransaction.commit()
            fill.removeAllAnimations()
            let left = (deadline ?? 0) / 1000 - Date().timeIntervalSince1970
            guard left > 0 else { return }
            let grow = CABasicAnimation(keyPath: "transform.scale.x")
            grow.fromValue = 0
            grow.toValue = 1
            grow.duration = left
            // Or a trip through the background would drop it and show it full.
            grow.isRemovedOnCompletion = false
            fill.add(grow, forKey: "grow")
        }
    }
}

/// The pause and link overlays' ground (`.pause-card`, `.link-card`): a light wash
/// over the screen behind and an opaque leaning band down the middle, checks across
/// its top, the content in one centred column. Flat, and it cuts in and out.
struct PitBand<Content: View>: View {
    private let content: Content

    init(@ViewBuilder content: () -> Content) { self.content = content() }

    private static var width: CGFloat { 921.6 }
    private static var edge: CGFloat { 12.1 }
    /// One square of the checks, two rows of them.
    private static var check: CGFloat { 30.72 }

    var body: some View {
        ZStack {
            ZStack(alignment: .top) {
                HStack(spacing: 0) {
                    Tokens.pit.red.frame(width: Self.edge)
                    Tokens.pit.paper
                    Tokens.pit.role("edge-pale").frame(width: Self.edge)
                }
                Checks()
                    .fill(Tokens.pit.role("checks-ink"))
                    .frame(height: Self.check * 2)
                    .padding(.horizontal, Self.edge)
            }
            .frame(width: Self.width)
            .skewX(-8)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Tokens.pit.role("wash"))
            .ignoresSafeArea()
            .allowsHitTesting(false)

            VStack(spacing: 29.8) { content }
        }
    }

    private struct Checks: Shape {
        func path(in rect: CGRect) -> Path {
            var path = Path()
            for column in 0...Int(rect.width / check) {
                let square = CGRect(x: CGFloat(column) * check, y: column % 2 == 1 ? 0 : check,
                                    width: check, height: check)
                path.addRect(square.intersection(rect))
            }
            return path
        }
    }
}

// MARK: - Pit Pass glyphs

// Drawn, because Nunito has no infinity, pause or star and a system fallback
// differs per platform. Each is a Shape that takes a fill.

private extension CGRect {
    /// The web's 24-unit viewBox, contained and centred.
    func viewBox(_ path: Path) -> Path {
        let k = min(width, height) / 24
        return path.applying(CGAffineTransform(translationX: midX - 12 * k, y: midY - 12 * k)
            .scaledBy(x: k, y: k))
    }
}

/// `starRow`'s star (`trackPicker.js`).
struct PitStar: Shape {
    func path(in rect: CGRect) -> Path {
        var p = Path()
        p.addLines([CGPoint(x: 12, y: 2.6), CGPoint(x: 14.8, y: 8.5), CGPoint(x: 21.1, y: 9.3),
                    CGPoint(x: 16.5, y: 13.7), CGPoint(x: 17.7, y: 20), CGPoint(x: 12, y: 17),
                    CGPoint(x: 6.3, y: 20), CGPoint(x: 7.5, y: 13.7), CGPoint(x: 2.9, y: 9.3),
                    CGPoint(x: 9.2, y: 8.5)])
        p.closeSubpath()
        return rect.viewBox(p)
    }
}

/// `lockGlyph` (`trackPicker.js`).
struct PitLock: Shape {
    func path(in rect: CGRect) -> Path {
        var shackle = Path()
        shackle.move(to: CGPoint(x: 7, y: 11))
        shackle.addLine(to: CGPoint(x: 7, y: 8))
        shackle.addArc(center: CGPoint(x: 12, y: 8), radius: 5,
                       startAngle: .degrees(180), endAngle: .degrees(0), clockwise: false)
        shackle.addLine(to: CGPoint(x: 17, y: 11))
        let body = RoundedRectangle(cornerRadius: 2.6, style: .circular)
            .path(in: CGRect(x: 5, y: 10.5, width: 14, height: 10.5))
        // A union: the two wind opposite ways, so one path of both has holes
        // where they overlap.
        return rect.viewBox(shackle.strokedPath(StrokeStyle(lineWidth: 2.6, lineCap: .round))
            .union(body))
    }
}

/// The two bars on the pause tile, filling the rect.
struct PitPauseBars: Shape {
    func path(in rect: CGRect) -> Path {
        let bar = rect.width * 0.41
        var p = Path()
        p.addRect(CGRect(x: rect.minX, y: rect.minY, width: bar, height: rect.height))
        p.addRect(CGRect(x: rect.maxX - bar, y: rect.minY, width: bar, height: rect.height))
        return p
    }
}

/// The Endless chip's glyph, in the web's em box.
struct PitInfinity: Shape {
    func path(in rect: CGRect) -> Path {
        var p = Path()
        p.move(to: CGPoint(x: 12, y: 12))
        p.addCurve(to: CGPoint(x: 17.1, y: 8.5),
                   control1: CGPoint(x: 13.9, y: 9.7), control2: CGPoint(x: 15.2, y: 8.5))
        p.addArc(center: CGPoint(x: 17.1, y: 12), radius: 3.5,
                 startAngle: .degrees(-90), endAngle: .degrees(90), clockwise: false)
        p.addCurve(to: CGPoint(x: 6.9, y: 8.5),
                   control1: CGPoint(x: 13.2, y: 15.5), control2: CGPoint(x: 10.8, y: 8.5))
        p.addArc(center: CGPoint(x: 6.9, y: 12), radius: 3.5,
                 startAngle: .degrees(-90), endAngle: .degrees(90), clockwise: true)
        p.addCurve(to: CGPoint(x: 12, y: 12),
                   control1: CGPoint(x: 8.8, y: 15.5), control2: CGPoint(x: 10.1, y: 14.3))
        p.closeSubpath()
        return rect.viewBox(p.strokedPath(StrokeStyle(lineWidth: 3.8, lineJoin: .round)))
    }
}

/// An open seat's plus, filling the rect: the proportions of Nunito's own.
struct PitPlus: Shape {
    func path(in rect: CGRect) -> Path {
        let arm = min(rect.width, rect.height) * 0.24
        var p = Path()
        p.move(to: CGPoint(x: rect.minX + arm / 2, y: rect.midY))
        p.addLine(to: CGPoint(x: rect.maxX - arm / 2, y: rect.midY))
        p.move(to: CGPoint(x: rect.midX, y: rect.minY + arm / 2))
        p.addLine(to: CGPoint(x: rect.midX, y: rect.maxY - arm / 2))
        return p.strokedPath(StrokeStyle(lineWidth: arm, lineCap: .round))
    }
}

/// A CSS `dashed` border inside the rect: dashes two widths long and about one
/// apart, fitted so the run closes. `radius` of half the side is the open seat's
/// ring; the empty item slot is a rounded square.
struct PitDashedRing: Shape {
    let radius: CGFloat
    var lineWidth: CGFloat = 3

    func path(in rect: CGRect) -> Path {
        let box = rect.insetBy(dx: lineWidth / 2, dy: lineWidth / 2)
        let r = min(radius - lineWidth / 2, box.width / 2, box.height / 2)
        let length = 2 * (box.width + box.height) - (8 - 2 * .pi) * r
        let pitch = length / (length / (3 * lineWidth)).rounded()
        return RoundedRectangle(cornerRadius: r, style: .circular).path(in: box)
            .strokedPath(StrokeStyle(lineWidth: lineWidth,
                                     dash: [2 * lineWidth, pitch - 2 * lineWidth]))
    }
}
