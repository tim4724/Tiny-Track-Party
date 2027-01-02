package games.paperballoon.tinytrack

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.PorterDuffColorFilter
import android.graphics.RectF
import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.inset
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import games.paperballoon.tinytrack.PitRaster.line
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.drop
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.roundToInt
import kotlin.math.tan

/**
 * The per-cell race chrome: driver plate, item slot, lap and place chip, the
 * FINISHED card and the rejoin card. The boxes are the web's at 1920x1080
 * (`.cell-label`, `.cell-rank`, `.cell-finish`, `.cell-reconnect` in display.css).
 *
 * **EVERYTHING IS PLACED FROM `GameState.CellHUD.rect`, and nothing else.** That
 * rect is `ttp_display_cell_rects`' answer, where the camera actually rendered. A
 * grid computed here is a second opinion and it will disagree: two players on a
 * 16:9 screen are STACKED, with 330 px bars either side. What hangs in a corner is
 * laid out from the SAFE rect, because a corner is what a television crops; a card
 * stands in the middle of the PICTURE.
 *
 * **WHAT THIS FILE MAY NOT DRAW.** The steer bar, the cell dividers and the ground
 * of the three-player panel are the RENDERER's (`materials/voverlay.mat`).
 *
 * **NOTHING HERE RECOMPOSES WHILE THE RACE RUNS.** Every piece is pictures drawn
 * once ([PitRaster]) in a retained layer ([HudLayer]); a place, a lap, an item or a
 * beat is read in that layer's draw lambda, so a change redraws one small layer.
 *
 * Nothing in here is focusable: it would steal focus from the pause band, which is
 * the only thing on this screen a remote is meant to reach.
 */
@Composable
fun RaceHud(state: GameState) {
    val k = LocalDensity.current.density
    val cube = PitArt.bitmap(PitArt.glyph("cube"))
    val slot = remember(k, cube) { SlotArt(k, cube) }
    val solo = state.cells.size == 1
    for (cell in state.cells) key(cell.index) { CellChrome(cell, state, slot, solo, k) }
}

@Composable
private fun CellChrome(cell: GameState.CellHUD, state: GameState, slot: SlotArt, solo: Boolean, k: Float) {
    val r = cell.rect

    val plate = remember(cell.name, cell.colorIndex, r.w, k) {
        PitRaster.driverChip(cell.name.ifEmpty { Copy.racer }, cell.colorIndex, 33.33f,
            padX = 23.33f, padY = 14f, radius = 14.67f, k, maxWidth = minOf(433.3f, r.w * 0.4f))
    }
    HudSprite(plate, r.sx + 11.9f, r.sy + 11.9f)

    // A finished car has nothing left to report, so its chips go. A dropped player's
    // races on under the rejoin card, which wins over FINISHED: it is the way back in.
    if (!cell.finished) {
        ItemSlot(cell, state, slot, k)
        LapPlace(cell, k)
    }
    if (cell.reconnecting) {
        val card = remember(cell.reconnectUrl, r.w, r.h, solo, k) {
            // Down in a split, clear of the chips along the cell's top.
            rejoinCard(cell.reconnectUrl, minOf(r.h * if (solo) 0.38f else 0.46f, r.w * 0.39f), k)
        }
        val down = if (solo) 0f else r.h * 0.07f
        HudSprite(card, r.x + (r.w - card.w) / 2, r.y + (r.h - card.h) / 2 + down)
    } else if (cell.finished) {
        val place = cell.place
        val card = remember(place, cell.finishTime, cell.colorIndex, k) {
            finishedCard(place, cell.finishTime, cell.colorIndex, k)
        }
        HudSprite(card, r.x + (r.w - card.w) / 2, r.y + (r.h - card.h) / 2)
    }
}

// -- the layer every piece stands in --------------------------------------------

/**
 * A fixed [w] x [h] box of device px at ([x], [y]) of the window, in a RETAINED
 * offscreen layer: HWUI keeps the texture across window frames and re-renders it
 * only when [draw], or a state it reads, changes. The box says what a covered window
 * erases under it each frame (GameWindow.kt), so nothing may be drawn outside it and
 * the layer may carry no transform.
 *
 * [opaque]: every pixel [draw] touches ends up opaque, and the same pixels every time.
 * Then nothing is erased under it and it needs no texture of its own, which on a large
 * piece is most of its price: a retained layer is blended over the race in every
 * window frame.
 */
@Composable
internal fun HudLayer(x: Int, y: Int, w: Int, h: Int, alpha: () -> Float = { 1f },
                      opaque: Boolean = false, draw: DrawScope.() -> Unit) {
    Spacer(
        Modifier
            .layout { measurable, _ ->
                val box = measurable.measure(Constraints.fixed(w, h))
                layout(0, 0) { box.place(x, y) }
            }
            .graphicsLayer {
                if (!opaque) compositingStrategy = CompositingStrategy.Offscreen
                this.alpha = alpha()
            }
            .erasedBounds(opaque)
            .drawBehind(draw)
    )
}

/** One picture that never changes, its layout box at ([x], [y]) authored px. */
@Composable
private fun HudSprite(sprite: PitSprite, x: Float, y: Float) {
    val k = LocalDensity.current.density
    HudLayer(sprite.leftAt(x * k), sprite.topAt(y * k), sprite.bitmap.width, sprite.bitmap.height) {
        blit(sprite, 0, 0)
    }
}

/** Where the bitmap goes for its layout box to stand at [x] device px, and at [topAt]'s y. */
internal fun PitSprite.leftAt(x: Float): Int = x.roundToInt() - insetX
internal fun PitSprite.topAt(y: Float): Int = y.roundToInt() - insetY

internal fun DrawScope.blit(sprite: PitSprite, x: Int, y: Int) =
    drawImage(sprite.bitmap.asImageBitmap(), Offset(x.toFloat(), y.toFloat()))

/**
 * One line of type from [x], in a box [height] tall centred on [cy], with the baseline
 * where a browser rounds it: whole px metrics, and a half-leading rounded up the screen.
 */
internal fun Canvas.cssLine(text: String, x: Float, cy: Float, type: Paint, height: Float = type.textSize) {
    val fm = type.fontMetrics
    val (up, down) = -fm.ascent.roundToInt() to fm.descent.roundToInt()
    val baseline = cy - height / 2 + up + floor((height - up - down) / 2)
    line(text, x, baseline + (fm.ascent + fm.descent) / 2, type)
}

/** [block] leaning [degrees] about the height [cy], as CSS `skewX` leans a box about its middle. */
internal inline fun Canvas.leaning(degrees: Float, cy: Float, block: Canvas.() -> Unit) {
    val lean = tan(Math.toRadians(degrees.toDouble())).toFloat()
    save()
    translate(lean * cy, 0f)
    skew(-lean, 0f)
    block()
    restore()
}

/** [text] centred on ([cx], [cy]), leaning [skew] degrees about that point. */
internal fun Canvas.centred(text: String, cx: Float, cy: Float, type: Paint, skew: Float = 0f) =
    leaning(skew, cy) { cssLine(text, cx - PitRaster.advance(text, type) / 2, cy, type) }

// -- lap and place ----------------------------------------------------------------

/**
 * `.cell-rank`: the lap on the left, the place on the right, hanging from the safe
 * rect's right edge. The layer is as wide as the widest chip, so a change of place
 * moves nothing but the picture in it. A cell whose car has no live HUD row reads 0
 * and draws nothing, which is what keeps "0th" off the screen between two races.
 */
@Composable
private fun LapPlace(cell: GameState.CellHUD, k: Float) {
    val right = (cell.rect.sx + cell.rect.sw - 12f) * k
    // Room for the lean and the outline right of the chip's own edge.
    val end = (right + 12f * k).roundToInt()
    val w = LapPlaceArt.widest(k) + (12f * k).roundToInt()
    val top = (cell.rect.sy + 11f) * k
    HudLayer(end - w, (top - 5f * k).roundToInt(), w, ceil(73f * k).toInt()) {
        val live = cell.live
        if (live.place <= 0 || live.totalLaps <= 0) return@HudLayer
        val chip = LapPlaceArt.chip(live.lap, live.totalLaps, live.place, k)
        blit(chip, chip.leftAt(right - chip.w * k) - (end - w),
            chip.topAt(top) - (top - 5f * k).roundToInt())
    }
}

/** The chip's pictures, one per lap and place, and the three-player panel's place
 *  numbers, each drawn once per language. */
internal object LapPlaceArt {
    private val chips = HashMap<List<Any>, PitSprite>()
    private val places = HashMap<Pair<Int, Float>, PitSprite>()
    private val widths = HashMap<Float, Int>()

    /** For a new language: the process outlives the Activity that a changed one recreates. */
    fun clear() {
        chips.clear()
        places.clear()
        widths.clear()
    }

    /** Every one a race can show, so that no change of place draws one mid-race. */
    fun prewarm() {
        widest(android.content.res.Resources.getSystem().displayMetrics.widthPixels / AUTHORED_WIDTH)
    }

    /** The widest chip in this language, in device px with its lean and outline. */
    fun widest(k: Float): Int = widths.getOrPut(k) {
        val manifest = TtpJson.obj(Ttp.ttp_protocol_manifest_json())
        val laps = manifest.optInt("TOTAL_LAPS")
        val field = manifest.optInt("FIELD_SIZE")
        for (place in 0..field) panelPlace(place, k)
        (1..laps).maxOf { lap -> (1..field).maxOf { chip(lap, laps, it, k).bitmap.width } }
    }

    /** [RacePanel]'s, 0 being no place yet. */
    fun panelPlace(place: Int, k: Float): PitSprite = places.getOrPut(place to k) {
        PitRaster.text(if (place > 0) Copy.ordinal(place) else Copy.noPlace, 36.44f, 1000, Tokens.pit.ink, k)
    }

    fun chip(lap: Int, laps: Int, place: Int, k: Float): PitSprite =
        chips.getOrPut(listOf(lap, laps, place, k)) {
            val ink = Tokens.pit.ink
            val lapType = PitRaster.type(29.76f, 1000, ink)
            val placeType = PitRaster.type(50f, 1000, ink, tracking = -2.5f)
            val (lapText, placeText) = Copy.lap(lap, laps) to Copy.ordinal(place)
            val lapW = PitRaster.advance(lapText, lapType) + 2 * 21.43f
            val w = lapW + PitRaster.advance(placeText, placeType) + 2 * 17.5f
            val edge = pitEdge.value
            PitRaster.sprite(w, 63f, k, skew = 8f, pad = edge) {
                // `outline`, so it stands outside the box.
                drawRoundRect(-edge, -edge, w + edge, 63f + edge, 11f + edge, 11f + edge,
                    PitRaster.fill(Tokens.pit.hairline))
                drawRoundRect(0f, 0f, w, 63f, 11f, 11f, PitRaster.fill(Tokens.pit.role("lap-well")))
                drawRoundRect(lapW, 0f, w, 63f, 11f, 11f, PitRaster.fill(Color.White))
                cssLine(lapText, 21.43f, 31.5f, lapType)
                cssLine(placeText, lapW + 17.5f, 31f, placeType)
            }
        }
}

// -- the item slot ------------------------------------------------------------------

/** The tile's width and height: a browser snaps 131.5 square at y 85.4 to 132 tall. */
private const val SLOT = 131.5f
private const val SLOT_H = 132f

/** The slot's two grounds, the same in every cell. */
private class SlotArt(k: Float, cube: Bitmap?) {
    val empty = PitRaster.sprite(SLOT, SLOT_H, k, skew = 5f) {
        drawRoundRect(0f, 0f, SLOT, SLOT_H, 21.7f, 21.7f, PitRaster.fill(Tokens.pit.role("slot-empty")))
        val radius = 21.7f - 1.5f
        drawRoundRect(1.5f, 1.5f, SLOT - 1.5f, SLOT_H - 1.5f, radius, radius, PitRaster.fill(Color.White).apply {
            style = Paint.Style.STROKE
            strokeWidth = 3f
            val around = 2 * (SLOT + SLOT_H - 6f - 4 * radius) + 2 * Math.PI.toFloat() * radius
            pathEffect = android.graphics.DashPathEffect(PitRaster.dashes(around, 3f), 0f)
        })
        // 42% of the box inside the border.
        val half = (SLOT - 6f) * 0.21f
        cube?.let {
            drawBitmap(it, null, RectF(SLOT / 2 - half, SLOT_H / 2 - half, SLOT / 2 + half, SLOT_H / 2 + half),
                Paint(Paint.FILTER_BITMAP_FLAG).apply {
                    colorFilter = PorterDuffColorFilter(Tokens.pit.ink2.toArgb(), PorterDuff.Mode.SRC_IN)
                })
        }
    }
    val filled = PitRaster.sprite(SLOT, SLOT_H, k, skew = 5f) {
        drawRoundRect(0f, 0f, SLOT, SLOT_H, 21.7f, 21.7f, PitRaster.fill(Tokens.pit.role("slot-edge")))
        drawRoundRect(3f, 3f, SLOT - 3f, SLOT_H - 3f, 18.7f, 18.7f, PitRaster.fill(Color.White))
    }
}

/**
 * `.cell-label__item`: a reserved square, dashed while empty, that SLOT-MACHINES on
 * every pickup. The trigger is the PICKUP, not the value: a box swap can re-roll
 * what you already had.
 *
 * **THE ROLL IS THE ICONS ALONE HERE.** The web also wobbles the slot and pops it as
 * it lands; a transformed slot leaves its layer's rect, which puts the window's whole
 * clear back and redraws it on every vsync (docs/perf/androidtv-frame-map.md,
 * 2026-10-09). The item is read off a flow and in the draw lambda, never in the
 * composition, so a pickup recomposes nothing either.
 */
@Composable
private fun ItemSlot(cell: GameState.CellHUD, state: GameState, art: SlotArt, k: Float) {
    var rolling by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(cell.car, cell.live) {
        val keys = ItemVocabulary.keys
        snapshotFlow { cell.live.item to (state.itemPickupTick[cell.car] ?: 0) }.collectLatest { (item, _) ->
            rolling = null
            if (item == null || keys.isEmpty()) return@collectLatest
            // `_rouletteChip`: eight flicks, 51 to 163 ms apart, then the real item.
            for (n in 1..8) {
                rolling = keys[(n - 1) % keys.size]
                delay((35 + n * 16).toLong())
                if (rolling == null) return@collectLatest // `ready` already landed it
            }
            rolling = null
        }
    }
    // The sim's reveal gate opened: a spin still going lands NOW, because a press
    // buffered during it fires on this same tick.
    LaunchedEffect(cell.car) {
        snapshotFlow { state.itemReadyTick[cell.car] ?: 0 }.drop(1).collect { rolling = null }
    }

    val x = (cell.rect.sx + 11.9f) * k
    val y = (cell.rect.sy + 85.4f) * k
    HudLayer(art.empty.leftAt(x), art.empty.topAt(y), art.empty.bitmap.width, art.empty.bitmap.height) {
        val item = cell.live.item
        blit(if (item == null) art.empty else art.filled, 0, 0)
        if (item != null) {
            // 89% of the box inside the border, upright on the leaning tile.
            val edge = (SLOT - 111.7f) / 2 * k
            inset(art.filled.insetX + edge, art.filled.insetY + edge) {
                with(ItemIcon) { draw(rolling ?: item, state.boostAccent, Tokens.car(cell.colorIndex).toArgb() and 0xFFFFFF) }
            }
        }
    }
}

/**
 * The item vocabulary, DERIVED from the ABI rather than mirrored. `ttp_item_id`
 * names the id a box roll can yield and answers null past the end, so walking it
 * is the same move the audio device makes for its cue table. A shell that walks
 * the export cannot drift in the first place. Not private: `ItemIcon.prewarm`
 * walks the same list.
 */
internal object ItemVocabulary {
    val keys: List<String> by lazy {
        val out = ArrayList<String>()
        var code = 1
        // The bound is a guard against a corrupt artifact answering non-null
        // forever, not a claim about how many items there are.
        while (code < 64) {
            out.add(TtpJson.str(Ttp.ttp_item_id(code)) ?: break)
            code += 1
        }
        out
    }
}

// -- the cards ------------------------------------------------------------------------

/** `line-height: normal` for Nunito. */
internal const val NUNITO_LINE = 1.364f

/**
 * `.cell-finish`, written once: both of its values are fixed at the line. A car can
 * be finished with no recorded time (a forfeit resolved at the flag), and then the
 * card says nothing rather than "0.0s".
 */
private fun finishedCard(place: Int, time: Double?, colorIndex: Int, k: Float): PitSprite {
    val label = PitRaster.type(20f, 700, Tokens.pit.tint("finishedInk", colorIndex), tracking = 3.2f)
    val ordinal = PitRaster.type(54.4f, 1000, Tokens.pit.ink)
    val clock = PitRaster.type(22.4f, 800, Tokens.pit.ink2)
    val text = time?.let { Copy.seconds(it) } ?: ""
    val pillW = PitRaster.advance(Copy.finished, label) + 2 * 14.4f
    val w = maxOf(pillW, PitRaster.advance(Copy.ordinal(place), ordinal), PitRaster.advance(text, clock)) + 2 * 41.6f
    val h = 27.2f + 33.4f + 11.2f + 54.4f + 11.2f + (if (time == null) 0f else 30.9f) + 27.2f
    return PitRaster.sprite(w, h, k) {
        drawRoundRect(0f, 0f, w, h, 24f, 24f, PitRaster.fill(Color.White))
        drawRoundRect((w - pillW) / 2, 27.2f, (w + pillW) / 2, 60.6f, 16.7f, 16.7f,
            PitRaster.fill(Tokens.pit.tint("finishedFace", colorIndex)))
        centred(Copy.finished, w / 2, 43.9f, label)
        centred(Copy.ordinal(place), w / 2, 99f, ordinal, skew = 8f)
        centred(text, w / 2, 152.9f, clock)
    }
}

/**
 * `.cell-reconnect`: a dropped player's rejoin code, [qr] px across. The URL is
 * C++'s and carries `?claim=<peerIndex>`, which is what lets a DIFFERENT device take
 * the seat over. The white around the code is its quiet zone. A seat with no URL yet
 * still says that its driver is gone.
 */
private fun rejoinCard(url: String?, qr: Float, k: Float): PitSprite {
    val type = PitRaster.type(qr * 0.145f, 1000, Tokens.pit.ink, tracking = qr * 0.145f * -0.04f)
    val w = maxOf(qr, PitRaster.advance(Copy.scanToRejoin, type)) + qr * 0.2f
    val h = qr * 1.4495f
    val left = (w - qr) / 2
    return PitRaster.sprite(w, h, k) {
        drawRoundRect(0f, 0f, w, h, qr * 0.105f, qr * 0.105f, PitRaster.fill(Color.White))
        url?.let { QRCode.bitmap(it) }?.let {
            // FILTERED and through mips: the code is a heavy downscale of the bitmap,
            // and point-sampling one thins modules, which no decoder gets back.
            it.setHasMipMap(true)
            drawBitmap(it, null, RectF(left, qr * 0.1f, left + qr, qr * 1.1f),
                Paint(Paint.FILTER_BITMAP_FLAG))
        }
        centred(Copy.scanToRejoin, w / 2, qr * (1.19f + 0.1595f / 2), type)
    }
}

// -- the countdown ----------------------------------------------------------------------

/**
 * `#countdown`: one white card per cell, at the top of its picture where no car
 * stands, with the beat as one big numeral over a lamp per beat. A strip with the
 * cup's race is fused to its foot. The beat is the model's (`show-countdown`) and its
 * sound the wasm's.
 *
 * The cards are drawn when the race's cells land, ahead of the first beat, and a beat
 * only swaps the picture, in the draw lambda. The LAST beat is held, because the exit
 * is triggered BY the countdown going null: without it "GO!" would vanish instead of
 * fading. The fade is read only inside the layer.
 */
@Composable
fun CountdownOverlay(state: GameState, defaultSteps: Int) {
    val rect = state.cells.firstOrNull()?.rect ?: return
    val k = LocalDensity.current.density
    // `--unit`: an eighteenth of the cell, up to 2vw.
    val unit = minOf(rect.h / 18f, 38.4f)
    val steps = if (state.countdownSteps > 0) state.countdownSteps else defaultSteps
    val cards = remember(unit, steps, k) { (0..steps).map { countdownCard(it, steps, unit, k) } }

    val shown by remember(state) {
        derivedStateOf { state.screen == GameState.Screen.RACE && state.countdown != null }
    }
    var present by remember { mutableStateOf(false) }
    val fade = remember { Animatable(0f) }
    LaunchedEffect(shown) {
        if (shown) {
            present = true
            fade.animateTo(1f, tween(120))
        } else {
            fade.animateTo(0f, tween(200))
            present = false
        }
    }
    if (!present) return
    var cup by remember { mutableStateOf(state.countdownCupRace) }
    val held = remember { HeldBeat() }
    // The same on every beat, and gone with the countdown: held for the fade as the beat is.
    state.countdownCupRace?.let { cup = it }
    val strips = remember(cup, unit, k) {
        cup?.let { c -> listOf(true, false).map { cupStrip(Copy.upper(c.text), it, unit, k) } }
    }
    for (cell in state.cells) {
        // Auto-pause can hold GO indefinitely. Leave the entire QR readable.
        if (cell.reconnecting) continue
        val r = cell.rect
        val w = cards[0].w
        val x = cards[0].leftAt((r.x + (r.w - w) / 2) * k)
        val y = cards[0].topAt((r.sy + 2.2f * unit) * k)
        val stripTop = ((r.sy + 7.05f * unit) * k).roundToInt() - ((r.sy + 2.2f * unit) * k).roundToInt()
        val h = strips?.let { stripTop + it[0].bitmap.height } ?: cards[0].bitmap.height
        HudLayer(x, y, cards[0].bitmap.width, h, alpha = { fade.value }) {
            state.countdown?.let { held.beat = if (it == Copy.go) 0 else it.toIntOrNull() ?: held.beat }
            blit(cards[held.beat.coerceIn(0, steps)], 0, 0)
            strips?.let { blit(it[if (held.beat == 0) 0 else 1], 0, stripTop) }
        }
    }
}

/** The last beat shown, kept where only a draw lambda reads it: 0 is GO. */
private class HeldBeat { var beat = 0 }

/** `.cd-steps` on beat [n], 0 being GO; every length in units of [u]. */
private fun countdownCard(n: Int, steps: Int, u: Float, k: Float): PitSprite {
    val go = n == 0
    val (w, h) = 6.4f * u to 5.48f * u
    val pit = Tokens.pit
    return PitRaster.sprite(w, h, k) {
        drawRoundRect(0f, 0f, w, h, 0.72f * u, 0.72f * u, PitRaster.fill(if (go) pit.mint else Color.White))
        centred(if (go) Copy.go else n.toString(), w / 2, (if (go) 1.82f else 1.81f) * u,
            PitRaster.type((if (go) 2.2f else 3.12f) * u, 1000, if (go) pit.mintInk else pit.ink), skew = 8f)
        // A browser snaps a lamp's box to whole px of the screen, not of the card.
        val top = (5.84f * u).roundToInt()
        val r = ((6.64f * u).roundToInt() - top) / 2f
        for (i in 0 until steps) {
            val lit = i <= steps - n
            val left = (w / 2 + ((i - (steps - 1) / 2f) * 1.1f - 0.4f) * u).roundToInt()
            drawCircle(left + r, top + r - (2.2f * u).roundToInt(), r,
                PitRaster.fill(if (go) pit.mintInk else if (lit) pit.red else pit.role("lamp-off")))
        }
    }
}

/** `.cd-race`: [text] on the card's own ground, square where the two meet. */
private fun cupStrip(text: String, go: Boolean, u: Float, k: Float): PitSprite {
    val em = 0.73f * u
    val (w, h) = 6.4f * u to 1.8f * em
    return PitRaster.sprite(w, h, k) {
        val r = 0.85f * em
        drawPath(android.graphics.Path().apply {
            addRoundRect(0f, 0f, w, h, floatArrayOf(0f, 0f, 0f, 0f, r, r, r, r), android.graphics.Path.Direction.CW)
        }, PitRaster.fill(if (go) Tokens.pit.mint else Color.White))
        centred(text, w / 2, 0.75f * em, PitRaster.type(em, 1000, Tokens.pit.ink, tracking = 0.045f * em))
    }
}

// -- the pause overlay ------------------------------------------------------

/**
 * The pause screen: [PitBand] over the frozen race, with where the race is and the two
 * ways on. It cuts in and out, as the web's does.
 *
 * Out of a series the way out asks first, in the card's place. The question is this
 * overlay's own state, so whatever takes the overlay away (another phone resumes or ends
 * the race) closes it; a dropped link, which only covers the overlay, closes it here.
 */
@Composable
fun PauseOverlay(game: GameCoordinator) {
    val state = game.state
    val inSeries = remember { game.inSeries() }
    var asking by remember { mutableStateOf(false) }
    LaunchedEffect(state.link == null) { if (state.link != null) asking = false }
    BackHandler(asking) { asking = false }
    PitBand {
        if (asking) {
            PauseHeading(Copy.endCupTitle, 73.9f)
            Column(Modifier.padding(bottom = 27.4.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                // Two lines, broken where `text-wrap: balance` breaks them. Chinese and
                // Japanese have no spaces and break after a comma.
                val text = Copy.endCupText
                val cut = text.lastIndexOfAny(charArrayOf(' ', '，', '、'), text.length / 2) + 1
                for (line in listOf(text.take(cut), text.drop(cut))) {
                    PitText(line.trim(), 36.1f, 830, color = Tokens.pit.ink2, line = 1.3f)
                }
            }
            PauseButtons {
                PitButton(Copy.cancelLabel, Modifier.focusRequester(firstFocus(state)).size(300.7.dp, 97.dp),
                    tone = PitTone.CHOICE) { asking = false }
                PitButton(Copy.endCupLabel, Modifier.size(300.dp, 97.dp), tone = PitTone.DANGER) {
                    asking = false
                    if (state.paused && game.inSeries()) game.returnToLobby()
                }
            }
        } else {
            PauseHeading(Copy.paused, 86f)
            state.track?.let {
                PitText(Copy.pauseTrack(it.cupName, it.name), 36.1f, 830, Modifier.padding(bottom = 27.4.dp).offset(y = (-1).dp),
                    color = Tokens.pit.ink2, line = NUNITO_LINE)
            }
            PauseButtons {
                PitButton(Copy.continueLabel, Modifier.focusRequester(firstFocus(state)).size(300.7.dp, 97.dp)) { game.resumeRace() }
                PitButton(if (inSeries) Copy.endCupLabel else Copy.newGameLabel, Modifier.size(300.dp, 97.dp),
                    tone = if (inSeries) PitTone.DANGER else PitTone.CHOICE) {
                    if (inSeries) asking = true else if (state.paused) game.returnToLobby()
                }
            }
        }
    }
}

/** The tile and the title under it. The web leans the two as ONE block, about the middle of both. */
@Composable
private fun PauseHeading(title: String, em: Float) {
    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy((0.32f * em).dp)) {
        PitPauseTile(em, Modifier.offset(x = (0.081f * em).dp))
        PitText(Copy.upper(title), em, 1000, Modifier.offset(x = (-0.145f * em).dp), tracking = -0.05f * em, skew = 8f)
    }
}

@Composable
private fun PauseButtons(content: @Composable RowScope.() -> Unit) =
    Row(Modifier.offset(x = (-1).dp), horizontalArrangement = Arrangement.spacedBy(16.dp), content = content)
