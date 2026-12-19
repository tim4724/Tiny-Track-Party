import SwiftUI
import UIKit

/// The three-player map panel, over the grid's free tile (`GameState.spareRect`).
/// Its ground and the rules beside it are the renderer's.
struct RacePanel: View {
    let state: GameState
    let game: GameCoordinator

    var body: some View { EmptyView() }
}

/// The drivers' dots on the panel's map. `DisplayHost` owns the one instance and
/// moves it from its HUD tick, so a dot never goes through SwiftUI.
final class MapDotsView: UIView {

    /// `n` dots of `ttp_display_map_step`: roster slot, x and y in the map's
    /// 256-unit box, `TTP_MAP_DOT_*` flags.
    func show(_ dots: [Float], _ n: Int) {}
}
