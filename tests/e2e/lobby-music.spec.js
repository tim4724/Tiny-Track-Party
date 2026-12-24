const { test, expect } = require('./helpers');

// Use the gallery's origin with a private audio context so these tests can
// suspend the device clock and control the eligible songs independently.
test.beforeEach(async ({ page }) => {
  await page.goto('/gallery-sounds.html');
  await page.evaluate(async () => {
    const { lobbyMusic } = await import('/display/audio/lobbyMusic.js');
    const ctx = new AudioContext();
    const master = ctx.createGain();
    master.gain.value = 0;
    master.connect(ctx.destination);
    const player = lobbyMusic(ctx, master, text => { document.title = text; });
    window.testMusic = { player, ctx };
  });
});

test('a late stream cannot start the newly selected race song in the same cup', async ({ page }) => {
  let resume;
  const gate = new Promise(resolve => { resume = resolve; });
  await page.route('**/arroz_con_pollo.mp3', async route => {
    await gate;
    await route.continue();
  });
  const request = page.waitForRequest('**/arroz_con_pollo.mp3');
  await page.evaluate(() => {
    const m = window.testMusic;
    m.cup = { name: 'Beach', tracks: ['cove', 'tidepool'] };
    m.player.select(m.cup, 'tidepool');
  });
  await request;
  await page.evaluate(() => {
    const m = window.testMusic;
    m.player.select(m.cup, 'cove');
  });
  resume();
  await expect(page).toHaveTitle(/Island Meet and Greet/, { timeout: 10000 });
});

test('a failed lobby stream falls back once per eligible song', async ({ page }) => {
  const tried = [];
  await page.route('**/assets/audio/music/*.mp3', async route => {
    tried.push(route.request().url());
    await route.abort();
  });
  await page.evaluate(() => window.testMusic.player.select({ name: 'Beach', tracks: ['cove', 'tidepool'] }));
  await expect(page).toHaveTitle(/Could not play Beach/, { timeout: 10000 });
  expect(new Set(tried).size).toBe(2);
  expect(tried).toHaveLength(2);
});

test('a queued cup waits for audio time even if a fade is suspended', async ({ page }) => {
  const select = id => page.evaluate(track => {
    window.testMusic.player.select({ name: track, tracks: [track] });
  }, id);
  await select('cove');
  await expect(page).toHaveTitle(/Arroz Con Pollo/);
  await select('flurry');
  await expect(page).toHaveTitle(/New Friendly/);
  await page.evaluate(() => window.testMusic.ctx.suspend());
  await select('gulch');
  // The wall clock has passed the end of the fade. The audio clock has not.
  await page.waitForTimeout(2250);
  await expect(page).toHaveTitle(/New Friendly/);
  await page.evaluate(() => window.testMusic.ctx.resume());
  await expect(page).toHaveTitle(/Surf Shimmy/, { timeout: 10000 });
});
