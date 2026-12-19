import SwiftUI

/// The display's OWN relay link, over everything (the web's `#link-overlay`).
/// Driven by the `set-link` effect: RECONNECTING with the kit's attempt counter
/// while the backoff runs, DISCONNECTED once the budget is spent, and then,
/// unless the slot was taken over by another display, a RECONNECT that
/// `ttp_net_reconnect_json` answers.
///
/// It HOLDS the focus: the boards under it are disabled (`RootView`), and with nothing
/// focused Menu would leave the app. The button takes it when there is one, a stop that
/// draws nothing when there is not. Asked for, because a default is only looked up where
/// there is no focus, and a board keeps its own for a moment. It is the pause band
/// with the same title and button, at the same sizes (spec-race 4.11 and 4.12): the two
/// are one surface at two moments.
struct LinkOverlay: View {
    let link: LinkView
    let onReconnect: () -> Void

    private enum Control: Hashable { case reconnect, parked }
    @FocusState private var focus: Control?

    private var title: String {
        link.state == "disconnected" ? Copy.disconnected : Copy.reconnecting
    }

    var body: some View {
        PitBand {
            PitText(title.uppercased(), size: 86, weight: 1000, tracking: -4.3)
                .skewX(-8)
                .accessibilityLabel(title)
            // Attempt 0 is the heartbeat's unnumbered immediate retry:
            // heading only, as on the web.
            if link.state == "reconnecting" && link.attempt > 0 {
                PitText(Copy.attempt(link.attempt, of: link.max), size: 36.1, weight: 830,
                        line: nil, color: Tokens.pit.ink2)
                    .padding(.bottom, 27.4)
            }
            if link.button {
                PitButton(Copy.reconnectLabel, .action, size: 33.4, width: 300.7, height: 93.5,
                          action: onReconnect)
                    .focused($focus, equals: .reconnect)
                    .onAppear { focus = .reconnect }
            }
        }
        .background {
            if !link.button {
                Color.clear
                    .focusable()
                    .focusEffectDisabled()
                    .focused($focus, equals: .parked)
                    .accessibilityHidden(true)
                    .onAppear { focus = .parked }
            }
        }
    }
}
