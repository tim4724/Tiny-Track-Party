// Transparent stills baked from the game's own models. The cars, which wear
// their players' paint, are carArt.js.
import { assetUrl } from './assetUrl.js';

const art = (file) => assetUrl('/assets/pit-pass/' + file);
const cupIds = new Set(['beach', 'snow', 'backyard', 'canyon', 'rooftop']);

function illustration(file, className) {
  const img = document.createElement('img');
  img.src = art(file + '.webp');
  img.alt = '';
  img.draggable = false;
  img.className = className;
  return img;
}

export function cupImage(id) {
  return cupIds.has(id) ? illustration(id, 'cup-model') : null;
}

// World Tour and Random span several cups.
export const hasCupTrophy = (id) => cupIds.has(id);

export function trophyUrl(id) {
  return art((hasCupTrophy(id) ? 'trophies/' + id : 'trophy') + '.svg');
}

export function trophyImage(id) {
  const image = new Image();
  image.src = trophyUrl(id);
  image.alt = '';
  image.draggable = false;
  image.className = 'trophy';
  return image;
}

// Only request the upcoming track, and only from this game's artwork directory.
export function trackImage(id) {
  if (typeof id !== 'string' || !/^[a-z0-9-]+$/.test(id)) return null;
  const image = illustration('tracks/' + id, 'track-model');
  image.addEventListener('error', () => image.classList.add('hidden'), { once: true });
  return image;
}
