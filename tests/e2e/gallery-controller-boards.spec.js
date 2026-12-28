// @ts-check
// The PHONE's results previews render through the live board renderer
// (controller/resultsBoard.js) fed a synthesized STANDINGS payload — the same
// no-drift arrangement the display's boards use (see gallery-boards.spec.js).
// The harness used to hand-roll its own twin of this markup and had already
// drifted: the race board never set #results-title, and the cup board hardcoded
// "Race 2 of 4" instead of deriving it from the series.
//
// The shape contract is the thing to gate. A field renamed on the payload
// (`series`, `final`, `finished`, `gained`, `racePlace`…) does not throw — it
// quietly answers a PLAINER dressing, so a finished cup board renders as if the
// race were still running. That exact bug shipped in the first draft of the
// synthesized payload: rows without `finished` all came back still-racing. Each
// case below pins something only the right payload can produce.
//
// The board shows YOU, and only your RACE place. What is gated here is that the
// card resolves the right player out of the payload, reads `racePlace` (not the
// row's position, which on a cup board is the cup ranking), and never leaks the
// cup standing — the TV reveals that by counting the points across, and a phone
// printing it on arrival hands four people the answer early.
const { test, expect, builtImage } = require('./helpers');

const CONTROLLER = '/controller/index.html?scenario=';

// The driver's result appears on every board. Only a series has a title.
async function boardReady(page) {
  await expect(page.locator('#result-me')).toBeVisible({ timeout: 30000 });
  await expect(page.locator('#latency')).toBeHidden();
}

test('phone results board: my finishing place and time, host gets New game', async ({ page }) => {
  await page.goto(`${CONTROLLER}results&color=1`);
  await boardReady(page);
  await expect(page.locator('#results-title')).toBeHidden();
  // The card is MINE, not row 1's: in this board I came 2nd. Reading the wrong
  // player (or the array head) is the failure this pins.
  await expect(page.locator('#result-place')).toHaveText('2nd');
  await expect(page.locator('#result-time')).toHaveText('31.2s');
  // The board is over and viewed as the host.
  await expect(page.locator('#newgame-btn')).toHaveText('New game');
  await expect(page.locator('#result-wait')).toBeHidden();
  // One race is not a cup, and the question says so.
  await expect(page.locator('#result-ask-label')).toHaveText('How much fun was that?');
});

test('phone results board mid-race: my time, the field still out', async ({ page }) => {
  await page.goto(`${CONTROLLER}finished&color=1`);
  await boardReady(page);
  await expect(page.locator('#results-title')).toBeHidden();
  // The point of this screen: I am home, the others are not. `over:false` plus
  // per-row `finished` is what separates them.
  await expect(page.locator('#result-place')).toHaveText('1st');
  await expect(page.locator('#result-time')).toHaveText('31.2s');
  // Nobody may start anything while cars are still out.

  await expect(page.locator('#newgame-btn')).toBeHidden();
  await expect(page.locator('#result-wait')).toHaveText('Waiting for the other racers to finish…');
});

test('phone cup intermission: my RACE place only, race counter, advance or leave', async ({ page }) => {
  await page.goto(`${CONTROLLER}intermission&color=1`);
  await boardReady(page);
  // Derived from series.raceIndex/raceCount — the harness used to hardcode this.
  await expect(page.locator('#results-title')).toHaveText('Race 2 of 4');
  await expect(page.locator('#result-next')).toContainText('Driftwood');
  await expect(page.locator('#result-next img')).toHaveAttribute('src', builtImage('pit-pass/tracks/driftwood.webp'));
  // The card shows the RACE place. This board is in cup order and I am 2nd in
  // it, so a card reading its row position instead of `racePlace` would say
  // "2nd" here — and look entirely plausible doing it.
  await expect(page.locator('#result-place')).toHaveText('1st');
  await expect(page.locator('#result-time')).toHaveText('28.4s');
  // NO cup standing, and no points: that is the TV's reveal to make.
  await expect(page.locator('#result-me')).not.toContainText('pts');
  await expect(page.locator('#result-me')).not.toContainText('+');
  // Mid-series ⇒ advance, with "End cup" beside it (its confirm is modals.js's).
  // Order matters: the exit sits LEFT of the primary, as in the lobby corner.
  await expect(page.locator('#result-foot button:visible')).toHaveText(['End cup', 'Next race']);
});

test('the winning place and flag share each player’s colour through intermission', async ({ page }) => {
  const winningColour = async (scenario, color) => {
    await page.goto(`${CONTROLLER}${scenario}&color=${color}`);
    await boardReady(page);
    const { place, flag } = await page.locator('#result-place').evaluate(el => {
      const mark = getComputedStyle(el, '::before');
      return { place: getComputedStyle(el).color, flag: mark.content === 'none' ? null : mark.backgroundColor };
    });
    expect(flag).toBe(place);
    return place;
  };
  const winners = new Set();
  for (const color of [0, 1, 2, 3]) {
    const finish = await winningColour('finished', color);
    expect(await winningColour('intermission', color)).toBe(finish);
    winners.add(finish);
  }
  expect(winners.size).toBe(4);
});

test('End cup and Leave game share dark red text on white, including the confirmation', async ({ page }) => {
  for (const [scenario, ids] of [
    ['paused', ['pause-newgame', 'pause-leave']],
    ['intermission', ['leavecup-btn']],
    ['leave-cup', ['leavecup-confirm']]
  ]) {
    await page.goto(CONTROLLER + scenario);
    for (const id of ids) {
      const action = page.locator('#' + id);
      await expect(action).toBeVisible();
      await expect(action).toHaveCSS('color', 'rgb(181, 47, 29)');
      await expect(action).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    }
  }
});

test('phone cup intermission: End cup asks first', async ({ page }) => {
  await page.setViewportSize({ width: 568, height: 232 });
  await page.goto(`${CONTROLLER}leave-cup&color=1`);
  await boardReady(page);
  await expect(page.locator('#leavecup-overlay')).toBeVisible();
  await expect(page.locator('#leavecup-title')).toHaveText('End this cup?');
  await expect(page.locator('#leavecup-overlay button:visible')).toHaveText(['Cancel', 'End cup']);
  await expect(page.locator('#leavecup-confirm')).toHaveClass(/btn--danger/);
  await expect(page.locator('#leavecup-cancel')).toBeFocused();
  const [keep, reset] = await page.locator('#leavecup-overlay button:visible').evaluateAll(buttons =>
    buttons.map(button => button.getBoundingClientRect().toJSON()));
  expect(reset.width).toBeCloseTo(keep.width, 0);
  expect(reset.height).toBeCloseTo(keep.height, 0);
  expect(reset.y).toBeCloseTo(keep.y, 0);
  const ringClearance = await page.locator('#leavecup-cancel').evaluate(button => {
    const style = getComputedStyle(button);
    const ring = parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth);
    return button.closest('.motion-card').getBoundingClientRect().bottom
      - button.getBoundingClientRect().bottom - ring;
  });
  expect(ringClearance).toBeGreaterThanOrEqual(0);
  await page.keyboard.press('Enter');
  await expect(page.locator('#leavecup-overlay')).toBeHidden();
  await expect(page.locator('#leavecup-btn')).toBeVisible();
});

// The last board of a cup has TWO states and the phone must not confuse them.
// In this scenario I came 3rd in the last race and still took the cup, so a card
// wired to the wrong ranking — or a title that does not move with it — shows a
// different number, rather than looking plausible because the two agreed.
test('phone cup last race: still the RACE, while the TV is revealing', async ({ page }) => {
  await page.goto(`${CONTROLLER}cup-podium&color=1`);
  await boardReady(page);
  // NOT "Beach Cup · Final": the TV is still counting points towards the
  // champion, and a phone titling this the final over a RACE place would tell
  // whoever won the last race that they had won the cup.
  await expect(page.locator('#results-title')).toHaveText('Race 4 of 4');
  await expect(page.locator('#result-place')).toHaveText('3rd');
  await expect(page.locator('#cup-award')).toHaveCount(0);
  await expect(page.locator('#result-me')).not.toContainText('pts');
  // Nothing to press or answer until the TV has shown the winner: an early
  // "New game" would take the podium away from the whole room.
  await expect(page.locator('#result-foot button:visible')).toHaveCount(0);
  await expect(page.locator('#result-wait')).toHaveText('Cup result coming up…');
  await expect(page.locator('#result-ask')).toBeHidden();
});

test('phone cup final: reports the CUP once the TV has revealed it', async ({ page }) => {
  await page.goto(`${CONTROLLER}cup-podium-settled&color=1`);
  await boardReady(page);
  // `settled` is the display's second push, sent when its reveal lands. Both the
  // title and the card move together onto the cup.
  await expect(page.locator('#results-title')).toHaveText(/ · Final$/);
  await expect(page.locator('#result-place')).toHaveText('1st');
  await expect(page.locator('#result-time')).toHaveText('52 pts');
  await expect(page.locator('#cup-award img')).toHaveAttribute('src', builtImage('pit-pass/trophies/beach.svg'));
  await expect(page.locator('#cup-award .star:not(.star--off)')).toHaveCount(3);
  await expect(page.locator('#newgame-btn')).toHaveText('New game');
  await expect(page.locator('#result-ask-label')).toHaveText('How much fun was the cup?');
});

test('the selected race border paints above the full game\'s mark', async ({ page }) => {
  await page.goto(`${CONTROLLER}lobby-race&color=1`);
  for (const mode of ['backyard', 'tour']) {
    const tile = page.locator(`[data-mode="${mode}"]`);
    await tile.click();
    await expect(tile).toHaveAttribute('aria-current', 'true');
    const frame = await tile.evaluate(el => {
      const edge = getComputedStyle(el, '::after');
      const mark = getComputedStyle(el.querySelector('.full-game'));
      return {
        above: Number(edge.zIndex) > (parseInt(mark.zIndex, 10) || 0),
        sameColor: edge.boxShadow.includes(getComputedStyle(el).borderTopColor),
        pointerEvents: edge.pointerEvents
      };
    });
    expect(frame).toEqual({ above: true, sameColor: true, pointerEvents: 'none' });
  }
});

test('the car page says which cars are only free for now, and an older display\'s four are not', async ({ page }) => {
  await page.goto(`${CONTROLLER}lobby-host&color=1`);
  const until = page.locator('#free-until');
  await expect(until).toHaveText('Free until April');
  await expect(until).toBeVisible();
  const marked = page.locator('#carpick .car-opt[aria-describedby="free-until"]:has(.full-game)');
  expect(await marked.evaluateAll(els => els.map(e => e.getAttribute('aria-label')))).toEqual(['Ace', 'Skip', 'Blaze', 'Grit']);
  await page.evaluate(async () => {
    const { buildCarPicker } = await import('/shared/carPicker.js');
    const gridEl = document.getElementById('carpick');
    const cars = window.CAR_MODELS.slice(0, 4).map((id, i) => ({ id, name: window.CAR_NAMES[i], stats: window.carStats(i) }));
    buildCarPicker({ gridEl, selected: 0, cars, skinEl: gridEl.querySelector('.skins') });
  });
  await expect(page.locator('#carpick .car-opt')).toHaveCount(4);
  await expect(until).toBeHidden();
});

// The RACE page's progression dressings — same contract as the boards above:
// each assertion pins something only the right `progress` payload can produce
// (a renamed field degrades to a starless, lock-less picker rather than throw).
test('phone race page: the grid carries stars and the lock, and the ribbon the key', async ({ page }) => {
  await page.goto(`${CONTROLLER}lobby-race&color=1`);
  await page.waitForSelector('.racelist .mode-opt');
  // Cups in ladder order plus the three random runs — 8 tiles for a 5-cup
  // catalogue, and nothing else on the page: this page IS the grid.
  await expect(page.locator('.racelist .mode-opt')).toHaveCount(8);
  await expect(page.locator('.host-crown')).toHaveCount(0);
  await expect(page.locator('#ready-btn')).toHaveText('Start race');
  // The full game's mark, and the one line that says what it means.
  expect(await page.locator('.mode-opt:has(.full-game)').evaluateAll(els => els.map(e => e.dataset.mode)))
    .toEqual(['backyard', 'canyon', 'rooftop', 'tour']);
  await expect(page.locator('#free-until')).toBeVisible();
  await expect(page.locator('#pick-summary .track-map')).toHaveCount(4);
  await expect(page.locator('#pick-summary')).toHaveText('');
  await expect(page.getByRole('button', { name: 'Random', exact: true })).toBeVisible();
  await expect(page.locator('.mode-opt__icon')).toHaveCount(3);
  await page.locator('.mode-opt__icon').evaluateAll(images => Promise.all(images.map(img => img.decode())));
  await expect(page.locator('.mode-opt', { hasText: 'World Tour' })).toHaveCount(1);
  await expect(page.locator('.mode-opt', { hasText: 'Endless Run' })).toHaveCount(1);
  // Stars only the payload can produce: Beach earned 3, Canyon none.
  await expect(page.locator('.racelist .mode-opt', { hasText: 'Beach' })
    .locator('.star:not(.star--off)')).toHaveCount(3);
  await expect(page.locator('.racelist .mode-opt', { hasText: 'Canyon' })
    .locator('.star:not(.star--off)')).toHaveCount(0);
  // The locked tile trails its unlock progress in stars. It is not a choice: a
  // tap opens the stars popup (what unlocks it) and leaves the pick where it was.
  await expect(page.locator('.mode-opt--locked .starcount')).toHaveText('5/6');
  await page.click('.mode-opt--locked');
  await expect(page.locator('#stars-unlock')).toHaveText('1 more star to unlock the Playroom Cup.');
  await page.click('#stars-done');
  await expect(page.locator('.mode-opt--locked')).not.toHaveClass(/mode-opt--mine/);
  const tour = page.locator('[data-mode=tour] .mode-opt__band');
  await expect(tour).toHaveCSS('background-image', 'none');
  await expect(tour.locator('.mode-opt__icon')).toBeVisible();
  expect(await tour.evaluate(band => band.querySelector('.mode-opt__art').clientHeight))
    .toBe(await tour.evaluate(band => band.clientHeight));

  // The star count lives in the page's top ribbon, and ONLY on this page (the
  // car page's ribbon has no stars to count). It is the ribbon's only star copy:
  // what a star is worth lives in the popup the count opens, with the unlock
  // spelled out while a cup is locked.
  await expect(page.locator('#race-key .race-key__total')).toHaveText('5/15');
  await page.click('#race-key .race-key__total');
  await expect(page.locator('#stars-overlay')).toBeVisible();
  await expect(page.locator('#stars-count')).toHaveText('5 of 15 collected');
  await expect(page.locator('#stars-rules li')).toHaveText(['Finish the cup', 'Place in the top 3', 'Win the cup']);
  await expect(page.locator('#stars-done')).toHaveText('Done');
  await expect(page.locator('#stars-unlock')).toHaveText('1 more star to unlock the Playroom Cup.');
  await page.click('#stars-done');
  await expect(page.locator('#stars-overlay')).toBeHidden();
  await page.goto(`${CONTROLLER}lobby-host&color=1`);
  await page.waitForSelector('#carpick .car-opt');
  await expect(page.locator('#race-key')).toBeHidden();
  await expect(page.locator('#pick-summary')).toBeHidden();
  await expect(page.locator('#car-summary, .lobby-heading, .lobby-launch')).toHaveCount(0);
});

test('phone stars popup card: the count, the three tiers and the unlock', async ({ page }) => {
  await page.goto(`${CONTROLLER}stars&color=1`);
  await expect(page.locator('#stars-overlay')).toBeVisible();
  await expect(page.locator('#stars-count')).toHaveText('5 of 15 collected');
  await expect(page.locator('#stars-rules li')).toHaveCount(3);
  await expect(page.locator('#stars-unlock')).toHaveText('1 more star to unlock the Playroom Cup.');
});

test('controller actions share a navy fill, only the navigation step has a chevron in the lobby', async ({ page }) => {
  await page.goto(`${CONTROLLER}settings-buttons&color=2`);
  const done = page.locator('#settings-done');
  await expect(done).toBeVisible();
  const ink = await page.locator('#settings-card').evaluate(el => getComputedStyle(el).color);
  await expect(done).toHaveCSS('background-color', ink);
  for (const [scenario, id] of [
    ['feedback-form', 'fb-send'], ['feedback-typing', 'fb-done'], ['motion-blocked', 'motion-buttons'],
    ['stars', 'stars-done'], ['paused', 'pause-continue'], ['conn-lost', 'conn-retry'],
    ['cup-podium-settled', 'newgame-btn'], ['intermission', 'newgame-btn']
  ]) {
    await page.goto(`${CONTROLLER}${scenario}&color=2`);
    const action = page.locator('#' + id);
    await expect(action).toBeVisible();
    await expect(action).toHaveCSS('background-color', ink);
    await expect(action).toHaveCSS('color', 'rgb(255, 255, 255)');
    if (id === 'conn-retry') await expect(action).toHaveText('Reconnect');
  }
  await page.goto(`${CONTROLLER}feedback-leaving&color=2`);
  await expect(page.locator('#fb-send')).toBeDisabled();
  await expect(page.locator('#fb-send')).not.toHaveCSS('background-color', ink);
  for (const scenario of ['lobby-host', 'lobby-race']) {
    await page.goto(`${CONTROLLER}${scenario}&color=2`);
    const action = page.locator('#ready-btn');
    await expect(action).toBeVisible();
    await expect(action).toHaveCSS('background-color', ink);
    await expect(action).toHaveCSS('color', 'rgb(255, 255, 255)');
    expect(await action.evaluate(el => getComputedStyle(el, '::before').content)).toBe('none');
    expect(await action.evaluate(el => getComputedStyle(el, '::after').content))
      .toBe(scenario === 'lobby-host' ? '""' : 'none');
  }
});

test('phone race page: waiting on the grid gates Start, and the note clears the tiles', async ({ page }) => {
  // The host's own waiting state: Start needs everyone, so it sits disabled
  // with the floating note explaining why. Only a roster with an unready player
  // produces this — an all-ready one renders a live button and no chip at all.
  await page.setViewportSize({ width: 844, height: 390 });
  await page.goto(`${CONTROLLER}lobby-race-waiting&color=1`);
  await page.waitForSelector('.racelist .mode-opt');
  await expect(page.locator('#ready-btn')).toHaveText('Start race');
  await expect(page.locator('#ready-btn')).toBeDisabled();
  expect(await page.locator('#ready-btn').evaluate(el => getComputedStyle(el, '::before').content)).toBe('none');
  await expect(page.locator('#ready-note')).toHaveText(/Waiting for all players/);
  await expect(page.locator('#pick-summary .track-map:visible')).toHaveCount(4);

  // The note shares the action row with the buttons rather than hanging over
  // them, so it has to clear the grid on its own — and the buttons must not move
  // when it arrives or goes, which is what `margin-inline: auto` buys: an auto
  // margin on EACH side eats all the free space, centring the note in whatever
  // the buttons leave while they stay pinned right.
  const box = async (sel) => page.locator(sel).evaluate((e) => {
    const r = e.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
  });
  const note = await box('#ready-note');
  const gridBottom = await page.evaluate(() => Math.max(
    ...[...document.querySelectorAll('.racelist .mode-opt')].map((e) => e.getBoundingClientRect().bottom)));
  expect(note.top, 'the note must not land on the tiles').toBeGreaterThanOrEqual(gridBottom);
  const btnLeft = await box('#ready-btn');
  expect(note.right, 'the note sits LEFT of the buttons').toBeLessThanOrEqual(btnLeft.left);

  const waiting = { grid: await box('.racelist'), btn: await box('#ready-btn'), back: await box('#lobby-back') };
  await page.goto(`${CONTROLLER}lobby-race&color=1`);
  await page.waitForSelector('.racelist .mode-opt');
  await expect(page.locator('#ready-note')).toBeEmpty();
  expect(await box('.racelist')).toEqual(waiting.grid);
  expect(await box('#ready-btn')).toEqual(waiting.btn);
  expect(await box('#lobby-back')).toEqual(waiting.back);
});

test('both pickers follow the player colour and move a single check with the pick', async ({ page }) => {
  await page.setViewportSize({ width: 568, height: 232 });
  for (const [scenario, tile] of [['lobby-host', '.car-opt'], ['lobby-race', '.mode-opt']]) {
    const borders = [];
    for (const color of [1, 2]) {
      await page.goto(`${CONTROLLER}${scenario}&color=${color}`);
      const first = page.locator(tile).first();
      await first.click();
      const check = first.locator('.pick-check');
      await expect(check).toBeVisible();
      await expect(check).toHaveCSS('box-shadow', 'none');
      const badge = await page.locator('#me-name').evaluate(el => getComputedStyle(el).backgroundColor);
      await expect(check).toHaveCSS('background-color', badge);
      // The circle can survive on its own. Both arms should still read on a small phone.
      const strokes = await check.evaluate(el => ['::before', '::after'].map(part => {
        const stroke = getComputedStyle(el, part);
        if (stroke.content === 'none' || stroke.backgroundColor !== getComputedStyle(el).color) return 0;
        return Math.min(parseFloat(stroke.width), parseFloat(stroke.height)) / el.clientWidth;
      }));
      expect(Math.min(...strokes)).toBeGreaterThan(.1);
      await expect(page.locator('.pick-check:visible')).toHaveCount(1);
      borders.push(await first.evaluate(el => getComputedStyle(el).borderTopColor));
    }
    expect(borders[0]).not.toBe(borders[1]);
  }
});

test('all editable settings match the host badge on the host phone', async ({ page }) => {
  const background = selector => page.locator(selector).evaluate(el => getComputedStyle(el).backgroundColor);
  const fills = new Set();
  for (const color of [0, 1, 2, 3]) {
    for (const scenario of ['settings', 'settings-buttons']) {
      await page.goto(`${CONTROLLER}${scenario}&color=${color}`);
      await expect(page.locator('#settings-card')).toBeVisible();
      const badge = await background('#me-name');
      fills.add(badge);
      const selected = scenario === 'settings' ? '#input-tilt' : '#input-buttons';
      await expect(page.locator(selected)).toHaveCSS('background-color', badge);
      await expect(page.locator('#sound-on')).toHaveCSS('background-color', badge);
      if (scenario === 'settings-buttons') await expect(page.locator('#rate-full')).toHaveCSS('background-color', badge);
    }
  }
  expect(fills.size).toBe(4);
});

test('the portrait prompt keeps the sideways phone and arrow visible with reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto(`${CONTROLLER}playing`);
  await expect(page.locator('#rotate')).toHaveText('Turn your phone sideways');
  for (const part of ['.turn-device', '.turn-cue']) {
    await expect(page.locator(part)).toBeInViewport({ ratio: 1 });
    await expect(page.locator(part)).toHaveCSS('animation-name', 'none');
  }
  const phone = await page.locator('.turn-device').boundingBox();
  expect(phone.width).toBeGreaterThan(phone.height);
  await page.setViewportSize({ width: 568, height: 320 });
  await expect(page.locator('#rotate')).toBeHidden();
});
