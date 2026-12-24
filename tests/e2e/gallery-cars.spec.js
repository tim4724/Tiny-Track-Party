// @ts-check
// The car gallery's driver camera: any car shown can be the one sat behind,
// parked or racing, and the race runs on under the change.
const { test, expect } = require('./helpers');

const stage = (page) => page.evaluate(() => {
  const w = /** @type {any} */ (document.getElementById('stage')).contentWindow;
  if (!w.__engine || !w.__scene.sceneBuilt()) return null;
  return { cells: w.__scene.cellBoxes().length, followed: w.__scene._order[0], cars: w.__engine.carIds() };
});

test('the driver and race views sit behind the car that was picked', async ({ page }) => {
  await page.goto('/gallery-cars.html#view=driver&on=2');
  await expect.poll(async () => (await stage(page))?.cells, { timeout: 30000 }).toBe(1);
  const { cars, followed } = await stage(page);
  expect(cars).toHaveLength(8);
  await expect(page.locator('#ons [aria-pressed=true]')).toHaveText('Carve');

  await page.click('#ons button:has-text("Blaze")');
  const blaze = (await stage(page)).followed;
  expect(blaze).not.toBe(followed);

  await page.click('#views [data-view=race]');
  await expect.poll(async () => (await stage(page))?.followed, { timeout: 30000 }).toBe(blaze);
  await page.evaluate(() => {
    const w = /** @type {any} */ (document.getElementById('stage')).contentWindow;
    w.__raceBefore = w.__engine;
  });
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#ons [aria-pressed=true]')).toHaveText('Grit');
  expect((await stage(page)).followed).not.toBe(blaze);
  expect(await page.evaluate(() => {
    const w = /** @type {any} */ (document.getElementById('stage')).contentWindow;
    return w.__raceBefore === w.__engine;
  })).toBe(true);

  await page.click('#views [data-view=behind]');
  await expect(page.locator('#follow')).toBeHidden();
  await expect.poll(async () => (await stage(page))?.cells, { timeout: 30000 }).toBe(0);
});
