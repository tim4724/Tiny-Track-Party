// Generates tests/fixtures/map-dots-corpus.jsonl: the oracle for the C++ twin of
// the three-player minimap's dots (native/libttp-runtime/ttp/map_dots.h).
//
// Recorded off the SHIPPING web pass: racePanels.js's exported paintSpare, over
// the few DOM calls it makes, on the same maps the C++ reads. A web change to the
// pass turns tests/codegen-freshness.test.js red, and the refreshed corpus then
// turns the `map_dots` ctest red, which is what makes map_dots.cc follow.
//
//   line 1  header {kind:'map-dots'}
//   {op:'track', id}                           a fresh panel on that track
//   {op:'step', cars:[{x,z,place}|{place}], dots:[{at,cut}|null]}
//           one HUD tick; a car without x/z is gone. `at` is the share of the
//           route its dot is at, in percent, as the page writes it.
//
// Compared to 1e-6 map units, not to the bit: the web measures its route with
// Math.hypot, whose rounding is the engine's.
//
// Deterministic: re-runs are byte-identical.
// Usage: node scripts/gen-map-dots-corpus.mjs [--stdout]

import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { canonicalStringify, mulberry32 } from './oracle-lib.mjs';
import { init, trackSchematic as schematic } from './native-track.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'tests/fixtures/map-dots-corpus.jsonl');

await init();

// What the panel draws is not recorded, so the modules that only draw answer a
// bare element. The map and the projection come from the real sources.
const { projectPosition } = await import(pathToFileURL(path.join(ROOT, 'public/display/NativeSchematic.js')).href);
globalThis.__mapDots = { element, projectPosition, trackSchematic: schematic };
const STUBS = {
  'pitPass.js': 'export const carImage = () => globalThis.__mapDots.element();',
  'trackPicker.js': 'export const schematicSvg = () => globalThis.__mapDots.element();',
  'NativeSchematic.js': 'export const { projectPosition, trackSchematic } = globalThis.__mapDots;',
};
registerHooks({
  resolve(specifier, context, next) {
    const stub = context.parentURL?.endsWith('/racePanels.js') && STUBS[path.basename(specifier)];
    if (stub) return { url: 'data:text/javascript,' + encodeURIComponent(stub), shortCircuit: true };
    return next(specifier, context);
  }
});

function element() {
  const props = new Map();
  return {
    style: {
      setProperty: (k, v) => props.set(k, v),
      getPropertyValue: (k) => props.get(k) ?? ''
    },
    children: [],
    append(...nodes) { this.children.push(...nodes); },
    appendChild(node) { this.children.push(node); return node; },
    replaceChildren() { this.children = []; },
    setAttribute(k, v) { this[k] = v; }
  };
}
const dots = [];
globalThis.window = { innerHeight: 1080 };
globalThis.document = {
  createElement: element,
  createElementNS() { const dot = element(); dots.push(dot); return dot; }
};

const { paintSpare } = await import(pathToFileURL(path.join(ROOT, 'public/display/racePanels.js')).href);

const lines = [canonicalStringify({ kind: 'map-dots' })];
const IDS = [0, 1, 2];
const CELLS = [{ x: 0, y: 0, w: 8, h: 8 }, { x: 8, y: 0, w: 8, h: 8 }, { x: 0, y: 8, w: 8, h: 8 }];

// One panel's life on one track. `at(tick, i)` answers car i's lap share, how far
// off the line it is in map units, and its place; null = the car is gone.
function drive(id, ticks, at) {
  const map = schematic(id);
  const points = map.d.slice(1, -2).split(' L').map((p) => p.split(' ').map(Number));
  let now = [];
  const display = { carWorldPosition: (car) => now[car].x === undefined ? null : now[car] };
  const cars = new Map(IDS.map((car) => [car, { label: element(), name: 'P', carIndex: 0 }]));
  dots.length = 0;
  const tick = paintSpare(element(), IDS, cars, CELLS, { id, name: id }, display);
  lines.push(canonicalStringify({ op: 'track', id }));
  for (let t = 0; t < ticks; t++) {
    now = IDS.map((i) => {
      const car = at(t, i);
      if (!car) return { place: i + 1 };
      const lap = ((car.lap % 1) + 1) % 1 * points.length;
      const a = points[Math.floor(lap)], b = points[(Math.floor(lap) + 1) % points.length];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const x = a[0] + (b[0] - a[0]) * (lap % 1) - (b[1] - a[1]) / len * car.off;
      const y = a[1] + (b[1] - a[1]) * (lap % 1) + (b[0] - a[0]) / len * car.off;
      const p = map.proj;
      const round = (v) => Number(v.toFixed(3));
      return { x: round((x - p.offX) / p.scale + p.minX), z: round((y - p.offZ) / p.scale + p.minZ), place: car.place };
    });
    for (const i of IDS) cars.get(i).position = now[i].place;
    tick();
    lines.push(canonicalStringify({
      op: 'step',
      cars: now,
      dots: dots.map((dot) => dot.style.display === 'none' ? null
        : { at: parseFloat(dot.style.offsetDistance), cut: dot.style.transitionDuration === '0s' })
    }));
  }
}

// Laps at three paces, off the line by as much as a car gets. `ribbon` crosses
// itself, `pretzel` more than once.
const wander = (seed) => {
  const rand = mulberry32(seed);
  const drift = IDS.map(() => rand() * 6);
  return (t, i) => Math.sin(t * 0.31 + drift[i]) * 2.4;
};
for (const [id, seed] of [['tidepool', 1], ['ribbon', 2], ['pretzel', 3]]) {
  const off = wander(seed);
  drive(id, 120, (t, i) => ({ lap: 0.99 + t * (0.011 + i * 0.0012) - i * 0.01, off: off(t, i), place: 3 - i }));
}

// A pack nose to tail, abreast (a tie only the place settles) and swapping the
// lead, one of them unplaced.
drive('ribbon', 40, (t, i) => ({ lap: 0.2 + t * 0.004 + (i - 1) * 0.002 * Math.cos(t * 0.4), off: i - 1, place: i + 1 }));
drive('tidepool', 12, (t, i) => ({ lap: 0.5 + t * 0.01, off: 0, place: [2, 1, 2][i] }));

// A respawn across the map, and a car that leaves for a while.
drive('pretzel', 30, (t, i) => {
  if (i === 1 && t >= 8 && t < 14) return null;
  return { lap: t * 0.01 + i * 0.05 + (i === 2 && t >= 20 ? 0.4 : 0), off: 0.5, place: i + 1 };
});

const text = lines.join('\n') + '\n';
if (process.argv.includes('--stdout')) process.stdout.write(text);
else {
  fs.writeFileSync(OUT, text);
  console.log(`${path.relative(ROOT, OUT)}: ${lines.length} lines`);
}
