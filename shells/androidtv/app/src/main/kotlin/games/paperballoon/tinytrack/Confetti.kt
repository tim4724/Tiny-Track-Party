package games.paperballoon.tinytrack

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.platform.LocalContext
import org.json.JSONArray

/**
 * The podium's confetti, STANDING STILL: the scatter the web shows a viewer who asked
 * for less motion (`confetti.svg`, baked to strokes by `bake-pit-pass-tv.mjs`).
 */
@Composable
fun Confetti() {
    val assets = LocalContext.current.assets
    val strokes = remember {
        val json = JSONArray(assets.open("pit-pass/tv/confetti.json").bufferedReader().use { it.readText() })
        List(json.length()) { json.getJSONObject(it) }
    }
    Canvas(Modifier.fillMaxSize()) {
        // Its box is 1280 wide and as tall as the screen's shape makes it.
        val k = size.width / 1280f
        for (s in strokes) {
            fun end(x: String, y: String) = Offset(s.getDouble(x).toFloat() * k, s.getDouble(y).toFloat() * k)
            val rgb = s.getJSONArray("rgb")
            drawLine(
                Color(rgb.getInt(0), rgb.getInt(1), rgb.getInt(2)), end("x1", "y1"), end("x2", "y2"),
                strokeWidth = s.getDouble("width").toFloat() * k, cap = StrokeCap.Round,
            )
        }
    }
}
