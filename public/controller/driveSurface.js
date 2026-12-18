// The drive surface: everything that turns the phone into a controller once a
// race is live — the steer bar, the mode's controls (tilt: BRAKE + ACTION;
// buttons: ‹ / ACTION / ›), and the held-item badge that gates ACTION. Grouped
// because they share one idea: the player's eyes are on the big screen, not
// here, so every control confirms itself by FEEL (a buzz, a rumble) rather than
// by anything they would have to look down to read.
//
// The item's IDENTITY is shown on the main display (flashy roulette there); the
// phone stays a clean driving surface. The only controller-side cue is the USE
// button lighting up when you're holding something, plus a light buzz on pickup.

const el = (id) => document.getElementById(id);

let _tilt = null;
let _buzz = () => {};
let _haptics = null;
let _mode = 'tilt';

// --- steering ---
let steerRaf = null;

// The motion chip only means something while TILT is the steering mode — a
// buttons phone never needs the sensor.
//
// Read on the steer beat below rather than off a state change: motionState resolves
// in stages (the permission answer, then the settle window, then a late sample
// that takes the verdict back), so a chip rendered once at any one of those
// moments is a snapshot of a value that keeps moving — which is how it came to
// sit over a phone whose tilt was working fine. `haveTilt` is the honest test:
// permission is not delivery, and it is a granted-but-silent sensor — the dead
// wheel — that this chip exists to explain.
let motionTipUp = false;   // last painted state; the beat writes only on a change
function refreshMotionTip() {
  const show = !!steerRaf && _mode === 'tilt' && !_tilt.haveTilt;
  if (show === motionTipUp) return;
  motionTipUp = show;
  el('motion-tip').classList.toggle('hidden', !show);
}

// `paused`: the pause overlay covers the pad, so the beat and the sends stop
// under it — and nothing else does. Held buttons, the use counter and the fill
// belong to the race and carry on at the resume; stopDriving's reset is for a
// race that is over.
export function startDriving(playerName, paused = false) {
  el('hud-name').textContent = playerName;   // who you are, top-left (mirrors the display cell)
  if (paused) {
    _tilt.suspend();
    _haptics.stopLoop();   // the frame loop that would stop it stops here
    if (steerRaf) cancelAnimationFrame(steerRaf);
    steerRaf = null;
    refreshMotionTip();
    return;
  }
  if (steerRaf) return; // already driving (may have begun during the countdown)
  _tilt.start();
  const fill = el('steer-fill');
  let shown = 0, lastNow = 0;
  steerRaf = requestAnimationFrame(function loop(now) {
    const state = _tilt.state;
    // Eased exactly like the TV's bar (frame_builder.h STEER_BAR_TAU, 50 ms),
    // so it glides between readings however often they come: up to 60 a second
    // from a phone's own sensor, ~10 through AirConsole's iOS relay.
    const dt = lastNow ? now - lastNow : 0;
    lastNow = now;
    const next = Math.abs(state.steer - shown) < 0.001 ? state.steer
      : shown + (state.steer - shown) * (1 - Math.exp(-dt / 50));
    if (next !== shown) {
      shown = next;
      fill.style.transform = `translateX(${shown * 50}%)`;
    }
    refreshMotionTip();
    rumble(state);   // a lean can start or end a drift under a held button
    steerRaf = requestAnimationFrame(loop);
  });
}

export const isDriving = () => !!steerRaf;

export function stopDriving() {
  _tilt.stop();
  _drifts = 0;           // the stop restarts the tap counter: no tap
  rumble();            // never leave the motor humming if BRAKE was held at race end
  if (steerRaf) cancelAnimationFrame(steerRaf);
  steerRaf = null;
  releaseSteerButtons();
  refreshMotionTip();   // the beat has stopped; leave the chip down and the flag honest
}

// --- input mode ---
// Applies the steering mode everywhere it shows: the TiltInput signal path and
// the #game mode class the CSS keys the controls off. Called at boot with the
// stored preference and live from the Settings seg.
export function setInputMode(mode) {
  _mode = mode === 'buttons' ? 'buttons' : 'tilt';
  _tilt.setMode(_mode);
  const game = el('game');
  game.classList.toggle('mode-tilt', _mode === 'tilt');
  game.classList.toggle('mode-buttons', _mode === 'buttons');
  releaseSteerButtons();
}

// --- held item / ACTION gating ---
// Names map to .is-<id> livery classes in controller.css.
const ITEM_LABEL = { boost: 'BOOST', banana: 'BANANA', rocket: 'ROCKET', monster: 'MONSTER' };
let _heldItem = undefined;

export function setHeldItem(item) {
  if (item === _heldItem) return;            // only react on a change
  _heldItem = item;
  const actionBtn = el('action-btn');
  // A banana held with the button down empties the slot under the thumb. The
  // button stays live until it comes up: a disabled button may never see its
  // pointerup, and the banana would ride the bumper for the rest of the race.
  if (item || !actionBtn.classList.contains('held')) actionBtn.disabled = !item;
  _tilt.setActionEnabled(!!item);            // gate BOTH the button and the keyboard ACTION
  actionBtn.setAttribute('aria-label', item ? `Use ${ITEM_LABEL[item] || item}` : 'Use item');
  if (item) _buzz('item');               // eyes-free "you picked something up" (look at the TV for what)
}

// Leaving the room: force the next setHeldItem(null) through the change guard, so
// the button really does go dark for the next race.
export function resetHeldItem() {
  _heldItem = undefined;
  setHeldItem(null);
}

// --- the drive button's feel ---
// BRAKE (or the ‹ › chord) rumbles the brake's light ABS ticking while a held
// press brakes, and a tap taken as a drift gets one tick. No rumble for the
// slide itself: it runs on with nothing held, so a rumble had nothing on the
// phone to end it but the phone's own guess at the sim's slide.
let _drifts = 0;   // TiltInput's tap counter at the last beat

function rumble({ braking, drifts } = _tilt.state) {
  if (drifts !== _drifts) { _drifts = drifts; _buzz('drift'); }
  if (braking) _haptics.startLoop();
  else _haptics.stopLoop();
}

// --- the ‹ › steer buttons (buttons mode) ---
// Held → full lock that side; BOTH held is the brake chord, confirmed by the
// same continuous rumble the tilt-mode BRAKE runs (one motor, one meaning).
const _steerHeld = { left: false, right: false };

function pressSteer(side, on) {
  if (_steerHeld[side] === on) return;
  _steerHeld[side] = on;
  el(side === 'left' ? 'steer-left' : 'steer-right').classList.toggle('held', on);
  _tilt.pressSteer(side, on);
  const braking = _steerHeld.left && _steerHeld.right;
  rumble();
  if (on && !braking) _buzz('steer');        // light tick on a steer press; the chord gets the rumble
}

function releaseSteerButtons() {
  pressSteer('left', false);
  pressSteer('right', false);
}

export function initDriveSurface({ tilt, buzz, haptics }) {
  _tilt = tilt; _buzz = buzz; _haptics = haptics;

  // A long press anywhere on the race screen does nothing: Android's context
  // menu buzzes an OS haptic ~500ms into every hold, and iOS's selection raises
  // the Copy menu. #game's CSS covers both; these hold where an engine ignores it.
  const game = el('game');
  game.addEventListener('contextmenu', (e) => e.preventDefault());
  game.addEventListener('selectstart', (e) => e.preventDefault());
  // iOS runs its long-press gesture (selection, loupe, callout) off the TOUCH
  // stream, which pointerdown's preventDefault below never reaches; touchstart's
  // does. Only on the drive buttons, which act on pointerdown: anywhere else it
  // would also swallow the tap's click.
  for (const id of ['brake-btn', 'steer-left', 'steer-right', 'action-btn']) {
    el(id).addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
  }

  // BRAKE — a tap drifts, a hold brakes at the fixed rate (TiltInput). The
  // rumble runs while a hold brakes and a tap gets one tick: the player's
  // eyes-free confirmation (they're watching the car on the main display, not
  // the phone).
  const brakeBtn = el('brake-btn');
  const pressBrake = (on) => {
    _tilt.pressBrake(on);
    rumble();
    brakeBtn.classList.toggle('held', on);
  };
  brakeBtn.addEventListener('pointerdown', (e) => { e.preventDefault(); pressBrake(true); });
  brakeBtn.addEventListener('pointerup', () => pressBrake(false));
  brakeBtn.addEventListener('pointercancel', () => pressBrake(false));
  brakeBtn.addEventListener('pointerleave', () => pressBrake(false));

  // ‹ › — hold to steer, both for the brake chord. pointerleave releases too:
  // a thumb sliding off the sticker must not leave the car locked hard over.
  for (const side of ['left', 'right']) {
    const btn = el(side === 'left' ? 'steer-left' : 'steer-right');
    btn.addEventListener('pointerdown', (e) => { e.preventDefault(); pressSteer(side, true); });
    btn.addEventListener('pointerup', () => pressSteer(side, false));
    btn.addEventListener('pointercancel', () => pressSteer(side, false));
    btn.addEventListener('pointerleave', () => pressSteer(side, false));
  }

  // ACTION (use item) — one tap = one use. Bumps the wrapping use-counter the next
  // CONTROL frame carries, and holds `h` while the button is down (a banana
  // trails until release, and a thumb sliding off the button is a release);
  // disabled (and ignored) while the slot is empty.
  const actionBtn = el('action-btn');
  actionBtn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (actionBtn.disabled) return;
    _tilt.holdAction(true); _buzz('use'); actionBtn.classList.add('held');
  });
  const releaseAction = () => {
    _tilt.holdAction(false); actionBtn.classList.remove('held');
    if (!_heldItem) actionBtn.disabled = true;
  };
  actionBtn.addEventListener('pointerup', releaseAction);
  actionBtn.addEventListener('pointercancel', releaseAction);
  actionBtn.addEventListener('pointerleave', releaseAction);
}
