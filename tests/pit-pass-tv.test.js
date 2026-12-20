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

test('TV lobby symbols keep the proportions of the web drawings', () => {
  for (const name of ['question', 'lock', 'infinity']) {
    const svg = fs.readFileSync(path.join(SRC, name + '.svg'), 'utf8');
    const [, width, height] = svg.match(/viewBox="0 0 (\d+) (\d+)"/);
    const png = fs.readFileSync(path.join(TV, name + '.png'));
    // The PNG header stores width and height in consecutive big-endian fields.
    assert.equal(png.readUInt32BE(16), Math.round(png.readUInt32BE(20) * width / height), name);
  }
});

test('Android track pictures match the current originals and their baked bytes', () => {
  const dir = path.join(__dirname, '../shells/androidtv/tracks');
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const tracks = path.join(SRC, 'tracks');
  const names = folder => fs.readdirSync(folder).filter(n => n.endsWith('.webp')).sort();
  const sha = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const hint = 'run node shells/androidtv/scripts/bake-tracks.mjs';
  assert.deepEqual(names(dir), names(tracks), hint);
  assert.deepEqual(Object.keys(manifest).sort(), names(tracks), hint);
  for (const [name, hashes] of Object.entries(manifest)) {
    assert.equal(sha(path.join(tracks, name)), hashes.source, `${name} changed: ${hint}`);
    assert.equal(sha(path.join(dir, name)), hashes.baked, `${name} differs from its bake: ${hint}`);
  }
});
