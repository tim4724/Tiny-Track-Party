package games.paperballoon.tinytrack

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.animateScrollBy
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.PlatformTextStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch

/**
 * The attribution list, and the license texts it drills into.
 *
 * **This board is an obligation, not a courtesy** — see [Legal] for who demands
 * what, and for why not one row of it is typed.
 *
 * **EVERY ROW OPENS.** A browser gets a link on each licence chip — the served
 * notice where one is shipped, else the canonical URL (`public/licenses.js`) —
 * and a television can follow neither, so every row opens a text here instead.
 * Which of the two texts a row has behind it is the generator's business, not
 * this file's.
 *
 * The rows are grouped exactly as the web page groups them (`SECTION_ORDER`),
 * and the ORDER inside a section is the shared data's own. One column of white
 * strips, each section under its name: the results board's rows and sub line
 * (spec-results 4.1 and 5.1).
 */
@Composable
fun LicensesScreen(state: GameState) {
    // TAKE FOCUS on arrival, so the list is live without a press. Requested on
    // a ROW rather than on the LazyColumn: the column itself is not a focus
    // target, and a d-pad press into an unfocused list is a press that does
    // nothing.
    //
    // ON THE TOP VISIBLE ROW, which is row 0 on the way in and wherever the
    // viewer left off on the way back out of a license text (the scroll
    // position outlives this composable, see `GameState.licensesList`).
    // Asking for a row that is not on screen would ask a FocusRequester no
    // node is attached to yet, which throws; the top visible one is composed
    // by the first layout pass by definition. Item 0 is the title, so row k is
    // item k + 1.
    val seat = remember { (state.licensesList.firstVisibleItemIndex - 1).coerceAtLeast(0) }
    val first = remember { FocusRequester() }
    LaunchedEffect(Unit) {
        if (Legal.entries.isNotEmpty()) runCatching { first.requestFocus() }
    }
    // THE TITLE IS THE FIRST ITEM, so it scrolls away with the page and the rows
    // run on to both edges of the screen rather than being cut off in a hard line
    // one inset in. The inset is the list's content padding, so the first and last
    // lines can still be brought clear of it.
    LazyColumn(
        Modifier.fillMaxSize().background(Tokens.pit.paper),
        state = state.licensesList,
        contentPadding = PaddingValues(horizontal = LEGAL_INSET_X, vertical = Tokens.legalInsetY),
        verticalArrangement = Arrangement.spacedBy(ROW_GAP),
    ) {
        item(key = "title") { LegalHeader(Copy.licenses) }
        itemsIndexed(Legal.entries, key = { _, e -> e.section + "/" + e.title }) { i, entry ->
            Column {
                if (i == 0 || Legal.entries[i - 1].section != entry.section) {
                    PitText(entry.section.uppercase(), 26.3f, 950,
                        Modifier.padding(top = 28.dp, bottom = 6.dp + ROW_GAP),
                        color = Tokens.pit.ink2, tracking = 2.37f, line = NUNITO_LINE)
                }
                LicenseRow(entry, if (i == seat) Modifier.focusRequester(first) else Modifier) {
                    state.infoPath = state.infoPath + GameState.InfoRoute.License(i)
                }
            }
        }
    }
}

/** The sides of tvOS's system safe area, which its twins of these boards stand on. */
internal val LEGAL_INSET_X = 80.dp

private val ROW_GAP = 7.1.dp

/**
 * One credit on ONE line: what it is, then who made it, then what it is licensed
 * under against the right edge, in the cup shelf's two types (spec-lobby 5.4) and
 * the "CPU" tag's look (spec-results 7.3).
 *
 * The focus ring is the inset one: a row is as wide as the list and the next one is
 * [ROW_GAP] away, so an outer ring would lie on its neighbours.
 */
@Composable
private fun LicenseRow(entry: Legal.Entry, modifier: Modifier, onOpen: () -> Unit) {
    var focused by remember { mutableStateOf(false) }
    val pit = Tokens.pit
    val shape = RoundedCornerShape(ROW_RADIUS)
    Row(
        modifier
            .fillMaxWidth()
            .height(66.dp)
            .pitFocusRing(focused, ROW_RADIUS, inset = true)
            .background(if (focused) pit.sky else Color.White, shape)
            .onFocusChanged { focused = it.isFocused }
            // `clickable` IS focusable, so the row must not ALSO be
            // `focusable()`: that is two focus targets in one row, and the
            // d-pad stops on each of them.
            .clickable(
                interactionSource = remember { MutableInteractionSource() },
                indication = null,
                onClick = onOpen,
            )
            .padding(horizontal = 21.7.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(14.8.dp),
    ) {
        Row(Modifier.weight(1f), horizontalArrangement = Arrangement.spacedBy(14.8.dp)) {
            PitText(entry.title, 27.5f, 930, Modifier.alignByBaseline().weight(1f, fill = false),
                color = if (focused) pit.turnInk else pit.ink, tracking = -0.69f, line = NUNITO_LINE)
            // None for a bundle of works (credits.js).
            if (entry.author.isNotEmpty()) {
                PitText(entry.author, 21.4f, 830, Modifier.alignByBaseline(),
                    color = pit.ink2, tracking = -0.69f, line = NUNITO_LINE)
            }
        }
        PitText(entry.license, 19f, 950,
            Modifier.background(pit.surface2, RoundedCornerShape(5.7.dp))
                .padding(horizontal = 6.5.dp, vertical = 1.5.dp),
            color = pit.ink2, line = NUNITO_LINE)
        // The only mark on the row that says a press opens it.
        PitPicture(PitArt.glyph("next"), Modifier.size(26.dp), if (focused) pit.turnInk else pit.ink3)
    }
}

/** A results row's corner. */
private val ROW_RADIUS = 13.8.dp

/**
 * One license text, full screen and scrolling on its own.
 *
 * A license is only a notice while it is INTACT, so the text is shown verbatim,
 * in a monospace face at the pitch it was hard-wrapped for. Nothing here
 * reflows, truncates or paraphrases it.
 */
@Composable
fun LicenseTextScreen(index: Int) {
    val entry = Legal.entries.getOrNull(index) ?: return
    // The title stays put here: the text scrolls by itself under it, and a
    // reader paging through a licence keeps the name of what they are reading.
    Column(
        Modifier.fillMaxSize().background(Tokens.pit.paper)
            .padding(start = LEGAL_INSET_X, top = Tokens.legalInsetY, end = LEGAL_INSET_X),
        verticalArrangement = Arrangement.spacedBy(30.dp),
    ) {
        // A work's name, not a word: the web's licenses page's title size, and
        // smaller still for one too long for the board.
        val room = AUTHORED_WIDTH - 2 * LEGAL_INSET_X.value
        LegalTitle(entry.title, 54f * minOf(1f, room / titleWidth(entry.title, 54f)))
        val text = remember(index) { Legal.text(entry) }
        if (text == null) {
            // The staged file is missing, which is a build fault (the generator
            // names only files it copied). Say so on the screen rather than
            // showing an empty board that reads as "no licence".
            PitText(entry.licenseUrl, 27.5f, 830, color = Tokens.pit.ink2)
        } else {
            LicenseText(text)
        }
    }
}

/**
 * The text, scrolled by the d-pad a half-page at a time.
 *
 * **THE KEYS ARE HANDLED HERE BECAUSE NOTHING ELSE WILL.** `verticalScroll` is
 * driven by drags and by the focus system bringing a child into view, and this
 * page has neither — it is one unbroken block of text with no focusable inside
 * it, on a device with no pointer. So the VIEWPORT takes focus and turns Up/Down
 * into a scroll. (tvOS cannot do this at all: a tvOS ScrollView moves only to
 * reveal a focused view, which is why the Swift twin slices the text into
 * invisible focus stops. This platform has the simpler answer, so it takes it.)
 *
 * **THE FOCUS AND THE SCROLL MUST BE TWO NODES, and putting them on one is an
 * ANR.** `Modifier.focusable` asks its nearest scrollable ancestor to bring its
 * own bounds into view when it takes focus — so a chain of
 * `verticalScroll(...).focusable()` asks a scroll container to reveal ITSELF,
 * content taller than the viewport and all, and the resulting scroll/relayout
 * never settles. It does not crash and it logs nothing about scrolling: the
 * process is killed with `ANR ... Force finishing activity` a beat after Select,
 * having drawn nothing. The focusable is the outer Box (the viewport, whose own
 * parent does not scroll) and `verticalScroll` is the Column inside it.
 *
 * A HALF PAGE per press, so the reader keeps a few lines of context across the
 * jump, and animated so it reads as movement rather than as a new screen.
 */
@Composable
private fun LicenseText(text: String) {
    val scroll = rememberScrollState()
    val scope = rememberCoroutineScope()
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { focus.requestFocus() }

    BoxWithConstraints(Modifier.fillMaxSize()) {
        val page = with(LocalDensity.current) {
            maxHeight.toPx() * 0.5f
        }
        Box(
            Modifier
                .fillMaxSize()
                .focusRequester(focus)
                .focusable()
                .onPreviewKeyEvent { e ->
                    // KeyDown only: a press delivers both an up and a down, and
                    // scrolling on each moves twice per press.
                    if (e.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
                    val by = when (e.key) {
                        Key.DirectionDown -> page
                        Key.DirectionUp -> -page
                        else -> return@onPreviewKeyEvent false
                    }
                    scope.launch { scroll.animateScrollBy(by) }
                    true
                }
        ) { Column(Modifier.fillMaxSize().verticalScroll(scroll).padding(bottom = Tokens.legalInsetY)) {
            // MONOSPACE AT 26, not Nunito: display faces are unreadable
            // at license length, and these texts are hard-wrapped for a fixed
            // pitch — a proportional face makes their ragged right edge look like
            // damage. This is the one string in the app that is not [PitText].
            BasicText(
                text = text,
                style = TextStyle(
                    color = Tokens.pit.ink,
                    fontSize = 26.sp,
                    fontFamily = FontFamily.Monospace,
                    platformStyle = PlatformTextStyle(includeFontPadding = false),
                ),
            )
        } }
    }
}

/**
 * The head of the info board and the list: the board title (spec-results 4) and the
 * wordmark across from it, as on the web's `/licenses.html`.
 */
@Composable
fun LegalHeader(title: String) {
    Row(
        Modifier.fillMaxWidth().height(123.9.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        LegalTitle(title, 84.3f)
        // Its box is the mark before the tilt; the file's margins end at the inset.
        PitWordmark(261.1.dp, Modifier.padding(end = 4.6.dp))
    }
}

@Composable
private fun LegalTitle(title: String, size: Float) =
    PitText(title.uppercase(), size, 1000, tracking = TITLE_TRACKING * size, skew = 8f)

private fun titleWidth(title: String, size: Float) =
    pitWidth(title.uppercase(), size, 1000, TITLE_TRACKING * size)

private const val TITLE_TRACKING = -0.055f
