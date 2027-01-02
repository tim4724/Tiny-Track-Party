// A store screenshot as a captioned BOARD: the shot in a TV frame on the game's
// pale blue, and beside it, if the card asks, the player's phone. `board` on a
// store card (public/shared/galleryScenarios.js) says what goes on it. The App
// Store preview (scripts/trailer/app-preview.mjs) lays the same phone and the
// same caption over the race.
//
// THE PHONE IS A GENERIC ONE ON PURPOSE. Apple wants its own bezels, unmodified
// and untilted, for anything that reads as an iPhone, and refuses imagery of
// other mobile platforms (App Review 2.3.10). A drawn phone passes only without
// either's details: no camera cutout, button, status bar or navigation bar.
//
// The screen on it is the live controller page, so it is never out of date.
import { launchBrowser, serveApp } from './capture.mjs';
import { STORE_SHOT } from '../../public/shared/galleryScenarios.js';

const PHONE = { w: 844, h: 390 };   // the controller's layout, landscape

// Degrees the phone leans at full lock.
const LEAN = 20;

export const OVERLAY_CSS = `
  .store-phone { position: absolute; width: ${PHONE.w + 36}px; height: ${PHONE.h + 36}px; padding: 18px;
    border-radius: 76px; background: #10141f; box-shadow: 0 0 0 6px #fff, 0 30px 76px #0008; }
  .store-phone iframe { display: block; width: ${PHONE.w}px; height: ${PHONE.h}px; border: 0; border-radius: 58px; }
  .store-title { position: absolute; margin: 0; text-align: center; font: 900 92px/1.1 Nunito, sans-serif; }`;

export const phoneMarkup = (color, lang = 'en') => `<div class="store-phone">
  <iframe src="/controller/index.html?scenario=countdown&color=${color}&lang=${lang}"></iframe></div>`;

/** In the page: the phone's controller is up, its latency readout (a dev aid) out of the picture. */
export async function phoneReady(page) {
  const frame = await (await page.waitForSelector('.store-phone iframe')).contentFrame();
  await frame.waitForSelector('#steer-fill', { state: 'visible' });
  await frame.addStyleTag({ content: '#steer-fill { transition: none !important } [id*=latency] { visibility: hidden }' });
  await frame.evaluate(() => document.fonts.ready);
}

/** In the page: steer the phone. `bar` and `lean` are -1 (left) to 1. */
export const steerPhone = ({ bar, lean, scale, degrees }) => {
  const phone = document.querySelector('.store-phone');
  phone.style.transform = `rotate(${lean * degrees}deg) scale(${scale})`;
  phone.querySelector('iframe').contentDocument.getElementById('steer-fill').style.transform = `translateX(${bar * 50}%)`;
};
export const steerArgs = (bar, scale, lean = bar) => ({ bar, lean, scale, degrees: LEAN });

/** Mount one captured PNG on its card's board; returns a PNG of `scale` times STORE_SHOT's size. `title` is in `lang`, and so is the phone. */
export async function mountBoard({ title, phone }, png, lang = 'en', scale = 1) {
  const app = await serveApp();
  const chrome = await launchBrowser();
  try {
    const page = await chrome.page({ viewport: { width: STORE_SHOT.w, height: STORE_SHOT.h }, deviceScaleFactor: scale, bypassCSP: true });
    await page.goto(`http://127.0.0.1:${app.port}/gallery.html`);
    await page.setContent(`<!doctype html><html lang="${lang}"><link rel="stylesheet" href="/shared/theme.css"><style>
      body { margin: 0; overflow: hidden; background: var(--sky); }
      .store-tv { position: absolute; left: 250px; top: 184px; box-sizing: border-box; width: 1420px; padding: 14px;
        border-radius: 26px; background: #10141f; box-shadow: 0 24px 60px #12254840; }
      .store-tv img { display: block; width: 100%; border-radius: 12px; }
      ${OVERLAY_CSS}
      .store-title { inset: 42px 0 auto; color: var(--ink); }
      .store-phone { left: 92px; bottom: 62px; transform-origin: 0 100%; }
    </style><body class="pit-pass"><h1 class="store-title"></h1>
    <div class="store-tv"><img src="data:image/png;base64,${png.toString('base64')}"></div>${phone ? phoneMarkup(phone.color, lang) : ''}`);
    await page.evaluate((text) => { document.querySelector('.store-title').textContent = text; }, title);
    if (phone) {
      await phoneReady(page);
      await page.evaluate(steerPhone, steerArgs(phone.steer, 0.78));
    }
    await page.evaluate(() => Promise.all([document.fonts.ready, ...[...document.images].map((i) => i.decode())]));
    return await page.screenshot();
  } finally {
    await chrome.close();
    app.close();
  }
}
