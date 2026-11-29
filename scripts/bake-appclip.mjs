import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { APP_CLIP_BANNER as banner } from '../public/shared/artworkManifest.js';
import { CANDIDATES } from './artwork-scenes.mjs';
import { captureArtwork } from './lib/artwork-capture.mjs';
import { encode, launchBrowser, ROOT, serveApp } from './lib/capture.mjs';

const scene = CANDIDATES.find((candidate) => candidate.id === banner.scene);
assert.ok(scene, `Unknown App Clip scene: ${banner.scene}`);
const scale = 2;
const width = banner.w / scale;
const height = banner.h / scale;
const renderer = join(ROOT, 'native/build/web-app-clip');
const output = join(ROOT, 'public/assets', banner.file);

execFileSync(join(ROOT, 'native/scripts/build-runtime-web.sh'), ['--app-clip-capture'], {
  stdio: 'inherit'
});

const server = await serveApp();
let browser;
try {
  browser = await launchBrowser({ fixedFrames: true });
  const page = await browser.page({ viewport: { width, height }, deviceScaleFactor: scale });
  await page.route(/\/engine\/native\/ttp_runtime\.(mjs|wasm)(?:\?|$)/, (route) => {
    const filename = new URL(route.request().url()).pathname.split('/').pop();
    const contentType = filename.endsWith('.wasm') ? 'application/wasm' : 'text/javascript';
    return route.fulfill({ path: join(renderer, filename), contentType });
  });
  const { png, frame } = await captureArtwork(page, server.port, scene, scale);
  const { panels, hud } = await page.evaluate(() => {
    const scene = globalThis.__scene;
    return {
      panels: scene._cellRects(4).map(({ x, y, w, h }) => [x, y, w, h]),
      hud: scene.showHud
    };
  });
  const halfWidth = width / 2;
  const halfHeight = height / 2;
  assert.deepEqual(panels, [
    [0, 0, halfWidth, halfHeight],
    [halfWidth, 0, halfWidth, halfHeight],
    [0, halfHeight, halfWidth, halfHeight],
    [halfWidth, halfHeight, halfWidth, halfHeight]
  ], 'The split-screen grid must fill the App Clip image');
  assert.ok(hud, 'The App Clip capture must show the race HUD');

  const jpeg = await encode(page, png, { width: banner.w, height: banner.h, quality: 0.92 });
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, jpeg);
  console.log(`${output} · frame ${frame} · ${banner.w}×${banner.h}`);
} finally {
  try {
    await browser?.close();
  } finally {
    server.close();
  }
}
