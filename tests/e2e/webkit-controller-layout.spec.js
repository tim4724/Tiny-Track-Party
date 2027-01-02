// @ts-check
// The one spec that runs on WEBKIT, and the reason it exists is that the rest
// of the suite cannot see this class of defect at all.
//
// Every other spec runs on Chromium (playwright.config.js declares no
// projects), and the phone's real audience is iOS Safari — where the car
// picker's render was broken outright for as long as it had shipped: the
// render is an ASPECT-RATIO BOX asked to derive its size from a box it does not
// own, and WebKit resolves that differently from Chromium. On the old hero card
// it was a percentage height inside an intrinsic grid track, and Safari sized
// the column from the title text instead, so the bars took the rest of the card
// and the car hung outside it. The card is gone; the shape is not. Every car
// tile now sizes its render from its view box's two axes at once, which is the
// same question asked a second way.
//
// The RATIO assertion below is the load-bearing one, and it is not academic on
// either engine: sizing from a height with a max-width cap does not letterbox,
// it keeps the height, takes the capped width and quietly stops being 5:4 —
// which the still inside it survives (object-fit: contain) and the turntable,
// a percentage-sized background, does not. That is a distorted spinning car on
// any tile taller than 5:4 is wide.
//
// So this gates GEOMETRY, not dressing — what the tile is, in the engine that
// got it wrong. It is deliberately DOM-only (a gallery scenario, no relay and
// no display), which is what keeps a second browser cheap. The press paint is
// here for the same reason: `:active` is the thing WebKit will not promise, so
// a Chromium run cannot tell whether the class that replaces it is wired.
const { test, expect } = require('./helpers');

test.use({ browserName: 'webkit', viewport: { width: 844, height: 390 } });

const LOBBY = '/controller/index.html?scenario=lobby-host';

async function tilesReady(page) {
  await page.waitForFunction(() => {
    const t = document.querySelectorAll('#carpick .car-opt .carthumb');
    return t.length === window.CAR_MODELS.length && [...t].every((e) => e.getBoundingClientRect().width > 0);
  }, null, { timeout: 30000 });
}

// BOTH viewports, because they are different failures. At 844x390 a tile is
// wider than its render is tall and the HEIGHT decides; at 932x430 the tiles
// grow taller than 5:4 is wide and the WIDTH does — which is the axis a
// max-width cap silently wins, taking the ratio with it. One viewport can only
// ever see one of the two.
for (const vp of [{ width: 844, height: 390 }, { width: 932, height: 430 }]) {
test(`webkit ${vp.width}x${vp.height}: every car render sits INSIDE its tile at its own ratio`, async ({ page }) => {
  await page.setViewportSize(vp);
  await page.goto(LOBBY);
  await tilesReady(page);

  const tiles = await page.$$eval('#carpick .car-opt, .car-panel', (els) => els.map((e) => {
    const r = (n) => { const b = n.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height, right: b.right, bottom: b.bottom }; };
    return {
      tile: r(e),
      view: r(e.querySelector('.car-opt__view, .car-panel__view')),
      thumb: r(e.querySelector('.carthumb')),
      name: r(e.querySelector('.car-opt__name, .car-panel__stats')),
      stats: e.matches('.car-panel') && r(e.querySelector('.car-panel__stats'))
    };
  }));
  const panel = tiles.at(-1);
  expect(panel.stats).toBeTruthy();

  for (const t of tiles) {
    // The whole failure in one assertion: the render escaping its own tile
    // because the box it is sized from collapsed behind it.
    expect(t.thumb.x).toBeGreaterThanOrEqual(t.tile.x - 1);
    expect(t.thumb.right).toBeLessThanOrEqual(t.tile.right + 1);
    expect(t.thumb.bottom).toBeLessThanOrEqual(t.view.bottom + 1);
    // At the tile's own window ratio — the 5:4 frame less the baked dead space
    // the tile crops from under the wheels (.carpick .carthumb) — and it must
    // never merely be CLOSE: a box that has been capped on one axis keeps the
    // other, so the ratio is where the capping shows. A collapsed box shows up as
    // both this and the floor below.
    // The panel crops the air off the larger still (.car-panel .carthumb).
    expect(t.thumb.w / t.thumb.h).toBeCloseTo(t.stats ? 1254 / 767 : 125 / 97, 2);
    // …and it fits its box on BOTH axes, which is what "letterboxed" means and
    // what the ratio alone cannot say. The HEIGHT is held to a sub-pixel: the
    // box is capped at exactly the render's own height (.car-opt__view
    // max-height), so these two are equal by construction, and a slack pixel
    // here is what once let a hand-worked reciprocal of the crop ratio — a
    // percent too tall — push the render past its box on the short tiers
    // unnoticed.
    expect(t.thumb.w).toBeLessThanOrEqual(t.view.w + 1);
    expect(t.thumb.h).toBeLessThanOrEqual(t.view.h + 0.5);
    // Not a sliver. The model is what a car tile is FOR, so it gets the height
    // the name and the ratings leave — Safari once gave the render 50px of 410.
    expect(t.thumb.h).toBeGreaterThan(t.tile.h * 0.3);
    // The tile reads top to bottom: render, then name — and the render sits
    // on its box's FLOOR, which is what keeps the gap before the name from
    // growing by whatever height the tile happens to have spare.
    expect(t.thumb.bottom).toBeCloseTo(t.view.bottom, 0);
    expect(t.view.bottom).toBeLessThanOrEqual(t.name.y + 1);
  }
  // The panel's ratings come under the car, at the panel's own width.
  expect(panel.stats.w).toBeGreaterThan(panel.tile.w * 0.7);
  // One shape for every tile: the grid's tracks are equal, so any tile measuring
  // itself from its OWN contents (a longer name, a taller render) shows here.
  const opts = tiles.slice(0, -1);
  const spread = (f) => Math.max(...opts.map(f)) - Math.min(...opts.map(f));
  expect(spread((t) => t.thumb.h)).toBeLessThanOrEqual(1);
  expect(spread((t) => t.thumb.bottom - t.tile.bottom)).toBeLessThanOrEqual(1);
});
}

test('webkit: picking a car moves nothing but the render and the lit pips', async ({ page }) => {
  await page.goto(LOBBY);
  await tilesReady(page);

  // offsetLeft/Top/Width/Height, not getBoundingClientRect: the tile IS the
  // pressed element here, and its press is a transform (.car-opt:active). A
  // client rect includes that, so the 40ms sample below would read every tap's
  // own animation as a re-layout. The offset box is what the tile was GIVEN,
  // which is the only thing a pick may not change.
  const layout = () => page.$$eval('#carpick .car-opt, .car-panel', (els) => els.map((e) => {
    const r = (n) => [n.offsetLeft, n.offsetTop, n.offsetWidth, n.offsetHeight];
    return [r(e), ...[...e.querySelectorAll('.car-opt__view, .car-panel__view, .car-panel__stats')].map(r)];
  }));
  const before = await layout();

  // Every other car, and the way back. A tile whose box is re-measured from its
  // own contents re-lays out on each of these — which is what the flicker was:
  // the ratings and the render jumping on every pick, and again when the
  // outgoing render's layer retired.
  for (const i of [3, 6, 1, 0]) {
    await page.locator('#carpick .car-opt').nth(i).click();
    // mid-swap (the cross-fade is 140ms) and settled: both have to hold, since
    // the retiring layer was itself a contributor to the old measurement.
    for (const wait of [40, 300]) {
      await page.waitForTimeout(wait);
      expect(await layout()).toEqual(before);
    }
  }
});

test('webkit: resizing the paused car repaints it without a resize loop', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/controller/index.html?scenario=paused');
  const car = page.locator('#paused-car canvas[data-painted]');
  await expect(car).toBeVisible();

  // The canvas rounds its backing dimensions to whole pixels. If they also
  // set its layout height, the repaint triggers its own ResizeObserver.
  const width = await car.evaluate((el) => el.width);
  await page.setViewportSize({ width: 932, height: 430 });
  await expect.poll(() => car.evaluate((el) => el.width)).toBeGreaterThan(width);
  expect(errors).toEqual([]);
});

test('webkit: a finger down paints the button pressed, and lifting it unpaints', async ({ page }) => {
  await page.goto(LOBBY);
  await tilesReady(page);

  // Chromium's :active would answer this on its own; WebKit's will not, which
  // is why the paint is a class driven by pointer events (controller/press.js).
  // The transform is read as well as the class: a class nothing styles is the
  // way this passes while the button still looks dead.
  const btn = page.locator('#ready-btn');
  const b = await btn.boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await expect(btn).toHaveClass(/\bheld\b/);
  expect(await btn.evaluate((e) => getComputedStyle(e).transform)).not.toBe('none');
  await page.mouse.move(0, 0);   // lifted off the button, which would step to the race page
  await page.mouse.up();
  await expect(btn).not.toHaveClass(/\bheld\b/);

  // The `:not(:disabled)` half of press.js's selector. A locked strip tile is
  // the disabled control this page actually has (the strip locks once you are
  // ready), and its own CSS takes the pointer away from it — so the pointer is
  // handed back for the length of the check, and the press must still not paint.
  await page.locator('#carpick .car-opt').first().evaluate((e) => { e.disabled = true; e.style.pointerEvents = 'auto'; });
  const tile = page.locator('#carpick .car-opt').first();
  const t = await tile.boundingBox();
  await page.mouse.move(t.x + t.width / 2, t.y + t.height / 2);
  await page.mouse.down();
  await expect(tile).not.toHaveClass(/\bheld\b/);
  await page.mouse.up();
});

// press.js's ONE real branch, and the collision its header exists to prevent.
// The drive controls own their `.held` in driveSurface.js because theirs is
// INPUT state, not paint: a brake released by pointerleave has to un-paint with
// the release. If press.js ever tracked them too, its release-the-previous step
// would strip a genuinely held BRAKE the moment a second finger landed
// anywhere else — the button still braking, no longer looking like it.
test('webkit: the drive controls keep their own held state, whatever else is pressed', async ({ page }) => {
  await page.goto('/controller/index.html?scenario=playing');
  await page.waitForSelector('#brake-btn');

  const brake = page.locator('#brake-btn');
  // Synthetic pointers, because a real second press cannot be held down beside
  // the first through the mouse and this is precisely a two-pointer question.
  const down = (sel) => page.locator(sel).evaluate((e) =>
    e.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true })));

  await down('#brake-btn');
  await expect(brake).toHaveClass(/\bheld\b/);   // driveSurface painted it

  await down('#pause-btn');                       // a chrome button press.js DOES track
  await expect(brake).toHaveClass(/\bheld\b/);   // …and BRAKE is still held
});

// A long press on iOS selects the NEAREST text, not only text under the finger,
// and raises the Copy / Search menu over it — so a thumb held on a drive button
// picked up the latency chip over its corner. That chip lives outside #game,
// and this check once looked only inside it, which is how it passed while the
// chip stayed open. So it asks WebKit about EVERY element on the page, on every
// kind of screen, then drags across text that would select. The bare
// `user-select` is not enough there: WebKit honours only the prefixed one.
for (const scenario of ['playing', 'playing-buttons', 'lobby-host', 'intermission', 'settings']) {
  test(`webkit ${scenario}: nothing on the page can be selected`, async ({ page }) => {
    await page.goto(`/controller/index.html?scenario=${scenario}`);
    await page.waitForTimeout(300);
    const selectable = await page.$$eval('body, body *', (els) => els
      .filter((e) => !e.matches('input, textarea'))
      .filter((e) => getComputedStyle(e).webkitUserSelect !== 'none')
      .map((e) => e.id || e.className));
    expect(selectable).toEqual([]);
  });
}

// ...while the one field that takes typing keeps it.
// The settings groups are fieldsets whose outline the browser cuts round the
// legend. A flex legend STRETCHES to the fieldset's width in WebKit (Chromium
// shrink-wraps it), and the cut then took the whole top edge of the ring; it
// shipped that way to an iPhone SE before anyone saw it.
test('webkit settings: each group caption is only as wide as its words', async ({ page }) => {
  await page.goto('/controller/index.html?scenario=settings-player&color=0');
  await page.waitForSelector('#settings-card');
  const groups = await page.$$eval('.set-group', (els) => els.map((g) => {
    const legend = g.querySelector('legend');
    return { group: g.getBoundingClientRect().width, legend: legend.getBoundingClientRect().width };
  }));
  expect(groups).toHaveLength(2);
  for (const g of groups) expect(g.legend).toBeLessThan(g.group * 0.6);
});

test('webkit: the name field stays selectable', async ({ page }) => {
  await page.goto('/controller/index.html?scenario=name');
  expect(await page.locator('#name-input').evaluate((e) => getComputedStyle(e).webkitUserSelect)).not.toBe('none');
});

test('webkit: a drag across the race screen selects nothing', async ({ page }) => {
  await page.goto('/controller/index.html?scenario=playing');
  await page.waitForSelector('#game:not(.hidden) #hud-name');

  const from = await page.locator('#hud-name').boundingBox();
  const to = await page.locator('.hud-hint').boundingBox();
  await page.mouse.move(from.x + 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width - 2, to.y + to.height / 2, { steps: 8 });
  await page.mouse.up();
  expect(await page.evaluate(() => String(getSelection()))).toBe('');
});

test('webkit: Join stays disabled until the field holds a name', async ({ page }) => {
  await page.goto('/controller/index.html?scenario=name');
  const join = page.locator('#join-btn');
  await expect(join).toBeDisabled();
  await page.fill('#name-input', '   ');          // trimmed away, still no name
  await expect(join).toBeDisabled();
  await page.fill('#name-input', 'A');
  await expect(join).toBeEnabled();
});

// Typed key by key, because `fill` skips keydown: the steering keys (a, d, s, e,
// space) are bound on the window, and iOS's soft keyboard sends them as real keys.
test('webkit: the name field takes the letters the steering keys use', async ({ page }) => {
  await page.goto('/controller/index.html?scenario=name');
  await page.locator('#name-input').pressSequentially('Sad Ed');
  await expect(page.locator('#name-input')).toHaveValue('Sad Ed');
});

// The keyboard cannot be opened in a headless browser, so the visual viewport
// is stood in for: a strip short enough to read as the keyboard being up, and
// panned the way iOS pans it to reach the field. The form must follow the PAN,
// which is the part a layout-viewport placement misses.
test('webkit: with the keyboard up, the name form sits inside the visible strip as it pans', async ({ page }) => {
  await page.addInitScript(() => {
    const vv = new EventTarget();
    Object.assign(vv, { width: innerWidth, height: innerHeight, offsetTop: 0, offsetLeft: 0, scale: 1 });
    Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true });
  });
  await page.goto('/controller/index.html?scenario=name');
  await page.focus('#name-input');

  for (const [offsetTop, event] of [[180, 'resize'], [90, 'scroll']]) {
    await page.evaluate(([top, ev]) => {
      Object.assign(window.visualViewport, { height: 150, offsetTop: top });
      window.visualViewport.dispatchEvent(new Event(ev));
    }, [offsetTop, event]);
    await expect(page.locator('#name')).toHaveClass(/\bkb-open\b/);
    for (const sel of ['#name-input', '#join-btn']) {
      const b = await page.locator(sel).boundingBox();
      expect(b.y).toBeGreaterThanOrEqual(offsetTop);
      expect(b.y + b.height).toBeLessThanOrEqual(offsetTop + 150);
    }
  }
});

// The feedback form is flex and grid sized by its content, the kind of layout
// the two engines have resolved differently on this page before. feedback.spec.js
// measures the same fit on Chromium.
test('webkit 568x270: the cup question and the feedback form sit inside the screen', async ({ page }) => {
  const vp = { width: 568, height: 270 };
  await page.setViewportSize(vp);
  await page.goto('/controller/index.html?scenario=cup-podium-settled&color=0');
  const inView = async (sel) => {
    const boxes = await page.$$eval(sel, (els) => els.filter((e) => e.offsetParent).map((e) => {
      const r = e.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
    }));
    expect(boxes.length).toBeGreaterThan(0);
    for (const b of boxes) {
      expect(b.top).toBeGreaterThanOrEqual(0);
      expect(b.left).toBeGreaterThanOrEqual(0);
      expect(b.bottom).toBeLessThanOrEqual(vp.height);
      expect(b.right).toBeLessThanOrEqual(vp.width);
    }
  };
  await inView('#results-title, #result-me, #newgame-btn, #result-ask .fb-face, #result-share');
  await page.locator('#result-ask .fb-face').nth(3).click();
  await inView('#fb-form button, #fb-title');
  // The three ratings stay one row each: a wrapped pill is the first thing to go.
  const rows = await page.$$eval('#fb-form .seg--3', (segs) => segs.map((s) => new Set([...s.children].map((c) => Math.round(c.getBoundingClientRect().top))).size));
  expect(rows).toEqual([1, 1]);
});

test('the Settings demo matches the proportions of the driving pads in both modes', async ({ page }) => {
  for (const suffix of ['', '-buttons']) {
    await page.goto('/controller/index.html?scenario=playing' + suffix);
    const ratio = (selector) => page.locator(selector).evaluate((e) => e.offsetWidth / e.offsetHeight);
    const live = await ratio('#action-btn');
    await page.goto('/controller/index.html?scenario=settings' + suffix);
    await expect(page.locator('#settings-card')).toBeVisible();
    // offsetWidth ignores the animated presses and tilt perspective.
    const demo = await ratio('.mini-btn--item:visible');
    expect(Math.abs(demo / live - 1)).toBeLessThan(0.05);
  }
});
