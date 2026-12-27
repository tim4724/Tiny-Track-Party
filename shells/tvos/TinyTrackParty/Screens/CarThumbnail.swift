import SwiftUI

/// The picture of a player's car: the still the web and the phone's picker show, in
/// the player's colour and skin (`PitArt.car`). One with no still draws nothing.
///
/// Put together off the main thread, because a pick changes it while the lobby
/// drives; the last picture stands until the next is ready.
struct CarThumbnail: View {

    let look: CarLook

    @State private var picture: Image?

    var body: some View {
        ZStack { picture?.scaledToFit() }
            .accessibilityHidden(true)   // the seat carries the player's name
            .task(id: look) {
                let next = await Task.detached(priority: .userInitiated) { [look] in PitArt.car(look) }.value
                if !Task.isCancelled { picture = next }
            }
    }
}
