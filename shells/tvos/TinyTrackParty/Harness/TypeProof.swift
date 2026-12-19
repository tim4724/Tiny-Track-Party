import SwiftUI
import UIKit

/// HARNESS ONLY, the `type-proof` card: the web page's lines through `PitText`, to
/// hold this platform's text metrics against the browser's.
struct TypeProof: View {

    private struct Line {
        let text: String
        let size: CGFloat
        let weight: Int
        let tracking: CGFloat
        let left: CGFloat
        let top: CGFloat

        init(_ text: String, _ size: CGFloat, _ weight: Int, _ tracking: CGFloat,
             _ left: CGFloat, _ top: CGFloat) {
            self.text = text
            self.size = size
            self.weight = weight
            self.tracking = tracking
            self.left = left
            self.top = top
        }
    }

    /// The web's table, line for line: `LINES` in `public/gallery-type-proof.js`.
    private static let lines = [
        Line("AVA WINS!", 102.1, 1000, -5.1, 96, 60),
        Line("PAUSED", 86, 1000, -4.3, 96, 200),
        Line("5th", 50, 1000, -2.5, 96, 330),
        Line("TEST", 47.6, 1000, 3.81, 96, 430),
        Line("Maximiliane-Rose", 37.8, 960, -1.13, 96, 530),
        Line("1234567890s", 36.7, 960, 0, 96, 620),
        Line("Scan with your phone", 30.7, 960, -1.23, 96, 710),
        Line("BEACH CUP · RACE 2 OF 4", 26.3, 950, 2.37, 96, 800),
        Line("Backyard", 27.5, 930, -0.69, 1000, 80),
        Line("Players", 28, 900, 0, 1000, 180),
        Line("Attempt 3 of 5", 36.1, 830, 0, 1000, 280),
        Line("tinytrack.paperballoon.games/", 23.8, 820, -0.83, 1000, 390),
        Line("28.4s", 22.4, 800, 0, 1000, 490),
        Line("Beach Cup", 28, 750, 0, 1000, 590),
        Line("FINISHED", 20, 700, 3.2, 1000, 700)
    ]

    var body: some View {
        ZStack(alignment: .topLeading) {
            Tokens.pit.paper
            ForEach(Self.lines, id: \.text) { l in
                PitText(l.text, size: l.size, weight: l.weight, tracking: l.tracking)
                    .fixedSize()
                    .offset(x: l.left, y: l.top)
            }
        }
        .ignoresSafeArea()
    }

    /// Over the whole screen, so no board has to know of it.
    @MainActor
    static func show() {
        guard let root = UIApplication.shared.connectedScenes
            .compactMap({ ($0 as? UIWindowScene)?.keyWindow?.rootViewController }).first else { return }
        let proof = UIHostingController(rootView: TypeProof())
        proof.view.frame = root.view.bounds
        root.addChild(proof)
        root.view.addSubview(proof.view)
        proof.didMove(toParent: root)
    }
}
