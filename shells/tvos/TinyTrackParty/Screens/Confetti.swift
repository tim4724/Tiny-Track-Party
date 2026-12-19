import SwiftUI
import UIKit

/// The podium's confetti, `celebrate()` in `raceOverlays.js` and `confetti-fall` in
/// `display.css`: 36 pieces falling down the two outer bands, never over the steps.
/// With Reduce Motion they are the web's still picture instead, `confetti.svg`.
///
/// Core Animation's once it is up: the podium stands until the host leaves, and
/// nothing on the main thread pays for that.
struct Confetti: UIViewRepresentable {

    func makeUIView(context: Context) -> Sky { Sky() }
    func updateUIView(_ view: Sky, context: Context) {}

    final class Sky: UIView {

        /// The web's `em`: 1 percent of the screen's width.
        private static let em: CGFloat = 19.2
        private static let screen = CGSize(width: 1920, height: 1080)

        init() {
            super.init(frame: .zero)
            isUserInteractionEnabled = false
            let pieces = UIAccessibility.isReduceMotionEnabled
                ? Self.still() : (0..<36).map(Self.piece)
            pieces.forEach(layer.addSublayer)
        }

        required init?(coder: NSCoder) { fatalError("not from a nib") }

        /// `confetti.svg` as the bake took it apart: a stroke a piece, in its own
        /// viewBox, 1280 wide.
        private static func still() -> [CALayer] {
            struct Stroke: Decodable {
                let x1, y1, x2, y2, width: CGFloat
                let rgb: [CGFloat]
            }
            guard let url = Bundle.main.url(forResource: "confetti", withExtension: "json",
                                            subdirectory: "assets/pit-pass/tv"),
                  let data = try? Data(contentsOf: url),
                  let strokes = try? JSONDecoder().decode([Stroke].self, from: data) else { return [] }
            let k = screen.width / 1280
            return strokes.map { s in
                let line = CGMutablePath()
                line.move(to: CGPoint(x: s.x1 * k, y: s.y1 * k))
                line.addLine(to: CGPoint(x: s.x2 * k, y: s.y2 * k))
                let piece = CAShapeLayer()
                piece.path = line
                piece.lineWidth = s.width * k
                piece.lineCap = .round
                piece.strokeColor = UIColor(red: s.rgb[0] / 255, green: s.rgb[1] / 255,
                                            blue: s.rgb[2] / 255, alpha: 1).cgColor
                return piece
            }
        }

        private static func piece(_ i: Int) -> CALayer {
            // The CSS counts its children from 1, and its later rules win.
            let n = i + 1
            let purple = n % 5 == 0
            let pit = Tokens.pit
            let colour = purple ? pit.uiRole("confetti-4") : n % 3 == 0 ? pit.uiRole("confetti-2")
                : n % 3 == 1 ? pit.uiRole("confetti-3") : pit.uiRole("confetti-1")

            let piece = CALayer()
            piece.bounds = CGRect(x: 0, y: 0, width: 0.64 * em, height: (purple ? 0.66 : 1.36) * em)
            piece.cornerRadius = purple ? 0.32 * em : 0.24 * em
            piece.backgroundColor = colour.cgColor
            let inset = CGFloat(2 + i * 13 % 25) / 100
            let left = (i % 2 == 1 ? inset : 1 - inset) * screen.width
            // Above the screen, which is where it would rest without its run.
            let start = CGPoint(x: left + piece.bounds.midX, y: -2 * em + piece.bounds.midY)
            piece.position = start

            let sway = (n % 2 == 0 ? -2.5 : 2.5) * em
            let fall = CAKeyframeAnimation(keyPath: "position")
            fall.values = [(0, 0), (sway, 0.26 * screen.height), (0, 0.52 * screen.height),
                           (sway, 0.78 * screen.height), (0, screen.height + 4 * em)]
                .map { NSValue(cgPoint: CGPoint(x: start.x + $0.0, y: start.y + $0.1)) }
            let turn = CABasicAnimation(keyPath: "transform.rotation.z")
            turn.fromValue = 0
            turn.toValue = 3 * CGFloat.pi
            let squeeze = CAKeyframeAnimation(keyPath: "transform.scale.x")
            squeeze.values = [1, 0.55, 1, 0.55, 1]

            let run = CAAnimationGroup()
            run.animations = [fall, turn, squeeze]
            run.duration = 5 + Double(i * 7 % 13) / 4
            run.repeatCount = .infinity
            // Already under way, so the sky is full on the first frame.
            run.timeOffset = (Double(i) * 2.37).truncatingRemainder(dividingBy: run.duration)
            // Or a trip through the background would drop it.
            run.isRemovedOnCompletion = false
            piece.add(run, forKey: "fall")
            return piece
        }
    }
}
