// The phone's screens, live: one card per screen, its states on buttons. The
// table is shared/galleryScenarios.js's, which scripts/ui-pass reads too.

import * as Gallery from './gallery-common.js';
import { PHONE_SCENARIOS, PHONE_SCREENS, screenCards } from './shared/galleryScenarios.js';

const state = Gallery.loadState();
const picks = state.phonePicks;
const screens = screenCards(PHONE_SCREENS, PHONE_SCENARIOS);
const SEATS = Array.from({ length: window.MAX_PLAYERS }, (_, i) => i);
const dims = () => Gallery.controllerDims(state);

function screenCard(screen) {
  const pick = picks[screen.id] ??= {};
  const views = Gallery.variantRow(screen, (label) => {
    pick.variant = label;
    Gallery.saveState(state);
    sync();
  });
  function url() {
    const variant = screen.variants.find((v) => v.label === pick.variant) || screen.variants[0];
    if (views) views.paint(variant.label);
    const [entry] = variant.entries;
    return entry.onDisplay ? Gallery.displayURL(entry.key) : Gallery.controllerURL(entry.key, state.viewAs, state.phoneAirConsole);
  }
  function sync() { card._setUrl(url()); }
  const card = Gallery.makeCard({
    title: screen.title, frameClass: 'controller', logical: dims(), url: url(), rows: views ? [views] : []
  });
  card._sync = sync;
  return card;
}

const grid = Gallery.cardGrid(document.getElementById('controller-rows'));
let cards = [];
function render() {
  cards = [];
  grid.show(Gallery.screenSections(screens, state.phoneEvery, (screen) => {
    const card = screenCard(screen);
    cards.push(card);
    return card;
  }));
}

// Device and orientation don't change what a frame loads. A portrait card is as
// tall as a landscape one is wide.
function relayout() {
  const d = dims();
  grid.size(Math.round(420 * Math.min(1, d.w / d.h)));
  grid.relayout(d);
}

document.getElementById('toolbar').append(
  Gallery.bindRow(state, 'viewAs', 'Player', SEATS.map((i) => [i, 'P' + (i + 1)]),
    () => cards.forEach((c) => c._sync()), SEATS.map((i) => window.CAR_COLORS[i])),
  Gallery.bindSelect(state, 'controllerDevice', 'Device',
    Gallery.CONTROLLER_DEVICES.map((d) => [d.id, `${d.label} · ${d.w}×${d.h}`]), relayout),
  Gallery.bindRow(state, 'controllerOrientation', 'Held',
    [['landscape', 'Landscape'], ['portrait', 'Portrait']], relayout),
  Gallery.bindToggle(state, 'phoneEvery', 'Every variation', render),
  Gallery.bindToggle(state, 'phoneAirConsole', 'AirConsole', () => cards.forEach((c) => c._sync()))
);
render();
relayout();
