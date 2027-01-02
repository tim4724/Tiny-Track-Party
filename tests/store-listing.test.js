// The store pages (store/listing.mjs) against the limits App Store Connect and the
// Play Console refuse a text for, and the rules both pages were written under.
const test = require('node:test');
const assert = require('node:assert/strict');

const LIMITS = { subtitle: 30, short: 80, promo: 170, keywords: 100, news: 500 };

test('every language has a store page both stores take', async () => {
  const { LISTING, APP_STORE, PLAY } = await import('../store/listing.mjs');
  const { LOCALES } = await import('../public/shared/i18n.js');
  const { STORE_SCENARIOS } = await import('../public/shared/galleryScenarios.js');
  const boards = STORE_SCENARIOS.filter((s) => s.board).length;
  assert.deepEqual(Object.keys(LISTING).sort(), Object.keys(LOCALES).sort());
  for (const [lang, page] of Object.entries(LISTING)) {
    for (const [field, max] of Object.entries(LIMITS)) {
      assert.ok(page[field] && page[field].length <= max, `${lang}.${field}: ${page[field]?.length} of ${max}`);
    }
    if (lang !== 'en') assert.equal(page.captions?.filter(Boolean).length, boards, `${lang}: one caption per captioned store card`);
    for (const tv of [APP_STORE, PLAY]) {
      const text = page.description(tv);
      assert.ok(text.includes(tv) && text.length <= 4000, `${lang} description`);
      assert.doesNotMatch(text, /[{}—]/, `${lang} description`);
      assert.match(text, /Kevin MacLeod.*creativecommons\.org\/licenses\/by\/4\.0\//, `${lang}: the trailer's music credit`);
    }
    const apple = [page.description(APP_STORE), page.subtitle, page.promo, page.keywords, page.news].join('\n');
    assert.doesNotMatch(apple, /android/i, `${lang}: Apple rejects a page that names Android`);
  }
});
