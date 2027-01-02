import Foundation

/// Every user-facing string in the app, in one place.
///
/// **The model never emits words** (`ttp_ui.h`): `ttp_ui_results_view_json`
/// answers `{titleKey: "cup_champs", cupName: "Beach Cup"}`. This enum turns its
/// keys into them, out of the tables the web and the phones read
/// (`public/shared/locales/`), staged as `strings.json` by
/// `scripts/shell-strings.mjs`. So no sentence is typed here, and a new one is
/// added there first. Android's `Copy.kt` is the same table.
enum Copy {

    // MARK: - The table

    private struct Table {
        var lang = "en"
        var strings: [String: Any] = [:]
        var english: [String: Any] = [:]
        var plural: [String] = []
        var ordinal: [String] = []
    }

    /// The language on screen: the first of the TV's own that there is a table
    /// for. The system restarts the app when that changes.
    private static let table: Table = {
        guard let url = Bundle.main.url(forResource: "strings", withExtension: "json", subdirectory: "assets"),
              let data = try? Data(contentsOf: url),
              let all = (try? JSONSerialization.jsonObject(with: data)) as? [String: [String: Any]]
        else {
            assertionFailure("strings.json is not in the bundle: run shells/tvos/scripts/stage-assets.sh")
            return Table()
        }
        let lang = Locale.preferredLanguages.map { String($0.prefix { $0 != "-" }) }
            .first { all[$0] != nil } ?? "en"
        return Table(lang: lang,
                     strings: all[lang]?["strings"] as? [String: Any] ?? [:],
                     english: all["en"]?["strings"] as? [String: Any] ?? [:],
                     plural: all[lang]?["plural"] as? [String] ?? [],
                     ordinal: all[lang]?["ordinal"] as? [String] ?? [])
    }()

    private static let locale = Locale(identifier: table.lang)

    /// `key`'s words with each {name} filled in; {n} also picks the plural form.
    private static func text(_ key: String, _ values: [String: Any] = [:],
                             forms: [String] = table.plural) -> String {
        guard let entry = table.strings[key] ?? table.english[key] else { return key }
        var out = entry as? String ?? ""
        if let plurals = entry as? [String: String] {
            let n = values["n"] as? Int ?? 0
            let form = forms.isEmpty ? "other" : forms[n < 200 ? n : 100 + n % 100]
            out = plurals[form] ?? plurals["other"] ?? ""
        }
        for (name, value) in values { out = out.replacingOccurrences(of: "{\(name)}", with: "\(value)") }
        return out
    }

    /// A name from the catalogue (a cup, a licence section), which arrives in
    /// English and is its own key. One with no entry, such as a track, stays as
    /// it came.
    static func name(_ english: String) -> String { text(english) }

    /// Upper case by the language's own rule: Turkish has two letters I.
    static func upper(_ text: String) -> String { text.uppercased(with: locale) }

    // MARK: - Unknown keys

    /// What an unrecognised model key renders as.
    ///
    /// Deliberately NOT an English fallback and deliberately not empty. A key
    /// this shell has no case for means the C++ grew an answer the Swift screens
    /// do not know about — a real bug, and one whose only symptom is a screen.
    /// `"[cup_champs?]"` is visible in a screenshot; `""` and `"Results"` are
    /// not, and both would let the gap ship. The web can be sloppier here
    /// (`ITEM_LABELS[item] || ''` feeds a tooltip beside a visible icon); on a
    /// TV the label is often the only thing there is.
    private static func unknown(_ key: String) -> String { "[\(key)?]" }

    /// Stands in for a piece of DATA the model should have supplied alongside a
    /// key it did supply — a different bug from an unknown key, so a different
    /// mark. `"?"` is the web's own fallback for a cup with no name.
    static let unknownValue = "?"

    // MARK: - Keyed tables

    /// Spoken count for the lobby's row of question marks.
    static func races(_ key: String, count: Int) -> String {
        switch key {
        case "one": return text("races", ["n": 1])
        case "endless": return endlessRun
        case "count": return text("races", ["n": count])
        default: return unknown(key)
        }
    }

    /// `resultsView.titleKey` → the results overlay's header.
    /// (`TITLE_COPY`, `raceOverlays.js`.) A race outside a cup (a board with no
    /// `sub`) is titled by its track: pass `singleTrack` there.
    static func title(_ key: String, cupName: String?, singleTrack: String? = nil) -> String {
        switch key {
        case "cup_champs": return text("cup_champion", ["cup": name(cupName ?? unknownValue)])
        case "standings": return text("standings")
        case "results": return singleTrack?.uppercased() ?? text("race_times")  // a track is English, not Turkish
        default: return unknown(key)
        }
    }

    /// `resultsView.sub.key` → the intermission subtitle. Shown only during a
    /// cup intermission; the podium's champion header says it all on its own.
    /// (`SUB_COPY`, `main.js`.)
    ///
    /// The two keys differ only in whether the series knows its length: an
    /// endless cup has no "of N" to print, which is why the model spells them
    /// as two keys rather than making the shell test `of != nil`.
    static func sub(_ key: String, cupName: String, race: Int, of: Int?) -> String {
        switch key {
        case "cup_race": return "\(name(cupName)) · \(text("race_n", ["n": race]))"
        case "cup_race_of": return "\(name(cupName)) · \(text("race_n_of", ["n": race, "of": of.map(String.init) ?? unknownValue]))"
        default: return unknown(key)
        }
    }

    /// `show-countdown`'s `cupRace.key` → the cup line under the start lights.
    /// (`CUP_RACE_COPY`, `raceOverlays.js`.) An endless cup has no "of N".
    static func cupRace(_ key: String, race: Int, of: Int?) -> String {
        switch key {
        case "race_of": return text("race_n_of", ["n": race, "of": of.map(String.init) ?? unknownValue])
        case "final_race": return text("final_race")
        case "race": return text("race_n", ["n": race])
        default: return unknown(key)
        }
    }

    /// `resultsView.newGameKey` → the results overlay's primary button.
    /// (`NEWGAME_COPY`, `main.js`.) Mid-cup it advances the series; at the end
    /// it ends the party.
    static func newGame(_ key: String) -> String {
        switch key {
        case "next_race": return text("next_race")
        case "new_game": return newGameLabel
        default: return unknown(key)
        }
    }

    // MARK: - Formatters

    /// A place, as the language writes it: "1st", "1.", "1er".
    static func ordinal(_ n: Int) -> String { text("ordinal", ["n": n], forms: table.ordinal) }

    /// The per-cell lap counter, under the place ordinal. (`Stage.js`.)
    static func lap(_ lap: Int, of total: Int) -> String { text("lap", ["n": lap, "of": total]) }

    /// A finish time, one decimal, behind the language's own point or comma.
    static func seconds(_ t: Double) -> String {
        text("seconds", ["t": String(format: "%.1f", locale: locale, t)])
    }

    /// A cup row's running total.
    static func points(_ n: Int) -> String { text("points", ["n": n]) }

    /// What this race added to it. Zero is still printed ("+0") and styled
    /// quiet, so the column never goes ragged.
    static func gained(_ n: Int) -> String { "+\(n)" }

    /// The same figure beside the lap time on a cup's last race board, where no
    /// total follows it to say what it counts.
    static func gainedPoints(_ n: Int) -> String { "+\(points(n))" }

    /// The countdown banner. `n > 0` is the digit, `0` is GO, anything below is
    /// the banner going away. (`main.js`, driven by
    /// `ttp_race_countdown_tick_json`.)
    static func countdown(_ n: Int) -> String? {
        if n > 0 { return String(n) }
        if n == 0 { return go }
        return nil
    }

    // MARK: - Lobby

    /// Hangs under the join ticket for the whole lobby — joining stays possible
    /// until the race starts.
    static let scanPrompt = text("scan_prompt")
    /// The ticket's URL line until the room opens (`.ticket__wait`).
    static let loading = text("loading")
    /// An unfilled seat. `ttp_ui_seat_grid_json` pads the grid with these; the
    /// padding is the model's job so three shells cannot pad differently.
    static let openSeat = text("open_seat")
    /// The line under a taken seat's name: one of the three, and the host never
    /// readies.
    static let host = text("host")
    static let ready = text("ready")
    static let choosingCar = text("choosing_car")
    /// The cup sticker when the host picked Random rather than a cup or a track.
    static let random = text("Random")
    /// The cup sticker for the World Tour: one random track per cup, raced in
    /// the cups' difficulty order. (`NAME_COPY`, `main.js`.)
    static let worldTour = text("World Tour")
    /// The same pick with no last race (`racesKey` "endless").
    static let endlessRun = text("Endless Run")

    /// Every row on the shelf is a cup, so " Cup" says nothing there.
    static func shortCup(_ cup: String) -> String {
        name(cup.hasSuffix(" Cup") ? String(cup.dropLast(4)) : cup)
    }

    /// The shelf's heading, and the couch's star count after its drawn star. A
    /// locked cup's `done/need` is the same string beside a drawn padlock.
    static let cups = text("cups")
    static func starCount(_ earned: Int, of total: Int) -> String { "\(earned)/\(total)" }

    /// The shelf's star badge, spoken. Transcribed from `starRow`'s own
    /// aria-label (`shared/trackPicker.js`) rather than invented, so the
    /// television and the phones announce the same thing.
    static func stars(earned: Int, of total: Int) -> String { text("stars_of", ["n": earned, "of": total]) }
    /// A locked cup's unlock count, spoken. The bare "★ 4/6" on screen is legible
    /// beside four rows of stars; read aloud on its own it is not.
    static func cupsLocked(done: Int, need: Int) -> String {
        text("stars_locked", ["n": done, "of": need])
    }

    // MARK: - Info board

    /// The legal pages are at /en/ and, in German, at the root.
    static func legalPage(_ url: String) -> String {
        table.lang == "de" ? url.replacingOccurrences(of: "/en/", with: "/") : url
    }

    /// The lobby's ⓘ, which is icon-only on screen — this is what a screen
    /// reader announces and what the UI test finds it by.
    static let info = text("info")
    /// The two central legal pages, as their cards' labels. They are the web
    /// footer's own words (`site-foot`), and the URLs they point at are read out
    /// of that footer rather than typed here (`Legal`).
    static let privacy = text("privacy")
    static let imprint = text("imprint")
    /// The attribution board, and the button that opens it. Uppercased at render
    /// like every other sticker button; the word itself matches the web's
    /// /licenses.html title.
    static let licenses = text("licenses")

    // MARK: - Race

    /// The driver plate and name tag of a car whose player has no name.
    static let racer = text("racer")
    /// The 3-player panel's heading, and the place of a car that has none yet.
    static let players = text("players")
    static let noPlace = "–"
    /// The centred card in a player's cell the instant they cross the line. It
    /// is written ONCE and then left alone for the rest of the race.
    static let finished = text("finished")
    /// GO is the beat the race actually starts on, not a beat before it.
    static let go = text("go")
    /// The reconnect card's subtitle, under the dropped player's name and over
    /// their rejoin QR. It takes the same cell slot as the FINISHED card, and
    /// wins it if a car is both.
    static let disconnected = text("disconnected")
    /// The line under the QR on a dropped player's card.
    static let scanToRejoin = text("scan_to_rejoin")

    // MARK: - Pause overlay

    static let paused = text("paused")
    static let continueLabel = text("continue")
    /// The line under the heading: where the race is.
    static func pauseTrack(cupName: String?, trackName: String) -> String {
        [cupName.map(name), trackName].compactMap { $0 }.joined(separator: " · ")
    }
    /// The way out of a single race, and of a series (`showPauseTrack`).
    static let newGameLabel = text("new_game")
    static let endCup = text("end_cup")

    /// The question before a series is thrown away (`#leavecup-overlay`).
    static let endCupTitle = text("end_cup_title")
    static let endCupText = text("end_cup_text")
    static let cancel = text("cancel")

    // MARK: - Connection overlay (the display's own link)

    static let reconnecting = text("reconnecting")
    /// "Attempt N of M", N clamped to M as the web spells it.
    static func attempt(_ n: Int, of m: Int) -> String { text("attempt", ["n": min(n, m), "of": m]) }
    static let reconnectLabel = text("reconnect")

    // MARK: - Results

    /// A car that did not finish inside the race's own time cap.
    static let dnf = text("dnf")
    /// The trailing cell of a `joining` row: a seat that arrived mid-race and
    /// races in the next one. It has no time and no points to show.
    static let nextRace = text("joining")
    /// What stands in a joiner's rank column.
    static let joinerRank = "+"
    /// What stands before and after the winner's name, which is its own text so a
    /// long one can be cut without losing these.
    static let wins: (before: String, after: String) = {
        let parts = text("wins").components(separatedBy: "{name}")
        return (parts[0], parts.last ?? "")
    }()
    /// The intermission's caption, before the next track's name.
    static let nextUp = text("next_up").replacingOccurrences(of: "{track}", with: "")
    /// The tag after every AI name on the results list and the podium. Bots
    /// keep it everywhere — beating them is the story of a short-handed cup.
    static let cpu = text("cpu")
}
