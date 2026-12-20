// Cut one recorded run for /gallery-shots.html. See README for the capture
// commands. Choose the ranges per take because scene builds vary by device.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { ROOT } from './lib/capture.mjs';
import { gitSha, readManifest, shotDir, writeManifest } from './lib/shots.mjs';
import { SHOT_PLATFORMS } from '../public/shared/galleryScenarios.js';

const value = { type: 'string' };
const { values: { platform, input, keep, finish, poster, device } } = parseArgs({ options: {
  platform: value, input: value, keep: value, finish: value, poster: value, device: value
} });
if (!SHOT_PLATFORMS.includes(platform) || !input || !keep || !device?.trim()) {
  throw new Error('Specify --platform, --input, --device, --keep start-end[,start-end…], --finish and --poster');
}
const ranges = keep.split(',').map(part => {
  const pair = part.split('-').map(Number);
  if (pair.length !== 2 || !(pair[0] >= 0 && pair[1] > pair[0] && Number.isFinite(pair[1]))) {
    throw new Error(`Invalid seconds to keep: ${part}`);
  }
  return pair;
});
const seconds = file => Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries',
  'format=duration', '-of', 'default=nw=1:nk=1', file], { encoding: 'utf8' }).trim());
const length = seconds(input);
if (ranges.some(([from, to], i) => to > length || (i && from < ranges[i - 1][1]))) {
  throw new Error(`Keep ranges must be in order and within the ${length}s recording`);
}

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ttp-tour-'));
const video = path.join(temp, 'screen-tour.mp4');
const still = path.join(temp, 'screen-tour.jpg');
const ffmpeg = args => execFileSync('ffmpeg', ['-v', 'error', ...args], { stdio: 'inherit' });
try {
  // Sample the TV's variable timestamps before cutting, so even a long
  // pause with no new frames keeps its duration.
  const fps = 30;
  const select = ranges.map(([from, to]) =>
    `between(n,${Math.round(from * fps)},${Math.round(to * fps) - 1})`).join('+');
  const edit = `fps=${fps},select='${select}',setpts=N,scale=1280:720:flags=lanczos,setsar=1`;
  ffmpeg(['-i', input, '-map', '0:v:0', '-vf', edit, '-an', '-map_metadata', '-1',
    '-c:v', 'libx264', '-crf', '20', '-preset', 'slow', '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart', video]);
  const duration = seconds(video);
  if (![finish, poster].every(t => t && Number(t) >= 0 && Number(t) < duration)) {
    throw new Error(`--finish and --poster are seconds in the edited ${duration}s tour`);
  }
  ffmpeg(['-ss', poster, '-i', video, '-frames:v', '1', '-vf', 'scale=720:-2', '-q:v', '3', still]);
  const dir = shotDir(ROOT, platform);
  fs.mkdirSync(dir, { recursive: true });
  for (const f of [video, still]) fs.copyFileSync(f, path.join(dir, path.basename(f)));
  const entry = {
    platform, file: `${platform}/${path.basename(video)}`, poster: `${platform}/${path.basename(still)}`,
    deviceName: device, duration, finish: Number(finish), bytes: fs.statSync(video).size,
    capturedAt: fs.statSync(input).mtime.toISOString(), gitSha: gitSha(ROOT)
  };
  const manifest = readManifest(ROOT);
  const tours = (manifest.tours || []).filter(t => t.platform !== platform);
  tours.push(entry);
  tours.sort((a, b) => SHOT_PLATFORMS.indexOf(a.platform) - SHOT_PLATFORMS.indexOf(b.platform));
  writeManifest(ROOT, { ...manifest, tours });
  console.log(entry);
} finally {
  fs.rmSync(temp, { recursive: true });
}
