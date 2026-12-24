const { test, expect } = require('./helpers');

test('sound gallery switches scenes, shares intensity and remembers effect picks', async ({ page }) => {
  await page.goto('/gallery-sounds.html');
  const lobby = page.locator('[data-cue="scene_lobby"] .sound-play');
  await lobby.last().click();
  await expect(page.locator('#scene-status')).toContainText('New Friendly');
  await lobby.first().click();
  await expect(page.locator('#scene-status')).toContainText('No music');
  await expect(lobby.last()).not.toHaveClass(/playing/);
  await page.keyboard.press('Escape');
  await expect(page.locator('.sound-play.playing')).toHaveCount(0);

  const drift = page.locator('[data-cue="drift"]');
  await drift.locator('.sound-play').first().click();
  await drift.locator('input').first().fill('75');
  await drift.locator('.sound-play').last().click();
  await expect(drift.locator('input').last()).toHaveValue('75');
  await expect(drift.locator('.playing')).toHaveCount(1);
  await page.locator('#stop-sounds').click();
  await expect(drift.locator('.playing')).toHaveCount(0);

  const pick = page.locator('[data-cue="join"] .sound-star').last();
  await pick.click();
  await page.reload();
  await expect(pick).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#clear-picks').click();
  await expect(pick).toHaveAttribute('aria-pressed', 'false');
});

test('cup preview coalesces rapid changes and waits for the outgoing song to end', async ({ page }) => {
  await page.addInitScript(() => {
    const active = new Set();
    const create = AudioContext.prototype.createMediaElementSource;
    AudioContext.prototype.createMediaElementSource = function (el) {
      el.addEventListener('playing', () => {
        active.add(el);
        document.body.dataset.voices = String(active.size);
      });
      el.addEventListener('emptied', () => {
        active.delete(el);
        document.body.dataset.voices = String(active.size);
      });
      return create.call(this, el);
    };
  });
  const songs = [];
  page.on('request', request => {
    if (request.url().includes('/assets/audio/music/')) {
      const file = request.url().split('/').pop();
      if (songs.at(-1) !== file) songs.push(file);
    }
  });
  await page.goto('/gallery-sounds.html');
  const cups = page.locator('#cup-buttons button');
  const status = page.locator('#cup-status');
  await cups.first().click();
  await expect(status).toContainText('Arroz Con Pollo', { timeout: 10000 });
  const browse = (last) => cups.evaluateAll((buttons, end) => {
    for (let i = 0; i < 50; i++) buttons[i % buttons.length].click();
    buttons[end].click();
  }, last);
  await browse(0);
  await expect(status).toContainText('Arroz Con Pollo');
  await browse(1);
  await expect(status).toContainText('New Friendly', { timeout: 10000 });
  const body = page.locator('body');
  await expect(body).toHaveAttribute('data-voices', '2');
  await browse(3);
  await expect(status).toContainText('Surf Shimmy', { timeout: 10000 });
  await expect(body).toHaveAttribute('data-voices', '2');
  expect(songs).toEqual(['arroz_con_pollo.mp3', 'new_friendly.mp3', 'surf_shimmy.mp3']);
  await browse(4);
  await page.keyboard.press('Escape');
  await expect(status).toBeEmpty();
  await expect(body).toHaveAttribute('data-voices', '0');
  await expect(page.locator('#cup-buttons [aria-pressed=true]')).toHaveCount(0);
});

test('returning to the current cup cancels a late stream without restarting the song', async ({ page }) => {
  let resume;
  const gate = new Promise(resolve => { resume = resolve; });
  await page.route('**/new_friendly.mp3', async route => {
    await gate;
    await route.continue();
  });
  await page.addInitScript(() => {
    const connect = AudioContext.prototype.createMediaElementSource;
    window.tracksPlayed = [];
    AudioContext.prototype.createMediaElementSource = function (el) {
      el.addEventListener('playing', () => window.tracksPlayed.push(el.src));
      return connect.call(this, el);
    };
  });
  await page.goto('/gallery-sounds.html');
  const cups = page.locator('#cup-buttons button');
  const status = page.locator('#cup-status');
  await cups.first().click();
  await expect(status).toContainText('Arroz Con Pollo', { timeout: 10000 });
  const request = page.waitForRequest('**/new_friendly.mp3');
  await cups.nth(1).click();
  await request;
  await cups.first().click();
  resume();
  await expect(status).toContainText('Arroz Con Pollo');
  // Wait through a complete settle window for a stale selection to surface.
  await page.waitForTimeout(1250);
  expect(await page.evaluate(() => window.tracksPlayed)).toHaveLength(1);
});

test('active badges follow the shipped mix independently of votes and playback', async ({ page }) => {
  await page.goto('/gallery-sounds.html');
  const cards = page.locator('.sound-card');
  await expect(cards.first()).toBeVisible();
  await expect(page.locator('.sound-active')).toHaveCount(await cards.count());
  for (const [cue, label] of Object.entries({
    scene_lobby: 'Cup music', scene_items: 'Bubble & ticks', scene_results: 'Victory flourish',
    drift: 'tread', join: 'two notes up', monster_inflate: 'turbo spool'
  })) {
    await expect(page.locator(`[data-cue="${cue}"] .sound-active`)).toContainText(label);
  }
  await page.locator('[data-cue="scene_lobby"] .sound-star').first().click();
  await expect(page.locator('#scenes .sound-local')).toHaveCount(0);
  const drift = page.locator('[data-cue="drift"]');
  await drift.locator('.sound-star').first().click();
  await page.reload();
  await drift.locator('.sound-play').last().click();
  await page.keyboard.press('Escape');
  await expect(drift.locator('.sound-local .sound-badge')).toHaveText('This browser');
  await expect(drift.locator('.sound-active .sound-badge')).toHaveText('Active');
  await page.locator('#clear-picks').click();
  await expect(drift.locator('.sound-local')).toHaveCount(0);
  await expect(drift.locator('.sound-active')).toContainText('tread');
  await page.setViewportSize({ width: 320, height: 720 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test('strip sliders cover zero to full gameplay contact', async ({ page }) => {
  await page.goto('/gallery-sounds.html');
  const levels = await page.evaluate(async () => {
    const { CUES } = await import('/display/audio/cues.js');
    const result = {};
    for (const cue of CUES.filter(c => c.id === 'sand' || c.id.startsWith('sand_'))) {
      const values = [];
      cue.variants[0].start = () => ({ set: value => values.push(value), stop() {} });
      const row = document.querySelector(`[data-cue="${cue.id}"]`);
      row.querySelector('.sound-play').click();
      const slider = row.querySelector('input');
      for (const value of ['50', '0']) {
        slider.value = value;
        slider.dispatchEvent(new Event('input'));
      }
      result[cue.id] = values;
    }
    return result;
  });
  expect(Object.keys(levels)).toHaveLength(5);
  for (const values of Object.values(levels)) expect(values).toEqual([0.2, 0.1, 0]);
});
