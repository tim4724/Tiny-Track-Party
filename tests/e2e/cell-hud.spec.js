const { test, expect, openDisplay, joinController, startRace, waitForRacing } = require('./helpers');

test('split-screen HUD reuses a stable layout and positions replacement cards', async ({ page }) => {
  await page.goto('/?scenario=racing&track=tidepool&players=4');
  await page.waitForFunction(() => window.__scene?.cars.size && window.__scene.sceneBuilt());
  await expect(page.locator('.cell-label:visible')).toHaveCount(4);
  const result = await page.evaluate(async () => {
    const scene = window.__scene;
    const id = scene._order[0];
    const display = scene.display;
    const rects = display.cellRects.bind(display);
    let reads = 0;
    display.cellRects = (n) => { reads++; return rects(n); };
    const frame = () => new Promise(requestAnimationFrame);
    for (let i = 0; i < 6; i++) await frame();
    const stable = reads;
    const card = () => {
      const el = document.createElement('div');
      el.className = 'cell-reconnect';
      scene.setCarReconnect(id, el);
      return el;
    };
    const first = card();
    await frame();
    const second = card();
    await frame();
    return { stable, first: first.style.left, second: second.style.left };
  });
  expect(result.stable).toBe(0);
  expect(result.first).not.toBe('');
  expect(result.second).toBe(result.first);
  await page.setViewportSize({ width: 960, height: 540 });
  await expect.poll(() => page.locator('.cell-reconnect').evaluate((el) => el.style.left))
    .not.toBe(result.first);
});

test('solo rejoin keeps the shared buttons above the code', async ({ page }) => {
  await page.goto('/?scenario=reconnect&players=1');
  const card = page.locator('.cell-reconnect');
  await expect(card).toBeVisible({ timeout: 20000 });
  const controls = await page.locator('#corner-btns').boundingBox();
  const box = await card.boundingBox();
  expect(controls.y + controls.height).toBeLessThan(box.y);
  await expect(card).toBeInViewport({ ratio: 1 });
});

test('three drivers share positions in the unused quadrant and keep item slots clear', async ({ page }) => {
  await page.goto('/?scenario=racing&track=ribbon&players=3');
  await expect(page.locator('.race-spare .standings .car-model')).toHaveCount(3);
  await expect(page.locator('.race-spare .track-map')).toBeVisible();
  await expect(page.locator('.race-spare strong')).toHaveText('Ribbon');
  const metrics = await page.evaluate(() => {
    const spare = document.querySelector('.race-spare').getBoundingClientRect();
    const instruments = [...document.querySelectorAll('.cell-label')].map(label => {
      const item = label.querySelector('.cell-label__item').getBoundingClientRect();
      const name = label.querySelector('.cell-label__name').getBoundingClientRect();
      return { item: item.height, gap: item.top - name.bottom, left: item.left - name.left };
    });
    return { x: spare.left / innerWidth, y: spare.top / innerHeight, instruments };
  });
  expect(metrics.x).toBeCloseTo(.5, 2);
  expect(metrics.y).toBeCloseTo(.5, 2);
  expect(metrics.instruments).toHaveLength(3);
  for (const m of metrics.instruments) {
    expect(m.item).toBeGreaterThan(85);
    expect(m.gap).toBeGreaterThan(0);
    expect(Math.abs(m.left)).toBeLessThan(3);
  }

  // A wide, short viewport caps the picture width. Size the standings
  // to the remaining quadrant even when the cars have room to grow.
  await page.setViewportSize({ width: 1600, height: 640 });
  const spare = page.locator('.race-spare');
  await expect(spare).toHaveCSS('height', '320px');
  await expect(spare.locator('.standings > div')).toHaveCount(3);
  expect(await spare.evaluate(panel => {
    const bounds = panel.getBoundingClientRect();
    return [...panel.querySelectorAll('.standings, .standings .car-model, .track-map')].every(el => {
      const box = el.getBoundingClientRect();
      return box.top >= bounds.top && box.bottom <= bounds.bottom;
    });
  })).toBe(true);
});

test('three-player dividers keep the same thickness across the map', async ({ page }) => {
  await page.goto('/?scenario=racing&track=tidepool&players=3&dpr=0.75');
  const panel = page.locator('.race-spare');
  await expect(panel).toBeVisible({ timeout: 20000 });
  // The overlay is visible before the scene's entrance fade has finished.
  // A fast GPU can otherwise capture the black divider composited on white.
  await expect(page.locator('#scene')).toHaveCSS('opacity', '1');
  for (const [width, height] of [[1280, 720], [1600, 640]]) {
    await page.setViewportSize({ width, height });
    await expect(panel).toHaveCSS('height', height / 2 + 'px');
    // Sample the composited screen. The canvas alone cannot see a panel
    // covering half the divider, and the panel alone cannot see the cameras.
    const clip = { x: width / 2 - 40, y: height / 2 - 40, width: 80, height: 80 };
    const png = await page.screenshot({ clip, scale: 'css' });
    const widths = await page.evaluate(async data => {
      const image = new Image();
      image.src = 'data:image/png;base64,' + data;
      await image.decode();
      const ctx = document.createElement('canvas').getContext('2d');
      ctx.drawImage(image, 0, 0);
      const pixels = ctx.getImageData(0, 0, 80, 80).data;
      const black = (x, y) => {
        const i = (80 * y + x) * 4;
        return Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) < 8;
      };
      const range = Array.from({ length: 20 }, (_, i) => i);
      // Count continuous black strips on each of the four arms.
      return [0, 60].flatMap(start => [
        range.filter(i => range.every(j => black(30 + i, start + j))).length,
        range.filter(i => range.every(j => black(start + j, 30 + i))).length
      ]);
    }, png.toString('base64'));
    expect(widths[0]).toBeGreaterThan(0);
    expect(new Set(widths).size).toBe(1);
  }
});

test('resizing a held countdown keeps each signal above its driver', async ({ page }) => {
  await page.goto('/?scenario=countdown&players=4&track=powder');
  await page.waitForFunction(() => window.__scene?.cars.size && window.__scene.sceneBuilt());
  const lights = page.locator('.cd-steps');
  await expect(lights).toHaveCount(4);
  await page.setViewportSize({ width: 960, height: 600 });
  const boxes = await lights.evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect().toJSON()));
  boxes.forEach((b, i) => {
    expect(Math.abs(b.left + b.width / 2 - (i % 2 ? 720 : 240))).toBeLessThan(2);
    expect(b.top).toBeGreaterThan(i < 2 ? 0 : 300);
    expect(b.bottom).toBeLessThan(i < 2 ? 300 : 600);
  });
});

test('two-player HUD stays inside the cameras with the shared controls in one upper-right row', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/?scenario=racing&track=powder&players=2');
  await page.waitForFunction(() => window.__scene?.cars.size && window.__scene.sceneBuilt());
  await expect(page.locator('.cell-rank:visible')).toHaveCount(2);
  await expect(page.locator('.cell-rank .car-model, .race-spare .track-map')).toHaveCount(0);
  await expect(page.locator('.cell-rank__lap')).toHaveText([/Lap/, /Lap/]);
  const views = await page.evaluate(() => {
    const scene = window.__scene;
    return scene.cellBoxes().map((cell, i) => {
      const car = scene.cars.get(scene._order[i]);
      const name = car.label.getBoundingClientRect();
      const item = car.itemEl.getBoundingClientRect();
      const rank = car.placeEl.getBoundingClientRect();
      return {
        side: cell.x,
        inside: [name, item, rank].every(box => box.left >= cell.x && box.right <= cell.x + cell.w &&
          box.top >= cell.y && box.bottom <= cell.y + cell.h / 2),
        across: name.right < rank.left
      };
    });
  });
  expect(views).toHaveLength(2);
  for (const view of views) {
    expect(view.side).toBeGreaterThan(0);
    expect(view.inside && view.across).toBe(true);
  }

  const controls = page.locator('#corner-btns');
  await expect(controls.locator('button:visible')).toHaveCount(2);
  const atTopRight = () => controls.evaluate(el => {
    const box = el.getBoundingClientRect();
    const keys = [...el.querySelectorAll('button:not(.hidden)')].map(btn => btn.getBoundingClientRect());
    return box.top < innerHeight * .05 && innerWidth - box.right < innerWidth * .05 &&
      keys.every((key, i) => key.top === keys[0].top && (!i || keys[i-1].right <= key.left));
  });
  expect(await atTopRight()).toBe(true);
  await expect(controls).toHaveCSS('opacity', '0', { timeout: 10000 });
  await page.mouse.move(80, 80);
  await expect(controls).toHaveCSS('opacity', '1');
  // Pause joins the same row, even when the black margin is narrower than the row.
  await page.locator('#pause-btn').evaluate(button => button.classList.remove('hidden'));
  for (const [width, height] of [[1280, 720], [1600, 640], [640, 360]]) {
    await page.setViewportSize({ width, height });
    await expect.poll(atTopRight).toBe(true);
  }
});

test('the three-player minimap follows the live session on the HUD tick', async ({ page, browser }) => {
  const code = await openDisplay(page);
  const host = await joinController(browser, code, 'Mia');
  const theo = await joinController(browser, code, 'Theo');
  const ava = await joinController(browser, code, 'Ava');
  await startRace(host, [theo, ava]);
  await waitForRacing(page);
  const dots = page.locator('.track-map__driver:visible');
  await expect(dots).toHaveCount(3);
  const positions = () => dots.evaluateAll(nodes => nodes.map(dot => dot.style.offsetDistance));
  const start = await positions();
  await expect.poll(positions).not.toEqual(start);
  const matches = await page.evaluate(() => {
    const scene = window.__scene;
    const cars = window.__session().getSnapshot().cars;
    return scene._order.map(id => {
      const read = scene.display.carWorldPosition(id);
      const pos = cars.find(car => car.id === id).pose.pos;
      return Math.hypot(read.x - pos.x, read.z - pos.z);
    });
  });
  expect(matches).toHaveLength(3);
  for (const error of matches) expect(error).toBeLessThan(.001);
});

test('three-player dots move with the field and the standings slide on an overtake', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/?scenario=racing&track=ribbon&players=3');
  const dots = page.locator('.track-map__driver');
  await expect(dots).toHaveCount(3);
  const positions = () => dots.evaluateAll(nodes => nodes.map(dot => dot.style.offsetDistance));
  const initial = await positions();
  expect(new Set(initial).size).toBe(3);
  await expect.poll(positions).not.toEqual(initial);
  // Measure the rendered centers during motion, including a bunched start.
  // A transform tween between two valid positions can cut across a bend.
  const onRoad = await dots.evaluateAll(async nodes => {
    const svg = nodes[0].ownerSVGElement;
    const road = svg.querySelector('.track-map__road');
    for (let frame = 0; frame < 12; frame++) {
      await new Promise(requestAnimationFrame);
      const toMap = svg.getScreenCTM().inverse();
      for (const dot of nodes) {
        const box = dot.getBoundingClientRect();
        const center = new DOMPoint(box.x + box.width / 2, box.y + box.height / 2);
        if (!road.isPointInStroke(center.matrixTransform(toMap))) return false;
      }
    }
    return true;
  });
  expect(onRoad).toBe(true);
  const result = await page.evaluate(async () => {
    const scene = window.__scene;
    scene.onFrame = null; // hold the race while feeding two known HUD samples
    const paint = positions => scene._order.forEach((id, i) =>
      scene.setCarHud(id, { position: positions[i], lap: 1, totalLaps: 3 }));
    const rows = [...document.querySelectorAll('.standings > div')];
    const frame = () => new Promise(requestAnimationFrame);
    const settle = async () => {
      await frame();
      await frame();
      const moves = rows.flatMap(row => row.getAnimations());
      await Promise.all(moves.map(move => move.finished));
      return moves.length;
    };
    paint([1, 3, 5]);
    await settle();
    paint([3, 1, 5]);
    const moves = await settle();
    return {
      moves,
      order: rows.map(row => row.getBoundingClientRect().top),
      colors: rows.map(row => row.style.getPropertyValue('--c')),
      dots: [...document.querySelectorAll('.track-map__driver')].map(dot => dot.getAttribute('fill'))
    };
  });
  expect(result.moves).toBe(2);
  expect(result.order[1]).toBeLessThan(result.order[0]);
  expect(result.order[0]).toBeLessThan(result.order[2]);
  expect(result.dots).toEqual(result.colors);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(page.locator('.standings > div').first()).toHaveCSS('transition-duration', '0s');
  await expect(dots.first()).toHaveCSS('transition-duration', '0s');
});

test('floating badges match their HUD colours and keep pointers centred in a pack', async ({ page }) => {
  await page.goto('/?scenario=racing&track=powder&players=3');
  await expect(page.locator('.cell-label__name:visible')).toHaveCount(3);
  const check = await page.evaluate(() => {
    const scene = window.__scene;
    const ids = scene._order;
    const slots = scene.display.slotIds();
    const [first, second] = ids.slice(1).map(id => slots.indexOf(id));
    // Give the two rivals nearby roof anchors inside the first camera.
    scene.display.nameTags = () => [0, first, .27, .29, 1, 1, 0, second, .315, .29, 1, 1];
    scene._paintNameTags(ids);
    const tags = [...document.querySelectorAll('.name-tag')].filter(el =>
      getComputedStyle(el).visibility === 'visible' && el.offsetWidth);
    const [a, b] = tags.map(tag => tag.firstElementChild.getBoundingClientRect());
    const same = tags.map((tag, i) => {
      const field = scene.cars.get(ids[i + 1]).label.querySelector('.cell-label__name');
      const badge = tag.firstElementChild;
      const fill = getComputedStyle(badge).backgroundColor;
      const box = tag.getBoundingClientRect();
      return badge.textContent === field.textContent &&
        fill === getComputedStyle(field).backgroundColor &&
        fill === getComputedStyle(tag, '::after').borderTopColor &&
        Math.abs((box.left + box.right) / 2 - [.27, .315][i] * innerWidth) < 1;
    });
    const fills = tags.map(tag => getComputedStyle(tag.firstElementChild).backgroundColor);
    return { same, gap: b.left - a.right, fills };
  });
  expect(check.same).toEqual([true, true]);
  expect(check.fills[0]).not.toBe(check.fills[1]);
  expect(check.gap).toBeGreaterThan(0);
});
