package games.paperballoon.tinytrack

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.Gravity
import android.view.ViewGroup
import android.webkit.ConsoleMessage
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import org.json.JSONObject

/**
 * PROTOTYPE: the native game played through AirConsole, in place of the relay.
 *
 * AirConsole's page runs in a WebView over the game: its connect screen and ads
 * full screen, its top bar as a strip while the game plays. The game frame inside
 * that page is OUR bridge page (res/raw/airconsole_bridge.html), served here for
 * the upload's own `screen.html`. It acts as a tiny relay: it answers the relay
 * frames [PartyNet] sends with the ones a relay would, off AirConsole's SDK, so
 * the engine's framing and every walk run unchanged.
 *
 * Launched by an intent extra holding the AirConsole page to open:
 *   am start -S -n …/.MainActivity --es ttpAirConsole '<client url with preview…>'
 * With a `bench` scenario the page runs beside the race but carries no party;
 * `--ei ttpAirConsoleLoad 4` then makes the bridge send four phones' steering.
 *
 * Page to app is `window.TtpNative`; app to page is AirConsole's own
 * `androidUnityPostMessage`, which hands the text to the game frame.
 */
class AirConsoleSocket private constructor(
    private val pageUrl: String,
    private val load: Int,
) : RelaySocket() {

    companion object {
        private const val TAG = "AirConsole"
        private const val EXTRA_URL = "ttpAirConsole"
        private const val EXTRA_LOAD = "ttpAirConsoleLoad"
        private const val GAME_HOST = "game-static.airconsole.com"

        /** The session this launch plays, or null for the relay. Read once, in onCreate. */
        var current: AirConsoleSocket? = null
            private set

        fun read(intent: Intent?) {
            current = intent?.getStringExtra(EXTRA_URL)?.ifEmpty { null }
                ?.let { AirConsoleSocket(it, intent.getIntExtra(EXTRA_LOAD, 0)) }
        }
    }

    /** AirConsole owns the room: no code, QR or saved room of ours ([PartyNet]). */
    override val platformOwnsRoom get() = true

    private val main = Handler(Looper.getMainLooper())
    private var web: WebView? = null
    /** The bridge page is up and AirConsole's SDK is ready. */
    private var ready = false
    /** [PartyNet] wants a connection; it opens as soon as [ready]. */
    private var wanted = false
    private var full = false
    private var frames = 0

    @SuppressLint("SetJavaScriptEnabled")
    fun attach(activity: Activity, root: FrameLayout) {
        val bridge = activity.resources.openRawResource(R.raw.airconsole_bridge).bufferedReader().readText()
            .replace("__LOAD__", load.toString())
        WebView.setWebContentsDebuggingEnabled(true)
        web = WebView(activity).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            isFocusable = false
            addJavascriptInterface(Bridge(), "TtpNative")
            addJavascriptInterface(Platform(), "Unity")
            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(
                    view: WebView, request: WebResourceRequest,
                ): WebResourceResponse? {
                    val u = request.url
                    if (u.host != GAME_HOST || u.lastPathSegment != "screen.html") return null
                    Log.i(TAG, "bridge page in place of ${u.path}")
                    return WebResourceResponse("text/html", "utf-8", bridge.byteInputStream())
                }
            }
            webChromeClient = object : WebChromeClient() {
                override fun onConsoleMessage(m: ConsoleMessage): Boolean {
                    Log.i(TAG, "js: ${m.message()}"); return true
                }
            }
        }
        root.addView(web)
        setFull(true)
        web?.loadUrl(pageUrl)
    }

    /** Full screen (connect screen, ads) or the strip AirConsole keeps over a game. */
    private fun setFull(on: Boolean) {
        val w = web ?: return
        if (on != full) WindowErase.unbounded(if (on) 1 else -1)
        full = on
        // 64 of 720 lines, the bar's height on its own full-screen page.
        val bar = w.resources.displayMetrics.heightPixels * 64 / 720
        w.layoutParams = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
            if (on) ViewGroup.LayoutParams.MATCH_PARENT else bar, Gravity.TOP)
    }

    // -- the relay's surface -------------------------------------------------

    override fun open(url: String) {
        wanted = true
        isOpen = false
        if (ready) main.post { opened() }
    }

    private fun opened() {
        if (!wanted || isOpen) return
        isOpen = true
        onOpen?.invoke()
    }

    override fun send(text: String, done: ((Boolean) -> Unit)?) {
        if (isOpen) web?.evaluateJavascript(
            "androidUnityPostMessage(${JSONObject.quote(text)})", null)
        done?.invoke(isOpen)
    }

    override fun close() { wanted = false; isOpen = false }

    override fun closeGracefully() = close()

    // -- what the page calls (on the WebView's own thread) -------------------

    /** The bridge page's half. */
    private inner class Bridge {
        @JavascriptInterface fun ready() {
            main.post {
                Log.i(TAG, "SDK ready")
                ready = true
                setFull(false)
                opened()
            }
        }

        /** One relay frame. Timed like [RelaySocket]'s own hop. */
        @JavascriptInterface fun frame(text: String) {
            val queuedNs = SystemClock.elapsedRealtimeNanos()
            main.post {
                if (++frames % 500 == 0) Log.i(TAG, "$frames frames in")
                if (isOpen) onText?.invoke(text, SystemClock.elapsedRealtimeNanos() - queuedNs)
            }
        }

        @JavascriptInterface fun ad(showing: Boolean) { main.post { setFull(showing) } }
    }

    /** AirConsole's page talking to its Android app. */
    private inner class Platform {
        @JavascriptInterface fun call(json: String) { Log.i(TAG, "platform: ${json.take(300)}") }
    }
}
