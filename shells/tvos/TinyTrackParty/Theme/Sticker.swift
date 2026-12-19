import SwiftUI

// The kit the Pit Pass screens are built from. Same names as the Android kit
// (`Sticker.kt`). Page code owns LAYOUT; this file owns colour, type and surface.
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
        /// The one solid navy button on a screen.
        case action
        /// Everything else to press: white, the hairline, ink type.
        case choice
        /// `Next race`: pale green, with `PitFill` growing under the label.
        case held
        /// What throws something away.
        case danger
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
            // THE SYSTEM FOCUS EFFECT IS OFF: tvOS draws its own UNDER a Button, a
            // dark slab sized to the layout frame and not to the drawn face. And a
            // Button takes the width it is offered, hence `fixedSize`.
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
                .foregroundStyle(ink)
                .frame(width: style.width, height: style.height)
                .background {
                    switch style.kind {
                    case .action: shape.fill(Tokens.pit.ink)
                    case .choice: shape.fill(isFocused ? Tokens.pit.sky : .white)
                    case .held:
                        Tokens.pit.role("held-action")
                            .overlay { PitFill(deadline: style.deadline) }
                            .clipShape(shape)
                    case .danger: shape.fill(Tokens.pit.role("danger"))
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

        private var ink: Color {
            switch style.kind {
            case .action: .white
            case .choice: isFocused ? Tokens.pit.turnInk : Tokens.pit.ink
            case .held: Tokens.pit.role("action-ink")
            case .danger: Tokens.pit.role("brake-ink")
            }
        }
    }
}

/// The green that fills `Next race` from the left and is full at `deadline`, in
/// epoch ms as `arm-intermission` hands it; nil is empty. It starts from empty
/// when the deadline is first given, which is the settle. With Reduce Motion it
/// goes in six steps, as on the web.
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
            let grow = CAKeyframeAnimation(keyPath: "transform.scale.x")
            if UIAccessibility.isReduceMotionEnabled {
                grow.calculationMode = .discrete
                grow.values = (0..<6).map { Double($0) / 6 }
                grow.keyTimes = (0...6).map { NSNumber(value: Double($0) / 6) }
            } else {
                grow.values = [0, 1]
            }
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
