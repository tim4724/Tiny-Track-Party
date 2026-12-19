package games.paperballoon.tinytrack

import androidx.compose.foundation.focusGroup
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.unit.dp

/**
 * The display's OWN relay link, over everything (the web's `#link-overlay`).
 * Driven by the `set-link` effect: RECONNECTING with the kit's attempt counter
 * while the backoff runs, DISCONNECTED once the budget is spent, and then,
 * unless the slot was taken over by another display, a RECONNECT that
 * `ttp_net_reconnect_json` answers.
 *
 * The same [PitBand] as [PauseOverlay], with the same type on it: the two are one
 * surface at two moments.
 *
 * **IT HOLDS THE FOCUS, AND LETS NONE OUT.** Whatever board stands under it keeps its
 * controls, so this takes the focus off them and refuses every way back: a d-pad move,
 * and a board that asks for it as it arrives. The board gets it when this goes
 * ([firstFocus]). BACK is the activity's and works as ever.
 */
@Composable
fun LinkOverlay(link: GameState.LinkView, game: GameCoordinator) {
    val focus = remember { FocusRequester() }
    LaunchedEffect(link.button) { focus.requestFocus() }
    Box(Modifier.fillMaxSize().focusProperties { onExit = { cancelFocusChange() } }.focusGroup()) {
        // A stop that draws nothing, BESIDE the button and not around it: Compose reads
        // BACK as a move to a focusable parent, which would take the press and the focus.
        if (!link.button) Box(Modifier.fillMaxSize().focusRequester(focus).focusable())
        LinkBand(link, game, Modifier.focusRequester(focus))
    }
}

@Composable
private fun LinkBand(link: GameState.LinkView, game: GameCoordinator, button: Modifier) {
    PitBand {
        val title = if (link.state == "disconnected") Copy.disconnected else Copy.reconnecting
        PitText(title.uppercase(), 86f, 1000, tracking = -4.3f, skew = 8f)
        // Attempt 0 is the heartbeat's unnumbered immediate retry: heading
        // only, as on the web.
        if (link.state == "reconnecting" && link.attempt > 0) {
            PitText(Copy.attempt(link.attempt, link.max), 36.1f, 830, Modifier.padding(bottom = 27.4.dp),
                color = Tokens.pit.ink2, line = NUNITO_LINE)
        }
        if (link.button) {
            PitButton(Copy.reconnectLabel, button.size(300.dp, 93.5.dp)) {
                game.reconnectLink()
            }
        }
    }
}
