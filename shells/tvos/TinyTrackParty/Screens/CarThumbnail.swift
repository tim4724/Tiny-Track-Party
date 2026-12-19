import SwiftUI

/// The picture of a player's car on their lobby seat: the same pre-baked render of
/// the actual model that the web and the phone's picker show. A model with no still
/// draws nothing.
///
/// **THE LIVERY IS NOT APPLIED HERE**, as on the web: a still carries its model's own
/// paint, and the player's colour is on their name chip.
struct CarThumbnail: View {

    /// `modelIndex` off the seat grid: the car pick wrapped into the model roster by
    /// `ttp_ui_seat_grid_json`, with JS `%`, so a negative pick stays negative.
    let modelIndex: Int

    /// `CAR_MODELS`, out of the protocol manifest: the still's filename IS the model
    /// id, so a car added there gets its picture with no edit to this file.
    private static let models: [String] = {
        let manifest = TTP.obj(ttp_protocol_manifest_json())
        return manifest["CAR_MODELS"] as? [String] ?? []
    }()

    private var model: String? {
        let n = Self.models.count
        guard n > 0 else { return nil }
        return Self.models[((modelIndex % n) + n) % n]
    }

    var body: some View {
        ZStack { model.flatMap { PitArt.car("pit-pass/\($0).webp") }?.scaledToFit() }
            .accessibilityHidden(true)   // the seat carries the player's name
    }
}
