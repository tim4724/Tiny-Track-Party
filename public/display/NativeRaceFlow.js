// NativeRaceFlow — the display's edge of the RACE ORCHESTRATION, which is C++.
//
// native/runtime/ttp_race.h over native/libttp-runtime/ttp/race_flow.cc. Every
// entry point is an EXECUTOR WALK over the live handles: it gathers the
// room's phase, the connected players, the stored pick, the bag and the
// series off the room handle in C++, performs the series/field/pick ops
// itself, and answers only the ordered platform ops. main.js PERFORMS the
// answers and decides nothing.
//
// EVERY ANSWER IS AN ORDERED EFFECT LIST, and the shell's contract is to walk it
// in index order and perform each op. It may not reorder, batch or skip. That is
// not style: four constraints live in the order alone and each is silent when
// broken — COUNTDOWN only after the session exists, the DEFERRED auto-pause
// re-check, points banked before the board, dispose before the LOBBY flip. See
// ttp_race.h. effectOps() is the walks' whole op vocabulary; main.js asserts its
// performer switch against it at boot, so a missing arm fails the load instead
// of dropping a step mid-party.
//
// THERE IS NO DRAWS PROTOCOL AND NO SERIES HANDLE. The shuffle bag, the cup
// series and the launched field live behind the room (seeded/created/retained
// by the walks); a start, an advance and a return are each ONE call, and the
// series is displayed via seriesState(). The persona table defaults inside
// configure (libttp-sim's own), so boot hands over nothing it read back.
//
// tests/fixtures/raceflow-corpus.jsonl was recorded off the JS oracle
// (public/display/raceFlow.js, retired — git history has it), which is gone, so
// nothing can re-derive the fixture. It is no longer JS-parity evidence: a
// deliberate re-record demoted it to class 2 (tests/fixtures/traces/README.md).
// native/runtimetest/raceflow_check.cc still replays every step through the C++
// on every leg, which is what keeps the walks from moving by accident.

import { loadNativeRuntime } from './nativeRuntime.js';

let fn = null;

export async function init() {
  if (fn) return;
  const M = await loadNativeRuntime();
  const c = (name, ret, args) => M.cwrap(name, ret, args);
  fn = {
    configure: c('ttp_race_configure', 'number', ['string']),
    effectOps: c('ttp_race_effect_ops_json', 'string', []),
    demoLive: c('ttp_race_demo_live_json', 'string', ['number', 'string', 'string']),
    demoNext: c('ttp_race_demo_next_json', 'string', ['number', 'string', 'number', 'number', 'number']),
    previewWaitMs: c('ttp_race_preview_wait_ms', 'number', ['number', 'number', 'number']),
    benchField: c('ttp_race_bench_field_json', 'string', ['string', 'number', 'number']),
    previewCupRace: c('ttp_race_preview_cup_race_json', 'string', ['string']),
    start: c('ttp_race_start_live_json', 'string',
             ['number', 'number', 'number', 'number', 'string', 'string']),
    events: c('ttp_race_events_live_json', 'string',
              ['number', 'number', 'number', 'number', 'number', 'number']),
    flag: c('ttp_race_flag_live_json', 'string', ['number', 'number']),
    advance: c('ttp_race_advance_live_json', 'string',
               ['number', 'number', 'number', 'number', 'string', 'string']),
    ret: c('ttp_race_return_live_json', 'string', ['number']),
    seriesState: c('ttp_race_series_state_json', 'string', ['number']),
    endParty: c('ttp_race_end_party_json', 'string', []),
    pauseRace: c('ttp_race_pause_live_json', 'string',
                 ['number', 'number', 'number', 'number', 'number']),
    resumeRace: c('ttp_race_resume_live_json', 'string',
                  ['number', 'number', 'number', 'number', 'number']),
    intermissionMs: c('ttp_race_intermission_ms', 'number', []),
    flourishMs: c('ttp_race_flourish_ms', 'number', []),
    countdownReady: c('ttp_race_countdown_ready', 'number', ['number', 'number', 'number', 'number']),
    forfeit: c('ttp_race_forfeit_live_json', 'string', ['number', 'string']),
    rekey: c('ttp_race_rekey_live_json', 'string', ['number', 'number', 'string', 'string']),  // (session, room)
    autoPause: c('ttp_race_auto_pause_live_json', 'string', ['number', 'number', 'number'])
  };
}

const J = JSON.stringify;
const P = (s) => JSON.parse(s);
// A JSON-scalar identity: an id crosses as the token `3` or `"3"`, and they are
// different players.
const id = (x) => J(x === undefined ? null : x);

// The walks' whole effect vocabulary — main.js proves its switch total at boot.
export function effectOps() { return P(fn.effectOps()); }

// The world every field rule and series lookup resolves against, set once at
// boot. `carStats` rows are OPAQUE: copied into a field entry and never read,
// which is what keeps CAR_STATS out of the wasm's decision layer.
//
// NO `personas`, and it is not an omission this side gets to reverse: the ABI
// reads an ABSENT key as "libttp-sim's own table", which is the single source
// every shell resolves to (ttp_race.h). Passing one is how the corpora inject a
// synthetic world in ctest, and there is no reason for a shipping page to.
export function configure({ fieldSize, carCount, colorCount, aiPrefix, carStats, cups }) {
  return fn.configure(J({ fieldSize, carCount, colorCount, aiPrefix, carStats, cups })) === 1;
}

// The lobby attract grid + its render signature, off the live room.
export function demoLive(roomHandle, trackId, botCap) {
  return P(fn.demoLive(roomHandle, trackId || '', id(botCap)));
}

// Where the lobby picture goes next: the empty lobby after `shownMs`, or a
// picked card once the leader's lap is done. `{ trackId, index }`; a null
// trackId means stay. `previewIndex` keeps a card that names one circuit
// twice in order.
export function demoNext(roomHandle, trackId, shownMs, leaderLap, previewIndex) {
  return P(fn.demoNext(roomHandle, trackId || '', shownMs, leaderLap || 0, previewIndex | 0));
}

// A lobby pick that moves the picture to another track: how long to wait
// before building it, 0 = now. The stamps are performance.now() ms, -Infinity
// for never.
export function previewWaitMs(nowMs, lastAskMs, lastBuildMs) {
  return fn.previewWaitMs(nowMs, lastAskMs, lastBuildMs);
}

// The BENCH field, without a room: `players` autopiloted player seats at the
// back of the game's own grid, the CPU fill in front. Answers the two arrays
// ttp_session_begin_field takes, so a surface with no relay — the gallery, the
// perf bench — races the arrangement a real launch would build rather than a
// hand-copy of it. See ttp_race.h.
export function benchField(trackId, players, seed) {
  return P(fn.benchField(trackId || '', players, seed));
}

// The countdown card's cup line for a race on `trackId`: what a live cup's
// beats carry there, or null for a track in no cup. Harness only.
export function previewCupRace(trackId) {
  return P(fn.previewCupRace(trackId || ''));
}

export function startRace(roomHandle, sceneReady, { seed, countdownSeconds, forceItem, botCap }) {
  return P(fn.start(roomHandle, sceneReady ? 1 : 0,
                    seed, countdownSeconds, forceItem || null, id(botCap)));
}

// The frame's drain: every queued race event routed and answered as one effect
// list. Nothing rides beside it — endRace's ranked rows never leave C++ now (the
// walk banks the points and retains the board against them), so an effect is
// all a caller gets and all it needs.
export function drainEvents(sessionHandle, roomHandle,
                            { audioReady, fastForwarding, intermissionMs, nowMs }) {
  return P(fn.events(sessionHandle, roomHandle,
                     audioReady ? 1 : 0, fastForwarding ? 1 : 0,
                     intermissionMs, nowMs));
}

// THE FLAG: every human is home. Paints the place cards, hands the phones the
// final board, and arms the end — the race keeps running for the flourish, so
// the caller also holds the session's end open (ttp_hold_end).
export function flagRace(sessionHandle, roomHandle) {
  return P(fn.flag(sessionHandle, roomHandle));
}

export function advanceSeriesRace(roomHandle, sceneReady, { seed, countdownSeconds, forceItem, botCap }) {
  return P(fn.advance(roomHandle, sceneReady ? 1 : 0,
                      seed, countdownSeconds, forceItem || null, id(botCap)));
}
export function returnToLobby(roomHandle) {
  return P(fn.ret(roomHandle));
}
// The room's series state as one read — the E2E surface and any series display.
export function seriesState(roomHandle) {
  return P(fn.seriesState(roomHandle));
}
export function endParty() { return P(fn.endParty()); }

export function pauseRace(sessionHandle, roomHandle, { paused, autoPaused, raceEnded }) {
  return P(fn.pauseRace(sessionHandle, roomHandle, paused ? 1 : 0, autoPaused ? 1 : 0, raceEnded ? 1 : 0));
}
export function resumeRace(sessionHandle, roomHandle, { paused, autoPaused, raceEnded }) {
  return P(fn.resumeRace(sessionHandle, roomHandle, paused ? 1 : 0, autoPaused ? 1 : 0, raceEnded ? 1 : 0));
}

export function intermissionMs() { return fn.intermissionMs(); }

// The finish flourish: how long the frozen finish frame holds before the board.
// A live race is TOLD this by the flag's own 'arm-results' effect and never asks;
// the gallery's chained preview, which has no room to walk, asks.
export function flourishMs() { return fn.flourishMs(); }

// May the launch's held-back countdown start? The facts only a shell has go in —
// whether its scene build has returned, whether it is feeding the frame monitor
// at all, and how long ago it walked the launch. The FRAME evidence and the
// race's pause do not: the rule reads them off the window and the session handle
// (ttp_race.h). Poll it once a frame until it says yes.
export function countdownReady(sessionHandle, sceneBuilt, measuring, sinceLaunchMs) {
  return fn.countdownReady(sessionHandle, sceneBuilt ? 1 : 0, measuring ? 1 : 0, sinceLaunchMs) === 1;
}

export function forfeitCar(sessionHandle, peerIndex) {
  return P(fn.forfeit(sessionHandle, id(peerIndex)));
}
export function rekeyCarPlayer(sessionHandle, roomHandle, oldId, newId) {
  return P(fn.rekey(sessionHandle, roomHandle, id(oldId), id(newId)));
}
export function autoPause(sessionHandle, roomHandle, raceEnded) {
  return P(fn.autoPause(sessionHandle, roomHandle, raceEnded ? 1 : 0));
}
