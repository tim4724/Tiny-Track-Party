// Generate the tvOS Top Shelf and web landing assets from saved gallery JPEGs.
// npm run bake:shelf -- --only cup-canyon,split
import path from 'node:path';
import { captureBrandScenes } from './lib/brand-scenes.mjs';
import fs from 'node:fs';
import { ROOT, args as parseArgs, launchBrowser, encode } from './lib/capture.mjs';
import {
  ARTWORK, CAROUSEL_DIR, CAROUSEL_MANIFEST, CAROUSEL_SIZE, SHELF_FRAMES, STATIC_SHELF
} from '../public/shared/artworkManifest.js';

const assetsDir = path.join(ROOT, 'public/assets');
const galleryDir = path.join(assetsDir, 'artwork');
const { w: cardW, h: cardH, scale } = CAROUSEL_SIZE;
const sourceW = cardW * scale;
const sourceH = cardH * scale;

function shelfCrop(width, height) {
  const cropH = Math.round(sourceW * height / width);
  const mid = STATIC_SHELF.cropCenterY * sourceH;
  const top = Math.max(0, Math.min(sourceH - cropH, Math.round(mid - cropH / 2)));
  return { sx: 0, sy: top, sw: sourceW, sh: cropH };
}

async function main() {
  const args = parseArgs();
  const only = typeof args.only === 'string' ? new Set(args.only.split(',')) : null;
  const frames = SHELF_FRAMES.filter(({ id }) => !only || only.has(id));
  if (only && frames.length !== only.size) throw new Error('Unknown Top Shelf slot in --only');
  if (args.capture) await captureBrandScenes(galleryDir, frames.map(frame => frame.source));

  const { selected } = JSON.parse(fs.readFileSync(path.join(galleryDir, 'gallery.json'), 'utf8'));
  const selection = new Set(selected);
  const originals = new Map(frames.map(({ id, source }) => {
    if (!selection.has(source)) {
      throw new Error(`Top Shelf slot "${id}" needs a selected gallery screenshot. Check SHELF_FRAMES for "${source}".`);
    }
    return [id, fs.readFileSync(path.join(galleryDir, `${source}.jpg`))];
  }));

  const carouselFile = path.join(assetsDir, CAROUSEL_MANIFEST);
  const items = only
    ? JSON.parse(fs.readFileSync(carouselFile, 'utf8')).items.map((item) =>
      frames.find(({ id }) => id === item.id) ?? item)
    : frames;
  const outputs = new Map();
  const chrome = await launchBrowser({ realUser: false, headed: !!args.headed });
  try {
    const page = await chrome.page();
    for (const { id } of frames) {
      const jpg = originals.get(id);
      const resize = (options) => encode(page, jpg, { inputType: 'image/jpeg', ...options });
      outputs.set(`${CAROUSEL_DIR}/${id}@2x.jpg`, jpg);
      outputs.set(`${CAROUSEL_DIR}/${id}.jpg`, await resize({ width: cardW, height: cardH, quality: 0.88 }));

      const derivatives = ARTWORK.filter((entry) => entry.from === id ||
        (entry.family === 'shelf-static' && id === STATIC_SHELF.from));
      for (const { family, w, h, file } of derivatives) {
        const options = family === 'shelf-static'
          ? { crop: shelfCrop(w, h), quality: 0.9 }
          : { type: 'image/webp', quality: 0.8 };
        outputs.set(file, await resize({ width: w, height: h, ...options }));
      }
    }
  } finally {
    await chrome.close();
  }

  for (const [file, bytes] of outputs) {
    const output = path.join(assetsDir, file);
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(output, bytes);
    console.log(`  ${file}  ${bytes.length} B`);
  }
  fs.writeFileSync(carouselFile, `${JSON.stringify({ items }, null, 2)}\n`);
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
