// @ts-check
// The display answers only the TV shells read, held to what the web draws.
//
// The web keeps its own copies of the name tags' layout (Stage.js), the
// three-player panel (racePanels.js) and the cup shelf's mark (lobbySeats.js),
// and binds none of these exports: they are called here on the page's own
// module. Where the spare tile is and what the renderer does with a stage or a
// fill is compiled by no ctest (no SDK on CI's native legs), so for those this
// is the only check there is.
const { test, expect, openDisplay, joinController } = require('./helpers');

const racing = async (page, players, track) => {
  await page.goto(`/?scenario=racing&track=${track}&players=${players}`);
  await page.waitForFunction(() => window.__scene?.cars.size && window.__scene.sceneBuilt());
};

for (const players of [4, 2]) {
  test(`the placed name tags are the web's, ${players} players`, async ({ page }) => {
    await racing(page, players, 'tidepool');
    const seen = await page.evaluate(() => new Promise((resolve) => {
      const scene = window.__scene, m = scene.display.m;
      const max = 12, out = m._malloc(max * 7 * 4);
      const paint = scene._paintNameTags;
      const r = { frames: 0, tags: 0, slid: 0, faded: 0, left: 0, bad: [] };
      // Read both sides in the task that painted the frame.
      scene._paintNameTags = function (ids) {
        paint.call(this, ids);
        if (!ids.length) return;
        const cw = this.container.clientWidth, ch = this.container.clientHeight;
        const n = m._ttp_display_name_tags_placed(out, max);
        const got = m.HEAPF32.slice(out >> 2, (out >> 2) + n * 7);
        if (n !== this._tagsShown) r.bad.push(`frame ${r.frames}: ${n} tags, the web shows ${this._tagsShown}`);
        for (let i = 0; i < Math.min(n, this._tagsShown); i++) {
          const [, , x, y, scale, alpha, shift] = got.slice(i * 7);
          const { tag, badge } = this._tags[i];
          const [wx, wy] = tag.style.transform.match(/-?[\d.]+(?:e-?\d+)?/g).slice(1).map(Number);
          const slide = parseFloat(badge.style.translate) || 0;
          // The web rounds the slide to a pixel inside the scaled tag.
          if (Math.abs(wx - x * cw) > .5 || Math.abs(wy - y * ch) > .5 ||
              Math.abs(tag.style.opacity - alpha) > .01 || Math.abs(slide - shift * cw / scale) > .51) {
            r.bad.push(`frame ${r.frames} tag ${i}: ${[wx, wy, tag.style.opacity, slide]} against ${[x * cw, y * ch, alpha, shift * cw / scale]}`);
          }
          r.tags++;
          if (slide) r.slid++;
        }
        r.left += m._ttp_display_name_tags(out, max) - n;
        if (++r.frames === 120) { scene._paintNameTags = paint; resolve(r); }
      };
    }));
    expect(seen.bad).toEqual([]);
    // The pass did something: tags were drawn, and in a pack of rivals some slid
    // (one rival a cell has nobody to make room for).
    expect(seen.tags).toBeGreaterThan(0);
    if (players > 2) expect(seen.slid + seen.left).toBeGreaterThan(0);
  });
}

test('the three-player panel and its dots are the web\'s', async ({ page }) => {
  await racing(page, 3, 'ribbon');
  const seen = await page.evaluate(() => new Promise((resolve) => {
    const scene = window.__scene, m = scene.display.m;
    const out = m._malloc(64);
    const read = (n) => Array.from(m.HEAPF32.slice(out >> 2, (out >> 2) + n));
    const r = { ticks: 0, bad: [], cuts: 0 };
    // A fresh panel, so both sides start their dots on the same tick.
    let update = null;
    Object.defineProperty(scene, '_updateSpare', {
      configurable: true,
      get: () => update && (() => {
        update();
        if (r.ticks === 40) return;
        const panel = document.querySelector('.race-spare');
        const road = panel.querySelector('.track-map__road');
        const total = road.getTotalLength();
        const n = m._ttp_display_map_step(out, 3), got = read(12);
        const slots = scene.display.slotIds();
        if (n !== 3) r.bad.push(`tick ${r.ticks}: ${n} dots`);
        [...panel.querySelectorAll('.track-map__driver')].forEach((dot, i) => {
          const [slot, x, y, flags] = got.slice(i * 4);
          const along = parseFloat(dot.style.offsetDistance) / 100;
          const at = road.getPointAtLength((along - Math.floor(along)) * total);
          const cut = dot.style.transitionDuration === '0s';
          if (slots[slot] !== scene._order[i] || Math.hypot(at.x - x, at.y - y) > .75 || flags !== (cut ? 3 : 1)) {
            r.bad.push(`tick ${r.ticks} dot ${i}: ${[at.x, at.y, cut]} against ${[x, y, flags]}`);
          }
          if (cut) r.cuts++;
        });
        if (++r.ticks === 40) {
          const b = panel.getBoundingClientRect();
          r.web = [b.x, b.y, b.width, b.height];
          const rects = m._ttp_display_spare_rect(out, 1);
          const [x, y, w, h] = read(4);
          r.spare = rects === 1 && [x * innerWidth, y * innerHeight, w * innerWidth, h * innerHeight];
          resolve(r);
        }
      }),
      set: (fn) => { update = fn; }
    });
    scene._hudDirty = true;
  }));
  expect(seen.bad).toEqual([]);
  expect(seen.cuts).toBe(3);
  seen.web.forEach((v, i) => expect(Math.abs(seen.spare[i] - v)).toBeLessThan(.5));
});

// A copy of the canvas in a fresh frame of the standing moment, read as pixels.
// Every antialias path writes its own targets, so each is asked: off (Android TV),
// FXAA (the web) and MSAA cells (Apple TV). FXAA filters the finished canvas and
// reaches across any seam in it, by at most this many pixels (vpresent.mat); the
// other two must be exact.
const AA = [0, 1, 2];
const FXAA_REACH = 8;

test('the spare fill colours the free tile and nothing else', async ({ page }) => {
  await racing(page, 3, 'tidepool');
  const seen = await page.evaluate(({ modes, reach }) => {
    const scene = window.__scene, m = scene.display.m;
    const out = m._malloc(16);
    const shot = () => {
      const c = scene.snapshot();
      const data = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      return { w: c.width, h: c.height, data };
    };
    m._ttp_display_spare_rect(out, 1);
    const [x, y, w, h] = m.HEAPF32.slice(out >> 2, (out >> 2) + 4);
    // How far the tile is from `rgb` anywhere clear of the dividers, and whether
    // the cells changed at all.
    const worst = (s, rgb) => {
      let d = 0;
      for (let py = Math.ceil((y + .02) * s.h); py < (y + h) * s.h; py++) {
        for (let px = Math.ceil((x + .02) * s.w); px < (x + w) * s.w; px++) {
          for (let k = 0; k < 3; k++) d = Math.max(d, Math.abs(s.data[4 * (py * s.w + px) + k] - rgb[k]));
        }
      }
      return d;
    };
    const cells = (a, b, margin) => {
      let d = 0;
      for (let i = 0; i < a.data.length; i += 4) {
        const px = (i / 4) % a.w, py = Math.floor(i / 4 / a.w);
        if (px >= x * a.w - margin && py >= y * a.h - margin) continue;
        for (let k = 0; k < 3; k++) d = Math.max(d, Math.abs(a.data[i + k] - b.data[i + k]));
      }
      return d;
    };
    const result = modes.map((aa) => {
      m._ttp_display_antialias(aa);
      shot();
      const off = shot();
      m._ttp_display_spare_fill(0xf4f8ff);
      const on = shot();
      m._ttp_display_spare_fill(0);
      const again = shot();
      return { black: worst(off, [0, 0, 0]), filled: worst(on, [0xf4, 0xf8, 0xff]),
               back: worst(again, [0, 0, 0]), cells: cells(off, on, aa === 1 ? reach : 0) };
    });
    m._ttp_display_antialias(1);
    return result;
  }, { modes: AA, reach: FXAA_REACH });
  for (const r of seen) {
    expect(r.black).toBe(0);
    expect(r.filled).toBeLessThanOrEqual(2);
    expect(r.back).toBe(0);
    expect(r.cells).toBeLessThanOrEqual(2);
  }
});

test('the stage is a window for the lobby and nothing to a race', async ({ page }) => {
  await racing(page, 4, 'tidepool');
  const rects = await page.evaluate(() => {
    const scene = window.__scene, m = scene.display.m;
    const before = Array.from(scene.display.cellRects(4));
    m._ttp_display_stage(.24, 0, .76, .76);
    const c = scene.snapshot();
    const px = c.getContext('2d').getImageData(0, 0, 2, 2).data;
    return { before, after: Array.from(scene.display.cellRects(4)), corner: px[0] + px[1] + px[2] };
  });
  expect(rects.before).toHaveLength(32);
  expect(rects.after).toEqual(rects.before);
  expect(rects.corner).toBeGreaterThan(0);   // cell 0 still starts at the corner

  await page.goto('/?scenario=lobby&players=4');
  await page.waitForFunction(() => window.__lobbyDemo?.active && window.__scene.sceneBuilt(), null, { timeout: 30000 });
  const seen = await page.evaluate(({ modes, reach }) => {
    const scene = window.__scene, m = scene.display.m;
    // The picture, shrunk to a thumbnail, of one part of a shot.
    const thumb = (c, x, y, w, h) => {
      const t = document.createElement('canvas');
      t.width = 48; t.height = 27;
      const ctx = t.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(c, x, y, w, h, 0, 0, 48, 27);
      return ctx.getImageData(0, 0, 48, 27).data;
    };
    const black = (c, x, y, w, h) => {
      const d = c.getContext('2d').getImageData(x, y, w, h).data;
      let lit = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2]) lit++;
      return 1 - lit / (d.length / 4);
    };
    return modes.map((aa) => {
      m._ttp_display_antialias(aa);
      m._ttp_display_stage(0, 0, 1, 1);
      scene.snapshot();
      const full = scene.snapshot();
      m._ttp_display_stage(.24, 0, .76, .76);
      const cut = scene.snapshot();
      const W = cut.width, H = cut.height;
      const x = Math.floor(.24 * W), h = Math.ceil(.76 * H);
      const a = thumb(full, 0, 0, W, H), b = thumb(cut, x, 0, W - x, h);
      let diff = 0;
      for (let i = 0; i < a.length; i++) if (i % 4 < 3) diff += Math.abs(a[i] - b[i]);
      const off = aa === 1 ? reach : 0;
      return { wholeBlack: black(full, 0, 0, W, H), left: black(cut, 0, 0, x - off, H), under: black(cut, 0, h + off, W, H - h - off),
               edge: black(cut, x, 0, W - x, h), diff: diff / (48 * 27 * 3) };
    });
  }, { modes: AA, reach: FXAA_REACH });
  for (const s of seen) {
    expect(s.wholeBlack).toBeLessThan(.01);
    expect(s.left).toBe(1);
    expect(s.under).toBe(1);
    expect(s.edge).toBeLessThan(.01);
    expect(s.diff).toBeLessThan(8);   // the same picture, smaller
  }
});

test('the shelf mark is the row and subtitle the web shows', async ({ page, browser }) => {
  const code = await openDisplay(page);
  const both = () => page.evaluate(() => {
    const read = window.__scene.display.m.cwrap('ttp_ui_shelf_mark_room_json', 'string', ['number', 'string']);
    const rows = [...document.querySelectorAll('.cup-shelf__row')];
    const row = rows.find((r) => r.hasAttribute('aria-current'));
    const sub = rows.map((r) => r.querySelector('.cup-shelf__track')).find((s) => s.checkVisibility() && s.textContent);
    return {
      web: { current: row?.dataset.cup ?? null, subtitle: sub?.textContent ?? null },
      engine: JSON.parse(read(window.__net.flow.handle, window.__scene.track?.trackId ?? null))
    };
  });
  const matches = async (want) => {
    await expect.poll(async () => (await both()).web, { timeout: 20000 }).toEqual(want);
    await expect.poll(async () => (await both()).engine).toEqual(want);
  };
  await matches({ current: null, subtitle: null });

  const host = await joinController(browser, code, 'Mia');
  const pick = (mode) => host.evaluate((p) => window.__net.send('select_mode', p), mode);
  await pick({ mode: 'track', trackId: 'cove' });
  await matches({ current: 'beach', subtitle: 'Cove' });
  await pick({ mode: 'cup', cupId: 'canyon' });
  await expect.poll(async () => (await both()).web.current, { timeout: 20000 }).toBe('canyon');
  // The cup's subtitle follows the camera, so both sides are read in one task.
  await expect.poll(async () => { const b = await both(); return !!b.web.subtitle && b.web.subtitle === b.engine.subtitle; },
    { timeout: 20000 }).toBe(true);
  expect((await both()).engine.current).toBe('canyon');
  for (const mode of [{ mode: 'tour' }, { mode: 'random', randomRaces: 4 }, { mode: 'random', randomRaces: 0 }]) {
    // Through a cup each time, so the empty answer is this pick's own.
    await pick({ mode: 'cup', cupId: 'beach' });
    await expect.poll(async () => (await both()).web.current).toBe('beach');
    await pick(mode);
    await matches({ current: null, subtitle: null });
  }
});
