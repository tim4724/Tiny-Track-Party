// The store pictures of both TV apps (store/listing.mjs), every card of the listing in every
// language. /gallery-shots.html shows the 1080p set in public/assets/shots/store/<lang>/; the
// stores are sent the 4K one, which is too big to keep in the repository.
//
//   node scripts/store-cards.mjs                       # all languages
//   node scripts/store-cards.mjs --lang de,fr [--only store-lobby]
//   node scripts/store-cards.mjs --4k                  # the stores' set, into store/output/4k/<lang>/
//
// FROM THE BROWSER, for both stores: the TV apps draw the same scene and the same chrome
// (the shots gallery compares them), and eleven languages on a simulator take most of an hour.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, args as parseArgs, encode, launchBrowser, serveApp, settle } from './lib/capture.mjs';
import { mountBoard } from './lib/store-board.mjs';
import { STORE_SCENARIOS, STORE_SHOT, scenarioQuery } from '../public/shared/galleryScenarios.js';
import { LISTING } from '../store/listing.mjs';

// The lobby prints the address it is served from, and its QR code opens it, so the page is
// loaded from the live one and answered by this tree's server.
const LIVE = 'https://tinytrack.paperballoon.games';
const args = parseArgs();
const scale = args['4k'] ? 2 : 1;
const langs = args.lang ? args.lang.split(',') : Object.keys(LISTING);
const cards = STORE_SCENARIOS.filter((s) => !args.only || args.only.split(',').includes(s.id));
const captioned = STORE_SCENARIOS.filter((s) => s.board);

const app = await serveApp();
const browser = await launchBrowser();
try {
  const page = await browser.page({ viewport: { width: STORE_SHOT.w, height: STORE_SHOT.h }, deviceScaleFactor: scale });
  await page.route(`${LIVE}/**`, async (route) => {
    const url = new URL(route.request().url());
    await route.fulfill({ response: await route.fetch({ url: `http://127.0.0.1:${app.port}${url.pathname}${url.search}` }) });
  });
  for (const lang of langs) {
    const dir = path.join(ROOT, args['4k'] ? 'store/output/4k' : 'public/assets/shots/store', lang);
    fs.mkdirSync(dir, { recursive: true });
    for (const card of cards) {
      await page.goto(`${LIVE}/?dpr=${scale}&lang=${lang}&${scenarioQuery(card)}`, { waitUntil: 'networkidle' });
      await settle(page, card, 2500);
      let png = await page.screenshot();
      if (card.board) png = await mountBoard({ ...card.board, title: LISTING[lang].captions?.[captioned.indexOf(card)] ?? card.board.title }, png, lang, scale);
      fs.writeFileSync(path.join(dir, `${card.id}.${STORE_SHOT.ext}`),
        await encode(page, png, { width: STORE_SHOT.w * scale, height: STORE_SHOT.h * scale, type: 'image/jpeg', quality: 0.9 }));
    }
    console.log(`  ${lang}: ${cards.length}`);
  }
} finally {
  await browser.close();
  app.close();
}
