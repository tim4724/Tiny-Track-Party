// Controller picker. Renders baked by scripts/ui-pass/art.py use the same
// starting angle for the high-resolution still and the 24-frame sheet.
// Only the selected car needs the sheet. Its first frame is held until
// decoding completes, and reduced motion keeps the still throughout.
import { assetUrl } from './assetUrl.js';

const BASE = assetUrl('/assets/pit-pass/');

const carStill = (model) => BASE + model + '.webp';
const carSheet = (model) => BASE + model + '.strip.webp';

// Pack the turntable in rows to keep both image dimensions under 4096.
const COLUMNS = 6, ROWS = 4;
export const SPIN_FRAMES = COLUMNS * ROWS;
const SPIN_FPS = 8; // 24 frames / 8 fps = 3s per full turn
const positions = Array.from({ length: SPIN_FRAMES }, (_, i) => {
  const column = i % COLUMNS, row = Math.floor(i / COLUMNS);
  return `${column * 100 / (COLUMNS - 1)}% ${row * 100 / (ROWS - 1)}%`;
});

function spinAllowed() {
  try {
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
  } catch (_) { /* no matchMedia (very old browser) → allow spin */ }
  return true;
}

// ---- shared spin clock ----------------------------------------------------
// Every registered overlay element gets the SAME background-position each tick,
// so all spinning cars are perfectly synchronized regardless of when they were
// added. Disconnected elements drop out automatically; the clock idles when none
// remain. Each tick is timed for the next frame's boundary on the clock, and the
// frame is read off the time (rounded, so a timer a hair early or late still
// names the frame it was set for), so a late tick never slows the turn.
const _spins = new Set();
let _active = true;
let _timer = 0;
let _start = 0;
let _frame = 0;

// Hidden lobby tiles stay connected so the same selection can come back
// after the race. Stop the timer too, including a sheet that decodes late.
export function setCarSpinActive(active) {
  if (active === _active) return;
  _active = active;
  clearTimeout(_timer);
  _timer = 0;
  if (active && _spins.size) {
    _start = performance.now() - _frame * 1000 / SPIN_FPS;
    _tick();
  }
}
function _tick() {
  const t = performance.now();
  const n = Math.round(((t - _start) / 1000) * SPIN_FPS);
  _frame = n % SPIN_FRAMES;
  for (const el of _spins) {
    if (!el.isConnected) { _spins.delete(el); continue; }
    el.style.backgroundPosition = positions[_frame];
  }
  _timer = _spins.size ? setTimeout(_tick, _start + ((n + 1) * 1000) / SPIN_FPS - t) : 0;
}
function registerSpin(el) {
  // Start the first frame's full interval when the sheet becomes visible.
  if (!_spins.size) { _start = performance.now(); _frame = 0; }
  // Onto a running clock's angle at once: its next tick can be most of a spin
  // frame away, and the cut from the still has to land on the shared angle.
  el.style.backgroundPosition = positions[_frame];
  _spins.add(el);
  if (_active && !_timer) _timer = setTimeout(_tick, 1000 / SPIN_FPS);
}

// Take a thumb off the clock — called when a tile's render is retired. A layer
// that is fading out still counts as a turning car, and the replacement
// registering behind it would adopt the outgoing car's angle instead of
// starting from its own still. `spinOff` also cancels a sheet that is still
// loading, so a retired layer cannot rejoin after the fade.
export function releaseSpin(box) {
  const overlay = box.querySelector('.carthumb__spin');
  if (!overlay) return;                          // a still-mode thumb has none
  overlay.dataset.spinOff = '1';
  _spins.delete(overlay);
  if (!_spins.size) { clearTimeout(_timer); _timer = 0; }
}

// Build a car thumbnail node showing the still hero, plus (in spin
// mode) a synchronized turntable overlay that takes over once its sheet is
// DECODED — so there's never a blank frame and the static hero never ghosts
// behind the spin. The takeover is a cut, not a fade: frame 0 is the still, so
// there is nothing to dissolve between, and holding both up at once composites
// the car's translucent ground shadow twice and visibly darkens it. Waiting for
// decode() rather than load is what makes the cut safe — a loaded image is not
// yet a paintable one, and the fade used to be what covered that gap.
// The caller sizes it (the box is width:100% of its container).
export function carThumbNode(model, { spin = false } = {}) {
  const box = document.createElement('div');
  box.className = 'carthumb';

  const still = document.createElement('img');
  still.className = 'carthumb__still';
  still.alt = ''; still.draggable = false; still.decoding = 'async';
  still.src = carStill(model);
  box.appendChild(still);

  if (spin && spinAllowed()) {
    const overlay = document.createElement('div');
    overlay.className = 'carthumb__spin';
    overlay.style.backgroundSize = `${COLUMNS * 100}% ${ROWS * 100}%`;
    box.appendChild(overlay);
    const url = carSheet(model);
    const pre = new Image();
    const takeOver = () => {
      if (!overlay.isConnected || overlay.dataset.spinOff) return;  // tile was replaced before load
      overlay.style.backgroundImage = `url("${url}")`;
      still.style.opacity = '0';                   // one flush: the cut has no frame showing both
      registerSpin(overlay);
    };
    // Keep the still if the browser cannot decode the larger sheet.
    pre.onload = async () => {
      try { if (pre.decode) await pre.decode(); } catch { return; }
      takeOver();
    };
    // Give the still priority on first paint.
    const loadSheet = () => { if (!overlay.dataset.spinOff) pre.src = url; };
    if (still.complete) loadSheet();
    else { still.addEventListener('load', loadSheet, { once: true }); still.addEventListener('error', loadSheet, { once: true }); }
  }
  return box;
}
