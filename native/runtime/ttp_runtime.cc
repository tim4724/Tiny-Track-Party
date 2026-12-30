// ttp_runtime.cc — the C ABI implementation (see ttp_runtime.h).
//
// Each handle owns a RuntimeSession: the built track, the added players, and
// either a RaceSession (countdown mode) or a bare Game (countdown < 0, the
// input-replay / golden-trace equivalent). The session's onEvent/onCountdown/
// onRaceEnd callbacks funnel into one ordered event queue that ttp_events_json
// drains. Bots are driven inside ttp_update, mirroring the live render loop.

#include "ttp_error.h"
#include "ttp_runtime.h"
#include "ttp_audio.h"
#include "ttp_session.h"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <map>
#include <memory>
#include <string>
#include <utility>
#include <vector>

#include "generated/track_defs.h"
#include "generated/track_maps.h"
#include "ttp/ai_driver.h"
#include "ttp/audio.h"
#include "ttp/contract.h"
#include "ttp/canonical.h"
#include "ttp/centerline.h"
#include "ttp/game.h"
#include "ttp/jsonnum.h"
#include "ttp/race_track.h"
#include "ttp/shot_hold.h"
#include "ttp/theme.h"
#include "ttp/race_track_json.h"
#include "ttp/render_scale_controller.h"
#include "ttp/schematic.h"
#include "ttp/json_parse.h"
#include "ttp/json_read.h"
#include "ttp/grand_prix.h"
#include "ttp/race_session.h"
#include "ttp/trackbuilder.h"
// ui::LastItems — the per-phone ITEM outbox a session carries for the ui twins.
// A type only; no screen decision is taken in this file.
#include "ttp/ui_model.h"
#include "ttp/util.h"

using namespace ttp;

// ---------------------------------------------------------------------------
// Flat stats parsing (ids parse via ttp/scalar_id.h).
// ---------------------------------------------------------------------------
// Flat numeric stats object; absent or non-numeric members keep the benchmark
// default. Each key is read as a real object member, not matched as a substring
// of the raw text.
static Stats statsOf(const Value& v) {
  Stats st;
  if (v.type != Value::OBJ) return st;
  auto num = [&v](const char* key, double& dst) {
    const Value* f = v.find(key);
    if (f && f->type == Value::NUM) dst = f->num;
  };
  num("accel", st.accel);
  num("vmax", st.vmax);
  num("turn", st.turn);
  num("mass", st.mass);
  num("halfLen", st.halfLen);
  num("halfWid", st.halfWid);
  return st;
}

static Stats parseStats(const char* json) {
  if (!json) return Stats{};
  bool ok = false;
  Value v = json::parse(json, &ok);
  return ok ? statsOf(v) : Stats{};
}

// ---------------------------------------------------------------------------
// Track descriptor -> TrackDef (ttp_track_build_json).
//
// The twin of scripts/gen-track-defs-header.mjs, which bakes the SHIPPED
// catalogue into generated/track_defs.h at build time. This does the same job at
// run time for a descriptor that is not in the catalogue — an authoring tool's
// candidate layout. Both must read a descriptor identically or a track would
// measure one way in the tool and build another way in the game, so the field
// rules below are deliberately the same rules, in the same order.
//
// The PRESENCE rules are the subtle part (the codegen's own notes spell out why):
//   furniture radius : absent -> derived from the road width, not 0
//   segment  width   : absent -> default, number -> scalar, [a,b] -> taper
//   segment  over    : absent -> true (only an explicit false flips it)
//   waypoint w       : absent -> the track width, carried as a 0 sentinel
// Everything else the builder reads as `x || 0`, so a missing field is a real 0.
// ---------------------------------------------------------------------------

// Owns the arrays TrackDef points into; `def` is only valid while this lives.
struct ParsedTrackDef {
  TrackDef def{};
  std::string id;
  std::vector<SegDef> segs;
  std::vector<WptDef> wpts;
  std::vector<FurnDef> oils, pads, boxes, poles, kickers;
  std::vector<BananaDef> bananas;
  std::vector<SpanDef> sandOff;
};

static const double kRoadWidthFallback = 2.5;  // TrackBuilder ROAD_WIDTH

static double numOr(const Value& v, const char* key, double dflt) {
  const Value* f = v.find(key);
  return (f && f->type == Value::NUM) ? f->num : dflt;
}
static bool boolOr(const Value& v, const char* key, bool dflt) {
  const Value* f = v.find(key);
  return (f && f->type == Value::BOOL) ? f->b : dflt;
}

static bool parseSeg(const Value& s, SegDef& out) {
  if (s.type != Value::OBJ) return false;
  const Value* kind = s.find("kind");
  if (!kind || kind->type != Value::STR) return false;
  if (kind->str == "straight") out.kind = SegKind::Straight;
  else if (kind->str == "arc") out.kind = SegKind::Arc;
  else if (kind->str == "loop") out.kind = SegKind::Loop;
  else return false;  // an unknown kind is a typo, not a track
  out.length = numOr(s, "length", 0);
  out.radius = numOr(s, "radius", 0);
  out.angle = numOr(s, "angle", 0);
  out.rise = numOr(s, "rise", 0);
  out.bank = numOr(s, "bank", 0);
  out.roll = numOr(s, "roll", 0);
  out.drift = numOr(s, "drift", 0);
  out.over = boolOr(s, "over", true);
  out.pillars = boolOr(s, "pillars", false);
  out.graded = false;
  out.g0 = 0;
  out.g1 = 0;
  if (const Value* g = s.find("grade")) {
    if (g->type != Value::ARR || g->arr.size() != 2 || g->arr[0].type != Value::NUM
        || g->arr[1].type != Value::NUM) return false;
    out.graded = true; out.g0 = g->arr[0].num; out.g1 = g->arr[1].num;
  }
  out.widthKind = 0;
  out.w0 = 0;
  out.w1 = 0;
  if (const Value* w = s.find("width")) {
    if (w->type == Value::NUM) { out.widthKind = 1; out.w0 = w->num; }
    else if (w->type == Value::ARR && w->arr.size() == 2
             && w->arr[0].type == Value::NUM && w->arr[1].type == Value::NUM) {
      out.widthKind = 2; out.w0 = w->arr[0].num; out.w1 = w->arr[1].num;
    } else if (w->type != Value::NUL) return false;
  }
  return true;
}

static bool parseWpt(const Value& w, WptDef& out) {
  if (w.type != Value::OBJ) return false;
  const Value* x = w.find("x");
  const Value* z = w.find("z");
  if (!x || x->type != Value::NUM || !z || z->type != Value::NUM) return false;
  out.x = x->num;
  out.z = z->num;
  out.y = numOr(w, "y", 0);
  out.w = numOr(w, "w", 0);  // 0 == absent: the builder substitutes the track width
  out.bank = numOr(w, "bank", 0);
  out.bridge = boolOr(w, "bridge", false);
  return true;
}

static bool parseFurn(const Value& f, FurnDef& out) {
  if (f.type != Value::OBJ) return false;
  const Value* u = f.find("u");
  if (!u || u->type != Value::NUM) return false;
  out.u = u->num;
  out.lat = numOr(f, "lat", 0);
  const Value* r = f.find("radius");
  out.hasRadius = r && r->type == Value::NUM;
  out.radius = out.hasRadius ? r->num : 0;
  return true;
}

template <class T, class F>
static bool parseList(const Value& desc, const char* key, std::vector<T>& out, F parse1) {
  const Value* arr = desc.find(key);
  if (!arr) return true;                       // absent == none
  if (arr->type == Value::NUL) return true;
  if (arr->type != Value::ARR) return false;
  out.reserve(arr->arr.size());
  for (const Value& e : arr->arr) {
    T item{};
    if (!parse1(e, item)) return false;
    out.push_back(item);
  }
  return true;
}

static bool parse_track_def(const Value& desc, ParsedTrackDef& p) {
  const Value* wpts = desc.find("waypoints");
  const Value* segs = desc.find("segments");
  const bool isSpline = wpts && wpts->type == Value::ARR;
  const bool hasSegs = segs && segs->type == Value::ARR;
  // Exactly one geometry source, matching the codegen's two failure cases.
  if (isSpline == hasSegs) return false;

  if (const Value* id = desc.find("id")) {
    if (id->type == Value::STR) p.id = id->str;
  }
  p.def.id = p.id.c_str();
  p.def.isSpline = isSpline;
  // The codegen's `(desc.width) || ROAD_WIDTH`, spelled out: C++ `||` is boolean,
  // so writing it the JS way silently yields 1.0 for every track that omits a
  // width — a half-width road, and every derived furniture radius with it.
  const double width = numOr(desc, "width", 0);
  p.def.width = width != 0 ? width : kRoadWidthFallback;
  p.def.sand = numOr(desc, "sand", 0);
  // `sandOff: [[from, to], ...]`
  if (!parseList(desc, "sandOff", p.sandOff, [](const Value& s, SpanDef& out) {
        if (s.type != Value::ARR || s.arr.size() != 2) return false;
        if (s.arr[0].type != Value::NUM || s.arr[1].type != Value::NUM) return false;
        out.from = s.arr[0].num;
        out.to = s.arr[1].num;
        return true;
      })) return false;
  p.def.sandOff = p.sandOff.empty() ? nullptr : p.sandOff.data();
  p.def.nSandOff = (int) p.sandOff.size();
  p.def.startU = numOr(desc, "startU", 0);

  if (isSpline) {
    if (!parseList(desc, "waypoints", p.wpts, parseWpt)) return false;
    if (p.wpts.empty()) return false;
  } else {
    if (!parseList(desc, "segments", p.segs, parseSeg)) return false;
    if (p.segs.empty()) return false;
  }
  if (!parseList(desc, "oils", p.oils, parseFurn)) return false;
  if (!parseList(desc, "pads", p.pads, parseFurn)) return false;
  if (!parseList(desc, "boxes", p.boxes, parseFurn)) return false;
  if (!parseList(desc, "poles", p.poles, parseFurn)) return false;
  if (!parseList(desc, "bananas", p.bananas, [](const Value& b, BananaDef& out) {
        if (b.type != Value::OBJ) return false;
        const Value* u = b.find("u");
        if (!u || u->type != Value::NUM) return false;
        out.u = u->num;
        out.lat = numOr(b, "lat", 0);
        return true;
      })) return false;
  if (!parseList(desc, "kickers", p.kickers, parseFurn)) return false;

  p.def.segs = p.segs.empty() ? nullptr : p.segs.data();
  p.def.nSegs = (int) p.segs.size();
  p.def.wpts = p.wpts.empty() ? nullptr : p.wpts.data();
  p.def.nWpts = (int) p.wpts.size();
  p.def.oils = p.oils.empty() ? nullptr : p.oils.data();
  p.def.nOils = (int) p.oils.size();
  p.def.pads = p.pads.empty() ? nullptr : p.pads.data();
  p.def.nPads = (int) p.pads.size();
  p.def.boxes = p.boxes.empty() ? nullptr : p.boxes.data();
  p.def.nBoxes = (int) p.boxes.size();
  p.def.poles = p.poles.empty() ? nullptr : p.poles.data();
  p.def.nPoles = (int) p.poles.size();
  p.def.bananas = p.bananas.empty() ? nullptr : p.bananas.data();
  p.def.nBananas = (int) p.bananas.size();
  p.def.kickers = p.kickers.empty() ? nullptr : p.kickers.data();
  p.def.nKickers = (int) p.kickers.size();
  return true;
}

// ---------------------------------------------------------------------------
// Per-handle session.
// ---------------------------------------------------------------------------
struct BotEntry {
  Id id;
  bool hasStats = false;
  Stats stats;
  double caution = 1, laneBias = 0, skill = 1, mistakes = 1;
  uint32_t aiSeed = 0;
  std::unique_ptr<AiController> ai;  // built at start
  // The autopilot marker (ttp/race_flow.h, BotSpec::player). This bucket is
  // "who has a controller", NOT "who is a bot" — an autopiloted PLAYER is in
  // both `bots` and `humans`, and every question about who the RACE is for
  // (aiIds, the audio's listeners) must ask this flag rather than the bucket.
  bool player = false;
};

// Forward declarations of the audio bus's two taps (defined in the audio
// section at the bottom). A race event and a countdown beat are decided into
// sound HERE, as the sim fires them, rather than being serialized out and
// handed back — so the session's own callbacks are where they are picked up.
// `handle` is what tells the bus whether this is the session it is bound to.
static void audio_tap_event(int handle, const Event& e);
static void audio_tap_tick(int handle, int n);
static double audio_cue_lead(int handle);
static void audio_forget_session(int handle);

struct RuntimeSession {
  int handle = 0;
  std::string trackId;  // the catalogue/dev id it was begun on: the audio picks its song and its sky by it
  std::unique_ptr<Centerline> centerline;
  GameTrack track;
  std::string forceItem;
  std::vector<PlayerDesc> humans;  // add order
  std::vector<BotEntry> bots;      // add order
  // The grid, in hand-over order — filled only by ttp_session_begin_field,
  // whose field IS the grid (the race walks order it: humans at the back,
  // chained races on the previous finish). Empty on the add_human/add_bot
  // path, which keeps its historical humans-then-bots composition — the
  // trace replays feed rosters through it and their hashes seat that way.
  std::vector<PlayerDesc> seats;

  bool started = false;  // startCountdown fired (or bare mode running)
  bool built = false;    // session objects constructed (may precede started)
  bool bare = false;
  bool racingBare = false;
  bool pausedBare = false;

  // A screenshot card's freeze (ttp/shot_hold.h). Armed only by the gallery
  // harnesses, through ttp_shot_hold.
  bool holdArmed = false;
  ttp::rt::shot_hold::Spec hold;
  ttp::rt::shot_hold::State holdState;
  double holdAccumMs = 0;  // frame time not yet spent in fixed steps
  double holdRigS = 0;     // race time stepped since the camera last moved (ttp_session_rig_dt)
  // The preview's item showcase (ttp_item_showcase).
  ttp::rt::shot_hold::Showcase showcase = ttp::rt::shot_hold::Showcase::None;
  ttp::rt::shot_hold::ShowcaseState showcaseState;
  Id showcaseHolder;  // the car the banana showcase let take one, for its release
  bool showcaseMonster = false;  // a strip showcase's field as monster trucks

  std::unique_ptr<Game> game;            // bare-mode owner
  std::unique_ptr<RaceSession> session;  // countdown-mode owner
  Game* eng = nullptr;

  // Only a finish with cars still racing needs two clocks. The picture
  // belongs to this session, so leaving early also discards its drivers.
  std::unique_ptr<Game> finishPicture;
  std::vector<std::pair<Id, AiController>> finishDrivers;

  std::vector<Value> outQueue;
  std::string scratch;

  // What each phone was last told its held item was — the ITEM push's outbox,
  // stamped by ttp_ui.cc as it answers. Empty here is what makes the race
  // walk's clear-item-cache a no-op; see ttp_session.h.
  ttp::rt::ui::LastItems itemOutbox;

  // Drive every bot's controller (a no-op for finished/removed cars). Add order.
  void driveBots() {
    for (auto& b : bots)
      if (b.ai) eng->driveBot(b.id, *b.ai, nullptr);
  }

  // The grid: the handed-over field when there is one (begin_field), else
  // humans first then bots, both in add order.
  std::vector<PlayerDesc> gridPlayers() const {
    if (!seats.empty()) return seats;
    std::vector<PlayerDesc> players = humans;
    for (const auto& b : bots) players.push_back(PlayerDesc{b.id, b.hasStats, b.stats, true});
    return players;
  }
};

static std::map<int, std::unique_ptr<RuntimeSession>> g_sessions;
static int g_next = 1;

static RuntimeSession* get(int h) {
  auto it = g_sessions.find(h);
  return it == g_sessions.end() ? nullptr : it->second.get();
}

// ---- the item showcase's inputs (ttp/shot_hold.h decides) ----
// A viewer is every car that is not a non-player bot — the audio's listener
// rule (audioAiIds), so a viewer seat is a car with a camera.
static std::vector<ttp::rt::shot_hold::CarView> showcaseCars(const RuntimeSession& rs) {
  std::vector<ttp::rt::shot_hold::CarView> out;
  out.reserve(rs.eng->cars().size());
  for (const auto& cp : rs.eng->cars()) {
    bool ai = false;
    for (const auto& b : rs.bots) if (!b.player && b.id == cp->id) ai = true;
    const Car* target = rs.eng->nextCarAhead(*cp);
    out.push_back({cp->totalS, cp->monsterT > 0, !ai, cp->finished,
                   target ? wrap_s(target->totalS - cp->totalS, rs.eng->length()) : -1});
  }
  return out;
}

// The held banana (ttp/shot_hold.h): car `pick` is handed a banana and presses
// ITEM with it held, through the input a phone sends.
static void holdBanana(RuntimeSession& rs, int pick) {
  if (pick < 0) return;
  const Car& c = *rs.eng->cars()[pick];
  rs.eng->giveItem(c.id, "banana", false, 0);
  Input in;
  in.hasU = true; in.u = ((int) c.useSeq + 1) & 255;
  in.hasH = true; in.h = 1;
  rs.eng->processInput(c.id, in);
  rs.showcaseHolder = c.id;
}

// Track assembly is shared (ttp/race_track.h) so the ABI, the replay/record CLI
// and the probes cannot drift apart. The session owns the centerline the
// GameTrack points at, so the built pair is moved onto it wholesale.
static bool buildTrack(RuntimeSession& rs, const std::string& trackId, int laps, uint32_t seed) {
  BuiltRaceTrack bt;
  std::string err;
  if (!build_race_track_by_id(trackId, laps, seed, bt, err)) return false;
  rs.centerline = std::move(bt.centerline);
  rs.track = std::move(bt.game);
  rs.track.centerline = rs.centerline.get();   // re-point after the move
  return true;
}

// A shared "no session" string result for calls on a bad/unstarted handle.
static const char* NULL_JSON = "null";
static const char* EMPTY_ARR = "[]";

// Session construction. ABOVE the extern "C" block that holds most of its
// callers, with ttp_session_engine's lazy build: a static helper declared on one
// side of that block and defined on the other compiles under clang and is a hard
// error under GCC.
//
// Build every bot's controller and, with them, the racing line they share. Both
// session modes need exactly this; written out twice, a persona knob could be
// dropped from one path with the other still covering it.
//
// The racing line is primed HERE rather than left to build on first use, because
// first use is the first frame a bot drives — the GO! beat, the exact frame the
// player first touches the throttle. Solving it costs milliseconds against a
// microsecond steady frame, so it read as a stutter on the start line. It is pure
// precomputation over a centerline that cannot change, so every trace hashes
// identically either way.
static void buildBots(RuntimeSession& rs) {
  for (auto& b : rs.bots)
    b.ai = std::make_unique<AiController>(b.caution, LOOKAHEAD, STEER_GAIN, b.laneBias, b.aiSeed, b.skill,
                                          b.mistakes);
  if (!rs.bots.empty()) rs.eng->racingLine();
}

// Construct the RaceSession + bot controllers WITHOUT firing the countdown.
// Called from ttp_session_start, and LAZILY from any query on a begun-but-not-
// started handle: the JS RaceSession builds its Game in the constructor, so
// the display reads grid-pose snapshots BEFORE startCountdown — the ABI must
// answer those (main.js launchRace paints the grid, then starts the count).
static void buildSession(RuntimeSession* rs) {
  if (rs->built || rs->bare) return;
  rs->built = true;

  std::vector<PlayerDesc> players = rs->gridPlayers();

  RuntimeSession* self = rs;
  auto onEvent = [self](const Event& e) {
      self->outQueue.push_back(e.toValue());
      audio_tap_event(self->handle, e);
    };
  auto onTick = [self](int n) {
      Value c = Value::Obj();
      c.set("type", Value::Str("_countdown"));
      c.set("n", Value::Num((double)n));
      self->outQueue.push_back(std::move(c));
      if (n == 0) {  // GO beat: racing flips right after this tick (RaceSession.js)
        Value s = Value::Obj();
        s.set("type", Value::Str("_raceStart"));
        self->outQueue.push_back(std::move(s));
      }
    };
    auto onEnd = [self](const Value& r) {
      Value e = Value::Obj();
      e.set("type", Value::Str("_raceEnd"));
      e.set("results", r);  // the getResults() object the adapter hands to onRaceEnd
      self->outQueue.push_back(std::move(e));
    };
  rs->session = std::make_unique<RaceSession>(players, rs->track, onEvent, onEnd, onTick,
                                              rs->forceItem);
  rs->session->onCountdownCue([self](int n) { audio_tap_tick(self->handle, n); });
  rs->eng = &rs->session->engine();

  buildBots(*rs);  // the field (and its cars) exist now
}

// ttp_session.h — the display's seam onto the live engine. Same lazy
// build every other query does, so binding a display to a begun-but-not-started
// handle draws the grid poses rather than nothing.
static Game* sessionEngine(RuntimeSession* rs) {
  if (!rs) return nullptr;
  if (!rs->eng) buildSession(rs);
  return rs->eng;
}

Game* ttp_session_engine(int h) { return sessionEngine(get(h)); }

const Game* ttp_session_picture(int h) {
  RuntimeSession* rs = get(h);
  return rs && rs->finishPicture ? rs->finishPicture.get() : sessionEngine(rs);
}

double ttp_session_rig_dt(int h, double frameDt) {
  RuntimeSession* rs = get(h);
  if (!rs || !rs->holdArmed) return frameDt;
  const double s = rs->holdRigS;
  rs->holdRigS = 0;
  return s;
}

bool ttp_session_rekey(int h, const ScalarId& from, const ScalarId& to) {
  RuntimeSession* rs = get(h);
  Game* game = sessionEngine(rs);
  if (!game || !game->rekeyCar(from, to)) return false;
  if (rs->finishPicture) {
    rs->finishPicture->rekeyCar(from, to);
    for (auto& driver : rs->finishDrivers)
      if (driver.first == from) driver.first = to;
  }
  return true;
}

bool ttp_session_attach_controller(int h, const ScalarId& id, bool resetActions) {
  Game* game = ttp_session_engine(h);
  if (!game || !game->hasCar(id)) return false;
  if (resetActions) game->resetActionCounters(id);
  return true;
}

Value ttp_session_car_ids(int h) {
  Value a = Value::Arr();
  if (Game* g = ttp_session_engine(h))
    for (const auto& c : g->cars()) a.push(c->id.toValue());
  return a;
}

Value ttp_session_ai_ids(int h) {
  Value a = Value::Arr();
  RuntimeSession* rs = get(h);
  if (rs)
    // `bots` is who carries a CONTROLLER; this answers who is not a player.
    // An autopiloted seat drives itself and is still somebody's car — reporting
    // it here would give it no cell, drop it from the audio's listeners, and
    // (through ui::autoPause's humanCars count) return the whole race to the
    // lobby a second after it started.
    for (const auto& b : rs->bots) if (!b.player) a.push(b.id.toValue());
  return a;
}

Value ttp_session_finished_flags(int h, const Value& carIds) {
  Value flags = Value::Arr();
  if (carIds.type != Value::ARR) return flags;
  Game* g = ttp_session_engine(h);
  for (const Value& idV : carIds.arr) {
    bool fin = false;
    if (g) g->carFinished(json::id_of<Id>(&idV), fin);  // unknown car stays false
    flags.push(Value::Bool(fin));
  }
  return flags;
}

Value ttp_session_results_rows(int h) {
  Game* g = ttp_session_engine(h);
  if (!g) return Value::Arr();
  Value res = g->getResults();
  const Value* rows = res.find("results");
  return rows && rows->type == Value::ARR ? *rows : Value::Arr();
}

Value ttp_session_item_cars(int h) {
  // The three fields the ITEM-push rule reads, straight off the live cars —
  // never a snapshot. An empty slot is JSON null, as the JS cars spelled it.
  Value a = Value::Arr();
  if (Game* g = ttp_session_engine(h)) {
    for (const auto& c : g->cars()) {
      Value o = Value::Obj();
      o.set("id", c->id.toValue());
      o.set("item", c->item.empty() ? Value::Null() : Value::Str(c->item));
      o.set("finished", Value::Bool(c->finished));
      a.push(std::move(o));
    }
  }
  return a;
}

ttp::rt::ui::LastItems* ttp_session_item_outbox(int h) {
  // No lazy build: the outbox is the session's, not the engine's, and a handle
  // that has begun can be asked before its cars exist.
  RuntimeSession* rs = get(h);
  return rs ? &rs->itemOutbox : nullptr;
}

// ===========================================================================
// Audio decisions (ttp_audio.h).
//
// The rules themselves are libttp-runtime/ttp/audio.{h,cc} — the port of
// public/display/audio/decide.js, pinned to tests/fixtures/audio-corpus.jsonl
// on every leg. What lives here is the SEAM: one bus per process holding the
// Decider, the queue of commands it has decided and not yet been drained of,
// and the small amount of reading-the-live-race that the decisions are a pure
// function of.
//
// It sits in this file rather than in one of its own because it is the same
// thing every other function above it is: a shim over a RuntimeSession's
// internals. It needs the bound session's Game (the cars and rockets to voice),
// its BOTS (a CPU car is neither a listener nor a voice — the sim knows which
// cars it drives itself, so nothing has to tell it) and its event callbacks
// (the tap below). None of that is reachable through the seam ttp_session.h
// exposes, and widening that seam to keep a second file company would be the
// worse trade.
//
// The definitions are ABOVE the extern "C" block on purpose: they are already
// declared with C language linkage by ttp_audio.h, and the static helpers they
// share must not be declared in one linkage and defined in another.
// ===========================================================================
// A silent scope: the taps below drop everything fired inside it. The
// end-of-race fast-forward is SKIPPING, not racing — it runs the deterministic
// sim to the flag with no rendering, so a burst of laps, pickups and finishes
// fires in one call and none of it happened on screen.
static bool g_audioMute = false;
struct AudioMute {
  bool prev;
  AudioMute() : prev(g_audioMute) { g_audioMute = true; }
  ~AudioMute() { g_audioMute = prev; }
};

namespace {

namespace au = ttp::rt::audio;

// One queued beat: a race event, or a countdown tick. Both make sound and both
// fire from inside ttp_update, so both wait here in ONE ordered list until the
// shell's next audio call dates them with its clock.
struct AudioBeat {
  bool tick = false;
  int n = 0;
  Event ev;
};

struct AudioBus {
  au::Decider dec;
  std::vector<au::Car> cars;
  std::vector<au::Rocket> rockets;
  std::vector<au::Command> cmds;   // decided, not yet drained
  std::vector<AudioBeat> pending;  // fired, not yet decided
  std::vector<uint8_t> block;      // the packed readback
  std::vector<Id> subjects;        // interned voice subjects (index + 1)
  int session = 0;
  double nowMs = 0;
  std::string biome;               // ttp_audio_biome's override, "" for none
  double leadMs = 0;               // ttp_audio_lead
};

AudioBus& bus() {
  // Function-local so the Decider's construction (which reaches for the
  // platform RNG) cannot race a static initializer in another translation unit.
  static AudioBus b;
  return b;
}

// The opaque voice identity TtpAudioCmd.subject carries. Interned per distinct
// source, so a car and a rocket can never collide the way their raw sim ids
// can, and no car id is ever handed to a shell. Reset by STOP_ALL, which is the
// one moment when the shell has no live voice left to key.
int32_t audioSubject(const Id& id) {
  AudioBus& b = bus();
  for (size_t i = 0; i < b.subjects.size(); i++) {
    if (b.subjects[i] == id) return (int32_t) (i + 1);
  }
  b.subjects.push_back(id);
  return (int32_t) b.subjects.size();
}

au::Point audioPoint(const Vec3& v) {
  au::Point p;
  p.x = v.x; p.y = v.y; p.z = v.z;
  return p;
}

// The world point of a track (arclength, lateral) pair — ttp_track_point's body,
// so a rocket's jet and its detonation are measured by the same sampler the
// shell used to ask for over the boundary.
au::Point audioTrackPoint(Game* eng, double s, double lat) {
  Frame f = eng->centerline()->sampleAt(s);
  f.pos.addScaledVector(f.lateral, lat);
  return audioPoint(f.pos);
}

// The cars the sim drives itself. They have no split-screen cell, so they are
// neither listeners nor voices.
au::AiIds audioAiIds(const RuntimeSession& rs) {
  au::AiIds ai;
  for (const auto& b : rs.bots) if (!b.player) ai.add(b.id);
  return ai;
}

// Decide every queued beat, then empty the queue. Positions are resolved HERE,
// against the state the sim settled into at the end of the update that fired
// them — which is exactly where main.js read them when this was the shell's
// job, and what audio-corpus.jsonl therefore recorded.
void audioFlush() {
  AudioBus& b = bus();
  if (b.pending.empty()) return;
  std::vector<AudioBeat> beats;
  beats.swap(b.pending);

  RuntimeSession* rs = get(b.session);
  Game* eng = rs ? rs->eng : nullptr;
  if (!eng) return;  // the race is gone; so is anything it had left to say
  const au::AiIds ai = audioAiIds(*rs);

  // The listeners: every human car's world point. One set for the whole batch —
  // no time passes between the beats of one flush.
  std::vector<au::Point> pts;
  pts.reserve(eng->cars().size());
  for (const auto& c : eng->cars()) {
    if (!ai.has(c->id)) pts.push_back(audioPoint(c->pose.pos));
  }
  au::Listeners humans;
  humans.reserve(pts.size());
  for (const au::Point& p : pts) humans.push_back(&p);

  for (const AudioBeat& beat : beats) {
    if (beat.tick) { b.dec.countdown(beat.n, b.cmds); continue; }
    au::Point pos;
    bool hasPos = false;
    if (beat.ev.type == "rocket_expire") {
      pos = audioTrackPoint(eng, beat.ev.s, beat.ev.lat);
      hasPos = true;
    } else if (!beat.ev.id.isNull()) {
      for (const auto& c : eng->cars()) {
        if (c->id == beat.ev.id) { pos = audioPoint(c->pose.pos); hasPos = true; break; }
      }
    }
    b.dec.event(beat.ev, hasPos ? &pos : nullptr, humans, ai, b.nowMs, b.cmds);
  }
}

// ---- the cue vocabulary, as codes ----
// Index + 1 is the TTP_CUE_* value; the strings are the decision layer's own
// literals, so this table names cues rather than restating them.
const char* const AUDIO_CUES[] = {
  "pickup", "roulette", "banana_drop", "monster_inflate", "monster_deflate",
  "banana_slip", "rocket_hit", "screech", "lap", "join", "countdown",
  "boost", "corner", "brake", "engine_putt", "rocket_fire", "drift", "land", "sand", "rain",
  "sand_snow", "sand_gravel", "sand_dirt", "sand_felt",
};
const int AUDIO_CUE_COUNT = (int) (sizeof(AUDIO_CUES) / sizeof(AUDIO_CUES[0]));
static_assert(AUDIO_CUE_COUNT == TTP_CUE_SAND_FELT,
              "TTP_CUE_* must run 1..N over the table above");

int32_t audioCueCode(const char* name) {
  if (!name) return 0;
  for (int i = 0; i < AUDIO_CUE_COUNT; i++) {
    if (std::strcmp(name, AUDIO_CUES[i]) == 0) return (int32_t) (i + 1);
  }
  return 0;  // a cue this ABI has no code for: the shell drops it rather than
             // guessing, and the static_assert above is what keeps it empty
}

int32_t audioMusicOp(const char* name) {
  if (!name) return 0;
  if (std::strcmp(name, "start") == 0) return TTP_AUD_MUSIC_START;
  if (std::strcmp(name, "stop") == 0) return TTP_AUD_MUSIC_STOP;
  if (std::strcmp(name, "pause") == 0) return TTP_AUD_MUSIC_PAUSE;
  if (std::strcmp(name, "resume") == 0) return TTP_AUD_MUSIC_RESUME;
  return 0;
}

// A song's catalogue index: its row in TRACK_MUSIC.
int32_t audioSongIndex(const au::Song* s) {
  for (int i = 0; i < au::TRACK_MUSIC_COUNT; i++) {
    if (&au::TRACK_MUSIC[i].song == s) return i;
  }
  return -1;
}

const au::Song* audioSongAt(int index) {
  return index >= 0 && index < au::TRACK_MUSIC_COUNT ? &au::TRACK_MUSIC[index].song : nullptr;
}

}  // namespace

// The taps. Called from the session callbacks above, for EVERY session; only
// the bound one is heard, which is what keeps the lobby's attract race silent
// without the shell having to remember to mute it.
static void audio_tap_event(int handle, const Event& e) {
  AudioBus& b = bus();
  if (g_audioMute || !handle || handle != b.session) return;
  AudioBeat beat;
  beat.ev = e;
  b.pending.push_back(std::move(beat));
}

static void audio_tap_tick(int handle, int n) {
  AudioBus& b = bus();
  if (g_audioMute || !handle || handle != b.session) return;
  AudioBeat beat;
  beat.tick = true;
  beat.n = n;
  b.pending.push_back(std::move(beat));
}

// Only the race the room hears is led: an unbound one has nothing to line up.
static double audio_cue_lead(int handle) {
  const AudioBus& b = bus();
  return handle && handle == b.session ? b.leadMs : 0;
}

void ttp_audio_lead(double ms) {
  bus().leadMs = ms > 0 ? std::min(ms, 500.0) : 0;
}

static void audio_forget_session(int handle) {
  AudioBus& b = bus();
  if (b.session != handle) return;
  b.session = 0;
  b.pending.clear();
}

void ttp_audio_bind(int session) {
  AudioBus& b = bus();
  if (b.session == session) return;
  b.session = session;
  b.pending.clear();  // whatever the last race had left to say, it is over
  // The sky the race is run under, read once here rather than per frame: the
  // track's own theme, the one its cup resolves to (ttp_theme_set_models'
  // reading). A dev ?biome= override restyles the picture, not the weather.
  RuntimeSession* rs = get(session);
  const char* track = rs ? rs->trackId.c_str() : "";
  const ttp::rt::Theme theme = ttp::rt::resolve_theme(ttp::rt::biome_for_track(track), track);
  b.dec.weather(rs ? theme.ambient.kind : (uint32_t) ttp::rt::AMB_NONE, b.cmds);
  // …and the strip the picture wears, which the override does change.
  const char* stripCue = b.biome.empty() ? theme.road.stripCue
      : ttp::rt::resolve_theme(b.biome.c_str(), track).road.stripCue;
  b.dec.strip(rs ? stripCue : "sand");
}

void ttp_audio_biome(const char* name) {
  bus().biome = (name && ttp::rt::has_biome(name)) ? name : "";
}

void ttp_audio_frame(double nowMs) {
  AudioBus& b = bus();
  b.nowMs = nowMs;
  audioFlush();  // events first, then this frame's mix — the order they happened
  RuntimeSession* rs = get(b.session);
  if (!rs || !rs->eng) return;
  // PAST THE FLAG THE FIELD IS SILENT. The end-of-race walk stops every voice
  // (Op::STOP_VOICES) on the very tick the sim reaches the flag, and a shell's
  // own "race ended" latch can only guard the frame AFTER the one that set it —
  // so the mix below would run once more against a field frozen at speed and
  // restart every voice that was just killed. Nothing then updates their levels
  // (the frame loop is stopped), so they hold: an engine drone — a monster
  // truck's growl if the car was mid-transform — through the results board and
  // into the next race's countdown. Flushing above still happens: the finish's
  // own cues are the race's last word, not the first frame of silence.
  if (rs->session ? rs->session->ended() : rs->eng->raceOver()) return;
  // NOR DOES A PAUSED ONE. The freeze stops every voice, and the TV shells keep
  // calling this through the pause, so anything decided here would start a
  // sound again under the overlay: the rain, which no car's frozen state can
  // hold at zero, and the engines of cars frozen at speed.
  if (rs->session ? rs->session->paused() : rs->pausedBare) return;
  Game* eng = rs->eng;
  const au::AiIds ai = audioAiIds(*rs);

  // The snapshot's own derivations, taken off the live Car rather than out of a
  // serialized copy of it: `spd` is v/vmax, `steer` carries STEER_SIGN (the sim
  // turns the car by STEER_SIGN * steer, and the sign is what a snapshot
  // publishes), `monster` is the transform timer still running.
  auto& cars = b.cars;
  cars.clear();
  cars.reserve(eng->cars().size());
  for (const auto& cp : eng->cars()) {
    const Car& c = *cp;
    au::Car a;
    a.id = c.id;
    a.hasPos = true;
    a.pos = audioPoint(c.pose.pos);
    a.spd = c.v / c.vmax;
    a.steer = STEER_SIGN * c.steer;
    a.brake = c.brake;
    a.boostMul = c.boostMul;
    a.spin = c.spin;
    a.monster = c.monsterT > 0;
    a.onWall = c.onWall;
    a.strip = eng->stripShare(c);
    a.drift = c.driftMix;
    a.air = c.h;
    a.airRate = c.vh;
    a.airborne = c.h >= AIR_MIN;
    cars.push_back(std::move(a));
  }

  auto& rockets = b.rockets;
  rockets.clear();
  rockets.reserve(eng->rockets().size());
  for (const RocketRt& r : eng->rockets()) {
    au::Rocket a;
    a.id = Id::Num((double) r.id);
    a.hasPos = true;
    // wrap_s first, exactly as the snapshot publishes a rocket's arclength: the
    // sampler wraps too, but the gains recorded in the corpus came off the
    // wrapped number and one ULP of `s` moves the jet's world point.
    a.pos = audioTrackPoint(eng, wrap_s(r.s, eng->length()), r.lat);
    rockets.push_back(std::move(a));
  }

  b.dec.frame(cars, rockets, ai, nowMs, b.cmds);
}

void ttp_audio_roster(int count, int inLobby) {
  AudioBus& b = bus();
  audioFlush();
  b.dec.roster(count, inLobby != 0, b.cmds);
}

void ttp_audio_stop_voices(void) {
  AudioBus& b = bus();
  audioFlush();
  b.dec.stopVoices(b.cmds);
}

void ttp_audio_stop_car(const char* idJson) {
  AudioBus& b = bus();
  audioFlush();
  b.dec.stopCar(parse_scalar_id(idJson), b.cmds);
}

void ttp_audio_music(int op, const char* trackIdOrNull) {
  AudioBus& b = bus();
  audioFlush();
  switch (op) {
    case TTP_AUD_MUSIC_START:
      b.dec.startMusic(trackIdOrNull ? std::string(trackIdOrNull) : std::string(), b.cmds);
      break;
    case TTP_AUD_MUSIC_STOP: b.dec.stopMusic(b.cmds); break;
    case TTP_AUD_MUSIC_PAUSE: b.dec.pauseMusic(b.cmds); break;
    case TTP_AUD_MUSIC_RESUME: b.dec.resumeMusic(b.cmds); break;
    default: break;  // an op this build has no meaning for makes no sound
  }
}

const TtpAudioBlock* ttp_audio_drain(void) {
  AudioBus& b = bus();
  audioFlush();
  const size_t n = b.cmds.size();
  const size_t bytes = sizeof(TtpAudioBlock) + n * sizeof(TtpAudioCmd);
  if (b.block.size() < bytes) b.block.resize(bytes);
  auto* head = reinterpret_cast<TtpAudioBlock*>(b.block.data());
  head->version = TTP_AUDIO_BLOCK_VERSION;
  head->count = (uint32_t) n;
  head->stride = (uint32_t) sizeof(TtpAudioCmd);
  head->flags = 0;

  auto* out = const_cast<TtpAudioCmd*>(ttp_audio_cmds(head));
  std::memset(out, 0, n * sizeof(TtpAudioCmd));
  for (size_t i = 0; i < n; i++) {
    const au::Command& c = b.cmds[i];
    TtpAudioCmd& o = out[i];
    switch (c.kind) {
      case au::Command::CUE:
        o.kind = TTP_AUD_CUE;
        o.code = audioCueCode(c.name);
        o.level = c.gain;
        if (o.code == TTP_CUE_ROULETTE) o.skipMs = b.leadMs;
        break;
      case au::Command::COUNTDOWN:
        o.kind = TTP_AUD_COUNTDOWN;
        o.code = TTP_CUE_COUNTDOWN;
        if (c.goBeat) o.flags |= TTP_AUD_F_GO;
        break;
      case au::Command::VOICE:
        o.kind = TTP_AUD_VOICE;
        o.code = audioCueCode(c.name);
        o.subject = audioSubject(c.id);
        o.level = c.level;
        if (c.mod) {
          o.flags |= TTP_AUD_F_MOD;
          o.rateMul = c.mod->rateMul;
          o.gainMul = c.mod->gainMul;
          o.lpMul = c.mod->lpMul;
        }
        break;
      case au::Command::VOICE_STOP:
        o.kind = TTP_AUD_VOICE_STOP;
        o.code = audioCueCode(c.name);
        o.subject = audioSubject(c.id);
        break;
      case au::Command::STOP_ALL:
        o.kind = TTP_AUD_STOP_ALL;
        // Every live voice dies on this command, on both sides, so no subject
        // minted before it can be referenced after it: the interning table is
        // free to start over instead of growing for the life of the party.
        b.subjects.clear();
        break;
      case au::Command::STOP_CAR:
        o.kind = TTP_AUD_STOP_CAR;
        o.subject = audioSubject(c.id);
        break;
      case au::Command::MUSIC:
        o.kind = TTP_AUD_MUSIC;
        o.code = audioMusicOp(c.name);
        o.level = c.level;
        if (c.song) o.subject = audioSongIndex(c.song);
        break;
    }
  }
  b.cmds.clear();
  return head;
}

const char* ttp_audio_cue_id(int code) {
  if (code < 1 || code > AUDIO_CUE_COUNT) return nullptr;
  return AUDIO_CUES[code - 1];
}

const char* ttp_audio_song_json(int index) {
  static std::string out;
  const au::Song* s = index < 0 ? nullptr : audioSongAt(index);
  if (!s) return NULL_JSON;
  Value o = Value::Obj();
  o.set("file", Value::Str(s->file));
  o.set("title", Value::Str(s->title));
  o.set("duration", Value::Num((double) s->duration));
  o.set("lufs", Value::Num(s->lufs));
  o.set("gain", Value::Num(s->gain));
  o.set("artist", Value::Str(s->artist));
  o.set("license", Value::Str(s->license));
  o.set("source", Value::Str(s->source));
  out = canonical_stringify(o);
  return out.c_str();
}

// ---------------------------------------------------------------------------
// ABI.
// ---------------------------------------------------------------------------
extern "C" {

int ttp_session_begin(const char* trackId, uint32_t seed, int laps, const char* forceItemOrNull) {
  ttp::clear_error();
  if (!trackId || !*trackId) {
    ttp::set_error("ttp_session_begin: no trackId");
    return 0;
  }
  auto rs = std::make_unique<RuntimeSession>();
  if (!buildTrack(*rs, trackId, laps, seed)) {
    // The two ways this fails read identically from outside, and a shell that
    // is told only "failed" cannot tell a typo from a bad lap count.
    ttp::set_error(std::string("ttp_session_begin: no track \"") + trackId
                   + "\" in this build (catalogue or dev), or laps=" + std::to_string(laps)
                   + " was refused");
    return 0;
  }
  rs->trackId = trackId;
  rs->forceItem = forceItemOrNull ? forceItemOrNull : "";
  int h = g_next++;
  rs->handle = h;
  g_sessions[h] = std::move(rs);
  return h;
}

void ttp_add_human(int h, const char* idJson, const char* statsJsonOrNull) {
  RuntimeSession* rs = get(h);
  if (!rs || rs->started || rs->built) return;
  PlayerDesc p;
  p.id = parse_scalar_id(idJson);
  if (statsJsonOrNull) { p.hasStats = true; p.stats = parseStats(statsJsonOrNull); }
  rs->humans.push_back(p);
}

void ttp_add_bot(int h, const char* idJson, double caution, double laneBias,
                 uint32_t aiSeed, const char* statsJsonOrNull) {
  RuntimeSession* rs = get(h);
  if (!rs || rs->started || rs->built) return;
  BotEntry b;
  b.id = parse_scalar_id(idJson);
  b.caution = caution;
  b.laneBias = laneBias;
  b.aiSeed = aiSeed;
  if (statsJsonOrNull) { b.hasStats = true; b.stats = parseStats(statsJsonOrNull); }
  rs->bots.push_back(std::move(b));
}

// JS ToUint32 (`>>> 0`) for a seed that rode JSON: truncate, wrap into 2^32,
// negatives from the top. Every shell used to do this before the crossing;
// here it happens after, so a spec can carry whatever its page RNG produced.
static uint32_t jsToUint32(double d) {
  if (!std::isfinite(d)) return 0;
  double m = std::fmod(std::trunc(d), 4294967296.0);
  if (m < 0) m += 4294967296.0;
  return (uint32_t) m;
}

int ttp_session_begin_field(const char* trackId, uint32_t seed, int laps,
                            const char* forceItemOrNull,
                            const char* fieldJson, const char* botsJson) {
  const int h = ttp_session_begin(trackId, seed, laps, forceItemOrNull);
  if (!h) return 0;   // ttp_last_error already says why
  RuntimeSession* rs = get(h);

  // Bot specs keyed by scalar id — number 3 and string "3" stay different
  // keys, exactly as the shells' Maps kept them.
  const Value bots = json::parse_or(botsJson, Value::Arr());
  std::map<std::string, const Value*> spec;
  if (bots.type == Value::ARR)
    for (const Value& b : bots.arr)
      if (const Value* pid = b.find("peerIndex")) spec[canonical_stringify(*pid)] = &b;

  // ONE PASS OVER THE FIELD, in its order — and that order IS the grid
  // (`seats`): the race walks hand a field they already ordered. The buckets
  // are still filled beside it, bots for the controllers, humans for the
  // queries that read them.
  const Value field = json::parse_or(fieldJson, Value::Arr());
  const auto optNum = [](const Value* e, const char* key, double dflt) {
    const Value* f = e->find(key);   // absent OR null -> the default (JS ??)
    return f && f->type == Value::NUM ? f->num : dflt;
  };
  if (field.type == Value::ARR) {
    for (const Value& p : field.arr) {
      const Value* pid = p.find("peerIndex");
      if (!pid) continue;
      const Value* st = p.find("stats");
      const auto it = spec.find(canonical_stringify(*pid));
      if (it != spec.end()) {
        BotEntry b;
        b.id = json::id_of<Id>(pid);
        b.caution = optNum(it->second, "caution", 1);
        b.laneBias = optNum(it->second, "laneBias", 0);
        b.skill = optNum(it->second, "skill", 1);
        b.mistakes = optNum(it->second, "mistakes", 1);
        b.aiSeed = jsToUint32(optNum(it->second, "seed", 1));
        // THE THIRD BUCKET. `player` on a spec means this seat carries a
        // controller AND is still a participant, so it is filed under `humans`
        // as well — that is the whole of the autopilot marker, and the reason
        // it cannot be spelled as "spec every seat as a bot": that arrangement
        // leaves the session with no players and the race is torn down.
        // See ttp/race_flow.h, BotSpec::player.
        b.player = json::truthy(it->second->find("player"));
        if (st && st->type == Value::OBJ) { b.hasStats = true; b.stats = statsOf(*st); }
        const PlayerDesc pd{b.id, b.hasStats, b.stats, true};
        rs->seats.push_back(pd);
        if (b.player) rs->humans.push_back(pd);
        rs->bots.push_back(std::move(b));
      } else {
        PlayerDesc pd;
        pd.id = json::id_of<Id>(pid);
        if (st && st->type == Value::OBJ) { pd.hasStats = true; pd.stats = statsOf(*st); }
        rs->seats.push_back(pd);
        rs->humans.push_back(pd);
      }
    }
  }
  return h;
}

void ttp_session_start(int h, int countdownSeconds) {
  RuntimeSession* rs = get(h);
  if (!rs || rs->started) return;
  // A race, not the lobby's bare demo: the shells call this on the countdown
  // gate, so the resolution may be judged from here (kOpeningSec).
  if (countdownSeconds >= 0) ttp::rt::renderScale().raceStarted();

  if (countdownSeconds < 0) {
    // Bare-Game mode (conformance replay): racing from frame 0, no countdown/
    // session beats. Incompatible with a lazily built session.
    if (rs->built) return;
    rs->started = true;
    rs->bare = true;
    rs->racingBare = true;
    std::vector<PlayerDesc> players = rs->gridPlayers();
    RuntimeSession* self = rs;
    auto onEvent = [self](const Event& e) {
      self->outQueue.push_back(e.toValue());
      audio_tap_event(self->handle, e);
    };
    rs->game = std::make_unique<Game>(players, rs->track, onEvent, rs->forceItem);
    rs->eng = rs->game.get();
    buildBots(*rs);
    return;
  }

  buildSession(rs);
  rs->started = true;
  rs->session->startCountdown(countdownSeconds, audio_cue_lead(h));
}

// One step of dtMs, then the item showcase's decision for that step.
static void stepSession(RuntimeSession* rs, double dtMs) {
  bool racing;
  if (rs->bare) {
    if (rs->pausedBare) return;
    racing = rs->racingBare;
    if (racing) {
      rs->driveBots();
      rs->eng->update(dtMs);
    }
  } else {
    if (rs->session->paused()) return;
    racing = rs->session->racing();
    if (racing) rs->driveBots();  // drive-then-update, only while racing
    rs->session->update(dtMs);
  }
  if (!racing || rs->showcase == ttp::rt::shot_hold::Showcase::None) return;
  const auto cars = showcaseCars(*rs);
  if (rs->showcase == ttp::rt::shot_hold::Showcase::Banana) {
    const auto step = ttp::rt::shot_hold::bananaShowcase(rs->showcaseState, dtMs / 1000, cars);
    if (step.release) {
      Input in;
      in.hasH = true; in.h = 0;
      rs->eng->processInput(rs->showcaseHolder, in);
    }
    holdBanana(*rs, step.hold);
    return;
  }
  if (rs->showcase == ttp::rt::shot_hold::Showcase::Strip || rs->showcase == ttp::rt::shot_hold::Showcase::StripOn
      || rs->showcase == ttp::rt::shot_hold::Showcase::StripOff) {
    // The AI-driven field in formation (shot_hold.h), counted from the back of
    // the grid, where a preview's player seat starts: car k drives
    // SHOWCASE_STRIP_GAP_M * k ahead of the back car's place, the back car
    // mid-lane and the rest alternately nearer the asphalt and nearer the
    // kerb. On the strip on the right wherever the road carries enough of one,
    // else on the asphalt's right half. The field runs at the pace of the car
    // furthest behind its place: every other car brakes back onto its own.
    // The next driveBots steers and brakes for it.
    namespace sh = ttp::rt::shot_hold;
    rs->showcaseState.stripT += dtMs / 1000;
    const bool out = rs->showcase == sh::Showcase::StripOn
        || (rs->showcase == sh::Showcase::Strip
            && std::fmod(rs->showcaseState.stripT, sh::SHOWCASE_STRIP_CYCLE_S) > sh::SHOWCASE_STRIP_ROAD_S);
    constexpr double SLACK = 0.3, FULL_BRAKE = 2.0;   // metres past its place: no brake, full brake
    std::vector<std::pair<AiController*, const Car*>> field;
    for (auto b = rs->bots.rbegin(); b != rs->bots.rend(); ++b)
      for (const auto& cp : rs->eng->cars())
        if (b->ai && cp->id == b->id) field.push_back({b->ai.get(), cp.get()});
    double pace = INFINITY;
    for (size_t k = 0; k < field.size(); k++)
      pace = std::min(pace, field[k].second->totalS - k * sh::SHOWCASE_STRIP_GAP_M);
    for (size_t k = 0; k < field.size(); k++) {
      const Car& car = *field[k].second;
      const double share = k == 0 ? 0.5 : k % 2 ? 0.25 : 0.75;
      const double lat = out && car.sandR > 1.0
          ? car.asphaltMid + rs->track.roadWidth / 2 + share * car.sandR
          : car.asphaltMid + share * rs->eng->maxLat();
      const double past = car.totalS - k * sh::SHOWCASE_STRIP_GAP_M - pace;
      field[k].first->holdLane(lat, std::max(0.0, std::min(1.0, (past - SLACK) / (FULL_BRAKE - SLACK))));
      // "+monster": each car transforms again as soon as its truck wears off
      if (rs->showcaseMonster && !(car.monsterT > 0)) {
        rs->eng->giveItem(car.id, "monster", false, 0);
        rs->eng->useItem(car.id);
      }
    }
    return;
  }
  const int pick = ttp::rt::shot_hold::showcasePick(rs->showcase, rs->showcaseState, dtMs / 1000, cars);
  if (pick < 0) return;
  const Id id = rs->eng->cars()[pick]->id;
  rs->eng->giveItem(id, rs->showcase == ttp::rt::shot_hold::Showcase::Monster ? "monster" : "rocket",
                    false, 0);
  rs->eng->useItem(id);
}

void ttp_update(int h, double dtMs) {
  RuntimeSession* rs = get(h);
  if (!rs || !rs->started) return;
  if (!rs->holdArmed || !rs->eng) {
    stepSession(rs, dtMs);
    return;
  }
  // A HELD race steps in fixed increments (ttp/shot_hold.h), so the card is
  // the same race at any frame rate. A backlog past a few steps is dropped: a
  // slow renderer then takes longer to reach the moment, never a different one.
  namespace sh = ttp::rt::shot_hold;
  constexpr int MAX_STEPS = 6;
  rs->holdAccumMs = std::min(rs->holdAccumMs + dtMs, MAX_STEPS * sh::FIXED_STEP_MS);
  while (rs->holdAccumMs >= sh::FIXED_STEP_MS) {
    rs->holdAccumMs -= sh::FIXED_STEP_MS;
    const double ms = 1000 * sh::allow(rs->hold, rs->holdState, rs->eng->elapsed(),
                                       sh::FIXED_STEP_MS / 1000);
    if (ms <= 0) {
      rs->holdAccumMs = 0;
      return;
    }
    if (sh::trailDue(rs->hold, rs->holdState, rs->eng->elapsed())) {
      const int pick = sh::stagePick(rs->hold.item, showcaseCars(*rs), rs->eng->length());
      if (pick >= 0) {
        rs->holdState.trailed = true;
        if (rs->hold.item == sh::Stage::Banana) {
          holdBanana(*rs, pick);
        } else {
          const Id id = rs->eng->cars()[pick]->id;
          rs->eng->giveItem(id, rs->hold.item == sh::Stage::Rocket ? "rocket" : "monster", false, 0);
          rs->eng->useItem(id);
        }
      }
    }
    rs->holdRigS += ms / 1000;
    stepSession(rs, ms);
  }
}

int ttp_process_input(int h, const char* idJson, int mask, double s, double b, double u,
                      double hold, double drift) {
  RuntimeSession* rs = get(h);
  if (!rs) return -1;
  if (!rs->eng) buildSession(rs);
  if (!rs->eng) return -1;
  // Looked up before the apply so an identity that matches nothing is a -1
  // rather than a well-formed no-op. Game::processInput finds the car itself;
  // this second scan is over at most FIELD_SIZE cars at CONTROL rate, which is
  // two orders off anything that matters here.
  const Id id = parse_scalar_id(idJson);
  if (!rs->eng->hasCar(id)) return -1;
  Input in;
  if (mask & 1) { in.hasS = true; in.s = s; }
  if (mask & 2) { in.hasB = true; in.b = b; }
  if (mask & 4) { in.hasU = true; in.u = u; }
  if (mask & 8) { in.hasH = true; in.h = hold; }
  if (mask & 16) { in.hasD = true; in.d = drift; }
  rs->eng->processInput(id, in);
  return mask & 31;
}

const char* ttp_snapshot_json(int h) {
  RuntimeSession* rs = get(h);
  if (!rs) return NULL_JSON;
  if (!rs->eng) buildSession(rs);
  if (!rs->eng) return NULL_JSON;
  canonical_stringify_into(rs->eng->getSnapshot(), rs->scratch);
  return rs->scratch.c_str();
}

const char* ttp_results_json(int h) {
  RuntimeSession* rs = get(h);
  if (!rs) return NULL_JSON;
  if (!rs->eng) buildSession(rs);
  if (!rs->eng) return NULL_JSON;
  canonical_stringify_into(rs->eng->getResults(), rs->scratch);
  return rs->scratch.c_str();
}

// A C++ seam defined inside the extern "C" block (it needs the registry
// statics above): the linkage is stated explicitly, as its declaration in
// ttp_session.h carries.
extern "C++" Value ttp_session_drain_events(int h) {
  Value arr = Value::Arr();
  RuntimeSession* rs = get(h);
  if (!rs) return arr;
  for (auto& e : rs->outQueue) arr.push(std::move(e));
  rs->outQueue.clear();
  return arr;
}

extern "C++" const char* ttp_session_track_id(int h) {
  RuntimeSession* rs = get(h);
  return rs ? rs->trackId.c_str() : "";
}

const char* ttp_events_json(int h) {
  RuntimeSession* rs = get(h);
  if (!rs) return EMPTY_ARR;
  // Drained every frame, empty on almost all of them (events are countdown
  // beats, pickups, laps, finishes) — skip the build/stringify/JS-string
  // round trip for the common case. The shell short-circuits on "[]" too.
  if (rs->outQueue.empty()) return EMPTY_ARR;
  canonical_stringify_into(ttp_session_drain_events(h), rs->scratch);
  return rs->scratch.c_str();
}

int ttp_has_car(int h, const char* idJson) {
  RuntimeSession* rs = get(h);
  if (rs && !rs->eng) buildSession(rs);
  return rs && rs->eng && rs->eng->hasCar(parse_scalar_id(idJson)) ? 1 : 0;
}

int ttp_car_finished(int h, const char* idJson) {
  RuntimeSession* rs = get(h);
  if (rs && !rs->eng) buildSession(rs);
  if (!rs || !rs->eng) return -1;
  bool out = false;
  if (!rs->eng->carFinished(parse_scalar_id(idJson), out)) return -1;
  return out ? 1 : 0;
}

const char* ttp_car_ids_json(int h) {
  RuntimeSession* rs = get(h);
  if (rs && !rs->eng) buildSession(rs);
  if (!rs || !rs->eng) return EMPTY_ARR;
  Value arr = Value::Arr();
  for (const auto& c : rs->eng->cars()) arr.push(c->id.toValue());
  canonical_stringify_into(arr, rs->scratch);
  return rs->scratch.c_str();
}

int ttp_car_world_pos(int h, const char* idJson, double* out3) {
  const Game* picture = ttp_session_picture(h);
  if (!picture || !out3) return 0;
  const Id id = parse_scalar_id(idJson);
  for (const auto& c : picture->cars()) {
    if (c->id == id) {
      out3[0] = c->pose.pos.x;
      out3[1] = c->pose.pos.y;
      out3[2] = c->pose.pos.z;
      return 1;
    }
  }
  return 0;
}

int ttp_track_point(int h, double s, double lat, double* out3) {
  RuntimeSession* rs = get(h);
  if (rs && !rs->eng) buildSession(rs);
  if (!rs || !rs->eng || !out3) return 0;
  Frame f = rs->eng->centerline()->sampleAt(s);  // fresh frame
  f.pos.addScaledVector(f.lateral, lat);
  out3[0] = f.pos.x;
  out3[1] = f.pos.y;
  out3[2] = f.pos.z;
  return 1;
}

int ttp_force_remove_car(int h, const char* idJson) {
  RuntimeSession* rs = get(h);
  if (!rs || !rs->eng) return 0;
  const Id id = parse_scalar_id(idJson);
  const bool removed = rs->session ? rs->session->forceRemoveCar(id) : rs->eng->removeCar(id);
  // Both clocks share the roster. A forfeited car must also leave the
  // visible simulation, where it could still hit the cars on screen.
  if (removed && rs->finishPicture) {
    rs->finishPicture->removeCar(id);
    auto& drivers = rs->finishDrivers;
    drivers.erase(std::remove_if(drivers.begin(), drivers.end(),
                                 [&](const auto& d) { return d.first == id; }), drivers.end());
  }
  return removed;
}

int ttp_rekey_car(int h, const char* oldJson, const char* newJson) {
  return ttp_session_rekey(h, parse_scalar_id(oldJson), parse_scalar_id(newJson));
}

void ttp_force_finish(int h, const char* idJson, double time) {
  RuntimeSession* rs = get(h);
  if (!rs || !rs->eng) return;
  rs->eng->forceFinish(parse_scalar_id(idJson), true, time);
}

void ttp_hold_end(int h, int on) {
  RuntimeSession* rs = get(h);
  if (rs && rs->session) rs->session->holdEnd(on != 0);
}

void ttp_coast(int h, double dtMs) {
  RuntimeSession* rs = get(h);
  if (!rs || !rs->session || rs->session->paused()) return;
  if (!rs->finishPicture && !rs->session->ended()) return;
  ttp::rt::renderScale().coasted();
  if (rs->finishPicture) {
    for (auto& driver : rs->finishDrivers)
      rs->finishPicture->driveBot(driver.first, driver.second, nullptr);
    rs->finishPicture->update(dtMs);
    return;
  }
  AudioMute silent;
  const size_t queued = rs->outQueue.size();
  rs->driveBots();   // a bot the DNF ladder cut off is still racing
  rs->session->coast(dtMs);
  rs->outQueue.resize(queued);
}

// Bound the work on the display thread. The queue stays on this session
// until the final batch, so the shell publishes the standings only once.
static bool scoreBatch(RuntimeSession* rs) {
  AudioMute silent;
  constexpr int stepsPerFrame = 64;
  return rs->session->fastForward([rs]() { rs->driveBots(); }, stepsPerFrame);
}

int ttp_fast_forward_batch(int h) {
  RuntimeSession* rs = get(h);
  if (!rs || !rs->session) return 0;
  // Save the last live tick before the first batch moves the scoring field.
  // The renderer follows this copy through the fade, including the frame
  // that publishes results. Never switch cameras to the fast-forwarded cars.
  if (!rs->finishPicture && rs->session->racing() && !rs->session->paused() && !rs->eng->raceOver()) {
    rs->finishPicture = rs->eng->forDisplay();
    for (const auto& b : rs->bots)
      if (b.ai) rs->finishDrivers.emplace_back(b.id, *b.ai);
  }
  return scoreBatch(rs);
}

void ttp_fast_forward(int h) {
  RuntimeSession* rs = get(h);
  if (!rs || !rs->eng) return;
  if (rs->session) {
    // A synchronous skip draws no intermediate frames and needs no copy.
    // A paused batch asks to be resumed later. Never spin waiting for it.
    while (!rs->session->paused() && scoreBatch(rs)) {}
  } else if (rs->racingBare && !rs->pausedBare) {
    AudioMute silent;
    long guard = 0;
    while (!rs->eng->raceOver() && guard++ < 100000) {
      rs->driveBots();
      rs->eng->update(1000.0 / 30.0);
    }
  }
}

void ttp_pause(int h) {
  RuntimeSession* rs = get(h);
  if (!rs) return;
  if (rs->session) rs->session->pause();
  else rs->pausedBare = true;
}

void ttp_resume(int h) {
  RuntimeSession* rs = get(h);
  if (!rs) return;
  if (rs->session) rs->session->resume();
  else rs->pausedBare = false;
}

int ttp_racing(int h) {
  RuntimeSession* rs = get(h);
  if (!rs || !rs->started) return 0;
  if (rs->session) return rs->session->racing() ? 1 : 0;
  return rs->racingBare ? 1 : 0;
}

int ttp_shot_hold(int h, const char* holdJson) {
  RuntimeSession* rs = get(h);
  if (!rs || !holdJson) return 0;
  bool ok = false;
  const Value blob = json::parse(holdJson, &ok);
  ttp::rt::shot_hold::Spec spec;
  if (!ok || !ttp::rt::shot_hold::parse(blob, &spec)) return 0;
  rs->hold = spec;
  rs->holdState = {};
  rs->holdArmed = true;
  // A hold a STARTED race already stands at is held now, not on the next
  // step: a still preview (the countdown grid) never steps at all. Not before the
  // start — a TV launch arms before its countdown gate releases, and a hold held
  // then let the harness shoot before the launch's GO beat had been performed.
  if (rs->started && rs->eng && rs->eng->elapsed() >= spec.simS)
    rs->holdState.held = true;
  return 1;
}

int ttp_item_showcase(int h, const char* kind) {
  RuntimeSession* rs = get(h);
  if (!rs) return 0;
  rs->showcase = ttp::rt::shot_hold::parseShowcase(kind);
  rs->showcaseMonster = ttp::rt::shot_hold::showcaseMonster(kind);
  rs->showcaseState = {};
  // a strip showcase's lanes go with it; one that stays holds them again next step
  for (auto& b : rs->bots) if (b.ai) b.ai->releaseLane();
  return 1;
}

int ttp_shot_held(int h) {
  RuntimeSession* rs = get(h);
  return rs && rs->holdArmed && rs->holdState.held ? 1 : 0;
}

int ttp_paused(int h) {
  RuntimeSession* rs = get(h);
  if (!rs) return 0;
  if (rs->session) return rs->session->paused() ? 1 : 0;
  return rs->pausedBare ? 1 : 0;
}

void ttp_dispose(int h) {
  auto it = g_sessions.find(h);
  if (it == g_sessions.end()) return;
  if (it->second->session) it->second->session->dispose();
  g_sessions.erase(it);
  audio_forget_session(h);  // a disposed race is not one the audio can still read
}

double ttp_get_steer_expo(void) { return getSteerExpo(); }
double ttp_debug_drift_boost(double on) { return debugDriftBoost(on); }


// =============================================================================
// Grand Prix / cup series.
// =============================================================================
namespace {
struct GpHandle {
  // The host's offered draw for this apply_race; CupSeries pulls it through the
  // drawNext callback only if the rules call for a draw.
  std::string pendingDraw;
  bool endless = false;
  std::unique_ptr<CupSeries> series;
  std::string scratch;
};
std::map<int, std::unique_ptr<GpHandle>> g_gps;
int g_nextGp = 1;
static GpHandle* gp(int h) {
  auto it = g_gps.find(h);
  return it == g_gps.end() ? nullptr : it->second.get();
}
static Id gpIdFrom(const Value& v) {
  if (v.type == Value::NUM) return Id::Num(v.num);
  if (v.type == Value::STR) return Id::Str(v.str);
  return Id::None();
}

}  // namespace

int ttp_gp_create(const char* cupJson, int endless) {
  ttp::clear_error();
  bool ok = false;
  Value c = cupJson && *cupJson ? json::parse(cupJson, &ok) : Value::Null();
  if (!ok || c.type != Value::OBJ) {
    ttp::set_error("ttp_gp_create: expected a cup object {id, name, tracks:[…]}, got "
                   + ttp::error_excerpt(cupJson));
    return 0;
  }
  GpCup cup;
  if (const Value* x = c.find("id")) cup.id = x->str;
  if (const Value* x = c.find("name")) cup.name = x->str;
  if (const Value* x = c.find("tracks")) {
    if (x->type != Value::ARR) {
      ttp::set_error("ttp_gp_create: `tracks` must be an array of track ids");
      return 0;
    }
    for (const Value& t : x->arr) cup.tracks.push_back(t.str);
  }
  // Both spellings of "no races" land here: an absent `tracks` and an empty one.
  if (cup.tracks.empty()) {
    ttp::set_error("ttp_gp_create: a cup needs at least one track; `tracks` was "
                   + std::string(c.find("tracks") ? "empty" : "absent"));
    return 0;
  }

  auto gh = std::make_unique<GpHandle>();
  GpHandle* raw = gh.get();
  raw->endless = endless != 0;
  if (raw->endless) {
    gh->series = std::make_unique<CupSeries>(cup, [raw]() { return raw->pendingDraw; });
  } else {
    gh->series = std::make_unique<CupSeries>(cup);
  }
  const int h = g_nextGp++;
  g_gps[h] = std::move(gh);
  return h;
}

void ttp_gp_dispose(int h) { g_gps.erase(h); }

// The live series behind a handle — the seam the other shims read metadata
// through (ttp_session.h), so no scalar-getter export outlives ttp_gp_state_json.
// extern "C++": defined inside the extern "C" block, C++ linkage as declared.
extern "C++" ttp::CupSeries* ttp_gp_series(int h) {
  GpHandle* g = gp(h);
  return g ? g->series.get() : nullptr;
}

void ttp_gp_apply_race(int h, const char* resultsJson, const char* fieldJson,
                       const char* drawnTrackIdOrNull) {
  GpHandle* g = gp(h);
  if (!g) return;
  g->pendingDraw = drawnTrackIdOrNull ? drawnTrackIdOrNull : "";

  std::vector<GpResult> results;
  bool ok = false;
  Value r = resultsJson && *resultsJson ? json::parse(resultsJson, &ok) : Value::Null();
  if (ok && r.type == Value::ARR) {
    for (const Value& e : r.arr) {
      GpResult gr{Id::None(), 0, false};
      if (const Value* x = e.find("playerId")) gr.playerId = gpIdFrom(*x);
      if (const Value* x = e.find("rank")) gr.rank = (int)x->num;
      if (const Value* x = e.find("finished")) gr.finished = x->b;
      results.push_back(gr);
    }
  }

  std::vector<GpFieldEntry> field;
  ok = false;
  Value f = fieldJson && *fieldJson ? json::parse(fieldJson, &ok) : Value::Null();
  if (ok && f.type == Value::ARR) {
    for (const Value& e : f.arr) {
      GpFieldEntry fe{Id::None(), "", 0, false};
      if (const Value* x = e.find("peerIndex")) fe.peerIndex = gpIdFrom(*x);
      if (const Value* x = e.find("name")) fe.name = x->str;
      if (const Value* x = e.find("colorIndex")) fe.colorIndex = (int)x->num;
      if (const Value* x = e.find("ai")) fe.ai = x->b;
      field.push_back(fe);
    }
  }
  g->series->applyRace(results, field);
}

void ttp_gp_advance(int h) { GpHandle* g = gp(h); if (g) g->series->advance(); }

extern "C++" Value ttp_gp_standings_value(int h) {
  Value arr = Value::Arr();
  GpHandle* g = gp(h);
  if (!g) return arr;
  for (const GpStanding& st : g->series->standings()) {
    Value o = Value::Obj();
    o.set("playerId", st.playerId.toValue());
    // An unseated row's name/colorIndex are JS undefined, i.e. ABSENT keys —
    // Value's default UNDEF is dropped by canonical_stringify, so leaving them
    // unset is exactly what the JS twin serialized.
    if (!st.seatNull) {
      o.set("name", Value::Str(st.name));
      o.set("colorIndex", Value::Num(st.colorIndex));
    }
    o.set("ai", Value::Bool(st.ai));
    o.set("points", Value::Num(st.points));
    o.set("gained", Value::Num(st.gained));
    o.set("lastRank", st.lastRankNull ? Value::Null() : Value::Num(st.lastRank));
    arr.push(std::move(o));
  }
  return arr;
}

const char* ttp_gp_state_json(int h) {
  GpHandle* g = gp(h);
  if (!g) return NULL_JSON;
  const CupSeries& s = *g->series;
  const GpCup& c = s.cup();
  Value cup = Value::Obj();
  cup.set("id", Value::Str(c.id));
  cup.set("name", Value::Str(c.name));
  Value tr = Value::Arr();
  for (const std::string& t : c.tracks) tr.push(Value::Str(t));
  cup.set("tracks", std::move(tr));

  Value o = Value::Obj();
  o.set("cup", std::move(cup));
  o.set("currentTrack", Value::Str(s.currentTrackId()));
  o.set("endless", Value::Bool(s.endless()));
  o.set("finished", Value::Bool(s.finished()));
  o.set("needsDraw", Value::Bool(s.endless() && s.raceIndex() >= s.raceCount() - 1));
  // A real null after a cup's last race — the "" the old getter spelled was a
  // JS-null wart every consumer had to know about.
  const std::string next = s.nextTrackId();
  o.set("nextTrack", next.empty() ? Value::Null() : Value::Str(next));
  o.set("raceCount", Value::Num(s.raceCount()));
  o.set("raceIndex", Value::Num(s.raceIndex()));
  o.set("standings", ttp_gp_standings_value(h));
  canonical_stringify_into(o, g->scratch);
  return g->scratch.c_str();
}

void ttp_gp_rekey(int h, const char* oldIdJson, const char* newIdJson) {
  GpHandle* g = gp(h);
  if (!g) return;
  bool ok1 = false, ok2 = false;
  Value a = json::parse(oldIdJson, &ok1), b = json::parse(newIdJson, &ok2);
  if (!ok1 || !ok2) return;
  g->series->rekey(gpIdFrom(a), gpIdFrom(b));
}

const char* ttp_track_json(const char* trackId, int laps, uint32_t seed) {
  static std::string out;
  if (!trackId) return nullptr;
  const TrackDef* def = find_track_def(trackId);
  if (!def) return nullptr;
  const RaceTrack rt = build_race_track(*def, laps, seed);
  const rtjson::Writer w(rtjson::decimal_number);
  out = w.object(rt);
  return out.c_str();
}

const char* ttp_track_build_json(const char* descriptorJson, int laps, uint32_t seed) {
  static std::string out;
  if (!descriptorJson) return nullptr;
  bool ok = false;
  const Value desc = json::parse(descriptorJson, &ok);
  if (!ok || desc.type != Value::OBJ) return nullptr;

  // The arrays TrackDef points into must outlive build_race_track, so they live
  // here for the length of the call.
  ParsedTrackDef parsed;
  if (!parse_track_def(desc, parsed)) return nullptr;

  const RaceTrack rt = build_race_track(parsed.def, laps, seed);
  const rtjson::Writer w(rtjson::decimal_number);
  out = w.object(rt);
  return out.c_str();
}

// Resolve an "id or descriptor" argument into a built track and its Centerline,
// MEMOIZED on the argument string. A leading '{' is the only thing that
// distinguishes the two, and no track id can start with one.
//
// The memo is one entry deep, and it is load-bearing for the three audit entry
// points below rather than a micro-optimization: every one of them is called in
// a loop that asks about the SAME track over and over. The helicoid check in
// tests/track.test.js samples four shipped tracks every frame of a 3000-frame
// race, so rebuilding per call was 15.4 s of an 18.5 s `npm test` — against
// 0.15 s of actual simulation. scripts/track-gen.mjs has the same shape,
// asking one candidate for a sweep and then a frame list in a row. One
// entry is the right depth: the hot pattern is a run of calls about one track,
// and a seed scan walking thousands of DISTINCT descriptors would only thrash a
// bigger cache (the same reasoning as scripts/native-track.mjs's MEMO_MAX).
//
// Safe to share because every caller below is READ-ONLY over both, and
// Centerline's only mutable state is the scratch buffers it overwrites per
// query (centerline.h) — a reused one returns bit-identical frames. None of
// this is on the game's path: the sim builds its own track in ttp_session_begin.
namespace {
struct TrackCache {
  RaceTrack rt;
  std::unique_ptr<Centerline> cl;
};
}  // namespace

static const TrackCache* track_by_id_or_descriptor(const char* arg) {
  if (!arg) return nullptr;
  static std::string key;
  static TrackCache cache;
  static bool valid = false;
  if (valid && key == arg) return &cache;

  // Dropped BEFORE the build, so a refused descriptor cannot leave the previous
  // track answerable under the new key.
  valid = false;
  RaceTrack rt;
  if (arg[0] == '{') {
    bool ok = false;
    const Value desc = json::parse(arg, &ok);
    if (!ok || desc.type != Value::OBJ) return nullptr;
    ParsedTrackDef parsed;
    if (!parse_track_def(desc, parsed)) return nullptr;
    rt = build_race_track(parsed.def, 3, 1u);
  } else {
    const TrackDef* def = find_track_def(arg);
    if (!def) return nullptr;
    rt = build_race_track(*def, 3, 1u);
  }
  cache.rt = std::move(rt);
  cache.cl = make_centerline(cache.rt);
  key = arg;
  valid = true;
  return &cache;
}

// One interpolated frame, as the shape the tools read.
static Value frameValue(Centerline& cl, double s);

static Value vec3Value(const Vec3& v) {
  Value o = Value::Obj();
  o.set("x", Value::Num(v.x));
  o.set("y", Value::Num(v.y));
  o.set("z", Value::Num(v.z));
  return o;
}

static Value frameValue(Centerline& cl, double s) {
  const Frame f = cl.sampleAt(s);
  Value o = Value::Obj();
  o.set("s", Value::Num(s));
  o.set("pos", vec3Value(f.pos));
  o.set("tangent", vec3Value(f.tangent));
  o.set("up", vec3Value(f.up));
  o.set("lateral", vec3Value(f.lateral));
  o.set("width", Value::Num(f.width));
  // the strip each side (L: -lateral), inside `width`: the asphalt's centre
  // stands (sandL - sandR) / 2 along `lateral`
  o.set("sandL", Value::Num(f.sandL));
  o.set("sandR", Value::Num(f.sandR));
  return o;
}

const char* ttp_track_supports_json(const char* trackIdOrDescriptor) {
  static std::string out;
  const TrackCache* cached = track_by_id_or_descriptor(trackIdOrDescriptor);
  if (!cached) return nullptr;
  const RaceTrack& rt = cached->rt;

  // The audit treats a bridge pillar and a loop shaft alike; they differ only in
  // where their top sits (a shaft is cut to the deck underside it holds up).
  struct Probe { Post post; const char* kind; };
  std::vector<Probe> probes;
  probes.reserve(rt.pillars.size() + rt.supportPosts.size());
  for (const Pillar& p : rt.pillars)
    probes.push_back({ Post{ p.x, p.z, p.radius, p.baseY, p.topY }, "pillar" });
  for (const SupportPost& p : rt.supportPosts)
    probes.push_back({ Post{ p.x, p.z, p.radius, p.baseY, p.contactPos.y }, "shaft" });

  Value posts = Value::Arr();
  for (const Probe& pr : probes) {
    double worst = 0, at = 0;
    bool any = false;
    for (const OutSample& sm : rt.samples) {
      const PostHit hit = post_at_sample(sm, pr.post);
      if (!hit.valid) continue;
      if (!any || hit.intrusion > worst) { worst = hit.intrusion; at = sm.s; any = true; }
    }
    Value o = Value::Obj();
    o.set("kind", Value::Str(pr.kind));
    o.set("x", Value::Num(pr.post.x));
    o.set("z", Value::Num(pr.post.z));
    o.set("radius", Value::Num(pr.post.radius));
    // No sample ever had a say: the post is nowhere near a corridor. Report it as
    // fully clear rather than as a zero-depth graze.
    o.set("intrusion", Value::Num(any ? worst : -1.0));
    o.set("s", Value::Num(any ? at : 0.0));
    posts.push(std::move(o));
  }

  // Each ghost pole's (s, lat) put back into world space through the builder's
  // own centreline sampler, so the audit can ask whether a real post stands there.
  Centerline& cl = *cached->cl;
  Value autoPoles = Value::Arr();
  for (const AutoPole& ap : rt.autoPoles) {
    const Frame f = cl.sampleAt(ap.s);
    Value o = Value::Obj();
    o.set("s", Value::Num(ap.s));
    o.set("lat", Value::Num(ap.lat));
    o.set("radius", Value::Num(ap.radius));
    o.set("x", Value::Num(f.pos.x + f.lateral.x * ap.lat));
    o.set("z", Value::Num(f.pos.z + f.lateral.z * ap.lat));
    autoPoles.push(std::move(o));
  }

  Value root = Value::Obj();
  root.set("posts", std::move(posts));
  root.set("autoPoles", std::move(autoPoles));
  out = canonical_stringify(root);
  return out.c_str();
}

const char* ttp_track_sweep_json(const char* trackIdOrDescriptor, double step) {
  static std::string out;
  if (!(step > 0)) return nullptr;
  const TrackCache* cached = track_by_id_or_descriptor(trackIdOrDescriptor);
  if (!cached) return nullptr;
  const RaceTrack& rt = cached->rt;

  Centerline& cl = *cached->cl;
  Value arr = Value::Arr();
  // `s <= length` inclusive, matching the JS callers' `for (s = 0; s <= L; s += step)`
  // — the last frame lands on the lap line, which wraps to the first.
  for (double s = 0; s <= rt.length; s += step) arr.push(frameValue(cl, s));
  out = canonical_stringify(arr);
  return out.c_str();
}

const char* ttp_track_frames_json(const char* trackIdOrDescriptor, const char* sListJson) {
  static std::string out;
  if (!sListJson) return nullptr;
  bool ok = false;
  const Value list = json::parse(sListJson, &ok);
  if (!ok || list.type != Value::ARR) return nullptr;
  for (const Value& v : list.arr) if (v.type != Value::NUM) return nullptr;

  const TrackCache* cached = track_by_id_or_descriptor(trackIdOrDescriptor);
  if (!cached) return nullptr;
  Centerline& cl = *cached->cl;
  Value arr = Value::Arr();
  for (const Value& v : list.arr) arr.push(frameValue(cl, v.num));
  out = canonical_stringify(arr);
  return out.c_str();
}

// ---- the top-down schematic + its snapshot codec ----------------------------
// Marshalling only; every rule is in libttp-track/ttp/schematic.h, where
// tracktest/schematic_check.cc gates it against the JS-recorded corpus.
// Fills rather than returns: this block is inside extern "C", where a function
// returning a C++ type earns -Wreturn-type-c-linkage even with internal linkage.
namespace {
void schematicInto(const ttp::schematic::Schematic& s, Value& o) {
  o = Value::Obj();
  o.set("viewBox", Value::Str(s.viewBox));
  o.set("d", Value::Str(s.d));
  if (s.hasStart) {
    Value st = Value::Obj();
    st.set("x", Value::Num(s.start.x));
    st.set("y", Value::Num(s.start.y));
    o.set("start", std::move(st));
  } else {
    o.set("start", Value::Null());
  }
  // Absent, not zeroed, for a sample-less track — see the header.
  if (s.hasProj) {
    Value p = Value::Obj();
    p.set("minX", Value::Num(s.proj.minX));
    p.set("minZ", Value::Num(s.proj.minZ));
    p.set("scale", Value::Num(s.proj.scale));
    p.set("offX", Value::Num(s.proj.offX));
    p.set("offZ", Value::Num(s.proj.offZ));
    o.set("proj", std::move(p));
  }
}
}  // namespace

// An id answers out of the bake (generated/track_maps.h) and builds nothing; a
// descriptor builds and projects, which is how that bake is made.
const char* ttp_track_schematic_json(const char* trackIdOrDescriptor) {
  static std::string out;
  if (!trackIdOrDescriptor) return nullptr;
  ttp::schematic::Schematic s;
  if (trackIdOrDescriptor[0] == '{') {
    const TrackCache* cached = track_by_id_or_descriptor(trackIdOrDescriptor);
    if (!cached) return nullptr;
    s = ttp::schematic::build(cached->rt);
  } else {
    const TrackMapDef* m = find_track_map(trackIdOrDescriptor);
    if (!m) return nullptr;
    s = ttp::schematic::baked(*m);
  }
  Value v;
  schematicInto(s, v);
  out = canonical_stringify(v);
  return out.c_str();
}

const char* ttp_schematic_pack(const char* pathD, double eps) {
  static std::string out;
  out = ttp::schematic::pack(pathD ? pathD : "",
                             eps > 0 ? eps : ttp::schematic::EPS);
  return out.c_str();
}

const char* ttp_schematic_points_json(const char* pathD) {
  static std::string out;
  Value v = Value::Arr();
  for (const ttp::schematic::Point& p : ttp::schematic::points_of(pathD ? pathD : "")) {
    Value pair = Value::Arr();
    pair.push(Value::Num(p.x));
    pair.push(Value::Num(p.y));
    v.push(std::move(pair));
  }
  out = canonical_stringify(v);
  return out.c_str();
}


const char* ttp_item_id(int code) {
  // 1-based so TTP_ITEM_NONE can be 0 without a sentinel that looks like an
  // item; ttp::ITEM_IDS is the sim's own roll table, not a second list.
  if (code < 1 || code > 4) return nullptr;
  return ttp::ITEM_IDS[code - 1];
}

const char* ttp_version(void) {
  static std::string v;
  if (v.empty()) {
    Value o = Value::Obj();
    o.set("contractVersion", Value::Num((double)CONTRACT_VERSION));
    o.set("mathlib", Value::Str(MATHLIB));
    v = canonical_stringify(o);
  }
  return v.c_str();
}

}  // extern "C"
