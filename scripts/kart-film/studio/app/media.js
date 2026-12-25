// Fetching and decoding: every file once.
import { demux } from './demux.js';
const once = new Map();
const keep = (key, make) => {
  if (!once.has(key)) once.set(key, make().catch((e) => { once.delete(key); throw e; }));
  return once.get(key);
};
async function bytes(url, tries = 4) {              // simple file servers drop connections when thirty files are asked for at once
  try {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`${url}: ${r.status}`);
    return await r.arrayBuffer();
  } catch (e) {
    if (tries <= 1) throw e;
    await new Promise((ok) => setTimeout(ok, 400 * (5 - tries)));
    return bytes(url, tries - 1);
  }
}
export const loadVideo = (clip) => keep(clip.video, async () => { const buf = await bytes(clip.video); return { buf, ...demux(buf) }; });
export const loadImage = (url) => keep(url, async () => createImageBitmap(new Blob([await bytes(url)])));

// marked: the static page's mp3s carry a click at .1 s and the sound .25 s after it (server.mjs says why).
export const loadSound = (url, marked) => keep(url, async () => {
  const buffer = await new OfflineAudioContext(2, 1, 48000).decodeAudioData(await bytes(url));
  if (!marked) return { buffer, lead: 0 };
  const d = buffer.getChannelData(0);
  let at = 0;
  for (let i = 0; i < 0.3 * buffer.sampleRate; i++) if (Math.abs(d[i]) > Math.abs(d[at])) at = i;
  return { buffer, lead: at / buffer.sampleRate + 0.25 };
});
// Songs are long: keep only the last two decoded.
const songs = [];
export function loadSong(song, marked) {
  songs.splice(0, songs.length, ...songs.filter((u) => u !== song.url), song.url);
  while (songs.length > 2) once.delete(songs.shift());
  return loadSound(song.url, marked);
}

export async function loadBuffers(data, plan, onStep = () => {}) {
  const clipOf = (id) => data.clips.find((c) => c.id === id), clips = {};
  let done = 0; const total = plan.segs.length + 1, step = (x) => { onStep(++done, total); return x; };
  const [song] = await Promise.all([
    plan.song && loadSong(data.songs.find((s) => s.id === plan.song.id), data.marked).then(step),
    ...plan.segs.map(async (s) => { clips[s.clip] = await loadSound(clipOf(s.clip).sound, data.marked); step(); })
  ]);
  return { song, clips };
}
