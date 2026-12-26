// The car gallery: the shipped cars and the concepts (scripts/gen-concept-cars.py)
// in any colour and skin, parked under a free camera, or seen from any one's
// driver camera, parked or raced by the bots. The scene is display/garage.js; this page only says
// which cars it holds. The choice lives in the hash, so a link names a view.
const el = (id) => document.getElementById(id);
const { CAR_COLORS, CAR_MODELS, CAR_NAMES, CAR_SKINS } = window;
const { models: concepts } = await (await fetch('/assets/concepts/index.json')).json();
const cars = [
  ...CAR_MODELS.map((model, i) => ({ model, name: CAR_NAMES[i], note: 'The roster on this branch.' })),
  ...concepts.map((c) => {
    // A roster car again: tk-<car>-first as main has it, tk-<car>-next
    // main's four and four more to match, tk-<car>-real
    // on a real car's proportions.
    const [, car, of] = /^tk-(\w+)-(first|next|real)$/.exec(c.name) ?? [];
    const name = CAR_NAMES[CAR_MODELS.indexOf('vehicle-' + car)];
    return { model: c.name, of, name: name ?? c.name.replace(/^tk-/, ''),
      note: c.note.replace(/^Toy kit construction, front wheels in the open\. /, '') };
  })
];
const N = CAR_MODELS.length;
const SETS = {
  next: 'New eight', first: 'On main', shipped: 'This branch', real: 'Real proportions', new: 'Other ideas', trucks: 'Trucks',
  one: 'One car', versions: 'Its versions', skins: 'All skins', colors: 'All colours'
};
const VERSION = { first: 'On main', next: 'New eight', shipped: 'This branch', real: 'Real proportions' };
for (const c of cars.slice(0, N)) c.of = 'shipped';
const TRUCKS = /-(engine|dumper)$/;
// No row is longer than the grid (FIELD_SIZE).
const ROWS = { shipped: cars.filter((c) => c.of === 'shipped'), first: cars.filter((c) => c.of === 'first'),
  next: cars.filter((c) => c.of === 'next'), real: cars.filter((c) => c.of === 'real'), new: cars.filter((c) => !c.of && !TRUCKS.test(c.model)), trucks: cars.filter((c) => TRUCKS.test(c.model)) };

const state = { set: 'shipped', car: cars[0].model, color: 0, skin: 0, view: 'behind', on: 0 };
for (const [k, v] of new URLSearchParams(location.hash.slice(1))) {
  if (k in state) state[k] = typeof state[k] === 'number' ? Number(v) : v;
}
if (!SETS[state.set]) state.set = 'new';

function lineup() {
  // Named for what tells it from the rest of its row.
  const at = (car, paint, skin, name = car.name) => ({ model: car.model, name, paint, skin });
  const one = cars.find((c) => c.model === state.car) || cars[0];
  if (state.set === 'one') return [at(one, state.color, state.skin)];
  if (state.set === 'skins') return CAR_SKINS.map((name, i) => at(one, state.color, i, name));
  if (state.set === 'versions') {
    return Object.keys(VERSION).flatMap((of) => ROWS[of].filter((c) => c.name === one.name)
      .map((c) => at(c, state.color, state.skin, VERSION[of])));
  }
  if (state.set === 'colors') return CAR_COLORS.map((_, i) => at(one, i, state.skin));
  return ROWS[state.set].map((c, i) => at(c, (state.color + i) % CAR_COLORS.length, state.skin));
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
el('car').append(...cars.map((c) => new Option(c.of && c.of !== 'shipped' ? `${c.name}: ${VERSION[c.of]}` : c.name, c.model)));
// Picking a car is asking to see that car, unless a set of it is up.
el('car').addEventListener('change', (e) => set({ car: e.target.value,
  ...(ROWS[state.set] ? { set: 'one' } : {}) }));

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
  el('note').textContent = ROWS[state.set] ? show.map((c) => c.name).join(' · ')
    : state.set === 'versions' ? `${one.name}: ${show.map((c) => c.name).join(' · ')}` : `${one.name}: ${one.note}`;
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
