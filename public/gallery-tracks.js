// Track gallery: one section per cup, each track a live card seen three ways and
// a link to its stage (gallery-landmarks.html), in the view the card is on. The
// overview is the display's track preview (/?scenario=track&track=<id>): the
// whole layout under a slowly orbiting camera with a small AI field driving it.
import { TRACKS, CUPS } from '/shared/tracks.js';
import * as Gallery from './gallery-common.js';

const state = Gallery.loadState();
const picks = state.trackPicks;
// [label, scenario, its params, the stage's]
const VIEWS = {
  overview: ['Overview', 'track', {}, { view: 'top', players: 1 }],
  race1: ['Race 1', 'racing', { players: 1, seed: 1 }, { view: 'race', players: 1 }],
  race4: ['Race 4', 'racing', { players: 4, seed: 1 }, { view: 'race', players: 4 }]
};
if (!VIEWS[state.trackView]) state.trackView = 'overview';
for (const id of Object.keys(picks)) if (!VIEWS[picks[id]]) delete picks[id];
const VIEW_OPTIONS = Object.entries(VIEWS).map(([id, [label]]) => [id, label]);

function trackCard(id) {
  const views = Gallery.pickRow('View', VIEW_OPTIONS, (view) => {
    picks[id] = view;
    Gallery.saveState(state);
    sync();
  });
  const stage = document.createElement('a');
  stage.className = 'open-link';
  stage.textContent = 'Open track →';
  function url() {
    const view = picks[id] || state.trackView;
    views.paint(view);
    const [, scenario, params, onStage] = VIEWS[view];
    stage.href = '/gallery-landmarks.html#' + new URLSearchParams({ track: id, ...onStage, tier: state.detail });
    return Gallery.displayURL(scenario,
      { track: id, ...params, detail: state.detail === 'lite' ? 'lite' : null });
  }
  function sync() { card._setUrl(url(), true); }
  const card = Gallery.makeCard({
    title: TRACKS[id].name, frameClass: 'display', logical: Gallery.DISPLAY_AR_DIMS['16x9'], url: url(), animated: true,
    rows: [views], link: stage
  });
  card._sync = sync;
  return card;
}

const sections = CUPS.map((cup) => ({ title: cup.name.replace(/ Cup$/, ''), cards: cup.tracks.map(trackCard) }));
const cards = sections.flatMap((s) => s.cards);
const grid = Gallery.cardGrid(document.getElementById('track-rows'));
const syncAll = () => cards.forEach((c) => c._sync());

document.getElementById('toolbar').append(
  Gallery.bindRow(state, 'trackView', 'View', VIEW_OPTIONS, () => {
    for (const id of Object.keys(picks)) delete picks[id];
    Gallery.saveState(state);
    syncAll();
  }),
  Gallery.bindRow(state, 'detail', 'Detail', [['full', 'Full'], ['lite', 'Lite']], syncAll)
);
grid.show(sections);
