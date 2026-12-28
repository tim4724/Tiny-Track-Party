/* global window */
// Fixed in-game views for the wide artwork. Rebuild only on request, so
// updating the shelf crops never changes a selected gallery original.
import fs from 'node:fs';
import path from 'node:path';
import { CANDIDATES } from '../artwork-scenes.mjs';
import { prepareArtwork } from './artwork-capture.mjs';
import { encode, launchBrowser, serveApp } from './capture.mjs';
import { APP_CLIP_BANNER, CAROUSEL_SIZE } from '../../public/shared/artworkManifest.js';

// What the car in the picture wears: a protocol.js car, skin and colour.
const wear = (carIndex, skinIndex, colorIndex) => ({ wear: { carIndex, skinIndex, colorIndex } });

const portrait = (id, track, frame, driver, side, wide = false) => ({
  id, key: 'racing', params: { track, players: 1, detail: 'full', seed: 1, hud: 0 },
  moment: { frame }, driver, side,
  eye: wide ? [1.2, 1.08, .46] : [1.37, .91, .59],
  aim: wide ? [-.235, .17, .34] : [-.18, .13, .31],
  fov: wide ? 39 : 41
});

const itemShot = (id, track, item, after, camera) => ({
  id, key: 'racing', params: { track, players: 1, detail: 'full', seed: 1, hud: 0, item },
  moment: { event: { type: 'item_use', item, after } }, driver: 0, ...camera
});

const scenes = [
  { ...portrait('cove-sprint', 'cove', 213, 'ai-1', 1, true), ...wear(0, 1, 0) },   // Dash, Stripes, red: the link preview, so the icon's car
  { ...portrait('flurry-curve', 'flurry', 338, 'ai-1', -1), ...wear(3, 1, 3) },   // Rumble, Blizzard, blue
  { ...portrait('tangle-dash', 'tangle', 1060, 0, -1), ...wear(5, 3, 5) },         // Skip, Sundown, pink
  { ...portrait('crag-descent', 'crag', 538, 0, -1), ...wear(7, 0, 7) },           // Grit, its star, lime
  portrait('skysnake-grid', 'skysnake', 150, 'ai-2', -1),
  { ...portrait('gauntlet-launch', 'gauntlet', 110, 'ai-0', 1), eye: [1.6, .9, .75], aim: [-.6, .35, .3], fov: 44 },
  itemShot('riptide-monster', 'riptide', 'monster', 60, { side: -1, eye: [2, 1.4, .35], aim: [-.3, .35, .5], fov: 46 }),
  { ...itemShot('cloverleaf-rocket', 'cloverleaf', 'rocket', 7, { side: -1, eye: [-.6, 1.9, .7], aim: [.75, -.1, .35], fov: 42 }),
    ...wear(4, 1, 4) },   // Ace, Aviator, purple
  CANDIDATES.find(s => s.id === APP_CLIP_BANNER.scene)
];

export async function captureBrandScenes(directory, sources) {
  const { w, h, scale } = CAROUSEL_SIZE;
  const server = await serveApp();
  let browser;
  try {
    browser = await launchBrowser({ fixedFrames: true });
    const page = await browser.page({ viewport: { width: w, height: h }, deviceScaleFactor: scale });
    for (const scene of scenes) {
      if (!sources.includes(scene.id)) continue;
      await prepareArtwork(page, server.port, scene, scale);
      if (scene.driver != null) {
        await page.evaluate(({ driver, side, eye, aim, fov }) => {
          const { pos, forward, up } = window.__engine.getSnapshot().cars.find(c => c.id === driver).pose;
          const world = ([along, right, rise]) => ({
            x: pos.x + forward.x * along - forward.z * right * side + up.x * rise,
            y: pos.y + forward.y * along + up.y * rise,
            z: pos.z + forward.z * along + forward.x * right * side + up.z * rise
          });
          const d = window.__scene.display;
          d.cellLook(0, world(eye), world(aim), fov);
          if (!d.repaint()) throw new Error('No race frame');
        }, scene);
      }
      const bytes = await encode(page, await page.screenshot(), { width: w * scale, height: h * scale, quality: .94 });
      fs.writeFileSync(path.join(directory, scene.id + '.jpg'), bytes);
      console.log('Captured', scene.id, bytes.length);
    }
  } finally {
    server.close();
    await browser?.close();
  }
}
