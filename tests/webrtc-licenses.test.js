'use strict';
// The licence texts for the code inside the prebuilt libwebrtc both TV apps
// embed. The generator needs the network, so what is held here is that its
// output is whole and belongs to the WebRTC the shells pin.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

let webrtc;
test.before(async () => { webrtc = await import('../scripts/gen-webrtc-licenses.mjs'); });

// `150.7871`: a WebRTC release branch, which is what fixes the libraries. The
// last number is only a rebuild of the same branch.
const branch = (version) => version.split('.').slice(0, 2).join('.');

test('the WebRTC licence bundle is from the branch both shells pin', () => {
  const text = fs.readFileSync(webrtc.OUT, 'utf8');
  const from = /as pinned by WebRTC ([\d.]+\d)\./.exec(text)?.[1];
  assert.ok(from, 'the bundle names no WebRTC version');
  for (const [shell, version] of Object.entries(webrtc.shellVersions())) {
    assert.equal(branch(version), branch(from),
      `${shell} moved to WebRTC ${version}: run npm run gen:webrtc-licenses`);
  }
});

test('the WebRTC licence bundle holds a text for every library the generator lists', () => {
  const text = fs.readFileSync(webrtc.OUT, 'utf8');
  const rule = '='.repeat(72);
  // By position, not by splitting on the rule: LLVM's text has rules of its own.
  const heads = webrtc.WEBRTC_BUNDLED.map(({ name, file }) => {
    const head = `${rule}\n${name}\n${file}\n${rule}\n`;
    const at = text.indexOf(head);
    assert.ok(at > 0, `no text for ${name}: run npm run gen:webrtc-licenses`);
    return { name, at, body: at + head.length };
  });
  heads.forEach(({ name, body }, i) => {
    const end = heads[i + 1]?.at ?? text.length;
    assert.ok(text.slice(body, end).trim().length > 200, `${name}'s text is too short to be a licence`);
  });
});
