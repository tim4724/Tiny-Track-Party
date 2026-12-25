// One film as an mp4: the picture cut by ffmpeg exactly as the plan says, the sound from the page's own mix in headless Chrome.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { launchBrowser } from '../../scripts/lib/capture.mjs';
import { makePlan } from './app/timeline.js';

export async function render({ data, state, origin, fileOf, dir, out, onProgress = () => {} }) {
  const tell = onProgress || (() => {});
  const plan = makePlan(data, state);
  if (!plan.frames) throw new Error('There is nothing in this film.');
  fs.mkdirSync(dir, { recursive: true });
  const day = new Date(), two = (n) => String(n).padStart(2, '0');
  const file = out || path.join(dir, `trailer-${state.cut || 'own'}-${two(day.getHours())}${two(day.getMinutes())}${two(day.getSeconds())}.mp4`);
  const wav = file.replace(/\.mp4$/, '') + '.wav';

  tell({ done: 0.02, step: 'Mixing the sound' });
  const b = await launchBrowser();
  try {
    const page = await b.page();
    await page.goto(`${origin}/mix.html`);
    await page.waitForFunction(() => window.mixFilm);
    fs.writeFileSync(wav, Buffer.from(await page.evaluate((s) => window.mixFilm(s), state), 'base64'));
  } finally { await b.close(); }

  tell({ done: 0.15, step: 'Cutting the picture' });
  const args = [], graph = [], F = plan.fps;
  for (const [i, s] of plan.segs.entries()) {
    args.push('-i', await fileOf(data.clips.find((c) => c.id === s.clip).video));
    const missing = s.src + s.n - s.clipFrames;                    // a clip shorter than its slot holds its last picture
    graph.push(`[${i}:v]trim=start_frame=${s.src}:end_frame=${s.src + s.n},${missing > 0 ? `tpad=stop_mode=clone:stop=${missing},` : ''}setpts=N/${F}/TB,scale=1280:720,setsar=1[v${i}]`);
  }
  graph.push(plan.segs.map((_, i) => `[v${i}]`).join('') + `concat=n=${plan.segs.length}:v=1:a=0[c0]`);
  for (const [k, t] of plan.titles.entries()) {
    const n = plan.segs.length + k, len = t.n / F, fade = Math.min(0.2, len / 2), out = t.hold ? '' : `fade=t=out:st=${len - fade}:d=${fade}:alpha=1,`;
    args.push('-loop', '1', '-framerate', String(F), '-t', String(len + (t.hold ? 0.1 : 0)), '-i', await fileOf(t.png));
    graph.push(`[${n}:v]scale=1280:720:out_color_matrix=bt709:out_range=tv,format=yuva420p,fade=t=in:st=0:d=${fade}:alpha=1,${out}setpts=PTS+${t.f0 / F}/TB[t${k}]`);
    graph.push(`[c${k}][t${k}]overlay=eof_action=pass[c${k + 1}]`);
  }
  args.push('-i', wav, '-filter_complex', graph.join(';'), '-map', `[c${plan.titles.length}]`, '-map', `${plan.segs.length + plan.titles.length}:a`,
    '-r', String(F), '-frames:v', String(plan.frames), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '17', '-pix_fmt', 'yuv420p',
    '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-c:a', 'aac', '-b:a', '256k', '-movflags', '+faststart', '-progress', 'pipe:1', file);
  await new Promise((ok, no) => {
    const ff = spawn('ffmpeg', ['-v', 'error', '-y', ...args]);
    let err = '', made = 0;
    ff.stderr.on('data', (d) => { err += d; });
    ff.stdout.on('data', (d) => { const m = [...String(d).matchAll(/frame=\s*(\d+)/g)].at(-1); if (m) { made = +m[1]; tell({ done: 0.15 + 0.84 * Math.min(1, m[1] / plan.frames), step: 'Cutting the picture' }); } });
    ff.on('close', (c) => {
      if (c) no(new Error(err || `ffmpeg ${c}`));
      else if (made !== plan.frames) no(new Error(`The film has ${made} pictures instead of ${plan.frames}: a clip was probably being rewritten. Please try again.`));
      else ok();
    });
  });
  fs.rmSync(wav);
  fs.writeFileSync(file.replace(/\.mp4$/, '') + '.json', JSON.stringify({ state, plan }, null, 1));
  return { file, seconds: plan.seconds, step: 'Done' };
}
