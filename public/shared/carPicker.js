// Car picker UI — the controller's "pick your ride" layout, shared by the live
// controller (controller/main.js) and its gallery preview (TestHarness) so the
// two can't drift. The whole roster is a grid of tiles, a picture and a name
// each, and beside it one panel holds the picked car: large, turning, with its
// four ratings. Styling lives in controller.css (.carpick / .car-opt /
// .car-panel).
//
// While the roster was four, every tile carried its own ratings. A tile of an
// eight-car grid has half the room, which left the pips under a millimetre wide
// on a real phone and the cars smaller than their numbers. The panel's rows
// never move, so two cars are compared by tapping between them and watching
// which pips change.
//
// Content is passed in as `cars: [{ id, name, stats }]` — the live controller
// feeds it straight from the relay's room snapshot (so the phone bundles no car
// data of its own), and the gallery falls back to the window globals. Thumbnails
// load by id from the web host (carThumbs.js), never over the relay.

import { carThumbNode, dressCarThumb, releaseSpin } from './carThumbs.js';
import { markFullGame } from './trackPicker.js';
import { t } from './i18n.js';

// Retire the car that was picked by fading it OVER its replacement instead of
// cutting to it. NOT a fade toward the paper: the replacement is already
// underneath at full opacity. `outClass` takes the layer out of the flow
// (controller.css) so the incoming one owns the layout from its first frame.
function retireLayer(old, outClass) {
  // Off the shared spin clock first: a layer that is still registered while it
  // fades keeps the clock turning, and the incoming turntable would then pick
  // up the outgoing car's ANGLE instead of starting from its own still.
  releaseSpin(old);
  old.classList.add(outClass);
  old.setAttribute('aria-hidden', 'true');
  const done = () => old.remove();
  // Its OWN fade ending, not a child's: animationend bubbles, so anything that
  // animates inside the layer would otherwise cut the fade short.
  old.addEventListener('animationend', (e) => { if (e.target === old) done(); });
  // Reduced motion runs no animation, so there is no end to wait for — and a
  // layer left lying over the live one would eat every tap.
  setTimeout(done, 400);
}

// Resolve the car list from the window globals (gallery / no-snapshot fallback).
function carsFromWindow() {
  const models = (typeof window !== 'undefined' && window.CAR_MODELS) || [];
  const names = (typeof window !== 'undefined' && window.CAR_NAMES) || [];
  const resolve = (typeof window !== 'undefined' && window.carStats) || null;
  return models.map((id, i) => ({ id, name: names[i] || ('Car ' + (i + 1)), stats: resolve ? resolve(i) : {} }));
}

// Stats read as a RATING — a named row and five pips, so many of them lit.
// Normalised across the WHOLE roster: the engine stats are multipliers/weights
// with awkward absolute ranges, so what a pip count says is "against the rest
// of the roster", never an absolute. Every row is "more = more" (a full Weight rating =
// heaviest) so they read consistently.
//
// The floor of two reads weak, which is what a car built around a hole has to
// say (protocol.js), and nothing rates one or zero, so no car reads broken.
// Pips are COUNTED where a continuous bar has to be measured, and past six or
// seven of them counting turns back into measuring.
const STAT_PIPS = 5;
const STAT_PIP_FLOOR = 2;
const STAT_ROWS = [
  { lab: 'stat_speed', key: 'vmax' },
  { lab: 'stat_accel', key: 'accel' },
  { lab: 'stat_handling', key: 'turn' }, // turn drives both yaw rate and cornering grip (see protocol.CAR_STATS)
  { lab: 'stat_weight', key: 'mass' }
];
function statDomain(cars) {
  return STAT_ROWS.map(({ key }) => {
    const vals = cars.map((c) => c.stats && c.stats[key]).filter((v) => v != null);
    if (!vals.length) return { lo: 0, span: 1 };
    const sorted = vals.slice().sort((a, b) => b - a);
    const lo = sorted[sorted.length - 1];
    const span = (sorted[0] - lo) || 1;
    // A full rating means CLEARLY the roster's best, not best by a pricing step:
    // unless the leader is ahead of second place by ≥30% of the row's spread,
    // pad the top of the scale so a near-tied lead rates high but not full.
    const gap = sorted.length > 1 ? sorted[0] - sorted[1] : span;
    return { lo, span: span + Math.max(0, 0.3 * span - gap) };
  });
}
// STAT_PIP_FLOOR..STAT_PIPS: the roster's weakest in a row lights the floor.
function statPips(stats, row, d) {
  const norm = ((stats[row.key] || d.lo) - d.lo) / d.span;
  return STAT_PIP_FLOOR + Math.round(norm * (STAT_PIPS - STAT_PIP_FLOOR));
}
// The block's SHAPE: a label and a row of unlit pips per stat, built once and
// only re-lit after that (dressStatPips), so a pick is seen as pips changing.
function buildStatPips() {
  const wrap = document.createElement('div');
  wrap.className = 'car-panel__stats';
  for (const row of STAT_ROWS) {
    const lab = document.createElement('span');
    lab.className = 'stat__lab';
    lab.textContent = t(row.lab);
    lab.setAttribute('aria-hidden', 'true');   // the pips' own label names the row
    wrap.appendChild(lab);
    // The row's value is the pip COUNT, so the rating is announced as one label
    // rather than as five anonymous boxes; dressStatPips rewrites it.
    const pips = document.createElement('span');
    pips.className = 'stat__pips';
    pips.setAttribute('role', 'img');
    for (let k = 0; k < STAT_PIPS; k++) pips.appendChild(document.createElement('i'));
    wrap.appendChild(pips);
  }
  return wrap;
}
// A car with no stats at all (an older display's roster) rates every row at the
// floor rather than leaving the last car's showing.
function dressStatPips(wrap, stats, dom) {
  const rows = wrap.querySelectorAll('.stat__pips');
  STAT_ROWS.forEach((row, k) => {
    const lit = stats ? statPips(stats, row, dom[k]) : STAT_PIP_FLOOR;
    rows[k].setAttribute('aria-label', t('stat_value', { stat: t(row.lab), n: lit, of: STAT_PIPS }));
    // `--k` is a pip's turn, counted from the old value to the new one, so the
    // row fills or empties as one bar (controller.css).
    const was = rows[k].querySelectorAll('.is-on').length;
    rows[k].querySelectorAll('i').forEach((pip, n) => {
      pip.style.setProperty('--k', Math.max(0, lit > was ? n - was : was - 1 - n));
      pip.classList.toggle('is-on', n < lit);
    });
  });
}

// Render the picker into `gridEl`. Tapping a tile calls onPick(i). `canPick:
// false` renders it read-only (tiles disabled) — a READY player's car is locked
// until they un-ready, mirroring the race picker's gate. `cars` is the
// display-authoritative roster; omit to fall back to the window globals
// (gallery). `look` holds the player's colorIndex, worn by every car on offer,
// each in its own of `skins` (a skinIndex a car). An older display sends no
// paint, so `look` is empty and each car keeps its kit colour. `skinEl` holds
// the skins, which stand on the panel, under the car they change.
export function buildCarPicker({ gridEl, selected, onPick, canPick = true, cars, look = {}, skins = [], skinEl }) {
  if (!gridEl) return;
  const list = (cars && cars.length) ? cars : carsFromWindow();
  if (!list.length) return;
  const sel = Math.max(0, Math.min(selected | 0, list.length - 1));
  const wears = (i) => ({ ...look, skinIndex: skins[i] });

  // BUILT per roster, DRESSED per pick — the same split the race page's grid
  // uses (shared/trackPicker.js), and here for the same reason: a render is
  // driven by a room snapshot arriving, which is to say by the network, at a
  // moment the player's finger is on the glass. A tile that is rebuilt is the
  // tile you are pressing being destroyed by its own tap. Every snapshot
  // re-sends the catalogue as a FRESH object, so change is detected by value.
  // `canPick` is in the signature because it changes the tiles' `disabled`,
  // which is shape.
  const sig = JSON.stringify([list.map((c) => [c.id, c.name, c.stats]), !!canPick]);
  if (gridEl.dataset.sig !== sig) {
    gridEl.dataset.sig = sig;
    const tiles = list.map((car, i) => buildTile(car, wears(i), canPick, onPick && (() => onPick(i))));
    tiles.slice(FREE_CARS).forEach(markFullGame);
    gridEl.replaceChildren(...tiles, buildPanel(skinEl));
    // Two rows whatever the roster: an older display still offers four cars.
    gridEl.style.setProperty('--car-cols', Math.ceil(list.length / 2));
  }

  gridEl.querySelectorAll('.car-opt').forEach((btn, i) => {
    btn.classList.toggle('car-opt--mine', i === sel);
    if (i === sel) btn.setAttribute('aria-current', 'true');
    else btn.removeAttribute('aria-current');
    dressCarThumb(btn.querySelector('.carthumb'), list[i].id, wears(i));
  });
  dressPanel(gridEl.querySelector('.car-panel'), list, sel, wears(sel));
}

// The top row stays free; the row under it belongs to the full game.
const FREE_CARS = 4;

function buildTile(car, look, canPick, pick) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'car-opt';
  btn.disabled = !canPick;
  btn.setAttribute('aria-label', car.name);
  const view = document.createElement('div');
  view.className = 'car-opt__view';
  view.appendChild(carThumbNode(car.id, look));
  const name = document.createElement('span');
  name.className = 'car-opt__name';
  name.lang = 'en';   // capitals by English rules, or Turkish writes SKİP
  name.textContent = car.name;
  const check = document.createElement('span');
  check.className = 'pick-check';
  btn.append(view, name, check);
  if (canPick && pick) btn.addEventListener('click', pick);
  return btn;
}

// The picked car, large. Its name is on its tile; a live region, so a pick is
// answered with its skin and its ratings.
function buildPanel(skinEl) {
  const panel = document.createElement('div');
  panel.className = 'car-panel';
  panel.setAttribute('aria-live', 'polite');
  const view = document.createElement('div');
  view.className = 'car-panel__view';
  panel.append(view, skinEl, buildStatPips());
  return panel;
}

// Only this one car turns: a spin downloads a 24-frame sheet, and eight of them
// would cross the room's wifi to say one thing.
function dressPanel(panel, list, sel, look) {
  const car = list[sel];
  const view = panel.querySelector('.car-panel__view');
  const shown = view.querySelector('.carthumb:not(.carthumb--out)');
  if (panel.dataset.car === String(sel)) { dressCarThumb(shown, car.id, look); return; }
  panel.dataset.car = sel;
  view.prepend(carThumbNode(car.id, look, { spin: true }));
  if (shown) retireLayer(shown, 'carthumb--out');
  dressStatPips(panel.querySelector('.car-panel__stats'), car.stats, statDomain(list));
}

// Run the selection round the ring of tiles until it lands on another car, then
// hand that car's index to `onLand`. A touch anywhere lands it at once, before
// the touch does its own work.
export function surpriseCar(gridEl, onLand) {
  const tiles = [...gridEl.querySelectorAll('.car-opt')];
  const row = Math.ceil(tiles.length / 2);
  const ring = [...tiles.slice(0, row), ...tiles.slice(row).reverse()];
  const from = ring.findIndex((t) => t.hasAttribute('aria-current'));
  // Past one lap and short of two, so never back where it started.
  const hops = ring.length + 1 + Math.floor(Math.random() * (ring.length - 1));
  const target = ring[(from + hops) % ring.length];
  let timer = 0;
  const land = () => {
    clearTimeout(timer);
    document.removeEventListener('pointerdown', land, true);
    onLand(tiles.indexOf(target));
  };
  const hop = (k) => {
    if (k === hops) return land();
    const at = ring[(from + k) % ring.length];
    for (const t of tiles) { if (t === at) t.setAttribute('aria-current', 'true'); else t.removeAttribute('aria-current'); }
    timer = setTimeout(hop, 45 + 200 * (k / hops) ** 3, k + 1);
  };
  document.addEventListener('pointerdown', land, true);
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) land();
  else hop(1);
}
