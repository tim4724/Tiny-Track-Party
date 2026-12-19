import SwiftUI

/// CSS `transform: skewX()` about the view's own centre, the way the browser
/// applies it: layout keeps the upright box. Negative degrees lean the top right.
struct Skew: GeometryEffect {
    let degrees: CGFloat

    func effectValue(size: CGSize) -> ProjectionTransform {
        let t = tan(degrees * .pi / 180)
        return ProjectionTransform(CGAffineTransform(a: 1, b: 0, c: t, d: 1,
                                                     tx: -t * size.height / 2, ty: 0))
    }
}

extension View {
    func skewX(_ degrees: CGFloat) -> some View { modifier(Skew(degrees: degrees)) }
}
