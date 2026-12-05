// Which rumble the drive button plays: the DRIFT's (slower, heavier) or the
// BRAKE's. The display's sim decides what the car really does (game.cc's slide
// rule); the phone cannot wait a round trip to feel it, so it runs the same rule
// on its own steer and its own taps (TiltInput tells a tap from a held brake).
// It leaves out the one input it cannot see, the sim's speed gate: a car too
// slow to slide ignores the tap on TV while the phone still rumbles drift.
//
// The rule, as the sim has it: a tap with |steer| at or past DRIFT_START
// slides, and the slide runs on with nothing held; |steer| under DRIFT_END for
// DRIFT_END_GRACE_MS ends it, and so does a held brake, which brakes.
//
// The three are MANIFEST values (protocol.js STEER), re-declared here as
// TiltInput's are because protocol.js is a classic script and this file is
// imported headlessly by the Node suites; tests/config-drift.test.js pins them.
export const DRIFT_START = 0.3;
export const DRIFT_END = 0.1;
export const DRIFT_END_GRACE_MS = 150;

export class DriftFeel {
  constructor() {
    this.reset();
  }

  // A fresh race: TiltInput restarts its tap counter at 0.
  reset() {
    this.drifting = false;
    this._drifts = 0;             // the tap counter last seen
    this._straightSince = null;   // ms the slide's steer went under DRIFT_END
  }

  // One beat: TiltInput.state ({steer, braking, drifts}) and the time in ms.
  // Answers 'drift', 'brake', or null.
  step({ steer, braking, drifts }, now) {
    const s = Math.abs(steer);
    const tapped = drifts !== this._drifts;
    this._drifts = drifts;
    if (braking) {
      this.drifting = false;
      this._straightSince = null;
      return 'brake';
    }
    if (!this.drifting || s >= DRIFT_END) this._straightSince = null;
    if (this.drifting && s < DRIFT_END) {
      this._straightSince ??= now;
      if (now - this._straightSince >= DRIFT_END_GRACE_MS) this.drifting = false;
    } else if (!this.drifting && tapped && s >= DRIFT_START) {
      this.drifting = true;
    }
    return this.drifting ? 'drift' : null;
  }
}
