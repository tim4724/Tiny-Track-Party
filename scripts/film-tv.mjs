// Film a TV app, both layers (the 3D scene and the chrome over it).
//
//   node scripts/film-tv.mjs --platform androidtv --serial <id>   --out film.mp4
//   node scripts/film-tv.mjs --platform tvos      --device <udid> --out film.mp4
//        [--seconds 10] [--scenario chain [--players 4] [--track id] [--seed n]] [--shots]
//
// Without `--scenario` it films what is on the screen. With it, the recorder
// starts first and the scenario is launched under it, so the film holds the launch.
// The target is always named: several sessions' boxes and simulators are attached.
//
// Recorders: `adb screenrecord` on an emulator (at most 180 s), scrcpy on a box,
// `simctl io recordVideo` on a tvOS simulator. A physical Apple TV has none.
// recordVideo once lost the top overlay, so a tvOS film also leaves
// <out>.check.png, a screenshot from the middle of the take: compare them.
// `--shots` films a simulator from screenshots instead, about 18 frames a second
// with their real times kept.
//
// A film shows the order of things, never their cost: the recorder takes frames,
// and recordVideo writes one only when the picture changes.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { parseArgs, promisify } from 'node:util';
import { ACTIVITY, EXTRA_PLAYERS, EXTRA_SCENARIO, EXTRA_SEED, EXTRA_TRACK, sleep } from './lib/androidtv-bench.mjs';
import { ADB } from './lib/androidtv-device.mjs';
import { BUNDLE_ID } from './lib/tvos-app.mjs';

process.env.LC_ALL = 'C';   // ffmpeg refuses a decimal comma
const run = promisify(execFile);
const value = { type: 'string' };
const { values: args } = parseArgs({ options: {
  platform: value, serial: value, device: value, out: value, seconds: value,
  scenario: value, players: value, track: value, seed: value, shots: { type: 'boolean' }
} });
const TVOS = args.platform === 'tvos';
const target = TVOS ? args.device : args.serial;
if (!['androidtv', 'tvos'].includes(args.platform) || !target?.trim() || !args.out?.trim()) {
  throw new Error('usage: film-tv.mjs --platform androidtv --serial <id> | --platform tvos --device <udid>, --out <mp4>');
}
if (target === 'booted') throw new Error('--device: name the simulator');
const OUT = path.resolve(args.out);
const SECONDS = Number(args.seconds ?? 10);
if (!Number.isFinite(SECONDS) || SECONDS <= 0) throw new Error('--seconds must be positive');
fs.mkdirSync(path.dirname(OUT), { recursive: true });

const simctl = (verb, ...rest) => run('xcrun', ['simctl', verb, target, ...rest]);
const screenshot = (file, type) => simctl('io', 'screenshot', `--type=${type}`, file);

const asked = typeof args.scenario === 'string'
  ? [[EXTRA_SCENARIO, args.scenario], [EXTRA_PLAYERS, Number(args.players) || 4],
    [EXTRA_TRACK, args.track], [EXTRA_SEED, args.seed === undefined ? undefined : Number(args.seed)]]
    .filter(([, v]) => v !== undefined)
  : null;

async function launch() {
  if (!asked) return;
  if (TVOS) {
    // Both shells read the same names. In English, as the gallery is, whatever
    // the simulator speaks.
    await simctl('launch', BUNDLE_ID, ...asked.flatMap(([k, v]) => [`-${k}`, String(v)]),
      '-tinytrack_sound_muted_v1', 'YES', '-AppleLanguages', '(en)');
  } else {
    await run(ADB, ['-s', target, 'shell', 'am', 'start', '-S', '-n', ACTIVITY,
      ...asked.flatMap(([k, v]) => [typeof v === 'number' ? '--ei' : '--es', k, String(v)])]);
  }
}

/** A recorder that ends by itself after SECONDS, with the scenario launched under it. */
async function record(cmd, argv) {
  const child = spawn(cmd, argv, { stdio: ['ignore', 'inherit', 'inherit'] });
  const ended = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', (code) => (code ? reject(new Error(`${cmd} exited ${code}`)) : resolve()));
  });
  await Promise.race([ended, sleep(1000)]);   // until it is recording
  await launch();
  await ended;
}

async function filmAndroid() {
  if (!target.startsWith('emulator-')) {
    await record('scrcpy', ['--serial', target, '--record', OUT, '--no-window', '--no-playback',
      '--no-audio', '--no-control', '--time-limit', String(SECONDS)]);
    return;
  }
  // The emulator encodes on the same CPUs that run the race. Record tours
  // at the gallery's delivery size to keep up during the fade.
  const size = args.scenario === 'screen-tour' ? '1280x720' : '1920x1080';
  const remote = `/sdcard/ttp-film-${randomUUID()}.mp4`;
  try {
    await record(ADB, ['-s', target, 'shell', 'screenrecord', '--time-limit', String(SECONDS),
      '--size', size, '--bit-rate', '12000000', remote]);
    await run(ADB, ['-s', target, 'pull', remote, OUT]);
  } finally {
    await run(ADB, ['-s', target, 'shell', 'rm', '-f', remote]);
  }
}

async function filmSimulator() {
  const child = spawn('xcrun', ['simctl', 'io', target, 'recordVideo', '--codec=h264', '--force', OUT],
    { stdio: ['ignore', 'inherit', 'pipe'] });
  const ended = new Promise((resolve) => child.on('exit', resolve));
  // It says so on stderr once it records.
  await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', (code) => reject(new Error(`recordVideo exited ${code}`)));
    child.stderr.on('data', (d) => { if (/Recording started/.test(d)) resolve(); });
  });
  try {
    await launch();
    await sleep(SECONDS * 500);
    await screenshot(`${OUT}.check.png`, 'png');
    await sleep(SECONDS * 500);
  } finally {
    child.kill('SIGINT');   // it writes the file on this
    await ended;
  }
}

async function filmShots() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ttp-film-'));
  const shots = [];
  await launch();
  const end = Date.now() + SECONDS * 1000;
  // One screenshot takes about 0.22 s, so four loops, staggered across one.
  await Promise.all([0, 1, 2, 3].map(async (w) => {
    await sleep(w * 55);
    for (let i = 0; Date.now() < end; i++) {
      const file = path.join(dir, `${w}-${i}.jpg`);
      await screenshot(file, 'jpeg');
      shots.push({ file, at: fs.statSync(file).mtimeMs });
    }
  }));
  shots.sort((x, y) => x.at - y.at);
  const list = path.join(dir, 'list.txt');
  fs.writeFileSync(list, shots.map(({ file, at }, i) =>
    `file '${file}'\nduration ${(((shots[i + 1]?.at ?? at + 66) - at) / 1000).toFixed(3)}\n`).join('')
    + `file '${shots.at(-1).file}'\n`);
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list,
    '-fps_mode', 'vfr', '-c:v', 'libx264', '-crf', '18', '-pix_fmt', 'yuv420p', OUT], { stdio: 'inherit' });
  fs.rmSync(dir, { recursive: true });
  console.log(`${shots.length} screenshots`);
}

if (TVOS && asked) {
  // Never `launch --terminate-running-process`: tvOS's way back to the home screen
  // lands after the new launch and puts it in the background.
  await simctl('terminate', BUNDLE_ID).catch(() => { /* not running */ });
  await sleep(2000);
}
await (!TVOS ? filmAndroid() : args.shots ? filmShots() : filmSimulator());
console.log(`-> ${OUT}`);
