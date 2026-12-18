'use strict';
// Headless verification of the controller's tilt→steer mapping, with the focus on
// ORIENTATION ROBUSTNESS: the same physical "lean toward the right of the screen"
// gesture must steer right whether the UI is portrait, landscape, or upside-down.
// We feed raw DeviceOrientation samples (beta/gamma) through _onOrient and read the
// normalized steer out of _sensorSteer, faking screen.orientation.angle per case.
const test = require('node:test');
const assert = require('node:assert/strict');

// TiltInput is a browser ES module but is written to construct headlessly (window/
// document guards). Load it dynamically like the other suites.
let TiltInput, SENSOR_SETTLE_MS, CHORD_SIMUL_MS, DRIFT_TAP_MS;
test.before(async () => {
  ({ TiltInput, SENSOR_SETTLE_MS, CHORD_SIMUL_MS, DRIFT_TAP_MS } = await import('../public/controller/TiltInput.js'));
});

// _screenAngle reads the `screen` global; set/clear it around each case so the
// faked orientation can't leak between tests.
function withScreenAngle(angle, fn) {
  const had = Object.prototype.hasOwnProperty.call(globalThis, 'screen');
  const prev = globalThis.screen;
  globalThis.screen = { orientation: { angle } };
  try { return fn(); } finally {
    if (had) globalThis.screen = prev; else delete globalThis.screen;
  }
}

// Drive one orientation sample in, read the steer out. ROLL_LOCK is 24°, so a 12°
// effective tip lands at exactly ±0.5 — a clean fixture clear of the 0.06 deadzone.
function steerFor({ angle, beta, gamma }) {
  return withScreenAngle(angle, () => {
    const t = new TiltInput({});
    t._onOrient({ beta, gamma });
    return t._sensorSteer();
  });
}

const HALF = 0.5; // 12° / ROLL_LOCK(24°)
const EPS = 1e-9;

test('no reading yet → neutral steer', () => {
  const t = new TiltInput({});
  assert.equal(t._sensorSteer(), 0);
});

test('portrait (0°): a right roll (gamma>0) steers right, left steers left', () => {
  assert.ok(Math.abs(steerFor({ angle: 0, beta: 0, gamma: 12 }) - HALF) < EPS);
  assert.ok(Math.abs(steerFor({ angle: 0, beta: 0, gamma: -12 }) + HALF) < EPS);
});

test('portrait: pure pitch (beta) does NOT steer', () => {
  assert.ok(Math.abs(steerFor({ angle: 0, beta: 25, gamma: 0 })) < EPS);
  assert.ok(Math.abs(steerFor({ angle: 0, beta: -25, gamma: 0 })) < EPS);
});

test('landscape-primary (90°): the screen-right lean rides the pitch axis', () => {
  // Held in landscape-primary, "dip the screen's right edge" is a device pitch
  // (beta>0). It must steer right — and pure native roll (gamma) must NOT steer.
  assert.ok(Math.abs(steerFor({ angle: 90, beta: 12, gamma: 0 }) - HALF) < EPS);
  assert.ok(Math.abs(steerFor({ angle: 90, beta: -12, gamma: 0 }) + HALF) < EPS);
  assert.ok(Math.abs(steerFor({ angle: 90, beta: 0, gamma: 25 })) < EPS);
});

test('landscape-secondary (270°): pitch steers the opposite way to 90°', () => {
  assert.ok(Math.abs(steerFor({ angle: 270, beta: 12, gamma: 0 }) + HALF) < EPS);
  assert.ok(Math.abs(steerFor({ angle: 270, beta: -12, gamma: 0 }) - HALF) < EPS);
});

test('upside-down portrait (180°): the tip steers the opposite way to 0°', () => {
  assert.ok(Math.abs(steerFor({ angle: 180, beta: 0, gamma: 12 }) + HALF) < EPS);
  assert.ok(Math.abs(steerFor({ angle: 180, beta: 0, gamma: -12 }) - HALF) < EPS);
});

test('legacy window.orientation (-90) is honoured when screen.orientation is absent', () => {
  const hadS = Object.prototype.hasOwnProperty.call(globalThis, 'screen');
  const prevS = globalThis.screen;
  const hadW = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const prevW = globalThis.window;
  delete globalThis.screen; // force the fallback path
  // orientation -90 == 270 → landscape-secondary; addEventListener stub so the
  // constructor's _bindKeys (gated on `typeof window`) doesn't blow up.
  globalThis.window = { orientation: -90, addEventListener() {} };
  try {
    const t = new TiltInput({});
    t._onOrient({ beta: 12, gamma: 0 });
    assert.ok(Math.abs(t._sensorSteer() + HALF) < EPS);
  } finally {
    if (hadW) globalThis.window = prevW; else delete globalThis.window;
    if (hadS) globalThis.screen = prevS; else delete globalThis.screen;
  }
});

test('landscape wheel grip: an upright twist reads 1:1, also tipped past vertical', () => {
  // Held upright in landscape-primary (gamma ~80), a 12° wheel twist is beta 12.
  // The roll this replaced divided it by cos(gamma) and read ~51° — full lock.
  assert.ok(Math.abs(steerFor({ angle: 90, beta: 12, gamma: 80 }) - HALF) < EPS);
  // Past vertical the Euler angles flip (beta 168, gamma -80) for the same twist.
  assert.ok(Math.abs(steerFor({ angle: 90, beta: 168, gamma: -80 }) - HALF) < EPS);
});

test('a full twist past the lock still clamps to ±1', () => {
  assert.equal(steerFor({ angle: 0, beta: 0, gamma: 75 }), 1);
  assert.equal(steerFor({ angle: 0, beta: 0, gamma: -75 }), -1);
});

// ---- the _tick output loop: deadzone, brake, the gated ACTION counter, stop() ----
// _tick is the per-frame producer of the {s,b,u} CONTROL frame. We call it directly
// (no real 25 Hz timer) and read the emitted control off an onControl capture.

test('_tick dead-zones a centred lean to zero, but full lock still re-expands to ±1', () => {
  withScreenAngle(0, () => {
    const out = [];
    const t = new TiltInput({ onControl: (c) => out.push(c) });
    t._onOrient({ beta: 0, gamma: 1 }); // ~0.04 normalized, inside the 0.06 dead-zone
    t._tick();
    assert.equal(out.at(-1).s, 0, 'a lean inside the dead-zone steers nothing');
    t._onOrient({ beta: 0, gamma: 75 }); // hard lock
    for (let i = 0; i < 12; i++) t._tick(); // SMOOTH=0.5 converges in a few ticks
    assert.equal(out.at(-1).s, 1, 'full lock LANDS on exactly 1 (the snap kills the EMA asymptote)');
    // ...and releasing to centre lands on exactly 0, for the same reason: the
    // rails must be values that actually occur, or the send gate's dead-band
    // leaves the display's steer bar stuck a few percent short.
    t._onOrient({ beta: 0, gamma: 0 });
    for (let i = 0; i < 12; i++) t._tick();
    assert.equal(out.at(-1).s, 0, 'released centre lands on exactly 0');
  });
});

test('_tick re-expands a mid lean past the dead-zone (lock maps linearly, no lost travel)', () => {
  withScreenAngle(0, () => {
    const out = [];
    const t = new TiltInput({ onControl: (c) => out.push(c) });
    t._onOrient({ beta: 0, gamma: 12 }); // raw sensor steer 0.5 (12°/24°)
    for (let i = 0; i < 20; i++) t._tick();
    const expected = (0.5 - 0.06) / (1 - 0.06); // 0.5, dead-zone removed and re-expanded
    assert.ok(Math.abs(out.at(-1).s - expected) < 0.01, `re-expanded steer ~${expected.toFixed(3)} (got ${out.at(-1).s})`);
  });
});

test('the on-screen BRAKE button feeds b through _tick and clears on release', () => {
  const out = [];
  const t = new TiltInput({ onControl: (c) => out.push(c) });
  t.pressBrake(true); t._tick(1000); t._tick(1000 + DRIFT_TAP_MS);
  assert.equal(out.at(-1).b, 1, 'a held brake reports full BRAKE_LEVEL');
  t.pressBrake(false); t._tick(1500);
  assert.equal(out.at(-1).b, 0, 'releasing the brake reports zero');
});

// A press is a TAP (it drifts: the counter `d` moves) or a HOLD (it brakes
// from DRIFT_TAP_MS on). At a DRIFT_START of 0 a straight press is no
// different: the steer may follow the tap.
test('a brake press: a tap bumps `d` and never brakes, a hold brakes from DRIFT_TAP_MS', () => {
  const out = [];
  const t = new TiltInput({ onControl: (c) => out.push(c) });
  t._key = -1;                                   // full lock left (the keyboard's steer)
  t._brakeBtn = 1; t._tick(1000);
  assert.deepEqual([out.at(-1).b, out.at(-1).d], [0, 0], 'undecided: no brake yet, no tap yet');
  t._brakeBtn = 0; t._tick(1000 + DRIFT_TAP_MS - 1);
  assert.deepEqual([out.at(-1).b, out.at(-1).d], [0, 1], 'let go in time: a tap, and no brake at all');
  t._brakeBtn = 1; t._tick(1500);
  t._brakeBtn = 0; t._tick(1500 + DRIFT_TAP_MS);
  assert.equal(out.at(-1).d, 1, 'a release seen late is no tap, though no tick decided the hold');
  t._brakeBtn = 1; t._tick(2000);
  t._tick(2000 + DRIFT_TAP_MS);
  assert.deepEqual([out.at(-1).b, out.at(-1).d], [1, 1], 'held on: it brakes, and is no tap');
  t._key = 0; t._tick(2500);
  assert.equal(out.at(-1).b, 1, 'a hold stays a brake while it is down, steer or not');
  t._brakeBtn = 0; t._tick(2600);
  assert.deepEqual([out.at(-1).b, out.at(-1).d], [0, 1], 'and its release is no tap');
  t._brakeBtn = 1; t._tick(3000);
  assert.equal(out.at(-1).b, 0, 'a press made straight waits to be told too');
  t._key = 1; t._brakeBtn = 0; t._tick(3050);
  assert.equal(out.at(-1).d, 2, '…and a short one is a tap');
  for (let i = 0; i < 254; i++) { t._brakeBtn = 1; t._tick(4000 + i); t._brakeBtn = 0; t._tick(4000 + i); }
  assert.equal(out.at(-1).d, 0, 'the tap counter wraps at 256, like the use-counter');
  t._brakeBtn = 1; t._tick(5000);
  t.stop();
  assert.deepEqual([t.state.drifts, t.state.braking], [0, false], 'stop() restarts the counter and drops the press');
});

test('ACTION is gated by the held-item slot and bumps the use-counter once per press', () => {
  const out = [];
  const t = new TiltInput({ onControl: (c) => out.push(c) });
  t.pressAction(); t._tick();
  assert.equal(out.at(-1).u, 0, 'with no item, a press does not bump the counter (no ghost-fire)');
  t.setActionEnabled(true);
  t.pressAction(); t._tick();
  assert.equal(out.at(-1).u, 1, 'with an item, a press bumps the counter');
  t.pressAction(); t._tick();
  assert.equal(out.at(-1).u, 2, 'each press bumps exactly once');
});

test('ACTION held carries `h` until it comes up, even after the slot empties under it', () => {
  const out = [];
  const t = new TiltInput({ onControl: (c) => out.push(c) });
  t.setActionEnabled(true);
  t.holdAction(true); t._tick();
  assert.deepEqual([out.at(-1).u, out.at(-1).h], [1, 1], 'the press and the hold leave together');
  t.setActionEnabled(false);   // the held banana left the slot
  t._tick();
  assert.equal(out.at(-1).h, 1, 'still held: the banana trails until release');
  t.holdAction(false); t._tick();
  assert.deepEqual([out.at(-1).u, out.at(-1).h], [1, 0], 'the release clears `h` and fires nothing');
});

test('the ACTION use-counter wraps at 256 (matches the display fire-on-change protocol)', () => {
  const t = new TiltInput({});
  t.setActionEnabled(true);
  for (let i = 0; i < 256; i++) t.pressAction();
  assert.equal(t._useCount, 0, 'the wrapping counter returns to 0 after 256 presses');
});

// ---- button steering mode: binary ±1, both-held = brake, sensor ignored ----

test('buttons mode: ‹/› steer binary full lock, release returns to exact 0', () => {
  const out = [];
  const t = new TiltInput({ onControl: (c) => out.push(c) });
  t.setMode('buttons');
  t.pressSteer('left', true); t._tick();
  assert.equal(out.at(-1).s, -1, 'held ‹ is 100% left, no ramp');
  t.pressSteer('left', false); t.pressSteer('right', true); t._tick();
  assert.equal(out.at(-1).s, 1, 'held › is 100% right');
  t.pressSteer('right', false); t._tick();
  assert.equal(out.at(-1).s, 0, 'released lands on exactly 0');
});

test('buttons mode: the ‹+› chord brakes at full level with the steer centred', () => {
  const out = [];
  const t = new TiltInput({ onControl: (c) => out.push(c) });
  t.setMode('buttons');
  t.pressSteer('left', true, 1000); t.pressSteer('right', true, 1000);
  t._tick(1000); t._tick(1000 + DRIFT_TAP_MS);
  assert.equal(out.at(-1).b, 1, 'both held = full brake');
  assert.equal(out.at(-1).s, 0, 'the chord steers nothing (the car slows straight)');
  t.pressSteer('left', false); t._tick();
  assert.equal(out.at(-1).b, 0, 'lifting one thumb releases the brake');
  assert.equal(out.at(-1).s, 1, '…and the still-held › steers again');
});

test('buttons mode: thumbs landing inside the chord window still brake straight', () => {
  const out = [];
  const t = new TiltInput({ onControl: (c) => out.push(c) });
  t.setMode('buttons');
  t.pressSteer('left', true, 1000);
  t.pressSteer('right', true, 1000 + CHORD_SIMUL_MS - 1);
  t._tick(1100); t._tick(1100 + DRIFT_TAP_MS);
  assert.deepEqual([out.at(-1).s, out.at(-1).b], [0, 1], 'a near-simultaneous chord brakes straight');
});

test('buttons mode: the other button added to a held steer keeps the first side, and taps or brakes', () => {
  const out = [];
  const t = new TiltInput({ onControl: (c) => out.push(c) });
  t.setMode('buttons');
  t.pressSteer('left', true, 1000);
  t.pressSteer('right', true, 1000 + CHORD_SIMUL_MS + 50);
  t._tick(1200);
  assert.deepEqual([out.at(-1).s, out.at(-1).b], [-1, 0], 'held ‹ keeps its lock, and the chord is a press made leaning');
  t._tick(1200 + DRIFT_TAP_MS);
  assert.equal(out.at(-1).b, 1, 'held on, it brakes');
  t.pressSteer('right', false, 1500); t._tick(1500);
  assert.deepEqual([out.at(-1).s, out.at(-1).b, out.at(-1).d], [-1, 0, 0], 'lifting › releases only the brake');
  t.pressSteer('left', false, 1600);
  t.pressSteer('right', true, 1700);
  t.pressSteer('left', true, 2000); t._tick(2000);
  t.pressSteer('left', false, 2100); t._tick(2100);
  assert.deepEqual([out.at(-1).s, out.at(-1).b, out.at(-1).d], [1, 0, 1], '…and the mirror image, tapped: a drift');
});

test('buttons mode ignores the tilt sensor entirely', () => {
  withScreenAngle(0, () => {
    const out = [];
    const t = new TiltInput({ onControl: (c) => out.push(c) });
    t.setMode('buttons');
    t._onOrient({ beta: 0, gamma: 75 }); // hard lean — must not steer
    for (let i = 0; i < 5; i++) t._tick();
    assert.equal(out.at(-1).s, 0, 'a leaned phone steers nothing in buttons mode');
  });
});

test('switching back to tilt drops any held ‹/› so no lock survives the mode change', () => {
  const t = new TiltInput({});
  t.setMode('buttons');
  t.pressSteer('right', true);
  t.setMode('tilt');
  assert.equal(t.state.steer, 0, 'the held › died with the mode');
});

// ---- motionState: 'unsupported' is resolved at construction, without a gesture ----

test("a browser with no DeviceOrientationEvent constructs as 'unsupported'", () => {
  const hadW = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const prevW = globalThis.window;
  globalThis.window = { addEventListener() {} }; // a window, but no sensor API
  try {
    assert.equal(new TiltInput({}).motionState, 'unsupported');
  } finally {
    if (hadW) globalThis.window = prevW; else delete globalThis.window;
  }
});

test("headless (no window at all) stays 'unknown' — Node suites are not sensorless phones", () => {
  assert.equal(new TiltInput({}).motionState, 'unknown');
});

// A fake browser: a window with the sensor API present and a hand-driven
// `deviceorientation` listener list. This is the shape that matters — every case
// below has DeviceOrientationEvent DEFINED, because the whole point is that its
// presence proves nothing about delivery. setTimeout is mocked, so the
// background no-sample timer runs only when a case ticks it.
async function withFakeBrowser(fn) {
  const had = ['window', 'document'].map((k) => [k, Object.prototype.hasOwnProperty.call(globalThis, k), globalThis[k]]);
  const listeners = new Set();
  const clicks = new Set();   // the gesture TiltInput waits for when it was refused one
  const page = { focused: true, onFocus: new Set() };
  globalThis.document = { hasFocus: () => page.focused };
  globalThis.window = {
    DeviceOrientationEvent: function () {},   // present, as on every real browser
    addEventListener: (type, fn2) => {
      if (type === 'deviceorientation') listeners.add(fn2); else if (type === 'click') clicks.add(fn2);
      else if (type === 'focus') page.onFocus.add(fn2);
    },
    removeEventListener: (type, fn2) => {
      if (type === 'deviceorientation') listeners.delete(fn2); else if (type === 'click') clicks.delete(fn2);
    },
  };
  const emit = (e) => { for (const l of [...listeners]) l(e); };
  const tap = () => { for (const l of [...clicks]) l(); };
  const blur = () => { page.focused = false; };
  const focus = () => {
    page.focused = true;
    const once = [...page.onFocus]; page.onFocus.clear();
    for (const l of once) l();
  };
  test.mock.timers.enable({ apis: ['setTimeout'] });
  try { return await fn({ emit, tap, clicks, blur, focus }); } finally {
    test.mock.timers.reset();
    for (const [k, existed, prev] of had) { if (existed) globalThis[k] = prev; else delete globalThis[k]; }
  }
}

// A TiltInput recording every motionState it reports, in order.
function watched() {
  const seen = [];
  const t = new TiltInput({ onMotionState: (s) => seen.push(s) });
  return { t, seen };
}

test('a window WITH the sensor API leaves the state unresolved for the gesture', async () => {
  await withFakeBrowser(() => {
    assert.equal(new TiltInput({}).motionState, 'unknown',
      'the constructor proves nothing about delivery — only listening does');
  });
});

test('a grant answers at once: the phone joins on tilt without waiting for a sample', async () => {
  await withFakeBrowser(async () => {
    const { t, seen } = watched();
    assert.equal(await t.enableMotion(), 'granted', 'delivery is not awaited');
    assert.deepEqual(seen, ['granted']);
  });
});

test("a granted listener that delivers nothing falls back to 'unsupported' after the window", async () => {
  await withFakeBrowser(async () => {
    const { t, seen } = watched();
    await t.enableMotion();
    test.mock.timers.tick(SENSOR_SETTLE_MS - 1);
    assert.equal(t.motionState, 'granted', 'optimistic until the window is out');
    test.mock.timers.tick(1);
    assert.equal(t.motionState, 'unsupported',
      'no sample inside the window means no usable sensor, whatever permission said');
    assert.deepEqual(seen, ['granted', 'unsupported'], 'reported, so an open card can redraw');
  });
});

test('an unfocused page is not judged: the window starts when focus arrives', async () => {
  await withFakeBrowser(async ({ blur, focus }) => {
    const { t } = watched();
    // A launcher WebView nobody has focused yet: Chromium sends it no samples,
    // so its silence says nothing about the sensor.
    blur();
    await t.enableMotion();
    test.mock.timers.tick(SENSOR_SETTLE_MS * 10);
    assert.equal(t.motionState, 'granted');
    focus();
    test.mock.timers.tick(SENSOR_SETTLE_MS);
    assert.equal(t.motionState, 'unsupported', 'silence while focused still counts');
  });
});

test("a sample after the window takes the 'unsupported' verdict back, and says so", async () => {
  await withFakeBrowser(async ({ emit }) => {
    const { t, seen } = watched();
    await t.enableMotion();
    test.mock.timers.tick(SENSOR_SETTLE_MS);
    // A slow sensor, not an absent one. Without this the phone would sit on
    // buttons with the Tilt row disabled — the only way back — until a reload.
    emit({ beta: 10, gamma: 15 });
    assert.equal(t.motionState, 'granted');
    assert.ok(t.haveTilt);
    assert.deepEqual(seen, ['granted', 'unsupported', 'granted']);
  });
});

test("an all-null sample does NOT count as delivery — it still falls back to 'unsupported'", async () => {
  await withFakeBrowser(async ({ emit }) => {
    const { t } = watched();
    await t.enableMotion();
    // Chromium emits exactly one of these on sensorless hardware; counting
    // events instead of usable samples would read it as a working sensor.
    emit({ beta: null, gamma: null });
    test.mock.timers.tick(SENSOR_SETTLE_MS);
    assert.equal(t.motionState, 'unsupported');
    assert.equal(t.haveTilt, false);
  });
});

test('a real sample inside the window keeps the grant: no fallback, nothing more reported', async () => {
  await withFakeBrowser(async ({ emit }) => {
    const { t, seen } = watched();
    await t.enableMotion();
    emit({ beta: 10, gamma: 15 });
    test.mock.timers.tick(SENSOR_SETTLE_MS);
    assert.equal(t.motionState, 'granted');
    assert.ok(t.haveTilt, 'the sample was applied, not just counted');
    assert.deepEqual(seen, ['granted']);
  });
});

test("AirConsole with no DeviceOrientationEvent stays 'unknown' — the SDK's device_motion relay is the sensor there", () => {
  const hadW = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const prevW = globalThis.window;
  globalThis.window = { addEventListener() {}, airconsole: {} };
  try {
    assert.equal(new TiltInput({}).motionState, 'unknown');
  } finally {
    if (hadW) globalThis.window = prevW; else delete globalThis.window;
  }
});

// ---- relayOrientation: AirConsole's device_motion relay ----

// The relay's alpha/beta/gamma are the DeviceOrientationEvent triple (measured
// on a device: held still at a 65° roll they read 65, where a rate reads 0), so
// the claim worth pinning is that a relayed sample IS a browser event: same
// gravity, same steer. And that it resolves the state by itself — on AC the
// frame's own request can only fail (iOS answers 'denied'), and the relay's
// delivery is the proof that counts.
test('a relayed orientation steers exactly like the browser event, whatever the frame was told', () => {
  withScreenAngle(0, () => {
    const relayed = new TiltInput({});
    const native = new TiltInput({});
    relayed.motionState = 'denied';   // the frame's own request refused, as iOS does
    for (let i = 0; i < 40; i++) {
      relayed.relayOrientation(0, 30);
      native._onOrient({ beta: 0, gamma: 30 });
    }
    assert.equal(relayed.motionState, 'granted');
    assert.ok(relayed.haveTilt);
    assert.ok(relayed._sensorSteer() > 0.95, `full lock, got ${relayed._sensorSteer()}`);
    assert.equal(relayed._sensorSteer(), native._sensorSteer());
  });
});

// AirConsole turns a landscape game 90° clockwise with CSS while the phone's own
// screen stays in portrait, so the screen's angle alone names the wrong axis.
test('on AirConsole a landscape page on a portrait screen steers like landscape-primary', () => {
  const steer = ({ airconsole, type, angle, size, beta, gamma, legacy }) => {
    const had = { window: globalThis.window, screen: globalThis.screen };
    const t = new TiltInput({});
    globalThis.window = { airconsole, innerWidth: size[0], innerHeight: size[1], orientation: legacy };
    globalThis.screen = legacy === undefined ? { orientation: { type, angle } } : {};
    try { t._onOrient({ beta, gamma }); return t._sensorSteer(); } finally {
      for (const k of ['window', 'screen']) if (had[k] === undefined) delete globalThis[k]; else globalThis[k] = had[k];
    }
  };
  const near = (got, want) => assert.ok(Math.abs(got - want) < EPS, `got ${got}, want ${want}`);
  const wide = [844, 390];
  // Held sideways (gamma near -80), 12° to the right: beta carries the lean.
  const lean = { beta: 12, gamma: -80 };
  const turned = { airconsole: {}, type: 'portrait-primary', angle: 0, size: wide };
  near(steer({ ...turned, ...lean }), HALF);
  near(steer({ ...turned, ...lean, beta: -12 }), -HALF);
  // The same phone where the app really rotates its screen, both ways up.
  near(steer({ airconsole: {}, type: 'landscape-primary', angle: 90, size: wide, ...lean }), HALF);
  near(steer({ airconsole: {}, type: 'landscape-secondary', angle: 270, size: wide, ...lean }), -HALF);
  // iOS before screen.orientation: only the legacy angle.
  near(steer({ airconsole: {}, size: wide, legacy: 0, ...lean }), HALF);
  near(steer({ airconsole: {}, size: wide, legacy: 90, ...lean }), HALF);
  // A tablet whose natural way up IS landscape is not turned.
  near(steer({ airconsole: {}, type: 'landscape-primary', angle: 0, size: [1280, 800], beta: 0, gamma: 12 }), HALF);
  // And the web page never is: nothing but AirConsole turns it.
  near(steer({ airconsole: undefined, type: 'portrait-primary', angle: 0, size: wide, beta: 0, gamma: 12 }), HALF);
});

test('stop() resets brake + ACTION + keyboard state so the next race cannot inherit a stale press', () => {
  const t = new TiltInput({});
  t.setActionEnabled(true);
  t.pressAction(); t.pressBrake(true);
  // A held ArrowLeft + Space whose keyup the page missed (window blurred over
  // race end). Set directly: headless Node never binds the key listeners.
  t._keyL = true; t._key = -1; t._brakeKey = 1;
  assert.ok(t._useCount > 0 && t._brakeBtn > 0, 'state is set mid-race');
  t.stop();
  assert.equal(t._useCount, 0, 'use-counter reset on stop');
  assert.equal(t._brakeBtn, 0, 'brake reset on stop');
  assert.equal(t._actKeyDown, false, 'held-key flag cleared on stop');
  assert.equal(t._key, 0, 'keyboard steer cleared on stop — a missed keyup must not steer the next race');
  assert.equal(t._keyL, false, 'held-key steer flag cleared on stop');
  assert.equal(t._brakeKey, 0, 'keyboard brake cleared on stop');
});

test('suspend() (a pause) emits nothing and keeps every held state, so start() carries the race on', () => {
  const sent = [];
  const t = new TiltInput({ onControl: (c) => sent.push(c) });
  t.setActionEnabled(true);
  t.start();
  try {
    t.pressAction(); t.pressAction(); t.pressBrake(true);
    t.suspend();
    const n = sent.length;
    t.pressSteer('left', true); t.pressBrake(false); t.pressBrake(true);
    assert.equal(sent.length, n, 'nothing is emitted while suspended');
    // A use counter back at 0 would read to the display as a press.
    assert.equal(t._useCount, 2, 'use-counter kept');
    assert.equal(t._brakeBtn, 1, 'held brake kept');
    t.start();
    t._tick(performance.now() + DRIFT_TAP_MS);
    assert.deepEqual(sent.at(-1), { s: -1, b: 1, u: 2, h: 0, d: 0 }, 'the resume sends the state held through the pause');
  } finally {
    t.stop();
  }
});

// ---- a refused REQUEST is not a refused PERMISSION ----

test("a requestPermission the platform would not even put leaves 'unknown', and re-asks on the next tap", async () => {
  await withFakeBrowser(async ({ emit, tap, clicks }) => {
    // iOS rejects the call outright when no user gesture is behind it — which is
    // what a launcher join produces, since the shell joins at boot with no tap.
    // Recording 'denied' there would be a one-way door: its only recovery is a
    // reload, straight back into the same gestureless boot.
    let gesture = false;
    globalThis.window.DeviceOrientationEvent.requestPermission = () =>
      (gesture ? Promise.resolve('granted') : Promise.reject(new Error('NotAllowedError')));

    const t = new TiltInput({});
    assert.equal(await t.enableMotion(), 'unknown', 'refused a hearing, not refused permission');
    assert.equal(clicks.size, 1, 'the missing gesture is what it now waits for');

    gesture = true;
    tap();
    await Promise.resolve(); await Promise.resolve();   // let the re-request resolve and attach
    emit({ beta: 10, gamma: 15 });
    assert.equal(t.motionState, 'granted', 'the tap supplied what the boot could not');
    assert.ok(t.haveTilt);
    assert.equal(clicks.size, 0, 'one shot — a refusal WITH a gesture behind it is a real one');
  });
});

test("Chromium's 'prompt' resolution is no answer either: 'unknown', re-asked on the next tap", async () => {
  await withFakeBrowser(async ({ emit, tap, clicks }) => {
    // Chromium 153 gained requestPermission() and, where it does not put the
    // question (no gesture, or a headless browser), resolves 'prompt' instead
    // of rejecting. Mapping every non-'granted' answer to 'denied' turned that
    // into the "Motion sensor is blocked" popup on every E2E phone.
    let gesture = false;
    globalThis.window.DeviceOrientationEvent.requestPermission = () =>
      Promise.resolve(gesture ? 'granted' : 'prompt');

    const t = new TiltInput({});
    assert.equal(await t.enableMotion(), 'unknown', "'prompt' is not a decision");
    assert.equal(clicks.size, 1, 'waits for the gesture that lets the platform ask');

    gesture = true;
    tap();
    await Promise.resolve(); await Promise.resolve();
    emit({ beta: 10, gamma: 15 });
    assert.equal(t.motionState, 'granted');
    assert.ok(t.haveTilt);
  });
});

test("an actual 'denied' answer is still a denial", async () => {
  await withFakeBrowser(async ({ clicks }) => {
    globalThis.window.DeviceOrientationEvent.requestPermission = () => Promise.resolve('denied');
    const t = new TiltInput({});
    assert.equal(await t.enableMotion(), 'denied');
    assert.equal(clicks.size, 0, 'the player answered; nothing to re-ask');
  });
});
