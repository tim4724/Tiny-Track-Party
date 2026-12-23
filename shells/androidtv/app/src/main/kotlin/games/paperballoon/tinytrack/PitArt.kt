package games.paperballoon.tinytrack

import android.content.res.Resources
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.PorterDuffColorFilter
import android.graphics.PorterDuffXfermode
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.util.Log
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.unit.Dp
import java.util.concurrent.Executors

/** A car as its driver dressed it: the kit model, `CAR_COLORS` index and `CAR_SKINS` index. */
data class CarLook(val model: String, val paint: Int, val skin: Int)

/**
 * The Pit Pass pictures, and the ONLY thing that decodes them. At file size they
 * do not fit this process (the photo alone is 22 MB, a car 4.6), so each [Kind]
 * has a sample size, and every decode runs on one background thread: none may
 * land on the thread the race is drawn on.
 *
 * Main thread only, like everything else in this shell.
 */
object PitArt {

    /**
     * A picture's decode: every [sample]th px, and 16 bits where there is no alpha.
     * A WebP is scaled to that, but a PNG's px in between are SKIPPED, which leaves
     * its edges jagged: [halvings] average it down instead.
     */
    enum class Kind(val sample: Int, val config: Bitmap.Config = Bitmap.Config.ARGB_8888,
                    val halvings: Int = 0) {
        /** A car as a board's main picture. */
        CAR(2),
        /** In the lobby's dock, 225 px wide. */
        CAR_SEAT(4),
        /** A podium's second step: a render of its own, so the number reads right. */
        CAR_RIGHT(2),
        /** In a results row or the three-player panel, 115 px wide. A larger
         *  decode would skip texels when drawn at this size. */
        CAR_ROW(8),
        /** A cup's trophy on the lobby's shelf. */
        TROPHY_SHELF(1, halvings = 2),
        /** The same file beside the champion. */
        TROPHY(1),
        /** A track platform as a board's main picture. */
        FEATURE(1),
        /** The lobby window before its first scene. */
        PHOTO(2, Bitmap.Config.RGB_565),
        /** To 360 px, for the 270 it is drawn at. */
        WORDMARK(2, halvings = 2),
        /** White masks to tint from `tv/`. */
        GLYPH(1),
    }

    /** [look] is a car's alone: [path] then names its view, and its layers are put together. */
    data class Art(val kind: Kind, val path: String, val look: CarLook? = null)

    fun car(look: CarLook) = Art(Kind.CAR, look.model, look)
    fun carSeat(look: CarLook) = Art(Kind.CAR_SEAT, look.model, look)
    fun carRight(look: CarLook) = Art(Kind.CAR_RIGHT, "${look.model}-right", look)
    fun carRow(look: CarLook) = Art(Kind.CAR_ROW, look.model, look)
    fun trackFeature(id: String) = Art(Kind.FEATURE, "tracks/$id.webp")
    fun trophyShelf(cup: String) = Art(Kind.TROPHY_SHELF, "tv/trophy-$cup.png")
    fun trophy(cup: String) = Art(Kind.TROPHY, "tv/trophy-$cup.png")
    fun glyph(name: String) = Art(Kind.GLYPH, "tv/$name.png")
    val photo = Art(Kind.PHOTO, "riptide.webp")
    /** The one picture in `res/`, where the launch theme's siblings live. */
    val wordmark = Art(Kind.WORDMARK, "")

    private lateinit var resources: Resources
    private lateinit var flames: GameProtocol.Flames
    private val main = Handler(Looper.getMainLooper())
    private val pictures = HashMap<Art, MutableState<Bitmap?>>()
    private val decoder = Executors.newSingleThreadExecutor { work ->
        Thread({
            Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND)
            work.run()
        }, "ttp-art")
    }

    fun attach(resources: Resources) { this.resources = resources }
    fun attach(flames: GameProtocol.Flames) { this.flames = flames }

    /**
     * The decoded picture, or null until it is. The first ask starts the decode,
     * so asking early is the prefetch; a composable that asks is recomposed when
     * the picture lands. An unstaged file stays null and draws nothing.
     */
    fun bitmap(art: Art): Bitmap? = pictures.getOrPut(art) {
        mutableStateOf<Bitmap?>(null).also { slot ->
            decoder.execute {
                val decoded = decode(art)
                main.post { slot.value = decoded }
            }
        }
    }.value

    /**
     * Forget every picture of [kinds]. Only once no screen that shows them is
     * composed: a reader would ask again and decode it back in.
     */
    fun release(vararg kinds: Kind) {
        pictures.keys.removeAll { it.kind in kinds }
    }

    /** Forget the seat pictures of cars nobody in the lobby drives any more. */
    fun keepSeats(looks: Collection<CarLook>) {
        pictures.keys.removeAll { it.kind == Kind.CAR_SEAT && it.look !in looks }
    }

    private fun decode(art: Art): Bitmap? {
        val bitmap = if (art.look != null) paintedCar(art, art.look) else file(art, art.path)
        if (bitmap == null) Log.w("PitArt", "no picture for $art")
        // Drawn at a third of the decode and less, where a plain bilinear skips texels.
        bitmap?.setHasMipMap(true)
        return bitmap
    }

    /**
     * `public/shared/carArt.js`'s compose: a car in white paint, times a layer
     * holding the driver's colour where the skin's mask lets it through and white
     * elsewhere. The flames' ink lies under the colour, wherever there is paint.
     */
    private fun paintedCar(art: Art, look: CarLook): Bitmap? {
        val body = file(art, "${art.path}.${if (look.skin == 0) "own" else "body"}.webp") ?: return null
        val tint = Bitmap.createBitmap(body.width, body.height, Bitmap.Config.ARGB_8888)
        val layer = Canvas(tint)
        layer.drawColor(android.graphics.Color.WHITE)
        fun pour(mask: String, color: Int) = file(art, "${art.path}.$mask.webp")?.let {
            layer.drawBitmap(it, 0f, 0f, Paint().apply { colorFilter = PorterDuffColorFilter(color, PorterDuff.Mode.SRC_IN) })
        }
        if (look.skin == flames.skin) pour("bare", flames.inks[look.paint])
        pour(if (look.skin < 0) "bare" else look.skin.toString(), Tokens.car(look.paint).toArgb())
        val out = body.copy(Bitmap.Config.ARGB_8888, true)
        // PorterDuff's MULTIPLY is a plain product, alpha too: the white layer keeps the car's edge.
        Canvas(out).drawBitmap(tint, 0f, 0f, Paint().apply { xfermode = PorterDuffXfermode(PorterDuff.Mode.MULTIPLY) })
        return out
    }

    private fun file(art: Art, path: String): Bitmap? {
        val options = BitmapFactory.Options().apply {
            inSampleSize = art.kind.sample
            inPreferredConfig = art.kind.config
            inScaled = false
        }
        var bitmap = try {
            if (art.kind == Kind.WORDMARK) BitmapFactory.decodeResource(resources, R.drawable.wordmark, options)
            else resources.assets.open("pit-pass/$path")
                .use { BitmapFactory.decodeStream(it, null, options) }
        } catch (_: java.io.IOException) {
            null
        }
        repeat(art.kind.halvings) {
            bitmap = bitmap?.let { Bitmap.createScaledBitmap(it, it.width / 2, it.height / 2, true) }
        }
        return bitmap
    }
}

/**
 * [art] whole and centred in the box (`object-fit: contain`), the photo filling
 * it; nothing until it is decoded. A car that is painted again keeps its last
 * picture until the next is ready. [tint] is for a mask, or a picture's silhouette.
 */
@Composable
fun PitPicture(art: PitArt.Art, modifier: Modifier = Modifier, tint: Color? = null) {
    Box(modifier) {
        val last = remember { arrayOfNulls<Bitmap>(1) }
        val bitmap = PitArt.bitmap(art)?.also { last[0] = it }
            ?: last[0].takeIf { art.look != null } ?: return@Box
        Image(
            bitmap = remember(bitmap) { bitmap.asImageBitmap() },
            contentDescription = null,
            modifier = Modifier.matchParentSize(),
            contentScale = if (art.kind == PitArt.Kind.PHOTO) ContentScale.Crop else ContentScale.Fit,
            colorFilter = tint?.let { ColorFilter.tint(it) },
            filterQuality = FilterQuality.High,
        )
    }
}

/**
 * The wordmark on the box the CSS lays out before its tilt, [width] across.
 *
 * `brand/wordmark.png` has the -4 degree tilt and its margins baked in: the mark
 * is centred on the canvas, its untilted width 0.966 of it (`brand-paint.mjs`).
 */
@Composable
fun PitWordmark(width: Dp, modifier: Modifier = Modifier) {
    Box(modifier.size(width, width * (217f / 551f)), contentAlignment = Alignment.Center) {
        val canvas = width / 0.966f
        PitPicture(PitArt.wordmark, Modifier.requiredSize(canvas, canvas * (1320f / 2880f)))
    }
}
