// @ts-check
// The host's Graphics row (Performance / Quality): the JS glue on both ends
// (the display's set-frame-rate verdict case and its persistence, the
// settings card's row).
// The rule, the offer and the host gate are pinned in render_scale_check and
// abi_check.
//
// Under automation the render scale never adapts, so no display here can EARN
// the offer; a remembered Quality choice is the one way in, and it is the real
// one — the offer always stands while half rate is on, so the host can switch
// back.
const { test, expect, openDisplay, joinController } = require('./helpers');

test('a remembered Quality choice is offered to the host, and Performance puts it away', async ({ page, browser }) => {
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('rate-seeded')) {
      sessionStorage.setItem('rate-seeded', '1');
      localStorage.setItem('tinytrack_half_rate', '1');
    }
  });
  const roomCode = await openDisplay(page);
  const alice = await joinController(browser, roomCode, 'Alice'); // first in → host
  const bob = await joinController(browser, roomCode, 'Bob');
  await expect(page.locator('#players')).toContainText('Bob');

  // Non-host: the row shows what the TV is set to, locked.
  await bob.click('#settings-btn');
  await expect(bob.locator('#rate-row')).toBeVisible();
  await expect(bob.locator('#rate-half')).toHaveAttribute('aria-checked', 'true');
  await expect(bob.locator('#rate-full')).toBeDisabled();

  // Host: the row, with the remembered choice picked and the panel's half rate.
  await alice.click('#settings-btn');
  await expect(alice.locator('#rate-row')).toBeVisible();
  await expect(alice.locator('#rate-half')).toHaveAttribute('aria-checked', 'true');
  await expect(alice.locator('#rate-half-hz')).toHaveText(/^\d+ fps$/);

  // Performance: the display forgets the choice, and — holding 60 under
  // automation, so never having earned the offer — stops offering it. Both
  // open cards follow.
  await alice.click('#rate-full');
  await expect(alice.locator('#rate-row')).toBeHidden();
  await expect(bob.locator('#rate-row')).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('tinytrack_half_rate'))).toBe('0');
});

test('open TV settings follow the host colour through handover, steering stays personal', async ({ page, browser }) => {
  await page.addInitScript(() => localStorage.setItem('tinytrack_half_rate', '1'));
  const roomCode = await openDisplay(page);
  const alice = await joinController(browser, roomCode, 'Alice');
  const bob = await joinController(browser, roomCode, 'Bob');
  const carol = await joinController(browser, roomCode, 'Carol');
  const badge = phone => phone.locator('#me-name').evaluate(el => getComputedStyle(el).backgroundColor);
  const bobFill = await badge(bob);
  const carolFill = await badge(carol);
  await bob.click('#settings-btn');
  await carol.click('#settings-btn');

  const expectGuest = async host => {
    const hostColor = await host.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--car'));
    await expect(carol.locator('#tv-seg')).toHaveCSS('--host-color', hostColor);
    await expect(carol.locator('.host-chip__lock')).toBeVisible();
    await expect(carol.locator('#input-tilt')).toHaveCSS('background-color', carolFill);
    const sound = carol.locator('#sound-on');
    await expect(sound).toBeDisabled();
    await expect(carol.locator('#rate-half')).toBeDisabled();
    const tint = await sound.evaluate(el => getComputedStyle(el).backgroundColor);
    expect(tint).not.toBe(await badge(host));
    await expect(carol.locator('#rate-half')).toHaveCSS('background-color', tint);
    return tint;
  };

  const original = await expectGuest(alice);
  await alice.click('#lobby-close');
  await expect(bob.locator('#sound-on')).toBeEnabled();
  await expect(bob.locator('#sound-on')).toHaveCSS('background-color', bobFill);
  await expect(bob.locator('#rate-half')).toHaveCSS('background-color', bobFill);
  expect(await expectGuest(bob)).not.toBe(original);
});
