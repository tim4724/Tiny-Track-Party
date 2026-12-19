package games.paperballoon.tinytrack

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.offset
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp

private class ProofLine(val text: String, val size: Float, val weight: Int, val tracking: Float,
                        val left: Float, val top: Float)

/** The web's table, line for line: `LINES` in `public/gallery-type-proof.js`. */
private val LINES = listOf(
    ProofLine("AVA WINS!", 102.1f, 1000, -5.1f, 96f, 60f),
    ProofLine("PAUSED", 86f, 1000, -4.3f, 96f, 200f),
    ProofLine("5th", 50f, 1000, -2.5f, 96f, 330f),
    ProofLine("TEST", 47.6f, 1000, 3.81f, 96f, 430f),
    ProofLine("Maximiliane-Rose", 37.8f, 960, -1.13f, 96f, 530f),
    ProofLine("1234567890s", 36.7f, 960, 0f, 96f, 620f),
    ProofLine("Scan with your phone", 30.7f, 960, -1.23f, 96f, 710f),
    ProofLine("BEACH CUP · RACE 2 OF 4", 26.3f, 950, 2.37f, 96f, 800f),
    ProofLine("Backyard", 27.5f, 930, -0.69f, 1000f, 80f),
    ProofLine("Players", 28f, 900, 0f, 1000f, 180f),
    ProofLine("Attempt 3 of 5", 36.1f, 830, 0f, 1000f, 280f),
    ProofLine("tinytrack.paperballoon.games/", 23.8f, 820, -0.83f, 1000f, 390f),
    ProofLine("28.4s", 22.4f, 800, 0f, 1000f, 490f),
    ProofLine("Beach Cup", 28f, 750, 0f, 1000f, 590f),
    ProofLine("FINISHED", 20f, 700, 3.2f, 1000f, 700f),
)

/**
 * HARNESS ONLY, the `type-proof` card: the web page's lines through [PitText], to
 * hold this platform's text metrics against the browser's.
 */
@Composable
fun TypeProof() {
    Box(Modifier.fillMaxSize().background(Tokens.pit.paper)) {
        for (l in LINES) {
            PitText(l.text, l.size, l.weight, Modifier.offset(l.left.dp, l.top.dp), tracking = l.tracking)
        }
    }
}
