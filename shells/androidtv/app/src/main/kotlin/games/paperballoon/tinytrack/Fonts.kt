package games.paperballoon.tinytrack

import android.content.res.AssetManager
import android.graphics.Typeface
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp

/**
 * The web's two families, as the static faces Android can actually load.
 *
 * `theme.css` ships ONE variable woff2 per family and lets the browser
 * interpolate the weight axis. Neither half survives the port: Android's font
 * loader cannot read woff2 at all. `shells/tvos/scripts/gen-fonts.py` bakes the
 * weights the TV shells ask for into static TTFs, and `stage-assets.sh` copies
 * those into `assets/fonts/`.
 *
 * `--font-display` is Fredoka (headings, numerals, buttons, chips, the wordmark,
 * the countdown — "everything display-ish"); `--font-body` is Nunito, which the
 * display uses for its rare running text.
 *
 * TV VIEWING DISTANCE: there is no scale factor in here. The web's sizes are
 * authored for a monitor at arm's length and would be timid across a room, but
 * baking a global multiplier would make every call site lie about what it asked
 * for, and the two boards that need the most correction (the wordmark, the
 * countdown) carry their own poster scale. Callers pass a TV-appropriate size.
 *
 * Loaded FROM ASSETS rather than `res/font/`, because a resource name may not
 * contain a capital or a dash and the staged files are `Fredoka-SemiBold.ttf`.
 * Renaming them for the resource system would put a second spelling of each face
 * between the bake and this file.
 */
object Fonts {

    /**
     * Only the weights `gen-fonts.py` bakes. Fredoka's variable axis stops at
     * 700, so there is nothing heavier to bake and `.ExtraBold`/`.Black` requests
     * CLAMP to Bold — exactly as the browser clamps `font-weight: 800` past a
     * declared `300 700` range. Do not "fix" this by faking a heavier face with
     * a stroke; the wordmark's weight comes from its poster SIZE.
     */
    private val FREDOKA = listOf(600 to "SemiBold", 700 to "Bold")

    private val NUNITO = listOf(700 to "Bold", 750 to "W750", 800 to "ExtraBold",
        900 to "Black", 950 to "W950", 1000 to "W1000")

    /**
     * CSS weight up to, to baked weight. The same rows as `Fonts.swift`: each
     * toolkit would resolve an unbaked weight its own way.
     */
    private val PIT_SNAP = listOf(725 to 700, 775 to 750, 850 to 800, 925 to 900, 980 to 950, 1000 to 1000)

    private lateinit var assets: AssetManager
    private val typefaces = HashMap<Int, Typeface>()

    lateinit var display: FontFamily
        private set
    lateinit var body: FontFamily
        private set

    /**
     * Build both families. Once at boot, before the first composition.
     *
     * A FontFamily carrying every baked face lets Compose resolve
     * `fontWeight = FontWeight(600)` itself, which is the same "nearest face"
     * job `Fonts.swift` does by hand — the difference is that Compose's resolver
     * is the platform's, so a weight the design system does not bake resolves the
     * way the rest of the system resolves it.
     */
    fun load(assets: AssetManager) {
        this.assets = assets
        display = family("Fredoka", FREDOKA, assets)
        body = family("Nunito", NUNITO, assets)
    }

    /**
     * Pit Pass: Nunito at [size] authored px and a CSS `font-weight`, snapped to
     * the nearest baked face.
     */
    fun pit(size: Float, cssWeight: Int): TextStyle =
        TextStyle(fontFamily = body, fontWeight = FontWeight(pitWeight(cssWeight)), fontSize = size.sp)

    /** The face [pit] uses, for type drawn into a bitmap. */
    fun pitTypeface(cssWeight: Int): Typeface = typefaces.getOrPut(pitWeight(cssWeight)) {
        val style = NUNITO.first { it.first == pitWeight(cssWeight) }.second
        Typeface.createFromAsset(assets, "fonts/Nunito-$style.ttf")
    }

    private fun pitWeight(cssWeight: Int) = PIT_SNAP.first { cssWeight <= it.first }.second

    private fun family(name: String, faces: List<Pair<Int, String>>, assets: AssetManager) =
        FontFamily(faces.map { (weight, style) ->
            Font(path = "fonts/$name-$style.ttf", assetManager = assets,
                weight = FontWeight(weight))
        })

    /**
     * The weights the bake has a face for, named so a call site does not spell
     * a number it has none for. Pit Pass type goes through [pit] instead.
     */
    val semibold = FontWeight(600)
    val bold = FontWeight(700)
    /** Nunito only — the figures the CSS sets at 800 (times, totals). */
    val extraBold = FontWeight(800)
}
