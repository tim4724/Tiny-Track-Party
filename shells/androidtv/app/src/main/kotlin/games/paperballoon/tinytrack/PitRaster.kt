package games.paperballoon.tinytrack

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.text.TextPaint
import android.text.TextUtils
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.unit.dp
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.tan

/**
 * One piece of chrome at device pixels. Its LAYOUT box, what a browser lays out
 * before a skew, is [w] x [h] authored px and starts [insetX], [insetY] device px
 * inside [bitmap]; the rest holds the lean and the type that overhangs its line.
 */
class PitSprite(val bitmap: Bitmap, val w: Float, val h: Float, val insetX: Int, val insetY: Int)

/**
 * Pit Pass's leaning pieces, drawn ONCE by software Skia with the skew in the
 * pixels, then blitted untransformed. Two reasons it is not a layer transform:
 * API 25's HWUI rasterises a path at its local size, and a HUD layer the window
 * erases by rect may carry no transform (shells/androidtv/CLAUDE.md).
 *
 * Every length is in AUTHORED px. `k` is device px per authored px: the density
 * under [TtpTheme].
 */
object PitRaster {

    /**
     * Draw [block] in a [w] x [h] box leaning [skew] degrees about its centre (CSS
     * `skewX(-skew)`: the top goes right). [pad] is room for what hangs outside it.
     * On a [ground] the picture is opaque, and the GPU does not blend it.
     */
    fun sprite(w: Float, h: Float, k: Float, skew: Float = 0f, pad: Float = 0f,
               ground: Color? = null, block: Canvas.() -> Unit): PitSprite {
        val lean = tan(Math.toRadians(skew.toDouble())).toFloat()
        // One more px on each side for the antialiased edge.
        val insetX = ceil((lean * (h / 2 + pad) + pad) * k).toInt() + 1
        val insetY = ceil(pad * k).toInt() + 1
        val bitmap = Bitmap.createBitmap(ceil(w * k).toInt() + 2 * insetX,
            ceil(h * k).toInt() + 2 * insetY, Bitmap.Config.ARGB_8888)
        Canvas(bitmap).apply {
            ground?.let { drawColor(it.toArgb()) }
            translate(insetX.toFloat(), insetY.toFloat())
            scale(k, k)
            translate(lean * h / 2, 0f)
            skew(-lean, 0f)
            block()
        }
        if (ground != null) bitmap.setHasAlpha(false)
        return PitSprite(bitmap, w, h, insetX, insetY)
    }

    /** One line of type on its CSS `line-height: 1` box, cut with an ellipsis at [maxWidth]. */
    fun text(text: String, size: Float, weight: Int, color: Color, k: Float,
             tracking: Float = 0f, skew: Float = 0f,
             maxWidth: Float = Float.POSITIVE_INFINITY, ground: Color? = null): PitSprite {
        val type = type(size, weight, color, tracking)
        val line = fit(text, type, maxWidth)
        return sprite(advance(line, type), size, k, skew, pad = size * 0.2f, ground) {
            line(line, 0f, size / 2, type)
        }
    }

    /**
     * `.driver-badge` / `.driver-chip`: a name on its livery's tint, leaning 7
     * degrees. [line] is the CSS line-height, [maxWidth] the whole chip's.
     */
    fun driverChip(name: String, colorIndex: Int, size: Float, padX: Float, padY: Float,
                   radius: Float, k: Float, line: Float = 1f, tracking: Float = 0f,
                   maxWidth: Float = Float.POSITIVE_INFINITY): PitSprite {
        val type = type(size, 1000, Tokens.pit.role("badge-ink"), tracking)
        val fitted = fit(name, type, maxWidth - 2 * padX)
        // A name cut short fills the chip, as CSS's ellipsis does.
        val w = if (fitted == name) advance(fitted, type) + 2 * padX else maxWidth
        val h = size * line + 2 * padY
        return sprite(w, h, k, skew = 7f) {
            drawRoundRect(0f, 0f, w, h, radius, radius,
                fill(Tokens.pit.tint("driverFill", colorIndex)))
            line(fitted, padX, h / 2, type)
        }
    }

    fun fill(color: Color) = Paint(Paint.ANTI_ALIAS_FLAG).apply { this.color = color.toArgb() }

    fun type(size: Float, weight: Int, color: Color, tracking: Float = 0f) =
        // Linear and subpixel, so an advance is the font's own at any size, as a
        // browser's is.
        TextPaint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG or Paint.LINEAR_TEXT_FLAG).apply {
            typeface = Fonts.pitTypeface(weight)
            textSize = size
            letterSpacing = tracking / size
            this.color = color.toArgb()
        }

    /**
     * A line's CSS width: `letter-spacing` follows every glyph, the last one too.
     * Not `measureText`, which rounds up to a whole px and, on Android 15 and
     * later, leaves the spacing at the line's ends out.
     */
    fun advance(text: String, type: Paint): Float =
        type.getRunAdvance(text, 0, text.length, 0, text.length, false, text.length)

    /** [text] from [x], in a line box centred on [centerY]. */
    fun Canvas.line(text: String, x: Float, centerY: Float, type: Paint) {
        val fm = type.fontMetrics
        val half = if (spacesLineEnds) type.letterSpacing * type.textSize / 2 else 0f
        drawText(text, x - half, centerY - (fm.ascent + fm.descent) / 2, type)
    }

    fun fit(text: String, type: TextPaint, maxWidth: Float): String =
        if (advance(text, type) <= maxWidth) text
        else TextUtils.ellipsize(text, type, maxWidth, TextUtils.TruncateAt.END).toString()

    /**
     * Whether this Android draws half the letter-spacing before a line's first
     * glyph and half after its last. Android 15 stopped; CSS puts all of it after.
     */
    val spacesLineEnds: Boolean by lazy {
        val p = Paint().apply { textSize = 100f }
        val plain = p.measureText("n")
        p.letterSpacing = 1f
        p.measureText("n") > plain + 50f
    }

    /**
     * On and off lengths of a dashed CSS border on a closed line [length] long:
     * Blink's two on, one off in border widths, the gap stretched to close evenly.
     */
    fun dashes(length: Float, width: Float): FloatArray {
        val on = 2 * width
        val n = floor(length / (on + width))
        val wide = length / n - on
        val tight = length / (n + 1) - on
        val off = if (tight <= 0 || abs(wide - width) < abs(tight - width)) wide else tight
        return floatArrayOf(on, off)
    }
}

/** [sprite] on its own layout box, untransformed; the lean draws outside it. */
@Composable
fun PitSpriteImage(sprite: PitSprite, modifier: Modifier = Modifier) {
    val image = remember(sprite) { sprite.bitmap.asImageBitmap() }
    Canvas(modifier.size(sprite.w.dp, sprite.h.dp)) {
        drawImage(image, Offset(-sprite.insetX.toFloat(), -sprite.insetY.toFloat()))
    }
}
