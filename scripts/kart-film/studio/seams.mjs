// From which bar line of a song to which other one can the music jump without anybody noticing?
// table[i][j]: 1 = the bars before and after both lines carry the same chords at the same loudness, 0 = nothing in common.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const SR = 8000;

export async function seams(wav, song) {
  const { stdout } = await promisify(execFile)('ffmpeg', ['-v', 'error', '-i', wav, '-ac', '1', '-ar', String(SR), '-f', 'f32le', '-'], { encoding: 'buffer', maxBuffer: 1e9 });
  const x = new Float32Array(stdout.buffer.slice(stdout.byteOffset, stdout.byteOffset + stdout.length));
  const beat = 60 / song.bpm, per = song.beatsPerBar || 4, bars = Math.floor((x.length / SR - song.beat0) / (beat * per));
  // Per beat the strength of the twelve notes (four octaves, Goertzel), minus the song's average: what is left is the chord.
  const n = Math.floor(beat * SR), notes = Array.from({ length: 48 }, (_, k) => 2 * Math.cos(2 * Math.PI * 110 * 2 ** (k / 12) / SR));
  const chroma = Array.from({ length: bars * per }, (_, b) => {
    const from = Math.round((song.beat0 + b * beat) * SR), c = new Float64Array(12);
    notes.forEach((q, k) => { let s1 = 0, s2 = 0; for (let i = from; i < from + n; i++) { const s = (x[i] || 0) + q * s1 - s2; s2 = s1; s1 = s; } c[k % 12] += Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - q * s1 * s2)); });
    const len = Math.hypot(...c) || 1; return c.map((v) => v / len);
  });
  const mean = Array.from({ length: 12 }, (_, k) => chroma.reduce((a, c) => a + c[k], 0) / chroma.length);
  const bar = Array.from({ length: bars }, (_, i) => { const v = chroma.slice(i * per, (i + 1) * per).flatMap((c) => [...c].map((y, k) => y - mean[k])), len = Math.hypot(...v) || 1; return v.map((y) => y / len); });
  const loud = Array.from({ length: bars }, (_, i) => { let e = 1e-9; const a = Math.round((song.beat0 + i * per * beat) * SR), m = Math.round(per * beat * SR); for (let k = a; k < a + m; k++) e += (x[k] || 0) ** 2; return 10 * Math.log10(e / m); });
  const like = (i, j) => (i < 0 || j < 0 || i >= bars || j >= bars ? 0 : bar[i].reduce((a, v, k) => a + v * bar[j][k], 0) - Math.max(0, Math.abs(loud[i] - loud[j]) - 1) * 0.1);
  return Array.from({ length: bars }, (_, i) => Array.from({ length: bars }, (_, j) => Math.max(0, Math.round(100 * (like(i - 1, j - 1) + like(i, j)) / 2)) / 100));
}
