/* global window, document */
// Film the web's screens changing: the `chain` preview (welcome, lobby, START,
// countdown, race, flag, board, next grid, podium) at 60 fps, as the reference a
// TV's film is held against (scripts/film-tv.mjs).
//
// Offline, one frame at a time, so no frame is late or lost: the scene runs on
// the capture seam's frame gate. The boards' beats are browser timers, so the
// page's clock is stepped along with it, as tests/e2e/gallery-chain.spec.js does.
//
//   node scripts/film-ui.mjs [--out web-chain.mp4] [--seconds 40] [--players 4]
//   node scripts/film-ui.mjs --tour    # short Screens gallery run, through the final
//
// The default length runs past the first board into the second race.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { args, displayURL, hideChrome, installFrameGate, launchBrowser, serveApp } from './lib/capture.mjs';
import { prepareTour } from './lib/screen-tour.mjs';

const a = args();
const FPS = a.tour ? 30 : 60;
const OUT = path.resolve(typeof a.out === 'string' ? a.out : a.tour ? 'scratch/films/web.mp4' : 'scratch/films/web-chain.mp4');
const FRAMES = (Number(a.seconds) || (a.tour ? 60 : 40)) * FPS;
fs.mkdirSync(path.dirname(OUT), { recursive: true });

const app = await serveApp();
const browser = await launchBrowser({ fixedFrames: true });
try {
  const page = await browser.page({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  const t0 = Date.now();
  await page.clock.install({ time: t0 });
  // The clock brings a requestAnimationFrame of its own, so the gate goes in again over it.
  await installFrameGate(page);
  if (a.tour) {
    await prepareTour(page, app.port, FPS);
  } else {
    await page.goto(displayURL(app.port, { scenario: 'chain', players: Number(a.players) || 4, fixedstep: FPS }));
    await page.waitForFunction(() => window.__preview?.phase && window.__scene.sceneBuilt(),
      null, { polling: 100, timeout: 60000 });
  }
  await page.evaluate(() => document.fonts.ready);
  await hideChrome(page);
  await page.clock.pauseAt(t0 + 120000);

  const ff = spawn('ffmpeg', [
    '-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', '-',
    '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p',
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-movflags', '+faststart', OUT
  ], { stdio: ['pipe', 'ignore', 'inherit'] });
  const done = new Promise((resolve, reject) => ff.on('exit', (code) => (code ? reject(new Error(`ffmpeg exited ${code}`)) : resolve())));
  const at = (i) => Math.round((i * 1000) / FPS);
  let phase = '', frames = 0;
  for (let i = 0; i < FRAMES; i++) {
    await page.clock.runFor(at(i + 1) - at(i));
    const now = await page.evaluate(async (hz) => {
      const s = window.__scene;
      const step = await window.__tourStep?.();
      s.start();
      if (!step) s.pauseAfterFrame();
      window.__pump(1000 / hz);
      // A build costs the film no time, as a cover would hide it.
      if (!s.sceneBuilt()) await s._rebuilding;
      return step || `${window.__preview.phase()} ${window.__preview.leg()}`;
    }, FPS);
    if (now !== phase) console.log(`  ${(i / FPS).toFixed(2)} s  ${phase = now}`);
    if (now === 'done') break;
    const jpeg = await page.screenshot({ type: 'jpeg', quality: 96 });
    if (!ff.stdin.write(jpeg)) await new Promise((r) => ff.stdin.once('drain', r));
    frames++;
  }
  ff.stdin.end();
  await done;
  if (a.tour && phase !== 'done') throw new Error(`The tour stopped at ${phase} before returning to the lobby`);
  console.log(`${frames} frames -> ${OUT}`);
} finally {
  await browser.close();
  app.close();
}
