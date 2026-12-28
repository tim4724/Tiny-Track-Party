export const FPS = 60;
export const ARTWORK_RECIPE_VERSION = 1;

const race = (id, title, kind, track, moment, camera, params) => ({
  id, title, kind, key: 'racing', params: { track, players: 1, seed: 1, hud: 0, detail: 'full', ...params },
  moment, ...(camera && { camera })
});

// Landmark moments follow the first human seat to a named set piece. Camera
// offsets are metres forward, right and up from the road at that piece.
function scenery(id, title, track, model, meters, eye, target, fov = 51) {
  return race(id, title, 'Scenery', track, { landmark: model, meters }, { eye, target, fov });
}

const action = (id, title, track, type, item, after, params) =>
  race(id, title, 'Action', track, { event: { type, item, after } }, null, params);

export const CANDIDATES = [
  scenery('reef-stacks', 'Between the reef stacks', 'tidepool', 'set-reef-stacks', -5, [-19, -10, 5.5], [2, 1.5, 2]),
  scenery('sea-arch', 'Through the sea arch', 'tidepool', 'set-headland-arch', -5, [-21, 10, 5], [1, 0, 2.8]),
  scenery('pirate-lookout', 'Under the pirates’ rope bridge', 'cove', 'set-pirate-lookout', -4, [-15, 2, 3.8], [0, 0, 3.4]),
  scenery('glacier-seracs', 'Racing beneath blue ice', 'glacier', 'set-glacier-seracs-a', -5, [-8, 12, 5], [2, -4, 2.5]),
  scenery('alpine-farm', 'The snowy farm bend', 'flurry', 'set-flurry-farm', -3, [10, 11, 6], [-1, -7, 2.8]),
  scenery('village-street', 'Through the toy village', 'ribbon', 'set-village-street', -2, [-13, 0, 2.5], [9, 0, 2.5]),
  scenery('village-church', 'The village and its church', 'ribbon', 'set-village-church', 0, [-21, -13, 9], [5, 9, 3.8]),
  scenery('mine-headframe', 'Under the mine headframe', 'gulch', 'set-headframe', -5, [-16, 4, 3.4], [0, 0, 3.9]),
  scenery('canyon-descent', 'Down into the gulch', 'gulch', 'set-canyon-bend-gulch', 0, [-10, -9, 8], [6, 1, 1]),
  scenery('castle-gate', 'Storming the castle gate', 'gauntlet', 'set-castle-gate', -5, [-11, -3, 4.7], [1, 0, 4.2]),
  scenery('marble-loop', 'Past the marble run', 'helix', 'set-marble-run-loop', 0, [12, 10, 9], [0, 0, 2.5]),
  action('rocket-in-flight', 'Rocket in flight', 'tangle', 'item_use', 'rocket', 10, { item: 'rocket', seed: 3 }),
  action('rocket-impact', 'Rocket impact', 'tangle', 'spin', 'rocket', 28, { item: 'rocket' }),
  action('monster-grow', 'Monster truck transformation', 'driftwood', 'item_use', 'monster', 23, { item: 'monster' }),
  race('pack-launch', 'The field breaks from the grid', 'Action', 'riptide', { frame: 126 }, null, { cam: 'follow' }),
  race('riptide-four-way', 'Beachside split screen', 'Action', 'riptide', { frame: 405 }, null, { players: 4, hud: 1 }),
  race('four-way', 'Four phones, one screen', 'Action', 'tidepool', { frame: 1290 }, null, { players: 4, hud: 1 }),
];
