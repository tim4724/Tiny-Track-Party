import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { args, encode, launchBrowser, ROOT, serveApp } from './lib/capture.mjs';
import { captureArtwork } from './lib/artwork-capture.mjs';
import { ARTWORK_RECIPE_VERSION, CANDIDATES } from './artwork-scenes.mjs';
import { CAROUSEL_SIZE } from '../public/shared/artworkManifest.js';
import { TRACKS } from '../public/shared/tracks.js';

const options = args();
const out = path.resolve(options.out || path.join(ROOT, 'artwork/stills'));
const { w: width, h: height, scale } = CAROUSEL_SIZE;
const master = options.selection != null;
const directory = path.join(out, master ? 'masters' : 'previews');
const board = master ? null : await readFile(new URL('./artwork-review.html', import.meta.url), 'utf8');

const hasKeys = (object, keys) => object && keys.every((key) => Object.hasOwn(object, key));
const vector = (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
function validate(recipes) {
  const ids = new Set();
  for (const scene of recipes) {
    const { id, title, kind, key, params, moment, camera } = scene;
    if (typeof id !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) ||
        ids.has(id) || typeof title !== 'string' || !title || !['Scenery', 'Action'].includes(kind) ||
        key !== 'racing' ||
        !hasKeys(params, ['track', 'players', 'seed']) || !Object.hasOwn(TRACKS, params.track) ||
        !Number.isInteger(params.players) || params.players < 1 || params.players > 4 ||
        !Number.isInteger(params.seed)) {
      throw new Error(`Invalid artwork recipe: ${id}`);
    }
    ids.add(id);
    const fixed = Number.isInteger(moment?.frame) && moment.frame > 0;
    const landmark = typeof moment?.landmark === 'string' && Number.isFinite(moment.meters);
    const event = moment?.event;
    const eventValid = ['item_use', 'spin'].includes(event?.type) && typeof event.item === 'string' &&
        Number.isInteger(event.after) && event.after >= 0 &&
        (event.occurrence == null || (Number.isInteger(event.occurrence) && event.occurrence > 0));
    if (Number(fixed) + Number(landmark) + Number(eventValid) !== 1 ||
        (camera && (!landmark || params.players !== 1 || !vector(camera.eye) || !vector(camera.target) ||
          !Number.isFinite(camera.fov) || camera.fov <= 0 || camera.fov >= 180))) {
      throw new Error(`Invalid artwork moment or camera: ${id}`);
    }
  }
}

let recipes = CANDIDATES;
if (master) {
  const selection = JSON.parse(await readFile(options.selection, 'utf8'));
  if (selection.version !== ARTWORK_RECIPE_VERSION || !Array.isArray(selection.scenes) || !selection.scenes.length) {
    throw new Error('Expected a nonempty artwork selection exported from the review board');
  }
  recipes = selection.scenes;
}
validate(recipes);
if (options.only) {
  const byId = new Map(recipes.map((scene) => [scene.id, scene]));
  recipes = String(options.only).split(',').map((id) => {
    if (!byId.has(id)) throw new Error(`Unknown artwork recipe: ${id}`);
    return byId.get(id);
  });
  validate(recipes);
}

await mkdir(directory, { recursive: true });
const server = await serveApp();
let browser;
const captured = [];
const failures = [];
try {
  browser = await launchBrowser({ headed: !!options.headed });
  const dpr = master ? scale : 0.5;
  const page = await browser.page({ viewport: { width, height }, deviceScaleFactor: dpr });
  for (const recipe of recipes) {
    const file = `${recipe.id}.${master ? 'png' : 'jpg'}`;
    try {
      const { png, frame } = await captureArtwork(page, server.port, recipe, dpr);
      let image = png;
      if (!master) {
        image = await encode(page, png, { width: width * dpr, height: height * dpr, quality: 0.9 });
      }
      await writeFile(path.join(directory, file), image);
      captured.push({ recipe, file, frame, track: TRACKS[recipe.params.track].name });
      const reference = recipe.referenceFrame;
      const change = reference != null && reference !== frame ? ` (selected at frame ${reference})` : '';
      console.log(`  ${file} · frame ${frame}${change}`);
    } catch (error) {
      failures.push(recipe.id);
      console.error(`  ${recipe.id}: ${error.message}`);
    }
  }
} finally {
  await browser?.close();
  server.close();
}

if (board && captured.length) {
  const payload = JSON.stringify({ version: ARTWORK_RECIPE_VERSION, scenes: captured }).replaceAll('<', '\\u003c');
  await writeFile(path.join(out, 'index.html'), board.replace('<!-- artwork manifest -->', () => payload));
  console.log(path.join(out, 'index.html'));
}
if (master && captured.length) {
  const selection = { version: ARTWORK_RECIPE_VERSION, scenes: captured.map(({ recipe }) => recipe) };
  await writeFile(path.join(directory, 'artwork-selection.json'), JSON.stringify(selection, null, 2) + '\n');
  console.log(directory);
}
if (failures.length) throw new Error(`Capture failed for ${failures.join(', ')}`);
