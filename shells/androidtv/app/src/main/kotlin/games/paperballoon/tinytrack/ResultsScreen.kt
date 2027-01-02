package games.paperballoon.tinytrack

import android.os.SystemClock
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.EaseOut
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.unit.dp
import androidx.compose.ui.util.lerp
import androidx.compose.ui.zIndex
import kotlinx.coroutines.delay
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

// Every number below is the web's box at 1920x1080 (`#results` in display.css, whose
// sizes are multiples of `--u`).

/** The left half's axis. */
private const val LEFT = 473f

private const val LIST_X = 942.9f
private const val LIST_W = 871.5f
private const val LIST_Y = 108f
private const val LIST_H = 864f
private const val LIST_GAP = 7.104f

/** Where a row's last figure ends. */
private const val TRAIL_END = 1792.3f

/** `.res-trail`'s type, the gap between its cells, and its total cell. */
private const val TRAIL = 36.67f
private const val CELL_GAP = 24.9f
private const val TOTAL_WIDTH = 154f

/** The time cell's width beside a final's "+N pts", so the gains line up. */
private const val TIME_WIDTH = 137.5f

/** `.res-gain`: its type, and its width in em of it, which holds the widest gain the
 *  ladder pays (`tests/points-ladder.test.js`). */
private const val GAIN = 29.34f
private const val GAIN_WIDTH_EM = 2.7f

/** Both the results screen and the final podium fade in over this interval. */
internal const val RESULTS_FADE_MS = 320

// The reveal's timings, as shares of the model's hold on the race rows. The WEB's
// numbers; `tests/shell-parity.test.js` fails if they drift.
/** The count, and the glide that rides it. */
private const val TALLY_OF_PHASE = 0.28
/** Fade the race rows before standings, or the whole board before the podium. */
private const val FADE_OF_PHASE = 0.055
/** From the settled totals to the settled callback, so both they and the button's
 *  first fill are on the glass before anything blocks the thread. */
private const val SETTLE_DELAY_MS = 250L

/** How long the standings stand before they count: the web's rows take this long to
 *  slap in. Here they are simply there. */
private const val ARRIVAL_MS = 500L

private val EASE_IN = CubicBezierEasing(0.42f, 0f, 1f, 1f)
private val EASE_IN_OUT = CubicBezierEasing(0.42f, 0f, 0.58f, 1f)

/**
 * The board after a race, on opaque paper: the story on the left, the field on the right.
 *
 * A single race has one beat. A CUP BOARD HAS TWO (`ttp_ui.h`): `raceRows`, who won the
 * RACE, for `racePhaseMs`; then, after a cut, the cup. Between races that is the
 * standings, in the order they stood in before this race: every row GLIDES ONCE to its
 * new place while its points count into its total. After the last race it is the podium,
 * which has its final totals from the start. `pointsBefore` is on every points row, so
 * no shell subtracts `gained` for itself.
 *
 * Nothing recomposes per frame: the glide is read in placement, and a figure only when
 * it moves by a whole point.
 */
@Composable
fun ResultsScreen(state: GameState, game: GameCoordinator) {
    val results = state.results ?: return
    // The overlay lives for one board. A rejoin can update its labels
    // without restarting the reveal or delaying the next race.
    var cup by remember { mutableStateOf(false) }
    val phaseAlpha = remember { Animatable(1f) }
    val tally = remember { Animatable(0f) }
    val fill = remember { mutableIntStateOf(0) }

    DisposableEffect(Unit) {
        onDispose { PitArt.release(PitArt.Kind.FEATURE, PitArt.Kind.CAR, PitArt.Kind.CAR_RIGHT, PitArt.Kind.TROPHY) }
    }
    // The field as it finished: a player who leaves under the board keeps their car on it.
    val drove = remember(results) { state.carLooks }
    fun car(row: GameState.ResultsView.Row) = drove[row.id]
    // What the champion takes home. Only a human does.
    val trophy = results.cupId
        ?.takeIf { id -> state.cups.any { it.id == id } && results.listRows.any { it.medal == 1 && !it.ai } }
        ?.let { PitArt.trophy(it) }

    LaunchedEffect(Unit) {
        if (!results.twoPhase) return@LaunchedEffect
        // Asked for now, so the second beat's pictures are decoded when it cuts in.
        results.next?.trackId?.let { PitArt.bitmap(PitArt.trackFeature(it)) }
        for (row in results.listRows) if (row.medal != null) car(row)?.let { PitArt.bitmap(stepCar(row, it)) }
        trophy?.let { PitArt.bitmap(it) }
        if (state.boardHold) return@LaunchedEffect

        delay(results.racePhaseMs.toLong())
        phaseAlpha.animateTo(0f, tween((results.racePhaseMs * FADE_OF_PHASE).toInt(), easing = EASE_IN))
        cup = true
        // THE PHONES TURN WITH THIS BOARD. They were handed it when the race ended, and
        // `settled` is their cue to stop reporting the race and report the cup: sent
        // early it crowns a champion on four phones before the TV does. Which boards it
        // means anything for is the model's answer, so every reveal calls it.
        if (results.podium) {
            game.settleStandings()
            phaseAlpha.animateTo(1f, tween(RESULTS_FADE_MS, easing = EaseOut))
            return@LaunchedEffect
        }
        delay(ARRIVAL_MS)
        // By the clock, so a starved thread skips ahead and still lands in time.
        tally.animateTo(1f, tween((results.racePhaseMs * TALLY_OF_PHASE).toInt(), easing = LinearEasing))
        val settledAt = SystemClock.elapsedRealtime()
        delay(SETTLE_DELAY_MS)
        game.settleStandings()
        // "Next race" fills up to the moment the race starts by itself.
        val left = (state.intermissionDeadline ?: return@LaunchedEffect) - settledAt
        for (step in 1..6) {
            delay((settledAt + left * step / 6 - SystemClock.elapsedRealtime()).toLong())
            fill.intValue = step
        }
    }

    val podium = cup && results.podium
    // Cover the swap, including the moving button, with one paper-coloured
    // draw. Keep the 3D surface covered and the same focus target alive.
    val paper = Tokens.pit.paper
    Box(Modifier.fillMaxSize().background(paper).drawWithContent {
        drawContent()
        if (results.podium && phaseAlpha.value < 1f) drawRect(paper, alpha = 1f - phaseAlpha.value)
    }) {
        if (podium) {
            Podium(results, trophy, ::car)
        } else {
            Story(state, results, cup, ::car)
            if (cup) Standings(results, { tally.value }, ::car)
            else RaceRows(results, { if (results.podium) 1f else phaseAlpha.value }, ::car)
        }

        // Focused from the start. Before the podium New game is neither drawn nor live,
        // or an early press skips the cup's winner; the focus stays where it will stand.
        val held = results.podium && !cup
        PitButton(
            Copy.newGame(results.newGameKey),
            Modifier.at(
                if (podium) 780.3f else 293.3f,
                if (podium) 927f else if (results.sub != null) 882.3f else 884.9f,
            ).size(359.4.dp, 87.1.dp).drawWithContent { if (!held) drawContent() }.focusRequester(firstFocus(state)),
            size = 34.56f,
            fill = if (results.next != null) ({ fill.intValue / 6f }) else null,
        ) {
            // WHICH of the two it does is the model's answer, carried in the key.
            if (held) return@PitButton
            if (results.newGameKey == "next_race") game.advanceSeriesRace()
            else game.returnToLobby()
        }
    }
}

// -- the left half -------------------------------------------------------------

/**
 * What the beat is about: the race's winner and their car, then the next circuit. Title,
 * picture, caption and button stand on the same px in both, so only what they say changes.
 */
@Composable
private fun Story(
    state: GameState, results: GameState.ResultsView, cup: Boolean,
    car: (GameState.ResultsView.Row) -> CarLook?,
) {
    val sub = results.sub
    // Without the cup's line over it, the column is a little shorter and stands lower.
    val titleY = if (sub != null) 177.3f else 185.3f
    val pictureY = if (sub != null) 294f else 299.3f
    val captionY = if (sub != null) 783.6f else 788.9f
    if (sub != null) {
        val line = Copy.upper(Copy.sub(sub.key, sub.cupName, sub.race, sub.of))
        PitText(line, 26.3f, 950, Modifier.at(LEFT - pitWidth(line, 26.3f, 950, 2.37f) / 2, 110.7f),
            color = Tokens.pit.ink2, tracking = 2.37f, line = PIT_LINE_NORMAL)
    }
    val title = Copy.title(if (cup || !results.twoPhase) results.titleKey else results.raceTitleKey,
        results.cupName, singleTrack = if (sub == null) state.track?.name else null)
    PitText(Copy.upper(title), 84.3f, 1000, Modifier.at(LEFT, titleY, 0.5f), tracking = -4.64f, skew = 8f)

    val picture = Modifier.at(165.8f, pictureY).size(614.4.dp, 460.8.dp)
    if (cup) {
        val next = results.next ?: return
        next.trackId?.let { PitPicture(PitArt.trackFeature(it), picture) }
        val label = pitWidth(Copy.nextUp, 31.68f, 820)
        val x = LEFT - (label + pitWidth(next.trackName, 39.28f, 1000)) / 2
        // One baseline under two sizes.
        PitText(Copy.nextUp, 31.68f, 820, Modifier.at(x, captionY + 8), color = Tokens.pit.ink2, line = PIT_LINE_NORMAL)
        PitText(next.trackName, 39.28f, 1000, Modifier.at(x + label, captionY), line = PIT_LINE_NORMAL)
    } else {
        val winner = (if (results.twoPhase) results.raceRows else results.listRows)
            .firstOrNull { !it.joining } ?: return
        car(winner)?.let { PitPicture(PitArt.car(it), picture) }
        if (winner.finished) WinnerLine(winner.name, 46.08f, -1.84f, LEFT, captionY, maxWidth = 698f)
    }
}

/** "Ava wins!" ("Vince Ava!"), centred on [middle]. A name too long for [maxWidth] is cut, the rest never is. */
@Composable
private fun WinnerLine(
    name: String, size: Float, tracking: Float, middle: Float, y: Float, maxWidth: Float, skew: Float = 0f,
    upper: Boolean = false,
) {
    fun cased(text: String) = if (upper) Copy.upper(text) else text
    fun width(text: String) = if (text.isEmpty()) 0f else pitWidth(text, size, 1000, tracking)
    val (before, after) = Copy.wins
    val (pre, post) = cased(before.trim()) to cased(after.trim())
    val preWidth = width(pre) + if (before.endsWith(' ')) 0.22f * size else 0f
    val gap = if (after.startsWith(' ')) 0.22f * size else 0f
    val nameMax = maxWidth - preWidth - gap - width(post)
    val nameWidth = min(width(cased(name)), nameMax)
    val x = middle - (preWidth + nameWidth + gap + width(post)) / 2
    if (pre.isNotEmpty()) PitText(pre, size, 1000, Modifier.at(x, y), tracking = tracking, line = 1.1f, skew = skew)
    PitText(cased(name), size, 1000, Modifier.at(x + preWidth, y), tracking = tracking, line = 1.1f, skew = skew,
        maxWidth = nameMax)
    PitText(post, size, 1000, Modifier.at(x + preWidth + nameWidth + gap, y), tracking = tracking, line = 1.1f, skew = skew)
}

// -- the list ------------------------------------------------------------------

/** The field shares the list's height, however many it is. */
private class Slots(rows: Int) {
    val height = (LIST_H - LIST_GAP * (rows - 1)) / rows
    fun y(slot: Int) = LIST_Y + slot * (height + LIST_GAP)
}

/** Beat one, and all of a single race: the finishing order and its times. */
@Composable
private fun RaceRows(
    results: GameState.ResultsView, alpha: () -> Float, car: (GameState.ResultsView.Row) -> CarLook?,
) {
    val rows = if (results.twoPhase) results.raceRows else results.listRows
    val slots = Slots(rows.size)
    Box(Modifier.fillMaxSize().graphicsLayer {
        this.alpha = alpha()
        // No offscreen buffer the size of the screen for a fade this short.
        compositingStrategy = CompositingStrategy.ModulateAlpha
    }) {
        rows.forEachIndexed { i, row ->
            val last = if (row.joining) Copy.nextRace
                else row.time?.takeIf { row.finished }?.let { Copy.seconds(it) } ?: Copy.dnf
            // A final has no tally to show them in, so its gains stand beside the times.
            val gain = row.gained?.takeIf { results.podium && it > 0 }?.let { Copy.gainedPoints(it) }
            val lastWidth = pitWidth(last, TRAIL, 960)
            val gainWidth = gain?.let { pitWidth(it, GAIN, 960) } ?: 0f
            val trail = if (gain == null) lastWidth
                else TIME_WIDTH + CELL_GAP + max(GAIN * GAIN_WIDTH_EM, gainWidth)
            // On whole px, as a browser stands a row it animates in.
            val y = slots.y(i).roundToInt().toFloat()
            BoardRow(row, i + 1, car(row), slots.height, trail, { y }) { ink, cell ->
                PitText(last, TRAIL, 960, cell(TRAIL_END - lastWidth, TRAIL), color = ink, line = PIT_LINE_NORMAL)
                if (gain != null) {
                    PitText(gain, GAIN, 960, cell(TRAIL_END - TIME_WIDTH - CELL_GAP - gainWidth, GAIN),
                        color = ink, line = PIT_LINE_NORMAL)
                }
            }
        }
    }
}

/**
 * The cup's table. [tally] runs 0 to 1 once: at its first step every row takes its final
 * rank and starts for its final place, and the points land as the rows do.
 */
@Composable
private fun Standings(
    results: GameState.ResultsView, tally: () -> Float, car: (GameState.ResultsView.Row) -> CarLook?,
) {
    val rows = results.listRows
    val slots = Slots(rows.size)
    // Which slot each row came in on. The sort is stable, so the model's order breaks a
    // tie; a joiner raced nothing and stays under the field.
    val before = remember(results) {
        val order = rows.indices.sortedWith(compareBy({ rows[it].joining }, { -(rows[it].pointsBefore ?: 0) }))
        rows.indices.map { order.indexOf(it) }
    }
    val placed by remember(results) { derivedStateOf { tally() > 0f } }
    val settled by remember(results) { derivedStateOf { tally() >= 1f } }
    rows.forEachIndexed { i, row ->
        key(row.id) {
            val owed = max(0, (row.points ?: 0) - (row.pointsBefore ?: 0))
            // WHOLE points, each row at its own rate.
            val counted by remember(row) { derivedStateOf { floor(tally() * owed).toInt() } }
            val trail = if (row.joining) pitWidth(Copy.nextRace, TRAIL, 960)
                else max(totalWidth(row.pointsBefore ?: 0), totalWidth(row.points ?: 0)) + CELL_GAP + GAIN * GAIN_WIDTH_EM
            BoardRow(row, (if (placed) i else before[i]) + 1, car(row), slots.height, trail,
                { lerp(slots.y(before[i]), slots.y(i), EASE_IN_OUT.transform(tally())) },
                // Of two rows that cross, the climber ENDS higher and passes in front.
                Modifier.zIndex(-i.toFloat()),
            ) { ink, cell ->
                Figures(row, owed, { counted }, { settled }, ink, cell)
            }
        }
    }
}

/** The total's column: a long word (Russian's "очков") outgrows the usual one. */
private fun totalWidth(points: Int) = max(TOTAL_WIDTH, pitWidth(Copy.points(points), TRAIL, 960))

/** A standings row's figures, on their own so that a counted point recomposes only them. */
@Composable
private fun Figures(
    row: GameState.ResultsView.Row, owed: Int, counted: () -> Int, settled: () -> Boolean,
    ink: Color, cell: (Float, Float) -> Modifier,
) {
    val points = (row.pointsBefore ?: 0) + counted()
    val total = if (row.joining) Copy.nextRace else Copy.points(points)
    PitText(total, TRAIL, 960, cell(TRAIL_END - pitWidth(total, TRAIL, 960), TRAIL), color = ink, line = PIT_LINE_NORMAL)
    // Gone once it is counted out: "+0" would read as having scored nothing.
    if (!row.joining && !settled()) {
        val gain = Copy.gained(owed - counted())
        PitText(gain, GAIN, 960, cell(TRAIL_END - totalWidth(points) - CELL_GAP - pitWidth(gain, GAIN, 960), GAIN),
            color = ink, line = PIT_LINE_NORMAL)
    }
}

/**
 * One strip of the list: rank, car, name, and the figures [trail] draws in the last
 * [trailWidth] px. A player's whole row is their livery's tint and a bot's is white; a
 * late joiner has no strip, no car and no rank. [y] is read in placement and draw.
 *
 * `cell(x, size)` is where a line of [PitText] of that size stands in the row.
 */
@Composable
private fun BoardRow(
    row: GameState.ResultsView.Row, rank: Int, car: CarLook?, height: Float, trailWidth: Float,
    y: () -> Float, modifier: Modifier = Modifier,
    trail: @Composable (ink: Color, cell: (Float, Float) -> Modifier) -> Unit,
) {
    val ink = if (row.joining) Tokens.pit.ink2 else Tokens.pit.ink
    val fill = if (row.ai) Color.White else Tokens.pit.tint("rowTint", row.colorIndex)
    // A browser's lengths are rounded down to 1/64 px, which settles a row that lands on half a px.
    val cell = { x: Float, size: Float -> Modifier.at(x) { y() + (height - pitLine(size)) / 2 - 0.01f } }
    Box(modifier.drawBehind {
        if (row.joining) return@drawBehind
        val left = LIST_X.dp.roundToPx().toFloat()
        val top = y().dp.roundToPx().toFloat()
        drawRoundRect(fill, Offset(left, top),
            Size((LIST_X + LIST_W).dp.roundToPx() - left, (y() + height).dp.roundToPx() - top),
            CornerRadius(13.8.dp.toPx()))
    }) {
        val rankText = if (row.joining) Copy.joinerRank else rank.toString()
        PitText(rankText, 33.6f, 1000, cell(983.9f - pitWidth(rankText, 33.6f, 1000) / 2, 33.6f),
            color = ink, line = PIT_LINE_NORMAL)
        val picture = car != null && !row.ai && !row.joining
        if (picture) {
            // Never taller than its row, however many there are.
            val h = min(73.1f, height * 0.93f)
            PitPicture(PitArt.carRow(car),
                Modifier.at(1039.7f) { y() + (height - h) / 2 }.size(115.2.dp, h.dp))
        } else if (row.ai) {
            PitText(Copy.cpuTag, 21.12f, 960, cell(1074.8f, 21.12f), color = Tokens.pit.ink2,
                line = PIT_LINE_NORMAL)
        }
        val nameX = if (picture || row.ai) 1169.6f else 1039.7f
        PitText(row.name, 37.82f, 960, cell(nameX, 37.82f), color = ink, tracking = -1.13f,
            line = PIT_LINE_NORMAL, maxWidth = TRAIL_END - trailWidth - 14.8f - nameX)
        trail(ink, cell)
    }
}

// -- the podium ----------------------------------------------------------------

/**
 * A step, on whole px as a browser stands what it animates in: its box (all stand on
 * [STEP_FOOT]), its car's, its type sizes, its lines.
 */
private data class Step(
    val x: Float, val y: Float, val w: Float,
    val carX: Float, val carY: Float, val carW: Float, val carH: Float,
    val rank: Float, val name: Float, val points: Float,
    val rankY: Float, val nameY: Float, val pointsY: Float,
)

private const val STEP_FOOT = 770f

private val STEPS = listOf(
    Step(669f, 514f, 582.5f, 707.5f, 217f, 505f, 320.5f, 143.04f, 61.06f, 37.25f, 576f, 581f, 663f),
    Step(173f, 586f, 488f, 217.1f, 356f, 399.4f, 253.5f, 109.44f, 47.62f, 31.68f, 627f, 631f, 692f),
    Step(1259f, 604f, 488f, 1303.5f, 374f, 399.4f, 253.5f, 109.44f, 47.62f, 31.68f, 636f, 640f, 701f),
)

/** The same where a trophy stands beside the first car (`#results-list:has(#cup-award)`). */
private val AWARD_STEPS = listOf(
    STEPS[0].copy(x = 621f, w = 677f, carX = 609.3f),
    STEPS[1].copy(w = 441f, carX = 193.5f),
    STEPS[2].copy(x = 1306f, w = 441f, carX = 1327.1f),
)

/** The second step's car drives in from the left: a render of its own, so its number reads right. */
private fun stepCar(row: GameState.ResultsView.Row, look: CarLook) =
    if (row.medal == 2) PitArt.carRight(look) else PitArt.car(look)

@Composable
private fun Podium(
    results: GameState.ResultsView, trophy: PitArt.Art?, car: (GameState.ResultsView.Row) -> CarLook?,
) {
    Confetti()
    PitText(Copy.upper(Copy.title(results.titleKey, results.cupName)), 25.54f, 1000,
        Modifier.at(960f, 65.9f, 0.5f), color = Tokens.pit.ink2, tracking = 2.55f)
    val (medals, rest) = results.listRows.partition { it.medal != null }
    medals.firstOrNull { it.medal == 1 }?.let {
        WinnerLine(it.name, 102.14f, -5.11f, 960f, 100f, maxWidth = 1451.8f, skew = 8f, upper = true)
    }
    val steps = if (trophy == null) STEPS else AWARD_STEPS
    for (row in medals) PodiumStep(steps[row.medal!! - 1], row, car(row))
    trophy?.let { Award(it) }

    // Past six, the cards shrink together.
    val em = if (rest.size > 6) 0.8f else 1f
    val w = (1574.4f - 10.56f * (rest.size - 1)) / rest.size
    rest.forEachIndexed { i, row ->
        PodiumCard(row, rank = medals.size + i + 1, x = (172.8f + i * (w + 10.56f)).roundToInt().toFloat(), w, em)
    }
}

@Composable
private fun PodiumStep(step: Step, row: GameState.ResultsView.Row, car: CarLook?) {
    val fill = if (row.ai) Tokens.pit.rowTintBot else Tokens.pit.tint("rowTint", row.colorIndex)
    Box(Modifier.at(step.x, step.y).size(step.w.dp, (STEP_FOOT - step.y).dp)
        .background(fill, RoundedCornerShape(29.8.dp, 29.8.dp, 10.dp, 10.dp)))
    car?.let { PitPicture(stepCar(row, it), Modifier.at(step.carX, step.carY).size(step.carW.dp, step.carH.dp)) }

    // The numeral and the two lines beside it are centred together.
    val rank = row.medal.toString()
    val tracking = -0.03f * step.name
    val rankWidth = pitWidth(rank, step.rank, 1000)
    val room = step.w - 2 * 26.9f - rankWidth - 25f
    val lines = min(room, max(pitWidth(row.name, step.name, 960, tracking), scoreWidth(row, step.points)))
    val x = step.x + (step.w - rankWidth - 25f - lines) / 2
    PitText(rank, step.rank, 1000, Modifier.at(x, step.rankY), color = Tokens.pit.ink, skew = 8f)
    val linesX = x + rankWidth + 25f
    PitText(row.name, step.name, 960, Modifier.at(linesX, step.nameY), color = Tokens.pit.ink,
        tracking = tracking, line = 1.1f, maxWidth = room)
    Score(row, linesX, step.pointsY, step.points)
}

/**
 * `#cup-award`: the cup's trophy on a soft ground in front of the champion's car, under three
 * stars. It stands still, and the web's blurred shadows under the cars are left out.
 */
@Composable
private fun Award(trophy: PitArt.Art) {
    val ink = Tokens.pit.ink
    Box(Modifier.at(1043.8f, 531.3f).size(186.8.dp, 25.9.dp).drawBehind {
        val r = size.width / 2
        scale(1f, size.height / size.width) {
            drawCircle(Brush.radialGradient(listOf(ink.copy(alpha = 0.314f), ink.copy(alpha = 0f)), center, r), r)
        }
    })
    val box = Modifier.size(245.75.dp)
    // Its hard shadow falls 2 px right and 3 down, as the browser rounds it.
    PitPicture(trophy, Modifier.at(1016f, 314f).then(box), tint = ink.copy(alpha = 0.28f))
    PitPicture(trophy, Modifier.at(1014f, 311f).then(box))
    PitStar(45.4.dp, Modifier.at(1056.1f, 287.8f).tilt(-14f), edge = 1.2f)
    PitStar(60.dp, Modifier.at(1107.2f, 264f), edge = 1.2f)
    PitStar(45.4.dp, Modifier.at(1172.9f, 287.8f).tilt(14f), edge = 1.2f)
}

/** One of the others, in the row along the foot; a late joiner's has no ground. */
@Composable
private fun PodiumCard(row: GameState.ResultsView.Row, rank: Int, x: Float, w: Float, em: Float) {
    val h = 100.8f * em
    val y = if (em < 1f) 815f else 795f
    val ink = if (row.joining) Tokens.pit.ink2 else Tokens.pit.ink
    if (!row.joining) {
        Box(Modifier.at(x, y).size(w.dp, h.dp).background(
            if (row.ai) Color.White else Tokens.pit.tint("rowTint", row.colorIndex),
            RoundedCornerShape((13.8f * em).dp)))
    }
    val size = 36.86f * em
    PitText(if (row.joining) Copy.joinerRank else rank.toString(), size, 1000,
        Modifier.at(x + 41.9f * em, if (em < 1f) 840f else 825f, 0.5f), color = ink, skew = 8f)
    val linesX = x + 86.6f * em
    PitText(row.name, 31.49f * em, 960, Modifier.at(linesX, if (em < 1f) 826f else 808f), color = ink,
        tracking = -0.94f * em, line = 1.1f, maxWidth = w - 97.2f * em)
    Score(row, linesX, if (em < 1f) 857f else 847f, 25.34f * em, ink)
}

private fun score(row: GameState.ResultsView.Row) =
    if (row.joining) Copy.nextRace else Copy.points(row.points ?: 0)

/** The bot's tag after its points, in em of its own type: `.res-trail::after`. */
private const val TAG_TYPE = 0.68f
private const val TAG_GAP = 0.42f
private const val TAG_PAD_X = 0.34f
private const val TAG_PAD_Y = 0.08f

private fun tagWidth(size: Float) = pitWidth(Copy.cpuTag, size, 950) + 2 * TAG_PAD_X * size

private fun scoreWidth(row: GameState.ResultsView.Row, size: Float) =
    pitWidth(score(row), size, 960) + if (row.ai) TAG_GAP * size + tagWidth(TAG_TYPE * size) else 0f

@Composable
private fun Score(row: GameState.ResultsView.Row, x: Float, y: Float, size: Float, ink: Color = Tokens.pit.ink) {
    PitText(score(row), size, 960, Modifier.at(x, y), color = ink, line = PIT_LINE_NORMAL)
    if (!row.ai) return
    val type = TAG_TYPE * size
    val w = tagWidth(type)
    val h = pitLine(type) + 2 * TAG_PAD_Y * type
    val left = x + scoreWidth(row, size) - w
    val middle = y + pitLine(size) / 2
    Box(Modifier.at(left, middle - h / 2).size(w.dp, h.dp)
        .background(Tokens.pit.surface2, RoundedCornerShape((0.3f * type).dp)))
    PitText(Copy.cpuTag, type, 950, Modifier.at(left + TAG_PAD_X * type, middle - pitLine(type) / 2),
        color = Tokens.pit.ink2, line = PIT_LINE_NORMAL)
}
