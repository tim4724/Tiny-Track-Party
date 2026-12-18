/* global window, document, Image, Path2D, getComputedStyle */
// The same wordmark and Bolt model as the Pit Pass UI. Paint each output
// at its native resolution, with separate compositing layers for TV launchers.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { ROOT, launchBrowser, servePages } from './capture.mjs';

const assets = join(ROOT, 'public/assets');
const portraits = join(ROOT, 'scripts/ui-pass/launcher');

export async function bakeBrand(outputs) {
  const server = await servePages({
    '/marks.html': '<!doctype html><link rel="stylesheet" href="/shared/theme.css">' +
      '<body class="pit-pass"><div class="wordmark"></div></body>'
  });
  let b;
  try {
    b = await launchBrowser({ realUser: false });
    const page = await b.page();
    // Only the finished icons ship. Serve the Blender portraits for this bake.
    for (const car of ['vehicle-lemans', 'vehicle-stock']) {
      await page.route(`**/launcher/${car}.webp`, route =>
        route.fulfill({ path: join(portraits, car + '.webp') }));
    }
    await page.goto(`http://127.0.0.1:${server.port}/marks.html`);
    await page.evaluate(async kinds => {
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
      if (kinds.some(kind => ['icon', 'adaptive', 'tv', 'favicon', 'banner'].includes(kind))) {
        window.art.bolt = await load('/launcher/vehicle-lemans.webp');
      }
      if (kinds.includes('tv') || kinds.includes('banner')) window.art.stock = await load('/launcher/vehicle-stock.webp');
      if (kinds.includes('cover')) window.art.coast = await load('/assets/artwork/cove-sprint.jpg');
    }, outputs.map(([, , , kind]) => kind));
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
  const { logo, bolt, stock, coast } = window.art;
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

  // Snow Drift uses two compositions in a 1000-unit-high drawing space.
  // Paint at master resolution even for the favicon, then filter down once.
  function snowDrift() {
    const tv = kind === 'tv';
    const wide = tv || kind === 'banner';
    const adaptive = kind === 'adaptive';
    const scene = document.createElement('canvas');
    scene.height = wide ? 1440 : 1536;
    scene.width = Math.round(scene.height * width / height);
    const ctx = scene.getContext('2d', { alpha });
    ctx.imageSmoothingQuality = 'high';
    const scale = scene.height / 1000;
    ctx.scale(scale, scale);
    // Centre the 16:9 illustration in Apple's 5:3 frame. Android shows
    // the middle 72 of 108 dp, with extra scenery for launcher motion.
    if (tv) ctx.translate(-1000 / 18, 0);
    if (adaptive) {
      ctx.translate(500 / 3, 500 / 3);
      ctx.scale(2 / 3, 2 / 3);
    }

    function path(color, d) {
      ctx.fillStyle = color;
      ctx.fill(new Path2D(d));
    }
    function ellipse(color, x, y, rx, ry = rx, tilt = 0) {
      ctx.beginPath();
      ctx.ellipse(x, y, rx, ry, tilt, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
    }
    function tree(x, y, size) {
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(size / 100, size / 100);
      ctx.fillStyle = '#9e5d38';
      ctx.fillRect(-6, -30, 12, 30);
      for (const [k, h] of [[1, -13], [.82, -40], [.63, -65]]) {
        ctx.save();
        ctx.translate(0, h);
        ctx.scale(k, k);
        path('#006157', 'M-50 -9L0 -90L50 -9L30 0H-28Z');
        path('#079677', 'M-50 -9L0 -90L30 -8Z');
        path('#cdeafc', 'M-41 -25L0 -90L41 -25L25 -21H-23Z');
        path('#fff', 'M-41 -25L0 -90L19 -24Z');
        ctx.restore();
      }
      ctx.restore();
    }
    function car(image, x, y, w, degrees) {
      const h = w * image.naturalHeight / image.naturalWidth;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(degrees * Math.PI / 180);
      ctx.filter = 'saturate(127%) contrast(106%)';
      ctx.drawImage(image, -w / 2, -h / 2, w, h);
      ctx.restore();
    }
    function squareCourse() {
      ellipse('#ffdf71', 695, 154, 96);
      path('#bddeff', 'M-300 161 L-8 255 L174 56 L357 248 L530 109 L828 378 L1000 134 L1300 355 V1300H-300Z');
      path('#f9fdff', 'M-8 255L174 56L109 219L74 204L19 263ZM357 248L530 109L485 257L461 225L397 275Z');
      path('#e6f4ff', 'M-300 427L0 398 Q500 350 1000 235L1300 166V1300H-300Z');
      tree(953, 318, 176);
      tree(397, 365, 136);
      tree(66, 452, 213);
      tree(217, 425, 126);
      path('#fff', 'M-300 536L0 493 Q800 379 1000 301L1300 184V1300H-300Z');
      path('#99cbf5', 'M-300 757L0 606Q356 427 1020 396L1300 383V710H1020Q890 710 0 1240L-300 1419Z');
      path('#c5e3fc', 'M-300 785L0 627Q356 439 1020 398L1300 381V539L1020 599Q530 704 0 1130L-300 1371Z');
      path('#f7fcff', 'M-300 861L0 728Q570 476 1040 440L1300 420V472L1000 542Q492 663 0 1039L-300 1268Z');
    }
    function wideCourse() {
      ellipse('#ffdf71', 1127, 130, 91);
      path('#bddeff', 'M0 245L160 123L405 260L667 37L816 174L945 85L1260 322L1504 53L1656 221L1800 137V1000H0Z');
      path('#f9fdff', 'M0 245L160 123L111 223L77 210ZM405 260L667 37L608 211L565 166ZM816 174L945 85L922 175L896 157ZM1260 322L1504 53L1442 225L1407 195Z');
      path('#e6f4ff', 'M0 370 Q600 392 1150 314L1780 244V1000H0Z');
      tree(1762, 284, 156);
      tree(1574, 282, 133);
      tree(1340, 363, 171);
      tree(1469, 332, 75);
      if (tv) {
        // The text-free Apple TV stack has a grove in place of the title.
        tree(265, 462, 240);
        tree(467, 435, 148);
        tree(618, 395, 96);
      } else {
        path('#f5fcff', 'M0 115Q280 51 611 168Q755 223 954 331L1136 489L0 810Z');
        path('#fff', 'M0 165Q228 91 518 172Q682 201 912 392L990 544L0 842Z');
      }
      path('#e5f4ff', 'M0 449Q186 506 359 549L551 605L0 796Z');
      tree(49, 701, 171);
      tree(207, 675, 94);
      tree(319, 641, 84);
      path('#fff', 'M0 737 Q540 465 1780 307V1000H0Z');
      path('#99cbf5', 'M0 786Q499 478 1800 363V873Q545 801 15 1230H0Z');
      path('#c5e3fc', 'M0 840Q581 478 1800 368V747Q725 731 101 1172H0Z');
      path('#f7fcff', 'M0 987Q740 487 1800 432L1800 632Q727 625 202 1082H0Z');
      path('#eaf8ff', 'M843 1020Q1366 754 1800 704V1020Z');
      path('#fff', 'M1022 1020Q1401 793 1800 760V1020Z');
    }

    if (!layer || layer === 'back') {
      ctx.fillStyle = '#73d9ff';
      ctx.fillRect(-300, -300, 2400, 1700);
      if (wide) wideCourse();
      else squareCourse();
    }
    const middle = !layer || layer === 'middle' || adaptive && layer === 'front';
    const front = !layer || layer === 'front';
    if (middle) {
      if (wide) {
        // Leave the second car room to move under the tvOS focus zoom.
        const chaseX = tv ? 1460 : 1525;
        ellipse('#69abe0', chaseX - 2, tv ? 535 : 557, tv ? 135 : 167, 36, -.18);
        car(stock, chaseX, 449, tv ? 298 : 368, -10);
        ellipse('#69abe0', 856, 827, 335, 69, -.19);
      } else {
        ellipse('#69abe0', 488, 812, 325, 69, -.19);
      }
    }
    if (front) car(bolt, wide ? 865 : 500, 586, adaptive ? 790 : 846, -13);
    if (middle) {
      const snow = wide ? [
        [1350, 645, 43], [1313, 574, 19], [1356, 554, 10], [1391, 613, 18], [1414, 649, 34],
        [1453, 604, 10], [1371, 709, 12], [1301, 707, 26], [1261, 723, 15], [1226, 751, 8],
        [1708, 496, 24], [1750, 471, 31], [1760, 523, 53], [1665, 548, 11], [1721, 577, 18],
        [1615, 581, 7], [82, 865, 46], [9, 813, 77], [36, 890, 15], [139, 849, 11],
        [407, 732, 13], [320, 865, 9], [443, 79, 14], [551, 103, 7], [885, 86, 11],
        [1249, 35, 7], [1579, 141, 10], [1631, 71, 7], [502, 530, 7], [177, 55, 7]
      ] : [
        [943, 644, 89], [998, 519, 69], [915, 567, 25], [997, 689, 97], [914, 725, 51],
        [870, 709, 23], [900, 786, 14], [858, 773, 10], [802, 826, 16], [782, 859, 7],
        [79, 867, 32], [44, 825, 47], [96, 919, 16], [118, 859, 11], [48, 645, 12],
        [942, 398, 21], [910, 461, 11], [129, 527, 12], [332, 108, 14], [409, 164, 9],
        [796, 65, 8], [209, 244, 10], [95, 165, 11]
      ];
      for (const [x, y, r] of snow) ellipse('#fff', x, y, r);
    }
    if (kind === 'banner') {
      ctx.translate(356, 331);
      ctx.rotate(window.art.tilt);
      const h = 590 * window.art.ratio;
      ctx.drawImage(logo, -295, -h / 2, 590, h);
    }
    if (kind === 'favicon') {
      c.beginPath();
      c.roundRect(0, 0, width, height, 7);
      c.clip();
    }
    c.drawImage(scene, 0, 0, width, height);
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
    snowDrift();
  }
  if (!alpha && !jpeg) {
    canvas.style.cssText = 'position:fixed;inset:0';
    document.body.replaceChildren(canvas);
    return null;
  }
  return canvas.toDataURL(jpeg ? 'image/jpeg' : 'image/png', .94).split(',')[1];
}
