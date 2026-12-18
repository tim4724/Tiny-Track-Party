// C ABI conformance check — drives runtime/ttp_runtime.h through its EXPORTED C
// entry points, the same surface public/display/engine/native/ttp_runtime.mjs
// hands the browser.
//
// WHY THIS EXISTS. The glue in runtime/ttp_runtime.cc + ttp_party.cc (~1500
// lines: handle tables, JSON marshalling, session-vs-bare-Game dispatch) used to
// be compiled by exactly ONE target — the emscripten browser module. ctest
// therefore never saw it: every other check links the libraries directly and
// calls C++ objects. Its only test was tests/runtime-abi.test.js in Node, which
// replays one trace and touches ten exports, so 21 of the 58 declared entry
// points were exercised by nothing anywhere. Marshalling bugs (a wrong key, a
// dropped null, an id parsed as the wrong JSON type) live exactly here and are
// invisible to a check that talks to Game directly.
//
// TWO KINDS OF GATE LIVE HERE, and which one a section can use follows from
// what the export IS.
//
//   A CORPUS REPLAY, wherever a JSON-taking spelling still exists. The frozen
//   fixture was recorded off the JS twin, so replaying it through the C
//   boundary puts JS-recorded evidence on every platform leg: the golden
//   traces (ttp_process_input/ttp_update), grandprix-corpus (ttp_gp_*),
//   framing-corpus, and the surviving arms of ui-corpus.
//
//   AN EQUIVALENCE, wherever the export is a HANDLE WALK. A walk adds no rule —
//   it GATHERS what a shell used to gather and SEQUENCES rules a shell used to
//   sequence — so no corpus can cover it and none should be invented. The
//   expected value is composed IN THE SAME RUN out of the C++ decision
//   functions the walk calls (race::, ttp::rt::ui::, ttp::session::, RoomFlow)
//   over the same state, and compared with the walk's answer. That keeps the
//   gate true when a shape changes and stops it becoming a stale second copy
//   of the wire format.
//
// THE JSON-TAKING SPELLINGS THAT DIED took their replays with them, and that is
// a deliberate trade rather than lost coverage: the corpora they replayed are
// still authoritative through the C++-level checks (roomflow_check,
// session_check, raceflow_check, ui_check), which is where the RULES were
// always proven. What is gone is the second, marshalling-level pass over the
// same fixture — replaced here by the equivalences above.
//
// Nothing in this file re-records a corpus, and nothing here may become the
// oracle for a rule: a rule's oracle is the frozen JS recording, always.

#include <algorithm>

#include "ttp/ai_driver.h"         // aiSkillForTier — the CPU skill a cup launches with
#include "ttp/blobstore.h"
#include "ttp/car_skins.h"
#include <cmath>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <limits>
#include <map>
#include <string>
#include <vector>

#include "corpus_diff.h"  // read_line + diff_val
#include "generated/track_defs.h"
#include "ttp/canonical.h"
#include "ttp/json_parse.h"
#include "ttp/json_read.h"
#include "ttp/race_track.h"
#include "ttp/race_track_json.h"
#include "ttp/trackbuilder.h"
// TWO library headers this ABI check reaches past its own boundary for, each
// for its own reason.
//
// Game::giveItem STAGES a held item for the ITEM-push gate. The C ABI exports
// no item mutator on purpose (native/CLAUDE.md), and rolling a real box would
// mean ticking the sim until a car happens to cross one — so the check reaches
// the engine through the session seam, exactly as replay_cli does.
#include "ttp/game.h"
// ttp::protocol::manifest() is the ORACLE for ttp_protocol_manifest_json: the
// export's only claim is that it hands the library's own tables over unchanged,
// and the sole way to state that is to hold the two side by side.
#include "ttp/protocol.h"
#include "ttp/schematic.h"
// The DECISION LAYERS the handle walks sequence, reached directly so the
// expected side of every equivalence is the rule itself rather than a
// transcription of it. race_flow.h and ui_model.h are libttp-runtime's;
// room_flow.h and session.h are libttp-party's. This check already links both
// libraries and recompiles the shims, which is the same standing this file's
// includes of ttp_room.h / ttp_session.h have.
#include "ttp/grand_prix.h"  // CupSeries::lastRaceOrder — the chained grid the race walks read
#include "ttp/progression.h"  // the star record's rules — uiProgression composes them
#include "ttp/perf_stats.h"  // the window the countdown gate's agreement composes over
#include "ttp/race_flow.h"
#include "ttp/render_scale_controller.h"  // the frame-rate choice the lobby frame offers
#include "ttp/room_flow.h"
#include "ttp/session.h"
#include "ttp/theme.h"  // each biome's strip cue, held to the ABI's cue table
#include "ttp/ui_model.h"
#include "ttp_audio.h"
#include "ttp_live.h"     // the shared live gathers the race + ui walks compose over
#include "ttp_progress.h" // the lock every walk asks, paywall included
#include "ttp_room.h"     // the room seam: the pick slot, the machine, the synced reads
#include "ttp_session.h"  // the session seam: the live Game, the cup series
#include "ttp_net.h"
#include "ttp_party.h"
#include "ttp_perf.h"  // the frame window the countdown gate reads through its seam
#include "ttp_runtime.h"
#include "ttp_theme.h"
#include "ttp_race.h"
#include "ttp_ui.h"

using namespace ttp;
using namespace ttp::corpus;
namespace ui = ttp::rt::ui;
namespace race = ttp::rt::race;
namespace ns = ttp::session;

namespace {

int failures = 0;
int checks = 0;

void fail(const std::string& what) {
  if (++failures <= 25) std::fprintf(stderr, "FAIL %s\n", what.c_str());
}

void check(bool ok, const std::string& what) {
  checks++;
  if (!ok) fail(what);
}

// Re-spell a parsed JSON tree in the frozen corpus's hexJSON: numbers become
// x<16-hex IEEE-754 bits>, everything else keeps its JSON form, keys stay in the
// order they were parsed in. Used to compare ttp_track_json's decimal output
// against the hex writer bit-for-bit — decimals cannot be diffed as text (two
// spellings of one double), bit patterns can.
std::string rehex(const Value& v) {
  switch (v.type) {
    case Value::NUM: {
      std::string o;
      ttp::rtjson::hex_number(o, v.num);
      return o;
    }
    case Value::BOOL: return v.b ? "true" : "false";
    case Value::NUL: return "null";
    case Value::STR: return json_quote(v.str);
    case Value::ARR: {
      std::string o = "[";
      for (size_t i = 0; i < v.arr.size(); i++) {
        if (i) o += ",";
        o += rehex(v.arr[i]);
      }
      return o + "]";
    }
    case Value::OBJ: {
      std::string o = "{";
      bool first = true;
      for (const auto& kv : v.obj) {
        if (kv.second.type == Value::UNDEF) continue;
        if (!first) o += ",";
        first = false;
        o += json_quote(kv.first);
        o += ":";
        o += rehex(kv.second);
      }
      return o + "}";
    }
    default: return "null";
  }
}

// A peer id crosses the ABI as a JSON scalar — `3` and `"3"` are different peers.
std::string idJson(const Value* v) {
  if (!v || v->type == Value::UNDEF) return "null";
  return canonical_stringify(*v);
}

Value parseOrNull(const char* text, const char* what) {
  Value v;
  std::string err;
  if (!read_line(text ? text : "null", v, &err)) {
    fail(std::string(what) + ": invalid JSON from the ABI (" + err + ")");
    return Value::Null();
  }
  return v;
}

// One field of a parsed ABI answer, or a typed hole that diffs loudly rather
// than defaulting into agreement.
Value at(const Value& v, const char* key) {
  const Value* f = v.find(key);
  return f ? *f : Value::Str(std::string("<missing ") + key + ">");
}

// A roster (ttp_room_list_json's answer) as the ui model's entries. The
// composed expectations run the rules over the SAME rows the walk reads, so
// this is the one place a roster is turned into rule input here.
std::vector<ui::RosterEntry> rosterEntriesOf(const Value& arr) {
  std::vector<ui::RosterEntry> out;
  if (arr.type != Value::ARR) return out;
  for (const Value& p : arr.arr) {
    ui::RosterEntry e;
    e.peerIndex = json::id_of<ui::Id>(p.find("peerIndex"));
    e.name = json::str_field(p, "name");
    e.colorIndex = json::num_field(p, "colorIndex");
    e.carIndex = json::opt_num<ui::OptNum>(p.find("carIndex"));
    e.skinIndex = json::num_field(p, "skinIndex");
    e.connected = json::truthy(p.find("connected"));
    e.ready = json::truthy(p.find("ready"));
    out.push_back(std::move(e));
  }
  return out;
}

Value optVal(const ui::OptNum& n) { return n.has ? Value::Num(n.v) : Value::Null(); }
Value optVal(const ui::OptStr& s) { return s.has ? Value::Str(s.v) : Value::Null(); }

// ---------------------------------------------------------------------------
// Part 1: a golden trace, through the ABI.
// ---------------------------------------------------------------------------
bool traceThroughAbi(const std::string& path) {
  std::ifstream in(path);
  if (!in) { fail("cannot open trace " + path); return false; }

  std::string line;
  if (!std::getline(in, line)) { fail("empty trace"); return false; }
  Value header;
  std::string err;
  if (!read_line(line, header, &err)) { fail("trace header: " + err); return false; }

  const std::string trackId = header.find("trackId")->str;
  const uint32_t seed = (uint32_t)header.find("seed")->num;
  const int laps = (int)header.find("laps")->num;
  const double dt = header.find("dt")->num;

  const int h = ttp_session_begin(trackId.c_str(), seed, laps, nullptr);
  if (h <= 0) { fail("ttp_session_begin returned " + std::to_string(h)); return false; }

  // Humans are fed every recorded input. Bots are added with ttp_add_bot and
  // ttp_update drives them INSIDE the wasm from their persona knobs — the exact
  // path the shipped game runs — in every trace, ai-live or not: a bot is a
  // different car to the sim (it never drifts), and the ABI seats one only by
  // driving it, so a bot fed its recorded inputs as a human would not be the
  // car the trace recorded.
  std::vector<std::pair<std::string, std::string>> keyToIdJson;  // String(id) -> id JSON
  std::vector<std::string> botKeys;                              // driven in-wasm, inputs skipped
  for (const Value& r : header.find("roster")->arr) {
    const Value* id = r.find("id");
    const std::string idJson = canonical_stringify(*id);
    const std::string key = id->type == Value::STR ? id->str : js_number_to_string(id->num);
    keyToIdJson.emplace_back(key, idJson);

    const Value* kind = r.find("kind");
    if (kind && kind->str == "bot") {
      const Value* caution = r.find("caution");
      const Value* laneBias = r.find("laneBias");
      const Value* aiSeed = r.find("aiSeed");
      ttp_add_bot(h, idJson.c_str(), caution ? caution->num : 1.0,
                  laneBias ? laneBias->num : 0.0,
                  aiSeed ? (uint32_t)aiSeed->num : 0u, nullptr);
      botKeys.push_back(key);
    } else {
      ttp_add_human(h, idJson.c_str(), nullptr);
    }
  }
  ttp_session_start(h, -1);  // no countdown: racing from frame 0, bare-Game equivalent
  check(ttp_racing(h) == 1, "ttp_racing == 1 immediately in no-countdown mode");

  int frames = 0, badHash = 0, badEvents = 0;
  while (std::getline(in, line)) {
    if (line.empty()) continue;
    Value rec;
    if (!read_line(line, rec, &err)) { fail("trace frame: " + err); return false; }

    if (const Value* inputs = rec.find("inputs")) {
      for (const auto& kv : inputs->obj) {
        if (kv.second.type == Value::UNDEF) continue;
        // An in-wasm bot's recorded input is the ORACLE, not an instruction:
        // feeding it back would prove nothing about the AI the game runs.
        bool isBot = false;
        for (const auto& bk : botKeys) if (bk == kv.first) { isBot = true; break; }
        if (isBot) continue;
        const std::string* idJson = nullptr;
        for (const auto& m : keyToIdJson) if (m.first == kv.first) { idJson = &m.second; break; }
        if (!idJson) { fail("input for unknown car key " + kv.first); return false; }

        const Value* s = kv.second.find("s");
        const Value* b = kv.second.find("b");
        const Value* u = kv.second.find("u");
        int mask = 0;
        if (s && s->type == Value::NUM) mask |= 1;
        if (b && (b->type == Value::NUM || b->type == Value::BOOL)) mask |= 2;
        if (u && u->type == Value::NUM) mask |= 4;
        const double bv = !b ? 0.0 : (b->type == Value::BOOL ? (b->b ? 1.0 : 0.0) : b->num);
        ttp_process_input(h, idJson->c_str(), mask, s ? s->num : 0.0, bv, u ? u->num : 0.0, 0.0, 0.0);
      }
    }
    ttp_update(h, dt);
    frames++;

    // Snapshot hash: the canonical serializer end-to-end, through the ABI's
    // own string buffer.
    const std::string hash = fnv1a_hex(ttp_snapshot_json(h));
    const Value* want = rec.find("hash");
    if (want && hash != want->str) {
      if (badHash++ == 0) {
        fail("frame " + js_number_to_string(rec.find("frame")->num) +
             ": snapshot hash " + hash + ", recorded " + want->str);
      }
    }

    // ttp_events_json also carries the reconstructed session beats
    // (_countdown/_raceStart/_raceEnd); the fixture records only race events.
    Value got;
    if (!read_line(ttp_events_json(h), got, &err)) { fail("events json: " + err); return false; }
    Value filtered = Value::Arr();
    for (const Value& e : got.arr) {
      const Value* t = e.find("type");
      if (t && !t->str.empty() && t->str[0] == '_') continue;
      filtered.push(e);
    }
    const Value* recEvents = rec.find("events");
    Value empty = Value::Arr();
    const Diff d = diff_val(recEvents ? *recEvents : empty, filtered, "events");
    if (d.differ && badEvents++ == 0) {
      fail("frame " + js_number_to_string(rec.find("frame")->num) + " events at " +
           d.path + ": recorded " + d.expected + ", actual " + d.actual);
    }
  }

  check(badHash == 0, "every frame's snapshot hash matched (" + std::to_string(badHash) + " bad)");
  check(badEvents == 0, "every frame's events matched (" + std::to_string(badEvents) + " bad)");
  ttp_dispose(h);
  std::printf("  trace through the ABI: %d frames\n", frames);
  return badHash == 0 && badEvents == 0;
}

// ---------------------------------------------------------------------------
// Part 2: the cup-series corpus, through ttp_gp_*.
// ---------------------------------------------------------------------------
bool gpThroughAbi(const std::string& path) {
  std::ifstream in(path);
  if (!in) { fail("cannot open gp corpus " + path); return false; }

  std::string line;
  if (!std::getline(in, line)) { fail("empty gp corpus"); return false; }

  int scripts = 0, bad = 0;
  std::string err;
  while (std::getline(in, line)) {
    if (line.empty()) continue;
    Value root;
    if (!read_line(line, root, &err)) { fail("gp corpus: " + err); return false; }
    if (root.has("bagCase")) continue;  // ShuffleBag is C++-internal; grandprix_check owns it

    const Value* config = root.find("config");
    const Value* cup = config->find("cup");
    const bool endless = config->find("endless")->b;

    const int g = ttp_gp_create(canonical_stringify(*cup).c_str(), endless ? 1 : 0);
    if (g <= 0) { fail("ttp_gp_create returned " + std::to_string(g)); return false; }
    scripts++;
    const std::string name = root.find("name")->str;

    int step = 0;
    for (const Value& s : root.find("steps")->arr) {
      const std::string op = s.find("op")->str;
      const Value* digest = s.find("digest");

      if (op == "applyRace") {
        // Endless draws are the HOST's in this ABI (ttp_gp_apply_race takes the
        // next draw as an argument, so the page RNG stays out of the sim). The
        // corpus recorded a C++-side bag, so replay its appended id as the draw:
        // the tracks list in the digest names it.
        std::string drawn;
        if (endless) {
          const Value* tracks = digest->find("tracks");
          if (tracks && !tracks->arr.empty()) drawn = tracks->arr.back().str;
        }
        const Value* field = s.find("field");
        Value emptyArr = Value::Arr();
        ttp_gp_apply_race(g,
                          canonical_stringify(*s.find("results")).c_str(),
                          canonical_stringify(field ? *field : emptyArr).c_str(),
                          endless && !drawn.empty() ? drawn.c_str() : nullptr);
      } else if (op == "advance") {
        ttp_gp_advance(g);
      } else if (op == "rekey") {
        ttp_gp_rekey(g,
                     canonical_stringify(*s.find("oldId")).c_str(),
                     canonical_stringify(*s.find("newId")).c_str());
      }

      // Rebuild the recorded digest from ONE state read. The digest's keys are
      // the JS oracle's, so they are re-spelled off the state object rather
      // than renamed in the fixture — `currentTrackId` for `currentTrack`, and
      // `nextTrackId`, which the state answers as a REAL null where the retired
      // getter spelled "".
      const Value st = parseOrNull(ttp_gp_state_json(g), "gp state");
      Value got = Value::Obj();
      got.set("raceIndex", at(st, "raceIndex"));
      got.set("raceCount", at(st, "raceCount"));
      got.set("currentTrackId", at(st, "currentTrack"));
      got.set("nextTrackId", at(st, "nextTrack"));
      got.set("finished", at(st, "finished"));
      got.set("endless", at(st, "endless"));
      got.set("tracks", at(at(st, "cup"), "tracks"));
      got.set("standings", at(st, "standings"));

      const Diff d = diff_val(*digest, got, "digest");
      if (d.differ) {
        bad++;
        if (failures < 25) {
          fail(name + " step " + std::to_string(step) + " (" + op + ") at " + d.path +
               ": recorded " + d.expected + ", actual " + d.actual);
        }
        break;
      }
      step++;
    }
    ttp_gp_dispose(g);
  }
  check(bad == 0, "cup-series corpus through the ABI (" + std::to_string(bad) + " scripts diverged)");
  std::printf("  cup series through the ABI: %d scripts\n", scripts);
  return bad == 0;
}

// ---------------------------------------------------------------------------
// Part 3: the boundary + mutation exports.
// ---------------------------------------------------------------------------
void boundaryExports() {
  // The codec tolerance and the retry budget are manifest numbers now; the
  // C++ owners must BE those numbers (the getSteerExpo pattern).
  check(ttp::schematic::EPS == ttp::protocol::SCHEMATIC_EPS,
        "schematic.h EPS == the manifest's SCHEMATIC_EPS");
  check(ttp_framing_max_reconnect_attempts() == 5,
        "the retry budget the JS transports default to");

  // ---- error paths first: they must not need a valid handle.
  check(ttp_session_begin("no-such-track", 1u, 3, nullptr) == 0,
        "ttp_session_begin on an unknown trackId returns 0");
  check(ttp_has_car(0, "\"nobody\"") == 0, "ttp_has_car on handle 0 returns 0");
  check(ttp_car_finished(0, "\"nobody\"") == -1, "ttp_car_finished on handle 0 returns -1");
  check(std::strcmp(ttp_car_ids_json(0), "[]") == 0, "ttp_car_ids_json on handle 0 returns []");
  check(ttp_force_remove_car(0, "0") == 0, "ttp_force_remove_car on handle 0 returns 0");
  check(ttp_rekey_car(0, "0", "1") == 0, "ttp_rekey_car on handle 0 returns 0");
  double junk[3] = {-1, -1, -1};
  check(ttp_car_world_pos(0, "0", junk) == 0, "ttp_car_world_pos on handle 0 returns 0");
  check(junk[0] == -1 && junk[1] == -1 && junk[2] == -1,
        "a failed ttp_car_world_pos leaves out3 untouched");
  check(ttp_track_point(0, 0, 0, nullptr) == 0, "ttp_track_point with a null out3 returns 0");

  // ---- the version blob the adapter sanity-checks against.
  {
    Value v;
    std::string err;
    check(read_line(ttp_version(), v, &err), "ttp_version is valid JSON");
    check(v.has("contractVersion"), "ttp_version carries contractVersion");
    const Value* m = v.find("mathlib");
    check(m && !m->str.empty(), "ttp_version carries a non-empty mathlib stamp");
  }

  // ---- planBlob: where a cached blob lives, and which stop living.
  //
  // The whole point of the decision function is that three shells do NOT each
  // answer this, so the answers are stated here rather than left to whichever
  // shell was written first. The invalidation clause is the one that matters: a
  // bad eviction wastes disk, a bad generation rule serves a stale blob forever.
  //
  // Tested through the C++ directly. There was a `ttp_blob_plan_json` crossing
  // for a while, exported and JNI-bridged, and nothing but this block ever
  // called it: the display's own walk composes planBlob WITH what the engine is
  // already holding, and no shell has any business planning a blob on its own.
  {
    const auto plan = [](const char* gen, const std::string& key,
                         const std::vector<ttp::rt::BlobEntry>& entries = {}) {
      ttp::rt::BlobRequest in;
      in.generation = gen;
      in.key = key;
      in.entries = entries;
      return ttp::rt::planBlob(in);
    };
    const auto sorted = [](std::vector<std::string> v) {
      std::sort(v.begin(), v.end());
      return v;
    };

    // A name is a pure function of generation + key, and carries both.
    const std::string n1 = plan("g1", "cove|beach|0").name;
    check(!n1.empty(), "a plan names the blob");
    check(n1.rfind("g1__", 0) == 0, "the generation leads the name");
    check(plan("g1", "cove|beach|0").name == n1, "the same request names the same blob");

    // A NEW BINARY CANNOT NAME THE OLD ONE'S FILE. This is the invalidation:
    // not a check that rejects a stale blob, but a name that cannot reach it.
    check(plan("g2", "cove|beach|0").name != n1,
          "a different generation names a different blob");

    // ...and the old generation's files come back to be deleted, even though
    // the store is nowhere near its cap.
    check(plan("g2", "cove|beach|0", { { "g1__old-aaaaaaaa.blob", 1 } }).drop
                  == std::vector<std::string>{ "g1__old-aaaaaaaa.blob" },
          "another generation's blob is dropped whatever the cap says");

    // Two keys that SANITISE alike are still two blobs: the hash is over the
    // raw key, so a collision cannot serve one track's shadows for another.
    check(plan("g", "a|b").name != plan("g", "a/b").name,
          "keys that sanitise alike still name different blobs");

    // Under the cap nothing is dropped; over it, the oldest-used go, and the
    // blob this plan is about is never one of them.
    {
      // The entry list has to contain the plan's OWN name for the exemption to
      // mean anything, so it is asked for rather than spelled: a hand-written
      // name would differ in its hash and quietly test nothing.
      const std::string mine = plan("g", "k0").name;
      // Ours is the OLDEST, and every other entry is newer. Without the
      // exemption it would be first out — a cache deleting exactly what was
      // asked for, every time the store is full.
      std::vector<ttp::rt::BlobEntry> entries{ { mine, 1 } };
      std::vector<std::string> others;
      for (uint32_t i = 1; i <= ttp::rt::kBlobKeep + 1; i++) {
        const std::string n = plan("g", "x" + std::to_string(i)).name;
        others.push_back(n);
        entries.push_back({ n, (double) (i + 1) });
      }
      const ttp::rt::BlobPlan f = plan("g", "k0", entries);
      check(f.name == mine, "the plan still names the blob asked for");
      // keep+2 entries, so two go.
      const std::vector<std::string> dropped = sorted(f.drop);
      check(dropped == sorted({ others[0], others[1] }),
            "eviction takes the oldest-USED first, skipping the one asked for");
    }
  }

  // ---- ttp_track_json: the Node scripts' only way to read a built track.
  //
  // The check re-spells the JSON it returns in the frozen corpus's own hexJSON
  // and demands byte identity with the hex writer's output for the same track.
  // That chains three things together: the returned text really is parseable
  // JSON, its tree and key order are the contract's, and every double survived
  // the decimal round-trip to the bit. Since kHex.object() is what
  // trackbuilder_check diffs against the JS-recorded corpus, a green run here
  // means the bytes handed to a Node script equal what the retired JS builder
  // produced — the scripts inherit the port's conformance evidence instead of
  // trusting a second implementation.
  {
    check(ttp_track_json("no-such-track", 3, 1u) == nullptr,
          "ttp_track_json on an unknown trackId returns NULL");
    check(ttp_track_json(nullptr, 3, 1u) == nullptr,
          "ttp_track_json with a null trackId returns NULL");
    check(ttp_track_json("gym", 3, 1u) != nullptr,
          "ttp_track_json resolves a DEV-only range (?solo&track=gym)");

    const ttp::rtjson::Writer hex(ttp::rtjson::hex_number);
    long bad = 0;
    for (int i = 0; i < ttp::TTP_TRACK_COUNT; i++) {
      const char* id = ttp::TTP_TRACKS[i].id;
      const char* jsonText = ttp_track_json(id, 3, 1u);
      // The ORDINARY parser, not corpus::read_line: that one additionally demands
      // every token already be in JSON.stringify's canonical form, which "-0" is
      // deliberately not (see rtjson::decimal_number). This is the parser a caller
      // actually reads the ABI's output with.
      bool parsed = false;
      const Value v = jsonText ? ttp::json::parse(jsonText, &parsed) : Value();
      if (!parsed) {
        std::fprintf(stderr, "ttp_track_json(%s): did not parse\n", id);
        bad++;
        continue;
      }
      const std::string want = hex.object(ttp::build_race_track(ttp::TTP_TRACKS[i], 3, 1u));
      const std::string got = rehex(v);
      if (want != got) {
        std::fprintf(stderr, "ttp_track_json(%s) diverges from the hex writer\n", id);
        bad++;
      }
    }
    check(bad == 0, "ttp_track_json is bit-identical to the corpus-gated writer on every"
                    " catalogue track (" + std::to_string(bad) + " diverged)");
  }

  // ---- ttp_track_build_json: the same builder, driven by a descriptor.
  //
  // That the descriptor parser AGREES with the compile-time codegen is checked in
  // Node (tests/native-track.test.js), where the authored descriptors actually
  // live — every catalogue track built both ways, demanding identical bytes.
  // What is checked here is that a malformed descriptor is refused rather than
  // half-read into a track that looks plausible and is wrong.
  {
    check(ttp_track_build_json(nullptr, 3, 1u) == nullptr, "a null descriptor returns NULL");
    check(ttp_track_build_json("not json", 3, 1u) == nullptr, "a non-JSON descriptor returns NULL");
    check(ttp_track_build_json("[]", 3, 1u) == nullptr, "a non-object descriptor returns NULL");
    check(ttp_track_build_json("{}", 3, 1u) == nullptr,
          "a descriptor with neither segments nor waypoints returns NULL");
    check(ttp_track_build_json("{\"segments\":[{\"kind\":\"straight\",\"length\":10}],"
                               "\"waypoints\":[{\"x\":0,\"z\":0}]}", 3, 1u) == nullptr,
          "a descriptor with BOTH segments and waypoints returns NULL");
    check(ttp_track_build_json("{\"segments\":[{\"kind\":\"spiral\",\"length\":10}]}", 3, 1u) == nullptr,
          "an unknown segment kind returns NULL (a typo is not a track)");
    check(ttp_track_build_json("{\"waypoints\":[{\"x\":0}]}", 3, 1u) == nullptr,
          "a waypoint missing z returns NULL");
    check(ttp_track_build_json("{\"segments\":[{\"kind\":\"straight\",\"length\":10}],"
                               "\"boxes\":[{\"lat\":0}]}", 3, 1u) == nullptr,
          "a furniture entry missing u returns NULL");
    check(ttp_track_build_json("{\"segments\":[]}", 3, 1u) == nullptr,
          "an empty segment list returns NULL");

    // A real (if tiny) closed oval, to prove the happy path reaches the builder.
    const char* oval = "{\"id\":\"abi-oval\",\"segments\":["
        "{\"kind\":\"straight\",\"length\":20},{\"kind\":\"arc\",\"radius\":5,\"angle\":180},"
        "{\"kind\":\"straight\",\"length\":20},{\"kind\":\"arc\",\"radius\":5,\"angle\":180}],"
        "\"boxes\":[{\"u\":0.5,\"lat\":0}]}";
    const char* built = ttp_track_build_json(oval, 3, 7u);
    check(built != nullptr, "a well-formed descriptor builds");
    if (built) {
      bool parsedOk = false;
      const Value v = ttp::json::parse(built, &parsedOk);
      check(parsedOk, "ttp_track_build_json returns valid JSON");
      const Value* id = v.find("trackId");
      check(id && id->str == "abi-oval", "the descriptor's own id rides through");
      const Value* len = v.find("length");
      check(len && len->num > 0, "the built track has a positive length");
      const Value* cl = v.find("centerline");
      const Value* samples = cl ? cl->find("samples") : nullptr;
      check(samples && samples->arr.size() > 2, "the built track has a sampled centerline");
      const Value* boxes = v.find("boxes");
      check(boxes && boxes->arr.size() == 1, "the authored box survived furniture resolution");
      const Value* seed = v.find("seed");
      check(seed && seed->num == 7, "the requested seed is stamped on the built track");
    }
  }

  // ---- a REAL RaceSession (countdown >= 0), which is the only path that reaches
  // RaceSession::pause/resume/rekeyCar/forceRemoveCar/fastForward. The bare
  // no-countdown path used by the trace replay bypasses all of them.
  const int h = ttp_session_begin("tidepool", 42u, 3, nullptr);
  check(h > 0, "ttp_session_begin('tidepool') returns a handle");
  ttp_add_human(h, "0", nullptr);
  ttp_add_human(h, "\"phone-2\"", nullptr);
  ttp_add_bot(h, "\"ai-0\"", 1.0, -0.6, 218u, nullptr);
  ttp_add_bot(h, "\"ai-1\"", 0.97, 0.6, 219u, nullptr);
  ttp_session_start(h, 3);

  check(ttp_racing(h) == 0, "not racing during the countdown");
  check(ttp_paused(h) == 0, "not paused at the start");

  // Numeric and string ids must stay distinct through the JSON-scalar contract:
  // `0` is a car, `"0"` is not.
  check(ttp_has_car(h, "0") == 1, "ttp_has_car finds the numeric id 0");
  check(ttp_has_car(h, "\"0\"") == 0, "the string \"0\" is NOT the numeric id 0");
  check(ttp_has_car(h, "\"ai-0\"") == 1, "ttp_has_car finds a string id");
  check(ttp_has_car(h, "\"nobody\"") == 0, "ttp_has_car misses an unknown id");
  check(ttp_car_finished(h, "\"nobody\"") == -1, "ttp_car_finished is -1 for an unknown id");
  check(ttp_car_finished(h, "0") == 0, "ttp_car_finished is 0 for a racing car");

  // A malformed id must be ABSENT, not silently car 0. Both ABIs parse the id
  // text with the same JSON scalar parser (ttp/scalar_id.h); the sim side used
  // to run its own strtod-based scanner, which read "" and "oops" as the number
  // 0 and so aimed every such call at whichever car holds id 0.
  check(ttp_has_car(h, "") == 0, "an empty id is not car 0");
  check(ttp_has_car(h, "oops") == 0, "a non-JSON id is not car 0");
  check(ttp_has_car(h, "null") == 0, "a null id is not car 0");
  check(ttp_car_finished(h, "") == -1, "an empty id reads as an unknown car");

  {
    Value ids;
    std::string err;
    check(read_line(ttp_car_ids_json(h), ids, &err), "ttp_car_ids_json is valid JSON");
    check(ids.arr.size() == 4, "ttp_car_ids_json lists all four cars");
  }

  // ---- the two out3 writers, cross-checked against the snapshot rather than
  // merely asserted finite: the snapshot carries each car's pose.pos and its
  // (totalS, lat), so both writers have an independent second opinion inside the
  // same ABI. A swapped or zeroed component fails here.
  {
    Value snap;
    std::string err;
    check(read_line(ttp_snapshot_json(h), snap, &err), "ttp_snapshot_json is valid JSON");
    const Value* cars = snap.find("cars");
    const Value* car0 = nullptr;
    if (cars) {
      for (const Value& c : cars->arr) {
        const Value* id = c.find("id");
        if (id && id->type == Value::NUM && id->num == 0) { car0 = &c; break; }
      }
    }
    check(car0 != nullptr, "the snapshot carries the numeric-id car");
    if (car0) {
      const Value* p = car0->find("pose")->find("pos");
      double pos[3] = {0, 0, 0};
      check(ttp_car_world_pos(h, "0", pos) == 1, "ttp_car_world_pos succeeds for a live car");
      char seen[256];
      std::snprintf(seen, sizeof seen, " (abi %.17g,%.17g,%.17g vs snapshot %.17g,%.17g,%.17g)",
                    pos[0], pos[1], pos[2],
                    p->find("x")->num, p->find("y")->num, p->find("z")->num);
      check(pos[0] == p->find("x")->num && pos[1] == p->find("y")->num &&
            pos[2] == p->find("z")->num,
            std::string("ttp_car_world_pos agrees with the snapshot's pose.pos, "
                        "component for component") + seen);

      // ttp_track_point walks the centerline the car is driving, so the point at
      // the car's own (s, lat) sits essentially under the car. Distance, not
      // equality: the car's pose carries ride height and body attitude too.
      const double s = car0->find("totalS")->num;
      const double lat = car0->find("lat")->num;
      double tp[3] = {0, 0, 0};
      check(ttp_track_point(h, s, lat, tp) == 1, "ttp_track_point succeeds");
      const double dx = tp[0] - pos[0], dz = tp[2] - pos[2];
      check(std::sqrt(dx * dx + dz * dz) < 0.5,
            "ttp_track_point at the car's own (s,lat) lands under the car");
    }
  }

  // ---- pause DURING the countdown replays the held beat, and the GO! banner is
  // cleared by the resume that follows it. This is the whole reason the session
  // remembers the countdown as state rather than a running total, and nothing
  // else in the suite drives it.
  {
    auto beats = [&]() {                     // the _countdown n's drained this call
      Value evs; std::string err;
      std::vector<double> out;
      if (!read_line(ttp_events_json(h), evs, &err)) return out;
      for (const Value& e : evs.arr) {
        const Value* t = e.find("type");
        const Value* n = e.find("n");
        if (t && t->type == Value::STR && t->str == "_countdown" && n) out.push_back(n->num);
      }
      return out;
    };
    beats();                                  // discard whatever is queued

    ttp_pause(h);
    ttp_update(h, 5000.0);                    // a paused session must not tick the count
    check(beats().empty(), "a paused countdown emits no beats");
    ttp_resume(h);
    const std::vector<double> replay = beats();
    check(replay.size() == 1 && replay[0] == 3.0,
          "resume during the countdown re-shows the held beat");

    for (int i = 0; i < 300; i++) ttp_update(h, 1000.0 / 60.0);  // 5 s: past the clear
    const std::vector<double> ran = beats();
    std::string got;
    for (double n : ran) got += (got.empty() ? "" : ",") + js_number_to_string(n);
    check(got == "2,1,0,-1", "the countdown runs 2,1,0(GO),-1(clear) — got " + got);
  }
  check(ttp_racing(h) == 1, "racing after the countdown elapses");

  // ---- pause freezes the sim: the snapshot must not move across an update.
  ttp_pause(h);
  check(ttp_paused(h) == 1, "ttp_paused reports the pause");
  const std::string frozen = ttp_snapshot_json(h);
  ttp_update(h, 1000.0 / 60.0);
  check(ttp_snapshot_json(h) == frozen, "ttp_update is a no-op while paused");
  ttp_resume(h);
  check(ttp_paused(h) == 0, "ttp_paused clears on resume");
  ttp_update(h, 1000.0 / 60.0);
  check(ttp_snapshot_json(h) != frozen, "the sim moves again after resume");

  // ---- rekey moves a car to a new id, keeping the field size.
  check(ttp_rekey_car(h, "0", "9") == 1, "ttp_rekey_car succeeds for a live car");
  check(ttp_has_car(h, "9") == 1, "the car answers to its new id");
  check(ttp_has_car(h, "0") == 0, "the car no longer answers to the old id");
  check(ttp_rekey_car(h, "0", "9") == 0, "rekeying a vanished id fails");

  // ---- force-finish puts a car on the results board with the synthetic time.
  ttp_force_finish(h, "9", 12.5);
  check(ttp_car_finished(h, "9") == 1, "ttp_car_finished reports a force-finished car");
  {
    Value results;
    std::string err;
    check(read_line(ttp_results_json(h), results, &err), "ttp_results_json is valid JSON");
    bool found = false;
    const Value* rows = results.find("results");
    if (rows) {
      for (const Value& r : rows->arr) {
        const Value* pid = r.find("playerId");
        if (pid && pid->type == Value::NUM && pid->num == 9) {
          found = true;
          const Value* t = r.find("time");
          check(t && t->num == 12.5, "the force-finished time is on the board");
        }
      }
    }
    check(found, "the force-finished car appears in ttp_results_json");
  }

  // ---- force-remove takes a car off the field.
  check(ttp_force_remove_car(h, "\"ai-1\"") == 1, "ttp_force_remove_car succeeds");
  check(ttp_has_car(h, "\"ai-1\"") == 0, "the removed car is gone");
  check(ttp_force_remove_car(h, "\"ai-1\"") == 0, "removing it twice fails");

  // ---- removing a car takes it OFF the finished board too.
  //
  // raceOver() is `finishedOrder_.size() >= cars_.size()`, so a finished car
  // that leaves must come off BOTH sides or the count is one too high forever
  // after and the race ends a car early. Nothing gated that: deleting the erase
  // in Game::removeCar left all 48 tests green.
  //
  // It is not a corner case. The live route is a mid-race disconnect —
  // display/Net.js holds the seat, the grace window elapses, `playerleave` ->
  // main.js forfeitCar -> forceRemoveCar — and forceRemoveCar has no "only if
  // unfinished" filter, so a player who crossed the line and then closed their
  // phone is exactly this. The remaining racers would be shown the results
  // board mid-lap.
  //
  // The sequence below is the discriminating one: removing the finished car is
  // NOT enough to tell the two versions apart (2 >= 3 is false either way).
  // Finishing the NEXT car is — with the erase [2,3] is 2 of 3 and the race runs
  // on; without it [1,2,3] is 3 of 3 and the flag drops.
  // raceOver() is only CONSULTED by RaceSession::update, so each step below is
  // followed by a tick — that tick is the moment the flag would drop early.
  {
    const int r = ttp_session_begin("tidepool", 7, 3, nullptr);
    check(r != 0, "a session for the finished-board removal case");
    for (const char* id : { "1", "2", "3", "4" }) ttp_add_human(r, id, nullptr);
    ttp_session_start(r, 3);
    const auto tick = [&]() { ttp_update(r, 1000.0 / 60.0); };
    for (int i = 0; i < 4 * 60; i++) tick();   // walk the 3 s countdown out
    check(ttp_racing(r) == 1, "premise: four cars, none finished, still racing");

    ttp_force_finish(r, "1", 10.0);
    ttp_force_finish(r, "2", 11.0);
    tick();
    check(ttp_racing(r) == 1, "two of four home is not a finished race");

    check(ttp_force_remove_car(r, "1") == 1, "the FINISHED car leaves the field");
    tick();
    check(ttp_racing(r) == 1, "…three cars, one home: still racing");

    ttp_force_finish(r, "3", 12.0);
    tick();
    check(ttp_racing(r) == 1,
          "two of the three REMAINING cars are home — the departed car's finish "
          "left with it, so the race runs on");

    ttp_force_finish(r, "4", 13.0);
    tick();
    check(ttp_racing(r) == 0, "…and ends when the last of them is actually home");
    ttp_dispose(r);
  }


  // A batched finish, interrupted by a pause, must land on the same tick
  // and produce the same event stream as the synchronous finish.
  for (int laps : {1, 3}) {
    const auto start = [laps]() {
      const int r = ttp_session_begin("tidepool", 42, laps, nullptr);
      ttp_add_human(r, "0", nullptr);
      ttp_add_bot(r, "1", 1, -0.6, 12, nullptr);
      ttp_add_bot(r, "2", 1, 0.6, 13, nullptr);
      ttp_session_start(r, 0);
      for (int i = 0; i < 600; i++) ttp_update(r, 1000.0 / 30.0);
      ttp_force_finish(r, "0", 20);
      ttp_events_json(r);
      return r;
    };
    const int whole = start(), split = start(), live = start();
    ttp_hold_end(live, 1);
    check(ttp_session_picture(split) == ttp_session_engine(split), "one field before scoring");
    const auto frame = [&]() {
      constexpr double dt = 1000.0 / 60;
      ttp_coast(split, dt);
      ttp_update(live, dt);
      const auto* picture = ttp_session_picture(split);
      const auto* reference = ttp_session_engine(live);
      check(picture->elapsed() == reference->elapsed(), "finish picture stays on frame time");
      double marker[3];
      const auto& pos = reference->cars().front()->pose.pos;
      check(ttp_car_world_pos(split, "0", marker) && marker[0] == pos.x &&
            marker[1] == pos.y && marker[2] == pos.z, "web map follows the visible finisher");
      for (size_t i = 0; i < reference->cars().size(); i++) {
        const auto& a = *picture->cars()[i];
        const auto& b = *reference->cars()[i];
        check(a.pose.pos.distanceTo(b.pose.pos) == 0 && a.v == b.v,
              "both finishers and bots follow the uninterrupted race");
      }
    };
    ttp_fast_forward(whole);
    check(ttp_session_picture(whole) == ttp_session_engine(whole), "a synchronous skip needs no second field");
    check(ttp_fast_forward_batch(split) == 1 && ttp_racing(split), "first batch yields");
    frame();
    check(ttp_session_picture(split) != ttp_session_engine(split), "scoring runs ahead off screen");
    ttp_pause(split);
    const std::string held = ttp_snapshot_json(split);
    const double heldTime = ttp_session_picture(split)->elapsed();
    ttp_coast(split, 50);
    check(ttp_session_picture(split)->elapsed() == heldTime, "pause holds the picture too");
    ttp_fast_forward(split);
    check(held == ttp_snapshot_json(split), "synchronous finish returns immediately while paused");
    check(ttp_fast_forward_batch(split) == 1 && held == ttp_snapshot_json(split), "paused batch waits");
    ttp_resume(split);
    int batches = 1;
    while (batches < 100 && ttp_fast_forward_batch(split)) { frame(); batches++; }
    frame();  // the board opens on this frame
    for (int i = 0; i < 30; i++) frame();  // through the fade
    check(!ttp_racing(split) && batches < 100, "batched finish terminates");
    check(ttp_fast_forward_batch(split) == 0, "ended session stays ended");
    check(std::string(ttp_events_json(whole)) == ttp_events_json(split), "identical finish events");
    check(std::string(ttp_results_json(whole)) == ttp_results_json(split), "identical results");
    check(std::string(ttp_snapshot_json(whole)) == ttp_snapshot_json(split), "identical final poses");
    ttp_dispose(whole);
    ttp_dispose(live);
    ttp_dispose(split);
    check(!ttp_session_picture(split), "disposing a session releases its finish picture");
    check(ttp_fast_forward_batch(split) == 0, "disposed session cancels the batch");
  }

  // The display resolves cars by peer ID, even while the two clocks differ.
  // A phone can reclaim a seat or leave during a batch or the board's fade.
  {
    const int room = ttp_room_create("{}");
    const int race = ttp_session_begin("tidepool", 42, 1, nullptr);
    ttp_add_human(race, "1", nullptr);
    ttp_add_human(race, "2", nullptr);
    ttp_add_bot(race, "7", 1, 0, 12, nullptr);
    ttp_session_start(race, 0);
    ttp_force_finish(race, "1", 10);
    ttp_force_finish(race, "2", 11);
    check(ttp_fast_forward_batch(race) == 1, "reclaim: a CPU is still racing");
    const auto* picture = ttp_session_picture(race);
    check(picture != ttp_session_engine(race), "reclaim: a separate finish picture");
    ttp_race_rekey_live_json(race, room, "2", "3");
    ttp_race_forfeit_live_json(race, "1");
    ttp_coast(race, 16);
    check(picture->hasCar(Id::Num(3)) && !picture->hasCar(Id::Num(2)),
          "the camera follows a reclaimed car between batches");
    check(!picture->hasCar(Id::Num(1)), "the forfeited car leaves the picture between batches");
    ttp_fast_forward(race);
    check(!ttp_racing(race), "reclaim: the board is up");
    ttp_race_rekey_live_json(race, room, "3", "4");
    ttp_coast(race, 16);
    check(picture->hasCar(Id::Num(4)) && !picture->hasCar(Id::Num(3)),
          "the camera follows a reclaimed car during the fade");
    ttp_race_forfeit_live_json(race, "4");
    check(picture->carCount() == 1 && picture->hasCar(Id::Num(7)),
          "a forfeit during the fade leaves only the CPU on screen");
    ttp_dispose(race);
    ttp_room_dispose(room);
  }

  // When the last human was also the last car, the first batch is empty.
  // The frame that raises the board must still move the victory lap.
  {
    const int solo = ttp_session_begin("tidepool", 42, 1, nullptr);
    ttp_add_human(solo, "0", nullptr);
    ttp_session_start(solo, 0);
    ttp_force_finish(solo, "0", 10);
    check(!ttp_fast_forward_batch(solo), "everyone home: no remaining batches");
    const auto* picture = ttp_session_picture(solo);
    check(picture == ttp_session_engine(solo), "everyone home: only one field");
    const double before = picture->elapsed();
    ttp_coast(solo, 20);
    check(picture->elapsed() > before, "the first results frame advances the field");
    ttp_dispose(solo);
  }

  // ---- fast-forward drives the remaining bots to the flag and ends the race.
  ttp_fast_forward(h);
  check(ttp_racing(h) == 0, "the race is over after ttp_fast_forward");
  {
    Value results;
    std::string err;
    check(read_line(ttp_results_json(h), results, &err), "results parse after fast-forward");
    const Value* rows = results.find("results");
    check(rows && !rows->arr.empty(), "fast-forward produced a finishing board");
  }

  // ---- dispose invalidates the handle (and disposing twice is safe).
  ttp_dispose(h);
  check(ttp_has_car(h, "9") == 0, "a disposed handle has no cars");
  check(ttp_car_finished(h, "9") == -1, "a disposed handle answers -1");
  ttp_dispose(h);
}

// ---------------------------------------------------------------------------
// Part 4: the PARTY ABI (ttp_party.h) — the room machine's remaining SHELL
// SURFACE, the relay framing and the fastlane netcode, as C entry points.
//
// The room surface used to be 30-odd exports and this section replayed
// roomflow-corpus through all of them. It is eleven now: create/dispose, one
// mutator pair (add_player / set_field), transition_to, the three describe
// reads (state / list / host), the event drain and the two provider setters.
// Everything the corpus drove — remove, rekey, presence, the liveness
// predicates, the active order — is reached by the choreography walks in C++,
// so there is no ABI path left to replay it down.
//
// The corpus did not lose a reader: partytest/roomflow_check.cc replays it
// against RoomFlow itself on every leg, which is where the RULES always were.
// What only the boundary can say is what this section says instead — that the
// eleven survivors MARSHAL correctly. Hand-authored, so it is regression
// evidence, never parity evidence.
// ---------------------------------------------------------------------------
void roomShellSurface() {
  {
    Value v = parseOrNull(ttp_party_version(), "ttp_party_version");
    const Value* layer = v.find("layer");
    check(layer && layer->str == "party", "ttp_party_version reports the party layer");
    check(v.has("contractVersion"), "ttp_party_version carries contractVersion");
  }

  // The shared manifest across the boundary. partytest/protocol_check.cc already
  // holds ttp::protocol::manifest() to the JS-recorded corpus, so all this must
  // add is that the EXPORT hands over that same object unaltered — which is the
  // whole claim a shell reading it at boot depends on. Byte comparison, not a
  // field walk: the export's job is to be the manifest, not a projection of it.
  check(ttp_protocol_manifest_json() == canonical_stringify(protocol::manifest()),
        "ttp_protocol_manifest_json is ttp::protocol::manifest() verbatim");

  // ---- error paths first: a room read must answer without a handle.
  // "" — the same spelling the internal seam has always used, so both paths
  // read identically (the old literal "null" forced a carve-out here).
  check(std::strcmp(ttp_room_state(0), "") == 0,
        "ttp_room_state on handle 0 spells the absent phase as \"\"");
  check(std::strcmp(ttp_room_list_json(0), "[]") == 0, "ttp_room_list_json on handle 0 is []");
  check(std::strcmp(ttp_room_host_json(0), "null") == 0, "ttp_room_host_json on handle 0 is null");
  check(std::strcmp(ttp_room_events_json(0), "[]") == 0, "ttp_room_events_json on handle 0 is []");
  check(std::strcmp(ttp_room_add_player(0, "1", "{}"), "null") == 0,
        "ttp_room_add_player on handle 0 is null");
  check(ttp_room_set_field(0, "1", "ready", "true") == 0, "ttp_room_set_field on handle 0 fails");
  check(ttp_room_transition_to(0, "lobby") == 0, "ttp_room_transition_to on handle 0 fails");

  // ---- create parses its config, and the parse is OBSERVABLE through the
  // master provider: with one configured the room's host is whatever the
  // provider says, so a config the parser dropped shows up as an elected host.
  {
    const int h = ttp_room_create("{\"master\":2}");
    if (h <= 0) { fail("room surface: ttp_room_create returned no handle"); return; }
    ttp_room_add_player(h, "1", "{\"name\":\"Ada\"}");
    ttp_room_add_player(h, "2", "{\"name\":\"Bo\"}");
    check(std::strcmp(ttp_room_host_json(h), "2") == 0,
          "a configured master provider is the effective host, so `master` parsed");
    ttp_room_set_master(h, "null");
    check(std::strcmp(ttp_room_host_json(h), "1") == 0,
          "…and clearing it falls back to the elected host");
    ttp_room_dispose(h);
  }
  {
    // Junk config is the DEFAULTS, not a refusal: create has no failure return.
    for (const char* cfg : {(const char*)nullptr, "", "null", "not json", "[]", "{}"}) {
      const int h = ttp_room_create(cfg);
      check(h > 0, std::string("ttp_room_create tolerates ") + (cfg ? cfg : "<null>"));
      if (h > 0) {
        check(std::strcmp(ttp_room_state(h), "lobby") == 0, "…and opens in the lobby");
        ttp_room_dispose(h);
      }
    }
  }

  const int h = ttp_room_create("{\"liveness\":{\"graceMs\":1500}}");
  if (h <= 0) { fail("room surface: ttp_room_create returned no handle"); return; }

  // ---- add_player's answer: the three KIT-OWNED keys plus the caller's fields,
  // and nothing invented. peerIndex keeps its JSON type.
  {
    Value rec = parseOrNull(
        ttp_room_add_player(h, "1", "{\"name\":\"Ada\",\"colorIndex\":0,\"carIndex\":null}"),
        "add_player");
    check(rec.type == Value::OBJ, "add_player answers the player record");
    check(canonical_stringify(at(rec, "peerIndex")) == "1",
          "the record carries the peer index as the scalar it was given");
    check(rec.has("joinedAt") && rec.find("joinedAt")->type == Value::NUM,
          "…the kit's joinedAt");
    check(json::truthy(rec.find("connected")), "…the kit's connected, true on arrival");
    check(canonical_stringify(at(rec, "name")) == "\"Ada\"", "…and the caller's own fields");
    check(rec.find("carIndex") && rec.find("carIndex")->type == Value::NUL,
          "an explicit null field survives as null rather than being dropped");

    // A STRING id is a different peer from the number, all the way through.
    Value s = parseOrNull(ttp_room_add_player(h, "\"1\"", "{\"name\":\"Bo\"}"), "add_player str");
    check(canonical_stringify(at(s, "peerIndex")) == "\"1\"",
          "the string \"1\" seats a peer distinct from the number 1");
    Value roster = parseOrNull(ttp_room_list_json(h), "list_json");
    check(roster.arr.size() == 2, "…and both sit on the roster");

    // A re-add of a live seat is the kit's same-device reconnect: no duplicate.
    ttp_room_add_player(h, "1", "{\"name\":\"Ada II\"}");
    check(parseOrNull(ttp_room_list_json(h), "list_json").arr.size() == 2,
          "re-adding a seated peer does not seat them twice");
    ttp_room_events_json(h);
  }

  // ---- set_field writes an opaque game field and REFUSES the kit's own keys.
  {
    check(ttp_room_set_field(h, "1", "ready", "true") == 1, "set_field writes a game field");
    Value roster = parseOrNull(ttp_room_list_json(h), "list_json");
    check(json::truthy(roster.arr[0].find("ready")), "…and the roster shows it");
    for (const char* kitKey : {"peerIndex", "joinedAt", "connected"}) {
      check(ttp_room_set_field(h, "1", kitKey, "99") == 0,
            std::string("set_field refuses the kit-owned key ") + kitKey);
    }
    roster = parseOrNull(ttp_room_list_json(h), "list_json");
    check(canonical_stringify(at(roster.arr[0], "peerIndex")) == "1",
          "…and the refused write left the record alone");
    check(ttp_room_set_field(h, "404", "ready", "true") == 0, "set_field misses an unseated peer");
    check(ttp_room_set_field(h, "1", "ready", "not json") == 0,
          "a value that is not JSON is refused rather than stored as text");
    check(ttp_room_set_field(h, "1", nullptr, "true") == 0, "a null key is refused");
    // Emits nothing, exactly like the JS record assignment it replaces.
    check(std::strcmp(ttp_room_events_json(h), "[]") == 0, "set_field emits no event");
  }

  // ---- transition_to accepts the four phases and refuses anything else.
  {
    for (const char* to : {"countdown", "playing", "results", "lobby"}) {
      check(ttp_room_transition_to(h, to) == 1, std::string("transition to ") + to);
      check(std::strcmp(ttp_room_state(h), to) == 0, "…and the state reads back");
    }
    check(ttp_room_transition_to(h, "nowhere") == 0, "an unknown phase is refused");
    check(ttp_room_transition_to(h, "") == 0, "an empty phase is refused");
    check(ttp_room_transition_to(h, "playing") == 0,
          "a legal phase reached ILLEGALLY is refused too (lobby never jumps to playing)");
    check(std::strcmp(ttp_room_state(h), "lobby") == 0, "…and the phase did not move");
    ttp_room_events_json(h);
  }

  // ---- events drain in EMISSION order and empty the queue. Two mutations in
  // one drain is the case that can only fail here: a queue that answered per
  // call, or in reverse, would still pass a one-event test.
  {
    ttp_room_add_player(h, "3", "{\"name\":\"Cy\"}");
    ttp_room_transition_to(h, "countdown");
    Value evs = parseOrNull(ttp_room_events_json(h), "events_json");
    std::string types;
    for (const Value& e : evs.arr) types += (types.empty() ? "" : ",") + json::str_field(e, "type");
    check(types == "playerjoin,rosterchange,statechange",
          "the queue drains in emission order — got " + types);
    check(std::strcmp(ttp_room_events_json(h), "[]") == 0, "…and the drain emptied it");

    // The detail rides across whole — the listener reads from/to off it.
    ttp_room_transition_to(h, "playing");
    evs = parseOrNull(ttp_room_events_json(h), "events_json");
    check(evs.arr.size() == 1, "one statechange for one transition");
    if (evs.arr.size() == 1) {
      const Value detail = at(evs.arr[0], "detail");
      check(json::str_field(detail, "from") == "countdown" &&
                json::str_field(detail, "to") == "playing",
            "…carrying the phases it moved between");
    }
  }

  // ---- silence is not an event: however long a seated phone says nothing, the
  // tick drops no one. Presence is the relay's answer, so peer_left is the only
  // thing that can take a seat away, and this is the gate on that rule holding
  // at the ABI.
  {
    const int q = ttp_room_create("{\"liveness\":{\"graceMs\":10}}");
    ttp_net_restore_room(q, "ROOM", "");
    ttp_net_on_protocol_json(q, 0, "created", "{\"room\":\"ROOM\",\"instance\":\"m-1\"}", 0);
    ttp_net_on_protocol_json(q, 0, "peer_joined", "{\"index\":1}", 0);
    ttp_room_transition_to(q, "countdown");
    ttp_room_transition_to(q, "playing");
    ttp_room_events_json(q);
    // Two ticks a hundred seconds apart, with the canary's echo between them so
    // the second one is a live tick and not a skipped one.
    Value quiet = parseOrNull(ttp_net_liveness_json(q, 0, 100000), "liveness quiet");
    ttp_net_on_peer_message_json(q, 0, "0", "{\"type\":\"_heartbeat\"}", 0, 100000);
    Value quiet2 = parseOrNull(ttp_net_liveness_json(q, 0, 200000), "liveness quiet 2");
    bool dropped = false;
    for (const Value* v : {&quiet, &quiet2})
      for (const Value& e : at(*v, "effects").arr)
        dropped = dropped || json::str_field(e, "op") == "show-reconnect";
    check(!dropped, "a silent seat is never dropped: only peer_left takes a seat");
    const Value roster = parseOrNull(ttp_room_list_json(q), "roster");
    check(roster.arr.size() == 1 && json::truthy(roster.arr[0].find("connected")),
          "…and it is still marked connected 200 s later");
    ttp_room_dispose(q);
  }

  ttp_room_dispose(h);
  // A disposed handle is an unknown one again.
  check(std::strcmp(ttp_room_list_json(h), "[]") == 0, "a disposed room has no roster");
  ttp_room_dispose(h);  // twice is safe
  std::printf("  the room ABI's surviving shell surface\n");
}

// ---------------------------------------------------------------------------
// Part 4b: the ABANDONED-RACE policy — hand-authored, because the frozen oracle
// cannot reach it.
//
// graceTick is called 146 times across roomflow-corpus's 36 scripts and returns
// true in NONE of them: the recorded oracle never once let a deadline expire, so
// the arm → fire → disarm path crossed into C++ carrying no cross-implementation
// evidence whatsoever. The display RUNS this policy (the liveness walk polls it
// and answers `race-abandoned`), so it needs a gate. This is C++-AUTHORED, i.e.
// REGRESSION evidence only — it proves the policy still does what it does, never
// that the port was right (tests/fixtures/traces/README.md).
//
// It is driven THROUGH THE WALK that owns each step — the liveness tick for the
// deadline, peer_joined/peer_left for presence, _seen for the lift — because
// none of them has a one-rule export any more. The waiting set is read off the
// machine through ttp_room.h's seam, which is the only reader left.
//
// It also pins the wiring the walks depend on. The active order is "every seat
// holding a car, plus every dropped seat", so the leftover set — what
// lateJoiners answers for — is exactly a CONNECTED seat with no car. A dropped,
// car-less ghost must therefore never appear as a "joining" row.
// ---------------------------------------------------------------------------
// The lobby card is the people in the room choosing. The last controller
// leaving drops it — straight away in the lobby, and on the way back from a
// race whose seats were only reserved. One controller staying keeps it.
void lobbyEmptiesDropThePick() {
  check(ns::lobby_pick_clears(true, true, true) &&
            !ns::lobby_pick_clears(false, true, true) &&
            !ns::lobby_pick_clears(true, false, true) &&
            !ns::lobby_pick_clears(true, true, false),
        "lobby_pick_clears: only an empty lobby that still has a pick");

  const auto opsOf = [](const Value& w) {
    std::string out;
    const Value* eff = w.find("effects");
    if (!eff || eff->type != Value::ARR) return out;
    for (const Value& e : eff->arr) {
      if (!out.empty()) out += ",";
      out += json::str_field(e, "op");
    }
    return out;
  };
  const auto has = [](const std::string& ops, const char* op) {
    return ops.find(op) != std::string::npos;
  };

  const int h = ttp_room_create("{}");
  if (h <= 0) { fail("lobby-empty: ttp_room_create returned no handle"); return; }
  ttp_net_on_protocol_json(h, 0, "created", "{\"room\":\"EMPT\",\"instance\":\"m\"}", 0);
  ttp_room_events_json(h);
  ttp_net_init_pick(h, "tidepool", 1, 7);
  ttp_net_on_protocol_json(h, 0, "peer_joined", "{\"index\":1}", 0);
  ttp_net_on_protocol_json(h, 0, "peer_joined", "{\"index\":2}", 0);
  ttp_room_events_json(h);

  check(ttp_live_lobby_players(h).empty() && ttp_live_roster_players(h, false).size() == 2,
        "lobby: new seats count immediately but the preview waits for their names and cars");
  ttp_net_liveness_json(h, 0, protocol::LIVENESS_PING_INTERVAL_MS);
  check(ttp_live_lobby_players(h).size() == 2,
        "lobby: a seat that never greets still becomes visible");

  const Value one = parseOrNull(
      ttp_net_on_protocol_json(h, 0, "peer_left", "{\"index\":2}", 0), "lobby leave one");
  const std::string oneOps = opsOf(one);
  check(!has(oneOps, "clear-pick"),
        "one controller leaving keeps the pick (" + oneOps + ")");

  const Value last = parseOrNull(
      ttp_net_on_protocol_json(h, 0, "peer_left", "{\"index\":1}", 0), "lobby leave last");
  const std::string lastOps = opsOf(last);
  check(has(lastOps, "clear-pick") && has(lastOps, "render-lobby-pick") &&
            lastOps.find("clear-pick") < lastOps.find("render-lobby-pick"),
        "the last controller leaving drops the card (" + lastOps + ")");
  // The walk sequences; the shell performs the store.
  check(std::string(ttp_net_pick_json(h)).find("\"trackId\":\"tidepool\"") != std::string::npos,
        "the pick is still stored until the shell performs clear-pick");
  ttp_net_clear_pick(h);
  check(std::string(ttp_net_pick_json(h)).find("\"trackId\":null") != std::string::npos,
        "clear-pick leaves no track");

  // Mid-race the seat is reserved, so the roster is not empty and the pick stays.
  ttp_net_init_pick(h, "tidepool", 1, 7);
  ttp_net_on_protocol_json(h, 0, "peer_joined", "{\"index\":1}", 0);
  ttp_room_events_json(h);
  check(ttp_room_transition_to(h, "countdown") == 1 && ttp_room_transition_to(h, "playing") == 1,
        "premise: the room is in a race");
  const Value mid = parseOrNull(
      ttp_net_on_protocol_json(h, 0, "peer_left", "{\"index\":1}", 0), "mid-race leave");
  check(!has(opsOf(mid), "clear-pick"),
        "a disconnect mid-race reserves the seat and keeps the pick");

  // Back in the lobby that reserved seat is freed, and with it the card.
  ttp_room_transition_to(h, "lobby");
  const Value back = parseOrNull(ttp_net_state_change_apply_json(h, "lobby", 0), "back to lobby");
  const std::string backOps = opsOf(back);
  check(has(backOps, "clear-pick") && has(backOps, "render-lobby-pick"),
        "a lobby whose last reserved seat was freed drops the card (" + backOps + ")");

  ttp_room_dispose(h);
  std::printf("  an empty lobby drops its pick\n");
}

void abandonedRacePolicy() {
  // graceMs is the subject; the expiry timeout is pushed far out so this
  // section isolates the ABANDONED-RACE deadline from the per-seat expiry
  // sweep that shares its tick (which has its own case in
  // netWalksMatchMultiCallPath).
  const int h = ttp_room_create("{\"liveness\":{\"graceMs\":1500}}");
  if (h <= 0) { fail("abandoned-race: ttp_room_create returned no handle"); return; }
  RoomFlow* flow = ttp_room_flow(h);
  if (!flow) { fail("abandoned-race: no machine behind the room handle"); return; }
  // The deadline only runs inside a room, because the walk's heartbeat half
  // gates the sweep on being in one.
  ttp_net_on_protocol_json(h, 0, "created", "{\"room\":\"ABCD\",\"instance\":\"m-1\"}", 0);
  ttp_room_events_json(h);
  // A REAL race behind the room. The tick re-syncs the active order off it, so
  // a room with no session would have its participant set wiped on the first
  // tick and could never read "every participant is gone" — the sync is the
  // definition of the set, not a refinement of it.
  const int race = ttp_session_begin("tidepool", 42u, 3, nullptr);
  if (race <= 0) { fail("abandoned-race: ttp_session_begin returned no handle"); return; }
  ttp_add_human(race, "1", nullptr);
  ttp_add_human(race, "2", nullptr);
  ttp_session_start(race, 3);

  // ONE 1 Hz tick, exactly as the display performs it: the walk, then the
  // relay's echo of the canary it just sent — without the echo the next tick
  // would read the socket as dead and skip its sweep, which is the heartbeat's
  // own rule and not this policy's. Answers whether the race was abandoned.
  const auto tick = [&](double nowMs) {
    const Value w = parseOrNull(ttp_net_liveness_json(h, race, nowMs), "liveness");
    bool abandoned = false;
    for (const Value& e : at(w, "effects").arr)
      abandoned = abandoned || json::str_field(e, "op") == "race-abandoned";
    ttp_net_on_peer_message_json(h, 0, "0", "{\"type\":\"_heartbeat\"}", 0, nowMs);
    ttp_room_events_json(h);
    return abandoned;
  };
  const auto join = [&](int id, double nowMs) {
    char msg[48];
    std::snprintf(msg, sizeof msg, "{\"index\":%d}", id);
    ttp_net_on_protocol_json(h, 0, "peer_joined", msg, nowMs);
    ttp_room_events_json(h);
  };
  const auto leave = [&](int id, double nowMs) {
    char msg[48];
    std::snprintf(msg, sizeof msg, "{\"index\":%d}", id);
    ttp_net_on_protocol_json(h, 0, "peer_left", msg, nowMs);
    ttp_room_events_json(h);
  };
  // The waiting set, off the machine. No export answers it: the only ABI
  // reader left is the standings board, which takes it already synced.
  const auto lateIds = [&]() {
    std::string out;
    for (const Value& e : flow->lateJoinersValue().arr)
      out += canonical_stringify(*e.find("peerIndex")) + ";";
    return out;
  };

  join(1, 0);
  join(2, 0);
  // In the LOBBY the order is empty, so everyone is outside it — the corpus
  // records exactly this (a room with no active order has only late joiners).
  check(lateIds() == "1;2;", "lobby: the whole roster sits outside an empty order");

  ttp_room_transition_to(h, "countdown");   // snapshots the order: [1, 2]
  ttp_room_transition_to(h, "playing");
  ttp_room_events_json(h);
  check(lateIds().empty(), "the countdown snapshot leaves no late joiners");
  check(!flow->allParticipantsDisconnected(), "two live racers are not all gone");
  check(!tick(1000), "no grace while the racers are here");

  // Both racers drop. Their seats are held (a car and a reconnect QR each) for
  // the grace, and nobody has to be waiting for the clock to run.
  leave(1, 1000);
  leave(2, 1000);
  check(flow->allParticipantsDisconnected(), "every participant is gone");
  check(!tick(1100), "the first qualifying tick only ARMS");

  // A phone scans in mid-race. It is no racer, so it neither starts the clock
  // nor shortens it.
  join(3, 2000);
  check(lateIds() == "3;", "the mid-race joiner is the only late joiner");
  check(!tick(2599), "…and holds until graceMs has elapsed, late joiner or not");
  check(tick(2600), "fires at exactly nowMs + graceMs");
  check(!tick(2600), "fires exactly ONCE (it re-arms, not re-fires)");
  check(tick(9999), "the re-armed deadline expires in its turn");

  // A racer coming back disarms it: the room is being played again. `_seen` is
  // the single writer that lifts a drop, so the walk that owns it is the way in.
  ttp_net_on_seen_json(h, "1", 10000);
  ttp_room_events_json(h);
  check(!tick(20000), "a reconnected racer disarms the deadline");
  check(!tick(99999), "…and it stays disarmed while they are here");

  // Leaving PLAYING disarms the RACE arm — a results board is not a race that
  // can be abandoned, and seat 3 is still on the couch besides.
  leave(1, 100000);
  check(!tick(100001), "re-arms on the first qualifying tick");
  ttp_room_transition_to(h, "results");
  ttp_room_events_json(h);
  check(!tick(200000), "RESULTS is not a race to abandon");
  ttp_room_transition_to(h, "countdown");
  ttp_room_transition_to(h, "playing");
  ttp_room_events_json(h);
  check(!tick(300000), "the state change dropped the armed deadline");

  // ---- the RESULTS arm: a podium no racer is watching goes back -------------
  // This replaced the 60 s results failsafe the three shells armed off endRace.
  // That timer fired on a CLOCK, so it yanked a party still talking about the
  // race it had just run; this fires on no RACER being connected. Seat 3 stays
  // connected throughout and changes nothing: a late joiner cannot press New
  // game, so counting them once left this board stuck for good.
  ttp_room_transition_to(h, "results");
  ttp_room_events_json(h);
  ttp_net_on_seen_json(h, "1", 400000);       // a racer is back on the couch
  ttp_room_events_json(h);
  check(!tick(400000), "a podium with a racer connected is not abandoned");
  check(!tick(500000), "…and no amount of sitting on it changes that");
  leave(1, 600000);                           // the last racer leaves
  check(!tick(600000), "the first racer-less tick only ARMS");
  check(!tick(601499), "…and holds until graceMs has elapsed");
  check(tick(601500), "a results board with only a late joiner goes back to the lobby");
  check(!tick(601500), "fires exactly ONCE, like the race arm");

  ttp_dispose(race);
  ttp_room_dispose(h);

  // ---- the participant set, computed against a LIVE RACE ---------------------
  // ttp_room_sync_active_order is the whole definition of "who this race is for",
  // taken in C++ rather than in each shell: every seat holding a car, plus every
  // dropped seat. It reads the sim through ttp_session.h, so this section drives
  // it with a REAL session — a room fed from a hand-written array proves the
  // room's half and nothing about the join.
  //
  // The case that matters is a late joiner who has ALSO dropped: a ghost seat, no
  // car, no phone. Against the raw COUNTDOWN snapshot it reads as someone
  // waiting, and would show as a "joining" row on the standings.
  const int g = ttp_room_create("{\"liveness\":{\"graceMs\":1500}}");
  if (g <= 0) { fail("abandoned-race/ghost: ttp_room_create returned no handle"); return; }
  RoomFlow* gflow = ttp_room_flow(g);
  // The race: Ada (seat 1) plus a bot. The bot is deliberate — a car id that is
  // no seat at all must never become a participant.
  const int s = ttp_session_begin("tidepool", 42u, 3, nullptr);
  if (s <= 0 || !gflow) { fail("abandoned-race/ghost: no session or machine"); return; }
  ttp_add_human(s, "1", nullptr);
  ttp_add_bot(s, "\"ai-1\"", 1.0, 0.0, 7u, nullptr);
  ttp_session_start(s, 3);

  ttp_net_on_protocol_json(g, 0, "created", "{\"room\":\"WXYZ\",\"instance\":\"m-2\"}", 0);
  ttp_net_on_protocol_json(g, 0, "peer_joined", "{\"index\":1}", 0);
  ttp_room_transition_to(g, "countdown");
  ttp_room_transition_to(g, "playing");
  ttp_net_on_protocol_json(g, 0, "peer_joined", "{\"index\":2}", 0);
  ttp_net_on_protocol_json(g, 0, "peer_left", "{\"index\":1}", 0);
  ttp_net_on_protocol_json(g, 0, "peer_left", "{\"index\":2}", 0);
  ttp_room_events_json(g);

  // RAW — the countdown snapshot, before anything syncs. Read and driven off
  // the machine because every ABI path to the deadline now syncs on its way in,
  // which is precisely the fix being demonstrated.
  check(!gflow->lateJoinersValue().arr.empty(), "raw: a dropped ghost still reads as a late joiner");

  // The walk's own tick, which syncs first: seat 1 holds a car and seat 2 is
  // dropped, so both are participants, nobody is waiting, and every racer is
  // gone.
  const auto gtick = [&](double nowMs, int sessionHandle) {
    const Value w = parseOrNull(ttp_net_liveness_json(g, sessionHandle, nowMs), "liveness/ghost");
    bool abandoned = false;
    for (const Value& e : at(w, "effects").arr)
      abandoned = abandoned || json::str_field(e, "op") == "race-abandoned";
    ttp_net_on_peer_message_json(g, 0, "0", "{\"type\":\"_heartbeat\"}", 0, nowMs);
    ttp_room_events_json(g);
    return abandoned;
  };
  check(!gtick(4000, s) && gtick(5500, s),
        "synced: a race every racer has left goes back after graceMs, nobody waiting");
  check(gflow->lateJoinersValue().arr.empty(), "synced: a dropped ghost is absent, not waiting");
  check(gflow->lateJoinersValue().arr.empty(), "synced: …so it is no 'joining' row either");
  // The bot is racing and will never disconnect, so an order that swallowed cars
  // with no seat behind them could not read "every participant is gone" here.
  check(ttp_room_all_participants_disconnected_synced(g, s) == 1,
        "synced: a bot's car is nobody's seat, so the race still counts as abandoned");

  // The ghost's phone comes back — car-less and connected, which is a late joiner.
  ttp_net_on_seen_json(g, "2", 10000);
  ttp_room_events_json(g);
  check(!gtick(10000, s), "synced: a returning ghost re-arms rather than firing");
  check(!gflow->lateJoinersValue().arr.empty(), "synced: a returning ghost is waiting again");
  {
    const Value v = ttp_room_late_joiners_synced(g, s);
    check(v.arr.size() == 1 && canonical_stringify(*v.arr[0].find("peerIndex")) == "2",
          "synced: the car-less seat is the one waiting");
  }
  check(gtick(11500, s), "synced: and the deadline runs, because a late joiner is no racer");

  // The cars really come from the SIM, not from presence. With both seats back,
  // the ONLY thing separating them is that 1 holds a car and 2 does not — and
  // against session handle 0 (no session: the lobby, or a shell between races)
  // there are no cars and no dropped seats, so the order empties and both wait.
  ttp_net_on_seen_json(g, "1", 12000);
  ttp_room_events_json(g);
  check(ttp_room_late_joiners_synced(g, s).arr.size() == 1,
        "synced: the car-holder is a participant, the car-less seat is not");
  check(ttp_room_late_joiners_synced(g, 0).arr.size() == 2,
        "no session: no cars and no dropped seats leaves an empty order");
  ttp_dispose(s);
  ttp_room_dispose(g);
}

// ---------------------------------------------------------------------------
// Part 4c: the seat TAKEOVER. A seat is reserved until the lobby, and reserved
// seats count against the cap, while the relay admits a phone whenever a socket
// is free — so mid-cup a newcomer can be in the room with no seat to give. Its
// HELLO takes over the oldest reserved seat instead of waiting with no answer.
// ---------------------------------------------------------------------------
void seatTakeover() {
  const int h = ttp_room_create("{\"liveness\":{\"graceMs\":15000}}");
  RoomFlow* flow = ttp_room_flow(h);
  if (h <= 0 || !flow) { fail("takeover: ttp_room_create returned no handle"); return; }
  ttp_net_on_protocol_json(h, 0, "created", "{\"room\":\"ABCD\",\"instance\":\"m-1\"}", 0);
  const auto join = [&](int id) {
    char msg[48];
    std::snprintf(msg, sizeof msg, "{\"index\":%d}", id);
    ttp_net_on_protocol_json(h, 0, "peer_joined", msg, 0);
  };
  const auto leave = [&](int id) {
    char msg[48];
    std::snprintf(msg, sizeof msg, "{\"index\":%d}", id);
    ttp_net_on_protocol_json(h, 0, "peer_left", msg, 0);
  };
  const auto hello = [&](int from, const char* msgJson) {
    const std::string f = std::to_string(from);
    return parseOrNull(ttp_net_on_peer_message_json(h, 0, f.c_str(), msgJson, 0, 100), "hello");
  };
  const auto rekeyed = [](const Value& w, int oldId, int newId) {
    for (const Value& e : at(w, "effects").arr)
      if (json::str_field(e, "op") == "rekey-player" &&
          json::num_field(e, "oldId") == oldId && json::num_field(e, "newId") == newId)
        return true;
    return false;
  };
  const auto name = [&](int id) {
    const ttp::Player* p = flow->get(PeerId::Num(id));
    if (!p) return std::string();
    for (const auto& kv : p->fields) if (kv.first == "name") return kv.second.str;
    return std::string();
  };

  for (int id = 1; id <= 4; id++) join(id);
  ttp_room_transition_to(h, "countdown");
  ttp_room_transition_to(h, "playing");
  leave(2);
  leave(3);
  ttp_room_events_json(h);
  check(flow->size() == 4, "premise: four seats, two of them reserved");

  // A phone already driving a car can scan another seat's QR and reuse
  // its own relay ID. That re-HELLO must leave both cars and seats intact.
  const int session = ttp_session_begin("tidepool", 7u, 3, nullptr);
  ttp_add_human(session, "1", nullptr);
  ttp_add_human(session, "2", nullptr);
  ttp_session_start(session, -1);
  const auto collision = parseOrNull(ttp_net_on_peer_message_json(
      h, session, "1", R"({"type":"hello","rejoinToken":2})", 0, 90), "already driving");
  check(!rekeyed(collision, 2, 1) && flow->has(PeerId::Num(1)) && flow->has(PeerId::Num(2))
            && flow->isDisconnected(PeerId::Num(2)) && ttp_has_car(session, "1") && ttp_has_car(session, "2"),
        "a driver cannot merge another reserved car into their own seat");
  ttp_dispose(session);

  // A newcomer while every seat is taken: no seat on join...
  join(5);
  check(!flow->has(PeerId::Num(5)), "the cap refuses the newcomer a seat of its own");
  // ...so its HELLO takes over the OLDEST reserved seat, car and all.
  const Value w = hello(5, "{\"type\":\"hello\",\"name\":\"Eve\"}");
  check(rekeyed(w, 2, 5), "the HELLO moves the oldest reserved seat (2) onto the newcomer");
  check(flow->has(PeerId::Num(5)) && !flow->has(PeerId::Num(2)),
        "…the seat is the newcomer's now");
  check(!flow->isDisconnected(PeerId::Num(5)), "…and connected");
  check(name(5) == "Eve", "…under the newcomer's name");

  // A claim always wins: a phone carrying seat 3's rejoin token gets seat 3.
  join(6);
  const Value c = hello(6, "{\"type\":\"hello\",\"name\":\"Cy\",\"rejoinToken\":3}");
  check(rekeyed(c, 3, 6), "a claim takes the seat it names, not the oldest");

  // Every seat is held by a connected phone now: nothing left to take, and the
  // newcomer stays seatless (the relay, full itself, refuses the next one).
  join(7);
  const Value n = hello(7, "{\"type\":\"hello\",\"name\":\"Dee\"}");
  check(!flow->has(PeerId::Num(7)), "no reserved seat: nothing is taken");
  bool anyRekey = false;
  for (const Value& e : at(n, "effects").arr)
    anyRekey = anyRekey || json::str_field(e, "op") == "rekey-player";
  check(!anyRekey, "…and no rekey is emitted");

  // A seat free under the cap is a plain new seat, never a takeover.
  leave(4);
  ttp_room_events_json(h);
  ttp_net_on_protocol_json(h, 0, "peer_left", "{\"index\":1}", 0);
  ttp_room_transition_to(h, "lobby");
  ttp_net_state_change_apply_json(h, "lobby", 200);  // the lobby frees every reserved seat
  ttp_room_events_json(h);
  check(!flow->has(PeerId::Num(1)) && !flow->has(PeerId::Num(4)),
        "premise: the lobby freed the reserved seats");
  join(8);
  const Value l = hello(8, "{\"type\":\"hello\",\"name\":\"Lu\"}");
  check(flow->has(PeerId::Num(8)) && !rekeyed(l, 1, 8) && !rekeyed(l, 4, 8),
        "a free seat is a fresh seat, not a takeover");
  ttp_room_dispose(h);
  std::printf("  the seat takeover\n");
}

// The relay restarted and lost the room mid-race. The race, its cars and its
// seats go on in a fresh one, where each phone finds its own seat again.
void movedRoom() {
  const int h = ttp_room_create("{\"liveness\":{\"graceMs\":15000}}");
  RoomFlow* flow = ttp_room_flow(h);
  if (h <= 0 || !flow) { fail("moved room: ttp_room_create returned no handle"); return; }
  const int race = ttp_session_begin("tidepool", 7u, 3, nullptr);
  ttp_add_human(race, "1", nullptr);
  ttp_add_human(race, "2", nullptr);
  ttp_session_start(race, -1);
  const auto frame = [&](const char* type, const char* msg, double now) {
    Value w = parseOrNull(ttp_net_on_protocol_json(h, race, type, msg, now), type);
    ttp_room_events_json(h);
    return w;
  };
  const auto hello = [&](const char* from, const char* msg) {
    Value w = parseOrNull(ttp_net_on_peer_message_json(h, race, from, msg, 0, 0), "hello");
    ttp_room_events_json(h);
    return w;
  };
  const auto find = [](const Value& w, const char* op, double seat = -1) -> Value {
    for (const Value& e : at(w, "effects").arr) {
      if (json::str_field(e, "op") != op) continue;
      if (seat < 0) return e;
      const Value* s = e.find("seat");
      if (json::num_field(s ? *s : e, "peerIndex") == seat) return e;
    }
    return Value();
  };
  const auto has = [&](const Value& w, const char* op, double seat = -1) {
    return find(w, op, seat).type == Value::OBJ;
  };
  const auto held = [&](double id) {
    return flow->has(PeerId::Num(id)) && flow->isDisconnected(PeerId::Num(id));
  };
  const double A = ns::MOVED_SEAT_BASE, B = A + 1;

  frame("created", R"({"room":"OLD1","instance":"m-1"})", 0);
  frame("peer_joined", R"({"index":1})", 0);
  frame("peer_joined", R"({"index":2})", 0);
  ttp_room_transition_to(h, "countdown");
  ttp_room_transition_to(h, "playing");
  ttp_room_events_json(h);

  const auto abandoned = [&](double now) {
    ttp_net_on_peer_message_json(h, race, "0", R"({"type":"_heartbeat"})", 0, now);
    return has(parseOrNull(ttp_net_liveness_json(h, race, now), "tick"), "race-abandoned");
  };
  // Their phones notice the relay going a moment before the display does.
  frame("peer_left", R"({"index":1})", 500);
  frame("peer_left", R"({"index":2})", 500);
  check(!abandoned(500), "moved room: premise, the ordinary grace is running");

  // The first redial goes back to the shard. Once that fails too, by room code.
  check(!has(parseOrNull(ttp_net_on_close_json(h, 0, 0, 1, 5, 0), "drop"), "pin-instance"),
        "moved room: the first redial keeps the shard");
  const Value unpin = parseOrNull(ttp_net_on_close_json(h, 0, 0, 2, 5, 0), "redial failed");
  const Value pin = find(unpin, "pin-instance");
  check(json::str_field(pin, "room") == "OLD1" && at(pin, "instance").type == Value::NUL,
        "moved room: a refused shard is dropped for the room code");
  check(std::string(ttp_net_dial_url("wss://r", "OLD1", "")) == "wss://r/OLD1" &&
            std::string(ttp_net_dial_url("wss://r", "OLD1", "m-1")) == "wss://r/OLD1?instance=m-1",
        "moved room: the dial names the room with or without its shard");

  const Value lost = frame("error", R"({"message":"Room not found"})", 1000);
  check(json::truthy(find(lost, "connect-fresh").find("keep")), "moved room: the shell is told to keep the race");
  check(flow->stateName() == "playing" && held(A) && held(B) && flow->size() == 2,
        "moved room: both seats wait outside the relay's index range");
  check(ttp_has_car(race, "10000") && ttp_has_car(race, "10001") && !ttp_has_car(race, "1"),
        "moved room: their cars moved with them");
  check(!has(lost, "show-reconnect"), "moved room: no card before there is a room to name");

  const Value made = frame("created", R"({"room":"NEW1"})", 2000);
  check(has(made, "show-reconnect", A) && has(made, "show-reconnect", B),
        "moved room: a fresh card per seat");

  // Longer than the ordinary grace: every phone has to notice and scan first. The
  // deadline the drop had already armed does not count against it.
  const double held0 = 2000 + protocol::LIVENESS_MOVED_ROOM_HOLD_MS;
  check(!abandoned(3000) && !abandoned(held0 - 1) && !abandoned(held0) && !abandoned(held0 + 14999),
        "moved room: the race waits past the ordinary grace");

  // Relay index 1 again, but it is the OTHER player who came back first.
  frame("peer_joined", R"({"index":1})", 3000);
  check(!flow->has(PeerId::Num(1)) && flow->size() == 2,
        "moved room: a peer takes no seat of its own before its HELLO");
  const Value b = hello("1", R"({"type":"hello","name":"Bo","lastSeat":{"room":"OLD1","index":2}})");
  check(json::num_field(find(b, "rekey-player"), "oldId") == B && held(A) && ttp_has_car(race, "1"),
        "moved room: a phone without a claim finds the seat it held before");
  frame("peer_left", R"({"index":1})", 4000);
  frame("peer_joined", R"({"index":1})", 4000);
  check(!flow->isDisconnected(PeerId::Num(1)), "moved room: a seat already taken back still reconnects");

  // The relay goes again before the first player is back. Their seat still answers
  // to the room they left, the second one's to the room it just joined.
  ttp_net_on_close_json(h, 0, 0, 1, 5, 0);
  frame("error", R"({"message":"Room not found"})", 5000);
  frame("created", R"({"room":"NEW2"})", 5000);
  check(held(A) && held(B), "moved twice: both seats wait again");
  frame("peer_joined", R"({"index":1})", 6000);
  hello("1", R"({"type":"hello","lastSeat":{"room":"OLD1","index":1}})");
  check(!flow->has(PeerId::Num(A)) && held(B), "moved twice: the first room's seat is still found");
  // A stranger is nobody's old seat, whatever it sends.
  for (const char* msg : {R"({"type":"hello","lastSeat":{"room":"OLD1","index":2}})",
                          R"({"type":"hello","lastSeat":"NEW1"})",
                          R"({"type":"hello","lastSeat":null})"}) {
    frame("peer_joined", R"({"index":2})", 7000);
    check(!has(hello("2", msg), "rekey-player"), "moved twice: a stale or malformed seat claims nothing");
  }
  hello("2", (R"({"type":"hello","rejoinToken":)" + std::to_string((int)B) + "}").c_str());
  check(!held(B) && flow->size() == 2, "moved twice: the card's claim still takes its seat");

  ttp_dispose(race);
  ttp_room_dispose(h);
  std::printf("  the race that moved rooms\n");
}

// A reload and a QR claim both return a zeroed controller to a running car.
// The first genuine tap after either must still register.
void reconnectActions() {
  for (bool claim : {false, true}) {
    const int room = ttp_room_create("{}");
    ttp_room_add_player(room, "1", "{}");
    ttp_room_transition_to(room, "countdown");
    ttp_room_transition_to(room, "playing");
    const int sess = ttp_session_begin("tidepool", 7u, 3, nullptr);
    ttp_add_human(sess, "1", nullptr);
    ttp_session_start(sess, -1);
    Game* game = ttp_session_engine(sess);
    Car& car = *game->cars().front();
    car.useSeq = 3;
    car.driftSeq = 4;
    game->giveItem(car.id, "boost", false, 0);
    ttp_net_on_peer_message_json(room, sess, "1", R"({"type":"hello","name":"Ada"})", 0, 10);
    check(car.useSeq == 3 && car.driftSeq == 4, "a rename keeps the controller's counters");

    const char* seat = claim ? "7" : "1";
    if (claim) ttp_net_on_protocol_json(room, 0, "peer_left", R"({"index":1})", 20);
    ttp_net_on_peer_message_json(room, sess, seat,
        R"({"type":"hello","resetActions":true,"rejoinToken":1})", 0, 30);
    if (claim) {
      check(ttp_has_car(sess, seat) && !ttp_has_car(sess, "1"),
            "the claimed car has moved before the roster event is drained");
      const auto decision = ttp_live_auto_pause_decision(sess, room, 0);
      check(json::str_field(decision, "action") == "set" && !json::truthy(decision.find("autoPaused")),
            "reclaiming the only car keeps the race and unfreezes it");
    }
    const int actions = 4 | 16;  // CONTROL u and d
    ttp_process_input(sess, seat, actions, 0, 0, 0, 0, 0);
    check(!car.wantUse && !car.wantDrift, "the zeroed controller generated no press");
    ttp_update(sess, 16);
    check(car.item == "boost", "the returning player keeps their boost");
    ttp_process_input(sess, seat, actions, 0, 0, 1, 0, 1);
    check(car.wantUse && car.wantDrift, "the first real presses register");
    ttp_dispose(sess);
    ttp_room_dispose(room);
  }
}

bool framingCorpusThroughAbi(const std::string& path) {
  std::ifstream in(path);
  if (!in) { fail("cannot open framing corpus " + path); return false; }
  std::string line;
  if (!std::getline(in, line)) { fail("empty framing corpus"); return false; }

  int cases = 0, bad = 0;
  std::string err;
  while (std::getline(in, line)) {
    if (line.empty()) continue;
    Value rec;
    if (!read_line(line, rec, &err)) { fail("framing corpus: " + err); return false; }
    const std::string op = rec.find("op") ? rec.find("op")->str : "";
    const Value* expect = rec.find("expect");
    if (!expect) continue;

    Value got;
    if (op == "encode") {
      const std::string kind = rec.find("kind")->str;
      if (kind == "create") {
        const Value* url = rec.find("url");
        const std::string u = url ? url->str : std::string();
        got = parseOrNull(ttp_framing_encode_create(rec.find("clientId")->str.c_str(),
                                                    rec.find("maxClients")->num,
                                                    url ? u.c_str() : nullptr), "encode_create");
      } else if (kind == "join") {
        got = parseOrNull(ttp_framing_encode_join(rec.find("clientId")->str.c_str(),
                                                  rec.find("room")->str.c_str()), "encode_join");
      } else if (kind == "sendTo") {
        got = parseOrNull(ttp_framing_encode_send_to(idJson(rec.find("to")).c_str(),
                                                     canonical_stringify(*rec.find("data")).c_str()),
                          "encode_send_to");
      } else if (kind == "broadcast") {
        got = parseOrNull(ttp_framing_encode_broadcast(
                              canonical_stringify(*rec.find("data")).c_str()), "encode_broadcast");
      } else if (kind == "setState") {
        got = parseOrNull(ttp_framing_encode_set_state(
                              canonical_stringify(*rec.find("data")).c_str()), "encode_set_state");
      } else if (kind == "closeRoom") {
        got = parseOrNull(ttp_framing_encode_close_room(), "encode_close_room");
      } else {
        fail("unknown framing encode kind '" + kind + "'");
        return false;
      }
    } else if (op == "classify") {
      // Deliberately hands the ABI RAW socket text, which is its contract: the host
      // does not parse frames.
      const Value* wire = rec.find("wire");
      const Value* raw = rec.find("raw");
      const std::string text = raw ? raw->str : canonical_stringify(*wire);
      got = parseOrNull(ttp_framing_classify(text.c_str()), "classify");
    } else if (op == "close") {
      const Value* code = rec.find("code");
      const Value* hasCode = rec.find("hasCode");
      const Value* recon = rec.find("shouldReconnectBefore");
      got = parseOrNull(ttp_framing_close_outcome(hasCode && hasCode->b ? 1 : 0,
                                                  code ? code->num : 0,
                                                  rec.find("attemptBefore")->num,
                                                  rec.find("maxAttempts")->num,
                                                  (recon && recon->b) ? 1 : 0), "close_outcome");
    } else if (op == "backoff") {
      got = Value::Num(ttp_framing_backoff_ms(rec.find("attempt")->num));
    } else if (op == "pin") {
      got = Value::Str(ttp_framing_pin_url(rec.find("base")->str.c_str(),
                                           rec.find("room")->str.c_str(),
                                           rec.find("instance")->str.c_str()));
    } else {
      continue;
    }

    const Diff d = diff_val(*expect, got, op);
    if (d.differ) {
      bad++;
      fail("framing " + op + " at " + d.path + ": recorded " + d.expected + ", actual " + d.actual);
    }
    cases++;
  }
  std::printf("  framing corpus through the party ABI: %d cases\n", cases);
  return bad == 0;
}

// The fastlane's LOGIC is already pinned bit-exactly by fastlane_check against the
// same corpus; what is unproven here is the marshalling — handles, JSON in and out,
// raw packet text. So this is a shape-and-plumbing pass, not a second oracle.
void fastlaneThroughAbi() {
  const int a = ttp_link_create();
  check(a > 0, "ttp_link_create returns a handle");
  ttp_link_set_channel_open(a, 1);

  Value out = parseOrNull(ttp_link_enqueue(a, "{\"a\":1}", 0.0), "link_enqueue");
  check(out.has("sent") && out.has("applied") && out.has("dropped"),
        "an enqueue outcome carries sent/applied/dropped");
  const Value* pkt = out.find("packet");
  check(pkt && pkt->type == Value::OBJ, "an open channel produces a packet to write");

  // Feed that packet back into a SECOND link: the events must surface on the far
  // side, which is the whole job of the wire format.
  const int b = ttp_link_create();
  ttp_link_set_channel_open(b, 1);
  const std::string wire = canonical_stringify(*pkt);
  Value in = parseOrNull(ttp_link_inbound(b, wire.c_str(), 1.0), "link_inbound");
  const Value* applied = in.find("applied");
  check(applied && applied->arr.size() == 1, "the peer applies the one event that was sent");
  if (applied && !applied->arr.empty()) {
    const Value* av = applied->arr[0].find("a");
    check(av && av->num == 1, "the applied event is the payload that was enqueued");
  }

  // A closed channel must not write, and must not count a write.
  ttp_link_set_channel_open(a, 0);
  Value closed = parseOrNull(ttp_link_enqueue(a, "{\"b\":2}", 2.0), "link_enqueue closed");
  const Value* sent = closed.find("sent");
  check(sent && !sent->b, "a closed channel does not write");

  Value stats = parseOrNull(ttp_link_stats_json(a), "link_stats");
  check(stats.type == Value::OBJ && !stats.obj.empty(), "ttp_link_stats_json returns a stats object");

  // Idle and tick are host-scheduled; here they only have to marshal cleanly.
  parseOrNull(ttp_link_send_tick(a, 3.0), "link_send_tick");
  parseOrNull(ttp_link_idle(a, 4.0), "link_idle");

  ttp_link_dispose(a);
  ttp_link_dispose(b);

  // Error paths need no handle.
  Value bogus = parseOrNull(ttp_link_stats_json(0), "link_stats(0)");
  check(bogus.type == Value::OBJ || bogus.type == Value::NUL,
        "ttp_link_stats_json on handle 0 returns JSON rather than garbage");
}

// HOSTILE inbound text: what anyone holding the room code can put on the relay
// or a DataChannel, before any seat check. Both raw-text entry points must drop
// it like any non-object and stay usable. The deep cases are well-formed JSON
// that fits the length cap, so only the depth limit can refuse them: without
// it they parse (and route, and count) or overflow the stack.
void hostileInboundThroughAbi() {
  const size_t cap = static_cast<size_t>(ttp_party_max_inbound_bytes());
  const std::string head = "{\"type\":\"message\",\"from\":1,\"data\":";
  auto route = [](const std::string& text) {
    const Value r = parseOrNull(ttp_framing_classify(text.c_str()), "classify");
    const Value* v = r.find("route");
    return v ? v->str : std::string("(no route)");
  };
  // A message frame of exactly n bytes: its string payload padded to fit.
  auto frameOf = [&](size_t n) {
    return head + "\"" + std::string(n - head.size() - 3, 'x') + "\"}";
  };
  check(frameOf(cap).size() == cap, "frameOf builds the size it is asked for");
  auto deep = [](const std::string& before, size_t room) {
    const size_t k = (room - before.size() - 1) / 2;
    return before + std::string(k, '[') + std::string(k, ']') + "}";
  };
  check(deep(head, cap).size() <= cap, "the deep frame fits the cap");
  check(route(deep(head, cap)) == "none", "classify drops a frame nested past the parser's limit");
  check(route(frameOf(cap + 1)) == "none", "classify drops a frame one byte past the cap");
  check(route(frameOf(cap)) == "message", "classify reads a frame of exactly the cap");
  check(route(head + "{\"type\":\"ping\"}}") == "message",
        "classify still routes a legitimate frame afterwards");

  // The fastlane: a real data packet from a second Link, padded with a key the
  // receiver ignores. The hostile ones go FIRST, so a legitimate apply cannot
  // be mistaken for a dedup of something the Link had already read.
  const int tx = ttp_link_create(), rx = ttp_link_create();
  ttp_link_set_channel_open(tx, 1);
  ttp_link_set_channel_open(rx, 1);
  const Value sent = parseOrNull(ttp_link_enqueue(tx, "{\"a\":1}", 0.0), "link_enqueue");
  const Value* pkt = sent.find("packet");
  check(pkt && pkt->type == Value::OBJ, "the sender produced a packet to pad");
  auto packetOf = [&](size_t n) {
    Value p = pkt ? *pkt : Value::Obj();
    p.set("pad", Value::Str(""));
    const size_t base = canonical_stringify(p).size();
    p.set("pad", Value::Str(std::string(n - base, 'x')));
    return canonical_stringify(p);
  };
  auto applied = [&](const std::string& text, double nowMs) {
    const Value o = parseOrNull(ttp_link_inbound(rx, text.c_str(), nowMs), "link_inbound");
    const Value* a = o.find("applied");
    return a ? a->arr.size() : static_cast<size_t>(-1);
  };
  auto received = [&] {
    const Value st = parseOrNull(ttp_link_stats_json(rx), "link_stats");
    const Value* r = st.find("received");
    return r ? r->num : -1.0;
  };
  check(packetOf(cap).size() == cap, "packetOf builds the size it is asked for");
  check(applied(deep("{\"h\":", cap), 1.0) == 0,
        "the Link ignores a packet nested past the parser's limit");
  check(applied(packetOf(cap + 1), 2.0) == 0, "the Link ignores a packet one byte past the cap");
  check(received() == 0, "...and counts neither");
  check(applied(packetOf(cap), 3.0) == 1, "the Link applies the same packet at exactly the cap");
  ttp_link_dispose(tx);
  ttp_link_dispose(rx);
}

// ---------------------------------------------------------------------------
// The BIOME ABI (ttp_theme.h).
// ---------------------------------------------------------------------------
// theme_check already proves the tables themselves against the recorded JS
// palette; what is unproven there is this marshalling layer, which is the only
// part of the biome the browser actually calls. Three things can break here and
// nowhere else: a name pointer that does not survive the return, an out-of-range
// index that returns garbage instead of the documented empty answer, and the
// scenery model list — whose ORDER is the scenery<i>.glb slot contract between
// the shell's fetches and the renderer's instanced props.
void themeThroughAbi() {
  const int n = ttp_theme_biome_count();
  check(n > 0, "ttp_theme_biome_count is non-zero");
  check(std::strcmp(ttp_theme_biome_name(0), "grass") == 0,
        "the first biome is grass — the canonical fallback look leads the list");
  check(ttp_theme_biome_name(-1)[0] == 0 && ttp_theme_biome_name(n)[0] == 0,
        "an out-of-range biome index is the empty string, not null");
  for (int i = 0; i < n; i++) {
    check(ttp_theme_has_biome(ttp_theme_biome_name(i)) == 1,
          std::string("ttp_theme_has_biome accepts ") + ttp_theme_biome_name(i));
  }
  check(ttp_theme_has_biome("no-such-biome") == 0, "an unknown ?biome= name is rejected");
  check(ttp_theme_has_biome(nullptr) == 0, "a null biome name is rejected");

  // The two resolution entry points, including both grass fallbacks.
  check(std::strcmp(ttp_theme_biome_for_cup("rooftop"), "playroom") == 0,
        "the stunt cup resolves to the playroom biome");
  check(std::strcmp(ttp_theme_biome_for_cup("nope"), "grass") == 0,
        "an unmapped cup falls back to grass");
  check(std::strcmp(ttp_theme_biome_for_cup(nullptr), "grass") == 0,
        "no cup at all falls back to grass");
  check(std::strcmp(ttp_theme_biome_for_track("tidepool"), "beach") == 0,
        "a track resolves through its own cup");
  check(std::strcmp(ttp_theme_biome_for_track("gym"), "grass") == 0,
        "a dev-only track, which no cup lists, falls back to grass");
  check(std::strcmp(ttp_theme_biome_for_track("no-such-track"), "grass") == 0,
        "an unknown track falls back to grass");

  // The HUD chip stroke. Value pinned by theme_check against the recorded JS
  // boostShades; here it only has to survive the C boundary as a u32.
  check(ttp_theme_boost_icon("grass") == 0x1ba192u,
        "the grass boost chip stroke is the recorded icon shade");
  check(ttp_theme_boost_icon("no-such-biome") == ttp_theme_boost_icon("grass"),
        "an unknown biome yields grass's accent rather than 0");

  check(ttp_theme_hill_color("playroom", 10) == 0x9a7b55u,
        "the playroom's last room colour survives — a truncated hills list would lose it");
  check(ttp_theme_hill_color("playroom", 11) == 0u, "an out-of-range hill index is 0");
  check(ttp_theme_hill_color("grass", -1) == 0u, "a negative hill index is 0");

  // Slot order is the contract: every tree family of the lawn in the order
  // authored, then the bush donor (its own model, the lawn's shrub).
  check(std::strcmp(ttp_theme_scenery_models("grass"),
                    "[\"set-tree-oak\",\"set-tree-cherry\",\"set-tree-cherry-white\",\"set-tree-alder\","
                    "\"set-tree-willow\",\"set-tree-apple\",\"set-lawn-shrub\"]") == 0,
        "grass stamps its seven tree families and the shrub, in authored order");
  check(std::strcmp(ttp_theme_scenery_models("playroom"), "[]") == 0,
        "the playroom stamps no scenery models — no trees indoors");

  // The gallery's showroom (ttp_display_showcase). The `showcase` ctest holds
  // the layer itself; what only this boundary can say is that the marshalled
  // list is one list, whichever biome is about to be built — the shell fetches
  // it BEFORE the build picks a look, and slot i must be the same model on both
  // sides of that gap. The playroom is the case that would catch a
  // biome-dependent answer here, since its own list is empty.
  const std::string showModels = ttp_theme_showcase_models();
  check(showModels.find("\"set-tree-oak\"") != std::string::npos
                && showModels.find("\"set-cactus-saguaro\"") != std::string::npos
                && showModels.find("\"tree-snow-c\"") != std::string::npos,
        "the showcase model list spans every biome's scenery");
  check(showModels != ttp_theme_scenery_models("playroom"),
        "…and does not collapse to the picked biome's own list");
  check(showModels == ttp_theme_showcase_models(), "it is stable across calls");
  const std::string inventory = ttp_showcase_inventory_json(0x7f);
  check(inventory.rfind("{\"bounds\":", 0) == 0, "the gallery inventory is canonical JSON");
  check(inventory.find("[\"cars\",\"items\",\"scenery\",\"props\",\"landmarks\",\"clutter\",\"set\"]")
                != std::string::npos,
        "…and names the categories in bit order");
  check(inventory.find("\"name\":\"kit\"") != std::string::npos
                && inventory.find("\"name\":\"playroom\"") != std::string::npos,
        "…and lists the kit pad and the last biome");
}

// ---------------------------------------------------------------------------
// The AUDIO ABI (ttp_audio.h).
// ---------------------------------------------------------------------------
// The `audio` ctest already replays audio-corpus.jsonl through the DECISIONS on
// every leg, and tests/audio-abi.test.js races the shipped wasm against the JS
// oracle command for command. Neither covers what is only here: this bus reads
// the live race itself, so its rules about WHICH race and WHEN are C++ and
// nothing above the ABI can see them. Three of them, and each is a silent
// failure — an audible bug with no error anywhere:
//   - only the BOUND session is heard (the lobby's attract race must not sing);
//   - the fast-forward burst is MUTED (it skips a race, it does not play one);
//   - a disposed handle takes its queued beats with it.
void audioThroughAbi() {
  // The two lookups a shell derives its tables from.
  check(ttp_audio_cue_id(0) == nullptr, "cue code 0 is 'no cue', not the first one");
  check(ttp_audio_cue_id(-1) == nullptr, "no cue below the table");
  check(ttp_audio_cue_id(TTP_CUE_ENGINE_PUTT) != nullptr
        && std::strcmp(ttp_audio_cue_id(TTP_CUE_ENGINE_PUTT), "engine_putt") == 0,
        "TTP_CUE_ENGINE_PUTT names the engine loop");
  check(ttp_audio_cue_id(TTP_CUE_SAND_FELT) != nullptr, "the last code names a cue");
  check(ttp_audio_cue_id(TTP_CUE_SAND_FELT + 1) == nullptr, "and nothing past it");
  // Every biome's strip cue is in that table. One that is not crosses as code
  // 0, and the strip is silent for that whole cup on every shell.
  for (int i = 0; i < ttp::rt::biome_count(); i++) {
    const char* cue = ttp::rt::resolve_theme(ttp::rt::biome_name(i), "").road.stripCue;
    bool named = false;
    for (int code = 1; code <= TTP_CUE_SAND_FELT && !named; code++)
      named = std::strcmp(ttp_audio_cue_id(code), cue) == 0;
    check(named, std::string("the ") + ttp::rt::biome_name(i) + " strip's cue is in the cue table");
  }
  {
    Value s = parseOrNull(ttp_audio_song_json(0), "audio_song_json(0)");
    check(s.type == Value::OBJ && s.find("file") && s.find("gain") && s.find("artist"),
          "a song carries its file, its trim and its credit");
    check(std::strcmp(ttp_audio_song_json(-1), "null") == 0, "no song below the catalogue");
  }

  // Drain whatever earlier sections left behind, so the counts below are ours.
  ttp_audio_bind(0);
  ttp_audio_drain();

  auto count = [](int kind) {
    const TtpAudioBlock* b = ttp_audio_drain();
    if (!b) return -1;
    int n = 0;
    const TtpAudioCmd* cmds = ttp_audio_cmds(b);
    for (uint32_t i = 0; i < b->count; i++) if (kind < 0 || cmds[i].kind == kind) n++;
    return n;
  };

  const TtpAudioBlock* empty = ttp_audio_drain();
  check(empty != nullptr && empty->version == TTP_AUDIO_BLOCK_VERSION
        && empty->stride == sizeof(TtpAudioCmd) && empty->count == 0,
        "an idle drain answers a zero-count block rather than null");

  // ttp_audio_roster — the join plink. This was the one shipped audio export
  // with no coverage anywhere: not here, not in a corpus, not in a JS test,
  // while main.js calls it on every roster change. Both of its arguments carry a
  // rule that a silent swap would break, and both are pinned here:
  //   the COUNT is remembered, so only a RISE is a join (a rename or a car pick
  //   keeps the count and must stay silent),
  //   and inLobby GATES it, because a mid-race arrival is a reconnect.
  auto joins = []() {
    const TtpAudioBlock* b = ttp_audio_drain();
    int n = 0;
    const TtpAudioCmd* cmds = ttp_audio_cmds(b);
    for (uint32_t i = 0; i < b->count; i++)
      if (cmds[i].kind == TTP_AUD_CUE && cmds[i].code == TTP_CUE_JOIN) n++;
    return n;
  };
  ttp_audio_roster(1, 1);                            // first sighting, seats the count
  ttp_audio_drain();
  ttp_audio_roster(2, 1);
  check(joins() == 1, "a roster that GREW in the lobby plinks");
  ttp_audio_roster(2, 1);
  check(joins() == 0, "the same roster again is a rename, not a guest");
  ttp_audio_roster(3, 0);
  check(joins() == 0, "a mid-race arrival is a reconnect and stays silent");
  ttp_audio_roster(4, 1);
  check(joins() == 1, "and the lobby plinks again once it is back");

  // Two races at once: one bound (the party can hear it), one not (the lobby's
  // attract demo). Same track, same field, so the only difference is the bind.
  const int heard = ttp_session_begin("tidepool", 42, 3, "rocket");
  const int unheard = ttp_session_begin("tidepool", 42, 3, "rocket");
  check(heard && unheard, "two sessions opened");
  for (int h : {heard, unheard}) {
    ttp_add_human(h, "0", nullptr);
    ttp_add_bot(h, "\"ai-1\"", 1, 0, 7, nullptr);
    ttp_add_bot(h, "\"ai-2\"", 0.9, 0.3, 11, nullptr);
    ttp_add_bot(h, "\"ai-3\"", 1.1, -0.2, 13, nullptr);
  }
  ttp_audio_bind(heard);
  ttp_session_start(heard, 3);
  ttp_session_start(unheard, 3);

  // The countdown beats of the BOUND race, and only its beats: three ticks and
  // a GO, with the unbound race counting down beside it in silence.
  int ticks = 0, gos = 0, voices = 0;
  double nowMs = 0;
  for (int f = 0; f < 260; f++) {
    ttp_process_input(heard, "0", 7, 0.2, 0, 0, 0, 0);
    ttp_process_input(unheard, "0", 7, 0.2, 0, 0, 0, 0);
    ttp_update(heard, 1000.0 / 60.0);
    ttp_update(unheard, 1000.0 / 60.0);
    ttp_events_json(heard);
    ttp_events_json(unheard);
    nowMs += 1000.0 / 60.0;
    ttp_audio_frame(nowMs);
    const TtpAudioBlock* b = ttp_audio_drain();
    const TtpAudioCmd* cmds = ttp_audio_cmds(b);
    for (uint32_t i = 0; i < b->count; i++) {
      if (cmds[i].kind == TTP_AUD_COUNTDOWN) { (cmds[i].flags & TTP_AUD_F_GO) ? gos++ : ticks++; }
      if (cmds[i].kind == TTP_AUD_VOICE) {
        voices++;
        check(cmds[i].subject != 0, "a voice names a subject");
        check(cmds[i].code >= 1 && ttp_audio_cue_id(cmds[i].code) != nullptr,
              "a voice names a cue this build has");
      }
    }
  }
  check(ticks == 3 && gos == 1, "exactly one countdown was heard: "
        + std::to_string(ticks) + " ticks, " + std::to_string(gos) + " GO");
  check(voices > 100, "the human's state voices ran (" + std::to_string(voices) + ")");

  // The fast-forward is SILENT. It fires a burst of laps and finishes with no
  // frame between them, so anything it decided would land in one lump on the
  // next drain — which is precisely the noise the shell used to suppress.
  ttp_fast_forward(heard);
  ttp_events_json(heard);
  check(count(-1) == 0, "the fast-forward burst decided nothing");

  // A disposed race says nothing more, even with beats still queued.
  ttp_update(unheard, 1000.0 / 60.0);
  ttp_dispose(heard);
  ttp_audio_frame(nowMs);
  check(count(-1) == 0, "a disposed session is silent");

  // ... and the one that was never bound stayed silent throughout.
  ttp_audio_bind(unheard);
  ttp_audio_bind(0);
  check(count(-1) == 0, "binding does not release a race's backlog");
  ttp_dispose(unheard);

  // stop_car and stop_voices answer whether or not a race is bound: both are
  // teardown paths the shell can reach with the session already gone.
  ttp_audio_stop_car("0");
  ttp_audio_stop_voices();
  check(count(TTP_AUD_STOP_CAR) == 1, "stop_car answers with no session bound");
  ttp_audio_stop_voices();
  check(count(TTP_AUD_STOP_ALL) == 1, "stop_voices answers with no session bound");

  // Music needs no race at all — it is picked by TRACK ID: a catalogue track
  // plays its own song, any other id a fallback one.
  const auto startedSong = [&](const char* track) -> Value {
    ttp_audio_music(TTP_AUD_MUSIC_START, track);
    const TtpAudioBlock* b = ttp_audio_drain();
    const TtpAudioCmd* cmds = ttp_audio_cmds(b);
    check(b->count == 1 && cmds[0].kind == TTP_AUD_MUSIC
          && cmds[0].code == TTP_AUD_MUSIC_START,
          "a music start is one command");
    if (b->count != 1) return Value::Null();
    check(cmds[0].level > 0 && cmds[0].level < 1, "and comes with a bed level");
    return parseOrNull(ttp_audio_song_json(cmds[0].subject), "the picked song");
  };
  check(json::str_field(startedSong("driftwood"), "file") == "/assets/audio/music/spy_groove.mp3",
        "a catalogue track plays its own song");
  check(startedSong("gym").type == Value::OBJ, "a dev track plays a fallback song, not silence");
  ttp_audio_music(TTP_AUD_MUSIC_STOP, nullptr);
  ttp_audio_drain();
}

// The weather and the pause, both decided off the bound session and so
// invisible above the ABI. A track whose sky rains (Driftwood's storm) has the
// rain bed under its race from the bind on; a dry one has none, and binding a
// dry race (or none) after a wet one is the bed's falling edge. A paused race
// decides nothing: the TV shells keep framing through the pause, so a voice
// decided there would play under the overlay after the freeze had stopped it.
void weatherThroughAbi() {
  ttp_audio_bind(0);
  ttp_audio_drain();
  struct Heard { int rain = 0, rainStops = 0, voices = 0, all = 0; double level = 0; };
  auto hear = []() {
    Heard h;
    const TtpAudioBlock* b = ttp_audio_drain();
    const TtpAudioCmd* cmds = ttp_audio_cmds(b);
    for (uint32_t i = 0; i < b->count; i++) {
      h.all++;
      if (cmds[i].kind == TTP_AUD_VOICE) h.voices++;
      if (cmds[i].code != TTP_CUE_RAIN) continue;
      if (cmds[i].kind == TTP_AUD_VOICE) { h.rain++; h.level = cmds[i].level; }
      if (cmds[i].kind == TTP_AUD_VOICE_STOP) h.rainStops++;
    }
    return h;
  };
  const int wet = ttp_session_begin("driftwood", 7, 3, nullptr);
  const int dry = ttp_session_begin("tidepool", 7, 3, nullptr);
  check(wet && dry, "a wet and a dry session opened");
  for (int h : {wet, dry}) {
    ttp_add_human(h, "0", nullptr);
    ttp_add_bot(h, "\"ai-1\"", 1, 0, 7, nullptr);
  }
  double nowMs = 0;
  auto step = [&](int h) {
    ttp_process_input(h, "0", 7, 0.2, 0, 0, 0, 0);
    ttp_update(h, 1000.0 / 60.0);
    ttp_events_json(h);
    nowMs += 1000.0 / 60.0;
    ttp_audio_frame(nowMs);
    return hear();
  };

  ttp_audio_bind(wet);
  check(hear().rain == 1, "binding a wet race starts the bed before its first frame");
  ttp_session_start(wet, 3);
  int wetFrames = 0, rainFrames = 0, carVoices = 0;
  double level = 0;
  for (int f = 0; f < 300; f++, wetFrames++) {   // the countdown, then the race
    const Heard h = step(wet);
    if (h.rain) { rainFrames++; level = h.level; }
    carVoices += h.voices - h.rain;
  }
  check(rainFrames == wetFrames, "the storm rains on every frame of its race, the grid included ("
        + std::to_string(rainFrames) + " of " + std::to_string(wetFrames) + ")");
  check(level > 0 && level <= 1, "at a level the device can play");
  check(carVoices > 0, "with the cars voiced over it");

  ttp_pause(wet);
  ttp_audio_stop_voices();   // the freeze plan's stop-voices
  check(hear().all == 1, "the freeze is one stop-all");
  int paused = 0;
  for (int f = 0; f < 30; f++) paused += step(wet).all;
  check(paused == 0, "a paused race decides nothing (" + std::to_string(paused) + " commands)");
  ttp_resume(wet);
  check(step(wet).rain == 1, "and the rain comes back with the race");

  ttp_audio_bind(dry);
  const Heard bound = hear();
  check(bound.rainStops == 1 && bound.all == 1, "binding a dry race after a wet one stops the bed");
  ttp_session_start(dry, 3);
  int dryRain = 0;
  for (int f = 0; f < 300; f++) dryRain += step(dry).rain;
  check(dryRain == 0, "and a dry sky never rains");

  // Leaving a wet race (dispose-session unbinds) stops the bed with it.
  ttp_audio_bind(wet);
  hear();
  ttp_audio_bind(0);
  check(hear().rainStops == 1, "unbinding a wet race stops the bed");
  ttp_dispose(wet);
  ttp_dispose(dry);
  ttp_audio_stop_voices();
  ttp_audio_drain();
}

// ---------------------------------------------------------------------------
// Part 6: the UI ABI (ttp_ui.h) — the display's screen decisions as C entry
// points.
//
// Same gap, third file over: runtime/ttp_ui.cc is compiled by the emscripten
// module and by this target and by nothing else, so without this the desktop
// and tvOS legs would never see a line of the marshalling a native shell is
// going to consume.
//
// It replays ui-corpus.jsonl — the SAME JS-recorded fixture ui_check.cc holds
// the RULES to — through the C boundary instead of through C++ objects. The
// driver is much shorter than ui_check's for one reason worth stating: the ABI
// speaks JSON, and the corpus is JSON, so a step's recorded `in` goes across
// almost untouched and the recorded `out` is diffed against what comes back.
// There is no second transcription of the corpus's shapes here, which is what
// keeps this from becoming a copy of ui_check that can drift from it.
//
// The two things the boundary can break that the library cannot are exactly
// what this catches: a key spelled differently on the way out (the corpus
// records every one), and an id crossing as the wrong JSON type (`3` vs `"3"` —
// the corpus's bots are strings and its seats are numbers).
//
// Not every op still has a way in. The roster projection, race flow, the pause
// arbitration and the standings board are handle walks now, so their JSON
// spellings are gone; those steps are SKIPPED and counted, and the count is
// printed so a skip set quietly swallowing the corpus cannot read as a pass.
// Two arms survive by being driven FROM the recording rather than compared
// against it — the seat grid off the recorded seats, the results overlay off
// the recorded board — which is legitimate: both are pure functions of a frozen
// JS answer, and holding them to one is the strongest input available.
// ---------------------------------------------------------------------------

// gen-ui-corpus.mjs's synthetic world is READ OUT OF THE CORPUS HEADER, not
// transcribed here. It arrives in exactly ttp_ui_configure's shape (the
// generator writes cups/catalog/maxPlayers/carCount verbatim into line 1), so
// the ABI is configured by handing the header's `world` straight back across
// the boundary — which also makes the configure export's own contract part of
// what this replay proves. Two C++ replayers used to carry a copy of that world
// and a count guard to catch it going stale; ui_check.cc reads the header too
// now, and nothing downstream of the generator transcribes anything. See
// tests/fixtures/traces/README.md, "A corpus carries its own world".
double UI_INTERMISSION_MS = 0;

// A parsed ABI answer, or a typed hole that will diff loudly.
// A `world` off a corpus header, checked before it is handed to a configure
// export. The type test alone is not enough: ttp_ui_configure treats "neither
// cups nor catalog" as "install the SHIPPED catalogue" and returns 1, so a
// hollow world configures CLEANLY and then diffs a hundred steps later against
// a catalogue nobody asked for. Refuse it where the cause is still visible.
const Value* corpusWorld(const Value& header, const char* what,
                         std::initializer_list<const char*> lists) {
  const Value* w = header.find("world");
  if (!json::is_obj(w)) {
    fail(std::string(what) + " corpus header carries no `world` object");
    return nullptr;
  }
  for (const char* k : lists) {
    const Value* v = w->find(k);
    if (!json::is_arr(v) || v->arr.empty()) {
      fail(std::string(what) + " corpus header's `world` has no " + k +
           " — configuring from it would silently install a different world");
      return nullptr;
    }
  }
  return w;
}

Value uiJson(const char* text) {
  if (!text) return Value::Null();
  bool ok = false;
  Value v = json::parse(text, &ok);
  return ok ? v : Value::Str(std::string("<unparseable> ") + text);
}
// The subset of a step's `in` that an export takes, re-emitted as a JSON string.
// Passing the whole object through would work too (every reader ignores keys it
// does not name), but naming the fields is what makes a renamed input visible.
std::string uiArg(const Value& v) { return canonical_stringify(v); }
Value uiField(const Value& in, const char* k) {
  const Value* v = in.find(k);
  return v ? *v : Value::Null();
}

// The shell state the corpus threads. Only what the ABI's own arguments need:
// the current screen name and the reconnect cards that actually landed. The
// per-race item map went with the ITEM-push arms below — the rule reads a live
// session now, which a scripted car list cannot stand in for.
struct UiShell {
  std::string screen;      // "" = no board yet, which reads as the root
  std::vector<Value> shown;

  void reset(const Value* s) {
    screen = (s && s->type == Value::STR) ? s->str : std::string();
    shown.clear();
  }
  std::string shownArg() const {
    Value a = Value::Arr();
    for (const Value& v : shown) a.push(v);
    return canonical_stringify(a);
  }
};

// One step through the C exports, answering in the corpus's `out` shape — or
// UNDEF for an op whose JSON-taking export is gone, which the caller counts and
// reports. `want` is the recorded answer, read by the one arm that is driven
// FROM the recording rather than compared against it (see "board").
Value uiStep(UiShell& st, const std::string& op, const Value& in, const Value& want) {
  Value out = Value::Obj();

  if (op == "show") {
    const Value* to = in.find("to");
    const std::string next = (to && to->type == Value::STR) ? to->str : std::string();
    const int step = ttp_ui_screen_step(st.screen.c_str(), next.c_str());
    st.screen = next;
    out.set("step", Value::Num(step));
    out.set("nav", Value::Str(step > 0 ? "push" : step < 0 ? "pop" : "none"));
    return out;
  }
  if (op == "back") {
    out.set("effect", Value::Str(ttp_ui_back_effect(
        st.screen.c_str(), json::truthy(in.find("paused")) ? 1 : 0,
        json::truthy(in.find("raceEnded")) ? 1 : 0)));
    return out;
  }
  if (op == "roster") {
    // roster_seats / all_racers_ready / connected_players took a roster ARRAY;
    // all three read the live room now, so there is no JSON path to drive them
    // down. The seat GRID survives and still takes the seats array, so the
    // recorded seats feed it — a frozen JS seat list is a legitimate input.
    const Value* seats = want.find("seats");
    if (!seats) return Value();
    out.set("grid", uiJson(ttp_ui_seat_grid_json(canonical_stringify(*seats).c_str())));
    return out;
  }
  if (op == "pick") {
    Value pick = Value::Obj();
    pick.set("mode", uiField(in, "mode"));
    pick.set("cupId", uiField(in, "cupId"));
    pick.set("trackId", uiField(in, "trackId"));
    pick.set("randomRaces", uiField(in, "randomRaces"));
    const std::string arg = uiArg(pick);
    out.set("slot", uiJson(ttp_ui_cup_slot_json(arg.c_str())));
    return out;
  }
  if (op == "reconnect") {
    const Value* seatsV = in.find("seats");
    Value seatIds = Value::Arr();
    if (seatsV && seatsV->type == Value::ARR) {
      for (const Value& s : seatsV->arr) seatIds.push(uiField(s, "peerIndex"));
    }
    const std::string shownArg = st.shownArg();
    const std::string seatsArg = canonical_stringify(seatIds);
    const Value d = uiJson(ttp_ui_reconnect_diff_json(shownArg.c_str(), seatsArg.c_str()));
    const Value* remove = d.find("remove");
    const Value* add = d.find("add");
    const Value* land = in.find("land");
    const auto landed = [&land](const Value& id) {
      if (!land || land->type != Value::ARR) return true;
      for (const Value& e : land->arr) if (canonical_stringify(e) == canonical_stringify(id)) return true;
      return false;
    };
    std::vector<Value> kept;
    for (const Value& id : st.shown) {
      bool gone = false;
      if (remove && remove->type == Value::ARR) {
        for (const Value& r : remove->arr) if (canonical_stringify(r) == canonical_stringify(id)) { gone = true; break; }
      }
      if (!gone) kept.push_back(id);
    }
    st.shown = kept;
    Value addIds = Value::Arr();
    if (add && add->type == Value::ARR) {
      for (const Value& i : add->arr) {
        const size_t n = (size_t) i.num;
        const Value id = n < seatIds.arr.size() ? seatIds.arr[n] : Value::Str("<out of range>");
        addIds.push(id);
        if (landed(id)) st.shown.push_back(id);
      }
    }
    out.set("remove", remove ? *remove : Value::Null());
    out.set("add", addIds);
    return out;
  }
  if (op == "hud" || op == "clearItems" || op == "welcomeItem") {
    // `rows` was always hudRows, which ttp_display_hud answers off a LIVE
    // session. The ITEM pushes joined it: item_pushes / welcome_item became
    // *_live twins over a session handle, and a scripted car list cannot stand
    // in for a live race. ui_check keeps replaying this corpus against
    // ui::itemPushes / ui::welcomeItem themselves; the twins' GATHER is held to
    // those same rules over a live session in uiLiveTwinsMatchJsonPaths.
    return Value();
  }
  if (op == "flow" || op == "autopause" || op == "freeze") {
    // race_flow / auto_pause / the three freeze predicates were all replaced by
    // handle walks (ttp_ui_race_flow_live_json, ttp_race_auto_pause_live_json,
    // ttp_ui_freeze_plan_json), so their rules no longer take plain data at the
    // boundary. ui_check keeps replaying this corpus against the rules
    // themselves; the walks are gated by composition, not by replay.
    return Value();
  }
  if (op == "board") {
    // The board is gathered off live handles now — no JSON twin, so its gather
    // is gated in uiLiveTwinsMatchJsonPaths instead. What still replays is the
    // OVERLAY, driven from the board bytes the corpus RECORDED: resultsView is
    // a pure function of a board, and a frozen JS board is exactly the input it
    // should be held to.
    const Value* wire = want.find("wire");
    if (!wire || wire->type != Value::STR) return Value();
    const Value* over = in.find("over");
    out.set("view", (over && over->type == Value::BOOL && over->b)
                        ? uiJson(ttp_ui_results_view_json(wire->str.c_str(), UI_INTERMISSION_MS))
                        : Value::Null());
    return out;
  }
  if (op == "intermission") {
    out.set("secs", Value::Num(ttp_ui_intermission_secs(json::num_field(in, "deadlineMs"),
                                                        json::num_field(in, "nowMs"))));
    return out;
  }
  fail("unknown ui-corpus op '" + op + "'");
  return out;
}

// The catalogue fallback and its getter — the ABI half of "a shell configures
// nothing and gets the shipped game". The DATA is checked in
// tests/ui-model.test.js, which is the one place that can see both
// shared/tracks.js and the wasm; what is checked here is the wiring, on every
// leg: that omitting the lists installs a world rather than an empty one, that
// giving them still overrides, and that the getter ignores the override.
void uiShippedCatalogue() {
  check(ttp_ui_configure("{\"maxPlayers\":4,\"carCount\":6}") == 1,
        "configure with no lists is accepted");
  const std::string shipped = ttp_ui_catalogue_json();
  bool ok = false;
  const Value cat = json::parse(shipped.c_str(), &ok);
  check(ok && cat.type == Value::OBJ, "the catalogue getter answers an object");
  const Value* cups = cat.find("cups");
  const Value* list = cat.find("catalog");
  check(cups && cups->type == Value::ARR && !cups->arr.empty(),
        "omitting the lists installs the SHIPPED cups, not an empty world");
  check(list && list->type == Value::ARR && !list->arr.empty(),
        "…and the shipped catalogue with them");
  if (cups && list && !cups->arr.empty() && !list->arr.empty()) {
    // Every catalogue entry names a cup and carries that cup's difficulty: the
    // getter's whole job is that a shell never resolves either itself.
    size_t inCups = 0;
    for (const Value& c : cups->arr) {
      const Value* t = c.find("tracks");
      if (t && t->type == Value::ARR) inCups += t->arr.size();
    }
    check(inCups == list->arr.size(), "the catalogue is exactly the cups, flattened");
    bool everyEntryResolved = true;
    for (const Value& e : list->arr) {
      const Value* cup = e.find("cup");
      const Value* diff = e.find("cupDifficulty");
      const Value* name = e.find("name");
      if (!cup || cup->type != Value::STR || !diff || diff->type != Value::NUM ||
          !name || name->type != Value::STR || name->str.empty()) {
        everyEntryResolved = false;
      }
    }
    check(everyEntryResolved, "every entry carries a name, its cup and that cup's difficulty");
  }

  // The override still overrides — and the getter still answers SHIPPED, so a
  // synthetic conformance world can never reach a picker through it. Any
  // override does; this one is written here rather than borrowed from the ui
  // corpus because nothing is being replayed, so it is not a world that has to
  // match a recording.
  check(ttp_ui_configure("{\"maxPlayers\":2,\"carCount\":2,"
                         "\"cups\":[{\"id\":\"c\",\"name\":\"C\",\"tracks\":[\"t\"]}],"
                         "\"catalog\":[{\"id\":\"t\",\"name\":\"T\",\"cup\":\"c\","
                         "\"cupDifficulty\":1}]}") == 1,
        "the synthetic world still overrides");
  check(std::string(ttp_ui_catalogue_json()) == shipped,
        "the getter ignores whatever was configured");
}

// The progression exports and the catalogue's stamping over them. The RULES
// (star thresholds, the 'rooftop' lock, the tolerant parse) are pinned by
// progression_check; what is gated here is agreement — the marshalled answers
// must be byte-for-byte what the same libttp-runtime functions compose to over
// the same record, so the stamping can never grow a private spelling.
void uiProgression() {
  namespace prog = ttp::rt::progression;
  // A corrupt save loads a fresh couch, and the read-back is canonical.
  check(ttp_ui_progress_load("not json at all", 0) == 1, "a corrupt save still loads");
  check(std::string(ttp_ui_progress_json()) == "{\"cups\":{},\"v\":1}",
        "…as the empty record, canonically spelled");

  const char* blob = "{\"v\":1,\"cups\":{\"beach\":{\"best\":1},\"snow\":{\"best\":4},"
                     "\"backyard\":{\"best\":7},\"tour\":{\"best\":3}}}";
  check(ttp_ui_progress_load(blob, 0) == 1, "a real record loads");
  bool ok = false;
  const prog::Record rec = prog::parse(json::parse(blob, &ok));
  check(ok && std::string(ttp_ui_progress_json()) ==
                  canonical_stringify(prog::serialize(rec)),
        "the read-back is the record, canonically re-serialized");

  // The catalogue rows agree with the functions composed directly.
  const Value cat = json::parse_or(ttp_ui_catalogue_json(), Value::Obj());
  const Value* cups = cat.find("cups");
  std::vector<std::string> ids;
  if (cups && cups->type == Value::ARR)
    for (const Value& c : cups->arr) ids.push_back(json::str_field(c, "id"));
  bool rowsAgree = cups && cups->type == Value::ARR && !ids.empty();
  bool sawLocked = false;
  if (rowsAgree) {
    for (const Value& c : cups->arr) {
      const std::string id = json::str_field(c, "id");
      if (json::num_field(c, "stars") != prog::stars(rec.bestOf(id))) rowsAgree = false;
      const bool locked = !prog::unlocked(rec, id, ids);
      if (json::truthy(c.find("locked")) != locked) rowsAgree = false;
      if (locked) {
        sawLocked = true;
        if (json::num_field(c, "unlockDone") != prog::unlockDone(rec, id, ids) ||
            json::num_field(c, "unlockNeed") != prog::unlockNeed(id))
          rowsAgree = false;
      } else if (c.has("unlockDone") || c.has("unlockNeed")) {
        rowsAgree = false;   // the keys exist only while locked
      }
    }
  }
  check(rowsAgree, "every cup row's stars/locked/unlock progress is the composed answer");
  check(sawLocked, "premise: this record leaves a cup locked (5 of 6 stars)");
  const Value* stars = cat.find("stars");
  check(stars && json::num_field(*stars, "earned") == prog::starsEarned(rec, ids) &&
            json::num_field(*stars, "total") == prog::starsTotal(ids),
        "the catalogue's star total is the composed answer");
  // The tour earns no badge, but a save carrying its old "tour" row (the blob
  // above) must still round-trip: parse keeps unknown ids, the catalogue just
  // derives nothing from them.
  check(!cat.has("tour"), "the tour has no star badge on the catalogue");

  // The dev override unlocks without touching the record.
  check(ttp_ui_progress_load(blob, 1) == 1, "unlockAll loads");
  const Value cat2 = json::parse_or(ttp_ui_catalogue_json(), Value::Obj());
  bool anyLocked = false;
  if (const Value* c2 = cat2.find("cups"))
    if (c2->type == Value::ARR)
      for (const Value& c : c2->arr) anyLocked = anyLocked || json::truthy(c.find("locked"));
  check(!anyLocked, "unlockAll leaves nothing locked");
  check(std::string(ttp_ui_progress_json()) == canonical_stringify(prog::serialize(rec)),
        "…and the record itself is untouched");

  // The platform paywall: the first two cups stay open, every later one locks
  // as `paid` (with no star progress to show), and unlockAll still wins.
  ttp_ui_progress_load(nullptr, 0);
  check(ttp_ui_set_free_cups(2) == 1, "the paywall sets");
  {
    const Value paidCat = json::parse_or(ttp_ui_catalogue_json(), Value::Obj());
    auto cup = [&](const char* id) -> const Value* {
      if (const Value* cs = paidCat.find("cups"))
        for (const Value& c : cs->arr) if (const Value* i = c.find("id")) if (i->str == id) return &c;
      return nullptr;
    };
    const Value* snow = cup("snow");
    const Value* backyard = cup("backyard");
    const Value* rooftop = cup("rooftop");
    check(snow && !json::truthy(snow->find("locked")) && !snow->has("paid"), "the second cup stays free");
    check(backyard && json::truthy(backyard->find("locked")) && json::truthy(backyard->find("paid"))
              && !backyard->has("unlockNeed"),
          "a later cup locks as paid, with no star progress");
    check(rooftop && json::truthy(rooftop->find("paid")), "the Playroom is paid before its stars count");
    check(!ttp_progress_cup_unlocked("canyon") && ttp_progress_cup_unlocked("beach"),
          "every walk sees the same lock");
    check(json::truthy(paidCat.find("tourPaid")) && !ttp_progress_tour_unlocked(),
          "the World Tour is paid behind the paywall");
  }
  ttp_ui_progress_load(nullptr, 1);
  check(ttp_progress_cup_unlocked("canyon"), "unlockAll opens a paid cup too");
  ttp_ui_set_free_cups(0);
  check(!json::parse_or(ttp_ui_catalogue_json(), Value::Obj()).has("tourPaid"),
        "without a paywall the catalogue carries no tourPaid");
  ttp_ui_progress_load(nullptr, 0);   // leave a fresh couch for later cases
}

void uiCorpusThroughAbi(const char* path) {
  std::ifstream in(path);
  if (!in) { fail(std::string("cannot open ") + path); return; }

  UiShell st;
  std::string line, scenario;
  int steps = 0, skipped = 0;
  bool header = false;
  while (std::getline(in, line)) {
    if (line.empty()) continue;
    Value root;
    std::string err;
    if (!read_line(line, root, &err)) { fail("ui corpus parse: " + err); return; }
    const Value* kind = root.find("case");
    if (!kind) {
      if (header) continue;
      header = true;
      // The world the generator recorded against, handed straight to the ABI.
      const Value* world = corpusWorld(root, "ui", {"cups", "catalog"});
      if (!world) return;
      const Value* ims = world->find("intermissionMs");
      UI_INTERMISSION_MS = (ims && ims->type == Value::NUM) ? ims->num : 0;
      check(ttp_ui_configure(canonical_stringify(*world).c_str()) == 1,
            "the corpus's own catalogue configured through ttp_ui_configure");
      continue;
    }
    if (kind->str == "scenario") {
      const Value* nm = root.find("name");
      scenario = nm && nm->type == Value::STR ? nm->str : "?";
      st.reset(root.find("screen"));
      continue;
    }
    if (kind->str != "step") continue;
    const Value* opV = root.find("op");
    const Value* wantOut = root.find("out");
    if (!opV || opV->type != Value::STR || !wantOut) { fail("malformed ui step"); return; }
    const Value empty = Value::Obj();
    const Value* inV = root.find("in");
    const Value got = uiStep(st, opV->str, inV && inV->type == Value::OBJ ? *inV : empty, *wantOut);
    if (got.type == Value::UNDEF) { skipped++; continue; }
    steps++;
    // Only the keys this driver answers: `rows` is a live-session readback and
    // is checked by hud_check / ui_check, not here.
    for (const auto& kv : got.obj) {
      const Value* want = wantOut->find(kv.first);
      if (!want) { fail("ui " + scenario + ": corpus has no " + kv.first); continue; }
      const Diff d = diff_val(*want, kv.second, kv.first);
      check(!d.differ, "ui " + opV->str + " " + scenario + " step " + std::to_string(steps) +
                       ": " + d.path + " expected " + d.expected + " got " + d.actual);
    }
  }
  check(header && steps > 0, "ui corpus replayed through the ABI (" + std::to_string(steps) + " steps)");
  // Printed rather than silent: a skip count that quietly grows to swallow the
  // whole corpus reads exactly like a passing run from the assertion total.
  std::printf("  ui corpus through the ui ABI: %d steps (%d ops with no JSON spelling left)\n",
              steps, skipped);
}


}  // namespace

// ---------------------------------------------------------------------------
// The handle-taking gathers against the rules they gather for.
//
// NO CORPUS COVERS THIS, and that is exactly why it is here. Every frozen
// fixture in the tree feeds a layer plain data and reads its answer back, so it
// gates the RULES; ttp_net_lobby_frame and ttp_ui_roster_seats_room_json add no
// rule at all — they GATHER, in C++, what a shell used to gather in JS and hand
// back. The only thing that can be wrong with them is the gathering, so the
// statement of what "right" means is that each equals its rule composed over
// the state the room ABI still hands out.
//
// Assert the equivalence, not the bytes: the expected value is computed in the
// same run by composing the C++ RULES the walk calls, so this stays true when
// the snapshot's shape changes and can never become a second, stale copy of the
// wire format.
// The relay's region (from `created`) rides the frame beside a results board,
// and only there; a closed room forgets it.
void regionRidesTheBoard() {
  const int room = ttp_room_create("{}");
  if (room <= 0) { fail("region: ttp_room_create returned no handle"); return; }
  ttp_net_on_protocol_json(room, 0, "created", "{\"room\":\"ABCD\",\"region\":\"fra\"}", 0);
  ttp_room_events_json(room);
  const auto region = [&]() {
    const Value frame = parseOrNull(ttp_net_lobby_frame(room, 0, "{}"), "region frame");
    const Value data = at(frame, "data");  // at() returns a copy: keep it alive
    const Value* r = data.find("region");
    return r ? canonical_stringify(*r) : std::string("absent");
  };
  check(region() == "absent", "region: no board out, no region on the snapshot");
  ttp_room_store_board(room, parseOrNull("{\"over\":true,\"order\":[]}", "region board"));
  check(region() == "\"fra\"", "region: a board out carries the relay's region");
  ttp_net_on_close_json(room, 1, 0, 0, 0, 0);
  ttp_net_on_protocol_json(room, 0, "created", "{\"room\":\"EFGH\"}", 0);
  ttp_room_events_json(room);
  ttp_room_store_board(room, parseOrNull("{\"over\":true,\"order\":[]}", "region board"));
  check(region() == "absent", "region: a closed room forgets its region");
  ttp_room_dispose(room);
}

void handlePathsMatchJsonPaths() {
  const int room = ttp_room_create("{}");
  RoomFlow* flow = ttp_room_flow(room);
  if (room <= 0 || !flow) { fail("lobby-frame: ttp_room_create returned no handle"); return; }
  ttp_net_on_protocol_json(room, 0, "created", "{\"room\":\"FRAM\"}", 0);

  const char* kChooser = "{\"cars\":[{\"id\":\"dash\"}],\"colors\":[\"#f00\",\"#0f0\"],"
                         "\"tracks\":[{\"id\":\"tidepool\",\"name\":\"Tidepool\"}]}";
  ttp_net_configure(kChooser);
  // The same object the ABI now holds internally. lobby_snapshot keeps it
  // OPAQUE, so re-parsing the configured text is the whole of the copy.
  const Value chooser = parseOrNull(kChooser, "chooser");

  // Three seats: one that will hold a car, one that will not (a late joiner),
  // and one dropped — so `inRace`, `connected` and the host election all carry
  // something the comparison could catch.
  ttp_room_add_player(room, "1", "{\"name\":\"Ada\",\"colorIndex\":0,\"carIndex\":2,\"ready\":true}");
  ttp_room_add_player(room, "2", "{\"name\":\"Bo\",\"colorIndex\":1,\"carIndex\":null,\"ready\":false}");
  ttp_room_add_player(room, "3", "{\"name\":\"Cy\",\"colorIndex\":1,\"ready\":false}");
  flow->markDisconnected(PeerId::Num(3));

  const int sess = ttp_session_begin("tidepool", 7u, 3, nullptr);
  if (sess <= 0) { fail("lobby-frame: ttp_session_begin returned no handle"); return; }
  ttp_add_human(sess, "1", nullptr);
  ttp_add_human(sess, "3", nullptr);   // a dropped seat still holds its car

  // The shell hands over only the two LATCHES; the pick and the standings board
  // both ride the room handle (staged here exactly as the walks would store
  // them). The dead `standings` key is passed on purpose — a shell that still
  // sends one must not be able to put a board on the wire.
  const char* kFields =
      "{\"paused\":false,\"soundOn\":false,\"standings\":{\"over\":true,\"order\":[]}}";
  const char* kPick =
      "{\"mode\":\"cup\",\"cupId\":\"beach\",\"randomRaces\":0,"
      "\"trackId\":\"tidepool\",\"hasBag\":false}";
  const char* kBoard = "{\"hostPeerIndex\":1,\"order\":[],\"over\":true,\"total\":0}";
  ttp_room_store_pick(room, parseOrNull(kPick, "staged pick"));
  ttp_room_store_board(room, parseOrNull(kBoard, "staged board"));

  // The old path, spelled out: the pick plus the four room keys the shell used
  // to gather, each through the ABI call it used to make — and then the two
  // RULES the walk folds together, called directly. session::lobby_snapshot is
  // the frozen, corpus-pinned composer; encode_set_state is the framer. The
  // walk may not be anything other than their composition.
  const auto twoCallFrame = [&](int r, int s) {
    Value input = parseOrNull(kFields, "lobby-frame fields");
    const Value pick = parseOrNull(kPick, "lobby-frame pick");
    for (const char* k : {"mode", "cupId", "randomRaces", "trackId"})
      input.set(k, *pick.find(k));
    // The board is the ROOM's too now — the shell's `standings` key is dead, so
    // the expected side composes over the slot exactly as the frame does.
    input.set("standings", ttp_room_board_value(r));
    Value roster = parseOrNull(ttp_room_list_json(r), "room list");
    Value inRace = Value::Arr();
    for (const Value& seat : roster.arr) {
      const std::string id = canonical_stringify(*seat.find("peerIndex"));
      inRace.push(Value::Bool(ttp_has_car(s, id.c_str()) != 0));
    }
    input.set("roster", roster);
    input.set("inRace", inRace);
    input.set("hostPeerIndex", parseOrNull(ttp_room_host_json(r), "room host"));
    input.set("roomState", Value::Str(ttp_room_state(r)));
    input.set("chooserRev", Value::Num(ns::chooser_rev(chooser)));
    input.set("rtcGrace", Value::Bool(true));
    const std::string snapshot = canonical_stringify(ns::lobby_snapshot(input, chooser));
    return std::string(ttp_framing_encode_set_state(snapshot.c_str()));
  };

  const auto sameFrame = [&](int r, int s, const char* where) {
    const std::string want = twoCallFrame(r, s);
    const std::string got = ttp_net_lobby_frame(r, s, kFields);
    check(got == want, std::string("ttp_net_lobby_frame == snapshot+encode (") + where + ")");
  };

  // The seat projection, off the roster the room ABI hands out, against the
  // rule the walk calls. Field for field rather than byte for byte: the encoder
  // has no JSON twin left, and a writer spelled here would be the stale second
  // copy the charter above forbids.
  const auto sameSeats = [&](int r, const char* host, const char* where) {
    const std::vector<ui::Seat> want =
        ui::rosterSeats(rosterEntriesOf(parseOrNull(ttp_room_list_json(r), "room list")),
                        parse_scalar_id(host));
    const Value got = parseOrNull(ttp_ui_roster_seats_room_json(r, host), "roster seats");
    const std::string at_ = std::string("ttp_ui_roster_seats_room_json == ui::rosterSeats (") +
                            where + ")";
    if (got.arr.size() != want.size()) { fail(at_ + ": " + std::to_string(got.arr.size()) +
                                              " seats, rule says " + std::to_string(want.size()));
                                         checks++; return; }
    bool ok = true;
    for (size_t i = 0; i < want.size(); i++) {
      const Value& g = got.arr[i];
      ok = ok && json::str_field(g, "name") == want[i].name &&
           json::num_field(g, "colorIndex") == want[i].colorIndex &&
           canonical_stringify(at(g, "carIndex")) ==
               canonical_stringify(optVal(want[i].carIndex)) &&
           json::truthy(g.find("connected")) == want[i].connected &&
           json::truthy(g.find("host")) == want[i].host &&
           json::truthy(g.find("ready")) == want[i].ready;
    }
    check(ok, at_);
  };

  sameFrame(room, sess, "lobby, a live race");
  {
    // …and the board on the wire is the ROOM's slot, never the caller's key.
    const Value frame = parseOrNull(ttp_net_lobby_frame(room, sess, kFields), "frame");
    check(canonical_stringify(at(at(frame, "data"), "standings")) ==
              canonical_stringify(parseOrNull(kBoard, "staged board")),
          "the frame carries the room-retained board, not the caller's `standings`");
  }
  sameSeats(room, "1", "lobby, host 1");
  sameSeats(room, "null", "lobby, no host");

  // Phase matters: `tracks` rides the LOBBY snapshot only, and the frame has to
  // pick that up from the room rather than from an argument.
  ttp_room_transition_to(room, "countdown");
  sameFrame(room, sess, "countdown, tracks gated out");
  ttp_room_transition_to(room, "playing");
  sameFrame(room, sess, "playing");
  sameSeats(room, "1", "playing");

  // NO SESSION is the lobby's own case, and the one an inRace default could get
  // wrong in a direction nothing else would notice: every seat answers false.
  sameFrame(room, 0, "no session");
  {
    Value frame = parseOrNull(ttp_net_lobby_frame(room, 0, kFields), "frame, no session");
    const Value* players = frame.find("data") ? frame.find("data")->find("players") : nullptr;
    bool anyInRace = false;
    if (players && players->type == Value::ARR) {
      for (const Value& p : players->arr) anyInRace = anyInRace || json::truthy(p.find("inRace"));
    }
    check(players && players->type == Value::ARR && !anyInRace,
          "no session: every seat's inRace is false");
  }
  {
    // THE FRAME-RATE CHOICE is composed off the render-scale controller, not
    // supplied: absent while the display holds the anchor (nothing here has
    // polled it), present with the host's choice once it is on.
    const auto rate = [&]() {
      const Value frame = parseOrNull(ttp_net_lobby_frame(room, 0, kFields), "frame, rate");
      const Value* data = frame.find("data");
      const Value* r = data ? data->find("frameRate") : nullptr;
      return r ? canonical_stringify(*r) : std::string("absent");
    };
    check(rate() == "absent", "frameRate: absent on a display that holds the anchor");
    ttp::rt::renderScale().setHalfRate(true);
    check(rate() == "{\"fullHz\":60,\"half\":true,\"halfHz\":30}",
          "frameRate: present, with the host's choice and the panel's two rates");
    ttp::rt::renderScale().setHalfRate(false);
    check(rate() == "absent", "frameRate: switched back on a display never offered it, it hides again");

    // THE OFFER TURNS ON WITH NO ROOM EVENT, so the liveness tick publishes
    // until a frame has carried it, and then stops.
    const int q = ttp_room_create("{\"liveness\":{\"graceMs\":1500}}");
    ttp_net_restore_room(q, "ROOM", "");
    ttp_net_on_protocol_json(q, 0, "created", "{\"room\":\"ROOM\",\"instance\":\"m-1\"}", 0);
    const auto publishes = [&](double nowMs) {
      const Value w = parseOrNull(ttp_net_liveness_json(q, 0, nowMs), "liveness, rate");
      for (const Value& e : at(w, "effects").arr)
        if (json::str_field(e, "op") == "publish") return true;
      return false;
    };
    ttp_net_lobby_frame(q, 0, kFields);
    check(!publishes(1000), "frameRate: no offer, no publish");
    ttp::rt::renderScale().setHalfRate(true);
    check(publishes(2000), "frameRate: the offer appearing publishes");
    ttp_net_lobby_frame(q, 0, kFields);
    check(!publishes(3000), "frameRate: …once, until it changes again");
    ttp::rt::renderScale().setHalfRate(false);
    check(publishes(4000), "frameRate: the offer going publishes too");
    ttp_net_lobby_frame(q, 0, kFields);
    ttp_room_dispose(q);
  }

  // A roster that MOVES under both spellings — the gathering reads it live, so a
  // stale read would show up here and nowhere else.
  flow->removePlayer(PeerId::Num(2));
  sameFrame(room, sess, "after a seat leaves");
  sameSeats(room, "1", "after a seat leaves");

  // Unknown handles: an empty room, not a crash and not a stale answer.
  sameSeats(0, "null", "unknown room handle");
  check(std::strcmp(ttp_ui_roster_seats_room_json(0, "null"), "[]") == 0,
        "ttp_ui_roster_seats_room_json on handle 0 is []");
  check(std::strcmp(ttp_net_lobby_frame(0, 0, kFields), "") == 0,
        "unknown room handle: nothing to publish");

  ttp_dispose(sess);
  // A DISPOSED session must read as no race, not as the race it used to be.
  sameFrame(room, sess, "disposed session");
  ttp_room_dispose(room);
}

// ---------------------------------------------------------------------------
// The ui LIVE twins (ttp_ui.h's *_live_json) against the rules they gather for.
// Same charter as handlePathsMatchJsonPaths: a twin adds no rule — it GATHERS
// the input the shell used to assemble (main.js's raceRoleSets / seriesInfo /
// standingsPayload, transcribed below call for call) — so the statement of
// correctness is that each answer is its rule's output over that assembly, in
// the same run.
//
// Race flow is compared byte for byte: two values, no encoder restated. The
// chip and the board are compared FIELD for field, because their encoders lost
// their JSON twins and a writer spelled here would be the stale second copy of
// the wire format. The one byte comparison left inside the board is the one
// that matters most — its nested chip must BE the chip export's answer, which
// is the nesting a shell composing the two by hand got wrong.
// ---------------------------------------------------------------------------
// The chip's input off the ONE state read, spelled as ttp_ui.cc spells it off
// the series object. This is the gather the twin performs; running the rule
// over it is what says the twin gathered the right things.
ui::SeriesInput seriesInputOfState(const Value& state, double autoAdvanceMs) {
  const Value cup = at(state, "cup");
  ui::SeriesInput si;
  si.cupId = ui::OptStr::Of(json::str_field(cup, "id"));
  si.cupName = ui::OptStr::Of(json::str_field(cup, "name"));
  si.endless = json::truthy(state.find("endless"));
  si.raceIndex = json::num_field(state, "raceIndex");
  si.raceCount = ui::OptNum::Of(json::num_field(state, "raceCount"));
  si.finished = json::truthy(state.find("finished"));
  si.nextTrackId = json::opt_str<ui::OptStr>(state.find("nextTrack"));
  si.autoAdvanceMs = autoAdvanceMs;
  return si;
}

// The chip, field for field. Not byte for byte: seriesInfo's encoder has no
// JSON twin left, so a writer spelled here would be the stale second copy of
// the wire format the charter forbids. Every field the rule answers is checked.
void sameSeriesInfo(const Value& got, const ui::SeriesInfo& want, const std::string& where) {
  const auto same = [&](const char* key, const Value& expected) {
    check(canonical_stringify(at(got, key)) == canonical_stringify(expected),
          where + ": " + key + " expected " + canonical_stringify(expected) + ", got " +
              canonical_stringify(at(got, key)));
  };
  same("cupId", optVal(want.cupId));
  same("cupName", optVal(want.cupName));
  same("endless", Value::Bool(want.endless));
  same("raceIndex", Value::Num(want.raceIndex));
  same("raceCount", optVal(want.raceCount));
  same("nextTrackId", optVal(want.nextTrackId));
  same("nextTrackName", optVal(want.nextTrackName));
  same("final", Value::Bool(want.isFinal));   // `isFinal` in C++, `final` on the wire
  same("autoAdvanceMs", Value::Num(want.autoAdvanceMs));
}

void uiLiveTwinsMatchJsonPaths() {
  // The chip and the board resolve track NAMES against the configured
  // catalogue, so the composed expectations have to run over the same one.
  // Omitting both lists installs the shipped world, which ui::shippedCatalog()
  // is then the reader for — no second copy either side of the boundary.
  check(ttp_ui_configure("{\"maxPlayers\":4,\"carCount\":12}") == 1,
        "ui twins: the shipped catalogue configured");
  const std::vector<ui::CatalogEntry> catalog = ui::shippedCatalog();

  const int room = ttp_room_create("{}");
  RoomFlow* flow = ttp_room_flow(room);
  if (room <= 0 || !flow) { fail("ui-twins: ttp_room_create returned no handle"); return; }
  // Ada races and stays; Bo waits (late joiner); Cy races but dropped.
  ttp_room_add_player(room, "1", "{\"name\":\"Ada\",\"colorIndex\":0,\"carIndex\":2,\"ready\":true}");
  ttp_room_add_player(room, "2", "{\"name\":\"Bo\",\"colorIndex\":1,\"carIndex\":null,\"ready\":false}");
  ttp_room_add_player(room, "3", "{\"name\":\"Cy\",\"colorIndex\":3,\"ready\":true}");
  flow->markDisconnected(PeerId::Num(3));

  const int sess = ttp_session_begin("tidepool", 7u, 3, nullptr);
  if (sess <= 0) { fail("ui-twins: ttp_session_begin returned no handle"); return; }
  ttp_add_human(sess, "1", nullptr);
  ttp_add_human(sess, "3", nullptr);
  ttp_add_bot(sess, "\"ai-0\"", 1.0, 0.0, 1u, nullptr);
  ttp_add_bot(sess, "\"ai-1\"", 0.9, 0.2, 2u, nullptr);

  // ---- race flow: the role sets main.js gathered, then the rule -------------
  // Byte for byte here, because the answer is one value and no encoder is
  // being restated: {"allDone":bool}, canonically spelled.
  const auto wantRaceFlow = [&](int s, int r) {
    std::vector<ui::Id> carIds;
    ui::IdSet ai, disc, fin;
    const Value ids = parseOrNull(ttp_car_ids_json(s), "car ids");
    RoomFlow* rf = ttp_room_flow(r);
    for (const Value& idV : ids.arr) {
      const ui::Id id = json::id_of<ui::Id>(&idV);
      carIds.push_back(id);
      if (rf && rf->isDisconnected(id)) disc.add(id);
      if (ttp_car_finished(s, canonical_stringify(idV).c_str()) == 1) fin.add(id);
    }
    // main.js kept its own aiCarIds Set; the twin reads the bot registry. The
    // comparison spells the shell's copy literally, exactly as it did.
    ai.add(ui::Id::Str("ai-0"));
    ai.add(ui::Id::Str("ai-1"));
    Value o = Value::Obj();
    o.set("allDone", Value::Bool(ui::humansAllDone(carIds, ai, disc, fin)));
    return canonical_stringify(o);
  };
  const auto sameRaceFlow = [&](const char* where) {
    const std::string want = wantRaceFlow(sess, room);
    const std::string got = ttp_ui_race_flow_live_json(sess, room);
    check(got == want, std::string("ttp_ui_race_flow_live_json == the rule (") + where +
                           ")\n  want " + want + "\n  got  " + got);
  };
  sameRaceFlow("mid-race, one dropped");
  ttp_force_finish(sess, "1", 42.5);
  sameRaceFlow("after a finish");
  // No session: the shell answered its constant without crossing at all.
  check(std::string(ttp_ui_race_flow_live_json(0, room)) == "{\"allDone\":false}",
        "ttp_ui_race_flow_live_json without a session is the no-race constant");

  // ---- the ITEM pushes, off the live race -----------------------------------
  // The shell used to hand the rule a car list, an AI set AND its own outbox
  // map; the twin reads all three off the session and answers only the pushes.
  // Compared FIELD for field: the three-state item (absent / explicit null /
  // string) is the whole contract and a writer spelled here would be the stale
  // second copy of it.
  //
  // THE OUTBOX IS INTERNAL NOW (ttp_session.h's ttp_session_item_outbox), so
  // this gate MIRRORS it instead of scripting it: `outbox` below is applied
  // exactly as the walk applies its own, which puts the STAMPING inside the
  // equivalence — a second call with nothing changed must answer []. The two
  // scripted states that used to be typed here are reached by giving a LIVE
  // car a real item through the sim, which is strictly closer to the game than
  // a hand-written map was.
  //
  // ONE STATE IS NO LONGER REACHABLE AT THIS LEVEL, and that is the whole cost:
  // an outbox row that is ABSENT for a car already told something. Only this
  // ABI writes the map now, and it never writes an absent — so the row cannot
  // exist. ui_check.cc replays it from the frozen ui corpus, which is where the
  // rule's three states have always been pinned; what is gated here is the
  // marshalling and the stamping, and both are.
  const auto itemValOf = [](const Value& o) {
    const Value* v = o.find("item");
    if (!v || v->type == Value::UNDEF) return ui::ItemVal::Absent();
    if (v->type == Value::STR) return ui::ItemVal::Str(v->str);
    return ui::ItemVal::Null();
  };
  ui::LastItems outbox;   // the mirror of the session's own, applied in step
  const auto samePushes = [&](int s, const char* where) {
    std::vector<ui::PushCar> cars;
    for (const Value& c : ttp_session_item_cars(s).arr) {
      ui::PushCar pc;
      pc.id = json::id_of<ui::Id>(c.find("id"));
      pc.item = itemValOf(c);
      pc.finished = json::truthy(c.find("finished"));
      cars.push_back(std::move(pc));
    }
    ui::IdSet ai;
    for (const Value& a : ttp_session_ai_ids(s).arr) ai.add(json::id_of<ui::Id>(&a));
    const std::vector<ui::ItemPush> want = ui::itemPushes(cars, ai, outbox);
    // Applied BEFORE the compare: the mirror tracks what the outbox SHOULD
    // hold, so a failing arm does not cascade into every arm after it.
    for (const ui::ItemPush& p : want) outbox.set(p.id, p.item);

    const Value got = parseOrNull(ttp_ui_item_pushes_live_json(s), "item pushes live");
    const std::string at_ = std::string("ttp_ui_item_pushes_live_json == ui::itemPushes (") +
                            where + ")";
    check(got.arr.size() == want.size(),
          at_ + ": row count, want " + std::to_string(want.size()) + " got " +
              std::to_string(got.arr.size()));
    if (got.arr.size() != want.size()) return;
    bool rows = true;
    for (size_t i = 0; i < want.size(); i++)
      rows = rows && canonical_stringify(at(got.arr[i], "id")) ==
                         canonical_stringify(want[i].id.toValue()) &&
             itemValOf(got.arr[i]) == want[i].item;
    check(rows, at_ + ": every id and its three-state item");
  };
  // Staging a held item is a Game call (ttp/game.h): the C ABI deliberately
  // exports no item mutator, and forcing a real box roll would mean ticking the
  // sim until a car happens to cross one.
  Game* itemEng = ttp_session_engine(sess);
  if (!itemEng) { fail("ui-twins: the session has no engine to stage items on"); return; }
  const std::string held = ITEM_IDS[2];   // a real roll from the sim's own table

  // A fresh outbox pushes every phone's empty slot; the CPU cars have no phone.
  samePushes(sess, "a fresh outbox");
  // Nothing moved, and the answers were stamped: nothing to say.
  samePushes(sess, "an outbox in step");
  // A live pickup on the seat still racing.
  itemEng->giveItem(ui::Id::Num(3), held, false, 0.0);
  samePushes(sess, "a live pickup");
  // Used it. The outbox holds the item, the car holds nothing — the state the
  // scripted "stale held item" arm used to type out.
  itemEng->giveItem(ui::Id::Num(3), "", false, 0.0);
  samePushes(sess, "the slot emptied again");
  // Car 1 is over the line, so its slot reads empty however it is filled — the
  // gather has to carry `finished` or this pushes a held item to a victory lap.
  itemEng->giveItem(ui::Id::Num(1), held, false, 0.0);
  samePushes(sess, "a finished car handed an item");
  samePushes(0, "no race at all");

  const auto sameWelcome = [&](int s, const char* idJson, const char* where) {
    const ui::Id want = parse_scalar_id(idJson);
    ui::PushCar car;
    bool live = false;
    for (const Value& c : ttp_session_item_cars(s).arr) {
      if (!(json::id_of<ui::Id>(c.find("id")) == want)) continue;
      car.id = want;
      car.item = itemValOf(c);
      car.finished = json::truthy(c.find("finished"));
      live = true;
      break;
    }
    const ui::ItemVal item = ui::welcomeItem(live ? &car : nullptr);
    if (s != 0) outbox.set(want, item);   // the relight stamps too
    const std::string got = ttp_ui_welcome_item_live_json(s, idJson);
    const std::string exp = item.kind == ui::ItemVal::STR
                                ? canonical_stringify(Value::Str(item.str))
                                : "null";
    check(got == exp, std::string("ttp_ui_welcome_item_live_json == ui::welcomeItem (") + where +
                          "): want " + exp + " got " + got);
  };
  sameWelcome(sess, "3", "a live seat");
  sameWelcome(sess, "1", "a seat over the line");
  sameWelcome(sess, "\"ai-0\"", "a CPU car");
  sameWelcome(sess, "9", "a seat with no car");
  sameWelcome(0, "3", "no race at all");
  // The relight's own stamp, gated where it can actually be seen: hand seat 3 a
  // fresh item, relight it, and the next tick must have NOTHING to say. Without
  // the stamp the phone is told twice — which is what the shells used to
  // prevent by writing their own map beside the send.
  itemEng->giveItem(ui::Id::Num(3), held, false, 0.0);
  sameWelcome(sess, "3", "a relight after a pickup");
  samePushes(sess, "the tick after a relight");

  ttp_room_transition_to(room, "countdown");
  ttp_room_transition_to(room, "playing");
  ttp_room_events_json(room);

  // ---- the Grand Prix chip --------------------------------------------------
  const int gp = ttp_gp_create(
      "{\"id\":\"cup-a\",\"name\":\"Sunrise\",\"tracks\":[\"tidepool\",\"helix\"]}", 0);
  if (gp <= 0) { fail("ui-twins: ttp_gp_create returned no handle"); return; }
  const double kMs = 10000;

  const auto chipRule = [&](int g) {
    return ui::seriesInfo(seriesInputOfState(parseOrNull(ttp_gp_state_json(g), "gp state"), kMs),
                          catalog);
  };
  sameSeriesInfo(parseOrNull(ttp_ui_series_info_live_json(gp, kMs), "series info live"),
                 chipRule(gp), "series_info_live, race 1 of the cup");
  check(std::string(ttp_ui_series_info_live_json(0, kMs)) == "null",
        "ttp_ui_series_info_live_json without a series is null");

  const char* kField =
      "[{\"peerIndex\":1,\"name\":\"Ada\",\"colorIndex\":0,\"ai\":false},"
      "{\"peerIndex\":3,\"name\":\"Cy\",\"colorIndex\":3,\"ai\":false},"
      "{\"peerIndex\":\"ai-0\",\"name\":\"Alpha\",\"colorIndex\":4,\"ai\":true},"
      "{\"peerIndex\":\"ai-1\",\"name\":\"Beta\",\"colorIndex\":5,\"ai\":true}]";
  // The board's rows are dressed from the ROOM-RETAINED launch field now, not
  // from an argument, so it is staged through the same seam the race walk's
  // executor writes it through (raceLiveWalks gates that the executor does).
  ttp_room_store_field(room, parseOrNull(kField, "retained field"));

  // ---- the standings board --------------------------------------------------
  // broadcastStandings' four sources, gathered as the shell gathered them, then
  // ui::standingsPayload over them. The board's own encoder has no JSON twin
  // left, so the comparison walks the answer against the rule's Board.
  const auto wantBoard = [&](int g, bool over, const char* resultsJson) {
    const Value resultsObj = resultsJson ? parseOrNull(resultsJson, "explicit results")
                                         : parseOrNull(ttp_results_json(sess), "live results");
    std::vector<ui::ResultRow> results;
    for (const Value& r : at(resultsObj, "results").arr) {
      ui::ResultRow rr;
      rr.playerId = json::id_of<ui::Id>(r.find("playerId"));
      rr.finished = json::truthy(r.find("finished"));
      rr.time = json::opt_num<ui::OptNum>(r.find("time"));
      results.push_back(std::move(rr));
    }
    std::vector<ui::FieldRow> field;
    for (const Value& f : parseOrNull(kField, "field").arr) {
      ui::FieldRow fr;
      fr.peerIndex = json::id_of<ui::Id>(f.find("peerIndex"));
      fr.name = json::str_field(f, "name");
      fr.colorIndex = json::opt_num<ui::OptNum>(f.find("colorIndex"));
      fr.ai = json::truthy(f.find("ai"));
      field.push_back(std::move(fr));
    }
    std::vector<ui::StandingRow> standings;
    ui::CupBoard cup;
    if (g) {
      for (const Value& s : at(parseOrNull(ttp_gp_state_json(g), "gp state"), "standings").arr) {
        ui::StandingRow sr;
        sr.playerId = json::id_of<ui::Id>(s.find("playerId"));
        sr.points = json::num_field(s, "points");
        sr.gained = json::num_field(s, "gained");
        standings.push_back(std::move(sr));
      }
      cup.standings = &standings;
      cup.info = chipRule(g);
    }
    // DisplayNet.lateJoiners() pushes the live car set in BEFORE reading — the
    // late set is defined by subtraction from the active order, so the sync is
    // part of the gather, not an optimization. The seam holds the two together.
    std::vector<ui::LateJoiner> late;
    for (const Value& l : ttp_room_late_joiners_synced(room, sess).arr) {
      ui::LateJoiner lj;
      lj.peerIndex = json::id_of<ui::Id>(l.find("peerIndex"));
      lj.name = json::str_field(l, "name");
      lj.colorIndex = json::num_field(l, "colorIndex");
      late.push_back(std::move(lj));
    }
    const Value hostV = parseOrNull(ttp_room_host_json(room), "host");
    return ui::standingsPayload(results, field, cup.standings ? &cup : nullptr, late,
                                json::id_of<ui::Id>(&hostV), over);
  };

  const auto sameStandings = [&](int g, bool over, const char* resultsJson, const char* where) {
    // The cup half is the ROOM's stored series — no handle crosses any more, so
    // the expected side is composed over whatever the room is holding.
    check(ttp_room_series(room) == g,
          std::string("ui twins: the room holds the series under test (") + where + ")");
    const ui::Board want = wantBoard(g, over, resultsJson);
    const Value got = parseOrNull(
        ttp_ui_standings_live_json(sess, room, over ? 1 : 0, resultsJson, kMs),
        "standings live");
    const std::string at_ = std::string("ttp_ui_standings_live_json == ui::standingsPayload (") +
                            where + ")";
    check(json::truthy(got.find("over")) == want.over, at_ + ": over");
    check(canonical_stringify(at(got, "hostPeerIndex")) ==
              canonical_stringify(want.hostPeerIndex.toValue()),
          at_ + ": hostPeerIndex");
    check(json::num_field(got, "total") == (double)want.total(), at_ + ": total");
    const Value order = at(got, "order");
    check(order.arr.size() == want.order.size(), at_ + ": row count");
    if (order.arr.size() != want.order.size()) return;
    bool rows = true;
    for (size_t i = 0; i < want.order.size(); i++) {
      const Value& r = order.arr[i];
      const ui::BoardRow& w = want.order[i];
      rows = rows && canonical_stringify(at(r, "playerId")) ==
                         canonical_stringify(w.playerId.toValue()) &&
             json::str_field(r, "name") == w.name &&
             json::num_field(r, "colorIndex") == w.colorIndex &&
             json::truthy(r.find("joining")) == w.joining &&
             (r.find("points") != nullptr) == w.hasPoints &&
             (!w.hasPoints || json::num_field(r, "points") == w.points) &&
             (!w.hasGained || json::num_field(r, "gained") == w.gained) &&
             (w.joining || (json::truthy(r.find("ai")) == w.ai &&
                            json::truthy(r.find("finished")) == w.finished &&
                            canonical_stringify(at(r, "time")) ==
                                canonical_stringify(optVal(w.time))));
    }
    check(rows, at_ + ": every row");
    // The cup half is NESTED — one `cup` object, never two sibling keys — and
    // the chip inside it must be the same bytes the chip export answers, which
    // is the one place a byte comparison is available and is exactly the
    // mismatch a shell composing the two by hand used to ship.
    if (g) {
      check(canonical_stringify(at(got, "series")) ==
                canonical_stringify(parseOrNull(ttp_ui_series_info_live_json(g, kMs), "chip")),
            at_ + ": the board's chip IS ttp_ui_series_info_live_json");
    } else {
      check(!got.has("series"), at_ + ": a plain race carries no chip at all");
    }
  };
  sameStandings(0, false, nullptr, "plain race, live board");
  // Behind the room from here on. Storing a series hands the handle over: the
  // room disposes the one it held and frees this one on dispose, so nothing
  // below may dispose gp itself.
  ttp_room_store_series(room, gp);
  sameStandings(gp, false, nullptr, "cup, live board");
  sameStandings(gp, true, nullptr, "cup, final board off the session");
  // endRace's own results object, as the perform context carries it.
  sameStandings(gp, true,
                "{\"results\":[{\"playerId\":1,\"finished\":true,\"time\":42.5},"
                "{\"playerId\":3,\"finished\":false,\"time\":null}]}",
                "cup, final board off the callback argument");

  // ---- the ROOM-RETAINED board: the live overlay and the settle stamp --------
  //
  // Two more handle-taking forms, gated the way every other one is (native's
  // CLAUDE.md): they add no rule — they read what a caller used to hand in — so
  // the statement of correctness is agreement, in this same run, with the form
  // that still takes the value. The board is staged through ttp_room_store_board
  // exactly as the race walk's executor writes it (raceLiveWalks gates that the
  // executor really does).
  {
    const std::string boardBytes = ttp_ui_standings_live_json(sess, room, 1, nullptr, kMs);
    ttp_room_store_board(room, parseOrNull(boardBytes.c_str(), "staged board"));
    check(std::string(ttp_ui_results_view_live_json(room, kMs)) ==
              std::string(ttp_ui_results_view_json(boardBytes.c_str(), kMs)),
          "ttp_ui_results_view_live_json == ttp_ui_results_view_json over the retained board");

    // No board is NO overlay, not an empty one — a shell painting a blank
    // results screen over a live race is the failure this spelling prevents.
    ttp_room_store_board(room, Value::Null());
    check(std::string(ttp_ui_results_view_live_json(room, kMs)) == "null",
          "…and with no board retained it answers null, never a blank overlay");

    // THE SETTLE STAMP. Which boards settle is the rule's, not a caller's: only
    // a cup's FINAL one. Staged by flipping `final` on the composed board —
    // this cup is on its first race, and the point here is the stamp, not the
    // chip (sameStandings above already pins the chip to its own export).
    Value finalBoard = parseOrNull(boardBytes.c_str(), "board to settle");
    check(finalBoard.has("series"), "premise: a cup board is what settles");
    Value chip = at(finalBoard, "series");
    chip.set("final", Value::Bool(true));
    finalBoard.set("series", std::move(chip));
    ttp_room_store_board(room, finalBoard);
    check(ttp_ui_settle_standings(room) == 1,
          "a final cup board settles, and says the snapshot must be republished");
    Value want = finalBoard;
    want.set("settled", Value::Bool(true));
    // PATCHED, NOT RECOMPOSED: `settled` is the only difference between the two
    // pushes a phone receives, which is the whole point of the second one.
    check(canonical_stringify(ttp_room_board_value(room)) == canonical_stringify(want),
          "…stamping exactly `settled`, leaving every other key alone\n  want " +
              canonical_stringify(want) + "\n  got  " +
              canonical_stringify(ttp_room_board_value(room)));
    check(ttp_ui_settle_standings(room) == 0 &&
              canonical_stringify(ttp_room_board_value(room)) == canonical_stringify(want),
          "…and settling a settled board changes nothing and asks for no publish");

    // The two refusals. `settled` may NEVER ride a board that is not a cup's
    // last: the phone reads it as "stop reporting the race, report the cup".
    ttp_room_store_board(room, parseOrNull(boardBytes.c_str(), "mid-cup board"));
    check(ttp_ui_settle_standings(room) == 0 &&
              !ttp_room_board_value(room).has("settled"),
          "a mid-cup board never settles");
    ttp_room_store_board(room, parseOrNull("{\"over\":true,\"order\":[],\"total\":0}",
                                           "plain board"));
    check(ttp_ui_settle_standings(room) == 0 &&
              !ttp_room_board_value(room).has("settled"),
          "a plain single-race board never settles");
    ttp_room_store_board(room, Value::Null());
    check(ttp_ui_settle_standings(room) == 0, "and with no board there is nothing to settle");
    check(ttp_ui_settle_standings(0) == 0, "…nor on a handle that is not a room");

    // THE COMPOSE-AND-RETAIN SEAM ITSELF (ttp_live.h), which the race walk's
    // executor calls: it stores what the export above answers, and nothing else.
    check(ttp_live_store_standings(sess, room, true, nullptr, kMs) &&
              canonical_stringify(ttp_room_board_value(room)) == boardBytes,
          "ttp_live_store_standings retains ttp_ui_standings_live_json's own board");

    // THE NO-SESSION GUARD, which was `if (!session) return` at the top of three
    // shells' broadcastStandings. Without it a synthetic or torn-down path
    // composes an EMPTY board and retains it — and a phone reads a non-null
    // `standings` as "raise the results overlay", so that is a blank results
    // screen over every wheel, not the absence of one.
    ttp_room_store_board(room, Value::Null());
    check(!ttp_live_store_standings(0, room, true, nullptr, kMs) &&
              ttp_room_board_value(room).type == Value::NUL,
          "no live session retains NO board — never an empty one");
    check(!ttp_live_store_standings(sess, room, true, nullptr, kMs) ||
              ttp_room_board_value(room).type == Value::OBJ,
          "…and a live one still does");
    ttp_room_store_board(room, Value::Null());
  }

  // ---- the endless-draw gate ------------------------------------------------
  // NativeCupSeries spelled `drawNext && raceIndex >= raceCount - 1`; the state
  // object owns the index half now. A fixed cup never draws; an endless series
  // draws exactly while sitting on its last queued race.
  const auto needsDraw = [&](int g) {
    const Value st = parseOrNull(ttp_gp_state_json(g), "gp state");
    return json::truthy(st.find("needsDraw"));
  };
  const auto oldSpelling = [&](int g) {
    const Value st = parseOrNull(ttp_gp_state_json(g), "gp state");
    return json::truthy(st.find("endless")) &&
           json::num_field(st, "raceIndex") >= json::num_field(st, "raceCount") - 1;
  };
  check(!needsDraw(gp), "a fixed cup never needs a draw");
  const int egp = ttp_gp_create("{\"id\":\"random\",\"name\":\"Random\",\"tracks\":[\"tidepool\"]}", 1);
  check(needsDraw(egp) == oldSpelling(egp), "needsDraw == the adapter's old spelling (fresh)");
  check(needsDraw(egp), "a one-track endless series draws immediately");
  ttp_gp_apply_race(egp, "[{\"playerId\":1,\"rank\":1,\"finished\":true}]",
                    "[{\"peerIndex\":1,\"name\":\"Ada\",\"colorIndex\":0,\"ai\":false}]",
                    "\"helix\"");
  ttp_gp_advance(egp);
  check(needsDraw(egp) == oldSpelling(egp), "needsDraw == the adapter's old spelling (advanced)");
  check(std::strcmp(ttp_gp_state_json(0), "null") == 0, "gp state on handle 0 is null");

  // ---- the freeze plan ------------------------------------------------------
  // The plan's transition must agree with the frozen-corpus-pinned rule over
  // all eight inputs, and the two op lists are literal contracts.
  for (int p = 0; p <= 1; p++)
    for (int ap = 0; ap <= 1; ap++)
      for (int sp = 0; sp <= 1; sp++) {
        const Value plan = parseOrNull(ttp_ui_freeze_plan_json(p, ap, sp), "freeze plan");
        check(json::str_field(plan, "transition") ==
                  ui::key(ui::freezeTransition(p != 0, ap != 0, sp != 0)),
              "freeze plan transition == ui::freezeTransition");
      }
  // Keys sorted (the answer is canonical, like every ABI's); the OPS ARRAY keeps
  // the order the rule emitted, which is the half that is contract.
  check(std::string(ttp_ui_freeze_plan_json(1, 0, 0)) ==
            "{\"ops\":[\"pause-session\",\"stop-voices\",\"pause-music\",\"hold-cars\"],"
            "\"transition\":\"freeze\"}",
        "freeze ops, in order");
  check(std::string(ttp_ui_freeze_plan_json(0, 0, 1)) ==
            "{\"ops\":[\"resume-session\",\"release-cars\",\"resume-music\"],"
            "\"transition\":\"thaw\"}",
        "thaw ops, in order — voices never restart");
  check(std::string(ttp_ui_freeze_plan_json(0, 0, 0)) ==
            "{\"ops\":[],\"transition\":\"none\"}",
        "no transition, no ops");

  // ---- the results button's action ------------------------------------------
  // Off the ROOM now (the shells used to hold a series wrapper and re-derive
  // the branch beside the label). Each store hands the handle over and disposes
  // the previous one, so the four cases walk it rather than juggling handles.
  check(std::string(ttp_ui_results_action_json(room)) == "\"advance\"",
        "mid-cup: the button advances");
  ttp_room_store_series(room, egp);   // disposes gp
  check(std::string(ttp_ui_results_action_json(room)) == "\"advance\"",
        "endless: the button always advances");
  ttp_room_store_series(room, 0);     // disposes egp
  check(std::string(ttp_ui_results_action_json(room)) == "\"return-to-lobby\"",
        "no series: the button returns to the lobby");
  {
    const int fgp = ttp_gp_create("{\"id\":\"c\",\"name\":\"C\",\"tracks\":[\"tidepool\"]}", 0);
    ttp_gp_apply_race(fgp, "[{\"playerId\":1,\"rank\":1,\"finished\":true}]",
                      "[{\"peerIndex\":1,\"name\":\"Ada\",\"colorIndex\":0,\"ai\":false}]",
                      nullptr);
    ttp_gp_advance(fgp);
    check(json::truthy(parseOrNull(ttp_gp_state_json(fgp), "gp state").find("finished")),
          "one-track cup is finished after its race");
    ttp_room_store_series(room, fgp);
    check(std::string(ttp_ui_results_action_json(room)) == "\"return-to-lobby\"",
          "finished cup: the button returns to the lobby");
  }

  // ---- the controller-message verdict ---------------------------------------
  // Host is Ada (peer 1, earliest join). Bo (2) is not ready, so a start is
  // refused even FROM the host; flipping Bo ready opens the gate. The room is
  // back in the lobby for it — readiness is a lobby concept.
  ttp_room_transition_to(room, "results");
  ttp_room_transition_to(room, "lobby");
  ttp_room_events_json(room);
  const auto act = [&](const char* from, const char* type, int s) {
    return std::string(ttp_net_controller_action(room, s, from, type));
  };
  check(act("1", "start_game", sess) == "none", "start: host but not all ready");
  check(act("2", "start_game", sess) == "none", "start: not the host");
  check(act("2", "series_next", sess) == "none", "series-next: not the host");
  check(act("1", "series_next", sess) == "series-next", "series-next: the host");
  check(act("2", "set_sound", sess) == "none", "set-sound: not the host");
  check(act("1", "set_sound", sess) == "set-sound", "set-sound: the host");
  check(act("2", "set_frame_rate", sess) == "none", "set-frame-rate: not the host");
  check(act("1", "set_frame_rate", sess) == "set-frame-rate", "set-frame-rate: the host");
  check(act("1", "pause_game", sess) == "pause", "pause: any player");
  check(act("3", "resume_game", sess) == "resume", "resume: any player");
  check(act("3", "return_to_lobby", sess) == "none", "new game: not the host");
  check(act("1", "return_to_lobby", sess) == "return-to-lobby", "new game: the host");
  check(act("1", "control", sess) == "control", "control: live race");
  check(act("1", "control", 0) == "none", "control: no race, no input");
  check(act("1", "no_such_type", sess) == "none", "unknown type is none");
  ttp_room_set_field(room, "2", "ready", "true");
  check(act("1", "start_game", sess) == "start-race", "start: host, everyone ready");

  ttp_dispose(sess);
  ttp_room_dispose(room);   // frees the series it is holding
}

// ---------------------------------------------------------------------------
// ttp_session_begin_field against the begin + add loop it replaces. The
// composite carries exactly ONE rule of its own: its field's order IS the
// grid (the race walks order the field — humans at the back, chained races
// on the previous finish). Everything else — buckets, defaults — matches the
// manual path, so a humans-then-bots field must produce a bit-identical
// world under identical driving, and an interleaved field must seat exactly
// as handed (which the manual path cannot spell: it seats humans first).
// ---------------------------------------------------------------------------
void beginFieldMatchesManualPath() {
  const int a = ttp_session_begin_field(
      "tidepool", 7u, 3, nullptr,
      "[{\"peerIndex\":1,\"stats\":{\"accel\":1.05},\"name\":\"Ada\",\"colorIndex\":0},"
      "{\"peerIndex\":3},"
      "{\"peerIndex\":\"ai-7\",\"stats\":null}]",
      "[{\"peerIndex\":\"ai-7\",\"caution\":0.9,\"laneBias\":0.2,\"seed\":42},"
      "{\"peerIndex\":\"ai-9\"}]");   // a spec no field entry names is inert
  if (a <= 0) { fail("begin_field: no handle"); return; }

  // The manual path, spelled as the shells' one-pass loop spelled it —
  // including the defaults the loop applied for an all-absent bot spec.
  const int b = ttp_session_begin("tidepool", 7u, 3, nullptr);
  if (b <= 0) { fail("begin_field: manual twin got no handle"); return; }
  ttp_add_human(b, "1", "{\"accel\":1.05}");
  ttp_add_bot(b, "\"ai-7\"", 0.9, 0.2, 42u, nullptr);
  ttp_add_human(b, "3", nullptr);

  ttp_session_start(a, -1);
  ttp_session_start(b, -1);
  for (int i = 0; i < 30; i++) { ttp_update(a, 16.6667); ttp_update(b, 16.6667); }

  check(std::string(ttp_car_ids_json(a)) == ttp_car_ids_json(b),
        "begin_field: same grid as the manual loop");
  check(std::string(ttp_snapshot_json(a)) == ttp_snapshot_json(b),
        "begin_field: bit-identical world after 30 driven frames");
  check(std::string(ttp_events_json(a)) == ttp_events_json(b),
        "begin_field: same event stream");

  // An absent-knob spec means the defaults, not zeros: a bot spelled {} must
  // drive exactly like caution 1 / laneBias 0 / seed 1.
  const int c = ttp_session_begin_field("tidepool", 7u, 3, nullptr,
      "[{\"peerIndex\":\"ai-0\"}]", "[{\"peerIndex\":\"ai-0\"}]");
  const int d = ttp_session_begin("tidepool", 7u, 3, nullptr);
  ttp_add_bot(d, "\"ai-0\"", 1.0, 0.0, 1u, nullptr);
  ttp_session_start(c, -1);
  ttp_session_start(d, -1);
  for (int i = 0; i < 30; i++) { ttp_update(c, 16.6667); ttp_update(d, 16.6667); }
  check(std::string(ttp_snapshot_json(c)) == ttp_snapshot_json(d),
        "begin_field: {} spec == the engine defaults");

  // The ordering rule itself: a field with bots in front seats in FIELD order
  // — index 0 is pole (game.cc seats by index). This is the live path the
  // walks' back-of-grid/gridOrder ordering rides on; buckets must not undo it.
  const int e = ttp_session_begin_field("tidepool", 7u, 3, nullptr,
      "[{\"peerIndex\":\"ai-0\"},{\"peerIndex\":\"ai-1\"},{\"peerIndex\":1}]",
      "[{\"peerIndex\":\"ai-0\"},{\"peerIndex\":\"ai-1\"}]");
  check(std::string(ttp_car_ids_json(e)) == "[\"ai-0\",\"ai-1\",1]",
        "begin_field: an interleaved field is the grid, verbatim");

  ttp_dispose(a); ttp_dispose(b); ttp_dispose(c); ttp_dispose(d); ttp_dispose(e);
}

// ---------------------------------------------------------------------------
// The choreography walks (ttp_net.h's second section) against the multi-call
// path they replace.
//
// Same charter as handlePathsMatchJsonPaths, one level up: a walk adds no rule
// — it SEQUENCES the fine-grained exports against the live room the way
// public/display/Net.js used to inline — so the only statement of correctness
// is agreement with that sequence, executed here through the same exports the
// shell called, in the same order, in the same run. Each trigger is applied to
// TWO rooms: one through the walk, one through a shell twin transcribed from
// the pre-walk Net.js. After every trigger the roster (ttp_room_list_json),
// the room state and the drained event stream must be byte-identical, and the
// walk's effects must equal what the twin's sequence implies.
//
// The mode pick has no old multi-call path (it was shell JS), so its cases
// assert literal effect lists instead of derived ones.
// ---------------------------------------------------------------------------
namespace {

// Every op these scenarios actually raised, so the vocabulary export can be
// held to them at the end. A walk that grew an op nobody added to the table
// would ship a shell whose performer switch has no arm for it.
std::vector<std::string> g_netOpsSeen;

// The walk answer, parsed. canonical re-stringify normalizes the model key
// order away, so expected lists can be built with Value::set in any order.
Value walkOf(const char* answerJson, const char* where) {
  Value v = parseOrNull(answerJson, where);
  const Value* eff = v.find("effects");
  check(eff && eff->type == Value::ARR, std::string(where) + ": answer carries effects[]");
  if (eff && eff->type == Value::ARR) {
    for (const Value& e : eff->arr) {
      const std::string op = json::str_field(e, "op");
      bool seen = false;
      for (const std::string& s : g_netOpsSeen) seen = seen || s == op;
      if (!seen) g_netOpsSeen.push_back(op);
    }
  }
  return v;
}

Value peerEffect(const char* op, double peerIndex) {
  Value e = Value::Obj();
  e.set("op", Value::Str(op));
  e.set("peerIndex", Value::Num(peerIndex));
  return e;
}

Value bareEffect(const char* op) {
  Value e = Value::Obj();
  e.set("op", Value::Str(op));
  return e;
}

// The pre-walk shell, transcribed: every helper is one of Net.js's private
// methods, in the same order, RECORDING the platform ops it would have
// performed (the expected effect list).
//
// It used to spell each step as the ABI call the shell made. Those one-rule
// exports are gone, so each is now the RULE the walk itself calls —
// ttp::session::add_peer_plan / claim_plan / norm_index / state_change_plan and
// RoomFlow's own mutators — driven against a SECOND room machine. That is a
// stronger statement than before, not a weaker one: the twin can no longer
// agree with the walk by accident of sharing a marshaller.
struct ShellTwin {
  int room = 0;
  RoomFlow* flow = nullptr;
  Value chooser = Value::Obj();   // what the walk's ttp_net_configure was handed
  Value expected = Value::Arr();

  void reset() { expected = Value::Arr(); }

  // Net.js _seen — the disconnect LIFT, and nothing else. It stamped a last-seen
  // time until presence became the relay's answer; there is no expiry to feed.
  void seen(double id, double /*now*/) {
    const PeerId p = PeerId::Num(id);
    if (flow->isDisconnected(p)) {
      flow->markReconnected(p);
      expected.push(peerEffect("clear-reconnect", id));
    }
  }

  // Net.js _addPeer (colour scan + lowestFreeSlot + add_peer_plan + addPlayer)
  void addPeer(double id, double now) {
    std::vector<double> used;
    for (const Value& p : flow->listValue().arr)
      if (const Value* c = p.find("colorIndex"))
        if (c->type == Value::NUM) used.push_back(c->num);
    const int slot = lowest_free_slot(used, protocol::MAX_PLAYERS);
    const PeerId p = PeerId::Num(id);
    const ns::AddPeerPlan plan = ns::add_peer_plan(
        flow->has(p), static_cast<double>(flow->size()), protocol::MAX_PLAYERS, slot);
    if (plan.hasSeat) {
      std::vector<std::pair<std::string, Value>> fields;
      fields.emplace_back("name", Value::Str(ns::seat_name(plan.seat)));
      fields.emplace_back("colorIndex", Value::Num(plan.seat.colorIndex));
      fields.emplace_back("carIndex", Value::Num(plan.seat.carIndex));
      fields.emplace_back("skinIndex", Value::Num(0));
      fields.emplace_back("ready", Value::Bool(plan.seat.ready));
      if (flow->state() == RoomFlow::State::LOBBY)
        fields.emplace_back("helloDue", Value::Num(now + protocol::LIVENESS_PING_INTERVAL_MS));
      flow->addPlayer(p, fields);
    }
    if (plan.stamp) seen(id, now);
  }

  // Net.js _dropSeat
  void dropSeat(double id) {
    const PeerId p = PeerId::Num(id);
    expected.push(peerEffect("close-fastlane", id));
    flow->markDisconnected(p);
    const ttp::Player* rec = flow->get(p);
    if (!rec) return;
    Value seat = Value::Obj();
    seat.set("peerIndex", Value::Num(id));
    for (const auto& kv : rec->fields) {
      if (kv.first == "name" || kv.first == "colorIndex") seat.set(kv.first, kv.second);
    }
    Value e = bareEffect("show-reconnect");
    e.set("seat", std::move(seat));
    expected.push(std::move(e));
  }

  // Net.js _expireSeat
  void expireSeat(double id) {
    const PeerId p = PeerId::Num(id);
    expected.push(peerEffect("clear-reconnect", id));
    if (!flow->has(p)) return;
    expected.push(peerEffect("close-fastlane", id));
    flow->removePlayer(p);
  }

  // Net.js _claimReconnect
  void claim(double from, const Value& hello, int sessionHandle) {
    const Value* token = hello.find("rejoinToken");
    double guess = 0;
    const bool hasGuess = ns::norm_index(token, &guess);
    const PeerId oldPeer = PeerId::Num(guess);
    const ns::ClaimPlan plan = ns::claim_plan(from, token, hasGuess && flow->has(oldPeer),
                                              hasGuess && flow->isDisconnected(oldPeer));
    if (!plan.claim) return;
    const double oldId = plan.oldId;
    expected.push(peerEffect("close-fastlane", oldId));
    expected.push(peerEffect("close-fastlane", from));
    flow->rekey(PeerId::Num(oldId), PeerId::Num(from));
    Value e = bareEffect("rekey-player");
    e.set("oldId", Value::Num(oldId));
    e.set("newId", Value::Num(from));
    Value effects = Value::Arr();
    if (ttp_has_car(sessionHandle, canonical_stringify(Value::Num(from)).c_str())) {
      Value scene = bareEffect("rekey-scene-car");
      scene.set("oldId", Value::Num(oldId));
      scene.set("newId", Value::Num(from));
      effects.push(std::move(scene));
      Value audio = bareEffect("stop-car-audio");
      audio.set("id", Value::Num(oldId));
      effects.push(std::move(audio));
    }
    e.set("effects", std::move(effects));
    expected.push(std::move(e));
    expected.push(peerEffect("clear-reconnect", oldId));
    expected.push(peerEffect("clear-reconnect", from));
  }

  // Net.js _onMessage's HELLO arm, sessionHandle standing in for the inRace
  // callback exactly as the walk reads it.
  void hello(double from, const Value& msg, int sessionHandle, double now) {
    seen(from, now);
    claim(from, msg, sessionHandle);
    const PeerId p = PeerId::Num(from);
    const std::string pj = canonical_stringify(Value::Num(from));
    const bool seated = flow->has(p);
    if (!seated) addPeer(from, now);
    const ttp::Player* rec = flow->get(p);
    if (rec) flow->setField(p, "helloDue", Value());
    const Value* nameV = msg.find("name");
    if (rec && json::truthy(nameV)) {
      const std::string name = ttp_net_clean_name(canonical_stringify(*nameV).c_str());
      const Value* cur = nullptr;
      for (const auto& kv : rec->fields) if (kv.first == "name") cur = &kv.second;
      const bool renamed = seated && !(cur && cur->type == Value::STR && cur->str == name);
      flow->setField(p, "name", Value::Str(name));
      if (renamed) {
        Value e = bareEffect("player-renamed");
        e.set("peerIndex", Value::Num(from));
        e.set("name", Value::Str(name));
        expected.push(std::move(e));
      }
    }
    const double rev = ns::chooser_rev(chooser);
    const Value* held = msg.find("chooserRev");
    if (!(held && held->type == Value::NUM && held->num == rev)) {
      Value e = bareEffect("send-to");
      e.set("to", Value::Num(from));
      e.set("data", ns::chooser_message(chooser, rev));
      expected.push(std::move(e));
    }
    if (ttp_has_car(sessionHandle, pj.c_str()))
      expected.push(peerEffect("welcome-item", from));
    expected.push(bareEffect("announce"));
  }
};

// Drain both rooms and demand the same event stream; then the same roster and
// state. Byte equality on all three, which is the whole gate.
void sameRooms(int walkRoom, ShellTwin& twin, const char* where) {
  const std::string walkEvents = ttp_room_events_json(walkRoom);
  const std::string twinEvents = ttp_room_events_json(twin.room);
  check(walkEvents == twinEvents, std::string("netwalk ") + where + ": event streams equal");
  const std::string walkRoster = ttp_room_list_json(walkRoom);
  const std::string twinRoster = ttp_room_list_json(twin.room);
  check(walkRoster == twinRoster, std::string("netwalk ") + where + ": rosters byte-identical");
  check(std::string(ttp_room_state(walkRoom)) == ttp_room_state(twin.room),
        std::string("netwalk ") + where + ": room state equal");
  // The retained standings board is room state the walks now WRITE (the
  // statechange clear, the rename patch), so it is part of what "the rooms
  // agree" means — an executed step is only gated by the state it moved.
  check(canonical_stringify(ttp_room_board_value(walkRoom)) ==
            canonical_stringify(ttp_room_board_value(twin.room)),
        std::string("netwalk ") + where + ": retained standings board equal");
}

void sameEffects(const Value& walk, const ShellTwin& twin, const char* where) {
  const std::string got = canonical_stringify(*walk.find("effects"));
  const std::string want = canonical_stringify(twin.expected);
  check(got == want, std::string("netwalk ") + where + ": effects\n  want " + want +
                         "\n  got  " + got);
}

void literalEffects(const Value& walk, const Value& want, const char* where) {
  const std::string got = canonical_stringify(*walk.find("effects"));
  const std::string wantS = canonical_stringify(want);
  check(got == wantS, std::string("netwalk ") + where + ": effects\n  want " + wantS +
                          "\n  got  " + got);
}

// A direct Link and relay events arrive independently. Drive both through
// the same room handles used by all three displays, with an explicit clock.
void directDriverRecovery() {
  const int room = ttp_room_create("{}");
  const int race = ttp_session_begin("tidepool", 7u, 3, nullptr);
  RoomFlow* flow = ttp_room_flow(room);
  const auto frame = [&](const char* type, const char* text, double t) {
    return walkOf(ttp_net_on_protocol_json(room, race, type, text, t), type);
  };
  const auto hello = [&](const char* text, double t) {
    return walkOf(ttp_net_on_peer_message_json(room, race, "1", text, 0, t), "hello");
  };
  const auto has = [](const Value& w, const char* op) {
    for (const auto& e : at(w, "effects").arr)
      if (json::str_field(e, "op") == op) return true;
    return false;
  };
  const auto turn = [](int h, int ps, double now) {
    const std::string pkt = "{\"ps\":" + std::to_string(ps) +
        ",\"t\":10,\"h\":[{\"type\":\"control\",\"s\":1}]}";
    return at(parseOrNull(ttp_link_inbound(h, pkt.c_str(), now), "direct"), "applied").arr.size();
  };
  const auto tick = [&](double t) {
    return walkOf(ttp_net_check_direct_json(room, t), "direct timeout");
  };
  const auto driver = PeerId::Num(1);
  constexpr double silence = protocol::LIVENESS_DIRECT_SILENCE_MS;
  constexpr double grace = protocol::LIVENESS_DIRECT_GRACE_MS;
  const char* page = R"({"type":"hello","name":"Ada","driveId":"a"})";
  frame("created", R"({"room":"HOME"})", 0);
  frame("peer_joined", R"({"index":1})", 1);
  ttp_add_human(race, "1", nullptr);
  ttp_session_start(race, -1);
  ttp_room_transition_to(room, "countdown");
  ttp_room_transition_to(room, "playing");
  check(!ttp_link_create_for_peer(room, 7), "direct: an unseated peer owns no Link");
  int link = ttp_link_create_for_peer(room, 1);
  check(turn(link, 1, 10) == 1, "direct: a legacy driver can steer");
  check(has(frame("peer_left", R"({"index":1})", 20), "show-reconnect"),
        "direct: a legacy controller keeps immediate peer_left semantics");
  check(!turn(link, 2, 30), "direct: a stale callback cannot revive a dropped driver");
  ttp_link_dispose(link);

  frame("peer_joined", R"({"index":1})", 40);
  hello(page, 41);
  link = ttp_link_create_for_peer(room, 1);
  check(turn(link, 1, 50) == 1, "direct: live input");
  const auto left = frame("peer_left", R"({"index":1})", 60);
  check(has(left, "check-direct") && !has(left, "close-fastlane") &&
            !has(left, "show-reconnect") && !flow->isDisconnected(driver),
        "direct: keep the driver and channel during a relay outage");
  check(turn(link, 2, 50 + silence - 1) == 1 && has(tick(50 + silence), "check-direct"),
        "direct: current steering renews the short window");
  frame("peer_joined", R"({"index":1})", 60 + silence);
  check(!turn(link, 3, 61 + silence), "direct: a slot number alone cannot confirm the returning page");
  check(!has(hello(page, 70 + silence), "close-fastlane") &&
            !has(tick(80 + silence), "check-direct") && turn(link, 3, 90 + silence) == 1,
        "direct: same page keeps its sequence and cancels the grace");
  check(has(hello(R"({"type":"hello","driveId":"b"})", 100 + silence), "close-fastlane")
            && !turn(link, 4, 110 + silence), "direct: a replacement page revokes the old Link");
  const int replacement = ttp_link_create_for_peer(room, 1);
  ttp_link_dispose(link);
  link = replacement;
  double start = 2 * silence;
  check(turn(link, 1, start) == 1, "direct: late dispose left the new link intact");
  frame("peer_left", R"({"index":1})", start);
  ttp_link_inbound(link, R"({"ps":1,"t":42,"h":[]})", start + silence - 1);
  check(!turn(link, 2, start + silence) && has(tick(start + silence), "show-reconnect") &&
            flow->isDisconnected(driver), "direct: heartbeats and a late turn cannot extend silence");
  ttp_link_dispose(link);

  start += 2 * silence;
  frame("peer_joined", R"({"index":1})", start);
  hello(page, start);
  link = ttp_link_create_for_peer(room, 1);
  turn(link, 1, start);
  frame("peer_left", R"({"index":1})", start);
  int ps = 1;
  for (double t = start + silence / 2; t < start + grace; t += silence / 2)
    check(turn(link, ++ps, t) == 1 && has(tick(t), "check-direct"), "direct: still driving");
  check(has(tick(start + grace), "show-reconnect") && !turn(link, ++ps, start + grace),
        "direct: the hard cap expires even a busy channel");
  ttp_link_dispose(link);

  // Both sockets can be in backoff at the same time. The display's new
  // roster must account for departures and returns it could not observe.
  start += grace + 1;
  frame("peer_joined", R"({"index":1})", start);
  hello(page, start);
  link = ttp_link_create_for_peer(room, 1);
  turn(link, 1, start);
  frame("peer_left", R"({"index":1})", start);
  const auto rejoin = [&](const char* roster, double t) {
    ttp_net_on_close_json(room, 0, 0, 1, 5, race);
    ttp_net_on_open_json(room);
    return frame("joined", roster, t);
  };
  check(!has(rejoin(R"({"room":"HOME","index":0,"peers":[]})", start + 10), "close-fastlane") &&
            turn(link, 2, start + 20) == 1 && has(tick(start + 30), "check-direct"),
        "direct: a display reconnect preserves an existing grace in the same room");
  rejoin(R"({"room":"HOME","index":0,"peers":[1]})", start + 40);
  check(!turn(link, 3, start + 50), "direct: wait for HELLO after missing a peer_joined");
  const Value occupied = tick(start + 20 + silence);
  check(has(occupied, "close-fastlane") && !has(occupied, "show-reconnect") &&
            !flow->isDisconnected(driver),
        "direct: a delayed HELLO cannot cost a returned relay member its seat");
  ttp_link_dispose(link);

  start += silence + 100;
  frame("peer_joined", R"({"index":1})", start);
  hello(page, start);
  link = ttp_link_create_for_peer(room, 1);
  turn(link, 1, start);
  frame("peer_left", R"({"index":1})", start);
  const Value lost = walkOf(ttp_net_on_close_json(room, 1, 0, 0, 0, race), "4001 during grace");
  check(has(lost, "forget-room") && has(lost, "close-fastlane") && has(lost, "connect-fresh") &&
            !turn(link, 2, start + 1) && !has(tick(start + 2), "check-direct"),
        "direct: room closure revokes even a working channel and all timers");
  check(has(frame("created", R"({"room":"NEXT"})", start + 3), "show-reconnect") &&
            flow->isDisconnected(PeerId::Num(ns::MOVED_SEAT_BASE)),
        "direct: a moved race requires a new seat claim");
  ttp_link_dispose(link);
  ttp_dispose(race);
  ttp_room_dispose(room);
}

void netWalksMatchMultiCallPath() {
  // The same chooser both the pick walk and the twin's expectations read.
  const char* kChooser =
      "{\"cars\":[{\"id\":\"dash\"}],\"colors\":[\"#f00\",\"#0f0\"],"
      "\"tracks\":[{\"id\":\"tidepool\",\"name\":\"Tidepool\",\"cup\":\"beach\"},"
      "{\"id\":\"lagoon\",\"name\":\"Lagoon\",\"cup\":\"beach\"},"
      "{\"id\":\"summit\",\"name\":\"Summit\",\"cup\":\"alpine\"}]}";
  ttp_net_configure(kChooser);

  const int walkRoom = ttp_room_create("{\"liveness\":{\"graceMs\":1500}}");
  ShellTwin twin;
  twin.room = ttp_room_create("{\"liveness\":{\"graceMs\":1500}}");
  twin.flow = ttp_room_flow(twin.room);
  twin.chooser = parseOrNull(kChooser, "netwalk chooser");
  if (walkRoom <= 0 || twin.room <= 0 || !twin.flow) { fail("netwalk: no room handles"); return; }

  const auto walkPeerMsg = [&](double from, const char* msgJson, int sess, double now) {
    const std::string fromJson = canonical_stringify(Value::Num(from));
    return walkOf(ttp_net_on_peer_message_json(walkRoom, sess, fromJson.c_str(), msgJson,
                                               0, now),
                  "on_peer_message");
  };

  // --- open: a cold boot CREATES; a restored identity JOINS -----------------
  {
    Value w = walkOf(ttp_net_on_open_json(walkRoom), "on_open cold");
    Value want = Value::Arr();
    Value cr = bareEffect("create-room");
    cr.set("maxClients", Value::Num(5));
    want.push(std::move(cr));
    Value wd = bareEffect("arm-create-watchdog");
    wd.set("delayMs", Value::Num(8000));
    want.push(std::move(wd));
    literalEffects(w, want, "open/cold-create");

    ttp_net_restore_room(walkRoom, "OLDR", "m-9");
    Value w2 = walkOf(ttp_net_on_open_json(walkRoom), "on_open restored");
    Value want2 = Value::Arr();
    Value jr = bareEffect("join-room");
    jr.set("room", Value::Str("OLDR"));
    want2.push(std::move(jr));
    Value wd2 = bareEffect("arm-create-watchdog");
    wd2.set("delayMs", Value::Num(8000));
    want2.push(std::move(wd2));
    literalEffects(w2, want2, "open/restored-join");

    // Nothing answered yet, so the watchdog writes the attempt off...
    Value t1 = walkOf(ttp_net_create_timeout_json(walkRoom), "create_timeout");
    Value wantT = Value::Arr();
    wantT.push(bareEffect("fail-attempt"));
    literalEffects(t1, wantT, "watchdog/before-answer");
    ttp_net_restore_room(walkRoom, "", "");  // back to the cold-boot state
  }

  // --- created: adopt + persist + liveness + room-ready ---------------------
  {
    Value w = walkOf(ttp_net_on_protocol_json(walkRoom, 0, "created",
                                              "{\"room\":\"ABCD\",\"instance\":\"m-1\"}", 1000),
                     "created");
    Value want = Value::Arr();
    want.push(bareEffect("clear-create-timer"));
    Value pin = bareEffect("pin-instance");
    pin.set("room", Value::Str("ABCD"));
    pin.set("instance", Value::Str("m-1"));
    want.push(std::move(pin));
    want.push(bareEffect("reset-reconnect-count"));
    Value sv = bareEffect("save-room");
    sv.set("room", Value::Str("ABCD"));
    sv.set("instance", Value::Str("m-1"));
    want.push(std::move(sv));
    want.push(bareEffect("start-liveness"));
    Value rr = bareEffect("room-ready");
    rr.set("room", Value::Str("ABCD"));
    rr.set("instance", Value::Str("m-1"));
    want.push(std::move(rr));
    literalEffects(w, want, "created");

    // ...and once in the room, the watchdog is a no-op.
    Value t2 = walkOf(ttp_net_create_timeout_json(walkRoom), "create_timeout in-room");
    literalEffects(t2, Value::Arr(), "watchdog/after-answer");
    ttp_room_events_json(walkRoom);  // nothing queued, but keep the streams aligned
  }

  // --- two seats join, say hello, pick and ready ----------------------------
  ttp_net_on_protocol_json(walkRoom, 0, "peer_joined", "{\"index\":1}", 2000);
  twin.reset();
  twin.addPeer(1, 2000);
  sameRooms(walkRoom, twin, "peer_joined 1");

  ttp_net_on_protocol_json(walkRoom, 0, "peer_joined", "{\"index\":2}", 2100);
  twin.reset();
  twin.addPeer(2, 2100);
  sameRooms(walkRoom, twin, "peer_joined 2");

  {
    // First hello onto a placeholder seat. On a live wire the HELLO usually
    // lands BEFORE peer_joined (the relay answers `joined` first and the phone
    // HELLOs inside that handler), which is what keeps joins quiet; this
    // artificial order exercises the other branch — a named hello over a
    // "Player N" placeholder — and only demands the two paths AGREE on it.
    const char* helloMsg = "{\"type\":\"hello\",\"name\":\"Ada\",\"rejoinToken\":null}";
    Value w = walkPeerMsg(1, helloMsg, 0, 2200);
    twin.reset();
    twin.hello(1, parseOrNull(helloMsg, "hello msg"), 0, 2200);
    sameEffects(w, twin, "hello/first");
    sameRooms(walkRoom, twin, "hello/first");

    // Re-hello with a NEW name: exactly one player-renamed, before the announce.
    const char* rename = "{\"type\":\"hello\",\"name\":\"Zephyr\",\"rejoinToken\":null}";
    Value w2 = walkPeerMsg(1, rename, 0, 2300);
    twin.reset();
    twin.hello(1, parseOrNull(rename, "rename msg"), 0, 2300);
    sameEffects(w2, twin, "hello/rename");
    sameRooms(walkRoom, twin, "hello/rename");
    bool sawRename = false;
    for (const Value& e : w2.find("effects")->arr)
      sawRename = sawRename || json::str_field(e, "op") == "player-renamed";
    check(sawRename, "netwalk hello/rename: the rename signal was raised");

    // A phone that already holds this chooser revision is not sent it again;
    // one holding any other value (a stale rev, the same number as a string) is.
    const std::string rev = canonical_stringify(Value::Num(ns::chooser_rev(twin.chooser)));
    for (const std::string& held : {rev, std::string("1"), "\"" + rev + "\""}) {
      const std::string m = "{\"type\":\"hello\",\"name\":\"Zephyr\",\"rejoinToken\":null,"
                            "\"chooserRev\":" + held + "}";
      Value w3 = walkPeerMsg(1, m.c_str(), 0, 2350);
      twin.reset();
      twin.hello(1, parseOrNull(m.c_str(), "rev hello msg"), 0, 2350);
      sameEffects(w3, twin, "hello/chooserRev");
      bool sent = false;
      for (const Value& e : w3.find("effects")->arr)
        sent = sent || json::str_field(e, "op") == "send-to";
      check(sent == (held != rev), "netwalk hello/chooserRev: the CHOOSER goes only to a stale rev");
    }
  }

  {
    // SET_CAR: an accepted pick stores + announces; a ready seat's is refused.
    const char* pick = "{\"type\":\"set_car\",\"carIndex\":1}";
    Value w = walkPeerMsg(2, pick, 0, 2400);
    twin.reset();
    twin.seen(2, 2400);
    {
      const ttp::Player* rec = twin.flow->get(PeerId::Num(2));
      bool ready = false;
      if (rec) for (const auto& kv : rec->fields) if (kv.first == "ready") ready = json::truthy(&kv.second);
      const Value idx = Value::Num(1);
      if (ns::set_car_decision(ready, ns::RoomState::LOBBY, false, &idx,
                               static_cast<double>(protocol::CAR_MODELS.size()))) {
        twin.flow->setField(PeerId::Num(2), "carIndex", Value::Num(1));
        twin.flow->setField(PeerId::Num(2), "skinIndex", Value::Num(0));
        twin.flow->setField(PeerId::Num(2), "helloDue", Value());
        twin.expected.push(bareEffect("announce"));
      }
    }
    sameEffects(w, twin, "set_car/accept");
    sameRooms(walkRoom, twin, "set_car/accept");

    // The skin comes with its car; one that car has not got is its own livery.
    // SET_PAINT: seat 1 holds colour 0, and nonsense is silent.
    const auto dress = [&](const char* m, std::vector<std::pair<const char*, double>> stored, const char* what) {
      Value got = walkPeerMsg(2, m, 0, 2450);
      twin.reset();
      twin.seen(2, 2450);
      for (const auto& [key, value] : stored) twin.flow->setField(PeerId::Num(2), key, Value::Num(value));
      if (!stored.empty()) twin.expected.push(bareEffect("announce"));
      sameEffects(got, twin, what);
      sameRooms(walkRoom, twin, what);
    };
    dress("{\"type\":\"set_car\",\"carIndex\":5,\"skinIndex\":3}", {{"carIndex", 5}, {"skinIndex", 3}}, "set_car/skin");
    dress("{\"type\":\"set_car\",\"carIndex\":5,\"skinIndex\":99}", {{"carIndex", 5}, {"skinIndex", 0}}, "set_car/no such skin");
    dress("{\"type\":\"set_car\",\"carIndex\":99,\"skinIndex\":1}", {}, "set_car/no such car");
    dress("{\"type\":\"set_car\",\"carIndex\":1}", {{"carIndex", 1}, {"skinIndex", 0}}, "set_car/back");
    dress("{\"type\":\"set_paint\",\"colorIndex\":6}", {{"colorIndex", 6}}, "set_paint/free");
    dress("{\"type\":\"set_paint\",\"colorIndex\":0}", {}, "set_paint/taken");
    dress("{\"type\":\"set_paint\",\"colorIndex\":\"1\"}", {}, "set_paint/nonsense");
    dress("{\"type\":\"set_paint\",\"colorIndex\":1}", {{"colorIndex", 1}}, "set_paint/back");

    Value r = walkPeerMsg(2, "{\"type\":\"set_ready\",\"ready\":true}", 0, 2500);
    twin.reset();
    twin.seen(2, 2500);
    ttp_room_set_field(twin.room, "2", "ready", "true");
    twin.expected.push(bareEffect("announce"));
    sameEffects(r, twin, "set_ready/accept");
    sameRooms(walkRoom, twin, "set_ready/accept");

    // Now the ready seat's car pick is locked...
    Value locked = walkPeerMsg(2, pick, 0, 2600);
    twin.reset();
    twin.seen(2, 2600);
    sameEffects(locked, twin, "set_car/ready-locked");
    sameRooms(walkRoom, twin, "set_car/ready-locked");
    // ...its paint with it...
    Value painted = walkPeerMsg(2, "{\"type\":\"set_paint\",\"colorIndex\":5}", 0, 2650);
    twin.reset();
    twin.seen(2, 2650);
    sameEffects(painted, twin, "set_paint/ready-locked");
    sameRooms(walkRoom, twin, "set_paint/ready-locked");
    // ...and a redundant ready toggle is suppressed (no republish).
    Value again = walkPeerMsg(2, "{\"type\":\"set_ready\",\"ready\":true}", 0, 2700);
    twin.reset();
    twin.seen(2, 2700);
    sameEffects(again, twin, "set_ready/redundant");
  }

  {
    // PING: the PONG is composed in C++, `t` echoed verbatim, absent stays absent.
    Value w = walkPeerMsg(2, "{\"type\":\"ping\",\"t\":1234567890123}", 0, 2800);
    twin.reset();
    twin.seen(2, 2800);
    Value data = Value::Obj();
    data.set("type", Value::Str("pong"));
    data.set("t", Value::Num(1234567890123.0));
    Value e = bareEffect("send-to");
    e.set("to", Value::Num(2));
    e.set("data", std::move(data));
    twin.expected.push(std::move(e));
    sameEffects(w, twin, "ping/echo-t");

    Value noT = walkPeerMsg(2, "{\"type\":\"ping\"}", 0, 2850);
    bool tAbsent = true;
    for (const Value& eff : noT.find("effects")->arr)
      if (json::str_field(eff, "op") == "send-to")
        tAbsent = !eff.find("data")->find("t");
    check(tAbsent, "netwalk ping/no-t: an absent t stays absent in the PONG");
    ttp_room_events_json(twin.room);  // drain the twin's stamp-only noise
    ttp_room_events_json(walkRoom);
  }

  // --- the mode pick (no old multi-call path; literal expectations). The pick
  // is STORED behind the handle now, so the cases stage it with the seam,
  // read it back with ttp_net_pick_json, and — where a walk stored it — lean
  // on the storage itself carrying state from one case to the next. The BAG
  // moved behind the room too, so a random pick completes inside one walk and
  // WHICH card it turns up is the shuffle's business: the cases assert the
  // shape and then that the pick kept what was drawn. ------------------------
  {
    const auto setPick = [&](const char* json) {
      ttp_room_store_pick(walkRoom, parseOrNull(json, "staged pick"));
    };
    const auto pickIs = [&](const std::string& want, const char* where) {
      check(std::string(ttp_net_pick_json(walkRoom)) == want,
            std::string("netwalk stored pick (") + where + ")\n  want " + want + "\n  got  " +
                ttp_net_pick_json(walkRoom));
    };
    // publish + track-change, the whole tail now that no set-pick effect
    // hands the pick back to a shell.
    const auto wantTail = [&](const std::string& trackId) {
      Value want = Value::Arr();
      want.push(bareEffect("publish"));
      Value tc = bareEffect("track-change");
      tc.set("trackId", Value::Str(trackId));
      want.push(std::move(tc));
      return want;
    };
    // Which track a random walk drew, read back off its own tail.
    const auto drawnTrackOf = [&](const Value& walk, const char* where) {
      std::string id;
      for (const Value& e : walk.find("effects")->arr)
        if (json::str_field(e, "op") == "track-change") id = json::str_field(e, "trackId");
      check(!id.empty(), std::string("netwalk ") + where + ": the walk drew a track");
      return id;
    };
    const auto pickJson = [](const char* mode, const char* cupId, int races,
                             const std::string& trackId) {
      // Canonical, like the answer: keys sorted.
      return std::string("{\"cupId\":") + cupId + ",\"mode\":" + mode + ",\"randomRaces\":" +
             std::to_string(races) + ",\"trackId\":\"" + trackId + "\"}";
    };

    // The bag lives behind the room and only walks draw from it, so the room is
    // SEEDED once — the one random thing a shell still supplies for the pick
    // machinery. With no default track this also spells the empty pick the
    // first cases run against.
    ttp_net_init_pick(walkRoom, nullptr, 1, 20260731);
    // A non-host pick is refused outright, and stores nothing.
    Value nh = walkOf(ttp_net_on_peer_message_json(
                          walkRoom, 0, "2", "{\"type\":\"select_mode\",\"mode\":\"track\","
                                            "\"trackId\":\"tidepool\"}",
                          0, 2900),
                      "select_mode non-host");
    literalEffects(nh, Value::Arr(), "pick/non-host");
    pickIs("{\"cupId\":null,\"mode\":null,\"randomRaces\":0,\"trackId\":null}", "non-host untouched");

    // The host's exact-track pick stores and answers the tail.
    Value w = walkOf(ttp_net_on_peer_message_json(
                         walkRoom, 0, "1", "{\"type\":\"select_mode\",\"mode\":\"track\","
                                           "\"trackId\":\"tidepool\"}",
                         0, 3000),
                     "select_mode track");
    literalEffects(w, wantTail("tidepool"), "pick/track");
    pickIs("{\"cupId\":null,\"mode\":\"track\",\"randomRaces\":0,\"trackId\":\"tidepool\"}",
           "track stored");

    // Same pick again: a no-op — against the pick the WALK stored, no staging.
    Value same = walkOf(ttp_net_on_peer_message_json(
                            walkRoom, 0, "1", "{\"type\":\"select_mode\",\"mode\":\"track\","
                                              "\"trackId\":\"tidepool\"}",
                            0, 3100),
                        "select_mode same");
    literalEffects(same, Value::Arr(), "pick/same-noop");

    // A cup resolves to its first race; an unknown track is refused.
    Value cup = walkOf(ttp_net_on_peer_message_json(
                           walkRoom, 0, "1", "{\"type\":\"select_mode\",\"mode\":\"cup\","
                                             "\"cupId\":\"alpine\"}",
                           0, 3200),
                       "select_mode cup");
    literalEffects(cup, wantTail("summit"), "pick/cup-first-race");
    pickIs("{\"cupId\":\"alpine\",\"mode\":\"cup\",\"randomRaces\":0,\"trackId\":\"summit\"}",
           "cup stored");

    Value bad = walkOf(ttp_net_on_peer_message_json(
                           walkRoom, 0, "1", "{\"type\":\"select_mode\",\"mode\":\"track\","
                                             "\"trackId\":\"nowhere\"}",
                           0, 3300),
                       "select_mode unknown");
    literalEffects(bad, Value::Arr(), "pick/unknown-track");

    // Random: ONE call. The draw comes off the room's own bag inside the walk,
    // so the answer is the same store/publish/track-change tail every other
    // mode gets — over whichever card the shuffle turned up.
    Value rnd = walkOf(ttp_net_on_peer_message_json(
                           walkRoom, 0, "1", "{\"type\":\"select_mode\",\"mode\":\"random\","
                                             "\"randomRaces\":4}",
                           0, 3400),
                       "select_mode random");
    const std::string drew = drawnTrackOf(rnd, "pick/random");
    literalEffects(rnd, wantTail(drew), "pick/random-drawn");
    pickIs(pickJson("\"random\"", "null", 4, drew), "the drawn card is stored");

    // Changing only the LENGTH deals a fresh draw too (the keep-the-draw rule
    // retired with the card that showed its tracks): a full tail over
    // whatever the bag turned up.
    Value len = walkOf(ttp_net_on_peer_message_json(
                           walkRoom, 0, "1", "{\"type\":\"select_mode\",\"mode\":\"random\","
                                             "\"randomRaces\":0}",
                           0, 3500),
                       "select_mode length change");
    const std::string drew2 = drawnTrackOf(len, "pick/length-change");
    literalEffects(len, wantTail(drew2), "pick/length-change");
    pickIs(pickJson("\"random\"", "null", 0, drew2), "the length changed and the track re-dealt");

    // An out-of-range length clamps to the manifest default (ceiling, not range:
    // the 0 above already proved endless survives). Staged back to a TRACK pick
    // first so the case owns its starting state.
    setPick("{\"mode\":\"track\",\"cupId\":null,\"randomRaces\":0,\"trackId\":\"tidepool\","
            "\"hasBag\":true}");
    Value clamp = walkOf(ttp_net_on_peer_message_json(
                             walkRoom, 0, "1", "{\"type\":\"select_mode\",\"mode\":\"random\","
                                               "\"randomRaces\":999}",
                             0, 3550),
                         "select_mode clamp");
    pickIs(pickJson("\"random\"", "null", 4, drawnTrackOf(clamp, "pick/clamp")),
           "999 races clamps to the default");

    // A bagless room refuses random outright — the walk never reaches its bag,
    // which is a different thing from drawing and finding it empty.
    setPick("{\"mode\":null,\"trackId\":null,\"hasBag\":false}");
    Value bagless = walkOf(ttp_net_on_peer_message_json(
                               walkRoom, 0, "1", "{\"type\":\"select_mode\","
                                                 "\"mode\":\"random\",\"randomRaces\":4}",
                               0, 3600),
                           "select_mode bagless");
    literalEffects(bagless, Value::Arr(), "pick/bagless");

    // init_pick spells the constructor rule (and re-seeds the bag); clear_pick
    // keeps only hasBag.
    ttp_net_init_pick(walkRoom, "tidepool", 1, 20260731);
    pickIs("{\"cupId\":null,\"mode\":\"track\",\"randomRaces\":0,\"trackId\":\"tidepool\"}",
           "init with a default track");
    ttp_net_init_pick(walkRoom, nullptr, 1, 20260731);
    pickIs("{\"cupId\":null,\"mode\":null,\"randomRaces\":0,\"trackId\":null}",
           "init without one");

    // setTrack: the game-layer swap keeps mode/cup, same tail, same gates.
    setPick("{\"mode\":\"random\",\"cupId\":null,\"randomRaces\":4,\"trackId\":\"lagoon\","
            "\"hasBag\":true}");
    Value st = walkOf(ttp_net_set_track_json(walkRoom, "tidepool"), "set_track");
    literalEffects(st, wantTail("tidepool"), "set_track/accept");
    pickIs("{\"cupId\":null,\"mode\":\"random\",\"randomRaces\":4,\"trackId\":\"tidepool\"}",
           "set_track keeps mode and length");
    literalEffects(walkOf(ttp_net_set_track_json(walkRoom, "tidepool"), "set_track same"),
                   Value::Arr(), "set_track/same-id-noop");
    literalEffects(walkOf(ttp_net_set_track_json(walkRoom, "nowhere"), "set_track unknown"),
                   Value::Arr(), "set_track/unknown");

    // clear_pick: End party's reset. Random still works after — hasBag AND the
    // bag itself survived, which a walk that draws internally is the only way
    // left to observe.
    ttp_net_clear_pick(walkRoom);
    pickIs("{\"cupId\":null,\"mode\":null,\"randomRaces\":0,\"trackId\":null}", "cleared");
    Value stillBagged = walkOf(ttp_net_on_peer_message_json(
                                   walkRoom, 0, "1", "{\"type\":\"select_mode\","
                                                     "\"mode\":\"random\",\"randomRaces\":2}",
                                   0, 3700),
                               "select_mode after clear");
    literalEffects(stillBagged, wantTail(drawnTrackOf(stillBagged, "pick/after-clear")),
                   "pick/after-clear");

    // The World Tour: one call, the draw RESTRICTED to the first cup (beach in
    // this chooser), and the CUP COUNT stored as the run length — what makes
    // drawsNeeded's shared everything-past-race-1 formula hold at Start.
    Value tour = walkOf(ttp_net_on_peer_message_json(
                            walkRoom, 0, "1", "{\"type\":\"select_mode\",\"mode\":\"tour\"}",
                            0, 3750),
                        "select_mode tour");
    const std::string tourDrew = drawnTrackOf(tour, "pick/tour");
    check(tourDrew == "tidepool" || tourDrew == "lagoon",
          "pick/tour draws from the FIRST cup only, got " + tourDrew);
    literalEffects(tour, wantTail(tourDrew), "pick/tour-drawn");
    pickIs(pickJson("\"tour\"", "null", 2, tourDrew),
           "tour stores the chooser's cup count as its length");

    // A same-pick tour message RE-ROLLS rather than no-ops — the phone filters
    // its own same-taps, so one arriving is the main 🎲 tile's deliberate
    // reroll. The shuffle may deal the same card again; the contract is that
    // the walk answers a full tail (it drew) instead of an empty one.
    Value retour = walkOf(ttp_net_on_peer_message_json(
                              walkRoom, 0, "1", "{\"type\":\"select_mode\",\"mode\":\"tour\"}",
                              0, 3760),
                          "select_mode tour re-tap");
    const std::string retourDrew = drawnTrackOf(retour, "pick/tour-reroll");
    check(retourDrew == "tidepool" || retourDrew == "lagoon",
          "pick/tour reroll stays in the first cup, got " + retourDrew);
    literalEffects(retour, wantTail(retourDrew), "pick/tour-reroll-tail");

    // A bagless room refuses the tour exactly as it refuses random.
    setPick("{\"mode\":null,\"trackId\":null,\"hasBag\":false}");
    Value tourBagless = walkOf(ttp_net_on_peer_message_json(
                                   walkRoom, 0, "1",
                                   "{\"type\":\"select_mode\",\"mode\":\"tour\"}", 0, 3770),
                               "select_mode tour bagless");
    literalEffects(tourBagless, Value::Arr(), "pick/tour-bagless");

    // The bag itself: a pure function of the seed it was handed, walking the
    // whole catalogue before any repeat. WHICH card comes first is the
    // shuffle's business and nothing here may pin it — what is contract is that
    // two rooms seeded alike deal the same cards in the same order.
    {
      const int a = ttp_room_create("{}");
      const int b = ttp_room_create("{}");
      ttp_net_init_pick(a, nullptr, 1, 987654);
      ttp_net_init_pick(b, nullptr, 1, 987654);
      std::vector<std::string> da, db;
      for (int i = 0; i < 6; i++) {
        da.push_back(ttp_live_bag_draw(a));
        db.push_back(ttp_live_bag_draw(b));
      }
      check(da == db, "netwalk bag: the same seed deals the same cards in the same order");
      std::vector<std::string> deck(da.begin(), da.begin() + 3);
      std::sort(deck.begin(), deck.end());
      check(deck == std::vector<std::string>({"lagoon", "summit", "tidepool"}),
            "netwalk bag: a deck walks the whole catalogue before any repeat");
      // A lock can close mid-deck (AirConsole's last Hero leaving): the cards
      // already dealt for a cup that is paid now are passed over, not raced.
      {
        ttp_net_configure("{\"cars\":[{\"id\":\"dash\"}],\"colors\":[\"#f00\"],"
                          "\"tracks\":[{\"id\":\"tidepool\",\"cup\":\"beach\"},"
                          "{\"id\":\"powder\",\"cup\":\"snow\"},"
                          "{\"id\":\"ribbon\",\"cup\":\"backyard\"}]}");
        const int g = ttp_room_create("{}");
        ttp_net_init_pick(g, nullptr, 1, 13579);
        const std::string first = ttp_live_bag_draw(g);   // deals all three
        ttp_ui_set_free_cups(2);                          // backyard is paid now
        bool raced = false;
        for (int i = 0; i < 6; i++) raced = raced || ttp_live_bag_draw(g) == "ribbon";
        ttp_ui_set_free_cups(0);
        check(!first.empty() && !raced, "netwalk bag: a paid cup's dealt cards are passed over");
        ttp_net_configure(kChooser);
      }
      // An unseeded bag draws nothing — the bagless surface's refusal, one
      // layer below the pick walk that reads hasBag.
      const int c = ttp_room_create("{}");
      ttp_net_init_pick(c, nullptr, 0, 987654);
      check(ttp_live_bag_draw(c).empty(), "netwalk bag: a bagless room draws nothing");
      // The cup-restricted draw (the tour's) rides the same seed machinery:
      // deterministic, confined to its cup, empty for a cup that isn't there.
      const int d = ttp_room_create("{}");
      const int e = ttp_room_create("{}");
      ttp_net_init_pick(d, nullptr, 1, 424242);
      ttp_net_init_pick(e, nullptr, 1, 424242);
      const std::string cupCard = ttp_live_bag_draw_cup(d, "beach");
      check(cupCard == ttp_live_bag_draw_cup(e, "beach"),
            "netwalk bag: the cup draw deals by seed too");
      check(cupCard == "tidepool" || cupCard == "lagoon",
            "netwalk bag: the cup draw stays inside its cup");
      check(ttp_live_bag_draw_cup(d, "nowhere").empty(),
            "netwalk bag: an unknown cup draws nothing");
      // A peek is the draws that follow, and it does not spend the bag.
      const std::string bagBefore = canonical_stringify(ttp_room_bag_value(a));
      const std::vector<std::string> peeked = ttp_live_peek_draws(a, 4);
      const std::vector<std::string> walked = ttp_live_peek_walk(a);
      check(canonical_stringify(ttp_room_bag_value(a)) == bagBefore,
            "netwalk bag: a peek leaves the bag byte-identical");
      std::vector<std::string> drawn;
      for (int i = 0; i < 4; i++) drawn.push_back(ttp_live_bag_draw(a));
      check(drawn == peeked, "netwalk bag: four peeks are the next four draws");
      bool head = walked.size() <= drawn.size();
      for (size_t i = 0; head && i < walked.size(); ++i) head = walked[i] == drawn[i];
      check(head && !walked.empty(),
            "netwalk bag: the walk is the overlapping head of those draws");
      ttp_room_dispose(a);
      ttp_room_dispose(b);
      ttp_room_dispose(c);
      ttp_room_dispose(d);
      ttp_room_dispose(e);
    }

    // The picked card's step, with no room: a duplicate id is the index's job.
    {
      const std::vector<std::string> card{"a", "b", "a", "c"};
      const race::PreviewStep hold = race::previewCardNext(card, "a", 1, 0);
      check(hold.trackId.empty() && hold.index == 0, "preview card: lap 1 stays");
      const race::PreviewStep on = race::previewCardNext(card, "a", 2, 0);
      check(on.trackId == "b" && on.index == 1, "preview card: lap 2 steps to the next");
      const race::PreviewStep dup = race::previewCardNext(card, "a", 2, 2);
      check(dup.trackId == "c" && dup.index == 3,
            "preview card: the index picks which duplicate advances");
      const race::PreviewStep snap = race::previewCardNext(card, "z", 2, 0);
      check(snap.trackId == "a" && snap.index == 0,
            "preview card: an unknown id snaps to the first once a lap is due");
      const race::PreviewStep one = race::previewCardNext({"a"}, "a", 2, 0);
      check(one.trackId.empty() && one.index == 0, "preview card: one circuit does not cycle");
    }

    // The empty lobby's preview rotation: race::demoRotates over the live
    // room, the next circuit off the same bag, never the one showing.
    {
      const double due = race::DEMO_ROTATE_MS;
      auto next = [](int r, const char* t, double ms) {
        return at(parseOrNull(ttp_race_demo_next_json(r, t, ms, 0, 0), "demo_next"), "trackId");
      };
      const int f = ttp_room_create("{}");
      ttp_net_init_pick(f, nullptr, 1, 13579);
      check(next(f, "tidepool", due - 1).type == Value::NUL,
            "demo_next: an empty lobby holds a circuit until the interval is up");
      bool fresh = true;
      std::string shown = "tidepool";
      for (int i = 0; i < 6; i++) {
        const Value n = next(f, shown.c_str(), due);
        fresh = fresh && n.type == Value::STR && n.str != shown;
        shown = n.type == Value::STR ? n.str : shown;
      }
      check(fresh, "demo_next: once due, every answer is a track, never the one showing");
      ttp_room_add_player(f, "1", "{\"name\":\"Ada\"}");
      check(next(f, shown.c_str(), due).type == Value::NUL,
            "demo_next: a seated phone holds the preview still");
      check(race::demoRotates(due, false, false) && !race::demoRotates(due, false, true) &&
                !race::demoRotates(due, true, false) && !race::demoRotates(due - 1, false, false),
            "demoRotates: only an empty, unpicked lobby past the interval moves on");
      const int g = ttp_room_create("{}");
      ttp_net_init_pick(g, nullptr, 0, 13579);
      check(next(g, "tidepool", due).type == Value::NUL,
            "demo_next: a bagless room has nothing to rotate to");
      ttp_room_dispose(f);
      ttp_room_dispose(g);
    }

    // A preview track move: a lone pick builds now, a pick inside the settle
    // window of the last ask OR the last build's end waits the window out.
    {
      const double S = race::PREVIEW_SETTLE_MS;
      const double never = -std::numeric_limits<double>::infinity();
      const double t = 50000;
      check(S > 0, "preview wait: the settle window is a real wait");
      check(ttp_race_preview_wait_ms(t, never, never) == 0, "preview wait: the first pick builds now");
      check(ttp_race_preview_wait_ms(t, t - S, t - 2 * S) == 0 &&
                ttp_race_preview_wait_ms(t, t - 2 * S, t - S) == 0,
            "preview wait: a pick a whole window after the last ask and build builds now");
      check(ttp_race_preview_wait_ms(t, t - S + 1, never) == S,
            "preview wait: a pick inside the window of the last waits it out");
      // The Fire TV Stick case: a pick queued behind a ~0.85 s build is handled
      // the moment the build returns, long after the pick that started it.
      check(ttp_race_preview_wait_ms(t, t - 850, t) == S,
            "preview wait: a pick queued behind a build is a burst, not a lone pick");
      check(ttp_race_preview_wait_ms(t, never, t - S + 1) == S,
            "preview wait: a pick just after a build waits even with no ask before it");
      for (double ask : {never, t - 1, t - S, t - 10 * S})
        for (double built : {never, t - 1, t - S, t - 10 * S})
          check(ttp_race_preview_wait_ms(t, ask, built) == race::previewMoveWaitMs(t, ask, built),
                "preview wait: the export is race::previewMoveWaitMs");
    }

    ttp_room_events_json(walkRoom);
    ttp_room_events_json(twin.room);
  }

  // --- the race: statechange, drops, liveness, the claim ----------
  {
    // Both rooms flip to countdown/playing through the statechange walk.
    // A board from the PREVIOUS race is out when that happens — staged through
    // the same seam the race walk's executor writes it through, so the clear
    // below has something to drop and can be seen to have dropped it.
    const Value staleBoard = parseOrNull("{\"over\":true,\"order\":[],\"total\":0}", "stale board");
    ttp_room_store_board(walkRoom, staleBoard);
    ttp_room_store_board(twin.room, staleBoard);
    ttp_room_transition_to(walkRoom, "countdown");
    ttp_room_transition_to(twin.room, "countdown");
    Value sc = walkOf(ttp_net_state_change_apply_json(walkRoom, "countdown", 4000), "sc countdown");
    twin.reset();
    {
      // Net.js's statechange handler: clearStandings + publish.
      const ns::StateChangePlan plan = ns::state_change_plan(ns::RoomState::COUNTDOWN);
      // clearStandings is EXECUTED — the board lives behind the room, so the
      // twin drops its own room's board rather than expecting an effect. The
      // plan field is still the rule (the frozen session corpus pins it); what
      // went is the op three shells each mirrored a board to perform.
      if (plan.clearStandings) ttp_room_store_board(twin.room, Value::Null());
      if (plan.publish) twin.expected.push(bareEffect("publish"));
    }
    sameEffects(sc, twin, "statechange/countdown");
    check(ttp_room_board_value(walkRoom).type == Value::NUL,
          "netwalk statechange/countdown: the stale board was DROPPED behind the room");
    sameRooms(walkRoom, twin, "statechange/countdown");
    ttp_room_transition_to(walkRoom, "playing");
    ttp_room_transition_to(twin.room, "playing");
    ttp_room_events_json(walkRoom);
    ttp_room_events_json(twin.room);

    // A live race: seat 1 holds a car, seat 2 does not (a late joiner).
    const int sess = ttp_session_begin("tidepool", 7u, 3, nullptr);
    ttp_add_human(sess, "1", nullptr);

    // peer_left mid-race: a soft drop, seat and car kept, QR offered.
    Value pl = walkOf(ttp_net_on_protocol_json(walkRoom, 0, "peer_left", "{\"index\":1}", 5000),
                      "peer_left");
    twin.reset();
    twin.expected.push(peerEffect("close-fastlane", 1));
    twin.dropSeat(1);
    sameEffects(pl, twin, "peer_left/mid-race");
    sameRooms(walkRoom, twin, "peer_left/mid-race");

    // The liveness tick: heartbeat SEND first (in-room, nothing in flight),
    // then the sweep — nothing expired yet at 5100.
    Value lt = walkOf(ttp_net_liveness_json(walkRoom, sess, 5100), "liveness");
    {
      bool sentHb = false;
      for (const Value& e : lt.find("effects")->arr)
        if (json::str_field(e, "op") == "send-to")
          sentHb = json::num_field(e, "to") == 0 &&
                   json::str_field(*e.find("data"), "type") == "_heartbeat";
      check(sentHb, "netwalk liveness: the canary heartbeat is composed off the manifest");
    }
    // The twin's room half, over the same clock (its heartbeat state was JS
    // shell state; the deadline is what touches the room). NO sweep on either
    // side: presence is the relay's answer, so a tick can only arm or fire the
    // abandoned-race deadline.
    twin.reset();
    {
      ttp_room_sync_active_order(twin.room, sess);
      if (twin.flow->graceTick(5100)) twin.expected.push(bareEffect("race-abandoned"));
    }
    sameRooms(walkRoom, twin, "liveness/no-drop");

    // The echo comes home and clears the in-flight flag: the NEXT tick sends
    // again instead of reconnecting.
    walkPeerMsg(0, "{\"type\":\"_heartbeat\"}", sess, 5200);
    Value lt2 = walkOf(ttp_net_liveness_json(walkRoom, sess, 5300), "liveness 2");
    {
      bool sentAgain = false, reconnected = false;
      for (const Value& e : lt2.find("effects")->arr) {
        const std::string op = json::str_field(e, "op");
        sentAgain = sentAgain || op == "send-to";
        reconnected = reconnected || op == "reconnect";
      }
      check(sentAgain && !reconnected, "netwalk liveness: the echo closed the loop");
    }
    twin.reset();
    // (the echo routes 'self-heartbeat' in the twin too — no effect)
    {
      ttp_room_sync_active_order(twin.room, sess);
      if (twin.flow->graceTick(5300)) twin.expected.push(bareEffect("race-abandoned"));
    }
    sameRooms(walkRoom, twin, "liveness/echoed");

    // Seat 2 says NOTHING across a window four times the old drop timeout, and
    // keeps its seat: a tick is not a presence detector. The heartbeat half
    // differs (the twin holds no canary state), so compare the room half plus
    // the effects with send-to/reconnect stripped — which must be empty.
    Value lt3 = walkOf(ttp_net_liveness_json(walkRoom, sess, 9000), "liveness quiet");
    twin.reset();
    {
      ttp_room_sync_active_order(twin.room, sess);
      if (twin.flow->graceTick(9000)) twin.expected.push(bareEffect("race-abandoned"));
    }
    {
      Value room = Value::Arr();
      for (const Value& e : lt3.find("effects")->arr) {
        const std::string op = json::str_field(e, "op");
        if (op != "send-to" && op != "reconnect") room.push(e);
      }
      const std::string got = canonical_stringify(room);
      const std::string want = canonical_stringify(twin.expected);
      check(got == want, "netwalk liveness/quiet: room effects\n  want " + want +
                             "\n  got  " + got);
    }
    sameRooms(walkRoom, twin, "liveness/quiet");

    // Its socket THEN closes, which is what drops it: seat and car kept, QR up.
    Value pl2 = walkOf(ttp_net_on_protocol_json(walkRoom, 0, "peer_left", "{\"index\":2}", 9050),
                       "peer_left 2");
    twin.reset();
    twin.expected.push(peerEffect("close-fastlane", 2));
    twin.dropSeat(2);
    sameEffects(pl2, twin, "peer_left/quiet-seat");
    sameRooms(walkRoom, twin, "peer_left/quiet-seat");

    // _seen lifts the dropped seat back: the single writer, in both worlds.
    Value seen = walkOf(ttp_net_on_seen_json(walkRoom, "2", 9100), "on_seen");
    twin.reset();
    twin.seen(2, 9100);
    sameEffects(seen, twin, "seen/lift");
    sameRooms(walkRoom, twin, "seen/lift");

    // The cross-device claim: seat 1 (dropped, car-holding) reclaimed from a
    // fresh connection as peer 7. welcome-item fires — the live race holds the
    // rekeyed car — and the twin's inRace callback agrees through ttp_has_car.
    const char* claimHello = R"({"type":"hello","name":"Mira","rejoinToken":1})";
    ttp_room_store_field(walkRoom, parseOrNull(R"([{"peerIndex":1,"name":"Zephyr"}])", "field"));
    ttp_room_store_board(walkRoom, parseOrNull(
        R"({"settled":true,"order":[{"playerId":1,"name":"Zephyr","points":15},{"playerId":7,"joining":true}]})", "board"));
    Value cw = walkPeerMsg(7, claimHello, sess, 9200);
    check(ttp_has_car(sess, "7") && !ttp_has_car(sess, "1"), "the HELLO transferred the car");
    check(canonical_stringify(ttp_room_field_value(walkRoom)) == R"([{"name":"Mira","peerIndex":7}])",
          "the claimed seat's new name reaches the next results");
    twin.reset();
    twin.hello(7, parseOrNull(claimHello, "claim hello"), sess, 9200);
    ttp_room_store_board(twin.room, parseOrNull(
        R"({"settled":true,"order":[{"playerId":7,"name":"Mira","points":15}]})", "inherited board"));
    sameEffects(cw, twin, "claim/rekey");
    sameRooms(walkRoom, twin, "claim/rekey");

    // Back to the lobby: disconnected seats are freed, standings cleared. This
    // race's board is out, so the clear is again observable rather than vacuous.
    ttp_room_store_board(walkRoom, staleBoard);
    ttp_room_store_board(twin.room, staleBoard);
    ttp_room_transition_to(walkRoom, "lobby");
    ttp_room_transition_to(twin.room, "lobby");
    ttp_room_events_json(walkRoom);
    ttp_room_events_json(twin.room);
    walkOf(ttp_net_on_seen_json(walkRoom, "2", 9300), "reseen");  // seat 2 is back
    twin.seen(2, 9300);
    ttp_room_events_json(walkRoom);
    ttp_room_events_json(twin.room);
    Value lob = walkOf(ttp_net_state_change_apply_json(walkRoom, "lobby", 9400), "sc lobby");
    twin.reset();
    {
      const ns::StateChangePlan plan = ns::state_change_plan(ns::RoomState::LOBBY);
      if (plan.freeDisconnected) {
        std::vector<double> disc;
        for (const Value& p : twin.flow->listValue().arr) {
          const PeerId id = json::id_of<PeerId>(p.find("peerIndex"));
          if (twin.flow->isDisconnected(id)) disc.push_back(id.num);
        }
        for (double id : disc) twin.expireSeat(id);
      }
      if (plan.clearStandings) ttp_room_store_board(twin.room, Value::Null());
      if (plan.publish) twin.expected.push(bareEffect("publish"));
    }
    sameEffects(lob, twin, "statechange/lobby");
    check(ttp_room_board_value(walkRoom).type == Value::NUL,
          "netwalk statechange/lobby: the board was DROPPED behind the room");
    sameRooms(walkRoom, twin, "statechange/lobby");
    ttp_dispose(sess);
  }

  // --- host promotion clears the inherited ready flag -----------------------
  {
    ttp_room_set_field(walkRoom, "2", "ready", "true");
    ttp_room_set_field(twin.room, "2", "ready", "true");
    ttp_room_events_json(walkRoom);
    ttp_room_events_json(twin.room);
    Value hc = walkOf(ttp_net_host_change_apply_json(walkRoom, "2"), "host_change");
    twin.reset();
    {
      const ns::HostChangePlan plan = ns::host_change_plan();
      if (plan.clearReady) twin.flow->setField(PeerId::Num(2), "ready", Value::Bool(false));
      if (plan.publish) twin.expected.push(bareEffect("announce"));
    }
    sameEffects(hc, twin, "hostchange");
    sameRooms(walkRoom, twin, "hostchange");
  }

  // --- joined: the post-reload reconciliation -------------------------------
  {
    // The relay knows peers 2 and 5; seat 7 is stale. resync_plan decides, the
    // walk performs; the twin performs the same plan through the exports.
    Value w = walkOf(ttp_net_on_protocol_json(walkRoom, 0, "joined",
                                              "{\"room\":\"ABCD\",\"index\":0,\"peers\":[0,2,5]}", 10000),
                     "joined");
    twin.reset();
    twin.expected.push(bareEffect("clear-create-timer"));
    {
      std::vector<double> ids;
      for (const Value& p : twin.flow->listValue().arr)
        ids.push_back(json::num_field(p, "peerIndex"));
      const ns::ResyncPlan plan = ns::resync_plan(ids, {0, 2, 5});
      for (double id : plan.expire) twin.expireSeat(id);
      for (double id : plan.add) twin.addPeer(id, 10000);
      if (plan.publish) twin.expected.push(bareEffect("publish"));
    }
    twin.expected.push(bareEffect("reset-reconnect-count"));
    {
      Value sv = bareEffect("save-room");
      sv.set("room", Value::Str("ABCD"));
      sv.set("instance", Value::Str("m-1"));  // kept from `created` — joined never clears it
      twin.expected.push(std::move(sv));
      twin.expected.push(bareEffect("start-liveness"));
      Value rr = bareEffect("room-ready");
      rr.set("room", Value::Str("ABCD"));
      rr.set("instance", Value::Str("m-1"));
      twin.expected.push(std::move(rr));
    }
    sameEffects(w, twin, "joined/resync");
    sameRooms(walkRoom, twin, "joined/resync");
  }

  // --- close with the room gone: forget, expire EVERY seat, then re-dial ----
  {
    Value w = walkOf(ttp_net_on_close_json(walkRoom, 1, 0, 0, 0, 0), "close roomClosed");
    twin.reset();
    twin.expected.push(bareEffect("clear-create-timer"));
    twin.expected.push(bareEffect("forget-room"));
    {
      Value roster = parseOrNull(ttp_room_list_json(twin.room), "twin close roster");
      std::vector<double> ids;
      for (const Value& p : roster.arr) ids.push_back(p.find("peerIndex")->num);
      for (double id : ids) twin.expireSeat(id);
    }
    twin.expected.push(bareEffect("connect-fresh"));
    sameEffects(w, twin, "close/room-closed");
    sameRooms(walkRoom, twin, "close/room-closed");
    check(std::strcmp(ttp_room_list_json(walkRoom), "[]") == 0,
          "netwalk close: no seat survives into the fresh room");

    // ...and the next error with no room code counts a failed attempt.
    Value err = walkOf(ttp_net_on_protocol_json(walkRoom, 0, "error",
                                                "{\"message\":\"Server draining\"}", 11000),
                       "error no-room");
    Value wantErr = Value::Arr();
    wantErr.push(bareEffect("fail-attempt"));
    literalEffects(err, wantErr, "error/create-rejected");
  }

  // --- the display's own link: what a PLAIN close shows, and the button ------
  {
    const auto linkEffect = [](const char* state, double attempt, double max, bool button) {
      Value e = bareEffect("set-link");
      e.set("state", Value::Str(state));
      e.set("attempt", Value::Num(attempt));
      e.set("max", Value::Num(max));
      e.set("button", Value::Bool(button));
      return e;
    };
    // A budgeted drop: the kit's counters, verbatim, under RECONNECTING.
    Value want = Value::Arr();
    want.push(bareEffect("clear-create-timer"));
    want.push(linkEffect("reconnecting", 1, 5, false));
    literalEffects(walkOf(ttp_net_on_close_json(walkRoom, 0, 0, 1, 5, 0), "close attempt 1"),
                   want, "close/attempt-1");
    // The button does nothing while the kit is still retrying.
    literalEffects(walkOf(ttp_net_reconnect_json(walkRoom), "reconnect while retrying"),
                   Value::Arr(), "reconnect/while-retrying");
    // Past the cap: DISCONNECTED with the button.
    want = Value::Arr();
    want.push(bareEffect("clear-create-timer"));
    want.push(linkEffect("disconnected", 6, 5, true));
    literalEffects(walkOf(ttp_net_on_close_json(walkRoom, 0, 0, 6, 5, 0), "close attempt 6"),
                   want, "close/budget-spent");
    // The press: re-arm the budget, heading-only overlay, dial — in that order.
    want = Value::Arr();
    want.push(bareEffect("reset-reconnect-count"));
    want.push(linkEffect("reconnecting", 0, 0, false));
    want.push(bareEffect("reconnect"));
    literalEffects(walkOf(ttp_net_reconnect_json(walkRoom), "reconnect pressed"),
                   want, "reconnect/pressed");
    // Evicted (4000): terminal, and no button to start a takeover war with.
    want = Value::Arr();
    want.push(bareEffect("clear-create-timer"));
    want.push(bareEffect("forget-room"));
    want.push(linkEffect("disconnected", 0, 0, false));
    literalEffects(walkOf(ttp_net_on_close_json(walkRoom, 0, 1, 0, 0, 0), "close replaced"),
                   want, "close/replaced");
    literalEffects(walkOf(ttp_net_reconnect_json(walkRoom), "reconnect after eviction"),
                   Value::Arr(), "reconnect/after-eviction");
  }

  // --- the background: a seated room is KEPT and rejoined; a dead one ends ---
  {
    const int bg = ttp_room_create("{\"liveness\":{\"graceMs\":1500}}");
    const auto ops = [](std::initializer_list<Value> list) {
      Value a = Value::Arr();
      for (const Value& e : list) a.push(e);
      return a;
    };
    Value reconnecting = bareEffect("set-link");
    reconnecting.set("state", Value::Str("reconnecting"));
    reconnecting.set("attempt", Value::Num(0));
    reconnecting.set("max", Value::Num(0));
    reconnecting.set("button", Value::Bool(false));
    Value joinBG = bareEffect("join-room");
    joinBG.set("room", Value::Str("BGRM"));
    Value watchdog = bareEffect("arm-create-watchdog");
    watchdog.set("delayMs", Value::Num(8000));
    Value createRoom = bareEffect("create-room");
    createRoom.set("maxClients", Value::Num(protocol::MAX_PLAYERS + 1));

    // The screen stays awake while a party exists, and only then: the rule is
    // session.h's, gathered over the live roster.
    const auto awake = [](int room, bool want, const char* what) {
      const RoomFlow* f = ttp_room_flow(room);
      check(ttp_net_keep_awake(room) == (ns::keep_screen_awake(f ? f->size() : 0) ? 1 : 0),
            "keep-awake: the export agrees with the rule");
      check(ttp_net_keep_awake(room) == (want ? 1 : 0), what);
    };

    // The connection overlay: session.h's rule over the live link and roster.
    const auto overlay = [](int room, const char* screen, bool want, const char* what) {
      check(ttp_net_link_overlay(room, screen) == (want ? 1 : 0), what);
    };
    const int ov = ttp_room_create("{\"liveness\":{\"graceMs\":1500}}");
    overlay(ov, "lobby", false, "overlay: a link that never dropped shows nothing");
    ttp_net_on_close_json(ov, 0, 0, 1, 5, 0);
    overlay(ov, "welcome", false, "overlay: never over the welcome board");
    overlay(ov, "lobby", false, "overlay: an empty lobby waits on its ticket");
    overlay(ov, "race", true, "overlay: a race always hears of it");
    ttp_net_on_close_json(ov, 0, 0, 6, 5, 0);
    overlay(ov, "welcome", false, "overlay: not on welcome once the budget is spent either");
    overlay(ov, "lobby", true, "overlay: a spent budget offers RECONNECT in the lobby");
    ttp_net_on_protocol_json(ov, 0, "created", "{\"room\":\"OVRL\"}", 0);
    ttp_net_on_protocol_json(ov, 0, "peer_joined", "{\"index\":1}", 0);
    overlay(ov, "lobby", false, "overlay: the relay's answer takes it down");
    ttp_net_on_close_json(ov, 0, 0, 1, 5, 0);
    overlay(ov, "lobby", true, "overlay: a seated lobby is told");
    ttp_net_on_protocol_json(ov, 0, "error", "{\"message\":\"Room not found\"}", 0);
    overlay(ov, "lobby", false, "overlay: it leaves with the last seat");

    // A heartbeat nobody echoed redials, and that dial can be refused or go
    // unanswered like any other: it must not wait forever on a ticket.
    ttp_net_on_protocol_json(ov, 0, "created", "{\"room\":\"BEAT\"}", 0);
    ttp_net_liveness_json(ov, 0, 1000);
    walkOf(ttp_net_liveness_json(ov, 0, 1000 + protocol::LIVENESS_HEARTBEAT_DEAD_MS + 1), "redial");
    check(ttp_net_link_down(ov), "heartbeat: an overdue echo takes the link down");
    literalEffects(walkOf(ttp_net_create_timeout_json(ov), "redial unanswered"),
                   ops({bareEffect("fail-attempt")}), "heartbeat/redial-unanswered");
    literalEffects(walkOf(ttp_net_on_protocol_json(ov, 0, "error",
                                                   "{\"message\":\"Room not found\"}", 0),
                          "redial refused"),
                   ops({bareEffect("forget-room"), bareEffect("connect-fresh")}),
                   "heartbeat/redial-refused");
    ttp_room_dispose(ov);

    ttp_net_on_protocol_json(bg, 0, "created", "{\"room\":\"BGRM\"}", 0);
    awake(bg, false, "keep-awake: an empty lobby lets the screen sleep");
    // Kept too: somebody may have scanned its code and not joined yet.
    literalEffects(walkOf(ttp_net_on_background_json(bg), "background empty"),
                   ops({bareEffect("detach-socket"), reconnecting}), "background/empty-lobby");
    walkOf(ttp_net_on_protocol_json(bg, 0, "joined", "{\"room\":\"BGRM\",\"index\":0,\"peers\":[0]}", 0),
           "joined an empty lobby again");

    ttp_net_on_protocol_json(bg, 0, "peer_joined", "{\"index\":1}", 0);
    ttp_room_events_json(bg);
    awake(bg, true, "keep-awake: a seated phone keeps the screen on");
    literalEffects(walkOf(ttp_net_on_background_json(bg), "background seated"),
                   ops({bareEffect("detach-socket"), reconnecting}),
                   "background/seated");
    check(ttp_net_link_down(bg), "background: the kept room's link reads down (the race freezes)");
    literalEffects(walkOf(ttp_net_on_open_json(bg), "open after background"),
                   ops({joinBG, watchdog}), "background/return-joins-the-same-room");
    walkOf(ttp_net_on_protocol_json(bg, 0, "joined", "{\"room\":\"BGRM\",\"index\":0,\"peers\":[0,1]}", 0),
           "joined after background");
    check(std::strstr(ttp_room_list_json(bg), "\"peerIndex\":1") != nullptr,
          "background: the seat survives the rejoin");
    check(!ttp_net_link_down(bg), "background: joined thaws the link");

    // Away past the relay's grace: the join is refused, and the party ends like
    // a closed room — forget, expire every seat, dial fresh.
    walkOf(ttp_net_on_background_json(bg), "background again");
    walkOf(ttp_net_on_open_json(bg), "open again");
    ttp_room_events_json(bg);
    literalEffects(walkOf(ttp_net_on_protocol_json(bg, 0, "error",
                                                   "{\"message\":\"Room not found\"}", 0),
                          "error after background"),
                   ops({bareEffect("forget-room"), peerEffect("clear-reconnect", 1),
                        peerEffect("close-fastlane", 1), bareEffect("connect-fresh")}),
                   "background/dead-room-ends-the-party");
    check(std::strcmp(ttp_room_list_json(bg), "[]") == 0,
          "background: no seat survives a dead room");
    awake(bg, false, "keep-awake: the party ending lets the screen sleep again");

    // Mid-race, a phone that left while we were away is RESERVED on the
    // rejoin, as its peer_left would have reserved it, not freed.
    const int mid = ttp_room_create("{\"liveness\":{\"graceMs\":1500}}");
    ttp_net_on_protocol_json(mid, 0, "created", "{\"room\":\"BGR3\"}", 0);
    ttp_net_on_protocol_json(mid, 0, "peer_joined", "{\"index\":1}", 0);
    ttp_net_on_protocol_json(mid, 0, "peer_joined", "{\"index\":2}", 0);
    ttp_room_transition_to(mid, "countdown");
    ttp_room_transition_to(mid, "playing");
    ttp_room_events_json(mid);
    walkOf(ttp_net_on_background_json(mid), "background mid-race");
    walkOf(ttp_net_on_open_json(mid), "open mid-race");
    const Value midRace = walkOf(
        ttp_net_on_protocol_json(mid, 0, "joined", "{\"room\":\"BGR3\",\"index\":0,\"peers\":[0,1]}", 0),
        "joined mid-race");
    bool reserved = false;
    for (const Value& e : at(midRace, "effects").arr)
      reserved = reserved || json::str_field(e, "op") == "show-reconnect";
    check(reserved && ttp_room_flow(mid)->has(PeerId::Num(2)) &&
              ttp_room_flow(mid)->isDisconnected(PeerId::Num(2)),
          "background: a racer who left meanwhile keeps a reserved seat");
    ttp_net_on_protocol_json(mid, 0, "peer_left", "{\"index\":1}", 0);
    ttp_room_events_json(mid);
    awake(mid, true, "keep-awake: a race whose every racer dropped is still a party");
    ttp_room_dispose(mid);

    // A seat that is only RESERVED may have its phone on the way back.
    ttp_net_on_protocol_json(bg, 0, "created", "{\"room\":\"BGR2\"}", 0);
    ttp_net_on_protocol_json(bg, 0, "peer_joined", "{\"index\":3}", 0);
    ttp_room_flow(bg)->markDisconnected(PeerId::Num(3));
    ttp_room_events_json(bg);
    awake(bg, true, "keep-awake: a reserved seat is still a party");
    literalEffects(walkOf(ttp_net_on_background_json(bg), "background reserved only"),
                   ops({bareEffect("detach-socket"), reconnecting}), "background/reserved-seats-only");
    ttp_room_dispose(bg);

    // A refusal that names no missing room is only for now: keep it and retry.
    const int busy = ttp_room_create("{\"liveness\":{\"graceMs\":1500}}");
    ttp_net_on_protocol_json(busy, 0, "created", "{\"room\":\"BUSY\"}", 0);
    ttp_net_on_protocol_json(busy, 0, "peer_joined", "{\"index\":1}", 0);
    ttp_net_on_close_json(busy, 0, 0, 1, 5, 0);
    ttp_net_on_open_json(busy);
    check(std::strcmp(ttp_net_lobby_frame(busy, 0, "{}"), "") == 0,
          "rejoin: nothing is published before the relay's answer");
    literalEffects(walkOf(ttp_net_on_background_json(busy), "background while rejoining"),
                   ops({bareEffect("detach-socket"), reconnecting}), "background/while-rejoining");
    ttp_net_on_open_json(busy);
    literalEffects(walkOf(ttp_net_on_protocol_json(busy, 0, "error",
                                                   "{\"message\":\"Server full\"}", 0),
                          "rejoin refused for now"),
                   ops({bareEffect("fail-attempt")}), "error/server-full-keeps-the-room");
    check(ttp_room_flow(busy)->has(PeerId::Num(1)), "rejoin: a busy relay costs no seat");
    ttp_net_on_protocol_json(busy, 0, "joined",
                             "{\"room\":\"BUSY\",\"index\":0,\"peers\":[0,1]}", 0);

    const int taken = ttp_room_create("{\"liveness\":{\"graceMs\":1500}}");
    ttp_net_on_protocol_json(taken, 0, "created", "{\"room\":\"TAKN\"}", 0);
    ttp_net_on_protocol_json(taken, 0, "peer_joined", "{\"index\":1}", 0);
    ttp_net_on_close_json(taken, 0, 1, 0, 0, 0);
    ttp_net_on_background_json(taken);
    literalEffects(walkOf(ttp_net_on_open_json(taken), "open after a takeover"),
                   ops({createRoom, watchdog}), "background/replaced-does-not-return");
    ttp_room_dispose(taken);

    // A restored room's very first dial can already meet a dead shard.
    const int restored = ttp_room_create("{\"liveness\":{\"graceMs\":1500}}");
    ttp_net_restore_room(restored, "OLDR", "m-1");
    const Value miss = walkOf(ttp_net_on_close_json(restored, 0, 0, 1, 5, 0), "restore missed");
    bool unpinned = false;
    for (const Value& e : at(miss, "effects").arr)
      unpinned = unpinned || json::str_field(e, "op") == "pin-instance";
    check(unpinned, "restore: a dead shard is dropped after one try");
    ttp_room_dispose(restored);

    // "Server busy" in the room: the latest snapshot goes again, ever more slowly
    // while the relay keeps refusing, and once however many refusals came in.
    const auto refuse = [&](double t) {
      literalEffects(walkOf(ttp_net_on_protocol_json(busy, 0, "error",
                                                     "{\"message\":\"Server busy\"}", t), "busy"),
                     ops({}), "error/server-busy");
    };
    const auto publishes = [&](double t) {
      const Value tick = walkOf(ttp_net_liveness_json(busy, 0, t), "busy tick");
      int n = 0;
      for (const Value& e : at(tick, "effects").arr) n += json::str_field(e, "op") == "publish";
      return n;
    };
    refuse(100);
    refuse(200);
    check(publishes(1000) == 0 && publishes(1100) == 1 && publishes(2100) == 0,
          "busy: one snapshot, a second later");
    refuse(2200);
    check(publishes(3200) == 0 && publishes(4200) == 1, "busy: the next one waits longer");
    ttp_net_on_peer_message_json(busy, 0, "0", "{\"type\":\"_heartbeat\"}", 0, 4300);
    publishes(5300);
    refuse(5400);
    check(publishes(6400) == 1, "busy: a quiet heartbeat starts over");

    // Nor does a heartbeat it refused read as a dead link.
    ttp_net_on_peer_message_json(busy, 0, "0", "{\"type\":\"_heartbeat\"}", 0, 6500);
    ttp_net_liveness_json(busy, 0, 60000);
    refuse(60100);
    walkOf(ttp_net_liveness_json(busy, 0, 60000 + protocol::LIVENESS_HEARTBEAT_DEAD_MS + 1), "busy beat");
    check(!ttp_net_link_down(busy), "busy: a refused heartbeat costs no reconnect");

    // The room's code answered with a guest seat: another party has it now.
    ttp_net_on_close_json(busy, 0, 0, 1, 5, 0);
    ttp_net_on_open_json(busy);
    ttp_room_events_json(busy);
    literalEffects(walkOf(ttp_net_on_protocol_json(busy, 0, "joined",
                                                   "{\"room\":\"BUSY\",\"index\":3,\"peers\":[0,1,3]}", 0),
                          "joined as a guest"),
                   ops({bareEffect("clear-create-timer"), bareEffect("forget-room"),
                        peerEffect("clear-reconnect", 1), peerEffect("close-fastlane", 1),
                        bareEffect("connect-fresh")}),
                   "joined/guest-slot-is-another-party");
    check(std::strcmp(ttp_net_lobby_frame(busy, 0, "{}"), "") == 0,
          "joined as a guest: the other party hears nothing");
    ttp_room_dispose(busy);

    // A COLD BOOT is untouched: the crash-recovery join into a dead room has no
    // roster yet, so the refusal forgets and dials, exactly as before.
    const int cold = ttp_room_create("{\"liveness\":{\"graceMs\":1500}}");
    ttp_net_restore_room(cold, "OLDR", "");
    walkOf(ttp_net_on_open_json(cold), "cold open");
    check(std::strcmp(ttp_net_lobby_frame(cold, 0, "{}"), "") == 0,
          "cold restore: nothing is published before the relay's answer");
    literalEffects(walkOf(ttp_net_on_protocol_json(cold, 0, "error",
                                                   "{\"message\":\"Room not found\"}", 0),
                          "cold error"),
                   ops({bareEffect("forget-room"), bareEffect("connect-fresh")}),
                   "error/cold-boot-dead-room");
    ttp_room_dispose(cold);
  }

  ttp_room_dispose(twin.room);
  ttp_room_dispose(walkRoom);
  ttp_net_configure("");  // leave no configured chooser behind

  // ---- the vocabulary, against what the scenarios above actually emitted ----
  // A shell asserts its performer switch covers ttp_net_effect_ops_json at
  // boot, so an op a walk can raise but the table omits is a step silently
  // dropped mid-party. The table is the shipped claim; this is the evidence
  // for it that no reading of the code gives you.
  {
    const Value ops = parseOrNull(ttp_net_effect_ops_json(), "net effect ops");
    check(ops.type == Value::ARR && !ops.arr.empty(),
          "ttp_net_effect_ops_json is a non-empty array");
    for (const std::string& op : g_netOpsSeen) {
      bool listed = false;
      for (const Value& v : ops.arr) listed = listed || (v.type == Value::STR && v.str == op);
      check(listed, "netwalk op '" + op + "' is in ttp_net_effect_ops_json");
    }
    std::printf("  net choreography walks against the composed rules: %d ops raised, %d declared\n",
                (int)g_netOpsSeen.size(), (int)ops.arr.size());
  }
}

// ---------------------------------------------------------------------------
// The RACE-ORCHESTRATION walks (ttp_race.h) against the decision functions they
// sequence.
//
// Every entry point here takes LIVE HANDLES and answers an ordered effect list,
// so there is no JSON-taking spelling left for raceflow-corpus to be replayed
// down and none should be invented — raceflow_check replays it against
// race_flow.{h,cc} on every leg, which is where the rules are. What only this
// boundary can say is that a walk GATHERED the right inputs off the handles and
// SEQUENCED the rules in the right order.
//
// THE ORDER IS THE ASSERTION. race_flow.h's header names four constraints that
// live in the effect ORDER alone and are silent when wrong, so the primary
// comparison below is the op sequence of a walk's answer against
// race::key(...) over the Effects the same rule produces for the same state.
// That needs no second copy of the payload writer, which is the thing this file
// may not grow (it would freeze bytes here and go stale on the first shape
// change).
//
// THE WALKS ARE EXECUTORS, so that comparison has two adjustments and both are
// contract. The decision layer still answers the FULL corpus-pinned list; the
// walk PERFORMS the ops whose object lives behind the room — the cup series,
// the retained field, the pick's track — and answers only the rest. So the
// expected side is the rule's list MINUS the executor's own ops, and wherever a
// set-track stood, the net walk's tail (track-change, publish) is merged in
// place. What the executor DID is then asserted separately, and only in terms a
// shell could see: the stored series state, the retained field, the standings
// board's rows.
//
// Payloads are covered by naming the specific fields a marshaller can drop — a
// bot id emitted as a number, a null forceItem coerced to "", the opaque
// car-stats row lost, `deferred` flattened — plus the one byte equality the
// executor created: create-session's enriched `field` IS the rows the room
// retained moments earlier in the same walk.
// ---------------------------------------------------------------------------

// The op sequence of a walk's answer, and of a rule's Effects — what a mismatch
// prints. The rule's side lists the executor's ops too, which is why the two
// strings are NOT compared directly (see sameOps).
std::string opsOf(const Value& answer, const char* key = "effects") {
  std::string s;
  for (const Value& e : at(answer, key).arr)
    s += (s.empty() ? "" : ",") + json::str_field(e, "op");
  return s;
}
std::string opsOf(const race::Effects& es) {
  std::string s;
  for (const race::Effect& e : es) s += (s.empty() ? "" : ",") + std::string(race::key(e.op));
  return s;
}

// The ops the EXECUTOR performs against the room's stored series, retained
// field and pick — plus clear-item-cache, whose object is the session's ITEM
// outbox and which therefore has nothing left to do (ttp_race.cc says why).
// ttp_race.h promises none of them ever reaches a shell, which is what a
// shell's performer switch is written against — so the promise is spelled here
// and held to ttp_race_effect_ops_json, the export that makes it.
bool executorOp(race::Op op) {
  switch (op) {
    case race::Op::SET_FIELD:
    case race::Op::CLEAR_FIELD:
    case race::Op::CLEAR_ITEM_CACHE:
    case race::Op::APPLY_RACE_POINTS:
    case race::Op::SERIES_ADVANCE:
    case race::Op::CLEAR_SERIES:
    case race::Op::SET_TRACK_FROM_SERIES:
    case race::Op::SET_TRACK:
    case race::Op::SERIES_REKEY:
    case race::Op::REKEY_FIELD:
      return true;
    default:
      return false;
  }
}

// The NET vocabulary, read off its own export rather than re-listed: a race
// answer carries these wherever the executor ran a set-track, and the two
// vocabularies are disjoint, which is what makes the merge unambiguous.
bool netOp(const std::string& op) {
  static const std::vector<std::string> ops = [] {
    std::vector<std::string> v;
    Value parsed;
    std::string err;
    if (read_line(ttp_net_effect_ops_json(), parsed, &err))
      for (const Value& e : parsed.arr)
        if (e.type == Value::STR) v.push_back(e.str);
    return v;
  }();
  for (const std::string& s : ops) if (s == op) return true;
  return false;
}

// A walk's SHELL-FACING op sequence against the rule's own list: executor ops
// stripped, and a set-track standing for the (possibly empty) run of net-
// vocabulary ops the executor merged in its place.
// One of the answer's effect lists against the rule's own. `key` names which:
// the walks answer with TWO (see ttp_race.h's countdown gate), and they are
// compared SEPARATELY rather than concatenated — an op that drifted from one
// list to the other is exactly the mistake a shell would perform at the wrong
// moment, and a concatenation cannot see it.
void sameOpsIn(const Value& answer, const char* key, const race::Effects& want,
               const std::string& where) {
  const Value effects = at(answer, key);
  const size_t n = effects.type == Value::ARR ? effects.arr.size() : 0;
  const auto opAt = [&](size_t k) { return json::str_field(effects.arr[k], "op"); };
  size_t i = 0;
  bool ok = true;
  for (const race::Effect& e : want) {
    if (e.op == race::Op::SET_TRACK || e.op == race::Op::SET_TRACK_FROM_SERIES) {
      // The re-aim EXECUTED. Its tail merges here and may be empty — a re-aim
      // at the track already picked stores nothing and answers nothing.
      while (i < n && netOp(opAt(i))) i++;
      continue;
    }
    if (executorOp(e.op)) continue;   // performed behind the room, never answered
    if (i >= n || opAt(i) != race::key(e.op)) { ok = false; break; }
    i++;
  }
  check(ok && i == n, where + "\n  rule (executor ops included) " + opsOf(want) +
                          "\n  answer (shell-facing)          " + opsOf(answer, key));
}

void sameOps(const Value& answer, const race::Effects& want, const std::string& where) {
  sameOpsIn(answer, "effects", want, where);
}

// One drained session event, as the finish rule reads it — the same parse the
// shim does, needed here because the expected side routes the SAME events.
race::RaceEvent raceEventOf(const Value& e) {
  race::RaceEvent ev;
  ev.present = true;
  ev.type = json::str_field(e, "type");
  ev.id = json::id_of<race::Id>(e.find("id"));
  ev.item = json::str_field(e, "item");
  ev.finished = json::truthy(e.find("finished"));
  return ev;
}

// Keep the name/model check independent of skins. A fresh coat of paint
// alone must not count as a new field.
struct BotDeal {
  std::string cars;
  std::map<std::string, double> skins;
};

BotDeal botDeal(const Value& answer) {
  BotDeal out;
  for (const Value& e : at(answer, "effects").arr) {
    if (json::str_field(e, "op") != "create-session") continue;
    for (const Value& f : at(e, "field").arr) {
      if (!json::truthy(f.find("ai"))) continue;
      const Value skin = at(f, "skinIndex");
      check(skin.type == Value::NUM && skin.num >= 0 && skin.num < ttp::rt::kCarSkins &&
                std::trunc(skin.num) == skin.num,
            "every racing CPU has a selectable skin");
      out.cars += json::str_field(f, "name") + "/" + js_number_to_string(json::num_field(f, "carIndex")) + " ";
      out.skins.emplace(json::str_field(f, "peerIndex"), skin.num);
    }
  }
  return out;
}

void raceLiveWalks() {
  // ---- the world, configured FROM the structs the rules will be run over, so
  // the two cannot drift into different worlds and quietly agree about nothing.
  const Value personas = parseOrNull(ttp_race_personas_json(), "personas");
  Value carStats = Value::Arr();
  for (int i = 0; i < 12; i++) {
    Value row = Value::Obj();                 // opaque: the layer copies, never reads
    row.set("accel", Value::Num(1.0 + i * 0.01));
    carStats.push(std::move(row));
  }
  Value cupsJson = Value::Arr();
  {
    Value cup = Value::Obj();
    cup.set("id", Value::Str("beach"));
    cup.set("name", Value::Str("Beach"));
    Value tracks = Value::Arr();
    tracks.push(Value::Str("tidepool"));
    tracks.push(Value::Str("helix"));
    cup.set("tracks", std::move(tracks));
    cupsJson.push(std::move(cup));
  }
  // NO `personas` key, deliberately: absent means libttp-sim's own table, which
  // is what a shipping shell sends. `personas` above is that table read back
  // through the ABI, so the expected world below is built from the same source
  // the configure just defaulted to — and the demo cases are where the two are
  // held together.
  Value world = Value::Obj();
  world.set("fieldSize", Value::Num(4));
  world.set("carCount", Value::Num(12));
  world.set("colorCount", Value::Num(12));
  world.set("aiPrefix", Value::Str("ai-"));
  world.set("carStats", carStats);
  world.set("cups", cupsJson);
  const std::string worldJson = canonical_stringify(world);
  check(ttp_race_configure(worldJson.c_str()) == 1, "race walks: the world configured");

  // The gallery countdown's cup line: the track's place in its configured cup,
  // the last race named final, and none for a track in no cup.
  check(std::string(ttp_race_preview_cup_race_json("tidepool"))
            == "{\"key\":\"race_of\",\"of\":2,\"race\":1}",
        "preview cup line: a cup's first race is race 1 of its count");
  check(std::string(ttp_race_preview_cup_race_json("helix"))
            == "{\"key\":\"final_race\",\"of\":2,\"race\":2}",
        "preview cup line: a cup's last race is its final race");
  check(std::string(ttp_race_preview_cup_race_json("nowhere")) == "null",
        "preview cup line: a track in no cup has none");

  check(ttp_race_configure("not json") == 0, "a malformed world is refused");

  race::FieldWorld W;
  W.fieldSize = 4;
  W.carCount = 12;
  W.colorCount = 12;
  W.aiPrefix = "ai-";
  for (const Value& p : personas.arr)
    W.personas.push_back({json::str_field(p, "name"), json::num_field(p, "caution"),
                          json::num_field(p, "laneBias")});
  for (const Value& r : carStats.arr) W.carStats.push_back(r);
  const std::vector<race::Cup> CUPS = {{"beach", "Beach", {"tidepool", "helix"}}};

  // ---- the vocabulary, first: a shell proves its performer switch against it
  // AT BOOT, so it has to be derived from the enum and not a hand-kept mirror —
  // and it must now LEAVE OUT the executor's own ops, which never reach a shell
  // and would be an arm nobody could ever write.
  {
    const Value ops = parseOrNull(ttp_race_effect_ops_json(), "race effect ops");
    std::vector<std::string> want;
    for (int i = 0; i < race::OP_COUNT; i++) {
      const race::Op op = static_cast<race::Op>(i);
      if (!executorOp(op)) want.push_back(race::key(op));
    }
    check(ops.arr.size() == want.size(),
          "ttp_race_effect_ops_json declares every answerable op (" +
              std::to_string(ops.arr.size()) + " vs " + std::to_string(want.size()) + ")");
    bool inOrder = ops.arr.size() == want.size();
    for (size_t i = 0; inOrder && i < want.size(); i++)
      inOrder = ops.arr[i].type == Value::STR && ops.arr[i].str == want[i];
    check(inOrder, "…the enum minus the executor's own set, in the enum's order");
    check(want.size() < (size_t)race::OP_COUNT, "…and the executor really owns some of them");
  }

  // ---- the room the walks read: two connected seats and one dropped, so
  // connectedPlayers has something to leave out.
  ttp_net_configure(
      "{\"cars\":[{\"id\":\"dash\"}],\"colors\":[\"#f00\",\"#0f0\"],"
      "\"tracks\":[{\"id\":\"tidepool\",\"name\":\"Tidepool\",\"cup\":\"beach\"},"
      "{\"id\":\"helix\",\"name\":\"Helix\",\"cup\":\"beach\"}]}");
  const int room = ttp_room_create("{}");
  RoomFlow* flow = ttp_room_flow(room);
  if (room <= 0 || !flow) { fail("race walks: ttp_room_create returned no handle"); return; }
  ttp_room_add_player(room, "1", "{\"name\":\"Ada\",\"colorIndex\":0,\"carIndex\":2,\"ready\":true}");
  ttp_room_add_player(room, "2", "{\"name\":\"Bo\",\"colorIndex\":1,\"carIndex\":null,\"ready\":true}");
  ttp_room_add_player(room, "3", "{\"name\":\"Cy\",\"colorIndex\":3,\"ready\":true}");
  flow->markDisconnected(PeerId::Num(3));
  // The pick AND the shuffle bag the walks draw from, both behind this handle.
  ttp_net_init_pick(room, "tidepool", 1, 20260731);
  ttp_room_events_json(room);

  // The gathers, spelled as the walk spells them: the roster through the room
  // ABI, the pick through its own reader, the rule for who a race seats.
  const auto humansOf = [&](bool connectedOnly) {
    std::vector<race::Human> out;
    const std::vector<ui::RosterEntry> roster =
        rosterEntriesOf(parseOrNull(ttp_room_list_json(room), "roster"));
    const auto push = [&out](const ui::RosterEntry& e) {
      race::Human h;
      h.peerIndex = e.peerIndex;
      h.name = e.name;
      h.colorIndex = static_cast<int>(e.colorIndex);
      h.carIndex = e.carIndex;
      out.push_back(std::move(h));
    };
    if (connectedOnly) {
      for (const ui::RosterEntry* e : ui::connectedPlayers(roster)) push(*e);
    } else {
      for (const ui::RosterEntry& e : roster) push(e);
    }
    return out;
  };
  const auto startInputOf = [&](int sceneReady, std::vector<std::string> draws) {
    race::StartInput si;
    si.roomState = ui::roomStateOf(ttp_room_state(room));
    si.sceneReady = sceneReady != 0;
    const Value pick = parseOrNull(ttp_net_pick_json(room), "pick");
    si.selectedTrackId = json::opt_str<race::OptStr>(pick.find("trackId"));
    si.mode = json::str_field(pick, "mode");
    si.cupId = json::opt_str<race::OptStr>(pick.find("cupId"));
    si.trackId = json::str_field(pick, "trackId");
    si.randomRaces = json::num_field(pick, "randomRaces");
    si.cups = CUPS;
    si.players = humansOf(true);
    si.draws = std::move(draws);
    return si;
  };
  const auto launchRule = [&](double seed, double countdownSeconds, const char* forceItem) {
    race::LaunchInput li;
    li.players = humansOf(true);
    li.seed = seed;
    li.trackId = json::str_field(parseOrNull(ttp_net_pick_json(room), "pick"), "trackId");
    li.countdownSeconds = countdownSeconds;
    if (forceItem && *forceItem) li.forceItem = race::OptStr::Of(forceItem);
    li.world = W;
    return race::launchRace(li);
  };

  // ---- start_live: the four refusals -----------------------------------------
  // A refusal is asked BEFORE any draw and stands up no series, which is the
  // half of the contract nothing else can observe: a draw cannot be put back.
  const auto refusal = [&](int sceneReady, const char* where) {
    const std::string bagBefore = canonical_stringify(ttp_room_bag_value(room));
    const Value got = parseOrNull(
        ttp_race_start_live_json(room, sceneReady, 1, 3, nullptr, nullptr), where);
    const race::StartResult want = race::startRace(startInputOf(sceneReady, {}));
    check(json::str_field(got, "action") == "none" &&
              want.action == race::StartAction::NONE,
          std::string("start_live refuses (") + where + ")");
    check(json::str_field(got, "reason") == race::key(want.reason),
          std::string("start_live's reason is the rule's (") + where + "): " +
              json::str_field(got, "reason"));
    // KEY PRESENCE is the contract: a refusal carries `reason` and nothing else.
    check(!got.has("series") && !got.has("effects") && !got.has("drawsUsed"),
          std::string("…and carries no plan, effects or draw count (") + where + ")");
    check(std::string(ttp_race_series_state_json(room)) == "null",
          std::string("…and stood up no series (") + where + ")");
    check(canonical_stringify(ttp_room_bag_value(room)) == bagBefore,
          std::string("…and never touched the bag (") + where + ")");
  };
  refusal(0, "scene");
  ttp_room_transition_to(room, "countdown");
  ttp_room_events_json(room);
  refusal(1, "room-state");
  ttp_room_transition_to(room, "lobby");
  ttp_room_events_json(room);
  ttp_net_clear_pick(room);
  refusal(1, "no-track");
  ttp_net_init_pick(room, "tidepool", 1, 20260731);
  flow->markDisconnected(PeerId::Num(1));
  flow->markDisconnected(PeerId::Num(2));
  refusal(1, "no-players");
  flow->markReconnected(PeerId::Num(1));
  flow->markReconnected(PeerId::Num(2));
  ttp_room_events_json(room);
  // The same refusal on a pick that WOULD have drawn: the bag is untouched, so
  // the next race deals the card this one would have burnt.
  walkOf(ttp_net_on_peer_message_json(
             room, 0, "1", "{\"type\":\"select_mode\",\"mode\":\"random\",\"randomRaces\":2}", 0,
             900),
         "select random for the refusal");
  ttp_room_events_json(room);
  refusal(0, "scene, on a pick that draws");
  walkOf(ttp_net_on_peer_message_json(
             room, 0, "1", "{\"type\":\"select_mode\",\"mode\":\"track\",\"trackId\":\"tidepool\"}",
             0, 950),
         "back to a track pick");
  ttp_room_events_json(room);

  // The CPU fill each live start dealt (botDeal), compared across launches below.
  BotDeal trackDeal, cupDeal;

  // ---- start_live: a TRACK pick, one call, one answer ------------------------
  {
    const race::StartResult want = race::startRace(startInputOf(1, {}));
    check(want.action == race::StartAction::LAUNCH && !want.series.has,
          "premise: a track pick launches and commits to no series");
    const race::LaunchResult lr = launchRule(42, 3, nullptr);
    const Value got = parseOrNull(
        ttp_race_start_live_json(room, 1, 42, 3, nullptr, nullptr), "start track");
    check(json::str_field(got, "action") == "launch", "start_live launches a track pick");
    trackDeal = botDeal(got);
    check(!got.has("series") && !got.has("drawsUsed"),
          "…and the answer is action + effects, nothing else");
    sameOps(got, lr.effects, "start_live effects == race::launchRace");
    // THE SECOND LIST. start-countdown is held back for the shell to perform
    // once ttp_race_countdown_ready says the scene has settled, so the answer
    // carries it apart rather than at the tail of the walk above.
    sameOpsIn(got, "countdownEffects", lr.countdownEffects,
              "start_live countdownEffects == race::launchRace");
    check(std::string(ttp_race_series_state_json(room)) == "null",
          "a single race stores no series behind the room");

    // WHAT THE EXECUTOR DID. set-field never reaches a shell, so the only
    // statement about it is the state it moved: the room retains the rule's own
    // grid, in its order, with the opaque stats row intact.
    const Value retained = ttp_room_field_value(room);
    std::string wantIds, gotIds;
    for (const race::FieldEntry& f : lr.field)
      wantIds += canonical_stringify(f.peerIndex.toValue()) + " ";
    for (const Value& r : retained.arr) gotIds += canonical_stringify(at(r, "peerIndex")) + " ";
    check(gotIds == wantIds, "set-field was EXECUTED: the room retains the rule's grid\n  want " +
                                 wantIds + "\n  got  " + gotIds);
    bool statsSurvive = !retained.arr.empty();
    bool botIdsAreStrings = false;
    for (const Value& f : retained.arr) {
      statsSurvive = statsSurvive && at(f, "stats").type == Value::OBJ;
      if (json::truthy(f.find("ai"))) botIdsAreStrings = at(f, "peerIndex").type == Value::STR;
    }
    check(statsSurvive, "the opaque car-stats row survives into the retained field");
    check(botIdsAreStrings, "a bot's id is the STRING \"ai-0\" there too, never a number");
    // The grid rule itself, not just walk==rule agreement: the field array IS
    // the grid (index 0 = pole), and a fresh start sends every CPU out front
    // with the humans at the back.
    bool humansSeen = false, humansBehindCpu = !retained.arr.empty();
    for (const Value& f : retained.arr) {
      if (!json::truthy(f.find("ai"))) humansSeen = true;
      else if (humansSeen) humansBehindCpu = false;
    }
    check(humansSeen && humansBehindCpu,
          "a fresh start grids every CPU ahead of every human");

    // The payload fields a marshaller can quietly drop, on the one op that
    // still crosses — plus the enrichment the executor added to it.
    const Value effects = at(got, "effects");
    const Value* createSession = nullptr;
    for (const Value& e : effects.arr)
      if (json::str_field(e, "op") == "create-session") createSession = &e;
    check(createSession, "the launch carries create-session");
    if (createSession) {
      const Value bots = at(*createSession, "bots");
      bool ids = !bots.arr.empty();
      for (const Value& b : bots.arr) ids = ids && at(b, "peerIndex").type == Value::STR;
      check(ids, "a bot's id crosses as the STRING \"ai-0\", never a number");
      // tidepool is a Beach Cup track, the easiest cup: its CPU field
      // races at that tier's skill, resolved from the track by the launch.
      bool beachSkill = !bots.arr.empty();
      for (const Value& b : bots.arr) {
        const Value* sk = b.find("skill");
        beachSkill = beachSkill && sk && sk->type == Value::NUM && sk->num == ttp::aiSkillForTier(1);
      }
      check(beachSkill, "a Beach Cup race hands every CPU the tier-1 skill");
      // ...and each seat its share of the cup's mistake rate, none at the front.
      bool spread = !bots.arr.empty();
      for (size_t i = 0; i < bots.arr.size(); i++) {
        const Value* m = bots.arr[i].find("mistakes");
        const double want = ttp::aiSeatMistakes(TTP_CUPS[0].botMistakes, (int) i, (int) bots.arr.size());
        spread = spread && (want > 1 ? m && m->type == Value::NUM && m->num == want : !m);
      }
      check(spread, "a Beach Cup race spreads its cup's mistake rate over its CPU seats, front seat clean");
      check(at(*createSession, "forceItem").type == Value::NUL,
            "no ?item override crosses as null, not \"\"");
      check(json::str_field(*createSession, "trackId") == "tidepool",
            "create-session names the picked track");
      check(canonical_stringify(at(*createSession, "field")) == canonical_stringify(retained),
            "create-session is ENRICHED with the retained rows — the constructor input "
            "set-field used to carry");
    }

    // ?item and ?bots are per-launch hooks, so they must reach the rule. Re-run
    // from the same lobby state: a start is idempotent against the handles.
    const Value forced = parseOrNull(
        ttp_race_start_live_json(room, 1, 42, 3, "rocket", "1"), "start forced");
    race::LaunchInput li;
    li.players = humansOf(true);
    li.seed = 42;
    li.trackId = "tidepool";
    li.countdownSeconds = 3;
    li.forceItem = race::OptStr::Of("rocket");
    li.world = W;
    li.world.botCap = race::OptNum::Of(1);
    const race::LaunchResult lrForced = race::launchRace(li);
    sameOps(forced, lrForced.effects, "start_live with ?item and ?bots");
    sameOpsIn(forced, "countdownEffects", lrForced.countdownEffects,
              "start_live/forced countdownEffects");
    for (const Value& e : at(forced, "effects").arr)
      if (json::str_field(e, "op") == "create-session")
        check(json::str_field(e, "forceItem") == "rocket", "the ?item override rides through");
  }

  // ---- start_live: a RANDOM pick draws inside the walk ------------------------
  {
    // The host's random pick, through the walk that owns it. Both the pick's
    // card and the run's cards come off the room's bag now, so WHICH tracks
    // come up is never asserted — only that the bag moved and the series the
    // executor stood up carries what the rule asked for.
    walkOf(ttp_net_on_peer_message_json(
               room, 0, "1", "{\"type\":\"select_mode\",\"mode\":\"random\",\"randomRaces\":2}", 0,
               1000),
           "select random");
    ttp_room_events_json(room);
    const race::StartInput ask = startInputOf(1, {});
    const int need = race::drawsNeeded(ask.mode, ask.randomRaces);
    check(need > 0, "premise: a random pick needs draws");
    // The op SEQUENCE turns on how many cards a start spends, never on which,
    // so the expected side runs the rule over placeholder draws.
    const race::StartResult want =
        race::startRace(startInputOf(1, std::vector<std::string>(need, "tidepool")));
    check(want.action == race::StartAction::LAUNCH && want.series.has,
          "premise: a random run commits to a series");

    const std::string bagBefore = canonical_stringify(ttp_room_bag_value(room));
    const Value got = parseOrNull(
        ttp_race_start_live_json(room, 1, 7, 3, nullptr, nullptr), "start random");
    check(json::str_field(got, "action") == "launch", "start_live launches a random run");
    check(!got.has("series") && !got.has("drawsUsed"),
          "…with no plan and no draw count on the answer — both are the room's now");
    const race::LaunchResult lrRandom = launchRule(7, 3, nullptr);
    sameOps(got, lrRandom.effects, "start_live/random effects");
    sameOpsIn(got, "countdownEffects", lrRandom.countdownEffects,
              "start_live/random countdownEffects");
    check(canonical_stringify(ttp_room_bag_value(room)) != bagBefore,
          "…and the walk spent its draws on the room's own bag");

    // The series STOOD UP behind the room, in the shape the rule planned.
    const Value st = parseOrNull(ttp_race_series_state_json(room), "series state");
    check(st.type == Value::OBJ, "start_live stored the series behind the room");
    check(json::truthy(st.find("endless")) ==
              (want.series.series.kind == race::SeriesKind::RANDOM_ENDLESS),
          "…endless exactly when the rule's plan says so");
    check(at(st, "cup").find("id") && json::str_field(at(st, "cup"), "id") ==
                                          want.series.series.cupId,
          "…under the plan's own cup id");
    check(at(at(st, "cup"), "tracks").arr.size() == want.series.series.tracks.size(),
          "…holding as many drawn cards as the rule asked for");

    // A CUP start resolves its tracks out of the configured world, not out of
    // the bag: same shape, no draw.
    walkOf(ttp_net_on_peer_message_json(
               room, 0, "1", "{\"type\":\"select_mode\",\"mode\":\"cup\",\"cupId\":\"beach\"}", 0,
               1100),
           "select cup");
    ttp_room_events_json(room);
    const std::string bagBeforeCup = canonical_stringify(ttp_room_bag_value(room));
    const Value cupStart = parseOrNull(
        ttp_race_start_live_json(room, 1, 9, 3, nullptr, nullptr), "start cup");
    check(json::str_field(cupStart, "action") == "launch", "a cup pick launches at once");
    // The CPU fill is DEALT from the start's seed: another seed, another field
    // of cars and personas — and inside one field no persona name repeats.
    cupDeal = botDeal(cupStart);
    check(!cupDeal.cars.empty() && cupDeal.cars != trackDeal.cars,
          "a fresh start deals the CPU fill anew\n  seed 42: " + trackDeal.cars + "\n  seed 9:  " + cupDeal.cars);
    {
      std::vector<std::string> names;
      for (const Value& e : at(cupStart, "effects").arr)
        if (json::str_field(e, "op") == "create-session")
          for (const Value& f : at(e, "field").arr)
            if (json::truthy(f.find("ai"))) names.push_back(json::str_field(f, "name"));
      std::sort(names.begin(), names.end());
      check(!names.empty() && std::adjacent_find(names.begin(), names.end()) == names.end(),
            "no two CPU seats share a persona name");
    }
    check(canonical_stringify(ttp_room_bag_value(room)) == bagBeforeCup,
          "…drawing nothing: a cup's circuits are the configured world's");
    const Value cupSt = parseOrNull(ttp_race_series_state_json(room), "cup series state");
    check(json::str_field(at(cupSt, "cup"), "id") == "beach" &&
              json::str_field(at(cupSt, "cup"), "name") == "Beach",
          "the stored series is the configured cup, name and all");
    check(json::num_field(cupSt, "raceCount") == 2 && json::num_field(cupSt, "raceIndex") == 0,
          "…standing on its first race");
    check(json::str_field(cupSt, "currentTrack") == "tidepool" &&
              json::str_field(cupSt, "nextTrack") == "helix",
          "…with the cup's own circuits in order");
  }

  // ---- advance_live: the cup chain, launch folded in --------------------------
  // The cup the previous block started is still behind the room, standing on
  // race 1 of 2.
  {
    ttp_room_transition_to(room, "countdown");
    ttp_room_transition_to(room, "playing");
    ttp_room_transition_to(room, "results");
    ttp_room_events_json(room);

    const auto advanceRule = [&](int sceneReady) {
      const Value st = parseOrNull(ttp_race_series_state_json(room), "series state");
      race::AdvanceInput ai;
      ai.roomState = ui::roomStateOf(ttp_room_state(room));
      ai.hasSeries = st.type == Value::OBJ;
      ai.seriesFinished = json::truthy(st.find("finished"));
      ai.sceneReady = sceneReady != 0;
      ai.players = humansOf(false);   // every seat: a seat is reserved for the cup
      return race::advanceSeriesRace(ai);
    };
    // The verdict AND, on an advance, the whole RESULTS -> COUNTDOWN sequence:
    // the launch's own effects follow the advance's in one answer. Its track is
    // predicted from the series' `nextTrack` BEFORE the call, which is the
    // statement that the executor re-aimed the pick at the cup's next circuit.
    // As a fresh start this seed would give ai-0 a different skin from seed 9.
    constexpr int advanceSeed = 13;
    const auto sameAdvance = [&](int sceneReady, const char* where) {
      const Value before = parseOrNull(ttp_race_series_state_json(room), "series before");
      const std::string next = json::str_field(before, "nextTrack");
      const race::AdvanceResult want = advanceRule(sceneReady);
      race::Effects expected = want.effects;
      race::Effects expectedTail;
      if (want.action == race::AdvanceAction::ADVANCE) {
        race::LaunchInput li;
        li.players = humansOf(true);
        li.seed = advanceSeed;
        li.trackId = next;
        li.countdownSeconds = 3;
        li.world = W;
        // The chained grid: the previous race's finish order, read off the
        // stored series exactly as the walk reads it (advance() moves only
        // raceIndex, so either side of the call answers the same).
        if (const ttp::CupSeries* sp = ttp_gp_series(ttp_room_series(room)))
          li.gridOrder = sp->lastRaceOrder();
        race::LaunchResult lrChain = race::launchRace(li);
        for (race::Effect& e : lrChain.effects) expected.push_back(std::move(e));
        expectedTail = std::move(lrChain.countdownEffects);
      }
      const Value got = parseOrNull(
          ttp_race_advance_live_json(room, sceneReady, advanceSeed, 3, nullptr, nullptr), where);
      check(json::str_field(got, "action") == race::key(want.action),
            std::string("advance_live's action is the rule's (") + where + "): " +
                json::str_field(got, "action"));
      sameOps(got, expected, std::string("advance_live effects (") + where + ")");
      sameOpsIn(got, "countdownEffects", expectedTail,
                std::string("advance_live countdownEffects (") + where + ")");
      if (want.action != race::AdvanceAction::ADVANCE) return got;
      // What the executor did: the series moved on, the pick follows it, and
      // the launch that rode along names the circuit the series now sits on.
      const Value after = parseOrNull(ttp_race_series_state_json(room), "series after");
      check(json::num_field(after, "raceIndex") == json::num_field(before, "raceIndex") + 1,
            std::string("…series-advance was EXECUTED (") + where + ")");
      check(json::str_field(after, "currentTrack") == next,
            "…leaving the series on the circuit it named next");
      check(json::str_field(parseOrNull(ttp_net_pick_json(room), "pick"), "trackId") == next,
            "…and set-track-from-series re-aimed the room's pick at it");
      for (const Value& e : at(got, "effects").arr)
        if (json::str_field(e, "op") == "create-session")
          check(json::str_field(e, "trackId") == next, "…which is what the launch races on");
      return got;
    };
    // prepare_next: the circuit that advance is about to need. The handle form
    // only gathers, so it is the rule over the same state, spelled out.
    const auto samePrepare = [&](const char* sceneTrack, int sceneBuilt, const char* where) {
      const Value st = parseOrNull(ttp_race_series_state_json(room), "series state");
      race::PrepareInput in;
      in.roomState = ui::roomStateOf(ttp_room_state(room));
      in.seriesFinished = json::truthy(st.find("finished"));
      in.nextTrackId = json::str_field(st, "nextTrack");
      in.sceneTrackId = sceneTrack ? sceneTrack : "";
      in.sceneBuilt = sceneBuilt != 0;
      const race::OptStr want = race::prepareNext(in);
      const std::string spelled = want.has ? "{\"trackId\":\"" + want.v + "\"}" : "null";
      const std::string got = ttp_race_prepare_next_live_json(room, sceneTrack, sceneBuilt);
      check(got == spelled, std::string("prepare_next == race::prepareNext (") + where + "): " + got);
      return got;
    };
    check(samePrepare("tidepool", 1, "mid-cup") == "{\"trackId\":\"helix\"}",
          "a settled intermission owes the cup's next circuit");
    samePrepare("helix", 1, "its scene is up");
    samePrepare("tidepool", 0, "no scene");
    samePrepare(nullptr, 1, "no track named");
    sameAdvance(0, "the scene is not built");
    // Returning players can leave fewer CPU seats. The survivors keep
    // their identity and skin despite the new race seed.
    const BotDeal midDeal = botDeal(sameAdvance(1, "mid-cup"));
    check(!midDeal.cars.empty() && cupDeal.cars.compare(0, midDeal.cars.size(), midDeal.cars) == 0,
          "a cup's next race keeps each CPU seat's dealt name and car\n  start:   " + cupDeal.cars +
              "\n  advance: " + midDeal.cars);
    for (const auto& [id, skin] : midDeal.skins) {
      const auto first = cupDeal.skins.find(id);
      check(first != cupDeal.skins.end() && first->second == skin, id + " keeps its skin across the cup");
    }
    // Race 2 of 2 banked: a cup is over once its LAST race is applied, so the
    // chain stops rather than looping.
    ttp_gp_apply_race(ttp_room_series(room), "[{\"playerId\":1,\"rank\":1,\"finished\":true}]",
                      "[{\"peerIndex\":1,\"name\":\"Ada\",\"colorIndex\":0,\"ai\":false}]", nullptr);
    check(json::truthy(parseOrNull(ttp_race_series_state_json(room), "state").find("finished")),
          "premise: the stored cup is finished");
    check(samePrepare("helix", 1, "the cup is over") == "null", "a finished cup owes no scene");
    sameAdvance(1, "the cup is over");
    // No series at all: the same walk, one input short.
    ttp_room_store_series(room, 0);
    check(std::string(ttp_race_series_state_json(room)) == "null",
          "premise: the room holds no series");
    check(samePrepare("helix", 1, "no series at all") == "null", "a single race owes no scene");
    sameAdvance(1, "no series at all");

    // ---- the chained grid: the previous race's finish order ------------------
    // A fresh 2-race cup with race 1 banked in a deliberately shuffled order
    // (a bot on pole, a human winning nothing): the chained launch must grid
    // exactly that order, and sameAdvance holds the walk to the rule.
    {
      const int gp = ttp_gp_create(
          "{\"id\":\"beach\",\"name\":\"Beach\",\"tracks\":[\"tidepool\",\"helix\"]}", 0);
      ttp_room_store_series(room, gp);
      ttp_gp_apply_race(gp,
                        "[{\"playerId\":2,\"rank\":1,\"finished\":true},"
                        "{\"playerId\":\"ai-1\",\"rank\":2,\"finished\":true},"
                        "{\"playerId\":1,\"rank\":3,\"finished\":true},"
                        "{\"playerId\":\"ai-0\",\"rank\":4,\"finished\":false}]",
                        "[{\"peerIndex\":2,\"name\":\"Bo\",\"colorIndex\":1,\"ai\":false}]",
                        nullptr);
      const Value got = sameAdvance(1, "chained grid");
      const Value retained = ttp_room_field_value(room);
      std::string ids;
      for (const Value& f : retained.arr)
        ids += canonical_stringify(at(f, "peerIndex")) + " ";
      // Cy (seat 3) is DROPPED and still rides: a seat is reserved for the
      // whole cup, so the chained race seats it too — at the back, having no
      // finish to grid by — and the four-car grid takes one bot fewer.
      check(ids == "2 1 \"ai-0\" 3 ",
            "a chained race grids on the previous finish order (DNF included), "
            "a dropped seat included\n  got  " + ids);
      // The SCENE roster is NOT the grid: it keeps the build's humans-then-bots
      // order even with a bot on pole. Stage's rebuild signature and the
      // reroster fast path are order-sensitive, so a grid-ordered roster would
      // force a full rebuild of the scene prepared under the intermission board
      // (and shuffle the split cells by finish order) at every chained start.
      for (const Value& e : at(got, "effects").arr) {
        if (json::str_field(e, "op") != "reset-scene-cars") continue;
        bool seenAi = false, stable = true;
        for (const Value& c : at(e, "cars").arr) {
          if (!json::truthy(c.find("cell"))) seenAi = true;
          else if (seenAi) stable = false;
        }
        check(stable, "the chained launch's scene roster keeps the built order");
      }
      ttp_room_store_series(room, 0);
    }
  }

  // ---- return_live: the way out, with its own draws protocol -----------------
  {
    const auto returnRule = [&](std::vector<std::string> draws) {
      race::ReturnInput ri;
      ri.roomState = ui::roomStateOf(ttp_room_state(room));
      const Value pick = parseOrNull(ttp_net_pick_json(room), "pick");
      ri.mode = json::str_field(pick, "mode");
      ri.cupId = json::opt_str<race::OptStr>(pick.find("cupId"));
      ri.trackId = json::opt_str<race::OptStr>(pick.find("trackId"));
      ri.cups = CUPS;
      ri.draws = std::move(draws);
      return race::returnToLobby(ri);
    };
    // From the lobby it is a no-op, and a no-op MUST NOT advance the bag.
    ttp_room_transition_to(room, "lobby");
    ttp_room_events_json(room);
    {
      const std::string bagBefore = canonical_stringify(ttp_room_bag_value(room));
      const Value got = parseOrNull(ttp_race_return_live_json(room), "return noop");
      check(json::str_field(got, "action") == "none", "return_live from the lobby is a no-op");
      check(at(got, "effects").arr.empty(), "…and performs nothing");
      check(canonical_stringify(ttp_room_bag_value(room)) == bagBefore, "…and draws nothing");
    }
    // Mid-race, on a RANDOM pick: the pick re-rolls out of the room's bag, in
    // the same walk. Which card it lands on is the shuffle's, so the expected
    // side runs the rule over a placeholder draw — the op sequence is the same
    // either way — and the re-aim is asserted through the pick it stored.
    walkOf(ttp_net_on_peer_message_json(
               room, 0, "1", "{\"type\":\"select_mode\",\"mode\":\"random\",\"randomRaces\":2}", 0,
               1200),
           "select random for return");
    ttp_room_transition_to(room, "countdown");
    ttp_room_transition_to(room, "playing");
    ttp_room_events_json(room);
    // A live cup on the way out, so the exit's clear-series has something to
    // cancel — every exit route cancels a running cup.
    ttp_room_store_series(
        room,
        ttp_gp_create("{\"id\":\"beach\",\"name\":\"Beach\",\"tracks\":[\"tidepool\",\"helix\"]}",
                      0));

    const int need = race::returnDrawsNeeded(
        json::str_field(parseOrNull(ttp_net_pick_json(room), "pick"), "mode"));
    check(need > 0, "premise: a random room re-rolls on the way back");
    const std::string bagBefore = canonical_stringify(ttp_room_bag_value(room));
    // What the bag WILL deal, read off a scratch room holding a copy of it —
    // the one way to name the card a walk is about to draw without pinning the
    // shuffle. It makes the re-aim below an equality, not a plausibility.
    std::string nextCard;
    {
      const int scratch = ttp_room_create("{}");
      ttp_room_store_bag(scratch, ttp_room_bag_value(room));
      nextCard = ttp_live_bag_draw(scratch);
      ttp_room_dispose(scratch);
    }
    check(!nextCard.empty(), "premise: the bag has a card to deal");
    const race::ReturnResult want = returnRule({"tidepool"});
    const Value got = parseOrNull(ttp_race_return_live_json(room), "return");
    check(json::str_field(got, "action") == "return", "return_live returns from a live race");
    check(!got.has("trackSwap") && !got.has("drawsUsed"),
          "…with no track swap or draw count on the answer — the executor performed both");
    sameOps(got, want.effects, "return_live effects");
    check(canonical_stringify(ttp_room_bag_value(room)) != bagBefore,
          "…spending the re-roll on the room's bag");
    check(std::string(ttp_race_series_state_json(room)) == "null",
          "…and cancelling the running cup on the way out");
    // The re-aim: the pick the next lobby opens on IS the card the bag was
    // holding. Where that differs from what was already picked, the net walk's
    // own tail is merged into this answer and names it; where it does not, the
    // set-track no-ops and the tail is legitimately empty.
    check(json::str_field(parseOrNull(ttp_net_pick_json(room), "pick"), "trackId") == nextCard,
          "…and the room's pick is re-aimed at the card the bag dealt");
    std::string aimed;
    for (const Value& e : at(got, "effects").arr)
      if (json::str_field(e, "op") == "track-change") aimed = json::str_field(e, "trackId");
    check(aimed.empty() || aimed == nextCard,
          "…which is what the merged set-track tail told the shell about");

    // Ending the PARTY takes nothing and is a frozen order.
    sameOps(parseOrNull(ttp_race_end_party_json(), "end party"), race::endParty(),
            "end_party effects");
  }

  // ---- the boot cover ---------------------------------------------------------
  // The ui corpus is frozen and predates this rule, so the table is asserted
  // here instead. What matters is the ASYMMETRY: welcome is exempt because it
  // stands on the paper diorama, while the two boards that are chrome over a
  // live 3D view owe a cover until that view has painted.
  {
    const auto cover = [&](const char* screen, int painted) {
      return std::string(ttp_ui_cover(screen, painted));
    };
    check(cover("lobby", 0) == "boot", "cover: the lobby waits for its first frame");
    check(cover("race", 0) == "boot", "cover: so does a race");
    check(cover("welcome", 0) == "none",
          "cover: welcome is exempt — it stands on the diorama, not on the 3D");
    for (const char* s : { "welcome", "lobby", "race", "", "nonsense" }) {
      check(cover(s, 1) == "none",
            std::string("cover: a painted scene owes nothing (") + s + ")");
    }
    check(cover("", 0) == "none" && cover("nonsense", 0) == "none",
          "cover: an unknown board is the root and covers nothing");
    // The ABI spells the same answer the rule does, for every pair.
    for (const char* s : { "welcome", "lobby", "race", "nonsense" }) {
      for (int p : { 0, 1 }) {
        check(cover(s, p) == ui::key(ui::coverFor(ui::screenOf(s), p != 0)),
              std::string("cover: the ABI is the rule's own answer (") + s + ")");
      }
    }
  }

  // ---- the countdown gate -----------------------------------------------------
  // The export the deferred countdown hangs on. Two things are gated here and
  // neither is visible from the rule alone: that it reads the PRESENT series
  // rather than the loop's (on a display link the loop's cadence is a flat vsync
  // period all through the assembly, so a shell gated on it would never wait),
  // and that the backstop outranks everything but the race's own pause.
  {
    // THE PRESENT SERIES IS FOLDED FROM tMs, not from the interval argument
    // (perf_stats.cc's foldPresents), so a feed whose clock does not actually
    // advance by the gap it claims describes a perfectly steady box whatever it
    // passes. Every tick here carries its own cost forward.
    double clock = 1000.0;
    const auto tick = [&](double ms) {
      clock += ms;
      ttp_perf_sample(clock, ms, 1, -1, -1);
    };
    const auto feed = [&](int n, double presentMs) {
      // Warm-up is filtered inside the monitor, so a window needs more than a
      // handful of ticks before it says anything.
      for (int i = 0; i < n; ++i) tick(presentMs);
    };
    ttp_perf_reset();
    check(ttp_race_countdown_ready(0, 0, 1, 0) == 0, "gate: no build, no window, no go");
    check(ttp_race_countdown_ready(0, 1, 1, 0) == 0, "gate: a built scene with no frames waits");
    check(ttp_race_countdown_ready(0, 1, 0, 0) == 1,
          "gate: a shell that never measures waits on the build alone");
    check(ttp_race_countdown_ready(0, 0, 1, race::kSceneWarmCapMs) == 1,
          "gate: the backstop starts a race whose scene never arrived");

    ttp_perf_reset();
    feed(60, 16.7);
    check(ttp_race_countdown_ready(0, 1, 1, 100) == 1, "gate: a settled window goes");
    check(ttp_race_countdown_ready(0, 0, 1, 100) == 0,
          "…but never before the build itself has returned");

    // ASSEMBLY, as it actually arrives: steady frames with stalls among them.
    // The spread is what separates it from racing, so this must NOT pass while a
    // 60 Hz box is still paying compile and upload costs.
    ttp_perf_reset();
    for (int i = 0; i < 60; ++i) tick(i % 6 == 0 ? 300.0 : 16.7);
    check(ttp_race_countdown_ready(0, 1, 1, 100) == 0, "gate: an assembling scene waits");
    check(ttp_race_countdown_ready(0, 1, 1, race::kSceneWarmCapMs) == 1,
          "…and is released by the backstop rather than held forever");

    // A SLOW BOX IS NOT AN ASSEMBLING ONE. Four cells on the reference Android
    // box cost well over a budget every frame; steadily over it is a race that
    // should start, which is why the rule reads spread and not share.
    ttp_perf_reset();
    feed(60, 33.4);
    check(ttp_race_countdown_ready(0, 1, 1, 100) == 1,
          "gate: steadily over budget still goes — the test is spread, not speed");

    // A PAUSED LAUNCH NEVER COUNTS DOWN, read off the handle. The session is
    // built (pauseRace's own gather builds it inside the gate) and paused as the
    // freeze plan pauses it. The control arm is the same handle unpaused: a
    // gate that ignored the pause passes it and fails the two after.
    ttp_perf_reset();
    feed(60, 16.7);
    const int sess = ttp_session_begin("tidepool", 7u, 3, nullptr);
    ttp_add_human(sess, "1", nullptr);
    check(ttp_session_engine(sess) != nullptr, "gate: the launch's session builds");
    check(ttp_race_countdown_ready(sess, 1, 1, 100) == 1, "gate: an unpaused launch goes");
    ttp_pause(sess);
    check(ttp_race_countdown_ready(sess, 1, 1, 100) == 0,
          "gate: a paused launch waits, however settled its scene");
    check(ttp_race_countdown_ready(sess, 1, 0, race::kSceneWarmCapMs) == 0,
          "…and the pause outranks the backstop");
    // Agreement: the export is race::countdownReady over the handle's pause
    // and the window it reads, for both pause states and both sides of the cap.
    for (int p : {1, 0}) {
      if (!p) ttp_resume(sess);
      const ttp::rt::perf::Readout r = ttp::rt::perf::monitor().fold();
      for (double ms : {100.0, race::kSceneWarmCapMs})
        check(ttp_race_countdown_ready(sess, 0, 1, ms) ==
                  (race::countdownReady(p != 0, false, true, r.present.n, r.present.p50,
                                        r.present.p95, ms) ? 1 : 0),
              "gate: the export is race::countdownReady over the live pause");
    }
    // The clock ran on through the pause: a resume past the cap goes at once.
    check(ttp_race_countdown_ready(sess, 0, 1, race::kSceneWarmCapMs) == 1,
          "gate: resumed past the backstop, the countdown goes at once");
    ttp_dispose(sess);
    ttp_perf_reset();
  }

  // ---- pause / resume ---------------------------------------------------------
  {
    const int sess = ttp_session_begin("tidepool", 7u, 3, nullptr);
    ttp_add_human(sess, "1", nullptr);
    ttp_session_start(sess, 3);
    const auto pauseInput = [&](int s, int paused, int autoPaused, int raceEnded) {
      race::PauseInput pi;
      pi.hasSession = s != 0;
      pi.paused = paused != 0;
      pi.autoPaused = autoPaused != 0;
      pi.raceEnded = raceEnded != 0;
      pi.roomState = ui::roomStateOf(ttp_room_state(room));
      return pi;
    };
    for (int s : {sess, 0})
      for (int p = 0; p <= 1; p++)
        for (int ap = 0; ap <= 1; ap++)
          for (int re = 0; re <= 1; re++) {
            const race::PauseInput in = pauseInput(s, p, ap, re);
            const Value gotP = parseOrNull(ttp_race_pause_live_json(s, room, p, ap, re), "pause");
            const race::PauseResult wantP = race::pauseRace(in);
            check(json::str_field(gotP, "action") == race::key(wantP.action),
                  "pause_live's verdict is race::pauseRace's");
            sameOps(gotP, wantP.effects, "pause_live effects");
            const Value gotR = parseOrNull(ttp_race_resume_live_json(s, room, p, ap, re), "resume");
            const race::PauseResult wantR = race::resumeRace(in);
            check(json::str_field(gotR, "action") == race::key(wantR.action),
                  "resume_live's verdict is race::resumeRace's");
            sameOps(gotR, wantR.effects, "resume_live effects");
          }
    ttp_dispose(sess);
  }

  // ---- the lobby attract demo -------------------------------------------------
  {
    race::FieldWorld lobby = W;
    lobby.demoSeed = json::num_field(ttp_room_bag_value(room), "seed");
    const std::vector<race::DemoEntry> want = race::buildDemoField(humansOf(false), lobby);
    const Value got = parseOrNull(ttp_race_demo_live_json(room, "tidepool", nullptr), "demo");
    check(at(got, "field").arr.size() == want.size(),
          "demo_live seats the whole attract grid, dropped seats included");
    check(json::str_field(got, "sig") == race::demoSig(want, "tidepool"),
          "…and its signature is race::demoSig over that field");
    bool ids = at(got, "field").arr.size() == want.size();
    for (size_t i = 0; ids && i < want.size(); i++)
      ids = json::str_field(at(got, "field").arr[i], "id") == want[i].id &&
            json::str_field(at(at(got, "field").arr[i], "persona"), "name") ==
                want[i].persona.name &&
            json::truthy(at(got, "field").arr[i], "player") == want[i].player;
    check(ids, "…with the demo ids, the by-grid-index personas and the player marks the rule assigns");
    // A player KEEPS their car: whatever they pick, it is the slot they sit in
    // that is re-dressed, and beside it at most the CPU cars whose livery came
    // or went. Every livery is on the grid once throughout.
    {
      race::FieldWorld fw = W;
      fw.demoSeed = 5;
      const auto grid = [&](int color, int car) {
        race::Human a, b;
        a.peerIndex = race::Id::Num(1); a.name = "Ann"; a.colorIndex = color; a.carIndex = race::OptNum::Of(car);
        b.peerIndex = race::Id::Num(3); b.name = "Bo"; b.colorIndex = 6; b.carIndex = race::OptNum::Of(6);
        return race::buildDemoField({ a, b }, fw);
      };
      bool stays = true, once = true, models = true, skins = true;
      const auto first = grid(0, 0);
      auto changed = first;
      changed[1].skinIndex = 0;
      const auto original = race::demoSig(changed, "tidepool");
      changed[1].skinIndex = 1;
      check(race::demoSig(changed, "tidepool") != original,
            "demo: switching from Original to a custom skin changes the render signature");
      for (int color = 0; color < fw.colorCount; color++) {
        if (color == 6) continue;
        const auto f = grid(color, 3);
        std::vector<int> worn;
        for (size_t i = 0; i < f.size(); i++) {
          stays = stays && f[i].player == (i == 0 || i == 2);
          once = once && std::find(worn.begin(), worn.end(), f[i].colorIndex) == worn.end();
          worn.push_back(f[i].colorIndex);
          if (f[i].player) continue;
          models = models && f[i].carIndex.v == first[i].carIndex.v && f[i].skinIndex == first[i].skinIndex;
          skins = skins && f[i].skinIndex >= 0 && f[i].skinIndex < ttp::rt::kCarSkins;
        }
        stays = stays && f[0].name == "Ann" && f[0].colorIndex == color && f[2].name == "Bo";
      }
      check(stays, "demo: a new colour keeps the player in the car they had");
      check(once, "demo: …and no two cars share a livery for it");
      check(models, "demo: …and no CPU car changes model or skin over it");
      check(skins, "demo: every CPU has a selectable skin");
      fw.demoSeed = 6;
      bool other = false;
      const auto f = grid(0, 0);
      for (size_t i = 0; i < f.size(); i++) other = other || f[i].skinIndex != first[i].skinIndex;
      check(other, "demo: another seed deals other skins");
      // Off the live room: the skins hold while the bag they were dealt from
      // is drawn on.
      for (int seed : {0, 424242}) {
        const int r = ttp_room_create("{}");
        ttp_net_init_pick(r, nullptr, 1, seed);
        const auto preview = [&](const char* track) {
          return parseOrNull(ttp_race_demo_live_json(r, track, nullptr), "demo cars");
        };
        const Value before = preview("tidepool");
        for (int i = 0; i < 40; i++) ttp_live_bag_draw(r);
        check(!at(before, "field").arr.empty() && canonical_stringify(before) == canonical_stringify(preview("tidepool")),
              "demo_live: a room's lobby cars keep their skins as the bag moves on");

        // On this four-car grid peers 1 and 5 want the same slot. When 1
        // leaves, 5 must stay put and the CPU must drive 1's last pick.
        ttp_room_add_player(r, "1", R"({"name":"Ann","colorIndex":0,"carIndex":6,"skinIndex":2})");
        ttp_room_add_player(r, "5", R"({"name":"Bo","colorIndex":1,"carIndex":4,"skinIndex":1})");
        preview("tidepool");
        ttp_room_set_field(r, "1", "colorIndex", "3");
        ttp_room_set_field(r, "5", "colorIndex", "0");
        const Value joined = preview("tidepool");
        ttp_net_on_protocol_json(r, 0, "peer_left", R"({"index":1})", 0);
        Value expected = at(joined, "field");
        Value& car = expected.arr.at(0);
        car.set("name", at(at(car, "persona"), "name"));
        car.set("player", Value::Bool(false));
        for (const char* track : {"tidepool", "helix"}) {
          const Value left = preview(track);
          check(canonical_stringify(at(left, "field")) == canonical_stringify(expected),
                "demo_live: only the driver changes, even across a track change");
          check(json::str_field(left, "sig") != json::str_field(joined, "sig"),
                "demo_live: the shell sees the player marker disappear");
        }
        ttp_room_set_field(r, "5", "colorIndex", "3");
        const Value painted = preview("helix");
        const auto& cars = at(painted, "field").arr;
        check(json::num_field(cars.at(1), "colorIndex") == 3 &&
                  json::num_field(cars.at(0), "colorIndex") != 3 &&
                  json::num_field(cars.at(0), "carIndex") == 6 &&
                  json::num_field(cars.at(0), "skinIndex") == 2,
              "demo_live: a player can take the freed colour without replacing the CPU's car");

        // Start before a pending preview refresh, then leave mid-race.
        // The final pick (including the original skin) wins over the older frame.
        ttp_net_on_peer_message_json(r, 0, "5", R"({"type":"set_car","carIndex":2,"skinIndex":0})", 0, 0);
        ttp_room_transition_to(r, "countdown");
        ttp_room_transition_to(r, "playing");
        ttp_net_on_protocol_json(r, 0, "peer_left", R"({"index":5})", 0);
        ttp_room_transition_to(r, "lobby");
        ttp_net_state_change_apply_json(r, "lobby", 0);
        const Value finalCar = at(preview("tidepool"), "field").arr.at(1);
        check(!json::truthy(finalCar, "player") && json::num_field(finalCar, "carIndex") == 2 &&
                  json::num_field(finalCar, "skinIndex", -1) == 0 && json::num_field(finalCar, "colorIndex") == 3,
              "demo_live: the last race pick survives even when the preview never drew it");
        ttp_net_on_close_json(r, 1, 0, 0, 0, 0);
        check(canonical_stringify(preview("tidepool")) == canonical_stringify(before),
              "demo_live: ending the party clears its picks on a reused room handle");
        ttp_room_dispose(r);
      }
    }
    // tidepool is a Beach Cup track: the demo drives at the skill a race
    // there hands its CPU fill (the launch case asserts the same tier).
    const Value* skill = got.find("skill");
    check(skill && skill->type == Value::NUM && skill->num == ttp::aiSkillForTier(1) && skill->num < 1,
          "demo_live answers the Beach Cup's CPU skill for a Beach Cup track");
    // The ladder: each cup's CPU races stronger than the cup before it, and
    // none at the full bot. Two cups on one step share their front bot, and
    // the one with the harder tracks then reads as the easier cup.
    bool ladder = true;
    double below = 0;
    for (const CupDef& cup : TTP_CUPS) {
      const Value demo = parseOrNull(ttp_race_demo_live_json(room, cup.tracks[0], nullptr), "demo cup");
      const Value* sk = demo.find("skill");
      const double s = sk && sk->type == Value::NUM ? sk->num : -1;
      ladder = ladder && s > below && s < 1;
      below = s;
    }
    check(ladder, "every cup's CPU skill rises from the cup before it and stays under the full bot");
    // The signature must move with the TRACK, or a cup change would keep the
    // stale grid on screen.
    check(json::str_field(parseOrNull(ttp_race_demo_live_json(room, "helix", nullptr), "demo2"),
                          "sig") != json::str_field(got, "sig"),
          "a different track is a different signature");
    // The world above was configured with NO `personas` key, so those names
    // came from libttp-sim's own table — the single source a shipping shell
    // never sends. W's personas are that table read back through
    // ttp_race_personas_json, and the grid just agreed with it.
    check(!personas.arr.empty() && !want.empty(),
          "…off the default persona table, which is what `personas: absent` means");

    // An explicit list still OVERRIDES, which is what the conformance corpus's
    // synthetic world rides on.
    Value one = Value::Obj();
    one.set("name", Value::Str("Solo"));
    one.set("caution", Value::Num(0.5));
    one.set("laneBias", Value::Num(0.25));
    Value overridden = world;
    Value ps = Value::Arr();
    ps.push(one);
    overridden.set("personas", std::move(ps));
    check(ttp_race_configure(canonical_stringify(overridden).c_str()) == 1,
          "a world with its own persona list is accepted");
    bool allSolo = true;
    const Value od = parseOrNull(ttp_race_demo_live_json(room, "tidepool", nullptr), "demo solo");
    for (const Value& e : at(od, "field").arr)
      allSolo = allSolo && json::str_field(at(e, "persona"), "name") == "Solo";
    check(allSolo && !at(od, "field").arr.empty(),
          "…and every seat drives on it — the override reaches the rule");

    // An UNCONFIGURED field size seats nobody: 0, not a plausible 4, so a boot
    // that never ran cannot produce a real-looking all-CPU grid.
    check(ttp_race_configure("{\"carCount\":12,\"colorCount\":12}") == 1,
          "a world with no fieldSize is accepted");
    race::FieldWorld none;
    none.carCount = 12;
    none.colorCount = 12;
    none.personas = W.personas;   // absent means the default table, as above
    const size_t humans = humansOf(false).size();
    check(race::buildDemoField(humansOf(false), none).size() == humans,
          "premise: fieldSize 0 tops the grid up with nobody");
    check(at(parseOrNull(ttp_race_demo_live_json(room, "tidepool", nullptr), "demo bare"),
             "field").arr.size() == humans,
          "…and the walk seats the humans and no CPU at all");
    check(ttp_race_configure(worldJson.c_str()) == 1, "the real world configured back");
  }

  // ---- auto_pause_live: the ui rule plus the race layer's effects -------------
  {
    const int sess = ttp_session_begin("tidepool", 7u, 3, nullptr);
    ttp_add_human(sess, "1", nullptr);
    ttp_add_human(sess, "3", nullptr);
    ttp_add_bot(sess, "\"ai-0\"", 1.0, 0.0, 1u, nullptr);
    ttp_session_start(sess, 3);

    const auto autoPauseRule = [&](int s, int raceEnded) {
      ui::AutoPauseInput in;
      in.hasSession = s != 0;
      in.raceEnded = raceEnded != 0;
      in.roomState = ui::roomStateOf(ttp_room_state(room));
      const Value ids = s ? parseOrNull(ttp_car_ids_json(s), "car ids") : Value::Arr();
      for (const Value& idV : ids.arr) {
        const ui::Id id = json::id_of<ui::Id>(&idV);
        in.carIds.push_back(id);
        if (flow->has(id)) in.seatedIds.add(id);
      }
      if (s) in.aiIds.add(ui::Id::Str("ai-0"));
      const bool allDisc = ui::autoPauseAsksParticipants(in) &&
                           (ttp_net_link_down(room) ||
                            ttp_room_all_participants_disconnected_synced(room, s) != 0);
      const ui::AutoPauseDecision d = ui::autoPause(in, allDisc);
      race::AutoPauseDecision rd;
      rd.present = true;
      rd.action = ui::key(d.action);
      rd.autoPaused = d.hasAutoPaused && d.autoPaused;
      return race::autoPauseEffects(rd);
    };
    const auto sameAutoPause = [&](int s, int ended, const char* where) {
      sameOps(parseOrNull(ttp_race_auto_pause_live_json(s, room, ended), where),
              autoPauseRule(s, ended), std::string("auto_pause_live effects (") + where + ")");
    };
    sameAutoPause(sess, 0, "playing, one racer dropped");
    flow->markDisconnected(PeerId::Num(1));
    sameAutoPause(sess, 0, "playing, every racer dropped");
    sameAutoPause(sess, 1, "results overlay up");
    sameAutoPause(0, 0, "no session");
    flow->markReconnected(PeerId::Num(1));
    ttp_room_events_json(room);
    // OUR OWN link down reads as every participant gone: the race freezes
    // rather than running blind, and thaws on the relay's answer.
    {
      check(!ttp_net_link_down(room), "premise: the link is up");
      const Value plain = parseOrNull(ttp_net_on_close_json(room, 0, 0, 1, 5, 0), "plain close");
      check(json::str_field(plain.find("effects")->arr[1], "op") == "set-link",
            "a plain close raises set-link");
      check(ttp_net_link_down(room), "a plain close marks the link down");
      const Value frozen = parseOrNull(ttp_race_auto_pause_live_json(sess, room, 0),
                                       "auto_pause with the link down");
      bool pausedOn = false;
      for (const Value& e : frozen.find("effects")->arr)
        if (json::str_field(e, "op") == "set-auto-paused") pausedOn = json::truthy(e.find("on"));
      check(pausedOn, "auto_pause_live freezes the race while the link is down");
      sameAutoPause(sess, 0, "playing, link down");
      const Value back = parseOrNull(
          ttp_net_on_protocol_json(room, 0, "created", "{\"room\":\"LINK\"}", 0), "created");
      bool relinked = false;
      for (const Value& e : back.find("effects")->arr)
        if (json::str_field(e, "op") == "set-link")
          relinked = json::str_field(e, "state") == "connected";
      check(relinked, "created answers set-link connected once the link was down");
      check(!ttp_net_link_down(room), "created marks the link up");
      sameAutoPause(sess, 0, "playing, link back");
      ttp_room_events_json(room);
    }
    ttp_dispose(sess);
  }

  // ---- forfeit_live / rekey_live: the removal happens INSIDE the walk ---------
  {
    const int sess = ttp_session_begin_field(
        "tidepool", 7u, 3, nullptr,
        "[{\"peerIndex\":1},{\"peerIndex\":2},{\"peerIndex\":\"ai-0\"}]",
        "[{\"peerIndex\":\"ai-0\",\"caution\":1,\"laneBias\":0,\"seed\":1}]");
    ttp_session_start(sess, 3);
    check(ttp_has_car(sess, "2") == 1, "premise: seat 2 holds a car");

    const Value f1 = parseOrNull(ttp_race_forfeit_live_json(sess, "2"), "forfeit");
    check(ttp_has_car(sess, "2") == 0, "forfeit_live removed the car itself");
    sameOps(f1, race::forfeitCar(true, race::Id::Num(2)), "forfeit_live effects (removed)");
    const Value f2 = parseOrNull(ttp_race_forfeit_live_json(sess, "2"), "forfeit again");
    sameOps(f2, race::forfeitCar(false, race::Id::Num(2)),
            "forfeit_live effects (there was no car)");
    sameOps(parseOrNull(ttp_race_forfeit_live_json(0, "2"), "forfeit no session"),
            race::forfeitCar(false, race::Id::Num(2)), "forfeit_live with no race");

    // A cup with a banked race behind the room, and the retained field that
    // race was run with: the two objects a rekey has to move.
    ttp_room_store_series(
        room, ttp_gp_create("{\"id\":\"beach\",\"name\":\"Beach\",\"tracks\":[\"tidepool\"]}", 0));
    const char* kRekeyField =
        "[{\"peerIndex\":1,\"name\":\"Ada\",\"colorIndex\":0,\"ai\":false},"
        "{\"peerIndex\":\"ai-0\",\"name\":\"Alpha\",\"colorIndex\":4,\"ai\":true}]";
    ttp_room_store_field(room, parseOrNull(kRekeyField, "rekey field"));
    ttp_gp_apply_race(ttp_room_series(room),
                      "[{\"playerId\":1,\"rank\":1,\"finished\":true}]", kRekeyField, nullptr);
    const auto standingIds = [&]() {
      std::string s;
      for (const Value& r : at(parseOrNull(ttp_race_series_state_json(room), "series"),
                               "standings").arr)
        s += canonical_stringify(at(r, "playerId")) + " ";
      return s;
    };
    const auto fieldIds = [&]() {
      std::string s;
      for (const Value& r : ttp_room_field_value(room).arr)
        s += canonical_stringify(at(r, "peerIndex")) + " ";
      return s;
    };
    check(standingIds() == "1 " && fieldIds() == "1 \"ai-0\" ",
          "premise: the cup banked a race for seat 1 and the room retains its field");

    const Value r1 = parseOrNull(ttp_race_rekey_live_json(sess, room, "1", "9"), "rekey");
    check(ttp_has_car(sess, "9") == 1 && ttp_has_car(sess, "1") == 0,
          "rekey_live moved the car itself");
    sameOps(r1, race::rekeyCarPlayer(true, true, race::Id::Num(1), race::Id::Num(9)),
            "rekey_live effects (a car moved, a series is live)");
    // series-rekey and rekey-field are EXECUTED, so what is observable is that
    // the banked points followed the player and the retained row followed the
    // seat — the board a phone reads has to say the same thing.
    check(standingIds() == "9 ",
          "series-rekey was EXECUTED: the banked points followed (" + standingIds() + ")");
    check(fieldIds() == "9 \"ai-0\" ",
          "rekey-field was EXECUTED: the retained row followed (" + fieldIds() + ")\n  field " +
              canonical_stringify(ttp_room_field_value(room)) +
              "\n  Value::set APPENDS (canonical.h) — a row that already names peerIndex ends up "
              "naming it twice and every find() keeps the OLD id. ttp_race.cc's REKEY_FIELD arm "
              "has to replace the existing key.");
    // And a phone's board is dressed from the repaired rows: seat 9 now wears
    // the name the retained field carried for seat 1.
    std::string named;
    const Value board = parseOrNull(ttp_ui_standings_live_json(sess, room, 0, nullptr, 10000),
                                    "board after rekey");
    for (const Value& r : at(board, "order").arr)
      if (canonical_stringify(at(r, "playerId")) == "9") named = json::str_field(r, "name");
    check(named == "Ada", "…and the standings board dresses seat 9 from them (" + named + ")");

    const Value r2 = parseOrNull(ttp_race_rekey_live_json(sess, room, "9", "8"), "rekey again");
    sameOps(r2, race::rekeyCarPlayer(true, true, race::Id::Num(9), race::Id::Num(8)),
            "rekey_live effects (the cup follows the player)");
    check(standingIds() == "8 " && fieldIds() == "8 \"ai-0\" ",
          "…both objects moved again");
    // Banked points follow the PLAYER, so the series rekey still fires with no
    // car behind the seat — on an id nothing holds, it moves nothing.
    const Value r2b = parseOrNull(ttp_race_rekey_live_json(sess, room, "1", "6"), "rekey no car");
    sameOps(r2b, race::rekeyCarPlayer(true, false, race::Id::Num(1), race::Id::Num(6)),
            "rekey_live effects (no car, but the cup still follows the player)");
    check(standingIds() == "8 " && fieldIds() == "8 \"ai-0\" ",
          "…and an id nobody holds moves neither object");
    // No series behind the room: the walk is the same, one input short.
    ttp_room_store_series(room, 0);
    const Value r3 = parseOrNull(ttp_race_rekey_live_json(sess, room, "8", "7"), "rekey no series");
    sameOps(r3, race::rekeyCarPlayer(false, true, race::Id::Num(8), race::Id::Num(7)),
            "rekey_live effects (no series)");
    ttp_dispose(sess);
  }

  // ---- events_live: the drain, its routing and its results -------------------
  //
  // The walk drains the queue, so the expected side cannot read the same events
  // after it. A SECOND session built identically stays bit-identical under
  // identical driving (beginFieldMatchesManualPath is the same trick), so its
  // ttp_events_json is the oracle for what the walk just consumed.
  {
    const char* kField = "[{\"peerIndex\":1},{\"peerIndex\":\"ai-0\"}]";
    const char* kBots = "[{\"peerIndex\":\"ai-0\",\"caution\":1,\"laneBias\":0,\"seed\":1}]";
    const int live = ttp_session_begin_field("tidepool", 7u, 3, nullptr, kField, kBots);
    const int twin = ttp_session_begin_field("tidepool", 7u, 3, nullptr, kField, kBots);
    ttp_session_start(live, 1);
    ttp_session_start(twin, 1);
    const double kInterMs = ttp_race_intermission_ms();
    check(kInterMs == race::INTERMISSION_MS,
          "the timing budget reads back as race_flow's own");

    // The series half of the end-of-race rule, read off the room BEFORE the
    // walk runs (the walk banks against it, and an expectation composed
    // afterwards would be reading the executor's own work back).
    bool hasSeries = false, seriesFinished = false;
    const auto readSeries = [&]() {
      const Value st = parseOrNull(ttp_race_series_state_json(room), "series state");
      hasSeries = st.type == Value::OBJ;
      seriesFinished = json::truthy(st.find("finished"));
    };
    readSeries();
    check(!hasSeries, "premise: no cup behind the room for the countdown pass");
    check(ttp_room_board_value(room).type == Value::NUL,
          "premise: the room retains no standings board yet");

    // The expected effects for whatever the twin drained, routed the way the
    // walk routes them — the three lifecycle beats to their own rules, the rest
    // through the ordinary-event filter.
    const auto expectedFor = [&](const Value& events, int audioReady,
                                 int fastForwarding, double nowMs) {
      race::Effects all;
      for (const Value& e : events.arr) {
        const std::string type = json::str_field(e, "type");
        race::Effects es;
        if (type == "_countdown") {
          es = race::countdownTick(json::num_field(e, "n"));
        } else if (type == "_raceStart") {
          es = race::raceStart("tidepool", audioReady != 0);
        } else if (type == "_raceEnd") {
          race::EndRaceInput ei;
          ei.hasSeries = hasSeries;
          ei.seriesFinished = seriesFinished;
          ei.intermissionMs = kInterMs;
          ei.nowMs = nowMs;
          es = race::endRace(ei);
        } else {
          const bool allDone = type == "finish" && !fastForwarding &&
                               ttp_live_humans_all_done(twin, room);
          es = race::raceEvent(raceEventOf(e), fastForwarding != 0, allDone);
        }
        for (race::Effect& x : es) all.push_back(std::move(x));
      }
      return all;
    };

    int beats = 0, gos = 0, songs = 0;
    for (int f = 0; f < 120; f++) {
      ttp_update(live, 1000.0 / 60.0);
      ttp_update(twin, 1000.0 / 60.0);
      const Value drained = parseOrNull(ttp_events_json(twin), "twin events");
      const Value got = parseOrNull(
          ttp_race_events_live_json(live, room, 1, 0, kInterMs, f * 16.0),
          "events_live");
      sameOps(got, expectedFor(drained, 1, 0, f * 16.0), "events_live effects");
      // The GO beat's song is the session's own track, read off the handle:
      // no shell passes it in any more.
      for (const Value& e : at(got, "effects").arr) {
        if (json::str_field(e, "op") != "start-music") continue;
        songs++;
        check(json::str_field(e, "track") == "tidepool",
              "start-music names the session's own track, got '" + json::str_field(e, "track") + "'");
      }
      for (const Value& e : drained.arr) {
        if (json::str_field(e, "type") != "_countdown") continue;
        beats++;
        if (json::num_field(e, "n") == 0) gos++;
      }
      // THE NEVER-RAISE-A-FIRST-BOARD RULE, which used to be three shells'
      // hasStandings() gate: nothing crosses the line during a countdown, so
      // nothing may be retained — a board is what raises a phone's results
      // overlay, and one here pops it over every wheel mid-count.
      check(ttp_room_board_value(room).type == Value::NUL,
            "no board is retained before anyone has crossed the line");
    }
    check(beats >= 2 && gos == 1,
          "the countdown beats were routed, GO among them (" + std::to_string(beats) +
              " beats, " + std::to_string(gos) + " GO)");
    check(songs == 1, "the GO beat started the music once (" + std::to_string(songs) + ")");
    // The queue really empties: a second drain with nothing behind it. That
    // answer is a short-circuit literal, so it is held to the bytes the full
    // walk would stringify for no effects; the Android shell skips its parse on
    // exactly those bytes.
    const std::string emptyRaw =
        ttp_race_events_live_json(live, room, 1, 0, kInterMs, 9000);
    const Value empty = parseOrNull(emptyRaw.c_str(), "events_live empty");
    check(at(empty, "effects").arr.empty(), "a drained queue answers no effects");
    Value noEffects = Value::Obj();
    noEffects.set("effects", Value::Arr());
    check(emptyRaw == canonical_stringify(noEffects),
          "the empty drain is byte-identical to the canonical {effects:[]}");

    // The end of the race, with a cup behind the room. NOTHING about the result
    // rows leaves this call any more: the points are BANKED and the standings
    // board is COMPOSED AND RETAINED inside the drain, so neither
    // apply-race-points nor the rows reach a shell. The gates are therefore
    // both on stored state — the room's series moved exactly as an independent
    // series driven with the same rows does, and the room's board IS the board
    // the composition export answers for those same rows.
    const char* kCup = "{\"id\":\"beach\",\"name\":\"Beach\",\"tracks\":[\"tidepool\",\"helix\"]}";
    const char* kFieldRows =
        "[{\"peerIndex\":1,\"name\":\"Ada\",\"colorIndex\":0,\"ai\":false},"
        "{\"peerIndex\":\"ai-0\",\"name\":\"Alpha\",\"colorIndex\":4,\"ai\":true}]";
    ttp_room_store_series(room, ttp_gp_create(kCup, 0));
    ttp_room_store_field(room, parseOrNull(kFieldRows, "launch field"));
    readSeries();
    check(hasSeries && !seriesFinished, "premise: a live cup on its first race");
    const int oracle = ttp_gp_create(kCup, 0);

    for (const char* id : {"1", "\"ai-0\""}) {
      ttp_force_finish(live, id, 12.5);
      ttp_force_finish(twin, id, 12.5);
    }
    ttp_update(live, 1000.0 / 60.0);
    ttp_update(twin, 1000.0 / 60.0);
    const Value drained = parseOrNull(ttp_events_json(twin), "twin end events");
    const Value ended = parseOrNull(
        ttp_race_events_live_json(live, room, 1, 0, kInterMs, 10000),
        "events_live end");
    sameOps(ended, expectedFor(drained, 1, 0, 10000), "events_live effects at the flag");
    check(!ended.has("results"),
          "the answer carries no results rider — the rows never leave C++");
    check(opsOf(ended).find("show-results") != std::string::npos,
          "…and the endRace composition is in the effects: by the time the race "
          "ENDS the flourish has already been raced, so the board goes up here");
    check(opsOf(ended).find("hold-cars") == std::string::npos,
          "…and the freeze is NOT an effect: this walk runs off the event the "
          "resolving burst raises, so a hold here would land after the teleport");

    // The rows the executor had to hand: the _raceEnd beat's own results object,
    // off the twin's drain. Both halves of the end-of-race walk are gated
    // against it — the banking below and the retained board after that.
    Value endRows = Value::Null();
    for (const Value& e : drained.arr) {
      if (json::str_field(e, "type") != "_raceEnd") continue;
      const Value* r = e.find("results");
      if (r) endRows = at(*r, "results");
    }
    check(endRows.type == Value::ARR && !endRows.arr.empty(),
          "premise: the race end carried its ranked rows");

    // The banking, against a series nothing else touched. The field is the
    // room's retained copy, which is the other thing the executor had to hand.
    ttp_gp_apply_race(oracle, canonical_stringify(endRows).c_str(), kFieldRows, nullptr);
    const std::string banked = ttp_race_series_state_json(room);
    check(banked == ttp_gp_state_json(oracle),
          "apply-race-points was EXECUTED inside the drain\n  want " +
              std::string(ttp_gp_state_json(oracle)) + "\n  got  " + banked);
    check(banked.find("\"points\"") != std::string::npos &&
              banked.find("\"points\":0") == std::string::npos,
          "…and the standings really carry this race's points");

    // THE BOARD WAS COMPOSED AND RETAINED, and it is the SAME board the
    // composition export answers for these rows — byte for byte, because both
    // sides are that export's own encoder. This is the whole statement of the
    // retained slot's correctness: the walk gathers what a shell used to gather
    // and stores it where the lobby frame reads it.
    Value wrapped = Value::Obj();
    wrapped.set("results", endRows);
    const std::string wantBoardBytes = ttp_ui_standings_live_json(
        live, room, 1, canonical_stringify(wrapped).c_str(), kInterMs);
    check(canonical_stringify(ttp_room_board_value(room)) == wantBoardBytes,
          "the final board was RETAINED behind the room\n  want " + wantBoardBytes +
              "\n  got  " + canonical_stringify(ttp_room_board_value(room)));
    check(!ttp_room_board_value(room).has("settled"),
          "…and it carries no `settled` until the reveal lands");

    // …and the intermission is armed off the END's clock, which is the far side
    // of the flourish — a chained race gets its whole budget rather than the
    // flourish eating into it.
    for (const Value& e : at(ended, "effects").arr) {
      if (json::str_field(e, "op") != "arm-intermission") continue;
      check(json::num_field(e, "deadline") == 10000 + kInterMs,
            "the intermission deadline is measured from the race's END");
    }

    // THE FLAG, the near side of the flourish: the cards go up and the phones
    // get the board, and NOTHING freezes or ends. A shell performs this, holds
    // the session's end open, and keeps updating.
    {
      // The flag fires BEFORE the end, so no board is out yet: the one the
      // phones read through the flourish is the flag's own. Clear the end's
      // board to stand in for that moment, and put it back for the checks below.
      const Value endBoard = ttp_room_board_value(room);
      ttp_room_store_board(room, Value::Null());
      const Value flag = parseOrNull(ttp_race_flag_live_json(live, room), "flag");
      const Value flagBoard = ttp_room_board_value(room);
      check(flagBoard.type == Value::OBJ && json::truthy(flagBoard.find("over")),
            "the flag RETAINS a final board, so the last human home leaves the wheel "
            "at the flag rather than at the end (" + canonical_stringify(flagBoard) + ")");
      ttp_room_store_board(room, endBoard);
      const std::string ops = opsOf(flag);
      check(ops.find("paint-hud") != std::string::npos &&
                ops.find("broadcast-standings") != std::string::npos &&
                ops.find("arm-results") != std::string::npos,
            "the flag paints the cards, hands the phones the board and arms the end (" +
                ops + ")");
      check(ops.find("show-results") == std::string::npos &&
                ops.find("stop-music") == std::string::npos,
            "…and freezes nothing, shows nothing and silences nothing (" + ops + ")");
      for (const Value& e : at(flag, "effects").arr) {
        if (json::str_field(e, "op") != "arm-results") continue;
        check(json::num_field(e, "ms") == ttp::rt::race::FINISH_FLOURISH_MS,
              "…for the layer's own flourish");
      }
    }

    // The lobby frame INJECTS it: no shell mirrors the board, so `standings` on
    // the wire is the room's slot and nothing else. A `standings` key handed in
    // is dead — pass a decoy and watch the room's board win.
    {
      const Value frame = parseOrNull(
          ttp_net_lobby_frame(room, live,
                              "{\"paused\":false,\"soundOn\":false,\"standings\":\"decoy\"}"),
          "frame with a board out");
      check(canonical_stringify(at(at(frame, "data"), "standings")) == wantBoardBytes,
            "…and ttp_net_lobby_frame carries THAT board, not the caller's");
    }

    // The settle stamp: a cup that is NOT on its last race must not settle (the
    // phone stays on the race there), and the stamp PATCHES rather than
    // recomposes — every other key of the board is untouched.
    check(ttp_ui_settle_standings(room) == 0,
          "a mid-cup board never settles");
    check(canonical_stringify(ttp_room_board_value(room)) == wantBoardBytes,
          "…and a refused settle leaves the board exactly as it was");

    // A rename mid-board PATCHES the retained rows in place. Nothing else may
    // move: a recompose here would re-price the cup chip off a budget this walk
    // does not hold.
    {
      ttp_room_add_player(room, "1", "{\"name\":\"Ada\",\"colorIndex\":0}");
      const Value rn = parseOrNull(
          ttp_net_on_peer_message_json(room, live, "1",
                                       "{\"type\":\"hello\",\"name\":\"Zaza\"}", 0, 11000),
          "rename with a board out");
      check(opsOf(rn).find("player-renamed") != std::string::npos,
            "premise: that hello really was a rename (" + opsOf(rn) + ")");
      Value want = parseOrNull(wantBoardBytes.c_str(), "board before the rename");
      Value rows = at(want, "order");
      for (Value& r : rows.arr)
        if (canonical_stringify(at(r, "playerId")) == "1") r.set("name", Value::Str("Zaza"));
      want.set("order", std::move(rows));
      check(canonical_stringify(ttp_room_board_value(room)) == canonical_stringify(want),
            "a rename PATCHES the retained board's rows and nothing else\n  want " +
                canonical_stringify(want) + "\n  got  " +
                canonical_stringify(ttp_room_board_value(room)));
    }

    // The statechange walk drops it — a store now, not an effect a shell mirrors.
    {
      ttp_room_transition_to(room, "lobby");
      ttp_room_events_json(room);
      const Value sc = parseOrNull(ttp_net_state_change_apply_json(room, "lobby", 12000),
                                   "statechange lobby");
      check(opsOf(sc).find("clear-standings") == std::string::npos &&
                opsOf(sc).find("publish") != std::string::npos,
            "the statechange walk spells no clear-standings, only the publish that "
            "carries the drop (" + opsOf(sc) + ")");
      check(ttp_room_board_value(room).type == Value::NUL,
            "…and the board behind the room is gone");
    }
    ttp_gp_dispose(oracle);
    ttp_dispose(live);
    ttp_dispose(twin);
  }

  // ---- the WORLD TOUR: one draw per cup, in cup order -------------------------
  {
    // A two-cup world of its own — the tour is about cup ORDER, and alpine
    // holding a single track makes the cup-restricted draw an equality rather
    // than a plausibility.
    ttp_net_configure(
        "{\"cars\":[{\"id\":\"dash\"}],\"colors\":[\"#f00\"],"
        "\"tracks\":[{\"id\":\"tidepool\",\"name\":\"Tidepool\",\"cup\":\"beach\"},"
        "{\"id\":\"helix\",\"name\":\"Helix\",\"cup\":\"beach\"},"
        "{\"id\":\"summit\",\"name\":\"Summit\",\"cup\":\"alpine\"}]}");
    Value w2 = Value::Obj();
    w2.set("fieldSize", Value::Num(4));
    w2.set("carCount", Value::Num(12));
    w2.set("colorCount", Value::Num(12));
    w2.set("aiPrefix", Value::Str("ai-"));
    w2.set("carStats", carStats);
    Value cups2 = Value::Arr();
    {
      Value beach = Value::Obj();
      beach.set("id", Value::Str("beach"));
      beach.set("name", Value::Str("Beach"));
      Value bt = Value::Arr();
      bt.push(Value::Str("tidepool"));
      bt.push(Value::Str("helix"));
      beach.set("tracks", std::move(bt));
      cups2.push(std::move(beach));
      Value alpine = Value::Obj();
      alpine.set("id", Value::Str("alpine"));
      alpine.set("name", Value::Str("Alpine"));
      Value atr = Value::Arr();
      atr.push(Value::Str("summit"));
      alpine.set("tracks", std::move(atr));
      cups2.push(std::move(alpine));
    }
    w2.set("cups", std::move(cups2));
    check(ttp_race_configure(canonical_stringify(w2).c_str()) == 1,
          "tour: the two-cup world configured");

    const int troom = ttp_room_create("{}");
    ttp_room_add_player(troom, "1",
                        "{\"name\":\"Ada\",\"colorIndex\":0,\"carIndex\":2,\"ready\":true}");
    ttp_net_init_pick(troom, nullptr, 1, 314159);
    ttp_room_events_json(troom);

    walkOf(ttp_net_on_peer_message_json(troom, 0, "1",
                                        "{\"type\":\"select_mode\",\"mode\":\"tour\"}", 0, 5000),
           "select tour");
    ttp_room_events_json(troom);
    const Value pick = parseOrNull(ttp_net_pick_json(troom), "tour pick");
    const std::string race1 = json::str_field(pick, "trackId");
    check(race1 == "tidepool" || race1 == "helix",
          "tour pick: race 1 is a BEACH draw (" + race1 + ")");
    check(json::num_field(pick, "randomRaces") == 2, "tour pick: the length is the cup count");

    // The ui race card for that pick: every chip undrawn — the card spoils
    // nothing, the beach draw included — exact spelling, the `cup` key
    // present only where a chip carries one.
    check(ttp_ui_configure(
              "{\"maxPlayers\":4,\"carCount\":12,"
              "\"cups\":[{\"id\":\"beach\",\"name\":\"Beach\",\"tracks\":[\"tidepool\",\"helix\"]},"
              "{\"id\":\"alpine\",\"name\":\"Alpine\",\"tracks\":[\"summit\"]}],"
              "\"catalog\":[{\"id\":\"tidepool\",\"name\":\"Tidepool\",\"cup\":\"beach\","
              "\"cupDifficulty\":1},"
              "{\"id\":\"helix\",\"name\":\"Helix\",\"cup\":\"beach\",\"cupDifficulty\":1},"
              "{\"id\":\"summit\",\"name\":\"Summit\",\"cup\":\"alpine\",\"cupDifficulty\":4}]}") ==
              1,
          "tour: the ui world configured");
    const std::string slot = ttp_ui_cup_slot_json(
        ("{\"mode\":\"tour\",\"cupId\":null,\"trackId\":\"" + race1 + "\",\"randomRaces\":2}")
            .c_str());
    const std::string wantSlot =
        "{\"cupId\":null,"
        "\"maps\":[{\"cup\":\"beach\",\"n\":1,\"trackId\":null},"
        "{\"cup\":\"alpine\",\"n\":2,\"trackId\":null}],"
        "\"name\":null,\"nameKey\":\"tour\",\"raceCount\":2,\"racesKey\":\"count\"}";
    check(slot == wantSlot, "tour: the race card spells the per-cup chips\n  want " + wantSlot +
                                "\n  got  " + slot);

    // The LIVE card peeks the order Start will race, and the peek does not
    // spend the bag. Ada is seated; a picked tour still advances on the lap.
    const std::string tourBag = canonical_stringify(ttp_room_bag_value(troom));
    const std::vector<std::string> order = ttp_live_preview_order(troom);
    const std::string roomSlot = ttp_ui_cup_slot_room_json(troom);
    check(canonical_stringify(ttp_room_bag_value(troom)) == tourBag,
          "tour: peeking the preview order leaves the bag byte-identical");
    // The shelf's mark off the same stored pick: the rule over the pick's own
    // card, per mode, and nothing marked once the pick is cleared.
    {
      const std::vector<ui::Cup> cups = {{"beach", "Beach", {"tidepool", "helix"}},
                                         {"alpine", "Alpine", {"summit"}}};
      const auto entry = [](const char* id, const char* name, const char* cup) {
        ui::CatalogEntry e;
        e.id = id;
        e.name = name;
        e.cup = ui::OptStr::Of(cup);
        return e;
      };
      const std::vector<ui::CatalogEntry> catalog = {
          entry("tidepool", "Tidepool", "beach"), entry("helix", "Helix", "beach"),
          entry("summit", "Summit", "alpine")};
      const Value tourPick = ttp_room_pick_value(troom);
      const auto markOf = [&](const char* pickJson, const char* preview, const char* previewName) {
        ttp_room_store_pick(troom, parseOrNull(pickJson, "shelf pick"));
        const Value p = ttp_room_pick_value(troom);
        ui::CupSlot s;
        const bool any = ui::cupSlot(ui::pickModeOf(json::opt_str<ui::OptStr>(p.find("mode"))),
                                     json::opt_str<ui::OptStr>(p.find("cupId")),
                                     json::opt_str<ui::OptStr>(p.find("trackId")),
                                     json::opt_num<ui::OptNum>(p.find("randomRaces")), cups, catalog, s);
        const ui::ShelfMark m = ui::shelfMark(
            any ? &s : nullptr, previewName ? ui::OptStr::Of(previewName) : ui::OptStr::None());
        Value want = Value::Obj();
        want.set("current", m.current.has ? Value::Str(m.current.v) : Value::Null());
        want.set("subtitle", m.subtitle.has ? Value::Str(m.subtitle.v) : Value::Null());
        const std::string got = ttp_ui_shelf_mark_room_json(troom, preview);
        check(got == canonical_stringify(want),
              std::string("shelf_mark == ui::shelfMark for ") + pickJson + "\n  got  " + got);
        return got;
      };
      check(markOf("{\"mode\":\"cup\",\"cupId\":\"beach\",\"trackId\":\"tidepool\"}", "helix", "Helix") ==
                "{\"current\":\"beach\",\"subtitle\":\"Helix\"}",
            "a cup pick marks its row and names the circuit on camera");
      markOf("{\"mode\":\"track\",\"trackId\":\"summit\"}", "helix", "Helix");
      markOf("{\"mode\":\"cup\",\"cupId\":\"beach\",\"trackId\":\"tidepool\"}", nullptr, nullptr);
      markOf("{\"mode\":\"random\",\"trackId\":\"helix\",\"randomRaces\":0}", "helix", "Helix");
      markOf("{\"mode\":\"tour\",\"trackId\":\"helix\",\"randomRaces\":2}", "helix", "Helix");
      check(markOf("{}", "helix", "Helix") == "{\"current\":null,\"subtitle\":null}",
            "no pick marks nothing");
      ttp_room_store_pick(troom, tourPick);
    }
    const Value live = parseOrNull(roomSlot.c_str(), "tour room slot");
    const Value liveMaps = at(live, "maps");
    check(order.size() == 2 && order[0] == race1 && order[1] == "summit",
          "tour: the preview order is race 1 then alpine");
    check(liveMaps.arr.size() == 2 && at(liveMaps.arr[0], "trackId").type == Value::NUL &&
              at(liveMaps.arr[1], "trackId").type == Value::NUL,
          "tour: the live card stays undrawn");
    auto demoAt = [&](const char* id, double lap, int index) {
      return parseOrNull(ttp_race_demo_next_json(troom, id, 0, lap, index), "tour demo_next");
    };
    const Value stayLap = demoAt(race1.c_str(), 1, 0);
    check(at(stayLap, "trackId").type == Value::NUL && json::num_field(stayLap, "index") == 0,
          "tour: lap 1 of race 1 stays, seated or not");
    const Value advance = demoAt(race1.c_str(), 2, 0);
    check(json::str_field(advance, "trackId") == "summit" && json::num_field(advance, "index") == 1,
          "tour: lap 2 advances to alpine");
    const Value again = demoAt(race1.c_str(), 2, 0);
    check(json::str_field(again, "trackId") == "summit" && json::num_field(again, "index") == 1,
          "tour: the same lap and index answer the same next circuit");
    const Value held = demoAt("summit", 1, 1);
    check(at(held, "trackId").type == Value::NUL && json::num_field(held, "index") == 1,
          "tour: lap 1 on the new circuit stays");
    check(canonical_stringify(ttp_room_bag_value(troom)) == tourBag,
          "tour: the preview advance drew nothing");

    // Start: the later races' draws are cup-restricted, and alpine has exactly
    // one track, so race 2 is an equality.
    const Value got = parseOrNull(ttp_race_start_live_json(troom, 1, 11, 3, nullptr, nullptr),
                                  "start tour");
    check(json::str_field(got, "action") == "launch", "a tour pick launches");
    const Value st = parseOrNull(ttp_race_series_state_json(troom), "tour series");
    check(st.type == Value::OBJ, "the tour stood a series up behind the room");
    check(json::str_field(at(st, "cup"), "id") == "tour" &&
              json::str_field(at(st, "cup"), "name") == "World Tour",
          "…named as the World Tour");
    check(!json::truthy(st.find("endless")), "…a fixed card, not an endless run");
    const Value tracks = at(at(st, "cup"), "tracks");
    check(tracks.arr.size() == 2 && tracks.arr[0].type == Value::STR &&
              tracks.arr[0].str == race1 && tracks.arr[1].type == Value::STR &&
              tracks.arr[1].str == "summit",
          "…race 1 is the beach draw, race 2 is ALPINE's own track — one per cup, in cup order");
    ttp_room_dispose(troom);
  }

  // ---- the LOCK: a locked cup refuses picks and never deals -------------------
  // The seam asks the SHIPPED cup list (a synthetic chooser cup can never lock),
  // so this chooser names the real locked id: on a fresh couch 'rooftop' is
  // locked, its cup and exact-track picks are silently refused, the tour skips
  // it, and the global bag deals around it. Loading a record with enough stars
  // on the other shipped cups opens all of it back up.
  {
    ttp_ui_progress_load(nullptr, 0);   // a fresh couch
    ttp_net_configure(
        "{\"cars\":[{\"id\":\"dash\"}],\"colors\":[\"#f00\"],"
        "\"tracks\":[{\"id\":\"tidepool\",\"name\":\"Tidepool\",\"cup\":\"beach\"},"
        "{\"id\":\"skyline\",\"name\":\"Skyline\",\"cup\":\"rooftop\"}]}");
    const int lroom = ttp_room_create("{}");
    ttp_room_add_player(lroom, "1",
                        "{\"name\":\"Ada\",\"colorIndex\":0,\"carIndex\":2,\"ready\":true}");
    ttp_net_init_pick(lroom, nullptr, 1, 271828);
    ttp_room_events_json(lroom);

    walkOf(ttp_net_on_peer_message_json(
               lroom, 0, "1", "{\"type\":\"select_mode\",\"mode\":\"cup\",\"cupId\":\"rooftop\"}",
               0, 5000),
           "select locked cup");
    // The slot itself exists from init_pick (it carries hasBag), so a refusal
    // reads as "no mode stored", not as a missing object.
    check(json::str_field(parseOrNull(ttp_net_pick_json(lroom), "pick after locked cup"), "mode")
              .empty(),
          "a locked cup pick is refused");
    walkOf(ttp_net_on_peer_message_json(
               lroom, 0, "1",
               "{\"type\":\"select_mode\",\"mode\":\"track\",\"trackId\":\"skyline\"}", 0, 5000),
           "select locked track");
    check(json::str_field(parseOrNull(ttp_net_pick_json(lroom), "pick after locked track"), "mode")
              .empty(),
          "a locked cup's exact track is refused too");

    walkOf(ttp_net_on_peer_message_json(lroom, 0, "1",
                                        "{\"type\":\"select_mode\",\"mode\":\"tour\"}", 0, 5000),
           "select tour under the lock");
    Value pick = parseOrNull(ttp_net_pick_json(lroom), "tour pick under the lock");
    check(json::num_field(pick, "randomRaces") == 1 &&
              json::str_field(pick, "trackId") == "tidepool",
          "the tour counts and draws only the unlocked cup");

    // The tour CARD under the lock: one chip per SHIPPED cup in ladder order,
    // the locked cup's as a `locked` teaser — exact spelling, the key present
    // only on the teaser, and raceCount staying the OPEN count.
    check(ttp_ui_configure(
              "{\"maxPlayers\":4,\"carCount\":12,"
              "\"cups\":[{\"id\":\"beach\",\"name\":\"Beach\",\"tracks\":[\"tidepool\"]},"
              "{\"id\":\"snow\",\"name\":\"Snow\",\"tracks\":[\"drift\"]},"
              "{\"id\":\"rooftop\",\"name\":\"Playroom\",\"tracks\":[\"skyline\"]}],"
              "\"catalog\":[{\"id\":\"tidepool\",\"name\":\"Tidepool\",\"cup\":\"beach\","
              "\"cupDifficulty\":1},"
              "{\"id\":\"drift\",\"name\":\"Drift\",\"cup\":\"snow\",\"cupDifficulty\":2},"
              "{\"id\":\"skyline\",\"name\":\"Skyline\",\"cup\":\"rooftop\","
              "\"cupDifficulty\":4}]}") == 1,
          "lock: the ui world configured");
    const std::string lslot = ttp_ui_cup_slot_json(
        "{\"mode\":\"tour\",\"cupId\":null,\"trackId\":\"tidepool\",\"randomRaces\":2}");
    const std::string wantL =
        "{\"cupId\":null,"
        "\"maps\":[{\"cup\":\"beach\",\"n\":1,\"trackId\":null},"
        "{\"cup\":\"snow\",\"n\":2,\"trackId\":null},"
        "{\"cup\":\"rooftop\",\"locked\":true,\"trackId\":null}],"
        "\"name\":null,\"nameKey\":\"tour\",\"raceCount\":2,\"racesKey\":\"count\"}";
    check(lslot == wantL, "lock: the tour card teases the locked cup\n  want " + wantL +
                              "\n  got  " + lslot);

    walkOf(ttp_net_on_peer_message_json(lroom, 0, "1",
                                        "{\"type\":\"select_mode\",\"mode\":\"random\"}", 0, 5000),
           "select random under the lock");
    pick = parseOrNull(ttp_net_pick_json(lroom), "random pick under the lock");
    check(json::str_field(pick, "trackId") == "tidepool",
          "the bag's deck holds only unlocked tracks, so the draw is an equality");

    check(ttp_ui_progress_load("{\"v\":1,\"cups\":{\"beach\":{\"best\":1},\"snow\":{\"best\":1},"
                               "\"backyard\":{\"best\":1},\"canyon\":{\"best\":1}}}",
                               0) == 1,
          "the unlocking record loads");
    walkOf(ttp_net_on_peer_message_json(
               lroom, 0, "1", "{\"type\":\"select_mode\",\"mode\":\"cup\",\"cupId\":\"rooftop\"}",
               0, 5000),
           "select the now-unlocked cup");
    pick = parseOrNull(ttp_net_pick_json(lroom), "pick after unlock");
    check(json::str_field(pick, "mode") == "cup" &&
              json::str_field(pick, "cupId") == "rooftop" &&
              json::str_field(pick, "trackId") == "skyline",
          "an unlocking record opens the Playroom to the pick walk");

    ttp_ui_progress_load(nullptr, 0);   // leave a fresh couch for later cases
    ttp_room_dispose(lroom);
  }

  ttp_room_dispose(room);
  ttp_net_configure("");
  std::printf("  race walks against the composed decision functions\n");
}

}  // namespace

// ---------------------------------------------------------------------------
// The AUTOPILOTED PLAYER SEAT (ttp/race_flow.h BotSpec::player, ttp_race.h's
// bench pair), gated on the OUTCOME.
//
// The shape of the payload is not the gate and must never become it: a first
// attempt at this feature asserted the create-session arguments and passed
// green while nothing on the grid moved. Throttle is automatic, so an unsteered
// seat does not sit still — it accelerates away, never turns, and piles into
// the first corner. What is asserted here is therefore that the player cars
// RACE: real distance covered, in the same band as the AI they share a track
// with. The un-marked twin below is what proves the assertion can fail.
// ---------------------------------------------------------------------------
void autopilotedPlayerSeats() {
  // Its own world: FIELD_SIZE is 8 and "the players are the last places" is a
  // statement about an eight-car grid. The shared world (fieldSize 4) is
  // restored at the end, exactly as the demo-persona case does.
  Value carStats = Value::Arr();
  for (int i = 0; i < 12; i++) {
    Value row = Value::Obj();                 // opaque: the layer copies, never reads
    row.set("accel", Value::Num(1.0 + i * 0.01));
    carStats.push(std::move(row));
  }
  Value w = Value::Obj();
  w.set("fieldSize", Value::Num(8));
  w.set("carCount", Value::Num(12));
  w.set("colorCount", Value::Num(12));
  w.set("aiPrefix", Value::Str("ai-"));
  w.set("carStats", carStats);
  check(ttp_race_configure(canonical_stringify(w).c_str()) == 1, "bench: an 8-car world");

  // Every bench the harnesses offer: one player seat up to a full party.
  for (int players = 1; players <= protocol::MAX_PLAYERS; players++) {
    const std::string label = std::to_string(players) + "-player bench";
    const Value bench =
        parseOrNull(ttp_race_bench_field_json("tidepool", players, 1), "bench field");
    const Value& field = at(bench, "field");
    const Value& bots = at(bench, "bots");
    check(field.arr.size() == 8, label + ": eight seats");

    // THE GRID RULE, read off the answer rather than restated: every AI is in
    // front of every player. Index 0 is pole (game.cc seats by index), so the
    // players hold the last `players` places.
    size_t firstPlayer = field.arr.size();
    bool aiAfterPlayer = false;
    std::vector<std::string> playerIds;
    for (size_t i = 0; i < field.arr.size(); i++) {
      const bool ai = json::truthy(field.arr[i].find("ai"));
      if (!ai && i < firstPlayer) firstPlayer = i;
      if (ai && i > firstPlayer) aiAfterPlayer = true;
      if (!ai) playerIds.push_back(canonical_stringify(at(field.arr[i], "peerIndex")));
    }
    check(!aiAfterPlayer && playerIds.size() == static_cast<size_t>(players)
              && firstPlayer == 8 - static_cast<size_t>(players),
          label + ": the players hold the last " + std::to_string(players) + " places");

    // Every seat carries a controller; exactly the player seats are MARKED.
    size_t marked = 0;
    for (const Value& b : bots.arr) if (json::truthy(b.find("player"))) marked++;
    check(bots.arr.size() == 8 && marked == static_cast<size_t>(players),
          label + ": eight controllers, " + std::to_string(players) + " of them marked");

    const std::string fieldJson = canonical_stringify(field);
    const std::string botsJson = canonical_stringify(bots);

    // THE BENCH IS A FRESH LIVE START. The TV harnesses seat these players in a
    // room and launch through ttp_race_start_live_json; the web preview races
    // this field directly. A seeded gallery card is one race on all three only
    // if both roads hand the session byte-identical arguments — the CPU deal
    // and the cup's bot skill included.
    {
      const int room = ttp_room_create("{}");
      for (const Value& f : field.arr) {
        if (json::truthy(f.find("ai"))) continue;
        Value seat = Value::Obj();
        seat.set("name", Value::Str(json::str_field(f, "name")));
        seat.set("colorIndex", Value::Num(json::num_field(f, "colorIndex")));
        seat.set("carIndex", Value::Num(json::num_field(f, "carIndex")));
        seat.set("skinIndex", Value::Num(json::num_field(f, "skinIndex")));
        seat.set("ready", Value::Bool(false));
        ttp_room_add_player(room, canonical_stringify(at(f, "peerIndex")).c_str(),
                            canonical_stringify(seat).c_str());
      }
      ttp_net_init_pick(room, "tidepool", 0, 1);
      ttp_race_autopilot_players(1);
      const Value live =
          parseOrNull(ttp_race_start_live_json(room, 1, 1, 0, nullptr, nullptr), "live start");
      ttp_race_autopilot_players(0);
      std::string liveField, liveBots;
      for (const Value& e : at(live, "effects").arr) {
        if (json::str_field(e, "op") != "create-session") continue;
        liveField = canonical_stringify(at(e, "field"));
        liveBots = canonical_stringify(at(e, "bots"));
      }
      check(liveField == fieldJson && liveBots == botsJson,
            label + ": the bench field is what a live start on the same seed builds\n  bench: " +
                fieldJson + "\n  live:  " + liveField + "\n  bench bots: " + botsJson +
                "\n  live bots:  " + liveBots);
      ttp_room_dispose(room);
    }

    const int sess = ttp_session_begin_field("tidepool", 1u, 3, nullptr,
                                             fieldJson.c_str(), botsJson.c_str());
    if (sess <= 0) { fail(label + ": no session"); continue; }

    // A marked seat is NOT AI. This is the read ui::autoPause counts human cars
    // through, and reporting a player here is what returned the box to the
    // lobby a second after "ready racing".
    const Value ai = ttp_session_ai_ids(sess);
    bool leaked = false;
    for (const Value& id : ai.arr)
      for (const std::string& p : playerIds) leaked = leaked || canonical_stringify(id) == p;
    check(ai.arr.size() == 8 - static_cast<size_t>(players) && !leaked,
          label + ": the marked seats are participants, not aiIds");

    // The un-marked twin: the SAME field and the same bot specs with the marker
    // stripped, so the players carry no controller. It is the control arm — if
    // the distance check below cannot tell these two apart, it is asserting
    // nothing.
    Value bare = Value::Arr();
    for (const Value& b : bots.arr) {
      if (json::truthy(b.find("player"))) continue;   // a player with no spec = undriven
      bare.push(b);
    }
    const std::string bareJson = canonical_stringify(bare);
    const int idle = ttp_session_begin_field("tidepool", 1u, 3, nullptr,
                                             fieldJson.c_str(), bareJson.c_str());
    ttp_session_start(sess, -1);
    ttp_session_start(idle, -1);
    // Long enough for several corners: an undriven car keeps pace down a
    // straight and then slides round each bend along the curb, so the two arms
    // only separate once the track stops being straight.
    for (int i = 0; i < 1800; i++) { ttp_update(sess, 16.6667); ttp_update(idle, 16.6667); }

    const auto progress = [](int h, const std::vector<std::string>& ids, bool wantPlayers) {
      double worst = 1e18;
      const Value snap = parseOrNull(ttp_snapshot_json(h), "snapshot");
      for (const Value& c : at(snap, "cars").arr) {
        const std::string id = canonical_stringify(at(c, "id"));
        const bool isPlayer =
            std::find(ids.begin(), ids.end(), id) != ids.end();
        if (isPlayer != wantPlayers) continue;
        worst = std::fmin(worst, json::num_field(c, "totalS"));
      }
      return worst;
    };

    const double drivenPlayers = progress(sess, playerIds, true);
    const double drivenAi = progress(sess, playerIds, false);
    const double idlePlayers = progress(idle, playerIds, true);

    // THE OUTCOME. The slowest autopiloted player is racing the AI it started
    // behind — not merely moving, which a car sliding along the curb at full
    // throttle also does, well under the AI's pace. Three quarters of the AI's
    // distance sits between the two: this gates "it drives", not the AI's
    // tuning.
    const double RACING = 0.75;
    check(drivenPlayers > RACING * drivenAi && drivenAi > 0,
          label + ": the autopiloted players RACE (" + std::to_string(drivenPlayers)
              + " vs the AI's " + std::to_string(drivenAi) + ")");
    // …and the control arm proves the check above can fail.
    check(idlePlayers < RACING * drivenPlayers,
          label + ": …and an UNMARKED seat does not (" + std::to_string(idlePlayers)
              + ") — if this fails the outcome check is vacuous");

    ttp_dispose(sess);
    ttp_dispose(idle);
  }

  // The latch is what a shell turns on, and OFF is the shipping path: a launch
  // with it clear must produce no marked spec at all.
  ttp_race_autopilot_players(0);
  race::LaunchInput li;
  li.players = race::benchPlayers(2, race::FieldWorld());
  li.trackId = "tidepool";
  li.world.fieldSize = 8;
  li.world.carCount = 12;
  li.world.colorCount = 12;
  bool anyMarked = false;
  for (const race::BotSpec& b : race::launchRace(li).bots) anyMarked = anyMarked || b.player;
  check(!anyMarked, "bench: autopilotPlayers off marks nothing (the shipping path)");
  li.autopilotPlayers = true;
  size_t markedCount = 0;
  std::vector<double> seeds;
  for (const race::BotSpec& b : race::launchRace(li).bots) {
    markedCount += b.player ? 1 : 0;
    seeds.push_back(b.seed);
  }
  check(markedCount == 2, "bench: …and on, exactly the player seats are marked");
  // The wander seeds must be DISTINCT across the whole field. A player seeded
  // off its grid index collides with the fill's ordinals the moment a grid is
  // not humans-at-back — a chained cup race grids on the previous finish — and
  // two cars then drive an identical stream for the leg.
  std::sort(seeds.begin(), seeds.end());
  check(std::adjacent_find(seeds.begin(), seeds.end()) == seeds.end(),
        "bench: every controller in the field wanders on its own seed");
  race::LaunchInput chained = li;
  chained.gridOrder = {race::Id::Num(0), race::Id::Num(1)};   // the players finished 1-2
  std::vector<double> chainSeeds;
  for (const race::BotSpec& b : race::launchRace(chained).bots) chainSeeds.push_back(b.seed);
  std::sort(chainSeeds.begin(), chainSeeds.end());
  check(std::adjacent_find(chainSeeds.begin(), chainSeeds.end()) == chainSeeds.end(),
        "bench: …including on a chained grid, where the players start at the FRONT");

  // UNCONFIGURED, not "back to the shared world" — this function built its own
  // and cannot see the file's. An unset world seats nobody by design
  // (ttp_race.h), so anything added after this fails loudly on an empty field
  // instead of quietly inheriting an 8-car one and agreeing about nothing.
  check(ttp_race_configure("{}") == 1, "bench: the world is left unset behind it");
}

int main(int argc, char** argv) {
  // Three corpora and the traces. The roomflow, session and raceflow fixtures
  // are NOT taken any more: the JSON-taking spellings they were replayed
  // through are gone, and roomflow_check / session_check / raceflow_check
  // replay them against the decision layers themselves on every leg. The walks
  // that replaced those spellings are gated by composition instead — see the
  // file header.
  if (argc < 4) {
    std::fprintf(stderr, "usage: abi_check <grandprix-corpus> <framing-corpus> <ui-corpus> "
                         "<trace.jsonl>...\n");
    return 2;
  }
  std::printf("abi check:\n");
  // More than one trace, because the marshalling a trace exercises is only the
  // marshalling its recorded inputs contain: tidepool's four bots never brake, so
  // on that fixture alone ttp_process_input's brake bit could be deleted outright
  // and every frame would still hash correctly. helix carries 402 braking inputs.
  for (int i = 4; i < argc; i++) traceThroughAbi(argv[i]);
  gpThroughAbi(argv[1]);
  boundaryExports();
  roomShellSurface();
  abandonedRacePolicy();
  lobbyEmptiesDropThePick();
  seatTakeover();
  movedRoom();
  reconnectActions();
  framingCorpusThroughAbi(argv[2]);
  fastlaneThroughAbi();
  hostileInboundThroughAbi();
  themeThroughAbi();
  audioThroughAbi();
  weatherThroughAbi();
  uiShippedCatalogue();
  uiProgression();
  uiCorpusThroughAbi(argv[3]);
  handlePathsMatchJsonPaths();
  regionRidesTheBoard();
  uiLiveTwinsMatchJsonPaths();
  beginFieldMatchesManualPath();
  autopilotedPlayerSeats();
  directDriverRecovery();
  netWalksMatchMultiCallPath();
  raceLiveWalks();

  std::printf("  %d assertions, %d failures\n", checks, failures);
  return failures == 0 ? 0 : 1;
}
