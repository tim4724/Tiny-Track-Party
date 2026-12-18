// Shared by the room and the gallery. Seat order, connectivity, host and
// model selection all come from the UI model.
import { assetUrl } from '../shared/assetUrl.js';
import { carImage, cupImage, trackImage } from '../shared/pitPass.js';
import { starRow, starCount, lockGlyph, schematicSvg } from '../shared/trackPicker.js';
import { trackSchematic } from './NativeSchematic.js';
import { seatGrid } from './NativeUiModel.js';

function label(className, text) {
  const node = document.createElement('span');
  node.className = className;
  node.textContent = text;
  return node;
}

export function renderSeats(listEl, seats) {
  const grid = seatGrid(seats);
  // If a middle seat opens, the remaining drivers keep their numbers.
  const numbers = grid.map((_, i) => i).filter(i => !grid.some(p => p.colorIndex === i));
  grid.forEach((p, i) => {
    const number = p.open ? numbers.shift() : p.colorIndex;
    const sig = JSON.stringify([p, number]);
    const cur = listEl.children[i];
    if (cur && cur.dataset.sig === sig) return;
    const seat = buildSeat(p, number);
    seat.dataset.sig = sig;
    if (cur) cur.replaceWith(seat); else listEl.appendChild(seat);
  });
  while (listEl.children.length > grid.length) listEl.lastChild.remove();
}

function buildSeat(p, number) {
  const seat = document.createElement('div');
  seat.className = 'seat';
  const identity = label('seat__name', '');
  identity.append(label('seat__number', 'P' + (number + 1)),
    label('seat__label', p.open ? 'Open' : p.name));
  if (p.open) {
    seat.classList.add('seat--open');
    seat.append(label('seat__open', ''), identity);
  } else {
    seat.classList.toggle('seat--ready', !!p.ready);
    seat.style.setProperty('--c', window.CAR_COLORS[p.colorIndex]);
    const status = p.host ? label('seat__host', 'Host') :
      p.ready ? label('seat__ready', 'Ready') : label('seat__picking', 'Choosing car');
    seat.append(carImage(p.modelIndex), identity, status);
  }
  return seat;
}

// A single list stays below the join code throughout the lobby. Rebuild
// the artwork and stars only when the progress record changes.
export function renderCupShelf(shelf, cups, stars) {
  shelf.replaceChildren();
  shelf.classList.toggle('hidden', !cups?.length);
  if (!cups?.length) return;

  const heading = label('cup-shelf__label', 'Cups');
  if (stars) heading.append(' ', label('cup-shelf__total', `★ ${stars.earned}/${stars.total}`));
  shelf.append(heading);
  for (const cup of cups) {
    const row = document.createElement('div');
    row.className = 'cup-shelf__row';
    row.dataset.cup = cup.id;
    const model = cupImage(cup.id);
    if (model) row.append(model);
    const name = label('cup-shelf__name', cup.name.replace(/ Cup$/, ''));
    name.append(label('cup-shelf__track', ''));
    row.append(name);
    if (cup.locked) {
      row.classList.add('cup-shelf__row--locked');
      const count = starCount(cup.unlockDone || 0, cup.unlockNeed || 0);
      count.prepend(lockGlyph());
      row.append(count);
    } else {
      row.append(starRow(cup.stars || 0));
    }
    shelf.append(row);
  }
}

// Keep the host's pick in the picture as the camera moves. Fixed races
// show their actual layouts. Surprise draws stay hidden until the start.
function showPick(chip, slot, surprise) {
  const sig = JSON.stringify(slot);
  if (chip.dataset.sig === sig) return;
  chip.dataset.sig = sig;
  chip.toggleAttribute('data-surprise', surprise);
  chip.replaceChildren();
  if (!slot) return;

  const endless = slot.racesKey === 'endless';
  if (surprise) {
    const tour = slot.nameKey === 'tour';
    const mode = endless ? 'endless' : tour ? 'world-tour' : 'random';
    const icon = document.createElement('img');
    icon.src = assetUrl('/assets/pit-pass/' + mode + '.svg');
    icon.alt = '';
    chip.append(icon, label('cup-sticker', endless ? 'Endless Run' : tour ? 'World Tour' : 'Random'));
    if (!endless) chip.append(label('cup-races', slot.raceCount === 1 ? '1 race' : `${slot.raceCount} races`));
  } else {
    const icon = slot.nameKey === 'track' ? trackImage(slot.maps[0]?.trackId) : cupImage(slot.cupId);
    if (icon) chip.append(icon);
    chip.append(label('cup-sticker', slot.name));
  }
  const maps = label('cup-maps', '');
  for (const map of slot.maps) {
    if (!surprise && map.trackId) {
      const course = trackSchematic(map.trackId);
      if (course) maps.append(schematicSvg(course));
    } else if (map.locked) {
      const locked = label('cup-maps__tile--locked', '');
      locked.append(lockGlyph());
      maps.append(locked);
    } else {
      maps.append(label('cup-maps__tile--q', endless ? '∞' : '?'));
    }
  }
  chip.append(maps);
}

export function renderLobbyPick(shelf, chip, slot, preview) {
  const series = slot?.nameKey === 'random' || slot?.nameKey === 'tour';
  showPick(chip, slot, series);

  const track = slot?.nameKey === 'track' ? slot.name : preview?.name;
  for (const row of shelf.querySelectorAll('.cup-shelf__row')) {
    const current = !series && row.dataset.cup === slot?.cupId;
    if (current) row.setAttribute('aria-current', 'true');
    else row.removeAttribute('aria-current');
    const onCamera = !slot && row.dataset.cup === preview?.cup;
    row.toggleAttribute('data-preview', onCamera);
    const subtitle = row.querySelector('.cup-shelf__track');
    subtitle.textContent = current || onCamera ? track || '' : '';
  }
}
