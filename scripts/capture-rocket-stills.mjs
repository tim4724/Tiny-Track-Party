// Bake the rocket lab's stills from the same procedural models the game draws.
// Run with node scripts/capture-rocket-stills.mjs after changing a rocket model.
/* global window, requestAnimationFrame */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ROOT, displayURL, encode, hideChrome, launchBrowser, serveApp } from './lib/capture.mjs';

const width = 480;
const height = 300;
const out = path.join(ROOT, 'public/assets/rockets');
const server = await serveApp();
let chrome;
try {
  chrome = await launchBrowser();
  const page = await chrome.page({ viewport: { width, height } });
  await page.goto(displayURL(server.port, { scenario: 'assets' }));
  await page.waitForFunction(() => window.__showroom);
  await hideChrome(page);
  await page.addStyleTag({ content: '.cam-hint { display: none !important; }' });
  await mkdir(out, { recursive: true });

  for (const variant of [0, 1, 2, 3, 4, 9]) {
    await page.evaluate(async (variant) => {
      const scene = window.__scene;
      const items = 1 << window.__biomes.showcaseInventory().categories.indexOf('items');
      scene.modelVariant('rocket', variant);
      await window.__showroom.filter(items);
      const { x, z } = window.__biomes.showcaseInventory(items).rocket;
      const y = scene.display.groundY(x, z);
      const cam = scene.enableUserCamera();
      // One look and lens for every model, so silhouette and size stay comparable.
      const dx = 0.78, dy = -0.46, dz = -0.43;
      cam.eye = { x: x - dx, y: y + 0.24 - dy, z: z - dz };
      cam.yaw = Math.atan2(dx, dz);
      cam.pitch = Math.asin(dy / Math.hypot(dx, dy, dz));
      scene.display.lookFov(41);
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }, variant);
    const png = await page.screenshot();
    const webp = await encode(page, png, { width, height, type: 'image/webp', quality: 0.92 });
    await writeFile(path.join(out, `${variant}.webp`), webp);
  }
} finally {
  if (chrome) await chrome.close();
  server.close();
}
