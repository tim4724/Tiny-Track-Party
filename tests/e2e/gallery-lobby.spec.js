// @ts-check
// The gallery and the live lobby share a rectangular preview of the running
// attract race. The QR and roster frame the picture without cropping it.
//
// One predicate, asserted against BOTH surfaces: the live lobby (relay, real
// room) and every gallery lobby scenario (?scenario=…, no relay). They share
// the same observables by construction — #scene revealed by opacity, and the
// attract demo on the window.__lobbyDemo hook — so if the live lobby's look
// changes again, the gallery legs of this spec are what goes red.
const { test, expect, builtImage, openDisplay, joinController, visible } = require('./helpers');

// Attract race up: 3D backdrop revealed (not the 2D diorama) and the demo's
// sim built its field. The demo builds after the scene + wasm are ready, so
// give it the same generous boot timeout the race specs use.
async function expectAttractLobby(page) {
  await page.waitForSelector(visible('#lobby'));
  await page.waitForFunction(() => {
    const sc = document.getElementById('scene');
    return sc && !sc.classList.contains('hidden') && !sc.classList.contains('is-dim');
  }, null, { timeout: 30000 });
  await page.waitForFunction(
    () => window.__lobbyDemo && window.__lobbyDemo.active,
    null, { timeout: 30000 }
  );
  expect(await page.evaluate(() => window.__lobbyDemo.engine.carIds().length)).toBeGreaterThan(0);
  // Settled, not just transiently revealed: main.js schedules updateBackdrop two
  // frames after the scene boots, and a re-dim there once blanked every 3D
  // scenario while the transient check above stayed green by winning the race.
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  expect(await page.evaluate(() => document.getElementById('scene').className)).not.toContain('is-dim');
  // The automatic camera covers the whole field. A chase view would assign
  // a split-screen cell to a single driver, even in a one-player lobby.
  const camera = await page.evaluate(() => ({
    coverage: window.__scene.coverage,
    cells: window.__scene.display.cellRects(4).length
  }));
  expect(camera).toEqual({ coverage: true, cells: 0 });
  const preview = await page.locator('#scene canvas').evaluate(canvas => {
    const rect = canvas.getBoundingClientRect();
    return { top: rect.top, left: rect.left, bottom: rect.bottom, right: rect.right, width: innerWidth, height: innerHeight };
  });
  expect(preview.top).toBeCloseTo(0, 0);
  expect(preview.left).toBeCloseTo(preview.width * .24, 0);
  expect(preview.bottom).toBeCloseTo(preview.height * .76, 0);
  expect(preview.right).toBeCloseTo(preview.width, 0);
}

test('live lobby attracts in 3D from its first frame', async ({ page }) => {
  await openDisplay(page); // welcome → NEW GAME → lobby, room live
  await expectAttractLobby(page);
});

// The lobby scenarios the harness serves, by the gallery's own URL scheme
// (gallery-common's displayURL: the display page at `/` with ?scenario=…).
// The bare `scenario=lobby` has no card of its own any more, but it is the
// base the picked variants build on, so it stays covered.
for (const q of [
  'scenario=lobby-empty',
  'scenario=lobby&players=2',
  'scenario=lobby&picked=track&track=driftwood',
  'scenario=lobby&picked=tour',
  // The AirConsole dressing runs the same attract: it is the ordinary lobby
  // path with <body class="airconsole"> stamped on, so a card that stopped
  // attracting there would mean the class had started changing more than CSS.
  'scenario=lobby-ac&picked=track&track=driftwood',
]) {
  test(`gallery ${q} attracts like the live lobby`, async ({ page }) => {
    await page.goto('/?' + q);
    await expectAttractLobby(page);
    if (q.includes('picked=tour')) {
      await expect(page.locator('.cup-shelf__label')).toBeVisible();
      await expect(page.locator('#lobby-mode')).toContainText('World Tour');
      await page.setViewportSize({ width: 844, height: 390 });
      await expect(page.locator('.cup-shelf__label')).toBeVisible();
      await expect(page.locator('.cup-shelf__row .cup-model:visible')).toHaveCount(5);
      const chip = await page.locator('#lobby-mode').boundingBox();
      const preview = await page.locator('#scene canvas').boundingBox();
      expect(chip.y).toBeGreaterThan(preview.height * .7);
      expect(chip.y + chip.height).toBeLessThan(preview.height);
      expect(chip.x).toBeGreaterThan(preview.x);
    } else if (q.includes('picked=track')) {
      await expect(page.locator('#lobby-mode .cup-sticker')).toHaveText('Driftwood');
      await expect(page.locator('#lobby-mode .track-map')).toHaveCount(1);
      await expect(page.locator('#lobby-mode img')).toHaveCount(0);
    } else {
      await expect(page.locator('#lobby-mode')).toBeEmpty();
    }
  });
}

// The progression dressings — pinned against the synthesized mid-game payload
// (five stars, the Playroom locked one short of six). Only the right shape produces
// these: a renamed progress field degrades to a starless shelf, not a throw.
test('gallery lobby: the cup shelf carries the couch stars', async ({ page }) => {
  await page.goto('/?scenario=lobby&players=2&picked=cup');
  await expectAttractLobby(page);
  // The shelf: one row per cup, the locked Playroom trailing its progress.
  await expect(page.locator('.cup-shelf__row')).toHaveCount(5);
  await expect(page.locator('.cup-shelf__row .trophy:not(.unearned)')).toHaveCount(2);
  await expect(page.locator('.cup-shelf__row .trophy.unearned')).toHaveCount(3);
  await expect(page.locator('.cup-shelf__row--locked .trophy')).toHaveAttribute('src', builtImage('pit-pass/trophies/rooftop.svg'));
  await expect(page.locator('.cup-shelf__row', { hasText: 'Beach' })
    .locator('.star:not(.star--off)')).toHaveCount(3);
  await expect(page.locator('.cup-shelf__row--locked .starcount')).toHaveText('5/6');
  await expect(page.locator('.cup-shelf__label')).toHaveText('Cups ★ 5/15');
  await expect(page.locator('.cup-shelf__row[aria-current]')).toContainText('Beach');
  await expect(page.locator('#lobby-mode .cup-sticker')).toHaveText('Beach Cup');
  await expect(page.locator('#lobby-mode .track-map')).toHaveCount(4);
  await expect(page.locator('#lobby-mode img')).toHaveCount(0);
});

test('all five cups stay under the code without a progress popup', async ({ page }) => {
  await page.goto('/?scenario=lobby-empty');
  await expectAttractLobby(page);
  await expect(page.locator('#cup-progress, #cup-panel, #lobby-course')).toHaveCount(0);
  await expect(page.locator('.cup-shelf__row[aria-current]')).toHaveCount(0);
  const rows = page.locator('#cup-shelf .cup-shelf__row');
  await expect(rows).toHaveCount(5);
  for (const row of await rows.all()) {
    await expect(row.locator('.cup-model')).toBeVisible();
    await expect(row).toBeInViewport({ ratio: 1 });
  }
  await expect(page.locator('#joinbox')).toBeVisible();
  await expect(page.locator('#corner-btns button:visible')).toHaveCount(2);
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(page.locator('.cup-shelf__row:visible')).toHaveCount(1);
  await expect(page.locator('.cup-shelf__row:visible .cup-shelf__track')).toHaveText(/.+/);
  await expect(page.locator('.cup-shelf__row[aria-current]')).toHaveCount(0);
});

test('short lobbies show the chosen cup and restore the list on resize', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 960, height: 540 });
  await page.goto('/?scenario=lobby&players=3&picked=cup&track=powder');
  await expectAttractLobby(page);
  const rows = page.locator('.cup-shelf__row:visible');
  await expect(rows).toHaveCount(1);
  await expect(rows).toHaveAttribute('aria-current', 'true');
  await expect(rows).toContainText('Snow');
  await expect(rows).toContainText('Powder');
  await expect(rows.locator('.trophy')).toHaveAttribute('src', builtImage('pit-pass/trophies/snow.svg'));
  await expect(page.locator('#lobby-mode .cup-sticker')).toHaveText('Snow Cup');
  await expect(rows).toBeInViewport({ ratio: 1 });
  await expect(page.locator('#qr')).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(rows).toHaveCount(5);
  await expect(page.locator('.cup-shelf__row[aria-current]')).toContainText('Snow');
});

test('the seat strip stays below the preview on wide and 4:3 screens', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/?scenario=lobby&players=4&picked=cup&track=helix');
  await expectAttractLobby(page);
  await expect(page.locator('.seat .car-model')).toHaveCount(4);
  await expect(page.locator('.cup-shelf__row[aria-current] .cup-shelf__track')).toHaveText('Helix');
  for (const [width, height] of [[1280,720],[1024,768],[1440,900],[1920,810]]) {
    await page.setViewportSize({ width, height });
    const layout = await page.evaluate(() => {
      const box = selector => document.querySelector(selector).getBoundingClientRect();
      const seats = Array.from(document.querySelectorAll('.seat'), seat => seat.getBoundingClientRect());
      const preview = box('#scene canvas');
      const shelf = box('#cup-shelf');
      const rows = Array.from(document.querySelectorAll('.cup-shelf__row'), row => row.getBoundingClientRect());
      const ticket = box('#joinbox');
      return {
        qrWidth: box('#qr').width,
        clear: ticket.right <= preview.left + 1 && ticket.top >= 0 && ticket.bottom <= shelf.top + 1 &&
          rows.length === 5 && rows.every((row, i) => row.right <= preview.left + 1 &&
            row.bottom <= innerHeight && row.top >= (i ? rows[i - 1].bottom : shelf.top) - 1) &&
          seats.every((seat, i) => seat.top >= preview.bottom - 1 && seat.bottom <= innerHeight + 1 &&
            seat.left >= (i ? seats[i - 1].right : preview.left) - 1 && seat.right <= innerWidth + 1),
        controlsClear: innerWidth - box('#corner-btns').right < innerWidth * .05 &&
          box('#corner-btns').top < innerHeight * .05 &&
          box('#mute-btn').top === box('#fullscreen-btn').top &&
          box('#mute-btn').right <= box('#fullscreen-btn').left,
        picture: [preview.width / innerWidth, preview.height / innerHeight]
      };
    });
    expect(layout.qrWidth).toBeGreaterThanOrEqual(Math.min(width, height * 16 / 9) * .16);
    expect(layout.clear).toBe(true);
    expect(layout.controlsClear).toBe(true);
    for (const ratio of layout.picture) expect(ratio).toBeCloseTo(.76);
  }
});

test('a fourth phone only fills a seat and a lobby drop reopens it', async ({ page, browser }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const code = await openDisplay(page);
  const position = () => page.locator('#qr').boundingBox();
  const before = await position();
  const names = ['Mia', 'Theo', 'Ava', 'Leo'];
  const phones = [];
  for (const name of names) phones.push(await joinController(browser, code, name));
  const open = page.locator('.seat--open');
  await expect(open).toHaveCount(0);
  await expect(page.locator('#players')).toContainText('Leo');
  await expect(page.locator('#tagline')).toHaveText('Scan with your phone');
  expect(await position()).toEqual(before);
  for (const phone of phones.slice(1)) await phone.click('#ready-btn');
  await expect(page.locator('.seat__ready')).toHaveCount(3);
  expect(await position()).toEqual(before);
  await phones[3].context().close();
  await expect(open).toHaveCount(1);
  await expect(open).toHaveText('Open');
  await expect(page.locator('#players')).not.toContainText('Leo');
  await expect(page.locator('#lobby')).not.toContainText('Disconnected');
  expect(await position()).toEqual(before);
  await phones[1].context().close();
  await expect(open).toHaveCount(2);
  await expect(page.locator('.seat__name')).toHaveText(['Mia', 'Ava', 'Open', 'Open']);
  const colors = await page.locator('.seat:not(.seat--open) .seat__name').evaluateAll(names =>
    names.map(n => getComputedStyle(n).backgroundColor));
  expect(new Set(colors).size).toBe(2);
});
