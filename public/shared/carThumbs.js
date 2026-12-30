// Controller picker. Renders baked by scripts/ui-pass/art.py use the same
// starting angle for the high-resolution still and the 24-frame sheet, and both
// wear the player's paint (carArt.js).
// Only the picked car, in the panel, needs the sheet. Its first frame is held until
// the sheet is painted, and reduced motion keeps the still throughout.
import { dressStill, dropLayer, loadSkin, modelId, newStill, paintCar, paintColor } from './carArt.js';

// Pack the turntable in rows to keep both image dimensions under 4096.
const COLUMNS = 6, ROWS = 4;
export const SPIN_FRAMES = COLUMNS * ROWS;
const SPIN_FPS = 8; // 24 frames / 8 fps = 3s per full turn
const FRAME_W = 625, FRAME_H = 485;
const sheets = new WeakMap();   // overlay canvas -> its sheet: { files, layers, color }

// Unpack a sheet's file off the page's own thread, where it held a phone up on
// every new skin. Safari does that for an <img>, Chrome only for its bytes.
async function toBitmap(img) {
  if ('GestureEvent' in window) { await img.decode(); return createImageBitmap(img); }
  return createImageBitmap(await (await fetch(img.src)).blob());
}

// Each is some 30 MB, so only what turns or is about to is kept.
const unpacked = new Map();     // file -> its ImageBitmap, promised
let wanted = [];                // the files last asked for
function unpack(files) {
  wanted = files;
  return Promise.all(files.map((file) => {
    if (!unpacked.has(file)) {
      unpacked.set(file, toBitmap(file));
      unpacked.get(file).catch(() => unpacked.delete(file));   // and tried again
    }
    return unpacked.get(file);
  }));
}
function dropUnused() {
  const used = new Set(wanted);
  for (const el of _spins) if (el.isConnected) sheets.get(el).files.forEach((file) => used.add(file));
  for (const [file, bitmap] of unpacked) {
    if (used.has(file)) continue;
    unpacked.delete(file);
    dropLayer(file);
    bitmap.then((b) => b.close(), () => {});
  }
}

function drawFrame(el, n) {
  // Only this frame: painting the whole sheet for a new skin held a phone up.
  const { layers, color } = sheets.get(el);
  paintCar(el.getContext('2d'), layers, color, (n % COLUMNS) * FRAME_W, Math.floor(n / COLUMNS) * FRAME_H);
  el.dataset.frame = n;
}

export function spinAllowed() {
  try {
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
  } catch (_) { /* no matchMedia (very old browser) → allow spin */ }
  return true;
}

// ---- shared spin clock ----------------------------------------------------
// Every registered overlay element draws the SAME frame each tick,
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
    drawFrame(el, _frame);
  }
  _timer = _spins.size ? setTimeout(_tick, _start + ((n + 1) * 1000) / SPIN_FPS - t) : 0;
}
function registerSpin(el) {
  // Start the first frame's full interval when the sheet becomes visible.
  if (!_spins.size) { _start = performance.now(); _frame = 0; }
  // Onto a running clock's angle at once: its next tick can be most of a spin
  // frame away, and the cut from the still has to land on the shared angle.
  drawFrame(el, _frame);
  _spins.add(el);
  if (_active && !_timer) _timer = setTimeout(_tick, 1000 / SPIN_FPS);
}

// Take a thumb off the clock — called when the panel's render is retired. A layer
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
// PAINTED, so there's never a blank frame and the static hero never ghosts
// behind the spin. The takeover is a cut, not a fade: frame 0 is the still, so
// there is nothing to dissolve between, and holding both up at once composites
// the car's translucent ground shadow twice and visibly darkens it.
// The caller sizes it (the box is width:100% of its container).
export function carThumbNode(model, look, { spin = false } = {}) {
  const box = document.createElement('div');
  box.className = 'carthumb';

  box.appendChild(newStill('carthumb__still'));
  if (spin && spinAllowed()) {
    const overlay = document.createElement('canvas');
    overlay.className = 'carthumb__spin';
    overlay.width = FRAME_W; overlay.height = FRAME_H;
    box.appendChild(overlay);
  }
  dressCarThumb(box, model, look);
  return box;
}

// The skin a turning car had, swept off the new one under it. It turns along
// until it is gone, so the two are one car throughout.
function wipeOff(overlay) {
  const old = overlay.cloneNode();
  sheets.set(old, sheets.get(overlay));
  overlay.after(old);
  registerSpin(old);
  const wipe = old.animate([{ clipPath: 'inset(0)' }, { clipPath: 'inset(0 0 0 100%)' }], { duration: 280, easing: 'ease-in-out' });
  // Cancelled at its end, or Safari keeps the animation and the canvas under it.
  const gone = () => { old.remove(); wipe.cancel(); _spins.delete(old); dropUnused(); };
  wipe.finished.then(gone, gone);
}

// Paint a thumb, or paint it again: a turning car keeps its angle, and what is
// up stays up until the new picture is ready.
export function dressCarThumb(box, model, look) {
  model = modelId(model);
  const key = [model, look.colorIndex, look.skinIndex].join('|');
  if (box.dataset.look === key) return;
  const reskinned = box.dataset.look && box.dataset.look.split('|')[2] !== String(look.skinIndex);
  box.dataset.look = key;
  dressStill(box.querySelector('.carthumb__still'), model, look);
  const overlay = box.querySelector('.carthumb__spin');
  if (!overlay) return;
  const load = () => loadSkin(model, look.skinIndex ?? 0, '.strip');
  load().then(async (files) => {
    while (files.some((file) => !file.src)) files = await load();   // dropped while the rest was loading
    if (box.dataset.look !== key) return;
    const layers = await unpack(files);
    // tile replaced, or painted again, before the sheet was ready
    if (!overlay.isConnected || overlay.dataset.spinOff || box.dataset.look !== key) { dropUnused(); return; }
    const turning = sheets.has(overlay);
    if (turning && reskinned) wipeOff(overlay);
    sheets.set(overlay, { files, layers, color: paintColor(model, look.colorIndex) });
    if (turning) { drawFrame(overlay, _frame); return; }
    box.querySelector('.carthumb__still').style.opacity = '0';   // one flush: the cut has no frame showing both
    registerSpin(overlay);
    dropUnused();
  }).catch(() => {   // no sheet: the still, and never the last skin turning on over it
    if (box.dataset.look !== key || !sheets.has(overlay)) return;
    _spins.delete(overlay);
    sheets.delete(overlay);
    overlay.width = FRAME_W;   // cleared
    box.querySelector('.carthumb__still').style.opacity = '';
  });
}
