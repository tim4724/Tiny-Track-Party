// Paint the live results markup one finish at a time. Only the settled
// podium needs a viewport, so the grid can share one model and skip WebGL.
import * as ui from './display/NativeUiModel.js';
import * as flow from './display/NativeRaceFlow.js';
import { renderResults } from './display/raceOverlays.js';
import { stagePodium } from './display/PreviewCup.js';
import { ordinal } from './shared/format.js';

const $ = id => document.getElementById(id);
const cupSelect = $('podium-cup');
const players = $('podium-players');
const dialog = $('podium-detail');
const grid = $('podium-grid');

const [html] = await Promise.all([
  fetch('/display/index.html').then(r => r.text()), ui.init(), flow.init()
]);
const template = document.createElement('template');
template.innerHTML = html;
const source = template.content.querySelector('#results');
$('podium-source').append(source);
const carCount = window.CAR_MODELS.length;
ui.configure({ maxPlayers: window.MAX_PLAYERS, carCount });
const { cups } = ui.catalogue();
flow.configure({
  cups, carCount, fieldSize: window.FIELD_SIZE, colorCount: window.CAR_COLORS.length,
  aiPrefix: 'ai-', carStats: window.CAR_STATS
});
for (const cup of cups) cupSelect.append(new Option(cup.name, cup.id));
for (let n = 1; n <= window.MAX_PLAYERS; n++) players.append(new Option(n, n));
players.value = window.MAX_PLAYERS;
dialog.addEventListener('close', () => dialog.querySelector('iframe')?.remove());

function card(place) {
  const section = document.createElement('section');
  const caption = document.createElement('div');
  caption.className = 'caption';
  const heading = document.createElement('h3');
  heading.textContent = 'Best human finish · ' + ordinal(place);
  const expand = document.createElement('button');
  expand.className = 'ctrl';
  expand.textContent = 'Expand';
  caption.append(heading, expand);
  const frame = document.createElement('iframe');
  frame.title = heading.textContent;
  frame.tabIndex = -1;
  frame.srcdoc = `<!doctype html><meta charset="utf-8">
    <link rel="stylesheet" href="/shared/theme.css">
    <link rel="stylesheet" href="/display/display.css">
    <link rel="stylesheet" href="/gallery-podium.css">
    <body class="pit-pass">${source.outerHTML}</body>`;
  const shot = document.createElement('div');
  shot.className = 'shot';
  shot.append(frame);
  expand.onclick = shot.onclick = () => {
    $('podium-title').textContent = heading.textContent;
    dialog.append(frame.cloneNode());
    dialog.showModal();
  };
  section.append(caption, shot);
  return section;
}

function paint() {
  const cup = cups[cupSelect.selectedIndex];
  const count = Number(players.value);
  const track = cup.tracks[0];
  const cars = new Map(flow.benchField(track, count, 1).field.map(car => [car.peerIndex, car]));
  const cards = [];
  function show(place) {
    const board = ui.previewBoard('podium', track, count, 1);
    stagePodium(board, cup, place);
    const view = ui.resultsView(board, { intermissionMs: flow.intermissionMs() });
    renderResults({ ...view, racePhaseMs: 0 }, window.CAR_COLORS, () => {
      cards.push(card(place));
      if (place < 4) return show(place + 1);
      grid.replaceChildren(...cards);
      $('podium-status').textContent = '';
    }, { cars, cup });
  }
  show(1);
}

players.onchange = cupSelect.onchange = paint;
paint();
