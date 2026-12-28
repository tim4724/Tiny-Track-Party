// @ts-check
// Grand Prix cups: a fresh host auto-picks the Beach Cup, so Start commits to
// its 4 tracks back-to-back — intermission standings between races (host can
// advance early; otherwise it auto-advances), podium after race 4,
// then "New game" back to the lobby with the cup rewound to race 1. Races are
// ended by force-finishing every human car (the same recipe as the display
// TestHarness 'finished' scenario): humansAllDone then fast-forwards the AI to
// the flag and endRace fires on the next frame.
const { test, expect, builtImage, openDisplay, joinController, startRace, waitForRacing, visible,
  recordSnapshots, midRaceSeated, finishHumans, inResults } = require('./helpers');

const BEACH = ['tidepool', 'cove', 'driftwood', 'riptide']; // CUPS order (race 1..4)

// Hold the next build at the renderer boundary so the test can advance
// or leave while the assets are still arriving, even on a warm cache.
async function delayBuild(page, track) {
  await page.evaluate(track => {
    const display = window.__scene.display;
    const build = display.setTrack.bind(display);
    display.setTrack = async (id, ...args) => {
      if (id === track) {
        display.setTrack = build;
        await new Promise(resolve => { window.__resumeBuild = resolve; });
      }
      return build(id, ...args);
    };
  }, track);
}

test('the display lap override applies to every race in an unlocked Playroom Cup', async ({ page, browser }) => {
  await page.addInitScript(() => { window.__intermissionMs = 60000; });
  const roomCode = await openDisplay(page, 'unlockAll=1&laps=1');
  const host = await joinController(browser, roomCode, 'Alice');
  await host.click('#ready-btn');
  await host.locator('.mode-opt', { hasText: 'Playroom Cup' }).click();
  await page.waitForFunction(() => window.__net.cupId === 'rooftop');
  await startRace(host, []);
  for (const id of ['skysnake', 'skyline', 'helix', 'gauntlet']) {
    if (id !== 'skysnake') {
      await finishHumans(page);
      await inResults(page);
      await host.click('#newgame-btn');
    }
    await waitForRacing(page);
    expect(await page.evaluate(() => ({
      track: window.__net.trackId,
      laps: window.__session().getSnapshot().cars[0].totalLaps
    }))).toEqual({ track: id, laps: 1 });
  }
});

test('a cup chains through all 4 races to the podium (host advancing early)', async ({ page, browser }) => {
  // Intermission effectively OFF (60 s) — every advance in this test is the host's tap.
  await page.addInitScript(() => { window.__intermissionMs = 60000; });
  const roomCode = await openDisplay(page);
  const alice = await joinController(browser, roomCode, 'Alice'); // first in → host
  const bob = await joinController(browser, roomCode, 'Bob');

  // The host chooses a different model from their livery default.
  await alice.locator('.car-opt').nth(3).click();
  await expect(page.locator('.seat', { hasText: 'Alice' }).locator('.car-model'))
    .toHaveAttribute('data-car', 'vehicle-rally');

  // Fresh host storage → the Beach Cup is auto-picked (cup mode, race 1 resolved).
  await page.waitForFunction(() => window.__net.mode === 'cup' && window.__net.trackId != null, null, { timeout: 10000 });
  expect(await page.evaluate(() => ({ cup: window.__net.cupId, track: window.__net.trackId })))
    .toEqual({ cup: 'beach', track: BEACH[0] });

  await startRace(alice, [bob]);
  await waitForRacing(page);
  expect(await page.evaluate(() => window.__series() && window.__series().raceIndex)).toBe(0);
  // The countdown hung the cup line under its lights. Read as text, not
  // visibility: the one-second E2E count has faded by the time racing is true,
  // and the line it painted stays in the banner's markup.
  const cupLine = page.locator('#countdown .cd-race').first();
  await expect(cupLine).toHaveText('Race 1 of 4');
  // Baseline for the in-loop guard below: the cell HUD is up in race 1.
  await expect(page.locator('.cell-label').first()).toBeVisible();

  // Record scene builds after the first launch, including the ones hidden
  // behind the intermission. Reusing an unchanged roster costs no second build.
  await page.evaluate(() => {
    const display = window.__scene.display;
    const build = display.setTrack.bind(display);
    window.__trackBuilds = [];
    display.setTrack = (id, ...args) => {
      window.__trackBuilds.push(id);
      return build(id, ...args);
    };
  });

  // Races 1-3: finish → intermission board on both screens → host taps "Next race".
  for (let race = 1; race <= 3; race++) {
    if (race === 2) await delayBuild(page, BEACH[race]);
    await finishHumans(page);
    await inResults(page);
    await expect(page.locator('#results-sub')).toContainText(`Race ${race} of 4`);
    await expect(page.locator('#results-next')).toContainText(BEACH[race].charAt(0).toUpperCase() + BEACH[race].slice(1));
    await expect(alice.locator('#newgame-btn')).toHaveText('Next race');
    await expect(bob.locator('#result-wait')).toContainText('starting soon');
    // Cover a completed build, a slow build and a tap before preparation.
    const art = builtImage('pit-pass/tracks/' + BEACH[race] + '.webp');
    for (const phone of [alice, bob]) {
      await expect(phone.locator('#result-next img')).toHaveAttribute('src', art);
    }
    if (race === 1) {
      await expect(page.locator('#results-feature img')).toHaveAttribute('src', art, { timeout: 15000 });
      await expect(page.locator('#results-newgame .next-race-fill')).toBeVisible({ timeout: 15000 });
      await page.waitForFunction(id => window.__scene.track.id === id && window.__scene.sceneBuilt(), BEACH[race]);
      expect(await page.evaluate(() => window.__net.trackId)).toBe(BEACH[race - 1]);
      await expect(page.locator('#results')).toBeVisible();
    } else if (race === 2) {
      await page.waitForFunction(() => !!window.__resumeBuild);
    }
    await alice.click('#newgame-btn');
    if (race === 2) {
      await page.waitForFunction(id => window.__net.trackId === id, BEACH[race]);
      await page.evaluate(() => window.__resumeBuild());
    }
    await waitForRacing(page);
    expect(await page.evaluate(() => window.__net.trackId)).toBe(BEACH[race]);
    expect(await page.evaluate(() => window.__trackBuilds)).toEqual(BEACH.slice(1, race + 1));
    expect(await page.evaluate(() => window.__scene._track.id)).toBe(BEACH[race]);
    await expect(cupLine).toHaveText(race === 3 ? 'Final race' : `Race ${race + 1} of 4`);
    // The cell HUD (name/item/place/lap) must come back in EVERY chained race.
    // The bug: reset-scene-cars recreates the CSS-hidden HUD elements, and when
    // the new layout signature matches Stage's placement latch (same seats,
    // same rects, and no finish flag ever painted — the race ends the same
    // frame the last human crosses), the placement pass was skipped and the
    // HUD stayed display:none for every following race until a window resize.
    await expect(page.locator('.cell-label').first()).toBeVisible();
    await expect(page.locator('.cell-rank').first()).toBeVisible();
  }

  // Race 4: hold the finishing order, then reveal the cup winner on the TV
  // and phones together. No separate standings tally on the last race.
  await finishHumans(page);
  // The flag's board reaches the phones BEFORE the TV's (the finish flourish),
  // and on the last race its cup chip does not yet know the cup is over. The
  // phone offers nothing in that window: not a "Next race" the display would
  // refuse, and not a mid-cup "End cup" over a cup that is finished.
  await expect(alice.locator('#result-wait')).toHaveText('Results coming up…');
  await expect(alice.locator('#result-foot button:visible')).toHaveCount(0);
  await inResults(page);
  await expect(page.locator('#results-title')).toHaveText('Beach Cup champion', { timeout: 20000 });
  await expect(page.locator('.is-medal-1 #cup-award img')).toHaveAttribute('src', builtImage('pit-pass/trophies/beach.svg'));
  await expect(page.locator('#cup-award .star:not(.star--off)')).toHaveCount(3);
  await expect(page.locator('#results-list li.is-medal-1')).toHaveCount(1);
  await expect(alice.locator('#results-title')).toContainText('Beach Cup · Final');
  await expect(alice.locator('#result-next')).toBeHidden();
  await expect(alice.locator('#newgame-btn')).toHaveText('New game');
  // …and only NOW do the phones report the cup: the display pushes the standings
  // a second time once its reveal has landed (showResults' settled callback), so
  // the card swaps off the race place onto the cup finish. Before that push it
  // is still showing the race — which is the whole point of sending it twice.
  await expect(alice.locator('#results-title')).toContainText('Beach Cup · Final');
  await expect(alice.locator('#result-time')).toContainText('pts');
  const winner = await page.locator('.is-medal-1 .res-name').textContent();
  for (const [phone, name] of [[alice, 'Alice'], [bob, 'Bob']]) {
    await expect(phone.locator('#cup-award .star')).toHaveCount(winner === name ? 3 : 0);
  }

  await expect(page.locator('#results-list li', { hasText: 'Alice' }).locator('.car-model'))
    .toHaveAttribute('data-car', 'vehicle-rally');
  await expect(alice.locator('#result-me .car-model')).toHaveAttribute('data-car', 'vehicle-rally');
  // Unlike an intermission there is no next track to prepare. The opaque
  // podium must still stop drawing the hidden race.
  await page.waitForFunction(() => !window.__scene.isRunning());

  // The finished GP BANKED: the persist-progression effect wrote the engine's
  // record to localStorage. Both humans out-finish the fast-forwarded AI in
  // every race (their synthetic times beat any full race), so the series
  // winner is human and beach banks best=1 — the exact blob, no more keys.
  await page.waitForFunction(() => !!localStorage.getItem('tinytrack_progress'), null, { timeout: 5000 });
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('tinytrack_progress'))))
    .toEqual({ v: 1, cups: { beach: { best: 1 } } });

  // New game → lobby, series gone, cup rewound to race 1 for a rematch.
  await alice.click('#newgame-btn');
  await page.waitForFunction(() => window.__net.roomState === 'lobby', null, { timeout: 10000 });
  expect(await page.evaluate(() => ({ series: window.__series(), track: window.__net.trackId, mode: window.__net.mode })))
    .toEqual({ series: null, track: BEACH[0], mode: 'cup' });
  await expect(alice.locator(visible('#lobby'))).toBeVisible();
  await page.waitForFunction(() => window.__scene.isRunning());

  // …and the couch SEES the bank: the shelf's Beach row wears the won cup's
  // three stars, the locked Playroom's unlock count moved to 3 of its 6, the
  // couch total to 3 of 15, and the host's RACE page draws the same off the
  // republished snapshot — engine record → localStorage → chooser → both
  // screens, end to end.
  await expect(page.locator('.cup-shelf__row', { hasText: 'Beach' })
    .locator('.star:not(.star--off)')).toHaveCount(3);
  await expect(page.locator('.cup-shelf__row--locked .starcount')).toHaveText('3/6');
  await expect(page.locator('.cup-shelf__label')).toHaveText('Cups ★ 3/15');
  // The host returns to the race picker. Pressing Start here would launch
  // another race before we can open the progress card.
  await expect(alice.locator('#ready-btn')).toHaveText('Start race');
  await expect(alice.locator('.mode-opt', { hasText: 'Beach Cup' })
    .locator('.star:not(.star--off)')).toHaveCount(3);
  await expect(alice.locator('#race-key .race-key__total')).toHaveText('3/15');
  await alice.click('.mode-opt--locked');
  await expect(alice.locator('#stars-unlock')).toHaveText('3 more stars to unlock the Playroom Cup.');
});

test('an untouched intermission auto-advances into the next race', async ({ page, browser }) => {
  await page.addInitScript(() => { window.__intermissionMs = 1200; });
  const roomCode = await openDisplay(page);
  const alice = await joinController(browser, roomCode, 'Alice');
  await page.waitForFunction(() => window.__net.mode === 'cup', null, { timeout: 10000 });
  await startRace(alice, []);
  await waitForRacing(page);

  await finishHumans(page);
  // Nobody taps anything: the shortened intermission chains into race 2 by
  // itself. The 1.2 s results window is too brief to OBSERVE reliably (rAF
  // polling misses it under load), so assert the outcome instead — race 2 is
  // reachable only through RESULTS (startRace's LOBBY guard keeps every other
  // path out), so racing BEACH[1] proves the intermission happened and chained.
  await page.waitForFunction((id) => window.__net.trackId === id, BEACH[1], { timeout: 30000 });
  await waitForRacing(page);
  expect(await page.evaluate(() => window.__series().raceIndex)).toBe(1);
});

test('a dropped racer keeps a car and a cell for the whole cup', async ({ page, browser }) => {
  await page.addInitScript(() => { window.__intermissionMs = 1200; });
  const roomCode = await openDisplay(page);
  const alice = await joinController(browser, roomCode, 'Alice'); // peerIndex 1
  const bob = await joinController(browser, roomCode, 'Bob');     // peerIndex 2
  await page.waitForFunction(() => window.__net.mode === 'cup', null, { timeout: 10000 });
  await startRace(alice, [bob]);
  await waitForRacing(page);

  await bob.context().close();
  await page.waitForFunction(() => window.__net.flow.isDisconnected(2), null, { timeout: 10000 });
  await page.evaluate(() => window.__session().forceFinish(1, 42.5));

  // Race 2 launches with Bob's reserved seat still in it: a car, a cell, and
  // the reconnect QR in that cell. Only the lobby frees the seat.
  await page.waitForFunction((id) => window.__net.trackId === id, BEACH[1], { timeout: 30000 });
  await waitForRacing(page);
  expect(await page.evaluate(() => window.__session().carIds())).toEqual(expect.arrayContaining([1, 2]));
  await expect(page.locator('.cell-reconnect')).toHaveCount(1);
});

test('backing out on the intermission board still keeps the seat for the cup', async ({ page, browser }) => {
  // There is no LEAVE message: a back-out is the relay's peer_left like any lost
  // connection, so outside the lobby it reserves the seat rather than freeing it.
  await page.addInitScript(() => { window.__intermissionMs = 60000; });
  const roomCode = await openDisplay(page);
  const alice = await joinController(browser, roomCode, 'Alice'); // peerIndex 1, host
  const bob = await joinController(browser, roomCode, 'Bob');     // peerIndex 2
  await page.waitForFunction(() => window.__net.mode === 'cup', null, { timeout: 10000 });
  await startRace(alice, [bob]);
  await waitForRacing(page);
  await finishHumans(page);
  await inResults(page);

  await bob.evaluate(() => window.__net.disconnect());   // the back-out, as leaveToName does it
  await page.waitForFunction(() => window.__net.flow.isDisconnected(2), null, { timeout: 10000 });
  expect(await page.evaluate(() => window.__net.flow.has(2))).toBe(true);

  await alice.evaluate(() => window.__net.send(window.MSG.SERIES_NEXT));
  await page.waitForFunction((id) => window.__net.trackId === id, BEACH[1], { timeout: 30000 });
  await waitForRacing(page);
  expect(await page.evaluate(() => window.__session().carIds())).toEqual(expect.arrayContaining([1, 2]));
  await expect(page.locator('.cell-reconnect')).toHaveCount(1);
});

test('abandoning a cup mid-race cancels the series and a restart begins at race 1', async ({ page, browser }) => {
  await page.addInitScript(() => { window.__intermissionMs = 60000; });
  const roomCode = await openDisplay(page);
  const alice = await joinController(browser, roomCode, 'Alice');
  await page.waitForFunction(() => window.__net.mode === 'cup', null, { timeout: 10000 });
  await startRace(alice, []);
  await waitForRacing(page);

  await finishHumans(page);
  await inResults(page);
  // The pause overlay is the exit from INSIDE a race (the intermission's own
  // "End cup" is the next test), so advance to race 2 and pause out of it.
  await alice.click('#newgame-btn');
  await waitForRacing(page);
  await alice.click('#pause-btn');
  // The host's pause menu uses the same confirmation as the intermission.
  await expect(alice.locator('#pause-newgame')).toHaveText('End cup for everyone');
  await alice.click('#pause-newgame');
  await expect(alice.locator('#leavecup-cancel')).toBeFocused();
  await alice.click('#leavecup-cancel');
  await expect(alice.locator(visible('#pause-overlay'))).toBeVisible();
  expect(await page.evaluate(() => window.__series().raceIndex)).toBe(1);
  await alice.click('#pause-newgame');
  await alice.click('#leavecup-confirm');

  await page.waitForFunction(() => window.__net.roomState === 'lobby', null, { timeout: 10000 });
  expect(await page.evaluate(() => window.__series())).toBe(null);
  await expect(alice.locator(visible('#lobby'))).toBeVisible();
  // The lobby attracts on the circuit its own card names. Quitting DURING race 2
  // is the case that can break this: the scene is standing on race 2's track and
  // the rewind to race 1 moves no pick — so nothing would put the scene back
  // unless fade-to-lobby places it anyway.
  await page.waitForFunction((id) => window.__scene._track.id === id, BEACH[0], { timeout: 15000 });

  // A fresh Start races the cup from the top, not from where it was abandoned.
  await startRace(alice, []);
  await waitForRacing(page);
  expect(await page.evaluate(() => ({ race: window.__series().raceIndex, track: window.__net.trackId })))
    .toEqual({ race: 0, track: BEACH[0] });
});

test('leaving during race times keeps the lobby driving on the selected track', async ({ page, browser }) => {
  await page.addInitScript(() => { window.__intermissionMs = 60000; });
  const code = await openDisplay(page);
  const host = await joinController(browser, code, 'Alice');
  await startRace(host, []);
  await waitForRacing(page);
  await finishHumans(page);
  await inResults(page);
  await expect(page.locator('#results-title')).toHaveText('Race times');
  await host.click('#leavecup-btn');
  await host.click('#leavecup-confirm');
  await expect(page.locator(visible('#lobby'))).toBeVisible();

  // Sample after the abandoned board would have finished its tally. A stale
  // callback used to prepare race 2 and suspend the lobby renderer indefinitely.
  await page.waitForTimeout(5000);
  await expect(page.locator('.next-race-fill')).toHaveCount(0);
  expect(await page.evaluate(() => window.__scene.track.id)).toBe(BEACH[0]);
  await page.evaluate(() => {
    const display = window.__scene.display;
    const frame = display.frame.bind(display);
    window.__drawn = 0;
    display.frame = dt => { window.__drawn++; return frame(dt); };
  });
  await page.waitForFunction(() => window.__drawn >= 3, null, { timeout: 5000 });
});

test('the host leaves a cup from the intermission, after confirming', async ({ page, browser }) => {
  await page.addInitScript(() => { window.__intermissionMs = 60000; });
  const roomCode = await openDisplay(page);
  const alice = await joinController(browser, roomCode, 'Alice');
  const bob = await joinController(browser, roomCode, 'Bob');
  await page.waitForFunction(() => window.__net.mode === 'cup', null, { timeout: 10000 });
  await startRace(alice, [bob]);
  await waitForRacing(page);

  await delayBuild(page, BEACH[1]);
  await finishHumans(page);
  await inResults(page);
  // Only the host is offered the way out.
  await expect(alice.locator('#leavecup-btn')).toBeVisible();
  await expect(bob.locator('#leavecup-btn')).toBeHidden();

  // Backing out of the confirm keeps the cup.
  await alice.click('#leavecup-btn');
  await alice.click('#leavecup-cancel');
  await expect(alice.locator('#leavecup-overlay')).toBeHidden();
  expect(await page.evaluate(() => window.__series() && window.__series().raceIndex)).toBe(0);

  await page.waitForFunction(() => !!window.__resumeBuild);
  await alice.click('#leavecup-btn');
  await alice.click('#leavecup-confirm');
  await page.waitForFunction(() => window.__net.roomState === 'lobby', null, { timeout: 10000 });
  await page.evaluate(() => window.__resumeBuild());
  await page.waitForFunction(id => window.__scene.track.id === id && window.__scene.sceneBuilt(), BEACH[0]);
  expect(await page.evaluate(() => window.__series())).toBe(null);
  await expect(alice.locator(visible('#lobby'))).toBeVisible();
  await expect(bob.locator(visible('#lobby'))).toBeVisible();
});

// Each hidden race gets one drawing in the space where its circuit would go.
async function expectLobbySymbols(page, mapHeight, expected) {
  await expect(page.locator('#lobby-mode img')).toHaveCount(0);
  const tiles = page.locator('#lobby-mode .cup-maps > *');
  await expect(tiles).toHaveCount(expected.length);
  const symbols = await tiles.evaluateAll(nodes => nodes.map(node => {
    const { width, height } = node.getBoundingClientRect();
    return { width, height, mask: getComputedStyle(node).maskImage };
  }));
  for (const [i, symbol] of symbols.entries()) {
    expect(symbol.mask).toContain(builtImage('pit-pass/' + expected[i] + '.svg'));
    expect(symbol.width).toBeGreaterThan(0);
    expect(symbol.height).toBeCloseTo(mapHeight, 0);
  }
}

test('Random runs an endless series of drawn tracks until the host ends it', async ({ page, browser }) => {
  await page.addInitScript(() => { window.__intermissionMs = 60000; });
  const roomCode = await openDisplay(page);
  const alice = await joinController(browser, roomCode, 'Alice');
  // The Beach auto-pick lands first (fresh phone); then the host taps the
  // endless run, which is a tile of the same grid — no panel to open.
  await page.waitForFunction(() => window.__net.mode === 'cup', null, { timeout: 10000 });
  await alice.click('#ready-btn');  // "Select race" — the corner steps to the picker page
  const { height } = await page.locator('#lobby-mode .track-map').first().boundingBox();
  await alice.locator('.mode-opt', { hasText: 'Endless Run' }).click();
  await page.waitForFunction(() => window.__net.mode === 'random' && window.__net.randomRaces === 0, null, { timeout: 10000 });
  const first = await page.evaluate(() => window.__net.trackId);
  // An endless card has one undrawn chip (∞). The picture cycles the bag;
  // the card does not name the draws, and it does not grow a strip.
  await expect(page.locator('#lobby-mode .cup-sticker')).toHaveText('Endless Run');
  await expectLobbySymbols(page, height, ['infinity']);

  await startRace(alice, []);
  await waitForRacing(page);
  await finishHumans(page);
  await inResults(page);
  // Endless intermission: numbered but not "of N", always a next draw on deck.
  await expect(page.locator('#results-sub')).toHaveText('Random · Race 1');
  // The track caption arrives with the miniature.
  await expect(page.locator('#results-next')).toBeVisible({ timeout: 20000 });
  await expect(alice.locator('#newgame-btn')).toHaveText('Next race');

  await alice.click('#newgame-btn');
  await waitForRacing(page);
  expect(await page.evaluate(() => window.__net.trackId)).not.toBe(first); // the bag never repeats back-to-back
  expect(await page.evaluate(() => window.__series().finished)).toBe(false);

  await finishHumans(page);
  await inResults(page);
  await expect(page.locator('#results-sub')).toHaveText('Random · Race 2');
  // An endless run has no podium to reach, so pausing out of a race is the only
  // way it ever ends.
  await alice.click('#newgame-btn');
  await waitForRacing(page);
  await alice.click('#pause-btn');
  await alice.click('#pause-newgame');
  await alice.click('#leavecup-confirm');
  await page.waitForFunction(() => window.__net.roomState === 'lobby', null, { timeout: 10000 });
  expect(await page.evaluate(() => ({ series: window.__series(), mode: window.__net.mode })))
    .toEqual({ series: null, mode: 'random' });
});

// The fixed random card: a cup made of tracks nobody chose — numbered "of N",
// and it ENDS. It is one tile of the picker's grid, beside the tour and the
// endless run — and EVERY random-family tap deals fresh track(s), a re-tap of
// the same tile included.
test('every random tap deals a fresh draw, and the card shows that order', async ({ page, browser }) => {
  await page.addInitScript(() => { window.__intermissionMs = 60000; });
  const roomCode = await openDisplay(page);
  const alice = await joinController(browser, roomCode, 'Alice');
  const trackNow = () => page.evaluate(() => window.__net.trackId);
  await page.waitForFunction(() => window.__net.mode === 'cup', null, { timeout: 10000 });
  const { height } = await page.locator('#lobby-mode .track-map').first().boundingBox();
  // The protocol also accepts a single random draw, with the same count
  // key as a multi-race run. Only the screen reader needs the number.
  await alice.evaluate(() => window.__net.send('select_mode', { mode: 'random', randomRaces: 1 }));
  await expect(page.locator('.cup-maps')).toHaveAccessibleName('1 race');
  await expectLobbySymbols(page, height, ['question']);
  await expect(page.locator('#lobby-mode')).toHaveText('Random');
  await alice.click('#ready-btn');  // "Select race" — the corner steps to the picker page
  await alice.getByRole('button', { name: 'Random', exact: true }).click();
  await page.waitForFunction(() => window.__net.mode === 'random' && window.__net.randomRaces === 4, null, { timeout: 10000 });
  const drawn = await trackNow();
  expect(drawn).not.toBe(null);
  await expect(page.locator('#lobby-mode .cup-sticker')).toHaveText('Random');
  await expect(page.locator('#cup-shelf .cup-shelf__label')).toBeVisible();
  await expect(page.locator('#lobby-mode')).not.toContainText(/\d+ races?/);
  await expect(page.locator('.cup-maps')).toHaveAccessibleName('4 races');
  // The card keeps four question marks. The picture cycles the draws;
  // race 1 is still what Start launches.
  await expectLobbySymbols(page, height, ['question', 'question', 'question', 'question']);

  // A change of run deals a fresh draw (the bag never repeats back-to-back).
  await alice.locator('.mode-opt', { hasText: 'Endless Run' }).click();
  await page.waitForFunction(() => window.__net.randomRaces === 0, null, { timeout: 10000 });
  const endlessDraw = await trackNow();
  expect(endlessDraw).not.toBe(drawn);

  await alice.getByRole('button', { name: 'Random', exact: true }).click();
  await page.waitForFunction(() => window.__net.randomRaces === 4, null, { timeout: 10000 });
  const back4 = await trackNow();

  // Re-tapping the SAME tile deals again too — nothing on the pick changes
  // except the draw itself.
  await alice.getByRole('button', { name: 'Random', exact: true }).click();
  await page.waitForFunction((prev) => window.__net.trackId !== prev, back4, { timeout: 10000 });
  const rerolled = await trackNow();

  await startRace(alice, []);
  await waitForRacing(page);
  expect(await trackNow()).toBe(rerolled); // race 1 IS the preview
  await finishHumans(page);
  await inResults(page);
  await expect(page.locator('#results-sub')).toHaveText('Random · Race 1 of 4');
  expect(await page.evaluate(() => ({ endless: window.__series().endless, races: window.__series().raceCount })))
    .toEqual({ endless: false, races: 4 });
});

// The World Tour: one drawn track from every cup, raced in the cups' own
// (difficulty) order — beach first, so race 1 is a beach draw. The card shows
// those circuits, and the locked Playroom stays a padlock.
test('World Tour draws one track per cup and races them in cup order', async ({ page, browser }) => {
  await page.addInitScript(() => { window.__intermissionMs = 60000; });
  const roomCode = await openDisplay(page);
  const alice = await joinController(browser, roomCode, 'Alice');
  await page.waitForFunction(() => window.__net.mode === 'cup', null, { timeout: 10000 });
  await alice.click('#ready-btn');  // "Select race" — the corner steps to the picker page
  // The host can switch to a different format without moving any target.
  await alice.waitForSelector('.racelist .mode-opt');
  const gridBoxes = () => alice.locator('.racelist .mode-opt').evaluateAll(tiles =>
    tiles.map(t => t.getBoundingClientRect().toJSON()));
  const before = await gridBoxes();
  expect(before).toHaveLength(8);
  const { height } = await page.locator('#lobby-mode .track-map').first().boundingBox();
  await alice.locator('.mode-opt', { hasText: 'World Tour' }).click();
  await page.waitForFunction(() => window.__net.mode === 'tour' && window.__net.trackId != null, null, { timeout: 10000 });
  await expect.poll(gridBoxes).toEqual(before);
  await expect(alice.locator('#pick-summary')).toHaveText('One race per unlocked cup');
  const first = await page.evaluate(() => window.__net.trackId);
  expect(BEACH).toContain(first); // race 1 is drawn from the FIRST cup

  // The race card: the WHOLE ladder — four undrawn chips in cup order plus
  // the locked Playroom's padlock. A fresh couch has the Playroom locked, so
  // the teaser counts no race; the progression ctests own the unlock.
  await expectLobbySymbols(page, height, ['question', 'question', 'question', 'question', 'lock']);
  await expect(page.locator('.cup-sticker')).toHaveText('World Tour');
  await expect(page.locator('#lobby-mode')).not.toContainText(/\d+ races?/);
  await expect(page.locator('.cup-maps')).toHaveAccessibleName('4 races');

  await startRace(alice, []);
  await waitForRacing(page);
  expect(await page.evaluate(() => window.__net.trackId)).toBe(first);
  await finishHumans(page);
  await inResults(page);
  await expect(page.locator('#results-sub')).toHaveText('World Tour · Race 1 of 4');
  expect(await page.evaluate(() => ({ endless: window.__series().endless, races: window.__series().raceCount })))
    .toEqual({ endless: false, races: 4 });
});

test('a mid-cup joiner is seated into the next series race and scores from there', async ({ page, browser }) => {
  await page.addInitScript(() => { window.__intermissionMs = 60000; });
  const roomCode = await openDisplay(page);
  const alice = await joinController(browser, roomCode, 'Alice');
  await page.waitForFunction(() => window.__net.mode === 'cup', null, { timeout: 10000 });
  await startRace(alice, []);
  await waitForRacing(page);

  // Carol arrives during race 1: waiting lobby, listed "Next race" on the board.
  const carol = await joinController(browser, roomCode, 'Carol');
  await expect(carol.locator('#ready-note')).toContainText('next race');
  await finishHumans(page);
  await inResults(page);
  await expect(page.locator('#results-list')).toContainText('Carol');
  await expect(page.locator('#results-list')).toContainText('Next race');

  // The chained start seats her: with no GAME_END mid-cup, the race-2 COUNTDOWN
  // snapshot (roomState + inRace) is what flips her phone from the waiting lobby
  // to the wheel. Record from the chain onward and note who's seated, so we can
  // prove that first snapshot already marks BOTH racers in (same guard as
  // flow.spec.js, on the series-advance path: launchRace must build the race-2
  // session BEFORE flipping to COUNTDOWN, or Carol flashes "next race" through
  // the whole countdown and only lands on the wheel at GO).
  const seated = await recordSnapshots(page);

  // The track was prepared for Alice. Carol changes the field at launch.
  // Even with a ready track, keep the still opaque until that grid is drawn.
  await page.waitForFunction(id => window.__scene.track.id === id && window.__scene.sceneBuilt(), BEACH[1]);
  await delayBuild(page, BEACH[1]);
  await alice.click('#newgame-btn');
  await page.waitForFunction(() => !!window.__resumeBuild);
  const still = page.locator('#scene-snap');
  await expect(still).toHaveCSS('opacity', '1');
  await expect(still).not.toHaveClass(/is-fading/);
  await page.evaluate(() => window.__resumeBuild());
  await waitForRacing(page);
  await expect(still).toHaveCount(0);
  expect(await page.evaluate(() =>
    window.__session().carIds().filter((k) => !String(k).startsWith('ai-')).length)).toBe(2);
  await expect(carol.locator(visible('#game'))).toBeVisible();

  const midRace = await midRaceSeated(page, seated);
  expect(midRace.offenders).toEqual([]);
  expect(midRace.firstCountdownOk).toBe(true);

  // She RACED this one: her card now reports a finishing place, where the round
  // she sat out gave her the "next race" placeholder and no place at all.
  await finishHumans(page);
  await inResults(page);
  await expect(carol.locator(visible('#results'))).toBeVisible();
  await expect(carol.locator('#result-place')).toHaveText(/^\d+(st|nd|rd|th)$/);
});
