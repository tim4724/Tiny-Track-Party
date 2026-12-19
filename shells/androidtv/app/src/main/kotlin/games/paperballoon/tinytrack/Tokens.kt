package games.paperballoon.tinytrack

import android.content.res.AssetManager
import android.util.Log
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import org.json.JSONObject

/**
 * The "Toy Box" palette, read at boot from the SAME file the web's CSS is baked
 * to.
 *
 * `public/shared/theme.css` is the authored source of the look;
 * `scripts/gen-design-tokens.mjs` bakes its `:root` block to
 * `public/shared/design-tokens.json` (typed, aliases resolved), and
 * `stage-assets.sh` copies that file verbatim into `assets/`. Reading it here
 * rather than transcribing hex is not tidiness: it is the mitigation
 * `docs/native-port/architecture.md` accepted when it allowed three
 * implementations of the look. A hex literal in Kotlin is a fourth
 * source that nothing in the tree watches, and `--accent` has already moved once
 * (amber → red).
 *
 * So: **no colour or length that exists in `design-tokens.json` may be spelled
 * again in Kotlin.**
 *
 * ## Lengths are AUTHORED PIXELS, and that is why they are returned as `Dp`
 *
 * The app installs a [LocalDensity] override at its root
 * (`density = windowWidthPx / 1920f`), under which one `dp` is one authored
 * pixel — the same number `theme.css` writes and the same number the tvOS Swift
 * writes as a point. So a token's px value becomes a `Dp` with no arithmetic,
 * exactly as it does on tvOS. See `shells/androidtv/CLAUDE.md`.
 */
object Tokens {

    private val colors = HashMap<String, Color>()
    private val lengths = HashMap<String, Dp>()
    private val numbers = HashMap<String, Float>()

    /**
     * The `car-*` group **in file order**. That order is the `colorIndex` a seat
     * carries, so it may not be sorted or reordered.
     */
    private val liveries = ArrayList<Color>()
    private var loaded = false

    /**
     * What a missing token resolves to. Screaming magenta on purpose: it is in
     * neither the chrome palette nor the livery palette, so a token that failed
     * to load is unmistakable in a screenshot instead of quietly blending into
     * the paper. Same reasoning as [Copy]'s `[key?]`.
     */
    private val missing = Color(1f, 0f, 1f, 1f)

    /**
     * Read `assets/design-tokens.json`. Call once at boot, before the first
     * composition.
     *
     * A failure stops a developer and limps in release — see [tokenRequire], which
     * is what makes that true. It must NOT be `kotlin.assert`.
     */
    fun load(assets: AssetManager) {
        if (loaded) return
        loaded = true

        val text = try {
            assets.open("design-tokens.json").use { it.readBytes() }.toString(Charsets.UTF_8)
        } catch (_: Throwable) {
            tokenRequire(false) { "design-tokens.json is not in the APK — run shells/androidtv/scripts/stage-assets.sh" }
            return
        }
        val root = try { JSONObject(text) } catch (_: Throwable) {
            tokenRequire(false) { "design-tokens.json did not parse" }
            return
        }
        val entries = root.optJSONArray("tokens") ?: run {
            tokenRequire(false) { "design-tokens.json did not parse as { tokens: [...] }" }
            return
        }

        for (i in 0 until entries.length()) {
            val e = entries.optJSONObject(i) ?: continue
            val name = e.optString("name", "")
            when (e.optString("type", "")) {
                // The bake resolves aliases AND pre-splits every colour into
                // `rgba`, so there is no hex parser here and no `color-mix` to
                // evaluate. That pre-splitting is the whole point of the typed
                // bake — three shells parsing CSS colour syntax three ways is
                // exactly the drift it removes.
                "color" -> rgba(e.opt("rgba"))?.let { colors[name] = it }
                "length" -> if (e.has("px")) lengths[name] = e.getDouble("px").toFloat().dp
                // A bare number, which the bake cannot type as anything better:
                // the safe-zone insets are FRACTIONS of a surface, and a fraction
                // has no unit for `length` to have parsed. Anything raw that is
                // not a number (a font stack, a keyword, the shadows' `none`)
                // simply does not land here, which is why this is a filter and
                // not a cast.
                "raw" -> e.optString("resolved", "").trim().toFloatOrNull()
                    ?.let { numbers[name] = it }
                // "font-stack" is deliberately ignored. The stack names the CSS
                // families the browser resolves through @font-face; the faces
                // THIS app can ask for are the static TTFs gen-fonts.py renamed,
                // which the stack does not spell. Type lives in Fonts.kt.
            }
        }

        // Order-preserving, and taken by PREFIX rather than by the group's label
        // so a reworded CSS comment cannot silently reshuffle the liveries.
        // (`--car`, the semantic role, does not match "car-".)
        for (i in 0 until entries.length()) {
            val name = entries.optJSONObject(i)?.optString("name", "") ?: continue
            if (name.startsWith("car-")) colors[name]?.let { liveries.add(it) }
        }

        assertWhole(if (root.has("count")) root.getInt("count") else null, entries.length())
        pit.load(root.optJSONObject("pitPass"))
    }

    /**
     * A file that parses but is SHORT is the dangerous case: every token it
     * dropped resolves to magenta, and a half-magenta screen looks like a
     * theming mistake rather than a staging one. Two checks, because they catch
     * different failures — the bake's own `count` catches a truncated copy, the
     * required-name sweep catches a bake that renamed something.
     */
    private fun assertWhole(declared: Int?, parsed: Int) {
        tokenRequire(declared == null || declared == parsed) {
            "design-tokens.json declares $declared tokens but $parsed parsed — stale copy?"
        }
        for (n in listOf("paper", "ink", "ink-2", "ink-3", "red", "green", "blue", "purple",
            "brand", "accent", "danger", "item", "surface", "surface-2", "hairline",
            "grass", "edge", "pick", "press", "glass", "frost", "frost-flat")) {
            tokenRequire(colors[n] != null) { "design-tokens.json is missing --$n" }
        }
        tokenRequire(liveries.size == 8) { "expected 8 car liveries, got ${liveries.size}" }
        for (n in listOf("r-sm", "r", "r-lg", "r-pill")) {
            tokenRequire(lengths[n] != null) { "design-tokens.json is missing the length --$n" }
        }
        for (n in listOf("safe-frac-x", "safe-frac-y",
            "track-map-casing", "track-map-road",
            "track-map-start-r", "track-map-start-ring")) {
            tokenRequire(numbers[n] != null) { "design-tokens.json is missing the number --$n" }
        }
    }

    private fun rgba(any: Any?): Color? {
        val a = any as? org.json.JSONArray ?: return null
        if (a.length() != 4) return null
        // The bake writes r/g/b in 0..255 and alpha in 0..1, and Color's
        // component constructor is sRGB — the same space a CSS hex is in.
        return Color(
            (a.getDouble(0) / 255.0).toFloat(),
            (a.getDouble(1) / 255.0).toFloat(),
            (a.getDouble(2) / 255.0).toFloat(),
            a.getDouble(3).toFloat(),
        )
    }

    // -- lookup -------------------------------------------------------------

    /** By raw token name, kebab-case exactly as the CSS spells it minus the `--`. */
    fun color(name: String): Color = colors[name] ?: missing.also {
        tokenRequire(false) { "no design token --$name" }
    }

    /** Any length token, in AUTHORED pixels — which under the root density override is `dp`. */
    fun length(name: String): Dp = lengths[name] ?: 0.dp.also {
        tokenRequire(false) { "no length token --$name" }
    }

    fun radius(name: String): Dp = length(name)

    /**
     * A unitless token as a number, or null when the bake does not carry it.
     *
     * NULL RATHER THAN A DEFAULT, unlike [color] and [length], because the one
     * caller has a better fallback than this file could invent: the safe insets
     * default to 2.5% in C++, and a zero pushed from here would replace that with
     * no safe zone at all. The caller skips the push instead.
     */
    fun number(name: String): Float? = numbers[name]

    /**
     * The TV overscan margin a FULL-SCREEN board keeps clear of each edge, in
     * authored px — so `dp` under the root density override, and 48 x 27 at the
     * 2.5% the token declares. Google's TV guidance asks for double that (its
     * 48 x 27 is against a 960 x 540 dp layout, which is 96 x 54 here); the
     * token's own note in `theme.css` says why this tree does not follow it.
     *
     * **The per-cell HUD does not use these.** Its rects arrive already inset
     * from `ttp_display_cell_rects`, because only C++ knows which of a cell's
     * edges are screen edges — a stacked pair's shared divider is not one, and
     * padding it would be a margin against nothing. These are for the boards
     * that really do run to the bezel.
     *
     * Zero if the bake is missing them, which is [assertWhole]'s complaint to
     * make and not this accessor's — same as [length].
     */
    val safeMarginX: Dp get() = ((number("safe-frac-x") ?: 0f) * AUTHORED_WIDTH).dp
    val safeMarginY: Dp get() = ((number("safe-frac-y") ?: 0f) * AUTHORED_HEIGHT).dp

    /**
     * The inset the LEGAL BOARDS (the ⓘ's info board, the licenses list and a
     * license's text) are laid out from: what tvOS gets for free on every
     * pushed page, its system safe area of 90 x 60 pt on an always-1920x1080
     * layout. Both shells' boards start at that edge so they land on the same
     * pixels, which is what makes their columns in the screens gallery
     * comparable.
     *
     * DELIBERATELY NOT [safeMarginX]. That token is the 2.5% the chrome over
     * the 3D keeps clear, chosen against Google's 5% so it reads as cornered
     * rather than floating; these boards are paper with nothing to corner, and
     * tvOS already draws them a system safe area in. A hand-typed pair rather
     * than a token because its source is Apple's platform, not `theme.css`
     * (`shells/androidtv/CLAUDE.md`, "The info board").
     */
    val legalInsetX: Dp = 90.dp
    val legalInsetY: Dp = 60.dp

    /**
     * A player's livery, by the `colorIndex` a seat carries. Wrapping, with the
     * same negative-safe modulo `protocol.h`'s `car_stats` uses.
     *
     * **These are LIVERIES, not chrome.** Chrome in this design system is
     * red / green / blue / purple ONLY — amber, pink, orange and cyan exist in
     * this palette and nowhere else in the UI. Do not reach for `car(1)` because
     * a button wants to be yellow; that veto is the whole reason the two
     * palettes are separate groups in `theme.css`.
     */
    fun car(index: Int): Color {
        if (liveries.isEmpty()) return missing
        val n = liveries.size
        return liveries[((index % n) + n) % n]
    }

    /**
     * Assert the livery palette still matches the engine's `CAR_COLORS`.
     *
     * There are two ABI-visible spellings of these eight colours in this app:
     * this file's (via `theme.css`, whose own comment says it mirrors
     * `CAR_COLORS`) and `ttp_protocol_manifest_json()`'s, which is the sanctioned
     * port source named in CLAUDE.md. Two spellings of one fact is what the
     * manifest rule forbids, and the web resolves it with
     * `tests/config-drift.test.js`. This is that check, in the only place an
     * Android build can see both lists at once. Debug only, and called after the
     * engine is up — not from [load], where it is not.
     */
    fun assertLiveriesMatchEngine() {
        if (!BuildConfigIsDebug) return
        val engine = TtpJson.obj(Ttp.ttp_protocol_manifest_json()).optJSONArray("CAR_COLORS")
        if (engine == null) {
            tokenRequire(false) { "ttp_protocol_manifest_json() carries no CAR_COLORS" }
            return
        }
        tokenRequire(engine.length() == liveries.size) {
            "CAR_COLORS has ${engine.length()} entries, design-tokens.json has ${liveries.size}"
        }
        for (i in 0 until minOf(engine.length(), liveries.size)) {
            val want = engine.optString(i, "").lowercase()
            tokenRequire(hexRGB(liveries[i]) == want) {
                "livery $i: engine says $want, design-tokens.json says ${hexRGB(liveries[i])}"
            }
        }
    }

    /** `#rrggbb`, lowercase — the spelling `protocol.h` uses. */
    private fun hexRGB(c: Color): String = String.format(
        "#%02x%02x%02x",
        Math.round(c.red * 255f), Math.round(c.green * 255f), Math.round(c.blue * 255f),
    )

    // -- Pit Pass -----------------------------------------------------------

    /** What every Pit Pass screen draws from; see [Pit]. */
    val pit = Pit()

    /**
     * The `.pit-pass` scope of `theme.css` (the file's `pitPass` key), which
     * overrides the `:root` palette above on the display and the phone.
     *
     * **Inside Pit Pass never read `pick`, `press`, `focus-ring`, `frost` or
     * `glass` off [Tokens]**: those are Toy Box surfaces the scope does not
     * restyle, so they resolve and are simply the wrong colour.
     */
    class Pit internal constructor() {
        /** The scope's tokens and the named inline colours; the bake keeps the two disjoint. */
        private val colors = HashMap<String, Color>()
        private val numbers = HashMap<String, Float>()
        private val tints = HashMap<String, List<Color>>()

        internal fun load(pitPass: JSONObject?) {
            for (key in listOf("tokens", "roles")) {
                val entries = pitPass?.optJSONArray(key) ?: continue
                for (i in 0 until entries.length()) {
                    val e = entries.optJSONObject(i) ?: continue
                    rgba(e.opt("rgba"))?.let { colors[e.optString("name", "")] = it }
                }
            }
            pitPass?.optJSONObject("numbers")?.let { n ->
                for (key in n.keys()) numbers[key] = n.getDouble(key).toFloat()
            }
            pitPass?.optJSONObject("tints")?.let { t ->
                for (key in t.keys()) {
                    val row = t.getJSONArray(key)
                    val one = rgba(row)
                    if (one != null) colors[key] = one
                    else tints[key] = (0 until row.length()).mapNotNull { rgba(row.opt(it)) }
                }
            }

            for (n in PIT_REQUIRED) {
                tokenRequire(colors[n] != null) { "design-tokens.json pitPass is missing $n" }
            }
            for (n in listOf("driverFill", "rowTint", "finishedFace", "finishedInk")) {
                tokenRequire(tints[n]?.size == 8) { "design-tokens.json pitPass has no 8 $n tints" }
            }
            for (n in listOf("preview-scale", "base-weight", "border-px")) {
                tokenRequire(numbers[n] != null) { "design-tokens.json pitPass is missing the number $n" }
            }
        }

        /** A colour the web spells inline in one rule, by the name `gen-design-tokens.mjs` gives it. */
        fun role(name: String): Color = colors[name] ?: missing.also {
            tokenRequire(false) { "no Pit Pass colour $name" }
        }

        /** A seat's livery mixed as [kind] asks, by `colorIndex`; wraps like [car]. */
        fun tint(kind: String, colorIndex: Int): Color {
            val row = tints[kind]
            tokenRequire(!row.isNullOrEmpty()) { "no Pit Pass tint $kind" }
            if (row.isNullOrEmpty()) return missing
            return row[Math.floorMod(colorIndex, row.size)]
        }

        fun number(name: String): Float = numbers[name] ?: 0f.also {
            tokenRequire(false) { "no Pit Pass number $name" }
        }

        val paper get() = role("paper")
        val ink get() = role("ink")
        val ink2 get() = role("ink-2")
        val ink3 get() = role("ink-3")
        val red get() = role("red")
        val blue get() = role("blue")
        val green get() = role("green")
        val brand get() = role("brand")
        val accent get() = role("accent")
        val danger get() = role("danger")
        val hairline get() = role("hairline")
        val surface2 get() = role("surface-2")
        val sky get() = role("sky")
        val turnInk get() = role("turn-ink")
        val brakeInk get() = role("brake-ink")
        val mint get() = role("mint")
        val mintInk get() = role("mint-ink")
        /** A bot's podium step. `role("bot-step")` is the colour it is mixed from. */
        val rowTintBot get() = role("rowTintBot")
    }

    private val PIT_REQUIRED = listOf(
        "paper", "ink", "ink-2", "ink-3", "red", "blue", "green", "brand", "accent",
        "danger", "hairline", "surface-2", "sky", "turn-ink", "brake-ink", "mint",
        "mint-ink", "dock", "dock-rule", "open-ring", "open-plus", "ready-disc",
        "ready-ink", "star-off", "action-ink", "held-action", "badge-ink", "lap-well",
        "lamp-off", "slot-edge", "slot-empty", "pause-tile", "pause-glyph", "edge-pale",
        "wash", "checks-ink", "confetti-1", "confetti-2", "confetti-3", "confetti-4",
        "bot-step", "cpu-face", "tag-shadow", "pill-shadow",
    )

    // -- named accessors ----------------------------------------------------

    val paper get() = color("paper")
    val ink get() = color("ink")
    val ink2 get() = color("ink-2")
    val ink3 get() = color("ink-3")
    val red get() = color("red")
    val green get() = color("green")
    val blue get() = color("blue")
    val purple get() = color("purple")
    val brand get() = color("brand")
    val accent get() = color("accent")
    val danger get() = color("danger")
    val surface get() = color("surface")
    val surface2 get() = color("surface-2")
    val hairline get() = color("hairline")
    val grass get() = color("grass")
    val edge get() = color("edge")
    val pick get() = color("pick")
    val press get() = color("press")
    val glass get() = color("glass")
    val frostFlat get() = color("frost-flat")
}

/**
 * What `kotlin.assert` was supposed to be here, and is not.
 *
 * **`kotlin.assert` IS A NO-OP ON ANDROID.** It compiles to
 * `if (kotlin._Assertions.ENABLED) throw AssertionError(...)`, and that flag is
 * `javaClass.desiredAssertionStatus()`, which ART answers `false` for in every
 * build — debug included, because Android has no `-ea`. Every check in this file
 * was dead code: an unstaged design-tokens.json gave a screaming-magenta UI with
 * zero radii, no log line and no crash, and `assertLiveriesMatchEngine` — which
 * exists specifically to catch the liveries drifting from the engine's CAR_COLORS
 * — never ran. The tvOS twin's `assertionFailure` does fire; this was a
 * transcription that lost its teeth.
 *
 * Logs ALWAYS, so a release build says what went wrong, and throws only in debug,
 * because crashing a shipping TV app over a chrome colour is worse than painting
 * it magenta.
 */
internal inline fun tokenRequire(ok: Boolean, why: () -> String) {
    if (ok) return
    val message = why()
    Log.e("TtpTokens", message)
    if (BuildConfigIsDebug) throw IllegalStateException(message)
}

/**
 * `BuildConfig.DEBUG` without depending on the generated class, so this file
 * compiles in isolation and in a unit test.
 */
internal val BuildConfigIsDebug: Boolean =
    try {
        Class.forName("games.paperballoon.tinytrack.BuildConfig")
            .getField("DEBUG").getBoolean(null)
    } catch (_: Throwable) {
        false
    }
