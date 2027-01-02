// @ts-check
// A page opens in the reader's language: the browser's own, or `?lang=`. The
// words themselves are tests/i18n.test.js's.
const { test, expect } = require('./helpers');

// Every copy of the legal links on the page, the hidden ones too.
async function expectGermanLegalPages(page) {
  for (const [key, url] of [['privacy', 'datenschutz'], ['imprint', 'impressum']]) {
    const hrefs = await page.locator(`a[data-i18n="${key}"]`).evaluateAll((all) => all.map((a) => a.href));
    expect([...new Set(hrefs)]).toEqual([`https://paperballoon.games/${url}`]);
  }
}

test.describe('a browser set to German', () => {
  test.use({ locale: 'de-DE' });

  test('the title board is German and links the German legal pages', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');
    await expect(page.locator('#newgame-btn')).toContainText('Neues Spiel');
    await expectGermanLegalPages(page);
    // site/ names it by its content, like every picture a page picks at runtime.
    await expect(page.locator('[data-i18n-src]').first()).toHaveAttribute('src', /\/bundle\/apple-tv-de\./);
  });

  test('the phone is German', async ({ page }) => {
    await page.goto('/controller/index.html?scenario=lobby-host');
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');
    await expect(page.locator('#ready-btn')).toHaveText('Rennen wählen');
    await expectGermanLegalPages(page);
  });

  test('the licenses page links the German legal pages', async ({ page }) => {
    await page.goto('/licenses.html');
    await expect(page.locator('html')).not.toHaveClass(/i18n-wait/);
    await expectGermanLegalPages(page);
  });
});

test('a language there is no table for reads English, and ?lang= wins', async ({ browser }) => {
  const context = await browser.newContext({ locale: 'nl-NL' });
  const page = await context.newPage();
  await page.goto('/licenses.html');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await page.goto('/?scenario=intermission&players=4&lang=ru');
  await expect(page.locator('html')).toHaveAttribute('lang', 'ru');
  await expect(page.locator('#results-sub')).toContainText('Кубок пляжа');
  await context.close();
});
