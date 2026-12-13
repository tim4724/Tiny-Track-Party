'use strict';
// Every kit model is in the kit's one attribute layout (scripts/CLAUDE.md):
// what encodeGlb writes is what is on disk. A bake that writes past
// lib/glb-compose.mjs (the cars' Blender export without quantize-glbs.mjs)
// still renders, so nothing else notices it put float attributes back.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const KIT = path.join(__dirname, '..', 'public', 'assets', 'toycar');
// The `?cars=` concept models load through the same material provider.
const CONCEPTS = path.join(__dirname, '..', 'public', 'assets', 'concepts');

test('every kit GLB is already in the layout encodeGlb writes', async () => {
  const { encodeGlb, readGlb } = await import('../scripts/lib/glb-compose.mjs');
  const files = fs.readdirSync(KIT).filter((f) => f.endsWith('.glb'));
  assert.ok(files.length > 0, 'kit models found');
  const off = files.filter((f) => {
    const file = path.join(KIT, f);
    const { json, bin } = readGlb(file);
    return !encodeGlb(json, bin).equals(fs.readFileSync(file));
  });
  assert.deepEqual(off, [], 'run node scripts/quantize-glbs.mjs on these');
});

// gltfio asks for the skinning variant for a node with a skin or morph
// targets, and the kit's materials compile it out (tests/material-rules.test.js):
// such a model would abort on its first draw rather than render wrong.
test('no kit or concept GLB carries a skin or morph targets', async () => {
  const { readGlb } = await import('../scripts/lib/glb-compose.mjs');
  const files = [KIT, CONCEPTS].flatMap((dir) =>
    fs.readdirSync(dir).filter((f) => f.endsWith('.glb')).map((f) => path.join(dir, f)));
  const off = files.filter((file) => {
    const { json } = readGlb(file);
    return (json.skins || []).length > 0
      || (json.meshes || []).some((m) => (m.primitives || []).some((p) => (p.targets || []).length > 0));
  });
  assert.deepEqual(off, [], 'these need a material that keeps the skinning variant');
});
