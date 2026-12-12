'use strict';
// The trailer file and the studio's recipes name things that live elsewhere: a
// camera in clip.mjs, a track in the catalogue, a set piece in a track's list, a
// song in the music folder. A name that drifted would fail only minutes into a
// render, so it fails here.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('trailer.json names a shipped song and, for every shot, a camera, a catalogue track and a length', async () => {
  const { CAMERAS } = await import('../scripts/trailer/clip.mjs');
  const { TRACKS } = await import('../public/shared/tracks.js');
  const { music, musicFrom, shots } = require('../scripts/trailer/trailer.json');
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'public', 'assets', 'audio', 'music', `${music}.mp3`)), `song ${music}`);
  assert.ok(musicFrom >= 0);
  assert.ok(shots.length > 0);
  assert.equal(new Set(shots.map(({ id }) => id)).size, shots.length, 'shot ids must be unique');
  for (const shot of shots) {
    assert.ok(Object.hasOwn(CAMERAS, shot.camera), `${shot.id}: camera ${shot.camera}`);
    assert.ok(TRACKS[shot.track], `${shot.id}: track ${shot.track}`);
    assert.ok(['racing', 'chain'].includes(shot.scenario), `${shot.id}: scenario ${shot.scenario}`);
    assert.ok(shot.seconds > 0 && shot.warmup >= 0, `${shot.id}: seconds and warmup`);
  }
});

test('a dissolve overlaps the clips it joins and a hard cut does not', () => {
  const { timing, XFADE } = require('../scripts/trailer/cut.js');
  const { starts, total } = timing([{ seconds: 4 }, { seconds: 3 }, { seconds: 2, xfade: 0 }]);
  assert.deepEqual(starts, [0, 4 - XFADE, 7 - XFADE]);
  assert.equal(total, 9 - XFADE);
  assert.equal(timing([{ seconds: 4 }, { seconds: 3 }], 0).total, 7);
});

test('a random batch is ten clips on the picked cups\' tracks, of the picked moments, each with a camera and a moment it can film', async () => {
  const { randomRecipes, BATCH_SIZE, MOMENTS } = await import('../scripts/trailer/studio.mjs');
  const { CAMERAS } = await import('../scripts/trailer/clip.mjs');
  const { landmarks } = await import('../scripts/artwork-studio.mjs');
  const { TRACKS, CUPS } = await import('../public/shared/tracks.js');
  const mixes = [[], ...Object.keys(MOMENTS).map((kind) => [kind]), ['monster', 'launch']];
  for (let run = 0; run < 2 * mixes.length; run++) {
    const cups = run < mixes.length ? [] : [CUPS[run % CUPS.length].id];
    const kinds = mixes[run % mixes.length];
    const batch = randomRecipes(cups, kinds);
    assert.equal(batch.length, BATCH_SIZE);
    const tracks = batch.map(({ track }) => track);
    if (!cups.length) assert.equal(new Set(tracks).size, BATCH_SIZE);
    // A cup's batch is on that cup's tracks, every one of them.
    else assert.deepEqual(new Set(tracks), new Set(CUPS.find(({ id }) => id === cups[0]).tracks));
    if (kinds.length) assert.deepEqual(new Set(batch.map(({ moment }) => moment)), new Set(kinds));
    for (const r of batch) {
      assert.ok(TRACKS[r.track] && Object.hasOwn(CAMERAS, r.camera), r.id);
      if (r.landmark) assert.ok(landmarks[r.track].map((piece) => `set-${piece}`).includes(r.landmark), r.id);
      if (['rocket', 'impact', 'monster'].includes(r.moment)) assert.ok(r.item && r.at == null, r.id);
      // A moment found at the first player's car opens where that car is in the picture.
      if (r.moment !== 'launch' && r.moment !== 'race') assert.ok(!CAMERAS[r.camera].cam, `${r.id} opens on ${r.camera}`);
    }
  }
});
