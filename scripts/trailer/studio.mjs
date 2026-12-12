// The trailer studio's renders (/gallery-trailer.html; server/trailer.js keeps the
// state). A RECIPE is a moment on a track: the launch, a stretch of racing, the pass
// of a set piece, a rocket, a hit, a truck growing. Each one films with any camera in
// clip.mjs's CAMERAS, and filming it SCOUTS first: the race is stepped undrawn to the
// moment, which takes a fraction of a second, and the clip is then rendered from a
// little before it. Every moment is one the race came to on its own: an item is
// one a car took from a box, never one staged for it, so a clip shows only what a
// player could see happen. The scout's answer is written into the shot as its warmup, so
// render.js later films the same moment at 4K with no scouting of its own.
import { randomInt, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { TRACK_LIST, TRACKS } from '../../public/shared/tracks.js';
import { landmarks } from '../artwork-studio.mjs';
import { encode, launchBrowser } from '../lib/capture.mjs';
import { CAMERAS, FPS, LAYOUT, openShot, renderClip } from './clip.mjs';

export const BATCH_SIZE = 10;
const SECONDS = 4;

// How long before its moment a clip opens. An item's opens on the box it came
// from (PICKUP_LEAD before it), unless that leaves too little of the item in use
// (ITEM_AFTER), and then on the item's last seconds in the slot.
const LEAD = { landmark: 2, impact: 2.2 };
const PICKUP_LEAD = 0.5;
const ITEM_AFTER = 1.5;
// How many deals a scout tries before giving up on a moment: a race need not
// deal a truck, nor fire one where a camera is.
const DEALS = 10;
const roll = (lo, hi) => lo + randomInt(hi - lo + 1);
const pick = (items) => items[randomInt(items.length)];
const shuffled = (items) => {
  const order = [...items];
  for (let i = order.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
};

// The camera a recipe opens on. Not the overview for a moment the scout finds at
// the first player's car: the overview is on the lead battle, which may be elsewhere.
const opening = (moment) => pick(Object.keys(CAMERAS).filter((key) => moment === 'launch' || moment === 'race' || !CAMERAS[key].cam));

function recipe(track, moment) {
  const r = { id: `${track}-${moment}-${randomUUID().slice(0, 6)}`, track, moment, seed: roll(1, 65535),
    camera: opening(moment) };
  const name = TRACKS[track].name;
  if (moment === 'launch') return { ...r, title: `${name}: off the grid` };
  if (moment === 'race') return { ...r, at: roll(8, 45), title: `${name}: racing` };
  if (moment === 'landmark') {
    const piece = pick(landmarks[track]);
    return { ...r, landmark: `set-${piece}`, title: `${name}: past the ${piece.replaceAll('-', ' ')}` };
  }
  const item = moment === 'monster' ? 'monster' : 'rocket';
  const what = { rocket: 'rocket away', impact: 'rocket hit', monster: 'monster truck' }[moment];
  return { ...r, item, title: `${name}: ${what}` };
}

// The kinds of moment a batch can draw, as the page's picker names them.
export const MOMENTS = { launch: 'Off the grid', race: 'Racing', landmark: 'Set pieces', rocket: 'Rockets away',
  impact: 'Rocket hits', monster: 'Monster trucks' };

// Ten clips on the given cups' tracks (all cups for none), no track twice before
// every track has had a turn. The moments are a spread of the kinds given, or with
// none given of every kind, weighted toward action.
export function randomRecipes(cups = [], kinds = []) {
  const mix = kinds.length ? kinds : ['launch', 'race', 'race', 'landmark', 'landmark', 'landmark',
    'rocket', 'rocket', 'impact', 'impact', 'monster', 'monster'];
  const moments = [];
  while (moments.length < BATCH_SIZE) moments.push(...shuffled(mix));
  const picked = TRACK_LIST.filter(({ cup }) => cups.includes(cup));
  const tracks = [];
  while (tracks.length < BATCH_SIZE) tracks.push(...shuffled(picked.length ? picked : TRACK_LIST));
  return tracks.slice(0, BATCH_SIZE).map(({ id }, i) =>
    recipe(id, moments[i] === 'landmark' && !landmarks[id]?.length ? 'race' : moments[i]));
}

// Step the open race to the recipe's moment where the first cell sees it, and answer
// { step, pickup }: the steps it took, and the step its item came out of a box
// on (null for no item, and in all for a race that never got there).
// In the page, in one go: a step is cheap undrawn, and a round trip per step
// would cost more than the step.
const SCOUT = ({ r, fps, seat }) => {
  const scene = window.__scene;
  const preview = window.__preview;
  const deal = preview.deal();
  const cars = () => window.__engine.getSnapshot().cars;
  const subject = () => cars().find((c) => c.id === seat);
  // Near enough the first cell's car to be in its picture: a little behind it, or ahead.
  const inView = (id) => {
    const ds = cars().find((c) => c.id === id).totalS - subject().totalS;
    return ds > -6 && ds < 14;
  };
  let arrival = null, length = 0, before = null;
  const pickedUp = new Map();   // car id -> the step it last took the recipe's item from a box
  if (r.landmark) {
    const layout = scene.display.setLayout();
    const piece = layout.pieces.find(({ model }) => model === r.landmark);
    if (!piece) throw new Error(`${r.landmark} is missing from ${r.track}`);
    arrival = piece.s;
    length = layout.length;
  }
  const settle = 6 * fps;   // past the grid: the field has strung out
  let seen = preview.events().length;
  const limit = (r.item ? 150 : 60) * fps;
  while (preview.steps() < limit) {
    scene.setUndrawn(true);
    scene.start();
    scene.pauseAfterFrame();
    window.__pump(1000 / fps);
    if (preview.deal() !== deal) return null;
    const step = preview.steps();
    if (arrival !== null) {
      // Laps crossed of the piece's s, counted from the piece: a pass of it on any lap.
      const lap = Math.floor((subject().totalS - arrival) / length);
      if (before !== null && lap > before && step > settle) return { step, pickup: null };
      before = lap;
    }
    if (!r.item) continue;
    const events = preview.events();
    for (; seen < events.length; seen++) {
      const e = events[seen];
      if (e.type === 'pickup' && !e.finished && e.item === r.item) pickedUp.set(e.id, step);
      if (step <= settle) continue;
      const hit = r.moment === 'impact' ? e.type === 'spin' && e.cause === 'rocket'
        : e.type === 'item_use' && e.item === r.item;
      if (!hit) continue;
      if (inView(e.id)) return { step, pickup: r.moment === 'impact' ? null : pickedUp.get(e.id) ?? null };
    }
  }
  return null;
};

// The shot that films recipe `r` with `camera`, scouted on `page`, which is left
// open on its race at the step the scout reached. The race and the moment are the
// same for every camera: four player seats, and the moment where the first one's
// cell sees it.
export async function scout(page, origin, r, camera) {
  const shot = { id: `${r.id}-${camera}`, title: r.title, track: r.track, scenario: r.moment === 'launch' ? 'chain' : 'racing',
    camera, players: 4, seed: r.seed, seconds: SECONDS };
  // GO lands at 3.02 s: open just past it, on the field breaking away.
  if (r.moment === 'launch') Object.assign(shot, { warmup: 3.1, seconds: 3.5 });
  if (r.moment === 'race') shot.warmup = r.at;
  // With the HUD up, for its still (stills, below); the race is the same without.
  if (shot.warmup != null) {
    await openShot(page, origin, { ...shot, hud: true }, { dsf: 1 });
    return shot;
  }
  // A moment the deal never comes to is looked for in the next one.
  for (let deal = 0; deal < DEALS; deal++) {
    shot.seed = (r.seed + deal * 7919) % 65536 || 1;
    await openShot(page, origin, { ...shot, hud: true }, { dsf: 1 });
    const seat = await page.evaluate(() => window.__scene._order[0]);
    const found = await page.evaluate(SCOUT, { r, fps: FPS, seat });
    if (!found) continue;
    const { step, pickup } = found;
    const warm = pickup == null ? step - Math.round(LEAD[r.moment] * FPS)
      : Math.max(pickup - Math.round(PICKUP_LEAD * FPS), step - Math.round((SECONDS - ITEM_AFTER) * FPS));
    return { ...shot, warmup: Number((Math.max(0, warm) / FPS).toFixed(3)) };
  }
  throw new Error(`no race came to ${r.title}`);
}

// A take's stills, for its card, with the HUD and without: the middle of its
// clip, or its moment where that comes later (a hit lands past the middle).
// Stepped on from wherever the scout left the race; a frame drawn is what drawing
// all along would have shown. The HUD has been up since the page loaded, so it is
// settled for the first; hiding it takes effect on the next frame.
const STILL = { width: 640, height: 360 };
async function stills(page, shot) {
  const target = Math.round(shot.warmup * FPS) + Math.round(shot.seconds * FPS / 2);
  const step = (args) => page.evaluate(({ target, fps, hud }) => {
    const scene = window.__scene;
    const step = (undrawn) => {
      scene.setUndrawn(undrawn);
      scene.start();
      scene.pauseAfterFrame();
      window.__pump(1000 / fps);
    };
    // Bounded: a race that restarted or stopped would never get there.
    for (let n = 0; window.__preview.steps() < target - 1; n++) {
      if (n > target) throw new Error('the race never came to the still');
      step(true);
    }
    scene.showHud = hud;
    step(false);
  }, { ...args, fps: FPS });
  const shoot = async () => encode(page, await page.screenshot(), { ...STILL, quality: 0.85 });
  await step({ target, hud: true });
  const hud = await shoot();
  await step({ target, hud: false });
  return { hud, plain: await shoot() };
}

// One browser for a run of jobs, at the master's layout and the preview's scale.
// Each job gets a page of its own, so several can run at once: a film's cost is
// the readback, and three pages share it at twice the frames a second of one (a
// fourth added nothing).
export const LANES = 3;
export async function openRenderer() {
  const browser = await launchBrowser({ fixedFrames: true });
  const withPage = async (job) => {
    const page = await browser.page({ viewport: LAYOUT, deviceScaleFactor: 1 });
    try {
      return await job(page);
    } finally {
      await page.context().close();
    }
  };
  return {
    // The shot that films recipe `r` with `camera` (where its moment is), and its stills.
    take: (origin, r, camera) => withPage(async (page) => {
      const shot = await scout(page, origin, r, camera);
      return { shot, stills: await stills(page, shot) };
    }),
    // The shot as a preview clip, for the reel's cut.
    film: (origin, shot, dir, onFrame) => withPage((page) => {
      fs.mkdirSync(dir, { recursive: true });
      return renderClip(page, origin, shot, { dir, dsf: 1, crf: 23, preset: 'veryfast', jpeg: true, onFrame });
    }),
    close: () => browser.close()
  };
}
