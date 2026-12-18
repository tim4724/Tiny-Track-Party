// npm run bake:icon. Render the race at a fixed simulation step and take all
// passes before moving the camera. No dependency on an artist's local gallery.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { prepareArtwork } from './lib/artwork-capture.mjs';
import { ROOT, launchBrowser, serveApp, servePages } from './lib/capture.mjs';

const glacier = { track: 'glacier', frame: 1370, eye: [1.2, 1.15, 0.405], aim: [0, 0, 0.175], fov: 36 };
const pines = { track: 'flurry', frame: 782, eye: [2.5, 1.2, 0.51], aim: [0, 0, 0.14], fov: 16.644248191126024 };
const village = { track: 'flurry', frame: 3555, eye: [1.012, 0.98, 0.275], aim: [-0.219, 0.163, 0.34], fov: 43 };

async function freeze(page, port, { track, frame }) {
  const params = { track, players: 1, seed: 1, hud: 0, detail: 'full' };
  await prepareArtwork(page, port, { key: 'racing', params, moment: { frame } }, 2);
}

// Follow the buggy's forward and up vectors. Lateral offsets stay horizontal.
// The road decals include the contact shadow.
async function shot(page, camera, pass = 'full') {
  await page.evaluate(async ({ camera, pass }) => {
    const { FEAT, DEBUG } = await import('/display/render/Display.js');
    const d = window.__scene.display;
    const car = window.__engine.getSnapshot().cars.find(c => c.id === 'ai-1');
    const { pos, forward, up } = car.pose;
    const world = ([along, right, rise]) => ({
      x: pos.x + forward.x * along - forward.z * right + up.x * rise,
      y: pos.y + forward.y * along + up.y * rise,
      z: pos.z + forward.z * along + forward.x * right + up.z * rise
    });
    const road = FEAT.ALL & ~FEAT.CARS;
    const masks = { full: FEAT.ALL, shadow: road, track: road | DEBUG.NO_DECAL_BLOB };
    d.debugFeatures(masks[pass]);
    d.cellLook(0, world(camera.eye), world(camera.aim), camera.fov);
    if (!d.repaint()) throw new Error('Launcher capture failed: ' + pass);
  }, { camera, pass });
  return page.screenshot();
}

// Difference the registered passes at 4K. On tvOS the shadow and car move
// independently. Android combines them into one foreground.
async function render(page, image, [x, y, w, h], width, height, { under, radius = 0, trimBoost = false } = {}) {
  await page.setViewportSize({ width, height });
  await page.evaluate(async ({ src, base, x, y, w, h, width, height, radius, trimBoost }) => {
    async function read(data) {
      const img = new Image();
      img.src = 'data:image/png;base64,' + data;
      await img.decode();
      const ctx = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, -x, -y);
      return ctx;
    }
    const source = await read(src);
    if (base) {
      const layer = source.getImageData(0, 0, w, h);
      const pixels = layer.data;
      const below = (await read(base)).getImageData(0, 0, w, h).data;
      let changed = 0;
      // The translucent boost streak behind the rear tire tints the road
      // stripe. Ignore that faint lead-in on each row up to the solid car.
      // Below the axle, keep the full penumbra of the contact shadow.
      let beforeCar = false;
      for (let i = 0; i < pixels.length; i += 4) {
        if (trimBoost && i % (4 * w) === 0) beforeCar = i < 4 * w * (h / 2);
        const diff = Math.max(Math.abs(pixels[i] - below[i]),
          Math.abs(pixels[i + 1] - below[i + 1]), Math.abs(pixels[i + 2] - below[i + 2]));
        if (diff > 24) beforeCar = false;
        if (diff <= 1 || beforeCar) pixels[i + 3] = 0;
        else changed++;
      }
      if (changed < w * h * 0.01 || changed > w * h * 0.6) throw new Error('Check launcher layer alignment');
      source.putImageData(layer, 0, 0);
    }
    const canvas = document.querySelector('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (radius) {
      ctx.roundRect(0, 0, width, height, radius);
      ctx.clip();
    }
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source.canvas, 0, 0, width, height);
  }, { src: image.toString('base64'), base: under?.toString('base64'), x, y, w, h, width, height, radius, trimBoost });
  return page.screenshot({ omitBackground: Boolean(under || radius) });
}

async function icons(game, page, files) {
  await page.setContent('<style>body{margin:0}canvas{display:block}</style><canvas></canvas>');
  const full = await shot(game, glacier);
  const square = [925, 0, 2160, 2160];
  for (const [size, file] of [[1024, 'brand/icon-1024.png'], [512, 'brand/icon.png'],
    [180, 'icon/apple-touch-icon.png'], [32, 'icon/favicon-32.png']]) {
    files.set(file, await render(page, full, square, size, size, { radius: size === 32 ? 7 : 0 }));
  }

  // Android exposes the central 72 of 108 dp. Pull the camera back to keep
  // the wheels inside the 66 dp safe circle and fill the extra space with snow.
  const adaptive = { ...glacier, fov: 53 };
  const back = await shot(game, adaptive, 'track');
  const front = await shot(game, adaptive);
  const crop = [900, 0, 2160, 2160];
  files.set('brand/icon-adaptive-back.png', await render(page, back, crop, 432, 432));
  files.set('brand/icon-adaptive-fore.png', await render(page, front, crop, 432, 432, { under: back, trimBoost: true }));
}

// Apple TV uses the title-free O4e framing. Center the car's silhouette
// in the 5:3 tile, leaving space for the layers to move on focus.
async function tvIcons(game, page, files) {
  const full = await shot(game, pines);
  const shadow = await shot(game, pines, 'shadow');
  const track = await shot(game, pines, 'track');
  const crop = [523, 83, 3000, 1800];
  const layers = [['back', track], ['middle', shadow, track], ['front', full, shadow]];
  for (const [width, prefix, suffix] of [[400, 'icon', ''], [800, 'icon', '@2x'], [1280, 'icon-store', '']]) {
    for (const [name, image, under] of layers) {
      const file = 'brand/tv/' + prefix + '-' + name + suffix + '.png';
      files.set(file, await render(page, image, crop, width, width * 3 / 5, { under }));
    }
  }
}

async function banner(game, browser, files) {
  const image = await shot(game, village);
  const wordmark = (cls) => `<div class="${cls}"><span>TINY TRACK</span><span class="l2">PARTY!</span></div>`;
  const tile = `<!doctype html>
    <link rel="stylesheet" href="/shared/theme.css">
    <style>
      body { margin: 0; }
      img { position: absolute; inset: 0; width: 100%; height: 100%; }
      .wordmark { position: absolute; top: 38px; left: 57px; width: 550px; font-size: ${550 / 5.73}px; white-space: nowrap; }
      /* Flurry's sunset is close to the red of PARTY!, so the title gets a white
         edge. A copy behind it draws the edge: a stroke on the title itself
         would eat into its letters. */
      .edge, .edge .l2 { color: #fff; -webkit-text-stroke: 18px #fff; }
    </style>
    <img src="data:image/png;base64,${image.toString('base64')}" alt="">
    ${wordmark('wordmark edge')}${wordmark('wordmark')}`;
  const server = await servePages({ '/tile.html': tile });
  try {
    // Both outputs use the original 4K frame. Rasterize the title at each
    // target density and keep the social crop centered on the same layout.
    const viewport = { width: 1280, height: 720 };
    for (const [file, width, options] of [
      ['brand/banner.png', 1280, {}],
      ['brand/web/share.jpg', 2400, {
        type: 'jpeg', quality: 93, clip: { x: 0, y: 24, width: 1280, height: 672 }
      }]
    ]) {
      const page = await browser.page({ viewport, deviceScaleFactor: width / viewport.width });
      await page.goto('http://127.0.0.1:' + server.port + '/tile.html');
      await page.evaluate(async () => {
        await document.images[0].decode();
        if (!(await document.fonts.load('700 96px Fredoka')).length) throw new Error('Missing Fredoka');
      });
      files.set(file, await page.screenshot(options));
      await page.close();
    }
  } finally {
    server.close();
  }
}

const files = new Map();
const server = await serveApp();
let browser;
try {
  browser = await launchBrowser({ fixedFrames: true });
  const game = await browser.page({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 2 });
  const page = await browser.page();
  await freeze(game, server.port, glacier);
  await icons(game, page, files);
  await freeze(game, server.port, village);
  await banner(game, browser, files);
  await freeze(game, server.port, pines);
  await tvIcons(game, page, files);
} finally {
  server.close();
  await browser?.close();
}
for (const [file, bytes] of files) {
  const output = join(ROOT, 'public/assets', file);
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, bytes);
  console.log(file, bytes.length);
}
