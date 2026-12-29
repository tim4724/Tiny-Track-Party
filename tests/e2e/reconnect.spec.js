// @ts-check
// Reconnect flows: a reloaded phone reclaims its seat mid-race (same clientId
// → same relay slot → WELCOME with inRace), and a CRASHED display rejoins its
// OWN room (sessionStorage) and regathers the party instead of orphaning it.
// (A clean display reload/exit tears the party down instead — pagehide sends
// close_room; see close-room.spec.js.)
const { test, expect, openDisplay, joinController, startRace, waitForRacing, visible, inResults, finishHumans } = require('./helpers');

// A new context gives a replacement phone a different relay ID. A phone
// already waiting for the next race can also follow the same claim link.
async function replacePhone(page, browser, slot, name, { storedCar = null, waiting } = {}) {
  await page.waitForFunction(id => window.__net._reconnectSeats.has(id), slot);
  const link = new URL(await page.evaluate(id => window.__net._reconnectSeats.get(id).url, slot));
  expect(link.searchParams.get('claim')).toBe(String(slot));
  const phone = waiting || await (await browser.newContext({ viewport: { width: 844, height: 390 } })).newPage();
  await phone.addInitScript(car => {
    if (location.protocol !== 'http:') return;
    localStorage.setItem('tinytrack_input', 'buttons');
    localStorage.setItem('tinytrack_seen_help', '1');
    if (car != null) localStorage.setItem('tinytrack_car', String(car));
  }, storedCar);
  await phone.goto(link.pathname + link.search + link.hash);
  await phone.fill('#name-input', name);
  await phone.click('#join-btn');
  await page.waitForFunction(id => !window.__net.flow.has(id), slot);
  await phone.locator('#name').waitFor({ state: 'hidden' });
  return phone;
}

for (const count of [1, 2]) {
  const who = count === 1 ? 'the only racer' : 'both racers';
  test(`a fresh phone resumes the same cup after losing ${who}`, async ({ page, browser }) => {
    const room = await openDisplay(page);
    const host = await joinController(browser, room, 'Alice');
    const guests = count === 2 ? [await joinController(browser, room, 'Bob')] : [];
    await startRace(host, guests);
    await waitForRacing(page);
    const handle = await page.evaluate(() => window.__session().h);
    for (const guest of guests) await guest.context().close();
    await host.context().close();
    await page.waitForFunction(() => window.__session()?.paused);
    const fresh = await replacePhone(page, browser, 1, 'Alice');
    const id = await fresh.evaluate(() => window.__net.peerIndex);
    await expect(fresh.locator('#game')).toBeVisible();
    await expect(page.locator('.cell-reconnect')).toHaveCount(count - 1);
    expect(await page.evaluate(() => ({
      race: window.__session()?.h, host: window.__net.flow.host, paused: window.__session()?.paused,
      cup: window.__series()?.raceIndex
    }))).toEqual({ race: handle, host: id, paused: false, cup: 0 });
    const distance = () => page.evaluate(slot =>
      window.__session().getSnapshot().cars.find(c => c.id === slot).totalS, id);
    await expect.poll(distance).toBeGreaterThan(await distance());
  });
}

test('a full grid transfers the chosen car and points to a new phone without lifting manual pause',
  async ({ page, browser }) => {
    await page.addInitScript(() => { window.__intermissionMs = 90000; });
    const room = await openDisplay(page);
    const host = await joinController(browser, room, 'Alice');
    const bob = await joinController(browser, room, 'Bob');
    const carol = await joinController(browser, room, 'Carol');
    const dan = await joinController(browser, room, 'Dan');
    await startRace(host, [bob, carol, dan]);
    await waitForRacing(page);
    await host.click('#pause-btn');
    await expect(bob.locator('#pause-overlay')).toBeVisible();
    const model = await page.evaluate(() => window.__scene.cars.get(1).carIndex);
    await host.context().close();
    const alex = await replacePhone(page, browser, 1, 'Alex', { storedCar: (model + 1) % 4 });
    await expect(alex.locator('#pause-overlay')).toBeVisible();
    const expected = await alex.evaluate(m => window.CAR_MODELS[m], model);
    await expect(alex.locator('#paused-car .car-model')).toHaveAttribute('data-car', expected);
    await alex.click('#pause-continue');
    await expect(page.locator('#pause-overlay')).toBeHidden();
    await finishHumans(page);
    await inResults(page);
    await expect(alex.locator('.result-driver')).toHaveText('Alex');
    await expect(alex.locator('#result-me .car-model')).toHaveAttribute('data-car', expected);
    const place = await bob.locator('#result-place').innerText();
    await bob.context().close();
    await expect(page.locator('#results-title')).toHaveText('Standings', { timeout: 15000 });
    const fresh = await replacePhone(page, browser, 2, 'Ben');
    await expect(fresh.locator('#result-me')).toBeVisible();
    await expect(fresh.locator('#result-place')).toHaveText(place);
    await expect(fresh.locator('.result-driver')).toHaveText('Ben');
    await expect(page.locator('#results-list .res-name', { hasText: 'Ben' })).toHaveCount(1);
    await expect(page.locator('#results-title')).toHaveText('Standings');
    const id = await fresh.evaluate(() => window.__net.peerIndex);
    const points = await page.evaluate(slot =>
      window.__series().standings.find(row => row.playerId === slot).points, id);
    expect(points).toBeGreaterThan(0);
    await alex.click('#newgame-btn');
    await waitForRacing(page);
    expect(await page.evaluate(slot => window.__session().hasCar(slot), id)).toBe(true);
    expect(await page.evaluate(slot =>
      window.__series().standings.find(row => row.playerId === slot).points, id)).toBe(points);
  });

test('a waiting phone claiming a result drops its Next race placeholder', async ({ page, browser }) => {
  await page.addInitScript(() => { window.__intermissionMs = 60000; });
  const room = await openDisplay(page);
  const host = await joinController(browser, room, 'Alice');
  const bob = await joinController(browser, room, 'Bob');
  await startRace(host, [bob]);
  await waitForRacing(page);
  const waiting = await joinController(browser, room, 'Carol');
  await finishHumans(page);
  await inResults(page);
  await expect(page.locator('#results-list .is-joining')).toContainText('Carol');
  await bob.context().close();
  const fresh = await replacePhone(page, browser, 2, 'Ben', { waiting });
  await expect(fresh.locator('#result-me')).toBeVisible();
  await expect(page.locator('#results-list li')).toHaveCount(8);
  await expect(page.locator('#results-list .is-joining')).toHaveCount(0);
  await expect(page.locator('#results-title')).toHaveText('Standings', { timeout: 15000 });
  await expect(page.locator('#results-list .res-name', { hasText: 'Ben' })).toHaveCount(1);
});

test('a reloaded phone rejoins straight into its still-running race', async ({ page, browser }) => {
  const roomCode = await openDisplay(page);

  const alice = await joinController(browser, roomCode, 'Alice'); // host
  const bob = await joinController(browser, roomCode, 'Bob');
  await startRace(alice, [bob]);
  await waitForRacing(page);

  // Bob's phone dies mid-corner. His car keeps running on the display.
  await bob.reload();
  await bob.fill('#name-input', 'Bob');
  await bob.click('#join-btn');
  // Stored clientId reclaims the same seat; WELCOME(inRace) drops him straight
  // back onto the drive screen — not the lobby, not a dead wheel.
  await bob.waitForSelector(visible('#game'), { timeout: 15000 });
});

test('a mid-race drop holds the seat, the car and its cell — the lobby return frees it',
  async ({ page, browser }) => {
    // The spec below covers SILENCE, which drops nobody. This is the MID-GAME arm
    // of session.cc's presence_action fork on a real socket close, and no other
    // spec drives it: the seat and the still-racing car must survive the drop, so
    // the camera stays on the cell and its reconnect QR.
    //
    // There is no give-up timer: a manual pause, a locked phone or a tab switch
    // must never cost the slot. Which makes the RELEASE half a rule of its own —
    // the reservation ends at the lobby, where the join QR covers coming back —
    // and it is asserted here rather than in its own full-race spec.
    const roomCode = await openDisplay(page);
    const alice = await joinController(browser, roomCode, 'Alice'); // host, peerIndex 1
    const bob = await joinController(browser, roomCode, 'Bob');     // peerIndex 2
    await bob.locator('#carpick .car-opt').nth(6).click();
    const preview = () => page.evaluate(() => {
      const car = window.__scene.cars.get('demo-1');
      return car && { carIndex: car.carIndex, player: car.player };
    });
    await expect.poll(preview).toEqual({ carIndex: 6, player: true });
    await startRace(alice, [bob]);
    await waitForRacing(page);

    // Bob's phone goes away for real: context close → socket close → peer_left.
    await bob.context().close();
    await page.waitForFunction(() => window.__net.flow.isDisconnected(2), null, { timeout: 10000 });

    const after = await page.evaluate(() => ({
      has: window.__net.flow.has(2),
      cars: window.__session().carIds(),
    }));
    expect(after.has).toBe(true);        // seat kept for the whole race
    expect(after.cars).toContain(2);     // car still racing — the split cell stays
    await expect(page.locator('.cell-reconnect')).toBeVisible();
    await expect(page.locator('.cell-reconnect')).toHaveText('Scan to rejoin');
    const qr = await page.locator('.rc-card__qr').boundingBox();
    const title = await page.locator('.rc-card__title').boundingBox();
    expect(title.y).toBeGreaterThan(qr.y + qr.height);
    expect(title.x + title.width / 2).toBeCloseTo(qr.x + qr.width / 2, 0);

    // Quit to the lobby from a controller (robust vs the display's auto-hiding
    // race chrome): the reserved seat is reclaimed there, its card gone with it.
    await alice.evaluate(() => window.__net.send(window.MSG.RETURN_TO_LOBBY));
    await page.waitForFunction(() => window.__net.roomState === 'lobby', null, { timeout: 15000 });
    expect(await page.evaluate(() => window.__net.flow.has(2))).toBe(false);
    await expect(page.locator('.cell-reconnect')).toHaveCount(0);
    await expect.poll(preview).toEqual({ carIndex: 6, player: false });
  });

test('a dropped racer keeps the car and the cell through the flag to the results board',
  async ({ page, browser }) => {
    // The finish used to FORFEIT every dropped racer once the connected ones were
    // home: the car left the race, so a two-way split collapsed to one full
    // screen at the flag. The reservation ends at the lobby, not the finish line.
    const roomCode = await openDisplay(page);
    const alice = await joinController(browser, roomCode, 'Alice'); // peerIndex 1
    const bob = await joinController(browser, roomCode, 'Bob');     // peerIndex 2
    await startRace(alice, [bob]);
    await waitForRacing(page);

    await bob.context().close();
    await page.waitForFunction(() => window.__net.flow.isDisconnected(2), null, { timeout: 10000 });

    // Only the connected racer crosses the line; Bob's car never can.
    await page.evaluate(() => window.__session().forceFinish(1, 42.5));
    await inResults(page);

    expect(await page.evaluate(() => window.__session().carIds())).toContain(2);
    await expect(page.locator('.cell-reconnect')).toHaveCount(1);
    expect(await page.evaluate(() => window.__net.flow.has(2))).toBe(true);
  });

test('a finished racer who drops gets the rejoin QR in place of the FINISHED card',
  async ({ page, browser }) => {
    const roomCode = await openDisplay(page);
    const alice = await joinController(browser, roomCode, 'Alice'); // peerIndex 1
    const bob = await joinController(browser, roomCode, 'Bob');     // still racing throughout
    await startRace(alice, [bob]);
    await waitForRacing(page);
    const finish = page.locator('.cell-finish:not(.cell-reconnect):visible');

    await page.evaluate(() => window.__session().forceFinish(1, 42.5));
    await expect(finish).toHaveCount(1);
    await alice.context().close();
    await expect(page.locator('.cell-reconnect')).toBeVisible();
    await expect(finish).toHaveCount(0);

    await replacePhone(page, browser, 1, 'Alice');
    await expect(page.locator('.cell-reconnect')).toHaveCount(0);
    await expect(finish).toHaveCount(1);
  });

test('a lobby peer_left frees the seat outright', async ({ page, browser }) => {
  const roomCode = await openDisplay(page);
  await joinController(browser, roomCode, 'Alice'); // host, peerIndex 1
  const bob = await joinController(browser, roomCode, 'Bob'); // peerIndex 2
  await expect(page.locator('#players')).toContainText('Bob');

  await bob.context().close();
  // A drop would KEEP the seat (flow.has stays true), so this wait is the fork.
  await page.waitForFunction(() => !window.__net.flow.has(2), null, { timeout: 10000 });
  await expect(page.locator('#players')).not.toContainText('Bob');
});

test('a silent phone keeps its seat: only the socket closing drops one', async ({ page, browser }) => {
  // THE RULE, end to end: presence is the relay's answer, from peer_joined to
  // peer_left. A player who simply stops steering — parked on the grid, phone
  // face-down on the sofa, hands off the wheel — sends nothing at all, and the
  // big screen must not read that as leaving. This spec asserted the OPPOSITE
  // while the display ran a silence window of its own; native/libttp-party's
  // CLAUDE.md carries why that was given up.
  const roomCode = await openDisplay(page);
  const alice = await joinController(browser, roomCode, 'Alice'); // host, peerIndex 1
  await startRace(alice, []);
  await waitForRacing(page);

  // Lock-screen simulation: every outbound path goes quiet — pings, the CONTROL
  // stream (which falls back to the relay without a fastlane), RTC signalling —
  // but the relay socket stays OPEN, so peer_left never fires.
  await alice.evaluate(() => {
    const net = window.__net;
    net._stopPing();
    if (net.fastlane) { net.fastlane.closeAll(); net.fastlane = null; }
    net.party._send = () => {}; // shadow the prototype method; deleted on "wake"
  });

  // Well past the window that used to drop it, and past three of the display's
  // own ticks. Nothing happens: seat connected, car racing, no QR card.
  await page.waitForTimeout(5000);
  expect(await page.evaluate(() => ({
    disc: window.__net.flow.isDisconnected(1),
    cars: window.__session().carIds(),
  }))).toEqual({ disc: false, cars: expect.arrayContaining([1]) });
  await expect(page.locator('.cell-reconnect')).toHaveCount(0);

  // Traffic resuming on the SAME socket is a non-event too — nothing to restore.
  await alice.evaluate(() => {
    delete window.__net.party._send; // un-shadow → prototype send works again
    window.__net._startPing();
  });
  await expect(page.locator('.cell-reconnect')).toHaveCount(0);

  // Its socket closing IS the event, and mid-race that is the soft drop: seat
  // and car kept, reconnect QR up.
  await alice.context().close();
  await page.waitForFunction(() => window.__net.flow.isDisconnected(1), null, { timeout: 10000 });
  await expect(page.locator('.cell-reconnect')).toBeVisible();
});

test('a phone whose link gave up redials the moment the network comes back', async ({ page, browser }) => {
  // Once the reconnect budget is spent nothing redials on its own: the phone sits
  // on "Connection lost" until a tap. The browser's `online` event is the one
  // signal that the network is worth trying again, so it must take the seat back.
  const roomCode = await openDisplay(page);
  const alice = await joinController(browser, roomCode, 'Alice');
  await alice.waitForSelector(visible('#lobby'));
  const seat = await alice.evaluate(() => window.__net.peerIndex);

  // The relay goes unreachable from this phone: every new dial is refused.
  let relayUp = false;
  await alice.routeWebSocket(() => true, (ws) => {
    if (relayUp) ws.connectToServer(); else ws.close();
  });
  // A one-dial budget reaches the give-up in a second instead of the full ladder.
  await alice.evaluate(() => {
    window.__net.party.maxReconnectAttempts = 1;
    window.__net.party.ws.close();
  });
  await expect(alice.locator('#conn-title')).toHaveText('Connection lost');

  relayUp = true;
  await alice.context().setOffline(true);
  await alice.context().setOffline(false);   // the browser fires `online`
  await expect(alice.locator('#conn')).toBeHidden();
  expect(await alice.evaluate(() => window.__net.peerIndex)).toBe(seat);
  await expect(page.locator('#players')).toContainText('Alice');
});

// Check the car on the display. The phone's local steering bar still
// moves when every outgoing packet is lost.
const waitForSteer = (page, id, value) => page.waitForFunction(([id, value]) =>
  window.__session().getSnapshot().cars.find(c => c.id === id)?.steerInput === value, [id, value]);

// Refuse this phone's redials until the test brings the relay back. The
// original WebSocket is real, so closing it sends peer_left to the display.
async function breakRelay(page, phone, id) {
  await phone.waitForFunction(() => window.__net._rtcGrace && window.__net.fastlane?.isOpen(0));
  await phone.keyboard.down('ArrowLeft');
  await waitForSteer(page, id, -1);
  await phone.waitForFunction(() => window.__net.gate._acked?.s === -1);
  let up = false;
  await phone.routeWebSocket(() => true, ws => { if (up) ws.connectToServer(); else ws.close(); });
  await phone.evaluate(() => {
    window.__oldChannel = window.__net.fastlane.peers.get(0).channel;
    window.__net.party.ws.close();
  });
  await page.waitForFunction(() => window.__net._directTimer != null, null, { timeout: 8000 });
  await phone.waitForFunction(() => !!window.__net._grace, null, { timeout: 8000 });
  return async () => {
    up = true;
    await phone.evaluate(() => window.dispatchEvent(new Event('online')));
  };
}

test('a solo driver keeps steering on the same channel while the relay reconnects', async ({ page, browser }) => {
  const room = await openDisplay(page);
  const phone = await joinController(browser, room, 'Ada');
  await startRace(phone, []);
  await waitForRacing(page);
  const restore = await breakRelay(page, phone, 1);
  await phone.keyboard.up('ArrowLeft');
  await waitForSteer(page, 1, 0);
  await phone.keyboard.down('ArrowRight');
  await waitForSteer(page, 1, 1);
  // Past the short silence deadline. A held turn keeps arriving at idle rate.
  await page.waitForTimeout(1800);
  expect(await page.evaluate(() => window.__session().paused || window.__net.flow.isDisconnected(1))).toBe(false);
  await expect(page.locator('.cell-reconnect')).toHaveCount(0);
  await expect(phone.locator('#conn')).toBeHidden();
  await restore();
  await phone.waitForFunction(() => window.__net._joined && !window.__net._grace);
  await phone.keyboard.up('ArrowRight');
  await waitForSteer(page, 1, 0);
  expect(await phone.evaluate(() => window.__net.fastlane.peers.get(0).channel === window.__oldChannel)).toBe(true);
});

test('a silent relay is repaired in the background while direct steering works', async ({ page, browser }) => {
  const room = await openDisplay(page);
  const phone = await joinController(browser, room, 'Ada');
  await startRace(phone, []);
  await waitForRacing(page);
  await phone.waitForFunction(() => window.__net.fastlane?.isOpen(0));
  await phone.keyboard.down('ArrowLeft');
  await waitForSteer(page, 1, -1);
  await phone.waitForFunction(() => window.__net.gate._acked?.s === -1);
  await phone.evaluate(() => {
    const n = window.__net;
    window.__oldChannel = n.fastlane.peers.get(0).channel;
    window.__silentSocket = n.party.ws;
    window.__silentSocket.send = () => {};
  });
  await phone.keyboard.up('ArrowLeft');
  await waitForSteer(page, 1, 0);
  await phone.waitForFunction(() => window.__net.party.ws !== window.__silentSocket &&
    window.__net._joined, null, { timeout: 8000 });
  await phone.keyboard.down('ArrowRight');
  await waitForSteer(page, 1, 1);
  expect(await phone.evaluate(() => window.__net.fastlane.peers.get(0).channel === window.__oldChannel)).toBe(true);
  await expect(phone.locator('#conn')).toBeHidden();
  await expect(page.locator('.cell-reconnect')).toHaveCount(0);
});

test('a driver losing both paths gets the rejoin QR without waiting out the long grace', async ({ page, browser }) => {
  const room = await openDisplay(page);
  const host = await joinController(browser, room, 'Ada');
  const phone = await joinController(browser, room, 'Bo');
  await startRace(host, [phone]);
  await waitForRacing(page);
  const restore = await breakRelay(page, phone, 2);
  await phone.evaluate(() => { window.__oldChannel.send = () => {}; });
  await expect(page.locator('.cell-reconnect')).toHaveCount(1, { timeout: 5000 });
  await expect(phone.locator('#conn')).toBeVisible();
  expect(await page.evaluate(() => window.__session().paused)).toBe(false);
  await restore();
  await expect(phone.locator('#conn')).toBeHidden();
  await phone.keyboard.up('ArrowLeft');
  await waitForSteer(page, 2, 0);
  await expect(page.locator('.cell-reconnect')).toHaveCount(0);
});

test('a different page reclaiming the same seat retires the direct driver', async ({ page, browser }) => {
  const room = await openDisplay(page);
  const original = await joinController(browser, room, 'Ada');
  await startRace(original, []);
  await waitForRacing(page);
  const restore = await breakRelay(page, original, 1);
  const next = await original.context().newPage();
  await next.goto('/' + room);
  await next.fill('#name-input', 'Dana');
  await next.click('#join-btn');
  await expect(next.locator('#game')).toBeVisible();
  await original.waitForFunction(() => window.__oldChannel.readyState === 'closed');
  expect(await next.evaluate(() => window.__net.peerIndex)).toBe(1);
  await next.keyboard.down('ArrowRight');
  await waitForSteer(page, 1, 1);
  await restore();
  await expect(original.locator('#conn-title')).toHaveText('Opened on another tab');
  await page.waitForTimeout(1700); // the old direct check has fired by now
  await expect(next.locator('#conn')).toBeHidden();
  await next.keyboard.up('ArrowRight');
  await waitForSteer(page, 1, 0);
  await expect(page.locator('.cell-reconnect')).toHaveCount(0);
  expect(await page.evaluate(() => window.__session().paused)).toBe(false);
});

test('a full room still hands off a relay slot while the former driver has direct steering',
  async ({ page, browser }) => {
    const room = await openDisplay(page);
    const host = await joinController(browser, room, 'Ada');
    const guests = [];
    for (const name of ['Bo', 'Cora', 'Dan']) guests.push(await joinController(browser, room, name));
    await startRace(host, guests);
    await waitForRacing(page);
    const old = guests[0];
    await breakRelay(page, old, 2);
    const next = await joinController(browser, room, 'Eve');
    await expect(next.locator('#game')).toBeVisible();
    await old.waitForFunction(() => window.__oldChannel.readyState === 'closed');
    const seat = await next.evaluate(() => window.__net.peerIndex);
    expect(seat).not.toBe(2);
    await next.keyboard.down('ArrowRight');
    await waitForSteer(page, seat, 1);
    expect(await page.evaluate(() => window.__session().hasCar(2))).toBe(false);
    await expect(page.locator('.cell-reconnect')).toHaveCount(0);
  });

test('a changed room closes even a graced channel and requires fresh QR claims', async ({ page, browser }) => {
  const room = await openDisplay(page);
  const host = await joinController(browser, room, 'Ada');
  const phone = await joinController(browser, room, 'Bo');
  await startRace(host, [phone]);
  await waitForRacing(page);
  const race = await page.evaluate(() => window.__session().h);
  const restore = await breakRelay(page, phone, 2);
  // Simulate the relay sending a terminal 4001 while the display is still
  // racing. End party would first have taken the game back to the lobby.
  await page.evaluate(() => window.__net.party.closeRoom());
  await page.waitForFunction(old => window.__net.roomCode && window.__net.roomCode !== old, room);
  await expect(page.locator('.cell-reconnect')).toHaveCount(2);
  const moved = await page.evaluate(() => ({
    race: window.__session().h, paused: window.__session().paused,
    channels: window.__net.fastlane.peers.size, room: window.__net.roomCode,
    urls: [...window.__net._reconnectSeats.values()].map(s => s.url),
  }));
  expect(moved).toMatchObject({ race, paused: true, channels: 0 });
  for (const url of moved.urls) expect(new URL(url).pathname).toBe('/' + moved.room);
  await phone.waitForFunction(() => window.__oldChannel.readyState === 'closed');
  await restore();
  for (const p of [host, phone]) {
    await expect(p.locator('#conn-msg')).toHaveText('Scan your QR code on the big screen to rejoin.');
    await p.waitForFunction(() => window.__net.party === null && window.__net.fastlane === null);
  }
  const link = new URL(moved.urls[1]);
  const fresh = await joinController(browser, moved.room + link.search, 'New driver');
  await expect(fresh.locator('#game')).toBeVisible();
  await expect(page.locator('.cell-reconnect')).toHaveCount(1);
  await fresh.keyboard.down('ArrowRight');
  await waitForSteer(page, 1, 1);
  await phone.keyboard.up('ArrowLeft');
  expect(await page.evaluate(() => window.__session().h)).toBe(race);
});

test('one racer can keep steering through a silent WebRTC failure and back onto a fresh channel',
  async ({ page, browser }) => {
    const room = await openDisplay(page);
    const alice = await joinController(browser, room, 'Alice');
    const bob = await joinController(browser, room, 'Bob');
    await startRace(alice, [bob]);
    await waitForRacing(page);
    await bob.waitForFunction(() => window.__net.fastlane?.isOpen(0));
    await bob.keyboard.down('ArrowLeft');
    await waitForSteer(page, 2, -1);
    await bob.waitForFunction(() => window.__net.fastlane.isOpen(0) && window.__net.gate._acked?.s === -1);
    // Drop Bob's outgoing packets without giving the browser a close event.
    await bob.evaluate(() => {
      const net = window.__net;
      window.__socket = net.party.ws;
      window.__failedChannel = net.fastlane.peers.get(0).channel;
      window.__failedChannel.send = () => {};
      const send = net.party.sendTo.bind(net.party);
      net.party.sendTo = (to, msg) => {
        if (msg.type === window.MSG.CONTROL) window.__relaySteer = msg.s;
        send(to, msg);
      };
    });
    await bob.keyboard.up('ArrowLeft');
    await bob.keyboard.down('ArrowRight');
    await bob.waitForFunction(() => window.__relaySteer === 1, null, { timeout: 2000 });
    await waitForSteer(page, 2, 1);
    await alice.keyboard.down('ArrowLeft');
    await waitForSteer(page, 1, -1);
    await expect(page.locator('.cell-reconnect')).toHaveCount(0);
    await expect(bob.locator('#conn')).toBeHidden();
    await bob.waitForFunction(() => window.__net.fastlane?.isOpen(0) &&
      window.__net.fastlane.peers.get(0).channel !== window.__failedChannel);
    await bob.keyboard.up('ArrowRight');
    await waitForSteer(page, 2, 0);
    await bob.waitForFunction(() => window.__net.gate._acked?.s === 0);
    expect(await bob.evaluate(() => window.__socket === window.__net.party.ws && window.__relaySteer === 1)).toBe(true);
  });

test('a relay-only racer recovers a silent socket without a tap or a new car', async ({ page, browser }) => {
  const room = await openDisplay(page);
  const alice = await joinController(browser, room, 'Alice');
  // Withhold the WebRTC answer so Bob has to drive over the relay.
  await page.evaluate(() => { window.__net.fastlane.sendSignal = () => {}; });
  const bob = await joinController(browser, room, 'Bob');
  await startRace(alice, [bob]);
  await waitForRacing(page);
  const race = await page.evaluate(() => window.__session().h);
  await bob.keyboard.down('ArrowLeft');
  await waitForSteer(page, 2, -1);
  await bob.waitForFunction(() => window.__net.relayControls.ack > 0);
  await bob.evaluate(() => {
    window.__silentSocket = window.__net.party.ws;
    window.__silentSocket.send = () => {};
  });
  await bob.keyboard.up('ArrowLeft');
  await bob.keyboard.down('ArrowRight');
  await bob.waitForFunction(() => window.__net.party.ws !== window.__silentSocket, null, { timeout: 8000 });
  await waitForSteer(page, 2, 1);
  await bob.waitForFunction(() => window.__net.relayControls.ack > window.__net.relayControls.baseline);
  await expect(bob.locator('#conn')).toBeHidden();
  await expect(page.locator('.cell-reconnect')).toHaveCount(0);
  expect(await page.evaluate(() => window.__session().h)).toBe(race);
});

test('a replacement tab can steer immediately on the same live relay seat', async ({ page, browser }) => {
  const roomCode = await openDisplay(page);
  const first = await joinController(browser, roomCode, 'Alice');
  const fastlaneUp = () => window.__net.fastlane?.isOpen(0);
  await first.waitForFunction(fastlaneUp);
  // Observe only inputs applied by the display's native DataChannel receiver.
  await page.evaluate(() => {
    const lane = window.__net.fastlane;
    const apply = lane.onInput;
    lane.onInput = (id, ev) => { window.__lastSteer = ev.s; apply(id, ev); };
  });
  await first.evaluate(() => window.__net.sendControl({ s: 1 }));
  await page.waitForFunction(() => window.__lastSteer === 1);
  const next = await first.context().newPage();
  await next.goto('/' + roomCode);
  await next.fill('#name-input', 'Alice');
  await next.click('#join-btn');
  await next.waitForFunction(fastlaneUp);
  await expect(first.locator('#conn-title')).toHaveText('Opened on another tab');
  expect(await first.evaluate(() => window.__net.fastlane === null)).toBe(true);
  await next.evaluate(() => window.__net.sendControl({ s: -1 }));
  await page.waitForFunction(() => window.__lastSteer === -1, null, { timeout: 5000 });
});

test('a lost WebRTC answer keeps relay input live and a new offer restores direct input', async ({ page, browser }) => {
  const roomCode = await openDisplay(page);
  await page.evaluate(() => {
    const net = window.__net;
    const lane = net.fastlane;
    const signal = lane.sendSignal;
    window.__answers = 0;
    lane.sendSignal = (id, msg) => {
      if (msg.__rtc === 'answer' && ++window.__answers === 1) return;
      signal(id, msg);
    };
    const receive = net.party.onMessage;
    net.party.onMessage = (id, msg) => {
      if (msg?.type === window.MSG.CONTROL) window.__relaySteer = msg.s;
      receive(id, msg);
    };
  });
  const phone = await joinController(browser, roomCode, 'Alice');
  await page.waitForFunction(() => window.__answers === 1, null, { timeout: 15000 });
  await phone.evaluate(() => window.__net.sendControl({ s: 1 }));
  await page.waitForFunction(() => window.__relaySteer === 1, null, { timeout: 5000 });
  await phone.waitForFunction(() => window.__net.fastlane.isOpen(0), null, { timeout: 25000 });
  expect(await page.evaluate(() => window.__answers)).toBeGreaterThan(1);
  await phone.evaluate(() => window.__net.sendControl({ s: -1 }));
  await phone.waitForFunction(() => window.__net.gate._acked?.s === -1, null, { timeout: 5000 });
  expect(await page.evaluate(() => window.__relaySteer)).toBe(1);
});

test('a phone joining while the display is away negotiates when it returns', async ({ page, browser }) => {
  const roomCode = await openDisplay(page);
  const alice = await joinController(browser, roomCode, 'Alice');
  await page.evaluate(() => { window.__net.shutdown = () => {}; });
  await page.goto('about:blank');
  await expect(alice.locator('#conn-title')).toHaveText('Waiting for the big screen…');

  // Alice keeps the room alive. Bob missed peer_left(0) entirely.
  const bob = await browser.newPage({ viewport: { width: 844, height: 390 } });
  await bob.goto('/' + roomCode);
  await bob.fill('#name-input', 'Bob');
  await bob.click('#join-btn');
  await bob.waitForFunction(() => window.__net.peerIndex != null);
  expect(await bob.evaluate(() => window.__net.fastlane.peers.has(0))).toBe(false);
  await page.goto('/');
  await bob.waitForFunction(() => window.__net.fastlane.isOpen(0), null, { timeout: 20000 });
  await expect(page.locator('#players')).toContainText('Bob');
});

test('the fastlane reopens when a crashed display comes back', async ({ page, browser }) => {
  // The phone should retire the peer and stop offering while the display
  // is away, then make a fresh offer when it comes back.
  const roomCode = await openDisplay(page);
  const alice = await joinController(browser, roomCode, 'Alice');
  const fastlaneUp = () => window.__net.fastlane && window.__net.fastlane.isOpen(0);
  await alice.waitForFunction(fastlaneUp, null, { timeout: 15000 });

  await page.evaluate(() => { window.__net.shutdown = () => {}; });   // crash, as below
  await page.goto('about:blank');
  await expect(alice.locator('#conn-title')).toHaveText('Waiting for the big screen…');
  expect(await alice.evaluate(() => ({
    peer: window.__net.fastlane.peers.has(0),
    retry: window.__net._fastlaneRetryTimer,
  }))).toEqual({ peer: false, retry: null });
  await page.goto('/');   // same tab: sessionStorage rejoins the room
  await page.waitForFunction(() => window.__net && window.__net.roomCode, null, { timeout: 20000 });
  await expect(page.locator('#players')).toContainText('Alice', { timeout: 15000 });
  await alice.waitForFunction(fastlaneUp, null, { timeout: 15000 });
});

test('a crashed display rejoins its own room and regathers the party', async ({ page, browser }) => {
  const roomCode = await openDisplay(page);

  const alice = await joinController(browser, roomCode, 'Alice');
  await expect(page.locator('#players')).toContainText('Alice');

  // Crash simulation: a killed tab / bfcache freeze never runs the pagehide
  // teardown, so the room outlives the page and sessionStorage rejoins it.
  await page.evaluate(() => { window.__net.shutdown = () => {}; });
  await page.reload();
  await page.waitForFunction(() => window.__net && window.__net.roomCode, null, { timeout: 20000 });

  // Same room — the QR/link everyone scanned stays valid.
  expect(await page.evaluate(() => window.__net.roomCode)).toBe(roomCode);
  // The phone re-introduces itself (re-HELLO on peer_joined 0), restoring its
  // name on the display's fresh roster, and lands back in the lobby.
  await expect(page.locator('#players')).toContainText('Alice', { timeout: 15000 });
  await alice.waitForSelector(visible('#lobby'));
});

test('a Ready and a car pick the relay was too busy to pass on are asked again', async ({ page, browser }) => {
  const room = await openDisplay(page);
  await joinController(browser, room, 'Ada');
  const phone = await joinController(browser, room, 'Bo');
  // Lose what is sent, and say so as the relay does.
  await phone.evaluate(() => {
    const { party } = window.__net, sendTo = party.sendTo.bind(party);
    const lost = [window.MSG.SET_CAR, window.MSG.SET_READY];
    party.sendTo = (to, msg) => {
      const i = lost.indexOf(msg.type);
      if (i < 0) return sendTo(to, msg);
      lost.splice(i, 1);
      party.onProtocol('error', { message: 'Server busy' });
    };
  });
  const seat = () => page.evaluate(() => window.__net.flow.list().find(p => p.name === 'Bo'));
  const car = (await seat()).carIndex;
  await phone.locator('#carpick .car-opt:not([aria-current])').first().click();
  await expect.poll(async () => (await seat()).carIndex).not.toBe(car);
  await phone.click('#ready-btn');
  await expect.poll(async () => (await seat()).ready).toBe(true);
});

test('a display another tab took over does not take the room back on reload', async ({ page }) => {
  const room = await openDisplay(page);
  // A tab opened from this one copies its sessionStorage, the saved room included.
  const popup = page.waitForEvent('popup');
  await page.evaluate(() => { window.open(location.href, '_blank'); });
  const owner = await popup;
  const hosting = (tab) => tab.evaluate(() => window.__net?.party?.connected ? window.__net.roomCode : null);
  await expect.poll(() => hosting(owner)).toBe(room);
  await expect.poll(() => hosting(page)).toBeNull();
  await page.reload();
  await expect.poll(() => hosting(page)).toBeTruthy();
  expect(await hosting(page)).not.toBe(room);
  expect(await hosting(owner)).toBe(room);
});
