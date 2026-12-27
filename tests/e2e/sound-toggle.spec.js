// @ts-check
// The display mute: ONE state with two flippers — the TV's corner button and
// the host phone's Sound row — kept in step through the snapshot's
// soundOn. This is the only automated cover for the JS glue on both ends (the
// display's set-sound verdict case, the settings card's Sound row): the C++
// host gate itself is pinned in abi_check, the snapshot schema in wire-compat.
const { test, expect, openDisplay, joinController } = require('./helpers');

test('the host\'s Sound row and the TV\'s mute button flip one state', async ({ page, browser }) => {
  const roomCode = await openDisplay(page);
  const alice = await joinController(browser, roomCode, 'Alice'); // first in → host
  const bob = await joinController(browser, roomCode, 'Bob');
  await expect(page.locator('#players')).toContainText('Bob');

  // A fresh profile boots un-muted, button visible on the lobby (it ships
  // hidden for the welcome board and is revealed from the lobby on).
  await expect(page.locator('#mute-btn')).toBeVisible();
  await expect(page.locator('#mute-btn')).toHaveAttribute('aria-pressed', 'false');

  // Non-host: the TV group shows the live state but is LOCKED — the display
  // would refuse the message anyway.
  await bob.click('#settings-btn');
  await expect(bob.locator('#settings-card')).toBeVisible();
  await expect(bob.locator('#tv-seg')).toHaveClass(/is-locked/);
  await expect(bob.locator('#sound-on')).toBeDisabled();
  await expect(bob.locator('#sound-off')).toBeDisabled();
  await expect(bob.locator('#sound-on')).toHaveAttribute('aria-checked', 'true');
  await bob.click('#settings-done');

  // Host: the TV group is unlocked, its Sound row showing the live state (on).
  await alice.click('#settings-btn');
  await expect(alice.locator('#tv-seg')).not.toHaveClass(/is-locked/);
  await expect(alice.locator('#sound-off')).toBeEnabled();
  await expect(alice.locator('#sound-on')).toHaveAttribute('aria-checked', 'true');

  // Phone → TV: picking Off mutes the display (button flips, device state
  // follows).
  await alice.click('#sound-off');
  await expect(alice.locator('#sound-off')).toHaveAttribute('aria-checked', 'true');
  await expect(alice.locator('#sound-on')).toHaveAttribute('aria-checked', 'false');
  await expect(page.locator('#mute-btn')).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => window.__audio.muted)).toBe(true);

  // TV → phone: the corner button unmutes; the OPEN settings card follows the
  // snapshot echo without being re-opened (refreshSettingsState).
  await page.click('#mute-btn');
  await expect(page.locator('#mute-btn')).toHaveAttribute('aria-pressed', 'false');
  await expect(alice.locator('#sound-on')).toHaveAttribute('aria-checked', 'true');
  expect(await page.evaluate(() => window.__audio.muted)).toBe(false);

  // A tap on the picked choice changes nothing.
  await alice.click('#sound-on');
  await expect(alice.locator('#sound-on')).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('#mute-btn')).toHaveAttribute('aria-pressed', 'false');
});

test('with no pick, the lobby\'s music follows the picture to another cup', async ({ page, browser }) => {
  const { TRACK_MUSIC } = await import('../../public/display/audio/musicCatalogue.js');
  const { CUPS } = await import('../../public/shared/tracks.js');
  const cupOf = (id) => CUPS.find(c => c.tracks.includes(id));
  await page.addInitScript(() => {
    const connect = AudioContext.prototype.createMediaElementSource;
    window.songsPlayed = [];
    AudioContext.prototype.createMediaElementSource = function (el) {
      el.addEventListener('playing', () => window.songsPlayed.push(el.src));
      return connect.call(this, el);
    };
  });
  const code = await openDisplay(page);
  const songCup = async () => {
    const src = await page.evaluate(() => window.songsPlayed.at(-1) || '');
    const track = Object.keys(TRACK_MUSIC).find(id =>
      src.includes(TRACK_MUSIC[id].file.split('/').pop().replace('.mp3', '')));
    return track && cupOf(track).id;
  };
  const pictureLeaves = async (cup) => {
    await page.waitForFunction((tracks) => !tracks.includes(window.__scene.track.id), cup.tracks);
    return cupOf(await page.evaluate(() => window.__scene.track.id)).id;
  };
  const beach = cupOf('cove');

  await expect.poll(songCup, { timeout: 20000 }).toBe('beach');
  // The empty lobby's tour counts frame time, and may first stay in the cup.
  await page.evaluate((tracks) => {
    for (let i = 0; i < 40000 && tracks.includes(window.__track.id); i++) window.__scene.onFrame(0.05);
  }, beach.tracks);
  const toured = await pictureLeaves(beach);
  await expect.poll(songCup, { timeout: 20000 }).toBe(toured);

  // A World Tour's picture leaves the cup its music is from. When the last
  // phone goes, the pick goes with it and the music joins the picture.
  const host = await joinController(browser, code, 'Host');
  await page.waitForFunction(() => window.__net.pick?.trackId);   // the phone's own first pick
  await host.evaluate(() => window.__net.send('select_mode', { mode: 'tour' }));
  await page.waitForFunction(() => window.__net.pick?.mode === 'tour');
  await expect.poll(songCup, { timeout: 20000 }).toBe('beach');
  await page.waitForFunction((tracks) => tracks.includes(window.__scene.track.id), beach.tracks);
  await page.evaluate(() => {   // one lap driven: the picture steps to race 2
    const demo = window.__lobbyDemo;
    demo.leaderLap = () => { delete demo.leaderLap; return 2; };
  });
  const left = await pictureLeaves(beach);
  await host.context().close();
  await page.waitForFunction(() => !window.__net.pick?.trackId);
  await expect.poll(songCup, { timeout: 20000 }).toBe(left);
});

test('lobby streams another circuit and releases it at the start', async ({ page, browser }) => {
  const { startRace, waitForRacing, finishHumans, inResults } = require('./helpers');
  await page.addInitScript(() => {
    const connect = AudioContext.prototype.createMediaElementSource;
    window.lobbyStreams = [];
    AudioContext.prototype.createMediaElementSource = function (element) {
      window.lobbyStreams.push(element);
      return connect.call(this, element);
    };
  });
  const code = await openDisplay(page);
  await expect.poll(() => page.evaluate(() => window.lobbyStreams.some(el =>
    !el.paused && /arroz_con_pollo|spy_groove|beachfront_celebration/.test(el.src))), { timeout: 20000 }).toBe(true);
  const host = await joinController(browser, code, 'Host');
  await host.evaluate(() => {
    for (const cupId of ['backyard', 'canyon', 'beach', 'snow']) {
      window.__net.send('select_mode', { mode: 'cup', cupId });
    }
  });
  await expect.poll(() => page.evaluate(() => window.lobbyStreams.some(el =>
    !el.paused && /new_friendly|glitter_blast|cloud_dancer/.test(el.src))), { timeout: 20000 }).toBe(true);
  await startRace(host, []);
  await waitForRacing(page);
  await expect.poll(() => page.evaluate(() => window.lobbyStreams.every(el =>
    el.paused || el.src.includes('digital_lemonade')))).toBe(true);
  await page.evaluate(() => {
    const audio = window.__audio;
    const perform = audio.apply.bind(audio);
    window.resultsSounds = 0;
    audio.apply = commands => {
      if (commands.some(c => c.cue === 'results')) window.resultsSounds++;
      perform(commands);
    };
  });
  await finishHumans(page);
  await inResults(page);
  expect(await page.evaluate(() => window.resultsSounds)).toBe(1);
});
