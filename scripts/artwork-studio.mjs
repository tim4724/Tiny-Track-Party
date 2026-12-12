import { randomInt, randomUUID } from 'node:crypto';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { TRACK_LIST, TRACKS } from '../public/shared/tracks.js';
import { CAROUSEL_SIZE } from '../public/shared/artworkManifest.js';
import { FPS } from './artwork-scenes.mjs';
import { captureArtwork } from './lib/artwork-capture.mjs';
import { encode, launchBrowser } from './lib/capture.mjs';

export const landmarks = {
  tidepool: ['headland-arch', 'reef-stacks', 'lifeboat-station', 'tidepool-cottages'],
  cove: ['pirate-lookout', 'pirate-ship', 'pirate-stockade', 'skull-rock'],
  driftwood: ['driftwood-forts', 'boat-huts', 'lighthouse-dune'],
  riptide: ['seafront-hotel', 'channel-beacon', 'lifeguard-tower', 'surf-contest'],
  powder: ['powder-chairlift', 'ski-school', 'snowman-field', 'ski-lift'],
  flurry: ['flurry-farm', 'lake-hamlet', 'ski-jump', 'frozen-lake'],
  glacier: ['glacier-seracs-a', 'igloo-camp', 'glacier-crevasses', 'penguin-chute'],
  avalanche: ['avalanche-gallery-loop', 'avalanche-slide', 'avalanche-debris-lobe'],
  ribbon: ['village-church', 'village-street', 'windmill', 'village-fete'],
  pretzel: ['treehouse', 'kite-flyers', 'football-pitch', 'summer-camp'],
  tangle: ['watermill', 'brook-parapet'],
  cloverleaf: ['playground', 'park-kiosk', 'park-railway', 'floral-clock'],
  wash: ['wash-road-reach', 'flood-jam', 'dry-creek'],
  gulch: ['headframe', 'mine-portal', 'stamp-mill', 'boomtown-north'],
  crag: ['ranch', 'windpump', 'hoodoos', 'loading-chute'],
  sidewinder: ['mountain-tunnel', 'drilling-rig', 'oil-field', 'filling-station'],
  skysnake: ['snake-jaws', 'dice-tower', 'card-house', 'windup-ducks'],
  skyline: ['block-city', 'block-minster', 'block-towers', 'windup-trams'],
  helix: ['marble-run-loop', 'marble-tower', 'marble-run-skyway', 'windup-robots'],
  gauntlet: ['castle-gate', 'block-fortress', 'toy-dragon', 'cannon-battery']
};

const situations = {
  start: 'Grid launch',
  race: 'Pack racing',
  rocket: 'Rocket launch',
  impact: 'Rocket impact',
  monster: 'Monster truck',
  split: 'Multiplayer racing'
};

// Distances in tenths of a world unit, along the road and relative to the car.
// Use the lobby's 50-degree lens and room for the road around the racers.
const lobbyFov = 50;
const cameras = {
  trackside: { label: 'Low trackside', forward: [-26, 28], lateral: [46, 62], height: [15, 24] },
  'head-on': { label: 'Front three-quarter', forward: [40, 54], lateral: [22, 34], height: [14, 23] },
  rear: { label: 'Rear three-quarter', forward: [-55, -41], lateral: [22, 34], height: [16, 25] },
  raised: { label: 'Raised trackside', forward: [-27, 23], lateral: [42, 58], height: [29, 39] }
};
const splitPlayers = [2, 4];
const playerLayouts = [1, ...splitPlayers];
// Keep the old three-player caption recognizable when reading capture history.
const splitLabels = { 2: 'Two-player split screen', 3: 'Three-player split screen', 4: 'Four-way split screen' };
const cameraLabels = {
  lobby: 'Lobby camera', chase: 'Lobby chase',
  ...Object.fromEntries(Object.entries(cameras).map(([id, { label }]) => [id, label]))
};
const trackIds = new Map(TRACK_LIST.map(({ id, name }) => [name, id]));

export const RANDOM_BATCH_SIZE = 10;
const generatorVersion = 4;
const roll = (range) => randomInt(range[0], range[1] + 1);
const pick = (items) => items[randomInt(items.length)];
const signature = ({ title, subtitle, subject }) => JSON.stringify([subject || title, subtitle]);

export function isNewBatch(batch, previous) {
  const candidateKeys = new Set(batch.map(signature));
  return batch.length === RANDOM_BATCH_SIZE &&
    batch.every((shot) => shot.generatorVersion === generatorVersion && hasSupportedFraming(shot)) &&
    candidateKeys.size === batch.length && previous.every((shot) => !candidateKeys.has(signature(shot)));
}

function fixedCamera(style, landmark, event) {
  if (style === 'lobby') return { lobby: true };
  if (style === 'chase') {
    // The lobby chase framing (CoverChase in camera.h) for each local player.
    return { eye: [-2.6, 0, 1.1], target: [0, 0, 0.2], fov: lobbyFov };
  }
  const { forward, lateral, height } = cameras[style];
  const side = randomInt(2) ? 1 : -1;
  return {
    carFirst: true,
    eye: [roll(forward) / 10, side * roll(lateral) / 10, roll(height) / 10],
    target: [event === 'rocket' ? 0.65 : roll([-2, 4]) / 10, 0, 0.32],
    fov: lobbyFov,
    ...(!landmark && !event && { rank: randomInt(4) })
  };
}

function shot(track, situation, soloStyle, landmark, players = 1) {
  const item = { rocket: 'rocket', impact: 'rocket', monster: 'monster' }[situation];
  const split = players > 1;
  const style = split ? 'chase' : soloStyle;
  const labels = [TRACKS[track].name];
  if (split) labels.push(splitLabels[players]);
  else labels.push(cameraLabels[style]);
  let moment;
  if (landmark) {
    const side = style === 'head-on' ? 1 : -1;
    moment = { landmark: `set-${landmark}`, meters: side * roll([4, 9]) };
  } else if (item) {
    moment = { event: {
      type: situation === 'impact' ? 'spin' : 'item_use', item, anyCar: true,
      triggerAt: FPS * roll([4, 26]),
      after: roll(situation === 'impact' ? [22, 33] : [12, 26])
    } };
  } else {
    moment = { frame: situation === 'start' ? roll([45, 185]) : FPS * roll([7, 47]) };
  }

  return {
    id: `${track}-${landmark || situation}-${style}${split ? `-${players}p` : ''}-${randomUUID().slice(0, 8)}`,
    title: landmark ? `Racing past the ${landmark.replaceAll('-', ' ')}` : situations[situation],
    subtitle: labels.join(' · '),
    subject: landmark || situation,
    framing: { track, players, camera: style },
    key: 'racing',
    params: { track, players, hud: split ? 1 : 0, seed: roll([1, 65535]), detail: 'full' },
    moment,
    camera: { ...fixedCamera(style, landmark, item && situation), ...(split && { split }) }
  };
}

function shuffled(items) {
  const order = [...items];
  for (let i = order.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

function randomRecipes(previous) {
  const previousTracks = new Set(previous.map(({ subtitle }) => subtitle.split(' · ')[0]));
  const tracks = TRACK_LIST.map((track) => ({
    ...track, draw: randomInt(100) + (previousTracks.has(track.name) ? 35 : 0)
  })).sort((a, b) => a.draw - b.draw);
  const seen = new Set(previous.map(signature));
  const sceneryCount = roll([3, 7]);
  const actions = shuffled(['start', 'start', 'race', 'race', 'race', 'rocket', 'rocket',
    'impact', 'monster', 'monster', 'split', 'split']).slice(0, RANDOM_BATCH_SIZE - sceneryCount);
  const situations = shuffled([...Array(sceneryCount).fill('scenery'), ...actions]);

  return tracks.flatMap(({ id }, index) => {
    const situation = situations[index] || 'race';
    let choices;
    if (situation === 'scenery') {
      choices = (landmarks[id] || []).flatMap((landmark) =>
        ['trackside', 'head-on', 'rear', 'raised'].map((style) => shot(id, situation, style, landmark)));
    } else {
      const styles = {
        start: ['lobby', 'rear', 'head-on', 'trackside', 'raised'],
        race: ['lobby', 'rear', 'head-on', 'trackside', 'raised'],
        rocket: ['head-on', 'raised', 'trackside'],
        impact: ['raised', 'trackside', 'rear'],
        monster: ['head-on', 'trackside', 'raised'],
        split: ['chase']
      }[situation];
      choices = styles.map((style) => shot(id, situation, style, null, situation === 'split' ? pick(splitPlayers) : 1));
    }
    // Every track gets a timed race fallback. The remaining tracks are kept as
    // reserves for moments the live race fails to reach.
    const backup = ['lobby', 'rear', 'trackside', 'raised'].map((style) => shot(id, 'race', style));
    const recipe = [...shuffled(choices), ...shuffled(backup)].find((choice) => !seen.has(signature(choice)));
    if (!recipe) return [];
    seen.add(signature(recipe));
    return [recipe];
  });
}

function readFraming({ framing, subtitle = '', id }) {
  if (framing) return framing;
  const [name, layout, angle] = subtitle.split(' · ');
  const split = Object.entries(splitLabels).find(([, label]) => label === layout);
  const players = id === 'four-way' ? 4 : split ? Number(split[0]) : 1;
  const camera = Object.entries(cameraLabels).find(([, label]) => label === (split ? angle : layout))?.[0]
    || ((players > 1 && !angle) || layout === 'Chase' || layout === 'Chase camera' ? 'chase' : undefined)
    || (layout === 'Lead battle' || layout === 'Follow the leaders' ? 'lobby' : undefined);
  return { track: trackIds.get(name), players, camera };
}

function supportsFraming({ players, camera }) {
  return playerLayouts.includes(players) && (players === 1 || camera === 'chase');
}

export function hasSupportedFraming(shot) {
  return supportsFraming(readFraming(shot));
}

// Prefer combinations that have never been captured, then look for gaps in
// each dimension. Count saved picks more heavily and spread each new batch
// across layouts and angles even when one of them dominates the backlog.
export function gapRecipes(previous, history) {
  const keys = ({ track, players, camera }) => [
    track && `track:${track}`, `layout:${players}`, camera && `camera:${camera}`,
    track && camera && `${track}/${players}/${camera}`
  ];
  const frequency = new Map();
  const bump = (map, key, by) => { if (key) map.set(key, (map.get(key) || 0) + by); };
  for (const item of history) {
    const framing = readFraming(item);
    if (!supportsFraming(framing)) continue;
    for (const key of keys(framing)) bump(frequency, key, item.selected ? 3 : 1);
  }

  const seen = new Set(previous.map(signature));
  const choices = TRACK_LIST.flatMap(({ id }) => playerLayouts.flatMap((players) => {
    const styles = players === 1 ? ['lobby', ...Object.keys(cameras)] : ['chase'];
    return styles.map((style) => {
      const landmark = players === 1 && style !== 'lobby' && randomInt(2) ? pick(landmarks[id]) : null;
      const situation = players > 1 ? 'split' : pick(['start', 'race']);
      const recipe = shot(id, situation, style, landmark, players);
      return { recipe, dimensions: keys(recipe.framing), jitter: randomInt(100) / 200 };
    });
  })).filter(({ recipe }) => !seen.has(signature(recipe)));

  const inBatch = new Map();
  const score = ({ dimensions: [track, layout, camera, combination], jitter }) =>
    (frequency.has(combination) ? 100 + Math.log1p(frequency.get(combination)) : 0) +
    [track, layout, camera].reduce((sum, key) =>
      sum + Math.log1p(frequency.get(key) || 0) + (inBatch.get(key) || 0), jitter);

  const ordered = [];
  while (choices.length) {
    choices.sort((a, b) => score(a) - score(b));
    const { recipe, dimensions: [track, layout, camera] } = choices[0];
    ordered.push(recipe);
    for (const key of [layout, camera]) bump(inBatch, key, 1);
    for (let i = choices.length - 1; i >= 0; i--) {
      if (choices[i].dimensions[0] === track) choices.splice(i, 1);
    }
  }
  return ordered;
}

export async function renderArtworkBatch(origin, directory, previous, history) {
  const browser = await launchBrowser({ fixedFrames: true });
  try {
    const { w, h, scale } = CAROUSEL_SIZE;
    const page = await browser.page({
      viewport: { width: w, height: h }, deviceScaleFactor: scale, ignoreHTTPSErrors: true
    });
    await mkdir(directory, { recursive: true });
    const screenshots = [];
    const recipes = history ? gapRecipes(previous, history) : randomRecipes(previous);
    for (const recipe of recipes) {
      const { id, title, subtitle } = recipe;
      try {
        const { png } = await captureArtwork(page, origin, recipe, scale);
        const jpg = await encode(page, png, { width: w * scale, height: h * scale, quality: 0.94 });
        const preview = await encode(page, png, { width: w / 2, height: h / 2, quality: 0.87 });
        await writeFile(path.join(directory, `${id}.jpg`), jpg);
        await writeFile(path.join(directory, `${id}-preview.jpg`), preview);
        const entry = { id, title, subtitle, subject: recipe.subject, framing: recipe.framing, generatorVersion };
        const metadata = path.join(directory, `${id}.json`);
        await writeFile(`${metadata}.tmp`, JSON.stringify(entry));
        await rename(`${metadata}.tmp`, metadata);
        screenshots.push(entry);
        if (screenshots.length === RANDOM_BATCH_SIZE) return screenshots;
      } catch (error) {
        console.error(`[artwork] ${id}: ${error.message}`);
      }
    }
    throw new Error(`Rendered ${screenshots.length} of ${RANDOM_BATCH_SIZE} screenshots.`);
  } finally {
    await browser.close();
  }
}
