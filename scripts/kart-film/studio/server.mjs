// The trailer edit studio's server.
//   node scratch/studio/server.mjs                         the studio on http://127.0.0.1:4877
//   node scratch/studio/server.mjs --static <dir>          the same page as plain files, to publish
//   node scratch/studio/server.mjs --render <cut id|choice|TTP1 line> [--out film.mp4]
//   node scratch/studio/server.mjs --read "<TTP1 line>"    what somebody chose, as text and JSON
// --test: the dummy clips and songs in test-clips/, with a choice file of their own. --port N: another port.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify, parseArgs } from 'node:util';
import { demux } from './app/demux.js';
import { startState } from './app/timeline.js';
import { choiceText, readCode } from './app/choice.js';
import { seams } from './seams.mjs';
import { render } from './render.mjs';

const run = promisify(execFile);
const HERE = import.meta.dirname, ROOT = path.join(HERE, '..', '..'), APP = path.join(HERE, 'app'), PUBLIC = path.join(ROOT, 'public');
const { values: opt } = parseArgs({ options: { static: { type: 'string' }, render: { type: 'string' }, out: { type: 'string' }, read: { type: 'string' }, test: { type: 'boolean' }, port: { type: 'string' } } });
const TESTDIR = path.join(HERE, 'test-clips');
const CLIPS = opt.test ? TESTDIR : path.join(HERE, 'clips');
const CHOICE = path.join(opt.test ? TESTDIR : HERE, 'choice.json');
const RENDERS = path.join(opt.test ? TESTDIR : HERE, 'renders');
const CACHE = path.join(HERE, '.cache');
fs.mkdirSync(CACHE, { recursive: true });

const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const config = (name) => { const own = path.join(HERE, name); return opt.test || !fs.existsSync(own) ? path.join(TESTDIR, name) : own; };
const stamp = (f) => Math.round(fs.statSync(f).mtimeMs).toString(36);

// ---- what there is to choose from ----
const seen = new Map();
function frames(file) {
  const key = `${file}@${stamp(file)}`;
  if (!seen.has(key)) { const b = fs.readFileSync(file); seen.set(key, demux(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)).frames); }
  return seen.get(key);
}
function songList() { const j = readJson(config('songs.json')); return Array.isArray(j) ? j : j.songs; }
const songFile = (s) => [path.resolve(ROOT, s.file), path.resolve(HERE, s.file)].find((f) => fs.existsSync(f));

async function buildData() {
  const { slots, cuts } = readJson(config('slots.json')), problems = [], clips = [];
  for (const id of fs.existsSync(CLIPS) ? fs.readdirSync(CLIPS).sort() : []) {
    const dir = path.join(CLIPS, id);
    if (!fs.existsSync(path.join(dir, 'clip.json'))) continue;
    try {
      const c = readJson(path.join(dir, 'clip.json')), n = frames(path.join(dir, 'v.mp4'));
      const url = (f) => `clips/${id}/${f}?v=${stamp(path.join(dir, f))}`;
      if (!slots.some((s) => s.id === c.slot)) problems.push(`${id}: no slot "${c.slot}"`);
      clips.push({
        id, slot: c.slot, name: c.name, what: c.what, by: c.by, weak: c.weak || '', seconds: n / 60, in: c.in, min: c.min, max: c.max, hit: c.hit ?? null, gain: c.gain || 0,
        titles: (c.titles || []).map((t) => ({ ...t, png: url(t.png) })), video: url('v.mp4'), sound: url('a.wav'), poster: url('poster.jpg')
      });
    } catch (e) { problems.push(`${id}: ${e.message}`); }
  }
  // Notes between the crews name clips by their folder; the page shows their names.
  const named = new Map(clips.map((c) => [c.id, `"${c.name}"`]));
  for (const c of clips) for (const k of ['what', 'weak']) c[k] = c[k].replace(/\b[a-z]+-[a-z]\b/g, (id) => named.get(id) || id).replace(/\bits slot\b/g, 'the others');
  const songs = [];
  for (const { file, plans, ...s } of songList()) {
    const f = songFile({ file });
    if (!f) { problems.push(`song ${s.id}: no file ${file}`); continue; }
    const table = await cached(`seams-${s.id}-${s.bpm}-${s.beat0}-${stamp(f)}.json`, async (out) => fs.writeFileSync(out, JSON.stringify(await seams(f, s))));
    const like = readJson(table), line = (t) => Math.round((t - s.beat0) / (240 / s.bpm));
    for (const p of plans || []) if (p.match === null) p.segments.slice(1).forEach(([to], i) => { like[line(p.segments[i][1])][line(to)] = 0.85; });   // joins chosen by hand, phrase to phrase
    songs.push({ ...s, seams: like, url: `songs/${s.id}.wav?v=${stamp(f)}` });
  }
  for (const c of cuts) {
    if (!songs.some((s) => s.id.replaceAll('_', '-') === c.song?.replaceAll('_', '-'))) problems.push(`cut ${c.id}: no song "${c.song}"`);
    for (const p of Object.values(c.picks || {})) if (!clips.some((x) => x.id === p)) problems.push(`cut ${c.id}: clip ${p} is not there yet`);
  }
  return { server: true, test: !!opt.test, slots, cuts, clips, songs, problems };
}

const making = new Map();
function cached(name, make) {                       // one maker per file, however many ask at once
  const file = path.join(CACHE, name);
  if (fs.existsSync(file)) return Promise.resolve(file);
  if (!making.has(name)) {
    const part = path.join(CACHE, `part-${process.pid}-${name}`);
    making.set(name, make(part).then(() => { fs.renameSync(part, file); return file; }).finally(() => making.delete(name)));
  }
  return making.get(name);
}
const ffmpeg = (...args) => run('ffmpeg', ['-v', 'error', '-y', ...args], { maxBuffer: 1e8 });
function songWav(id) {
  const s = songList().find((x) => x.id === id), f = s && songFile(s);
  return f && cached(`${opt.test ? 't-' : ''}${id}-${stamp(f)}.wav`, (out) => ffmpeg('-i', f, '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le', out));
}

// The file behind one of the page's addresses.
async function fileOf(url) {
  const p = decodeURIComponent(url.split('?')[0]).replace(/^\//, '') || 'index.html';
  const inside = (root, rel) => { const f = path.join(root, rel); return f.startsWith(root + path.sep) ? f : null; };
  const [top, ...rest] = p.split('/');
  if (top === 'clips') return inside(CLIPS, rest.join('/'));
  if (top === 'renders') return inside(RENDERS, rest.join('/'));
  if (top === 'songs') return songWav(rest[0].replace(/\.wav$/, ''));
  if (top === 'shared' || top === 'assets') return inside(PUBLIC, p);
  return inside(APP, p);
}

// ---- the page as plain files ----
const PUBLIC_FILES = ['shared/theme.css', 'assets/fonts/nunito-variable.woff2', 'assets/pit-pass/wordmark.svg'];
async function writeStatic(dir) {
  if (fs.existsSync(dir) && fs.readdirSync(dir).length && !fs.existsSync(path.join(dir, 'app-data.json'))) throw new Error(`${dir} holds something else`);
  fs.rmSync(dir, { recursive: true, force: true });
  const put = (rel, from) => { const to = path.join(dir, rel); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to); };
  for (const f of ['index.html', 'style.css', 'main.js', 'player.js', 'media.js', 'mix.js', 'demux.js', 'timeline.js', 'choice.js']) put(f, path.join(APP, f));
  for (const f of PUBLIC_FILES) put(f, path.join(PUBLIC, f));
  const data = await buildData();
  // An mp3 decoder may add silence in front, and not every browser takes it off again. A click .25 s before the sound shows the page the true start.
  const MARK = "aevalsrc='0.9*eq(n,4800)|0.9*eq(n,4800)':s=48000:d=0.35[m];[0:a]aresample=48000,aformat=channel_layouts=stereo[s];[m][s]concat=n=2:v=0:a=1";
  const mp3 = (name, from, rate) => cached(`${name}.mp3`, (out) => ffmpeg('-i', from, '-filter_complex', MARK, '-c:a', 'libmp3lame', '-b:a', rate, '-f', 'mp3', out));
  const t = opt.test ? 't-' : '';
  for (const c of data.clips) {
    const src = path.join(CLIPS, c.id), v = path.join(src, 'v.mp4'), a = path.join(src, 'a.wav');
    put(`clips/${c.id}/v.mp4`, await cached(`${t}${c.id}-${stamp(v)}.mp4`, (out) => ffmpeg('-i', v, '-an', '-c:v', 'libx264', '-preset', 'fast', '-crf', '25', '-maxrate', '6M', '-bufsize', '6M', '-g', '15', '-pix_fmt', 'yuv420p',
      '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-movflags', '+faststart', '-f', 'mp4', out)));
    put(`clips/${c.id}/a.mp3`, await mp3(`${t}${c.id}-${stamp(a)}`, a, '128k'));
    put(`clips/${c.id}/poster.jpg`, path.join(src, 'poster.jpg'));
    c.sound = `clips/${c.id}/a.mp3`; c.video = c.video.split('?')[0]; c.poster = c.poster.split('?')[0];
    for (const title of c.titles) { title.png = title.png.split('?')[0]; put(title.png, path.join(src, path.basename(title.png))); }
  }
  for (const s of data.songs) {
    const wav = await songWav(s.id);
    put(`songs/${s.id}.mp3`, await mp3(path.basename(wav, '.wav'), wav, '160k'));
    s.url = `songs/${s.id}.mp3`;
  }
  fs.writeFileSync(path.join(dir, 'app-data.json'), JSON.stringify({ ...data, server: false, marked: true }));
  const all = fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile());
  const size = all.reduce((n, f) => n + fs.statSync(path.join(f.parentPath, f.name)).size, 0);
  console.log(`${dir}: ${data.clips.length} clips, ${data.songs.length} songs, ${all.length} files, ${(size / 1e6).toFixed(1)} MB`);
  data.problems.forEach((p) => console.log('  left out or odd: ' + p));
}

// ---- serving ----
const MIME = { html: 'text/html; charset=utf-8', css: 'text/css', js: 'text/javascript', json: 'application/json', mp4: 'video/mp4', wav: 'audio/wav', mp3: 'audio/mpeg', jpg: 'image/jpeg', png: 'image/png', svg: 'image/svg+xml', woff2: 'font/woff2' };
function sendFile(req, res, file) {
  let st; try { st = fs.statSync(file); } catch { /* below */ }
  if (!st?.isFile()) return res.writeHead(404).end('not here');
  const head = { 'content-type': MIME[path.extname(file).slice(1)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': req.url.includes('?v=') ? 'max-age=31536000, immutable' : 'no-cache' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  let from = 0, to = st.size - 1;
  if (m && (m[1] || m[2])) {
    if (m[1]) { from = +m[1]; if (m[2]) to = Math.min(to, +m[2]); } else from = Math.max(0, st.size - +m[2]);
    if (from > to) return res.writeHead(416, { 'content-range': `bytes */${st.size}` }).end();
    head['content-range'] = `bytes ${from}-${to}/${st.size}`;
  }
  res.writeHead(head['content-range'] ? 206 : 200, { ...head, 'content-length': to - from + 1 });
  if (req.method === 'HEAD' || !st.size) return res.end();
  fs.createReadStream(file, { start: from, end: to }).on('error', () => res.destroy()).pipe(res);
}

const jobs = new Map();
let queue = Promise.resolve(), port;
const film = async (state, onProgress, out) => render({ data: await buildData(), state, origin: `http://127.0.0.1:${port}`, fileOf, dir: RENDERS, out, onProgress });

async function api(req, res, name) {
  const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
  if (req.method === 'GET') {
    if (name === 'choice') return send(200, fs.existsSync(CHOICE) ? readJson(CHOICE) : null);
    const job = jobs.get(name.replace('render/', ''));
    return job ? send(200, job) : send(404, null);
  }
  if (req.method !== 'POST' || !/^application\/json/.test(req.headers['content-type'] || '')) return send(405, null);
  let text = ''; for await (const c of req) { text += c; if (text.length > 1e6) return send(413, null); }
  const body = JSON.parse(text);
  if (name === 'choice') {
    fs.writeFileSync(CHOICE + '.part', JSON.stringify(body, null, 1)); fs.renameSync(CHOICE + '.part', CHOICE);
    return send(200, { ok: true });
  }
  if (name === 'render') {
    const id = Date.now().toString(36), job = { id, done: 0, step: 'Waiting for its turn' };
    jobs.set(id, job);
    queue = queue.then(() => film(body, (p) => Object.assign(job, p))).then((r) => Object.assign(job, r, { done: 1, url: `renders/${path.basename(r.file)}` }))
      .catch((e) => { console.error(e); job.error = e.message.slice(0, 400); });
    return send(200, job);
  }
  send(404, null);
}

const server = http.createServer(async (req, res) => {
  try {
    const p = req.url.split('?')[0];
    if (p.startsWith('/api/')) return await api(req, res, p.slice(5));
    if (p === '/app-data.json') { res.writeHead(200, { 'content-type': MIME.json, 'cache-control': 'no-store' }); return res.end(JSON.stringify(await buildData())); }
    const file = await fileOf(req.url);
    if (!file) return res.writeHead(404).end('not here');
    sendFile(req, res, file);
  } catch (e) { console.error(req.url, e.message); if (!res.headersSent) res.writeHead(500); res.end(); }
});
const listen = (n) => new Promise((ok, no) => { server.on('error', no); server.listen(n, '127.0.0.1', () => { port = server.address().port; ok(); }); });

if (opt.static) await writeStatic(path.resolve(opt.static));
else if (opt.read) { const data = await buildData(), state = readCode(opt.read); console.log(choiceText(data, state)); console.log(JSON.stringify(state, null, 1)); }
else if (opt.render) {
  await listen(0);
  const data = await buildData(), cut = data.cuts.find((c) => c.id === opt.render);
  const state = cut ? startState(data, cut) : opt.render === 'choice' ? readJson(CHOICE) : readCode(opt.render);
  const r = await film(state, null, opt.out && path.resolve(opt.out));
  console.log(`${r.file}  ${r.seconds.toFixed(2)} s`);
  server.close(); server.closeAllConnections();
} else {
  await listen(Number(opt.port || 4877));
  console.log(`studio on http://127.0.0.1:${port}`);
  (await buildData()).problems.forEach((p) => console.log('  ' + p));
}
