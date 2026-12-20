package games.paperballoon.tinytrack

import android.graphics.Bitmap
import android.graphics.Paint
import android.graphics.RectF
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import kotlin.math.ceil
import kotlin.math.roundToInt

// `.race-spare` in display.css, measured at 1920x1080 and from the tile's left edge and
// its middle row less 270: the web centres both columns on a 960 x 540 tile.
private const val MAP_X = 45.1f
private const val MAP_Y = 73.2f
private const val MAP_W = 391.4f
private const val MAP_H = 393.7f
/** The square the circuit is drawn in, from the map column's own corner. */
private const val MAP_SIDE = 276.5f
private const val ROWS_X = 471.3f
private const val ROWS_Y = 61.8f
private const val ROW_W = 443.6f
private const val ROW_H = 112.1f
private const val ROW_TOP = 52f
private const val ROW_PITCH = 126.14f

/**
 * The three-player grid's fourth tile: the circuit with a dot per player, and the
 * standings beside it. Its ground is the renderer's ([GameState.spare]). So are the two
 * rules around it, but with antialiasing off the renderer draws them inside each camera's
 * own pass, which never reaches this tile: their inner halves are drawn here.
 *
 * The two blocks are opaque pictures on the tile's own paper, so the window neither erases
 * nor blends them ([HudLayer]): standing there is what they cost, not the dots' steps. A
 * dot moves and a row changes rank in a draw lambda, and both STEP: a tween here would
 * redraw the window on every vsync of a race.
 */
@Composable
fun RacePanel(state: GameState) {
    val tile = state.spare ?: return
    val track = state.track ?: return
    val k = LocalDensity.current.density
    val left = tile.left
    val top = tile.center.y - 270f

    // 7 px at 1080 lines, centred on the seam (`TtpRendererFrame.cpp`).
    val rule = ceil(3.5f * k).toInt()
    val (x, y) = (left * k).roundToInt() to (tile.top * k).roundToInt()
    HudLayer(x, y, (tile.width * k).roundToInt(), rule, opaque = true) { drawRect(Color.Black) }
    HudLayer(x, y, rule, (tile.height * k).roundToInt(), opaque = true) { drawRect(Color.Black) }

    val course = remember(track, k) { course(track, k) }
    HudLayer(course.leftAt((left + MAP_X) * k), course.topAt((top + MAP_Y) * k),
        course.bitmap.width, course.bitmap.height, opaque = true) {
        blit(course, 0, 0)
        // Read first: the array itself is not a state ([GameState.mapDots]).
        if (state.mapTick < 0) return@HudLayer
        val unit = MAP_SIDE / 256f * k
        for ((i, cell) in state.cells.withIndex()) {
            val o = i * DisplayHost.MAP_DOT_STRIDE
            if (o + 3 >= state.mapDots.size || state.mapDots[o + 3].toInt() and DOT_SHOWN == 0) continue
            val at = Offset(
                course.insetX + (MAP_W - MAP_SIDE) / 2 * k + state.mapDots[o + 1] * unit,
                course.insetY + (MAP_H - MAP_SIDE) * k + state.mapDots[o + 2] * unit)
            // `.track-map__driver`: r 9 with a 3 unit stroke on its edge.
            drawCircle(Color.White, 10.5f * unit, at)
            drawCircle(Tokens.car(cell.colorIndex), 7.5f * unit, at)
        }
    }

    val heading = remember(k) { PitRaster.text(Copy.players, 28.03f, 900, Tokens.pit.ink, k, ground = Tokens.pit.paper) }
    val rows = state.cells.map { cell ->
        val car = state.carModels.getOrNull(cell.carIndex)?.let { PitArt.bitmap(PitArt.carRow(it)) }
        remember(cell.name, cell.colorIndex, car, k) { row(cell.name, cell.colorIndex, car, k) }
    }
    HudLayer(((left + ROWS_X) * k).roundToInt() - 2, ((top + ROWS_Y) * k).roundToInt() - 2,
        (ROW_W * k).roundToInt() + 4, ((ROW_TOP + 2 * ROW_PITCH + ROW_H) * k).roundToInt() + 4, opaque = true) {
        blit(heading, 2 - heading.insetX, 2 + (19f * k - heading.h * k / 2).roundToInt() - heading.insetY)
        // `live.place` is 0 until the first HUD tick: those rows keep seat order, last.
        val ranked = state.cells.indices.sortedBy { state.cells[it].live.place.let { p -> if (p > 0) p else Int.MAX_VALUE } }
        ranked.forEachIndexed { rank, i ->
            val y = 2f + (ROW_TOP + rank * ROW_PITCH) * k
            val row = rows.getOrNull(i) ?: return@forEachIndexed
            blit(row, row.leftAt(2f), row.topAt(y))
            val place = LapPlaceArt.panelPlace(state.cells[i].live.place, k)
            blit(place, place.leftAt(2f + 25.8f * k), place.topAt(y + (ROW_H - place.h) / 2 * k))
        }
    }
}

/** `TTP_MAP_DOT_SHOWN` (`ttp_display.h`). */
private const val DOT_SHOWN = 1

/** The left column: the track, its cup, and the circuit in one ink line with its start. */
private fun course(track: GameState.Track, k: Float): PitSprite = PitRaster.sprite(MAP_W, MAP_H, k, ground = Tokens.pit.paper) {
    val ink = Tokens.pit.ink
    centred(track.name, MAP_W / 2, 35f, PitRaster.type(49.9f, 1000, ink, tracking = -2f), skew = 8f)
    track.cupName?.let { centred(it, MAP_W / 2, 87f, PitRaster.type(28.03f, 750, ink)) }
    val shape = TrackMap.shape(track.id) ?: return@sprite
    translate((MAP_W - MAP_SIDE) / 2, MAP_H - MAP_SIDE)
    scale(MAP_SIDE / 256f, MAP_SIDE / 256f)
    val stroke = PitRaster.fill(ink).apply {
        style = Paint.Style.STROKE
        strokeWidth = 12f
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
    }
    drawPath(shape.path, stroke)
    shape.start?.let {
        drawCircle(it.x, it.y, 8f, PitRaster.fill(ink))
        drawCircle(it.x, it.y, 4f, PitRaster.fill(Color.White))
    }
}

/** One player's row without its place: their name on their livery and the car they drive. */
private fun row(name: String, colorIndex: Int, car: Bitmap?, k: Float): PitSprite {
    // `.driver-chip`, in the column between the place and the car.
    val type = PitRaster.type(28.03f, 1000, Tokens.pit.role("badge-ink"))
    val full = name.ifEmpty { Copy.racer }
    val text = PitRaster.fit(full, type, 201f - 2 * CHIP_PAD)
    // A name cut short fills the column, as CSS's ellipsis does.
    val chipW = if (text == full) PitRaster.advance(text, type) + 2 * CHIP_PAD else 201f
    return PitRaster.sprite(ROW_W, ROW_H, k, ground = Tokens.pit.paper) {
        drawRoundRect(0f, 0f, ROW_W, ROW_H, 11.2f, 11.2f, PitRaster.fill(Color.White))
        // On whole px, as a browser snaps it: 41.8 tall in a row 112.1 tall.
        val mid = 56f
        leaning(7f, mid) {
            drawRoundRect(CHIP_X, mid - 21f, CHIP_X + chipW, mid + 21f, 8.97f, 8.97f,
                PitRaster.fill(Tokens.pit.tint("driverFill", colorIndex)))
            cssLine(text, CHIP_X + CHIP_PAD, mid, type, height = 33.6f)
        }
        car?.let {
            drawBitmap(it, null, RectF(310.7f, 19.1f, 427.1f, 93f), Paint(Paint.FILTER_BITMAP_FLAG))
        }
    }
}

private const val CHIP_X = 110f
private const val CHIP_PAD = 12.9f
