package games.paperballoon.tinytrack

import android.content.res.AssetManager
import android.graphics.Typeface
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp

/**
 * Nunito, the one family Pit Pass uses, as the static faces Android can actually load.
 *
 * `theme.css` ships ONE variable woff2 and lets the browser
 * interpolate the weight axis. Neither half survives the port: Android's font
 * loader cannot read woff2 at all. `shells/tvos/scripts/gen-fonts.py` bakes the
 * weights the TV shells ask for into static TTFs, and `stage-assets.sh` copies
 * those into `assets/fonts/`.
 *
 * TV VIEWING DISTANCE: there is no scale factor in here. The web's sizes are
 * authored for a monitor at arm's length and would be timid across a room, but
 * baking a global multiplier would make every call site lie about what it asked
 * for. Callers pass the web's own size at 1920 wide.
 *
 * Loaded FROM ASSETS rather than `res/font/`, because a resource name may not
 * contain a capital or a dash and the staged files are `Nunito-ExtraBold.ttf`.
 * Renaming them for the resource system would put a second spelling of each face
 * between the bake and this file.
 */
object Fonts {

    /** Only the weights `gen-fonts.py` bakes. */
    private val NUNITO = listOf(700 to "Bold", 750 to "W750", 800 to "ExtraBold",
        900 to "Black", 950 to "W950", 1000 to "W1000")

    /**
     * CSS weight up to, to baked weight. The same rows as `Fonts.swift`: each
     * toolkit would resolve an unbaked weight its own way.
     */
    private val PIT_SNAP = listOf(725 to 700, 775 to 750, 850 to 800, 925 to 900, 980 to 950, 1000 to 1000)

    private lateinit var assets: AssetManager
    private val typefaces = HashMap<Int, Typeface>()

    private lateinit var nunito: FontFamily

    /** Once at boot, before the first composition. */
    fun load(assets: AssetManager) {
        this.assets = assets
        nunito = FontFamily(NUNITO.map { (weight, style) ->
            Font(path = "fonts/Nunito-$style.ttf", assetManager = assets, weight = FontWeight(weight))
        })
    }

    /**
     * Pit Pass: Nunito at [size] authored px and a CSS `font-weight`, snapped to
     * the nearest baked face.
     */
    fun pit(size: Float, cssWeight: Int): TextStyle =
        TextStyle(fontFamily = nunito, fontWeight = FontWeight(pitWeight(cssWeight)), fontSize = size.sp)

    /** The face [pit] uses, for type drawn into a bitmap. */
    fun pitTypeface(cssWeight: Int): Typeface = typefaces.getOrPut(pitWeight(cssWeight)) {
        val style = NUNITO.first { it.first == pitWeight(cssWeight) }.second
        Typeface.createFromAsset(assets, "fonts/Nunito-$style.ttf")
    }

    private fun pitWeight(cssWeight: Int) = PIT_SNAP.first { cssWeight <= it.first }.second
}
