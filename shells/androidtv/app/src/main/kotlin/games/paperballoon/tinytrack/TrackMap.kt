package games.paperballoon.tinytrack

import androidx.compose.foundation.layout.Spacer
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke

/**
 * `.track-map`: a circuit's centreline as a mini schematic, one ink line with the
 * start marked on it.
 *
 * **The projection is C++'s.** `ttp_track_schematic_json` answers the track's
 * baked map: its centreline projected into a padded 256-unit square as ONE closed
 * SVG path, plus the start line's point on it. Nothing here samples geometry,
 * chooses a scale, or decides where the start dot goes.
 *
 * The widths are units of that box too, so a chip of any size draws the same
 * picture.
 */
/** `0 0 256 256` — the box `ttp_track_schematic_json` projects into. */
private const val VIEW = 256f

// `theme.css`'s `.track-map__casing` / `__start`, in that box's units — read from
// the token bake, not re-typed. Pit Pass strokes casing and road in one ink, so the
// wider of the two is the line.
//
// GETTERS, NOT `val`s, and that is load-bearing: a top-level `val` initialises
// when the file's class is first touched, which can be before `Tokens.load()`
// has read the bake — so it would capture 0 and draw an invisible map, once,
// with nothing to show for it afterwards. `Tokens.assertWhole` is what catches
// a bake that really is missing them.
private val LINE_W get() = Tokens.number("track-map-casing") ?: 0f
private val START_R get() = Tokens.number("track-map-start-r") ?: 0f
private val START_RING_W get() = Tokens.number("track-map-start-ring") ?: 0f

object TrackMap {

    /** One parsed path per track id. The projection is deterministic, so this is
     *  a pure cache of work, not of state. */
    private val cache = HashMap<String, Shape?>()

    /** [path] is in the schematic's 256-unit box; [TrackMapCanvas] builds it at size. */
    class Shape(val path: android.graphics.Path, val start: Offset?)

    fun shape(trackId: String): Shape? = cache.getOrPut(trackId) {
        val d = TtpJson.obj(Ttp.ttp_track_schematic_json(TtpJson.arg(trackId)))
        val pathD = d.optString("d").ifEmpty { return@getOrPut null }
        // androidx.core.graphics.PathParser, the same reader ItemIcon uses for the
        // shared item SVGs — the schematic's grammar is M/L/Z, which is a strict
        // subset of what it already handles, so a second parser would be a second
        // thing to get wrong.
        val parsed = try {
            androidx.core.graphics.PathParser.createPathFromPathData(pathD)
        } catch (_: Throwable) {
            null
        } ?: return@getOrPut null
        val startObj = d.optJSONObject("start")
        Shape(
            parsed,
            // `start` is explicitly null for a track with no samples, and null is
            // NOT the origin: a dot at 0,0 would sit in the tile's corner looking
            // like a decoration nobody placed.
            startObj?.let { Offset(it.optDouble("x").toFloat(), it.optDouble("y").toFloat()) },
        )
    }
}

/** Draw one circuit into a square, on whatever it stands on. */
@Composable
fun TrackMapCanvas(trackId: String, modifier: Modifier = Modifier) {
    val shape = remember(trackId) { TrackMap.shape(trackId) } ?: return
    Spacer(modifier.drawWithCache {
        // Built at the chip's size, never through a canvas scale ([pathAt]), and
        // only when that size changes.
        val k = size.minDimension / VIEW
        val path = pathAt(shape.path, VIEW, size.minDimension)
        onDrawBehind {
            drawPath(path, Tokens.pit.ink,
                style = Stroke(LINE_W * k, cap = StrokeCap.Round, join = StrokeJoin.Round))
            shape.start?.let {
                // The ring is a stroke ON the dot's edge, half of it inside.
                drawCircle(Color.White, (START_R + START_RING_W / 2) * k, it * k)
                drawCircle(Tokens.pit.red, (START_R - START_RING_W / 2) * k, it * k)
            }
        }
    })
}
