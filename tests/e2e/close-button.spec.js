// @ts-check
// The close button in a plain browser (closeButton.js + orientation.js): any tap
// asks for fullscreen, and the X is the way out of it. In a room it backs out
// to the name screen instead, staying fullscreen; on the name screen, where
// there is no room to leave, it shows only while fullscreen. The auto-enter always stays on, so the next
// tap goes fullscreen again; the tap on the X itself must not, or the X would
// do nothing.
const { test, expect, openDisplay, visible } = require('./helpers');

test('on the name screen the X shows only while fullscreen, and leaves it', async ({ page, browser }) => {
  const roomCode = await openDisplay(page);
  // The touch gate keeps desktops out, so this phone has to be a touch device.
  const context = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true });
  const phone = await context.newPage();
  await phone.goto(`/${roomCode}`);
  const isFullscreen = () => phone.evaluate(() => !!document.fullscreenElement);

  await expect(phone.locator('#close-btn')).toBeHidden();
  await phone.locator('.name-wordmark').tap();
  await expect.poll(isFullscreen).toBe(true);
  await expect(phone.locator('#close-btn')).toBeVisible();

  await phone.locator('#close-btn').tap();
  await expect.poll(isFullscreen).toBe(false);
  await expect(phone.locator('#close-btn')).toBeHidden();
  // The exit holds: nothing re-enters on its own, only a later tap.
  await phone.waitForTimeout(300);
  expect(await isFullscreen()).toBe(false);

  await phone.locator('.name-wordmark').tap();
  await expect.poll(isFullscreen).toBe(true);
  await context.close();
});

test('in a room the X backs out to the name screen and stays fullscreen', async ({ page, browser }) => {
  const roomCode = await openDisplay(page);
  const context = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true });
  await context.addInitScript(() => {
    try { localStorage.setItem('tinytrack_seen_help', '1'); } catch (_) {}
  });
  const phone = await context.newPage();
  await phone.goto(`/${roomCode}`);
  const isFullscreen = () => phone.evaluate(() => !!document.fullscreenElement);

  await phone.fill('#name-input', 'Ann');
  await phone.locator('#join-btn').tap();   // the join tap goes fullscreen too
  await phone.waitForSelector(visible('#lobby'));
  await expect(page.locator('#players')).toContainText('Ann');
  await expect.poll(isFullscreen).toBe(true);
  await expect(phone.locator('#lobby-close')).toBeVisible();

  // No X while a dialog is up: a player reaching for it to close the dialog
  // would leave the game.
  await phone.locator('#settings-btn').tap();
  await expect(phone.locator('#settings-overlay')).toBeVisible();
  await expect(phone.locator('#lobby-close')).toBeHidden();
  await phone.locator('#settings-done').tap();
  await expect(phone.locator('#lobby-close')).toBeVisible();

  // Fullscreen stays: any tap on the name screen would only enter it again.
  // That screen's X is the way out of it.
  await phone.locator('#lobby-close').tap();
  await phone.waitForSelector(visible('#name'));
  await expect(page.locator('#players')).not.toContainText('Ann');
  expect(await isFullscreen()).toBe(true);
  await expect(phone.locator('#close-btn')).toBeVisible();
  // The field is left unfocused: on a phone a focus raises the keyboard.
  await expect(phone.locator('#name-input')).not.toBeFocused();
  await context.close();
});

// Going fullscreen uses up the tap, and the share sheet needs one of its own.
test('the share button opens the share sheet, not fullscreen', async ({ page, browser }) => {
  const roomCode = await openDisplay(page);
  const context = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true });
  const phone = await context.newPage();
  await phone.goto(`/${roomCode}`);
  await phone.evaluate(() => {
    Object.defineProperty(navigator, 'share', { configurable: true, value: async ({ url }) => {
      window.shared = { url, tap: navigator.userActivation.isActive };
    } });
    // The cup's last board, without racing a cup for it.
    document.getElementById('name').classList.add('hidden');
    for (const id of ['results', 'result-ask']) document.getElementById(id).classList.remove('hidden');
  });
  await phone.locator('#result-share').tap();
  await expect.poll(() => phone.evaluate(() => window.shared)).toEqual({ url: 'https://paperballoon.games', tap: true });
  await phone.waitForTimeout(300);
  expect(await phone.evaluate(() => !!document.fullscreenElement)).toBe(false);
  await context.close();
});
