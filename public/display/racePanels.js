// Shared race controls and the three-player standings and minimap.
import { carImage } from '../shared/pitPass.js';
import { pathPoints } from '../shared/schematicCodec.js';
import { schematicSvg } from '../shared/trackPicker.js';
import { projectPosition, trackSchematic } from './NativeSchematic.js';

const DOT_RADIUS = 9;

// The full-resolution schematic has a sample roughly every SVG unit. Measure
// the closed route once, including the last segment across the start line.
function measureRoute(d) {
  const points = pathPoints(d);
  let length = 0;
  const samples = points.map(([x, y], i) => {
    const sample = { x, y, distance: length };
    const [nx, ny] = points[(i + 1) % points.length];
    length += Math.hypot(nx - x, ny - y);
    return sample;
  });
  return { samples, length };
}

// Signed shortest step around the lap. Keep the distance continuous through
// the finish so CSS follows the last bend instead of rewinding an entire lap.
function lapStep(delta, length) {
  return delta - length * Math.round(delta / length);
}

function onRoute({ samples, length }, point, previous) {
  let best = Infinity, distance = 0;
  for (const sample of samples) {
    const dx = sample.x - point.x, dy = sample.y - point.y;
    const step = previous == null ? 0 : lapStep(sample.distance - previous, length);
    // At a bridge, favour the current branch over a slightly closer lane
    // many bends away. A genuine respawn can still pick a new branch.
    const score = dx * dx + dy * dy + Math.min(64, step * step * .004);
    if (score < best) {
      best = score;
      distance = previous == null ? sample.distance : previous + step;
    }
  }
  return distance;
}

function moveDots(entries, map, route, display) {
  for (const entry of entries) {
    const pos = display.carWorldPosition(entry.id);
    entry.previous = entry.distance;
    entry.distance = pos ? onRoute(route, projectPosition(map.proj, pos), entry.previous) : null;
    entry.shown = entry.distance;
  }
  // Separate a pack along the road, never across it. Keep the true sample
  // separate so the next tick's crossing decision ignores this visual nudge.
  const gap = DOT_RADIUS * 1.65;
  for (let pass = 0; pass < 4; pass++) {
    for (let i = 0; i < entries.length; i++) {
      const a = entries[i];
      if (a.shown == null) continue;
      for (let j = 0; j < i; j++) {
        const b = entries[j];
        if (b.shown == null) continue;
        // Compare the original samples so moving one pair can't change the
        // order of a third driver. Break side-by-side ties by race position.
        const step = lapStep(a.distance - b.distance, route.length);
        if (Math.abs(step) >= 2 * gap) continue;
        const direction = Math.sign(step) || Math.sign(b.car.position - a.car.position) || 1;
        const spacing = direction * lapStep(a.shown - b.shown, route.length);
        if (spacing >= gap) continue;
        const push = (gap - spacing) * direction * .5;
        a.shown += push;
        b.shown -= push;
      }
    }
  }
  for (const { dot, shown, distance, previous } of entries) {
    dot.style.display = shown == null ? 'none' : '';
    if (shown == null) continue;
    dot.style.transitionDuration = previous == null || Math.abs(distance - previous) > route.length / 8 ? '0s' : '';
    dot.style.offsetDistance = (100 * shown / route.length) + '%';
  }
}

// A pair can stack or sit side by side. Use the actual margins on layout
// changes, including fullscreen. The renderer centers the grid, so the first
// cell's left margin also measures the room on the right, less TV overscan.
export function placeRaceControls(cells) {
  const keys = document.getElementById('corner-btns');
  if (!keys) return;
  if (cells.length !== 2) {
    delete keys.dataset.pair;
    return;
  }
  const { x, y, safe } = cells[0];
  const side = x - (safe.x - x);
  const above = y - (safe.y - y);
  // Reserve the entire pill, including Pause even while it is hidden.
  if (side >= Math.max(130, innerWidth * .14)) keys.dataset.pair = 'right';
  else if (side >= Math.max(50, innerWidth * .055)) keys.dataset.pair = 'column';
  else if (above >= Math.max(40, innerWidth * .036)) keys.dataset.pair = 'top';
  else {
    keys.dataset.pair = 'inset';
    keys.style.setProperty('--pair-safe-top', safe.y + 'px');
  }
}

export function paintSpare(panel, ids, cars, cells, track, display) {
  panel.replaceChildren();
  panel.hidden = true;
  if (ids.length !== 3 || !track) return null;
  // A three-player grid normally leaves the lower right cell unused. In
  // other camera configurations never put a panel over a live view.
  const right = cells[1], bottom = cells[2];
  if (!right || !bottom || bottom.x + bottom.w > right.x + 1 || right.y + right.h > bottom.y + 1) return null;
  Object.assign(panel.style, {
    left: right.x + 'px', top: bottom.y + 'px',
    width: right.w + 'px', height: bottom.h + 'px'
  });
  const course = document.createElement('div');
  const name = document.createElement('strong');
  name.textContent = track.name;
  course.append(name, track.cupName || '');
  const map = trackSchematic(track.id);
  const svg = map && schematicSvg(map);
  const route = map?.proj && map.d ? measureRoute(map.d) : null;
  if (svg) course.appendChild(svg);
  const places = document.createElement('div');
  places.className = 'standings';
  places.append('Players');
  const entries = ids.map((id, index) => {
    const car = cars.get(id);
    const color = car.label.style.getPropertyValue('--c');
    const row = document.createElement('div');
    row.style.setProperty('--c', color);
    const driver = document.createElement('b');
    driver.textContent = car.name;
    const rank = document.createElement('span');
    row.append(rank, driver, carImage(car.carIndex));
    places.appendChild(row);
    let dot = null;
    if (route) {
      dot = document.createElementNS(svg.namespaceURI, 'circle');
      dot.setAttribute('class', 'track-map__driver');
      dot.setAttribute('fill', color);
      dot.setAttribute('r', String(DOT_RADIUS));
      dot.style.offsetPath = `path("${map.d}")`;
      svg.appendChild(dot);
    }
    return { id, car, row, rank, dot, index };
  });
  panel.append(course, places);
  panel.hidden = false;
  const ranked = entries.slice();

  // Keep the nodes in their original slots. The offset is measured in row
  // heights, so resizing needs no animation measurements or extra layout.
  return () => {
    if (route) moveDots(entries, map, route, display);
    ranked.sort((a, b) => (a.car.position ?? Infinity) - (b.car.position ?? Infinity));
    ranked.forEach(({ car, row, rank, index }, place) => {
      const text = car._placeText || '–';
      if (rank.textContent !== text) rank.textContent = text;
      const shift = String(place - index);
      if (row.style.getPropertyValue('--shift') !== shift) {
        row.style.setProperty('--shift', shift);
        row.style.zIndex = String(entries.length - place);
      }
    });
  };
}
