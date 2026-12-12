'use strict';

// The trailer studio's local half (/gallery-trailer.html).
//
// MOMENTS: a batch of RECIPES (scripts/trailer/studio.mjs), each SCOUTED with
// every camera into a TAKE: where in its race the moment is, and a still of it
// with the game's HUD and without. Cheap: the page shows the stills and plays a
// take live from its shot.
//
// THE TRAILER: an ordered list of CLIPS, each a take cut its own way (its HUD, its
// start in the race, its length, and whether it dissolves in from the clip before
// or cuts), over a song from a chosen point in it. A clip is filmed from a SOURCE
// that runs SOURCE_PAD past its cut on both sides, so a nudge of either end is a
// new trim of the same footage rather than a new film; only a cut outside the
// source, another camera or the other HUD films again. The page previews the
// trailer by playing those sources in order over the song; nothing here cuts a
// video. SAVING writes the trailer as scripts/trailer/trailer.json, which
// `npm run trailer` films at 4K and cuts.
//
// Everything else is scratch/trailer-studio/: studio.json (the batch and the
// trailer); a take's shot as <take>.json and its stills as <take>-still.jpg and
// <take>-hud.jpg; and a clip's source as <clip>-src.mp4/.wav, with the window it
// covers in <clip>-src.json.

const fs = require('node:fs');
const path = require('node:path');
const { readJson, refuseRemote, sendBody } = require('./local-api.js');
const { timing, attribution, XFADE, FADE, CLICK, SFXVOL, MUSICVOL } = require('../scripts/trailer/cut.js');

const ROOT = path.join(__dirname, '..');
const DIR = path.join(ROOT, 'scratch', 'trailer-studio');
const STATE = path.join(DIR, 'studio.json');
const TRAILER = path.join(ROOT, 'scripts', 'trailer', 'trailer.json');
const MUSIC = path.join(ROOT, 'public', 'assets', 'audio', 'music');
const idPattern = /^[a-z0-9][a-z0-9-]{0,79}$/;
const studio = () => import('../scripts/trailer/studio.mjs');
const clipLib = () => import('../scripts/trailer/clip.mjs');

const SOURCE_PAD = 3;                 // seconds filmed past a clip's cut on each side
const LENGTH = { min: 0.5, max: 15 }; // a clip's length, in seconds

// Which job runs first: a take the page is waiting to play, then the clips'
// sources, then the batch's first takes, then its other cameras.
const RANK = { asked: 0, film: 1, first: 2, other: 3 };

let state = null;             // { batch: [recipe], reel: [clip], music, musicFrom, cups, moments }
const jobs = [];              // { kind: 'scout' | 'film', id, rank, recipe, camera }
const progress = new Map();   // job key -> { status: 'queued' | 'running' | 'failed', frame, total, error }
let worker = null;

function readJsonFile(file) {
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
}

function load() {
  state ??= readJsonFile(STATE) ?? { batch: [], reel: [] };
  // A reel of take ids is from before clips were cut their own way.
  state.reel = state.reel.filter((clip) => typeof clip === 'object').map((clip) => ({ cut: false, ...clip }));
  state.music ??= 'vivacity';
  state.musicFrom ??= 0;
  state.cups ??= [];
  state.moments ??= [];
  return state;
}

function save() {
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(`${STATE}.tmp`, JSON.stringify(state, null, 2));
  fs.renameSync(`${STATE}.tmp`, STATE);
}

// A scouted take's shot, or null while it is not (yet) one.
const readShot = (id) => (idPattern.test(id) ? readJsonFile(path.join(DIR, `${id}.json`)) : null);
const stillFile = (id, hud) => path.join(DIR, `${id}-${hud ? 'hud' : 'still'}.jpg`);
const scouted = (id) => readShot(id) && fs.existsSync(stillFile(id, false)) && fs.existsSync(stillFile(id, true));
const recipeOf = (take) => take.slice(0, take.lastIndexOf('-'));
const songs = () => fs.readdirSync(MUSIC).filter((f) => f.endsWith('.mp3')).map((f) => f.slice(0, -4)).sort();

// A clip's source: the footage filmed for it, and the window of its race it covers.
const sourceFile = (id, ext) => path.join(DIR, `${id}-src.${ext}`);
function source(clip) {
  const meta = readJsonFile(sourceFile(clip.id, 'json'));
  return meta && fs.existsSync(sourceFile(clip.id, 'mp4')) ? meta : null;
}
// Does the clip's source hold its cut? A thousandth of slack for the rounding.
function covers(clip) {
  const meta = source(clip);
  return !!meta && meta.take === clip.take && meta.hud === clip.hud &&
    meta.from <= clip.start + 1e-3 && clip.start + clip.seconds <= meta.to + 1e-3;
}

// A clip's join from the one before, as cut.js reads it: a dissolve, or a hard cut.
const joinOf = (clip) => (clip.cut ? 0 : XFADE);

// The trailer as trailer.json holds it: each clip as the shot that films it.
function trailerFile({ reel, music, musicFrom }) {
  const shots = reel.map((clip, i) => {
    const shot = { ...readShot(clip.take) };   // none for a take gone from disk: not saved
    delete shot.hud;
    return { ...shot, id: `${String(i + 1).padStart(2, '0')}-${clip.take}`, ...(clip.hud && { hud: true }),
      ...(i && clip.cut && { xfade: 0 }), warmup: Number(clip.start.toFixed(3)), seconds: Number(clip.seconds.toFixed(3)) };
  });
  return `{\n  "music": ${JSON.stringify(music)},\n  "musicFrom": ${Number(musicFrom.toFixed(3))},\n  "shots": [\n` +
    `${shots.map((shot) => `    ${JSON.stringify(shot)}`).join(',\n')}\n  ]\n}\n`;
}

async function view() {
  const { CAMERAS, FPS, LAYOUT, shotParams } = await clipLib();
  const { MOMENTS } = await studio();
  const { batch, cups, moments, reel, music, musicFrom } = load();
  const take = (id) => {
    const shot = scouted(id) && readShot(id);
    if (!shot) return progress.get(`scout:${id}`) ?? null;
    const query = Object.entries(shotParams(shot)).filter(([, v]) => v != null && v !== '');
    return { status: 'ready', src: `/?${new URLSearchParams(query)}`, warmup: shot.warmup, seconds: shot.seconds,
      stills: { plain: `/api/trailer-still/${id}-still.jpg`, hud: `/api/trailer-still/${id}-hud.jpg` } };
  };
  const takes = (recipe) => Object.fromEntries(Object.keys(CAMERAS).flatMap((cam) => {
    const status = take(`${recipe}-${cam}`);
    return status ? [[cam, { id: `${recipe}-${cam}`, ...status }]] : [];
  }));
  const { starts, joins, total } = timing(reel.map((clip) => ({ seconds: clip.seconds, xfade: joinOf(clip) })));
  return {
    fps: FPS,
    layout: LAYOUT,
    pad: SOURCE_PAD,
    length: LENGTH,
    fade: total ? Math.min(FADE, total) : FADE,
    mix: { sfx: SFXVOL, music: MUSICVOL, click: CLICK },
    cameras: Object.fromEntries(Object.entries(CAMERAS).map(([key, { label }]) => [key, label])),
    cups,
    moments,
    momentNames: MOMENTS,
    batch: batch.map(({ id, title, camera }) => ({ id, title, camera, takes: takes(id) })),
    reel: reel.map((clip, i) => {
      const shot = readShot(clip.take);
      const meta = covers(clip) && source(clip);
      return {
        ...clip, at: starts[i], join: joins[i], title: shot?.title ?? clip.take, camera: shot?.camera, takes: takes(recipeOf(clip.take)),
        source: meta ? { status: 'ready', from: meta.from, to: meta.to, url: `/api/trailer-source/${clip.id}.mp4?at=${meta.at}` }
          : progress.get(`film:${clip.id}`) ?? { status: 'queued' }
      };
    }),
    total,
    music, musicFrom, songs: songs(),
    credit: attribution(music),
    saved: reel.length > 0 && fs.existsSync(TRAILER) && fs.readFileSync(TRAILER, 'utf8') === trailerFile(state)
  };
}

// Film a clip's source: its take from SOURCE_PAD before its cut to SOURCE_PAD past it.
async function filmSource(renderer, origin, clip, onFrame) {
  const from = Math.max(0, clip.start - SOURCE_PAD);
  const to = clip.start + clip.seconds + SOURCE_PAD;
  const shot = { ...readShot(clip.take), id: `${clip.id}-src`, warmup: from, seconds: to - from };
  if (clip.hud) shot.hud = true;
  // The old footage stops counting before it is overwritten, so a film that fails
  // leaves none rather than a broken one that still says what it holds.
  fs.rmSync(sourceFile(clip.id, 'json'), { force: true });
  await renderer.film(origin, shot, DIR, onFrame);
  fs.writeFileSync(sourceFile(clip.id, 'json'), JSON.stringify({ take: clip.take, hud: clip.hud, from, to, at: Date.now() }));
}

// One browser works the queue, LANES jobs at a time, and closes once it is empty.
function startWorker(origin) {
  worker ??= (async () => {
    const { openRenderer, LANES } = await studio();
    const renderer = await openRenderer();
    const lane = async () => {
      while (jobs.length) {
        const job = jobs.splice(jobs.reduce((best, j, i) => (j.rank < jobs[best].rank ? i : best), 0), 1)[0];
        const key = `${job.kind}:${job.id}`;
        const p = progress.get(key);
        p.status = 'running';
        try {
          if (job.kind === 'scout') {
            const { shot, stills } = await renderer.take(origin, job.recipe, job.camera);
            fs.mkdirSync(DIR, { recursive: true });
            fs.writeFileSync(stillFile(job.id, false), stills.plain);
            fs.writeFileSync(stillFile(job.id, true), stills.hud);
            fs.writeFileSync(path.join(DIR, `${job.id}.json`), JSON.stringify(shot));
          } else {
            // The clip as it is now: it may have been cut again, or left the trailer.
            const clip = load().reel.find((c) => c.id === job.id);
            if (clip && !covers(clip)) await filmSource(renderer, origin, clip, (frame, total) => Object.assign(p, { frame, total }));
          }
          progress.delete(key);
          // Cut again while it filmed, past what was filmed: film once more.
          const clip = job.kind === 'film' && load().reel.find((c) => c.id === job.id);
          if (clip && !covers(clip)) queue(origin, { kind: 'film', id: clip.id, rank: RANK.film });
        } catch (error) {
          console.error(`[trailer] ${key}: ${error.message}`);
          Object.assign(p, { status: 'failed', error: error.message });
        }
      }
    };
    try {
      await Promise.all(Array.from({ length: LANES }, lane));
    } finally {
      await renderer.close();
    }
  })().catch((error) => {
    // No browser at all: nothing queued can run.
    console.error(`[trailer] ${error.message}`);
    for (const job of jobs.splice(0)) Object.assign(progress.get(`${job.kind}:${job.id}`), { status: 'failed', error: error.message });
  }).finally(() => {
    worker = null;
    // A job queued while the browser closed starts it again.
    if (jobs.length) startWorker(origin);
  });
}

function queue(origin, job) {
  const key = `${job.kind}:${job.id}`;
  const known = progress.get(key);
  if (job.kind === 'scout' && scouted(job.id)) return;
  if (known?.status === 'running') return;
  if (known?.status === 'queued') {
    // Asked again, sooner: move it up.
    const waiting = jobs.find((j) => j.kind === job.kind && j.id === job.id);
    waiting.rank = Math.min(waiting.rank, job.rank);
    return;
  }
  progress.set(key, { status: 'queued' });
  jobs.push(job);
  startWorker(origin);
}

// A take that failed is tried again when asked for again.
function scoutTake(origin, recipe, camera, rank) {
  const id = `${recipe.id}-${camera}`;
  if (progress.get(`scout:${id}`)?.status === 'failed') progress.delete(`scout:${id}`);
  queue(origin, { kind: 'scout', id, recipe, camera, rank });
}

// What the trailer still uses is kept; the rest of the last batch's takes, and the
// footage of clips the trailer no longer has, go with it.
function prune(batch) {
  const { reel } = load();
  const recipes = new Set([...batch.map((r) => r.id), ...reel.map((clip) => recipeOf(clip.take))]);
  const clips = new Set(reel.map((clip) => clip.id));
  for (const name of fs.existsSync(DIR) ? fs.readdirSync(DIR) : []) {
    if (name === path.basename(STATE)) continue;
    const src = /^(.+)-src\.(mp4|wav|json)$/.exec(name);
    const take = /^(.+?)(?:-still|-hud)?\.(jpg|json|mp4|wav)$/.exec(name);
    const gone = src ? !clips.has(src[1]) : take && !recipes.has(recipeOf(take[1]));
    if (gone) fs.rmSync(path.join(DIR, name), { force: true });
  }
}

async function newBatch(origin, { cups, moments }) {
  // The old batch's scouts not yet started are dropped, but for the cameras of a
  // clip in the trailer; the trailer's films are kept.
  const inReel = new Set(load().reel.map((clip) => recipeOf(clip.take)));
  for (let i = jobs.length - 1; i >= 0; i--) {
    const job = jobs[i];
    if (job.kind === 'scout' && !inReel.has(job.recipe.id)) progress.delete(`scout:${jobs.splice(i, 1)[0].id}`);
  }
  const { MOMENTS, randomRecipes } = await studio();
  load().cups = Array.isArray(cups) ? cups.filter((cup) => typeof cup === 'string') : [];
  state.moments = Array.isArray(moments) ? moments.filter((kind) => Object.hasOwn(MOMENTS, kind)) : [];
  state.batch = randomRecipes(state.cups, state.moments);
  save();
  prune(state.batch);
  const { CAMERAS } = await clipLib();
  for (const recipe of state.batch) scoutTake(origin, recipe, recipe.camera, RANK.first);
  for (const recipe of state.batch) {
    for (const camera of Object.keys(CAMERAS)) scoutTake(origin, recipe, camera, RANK.other);
  }
}

// The trailer, as the page cut it. Every clip whose source does not hold its cut
// is filmed (again).
function setTrailer(origin, { reel, music, musicFrom }) {
  const valid = (c) => c && idPattern.test(c.id) && typeof c.take === 'string' && scouted(c.take) &&
    typeof c.hud === 'boolean' && typeof c.cut === 'boolean' && Number.isFinite(c.start) && c.start >= 0 &&
    Number.isFinite(c.seconds) && c.seconds >= LENGTH.min && c.seconds <= LENGTH.max;
  if (!Array.isArray(reel) || reel.length > 60 || new Set(reel.map((c) => c?.id)).size !== reel.length || !reel.every(valid)) {
    throw new Error('Every clip needs a scouted take, a start and a length.');
  }
  if (typeof music !== 'string' || !songs().includes(music)) throw new Error('Unknown song.');
  if (!Number.isFinite(musicFrom) || musicFrom < 0) throw new Error('The song starts at a time in it.');
  load().reel = reel.map(({ id, take, hud, cut: hard, start, seconds }) => ({ id, take, hud, cut: hard, start, seconds }));
  Object.assign(state, { music, musicFrom });
  save();
  for (const clip of state.reel) {
    if (covers(clip)) continue;
    if (progress.get(`film:${clip.id}`)?.status === 'failed') progress.delete(`film:${clip.id}`);
    queue(origin, { kind: 'film', id: clip.id, rank: RANK.film });
  }
}

// Footage the trailer needs that no job is filming: a restart forgot the queue.
function resume(origin) {
  for (const clip of load().reel) {
    if (!covers(clip) && !progress.has(`film:${clip.id}`)) queue(origin, { kind: 'film', id: clip.id, rank: RANK.film });
  }
}

function saveTrailer() {
  if (!load().reel.length) throw new Error('Add clips to the trailer first.');
  fs.writeFileSync(TRAILER, trailerFile(state));
}

function sendFile(req, res, file, type, sendJson) {
  if (!fs.existsSync(file)) {
    sendJson(res, 404, { error: 'No such file.' });
    return;
  }
  sendBody(req, res, fs.readFileSync(file), { 'Content-Type': type, 'Cache-Control': 'no-store' });
}

async function trailerRoute(req, res, pathname, scheme, sendJson) {
  if (refuseRemote(req, res, scheme, sendJson)) return;
  const origin = `${scheme}://${req.headers.host}`;
  try {
    const still = /^\/api\/trailer-still\/([a-z0-9-]+)-(still|hud)\.jpg$/.exec(pathname);
    const src = /^\/api\/trailer-source\/([a-z0-9-]+)\.mp4$/.exec(pathname);
    if (still && req.method === 'GET') {
      sendFile(req, res, stillFile(still[1], still[2] === 'hud'), 'image/jpeg', sendJson);
    } else if (src && req.method === 'GET') {
      sendFile(req, res, sourceFile(src[1], 'mp4'), 'video/mp4', sendJson);
    } else if (pathname === '/api/trailer-studio' && req.method === 'GET') {
      resume(origin);
      sendJson(res, 200, await view());
    } else if (pathname === '/api/trailer-random' && req.method === 'POST') {
      await newBatch(origin, await readJson(req) ?? {});
      sendJson(res, 200, await view());
    } else if (pathname === '/api/trailer-take' && req.method === 'POST') {
      const { recipe: id, camera } = await readJson(req) ?? {};
      const recipe = load().batch.find((r) => r.id === id);
      const { CAMERAS } = await clipLib();
      if (!recipe || !Object.hasOwn(CAMERAS, camera)) throw new Error('Unknown clip or camera.');
      scoutTake(origin, recipe, camera, RANK.asked);
      sendJson(res, 200, await view());
    } else if (pathname === '/api/trailer-edit' && req.method === 'POST') {
      setTrailer(origin, await readJson(req) ?? {});
      sendJson(res, 200, await view());
    } else if (pathname === '/api/trailer-save' && req.method === 'POST') {
      saveTrailer();
      sendJson(res, 200, await view());
    } else {
      sendJson(res, 404, { error: 'Trailer route not found.' });
    }
  } catch (error) {
    sendJson(res, 400, { error: error.message });
  }
}

module.exports = { trailerRoute };
