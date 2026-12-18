// Additional instruments live in the space the renderer left outside the
// cameras. Compute these boxes only when Stage invalidates the HUD layout.
import { carImage } from '../shared/pitPass.js';
import { schematicSvg } from '../shared/trackPicker.js';
import { trackSchematic } from './NativeSchematic.js';

export function placeInstruments(car, rect, paired, width) {
  const { label, placeEl } = car;
  const left = rect.x;
  const right = width - rect.x - rect.w;
  const wide = paired && Math.min(left, right) >= width * .135;
  label.classList.toggle('is-finished', car.finished);
  for (const [node, size] of [[label, left], [placeEl, right]]) {
    node.classList.toggle('wing', wide);
    node.style.setProperty('--cell-h', rect.h + 'px');
    node.style.setProperty('--cell-w', rect.w + 'px');
    if (wide) {
      // The anchor is the safe corner of the picture. Shift to the edge of
      // the corresponding pillarbox using the actual pixel-rounded width.
      node.style.setProperty('--wing', size + 'px');
      node.style.setProperty('--dx', (node === label ? -rect.safe.x : width - rect.safe.x - rect.safe.w + 12) + 'px');
      node.style.setProperty('--dy', (rect.y - rect.safe.y - (node === label ? 0 : 11)) + 'px');
    }
  }
  if (wide && placeEl.dataset.model !== String(car.carIndex)) {
    placeEl.querySelector('img')?.remove();
    placeEl.appendChild(carImage(car.carIndex));
    placeEl.dataset.model = String(car.carIndex);
  }
  return wide;
}

export function paintSpare(panel, cars, cells, track) {
  for (const car of cars) car.standing = null;
  panel.replaceChildren();
  panel.hidden = true;
  if (cars.length !== 3 || !track) return;
  // A three-player grid normally leaves the lower right cell unused. In
  // other camera configurations never put a panel over a live view.
  const right = cells[1], bottom = cells[2];
  if (!right || !bottom || bottom.x + bottom.w > right.x + 1 || right.y + right.h > bottom.y + 1) return;
  Object.assign(panel.style, {
    left: right.x + 'px', top: bottom.y + 'px',
    width: right.w + 'px', height: bottom.h + 'px'
  });
  const course = document.createElement('div');
  const name = document.createElement('strong');
  name.textContent = track.name;
  course.append(name, track.cupName || '');
  const map = trackSchematic(track.id);
  if (map) course.appendChild(schematicSvg(map));
  const places = document.createElement('div');
  places.className = 'standings';
  places.append('Players');
  for (const car of cars) {
    const row = document.createElement('div');
    const driver = document.createElement('b');
    driver.textContent = car.name;
    const rank = document.createElement('span');
    row.append(rank, driver, carImage(car.carIndex));
    places.appendChild(row);
    car.standing = rank;
    updateStanding(car);
  }
  panel.append(course, places);
  panel.hidden = false;
}

export function updateStanding(car) {
  if (!car.standing) return;
  car.standing.textContent = car._placeText || '–';
  car.standing.parentNode.style.order = String(parseInt(car._placeText, 10) || 99);
}
