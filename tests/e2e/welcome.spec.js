// @ts-check
// Welcome board + back-stack navigation. Boot lands on the title board while
// the room warms invisibly behind it (net.start() runs at boot); NEW GAME
// reveals the lobby (and carries the fullscreen/audio unlock gesture). The
// browser back button walks the SCREEN_ORDER stack, except where the model says
// it does not navigate at all: a LIVE race freezes behind the pause overlay
// (and thaws on the next press) rather than being thrown away by one gesture,
// a FINISHED one retreats to the lobby, and lobby → welcome is endParty (every
// phone bails terminally, the display self-heals into a FRESH room with a CLEAN
// roster for the next party).
const { test, expect, openDisplay, joinController, startRace, waitForRacing, visible } = require('./helpers');

test('welcome prepares the track and grid; NEW GAME starts the attract race', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => window.__sceneReady);
  await page.evaluate(() => window.__sceneReady);
  const sceneState = () => page.evaluate(() => ({
    built: window.__scene.sceneBuilt(),
    running: window.__scene.isRunning(),
    racing: window.__lobbyDemo.engine?.racing,
  }));
  const prepared = { built: true, running: false, racing: false };
  expect(await sceneState()).toEqual(prepared);

  // A resize normally requests a repaint, even when the frame loop is idle.
  await page.evaluate(() => {
    const d = window.__scene.display;
    const frame = d.frame.bind(d);
    window.__drawn = 0;
    d.frame = (dt) => { window.__drawn++; return frame(dt); };
  });
  await page.setViewportSize({ width: 1200, height: 700 });
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  expect(await sceneState()).toEqual(prepared);
  expect(await page.evaluate(() => window.__drawn)).toBe(0);

  await page.click('#newgame-btn');
  await page.waitForSelector(visible('#lobby'));
  await expect.poll(sceneState, { timeout: 20000 }).toEqual({ built: true, running: true, racing: true });
  await expect(page.locator('#cover')).toBeHidden();
  await page.waitForFunction(() => window.__drawn > 1, null, { timeout: 20000 });

  await page.goBack();
  await expect(page.locator('#welcome')).toBeVisible();
  await expect.poll(sceneState, { timeout: 20000 }).toEqual(prepared);
  await page.click('#newgame-btn');
  await expect.poll(sceneState, { timeout: 20000 }).toEqual({ built: true, running: true, racing: true });
  await expect(page.locator('#cover')).toBeHidden();
});

test('the store badges stay clear of the title board buttons', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => document.fonts.ready);
  for (const [width, height] of [[1280, 720], [720, 520], [844, 390], [480, 270], [1100, 1000], [768, 1024], [320, 568]]) {
    await page.setViewportSize({ width, height });
    const actions = await page.locator('.welcome-actions').boundingBox();
    const bottom = await page.locator('.welcome__bottom').boundingBox();
    expect(bottom.y, `${width} × ${height}`).toBeGreaterThan(actions.y + actions.height);
    // Too short a window has no room for them.
    await expect(page.locator('.welcome__stores')).toBeVisible({ visible: height > 400 });
    const title = await page.locator('.welcome__wordmark').boundingBox();
    expect(title.y, `Title at ${width} × ${height}`).toBeGreaterThanOrEqual(0);
  }
});

test('the prepared grid follows track picks during the first build', async ({ page }) => {
  const models = Promise.withResolvers();
  await page.route('**/*.glb', async (route) => {
    await models.promise;
    await route.continue();
  });

  try {
    await page.goto('/?track=tidepool');
    await page.waitForFunction(() => window.__lobbyDemo?.active);
    await page.evaluate(() => {
      const net = window.__net;
      net.onTrackChange('driftwood');
      net.onRosterChange(net.flow.size, net.flow.host);
      net.onTrackChange('tidepool');
    });
  } finally {
    models.resolve();
  }

  await page.evaluate(() => window.__sceneReady);
  expect(await page.evaluate(() => window.__lobbyDemo.track.id)).toBe('tidepool');
});

test('boot shows the welcome board with the room pre-warmed; NEW GAME reveals the lobby', async ({ page }) => {
  await page.goto('/');

  await page.waitForSelector(visible('#welcome'));
  await expect(page.locator('#lobby')).toBeHidden();

  // The room is created eagerly BEHIND the welcome board (HexStacker pattern):
  // by the time NEW GAME is pressed the lobby's QR is already live.
  await page.waitForFunction(() => window.__net && window.__net.roomCode, null, { timeout: 20000 });
  const roomCode = await page.evaluate(() => window.__net.roomCode);

  await page.click('#newgame-btn');
  await page.waitForSelector(visible('#lobby'));
  await expect(page.locator('#welcome')).toBeHidden();
  // Same room — the click revealed the pre-warmed lobby, it didn't create anything.
  expect(await page.evaluate(() => window.__net.roomCode)).toBe(roomCode);
  await expect(page.locator('#joinurl')).toContainText(roomCode);

  // The lobby attracts from its first frame: the 3D preview (the remembered
  // last pick, or the first track on a fresh display) reveals BEFORE any phone
  // joins. No pick exists yet — it's a preview, and Start stays gated.
  expect(await page.evaluate(() => window.__net.mode)).toBe(null);
  await page.waitForFunction(
    () => !document.getElementById('scene').classList.contains('is-dim'),
    null, { timeout: 20000 }
  );
});

// The relay with some of its answers replaced: `answer(type)` gives an error to
// send back, '' to stay silent, or null to let the frame through.
function interceptRelay(page, answer) {
  return page.routeWebSocket(/./, (ws) => {
    const relay = ws.connectToServer();
    ws.onMessage((frame) => {
      const message = answer(JSON.parse(String(frame)).type);
      if (message == null) relay.send(frame);
      else if (message) ws.send(JSON.stringify({ type: 'error', message }));
    });
  });
}

test('a relay that refuses rooms stays off the welcome board; NEW GAME waits on Loading', async ({ page }) => {
  let draining = true;
  await interceptRelay(page, type => (draining && type === 'create' ? 'Server draining' : null));
  const overlay = page.locator('#link-overlay');
  const linkState = (state) => page.waitForFunction(
    s => window.__linkStates?.at(-1) === s, state, { timeout: 20000 });

  await page.goto('/');
  await page.waitForFunction(() => window.__net?.party);
  await page.evaluate(() => {
    const net = window.__net, draw = net.onLinkChange;
    window.__linkStates = [];
    net.onLinkChange = (view) => { draw(view); window.__linkStates.push(view.state); };
    net.party.maxReconnectAttempts = 1;   // spend the budget quickly
  });
  await linkState('disconnected');
  await expect(page.locator('#welcome')).toBeVisible();
  await expect(overlay).toBeHidden();

  // NEW GAME dials again by itself, and the ticket carries the wait.
  await page.click('#newgame-btn');
  await linkState('reconnecting');
  await expect(page.locator('#lobby')).toBeVisible();
  await expect(overlay).toBeHidden();
  await expect(page.locator('.ticket__wait')).toBeVisible();

  // Still refused once the budget is spent: the lobby must offer a way out.
  await linkState('disconnected');
  await expect(page.locator('#link-heading')).toHaveText('Disconnected');
  draining = false;
  await page.click('#link-reconnect');
  await expect(overlay).toBeHidden();
  await page.waitForFunction(() => window.__net.roomCode);
  await expect(page.locator('#joinurl')).toContainText(await page.evaluate(() => window.__net.roomCode));
  await expect(page.locator('.ticket__wait')).toBeHidden();

  // An empty lobby whose link drops goes back to Loading, never to a dead QR.
  await page.evaluate(() => { window.__net.party.maxReconnectAttempts = 5; window.__net.party.failAttempt(); });
  await expect(page.locator('.ticket__wait')).toBeVisible();
  await expect(overlay).toBeHidden();
  expect(await page.evaluate(() => {
    const qr = document.getElementById('qr');
    return qr.getContext('2d').getImageData(0, 0, qr.width, qr.height).data.some(Boolean);
  })).toBe(false);
  await expect(page.locator('#joinurl')).toHaveClass(/is-in/, { timeout: 15000 });
});

test('the overlay leaves with the last seat when the room is gone on return', async ({ page, browser }) => {
  let gone = false;
  await interceptRelay(page, type => (!gone ? null
    : type === 'join' ? 'Room not found' : type === 'create' ? '' : null));
  await joinController(browser, await openDisplay(page), 'Alice');
  await expect(page.locator('#players')).toContainText('Alice');
  gone = true;
  await page.evaluate(() => window.__net.party.failAttempt());
  await expect(page.locator('#link-overlay')).toBeVisible();
  // Nothing answers the fresh create, so only the emptied roster can lift it.
  await expect(page.locator('#players')).not.toContainText('Alice');
  await expect(page.locator('#link-overlay')).toBeHidden({ timeout: 1500 });
  await expect(page.locator('.ticket__wait')).toBeVisible();
});

test('TRAILER plays over the title board; back, the close button, Esc and the glass each close it, and the stack is intact', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector(visible('#welcome'));

  // Served by this server as video, ranged so the player can seek. (Playwright's
  // Chromium has no H.264 decoder, so playback itself is not asserted here.)
  const src = await page.locator('#trailer-video').getAttribute('src');
  const res = await page.request.get(src, { headers: { Range: 'bytes=0-1023' } });
  expect(res.status()).toBe(206);
  expect(res.headers()['content-type']).toBe('video/mp4');

  // Each way out lands back on the title board.
  for (const close of [
    () => page.goBack(),
    () => page.click('#trailer-close'),
    () => page.keyboard.press('Escape'),
    () => page.locator('#trailer').click({ position: { x: 4, y: 4 } }),   // the glass beside the film
  ]) {
    await page.click('#trailer-btn');
    await page.waitForSelector(visible('#trailer'));
    await close();
    await expect(page.locator('#trailer')).toBeHidden();
    await expect(page.locator('#welcome')).toBeVisible();
    expect(await page.evaluate(() => document.getElementById('trailer-video').paused)).toBe(true);
  }

  // The trailer's history entries are all gone: NEW GAME steps forward one
  // level, and one back returns to the title board rather than past it.
  await page.click('#newgame-btn');
  await page.waitForSelector(visible('#lobby'));
  await page.goBack();
  await page.waitForSelector(visible('#welcome'));
});

test('back from the lobby ends the party: phones bail, a fresh room with a clean roster warms', async ({ page, browser }) => {
  const roomCode = await openDisplay(page);
  const alice = await joinController(browser, roomCode, 'Alice');
  await expect(page.locator('#players')).toContainText('Alice');

  await page.goBack();

  await page.waitForSelector(visible('#welcome'));
  await expect(page.locator('#lobby')).toBeHidden();
  // The phone got the terminal room-closed overlay (no retry — the room is gone).
  await alice.waitForSelector(visible('#conn'), { timeout: 15000 });
  await expect(alice.locator('#conn-title')).toHaveText('Race over');
  // A fresh room self-heals behind the welcome board, with Alice's seat cleared.
  await page.waitForFunction(
    (old) => window.__net.roomCode && window.__net.roomCode !== old,
    roomCode, { timeout: 15000 }
  );
  expect(await page.evaluate(() => window.__net.flow.list().length)).toBe(0);

  // NEW GAME again: the next party is one click away and joinable.
  await page.click('#newgame-btn');
  await page.waitForSelector(visible('#lobby'));
  await expect(page.locator('#players')).not.toContainText('Alice');
  const newCode = await page.evaluate(() => window.__net.roomCode);
  const bob = await joinController(browser, newCode, 'Bob');
  await expect(page.locator('#players')).toContainText('Bob');
  await bob.waitForSelector(visible('#lobby'));
});

test('back from a live race FREEZES it; the overlay is the only way out, and the stack survives', async ({ page, browser }) => {
  const roomCode = await openDisplay(page);
  const alice = await joinController(browser, roomCode, 'Alice');
  await startRace(alice, []);
  await waitForRacing(page);

  // BACK DOES NOT NAVIGATE HERE. A race is minutes of play and back is one
  // press: it raises the pause overlay (on the phones too — the same freeze any
  // pause takes) and the race is still there behind it.
  await page.goBack();

  await page.waitForSelector(visible('#pause-overlay'));
  await alice.waitForSelector(visible('#pause-overlay'));
  await expect(page.locator('#race')).toBeVisible();
  await expect(page.locator('#lobby')).toBeHidden();

  // And back again thaws it, so no press on this board is a dead one.
  await page.goBack();
  await expect(page.locator('#pause-overlay')).toBeHidden();
  await expect(alice.locator('#pause-overlay')).toBeHidden();
  await expect(page.locator('#race')).toBeVisible();

  // THE ENTRY IS PUT BACK BOTH TIMES. Freezing is not navigating, so the stack
  // has to still sit at the race level — if it did not, this next back would
  // leave the party from a running race instead of pausing it again.
  await page.goBack();
  await page.waitForSelector(visible('#pause-overlay'));

  // Cancel, Escape and browser back all preserve the paused cup. Browser
  // back must also preserve the race history entry while closing the dialog.
  const exit = page.locator('#pause-newgame');
  await expect(exit).toHaveText('End cup');
  await expect(exit).toHaveClass(/btn--danger/);
  for (const cancel of [
    () => page.click('#leavecup-cancel'),
    () => page.keyboard.press('Escape'),
    () => page.goBack()
  ]) {
    await exit.click();
    await expect(page.locator('#leavecup-cancel')).toHaveText('Cancel');
    await expect(page.locator('#leavecup-cancel')).toBeFocused();
    await cancel();
    await expect(page.locator('#leavecup-overlay')).toBeHidden();
    await expect(exit).toBeVisible();
    expect(await page.evaluate(() => window.__series().raceIndex)).toBe(0);
  }

  // Resuming on a phone must also dismiss any outstanding TV confirmation.
  await exit.click();
  await alice.click('#pause-continue');
  await expect(page.locator('#pause-overlay')).toBeHidden();
  await expect(page.locator('#leavecup-overlay')).toBeHidden();
  await page.goBack();
  await expect(exit).toBeVisible();

  // Only confirming returns everyone to the lobby, seats intact.
  await page.click('#pause-newgame');
  await page.click('#leavecup-confirm');
  await page.waitForSelector(visible('#lobby'));
  await expect(page.locator('#welcome')).toBeHidden();
  await alice.waitForSelector(visible('#lobby'));
  await expect(page.locator('#players')).toContainText('Alice');

  // One more back now leaves the party from the lobby level.
  await page.goBack();
  await page.waitForSelector(visible('#welcome'));
  await alice.waitForSelector(visible('#conn'), { timeout: 15000 });

  // Ending the party also resets the PICK (mode/track null again): the title
  // board sits on the 2D diorama. The 3D preview itself deliberately survives
  // for the next lobby's attract race — only the welcome screen dims it.
  expect(await page.evaluate(() => ({
    mode: window.__net.mode, track: window.__net.trackId,
    dioramaShowing: document.getElementById('scene').classList.contains('is-dim')
  }))).toEqual({ mode: null, track: null, dioramaShowing: true });
});
