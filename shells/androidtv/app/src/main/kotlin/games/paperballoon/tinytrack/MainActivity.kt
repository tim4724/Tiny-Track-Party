package games.paperballoon.tinytrack

import android.content.Context
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Bundle
import android.util.Log
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.ImageView
import androidx.activity.ComponentActivity
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.activity.OnBackPressedCallback
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.ComposeView

/**
 * The app. One Activity, one surface, one engine.
 *
 * `singleTask` and a wide `configChanges` set in the manifest are both deliberate:
 * an Android TV box changes HDMI mode, UI mode and density under a running app,
 * and letting the framework recreate the Activity for any of those would tear down
 * the Filament engine and rebuild every scene mid-race. What genuinely changes is
 * the surface, and [DisplayHost] already handles that through `surfaceChanged`.
 *
 * ComponentActivity, not Activity. Two things need it and neither is optional: a
 * ComposeView resolves its recomposer through ViewTreeLifecycleOwner, which a
 * plain Activity does not install (the failure is an IllegalStateException at the
 * first setContent), and back navigation goes through OnBackPressedDispatcher,
 * which is where `ttp_ui_back_effect`'s answer gets performed.
 */
class MainActivity : ComponentActivity() {

    private companion object {
        const val TAG = "TinyTrackParty"
    }

    private lateinit var game: GameCoordinator

    /**
     * Keeps the box's Wi-Fi radio out of power save while a party exists. Asleep,
     * it collects packets at the access point's beacons, and a phone goes quiet
     * whenever its player holds a line, so the first packet of the next turn is
     * the one that waits: up to 200 ms on the Google TV Streamer. Null on a box
     * without Wi-Fi, which has no such service.
     */
    private val wifiLock by lazy {
        @Suppress("DEPRECATION")   // HIGH_PERF is the only one before API 29
        val mode = if (Build.VERSION.SDK_INT >= 29) WifiManager.WIFI_MODE_FULL_LOW_LATENCY
            else WifiManager.WIFI_MODE_FULL_HIGH_PERF
        (applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager)
            ?.createWifiLock(mode, "ttp:party")?.apply { setReferenceCounted(false) }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        // BEFORE super.onCreate, which is the library's one hard requirement: it
        // swaps the launch theme (Theme.TinyTrackParty.Splash) for
        // `postSplashScreenTheme`, and after super the window has already been
        // created with the wrong one. THAT HANDOVER IS ALL THIS CALL IS FOR here.
        //
        // NO setKeepOnScreenCondition, and that is a measured platform fact
        // rather than a preference: GOOGLE TV CREATES NO STARTING WINDOW. API
        // 31+ gives a phone a system splash for every cold start whether the app
        // asks or not, and holding it until the game was ready is what this shell
        // used to do — but on the Streamer `dumpsys window` lists no splash
        // window for this app, and none for Settings either. So the hold held
        // nothing. (Fire OS does draw one, from the launch theme: themes.xml.)
        // What it DID do was block this Activity's first draw, which is how a
        // viewer got the launcher until the app's first frame and then a black
        // SurfaceView hole (the surface punches through windowBackground) until
        // the lobby painted. The cover is a board this app draws — RootScreen's,
        // from `ttp_ui_cover`, the same answer the other two shells perform.
        installSplashScreen()
        super.onCreate(savedInstanceState)

        // BEFORE anything reads it, and it only ever STORES the request: the screens
        // a scenario stands up need the catalogue, the materials and a surface, none
        // of which exist until the SurfaceView's first `surfaceChanged`. The applying
        // half hangs off the end of `GameCoordinator.boot()`.
        //
        // An intent extra rather than tvOS's launch argument because that is this
        // platform's spelling of the same thing, and it needs no test runner:
        //   adb shell am start -n <activity> --es ttpScenario racing
        Scenarios.read(intent)

        // Registers every native through JNI_OnLoad. A signature that does not
        // match the generated Kotlin fails HERE, named, rather than as an
        // UnsatisfiedLinkError at whatever moment of a party first reaches it.
        Ttp.load()
        Log.i(TAG, "engine ${TtpJson.strOrEmpty(Ttp.ttp_version())}")
        // THE HARNESS LATCH OUTLIVES THE ACTIVITY. `Scenarios.standUp` sets it in
        // the engine, a process global, and Back finishes the Activity without
        // killing the process — so opening the app after a shots or bench run
        // raced every phone's car on autopilot. Every launch starts it OFF.
        Ttp.ttp_race_autopilot_players(0)

        // BEFORE the first composition, and that ordering is the whole reason this
        // is here rather than in boot(): a board that asks for `--ink-2` while the
        // table is still empty trips the missing-token assertion and takes the app
        // down on launch.
        Tokens.load(assets)
        Fonts.load(assets)
        // Beside them, and for the same reason: the info board reads it, and
        // parsing 12 KB of JSON the first time a viewer presses ⓘ is a stutter on
        // the one board with nothing else to blame it on.
        Legal.load(assets)

        // THE PANEL'S OWN LATENCY. Everything this shell can measure ends at
        // SurfaceFlinger's present; the television then runs its picture
        // processing on top, tens of milliseconds on most sets, unless the
        // source asks for game mode over HDMI (Auto Low Latency Mode). This
        // flag is that request; the box's HDMI output turns it into the
        // signal. Whether the CONNECTED display honours it is the display's
        // answer, logged so a box with a set that ignores it says so.
        if (Build.VERSION.SDK_INT >= 30) {
            val lp = window.attributes
            lp.preferMinimalPostProcessing = true
            window.attributes = lp
            Log.i("TtpDisplay", "minimal post-processing requested; display supports it: " +
                    (display?.isMinimalPostProcessingSupported ?: false))
        }
        PerfDebug.requestPanelHz(this)

        // NO INPUT WHILE THE COVER IS UP, cleared the moment it lifts (the
        // LaunchedEffect below). This is not about the remote, it is about the
        // ANR: the boot is one unbroken main-thread stretch by design (rule 1,
        // one thread) and on a cold box it is SECONDS, and a window that is
        // focusable gets a FocusEvent it must consume within 5 s or the system
        // kills the activity. It used to get away with it by being invisible for
        // the whole boot — which is exactly the black this cover exists to
        // replace. While the cover is up there is nothing to respond to, so the
        // honest thing is to not accept input rather than to accept it and hang.
        window.addFlags(WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE)

        // Deliberately NOT setZOrderMediaOverlay/OnTop: that would put the surface
        // ABOVE the window and the UI would vanish behind the race. Why a
        // SurfaceView and never a TextureView is DisplayHost's class header.
        val root = FrameLayout(this)
        // The theme's windowBackground, wrapped so it can switch off once the
        // race surface is showing (GameWindow.kt).
        val background = WindowBackground(checkNotNull(window.decorView.background))
        window.setBackgroundDrawable(background)
        val surfaceView = GameSurfaceView(this, background).apply {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        }

        game = GameCoordinator(this, surfaceView)
        // Only while a party exists: GameCoordinator.syncKeepAwake says why.
        game.onKeepAwake = { on ->
            if (on) {
                window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                wifiLock?.acquire()
            } else {
                window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                wifiLock?.release()
            }
        }
        // NOTHING SWITCHES THE PERF READOUT ON HERE, on purpose: it is off until a
        // developer asks for it, by property or by key. `PerfOverlay.kt` carries
        // the argument, and this line used to be `if (!Scenarios.active)
        // PerfMonitor.show()` — a panel every screenshot run had to suppress and
        // every player got anyway.
        Tokens.assertLiveriesMatchEngine()
        // BOOT WHEN THERE IS A DISPLAY TO BOOT AGAINST, and re-provision on every
        // later surface: destroying one takes the renderer and its asset map with
        // it. See DisplayHost.onSurfaceReady.
        game.display.onSurfaceReady = { game.displayReady() }

        val compose = ComposeView(this).apply {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
            setContent {
                // Keyed on the CONFIGURATION so an HDMI mode change re-reads it.
                // The manifest declares screenSize|density|uiMode in configChanges
                // (so the engine survives one), which means no Activity recreation
                // and nothing else to invalidate a plain field read. Nothing
                // below reads the surface any more — the cell rects cross the
                // ABI as fractions and are scaled by the AUTHORED canvas, so the
                // buffer size never enters this tree.
                //
                // ABOVE the density provider on purpose: LocalConfiguration is the
                // real 960 dp, and reading it BELOW is the one way this arrangement
                // goes quietly wrong.
                val cfg = LocalConfiguration.current
                val widthPx = remember(cfg) { resources.displayMetrics.widthPixels }
                TtpTheme(windowWidthPx = widthPx) {
                    // NO SURFACE WIDTH PROVIDED. It used to be, off a plain field
                    // through a staticCompositionLocalOf — which Compose cannot
                    // see change, so a scale move left the HUD dividing fresh
                    // rects by a stale width. The rects are authored units now,
                    // converted where they are read.
                    RootScreen(game)
                }
                // The other half of the not-focusable flag above: the app takes
                // input again the moment the cover is gone, which is also the
                // moment its main thread is free to answer.
                LaunchedEffect(game.state.cover) {
                    if (game.state.cover != "boot") {
                        window.clearFlags(WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE)
                    }
                }
            }
        }
        // The name tags, UNDER the ComposeView so the cell chips and cards paint
        // over a tag that drifts beneath them. The surface still goes in below
        // both at index 0 (see the post at the end). A plain View, for the cost
        // argument in NameTags.kt.
        val tagView = NameTagView(this, game.proto.maxPlayers).apply {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        }
        game.display.nameTags = tagView
        // The tag view draws the window's clear first thing (GameWindow.kt).
        WindowErase.onChanged = { tagView.invalidate() }
        game.display.onSurfaceShowing = { surfaceView.setShowing(it) }
        // The cover a scene change builds under (DisplayHost.buildUnderCover):
        // over the surface AND the tags, because the tag view draws the window's
        // clear (GameWindow.kt), which would erase anything under it. A copy
        // carries no tags, so the old scene's leave with it and the new scene's
        // fade in under it. Under the ComposeView, so a board's chrome stands on it.
        // A plain View for the tags' reason, GONE between changes.
        val cover = ImageView(this).apply {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
            // A copy is the BUFFER, at the render scale; the surface stretches
            // it the same way.
            scaleType = ImageView.ScaleType.FIT_XY
            visibility = View.GONE
        }
        game.display.cover = cover
        root.addView(tagView)
        root.addView(cover)
        root.addView(compose)
        // The perf readout, OVER the ComposeView and outside it — a plain View,
        // for the cost argument in PerfOverlay.kt. Its corner and margins are
        // the ones RootScreen's error box uses (bottom-right, inside the
        // overscan margin), in authored pixels by hand because TtpTheme's
        // density provider does not reach a sibling of the ComposeView.
        val perfView = PerfOverlayView(this)
        val authored = resources.displayMetrics.widthPixels / AUTHORED_WIDTH
        root.addView(perfView, FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
            Gravity.BOTTOM or Gravity.END,
        ).apply {
            rightMargin = ((Tokens.safeMarginX.value + 24f) * authored).toInt()
            bottomMargin = (Tokens.safeMarginY.value * authored).toInt()
        })
        PerfMonitor.onChanged = { perfView.refresh() }
        setContentView(root)

        // THE SURFACE JOINS ONE FRAME LATER, AND THAT IS THE WHOLE COVER.
        //
        // Attaching it here would put the entire boot inside the FIRST traversal:
        // `surfaceChanged` creates the engine and runs `displayReady` inline, and
        // on a cold TV that is one ~10 s frame (HWUI says so — "Skipped 572
        // frames", one `Davey! duration=9721ms`) BEFORE Compose has drawn a single
        // pixel. Meanwhile the Filament surface exists from halfway through it, so
        // the window manager shows the app the moment that layer has a buffer —
        // and an unrendered buffer is BLACK. The boot cover was composed and
        // never got a frame to be drawn in; it appeared for the last half second,
        // after the thing it exists to hide.
        //
        // Added at index 0, so it stays UNDER the ComposeView (`addView(compose)`
        // above put that on top and the race depends on it). One posted turn is
        // all it takes: the traversal that runs first has only Compose in it, so
        // the cover reaches the glass in milliseconds and is still the window's
        // content — opaque, over the surface's layer — for the whole of the boot
        // that follows.
        root.post { root.addView(surfaceView, 0) }

        // BACK. The TABLE crossed the ABI (`ttp_ui_back_effect`), the WALK did not
        // — popstate, the tvOS Menu button and Android's back stack are three
        // different animals, and the traversal is the shell's.
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                // THE INFO BRANCH UNWINDS FIRST, and the model is not asked about
                // it. That stack is the shell's alone (see GameState.infoPath) —
                // no phone can open or close a legal board, so `ttp_ui_back_effect`
                // has no answer for one, and asking anyway would return the lobby's
                // answer and drop the viewer out of a license text into the party.
                if (game.state.infoPath.isNotEmpty()) {
                    game.state.infoPath = game.state.infoPath.dropLast(1)
                    return
                }
                when (val effect = TtpJson.strOrEmpty(Ttp.ttp_ui_back_effect(
                    TtpJson.arg(game.state.screen.name.lowercase()),
                    if (game.state.paused) 1 else 0,
                    if (game.raceEnded) 1 else 0))) {
                    // The lobby is this shell's root: the model declines, and the
                    // press belongs to the system (leave the app). Re-enable after
                    // the synchronous re-dispatch: on API 31+ a root launcher
                    // activity is moved to back, not finished, so this callback
                    // must survive for the relaunch — and that move is an onStop
                    // like Home's, which KEEPS a seated party, so the party BACK
                    // ends is ended here first.
                    "swallow", "end-party" -> {
                        if (effect == "end-party") game.endParty()
                        isEnabled = false
                        onBackPressedDispatcher.onBackPressed()
                        isEnabled = true
                    }
                    // A live race freezes instead of navigating, and the overlay
                    // thaws again — the walk each button in it already takes.
                    "pause-race" -> game.pauseRace()
                    "resume-race" -> game.resumeRace()
                    else -> game.returnToLobby()   // "return-to-lobby"
                }
            }
        })
    }

    /**
     * The remote's play/pause is this platform's pause button (`#pause-btn` on the
     * web, which has no TV analogue — there is no corner of the screen a viewer can
     * click). Both directions are gated by the model.
     */
    override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean {
        return when (keyCode) {
            KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, KeyEvent.KEYCODE_MEDIA_PLAY,
            KeyEvent.KEYCODE_MEDIA_PAUSE -> {
                if (game.state.paused) game.resumeRace() else game.pauseRace()
                true
            }
            // The perf readout's "P" key, and the other half of `setprop
            // debug.ttp.perf 1`. This box's remote has no INFO button, so in
            // practice the toggle is `adb shell input keyevent 165` — which is what
            // a developer measuring a build has to hand anyway, and it keeps the
            // panel off every button a player can actually press.
            KeyEvent.KEYCODE_INFO -> { PerfMonitor.toggle(); true }
            else -> super.onKeyDown(keyCode, event)
        }
    }

    /**
     * The app left the screen: [GameCoordinator.suspend] keeps a seated party
     * (detached, rejoined on [onStart]) and ends an empty one.
     *
     * ONSTOP, NOT ONDESTROY. Android may kill a stopped process without ever
     * calling onDestroy, so a destroy hook alone would miss the ordinary case (the
     * viewer presses Home). See [PartyNet.shutdown] for why this must be wired.
     */
    override fun onStop() {
        super.onStop()
        game.suspend()
        wifiLock?.release()
    }

    override fun onStart() {
        super.onStart()
        game.resume()
        // A party kept across Home did not change the keep-awake answer.
        if (window.attributes.flags and WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON != 0) {
            wifiLock?.acquire()
        }
    }

    override fun onDestroy() {
        super.onDestroy()
        game.release()
    }
}
