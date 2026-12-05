'use strict';
// What counts as having played a cup (public/controller/raceStats.js played()),
// the gate on the feedback asked as a phone leaves (feedback.js askOnLeaving).
// A late joiner is shown the cup's final board without having had a car in it,
// and must not be asked about a race it only watched.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ME = 1;
const board = (meInIt) => ({
  over: true, series: { raceIndex: 0 },
  order: [1, 2, 3].map((p) => ({ playerId: meInIt && p === 2 ? ME : 100 + p, finished: true, racePlace: p, time: 30 + p })),
});

test('a race this phone only watched is no reason to ask; one it had a car in is', async () => {
  const stats = await import(pathToFileURL(path.join(__dirname, '../public/controller/raceStats.js')).href);
  const opts = { meId: ME, trackId: 'cove', carOf: () => 'Carve' };

  stats.resetRaceStats();
  stats.noteRace(board(false), opts);
  assert.equal(stats.played(), false);

  stats.resetRaceStats();
  stats.noteRace(board(true), opts);
  assert.equal(stats.played(), true);
});
