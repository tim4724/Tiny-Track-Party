const test = require('node:test');
const assert = require('node:assert/strict');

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
