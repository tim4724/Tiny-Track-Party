const { test, expect } = require('./helpers');

// Use the gallery's origin with a private audio context so these tests can
// suspend the device clock and control the eligible songs independently.
test.beforeEach(async ({ page }) => {
  await page.goto('/gallery-sounds.html');
  await page.evaluate(async () => {
    const { lobbyMusic } = await import('/display/audio/lobbyMusic.js');
    const ctx = new AudioContext();
    const master = ctx.createGain();
    master.gain.value = 0;
    master.connect(ctx.destination);
    const player = lobbyMusic(ctx, master, text => { document.title = text; });
    window.testMusic = { player, ctx };
  });
});

test('a late stream cannot start the newly selected race song in the same cup', async ({ page }) => {
  let resume;
  const gate = new Promise(resolve => { resume = resolve; });
  await page.route('**/arroz_con_pollo.mp3', async route => {
    await gate;
    await route.continue();
  });
  const request = page.waitForRequest('**/arroz_con_pollo.mp3');
  await page.evaluate(() => {
    const m = window.testMusic;
    m.cup = { name: 'Beach', tracks: ['cove', 'tidepool'] };
    m.player.select(m.cup, 'tidepool');
  });
  await request;
  await page.evaluate(() => {
    const m = window.testMusic;
    m.player.select(m.cup, 'cove');
  });
  resume();
  await expect(page).toHaveTitle(/Island Meet and Greet/, { timeout: 10000 });
});

test('a failed lobby stream falls back once per eligible song', async ({ page }) => {
  const tried = [];
  await page.route('**/assets/audio/music/*.mp3', async route => {
    tried.push(route.request().url());
    await route.abort();
  });
  await page.evaluate(() => window.testMusic.player.select({ name: 'Beach', tracks: ['cove', 'tidepool'] }));
  await expect(page).toHaveTitle(/Could not play Beach/, { timeout: 10000 });
  expect(new Set(tried).size).toBe(2);
  expect(tried).toHaveLength(2);
});

test('a queued cup waits for audio time even if a fade is suspended', async ({ page }) => {
  const select = id => page.evaluate(track => {
    window.testMusic.player.select({ name: track, tracks: [track] });
  }, id);
  await select('cove');
  await expect(page).toHaveTitle(/Arroz Con Pollo/);
  await select('flurry');
  await expect(page).toHaveTitle(/New Friendly/);
  await page.evaluate(() => window.testMusic.ctx.suspend());
  await select('gulch');
  // The wall clock has passed the end of the fade. The audio clock has not.
  await page.waitForTimeout(2250);
  await expect(page).toHaveTitle(/New Friendly/);
  await page.evaluate(() => window.testMusic.ctx.resume());
  await expect(page).toHaveTitle(/Surf Shimmy/, { timeout: 10000 });
});

test('the next lobby song fades in over the end of the last', async ({ page }) => {
  await page.evaluate(async () => {
    const { TRACK_MUSIC } = await import('/display/audio/musicCatalogue.js');
    for (const id of ['cove', 'tidepool']) TRACK_MUSIC[id].duration = 7;
    window.titles = [];
    new MutationObserver(() => window.titles.push(document.title))
      .observe(document.querySelector('title'), { childList: true });
    window.testMusic.player.select({ name: 'Beach', tracks: ['cove', 'tidepool'] });
  });
  await page.waitForFunction(() => window.titles.filter(t => t.includes('·')).length === 2, null, { timeout: 10000 });
  const [first, second] = await page.evaluate(() => window.titles.filter(t => t.includes('·')));
  expect(second).not.toBe(first);
});

// A RaceAudio of its own, unlocked, with every source start noted as
// {length, when, offset} in window.starts.
const raceAudio = (page) => page.evaluate(async () => {
  const { RaceAudio } = await import('/display/Audio.js');
  const audio = window.raceAudio = new RaceAudio();
  audio.resume();
  while (!audio.ready) await new Promise(resolve => setTimeout(resolve, 20));
  window.song = { file: '/assets/audio/music/surf_shimmy.mp3' };
  window.starts = [];
  const { start } = AudioBufferSourceNode.prototype;
  AudioBufferSourceNode.prototype.start = function (when, offset) {
    if (this.buffer.duration > 5) window.starts.push({ length: this.buffer.duration, when, offset });
    return start.call(this, when, offset);
  };
});

test('a paused race song goes on from where it stopped', async ({ page }) => {
  await raceAudio(page);
  await page.evaluate(() => {
    window.raceAudio.apply([{ music: 'start', song: window.song, level: 0 }]);
    window.raceAudio.apply([{ music: 'pause' }]);   // still loading
  });
  await page.waitForFunction(() => window.raceAudio._music._whole);
  const starts = await page.evaluate(async () => {
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    const whilePaused = window.starts.length;
    window.raceAudio.apply([{ music: 'resume' }]);
    await wait(400);
    window.raceAudio.apply([{ music: 'pause' }]);
    await wait(400);
    window.raceAudio.apply([{ music: 'resume' }]);
    await wait(50);
    return [whilePaused, ...window.starts.map(s => s.offset)];
  });
  expect(starts).toHaveLength(3);
  expect(starts[0]).toBe(0);
  expect(starts[1]).toBeCloseTo(0);
  expect(starts[2]).toBeGreaterThan(0.2);
  expect(starts[2]).toBeLessThan(0.7);
});

// Songs send their first 300 KB, and the rest on window.sendRest().
const holdRest = (page) => page.evaluate(() => {
  const { fetch } = window;
  const gate = new Promise(resolve => { window.sendRest = resolve; });
  window.fetch = async (url, init) => {
    if (!String(url).includes('/music/')) return fetch(url, init);
    const bytes = new Uint8Array(await (await fetch(url, init)).arrayBuffer());
    return new Response(new ReadableStream({
      async start(body) {
        body.enqueue(bytes.slice(0, 300000));
        await gate;
        body.enqueue(bytes.slice(300000));
        body.close();
      }
    }));
  };
});

test('a song starts from its head and the whole takes over in place', async ({ page }) => {
  await holdRest(page);
  await raceAudio(page);
  await page.evaluate(() => window.raceAudio.apply([{ music: 'start', song: window.song, level: 0 }]));
  await page.waitForFunction(() => window.starts.length === 1);
  await page.evaluate(() => window.sendRest());
  await page.waitForFunction(() => window.starts.length === 2);
  const [head, whole] = await page.evaluate(() => window.starts);
  expect(head.length).toBeLessThan(30);
  expect(whole.length).toBeGreaterThan(100);
  expect(whole.when - whole.offset).toBeCloseTo(head.when - head.offset, 6);
});

test('a song whose head runs out goes on from there', async ({ page }) => {
  await holdRest(page);
  await raceAudio(page);
  await page.evaluate(() => window.raceAudio.apply([{ music: 'start', song: window.song, level: 0 }]));
  await page.waitForFunction(() => window.starts.length === 1);
  await page.evaluate(async () => {
    const audio = window.raceAudio;
    audio.apply([{ music: 'pause' }]);
    audio._music._at = window.starts[0].length - 0.2;   // almost at its end
    audio.apply([{ music: 'resume' }]);
    await new Promise(resolve => setTimeout(resolve, 1000));
    window.sendRest();
  });
  await page.waitForFunction(() => window.starts.length === 3);
  const [head, , whole] = await page.evaluate(() => window.starts);
  expect(whole.length).toBeGreaterThan(100);
  expect(whole.offset).toBeCloseTo(head.length, 3);
});

test('a song that fails to decode is replaced', async ({ page }) => {
  await page.evaluate(() => {
    const { decodeAudioData } = BaseAudioContext.prototype;
    window.failures = 0;
    BaseAudioContext.prototype.decodeAudioData = async function (data) {
      if (data.byteLength > 300000 && window.failures-- > 0) throw new Error('no memory');
      return decodeAudioData.call(this, data);
    };
  });
  await raceAudio(page);
  await page.evaluate(() => { window.failures = 1; window.raceAudio.preloadSong(window.song.file); });
  await page.waitForFunction(() => window.failures < 1 && !window.raceAudio._nextSong);
  await page.evaluate(() => window.raceAudio.apply([{ music: 'start', song: window.song, level: 0 }]));
  await page.waitForFunction(() => window.raceAudio._music._whole);

  await page.evaluate(() => {
    window.failures = 1;
    window.testMusic.player.select({ name: 'Beach', tracks: ['cove', 'tidepool'] });
  });
  await page.waitForFunction(() => window.failures < 1);
  const first = await page.title();
  await expect(page).not.toHaveTitle(first, { timeout: 5000 });
  await expect(page).toHaveTitle(/·/);
});

test('a race song is dropped with its race, and asked for again if it failed', async ({ page }) => {
  const url = '**/surf_shimmy.mp3';
  const preload = () => page.evaluate(() => window.raceAudio.preloadSong(window.song.file));
  await raceAudio(page);
  await page.route(url, () => {});   // never answered
  const dropped = page.waitForEvent('requestfailed', r => r.url().includes('surf_shimmy'));
  const asked = page.waitForRequest(url);
  await preload();
  await asked;
  await page.evaluate(() => window.raceAudio.apply([{ music: 'stop' }]));
  expect((await dropped).failure().errorText).toContain('ABORTED');

  await page.unroute(url);
  await page.route(url, route => route.abort(), { times: 1 });
  await preload();
  await page.waitForFunction(() => !window.raceAudio._nextSong);
  await page.evaluate(() => window.raceAudio.apply([{ music: 'start', song: window.song, level: 0 }]));
  await page.waitForFunction(() => window.starts.length > 0);
});
