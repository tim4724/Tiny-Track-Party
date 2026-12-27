// The HUD item chips' artwork: one SVG file per item id under /assets/items/,
// fetched once and handed back as inline-able text. Files rather than JS
// strings because every shell draws the same four chips. Android draws the
// SVGs directly and tvOS compiles variants into its asset catalog during
// staging (shells/tvos/scripts/gen-item-icons.mjs). Two CSS custom properties are
// the recolour seams, with baked fallbacks a plain <img> renders as-is:
// --icon-accent (the boost chevrons — the biome's boost accent) and
// --icon-car (the monster cab: the player's CAR_COLORS paint, as in the race).
import { ITEM_IDS } from '../display/engine/contract.js';
import { assetUrl } from './assetUrl.js';

let icons = null;

// Fetch (or join the in-flight fetch of) all the icons: { id: '<svg…>' }.
export function loadItemIcons() {
  if (!icons) {
    icons = Promise.all(ITEM_IDS.map(async (id) => {
      const res = await fetch(assetUrl(`/assets/items/${id}.svg`));
      if (!res.ok) throw new Error(`item icon ${id}: HTTP ${res.status}`);
      return [id, await res.text()];
    })).then(Object.fromEntries)
       .catch((e) => { icons = null; throw e; }); // a failed load may retry
  }
  return icons;
}
