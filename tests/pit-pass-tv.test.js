'use strict';
// The TV twins of the Pit Pass vector art (scripts/bake-pit-pass-tv.mjs). The web
// draws the SVG and both TV shells draw the twin, so an SVG edited without a
// re-bake is a television showing last month's picture.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const SRC = path.join(__dirname, '../public/assets/pit-pass');
const TV = path.join(SRC, 'tv');
const MANIFEST = JSON.parse(fs.readFileSync(path.join(TV, 'manifest.json'), 'utf8'));

test('every TV twin was baked from the SVG that is checked in', () => {
  for (const [output, { source, sha256 }] of Object.entries(MANIFEST)) {
    assert.ok(fs.existsSync(path.join(TV, output)), `missing ${output}: run npm run bake:pit-pass-tv`);
    const now = crypto.createHash('sha256').update(fs.readFileSync(path.join(SRC, source))).digest('hex');
    assert.equal(now, sha256, `${source} changed since ${output} was baked: run npm run bake:pit-pass-tv`);
  }
});

test('nothing in the TV folder is unlisted', () => {
  const found = fs.readdirSync(TV).filter((name) => !name.startsWith('.'));
  assert.deepEqual(found.sort(), [...Object.keys(MANIFEST), 'manifest.json'].sort());
});
