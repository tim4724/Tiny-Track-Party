package games.paperballoon.tinytrack

import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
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
 * surface at two moments. The button takes focus when it appears: nothing else is
 * focusable in the gave-up state, so without this the D-pad could not reach it.
 */
@Composable
fun LinkOverlay(link: GameState.LinkView, game: GameCoordinator) {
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
            val focus = remember { FocusRequester() }
            LaunchedEffect(Unit) { focus.requestFocus() }
            PitButton(Copy.reconnectLabel, Modifier.focusRequester(focus).size(300.dp, 93.5.dp)) {
                game.reconnectLink()
            }
        }
    }
}
