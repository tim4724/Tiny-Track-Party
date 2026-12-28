// @ts-check
// Device chooser: the display URL on a phone-sized viewport offers the
// choice of sharing or hosting and defers the engine boot (and with it the room)
// until a choice is made; big screens never see it.
const { test, expect, builtImage, openDisplay } = require('./helpers');

test('phone-sized visit gets the chooser and defers the engine boot', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  const engineFetches = [];
  const photos = [];
  const photo = builtImage('pit-pass/riptide.webp');
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (request.url() === photo) photos.push(pathname);
    if (/\/engine\/[^/]+\/.*\.(mjs|wasm|filamat)$/.test(pathname)) engineFetches.push(pathname);
  });
  await page.goto('/');

  await page.waitForSelector('#device-choice', { state: 'visible' });
  const chooser = page.locator('#device-choice');
  const poster = await chooser.locator('source').getAttribute('srcset');
  expect(poster).toMatch(/^\/bundle\/landing-\d+\.[0-9A-F]{8}\.webp /);
  await expect(page.locator('link[as=image]')).toHaveAttribute('imagesrcset', poster);
  await expect(chooser.getByRole('link', { name: 'Contact' })).toHaveAttribute('href', 'https://paperballoon.games/contact');
  await expect(chooser.getByRole('link', { name: 'Download on Apple TV' })).toHaveAttribute('href', /apps\.apple\.com/);
  await expect(chooser.getByRole('link', { name: 'Get it on Google Play' })).toHaveAttribute('href', /play\.google\.com/);
  await expect.poll(() => chooser.locator('.stores img').evaluateAll((imgs) => imgs.map((img) => img.naturalWidth > 0))).toEqual([true, true]);
  await expect(chooser).not.toContainText('@');
  // The boot must take the DEFERRED path: __deviceChoicePending flips true the
  // moment whenDeviceChosen defers (deterministic — the chooser itself is
  // visible from first paint, before the module runs). The whole engine boot
  // waits behind it, so there is no net yet and not one engine byte has been
  // asked for: a phone reading the landing never pays for the 3D.
  await page.waitForFunction(() => window.__deviceChoicePending === true);
  expect(await page.evaluate(() => typeof window.__net)).toBe('undefined');
  expect(engineFetches).toEqual([]);
  expect(photos).toHaveLength(0);

  // Committing to the big screen creates the room and dismisses the chooser.
  await page.click('#device-continue');
  await page.waitForFunction(() => window.__net && window.__net.roomCode, null, { timeout: 20000 });
  expect(engineFetches.some((url) => url.endsWith('/ttp_runtime.mjs'))).toBe(true);
  await page.waitForSelector('#device-choice', { state: 'hidden' });
  await expect.poll(() => photos.length).toBe(1);
});

test('the whole chooser fits in portrait and landscape, including with browser chrome', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/');
  await page.waitForFunction(() => window.__deviceChoicePending);
  await page.evaluate(() => document.fonts.ready);

  // Check with the full public address. The local host is much shorter.
  const address = page.locator('#device-share-host');
  await address.evaluate((host) => { host.textContent = 'tinytrack.paperballoon.games'; });
  const sizes = [[390, 844], [844, 390], [320, 568], [568, 320], [544, 320], [375, 547], [280, 533], [320, 626], [653, 232], [844, 330]];
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    await expect(page.locator('#device-share')).toBeInViewport({ ratio: 1 });
    await expect(page.locator('#device-continue')).toBeInViewport({ ratio: 1 });
    const lines = await address.evaluate((el) => Math.round(el.offsetHeight / parseFloat(getComputedStyle(el).lineHeight)));
    expect(lines, `Address at ${width} × ${height}`).toBe(1);
    const overflow = await page.locator('#device-choice').evaluate((el) =>
      [el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight]);
    expect(overflow, `${width} × ${height}`).toEqual([0, 0]);

    // The title leads the portrait stack. In landscape the race fills
    // the left column, with the title and actions together on the right.
    const demo = await page.locator('#device-trailer').boundingBox();
    const title = await page.locator('#device-choice-title').boundingBox();
    const share = await page.locator('#device-share').boundingBox();
    if (width > height) {
      expect(demo.x + demo.width).toBeLessThanOrEqual(share.x);
      expect(title.x).toBeGreaterThanOrEqual(share.x);
    } else {
      expect(title.y + title.height).toBeLessThan(demo.y);
      expect(demo.y + demo.height).toBeLessThan(share.y);
    }
  }
  expect(await page.evaluate(() => window.__deviceChoicePending)).toBe(true);
});

test('sharing, copying and watching the trailer leave the chooser in control', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.waitForFunction(() => window.__deviceChoicePending);
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'share', { configurable: true, value: async ({ url }) => { window.shared = url; } });
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (url) => { window.copied = url; } } });
  });

  const share = page.locator('#device-share');
  const { host, origin } = new URL(page.url());
  await expect(share).toContainText(host);
  await share.click();
  expect(await page.evaluate(() => window.shared)).toBe(origin);
  await page.evaluate(() => Object.defineProperty(navigator, 'share', { value: undefined }));
  await share.click();
  await expect(share).toContainText('Copied!');
  expect(await page.evaluate(() => window.copied)).toBe(origin);

  const watch = page.locator('#device-trailer');
  await watch.click();
  await expect(page.locator('#trailer-close')).toBeFocused();
  await page.goBack();
  await expect(page.locator('#trailer')).toBeHidden();
  await expect(watch).toBeFocused();
  expect(await page.evaluate(() => window.__deviceChoicePending)).toBe(true);
});

test('big screens never see the chooser', async ({ page }) => {
  await openDisplay(page); // room created straight away at 1280x720
  await expect(page.locator('#device-choice')).toBeHidden();
  // Behavioural signal, not just CSS: a big-screen boot takes the immediate path,
  // it never defers behind the chooser (the inverse of the deferred-path test above).
  expect(await page.evaluate(() => window.__deviceChoicePending)).toBeFalsy();
});
