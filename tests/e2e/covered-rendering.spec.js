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
