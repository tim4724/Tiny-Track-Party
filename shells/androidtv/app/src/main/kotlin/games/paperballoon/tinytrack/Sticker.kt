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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.draw.drawWithContent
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
import androidx.compose.ui.text.PlatformTextStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.LineHeightStyle
import androidx.compose.ui.text.style.TextMotion
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.floor
import kotlin.math.roundToInt
import kotlin.math.tan

/**
 * The "Toy Box" component kit — `theme.css`'s `.card .btn .pill` and the
 * `.wordmark` lockup, as Compose.
 *
 * The language is `theme.css`'s header, SIX ROLES that each mean the same thing
 * on the phone and the TV: PAPER is a white card you read; FROST is a
 * full-screen layer (the boards draw it, there is no kit piece for it); an
 * ACTION is the one solid colour button on a screen; a CHOICE is anything else
 * you press, white with a faint edge; a LABEL is a tinted pill, never a solid
 * fill; GLASS is a dark readout over the live 3D view and never pressed.
 * Everything is flat: no outline, no drop, no ledge. Chrome is
 * red/green/blue/purple only; amber, pink, orange and cyan are liveries
 * ([Tokens.car]). Celebration is RED.
 *
 * Build new screens out of these. Page code owns LAYOUT; this file owns colour,
 * type and surface — the same split the CSS keeps.
 *
 * Every number below is in AUTHORED PIXELS, which under the root's
 * [LocalDensity] override is `dp`. See `shells/androidtv/CLAUDE.md`.
 */
object Sticker {

    val radiusSmall: Dp get() = Tokens.radius("r-sm")
    val radius: Dp get() = Tokens.radius("r")
    val radiusLarge: Dp get() = Tokens.radius("r-lg")

    /** A choice's faint edge: `box-shadow: inset 0 0 0 2px var(--edge)`. */
    val edgeWidth: Dp = 2.dp

    /**
     * `--focus-ring`'s width. The token is a raw `3px solid var(--blue)`, which
     * the bake carries as a string; the colour is read as [Tokens.blue].
     *
     * FOCUS IS THE TV'S ONLY POINTER. The web shows this ring on `:focus-visible`
     * alone; here exactly one control on screen is always focused, so the ring is
     * what tells the room where the remote is.
     */
    val focusRingWidth: Dp = 3.dp

    /**
     * FROST WITHOUT THE BLUR, and so a little thicker than the token.
     *
     * The web's frost is `--frost` over `blur(var(--frost-r))`: the blur turns the
     * frozen race into soft colour and the 0.88 wash lightens it. Neither half of
     * the blur is reachable here — the race is the SurfaceView, composited below
     * this window where nothing in the view tree can sample it — and the user
     * decided this box gets no blur in any form. At the token's 0.88 the sharp
     * race, HUD chips and all, read through as a busy ghost behind the board, so
     * the same paper colour is laid thicker instead (`--frost-flat`): still the screen behind,
     * lightened, which is what frost means.
     */
    val frost: Color get() = Tokens.frostFlat
}

// -- colour -------------------------------------------------------------------

/** `color-mix(in srgb, this pct%, with)`. */
fun Color.mix(pct: Float, with: Color): Color = Color(
    red * pct + with.red * (1f - pct),
    green * pct + with.green * (1f - pct),
    blue * pct + with.blue * (1f - pct),
    alpha * pct + with.alpha * (1f - pct),
)

/**
 * The LABEL recipe (`.pill`): the colour mixed 20% into white for the face and
 * 78% into a deep ink for the type. `#1B1830` is a literal in `theme.css`, not a
 * token, and it is spelled here for the same reason: it belongs to the recipe,
 * not to the palette.
 */
fun labelFace(c: Color): Color = c.mix(0.20f, Color.White)
fun labelInk(c: Color): Color = c.mix(0.78f, Color(0xFF1B1830))

/**
 * A livery as TYPE on white (`color-mix(in srgb, var(--c) 80%, var(--ink))`): a
 * pale livery stays legible on paper. The seat names and the board's names wear
 * it.
 */
fun liveryInk(index: Int): Color = Tokens.car(index).mix(0.80f, Tokens.ink)

// -- modifiers ----------------------------------------------------------------

/**
 * `--focus-ring` drawn [gap] OUTSIDE the shape (`outline-offset`), so it rings
 * the control rather than eating into its face. Drawn behind, past the bounds:
 * nothing in the kit clips, so it shows.
 */
fun Modifier.focusRing(on: Boolean, radius: Dp, gap: Dp = 4.dp): Modifier =
    if (!on) this else drawBehind {
        val w = Sticker.focusRingWidth.toPx()
        val g = gap.toPx()
        val r = radius.toPx() + g + w / 2f
        drawRoundRect(
            Tokens.blue,
            topLeft = Offset(-g - w / 2f, -g - w / 2f),
            size = Size(size.width + 2 * g + w, size.height + 2 * g + w),
            cornerRadius = CornerRadius(r, r),
            style = Stroke(w),
        )
    }

/**
 * `border: 3px dashed` — the empty item slot's reserved square.
 *
 * Compose's `Modifier.border` takes a solid brush and no dash pattern, and a
 * solid rule reads as a filled tile rather than as a space held open.
 */
fun Modifier.dashedOutline(
    width: Dp,
    radius: Dp,
    color: Color,
    // DERIVED FROM THE STROKE, because that is what a browser does: Blink builds a
    // dashed border's rhythm out of its own width, roughly 2x on and 1x off.
    on: Dp = width * 2f,
    off: Dp = width,
): Modifier = drawBehind {
    val w = width.toPx()
    val r = radius.toPx()
    drawRoundRect(
        color = color,
        topLeft = Offset(w / 2f, w / 2f),
        size = Size(size.width - w, size.height - w),
        cornerRadius = CornerRadius(r, r),
        style = Stroke(
            width = w,
            pathEffect = PathEffect.dashPathEffect(floatArrayOf(on.toPx(), off.toPx())),
        ),
    )
}

/**
 * CSS `line-height: 1` on ONE line of type: a layout box exactly [height] tall,
 * the glyphs centred in it and overhanging it, as the browser's do. A one-line
 * [StickerText] keeps the face's own ~1.2em whatever its `lineHeight` says, so
 * a chip padded to the CSS's numbers stood several px taller than the web's.
 */
fun Modifier.lineBox(height: Dp): Modifier =
    this.height(height).wrapContentHeight(unbounded = true)

/** A fixed lean, for the few things that keep one (the countdown disc, the
 *  champs label, the wordmark's PARTY!). */
fun Modifier.tilt(degrees: Float): Modifier =
    if (degrees == 0f) this else graphicsLayer { rotationZ = degrees }

// -- paper ----------------------------------------------------------------------

/**
 * `.card` — PAPER: the white panel everything you read sits on. Flat, no
 * outline, no drop.
 *
 * `theme.css`'s `.card` carries no padding on purpose (the page owns layout), so
 * the default here is this shell's rather than the design system's.
 */
@Composable
fun PaperCard(
    modifier: Modifier = Modifier,
    padding: Dp = 28.dp,
    /** Several cards are padded ASYMMETRICALLY in the CSS (`.cell-finish` is
     *  20.8 x 35.2 authored px), and a uniform box hugs their content. */
    horizontalPadding: Dp = padding,
    content: @Composable () -> Unit,
) {
    Box(
        modifier
            .background(Tokens.surface, RoundedCornerShape(Sticker.radiusLarge))
            .padding(vertical = padding, horizontal = horizontalPadding),
        contentAlignment = Alignment.Center,
    ) { content() }
}

// -- button -------------------------------------------------------------------

/**
 * `.btn` — an ACTION: a solid colour face, white type, flat. Or, with [choice],
 * `.btn--ghost`: a CHOICE, white with the faint edge and ink type.
 *
 * A TV has no pointer, so `:hover` has no analogue and `:active` is a momentary
 * press of the remote's centre key. FOCUSED is the state a viewer dwells in, and
 * it is `:focus-visible`'s ring ([focusRing]); a choice is also washed in
 * `--pick`, the TV's blue. PRESSED darkens an action (`brightness(0.9)`) and
 * washes a choice in `--press`. Nothing scales or moves: a transform here would
 * animate a layer over the live race for nothing a viewer needs.
 *
 * @param size default 34, which is what the welcome board's CTA resolves to on a
 *   1920-wide web display (`clamp(22px, 2.6vw, 34px)`).
 */
@Composable
fun ActionButton(
    title: String,
    modifier: Modifier = Modifier,
    tint: Color = Tokens.brand,
    size: Dp = 34.dp,
    choice: Boolean = false,
    onClick: () -> Unit,
) {
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    var hasFocus by remember { mutableStateOf(false) }

    val shape = RoundedCornerShape(Sticker.radius)
    val face = when {
        choice && pressed -> Tokens.press
        choice && hasFocus -> Tokens.pick
        choice -> Tokens.surface
        pressed -> tint.mix(0.9f, Color.Black)
        else -> tint
    }
    Box(
        modifier
            .focusRing(hasFocus, Sticker.radius)
            .background(face, shape)
            .then(if (choice) Modifier.border(Sticker.edgeWidth, Tokens.edge, shape) else Modifier)
            .onFocusChanged { hasFocus = it.isFocused }
            .clickable(interactionSource = interaction, indication = null, onClick = onClick)
            // `.btn`'s padding is 0.85em 1.25em — em-relative, so it scales with
            // whatever size the caller picked.
            .padding(vertical = size * 0.85f, horizontal = size * 1.25f),
        // PROPAGATED, so a caller's `defaultMinSize` reaches the face: a Box does
        // not pass its minimum constraints down by default, and a pair meant to
        // be a matched set came out unequal.
        propagateMinConstraints = true,
        contentAlignment = Alignment.Center,
    ) {
        Box(contentAlignment = Alignment.Center) {
            StickerText(
                title,
                size = size,
                weight = Fonts.semibold,
                color = if (choice) Tokens.ink else Color.White,
                lineHeight = 1.1f,
            )
        }
    }
}

// -- label --------------------------------------------------------------------

/**
 * `.pill` — a LABEL: uppercase caps in a colour on a pale tint of it. Never a
 * solid fill, so it never reads as something to press.
 *
 * The uppercasing is `text-transform: uppercase` in the CSS, i.e. a look decision
 * applied at render, not something baked into the data.
 *
 * [face] and [ink] default to the recipe ([labelFace], [labelInk]); the two
 * labels the CSS spells by hand (`.cup-races`, the CPU tag) pass their own.
 *
 * @param size default 18. The web pill is 0.7rem (~11px) — the one place a
 *   straight transfer would be genuinely unreadable across a room, so this is the
 *   kit's largest deliberate departure from the CSS.
 */
@Composable
fun LabelPill(
    text: String,
    modifier: Modifier = Modifier,
    tint: Color = Tokens.ink2,
    size: Dp = 18.dp,
    /** `letter-spacing`, which the CSS varies per pill: `.pill` is 0.1em, the
     *  FINISHED badge 0.16em. */
    tracking: Float = 0.1f,
    face: Color = labelFace(tint),
    ink: Color = labelInk(tint),
) {
    Box(
        modifier
            .background(face, RoundedCornerShape(percent = 50))
            .padding(vertical = size * 0.35f, horizontal = size * 0.95f)
    ) {
        StickerText(text.uppercase(), size = size, weight = Fonts.bold, color = ink,
            tracking = tracking)
    }
}

// -- progression marks ----------------------------------------------------------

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

/**
 * `.starrow` — the cup reward arc.
 *
 * RED, and that is a rule rather than a palette choice: gold and amber are vetoed
 * in chrome, and celebration is red. An earned star is filled and stroked in its
 * own red with round joins, which is what rounds its points off; an unearned one
 * is HOLLOW, a see-through ink outline, so the row always shows how many there
 * are to win (a faint fill sank into a washed tile, a line does not).
 *
 * Drawn rather than typed, exactly as `starRow` in `shared/trackPicker.js` is: no
 * star codepoint has a consistent shape or weight across fallback fonts.
 */
@Composable
fun StarRow(filled: Int, modifier: Modifier = Modifier, size: Dp = 21.dp, max: Int = 3) {
    Row(modifier, horizontalArrangement = Arrangement.spacedBy(size * 0.14f)) {
        for (i in 0 until max) Star(size, on = i < filled)
    }
}

/** `starRow`'s own path, in its 0 0 24 24 box. */
private const val STAR =
    "M12 2.6l2.8 5.9 6.3.8-4.6 4.4 1.2 6.3L12 17l-5.7 3 1.2-6.3L2.9 9.3l6.3-.8z"

@Composable
private fun Star(size: Dp, on: Boolean) {
    val red = Tokens.red
    androidx.compose.foundation.Canvas(Modifier.size(size)) {
        val px = this.size.minDimension
        val s = px / 24f
        val p = pathAt(STAR, 24f, px)
        if (on) {
            drawPath(p, red)
            drawPath(p, red, style = Stroke(width = 3.2f * s, join = StrokeJoin.Round))
        } else {
            // `.star--off path { stroke: rgba(38, 40, 56, 0.42) }`, a literal there too.
            drawPath(p, Color(38, 40, 56).copy(alpha = 0.42f),
                style = Stroke(width = 2.2f * s, join = StrokeJoin.Round))
        }
    }
}

/**
 * `lockGlyph` — the drawn padlock.
 *
 * NOT the emoji. `shared/trackPicker.js` says why in one line: "platform lock
 * glyphs are coloured and clash with the sticker ink". A 🔒 on Android is a full
 * colour bitmap with its own gold body, which is both an unvetted colour and the
 * one hue this palette forbids.
 */
@Composable
fun LockGlyph(modifier: Modifier = Modifier, size: Dp = 21.dp, color: Color = Tokens.ink) {
    androidx.compose.foundation.Canvas(modifier.size(size)) {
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

// -- text -----------------------------------------------------------------------

/**
 * Display type, in authored pixels.
 *
 * `sp` rather than `dp`, and that is safe here rather than an accessibility
 * mistake: the root pins `fontScale = 1f` in its density override, so `sp` and
 * `dp` are the same unit under it. The reason for the pin is in
 * `shells/androidtv/CLAUDE.md` — a HUD anchored to engine-supplied cell rects
 * must not reflow under a system font-size setting.
 */
@Composable
fun StickerText(
    text: String,
    modifier: Modifier = Modifier,
    size: Dp = 26.dp,
    weight: FontWeight = Fonts.bold,
    color: Color = Tokens.ink,
    tracking: Float = 0f,
    body: Boolean = false,
    maxLines: Int = 1,
    /** `text-align: center` — for the few places a value WRAPS and its second line
     *  would otherwise hang left under a centred first one. */
    center: Boolean = false,
    /**
     * CSS `line-height`, as a multiple of the type size. Null takes the font's
     * own metrics, which is what almost everything wants; the wordmark passes a
     * sub-1.0 value, where the glyphs deliberately overhang their box exactly as
     * they do in the CSS.
     */
    lineHeight: Float? = null,
) {
    androidx.compose.foundation.text.BasicText(
        text = text,
        modifier = modifier,
        style = TextStyle(
            color = color,
            fontSize = size.value.sp,
            fontFamily = if (body) Fonts.body else Fonts.display,
            fontWeight = weight,
            letterSpacing = (size.value * tracking).sp,
            lineHeight = if (lineHeight == null) TextUnit.Unspecified
                else (size.value * lineHeight).sp,
            // WITHOUT THESE, a sub-1.0 line-height does nothing visible. Compose
            // adds the font's ascent/descent padding to the first and last line
            // by default (a legacy TextView behaviour), and its default
            // lineHeightStyle only distributes leading BETWEEN lines — so a tight
            // lockup keeps the gap the CSS removes. Trimming both is what makes
            // `line-height: 0.98` mean the same thing here as in the browser.
            textAlign = if (center) androidx.compose.ui.text.style.TextAlign.Center
                else androidx.compose.ui.text.style.TextAlign.Unspecified,
            platformStyle = PlatformTextStyle(includeFontPadding = false),
            lineHeightStyle = LineHeightStyle(
                alignment = LineHeightStyle.Alignment.Center,
                trim = LineHeightStyle.Trim.Both,
            ),
        ),
        maxLines = maxLines,
        overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
    )
}

// -- wordmark -------------------------------------------------------------------

/**
 * The ONE lockup: "TINY TRACK" in ink over a red "PARTY!" tipped against it
 * (`.wordmark .l2 { rotate: -3deg }`). Never a row of pills, never plain text.
 *
 * No white die-cut edge any more: the Toy Box draws the lockup flat everywhere a
 * board draws it. (The baked brand stills still carry the cut;
 * `scripts/bake-wordmark.mjs` owns those.)
 *
 * @param size the CSS font-size; the lobby ticket's masthead is 38.
 */
@Composable
fun Wordmark(modifier: Modifier = Modifier, size: Dp = 130.dp) {
    Column(modifier, horizontalAlignment = Alignment.CenterHorizontally) {
        StickerText(Copy.wordmarkLine1, size = size, color = Tokens.ink, tracking = 0.01f,
            lineHeight = 0.98f)
        // `.wordmark .l2 { font-size: 1.24em }` — PARTY! is the louder half.
        StickerText(Copy.wordmarkLine2, size = size * 1.24f, color = Tokens.red,
            tracking = 0.01f, lineHeight = 0.98f, modifier = Modifier.tilt(-3f))
    }
}

// == Pit Pass ===================================================================
//
// The kit the Pit Pass screens are built from, beside the Toy Box one above until
// the last screen has moved. Colour comes from [Tokens.pit]; the boxes are typed
// by the screen that lays them out, from the measured web. Lengths are authored
// px. Nothing here scales, casts a shadow or animates.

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
        Box(modifier.height((size * line).dp), contentAlignment = Alignment.Center) {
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
 * A Pit Pass button: the green ACTION, or with [choice] a white CHOICE with the
 * hairline edge. With [fill] it is HELD, the pale ground of "Next race" under a
 * [pitFill]; hand it a progress of 0 until the board has settled.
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
    choice: Boolean = false,
    fill: (() -> Float)? = null,
    onClick: () -> Unit,
) {
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    var hasFocus by remember { mutableStateOf(false) }

    val shape = RoundedCornerShape(PIT_BUTTON_RADIUS)
    // `filter: brightness(0.9)` on a pressed action.
    fun shade(c: Color) = if (pressed) c.mix(0.9f, Color.Black) else c
    val face = when {
        choice -> if (hasFocus) Tokens.pit.sky else Color.White
        fill != null -> shade(Tokens.pit.role("held-action"))
        else -> shade(Tokens.pit.brand)
    }
    Box(
        modifier
            .pitFocusRing(hasFocus, PIT_BUTTON_RADIUS)
            .background(face, shape)
            .then(if (choice) Modifier.border(pitEdge, Tokens.pit.hairline, shape) else Modifier)
            .then(if (fill != null) Modifier.pitFill(shade(Tokens.pit.brand), fill) else Modifier)
            .onFocusChanged { hasFocus = it.isFocused }
            .clickable(interactionSource = interaction, indication = null, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        PitText(
            title, size, 1000, tracking = size * -0.025f, line = 1.1f,
            color = when {
                !choice -> Tokens.pit.role("action-ink")
                hasFocus -> Tokens.pit.turnInk
                else -> Tokens.pit.ink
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
 * The tile over "PAUSED". The web sets U+2161 in it, which the baked faces lack,
 * so the two bars are drawn at the size and place the glyph lands on.
 */
@Composable
fun PitPauseTile(modifier: Modifier = Modifier) {
    val k = LocalDensity.current.density
    PitSpriteImage(remember(k) {
        val side = 139.3f
        PitRaster.sprite(side, side, k, skew = 8f) {
            drawRoundRect(0f, 0f, side, side, 31f, 31f, PitRaster.fill(Tokens.pit.role("pause-tile")))
            val bar = PitRaster.fill(Tokens.pit.role("pause-glyph"))
            drawRect(51f, 37.4f, 68.9f, 98.2f, bar)
            drawRect(75f, 37.4f, 92.9f, 98.2f, bar)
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
