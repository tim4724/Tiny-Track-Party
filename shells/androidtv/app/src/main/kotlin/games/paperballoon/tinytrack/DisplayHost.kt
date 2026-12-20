package games.paperballoon.tinytrack

import android.graphics.Bitmap
import android.graphics.drawable.ColorDrawable
import android.os.Handler
import android.os.Looper
import android.os.Trace
import android.util.Log
import android.view.Choreographer
import android.view.PixelCopy
import android.view.SurfaceHolder
import android.view.SurfaceView
import android.view.View
import android.widget.ImageView
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.toArgb
import org.json.JSONArray
import java.nio.ByteOrder

/**
 * The surface, the frame loop, and the render scale. Everything platform about
 * drawing, and nothing about what is drawn.
 *
 * ## One thread
 *
 * **Every engine call happens on the main thread.** Not a convention — the
 * display ABI is a documented singleton whose returns point into per-call
 * scratch, so a second thread reading the HUD while this one draws is a data
 * race with no diagnostic. The tvOS shell gets this for free by being
 * `@MainActor` throughout; here it is a rule, and the way to keep it is that
 * nothing outside this file may call a `ttp_display_*` or `ttp_update`.
 *
 * Main-thread Choreographer rather than a dedicated render thread, matching the
 * arrangement tvOS already holds 60 fps with. A render thread is a later,
 * MEASURED decision.
 *
 * **THE COROLLARY IS THAT COMPOSE SPENDS THIS BUDGET TOO.** Recomposition,
 * measure, layout and draw all run on this thread, in the traversal that follows
 * this callback, out of the same 16.7 ms — and on this CPU a HUD recomposition
 * that reaches layout is 10-30 ms. Anything added to a race-screen composable is
 * a render-loop change; `shells/androidtv/CLAUDE.md` lists the three Compose
 * habits that each cost whole frames here.
 *
 * ## SurfaceView, never TextureView
 *
 * A `SurfaceView` is composited by SurfaceFlinger in its own layer beneath the
 * app window, so Compose draws above it with no blit and no extra copy. That is
 * structurally the same arrangement as the tvOS `CAMetalLayer` under SwiftUI. A
 * `TextureView` would route every frame through the view hierarchy as a texture,
 * which costs a full-screen copy per frame on a GPU that has none to spare.
 */
class DisplayHost(
    private val view: SurfaceView,
    /** The protocol manifest's MAX_PLAYERS: one cell per player at most. */
    private val maxCells: Int,
) : SurfaceHolder.Callback {

    companion object {
        const val TAG = "DisplayHost"

        /** `Stage.js`'s HUD_TICK_MS. See [onSlowTick]. */
        const val HUD_TICK_NANOS = 160_000_000L

        /** Presents on a surface before it counts as showing ([onSurfaceShowing]):
         *  a window that clears over a surface with no frame on the glass yet shows
         *  black where the paper used to be, so it waits for a few. */
        private const val SHOWING_PRESENTS = 3

        /** How long a scene keeps drawing under a board ([covered], [boardUp]): past
         *  the board's fade-in, and long enough for a held field's chase rig to close
         *  on the parked car, whose settled frame is what shows through the pause. */
        private const val COVER_SETTLE_NANOS = 500_000_000L

        /** Presents of the CURRENT scene and buffer before a covered scene may
         *  stop drawing, or the board would stand over the old one, or nothing. */
        private const val FRESH_FRAMES_TO_IDLE = 2

        /** A cover that never got as far as its build ([buildBare]). From the build on
         *  the wait is the gate's (`ttp/still_gate.h`). */
        private const val COVER_STUCK_NANOS = 3_000_000_000L

        /**
         * The CEILING, in buffer lines — what a panel is worth rendering at all.
         * Only bites on a panel taller than 4K; every TV this ships to is capped
         * by its own resolution first.
         *
         * THERE IS NO FLOOR CONSTANT HERE, and that is the point of the rungs
         * being line counts: `ttp/render_scale.h`'s bottom rung IS the floor, so
         * "the softest picture we will show" is one number in one place rather
         * than a fraction that meant 360 lines on a 1080p surface and 720 on a
         * 2160p one. NOTHING IS REMEMBERED ACROSS SESSIONS either, on purpose:
         * one bad window (a thermal blip, a cold shader cache) would otherwise
         * ratchet a device into the softest picture for the rest of the party.
         */
        const val MAX_BUFFER_H = 2160

        // ttp_hud.h's layout, which the block itself carries (version + stride)
        // so a reader need not have compiled the struct. These are the offsets
        // that layout implies, asserted against the block's own `stride` on the
        // first read.
        const val HUD_HEADER_BYTES = 16
        const val HUD_SLOT_BYTES = 32
        const val HUD_BLOCK_VERSION = 1
        const val HUD_SLOT_LIVE = 1
        const val HUD_SLOT_FINISHED = 2
        const val HUD_SLOT_TIMED = 4

        /** The minimap is the three-player panel's, one dot a cell ([stepMap]). */
        const val MAP_DOTS = 3
        /** Floats per dot in `ttp_display_map_step`'s answer (`ttp_display.h`). */
        const val MAP_DOT_STRIDE = 4
    }

    /** Set once the engine owns a live surface. Nothing may draw before it. */
    var hasSurface: Boolean = false
        private set

    /**
     * Which backend the live engine runs — [SceneStaging] hands over the blob
     * set that matches (a GL blob does not parse on a Vulkan engine). Valid
     * only while [hasSurface]; decided in `surfaceChanged`, [VulkanPolicy] has
     * the gates.
     */
    var usingVulkan: Boolean = false
        private set

    /** A Vulkan boot has marked its canary and not yet presented a frame. */
    private var vkCanaryArmed = false

    /** The prepared engine's attempt is marked; the create that takes it must not count it again. */
    private var attemptMarked = false

    /**
     * Where the engine keeps its compiled shaders between runs (a Vulkan
     * engine's pipelines, a GL engine's program binaries): the CODE cache, which
     * Android empties when the app is updated, so a build with new materials
     * never starts from the last one's.
     */
    private val programCacheDir = view.context.codeCacheDir.path.toByteArray()

    /**
     * Fired EVERY time a surface comes into existence, not just the first.
     *
     * The first fire is why it exists at all: the coordinator's whole boot —
     * materials, the catalogue, the first scene — needs a display, and a
     * SurfaceView has none until the view tree has laid out, which is after
     * `onCreate` returns. The tvOS twin gets that ordering for free by booting
     * from a `.task` that runs after the view appears.
     *
     * LATER STILL THAN THAT, deliberately: [MainActivity] attaches the
     * SurfaceView a posted turn after `setContentView`, so the traversal that
     * runs this — and the seconds of boot hanging off it — is not the one that
     * draws the boot cover. Do not "fix" the attach back into onCreate.
     *
     * THE LATER FIRES MATTER JUST AS MUCH. `surfaceDestroyed` deletes the
     * TtpRenderer, and the renderer owns the asset map — so a box that went to the
     * home screen and came back has no materials, no models and no scene, and
     * nothing on the roster path rebuilds one: the attract demo's signature check
     * sees an unchanged picture and returns early. The visible symptom is a lobby
     * that looks fine (the paper is Compose) over a dead surface, and then
     * `start refused: scene` when the host presses go.
     */
    var onSurfaceReady: (() -> Unit)? = null

    /**
     * Where blobs kept between runs live, or null where there is none (a
     * scenario harness, a device with no writable files dir). Set once at boot.
     *
     * A STORE, not a cache of anything in particular: what to read, write and
     * drop is the blob walk's answer in `ttp_display.h`. This side only performs.
     */
    var blobs: BlobStore? = null

    /** Set once a scene is built; `ttp_display_frame` on an empty scene is legal but blank. */
    var hasScene: Boolean = false
        private set

    /**
     * How many frames the engine has actually PRESENTED — not how many Choreographer
     * callbacks arrived, which is the distinction the frame loop below is built on.
     *
     * The one reader is [Scenarios], and it is what a screenshot waits on: a scene
     * that is BUILT is not a scene that is on the glass. A capture taken the instant
     * the harness finished dressing a screen caught a black surface on the two
     * boards whose last act is `hold(true)` — no further frame is submitted after a
     * hold, so whatever the compositor had at that moment is what stays there, and
     * on this emulator that was a frame behind. Counting presents is the fix the
     * tvOS harness names in its own comment and did not build.
     */
    var framesPresented: Long = 0L
        private set

    /** Has a BUILT scene reached the glass — see the frame loop, which sets it. */
    var hasPainted: Boolean = false
        private set

    /** Fired once, on that frame. At boot the pick lands long before the pixels
     *  do, so without it nothing would ever re-ask what the cover should be. */
    var onFirstPaint: (() -> Unit)? = null

    /**
     * Whether the CURRENT surface is showing: true once it has presented a few
     * frames, false again when it is destroyed. The window under it stops
     * painting while it is (GameWindow.kt). Per surface and with an off edge, so
     * neither [framesPresented] (never resets) nor [hasPainted] (needs a built,
     * settled scene).
     */
    var onSurfaceShowing: ((Boolean) -> Unit)? = null
    private var surfacePresents = 0

    /**
     * The buffer size the engine was last told about, in PHYSICAL pixels.
     *
     * This is the denominator for every rect the engine answers with, and it is
     * NOT the view's size: the adaptive scale resizes the buffer underneath
     * while the view keeps its bounds. A HUD that divides by the view is a HUD
     * that drifts the moment the scaler steps.
     */
    // COMPOSE STATE, not plain vars. The HUD converts every engine rect through
    // this width, and it is 0 until the surface exists — so a composition that
    // captured it as an ordinary field read 0 forever and every chip, ordinal and
    // item slot silently failed to place. The steer bars kept drawing (they are
    // the renderer's), which is what made a race look almost right.
    var surfaceWidth: Int by mutableIntStateOf(0)
        private set
    var surfaceHeight: Int by mutableIntStateOf(0)
        private set

    /** The biome the last build resolved to — the boost icon's accent keys off it. */
    var biome: String = ""
        private set

    /**
     * The track the last build meshed. Only the perf readout reads it, and it is
     * not decoration there: cost varies several-fold between circuits, so a
     * sample that does not name its scene cannot be compared with another one.
     */
    var trackId: String = ""
        private set

    /**
     * The name tags' view ([NameTagView]), painted after every PRESENTED frame from
     * the tags that frame describes. Null until the Activity attaches one.
     */
    var nameTags: NameTagView? = null

    private var frameCallback: Choreographer.FrameCallback? = null
    private var lastFrameNanos = 0L
    private var lastSlowTickNanos = 0L

    /** The race tick: one dt, on the main thread, before the scene draws. */
    var onFrame: ((Double) -> Unit)? = null

    /**
     * The ~6 Hz poll that paints the HUD and pushes items.
     *
     * Nothing in the HUD changes faster than a place does — the steer bar moved
     * into the renderer — so this is the cadence the chrome is rebuilt at, and it
     * is genuinely the shell's to pick (`ttp_display.h` says so). The web uses
     * 160 ms; this matches it.
     */
    var onSlowTick: (() -> Unit)? = null

    /**
     * Whether a board the scene shows through, or a page over the lobby, is up right
     * now: pause, the display's link, the info branch. Not the results board, which
     * has its own rule ([boardUp]).
     * Read at every tick rather than told on a change, so the tick after a board
     * comes down already draws.
     *
     * **A SCENE UNDER A BOARD DOES NOT DRAW**, the web's and tvOS's hidden-scene
     * idle (`Stage._hiddenIdle`, tvOS `DisplayHost.setCovered`). The field is held
     * and the ambient motion behind the wash is not readable, and a frame costs the
     * GPU the same either way. The loop keeps ticking UNDRAWN
     * (`ttp_display_advance`), so the first frame drawn when the board lifts is
     * the one drawing throughout would have shown. Nothing is presented
     * meanwhile and nothing has to be: SurfaceFlinger keeps the layer's last
     * buffer on the glass until a new one is queued.
     */
    var covered: () -> Boolean = { false }

    /** Whether an OPAQUE board is up: the results. Read at every tick, as [covered] is. */
    var boardUp: () -> Boolean = { false }

    /**
     * Whether the cup's next circuit stands built under that board
     * ([GameCoordinator.settleStandings]). Nothing is bound to it, so it is not drawn.
     */
    var prepared: () -> Boolean = { false }

    /** When a board last went up, in frame-time nanos; 0 while none is. */
    private var coveredSince = 0L

    /** Presents since the last build or buffer resize (see [FRESH_FRAMES_TO_IDLE]). */
    private var freshFrames = 0

    /**
     * Whether the last tick left the scene undrawn under a board. [Scenarios] reads it as a shot's
     * readiness alongside [framesPresented], which stops counting under a
     * board; the first drawn tick after it drops the perf window.
     */
    var idling = false
        private set

    init {
        view.holder.addCallback(this)
        // THE ENGINE STARTS NOW, NOT AT THE SURFACE: it needs no window until its
        // swap chain, so its driver comes up on Filament's thread while the cover
        // draws, and the first `surfaceChanged` collects it (shells/androidtv/
        // CLAUDE.md, "Vulkan"). The canary is marked BEFORE the driver starts: a
        // driver that brings the process down must still count.
        val vulkan = VulkanPolicy.useVulkan(view.context)
        if (vulkan) {
            VulkanPolicy.markAttempt(view.context)
            vkCanaryArmed = true
            attemptMarked = true
        }
        TtpSurface.nativePrepare(vulkan, programCacheDir)
    }

    // -- the cover over a scene change ----------------------------------------
    //
    // A BUILD BLOCKS THIS THREAD, a big one for most of a second on the reference box,
    // and the new scene's first frames then wait behind the GPU. So a build that changes
    // the picture runs under a cover: a COPY of the last picture, or flat PAPER. When
    // the new scene is fit to be seen is `ttp_display_still_lift`'s.

    /** Where covers are drawn: a plain View over the surface and the name tags
     *  ([MainActivity] adds it). Null in a window without one: every build is bare. */
    var cover: ImageView? = null

    /** How a cover leaves: FADE off the new scene, or CUT in the one frame in which
     *  Compose takes down what stood on it. */
    enum class CoverLift { FADE, CUT }

    private enum class CoverState {
        NONE,
        /** The surface is frozen and its copy is on the way. */
        COPYING,
        /** The picture is up and nobody has asked for a build yet. */
        RAISED,
        /** The build waits for one drawn frame, so that the picture is on the glass
         *  before the thread blocks. */
        BUILDING,
        /** The gate is held: the new scene draws under the picture until it is fit. */
        WAITING,
        LEAVING,
    }

    private var coverState = CoverState.NONE
    /** When [coverState] last moved. */
    private var coverSince = 0L
    private var coverBuild: (() -> Unit)? = null
    private var coverBitmap: Bitmap? = null
    /** What the cover shows, for the log. */
    private var coverPicture = ""
    private val main = Handler(Looper.getMainLooper())

    /** How the cover that holds the glass will leave; null with none, and from the
     *  moment it starts to. */
    var coverLift: CoverLift? = null
        private set(value) {
            if (field == value) return
            field = value
            onCover?.invoke(value)
        }
    var onCover: ((CoverLift?) -> Unit)? = null

    /** Cover the surface before the build. A cover already up keeps its picture. */
    fun raiseCover(restoringRace: Boolean = false) {
        if (cover == null || !hasSurface) return
        if (coverLift == null) {
            lay(null, CoverLift.FADE, restoringRace)
            enter(CoverState.RAISED)
        }
        coverLift = CoverLift.FADE
    }

    /**
     * Run [build] under the cover that is up, or under a copy of the last picture.
     * Where there is none to copy, a CUT gets paper instead and a FADE answers false:
     * the caller builds bare.
     *
     * Nothing is drawn from here until the build has run, so a copy is the last frame of
     * the OLD scene whatever the caller binds meanwhile. A second call before that
     * replaces the build, so a burst of picks builds once.
     */
    fun buildUnderCover(lift: CoverLift, build: () -> Unit): Boolean {
        if (cover == null || !hasSurface) return false
        when (coverState) {
            CoverState.COPYING, CoverState.BUILDING -> Unit
            CoverState.RAISED, CoverState.WAITING -> buildAfterDraw()
            CoverState.NONE, CoverState.LEAVING ->
                if (!(hasScene && hasPainted && !covered() && copy())) {
                    if (lift == CoverLift.FADE) return false
                    lay(null, lift)
                    buildAfterDraw()
                }
        }
        coverBuild = build
        coverLift = lift
        return true
    }

    /** A build that is waiting on the cover, which every other build has to queue behind. */
    val coverBuildPending: Boolean get() = frozen

    /** Nothing is drawn until the cover's build has run: see [buildUnderCover]. */
    private val frozen get() = coverState == CoverState.COPYING || coverState == CoverState.RAISED
            || coverState == CoverState.BUILDING

    private fun enter(state: CoverState) {
        coverState = state
        coverSince = System.nanoTime()
    }

    /** Ask for a copy of the surface. False when it is refused. */
    private fun copy(): Boolean {
        takeDown()
        val bmp = Bitmap.createBitmap(surfaceWidth, surfaceHeight, Bitmap.Config.ARGB_8888)
        coverBitmap = bmp
        try {
            PixelCopy.request(view, bmp, { result ->
                // Home or the stuck-cover timeout can drop this request and
                // start another copy before this callback gets the main thread.
                // Only the current bitmap can release the pending build.
                if (coverBitmap !== bmp) {
                    bmp.recycle()
                    return@request
                }
                if (result != PixelCopy.SUCCESS) {
                    coverBitmap = null
                    bmp.recycle()
                }
                val lift = coverLift
                if (result == PixelCopy.SUCCESS || lift == CoverLift.CUT) {
                    lay(bmp.takeIf { result == PixelCopy.SUCCESS }, lift)
                    buildAfterDraw()
                } else {
                    buildBare("copy failed ($result)")
                }
            }, main)
        } catch (e: IllegalArgumentException) {
            // The surface went invalid between the checks and the request.
            coverBitmap = null
            bmp.recycle()
            Log.w(TAG, "cover copy refused (${e.message})")
            return false
        }
        enter(CoverState.COPYING)
        return true
    }

    /** A restored race can spend several seconds waiting for the first frame.
     *  Use the static launch artwork while it waits. Short transitions keep plain paper. */
    private fun lay(picture: Bitmap?, lift: CoverLift?, restoringRace: Boolean = false) {
        val v = cover ?: return
        v.animate().cancel()
        if (v.visibility != View.VISIBLE) WindowErase.unbounded(+1)
        // Paper is an image too: with no background the view fades without a layer.
        coverPicture = when {
            picture != null -> {
                v.setImageBitmap(picture)
                "COPY"
            }
            restoringRace -> {
                v.setImageResource(R.drawable.launch_tv)
                "LAUNCH"
            }
            else -> {
                v.setImageDrawable(ColorDrawable(Tokens.pit.paper.toArgb()))
                "PAPER"
            }
        }
        v.alpha = 1f
        v.visibility = View.VISIBLE
        Log.i(TAG, "cover up $coverPicture $lift")
    }

    private fun buildAfterDraw() {
        enter(CoverState.BUILDING)
        val since = coverSince
        afterDraw {
            if (coverState != CoverState.BUILDING || since != coverSince) return@afterDraw
            enter(CoverState.WAITING)
            // THE ONE HOLD. Anywhere else it could arm the gate with no build behind it,
            // and only the timeout would lift the cover.
            Ttp.ttp_display_still_hold(System.nanoTime() / 1e6)
            coverBuild?.also { coverBuild = null }?.invoke()
        }
    }

    /** Run [then] after the traversal that draws what this turn changed. */
    fun afterDraw(then: () -> Unit) = Choreographer.getInstance().postFrameCallback { main.post(then) }

    /** Called on every drawn tick while a cover waits for its scene. */
    private fun liftCover(presented: Boolean) {
        if (coverState != CoverState.WAITING) return
        // A new SurfaceView has no previous picture. Require first paint as
        // at boot. Submissions can still be queued behind shader compilation,
        // and may even belong to a lobby the launch has already replaced.
        // A refused build owes no frames and still gets the usual timeout.
        if (hasScene && !hasPainted) return
        if (Ttp.ttp_display_still_lift(if (presented) 1 else 0, System.nanoTime() / 1e6) == 0) return
        val v = cover ?: return
        val fit = presented && Ttp.ttp_display_settled() != 0
        Log.i(TAG, "cover lift $coverPicture ${if (fit) "gate" else "timeout"} after " +
            "${(System.nanoTime() - coverSince) / 1_000_000} ms")
        val cut = coverLift == CoverLift.CUT
        enter(CoverState.LEAVING)
        coverLift = null
        // Compose answers that in the NEXT frame, so a cut goes in it too: in this one
        // the lobby's chrome would stand over the grid.
        if (cut) Choreographer.getInstance().postFrameCallback { if (coverState == CoverState.LEAVING) takeDown() }
        else v.animate().alpha(0f).setDuration(Ttp.ttp_display_still_fade_ms().toLong())
            .withEndAction { takeDown() }
    }

    private fun takeDown() {
        val v = cover ?: return
        v.animate().cancel()
        if (v.visibility == View.VISIBLE) WindowErase.unbounded(-1)
        v.visibility = View.GONE
        v.setImageDrawable(null)
        // A screenful of pixels, and as much again in the window's texture cache: freed
        // here rather than held for the party, unless the copy is still being written.
        if (coverState != CoverState.COPYING) coverBitmap?.recycle()
        coverBitmap = null
        coverState = CoverState.NONE
    }

    /** The cover goes with no new scene under it, and its build with it. */
    private fun dropCover() {
        coverBuild = null
        takeDown()
        coverLift = null
    }

    /** A cover that cannot stand: it goes, and the build it held runs without one. */
    private fun buildBare(why: String) {
        Log.w(TAG, "cover dropped in $coverState: $why")
        val build = coverBuild
        dropCover()
        build?.invoke()
    }

    // -- SurfaceHolder.Callback ---------------------------------------------

    override fun surfaceCreated(holder: SurfaceHolder) {
        // Nothing here. The buffer size is not known until surfaceChanged, and
        // creating the engine against a size we would immediately correct is how
        // a first frame lands at the wrong resolution.
    }

    override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) {
        if (!hasSurface) {
            // The backend: VulkanPolicy's one answer per process, the one the
            // engine was prepared on. A Vulkan engine that refuses to create
            // falls straight back to GL in the same call — the player sees a
            // picture either way — and the refusal keeps its canary count, so a
            // driver that refuses twice stops being asked.
            var vulkan = VulkanPolicy.useVulkan(view.context)
            val shaders = programCacheDir
            if (vulkan) {
                if (!attemptMarked) VulkanPolicy.markAttempt(view.context)
                attemptMarked = false
                vkCanaryArmed = true
                if (!TtpSurface.nativeCreate(holder.surface, width, height, true, shaders)) {
                    Log.e(TAG, "Vulkan engine refused ${width}x$height — retrying on GL")
                    vulkan = false
                    vkCanaryArmed = false
                }
            }
            if (!vulkan && !TtpSurface.nativeCreate(holder.surface, width, height, false, shaders)) {
                Log.e(TAG, "ttp_display_create failed for ${width}x$height")
                return
            }
            usingVulkan = vulkan
            hasSurface = true
            freshFrames = 0
            surfaceWidth = width
            surfaceHeight = height
            // NO FULL-SCREEN ANTIALIAS PASS ON THIS PLATFORM. Measured on the
            // reference device at the resolution the scaler actually settles on
            // (960x540), on one of the circuit's expensive open vistas: 3.3 ms
            // of GPU — about one whole rung of render scale. 960x540 with hard
            // edges holds a flat 60 there while 960x540 filtered drops frames,
            // and on flat colour with hard edges the extra pixels beat
            // the filter: the scale ladder makes the upscale an exact whole
            // ratio, whose softening is uniform and still.
            //
            // MEASURE IT AT THE SETTLED RESOLUTION AND ON AN EXPENSIVE FRAME.
            // The pass costs a share of the BUFFER, so a reading taken at 1080p
            // is not this decision, and one taken on a cheap corner prices it at
            // half a millisecond and flatters it.
            Ttp.ttp_display_antialias(0)
            // THE DETAIL TIER, which the C++ decides from the platform: lite on
            // this box (shells/androidtv/CLAUDE.md, under "The frame budget on
            // this GPU"), or what `debug.ttp.detail` asks for (PerfDebug).
            // Before the first build, which meshes it; on the CREATE branch,
            // since a recreated surface is a new display. Logged once per
            // display with the ask beside it, so a box's log says which world
            // it drew.
            val detailAsk = PerfDebug.getprop("debug.ttp.detail")
            val tier = TtpJson.str(Ttp.ttp_display_detail(TtpJson.arg(PartyNet.CP_PLATFORM),
                TtpJson.arg(detailAsk)))
            Log.i(TAG, "detail tier $tier (debug.ttp.detail ${detailAsk ?: "unset"})")
            // The overscan margin the per-cell HUD is placed inside. Android has
            // nothing to ask — a TV does not tell an app what it crops — so this
            // is the authored margin, taken from the token the web's CSS
            // declares it in rather than spelled again in Kotlin.
            // Same fraction whatever the buffer is, so it belongs on the CREATE
            // branch and not beside the resize below.
            val safeX = Tokens.number("safe-frac-x")
            val safeY = Tokens.number("safe-frac-y")
            if (safeX != null && safeY != null) Ttp.ttp_display_safe_insets(safeX, safeY)
            // The lobby's window, top right above the seat dock, and the ground of
            // the three-player panel. The renderer holds both, so every create says
            // them again; a race's cells ignore the first.
            val window = Tokens.pit.number("preview-scale")
            Ttp.ttp_display_stage(1 - window, 0f, window, window)
            Ttp.ttp_display_spare_fill(Tokens.pit.paper.toArgb() and 0xFFFFFF)
            flushPendingAssets()
            Ttp.ttp_display_bind(boundSession)
            Ttp.ttp_display_hold(if (held) 1 else 0)
            start()
            onSurfaceReady?.invoke()
            // A RECREATED surface comes back at the VIEW's size, not the size
            // the scale rule last decided. The rule's state is process-lifetime
            // C++ and it answers only MOVES — it believes its settled point is
            // in force, so nothing downstream ever corrects the buffer, and a
            // home-and-back lobby silently ran 1920x1080 at 26 ms of GPU and
            // 33 fps while the readout's own scaler said 0.50. Re-arm whatever
            // is in force; on the FIRST surface renderScale is 1.0 and this is
            // the no-op branch of applyScale.
            applyScale(if (scalePin > 0) scalePin else renderScale)
        } else if (width != surfaceWidth || height != surfaceHeight) {
            surfaceWidth = width
            surfaceHeight = height
            freshFrames = 0
            Ttp.ttp_display_resize(width, height)
            // `ttp_perf.h`'s resize case. The readout CARRIES the buffer size it
            // was measured at, so a window that straddles a resize is labelled
            // one size and priced at another — and with the scaler free that is
            // once a second, which is exactly the comparison the size is on the
            // line for.
            PerfMonitor.reset()
        }
    }

    override fun surfaceDestroyed(holder: SurfaceHolder) {
        // ORDER. The Choreographer callback goes first: Engine::destroy tears
        // down the swap chain, and a frame in flight while that happens is a
        // native crash rather than a dropped frame.
        stop()
        // Whatever build it held is redone by the next surface's ready.
        dropCover()
        onSurfaceShowing?.invoke(false)
        surfacePresents = 0
        pendingW = 0; pendingH = 0; pendingSent = false
        if (hasSurface) {
            TtpSurface.nativeDestroy()
            hasSurface = false
            hasScene = false
            hasPainted = false
        }
    }

    // -- the loop -----------------------------------------------------------

    /**
     * How many vsyncs one rendered frame spans: 1 presents every vsync, 2 every
     * other — a LOCKED, evenly-paced half rate. On a 60 Hz TV that is 60 and 30;
     * on a 120 Hz one it is 120 and 60. The rule itself never halves it; 2 is
     * the host's Quality choice (or the pin below).
     *
     * THE RULE OWNS THIS, not the shell: it is half of the operating point
     * `ttp_display_scale_poll` answers, alongside the resolution, because the
     * two are one decision — halving the rate doubles the budget, and on a box whose
     * cost is ~fixed + per-pixel that more than doubles the pixels a budget
     * buys. [pinVsyncInterval] overrides it for a measurement.
     *
     * Only the RENDER half is paced: the sim still ticks on EVERY vsync, so
     * steering keeps the panel's full cadence and only the picture's latency
     * doubles. The divisor is DECLARED to the readout ([declarePacing]), so the
     * deliberate parity skip is priced as the cadence it is and not as damage.
     */
    private var vsyncInterval = 1
    private var vsyncCount = 0L
    private var pendingDt = 0.0

    /**
     * PIN the present divisor, overriding the rule ([PerfDebug]'s `debug.ttp.hz`).
     * 0 hands it back.
     *
     * A PIN AND NOT A SETTER, because the rate is the rule's now: it is half of
     * the operating point `ttp_display_scale_poll` answers, so a plain setter
     * would be overwritten on the next poll a second later and the knob would
     * look broken.
     * Same shape as [pinScale] beside it.
     */
    fun pinVsyncInterval(n: Int) {
        ratePin = n.coerceIn(0, 4)
        // 0 must APPLY the hand-back, not just clear the pin: the rule answers a
        // divisor only on a MOVE, so a settled rule would otherwise leave the
        // pinned cadence in force indefinitely.
        applyVsyncInterval(if (ratePin != 0) ratePin else ruleDivisor)
    }

    private var ratePin = 0

    /**
     * The divisor half of the rule's last answered operating point
     * ([adaptScale]), 1 until it has answered. Tracked even while pinned, so
     * unpinning restores the rule's own cadence — a box at the host's half
     * rate gets its 2 back, not a blanket 1.
     */
    private var ruleDivisor = 1

    private fun applyVsyncInterval(n: Int) {
        // Up to 4: a 240 Hz panel's anchor divisor is 4, and the rule may answer
        // any divisor its own operating points name.
        val v = n.coerceIn(1, 4)
        if (v == vsyncInterval) return
        vsyncInterval = v
        // The window describes the old cadence: a 33 ms present judged against a
        // 16.7 ms history reads as a drop on every frame. Its budget follows the
        // new divisor from here rather than 160 ms later at the HUD tick, so no
        // run of frames is ever priced at a cadence nobody was aiming at.
        declarePacing()
        PerfMonitor.reset()
    }

    private fun start() {
        if (frameCallback != null) return
        lastFrameNanos = 0L
        declarePacing()   // before the first sample reaches the readout
        val cb = object : Choreographer.FrameCallback {
            override fun doFrame(frameTimeNanos: Long) {
                Choreographer.getInstance().postFrameCallback(this)
                if (!hasSurface) return
                // THE CALLBACK'S OWN CLOCK, beside the three `ttp:` markers below
                // and for the same reason: the renderer's profile stops at
                // `ttp_display_frame`, so every other step on this thread is
                // outside it. atrace can see them in a capture; these three spans
                // put the same split in the READOUT, where a sweep can fold it.
                val tCallback = System.nanoTime()
                // THE READOUT'S CADENCE: elapsed since the PREVIOUS TICK, drawn
                // or not (`ttp_perf.h`), unclamped — `dt` below is clamped, so a
                // tick that spanned three budgets would report as one inside the
                // clamp and the drop count would read zero exactly when it matters.
                //
                // NOT the present-to-present interval the fold derives from
                // `presented`, and not 0 on a skipped tick. Fed presents, `frame` and `drops`
                // describe the PRESENTS — which is what `skips` already says — and
                // one paced 60 Hz panel came out p50 16.7 over 120 samples on the
                // web and 33.3 over 60 here: two incomparable columns of the one
                // bench table this readout is shared for. The FIRST tick has no
                // previous one to measure from and is dropped rather than sent as
                // 0: budgetsMissed reads a 0 as "missed nothing" and it would
                // count as a good frame towards the warm-up that exists to filter
                // boot, leaving this shell warm two frames early where the other
                // two need three (Stage.js gates on rawMs > 0; tvOS substitutes
                // the link's own cadence).
                val tickMs = if (lastFrameNanos == 0L) 0.0
                    else (frameTimeNanos - lastFrameNanos) / 1_000_000.0
                val dt = if (lastFrameNanos == 0L) 0.0
                    // CLAMPED, for the reason the demo's loop clamps: a suspended
                    // app must not resume by simulating the seconds it was away.
                    else minOf((frameTimeNanos - lastFrameNanos) / 1_000_000_000.0, 0.05)
                lastFrameNanos = frameTimeNanos
                // The sim first, then the scene: ttp_display_frame's dt drives
                // the COSMETIC clock only (box bob, cloud drift, skid decay,
                // camera damping), never the sim, which ttp_update owns.
                //
                // THE THREE `ttp:` MARKERS BELOW SPLIT THIS CALLBACK, and they do
                // what the spans above cannot. The spans put this split in the
                // READOUT, where a script folds it; the markers put it on a
                // TIMELINE, where one `atrace ... -a <pkg> gfx view` capture places
                // a dropped frame against Compose's own `Recomposer:*`/`traversal`
                // — and Compose, which runs after we return, is the half no span
                // here reaches. That is how the item-box stutter was found (a cold
                // `SoundPool.play` inside `ttp:sim`), and nothing cheaper could
                // have seen it.
                val tSim = System.nanoTime()
                Trace.beginSection("ttp:sim")
                onFrame?.invoke(dt)
                Trace.endSection()
                // FROM THE MARKER, not from the top of the callback: the harness
                // labels this row `ttp_update`, and the cadence arithmetic above is
                // not that. It lands in `other`, which is where it belongs.
                val simNs = System.nanoTime() - tSim
                if (frozen && System.nanoTime() - coverSince > COVER_STUCK_NANOS) buildBare("stuck")
                val tick = tick(frameTimeNanos)
                if (tick == Tick.DRAW) {
                    if (idling) {
                        // Back in view: the window holds the frames from before the board.
                        idling = false
                        PerfMonitor.reset()
                    }
                    vsyncCount++
                    pendingDt += dt
                } else {
                    // Undrawn, and nothing a drawn frame feeds — no present, no tags, no
                    // perf sample and no scale poll, so the rule never reads the gap as
                    // frames. The slow tick below still runs. The cosmetic clock waits
                    // with the picture.
                    pendingDt = 0.0
                    idling = !frozen
                    if (tick == Tick.ADVANCE) Ttp.ttp_display_advance(dt)
                    if (idling) writeReadyBlobs()
                }
                // A CHOREOGRAPHER CALLBACK IS NOT A PRESENT, and everything that
                // measures this platform hangs off that distinction. Filament's
                // beginFrame declines when the buffer queue is still full — the GPU
                // is behind — and ttp_display_frame answers 0 for exactly that
                // skip. The callback still arrives on the NEXT VSYNC regardless,
                // because Choreographer ticks on the display, not on our swap.
                //
                // So counting callbacks reads a hard 60 on a box presenting 15,
                // which is not a small inaccuracy: the adaptive render scale's one
                // signal on this platform is LATE PRESENTS, and fed vsync ticks it
                // sees a perfect cadence and never rescues anything. The web is not
                // exposed to this (rAF is throttled by presentation) and neither is
                // tvOS (the display link is), so this is Android's alone.
                var presented = false
                // Undrawn, a resize waits too: it must go out with a render.
                if (pendingW != 0 && tick == Tick.DRAW) {
                    // A resize is armed. PERFORM IT AT THE TOP OF THIS CALLBACK
                    // and render in the same one — the latch below clears here so
                    // the frame goes out with it.
                    //
                    // That pairing is the whole point. `setBuffersGeometry` frees
                    // the queue's buffers, so between the call and our next
                    // submission the compositor has NOTHING to show: a gap here is
                    // a black frame, not a stale one. Performing it where a render
                    // immediately follows is what keeps the gap under a vsync.
                    //
                    // WHAT IS LEFT IS ACCEPTED. An occasional small glitch still
                    // shows at a step, and the two ways to remove it both cost
                    // frame rate on the box that needs the render scale most: a
                    // fixed-size swapchain with internal scaling measured ~+3 ms
                    // at 540p output and would take the upscale off the display's
                    // free hardware scaler, and putting the drain back on this
                    // path halved the frame rate through a move (median 23 fps
                    // against 40). DECIDED: the glitch is cheaper than either
                    // cure. Do not trade performance for it.
                    if (pendingW != surfaceWidth || pendingH != surfaceHeight) {
                        if (TtpSurface.nativeSetBufferSize(pendingW, pendingH)) {
                            surfaceWidth = pendingW
                            surfaceHeight = pendingH
                            freshFrames = 0
                        } else {
                            // No window, or a driver that will not take the
                            // geometry. `setFixedSize` still gets there, at one
                            // mis-scaled frame per move — and it keeps the drain,
                            // which stops a frame recorded at the old viewport
                            // dequeuing a buffer at the new size. `surfaceChanged`
                            // lands inline from it on the reference box.
                            if (!pendingSent) { Ttp.ttp_display_drain(); pendingSent = true }
                            view.holder.setFixedSize(pendingW, pendingH)
                        }
                    }
                    if (pendingW == surfaceWidth && pendingH == surfaceHeight) {
                        pendingW = 0; pendingH = 0; pendingSent = false
                    }
                }
                if (tick == Tick.DRAW && pendingW == 0 && vsyncCount % vsyncInterval == 0L) {
                    Trace.beginSection("ttp:render")
                    presented = Ttp.ttp_display_frame(pendingDt) != 0
                    Trace.endSection()
                    // RIGHT AFTER THE FRAME THEY DESCRIBE, and only a presented
                    // one: a declined frame left the last picture up, and the last
                    // tags with it. The View draws in this same vsync's traversal.
                    // EVERY presented frame, at every split: a tag moving at a
                    // different rate from its car reads as broken.
                    if (presented) nameTags?.let {
                        // Each sticker's size, only when one moved: C++ hides a
                        // tag by the share of that box covered. Lands next frame.
                        it.reportSizes { slot, w, h, lift -> Ttp.ttp_display_name_tag_size(slot, w, h, lift) }
                        it.show(if (PerfDebug.tagsHidden) 0
                                else Ttp.ttp_display_name_tags_placed(it.tags, it.maxTags))
                    }
                    // Consumed either way: the cosmetic clock advances before
                    // beginFrame can decline, so re-feeding it would double-run
                    // the idle animations on the next call.
                    pendingDt = 0.0
                    // Derived bytes this frame landed — normally the frame right
                    // after a build. The beat is here rather than at the build's
                    // tail because a readback cannot be waited on there without
                    // stalling the build, and a stalled build IS this shell's
                    // lobby latency (`ttp_display.h`).
                    writeReadyBlobs()
                    if (presented) {
                        framesPresented++
                        freshFrames++
                        if (++surfacePresents == SHOWING_PRESENTS) onSurfaceShowing?.invoke(true)
                    }
                    // A Vulkan boot that gets a frame onto the glass clears its
                    // canary — the failure the canary exists for (the EHABI
                    // unwinder hang, VulkanPolicy) happens under the cover,
                    // BEFORE any present.
                    if (presented && vkCanaryArmed) {
                        vkCanaryArmed = false
                        VulkanPolicy.markGood(view.context)
                    }
                    // THE FIRST PAINTED FRAME OF A BUILT SCENE, which is what the
                    // boot cover waits on. All three halves matter and none alone
                    // is it: a present with no scene is the renderer clearing an
                    // empty view, a BUILT scene is not one that has reached the
                    // glass, and on Vulkan a SUBMITTED frame is not one the
                    // compositor can latch — the first frames after a build sit
                    // behind the pipeline-compile storm for over a second, which
                    // read as a black lobby when the cover lifted on submission
                    // alone (ttp_display_settled says when the GPU is actually
                    // through). Fires once per surface. The tvOS shell has
                    // carried the two-half latch since its own boot flash; this
                    // one had only `framesPresented`, which counts the empty
                    // ones too.
                    if (presented && hasScene && !hasPainted
                            && Ttp.ttp_display_settled() != 0) {
                        hasPainted = true
                        Log.i(TAG, "first painted frame of a built scene")
                        onFirstPaint?.invoke()
                    }
                    liftCover(presented)
                }
                // The knob poll and the pacing declaration are inside the SPAN
                // though outside the marker: they are binder traffic on the frame
                // thread at the same rate as the HUD, and a map of the callback
                // that leaves them out has to explain a gap.
                var slowNs = 0L
                if (frameTimeNanos - lastSlowTickNanos >= HUD_TICK_NANOS) {
                    lastSlowTickNanos = frameTimeNanos
                    val tSlow = System.nanoTime()
                    Trace.beginSection("ttp:slowTick")
                    onSlowTick?.invoke()
                    Trace.endSection()
                    PerfDebug.poll(this@DisplayHost)
                    declarePacing()
                    slowNs = System.nanoTime() - tSlow
                }
                // ONE WINDOW, TWO READERS: the readout draws it and the scale
                // rule steers off it. The fold answers both series, so the tick
                // cadence below is all this callback owes either of them.
                // Undrawn, no present is due, so none is late; and frames of a prepared
                // circuit are no measurement of a race.
                if (tick != Tick.DRAW || prepared()) return
                if (tickMs > 0) {
                    // `callback` stops HERE, so the monitor's own fold and
                    // `adaptScale` are outside it — an instrument must not be in
                    // its own measurement. Everything before it is in.
                    PerfMonitor.record(frameTimeNanos / 1_000_000.0, tickMs, presented,
                        cellCount, surfaceWidth, surfaceHeight, trackId,
                        simNs / 1_000_000.0, slowNs / 1_000_000.0,
                        (System.nanoTime() - tCallback) / 1_000_000.0)
                }
                adaptScale(frameTimeNanos)
            }
        }
        frameCallback = cb
        Choreographer.getInstance().postFrameCallback(cb)
    }

    private fun stop() {
        frameCallback?.let { Choreographer.getInstance().removeFrameCallback(it) }
        frameCallback = null
    }

    /** What a tick does with the scene. ADVANCE is the frame's CPU half and no draw. */
    private enum class Tick { DRAW, ADVANCE, NONE }

    /** Each case outranks the ones under it. */
    private fun tick(nowNanos: Long): Tick {
        // 1. A cover whose build has not run: a frame now is the OLD scene with whatever
        //    the caller rebound for the new one.
        if (frozen) return Tick.NONE
        // 2. The next circuit, standing under the board. A surface made since the board
        //    went up (Home and back) draws until it is showing and its scene painted.
        //    Nobody sees those frames, and without one the Vulkan canary never clears.
        if (prepared()) return if (hasPainted && surfacePresents >= SHOWING_PRESENTS) Tick.NONE else Tick.DRAW
        // 3. A held gate needs frames, whatever else is up.
        val board = boardUp()
        if (coverState == CoverState.WAITING || !board && !covered()) { coveredSince = 0L; return Tick.DRAW }
        if (coveredSince == 0L) coveredSince = nowNanos
        // The holds that keep the frozen picture honest: the board has settled, the
        // first paint has happened (it lifts the boot cover), the current scene's
        // frames are through the GPU (`ttp_display_settled`, or the last one queued
        // may sit behind a pipeline compile), the glass holds fresh frames of the
        // current scene and buffer, and no resize is armed — that one pairs with a
        // render, because `setBuffersGeometry` frees the buffer on the glass.
        val settled = hasScene && hasPainted && pendingW == 0 && freshFrames >= FRESH_FRAMES_TO_IDLE
                && nowNanos - coveredSince >= COVER_SETTLE_NANOS && Ttp.ttp_display_settled() != 0
        if (!settled) return Tick.DRAW
        // 4. The results board: opaque, and every way out of it builds a scene, so
        //    there is no next drawn frame to keep the CPU half up for.
        // 5. Any other: see [covered].
        return if (board) Tick.NONE else Tick.ADVANCE
    }

    /**
     * Write out whatever the engine has finished — the blob walk's second half,
     * on the FRAME BEAT rather than at the end of a build.
     *
     * A readback does not complete inside the call that issues it on every
     * backend (`ttp_display.h`), so the build only STAGES its derived bytes and
     * this is where they actually arrive — normally the frame right after a
     * build, on every backend. The shape is shared with the other two shells,
     * because one walk performed three ways is three chances to perform it
     * differently.
     *
     * An idle frame costs the single JNI call that answers no name. `wrote`
     * retires the name and runs whether the write landed or not: a name that is
     * never retired is offered again on every frame for the rest of the run, and
     * a store is a cache — the road out of a failed write is to make the thing
     * again.
     */
    private fun writeReadyBlobs() {
        val store = blobs ?: return
        val name = TtpJson.str(Ttp.ttp_display_blob_ready()) ?: return
        Ttp.ttp_display_blob_export(TtpJson.arg(name))?.let { blob ->
            store.write(name, blob)
            Log.i(TAG, "stored $name (${blob.size / 1024} KiB)")
        }
        Ttp.ttp_display_blob_wrote(TtpJson.arg(name))
    }

    // -- scenes -------------------------------------------------------------

    /**
     * Build a scene. Returns false if the build was refused, which is a real
     * possibility (an unknown track id) and not an assertion.
     */
    fun build(trackId: String, roster: List<RosterSlot>, store: AssetStore): Boolean {
        // TIMED AND MARKED, because this is the longest thing this shell ever does
        // on the main thread and nothing else can see it. `ttp_display_frame`'s
        // profile stops at the frame; a build is not a frame. What it blocks is
        // everything else on the looper, inbound relay frames included — so a
        // phone's tap and the `set_state` confirming it both wait out whatever
        // this number turns out to be (`PartyNet.handleText`).
        val started = System.nanoTime()
        Trace.beginSection("ttp:build")
        return try {
            biome = SceneStaging.build(trackId, roster, this, store, blobs)
            this.trackId = trackId
            hasScene = true
            freshFrames = 0
            // The tags name cars by SLOT, and a build is the one thing that can
            // change what a slot is (a re-roster refuses id changes). Latched here
            // so the frame path never parses JSON.
            nameTags?.setSlots(this.roster)
            // A NEW SCENE VOIDS THE SCALE'S MEASUREMENTS — the same argument as
            // the clear on a scale move, one level up: the windows describe a
            // scene that no longer exists. What a fresh scene is worth (its
            // grace before any step down) is the rule's, not this shell's.
            // The window goes for the reason `ttp_perf.h` names: the lobby
            // attract and a race are different pictures, so a percentile that
            // straddles a build describes neither.
            PerfMonitor.reset()
            Ttp.ttp_display_scale_scene(System.nanoTime() / 1_000_000.0)
            // EVERY BUILD, because a build restarts the scale's grace AND its
            // wait to climb — so a shell rebuilding a scene nothing asked it to
            // rebuild shows up as a scaler that will not settle, and the two are
            // indistinguishable without this line.
            Log.i(TAG, String.format(java.util.Locale.ROOT,
                "scene build -> %s (%.0f ms)", trackId, (System.nanoTime() - started) / 1_000_000.0))
            true
        } catch (e: Exception) {
            // SceneStaging releases the previous scene before a build.
            hasScene = false
            Log.e(TAG, "scene build failed", e)
            false
        } finally {
            Trace.endSection()
        }
    }

    /**
     * The letterboxed cell rectangles, in SURFACE pixels, top-left origin — the
     * only source for where HUD chrome goes.
     *
     * The array is reused across polls rather than allocated: this is read at
     * the HUD's cadence, and eight floats per cell is not worth a
     * garbage-collected object six times a second.
     *
     * EIGHT, not four: each cell answers with its picture rect and then the same
     * cell inset by the TV overscan margin (`ttp_display.h`). The
     * stride is the generated shim's too — `scripts/gen-jni.mjs` declares it —
     * so an array sized on the old one would read cells C++ never wrote.
     */
    private val cellScratch = FloatArray(maxCells * CELL_RECT_STRIDE)

    /**
     * The authored canvas's height on THIS window: 1920 wide by the window's
     * aspect. [CellRect.toAuthored] scales a rect's y and h by it — see
     * [AUTHORED_HEIGHT] for why the 16:9 constant is the wrong one.
     */
    fun authoredHeight(): Float =
        if (view.width > 0 && view.height > 0) AUTHORED_WIDTH * view.height / view.width
        else AUTHORED_HEIGHT

    fun cellRects(): List<CellRect> {
        val n = Ttp.ttp_display_cell_rects(cellScratch, maxCells)
        if (n <= 0) return emptyList()
        return (0 until n).map { i ->
            val o = i * CELL_RECT_STRIDE
            CellRect(
                cellScratch[o], cellScratch[o + 1], cellScratch[o + 2], cellScratch[o + 3],
                cellScratch[o + 4], cellScratch[o + 5], cellScratch[o + 6], cellScratch[o + 7],
            )
        }
    }

    private val spareScratch = FloatArray(4)

    /** The three-player grid's free tile as fractions of the surface; null at any other split. */
    fun spareRect(): Rect? {
        if (Ttp.ttp_display_spare_rect(spareScratch, 1) == 0) return null
        val (x, y, w, h) = spareScratch
        return Rect(x, y, x + w, y + h)
    }

    private val mapScratch = FloatArray(MAP_DOTS * MAP_DOT_STRIDE)

    /**
     * One HUD tick of the minimap into [dots]; true when that moved anything. NOT A
     * READ: it advances where the dots are, so exactly once a tick (`ttp_display.h`).
     */
    fun stepMap(dots: FloatArray): Boolean {
        val n = Ttp.ttp_display_map_step(mapScratch, MAP_DOTS)
        mapScratch.fill(0f, n * MAP_DOT_STRIDE)
        if (mapScratch.contentEquals(dots)) return false
        mapScratch.copyInto(dots)
        return true
    }

    // -- the adaptive render scale -------------------------------------------
    //
    // THE BUFFER IS NOT THE PANEL. `ttp/render_scale.h` decides how big it should
    // be from the frames the panel missed, so the same build holds 60 fps on a
    // weak TV and stays sharp on a strong one. What a shell owes is the BAND and
    // the panel's period, and nothing else — the missed frames, the fastest
    // present, the failed rungs and the clocks are all
    // `ttp/render_scale_controller.h`'s, drained off the same monitor
    // [PerfMonitor] feeds. If you find yourself writing an `if` around a
    // measurement before passing it, it belongs in that header instead.
    //
    // THIS PLATFORM HAS BOTH SIGNALS, and the rule picks. The good one is GPU
    // milliseconds, the only measurement that can see HEADROOM — a vsync plateau
    // looks identical at 10% and 95% load, so without it the rule may only ever
    // step DOWN and a box that is running fine can never climb back. It comes
    // from `ttp_display_gpu_ms`, which is REAL on the Vulkan backend this shell
    // defaults to (the CPU-time trap the web documents is emscripten's). On the
    // GL fallback it is NOT GPU time: the PowerVR driver has no timer query, and
    // the span Filament's fence emulation measures includes the CPU submit.
    // [PerfMonitor] hands it over per frame.
    //
    // IT USED TO KEEP TWO WINDOWS OF ITS OWN, present intervals and GPU
    // milliseconds, with a percentile function of its own that had drifted from
    // the one behind the readout beside it — and it had to, because this shell
    // only fed the monitor while the overlay was up. Both are gone.

    /** Reused, like [cellScratch]: {scale, divisor} back from the poll. */
    private val stepOut = DoubleArray(2)

    /**
     * The panel's OWN present period in milliseconds — one vsync, not one frame.
     *
     * Read live rather than cached: an Android TV box changes HDMI mode under a
     * running app (the manifest declares `screenSize|density|uiMode` in
     * configChanges for exactly that), and a 60 Hz period remembered across a
     * switch into a 120 Hz mode would price every rate decision wrong. Falls
     * back to 60 Hz, which is what the rule assumes for a 0 anyway.
     */
    private fun panelMs(): Double {
        val hz = view.display?.refreshRate ?: 0f
        return if (hz > 1f) 1000.0 / hz else 1000.0 / 60.0
    }

    /**
     * Declare the OPERATING POINT to the readout: the panel's own present period
     * and the divisor we present at. Both are facts only a shell has, and the
     * budget every share on that readout is measured against follows them —
     * without it a paced box reads red forever (`ttp_perf.h`).
     *
     * Re-declared at the HUD's tick because both halves move under a running app:
     * the divisor from the rule or from `debug.ttp.hz`, the period from an HDMI
     * mode change ([panelMs]).
     */
    private fun declarePacing() = Ttp.ttp_perf_pacing(panelMs(), vsyncInterval)

    /**
     * The panel period AS THE RULE MUST SEE IT — one vsync, times the pin.
     *
     * ONE VSYNC IS THE CONTRACT (`ttp_display.h`), because the rule multiplies by
     * the divisor IT chose when it prices a budget. Folding `vsyncInterval` in
     * would therefore double-count the moment the rule picks a divisor of its
     * own: it would pass 16.7 for a 120 Hz panel already running at 2 and then
     * budget 33.4 for a 8.3 ms frame.
     *
     * THE PIN IS THE EXCEPTION, and it is the only one: `debug.ttp.hz` overrides
     * half of a decision the rule made, and the rule cannot see it. Left
     * undeclared, a pinned 30 Hz box would be priced against a 16.7 ms budget and
     * shredded down the ladder to hold a rate nobody asked for. Declared, it says
     * the true thing — this box presents at 30 Hz — and the rule spends the
     * doubled budget on pixels, which is what pinning a rate is FOR
     * (`perf_stats.h`).
     */
    private fun rulePanelMs(): Double = panelMs() * (if (ratePin > 0) ratePin else 1)

    /** The scale in force. 1.0 is the view's own size — this never supersamples. */
    private var renderScale = 1.0

    /** 0 restores the adaptive rule; anything else holds the buffer there. See [PerfDebug]. */
    private var scalePin = 0.0

    /**
     * A buffer resize armed by [applyScale] and performed at the TOP of a later
     * doFrame, with the frame rendered in that same callback — the frame callback
     * carries the why, and [TtpSurface.nativeSetBufferSize] the mechanism.
     *
     * `pendingSent` belongs to the FALLBACK alone: `setFixedSize` may not be
     * issued from the callback that just recorded a frame, and it wants the drain
     * once rather than per tick while it waits for `surfaceChanged`.
     */
    private var pendingW = 0
    private var pendingH = 0
    private var pendingSent = false

    fun pinScale(scale: Double) {
        scalePin = scale
        // Unpinning puts the ADAPTIVE scale back on the buffer, not the pin: the
        // rule's own value is the one it will keep deciding from.
        applyScale(if (scale > 0) scale else renderScale)
        PerfMonitor.reset()
    }

    private fun adaptScale(nowNanos: Long) {
        if (scalePin > 0) return
        // The band is a fact about THIS surface: the ceiling is the panel's own
        // resolution (never above it — a TV app has nothing to gain from
        // supersampling), and 0 is the floor because the LADDER owns the floor.
        // A number there could only narrow the band further, never reach below
        // the bottom rung, and never mean a different picture than it does on
        // the other two shells.
        val viewH = maxOf(1, view.height)
        val moved = Ttp.ttp_display_scale_poll(
            nowNanos / 1_000_000.0,
            0.0, minOf(1.0, MAX_BUFFER_H.toDouble() / viewH), viewH.toDouble(),
            rulePanelMs(),
            stepOut,
        )
        if (moved == 0) return
        val next = stepOut[0]
        val was = vsyncInterval
        ruleDivisor = stepOut[1].toInt()
        // A PINNED RATE IS NOT THE RULE'S TO MOVE. `debug.ttp.hz` holds the
        // divisor, and [rulePanelMs] is what keeps the rule's budget honest
        // about it — so while pinned the answer's rate half is only recorded
        // ([ruleDivisor], for the unpin), never applied.
        if (ratePin == 0 && ruleDivisor != vsyncInterval) {
            applyVsyncInterval(ruleDivisor)
        }
        // WHAT THE RULE ANSWERED, and in RELEASE too, for the reason the readout
        // itself now shows there: the build with R8 is the one worth measuring,
        // and a line that is absent from it explains nothing about the box you
        // are holding. The numbers it was judged on are on the readout's own
        // line, at the same 1 Hz, which is why they are not repeated here.
        Log.i(TAG, String.format(java.util.Locale.ROOT,
            "point %.2f/%d -> %.2f/%d | panel %.1f ms",
            renderScale, was, next, stepOut[1].toInt(), rulePanelMs()))
        if (next == renderScale) return
        renderScale = next
        applyScale(next)
    }

    /**
     * setFixedSize is the whole resize: it changes the BUFFER the surface presents
     * while the view keeps its bounds, and the resulting `surfaceChanged` is what
     * reaches `ttp_display_resize`. Nothing else calls that directly — one owner
     * for the buffer size, or the two disagree.
     */
    private fun applyScale(scale: Double) {
        // HEIGHT FIRST, width derived from the panel's aspect. Rounding the two
        // axes independently lets a truncated scale land off-grid — a pinned
        // 0.667 on a 1080p panel rounded to 1281x720 — while every buffer this
        // band describes is a line count. 720 lines IS 1280 wide; ask for that.
        val h = maxOf(1, Math.round(view.height * scale).toInt())
        // WIDTH ROUNDED DOWN TO A MULTIPLE OF 64, so a two-column split puts
        // every cell's right edge on a 32-pixel boundary. On a Pixel 7's Mali
        // the last 16-pixel column of a cell whose edge is 16- but not
        // 32-aligned came back unshaded on the frame's last pass, a few tiles
        // a frame, all race long (2400x1080 and 1440x648 both; 1920x864 never)
        // — read as black squares against the divider. A 16:9 panel's buffers
        // are multiples of 64 already; a 20:9 one loses up to 63 columns to
        // the composer's scaling, which is under three percent of width.
        val w = maxOf(64, (Math.round(h.toDouble() * view.width / view.height).toInt() / 64) * 64)
        if (w == surfaceWidth && h == surfaceHeight) {
            pendingW = 0; pendingH = 0; pendingSent = false
            return
        }
        // Locale.ROOT: a German box prints "0,80" otherwise, which is the same
        // trap Copy.seconds carries. capture-shots-androidtv.mjs READS THIS LINE:
        // a shot with a move under it is the glitch below, so it re-shoots.
        Log.i(TAG, "render scale -> ${String.format(java.util.Locale.ROOT, "%.2f", scale)} (${w}x$h)")
        // ARMED, NOT PERFORMED, and it must stay that way whichever mechanism
        // does the moving.
        //
        // `adaptScale` calls this at the END of a doFrame, after that tick's
        // frame has already gone. Moving the buffer here leaves the queue
        // reconfigured with nothing submitted until the NEXT callback — and
        // `setBuffersGeometry` frees the old buffers, so what the compositor has
        // to show in that gap is not a stale picture but NO picture. Tried, and
        // it reads as a single BLACK frame at every step. The deferred form
        // performs the move at the TOP of a callback and renders in the same one,
        // so the new buffer is submitted before the gap can be composited.
        pendingW = w
        pendingH = h
        pendingSent = false
        // The window that decided this describes the old buffer.
        PerfMonitor.reset()
    }

    // -- assets --------------------------------------------------------------

    /**
     * Assets provided before a surface existed, replayed once one does.
     *
     * The boot order makes this necessary rather than defensive: the materials are
     * handed over in `boot()`, and `ttp_display_asset` refuses everything while
     * there is no display — but a SurfaceView's `surfaceChanged` does not arrive
     * until the view tree has laid out, which is after `onCreate` returns. Without
     * the queue every `.filamat` is refused at boot and the first scene builds
     * with none of them: `vcolor` fails the build outright, and the rest degrade
     * SILENTLY.
     *
     * A LIST, not a map: the order assets arrive in is the order the renderer
     * wants them, and the materials must land before the first build reads them.
     */
    private val pendingAssets = ArrayList<Pair<String, ByteArray>>()

    /**
     * Hand the renderer one asset's bytes.
     *
     * PREDICATE polarity: 1 is accepted, like every int on this ABI since the
     * polarity zoo was retired (`ttp_abi.h`). Returns true when the bytes were
     * accepted OR queued — a queued asset is not a failure, it is an asset that
     * has not been provided yet.
     */
    fun provideAsset(name: String, bytes: ByteArray): Boolean {
        if (!hasSurface) {
            pendingAssets.add(name to bytes)
            return true
        }
        return Ttp.ttp_display_asset(TtpJson.arg(name), bytes) != 0
    }

    private fun flushPendingAssets() {
        for ((name, bytes) in pendingAssets) {
            if (Ttp.ttp_display_asset(TtpJson.arg(name), bytes) == 0) {
                Log.w(TAG, "ttp_display_asset($name) refused on flush")
            }
        }
        pendingAssets.clear()
    }

    // -- what to draw --------------------------------------------------------

    /** The session whose cars this display draws; 0 between races (an empty track). */
    fun bind(session: Int) {
        // ttp_display_bind spends a hold on a session CHANGE (a hold taken at the
        // old race's finish is not the new field's), and the latch below must
        // agree: a race quit from its pause, or disposed while held, left `held`
        // true here, and the next surface create re-applied it to the lobby's
        // attract race, which then stood still after every trip to Home.
        if (session != boundSession) held = false
        boundSession = session
        Ttp.ttp_display_bind(session)
    }

    /**
     * What [bind] and [hold] last said, because the binding lives in the core
     * `surfaceDestroyed` deletes: a race kept across Home comes back on a fresh
     * core, and without these it draws no cars (or whips the chase camera behind
     * the results glass). Re-applied on every create, like the scale.
     */
    private var boundSession = 0
    private var held = false

    /**
     * The cars that own a split-screen cell, in cell order. Everything else in the
     * field is still drawn — it just has no camera.
     */
    fun setCells(ids: List<EngineId>) {
        val a = JSONArray()
        for (id in ids) a.put(id.boxed())
        Ttp.ttp_display_cells(TtpJson.arg(a.toString()))
        cellCount = ids.size
    }

    /** How many cells the last [setCells] asked for — the perf readout's denominator. */
    var cellCount = 0
        private set

    /** Which cells have a centred card over them — a set bit hides that cell's steer bar. */
    fun cellCards(mask: Int) = Ttp.ttp_display_cell_cards(mask)

    /**
     * Hold the field where it is, with every motion cue zeroed. Two callers: the
     * pause overlay, and the end-of-race fast-forward (which runs the sim to the
     * flag with no rendering, so without a hold the just-finished human's chase
     * camera is seen whipping across the track behind the results glass).
     */
    fun hold(held: Boolean) {
        this.held = held
        Ttp.ttp_display_hold(if (held) 1 else 0)
    }

    /**
     * This process will never build a scene (a harness board on paper), so its
     * Vulkan boot is no verdict on the driver — see [VulkanPolicy.withdrawAttempt].
     * A no-op once a frame has presented or the engine is GL.
     */
    fun noVerdict() {
        if (!vkCanaryArmed) return
        vkCanaryArmed = false
        VulkanPolicy.withdrawAttempt(view.context)
    }

    /**
     * Tear the field down and stop drawing; the static scene stays resident
     * (see ttp_display_release).
     */
    fun release() {
        Ttp.ttp_display_release()
        hasScene = false
        // No scene is coming to lift it.
        if (coverLift != null) dropCover()
        // No scene means no frame will present to clear them.
        nameTags?.show(0)
    }

    fun camera(mode: Int) = Ttp.ttp_display_camera(mode)

    /**
     * The host's Quality choice: the rule lays its ladder out at half the panel
     * rate. Nothing else here changes — the next `ttp_display_scale_poll`
     * answers the move and [adaptScale] paces it like any divisor.
     */
    fun halfRate(on: Boolean) = Ttp.ttp_display_scale_half_rate(if (on) 1 else 0)

    /**
     * Slot i's car id, in the block's slot order — the other half of the HUD
     * readback, and the ONE owner of that mapping (the built scene's roster).
     */
    val roster: List<EngineId>
        get() = TtpJson.arr(Ttp.ttp_display_slot_ids_json()).let { a ->
            (0 until a.length()).mapNotNull { EngineId.from(a.opt(it)) }
        }

    // -- the packed HUD readback --------------------------------------------

    /** One roster slot's HUD values, as `ttp_hud.h` packs them. */
    data class HudSlot(
        val slot: Int,
        val place: Int,
        val lap: Int,
        val totalLaps: Int,
        /** A `TTP_ITEM_*` CODE, not a string. 0 is an empty slot. */
        val item: Int,
        val finished: Boolean,
        /** Null unless the row is TIMED — a forfeit resolved at the flag has none. */
        val finishTime: Double?,
    )

    private var hudLayoutChecked = false

    /**
     * Read the packed HUD block.
     *
     * A READBACK, not a frame: nothing in it changes faster than a place does, so
     * this is polled at [onSlowTick]'s cadence. The block is the display's own
     * scratch, valid until the next call — everything below copies out of it
     * before returning.
     *
     * Only LIVE slots are returned. A slot no live car claims comes back zeroed
     * rather than stale, which is what stops a Grand Prix swapping tracks under
     * the HUD from painting "0th, lap 0".
     */
    fun hud(): List<HudSlot> {
        val buf = Ttp.ttp_display_hud() ?: return emptyList()
        buf.order(ByteOrder.nativeOrder())
        if (buf.capacity() < HUD_HEADER_BYTES) return emptyList()
        val version = buf.getInt(0)
        val count = buf.getInt(4)
        val stride = buf.getInt(8)
        if (!hudLayoutChecked) {
            hudLayoutChecked = true
            // The block carries its own version and stride precisely so a reader
            // can decode without having compiled the struct. Checking them once is
            // what turns a layout change from silently-wrong numbers into a line
            // in the log on the first poll.
            if (version != HUD_BLOCK_VERSION || stride != HUD_SLOT_BYTES) {
                Log.e(TAG, "HUD block is v$version stride $stride, " +
                    "this reader is v$HUD_BLOCK_VERSION stride $HUD_SLOT_BYTES")
            }
        }
        if (version != HUD_BLOCK_VERSION || stride != HUD_SLOT_BYTES) return emptyList()

        val out = ArrayList<HudSlot>(count)
        for (i in 0 until count) {
            val o = HUD_HEADER_BYTES + i * stride
            if (o + stride > buf.capacity()) break
            val flags = buf.getInt(o + 16)
            if (flags and HUD_SLOT_LIVE == 0) continue
            out.add(
                HudSlot(
                    slot = i,
                    place = buf.getInt(o),
                    lap = buf.getInt(o + 4),
                    totalLaps = buf.getInt(o + 8),
                    item = buf.getInt(o + 12),
                    finished = flags and HUD_SLOT_FINISHED != 0,
                    finishTime = if (flags and HUD_SLOT_TIMED != 0) buf.getDouble(o + 24) else null,
                )
            )
        }
        return out
    }
}

/**
 * Floats per cell in `ttp_display_cell_rects`' answer: two rects, four each.
 * NAMED because the array is sized in one place and indexed in another, and a
 * stride that only half-moved would read cells C++ never wrote. The generator
 * declares the same number on the C side (`scripts/gen-jni.mjs`).
 */
private const val CELL_RECT_STRIDE = 8

/**
 * A cell's two rectangles as fractions of the surface, exactly as
 * `ttp_display_cell_rects` wrote them.
 *
 * [x]/[y]/[w]/[h] are the PICTURE — where the renderer drew this cell, and so
 * what anything centred on the cell centres on. [sx]/[sy]/[sw]/[sh] are the same
 * cell inset by the TV overscan margin on all four edges, which is where every
 * chip anchored to a corner goes instead.
 */
data class CellRect(
    val x: Float, val y: Float, val w: Float, val h: Float,
    val sx: Float, val sy: Float, val sw: Float, val sh: Float,
)
