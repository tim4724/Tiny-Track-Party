const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

test('every cup has matching phone and finish-line trophy artwork', async () => {
  const { CUPS } = await import('../public/shared/tracks.js');
  const mesh = fs.readFileSync(path.join(__dirname, '../native/renderer/src/CupTrophies.h'), 'utf8');
  for (const { id } of CUPS) {
    const svg = fs.readFileSync(path.join(__dirname, '../public/assets/pit-pass/trophies', id + '.svg'));
    const hash = createHash('sha256').update(svg).digest('hex');
    assert.ok(mesh.includes(`// ${id} ${hash}`), `Rebuild ${id} with node scripts/gen-cup-trophies.mjs`);
  }
});

test('every racing track has its own intermission miniature', async () => {
  const { TRACK_LIST } = await import('../public/shared/tracks.js');
  const images = new Map();
  for (const { id } of TRACK_LIST) {
    const bytes = fs.readFileSync(path.join(__dirname, '../public/assets/pit-pass/tracks', id + '.webp'));
    assert.equal(bytes.toString('ascii', 8, 12), 'WEBP', id);
    const hash = createHash('sha256').update(bytes).digest('hex');
    assert.ok(!images.has(hash), id + ' reuses the art for ' + images.get(hash));
    images.set(hash, id);
  }
});
