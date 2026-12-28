// @ts-check
// How the lobby answers a touch. Three things here have each broken at least
// once and none of them are visible to a unit test.
//
// The lobby corner's two steps are ONE element re-labelled, which makes it the
// place where "nothing moved" has to be proven rather than assumed. Two ways it
// has broken:
//
//   1. The press landed on "Select race" handed its release animation to
//      "Start race" on the page that press had just opened — a button springing
//      on arrival, never having been touched. Structurally impossible now: a
//      face change replaces the button's node, so there is nothing to inherit.
//      Still pinned, because that is one refactor away from coming back.
//   2. The back chip appearing on the race page re-centred the pair, so the
//      primary button jumped 46px sideways between the steps: you press one
//      thing and the next thing is not where your thumb is.
//
// Neither is reachable from the gallery — a scenario steps on wiring of
// its own — so this is the only place either can be caught.
const { test, expect, builtImage, openDisplay, joinController } = require('./helpers');

// joinController's context has no touch, and TOUCH is what these need: a mouse
// fires click in the same task as mouseup, so :active is already released and a
// whole class of defect is invisible. On a finger the order is touchend,
// :active released, recalc, THEN click — and the corner's worst bug lived in
// exactly that gap.
async function joinByTouch(browser, roomCode, name) {
  const ctx = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true });
  await ctx.grantPermissions(['accelerometer', 'gyroscope', 'magnetometer']); // as joinController
  await ctx.addInitScript(() => {
    try { localStorage.setItem('tinytrack_seen_help', '1'); } catch (_) {}
    setInterval(() => window.dispatchEvent(
      new DeviceOrientationEvent('deviceorientation', { beta: 0, gamma: 0 })), 50);
  });
  const page = await ctx.newPage();
  await page.goto(`/${roomCode}`);
  await page.fill('#name-input', name);
  await page.click('#join-btn');
  await page.waitForSelector('#name.hidden', { state: 'attached', timeout: 15000 });
  return page;
}
const tap = async (page, sel) => {
  const box = await page.locator(sel).boundingBox();
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
};

test('the corner does not move or animate when it steps to the race page', async ({ page, browser }) => {
  const roomCode = await openDisplay(page);
  const alice = await joinByTouch(browser, roomCode, 'Alice');

  const btn = alice.locator('#ready-btn');
  await expect(btn).toHaveText('Select race');

  await alice.evaluate(() => {
    window.__anim = [];
    const b = document.getElementById('ready-btn');
    for (const n of ['transitionstart', 'transitionend', 'transitioncancel']) {
      b.addEventListener(n, (e) => window.__anim.push(`${n}:${e.propertyName}@${b.textContent.trim()}`));
    }
    const r = b.getBoundingClientRect();
    window.__mid = Math.round(r.left + r.width / 2);
  });

  await tap(alice, '#ready-btn');
  await expect(btn).toHaveText('Start race');

  // Sampled at once, while the step is still on the lobby.
  const stepped = await alice.evaluate(() => {
    const of = (s) => {
      const cs = getComputedStyle(document.querySelector(s));
      return { name: cs.animationName, transform: cs.transform };
    };
    return {
      cls: document.getElementById('lobby').className,
      list: of('.racelist'), key: of('#race-key'),
      // The button is a NEW node per face, so it cannot inherit a press — no
      // muting, no snapping, nothing to time.
      faceIsFresh: document.getElementById('ready-btn').dataset.face
    };
  });
  expect(stepped.cls, 'the lobby should be mid-step').toContain('lobby--step');
  expect(stepped.list.name, 'the tile grid fades in').toBe('lobby-step-in');
  expect(stepped.key.name, 'and the key that arrives in the ribbon with it').toBe('lobby-step-in');
  // A FADE, not a slide: the step used to carry the content sideways.
  expect(stepped.list.transform, 'the content must not move as it fades').toBe('none');
  expect(stepped.key.transform, 'the content must not move as it fades').toBe('none');
  expect(stepped.faceIsFresh, 'the corner wears the new page\'s face').toBe('race');

  // Now let the release the finger left behind have every chance to play, and
  // confirm the corner sat through all of it.
  await alice.waitForTimeout(400);
  const seen = await alice.evaluate(() => {
    const b = document.getElementById('ready-btn');
    const r = b.getBoundingClientRect();
    return {
      // NOTHING may animate under the new face. Narrowing this to transform
      // once let box-shadow and filter through, and a mouse-driven tap hid all
      // three: the release only escapes on a touch tap.
      anim: window.__anim.filter((s) => s.endsWith('@Start race')).join(' | '),
      transform: getComputedStyle(b).transform,
      shifted: Math.round(r.left + r.width / 2) - window.__mid,
      backShown: !document.getElementById('lobby-back').classList.contains('hidden'),
      settled: getComputedStyle(b).transitionProperty
    };
  });

  expect(seen.backShown, 'the race page should offer the way back').toBe(true);
  expect(seen.anim, 'nothing may animate under the new label').toBe('');
  expect(seen.transform, 'the button must arrive at rest, not mid-release').toBe('none');
  expect(seen.shifted, 'the primary button must not move between the two steps').toBe(0);
  expect(seen.settled, 'the new button transitions normally from here on').not.toBe('none');
});

test('the way back buzzes like every other tap', async ({ page, browser }) => {
  const roomCode = await openDisplay(page);
  const alice = await joinController(browser, roomCode, 'Alice');   // mouse is fine: this is about the buzz
  // Count vibrations rather than trust the call site: the back chip shipped
  // without one because the forward step buzzed at ITS call site instead of in
  // the shared path.
  await alice.evaluate(() => {
    window.__buzz = 0;
    navigator.vibrate = () => { window.__buzz++; return true; };
  });
  await alice.locator('#ready-btn').click();
  await expect(alice.locator('#ready-btn')).toHaveText('Start race');
  const afterForward = await alice.evaluate(() => window.__buzz);

  await alice.locator('#lobby-back').click();
  await expect(alice.locator('#ready-btn')).toHaveText('Select race');
  const afterBack = await alice.evaluate(() => window.__buzz);
  expect(afterBack, 'the back chip must confirm the tap too').toBeGreaterThan(afterForward);
  expect(await alice.evaluate(() => document.getElementById('lobby').className))
    .toContain('lobby--step');
});

test('a pick tile plays its press through', async ({ page }) => {
  // No room needed: a scenario plus CSS. The press read as missing for two
  // rounds — not because of its duration but because buildModePicker destroyed
  // the tile mid-animation, so what matters is that the transition REACHES ITS
  // END rather than being cancelled and dropped.
  await page.setViewportSize({ width: 844, height: 390 });
  await page.goto('/controller/index.html?scenario=lobby-race&color=0');
  const tile = page.locator('.mode-opt', { hasText: 'Canyon' });
  await tile.waitFor();

  await page.evaluate(() => {
    window.__ev = [];
    const t = [...document.querySelectorAll('.mode-opt')].find((n) => n.textContent.includes('Canyon'));
    for (const n of ['transitionstart', 'transitionend', 'transitioncancel']) {
      t.addEventListener(n, (e) => { if (e.propertyName === 'transform') window.__ev.push(n); });
    }
  });

  const box = await tile.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(50);          // a real tap, not a held press
  await page.mouse.up();

  // The tile must come to REST, not vanish mid-press: a transition that starts
  // and is cancelled without ever restarting is the tile being rebuilt under
  // the finger, which is exactly how this broke.
  await expect.poll(() => page.evaluate(() => getComputedStyle(
    [...document.querySelectorAll('.mode-opt')].find((n) => n.textContent.includes('Canyon'))).transform),
  { message: 'the press must settle back to rest' }).toBe('none');
  const ev = await page.evaluate(() => window.__ev.join(' > '));
  expect(ev, `the press must play through, not be dropped: ${ev}`).toMatch(/transitionend$/);
});

test('one cup tap moves the mark and rebuilds nothing', async ({ page, browser }) => {
  // A tap renders the picker three times — the pick landing, and the display
  // echoing it back — and a render that REBUILDS takes the tile out from under
  // the thumb that pressed it. Only reachable here: the gallery has no relay to
  // echo, so it renders once and looks perfect whatever the code does.
  const roomCode = await openDisplay(page);
  const alice = await joinController(browser, roomCode, 'Alice');
  await alice.locator('#ready-btn').click();
  await expect(alice.locator('#ready-btn')).toHaveText('Start race');
  await alice.waitForTimeout(400);
  const selected = page.locator('#cup-shelf [aria-current="true"]');
  await expect(selected).toContainText('Beach');
  const codeBox = await page.locator('#qr').boundingBox();

  await alice.evaluate(() => {
    window.__adds = 0;
    window.__tile = [...document.querySelectorAll('.mode-opt')].find((n) => n.textContent.includes('Snow'));
    new MutationObserver((ms) => {
      for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1 && n.classList.contains('mode-opt')) window.__adds++;
    }).observe(document.getElementById('track-strip'), { childList: true, subtree: true });
  });
  await alice.locator('.mode-opt', { hasText: 'Snow Cup' }).click();
  await expect(alice.locator('.mode-opt[aria-current="true"]')).toContainText('Snow');
  await expect(selected).toContainText('Snow');
  await expect(selected.locator('.cup-shelf__track')).toHaveText(/.+/);
  expect(await page.locator('#qr').boundingBox()).toEqual(codeBox);
  await alice.waitForTimeout(600);        // long enough for the display's echo
  expect(await alice.evaluate(() => window.__adds),
    'a render may only DRESS the tiles, never replace them').toBe(0);
  expect(await alice.evaluate(() =>
    window.__tile === [...document.querySelectorAll('.mode-opt')].find((n) => n.textContent.includes('Snow'))),
  'the pressed tile must be the same element afterwards').toBe(true);
});

test('the selected car turns through 24 complete frames and returns to its still angle', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const start = Date.now();
  await page.clock.install({ time: start });
  await page.clock.pauseAt(start + 60000);
  await page.goto('/controller/index.html?scenario=lobby-host&color=0');
  const spin = page.locator('.car-panel .carthumb:not(.carthumb--out) .carthumb__spin');
  await expect(spin).toHaveCount(1);
  await expect(spin).toHaveAttribute('data-frame', '0');
  const sheet = await page.evaluate(async (url) => {
    const img = new Image();
    img.src = url;
    await img.decode();
    return [img.naturalWidth, img.naturalHeight];
  }, builtImage('pit-pass/vehicle-gt.strip.own.webp'));
  expect(sheet).toEqual([6 * 625, 4 * 485]);
  await page.clock.runFor(10);
  for (let frame = 0; frame <= 24; frame++) {
    expect(await spin.getAttribute('data-frame')).toBe(String(frame % 24));
    await page.clock.runFor(125);
  }

  // A new selection starts its own turn, even mid-frame on the old clock.
  await page.clock.runFor(50);
  await page.locator('.car-opt').nth(1).evaluate(el => el.click());
  await expect(spin).toHaveAttribute('data-frame', '0');
  await page.clock.runFor(125);
  await expect(spin).toHaveAttribute('data-frame', '1');
});

test('picking a car re-dresses the tiles and the panel, and only the render it replaces fades', async ({ page }) => {
  // The car page's half of the same rule. Every tile used to be rebuilt whenever
  // the selection moved, so the names, the stat bars and the renders all cut at
  // once — and a fresh thumbnail re-ran its own still→spin handoff, flashing a
  // static frame before settling. Everything here is the tiles NOT being
  // rebuilt: the bars can only slide from one car's values to the next if they
  // are the same elements throughout.
  await page.setViewportSize({ width: 844, height: 390 });
  await page.goto('/controller/index.html?scenario=lobby-host&color=0');
  await page.waitForSelector('#carpick .car-opt .carthumb');

  const before = await page.evaluate(() => {
    const grid = document.getElementById('carpick');
    window.__adds = 0;
    new MutationObserver((ms) => {
      for (const m of ms) for (const n of m.addedNodes) {
        // a tile arriving is a rebuild; a THUMB arriving is the swap we want
        if (n.nodeType === 1 && n.classList.contains('car-opt')) window.__adds++;
      }
    }).observe(grid, { childList: true });
    // Where a render retired through the fade. Recorded HERE because the
    // layer lives for the length of its fade: a runner that looks for it after
    // the click is racing it, and loses whenever the machine is busy.
    window.__outs = [];
    new MutationObserver((ms) => {
      for (const m of ms) {
        if (m.target.classList.contains('carthumb--out')) {
          window.__outs.push(m.target.closest('.car-panel') ? 'panel' : 'tile');
        }
      }
    }).observe(grid, { subtree: true, attributeFilter: ['class'] });
    window.__fades = [];
    document.addEventListener('animationstart', (e) => {
      if (e.target.closest('#carpick')) window.__fades.push(e.animationName);
    }, true);
    // held by reference: the pips have to be the SAME nodes afterwards
    window.__tiles = [...grid.querySelectorAll('.car-opt')];
    window.__pips = [...grid.querySelectorAll('.stat__pips > i')];
    return {
      thumbs: grid.querySelectorAll('.carthumb').length,
      mine: grid.querySelector('.car-opt--mine').getAttribute('aria-label'),
      lit: window.__pips.map((i) => i.classList.contains('is-on'))
    };
  });

  await page.locator('#carpick .car-opt').nth(3).click();
  await expect(page.locator('#carpick .car-opt--mine')).not.toHaveAttribute('aria-label', before.mine);
  await expect.poll(() => page.evaluate(() => window.__fades.join(',')),
    { message: 'the render you left fades off the still replacing it' }).toContain('swap-out');

  const after = await page.evaluate(() => {
    const grid = document.getElementById('carpick');
    return {
      adds: window.__adds,
      outs: window.__outs.join(','),
      sameTiles: window.__tiles.every((t, k) => t === grid.querySelectorAll('.car-opt')[k]),
      samePips: window.__pips.every((i, k) => i === grid.querySelectorAll('.stat__pips > i')[k]),
      // the pips' fill carries a transition, which is what slides a re-rating
      moves: getComputedStyle(window.__pips[0], '::before').transitionProperty
    };
  });
  expect(after.adds, 'the tiles are dressed, never rebuilt').toBe(0);
  expect(after.sameTiles, 'the tile you pressed must survive its own tap').toBe(true);
  // The tiles keep their stills; the panel's car is the one that is swapped.
  expect(after.outs, 'one render fades, and it is the panel\'s').toBe('panel');
  expect(after.samePips, 'the pips must survive the pick, or they cannot light').toBe(true);
  expect(after.moves, 'a re-rated pip has to slide rather than cut').toContain('transform');

  // The retired renders leave on their own, and re-picking the SAME car swaps
  // nothing at all.
  await expect(page.locator('#carpick .carthumb--out')).toHaveCount(0);
  await expect(page.locator('#carpick .carthumb')).toHaveCount(before.thumbs);
  await page.locator('#carpick .car-opt').nth(3).click();
  await page.waitForTimeout(200);
  await expect(page.locator('#carpick .carthumb')).toHaveCount(before.thumbs);
  expect(await page.evaluate(() => window.__adds), 'a repick must not touch the grid').toBe(0);
});

test('a four-car TV with the original model ids gets four distinct working thumbnails', async ({ page, browser }) => {
  const room = await openDisplay(page);
  await page.evaluate(() => {
    const n = window.__net;
    n.skinNames = null;
    n.setChooser({
      cars: ['vehicle-racer-low', 'vehicle-speedster', 'vehicle-racer', 'vehicle-vintage-racer']
        .map((id, i) => ({ ...n.carChooser[i], id })),
    });
  });
  const phone = await joinController(browser, room, 'Ada');
  const tiles = phone.locator('#carpick .car-opt');
  await expect(tiles.locator('canvas[data-painted]')).toHaveCount(4);
  expect(await tiles.locator('canvas[data-car]').evaluateAll(els => els.map(el => el.dataset.car)))
    .toEqual(['vehicle-gt', 'vehicle-lemans', 'vehicle-stock', 'vehicle-jeep']);
  await tiles.nth(3).click();
  await phone.waitForFunction(() => document.querySelector(
    '.car-panel[data-car="3"] .carthumb:not(.carthumb--out) .carthumb__spin[data-frame]'));
  await page.waitForFunction(() => window.__net.flow.list().find(p => p.peerIndex === 1)?.carIndex === 3);
});

test('a colour dresses every car, a skin its own, and a taken colour is not on offer', async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await page.goto('/controller/index.html?scenario=lobby-host&color=0');
  await expect(page.locator('#carpick .car-panel .carthumb')).toHaveCount(1);
  const thumbs = await page.locator('#carpick .carthumb').count();
  const painted = (paint, n = thumbs) => expect(page.locator('#carpick .carthumb__still[data-painted$="' + paint + '"]')).toHaveCount(n);
  await painted('|0|0');
  const swatches = page.locator('#paintpick .swatch');
  await expect(swatches).toHaveCount(8);
  await expect(swatches.nth(1)).toBeDisabled();   // the next player's
  await expect(swatches.nth(1).locator('.swatch__taken')).toBeVisible();
  await expect(swatches.nth(4).locator('.swatch__taken')).toBeHidden();
  await swatches.nth(4).click();
  await expect(swatches.nth(4)).toHaveAttribute('aria-current', 'true');
  await painted('|4|0');
  await page.getByLabel('Stripes skin').click();
  const worn = page.locator('#skinpick .swatch[aria-current]');
  await expect(worn).toHaveAttribute('aria-label', 'Stripes skin');
  await painted('|4|1', 2);   // the car's tile and the panel
  await painted('|4|0', thumbs - 2);
  await page.locator('#carpick .car-opt').nth(1).click();
  await expect(worn).toHaveAttribute('aria-label', 'Original skin');
  await page.getByLabel('Slash skin').click();
  await expect(worn).toHaveAttribute('aria-label', 'Slash skin');
  // The turning car is painted again where it stands: the same element, still turning.
  const spin = page.locator('.car-panel .carthumb__spin').first();   // the old skin is swept off over it
  await expect(spin).toHaveAttribute('data-frame', /[1-9]/);
  await spin.evaluate((e) => { window.__spin = e; window.__at = Number(e.dataset.frame); });
  await page.getByLabel('Voltage skin').click();
  await expect(page.locator('.car-panel .carthumb--out')).toHaveCount(0);
  expect(await spin.evaluate((e) => e === window.__spin && (e.dataset.frame - window.__at + 24) % 24 < 12), 'a skin leaves the turn alone').toBe(true);
  await page.getByLabel('Slash skin').click();
  await page.locator('#carpick .car-opt').nth(0).click();
  await expect(worn).toHaveAttribute('aria-label', 'Stripes skin');   // each car keeps the one it was given
  await painted('|4|1', 3);
  const inside = await page.$$eval('#paintpick button, #skinpick button', (els) => els.every((b) => {
    const r = b.getBoundingClientRect();
    return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
  }));
  expect(inside, 'every control is on the glass').toBe(true);
});

test('a skin whose turning picture will not load stands still in it, not turning in the last one', async ({ page }) => {
  await page.route(builtImage('pit-pass/vehicle-gt.strip.1.webp'), (route) => route.abort());
  await page.goto('/controller/index.html?scenario=lobby-host&color=0');
  await page.locator('#carpick .car-opt').first().click();
  const panel = page.locator('.car-panel .carthumb:not(.carthumb--out)');
  const still = panel.locator('.carthumb__still');
  await expect(still).toHaveCSS('opacity', '0');   // turning
  await page.locator('#skinpick .swatch').nth(1).click();
  await expect(still).toHaveCSS('opacity', '1');
  await expect(still).toHaveAttribute('data-painted', /\|1$/);
  await page.locator('#skinpick .swatch').nth(2).click();
  await expect(still).toHaveCSS('opacity', '0');
});

test('every car on the podium is painted, the computer\'s too', async ({ page }) => {
  await page.goto('/?scenario=podium&players=1');
  const cars = page.locator('.car-model');
  await expect(cars).toHaveCount(3);
  await expect.poll(() => cars.evaluateAll((els) => els.filter((el) => el.dataset.painted !== el.dataset.art).length)).toBe(0);
});

test('a colour picked on the phone paints the car on the TV and leaves everyone else\'s choice', async ({ page, browser }) => {
  const room = await openDisplay(page);
  const alice = await joinController(browser, room, 'Alice');
  const bob = await joinController(browser, room, 'Bob');
  const cars = () => page.evaluate(() => window.__lobbyDemo.field.filter((p) => p.player).map((p) => `${p.id} ${p.colorIndex}`));
  await expect.poll(cars).toEqual(['demo-0 0', 'demo-1 1']);
  await alice.locator('#paintpick .swatch').nth(5).click();
  await alice.getByLabel('Stripes skin').click();
  const seat = page.locator('.seat', { hasText: 'Alice' }).locator('.car-model');
  await expect(seat).toHaveAttribute('data-art', /\|5\|1$/);
  await expect.poll(() => page.evaluate(() => [...window.__scene.cars.values()]
    .some((c) => c.name === 'Alice' && c.colorIndex === 5 && c.skinIndex === 1))).toBe(true);
  expect(await cars(), 'the car she had is the one painted').toEqual(['demo-0 5', 'demo-1 1']);
  await expect(bob.locator('#paintpick .swatch').nth(5)).toBeDisabled();
  await expect(bob.locator('#paintpick .swatch').nth(0)).toBeEnabled();   // Alice's old one is free
});

test('a guest who kept the default car can come back first without changing cars', async ({ page, browser }) => {
  const room = await openDisplay(page);
  const alice = await joinController(browser, room, 'Alice');
  const bob = await joinController(browser, room, 'Bob');
  const car = () => page.evaluate(() => {
    const p = window.__lobbyDemo.field.find(c => c.player && c.name === 'Bob');
    return p && [p.id, p.carIndex, p.skinIndex, p.colorIndex];
  });
  await expect.poll(car).toBeTruthy();
  const before = await car();
  await bob.click('#lobby-close');
  await alice.click('#lobby-close');
  await page.waitForFunction(() => window.__net.flow.size === 0);
  await bob.click('#join-btn');
  await expect.poll(car).toEqual(before);
});

test('leaving the lobby frees the seat and keeps the last car in the preview', async ({ page, browser }) => {
  const room = await openDisplay(page);
  const alice = await joinController(browser, room, 'Alice');
  await alice.locator('#carpick .car-opt').nth(4).click();
  await alice.locator('#paintpick .swatch').nth(5).click();
  await alice.locator('#skinpick .swatch').nth(2).click();

  const preview = () => page.evaluate(() => {
    const car = window.__scene.cars.get('demo-0');
    if (!car) return null;
    const { carIndex, colorIndex, skinIndex, player, name } = car;
    return { carIndex, colorIndex, skinIndex, player, name };
  });
  const pick = { carIndex: 4, colorIndex: 5, skinIndex: 2 };
  await expect.poll(preview).toEqual({ ...pick, player: true, name: 'Alice' });
  await alice.click('#lobby-close');
  await expect(page.locator('#players .seat', { hasText: 'Alice' })).toHaveCount(0);
  await expect.poll(preview).toEqual({ ...pick, player: false, name: expect.not.stringMatching(/Alice/) });
});

test('join and rejoin show the saved car in one step and deal Random only once', async ({ page, browser }) => {
  const room = await openDisplay(page);
  await page.waitForFunction(() => window.__lobbyDemo.active);
  const slot = await page.evaluate(() => {
    // Record intermediate swaps too. A check of the final car alone misses
    // a default model flashing on screen and a second car being repainted.
    const demo = window.__lobbyDemo;
    window.__swaps = [];
    const swap = demo.swapCar.bind(demo);
    demo.swapCar = (id, car) => {
      const { player, carIndex, colorIndex, skinIndex } = car;
      window.__swaps.push({ id, player, carIndex, colorIndex, skinIndex });
      swap(id, car);
    };
    return demo.field.find(p => p.colorIndex === 5).id;
  });
  const phone = await browser.newPage({ viewport: { width: 844, height: 390 } });
  const requests = [];
  phone.on('websocket', ws => ws.on('framesent', ({ payload }) => {
    const type = JSON.parse(String(payload)).data?.type;
    if (['set_car', 'set_paint', 'select_mode'].includes(type)) requests.push(type);
  }));
  await phone.addInitScript(() => {
    localStorage.setItem('tinytrack_seen_help', '1');
    localStorage.setItem('tinytrack_input', 'buttons');
    localStorage.setItem('tinytrack_car', '4');
    localStorage.setItem('tinytrack_skins', JSON.stringify({ 'vehicle-vintage': 2 }));
    localStorage.setItem('tinytrack_paint', JSON.stringify({ colorIndex: 5 }));
    localStorage.setItem('tinytrack_mode', JSON.stringify({ mode: 'random', randomRaces: 4 }));
  });
  await phone.goto(`/${room}`);
  await phone.fill('#name-input', 'Alice');
  const pick = { id: slot, carIndex: 4, colorIndex: 5, skinIndex: 2 };
  for (let visit = 0; visit < 2; visit++) {
    await phone.click('#join-btn');
    await expect(phone.locator('#lobby')).toBeVisible();
    // Let the newly dealt circuit finish loading before testing the
    // in-place handoff. A track change itself installs a whole new field.
    await page.waitForFunction(() => window.__net.mode === 'random' && window.__lobbyDemo.active &&
      window.__lobbyDemo.track.id === window.__net.trackId && window.__scene.sceneBuilt());
    await expect(page.locator('.seat', { hasText: 'Alice' }).locator('.car-model')).toHaveAttribute('data-art', /\|5\|2$/);
    await phone.click('#lobby-close');
    await expect(phone.locator('#name')).toBeVisible();
    await page.waitForFunction(() => !window.__net.mode && !window.__net.flow.size);
    expect(requests.splice(0)).toEqual(['select_mode']);
    expect(await page.evaluate(() => window.__swaps.splice(0))).toEqual([
      { ...pick, player: true }, { ...pick, player: false }
    ]);
  }
});

test('a saved skin the phone cannot read is its own livery, not asked for on every push', async ({ page, browser }) => {
  const room = await openDisplay(page);
  const context = await browser.newContext({ viewport: { width: 844, height: 390 } });
  await context.addInitScript(() => {
    localStorage.setItem('tinytrack_seen_help', '1');
    localStorage.setItem('tinytrack_skins', '{"vehicle-gt":"1"}');
  });
  const phone = await context.newPage();
  let asked = 0;
  phone.on('websocket', (ws) => ws.on('framesent', ({ payload }) => { if (String(payload).includes('set_car')) asked++; }));
  await phone.goto(`/${room}`);
  await phone.fill('#name-input', 'Zoe');
  await phone.click('#join-btn');
  await expect(phone.locator('#skinpick .swatch').first()).toHaveAttribute('aria-current', 'true');
  await phone.waitForTimeout(1000);
  expect(asked).toBeLessThan(2);
});

test('Surprise me lands on another car, a touch lands it at once, and ready takes it away', async ({ page, browser }) => {
  const roomCode = await openDisplay(page);
  const alice = await joinByTouch(browser, roomCode, 'Alice');
  const bob = await joinByTouch(browser, roomCode, 'Bob');
  const mine = () => bob.locator('.car-opt--mine').getAttribute('aria-label');
  const seated = () => page.locator('#players .seat .car-model').nth(1).getAttribute('data-car');
  const [car, seat] = [await mine(), await seated()];

  await tap(bob, '#surprise-btn');
  await expect.poll(mine).not.toBe(car);
  await expect.poll(seated, { message: 'the display seats the car it landed on' }).not.toBe(seat);
  await expect(bob.locator('.car-opt[aria-current]')).toHaveCount(1);

  // A tile tapped while it runs is the pick, not the car it was running to.
  await tap(bob, '#surprise-btn');
  await tap(bob, '.car-opt >> nth=2');
  await bob.waitForTimeout(1600);
  await expect(bob.locator('.car-opt').nth(2)).toHaveClass(/car-opt--mine/);
  await expect(bob.locator('.car-opt').nth(2)).toHaveAttribute('aria-current', 'true');

  await tap(bob, '#ready-btn');
  await expect(bob.locator('#surprise-btn')).toBeHidden();
  await expect(alice.locator('#surprise-btn')).toBeVisible();
});

// The phone page is updated before the TV apps are, so it keeps playing with the
// ones already installed: four cars, in their own colours, and no paint on offer.
test('a phone offers what an older TV app has: its cars, no colours, no skins', async ({ page, browser }) => {
  const room = await openDisplay(page);
  const older = { newContext: async (options) => {
    const context = await browser.newContext(options);
    await context.addInitScript(() => {
      const parse = JSON.parse;
      JSON.parse = (...args) => parse(args[0], (key, value) => {
        if (!value?.skins || !value.cars) return value;
        const { skins: _, ...rest } = value;
        const jeep = { ...value.cars[3], id: 'vehicle-jeep' };   // Rumble, as it was then
        return { ...rest, cars: [...value.cars.slice(0, 3), jeep] };
      });
    });
    return context;
  } };
  const phone = await joinController(older, room, 'Alice');
  await expect(phone.locator('.car-opt__name')).toHaveText(['Dash', 'Bolt', 'Carve', 'Rumble']);
  await expect(phone.locator('#paintpick')).toBeHidden();
  await expect(phone.locator('#skinpick')).toBeHidden();
  await phone.locator('.car-opt').nth(3).click();
  await expect(phone.locator('.car-panel .carthumb:not(.carthumb--out) .carthumb__spin')).toHaveAttribute('data-frame', /[1-9]/);
  await expect(phone.locator('.car-panel [data-car]').first()).toHaveAttribute('data-car', 'vehicle-jeep');
  await expect(page.locator('.seat', { hasText: 'Alice' }).locator('.car-model')).toHaveAttribute('data-car', 'vehicle-rally');
});
