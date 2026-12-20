'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const tv = '{ platform:tvOS, arch:arm64, id:ab12, name:David: Playroom }';
const other = '{ platform:tvOS, arch:arm64, id:cd34, name:Terror: TV }';
const unrelated = [
  '{ platform:tvOS Simulator, arch:arm64, id:1234, name:Apple TV 4K }',
  '{ platform:tvOS, id:placeholder, name:Any tvOS Device }',
  '{ platform:tvOS, arch:arm64, id:deaf, name:Office, error:Unavailable }',
  '{ platform:iOS, arch:arm64, id:4321, name:iPhone }'
];

// Exercise the real shell entry point on Linux too. Replace the platform tools
// and engine build in a temporary project so a test can never install an app.
function build(t, args, devices = [tv], failure = '') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ttp tvos-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'scripts');
  fs.mkdirSync(bin);
  for (const script of ['build.sh', 'lib.sh']) {
    fs.copyFileSync(path.join(__dirname, '../shells/tvos/scripts', script), path.join(bin, script));
  }
  function stub(name, script) {
    fs.writeFileSync(path.join(bin, name), '#!/bin/bash\nset -eu\n' + script, { mode: 0o755 });
  }
  stub('prepare.sh', 'echo "$1" > prepared; mkdir -p Generated/assets');
  stub('git', 'if [[ "$*" == *rev-parse* ]]; then echo 1234abcd; fi');
  stub('xcodebuild', `
    if [[ " $* " == *" -showdestinations "* ]]; then
      echo "$DESTINATIONS"
      if [[ "$FAIL" == query ]]; then exit 65; fi
      exit 0
    fi
    printf '%s\\n' "$@" > built
    if [[ "$FAIL" == build ]]; then exit 1; fi
    for arg in "$@"; do
      if [[ "$arg" == CONFIGURATION_BUILD_DIR=* ]]; then
        assets="\${arg#*=}/TinyTrackParty.app/assets"
        mkdir -p "$assets"
        cp Generated/assets/version.txt "$assets/"
        if [[ "$FAIL" == stale ]]; then echo stale > "$assets/version.txt"; fi
      fi
    done`);
  stub('xcrun', 'printf "%s\\n" "$@" > installed');
  const result = spawnSync('bash', ['scripts/build.sh', ...args], {
    cwd: dir, encoding: 'utf8',
    env: { ...process.env, PATH: bin + path.delimiter + process.env.PATH,
      TTP_DEVELOPMENT_TEAM: 'TEST', DESTINATIONS: [...unrelated, ...devices].join('\n'), FAIL: failure }
  });
  const read = name => fs.existsSync(path.join(dir, name))
    ? fs.readFileSync(path.join(dir, name), 'utf8').trim().split('\n') : [];
  return { ...result, prepared: read('prepared'), built: read('built'), installed: read('installed') };
}

test('local Release signs for development and installs on the one physical Apple TV', t => {
  const r = build(t, ['release', 'install']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.prepared, ['device']);
  for (const arg of ['Release', 'platform=tvOS,id=ab12', 'CODE_SIGN_STYLE=Automatic',
    'CODE_SIGN_IDENTITY=Apple Development', 'PROVISIONING_PROFILE_SPECIFIER=', 'DEVELOPMENT_TEAM=TEST']) {
    assert.ok(r.built.includes(arg), arg);
  }
  const products = r.built.find(s => s.startsWith('CONFIGURATION_BUILD_DIR=')).split('=')[1];
  assert.deepEqual(r.installed, ['devicectl', 'device', 'install', 'app', '--device', 'ab12',
    path.join(products, 'TinyTrackParty.app')]);
});

test('a missing, ambiguous or incomplete list of Apple TVs stops before building', t => {
  for (const [devices, failure] of [[[]], [[tv, other]], [[tv], 'query']]) {
    const r = build(t, ['release', 'install'], devices, failure);
    assert.notEqual(r.status, 0);
    assert.deepEqual(r.built, []);
    assert.deepEqual(r.installed, []);
  }
});

test('an explicit Apple TV UDID targets both tools', t => {
  const r = build(t, ['release', 'install', '--device', 'cd34'], [tv, other]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.built.includes('platform=tvOS,id=cd34'));
  assert.equal(r.installed[r.installed.indexOf('--device') + 1], 'cd34');
});

test('build-only commands leave devices alone and keep the simulator unsigned', t => {
  for (const args of [[], ['device'], ['simulator'], ['release']]) {
    const r = build(t, args, []);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.built.includes(args[0] === 'release' ? 'Release' : 'Debug'));
    assert.ok(r.built.includes('CODE_SIGNING_ALLOWED=' + (args[0] === 'simulator' ? 'NO' : 'YES')));
    assert.deepEqual(r.installed, []);
  }
});

test('an incomplete command, failed build or mismatched version never installs', t => {
  for (const r of [build(t, ['release', 'install', '--device']), build(t, ['simulator', 'install']),
    build(t, ['release', 'install'], [tv], 'build'), build(t, ['release', 'install'], [tv], 'stale')]) {
    assert.notEqual(r.status, 0);
    assert.deepEqual(r.installed, []);
  }
});
