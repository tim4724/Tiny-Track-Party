const { test, expect } = require('./helpers');

test('a covered Lite race defers geometry uploads until the next draw', async ({ page }) => {
  await page.goto('/?scenario=racing&track=driftwood&players=4&detail=lite&dpr=0.5');
  await page.waitForFunction(() => window.__scene?.cars.size >= 4 && window.__scene.sceneBuilt());
  const counts = await page.evaluate(() => {
    const display = window.__scene.display;
    // Keep the same four cars on screen. Exercise the renderer synchronously
    // so the stage cannot slip a visible frame into the covered interval.
    const dt = 1 / 60;
    display.frame(dt);
    let uploads = 0;
    const gl = WebGL2RenderingContext.prototype;
    const { bufferData, bufferSubData } = gl;
    gl.bufferData = function (...args) {
      if (ArrayBuffer.isView(args[1])) uploads++;
      return bufferData.apply(this, args);
    };
    gl.bufferSubData = function (...args) {
      uploads++;
      return bufferSubData.apply(this, args);
    };
    try {
      for (let i = 0; i < 60; i++) display.advance(dt);
      const covered = uploads;
      display.frame(dt);
      return { covered, resumed: uploads - covered };
    } finally {
      gl.bufferData = bufferData;
      gl.bufferSubData = bufferSubData;
    }
  });
  expect(counts.covered).toBe(0);
  expect(counts.resumed).toBeGreaterThan(0);
});

test('four cameras keep the same contact shadows as the unculled batch', async ({ page }) => {
  await page.goto('/?scenario=racing&track=gulch&players=4&detail=lite&dpr=0.5&seed=1234');
  await page.waitForFunction(() => window.__scene?.cars.size >= 4 && window.__scene.sceneBuilt());
  const result = await page.evaluate(() => {
    const d = window.__scene.display, gl = d.canvas.getContext('webgl2');
    // Keep the road and shadows alone. Freeze the same pack for all three
    // renders so the comparison catches a clipped car in any quadrant.
    const road = 0x04, decals = 0x100, solid = 0x4000000;
    const noCull = 0x20000000, noBlob = 0x40000;
    const render = (flags) => {
      d.debugFeatures(road | decals | solid | flags);
      d.frame(0);
      const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
      const rgba = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
      return rgba;
    };
    render(0);
    const all = render(noCull), trimmed = render(0), bare = render(noBlob);
    let shadow = 0, mismatch = 0;
    for (let i = 0; i < all.length; i += 4) {
      if (bare[i] - all[i] > 24) shadow++;
      if (Math.abs(all[i] - trimmed[i]) > 24) mismatch++;
    }
    return { shadow, mismatch };
  });
  expect(result.shadow).toBeGreaterThan(100);
  expect(result.mismatch).toBe(0);
});

test('Lite clips static batches per camera and restores their full ranges', async ({ page }) => {
  await page.goto('/?scenario=racing&track=driftwood&players=4&detail=lite&dpr=0.5&seed=1234');
  await page.waitForFunction(() => window.__scene?.cars.size >= 4 && window.__scene.sceneBuilt());
  const result = await page.evaluate(() => {
    const d = window.__scene.display, gl = d.canvas.getContext('webgl2');
    // Pin each form while comparing index spans. The far road has its
    // own buffer, while baked scenery shares one across both forms.
    const road = 0x04, terrain = 0x08, dressing = 0x10;
    const near = 0x1000000, far = 0x8000000, noCull = 0x20000000;
    const draws = { drawElements: gl.drawElements, drawElementsInstanced: gl.drawElementsInstanced };
    const render = (flags) => {
      const spans = [];
      for (const [name, draw] of Object.entries(draws)) {
        gl[name] = function (mode, count, type, offset, ...args) {
          if (count && type === gl.UNSIGNED_INT) {
            spans.push({ buffer: gl.getParameter(gl.ELEMENT_ARRAY_BUFFER_BINDING),
              start: offset, end: offset + 4 * count });
          }
          return draw.call(this, mode, count, type, offset, ...args);
        };
      }
      d.debugFeatures(flags);
      d.frame(0);
      const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
      const pixels = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      return { pixels, spans };
    };
    const check = (mask) => {
      render(mask);
      const clipped = render(mask), all = render(mask | noCull), again = render(mask);
      // A wholly missing draw could be Filament's own frustum culling.
      // Require a proper subrange of the same static index buffer.
      const shorter = clipped.spans.some((a) => all.spans.some((b) =>
        a.buffer === b.buffer && a.start >= b.start && a.end <= b.end
        && (a.start !== b.start || a.end !== b.end)));
      let changed = 0;
      for (let i = 0; i < all.pixels.length; i++) {
        if (Math.abs(all.pixels[i] - clipped.pixels[i]) > 1 ||
            Math.abs(all.pixels[i] - again.pixels[i]) > 1) changed++;
      }
      return { shorter, changed };
    };
    try {
      return {
        near: check(road | terrain | near),
        far: check(road | terrain | dressing | far),
      };
    } finally {
      Object.assign(gl, draws);
    }
  });
  expect(result.near).toEqual({ shorter: true, changed: 0 });
  expect(result.far).toEqual({ shorter: true, changed: 0 });
});
