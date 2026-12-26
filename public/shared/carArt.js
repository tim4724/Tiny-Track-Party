// A car's picture in a player's paint and skin. The bakes (scripts/ui-pass/art.py,
// car_layers) hold each car once in white paint, a mask of where the player's
// colour goes and, per skin, its inks; this multiplies them in, so eight
// colours times every skin cost a few small files instead of a render each.
// The TV shells put the same layers together natively.
import { assetUrl } from './assetUrl.js';

const BASE = assetUrl('/assets/pit-pass/');
const OWN = 0;   // skinIndex 0, the car's own livery; below it, a computer's
const CPU_PAINTS = ['--cpu-white', '--cpu-silver', '--cpu-cream'];

// What a display that cannot paint cars (an older TV app) draws each in.
const KIT_COLOR = { 'vehicle-gt': 2, 'vehicle-lemans': 0, 'vehicle-stock': 3, 'vehicle-jeep': 4 };

const files = new Map();
function layer(file) {
  if (!files.has(file)) {
    files.set(file, new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => { files.delete(file); reject(new Error('no ' + file)); };
      img.src = BASE + file + '.webp';
    }));
  }
  return files.get(file);
}

// `mask`, in one flat colour.
function flat(mask, color) {
  const c = document.createElement('canvas');
  c.width = mask.naturalWidth; c.height = mask.naturalHeight;
  const g = c.getContext('2d');
  g.drawImage(mask, 0, 0);
  g.globalCompositeOperation = 'source-in';
  g.fillStyle = color;
  g.fillRect(0, 0, c.width, c.height);
  return c;
}

// `view`: '' the still, '-right' it from the other side, '.strip' the turntable.
// Resolves to a canvas of the layers' own size.
async function compose(model, { colorIndex, skinIndex }, view) {
  const colors = window.CAR_COLORS;
  const skin = skinIndex ?? OWN;
  const paint = skin < OWN
    ? getComputedStyle(document.documentElement).getPropertyValue(CPU_PAINTS[colorIndex % CPU_PAINTS.length]).trim()
    : colors[colorIndex == null ? KIT_COLOR[model] : colorIndex % colors.length];
  const named = model + view;
  const [body, mask, inks] = await Promise.all([
    layer(named + (skin === OWN ? '.own' : '.body')),
    layer(named + (skin === OWN ? '.0' : '.bare')),
    skin > OWN && layer(named + '.' + skin)
  ]);
  // White where the car keeps its own colours, the player's wherever there is
  // paint, and the skin's inks over that.
  const canvas = document.createElement('canvas');
  canvas.width = body.naturalWidth; canvas.height = body.naturalHeight;
  const g = canvas.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.drawImage(flat(mask, paint), 0, 0);
  if (inks) g.drawImage(inks, 0, 0);
  g.globalCompositeOperation = 'multiply';
  g.drawImage(body, 0, 0);
  g.globalCompositeOperation = 'destination-in';   // and back to the car's own outline
  g.drawImage(body, 0, 0);
  return canvas;
}

// The last few pictures, so a board painted again is painted at once. A sheet
// is a phone's biggest picture, and only the turning car needs its own.
const KEPT = 12;
const made = new Map();
export function carArt(model, look, view = '') {
  const key = [model, view, look.colorIndex, look.skinIndex].join('|');
  let art = made.get(key);
  if (!art) {
    art = { canvas: null };
    art.ready = compose(model, look, view).then((c) => { art.canvas = c; return c; });
    if (view !== '.strip') {
      made.set(key, art);
      art.ready.catch(() => made.delete(key));
      if (made.size > KEPT) made.delete(made.keys().next().value);
    }
  }
  return art;
}

export function modelId(model) {
  const models = window.CAR_MODELS;
  return typeof model === 'string' && models.includes(model) ? model :
    models[Number.isInteger(model) && model >= 0 ? model % models.length : 0];
}

// A still is drawn at the size it stands on the glass, halved on the way there:
// a canvas scales bilinearly, which past a half skips texels (a roof stripe
// breaks into dashes). An observer hears of the size between layout and paint,
// so nothing flashes.
const FULL = 1380, RATIO = 876 / 1380;
const sized = new ResizeObserver((entries) => entries.forEach((e) => draw(e.target)));
const canvasOf = (wide) => Object.assign(document.createElement('canvas'), { width: wide, height: Math.round(wide * RATIO) });
function draw(el) {
  const wide = Math.min(FULL, Math.round(el.clientWidth * devicePixelRatio));
  if (!el._art || !wide) return;
  let from = el._art;
  while (from.width >= wide * 2) {
    const half = canvasOf(from.width / 2);
    half.getContext('2d').drawImage(from, 0, 0, half.width, half.height);
    from = half;
  }
  el.width = wide; el.height = Math.round(wide * RATIO);
  el.getContext('2d').drawImage(from, 0, 0, el.width, el.height);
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
  const art = carArt(id, look, right ? '-right' : '');
  const show = (c) => {
    if (el.dataset.art !== key) return;
    el._art = c;
    draw(el);
    el.dataset.painted = key;
  };
  if (art.canvas) show(art.canvas);
  else art.ready.then(show, () => {});
}
