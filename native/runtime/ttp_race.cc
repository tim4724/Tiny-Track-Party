// ttp_race.cc — the race-orchestration ABI over native/libttp-runtime's
// ttp::rt::race.
//
// MARSHALLING AND GATHERING ONLY. Not one orchestration decision is taken in
// this file: every walk reads its inputs off the live handles (the room and gp
// seams, the session registry), hands the plain structs ttp/race_flow.h
// declares to the rules, and spells the answer back out. raceflow_check.cc
// gates the rules against tests/fixtures/raceflow-corpus.jsonl; abi_check.cc
// holds each walk here to the same decision functions over the same state —
// a wrong key, a dropped null or an id parsed as the wrong JSON type lives
// exactly here and is invisible to a check that calls C++ objects directly.
//
// KEY ORDER IS NOT A CONTRACT — every answer goes out canonical (sorted keys),
// so the order the Values below are built in is free. Key PRESENCE still is
// contract: see ttp_race.h. An `if` that adds a key only on one branch is
// deliberate everywhere it appears.
#include "ttp_error.h"
#include "ttp_race.h"

#include <cmath>
#include <map>
#include <string>
#include <vector>

#include "ttp/ai_driver.h"
#include "ttp/canonical.h"
#include "ttp/grand_prix.h"
#include "ttp/json_parse.h"
#include "ttp/json_read.h"
#include "ttp/perf_stats.h"
#include "ttp/race_flow.h"
#include "ttp/scalar_id.h"
#include "ttp/ui_model.h"
// The live room, race and series, through the seams — see ttp_room.h /
// ttp_session.h / ttp_live.h. This file gains no edge on libttp-party or the
// registries, only on the shim that already links them.
#include "ttp_live.h"
#include "ttp_net.h"
#include "ttp_progress.h"
#include "ttp_room.h"
#include "ttp_runtime.h"
#include "ttp_session.h"

using namespace ttp;
namespace race = ttp::rt::race;
namespace rtui = ttp::rt::ui;

namespace {

// ---- the configured world ----------------------------------------------------
// The one piece of state in this ABI, and the header says why. Unset, a start
// resolves no cup and the CPU fill seats nobody.
race::FieldWorld g_world;
std::vector<race::Cup> g_cups;
// The bench latch (ttp_race_autopilot_players). Off is the shipping path and
// the only path any recorded launch takes.
bool g_autopilotPlayers = false;
// Per room, the seed of the race that STARTED the current series. The CPU
// fill keeps its cars, personas and skins across the cup (FieldWorld::fieldSeed).
std::map<int, double> g_fieldSeed;

// ---- scratch buffers ---------------------------------------------------------
// One per string-returning export rather than one shared: a shell reads the
// start answer and then immediately the demo signature on the same tick, and a
// single buffer would hand the second call's bytes to a caller still holding the
// first's pointer.
std::string g_bufPersonas, g_bufOps, g_bufDemo, g_bufDemoNext, g_bufStart, g_bufLaunch,
    g_bufEvents, g_bufFlag, g_bufAdvance, g_bufReturn, g_bufEndParty,
    g_bufPause, g_bufResume,
    g_bufForfeit, g_bufRekey, g_bufAutoPause, g_bufBench, g_bufPreviewCupRace, g_bufPrepare;

const char* put(std::string& buf, const Value& v) {
  canonical_stringify_into(v, buf);
  return buf.c_str();
}

// ---- Value readers -----------------------------------------------------------
// The three that name this layer's option types; everything else is
// ttp/json_read.h, shared with the other ABIs and with the checks that replay
// them.
race::Id idOf(const Value* v) { return json::id_of<race::Id>(v); }
race::OptNum numOf(const Value* v) { return json::opt_num<race::OptNum>(v); }
race::OptStr strOf(const Value* v) { return json::opt_str<race::OptStr>(v); }

std::vector<std::string> strListOf(const Value* arr) {
  std::vector<std::string> out;
  if (arr && arr->type == Value::ARR)
    for (const Value& e : arr->arr) if (e.type == Value::STR) out.push_back(e.str);
  return out;
}
// A world whose botCap comes off THIS call rather than the configured one: the
// ?bots cap is a per-launch debug hook, not part of the boot world.
race::FieldWorld worldWithCap(const char* botCapJson) {
  race::FieldWorld w = g_world;
  w.botCap = numOf(nullptr);
  Value cap = json::parse_or(botCapJson, Value::Null());
  if (cap.type == Value::NUM) w.botCap = race::OptNum::Of(cap.num);
  return w;
}

// The CPU fill's skill for a race on `trackId`: its cup's difficulty through
// ttp::AI_TIER_SKILL. A track in no cup (the dev tracks) races the full bot,
// which aiSkillForTier answers for the 0 a cup-less track gets.
double botSkillFor(const std::string& trackId) {
  return ttp::aiSkillForTier(rtui::shippedCupDifficulty(trackId));
}

// ---- the live gathers --------------------------------------------------------

// The room's players as the race rules take them. The roster crosses as ui
// entries (ttp_live.h); the field types are 1:1.
std::vector<race::Human> humansOfEntries(const std::vector<rtui::RosterEntry>& es) {
  std::vector<race::Human> out;
  for (const rtui::RosterEntry& e : es) {
    race::Human h;
    h.peerIndex = e.peerIndex;
    h.name = e.name;
    h.colorIndex = static_cast<int>(e.colorIndex);
    h.carIndex = e.carIndex;
    h.skinIndex = static_cast<int>(e.skinIndex);
    out.push_back(std::move(h));
  }
  return out;
}

// The start gate's whole input off the live room: phase, connected players and
// the stored pick. Draws are the caller's (the protocol in ttp_race.h).
race::StartInput startInputOf(int roomHandle, int sceneReady) {
  race::StartInput si;
  si.roomState = rtui::roomStateOf(ttp_room_state_name(roomHandle));
  si.sceneReady = sceneReady != 0;
  const Value pick = ttp_room_pick_value(roomHandle);
  si.selectedTrackId = strOf(pick.find("trackId"));
  si.mode = json::str_field(pick, "mode");
  si.cupId = strOf(pick.find("cupId"));
  si.trackId = json::str_field(pick, "trackId");
  si.randomRaces = json::num_field(pick, "randomRaces");
  si.cups = g_cups;
  si.players = humansOfEntries(ttp_live_roster_players(roomHandle, /*connectedOnly=*/true));
  return si;
}

race::OptStr optStrOfC(const char* s) {
  return s && *s ? race::OptStr::Of(s) : race::OptStr();
}

// The launch, shared by the start walk and the cup chain's launch. The grid
// rule is the GAME's and lives in race_flow.cc (orderGrid): humans always start
// at the back. All this walk supplies is the chain — a series race grids by the
// previous race's finish order (gridOrder), empty on a fresh start.
race::LaunchResult launchOff(int roomHandle, std::vector<race::Human> players,
                             double seed, double countdownSeconds,
                             const char* forceItemOrNull, const char* botCapJson,
                             std::vector<race::Id> gridOrder = {}) {
  race::LaunchInput li;
  li.players = std::move(players);
  li.seed = seed;
  const Value pick = ttp_room_pick_value(roomHandle);
  li.trackId = json::str_field(pick, "trackId");
  li.countdownSeconds = countdownSeconds;
  li.forceItem = optStrOfC(forceItemOrNull);
  li.world = worldWithCap(botCapJson);
  li.world.botSkill = botSkillFor(li.trackId);
  li.world.botMistakes = rtui::shippedCupBotMistakes(li.trackId);
  const auto dealt = g_fieldSeed.find(roomHandle);
  li.world.fieldSeed = dealt != g_fieldSeed.end() ? dealt->second : seed;
  li.autopilotPlayers = g_autopilotPlayers;
  li.gridOrder = std::move(gridOrder);
  return race::launchRace(li);
}

// One drained session event, as the finish rule reads it.
race::RaceEvent eventOf(const Value& e) {
  race::RaceEvent ev;
  ev.present = true;
  ev.type = json::str_field(e, "type");
  ev.id = idOf(e.find("id"));
  ev.item = json::str_field(e, "item");
  ev.finished = json::truthy(e.find("finished"));
  return ev;
}

// ---- writers -----------------------------------------------------------------
Value valOf(const race::OptNum& n) { return n.has ? Value::Num(n.v) : Value::Null(); }
Value valOf(const race::OptStr& s) { return s.has ? Value::Str(s.v) : Value::Null(); }

Value personaVal(const race::Persona& p) {
  Value v = Value::Obj();
  v.set("name", Value::Str(p.name));
  v.set("caution", Value::Num(p.caution));
  v.set("laneBias", Value::Num(p.laneBias));
  return v;
}
Value fieldVal(const race::FieldEntry& f) {
  Value v = Value::Obj();
  v.set("peerIndex", f.peerIndex.toValue());
  v.set("name", Value::Str(f.name));
  v.set("colorIndex", Value::Num(f.colorIndex));
  v.set("carIndex", valOf(f.carIndex));
  v.set("skinIndex", Value::Num(f.skinIndex));
  v.set("stats", f.stats);
  v.set("ai", Value::Bool(f.ai));
  return v;
}
Value botVal(const race::BotSpec& b) {
  Value v = Value::Obj();
  v.set("peerIndex", b.peerIndex.toValue());
  v.set("caution", Value::Num(b.caution));
  v.set("laneBias", Value::Num(b.laneBias));
  if (b.skill < 1) v.set("skill", Value::Num(b.skill));   // presence is contract, as `player`
  if (b.mistakes > 1) v.set("mistakes", Value::Num(b.mistakes));
  v.set("seed", Value::Num(b.seed));
  // ONLY when set — key PRESENCE is contract here (this file's header), and an
  // unconditional `player:false` would rewrite every recorded launch's bots
  // array for a marker no shipping launch ever raises.
  if (b.player) v.set("player", Value::Bool(true));
  return v;
}
Value demoVal(const race::DemoEntry& d) {
  Value v = Value::Obj();
  v.set("id", Value::Str(d.id));
  v.set("name", Value::Str(d.name));
  v.set("colorIndex", Value::Num(d.colorIndex));
  v.set("carIndex", valOf(d.carIndex));
  v.set("skinIndex", Value::Num(d.skinIndex));
  v.set("stats", d.stats);
  v.set("persona", personaVal(d.persona));
  v.set("player", Value::Bool(d.player));
  return v;
}
Value carVal(const race::SceneCar& c) {
  Value v = Value::Obj();
  v.set("id", c.id.toValue());
  v.set("colorIndex", Value::Num(c.colorIndex));
  v.set("name", Value::Str(c.name));
  v.set("cell", Value::Bool(c.cell));
  v.set("carIndex", valOf(c.carIndex));
  v.set("skinIndex", Value::Num(c.skinIndex));
  return v;
}
template <typename T, typename F>
Value arrOf(const std::vector<T>& xs, F f) {
  Value a = Value::Arr();
  for (const T& x : xs) a.push(f(x));
  return a;
}
Value idArr(const std::vector<race::Id>& ids) {
  Value a = Value::Arr();
  for (const race::Id& i : ids) a.push(i.toValue());
  return a;
}

// A show-countdown beat's cup line. Shared with the gallery's preview of it.
Value cupRaceVal(const race::Effect& e) {
  Value c = Value::Obj();
  c.set("key", Value::Str(e.cupRaceKey));
  c.set("race", Value::Num(e.cupRace));
  if (e.cupRaceKey != "race") c.set("of", Value::Num(e.cupRaceOf));
  return c;
}

// One effect, spelled exactly as raceFlow.js wrote its literal. The switch is
// exhaustive so a new op that forgets its payload is a -Wswitch warning.
Value effectVal(const race::Effect& e) {
  Value v = Value::Obj();
  v.set("op", Value::Str(race::key(e.op)));
  switch (e.op) {
    case race::Op::SET_FIELD:
      v.set("field", arrOf(e.field, fieldVal));
      v.set("aiIds", idArr(e.aiIds));
      v.set("bots", arrOf(e.bots, botVal));
      break;
    case race::Op::SHOW_SCREEN: v.set("screen", Value::Str(e.str)); break;
    case race::Op::SET_RACE_FLAGS:
      v.set("paused", Value::Bool(e.paused));
      v.set("autoPaused", Value::Bool(e.autoPaused));
      v.set("raceEnded", Value::Bool(e.raceEnded));
      break;
    case race::Op::SET_PAUSE_OVERLAY:
    case race::Op::SET_AUTO_PAUSED: v.set("on", Value::Bool(e.on)); break;
    case race::Op::SET_PAUSE_BUTTON: v.set("shown", Value::Bool(e.shown)); break;
    case race::Op::RESET_SCENE_CARS: v.set("cars", arrOf(e.cars, carVal)); break;
    case race::Op::CREATE_SESSION:
      v.set("trackId", Value::Str(e.str));
      v.set("seed", Value::Num(e.num));
      v.set("forceItem", valOf(e.forceItem));
      v.set("bots", arrOf(e.bots, botVal));
      break;
    case race::Op::TRANSITION: v.set("to", Value::Str(e.str)); break;
    case race::Op::START_COUNTDOWN: v.set("seconds", Value::Num(e.num)); break;
    case race::Op::SHOW_COUNTDOWN:
      v.set("n", Value::Num(e.num));
      v.set("slap", Value::Bool(e.slap));
      v.set("go", Value::Bool(e.go));
      // Absent outside a cup, so a single race's beat keeps its recorded shape.
      if (!e.cupRaceKey.empty()) v.set("cupRace", cupRaceVal(e));
      break;
    case race::Op::BROADCAST_COUNTDOWN: v.set("n", Value::Num(e.num)); break;
    case race::Op::REFRESH_AUTO_PAUSE: v.set("deferred", Value::Bool(e.deferred)); break;
    case race::Op::START_MUSIC: v.set("track", Value::Str(e.str)); break;
    case race::Op::ITEM_PICKUP:
      v.set("id", e.id.toValue());
      v.set("item", Value::Str(e.str));
      break;
    case race::Op::ITEM_READY:
    case race::Op::REMOVE_SCENE_CAR:
    case race::Op::STOP_CAR_AUDIO: v.set("id", e.id.toValue()); break;
    case race::Op::ARM_RESULTS: v.set("ms", Value::Num(e.num)); break;
    case race::Op::ARM_INTERMISSION:
      v.set("ms", Value::Num(e.num));
      v.set("deadline", Value::Num(e.deadline));
      break;
    case race::Op::SET_TRACK: v.set("trackId", Value::Str(e.str)); break;
    case race::Op::FADE_TO_LOBBY: v.set("placeTrack", Value::Bool(e.placeTrack)); break;
    case race::Op::SERIES_REKEY:
    case race::Op::REKEY_SCENE_CAR:
    case race::Op::REKEY_FIELD:
      v.set("oldId", e.id.toValue());
      v.set("newId", e.id2.toValue());
      break;
    case race::Op::STOP_LOBBY_DEMO:
    case race::Op::CLEAR_ITEM_CACHE:
    // BARE since the board became room-retained: `over` selected which board
    // the shell would compose, and no shell composes one. What is left is
    // "republish the snapshot".
    case race::Op::BROADCAST_STANDINGS:
    case race::Op::HIDE_RESULTS:
    case race::Op::REVEAL_CHROME:
    case race::Op::HOLD_CHROME:
    case race::Op::BIND_SESSION:
    case race::Op::PAINT_HUD:
    case race::Op::STOP_MUSIC:
    case race::Op::STOP_VOICES:
    case race::Op::APPLY_RACE_POINTS:
    case race::Op::SHOW_RESULTS:
    case race::Op::CLEAR_INTERMISSION:
    case race::Op::SERIES_ADVANCE:
    case race::Op::CLEAR_SERIES:
    case race::Op::SET_TRACK_FROM_SERIES:
    case race::Op::DISPOSE_SESSION:
    case race::Op::CLEAR_FIELD:
    case race::Op::SYNC_STATE:
    case race::Op::SYNC_FROZEN:
    case race::Op::RETURN_TO_LOBBY:
    case race::Op::CLOSE_ROOM:
    case race::Op::CLEAR_PICK:
    case race::Op::RENDER_LOBBY_PICK:
    case race::Op::REFRESH_LOBBY_DEMO:
    case race::Op::UPDATE_BACKDROP:
    // Bare from the DECISION layer; the executor enriches it with the banked
    // record (`progress`) the same way create-session gains its field rows.
    case race::Op::PERSIST_PROGRESSION:
      break;
  }
  return v;
}
Value effectsVal(const race::Effects& es) { return arrOf(es, effectVal); }

Value wrapEffects(const race::Effects& es) {
  Value v = Value::Obj();
  v.set("effects", effectsVal(es));
  return v;
}

// ---- the executor ------------------------------------------------------------
// The decision layer (race_flow.cc) still answers the FULL corpus-pinned
// effect list; this walk executes the ops whose object lives behind the room
// (the series, the retained field, the standings board, the pick's track) and
// spells the remainder for the shell. What a shell performs is therefore only
// what names a platform API — and what the executor performed is observable
// through the stored state, which is how abi_check gates it.

// What the drain's end-of-race and finish ops need and no effect can carry.
// The drain and the flag fill it in (both emit broadcast-standings, which
// composes against the session); every other walk passes {}, because no other
// emits an op that reads any of it.
struct RaceCtx {
  int sessionHandle = 0;              // the live race a board is composed against
  double autoAdvanceMs = 0;           // the intermission budget the cup chip carries
  const Value* resultRows = nullptr;  // endRace's own rows; null reads the session
};

void executeAndSpell(int roomHandle, const race::Effects& es, const RaceCtx& ctx,
                     Value& out) {
  for (const race::Effect& e : es) {
    switch (e.op) {
      case race::Op::SET_FIELD:
        // Retain the field rows; nothing about them crosses to a shell.
        ttp_room_store_field(roomHandle, arrOf(e.field, fieldVal));
        break;
      case race::Op::CLEAR_FIELD:
        ttp_room_store_field(roomHandle, Value::Null());
        break;
      case race::Op::CLEAR_ITEM_CACHE:
        // Deliberately nothing. The ITEM outbox lives on the SESSION now
        // (ttp_session.h), and this effect is emitted while a race is being
        // LAUNCHED — before create-session, so the session whose outbox it
        // means does not exist yet, and the one it will get is empty by
        // construction. The op stays in the decision layer's list because the
        // corpus pins that list; what it no longer is, is three shells each
        // holding a map for a rule none of them owns.
        break;
      case race::Op::BROADCAST_STANDINGS:
        // COMPOSE AND RETAIN behind the room; the board itself never crosses to
        // a shell, which picks it up on the next lobby frame. What is left for
        // the shell to perform is the republish — the op keeps its name (the
        // frozen raceflow corpus pins the decision layer's list) and loses its
        // payload, because nothing reads `over` outside this arm any more.
        // A no-session compose is refused inside the seam (ttp_live.h); the op
        // still leaves, and republishing an unchanged snapshot is a no-op.
        ttp_live_store_standings(ctx.sessionHandle, roomHandle, e.over, ctx.resultRows,
                                 ctx.autoAdvanceMs);
        out.push(effectVal(e));
        break;
      case race::Op::APPLY_RACE_POINTS: {
        const int gp = ttp_room_series(roomHandle);
        if (gp && ctx.resultRows) {
          // An endless series on its last queued race extends itself from the
          // room's bag — the WHEN is the series engine's (needsDraw).
          std::string drawn;
          const Value st = json::parse_or(ttp_gp_state_json(gp), Value::Obj());
          if (json::truthy(st.find("needsDraw"))) drawn = ttp_live_bag_draw(roomHandle);
          ttp_gp_apply_race(gp, canonical_stringify(*ctx.resultRows).c_str(),
                            canonical_stringify(ttp_room_field_value(roomHandle)).c_str(),
                            drawn.empty() ? nullptr : drawn.c_str());
        }
        break;
      }
      case race::Op::SERIES_ADVANCE:
        if (const int gp = ttp_room_series(roomHandle)) ttp_gp_advance(gp);
        break;
      case race::Op::CLEAR_SERIES:
        ttp_room_store_series(roomHandle, 0);  // disposes the gp handle
        break;
      case race::Op::SET_TRACK_FROM_SERIES: {
        // The net walk owns the store + publish + preview tail; its effects
        // (track-change, publish, ...) merge into this answer in place, so the
        // shell performs them with everything else in index order.
        if (const ttp::CupSeries* s = ttp_gp_series(ttp_room_series(roomHandle))) {
          const Value sub = json::parse_or(
              ttp_net_set_track_json(roomHandle, s->currentTrackId().c_str()), Value::Obj());
          if (const Value* fx = sub.find("effects"))
            if (fx->type == Value::ARR) for (const Value& x : fx->arr) out.push(x);
        }
        break;
      }
      case race::Op::SET_TRACK: {
        // return-to-lobby's re-aim (random re-roll / cup rewind): same merge.
        const Value sub = json::parse_or(
            ttp_net_set_track_json(roomHandle, e.str.c_str()), Value::Obj());
        if (const Value* fx = sub.find("effects"))
          if (fx->type == Value::ARR) for (const Value& x : fx->arr) out.push(x);
        break;
      }
      case race::Op::SERIES_REKEY:
        if (const int gp = ttp_room_series(roomHandle))
          ttp_gp_rekey(gp, canonical_stringify(e.id.toValue()).c_str(),
                       canonical_stringify(e.id2.toValue()).c_str());
        break;
      case race::Op::REKEY_FIELD: {
        Value f = ttp_room_field_value(roomHandle);
        if (f.type == Value::ARR) {
          for (Value& row : f.arr)
            if (idOf(row.find("peerIndex")) == e.id) row.set("peerIndex", e.id2.toValue());
          ttp_room_store_field(roomHandle, std::move(f));
        }
        break;
      }
      case race::Op::CREATE_SESSION: {
        // The constructor's one remaining input the effect did not carry: the
        // field rows, which used to arrive on the (now-executed) set-field
        // effect. Enriched from the retained copy stored moments earlier in
        // this same walk.
        Value v = effectVal(e);
        v.set("field", ttp_room_field_value(roomHandle));
        out.push(std::move(v));
        break;
      }
      case race::Op::PERSIST_PROGRESSION: {
        // The list puts this AFTER apply-race-points, so the series standings
        // read here are final. The bank decides which human's rank counts (and
        // whether this series id may bank at all); the shell only writes the
        // enriched blob.
        if (const ttp::CupSeries* s = ttp_gp_series(ttp_room_series(roomHandle))) {
          std::vector<bool> aiByRank;
          for (const ttp::GpStanding& row : s->standings()) aiByRank.push_back(row.ai);
          ttp_progress_bank(s->cup().id, aiByRank);
        }
        Value v = effectVal(e);
        v.set("progress", ttp_progress_value());
        out.push(std::move(v));
        break;
      }
      default:
        out.push(effectVal(e));
    }
  }
}

// The series plan, stood up and stored behind the room. Returns the gp handle
// (0 = single race); a fresh race always REPLACES the stored series, which
// disposes a finished cup's engine.
int standUpSeries(int roomHandle, const race::SeriesForStart& plan) {
  int gp = 0;
  if (plan.has) {
    Value cup = Value::Obj();
    if (plan.series.kind == race::SeriesKind::CUP) {
      for (const race::Cup& c : g_cups) {
        if (c.id != plan.series.cupId) continue;
        cup.set("id", Value::Str(c.id));
        cup.set("name", Value::Str(c.name));
        Value t = Value::Arr();
        for (const std::string& id : c.tracks) t.push(Value::Str(id));
        cup.set("tracks", std::move(t));
        break;
      }
    } else {
      cup.set("id", Value::Str(plan.series.cupId));
      cup.set("name", Value::Str(plan.series.cupName));
      Value t = Value::Arr();
      for (const std::string& id : plan.series.tracks) t.push(Value::Str(id));
      cup.set("tracks", std::move(t));
    }
    gp = ttp_gp_create(canonical_stringify(cup).c_str(),
                       plan.series.kind == race::SeriesKind::RANDOM_ENDLESS ? 1 : 0);
  }
  ttp_room_store_series(roomHandle, gp);
  return gp;
}

Value refuse(const char* reason) {
  Value v = Value::Obj();
  v.set("action", Value::Str("none"));
  v.set("reason", Value::Str(reason));
  return v;
}

}  // namespace

// ---- the world ---------------------------------------------------------------

int ttp_race_configure(const char* json) {
  ttp::clear_error();
  bool ok = false;
  Value v = json::parse(json ? json : "", &ok);
  if (!ok || v.type != Value::OBJ) {
    ttp::set_error("ttp_race_configure: expected a JSON object (fieldSize, carCount, personas, "
                   "carStats, cups), got " + ttp::error_excerpt(json));
    return 0;
  }

  race::FieldWorld w;
  w.fieldSize = static_cast<int>(json::num_field(v, "fieldSize"));
  w.carCount = static_cast<int>(json::num_field(v, "carCount"));
  w.colorCount = static_cast<int>(json::num_field(v, "colorCount"));
  const std::string prefix = json::str_field(v, "aiPrefix");
  if (!prefix.empty()) w.aiPrefix = prefix;
  if (const Value* ps = v.find("personas")) {
    if (ps->type == Value::ARR) {
      for (const Value& p : ps->arr) {
        race::Persona x;
        x.name = json::str_field(p, "name");
        x.caution = json::num_field(p, "caution");
        x.laneBias = json::num_field(p, "laneBias");
        w.personas.push_back(std::move(x));
      }
    }
  } else {
    // Absent means libttp-sim's own table — the single source, no read-back
    // round trip at boot. An explicit array (the corpus's synthetic world)
    // still overrides.
    for (const ttp::Persona& p : ttp::AI_PERSONALITIES) {
      race::Persona x;
      x.name = p.name;
      x.caution = p.caution;
      x.laneBias = p.laneBias;
      w.personas.push_back(std::move(x));
    }
  }
  // The stat rows are copied WHOLE and never read — that is what keeps CAR_STATS
  // out of libttp-runtime.
  if (const Value* cs = v.find("carStats")) {
    if (cs->type == Value::ARR) for (const Value& row : cs->arr) w.carStats.push_back(row);
  }
  std::vector<race::Cup> cups;
  if (const Value* cv = v.find("cups")) {
    if (cv->type == Value::ARR) {
      for (const Value& c : cv->arr) {
        race::Cup cup;
        cup.id = json::str_field(c, "id");
        cup.name = json::str_field(c, "name");
        if (const Value* t = c.find("tracks")) cup.tracks = strListOf(t);
        cups.push_back(std::move(cup));
      }
    }
  }
  g_world = std::move(w);
  g_cups = std::move(cups);
  return 1;
}

const char* ttp_race_personas_json(void) {
  Value a = Value::Arr();
  // libttp-sim's own table — the single source; configure defaults to it, and
  // this read exists for the shells' test surfaces and the drift pin
  // (tests/display-abi.test.js).
  for (const ttp::Persona& p : ttp::AI_PERSONALITIES) {
    Value v = Value::Obj();
    v.set("name", Value::Str(p.name));
    v.set("caution", Value::Num(p.caution));
    v.set("laneBias", Value::Num(p.laneBias));
    a.push(v);
  }
  return put(g_bufPersonas, a);
}

// ---- the bench ---------------------------------------------------------------

void ttp_race_autopilot_players(int on) { g_autopilotPlayers = on != 0; }

const char* ttp_race_bench_field_json(const char* trackId, int players, double seed) {
  race::LaunchInput li;
  li.players = race::benchPlayers(players, g_world);
  li.seed = seed;
  li.trackId = trackId ? trackId : "";
  // The world a FRESH live start composes (launchOff): its cup's bot skill and
  // a CPU fill dealt from this seed. The TV harnesses launch through that walk
  // and the web preview races this field, so anything less and one seeded card
  // is two different races.
  li.world = g_world;
  li.world.botSkill = botSkillFor(li.trackId);
  li.world.botMistakes = rtui::shippedCupBotMistakes(li.trackId);
  li.world.fieldSeed = seed;
  // The grid rule is the layer's now, so a bench with no room draws what the
  // walk would for free. Autopilot is the one thing this composes for itself: a
  // bench that gridded or steered differently would measure a different picture.
  li.autopilotPlayers = true;
  const race::LaunchResult r = race::launchRace(li);

  // ONLY the two arrays ttp_session_begin_field takes. The effect list is the
  // walk's business and there is no room here to perform it against.
  Value out = Value::Obj();
  Value field = Value::Arr();
  for (const race::FieldEntry& f : r.field) field.push(fieldVal(f));
  Value bots = Value::Arr();
  for (const race::BotSpec& b : r.bots) bots.push(botVal(b));
  out.set("field", field);
  out.set("bots", bots);
  return put(g_bufBench, out);
}

const char* ttp_race_preview_cup_race_json(const char* trackId) {
  const std::string id = trackId ? trackId : "";
  for (const race::Cup& c : g_cups) {
    for (size_t i = 0; i < c.tracks.size(); ++i) {
      if (c.tracks[i] != id) continue;
      // The beat a cup launched from this race would put up: its race is the
      // track's place, as a cup advanced to it stands.
      race::CupRace cup;
      cup.raceIndex = static_cast<double>(i);
      cup.raceCount = static_cast<double>(c.tracks.size());
      return put(g_bufPreviewCupRace, cupRaceVal(race::countdownTick(3, &cup).front()));
    }
  }
  return put(g_bufPreviewCupRace, Value::Null());
}

// ---- the vocabulary ----------------------------------------------------------

// The ops a walk's ANSWER can carry — the enum minus the executor's own set,
// which executeAndSpell performs against the room's stored series/field/pick
// (and, for clear-item-cache, against the session's outbox, which is why that
// arm has nothing to do) and strips. A shell asserts its performer table
// against exactly this list (net-vocabulary ops merged in by the set-track
// executor are the net list's, asserted separately against
// ttp_net_effect_ops_json).
static bool executorOp(race::Op op) {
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

const char* ttp_race_effect_ops_json(void) {
  Value a = Value::Arr();
  for (int i = 0; i < race::OP_COUNT; ++i) {
    const race::Op op = static_cast<race::Op>(i);
    if (!executorOp(op)) a.push(Value::Str(race::key(op)));
  }
  return put(g_bufOps, a);
}

// ---- the lobby attract demo --------------------------------------------------

static void refreshDemoCars(int roomHandle, race::DemoGrid& demo, const char* botCapJson) {
  race::FieldWorld world = worldWithCap(botCapJson);
  // Hold the original deal even as the shuffle bag moves on.
  if (!demo.seed.has) demo.seed = numOf(ttp_room_bag_value(roomHandle).find("seed"));
  if (demo.seed.has) world.demoSeed = demo.seed.v;
  demo.field = race::buildDemoField(humansOfEntries(ttp_live_lobby_players(roomHandle)), world, demo.field);
}

void ttp_live_remember_demo_cars(int roomHandle) {
  if (auto* demo = ttp_room_demo(roomHandle)) refreshDemoCars(roomHandle, *demo, nullptr);
}

const char* ttp_race_demo_live_json(int roomHandle, const char* trackId,
                                    const char* botCapJson) {
  race::DemoGrid scratch;
  auto* demo = ttp_room_demo(roomHandle);
  if (!demo) demo = &scratch;
  refreshDemoCars(roomHandle, *demo, botCapJson);
  const auto& field = demo->field;
  Value v = Value::Obj();
  v.set("field", arrOf(field, demoVal));
  v.set("sig", Value::Str(race::demoSig(field, trackId ? trackId : "")));
  // The skill a real race on this track hands its CPU fill, so the lobby shows
  // the driving the cup will race against. A function of the track, which
  // `sig` already carries.
  v.set("skill", Value::Num(botSkillFor(trackId ? trackId : "")));
  return put(g_bufDemo, v);
}

// A positive whole number. Mirrors the cup card's "fixed length" test;
// drawsNeeded's extra "exactly 1 draws nothing" is applied by the caller.
static bool positiveInteger(double n) {
  return std::isfinite(n) && n > 0.0 && std::trunc(n) == n;
}

std::vector<std::string> ttp_live_preview_order(int roomHandle) {
  const Value pick = ttp_room_pick_value(roomHandle);
  const std::string trackId = json::str_field(pick, "trackId");
  if (trackId.empty()) return {};
  const std::string mode = json::str_field(pick, "mode");
  if (mode == "cup") {
    const std::string cupId = json::str_field(pick, "cupId");
    for (const race::Cup& c : g_cups)
      if (c.id == cupId && !c.tracks.empty()) return c.tracks;
    return {trackId};
  }
  if (mode == "random") {
    std::vector<std::string> card{trackId};
    const double randomRaces = json::num_field(pick, "randomRaces");
    if (positiveInteger(randomRaces)) {
      // randomRaces == 1 is a positive integer and drawsNeeded answers 0, so
      // the card is the one race Start will run.
      for (const std::string& id :
           ttp_live_peek_draws(roomHandle, race::drawsNeeded("random", randomRaces)))
        card.push_back(id);
    } else {
      for (const std::string& id : ttp_live_peek_walk(roomHandle)) card.push_back(id);
    }
    return card;
  }
  if (mode == "tour") {
    // Same walk as ttp_race_start_live_json: skip the lead unlocked cup
    // (race 1 is already the pick), skip locked cups, cap at drawsNeeded.
    std::vector<std::string> card{trackId};
    const int need = race::drawsNeeded("tour", json::num_field(pick, "randomRaces"));
    std::vector<std::string> cups;
    bool leadSkipped = false;
    for (const race::Cup& c : g_cups) {
      if (!ttp_progress_cup_unlocked(c.id)) continue;
      if (!leadSkipped) { leadSkipped = true; continue; }
      cups.push_back(c.id);
      if (static_cast<int>(cups.size()) >= need) break;
    }
    for (const std::string& id : ttp_live_peek_cups(roomHandle, cups)) card.push_back(id);
    return card;
  }
  return {trackId};
}

const char* ttp_race_demo_next_json(int roomHandle, const char* trackId, double shownMs,
                                    double leaderLap, int previewIndex) {
  const std::string current = trackId ? trackId : "";
  const bool anySeated = !ttp_live_roster_players(roomHandle, /*connectedOnly=*/false).empty();
  const bool hasPick = !json::str_field(ttp_room_pick_value(roomHandle), "trackId").empty();
  std::string next;
  const race::PreviewStep step =
      race::previewCardNext(ttp_live_preview_order(roomHandle), current, leaderLap, previewIndex);
  int index = step.index;
  if (!step.trackId.empty()) {
    // A picked card advances without drawing. The shell restarts the attract
    // race, which is what brings the leader's lap back under 2; asking again
    // with the same lap and index answers the same next circuit.
    next = step.trackId;
  } else if (race::demoRotates(shownMs, anySeated, hasPick)) {
    next = ttp_live_bag_draw(roomHandle);
    // The bag never repeats across consecutive draws, but the boot preview
    // came from the shell's memory rather than the bag, so one redraw.
    if (next == current) next = ttp_live_bag_draw(roomHandle);
    if (next == current) next.clear();
    if (!next.empty()) index = 0;
  }
  Value v = Value::Obj();
  v.set("index", Value::Num(static_cast<double>(index)));
  v.set("trackId", next.empty() ? Value::Null() : Value::Str(next));
  return put(g_bufDemoNext, v);
}

double ttp_race_preview_wait_ms(double nowMs, double lastAskMs, double lastBuildMs) {
  return race::previewMoveWaitMs(nowMs, lastAskMs, lastBuildMs);
}

// ---- start / launch ----------------------------------------------------------

const char* ttp_race_start_live_json(int roomHandle, int sceneReady, double seed,
                                     double countdownSeconds,
                                     const char* forceItemOrNull,
                                     const char* botCapJson) {
  race::StartInput si = startInputOf(roomHandle, sceneReady);
  // Verdict first, with no draws — a start that is going to be refused must
  // not advance the bag, and a draw can never be put back.
  race::StartResult r = race::startRace(si);
  if (r.action != race::StartAction::LAUNCH)
    return put(g_bufStart, refuse(race::key(r.reason)));
  // A lock can CLOSE under a pick already made (AirConsole's last Hero
  // leaving), and the pick walk only judged it when it was made. A pick that
  // is locked now has nothing it may race.
  if ((si.mode == "cup" && si.cupId.has && !ttp_progress_cup_unlocked(si.cupId.v))
      || (si.mode == "tour" && !ttp_progress_tour_unlocked()))
    return put(g_bufStart, refuse("no-track"));
  const int need = race::drawsNeeded(si.mode, si.randomRaces);
  if (si.mode == "tour") {
    // The World Tour draws per UNLOCKED cup, in cup order — race 1 is the
    // pick's own draw from the first unlocked cup (the pick walk restricted
    // it), so the card's remaining races skip that lead cup and every locked
    // one. Pre-unlock the tour is simply shorter; drawsNeeded already read the
    // count off the pick's randomRaces.
    bool leadSkipped = false;
    for (size_t c = 0; c < g_cups.size() && (int)si.draws.size() < need; ++c) {
      if (!ttp_progress_cup_unlocked(g_cups[c].id)) continue;
      if (!leadSkipped) { leadSkipped = true; continue; }
      const std::string d = ttp_live_bag_draw_cup(roomHandle, g_cups[c].id);
      if (d.empty()) break;
      si.draws.push_back(d);
    }
  } else {
    for (int i = 0; i < need; ++i) {
      const std::string d = ttp_live_bag_draw(roomHandle);
      if (d.empty()) break;
      si.draws.push_back(d);
    }
  }
  if ((int)si.draws.size() < need)
    // An unseeded bag under a random pick — near-unreachable (the pick walk
    // refuses random without a bag), and a refusal is the legible answer.
    return put(g_bufStart, refuse("no-track"));
  if (need > 0) {
    r = race::startRace(si);
    if (r.action != race::StartAction::LAUNCH)
      return put(g_bufStart, refuse(race::key(r.reason)));
  }
  standUpSeries(roomHandle, r.series);
  g_fieldSeed[roomHandle] = seed;  // a fresh start deals a fresh field; a cup's advances keep it
  race::LaunchResult lr = launchOff(roomHandle, si.players, seed, countdownSeconds,
                                    forceItemOrNull, botCapJson);
  Value v = Value::Obj();
  v.set("action", Value::Str("launch"));
  Value fx = Value::Arr();
  executeAndSpell(roomHandle, lr.effects, {}, fx);
  v.set("effects", std::move(fx));
  Value tail = Value::Arr();
  executeAndSpell(roomHandle, lr.countdownEffects, {}, tail);
  v.set("countdownEffects", std::move(tail));
  return put(g_bufStart, v);
}

// ---- the frame's event drain -------------------------------------------------

const char* ttp_race_events_live_json(int sessionHandle, int roomHandle,
                                      int audioReady, int fastForwarding,
                                      double intermissionMs, double nowMs) {
  const Value evs = ttp_session_drain_events(sessionHandle);
  // Empty on almost every frame, so skip the series lookups, the tree and the
  // stringify: the literal is what put() spells for {effects:[]} (abi_check).
  if (evs.type != Value::ARR || evs.arr.empty()) {
    g_bufEvents.assign("{\"effects\":[]}");
    return g_bufEvents.c_str();
  }
  const ttp::CupSeries* series = ttp_gp_series(ttp_room_series(roomHandle));
  Value fx = Value::Arr();
  // The board ops compose against the live race, and the cup chip they carry is
  // priced in the caller's intermission budget (the E2E override rides that
  // argument, which is why nothing here re-reads ttp_race_intermission_ms).
  const RaceCtx live{sessionHandle, intermissionMs, nullptr};
  for (const Value& e : evs.arr) {
    const std::string type = json::str_field(e, "type");
    // The three lifecycle beats have their own entry points — feeding them
    // to the ordinary-event filter makes them vanish, which is the routing
    // bug this drain exists to end (shells.md, the fourth launch bug).
    if (type == "_countdown") {
      race::CupRace cup;
      if (series) {
        cup.endless = series->endless();
        cup.raceIndex = series->raceIndex();
        cup.raceCount = series->raceCount();
      }
      executeAndSpell(roomHandle,
                      race::countdownTick(json::num_field(e, "n"), series ? &cup : nullptr),
                      {}, fx);
    } else if (type == "_raceStart") {
      executeAndSpell(roomHandle,
                      race::raceStart(ttp_session_track_id(sessionHandle), audioReady != 0),
                      {}, fx);
    } else if (type == "_raceEnd") {
      race::EndRaceInput ei;
      ei.hasSeries = series != nullptr;
      // "Finished" must mean AFTER this race's points apply: done_ flips
      // inside applyRace, which APPLY_RACE_POINTS runs later in this very
      // walk — read it here and the final race still says false, the
      // persist op never emits, and no cup ever banks (the bug the podium
      // E2E caught). An endless series extends itself instead of ending.
      ei.seriesFinished =
          series && (series->finished() ||
                     (!series->endless() && series->raceIndex() + 1 >= series->raceCount()));
      // The intermission is measured from HERE — the flourish has already run
      // live, so a chained race gets its full budget rather than the flourish
      // eating into it.
      ei.intermissionMs = intermissionMs;
      ei.nowMs = nowMs;
      // endRace's OWN ranked board, which no effect can carry and which now
      // never leaves C++: the points bank against it (against the retained
      // field, BEFORE the board is composed — the order the corpus pins) and
      // the final board composes from it.
      const Value* results = e.find("results");
      RaceCtx end = live;
      end.resultRows = results && results->type == Value::OBJ ? results->find("results")
                                                              : nullptr;
      executeAndSpell(roomHandle, race::endRace(ei), end, fx);
    } else {
      // humans-all-done is read off the live handles exactly when a finish
      // asks for it — the one event whose effects branch on the answer.
      const bool allDone = type == "finish" && !fastForwarding &&
                           ttp_live_humans_all_done(sessionHandle, roomHandle);
      executeAndSpell(roomHandle,
                      race::raceEvent(eventOf(e), fastForwarding != 0, allDone),
                      live, fx);
    }
  }
  Value v = Value::Obj();
  v.set("effects", std::move(fx));
  return put(g_bufEvents, v);
}

const char* ttp_race_flag_live_json(int sessionHandle, int roomHandle) {
  Value fx = Value::Arr();
  RaceCtx live;
  live.sessionHandle = sessionHandle;
  executeAndSpell(roomHandle, race::flagRace(), live, fx);
  Value v = Value::Obj();
  v.set("effects", std::move(fx));
  return put(g_bufFlag, v);
}

// ---- the cup chain / the way out ---------------------------------------------

const char* ttp_race_advance_live_json(int roomHandle, int sceneReady, double seed,
                                       double countdownSeconds,
                                       const char* forceItemOrNull,
                                       const char* botCapJson) {
  const ttp::CupSeries* s = ttp_gp_series(ttp_room_series(roomHandle));
  race::AdvanceInput ai;
  ai.roomState = rtui::roomStateOf(ttp_room_state_name(roomHandle));
  ai.hasSeries = s != nullptr;
  ai.seriesFinished = s && s->finished();
  ai.sceneReady = sceneReady != 0;
  // EVERY seat, dropped ones included: a seat is reserved for the whole cup, so
  // a racer who dropped keeps a car and a cell (with the reconnect QR) in the
  // next race. Only the lobby frees a seat.
  ai.players = humansOfEntries(ttp_live_roster_players(roomHandle, false));
  race::AdvanceResult r = race::advanceSeriesRace(ai);
  Value v = Value::Obj();
  v.set("action", Value::Str(race::key(r.action)));
  Value fx = Value::Arr();
  Value tail = Value::Arr();
  executeAndSpell(roomHandle, r.effects, {}, fx);
  if (r.action == race::AdvanceAction::ADVANCE) {
    // The advance re-aimed the pick at the cup's next circuit (executed
    // above), so the launch reads everything back off the handles. One walk:
    // RESULTS -> COUNTDOWN with no shell sequencing in between. The chained
    // grid is the previous race's finish order (advance() moved raceIndex, not
    // the banked ranks, so the read is the same on either side of it).
    race::LaunchResult lr = launchOff(roomHandle, ai.players, seed, countdownSeconds,
                                      forceItemOrNull, botCapJson,
                                      s ? s->lastRaceOrder() : std::vector<race::Id>{});
    executeAndSpell(roomHandle, lr.effects, {}, fx);
    executeAndSpell(roomHandle, lr.countdownEffects, {}, tail);
  }
  v.set("effects", std::move(fx));
  v.set("countdownEffects", std::move(tail));
  return put(g_bufAdvance, v);
}

const char* ttp_race_return_live_json(int roomHandle) {
  race::ReturnInput ri;
  ri.roomState = rtui::roomStateOf(ttp_room_state_name(roomHandle));
  const Value pick = ttp_room_pick_value(roomHandle);
  ri.mode = json::str_field(pick, "mode");
  ri.cupId = strOf(pick.find("cupId"));
  ri.trackId = strOf(pick.find("trackId"));
  ri.cups = g_cups;
  // A return that is a no-op must not advance the bag: the rule is asked
  // first, and only an accepted return draws its re-roll.
  race::ReturnResult r = race::returnToLobby(ri);
  if (r.action == race::ReturnAction::RETURN) {
    const int need = race::returnDrawsNeeded(ri.mode);
    bool drew = true;
    for (int i = 0; i < need; ++i) {
      // The tour's re-aim is race 1's preview, so its re-roll draws from the
      // first UNLOCKED cup only — and a cupless world refuses rather than
      // drawing wide.
      std::string lead;
      if (ri.mode == "tour")
        for (const race::Cup& c : g_cups)
          if (ttp_progress_cup_unlocked(c.id)) { lead = c.id; break; }
      const std::string d = ri.mode == "tour"
          ? (lead.empty() ? std::string() : ttp_live_bag_draw_cup(roomHandle, lead))
          : ttp_live_bag_draw(roomHandle);
      if (d.empty()) { drew = false; break; }
      ri.draws.push_back(d);
    }
    if (need > 0 && drew) r = race::returnToLobby(ri);
  }
  Value v = Value::Obj();
  v.set("action", Value::Str(race::key(r.action)));
  Value fx = Value::Arr();
  executeAndSpell(roomHandle, r.effects, {}, fx);
  v.set("effects", std::move(fx));
  return put(g_bufReturn, v);
}

const char* ttp_race_end_party_json(void) {
  return put(g_bufEndParty, wrapEffects(race::endParty()));
}

// ---- the series read ---------------------------------------------------------

const char* ttp_race_series_state_json(int roomHandle) {
  const int gp = ttp_room_series(roomHandle);
  // ttp_gp_state_json's own scratch backs the answer; "null" without a series.
  return gp ? ttp_gp_state_json(gp) : "null";
}

const char* ttp_race_prepare_next_live_json(int roomHandle, const char* sceneTrackId,
                                            int sceneBuilt) {
  race::PrepareInput in;
  in.roomState = rtui::roomStateOf(ttp_room_state_name(roomHandle));
  if (const ttp::CupSeries* s = ttp_gp_series(ttp_room_series(roomHandle))) {
    in.seriesFinished = s->finished();
    in.nextTrackId = s->nextTrackId();
  }
  in.sceneTrackId = sceneTrackId ? sceneTrackId : "";
  in.sceneBuilt = sceneBuilt != 0;
  const race::OptStr next = race::prepareNext(in);
  if (!next.has) return put(g_bufPrepare, Value::Null());
  Value v = Value::Obj();
  v.set("trackId", Value::Str(next.v));
  return put(g_bufPrepare, v);
}

// ---- pause / resume ----------------------------------------------------------

static Value pauseValue(const race::PauseResult& r) {
  Value v = Value::Obj();
  v.set("action", Value::Str(race::key(r.action)));
  v.set("effects", effectsVal(r.effects));
  return v;
}

static race::PauseInput pauseInputLive(int sessionHandle, int roomHandle,
                                       int paused, int autoPaused, int raceEnded) {
  race::PauseInput pi;
  pi.hasSession = ttp_session_engine(sessionHandle) != nullptr;
  pi.paused = paused != 0;
  pi.autoPaused = autoPaused != 0;
  pi.raceEnded = raceEnded != 0;
  pi.roomState = rtui::roomStateOf(ttp_room_state_name(roomHandle));
  return pi;
}

const char* ttp_race_pause_live_json(int sessionHandle, int roomHandle,
                                     int paused, int autoPaused, int raceEnded) {
  return put(g_bufPause, pauseValue(race::pauseRace(
      pauseInputLive(sessionHandle, roomHandle, paused, autoPaused, raceEnded))));
}

const char* ttp_race_resume_live_json(int sessionHandle, int roomHandle,
                                      int paused, int autoPaused, int raceEnded) {
  return put(g_bufResume, pauseValue(race::resumeRace(
      pauseInputLive(sessionHandle, roomHandle, paused, autoPaused, raceEnded))));
}

double ttp_race_intermission_ms(void) { return race::INTERMISSION_MS; }
double ttp_race_flourish_ms(void) { return race::FINISH_FLOURISH_MS; }

// ---- the countdown gate ------------------------------------------------------

int ttp_race_countdown_ready(int sessionHandle, int sceneBuilt, int measuring,
                             double sinceLaunchMs) {
  // THE SEAM (CLAUDE.md rule 3): the frame evidence and the pause are fetched
  // here rather than pulled out by a shell and handed back in. `present` and not
  // `frame` — perf_stats.h's Readout says why the loop's own cadence cannot see
  // a stalling display link.
  const ttp::rt::perf::Readout r = ttp::rt::perf::monitor().fold();
  return race::countdownReady(ttp_paused(sessionHandle) != 0, sceneBuilt != 0,
                              measuring != 0, r.present.n, r.present.p50,
                              r.present.p95, sinceLaunchMs) ? 1 : 0;
}

// ---- the roster-driven repairs -----------------------------------------------

const char* ttp_race_forfeit_live_json(int sessionHandle, const char* peerIdJson) {
  // The removal happens here, against the live session — the shell used to ask
  // the engine and hand the boolean back in.
  const bool removed = ttp_force_remove_car(sessionHandle, peerIdJson) != 0;
  return put(g_bufForfeit,
             wrapEffects(race::forfeitCar(removed, parse_scalar_id(peerIdJson))));
}

Value ttp_live_rekey(int sessionHandle, int roomHandle, const ScalarId& from, const ScalarId& to) {
  // Follow the seat through both halves of a room move. The new relay
  // can give the same numbers to different drivers before the next lobby.
  if (auto* demo = ttp_room_demo(roomHandle); demo && from != to) {
    for (auto& car : demo->field) {
      if (!car.player) continue;
      if (car.peerIndex == from) car.peerIndex = to;
      else if (car.peerIndex == to) {
        car.peerIndex = ScalarId::None();
        car.player = false;
      }
    }
  }
  const bool rekeyed = ttp_session_rekey(sessionHandle, from, to);
  const bool hasSeries = ttp_gp_series(ttp_room_series(roomHandle)) != nullptr;
  Value fx = Value::Arr();
  executeAndSpell(roomHandle, race::rekeyCarPlayer(hasSeries, rekeyed, from, to), {}, fx);

  // The published board outlives the car. Patch it in place, including a
  // waiting player's row, so the reveal and the next-race deadline survive.
  Value board = ttp_room_board_value(roomHandle);
  const Value* order = board.find("order");
  if (order && order->type == Value::ARR && from != to) {
    Value rows = Value::Arr();
    for (const Value& row : order->arr) {
      const auto id = idOf(row.find("playerId"));
      // The receiver may already have a "Next race" placeholder. Its
      // waiting seat was removed by RoomFlow::rekey along with that ID.
      if (id == to && json::truthy(row.find("joining"))) continue;
      rows.push(row);
      if (id == from) rows.arr.back().set("playerId", to.toValue());
    }
    board.set("order", std::move(rows));
    if (idOf(board.find("hostPeerIndex")) == from) board.set("hostPeerIndex", to.toValue());
    ttp_room_store_board(roomHandle, std::move(board));
  }
  return fx;
}

const char* ttp_race_rekey_live_json(int sessionHandle, int roomHandle,
                                     const char* oldIdJson, const char* newIdJson) {
  Value v = Value::Obj();
  v.set("effects", ttp_live_rekey(sessionHandle, roomHandle,
                                  parse_scalar_id(oldIdJson), parse_scalar_id(newIdJson)));
  return put(g_bufRekey, v);
}

const char* ttp_race_auto_pause_live_json(int sessionHandle, int roomHandle,
                                          int raceEnded) {
  const Value d = ttp_live_auto_pause_decision(sessionHandle, roomHandle, raceEnded);
  race::AutoPauseDecision dec;
  dec.present = true;
  dec.action = json::str_field(d, "action");
  dec.autoPaused = json::truthy(d.find("autoPaused"));
  return put(g_bufAutoPause, wrapEffects(race::autoPauseEffects(dec)));
}
