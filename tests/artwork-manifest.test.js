'use strict';
// The baked artwork's COVERAGE and SIZE — the gate the brand family never had.
//
// Every other baked family in this tree already has a test that notices it going
// wrong: the tracks and tokens have codegen-freshness, the cues have a byte gate,
// the screens have shots-manifest, the models have asset-sources. The brand
// artwork had none, and it is the family a human is least likely to look at:
// nobody opens a favicon. Two real defects shipped through that gap — an app icon
// left at a size that read as a smudge, and a top shelf upscaled from a
// quarter-scale render.
//
// WHAT THIS CAN HONESTLY ASSERT is not what the picture looks like. It is that
// every entry the gallery promises exists, that it is the PIXEL SIZE it claims
// (read out of the file's own header, not out of the manifest), and that nothing
// sitting in the brand directories is missing from the table — the orphan half,
// modelled on tests/shots-manifest.test.js. A picture gate would be a flake
// factory and would say less than it looks like it says; judging the pictures is
// what /gallery-brand.html is for.
//
// SIZE IS THE HALF THAT EARNS ITS KEEP. Every platform slot here has a size the
// platform chose, not one we did, and every one of the size mistakes this project
// has actually made would have failed here.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
// Manifest paths are relative to public/assets/ — see the note in the manifest.
const ASSETS = path.join(PUBLIC, 'assets');

let MANIFEST;
test.before(async () => {
  MANIFEST = await import('../public/shared/artworkManifest.js');
});

// Pixel dimensions out of the file's own header. PNG carries them in the IHDR at
// a fixed offset; JPEG needs a walk of the segment chain to the first SOF marker.
// Twenty lines of parsing, against an image dependency this repo does not need.
function pngSize(buf) {
  assert.equal(buf.readUInt32BE(0), 0x89504e47, 'not a PNG');
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

function jpegSize(buf) {
  let i = 2;
  while (i < buf.length) {
    if (buf[i] !== 0xff) { i++; continue; }
    const marker = buf[i + 1];
    // SOF0..SOF15, minus the four that are not frame headers (DHT, JPG, DAC, RST).
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
    }
    i += 2 + buf.readUInt16BE(i + 2);
  }
  throw new Error('no SOF marker — not a JPEG?');
}

// WebP is a RIFF container, and the size sits in whichever of its three chunk
// kinds the encoder chose: VP8X (extended) and VP8L (lossless) store it as bit
// fields, VP8 (lossy) as two 14-bit words after the frame tag.
function webpSize(buf) {
  assert.equal(buf.toString('ascii', 0, 4) + buf.toString('ascii', 8, 12), 'RIFFWEBP', 'not a WebP');
  const chunk = buf.toString('ascii', 12, 16);
  if (chunk === 'VP8X') return { w: buf.readUIntLE(24, 3) + 1, h: buf.readUIntLE(27, 3) + 1 };
  if (chunk === 'VP8L') {
    const bits = buf.readUInt32LE(21);
    return { w: (bits & 0x3fff) + 1, h: ((bits >> 14) & 0x3fff) + 1 };
  }
  if (chunk === 'VP8 ') return { w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff };
  throw new Error(`unknown WebP chunk ${chunk}`);
}

function imageSize(file) {
  const buf = fs.readFileSync(file);
  const ext = path.extname(file);
  return ext === '.png' ? pngSize(buf) : ext === '.webp' ? webpSize(buf) : jpegSize(buf);
}

test('artwork gallery: the selected list points to distinct full-size screenshots', () => {
  const dir = path.join(ASSETS, 'artwork');
  const { screenshots, selected } = JSON.parse(fs.readFileSync(path.join(dir, 'gallery.json'), 'utf8'));
  const items = new Set();
  for (const { id, title } of screenshots) {
    assert.match(id, /^[a-z0-9][a-z0-9-]{0,79}$/);
    assert.ok(title && !items.has(id), `invalid screenshot ${id}`);
    items.add(id);
    const { w, h, scale } = MANIFEST.CAROUSEL_SIZE;
    assert.deepEqual(imageSize(path.join(dir, `${id}.jpg`)), { w: w * scale, h: h * scale }, id);
  }
  assert.equal(new Set(selected).size, selected.length);
  for (const id of selected) assert.ok(items.has(id), `gallery selects unknown screenshot ${id}`);
});

test('artwork: every manifest entry exists at the size it claims', () => {
  for (const entry of MANIFEST.ARTWORK) {
    const file = path.join(ASSETS, entry.file);
    assert.ok(fs.existsSync(file), `${entry.id}: missing ${entry.file} — run ${entry.bake}`);
    if (entry.w == null) continue;   // the wordmark is cropped to its ink, so its size is derived
    const got = imageSize(file);
    assert.deepEqual(got, { w: entry.w, h: entry.h },
      `${entry.id}: ${entry.file} is ${got.w}x${got.h}, manifest says ${entry.w}x${entry.h}`);
    // An adaptive icon's two layers are composited pixel over pixel, so a pair
    // that disagrees on size is a misregistered icon rather than a small one —
    // the car would land off the grass line by whatever the ratio is.
    if (!entry.adaptive) continue;
    const fore = path.join(ASSETS, 'brand', `${entry.adaptive}-fore.png`);
    assert.ok(fs.existsSync(fore), `${entry.id}: missing ${entry.adaptive}-fore.png — run ${entry.bake}`);
    assert.deepEqual(imageSize(fore), got, `${entry.id}: the two layers are different sizes`);
  }
});

test('game and room links advertise the same full-size share image', () => {
  const { file, w, h } = MANIFEST.ARTWORK.find(entry => entry.id === 'share');
  for (const app of ['display', 'controller']) {
    const head = fs.readFileSync(path.join(PUBLIC, app, 'index.html'), 'utf8').split('</head>')[0];
    const tags = Object.fromEntries([...head.matchAll(/<meta (?:name|property)="([^"]+)" content="([^"]+)"/g)]
      .map(([, key, value]) => [key, value]));
    assert.equal(tags['og:image'], `https://tinytrack.paperballoon.games/assets/${file}`);
    assert.equal(tags['og:image:width'], String(w));
    assert.equal(tags['og:image:height'], String(h));
    assert.ok(tags['og:image:alt']);
    assert.equal(tags['twitter:card'], 'summary_large_image');
    assert.equal(tags['twitter:image'], tags['og:image']);
    assert.equal(tags['twitter:image:alt'], tags['og:image:alt']);
    if (app === 'controller') assert.equal(tags['og:url'], undefined, 'keep the room code in shared links');
  }
});

test('artwork: every family is non-empty and names the command that bakes it', () => {
  for (const fam of MANIFEST.ARTWORK_FAMILIES) {
    assert.ok(fam.title && fam.blurb && fam.bake, `${fam.id}: incomplete family entry`);
    // shelf-carousel and items are built from their own sources at render time.
    if (['shelf-carousel', 'items'].includes(fam.id)) continue;
    assert.ok(MANIFEST.ARTWORK.some((e) => e.family === fam.id),
      `${fam.id}: a family with no entries is a heading over nothing`);
  }
});

test('artwork: every entry names a family that exists', () => {
  const known = new Set(MANIFEST.ARTWORK_FAMILIES.map((f) => f.id));
  for (const e of MANIFEST.ARTWORK) {
    assert.ok(known.has(e.family), `${e.id}: unknown family ${e.family}`);
  }
});

// THE ORPHAN HALF. A picture in the brand tree that no entry names is a bake
// nobody is looking at — which is how the top shelf sat as a paper drawing for as
// long as it did. The layer PNGs are named indirectly (an entry's `layers` prefix
// stands for its three .imagestacklayer files), so they are resolved rather than
// listed.
test('artwork: nothing in the brand tree is unlisted', () => {
  const named = new Set();
  for (const e of MANIFEST.ARTWORK) {
    named.add(path.join(ASSETS, e.file));
    // The Android adaptive icon is a PAIR under one entry, on the same terms:
    // `adaptive` is the prefix, `-back` is the entry's own file and `-fore` the
    // layer the launcher composites over it.
    if (e.adaptive) named.add(path.join(ASSETS, 'brand', `${e.adaptive}-fore.png`));
    if (!e.layers) continue;
    for (const layer of ['back', 'middle', 'front']) {
      named.add(path.join(ASSETS, 'brand', `${e.layers}-${layer}.png`));
      named.add(path.join(ASSETS, 'brand', `${e.layers}-${layer}@2x.png`));
    }
  }
  // The carousel set is listed by carousel.json, which the extension itself reads.
  const shelfDir = path.join(ASSETS, 'brand/tv/shelf');
  if (fs.existsSync(shelfDir)) {
    const carousel = JSON.parse(fs.readFileSync(path.join(shelfDir, 'carousel.json'), 'utf8'));
    named.add(path.join(shelfDir, 'carousel.json'));
    for (const it of carousel.items) {
      named.add(path.join(shelfDir, `${it.id}.jpg`));
      named.add(path.join(shelfDir, `${it.id}@2x.jpg`));
    }
  }

  const orphans = [];
  for (const dir of MANIFEST.ARTWORK_SWEEP) {
    const abs = path.join(ROOT, dir);
    if (!fs.existsSync(abs)) continue;
    for (const name of fs.readdirSync(abs)) {
      const file = path.join(abs, name);
      if (fs.statSync(file).isDirectory()) continue;
      // Dotfiles are not artwork and are not in the repo: this sweep walks the
      // FILESYSTEM, so a Finder visit to any of these directories leaves a
      // .DS_Store behind and fails the suite for everyone on a Mac, naming a
      // file git is already ignoring.
      if (name.startsWith('.')) continue;
      if (!named.has(file)) orphans.push(path.relative(ROOT, file));
    }
  }
  assert.deepEqual(orphans, [],
    'baked artwork nothing lists — add it to public/shared/artworkManifest.js or delete it');
});

// Verify that the generated carousel order, title and source data match the
// slot assignments. The tvOS extension reads carousel.json directly.
test('artwork: the carousel ships original gallery screenshots in its assigned slots', () => {
  const shelfDir = path.join(ASSETS, 'brand/tv/shelf');
  const manifestFile = path.join(shelfDir, 'carousel.json');
  assert.ok(fs.existsSync(manifestFile), 'no carousel.json — run npm run bake:shelf');
  const { items } = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  assert.deepEqual(items, MANIFEST.SHELF_FRAMES,
    'carousel.json is out of date — run npm run bake:shelf');
  const galleryDir = path.join(ASSETS, 'artwork');
  const { selected } = JSON.parse(fs.readFileSync(path.join(galleryDir, 'gallery.json'), 'utf8'));
  const selection = new Set(selected);
  assert.ok(items.some(({ id }) => id === MANIFEST.STATIC_SHELF.from), 'unknown static shelf source slot');

  // Apple's own guidance for a Top Shelf carousel is five to ten items.
  assert.ok(items.length >= 5 && items.length <= 10,
    `carousel has ${items.length} items; tvOS wants 5 to 10`);

  const ids = new Set();
  for (const it of items) {
    assert.ok(it.id && it.title && it.context, `carousel entry ${it.id}: incomplete`);
    assert.ok(!ids.has(it.id), `carousel: duplicate id ${it.id}`);
    ids.add(it.id);
    assert.ok(selection.has(it.source), `${it.id}: select ${it.source} in Artwork or change SHELF_FRAMES`);
    // BOTH SCALES, and this is the assertion that would have caught the blurry
    // shelf: a 1x-only set is upscaled on every frame of a 4K box. The sizes come
    // from CAROUSEL_SIZE rather than being re-typed here.
    const { w, h, scale } = MANIFEST.CAROUSEL_SIZE;
    const at1x = imageSize(path.join(shelfDir, `${it.id}.jpg`));
    const fullSize = fs.readFileSync(path.join(shelfDir, `${it.id}@2x.jpg`));
    const at2x = jpegSize(fullSize);
    assert.deepEqual(at1x, { w, h }, `${it.id}: @1x is ${at1x.w}x${at1x.h}`);
    assert.deepEqual(at2x, { w: w * scale, h: h * scale },
      `${it.id}@2x is ${at2x.w}x${at2x.h}`);
    const original = fs.readFileSync(path.join(galleryDir, `${it.source}.jpg`));
    assert.ok(fullSize.equals(original), `${it.id}@2x differs from ${it.source} — run npm run bake:shelf`);
  }
});

// The landing page's picture is served from these entries, and a page that names a
// width the bake no longer writes is a 404 on every phone that picks it. So the
// srcset and the preload's imagesrcset must be the family, exactly; the frame the
// entries are cut from must be one the bake still shoots; and the preload's media
// query must be the one display.css shows the landing at — it is what keeps a big
// screen, where the landing is display:none, from fetching the picture at all.
test('artwork: the landing page serves exactly the landing family', () => {
  const entries = MANIFEST.ARTWORK.filter((e) => e.family === 'landing');
  const want = entries.map((e) => `/assets/${e.file} ${e.w}w`).sort();
  const html = fs.readFileSync(path.join(PUBLIC, 'display/index.html'), 'utf8');
  const sets = [...html.matchAll(/(?:image)?srcset="([^"]+)"/g)].map((m) => m[1])
    .filter((s) => s.includes('/brand/web/'));
  assert.equal(sets.length, 2, 'expected the <source> srcset and the preload imagesrcset');
  for (const s of sets) assert.deepEqual(s.split(',').map((x) => x.trim()).sort(), want);
  // (the favicon's `sizes` is a pixel box, not a slot width, so it is left out)
  const sizes = [...html.matchAll(/(?:image)?sizes="([^"]+)"/g)].map((m) => m[1]).filter((v) => /vw/.test(v));
  assert.equal(sizes.length, 2, 'expected the <source> sizes and the preload imagesizes');
  assert.equal(sizes[0], sizes[1], 'the <source> sizes and the preload imagesizes must agree');

  const { items } = JSON.parse(fs.readFileSync(path.join(ASSETS, MANIFEST.CAROUSEL_MANIFEST), 'utf8'));
  for (const e of entries) {
    assert.ok(items.some((it) => it.id === e.from), `${e.id}: cut from ${e.from}, which the bake no longer shoots`);
  }

  const css = fs.readFileSync(path.join(PUBLIC, 'display/display.css'), 'utf8');
  const shown = /@media ([^{]+)\{\s*html:not\(\.device-choice-dismissed\) #device-choice \{ display: flex; \}/.exec(css);
  assert.ok(shown, 'display.css no longer shows #device-choice behind one media query');
  const preload = /<link rel="preload" as="image"[^>]*media="([^"]+)"/.exec(html);
  assert.ok(preload, 'the landing picture is not preloaded');
  assert.equal(preload[1], shown[1].trim(), 'the preload must fire exactly where the landing shows');
});
