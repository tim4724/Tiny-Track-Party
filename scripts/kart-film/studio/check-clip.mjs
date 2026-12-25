// Does a clip keep the contract (CONTRACT.md)? node scratch/studio/check-clip.mjs <id> [<id>...] | --all
// One line per problem, exit code 1 if there is any.
import fs from 'node:fs'; import path from 'node:path'; import { spawnSync } from 'node:child_process'; import { fileURLToPath } from 'node:url';
const CLIPS = path.join(path.dirname(fileURLToPath(import.meta.url)), 'clips');
const probe = (f, ...a) => { const r = spawnSync('ffprobe', ['-v', 'error', '-of', 'json', ...a, f], { maxBuffer: 1 << 28 }); try { return r.status ? {} : JSON.parse(r.stdout); } catch { return {}; } };

export function checkClip(id) {
  const bad = [], dir = path.join(CLIPS, id), at = (f) => path.join(dir, f), no = (m) => bad.push(`${id}: ${m}`), want = (what, is, should) => { if (is !== should) no(`${what} is ${is}, should be ${should}`); };
  if (!fs.existsSync(dir)) return [`${id}: no folder ${dir}`];
  if (!/^[a-z0-9]+(-[a-z0-9]+)*-[a-z]$/.test(id)) no('the folder is not called <slot>-<letter>');
  const have = Object.fromEntries(['v.mp4', 'a.wav', 'poster.jpg', 'clip.json'].map((f) => { const ok = fs.existsSync(at(f)); if (!ok) no(`${f} is missing`); return [f, ok]; }));

  let frames = 0, seconds = 0;
  if (have['v.mp4']) {
    const j = probe(at('v.mp4'), '-show_streams', '-show_entries', 'packet=pts_time,flags,stream_index'), v = j.streams?.find((s) => s.codec_type === 'video');
    if (!v) no('v.mp4 has no readable picture');
    else {
      if (j.streams.some((s) => s.codec_type === 'audio')) no('v.mp4 has a sound track, it should have none');
      want('v.mp4 codec', v.codec_name, 'h264'); want('v.mp4 size', `${v.width}x${v.height}`, '1280x720'); want('v.mp4 pixels', v.pix_fmt, 'yuv420p');
      want('v.mp4 frame rate', v.r_frame_rate, '60/1'); want('v.mp4 average frame rate', v.avg_frame_rate, '60/1');
      if (v.sample_aspect_ratio && v.sample_aspect_ratio !== '0:1') want('v.mp4 pixel shape', v.sample_aspect_ratio, '1:1');
      for (const k of ['color_space', 'color_primaries', 'color_transfer']) want(`v.mp4 ${k}`, v[k] || 'not tagged', 'bt709');
      if (v.color_range === 'pc') no('v.mp4 color_range is pc, should be tv');
      const p = j.packets.filter((x) => x.stream_index === v.index).map((x) => ({ t: Number(x.pts_time), key: x.flags.includes('K') })).sort((a, b) => a.t - b.t);
      frames = p.length; seconds = frames / 60;
      if (Math.abs(p[0].t) > .001) no(`v.mp4 starts at ${p[0].t} s, should be 0`);
      const jump = p.findIndex((x, i) => i && Math.abs(x.t - p[i - 1].t - 1 / 60) > .001); if (jump > 0) no(`v.mp4 is not a constant 60 fps: a gap at frame ${jump}`);
      const keys = p.flatMap((x, i) => (x.key ? [i] : [])); let far = frames - keys.at(-1); keys.forEach((k, i) => { if (i) far = Math.max(far, k - keys[i - 1]); });
      if (keys[0] !== 0) no('v.mp4 does not open on a keyframe'); if (far > 15) no(`v.mp4 keyframes are up to ${far} frames apart, should be 15`);
      const b = fs.readFileSync(at('v.mp4')); let o = 0; const order = []; while (o + 8 <= b.length) { let n = b.readUInt32BE(o); order.push(b.toString('latin1', o + 4, o + 8)); if (n === 1) n = Number(b.readBigUInt64BE(o + 8)); if (n < 8) break; o += n; }
      if (order.indexOf('moov') > order.indexOf('mdat')) no('v.mp4 is not +faststart');
    }
  }
  if (have['a.wav']) {
    const s = probe(at('a.wav'), '-show_streams').streams?.[0];
    if (!s) no('a.wav is not readable');
    else {
      want('a.wav codec', s.codec_name, 'pcm_s16le'); want('a.wav rate', s.sample_rate, '48000'); want('a.wav channels', s.channels, 2);
      if (frames && s.duration_ts !== frames * 800) no(`a.wav is ${s.duration_ts} samples, v.mp4's ${frames} frames need ${frames * 800} (${((s.duration_ts - frames * 800) / 48).toFixed(1)} ms off)`);
    }
  }
  if (have['poster.jpg']) { const s = probe(at('poster.jpg'), '-show_streams').streams?.[0]; want('poster.jpg', `${s?.codec_name} ${s?.width}x${s?.height}`, 'mjpeg 640x360'); }
  if (!have['clip.json']) return bad;

  let c; try { c = JSON.parse(fs.readFileSync(at('clip.json'), 'utf8')); } catch (e) { no(`clip.json does not parse: ${e.message}`); return bad; }
  want('clip.json id', c.id, id); want('clip.json slot', c.slot, id.replace(/-[a-z]$/, ''));
  if (!['Claude', 'Astra', 'Astra and Claude'].includes(c.by)) no(`by is ${c.by}, should be Claude, Astra or Astra and Claude`);
  for (const k of ['name', 'what', 'source']) if (typeof c[k] !== 'string' || !c[k].trim()) no(`${k} is empty`);
  if (typeof c.weak !== 'string') no('weak is missing (it may be an empty text)');
  for (const k of ['name', 'what', 'source', 'weak']) if (/\u2014/.test(c[k] || '')) no(`${k} has an em dash`);
  const words = (c.name || '').trim().split(/\s+/).length; if (words < 2 || words > 6) no(`name has ${words} words, should be three to five`);
  const nums = ['seconds', 'in', 'want', 'min', 'max', 'gain'].filter((k) => !Number.isFinite(c[k])); if (nums.length) no(`not a number: ${nums.join(', ')}`);
  else {
    const e = .02, end = seconds || c.seconds;
    if (seconds && Math.abs(c.seconds - seconds) > e) no(`seconds is ${c.seconds}, v.mp4 is ${seconds.toFixed(3)}`);
    if (c.in < 0) no(`in is ${c.in}`); if (c.min <= 0) no(`min is ${c.min}`);
    if (c.min > c.want + e) no(`min ${c.min} is longer than want ${c.want}`); if (c.max < c.want - e) no(`max ${c.max} is shorter than want ${c.want}`);
    if (c.in + c.want > end + e) no(`in + want = ${(c.in + c.want).toFixed(2)} runs past the end (${end.toFixed(2)})`);
    if (c.in + c.max > end + e) no(`in + max = ${(c.in + c.max).toFixed(2)} runs past the end (${end.toFixed(2)})`);
    if (c.hit !== null && !(Number.isFinite(c.hit) && c.hit >= c.in - e && c.hit <= c.in + c.max + e)) no(`hit is ${c.hit}, should be null or inside in .. in + max`);
    if (!Array.isArray(c.titles)) no('titles is not a list ([] for none)');
    else for (const t of c.titles) {
      const s = t.png && fs.existsSync(at(t.png)) ? probe(at(t.png), '-show_streams').streams?.[0] : null;
      if (!s) no(`title ${t.png} is missing`); else { want(`title ${t.png}`, `${s.codec_name} ${s.width}x${s.height}`, 'png 1920x1080'); if (!/^(rgba|rgba64be)$/.test(s.pix_fmt)) no(`title ${t.png} is ${s.pix_fmt}, should be RGBA`); }
      if (!(Number.isFinite(t.in) && Number.isFinite(t.out) && t.in >= 0 && t.out > t.in && t.out <= c.max + e)) no(`title ${t.png} runs ${t.in} to ${t.out}, should lie inside 0 .. max (${c.max})`);
    }
  }
  return bad;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const a = process.argv.slice(2), ids = a[0] === '--all' ? (fs.existsSync(CLIPS) ? fs.readdirSync(CLIPS).filter((d) => fs.statSync(path.join(CLIPS, d)).isDirectory()).sort() : []) : a.map((x) => path.basename(x));
  if (!ids.length) { console.log(a.length ? 'no clips yet' : 'which clip? <id> or --all'); process.exit(1); }
  let n = 0; for (const id of ids) { const bad = checkClip(id); n += bad.length; console.log(bad.length ? bad.join('\n') : `${id}: ok`); }
  process.exit(n ? 1 : 0);
}
