'use strict';
// A skin the protocol gains needs a sign on the phone, or its button is a blank disc.
const test = require('node:test');
const assert = require('node:assert/strict');
const { CAR_MODELS, CAR_SKINS } = require('../public/shared/protocol.js');

test('every skin has a sign of its own', async () => {
  const { skinIcon } = await import('../public/controller/skinIcons.js');
  const blank = skinIcon('no car', 0);
  CAR_MODELS.forEach((model, i) => {
    const signs = CAR_SKINS[i].map((_, skin) => skinIcon(model, skin));
    assert.ok(!signs.includes(blank), `${model} is short of a sign`);
    assert.equal(new Set(signs).size, signs.length, `${model} has one sign twice`);
    assert.equal(skinIcon(model, signs.length), blank, `${model} has a sign too many`);
  });
});
