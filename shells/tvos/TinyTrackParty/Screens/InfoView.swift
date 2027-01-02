import SwiftUI

/// The info board: privacy, imprint and the way into the license list.
///
/// **THE TV IS NOT WHERE ANY OF THIS IS READ.** Privacy and imprint are
/// paperballoon.games pages shared by every game on the launcher (they are not this
/// game's, and duplicating either here would be a second copy of a legal text
/// that has to stay correct), and an Apple TV has no browser to open them in.
/// So the board does what the lobby ticket already does with the join link: it
/// puts the URL up as a QR for the phone the player is holding, and
/// prints it underneath for anyone typing it.
///
/// Reached only from the lobby's ⓘ, and only by the remote — no phone can push
/// this board, and nothing in the game pushes it either. The Menu button pops
/// it, which is `NavigationStack`'s own behaviour and the platform's idiom, so
/// there is no on-screen back hint: what Menu is called differs across remote
/// generations, and naming it would be wrong for half the room.
///
/// The licenses list beneath it is the one part that IS meant to be read on the
/// screen, because it is the credit the licenses actually oblige us to show —
/// see `LicensesView`.
@MainActor
struct InfoView: View {

    var body: some View {
        VStack(spacing: 0) {
            LegalHeader(title: Copy.info)
            Spacer()
            HStack(spacing: 140) {
                LegalCode(title: Copy.privacy, url: Copy.legalPage(Legal.privacyURL, de: Legal.privacyURLDe))
                LegalCode(title: Copy.imprint, url: Copy.legalPage(Legal.imprintURL, de: Legal.imprintURLDe))
            }
            // The ONE focusable thing on this board, so the focus engine seats
            // the remote here on arrival with nothing to arbitrate.
            NavigationLink(value: GameState.InfoRoute.licenses) {
                Text(Copy.licenses)
            }
            .buttonStyle(PitButtonStyle(kind: .choice, size: 33.4, width: 300.7, height: 97.5))
            // Both for the reasons `PitButton` states.
            .focusEffectDisabled()
            .fixedSize()
            .accessibilityIdentifier("licenses-link")
            .padding(.top, 64)
            Spacer()
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .overlay(alignment: .bottomTrailing) { version }
        .background(Tokens.pit.paper)
    }

    /// The shipping version, as the web's welcome badge (spec-lobby 2) at a size a
    /// sofa can read: it is the number a player reads back when something is wrong.
    @ViewBuilder
    private var version: some View {
        if let v = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String {
            PitText(v, size: 20, weight: 700, tracking: 0.4, line: nil, color: Tokens.pit.ink3)
                .padding(.horizontal, 15)
                .padding(.vertical, 6)
                .background(Capsule().fill(.white))
                .overlay { Capsule().strokeBorder(Tokens.pit.hairline, lineWidth: 2) }
        }
    }
}

/// One legal page: the QR that opens it on a phone in the lobby ticket's bracket
/// frame, its name under it in the scan line's type and the URL in the join URL's
/// (spec-lobby 5.3).
///
/// Display-only, deliberately NOT focusable. There is nothing for the remote to
/// do to a QR code, and a focusable one would put two more stops between the
/// board arriving and the licenses button the remote actually wants.
@MainActor
private struct LegalCode: View {
    let title: String
    let url: String
    /// Rendered once, not per body.
    @State private var code: CGImage?

    var body: some View {
        VStack(spacing: 0) {
            qr
                .frame(width: 313, height: 313)
                .frame(width: 341, height: 341)
                .background(.white)
                .overlay { brackets }
            PitText(title, size: 30.7, weight: 960, tracking: -1.23, line: 1.15)
                .padding(.top, 17.6)
            // The scheme is noise to someone typing a URL off a television, and
            // the QR carries it regardless, the same trim the lobby ticket makes.
            PitText(url.replacingOccurrences(of: "https://", with: ""), size: 23.8, weight: 820,
                    tracking: -0.83, line: 1.1, color: Tokens.pit.ink2)
                .padding(.top, 7.3)
        }
        .frame(width: 424)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(title): \(url)")
        .task(id: url) { code = QRCode.image(for: url) }
    }

    /// Filtered for the reason the lobby ticket's is: this is a downscale, where
    /// point sampling makes a code ragged rather than crisp.
    @ViewBuilder
    private var qr: some View {
        if let code {
            Image(decorative: code, scale: 1).resizable().interpolation(.high)
        } else {
            Color.clear
        }
    }

    /// The ticket's four corners, 34 long and 5 wide: one dash around each corner
    /// of the frame, the square caps filling the corner the path starts on.
    private var brackets: some View {
        Rectangle().inset(by: 2.5)
            .stroke(Tokens.pit.red, style: StrokeStyle(lineWidth: 5, lineCap: .square,
                                                       dash: [58, 278], dashPhase: 29))
    }
}
