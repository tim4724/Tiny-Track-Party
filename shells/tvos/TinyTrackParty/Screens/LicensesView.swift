import SwiftUI
import UIKit

/// The attribution list, and the license texts it drills into.
///
/// **This board is an obligation, not a courtesy.** The race music is CC-BY (the
/// credit IS the licence condition), the two fonts are OFL and Filament,
/// openlibm, double-conversion, LiveKit's WebRTC and SwiftDraw all demand their
/// notice travel with the build. A shell that ships those and shows nobody is
/// in breach, which is why this exists on a TV at all.
///
/// **EVERY ROW OPENS.** A browser gets a link on each licence chip — the served
/// notice where one is shipped, else the canonical URL (`public/licenses.js`) —
/// and a television can follow neither, so every row opens a text here instead.
/// Rows under a notice-tier licence
/// open the notice this build ships; the rest open the licence's own text, one
/// shared copy per id (`shells/licenses/`). Which of the two a row has is the
/// generator's business, not this file's.
///
/// **NOTHING HERE IS TYPED.** `Legal.entries` is baked from
/// `public/shared/credits.js` plus the live music catalogue by
/// `shells/tvos/scripts/gen-legal.mjs` — the same two modules the web's
/// /licenses.html renders — with the delta between what a browser ships and what
/// an .ipa ships applied in one place. A song given to a track appears here
/// on the next stage with nothing edited.
///
/// The rows are grouped exactly as the web page groups them (`SECTION_ORDER`),
/// and the ORDER inside a section is the shared data's own. One column of white
/// strips, each section under its name: the results board's rows and sub line
/// (spec-results 4.1 and 5.1).
@MainActor
struct LicensesView: View {

    /// Every row is focusable, including the ones with no text to drill into.
    /// That is not decoration: a tvOS `ScrollView` scrolls by revealing the
    /// FOCUSED view, so an unfocusable row is a row the remote cannot reach,
    /// and the music (which needs no text) leads the list, so a display-only
    /// row would strand everything below it.
    @FocusState private var focusedRow: Legal.Entry.ID?

    /// `Legal.entries` cut into its runs of one section, each row keeping its
    /// index in the flat list, which is what the drill-in route carries.
    private struct Section: Identifiable {
        let name: String
        var rows: [(index: Int, entry: Legal.Entry)]
        var id: String { name }
    }

    private static let sections: [Section] = Legal.entries.enumerated().reduce(into: []) { out, item in
        if out.last?.name == item.element.section {
            out[out.count - 1].rows.append((item.offset, item.element))
        } else {
            out.append(Section(name: item.element.section, rows: [(item.offset, item.element)]))
        }
    }

    /// The title is the list's FIRST ITEM, not a fixed header, so it scrolls
    /// away with the page, and the rows run under the screen edges instead of
    /// being cut off one inset in. The first screen is the same picture either
    /// way. (Android's twin does the same; the licence TEXT page keeps its
    /// fixed title on both.)
    var body: some View {
        // The scroll view's FRAME stays on the safe area, which is what the
        // focus engine scrolls the focused row into, so a row is never
        // brought to rest under a bezel that crops. Its DRAWING is not
        // clipped there: the content runs on to the screen edges. Reaching
        // past the safe area with `ignoresSafeArea` instead moved the first
        // screen up by the inset, title and all.
        ScrollView(showsIndicators: false) {
            LazyVStack(alignment: .leading, spacing: 7.1) {
                LegalHeader(title: Copy.licenses)
                ForEach(Self.sections) { section in
                    PitText(section.name.uppercased(), size: 26.3, weight: 950, tracking: 2.37,
                            line: nil, color: Tokens.pit.ink2)
                        .padding(.top, 28)
                        .padding(.bottom, 6)
                    ForEach(section.rows, id: \.entry.id) { row in
                        link(row.entry, index: row.index)
                    }
                }
            }
        }
        .scrollClipDisabled()
        .accessibilityIdentifier("licenses-list")
        .background(Tokens.pit.paper)
        // Seat the remote on the first row, so the list is live on arrival and
        // the board does not need a press to wake up.
        .onAppear { focusedRow = Legal.entries.first?.id }
    }

    /// Every row is a link (the board's header: EVERY ROW OPENS).
    private func link(_ entry: Legal.Entry, index: Int) -> some View {
        NavigationLink(value: GameState.InfoRoute.license(index)) {
            LicenseRow(entry: entry, focused: focusedRow == entry.id)
        }
        .buttonStyle(BareRowStyle())
        .focusEffectDisabled()
        .focused($focusedRow, equals: entry.id)
    }
}

/// Hands the label through untouched.
///
/// **`.plain` IS NOT NOTHING on tvOS.** `PlainButtonStyle` draws its own focus
/// background — a hard-edged white slab sized to the layout frame — and
/// `.focusEffectDisabled()` does not suppress it, because it is the STYLE's
/// drawing rather than the system focus effect. It showed up as a white
/// rectangle sticking out from behind every focused row that drills in (the
/// Fonts section down), while the music rows above looked right because they are
/// plain focusable views and not buttons at all. A style that returns the label
/// is the only "no dressing" there is; the row draws its own focus state.
private struct BareRowStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View { configuration.label }
}

/// One credit on ONE line: what it is, then who made it, then what it is
/// licensed under against the right edge, in the cup shelf's two types
/// (spec-lobby 5.4) and the "CPU" tag's look (spec-results 7.3).
///
/// The focus ring is the inset one: a row is as wide as the list and the next one
/// is 7 away, so an outer ring would lie on its neighbours.
@MainActor
private struct LicenseRow: View {
    let entry: Legal.Entry
    let focused: Bool

    var body: some View {
        HStack(spacing: 14.8) {
            HStack(alignment: .firstTextBaseline, spacing: 14.8) {
                PitText(entry.title, size: 27.5, weight: 930, tracking: -0.69, line: nil,
                        color: focused ? Tokens.pit.turnInk : Tokens.pit.ink)
                // No author at all (a bundle of works, credits.js) draws nothing
                // in its place.
                if !entry.author.isEmpty {
                    PitText(entry.author, size: 21.4, weight: 830, tracking: -0.69, line: nil,
                            color: Tokens.pit.ink2)
                        .fixedSize()
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            PitText(entry.license, size: 19, weight: 950, line: nil, color: Tokens.pit.ink2)
                .fixedSize()
                .padding(.vertical, 1.5)
                .padding(.horizontal, 6.5)
                .background(RoundedRectangle(cornerRadius: 5.7, style: .circular)
                    .fill(Tokens.pit.role("cpu-face")))
            // The only mark on the row that says a press opens it.
            PitArt.glyph("next")?.frame(width: 26, height: 26)
                .foregroundStyle(focused ? Tokens.pit.turnInk : Tokens.pit.ink3)
        }
        .padding(.horizontal, 21.7)
        .frame(height: 66)
        .background(RoundedRectangle(cornerRadius: 13.8, style: .circular)
            .fill(focused ? Tokens.pit.sky : .white))
        .overlay { if focused { FocusRing(radius: 13.8, inset: true) } }
        .accessibilityElement(children: .combine)
    }
}

/// One license text, full screen and scrolling on its own.
///
/// A license is only a notice while it is INTACT, so the text is shown verbatim,
/// in a monospace face at the pitch it was hard-wrapped for. Nothing here
/// reflows, truncates or paraphrases it.
@MainActor
struct LicenseTextView: View {
    let index: Int

    var body: some View {
        let entry = Legal.entries[min(max(index, 0), Legal.entries.count - 1)]
        LegalBoard(title: entry.title) { height in
            if let text = Self.text(entry) {
                LicenseText(text: text, viewportHeight: height)
            } else {
                // The staged file is missing, which is a build fault (the
                // generator names only files it copied). Say so on the screen
                // rather than showing an empty board that reads as "no licence".
                PitText(entry.licenseURL, size: 27.5, weight: 830, line: nil, color: Tokens.pit.ink2)
            }
        }
    }

    /// The text as staged into the bundle by `gen-legal.mjs`, under the name the
    /// generated entry carries. Nil only when the staged file is missing, which
    /// is a build fault — the generator copies exactly the set the entries name.
    private static func text(_ entry: Legal.Entry) -> String? {
        let name = entry.text
        let stem = (name as NSString).deletingPathExtension
        let ext = (name as NSString).pathExtension
        guard let url = Bundle.main.url(forResource: stem, withExtension: ext,
                                        subdirectory: "assets/licenses"),
              let text = try? String(contentsOf: url, encoding: .utf8) else { return nil }
        return text
    }
}

/// The text, sliced into half-viewport blocks that are each an invisible focus
/// stop, so the FOCUS ENGINE does the scrolling: Down moves to the next block
/// and the ScrollView reveals it, which advances the page by half a screen.
///
/// That is not a workaround, it is how tvOS scrolls — a ScrollView moves to
/// reveal the focused view and there is no other lever, and neither a
/// `.focusable()` ScrollView nor a UIKit text view scrolls on the remote.
/// BLOCKS rather than paragraphs because paragraph heights are uneven, and a
/// list of them lurches a line at a time through the short ones. (This mechanism
/// comes from the same problem solved in HexStacker's TV shell.)
@MainActor
private struct LicenseText: View {
    let text: String
    let viewportHeight: CGFloat

    /// Monospace at 26pt: display faces are unreadable at license length, and
    /// these texts are hard-wrapped for a fixed pitch — a proportional face
    /// makes their ragged right edge look like damage.
    private static let size: CGFloat = 26
    private static let lineHeight = UIFont(name: "Menlo", size: size)?.lineHeight ?? size * 1.21

    private var blocks: [String] {
        let lines = text.components(separatedBy: "\n")
        let per = max(4, Int((viewportHeight * 0.5) / Self.lineHeight))
        return stride(from: 0, to: lines.count, by: per).map {
            lines[$0..<min($0 + per, lines.count)].joined(separator: "\n")
        }
    }

    var body: some View {
        ScrollView(showsIndicators: false) {
            // No spacing and no decoration between blocks: they are slices of
            // ONE text, so any gap would show up as a seam mid-paragraph.
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(blocks.enumerated()), id: \.offset) { _, chunk in
                    Text(chunk)
                        .font(.custom("Menlo", size: Self.size))
                        .foregroundStyle(Tokens.pit.ink)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .focusable()
                        .focusEffectDisabled()
                }
            }
        }
    }
}

/// The licence text page's chrome: paper, a fixed title, and the body sized by a
/// reader so the text can slice against a real height.
@MainActor
private struct LegalBoard<Content: View>: View {
    let title: String
    @ViewBuilder let content: (CGFloat) -> Content

    var body: some View {
        // The content sits on the system safe area (90 x 60 points) and no
        // further in: that IS the board's margin.
        VStack(alignment: .leading, spacing: 30) {
            // A work's name, not a word: the web's licenses page's title size, and
            // smaller still for the longest.
            LegalTitle(text: title, size: 54)
                .minimumScaleFactor(0.5)
            GeometryReader { geo in content(geo.size.height) }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(Tokens.pit.paper)
    }
}

/// The head of the info board and the list: the board title (spec-results 4) and
/// the wordmark across from it, as on the web's `/licenses.html`.
struct LegalHeader: View {
    let title: String

    var body: some View {
        HStack(spacing: 0) {
            LegalTitle(text: title, size: 84.3)
            Spacer()
            // The tilt and the margins are in the file (`PitArt.wordmark`).
            PitArt.wordmark?
                .scaledToFit()
                .frame(width: 270.3, height: 123.9)
                .accessibilityHidden(true)
        }
    }
}

private struct LegalTitle: View {
    let text: String
    let size: CGFloat

    var body: some View {
        PitText(text.uppercased(), size: size, weight: 1000, tracking: size * -0.055)
            .skewX(-8)
            .accessibilityLabel(text)
    }
}
