// @ts-check
// What the two apps load, from each tree a server hands out.
//
// From site/ the code and images use names the hosts cache for good. The rule is
// public/.htaccess's immutable <If>, the names are scripts/build-site.mjs's. A
// script tag or a fetch that goes around the build is refetched on every load
// and can pair with an older bundle, which is what the names exist to rule out.
//
// From the sources the apps still boot. The rest of the suite runs against
// site/, and the bundler resolves imports a browser cannot, so this is the one
// place that would notice `npm run dev` breaking.
const fs = require('fs');
const path = require('path');
const { test, expect, builtImage, openDisplay } = require('./helpers');

const HTACCESS = fs.readFileSync(path.join(__dirname, '..', '..', 'public', '.htaccess'), 'utf8');
const IMMUTABLE = new RegExp(/^<If "%\{REQUEST_URI\} =~ m#(.+)#">\n +Header set Cache-Control "[^"]*immutable"$/m.exec(HTACCESS)[1]);

// Opens the display on `baseURL` and joins a phone. Resolves to the path of
// every code file and image they asked for, from their first request on (which is why
// this is not joinController).
async function bootBoth(browser, baseURL) {
  const code = [];
  const open = async (options) => {
    const page = await (await browser.newContext({ baseURL, ...options })).newPage();
    page.on('request', (r) => {
      const { pathname } = new URL(r.url());
      if (/\.(js|mjs|css|wasm|filamat|bin|webp|svg|png|jpe?g)$/.test(pathname)) code.push(pathname);
    });
    return page;
  };
  const display = await open({});
  await openDisplay(display);
  // The host uses NativePartyConnection. Only a phone needs the kit's socket.
  const kitSocket = /^\/partyplug\/PartyConnection\./;
  expect(code.filter((p) => kitSocket.test(p))).toEqual([]);
  expectLoaded(code, [/^\/partyplug\/PartyFastlane\./]);
  const roomCode = await display.evaluate(() => window.__net.roomCode);
  const phone = await open({ viewport: { width: 844, height: 390 } });
  await phone.goto(`/${roomCode}`);
  await phone.fill('#name-input', 'Alice');
  await phone.click('#join-btn');
  await phone.waitForSelector('#name.hidden', { state: 'attached', timeout: 15000 });
  await phone.waitForSelector('#carpick .carthumb__still[data-painted]');
  expectLoaded(code, [kitSocket]);
  return code;
}

function expectLoaded(code, parts) {
  for (const part of parts) expect(code.some((p) => part.test(p)), String(part)).toBe(true);
}

test('from site/, the display and the phone load only content-named code and images', async ({ browser, baseURL }) => {
  const code = await bootBoth(browser, baseURL);
  expect(code.filter((p) => p.endsWith('.filamat'))).toHaveLength(1);
  const packs = code.filter((p) => p.endsWith('.bin'));
  expect(packs.length).toBeGreaterThan(0);
  expect(new Set(packs).size).toBe(packs.length);
  expectLoaded(code, [/^\/bundle\/display\./, /^\/bundle\/controller\./, /\/ttp_runtime\.mjs$/, /\.wasm$/, /\.filamat$/]);
  const imageLists = code.filter(p => p.startsWith('/shared/images.'));
  expect(imageLists).toHaveLength(2);
  expect(imageLists[0]).toBe(imageLists[1]);
  // A CSS background and a car layer selected at runtime.
  expectLoaded(code, [/^\/bundle\/riptide\./, /^\/bundle\/vehicle-gt\.own\./]);
  expect(code.filter((p) => !IMMUTABLE.test(p))).toEqual([]);
});

test('a stale engine URL offers a reload that can boot the new build', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/ttp_runtime.mjs', r => r.fulfill({ status: 404 }), { times: 1 });
  await page.goto('/');
  await page.click('#device-continue');
  await page.click('#newgame-btn');
  await expect(page.getByRole('dialog')).toContainText('reload');
  await expect(page.locator('#boot-reload')).toBeFocused();
  await expect(page.locator('#cover')).toBeHidden();
  await page.click('#boot-reload');
  await page.click('#device-continue');
  await page.waitForFunction(() => window.__net?.roomCode, null, { timeout: 20000 });
  await page.click('#newgame-btn');
  await expect(page.locator('#cover')).toBeHidden({ timeout: 30000 });
  await expect(page.locator('#boot-error')).toBeHidden();
});

test('without WebGL2 the display explains the requirement and closes the room', async ({ page }) => {
  await page.addInitScript(() => {
    const context = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function(type, ...args) {
      return type === 'webgl2' ? null : context.call(this, type, ...args);
    };
  });
  await page.goto('/');
  await page.click('#newgame-btn');
  await expect(page.getByRole('dialog')).toContainText('WebGL2');
  await expect(page.locator('#boot-reload')).toBeVisible();
  expect(await page.evaluate(() => !!window.__net.party?.connected)).toBe(false);
});

test('a late renderer failure retires an already joinable room', async ({ page, request }) => {
  const release = Promise.withResolvers();
  await page.route('**/*.filamat', async route => {
    await release.promise;
    await route.fulfill({ status: 503 });
  });
  await page.goto('/');
  await page.waitForFunction(() => window.__net?.roomCode);
  const lookup = await page.evaluate(() =>
    window.RELAY_URL.replace(/^ws/, 'http') + '/room/' + window.__net.roomCode);
  expect((await request.get(lookup)).status()).toBe(200);
  await page.click('#newgame-btn');
  release.resolve();
  await expect(page.locator('#boot-error')).toBeVisible();
  await expect.poll(async () => (await request.get(lookup)).status()).toBe(404);
});

test('a truncated material pack falls back to the original files', async ({ page }) => {
  const files = [];
  await page.route('**/*.filamat', (route) => {
    const file = path.basename(route.request().url());
    if (file === 'materials.filamat') return route.fulfill({ body: 'short' });
    files.push(file);
    return route.continue();
  });
  await openDisplay(page);
  const native = path.join(__dirname, '../../public/display/engine/native');
  expect(files.sort()).toEqual(fs.readdirSync(native).filter((f) => f.endsWith('.filamat')).sort());
});

test('from the sources, the display and the phone still boot', async ({ browser }, testInfo) => {
  const code = await bootBoth(browser, testInfo.config.metadata.sourceURL);
  expectLoaded(code, [/\/assets\/pit-pass\/vehicle-gt\.own\.webp$/]);
  expectLoaded(code, [/^\/display\/main\.js$/, /^\/controller\/main\.js$/, /^\/display\/engine\/native\/ttp_runtime\.mjs$/]);
  expect(code.filter((p) => p.startsWith('/bundle/'))).toEqual([]);
});

test('a failed model appears on the next build of the same track', async ({ page }) => {
  // Force the per-file fallback, then fail one of those files as well.
  await page.route('**/bundle/models.*.bin', (route) => route.fulfill({ body: 'short' }));
  const model = 'set-driftwood-trunk';
  const url = `**/toycar/${model}.glb`;
  await page.route(url, (route) => route.fulfill({ status: 503 }));
  await page.goto('/?scenario=racing&track=driftwood&players=1&dpr=0.5');
  await page.waitForFunction(() => window.__scene?.cars.size && window.__scene.sceneBuilt());

  // Read the placed scenery. A successful retry alone can leave a hole if
  // the renderer reuses the first build's static scene on a restart.
  const placed = () => page.evaluate((name) =>
    window.__scene.display.setLayout().pieces.some((piece) => piece.model === name), model);
  expect(await placed()).toBe(false);
  await page.unroute(url);
  await page.evaluate(() => window.__scene.rebuild());
  expect(await placed()).toBe(true);
});

test('material download starts before the WASM response arrives', async ({ page }) => {
  const hold = Promise.withResolvers();
  await page.route('**/*.wasm', async (route) => {
    await hold.promise;
    await route.continue();
  });
  try {
    await Promise.all([
      page.waitForRequest('**/materials.filamat'),
      page.waitForRequest('**/*.wasm'),
      page.goto('/', { waitUntil: 'commit' })
    ]);
  } finally {
    hold.resolve();
  }
  await page.waitForFunction(() => window.__scene?.sceneBuilt());
});

test('every packed model recovers the original GLB bytes', async ({ page }) => {
  await page.goto('/health.txt');
  const packs = await page.evaluate(async () =>
    (await import('/display/render/modelPacks.js')).MODEL_PACKS);
  const root = path.join(__dirname, '../..');
  const seen = new Set();
  for (const { file, size, ranges } of packs) {
    const data = fs.readFileSync(path.join(root, 'site/bundle', file));
    expect(data.length).toBe(size);
    for (const [name, [start, end]] of Object.entries(ranges)) {
      expect(seen.has(name), name).toBe(false);
      seen.add(name);
      const original = fs.readFileSync(path.join(root, 'public/assets/toycar', name + '.glb'));
      expect(data.subarray(start, end).equals(original), name).toBe(true);
    }
  }
  expect(seen.size).toBeGreaterThan(0);
});

test('a missing item icon allows racing and retries on the next track build', async ({ page }) => {
  const url = builtImage('items/rocket.svg');
  let failures = 0;
  await page.route(url, (route) => {
    failures++;
    return route.fulfill({ status: 503 });
  });
  await page.goto('/?scenario=racing&track=tidepool&players=1');
  await page.waitForFunction(() => window.__engine && window.__scene?.sceneBuilt());
  await expect(page.locator('.cell-label').first()).toBeVisible();
  expect(failures).toBeGreaterThan(0);

  await page.unroute(url);
  const icon = await page.evaluate(async () => {
    const scene = window.__scene;
    await scene.setTrack(scene.track);
    const id = scene._order[0];
    scene.itemPickup(id, 'rocket');
    scene.itemReady(id);
    return !!scene.cars.get(id).itemEl.querySelector('svg');
  });
  expect(icon).toBe(true);
});
