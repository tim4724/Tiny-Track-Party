/* global window, document, Image, Path2D, getComputedStyle */
// The same wordmark and Bolt model as the Pit Pass UI. Paint each output
// at its native resolution, with separate compositing layers for TV launchers.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { ROOT, launchBrowser, servePages } from './capture.mjs';

const assets = join(ROOT, 'public/assets');

export async function bakeBrand(outputs) {
  const server = await servePages({
    '/marks.html': '<!doctype html><link rel="stylesheet" href="/shared/theme.css">' +
      '<body class="pit-pass"><div class="wordmark"></div></body>'
  });
  let b;
  try {
    b = await launchBrowser({ realUser: false });
    const page = await b.page();
    await page.goto(`http://127.0.0.1:${server.port}/marks.html`);
    await page.evaluate(async launcher => {
      async function load(url) {
        const image = new Image();
        image.src = url;
        await image.decode();
        return image;
      }
      const style = getComputedStyle(document.querySelector('.wordmark'));
      const [w, h] = style.aspectRatio.split('/').map(Number);
      const tilt = parseFloat(style.rotate);
      if (!(w && h && Number.isFinite(tilt))) throw new Error('Missing Pit Pass wordmark style');
      window.art = {
        logo: await load(style.backgroundImage.match(/url\("([^"]+)"\)/)[1]),
        tilt: tilt * Math.PI / 180, ratio: h / w,
        paper: style.getPropertyValue('--paper').trim()
      };
      if (launcher) {
        window.art.bolt = await load('/assets/pit-pass/vehicle-lemans-right.webp');
        window.art.coast = await load('/assets/artwork/cove-sprint.jpg');
      }
    }, outputs.some(([, , , kind]) => ['icon', 'adaptive', 'tv', 'favicon', 'cover'].includes(kind)));
    for (const [file, width, height, kind, layer] of outputs) {
      await page.setViewportSize({ width, height });
      const pixels = await page.evaluate(draw, { width, height, kind, layer, jpeg: file.endsWith('.jpg') });
      const path = join(assets, file);
      await mkdir(dirname(path), { recursive: true });
      // Chromium screenshots produce true RGB PNGs for opaque platform assets.
      await writeFile(path, pixels ? Buffer.from(pixels, 'base64') : await page.screenshot());
      console.log(file, width, height);
    }
  } finally {
    server.close();
    await b?.close();
  }
}

function draw({ width, height, kind, layer, jpeg }) {
  const { logo, bolt, coast } = window.art;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const alpha = layer === 'front' || layer === 'middle' || ['wordmark', 'splash', 'favicon'].includes(kind);
  const c = canvas.getContext('2d', { alpha });
  c.imageSmoothingQuality = 'high';
  function rect(x, y, w, h, color, radius = 0) {
    c.fillStyle = color;
    c.beginPath();
    c.roundRect(x, y, w, h, radius);
    c.fill();
  }
  function shape(color, path) {
    c.fillStyle = color;
    c.fill(new Path2D(path));
  }
  function mark(x, y, w, sticker = false) {
    const h = w * window.art.ratio;
    c.save();
    c.translate(x, y);
    c.rotate(window.art.tilt);
    if (sticker) {
      const plate = [-w * .54, -h * .62, w * 1.08, h * 1.24];
      c.shadowColor = '#10244355';
      c.shadowOffsetY = w * .015;
      c.shadowBlur = w * .022;
      rect(...plate, '#fff', w * .046);
      c.shadowColor = 'transparent';
    }
    c.drawImage(logo, -w / 2, -h / 2, w, h);
    c.restore();
  }

  if (kind === 'cover') {
    // The full race capture bleeds past the shorter link preview crop.
    c.drawImage(coast, 0, (height - width * 9 / 16) / 2, width, width * 9 / 16);
    mark(width * .235, height * .225, width * .334, true);
  } else if (kind === 'launch') {
    rect(0, 0, width, height, window.art.paper);
    mark(width / 2, height / 2, width * .426);
  } else if (kind === 'splash' || kind === 'wordmark') {
    mark(width / 2, height / 2, width * (kind === 'splash' ? .56 : .966));
  } else {
    const tv = kind === 'tv';
    const adaptive = kind === 'adaptive';
    const mini = kind === 'favicon';
    if (mini) {
      c.beginPath();
      c.roundRect(0, 0, width, height, 7);
      c.clip();
    }
    c.translate(width / 2, height / 2);
    // Android crops the central 72 of 108 dp, then applies its home-screen mask.
    const unit = height / 1000 * (adaptive ? .615 : 1);
    c.scale(unit, unit);
    if (!layer || layer === 'back') {
      rect(-1100, -1000, 2200, 2000, '#4edafa');
      shape('#16b9f4', 'M-1100 -185 L1100 -790 V1000 H-1100Z');
      shape('#008bee', 'M-1100 78 L1100 -590 V1000 H-1100Z');
      shape('#c9f9ff', 'M-1100 90 L915 -442 L-1100 205Z');
      shape('#fff', 'M-1100 -97 L-35 -266 L-1100 12Z');
      shape('#fff', 'M-1100 268 L1100 -205 V1100 H-1100Z');
      shape('#344678', 'M-1100 313 L1100 -160 V1100 H-1100Z');
      shape('#24345d', 'M-1100 520 L1100 -71 V1100 H-1100Z');
      shape('#fff', 'M-1100 820 L970 72 L-1100 976Z');
      shape('#ffbf14', 'M-1100 1050 L1010 128 L-1100 1240Z');
    }
    // The TV moves the boost trail and shadow at a different depth from Bolt.
    if (!layer || layer === 'middle' || adaptive && layer === 'front') {
      shape('#111d40', 'M-352 201 Q-482 141 -346 107 L204 65 Q275 58 348 101 L424 145 Q470 184 384 209 L97 274 Q42 286 -52 264Z');
      shape('#ffaf0b', 'M-1100 198 L-258 27 L-232 119 L-1100 428Z');
      shape('#fff693', 'M-1100 249 L-256 58 L-242 91Z');
      shape('#fff', 'M-1100 453 L-271 151 L-1100 541Z');
    }
    if (!layer || layer === 'front') {
      c.rotate(-.16);
      const w = tv ? 1270 : mini ? 1150 : adaptive ? 962 : 1060;
      c.drawImage(bolt, -w * .5, -w * .369, w, w * bolt.naturalHeight / bolt.naturalWidth);
    }
  }
  if (!alpha && !jpeg) {
    canvas.style.cssText = 'position:fixed;inset:0';
    document.body.replaceChildren(canvas);
    return null;
  }
  return canvas.toDataURL(jpeg ? 'image/jpeg' : 'image/png', .94).split(',')[1];
}
