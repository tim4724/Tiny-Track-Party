package games.paperballoon.tinytrack

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.unit.dp

/**
 * The info board: privacy, imprint and the way into the license list.
 *
 * **THE TV IS NOT WHERE ANY OF THIS IS READ.** Privacy and imprint are
 * paperballoon.games pages shared by every game on the launcher (they are not this
 * game's, and duplicating either here would be a second copy of a legal text
 * that has to stay correct), and an Android TV box has no browser to open them
 * in. So the board does what the lobby ticket already does with the join link: it
 * puts the URL up as a QR for the phone the player is holding, and prints
 * it underneath for anyone typing it.
 *
 * Reached only from the lobby's ⓘ, and only by the remote — no phone can push
 * this board, and nothing in the game pushes it either. BACK pops it
 * ([MainActivity]'s callback), which is this platform's idiom, so there is no
 * on-screen back hint.
 *
 * The licenses list beneath it is the one part that IS meant to be read on the
 * screen, because it is the credit the licenses actually oblige us to show — see
 * [LicensesScreen].
 */
@Composable
fun InfoScreen(state: GameState) {
    // Opaque, as every full-screen board is: the attract race under it is not seen.
    Box(Modifier.fillMaxSize().background(Tokens.pit.paper)) {
        Box(Modifier.padding(horizontal = Tokens.legalInsetX, vertical = Tokens.legalInsetY)) {
            LegalHeader(Copy.info)
        }
        LegalCode(Copy.privacy, Legal.privacyUrl, 678f)
        LegalCode(Copy.imprint, Legal.imprintUrl, 1242f)

        // THE ONE FOCUSABLE THING ON THIS BOARD, so it takes focus on arrival and the
        // viewer's natural first press, OK and not a direction, goes somewhere.
        val focus = remember { FocusRequester() }
        LaunchedEffect(Unit) { focus.requestFocus() }
        PitButton(
            Copy.licenses,
            Modifier.at(960f, 798.9f, 0.5f).size(300.dp, 97.dp).focusRequester(focus),
            choice = true,
        ) { state.infoPath = state.infoPath + GameState.InfoRoute.Licenses }

        // What a player reads back when something is wrong: the version, with the
        // build's short sha (app/build.gradle.kts), and the backend this box came up on.
        // The web's welcome badge (spec-lobby 2) at a size a sofa can read.
        Box(
            Modifier.align(Alignment.BottomEnd)
                .padding(end = Tokens.legalInsetX, bottom = Tokens.legalInsetY)
                .background(Color.White, CircleShape)
                .border(pitEdge, Tokens.pit.hairline, CircleShape)
                .padding(horizontal = 15.dp, vertical = 6.dp)
        ) {
            PitText(listOf(BuildConfig.VERSION_NAME, state.backend).filter { it.isNotEmpty() }.joinToString(" · "),
                20f, 700, color = Tokens.pit.ink3, tracking = 0.4f, line = NUNITO_LINE)
        }
    }
}

/**
 * One legal page, centred on [middle]: the QR that opens it on a phone in the lobby
 * ticket's bracket frame, and its name and URL under it in the scan line's and the
 * join URL's type (spec-lobby 5.3).
 *
 * Display-only, deliberately NOT focusable. There is nothing for the remote to do
 * to a QR code, and a focusable one would put two more stops between the board
 * arriving and the licenses button the remote actually wants.
 */
@Composable
private fun LegalCode(title: String, url: String, middle: Float) {
    val red = Tokens.pit.red
    Canvas(Modifier.at(middle, 307.5f, 0.5f).size(341.4.dp)) {
        drawRect(Color.White)
        val arm = 33.6.dp.toPx()
        val w = 5.4.dp.toPx()
        for (x in listOf(0f, 1f)) for (y in listOf(0f, 1f)) {
            fun bar(bw: Float, bh: Float) = drawRect(red,
                Offset(x * (size.width - bw), y * (size.height - bh)), Size(bw, bh))
            bar(arm, w)
            bar(w, arm)
        }
    }
    // Remembered on the URL: this is an 1100 px bitmap and the board recomposes
    // with the focus.
    remember(url) { QRCode.bitmap(url)?.asImageBitmap() }?.let {
        Image(
            bitmap = it,
            contentDescription = null,
            modifier = Modifier.at(middle, 321.7f, 0.5f).size(313.dp),
            // Filtered for the reason the lobby ticket's is: this is a heavy
            // downscale, and point-sampling one thins and merges modules in a way
            // no decoder can recover.
            filterQuality = FilterQuality.High,
            contentScale = ContentScale.Fit,
        )
    }
    PitText(title, 30.7f, 960, Modifier.at(middle, 666.1f, 0.5f), tracking = -1.23f, line = 1.15f)
    // The scheme is noise to someone typing a URL off a television, and the QR
    // carries it regardless, the same trim the lobby ticket makes on the join link.
    PitText(url.removePrefix("https://"), 23.8f, 820, Modifier.at(middle, 708.7f, 0.5f),
        color = Tokens.pit.ink2, tracking = -0.83f, line = 1.1f)
}
