const { test, expect } = require('./helpers');

// Use the capture clock to cover a whole cup without making CI render a
// hundred seconds of split-screen. The results DOM runs on browser timers.
async function openChain(page, query) {
  const start = Date.now();
  await page.clock.install({ time: start });
  await page.addInitScript({ path: require.resolve('../../scripts/lib/frame-gate.js') });
  await page.goto('/?scenario=chain&players=3&fixedstep=30' + query);
  await page.waitForFunction(() => window.__preview?.phase && window.__scene.sceneBuilt(),
    null, { polling: 100, timeout: 30000 });
  await page.clock.pauseAt(start + 60000);
}

async function step(page, frames) {
  await page.clock.runFor(Math.round(frames * 1000 / 30));
  return page.evaluate(async count => {
    const scene = window.__scene;
    for (let i = 0; i < count; i++) {
      scene.setUndrawn(i !== count - 1);
      scene.start();
      scene.pauseAfterFrame();
      window.__pump(1000 / 30);
      if (!scene.sceneBuilt()) await scene._rebuilding;
    }
    return window.__preview.phase();
  }, frames);
}

test('chain plays welcome, lobby and four scored races before restarting from the podium', async ({ page }) => {
  await openChain(page, '');
  expect(await step(page, 1)).toBe('welcome');
  expect(await step(page, 180)).toBe('lobby');
  await expect(page.locator('.seat:not(.seat--open) .seat__name')).toHaveText(['Mia', 'Theo', 'Ava']);
  expect(await step(page, 60)).toBe('race');
  const tracks = ['tidepool', 'cove', 'driftwood', 'riptide'];
  for (const [i, track] of tracks.entries()) {
    expect(await page.evaluate(() => window.__scene.track.id)).toBe(track);
    await expect(page.locator('.cd-race').first()).toHaveText(i === 3 ? 'Final race' : `Race ${i + 1} of 4`);
    expect(await step(page, 335)).toBe('flourish');
    await expect(page.locator('.cell-finish')).toHaveCount(3);
    expect(await step(page, 90)).toBe(i === 3 ? 'podium' : 'board');
    await expect(page.locator('#results-sub')).toContainText(`Race ${i + 1} of 4`);
    await expect(page.locator('.res-time')).toHaveText(Array(8).fill(/^\d+\.\ds$/));
    await step(page, 150);
    const total = await page.locator('.res-pts').evaluateAll(nodes =>
      nodes.reduce((sum, node) => sum + parseInt(node.textContent, 10), 0));
    // The full field scores once per race, including the CPU finishers.
    expect(total).toBe(58 * (i + 1));
    if (i < 3) {
      await expect(page.locator('#results-title')).toHaveText('Standings');
      await expect(page.locator('#results-next b')).toHaveText(new RegExp(tracks[i + 1], 'i'));
      // The next circuit has already been built behind the visible board.
      expect(await page.evaluate(() => window.__scene.track.id)).toBe(tracks[i + 1]);
      const progress = () => page.locator('.next-race-fill').evaluate(el =>
        el.getBoundingClientRect().width / el.parentElement.getBoundingClientRect().width);
      const halfway = await progress();
      expect(halfway).toBeGreaterThan(0);
      expect(halfway).toBeLessThan(1);
      expect(await step(page, 120)).toBe('board');
      expect(await progress()).toBeGreaterThan(halfway);
      expect(await step(page, 30)).toBe('race');
      await expect(page.locator('.next-race-fill')).toHaveCount(0);
    }
  }
  await expect(page.locator('#results-title')).toHaveText('Beach Cup champion');
  await expect(page.locator('#results-next')).toBeHidden();
  await expect(page.locator('.is-medal-1')).toHaveCount(1);
  expect(await step(page, 160)).toBe('welcome');
  expect(await step(page, 100)).toBe('lobby');
  await expect(page.locator('.cell-label, .cell-finish')).toHaveCount(0);
});

test('trailer launches skip the intro and a late start uses the selected cup', async ({ page }) => {
  await openChain(page, '&track=avalanche&countdown=0');
  // A paint while the grid is still loading must not consume a trailer step.
  await page.evaluate(() => {
    const scene = window.__scene;
    scene.sceneBuilt = () => false;
    try { window.__pump(1000 / 30); } finally { delete scene.sceneBuilt; }
  });
  expect(await page.evaluate(() => window.__preview.steps())).toBe(0);
  expect(await step(page, 1)).toBe('race');
  expect(await page.evaluate(() => window.__preview.steps())).toBe(1);
  expect(await step(page, 430)).toBe('podium');
  await step(page, 150);
  await expect(page.locator('#results-title')).toHaveText('Snow Cup champion');
});
