// The car gallery: the shipped cars and the concepts (scripts/gen-concept-cars.py)
// in any colour and skin, parked under a free camera, or seen from any one's
// driver camera, parked or raced by the bots. The scene is display/garage.js; this page only says
// which cars it holds. The choice lives in the hash, so a link names a view.
const el = (id) => document.getElementById(id);
const { CAR_COLORS, CAR_MODELS, CAR_NAMES, CAR_SKINS } = window;
const { models: concepts } = await (await fetch('/assets/concepts/index.json')).json();
const cars = [
  ...CAR_MODELS.map((model, i) => ({ model, name: CAR_NAMES[i], note: 'In the game.' })),
  ...concepts.map((c) => {
    // tk-<car>-real is a roster car again, on a real car's proportions.
    const real = CAR_MODELS.findIndex((m) => c.name === m.replace('vehicle-', 'tk-') + '-real');
    return { model: c.name, real: real >= 0, name: CAR_NAMES[real] ?? c.name.replace(/^tk-/, ''),
      note: c.note.replace(/^Toy kit construction, front wheels in the open\. /, '') };
  })
];
const SETS = {
  shipped: 'In the game', own: 'Own skins', swap: 'Instead of Ace', real: 'Real proportions', new: 'Other ideas', trucks: 'Trucks',
  one: 'One car', skins: 'All skins', colors: 'All colours'
};
const TRUCKS = /-(engine|dumper)$/, SWAP = /^tk-(supercar|hatch|kart|formula|streamliner)$/;
const roster = cars.slice(0, CAR_MODELS.length), ideas = cars.slice(CAR_MODELS.length).filter((c) => !c.real);
// No row is longer than the grid (FIELD_SIZE).
// The cars up for Ace's place, after Ace itself.
const ROWS = { shipped: roster, swap: [roster[4], ...ideas.filter((c) => SWAP.test(c.model))], real: cars.filter((c) => c.real),
  new: ideas.filter((c) => !TRUCKS.test(c.model) && !SWAP.test(c.model)), trucks: ideas.filter((c) => TRUCKS.test(c.model)) };

// Skins drawn for one car alone, up for review: each car's follow the shared
// ones (car_paint.h's kOwnSkins), after its original.
const OWN = { 'vehicle-lemans': ['Shark', 'Voltage', 'Comet'], 'vehicle-buggy': ['Big wave', 'Aloha', 'Sundown'] };

const state = { set: 'shipped', car: cars[0].model, color: 0, skin: 0, view: 'behind', on: 0 };
for (const [k, v] of new URLSearchParams(location.hash.slice(1))) {
  if (k in state) state[k] = typeof state[k] === 'number' ? Number(v) : v;
}
if (!SETS[state.set]) state.set = 'shipped';

function lineup() {
  // Named for what tells it from the rest of its row.
  const at = (car, paint, skin, name = car.name) => ({ model: car.model, name, paint, skin });
  const one = cars.find((c) => c.model === state.car) || cars[0];
  if (state.set === 'own') {
    return roster.filter((c) => OWN[c.model]).flatMap((c) => [at(c, state.color, 0),
      ...OWN[c.model].map((name, i) => at(c, state.color, CAR_SKINS.length + i, name))]);
  }
  if (state.set === 'one') return [at(one, state.color, state.skin)];
  if (state.set === 'skins') return CAR_SKINS.map((name, i) => at(one, state.color, i, name));
  if (state.set === 'colors') return CAR_COLORS.map((_, i) => at(one, i, state.skin));
  return ROWS[state.set].map((c) => at(c, state.color, state.skin));   // one paint, as the phone's picker shows them
}

function seg(box, entries, key) {
  box.replaceChildren(...entries.map(([value, label, color]) => {
    const b = document.createElement('button');
    b.className = 'ctrl';
    b.textContent = label;
    if (color) { b.style.color = color; b.setAttribute('aria-label', 'Colour ' + (value + 1)); }
    b.dataset[key] = value;
    b.addEventListener('click', () => set({ [key]: value }));
    return b;
  }));
}
seg(el('sets'), Object.entries(SETS), 'set');
seg(el('colors'), CAR_COLORS.map((c, i) => [i, '●', c]), 'color');
seg(el('skins'), CAR_SKINS.map((name, i) => [i, name]), 'skin');
for (const b of el('views').children) b.addEventListener('click', () => set({ view: b.dataset.view }));
el('car').append(...cars.map((c) => new Option(c.real ? c.name + ', real proportions' : c.name, c.model)));
// Picking a car is asking to see that car, unless a set of it is up.
el('car').addEventListener('change', (e) => set({ car: e.target.value,
  ...(ROWS[state.set] || state.set === 'own' ? { set: 'one' } : {}) }));

const label = (c) => state.set === 'colors' ? '●' : c.name;

let garage = null, drawn = '';
async function set(change = {}) {
  Object.assign(state, change);
  const show = lineup();
  if (!show[state.on]) state.on = 0;
  seg(el('ons'), show.map((c, i) => [i, label(c), state.set === 'colors' && CAR_COLORS[c.paint]]), 'on');
  el('follow').hidden = !chased();
  history.replaceState(null, '', '#' + new URLSearchParams(state));
  for (const b of document.querySelectorAll('header button.ctrl')) {
    const [key] = Object.keys(b.dataset);
    b.setAttribute('aria-pressed', String(String(state[key]) === b.dataset[key]));
  }
  el('car').value = state.car;
  const one = cars.find((c) => c.model === state.car);
  el('note').textContent = ROWS[state.set] || state.set === 'own' ? show.map((c) => c.name).join(' · ')
    : `${one.name}: ${one.note}`;
  if (!garage) return;
  const want = JSON.stringify([show, state.view]);
  if (want === drawn) { garage.follow(state.on); return; }
  drawn = want;
  await garage.show(show, state.view, state.on);
}

// Left and right step to the next car, from the page or from the picture.
const chased = () => state.view === 'driver' || state.view === 'race';
function onKey(e) {
  const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
  if (!step || !chased() || e.target.tagName === 'SELECT' || e.metaKey || e.ctrlKey || e.altKey) return;
  const n = lineup().length;
  set({ on: (state.on + step + n) % n });
  e.preventDefault();
}
addEventListener('keydown', onKey);
set();
const frame = el('stage');
const wait = setInterval(() => {
  garage = frame.contentWindow && frame.contentWindow.__garage;
  if (!garage) return;
  clearInterval(wait);
  frame.contentWindow.addEventListener('keydown', onKey);
  set();
}, 100);
