// The paint half of the car page: a swatch a colour and a stepper through the
// skins, along the bottom of the page. The cars on the tiles above wear both,
// so this row needs no picture of its own. Built once per palette and dressed
// per push, as the tiles are (shared/carPicker.js): a snapshot must not destroy
// the swatch under a finger.
export function buildPaintPicker(box, { colors, skins, colorIndex, skinIndex, taken, onColor, onSkin }) {
  const sig = JSON.stringify([colors, skins]);
  if (box.dataset.sig !== sig) {
    box.dataset.sig = sig;
    const swatches = colors.map((color, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'swatch';
      b.style.setProperty('--c', color);
      b.setAttribute('aria-label', 'Colour ' + (i + 1));
      b.addEventListener('click', () => box._pick.color(i));
      return b;
    });
    const row = document.createElement('div');
    row.className = 'swatches';
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', 'Choose a colour');
    row.append(...swatches);
    const stepper = document.createElement('div');
    stepper.className = 'skinstep';
    stepper.setAttribute('role', 'group');
    stepper.setAttribute('aria-label', 'Choose a skin');
    const name = document.createElement('span');
    name.className = 'skinstep__name';
    name.setAttribute('aria-live', 'polite');
    const step = (by, label) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'skinstep__key' + (by > 0 ? ' skinstep__key--next' : '');
      b.setAttribute('aria-label', label);
      b.addEventListener('click', () => box._pick.skin(by));
      return b;
    };
    stepper.append(step(-1, 'Previous skin'), name, step(1, 'Next skin'));
    box.replaceChildren(row, stepper);
  }
  box._pick = {
    color: onColor,
    skin: (by) => onSkin((skinIndex + by + skins.length) % skins.length)
  };
  box.querySelectorAll('.swatch').forEach((b, i) => {
    const mine = i === colorIndex;
    b.disabled = !mine && taken.has(i);   // one player a colour
    if (mine) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current');
  });
  box.querySelector('.skinstep__name').textContent = skins[skinIndex] ?? skins[0];
}
