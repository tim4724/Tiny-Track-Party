// Pads and puddles: every boost pad and puddle on every track, on a map of its
// lap, and the race through the picked one on a loop from the driver's seat.
//
// The maps are the engine's: the built track says where things lie (so a loop's
// own launch strip is here too) and its frames put them on the baked map. The
// view is the real display page (/?scenario=landmarks), driven through its
// window.__landmarks like the track's stage. With BEFORE=<ref> on the dev server
// the maps also show, hollow, where that commit had them.
import { TRACKS, CUPS } from '/shared/tracks.js';
import { loadNativeRuntime } from './display/nativeRuntime.js';
import { init as initMaps, trackSchematic, projectPosition } from './display/NativeSchematic.js';

const $ = (id) => document.getElementById(id);
const frame = $('pp-stage');
const NAMES = { oil: 'Puddle', pad: 'Boost pad', strip: 'Launch strip' };
const state = { show: 'all', players: '1', tier: 'full', speed: '1' };
const items = [];   // every pad and puddle, in lap order, track by track
let at = null, lm = null, loads = 0;

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}
function svg(tag, attrs, title) {
  const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const k in attrs) n.setAttribute(k, attrs[k]);
  if (title) n.append(Object.assign(document.createElementNS(n.namespaceURI, 'title'), { textContent: title }));
  return n;
}

const M = await loadNativeRuntime();
await initMaps();
const trackJson = M.cwrap('ttp_track_json', 'string', ['string', 'number', 'number']);
const framesJson = M.cwrap('ttp_track_frames_json', 'string', ['string', 'string']);
const old = await fetch('/api/before').then((r) => (r.ok ? import('/before/shared/tracks.js') : null)).catch(() => null);

function trackCard(id) {
  const built = JSON.parse(trackJson(id, 3, 1));
  const map = trackSchematic(id);
  const spots = (list) => {
    const frames = JSON.parse(framesJson(id, JSON.stringify(list.map((o) => o.s))));
    return list.map((o, i) => {
      const { pos, lateral } = frames[i];
      return projectPosition(map.proj, { x: pos.x + lateral.x * o.lat, z: pos.z + lateral.z * o.lat });
    });
  };
  const mine = [
    ...built.pads.map((p) => ({ kind: p.shape === 'strip' ? 'strip' : 'pad', s: p.s, lat: p.lat })),
    ...built.hazards.map((h) => ({ kind: 'oil', s: h.s, lat: h.lat }))
  ].sort((a, b) => a.s - b.s);

  const view = svg('svg', { role: 'group', 'aria-label': `${TRACKS[id].name}, the lap from above` });
  view.append(svg('path', { d: map.d, class: 'pp-road' }));
  // The baked map is a square; the card's is cut to the road.
  const pts = map.d.match(/[\d.]+ [\d.]+/g).map((p) => p.split(' ').map(Number));
  const [x0, y0] = [0, 1].map((k) => Math.min(...pts.map((p) => p[k])) - 12);
  const [x1, y1] = [0, 1].map((k) => Math.max(...pts.map((p) => p[k])) + 12);
  view.setAttribute('viewBox', `${x0} ${y0} ${x1 - x0} ${y1 - y0}`);
  // The start line, and which way the lap runs.
  const [from, to] = spots([{ s: 0, lat: 0 }, { s: 6, lat: 0 }]);
  const turn = Math.atan2(to.y - from.y, to.x - from.x) * 180 / Math.PI;
  view.append(svg('path', { d: 'M-3 -7 L9 0 L-3 7 Z', class: 'pp-start', transform: `translate(${from.x} ${from.y}) rotate(${turn})` }, 'Start'));
  for (const p of spots(built.boxes)) view.append(svg('circle', { cx: p.x, cy: p.y, r: 1.4, class: 'pp-box' }));
  if (old && old.TRACKS[id]) {
    const was = old.TRACKS[id];
    for (const [kind, list] of [['pad', was.pads], ['oil', was.oils]]) {
      for (const p of spots(list.map((o) => ({ s: o.u * built.length, lat: o.lat })))) {
        view.append(svg('circle', { cx: p.x, cy: p.y, r: 5, class: `pp-was pp-was--${kind}` }, `${NAMES[kind]}, before`));
      }
    }
  }
  const card = el('div', 'pp-card');
  const count = {};
  const chips = el('div', 'pp-chips');
  spots(mine).forEach((p, i) => {
    const it = mine[i];
    count[it.kind] = (count[it.kind] || 0) + 1;
    Object.assign(it, { track: id, id: `${it.kind}-${count[it.kind]}`, card });
    it.name = `${NAMES[it.kind]} ${count[it.kind]}`;
    it.mark = svg('circle', { cx: p.x, cy: p.y, r: 6.5, class: `pp-mark pp-mark--${it.kind}` }, it.name);
    it.chip = el('button', `pp-chip pp-chip--${it.kind}`, it.name);
    for (const n of [it.mark, it.chip]) n.addEventListener('click', () => pick(it));
    view.append(it.mark);
    chips.append(it.chip);
    items.push(it);
  });
  card.append(el('h3', '', TRACKS[id].name), view, chips);
  return card;
}

$('pp-maps').append(el('p', 'legend__note', 'Green: boost pad (dark: a loop\'s own launch strip). Orange: puddle. '
  + 'Purple: item boxes. Arrow: start.' + (old ? ' Dashed: where it was before.' : '')));
for (const cup of CUPS) {
  const row = el('div', 'pp-cup');
  row.append(...cup.tracks.map(trackCard));
  $('pp-maps').append(el('h2', '', cup.name), row);
}

const shown = (it) => state.show === 'all' || (it.kind === 'oil') === (state.show === 'oil');

function paint() {
  for (const it of items) {
    for (const n of [it.mark, it.chip]) {
      n.classList.toggle('is-at', it === at);
      n.classList.toggle('is-off', !shown(it));
    }
    it.card.classList.toggle('is-at', it.track === at.track);
  }
  for (const key of Object.keys(state)) {
    for (const b of document.querySelectorAll(`#pp-${key} [data-value]`)) {
      b.classList.toggle('is-on', b.dataset.value === state[key]);
      b.setAttribute('aria-pressed', String(b.dataset.value === state[key]));
    }
  }
  $('pp-what').textContent = `${TRACKS[at.track].name}: ${at.name}${lm ? '' : ' (loading)'}`;
  $('pp-pause').textContent = lm && lm.race().paused ? 'Resume' : 'Pause';
  $('pp-stage-link').href = '/gallery-landmarks.html#'
    + new URLSearchParams({ track: at.track, view: 'race', players: state.players, tier: state.tier });
}

function pick(it) {
  const sameTrack = at && at.track === it.track;
  at = it;
  history.replaceState(null, '', '#' + new URLSearchParams({ track: it.track, item: it.id }));
  it.card.scrollIntoView({ block: 'nearest' });
  if (sameTrack && lm) drive();
  else load();
  paint();
}

function drive() {
  lm.timeScale(+state.speed);
  lm.drivePast(at.s, 2);
}

// The stage on the picked item's track. A later load abandons this one's wait.
function load() {
  const gen = ++loads;
  lm = null;
  const q = new URLSearchParams({ scenario: 'landmarks', track: at.track, players: state.players });
  if (state.tier === 'lite') q.set('detail', 'lite');
  frame.src = '/?' + q;
  const wait = async () => {
    if (gen !== loads) return;
    const w = frame.contentWindow;
    // The old page's hook is there until the new document commits.
    const hook = w && w.location.href === frame.src && w.__landmarks;
    if (!hook) { setTimeout(wait, 120); return; }
    try { await hook.ready(); } catch (e) { $('pp-what').textContent = `The track did not build: ${e.message}`; return; }
    if (gen !== loads) return;
    lm = hook;
    w.addEventListener('keydown', onKey);
    drive();
    paint();
  };
  wait();
}

function step(d) {
  const list = items.filter((it) => shown(it) || it === at);
  pick(list[(list.indexOf(at) + d + list.length) % list.length]);
}
function pause() {
  if (lm) lm.pause();
  paint();
}

async function saveNote() {
  const note = $('pp-note').value.trim();
  if (!note || !lm) return;
  const { png, w, h, meta } = lm.shot();
  const body = { note, pins: [], png, marked: null,
                 meta: { ...meta, tier: state.tier, picture: { w, h }, link: location.href,
                         item: { kind: at.kind, name: at.name, s: at.s, lat: at.lat } } };
  try {
    const res = await fetch('/api/review-note', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!res.ok) throw new Error((await res.json()).error);
    const { id } = await res.json();
    $('pp-note').value = '';
    $('pp-what').textContent = `Saved ${id}`;
  } catch (e) {
    $('pp-what').textContent = `Not saved: ${e.message}`;   // the text stays in the box
  }
}

function onKey(e) {
  if (e.target.tagName === 'INPUT' || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === 'ArrowLeft') step(-1);
  else if (e.key === 'ArrowRight') step(1);
  else if (e.key === ' ') pause();
  else return;
  e.preventDefault();
}
addEventListener('keydown', onKey);
$('pp-prev').addEventListener('click', () => step(-1));
$('pp-next').addEventListener('click', () => step(1));
$('pp-pause').addEventListener('click', pause);
$('pp-save').addEventListener('click', saveNote);
$('pp-note').addEventListener('keydown', (e) => { if (e.key === 'Enter') saveNote(); });
for (const key of Object.keys(state)) {
  $(`pp-${key}`).addEventListener('click', (e) => {
    const { value } = e.target.dataset;
    if (!value || value === state[key]) return;
    state[key] = value;
    if (key === 'speed') { if (lm) lm.timeScale(+value); }
    else if (key !== 'show') load();
    paint();
  });
}

const linked = new URLSearchParams(location.hash.slice(1));
pick(items.find((it) => it.track === linked.get('track') && it.id === linked.get('item'))
  || items.find((it) => it.track === linked.get('track')) || items[0]);
