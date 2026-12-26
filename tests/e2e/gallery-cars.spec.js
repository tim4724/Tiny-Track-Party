// @ts-check
// The car gallery's driver camera: any car shown can be the one sat behind,
// parked or racing, and the race runs on under the change. Parked cars wear their names.
const { test, expect } = require('./helpers');

const stage = (page) => page.evaluate(() => {
  const w = /** @type {any} */ (document.getElementById('stage')).contentWindow;
  if (!w.__engine || !w.__scene.sceneBuilt()) return null;
  return { cells: w.__scene.cellBoxes().length, followed: w.__scene._order[0], cars: w.__engine.carIds() };
});

test('every set draws all its cars, each under its name', async ({ page }) => {
  await page.goto('/gallery-cars.html');
  const sets = await page.locator('#sets button').all();
  for (const set of sets) {
    await set.click();
    const names = await page.locator('#ons button').count();
    await expect.poll(() => page.evaluate(() => {
      const w = /** @type {any} */ (document.getElementById('stage')).contentWindow;
      return [w.__scene?.sceneBuilt() && w.__scene.cars.size, w.document.querySelectorAll('.name-tag').length];
    }), { timeout: 30000, message: await set.textContent() }).toEqual([names, names]);
  }
});

test('the driver and race views sit behind the car that was picked', async ({ page }) => {
  await page.goto('/gallery-cars.html#view=driver&on=2');
  await expect.poll(async () => (await stage(page))?.cells, { timeout: 30000 }).toBe(1);
  const { cars, followed } = await stage(page);
  expect(cars).toHaveLength(8);
  await expect(page.locator('#ons [aria-pressed=true]')).toHaveText('Carve');
  const names = page.frameLocator('#stage').locator('.name-tag', { hasText: 'Carve' });
  await expect(names).toBeVisible();

  await page.click('#ons button:has-text("Blaze")');
  const blaze = (await stage(page)).followed;
  expect(blaze).not.toBe(followed);

  await page.click('#views [data-view=race]');
  await expect.poll(async () => (await stage(page))?.followed, { timeout: 30000 }).toBe(blaze);
  await expect(names).toHaveCount(0);   // the race's own label names the car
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
  await expect(names).toBeVisible();
});
