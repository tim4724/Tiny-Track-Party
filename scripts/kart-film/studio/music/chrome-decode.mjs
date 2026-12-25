// Does Chrome's decodeAudioData start a song at the same sample as ffmpeg (what check.py measures on)? node scratch/studio/music/chrome-decode.mjs
import { chromium } from '@playwright/test'; import fs from 'node:fs'; import { execFileSync } from 'node:child_process';
const songs = JSON.parse(fs.readFileSync(new URL('../songs.json', import.meta.url)));
const b = await chromium.launch({ args: ['--mute-audio'] }); const p = await b.newPage();
for (const s of songs) {
  const mp3 = fs.readFileSync(s.file).toString('base64');
  const { len, x } = await p.evaluate(async m => { const u = Uint8Array.from(atob(m), c => c.charCodeAt(0)); const a = await new OfflineAudioContext(2, 48000, 48000).decodeAudioData(u.buffer); return { len: a.length, x: [...a.getChannelData(0).subarray(48000 * 30, 48000 * 30 + 4000)] }; }, mp3);
  const f = execFileSync('ffmpeg', ['-v', 'error', '-i', s.file, '-map', '0:a', '-ar', '48000', '-f', 'f32le', '-'], { maxBuffer: 1 << 29 }); const r = new Float32Array(f.buffer, f.byteOffset, f.length >> 2);
  let best = [-2]; for (let d = -3000; d <= 3000; d++) { let xy = 0, xx = 0, yy = 0; for (let i = 0; i < 4000; i++) { const y = r[2 * (48000 * 30 + i + d)]; xy += x[i] * y; xx += x[i] ** 2; yy += y * y; } const c = xy / Math.sqrt(xx * yy); if (c > best[0]) best = [c, d]; }
  console.log(s.id.padEnd(24), 'chrome is', (-best[1] / 48).toFixed(2), 'ms late against ffmpeg, corr', best[0].toFixed(3), 'length diff', ((len - r.length / 2) / 48).toFixed(1), 'ms');
}
await b.close();
