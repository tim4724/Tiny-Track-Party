/* global window */
// Fixed in-game views for the wide artwork. Rebuild only on request, so
// updating the shelf crops never changes a selected gallery original.
import fs from 'node:fs';
import path from 'node:path';
import { CANDIDATES } from '../artwork-scenes.mjs';
import { prepareArtwork } from './artwork-capture.mjs';
import { encode, launchBrowser, serveApp } from './capture.mjs';
import { APP_CLIP_BANNER, CAROUSEL_SIZE } from '../../public/shared/artworkManifest.js';

const portrait = (id, track, frame, driver, side, wide = false) => ({
  id, key: 'racing', params: { track, players: 1, detail: 'full', seed: 1, hud: 0 },
  moment: { frame }, driver, side,
  eye: wide ? [1.2, 1.08, .46] : [1.37, .91, .59],
  aim: wide ? [-.235, .17, .34] : [-.18, .13, .31],
  fov: wide ? 39 : 41
});

const scenes = [
  portrait('cove-sprint', 'cove', 213, 'ai-1', 1, true),
  portrait('flurry-curve', 'flurry', 338, 'ai-1', -1),
  portrait('tangle-dash', 'tangle', 1060, 0, -1),
  portrait('crag-descent', 'crag', 555, 0, -1),
  portrait('skysnake-grid', 'skysnake', 129, 'ai-2', -1),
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
