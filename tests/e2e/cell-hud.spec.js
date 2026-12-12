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
