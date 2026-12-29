// @ts-check
// The phone's pause menu (pauseMenu.js). In a race the pause button holds the
// close button's corner, and the way out is the menu's "Leave game". The phone
// that asked for the pause gets its choices at once; every other phone, and
// all of them on a TV pause, waits a beat so a thumb mid-press can't land on
// one. End cup is the host's, refused by the display from anyone else, and a
// host who leaves hands it on with the race still paused.
const { test, expect, openDisplay, joinController, startRace, waitForRacing, visible } = require('./helpers');

// Capture the first visible state inside each phone. A round trip through
// Playwright and the other phone can outlast the entire arming interval.
async function observePause(phone) {
  await phone.evaluate(() => {
    const overlay = document.querySelector('#pause-overlay');
    window.__pauseEntry = null;
    const observer = new MutationObserver(() => {
      if (overlay.classList.contains('hidden')) return;
      observer.disconnect();
      window.__pauseEntry = {
        arming: overlay.classList.contains('pause--arming'),
        visibility: getComputedStyle(document.querySelector('#pause-continue')).visibility,
      };
    });
    observer.observe(overlay, { attributes: true, attributeFilter: ['class'] });
  });
}

async function expectPause(phone, arming) {
  await expect(phone.locator('#pause-overlay')).toBeVisible();
  expect(await phone.evaluate(() => window.__pauseEntry))
    .toEqual({ arming, visibility: arming ? 'hidden' : 'visible' });
  await expect(phone.locator('#pause-continue')).toBeVisible();
}

test('after closing a menu with a pointer, Space and Enter drive the car', async ({ page, browser }) => {
  const room = await openDisplay(page);
  const phone = await joinController(browser, room, 'Alice');
  await startRace(phone, []);
  await waitForRacing(page);
  await phone.evaluate(() => {
    const net = window.__net, send = net.sendControl.bind(net);
    net.sendControl = sample => { window.__lastInput = sample; send(sample); };
  });
  for (const [open, close] of [['pause-btn', 'pause-continue'], ['settings-btn-game', 'settings-done']]) {
    await phone.click('#' + open);
    await phone.click('#' + close);
    await expect(phone.locator('#' + close)).toBeHidden();
    await phone.keyboard.down('Space');
    await expect.poll(() => phone.evaluate(() => window.__lastInput?.b)).toBeGreaterThan(0);
    await phone.keyboard.up('Space');
    await phone.keyboard.down('Enter');
    await expect.poll(() => phone.evaluate(() => window.__lastInput?.h)).toBe(1);
    await phone.keyboard.up('Enter');
    await expect(phone.locator('#pause-overlay, #settings-overlay').filter({ visible: true })).toHaveCount(0);
  }
});

test('the pause menu opens for a display that does not answer, and Continue closes it', async ({ page, browser }) => {
  const room = await openDisplay(page);
  const phone = await joinController(browser, room, 'Alice');
  await startRace(phone, []);
  await waitForRacing(page);
  await phone.evaluate(() => {
    const net = window.__net, send = net.send.bind(net);
    net.send = (type, payload) => { if (type !== window.MSG.PAUSE_GAME) send(type, payload); };
  });
  await phone.click('#pause-btn');
  await expect(phone.locator('#pause-leave')).toBeVisible();
  await expect(page.locator('#pause-overlay')).toBeHidden();
  await phone.click('#pause-continue');
  await expect(phone.locator('#pause-overlay')).toBeHidden();
  await phone.click('#pause-btn');
  await phone.click('#pause-leave');
  await expect(phone.locator('#feedback-overlay')).toBeVisible();
});

test('the scene under the pause frost stops drawing once settled, and Continue draws again', async ({ page, browser }) => {
  // Stage.setCovered: the frost shows the last drawn frame, so past the settle
  // the loop steps undrawn, counted at the renderer's own frame call as
  // welcome.spec counts the title board's.
  const roomCode = await openDisplay(page);
  const alice = await joinController(browser, roomCode, 'Alice');
  await page.waitForFunction(() => window.__net.mode === 'cup', null, { timeout: 10000 });
  await startRace(alice, []);
  await waitForRacing(page);
  await page.evaluate(() => {
    const d = window.__scene.display;
    const frame = d.frame.bind(d);
    window.__drawn = 0;
    d.frame = (dt) => { window.__drawn++; return frame(dt); };
  });

  // Driving shortcuts must leave focused buttons to the browser. The HUD
  // beneath the menu must stay out of reach, including in reverse tab order.
  await alice.locator('#settings-btn-game').press('Enter');
  await alice.locator('#settings-done').press('Space');
  await expect(alice.locator('#settings-btn-game')).toBeFocused();
  await alice.locator('#pause-btn').press('Enter');
  await page.waitForSelector(visible('#pause-overlay'));
  await expect(alice.locator('#pause-continue')).toBeFocused();
  await alice.keyboard.press('Shift+Tab');
  await expect(alice.locator('#pause-leave')).toBeFocused();
  await alice.keyboard.press('Tab');
  await expect(alice.locator('#pause-continue')).toBeFocused();
  await page.waitForTimeout(1500);
  const settled = await page.evaluate(() => window.__drawn);
  await page.waitForTimeout(1000);
  expect(await page.evaluate(() => window.__drawn), 'a frosted scene must not draw').toBe(settled);

  await alice.keyboard.press('Enter');
  await expect(alice.locator('#pause-btn')).toBeFocused();
  await expect(page.locator('#pause-overlay')).toBeHidden();
  await page.waitForFunction((n) => window.__drawn > n + 10, settled, { timeout: 20000 });
});

test('pause arms the other phones, End cup is the host\'s, and leaving keeps the race paused', async ({ page, browser }) => {
  const roomCode = await openDisplay(page);
  const alice = await joinController(browser, roomCode, 'Alice'); // host
  const bob = await joinController(browser, roomCode, 'Bob');
  await page.waitForFunction(() => window.__net.mode === 'cup', null, { timeout: 10000 });
  await expect(alice.locator('#lobby-close')).toBeVisible();
  await startRace(alice, [bob]);
  await waitForRacing(page);
  await expect(alice.locator('#close-btn')).toBeHidden();
  await expect(alice.locator('#lobby-close')).toBeHidden();

  // Bob asked for the pause: his choices are up at once, Alice's wait a beat.
  await Promise.all([observePause(alice), observePause(bob)]);
  await bob.click('#pause-btn');
  await Promise.all([expectPause(alice, true), expectPause(bob, false)]);

  await expect(alice.locator('#pause-newgame')).toBeVisible();
  await expect(alice.locator('#latency')).toBeHidden();
  await expect(bob.locator('#latency')).toBeHidden();
  await expect(bob.locator('#pause-newgame')).toBeHidden();
  await expect(bob.locator('#pause-leave')).toBeVisible();
  await alice.click('#pause-newgame');
  await expect(alice.locator('#leavecup-cancel')).toBeFocused();
  await alice.goBack();
  await expect(alice.locator('#leavecup-overlay')).toBeHidden();
  await expect(alice.locator('#pause-newgame')).toBeVisible();
  // However a guest sends it, the display refuses End cup.
  await bob.evaluate(() => window.__net.send(window.MSG.RETURN_TO_LOBBY));
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => window.__net.roomState)).toBe('playing');

  await bob.click('#pause-continue');
  await expect(page.locator('#pause-overlay')).toBeHidden();
  await expect(alice.locator('#pause-overlay')).toBeHidden();
  await expect(alice.locator('#latency')).toBeVisible();

  // A TV pause (back on the display) arms every phone.
  await expect(bob.locator('#pause-overlay')).toBeHidden();
  await Promise.all([observePause(alice), observePause(bob)]);
  await page.goBack();
  await Promise.all([expectPause(alice, true), expectPause(bob, true)]);

  // The host leaves: the race stays paused and Bob is promoted, menu and all.
  await alice.click('#pause-leave');
  await alice.waitForSelector(visible('#name'));
  await expect(bob.locator('#pause-newgame')).toBeVisible();
  await expect(bob.locator('#pause-newgame')).toHaveText('End cup for everyone');
  expect(await page.evaluate(() => window.__net.roomState)).toBe('playing');
  await expect(page.locator('#pause-overlay')).toBeVisible();

  await bob.click('#pause-newgame');
  await bob.click('#leavecup-confirm');
  await page.waitForFunction(() => window.__net.roomState === 'lobby', null, { timeout: 10000 });
  await expect(bob.locator(visible('#lobby'))).toBeVisible();
});
