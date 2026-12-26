// The chosen cut (cut.txt) as the finished film: 4K and 1080p mp4, the sound as 48 kHz 24 bit.
//   node scratch/studio/master/master.mjs [--plan | --sound]     only check the plan / only make the sound
// Plan and sound come from the studio itself (server.mjs, app/timeline.js, mix.html); the picture is cut as render.mjs does it, from master/clips and master/titles.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { launchBrowser } from '../../../scripts/lib/capture.mjs';
import { makePlan } from '../app/timeline.js';
import { readCode } from '../app/choice.js';

const HERE = import.meta.dirname, at = (...p) => path.join(HERE, ...p), only = process.argv[2];
const state = readCode(fs.readFileSync(at('cut.txt'), 'utf8'));

// A studio server of our own on a free port, for its data and its mix page.
const server = spawn('node', [at('..', 'server.mjs'), '--port', '0'], { stdio: ['ignore', 'pipe', 'inherit'] });
process.on('exit', () => server.kill());
const origin = await new Promise((ok, no) => {
  server.stdout.on('data', (d) => { const m = /http:\/\/[\d.:]+/.exec(d); if (m) ok(m[0]); });
  server.on('exit', () => no(new Error('the studio server did not start')));
});
const plan = makePlan(await (await fetch(`${origin}/app-data.json`)).json(), state);
const bare = (o) => JSON.stringify(o).replace(/\?v=\w+/g, '');      // without the files' dates
if (bare({ state, plan }) !== bare(JSON.parse(fs.readFileSync(at('review-plan.json'), 'utf8')))) throw new Error('The plan is not the approved one (review-plan.json).');
console.log(`plan as approved: ${plan.frames} frames, ${plan.segs.length} parts, ${plan.titles.length} titles`);
if (only === '--plan') process.exit();

// The page writes 16 bit. Its rendered buffer is caught on the way, so that the wav has the full 24; both must be the same sound.
const wav = at('trailer-mix.wav');
const b = await launchBrowser();
try {
  const page = await b.page();
  await page.goto(`${origin}/mix.html`);
  await page.waitForFunction(() => window.mixFilm);
  const [short, full] = (await page.evaluate(async (s) => {
    const start = OfflineAudioContext.prototype.startRendering;
    let sound;
    OfflineAudioContext.prototype.startRendering = async function () { return (sound = await start.call(this)); };
    const short = await window.mixFilm(s), l = sound.getChannelData(0), r = sound.getChannelData(1), both = new Float32Array(l.length * 2);
    l.forEach((v, i) => { both[2 * i] = v; both[2 * i + 1] = r[i]; });
    const bytes = new Uint8Array(both.buffer);
    let t = ''; for (let i = 0; i < bytes.length; i += 32768) t += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return [short, btoa(t)];
  }, state)).map((t) => Buffer.from(t, 'base64'));
  const n = (short.length - 44) / 2, late = full.length / 4 - n, out = Buffer.alloc(n * 3);      // late: the limiter's look-ahead, which mixToWav cuts off in front
  if (n !== plan.frames / plan.fps * 48000 * 2) throw new Error('The sound is not as long as the film.');
  for (let i = 0; i < n; i++) {
    const v = Math.max(-1, Math.min(1, full.readFloatLE((i + late) * 4)));
    if (Math.trunc(v * 32767) !== short.readInt16LE(44 + i * 2)) throw new Error(`The two mixes differ at sample ${i}.`);
    out.writeIntLE(Math.round(v * 8388607), i * 3, 3);
  }
  await ffmpeg(['-f', 's24le', '-ar', '48000', '-ac', '2', '-i', 'pipe:0', '-c:a', 'pcm_s24le', wav], out);
} finally { await b.close(); }
server.kill();
console.log(wav);
if (only === '--sound') process.exit();

const args = [], graph = [], F = plan.fps;
for (const [i, s] of plan.segs.entries()) {
  const dir = at('clips', s.clip), { first, frames } = JSON.parse(fs.readFileSync(path.join(dir, 'clip.json'), 'utf8')), src = s.src - first;
  if (src < 0 || src + s.n > frames) throw new Error(`${s.clip} does not cover frames ${s.src} to ${s.src + s.n - 1}`);
  args.push('-i', path.join(dir, 'v.mp4'));
  graph.push(`[${i}:v]trim=start_frame=${src}:end_frame=${src + s.n},setpts=N/${F}/TB,setsar=1[v${i}]`);
}
graph.push(plan.segs.map((_, i) => `[v${i}]`).join('') + `concat=n=${plan.segs.length}:v=1:a=0[c0]`);
for (const [k, t] of plan.titles.entries()) {
  const n = plan.segs.length + k, len = t.n / F, fade = Math.min(0.2, len / 2), out = t.hold ? '' : `fade=t=out:st=${len - fade}:d=${fade}:alpha=1,`;
  args.push('-loop', '1', '-framerate', String(F), '-t', String(len + (t.hold ? 0.1 : 0)), '-i', at('titles', t.clip, path.basename(t.png.split('?')[0])));
  graph.push(`[${n}:v]scale=3840:2160:out_color_matrix=bt709:out_range=tv,format=yuva420p,fade=t=in:st=0:d=${fade}:alpha=1,${out}setpts=PTS+${t.f0 / F}/TB[t${k}]`);
  graph.push(`[c${k}][t${k}]overlay=eof_action=pass[c${k + 1}]`);
}
graph.push(`[c${plan.titles.length}]split[big][b]`, '[b]scale=1920:1080:flags=lanczos+accurate_rnd+full_chroma_int[small]');
const file = (map, crf, name) => ['-map', map, '-map', `${plan.segs.length + plan.titles.length}:a`, '-r', String(F), '-frames:v', String(plan.frames),
  '-c:v', 'libx264', '-preset', 'slow', '-crf', String(crf), '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-g', '60', '-threads', '4',
  '-color_range', 'tv', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-c:a', 'aac', '-b:a', '320k', '-movflags', '+faststart', at(name)];
await ffmpeg([...args, '-i', wav, '-filter_complex', graph.join(';'), ...file('[big]', 14, 'tiny-track-party-trailer-4k.mp4'), ...file('[small]', 15, 'tiny-track-party-trailer-1080p.mp4')]);
console.log('done');

function ffmpeg(a, input) {
  return new Promise((ok, no) => {
    const ff = spawn('ffmpeg', ['-v', 'error', '-stats', '-y', ...a], { stdio: ['pipe', 'inherit', 'inherit'] });
    ff.on('close', (c) => (c ? no(new Error(`ffmpeg ${c}`)) : ok()));
    ff.stdin.end(input);
  });
}
