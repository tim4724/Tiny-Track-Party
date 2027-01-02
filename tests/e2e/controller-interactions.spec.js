// @ts-check
// Drive the live session callbacks without a relay so a snapshot or link
// failure can land at an exact point in a gesture, timer or history change.
const { test, expect } = require('./helpers');

test.use({ viewport: { width: 844, height: 390 } });

async function phone(page) {
  await page.goto('/controller/index.html?scenario=name');
  await page.waitForFunction(() => window.__net);
  await page.evaluate(() => {
    window.__net.peerIndex = 1;
    window.__net.send = () => {};
  });
}

async function snapshot(page, { paused = false, host = 1, ready = false, otherName = 'Mia' } = {}) {
  await page.evaluate(({ paused, host, ready, otherName }) => {
    window.__net.onMessage({
      type: window.MSG.LOBBY_UPDATE, hostPeerIndex: host, mode: 'cup', paused,
      roomState: paused ? window.ROOM_STATE.PLAYING : window.ROOM_STATE.LOBBY,
      players: [
        { peerIndex: 1, name: 'Ava', colorIndex: 2, carIndex: 0, inRace: true, ready },
        { peerIndex: 2, name: otherName, colorIndex: 0, carIndex: 1, inRace: true }
      ]
    });
  }, { paused, host, ready, otherName });
}

test('older lobby replies never replay taps or replace the latest car and paint', async ({ page }) => {
  await phone(page);
  const result = await page.evaluate(() => {
    const net = window.__net;
    const sent = [];
    net.send = (type, data) => sent.push([type, data.carIndex ?? data.colorIndex ?? data.mode]);
    localStorage.setItem('tinytrack_mode', JSON.stringify({ mode: 'random', randomRaces: 4 }));
    net.onJoined(1);
    net.onMessage({
      type: window.MSG.CHOOSER, colors: window.CAR_COLORS, skins: window.CAR_SKINS,
      cars: window.CAR_MODELS.map((id, i) => ({ id, name: window.CAR_NAMES[i], stats: window.CAR_STATS[i] })),
      tracks: [{ id: 'tidepool', cup: 'beach' }]
    });
    const reply = (carIndex, colorIndex) => net.onMessage({
      type: window.MSG.LOBBY_UPDATE, roomState: 'lobby', hostPeerIndex: 1,
      players: [{ peerIndex: 1, carIndex, colorIndex, skinIndex: 0 }]
    });
    reply(0, 0);
    const cars = document.querySelectorAll('#carpick .car-opt');
    cars[3].click();
    cars[2].click();
    cars[3].click();
    for (const i of [4, 5, 4]) document.querySelectorAll('#paintpick .swatch')[i].click();
    const selected = () => ['#carpick .car-opt', '#paintpick .swatch'].map(selector =>
      [...document.querySelectorAll(selector)].findIndex(el => el.getAttribute('aria-current') === 'true'));
    const seen = [[3, 0], [2, 0], [3, 0], [3, 4], [3, 5], [3, 4]].map(([car, color]) => {
      reply(car, color);
      return selected();
    });
    return { sent, seen };
  });
  expect(result.sent).toEqual([['select_mode', 'random'],
    ['set_car', 3], ['set_car', 2], ['set_car', 3], ['set_paint', 4], ['set_paint', 5], ['set_paint', 4]]);
  for (const selected of result.seen) expect(selected).toEqual([3, 4]);
});

test('a cold join resolves saved skins by the model in the display catalogue', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('tinytrack_car', '0');
    localStorage.setItem('tinytrack_skins', JSON.stringify({ 'vehicle-gt': 2, 'vehicle-lemans': 1 }));
  });
  await phone(page);
  await page.evaluate(() => {
    window.__net.onJoined(1);
    window.__net.onMessage({
      type: window.MSG.CHOOSER, colors: window.CAR_COLORS, skins: [window.CAR_SKINS[1]],
      cars: [{ id: 'vehicle-lemans', name: 'Bolt', stats: window.CAR_STATS[1] }]
    });
  });
  await snapshot(page);
  await expect(page.locator('#skinpick .swatch[aria-current]')).toHaveAttribute('aria-label', 'Slash skin');
});

test('the turntable stops behind the race and resumes on return to the car picker', async ({ page }) => {
  const start = Date.now();
  await page.clock.install({ time: start });
  await page.clock.pauseAt(start + 60000);
  await phone(page);
  await snapshot(page);
  const spin = page.locator('.car-panel .carthumb__spin');
  await expect(spin).toHaveAttribute('data-frame', /\d/);
  const position = () => spin.evaluate(el => el.dataset.frame);
  await page.clock.runFor(250);
  const angle = await position();
  await snapshot(page, { paused: true });
  await page.clock.runFor(1000);
  expect(await position()).toBe(angle);
  await snapshot(page);
  await page.clock.runFor(125);
  expect(await position()).not.toBe(angle);
});

test('connection loss dismisses End cup and Exit to start takes one tap', async ({ page }) => {
  await phone(page);
  await snapshot(page, { paused: true });
  await page.click('#pause-newgame');
  await expect(page.locator('#leavecup-confirm')).toBeVisible();
  await page.evaluate(() => window.__net.onStatus('lost'));
  await expect(page.locator('#leavecup-overlay')).toBeHidden();
  await page.click('#conn-leave');
  await expect(page.locator('#name')).toBeVisible();
  await expect(page.locator('#conn')).toBeHidden();
});

async function cupResults(page) {
  await page.evaluate(() => window.__net.onMessage({
    type: window.MSG.LOBBY_UPDATE, roomState: window.ROOM_STATE.RESULTS, hostPeerIndex: 1,
    players: [{ peerIndex: 1, name: 'Ava', colorIndex: 2, carIndex: 0 }],
    standings: {
      over: true, settled: true,
      series: { final: true, cupId: 'beach', cupName: 'Beach Cup', raceIndex: 3, raceCount: 4 },
      order: [{ playerId: 1, name: 'Ava', finished: true, racePlace: 1, points: 52 }]
    }
  }));
}

test('feedback keeps keyboard focus through the editor, stats and dismissal', async ({ page }) => {
  await phone(page);
  await cupResults(page);
  const face = page.locator('#result-ask-faces [data-value="1"]');
  await face.press('Enter');
  await expect(page.locator('#fb-faces [aria-checked=true]')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(page.locator('#feedback-overlay :focus')).toHaveCount(1);
  await page.locator('[data-field="liked"]').press('Enter');
  await expect(page.locator('#fb-input')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-field="liked"]')).toBeFocused();
  await page.locator('#fb-whats').press('Enter');
  await expect(page.locator('#fb-back')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('#fb-whats')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(face).toBeFocused();
});

for (const [status, offline] of [[204, false], [503, false], [204, true]]) {
  const via = offline ? 'after missing the lobby' : 'after a lobby visit';
  test(`an old cup's delayed feedback response (${status}) leaves the new form alone ${via}`, async ({ page }) => {
    await phone(page);
    await cupResults(page);
    await page.evaluate(() => {
      const fetch = window.fetch;
      window.fetch = (url, ...args) => String(url).endsWith('/api/feedback')
        ? new Promise(resolve => { window.finishSubmission = status => resolve(new Response(null, { status })); })
        : fetch(url, ...args);
    });
    await page.click('#result-ask-faces [data-value="1"]');
    await page.click('#fb-send');
    if (offline) await page.evaluate(() => window.__net.onStatus('reconnecting', { attempt: 1, max: 5 }));
    else await snapshot(page);
    await snapshot(page, { paused: true });
    await cupResults(page);
    await page.click('#result-ask-faces [data-value="4"]');
    await page.evaluate(status => window.finishSubmission(status), status);
    await expect(page.locator('#fb-faces [aria-checked=true]')).toHaveAttribute('data-value', '4');
    await expect(page.locator('#fb-send')).toBeVisible();
    await expect(page.locator('#fb-send')).toBeEnabled();
    await expect(page.locator('#fb-error')).toBeEmpty();
    expect(await page.evaluate(() => localStorage.getItem('tinytrack_feedback_sent'))).toBeNull();
  });
}

test('an automatic reconnect preserves the feedback editor, draft and rating', async ({ page }) => {
  await phone(page);
  await cupResults(page);
  await page.click('#result-ask-faces [data-value="4"]');
  await page.click('[data-field="liked"]');
  await page.fill('#fb-input', 'The jumps');
  await page.evaluate(() => window.__net.onStatus('reconnecting', { attempt: 1, max: 5 }));
  await expect(page.locator('#conn')).toBeVisible();
  await page.keyboard.press('Shift+Tab');
  await expect(page.locator('#conn-leave')).toBeFocused();
  await cupResults(page);
  await expect(page.locator('#conn')).toBeHidden();
  await expect(page.locator('#fb-input')).toBeFocused();
  await expect(page.locator('#fb-input')).toBeVisible();
  await expect(page.locator('#fb-input')).toHaveValue('The jumps');
  await page.click('#fb-done');
  await expect(page.locator('#fb-faces [aria-checked=true]')).toHaveAttribute('data-value', '4');

  await page.evaluate(() => window.__net.onStatus('lost'));
  await expect(page.locator('#feedback-overlay')).toBeHidden();
  await page.keyboard.press('Shift+Tab');
  await expect(page.locator('#conn-leave')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#name')).toBeVisible();
});

test('Enter opens a focused link on the name screen', async ({ page }) => {
  await phone(page);
  await page.context().route('https://paperballoon.games/**', (route) => route.fulfill({ body: '' }));
  await page.locator('#name .legal-links a').first().focus();
  const popup = page.waitForEvent('popup');
  await page.keyboard.press('Enter');
  await expect(await popup).toHaveURL('https://paperballoon.games/en/privacy');
});

test('browser Back dismisses Settings and preserves the room entry for the next Back', async ({ page }) => {
  await phone(page);
  await snapshot(page);
  await page.click('#settings-btn');
  await expect(page.locator('#settings-overlay')).toBeVisible();
  await page.goBack();
  await expect(page.locator('#settings-overlay')).toBeHidden();
  await expect(page.locator('#lobby')).toBeVisible();
  await page.goBack();
  await expect(page.locator('#name')).toBeVisible();
});

test('a host handover cancels a stale confirmation without resuming the race', async ({ page }) => {
  await phone(page);
  await snapshot(page, { paused: true });
  await page.click('#pause-newgame');
  await expect(page.locator('#leavecup-confirm')).toBeVisible();
  await snapshot(page, { paused: true, host: 2 });
  await expect(page.locator('#leavecup-overlay')).toBeHidden();
  await expect(page.locator('#pause-newgame')).toBeHidden();
  await expect(page.locator('#pause-continue')).toBeVisible();
  // Even an already queued click must not send the old host's request.
  const sent = await page.evaluate(() => {
    const calls = [];
    window.__net.send = type => calls.push(type);
    document.getElementById('leavecup-confirm').click();
    return calls;
  });
  expect(sent).toEqual([]);
});

test('a locked car hint lasts 2.5 seconds across roster updates and restores the latest name', async ({ page }) => {
  const start = Date.now();
  await page.clock.install({ time: start });
  await page.clock.pauseAt(start + 60000);
  await phone(page);
  await snapshot(page, { host: 2, ready: true });
  const note = page.locator('#ready-note');
  await page.click('#carpick');
  await expect(note).toContainText('change your car');
  await page.clock.fastForward(1000);
  await snapshot(page, { host: 2, ready: true, otherName: 'Leo' });
  await page.clock.fastForward(1499);
  await expect(note).toContainText('change your car');
  await page.clock.fastForward(1);
  await expect(note).toHaveText('Waiting for Leo to start…');

  await page.click('#carpick');
  await page.click('#ready-btn');
  await expect(note).toBeEmpty();
  await expect(page.locator('#ready-btn')).not.toHaveClass(/btn--nudge/);
});
