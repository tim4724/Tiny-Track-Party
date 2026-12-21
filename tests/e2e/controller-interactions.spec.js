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

test('the turntable stops behind the race and resumes on return to the car picker', async ({ page }) => {
  const start = Date.now();
  await page.clock.install({ time: start });
  await page.clock.pauseAt(start + 60000);
  await phone(page);
  await snapshot(page);
  const spin = page.locator('.car-opt--mine .carthumb__spin');
  await expect(spin).toHaveCSS('background-image', /\.strip\.webp/);
  const position = () => spin.evaluate(el => el.style.backgroundPosition);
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
  await expect(page.locator('#conn')).toBeFocused();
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
