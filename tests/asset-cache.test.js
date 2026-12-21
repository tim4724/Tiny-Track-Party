const test = require('node:test');
const assert = require('node:assert/strict');

test('models and ghosts reach the renderer in plan order even when downloads finish backwards', async () => {
  const { Display } = await import('../public/display/render/Display.js');
  const display = Object.create(Display.prototype);
  const want = [{ name: 'first', tag: 'a' }, { name: 'ghost', tag: 'a', from: 'first' },
    { name: 'second', tag: 'b' }, { name: 'cached', tag: 'c' }];
  const log = [];
  display._fn = { assetPlan: () => JSON.stringify(['first', 'ghost', 'second']) };
  display.provide = (name, data) => log.push([name, data]);
  display._ghost = bytes => bytes + '-ghost';
  const pending = new Map();
  const assets = { glb: tag => new Promise(resolve => pending.set(tag, resolve)) };
  const palette = Promise.withResolvers();
  const built = display._fetchPlanned(want, assets, palette.promise.then(() => log.push('palette')));
  assert.deepEqual([...pending.keys()], ['a', 'b']);
  pending.get('b')('B');
  pending.get('a')('A');
  palette.resolve();
  await built;
  assert.deepEqual(log, ['palette', ['first', 'A'], ['ghost', 'A-ghost'], ['second', 'B']]);
});

test('separate material downloads install in the same order as the material pack', async t => {
  const { Display } = await import('../public/display/render/Display.js');
  const display = Object.create(Display.prototype);
  const installed = [];
  display.provide = file => installed.push(file);
  const requests = [];
  t.mock.method(globalThis, 'fetch', url => new Promise(resolve => {
    requests.push({ file: new URL(url).pathname.split('/').pop(), resolve });
  }));
  const loaded = display._loadMaterials(null);
  const order = requests.map(r => r.file);
  assert.ok(order.length > 1);
  for (const request of requests.reverse()) request.resolve(new Response('bytes'));
  await loaded;
  assert.deepEqual(installed, order);
});

for (const [failure, respond] of Object.entries({
  'HTTP error': () => new Response(null, { status: 503 }),
  'network error': () => Promise.reject(new TypeError('offline')),
  'empty body': () => new Response(null),
  'interrupted body': () => new Response(new ReadableStream({
    start(controller) { controller.error(new Error('interrupted')); }
  }))
})) {
  test(`model cache shares requests and retries after ${failure}`, async (t) => {
    const { assetCache } = await import('../public/display/render/Display.js');
    const assets = assetCache();
    let attempts = 0;
    const bytes = new Uint8Array([1, 2, 3]);
    t.mock.method(globalThis, 'fetch', async () => ++attempts === 1 ? respond() : new Response(bytes));

    const model = () => assets.glb('item-box');
    assert.deepEqual(await Promise.all([model(), model()]), [null, null]);
    assert.equal(attempts, 1);
    const recovered = await model();
    assert.deepEqual(recovered, bytes);
    assert.equal(await model(), recovered);
    assert.equal(attempts, 2);
  });
}

test('model packs share one download across slots and later track builds', async (t) => {
  const { assetCache } = await import('../public/display/render/Display.js');
  const assets = assetCache([{ file: 'models.12345678.bin', size: 5, ranges: { a: [0, 2], b: [2, 5] } }]);
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    requests.push(new URL(url).pathname.split('/').pop());
    return new Response(Uint8Array.of(1, 2, 3, 4, 5));
  });
  const [a, b] = await Promise.all([assets.glb('a'), assets.glb('b')]);
  assert.deepEqual([...a], [1, 2]);
  assert.deepEqual([...b], [3, 4, 5]);
  assert.deepEqual(await assets.glb('a'), a);
  assert.deepEqual(requests, ['models.12345678.bin']);
});

test('a truncated pack falls back even for a slice that fits, then retries', async (t) => {
  const { assetCache } = await import('../public/display/render/Display.js');
  const assets = assetCache([{ file: 'models.12345678.bin', size: 5, ranges: { a: [0, 2], b: [2, 5] } }]);
  let attempts = 0;
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url.endsWith('a.glb')) return new Response(Uint8Array.of(1, 2));
    return new Response(++attempts === 1 ? Uint8Array.of(9, 9) : Uint8Array.of(1, 2, 3, 4, 5));
  });
  assert.deepEqual([...await assets.glb('a')], [1, 2]);
  assert.deepEqual([...await assets.glb('b')], [3, 4, 5]);
  assert.equal(attempts, 2);
});
