// @ts-check
// The controller is LANDSCAPE-ONLY, so height is its scarce axis — and the
// heights it actually gets are smaller than the ones anyone develops at: a
// small phone with the browser bar up leaves under 300px, where a dev window
// leaves 390+. Three things broke down there and none was visible at 390:
//
//   • the car strip's rows were a bare `1fr`, which carries an automatic
//     MIN-CONTENT floor — each row's floor being its render at the track's full
//     width. Those floors wanted more height than a landscape phone has, so
//     under a ~380px viewport the last cars were pushed out of sight into a
//     scroll nobody would guess was there.
//   • Settings seeds focus on "Got it", its LAST control, and a browser scrolls
//     a focused element into view — so on a card too short to fit, the sheet
//     opened with its own title already off the top. That one needs a viewport
//     short enough for the card to actually overflow, which is why it is a case
//     of its own rather than a third assertion on the fit tests.
//   • the cup panel's four schematics are SQUARE and take the width they are
//     given, so the detail card's height is set by the card's WIDTH — widening
//     the card pushed the panel down onto the action corner, which is out of
//     its flow and so does not push back. A width change surfacing as an
//     overlap is not something any other spec here would notice.
//
// All three are "does it FIT", which is why they are gated by measurement
// rather than by a screenshot. Chromium is enough here: unlike the WebKit spec
// beside this one, none of the defects is about how an engine resolves a size.
//
// The narrow tier's ORDER and SHAPE are pinned here too. The order is one line
// of CSS that has already been written both ways round; the shape is the rule
// that the picker looks the same on every phone, which is easy to lose one
// convenient breakpoint at a time. Both are invisible to every other test.
const { test, expect } = require('./helpers');

// A small landscape phone with browser chrome, and the same again narrower.
const SHORT = [{ width: 844, height: 300 }, { width: 667, height: 280 }];
// The floor of the whole set: a Z Fold cover screen (280x653) turned landscape
// with the browser bar up. Everything has to FIT here — the lobby through the
// cap floors and the sub-270px tier in controller.css, the Settings sheet
// through its short-screen tiers (its headings step out, the overlay gives back
// its margins). Below this the sheet may scroll, and the scrolling path has its
// own test.
const FLOOR = { width: 653, height: 232 };
const LOBBY = [...SHORT, FLOOR];

const boxes = (page, sel) => page.$$eval(sel, (els) => els.map((e) => {
  const r = e.getBoundingClientRect();
  return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
}));

test('pause, reconnect and cup controls are at least 44px tall and clear of the screen cutout', async ({ page }) => {
  const cdp = await page.context().newCDPSession(page);
  for (const [scenario, selector] of [
    ['paused', '#pause-overlay button'],
    ['conn-lost', '#conn button'],
    ['intermission', '#result-foot button'],
    ['leave-cup', '#leavecup-overlay button'],
    ['cup-podium-settled', '#newgame-btn, #result-share']
  ]) {
    await page.goto(`/controller/index.html?scenario=${scenario}`);
    await expect(page.locator(selector).first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    for (const [width, height, inset, bottom] of [[653, 232, 0, 24], [568, 270, 0, 0], [852, 310, 59, 21], [852, 393, 59, 21]]) {
      await page.setViewportSize({ width, height });
      await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { left: inset, right: inset, top: 0, bottom } });
      const buttons = await boxes(page, selector);
      expect(buttons).toHaveLength(scenario === 'paused' ? 3 : 2);
      for (const b of buttons) {
        expect(b.left, scenario).toBeGreaterThanOrEqual(inset);
        expect(b.right, scenario).toBeLessThanOrEqual(width - inset);
        expect(b.top, scenario).toBeGreaterThanOrEqual(0);
        expect(b.bottom, scenario).toBeLessThanOrEqual(height - bottom);
        expect(b.bottom - b.top, scenario).toBeGreaterThanOrEqual(44);
      }
      if (scenario === 'intermission') {
        expect(buttons[1].right).toBeLessThan((await boxes(page, '#result-next'))[0].left);
      }
    }
  }
});

test('the name screen\'s legal links stay clear of "Get the app" above the home indicator', async ({ page }) => {
  const cdp = await page.context().newCDPSession(page);
  await page.goto('/controller/index.html?scenario=app-nudge');
  await expect(page.locator('#app-nudge')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  for (const [width, height, inset, bottom] of [[653, 232, 0, 0], [653, 232, 0, 24], [844, 300, 47, 21]]) {
    await page.setViewportSize({ width, height });
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { left: inset, right: inset, top: 0, bottom } });
    const [nudge] = await boxes(page, '#app-nudge');
    const links = await boxes(page, '#name .legal-links a');
    expect(links).toHaveLength(2);
    for (const l of links) {
      expect(l.top, `${width}x${height}`).toBeGreaterThanOrEqual(nudge.bottom);
      expect(l.bottom, `${width}x${height}`).toBeLessThanOrEqual(height);
    }
  }
  // A message under the button takes the links' place.
  await page.evaluate(() => { document.getElementById('name-status').textContent = 'Connection lost.'; });
  await expect(page.locator('#name .legal-links')).toBeHidden();
});

test('tilt recovery keeps both actions aligned and in reach', async ({ page }) => {
  await page.goto('/controller/index.html?scenario=motion-blocked');
  await expect(page.locator('#motion-overlay')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const buttons = page.locator('.motion-options button');
  const card = page.locator('#motion-overlay .motion-card');
  for (const vp of [...LOBBY, { width: 844, height: 390 }]) {
    await page.setViewportSize(vp);
    await expect(buttons.nth(0)).toBeInViewport({ ratio: 1 });
    await expect(buttons.nth(1)).toBeInViewport({ ratio: 1 });
    const [left, right] = await boxes(page, '.motion-options button');
    expect(left.top).toBeCloseTo(right.top, 0);
    expect(left.bottom).toBeCloseTo(right.bottom, 0);
    expect(left.bottom - left.top).toBeGreaterThanOrEqual(44);
    expect(await card.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
  }
});

test('the picked colour\'s ring is no taller than the keys beside it', async ({ page }) => {
  await page.goto('/controller/index.html?scenario=lobby-host&color=0');
  await expect(page.locator('#paintpick .swatch[aria-current]')).toHaveCount(1);
  for (const [width, height] of [[568, 232], [740, 360], [844, 390], [932, 430], [1180, 820]]) {
    await page.setViewportSize({ width, height });
    const [ring, row] = await page.evaluate(() => {
      const disc = getComputedStyle(document.querySelector('#paintpick .swatch[aria-current]'), '::before');
      const spread = Math.max(...[...disc.boxShadow.matchAll(/([\d.]+)px(?=,|$)/g)].map((m) => +m[1]));
      return [parseFloat(disc.width) + 2 * spread, document.querySelector('.lobby-keys').offsetHeight];
    });
    expect(ring, `${width}x${height}`).toBeGreaterThan(30);
    expect(ring, `${width}x${height}`).toBeLessThanOrEqual(row + 0.5);
  }
});

test('a narrow page keeps every colour and skin button whole', async ({ page }) => {
  await page.goto('/controller/index.html?scenario=lobby-host&color=0');
  await expect(page.locator('#skinpick .swatch')).toHaveCount(4);
  await page.evaluate(() => { document.getElementById('me-name').textContent = 'Plucky Toaster'; });
  for (const [width, height] of [[568, 320], [480, 320], [430, 300]]) {
    await page.setViewportSize({ width, height });
    const [panel] = await boxes(page, '.car-panel');
    for (const b of await boxes(page, '#skinpick .swatch')) {
      expect(b.left).toBeGreaterThanOrEqual(panel.left);
      expect(b.right).toBeLessThanOrEqual(panel.right);
    }
    const colors = await boxes(page, '#paintpick .swatch');
    expect(colors[0].left).toBeGreaterThanOrEqual((await boxes(page, '#me-name'))[0].right - 1);
    expect(colors.at(-1).right).toBeLessThanOrEqual((await boxes(page, '.lobby-keys'))[0].left);
  }
});

for (const vp of LOBBY) {
  const at = `${vp.width}x${vp.height}`;

  test(`short viewport ${at}: every car is on screen with the picked one's ratings, and the grid does not scroll`, async ({ page }) => {
    await page.setViewportSize(vp);
    await page.goto('/controller/index.html?scenario=lobby-host&color=0');
    await page.waitForSelector('#carpick .car-opt');
    await expect(page.locator('#carpick .car-opt')).toHaveCount(await page.evaluate(() => window.CAR_MODELS.length));

    // The strip is a scroll container by design (it has to be when the cup list
    // is long), so "no scrollbar" is the assertion, not "no overflow property".
    const strip = await page.locator('#carpick').evaluate((e) => ({
      scrollH: e.scrollHeight, clientH: e.clientHeight,
      top: e.getBoundingClientRect().top, bottom: e.getBoundingClientRect().bottom
    }));
    expect(strip.scrollH).toBeLessThanOrEqual(strip.clientH + 1);

    // …and every tile is inside it, which is what the scroll check means in
    // the end: the last car is reachable without discovering a gesture.
    for (const t of await boxes(page, '#carpick .car-opt, .car-panel__view .carthumb, .car-panel .swatch, .car-panel__stats')) {
      if (!t.bottom) continue;   // the big car, which stands aside on the shortest phones
      expect(t.bottom).toBeLessThanOrEqual(strip.bottom + 1);
      expect(t.top).toBeGreaterThanOrEqual(strip.top - 1);
    }

    // The corner is the navigation; if it leaves the viewport there is no way on.
    const go = await boxes(page, '.lobby-go .btn:not(.hidden)');
    expect(go.length).toBeGreaterThan(0);
    for (const b of go) expect(b.bottom).toBeLessThanOrEqual(vp.height);
  });

  test(`short viewport ${at}: the race grid stays off the corner`, async ({ page }) => {
    await page.setViewportSize(vp);
    await page.goto('/controller/index.html?scenario=lobby-race&color=0');
    await page.waitForSelector('.racelist .mode-opt');

    // The DEEPEST painted descendant, not the grid's own box: a grid that has
    // already overflowed still reports its own bottom where #lobby put it.
    const clear = await page.evaluate(() => {
      const grid = document.querySelector('.racelist');
      const go = document.querySelector('.lobby-go');
      let deepest = grid.getBoundingClientRect().bottom;
      for (const el of grid.querySelectorAll('*')) {
        const r = el.getBoundingClientRect();
        if (r.width && r.height) deepest = Math.max(deepest, r.bottom);
      }
      return go.getBoundingClientRect().top - deepest;
    });
    expect(clear).toBeGreaterThanOrEqual(0);
  });

  test(`short viewport ${at}: the note shares the action row without pushing it`, async ({ page }) => {
    // A host waiting on the grid — the one state that renders the note. It sits
    // IN the row now rather than hanging over it, which is what lets the tiles
    // have the height the reservation above it used to cost; so what has to hold
    // is that the row stays one row, and the note stays left of the buttons.
    await page.setViewportSize(vp);
    await page.goto('/controller/index.html?scenario=lobby-race-waiting&color=0');
    await page.waitForSelector('.racelist .mode-opt');
    await expect(page.locator('#ready-note')).not.toBeEmpty();

    const seen = await page.evaluate(() => {
      const note = document.getElementById('ready-note').getBoundingClientRect();
      const back = document.querySelector('#lobby-back').getBoundingClientRect();
      const btn = document.querySelector('#ready-btn').getBoundingClientRect();
      let deepest = 0;
      for (const t of document.querySelectorAll('.racelist .mode-opt')) {
        deepest = Math.max(deepest, t.getBoundingClientRect().bottom);
      }
      return { overTiles: note.top - deepest, pastButtons: Math.min(btn.left - note.right, note.left - back.right), bottom: note.bottom };
    });
    expect(seen.overTiles, 'the note must not land on the tiles').toBeGreaterThanOrEqual(0);
    expect(seen.pastButtons, 'the note must not reach the buttons').toBeGreaterThanOrEqual(0);
    expect(seen.bottom, 'and it must stay on screen').toBeLessThanOrEqual(vp.height);
  });
}

// `settings-buttons` and `settings-player` are the sheet at its TALLEST: they show the Graphics
// row a display offers only when it could not hold 1080@60 (the player's locked).
// It holds down to FLOOR: its headings give their lines up below 300 and 270,
// and the overlay its margins below 300 (controller.css), so that it does.
for (const vp of LOBBY) for (const scenario of ['settings-intro', 'settings', 'settings-buttons', 'settings-player']) {
  const at = `${vp.width}x${vp.height}`;

  test(`short viewport ${at}: the whole Settings sheet fits (${scenario})`, async ({ page }) => {
    await page.setViewportSize(vp);
    await page.goto(`/controller/index.html?scenario=${scenario}&color=0`);
    await page.waitForSelector('#settings-card');

    // No scroll at all at these sizes — both choices, the TV switch and the way
    // out on one screen. This is what the @media (max-height: 320px) tier buys.
    const card = page.locator('#settings-card');
    expect(await card.evaluate((e) => e.scrollHeight - e.clientHeight)).toBeLessThanOrEqual(1);

    const [head] = await boxes(page, '.settings-col');
    expect(head.top).toBeGreaterThanOrEqual(0);
    const [done] = await boxes(page, '#settings-done');
    expect(done.bottom).toBeLessThanOrEqual(vp.height);
  });
}

// Below the tier the card scrolls, which is what its overflow-y has always been
// for — and scrolling is exactly the state in which the focus seed can move it,
// because "Got it" is the card's LAST control. The fit tests above cannot see
// this: at their heights the card does not overflow, so it cannot be scrolled
// and `scrollTop === 0` would hold with the fix reverted. It takes the sheet's
// tallest face (the Graphics row up): the plain one fits even here.
test('very short viewport: Settings opens at its top even once the card must scroll', async ({ page }) => {
  await page.setViewportSize({ width: 568, height: 200 });
  await page.goto('/controller/index.html?scenario=settings-buttons&color=0');
  await page.waitForSelector('#settings-card');

  const card = page.locator('#settings-card');
  // The premise. Without it the assertion below is unfalsifiable.
  expect(await card.evaluate((e) => e.scrollHeight - e.clientHeight)).toBeGreaterThan(0);
  expect(await card.evaluate((e) => e.scrollTop)).toBe(0);

  const [head] = await boxes(page, '.settings-col');
  expect(head.top).toBeGreaterThanOrEqual(0);
});

// The OTHER end, and the only test here that is not about a shortage of height.
// A tablet, a desktop window, a Paper Balloon shell on a big panel: above roughly
// 430px the render runs out of WIDTH first — it already has all the tile has —
// and every further pixel of tile height is space the render cannot use. It all
// used to pool ABOVE the car (90px at 1024x500, 182px at 1180x620) because the
// render sits on its box's floor. The cap on that box (.car-opt__view
// max-height) hands the height back to the tile, which centres the group.
//
// Measured as a BALANCE rather than as an amount: how much air there is depends
// on the viewport, but it has to be the same above and below whatever the
// viewport, and no reading at one size can say that.
for (const vp of [{ width: 1024, height: 500 }, { width: 1180, height: 620 }]) {
  test(`tall viewport ${vp.width}x${vp.height}: a tile's spare height splits evenly`, async ({ page }) => {
    await page.setViewportSize(vp);
    await page.goto('/controller/index.html?scenario=lobby-host&color=0');
    await page.waitForSelector('#carpick .car-opt .carthumb');

    const air = await page.$$eval('#carpick .car-opt, .car-panel', (els) => els.map((e) => {
      const tile = e.getBoundingClientRect();
      const thumb = e.querySelector('.carthumb').getBoundingClientRect();
      const last = e.querySelector('.car-panel__stats, .car-opt__name').getBoundingClientRect();
      return { above: thumb.top - tile.top, below: tile.bottom - last.bottom };
    }));
    expect(air.length).toBeGreaterThan(1);
    for (const a of air) {
      // The render's box holds nothing but the render, so nothing is hiding
      // between the car and the name either.
      expect(Math.abs(a.above - a.below), 'the air above and below must match').toBeLessThanOrEqual(2);
    }
  });
}

// The narrowest phone keeps the wide one's shape, with the action visible.
test('narrow viewport: the stack reads ribbon, then choices, then the way on', async ({ page }) => {
  await page.setViewportSize({ width: 568, height: 320 });
  await page.goto('/controller/index.html?scenario=lobby-host&color=0');
  await page.waitForSelector('#carpick .car-opt');

  const top = (sel) => page.locator(sel).evaluate((e) => e.getBoundingClientRect().top);
  const [ribbon, grid, go] = await Promise.all([top('.lobby-top'), top('#carpick'), top('#ready-btn')]);

  // The same order the wide layout reads, so stepping between the two shapes is
  // not a re-learn.
  expect(ribbon).toBeLessThan(grid);
  expect(grid).toBeLessThan(go);

  // The same shape as on every other phone: two rows of equal tiles, whatever
  // is written on them.
  const boxes = await page.$$eval('#carpick .car-opt', (els) => els.map((e) => {
    const r = e.getBoundingClientRect();
    return { top: Math.round(r.top), left: Math.round(r.left) };
  }));
  expect(new Set(boxes.map((b) => b.top)).size, 'two rows').toBe(2);
  expect(new Set(boxes.map((b) => b.left)).size, 'equal columns').toBe(boxes.length / 2);
  for (const height of [320, 270, 232]) {
    await page.setViewportSize({ width: 568, height });
    await expect(page.locator('#ready-btn')).toBeInViewport({ ratio: 1 });
    const thin = await page.$$eval('#carpick button, #paintpick button, #skinpick button, #ready-btn', (els) => els
      .filter((e) => e.offsetWidth < 40 || e.offsetHeight < 40).map((e) => e.getAttribute('aria-label') || e.id));
    expect(thin, 'every control is wide and tall enough for a thumb').toEqual([]);
    const fits = await page.locator('#carpick :is(.car-opt,.car-panel)').evaluateAll(tiles => tiles.every(tile => {
      const bounds = tile.getBoundingClientRect();
      return [...tile.querySelectorAll('.car-opt__name,.carthumb,.car-panel__stats')].every(el => {
        const r = el.getBoundingClientRect();
        return !r.width || (r.top >= bounds.top && r.bottom <= bounds.bottom);
      });
    }));
    expect(fits).toBe(true);
  }
});

// The RACE page does not stack with it: it stays pinned, four across and two
// rows down, and its tiles give up their bands before the page would scroll.
// `lobby-race-waiting` puts the host's waiting note on a line of its own, the
// tallest the action row gets.
for (const scenario of ['lobby-race', 'lobby-race-waiting']) {
  test(`narrow viewport: the race page is two rows and does not scroll (${scenario})`, async ({ page }) => {
    await page.setViewportSize({ width: 568, height: 270 });
    await page.goto(`/controller/index.html?scenario=${scenario}&color=0`);
    await page.waitForSelector('.racelist .mode-opt');

    const seen = await page.evaluate(() => {
      const se = document.scrollingElement;
      const tops = [...document.querySelectorAll('.racelist .mode-opt')]
        .map((e) => Math.round(e.getBoundingClientRect().top));
      return { scroll: se.scrollHeight - se.clientHeight, rows: new Set(tops).size };
    });
    expect(seen.rows, 'two rows').toBe(2);
    expect(seen.scroll, 'no page scroll').toBeLessThanOrEqual(0);
  });
}

// The name chip and the corner buttons are the same controls in the same corner
// on the lobby and in the race, and a player steps straight from one to the
// other — so they must be the same SIZE, and the transition must not resize
// them. They were two sets of identical declarations for a while and drifted the
// moment a short-viewport tier touched only the race's: the chip went to 1rem
// against the lobby's 1.4rem and the buttons to 2.5rem against a 44px floor,
// which is a third smaller, on exactly the phones where the two screens are
// closest together. One rule each now (controller.css), and this is what says so.
for (const vp of [...LOBBY, { width: 844, height: 390 }]) {
  const at = `${vp.width}x${vp.height}`;
  test(`short viewport ${at}: the name chip and corner buttons are one size across the lobby and the race`, async ({ page }) => {
    await page.setViewportSize(vp);
    const read = async (scenario, nameSel, btnSel) => {
      await page.goto(`/controller/index.html?scenario=${scenario}&color=1`);
      await page.waitForSelector(nameSel);
      return page.evaluate(([n, b]) => {
        const N = document.querySelector(n), B = document.querySelector(b);
        const nb = N.getBoundingClientRect(), bb = B.getBoundingClientRect();
        return { font: getComputedStyle(N).fontSize, nameH: Math.round(nb.height),
          nameTop: Math.round(nb.top), nameLeft: Math.round(nb.left),
          btnW: Math.round(bb.width), btnH: Math.round(bb.height) };
      }, [nameSel, btnSel]);
    };
    const lobby = await read('lobby-host', '.lobby-me__name', '.settings-btn');
    const race = await read('playing', '.hud-name', '.hud-btns .icon-btn');
    expect(race).toEqual(lobby);
    expect(lobby.nameLeft).toBeLessThan(vp.width * .05);
    expect(lobby.nameTop).toBeLessThan(24);
    for (const screen of ['finished', 'results', 'intermission', 'cup-podium-settled']) {
      expect(await read(screen, '.result-driver', '#close-btn'), screen).toEqual(lobby);
    }
    expect(lobby.nameH).toBe(lobby.btnH);
    // …and the buttons still clear the fingertip floor the lobby gear documents.
    expect(lobby.btnW).toBeGreaterThanOrEqual(44);
  });
}

// .hud-top floats over the HUD rather than taking a row of it, so the identity
// row and the steer bar MAY meet — an accepted trade, not a promise. What is
// pinned is that it stays theoretical: the sticker is far left and the buttons
// far right while the bar is centred, so nothing a driver reads or presses is
// ever actually covered.
for (const vp of [...LOBBY, { width: 844, height: 390 }]) {
  const at = `${vp.width}x${vp.height}`;
  for (const mode of ['playing', 'playing-buttons']) {
    test(`short viewport ${at}: the floating ${mode} top bar covers nothing`, async ({ page }) => {
      await page.setViewportSize(vp);
      await page.goto(`/controller/index.html?scenario=${mode}&color=1`);
      await page.waitForSelector('.hud-name');
      const hits = await page.evaluate(() => {
        const over = (a, c) => a.left < c.right && a.right > c.left && a.top < c.bottom && a.bottom > c.top;
        const out = [];
        for (const el of document.querySelectorAll('.hud-name, .hud-btns .icon-btn')) {
          const a = el.getBoundingClientRect();
          for (const c of document.querySelectorAll('.drive-controls > button, .steer')) {
            if (over(a, c.getBoundingClientRect())) out.push(`${el.className} over ${c.id || c.className}`);
          }
          if (a.right > innerWidth + 1 || a.bottom > innerHeight + 1) out.push(`${el.className} off screen`);
        }
        return out;
      });
      expect(hits).toEqual([]);
    });
  }
}

test('the lobby action aligns with the grid, and only driving gives up a row to the latency', async ({ page }) => {
  for (const vp of [FLOOR, { width: 844, height: 390 }]) {
    await page.setViewportSize(vp);
    for (const scenario of ['lobby-host', 'lobby-race', 'playing', 'playing-buttons']) {
      await page.goto('/controller/index.html?scenario=' + scenario);
      const lobby = scenario.startsWith('lobby');
      await page.waitForSelector(lobby ? '#ready-btn' : '#latency');
      const bounds = await page.evaluate(lobby => {
        const box = sel => document.querySelector(sel).getBoundingClientRect();
        // A camera cutout and home indicator inset the controls only.
        document.documentElement.style.setProperty('--inset-right', '34px');
        document.documentElement.style.setProperty('--safe-bottom', '18px');
        const latency = document.querySelector('#latency');
        latency.classList.remove('hidden');
        const button = lobby ? '#ready-btn' : '#action-btn';
        const grid = document.querySelector('.lobby--race') ? '.racelist' : '#carpick';
        // Center the whole label, including the chevron on Select race.
        const action = document.querySelector(button);
        const label = document.createRange();
        label.selectNodeContents(action);
        const words = label.getBoundingClientRect();
        const chevron = getComputedStyle(action, '::after');
        const extra = lobby && chevron.content !== 'none'
          ? parseFloat(chevron.width) + parseFloat(getComputedStyle(action).columnGap) : 0;
        const center = (box(button).left + box(button).right) / 2;
        return {
          offset: lobby ? box(grid).right - box(button).right : 0,
          labelOffset: lobby ? (words.left + words.right + extra) / 2 - center : 0,
          under: innerHeight - box(button).bottom,
          shown: getComputedStyle(latency).display !== 'none',
          gap: box('#latency').top - box(button).bottom,
          bottom: innerHeight - box('#latency').bottom,
          right: innerWidth - box('#latency').right
        };
      }, lobby);
      expect(Math.abs(bounds.offset)).toBeLessThan(1);
      expect(Math.abs(bounds.labelOffset)).toBeLessThan(1);
      expect(bounds.shown).toBe(!lobby);
      if (lobby) {
        expect(bounds.under).toBeLessThan(24);   // the inset above and the page's own edge
        continue;
      }
      expect(bounds.gap).toBeGreaterThanOrEqual(0);
      expect(bounds.bottom).toBeLessThan(10);
      expect(bounds.right).toBeLessThan(12);
    }
  }
});
