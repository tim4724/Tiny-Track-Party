// A car's picture in a player's paint and skin. The bakes (scripts/ui-pass/art.py,
// car_layers) hold each car once in white paint, a mask of where the player's
// colour goes and, per skin, its inks; this multiplies them in, so eight
// colours times every skin cost a few small files instead of a render each.
// The TV shells put the same layers together natively.
import { assetUrl } from './assetUrl.js';

const OWN = 0;   // skinIndex 0, the car's own livery

// What a display that cannot paint cars (an older TV app) draws each in.
const KIT_COLOR = { 'vehicle-gt': 2, 'vehicle-lemans': 0, 'vehicle-stock': 3, 'vehicle-jeep': 4 };

// The first TV releases used different model ids for Dash, Bolt, Carve and
// Rumble. Map only the artwork, preserving their chooser order and wire ids.
const LEGACY_ART = new Map([
  ['vehicle-racer-low', 'vehicle-gt'],
  ['vehicle-speedster', 'vehicle-lemans'],
  ['vehicle-racer', 'vehicle-stock'],
  ['vehicle-vintage-racer', 'vehicle-jeep'],
]);

const files = new Map();
function layer(file) {
  if (!files.has(file)) {
    files.set(file, new Promise((resolve, reject) => {
      const img = new Image();
      img.dataset.file = file;
      img.onload = () => resolve(img);
      img.onerror = () => { files.delete(file); reject(new Error('no ' + file)); };
      img.src = assetUrl('/assets/pit-pass/' + file + '.webp');
    }));
  }
  return files.get(file);
}
// Let go of a layer nobody draws any more. Safari keeps an <img>'s unpacked
// pixels until its source goes. Asked for again, the file comes from the cache.
export function dropLayer(img) {
  files.delete(img.dataset.file);
  img.removeAttribute('src');
}

// The files a skin is put together from: the body, where its paint goes, its inks.
// A negative skin index means bare paint with no inks.
const layersOf = (model, skin, view) => (skin === OWN ? ['.own', '.0'] : skin < 0 ? ['.body', '.bare'] : ['.body', '.bare', '.' + skin])
  .map((part) => model + view + part);

// Fetch a skin's files ahead of its pick. Nothing is painted.
export const loadSkin = (model, skin, view = '') => Promise.all(layersOf(model, skin, view).map(layer));

const scratch = () => document.createElement('canvas').getContext('2d');

// Paint `layers` ([body, mask, inks], loadSkin's) onto `g`, whose canvas is as
// large as the part of them that starts at `x`,`y`.
const flat = scratch();   // the mask, in the player's colour
export function paintCar(g, [body, mask, inks], color, x = 0, y = 0) {
  const { width: w, height: h } = g.canvas;
  const put = (to, img) => to.drawImage(img, x, y, w, h, 0, 0, w, h);
  flat.canvas.width = w; flat.canvas.height = h;   // and cleared
  put(flat, mask);
  flat.globalCompositeOperation = 'source-in';
  flat.fillStyle = color;
  flat.fillRect(0, 0, w, h);
  // White where the car keeps its own colours, the player's wherever there is
  // paint, and the skin's inks over that.
  g.globalCompositeOperation = 'source-over';
  g.fillStyle = '#fff';
  g.fillRect(0, 0, w, h);
  g.drawImage(flat.canvas, 0, 0);
  if (inks) put(g, inks);
  g.globalCompositeOperation = 'multiply';
  put(g, body);
  g.globalCompositeOperation = 'destination-in';   // and back to the car's own outline
  put(g, body);
}

export function paintColor(model, colorIndex) {
  const colors = window.CAR_COLORS;
  return colors[colorIndex == null ? KIT_COLOR[model] : colorIndex % colors.length];
}

export function modelId(model) {
  const models = window.CAR_MODELS;
  if (LEGACY_ART.has(model)) return LEGACY_ART.get(model);
  return typeof model === 'string' && models.includes(model) ? model :
    models[Number.isInteger(model) && model >= 0 ? model % models.length : 0];
}

// A still is painted at the size it stands on the glass: a new colour repaints
// every car on the board, and at the bake's size that held a phone up. Its layers
// are halved on the way there, since a canvas scales bilinearly, which past a
// half skips texels (a roof stripe breaks into dashes). An observer hears of the
// size between layout and paint, so nothing flashes.
const FULL = 1380, RATIO = 876 / 1380;
// Firefox keeps whatever is observed alive, so one off the page is let go: a
// still has to go on it as it is made.
const sized = new ResizeObserver((entries) => entries.forEach(({ target }) => {
  if (target.isConnected) draw(target); else sized.unobserve(target);
}));
const canvasOf = (wide) => Object.assign(document.createElement('canvas'), { width: wide, height: Math.round(wide * RATIO) });
const halves = new WeakMap();   // layer -> it, at half the size
function halved(layer) {
  if (!halves.has(layer)) {
    const half = canvasOf(layer.width / 2);
    half.getContext('2d').drawImage(layer, 0, 0, half.width, half.height);
    halves.set(layer, half);
  }
  return halves.get(layer);
}
const whole = scratch();
function draw(el) {
  const wide = Math.min(FULL, Math.round(el.clientWidth * devicePixelRatio));
  if (!el._art || !wide) return;
  let [layers, color] = el._art;
  while (layers[0].width >= wide * 2) layers = layers.map(halved);
  whole.canvas.width = layers[0].width; whole.canvas.height = layers[0].height;
  paintCar(whole, layers, color);
  el.width = wide; el.height = Math.round(wide * RATIO);
  el.getContext('2d').drawImage(whole.canvas, 0, 0, el.width, el.height);
}

export function newStill(className) {
  const el = canvasOf(FULL);
  el.className = className;
  el.setAttribute('aria-hidden', 'true');
  sized.observe(el);
  return el;
}

// The still as an element. `look` is { colorIndex, skinIndex }, a roster row's own.
export function carImage(model, look = {}, right = false) {
  const el = newStill('car-model');
  dressStill(el, model, look, right);
  return el;
}

// Paint a still, or paint it again: the picture up stays until the next is ready.
export function dressStill(el, model, look, right = false) {
  const id = modelId(model);
  const key = [id, right, look.colorIndex, look.skinIndex].join('|');
  if (el.dataset.art === key) return;
  el.dataset.art = key;
  el.dataset.car = id;
  loadSkin(id, look.skinIndex ?? OWN, right ? '-right' : '').then((layers) => {
    if (el.dataset.art !== key) return;
    el._art = [layers, paintColor(id, look.colorIndex)];
    draw(el);
    el.dataset.painted = key;
  }, () => {});
}
