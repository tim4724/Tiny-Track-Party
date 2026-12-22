import Foundation
import QuartzCore
import UIKit

/// The browser's `Display.js` + `Stage.js` frame loop, as one object: the
/// display singleton's lifecycle, the `CAMetalDisplayLink` that drives it, and the
/// handful of latched setters the renderer takes.
///
/// **There is nothing per-frame in here but a `dt`, and that is the point.** The
/// sim and the renderer are the same library, so `ttp_display_frame` reads the
/// bound session's live `Game` in C++ and builds the renderer's input in place.
/// Nothing about a car — pose, speed, steer, which cell it owns — is ever
/// marshalled into Swift and handed back. A steady-state race frame is
/// `ttp_display_frame(dt)`, whatever the coordinator's `onFrame` does (the sim
/// tick and the audio frame), and a packed `cellRects` read. Anything tempted
/// onto that path has to be something that actually CHANGES per frame.
///
/// `ttp_display.h` is a SINGLETON ABI — one surface, one Filament engine per
/// process on every platform we ship — so this class holds no handle. The only
/// state below is what the ABI cannot be asked for: whether a display exists,
/// whether a scene is built, and the latched values, so nothing is pushed twice.
@MainActor
final class DisplayHost {

    // MARK: - Callbacks

    /// Called with this frame's `dt` in SECONDS, **before** `ttp_display_frame`.
    /// The coordinator ticks the sim here, so the frame that follows draws the
    /// state this dt produced rather than the previous one's.
    var onFrame: ((Double) -> Void)?

    /// The ~6 Hz poll (`HUD_TICK_MS`, `Stage.js`). Fires inside the frame
    /// callback and BEFORE the frame draws, which is load-bearing: the card mask
    /// this tick computes has to reach `ttp_display_cell_cards` before the
    /// renderer decides whether to draw a steer bar under it.
    var onSlowTick: (() -> Void)?

    /// Fired ONCE, the first time a built scene actually reaches the panel. The
    /// coordinator re-evaluates the backdrop on it — see `hasPainted`.
    var onFirstPaint: (() -> Void)?

    /// Where derived bytes kept between runs live. Held here, and not only by
    /// the coordinator, because the WRITE half of the blob walk is a frame beat
    /// rather than a build's tail — see `writeReadyBlobs`.
    var blobs: BlobStore?
    private var writingBlob = false

    // MARK: - State the ABI cannot be asked for

    /// Whether `ttp_display_create` has succeeded. A no-display ABI is a
    /// safe no-op everywhere (`ttp_abi.h`), so this is not a guard, it is how
    /// `attach` tells a create from a resize.
    private(set) var isAttached = false

    /// Whether the renderer has a field to draw on the attached display.
    private(set) var hasScene = false

    /// Whether a BUILT scene has ever reached the panel — the web's `sceneReady`
    /// (`main.js`), and the clause `refreshBackdrop` needs so the lobby's photograph
    /// does not lift off a surface with nothing on it yet.
    ///
    /// `hasScene` is the wrong question and answers a different one: it is true
    /// the instant `ttp_display_build` returns, which is before a single pixel of
    /// that track exists. Between those two moments the shell would be fading the
    /// backdrop out over an undrawn Metal layer, which is the boot flash — the
    /// web's own note calls it coming "up from black instead of from the
    /// diorama", and reveals two frames late to avoid it.
    ///
    /// ONE-SHOT, never cleared, exactly as the web's is. A later track change
    /// rebuilds under cover of a surface that is already painted, so re-arming
    /// this would put the photograph back for a frame every time the host picks.
    private(set) var hasPainted = false

    /// The roster the current scene was built from, in SLOT order.
    ///
    /// This is the only mapping from a packed HUD row back to a player: the
    /// block `ttp_display_hud` answers with is indexed by slot and carries no
    /// identity, deliberately (nothing about a car is serialized out of the
    /// wasm). The shell supplied that order at build time, so the shell is what
    /// holds it.
    private(set) var roster: [EngineIdentity] = []

    /// Physical pixels per point — THIS SHELL'S OWN, and no longer told to C++.
    ///
    /// `ttp_display_ui_scale` is gone (see `ttp_display.h`): a UI point needs the
    /// panel's physical size and a viewing distance, and a TV has neither, so
    /// every platform's honest value was just its buffer-resolution ratio. The
    /// renderer's overlay sizes itself off the cell now, and every number
    /// crossing that ABI is in the surface's own physical pixels.
    ///
    /// What survives is one reader: the perf readout reports it as `dpr`, so
    /// the panel names the buffer it is measuring. `cellRects` answers
    /// fractions of the surface now and never touches it.
    ///
    /// **THE BUFFER'S pixels per point, not the PANEL's** — `adoptSurface`
    /// derives it from the drawable every time that moves, and nothing else
    /// assigns it. The two are the same number only while the buffer is the
    /// panel's own resolution; the adaptive render scale is precisely what makes
    /// them differ, and a stored `UIScreen.nativeScale` put the whole HUD at
    /// `renderScale` of its right place the first time the scale shipped.
    ///
    /// So on a 4K box it is 2.0 at the native buffer and 1.5 at the 1620 rung,
    /// which is the web's devicePixelRatio semantics applied to the buffer the
    /// web also steers. **Deliberately NOT capped at 2** — the web's cap is a
    /// hi-DPI-monitor guard and nothing here ever exceeds it anyway.
    private(set) var uiScale: CGFloat = 1

    /// The surface's size in physical pixels, for the perf readout.
    private(set) var surfacePixels: CGSize = .zero

    /// Floats per cell in `ttp_display_cell_rects`' answer: two rects, four each.
    /// Named because the buffer is sized in one place and indexed in another, and
    /// a stride that only half-moved would read cells C++ never wrote.
    private static let cellRectStride = 8

    /// A boot failure worth surfacing. A black screen with a recorded reason
    /// beats an abort on a TV, which is the same call `ttp_display_tvos.mm`
    /// makes when it class-checks the layer.
    private(set) var lastError: String?

    /// The frame-cost readout. Off by default and inert while hidden.
    let perf = PerfMonitor()

    /// The one `MetalSurfaceView` this process has. Created lazily so the C ABI
    /// is not touched before boot, and held HERE rather than by SwiftUI because
    /// Filament takes the layer as its native window (see `MetalSurfaceView`).
    lazy var surface = MetalSurfaceView(host: self)

    // MARK: - Name tags

    /// The protocol manifest's MAX_PLAYERS: one cell per player at most, which
    /// is what the tag view's buffer is sized for.
    private let maxPlayers: Int

    init(maxPlayers: Int) { self.maxPlayers = maxPlayers }

    /// The name tags' view (`NameTags.swift`), a subview of the surface so the
    /// SwiftUI chips stay above it, painted after every PRESENTED frame from the
    /// tags that frame describes. Added on first use, since the surface is lazy too.
    lazy var nameTags: NameTagView = {
        let v = NameTagView(frame: surface.bounds, maxPlayers: maxPlayers)
        surface.addSubview(v)
        return v
    }()

    /// The map panel's dots, for `RacePanel` to place over its map.
    let mapDots = MapDotsView()
    /// One HUD tick of them: 4 floats a dot, at most one per player.
    private lazy var mapStep = [Float](repeating: 0, count: maxPlayers * 4)

    // MARK: - The adaptive render scale

    // THE BUFFER IS NOT THE PANEL. `ttp/render_scale.h` decides how big it
    // should be from what the last window of frames cost. What a shell owes is
    // the MEASUREMENT and the surface's own facts, nothing else; every
    // judgement about those numbers — which signal decides, which way each may
    // move, the holds, the rungs — is the rule's. An `if` around a measurement
    // before passing it belongs in that header instead.
    //
    // BOTH SIGNALS ARE BOUND. The GPU term is real here: the pinned Filament
    // fork takes GPUStartTime/GPUEndTime off the command buffers, and
    // `PerfOverlay.record` feeds `ttp_display_gpu_ms` to the window the rule
    // folds — see that file for why the stock fence timer could not be used.

    /// **THE SECOND WINDOW IS GONE, and it was this platform's oldest special
    /// case.** `ttp_perf_sample` takes a TICK interval ("one tick of the frame
    /// loop, drawn or not"). On the web a late present delays the next rAF, so
    /// ticks and presents are one series; the link fires every vsync
    /// whatever Filament did with the last frame, so here they are two — which is
    /// precisely why the readout carries `fps` AND `hz`. Steering off the
    /// readout's `frame` block was measured doing nothing at all: a flat 16.7 ms
    /// p95 and 4 players left at 40-55 fps with the rule never firing. So this
    /// shell folded its own present series, with its own percentile, which had
    /// drifted from the one behind the very overlay it was drawn beside.
    ///
    /// The fold answers BOTH series now (`perf_stats.h`'s `Readout::present`),
    /// so there is one window again and it is the readout's. What this loop owes
    /// is `perf.record` with an honest `presented` flag, which it already gave.

    /// `-ttpRenderScale <k>` holds the buffer at k x the panel and switches the
    /// rule off — Android's `debug.ttp.scale` twin, and the same two jobs: sweep
    /// a fixed operating point, and PHOTOGRAPH the chrome at a scale the rule
    /// would otherwise have to be provoked into. The second is not optional
    /// polish; a stale `uiScale` put the whole HUD at 3/4 of its right place and
    /// nothing in the suite could see it, because every shot was taken at 1.0.
    ///
    /// The PIN's ceiling is 2, not 1. The RULE never supersamples (a television
    /// app has nothing to gain from it), but a measurement does: above 1 the
    /// box stops holding 60, so the frame rate shows what a frame costs instead
    /// of hiding it behind the panel's cadence.
    private static let scalePin =
        max(0, min(2, UserDefaults.standard.double(forKey: "ttpRenderScale")))

    /// `-ttpFeatures <mask>` ablates renderable groups and road channels — the
    /// `TTP_FEAT_*` bits in `ttp_display.h`, and Android's `debug.ttp.features`
    /// twin. 0 (unset) means "the shipped picture", never "hide everything": a
    /// sweep that dies mid-run must not leave the next launch ablated.
    ///
    /// Re-applied per scene rather than once, for the reason
    /// `debugFeatureMask` re-tags per call: a scene built after the first call
    /// arrives untagged, and an arm that silently stopped ablating reads as
    /// "this feature is free".
    private static let featurePin =
        UInt32(max(0, UserDefaults.standard.integer(forKey: "ttpFeatures")))

    /// `-ttpAntialias <0|1|2>` picks the antialias pass (ttp_display_antialias:
    /// off, FXAA, MSAA cells); 0 takes the offscreen buffers out of the frame
    /// with it — so the arm prices BOTH halves, the buffer's store and
    /// vpresent's read. Absent, this platform passes 2 (MSAA cells);
    /// why sits beside the call in `attach`.
    ///
    /// Presence is `object(forKey:)`, not a sentinel value: the argument domain
    /// holds `0` and "unset" as different things and 0 is a meaningful arm.
    private static let antialiasPin: Int? =
        UserDefaults.standard.object(forKey: "ttpAntialias").map {
            _ in UserDefaults.standard.integer(forKey: "ttpAntialias")
        }

    /// `-ttpTags 0` takes the name tags out: the per-frame read is skipped and
    /// the layers stay hidden, so a bench arm prices them. Android's
    /// `debug.ttp.tags` twin; absent or any other value is the shipped picture.
    private static let tagsOff =
        UserDefaults.standard.object(forKey: "ttpTags").map {
            _ in UserDefaults.standard.integer(forKey: "ttpTags") == 0
        } ?? false

    /// `-ttpDetail lite|full` draws that detail tier instead of this
    /// platform's (full): Android's `debug.ttp.detail` twin, so the box's lite
    /// world can be filmed and priced here. Absent or anything else leaves the
    /// C++'s pick (`ttp_display_detail`).
    private static let detailAsk = UserDefaults.standard.string(forKey: "ttpDetail")

    /// The scale in force. 1.0 is the panel's own resolution, and the only way
    /// past it is the measurement pin above — the RULE's ceiling is 1. Read by
    /// `MetalSurfaceView` when it sizes the drawable.
    private(set) var renderScale: Double = DisplayHost.scalePin > 0 ? DisplayHost.scalePin : 1.0

    /// A scale move armed by `adaptScale`, performed at the top of a later tick.
    private var pendingScaleMove = false
    private var scaleResult = [Double](repeating: 0, count: 2)

    // MARK: - Latched pushes

    private var lastCellsJSON = ""
    private var cellCount = 0
    private var lastCardMask: UInt32 = 0

    /// Materials handed over before the surface existed. `ttp_display_asset`
    /// answers 0 (refused) with no display, and boot order does not guarantee
    /// that the first SwiftUI layout beats `GameCoordinator.boot()`. Every
    /// `.filamat` blob but `vcolor` degrades SILENTLY when missing — no
    /// `voverlay` and the steer bar and dividers simply vanish — so dropping
    /// them on the floor here would be invisible until someone looked at a
    /// screenshot.
    private var pendingAssets: [(String, Data)] = []

    // MARK: - The loop

    private var link: CAMetalDisplayLink?
    /// Runs only to say the panel's nominal period, which the Metal link does not.
    private var panelClock: CADisplayLink?
    fileprivate var panelPeriod: CFTimeInterval = 1.0 / 60
    private var linkProxy: LinkProxy?
    private var lastTimestamp: CFTimeInterval = 0
    private var lastSlowTick: CFTimeInterval = 0
    private var inFrame = false
    private var pendingSize: CGSize?
    /// The panel period and divisor last declared to the readout. See `declarePacing`.
    private var lastPanelMs: Double = 0
    private var lastDivisor = 0

    /// How many vsyncs one rendered frame spans — the divisor half of the
    /// operating point `adaptScale` performs. 1 everywhere but the host's
    /// Quality choice, which asks for every other tick.
    ///
    /// Only the RENDER half is paced: `onFrame` (the sim) still runs every
    /// tick, so steering keeps the panel's cadence and only the picture's
    /// latency doubles — Android's `vsyncInterval` and the web's `_divisor`.
    private var presentDivisor = 1
    private var vsyncCount = 0
    /// The skipped ticks' time, handed to the next drawn frame: the renderer's
    /// clock is cosmetic and would otherwise run at a fraction of real speed.
    private var pendingDt: Double = 0

    /// When a board the scene shows through went up over it (see `setCovered`),
    /// or nil while none is.
    private var coveredSince: CFTimeInterval?
    /// Whether an OPAQUE board is up: the results. Read on every tick and never
    /// latched, so every road that raises or drops one is covered, the screenshot
    /// harness's included.
    var boardUp: () -> Bool = { false }
    private var boardSince: CFTimeInterval?
    /// Whether the cup's next circuit stands built under the board
    /// (`GameCoordinator.prepareNext`). Nothing is bound to it, so it is not drawn.
    var prepared: () -> Bool = { false }
    /// How long a covered scene keeps drawing: past the board's fade-in, and
    /// long enough for a held field's chase rig to close on the parked car,
    /// whose settled frame is what the pause band then shows.
    private static let coverSettleSeconds = 0.5
    /// Frames presented since the last build or resize. A covered scene stops
    /// drawing only once the layer holds `freshFramesToIdle` of the CURRENT
    /// scene, or a band would stand over the old one, or a cleared buffer.
    private var freshFrames = 0
    private static let freshFramesToIdle = 2
    /// Whether the last tick stepped undrawn, so the first drawn one after it
    /// can drop the perf window.
    private var idling = false

    /// `Stage.js`'s clamp, for its reason: a dt of several seconds (the app
    /// resumed, the link stalled) runs the camera damping far past the car, and
    /// a negative one runs it backwards until the scene is off screen.
    private let maxFrameSeconds = 0.05

    /// `HUD_TICK_MS` (`Stage.js`), in seconds. The rate is genuinely the shell's
    /// to pick — `ttp_display_hud` is a struct read with no allocation and
    /// nothing behind it moves faster than a place does — but 160 ms is what the
    /// web has always polled at, and the phones' ITEM push rides the same tick.
    private let slowTickSeconds = 0.160

    // MARK: - Surface lifecycle

    /// Create the display on `layer`, or resize it if one already exists.
    ///
    /// Idempotent on purpose: `MetalSurfaceView` calls this from every layout
    /// pass, so the create/resize split is decided here rather than in the view.
    /// `size` is in PHYSICAL pixels and must already be the layer's
    /// `drawableSize` — Filament reports the layer's own size as the surface
    /// size, so the two disagreeing means the renderer's targets are the wrong
    /// shape for the thing they are presented into.
    func attach(layer: CAMetalLayer, size: CGSize, scale: CGFloat) {
        guard !isAttached else {
            // An output-mode switch moves the panel's scale under a live display;
            // `resize` -> `applyResize` re-derives `uiScale` from the new buffer,
            // so nothing is assigned here. Assigning the PANEL's scale was the
            // HUD-placement bug (see adoptSurface).
            resize(size: size)
            return
        }
        let w = pixelCount(size.width), h = pixelCount(size.height)
        // `Unmanaged.passUnretained(...).toOpaque()` is the whole cast: the ABI
        // takes an opaque `const void*` surface, and the .mm side `__bridge`s it
        // straight back to a `CAMetalLayer*` and class-checks it. The view owns
        // the layer and outlives the display, so nothing here has to be
        // retained — and there is no reinterpret to `UnsafePointer<CChar>`,
        // which is what this call had to spell while the ABI typed its surface
        // as the web's selector.
        guard ttp_display_create(Unmanaged.passUnretained(layer).toOpaque(), w, h) != 0 else {
            lastError = "ttp_display_create failed (\(w)x\(h))"
            return
        }
        isAttached = true
        BootClock.mark("display created")
        adoptSurface(size, fallback: scale)
        // The overscan margin the per-cell HUD hangs inside: the authored
        // `--safe-frac-x/y`, as on the web and Android, and NOT tvOS's own
        // 90 x 60 pt safe area. That one is ~5% a side, the margin theme.css
        // records as shipped and rejected for chrome that reads as floating
        // rather than cornered; the lobby left it for the same reason.
        ttp_display_safe_insets(Float(Tokens.number("safe-frac-x")),
                                Float(Tokens.number("safe-frac-y")))
        // The lobby's window, top right under its chrome, and the ground of the
        // three-player map panel. The renderer keeps both for the life of the display.
        let window = Float(Tokens.pit.number("preview-scale"))
        ttp_display_stage(1 - window, 0, window, window)
        ttp_display_spare_fill(Self.rgb(Tokens.pit.uiRole("paper")))
        flushPendingAssets()
        // Re-push every latched value that arrived before the surface existed.
        // The ABI is a safe no-op with no display (ttp_abi.h), which cuts both
        // ways: a pre-attach `setCells`/`bind` was silently dropped in C++
        // while the latch here recorded it delivered, so nothing ever retried —
        // and a scenario standing a race up at boot rendered a boundless,
        // cell-less overview forever. Same rule as `pendingAssets`, same
        // reason.
        if !lastCellsJSON.isEmpty { ttp_display_cells(lastCellsJSON) }
        if boundSession != 0 { ttp_display_bind(boundSession) }
        if lastCardMask != 0 { ttp_display_cell_cards(lastCardMask) }
        if let mode = lastCamMode { ttp_display_camera(mode) }
        // MSAA CELLS ON THIS PLATFORM (ttp_display_antialias 2): the distant
        // road rim, rails and poles are thinner than a pixel and crawl, which
        // FXAA cannot see, and on this tiler 4x MSAA per cell costs less than
        // FXAA did. The measurements sit beside the switch (ttp_display.h).
        // Android TV keeps it off: its Vulkan path has no cheap MSAA, and the
        // filter costs it a step of render scale.
        //
        // UNCONDITIONAL, not gated on players or rung: what was judged on the
        // television is this, at every rung. The pin still overrides, so
        // `--aa 0|1` measures the other arms without a build.
        ttp_display_antialias(Int32(Self.antialiasPin ?? 2))
        // THE DETAIL TIER, decided in C++ from the platform: full here, the world
        // as authored (the lite tier is the Android TV box's), unless
        // `-ttpDetail` asks. Before the first build, which meshes it.
        print("[ttp] detail tier \(TTP.strOrEmpty(ttp_display_detail(PartyNet.pbPlatform, Self.detailAsk)))")
        applyFeaturePin()
    }

    /// 0xRRGGBB, as the ABI takes a colour.
    private static func rgb(_ color: UIColor) -> UInt32 {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0
        color.getRed(&r, green: &g, blue: &b, alpha: nil)
        return [r, g, b].reduce(0) { $0 << 8 | UInt32(($1 * 255).rounded()) }
    }

    /// The ablation mask, where a scene can be sure to exist. See `featurePin`.
    private func applyFeaturePin() {
        guard Self.featurePin != 0 else { return }
        ttp_display_debug_features(Self.featurePin)
    }

    /// Tell the renderer the surface changed size. The caller sets
    /// `layer.drawableSize` first (the view does).
    ///
    /// **Between frames, never inside one.** `TtpRenderer::resize` drops the
    /// antialias targets (and under FXAA blocks on the driver thread to do it).
    /// A resize asked for from inside the frame callback is deferred to the top
    /// of the next tick rather than run there.
    func resize(size: CGSize) {
        guard isAttached else { return }
        // Latched on the size, not just called politely. `MetalSurfaceView` syncs
        // from every layout pass, and a layout pass is not a resize: without this
        // every SwiftUI update that touches the hierarchy would rebuild the
        // renderer's targets.
        guard size != surfacePixels else { return }
        guard !inFrame else { pendingSize = size; return }
        applyResize(size)
    }

    private func applyResize(_ size: CGSize) {
        adoptSurface(size)
        ttp_display_resize(pixelCount(size.width), pixelCount(size.height))
        freshFrames = 0
        // A new buffer size is a different thing to measure, and the readout
        // carries the size it was measured at — so the window goes with it
        // (ttp_perf.h). Without this an output-mode switch leaves 4K frames
        // folded into a 1080p reading for the next two seconds.
        // AND THIS IS THE ONE THAT MATTERS TO THE SCALE, not the drop the rule
        // already took when it decided. The resize rebuilds the drawable and the
        // renderer's targets, so it can produce a very late present ITSELF. Left in the window it lands in the frames that
        // decide the NEXT step: the rule reads it as the box still being late and
        // steps down again, each step stalling again. Measured as a visible
        // cascade down the ladder in a solo race, which is the whole of "it hangs
        // and keeps dropping resolution".
        perf.reset()
        // No repaint here: only a tick has a picture to draw into, and before the
        // first one the boot cover stands over the surface.
    }

    /// Take a new buffer size, and DERIVE the chrome's scale from it.
    ///
    /// **`uiScale` is buffer pixels per POINT, and it is not the panel's scale.**
    /// The two agree only while the buffer is the panel's own resolution, and the
    /// adaptive render scale is exactly the thing that makes them differ.
    /// `cellRects` used to divide by this, and a stale value put every chrome
    /// element at `renderScale` of its correct position — the HUD walking in
    /// from the corner, which is what a stored copy of `nativeScale` did the
    /// first time this shipped. Its own doc had predicted it: "a different one
    /// is exactly how every label ends up at 1/scale of its cell."
    ///
    /// DERIVED from the two numbers that define it rather than tracked beside
    /// them, so there is nothing to keep in sync. The passed scale is the fallback
    /// for the one moment the view has no box yet — before the first layout, where
    /// `surfacePixels(scale:)` seeds from the screen for the same reason.
    private func adoptSurface(_ size: CGSize, fallback: CGFloat? = nil) {
        surfacePixels = size
        let boxHeight = surface.bounds.height
        if boxHeight > 0, size.height > 0 {
            uiScale = size.height / boxHeight
        } else if let fallback {
            uiScale = fallback
        }
    }

    private func pixelCount(_ v: CGFloat) -> UInt32 {
        UInt32(max(1, min(v.rounded(), CGFloat(UInt32.max))))
    }

    // MARK: - The frame loop

    func start() {
        guard link == nil else { return }
        let proxy = LinkProxy(host: self)
        // THE METAL LINK, not `CADisplayLink` with `nextDrawable`: under that one a
        // light scene, one player, dropped frames and then showed every picture a
        // refresh late for seconds at a time. This one vends the picture with the
        // tick, so none can stand in line.
        let l = CAMetalDisplayLink(metalLayer: surface.metalLayer)
        l.delegate = proxy
        l.isPaused = pausedAt != nil   // the app can go away while it boots
        // `preferredFrameRateRange` is deliberately left at the system default.
        // DO NOT ASK FOR 60: the spike's device round found this exact box
        // driving the TV at 50 Hz in PAL match mode, and a shell that names a
        // rate the panel cannot present just drops every sixth frame.
        //
        // `.common` rather than `.default`, so the loop keeps running while the
        // tvOS focus engine is animating.
        l.add(to: .main, forMode: .common)
        link = l
        let clock = CADisplayLink(target: proxy, selector: #selector(LinkProxy.panelTick(_:)))
        clock.isPaused = l.isPaused
        clock.add(to: .main, forMode: .common)
        panelClock = clock
        linkProxy = proxy
        lastTimestamp = 0
        lastSlowTick = CACurrentMediaTime()
    }

    /// Idle the frame loop while the app is not on screen, and wake it when it
    /// is back.
    ///
    /// **A BACKGROUNDED APP MUST NOT DRIVE METAL**, and this shell did: the link
    /// was started once and ran for the life of the process, straight through
    /// every Menu press. What that cost is a permanently dead surface — Filament's
    /// `beginFrame` paces on a fence from two frames back, the frame in flight
    /// when tvOS took the screen away never completes, and the skipper then
    /// refuses EVERY frame for the rest of the process. Photographed on the
    /// device it reads `0/60 fps, 60 skips`: the link ticking normally, nothing
    /// reaching the panel, and no recovery — starting a race does not help,
    /// because nothing renders again at all.
    ///
    /// Paused rather than invalidated, so the link keeps its target and its
    /// `.common` mode registration; `lastTimestamp` is cleared on the way back so
    /// the first frame after a wake is handed one cadence rather than the whole
    /// time the app spent away.
    func setPaused(_ paused: Bool) {
        link?.isPaused = paused
        panelClock?.isPaused = paused
        if paused {
            // `.inactive` and `.background` both land here: away since the first.
            if pausedAt == nil { pausedAt = CACurrentMediaTime() }
            return
        }
        lastTimestamp = 0
        if let since = pausedAt {
            awaySeconds += CACurrentMediaTime() - since
            pausedAt = nil
        }
    }

    /// The still gate's clock, which stands while the link does: nothing draws then,
    /// and a wait that ran on would lift the cover on the first tick back, off a scene
    /// with no frame of its own yet.
    private var pausedAt: CFTimeInterval?
    private var awaySeconds: CFTimeInterval = 0
    private var gateMs: Double { (CACurrentMediaTime() - awaySeconds) * 1000 }

    /// The pause band, the display's link or a page of the info board is over the
    /// scene. Not the results board, which is opaque and has its own rule
    /// (`boardUp`).
    ///
    /// **A COVERED SCENE DOES NOT DRAW**, the web's hidden-scene idle
    /// (`Stage._hiddenIdle`) for the boards this shell draws over a live
    /// picture. The field is held and the ambient motion behind the wash is not
    /// readable, and a frame costs the GPU the same either way. The loop keeps
    /// ticking UNDRAWN (`ttp_display_advance`), so the first frame drawn when
    /// the cover goes is the one drawing throughout would have shown. Meanwhile
    /// the layer keeps what it last presented. The link keeps ticking: pausing it
    /// is `setPaused`'s, for an app off screen.
    func setCovered(_ on: Bool) {
        coveredSince = on ? CACurrentMediaTime() : nil
    }

    // MARK: - The cover over a scene change

    // A BUILD BLOCKS THE MAIN THREAD, and the new scene's first frames skip while
    // the GPU catches up. So a build that changes the picture runs under a cover:
    // a COPY of the last picture, or flat PAPER. `ttp_display_still_lift` says
    // when the new scene is fit to be seen.

    /// How a cover leaves. FADE: off the new picture, by Core Animation, so a busy
    /// main thread cannot stall it. CUT: in one turn, as a start does.
    enum CoverLift: String { case fade = "FADE", cut = "CUT" }

    private enum CoverState {
        case none
        /// The surface is frozen and the copy waits for the glass to catch up.
        case copying
        /// The picture is up and no build has been asked for yet.
        case raised
        /// The build waits for the picture to be on the glass: a frame drawn under
        /// the cover overtakes the turn that raised it, and the main thread blocks.
        case building
        /// The gate is held: the new scene draws under the picture until it is fit.
        case waiting
        case fading
    }
    private var coverState = CoverState.none
    private var cover: UIView?
    private var coverIsCopy: Bool { cover is UIImageView }
    /// Ticks since `coverState` last moved, and when the cover was asked for.
    private var coverTicks = 0
    private var coverSince: CFTimeInterval = 0
    /// The builds waiting for the cover to be on the glass (`awaitCover`).
    private var coverAwaiters: [CheckedContinuation<Void, Never>] = []

    /// Display ticks for the glass to catch up: the render server is a frame or two
    /// behind. A copy taken at once is a picture from just before the last one shown,
    /// and the scene jumped back as the copy went up. And a frame drawn at once under
    /// a new cover is shown before it: the lobby's picture stood under the race's HUD.
    private static let glassTicks = 3
    /// How long a raised cover waits for a build to be asked for at all. From the
    /// build on the wait is the gate's (`ttp/still_gate.h`).
    private static let raisedSeconds = 3.0

    /// How the cover that holds the glass will leave, nil with none and from the
    /// moment it starts to.
    private(set) var coverLift: CoverLift? {
        didSet { if coverLift != oldValue { onStill?(coverLift) } }
    }
    var onStill: ((CoverLift?) -> Void)?

    /// Put flat paper over the surface, in this turn, ahead of the build that will
    /// replace the scene under it. A cover already up keeps its picture and takes
    /// the new lift.
    func raiseCover(_ lift: CoverLift) {
        if coverState == .none || coverState == .fading {
            let paper = UIView()
            paper.backgroundColor = Tokens.pit.uiRole("paper")
            coverSince = CACurrentMediaTime()
            lay(paper, lift)
            enterCover(.raised)
        }
        coverLift = lift
    }

    /// Cover the build the caller is about to stage, which waits in `awaitCover`.
    /// With no cover up it copies the picture. Where there is none to copy a start
    /// gets paper instead, and any other change builds bare.
    func buildUnderCover(_ lift: CoverLift) {
        switch coverState {
        case .copying, .building:
            break  // the build that was waiting is the one being replaced
        case .raised, .waiting:
            enterCover(.building)
        case .none, .fading:
            if hasScene, hasPainted, coveredSince == nil {
                removeCover()
                coverSince = CACurrentMediaTime()
                enterCover(.copying)
            } else if lift == .cut {
                raiseCover(lift)
                enterCover(.building)
            } else {
                return
            }
        }
        coverLift = lift
    }

    /// Return once the cover is on the glass; at once without one. Until then the
    /// frozen surface IS the picture, and a build would draw over it.
    func awaitCover() async {
        guard coverState == .copying || coverState == .building else { return }
        await withCheckedContinuation { coverAwaiters.append($0) }
    }

    /// Take the cover away with nothing new under it to wait for.
    func dropCover() {
        guard coverState != .none else { return }
        print("[ttp] cover drop")
        removeCover()
        coverLift = nil
        releaseBuilds()
    }

    private func enterCover(_ next: CoverState) {
        coverState = next
        coverTicks = 0
    }

    private func lay(_ picture: UIView, _ lift: CoverLift) {
        removeCover()
        picture.frame = surface.bounds
        picture.isUserInteractionEnabled = false
        surface.addSubview(picture)
        cover = picture
        print("[ttp] cover up \(coverIsCopy ? "COPY" : "PAPER") \(lift.rawValue)")
    }

    private func removeCover() {
        cover?.layer.removeAllAnimations()
        cover?.removeFromSuperview()
        cover = nil
        coverState = .none
    }

    private func releaseBuilds() {
        let waiting = coverAwaiters
        coverAwaiters.removeAll()
        waiting.forEach { $0.resume() }
    }

    /// Every tick: the cover's own clockwork, up to the moment its build may run.
    private func stepCover() {
        switch coverState {
        case .copying where coverTicks >= Self.glassTicks:
            // A COPY OF THE PIXELS, never `snapshotView`: that one stands on the
            // Metal layer's own drawable, which the new scene draws into again two
            // or three frames later, so the copy showed a frame of the new scene
            // before its fade. 20-45 ms on the A10X, at the screen's point size:
            // the copy is up for a fraction of a second.
            let format = UIGraphicsImageRendererFormat()
            format.scale = 1
            format.opaque = true
            let image = UIGraphicsImageRenderer(bounds: surface.bounds, format: format).image { _ in
                _ = surface.drawHierarchy(in: surface.bounds, afterScreenUpdates: false)
            }
            lay(UIImageView(image: image), coverLift ?? .fade)
            enterCover(.building)
        case .building where coverTicks >= Self.glassTicks:
            // THE ONE HOLD. Taken anywhere else it could arm the gate with no build
            // behind it, and only the timeout would lift the cover.
            ttp_display_still_hold(gateMs)
            enterCover(.waiting)
            releaseBuilds()
        case .raised where CACurrentMediaTime() - coverSince > Self.raisedSeconds:
            dropCover()
        default:
            break
        }
    }

    /// Every tick while the gate is held: lift the cover once the new scene is fit
    /// to be seen, or the wait has timed out.
    private func liftCover(presented: Bool) {
        guard coverState == .waiting, let c = cover,
              ttp_display_still_lift(presented ? 1 : 0, gateMs) != 0 else { return }
        let fit = presented && ttp_display_settled() != 0
        print(String(format: "[ttp] cover lift %@ %@ after %.0f ms", coverIsCopy ? "COPY" : "PAPER",
                     fit ? "gate" : "timeout", (CACurrentMediaTime() - coverSince) * 1000))
        if coverLift == .cut {
            removeCover()
            coverLift = nil
            return
        }
        enterCover(.fading)
        coverLift = nil
        UIView.animate(withDuration: ttp_display_still_fade_ms() / 1000, delay: 0, options: [.curveEaseInOut],
                       animations: { c.alpha = 0 },
                       completion: { [weak self] _ in
                           guard let self, self.cover === c else { return }
                           self.removeCover()
                       })
    }

    /// Whether what went up at `since` hides a picture that may stop. Three holds
    /// keep it honest: the cover has settled (`coverSettleSeconds`), the first
    /// paint has happened (it lifts the boot cover), and the layer holds fresh
    /// frames of the current scene.
    private func idles(under since: CFTimeInterval?, _ now: CFTimeInterval) -> Bool {
        guard let since, hasPainted else { return false }
        return freshFrames >= Self.freshFramesToIdle && now - since >= Self.coverSettleSeconds
    }

    fileprivate func step(_ update: CAMetalDisplayLink.Update) {
        let timestamp = update.targetTimestamp - panelPeriod
        inFrame = true
        defer { inFrame = false }

        // A resize that arrived mid-frame, applied where it is safe: at the top
        // of a tick, with no frame in flight. The render scale's own move takes
        // the same seat and OUTRANKS a pending layout size, because it recomputes
        // from the view's current box: honouring both would resize twice in one
        // tick to land on the number the second one already carried.
        if pendingScaleMove {
            pendingScaleMove = false
            pendingSize = nil
            applyResize(surface.resyncDrawable())
        } else if let size = pendingSize {
            pendingSize = nil
            applyResize(size)
        }

        // `panelPeriod` is this display's real cadence (0.02 on
        // a 50 Hz TV), and it is the honest answer for the first tick, which
        // nothing precedes. After that the dt is the ELAPSED time between
        // presents, because a dropped vsync must not slow the RACE down: the
        // period would report one interval while two went by, and the sim this
        // dt feeds is what the phones are steering.
        let elapsed = lastTimestamp > 0 ? timestamp - lastTimestamp : panelPeriod
        lastTimestamp = timestamp
        let dt = min(max(elapsed, 0), maxFrameSeconds)
        declarePacing()
        // Before anything this tick runs can move the cover: a tick that raised
        // one is not a tick it stood for.
        coverTicks += 1

        onFrame?(dt)

        // Quantised to frame boundaries, exactly like the web's guard: the first
        // frame whose elapsed time EXCEEDS the window. "~6 Hz" is a consequence
        // of that, not a target — at 50 Hz it slips to 180 ms, and nothing here
        // depends on the difference.
        if timestamp - lastSlowTick > slowTickSeconds {
            lastSlowTick = timestamp
            onSlowTick?()
        }

        stepCover()
        boardSince = boardUp() ? boardSince ?? timestamp : nil

        // During asynchronous staging the old roster may no longer match the
        // live session. Keep the last picture and its tags together until the
        // new field presents. An absent field gives no pacing information.
        guard hasScene else {
            pendingDt = 0
            writeReadyBlobs()
            // A build that failed never brings its scene: the gate's timeout.
            liftCover(presented: false)
            return
        }

        // WHAT MAY SKIP THE DRAW, in this order. None of it feeds what a drawn
        // frame feeds (no present, no tags, no perf sample, no scale poll), so the
        // rule never reads the gap as frames.
        //
        // 1. A cover whose build has not started. A frame drawn now is the OLD
        //    scene with whatever the caller rebound for the new one (the next
        //    demo's cars on the old track).
        if coverState == .copying || coverState == .raised || coverState == .building {
            pendingDt = 0
            writeReadyBlobs()
            return
        }
        // 2. The next circuit, standing under the board. The board itself hides a
        //    surface that has drawn; one that has been resized since draws until
        //    it holds frames again.
        let prepared = self.prepared()
        // 3. A held gate needs frames whatever else is up, so it falls through.
        // 4. A settled opaque board: every way out of it rebuilds the scene, so
        //    the frame's CPU half has nobody to prepare for either.
        // 5. A settled see-through one: the CPU half alone (see `setCovered`).
        if coverState != .waiting {
            let covered = idles(under: coveredSince, timestamp)
            if covered || idles(under: boardSince, timestamp)
                || (prepared && freshFrames >= Self.freshFramesToIdle) {
                idling = true
                pendingDt = 0
                if covered && boardSince == nil { _ = ttp_display_advance(dt) }
                writeReadyBlobs()
                return
            }
        }
        if idling {
            // Back in view: the window holds the frames from before the cover.
            idling = false
            perf.reset()
        }

        // 0 IS A LEGITIMATE FRAME SKIP, not an error. Off emscripten the
        // renderer keeps Filament's pacing verdict: `beginFrame` returning false
        // means the surface still holds a frame the compositor has not shown.
        // The web ignores it because rAF already paces. A shell that logs,
        // retries or reinitialises on 0 will thrash.
        //
        // It is also the ONLY thing here that knows what the television showed.
        // The link ticks at the panel's rate whether or not a frame was drawn,
        // so a readout counting ticks reads a flat 60 straight through a skip
        // storm — the failure `TtpRendererFrame.cpp`'s pacing note describes for
        // rAF, arrived at by a different road. Hence the verdict goes to the
        // monitor rather than the floor.
        //
        // Every `presentDivisor`th tick only (see there); a tick that is not
        // ours to draw is not a present, and its time goes to the next one.
        vsyncCount += 1
        pendingDt += dt
        var presented = false
        if vsyncCount % presentDivisor == 0 && surface.metalLayer.hand(update.drawable) {
            presented = ttp_display_frame(pendingDt) != 0
            pendingDt = 0
            if presented { freshFrames += 1 } else { surface.metalLayer.takeBack() }

            // Derived bytes this frame landed — normally the frame right after a
            // build. The beat is here rather than at the build's tail because a
            // readback cannot be waited on there without stalling the build, and
            // on one backend cannot be waited on at all (`ttp_display.h`).
            writeReadyBlobs()
        }

        // The first painted frame OF A BUILT SCENE, which is what the backdrop
        // and the boot cover wait on. All three halves matter: a present with no
        // scene is the renderer clearing an empty view, and a SUBMITTED frame is
        // not one on the glass — the first frames after a build queue behind the
        // pipeline compiles, and a cover lifted on submission uncovered seconds
        // of an empty dark surface under the lobby on a cold install.
        // `ttp_display_settled` says when the GPU is actually through.
        liftCover(presented: presented)
        if presented && hasScene && !hasPainted && ttp_display_settled() != 0 {
            hasPainted = true
            onFirstPaint?()
        }

        // Nobody sees the prepared circuit, and it is no measurement of a race.
        if prepared { return }

        // RIGHT AFTER THE FRAME THEY DESCRIBE, and only a presented one: a
        // declined frame left the last picture up, and the last tags with it.
        // EVERY presented frame, at every split: a tag moving at a different rate
        // from its car reads as broken.
        if presented {
            let tags = nameTags
            // Each sticker's size, only when one moved: C++ hides a tag by the
            // share of that box covered. Lands next frame.
            tags.reportSizes { slot, w, h, lift in ttp_display_name_tag_size(Int32(slot), w, h, lift) }
            let n = Self.tagsOff ? 0 : tags.tags.withUnsafeMutableBufferPointer {
                Int(ttp_display_name_tags_placed($0.baseAddress, Int32(tags.maxTags)))
            }
            tags.show(n)
        }

        perf.record(now: timestamp, interval: elapsed, presented: presented,
                    cells: cellCount, pixels: surfacePixels, dpr: uiScale)

        adaptScale(timestamp)
    }

    /// Ask for the operating point, and arm the move.
    ///
    /// EVERYTHING HERE IS A FACT ABOUT THIS SURFACE. The two that look like
    /// choices are not: the ceiling is 1.0 because a television app has nothing
    /// to gain from supersampling its own panel, and the floor is 0 because THE
    /// LADDER OWNS THE FLOOR — a number here could only narrow the band, never
    /// reach below the bottom rung, and never mean a different picture than it
    /// does on the other two shells.
    ///
    /// BOTH HALVES ARE PERFORMED: the divisor moves on the host's Quality
    /// choice, and it arrives as an ordinary point.
    private func adaptScale(_ timestamp: CFTimeInterval) {
        guard Self.scalePin == 0, isAttached else { return }
        // Use the panel's nominal period, as in declarePacing.
        let moved = ttp_display_scale_poll(timestamp * 1000,
                                           0, 1, surface.baseLines,
                                           panelPeriod * 1000, &scaleResult)
        guard moved != 0 else { return }
        // WHAT THE RULE ANSWERED, and in RELEASE: a `racing` scenario logs no
        // readout at all, so without this there is no way to watch the scale
        // through a REAL race — which is exactly the path whose defects the bench
        // never showed. The numbers it was judged on are on the readout line.
        print(String(format: "[ttp] point %.3f/%d -> %.3f/%d | panel %.1f ms",
                     renderScale, presentDivisor, scaleResult[0], Int(scaleResult[1]), panelPeriod * 1000))
        // The rate half takes effect from the next tick, and the readout is
        // told at once (declarePacing) so no run of frames is priced at a
        // cadence nobody was aiming at.
        presentDivisor = max(1, min(4, Int(scaleResult[1])))
        declarePacing()
        guard scaleResult[0] != renderScale else { return }
        renderScale = scaleResult[0]
        // ARMED HERE, PERFORMED AT THE TOP OF THE NEXT TICK. This runs from
        // inside the frame callback, and `TtpRenderer::resize` destroys the scene
        // target — which `flushAndWait`s, blocking on the Metal driver thread —
        // so the same deferral a mid-frame layout resize takes applies to this.
        pendingScaleMove = true
    }

    /// Tell the readout what this loop is AIMING AT: ONE VSYNC of this panel,
    /// and the divisor `adaptScale` is pacing at.
    ///
    /// The period is a fact only the shell has, and undeclared the fold assumes
    /// 60 Hz — so the 50 Hz PAL match mode `start()` describes is scored against
    /// a budget the box can never meet and reads amber however idle it is. The
    /// divisor is 1 unless the host chose Quality, and a paced tick that does not
    /// draw is a chosen cadence, not a skip.
    ///
    /// THE CLOCK'S `duration` AND NOT the `elapsed` above, which is the wrong number for
    /// this question: `duration` is the panel's NOMINAL period and holds still
    /// through a stall, where the actual frame duration can come back a multiple
    /// of it — and a budget that grows every time the box struggles hides
    /// exactly the drops this is here to show. Undershooting is
    /// harmless in the other direction (the fold's bar never tightens past
    /// 60 Hz), so nominal is the safe end to be wrong on.
    ///
    /// Declared from the tick because that is the first moment the answer exists
    /// — `duration` is undefined until the link has fired — and re-declared when
    /// it MOVES, which is an output-mode switch.
    private func declarePacing() {
        let ms = panelPeriod * 1000
        guard ms > 0, ms != lastPanelMs || presentDivisor != lastDivisor else { return }
        lastPanelMs = ms
        lastDivisor = presentDivisor
        ttp_perf_pacing(ms, Int32(presentDivisor))
    }

    /// The host's Quality choice: the rule lays its ladder out at half the panel
    /// rate, and the next `adaptScale` paces the answer like any other point.
    func halfRate(_ on: Bool) { ttp_display_scale_half_rate(on ? 1 : 0) }

    // MARK: - Assets

    /// Hand the renderer a named asset's bytes (materials, GLBs, textures).
    ///
    /// Returns a plain Swift `Bool` rather than the ABI's int, so no call site
    /// has to spell a polarity at all — `ttp_display_asset` answers 1 for
    /// accepted, like every other int on this ABI.
    ///
    /// Lookups on the far side are exact-name (`mAssets.find(name)`): no path
    /// resolution, no extension inference, no fallback. A texture's name is
    /// literally the URI authored inside the GLB, e.g. `Textures/colormap.png`.
    @discardableResult
    func provideAsset(_ name: String, _ bytes: Data) -> Bool {
        guard isAttached else {
            pendingAssets.append((name, bytes))
            return true   // accepted, not yet provided — see `pendingAssets`
        }
        return TTP.withBytes(bytes) { ptr, len in ttp_display_asset(name, ptr, len) } != 0
    }

    /// `provideAsset`, throwing.
    ///
    /// The staging sequence wants a failure to STOP it rather than be counted:
    /// every `.filamat` blob but `vcolor` degrades SILENTLY when absent (no
    /// `vpresent` and the cells fall back to Filament's own post chain; no
    /// `voverlay` and the steer bar and cell dividers simply vanish), so a
    /// missing one has to be loud at the point it is missing. The web's
    /// `if (res.ok)` skip is exactly the pattern not to copy here.
    func provide(_ name: String, _ bytes: Data) throws {
        guard provideAsset(name, bytes) else { throw AssetFailure.rejected(name) }
    }

    enum AssetFailure: Error, CustomStringConvertible {
        case rejected(String)
        var description: String {
            switch self {
            case .rejected(let name): return "ttp_display_asset(\(name)) was rejected"
            }
        }
    }

    /// Write out whatever the engine has finished — the blob walk's second half,
    /// on the FRAME BEAT rather than at the end of a build.
    ///
    /// A readback does not complete inside the call that issues it on every
    /// backend (`ttp_display.h`), so the build only STAGES its derived bytes and
    /// this is where they actually arrive — normally the frame right after a
    /// build, on every backend. The shape is shared with the other two shells,
    /// because one walk performed three ways is three chances to perform it
    /// differently.
    ///
    /// An idle frame costs the single call that answers no name. `wrote`
    /// retires the name and runs whether the write landed or not: a name that
    /// is never retired is offered again on every frame for the rest of the run,
    /// and a store is a cache — the road out of a failed write is to make the
    /// thing again.
    private func writeReadyBlobs() {
        guard !writingBlob, let blobs, let name = TTP.str(ttp_display_blob_ready()) else { return }
        var outLen: UInt32 = 0
        guard let p = ttp_display_blob_export(name, &outLen), outLen > 0 else {
            ttp_display_blob_wrote(name)
            return
        }
        // Copy the engine's scratch before yielding. The same name stays
        // ready until the write finishes, so keep just one write in flight.
        let bytes = Data(bytes: p, count: Int(outLen))
        writingBlob = true
        Task { @MainActor in
            await blobs.write(name, bytes)
            ttp_display_blob_wrote(name)
            writingBlob = false
        }
    }

    /// Told by the staging sequence once `ttp_display_build` has accepted.
    ///
    /// It exists because there is no ABI to ask "is a scene built": the builder
    /// is the only thing that knows, and the HUD maps its packed rows back onto
    /// players by the roster's SLOT ORDER, which is likewise established here and
    /// nowhere else.
    func sceneBuilt(rosterIds: [EngineIdentity], biome: String) {
        hasScene = true
        // The board over a prepared circuit hides the frames the layer holds, and
        // the race it launches is built again.
        if !prepared() { freshFrames = 0 }
        roster = rosterIds
        // The tags name cars by SLOT, and a build is the one thing that can
        // change what a slot is (a re-roster refuses id changes).
        nameTags.setSlots(rosterIds)
        biomeName = biome
        // THE SCENE CLOCK THE SCALE RULE IS HANDED, stamped where a scene
        // actually becomes true. `SceneStaging` calls `ttp_display_build` itself
        // and then reports here. Left unstamped this reported the PROCESS
        // UPTIME as the scene's age (30971 s into a fresh race), which is a
        // measurement the rule is entitled to trust.
        //
        // The window goes for the reason `applyResize` drops it: the lobby
        // attract and a race are different pictures, and a percentile that
        // straddles the two describes neither. The cost-model observation is
        // DROPPED rather than carried — a fit whose two points come from two
        // scenes measures a slope belonging to neither.
        perf.reset()
        ttp_display_scale_scene(CACurrentMediaTime() * 1000)
        applyFeaturePin()
    }

    /// The biome the current scene RESOLVED to — the track's cup, or the
    /// override. Kept because the race HUD's boost accent needs it by name and
    /// the staging sequence is the only thing that ever knew which one won.
    private(set) var biomeName = ""

    private func flushPendingAssets() {
        let queued = pendingAssets
        pendingAssets = []
        for (name, bytes) in queued {
            if !provideAsset(name, bytes) { lastError = "ttp_display_asset(\(name)) failed" }
        }
    }

    // MARK: - The scene

    /// Tear the field down and stop drawing; the static scene stays resident
    /// (see ttp_display_release), so the next build of this track is cheap.
    func release(replacing: Bool = false) {
        ttp_display_release()
        hasScene = false
        // Only a replacement has a next frame to update the tags.
        if !replacing { nameTags.show(0) }
    }

    // MARK: - What to draw

    /// The session whose cars this display draws. 0 = none (an empty track,
    /// which is what the lobby's preview is before the attract race starts).
    /// Held so `attach` can re-push a bind that predated the surface.
    private var boundSession: Int32 = 0

    func bind(session: Int32) {
        boundSession = session
        ttp_display_bind(session)
    }

    /// The cars that own a split-screen cell, in cell order. Everything else in
    /// the field is still drawn, it just has no camera; an empty list means the
    /// single overview camera fills the surface.
    func setCells(_ ids: [EngineIdentity]) {
        // Hand-joined rather than run through `TTP.json`, because an identity is
        // a JSON SCALAR: re-encoding a seat through `JSONSerialization` would
        // turn the number 3 into the string "3", and those are two different
        // players to `ttp::parse_scalar_id`.
        let json = "[" + ids.map(\.json).joined(separator: ",") + "]"
        cellCount = ids.count
        // Latched: which cars own cells changes on a seat edit, not per frame.
        guard json != lastCellsJSON else { return }
        lastCellsJSON = json
        ttp_display_cells(json)
    }

    /// The last camera mode asked for, so `attach` can re-push one that predated
    /// the surface. See `camera(_:)` — of everything the shell pushes, this is
    /// the only ONE-SHOT, which is why losing it is permanent.
    private var lastCamMode: Int32?

    /// Camera mode for a surface with no cells. Takes the ABI's own
    /// `TTP_CAM_*` constants rather than a Swift enum
    /// mirroring them, because a mirror is a second table nothing pins.
    ///
    /// LATCHED, for exactly the reason `setCells` and `bind` are: pushed with no
    /// display the ABI is a safe no-op, so a pre-attach call is dropped in C++
    /// while the caller believes it landed. The others are re-pushed on every
    /// roster edit and so repair themselves; this one is pushed ONCE, by
    /// `boot()`, whose async work races SwiftUI's first layout pass — win that
    /// race and the mode is gone for the life of the app, leaving the ABI
    /// default `TTP_CAM_STILL`: the fitted iso overview HELD MOTIONLESS, which
    /// reads as a correct render of a track rather than as a bug.
    func camera(_ mode: Int32) {
        lastCamMode = mode
        ttp_display_camera(mode)
    }

    /// Which cells have a centred card over them — bit i for cell i, in the
    /// order `setCells` named. A set bit hides that cell's steer bar, which is
    /// what the player who FINISHED or dropped should see: they are not
    /// steering, and the card is the cell's message.
    ///
    /// **Push this before the frame draws.** A mask that lands afterwards leaves
    /// the bar visible under a fresh card for one frame. Calling it from
    /// `onSlowTick` or `onFrame` is inside that guarantee.
    func cellCards(mask: UInt32) {
        guard mask != lastCardMask else { return }
        lastCardMask = mask
        ttp_display_cell_cards(mask)
    }

    /// Hold the field at rest while paused.
    func hold(_ held: Bool) { ttp_display_hold(held ? 1 : 0) }

    // MARK: - Readback

    /// Where the split-screen cells are, in POINTS, top-left origin, in cell
    /// order — the renderer's OWN split, read back rather than scored a second
    /// time here. TWO rects each: the picture, and what a television that
    /// overscans leaves of it (`ttp_display_safe_insets`).
    ///
    /// **These are the LETTERBOXED rects** (`cellRectTopLeft`, capped at
    /// `CELL_MAX_ASPECT` and centred as one piece), not a raw tiling of the
    /// surface. Place all chrome from them and it cannot disagree with where the
    /// camera rendered; place it from anything else — a grid computed here, the
    /// view's own bounds divided by the cell count — and it lands where the
    /// picture is not. (The renderer's own steer bar drew off the raw grid until
    /// 2026-07-29: every bar sat a fifth of a cell off, under a car that was not
    /// there, and the 2-player STACKED layout is past the cap in ordinary play.)
    ///
    /// The ABI answers FRACTIONS of the surface, so these are multiplied by the
    /// view's own size in POINTS — never by anything the adaptive render scale
    /// moves. `uiScale` used to divide here, and a stale one put the whole HUD
    /// at 3/4 of its right place with nothing in the suite able to see it; there
    /// is no second value left to go stale.
    func cellRects(count: Int) -> [(picture: CGRect, safe: CGRect)] {
        guard count > 0 else { return [] }
        // The VIEW's own bounds, which are points and do not move with the
        // buffer — `adoptSurface` reads the same `surface.bounds` to derive
        // `uiScale` for the readout.
        let vw = surface.bounds.width
        let vh = surface.bounds.height
        guard vw > 0, vh > 0 else { return [] }
        // EIGHT floats a cell: the picture rect and then the same cell inset by
        // the TV overscan margin. Both, because both are
        // used — chrome anchored to an EDGE goes in the safe one, a card centred
        // on the PICTURE goes in the other, and they arrive together so they
        // cannot describe different cells.
        var packed = [Float](repeating: 0, count: count * Self.cellRectStride)
        let got = packed.withUnsafeMutableBufferPointer { buf in
            Int(ttp_display_cell_rects(buf.baseAddress, Int32(count)))
        }
        // Spelled out with explicit types and a plain loop: the same expression
        // written as a `map` of four divisions is past the type checker's budget
        // and fails to compile with "unable to type-check in reasonable time".
        let n: Int = max(0, min(got, count))
        var rects: [(picture: CGRect, safe: CGRect)] = []
        rects.reserveCapacity(n)
        for i in 0..<n {
            let o = i * Self.cellRectStride
            let x = CGFloat(packed[o + 0]) * vw
            let y = CGFloat(packed[o + 1]) * vh
            let w = CGFloat(packed[o + 2]) * vw
            let h = CGFloat(packed[o + 3]) * vh
            let sx = CGFloat(packed[o + 4]) * vw
            let sy = CGFloat(packed[o + 5]) * vh
            let sw2 = CGFloat(packed[o + 6]) * vw
            let sh2 = CGFloat(packed[o + 7]) * vh
            rects.append((picture: CGRect(x: x, y: y, width: w, height: h),
                          safe: CGRect(x: sx, y: sy, width: sw2, height: sh2)))
        }
        return rects
    }

    /// The free tile of a three-player grid in POINTS, `cellRects`' units, or nil
    /// when the grid has none.
    func spareRect() -> CGRect? {
        var r = [Float](repeating: 0, count: 4)
        guard ttp_display_spare_rect(&r, 1) == 1 else { return nil }
        let vw = surface.bounds.width, vh = surface.bounds.height
        return CGRect(x: CGFloat(r[0]) * vw, y: CGFloat(r[1]) * vh,
                      width: CGFloat(r[2]) * vw, height: CGFloat(r[3]) * vh)
    }

    /// Move the map panel's dots by one HUD tick. NOT A READ: the engine keeps
    /// where each dot was, so this runs once a tick and nowhere else.
    func stepMap() {
        let n = Int(ttp_display_map_step(&mapStep, Int32(maxPlayers)))
        mapDots.show(mapStep, n)
    }

    /// What the HUD says, per roster slot: the six values the shell used to pull
    /// out of `ttp_snapshot_json` by parsing an entire race state and discarding
    /// all of it but these.
    ///
    /// **A READ, not a frame.** Nothing in the HUD has changed per frame since
    /// the steer bar moved into the renderer, so this is polled from
    /// `onSlowTick`.
    ///
    /// Slots no live car claims are SKIPPED rather than returned as zeroes, so a
    /// Grand Prix swapping tracks underneath the HUD leaves each cell's chrome
    /// alone instead of painting it "0th, lap 0".
    func hud() -> [HudSlot] {
        guard let block = ttp_display_hud() else { return [] }
        let head = block.pointee
        // A version mismatch means a stale static library, not a bad frame. An
        // empty HUD and one recorded reason beats a crash six times a second.
        guard head.version == UInt32(TTP_HUD_BLOCK_VERSION) else {
            lastError = "HUD block v\(head.version), expected v\(TTP_HUD_BLOCK_VERSION)"
            return []
        }
        // Walk by the block's OWN `stride`, never by `MemoryLayout<TtpHudSlot>`:
        // the field is carried precisely so a reader survives a slot growing at
        // the end, and anything MOVING a field bumps the version above.
        let slotStride = Int(head.stride)
        // `ttp_hud_slots` is a static inline over the block pointer, so it is
        // nullable to Swift even though it never returns null for a block we
        // just checked. A zero-slot block is the legitimate empty case and is
        // already covered by the loop bound.
        guard let slots = ttp_hud_slots(block) else { return [] }
        let base = UnsafeRawPointer(slots)
        var out: [HudSlot] = []
        out.reserveCapacity(Int(head.slotCount))
        for i in 0..<Int(head.slotCount) {
            let s = base.load(fromByteOffset: i * slotStride, as: TtpHudSlot.self)
            guard s.flags & UInt32(TTP_HUD_SLOT_LIVE) != 0 else { continue }
            out.append(HudSlot(slot: i, raw: s))
        }
        return out
    }

    /// One roster slot's HUD values, as the packed block spells them. The C
    /// struct is the source (`ttp_hud.h`); this only names the fields a Swift
    /// caller wants and keeps the `finishTime` null distinction, because a car
    /// can be finished with no recorded time (a forfeit resolved at the flag)
    /// and the card prints an empty string for that rather than "0.0s".
    struct HudSlot: Identifiable {
        /// Index into the roster handed to `ttp_display_build`. There is no car
        /// id in the block: slot i is the car the shell itself named i.
        let slot: Int
        let place: Int
        let lap: Int
        let totalLaps: Int
        /// A `TTP_ITEM_*` CODE, not a string. `TTP_ITEM_NONE` while the slot is
        /// empty and once the car has finished.
        let item: Int32
        let flags: UInt32
        let finishTime: Double?

        var id: Int { slot }
        var finished: Bool { flags & UInt32(TTP_HUD_SLOT_FINISHED) != 0 }

        init(slot: Int, raw: TtpHudSlot) {
            self.slot = slot
            self.place = Int(raw.place)
            self.lap = Int(raw.lap)
            self.totalLaps = Int(raw.totalLaps)
            self.item = raw.item
            self.flags = raw.flags
            self.finishTime = raw.flags & UInt32(TTP_HUD_SLOT_TIMED) != 0 ? raw.finishTime : nil
        }
    }
}

/// `CADisplayLink` retains its target, so the link cannot be the host's own
/// selector without pinning the display alive forever. This holds the host
/// weakly and is thrown away with the link.
@MainActor
private final class LinkProxy: NSObject, @MainActor CAMetalDisplayLinkDelegate {
    weak var host: DisplayHost?
    init(host: DisplayHost) { self.host = host }
    func metalDisplayLink(_ link: CAMetalDisplayLink, needsUpdate update: CAMetalDisplayLink.Update) { host?.step(update) }
    @objc func panelTick(_ clock: CADisplayLink) { host?.panelPeriod = clock.duration }
}
