// Photograph the Android TV app, one shot per gallery scenario, into
// public/assets/shots/androidtv/ — from the box or the AVD, whichever ran last;
// each row records which (`deviceKind`).
//
//   npm run shots:androidtv                 # the paired TV box
//   npm run shots:androidtv-emu             # the Television_4K_Android_TV AVD
//   node scripts/capture-shots-androidtv.mjs --serial emulator-5554 --only lobby-cup
//   ... --out <dir>     # lossless proof shots there, no tracked file touched
//   ... --store         # the store cards too, which are the live listing
//   ... --lang de       # the app in that language (with --out)
//
// How the app side works — the intent extras, the TtpShot readiness protocol,
// and why `am start -S` is safe here and nowhere else — is
// shells/androidtv/CLAUDE.md §The screenshot harness.
//
// WEBP AT 1280 WIDE (store cards: STORE_SHOT), matching the other two columns
// exactly (see scripts/lib/shots.mjs). The 4K AVD screencaps at 3840x2160 and a
// TV box at its own panel size; both land on the same stored geometry, so
// side-by-side and difference mode line up with no rescale in the page.

import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { CAPTURED_SCENARIOS } from '../public/shared/galleryScenarios.js';
// The launch vocabulary (Scenarios.kt's spellings; no manifest to read them
// from) has one script-side home: lib/androidtv-bench.mjs. A rename touches
// Scenarios.kt and that module, nothing here.
import { ACTIVITY, EXTRA_HOLD, EXTRA_PLAYERS, EXTRA_SCENARIO, EXTRA_SEED, EXTRA_TRACK, PACKAGE } from './lib/androidtv-bench.mjs';
import { ADB } from './lib/androidtv-device.mjs';
import { gitSha, mergeShots, proofDir, shotArgs, tvScenarios, writeProof, writeShot } from './lib/shots.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

const PLATFORM = 'androidtv';
const args = shotArgs(PLATFORM);
const EMU = !!args.emu;
const LEG = EMU ? 'androidtv-emu' : 'androidtv-device';
const OUT_W = parseInt(args.outWidth, 10) || 1280;
// Generous, and it is the SCENE that needs it: a cold launch compiles shaders and
// bakes a 2048x2048 shadow map before the first frame, and the chained-start card
// races most of a lap before it signals.
const READY_TIMEOUT_MS = parseInt(args.timeout, 10) || 90_000;
// Shots retaken when the render scale moved under the camera (scaleMoveCount).
// Two: the rule holds a rung for a few seconds, so a second retake is already
// clear of the move that spoiled the first.
const RETAKES = 2;

const scenarios = tvScenarios(CAPTURED_SCENARIOS, args);
const proof = proofDir(args);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function adb(serial, adbArgs, opts = {}) {
  return execFileSync(ADB, ['-s', serial, ...adbArgs],
    { encoding: opts.buffer ? 'buffer' : 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });
}

/**
 * Which box to photograph.
 *
 * The device half matches `ro.build.characteristics` the way
 * `scripts/lib/androidtv-device.mjs` does — and the emulator half is separate for
 * the reason that module documents: an AVD answers `emulator`, not `tv`, so
 * loosening that match to include it would hand a phone on the desk a
 * leanback-only APK. Two flags, one rule each.
 */
function resolveSerial() {
  if (typeof args.serial === 'string') return args.serial;
  const lines = execFileSync(ADB, ['devices'], { encoding: 'utf8' })
    .split('\n').slice(1)
    .map((l) => l.trim().split(/\s+/))
    .filter((p) => p[1] === 'device')
    .map((p) => p[0]);
  if (!lines.length) throw new Error('no adb device — is the TV on the network, or the AVD booted?');

  const matches = lines.filter((serial) => {
    if (serial.startsWith('emulator-')) return EMU;
    if (EMU) return false;
    const chars = adb(serial, ['shell', 'getprop', 'ro.build.characteristics']).trim();
    return /\btv\b/.test(chars);
  });
  if (!matches.length) {
    throw new Error(
      `no ${EMU ? 'emulator' : 'Android TV device'} among: ${lines.join(', ')}\n` +
      '  pass --serial <id> to name one explicitly');
  }
  if (matches.length > 1) {
    throw new Error(`several candidates (${matches.join(', ')}) — pass --serial <id>`);
  }
  return matches[0];
}

/**
 * IS THE BOX RUNNING THE TREE THIS IS STAMPING THE SHOTS WITH? This script never
 * builds or installs, and a stale install photographs perfectly.
 * app/build.gradle.kts puts the short sha in versionName for exactly this check.
 * Only the sha is compared — the device stamps `-dirty` and gitSha() does not,
 * so a dirty tree can be verified no further than "built from this commit".
 */
function assertBuildMatchesTree(serial) {
  const dump = adb(serial, ['shell', 'dumpsys', 'package', PACKAGE]);
  const onBox = dump.match(/versionName=(\S+)/)?.[1];
  if (!onBox) throw new Error(`${PACKAGE} is not installed on ${serial} — npm run build:androidtv -- release install`);
  const tree = gitSha(ROOT);
  if (onBox.includes(tree) || tree === 'unknown') return;
  throw new Error(
    `the box is running ${onBox} but this tree is ${tree}, and the shots would be\n` +
    '  stamped with the tree — install first:\n' +
    '    npm run build:androidtv -- release install');
}

/** What the gallery prints under the shot, so two boxes are told apart on sight. */
function deviceName(serial) {
  const prop = (k) => adb(serial, ['shell', 'getprop', k]).trim();
  if (EMU) return prop('ro.kernel.qemu.avd_name') || prop('ro.boot.qemu.avd_name') || 'Android TV emulator';
  return [prop('ro.product.brand'), prop('ro.product.model')].filter(Boolean).join(' ') || 'Android TV';
}

/**
 * Launch one scenario and wait for the app to say it is standing.
 *
 * Polls `logcat -d -s TtpShot:I` rather than tailing a spawned process: the whole
 * conversation is two lines, and a detached tail is one more thing to leak when a
 * capture is interrupted. Both logcat formats are matched — `-v brief` prints
 * `I/TtpShot( 123): …` and the default threadtime prints `… I TtpShot : …` — because
 * a one-format parser reads a healthy run as a timeout.
 */
async function stand(serial, scenario) {
  adb(serial, ['logcat', '-c']);
  const extras = ['--es', EXTRA_SCENARIO, scenario.id];
  // The circuit each card names is the SHARED TABLE's, not this script's — and so
  // is the seat count, which `scenarioQuery` puts on the web's URL from the same
  // key. `--ei`, an INT extra: `--es` hands getIntExtra a String and it answers
  // the default without a word.
  if (scenario.params?.track) extras.push('--es', EXTRA_TRACK, String(scenario.params.track));
  if (scenario.params?.players) {
    extras.push('--ei', EXTRA_PLAYERS, String(scenario.params.players));
  }
  if (scenario.params?.seed != null) extras.push('--ei', EXTRA_SEED, String(scenario.params.seed));
  // The card's race moment. adb joins its arguments into ONE remote shell line,
  // so the JSON goes single-quoted or the device shell eats its quotes and braces.
  if (scenario.hold) extras.push('--es', EXTRA_HOLD, `'${JSON.stringify(scenario.hold)}'`);
  adb(serial, ['shell', 'am', 'start', '-S', '-n', ACTIVITY, ...extras]);

  // A held card waits for its race moment inside the app (up to its own 180 s).
  const deadline = Date.now() + (scenario.hold ? Math.max(READY_TIMEOUT_MS, 200_000) : READY_TIMEOUT_MS);
  // `TtpShot:V` — ONE filterspec, and the level is the lowest rather than `I`,
  // because both of those cost a whole capture the first time round. Passing
  // several specs after `-s` (`-s TtpShot:I TtpShot:W TtpShot:E`) makes adb print
  // NOTHING AT ALL rather than complaining, so every scenario timed out at 90 s
  // while the device log plainly held its `ready` line: eighteen boards, none
  // written, no error anywhere. `V` then admits the warn/error lines that the
  // three-spec version was reaching for.
  const verdict = new RegExp(`TtpShot\\s*[(:][^)]*[):]?\\s*(ready|unsupported|failed) ${scenario.id}\\b`);
  while (Date.now() < deadline) {
    await sleep(400);
    const hit = adb(serial, ['logcat', '-d', '-s', 'TtpShot:V']).match(verdict);
    if (hit) return hit[1];
  }
  return 'timeout';
}

/**
 * How many times the render scale has moved since `logcat -c`.
 *
 * THE CAMERA MUST NOT LAND ON A RUNG MOVE. The adaptive scale moves the buffer
 * while the engine's backend thread may still hold a frame recorded for the OLD
 * size, and that frame lands in the new, smaller buffer as the bottom-left
 * corner of the picture blown up to the screen — one cell of a four-cell race
 * over the whole surface, which reads as a rendering bug and is not one
 * (DisplayHost.kt, the frame callback: the shell accepts that one-vsync flash
 * rather than pay for a drain at every step). The race cards' first move lands
 * where `ready` does, so the shot would catch it. The move is logged; a shot
 * with a move under it is retaken.
 */
function scaleMoveCount(serial) {
  return (adb(serial, ['logcat', '-d', '-s', 'DisplayHost:I']).match(/render scale ->/g) || []).length;
}

async function main() {
  const serial = resolveSerial();
  const name = deviceName(serial);
  console.log(`==> ${LEG}: ${serial} (${name})`);
  assertBuildMatchesTree(serial);

  // A SLEEPING BOX NEVER CREATES A SURFACE: the app boots, logs its version and
  // sits there, which reads exactly like a hung room and photographs as black.
  adb(serial, ['shell', 'input', 'keyevent', 'KEYCODE_WAKEUP']);

  // THE EMULATOR'S VULKAN IS NOT WORTH PHOTOGRAPHING. With no host passthrough
  // it is guest-side software Lavapipe, which hands back vkMapMemory'd
  // host-visible memory with PROT_NONE holes in it, so a scene build's first
  // readPixels SIGSEGVs (seen on a bake's readback; not re-verified since that
  // bake was removed) in code upstream Filament would run identically — left alone, VulkanPolicy's
  // boot canary still lands every fresh AVD on GL, but only after two dead
  // launches that read as capture flakes. The AVD lane exists to exercise the
  // arm64 SLICE (the JNI bridge, Bionic, the engine), not that driver — so pin
  // GL up front. The BOX lane must never do this: photographing the shipping
  // configuration is the point there.
  const vkWas = EMU && adb(serial, ['shell', 'getprop', 'debug.ttp.vk']).trim();

  // A STILL IS SHOT AT THE PANEL'S OWN SIZE. The adaptive render scale exists to
  // hold 60 fps, which a photograph does not need, and on a slow box or an
  // emulator it steps the buffer down (and moves it under the camera) mid-card.
  // `debug.ttp.scale` pins it (PerfDebug.kt, polled live); whatever the box had
  // before is put back, so a capture never leaves a real TV pinned.
  const scaleWas = adb(serial, ['shell', 'getprop', 'debug.ttp.scale']).trim();
  // The tracked gallery is English, whatever the TV speaks.
  const speaks = adb(serial, ['shell', 'getprop', 'persist.sys.locale']).trim() || 'en';
  const lang = args.lang || (speaks.startsWith('en') ? null : 'en');
  const sha = gitSha(ROOT);
  const tmp = path.join(os.tmpdir(), `ttp-shot-${LEG}-${process.pid}.png`);
  const entries = [];

  try {
    if (EMU) adb(serial, ['shell', 'setprop', 'debug.ttp.vk', '-1']);
    adb(serial, ['shell', 'setprop', 'debug.ttp.scale', '1.0']);
    if (lang) adb(serial, ['shell', 'cmd', 'locale', 'set-app-locales', PACKAGE, '--locales', lang]);
    for (const scenario of scenarios) {
      const verdict = await stand(serial, scenario);
      if (verdict !== 'ready') {
        // Not a throw. `unsupported` is a screen this platform deliberately does not
        // have; a timeout or a failure is worth shouting about but must not cost the
        // fifteen boards that would have worked.
        console.warn(`  ${scenario.id.padEnd(18)} ${verdict}`);
        if (verdict !== 'unsupported') process.exitCode = 1;
        continue;
      }
      let moves = scaleMoveCount(serial);
      for (let take = 0; ; take++) {
        fs.writeFileSync(tmp, adb(serial, ['exec-out', 'screencap', '-p'], { buffer: true }));
        const now = scaleMoveCount(serial);
        if (now === moves) break;
        const gaveUp = take === RETAKES;
        console.warn(`  ${scenario.id.padEnd(18)} ${gaveUp
          ? 'still moving after the retakes — this shot may be on a move'
          : 're-shot: the render scale moved under the camera'}`);
        if (gaveUp) break;
        moves = now;
      }
      if (proof) { writeProof(proof, scenario, tmp); continue; }
      const shot = await writeShot(ROOT, PLATFORM, scenario, tmp, OUT_W);
      entries.push({
        scenario: scenario.id,
        platform: PLATFORM,
        ...shot,
        capturedAt: new Date().toISOString(),
        gitSha: sha,
        deviceName: name,
        // Never the serial: a TV box's is its LAN address, and the manifest is published.
        deviceKind: EMU ? 'emulator' : 'device'
      });
      console.log(`  ${scenario.id.padEnd(18)} ${String(shot.bytes).padStart(7)} B`);
    }
  } finally {
    fs.rmSync(tmp, { force: true });
    adb(serial, ['shell', 'setprop', 'debug.ttp.scale', scaleWas || "''"]);
    if (EMU) adb(serial, ['shell', 'setprop', 'debug.ttp.vk', vkWas || "''"]);
    if (lang) adb(serial, ['shell', 'cmd', 'locale', 'set-app-locales', PACKAGE]);
  }

  if (proof) return;
  mergeShots(ROOT, PLATFORM, entries);
  console.log(`==> ${entries.length} ${PLATFORM} shots -> public/assets/shots/${PLATFORM}/`);
}

main().catch((e) => { console.error(e.message); process.exit(1); });
