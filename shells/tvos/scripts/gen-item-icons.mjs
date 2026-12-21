// Compile the HUD artwork with Xcode's asset catalog. Resolve the same CSS
// colours as the browser, using the checked-in engine for the biome palette.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { ITEM_IDS } from '../../../public/display/engine/contract.js';
import { loadBiomes } from '../../../public/shared/biomes.js';
import { CAR_BODY_COLORS } from '../../../public/shared/itemIcons.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ITEMS = path.resolve(HERE, '../../../public/assets/items');
const info = { author: 'xcode', version: 1 };

export async function stageItemIcons(catalog) {
  const biomes = await loadBiomes();
  const dir = path.join(catalog, 'Items');
  // Retire old variants when a colour or model changes between builds.
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'Contents.json'), JSON.stringify({ info }));

  function image(name, svg) {
    if (svg.includes('var(')) throw new Error(`${name} has an unresolved SVG colour`);
    const set = path.join(dir, `${name}.imageset`);
    const filename = `${name}.svg`;
    fs.mkdirSync(set);
    // The slot is 112 points. Keep the vector for the pickup animation.
    fs.writeFileSync(path.join(set, filename), svg.replace(/<svg\b/, '<svg width="112" height="112"'));
    fs.writeFileSync(path.join(set, 'Contents.json'), JSON.stringify({
      images: [{ filename, idiom: 'universal' }],
      properties: { 'preserves-vector-representation': true },
      info
    }));
  }

  for (const key of ITEM_IDS) {
    const svg = fs.readFileSync(path.join(ITEMS, `${key}.svg`), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
    if (key === 'boost') {
      const token = /var\(--icon-accent,\s*#([\da-f]{6})\)/gi;
      const fallback = token.exec(svg)?.[1];
      if (!fallback) throw new Error('boost.svg needs a fallback for --icon-accent');
      const colors = new Set([parseInt(fallback, 16), ...biomes.names.map(biomes.boostIcon)]);
      for (const rgb of colors) {
        const hex = rgb.toString(16).padStart(6, '0');
        image(`item-boost-${hex}`, svg.replace(token, '#' + hex));
      }
    } else if (key === 'monster') {
      const token = /var\(--icon-car,\s*#[\da-f]{6}\)/gi;
      if (!svg.match(token)) throw new Error('monster.svg needs --icon-car');
      CAR_BODY_COLORS.forEach((color, i) => image(`item-monster-${i}`, svg.replace(token, color)));
    } else {
      image(`item-${key}`, svg);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await stageItemIcons(path.resolve(HERE, '../Generated/Assets.xcassets'));
}
