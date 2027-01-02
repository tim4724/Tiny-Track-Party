package games.paperballoon.tinytrack

import android.content.res.AssetManager
import android.os.LocaleList
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale

/**
 * Every user-facing string in the app, in one place.
 *
 * **The model never emits words** (`ttp_ui.h`): `ttp_ui_results_view_json` answers
 * `{titleKey: "cup_champs", cupName: "Beach Cup"}`. This object turns its keys into
 * them, out of the tables the web and the phones read (`public/shared/locales/`),
 * staged as `strings.json` by `scripts/shell-strings.mjs`. So no sentence is typed
 * here, and a new one is added there first. tvOS's `Copy.swift` is the same table.
 *
 * NOT `strings.xml`, which holds the launcher label and nothing else.
 */
object Copy {

    /** The language on screen: the first of the TV's own that there is a table for. */
    var locale: Locale = Locale.ENGLISH
        private set
    private var table = JSONObject()
    private var english = JSONObject()
    private var plural = JSONArray()
    private var ordinals = JSONArray()

    /** Every launch, not once: a changed system language recreates the Activity. */
    fun load(assets: AssetManager) {
        val all = JSONObject(assets.open("strings.json").use { it.readBytes() }.toString(Charsets.UTF_8))
        val own = LocaleList.getDefault()
        val lang = (0 until own.size()).map { own[it].language }.firstOrNull(all::has) ?: "en"
        locale = Locale(lang)
        english = all.getJSONObject("en").getJSONObject("strings")
        val mine = all.getJSONObject(lang)
        table = mine.getJSONObject("strings")
        plural = mine.getJSONArray("plural")
        ordinals = mine.getJSONArray("ordinal")
    }

    /** [key]'s words with each {name} filled in; {n} also picks the plural form. */
    private fun text(key: String, vararg values: Pair<String, Any>, forms: JSONArray = plural): String {
        val entry = table.opt(key) ?: english.opt(key) ?: return key
        val n = values.firstOrNull { it.first == "n" }?.second as? Int ?: 0
        var out = if (entry is JSONObject) {
            entry.optString(forms.optString(if (n < 200) n else 100 + n % 100), entry.optString("other"))
        } else entry.toString()
        for ((name, value) in values) out = out.replace("{$name}", value.toString())
        return out
    }

    /**
     * A name from the catalogue (a cup, a licence section), which arrives in English
     * and is its own key. One with no entry, such as a track, stays as it came.
     */
    fun name(english: String): String = text(english)

    /** Upper case by the language's own rule: Turkish has two letters I. */
    fun upper(text: String): String = text.uppercase(locale)

    /**
     * What an unrecognised model key renders as.
     *
     * Deliberately NOT an English fallback and deliberately not empty. A key
     * this shell has no case for means the C++ grew an answer the Kotlin screens
     * do not know about — a real bug whose only symptom is a screen.
     * `"[cup_champs?]"` is visible in a screenshot; `""` and `"Results"` are not,
     * and both would let the gap ship.
     */
    private fun unknown(key: String) = "[$key?]"

    /**
     * Stands in for a piece of DATA the model should have supplied alongside a
     * key it did supply — a different bug from an unknown key, so a different
     * mark. `"?"` is the web's own fallback for a cup with no name.
     */
    const val unknownValue = "?"

    // -- keyed tables -------------------------------------------------------

    /** Spoken count for the lobby's row of question marks. */
    fun races(key: String, count: Int): String = when (key) {
        "one" -> text("races", "n" to 1)
        "endless" -> endlessRun
        "count" -> text("races", "n" to count)
        else -> unknown(key)
    }

    /**
     * `resultsView.titleKey` → the results overlay's header. A race outside a cup
     * (a board with no `sub`) is titled by its track: pass [singleTrack] there.
     */
    fun title(key: String, cupName: String?, singleTrack: String? = null): String = when (key) {
        "cup_champs" -> text("cup_champion", "cup" to name(cupName ?: unknownValue))
        "standings" -> text("standings")
        "results" -> singleTrack?.uppercase() ?: text("race_times")   // a track is English, not Turkish
        else -> unknown(key)
    }

    /**
     * `resultsView.sub.key` → the intermission subtitle, shown only during a cup
     * intermission; the podium's champion header says it all on its own.
     *
     * The two keys differ only in whether the series knows its length: an
     * endless cup has no "of N" to print, which is why the model spells them as
     * two keys rather than making the shell test `of != null`.
     */
    fun sub(key: String, cupName: String, race: Int, of: Int?): String = when (key) {
        "cup_race" -> "${name(cupName)} · ${text("race_n", "n" to race)}"
        "cup_race_of" -> "${name(cupName)} · ${text("race_n_of", "n" to race, "of" to (of ?: unknownValue))}"
        else -> unknown(key)
    }

    /**
     * `show-countdown`'s `cupRace.key` → the cup line under the start lights
     * (`CUP_RACE_COPY`, `raceOverlays.js`). An endless cup has no "of N".
     */
    fun cupRace(key: String, race: Int, of: Int?): String = when (key) {
        "race_of" -> text("race_n_of", "n" to race, "of" to (of ?: unknownValue))
        "final_race" -> text("final_race")
        "race" -> text("race_n", "n" to race)
        else -> unknown(key)
    }

    /**
     * `resultsView.newGameKey` → the results overlay's primary button. Mid-cup it
     * advances the series; at the end it ends the party.
     */
    fun newGame(key: String): String = when (key) {
        "next_race" -> text("next_race")
        "new_game" -> newGameLabel
        else -> unknown(key)
    }

    // -- formatters ---------------------------------------------------------

    /** A place, as the language writes it: "1st", "1.", "1er". */
    fun ordinal(n: Int): String = text("ordinal", "n" to n, forms = ordinals)

    /** The per-cell lap counter, under the place ordinal. */
    fun lap(lap: Int, of: Int): String = text("lap", "n" to lap, "of" to of)

    /** A finish time, one decimal, behind the language's own point or comma. */
    fun seconds(t: Double): String = text("seconds", "t" to String.format(locale, "%.1f", t))

    /** A cup row's running total. */
    fun points(n: Int): String = text("points", "n" to n)

    /**
     * What this race added to it. Zero is still printed ("+0") and styled quiet,
     * so the column never goes ragged.
     */
    fun gained(n: Int): String = "+$n"

    /** The same figure beside the lap time on a cup's last race board, where no
     *  total follows it to say what it counts. */
    fun gainedPoints(n: Int): String = "+${points(n)}"

    /**
     * The countdown banner. `n > 0` is the digit, `0` is GO, anything below is
     * the banner going away.
     */
    fun countdown(n: Int): String? = when {
        n > 0 -> n.toString()
        n == 0 -> go
        else -> null
    }

    // -- lobby --------------------------------------------------------------

    /**
     * Hangs under the join ticket for the whole lobby — joining stays possible
     * until the race starts.
     */
    val scanPrompt get() = text("scan_prompt")

    /**
     * What the ticket's URL line reads while the room is still warming
     * (`.ticket__wait`). The box is the same size either way, so this is what the
     * card holds rather than a gap that later fills.
     */
    val loading get() = text("loading")

    /** The shelf's heading, and the couch's star count after its drawn star. A
     *  locked cup's `done/need` is the same string beside a drawn padlock. */
    val cups get() = text("cups")
    fun starCount(earned: Int, total: Int) = "$earned/$total"

    /**
     * A cup's name on the SHELF drops a trailing " Cup" — the tab already says
     * these are cups, and "Beach Cup / Snow Cup / Backyard Cup" down a narrow
     * column is one word repeated four times. `renderCupShelf` strips it the same
     * way, and only on the shelf: the race card names the cup in full.
     */
    fun shortCup(name: String) = name(name.removeSuffix(" Cup"))

    /**
     * An unfilled seat. `ttp_ui_seat_grid_json` pads the grid with these; the
     * padding is the model's job so three shells cannot pad differently.
     */
    val openSeat get() = text("open_seat")

    /** The line under a taken seat's name: one of the three, and the host never
     *  readies. */
    val host get() = text("host")
    val ready get() = text("ready")
    val choosingCar get() = text("choosing_car")

    /** The cup sticker when the host picked Random rather than a cup or a track. */
    val random get() = text("Random")

    /**
     * The cup sticker for the World Tour: one random track per cup, raced in the
     * cups' difficulty order.
     */
    val worldTour get() = text("World Tour")

    /** The same pick with no last race (`racesKey` "endless"). */
    val endlessRun get() = text("Endless Run")

    /** The legal pages are at /en/ and, in German, at the root. */
    fun legalPage(url: String) = if (locale.language == "de") url.replace("/en/", "/") else url

    // -- info board ---------------------------------------------------------

    /** The lobby's ⓘ, which is icon-only on screen — this is what a screen reader
     *  announces. */
    val info get() = text("info")

    /**
     * The two central legal pages, as their cards' labels. They are the web
     * footer's own words (`site-foot`), and the URLs they point at are read out of
     * that footer rather than typed here (see [Legal]).
     */
    val privacy get() = text("privacy")
    val imprint get() = text("imprint")

    /** The attribution board, and the button that opens it. The word matches the
     *  web's /licenses.html title. */
    val licenses get() = text("licenses")

    // -- race ---------------------------------------------------------------

    /** The driver plate and name tag of a car whose player has no name. */
    val racer get() = text("racer")

    /** The 3-player panel's heading, and the place of a car that has none yet. */
    val players get() = text("players")
    const val noPlace = "–"

    /**
     * The centred card in a player's cell the instant they cross the line. It is
     * written ONCE and then left alone for the rest of the race.
     */
    val finished get() = text("finished")

    /** GO is the beat the race actually starts on, not a beat before it. */
    val go get() = text("go")

    /**
     * The reconnect card's subtitle, under the dropped player's name and over
     * their rejoin QR. It takes the same cell slot as the FINISHED card, and
     * wins it if a car is both.
     */
    val disconnected get() = text("disconnected")

    /** The line under the QR on a dropped player's card. */
    val scanToRejoin get() = text("scan_to_rejoin")

    // -- connection overlay (the display's own link) -------------------------

    val reconnecting get() = text("reconnecting")
    /** "Attempt N of M", N clamped to M as the web spells it. */
    fun attempt(n: Int, of: Int): String = text("attempt", "n" to minOf(n, of), "of" to of)
    val reconnectLabel get() = text("reconnect")

    // -- pause overlay ------------------------------------------------------

    val paused get() = text("paused")
    val continueLabel get() = text("continue")

    /** The line under the heading: where the race is. */
    fun pauseTrack(cupName: String?, trackName: String): String =
        listOfNotNull(cupName?.let(::name), trackName).joinToString(" · ")

    /** The way out of a race: of a single one, and of one in a series. */
    val newGameLabel get() = text("new_game")
    val endCupLabel get() = text("end_cup")

    val endCupTitle get() = text("end_cup_title")
    val endCupText get() = text("end_cup_text")
    val cancelLabel get() = text("cancel")

    // -- results ------------------------------------------------------------

    /** A car that did not finish inside the race's own time cap. */
    val dnf get() = text("dnf")

    /**
     * The trailing cell of a `joining` row: a seat that arrived mid-race and
     * races in the next one. It has no time and no points to show.
     */
    val nextRace get() = text("joining")

    /** What stands in a joiner's rank column. */
    const val joinerRank = "+"

    /** What stands before and after the winner's name, which is its own text so a
     *  long one can be cut without losing these. */
    val wins get() = text("wins").split("{name}").let { it.first() to it.last() }

    // THE PADLOCK IS DRAWN, NOT TYPED — see `Sticker.kt`'s `LockGlyph`. A 🔒 on
    // Android is a full-colour bitmap with a gold body, which is both an unvetted
    // colour and the one hue this palette forbids; `shared/trackPicker.js` states
    // the rule ("platform lock glyphs are coloured and clash with the sticker ink")
    // and draws its own. There is deliberately no string here to reach for.

    /** The intermission's caption, before the next track's name. */
    val nextUp get() = text("next_up").removeSuffix("{track}")

    // -- shared -------------------------------------------------------------

    /**
     * The small grey tag after every AI name on the results list and the podium
     * (`.res-cpu`), a label beside the name rather than part of it. Bots keep the
     * tag everywhere — beating them is the story of a short-handed cup.
     */
    val cpuTag get() = text("cpu")
}
