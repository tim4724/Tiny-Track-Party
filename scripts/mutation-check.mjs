// Proves the conformance gates can FAIL. Breaks the engine on purpose, one edit at a
// time, and requires the named ctest to go red for each.
//
// WHY. A green suite says nothing about whether it would notice a regression, and
// this is not a theoretical worry — it has already happened twice in this tree,
// both times in gates written deliberately and reviewed:
//
//   * abi_check replayed the tidepool trace, whose four bots NEVER BRAKE. Deleting
//     the brake bit from ttp_process_input left all 600 frames hashing correctly.
//   * catalogue_sweep's first draft ran 400 frames, about 12% of a lap. The cars
//     never reached a second corner, so most of every track went unraced while the
//     gate looked like it covered twenty tracks.
//
// Both were found by doing this by hand. Doing it by hand does not scale and does not
// survive the next contributor, so it lives here.
//
// A mutation that no test catches is not automatically a bug — it can mean the code
// is genuinely unreachable, as Game::collidePole was before hazard_check existed. It
// means SOMETHING is wrong: a blind gate, or dead code. Both are worth knowing.
//
// TWO TRAPS, both learned the hard way:
//   1. mtime granularity. Patch, build and restore inside the same second and the
//      build system may not recompile — a mutation you never compiled looks
//      "undetected", and worse, a STALE object from the previous mutation can make
//      the next one look "detected". Every patch here is followed by an explicit
//      touch with a forward timestamp.
//   2. Restore is not optional. The tree must be pristine even if a build hangs or
//      the process is interrupted, so originals are captured up front, restored in a
//      finally, and re-restored on SIGINT/SIGTERM.
//
// Usage: node scripts/mutation-check.mjs [--only=<substring>] [--list] [--build-dir=<d>]
//        npm run mutation-check

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

const args = process.argv.slice(2);
const only = (args.find((a) => a.startsWith('--only=')) || '').slice('--only='.length);
const listOnly = args.includes('--list');
const BUILD = path.join(ROOT, (args.find((a) => a.startsWith('--build-dir=')) || '')
  .slice('--build-dir='.length) || 'native/build/mutation');

// ---------------------------------------------------------------------------
// The mutations. `expect` names the ctest that MUST turn red — the gate whose whole
// job is this behaviour. Others may also fail; that is fine and not asserted, since
// which extra gates trip is an implementation detail (and for leak-shaped mutations,
// partly the allocator's business).
//
// Spread across every layer on purpose: a harness that only mutated the newest code
// would tell us nothing about whether the ORIGINAL gates still bite.
// ---------------------------------------------------------------------------
export const MUTATIONS = [
  // ---- mathlib + serializer: the foundations everything else trusts.
  {
    name: 'mathlib/sin-perturbed',
    file: 'native/vendor/fdlibm/src/s_sin.c',
    find: 'return __kernel_sin(x,z,0);',
    replace: 'return __kernel_sin(x,z,0) * 1.0000000000000002;',
    expect: 'mathlib_corpus',
  },
  {
    name: 'serializer/shortest-form-dropped',
    file: 'native/libttp-json/ttp/jsonnum.cc',
    find: 'EcmaScriptConverter().ToShortest(v, &sb);',
    replace: 'EcmaScriptConverter().ToPrecision(v, 17, &sb);',
    expect: 'serializer',
  },

  // ---- track geometry.
  {
    name: 'centerline/sample-off-by-one',
    file: 'native/libttp-track/ttp/centerline.cc',
    find: 'const Sample& d = samples_[(i + 2) % n];',
    replace: 'const Sample& d = samples_[(i + 3) % n];',
    expect: 'track_sampler',
  },
  {
    // Back to the step the JS took, which hung cars on a hairpin's outer curb.
    // The traces would go red too, but only because the bits moved; curb_hang
    // is the gate that says it is WRONG.
    name: 'centerline/projection-plain-step',
    file: 'native/libttp-track/ttp/centerline.cc',
    find: 'double step = i > 0 && along != gPrev ? -along * (s - sPrev) / (along - gPrev) : along;',
    replace: 'double step = along;',
    expect: 'curb_hang',
  },

  // ---- the sim core.
  {
    name: 'sim/steer-scrub-weakened',
    file: 'native/libttp-sim/ttp/game.cc',
    // At the use site, not the declaration: a retune of the constant must not
    // strand the anchor (it did, from 0.28 to 0.35).
    find: 'STEER_SCRUB * steerIn * steerIn',
    replace: '(STEER_SCRUB - 0.01) * steerIn * steerIn',
    expect: 'replay_tidepool-4bots-600f-seed42',
  },
  {
    name: 'sim/pole-collision-never-runs',
    file: 'native/libttp-sim/ttp/game.cc',
    // An empty body, not an empty string: deleting the statement would hand the
    // `if` above it the curb pin that follows.
    find: 'for (const PoleRt& p : poles_) touched |= collidePole(*c, p);',
    replace: '{}',
    expect: 'hazards',
  },
  {
    name: 'sim/pole-min-keep-removed',
    file: 'native/libttp-sim/ttp/game.cc',
    find: 'if (c.v < POLE_MIN_KEEP * c.vmax) c.v = POLE_MIN_KEEP * c.vmax;',
    replace: '',
    expect: 'hazards',
  },
  {
    name: 'sim/stage-banana-does-nothing',
    file: 'native/libttp-sim/ttp/game.cc',
    find: 'bananas_.push_back(b);',
    replace: '',
    expect: 'hazards',
  },
  {
    name: 'ai/corner-margin-nudged',
    file: 'native/libttp-sim/ttp/ai_driver.cc',
    find: 'CORNER_MARGIN = 1.25',
    replace: 'CORNER_MARGIN = 1.26',
    expect: 'catalogue_sweep',
  },
  {
    // The PR #40 bug, reinstated: a racing line memoized against a RECYCLED
    // Centerline* address. race_isolation forces the collision, so it is the gate
    // that must fail deterministically.
    name: 'ai/racing-line-keyed-by-recycled-pointer',
    file: 'native/libttp-sim/ttp/ai_driver.cc',
    find: '  RacingLine& line = game.racingLine();',
    replace: [
      '  RacingLine& line = [&]() -> RacingLine& {',
      '    static std::vector<std::pair<Centerline*, std::unique_ptr<RacingLine>>> cache;',
      '    Centerline* key = const_cast<Centerline*>(game.centerline());',
      '    for (auto& kv : cache) if (kv.first == key) return *kv.second;',
      '    cache.emplace_back(key, std::make_unique<RacingLine>(*key));',
      '    return *cache.back().second;',
      '  }();',
    ].join('\n'),
    expect: 'race_isolation',
  },

  // ---- the cup layer.
  {
    name: 'gp/points-table-changed',
    file: 'native/libttp-sim/ttp/grand_prix.cc',
    find: 'POINTS_BY_RANK[8] = {15, 12, 10, 8, 6, 4, 2, 1}',
    replace: 'POINTS_BY_RANK[8] = {15, 12, 10, 8, 6, 4, 1, 1}',
    expect: 'grandprix',
  },
  {
    name: 'gp/latest-race-tiebreak-dropped',
    file: 'native/libttp-sim/ttp/grand_prix.cc',
    find: 'return latest(a.playerId) < latest(b.playerId);',
    replace: 'return false;',
    expect: 'grandprix',
  },
  {
    name: 'gp/unseated-row-loses-its-undefined',
    file: 'native/libttp-sim/ttp/grand_prix.cc',
    find: 'nm.seatNull = (seat == nullptr);',
    replace: 'nm.seatNull = false;',
    expect: 'grandprix',
  },

  // ---- the party layer.
  {
    name: 'room/sticky-host-reconcile-skipped',
    file: 'native/libttp-party/ttp/room_flow.cc',
    find: 'if (to == "lobby" || to == "results") reconcileStickyHost();',
    replace: '',
    expect: 'roomflow',
  },
  {
    // The participant set the abandoned-race policy and the "joining" rows both
    // read. A dropped seat is being HELD, not waiting — forget that and a blipped
    // party's own ghost seats start counting as people waiting for the next race.
    name: 'room/dropped-seat-stops-being-a-participant',
    file: 'native/libttp-party/ttp/room_flow.cc',
    find: 'bool active = discHas(p.peerIndex);  // a dropped seat is a participant, held',
    replace: 'bool active = false;',
    expect: 'abi',
  },
  {
    name: 'framing/encode-drops-a-field',
    file: 'native/libttp-party/ttp/relay_framing.cc',
    find: 'm.set("maxClients", Value::Num(maxClients));',
    replace: 'm.set("maxClient5", Value::Num(maxClients));',
    expect: 'framing',
  },
  {
    name: 'fastlane/rtt-ewma-skips-smoothing',
    file: 'native/libttp-party/ttp/fastlane.cc',
    find: 'else srtt_ = srtt_ + (rtt - srtt_) * RTT_ALPHA;',
    replace: 'else srtt_ = rtt;',
    expect: 'fastlane',
  },

  // ---- the session policy, whose corpus exists mostly FOR the branches nothing
  // else in the tree covers. Each of these was a real hole before it: the
  // rejection guards were untested (wire-compat drives the accepted paths only),
  // and the claim path had no coverage anywhere.
  {
    // Ready survives race -> lobby, so the pick behind a standing ready flag must
    // not shift. Drop this and a ready player can silently swap cars.
    name: 'session/ready-seat-stops-locking-its-car-pick',
    file: 'native/libttp-party/ttp/session.cc',
    find: '  if (ready) return false;\n  if (!(state == RoomState::LOBBY || !inRace)) return false;',
    replace: '  if (!(state == RoomState::LOBBY || !inRace)) return false;',
    expect: 'session',
  },
  {
    // The bulky track schematics ride the per-phone CHOOSER, never the snapshot —
    // nothing about the other keys hints at it, and shipping them every publish
    // is ~6 KB to every phone each time and how the room nears the relay's 16 KiB cap.
    name: 'session/track-chooser-rides-every-snapshot',
    file: 'native/libttp-party/ttp/session.cc',
    find: '  copyKey(out, input, "chooserRev");',
    replace: '  copyKey(out, input, "chooserRev");\n  copyKey(out, chooser, "tracks");',
    expect: 'session',
  },
  {
    // rejoinToken is an INTEGER or it is nothing (session.h). Drop the TYPE half
    // of that and every non-number reads Value's zero-initialised `num`, so a
    // JSON null claims seat 0 again — the exact quirk this layer stopped
    // carrying. The corpus keeps the null, bool, string, array and object
    // inputs, so it has plenty to kill this with.
    name: 'session/rejoin-token-accepts-any-json-type-again',
    file: 'native/libttp-party/ttp/session.cc',
    find: '  if (!v || v->type != Value::NUM) return false;',
    replace: '  if (!v) return false;',
    expect: 'session',
  },
  {
    // The heartbeat is an in-flight FLAG, not an echo AGE. Swap it and a
    // background tab whose ticks ran minutes apart reconnects a healthy socket.
    name: 'session/heartbeat-reads-echo-age-instead-of-the-flag',
    file: 'native/libttp-party/ttp/session.cc',
    find: '  if (hbPending && now - hbSentAt > kHeartbeatDeadMs) {',
    replace: '  if (now - hbSentAt > kHeartbeatDeadMs) {',
    expect: 'session',
  },
  {
    // The claim QR's URL: ?claim= must go BEFORE the fragment or the reconnect
    // lands on a relay shard that has never heard of the room.
    name: 'session/claim-url-appends-after-the-fragment',
    file: 'native/libttp-party/ttp/session.cc',
    find: '  return base + sep + "claim=" +\n         framing::encode_uri_component(js_number_to_string(peerIndex)) + frag;',
    replace: '  return base + frag + sep + "claim=" +\n         framing::encode_uri_component(js_number_to_string(peerIndex));',
    expect: 'session',
  },

  // ---- the track map + its snapshot codec.
  {
    // RDP runs on the SMOOTH sub-integer path and only THEN rounds. Round first
    // and every straight jitters by +/-0.5, which defeats the simplification and
    // blows the byte budget.
    name: 'schematic/rdp-runs-on-already-rounded-points',
    file: 'native/libttp-track/ttp/schematic.cc',
    find: '    return z0(js_fixed(js_max(0.0, js_min(VIEW - 1.0, n)), 1));',
    replace: '    return z0(js_fixed(js_max(0.0, js_min(VIEW - 1.0, n)), 0));',
    expect: 'schematic',
  },
  {
    // toFixed is not printf: it picks the integer minimizing |n/10^f - x| and
    // breaks ties away from zero. Truncating instead moves points by up to 0.1.
    name: 'schematic/tofixed-truncates-instead-of-rounding',
    file: 'native/libttp-track/ttp/schematic.cc',
    find: '  const std::string t = fixedText(v, digits);\n  return std::strtod(t.c_str(), nullptr);',
    replace: '  double p = 1; for (int i = 0; i < digits; i++) p *= 10;\n  return std::trunc(v * p) / p;',
    expect: 'schematic',
  },

  // ---- the display runtime (libttp-runtime), which had NO gate at all until
  // runtime_check: it lived in runtime/ttp_display.cc behind the Filament SDK,
  // so every leg compiled around it and every ctest looked straight past it.
  {
    name: 'camera/chase-damping-not-frame-rate-independent',
    file: 'native/libttp-runtime/ttp/camera.cc',
    find: 'const float decay = std::exp(-k * dt);',
    replace: 'const float decay = 1 - k * dt;',
    // Not runtime_check: its corpus samples settled legs, and the settled gap
    // does not depend on the decay.
    expect: 'frame_builder',
  },
  // The lag measured over the frame rather than the tuned 60 Hz one turns the
  // trail back into the plain lerp: the chase lurches as frame times vary.
  {
    name: 'camera/chase-lag-follows-the-frame-time',
    file: 'native/libttp-runtime/ttp/camera.cc',
    find: 'const float lag = TUNED_DT / (std::exp(k * TUNED_DT) - 1);',
    replace: 'const float lag = dt / (std::exp(k * dt) - 1);',
    expect: 'frame_builder',
  },
  {
    name: 'framing/lobby-orbit-stops-clearing-the-bbox',
    file: 'native/libttp-runtime/ttp/framing.cc',
    find: 'f.bbAx = halfX + BBOX_CLEARANCE;',
    replace: 'f.bbAx = halfX;',
    expect: 'runtime_check',
  },
  // The frame BUILDER, which runtime_check does not reach — it calls the camera,
  // framing and grid primitives itself and never runs the block that assembles a
  // frame out of them. frame_check is that gate.
  {
    name: 'frame/cell-aspect-transposed',
    file: 'native/libttp-runtime/ttp/frame_builder.cc',
    // The overview/lobby rigs derive the aspect from the surface (the race cams
    // take the caller's cell aspect instead — a cell is a tile of the LETTERBOXED
    // picture, which only the renderer knows). frame_check drives both.
    find: ': (float) d.width / (float) (d.height ? d.height : 1);',
    replace: ': (float) (d.height ? d.height : 1) / (float) d.width;',
    expect: 'frame_builder',
  },
  {
    name: 'frame/outlived-hold-drives-behind-the-overlay',
    file: 'native/libttp-runtime/ttp/frame_builder.cc',
    find: 'if (d.hold) for (size_t i = 0; i < cars.size(); i++) atRest(outCars[i]);',
    replace: '',
    expect: 'frame_builder',
  },
  {
    name: 'frame/roster-slot-taken-by-insertion-order',
    file: 'native/libttp-runtime/ttp/frame_builder.cc',
    find: 'if (d.roster[i] == cp->id) { cars[i] = cp.get(); break; }',
    replace: 'cars[i] = cp.get();',
    expect: 'frame_builder',
  },
  {
    name: 'frame/unarmed-banana-drawn',
    file: 'native/libttp-runtime/ttp/frame_builder.cc',
    find: 'if (now < b.liveAt) continue;',
    replace: '',
    expect: 'frame_builder',
  },

  // ---- the camera BASIS and the split-screen LENS. Both run on every race
  // frame and both were unpinned until 2026-07-29: every assertion that touched
  // them built its `want` by calling them, so the wiring was gated and the
  // functions were not. All four mutations below left the WHOLE 48-test suite
  // green. frame_check's testCameraMath now asserts the definition instead —
  // hand-computed conventions plus the algebra a look-at basis must satisfy.
  {
    name: 'camera/z-basis-reversed',
    file: 'native/libttp-runtime/ttp/vecmath.h',
    // The Z column points from the target BACK to the eye (a camera looks down
    // -Z). Flipping it renders the world backwards and leaves the basis
    // perfectly orthonormal, which is why lengths and angles cannot catch it.
    find: 'V3 z = eye - target;',
    replace: 'V3 z = target - eye;',
    expect: 'frame_builder',
  },
  {
    name: 'camera/basis-mirrored',
    file: 'native/libttp-runtime/ttp/vecmath.h',
    // Handedness alone: still orthonormal, still pointing the right way.
    find: 'const V3 y = cross(z, x);',
    replace: 'const V3 y = cross(x, z);',
    expect: 'frame_builder',
  },
  {
    name: 'camera/race-cell-takes-the-surface-aspect',
    file: 'native/libttp-runtime/ttp/frame_builder.cc',
    // A race cell is a tile of the FITTED picture, whose shape only the caller
    // knows. Measuring the surface instead is right at one player on 16:9 —
    // every ordinary fixture — and wrong for every split.
    find: '? cellAspect',
    replace: '? (float) d.width / (float) (d.height ? d.height : 1)',
    expect: 'frame_builder',
  },
  {
    name: 'camera/split-cell-crops',
    file: 'native/libttp-runtime/ttp/frame_builder.cc',
    // The lens rule: a cell is a small screen, not a crop of a big one. A fov
    // scaled by the layout is identity at one cell, so only a split can see it.
    find: 'look->fov : cam.fov;',
    replace: 'look->fov : cam.fov / (float) d.cells.size();',
    expect: 'frame_builder',
  },
  {
    name: 'sim/removed-car-keeps-its-finish',
    file: 'native/libttp-sim/ttp/game.cc',
    // raceOver() is finishedOrder_.size() >= cars_.size(), so a finished car
    // that leaves must come off BOTH sides. Losing this ends the race a car
    // early the first time someone crosses the line and then drops — which is
    // an ordinary mid-race disconnect, not a corner case. Green across all 48
    // tests until abi_check grew the sequence that can see it.
    find: 'if (i >= 0) finishedOrder_.erase(finishedOrder_.begin() + i);',
    replace: '',
    expect: 'abi',
  },

  // ---- the audio decisions. Three halves of one gate: the distance curve every
  // world cue is scaled by, the voice start/stop EDGE (which the traces exercise
  // 5900 times and no scripted case could), and the music trim — the one number
  // in this layer that a port is tempted to DERIVE rather than copy. Deriving it
  // with the vendored fdlibm pow is the exact mistake the corpus was re-recorded
  // to make catchable, and it is caught on the first pick of that song.
  {
    name: 'audio/impact-loses-its-payoff-floor',
    file: 'native/libttp-runtime/ttp/audio.cc',
    find: 'return a > 0 ? js_max(0.45, a) : 0;',
    replace: 'return a;',
    expect: 'audio',
  },
  {
    name: 'audio/voice-stop-is-not-an-edge',
    file: 'native/libttp-runtime/ttp/audio.cc',
    find: 'if (level <= VOICE_FLOOR) {',
    replace: 'if (level <= VOICE_FLOOR) { { Command z; z.kind = Command::VOICE_STOP; z.name = cue;'
      + ' z.id = id; out.push_back(z); return; }',
    expect: 'audio',
  },
  {
    name: 'audio/music-trim-derived-with-pow',
    file: 'native/libttp-runtime/ttp/audio.cc',
    // One song's trim, as ttp_fd_pow(10, (-19.2 - -15.7) / 20) computes it: one
    // ULP below the literal V8's `10 ** x` produced and the corpus recorded.
    // Spelled as the number rather than as the pow CALL because a linkage
    // specification is illegal at block scope, so the honest mutation would not
    // compile — and a mutation that does not compile proves nothing.
    find: '169, -15.7, 0.6683439175686147)',
    replace: '169, -15.7, 0.66834391756861455)',
    expect: 'audio',
  },

  // ---- the party C ABI marshalling (ttp_party.cc).
  {
    name: 'party-abi/add-player-drops-game-fields',
    file: 'native/runtime/ttp_party.cc',
    find: 'if (ok && f.type == Value::OBJ) fields = f.obj;',
    replace: '',
    expect: 'abi',
  },
  {
    name: 'party-abi/event-queue-not-drained',
    file: 'native/runtime/ttp_party.cc',
    find: '  rh->events.clear();',
    replace: '',
    expect: 'abi',
  },
  {
    // The one place the party ABI reads the sim: who is holding a car. Lose it
    // and every racer reads as a late joiner waiting for the next race.
    name: 'party-abi/active-order-never-sees-the-cars',
    file: 'native/runtime/ttp_party.cc',
    find: 'for (const auto& c : g->cars()) active.push_back(c->id);',
    replace: '',
    expect: 'abi',
  },
  {
    name: 'party-abi/classify-mislabels-bad-frames',
    file: 'native/runtime/ttp_party.cc',
    find: 'out.set("route", Value::Str("none"));',
    replace: 'out.set("route", Value::Str("message"));',
    expect: 'abi',
  },

  // ---- the C ABI marshalling.
  {
    name: 'abi/brake-bit-never-marshalled',
    file: 'native/runtime/ttp_runtime.cc',
    find: 'if (mask & 2) { in.hasB = true; in.b = b; }',
    replace: '',
    expect: 'abi',
  },
  {
    name: 'abi/car-world-pos-wrong-component',
    file: 'native/runtime/ttp_runtime.cc',
    find: 'out3[0] = c->pose.pos.x;',
    replace: 'out3[0] = 0;',
    expect: 'abi',
  },
  {
    name: 'abi/standings-emit-empty-name',
    file: 'native/runtime/ttp_runtime.cc',
    find: 'if (!st.seatNull) {',
    replace: 'if (true) {',
    expect: 'abi',
  },
  // The bots the SHIPPED game races are constructed here and driven inside
  // ttp_update. Until the ai-live trace joined the abi check, every fixture
  // added its cars as humans and replayed recorded inputs, so this whole
  // construction could be wrong with all 32 tests green.
  {
    name: 'abi/bot-persona-lane-bias-dropped',
    file: 'native/runtime/ttp_runtime.cc',
    find: 'STEER_GAIN, b.laneBias,',
    replace: 'STEER_GAIN, 0.0,',
    expect: 'abi',
  },

  // ---- the adaptive render scale's STATE. The RULE beside it was assertion-
  // gated from the day it was written; this half was three shells' hand-written
  // bookkeeping until it moved into C++, and nothing anywhere could execute it.
  // Every mutation below is a bug one of those shells actually had.
  {
    // The ceiling is the BAND's. Left at a baked-in 1.0, a HiDPI browser prices
    // frames drawn at 2.0 as though they cost that at 1.0 — poisoning the cost
    // model's first observation — and halves a canvas nobody asked it to touch.
    name: 'render-scale/ceiling-not-adopted',
    file: 'native/libttp-runtime/ttp/render_scale_controller.cc',
    find: 'if (limits.max > 0.0) point_.scale = limits.max;',
    replace: '',
    expect: 'render_scale',
  },
  {
    // The panel period is learned off the TICK series, which runs at the panel's
    // rate whether or not a frame drew. Learned off presents, a box skipping two
    // ticks in three reports a 20 Hz panel and is judged against a budget three
    // times too generous.
    name: 'render-scale/floor-learned-from-presents',
    file: 'native/libttp-runtime/ttp/render_scale_controller.cc',
    find: 'floorMs_ = presentBaseline(floorMs_, r.frame.p50);',
    replace: 'floorMs_ = presentBaseline(floorMs_, r.present.p50);',
    expect: 'render_scale',
  },
  {
    // …and off the ticks' MEDIAN. rAF stamps jitter ±2 ms around the vsync under
    // load, so a window's p05 on a 120 Hz panel reads as a 154 Hz one — and the
    // floor only falls, so every frame is priced against it for the life of
    // the page.
    name: 'render-scale/floor-learned-from-the-p05',
    file: 'native/libttp-runtime/ttp/render_scale_controller.cc',
    find: 'floorMs_ = presentBaseline(floorMs_, r.frame.p50);',
    replace: 'floorMs_ = presentBaseline(floorMs_, r.frame.p05);',
    expect: 'render_scale',
  },
  {
    // The window that decided a move describes the OLD buffer. Kept, it judges
    // the new resolution on the old one's frames for the next two seconds, which
    // is how a controller talks itself into a second step it does not need.
    name: 'render-scale/window-kept-across-a-move',
    file: 'native/libttp-runtime/ttp/render_scale_controller.cc',
    find: '  mon.reset();',
    replace: '',
    expect: 'render_scale',
  },
  {
    // Late presents are counted against the period the POINT is due at — the
    // panel's times the divisor. Against one vsync, the host's deliberate half
    // rate reads as a miss a frame and walks a healthy box to the floor.
    name: 'render-scale/missed-against-one-vsync',
    file: 'native/libttp-runtime/ttp/render_scale_controller.cc',
    find: 'const double due = pointPeriodMs(point_, limits);',
    replace: 'const double due = limits.panelMs;',
    expect: 'render_scale',
  },
  {
    // A scene's first seconds are assembly, not cost. Judged, a race that is
    // slow while it builds steps down off its own loading.
    name: 'render-scale/grace-judged',
    file: 'native/libttp-runtime/ttp/render_scale_controller.cc',
    find: '      && (opening || tMs - sceneMs_ >= kScaleSceneGraceSec * 1000.0)) {',
    replace: '      ) {',
    expect: 'render_scale',
  },
  {
    // A count that has raced starts on its rung. On the opening's terms every race of a
    // cup could lose a rung to one stuttering second.
    name: 'render-scale/opening-for-a-known-count',
    file: 'native/libttp-runtime/ttp/render_scale_controller.cc',
    find: '      && sceneCells_ > 0 && !raced_[sceneCells_];',
    replace: '      && sceneCells_ > 0;',
    expect: 'render_scale',
  },
  {
    // …and a resize's first seconds are the reallocation's. Judged, a Mac
    // holding its ceiling stepped a rung down on every fullscreen toggle.
    name: 'render-scale/resize-grace-judged',
    file: 'native/libttp-runtime/ttp/render_scale_controller.cc',
    find: 'const bool resizing = resized_ && tMs - resizedMs_ < kScaleResizeGraceSec * 1000.0;',
    replace: 'const bool resizing = false;',
    expect: 'render_scale',
  },
  {
    // The results board's frames price the board. Judged, its frost stepped the
    // Apple TV's split down a rung before the cup's next race.
    name: 'render-scale/board-judged',
    file: 'native/libttp-runtime/ttp/render_scale_controller.cc',
    find: 'const bool coasting = coasted_;',
    replace: 'const bool coasting = false;',
    expect: 'render_scale',
  },
  {
    // …and the race's clean run climbed on the first bar to run out under it.
    name: 'render-scale/board-climbs',
    file: 'native/libttp-runtime/ttp/render_scale_controller.cc',
    find: 'if (coasting) cleanRun_ = 0;',
    replace: '(void) coasting;',
    expect: 'render_scale',
  },
  {
    // A band change keeps the PICTURE. Left to the cadence, the old scale is
    // placed downward on the new surface's rungs, and every exit from
    // fullscreen cost a rung no missed frame asked for.
    name: 'render-scale/band-change-keeps-the-scale',
    file: 'native/libttp-runtime/ttp/render_scale_controller.cc',
    find: '    return remap(tMs, limits, out);',
    replace: '    (void) 0;',
    expect: 'render_scale',
  },
  {
    // A frozen frame is ONE late present, however many vsyncs it covers.
    // Counted as vsyncs, a 400 ms freeze is past the step-down count on its
    // own, and a brightness key pressed a few times walked a Mac down a rung a
    // press.
    name: 'render-scale/hiccup-counted-as-load',
    file: 'native/libttp-runtime/ttp/render_scale_controller.cc',
    find: 'lateNow += missed > 0;',
    replace: 'lateNow += missed;',
    expect: 'render_scale',
  },
  {
    // A step down wants lateness that has LASTED: kDownMinSec late seconds in a
    // row. On the window alone, one second at a quarter rate stepped a 120 Hz
    // page down, and a burst that had ended stepped the rung below again.
    name: 'render-scale/down-without-a-late-run',
    file: 'native/libttp-runtime/ttp/render_scale.h',
    find: 'if (late >= downLate && lateRun >= downMinSec) return std::max(at - 1, 0);',
    replace: 'if (late >= downLate) return std::max(at - 1, 0);',
    expect: 'render_scale',
  },
  {
    // The step-down count is a stretch of PICTURE. Counted in frames at 60 Hz,
    // a 120 Hz panel is held to twice the standard.
    name: 'render-scale/down-counted-in-frames',
    file: 'native/libttp-runtime/ttp/render_scale.h',
    find: 'return dueMs > 0.0 ? std::max(1, (int) std::lround(kDownLateMs / dueMs)) : 1;',
    replace: 'return 15;',
    expect: 'render_scale',
  },
  {
    // A clean second allows a stray. Demanding a perfect one, a browser at
    // 120 Hz that something stepped down never climbs back.
    name: 'render-scale/climb-wants-a-perfect-second',
    file: 'native/libttp-runtime/ttp/render_scale.h',
    find: 'return late <= std::max(1, (int) std::lround(vsyncs * kCleanLateShare));',
    replace: 'return late == 0;',
    expect: 'render_scale',
  },
  {
    // …and never none. As a bare share it rounds to zero at 25 Hz, the half
    // rate of a 50 Hz TV, where one stray then ends every clean run.
    name: 'render-scale/clean-share-rounds-to-none',
    file: 'native/libttp-runtime/ttp/render_scale.h',
    find: 'return late <= std::max(1, (int) std::lround(vsyncs * kCleanLateShare));',
    replace: 'return late <= (int) std::lround(vsyncs * kCleanLateShare);',
    expect: 'render_scale',
  },
  {
    // A resize keeps the ceiling only where the count has not lost it. Kept
    // regardless, a window on its own ceiling goes fullscreen straight onto
    // the 2160 it lost a minute ago.
    name: 'render-scale/resize-carries-the-ceiling-onto-a-bar',
    file: 'native/libttp-runtime/ttp/render_scale_controller.cc',
    find: '  const bool atCeiling = point_.scale >= max_ - 1e-9\n      && !barred(',
    replace: '  const bool atCeiling = point_.scale >= max_ - 1e-9\n      || !barred(',
    expect: 'render_scale',
  },
  {
    // A bar holds every rung of as many lines or more. Matched to the lost
    // rung alone, a window that lost its 1818-line ceiling climbs to 2160 the
    // moment it goes fullscreen.
    name: 'render-scale/bar-holds-only-its-own-lines',
    file: 'native/libttp-runtime/ttp/render_scale_controller.cc',
    find: 'if (tMs < b.untilMs && b.lines <= lines + 0.5) return true;',
    replace: 'if (tMs < b.untilMs && std::fabs(b.lines - lines) < 0.5) return true;',
    expect: 'render_scale',
  },
  {
    // A lost rung is barred. Without the bar, four players on the box try
    // 1080 every kUpSec: two hitches and seconds of drops each time.
    name: 'render-scale/lost-rung-not-barred',
    file: 'native/libttp-runtime/ttp/render_scale_controller.cc',
    find: '    bar(slot, list[at].scale * baseLines_, tMs);',
    replace: '    (void) 0;',
    expect: 'render_scale',
  },
  {
    // …and the bar is read on the climb.
    name: 'render-scale/bar-ignored-on-the-climb',
    file: 'native/libttp-runtime/ttp/render_scale_controller.cc',
    find: 'const bool aboveBarred = at + 1 < n && barred(slot, list[at + 1].scale * baseLines_, tMs);',
    replace: 'const bool aboveBarred = false;',
    expect: 'render_scale',
  },
  {
    // A rung entered by a step down was passed through, not tried. Barred, a
    // few seconds of outside load held every rung above the floor for the bar.
    name: 'render-scale/passed-rung-barred',
    file: 'native/libttp-runtime/ttp/render_scale_controller.cc',
    find: 'if (down && !steppedDown_ && tMs - enteredMs_ < kTrySec * 1000.0) {',
    replace: 'if (down && tMs - enteredMs_ < kTrySec * 1000.0) {',
    expect: 'render_scale',
  },
  {
    // A scene build forgives nothing: a cup is one session. Forgiven, every
    // race of a four-player cup tries 1080 again on its first clean streak.
    name: 'render-scale/scene-clears-the-bars',
    file: 'native/libttp-runtime/ttp/render_scale_controller.cc',
    find: '  lateRun_ = 0;\n  cleanRun_ = 0;\n}\n\nbool RenderScaleController::poll(',
    replace: '  lateRun_ = 0;\n  cleanRun_ = 0;\n  for (auto& r : bars_) for (Bar& b : r) b = Bar{};\n}\n\nbool RenderScaleController::poll(',
    expect: 'render_scale',
  },
  {
    // A rung that stood kTrySec is not lost when it goes late. Barred, a
    // page that met a lap's heavy stretch (or an outside burst) after holding
    // its ceiling waited out the bar instead of climbing back.
    name: 'render-scale/held-rung-barred',
    file: 'native/libttp-runtime/ttp/render_scale_controller.cc',
    find: 'if (down && !steppedDown_ && tMs - enteredMs_ < kTrySec * 1000.0) {',
    replace: 'if (down && !steppedDown_) {',
    expect: 'render_scale',
  },
  {
    // A scene starts where its cell count left off. Without it the lobby's
    // 1080 is where every four-player race starts, and each one drops on its
    // grid.
    name: 'render-scale/count-not-remembered',
    file: 'native/libttp-runtime/ttp/render_scale_controller.cc',
    find: '  if (sceneCells_ >= 0) rungOf_[sceneCells_] = point_.scale * baseLines_;',
    replace: '',
    expect: 'render_scale',
  },
  {
    // A count not seen yet starts where the scene before it was: only late
    // presents move the rung. Lowered on a guess, a device that holds the
    // lobby's 1080 starts every new player count at 720.
    name: 'render-scale/new-count-lowered',
    file: 'native/libttp-runtime/ttp/render_scale_controller.cc',
    find: '        : at;',
    replace: '        : std::max(at - 1, 0);',
    expect: 'render_scale',
  },
  {
    // The present series is what a skip storm shows up in; the tick series is a
    // flat vsync period straight through one. Folding presents as ticks is the
    // shape both TV shells' readouts had before the split.
    name: 'perf/present-series-folded-as-ticks',
    file: 'native/libttp-runtime/ttp/perf_stats.cc',
    find: '  r.present = foldPresents(ring_);',
    replace: '  r.present = foldOne(ring_, &Sample::intervalMs);',
    expect: 'perf',
  },
];

// ---------------------------------------------------------------------------
const run = (cmd, cmdArgs, opts = {}) =>
  spawnSync(cmd, cmdArgs, { cwd: ROOT, encoding: 'utf8', ...opts });

function configure() {
  if (fs.existsSync(path.join(BUILD, 'CMakeCache.txt'))) return;
  console.log(`configuring ${path.relative(ROOT, BUILD)} (Release, first run only)`);
  const r = run('cmake', ['-S', 'native', '-B', BUILD, '-DCMAKE_BUILD_TYPE=Release']);
  if (r.status !== 0) {
    console.error(r.stdout || '', r.stderr || '');
    throw new Error('cmake configure failed');
  }
}

function build() {
  const r = run('cmake', ['--build', BUILD, '--parallel']);
  return { ok: r.status === 0, log: `${r.stdout || ''}${r.stderr || ''}` };
}

// A forward timestamp, so no build system can mistake a patched file for an old one.
function touchForward(file) {
  const t = new Date(Date.now() + 2000);
  fs.utimesSync(file, t, t);
}

function ctestPasses(name) {
  const r = run('ctest', ['--test-dir', BUILD, '-R', `^${name}$`, '--output-on-failure']);
  const ran = /tests passed|tests failed|No tests were found/.test(`${r.stdout}${r.stderr}`);
  if (!ran) {
    console.error(`${r.stdout || ''}${r.stderr || ''}`);
    throw new Error(`ctest did not report on '${name}' — is that a real test name?`);
  }
  if (/No tests were found/.test(`${r.stdout}${r.stderr}`)) {
    throw new Error(`no ctest named '${name}'`);
  }
  return r.status === 0;
}

function main() {
  const selected = MUTATIONS.filter((m) => !only || m.name.includes(only));
  if (listOnly) {
    for (const m of MUTATIONS) console.log(`${m.name}  ->  ${m.expect}`);
    return;
  }
  if (!selected.length) throw new Error(`--only=${only} matched no mutation`);

  // Refuse to run over uncommitted work in the files we are about to vandalise.
  // Restore is robust, but "robust" is not a promise worth betting someone's edits on.
  const targets = [...new Set(selected.map((m) => m.file))];
  const dirty = run('git', ['status', '--porcelain', '--', ...targets]).stdout.trim();
  if (dirty) {
    console.error(`refusing to run: uncommitted changes in files this script mutates\n${dirty}`);
    console.error('commit or stash them first.');
    process.exitCode = 2;
    return;
  }

  configure();
  const baseline = build();
  if (!baseline.ok) {
    console.error(baseline.log);
    throw new Error('baseline build failed — fix the tree before mutation-checking');
  }

  const originals = new Map();
  for (const rel of targets) {
    const abs = path.join(ROOT, rel);
    originals.set(rel, fs.readFileSync(abs));
  }
  const restoreAll = () => {
    for (const [rel, buf] of originals) {
      const abs = path.join(ROOT, rel);
      fs.writeFileSync(abs, buf);
      touchForward(abs);
    }
  };
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => { restoreAll(); process.exit(130); });
  }

  const results = [];
  try {
    for (const m of selected) {
      const abs = path.join(ROOT, m.file);
      const src = originals.get(m.file).toString();
      if (!src.includes(m.find)) {
        const note = m.optional ? 'skipped (anchor moved)' : 'ANCHOR MISSING';
        results.push({ ...m, status: note });
        console.log(`${note.padEnd(22)} ${m.name}`);
        continue;
      }

      fs.writeFileSync(abs, src.replace(m.find, m.replace));
      touchForward(abs);

      const b = build();
      let status;
      if (!b.ok) {
        // A mutation that will not compile proves nothing either way.
        status = m.optional ? 'skipped (no compile)' : 'DID NOT COMPILE';
      } else {
        status = ctestPasses(m.expect) ? 'NOT CAUGHT' : 'caught';
      }
      results.push({ ...m, status });
      console.log(`${status.padEnd(22)} ${m.name}  ->  ${m.expect}`);

      fs.writeFileSync(abs, originals.get(m.file));
      touchForward(abs);
    }
  } finally {
    restoreAll();
  }

  // The tree is back; prove the suite is green again, so a mutation can never be
  // left behind silently.
  const after = build();
  if (!after.ok) {
    console.error(after.log);
    throw new Error('post-restore build failed — the tree may not be pristine, check git status');
  }

  const bad = results.filter((r) => r.status === 'NOT CAUGHT' || r.status === 'ANCHOR MISSING' ||
    r.status === 'DID NOT COMPILE');
  const caught = results.filter((r) => r.status === 'caught').length;
  const skipped = results.filter((r) => r.status.startsWith('skipped')).length;

  console.log(`\n${caught}/${selected.length} mutations caught` +
    (skipped ? `, ${skipped} skipped` : '') + (bad.length ? `, ${bad.length} PROBLEMS` : ''));

  if (bad.length) {
    console.error('\nEach of these means a blind gate or dead code:');
    for (const r of bad) console.error(`  ${r.status}: ${r.name} (expected ${r.expect} to fail)`);
    process.exitCode = 1;
  }
}

// tests/mutation-anchors.test.js imports the list; only a run vandalises the tree.
if (process.argv[1] === fileURLToPath(import.meta.url)) main();
