const { test, expect } = require('./helpers');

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

test('three drivers share positions in the unused quadrant and keep item slots clear', async ({ page }) => {
  await page.goto('/?scenario=racing&track=ribbon&players=3');
  await expect(page.locator('.race-spare .standings img')).toHaveCount(3);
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
    return [...panel.querySelectorAll('.standings, .standings img, .track-map')].every(el => {
      const box = el.getBoundingClientRect();
      return box.top >= bounds.top && box.bottom <= bounds.bottom;
    });
  })).toBe(true);
});

test('resizing a held countdown keeps each signal above its driver', async ({ page }) => {
  await page.goto('/?scenario=countdown&players=4&track=powder');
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
