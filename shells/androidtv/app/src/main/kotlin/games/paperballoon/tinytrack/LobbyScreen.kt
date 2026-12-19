package games.paperballoon.tinytrack

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.layoutId
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import kotlin.math.roundToInt

// Every number below is the web's box at 1920x1080 (`#lobby` in display.css, whose
// sizes are multiples of `--u`). RAIL and DOCK_Y are the edges of the window the
// engine draws the attract race in (`ttp_display_stage`, set by DisplayHost).
private const val RAIL = 460.8f
private const val DOCK_Y = 820.8f
private const val SEAT = 360f

/** `line-height: normal`, with room for the face's own line at every size here. */
private const val NORMAL = 1.4f

/**
 * Stand this at ([x], [y]) of the SCREEN, [align] of its width to the left of [x] (0.5
 * centres it there). Placed once from the full coordinate: an offset inside an offset
 * rounds twice, and half of this board came out a px off.
 */
private fun Modifier.at(x: Float, y: Float, align: Float = 0f): Modifier = layout { measurable, _ ->
    val it = measurable.measure(Constraints())
    layout(0, 0) { it.place((x.dp.toPx() - it.width * align).roundToInt(), y.dp.roundToPx()) }
}

/** An item's exact CSS box in a [FlexRow], and a gap before it that is not the row's. */
private class Flex(val w: Float, val h: Float, val gap: Float? = null)

/**
 * A row [height] tall and centred on [middle] of the SCREEN, each item at the px its own
 * coordinate rounds to: a Row rounds every width and gap, and the last chip of the
 * pick pill stood two px off. What is not a whole px wide says so by a [Flex] layoutId.
 * A [ground] is drawn behind it all, [start] and [end] past the items.
 */
@Composable
private fun FlexRow(
    middle: Float, y: Float, height: Float, gap: Float, start: Float = 0f, end: Float = 0f,
    ground: Modifier = Modifier, items: @Composable () -> Unit,
) {
    Layout({ Box(ground); items() }) { measurables, _ ->
        val row = measurables.drop(1).map { it.measure(Constraints()) }
        val boxes = row.mapIndexed { i, it ->
            measurables[i + 1].layoutId as? Flex ?: Flex(it.width.toDp().value, it.height.toDp().value)
        }
        val gaps = boxes.mapIndexed { i, it -> if (i == 0) 0f else it.gap ?: gap }
        val width = start + boxes.sumOf { it.w.toDouble() }.toFloat() + gaps.sum() + end
        var x = middle - width / 2
        val back = measurables[0].measure(Constraints.fixed(width.dp.roundToPx(), height.dp.roundToPx()))
        layout(0, 0) {
            back.place(x.dp.roundToPx(), y.dp.roundToPx())
            x += start
            row.forEachIndexed { i, it ->
                x += gaps[i]
                it.place(x.dp.roundToPx(), (y + (height - boxes[i].h) / 2).dp.roundToPx())
                x += boxes[i].w
            }
        }
    }
}

/**
 * The lobby: the join ticket over the cup shelf down the left, the seats along the
 * foot, and between them a window onto the attract race. The rail and the dock are
 * OPAQUE and stay out of the window, so nothing here is blended over the live
 * picture but the pick pill and the info key. Nothing animates: it recomposes on a
 * roster, pick, progress or preview change, and those are cuts on the web too.
 *
 * **THERE IS NO START BUTTON ON THIS BOARD, and its absence is the design.** The
 * host's phone has one (`MSG.START_GAME`), which this display obeys. A second one
 * here would skip the "who": whoever holds the remote would start the race.
 */
@Composable
fun LobbyScreen(state: GameState) {
    DisposableEffect(Unit) {
        onDispose { PitArt.release(PitArt.Kind.MINIATURE, PitArt.Kind.PILL, PitArt.Kind.WORDMARK) }
    }
    Box(Modifier.fillMaxSize()) {
        FocusPark(state)
        if (!state.sceneVisible) WindowPhoto()
        TicketRail(state)
        SeatDock(state)
        state.cupSlot?.let { PickPill(it) }
        InfoKey(
            Modifier.align(Alignment.TopEnd)
                .padding(end = Tokens.safeMarginX, top = Tokens.safeMarginY)
        ) { state.infoPath = listOf(GameState.InfoRoute.Info) }
    }
}

/**
 * A FOCUS STOP THAT DRAWS NOTHING, holding the remote at the foot of the board
 * while the lobby is just standing there. Compose gives focus to the first
 * focusable the moment the window takes it, so with the info key alone the lobby
 * would open with that key lit up.
 *
 * IT ASKS FOR FOCUS rather than relying on being first, which was measured not to
 * be enough: when the cover lifts, and again when an info page or the link overlay
 * closes and takes its own focused control with it.
 *
 * Along the BOTTOM EDGE, so Up from here is the key. Select on it does nothing,
 * deliberately: the board has no default action.
 */
@Composable
private fun FocusPark(state: GameState) {
    val park = remember { FocusRequester() }
    val pageOnTop = state.infoPath.isNotEmpty()
    LaunchedEffect(state.cover, pageOnTop, state.link == null) {
        if (state.cover != "boot" && !pageOnTop && state.link == null) park.requestFocus()
    }
    Box(
        Modifier.offset(y = 1040.dp).fillMaxWidth().height(40.dp)
            .focusRequester(park).focusable()
    )
}

/** The photograph that stands in the window until the first scene does. */
@Composable
private fun WindowPhoto() {
    DisposableEffect(Unit) {
        onDispose { PitArt.release(PitArt.Kind.PHOTO) }
    }
    PitPicture(PitArt.photo,
        Modifier.at(RAIL, 0f).size((1920 - RAIL).dp, DOCK_Y.dp).background(Tokens.pit.paper))
}

// -- the rail ------------------------------------------------------------------

@Composable
private fun TicketRail(state: GameState) {
    Box(Modifier.size(RAIL.dp, 1080.dp).background(Color.White))
    PitWordmark(261.1.dp, Modifier.at(102.7f, 22.8f))
    JoinCode(state)
    if (state.cups.isNotEmpty()) CupShelf(state)
}

/** The QR in its corner brackets and the address under it. Until the room opens the
 *  same boxes hold an empty square and "Loading…", so nothing moves when it does. */
@Composable
private fun JoinCode(state: GameState) {
    val red = Tokens.pit.red
    Canvas(Modifier.at(59.7f, 151.7f).size(341.4.dp)) {
        val arm = 33.6.dp.toPx()
        val w = 5.4.dp.toPx()
        for (x in listOf(0f, 1f)) for (y in listOf(0f, 1f)) {
            fun bar(bw: Float, bh: Float) = drawRect(red,
                Offset(x * (size.width - bw), y * (size.height - bh)), Size(bw, bh))
            bar(arm, w)
            bar(w, arm)
        }
    }
    val box = Modifier.at(73.9f, 165.9f).size(313.dp)
    val qr = state.joinQr
    if (qr == null) Box(box.background(Tokens.pit.surface2))
    else Image(
        bitmap = remember(qr) { qr.asImageBitmap() },
        contentDescription = null,
        modifier = box,
        // FILTERED, deliberately: this is a heavy DOWNSCALE, and point-sampling one
        // thins or merges modules, which no decoder gets back. A softened edge costs
        // nothing.
        filterQuality = FilterQuality.High,
        contentScale = ContentScale.Fit,
    )
    val middle = RAIL / 2
    if (state.joinUrl.isEmpty()) {
        PitText(Copy.loading, 23.8f, 820, Modifier.at(middle, 581.4f, 0.5f),
            color = Tokens.pit.ink2, tracking = -0.83f, line = 1.1f)
        return
    }
    PitText(Copy.scanPrompt, 30.7f, 960, Modifier.at(middle, 510.6f, 0.5f), tracking = -1.23f, line = 1.15f)
    PitText(joinHost(state.joinUrl, state.roomCode), 23.8f, 820, Modifier.at(middle, 553.2f, 0.5f),
        color = Tokens.pit.ink2, tracking = -0.83f, line = 1.1f, maxWidth = 423.9f)
    PitText(state.roomCode, 47.6f, 1000, Modifier.at(middle, 583.6f, 0.5f), tracking = 3.81f, line = 1.1f)
}

/**
 * The ticket's host line: what a person would TYPE, which is not what the QR
 * carries. No scheme, no `?pbp=androidtv` from the launcher contract, and no room
 * code, which has a line of its own under this one.
 */
private fun joinHost(joinUrl: String, roomCode: String): String {
    val uri = android.net.Uri.parse(joinUrl)
    return ((uri.host ?: joinUrl) + (uri.path ?: "")).removeSuffix(roomCode)
}

/**
 * `.cup-shelf`: the couch's record, on the couch's screen. Five fixed rows that
 * never move or reorder; the stars, the lock and its count are derived in C++, and
 * so is the row that is marked ([GameState.shelfMark]).
 */
@Composable
private fun CupShelf(state: GameState) {
    val pit = Tokens.pit
    Box(Modifier.at(41.6f, 658.8f).size(377.7.dp, pitEdge).background(pit.hairline))
    PitText(Copy.cups, 32.6f, 1000, Modifier.at(41.6f, 668.6f), tracking = -1.31f, line = NORMAL)
    Row(Modifier.at(419.2f, 672.1f, 1f)) {
        // Where the star the web types lands, and as large.
        PitStar(33.6.dp, Modifier.offset(x = (-8).dp, y = 1.dp))
        PitText(Copy.starCount(state.starsEarned, state.starsTotal), 28.1f, 1000, line = NORMAL)
    }
    state.cups.forEachIndexed { i, cup ->
        val y = 721.5f + 66.32f * i
        val marked = cup.id == state.shelfMark.cupId
        val subtitle = if (marked) state.shelfMark.subtitle else null
        if (marked) {
            Box(Modifier.at(26.9f, y).size(407.dp, 66.3.dp).background(pit.sky, RoundedCornerShape(16.5.dp)))
        }
        PitPicture(PitArt.cup(cup.id), Modifier.at(34.6f, y + 1.3f).size(82.4.dp, 63.7.dp))
        PitText(
            Copy.shortCup(cup.name), 27.5f, 930,
            Modifier.at(132f, y + if (subtitle != null) 6.2f else 18.1f),
            color = if (marked) pit.turnInk else if (cup.locked) pit.ink2 else pit.ink,
            tracking = -0.69f, line = 1.1f,
        )
        if (subtitle != null) {
            PitText(subtitle, 21.4f, 830, Modifier.at(132f, y + 36.4f), color = pit.ink2,
                tracking = -0.69f, line = 1.1f)
        }
        if (cup.locked) {
            LockGlyph(Modifier.at(313.6f, y + 20.1f), 26.1.dp, pit.ink)
            PitStar(26.1.dp, Modifier.at(346.9f, y + 20.1f))
            PitText(Copy.starCount(cup.unlockDone, cup.unlockNeed), 26.1f, 930,
                Modifier.at(418.1f, y + 18.8f, 1f), color = pit.ink2, tracking = -0.69f, line = 1.1f)
        } else {
            for (k in 0..2) PitStar(27.5.dp, Modifier.at(328.8f + 31.3f * k, y + 19.4f), on = k < cup.stars)
        }
    }
}

// -- the window ----------------------------------------------------------------

/**
 * What the host picked, over the foot of the picture: a cup or a circuit with its
 * outlines, or a surprise run with an unknown chip per race. No shadow under it
 * here, as anywhere in this shell.
 */
@Composable
private fun PickPill(slot: GameState.CupSlot) {
    val endless = slot.racesKey == "endless"
    val (picture, name) = when (slot.nameKey) {
        "tour" -> PitArt.glyph("world-tour") to Copy.worldTour
        "random" -> if (endless) PitArt.glyph("endless") to Copy.endlessRun
            else PitArt.glyph("random") to Copy.random
        "track" -> slot.maps.firstOrNull()?.trackId?.let { PitArt.trackPill(it) } to slot.name
        else -> slot.cupId?.let { PitArt.cupPill(it) } to slot.name
    }
    val surprise = slot.nameKey == "tour" || slot.nameKey == "random"
    FlexRow(
        (RAIL + 1920) / 2, y = 713.3f, height = 78.7f, gap = 14.4f, start = 14.4f, end = 21.1f,
        ground = Modifier.background(Color.White, RoundedCornerShape(26.9.dp)),
    ) {
        picture?.let {
            PitPicture(it, Modifier.layoutId(Flex(61.4f, 57.6f))
                .offset(y = if (surprise) (-1).dp else 0.dp).size(61.4.dp, 57.6.dp))
        }
        PitText(name ?: Copy.unknownValue, 38.4f, 1000, Modifier.offset(y = (-1).dp), tracking = -1.54f)
        if (surprise && !endless) {
            PitText(Copy.races(slot.racesKey, slot.raceCount), 27.8f, 820, Modifier.offset(y = 1.dp),
                color = Tokens.pit.ink2, line = NORMAL)
        }
        slot.maps.forEachIndexed { i, map ->
            val gap = if (i == 0) null else 4.8f
            if (!surprise && map.trackId != null) {
                TrackMapCanvas(map.trackId, Modifier.layoutId(Flex(54.2f, 54.2f, gap)).size(54.2.dp))
            } else {
                UnknownChip(Modifier.layoutId(Flex(32.9f, 32.9f, gap)), locked = map.locked, endless)
            }
        }
    }
}

/** A race nobody has seen yet, a cup still locked, or a run with no end. */
@Composable
private fun UnknownChip(modifier: Modifier, locked: Boolean, endless: Boolean) {
    Box(modifier.size(32.9.dp).background(Tokens.pit.surface2, CircleShape), Alignment.Center) {
        when {
            locked -> LockGlyph(size = 25.3.dp, color = Tokens.pit.ink)
            endless -> PitInfinity(25.3.dp)
            // Its line is taller than the chip, so CSS hangs it from the chip's top.
            else -> PitText(Copy.unknownValue, 25.3f, 950, Modifier.offset((-1).dp, 1.dp))
        }
    }
}

/**
 * The info key, and the only control on this board: the legal branch (privacy,
 * imprint, licenses), which is the one thing a TV app owes its viewer that no phone
 * in the room can show them. It stands where the web keeps its corner keys, which
 * is the overscan margin's corner.
 */
@Composable
private fun InfoKey(modifier: Modifier = Modifier, onClick: () -> Unit) {
    var focused by remember { mutableStateOf(false) }
    Box(
        modifier
            .size(77.6.dp, 77.5.dp)
            .pitFocusRing(focused, 21.1.dp)
            .background(Color.White, RoundedCornerShape(21.1.dp))
            .onFocusChanged { focused = it.isFocused }
            // The key is icon-only, so this is the whole announcement.
            .semantics { contentDescription = Copy.info }
            .clickable(
                interactionSource = remember { MutableInteractionSource() },
                indication = null,
                onClick = onClick,
            )
            .padding(5.8.dp)
            .then(if (focused) Modifier.background(Tokens.pit.sky, RoundedCornerShape(16.3.dp)) else Modifier),
        contentAlignment = Alignment.Center,
    ) {
        val ink = if (focused) Tokens.pit.turnInk else Tokens.pit.ink
        // Drawn, not typed: a dot over a stem.
        Canvas(Modifier.size(9.dp, 30.dp)) {
            val w = size.width
            drawCircle(ink, radius = w * 0.54f, center = Offset(w / 2, w * 0.54f))
            drawLine(ink, Offset(w / 2, w * 1.9f), Offset(w / 2, size.height - w / 2), w, StrokeCap.Round)
        }
    }
}

// -- the dock ------------------------------------------------------------------

@Composable
private fun SeatDock(state: GameState) {
    Box(Modifier.at(RAIL, DOCK_Y).size((1920 - RAIL).dp, (1080 - DOCK_Y).dp)
        .background(Tokens.pit.role("dock")))
    state.seats.forEachIndexed { i, seat ->
        val left = RAIL + SEAT * i
        if (i > 0) {
            Box(Modifier.at(left, 875.2f).size(2.7.dp, 150.4.dp).background(Tokens.pit.role("dock-rule")))
        }
        if (seat.open) OpenSeat(left + SEAT / 2)
        else TakenSeat(seat, state.carModels.getOrNull(seat.modelIndex), left + SEAT / 2)
    }
}

@Composable
private fun OpenSeat(middle: Float) {
    PitOpenSeat(Modifier.at(middle, 845.3f, 0.5f))
    PitText(Copy.openSeat, 40.3f, 1000, Modifier.at(middle, 973.2f, 0.5f), color = Tokens.pit.ink2,
        tracking = -1.61f, line = 1.16f)
}

/**
 * The car that player picked, their name on their livery and where they are: hosting,
 * ready, or still choosing. The host never readies. A dropped seat looks like any
 * other, as on the web: it is still theirs to come back to.
 */
@Composable
private fun TakenSeat(seat: GameState.Seat, model: String?, middle: Float) {
    model?.let { PitPicture(PitArt.car(it), Modifier.at(middle, 822.8f, 0.5f).size(238.1.dp, 143.dp)) }
    val k = LocalDensity.current.density
    val chip = remember(seat.name, seat.colorIndex, k) {
        PitRaster.driverChip(seat.name, seat.colorIndex, 40.3f, padX = 18.5f, padY = 2.8f,
            radius = 12.9f, k, line = 1.22f, tracking = -1.61f, maxWidth = 338.4f)
    }
    PitSpriteImage(chip, Modifier.at(middle - chip.w / 2, 972f))
    val (word, ink) = when {
        seat.host -> Copy.host to Tokens.pit.ink2
        seat.ready -> Copy.ready to Tokens.pit.role("ready-ink")
        else -> Copy.choosingCar to Tokens.pit.blue
    }
    FlexRow(middle, y = 1032.9f, height = 31.3f, gap = 8.4f) {
        when {
            seat.host -> PitPicture(PitArt.glyph("crown"), Modifier.layoutId(Flex(27.9f, 27.9f)).size(27.9.dp), ink)
            seat.ready -> Box(
                Modifier.layoutId(Flex(27.9f, 27.9f)).size(27.9.dp)
                    .background(Tokens.pit.role("ready-disc"), CircleShape),
                Alignment.Center,
            ) { PitPicture(PitArt.glyph("check"), Modifier.size(22.3.dp), Color.White) }
            else -> PitPicture(PitArt.glyph("clock"), Modifier.layoutId(Flex(28.7f, 28.7f)).size(28.7.dp), ink)
        }
        PitText(word, 26.1f, 930, color = ink, tracking = -0.52f, line = 1.2f)
    }
}
