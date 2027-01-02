const { test, expect } = require('./helpers');

test('a failed tour does not rewind the other recordings on resume', async ({ page }) => {
  await page.route('**/assets/shots/web/screen-tour.mp4', route => route.abort());
  await page.goto('/gallery-shots.html');
  const videos = page.locator('#tours video');
  if (!await videos.first().evaluate(v => v.canPlayType('video/mp4; codecs="avc1.4d401f"'))) return;
  await page.getByRole('button', { name: 'Play all' }).click();
  await expect(page.getByRole('link', { name: 'Download MP4' })).toBeVisible();
  await page.locator('#tour-chapters button', { hasText: 'Standings' }).click();
  const working = page.locator('#tour-videos figure:not(:has(.tour-download)) video');
  await expect(working).toHaveCount(2);
  await expect.poll(() => working.evaluateAll(vs => vs.every(v => !v.seeking && v.currentTime > 10))).toBe(true);
  await page.getByRole('button', { name: 'Pause all' }).click();
  const resume = await working.evaluateAll(vs => Math.min(...vs.map(v => v.currentTime)));
  await page.getByRole('button', { name: 'Play all' }).click();
  await expect.poll(() => working.evaluateAll((vs, at) =>
    vs.every(v => !v.paused && v.currentTime > at), resume)).toBe(true);
});

test('the store pictures switch language', async ({ page }) => {
  await page.goto('/gallery-shots.html');
  await page.getByRole('button', { name: 'Store pictures' }).click();
  const first = page.locator('.store-set img').first();
  await expect(page.locator('.store-set img')).toHaveCount(8);
  await expect(first).toHaveAttribute('src', /store\/en\//);
  await page.getByLabel('Language').selectOption('ja');
  await expect(first).toHaveAttribute('src', /store\/ja\//);
  await expect.poll(() => first.evaluate((img) => img.naturalWidth)).toBe(1920);
});

test('the race tours share speed and timestamp controls and show individual playback times', async ({ page }) => {
  await page.goto('/gallery-shots.html');
  const videos = page.locator('#tours video');
  const clocks = page.locator('.tour-time b');
  const speed = rate => page.getByRole('button', { name: rate + '×', exact: true });
  const rates = () => videos.evaluateAll(vs => vs.map(v => v.playbackRate));
  const { tourChapters, tours } = await (await page.request.get('/assets/shots/manifest.json')).json();
  const chapter = label => page.locator('#tour-chapters button', { hasText: label });
  async function jump(label) {
    const index = tourChapters.findIndex(c => c.label === label);
    const from = tourChapters[index].at, to = tourChapters[index + 1].at;
    await chapter(label).click();
    await expect(chapter(label)).toHaveAttribute('aria-current', 'time');
    await expect.poll(() => videos.evaluateAll((vs, [begin, end]) =>
      vs.every(v => !v.paused && v.currentTime > begin && v.currentTime < end), [from, to])).toBe(true);
  }
  await expect(clocks).toHaveText(Array(3).fill('0:00.00'));
  await expect(speed(1)).toHaveAttribute('aria-pressed', 'true');
  await expect(chapter('Standings')).toContainText(/0:\d\d\.\d\d/);
  await speed(0.25).click();
  expect(await rates()).toEqual([0.25, 0.25, 0.25]);
  expect(await videos.evaluateAll(vs => vs.every(v => v.paused && !v.readyState))).toBe(true);

  if (!await videos.first().evaluate(v => v.canPlayType('video/mp4; codecs="avc1.4d401f"'))) return;
  await jump('Race times');
  await jump('Standings');
  await jump('Results');
  await jump('Podium');
  expect(await rates()).toEqual([0.25, 0.25, 0.25]);
  await speed(0.5).click();
  expect(await rates()).toEqual([0.5, 0.5, 0.5]);
  await page.getByRole('button', { name: 'Pause all' }).click();
  await videos.last().evaluate(v => { v.currentTime = 8.45; });
  await expect(clocks.last()).toHaveText('0:08.45');
  await expect(clocks.first()).not.toHaveText('0:08.45');
  await page.getByRole('button', { name: 'Watch finishes' }).click();
  await expect.poll(() => videos.evaluateAll((vs, times) =>
    vs.every((v, i) => !v.paused && v.currentTime >= times[i] && v.currentTime < times[i] + 2),
    tours.map(t => t.finish))).toBe(true);
  expect(await rates()).toEqual([0.5, 0.5, 0.5]);
  await speed(1).click();
  expect(await rates()).toEqual([1, 1, 1]);
});

test('Web vs TVs keeps the three tours independent of the still comparison', async ({ page }) => {
  const media = [];
  page.on('request', request => {
    if (request.url().endsWith('/screen-tour.mp4')) media.push(request.url());
  });
  await page.goto('/gallery-shots.html');
  const videos = page.locator('#tours video');
  await expect(videos).toHaveCount(3);
  for (const label of ['Web', 'Android TV', 'Apple TV']) {
    await expect(page.getByRole('button', { name: `Play ${label} race tour` })).toBeVisible();
  }
  const urls = await videos.evaluateAll(vs => vs.map(v => v.src));
  expect(new Set(urls).size).toBe(3);
  expect(media).toEqual([]);
  for (const url of urls) {
    const res = await page.request.get(url, { headers: { Range: 'bytes=0-1023' } });
    expect(res.status()).toBe(206);
    expect(res.headers()['content-type']).toBe('video/mp4');
  }
  const web = videos.first();
  await web.evaluate(v => { v.dataset.original = 'yes'; });
  await page.getByRole('button', { name: 'Swipe' }).click();
  await expect(page.locator('.mode-swipe').first()).toBeVisible();
  await expect(web).toHaveAttribute('data-original', 'yes');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('#tour-chapters button')).toHaveCount(12);
  expect(await page.locator('#tour-chapters').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  const rects = await videos.evaluateAll(vs => vs.map(v => v.getBoundingClientRect().toJSON()));
  expect(rects[1].top).toBeGreaterThan(rects[0].bottom);
  expect(rects[2].top).toBeGreaterThan(rects[1].bottom);
  expect(rects.every(r => r.left >= 0 && r.right <= 390)).toBe(true);

  // Some Chromium builds omit H.264. The file and range checks above
  // still run on those hosts.
  if (!await web.evaluate(v => v.canPlayType('video/mp4; codecs="avc1.4d401f"'))) return;
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByRole('button', { name: 'Play Web race tour' }).click();
  await expect.poll(() => web.evaluate(v => v.currentTime)).toBeGreaterThan(0);
  expect(await videos.evaluateAll(vs => vs.map(v => v.paused))).toEqual([false, true, true]);
  await page.getByRole('button', { name: 'Pause all' }).click();
  await page.getByRole('button', { name: 'Watch finishes' }).click();
  const manifest = await page.request.get('/assets/shots/manifest.json');
  const finishes = (await manifest.json()).tours.map(t => t.finish);
  await expect.poll(() => videos.evaluateAll((vs, times) =>
    vs.every((v, i) => v.controls && !v.paused && v.currentTime > times[i] && v.videoWidth > 0), finishes))
    .toBe(true);
  await page.getByRole('button', { name: 'Pause all' }).click();
  await expect.poll(() => videos.evaluateAll(vs => vs.every(v => v.paused))).toBe(true);
  await page.getByRole('button', { name: 'Play all' }).click();
  await expect.poll(() => videos.evaluateAll(vs => vs.every(v => !v.paused))).toBe(true);
});
