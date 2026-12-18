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
const { test, expect, startRace, waitForRacing, visible } = require('./helpers');
const { firefox } = require('@playwright/test');
const path = require('path');

const MOCK_PATH = path.join(__dirname, 'airconsole-mock.js');

const blockSdk = (page) => page.route('**/airconsole-*.js', (route) =>
  route.fulfill({ status: 200, contentType: 'text/javascript', body: '// blocked: airconsole-mock.js is the SDK' }));

async function openAcDisplay(page) {
  await page.addInitScript(() => { window.__countdownSeconds = 1; });
  await page.addInitScript({ path: MOCK_PATH });
  await blockSdk(page);
  await page.goto('/screen.html');
  // No welcome board in AC — the LOBBY is the boot screen. Asserted HERE,
  // before the engine-boot waits below, so this pins the boot window itself:
  // the welcome is CSS-dead from first paint (display.css) and the bootstrap
  // reveals the lobby's static markup at DOMContentLoaded.
  await expect(page.locator('#welcome')).toBeHidden();
  await expect(page.locator('#lobby')).toBeVisible();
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
async function joinAcController(displayPage, deviceId, nickname, { relay = true } = {}) {
  const context = displayPage.context();
  const page = await context.newPage();
  await page.addInitScript(({ deviceId, nickname }) => {
    window.__AC_DEVICE_ID = deviceId;
    window.__AC_NICKNAME = nickname;
  }, { deviceId, nickname });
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
    // The Settings card's "Tilt: Not available" IS motionState 'unsupported',
    // and it holds from the settle until the relay's first sample — so watch
    // for it rather than for the input mode, which the pref shim's late
    // hydration can put back to tilt by accident, as it does in this spec.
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
  // No name form in AC — the profile nickname joins by itself once the mock
  // fires onReady (+250 ms). First lobby entry auto-shows the Settings popup:
  // the AC pref shim starts empty (a real AC device hydrates seen-help from
  // the platform's persistent data; the mock's is always fresh), so dismiss it
  // the way a first-run player would.
  await page.waitForSelector(visible('#lobby'), { timeout: 15000 });
  // Until the relay's first sample the phone's tilt is unsorted, and the intro
  // waits for it (modals.js onEnterLobby), so it opens only after that sample.
  const done = page.locator('#settings-done');
  if (relay) {
    await page.waitForFunction(() => window.__tilt && window.__tilt.haveTilt, null, { timeout: 15000 });
    await done.waitFor({ state: 'visible', timeout: 5000 });
  }
  if (await done.isVisible()) await done.click();
  return page;
}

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
  await expect(page.locator('#pause-overlay')).toBeVisible();
  expect(await silent()).toEqual([true, false]);
  await page.evaluate(() => window.airconsole.triggerAdComplete());
  await page.waitForSelector('#pause-overlay.hidden', { state: 'attached' });
  expect(await silent()).toEqual([false, false]);

  // A live AC profile rename lands on the display roster (the launcher-rename
  // path, driven from onDeviceProfileChange).
  await ben.evaluate(() => window.airconsole.triggerProfileChange('Benji'));
  await expect(page.locator('#players')).toContainText('Benji');
});

// The couch's star record is the one durable thing the display owns, and in AC
// it cannot ride the iframe's localStorage — that is shimmed onto AirConsole
// persistent data, which hydrates AFTER main.js's synchronous boot read has
// already loaded a fresh couch. So the re-apply on storage.onLoad is the whole
// mechanism, and without it AC players would silently never keep a cup: no
// stars, and the Playroom locked forever.
//
// Read off the TV's own Cups shelf, which the re-apply rebuilds: its star row
// carries the count in an aria-label, so the assertion is rendered state and
// not an internal.
const beachStars = (page) =>
  page.locator('.cup-shelf__row', { hasText: 'Beach' }).locator('.starrow');

test('AC: a played-before couch keeps its cups (progression hydrates from the platform)', async ({ page }) => {
  await page.addInitScript(() => {
    window.__AC_PERSISTENT = { tinytrack_progress: '{"v":1,"cups":{"beach":{"best":1}}}' };
  });
  await openAcDisplay(page);
  // Hydration lands after boot, so this is a wait, not a read: the shelf shows
  // the fresh couch first and is rebuilt when the platform's record arrives.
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
  // The other half of the pair: with no platform record the boot load stands,
  // so the test above is proving hydration and not "beach always has stars".
  await openAcDisplay(page);
  await expect(beachStars(page)).toHaveAttribute('aria-label', '0 of 3 stars');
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
const AC_GAME_ID = 'games.couchpad.tinytrack';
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
