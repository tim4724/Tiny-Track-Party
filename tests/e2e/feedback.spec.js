// @ts-check
// The feedback form (controller/feedback.js): asked once, on the board that
// ends a cup, and sent only on the player's tap. Two things no other spec sees:
// WHAT leaves the phone (the payload is the privacy policy's subject, so its
// shape is pinned here), and whether the form FITS a landscape phone with the
// browser bar up, which is a measurement, not a screenshot.
const { test, expect, openDisplay, joinController, startRace, waitForRacing, finishHumans, inResults, visible } = require('./helpers');
const { pitPass } = require('../../public/shared/design-tokens.json');

const ENDPOINT = 'https://paperballoon.games/api/feedback';
const SHORT = [{ width: 844, height: 300 }, { width: 568, height: 270 }];

// WebKit's run of this fit is in webkit-controller-layout.spec.js.
const fits = (engine) => { for (const vp of SHORT) {
  test(`${engine} feedback fits ${vp.width}x${vp.height}: the question, the form, typing and what's sent`, async ({ page }) => {
    await page.setViewportSize(vp);
    await page.goto('/controller/index.html?scenario=cup-podium-settled&color=0');
    const inView = async (sel) => {
      const boxes = await page.$$eval(sel, (els) => els.filter((e) => e.offsetParent).map((e) => {
        const r = e.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
      }));
      expect(boxes.length).toBeGreaterThan(0);
      for (const b of boxes) {
        expect(b.top).toBeGreaterThanOrEqual(0);
        expect(b.left).toBeGreaterThanOrEqual(0);
        expect(b.bottom).toBeLessThanOrEqual(vp.height);
        expect(b.right).toBeLessThanOrEqual(vp.width);
      }
    };

    await expect(page.locator('#result-ask')).toBeVisible();
    await inView('#results-title, #result-me, #newgame-btn, #result-ask .fb-face, #result-share');

    await page.locator('#result-ask .fb-face').nth(3).click();
    await expect(page.locator('#fb-form')).toBeVisible();
    await expect(page.locator('#fb-faces .fb-face[aria-checked="true"]')).toHaveCount(1);
    await inView('#fb-form button, #fb-title');

    await page.locator('.fb-field[data-field="disliked"]').click();
    await expect(page.locator('#fb-input')).toBeFocused();
    await inView('#fb-input, #fb-done');
    // A pasted line break becomes a space.
    await page.locator('#fb-input').fill('The\nrocket');
    await expect(page.locator('#fb-input')).toHaveValue('The rocket');
    // Enter is the keyboard's Done (it wears a checkmark), never a new line.
    await page.locator('#fb-input').press('Enter');
    await expect(page.locator('#fb-form')).toBeVisible();
    await expect(page.locator('#fb-disliked')).toHaveText('The rocket');

    await page.locator('#fb-whats').click();
    await inView('#fb-whatsent .fb-stat, #fb-whatsent .fb__note, #fb-back');
  });
} };
fits('chromium');

test('feedback choices follow the player colour while text focus matches the name field', async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await page.goto('/controller/index.html?scenario=name');
  await page.locator('#name-input').focus();
  const focus = await page.locator('#name-input').evaluate(el => getComputedStyle(el).outlineColor);
  const tints = new Set();
  for (const color of [0, 1, 2, 3]) {
    await page.goto(`/controller/index.html?scenario=feedback-form&color=${color}`);
    const face = page.locator('#fb-faces [aria-checked=true]');
    await expect(face).toBeVisible();
    const tint = await face.evaluate(el => getComputedStyle(el).backgroundColor);
    const badge = await page.locator('.result-driver').evaluate(el => getComputedStyle(el).backgroundColor);
    tints.add(tint);
    expect(tint).not.toBe(badge);
    await expect(page.locator('.fb-check__box')).toHaveCSS('background-color', badge);
    for (const answer of ['great', 'just-right']) {
      const option = page.locator(`[data-value="${answer}"]`);
      await option.click();
      await expect(option).toHaveCSS('background-color', tint);
    }
    await page.locator('.fb-field[data-field="liked"]').click();
    await expect(page.locator('#fb-input')).toBeFocused();
    await expect(page.locator('#fb-input')).toHaveCSS('outline-color', focus);
  }
  expect(tints.size).toBe(4);
});

test('both thank-you marks use the countdown colours and fit a short phone', async ({ page }) => {
  const rgb = name => `rgb(${pitPass.tokens.find(t => t.name === name).rgba.slice(0, 3).join(', ')})`;
  await page.setViewportSize({ width: 568, height: 270 });
  for (const scenario of ['feedback-thanks', 'feedback-sent']) {
    await page.goto(`/controller/index.html?scenario=${scenario}&color=0`);
    const mark = page.locator('.fb__mark:visible');
    await expect(mark).toBeInViewport({ ratio: 1 });
    await expect(mark).toHaveCSS('background-color', rgb('mint'));
    await expect(mark.locator('svg')).toHaveCSS('stroke', rgb('mint-ink'));
  }
});

for (const vp of SHORT) {
  test(`the way out's form, Skip included, fits ${vp.width}x${vp.height}`, async ({ page }) => {
    await page.setViewportSize(vp);
    await page.goto('/controller/index.html?scenario=feedback-leaving&color=0');
    await expect(page.locator('#fb-dismiss')).toHaveText('Skip');
    const boxes = await page.$$eval('#fb-form button, #fb-title', (els) => els.filter((e) => e.offsetParent)
      .map((e) => { const r = e.getBoundingClientRect(); return [r.top, r.left, r.bottom, r.right]; }));
    for (const [top, left, bottom, right] of boxes) {
      expect(top).toBeGreaterThanOrEqual(0);
      expect(left).toBeGreaterThanOrEqual(0);
      expect(bottom).toBeLessThanOrEqual(vp.height);
      expect(right).toBeLessThanOrEqual(vp.width);
    }
  });
}

test('the last board asks only once the TV has revealed the winner; a board between races never asks', async ({ page }) => {
  await page.goto('/controller/index.html?scenario=cup-podium&color=0');
  await expect(page.locator('#results-title')).toHaveText('Race 4 of 4');
  await expect(page.locator('#result-ask')).toBeHidden();
  await page.goto('/controller/index.html?scenario=cup-podium-settled&color=0');
  await expect(page.locator('#result-ask')).toBeVisible();
  await page.goto('/controller/index.html?scenario=intermission&color=0');
  await expect(page.locator('#result-me')).toBeVisible();
  await expect(page.locator('#result-ask')).toBeHidden();
});

test('a finished cup shares paperballoon.games, before and after the feedback', async ({ page }) => {
  await page.goto('/controller/index.html?scenario=intermission&color=0');
  await expect(page.locator('#result-me')).toBeVisible();
  await expect(page.locator('#result-share')).toBeHidden();
  for (const scenario of ['cup-podium-settled', 'feedback-sent']) {
    await page.goto(`/controller/index.html?scenario=${scenario}&color=0`);
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'share', { configurable: true, value: async ({ url }) => { window.shared = url; } });
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (url) => { window.copied = url; } } });
    });
    const share = page.locator('#result-share');
    await expect(share).toHaveText('paperballoon.games');
    await share.click();
    expect(await page.evaluate(() => window.shared)).toBe('https://paperballoon.games');
    // The Android app's web view has no share sheet.
    await page.evaluate(() => Object.defineProperty(navigator, 'share', { value: undefined }));
    await share.click();
    await expect(share).toHaveText('Copied!');
    expect(await page.evaluate(() => window.copied)).toBe('https://paperballoon.games');
  }
});

test('a finished cup asks once, and Send posts ratings plus this phone\'s race stats', async ({ page, browser }) => {
  await page.addInitScript(() => { window.__intermissionMs = 60000; });
  const roomCode = await openDisplay(page);
  const alice = await joinController(browser, roomCode, 'Alice');
  const bob = await joinController(browser, roomCode, 'Bob');
  let posted = null;
  await alice.route(ENDPOINT, (route) => {
    posted = { type: route.request().headers()['content-type'], body: JSON.parse(route.request().postData() || 'null') };
    return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*' } });
  });

  await page.waitForFunction(() => window.__net.mode === 'cup' && window.__net.trackId != null, null, { timeout: 10000 });
  await startRace(alice, [bob]);
  await waitForRacing(page);
  for (let race = 1; race <= 3; race++) {
    await finishHumans(page);
    await inResults(page);
    await expect(alice.locator('#newgame-btn')).toHaveText('Next race');
    await expect(alice.locator('#result-ask')).toBeHidden();   // an intermission is not the end
    await alice.click('#newgame-btn');
    await waitForRacing(page);
  }
  await finishHumans(page);
  await inResults(page);
  await expect(alice.locator('#results-title')).toContainText('Final', { timeout: 30000 });
  await expect(alice.locator('#result-ask')).toBeVisible();
  await expect(bob.locator('#result-ask')).toBeVisible();

  await alice.locator('#result-ask .fb-face').nth(4).click();
  await expect(alice.locator('#fb-title')).toHaveText('How was the Beach Cup?');
  await alice.locator('[data-set="bots"] [data-value="too-hard"]').click();
  await alice.locator('.fb-field[data-field="liked"]').click();
  await alice.locator('#fb-input').fill('  The jumps  ');
  await alice.locator('#fb-done').click();
  await alice.locator('#fb-send').click();

  await expect(alice.locator('#result-ask-done')).toBeVisible();
  await expect(alice.locator('#result-ask-done')).toBeFocused();
  // Sample immediately. Waiting for the overlay to close would let a second
  // full-screen thank-you block New game until its timer expires.
  expect(await alice.locator('#feedback-overlay').isVisible()).toBe(false);
  await expect(alice.locator('#result-ask .fb-face').first()).toBeHidden();   // asked once

  expect(posted.type).toContain('text/plain');   // a simple request: no preflight
  const p = posted.body;
  expect(p).toMatchObject({
    v: 1, game: 'tinytrack', fun: 5, answers: { bots: 'too-hard' }, liked: 'The jumps',
    data: { cup: { id: 'beach', name: 'Beach Cup' } }
  });
  expect(p.answers.controls).toBeUndefined();
  expect(p.disliked).toBeUndefined();
  // Nothing that names anyone: no player name, no room code, anywhere in it.
  const wire = JSON.stringify(p);
  expect(wire).not.toContain('Alice');
  expect(wire).not.toContain('Bob');
  expect(wire).not.toContain(roomCode);
  // What ties one couch's reports together is derived from the race result, not the room.
  expect(p.session).toMatch(/^[a-z0-9]{11}$/);
  const st = p.data.stats;
  expect(st.races).toHaveLength(4);
  for (const r of st.races) {
    expect(r.order).toHaveLength(8);
    expect(r.order.filter((o) => o.startsWith('you:'))).toHaveLength(1);
    expect(r.order.filter((o) => o.startsWith('human:'))).toHaveLength(1);
    expect(r.order.filter((o) => o === 'bot')).toHaveLength(6);
    expect(r.t).toBeGreaterThan(0);   // the winner's time: with track and order, the race's fingerprint
  }
  expect(st.races.map((r) => r.track)).toEqual(['tidepool', 'cove', 'driftwood', 'riptide']);
  expect(st.link.direct).toHaveLength(9);
  expect(st.link.relay).toHaveLength(9);
  expect(st.link.region).toBe('fra');   // the relay's region, off the TV's `created`, beside the board
  expect(['open', 'failed', 'no-webrtc']).toContain(st.fastlane.result);
  expect(st.device.app).toBe(false);
  expect(['web', 'unknown']).toContain(st.device.tv);   // 'web' rides the QR's ?pbp=, which this join skips

  // With the switch off, the same form sends the answers and nothing else.
  await bob.route(ENDPOINT, (route) => {
    posted = { body: JSON.parse(route.request().postData() || 'null') };
    return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*' } });
  });
  await bob.locator('#result-ask .fb-face').nth(1).click();
  // "What's sent" shows this cup's own values.
  await bob.locator('#fb-whats').click();
  await expect(bob.locator('#fb-sent-list')).toContainText(/Server region\s*Germany/);
  await expect(bob.locator('#fb-sent-list')).toContainText(/4 races, you came (\d(st|nd|rd|th)(, )?){4}/);
  await bob.locator('#fb-back').click();
  await bob.locator('#fb-stats').click();
  await bob.locator('#fb-send').click();
  await expect(bob.locator('#result-ask-done')).toBeVisible();
  expect(await bob.locator('#feedback-overlay').isVisible()).toBe(false);
  expect(posted.body.data.stats).toBeUndefined();
  expect(posted.body.session).toBeUndefined();
  expect(posted.body.fun).toBe(2);
  expect(posted.body.answers).toEqual({});

  // Leaving and joining back lands a fresh page on the same final board: still answered.
  await bob.reload();
  await bob.fill('#name-input', 'Bob');
  await bob.click('#join-btn');
  await expect(bob.locator('#results-title')).toContainText('Final', { timeout: 15000 });
  await expect(bob.locator('#result-ask-done')).toBeVisible();
  await expect(bob.locator('#result-ask .fb-face').first()).toBeHidden();
  // ...and the flag is gone once that board is.
  await alice.click('#newgame-btn');
  await expect.poll(() => bob.evaluate(() => localStorage.getItem('tinytrack_feedback_sent'))).toBeNull();
  // Alice sent on the board, so leaving the lobby after it does not ask again.
  await alice.waitForSelector(visible('#lobby'));
  await alice.click('#lobby-close');
  await alice.waitForSelector(visible('#name'));
  await alice.waitForTimeout(300);
  await expect(alice.locator('#feedback-overlay')).toBeHidden();
});

test('every way out asks until this cup\'s feedback is sent, the lobby after a cup included', async ({ page, browser }) => {
  const roomCode = await openDisplay(page);
  const alice = await joinController(browser, roomCode, 'Alice');
  const bob = await joinController(browser, roomCode, 'Bob');
  let posted = null;
  await alice.route(ENDPOINT, (route) => {
    posted = JSON.parse(route.request().postData() || 'null');
    return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*' } });
  });
  await page.waitForFunction(() => window.__net.mode === 'cup' && window.__net.trackId != null, null, { timeout: 10000 });
  const leave = async (phone, from = '#pause-leave') => {
    await phone.click(from);
    await phone.waitForSelector(visible('#name'));
  };
  const rejoin = async (phone, name) => {
    await phone.fill('#name-input', name);
    await phone.click('#join-btn');
    await phone.waitForSelector(visible('#pause-overlay'), { timeout: 15000 });
  };

  // A phone that never drove has nothing to say on its way out.
  const carol = await joinController(browser, roomCode, 'Carol');
  await carol.waitForSelector(visible('#lobby'));
  await leave(carol, '#lobby-close');
  await carol.waitForTimeout(300);
  await expect(carol.locator('#feedback-overlay')).toBeHidden();

  await startRace(alice, [bob]);
  await waitForRacing(page);
  await bob.waitForTimeout(1500);   // a second at the wheel, as raceStats counts it
  await bob.click('#pause-btn');

  // Skipped, it asks again on the next way out.
  for (let i = 0; i < 2; i++) {
    await leave(bob);
    await expect(bob.locator('#fb-form')).toBeVisible();
    await expect(bob.locator('#fb-title')).toHaveText('How was Tiny Track Party?');   // the game, not the cup
    await expect(bob.locator('#fb-send')).toBeDisabled();   // Fun is unanswered until a face
    await expect(bob.locator('#fb-dismiss')).toHaveText('Skip');
    await bob.click('#fb-dismiss');
    await expect(bob.locator('#feedback-overlay')).toBeHidden();
    await rejoin(bob, 'Bob');
  }

  // Sent, it asks no more about this cup.
  await leave(alice);
  await alice.locator('#fb-faces .fb-face').nth(1).click();
  await alice.locator('#fb-send').click();
  await expect(alice.locator('#fb-thanks')).toBeVisible();
  await expect(alice.locator('#feedback-overlay')).toBeHidden({ timeout: 5000 });
  expect(posted).toMatchObject({ fun: 2, data: { cup: { id: 'beach', name: 'Beach Cup' }, asked: 'leaving' } });
  expect(posted.data.stats.races).toEqual([]);   // left during the first race
  expect(posted.data.stats.fastlane.drops).toBe(0);   // leaving closed the link: no drop
  await rejoin(alice, 'Alice');
  await leave(alice);
  await alice.waitForTimeout(300);
  await expect(alice.locator('#feedback-overlay')).toBeHidden();

  // Bob holds the room now. He ends the cup, and leaving the lobby after it
  // still asks, and sends the cup just played.
  await bob.route(ENDPOINT, (route) => {
    posted = JSON.parse(route.request().postData() || 'null');
    return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*' } });
  });
  await bob.click('#pause-newgame');
  await bob.click('#leavecup-confirm');
  await bob.waitForSelector(visible('#lobby'), { timeout: 10000 });
  await leave(bob, '#lobby-close');
  await expect(bob.locator('#fb-title')).toHaveText('How was Tiny Track Party?');
  await bob.locator('#fb-faces .fb-face').nth(3).click();
  await bob.locator('#fb-send').click();
  await expect(bob.locator('#fb-thanks')).toBeVisible();
  expect(posted).toMatchObject({ fun: 4, data: { cup: { id: 'beach', name: 'Beach Cup' }, asked: 'leaving' } });
});

// The gallery's feedback cards go through the live panes, so each one is pinned
// here: a renamed pane would otherwise answer the bare board, not an error.
test('every feedback pane has its gallery scenario', async ({ page }) => {
  const shows = {
    'feedback-form': '#fb-form',
    'feedback-typing': '#fb-typing',
    'feedback-whats-sent': '#fb-whatsent',
    'feedback-thanks': '#fb-thanks',
    'feedback-leaving': '#fb-form'
  };
  for (const [scenario, pane] of Object.entries(shows)) {
    await page.goto(`/controller/index.html?scenario=${scenario}&color=2`);
    await expect(page.locator(pane)).toBeVisible();
    await expect(page.locator('.fb__pane:visible')).toHaveCount(1);
  }
  // After a cup the same button is Back: to the board, its question still up,
  // and what was answered kept for the next face.
  await page.goto('/controller/index.html?scenario=feedback-form&color=2');
  await page.locator('[data-set="controls"] [data-value="great"]').click();
  await expect(page.locator('#fb-dismiss')).toHaveText('Back');
  await page.locator('#fb-dismiss').click();
  await expect(page.locator('#feedback-overlay')).toBeHidden();
  await page.locator('#result-ask .fb-face').nth(1).click();
  await expect(page.locator('[data-set="controls"] [data-value="great"]')).toHaveAttribute('aria-checked', 'true');
  await page.goto('/controller/index.html?scenario=feedback-leaving&color=2');
  await expect(page.locator('#fb-title')).toHaveText('How was Tiny Track Party?');
  await expect(page.locator('#fb-send')).toBeDisabled();
  await page.goto('/controller/index.html?scenario=feedback-sent&color=2');
  await expect(page.locator('#result-ask-done')).toBeVisible();
  await expect(page.locator('#result-ask .fb-face').first()).toBeHidden();
  await expect(page.locator('#feedback-overlay')).toBeHidden();
});
