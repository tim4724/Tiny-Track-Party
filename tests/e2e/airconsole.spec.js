// @ts-check
// AirConsole mode, end to end: the generated screen.html / controller.html
// entries running the whole session flow over the mocked SDK
// (tests/e2e/airconsole-mock.js, a BroadcastChannel transport) — no relay
// involved, which is the point: the adapter IS the transport here, and this is
// the one place the AC entries, both bootstraps and the retained-state bridge
// (setStateFrame → setCustomDeviceState → onState) are exercised together.
//
// The mock is injected via addInitScript and the real SDK's CDN URL is blocked,
// so window.AirConsole is the mock everywhere the bootstraps look.
//
// LIVE mode (AC_LIVE=1, local only): the REAL SDK through AirConsole's HTTP
// simulator — see the describe block at the bottom. Not part of the default
// suite: it needs the network, a headed Firefox, and ~2 minutes.
const { test, expect, startRace, waitForRacing, finishHumans, inResults, visible } = require('./helpers');
const { firefox } = require('@playwright/test');
const path = require('path');

const MOCK_PATH = path.join(__dirname, 'airconsole-mock.js');

const blockSdk = (page) => page.route('**/airconsole-*.js', (route) =>
  route.fulfill({ status: 200, contentType: 'text/javascript', body: '// blocked: airconsole-mock.js is the SDK' }));

for (const entry of ['screen', 'controller']) {
  test(`AC: ${entry} stays off the web relay when the SDK is unavailable`, async ({ page }) => {
    const calls = [];
    page.on('pageerror', (err) => calls.push(err.message));
    await page.routeWebSocket('**/*', (ws) => { calls.push(ws.url()); ws.close(); });
    await page.route('**/room/**', (route) => { calls.push(route.request().url()); return route.abort(); });
    await blockSdk(page);
    await page.goto('/' + entry + '.html');
    await expect(page.getByText('AirConsole could not load', { exact: false })).toBeVisible();
    await page.waitForFunction(() => !!window.__net);
    if (entry === 'controller') await page.locator('#name-form').dispatchEvent('submit');
    expect(await page.evaluate(() => !!window.__net.party)).toBe(false);
    expect(calls).toEqual([]);
  });
}

async function loadAcDisplay(page) {
  await page.addInitScript(() => { window.__countdownSeconds = 1; });
  await page.addInitScript({ path: MOCK_PATH });
  await blockSdk(page);
  await page.goto('/screen.html', { waitUntil: 'domcontentloaded' });
  // No welcome board in AC — the LOBBY is the boot screen. Asserted HERE,
  // before the engine-boot waits below, so this pins the boot window itself:
  // the welcome is CSS-dead from first paint (display.css) and the bootstrap
  // reveals the lobby's static markup at DOMContentLoaded.
  await expect(page.locator('#welcome')).toBeHidden();
  await expect(page.locator('#lobby')).toBeVisible();
}

async function openAcDisplay(page) {
  await loadAcDisplay(page);
  // …and the room opens through the adapter (roomCode = the SDK ready code).
  await page.waitForFunction(() => {
    const n = window.__net;
    return !!(n && n.flow && n.party && n.roomCode);
  }, null, { timeout: 20000 });
  // The C++ room machine stays; only the transport is the adapter. Asserted
  // like helpers.openDisplay asserts the native pair — a silent fallback to
  // the relay connection would pass every wait above.
  const impls = await page.evaluate(() => ({
    flow: window.__net.flow.constructor.name,
    conn: window.__net.party.constructor.name
  }));
  expect(impls).toEqual({ flow: 'NativeRoomFlow', conn: 'TTPAirConsoleAdapter' });
  await page.evaluate(() => window.__sceneReady);
}

// A phone in AC mode. Unlike the relay suite, controllers open in the
// DISPLAY's context: the mock's transport is a BroadcastChannel, which only
// spans pages sharing a storage partition — an isolated context would be a
// phone on a different planet. (Also why parallel tests can't cross-talk:
// each test's context is its own partition.) Shared localStorage is harmless
// here — the AC storage shim replaces it per page, and clientIds are unused.
// `relay: false` models a relay that delivers no tilt (AirConsole sending
// all-null samples), so the phone never sees one.
async function loadAcController(displayPage, deviceId, nickname, { relay = true, heldPrefs } = {}) {
  const context = displayPage.context();
  const page = await context.newPage();
  await page.addInitScript(({ deviceId, nickname, heldPrefs }) => {
    window.__AC_DEVICE_ID = deviceId;
    window.__AC_NICKNAME = nickname;
    if (heldPrefs) {
      window.__AC_HOLD_PREFS = true;
      window.__AC_PERSISTENT = { ['uid_' + deviceId]: heldPrefs };
    }
  }, { deviceId, nickname, heldPrefs });
  await page.addInitScript({ path: MOCK_PATH });
  // An UNDELEGATED frame, which is what real AirConsole is: DeviceOrientation
  // never fires and the SDK's device_motion relay is the only sensor. So the
  // level feed other suites install (helpers.installLevelSensor) is the relay
  // here, and it starts LATE on purpose: a real Controller App's first relayed
  // sample landed ~1.9 s after page load, long after a 600 ms sensor settle
  // run at the join would have written the phone off as tilt-less — which is
  // how a live phone showed "Tilt: Not available". Self-terminating for the
  // same reason as the DeviceOrientation one: a level sample landing between
  // the spec's lean and its read pulls the smoothed steer back toward centre.
  //
  // The grant is what makes that reachable: a real phone ANSWERS the frame's
  // own motion request ('granted' on Android), and the answer is what starts a
  // settle clock. Headless Chromium answers 'prompt' without it, never settles,
  // and would pass this spec with the bug in place.
  await context.grantPermissions(['accelerometer', 'gyroscope', 'magnetometer']);
  if (relay) await page.addInitScript(() => {
    // A late sample can undo an incorrect unsupported verdict.
    const watch = setInterval(() => {
      if (!window.__tilt) return;
      if (window.__tilt.motionState === 'unsupported') window.__tiltWrittenOff = true;
      if (window.__tilt.haveTilt) clearInterval(watch);
    }, 25);
    setTimeout(() => {
      const id = setInterval(() => {
        if (window.__tilt && window.__tilt.haveTilt) { clearInterval(id); return; }
        if (window.airconsole) window.airconsole.triggerDeviceMotion(0, 0);
      }, 50);
    }, 2500);
  });
  await blockSdk(page);
  await page.setViewportSize({ width: 844, height: 390 }); // landscape-only controller
  await page.goto('/controller.html');
  return page;
}

async function joinAcController(displayPage, deviceId, nickname, { relay = true } = {}) {
  const page = await loadAcController(displayPage, deviceId, nickname, { relay });
  // A fresh device gets the first-run help once its preferences have loaded.
  await page.waitForSelector(visible('#lobby'), { timeout: 15000 });
  if (relay) {
    await page.waitForFunction(() => window.__tilt && window.__tilt.haveTilt, null, { timeout: 15000 });
  }
  await page.click('#settings-done');
  return page;
}

async function holdEngineBoot(page) {
  const wasm = Promise.withResolvers();
  await page.route('**/ttp_runtime.wasm', async (route) => {
    await wasm.promise;
    await route.continue();
  });
  await loadAcDisplay(page);
  await page.waitForFunction(() => window.airconsole._ready);
  return wasm.resolve;
}

test('AC: a phone that joins before the engine boots gets its seat and catalogue', async ({ page }) => {
  await page.addInitScript(() => {
    window.__AC_PERSISTENT = {
      uid_17: { tinytrack_progress: '{"v":1,"cups":{"beach":{"best":1}}}' }
    };
  });
  const release = await holdEngineBoot(page);
  const ana = await loadAcController(page, 17, 'Ana', { relay: false });
  await expect(ana.locator('#name-status')).toHaveText('Waiting for the screen…');
  expect(await page.evaluate(() => !!window.__net)).toBe(false);
  release();

  await expect(ana.locator('#lobby')).toBeVisible({ timeout: 20000 });
  await expect(ana.locator('#carpick button')).toHaveCount(4);
  await expect(page.locator('#players')).toContainText('Ana');
  await expect(beachStars(page)).toHaveAttribute('aria-label', '3 of 3 stars');
  // TEMPORARY: the debug ping (controller-airconsole.js overlay) lights the
  // latency chip. Restore `toBeHidden()` when the overlay and its ping go.
  await expect(ana.locator('#latency')).toBeVisible();
});

test('AC: pause and ad holds during boot apply before audio starts', async ({ page }) => {
  const release = await holdEngineBoot(page);
  await page.evaluate(() => {
    window.airconsole.triggerPause();
    window.airconsole.triggerPause();
    window.airconsole.triggerAdShow();
  });
  release();
  await page.waitForFunction(() => window.__net?.roomCode);
  const gain = () => page.evaluate(() => window.__audio.master.gain.value);
  expect(await gain()).toBe(0);
  await page.evaluate(() => window.airconsole.triggerResume());
  expect(await gain()).toBe(0);
  await page.evaluate(() => window.airconsole.triggerAdComplete());
  expect(await gain()).toBeGreaterThan(0);
});

test('AC: screen boots to the lobby, profile-named phones join, a race runs', async ({ page }) => {
  await openAcDisplay(page);

  // The join ticket carries no QR, no URL line and no scan hint in AC —
  // players pair through the platform's own UI.
  await expect(page.locator('#qr')).toBeHidden();
  await expect(page.locator('#joinurl')).toBeHidden();
  await expect(page.locator('#tagline')).toBeHidden();

  // There is no welcome board in AC, so the lobby is where the legal footer
  // lives — and the credits are an attribution CONDITION of what the game
  // ships, not a nicety, so an unreachable licenses page is a violation. It
  // opens AWAY: navigating this iframe would drop the SDK session.
  const legal = page.locator('#lobby .lobby__foot a[href="licenses.html"]');
  await expect(legal).toBeVisible();
  await expect(legal).toHaveAttribute('target', '_blank');

  // …and no perf HUD: AC is the one surface strangers play, so the frame-cost
  // readout that every dev surface wants pinned to the corner would be a bug
  // they cannot dismiss. ("P" still toggles it on for the simulator.)
  expect(await page.evaluate(() => window.__perf.visible)).toBe(false);

  const ana = await joinAcController(page, 101, 'Ana');   // first in → host
  const ben = await joinAcController(page, 102, 'Ben');
  await expect(page.locator('#players')).toContainText('Ana');
  await expect(page.locator('#players')).toContainText('Ben');
  // The phones joined under their AC profile names with no name screen.
  await expect(ana.locator('#me-name')).toHaveText('Ana');
  await expect(ben.locator('#me-name')).toHaveText('Ben');
  await expect(ana.locator('#lobby-close')).toBeHidden();
  expect(await ana.evaluate(() => {
    let left = false;
    history.back = () => { left = true; };
    document.getElementById('lobby-close').click();
    return left;
  })).toBe(false);

  // Ready → start → countdown → racing, the same flow the relay suite drives
  // (startRace knows the host bar is a stepper: Select race → Start race).
  await startRace(ana, [ben]);
  // Those taps never moved focus into the phone's frame: on a real AC phone
  // focus there freezes the device_motion relay for the session
  // (controller-airconsole.js), so a tapped button must not take it.
  expect(await ana.evaluate(() => document.activeElement === document.body)).toBe(true);
  await page.waitForSelector(visible('#race'));
  await ana.waitForSelector(visible('#game'));
  await ben.waitForSelector(visible('#game'));
  await waitForRacing(page);

  // TILT arrives over the SDK's device_motion relay — no AC embedder
  // delegates motion sensors to the game iframe, so DeviceOrientation never
  // fires there and the relay is the only source. The phone must still be in
  // tilt after the late feed above. Then a 30° right roll — gamma = ROLL_LOCK,
  // full lock — as the relay sends it, in orientation angles; a few samples,
  // because the steer low-pass converges per sample.
  expect(await ana.evaluate(() => !!window.__tiltWrittenOff)).toBe(false);
  expect(await ana.evaluate(() => window.__tilt.mode)).toBe('tilt');
  await ana.evaluate(() => {
    for (let i = 0; i < 8; i++) window.airconsole.triggerDeviceMotion(0, 30);
  });
  expect(await ana.evaluate(() => window.__tilt.state.steer)).toBeGreaterThan(0.9);
  await ana.evaluate(() => {
    for (let i = 0; i < 8; i++) window.airconsole.triggerDeviceMotion(0, 0);
  });

  // Platform pause freezes the race through the same walk the pause button
  // drives (overlay up everywhere) and silences the TV without flipping its
  // mute switch. An ad break holds the same way, and when the two overlap
  // the race resumes only once both have let go.
  const silent = () => page.evaluate(() => [window.__audio._silent, window.__audio.muted]);
  await page.evaluate(() => window.airconsole.triggerPause());
  await page.waitForSelector(visible('#pause-overlay'));
  await ana.waitForSelector(visible('#pause-overlay'));
  expect(await silent()).toEqual([true, false]);
  await page.evaluate(() => window.airconsole.triggerAdShow());
  await page.evaluate(() => window.airconsole.triggerResume());
  await page.evaluate(() => window.airconsole.onMessage(102, { type: window.MSG.RESUME_GAME }));
  expect(await page.evaluate(() => window.__session().paused)).toBe(true);
  await expect(page.locator('#pause-overlay')).toBeVisible();
  expect(await silent()).toEqual([true, false]);
  await page.evaluate(() => window.airconsole.triggerAdComplete());
  await page.waitForSelector('#pause-overlay.hidden', { state: 'attached' });
  expect(await silent()).toEqual([false, false]);

  // A pause a player took before the ad is still theirs to release.
  await ben.click('#pause-btn');
  await page.waitForSelector(visible('#pause-overlay'));
  await expect(ben.locator('#pause-leave')).toBeHidden();
  await expect(ben.locator('#pause-newgame')).toBeHidden();
  await expect(page.locator('#pause-newgame')).toBeHidden();
  await expect(ana.locator('#pause-newgame')).toBeVisible();
  await page.evaluate(() => {
    window.airconsole.onMessage(102, { type: window.MSG.RETURN_TO_LOBBY });
    document.getElementById('pause-newgame').click();
  });
  await page.evaluate(() => {
    window.airconsole.triggerAdShow();
    window.airconsole.triggerAdComplete();
  });
  expect(await page.evaluate(() => window.__session().paused)).toBe(true);
  await ben.click('#pause-continue');
  await expect(page.locator('#pause-overlay')).toBeHidden();

  // A live AC profile rename lands on the display roster (the launcher-rename
  // path, driven from onDeviceProfileChange).
  await ben.evaluate(() => window.airconsole.triggerProfileChange('Benji'));
  await expect(page.locator('#players')).toContainText('Benji');

  // The host can change after the cup confirmation has opened.
  await ana.click('#pause-btn');
  await ana.click('#pause-newgame');
  await expect(ana.locator('#leavecup-confirm')).toBeVisible();
  await page.evaluate(() => window.airconsole.triggerPremium(102));
  await expect(ana.locator('#leavecup-confirm')).toBeHidden();
  await ben.click('#pause-newgame');
  await ben.click('#leavecup-confirm');
  await expect(page.locator('#lobby')).toBeVisible();
});

test('AC: the first two cups are free and the rest open while a Hero is in the session', async ({ page }) => {
  await openAcDisplay(page);
  const ana = await joinAcController(page, 11, 'Ana', { relay: false });
  await page.waitForFunction(() => window.__net.cupId === 'beach');
  await ana.click('#ready-btn');                       // "Select race": the race page
  const tile = (name) => ana.locator('.mode-opt', { hasText: name });
  await expect(tile('Snow Cup')).not.toContainText('Hero');
  for (const name of ['Backyard Cup', 'Canyon Cup', 'Playroom Cup', 'World Tour']) await expect(tile(name)).toContainText('Hero');
  // The web's launch promise is not AirConsole's.
  await expect(ana.locator('.lobby-launch')).toBeHidden();

  // A paid tile offers Hero (AirConsole's own sheet) and picks nothing, and the
  // display refuses a paid pick sent anyway.
  await tile('Backyard Cup').click();
  expect(await ana.evaluate(() => window.__acPremiumAsked)).toBe(1);
  await page.evaluate(() => {
    window.airconsole.onMessage(11, { type: window.MSG.SELECT_MODE, mode: 'cup', cupId: 'canyon' });
    window.airconsole.onMessage(11, { type: window.MSG.SELECT_MODE, mode: 'tour' });
  });
  expect(await page.evaluate(() => [window.__net.mode, window.__net.cupId])).toEqual(['cup', 'beach']);
  await tile('World Tour').click();
  expect(await ana.evaluate(() => window.__acPremiumAsked)).toBe(2);
  await tile('Snow Cup').click();
  await page.waitForFunction(() => window.__net.cupId === 'snow');

  // Ana subscribes: the paid cups open on the spot, the Playroom back to its stars.
  await page.evaluate(() => window.airconsole.triggerPremium(11));
  await expect(tile('Backyard Cup')).not.toContainText('Hero');
  await expect(tile('Playroom Cup')).not.toContainText('Hero');
  await tile('Backyard Cup').click();
  await page.waitForFunction(() => window.__net.cupId === 'backyard');
  await expect(tile('World Tour')).not.toContainText('Hero');
  await tile('World Tour').click();
  await page.waitForFunction(() => window.__net.mode === 'tour');
});

test('AC: when the last Hero leaves, a paid pick falls back to an open cup', async ({ page }) => {
  await openAcDisplay(page);
  const ana = await joinAcController(page, 11, 'Ana', { relay: false });
  const ben = await joinAcController(page, 12, 'Ben', { relay: false });
  // Ben is a Hero, which also makes him AirConsole's master and so the host.
  await page.evaluate(() => window.airconsole.triggerPremium(12));
  await ben.click('#ready-btn');
  await ben.locator('.mode-opt', { hasText: 'Backyard Cup' }).click();
  await page.waitForFunction(() => window.__net.cupId === 'backyard');

  await ben.evaluate(() => window.airconsole.triggerDisconnect());
  // Ana is host now, and the cup she inherited is paid again: her phone picks
  // the first open cup instead, and the TV shelf says what Backyard needs.
  await page.waitForFunction(() => window.__net.cupId === 'beach');
  await expect(page.locator('.cup-shelf__row', { hasText: 'Backyard' })).toContainText('Hero');
  expect(await ana.evaluate(() => window.__net.peerIndex)).toBe(11);
});

test('AC: a hold blocks starts and preserves an Endless Run intermission until release', async ({ page }) => {
  await page.addInitScript(() => { window.__intermissionMs = 2000; });
  await openAcDisplay(page);
  const ana = await joinAcController(page, 11, 'Ana', { relay: false });
  await page.waitForFunction(() => window.__net.cupId === 'beach');
  await page.evaluate(() => {
    window.airconsole.triggerPause();
    window.airconsole.onMessage(11, { type: window.MSG.START_GAME });
  });
  expect(await page.evaluate(() => window.__net.roomState)).toBe('lobby');
  await page.evaluate(() => window.airconsole.triggerResume());
  await ana.click('#ready-btn');
  await ana.locator('.mode-opt', { hasText: 'Endless Run' }).click();
  await page.waitForFunction(() => window.__net.mode === 'random' && window.__net.randomRaces === 0);
  await startRace(ana, []);
  await waitForRacing(page);
  await finishHumans(page);
  await inResults(page);
  expect(await page.evaluate(() => window.airconsole._ads)).toBe(1);
  await expect(page.locator('#results-newgame')).toBeHidden();
  await page.evaluate(() => {
    window.airconsole.triggerAdShow();
    window.airconsole.onMessage(11, { type: window.MSG.SERIES_NEXT });
  });
  // Outlast the original deadline, then let the remaining time elapse.
  await page.waitForTimeout(2300);
  expect(await page.evaluate(() => window.__net.roomState)).toBe('results');
  await page.evaluate(() => window.airconsole.triggerAdComplete());
  await waitForRacing(page);
  expect(await page.evaluate(() => window.__series().raceIndex)).toBe(1);
});

const beachStars = (page) =>
  page.locator('.cup-shelf__row', { hasText: 'Beach' }).locator('.starrow');

test('AC: controllers pool their best cup results and each receives the new record', async ({ page }) => {
  await page.addInitScript(() => {
    window.__intermissionMs = 60000;
    window.__AC_PERSISTENT = {
      uid_11: { tinytrack_progress: '{"v":1,"cups":{"beach":{"best":4},"snow":{"best":1}}}' },
      uid_19: { tinytrack_progress: '{"v":1,"cups":{"beach":{"best":3},"snow":{"best":6},"backyard":{"best":5}}}' },
      uid_35: { tinytrack_progress: 'broken' },
    };
  });
  await openAcDisplay(page);
  await expect(beachStars(page)).toHaveAttribute('aria-label', '0 of 3 stars');
  const ana = await joinAcController(page, 11, 'Ana', { relay: false });
  await expect(beachStars(page)).toHaveAttribute('aria-label', '1 of 3 stars');
  const ben = await joinAcController(page, 19, 'Ben', { relay: false });
  await expect(beachStars(page)).toHaveAttribute('aria-label', '2 of 3 stars');
  await expect(page.locator('.cup-shelf__label')).toHaveText('Cups ★ 6/15');
  const cal = await joinAcController(page, 35, 'Cal', { relay: false });
  await cal.evaluate(() => window.airconsole.triggerDisconnect());
  await cal.close();
  await expect(page.locator('#players')).not.toContainText('Cal');
  expect(await page.evaluate(() => window.airconsole._requests.flat())).toEqual(['uid_11', 'uid_19', 'uid_35']);

  await startRace(ana, [ben]);
  for (let race = 1; race <= 4; race++) {
    await waitForRacing(page);
    await finishHumans(page);
    await inResults(page);
    expect(await page.evaluate(() => window.airconsole._ads)).toBe(race);
    await expect(ben.locator('#leavecup-btn')).toBeHidden();
    await expect(ben.locator('#newgame-btn')).toBeHidden();
    if (race < 4) await ana.click('#newgame-btn');
  }
  const saved = await page.evaluate(() => window.airconsole._persistentData);
  await expect(ana.locator('#results')).toBeVisible();
  await expect(ana.locator('#close-btn')).toBeHidden();
  const best = { v: 1, cups: { beach: { best: 1 }, snow: { best: 1 }, backyard: { best: 5 } } };
  expect(JSON.parse(saved.uid_11.tinytrack_progress)).toEqual(best);
  expect(JSON.parse(saved.uid_19.tinytrack_progress)).toEqual(best);
  expect(saved.uid_35.tinytrack_progress).toBe('broken');
  expect(saved.uid_0).toBeUndefined();
  await ana.click('#newgame-btn');
  await expect(beachStars(page)).toHaveAttribute('aria-label', '3 of 3 stars');
});

test('AC: the screen never reports its own link down — there is no relay to echo its heartbeat', async ({ page }) => {
  // The display's self-heartbeat waits LIVENESS.HEARTBEAT_DEAD_MS for the
  // relay to echo its slot-0 frame, then raises "Reconnecting…" and pauses the
  // race behind it. On AC there is no relay: the screen adapter closes that
  // loop in the page. Every other spec here moves on before the deadline, which
  // is how the overlay shipped stuck on a real screen.
  const { LIVENESS } = await import('../../public/shared/protocol.js');
  await openAcDisplay(page);
  await page.waitForTimeout(LIVENESS.HEARTBEAT_DEAD_MS + 3000);
  await expect(page.locator('#link-overlay')).toBeHidden();
});

test('AC: a first-time couch starts on a fresh record', async ({ page }) => {
  await page.addInitScript(() => {
    window.__AC_PERSISTENT = {
      uid_0: { tinytrack_progress: '{"v":1,"cups":{"beach":{"best":1}}}' }
    };
  });
  await openAcDisplay(page);
  await joinAcController(page, 31, 'Ana', { relay: false });
  await expect(beachStars(page)).toHaveAttribute('aria-label', '0 of 3 stars');
});

test('AC: a pending controller read cannot lose a cup banked in the meantime', async ({ page }) => {
  await page.addInitScript(() => {
    window.__AC_HOLD_PREFS = true;
    window.__AC_PERSISTENT = {
      uid_31: { tinytrack_progress: '{"v":1,"cups":{"snow":{"best":1},"beach":{"best":6}}}' }
    };
  });
  await openAcDisplay(page);
  await joinAcController(page, 31, 'Ana', { relay: false });
  const saved = await page.evaluate(() => {
    const ac = window.airconsole;
    localStorage.setItem('tinytrack_progress', '{"v":1,"cups":{"beach":{"best":2}}}');
    const before = ac._persistentData.uid_31.tinytrack_progress;
    ac.releasePrefs();
    return [JSON.parse(before), JSON.parse(ac._persistentData.uid_31.tinytrack_progress)];
  });
  expect(saved[0].cups.beach.best).toBe(6);
  expect(saved[1]).toEqual({ v: 1, cups: { snow: { best: 1 }, beach: { best: 2 } } });
  await expect(beachStars(page)).toHaveAttribute('aria-label', '2 of 3 stars');
});

test('AC: late preferences restore the car, cup and open Settings without first-run help', async ({ page }) => {
  await openAcDisplay(page);
  const ana = await loadAcController(page, 11, 'Ana', { relay: false, heldPrefs: {
    tinytrack_input: 'buttons', tinytrack_car: '2', tinytrack_seen_help: '1',
    tinytrack_mode: JSON.stringify({ mode: 'cup', cupId: 'snow' })
  } });
  await page.waitForFunction(() => window.__net.cupId === 'beach');
  await ana.click('#settings-btn');
  await expect(ana.locator('#input-tilt')).toHaveAttribute('aria-checked', 'true');
  await ana.evaluate(() => window.airconsole.releasePrefs());
  await expect(ana.locator('#input-buttons')).toHaveAttribute('aria-checked', 'true');
  await expect(ana.locator('#settings-card')).not.toHaveClass(/is-intro/);
  await ana.click('#settings-done');
  await expect(ana.locator('#carpick button').nth(2)).toHaveAttribute('aria-current', 'true');
  await page.waitForFunction(() => window.__net.cupId === 'snow' && window.__net.flow.list()[0].carIndex === 2);
  expect(await ana.evaluate(() => window.airconsole._requests)).toEqual([['uid_11']]);
});

test('AC: help has a deadline and a late seen flag dismisses only the intro', async ({ page }) => {
  await openAcDisplay(page);
  const ana = await loadAcController(page, 11, 'Ana', {
    relay: false, heldPrefs: { tinytrack_seen_help: '1', tinytrack_car: '1' }
  });
  await ana.locator('#carpick button').last().click();
  await expect(ana.locator('#settings-card.is-intro')).toBeVisible();
  await ana.evaluate(() => window.airconsole.releasePrefs());
  await expect(ana.locator('#settings-overlay')).toBeHidden();
  await expect(ana.locator('#carpick button').last()).toHaveAttribute('aria-current', 'true');
});

test('AC: steering keeps 40 ms and other messages take its slots, inside 25 a second', async ({ page }) => {
  const phone = await loadAcController(page, 11, 'Ana', { relay: false });
  await phone.waitForFunction(() => window.__net?.peerIndex === 11);
  const sent = await phone.evaluate(() => {
    const messages = [];
    window.airconsole.message = (_, data) => messages.push(data.type);
    // One virtual second of a phone swinging lock to lock on every
    // millisecond, with a pause and a resume pressed in the middle.
    const realNow = Date.now, base = realNow();
    try {
      for (let ms = 0; ms < 1000; ms++) {
        Date.now = () => base + ms;
        if (ms === 300) window.__net.send(window.MSG.PAUSE_GAME);
        if (ms === 600) window.__net.send(window.MSG.RESUME_GAME);
        window.__net.sendControl({ s: ms % 2 ? 1 : -1 }, base + ms);
      }
    } finally { Date.now = realNow; }
    return messages;
  });
  expect(sent).toContain('pause_game');
  expect(sent).toContain('resume_game');
  // Steering runs at the web's 40 ms floor, less the slots the two presses took.
  expect(sent.filter(type => type === 'control').length).toBeGreaterThanOrEqual(23);
  // A press goes at once, so it can land inside one floor of the CONTROL before
  // it: at most one message over 25 per press, which AirConsole queues briefly.
  expect(sent.length).toBeLessThanOrEqual(27);
});

test('AC: a phone whose screen never answers says so, instead of showing nothing', async ({ page }) => {
  // The retained snapshot is the FIRST thing that puts a phone on a screen, so
  // everything before it arrives is a wait — seconds while a display boots its
  // wasm, forever if no display is there at all. This page has no name form to
  // fall back on (AC owns identity), and the #conn overlay that reports a bad
  // link only shows once IN a room, so the state had no surface of its own: the
  // phone rendered a blank page whose only mark was the latency chip. Found on
  // a real device, where "blank screen, no signal" is all there was to go on.
  await page.addInitScript(() => {
    window.__AC_DEVICE_ID = 131; window.__AC_NICKNAME = 'Ana';
    // Read the form as the first paint will show it: once the parser has
    // inserted it and the render-blocking controller.css has loaded (no paint
    // happens before both). Only that CSS hides the form; no script does, so a
    // module that loads after first paint cannot be what passes this.
    new MutationObserver((_, obs) => {
      const form = document.getElementById('name-form');
      if (!form) return;
      obs.disconnect();
      const read = () => { window.__nameFormSeenAtLoad = getComputedStyle(form).display !== 'none'; };
      const css = [...document.querySelectorAll('link[rel="stylesheet"]')].find((l) => l.href.includes('controller.css'));
      if (css.sheet) read(); else css.addEventListener('load', read);
    }).observe(document, { childList: true, subtree: true });
  });
  await page.addInitScript({ path: MOCK_PATH });
  await blockSdk(page);
  await page.setViewportSize({ width: 844, height: 390 });
  await page.goto('/controller.html');   // no display page in this context — nothing to answer

  await expect(page.locator('#name')).toBeVisible();
  await expect(page.locator('#name-status')).toHaveText(/Waiting for the screen/, { timeout: 10000 });
  // Never shown at all, not just hidden once main.js runs: the module loads
  // after first paint, which is how the input flashed on a real phone.
  expect(await page.evaluate(() => window.__nameFormSeenAtLoad)).toBe(false);
  // The name FORM stays gone either way — AC owns identity, there is nothing to type.
  await expect(page.locator('#name-form')).toBeHidden();
});

for (const reason of ['disconnect', 'premium upgrade']) {
  test(`AC: ${reason} promotes a ready player with an unlocked car picker`, async ({ page }) => {
    await openAcDisplay(page);
    const ana = await joinAcController(page, 11, 'Ana', { relay: false });
    const ben = await joinAcController(page, 27, 'Ben', { relay: false });
    await ben.click('#ready-btn');
    await page.waitForFunction(() => window.__net.flow.list().some(p => p.peerIndex === 27 && p.ready));
    await expect(ben.locator('#carpick button').first()).toBeDisabled();
    if (reason === 'disconnect') {
      await ana.evaluate(() => window.airconsole.triggerDisconnect());
      await ana.close();
      await expect(page.locator('#players')).not.toContainText('Ana');
    } else {
      await page.evaluate(() => window.airconsole.triggerPremium(27));
      await expect(ana.locator('#ready-btn')).toHaveText('I’m ready');
    }
    await expect(ben.locator('#ready-btn')).toHaveText('Select race');
    await expect(ben.locator('#carpick button:disabled')).toHaveCount(0);
    await ben.locator('#carpick button').last().click();
    await page.waitForFunction(() => window.__net.flow.list().some(p => p.peerIndex === 27 && p.carIndex === 3));
  });
}

test('AC: a fifth phone sees a full room and joins when a seat opens', async ({ page }) => {
  await openAcDisplay(page);
  const phones = [];
  for (const id of [11, 19, 25, 51]) {
    phones.push(await joinAcController(page, id, 'Racer ' + id, { relay: false }));
  }
  const eve = await loadAcController(page, 71, 'Eve', { relay: false });
  await expect(eve.locator('#name-status')).toBeVisible();
  await expect(eve.locator('#name-status')).toHaveText(/race is full/);
  await expect(eve.locator('#lobby')).toBeHidden();
  await phones[1].evaluate(() => window.airconsole.triggerDisconnect());
  await phones[1].close();
  await expect(eve.locator('#lobby')).toBeVisible();
  await expect(page.locator('#players')).toContainText('Eve');
  expect(await page.evaluate(() => window.__net.flow.size)).toBe(4);
});

test('AC: a dropped controller frees its lobby seat', async ({ page }) => {
  await openAcDisplay(page);
  const _ana = await joinAcController(page, 111, 'Ana'); // keeps a seat, so the roster change below is a REMOVAL
  const ben = await joinAcController(page, 112, 'Ben');
  await expect(page.locator('#players')).toContainText('Ben');

  // AC's onDisconnect is the liveness authority in this mode (our own expiry
  // is disabled) — the synthesized peer_left must free the seat in the lobby.
  await ben.evaluate(() => window.airconsole.triggerDisconnect());
  await ben.close();
  await expect(page.locator('#players')).not.toContainText('Ben');
  await expect(page.locator('#players')).toContainText('Ana');
});

test('AC: a racer who drops mid-race gets a Disconnected card, no rejoin QR', async ({ page }) => {
  // The platform reconnects the device itself, and the seat's QR would point at
  // a relay room that does not exist on AirConsole.
  await openAcDisplay(page);
  const ana = await joinAcController(page, 121, 'Ana');
  const ben = await joinAcController(page, 122, 'Ben');
  await startRace(ana, [ben]);
  await waitForRacing(page);

  await ben.evaluate(() => window.airconsole.triggerDisconnect());
  await ben.close();
  const card = page.locator('.cell-reconnect');
  // The HUD places the card on its slow poll, which a loaded machine stretches.
  await expect(card).toBeVisible({ timeout: 15000 });
  await expect(card).toContainText('Disconnected');
  await expect(card.locator('canvas')).toHaveCount(0);
});

test('AC: a phone the relay sends no tilt is offered buttons, not a permission it cannot use', async ({ page }) => {
  // On AirConsole the frame never asks for the sensor, so the motion popup's
  // "Allow motion" and "Reload" would loop the player through nothing. The chip
  // goes straight to the one fix the page owns.
  await openAcDisplay(page);
  const ana = await joinAcController(page, 131, 'Ana', { relay: false });
  const ben = await joinAcController(page, 132, 'Ben');
  await startRace(ana, [ben]);
  await ana.waitForSelector(visible('#game'));

  const tip = ana.locator('#motion-tip');
  await expect(tip).toHaveText('AirConsole sends no tilt. Tap for buttons.');
  await tip.click();
  await expect(ana.locator('#motion-overlay')).toBeHidden();
  expect(await ana.evaluate(() => window.__tilt.mode)).toBe('buttons');
});

// ---------------------------------------------------------------------------
// LIVE mode — the REAL AirConsole SDK, no mock. Opt-in (AC_LIVE=1, never CI):
// it drives AirConsole's HTTP simulator against this suite's own localhost
// server, which is why the AC entries' non-prod CSP admits
// http.airconsole.com as a frame ancestor. Ported from HexStacker's live
// mode: headed Firefox, the pairing code scraped off the simulator's screen
// frame, the controller joining via ?role=controller#!code=, and our frames
// found by body.airconsole — the simulator hosts the game iframe at
// about:blank (it injects the HTML), so URLs identify nothing.
// ---------------------------------------------------------------------------
const USE_LIVE = process.env.AC_LIVE === '1' && !process.env.CI;

// The simulator prompts for a Game ID via a native dialog before routing the
// session; answer it on every page so it can't sit open and re-fire. The game
// is not registered yet, so any well-formed id routes the dev session.
const AC_GAME_ID = 'games.paperballoon.tinytrack';
function autoAnswerAcGameId(page) {
  page.on('dialog', (dialog) => {
    if (dialog.type() === 'prompt') dialog.accept(AC_GAME_ID).catch(() => {});
    else dialog.accept().catch(() => {});
  });
}

async function waitForFrame(page, urlSubstring, timeout) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const frame = page.frames().find((f) => f.url().includes(urlSubstring));
    if (frame) return frame;
    await page.waitForTimeout(500);
  }
  throw new Error(`Frame "${urlSubstring}" not found within ${timeout}ms`);
}

async function waitForAppFrame(page, timeout) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    for (const f of page.frames()) {
      try {
        const isOurs = await f.evaluate(() =>
          document.body && document.body.classList && document.body.classList.contains('airconsole'));
        if (isOurs) return f;
      } catch (_) { /* cross-origin or detached frame */ }
    }
    await page.waitForTimeout(500);
  }
  throw new Error(`App frame (body.airconsole) not found within ${timeout}ms`);
}

// The pairing code, scraped from the simulator's own frame. Its grouping is
// unstable across simulator versions ("1393", "132 084", "131 32"), so accept
// any whitespace pattern and guard on the post-strip length.
async function getPairingCode(screenPage) {
  const acFrame = await waitForFrame(screenPage, 'frontend', 15000);
  const CODE_RE = /\b\d[\d\s]{2,18}\d\b/;
  await acFrame.waitForFunction((reSrc) => {
    const m = document.body.innerText.match(new RegExp(reSrc));
    if (!m) return false;
    const code = m[0].replace(/\s/g, '');
    return code.length >= 4 && code.length <= 10;
  }, CODE_RE.source, { timeout: 30000 });
  return acFrame.evaluate((reSrc) => {
    const m = document.body.innerText.match(new RegExp(reSrc));
    return m ? m[0].replace(/\s/g, '') : null;
  }, CODE_RE.source);
}

test.describe('AC live (real SDK over the HTTP simulator)', () => {
  test.skip(!USE_LIVE, 'opt-in: AC_LIVE=1 npx playwright test tests/e2e/airconsole.spec.js');
  test.setTimeout(300000);

  test('LIVE: screen boots to the lobby, a controller joins, a race starts', async ({ baseURL }) => {
    const browser = await firefox.launch({ headless: false });
    try {
      const screenCtx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
      const screenPage = await screenCtx.newPage();
      autoAnswerAcGameId(screenPage);
      await screenPage.goto(`http://http.airconsole.com/?http=1&#${baseURL}/`, { waitUntil: 'domcontentloaded' });
      const code = await getPairingCode(screenPage);
      expect(code).toBeTruthy();

      // Landscape controller viewport — ours is landscape-only, and the CSS
      // rotate overlay keys on the orientation media query.
      const ctrlCtx = await browser.newContext({ viewport: { width: 844, height: 390 } });
      const ctrlPage = await ctrlCtx.newPage();
      autoAnswerAcGameId(ctrlPage);
      await ctrlPage.goto(`http://http.airconsole.com/?http=1&role=controller#!code=${code}`);
      await ctrlPage.waitForTimeout(5000);
      const acCtrl = await waitForFrame(ctrlPage, 'airconsole-controller', 15000);
      await acCtrl.locator('button', { hasText: /ja|yes/i }).first().click({ timeout: 15000 });

      const screenFrame = await waitForAppFrame(screenPage, 60000);
      const ctrlFrame = await waitForAppFrame(ctrlPage, 60000);

      // The REAL SDK drove the adapter to a ready room: the C++ machine over
      // the AC transport, no welcome board, the lobby up.
      await screenFrame.waitForFunction(() => {
        const n = window.__net;
        return !!(n && n.party && n.roomCode);
      }, null, { timeout: 60000 });
      expect(await screenFrame.evaluate(() => window.__net.party.constructor.name)).toBe('TTPAirConsoleAdapter');
      expect(await screenFrame.evaluate(() =>
        getComputedStyle(document.getElementById('welcome')).display)).toBe('none');
      expect(await screenFrame.evaluate(() =>
        getComputedStyle(document.getElementById('lobby')).display)).not.toBe('none');

      // The controller reached the lobby under its AC identity (no name form);
      // first-run auto-shows Settings — dismiss it like a player would.
      await ctrlFrame.waitForFunction(() =>
        document.getElementById('lobby') && !document.getElementById('lobby').classList.contains('hidden'),
        null, { timeout: 60000 });
      const done = ctrlFrame.locator('#settings-done');
      if (await done.isVisible().catch(() => false)) await done.click();

      // The seat landed on the big screen (whatever the sim named the device).
      await screenFrame.waitForFunction(() =>
        window.__net.flow.size >= 1, null, { timeout: 30000 });

      // Host starts the race; the display flips to the race and reaches racing.
      // The host bar is a stepper (Select race → Start race), same as helpers'
      // startRace, which can't be used here — these are frame locators.
      const hostBtn = ctrlFrame.locator('#ready-btn');
      if ((await hostBtn.textContent()) === 'Select race') await hostBtn.click();
      await hostBtn.click();
      await screenFrame.waitForFunction(() =>
        !document.getElementById('race').classList.contains('hidden'), null, { timeout: 30000 });
      await screenFrame.waitForFunction(() =>
        window.__session() && window.__session().racing, null, { timeout: 60000 });
    } finally {
      await browser.close();
    }
  });
});
