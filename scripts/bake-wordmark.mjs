// Bake the wordmark to a transparent PNG, rendered through the REAL theme.css.
//
//   node scripts/bake-wordmark.mjs
//
// Launcher icons and the race banner are captured by bake-launcher.mjs.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, servePages, launchBrowser } from './lib/capture.mjs';

// THE REAL SIZE, then supersampled by the device pixel ratio: 130 is the
// font-size the web clamps the board's mark to at poster scale, and asking the
// browser for 4x pixels keeps every proportion of that layout and just hands
// back more of them.
const FONT_PX = 130;
const SCALE = 4;

// The page is SERVED, not `setContent`, and that is not a detail: a font is a
// CORS-restricted fetch, so a document left on `about:blank` is cross-origin to
// the stylesheet and the woff2 never arrives — the wordmark then lays out, tilts
// and takes its colours in a fallback sans, which is wrong in the one way a PNG
// cannot tell you about. Same origin for the document, the CSS and the font is
// exactly the display page's own arrangement.
//
// The markup is index.html's `.wordmark` badge verbatim, so the bake and the
// board cannot drift into different line breaks or a different second line.
const PAGE = `<!doctype html>
  <link rel="stylesheet" href="/shared/theme.css">
  <style>
    html, body { margin: 0; background: transparent; }
    body { display: inline-block; padding: 40px; }
    .wordmark { font-size: ${FONT_PX}px; }
  </style>
  <div class="wordmark"><span>TINY TRACK</span><span class="l2">PARTY!</span></div>`;

// THE tvOS LAUNCH IMAGE, at 1920x1080 because tvOS lays out in those POINTS
// whatever the box is outputting (the same fact CountdownView sizes its numeral
// against). It is the Android splash's picture: paper, with the mark on it.
const LAUNCH_W = 1920;
const LAUNCH_H = 1080;

// THE ANDROID 12 SPLASH ICON, and its constraint is the reason it is its own
// output rather than a crop of the wordmark. That splash draws ONE icon, masked
// to a CIRCLE, on a background colour — a wide two-line mark dropped in there
// loses its ends. So the mark is laid out to fit the INSCRIBED CIRCLE of a
// square canvas: 512 px square, the wordmark inside a centred circle of ~62% of
// it, transparent everywhere else.
const ICON = 512;
const ICON_FIT = 0.62;
const LAUNCH = `<!doctype html>
  <link rel="stylesheet" href="/shared/theme.css">
  <style>
    html, body { margin: 0; }
    body {
      width: ${LAUNCH_W}px; height: ${LAUNCH_H}px;
      background: var(--paper);
      display: flex; align-items: center; justify-content: center;
    }
    /* The welcome board's own poster clamp, so the launch image and the first
       board it hands over to are the same size of mark. */
    .wordmark { font-size: 130px; }
  </style>
  <div class="wordmark"><span>TINY TRACK</span><span class="l2">PARTY!</span></div>`;

const SPLASH_ICON = `<!doctype html>
  <link rel="stylesheet" href="/shared/theme.css">
  <style>
    html, body { margin: 0; background: transparent; }
    body {
      width: ${ICON}px; height: ${ICON}px;
      display: flex; align-items: center; justify-content: center;
    }
    /* Sized so the two lines sit inside the circle the launcher masks to. */
    .wordmark { font-size: ${Math.round(ICON * ICON_FIT * 0.30)}px; text-align: center; }
  </style>
  <div class="wordmark"><span>TINY TRACK</span><span class="l2">PARTY!</span></div>`;

// Every page this bake shoots, by the path it is fetched from. `/bake.html` is
// the wordmark itself and is the default the crop shot below loads.
const PAGES = {
  '/bake.html': PAGE,
  '/launch.html': LAUNCH,
  '/splash-icon.html': SPLASH_ICON
};

const { port, close: closeServer } = await servePages(PAGES);
const chrome = await launchBrowser();
const page = await chrome.page({
  viewport: { width: 1600, height: 900 },
  deviceScaleFactor: SCALE
});
// A MISSING FONT MUST NOT BAKE QUIETLY. The wordmark in a fallback sans still
// lays out, still rotates and still takes its colours — it is only WRONG, which
// a PNG cannot say. Any request that does not answer 200 is fatal here.
const failed = [];
page.on('response', (r) => { if (r.status() !== 200) failed.push(`${r.status()} ${r.url()}`); });
page.on('requestfailed', (r) => failed.push(`failed ${r.url()}`));

await page.goto(`http://127.0.0.1:${port}/bake.html`, { waitUntil: 'load' });

// `document.fonts.ready` alone is not enough: `font-display: swap` means the
// face is fetched lazily and ready can resolve before it has been asked for.
// Loading it BY NAME is what actually blocks on the woff2.
await page.evaluate(async (px) => {
  await document.fonts.load(`700 ${px}px Fredoka`);
  await document.fonts.ready;
}, FONT_PX);
const usedFredoka = await page.evaluate(() => document.fonts.check('700 130px Fredoka'));
if (!usedFredoka || failed.length) {
  await chrome.close();
  closeServer();
  console.error(`bake-wordmark: refusing to bake${usedFredoka ? '' : ' — Fredoka did not load'}`);
  for (const f of failed) console.error(`  ${f}`);
  process.exit(1);
}

// The element's own box EXCLUDES the tilted second line's overhang, so a
// screenshot of it clips the mark. The padded body is shot instead, and the
// padding is what the callers get as margin.
const png = await page.locator('body').screenshot({ omitBackground: true });

const out = join(ROOT, 'public/assets/brand');
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'wordmark.png'), png);
console.log(`wordmark -> public/assets/brand/wordmark.png (${png.length} B)`);

// The tvOS launch image. Same composition as Android's windowBackground —
// deliberately, so a player switching between the two boxes sees one app.
const launch = await chrome.page({
  viewport: { width: LAUNCH_W, height: LAUNCH_H },
  deviceScaleFactor: 1
});
await launch.goto(`http://127.0.0.1:${port}/launch.html`, { waitUntil: 'load' });
await launch.evaluate(async () => {
  await document.fonts.load('700 130px Fredoka');
  await document.fonts.ready;
});
const launchPng = await launch.screenshot();
writeFileSync(join(out, 'launch-tv.png'), launchPng);
console.log(`launch   -> public/assets/brand/launch-tv.png (${launchPng.length} B, ${LAUNCH_W}x${LAUNCH_H})`);

// The splash icon.
const icon = await chrome.page({
  viewport: { width: ICON, height: ICON },
  deviceScaleFactor: 1
});
await icon.goto(`http://127.0.0.1:${port}/splash-icon.html`, { waitUntil: 'load' });
await icon.evaluate(async () => {
  await document.fonts.load('700 96px Fredoka');
  await document.fonts.ready;
});
const iconPng = await icon.screenshot({ omitBackground: true });
writeFileSync(join(out, 'splash-icon.png'), iconPng);
console.log(`icon     -> public/assets/brand/splash-icon.png (${iconPng.length} B, ${ICON}x${ICON})`);

await chrome.close();
closeServer();
