// Bytes kept between RUNS, in IndexedDB, under names the ENGINE chooses.
//
// FOUR PRIMITIVES AND NO POLICY. This lists, reads, writes and deletes; it does
// not know what a blob contains, what it is called, when it stops being valid or
// which one to throw away. Those are rules rather than platform facts, and they
// live in `libttp-runtime/ttp/blobstore.h` where they are stated once for every
// shell and pinned by the `abi` ctest — because the answers are not equally
// visible when wrong. A bad eviction wastes disk. A bad INVALIDATION serves a
// stale blob forever, across reloads, with nothing on screen to say so.
//
// It knows nothing about WHAT it is storing either: `ttp_display.h`'s walk
// decides what to read, write and drop and hands over a name.
//
// GENERATION IS THE INVALIDATION and it is this shell's one real contribution.
// The web's is `BUILD_STAMP.json`'s `sourceHash` — a hash over every file that
// fed the wasm — which is a better identity than either TV shell can offer:
// Android has to use the APK's install time and tvOS its bundle version, both of
// which describe a build rather than being derived from one. The engine folds it
// into the NAME, so a rebuilt runtime cannot name the old one's blob at all.
//
// NOTHING HERE IS LOAD-BEARING. A miss, a blocked database (private browsing, a
// storage-cleared origin), a quota refusal and a failed delete all mean the same
// thing: compute it again. Every road out is a null or a no-op.

import { engineUrl } from '../nativeRuntime.js';

// `-bake` is the name of the one store there is, kept so the databases already
// on players' machines stay reachable rather than orphaned.
const DB_NAME = 'ttp-blobs-bake';
const DB_VERSION = 2;

/**
 * What identifies the runtime that produced (or would produce) these bytes.
 *
 * Fetched once per page load. A stamp that cannot be read is NOT "any
 * identity": an empty generation would still name a blob and every build would
 * then share it, so the fallback is a value only this page load can match and
 * the cache never hits.
 */
let generationPromise = null;
function generation() {
  generationPromise ??= fetch(engineUrl('BUILD_STAMP.json'))
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => (typeof j?.sourceHash === 'string' && j.sourceHash) || null)
    .catch(() => null)
    .then((hash) => hash || `unknown-${Date.now()}-${Math.random()}`);
  return generationPromise;
}

function open() {
  return new Promise((resolve) => {
    let req;
    // Private modes and storage-blocked origins throw from open() itself rather
    // than firing onerror, so the call is inside the try as well as its handlers.
    try {
      req = indexedDB.open(DB_NAME, DB_VERSION);
    } catch {
      resolve(null);
      return;
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      const usage = db.createObjectStore('usage', { keyPath: 'name' });
      if (!db.objectStoreNames.contains('blobs')) {
        db.createObjectStore('blobs');
        return;
      }
      // Preserve v1 bakes in place. Copy only their timestamps once.
      const scan = req.transaction.objectStore('blobs').openCursor();
      scan.onsuccess = () => {
        const cursor = scan.result;
        if (!cursor) return;
        usage.put({ name: cursor.primaryKey, usedMs: cursor.value.usedMs || 0 });
        cursor.continue();
      };
    };
    let blocked = false;
    req.onsuccess = () => {
      const db = req.result;
      if (blocked) { db.close(); return; }
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => resolve(null);
    req.onblocked = () => { blocked = true; resolve(null); };
  });
}

// Keep the bytes and their eviction metadata atomic. Resolving on commit
// also covers late transaction failures (e.g. exceeding the storage quota).
function transaction(db, mode, run) {
  return new Promise((resolve) => {
    let tx;
    try {
      tx = db.transaction(['blobs', 'usage'], mode);
      const request = run(tx.objectStore('blobs'), tx.objectStore('usage'));
      tx.oncomplete = () => resolve(request?.result);
      tx.onabort = () => resolve(null);
    } catch {
      tx?.abort();
      resolve(null);
    }
  });
}

export class BlobStore {
  constructor() {
    this._db = open();
  }

  /** What identifies this runtime. */
  generation() { return generation(); }

  /**
   * Everything held, as the walk's `entries` argument.
   *
   * `usedMs` is this shell's clock and is never compared against anything but its
   * siblings — an epoch, an uptime and a file mtime all sort the same way.
   */
  async entriesJson() {
    const db = await this._db;
    if (!db) return '[]';
    const rows = await transaction(db, 'readonly', (_, usage) => usage.getAll());
    return JSON.stringify(rows || []);
  }

  /** Reading a hit updates only the small timestamp record. */
  async read(name) {
    const db = await this._db;
    if (!db) return null;
    const row = await transaction(db, 'readwrite', (blobs, usage) => {
      const request = blobs.get(name);
      request.onsuccess = () => {
        if (request.result?.bytes) usage.put({ name, usedMs: Date.now() });
      };
      return request;
    });
    return row?.bytes ?? null;
  }

  async write(name, bytes) {
    const db = await this._db;
    if (!db) return;
    await transaction(db, 'readwrite', (blobs, usage) => {
      blobs.put({ bytes }, name);
      usage.put({ name, usedMs: Date.now() });
    });
  }

  async delete(name) {
    const db = await this._db;
    if (!db) return;
    await transaction(db, 'readwrite', (blobs, usage) => {
      blobs.delete(name);
      usage.delete(name);
    });
  }
}
