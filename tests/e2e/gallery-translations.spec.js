// @ts-check
const { test, expect } = require('./helpers');

test('the translations table finds a word in any language', async ({ page }) => {
  await page.goto('/gallery-translations.html');
  const rows = page.locator('tbody tr:visible');
  expect(await rows.count()).toBeGreaterThan(200);
  await page.locator('#find').fill('Кубок пляжа');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Beach Cup');
});
