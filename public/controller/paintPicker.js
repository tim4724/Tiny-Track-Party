// The paint half of the car page: a swatch a colour beside the player's name, and
// on the picked car's panel one a skin of it, its sign on the player's colour.
// Built once per palette or car and dressed per push, as the tiles are
// (shared/carPicker.js): a snapshot must not destroy the swatch under a finger.
import { loadSkin } from '../shared/carArt.js';
import { spinAllowed } from '../shared/carThumbs.js';
import { skinIcon } from './skinIcons.js';
import { t } from '../shared/i18n.js';

const mark = (b, mine) => { if (mine) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current'); };

export function buildPaintPicker(colorBox, skinBox, { model, colors, skins, colorIndex, skinIndex, locked, taken, onColor, onSkin }) {
  const sig = JSON.stringify(colors);
  if (colorBox.dataset.sig !== sig) {
    colorBox.dataset.sig = sig;
    colorBox.replaceChildren(...colors.map((color, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'swatch';
      b.style.setProperty('--c', color);
      b.innerHTML = '<svg class="swatch__taken" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M5 5l14 14M19 5 5 19"/></svg>';
      b.addEventListener('click', () => colorBox._pick(i));
      return b;
    }));
  }
  if (skinBox.dataset.model !== model || skinBox.childElementCount !== skins.length) {
    skinBox.replaceChildren(...skins.map((name, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'swatch swatch--skin';
      b.setAttribute('aria-label', t('skin_name', { name }));
      b.innerHTML = skinIcon(model, i);
      b.addEventListener('click', () => skinBox._pick(i));
      return b;
    }));
  }
  colorBox._pick = onColor;
  skinBox._pick = onSkin;
  colorBox.querySelectorAll('.swatch').forEach((b, i) => {
    const mine = i === colorIndex;
    b.disabled = !mine && taken.has(i);   // one player a colour
    b.setAttribute('aria-label', t(b.disabled ? 'color_n_taken' : 'color_n', { n: i + 1 }));
    mark(b, mine);
  });
  skinBox.querySelectorAll('.swatch').forEach((b, i) => {
    b.disabled = locked;
    mark(b, i === skinIndex);
  });
  // Once the picked car is turning, fetch its other skins' sheets ahead of the tap. Not
  // sooner: a player running through the roster would fetch every car's.
  skinBox.dataset.model = model;
  if (!locked && spinAllowed()) loadSkin(model, skinIndex, '.strip').then(() => {
    if (skinBox.dataset.model === model) return Promise.all(skins.map((_, i) => loadSkin(model, i, '.strip')));
  }).catch(() => {});   // the pick itself tries again
}
