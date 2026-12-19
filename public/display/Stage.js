// Stage — the TV screen. Owns the canvas the native renderer draws into, the
// DOM HUD floating over it, and the frame loop that drives both.
//
// It does NOT own the 3D world. Cars, track, cameras, split-screen cells and
// every cosmetic that moves live in C++ (native/libttp-runtime/), which
// reads the sim directly. So there is no scene graph here, no per-car pose
// push, no camera math: a frame is `display.frame(dt)` plus the DOM writes that
// place this frame's labels.
//
// What the Stage tracks per car is only what the HUD needs — the cell it owns,
// its livery colour, its place/lap/item chips — plus the roster order the
// renderer baked its models and liveries in. Even WHERE a cell is comes from
// C++ (display.cellRects): this file used to score the split-screen grid a
// second time, and the two copies had already drifted once.
//
// The renderer draws the steer bars and the dividers between cameras.
// When the map fills the fourth cell, its DOM layer draws both dividers
// over the whole grid so the opaque map cannot cover half of either one.
import { paintSpare } from './racePanels.js';
import { ordinal } from '../shared/format.js';
import { cssHex, loadBiomes } from '../shared/biomes.js';
import { CAM, Display, RECT_STRIDE, TAG_STRIDE, assetCache } from './render/Display.js';
import { PerfHud } from './render/PerfHud.js';
import { FrameClock, PresentPacer } from './presentPacer.js';
import { ITEM_IDS } from './engine/contract.js';
import { CP_PLATFORM } from './NativeSessionModel.js';
import { loadItemIcons, CAR_BODY_COLORS } from '../shared/itemIcons.js';

// Labels are the vocabulary, shouted — derived, not re-typed.
const ITEM_LABELS = Object.fromEntries(ITEM_IDS.map((id) => [id, id.toUpperCase()]));
// The item chips' artwork — one shared SVG file per item id
// (/assets/items/<id>.svg, see shared/itemIcons.js), fetched once and INLINED
// so two CSS custom properties reach inside: the boost chevrons stroke
// --icon-accent (the biome's boost accent, set on the overlay in setTrack) and
// the monster cab fills --icon-car (the body tone of the car model this cell
// drives, set in addCar — the 2D echo of the in-race graft, which stands the
// player's own body on the kit chassis). Loaded alongside the renderer at boot.
const ITEM_ICONS = {};
// The roulette reel cycles the ROLL-TABLE order — deliberately (ITEM_IDS is
// the one vocabulary, and the reel landing on the real item depends on every
// id having an icon; a missing entry would flash an empty chip).
const ITEM_KEYS = [...ITEM_IDS];

// The renderer's per-cell mask, one layer down: which cells drop the STEER BAR.
// Under either centred card. The FINISHED cell because the race is over for
// them; the reconnect cell because the bar reports a phone that is gone — it
// would freeze on the last tilt it heard and read as live input — and because
// the card sits on top of it in a split cell. The DOM chrome in _loop hides
// LESS: only the FINISHED card owns its cell (place and lap go), while the
// reconnect QR leaves the HUD reporting a car that is still in the race.
const cellDropsSteerBar = (c) => !!(c.finished || c.reconnecting);

// A unitless `:root` token as a number, or null when the stylesheet that
// declares it did not load. NULL RATHER THAN A DEFAULT: the one fallback for a
// missing safe inset is the C++ side's, and a second one spelled here would be
// a second place to change it. The caller skips the push instead.
function cssFraction(name) {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name);
  const v = Number.parseFloat(raw);
  return Number.isFinite(v) ? v : null;
}

// The band the drawing buffer lives in, in lines, whatever the screen is.
//
// A frame's cost is close to linear in fragments (see native/renderer/CLAUDE.md:
// the road ribbon and the ambient cloud are fill, and split-screen draws the
// scene once per cell), and the devices this runs on are three orders of
// magnitude apart — an M1 Max draws a 4-cell race at 4K in 7.5 ms, and the TV
// browsers this game is FOR are the weakest GPUs it will ever see. No single
// number serves both: capped at the floor a good screen reads as pixelated,
// capped at the ceiling the weak TV has four times the fill it can afford.
//
// So the number is DECIDED, per device, from what its frames actually cost —
// _adaptScale below, over the rule in native/libttp-runtime/ttp/render_scale.h.
// This is only the CEILING it may move under, and it is 4K because past that
// nobody is sitting close enough. THE FLOOR IS NOT HERE: render_scale.h's rungs
// are line counts and its bottom rung is the softest picture this game will
// show, so that decision lives in one place for every shell instead of being a
// fraction that meant 360 lines on one surface and 720 on another.
//
// Lines, not pixel counts: height is the axis every display shares, so an
// ultrawide keeps its full width rather than being letterboxed into a budget.
// The HUD follows the grid in surface fractions (see _cellRects), so the
// number of pixels in the picture doesn't change the layout.
//
// An explicit ?dpr= is a caller naming a buffer scale and BYPASSES the whole
// mechanism — that is how the trailer renders a true 4K master, and how a fixed
// resolution is pinned for an A/B.
// A name tag's bottom edge stands this many of its own em above the point C++
// projected (the tail hangs in the gap). The paint's transform and the size
// reported to C++ (_measureNameTags) both read it, so the two cannot drift.
const TAG_LIFT_EM = 0.4;
const TAG_SHIFT_LIMIT = 0.28; // fraction of the badge width either side of the pointer
// The same fallback on the car and in its driver's HUD.
const tagName = c => c.name || 'Racer';

// Project the wrapper and skew only its badge. The pointer stays on the
// car, and the hidden sizing probe measures the same markup as a live tag.
function makeNameTag() {
  const tag = document.createElement('div');
  tag.className = 'name-tag';
  const badge = document.createElement('span');
  badge.className = 'driver-badge';
  tag.appendChild(badge);
  return { tag, badge };
}

// Two cars abreast can put one badge over the other's colour dot. Share
// the overlap between them, keeping each pointer fixed above its own car.
// The projected sizes are cached, so this takes no layout reads.
function spaceNameTags(tags, count) {
  for (let i = 0; i < count; i++) {
    const a = tags[i];
    for (let j = i + 1; j < count; j++) {
      const b = tags[j];
      if (a.cell !== b.cell) break; // the renderer groups tags by camera
      const dy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (dy <= 0) continue;
      const dx = b.x - a.x;
      const overlap = (a.width + b.width) / 2 + (a.bottom - a.top) * .2 - Math.abs(dx);
      if (overlap <= 0) continue;
      const push = Math.sign(dx) * Math.min(overlap / 2, dy, Math.abs(dx) / 2);
      a.shift -= push;
      b.shift += push;
    }
    // Keep the tail underneath the badge, even in a three-car pack.
    const shift = Math.round(Math.max(a.minShift, Math.min(a.maxShift, a.shift)) / a.scale);
    if (shift !== a.lastShift) {
      a.badge.style.translate = shift ? shift + 'px' : '';
      a.lastShift = shift;
    }
  }
}

export const MAX_BUFFER_H = 2160;
// How many drawn frames of the CURRENT scene the canvas must hold before a
// hidden scene may stop drawing (see _hiddenIdle).
const FRESH_FRAMES = 2;
// How long a scene under a full-screen frost board keeps drawing before it
// idles (see _hiddenIdle): long enough for a held field's chase rig to close on
// the parked car, whose settled frame is what the frost then shows.
const COVER_SETTLE_MS = 500;

// The most `?supersample=` may ask for. A ceiling on the debug ceiling: this is
// the one path allowed past MAX_BUFFER_H, and a fat-fingered 30 in a URL is a
// buffer allocation that takes the tab down rather than a slow frame.
const MAX_SUPERSAMPLE = 8;

// …and it ARMS this long after boot, rather than applying from the first frame.
//
// THE LOAD MUST ARRIVE AFTER THE PANEL PERIOD IS KNOWN, or the demo lands
// exactly on the one case the fallback cannot see. `presentBaseline` learns the
// device's own FASTEST present and only ever lowers it, so a page that is
// heavy from frame one has a median equal to its p95, reads as a perfectly
// steady cadence however slow it is, and never adapts — render_scale.h says so at the
// fallback, and names cheap screens (a welcome board, a lobby) as where an
// honest period gets learned. Measured here before this existed: 4200x2700 at
// 1.5 fps, floor learned as 642 ms, ratio 1.09, no step, forever.
//
// So the scene runs at the ordinary ceiling first — which is the real boot
// sequence, where a welcome board precedes a race — and the load lands on a
// rule that knows what this panel can do.
const SUPERSAMPLE_ARM_MS = 3000;

// NOTHING IS REMEMBERED ACROSS SESSIONS, on purpose. Persisting the learned
// scale looks like free value — a weak TV would skip the seconds it spends
// adapting in race one — but one bad session (a thermal blip, a cold shader
// cache, a heavy tab at boot) would then carry into every later one.
// Re-learning costs a few seconds per session and self-corrects.

// The race loop's SLOW TICK: everything on that loop which is not the frame
// itself runs off this one guard — the HUD paint, the phones' ITEM push, and the
// finish check that triggers the fast-forward to results. Exported because the
// gallery harness (display/TestHarness.js) paints the same HUD and had its own
// copy of the number.
//
// 160 ms is quoted everywhere in this tree as "~6 Hz", and it is worth writing
// down why that is true and where it stops being true. The guard is tested
// inside rAF, so firing is quantised to frame boundaries: the first frame whose
// elapsed time EXCEEDS 160 ms. At 24/30/60/90/120/144 fps that lands on 166.7 ms
// — exactly 6.00 Hz at every one of them, because 160 sits just under a whole
// number of frames in each case. At 50 Hz (PAL) it does not: 160 is an exact
// multiple of 20 ms and the comparison is strict, so it slips to the 9th frame,
// 180 ms, 5.56 Hz. Nothing depends on the difference; it is here so the next
// person to read "6 Hz" in a header can tell it is a consequence, not a target.
//
// The value itself is inherited — it predates the native port entirely (it is in
// the game's first commit) and has never been re-derived for any of the three
// jobs above. It is defensible for all three: nothing in the HUD changes faster
// than a place does, the ITEM message is per-owner and sent only on change, and
// the finish check is a safety net behind the 'finish' event. But it was picked
// for none of them, so treat it as a budget to revisit, not a constant to
// preserve.
export const HUD_TICK_MS = 160;
const NO_CELLS = Object.freeze([]);

export class Stage {
  constructor(container, colors, params) {
    // Concept car names replace the GLBs at matching car indices. Empty entries keep the originals.
    this._conceptCars = params.get('cars')?.split(',') ?? [];
    this.container = container;
    this.colors = colors || ['#e6492d'];
    this.cars = new Map();   // id -> { name, colorIndex, cell DOM, place/lap state }
    this._order = NO_CELLS;  // replace on seat edits so _syncCells can compare by identity
    this._running = false;
    this._suspended = false;
    this._framePending = false;
    this._frameCallback = (t) => {
      this._framePending = false;
      this._loop(t);
    };
    this._last = 0;
    this._timeScale = 1;
    this._fixedDt = 0;       // >0: ignore the rAF clock entirely (see setFixedStep)
    this._clock = new FrameClock();   // rAF deltas to scene steps (see _loop)
    this._undrawn = false;   // step everything but the draw (see setUndrawn)
    this._paced = false;     // fixed steps at the wall's speed (see setFixedStep)
    this._paceMs = 0;
    this._winding = false;   // inside fastForward
    // Draw with the renderer's own clock stopped: the chase rigs, the dust and
    // the clouds hold while the viewer's camera still flies. The landmark
    // gallery's paused race is a still of the moment, not a camera easing in on it.
    this.frozen = false;
    this._freshFrames = 0;   // frames drawn since the last build or resize (see _hiddenIdle)
    this._dimSince = null;   // when #scene last went transparent, and its fade-out's length
    this._dimFadeMs = 0;
    this._covers = new Set(); // the full-screen boards over the scene right now (see setCovered)
    this._coveredSince = null; // when the first of them went up
    this._hiddenIdling = false;
    this._clockMs = 0;       // the frame clock: dt summed, handed to onFrame
    this._track = null;
    this.builtMs = -Infinity; // when the last full build returned (performance.now())
    this._biome = 'grass';   // resolved from the track's cup, or forced by biomeOverride
    this.display = null;     // set by boot()
    this.biomeOverride = null;
    this.orbit = false;      // lobby/gallery turntable
    this.coverage = false;   // the lobby: cuts between shots of the attract race (wins over orbit)
    // Judging aid: force the single whole-track overview camera even with a full
    // grid of cars racing, so a track's SHADOWS can be looked at without four
    // close-up chase cells in the way.
    this.soloCam = false;
    // The trailer's overview (?cam=follow): no cells either, and the one camera
    // follows the lead battle from outside the circuit (CAM.FOLLOW — the rig is C++'s).
    this.followCam = false;
    this.showDividers = true;   // ?dividers=0
    // ?hud=0, the trailer's clean chase shot (scripts/trailer/clip.mjs lists what
    // goes): the cells draw no HUD, the renderer's steer bars included — pushed
    // like the dividers.
    this.showHud = true;
    // Opt-in resolution cap (?dpr=0.5). A gallery preview iframe lays out at full
    // logical size, so at full DPR every card allocates a screen-sized drawing
    // buffer to show a ~500px thumbnail — and the gallery shows a grid of them.
    // The gallery passes dpr=0.5 and strips it from the card's "open" link, so a
    // real tab stays full-res. Guarded > 0: dpr=0 would allocate a 1×1 buffer.
    // Headless automation (E2E) gets its own, far harder cap for a different
    // reason: there the scene rasterizes through SwiftShader, where the CPU IS
    // the fill rate and cost is linear in pixels. 0.25 puts a 1280x720 display
    // on a 320x180 buffer (split cells 160x90), which is 1/16th the fragments.
    //
    // 0.25 is the measured KNEE, not a guess. cup-series, the heaviest spec
    // (4 chained tracks, split-screen), two runs each:
    //   dpr 1     78.0 s   (and 1.3 m before the shadow bake was skipped too)
    //   dpr 0.5   56.7 / 45.9 s
    //   dpr 0.25  41.7 / 41.9 s   <- here
    //   dpr 0.125 40.5 / 43.7 s   <- no further gain, so no reason to take on
    //                                degenerate-viewport risk for it
    // Below the knee the remaining time is not rasterization at all: it is the
    // wasm compile, the GLB fetches, scene build, the sim and Playwright's own
    // waits. Nothing is lost at 0.25 — the suite asserts DOM and engine state,
    // never pixels (it has no screenshot comparisons), and every render path
    // still executes at a sane resolution. An explicit ?dpr= still wins, so the
    // gallery's 0.5 and a manual override behave exactly as before.
    //
    // An explicit scale is a REQUEST, not a cap: it wins over devicePixelRatio
    // and over MAX_BUFFER_H alike (the gallery asks for half a card, the trailer
    // asks for two). Everything else lands on the automatic path in _sizeCanvas,
    // which is where the height cap is applied — it depends on the container's
    // size, so it cannot be resolved once here and has to be recomputed on every
    // resize.
    const automation = this._automation =
        typeof navigator !== 'undefined' && !!navigator.webdriver;
    const dprCap = parseFloat(params.get('dpr'));
    this._dprRequest = Number.isFinite(dprCap) && dprCap > 0 ? dprCap : null;
    this._autoCap = automation ? 0.25 : 2;
    // DEBUG: ?supersample=N raises the band's CEILING to N x the layout size,
    // above the panel's own resolution and past MAX_BUFFER_H.
    //
    // It exists because the mechanism is otherwise unwatchable on a good
    // machine: the rule only steps down when frames genuinely cost too much, and
    // four cells at a laptop's own resolution do not. Every other way of
    // provoking it lies to something — a fabricated GPU cost, a fake panel
    // period — and a rule whose whole contract is "hand over measurements, not
    // opinions" is not worth demonstrating on invented ones. This makes the
    // frames ACTUALLY expensive (at 3 it is nine times the fill), so everything
    // downstream is real: real cost, real missed frames, real resize. Where it
    // settles is the honest answer to "what rung does this machine hold four
    // cells at".
    //
    // The three terms it overrides are each deliberate — the panel's own
    // resolution (this never supersamples), the 2x cap, and MAX_BUFFER_H — so
    // this is the one place allowed past them, and only ever from a URL nobody
    // reaches by accident.
    //
    // NOT UNDER AUTOMATION, whatever the URL says: the E2E cap exists to keep
    // the suite fast, and a stray parameter must not be able to hand it a
    // 20-megapixel buffer per cell.
    const ss = parseFloat(params.get('supersample'));
    this._superSample = !automation && Number.isFinite(ss) && ss > 0
        ? Math.min(ss, MAX_SUPERSAMPLE) : 0;
    // ?detail=lite|full: the detail tier this platform does not ship, to film
    // and price it in a browser (ttp_display_detail); null keeps the web's.
    this._detailAsk = params.get('detail');
    this._superArmed = false;
    this._superReached = false;
    this._dpr = 1;           // real value comes from the _sizeCanvas below
    this._band = {};         // scratch shared by the resize and frame polls
    // THE OPERATING POINT THIS SIDE PERFORMS — the buffer scale it sized and the
    // cadence it paced. Not a second opinion about what to do: everything the
    // decision is MADE from (the missed frames, the fastest present, the failed
    // rungs, the clocks) lives in ttp/render_scale_controller.h and
    // folds off the same monitor `perf` feeds. This is the record of the answer.
    //
    // Infinity rather than a number, so the band's ceiling is the only place
    // that knows what "as sharp as this screen allows" means (_sizeCanvas clamps
    // it before the first frame, and the rule adopts the same ceiling on its
    // first poll).
    this._autoScale = Infinity;
    // `_divisor` is "present every Nth vsync" and is the other half of the
    // point — 1 at the panel's own rate, 2 only on the host's Quality choice.
    // Which callbacks that is, is `_pacer`'s — by time off the stamps, never
    // by counting callbacks (presentPacer.js).
    //
    // The SIM still ticks on every callback: only the picture is paced, so
    // steering keeps the display's full cadence and what doubles is picture
    // latency, not input latency. (The Android shell paces the same way, for the
    // same reason — see its vsyncInterval.)
    this._divisor = 1;
    this._pacer = new PresentPacer();
    this._pendingDt = 0;
    this._canvas = document.createElement('canvas');
    this._canvas.id = 'scene-canvas';
    this._canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%';
    // FIRST child: the HUD overlays are later siblings and paint over it.
    container.insertBefore(this._canvas, container.firstChild);
    // Frame-cost readout, OFF until asked for — `?perf=1` here, "P" at any
    // point, or window.__perf.show(). Hiding stops the DRAWING; whether it keeps
    // MEASURING is the next line's business. BEFORE the first _sizeCanvas, which
    // is the one place that tells it the scale the buffer was sized at — a
    // resize is not guaranteed to follow boot, so a HUD built after it would
    // report that scale as 1 for the whole session.
    this.perf = new PerfHud(this._canvas);
    if (params.get('perf') === '1') this.perf.show();
    // The scale is decided from the perf HUD's own measurements, so it has to
    // keep measuring with the panel hidden — which is the ordinary state.
    if (this._dprRequest == null && !automation) this.perf.instrument(true);
    // The operating point the readout judges against, declared at boot and again
    // whenever either half moves (_adaptScale). Nothing is known about the panel
    // yet, which ttp_perf.h reads as "assume 60".
    this._pacedMs = 0;
    this._pacedDivisor = this._divisor;
    this.perf.pacing(this._pacedMs, this._pacedDivisor);
    this._sizeCanvas();
    this._initOverlay();
    this._free = null;       // free-cam state, once enableUserCamera() runs
    this._pushedCells = null;
    this._hudDirty = true;   // cell ownership, surface or card changed
    this._camMode = null;
    this._cardMask = null;   // last pushed "a card owns this cell" bitmask
    this._divPushed = null;  // last divider owner
    this._hudPushed = null;  // last pushed steer-bar toggle
    window.addEventListener('resize', () => this._onWindowResize());
  }

  // Boot the native renderer onto our canvas. Fatal on failure: there is no
  // second renderer to fall back to.
  async boot({ materials, models }) {
    // Warm the shared loader while the renderer starts. setTrack joins this
    // request or retries a miss. An unavailable icon must not block the scene.
    loadItemIcons().catch(() => {});
    const [display, packs] = await Promise.all([Display.create(this._canvas, materials), models]);
    this._assets = assetCache(packs);
    this.display = display;
    this.detail = this.display.detail(CP_PLATFORM, this._detailAsk);
    // While renderer assets are still arriving, ttp_display_create may have
    // already received the buffer's dimensions. Until display is set, _onResize drops
    // its half of a resize for exactly as long. A window change landing in there
    // moves the canvas and leaves the viewport short, which draws the picture at
    // the BOTTOM of a taller buffer (GL's origin) under a bar of the black clear.
    // It does not heal: the only other caller of _onResize is _adaptScale, and a
    // machine sitting at the band's ceiling never steps. NEW GAME is the change
    // most likely to land here — its click carries the fullscreen unlock, and
    // the transition is slow enough to reach mid-boot. A no-op when they agree.
    this.display.resize(this._canvas.width, this._canvas.height);
    // The TV overscan margin the HUD gets placed inside, read from the ONE place
    // it is authored (theme.css's :root) rather than spelled again here. Sticky
    // in C++, so it belongs beside the boot resize and not in _onResize.
    const safeX = cssFraction('--safe-frac-x'), safeY = cssFraction('--safe-frac-y');
    if (safeX != null && safeY != null) this.display.safeInsets(safeX, safeY);
    // The scene-change crossfade's length is the TV shells' too (ttp/still_gate.h).
    document.documentElement.style.setProperty('--still-fade', `${this.display.stillFadeMs()}ms`);
    // The other half of the automation budget (see the DPR cap in the ctor):
    // drop the per-track shadow bake. Must be set before any setTrack, since
    // the map is baked into the scene at build time.
    if (this._automation) this.display.shadows(false);
    return this.display;
  }

  // The band the adaptive scale may move in, for THIS container at THIS moment.
  // A function of the box, so it is asked for rather than stored: the same tab
  // moved to a 4K screen, or a preview card that grows, moves both ends.
  //
  // THERE IS NO FLOOR HERE ANY MORE. render_scale.h's rungs are LINE COUNTS and
  // its bottom rung is the floor, so the softest picture this game will show is
  // one number in one place instead of a fraction that meant something different
  // on every window size. `min: 0` is "narrow me no further".
  //
  // The ceiling still collapses the band where it should: under the automation
  // cap or a preview card's half scale, min === max and nothing adapts, which is
  // exactly right — those are not budgets to be renegotiated.
  _scaleBand() {
    const ch = Math.max(1, this.container.clientHeight);
    const band = this._band;
    band.baseLines = ch;
    if (this._superArmed) {
      // Held AT the debug ceiling until the point has been there once
      // (`_superReached`, latched in _pollScale); released after, so the rescue
      // this exists to show is not fought by its own floor.
      band.min = this._superReached ? 0 : this._superSample;
      band.max = this._superSample;
    } else {
      band.min = 0;
      band.max = Math.min(window.devicePixelRatio || 1, this._autoCap, MAX_BUFFER_H / ch);
    }
    return band;
  }

  // NO PANEL PERIOD TO DECLARE. There is no reliable web API for refresh rate,
  // so this shell passes 0 and the rule learns one off the tick series — see
  // RenderScaleController::panelMs, and `scalePanelMs()` for reading it back.
  // The two TV shells have a real answer and pass it.

  // Size the drawing buffer to the container, and pick the scale it is sized by.
  // The scale is resolved HERE rather than at construction because the band is a
  // function of the box, and _onResize already runs on every change to it.
  _sizeCanvas() {
    const cw = Math.max(1, this.container.clientWidth);
    const ch = Math.max(1, this.container.clientHeight);
    if (this._dprRequest != null) {
      this._dpr = this._dprRequest;
    } else {
      const band = this._scaleBand();
      this._dpr = this._autoScale = Math.min(Math.max(this._autoScale, band.min), band.max);
    }
    const w = Math.max(1, Math.round(cw * this._dpr));
    const h = Math.max(1, Math.round(ch * this._dpr));
    this._canvas.width = w;
    this._canvas.height = h;
    // The readout reports the scale its PIXELS were rendered at, which is this
    // one and not devicePixelRatio — they differ under ?dpr= and under every
    // adaptive step. Written here because this is the only place it is decided.
    this.perf.dpr = this._dpr;
    return { w, h };
  }

  // Name the buffer scale on a standing stage, as ?dpr= does at load, or hand
  // it back to the adaptive rule with null (the landmark gallery's Res).
  setScale(dpr) {
    this._dprRequest = dpr > 0 ? dpr : null;
    if (this._dprRequest == null && !this._automation) this.perf.instrument(true);
    this._onResize();
  }

  // The drawing buffer's height in lines: where the render scale stands.
  get bufferLines() { return this._canvas.height; }
  // The track the scene was last asked to build (setTrack), or null.
  get track() { return this._track; }

  // THE PAGE WAS RESIZED UNDER US — a drag, fullscreen in or out, DevTools —
  // as opposed to _onResize performing a size the rule chose.
  //
  // Two things the rule needs to hear first, both C++'s to act on. That the
  // stall about to follow is the resize's (scaleResized): judged, it stepped a
  // Mac a rung down on every fullscreen toggle. And the new band, BEFORE the
  // buffer is sized: the rule answers a band change at once with the same
  // PICTURE on the new surface, and asking after sizing would reallocate twice
  // — once at the old scale, which on the new height is another picture.
  _onWindowResize() {
    if (this.display && this._dprRequest == null && !this._automation) {
      const t = performance.now();
      this.display.scaleResized(t);
      this._pollScale(t);
    }
    this._onResize();
  }

  _onResize() {
    const { w, h } = this._sizeCanvas();
    if (this.display) this.display.resize(w, h);
    this._hudDirty = true;
    this._freshFrames = 0;   // the reallocated buffer holds no frame at all
    // DROP THE WINDOW, every time — this is the one place the buffer changes
    // size, and the readout is LABELLED with the size it was measured at. Held,
    // a line reads "960x540" over percentiles half of which were drawn at
    // 1280x720.
    this.perf.reset();
    // The resize reallocated (and cleared) the drawing buffer. A running loop
    // repaints on the next rAF, but a preview idled by pauseAfterFrame would stay
    // blank forever (frozen cards have no play button) — repaint one frame, re-idle.
    if (!this._running) { this.start(); this.pauseAfterFrame(); }
  }

  _initOverlay() {
    const o = document.createElement('div');
    o.className = 'race-labels';
    o.style.cssText = 'position:fixed;inset:0;pointer-events:none;';
    this.container.appendChild(o);
    this.overlay = o;
    this._spare = document.createElement('div');
    this._spare.className = 'race-spare';
    this._spare.style.setProperty('--map-tick', HUD_TICK_MS + 'ms');
    this._updateSpare = null;
    this._spareDirty = false;
    this._spare.hidden = true;
    o.appendChild(this._spare);
    // Chips and centred cards paint above the moving tags.
    this._tagLayer = document.createElement('div');
    o.appendChild(this._tagLayer);
    this._tags = [];         // pooled .name-tag elements, reused in paint order
    this._tagsShown = 0;
    // What each slot's sticker was last measured as (`name|w×h`), so C++ is told
    // its size only when the name or the surface changes. The font may still be
    // loading at the first measure, so a loaded font re-measures everything.
    this._tagSized = [];
    document.fonts?.ready.then(() => { this._tagSized = []; this._hudDirty = true; });
  }

  // ---- track ----------------------------------------------------------------

  // Build (or rebuild) the scene for `track`. Async, unlike the three.js one it
  // replaces: the renderer needs its GLB bytes before it can bake a car into a
  // slot, so callers that hold a still over the swap (the lobby crossfade) await
  // this.
  async setTrack(track) {
    this._prepared = null;
    this._track = track;
    // Which biome this track wears. The RULES are C++ (a track resolves through
    // its cup, an unmapped cup falls back to grass); the only thing decided here
    // is that the ?biome= inspector override, which is a URL, beats them.
    const b = await loadBiomes();
    this._biome = this.biomeOverride || b.forTrack(track.id);
    try {
      Object.assign(ITEM_ICONS, await loadItemIcons());
    } catch (error) {
      console.warn('[stage] item artwork unavailable, retrying on the next track', error);
    }
    // The boost chip wears the biome's own accent (green on Playroom, blue on
    // Snow) so the HUD reads as the same item the deck does. This is the ONE
    // colour of the palette that crosses back, because the chip is DOM: every
    // other boost surface is drawn by the renderer from the same one recipe.
    this.overlay.style.setProperty('--icon-accent', cssHex(b.boostIcon(this._biome)));
    return this._rebuild();
  }

  // The biome this track is being drawn in.
  biome() { return this._biome; }

  // Draw every scene from here on as the ASSET GALLERY: flat pads, one per
  // biome (ttp_display_showcase). The gallery is the only caller.
  //
  // Takes effect at the next build, so a caller flipping it on a live scene
  // asks for one — the same contract as biomeOverride. Held here and pushed in
  // _rebuild rather than pushed now, because the gallery sets it at module
  // scope, before boot() has a display to latch it on.
  showcase(on) { this._showcase = on !== false; }

  // Which categories the gallery places (GalleryCat bits, default all). Same
  // hold-and-push contract as showcase(): a filter chip changes the bake.
  galleryMask(mask) { this._galleryMask = mask >>> 0; }

  // The roster the renderer bakes models and liveries into, in SLOT order: cars
  // that own a cell first, in cell order, then the rest of the field. Every
  // frame then finds a car's slot by its id, so this order only has to be
  // stable within one build, not to mean anything to the sim.
  //
  // A slot is three fields, and the split between them is the whole contract:
  // id/carIndex/colour go to C++ verbatim (ttp_display_build parses them —
  // the livery arithmetic is ITS business, not this file's), while `model`
  // never crosses at all. It names the GLB to FETCH, which is the one part of
  // a scene build that is a platform job.
  _roster() {
    const seen = new Set(this._order.filter((id) => this.cars.has(id)));
    const all = [...seen, ...[...this.cars.keys()].filter((id) => !seen.has(id))];
    const models = window.CAR_MODELS || [];
    return all.map((id) => {
      const c = this.cars.get(id);
      const carIndex = c.carIndex ?? 0;
      return {
        id, carIndex,
        color: this.colors[(c.colorIndex ?? 0) % this.colors.length],
        model: (this._conceptCars[carIndex] && `concept:${this._conceptCars[carIndex]}`)
          || models[carIndex % (models.length || 1)] || null,
        player: c.player
      };
    });
  }

  // One rebuild queue. Every trigger (a new track, the field changing) marks the
  // scene dirty and gets back a promise that settles when the renderer has caught
  // up. A burst of addCar calls collapses into one rebuild, and a trigger that
  // lands mid-build is picked up by the loop rather than dropped.
  _rebuild() {
    if (!this.display || !this._track) return Promise.resolve();
    this._dirty = true;
    if (!this._rebuilding) {
      this._rebuilding = (async () => {
        await Promise.resolve(); // let the rest of this task's triggers pile in
        while (this._dirty) {
          this._dirty = false;
          const roster = this._roster();
          // Every INPUT to the build, not just the roster: the look is one too.
          // Re-picking a biome on a settled field (the asset gallery's picker)
          // leaves the seats identical, and on a roster-only signature that
          // rebuild was silently skipped — the scene kept the old palette and
          // the caller's await resolved as if it had not.
          //
          // Two signatures, because the two halves have different cheap paths:
          // a SCENE input change (track, biome, showcase, mask) is
          // always a full build, while a roster-only change on a live scene is
          // offered to ttp_display_reroster first — an in-place re-dress that
          // keeps the meshes, the baked shadows and the preview camera's orbit
          // phase. Whether it qualifies is C++'s call; a refusal (a changed
          // id list) just falls through to the build below.
          const galleryMask = this._galleryMask ?? 0x7f;
          const sceneSig = JSON.stringify([this._track.id, this._biome,
                                           !!this._showcase, galleryMask]);
          const rosterSig = JSON.stringify(roster);
          if (sceneSig === this._sceneSig && rosterSig === this._rosterSig) {
            continue; // nothing the renderer can see
          }
          try {
            if (sceneSig === this._sceneSig && this.display.built
                && await this.display.reroster(roster, this._assets)) {
              this._rosterSig = rosterSig;
              this._freshFrames = 0;
              continue;
            }
            this.display.showcase(!!this._showcase); // latched; see showcase()
            this.display.galleryMask(galleryMask);
            // The cells before the build, as both TV shells latch them: a build
            // with none is the lobby's, and fills what its cameras read then.
            this._syncCells();
            await this.display.setTrack(this._track.id, this._biome, roster, this._assets);
            this._sceneSig = sceneSig;
            this._rosterSig = rosterSig;
            this._freshFrames = 0;
            // A FULL BUILD ONLY. The reroster path above is an in-place re-dress
            // of the same scene — same meshes, same cost — so it inherits its own
            // scale legitimately and must not re-arm the scene's grace.
            this.builtMs = typeof performance !== 'undefined' ? performance.now() : 0;
            // An intermission can outlast the entire grace period. Start
            // it when the prepared track is handed to the next grid.
            if (this._prepared) this._prepared.deferScale = true;
            else this.display.scaleScene(this.builtMs);
            // …and the window describes the scene that just went away, exactly as
            // it does after a resize. Left in place, the first decision about the
            // NEW scene is made from the old one's frames.
            this.perf.reset();
          } catch (e) {
            this._sceneSig = this._rosterSig = null; // let the next change retry
            console.error('[stage] scene build failed', e);
          }
        }
        this._rebuilding = null;
        // The scene the caller was waiting for only exists NOW. A running loop
        // picks it up on the next rAF, but an idled preview (pauseAfterFrame)
        // would sit forever on the frame it painted BEFORE the build — which is
        // the old scene, or none at all. Same repaint-once rule as _onResize.
        if (!this._running) { this.start(); this.pauseAfterFrame(); }
      })();
    }
    return this._rebuilding;
  }

  // Has the scene the shell last asked for actually been meshed? The COUNTDOWN
  // GATE's half of the question (ttp_race.h): one bit, and the frame evidence
  // that goes with it is the rule's to read. `_rebuilding` covers a build still
  // in flight AND one the queue has not started yet, which is why this is not
  // `display.built` on its own — that flag describes the scene on screen, which
  // during a swap is the one being replaced.
  sceneBuilt() {
    return !this._rebuilding && !!(this.display && this.display.built);
  }

  // Once the standings are static, save the outgoing frame for the dissolve
  // and detach the old session. Its cars must never run on the next track.
  // An early tap can still start a build at launch. A tap during a build
  // shares the same promise and the normal countdown gate waits for it.
  prepare(track, { underResults = false } = {}) {
    if (this._prepared?.track === track) return this._prepared.ready;
    if (this.track === track) return Promise.resolve(); // a repeat still needs a fresh field
    const still = underResults ? this.snapshot() : null;
    if (underResults) this.bindSession(0);
    const ready = this.setTrack(track);
    this._prepared = { track, still, ready };
    return ready;
  }

  // Force a rebuild even when the roster comes out identical — a new race on
  // the same track with the same field still wants the scene back at its
  // opening state (cones upright, boxes uncollected, no skid patina). Nulling
  // the SCENE signature is what routes around the re-dress path: reroster
  // would happily say "nothing changed" and keep the raced-on scene. On the
  // same track the engine keeps the static scene and rebuilds only the field.
  rebuild() {
    const prepared = this._prepared;
    this._prepared = null;
    if (prepared?.deferScale) {
      this.display.scaleScene(performance.now());
      this.perf.reset();
    }
    if (!prepared) this._sceneSig = this._rosterSig = null;
    return this._rebuild();
  }

  // The session whose cars get drawn. 0 / null clears it (an empty track).
  // Someone else taking the scene (the lobby demo, a harness scenario) drops any
  // unspent prepare() promise — those cars lay rubber and kick cones on it.
  bindSession(handle) {
    if (handle) this._prepared = null;
    if (this.display) this.display.bind(handle || 0);
  }

  // Freeze the field where it is, at rest — see ttp_display_hold. Cleared by
  // hold(false) when the race resumes.
  hold(on) { if (this.display) this.display.hold(on); }

  // ---- cars -----------------------------------------------------------------

  // Register a car with the HUD and the renderer's roster. `opts.cell` false is
  // an AI/CPU car: it races in the shared world — so it shows up in every human's
  // chase view — but gets no split-screen cell of its own, so a solo human sees
  // one viewport rather than their own cell plus three bot cameras.
  addCar(id, colorIndex, name, opts = {}) {
    const carIndex = (opts.carIndex == null ? colorIndex : opts.carIndex);
    const cell = opts.cell !== false;
    const colHex = this.colors[colorIndex % this.colors.length] || '#fff';
    // The *El fields are the leaves setCarHud writes, resolved ONCE here rather
    // than re-queried per paint — they are created a few lines below, so a
    // selector match every tick was only ever finding what we already had. The
    // _*Text fields are the last string written to each, so an unchanged value
    // costs a comparison instead of a DOM write (see setCarHud).
    // `player` is false only for the attract fill (ttp/roster.h): undefined
    // leaves the roster key out, and the engine reads an absent key as a player.
    const c = { name, colorIndex, carIndex, player: opts.player, finished: false, reconnecting: false,
                label: null, placeEl: null, placeTextEl: null, lapTextEl: null,
                itemEl: null, finPlaceEl: null, finTimeEl: null,
                _placeText: null, _lapText: null, _finPlaceText: null, _finTimeText: null,
                finishEl: null, reconnectEl: null, _chipItem: null, _spin: null };

    if (cell) {
      const label = document.createElement('div');
      label.className = 'cell-label';
      label.innerHTML = `<div class="cell-label__row"><span class="cell-label__name driver-badge"></span><div class="cell-label__item is-empty"></div></div>`;
      label.querySelector('.cell-label__name').textContent = tagName(c);
      label.style.setProperty('--c', colHex);
      // The monster chip's cab wears the CAR's own body tone, not the player's
      // livery — the in-race transform grafts the player's body onto the
      // chassis, and the body keeps its model paint.
      label.style.setProperty('--icon-car', CAR_BODY_COLORS[carIndex % CAR_BODY_COLORS.length]);
      this.overlay.appendChild(label);
      c.label = label;
      c.itemEl = label.querySelector('.cell-label__item');

      // place + lap readout — pinned to this player's cell top-right, no card,
      // white text over the scene (positioned by _loop, filled by setCarHud).
      const placeEl = document.createElement('div');
      placeEl.className = 'cell-rank';
      placeEl.innerHTML = `<div class="cell-rank__place"></div><div class="cell-rank__lap"></div>`;
      this.overlay.appendChild(placeEl);
      c.placeEl = placeEl;
      c.placeTextEl = placeEl.querySelector('.cell-rank__place');
      c.lapTextEl = placeEl.querySelector('.cell-rank__lap');

      // The on-screen steer indicator is NOT here: the renderer draws it, from
      // the same cell rects this HUD is placed on and the same roster livery
      // its car model wears (voverlay.mat).

      // "FINISHED / place / time" — centred in this player's cell the instant
      // they cross the line while the rest of the field is still racing.
      // Replaces the steer bar (they're on a victory lap now, not steering) —
      // which is what the cellCards bitmask in _loop tells the renderer.
      const finishEl = document.createElement('div');
      finishEl.className = 'cell-finish';
      finishEl.style.setProperty('--c', colHex);
      finishEl.innerHTML =
        `<div class="cell-finish__badge">FINISHED</div>` +
        `<div class="cell-finish__place"></div>` +
        `<div class="cell-finish__time"></div>`;
      this.overlay.appendChild(finishEl);
      c.finishEl = finishEl;
      c.finPlaceEl = finishEl.querySelector('.cell-finish__place');
      c.finTimeEl = finishEl.querySelector('.cell-finish__time');

      // Every element above is CSS display:none until _loop's placement pass
      // shows it, so the "already placed" latch is stale the moment they exist.
      // Without this, reset-scene-cars rebuilding the SAME layout (same ids,
      // rects and flags — a chained cup race whose finish flags never got a
      // placement pass) skips the pass and the whole cell HUD stays hidden.
      this._hudDirty = true;
    }

    this.cars.set(id, c);
    if (cell && !this._order.includes(id)) this._order = [...this._order, id];
    // The renderer bakes a car's model and livery into its slot, so any change
    // to the field goes through _rebuild — which routes it to an in-place
    // re-dress when only the dressing changed (a car pick on the same seats, a
    // phone joining or leaving the lobby's full attract grid) and to a field
    // rebuild when the field changed shape (the attract race starting a tick
    // after the track lands, the race grid replacing the whole demo field).
    this._rebuild();
  }

  removeCar(id) {
    const c = this.cars.get(id);
    if (!c) return;
    c._spin = null;
    for (const el of [c.label, c.finishEl, c.placeEl, c.reconnectEl]) {
      if (el && el.parentNode) el.parentNode.removeChild(el);
    }
    this.cars.delete(id);
    if (this._order.includes(id)) this._order = this._order.filter((x) => x !== id);
    this._rebuild();
  }

  // Re-key a car from one id to another (a dropped player reconnects on a
  // different device). Keeps the same HUD cell and the same renderer slot — only
  // the id it's filed under changes, so the camera keeps following it. The
  // reconnect card is dropped: a re-key means the seat is back.
  rekeyCar(oldId, newId) {
    if (oldId === newId) return false;
    const c = this.cars.get(oldId);
    if (!c || this.cars.has(newId)) return false;
    this.setCarReconnect(oldId, null);
    this.cars.delete(oldId);
    this.cars.set(newId, c);
    this._order = this._order.map((id) => id === oldId ? newId : id);
    // A rejoin updates the renderer's slots, but only a launch consumes
    // the prepared circuit and its saved transition frame.
    if (this._prepared) this._rebuild();
    else this.rebuild();
    return true;
  }

  // Change a registered car's model/livery/name/driver IN PLACE — same slot, same
  // insertion order. The order is the point: removing and re-adding the car
  // would push its slot to the end of the roster, and a REORDERED roster is a
  // field rebuild by design (planReroster refuses it), where this lands as
  // a re-dress that leaves every car and its camera rig alone.
  updateCar(id, { colorIndex, carIndex, name, player } = {}) {
    const c = this.cars.get(id);
    if (!c) return false;
    if (colorIndex != null) c.colorIndex = colorIndex;
    if (player != null) c.player = player;
    if (carIndex != null) {
      c.carIndex = carIndex;
      // the monster chip's cab follows the MODEL, so a re-pick retints it
      if (c.label) c.label.style.setProperty('--icon-car', CAR_BODY_COLORS[carIndex % CAR_BODY_COLORS.length]);
    }
    if (c.label) {
      this._hudDirty = true;
      c.label.style.setProperty('--c', this.colors[c.colorIndex % this.colors.length]);
    }
    if (name != null) {
      c.name = name;
      if (c.label) c.label.querySelector('.cell-label__name').textContent = tagName(c);
    }
    this._rebuild();
    return true;
  }

  // A seated player changed their name (DisplayNet's onPlayerRenamed). A name
  // is HUD-only — the cell chip is DOM, and nothing in the 3D scene wears it —
  // so this never touches the renderer: the roster the scene builds from
  // carries no name, and _rebuild sees an unchanged signature.
  setCarName(id, name) { return this.updateCar(id, { name }); }

  // Show (el) or clear (null) a dropped player's reconnect card, centred in
  // their split-screen cell by _loop — same placement as the FINISHED card.
  // No-op for a car with no cell, so reconnect cards only show in-race.
  setCarReconnect(id, el) {
    const c = this.cars.get(id);
    if (!c || !c.label) return false;
    // A replacement QR needs positioning even when the seat stays disconnected.
    if (c.reconnectEl !== el) this._hudDirty = true;
    if (c.reconnectEl && c.reconnectEl !== el && c.reconnectEl.parentNode) {
      c.reconnectEl.parentNode.removeChild(c.reconnectEl);
    }
    if (!el) { c.reconnectEl = null; c.reconnecting = false; return true; }
    c.reconnectEl = el;
    c.reconnecting = true;
    if (el.parentNode !== this.overlay) this.overlay.appendChild(el);
    return true;
  }

  // ---- HUD ------------------------------------------------------------------

  // What each cell's chrome should say right now, straight off the engine as a
  // packed block (Display.hud → ttp_hud.h): one row per car that holds a
  // renderer slot, in the shape setCarHud takes. No race state is serialized for
  // it, and the values are the sim's own — Game::displayLap and Car::rank — not
  // a second derivation of them.
  //
  // Polled, not pushed: the caller reads this at its own ~6 Hz and paints. The
  // one HUD element that needed 60 Hz, the steer bar, is the renderer's now.
  hudRows() { return this.display ? this.display.hud() : []; }

  // WRITES ONLY WHAT CHANGED. The poll runs at ~6 Hz but the values behind it
  // move about 0.9 times a second across a whole 8-car field (measured over a
  // 90 s race: 61 place changes, 16 item, 4 lap), so ~85% of these calls have
  // nothing to say. Re-writing textContent with an identical string is not free:
  // it is a selector match, a string build and a DOM property set per field per
  // car, and the FINISHED card used to repaint its place and toFixed'd time
  // every tick for the whole rest of the race.
  //
  // The DIFF is here rather than upstream because the readback is not what
  // costs — ttp_display_hud is a packed struct, no JSON — and because `position`
  // has no event to be driven by: it is a side effect of physics that the sim
  // recomputes every tick. Turning that into a push would mean the sim diffing
  // ranks and emitting, for a saving the diff already gets.
  setCarHud(id, info) {
    const c = this.cars.get(id);
    if (!c || !c.label) return; // cell-less AI cars have no HUD label
    // place + lap, top-right (no card): a big ordinal over a smaller "Lap n/N".
    // Hidden while finished — the centred FINISHED overlay shows place + time.
    if (c.placeEl) {
      const place = ordinal(info.position);
      const lap = `Lap ${info.lap}/${info.totalLaps}`;
      if (place !== c._placeText) { c._placeText = place; c.placeTextEl.textContent = place; }
      if (this._order.length === 3) {
        c.position = info.position;
        this._spareDirty = true;
      }
      if (lap !== c._lapText) { c._lapText = lap; c.lapTextEl.textContent = lap; }
    }
    // Held-item slot — a fixed reserved square. On a fresh pickup it SLOT-MACHINES
    // the item icons and lands on what they got; on use it returns to the empty
    // square (the square is always present, so there is no reflow).
    const next = (!info.finished && info.item) ? info.item : null;
    if (next !== c._chipItem) {
      c._chipItem = next;
      c._spin = null;
      if (next) this._rouletteChip(c, next);
      else if (c.itemEl) this._paintSlot(c.itemEl, null, false);
    }
    if (c.finished !== !!info.finished) this._hudDirty = true;
    c.finished = !!info.finished;
    if (c.finished && c.finishEl) {
      // Both fields are fixed the moment the car crosses, so this card is
      // written ONCE and then left alone for the rest of the race.
      const place = ordinal(info.position);
      const time = info.finishTime != null ? `${info.finishTime.toFixed(1)}s` : '';
      if (place !== c._finPlaceText) { c._finPlaceText = place; c.finPlaceEl.textContent = place; }
      if (time !== c._finTimeText) { c._finTimeText = time; c.finTimeEl.textContent = time; }
    }
  }

  _paintSlot(el, item, rolling) {
    if (item) {
      el.innerHTML = ITEM_ICONS[item] || '';
      el.className = 'cell-label__item is-' + item + (rolling ? ' rolling' : '');
      el.title = ITEM_LABELS[item] || '';
    } else {
      el.innerHTML = '';
      el.className = 'cell-label__item is-empty';
      el.title = '';
    }
  }

  // A fresh grab (fired once per pickup by onRaceEvent): ALWAYS re-spin the
  // cell's roulette, even when a box swap re-rolls the SAME item id — so every
  // pickup reads. setCarHud's polling won't double-spin, because this sets
  // _chipItem before the next poll.
  itemPickup(id, item) {
    const c = this.cars.get(id);
    if (!c || !c.label || !item) return; // cell-less AI car → no HUD chip
    c._chipItem = item;
    this._rouletteChip(c, item);
  }

  // The sim's reveal gate opened (the 'item-ready' effect). A reel still
  // spinning lands NOW: a press buffered during the spin fires on this same
  // tick, and the reel's own steps only ever land late, never early.
  itemReady(id) {
    const c = this.cars.get(id);
    if (!c || !c._spin) return;
    c._spin = null;
    this._landChip(c.itemEl, c._chipItem);
  }

  // Slot-machine the cell's item slot: flick through the item ICONS,
  // decelerating, then land on `item` with a pop. Stepped by the loop
  // (_spinChips), so it animates faster than the ~6 Hz HUD poll; cancelled on
  // change/teardown. ON THE FRAME CLOCK, not a timer: a capture spends far longer
  // than 1/60 s of wall time on each frame, and a reel timed by the wall spun
  // out inside two or three of its frames.
  _rouletteChip(c, item) {
    if (!c.itemEl) return;
    c._spin = { item, n: 0, due: this._clockMs };
    this._spinChip(c);
  }

  _spinChip(c) {
    const spin = c._spin;
    this._paintSlot(c.itemEl, ITEM_KEYS[spin.n % ITEM_KEYS.length], true);
    spin.n++;
    if (spin.n >= 9) { // land on the real item
      c._spin = null;
      this._landChip(c.itemEl, spin.item);
      return;
    }
    spin.due += 35 + spin.n * 16; // decelerate ~35ms → ~165ms
  }

  _spinChips() {
    for (const c of this.cars.values()) if (c._spin && this._clockMs >= c._spin.due) this._spinChip(c);
  }

  _landChip(el, item) {
    this._paintSlot(el, item, false);
    el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop');
  }

  // Where this frame's split-screen cells are, as [{ x, y, w, h }, …] in CSS
  // pixels and in cell order — the renderer's OWN split, not a second opinion.
  // Empty until a car owns a cell.
  //
  // The rects are truncated to whole DEVICE pixels C++-side, so a cell edge can
  // land on a half CSS pixel at dpr 2. That is deliberate: the label follows the
  // edge the player actually sees, which is where the renderer put its viewport.
  //
  // The ABI answers FRACTIONS of the surface, so what they are multiplied by is
  // the container — never the buffer, and therefore never anything the adaptive
  // render scale can move. `_dpr` used to be the divisor here and its only job
  // was to undo a scaling the ABI had no reason to apply.
  _cellRects(n) {
    const packed = this.display.cellRects(n);
    const cw = Math.max(1, this.container.clientWidth);
    const ch = Math.max(1, this.container.clientHeight);
    const out = [];
    // TWO RECTS PER CELL, and which one a caller wants is a real choice: `safe`
    // for anything anchored to an EDGE, since a television may be cropping that
    // edge, and the outer rect for anything centred on the PICTURE. Both come
    // out of one read so they cannot describe different cells.
    for (let i = 0; i + RECT_STRIDE - 1 < packed.length; i += RECT_STRIDE) {
      out.push({
        x: packed[i] * cw, y: packed[i + 1] * ch,
        w: packed[i + 2] * cw, h: packed[i + 3] * ch,
        safe: { x: packed[i + 4] * cw, y: packed[i + 5] * ch,
                w: packed[i + 6] * cw, h: packed[i + 7] * ch },
      });
    }
    return out;
  }

  // Push changes to the steer bars before drawing a frame.
  _syncOverlay(ids) {
    let mask = 0;
    for (let i = 0; i < ids.length; i++) {
      const c = this.cars.get(ids[i]);
      if (c && cellDropsSteerBar(c)) mask |= 1 << i;
    }
    if (mask !== this._cardMask) { this._cardMask = mask; this.display.cellCards(mask); }
    if (this.showHud !== this._hudPushed) {
      this._hudPushed = this.showHud;
      this.display.steerBars(this.showHud);
    }
  }

  // The no-cell branch runs for the whole lobby, so this latches: hiding the
  // same elements 60 times a second is a style write per car per frame for a
  // HUD that is already hidden.
  _hideCellHud() {
    this._paintNameTags(NO_CELLS);
    if (this._hudHidden) return;
    this._hudHidden = true;
    this._spare.hidden = true;
    this._updateSpare = null;
    this._hudDirty = true; // the labels are display:none now — re-place on return
    for (const c of this.cars.values()) {
      for (const el of [c.label, c.finishEl, c.placeEl, c.reconnectEl]) {
        if (el) el.style.display = 'none';
      }
    }
  }

  // Every other player's name over their car (never a CPU's), placed by C++ off
  // the frame just drawn (ttp_display_name_tags). THE ONE PER-FRAME DOM WRITE in
  // this loop, and on purpose: a tag rides a moving car, and drawing its text
  // here keeps it at the panel's resolution while the 3D buffer is scaled down.
  // Only transform and opacity move per frame — compositor properties, no
  // layout — and the text and colour are written only when a pooled element
  // changes whose name it shows.
  _paintNameTags(ids) {
    let n = 0;
    // At most cells x (cells - 1): a solo race asks for nothing at all.
    const maxTags = ids.length * (ids.length - 1);
    if (maxTags > 0) {
      const slots = this.display.slotIds();
      const cw = this.container.clientWidth, ch = this.container.clientHeight;
      this._measureNameTags(ids, slots, cw, ch);
      const packed = this.display.nameTags(maxTags);
      for (let i = 0; i + TAG_STRIDE - 1 < packed.length; i += TAG_STRIDE) {
        const slot = packed[i + 1];
        const id = slots[slot];
        const c = this.cars.get(id);
        if (!c) continue;
        // Avoid drawing moving labels under the corner instruments.
        // Cell bounds and text metrics are cached, never read per tag.
        const cell = this._hudCells[packed[i]];
        const size = this._tagSized[slot];
        if (!cell || !size) continue;
        const x = packed[i + 2] * cw, bottom = packed[i + 3] * ch, scale = packed[i + 4];
        const width = size.width * scale, top = bottom - size.height * scale;
        if (top < cell.safe.y + cw * .04 ||
            (x - width / 2 < cell.safe.x + cw * .083 && top < cell.safe.y + cw * .118)) continue;
        // Keep the skewed badge inside its camera. Fade it away before
        // the pointer would have to detach from the name.
        const half = width / 2 + (bottom - top) * .12;
        const minShift = cell.x + half - x, maxShift = cell.x + cell.w - half - x;
        const limit = width * TAG_SHIFT_LIMIT;
        const room = limit + Math.min(-minShift, maxShift);
        if (room <= 0) continue;
        let item = this._tags[n];
        if (!item) {
          item = makeNameTag();
          this._tagLayer.appendChild(item.tag);
          this._tags.push(item);
        }
        const el = item.tag;
        const name = tagName(c);
        if (item.name !== name) { item.name = name; item.badge.textContent = name; }
        const col = this.colors[c.colorIndex % this.colors.length] || '#fff';
        if (item.color !== col) { item.color = col; el.style.setProperty('--c', col); }
        item.cell = cell;
        item.minShift = Math.max(-limit, minShift);
        item.maxShift = Math.min(limit, maxShift);
        item.x = x;
        item.bottom = bottom;
        item.scale = scale;
        item.width = width;
        item.top = top;
        item.shift = 0;
        el.style.transform = `translate3d(${x}px, ${bottom}px, 0) `
            + `scale(${scale}) translate(-50%, -100%) translateY(-${TAG_LIFT_EM}em)`;
        el.style.opacity = packed[i + 5] * Math.min(1, room / (bottom - top));
        if (n >= this._tagsShown) el.style.display = 'block';
        n++;
      }
    }
    spaceNameTags(this._tags, n);
    for (let j = n; j < this._tagsShown; j++) this._tags[j].tag.style.display = 'none';
    this._tagsShown = n;
  }

  // Tell C++ how big each tagged car's sticker is drawn (ttp_display_name_tag_size),
  // since it hides a tag by the share of that box something covers and only this
  // side knows the font. Measured off a hidden sticker of the same class, at
  // scale 1, only when a slot's name or the surface changes: the read forces a
  // layout, which is why it is not done per frame. It lands on the next frame.
  _measureNameTags(ids, slots, cw, ch) {
    for (const id of ids) {
      const slot = slots.indexOf(id);
      const c = this.cars.get(id);
      if (slot < 0 || !c) continue;
      const name = tagName(c);
      const size = this._tagSized[slot];
      if (size && size.name === name && size.cw === cw && size.ch === ch) continue;
      if (!this._tagProbe) {
        this._tagProbe = makeNameTag();
        this._tagProbe.tag.style.cssText = 'display:block;visibility:hidden;';
        this._tagLayer.appendChild(this._tagProbe.tag);
      }
      const el = this._tagProbe.tag;
      this._tagProbe.badge.textContent = name;
      const lift = TAG_LIFT_EM * parseFloat(getComputedStyle(el).fontSize);
      this.display.nameTagSize(slot, el.offsetWidth / cw, el.offsetHeight / ch, lift / ch);
      this._tagSized[slot] = { name, cw, ch, width: el.offsetWidth, height: el.offsetHeight + lift };
    }
  }

  // Force the distance fog fully OFF (the gallery grid and the free-cam
  // inspector want the whole circuit with zero haze). Left enabled, the renderer
  // picks the profile by camera mode each frame — tight race fog for the chase
  // cams, pushed-out overview fog for the turntable.
  setFog(enabled) {
    if (this.display) this.display.fog(enabled);
  }

  // Grab the CURRENT frame as a frozen still (a detached 2D canvas). The lobby
  // uses this to crossfade one track STRAIGHT into the next: snapshot track A,
  // rebuild to track B underneath, then fade the still out so B emerges through
  // A — no dip through an empty diorama. The frame has to be re-presented in
  // THIS task, because a WebGL drawing buffer is cleared the moment the browser
  // composites and a readback of an idle canvas comes back black.
  snapshot() {
    if (this._prepared) return this._prepared.still;
    if (!this.display) return null;
    // A crossfade copies only the canvas, without the map layer. Let the
    // renderer include its own dividers in that one frozen frame.
    const panel = this._divPushed === 'panel';
    if (panel) this.display.dividers(true);
    try {
      if (!this.display.repaint()) return null;
    } finally {
      if (panel) this.display.dividers(false);
    }
    const src = this._canvas;
    if (!src.width || !src.height) return null;
    const c = document.createElement('canvas');
    c.width = src.width; c.height = src.height;
    c.getContext('2d').drawImage(src, 0, 0);
    return c;
  }

  // ---- free-cam inspector -----------------------------------------------------

  // Hand the overview camera to the viewer: drag to LOOK AROUND in place, scroll
  // to fly forward, WASD to glide and Q/E to drop/rise. Used by the standalone
  // track preview so a track can be inspected up close; it replaces the
  // turntable. Call AFTER setTrack, so the framing is solved.
  //
  // This is ~60 lines of pointer and key handling rather than a controls library
  // because all it produces is an eye and a look target, which is exactly what
  // ttp_display_look takes.
  //
  // `start` overrides where it opens ({ eye: {x,y,z}, yaw, pitch }, any subset).
  // A surface that knows what it wants looked at says so — the asset gallery
  // opens on the parked cars rather than on the iso overview, which on its long
  // showroom oval would be a distant view of nothing in particular. It is the
  // SHELL's to decide because the free cam is the shell's: TTP_CAM_FREE is the
  // one mode where C++ draws whatever pose it is handed.
  enableUserCamera(start) {
    if (this._free) return this._free;
    this.orbit = false;
    this.coverage = false;
    const dom = this.container;
    // Start on the same iso framing the still overview uses, looking at the
    // track centre. Yaw/pitch are then driven by the drag.
    const f = { eye: { x: 60, y: 45, z: 60 }, yaw: Math.PI * 1.25, pitch: -0.5,
                keys: new Set(), fly: 40 };
    if (start) {
      if (start.eye) f.eye = { ...f.eye, ...start.eye };
      if (Number.isFinite(start.yaw)) f.yaw = start.yaw;
      if (Number.isFinite(start.pitch)) f.pitch = start.pitch;
    }
    this._free = f;
    if (this.display) this.display.camera(CAM.FREE);
    // Every listener below hangs off this, so disableUserCamera can take them all back.
    this._freeAbort = new AbortController();
    const signal = this._freeAbort.signal;

    const editable = (t) => !!t && (t.isContentEditable ||
      t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT');
    let dragging = false, lx = 0, ly = 0;
    dom.style.cursor = 'grab';
    this._freePointer = dom.style.pointerEvents;
    dom.style.pointerEvents = 'auto';
    dom.addEventListener('pointerdown', (e) => {
      dragging = true; lx = e.clientX; ly = e.clientY;
      dom.style.cursor = 'grabbing';
      dom.setPointerCapture(e.pointerId);
    }, { signal });
    dom.addEventListener('pointerup', (e) => {
      dragging = false;
      dom.style.cursor = 'grab';
      try { dom.releasePointerCapture(e.pointerId); } catch (_) { /* already gone */ }
    }, { signal });
    dom.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      f.yaw -= (e.clientX - lx) * 0.005;
      // Free the pitch so you can look right down at the track or up to the sky,
      // with an epsilon short of vertical (where the look basis degenerates).
      f.pitch = Math.max(-1.55, Math.min(1.55, f.pitch - (e.clientY - ly) * 0.005));
      lx = e.clientX; ly = e.clientY;
    }, { signal });
    // The wheel flies forward/back along the look direction. The step is the
    // same pace as WASD, so a notch covers ground at the height you are at.
    dom.addEventListener('wheel', (e) => {
      if (editable(e.target)) return;
      e.preventDefault();
      const d = this._freeDir();
      const step = this._freePace() * 0.0009 * -e.deltaY;
      f.eye.x += d.x * step; f.eye.y += d.y * step; f.eye.z += d.z * step;
    }, { passive: false, signal });

    const HANDLED = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE']);
    window.addEventListener('keydown', (e) => {
      if (!HANDLED.has(e.code) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (editable(e.target)) return; // leave keys alone while typing
      f.keys.add(e.code);
      e.preventDefault();
    }, { signal });
    window.addEventListener('keyup', (e) => f.keys.delete(e.code), { signal });
    window.addEventListener('blur', () => f.keys.clear(), { signal }); // no keyup arrives if focus leaves mid-press
    return f;
  }

  // Drop the free camera: its listeners, its cursor, and the FREE mode itself, so
  // the next _syncCells picks whichever camera the stage's flags now name. Only the
  // landmark gallery leaves free mode without a reload; every other caller opens it
  // for the page's life. A later enableUserCamera starts a fresh one.
  disableUserCamera() {
    if (!this._free) return;
    this._freeAbort.abort();
    this._freeAbort = null;
    this._free = null;
    this.container.style.cursor = '';
    this.container.style.pointerEvents = this._freePointer;
  }

  _freeDir() {
    const f = this._free;
    const cp = Math.cos(f.pitch);
    return { x: Math.sin(f.yaw) * cp, y: Math.sin(f.pitch), z: Math.cos(f.yaw) * cp };
  }

  // Units per second before the WASD and wheel fractions. `fly` (40) is the
  // floor, enough for a track. The asset gallery sets scaleWithHeight: framed
  // from a few hundred units up, the same keys would otherwise take a minute
  // to cross it. Pace follows the height, so dropping to a car slows back down.
  _freePace() {
    const f = this._free;
    const lifted = f.scaleWithHeight ? Math.abs(f.eye.y) * 2 : 0;
    return Math.max(8, f.fly, lifted);
  }

  // WASD ride the camera's GROUND-plane forward/right so you skim level over the
  // track; Q drops and E rises on world up. Both are fractions of _freePace:
  // WASD at 50%, rise/dip at a gentler 25% for fine height tweaks.
  _stepFreeCam(dt) {
    const f = this._free;
    const d = this._freeDir();
    if (f.keys.size) {
      let fx = d.x, fz = d.z;
      const fl = Math.hypot(fx, fz);
      if (fl < 1e-6) { fx = 0; fz = -1; } else { fx /= fl; fz /= fl; }
      const rx = -fz, rz = fx;
      let hx = 0, hz = 0, vy = 0;
      if (f.keys.has('KeyW')) { hx += fx; hz += fz; }
      if (f.keys.has('KeyS')) { hx -= fx; hz -= fz; }
      if (f.keys.has('KeyD')) { hx += rx; hz += rz; }
      if (f.keys.has('KeyA')) { hx -= rx; hz -= rz; }
      if (f.keys.has('KeyE')) vy += 1;
      if (f.keys.has('KeyQ')) vy -= 1;
      const ref = this._freePace() * 0.9 * dt;
      const hl = Math.hypot(hx, hz);
      if (hl > 0) { f.eye.x += (hx / hl) * ref * 0.5; f.eye.z += (hz / hl) * ref * 0.5; }
      f.eye.y += vy * ref * 0.25;
    }
    this.display.look(f.eye, { x: f.eye.x + d.x, y: f.eye.y + d.y, z: f.eye.z + d.z });
  }

  // ---- loop -------------------------------------------------------------------

  // A prepared stage can build tracks and resize its buffer while the welcome
  // board is up. Suppress the one-shot repaints those operations usually request.
  setSuspended(on) {
    this._suspended = on;
    if (on) {
      this.stop();
      this._freshFrames = 0;
    }
  }

  start() {
    if (this._suspended) return;
    this._idleAfterFrame = false; // re-entering cancels a pending idle
    if (!this._running) {
      this._running = true;
      this._last = performance.now();
      this._requestFrame();
    }
  }
  stop() { this._running = false; }

  _requestFrame() {
    // A restart can reuse the callback already queued when the loop stopped.
    if (!this._running || this._framePending) return;
    this._framePending = true;
    requestAnimationFrame(this._frameCallback);
  }
  // Is the loop live right now? (false once pauseAfterFrame has idled it.) The
  // gallery play overlay derives its ▶/❚❚ state from this instead of guessing.
  isRunning() { return !!this._running; }
  // DEBUG slow-mo: scale the per-frame dt the whole scene runs on (1 = normal,
  // 0.1 = tenth speed). Used by the landmark gallery.
  setTimeScale(n) {
    const v = parseFloat(n);
    this._timeScale = Number.isFinite(v) ? Math.max(0.05, Math.min(4, v)) : 1;
    return this._timeScale;
  }
  // OFFLINE CAPTURE: cut the scene loose from the wall clock. With a fixed step the
  // per-frame dt is whatever is named here rather than the rAF delta, so the sim
  // advances by exactly one step per frame DRAWN, no matter how long the frame took
  // to draw or how long the caller then sat on it.
  //
  // This is what makes a rendered video possible at all. The usual loop derives dt
  // from real time and clamps it at 50 ms (see _loop), which is a frame-rate/sim-rate
  // coupling: a capture that screenshots each frame runs the tab at ~3 fps, so a
  // wall-clock dt yields either a slideshow of 50 ms lurches or, once the clamp bites,
  // a race that barely advances. Stepping instead means the OUTPUT is a clean 60 fps
  // and only the render TIME is slow, which nobody sees.
  //
  // Pairs with start() + pauseAfterFrame() to advance exactly one frame per call.
  // 0 (the default) restores the real clock. _timeScale still applies, so a shot can
  // be stepped in slow motion without changing the step.
  //
  // `paced`: the same steps at the WALL's speed, for a live page replaying a shot
  // (the trailer studio's player). One step a refresh would play a 120 Hz panel at
  // double speed, so each refresh takes the whole steps of wall time since the
  // last, all but one of them undrawn, and a refresh owed none draws nothing.
  setFixedStep(sec, paced = false) {
    const v = parseFloat(sec);
    this._fixedDt = Number.isFinite(v) && v > 0 ? Math.min(v, 0.05) : 0;
    this._paced = paced && this._fixedDt > 0;
    this._paceMs = 0;
    return this._fixedDt;
  }
  // WIND THE RACE ON, NOW: `steps` turns of the loop at the fixed step, undrawn,
  // inside this call rather than one a refresh. For a live page that has to reach
  // a moment far into a race without sitting through it (the trailer studio's
  // player). It is the loop's own body, so the race is the one the capture clock
  // steps, and the next drawn frame shows what drawing all along would have.
  fastForward(steps) {
    if (!this._fixedDt) throw new Error('fastForward winds the fixed step: setFixedStep first');
    const undrawn = this._undrawn, running = this._running;
    this._undrawn = this._running = this._winding = true;
    try {
      for (let i = 0; i < steps; i++) this._loop(this._last);
    } finally {
      this._winding = false;
      this._undrawn = undrawn;
      this._running = running;
    }
  }
  // Render exactly one more frame with the state set so far, then halt. Gallery
  // previews hold a still this way instead of redrawing an unchanged scene at
  // 60fps; the held frame renders fully, so resuming picks up seamlessly.
  pauseAfterFrame() { if (this._running) this._idleAfterFrame = true; }

  // ADAPTIVE resolution: ask, and perform the answer.
  //
  // NOTHING IS DECIDED HERE and nothing is even measured here any more. The
  // window is the readout's (PerfHud feeds ttp_perf_sample every callback), the
  // missed frames, the fastest present, the failed rungs and the clocks are all
  // ttp/render_scale_controller.h's, and the rule is ttp/render_scale.h's. What
  // is left on this side is the two things only a browser knows — the band, and
  // that a hidden tab is not a device — plus the resize.
  //
  // WHAT "low hardware" MEANS here: not a device probe. There is no honest one
  // in a browser — a UA string lies and WEBGL_debug_renderer_info is being taken
  // away — and a probe would have to guess at the load anyway. What is measured
  // instead is THIS device drawing THIS game's frames, so a weak GPU, a hot
  // laptop, a heavy tab next door and four cells instead of one all arrive as
  // the same fact: the frames cost too much, render fewer pixels.
  //
  // It therefore adapts in the LOBBY as well as in a race, and the two are not
  // the same load — the lobby is one camera, a race is four. That is not a
  // problem to be special-cased: a lobby that has climbed then meets a race that
  // has not, notices inside a second and gives the pixels back, because the
  // holds are asymmetric.
  // DEBUG (?supersample=): arm the raised ceiling, and get there THROUGH THE
  // BAND rather than by writing the scale.
  //
  // THE SHELL MAY NOT MOVE THE OPERATING POINT. It tried, in the first draft of
  // this, and the bug is the exact one the whole layer exists to prevent: the
  // shell set `_autoScale` to the new ceiling, the rule went on deciding from
  // the point IT still held, and the "rescue" that followed was arithmetic on a
  // scale nobody was drawing at. It happened to land on the floor, which is
  // what made it look like it had worked.
  //
  // So the band does it. `min` means "narrow me no further" — a shell saying
  // the floor is 3x is using a documented input for its documented meaning, and
  // the rule moves the point itself and stays the only thing that ever has. The
  // floor is released the moment the point reaches it (`_superReached` latches,
  // so a rescue afterwards is not forced back up), and from there the rule steps
  // down the ladder normally.
  //
  // WHY NOT JUST RAISE THE CEILING AND LET IT CLIMB: a climb waits for a streak
  // of clean seconds, one rung at a time, and the point of this knob is to be
  // at the top within seconds.
  _armSuperSample(t) {
    if (!this._superSample || this._superArmed || t < SUPERSAMPLE_ARM_MS) return;
    this._superArmed = true;
    console.info(`[stage] supersample armed: ceiling -> ${this._superSample}x`
        + ` (${Math.round(this._superSample * this.container.clientHeight)} lines)`);
  }

  _adaptScale(t) {
    if (this._pollScale(t)) this._onResize();
  }

  // Ask, and take the answer into `_autoScale`/`_divisor` — everything but the
  // resize, which is the caller's: _adaptScale performs it at once, and a
  // window resize (_onWindowResize) is about to size the buffer anyway. True
  // when the point moved.
  _pollScale(t) {
    if (this._dprRequest != null || this._automation) return false;   // a named scale is not ours to move
    // A THROTTLED TAB IS NOT THIS DEVICE. A hidden tab presents at whatever rate
    // the browser feels like, so the window fills with frames that describe
    // nothing — drop it rather than decide on it, which is the readout's own
    // rule (stale history is worse than none) applied to the same monitor.
    if (typeof document !== 'undefined' && document.hidden) { this.perf.reset(); return false; }
    this._armSuperSample(t);
    // …and release its floor once the point has actually reached it. Latched
    // here rather than inside _scaleBand, which _sizeCanvas also calls and which
    // has no business having a side effect.
    if (this._superArmed && this._autoScale >= this._superSample - 1e-9) {
      this._superReached = true;
    }
    const band = this._scaleBand();
    // 0 for the panel period: no web API answers it, so the rule learns one.
    const was = this._autoScale;
    const step = this.display.scalePoll(t, band.min, band.max, band.baseLines, 0);
    if (step) [this._autoScale, this._divisor] = step;
    // THE READOUT IS JUDGED AGAINST THE POINT THE RULE IS STEERING, so it hears
    // both halves whenever either moves — and the panel period is one of them
    // here, because this shell has none to declare and the rule LEARNS it (it
    // only ever falls, as the box turns out to be capable of a faster present
    // than anything seen yet). Declared on change rather than every frame: a
    // budget still quoting the first estimate paints an honest box red, and a
    // per-frame setter is a boundary crossing for a value that moves a handful
    // of times a session.
    const panelMs = this.display.scalePanelMs();
    if (panelMs !== this._pacedMs || this._divisor !== this._pacedDivisor) {
      this._pacedMs = panelMs;
      this._pacedDivisor = this._divisor;
      this.perf.pacing(panelMs, this._divisor);
    }
    if (!step) return false;
    // WHAT THE RULE ANSWERED, on the console, because a move is an EVENT and the
    // readout only ever shows the current size. Both TV shells print this and
    // the browser did not, so the one platform you can actually sit in front of
    // was the one where a step left no trace — you had to catch the corner
    // changing. Only on a MOVE (the poll is silent), so a settled session says
    // nothing at all.
    console.info(`[stage] scale ${was.toFixed(3)} -> ${this._autoScale.toFixed(3)}`
        + ` (${Math.round(this._autoScale * band.baseLines)} lines)`
        + ` | ${Math.round(1000 / (panelMs || 1000 / 60))}Hz / divisor ${this._divisor}`);
    // …and the caller's _onResize drops the window a second time, once the
    // buffer has actually changed size. The rule dropped it at the decision;
    // that catches the reallocation's own stall, which would otherwise be the
    // first thing the next decision sees.
    return true;
  }

  _loop(t) {
    if (!this._running) return;
    const rawMs = t - this._last; // true rAF cadence (pre-clamp) for the FPS meter
    if (this._paced && !this._winding && !this._pace(t, rawMs)) return;
    // One global dt drives EVERYTHING downstream (sim, cosmetics, camera
    // damping), so the DEBUG slow-mo scale here slows the whole scene uniformly.
    // rawMs stays real → the FPS meter is honest. Clamped at BOTH ends: start()
    // stamps _last from performance.now(), but the rAF callback that follows
    // carries the frame's vsync timestamp, which can sit a fraction of a
    // millisecond EARLIER — and a negative dt runs the camera damping backwards,
    // walking the chase camera away from the car until the scene is off-screen.
    // A fixed step (offline capture) replaces the clock outright — clamp included,
    // since setFixedStep already caps at the same 50 ms. The step is whole
    // vsyncs of the delta (presentPacer.js's FrameClock has why).
    const stepMs = this._clock.step(rawMs);
    const dt = (this._fixedDt || Math.min(Math.max(stepMs, 0) / 1000, 0.05)) * this._timeScale;
    this._last = t;
    if (rawMs > 0 && rawMs < 1000) this.perf.tick(t, rawMs); // skip absurd post-stall deltas
    // The frame clock rides along: dt summed, so under a capture gate it is the sim's
    // time and not the wall's, which a frame drawn in 300 ms would otherwise be.
    this._clockMs += dt * 1000;
    if (this.onFrame) this.onFrame(dt, this._clockMs);
    this._spinChips();
    if (!this.display) { this._scheduleNext(); return; }
    const hiddenIdle = this._hiddenIdle(t);
    if (this._hiddenIdling && !hiddenIdle) {
      // Back on screen. The window holds the undrawn callbacks, which cost next
      // to nothing, and the scale rule must not climb on a cadence no drawn
      // frame ever kept.
      this.perf.reset();
    }
    this._hiddenIdling = hiddenIdle;
    // Derived bytes the last frame landed. HERE and not at the end of a build:
    // a WebGL readback cannot complete inside the call that issues it, so the
    // build only stages and this is where the bake actually arrives
    // (ttp_display.h). One integer on an idle frame, and it is deliberately
    // not awaited — nothing on screen waits for a cache write.
    // Unawaited, and its failures are swallowed: nothing on screen waits for a
    // cache write, and a rejected IndexedDB put must not reach the page as an
    // unhandled rejection from the frame loop. Ahead of the undrawn return, so a
    // bake the hidden scene's last drawn frame landed is written while nobody is
    // watching, not under the fade that reveals it.
    this.display.writeReadyBlobs();
    // The results board is opaque. Keep the simulation and its timers
    // running above, but leave the prepared scene untouched until launch.
    if (this._prepared) { this._scheduleNext(); return; }
    if (this._undrawn || hiddenIdle) {
      // Everything a frame does before the GPU — the sim above, the bookkeeping, the
      // renderer's own state — and no draw. See setUndrawn.
      this._syncCells();
      this.display.advance(dt);
      this._scheduleNext();
      return;
    }
    this._adaptScale(t);

    const ids = this._syncCells();

    // THE PACING GATE. Everything above is the sim and the scene's bookkeeping
    // and runs every callback; everything below draws. dt is ACCUMULATED across
    // the skipped callbacks rather than dropped, because the renderer's own
    // clock (box bob, cloud drift, skid decay, camera damping) is cosmetic and
    // would otherwise run at a fraction speed whenever the divisor is above 1.
    // It counts in the panel period the scale rule learns (_pacedMs, the
    // readout's budget too), so a panel off FrameClock's list still paces.
    this._pendingDt += dt;
    if (!this._pacer.due(t, this._pacedMs, this._divisor)) {
      this._scheduleNext();
      return;
    }
    const frameDt = this._pendingDt;
    this._pendingDt = 0;

    if (ids.length === 0) {
      if (this._free) this._stepFreeCam(dt);
      this._renderFrame(frameDt, 0);
      this._hideCellHud();
      this._scheduleNext();
      return;
    }

    // Place the map before drawing so the right layer owns the seams on
    // the very first frame, including after a resize or a change of seats.
    if (this.showHud && this._hudDirty) {
      this._hudCells = this._cellRects(ids.length);
      this._updateSpare = paintSpare(this._spare, ids, this.cars, this._hudCells, this.track, this.display);
    }
    const hasPanel = this.showHud && this._updateSpare;
    const dividers = !this.showDividers ? 'off' : hasPanel ? 'panel' : 'renderer';
    if (dividers !== this._divPushed) {
      this._divPushed = dividers;
      this.display.dividers(dividers === 'renderer');
      this._spare.classList.toggle('has-dividers', dividers === 'panel');
    }
    this._renderFrame(frameDt, ids.length);
    if (!this.showHud) {
      this._hideCellHud();
      this._scheduleNext();
      return;
    }
    // Paint all three positions together after the HUD poll, so a pass
    // moves both rows in a single transition. No per-frame layout reads.
    if (this._spareDirty || this._hudDirty) {
      this._updateSpare?.();
      this._spareDirty = false;
    }
    if (!this._hudDirty) { this._paintNameTags(ids); this._scheduleNext(); return; }
    this._hudDirty = false;
    const cells = this._hudCells;
    ids.forEach((id, i) => {
      const c = this.cars.get(id);
      const r = cells[i];
      if (!r) return; // more cells than rects: only if the two lists disagree
      // The corner label is EDGE-ANCHORED, so it measures from the SAFE rect:
      // the corner it hangs in may be under a television's bezel, and a name
      // nobody can read is the same as no name. The centred cards below keep
      // the picture rect.
      for (const node of [c.label, c.placeEl]) {
        if (!node) continue;
        node.style.setProperty('--cell-h', r.h + 'px');
        node.style.setProperty('--cell-w', r.w + 'px');
      }
      if (c.label) {
        c.label.classList.toggle('is-finished', c.finished);
        c.label.style.display = 'block';
        c.label.style.left = r.safe.x + 'px';
        c.label.style.top = r.safe.y + 'px';
      }
      if (c.placeEl) {
        c.placeEl.style.display = c.finished ? 'none' : 'flex';
        c.placeEl.style.left = (r.safe.x + r.safe.w - 12) + 'px';
        c.placeEl.style.top = (r.safe.y + 11) + 'px';
      }
      if (c.finishEl) {
        c.finishEl.style.display = c.finished ? 'flex' : 'none';
        if (c.finished) {
          c.finishEl.style.left = (r.x + r.w / 2) + 'px';
          c.finishEl.style.top = (r.y + r.h / 2) + 'px';
        }
      }
      // Reconnect QR: centred exactly like FINISHED, while their car keeps its
      // place on track. FINISHED wins the cell if both.
      // Size the card to its camera.
      if (c.reconnectEl) {
        const showRc = c.reconnecting && !c.finished;
        c.reconnectEl.style.display = showRc ? 'flex' : 'none';
        if (showRc) {
          c.reconnectEl.classList.toggle('is-solo', ids.length === 1);
          c.reconnectEl.style.left = (r.x + r.w / 2) + 'px';
          c.reconnectEl.style.top = (r.y + r.h / 2) + 'px';
          c.reconnectEl.style.setProperty('--cell-w', r.w + 'px');
          c.reconnectEl.style.setProperty('--cell-h', r.h + 'px');
        }
      }
    });
    this._paintNameTags(ids);
    this._scheduleNext();
  }

  // Every drawn cell's rects, for chrome placed OUTSIDE the HUD pass above: the
  // countdown hangs one banner on each player's view (raceOverlays.js). Empty
  // when no cell is drawn. Syncs the cells first: a beat painted straight after
  // a roster change lands before the frame that would have told the renderer.
  cellBoxes() {
    if (!this.display) return [];
    const n = this._syncCells().length;
    return n ? this._cellRects(n) : [];
  }

  // Which cars own cells, which overlay flags, and which camera rig is running
  // change on a seat edit — not per frame. Push them only when they actually
  // move, so the steady-state frame really is one call with a dt. Returns the
  // cell owners, in order.
  _syncCells() {
    const ids = this.soloCam || this.followCam ? NO_CELLS : this._order;
    if (ids.length && this.showHud) this._hudHidden = false; // cells with a HUD: it gets placed below
    if (ids !== this._pushedCells) {
      this.display.cells(ids);
      this._pushedCells = ids;
      this._hudDirty = true;
    }
    // …and the same for the cell overlay's two flags, BEFORE the frame draws
    // with them: a mask pushed afterwards would leave the bar under a fresh
    // FINISHED card for one frame.
    if (ids.length) this._syncOverlay(ids);
    const mode = ids.length ? null
        : this._free ? CAM.FREE
        : this.followCam ? CAM.FOLLOW
        : this.coverage ? CAM.COVERAGE
        : this.orbit ? CAM.ORBIT : CAM.STILL;
    if (mode !== null && mode !== this._camMode) { this._camMode = mode; this.display.camera(mode); }
    return ids;
  }

  // UNDRAWN: every frame runs the sim and the scene's bookkeeping exactly as it
  // does, then the renderer's own state (Display.advance) and no draw — everything
  // a frame does before the GPU, at a fraction of its cost. For a driver winding a
  // race faster than it can draw it: the next drawn frame then
  // shows the state drawing every frame would have reached, rubber and chase rigs
  // included. The loop is the same loop, so the gate's clock and the animations it
  // drives keep step too. Pacing and the perf meter are a drawn frame's business.
  setUndrawn(on) { this._undrawn = !!on; }

  // A SCENE NOBODY CAN SEE DOES NOT DRAW. #scene goes transparent (.is-dim)
  // whenever the 3D is not the backdrop. A frame drawn at opacity 0 costs the
  // GPU what a visible one does. A running loop steps undrawn there: the sim,
  // the attract demo and the renderer's own state all keep time, and the first
  // frame drawn on the way back in is the one drawing throughout would have
  // shown. Two holds keep a reveal honest. The canvas must already carry
  // FRESH_FRAMES drawn frames of the CURRENT scene — a build or a resize leaves
  // it holding the old one or nothing. The loop also keeps drawing until the
  // CSS fade-out finishes so the picture stays in motion during the dissolve.
  //
  // A full-screen FROST board over the scene (setCovered) hides it too. What
  // shows through the frost is the canvas's last drawn frame, which the
  // compositor keeps while nothing new is submitted, so that frame has to be
  // the settled one: the board keeps drawing for COVER_SETTLE_MS while a held
  // field's chase rig closes on the parked car. After that only the ambient
  // motion under the frost's blur and wash (theme.css --frost) stops.
  _hiddenIdle(t) {
    let hidden = false;
    if (!this._covers.size) this._coveredSince = null;
    else {
      if (this._coveredSince === null) this._coveredSince = t;
      hidden = t - this._coveredSince >= COVER_SETTLE_MS;
    }
    if (!this.container.classList.contains('is-dim')) this._dimSince = null;
    else {
      if (this._dimSince === null) {
        this._dimSince = t;
        this._dimFadeMs = (parseFloat(getComputedStyle(this.container).transitionDuration) || 0) * 1000;
      }
      hidden = hidden || t - this._dimSince >= this._dimFadeMs;
    }
    return hidden && this._freshFrames >= FRESH_FRAMES;
  }

  // A full-screen frost board (`key` names it: the pause overlay, the display's
  // own link) went up or came down over the scene. The caller is whoever
  // performs the effect that shows it, so the fact is the model's, not a read
  // of the page's CSS.
  setCovered(key, on) {
    if (on) this._covers.add(key); else this._covers.delete(key);
  }

  // The frame itself, and the only place the perf HUD instruments. The GPU timer
  // brackets THIS call and nothing else: the HUD's own DOM writes and the cell
  // placement below happen outside it, so the number stays a measure of the
  // renderer. (snapshot()/repaint() deliberately go straight to the display —
  // they re-present a frame that was already paid for.)
  _renderFrame(dt, cells) {
    this.perf.setCells(cells);
    this.perf.gpuBegin();
    const painted = this.display.frame(this.frozen ? 0 : dt);
    this.perf.gpuEnd();
    if (painted) {
      this._freshFrames++;
      this.onPaint?.();
    }
    // A late join can still be rebuilding the field on a ready track.
    // Never lift the cover for a frame from the previous roster.
    if (this.onGridPaint && !this._rebuilding && (painted || !this.display.built)) {
      const reveal = this.onGridPaint;
      this.onGridPaint = null;
      reveal();
    }
    // ONLY WITH A READER. The CPU term feeds the panel and the benched log and
    // nothing else — the scale rule does not use one — so an unwatched frame
    // does not pay for the profile read (PerfHud's `watching`).
    if (this.perf.watching) this.perf.cpu(this.display.profileTotal());
  }

  // A paced fixed step's share of this refresh (setFixedStep): the whole steps of
  // wall time that have passed, all but the last wound on undrawn here. False when
  // none has, and the refresh is skipped. The backlog is capped, so a stalled tab
  // comes back slow rather than winding through the stall.
  _pace(t, rawMs) {
    const stepMs = this._fixedDt * 1000;
    this._paceMs = Math.min(this._paceMs + Math.max(rawMs, 0), 15 * stepMs);
    const steps = Math.floor(this._paceMs / stepMs);
    this._paceMs -= steps * stepMs;
    if (steps > 1) this.fastForward(steps - 1);
    if (steps) return true;
    this._last = t;
    this._scheduleNext();
    return false;
  }

  // Tail of every iteration: idle if asked, else queue the next frame. Not inside
  // fastForward, whose turns are its own and queue nothing.
  _scheduleNext() {
    if (this._winding) return;
    // Post-present hook — the drawing buffer still holds this frame's pixels, so
    // a same-task canvas readback here works.
    if (this.onAfterFrame) this.onAfterFrame();
    if (this._idleAfterFrame) { this._idleAfterFrame = false; this._running = false; return; }
    this._requestFrame();
  }
}
