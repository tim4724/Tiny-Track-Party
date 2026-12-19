// Four things the tvOS lobby drew differently from the web, none of which was a
// port that had not happened yet — each was a decision taken in a comment,
// alone, that the web had already taken the other way.
//
// They are grouped because they share a shape and the shape is the lesson: a
// shell reasoning from first principles about a screen the web already ships is
// re-deciding, not porting, and the second decision is made without the thing
// that produced the first one (somebody looking at it on a television).
//
//   THE START BUTTON     invented, because "a TV shell needs an affordance"
//   THE CAR PICTURE      a hand-drawn silhouette, because the real ones are "3.5 MB"
//   THE GHOST BUTTON     an ink-filled primary, because the kit had no white variant
//   THE PERF READOUT     built, wired, and unreachable
//
// SOURCE CHECKS, because all four are about what a shell draws and there is no
// ABI in between to ask.
//
// TWO OF THEM ACCEPT TWO SPELLINGS until the Pit Pass port has landed on this
// shell, the second being the one it moves to:
//   the car picture   `toycar/thumbs/<model>.png`, then `pit-pass/<model>.webp`
//                     (the model id is `vehicle-…`), named in CarThumbnail.swift
//   the ghost button  the kit's `ghost: Bool` passed as `ghost: true`, then a
//                     `choice` case in the kit passed as `.choice`

const test = require('node:test');
const assert = require('node:assert/strict');
const { existsSync, readFileSync, readdirSync } = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

function shell(rel) {
  const full = path.join(ROOT, rel);
  if (!existsSync(full)) return null;
  return readFileSync(full, 'utf8')
    .split('\n').filter((l) => !/^\s*(\/\/|\/\/\/|\*|\/\*)/.test(l)).join('\n');
}

// ---- the start button -----------------------------------------------------

test('the web lobby has no start control, and neither does the TV', () => {
  // On the web the host starts from their PHONE (MSG.START_GAME) and the
  // display obeys. The TV button was not a missing affordance, it was a
  // duplicate authority that skipped the "who" — whoever holds the remote — and
  // it was a second road into startRace() with no web twin and therefore no
  // shared test. It shipped broken four separate ways.
  const html = readFileSync(path.join(ROOT, 'public/display/index.html'), 'utf8');
  const lobby = html.slice(html.indexOf('id="lobby"'), html.indexOf('id="race"'));
  assert.doesNotMatch(lobby, /id="start/i, 'premise: the web lobby has no start button');

  const src = shell('shells/tvos/TinyTrackParty/Screens/LobbyView.swift');
  if (src === null) return;
  assert.doesNotMatch(src, /StickerButton\(/,
    'the lobby has a button again — the host starts from their phone on every '
    + 'platform, and a lobby with nothing focusable is correct here');
  assert.doesNotMatch(src, /onStart/,
    'and no start callback should be threaded into it');
});

// ---- the car picture ------------------------------------------------------

test('the seat shows the baked render of the picked car', () => {
  const src = shell('shells/tvos/TinyTrackParty/Screens/CarThumbnail.swift');
  if (src === null) return;
  assert.match(src, /toycar\/thumbs|pit-pass\/(vehicle-|\\\()/,
    'the thumbnail must load the same pre-baked still the web and the phone '
    + 'picker draw — four hand-authored silhouettes made the TV disagree with '
    + 'the picker in the player\'s own hand');
  assert.doesNotMatch(src, /struct CarSilhouette|struct CarProfile/,
    'the hand-drawn profiles are dead once the stills ship');
});

test('the stills are staged and the model list is the manifest\'s', () => {
  const stage = shell('shells/tvos/scripts/stage-assets.sh');
  if (stage === null) return;
  assert.match(stage, /thumbs|pit-pass"?\/vehicle-/,
    'nothing stages the stills, so every seat draws its placeholder');

  const src = shell('shells/tvos/TinyTrackParty/Screens/CarThumbnail.swift');
  assert.match(src, /ttp_protocol_manifest_json/,
    'the still\'s filename IS the model id, so the list must come from the '
    + 'manifest — a hand-typed array here is a fifth copy of CAR_MODELS');
});

test('every shipped car model has a still to draw', () => {
  // The failure this catches is quiet: an unstaged model draws the livery
  // placeholder, which looks like a deliberate empty seat.
  // In BOTH sets while a shell may draw from either.
  const proto = readFileSync(path.join(ROOT, 'public/shared/protocol.js'), 'utf8');
  const list = proto.slice(proto.indexOf('CAR_MODELS'));
  const models = [...list.slice(0, list.indexOf(']')).matchAll(/'([\w-]+)'/g)].map((m) => m[1]);
  assert.ok(models.length > 0, 'CAR_MODELS has moved');
  for (const [dir, ext] of [['toycar/thumbs', '.png'], ['pit-pass', '.webp']]) {
    const have = new Set(readdirSync(path.join(ROOT, 'public/assets', dir)));
    for (const m of models) assert.ok(have.has(m + ext), `no baked still for ${m} in ${dir}`);
  }
});

// ---- the ghost button -----------------------------------------------------

test('the pause card\'s second button is a GHOST, not an ink slab', () => {
  const css = readFileSync(path.join(ROOT, 'public/shared/theme.css'), 'utf8');
  const i = css.indexOf('.pit-pass .btn--ghost');
  assert.ok(i > 0, '.pit-pass .btn--ghost has moved');
  assert.match(css.slice(i, css.indexOf('}', i)), /background:\s*white/,
    'premise: the web\'s quiet button is WHITE');

  const kit = shell('shells/tvos/TinyTrackParty/Theme/Sticker.swift');
  if (kit === null) return;
  assert.match(kit, /ghost:\s*Bool|\bcase\b.*\bchoice\b/, 'the kit has no white button');

  const pause = shell('shells/tvos/TinyTrackParty/Screens/CountdownView.swift');
  const j = pause.indexOf('struct PauseOverlay');
  assert.match(pause.slice(j, pause.indexOf('\n}', j)), /ghost:\s*true|\.choice\b/,
    'New game is drawn as a primary again — the darkest value in the palette '
    + 'beside the green Continue reads as the LOUDER of the two');
});

// ---- the perf readout -----------------------------------------------------

test('the frame-cost overlay is reachable on the device it was written for', () => {
  // The panel is OFF by default on all three shells (that contract is
  // tests/render-scale-shell-contract.test.js's). What is tvOS-specific is that
  // this shell has no key to press: the Siri Remote's buttons are all spoken
  // for, so the switch is a LAUNCH ARGUMENT, and a debug surface with no way to
  // ask for it is the "built, wired and inert" bug this file's fourth heading
  // names.
  const src = shell('shells/tvos/TinyTrackParty/App/GameCoordinator.swift');
  if (src === null) return;
  assert.match(src, /if PerfMonitor\.enabledAtLaunch \{ display\.perf\.show\(\) \}/,
    'boot neither shows the overlay unconditionally nor leaves it unreachable');

  const overlay = shell('shells/tvos/TinyTrackParty/Render/PerfOverlay.swift');
  assert.match(overlay, /forKey: "ttpPerf"/,
    '-ttpPerf is the switch; it is read the way -ttpRenderScale and -ttpFeatures are');
});

// ---- the QR ---------------------------------------------------------------

test('both QR panels FILTER, because both downscale', () => {
  // `.interpolation(.none)` keeps a QR crisp when it is ENLARGED. Neither of
  // these is: the bitmap is ~800 px and the panels are a few hundred points, at
  // no integer ratio. Point-sampling a downscale drops most of the source and
  // staircases every module edge — which is worse for a decoder, not better.
  for (const rel of ['shells/tvos/TinyTrackParty/Screens/LobbyView.swift',
                     'shells/tvos/TinyTrackParty/Screens/RaceHUDView.swift']) {
    const src = shell(rel);
    if (src === null) continue;
    assert.doesNotMatch(src, /\.interpolation\(\.none\)/, `${rel}: point-samples a QR`);
  }
});

test('the countdown scenario actually photographs a countdown', () => {
  // It never had. The launch runs with no countdown, so the flow raises GO and
  // clears the banner about a second later — landing on the same beat as the
  // harness's own write, which then usually lost. Three captures in a row came
  // back with no banner and it read as the view failing to render.
  const src = shell('shells/tvos/TinyTrackParty/Harness/Scenarios.swift');
  if (src === null) return;
  const i = src.indexOf('static func settle');
  assert.ok(i > 0, 'the post-settle hook is gone; the banner will race the GO clear again');
  assert.match(src.slice(i, i + 400), /Task\.sleep/,
    'the write has to wait past the flow\'s own countdown clear');

  const root = shell('shells/tvos/TinyTrackParty/Screens/RootView.swift');
  assert.match(root, /await Scenarios\.settle\(id, to: game\)/,
    'and the runner has to await it before signalling ready');
});
