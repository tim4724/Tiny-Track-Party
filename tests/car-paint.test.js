'use strict';
// What a painted car is made of lives in four places: the protocol's tables, the
// atlas's PAINTS row, ttp/car_paint.h, and the flat pictures' layers
// (tests/track-art.test.js holds those). `carpaint` runs the repaint itself.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { CAR_COLORS, CAR_SKINS, CAR_FLAMES } = require('../public/shared/protocol.js');
const ROOT = path.join(__dirname, '..');
const header = fs.readFileSync(path.join(ROOT, 'native/libttp-runtime/ttp/car_paint.h'), 'utf8');
const constant = (name) => Number(header.match(new RegExp('constexpr int ' + name + ' = (-?\\d+);'))[1]);

test('every colour has a paint and every skin a print', async () => {
  const { PAINTS } = await import('../scripts/gen-colormap.mjs');
  assert.equal(PAINTS.length, CAR_COLORS.length);
  assert.equal(constant('kCarPaints'), CAR_COLORS.length);
  assert.equal(constant('kCarSkins'), CAR_SKINS.length);
});

test('a paint is its colour: the ramp runs through the one the player picked', async () => {
  const { PAINTS } = await import('../scripts/gen-colormap.mjs');
  const rgb = (hex) => [hex >> 16 & 255, hex >> 8 & 255, hex & 255];
  const hue = ([r, g, b]) => (Math.atan2(Math.sqrt(3) * (g - b), 2 * r - g - b) * 180 / Math.PI + 360) % 360;
  CAR_COLORS.forEach((color, i) => {
    const [a, b] = PAINTS[i].map(rgb);
    const off = Math.abs(hue(a.map((v, k) => (v + b[k]) / 2)) - hue(rgb(parseInt(color.slice(1), 16))));
    assert.ok(Math.min(off, 360 - off) < 15, `paint ${i} is ${Math.round(off)} degrees off ${color}`);
  });
});

test('the flames are inked in the pictures as on the car', () => {
  assert.equal(CAR_SKINS[CAR_FLAMES.skin], 'Flames');
  assert.match(header, new RegExp(`case ${CAR_FLAMES.skin}: \\{\\s*// flames`));
  const red = [...header.match(/inline Ink flame_ink[\s\S]*?\n\}/)[0].matchAll(/color == (\d)/g)].map((m) => Number(m[1]));
  assert.deepEqual(CAR_FLAMES.inks.flatMap((ink, i) => (ink === CAR_COLORS[0] ? [i] : [])), red);
});

test('no model wears a swatch the paints are printed over', async () => {
  const { PAINTS, PAINT_ROW } = await import('../scripts/gen-colormap.mjs');
  const { readGlb } = await import('../scripts/lib/glb-compose.mjs');
  const files = ['toycar', 'concepts'].flatMap((dir) => fs.readdirSync(path.join(ROOT, 'public/assets', dir))
    .filter((f) => f.endsWith('.glb')).map((f) => path.join(ROOT, 'public/assets', dir, f)));
  const off = files.filter((file) => {
    const { json, bin } = readGlb(file);
    const view = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
    return json.meshes.some((m) => m.primitives.some(({ attributes }) => {
      if (attributes.TEXCOORD_0 == null) return false;
      const acc = json.accessors[attributes.TEXCOORD_0], bv = json.bufferViews[acc.bufferView];
      const short = acc.componentType === 5123, size = short ? 2 : 4;
      const stride = bv.byteStride || 2 * size, base = (bv.byteOffset || 0) + (acc.byteOffset || 0);
      const read = (at) => (short ? view.getUint16(at, true) / 65535 : view.getFloat32(at, true));
      for (let i = 0; i < acc.count; i++) {
        const column = Math.floor(read(base + i * stride) * 16), row = Math.floor(read(base + i * stride + size) * 4);
        if (row === PAINT_ROW && column % 2 === 0 && column / 2 < PAINTS.length) return true;
      }
      return false;
    }));
  });
  assert.deepEqual(off, []);
});
