'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

test('artwork gaps favor unseen combinations of track, split layout and angle', async () => {
  const { gapRecipes, RANDOM_BATCH_SIZE } = await import('../scripts/artwork-studio.mjs');
  const { TRACK_LIST } = await import('../public/shared/tracks.js');
  const offsets = ['trackside', 'head-on', 'rear', 'raised'];
  const views = (players) => players === 1 ? ['lobby', ...offsets] : ['chase'];
  const playerLayouts = [1, 2, 4];
  const captured = TRACK_LIST.flatMap(({ id: track }) => playerLayouts.flatMap((players) =>
    views(players).map((camera) => ({ framing: { track, players, camera } }))));

  // With every other combination captured, the unfamiliar track gets first pick.
  const missingTrack = 'cove';
  const withoutTrack = captured.filter(({ framing }) => framing.track !== missingTrack);
  assert.equal(gapRecipes([], withoutTrack)[0].framing.track, missingTrack);

  const key = ({ framing: { track, players, camera } }) => `${track}/${players}/${camera}`;
  const withoutLayoutOrAngle = captured.filter(({ framing }) => framing.players !== 2 && framing.camera !== 'raised');
  const existing = new Set(withoutLayoutOrAngle.map(key));
  const next = gapRecipes([], withoutLayoutOrAngle).slice(0, RANDOM_BATCH_SIZE);
  assert.equal(next.length, RANDOM_BATCH_SIZE);
  assert.equal(new Set(next.map(({ framing }) => framing.track)).size, RANDOM_BATCH_SIZE);
  assert.ok(next.every((recipe) => !existing.has(key(recipe))));
  assert.ok(next.every(({ framing }) => playerLayouts.includes(framing.players)));
  assert.ok(next.every(({ framing }) => framing.players === 1 || framing.camera === 'chase'));
  assert.ok(next.some(({ framing }) => framing.players === 2));
  assert.ok(next.some(({ framing }) => framing.camera === 'raised'));
});

test('artwork batches skip three-player frames and non-chase split cameras', async () => {
  const { hasSupportedFraming } = await import('../scripts/artwork-studio.mjs');
  assert.ok(hasSupportedFraming({ framing: { players: 1, camera: 'raised' } }));
  for (const players of [2, 4]) {
    assert.ok(hasSupportedFraming({ framing: { players, camera: 'chase' } }));
    assert.equal(hasSupportedFraming({ framing: { players, camera: 'raised' } }), false);
  }
  assert.ok(hasSupportedFraming({ subtitle: 'Skysnake · Two-player split screen' }));
  assert.equal(hasSupportedFraming({ subtitle: 'Skysnake · Two-player split screen · Low trackside' }), false);
  assert.equal(hasSupportedFraming({ subtitle: 'Skysnake · Three-player split screen' }), false);
});
