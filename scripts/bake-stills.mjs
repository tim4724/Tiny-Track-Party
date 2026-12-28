// Retake the artwork gallery's stills from their recipes (artwork-stills.json,
// artwork-scenes.mjs). The Top Shelf's own frames are bake:shelf --capture's.
//   npm run bake:stills -- --only sea-arch,four-way
//   ... --out <dir>     # half-size proofs there, no tracked file touched
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { CANDIDATES } from './artwork-scenes.mjs';
import { captureArtwork } from './lib/artwork-capture.mjs';
import { encode, launchBrowser, ROOT, serveApp } from './lib/capture.mjs';
import { CAROUSEL_SIZE, SHELF_FRAMES } from '../public/shared/artworkManifest.js';

const { values: args } = parseArgs({ options: { only: { type: 'string' }, out: { type: 'string' } } });
const gallery = path.join(ROOT, 'public/assets/artwork');
const listed = new Set(JSON.parse(fs.readFileSync(path.join(gallery, 'gallery.json'), 'utf8')).screenshots.map((s) => s.id));
for (const { source } of SHELF_FRAMES) listed.delete(source);
const ids = args.only?.split(',') ?? [...listed];
const recipes = [...CANDIDATES, ...JSON.parse(fs.readFileSync(new URL('./artwork-stills.json', import.meta.url), 'utf8'))]
  .filter(({ id }) => listed.has(id) && ids.includes(id));
// A still the studio saved has none until one is written: keep that picture, bake the rest.
const missing = ids.filter((id) => !recipes.some((recipe) => recipe.id === id));
if (missing.length) {
  process.exitCode = 1;
  console.error(`  no recipe: ${missing.join(', ')}`);
}

const { w, h } = CAROUSEL_SIZE;
const scale = args.out ? 0.5 : CAROUSEL_SIZE.scale;
const out = args.out ? path.resolve(args.out) : gallery;
fs.mkdirSync(out, { recursive: true });
const server = await serveApp();
const browser = await launchBrowser({ fixedFrames: true });
try {
  const page = await browser.page({ viewport: { width: w, height: h }, deviceScaleFactor: scale });
  for (const recipe of recipes) {
    try {
      const { png, frame } = await captureArtwork(page, server.port, recipe, scale);
      fs.writeFileSync(path.join(out, `${recipe.id}.jpg`),
        await encode(page, png, { width: w * scale, height: h * scale, quality: 0.94 }));
      console.log(`  ${recipe.id} · frame ${frame}`);
    } catch (error) {
      process.exitCode = 1;
      console.error(`  ${recipe.id}: ${error.message}`);
    }
  }
} finally {
  await browser.close();
  server.close();
}
