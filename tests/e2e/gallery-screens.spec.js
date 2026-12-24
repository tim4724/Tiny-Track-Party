const { test, expect } = require('./helpers');

// What each card would load, without booting a scene per click.
async function open(page, path) {
  await page.route(/\?scenario=/, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
  await page.goto(path);
}
const card = (page, title) => page.locator('.card').filter({ has: page.locator('.card-title span', { hasText: new RegExp(`^${title}$`) }) });
const loaded = async (card) => {
  const frame = await (await card.locator('iframe').elementHandle()).contentFrame();
  return new URL(frame.url(), 'http://x').searchParams;
};
const shows = (card, want) => expect.poll(async () => {
  const q = await loaded(card);
  return Object.fromEntries(Object.keys(want).map(k => [k, q.get(k)]));
}).toEqual(want);
const press = (scope, group, name) => scope.getByRole('group', { name: group, exact: true })
  .getByRole('button', { name, exact: true }).click();

test('a display card switches its state, players and host in place', async ({ page }) => {
  await open(page, '/gallery.html');
  const lobby = card(page, 'Lobby');
  await shows(lobby, { scenario: 'lobby', picked: 'cup', players: '4', host: '0' });
  const steps = await page.evaluate(() => history.length);
  await press(lobby, 'View', 'Endless');
  await press(lobby, 'Players', '2');
  await press(lobby, 'Host', 'P2');
  await shows(lobby, { picked: 'endless', players: '2', host: '1' });
  await expect(lobby.getByRole('group', { name: 'Host' }).getByRole('button', { name: 'P3' })).toBeDisabled();
  // Trying states out must not fill the Back button.
  expect(await page.evaluate(() => history.length)).toBe(steps);

  // A card keeps what it was on across a reload; the toolbar sets every card.
  await page.reload();
  await shows(lobby, { picked: 'endless', players: '2', host: '1' });
  const toolbar = page.locator('#toolbar');
  await press(toolbar, 'Players', '3');
  await shows(lobby, { picked: 'endless', players: '3' });

  // Every state runs at every count, whichever the table photographs it at.
  const race = card(page, 'Race');
  await race.scrollIntoViewIfNeeded();
  await shows(race, { track: 'ribbon', players: '3' });
  await press(race, 'View', 'Banana aim');
  await shows(race, { showcase: 'banana', players: '3' });
  const countdown = card(page, 'Countdown');
  await press(countdown, 'View', 'GO');
  for (const n of ['1', '2', '3', '4']) {
    await press(countdown, 'Players', n);
    await shows(countdown, { beat: 'go', players: n });
  }

  // The store set is the listing: no toolbar changes it.
  const store = card(page, 'Store listing');
  await store.scrollIntoViewIfNeeded();
  await shows(store, { track: 'tidepool', players: '4' });
});

test('Every variation gives each state a card of its own', async ({ page }) => {
  await open(page, '/gallery.html');
  await page.getByRole('button', { name: 'Every variation' }).click();
  await expect(card(page, 'Cup podium · Crowded')).toBeVisible();
  await expect(card(page, 'Lobby')).toHaveCount(0);
});

test('a phone card switches its state, and the toolbar its player', async ({ page }) => {
  await open(page, '/gallery-controller.html');
  const settings = card(page, 'Settings');
  await settings.scrollIntoViewIfNeeded();
  await shows(settings, { scenario: 'settings', color: '0' });
  await press(settings, 'View', 'Buttons');
  await press(page.locator('#toolbar'), 'Player', 'P3');
  await shows(settings, { scenario: 'settings-buttons', color: '2' });
  await press(page.locator('#toolbar'), 'Held', 'Portrait');
  const box = await settings.locator('.frame-wrap').boundingBox();
  expect(box.height).toBeGreaterThan(box.width);
});

test('a track card changes view alone until the toolbar sets them all', async ({ page }) => {
  await open(page, '/gallery-tracks.html');
  const [tidepool, cove] = [card(page, 'Tidepool'), card(page, 'Cove')];
  await press(tidepool, 'View', 'Race 4');
  await shows(tidepool, { scenario: 'racing', track: 'tidepool', players: '4' });
  await shows(cove, { scenario: 'track', track: 'cove' });
  await press(page.locator('#toolbar'), 'View', 'Race 1');
  for (const c of [tidepool, cove]) await shows(c, { scenario: 'racing', players: '1' });
  await press(page.locator('#toolbar'), 'Detail', 'Lite');
  await shows(cove, { detail: 'lite' });

  // A card opens its track's stage as the card shows it, on the same tab.
  await press(cove, 'View', 'Race 4');
  await cove.getByRole('link', { name: 'Open track' }).click();
  await expect(page.locator('#lm-stage')).toHaveAttribute('src', /track=cove/);
  await expect(page.locator('#lm-stage')).toHaveAttribute('src', /players=4/);
  await expect(page.getByRole('navigation', { name: 'World' }).locator('[aria-current]')).toHaveText('Tracks');
  await page.getByRole('link', { name: 'All tracks' }).click();
  // The overview is one picture, whatever split the stage was last left on.
  await press(cove, 'View', 'Overview');
  await cove.getByRole('link', { name: 'Open track' }).click();
  await expect(page.locator('#lm-stage')).toHaveAttribute('src', /players=1/);
});

test('pads and puddles: every one is on its map, and each step shows the next', async ({ page }) => {
  await open(page, '/gallery-pads.html#track=tidepool');
  const { TRACKS } = await import('../../public/shared/tracks.js');
  for (const [kind, list] of [['pad', 'pads'], ['oil', 'oils']]) {
    await expect(page.locator(`.pp-mark--${kind}`))
      .toHaveCount(Object.values(TRACKS).reduce((sum, t) => sum + t[list].length, 0));
  }
  const at = page.locator('.pp-chip.is-at');
  await expect(at).toHaveText('Boost pad 1');
  await page.getByRole('button', { name: 'Puddles', exact: true }).click();
  await page.keyboard.press('ArrowRight');
  await expect(at).toHaveText('Puddle 1');
  await expect(page).toHaveURL(/track=tidepool&item=oil-1/);
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#pp-stage')).toHaveAttribute('src', /track=cove/);
});

test('pads and puddles: the loop passes the picked one, and the button already on changes nothing', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/gallery-pads.html#track=wash&item=pad-1');
  await page.locator('#pp-players [data-value="2"]').click();
  const what = page.locator('#pp-what');
  await expect(what).toHaveText('Wash: Boost pad 1', { timeout: 60_000 });
  const stage = (fn) => page.evaluate(`(${fn})(document.getElementById('pp-stage').contentWindow.__landmarks)`);
  await page.locator('#pp-players [data-value="2"]').click();
  await page.locator('#pp-pause').click();
  await expect(what).toHaveText('Wash: Boost pad 1');
  expect(await stage((lm) => lm.race().paused)).toBe(true);
  // Wash crosses itself near this pad: the loop has to pass it on the road it lies on.
  const { TRACKS } = await import('../../public/shared/tracks.js');
  // By time, never by update count: the updates played before the pause are as long as the
  // machine's own frames.
  const u = await stage((lm) => {
    const { loop, seconds } = lm.race();
    lm.seekBy(loop.atMs / 1000 - seconds);
    return lm.shot().meta.car.u;
  });
  expect(Math.abs(u - TRACKS.wash.pads[0].u)).toBeLessThan(0.02);
});

test('Web vs TVs shows the shot of the state its buttons are on', async ({ page }) => {
  await page.goto('/gallery-shots.html');
  const race = page.locator('#rails .card').filter({ has: page.getByRole('heading', { name: 'Race', exact: true }) });
  const pictures = race.locator('.shot-frame img');
  await expect(pictures).toHaveCount(3);
  await press(race, 'Players', '1');
  await expect(pictures.first()).toHaveAttribute('src', /web\/race-1p\./);
  await press(page.locator('#toolbar'), 'Platforms', 'Web');
  await expect(pictures).toHaveCount(2);
  await expect(pictures.first()).toHaveAttribute('src', /tvos\/race-1p\./);
});

test('every page the navigation names is there and marks itself', async ({ page }) => {
  await page.goto('/gallery-sounds.html');
  const nav = name => page.getByRole('navigation', { name, exact: true });
  await expect(nav('Sound').locator('[aria-current]')).toHaveText('Effects');
  for (const name of ['Screens', 'World', 'Artwork', 'Sound']) {
    await expect(nav('Gallery').getByRole('link', { name })).toBeVisible();
  }
  const { hrefs } = await page.evaluate(async () => {
    const src = await (await fetch('/gallery-nav.js')).text();
    return { hrefs: [...new Set([...src.matchAll(/'(\/gallery[^'#]*)/g)].map(m => m[1]))] };
  });
  expect(hrefs.length).toBeGreaterThan(10);
  for (const href of hrefs) {
    const res = await page.request.get(href);
    expect(res.status(), href).toBe(200);
    expect(await res.text(), href).toContain('/gallery-nav.js');
  }
});
