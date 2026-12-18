// Shared by the room and the gallery. Seat order, connectivity, host and
// model selection all come from the UI model.
import { carImage } from '../shared/carArt.js';
import { trophyImage } from '../shared/pitPass.js';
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
  grid.forEach((p, i) => {
    const sig = JSON.stringify(p);
    const cur = listEl.children[i];
    if (cur && cur.dataset.sig === sig) return;
    const seat = buildSeat(p);
    seat.dataset.sig = sig;
    if (cur) cur.replaceWith(seat); else listEl.appendChild(seat);
  });
  while (listEl.children.length > grid.length) listEl.lastChild.remove();
}

function buildSeat(p) {
  const seat = document.createElement('div');
  seat.className = 'seat';
  const identity = label('seat__name', p.open ? 'Open' : p.name);
  if (p.open) {
    seat.classList.add('seat--open');
    seat.append(label('seat__open', ''), identity);
  } else {
    identity.classList.add('driver-chip');
    seat.classList.toggle('seat--ready', !!p.ready);
    seat.style.setProperty('--c', window.CAR_COLORS[p.colorIndex]);
    const status = p.host ? label('seat__host', 'Host') :
      p.ready ? label('seat__ready', 'Ready') : label('seat__picking', 'Choosing car');
    seat.append(carImage(p.modelIndex, p), identity, status);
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
    const trophy = trophyImage(cup.id);
    trophy.classList.add('cup-model');
    trophy.classList.toggle('unearned', !cup.stars);
    row.append(trophy);
    const name = label('cup-shelf__name', cup.name.replace(/ Cup$/, ''));
    name.append(label('cup-shelf__track', ''));
    row.append(name);
    if (cup.paid) {
      // A cup the platform sells (AirConsole: Hero) has no star progress.
      row.classList.add('cup-shelf__row--locked');
      const paid = label('starcount', 'Hero');
      paid.prepend(lockGlyph());
      row.append(paid);
    } else if (cup.locked) {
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
  const name = endless ? 'Endless Run' : slot.nameKey === 'tour' ? 'World Tour' :
    slot.nameKey === 'random' ? 'Random' : slot.name;
  chip.append(label('cup-sticker', name));

  const maps = label('cup-maps', '');
  if (endless) {
    maps.setAttribute('aria-hidden', 'true');
  } else if (surprise) {
    // Announce the count once instead of reading each question mark.
    maps.setAttribute('role', 'img');
    maps.setAttribute('aria-label', slot.raceCount === 1 ? '1 race' : `${slot.raceCount} races`);
  }
  for (const map of slot.maps) {
    if (!surprise && map.trackId) {
      const course = trackSchematic(map.trackId);
      if (course) maps.append(schematicSvg(course));
    } else {
      const symbol = map.locked ? 'lock' : endless ? 'infinity' : 'question';
      maps.append(label('cup-maps__tile cup-maps__tile--' + symbol, ''));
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
