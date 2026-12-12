const { test, expect } = require('./helpers');

test('v1 shadow maps retain timestamps and reads never rewrite the bytes', async ({ page }) => {
  await page.goto('/health.txt');
  const result = await page.evaluate(async () => {
    // A previous release wrote two tracks at the same timestamp and one without a timestamp.
    await new Promise((resolve, reject) => {
      const req = indexedDB.open('ttp-blobs-bake', 1);
      req.onupgradeneeded = () => {
        const store = req.result.createObjectStore('blobs');
        store.put({ bytes: Uint8Array.of(9) }, 'c');
        for (const name of ['a', 'b']) store.put({ usedMs: 42, bytes: Uint8Array.of(7) }, name);
      };
      req.onsuccess = () => { req.result.close(); resolve(); };
      req.onerror = () => reject(req.error);
    });
    const { BlobStore } = await import('/display/render/BlobStore.js');
    const store = new BlobStore();
    let scans = 0, rewrites = 0;
    const { getAll, put } = IDBObjectStore.prototype;
    IDBObjectStore.prototype.getAll = function (...args) {
      if (this.name === 'blobs') scans++;
      return getAll.apply(this, args);
    };
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'blobs') rewrites++;
      return put.apply(this, args);
    };
    const entries = JSON.parse(await store.entriesJson());
    const bytes = await store.read('a');
    await store.delete('b');
    await store.delete('c');
    const missing = await store.read('b');
    return { entries, scans, rewrites, bytes: [...bytes], missing, remaining: JSON.parse(await store.entriesJson()) };
  });
  expect(result.entries).toEqual([{ name: 'a', usedMs: 42 }, { name: 'b', usedMs: 42 }, { name: 'c', usedMs: 0 }]);
  expect(result.scans).toBe(0);
  expect(result.rewrites).toBe(0);
  expect(result.missing).toBeNull();
  expect(result.bytes).toEqual([7]);
  expect(result.remaining).toEqual([{ name: 'a', usedMs: expect.any(Number) }]);
  expect(result.remaining[0].usedMs).toBeGreaterThan(42);
});
