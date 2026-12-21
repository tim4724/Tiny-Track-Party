'use strict';
// The licence texts for the code inside the prebuilt libwebrtc both TV apps
// embed. The generator needs the network, so what is held here is that its
// output is whole and belongs to the WebRTC the shells pin.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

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

// WEBRTC_BUNDLED is a hand-made list, so read back what it is a list of: the
// third_party directories in the debug symbols of the framework itself. SwiftPM
// keeps that under DerivedData, so this skips where the tvOS app was never built.
test('the WebRTC licence bundle names every library in the framework', (t) => {
  const derived = path.join(os.homedir(), 'Library/Developer/Xcode/DerivedData');
  const { tvos } = webrtc.shellVersions();
  const symbols = (fs.existsSync(derived) ? fs.readdirSync(derived) : [])
    .filter((d) => d.startsWith('TinyTrackParty-'))
    .map((d) => path.join(derived, d, 'SourcePackages'))
    .filter((d) => fs.existsSync(path.join(d, 'workspace-state.json'))
      && fs.readFileSync(path.join(d, 'workspace-state.json'), 'utf8').includes(`/${tvos}/LiveKitWebRTC`))
    .map((d) => path.join(d, 'artifacts/webrtc-xcframework/LiveKitWebRTC/LiveKitWebRTC.xcframework/tvos-arm64/dSYMs',
      'LiveKitWebRTC.framework.dSYM/Contents/Resources/DWARF/LiveKitWebRTC'))
    .find((file) => fs.existsSync(file));
  if (!symbols) { t.skip(`no LiveKitWebRTC ${tvos} on this machine`); return; }

  const library = (file) => /.*third_party\/([\w+-]+)/.exec(file)?.[1];
  const listed = new Set(webrtc.WEBRTC_BUNDLED.map((e) => library(e.file)));
  // The LLVM runtimes share libc++'s text; llvm-build is the compiler's headers.
  for (const name of ['libc++abi', 'llvm-libc', 'llvm-build']) listed.add(name);
  const linked = new Set();
  for (const [, name] of fs.readFileSync(symbols, 'latin1').matchAll(/\/third_party\/([\w+-]+)/g)) linked.add(name);
  assert.ok(linked.has('boringssl'), 'no libraries read out of the debug symbols');
  assert.deepEqual([...linked].filter((name) => !listed.has(name)), [],
    'in the framework, and not in WEBRTC_BUNDLED (scripts/gen-webrtc-licenses.mjs)');
});
