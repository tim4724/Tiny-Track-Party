// The web's rAF clock: how far a callback steps the scene, and which callbacks
// DRAW when the render scale's divisor is above 1.
//
// THE STEP. Chrome on macOS stamps rAF ±1 ms around the vsync while frames
// reach the glass whole vsyncs apart, so the raw delta moved the cars unevenly
// between evenly spaced pictures, a fore-aft shimmer at speed. The web has no
// API for the panel's rate, so a delta is snapped to whole vsyncs of one of
// the rates panels run at (PANEL_HZ), never of a period learned off the
// deltas: a learned one can settle on the frame cadence instead of the panel's,
// and on a loaded 120 Hz panel one sat at 37 ms and stepped 50 ms frames as 37.
// A plain average of the deltas would smear a dropped frame over the next ten.
// Snapping to the rates panels run at, and paying back what it withholds, is
// Tyler Glaiel's ("How to make your game run at 60fps",
// https://medium.com/@tglaiel/how-to-make-your-game-run-at-60fps-24c61210fe75).
//
// ONE RATE AT A TIME. Under the stamps' jitter the rates' frame lengths are too
// close to snap to whichever is nearest (20 ms at 50 Hz, 20.8 at 144), so the
// rate whose whole vsyncs fit the recent deltas best is the one snapped to.
// A delta more than SNAP_MS off that rate's vsyncs, a stall and the first
// frame step raw. What snapping withholds (a 59.94 Hz panel's 16.683 ms
// snapped to 16.667) is paid back a little each frame, so the scene's clock
// keeps to the wall's; the payback never takes a step past SNAP_MS either.
//
// NO GRID, NO SNAP. A variable-refresh panel shows each frame when it is ready,
// so its deltas are already the display's own and sit on no rate's vsyncs.
// Snapped, most of them would be bent toward 144 Hz's fine grid. Stamp jitter
// alone leaves the right rate within ~0.3-0.7 ms of the deltas on average,
// while arbitrary deltas sit ~1.7 ms from the best of them, so past
// NO_GRID_MS every delta steps raw.
const PANEL_HZ = [50, 60, 120, 144];
const SNAP_MS = 2.5;
const NO_GRID_MS = 1.2;
const DECAY = 0.95;   // the fit's memory: about 20 frames

const whole = (ms, periodMs) => Math.max(1, Math.round(ms / periodMs)) * periodMs;

export class FrameClock {
  constructor() {
    // Recent deltas' decayed distance from each rate's vsyncs, starting at the
    // no-grid line so the first deltas decide.
    this._fit = PANEL_HZ.map(() => NO_GRID_MS / (1 - DECAY));
    this._owed = 0;   // ms the snapped steps have fallen behind the stamps
  }

  // The step, in ms, for a callback `rawMs` after the last.
  step(rawMs) {
    if (!(rawMs > 0) || rawMs > 100) return Math.max(rawMs, 0);
    let best = 0;
    for (let i = 0; i < PANEL_HZ.length; i++) {
      this._fit[i] = this._fit[i] * DECAY + Math.abs(rawMs - whole(rawMs, 1000 / PANEL_HZ[i]));
      if (this._fit[i] < this._fit[best]) best = i;
    }
    const snapped = whole(rawMs, 1000 / PANEL_HZ[best]);
    if (this._fit[best] * (1 - DECAY) > NO_GRID_MS || Math.abs(rawMs - snapped) > SNAP_MS) return rawMs;
    const stepMs = Math.min(rawMs + SNAP_MS, Math.max(rawMs - SNAP_MS, snapped + this._owed * 0.02));
    this._owed += rawMs - stepMs;
    return stepMs;
  }
}

// THE PRESENTS.
//
// The divisor is "present every Nth vsync" (native/libttp-runtime/ttp/render_scale.h),
// 2 on the host's Quality choice. The TV shells perform it on hardware ticks,
// which are vsyncs; rAF is the one tick that can arrive a vsync late under
// load, so the web counts vsyncs by TIME off the stamps rather than counting
// callbacks: a callback draws when the whole-vsync distance from the last
// present reaches the divisor, which is the earliest any callback can. Rounding
// to whole periods is what makes it immune to the ±1 ms the stamps jitter by.
// public/display/CLAUDE.md has what counting callbacks cost.
//
// Dependency-free so tests/present-pacer.test.js can drive it with a stamp train.
export class PresentPacer {
  constructor() { this._lastT = -Infinity; }

  // `t` is this callback's stamp, `periodMs` the panel period or 0 when none is
  // known (the first frame, the frame after a stall) — an unknown period draws,
  // which is what a stall wants anyway. Records a draw it answers yes to.
  due(t, periodMs, divisor) {
    const draw = !(divisor > 1) || !(periodMs > 0)
        || Math.round((t - this._lastT) / periodMs) >= divisor;
    if (draw) this._lastT = t;
    return draw;
  }
}
