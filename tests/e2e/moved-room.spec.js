// @ts-check
// The relay restarts under a running race: its rooms are gone with no 4001, and
// every socket just drops. The display opens a fresh room and moves the race into
// it; each player gets their own car back, off the rejoin QR or by simply joining
// the new room from the phone they drove with (the launcher's nearby card, which
// carries no claim).
const { test, expect, openDisplay, joinController, startRace, waitForRacing, visible, inResults, finishHumans } = require('./helpers');

test('a race outlives its room, and every phone finds its own car in the next one',
  async ({ page, browser, request }) => {
    const oldRoom = await openDisplay(page);
    const alice = await joinController(browser, oldRoom, 'Alice');
    const bob = await joinController(browser, oldRoom, 'Bob');
    await page.waitForFunction(() => window.__lobbyDemo.field.filter(p => p.player).length === 2);
    const preview = () => page.evaluate(() => window.__lobbyDemo.active &&
      window.__lobbyDemo.field.map(p => [p.id, p.carIndex, p.skinIndex, p.colorIndex, p.player]));
    const grid = await preview();
    await startRace(alice, [bob]);
    await waitForRacing(page);
    const seats = () => page.evaluate(() => window.__net.flow.list()
      .map(({ name, colorIndex, connected }) => ({ name, colorIndex, connected }))
      .sort((a, b) => a.name.localeCompare(b.name)));
    const before = await seats();
    const race = await page.evaluate(() => window.__session().h);

    const relay = await page.evaluate(() => window.RELAY_URL.replace(/^ws/, 'http'));
    await request.get(`${relay}/lose/${oldRoom}`);

    await page.waitForFunction((old) => window.__net.roomCode && window.__net.roomCode !== old, oldRoom,
      { timeout: 20000 });
    const room = await page.evaluate(() => window.__net.roomCode);
    await expect(page.locator('.cell-reconnect')).toHaveCount(2);
    await expect(page.locator('#link-overlay')).toBeHidden();
    expect(await page.evaluate(() => ({ h: window.__session().h, paused: window.__session().paused,
      state: window.__net.roomState }))).toEqual({ h: race, paused: true, state: 'playing' });
    expect(await seats()).toEqual(before.map((s) => ({ ...s, connected: false })));
    const cards = await page.evaluate(() => [...window.__net._reconnectSeats.values()]
      .map(({ name, url }) => ({ name, url })));
    for (const c of cards) expect(new URL(c.url).pathname).toBe('/' + room);

    // The old phones say what to do rather than calling the race over.
    await expect(bob.locator('#conn-title')).toHaveText('Connection lost', { timeout: 20000 });
    await expect(bob.locator('#conn-msg')).toHaveText('Scan your QR code on the big screen to rejoin.');

    // Bob first, so the relay hands him the index Alice had. No claim, new name.
    await bob.goto('/' + room);
    await bob.fill('#name-input', 'Bobby');
    await bob.click('#join-btn');
    await bob.waitForSelector(visible('#game'), { timeout: 15000 });
    await expect(page.locator('.cell-reconnect')).toHaveCount(1);
    await page.waitForFunction(() => !window.__session().paused);
    const [a, b] = before;
    expect(await seats()).toEqual([{ ...a, connected: false }, { ...b, name: 'Bobby' }]);
    expect(await page.evaluate((id) => window.__session().hasCar(id),
      await bob.evaluate(() => window.__net.peerIndex))).toBe(true);

    // Alice on another device, off her own card.
    const link = new URL(cards.find((c) => c.name === 'Alice').url);
    const fresh = await joinController(browser, room + link.search + link.hash, 'Alice');
    await fresh.waitForSelector(visible('#game'), { timeout: 15000 });
    await expect(page.locator('.cell-reconnect')).toHaveCount(0);
    expect(await seats()).toEqual([a, { ...b, name: 'Bobby' }]);

    // Both relay indices changed hands, but neither preview car should.
    const host = await page.evaluate(() => window.__net.flow.host);
    const controller = host === await bob.evaluate(() => window.__net.peerIndex) ? bob : fresh;
    await controller.evaluate(() => window.__net.send(window.MSG.RETURN_TO_LOBBY));
    await page.waitForFunction(() => window.__net.roomState === 'lobby');
    await expect.poll(preview).toEqual(grid);
  });

test('a cup whose room is lost between two races goes on in the next one',
  async ({ page, browser, request }) => {
    await page.addInitScript(() => { window.__intermissionMs = 6000; });
    const oldRoom = await openDisplay(page);
    const alice = await joinController(browser, oldRoom, 'Alice');
    await startRace(alice, []);
    await waitForRacing(page);
    await finishHumans(page);
    await inResults(page);
    const points = (id) => page.evaluate((seat) =>
      window.__series().standings.find((row) => row.playerId === seat)?.points, id);
    const banked = await points(1);
    expect(banked).toBeGreaterThan(0);

    const relay = await page.evaluate(() => window.RELAY_URL.replace(/^ws/, 'http'));
    await request.get(`${relay}/lose/${oldRoom}`);
    // The next race starts by itself, held for the player with their card up.
    await page.waitForFunction(() => window.__series()?.raceIndex === 1 && window.__session()?.paused,
      null, { timeout: 45000 });
    await expect(page.locator('.cell-reconnect')).toHaveCount(1);
    await alice.goto('/' + await page.evaluate(() => window.__net.roomCode));
    await alice.click('#join-btn');
    await alice.waitForSelector(visible('#game'), { timeout: 15000 });
    await page.waitForFunction(() => !window.__session().paused);
    expect(await points(await alice.evaluate(() => window.__net.peerIndex))).toBe(banked);
  });

test('a lobby whose room is lost opens on a fresh one', async ({ page, browser, request }) => {
  const oldRoom = await openDisplay(page);
  await joinController(browser, oldRoom, 'Alice');
  await expect(page.locator('#players')).toContainText('Alice');
  const relay = await page.evaluate(() => window.RELAY_URL.replace(/^ws/, 'http'));
  await request.get(`${relay}/lose/${oldRoom}`);
  await page.waitForFunction((old) => window.__net.roomCode && window.__net.roomCode !== old, oldRoom,
    { timeout: 20000 });
  await expect(page.locator('#players')).not.toContainText('Alice');
  await expect(page.locator('#joinurl')).toContainText(await page.evaluate(() => window.__net.roomCode));
});
