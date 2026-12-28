// @ts-check
// The gallery's results previews render through the LIVE board renderer
// (raceOverlays.renderResults) fed by the LIVE ui model (resultsView) — the
// harness supplies only a synthesized standings board and the model decides
// every dressing from there. That is what stops these cards drifting, the way
// the lobby cards once drifted to a screen that no longer existed.
//
// It also puts a shape contract in the harness: the board it synthesizes has to
// keep matching what ttp_ui_standings_live_json emits. A field renamed on the C++ side
// (`series`, `order`, `final`, `gained`, `racePlace`…) would not throw — it
// would quietly answer a PLAINER dressing, so a cup board would silently render
// as a single race. Each case below pins the dressing to something only the
// right board can produce.
//
// A CUP BOARD IS TWO PHASES (see raceOverlays): the race that just ended, then
// the cup table or, on the last race, the podium. Step through the transition rather
// than only inspecting where it lands, because the phases share every element —
// a board stuck on phase 1, or one that skipped straight to phase 2, differs
// from a correct one only in TIME.
const { test, expect, builtImage, expectedTint } = require('./helpers');

// The overlay is painted synchronously once the wasm is up, so waiting for the
// title to be non-empty is enough — no scene boot involved.
async function boardText(page, id) {
  await page.waitForFunction(() => {
    const r = document.getElementById('results');
    const t = document.getElementById('results-title');
    return r && !r.classList.contains('hidden') && t && t.textContent.length > 0;
  }, null, { timeout: 30000 });
  return page.evaluate((sel) => document.getElementById(sel)?.textContent || '', id);
}

// Phase 2 arrives on the model's own racePhaseMs, and the wasm boot can eat most
// of that window on a cold page — so wait for the state, never for a duration.
const settled = (page, title) => page.waitForFunction(
  (t) => document.getElementById('results-title')?.textContent === t, title, { timeout: 30000 });

// Phase 1 cannot be sampled by asking the page later: a cold wasm compile can
// blow the whole race phase before the first assertion round-trips, which is a
// flaky test rather than a real one. So record the board's state IN THE PAGE the
// moment it is first revealed, and assert against that snapshot afterwards.
async function recordFirstPaint(page) {
  await page.addInitScript(() => {
    window.__firstBoard = null;
    window.__boardTitles = [];
    window.__boardLayout = () => [
      '#results-sub', '#results-title', '#results-feature :is(img,.car-model)', '#results-next', '#results-newgame'
    ].map(selector => document.querySelector(selector).offsetTop);
    const grab = () => {
      const r = document.getElementById('results');
      if (!r || r.classList.contains('hidden')) return;
      const title = document.getElementById('results-title').textContent;
      if (window.__boardTitles.at(-1) !== title) window.__boardTitles.push(title);
      if (title === 'Standings' && !window.__heldLayout) {
        window.__nextDuringTally = getComputedStyle(document.getElementById('results-next')).visibility;
        window.__fillDuringTally = !!r.querySelector('.next-race-fill');
        window.__heldLayout = window.__boardLayout();
      }
      if (window.__firstBoard) return;
      window.__firstBoard = {
        title,
        layout: window.__boardLayout(),
        subHidden: document.getElementById('results-sub').classList.contains('hidden'),
        nextHidden: document.getElementById('results-next').classList.contains('hidden'),
        newGameSeen: getComputedStyle(document.getElementById('results-newgame')).visibility === 'visible',
        nextHeld: document.getElementById('results-next').classList.contains('is-held'),
        listBox: JSON.stringify(document.getElementById('results-list').getBoundingClientRect()),
        podium: r.classList.contains('is-podium'),
        rows: [...document.querySelectorAll('#results-list li')].map((li) => li.textContent)
      };
    };
    addEventListener('DOMContentLoaded', () => new MutationObserver(grab)
      .observe(document.body, { attributes: true, childList: true, subtree: true }));
  });
}
const firstBoard = async (page) => {
  await page.waitForFunction(() => window.__firstBoard, null, { timeout: 30000 });
  return page.evaluate(() => window.__firstBoard);
};

async function expectLongWinnerFits(page) {
  const name = page.locator('#results-feature .winner-name');
  await expect(name).toBeVisible();
  const fit = await name.evaluate(async driver => {
    await document.fonts.ready;
    const title = driver.parentElement;
    driver.textContent = 'W'.repeat(16);
    return { text: title.textContent, overflow: title.scrollWidth - title.clientWidth };
  });
  expect(fit.text).toMatch(/ wins!$/);
  expect(fit.overflow).toBeLessThanOrEqual(1);
}

// A short screen used to put the first time or points under the sound and
// fullscreen controls. Keep the lower edge of the original centered 45em table.
async function expectResultsClearOfControls(page) {
  for (const [width, height] of [[568, 240], [667, 300], [844, 390], [1280, 720], [1920, 1080]]) {
    await page.setViewportSize({ width, height });
    const layout = await page.evaluate(() => {
      const box = selector => document.querySelector(selector).getBoundingClientRect();
      const list = box('#results-list');
      const controls = box('#corner-btns');
      const unit = parseFloat(getComputedStyle(document.getElementById('results')).fontSize);
      return {
        gap: list.top - controls.bottom,
        bottomShift: list.bottom - (innerHeight + 45 * unit) / 2,
        controlsHeight: controls.height
      };
    });
    const size = `${width}×${height}`;
    expect(layout.controlsHeight, size).toBeGreaterThan(0);
    expect(layout.gap, size).toBeGreaterThanOrEqual(3.9);
    expect(Math.abs(layout.bottomShift), size).toBeLessThan(1);
  }
}

test('gallery results board: plain finishes plus the joining row, beside the winner', async ({ page }) => {
  await page.goto('/?scenario=results&players=3&track=powder');
  expect(await boardText(page, 'results-title')).toBe('Powder');
  // 3 humans + the CPU fill to the live 8-car field, plus the late joiner
  // riding along underneath.
  expect(await page.locator('#results-list li').count()).toBe(9);
  // The joining row is a DIFFERENT shape, not a racer with empty fields: no
  // time, the "Next race" cell instead.
  await expect(page.locator('#results-list li.is-joining')).toHaveCount(1);
  await expect(page.locator('#results-list li.is-joining .res-time')).toHaveText('Next race');
  const racers = page.locator('#results-list li:not(.is-joining):not(:has(.res-cpu))');
  const fills = await racers.evaluateAll(rows => rows.map(row => getComputedStyle(row).backgroundColor));
  expect(new Set(fills).size).toBe(3);
  expect(fills[0]).toBe(await expectedTint(racers.first(), 'var(--c)', 40));
  await expect(racers.first().locator('.res-name')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(racers.first().locator('.res-time')).toHaveCSS('color', 'rgb(18, 37, 72)');
  await expect(page.locator('#results-list li.is-joining')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  const positions = await page.locator('#results-list li').evaluateAll(async rows => {
    // The staggered entrance rotates and scales each row independently.
    await Promise.all(rows.flatMap(row => row.getAnimations().map(a => a.finished)));
    return rows.map(row => row.getBoundingClientRect().toJSON());
  });
  expect(new Set(positions.map(r => r.left)).size).toBe(1);
  expect(positions.at(-1).bottom).toBeLessThanOrEqual(page.viewportSize().height);
  await expect(page.locator('#results-feature .car-model')).toBeVisible();
  expect(await page.locator('#results-feature').evaluate(e => getComputedStyle(e, '::before').content)).toBe('none');
  await expectLongWinnerFits(page);
  // A single race has ONE phase: it is already what it will be. It STATES only
  // the lap time — there are no cup points anywhere in it — but it still builds
  // the two cells that would carry them, EMPTY, so a race board, a cup table and
  // a podium are all one row width. (Eight, not nine: the joining row says
  // "Next race" and carries nothing else.)
  await expect(page.locator('#results-list li .res-time').first()).toBeVisible();
  await expect(page.locator('#results-list li .res-pts')).toHaveCount(8);
  await expect(page.locator('#results-list li .res-pts')).toHaveText(new Array(8).fill(''));
  await expect(page.locator('#results-sub')).toBeHidden();
  await expect(page.locator('#cup-award')).toBeHidden();
  await expectResultsClearOfControls(page);
});

test('the Race times cards stay on the race result', async ({ page }) => {
  await page.clock.install();
  await page.goto('/?scenario=intermission&players=1&phase=times');
  expect(await boardText(page, 'results-title')).toBe('Race times');
  await page.clock.fastForward('01:00');
  expect(await boardText(page, 'results-title')).toBe('Race times');
});

test('gallery cup intermission: the race board becomes the cup table', async ({ page }) => {
  await recordFirstPaint(page);
  await page.goto('/?scenario=intermission&players=4');

  // Both phases use the same cup line and heading slot.
  const p1 = await firstBoard(page);
  expect(p1.title).toBe('Race times');
  expect(p1.subHidden).toBe(false);
  expect(p1.rows.length).toBe(8);
  // THE RACE PHASE IS THE RACE: a lap time, and no cup number anywhere on the
  // row. The score for the place and the total it lands on are the standings'
  // to state, and the standings get their own beat to state them in.
  // (row.textContent runs the cells together: "1Mia28.4s" — the cup's two cells
  // are BUILT and EMPTY, which is what the width assertion below is about.)
  expect(p1.rows.every((r) => /\d\.\ds/.test(r)), 'every row shows a lap time').toBe(true);
  expect(p1.rows.some((r) => /\+\d/.test(r)), 'no row states a score yet').toBe(false);
  expect(p1.rows.some((r) => / pts?$/.test(r)), 'no row states a cup total yet').toBe(false);
  // The next-up footer belongs to the standings; announcing the next circuit
  // over the finishing order would step on the result being read. But it is
  // HELD, not removed — its box stays reserved so its arrival in phase 2 cannot
  // shove the title, the list and the button up by its own height. Those three
  // are not what the FLIP animates, so they would jump while the rows slid.
  expect(p1.nextHeld).toBe(true);
  expect(p1.nextHidden).toBe(false);

  // PHASE 2 — the cup table. "Standings" is only reachable with a series.
  await settled(page, 'Standings');
  await expect(page.locator('#cup-award')).toBeHidden();
  await expect(page.locator('#results-feature .track-model')).toHaveAttribute('src', builtImage('pit-pass/tracks/driftwood.webp'));
  await expect(page.locator('#results-list li .res-pts').first()).toHaveText(/\d+ pts/);
  // NEITHER RACE NUMBER SURVIVES ONTO THE CUP TABLE, and they leave by different
  // routes. The lap time went at the CUT — the standings phase never states one,
  // so its cell has stood empty since — while the gain is spent at settle,
  // because it was still owed up to the last point and would otherwise rest on
  // "+0", reading as "scored nothing" for the rest of the intermission.
  //
  // BOTH CELLS ARE STILL THERE either way, which is the layout invariant this
  // board lives by: empty, or faded, but never removed. Hence the counts.
  await expect(page.locator('#results-list li .res-time')).toHaveCount(8);
  await expect(page.locator('#results-list li .res-time')).toHaveText(['', '', '', '', '', '', '', '']);
  await expect(page.locator('#results-list li .res-gain.is-spent')).toHaveCount(8);
  // The caption arrives with the miniature. Only the button fill waits
  // for the points, and the label stays centered throughout.
  expect(await page.evaluate(() => window.__nextDuringTally)).toBe('visible');
  expect(await page.evaluate(() => window.__fillDuringTally)).toBe(false);
  await expect(page.locator('#results-next')).toHaveText('Next up: Driftwood');
  await expect(page.locator('#results-next')).toBeVisible();
  expect(await page.evaluate(() => window.__heldLayout)).toEqual(p1.layout);
  expect(await page.evaluate(() => window.__boardLayout())).toEqual(p1.layout);
  const button = page.locator('#results-newgame');
  await expect(button).toHaveText('Next race');
  await expect(button).toHaveAccessibleName('Next race');
  const fill = button.locator('.next-race-fill');
  await expect(fill).toBeVisible();
  await expect(button).toHaveCSS('background-color', 'rgb(18, 37, 72)');
  await expect(button).toHaveCSS('color', 'rgb(255, 255, 255)');
  await expect(fill).toHaveCSS('background-color', 'rgb(86, 109, 134)');
  const placement = await button.evaluate(el => {
    const range = document.createRange();
    range.selectNodeContents(el.firstChild);
    const text = range.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    const fill = el.querySelector('.next-race-fill');
    const bar = fill.getBoundingClientRect();
    return { offset: (text.left + text.right - box.left - box.right) / 2,
      left: bar.left - box.left, origin: getComputedStyle(fill).transformOrigin,
      height: bar.height / box.height };
  });
  expect(Math.abs(placement.offset)).toBeLessThan(1);
  expect(Math.abs(placement.left)).toBeLessThan(1);
  expect(placement.height).toBeCloseTo(1, 2);
  // The chain test checks growth on a controlled clock. This standalone
  // board may already have reached its final frame on a slow machine.
  expect(placement.origin).toMatch(/^0px /);
  // Every racer is still on the board — the phases re-order the SAME rows.
  await expect(page.locator('#results-list li')).toHaveCount(8);
  // AND THE BOARD NEVER RESIZED. The two phases lay out the same cells at the
  // same widths — a beat with nothing to say in a cell leaves it EMPTY rather
  // than leaving it out, so the row is one size throughout. This is the
  // assertion that catches a cell being dropped: the first cut swapped the
  // trailing cell outright and the list jumped 48px sideways and grew 130px.
  const listBox = await page.evaluate(
    () => JSON.stringify(document.getElementById('results-list').getBoundingClientRect()));
  expect(listBox).toBe(p1.listBox);
  await expectResultsClearOfControls(page);
});

test('CPU podium steps keep their neutral blue-grey fill', async ({ page }) => {
  await page.goto('/?scenario=podium&players=1&track=tidepool&seed=1');
  await expect(page.locator('#results')).toHaveClass(/is-podium/, { timeout: 30000 });
  const steps = page.locator('#results-list li[class*="is-medal-"]:has(.res-cpu)');
  await expect(steps).toHaveCount(2);
  const neutral = await expectedTint(steps.first(), '#8499b4', 26);
  await expect(steps.first()).toHaveCSS('background-color', neutral);
  await expect(steps.last()).toHaveCSS('background-color', neutral);
});

test('gallery cup podium: the last race goes straight to the winner with final scores', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await recordFirstPaint(page);
  await page.goto('/?scenario=podium&players=4&track=powder&place=2');
  // A podium opens on its race like any other cup board; only phase 2 celebrates.
  const p1 = await firstBoard(page);
  expect(p1.title).toBe('Race times');
  expect(p1.subHidden).toBe(false);
  expect(p1.podium).toBe(false);
  expect(p1.newGameSeen).toBe(false);   // not before the winner
  expect(p1.rows.every(row => /\+\d+ pts?/.test(row))).toBe(true);

  // The champion header needs series.final — the flag the harness has to spell right.
  await page.waitForFunction(
    () => /champion$/.test(document.getElementById('results-title')?.textContent || ''),
    null, { timeout: 30000 });
  await expect(page.locator('#results')).toHaveClass(/is-podium/);
  await expect(page.locator('#results-title')).toHaveText('Snow Cup champion');
  await expect(page.locator('.is-medal-1 .res-cpu')).toHaveCount(1);
  await expect(page.locator('#results .trophy, #results .starrow')).toHaveCount(0);
  expect(await page.evaluate(() => window.__boardTitles)).toEqual(['Race times', expect.stringMatching(/champion$/)]);
  await expect(page.locator('#results-list .res-pts')).toHaveText(Array(8).fill(/^\d+ pts?$/));
  await expect(page.locator('#results-list .res-gain')).toHaveCount(0);
  const piece = page.locator('#results-confetti i').first();
  await expect(piece).toHaveCSS('animation-iteration-count', 'infinite');
  const start = await piece.evaluate(e => getComputedStyle(e).transform);
  // Check in the browser. Under software rendering, a single round trip
  // resolving the locator can take longer than the entire poll budget.
  await expect(piece).not.toHaveCSS('transform', start, { timeout: 30000 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(piece).toHaveCSS('animation-name', 'none');
  const centre = await page.locator('#results-feature').evaluate(el => {
    const box = el.getBoundingClientRect();
    return { offset: Math.abs(box.left + box.right - innerWidth), trophy: getComputedStyle(el, '::before').content };
  });
  expect(centre.offset).toBeLessThan(1);
  expect(centre.trophy).toBe('none');
  expect(await page.locator('#results-list [class*="is-medal-"]').evaluateAll(steps =>
    steps.map(step => getComputedStyle(step, '::after').content))).toEqual(['none', 'none', 'none']);
  // The WHOLE field stands on the podium board. The old shape lifted the top
  // three onto steps and started the list at index 3 of the raw order, which
  // dropped a racer off both whenever a joining row sat in the first three.
  await expect(page.locator('#results-list li')).toHaveCount(8);
  // The cup's top three are medalled in place, champion first.
  await expect(page.locator('#results-list li.is-medal-1')).toHaveCount(1);
  await expect(page.locator('#results-list li').first()).toHaveClass(/is-medal-1/);
  await expect(page.locator('#results-list li.is-medal-2')).toHaveCount(1);
  await expect(page.locator('#results-list li.is-medal-3')).toHaveCount(1);
  // The step inherits the player's colour, while rank, name and score stay navy.
  const palette = await page.locator('#results-list').evaluate(list => {
    const winner = list.querySelector('.is-medal-1');
    const runnerUp = list.querySelector('.is-medal-2');
    // The CPU champion stays neutral. Compare the two human steps.
    const third = list.querySelector('.is-medal-3');
    const original = runnerUp.style.getPropertyValue('--c');
    const before = getComputedStyle(runnerUp).backgroundColor;
    runnerUp.style.setProperty('--c', third.style.getPropertyValue('--c'));
    const after = getComputedStyle(runnerUp).backgroundColor;
    runnerUp.style.setProperty('--c', original);
    return { before, after, comparison: getComputedStyle(third).backgroundColor,
      rank: getComputedStyle(winner, '::before').color };
  });
  expect(palette.after).toEqual(palette.comparison);
  expect(palette.after).not.toEqual(palette.before);
  expect(palette.rank).toBe('rgb(18, 37, 72)');
  await expect(page.locator('.is-medal-1 .res-name')).toHaveCSS('color', palette.rank);
  await expect(page.locator('.is-medal-1 .res-pts')).toHaveCSS('color', palette.rank);
  // A finished cup queues nothing.
  const [first, second, third] = await page.evaluate(() => [1, 2, 3].map(n =>
    document.querySelector('.is-medal-' + n).getBoundingClientRect().toJSON()));
  expect(second.right).toBeLessThanOrEqual(first.left);
  expect(first.right).toBeLessThanOrEqual(third.left);
  expect(first.top).toBeLessThan(second.top);
  expect(second.top).toBeLessThan(third.top);
  await expect(page.locator('#results-list [class*="is-medal-"] .car-model')).toHaveCount(3);
  await expectLongWinnerFits(page);
  await expect(page.locator('#results-next')).toBeHidden();
  await expect(page.locator('#results-newgame')).toBeVisible();
  await expect(page.locator('#results-newgame')).toHaveText('New game');
  await expect(page.locator('.next-race-fill')).toHaveCount(0);
});
