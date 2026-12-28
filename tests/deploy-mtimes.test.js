'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const needsLftp = spawnSync('lftp', ['--version']).error?.code === 'ENOENT' && 'needs lftp';

const engine = 'display/engine/0123ABCD/';
const old = [
  'bundle/chunk.ABCD2345.js', 'bundle/chunk.ABCD2345.js.br', 'bundle/models.FEDCBA98.bin',
  'controller/controller.1234ABCD.css', 'shared/theme.1234ABCD.css.br',
  'bundle/vehicle-gt.strip.1.ABCDEF01.webp', 'bundle/boost.11223344.svg',
  'bundle/icon.11223344.png', 'bundle/split.11223344.jpg',
  'assets/pit-pass/vehicle-gt.webp', 'assets/pit-pass/vehicle-jeep.strip.webp',
  'assets/pit-pass/vehicle-stock-right.webp',
  engine + 'ttp_runtime.mjs', engine + 'ttp_runtime.wasm.br'
];
const obsolete = ['gallery.html', 'assets/shots/photo.png', 'display/obsolete.js', 'bundle/no.js',
  'assets/pit-pass/track.webp', 'assets/pit-pass/vehicle-gt.js', 'bundle/vehicle-gt.webp'];
const current = ['bundle/display.EFGH2345.js', 'display/engine/DEAD1234/ttp_runtime.mjs',
  'bundle/vehicle-gt.strip.1.23456789.webp', 'assets/pit-pass/riptide.webp',
  'display/index.html', 'controller/index.html', 'shared/theme.BBCC1122.css'];

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ttp-mirror-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = rel => path.join(dir, rel);
  const write = (rel, text) => {
    fs.mkdirSync(path.dirname(file(rel)), { recursive: true });
    fs.writeFileSync(file(rel), text);
  };
  for (const rel of current) write('site/' + rel, rel);
  const retired = Object.fromEntries([...old, ...obsolete].map(rel => [rel, ['old', 100]]));
  const prepare = previous => {
    if (previous) write('previous', JSON.stringify(previous));
    execFileSync(process.execPath, [path.join(__dirname, '../scripts/deploy-mtimes.mjs'),
      'site', 'previous', 'keep'], { cwd: dir });
    return JSON.parse(fs.readFileSync(file('site/.deploy.json'), 'utf8'));
  };
  return { dir, file, write, prepare, retired };
}

test('retired code, images and pre-hash car art have one fixed expiry across deploys', t => {
  const { file, prepare, retired } = fixture(t);
  const initial = prepare();
  assert.equal(fs.readFileSync(file('keep'), 'utf8'), '');
  const stable = current[0];
  initial[stable][1] = 100;
  const next = prepare({ ...initial, ...retired, 'bundle/*.js': [], 'bundle/a.12345678.js\n*': [],
    'bundle/*.12345678.webp': [], 'assets/pit-pass/vehicle-*.webp': [] });
  assert.equal(next[stable][1], 100);
  assert.deepEqual(fs.readFileSync(file('keep'), 'utf8').trim().split('\n'), [...old.slice(0, -2), engine]);
  assert.ok(old.every(rel => next[rel][2] > Date.now() / 1000 + 23 * 3600));
  for (const rel of old) next[rel][2] -= 3600;
  assert.deepEqual(prepare(next), next);
  for (const rel of old) next[rel][2] = 100;
  assert.deepEqual(prepare(next), initial);
});

test('manifest lookup accepts an empty host but stops on a failed listing', { skip: needsLftp }, t => {
  const { dir, file, write } = fixture(t);
  const lookup = () => execFileSync('lftp', ['--norc', '-c', `open ${pathToFileURL(dir)}/
    set cmd:fail-exit yes
    mirror --no-perms --no-recursion --include-glob .deploy.json host previous`],
  { cwd: dir, timeout: 10000, stdio: 'pipe' });
  assert.throws(lookup, { status: 1 });
  fs.mkdirSync(file('host'));
  lookup();
  assert.deepEqual(fs.readdirSync(file('previous')), []);
  write('host/.deploy.json', '{}');
  write('host/display/index.html', 'ignored');
  write('host/health.txt', 'ignored');
  lookup();
  assert.deepEqual(fs.readdirSync(file('previous')), ['.deploy.json']);
  assert.equal(fs.readFileSync(file('previous/.deploy.json'), 'utf8'), '{}');
});

test('the deploy mirror keeps a deferred engine and ACME, then removes expired code', { skip: needsLftp }, t => {
  const { dir, file, write, prepare, retired } = fixture(t);
  const acme = '.well-known/acme-challenge/token';
  for (const rel of [...old, ...current, ...obsolete, acme]) write('host/' + rel, rel);
  write('site/.well-known/apple-app-site-association', '{}');
  const mirror = previous => {
    const next = prepare(previous);
    execFileSync('lftp', ['--norc', '-c', `open ${pathToFileURL(dir)}/
      set cmd:fail-exit yes
      mirror --reverse --no-perms --only-missing --delete --exclude-glob .well-known/acme-challenge/ --exclude-glob-from=keep site host`],
    { cwd: dir, timeout: 10000 });
    return next;
  };
  const exists = rel => fs.existsSync(file('host/' + rel));
  const next = mirror(retired);
  for (const rel of [...old, ...current, acme]) assert.ok(exists(rel), rel);
  for (const rel of obsolete) assert.ok(!exists(rel), rel);
  for (const rel of old) next[rel][2] = 100;
  mirror(next);
  for (const rel of old) assert.ok(!exists(rel), rel);
  for (const rel of [...current, acme]) assert.ok(exists(rel), rel);
});
