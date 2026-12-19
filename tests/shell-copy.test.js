'use strict';
// The model emits keys and every shell owns its English (ttp_ui.h), so the same
// sentence is written three times: beside its element on the web, in Copy.kt and
// in Copy.swift. This holds the three together.
//
// A value inside a string is compared as {}, whatever each language writes there:
// `Race ${c.race} of ${c.of}` is "Race {} of {}". Comments do not count.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const COPY = [
  'shells/androidtv/app/src/main/kotlin/games/paperballoon/tinytrack/Copy.kt',
  'shells/tvos/TinyTrackParty/App/Copy.swift'
];

const STRINGS = {
  'public/display/index.html': [
    'Scan with your phone', 'Loading…', 'Paused', 'Continue', 'New game', 'New Game',
    'Reconnect', 'Licenses', 'Privacy', 'Imprint'
  ],
  'public/display/lobbySeats.js': [
    'Cups', 'Open', 'Host', 'Ready', 'Choosing car', 'World Tour', 'Random', 'Endless Run',
    '1 race', '{} races'
  ],
  'public/shared/trackPicker.js': ['{}/{}'],
  'public/shared/format.js': ['pt', 'pts'],
  'public/display/racePanels.js': ['Racer', 'Players', '–'],
  'public/display/Stage.js': ['Lap {}/{}', 'FINISHED'],
  'public/display/Net.js': ['Scan to rejoin'],
  'public/display/main.js': ['Reconnecting…', 'Disconnected', 'Attempt {} of {}'],
  'public/display/raceOverlays.js': [
    'GO', 'Race {} of {}', 'Final race', 'Race {}', ' · ',
    '{} CHAMPS!', 'Standings', 'Race times', '{} · Race {}', '{} · Race {} of {}',
    'Next race', ' wins!', 'Next up: ', '+{}', 'DNF', 'CPU'
  ],
  'public/display/display.css': ['GO!', '+']
};

const cache = new Map();
function has(file, text) {
  if (!cache.has(file)) {
    const src = fs.readFileSync(path.join(ROOT, file), 'utf8')
      .replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->/g, '')
      .replace(/(^|\s)\/\/.*$/gm, '');
    const value = {
      '.js': /\$\{[^}]*\}/g,
      '.kt': /\$\{[^}]*\}|\$\w+/g,
      '.swift': /\\\((?:[^()]|\([^()]*\))*\)/g
    }[path.extname(file)];
    // Both forms: a plural lives inside the value it belongs to.
    cache.set(file, value ? src + src.replace(value, '{}') : src);
  }
  const literal = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`["'\`>]${literal}["'\`<]`).test(cache.get(file));
}

test('every display string is the same on the web, Android TV and Apple TV', () => {
  for (const [web, strings] of Object.entries(STRINGS)) {
    for (const text of strings) {
      assert.ok(has(web, text), `${web} no longer says "${text}": update this list and both shells`);
      for (const shell of COPY) assert.ok(has(shell, text), `${shell} does not say "${text}"`);
    }
  }
});

// What the Toy Box screens said.
test('the strings Pit Pass replaced are gone', () => {
  for (const shell of COPY) {
    for (const text of ['Scan the code with your phone!', 'Next race ▸', 'Results']) {
      assert.ok(!has(shell, text), `${shell} still says "${text}"`);
    }
  }
});

test('the strings only an unported screen draws are gone', { skip: 'switched on by the port\'s closing slice' }, () => {
  for (const shell of COPY) {
    for (const text of [' · starting in ', 'Cups ★ {}/{}']) {
      assert.ok(!has(shell, text), `${shell} still says "${text}"`);
    }
  }
});
