// The paint half of the car page: a swatch a colour beside the player's name and
// a stepper through the picked car's `skins` round that car, still while `locked`. The cars wear both,
// so neither needs a picture of its own. Built once per palette and dressed per
// push, as the tiles are (shared/carPicker.js): a snapshot must not destroy the
// swatch under a finger.
export function buildPaintPicker(colorBox, skinBox, { colors, skins, colorIndex, skinIndex, locked, taken, onColor, onSkin }) {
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
    const name = document.createElement('span');
    name.className = 'skinstep__name';
    const step = (by, label) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'skinstep__key' + (by > 0 ? ' skinstep__key--next' : '');
      b.setAttribute('aria-label', label);
      b.addEventListener('click', () => skinBox._pick(by));
      return b;
    };
    skinBox.replaceChildren(step(-1, 'Previous skin'), name, step(1, 'Next skin'));
  }
  colorBox._pick = onColor;
  skinBox._pick = (by) => onSkin((skinIndex + by + skins.length) % skins.length);
  colorBox.querySelectorAll('.swatch').forEach((b, i) => {
    const mine = i === colorIndex;
    b.disabled = !mine && taken.has(i);   // one player a colour
    b.setAttribute('aria-label', 'Colour ' + (i + 1) + (b.disabled ? ', taken' : ''));
    if (mine) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current');
  });
  for (const key of skinBox.querySelectorAll('.skinstep__key')) key.disabled = locked;
  skinBox.querySelector('.skinstep__name').textContent = skins[skinIndex] ?? skins[0] ?? '';
}
