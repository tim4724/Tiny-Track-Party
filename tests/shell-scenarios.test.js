'use strict';
// Every captured gallery card is a case in both TV harnesses, or is listed in
// that shell's scenarios-pending.json. A harness answers `unsupported` to an id
// it has no case for, and the capture then skips the card without failing, so a
// card only the web can show looks like a screen the TV does not have.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const url = require('node:url');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

// The ids the stand-up switch answers with a screen. A label whose body only
// says the platform has no such screen is not one.
const SHELLS = {
  androidtv: {
    harness: 'shells/androidtv/app/src/main/kotlin/games/paperballoon/tinytrack/Scenarios.kt',
    from: 'private fun apply(id: String', to: '\n            else -> return null',
    label: /^ {12}((?:"[^"]+",?\s*)+)->(?! return null)/gm
  },
  tvos: {
    harness: 'shells/tvos/TinyTrackParty/Harness/Scenarios.swift',
    from: '\n        switch id {', to: '\n        default:',
    label: /^ {8}case ((?:"[^"]+",?\s*)+):(?!\s*return false)/gm
  }
};

for (const [shell, { harness, from, to, label }] of Object.entries(SHELLS)) {
  test(`${shell}: every captured card has a case or is pending`, async () => {
    const { CAPTURED_SCENARIOS } = await import(
      url.pathToFileURL(path.join(ROOT, 'public/shared/galleryScenarios.js')).href);
    const src = read(harness);
    const start = src.indexOf(from);
    const end = src.indexOf(to, start);
    assert.ok(start > 0 && end > start, `${harness}: the scenario switch has moved`);
    const body = src.slice(start, end).replace(/^\s*\/\/.*\n/gm, '');
    const cased = new Set([...body.matchAll(label)].flatMap((m) => m[1].match(/[^",\s]+/g)));
    assert.ok(cased.size > 10, `${harness}: the case labels are written another way`);
    assert.ok(cased.has('screen-tour'), `${harness}: missing the Screens video scenario`);

    const missing = CAPTURED_SCENARIOS.map((s) => s.id).filter((id) => !cased.has(id)).sort();
    const pending = JSON.parse(read(`shells/${shell}/scenarios-pending.json`));
    assert.deepEqual(pending, missing,
      `shells/${shell}/scenarios-pending.json must list exactly the captured cards with no case, sorted`);
  });
}
