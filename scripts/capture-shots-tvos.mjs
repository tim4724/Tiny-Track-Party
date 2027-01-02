// Photograph the Apple TV, one shot per gallery scenario, into
// public/assets/shots/tvos/ — from the device or the simulator, whichever ran
// last; each row records which (`deviceKind`).
//
//   npm run shots:tvos          # the paired device, "Spielzimmer"
//   npm run shots:tvos-sim      # the Apple TV 4K simulator
//   node scripts/capture-shots-tvos.mjs --device <udid> --only lobby-cup,podium
//   ... --out <dir>     # lossless proof shots there, no tracked file touched
//   ... --store         # the store cards too, which are the live listing
//   ... --lang de       # the app in that language (with --out; Chinese is zh-Hans)
//
// WHY XCUITEST AND NOT SOMETHING SIMPLER. There is no screenshot verb for a real
// Apple TV. `xcrun devicectl device` offers copy/info/install/notification/
// orientation/process/reboot/sysdiagnose/uninstall and nothing else — `strings
// devicectl | grep -i screenshot` is empty. The device advertises
// `com.apple.coredevice.feature.viewdevicescreen`, but that is Xcode's
// interactive mirroring window with no CLI entry point. `simctl io screenshot`
// covers the simulator only.
//
// THE DECISIVE FACT, checked on this exact hardware before any of it was built:
// XCUIScreen.main.screenshot() captures the CAMetalLayer's contents composited
// with the UIKit chrome over it. A magenta-clearing Metal view under a white
// label came back as a magenta PNG with the label on top, from the physical
// A10X box. Had that come back black, this whole approach would have been dead
// and the fallback was Filament readPixels (3D only, no HUD, needs a LAN) — which
// is the right tool for a future renderer-conformance diff and the wrong one for
// a gallery of SCREENS.
//
// THE TEST DRIVES NOTHING THROUGH THE REMOTE. Each scenario is a launch argument
// the app's own harness stands the screen up from, exactly as `?scenario=` does
// for the web. Walking the real lobby with XCUIRemote presses would be slow,
// flaky, and would photograph a different thing on a slow build.
//
// THE APPLE TV MUST BE AWAKE. `devicectl device info displays` reports
// backlightState; this asserts it rather than silently filling the gallery with
// identical black rectangles.

import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

import { CAPTURED_SCENARIOS } from '../public/shared/galleryScenarios.js';
import { gitSha, mergeShots, proofDir, shotArgs, tvScenarios, writeProof, writeShot } from './lib/shots.mjs';
import { shotTestMethod } from '../shells/tvos/scripts/gen-scenarios.mjs';
import { testKey } from './lib/tvos-app.mjs';
import { sh, resolveDestination, resolveDevicectlId, signingArgs, assertAwake } from './lib/tvos-device.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const TVOS = path.join(ROOT, 'shells/tvos');

const PLATFORM = 'tvos';
const args = shotArgs(PLATFORM);
const SIM = !!args.sim;
const OUT_W = parseInt(args.outWidth, 10) || 1280;

const scenarios = tvScenarios(CAPTURED_SCENARIOS, args);
const proof = proofDir(args);

// `gitSha` and `writeShot` are in `lib/shots.mjs` — every leg that photographs a
// real device arrives holding a PNG and needs the same two.

// The signing identity and the device lookup both live in `lib/tvos-device.mjs`
// now, shared with the lifecycle gate. A team ID is deliberately NOT in
// `project.yml`: it belongs to whoever is building, not to the project, and a
// checked-in one makes the repo unbuildable for everyone else while looking like
// it works.

async function main() {
  // The whole prepare chain, UNCONDITIONALLY — engine, bundle, Filament path,
  // project — in the order it requires. This used to be the `xcodegen` line
  // alone, on the reasoning that an edited project.yml would otherwise be
  // ignored and the shots would photograph a build made from a stale project.
  // Exactly right, and it stopped one step short: an edited native/ or an
  // edited .mat was ignored the same way, and a gallery of stale screens is
  // worse than a stale build, because a picture is what you then believe. Every
  // step is incremental, so a warm tree pays almost nothing for it; the capture
  // itself dominates by orders of magnitude either way.
  sh(path.join(TVOS, 'scripts/prepare.sh'), [SIM ? 'simulator' : 'device'],
     { cwd: TVOS, stdio: ['ignore', 'inherit', 'inherit'] });

  const destination = resolveDestination({ sim: SIM, device: args.device });
  if (!SIM) assertAwake(args.device ?? resolveDevicectlId());
  const leg = testKey(SIM);
  console.log(`==> ${leg}: ${destination}`);

  const bundle = path.join(os.tmpdir(), `ttp-shots-${leg}.xcresult`);
  fs.rmSync(bundle, { recursive: true, force: true });

  // ONE `xcodebuild test`: the build, sign and install dominate the wall clock,
  // so there is nothing to gain by splitting the run.
  //
  // `--only` REACHES THE DEVICE, via one `-only-testing:` per scenario. The
  // scenario table is compiled in (Generated/ShotScenarios.swift, baked by
  // shells/tvos/scripts/gen-scenarios.mjs) because a device run never receives a
  // TEST_RUNNER_ environment variable — see that generator's header — but it
  // bakes a METHOD PER SCENARIO, and a method is what `-only-testing:` selects.
  // Before that the device shot all eighteen boards however few you asked for
  // and this script threw the extras away after export, so looking at one
  // changed screen cost a full-table capture.
  //
  // `-only-testing` IS NOT AN OPTIMISATION, it is the difference between this
  // script doing its job and running two unrelated harnesses every time. The
  // shots target also holds `RealRaceShotTests`, which sleeps 15 s twenty times
  // over (five minutes, deliberately — it photographs a real race for the rubber
  // layer), and `SkidShotTests`, which sleeps another 90 s. Without this flag
  // `xcodebuild test` runs the WHOLE TARGET, so every gallery capture paid both:
  // ~10 minutes wall for a job that is a couple of minutes. SkidShotTests' own
  // header already claims it is "reached only by an explicit -only-testing" —
  // this is the line that finally makes that true.
  const signing = signingArgs({ sim: SIM });

  sh('xcodebuild', [
    'test',
    '-project', path.join(TVOS, 'TinyTrackParty.xcodeproj'),
    '-scheme', 'TinyTrackParty',
    '-destination', destination,
    '-resultBundlePath', bundle,
    '-derivedDataPath', path.join(os.tmpdir(), `ttp-dd-${leg}`),
    ...scenarios.map((s) => `-only-testing:TinyTrackPartyShots/ShotTests/${shotTestMethod(s.id)}`),
    ...(args.lang ? ['-testLanguage', args.lang] : []),
    '-allowProvisioningUpdates',
    ...signing
  ], { stdio: ['ignore', args.verbose ? 'inherit' : 'ignore', 'inherit'], cwd: TVOS });

  // Attachments come out named by the XCTAttachment's own `name`, prefixed onto
  // suggestedHumanReadableName — which is why the test names each one after its
  // scenario and the rename below is a lookup rather than a guess.
  const exported = path.join(os.tmpdir(), `ttp-att-${leg}`);
  fs.rmSync(exported, { recursive: true, force: true });
  sh('xcrun', ['xcresulttool', 'export', 'attachments',
    '--path', bundle, '--output-path', exported]);

  const manifestJson = JSON.parse(fs.readFileSync(path.join(exported, 'manifest.json'), 'utf8'));
  const attachments = manifestJson.flatMap((t) => t.attachments || []);

  const sha = gitSha(ROOT);
  const entries = [];

  for (const scenario of scenarios) {
    const att = attachments.find((a) =>
      (a.suggestedHumanReadableName || '').startsWith(`ttp-${scenario.id}_`));
    // No attachment is also the UNSUPPORTED path (the runner skips a screen
    // this platform does not have — the welcome board), so this is a note,
    // not a failure; a scenario the app genuinely failed to reach shows up as
    // an XCTFail in the test output above.
    if (!att) { console.warn(`  ${scenario.id}: no attachment (unsupported here, or see test failures above)`); continue; }
    const png = path.join(exported, att.exportedFileName);
    if (proof) { writeProof(proof, scenario, png); continue; }
    const shot = await writeShot(ROOT, PLATFORM, scenario, png, OUT_W);
    entries.push({
      scenario: scenario.id,
      platform: PLATFORM,
      ...shot,
      capturedAt: new Date().toISOString(),
      gitSha: sha,
      // The gallery is public. Leave the hardware identifier in Xcode's results.
      deviceName: att.deviceName,
      deviceKind: SIM ? 'simulator' : 'device'
    });
    console.log(`  ${scenario.id.padEnd(14)} ${String(shot.bytes).padStart(7)} B  ${att.deviceName || ''}`);
  }

  if (proof) return;
  mergeShots(ROOT, PLATFORM, entries);
  console.log(`==> ${entries.length} ${PLATFORM} shots -> public/assets/shots/${PLATFORM}/`);
}

main().catch((e) => { console.error(e.message); process.exit(1); });
