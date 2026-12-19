import SwiftUI

/// The display's OWN relay link, over everything (the web's `#link-overlay`).
/// Driven by the `set-link` effect: RECONNECTING with the kit's attempt counter
/// while the backoff runs, DISCONNECTED once the budget is spent, and then,
/// unless the slot was taken over by another display, a RECONNECT that
/// `ttp_net_reconnect_json` answers.
///
/// The button TAKES focus when it appears, and a `defaultFocus` would not do: a race
/// or its board behind keeps the focus it has, and a default is only asked for where
/// there is none. (The lobby gives its focus up, see `RootView`.) It is the pause band
/// with the same title and button, at the same sizes (spec-race 4.11 and 4.12): the two
/// are one surface at two moments.
struct LinkOverlay: View {
    let link: LinkView
    let onReconnect: () -> Void

    private enum Control: Hashable { case reconnect }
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
    }
}
