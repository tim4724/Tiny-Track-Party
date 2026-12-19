import Foundation

/// Every user-facing string in the app, in one place.
///
/// This file exists because of a rule the C side states and this shell obeys:
/// **the model never emits English** (`ttp_ui.h`). `ttp_ui_results_view_json`
/// answers `{titleKey: "cup_champs", cupName: "Sunset"}`, never
/// `"Sunset CHAMPS!"` — so the copy table is the SHELL's, and each of the three
/// shells owns its own. The web's live next to the elements they fill
/// (`main.js`'s `TITLE_COPY` / `SUB_COPY` / `NEWGAME_COPY` / `RACES_COPY`, plus
/// a scattering of inline literals); tvOS collects them here so a localisation
/// pass has one file to read.
///
/// Every string below is transcribed from the shipping web display. Where the
/// web composes with a template literal, the same composition happens here —
/// the two screens must tell the same story, and for the standings board they
/// literally do (the same board goes on the wire to the phones).
///
/// PROJECT RULE: no em dashes in user-facing copy. The one below, in
/// `startingIn`, is grandfathered shipped copy transcribed verbatim; it is not
/// a licence to add another.
enum Copy {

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

    /// `cupSlot.racesKey` → the races pill under the cup sticker.
    /// (`RACES_COPY`, `main.js`.)
    static func races(_ key: String, count: Int) -> String {
        switch key {
        case "one": return "1 race"
        case "endless": return "endless"
        case "count": return "\(count) races"
        default: return unknown(key)
        }
    }

    /// `resultsView.titleKey` → the results overlay's header.
    /// (`TITLE_COPY`, `raceOverlays.js`.) A race outside a cup (a board with no
    /// `sub`) is titled by its track: pass `singleTrack` there.
    static func title(_ key: String, cupName: String?, singleTrack: String? = nil) -> String {
        switch key {
        case "cup_champs": return "\(cupName ?? unknownValue) CHAMPS!"
        case "standings": return "Standings"
        case "results": return singleTrack ?? "Race times"
        default: return unknown(key)
        }
    }

    /// `resultsView.sub.key` → the intermission subtitle. Shown only during a
    /// cup intermission; the podium's CHAMPS header says it all on its own.
    /// (`SUB_COPY`, `main.js`.)
    ///
    /// The two keys differ only in whether the series knows its length: an
    /// endless cup has no "of N" to print, which is why the model spells them
    /// as two keys rather than making the shell test `of != nil`.
    static func sub(_ key: String, cupName: String, race: Int, of: Int?) -> String {
        switch key {
        case "cup_race": return "\(cupName) · Race \(race)"
        case "cup_race_of": return "\(cupName) · Race \(race) of \(of.map(String.init) ?? unknownValue)"
        default: return unknown(key)
        }
    }

    /// `show-countdown`'s `cupRace.key` → the cup line under the start lights.
    /// (`CUP_RACE_COPY`, `raceOverlays.js`.) An endless cup has no "of N".
    static func cupRace(_ key: String, race: Int, of: Int?) -> String {
        switch key {
        case "race_of": return "Race \(race) of \(of.map(String.init) ?? unknownValue)"
        case "final_race": return "Final race"
        case "race": return "Race \(race)"
        default: return unknown(key)
        }
    }

    /// `resultsView.newGameKey` → the results overlay's primary button.
    /// (`NEWGAME_COPY`, `main.js`.) Mid-cup it advances the series; at the end
    /// it ends the party.
    static func newGame(_ key: String) -> String {
        switch key {
        case "next_race": return "Next race"
        case "new_game": return "New Game"
        default: return unknown(key)
        }
    }

    // MARK: - Formatters

    /// English ordinal for a place. A direct port of `shared/format.js`'s
    /// `ordinal()`, 11/12/13 exception included — that exception is the whole
    /// reason the function exists, since a naive last-digit rule prints "11st".
    /// Used for both the live place readout and the FINISHED card.
    static func ordinal(_ n: Int) -> String {
        let t = n % 100, u = n % 10
        let suffix: String
        if t >= 11 && t <= 13 { suffix = "th" }
        else if u == 1 { suffix = "st" }
        else if u == 2 { suffix = "nd" }
        else if u == 3 { suffix = "rd" }
        else { suffix = "th" }
        return "\(n)\(suffix)"
    }

    /// The per-cell lap counter, under the place ordinal. (`Stage.js`.)
    static func lap(_ lap: Int, of total: Int) -> String { "Lap \(lap)/\(total)" }

    /// A finish time, one decimal. (`Stage.js`, `main.js`.)
    ///
    /// The web uses `Number.prototype.toFixed(1)`, which `printf` cannot
    /// reproduce exactly — that difference is real enough elsewhere in this tree
    /// that the schematic projection routes through double-conversion's `ToFixed`
    /// for it. It does not matter here: this is a screen string, not a frozen
    /// corpus, and the two spellings can only disagree on an exact half at the
    /// second decimal of a lap clock. `%.1f` is the right tool for a readout.
    static func seconds(_ t: Double) -> String { String(format: "%.1fs", t) }

    /// A cup row's running total. (`pointsLabel`, `shared/format.js`.)
    static func points(_ n: Int) -> String { "\(n) \(n == 1 ? "pt" : "pts")" }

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

    // MARK: - Wordmark

    static let wordmarkLine1 = "TINY TRACK"
    static let wordmarkLine2 = "PARTY!"

    // MARK: - Lobby

    /// Hangs under the join ticket for the whole lobby — joining stays possible
    /// until the race starts.
    static let scanPrompt = "Scan with your phone"
    /// The ticket's URL line until the room opens (`.ticket__wait`).
    static let loading = "Loading…"
    /// An unfilled seat. `ttp_ui_seat_grid_json` pads the grid with these; the
    /// padding is the model's job so three shells cannot pad differently.
    static let openSeat = "Open"
    /// The line under a taken seat's name: one of the three, and the host never
    /// readies.
    static let host = "Host"
    static let ready = "Ready"
    static let choosingCar = "Choosing car"
    /// The cup sticker when the host picked Random rather than a cup or a track.
    static let random = "Random"
    /// The cup sticker for the World Tour: one random track per cup, raced in
    /// the cups' difficulty order. (`NAME_COPY`, `main.js`.)
    static let worldTour = "World Tour"
    /// The same pick with no last race (`racesKey` "endless").
    static let endlessRun = "Endless Run"

    /// The shelf's heading, and the couch's star count after its drawn star. A
    /// locked cup's `done/need` is the same string beside a drawn padlock.
    static let cups = "Cups"
    static func starCount(_ earned: Int, of total: Int) -> String { "\(earned)/\(total)" }

    /// The corner tab on the cups shelf, carrying the couch's star total. A tab,
    /// not a sentence: the five rows under it say what they are.
    /// (`renderCupShelf`'s label, `lobbySeats.js`.)
    static func cupsShelf(earned: Int, of total: Int) -> String { "Cups ★ \(earned)/\(total)" }
    static func cupsShelfSpoken(earned: Int, of total: Int) -> String {
        "Cups, \(earned) of \(total) stars"
    }
    /// The shelf's star badge, spoken. Transcribed from `starRow`'s own
    /// aria-label (`shared/trackPicker.js`) rather than invented, so the
    /// television and the phones announce the same thing.
    static func stars(earned: Int, of total: Int) -> String { "\(earned) of \(total) stars" }
    /// A locked cup's unlock count, spoken. The bare "★ 4/6" on screen is legible
    /// beside four rows of stars; read aloud on its own it is not.
    static func cupsLocked(done: Int, need: Int) -> String {
        "locked, \(done) of \(need) stars"
    }

    // MARK: - Info board

    /// The lobby's ⓘ, which is icon-only on screen — this is what a screen
    /// reader announces and what the UI test finds it by.
    static let info = "Info"
    /// The two central legal pages, as their cards' labels. They are the web
    /// footer's own words (`site-foot`), and the URLs they point at are read out
    /// of that footer rather than typed here (`Legal`).
    static let privacy = "Privacy"
    static let imprint = "Imprint"
    /// The attribution board, and the button that opens it. Uppercased at render
    /// like every other sticker button; the word itself matches the web's
    /// /licenses.html title.
    static let licenses = "Licenses"

    // MARK: - Race

    /// The driver plate and name tag of a car whose player has no name.
    static let racer = "Racer"
    /// The 3-player panel's heading, and the place of a car that has none yet.
    static let players = "Players"
    static let noPlace = "–"
    /// The centred card in a player's cell the instant they cross the line. It
    /// is written ONCE and then left alone for the rest of the race.
    static let finished = "FINISHED"
    /// GO is the beat the race actually starts on, not a beat before it.
    static let go = "GO!"
    /// The GO beat's cell on the countdown strip, which is too small for the "!".
    static let goStep = "GO"
    /// The reconnect card's subtitle, under the dropped player's name and over
    /// their rejoin QR. It takes the same cell slot as the FINISHED card, and
    /// FINISHED wins if a car is somehow both.
    static let disconnected = "Disconnected"
    /// The line under the QR on a dropped player's card.
    static let scanToRejoin = "Scan to rejoin"

    // MARK: - Pause overlay

    static let paused = "Paused"
    static let continueLabel = "Continue"
    /// The line under the heading: where the race is.
    static func pauseTrack(cupName: String?, trackName: String) -> String {
        [cupName, trackName].compactMap { $0 }.joined(separator: " · ")
    }
    /// Lower-case "game" here and title-case in `newGame("new_game")`: that
    /// difference is in the shipping web copy (a pause-overlay button vs a
    /// results-board button) and is transcribed rather than harmonised, because
    /// harmonising it here would put this shell's screens out of step with the
    /// web's for no gain.
    static let newGameLabel = "New game"

    // MARK: - Connection overlay (the display's own link)

    static let reconnecting = "Reconnecting…"
    /// "Attempt N of M", N clamped to M as the web spells it.
    static func attempt(_ n: Int, of m: Int) -> String { "Attempt \(min(n, m)) of \(m)" }
    static let reconnectLabel = "Reconnect"

    // MARK: - Results

    /// A car that did not finish inside the race's own time cap.
    static let dnf = "DNF"
    /// The trailing cell of a `joining` row: a seat that arrived mid-race and
    /// races in the next one. It has no time and no points to show.
    static let nextRace = "Next race"
    /// What stands in a joiner's rank column.
    static let joinerRank = "+"
    /// Follows the winner's name, which is its own text so a long one can be cut
    /// without losing this.
    static let wins = " wins!"
    /// The intermission footer, assembled as `nextUp + trackName + startingIn +
    /// secs + ellipsis` — three literals around two values, exactly as the web
    /// builds it, so the sentence reads the same on both screens.
    static let nextUp = "Next up: "
    static let startingIn = " · starting in "
    static let ellipsis = "…"
    /// The tag after every AI name on the results list and the podium. Bots
    /// keep it everywhere — beating them is the story of a short-handed cup.
    static let cpu = "CPU"
}
