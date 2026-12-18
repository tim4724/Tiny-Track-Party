const { test, expect } = require('./helpers');

test('Artwork groups the racing miniatures by cup and keeps the gameplay and brand views accessible', async ({ page }) => {
  await page.goto('/gallery-artwork.html#tracks');
  const nav = page.getByRole('navigation', { name: 'Artwork' });
  await expect(nav.locator('[aria-current]')).toHaveText('Track artwork');
  const cups = page.locator('#track-cups section');
  await expect(cups).toHaveCount(5);
  await expect(cups.first().getByRole('link')).toHaveText(['Tidepool', 'Cove', 'Driftwood', 'Riptide']);
  const images = page.locator('#track-cups img');
  await expect(images).toHaveCount(20);
  const loaded = await images.evaluateAll(nodes => Promise.all(nodes.map(async img => {
    img.loading = 'eager';
    await img.decode();
    return img.naturalWidth > 0 && img.src === img.closest('a').href;
  })));
  expect(loaded.every(Boolean)).toBe(true);
  await nav.getByText('Gameplay').click();
  await expect(page.locator('#artwork-images .artwork-shot').first()).toBeVisible();
  await expect(images.first()).toBeHidden();
  await page.goBack();
  await expect(images.first()).toBeVisible();
  await nav.getByText('Brand assets').click();
  await expect(page.locator('.art-plate').first()).toBeVisible();
  // The HUD inlines the item SVGs as HTML. The gallery loads them as XML.
  const items = page.locator('.art-plate img[src*="/items/"]');
  await expect(items).toHaveCount(4);
  await items.evaluateAll(images => Promise.all(images.map(img => {
    img.loading = 'eager';
    return img.decode();
  })));
  await page.getByLabel('Dark mat').check();
  await expect(page.locator('body')).toHaveClass(/dark-mat/);
  await nav.getByText('Track artwork').click();
  await expect(images.first()).toBeVisible();
});
