// Check the actual tree we publish. Optionally compare the deployed routes
// with that same tree, including the phone entry point behind a room URL.
//   GIT_SHA=... RELEASE=... node scripts/check-site.mjs [https://host]
import assert from 'node:assert/strict';
import fs from 'node:fs';
import site from '../server/site.js';

const origin = process.argv[2];
const release = process.env.RELEASE || '';
const sha = process.env.GIT_SHA || '';
const read = rel => fs.readFileSync('site/' + rel, 'utf8');
const label = release || site.renderHtml('__APP_VERSION__', { sha, release, relayUrl: '' });
const engine = /ENGINE_DIR = '([0-9A-F]{8})'/.exec(read('display/engine/dir.js'))[1];
const wasm = `display/engine/${engine}/ttp_runtime.wasm`;
const association = '.well-known/apple-app-site-association';
const clip = JSON.parse(read(association));
assert.ok(clip.appclips.apps.length);
assert.ok(fs.statSync('site/' + wasm).size > 0);
assert.ok(fs.statSync('site/.htaccess').size > 0);
if (release) {
  for (const rel of fs.readdirSync('site', { recursive: true })) {
    assert.ok(site.includeInSite(rel, release), `Unexpected release file: ${rel}`);
  }
}

async function request(path, method = 'GET') {
  const res = await fetch(new URL(path, origin), { method, redirect: 'error', signal: AbortSignal.timeout(15000) });
  assert.equal(res.status, 200, `${path} returned ${res.status}`);
  return res;
}

async function immutable(rel, type) {
  const res = await request('/' + rel, 'HEAD');
  assert.match(res.headers.get('cache-control') || '', /\bimmutable\b/, rel);
  assert.match(res.headers.get('content-type') || '', type, rel);
}

for (const [app, route] of [['display', '/'], ['controller', '/aBc123?pbp=tvos']]) {
  const html = read(app + '/index.html');
  assert.ok(html.includes(`<meta name="app-version" content="${label}"`), app + ' version');
  assert.ok(html.includes('<meta name="relay-url" content=""'), app + ' relay override');
  const code = [...html.matchAll(/(?:src|href)="\/([^"]+\.(?:css|js))"/g)].map(m => m[1]);
  const bundle = code.find(file => file.startsWith('bundle/' + app + '.'));
  assert.ok(bundle, app + ' bundle');
  for (const file of code) {
    assert.match(file, /\.[0-9A-Z]{8}\.(css|js)$/);
    assert.ok(fs.statSync('site/' + file).size > 0, file);
  }
  if (origin) {
    const page = await (await request(route)).text();
    assert.ok(page.includes(`content="${label}"`) && page.includes(`src="/${bundle}"`), route + ' is stale');
    await immutable(bundle, /^(application|text)\/javascript\b/);
  }
}
if (origin) {
  assert.equal((await (await request('/health')).json()).status, 'ok');
  await immutable(wasm, /^application\/wasm\b/);
  const res = await request('/' + association);
  assert.match(res.headers.get('content-type') || '', /^application\/json\b/);
  assert.deepEqual(await res.json(), clip);
}
console.log(`Verified ${label} on ${origin || 'site/'}`);
