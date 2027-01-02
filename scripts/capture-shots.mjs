// Freeze one screenshot per gallery scenario, from the WEB display, into
// public/assets/shots/web/ — the reference column /gallery-shots.html reads the
// tvOS ones against.
//
//   npm run shots:web
//   node scripts/capture-shots.mjs --only lobby-cup,podium --headed
//   ... --out <dir>     # no tracked file touched: per card a lossless <id>.png
//                       # plus the two files scripts/diff-chrome.mjs reads
//
// WHY A FROZEN SHOT AT ALL, when /gallery.html already renders every one of these
// live in an iframe: because the second column cannot be live. A tvOS screen only
// exists as a photograph of an Apple TV, so the comparison has to be
// still-against-still or it is not a comparison. The live gallery keeps its job;
// this is a different surface with a different question ("has the TV drifted from
// the web?") and the same scenario table underneath, imported rather than copied
// (public/shared/galleryScenarios.js).
//
// THE READINESS WAIT IS THE WHOLE GAME: wait on __scene/__engine and the car
// count and then document.fonts.ready, never on a bare timeout. A cold Filament
// shader compile behind a plain setTimeout produces a gallery of half-loaded
// scenes, and nobody notices for a week because every card still has a picture
// in it.
//
// WEBP, NOT PNG. The whole table across three platforms at 1080p PNG is tens of
// megabytes, which would undo the deliberate 170 -> 87 MB asset work; at 1280x720
// WebP q80 it is a few. The store cards alone are 1080p JPEG (STORE_SHOT).
// Byte-exactness buys nothing here, because nothing diffs these
// programmatically: this is a human-judgement surface, and the automated half is
// coverage and freshness (tests/shots-manifest.test.js).

import path from 'node:path';
import fs from 'node:fs';

import { CAPTURED_SCENARIOS, STORE_SHOT, scenarioQuery } from '../public/shared/galleryScenarios.js';
import { gitSha, mergeShots, proofDir, selectShots, shotArgs, shotDir, shotFile } from './lib/shots.mjs';
import {
  ROOT, serveApp, launchBrowser, waitForScene, hideChrome, encode, HOLD_SETTLE_MS, holdTimeoutMs
} from './lib/capture.mjs';
import { mountBoard } from './lib/store-board.mjs';

const args = shotArgs('web');

// The capture viewport. 1920x1080 matches what the Apple TV's render server
// actually composites (devicectl reports TVOut 1920x1080 on the 4K box), so the
// two columns line up without a rescale in the page.
const WIDTH = parseInt(args.width, 10) || 1920;
const HEIGHT = parseInt(args.height, 10) || 1080;
// Stored at half that. Big enough to judge type and colour on a laptop, small
// enough that the whole gallery is a few MB.
const OUT_W = parseInt(args.outWidth, 10) || 1280;
const OUT_H = Math.round((OUT_W * HEIGHT) / WIDTH);
const PLAYERS = parseInt(args.players, 10) || 4;
// Animated scenarios need the race to develop past the start grid; still ones
// need only their first painted frame.
const SETTLE_MS = parseInt(args.settle, 10) || 2500;

const scenarios = selectShots(CAPTURED_SCENARIOS, args);
const proof = proofDir(args);

// The visible chrome, as boxes in painting order: every element with a fill or a
// border (`flat`), a picture (`image`) or text of its own (`text`, the run's own
// rect). Runs in the page; leaves every element hit-testable behind it.
function chromeBoxes() {
  document.head.append(Object.assign(document.createElement('style'),
    { textContent: '* { pointer-events: auto !important; }' }));
  const clear = (c) => /^rgba\(.*, 0\)$/.test(c);
  const opaque = (e) => e.id === 'scene-canvas' || /^rgb\(/.test(getComputedStyle(e).backgroundColor);
  // Seen at any of nine points: nothing opaque lies over it there but its own children.
  const seen = (e, r) => [0.1, 0.5, 0.9].some((fx) => [0.1, 0.5, 0.9].some((fy) => {
    const stack = document.elementsFromPoint(r.x + r.width * fx, r.y + r.height * fy);
    const at = stack.indexOf(e);
    return at >= 0 && !stack.slice(0, at).some((o) => opaque(o) && !e.contains(o));
  }));
  const pathOf = (e) => {
    if (e.id) return `#${e.id}`;
    if (e === document.body) return 'body';
    const name = e.tagName.toLowerCase() + [...e.classList].map((c) => `.${c}`).join('');
    return `${pathOf(e.parentElement)} > ${name}:nth-child(${[...e.parentElement.children].indexOf(e) + 1})`;
  };
  const boxes = [];
  const add = (e, r, kind) => {
    if (r.width < 1 || r.height < 1 || !seen(e, r)) return;
    boxes.push({ path: pathOf(e), rect: [r.x, r.y, r.width, r.height].map((v) => Math.round(v * 10) / 10), kind });
  };
  for (const e of document.body.querySelectorAll('*')) {
    if (e.id === 'scene-canvas' || e.parentElement.closest('svg')) continue;
    if (!e.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const s = getComputedStyle(e);
    if (/^(img|svg|canvas|video)$/i.test(e.tagName) || s.backgroundImage.includes('url(')) {
      add(e, e.getBoundingClientRect(), 'image');
    } else if (!clear(s.backgroundColor) || s.backgroundImage !== 'none'
        || ['Top', 'Right', 'Bottom', 'Left'].some((d) => parseFloat(s[`border${d}Width`]) && !clear(s[`border${d}Color`]))) {
      add(e, e.getBoundingClientRect(), 'flat');
    }
    const runs = [...e.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE && n.data.trim());
    for (const run of runs) {
      const range = document.createRange();
      range.selectNodeContents(run);
      add(e, range.getBoundingClientRect(), 'text');
    }
  }
  return boxes;
}

// Where the 3D picture shows through, as a grey PNG: the page shot twice with the
// scene's canvas painted flat black, then flat white. A pixel equal in both
// (white here) is chrome alone; a box cannot say that, with its round corners.
async function chromeMatte(page) {
  const shots = [];
  for (const filter of ['brightness(0)', 'brightness(0) invert(1)']) {
    await page.evaluate((f) => {
      const c = document.getElementById('scene-canvas');
      if (c) c.style.filter = f;
    }, filter);
    shots.push((await page.screenshot()).toString('base64'));
  }
  const b64 = await page.evaluate(async (pngs) => {
    const [a, b] = await Promise.all(pngs.map(async (data) => {
      const bmp = await createImageBitmap(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))]));
      const ctx = new OffscreenCanvas(bmp.width, bmp.height).getContext('2d');
      ctx.drawImage(bmp, 0, 0);
      return { ctx, img: ctx.getImageData(0, 0, bmp.width, bmp.height) };
    }));
    const [p, q] = [a.img.data, b.img.data];
    for (let i = 0; i < p.length; i += 4) {
      p[i] = p[i + 1] = p[i + 2] = 255 - Math.max(
        Math.abs(p[i] - q[i]), Math.abs(p[i + 1] - q[i + 1]), Math.abs(p[i + 2] - q[i + 2]));
    }
    a.ctx.putImageData(a.img, 0, 0);
    const bytes = new Uint8Array(await (await a.ctx.canvas.convertToBlob()).arrayBuffer());
    let bin = '';
    for (const v of bytes) bin += String.fromCharCode(v);
    return btoa(bin);
  }, shots);
  return Buffer.from(b64, 'base64');
}

async function main() {
  const dir = proof ?? shotDir(ROOT, 'web');
  fs.mkdirSync(dir, { recursive: true });

  const server = await serveApp();
  let chrome;
  const entries = [];
  try {
    chrome = await launchBrowser({ headed: !!args.headed });
    const page = await chrome.page({ viewport: { width: WIDTH, height: HEIGHT } });

    const sha = gitSha(ROOT);
    for (const scenario of scenarios) {
      // A screen the web does not have (the TVs' info board): said, not
      // silently skipped, so `--only info` does not look like a capture that
      // wrote nothing. The TV runners report their own gaps the same way.
      if (scenario.tvOnly) {
        console.log(`  ${scenario.id.padEnd(14)} (no web screen)`);
        continue;
      }
      // dpr=1 IS LOAD-BEARING. Without it Stage.js sees `navigator.webdriver` and
      // renders the scene at a QUARTER of the layout size; capture.mjs's browser
      // also presents the page as an ordinary tab, which is what brings the sun's
      // shadow bake back. This gallery compares a browser against photographs of
      // real televisions, so a quarter-scale shadowless web column was not a
      // slightly worse picture — it was the wrong picture to judge the TVs by.
      //
      // A `page` card is a standalone URL (the licenses page), not a display-page
      // scenario, so it takes neither the harness flag nor the dpr pin.
      const url = scenario.page
        ? `http://127.0.0.1:${server.port}${scenario.page}`
        : `http://127.0.0.1:${server.port}/?dpr=1&${scenarioQuery(scenario, { players: PLAYERS })}`;
      await page.goto(url, { waitUntil: 'networkidle' });
      // Waits for the harness's scene signal and the self-hosted fonts:
      // without the latter a shot can catch a system fallback and every label is
      // subtly the wrong shape. A page without a harness passes the first wait
      // straight through and only waits on the fonts.
      await waitForScene(page, { timeout: 20000 });
      // The page's own chrome is not the game: the corner keys show only while a
      // mouse moves, and neither TV app has them, so a shot that kept them was
      // comparing a key row against nothing (and in the split race it sat on the
      // top-right cell's place badge).
      await hideChrome(page);
      // A scenario's own `settleMs` wins: it names WHICH MOMENT of that screen the
      // card is about, which for the two cup boards is after the re-sort has run.
      // A card with a `hold` is a RACE moment, and the engine stops there itself:
      // wait for it to say so (however long this renderer takes to get there),
      // then long enough for the DOM chrome dressed at that moment to finish
      // arriving — an item landing in a cell slot pops in from 1.8x over 0.5 s
      // (`cellItemPop`), and a 300 ms beat photographed it half-grown.
      if (scenario.hold) {
        await page.waitForFunction(() => window.__engine?.shotHeld, null,
          { timeout: holdTimeoutMs(scenario.hold), polling: 100 });
        // A box taken just before the hold is still spinning its roulette when
        // the race stops; a shot inside the spin shows whichever item the flick
        // was on, so wait for every slot to land.
        await page.waitForFunction(() => !document.querySelector('.cell-label__item.rolling'),
          null, { timeout: 30000, polling: 100 });
        await page.waitForTimeout(HOLD_SETTLE_MS);
      } else {
        await page.waitForTimeout(scenario.settleMs ?? (scenario.animated ? SETTLE_MS : 400));
      }

      let png = await page.screenshot();
      if (proof) {
        fs.writeFileSync(path.join(dir, `${scenario.id}.png`), png);
        fs.writeFileSync(path.join(dir, `${scenario.id}.matte.png`), await chromeMatte(page));
        const boxes = await page.evaluate(chromeBoxes);
        fs.writeFileSync(path.join(dir, `${scenario.id}.boxes.json`), JSON.stringify(boxes, null, 1) + '\n');
        console.log(`  ${scenario.id.padEnd(18)} ${boxes.length} boxes`);
        continue;
      }
      // A store card is STORE_SHOT (the size and format the stores take), the
      // rest the gallery's WebP.
      if (scenario.board) png = await mountBoard(scenario.board, png);
      const [w, h, type, quality] = scenario.store
        ? [STORE_SHOT.w, STORE_SHOT.h, 'image/jpeg', 0.9]
        : [OUT_W, OUT_H, 'image/webp', 0.8];
      const bytes = await encode(page, png, { width: w, height: h, type, quality });
      const file = shotFile(scenario);
      fs.writeFileSync(path.join(dir, file), bytes);
      entries.push({
        scenario: scenario.id,
        platform: 'web',
        file: `web/${file}`,
        w,
        h,
        bytes: bytes.length,
        capturedAt: new Date().toISOString(),
        gitSha: sha
      });
      console.log(`  ${scenario.id.padEnd(14)} ${String(bytes.length).padStart(7)} B`);
    }
  } finally {
    if (chrome) await chrome.close();
    server.close();
  }

  if (proof) return;
  // Merge rather than replace: --only must not wipe the platforms and scenarios
  // this run did not touch.
  mergeShots(ROOT, 'web', entries);
  console.log(`==> ${entries.length} web shots -> public/assets/shots/web/`);
}

main().catch((e) => { console.error(e); process.exit(1); });
