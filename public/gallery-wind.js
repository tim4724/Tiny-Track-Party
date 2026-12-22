// Tune the boost wind live on a racing Tangle, the drift kick's beside the pad
// and item boosts', so the two can be lined up. The full-skill autopilot
// drifts the tight corners and earns kicks; every slider writes one of the
// renderer's knobs (ttp_display_debug_wind), and the shipped values come from
// the engine, so this page holds none of its own.

const KINDS = [['drift', 'Drift'], ['boost', 'Boost']];
// [knob, label, min, max, step]
const KNOBS = [
  ['opacity', 'Opacity at level 1', 0, 8, 0.05],
  ['opacityEnd', 'Opacity as the level runs out', 0, 4, 0.05],
  ['curve', 'Fade curve (lower stays bright longer)', 0.1, 2, 0.05],
  ['lenFull', 'Length at level 1', 0.1, 3, 0.05],
  ['lenEnd', 'Length as the level runs out', 0, 3, 0.05],
  ['width', 'Width', 0.02, 0.3, 0.01],
  ['out', 'Distance beside the car', 0, 1.5, 0.05],
  ['jitter', 'Spread outward', 0, 1, 0.05],
  ['peak', 'Brightest point (nose +0.45, tail -0.45)', -2.3, 0.6, 0.05],
  ['lift', 'Height above the road', 0, 0.4, 0.01],
  ['liftSpread', 'Height spread', 0, 0.4, 0.01],
  ['trail', 'In turns: 0 fixed to the car, 1 lies along the path', 0, 1, 1],
  ['speed', 'Flow speed', 0.2, 2, 0.05]
];

const saved = new URLSearchParams(location.hash.slice(1));
// A link from an older page may name a mode or field this one lacks.
const pickSaved = (key, allowed) => (allowed.includes(saved.get(key)) ? saved.get(key) : allowed[0]);
let mode = pickSaved('mode', ['alternate', 'live', 'drift', 'boost']);
let bots = pickSaved('bots', ['0', '3']);
let showing = 'drift';      // which kind Alternate holds right now
const values = {};          // 'drift.opacity' → on screen
const shipped = {};         // ...and as the engine ships it
const frame = document.getElementById('race');
const panel = document.getElementById('panel');
const win = () => frame.contentWindow;
const display = () => win()?.__scene?.display;
const hex = (n) => '#' + Math.round(n).toString(16).padStart(6, '0');

// A slider row: [name] [range] [value]. `onInput` hears the new value.
function slider(parent, cls, name, min, max, step, value, onInput) {
  const row = document.createElement('label');
  row.className = 'pair ' + cls;
  row.innerHTML = '<span></span><input type="range"><output></output>';
  row.querySelector('span').textContent = name;
  const input = row.querySelector('input');
  Object.assign(input, { min, max, step, value });
  const out = row.querySelector('output');
  const show = () => { out.textContent = Number(input.value).toFixed(2); };
  input.addEventListener('input', () => { show(); onInput(Number(input.value)); });
  show();
  parent.append(row);
  return { row, input, show };
}

// The preview's own controls.
const levels = {
  drift: slider(document.getElementById('levels'), 'drift', 'Drift', 0.05, 1, 0.01, saved.get('level.drift') || 1, () => apply()),
  boost: slider(document.getElementById('levels'), 'boost', 'Boost', 0.05, 1, 0.01, saved.get('level.boost') || 0.83, () => apply())
};
const slow = slider(document.getElementById('speedrow'), '', 'Speed', 0.1, 1, 0.05, saved.get('slow') || 1, () => apply());

// One row per knob, a slider for each kind.
const knobs = {};
for (const [, label] of KNOBS) {
  const box = document.createElement('div');
  box.className = 'knob';
  box.textContent = label;
  document.getElementById('knobs').append(box);
}
const boxes = document.getElementById('knobs').children;
KNOBS.forEach(([k, , min, max, step], i) => {
  for (const [kind, name] of KINDS) {
    const id = `${kind}.${k}`;
    knobs[id] = slider(boxes[i], kind, name, min, max, step, 0, (v) => { values[id] = v; mark(id); apply(); });
  }
});
const tints = {};
for (const [kind, name] of KINDS) {
  const row = document.createElement('label');
  row.className = 'pair ' + kind;
  row.innerHTML = '<span></span><input type="color">';
  row.querySelector('span').textContent = name;
  const input = row.querySelector('input');
  input.addEventListener('input', () => { values[`${kind}.tint`] = parseInt(input.value.slice(1), 16); mark(`${kind}.tint`); apply(); });
  tints[kind] = { row, input };
  document.getElementById('tints').append(row);
}

// Puts a value on its control and colours it when it is not the shipped one.
function mark(id) {
  const [kind, k] = id.split('.');
  const control = k === 'tint' ? tints[kind] : knobs[id];
  if (k === 'tint') control.input.value = hex(values[id]);
  else { control.input.value = values[id]; control.show(); }
  control.row.classList.toggle('changed', values[id] !== shipped[id]);
}

function paintValues() {
  const lines = [];
  for (const [kind] of KINDS) {
    lines.push(kind + ':');
    for (const k of [...KNOBS.map(([k]) => k), 'tint']) {
      const id = `${kind}.${k}`;
      const say = (v) => (k === 'tint' ? hex(v) : String(v));
      lines.push(`  ${k} ${say(values[id])}${values[id] === shipped[id] ? '' : `  (shipped ${say(shipped[id])})`}`);
    }
  }
  document.getElementById('values').textContent = lines.join('\n');
}

const save = () => {
  const h = new URLSearchParams({ mode, bots, slow: slow.input.value,
    'level.drift': levels.drift.input.value, 'level.boost': levels.boost.input.value });
  for (const id of Object.keys(values)) {
    if (values[id] !== shipped[id]) h.set(id, id.endsWith('.tint') ? hex(values[id]) : values[id]);
  }
  history.replaceState(null, '', '#' + h);
};

// Everything the page sets, written to the race in the frame.
function apply() {
  const d = display();
  if (!d) return;
  for (const id of Object.keys(values)) d.debugWind(id, values[id]);
  const held = mode === 'alternate' ? showing : mode;
  for (const [kind] of KINDS) d.debugWind(`${kind}.hold`, held === kind ? Number(levels[kind].input.value) : -1);
  win().__scene.setTimeScale(Number(slow.input.value));
  document.getElementById('showing').textContent = held === 'live'
    ? 'Live: wind only when a car boosts or releases a charged drift'
    : `Showing: ${held === 'drift' ? 'Drift' : 'Boost'} wind, held at level ${Number(levels[held].input.value).toFixed(2)}`;
  paintValues();
  save();
}
setInterval(() => {
  if (mode !== 'alternate') return;
  showing = showing === 'drift' ? 'boost' : 'drift';
  apply();
}, 1500);

function choice(attr, get, pick) {
  const buttons = [...document.querySelectorAll(`[data-${attr}]`)];
  const paintChoice = () => buttons.forEach((b) => b.classList.toggle('is-on', b.dataset[attr] === get()));
  for (const b of buttons) b.addEventListener('click', () => { pick(b.dataset[attr]); paintChoice(); });
  paintChoice();
}
choice('mode', () => mode, (m) => { mode = m; apply(); });
choice('bots', () => bots, (n) => { if (n !== bots) { bots = n; load(); } });

// Copies one kind's look onto the other, all but the colour.
const copyKind = (from, to) => {
  for (const [k] of KNOBS) { values[`${to}.${k}`] = values[`${from}.${k}`]; mark(`${to}.${k}`); }
  apply();
};
document.getElementById('to-boost').addEventListener('click', () => copyKind('drift', 'boost'));
document.getElementById('to-drift').addEventListener('click', () => copyKind('boost', 'drift'));
document.getElementById('reset').addEventListener('click', () => {
  for (const id of Object.keys(shipped)) { values[id] = shipped[id]; mark(id); }
  apply();
});
document.getElementById('copy').addEventListener('click', async (e) => {
  await navigator.clipboard.writeText(document.getElementById('values').textContent);
  e.target.textContent = 'Copied';
  setTimeout(() => { e.target.textContent = 'Copy values'; }, 1200);
});

// The full-skill autopilot races Tangle for good, with the drift boost on.
function load() {
  panel.setAttribute('aria-busy', 'true');
  frame.src = '/?' + new URLSearchParams({ scenario: 'racing', track: 'tangle', players: '1', bots,
    seed: '13', laps: '999', hud: '0', driftboost: '1' });
}
frame.addEventListener('load', () => {
  // A framed preview holds its first frame (TestHarness holdFrame) until told
  // to play; the corner buttons are sized for a television.
  const wait = setInterval(() => {
    const w = win();
    if (!w?.__preview || !w.__scene?.display) return;
    clearInterval(wait);
    // Never leave the panel locked: a failure says what it was instead.
    try {
      w.__preview.play();
      w.document.getElementById('corner-btns').style.display = 'none';
      if (!Object.keys(shipped).length) {
        for (const [kind] of KINDS) {
          for (const k of [...KNOBS.map(([k]) => k), 'tint']) {
            const id = `${kind}.${k}`;
            shipped[id] = Number(display().debugWind(id).toFixed(4));   // the engine's float, as typed
            const mine = saved.get(id);
            values[id] = mine == null ? shipped[id] : k === 'tint' ? parseInt(mine.slice(1), 16) : Number(mine);
            mark(id);
          }
        }
      }
      apply();
    } catch (e) {
      document.getElementById('showing').textContent = 'The page failed: ' + e.message;
      throw e;
    } finally {
      panel.setAttribute('aria-busy', 'false');
    }
  }, 200);
});
load();
