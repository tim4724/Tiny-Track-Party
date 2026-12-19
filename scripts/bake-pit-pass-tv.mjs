/* global Image, document */
// The Pit Pass vector art as the TV shells can draw it. Android has no SVG
// decoder for these files and both shells show one picture, so each SVG the TV
// screens use gets a PNG twin: the glyphs as white masks a shell tints, the
// mode illustrations in their own colours. The confetti becomes data, because
// the Apple TV animates its pieces and Android draws the strokes once.
//
// manifest.json records the hash of every source; tests/pit-pass-tv.test.js
// fails when an SVG changed after its twin was baked.
import crypto from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ROOT, launchBrowser } from './lib/capture.mjs';

const SRC = join(ROOT, 'public/assets/pit-pass');
const OUT = join(SRC, 'tv');
const GLYPHS = ['check', 'clock', 'crown', 'cube', 'next'];
const GLYPH_PX = 192;
const ILLUSTRATIONS = ['world-tour', 'random', 'endless'];
const ILLUSTRATION_SCALE = 4;

const manifest = {};

async function source(output, name) {
  const svg = await readFile(join(SRC, name), 'utf8');
  manifest[output] = { source: name, sha256: crypto.createHash('sha256').update(svg).digest('hex') };
  return svg;
}

// Every stroke is one straight segment, written "M x y" then a relative l or h.
function confettiStrokes(svg) {
  const width = Number(/stroke-width="(\d+)"/.exec(svg)[1]);
  const strokes = [];
  for (const [, hex, d] of svg.matchAll(/<path stroke="#([0-9a-f]{6})" d="([^"]+)"/g)) {
    const rgb = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
    for (const sub of d.split('M').slice(1)) {
      const segment = /^(\d+) (\d+)(?:l(-?\d+) ?(-?\d+)|h(-?\d+))\s*$/.exec(sub);
      if (!segment) throw new Error(`confetti.svg: cannot read the stroke "M${sub}"`);
      const [x1, y1, dx, dy, h] = segment.slice(1).map((n) => Number(n || 0));
      strokes.push({ x1, y1, x2: x1 + dx + h, y2: y1 + dy, width, rgb });
    }
  }
  return strokes;
}

await mkdir(OUT, { recursive: true });
const b = await launchBrowser({ realUser: false });
try {
  const page = await b.page();
  const rasterize = async (name, sizeOf, recolour = (svg) => svg) => {
    const svg = recolour(await source(`${name}.png`, `${name}.svg`));
    const [w, h] = /viewBox="0 0 (\d+) (\d+)"/.exec(svg).slice(1).map(Number);
    const [width, height] = sizeOf(w, h);
    const png = await page.evaluate(async ({ svg, width, height }) => {
      const image = new Image(width, height);
      image.src = 'data:image/svg+xml,' + encodeURIComponent(svg);
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      canvas.getContext('2d').drawImage(image, 0, 0, width, height);
      return canvas.toDataURL('image/png').split(',')[1];
    }, { svg, width, height });
    await writeFile(join(OUT, `${name}.png`), Buffer.from(png, 'base64'));
    console.log(`${name}.png`, width, height);
  };
  for (const name of GLYPHS) {
    await rasterize(name, () => [GLYPH_PX, GLYPH_PX], (svg) => svg.replaceAll('currentColor', 'white'));
  }
  for (const name of ILLUSTRATIONS) {
    await rasterize(name, (w, h) => [w * ILLUSTRATION_SCALE, h * ILLUSTRATION_SCALE]);
  }
} finally {
  await b.close();
}

const strokes = confettiStrokes(await source('confetti.json', 'confetti.svg'));
await writeFile(join(OUT, 'confetti.json'),
  `[\n${strokes.map((s) => `  ${JSON.stringify(s)}`).join(',\n')}\n]\n`);
console.log('confetti.json', strokes.length, 'strokes');

await writeFile(join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
