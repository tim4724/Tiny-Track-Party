package games.paperballoon.tinytrack

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.PathOperation
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.asComposePath
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.FirstBaseline
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.PlatformTextStyle
import androidx.compose.ui.text.style.TextMotion
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.floor
import kotlin.math.roundToInt
import kotlin.math.tan

/*
 * The kit the Pit Pass screens are built from. Page code owns LAYOUT; this file owns
 * colour, type and surface, the same split the CSS keeps. Colour comes from
 * [Tokens.pit]; the boxes are typed by the screen that lays them out, from the
 * measured web. Every number is in AUTHORED PIXELS, which under the root's
 * [LocalDensity] override is `dp` (`shells/androidtv/CLAUDE.md`). Nothing here
 * scales, casts a shadow or animates.
 */

/** `color-mix(in srgb, this pct%, with)`. */
fun Color.mix(pct: Float, with: Color): Color = Color(
    red * pct + with.red * (1f - pct),
    green * pct + with.green * (1f - pct),
    blue * pct + with.blue * (1f - pct),
    alpha * pct + with.alpha * (1f - pct),
)

/** A fixed lean: the champion's outer stars. */
fun Modifier.tilt(degrees: Float): Modifier =
    if (degrees == 0f) this else graphicsLayer { rotationZ = degrees }

/**
 * A path authored in a [box]-unit square, built at [px] pixels: draw it with no
 * canvas `scale()`, and multiply stroke widths by `px / box`.
 *
 * Never scale the canvas instead. API 25's HWUI (the Fire TV Stick) rasterises a
 * path at its LOCAL size and stretches the texture, so a 24-unit glyph drawn
 * through a `scale()` came out blurred (shells/androidtv/CLAUDE.md).
 */
fun pathAt(src: android.graphics.Path, box: Float, px: Float): Path =
    android.graphics.Path(src).apply {
        transform(android.graphics.Matrix().apply { setScale(px / box, px / box) })
    }.asComposePath()

fun pathAt(d: String, box: Float, px: Float): Path =
    pathAt(androidx.core.graphics.PathParser.createPathFromPathData(d), box, px)

/** `starRow`'s own path, in its 0 0 24 24 box. */
private const val STAR =
    "M12 2.6l2.8 5.9 6.3.8-4.6 4.4 1.2 6.3L12 17l-5.7 3 1.2-6.3L2.9 9.3l6.3-.8z"

/**
 * `lockGlyph` — the drawn padlock.
 *
 * NOT the emoji. `shared/trackPicker.js` says why in one line: "platform lock
 * glyphs are coloured and clash with the sticker ink". A 🔒 on Android is a full
 * colour bitmap with its own gold body, which is both an unvetted colour and the
 * one hue this palette forbids.
 */
@Composable
fun LockGlyph(modifier: Modifier = Modifier, size: Dp = 21.dp, color: Color = Tokens.pit.ink) {
    Canvas(modifier.size(size)) {
        // A 24-unit glyph, built at the canvas's size ([pathAt]).
        val px = this.size.minDimension
        val s = px / 24f
        drawPath(pathAt("M7 11V8a5 5 0 0 1 10 0v3", 24f, px), color,
            style = Stroke(width = 2.6f * s, cap = StrokeCap.Round))
        drawRoundRect(
            color,
            topLeft = Offset(5f * s, 10.5f * s),
            size = Size(14f * s, 10.5f * s),
            cornerRadius = CornerRadius(2.6f * s, 2.6f * s),
        )
    }
}

/** `.pit-pass .btn`'s radius, at its cap on a 1920-wide display. */
val PIT_BUTTON_RADIUS: Dp = 22.dp

/** `--pp-border` as a browser draws it: a border is whole px, rounded down. */
val pitEdge: Dp get() = floor(Tokens.pit.number("border-px")).dp

/**
 * Stand this at ([x], [y]) of the SCREEN, [align] of its width to the left of [x] (0.5
 * centres it there). Placed once from the full coordinate: an offset inside an offset
 * rounds twice, and half of the lobby came out a px off.
 */
fun Modifier.at(x: Float, y: Float, align: Float = 0f): Modifier = at(x, align) { y }

/** The same for a [y] that moves: it is read in placement, so nothing recomposes. */
fun Modifier.at(x: Float, align: Float = 0f, y: () -> Float): Modifier = layout { measurable, _ ->
    val it = measurable.measure(Constraints())
    layout(0, 0) { it.place((x.dp.toPx() - it.width * align).roundToInt(), y().dp.roundToPx()) }
}

/** `line-height: normal` for [PitText]: room for the face's own line ([pitLine]) at every size. */
const val PIT_LINE_NORMAL = 1.4f

/** The height of that line, in px as a browser rounds it. */
fun pitLine(size: Float): Float =
    ((NUNITO_ASCENT * size).roundToInt() + (NUNITO_DESCENT * size).roundToInt()).toFloat()

/**
 * One line of Nunito at CSS [size], [weight] and [tracking] (`letter-spacing`, in
 * px), on a box [line] times its size tall and as wide as the browser's. Longer
 * than [maxWidth], it ends in an ellipsis. With [skew] degrees of lean it is a
 * [PitRaster] picture. Nunito's figures share one width, so counting numbers
 * need no tabular setting.
 */
@Composable
fun PitText(
    text: String,
    size: Float,
    weight: Int,
    modifier: Modifier = Modifier,
    color: Color = Tokens.pit.ink,
    tracking: Float = 0f,
    line: Float = 1f,
    skew: Float = 0f,
    maxWidth: Float = Float.POSITIVE_INFINITY,
) {
    val face = Fonts.pit(size, weight)
    val spacing = pitSpacing(size, weight, tracking)
    if (skew != 0f) {
        val k = LocalDensity.current.density
        val sprite = remember(text, size, weight, color, spacing, skew, maxWidth, k) {
            PitRaster.text(text, size, weight, color, k, spacing, skew, maxWidth)
        }
        // A picture says nothing to a screen reader.
        Box(modifier.height((size * line).dp).semantics { contentDescription = text }, contentAlignment = Alignment.Center) {
            PitSpriteImage(sprite)
        }
        return
    }
    val width = remember(text, size, weight, tracking) { pitWidth(text, size, weight, tracking) }
    BasicText(
        text = text,
        modifier = modifier.widthIn(max = maxWidth.dp).cssLine(width, size, size * line, spacing),
        style = face.copy(
            color = color,
            letterSpacing = spacing.sp,
            platformStyle = PlatformTextStyle(includeFontPadding = false),
            // Linear advances, as the browser's and [PitRaster.type]'s.
            textMotion = TextMotion.Animated,
        ),
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
    )
}

/**
 * What one unit of `font-weight` adds to a Nunito glyph's advance, in em. A weight
 * between two baked ones is drawn in the nearer one, and spaced by this it still
 * fills the box the browser gives it.
 */
private const val ADVANCE_PER_WEIGHT = 0.00014f

private fun pitSpacing(size: Float, weight: Int, tracking: Float) =
    tracking + (weight - Fonts.pit(size, weight).fontWeight!!.weight) * ADVANCE_PER_WEIGHT * size

/** How wide the browser's box for a line of [PitText] is, for a screen that centres or ends one. */
fun pitWidth(text: String, size: Float, weight: Int, tracking: Float = 0f): Float =
    PitRaster.advance(text, PitRaster.type(size, weight, Color.Black, pitSpacing(size, weight, tracking)))

/**
 * Where a browser puts one line of type: a box [width] wide (what Compose measures
 * is whole px rounded up, which moves a centred line) and [height] tall with the glyphs
 * centred in it by the face's metrics and overhanging it, and all of the
 * letter-spacing after the glyphs ([PitRaster.spacesLineEnds]). The metrics are
 * whole px and so is the half-leading, rounded up the screen, as Blink's are.
 */
private fun Modifier.cssLine(width: Float, size: Float, height: Float, tracking: Float): Modifier =
    layout { measurable, constraints ->
        val text = measurable.measure(constraints.copy(minHeight = 0, maxHeight = Constraints.Infinity))
        val t = tracking.dp.toPx()
        val ends = PitRaster.spacesLineEnds
        val ascent = (NUNITO_ASCENT * size).dp.toPx().roundToInt()
        val descent = (NUNITO_DESCENT * size).dp.toPx().roundToInt()
        val baseline = ascent + floor((height.dp.toPx() - ascent - descent) / 2).toInt()
        layout(minOf(width.dp.roundToPx(), constraints.maxWidth), height.dp.roundToPx()) {
            text.place(if (ends) (-t / 2).roundToInt() else 0, baseline - text[FirstBaseline])
        }
    }

/** Nunito's own line, in em. */
private const val NUNITO_ASCENT = 1.011f
private const val NUNITO_DESCENT = 0.353f

/**
 * FOCUS, one look on both TVs: a 4 px red ring 4 px outside the control,
 * following its radius. [inset] is for a row inside a scroll clip, which would
 * cut that ring off: a 3 px edge within the row. Goes before the face's
 * `background` in the chain.
 */
fun Modifier.pitFocusRing(on: Boolean, radius: Dp, inset: Boolean = false): Modifier =
    if (!on) this else drawWithContent {
        val w = (if (inset) 3.dp else 4.dp).toPx()
        // From the box's edge to the stroke's centre line, outward positive.
        val out = if (inset) -w / 2 else 4.dp.toPx() + w / 2
        if (inset) drawContent()
        drawRoundRect(
            Tokens.pit.red,
            topLeft = Offset(-out, -out),
            size = Size(size.width + 2 * out, size.height + 2 * out),
            cornerRadius = CornerRadius(radius.toPx() + out),
            style = Stroke(w),
        )
        if (!inset) drawContent()
    }

/**
 * The control a board hands the remote to. A TV has no pointer, so an unfocused board is
 * a DEAD one: the viewer's natural first press, OK and not a direction, would go nowhere.
 * Asked for as the board arrives, and again when the [LinkOverlay] that took it goes.
 */
@Composable
fun firstFocus(state: GameState): FocusRequester {
    val focus = remember { FocusRequester() }
    LaunchedEffect(state.link == null) { if (state.link == null) focus.requestFocus() }
    return focus
}

/** The web's `btn--navy`, `btn--brand`, `btn--ghost` and `btn--danger`. */
enum class PitTone { NAVY, GREEN, CHOICE, DANGER }

/**
 * A Pit Pass button: the navy ACTION, the green "Next race", a white CHOICE with the
 * hairline edge, or the red one that ends something. A green one with [fill] is HELD,
 * pale under a [pitFill]; hand it a progress of 0 until the board has settled.
 *
 * The caller sizes it. Focus is [pitFocusRing], and a focused choice also takes
 * the `sky` wash, which is its pressed look as well: a remote only presses what
 * has focus.
 */
@Composable
fun PitButton(
    title: String,
    modifier: Modifier = Modifier,
    size: Float = 33.4f,
    tone: PitTone = PitTone.NAVY,
    fill: (() -> Float)? = null,
    onClick: () -> Unit,
) {
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    var hasFocus by remember { mutableStateOf(false) }

    val shape = RoundedCornerShape(PIT_BUTTON_RADIUS)
    // `filter: brightness(0.9)` on a pressed action.
    fun shade(c: Color) = if (pressed) c.mix(0.9f, Color.Black) else c
    val face = when (tone) {
        PitTone.NAVY -> shade(Tokens.pit.ink)
        PitTone.GREEN -> shade(if (fill != null) Tokens.pit.role("held-action") else Tokens.pit.brand)
        PitTone.CHOICE -> if (hasFocus) Tokens.pit.sky else Color.White
        PitTone.DANGER -> shade(Tokens.pit.danger)
    }
    Box(
        modifier
            .pitFocusRing(hasFocus, PIT_BUTTON_RADIUS)
            .background(face, shape)
            .then(if (tone == PitTone.CHOICE) Modifier.border(pitEdge, Tokens.pit.hairline, shape) else Modifier)
            .then(if (fill != null) Modifier.pitFill(shade(Tokens.pit.brand), fill) else Modifier)
            .onFocusChanged { hasFocus = it.isFocused }
            .clickable(interactionSource = interaction, indication = null, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        PitText(
            title, size, 1000, tracking = size * -0.025f, line = 1.1f,
            color = when (tone) {
                PitTone.NAVY -> Color.White
                PitTone.GREEN -> Tokens.pit.role("action-ink")
                PitTone.CHOICE -> if (hasFocus) Tokens.pit.turnInk else Tokens.pit.ink
                PitTone.DANGER -> Tokens.pit.brakeInk
            },
        )
    }
}

/**
 * `.next-race-fill`: [color] over the button from the left, in SIX STEPS, so a
 * countdown costs six window frames and not sixty a second. [progress] is read in
 * the draw lambda; whatever it reads must change only when a step does.
 */
fun Modifier.pitFill(color: Color, progress: () -> Float): Modifier = drawBehind {
    val step = floor(progress().coerceIn(0f, 1f) * 6f) / 6f
    if (step == 0f) return@drawBehind
    val button = Path().apply {
        addRoundRect(RoundRect(Rect(Offset.Zero, size), CornerRadius(PIT_BUTTON_RADIUS.toPx())))
    }
    val filled = Path().apply { addRect(Rect(Offset.Zero, Size(size.width * step, size.height))) }
    // The shape itself, not a clip: API 25 clips to a path without antialiasing.
    drawPath(Path.combine(PathOperation.Intersect, button, filled), color)
}

/**
 * The pause and link band: a pale wash over the whole picture and one opaque
 * paper band leaning 8 degrees across it, red on its left edge, pale on its
 * right, a faint checker along its top. [content] is the column down its middle.
 */
@Composable
fun PitBand(content: @Composable ColumnScope.() -> Unit) {
    UnboundedContent()
    Box(
        Modifier.fillMaxSize().drawWithCache {
            val u = 1.dp.toPx()
            val lean = tan(Math.toRadians(8.0)).toFloat()
            // The box before the lean is [499.2, 0  921.6 x the window's height],
            // `.63em` of it an edge on each side.
            val left = size.width / 2 - 460.8f * u
            val right = size.width / 2 + 460.8f * u
            val edge = 12.1f * u
            fun Path.quad(x0: Float, x1: Float, y0: Float, y1: Float) {
                fun x(x: Float, y: Float) = x - lean * (y - size.height / 2)
                moveTo(x(x0, y0), y0)
                lineTo(x(x1, y0), y0)
                lineTo(x(x1, y1), y1)
                lineTo(x(x0, y1), y1)
                close()
            }
            val paper = Path().apply { quad(left, right, 0f, size.height) }
            val red = Path().apply { quad(left, left + edge, 0f, size.height) }
            val pale = Path().apply { quad(right - edge, right, 0f, size.height) }
            val square = 30.72f * u
            val checks = Path().apply {
                for (row in 0..1) {
                    // The conic tile's inked quarters: upper right, lower left.
                    var x = left + edge + if (row == 0) square else 0f
                    while (x < right - edge) {
                        quad(x, minOf(x + square, right - edge), row * square, (row + 1) * square)
                        x += 2 * square
                    }
                }
            }
            onDrawBehind {
                drawRect(Tokens.pit.role("wash"))
                drawPath(paper, Tokens.pit.paper)
                drawPath(checks, Tokens.pit.role("checks-ink"))
                drawPath(red, Tokens.pit.red)
                drawPath(pale, Tokens.pit.role("edge-pale"))
            }
        },
        contentAlignment = Alignment.Center,
    ) {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(29.8.dp),
            content = content,
        )
    }
}

/**
 * The tile over a pause heading set at [em]. The web sets U+2161 in it, which the baked
 * faces lack, so the two bars are drawn at the size and place the glyph lands on.
 */
@Composable
fun PitPauseTile(em: Float, modifier: Modifier = Modifier) {
    val k = LocalDensity.current.density
    PitSpriteImage(remember(em, k) {
        val side = 1.62f * em
        PitRaster.sprite(side, side, k, skew = 8f) {
            drawRoundRect(0f, 0f, side, side, 0.36f * em, 0.36f * em, PitRaster.fill(Tokens.pit.role("pause-tile")))
            val bar = PitRaster.fill(Tokens.pit.role("pause-glyph"))
            drawRect(0.593f * em, 0.435f * em, 0.801f * em, 1.142f * em, bar)
            drawRect(0.872f * em, 0.435f * em, 1.08f * em, 1.142f * em, bar)
        }
    }, modifier)
}

/** One flat star: earned in red, or the pale unearned one. [edge] is a stroke in its own
 *  colour, in units of the star's 24. */
@Composable
fun PitStar(size: Dp, modifier: Modifier = Modifier, on: Boolean = true, edge: Float = 0f) {
    val color = if (on) Tokens.pit.red else Tokens.pit.role("star-off")
    Canvas(modifier.size(size)) {
        val px = this.size.minDimension
        val star = pathAt(STAR, 24f, px)
        drawPath(star, color)
        if (edge > 0f) drawPath(star, color, style = Stroke(edge * px / 24f, join = StrokeJoin.Round))
    }
}

@Composable
fun PitStars(filled: Int, size: Dp, modifier: Modifier = Modifier, max: Int = 3) {
    Row(modifier, horizontalArrangement = Arrangement.spacedBy(size * 0.14f)) {
        for (i in 0 until max) PitStar(size, on = i < filled)
    }
}

/** The endless chip's sign, which the baked faces lack; [size] is its type size. */
@Composable
fun PitInfinity(size: Dp, modifier: Modifier = Modifier, color: Color = Tokens.pit.ink) {
    Canvas(modifier.size(size)) {
        val px = this.size.minDimension
        drawPath(
            pathAt("M12 13.8C14.2 11.2 15.6 10.5 17.25 10.5a3.3 3.3 0 0 1 0 6.6C15.6 17.1 14.2 16.4 12 13.8" +
                "C9.8 11.2 8.4 10.5 6.75 10.5a3.3 3.3 0 0 0 0 6.6C8.4 17.1 9.8 16.4 12 13.8z", 24f, px),
            color, style = Stroke(4.1f * px / 24f, join = StrokeJoin.Round),
        )
    }
}

/** An open seat: `.seat__open`'s dashed ring around a plus. */
@Composable
fun PitOpenSeat(modifier: Modifier = Modifier) {
    Canvas(modifier.size(99.1.dp)) {
        val u = 1.dp.toPx()
        val ring = 3 * u
        val r = (size.minDimension - ring) / 2
        drawCircle(
            Tokens.pit.role("open-ring"), r,
            style = Stroke(ring, pathEffect = PathEffect.dashPathEffect(
                PitRaster.dashes((2 * Math.PI * r).toFloat(), ring))),
        )
        // The plus sits where the 57.6 px glyph's does, 2 px below the centre.
        val plus = Tokens.pit.role("open-plus")
        fun bar(w: Float, h: Float) = drawRoundRect(
            plus, Offset(center.x - w / 2 * u, center.y + (2 - h / 2) * u), Size(w * u, h * u),
            CornerRadius(3 * u),
        )
        bar(29.6f, 7.2f)
        bar(7.6f, 29.2f)
    }
}
