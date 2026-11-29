'use strict';

// Local authoring writes finished JPEGs and the gallery selection.
// The deployed gallery reads those static files directly.
const fs = require('node:fs');
const path = require('node:path');

const galleryDir = path.join(__dirname, '..', 'public', 'assets', 'artwork');
const candidateDir = path.join(__dirname, '..', 'scratch', 'artwork-candidates');
const batchFile = path.join(candidateDir, 'batch.json');
const nextFiles = {
  random: path.join(candidateDir, 'next-batch.json'),
  gaps: path.join(candidateDir, 'next-gap-batch.json')
};
const galleryFile = path.join(galleryDir, 'gallery.json');
const idPattern = /^[a-z0-9][a-z0-9-]{0,79}$/;
const localAddress = /^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/;
const localHost = /^(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i;
const preparing = new Map();
let renderQueue = Promise.resolve();

async function readJson(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 64 * 1024) {
      request.resume();
      throw new Error('Request is too large.');
    }
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks));
}

function readCandidate(id) {
  if (!idPattern.test(id) || !fs.existsSync(path.join(candidateDir, `${id}.jpg`))) return null;
  const metadata = path.join(candidateDir, `${id}.json`);
  if (!fs.existsSync(metadata)) return null;
  const item = JSON.parse(fs.readFileSync(metadata, 'utf8'));
  return item.id === id ? item : null;
}

function readBatch(file) {
  if (!fs.existsSync(file)) return [];
  return JSON.parse(fs.readFileSync(file, 'utf8')).map(readCandidate).filter(Boolean);
}

function capturedCandidates() {
  if (!fs.existsSync(candidateDir)) return [];
  return fs.readdirSync(candidateDir).filter((name) => name.endsWith('.json'))
    .map((name) => readCandidate(name.slice(0, -5))).filter(Boolean);
}

function currentBatch() {
  return fs.existsSync(batchFile) ? readBatch(batchFile) : capturedCandidates();
}

function coverageHistory() {
  const gallery = JSON.parse(fs.readFileSync(galleryFile, 'utf8'));
  const ids = new Set(gallery.selected);
  const shots = new Map([...capturedCandidates(), ...gallery.screenshots].map((shot) => [shot.id, shot]));
  return [...shots.values()].map((shot) => ({ ...shot, selected: ids.has(shot.id) }));
}

function captureMode(input) {
  const mode = input?.mode ?? 'random';
  if (typeof mode !== 'string' || !Object.hasOwn(nextFiles, mode)) throw new Error('Unknown capture mode.');
  return mode;
}

function writeBatch(file, items) {
  fs.mkdirSync(candidateDir, { recursive: true });
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(items.map(({ id }) => id)));
  fs.renameSync(temp, file);
}

async function prepareNextBatch(origin, mode) {
  const { isNewBatch, renderArtworkBatch } = await import('../scripts/artwork-studio.mjs');
  const file = nextFiles[mode];
  const ready = readBatch(file);
  if (isNewBatch(ready, currentBatch())) return ready;
  if (!preparing.has(mode)) {
    const job = renderQueue.then(async () => {
      const active = currentBatch();
      // Seal the existing list before new candidate files arrive.
      if (!fs.existsSync(batchFile)) writeBatch(batchFile, active);
      const history = mode === 'gaps' ? coverageHistory() : undefined;
      const screenshots = await renderArtworkBatch(origin, candidateDir, active, history);
      writeBatch(file, screenshots);
      return screenshots;
    }).finally(() => { preparing.delete(mode); });
    preparing.set(mode, job);
    // Both spare batches can be requested at once but share one renderer slot.
    renderQueue = job.catch(() => {});
  }
  return preparing.get(mode);
}

function saveGallery(ids, basedOn, brandFrames) {
  if (!Array.isArray(ids) || ids.length > 200 || new Set(ids).size !== ids.length ||
      ids.some((id) => typeof id !== 'string' || !idPattern.test(id))) {
    throw new Error('The selection must contain distinct screenshot IDs.');
  }
  const gallery = JSON.parse(fs.readFileSync(galleryFile, 'utf8'));
  if (JSON.stringify(gallery.selected) !== JSON.stringify(basedOn)) return null;
  const inUse = brandFrames.find(({ source }) => gallery.selected.includes(source) && !ids.includes(source));
  if (inUse) throw new Error(`Choose another screenshot for the “${inUse.title}” brand slot before removing this shot.`);
  const known = new Set(gallery.screenshots.map(({ id }) => id));
  const additions = ids.filter((id) => !known.has(id)).map((id) => {
    const item = readCandidate(id);
    if (!item) throw new Error(`Unknown screenshot: ${id}`);
    return item;
  });

  for (const { id } of additions) {
    fs.copyFileSync(path.join(candidateDir, `${id}.jpg`), path.join(galleryDir, `${id}.jpg`));
  }
  const updated = { selected: ids, screenshots: [...gallery.screenshots, ...additions] };
  const temp = `${galleryFile}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(updated, null, 2) + '\n');
  fs.renameSync(temp, galleryFile);
  return updated;
}

async function artworkRoute(req, res, pathname, scheme, sendJson) {
  if (!localAddress.test(req.socket.remoteAddress) || !localHost.test(req.headers.host)) {
    sendJson(res, 403, { error: 'The artwork editor is available on localhost.' });
    return;
  }
  const origin = `${scheme}://${req.headers.host}`;
  if (req.method === 'POST' && (req.headers.origin !== origin ||
      req.headers['content-type']?.split(';')[0] !== 'application/json')) {
    sendJson(res, 403, { error: 'Open the editor on this server.' });
    return;
  }

  const candidate = /^\/api\/artwork-(candidate|preview)\/([^/]+)\.jpg$/.exec(pathname);
  if (candidate && req.method === 'GET') {
    const [, variant, id] = candidate;
    const original = path.join(candidateDir, `${id}.jpg`);
    if (idPattern.test(id) && fs.existsSync(original)) {
      const preview = path.join(candidateDir, `${id}-preview.jpg`);
      const file = variant === 'preview' && fs.existsSync(preview) ? preview : original;
      res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=3600' });
      fs.createReadStream(file).pipe(res);
    } else {
      sendJson(res, 404, { error: 'Screenshot not found.' });
    }
    return;
  }

  try {
    if (pathname === '/api/artwork-editor' && req.method === 'GET') {
      const { RANDOM_BATCH_SIZE, hasSupportedFraming } = await import('../scripts/artwork-studio.mjs');
      sendJson(res, 200, { randomCount: RANDOM_BATCH_SIZE, candidates: currentBatch().filter(hasSupportedFraming) });
    } else if (pathname === '/api/artwork-prepare' && req.method === 'POST') {
      const mode = captureMode(await readJson(req));
      sendJson(res, 200, { screenshots: await prepareNextBatch(origin, mode) });
    } else if (pathname === '/api/artwork-next' && req.method === 'POST') {
      const input = await readJson(req) ?? {};
      const { id } = input;
      const file = nextFiles[captureMode(input)];
      const { isNewBatch } = await import('../scripts/artwork-studio.mjs');
      const ready = readBatch(file);
      const active = currentBatch();
      if (ready[0]?.id === id && isNewBatch(ready, active)) {
        fs.renameSync(file, batchFile);
      } else if (!id || active[0]?.id !== id) {
        sendJson(res, 409, { error: 'That batch is no longer available.' });
        return;
      }
      sendJson(res, 200, { ok: true });
    } else if (pathname === '/api/artwork-save' && req.method === 'POST') {
      const { selected, basedOn } = await readJson(req) ?? {};
      const { SHELF_FRAMES } = await import('../public/shared/artworkManifest.js');
      const gallery = saveGallery(selected, basedOn, SHELF_FRAMES);
      if (gallery) sendJson(res, 200, gallery);
      else sendJson(res, 409, { error: 'The gallery changed. Reload it before saving.' });
    } else {
      sendJson(res, 404, { error: 'Artwork route not found.' });
    }
  } catch (error) {
    sendJson(res, 400, { error: error.message });
  }
}

module.exports = { artworkRoute };
