// The display's screens, live: one card per screen, its states on buttons.
//
// THE SCENARIO TABLE IS IMPORTED, not restated. `public/shared/galleryScenarios.js`
// is the same module the capture script (`npm run shots:web`), the Web vs TVs
// gallery and tests/shots-manifest.test.js read — a second hand-kept list here
// is how this page and the capture would drift into showing different games.
// The entry shape and what `animated` means are documented there.

import * as Gallery from './gallery-common.js';
import { GALLERY_SCENARIOS, GALLERY_SCREENS, entryAt, screenCards } from './shared/galleryScenarios.js';

const state = Gallery.loadState();
const picks = state.displayPicks;
state.players ||= window.MAX_PLAYERS;
const SEATS = Array.from({ length: window.MAX_PLAYERS }, (_, i) => i);
const COUNTS = SEATS.map((i) => i + 1);

// Only the DISPLAY PAGE's screens: a `tvOnly` entry has nothing to mount, and a
// `page` entry (the licenses page) is a page the server refuses to frame (CSP
// frame-ancestors in public/.htaccess). Both are on /gallery-shots.html, where a
// still can stand for either.
const screens = screenCards(GALLERY_SCREENS, GALLERY_SCENARIOS.filter((s) => s.key));

const dims = () => Gallery.DISPLAY_AR_DIMS[state.displayAR];

// The player counts a variant can be shown at: all of them, since the count an
// entry pins is only the one it is PHOTOGRAPHED at. The store set is the listing,
// so its cards stay as they are shot.
const countsOf = (variant) => (variant.entries.some((s) => s.seatless || s.store) ? [] : COUNTS);

function screenCard(screen) {
  const pick = picks[screen.id] ??= {};
  const set = (key) => (value) => { pick[key] = value; Gallery.saveState(state); sync(); };
  const views = Gallery.variantRow(screen, set('variant'));
  const players = screen.variants.some((v) => countsOf(v).length)
    && Gallery.pickRow('Players', COUNTS.map((n) => [n, n]), set('players'));
  const hosts = screen.variants.some((v) => v.entries.some((s) => s.hostVariant))
    && Gallery.pickRow('Host', SEATS.map((i) => [i, 'P' + (i + 1)]), set('host'),
                       SEATS.map((i) => window.CAR_COLORS[i]));

  // What the card's buttons and the toolbar make of the table.
  function resolve() {
    const variant = screen.variants.find((v) => v.label === pick.variant) || screen.variants[0];
    const counts = countsOf(variant);
    const wanted = pick.players || state.players;
    const entry = entryAt(variant, wanted);
    const seats = counts.length ? wanted : entry.params?.players || window.MAX_PLAYERS;
    const host = Math.min(pick.host || 0, seats - 1);
    const params = { ...entry.params };
    if (!entry.seatless) params.players = seats;
    if (entry.hostVariant) params.host = host;
    return { variant, counts, entry, seats, host, url: Gallery.displayURL(entry.key, params) };
  }
  function paint({ variant, counts, entry, seats, host }) {
    if (views) views.paint(variant.label);
    if (players) players.paint(counts.length ? seats : null, counts);
    if (hosts) hosts.paint(entry.hostVariant ? host : null, entry.hostVariant ? SEATS.slice(0, seats) : []);
  }
  function sync() {
    const now = resolve();
    paint(now);
    card._setUrl(now.url, !!now.entry.animated);
  }

  const first = resolve();
  paint(first);
  const card = Gallery.makeCard({
    title: screen.title, frameClass: 'display', logical: dims(),
    url: first.url, animated: !!first.entry.animated,
    rows: [views, players, hosts].filter(Boolean)
  });
  card._sync = sync;
  return card;
}

const grid = Gallery.cardGrid(document.getElementById('display-rows'));
let cards = [];
function render() {
  cards = [];
  grid.show(Gallery.screenSections(screens, state.displayEvery, (screen) => {
    const card = screenCard(screen);
    cards.push(card);
    return card;
  }));
}

document.getElementById('toolbar').append(
  Gallery.bindRow(state, 'players', 'Players', COUNTS.map((n) => [n, n]), () => {
    for (const pick of Object.values(picks)) delete pick.players;
    Gallery.saveState(state);
    cards.forEach((c) => c._sync());
  }),
  Gallery.bindSelect(state, 'displayAR', 'Shape',
    [['16x9', '16:9'], ['21x9', '21:9'], ['4x3', '4:3'], ['1x1', '1:1']], () => grid.relayout(dims())),
  Gallery.bindLanguage(state, () => cards.forEach((c) => c._sync())),
  Gallery.bindToggle(state, 'displayEvery', 'Every variation', render)
);
render();
