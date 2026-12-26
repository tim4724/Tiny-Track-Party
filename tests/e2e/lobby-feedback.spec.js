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
// Neither is reachable from the gallery — a scenario does not wire the host
// stepper — so this is the only place either can be caught.
const { test, expect, openDisplay, joinController } = require('./helpers');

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
  const sheet = await page.evaluate(async () => {
    const img = new Image();
    img.src = '/assets/pit-pass/' + window.CAR_MODELS[0] + '.strip.own.webp';
    await img.decode();
    return [img.naturalWidth, img.naturalHeight];
  });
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
      // the pips carry a transition, which is what turns a re-rating into a fade
      moves: getComputedStyle(window.__pips[0]).transitionProperty
    };
  });
  expect(after.adds, 'the tiles are dressed, never rebuilt').toBe(0);
  expect(after.sameTiles, 'the tile you pressed must survive its own tap').toBe(true);
  // The tiles keep their stills; the panel's car is the one that is swapped.
  expect(after.outs, 'one render fades, and it is the panel\'s').toBe('panel');
  expect(after.samePips, 'the pips must survive the pick, or they cannot light').toBe(true);
  expect(after.moves, 'a re-rated pip has to fade rather than cut').toContain('background');

  // The retired renders leave on their own, and re-picking the SAME car swaps
  // nothing at all.
  await expect(page.locator('#carpick .carthumb--out')).toHaveCount(0);
  await expect(page.locator('#carpick .carthumb')).toHaveCount(before.thumbs);
  await page.locator('#carpick .car-opt').nth(3).click();
  await page.waitForTimeout(200);
  await expect(page.locator('#carpick .carthumb')).toHaveCount(before.thumbs);
  expect(await page.evaluate(() => window.__adds), 'a repick must not touch the grid').toBe(0);
});

test('a colour and a skin dress the picked car alone, and a taken colour is not on offer', async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await page.goto('/controller/index.html?scenario=lobby-host&color=0');
  const still = (box) => page.locator(box + ' .carthumb__still');
  // The tile and the panel wear it; every other car stands in its own.
  const painted = async (paint) => {
    for (const box of ['.car-opt--mine', '.car-panel']) await expect(still(box)).toHaveAttribute('data-painted', new RegExp(paint.replaceAll('|', '\\|') + '$'));
    for (const i of [1, 7]) await expect(still(`.car-opt:nth-child(${i + 1})`)).toHaveAttribute('data-painted', new RegExp(`\\|${i}\\|0$`));
  };
  await painted('|0|0');
  const swatches = page.locator('#paintpick .swatch');
  await expect(swatches).toHaveCount(8);
  await expect(swatches.nth(1)).toBeDisabled();   // the next player's
  await expect(swatches.nth(1).locator('.swatch__taken')).toBeVisible();
  await expect(swatches.nth(4).locator('.swatch__taken')).toBeHidden();
  await swatches.nth(4).click();
  await expect(swatches.nth(4)).toHaveAttribute('aria-current', 'true');
  await painted('|4|0');
  await page.getByLabel('Next skin').click();
  await expect(page.locator('#skinpick .skinstep__name')).toHaveText('Stripes');
  await painted('|4|1');
  const inside = await page.$$eval('#paintpick button, #skinpick button', (els) => els.every((b) => {
    const r = b.getBoundingClientRect();
    return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
  }));
  expect(inside, 'every control is on the glass').toBe(true);
});

test('a colour picked on the phone paints the car on the TV and leaves everyone else\'s choice', async ({ page, browser }) => {
  const room = await openDisplay(page);
  const alice = await joinController(browser, room, 'Alice');
  const bob = await joinController(browser, room, 'Bob');
  await alice.locator('#paintpick .swatch').nth(5).click();
  await alice.getByLabel('Next skin').click();
  const seat = page.locator('.seat', { hasText: 'Alice' }).locator('.car-model');
  await expect(seat).toHaveAttribute('data-art', /\|5\|1$/);
  await expect.poll(() => page.evaluate(() => [...window.__scene.cars.values()]
    .some((c) => c.name === 'Alice' && c.colorIndex === 5 && c.skinIndex === 1))).toBe(true);
  await expect(bob.locator('#paintpick .swatch').nth(5)).toBeDisabled();
  await expect(bob.locator('#paintpick .swatch').nth(0)).toBeEnabled();   // Alice's old one is free
});

test('a car brings its own colour to the TV until the player picks one', async ({ page, browser }) => {
  const room = await openDisplay(page);
  const alice = await joinController(browser, room, 'Alice');
  await joinController(browser, room, 'Bob');
  const art = page.locator('.seat', { hasText: 'Alice' }).locator('.car-model');
  const car = (i) => alice.locator('#carpick .car-opt').nth(i);
  await car(4).click();
  await expect(art).toHaveAttribute('data-art', /\|4\|$/);
  await car(1).click();                                          // Bob's colour: hers stays
  await expect(alice.locator('.car-opt--mine')).toHaveAttribute('aria-label', 'Bolt');
  await expect(art).toHaveAttribute('data-art', /lemans.*\|4\|$/);
  await alice.locator('#paintpick .swatch').nth(5).click();
  await car(6).click();                                          // her own pick outlives the car
  await expect(art).toHaveAttribute('data-art', /hotrod.*\|5\|$/);
});
