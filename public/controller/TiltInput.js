// TiltInput — phone steering + braking for the Tiny Track Party controller.
//
// Steering is absolute (no recentering): we read DeviceOrientation, rebuild the
// gravity vector, and steer by how far gravity points toward the screen's right
// edge:  tip = asin(gRight).  That is the phone's tip about the LEVEL axis
// pointing away from the player, so both gestures read 1:1 in their own hold:
// held flat, the doodle-jump lean (dip one end); held upright, the steering-wheel
// twist (turn about the screen normal). In between, either reads softer — 20° of
// either at a 45° hold reads ~14° — and nothing ever reads more than the hand
// moved. Both gestures, one signal, no mode switch.
//
// Not the roll atan2(gRight, -gz): that divides by the hold's flatness and runs
// away upright, so a wheel twist hit full lock in a few degrees. Read it off
// gravity, never raw beta: the landscape wheel grip sits at gamma = ±90, where
// tipping past vertical flips beta by 180°.
//
// The tip is read in the SCREEN's current frame, not the phone's native one: we take
// the device-frame gravity vector and rotate its x/y by screen.orientation.angle,
// so "lean toward the right of whatever you're looking at" steers right whether the
// UI is portrait or landscape. Hold the phone any way up and the steering tracks
// the visible up-direction — the OS auto-rotating the UI rotates the steering
// reference WITH it (so they stay consistent), and orientation-locking just pins
// both. In portrait (angle 0) this collapses to the native frame.
//
// iOS 13+ needs requestPermission() from a user gesture (call enableMotion() in a
// tap handler). HTTPS is required for sensors. Permission is not delivery,
// though: a granted-but-silent sensor is the common failure, so after a grant
// the page keeps watching for a first real sample and gives up on it in the
// background (see _watchForSample) rather than holding the join for it.
//
// Braking: a held BRAKE button. Held → brake = BRAKE_LEVEL; the engine reads it
// as a target speed of (1 - BRAKE_LEVEL) × top speed, so a full hold (1) bleeds
// the car all the way down to a standstill. A TAP drifts instead (see
// DRIFT_TAP_MS): a hold always brakes.
//
// BUTTON steering mode (setMode('buttons')): the sensor is ignored and the two
// on-screen ‹ › buttons steer BINARY — full lock left/right, no ramp (ramps were
// tried and read as two steps anyway). Holding BOTH is the brake: pressed
// together it brakes straight, one added to the other keeps steering toward the
// first (see CHORD_SIMUL_MS). Same {s,b,u,h,d} frame either way; the display never
// knows which mode a phone is in.
//
// Fallbacks (no tilt / desktop / permission denied): arrow keys or A/D steer,
// Space/Down brake. Steer = tip + keys (so the loop is testable headlessly).
// Emits {s,b,u,h,d} to onControl on every sensor sample and on every button/key
// edge — the InputGate downstream decides what actually reaches the wire — with
// a SEND_HZ interval kept as the idle heartbeat and the no-sensor fallback.

const SEND_HZ = 25;

// The three steering numbers below are MANIFEST values: they belong to the
// shared steering contract in shared/protocol.js (STEER), because the display's
// sim and the CONTROL send gate are sized against them. They are re-declared
// here rather than read from `window.STEER` because protocol.js is a classic
// script (the controller page loads it with <script src> before any module) and
// this file is documented importable headlessly by the Node suites — so they are
// EXPORTED instead, and tests/config-drift.test.js fails if either copy moves
// without the other.
export const ROLL_LOCK = 24;      // degrees of left/right tip for full lock
export const DEADZONE = 0.06;     // normalized steer ignored around centre
// Single light low-pass on the steer output: just enough to take the edge off
// sensor jitter (raw DeviceOrientation twitches ~1-2° even held still) without
// the lag of a heavier filter. Higher = snappier; set to 1 for fully raw.
// Applied once per emitted sample; since samples follow the sensor events, the
// filter converges at sensor rate (~24 ms to 50% at 60 Hz), while its per-sample
// noise halving — the property the gate's dead-band is derived from — is a
// function of the alpha alone and doesn't move with the event rate. It cannot be
// dropped outright: raw wobble (1-2° over ROLL_LOCK) clears GATE_THRESHOLD, so
// an unfiltered stream would chatter packets from a phone lying still.
export const SMOOTH = 0.5;
// The lean a tap slides the car from (game.cc): a brake press made at it or
// past is undecided until DRIFT_TAP_MS tells a tap from a hold. At 0 that is
// every press: the steer may follow the tap (the slide waits a grace for it).
export const DRIFT_START = 0;

const BRAKE_LEVEL = 1.0;   // held brake decelerates the car to a full stop

// Two thumbs aimed at "both at once" land 20-60 ms apart and rarely past 100 ms,
// while adding the brake to a held steer comes a deliberate beat later. Inside
// this window the ‹ › chord brakes straight; outside it the first-held side keeps
// steering, so the chord is a press made leaning: a tap drifts, a hold brakes
// (DRIFT_TAP_MS).
// Decided on the second press, so it never delays an input.
export const CHORD_SIMUL_MS = 100;

// A brake press made at DRIFT_START is undecided until it ends or this long
// has passed: let go sooner and it was a TAP, which bumps the drift counter
// `d` (the sim slides the car on a change, the way `u` fires an item); held
// on, it is a BRAKE from then until it comes up. A press under DRIFT_START
// brakes at once. Decided HERE because only the phone knows how long the thumb
// was down: the network stretches and squeezes a press the TV sees. A tap is
// about 100 ms; a braking thumb waits this long.
export const DRIFT_TAP_MS = 200;

// How long a listening page has to receive its first USABLE sample before the
// sensor is declared absent. Nothing waits on it — the phone is optimistically
// on tilt meanwhile — so it is set generously: every too-early verdict flashes
// the Settings card to "Not available" and back, while a sensorless phone only
// pays for it with a dead wheel in the lobby.
export const SENSOR_SETTLE_MS = 3000;

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;
const clamp1 = (v) => Math.max(-1, Math.min(1, v));

// The screen's "right" axis expressed in the device's native x/y, keyed by the OS
// rotation angle. Projecting gravity onto this axis (instead of always onto native
// +x) is what makes a left/right lean read the same in portrait and landscape:
// rotate the steering reference with the UI. Equivalent to rotating (x,y) by the
// screen angle — { rx: cosθ, ry: -sinθ } — snapped to the four right angles.
const SCREEN_RIGHT = {
  0:   { rx: 1,  ry: 0 },   // portrait — native frame, unchanged
  90:  { rx: 0,  ry: -1 },  // landscape-primary
  180: { rx: -1, ry: 0 },   // upside-down portrait
  270: { rx: 0,  ry: 1 },   // landscape-secondary
};

export class TiltInput {
  constructor({ onControl, onMotionState, surface }) {
    this.onControl = onControl || (() => {});
    // Called on every motionState change after construction. The background
    // verdict (and a late sample taking it back) lands after the join, so
    // whatever renders the state has to hear about it rather than read it once.
    this.onMotionState = onMotionState || (() => {});
    this.surface = surface || (typeof document !== 'undefined' ? document.body : null);
    this.haveTilt = false;
    // unknown | granted | denied | unsupported. 'unsupported' means THIS PAGE
    // cannot get tilt, however that came about, because nothing downstream can
    // act on the difference: main.js falls back to buttons (onMotionState) and the
    // settings card disables Tilt (modals.js) either way.
    //
    // Only the absent constructor resolves here, without a gesture: no
    // DeviceOrientationEvent means no sensor, ever. Every other route to
    // 'unsupported' — a withheld sensor, a missing gyroscope — can only be found
    // by listening, and _watchForSample finds them all by the one test that matters,
    // whether samples ARRIVE. (A permissions-policy probe was once a second
    // mechanism for the same question, able to disagree with delivery.)
    //
    // EXCEPT on AirConsole, where the constructor says nothing about the sensor:
    // the SDK's device_motion relay is the sensor there (relayOrientation), so an
    // app webview without the constructor still steers by tilt. Stay 'unknown'
    // and let the first relayed sample resolve it.
    this.motionState = (typeof window !== 'undefined' && !window.airconsole
      && !window.DeviceOrientationEvent)
      ? 'unsupported' : 'unknown';

    // latest gravity x/y in the device frame — the screen-right component is all
    // steering reads (overwritten each event; the seed reads as no tip)
    this._g = { x: 0, y: 0 };

    this.mode = 'tilt';    // 'tilt' | 'buttons' (see setMode)
    this._steer = 0;       // smoothed steer output (-1..1)
    this._key = 0;         // keyboard steer (-1/0/1)
    this._keyL = false; this._keyR = false;
    this._btnL = false; this._btnR = false; // on-screen ‹ › steer buttons (buttons mode)
    this._btnLAt = 0; this._btnRAt = 0;     // …and when each went down (the chord rule)
    this._brakeBtn = 0;    // brake from the on-screen BRAKE button (0 or BRAKE_LEVEL)
    this._brakeKey = 0;    // brake from keyboard (0 or BRAKE_LEVEL)
    this._useCount = 0;    // ACTION presses, mod 256 — a wrapping use-counter (see _tick)
    this._press = null;    // the brake press in progress: { at, brake } (see _brakeOf)
    this._tapTimer = null; // decides a held press at DRIFT_TAP_MS with no sample to tick it
    this._driftCount = 0;  // DRIFT taps, mod 256 — wrapping like the use-counter
    this._actKeyDown = false;
    this._actHeld = false; // ITEM is down, on screen or on the keyboard (see holdAction)
    this._actionEnabled = false; // gate: ACTION does nothing unless the slot holds an item (set via setActionEnabled)
    this._timer = null;
    this._gestureAsk = false;  // a re-request is already armed (see _askOnNextGesture)
    this._sampleWatch = null;  // the no-sample timer (see _watchForSample)

    this._onOrient = this._onOrient.bind(this);
    this._bindKeys();
    this._initSurface();
  }

  // Call from a user gesture (e.g. the Join tap). Resolves with the PERMISSION
  // answer; delivery is settled afterwards in the background and reported through
  // onMotionState. A request the platform refused to even put (no gesture behind
  // it) leaves 'unknown' and re-asks on the next tap.
  async enableMotion() {
    // Not on AirConsole: the frame's own sensor is the one AC never feeds, so
    // asking for it can only fail ('denied' on iOS, 'unsupported' once the
    // watch times out). The relay resolves the state there (relayOrientation).
    if (window.airconsole) return this.motionState;
    const DOE = window.DeviceOrientationEvent;
    if (!DOE) return this.motionState; // 'unsupported' since the constructor — nothing to request
    try {
      if (typeof DOE.requestPermission === 'function') {
        // iOS, and Chromium since 153. Only the two ANSWERS are recorded: a
        // 'prompt' resolution (Chromium's, when it could not or did not put the
        // question to the player) is the same non-event as the rejection below.
        const res = await DOE.requestPermission();
        if (res === 'granted' || res === 'denied') this._setMotionState(res);
        else this._askOnNextGesture();
      } else {
        this._setMotionState('granted'); // older Chromium, Android WebView: just attach
      }
    } catch (_) {
      // A REJECTION is not a denial. iOS rejects requestPermission() when the
      // call did not come from a user gesture — which is exactly what a launcher
      // join produces, since the shell owns identity and joins at boot with no
      // tap (main.js). Recording 'denied' there is a ONE-WAY DOOR: the recovery
      // popup's only offer for it is a reload, and the reload re-runs the same
      // gestureless boot. So leave the state unresolved (whose popup face still
      // offers a working "Allow motion") and supply the thing that was actually
      // missing — a gesture.
      this._askOnNextGesture();
    }
    if (this.motionState === 'granted') {
      window.addEventListener('deviceorientation', this._onOrient);
      this._watchForSample();
    }
    return this.motionState;
  }

  _setMotionState(state) {
    if (state === this.motionState) return;
    this.motionState = state;
    this.onMotionState(state);
  }

  // Re-request on the next tap anywhere, for the pages that join without one.
  // `click` rather than a pointer event: it is what WebKit counts as activation,
  // and it survives the pointerdown-preventDefault every drive control does.
  // Capture phase so a stopPropagation upstream can't eat it, and ONE shot — a
  // request that fails again with a real gesture behind it is a real refusal.
  _askOnNextGesture() {
    if (this._gestureAsk || typeof window === 'undefined') return;
    this._gestureAsk = true;
    const once = () => {
      window.removeEventListener('click', once, true);
      this.enableMotion();
    };
    window.addEventListener('click', once, true);
  }

  // Permission is not delivery. A page can hold a granted listener that never
  // fires — an embedder withholding the sensors from the frame (the common one:
  // a cross-origin iframe with no `allow` for them), or hardware that simply
  // has no gyroscope — and downstream that is indistinguishable from having no
  // sensor, so resolve it to 'unsupported' rather than leave a dead steering
  // wheel in tilt mode. Only the ABSENCE of a sample is timed: a sample that
  // lands after the window still takes the verdict back (see _onOrient), so a
  // slow sensor costs a brief fallback, never a stranding. Silence from an
  // UNFOCUSED page proves nothing — Chromium sends it no samples — so the clock
  // starts on focus: a launcher WebView nobody has focused yet would otherwise
  // be judged sensorless until the player's first touch.
  _watchForSample() {
    if (this.haveTilt || this._sampleWatch) return;
    if (!document.hasFocus()) {
      window.addEventListener('focus', () => this._watchForSample(), { once: true });
      return;
    }
    this._sampleWatch = setTimeout(() => {
      this._sampleWatch = null;
      if (!this.haveTilt) this._setMotionState('unsupported');
    }, SENSOR_SETTLE_MS);
  }

  // AirConsole's device_motion relay. The game is a cross-origin iframe that no
  // AC embedder delegates the motion sensors to, so DeviceOrientation never
  // fires in it; the SDK's own page reads the sensors and posts them in. Its
  // alpha/beta/gamma are ORIENTATION ANGLES — the DeviceOrientationEvent
  // triple, measured on a device (held still at a 65° roll, gamma read 65,
  // where a rate would read 0) and confirmed by AirConsole's engineers, though
  // the SDK's JSDoc calls them "gyroscope" — so they take exactly the path a
  // browser's own event does. A relayed sample is also this page's proof of
  // delivery: enableMotion is a no-op on AC, so the first sample resolves it.
  relayOrientation(beta, gamma) {
    this._setMotionState('granted');
    this._onOrient({ beta, gamma });
  }

  _onOrient(e) {
    // Chromium emits one all-null event on sensorless hardware; counting events
    // instead of usable samples would read it as a working sensor.
    if (e.beta == null && e.gamma == null) return;
    this.haveTilt = true;
    // A usable sample after _watchForSample gave up means the sensor was slow,
    // not absent, so take the verdict back. Worth the line because
    // 'unsupported' is otherwise TERMINAL for the page load: the Settings Tilt
    // row it disables is the only way back to tilt, so a single over-eager
    // timeout would strand a working phone on buttons until a reload. (Only
    // reachable while the listener is attached, i.e. permission was granted —
    // the constructor's route to 'unsupported' never attaches one.)
    if (this.motionState === 'unsupported') this._setMotionState('granted');

    // Gravity's x/y (pointing down) in the device frame from the W3C Z-X'-Y''
    // Euler angles. alpha (compass yaw) doesn't tilt gravity, so it drops out —
    // which is exactly why steering needs no compass and no recentering.
    const b = (e.beta || 0) * DEG, g = (e.gamma || 0) * DEG;
    const cb = Math.cos(b), sb = Math.sin(b), sg = Math.sin(g);
    // Store gravity straight from this sample — no smoothing here. The only
    // low-pass is the one on the steer output (SMOOTH), so there's no startup
    // ramp and no stacked latency; "level" is wherever gravity actually points.
    this._g.x = cb * sg;
    this._g.y = -sb;

    // Emit straight from the sensor event: a fresh sample used to sit up to
    // 40 ms waiting for the interval tick, which was the single largest
    // software-added stage of input-to-photon latency. The gate downstream
    // filters sub-threshold wobble, so this raises the wire rate only while
    // the phone is actually moving.
    if (this._timer) this._tick();
  }

  start() {
    if (this._timer) return;
    // Fallback cadence only: sensor events and button/key edges emit directly,
    // so this interval matters just for keyboard-held steering and as the
    // heartbeat that lets the gate's idle/resend rules fire on a still phone.
    const interval = 1000 / SEND_HZ;
    this._timer = setInterval(() => this._tick(), interval);
  }
  // A pause: nothing is emitted until start() again, and everything held stays
  // held. The race goes on after it, so unlike stop() this resets nothing — a
  // use counter back at 0 would read to the display as a press.
  suspend() { clearInterval(this._timer); this._timer = null; }
  stop() {
    this.suspend();
    this._brakeBtn = 0;
    this._btnL = this._btnR = false; // a held ‹/› must not survive into the next race
    // …and neither must a held key whose keyup the page missed (window blurred
    // over race end): a stale _key/_brakeKey would steer/brake the next race.
    this._keyL = this._keyR = false; this._key = 0;
    this._brakeKey = 0;
    this._useCount = 0; // fresh race → restart the counter (display's useSeq resets too)
    this._driftCount = 0; // …and the drift taps' (the display's driftSeq resets too)
    this._endPress();
    this._actKeyDown = false; // clear held-key state so a missed keyup can't suppress the next race's first press
    this._actHeld = false;
  }

  // Steer = tip = asin(gRight) (see the header). gRight is clamped because
  // rounding can push it past 1, and asin of that is NaN.
  _sensorSteer() {
    if (!this.haveTilt) return 0;
    const { x, y } = this._g;
    const { rx, ry } = SCREEN_RIGHT[this._screenAngle()] || SCREEN_RIGHT[0];
    const tipDeg = Math.asin(clamp1(x * rx + y * ry)) * RAD;
    return clamp1(tipDeg / ROLL_LOCK);
  }

  // Degrees the OS has rotated the UI from its natural (portrait) orientation,
  // snapped to {0,90,180,270}. Prefer the modern Screen Orientation API; fall back
  // to the legacy window.orientation (which reports -90, hence the wrap). Absent
  // both (desktop / Node test), assume portrait.
  _screenAngle() {
    const so = (typeof screen !== 'undefined' && screen.orientation
        && typeof screen.orientation.angle === 'number') ? screen.orientation.angle
      : (typeof window !== 'undefined' && typeof window.orientation === 'number'
        ? window.orientation : 0);
    const turned = this._pageTurned() ? 90 : 0;
    return (((Math.round(so / 90) * 90 + turned) % 360) + 360) % 360;
  }

  // AirConsole shows a landscape game on a phone whose own screen is in portrait
  // by turning our frame 90° clockwise with CSS. The player turns the phone to
  // match, so the page is up where landscape-primary would put it while the
  // screen still reports portrait. Seen from in here that is a landscape frame on
  // a portrait screen, which nothing else produces. Asked on every sample: the
  // app can go between the two mid-session.
  _pageTurned() {
    if (typeof window === 'undefined' || !window.airconsole) return false;
    const so = typeof screen !== 'undefined' ? screen.orientation : null;
    const portrait = so && so.type ? so.type.startsWith('portrait')
      : typeof window.orientation === 'number' && window.orientation % 180 === 0;
    return portrait && window.innerWidth > window.innerHeight;
  }

  _tick(now = performance.now()) {
    if (this.mode === 'buttons') {
      // Binary steering: no sensor, no smoothing — an edge IS the value.
      this._steer = 0;
    } else {
      let target = this._sensorSteer();
      // dead-zone the centre, then re-expand so full lock still reaches ±1
      if (Math.abs(target) < DEADZONE) target = 0;
      else target = (target - Math.sign(target) * DEADZONE) / (1 - DEADZONE);
      this._steer += (target - this._steer) * SMOOTH;
      // Snap out of the EMA's asymptote: the filter halves the residual per
      // sample, so it nears a held target but never lands on it — and the tail
      // of a full flick then sits under the send gate's dead-band, reading as a
      // steer bar stuck at ~97% until the idle resend. Once the residual is
      // inside 0.01 (a third of the gate, invisible authority) converge exactly,
      // so full lock and a released centre are values that actually occur.
      if (Math.abs(target - this._steer) < 0.01) this._steer = target;
    }

    const s = clamp1(this._steer + this._key + this._btnSteer());
    const b = this._brakeOf(Math.max(this._brakeBtn, this._brakeKey, this._btnBrake()), s, now);
    // u is a wrapping use-counter: the display fires the held item once each time it
    // CHANGES, so it survives the fastlane's latest-wins drops (a dropped frame just
    // re-delivers the same value) without a separate reliable message.
    // h is the ITEM button held: level state, re-carried every frame like s and b.
    const h = this._actHeld ? 1 : 0;
    this.onControl({ s: +s.toFixed(3), b: +b.toFixed(3), u: this._useCount, h, d: this._driftCount });
  }

  // The brake the car gets for `held` (the button, key or chord, 0 when up),
  // telling a tap from a hold (DRIFT_TAP_MS). A press released inside it was a
  // tap: it bumps the drift counter and never brakes. One released later is
  // no tap even when no tick decided it in time (a late timer, a pause).
  _brakeOf(held, s, now) {
    if (held > 0) {
      if (!this._press) {
        this._press = { at: now, brake: Math.abs(s) < DRIFT_START };
        if (!this._press.brake) {
          this._tapTimer = setTimeout(() => {
            this._tapTimer = null;
            if (this._timer) this._tick();
          }, DRIFT_TAP_MS);
        }
      }
      if (!this._press.brake && now - this._press.at >= DRIFT_TAP_MS) this._press.brake = true;
      return this._press.brake ? held : 0;
    }
    if (this._press && !this._press.brake && now - this._press.at < DRIFT_TAP_MS) {
      this._driftCount = (this._driftCount + 1) & 255;
    }
    this._endPress();
    return 0;
  }

  _endPress() {
    clearTimeout(this._tapTimer);
    this._tapTimer = null;
    this._press = null;
  }

  // The ‹ › buttons' contribution: ±1 while exactly one is held. Both held is
  // the BRAKE chord: pressed together (CHORD_SIMUL_MS) steer reads centre so the
  // car slows straight; one added to the other keeps the first side's lock.
  _btnSteer() {
    if (this._btnL && this._btnR) {
      const lead = this._btnRAt - this._btnLAt; // > 0: ‹ went down first
      if (Math.abs(lead) < CHORD_SIMUL_MS) return 0;
      return lead > 0 ? -1 : 1;
    }
    return (this._btnR ? 1 : 0) - (this._btnL ? 1 : 0);
  }
  _btnBrake() { return this._btnL && this._btnR ? BRAKE_LEVEL : 0; }

  // current steer (for the on-screen steer indicator), and what the brake
  // button is doing (for its rumble): braking, and the drift taps so far
  get state() {
    return {
      steer: clamp1(this._steer + this._key + this._btnSteer()),
      braking: !!(this._press && this._press.brake),
      drifts: this._driftCount
    };
  }

  // Steering input mode. Switching mid-hold releases the other mode's residue:
  // buttons → tilt keeps no stuck ±1, tilt → buttons drops the smoothed lean.
  setMode(mode) {
    this.mode = mode === 'buttons' ? 'buttons' : 'tilt';
    this._btnL = this._btnR = false;
    this._steer = 0;
    if (this._timer) this._tick();
  }

  // On-screen ‹ › steer buttons (buttons mode): held → full lock that side,
  // both → brake (see _btnSteer). Emits on the edge, same as every other button.
  // `now` is injectable so the chord window is testable without a clock.
  pressSteer(side, on, now = performance.now()) {
    if (side === 'left') {
      if (on && !this._btnL) this._btnLAt = now;
      this._btnL = !!on;
    } else {
      if (on && !this._btnR) this._btnRAt = now;
      this._btnR = !!on;
    }
    if (this._timer) this._tick();
  }

  // --- keyboard fallback / testing ---
  _bindKeys() {
    if (typeof window === 'undefined') return;
    const set = (e, down) => {
      // Typing, not steering: swallowing these in the name field ate every
      // a/d/s/e/space and the Enter that submits the form.
      if (e.target.closest?.('input, textarea')) return;
      const k = e.key.toLowerCase();
      // Settings and Pause are reachable with the wheel still active.
      // Keep native button activation, but release a driving key held when
      // the focus moved to a menu.
      if ((k === 'enter' || k === ' ') && e.target.closest?.('button') &&
          !e.target.closest('.drive-controls')) {
        const held = k === 'enter' ? this._actKeyDown : this._brakeKey;
        if (down || !held) return;
      }
      if (down && e.target.closest?.('[aria-modal="true"]')) return;
      if (k === 'arrowleft' || k === 'a') { this._keyL = down; e.preventDefault(); }
      else if (k === 'arrowright' || k === 'd') { this._keyR = down; e.preventDefault(); }
      else if (k === 'arrowdown' || k === ' ' || k === 's') { this._brakeKey = down ? BRAKE_LEVEL : 0; e.preventDefault(); }
      else if (k === 'enter' || k === 'e' || k === 'arrowup') {
        // ACTION (use item): act on edges only, so key auto-repeat doesn't spam.
        if (down !== this._actKeyDown) { this._actKeyDown = down; this.holdAction(down); }
        e.preventDefault(); return;
      }
      else return;
      this._key = (this._keyR ? 1 : 0) - (this._keyL ? 1 : 0);
      if (this._timer) this._tick(); // edge-driven, same as the sensor path
    };
    window.addEventListener('keydown', (e) => set(e, true));
    window.addEventListener('keyup', (e) => set(e, false));
  }

  // Steering is via tilt; the control surface just needs to not scroll/zoom under
  // the player's thumb while they drive.
  _initSurface() {
    if (this.surface) this.surface.style.touchAction = 'none';
  }

  // On-screen BRAKE button: held → brake at the fixed BRAKE_LEVEL, released → 0.
  // Emits on the edge — a brake press must not wait out the interval tick.
  pressBrake(on) {
    this._brakeBtn = on ? BRAKE_LEVEL : 0;
    if (this._timer) this._tick();
  }

  // Enable/disable ACTION — mirrors the held-item slot (main.js drives this from
  // setHeldItem). Gates BOTH input paths (on-screen button AND keyboard) so a press
  // with no item can't bump the counter and ghost-fire at the next race's start.
  setActionEnabled(on) { this._actionEnabled = !!on; }

  // ACTION button: one tap = one item use. Bump the wrapping counter on the press
  // edge and emit immediately — the display fires the held item once per counter
  // change. No-op when no item is held (see setActionEnabled).
  pressAction() {
    if (!this._actionEnabled) return;
    this._useCount = (this._useCount + 1) & 255;
    if (this._timer) this._tick();
  }

  // ACTION going down or up, on screen or on the keyboard. Down is also the
  // press, and held is set first so the two leave in one frame: a banana used
  // while held trails the car until the button comes up.
  holdAction(on) {
    this._actHeld = on;
    if (on) this.pressAction();
    else if (this._timer) this._tick();
  }
}
