'use strict';
// THREE SHELLS, ONE GAME: the agreements no compiler can check.
//
// The web display, the tvOS app and the Android TV app bind the same ABIs and
// are supposed to have the same features. Where they drift, they drift SILENTLY
// — a `default:` swallows a verdict, a snapshot field is simply absent, a
// declared table stops matching the switch beside it. None of it throws and none
// of it shows up in a build.
//
// Everything here is a literal source-text guard in the idiom of
// tests/abi-vocabulary.test.js and tests/config-drift.test.js: a reformat that
// hides a subject FAILS rather than silently matching nothing, and every
// extraction asserts it found something.
//
// ---------------------------------------------------------------------------
// 1. A DECLARED PERFORMER TABLE THAT NO LONGER MATCHES ITS SWITCH.
//
// Both TV shells prove at boot that every op a walk can emit has an arm — they
// filter `ttp_race_effect_ops_json` / `ttp_net_effect_ops_json` against a
// hand-written `performable` / `PERFORMABLE` set. That proof is only as good as
// the set, and the set is a SECOND spelling of the switch beside it. Neither
// compiler can see the two disagree: adding a case and forgetting the row makes
// the boot proof fail for something the shell can in fact do; DELETING a case
// and leaving the row is the dangerous direction — the boot proof keeps passing
// while the op falls through to a `default` that fires mid-party.
//
// The web has no such hole, because there the table IS the switch
// (`NET_PERFORMERS` / `RACE_PERFORMERS` are objects keyed by op, and
// `assertNetOps` reads their keys). Swift and Kotlin cannot reflect a `switch`,
// so this file is the substitute: read both spellings out of the source and
// demand they are the same set.
//
// It says nothing about whether an arm is CORRECT; `tests/abi-vocabulary.test.js`
// covers spelling against the ABI, and the boot proofs cover coverage against
// the live vocabulary. This covers only the gap between a shell's two accounts
// of itself.
//
// ---------------------------------------------------------------------------
// 2. A VERDICT WORD A SHELL NEVER LEARNED.
//
// `ttp_net_controller_action` answers what a phone's button press MEANS, gates
// included. `tests/abi-vocabulary.test.js` checks that a shell spells only words
// the ABI says and deliberately does NOT check coverage — an arm may be
// legitimately ignored. But a word that the WEB acts on and a TV shell does not
// is a feature the TV does not have, and the phone still shows its control.
// `set-sound` was exactly that for both TV shells: the host's Sound row was
// drawn, pressed, and did nothing on either television.
//
// ---------------------------------------------------------------------------
// 3. A TIMING RULE SPELLED IN THREE LANGUAGES.
//
// The cup board's phase 2 accounts its points out one at a time, and how fast is
// a rule: a fraction of the model's own phase-1 hold, floored so a short hold
// cannot ask for a sub-frame beat. The model scales `racePhaseMs` off the
// intermission budget and stops there, so the two numbers that turn it into a
// beat are the shells' — and there are three shells. A `pointTickMs` beside
// `racePhaseMs` on `ttp_ui_results_view_json` is the fix that would delete this
// test; until then the numbers are pinned to the web's, which is the one a
// designer tunes.
//
// Three numbers, each beside the board in ResultsScreen.kt and ResultsView.swift:
// the tally's share (`TALLY_OF_PHASE` / `tallyOfPhase`), the cut's share
// (`FADE_OF_PHASE` / `fadeOfPhase`), and the pause between the settled totals
// and the settled callback (`SETTLE_DELAY_MS` / `settleDelayMs`), which the web
// spells as the delay of `setTimeout(notifySettled, …)`. The Toy Box shells have
// no settle pause, so that one is checked only where a shell declares it until
// the Pit Pass boards land on both.
//
// ---------------------------------------------------------------------------
// 4. A SNAPSHOT FIELD ONE SHELL DOES NOT PUBLISH.
//
// The lobby frame is the phone's ONLY source of truth. Most of it is composed in
// C++ off the room handle; what a shell supplies is the short list of facts only
// the game knows. tests/wire-compat.test.js pins that list for the WEB display
// against a live phone, and nothing sees the two TV shells at all — so a missing
// field there reads on the handset as a setting that is simply always off.

const test = require('node:test');
const assert = require('node:assert/strict');
const { existsSync, readFileSync } = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

/** Source with `//` and `///` comment lines dropped — a commented-out arm is not an arm. */
function shell(rel) {
  const full = path.join(ROOT, rel);
  if (!existsSync(full)) return null;
  return readFileSync(full, 'utf8')
    .split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
}

/** The body between `from` and `to`, both of which must be present. */
function slice(src, rel, from, to) {
  const a = src.indexOf(from);
  assert.ok(a > 0, `${rel}: "${from}" has moved`);
  const b = src.indexOf(to, a);
  assert.ok(b > a, `${rel}: "${to}" has moved`);
  return src.slice(a, b);
}

/**
 * The ops a switch body dispatches on, AT ITS OWN LEVEL.
 *
 * Indentation is the discriminator, and it has to be: `show-screen`'s arm opens
 * a NESTED switch over the screen name, whose arms are string literals in the
 * same shape. Taking every literal would read `welcome`/`lobby`/`race` as race
 * ops. Only the arm's HEAD counts — one arm may list several ops
 * (`case "reveal-chrome", "hold-chrome":`), while its BODY routinely quotes keys
 * off the effect (`game.audio.music(TtpJson.optStr(e, "track"))`) that are not ops.
 */
function arms(body, rel, armLine) {
  const heads = body.split('\n')
    .map((l) => ({ line: l, m: l.match(armLine) }))
    .filter((x) => x.m);
  assert.ok(heads.length > 0, `${rel}: found no arms — the switch has been reshaped`);
  const indent = heads[0].m[1];
  const own = heads.filter((x) => x.line.startsWith(indent) && !x.line.startsWith(`${indent} `));
  assert.ok(own.length > 0, `${rel}: no arms at the switch's own indentation`);
  return new Set(own.flatMap((x) => [...x.m[2].matchAll(/"([a-z][a-z0-9-]*)"/g)].map((m) => m[1])));
}

// How each LANGUAGE spells an arm and a declared table. A fourth shell adds a
// path and a switch anchor; only a new language adds one of these.
const SWIFT = {
  switchTo: '\n        default:',
  armLine: /^(\s*)case\s+((?:"[a-z][a-z0-9-]*"\s*,\s*)*"[a-z][a-z0-9-]*")\s*:/,
  decl: 'static let performable: Set<String> = [',
  declTo: '\n    ]\n',
};
const KOTLIN = {
  switchTo: '\n            else ->',
  armLine: /^(\s*)((?:"[a-z][a-z0-9-]*"\s*,\s*)*"[a-z][a-z0-9-]*")\s*->/,
  decl: 'val PERFORMABLE: Set<String> = setOf(',
  declTo: '\n        )\n',
};

const SHELLS = [
  { ...SWIFT, name: 'tvOS race', switchFrom: 'switch op {',
    file: 'shells/tvos/TinyTrackParty/App/RaceFlowPerformer.swift' },
  { ...SWIFT, name: 'tvOS net', switchFrom: 'switch e["op"] as? String {',
    file: 'shells/tvos/TinyTrackParty/Net/PartyNet.swift' },
  { ...KOTLIN, name: 'Android race', switchFrom: 'when (op) {',
    file: 'shells/androidtv/app/src/main/kotlin/games/paperballoon/tinytrack/RaceFlowPerformer.kt' },
  { ...KOTLIN, name: 'Android net', switchFrom: 'when (e.optString("op")) {',
    file: 'shells/androidtv/app/src/main/kotlin/games/paperballoon/tinytrack/PartyNet.kt' },
];

for (const s of SHELLS) {
  test(`${s.name}: the declared performer table is exactly the switch's arms`, () => {
    const src = shell(s.file);
    if (!src) return;   // a checkout without this shell (tests/shell-gate-anchors.test.js holds the path)

    const performed = arms(slice(src, s.file, s.switchFrom, s.switchTo), s.file, s.armLine);

    const declBody = slice(src, s.file, s.decl, s.declTo);
    const declared = new Set([...declBody.matchAll(/"([a-z][a-z0-9-]*)"/g)].map((m) => m[1]));
    assert.ok(declared.size > 0, `${s.file}: "${s.decl}" declares no ops`);

    const missing = [...performed].filter((op) => !declared.has(op)).sort();
    const stale = [...declared].filter((op) => !performed.has(op)).sort();
    assert.deepEqual({ missing, stale }, { missing: [], stale: [] },
      `${s.file}: the performable table and the switch disagree — `
      + `"missing" are arms the boot proof will reject, `
      + `"stale" are rows claiming an arm that no longer exists (the silent direction)`);
  });
}

// The web's own spellings, which are the reference for both checks below: the
// display page is the one shell a live phone is tested against.
const WEB_ACTION = 'public/display/main.js';
const WEB_PUBLISH = 'public/display/Net.js';

test('every TV shell acts on every controller verdict the web acts on', () => {
  const web = shell(WEB_ACTION);
  const verdicts = new Set(
    [...slice(web, WEB_ACTION, 'net.controllerAction(', '\n  }\n})')
      .matchAll(/^\s*case '([a-z][a-z0-9-]*)':/gm)].map((m) => m[1]));
  assert.ok(verdicts.size >= 5, `${WEB_ACTION}: could not read the verdict switch`);

  // AN ARM, NOT A MENTION. `shell()` drops `//` lines but not `/** … */` bodies,
  // and both shells carry doc comments that quote verdicts — so a substring test
  // would let a shell satisfy this gate with prose and no arm behind it, which
  // is the exact failure the gate exists to catch.
  for (const [file, shape] of [
    ['shells/tvos/TinyTrackParty/App/GameCoordinator+Lobby.swift', SWIFT],
    ['shells/androidtv/app/src/main/kotlin/games/paperballoon/tinytrack/GameCoordinator.kt', KOTLIN],
  ]) {
    const src = shell(file);
    if (!src) continue;
    const acted = new Set(src.split('\n').flatMap((l) => {
      const m = l.match(shape.armLine);
      return m ? [...m[2].matchAll(/"([a-z][a-z0-9-]*)"/g)].map((x) => x[1]) : [];
    }));
    const missing = [...verdicts].filter((v) => !acted.has(v)).sort();
    assert.deepEqual(missing, [],
      `${file} has no arm for ${missing.join(', ')} — `
      + 'a verdict the web acts on that this shell drops into its default arm, '
      + 'so the phone control that produces it does nothing on this television');
  }
});

test('every shell paces the cup board by the same numbers', () => {
  // Read off the web, never typed here, so retuning the board needs no test edit.
  const WEB = 'public/display/raceOverlays.js';
  const TVOS = 'shells/tvos/TinyTrackParty/Screens/ResultsView.swift';
  const ANDROID = 'shells/androidtv/app/src/main/kotlin/games/paperballoon/tinytrack/ResultsScreen.kt';
  for (const { what, web, tvos, android, sinceToyBox } of [
    { what: 'tally share', sinceToyBox: true, web: /const TALLY_OF_PHASE = ([\d.]+);/,
      tvos: /tallyOfPhase = ([\d.]+)/, android: /TALLY_OF_PHASE = ([\d.]+)/ },
    { what: 'cut share', sinceToyBox: true, web: /const FADE_OF_PHASE = ([\d.]+);/,
      tvos: /fadeOfPhase = ([\d.]+)/, android: /FADE_OF_PHASE = ([\d.]+)/ },
    { what: 'settle pause', sinceToyBox: false, web: /setTimeout\(notifySettled, (\d+)\)/,
      tvos: /settleDelayMs(?::\s*\w+)? = (\d+)/, android: /SETTLE_DELAY_MS(?::\s*\w+)? = (\d+)/ },
  ]) {
    const m = web.exec(shell(WEB));
    assert.ok(m, `${WEB} no longer states the board's ${what}: has the board been rewritten?`);
    const want = Number(m[1]);

    for (const [file, re] of [[TVOS, tvos], [ANDROID, android]]) {
      const src = shell(file);
      if (!src) continue;
      const got = re.exec(src);
      if (!got && !sinceToyBox) continue;
      assert.ok(got, `${file}: could not read its ${what}: the anchor has moved`);
      assert.equal(Number(got[1]), want,
        `${file}'s ${what} is ${got[1]} but ${WEB} says ${want}. `
        + 'The board is one rule, and a shell that has drifted plays a cup out '
        + 'at a speed nobody chose');
    }
  }
});

test('every shell puts the same facts on the lobby snapshot', () => {
  // What the shell SUPPLIES; everything else on the frame is composed in C++ off
  // the room handle (ttp_net_lobby_frame) and cannot go missing per platform.
  //
  // `standings` was on this list and is not any more, and that is the point of
  // the list shrinking: the board is RETAINED behind the room handle now, so the
  // frame reads it where the walks wrote it and a shell has nothing to supply.
  // The three mirrors this pinned are what the retained slot deleted. Do not
  // add a key here to "restore" it — a `standings` passed to the frame is dead,
  // and abi_check pins that the room's board wins over a caller's decoy.
  const EXTRAS = ['paused', 'soundOn'];
  const web = shell(WEB_PUBLISH);
  for (const key of EXTRAS) {
    assert.match(web, new RegExp(`\\b${key}:`),
      `${WEB_PUBLISH} no longer supplies ${key} — this list is read off it`);
  }
  for (const file of [
    'shells/tvos/TinyTrackParty/Net/PartyNet.swift',
    'shells/androidtv/app/src/main/kotlin/games/paperballoon/tinytrack/PartyNet.kt',
  ]) {
    const src = shell(file);
    if (!src) continue;
    const missing = EXTRAS.filter((k) => !src.includes(`"${k}"`)).sort();
    assert.deepEqual(missing, [],
      `${file}'s publishSnapshot omits ${missing.join(', ')} — `
      + 'absent reads on the phone as a legal value, so the setting is simply '
      + 'always off there and nothing anywhere says so');
  }
});

test('every shell that performs the walks runs BOTH boot proofs', () => {
  // The race walk and the net walk are two vocabularies with two switches, so
  // one proof says nothing about the other. tvOS shipped with only the race one.
  const PROOFS = [
    ['shells/tvos/TinyTrackParty/App/GameCoordinator.swift',
      'ttp_race_effect_ops_json', 'ttp_net_effect_ops_json'],
    ['shells/androidtv/app/src/main/kotlin/games/paperballoon/tinytrack/GameCoordinator.kt',
      'ttp_race_effect_ops_json', 'ttp_net_effect_ops_json'],
  ];
  for (const [file, ...symbols] of PROOFS) {
    const src = shell(file);
    if (!src) continue;
    for (const sym of symbols) {
      assert.match(src, new RegExp(sym),
        `${file} never asks for ${sym} — an op it cannot perform will be discovered at a party`);
    }
  }
});

test('every shell performs BOTH halves of the blob walk, in their two places', () => {
  // A HALF NOBODY CALLS IS A CACHE THAT SILENTLY NEVER FILLS. The plan half runs
  // in the build path and the write half on the frame beat, and neither has a
  // symptom: a shell that stopped planning simply recomputes the sun bake every
  // launch, and one that stopped writing recomputes it every launch too. Both
  // read as "the bake is just slow here", which is exactly what the web looked
  // like for as long as its write half was the build's tail.
  //
  // The SPLIT is the part worth pinning rather than the calls. A readback does
  // not complete inside the build that issues it on GL, so a shell that moves
  // `ready` back into its build path answers null forever on that backend and
  // writes nothing at all — which is the bug this arrangement replaced.
  // EACH SHELL SPELLS THE ABI IN ITS OWN IDIOM, so the expected symbols are per
  // shell rather than one list: the TV shells call the C names directly, the web
  // reaches them through cwrapped members. Naming the C symbols for all three
  // would pass on the web for the wrong reason — they appear in its cwrap table
  // whatever the walk does with them.
  //
  // The web also keeps both halves in one FILE, so its build half is narrowed to
  // setTrack's own body and its frame half is checked in Stage.js, where the beat
  // actually is. Anything less asserts only that the symbols exist somewhere,
  // which is true of the arrangement this test exists to reject.
  const SHELLS = [
    {
      build: 'public/display/render/Display.js',
      body: ['async setTrack(', 'async reroster('],
      plan: ['blobPlan', 'blobOffer'],
      frame: 'public/display/Stage.js',
      write: ['writeReadyBlobs'],
      forbidden: /blobReady|blobExport/,
    },
    {
      build: 'shells/tvos/TinyTrackParty/Assets/SceneStaging.swift',
      plan: ['ttp_display_blob_plan', 'ttp_display_blob_offer'],
      frame: 'shells/tvos/TinyTrackParty/Render/DisplayHost.swift',
      write: ['ttp_display_blob_ready', 'ttp_display_blob_export', 'ttp_display_blob_wrote'],
      forbidden: /ttp_display_blob_ready|ttp_display_blob_export/,
    },
    {
      build: 'shells/androidtv/app/src/main/kotlin/games/paperballoon/tinytrack/SceneStaging.kt',
      plan: ['ttp_display_blob_plan', 'ttp_display_blob_offer'],
      frame: 'shells/androidtv/app/src/main/kotlin/games/paperballoon/tinytrack/DisplayHost.kt',
      write: ['ttp_display_blob_ready', 'ttp_display_blob_export', 'ttp_display_blob_wrote'],
      forbidden: /ttp_display_blob_ready|ttp_display_blob_export/,
    },
  ];
  for (const s of SHELLS) {
    const src = shell(s.build);
    const frame = shell(s.frame);
    if (!src || !frame) continue;
    const build = s.body ? slice(src, s.build, s.body[0], s.body[1]) : src;
    for (const sym of s.plan) {
      assert.match(build, new RegExp(sym),
        `${s.build} never calls ${sym} in its build path — this shell reads no `
        + 'cached blob and nothing on screen says so');
    }
    for (const sym of s.write) {
      assert.match(frame, new RegExp(sym),
        `${s.frame} never reaches ${sym} — this shell WRITES no cached blob, so `
        + 'every launch pays the bake again');
    }
    // …and the write half must NOT be back in the build path: on GL a readback
    // cannot finish inside the build that issues it, so a `ready` asked there
    // answers null forever and the store silently never fills. That WAS the
    // arrangement, and it is why the web could only store a track it had built
    // twice in a row.
    assert.doesNotMatch(build, s.forbidden,
      `${s.build}'s build path asks for the write half — that belongs on the `
      + 'frame beat (ttp_display.h)');
  }
});

test('no shell keeps its own memo of what the engine is holding', () => {
  // ttp_display_asset_plan answers it, off the asset map itself, which cannot
  // outlive that map. A shell-side mirror can, and one shell had exactly that:
  // a `provided` map beside the fetch loop with an invalidation hook it had to
  // fire on the beat a destroyed surface took the renderer away. The other two
  // had no memo and simply re-fetched everything on every build. Both are the
  // same bug pointing in different directions.
  for (const file of [
    'public/display/render/Display.js',
    'shells/tvos/TinyTrackParty/Assets/SceneStaging.swift',
    'shells/androidtv/app/src/main/kotlin/games/paperballoon/tinytrack/SceneStaging.kt',
  ]) {
    const src = shell(file);
    if (!src) continue;
    assert.match(src, /ttp_display_asset_plan|assetPlan/,
      `${file} never asks what still has to be fetched — it is re-reading and `
      + 're-handing over bytes the engine already holds, on every build');
  }
});
