const { test, expect } = require('./helpers');

test('keyboard solo can race on a track outside the phone picker', async ({ page }) => {
  await page.addInitScript(() => { window.__countdownSeconds = 1; });
  await page.goto('/?solo=2&track=gym&bots=0&laps=1');
  await page.waitForFunction(() => window.__session?.()?.racing, null, { timeout: 45000 });
  expect(await page.evaluate(() => ({
    track: window.__track.id,
    laps: window.__track.totalLaps,
    cars: window.__session().carIds()
  }))).toEqual({ track: 'gym', laps: 1, cars: [1] });

  await expect(page.locator('html')).toHaveClass(/chrome-idle/, { timeout: 10000 });
  await page.keyboard.down('ArrowRight');
  await page.waitForFunction(() => window.__session().getSnapshot().cars[0].steerInput === 1);
  await page.keyboard.up('ArrowRight');
  await expect(page.locator('html')).toHaveClass(/chrome-idle/, { timeout: 500 });
  await page.keyboard.press('Tab');
  await expect(page.locator('html')).not.toHaveClass(/chrome-idle/);
});
