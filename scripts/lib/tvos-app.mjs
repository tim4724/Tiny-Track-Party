// The app under test, on the Apple TV or the tvOS simulator: launch it, read the
// room it warms, and send it away and back the way a viewer does. Shared by
// `tvos-party-check.mjs` and `check-tvos-race-remote.mjs`.

import { execFile, execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, openSync, readFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';

import { resolveDevicectlId } from './tvos-device.mjs';

export const BUNDLE_ID = 'games.paperballoon.tinytrack';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sh = (cmd, argv) => execFileSync(cmd, argv, { encoding: 'utf8' });
// For whatever runs while a scripted phone is connected: a slow blocking call
// starves its socket, and the relay drops it.
const shAsync = promisify(execFile);

// Keep Xcode products, screenshots and room logs local to this worktree.
const project = fileURLToPath(new URL('../../shells/tvos', import.meta.url));
const projectId = createHash('sha256').update(project).digest('hex').slice(0, 12);
export const testKey = sim => `tvos-${sim ? 'sim' : 'device'}-${projectId}`;

// Resolve a simulator once for the whole check. "booted" can pick another
// worktree's device, including a phone, and xcodebuild has its own default.
export function appTarget(args) {
  const flag = { type: 'boolean' };
  const { values } = parseArgs({ args, options: {
    sim: flag, device: { type: 'string' }, full: flag, keep: flag
  } });
  if (values.device !== undefined && !values.device.trim()) throw new Error('--device needs a UDID');
  if (values.sim && !values.device) values.device = bootedTv();
  return values;
}

function bootedTv() {
  const { devices } = JSON.parse(sh('xcrun', ['simctl', 'list', 'devices', 'available', '-j']));
  const booted = Object.entries(devices).filter(([os]) => os.includes('tvOS'))
    .flatMap(([, list]) => list.filter(d => d.state === 'Booted'));
  if (booted.length !== 1) throw new Error('Boot one Apple TV simulator or select one with --sim --device <udid>');
  return booted[0].udid;
}

export const targetId = ({ sim = false, device } = {}) =>
  device ?? (sim ? bootedTv() : resolveDevicectlId());

/// Start a fresh process after backgroundApp. Reusing the previous simulator
/// process sends its room codes to the previous run's console. A real resume
/// during the check goes through foregroundApp and keeps this console.
export function launchApp(logPath, target = {}) {
  rmSync(logPath, { force: true });
  const out = openSync(logPath, 'w');
  const argv = target.sim
    ? ['simctl', 'launch', '--terminate-running-process', '--console-pty', targetId(target), BUNDLE_ID]
    : ['devicectl', 'device', 'process', 'launch', '--device', targetId(target),
       '--console', '--terminate-existing', BUNDLE_ID];
  const child = spawn('xcrun', argv, { stdio: ['ignore', out, out] });
  closeSync(out);
  child.unref();
  return child;
}

/// The LAST room code the app logged, optionally waiting for one that is not
/// `notThis`. The app prints every room it warms, so a resume appends a second
/// line to the same stream — matching the last rather than the first is what
/// lets one log serve the whole run.
export async function waitForRoom(logPath, timeout = 60000, notThis = null) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (existsSync(logPath)) {
      const all = [...readFileSync(logPath, 'utf8').matchAll(/\[ttp\] room ([A-Za-z0-9]+) — (\S+)/g)];
      const last = all[all.length - 1];
      if (last && (!notThis || last[1] !== notThis)) return { room: last[1], url: last[2] };
    }
    await sleep(500);
  }
  throw new Error(notThis ? 'the app never warmed a room other than ' + notThis
                          : 'the app never logged a room code');
}

/// Send the app to the background, the way a viewer pressing Home does.
///
/// BY LAUNCHING ANOTHER APP, because neither `devicectl` nor `simctl` can press
/// Home on a TV. Backgrounding is the case that matters and a force-kill is NOT
/// a substitute for it: SIGKILL runs no code at all, so it exercises the CRASH
/// path (where the room is supposed to survive and the next launch regathers it)
/// and would report the graceful teardown as broken no matter how well it works.
/// It is also how a check starts COLD: `launchApp`'s `--terminate-existing` is a
/// SIGKILL, so without this first the launch rejoins the previous party's room.
export async function backgroundApp(target = {}) {
  if (target.sim) { await shAsync('xcrun', ['simctl', 'launch', targetId(target), 'com.apple.TVSettings']); return; }
  await shAsync('xcrun', ['devicectl', 'device', 'process', 'launch',
                          '--device', targetId(target), '--terminate-existing', 'com.apple.TVSettings']);
}

/// Bring the game back to the front WITHOUT `--terminate-existing`, so this is a
/// genuine resume of the suspended process rather than a cold launch. The
/// distinction is the whole point: a cold launch would exercise
/// `restoreRoom()`, and what needs proving is what coming back from a
/// backgrounded party does: rejoin a kept room, or warm a fresh one.
export async function foregroundApp(target = {}) {
  if (target.sim) { await shAsync('xcrun', ['simctl', 'launch', targetId(target), BUNDLE_ID]); return; }
  await shAsync('xcrun', ['devicectl', 'device', 'process', 'launch', '--device', targetId(target), BUNDLE_ID]);
}
