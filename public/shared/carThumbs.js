// Controller picker. Renders baked by scripts/ui-pass/art.py use the same
// starting angle for the high-resolution still and the 24-frame strip.
// Only the selected car needs the strip. Its first frame is held until
// decoding completes, and reduced motion keeps the still throughout.
import { assetUrl } from './assetUrl.js';

const BASE = assetUrl('/assets/pit-pass/');

const carStill = (model) => BASE + model + '.webp';
const carStrip = (model) => BASE + model + '.strip.webp';

export const SPIN_FRAMES = 24;
const SPIN_FPS = 8; // 24 frames / 8 fps = 3s per full turn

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
let _timer = 0;
let _start = 0;
let _posX = '';   // the angle the clock last wrote
function _tick() {
  const t = performance.now();
  if (!_start) _start = t;
  const n = Math.round(((t - _start) / 1000) * SPIN_FPS);
  const frame = n % SPIN_FRAMES;
  const posX = (SPIN_FRAMES > 1 ? (frame * 100) / (SPIN_FRAMES - 1) : 0).toFixed(3) + '%';
  for (const el of _spins) {
    if (!el.isConnected) { _spins.delete(el); continue; }
    el.style.backgroundPositionX = posX;
  }
  _posX = posX;
  _timer = _spins.size ? setTimeout(_tick, _start + ((n + 1) * 1000) / SPIN_FPS - t) : 0;
}
function registerSpin(el) {
  // Nothing is turning, so there is no phase to keep: rewind the clock and let
  // this car pick up from the still it is standing on. Gated on the SET, not on
  // `_timer` — a tick can still be scheduled for a set the last car just left.
  if (!_spins.size) { _start = 0; _posX = ''; }
  // Onto a running clock's angle at once: its next tick can be most of a spin
  // frame away, and the cut from the still has to land on the shared angle.
  el.style.backgroundPositionX = _posX;
  _spins.add(el);
  if (!_timer) _timer = setTimeout(_tick, 0);
}

// Take a thumb off the clock — called when a tile's render is retired. A layer
// that is fading out still counts as a turning car, and the replacement
// registering behind it would adopt the outgoing car's angle instead of
// starting from its own still. `spinOff` also cancels a strip that is still
// loading, so a retired layer cannot rejoin after the fade.
export function releaseSpin(box) {
  const overlay = box.querySelector('.carthumb__spin');
  if (!overlay) return;                          // a still-mode thumb has none
  overlay.dataset.spinOff = '1';
  _spins.delete(overlay);
}

// Build a car thumbnail node showing the still hero, plus (in spin
// mode) a synchronized turntable overlay that takes over once its strip is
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
    // The strip is SPIN_FRAMES cells wide; sizing the sprite here keeps the
    // count out of theme.css.
    overlay.style.backgroundSize = (SPIN_FRAMES * 100) + '% 100%';
    box.appendChild(overlay);
    const url = carStrip(model);
    const pre = new Image();
    const takeOver = () => {
      if (!overlay.isConnected || overlay.dataset.spinOff) return;  // tile was replaced before load
      overlay.style.backgroundImage = `url("${url}")`;
      still.style.opacity = '0';                   // one flush: the cut has no frame showing both
      registerSpin(overlay);
    };
    // decode() resolves when the pixels are ready to paint; either outcome hands
    // over, since a decode that failed on a strip the browser already loaded is
    // no reason to sit on the still forever.
    pre.onload = () => { if (pre.decode) pre.decode().then(takeOver, takeOver); else takeOver(); };
    // The strip waits for the still. It is ~20x the still's bytes, and fetched
    // beside it on a phone's first paint it starves the very picture the player
    // is looking at (the still is the controller page's largest paint). Either
    // outcome lets it go, as above: a still that failed is no reason not to spin.
    const loadStrip = () => { if (!overlay.dataset.spinOff) pre.src = url; };
    if (still.complete) loadStrip();
    else { still.addEventListener('load', loadStrip, { once: true }); still.addEventListener('error', loadStrip, { once: true }); }
  }
  return box;
}
