'use strict';

// Tiny Track Party's LOCAL host, for dev and the E2E suite. Every deployed host
// is static instead: Apache serving site/ (scripts/build-site.mjs) with
// public/.htaccess, whose routes this mirrors and whose CSP it reads.
// Whatever both must agree on lives in server/site.js. No game logic and no
// WebSocket here either way: realtime multiplayer runs off-box through the
// Party-Server relay (wss://ws.paperballoon.games) plus the optional WebRTC
// fastlane. See public/shared/protocol.js for the relay config.

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const site = require('./site.js');
const { artworkRoute } = require('./artwork.js');
const { trailerRoute } = require('./trailer.js');
const { sendBody } = require('./local-api.js');

const PORT = parseInt(process.env.PORT, 10) || 4000;
// SERVE_SITE=1 serves site/ instead, the tree scripts/build-site.mjs made and
// the deployed hosts serve: the E2E suite runs against that, so against the
// bundles players get (playwright.config.js builds it first).
const SERVE_SITE = !!process.env.SERVE_SITE;
// One git query about this checkout ('' without git).
function git(args) {
  try {
    return require('child_process')
      .execSync(`git ${args}`, { cwd: __dirname, stdio: ['ignore', 'pipe', 'ignore'], timeout: 1000 })
      .toString().trim();
  } catch (_) { return ''; }
}
const PUBLIC_DIR = path.join(__dirname, '..', SERVE_SITE ? 'site' : 'public');
// REVIEW (the /api/review-* routes). What the reviewer WRITES (notes, verdicts,
// music picks) goes to the MAIN checkout's scratch/review/, shared by every
// worktree, because it cannot be written again: a worktree's own scratch/ is
// gitignored, so removing a worktree that shows no git changes deletes it
// unasked. The round being judged is the one THIS checkout set up, in its own
// scratch/review/round.json, so worktrees running rounds at once do not meet.
function reviewDir() {
  const common = git('rev-parse --path-format=absolute --git-common-dir');
  return common ? path.join(path.dirname(common), 'scratch', 'review') : path.join(__dirname, '..', 'scratch', 'review');
}
const REVIEW_DIR = reviewDir();
const ROUND_FILE = path.join(__dirname, '..', 'scratch', 'review', 'round.json');
const REVIEW_NOTE_MAX = 48 * 1024 * 1024;
// partyplug (the transport kit) lives OUTSIDE public/ as a clearly-separate
// vendored dependency, served via the remap below (site/ carries its own
// copy). Only the files the apps load (site.PARTYPLUG_FILES).
const PARTYPLUG_DIR = path.join(__dirname, '..', 'partyplug');

// The working tree's HEAD, for the version label ('' without git).
const GIT_SHA = git('rev-parse HEAD');

// BEFORE (dev only): BEFORE=<git ref> also serves that commit's public/ and
// partyplug/ under /before/, so the landmark gallery's Compare can stand the
// world as it was beside the world as it is (one camera, one race). The tree
// is extracted once per commit into scratch/before/<sha>/. Its pages load
// everything by absolute path, so /before/sw.js, a service worker scoped to
// /before/, sends every request such a page makes to its /before/ copy. The
// gallery registers that worker before it opens a page there; a page opened
// there by hand first loads the live tree's files.
const BEFORE_REF = SERVE_SITE ? '' : String(process.env.BEFORE || '').trim();
const BEFORE = BEFORE_REF ? extractBefore(BEFORE_REF) : null;
function extractBefore(ref) {
  const { execFileSync } = require('child_process');
  const root = path.join(__dirname, '..');
  let sha;
  try {
    sha = execFileSync('git', ['rev-parse', '--verify', '--end-of-options', ref + '^{commit}'],
      { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch (e) { throw new Error(`BEFORE=${ref} names no commit`, { cause: e }); }
  const dir = path.join(root, 'scratch', 'before', sha);
  // Extracted beside its final name and renamed into place whole, so a cut-off
  // extraction is never taken for a complete tree.
  if (!fs.existsSync(dir)) {
    const tmp = `${dir}.tmp-${process.pid}`;
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.mkdirSync(tmp, { recursive: true });
    const tar = path.join(tmp, 'tree.tar');
    execFileSync('git', ['archive', '--format=tar', '-o', tar, sha, 'public', 'partyplug'], { cwd: root, stdio: 'ignore' });
    execFileSync('tar', ['-x', '-f', tar, '-C', tmp], { stdio: 'ignore' });
    fs.rmSync(tar);
    fs.renameSync(tmp, dir);
  }
  return { ref, sha, publicDir: path.join(dir, 'public'), partyplugDir: path.join(dir, 'partyplug') };
}
const BEFORE_SW = path.join(__dirname, 'before-sw.js');

// Relay override (dev/E2E): RELAY_URL=ws://… points every served page at a
// local relay — injected into each HTML's <meta name="relay-url"> (read by
// shared/protocol.js) and added verbatim to connect-src. Operator-set env
// only; there is no client-side override.
const RELAY_URL_OVERRIDE = String(process.env.RELAY_URL || '').trim();

// The deployed CSP, read from the one place it is written, and the edit
// .htaccess makes for the two pages the galleries frame. RELAY_URL widens
// connect-src to exactly the configured relay, in its http(s) form too for the
// controller's room check: a ws: source doesn't cover http:.
const DEPLOYED_CSP = /^Header always set Content-Security-Policy "([^"]+)"$/m
  .exec(fs.readFileSync(path.join(PUBLIC_DIR, '.htaccess'), 'utf8'))[1];
const CSP = RELAY_URL_OVERRIDE
  ? DEPLOYED_CSP.replace(/connect-src [^;]*/, (src) => src + ' ' + RELAY_URL_OVERRIDE + ' ' + RELAY_URL_OVERRIDE.replace(/^ws/, 'http'))
  : DEPLOYED_CSP;
const FRAMEABLE_CSP = CSP.replace("frame-ancestors 'none'", "frame-ancestors 'self'");
// The two AirConsole entries invert the framing story: they exist to be FRAMED
// by www.airconsole.com (http.airconsole.com is the HTTP simulator framing this
// local server), load the SDK from that origin and show AC profile avatars.
const AC = 'https://www.airconsole.com';
const AIRCONSOLE_CSP = CSP
  .replace(/script-src [^;]*/, (src) => `${src} ${AC}`)
  .replace(/connect-src [^;]*/, (src) => `${src} ${AC}`)
  .replace(/img-src [^;]*/, (src) => `${src} ${AC}`)
  .replace("frame-ancestors 'none'", `frame-ancestors ${AC} http://http.airconsole.com`);

const MIME_TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',       // engine/native/ttp_runtime.mjs (ES module, strict MIME)
  // ttp_runtime.wasm — the engine (sim + party + renderer). The correct MIME is
  // what enables WebAssembly.instantiateStreaming.
  '.wasm': 'application/wasm',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  // 3D assets — glTF binary. The GLBs are self-contained (no .gltf/.bin
  // companions are served); without this they'd fall back to octet-stream.
  '.glb': 'model/gltf-binary',
  // Audio. The race itself is asset-free Web Audio synthesis, but the sound
  // gallery / SFX-audition surfaces load clips for comparison.
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.mp3': 'audio/mpeg',
  // The welcome board's trailer (scripts/trailer/web.js); ranged like the audio.
  '.mp4': 'video/mp4',
  // Compiled Filament materials, shipped beside the engine wasm.
  '.filamat': 'application/octet-stream',
  // License notices, linked from /licenses.html. Without these they'd fall back
  // to octet-stream and DOWNLOAD instead of opening — a license text nobody can
  // read in place is not a notice.
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8'
};

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(payload));
}

function getLocalIP() {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) return iface.address;
    }
  }
  return 'localhost';
}

// Local HTTPS: phones only expose tilt sensors in a secure context.
// TLS_KEY / TLS_CERT point at a PEM pair (e.g. a self-signed LAN cert).
const TLS = process.env.TLS_KEY && process.env.TLS_CERT
  ? { key: fs.readFileSync(process.env.TLS_KEY), cert: fs.readFileSync(process.env.TLS_CERT) }
  : null;
const SCHEME = TLS ? 'https' : 'http';

const server = (TLS ? require('https').createServer.bind(null, TLS) : http.createServer)((req, res) => {
  let urlPath = req.url.split('?')[0];

  // --- JSON endpoints ---
  if (Object.hasOwn(site.JSON_ROUTES, urlPath) && req.method === 'GET') {
    sendJson(res, 200, site.JSON_ROUTES[urlPath]());
    return;
  }
  // Dev only: the LAN address phones can reach, for join links and QR codes.
  // Deployed pages use their own origin (Net.js asks only on localhost).
  if (urlPath === '/api/baseurl') {
    sendJson(res, 200, { baseUrl: process.env.BASE_URL || `${SCHEME}://${getLocalIP()}:${PORT}` });
    return;
  }

  if (!SERVE_SITE && urlPath.startsWith('/api/artwork-')) {
    artworkRoute(req, res, urlPath, SCHEME, sendJson);
    return;
  }
  if (!SERVE_SITE && urlPath.startsWith('/api/trailer-')) {
    trailerRoute(req, res, urlPath, SCHEME, sendJson);
    return;
  }

  // REVIEW, for /gallery-landmarks.html: notes taken on the stage, and a round
  // of items set up to be judged there with the verdicts given on it; and for
  // /gallery-music.html, the song picked for each track. It reads and writes
  // scratch/review/ (REVIEW_DIR says which), so it exists only on this local
  // host (no deployed host has it) and answers only this machine.
  if (urlPath.startsWith('/api/review-')) {
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)) {
      sendJson(res, 403, { error: 'review is kept on a local dev server only' });
      return;
    }
    const readJson = (max, use) => {
      const chunks = [];
      let size = 0;
      req.on('data', (c) => { size += c.length; if (size > max) req.destroy(); else chunks.push(c); });
      req.on('end', () => {
        try { use(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { sendJson(res, 400, { error: String((e && e.message) || e) }); }
      });
    };
    // A NOTE: a picture of the stage, what the viewer wrote on it and where in
    // the lap it was taken, for whoever works the note off, and the checkout
    // it was taken on: a note can be about work that lives only there.
    if (urlPath === '/api/review-note' && req.method === 'POST') {
      readJson(REVIEW_NOTE_MAX, ({ meta, note, pins, png, marked }) => {
        const track = String((meta && meta.track) || 'track').replace(/[^a-z0-9-]/gi, '');
        const id = `${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}-${track}`;
        const image = (url, type) => Buffer.from(String(url).replace(new RegExp(`^data:image/${type};base64,`), ''), 'base64');
        fs.mkdirSync(REVIEW_DIR, { recursive: true });
        fs.writeFileSync(path.join(REVIEW_DIR, `${id}.png`), image(png, 'png'));
        if (marked) fs.writeFileSync(path.join(REVIEW_DIR, `${id}-pins.jpg`), image(marked, 'jpeg'));
        const [sha, branch] = git('rev-parse HEAD --abbrev-ref HEAD').split('\n');
        const checkout = { worktree: path.join(__dirname, '..'), branch, sha };
        fs.writeFileSync(path.join(REVIEW_DIR, `${id}.json`), JSON.stringify({ id, note, pins, meta, checkout }, null, 2) + '\n');
        sendJson(res, 200, { id, dir: REVIEW_DIR });
      });
      return;
    }
    // A ROUND: round.json, written by whoever sets the round up (its shape is
    // scripts/review-round.example.json), answered with the verdicts given on
    // it so far. No round file is a 404, and the gallery shows no panel.
    const readRound = () => (fs.existsSync(ROUND_FILE) ? JSON.parse(fs.readFileSync(ROUND_FILE, 'utf8')) : null);
    const verdictsFile = (round) => path.join(REVIEW_DIR, `verdicts-${String(round).replace(/[^\w-]/g, '')}.json`);
    const readVerdicts = (round) => (fs.existsSync(verdictsFile(round)) ? JSON.parse(fs.readFileSync(verdictsFile(round), 'utf8')) : {});
    if (urlPath === '/api/review-round' && req.method === 'GET') {
      try {
        const round = readRound();
        if (!round) sendJson(res, 404, { error: 'no review round in scratch/review/' });
        else sendJson(res, 200, { ...round, verdicts: readVerdicts(round.round) });
      } catch (e) {
        sendJson(res, 500, { error: `scratch/review: ${(e && e.message) || e}` });
      }
      return;
    }
    // A VERDICT on one item of the current round: that item's one entry in
    // verdicts-<round>.json, { decision, note, answers, at, title }, a later
    // verdict replacing it. `answers` follow the item's `ask` in order; an
    // item that only asks (an idea, a question) may be answered with no
    // decision.
    if (urlPath === '/api/review-verdict' && req.method === 'POST') {
      readJson(64 * 1024, ({ round, id, decision, note, answers }) => {
        const current = readRound();
        const item = current && current.round === round && (current.items || []).find((it) => it.id === id);
        if (!item) { sendJson(res, 400, { error: `'${id}' is not an item of the current round` }); return; }
        if (decision != null && !['keep', 'rework', 'drop'].includes(decision)) { sendJson(res, 400, { error: 'a decision is keep, rework or drop' }); return; }
        const said = Array.isArray(answers) ? answers.map((a) => String(a || '').trim()) : [];
        if (decision == null && !said.some(Boolean) && !String(note || '').trim()) { sendJson(res, 400, { error: 'nothing to save' }); return; }
        const verdicts = readVerdicts(round);
        verdicts[id] = { decision: decision || null, note: String(note || '').trim(), answers: said,
                         at: new Date().toISOString(), title: item.title || id };
        fs.mkdirSync(REVIEW_DIR, { recursive: true });
        fs.writeFileSync(verdictsFile(round), JSON.stringify(verdicts, null, 2) + '\n');
        sendJson(res, 200, { verdict: verdicts[id], file: verdictsFile(round) });
      });
      return;
    }
    // MUSIC PICKS, for /gallery-music.html: the song chosen for each track and
    // a note on it, in music-picks.json as { <track>: { song, at, note } }. A
    // post names one track and touches only that entry: `song` a file under
    // /assets/audio/music/ (null clears it, absent keeps it), `note` likewise.
    const picksFile = path.join(REVIEW_DIR, 'music-picks.json');
    const readPicks = () => (fs.existsSync(picksFile) ? JSON.parse(fs.readFileSync(picksFile, 'utf8')) : {});
    if (urlPath === '/api/review-music' && req.method === 'GET') {
      try {
        sendJson(res, 200, readPicks());
      } catch (e) {
        sendJson(res, 500, { error: `scratch/review: ${(e && e.message) || e}` });
      }
      return;
    }
    if (urlPath === '/api/review-music' && req.method === 'POST') {
      readJson(64 * 1024, ({ track, song, note, rain }) => {
        if (!/^[a-z0-9-]{1,40}$/.test(String(track))) { sendJson(res, 400, { error: 'a track is a catalogue track id' }); return; }
        if (song != null && !/^(candidates\/)?[\w-]+(\.[\w-]+)*\.mp3$/.test(String(song))) {
          sendJson(res, 400, { error: 'a song is a file under /assets/audio/music/' });
          return;
        }
        const picks = readPicks();
        const was = picks[track] || {};
        const entry = { song: song === undefined ? (was.song || null) : song, at: new Date().toISOString() };
        const said = String(note === undefined ? (was.note || '') : (note || '')).trim().slice(0, 4000);
        if (said) entry.note = said;
        // The rain knob's level, as a share of the game's (a rain track only).
        const wet = rain === undefined ? was.rain : rain;
        if (Number.isFinite(wet) && wet >= 0 && wet <= 2) entry.rain = Math.round(wet * 100) / 100;
        if (entry.song || entry.note || entry.rain != null) picks[track] = entry;
        else delete picks[track];
        fs.mkdirSync(REVIEW_DIR, { recursive: true });
        fs.writeFileSync(picksFile, JSON.stringify(picks, null, 2) + '\n');
        sendJson(res, 200, { pick: picks[track] || null, file: picksFile });
      });
      return;
    }
  }

  // --- the BEFORE tree (dev only, see BEFORE above) ---
  let tree = { publicDir: PUBLIC_DIR, partyplugDir: PARTYPLUG_DIR, sha: GIT_SHA };
  if (urlPath === '/api/before' && req.method === 'GET') {
    if (BEFORE) sendJson(res, 200, { ref: BEFORE.ref, sha: BEFORE.sha });
    else sendJson(res, 404, { error: 'start the server with BEFORE=<git ref>' });
    return;
  }
  if (BEFORE && urlPath === '/before/sw.js') {
    res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' });
    res.end(fs.readFileSync(BEFORE_SW));
    return;
  }
  if (BEFORE && urlPath.startsWith('/before/')) {
    tree = BEFORE;
    urlPath = urlPath.slice('/before'.length);
  }

  // --- route remaps (public/.htaccess has the same) ---
  if (urlPath === '/') {
    urlPath = '/display/index.html';
  } else if (urlPath === '/health') {
    urlPath = '/health.txt';
  } else if (urlPath === '/licenses' || urlPath === '/licenses/') {
    // The footer links /licenses.html, but the bare word is what anyone types.
    // It is a reserved word (server/site.js), so without this it would 404
    // rather than be mistaken for a join code.
    urlPath = '/licenses.html';
  } else if (urlPath === '/screen.html' || urlPath === '/controller.html') {
    // AirConsole loads both entries from the ROOT (of the uploaded zip; the
    // simulator does the same against this server). The browser URL stays at
    // the root, which is what makes the entries' relative asset paths resolve
    // identically here and inside the zip.
    urlPath = urlPath === '/screen.html' ? '/display/screen.html' : '/controller/controller.html';
  } else if (site.isRoomCode(urlPath)) {
    // Bare join code (e.g. /ABCD) -> phone controller. Reserved/non-code paths
    // fall through to the static handler (and 404 if there's no such file).
    urlPath = '/controller/index.html';
  }

  let baseDir = tree.publicDir;
  let lookupPath = urlPath;
  if (!SERVE_SITE && urlPath.startsWith('/partyplug/')) {
    if (!site.PARTYPLUG_FILES.includes(urlPath.slice('/partyplug/'.length))) { res.writeHead(404); res.end('Not Found'); return; }
    baseDir = tree.partyplugDir;
    lookupPath = urlPath.slice('/partyplug'.length);
  }

  const filePath = path.join(baseDir, lookupPath);
  // Directory-traversal guard. The trailing separator is load-bearing.
  if (!filePath.startsWith(baseDir + path.sep)) { res.writeHead(403); res.end('Forbidden'); return; }

  // A file's brotli copy (scripts/build-site.mjs), sent in its place as
  // public/.htaccess sends it.
  const br = /\bbr\b/.test(req.headers['accept-encoding'] || '') && fs.existsSync(filePath + '.br');
  fs.readFile(br ? filePath + '.br' : filePath, (err, data) => {
    if (err) { res.writeHead(404); res.end('Not Found'); return; }

    const ext = path.extname(filePath).toLowerCase();
    // The App Clip's app-site-association has no extension; Apple's CDN only
    // accepts it as application/json.
    const contentType = path.basename(filePath) === 'apple-app-site-association'
      ? 'application/json' : MIME_TYPES[ext] || 'application/octet-stream';
    const headers = { 'Content-Type': contentType };
    if (br) Object.assign(headers, { 'Content-Encoding': 'br', Vary: 'Accept-Encoding' });

    if (ext === '.html') {
      data = Buffer.from(site.renderHtml(data.toString('utf8'), { sha: tree.sha, relayUrl: RELAY_URL_OVERRIDE }));
      const frameable = urlPath === '/display/index.html' || urlPath === '/controller/index.html';
      const airconsole = urlPath === '/display/screen.html' || urlPath === '/controller/controller.html';
      headers['Content-Security-Policy'] = airconsole ? AIRCONSOLE_CSP : frameable ? FRAMEABLE_CSP : CSP;
    }

    // Nothing is stored while developing. The deployed caching, and why code
    // must be no-store rather than no-cache, is in public/.htaccess.
    headers['Cache-Control'] = 'no-store';

    // HTML is templated per-request, so never ranged.
    sendBody(req, res, data, headers, ext !== '.html');
  });
});

server.listen(PORT, () => {
  const localIP = getLocalIP();
  console.log(`Tiny Track Party server on ${SCHEME}://localhost:${PORT}`);
  console.log(`Local network:        ${SCHEME}://${localIP}:${PORT}`);
  console.log(`Display:              ${SCHEME}://localhost:${PORT}/`);
  if (!TLS) console.log(`(Phones need HTTPS for tilt sensors — set TLS_KEY / TLS_CERT or front this with a tunnel.)`);
});
