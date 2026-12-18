// ttp_ui.cc — the UI-model ABI over native/libttp-runtime's ttp::rt::ui.
//
// MARSHALLING ONLY. Not one screen decision is taken in this file: every export
// parses its arguments into the plain structs ttp/ui_model.h declares, calls the
// rule, and spells the answer back out. That split is what lets ui_check.cc gate
// the rules against tests/fixtures/ui-corpus.jsonl while this layer is covered
// by runtimetest/abi_check.cc replaying the SAME corpus through the C boundary —
// the arrangement ttp_runtime.cc / ttp_party.cc already have, for the reason
// abi_check's header gives: a wrong key, a dropped null or an id parsed as the
// wrong JSON type lives exactly here and is invisible to a check that calls C++
// objects directly.
//
// ONE THING IS DECIDED HERE, and it is decided here because the model cannot
// hold it: ttp_ui_settle_standings' "only a cup's FINAL board settles".
// `settled` is a WIRE CUE for the phone and deliberately never enters ui::Board
// — the board's contracted key set is pinned by tests/ui-model.test.js and by
// the frozen ui corpus, both of which an always-present key would break — so
// there is no model state for a model rule to read. It is a one-field read over
// the retained Value, gated by abi_check like every other walk.
//
// KEY ORDER IS NOT A CONTRACT. Every answer goes out canonical (sorted keys),
// like every other ABI, so the order the Values below are built in is free. Key
// PRESENCE still is contract — a null and an absent key are different answers.
// See ttp_ui.h.
#include "ttp_error.h"
#include "ttp_ui.h"

#include <algorithm>
#include <string>
#include <vector>

#include "generated/track_maps.h"
#include "ttp/canonical.h"
#include "ttp/grand_prix.h"
#include "ttp/json_parse.h"
#include "ttp/json_read.h"
#include "ttp/preview.h"
#include "ttp/progression.h"
#include "ttp/race_track.h"  // find_track_def + generated/track_defs.h: the cup table
#include "ttp/scalar_id.h"
#include "ttp/ui_model.h"
// The live room and the live race, through the two seams that hand over plain
// Values — this file gains no edge on libttp-party or the session registry,
// only on the shim that already links them. See ttp_room.h / ttp_session.h.
// ttp_runtime.h is here for the gp accessors the series twins gather from —
// C ABI functions of this same module, called directly.
#include "ttp_live.h"
#include "ttp_net.h"  // ttp_net_link_down — the auto-pause gather's second "all gone"
#include "ttp_progress.h"
#include "ttp_race.h"  // the preview board races the bench field
#include "ttp_room.h"
#include "ttp_runtime.h"
#include "ttp_session.h"

using namespace ttp;
namespace ui = ttp::rt::ui;
namespace progression = ttp::rt::progression;
namespace preview = ttp::rt::preview;

namespace {

// ---- the configured world ----------------------------------------------------
// The one piece of state in this ABI, and the header says why. Unset, every
// lookup simply misses.
int g_maxPlayers = 0;
int g_carCount = 0;
std::vector<ui::Cup> g_cups;
std::vector<ui::CatalogEntry> g_catalog;

// ---- the couch's progression record ------------------------------------------
// Owned here (the header says why), reached by the race executor and the net
// walks through the ttp_progress.h seam. Always against the SHIPPED cups, like
// the catalogue itself — a synthetic conformance world never locks anything.
progression::Record g_progress;
bool g_unlockAll = false;
int g_freeCups = 0;   // the platform paywall (ttp_ui_set_free_cups); 0 = none

std::vector<std::string> shippedCupIds() {
  std::vector<std::string> ids;
  for (const ui::Cup& c : ui::shippedCups()) ids.push_back(c.id);
  return ids;
}

// ---- scratch buffers ---------------------------------------------------------
// One per string-returning export rather than one shared: two of these are read
// back-to-back on the same tick (the roster's seats then its grid, the board
// then its results view), and a single buffer would hand the second call's bytes
// to a caller still holding the first's pointer. ttp_abi.h's rule ("valid until
// the next call") is per handle, and this ABI has none.
std::string g_bufSeats, g_bufGrid, g_bufConnected, g_bufSlot, g_bufDiff,
    g_bufPushes, g_bufWelcome, g_bufFlow, g_bufAutoPause, g_bufSeries,
    g_bufView, g_bufCatalogue, g_bufFlowLive, g_bufAutoLive,
    g_bufSeriesGp, g_bufBoardLive, g_bufViewLive, g_bufFreeze, g_bufResultsAction,
    g_bufProgress, g_bufPreviewProgress, g_bufPreviewBoard, g_bufChooser, g_bufShelfMark;

const char* put(std::string& buf, const Value& v) {
  canonical_stringify_into(v, buf);
  return buf.c_str();
}

// ---- Value readers -----------------------------------------------------------
// The plain ones are ttp/json_read.h, shared with every other ABI and with the
// checks that replay them; only the three that name THIS layer's option types
// are local, and they are one line each over the same shared mapping.
ui::Id idOf(const Value* v) { return json::id_of<ui::Id>(v); }
ui::OptNum numOf(const Value* v) { return json::opt_num<ui::OptNum>(v); }
ui::OptStr strOf(const Value* v) { return json::opt_str<ui::OptStr>(v); }

Value valOf(const ui::OptNum& n) { return n.has ? Value::Num(n.v) : Value::Null(); }
Value valOf(const ui::OptStr& s) { return s.has ? Value::Str(s.v) : Value::Null(); }

// An item as JS spells it: an ABSENT key is `undefined`, which JSON.stringify
// drops. That is a real recorded push and the reason ItemVal is tri-state.
ui::ItemVal itemOf(const Value& car) {
  const Value* v = car.find("item");
  if (!v) return ui::ItemVal::Absent();
  if (v->type == Value::STR) return ui::ItemVal::Str(v->str);
  return ui::ItemVal::Null();
}
void setItem(Value& o, const ui::ItemVal& item) {
  if (item.kind == ui::ItemVal::ABSENT) return;   // the key does not appear
  o.set("item", item.kind == ui::ItemVal::NUL ? Value::Null() : Value::Str(item.str));
}

ui::IdSet idSetOf(const Value* arr) {
  ui::IdSet s;
  if (arr && arr->type == Value::ARR) {
    for (const Value& e : arr->arr) s.add(idOf(&e));
  }
  return s;
}
std::vector<ui::Id> idListOf(const Value* arr) {
  std::vector<ui::Id> out;
  if (arr && arr->type == Value::ARR) {
    for (const Value& e : arr->arr) out.push_back(idOf(&e));
  }
  return out;
}
Value idArray(const std::vector<ui::Id>& ids) {
  Value a = Value::Arr();
  for (const ui::Id& id : ids) a.push(id.toValue());
  return a;
}

// ---- roster <-> Value ---------------------------------------------------------
std::vector<ui::RosterEntry> rosterOf(const Value& arr, bool visibleOnly = false) {
  std::vector<ui::RosterEntry> out;
  if (arr.type != Value::ARR) return out;
  for (const Value& p : arr.arr) {
    if (visibleOnly && p.has("helloDue")) continue;
    ui::RosterEntry e;
    e.peerIndex = idOf(p.find("peerIndex"));
    e.name = json::str_field(p, "name");
    e.colorIndex = json::num_field(p, "colorIndex");
    e.carIndex = numOf(p.find("carIndex"));
    e.skinIndex = json::num_field(p, "skinIndex");
    e.connected = json::truthy(p.find("connected"));
    e.ready = json::truthy(p.find("ready"));
    out.push_back(std::move(e));
  }
  return out;
}

// ---- the standings board's rows, both directions ------------------------------
// standingsPayload builds them and resultsView reads them back, so the two
// spellings sit together: a change to one that misses the other would round-trip
// a board into a different board.
Value rowValue(const ui::BoardRow& r) {
  Value o = Value::Obj();                        // the JS literal's order
  o.set("playerId", r.playerId.toValue());
  o.set("name", Value::Str(r.name));
  o.set("colorIndex", Value::Num(r.colorIndex));
  if (r.joining) {
    o.set("joining", Value::Bool(true));
    return o;                                    // a joining row carries nothing else
  }
  o.set("ai", Value::Bool(r.ai));
  o.set("finished", Value::Bool(r.finished));
  o.set("time", valOf(r.time));
  o.set("racePlace", Value::Num(r.racePlace));
  if (r.hasPoints) o.set("points", Value::Num(r.points));
  if (r.hasGained) o.set("gained", Value::Num(r.gained));
  return o;
}

ui::BoardRow rowOf(const Value& v) {
  ui::BoardRow r;
  r.playerId = idOf(v.find("playerId"));
  r.name = json::str_field(v, "name");
  r.colorIndex = json::num_field(v, "colorIndex");
  r.joining = json::truthy(v.find("joining"));
  if (r.joining) return r;
  r.ai = json::truthy(v.find("ai"));
  r.finished = json::truthy(v.find("finished"));
  r.time = numOf(v.find("time"));
  // Load-bearing on the ROUND TRIP, not just here: the shell hands the board
  // back as JSON, so a racePlace dropped in either direction collapses phase 1
  // into a board where everyone finished first.
  r.racePlace = json::num_field(v, "racePlace");
  const Value* pts = v.find("points");
  if (pts && pts->type == Value::NUM) { r.hasPoints = true; r.points = pts->num; }
  const Value* gd = v.find("gained");
  if (gd && gd->type == Value::NUM) { r.hasGained = true; r.gained = gd->num; }
  return r;
}

// A results-view phase: the board row plus what this phase says about it.
Value listValue(const std::vector<ui::ListRow>& rows) {
  Value out = Value::Arr();
  for (const ui::ListRow& lr : rows) {
    Value row = rowValue(*lr.row);
    row.set("kind", Value::Str(ui::key(lr.kind)));
    // On BOTH cup kinds: the race phase DISPLAYS this total and the standings
    // phase counts up from it, so it is the row's starting value either way.
    if (lr.kind == ui::RowKind::POINTS || lr.kind == ui::RowKind::TIME_GAIN)
      row.set("pointsBefore", Value::Num(lr.pointsBefore));
    if (lr.medal) row.set("medal", Value::Num(lr.medal));
    out.push(row);
  }
  return out;
}

Value seriesValue(const ui::SeriesInfo& s) {
  Value o = Value::Obj();                        // seriesInfo's literal order
  o.set("cupId", valOf(s.cupId));
  o.set("cupName", valOf(s.cupName));
  o.set("endless", Value::Bool(s.endless));
  o.set("raceIndex", Value::Num(s.raceIndex));
  o.set("raceCount", valOf(s.raceCount));
  o.set("nextTrackId", valOf(s.nextTrackId));
  o.set("nextTrackName", valOf(s.nextTrackName));
  o.set("final", Value::Bool(s.isFinal));        // `isFinal` in C++, `final` on the wire
  o.set("autoAdvanceMs", Value::Num(s.autoAdvanceMs));
  return o;
}

ui::SeriesInfo seriesOf(const Value& v) {
  ui::SeriesInfo s;
  s.cupId = strOf(v.find("cupId"));
  s.cupName = strOf(v.find("cupName"));
  s.endless = json::truthy(v.find("endless"));
  s.raceIndex = json::num_field(v, "raceIndex");
  s.raceCount = numOf(v.find("raceCount"));
  s.nextTrackId = strOf(v.find("nextTrackId"));
  s.nextTrackName = strOf(v.find("nextTrackName"));
  s.isFinal = json::truthy(v.find("final"));
  s.autoAdvanceMs = json::num_field(v, "autoAdvanceMs");
  return s;
}

ui::Board boardOf(const Value& v) {
  ui::Board b;
  b.over = json::truthy(v.find("over"));
  b.hostPeerIndex = idOf(v.find("hostPeerIndex"));
  const Value* s = v.find("series");
  if (s && s->type == Value::OBJ) { b.hasSeries = true; b.series = seriesOf(*s); }
  const Value* order = v.find("order");
  if (order && order->type == Value::ARR) {
    for (const Value& r : order->arr) b.order.push_back(rowOf(r));
  }
  return b;
}

}  // namespace

// ---- the catalogue -----------------------------------------------------------

int ttp_ui_configure(const char* json) {
  ttp::clear_error();
  bool ok = false;
  Value c = json::parse(json && *json ? json : "", &ok);
  if (!ok || c.type != Value::OBJ) {
    ttp::set_error("ttp_ui_configure: expected a JSON object with maxPlayers and carCount, got "
                   + ttp::error_excerpt(json));
    return 0;
  }
  g_maxPlayers = (int) json::num_field(c, "maxPlayers");
  g_carCount = (int) json::num_field(c, "carCount");
  g_cups.clear();
  g_catalog.clear();
  const Value* cups = c.find("cups");
  const Value* cat = c.find("catalog");
  // NEITHER LIST GIVEN = the world this build ships. The cups, their display
  // names, the track names and the cup difficulties are all codegen'd into the
  // wasm (generated/track_defs.h), so a shell that just wants the real game
  // hands over the two field sizes and stops — it does not owe this ABI ~2 KB
  // of JSON assembled out of a copy of the catalogue it would have to carry.
  //
  // Given, they OVERRIDE, and that is what the conformance corpus rides: its
  // synthetic two-cup world is exactly the case that proves ui_model.cc looks
  // ids up in whatever list it is handed rather than in the shipped one.
  //
  // Both-or-neither is deliberate. A cups list with no catalog (or the reverse)
  // is a half-configured world where one lookup resolves and its neighbour
  // misses, which is worse than either whole answer.
  if (!cups && !cat) {
    g_cups = ui::shippedCups();
    g_catalog = ui::shippedCatalog();
    return 1;
  }
  if (cups && cups->type == Value::ARR) {
    for (const Value& v : cups->arr) {
      ui::Cup cup;
      cup.id = json::str_field(v, "id");
      cup.name = json::str_field(v, "name");
      const Value* tracks = v.find("tracks");
      if (tracks && tracks->type == Value::ARR) {
        for (const Value& t : tracks->arr) {
          if (t.type == Value::STR) cup.tracks.push_back(t.str);
        }
      }
      g_cups.push_back(std::move(cup));
    }
  }
  if (cat && cat->type == Value::ARR) {
    for (const Value& v : cat->arr) {
      ui::CatalogEntry e;
      e.id = json::str_field(v, "id");
      e.name = json::str_field(v, "name");
      e.cup = strOf(v.find("cup"));
      e.cupDifficulty = numOf(v.find("cupDifficulty"));
      g_catalog.push_back(std::move(e));
    }
  }
  return 1;
}

uint32_t ttp_ui_cup_tint_rgb(const char* cupIdOrNull, double pct) {
  ui::OptStr id;
  if (cupIdOrNull && *cupIdOrNull) { id.has = true; id.v = cupIdOrNull; }
  return ui::cupTintRgb(id, pct);
}

uint32_t ttp_ui_neutral_tint_rgb(double pct) { return ui::neutralTintRgb(pct); }

int ttp_ui_cup_field_tint_pct(void) { return ui::cupFieldTintPct(); }

const char* ttp_ui_catalogue_json(void) {
  Value out = Value::Obj();
  Value cups = Value::Arr();
  const std::vector<std::string> cupIds = shippedCupIds();
  for (const ui::Cup& c : ui::shippedCups()) {
    Value v = Value::Obj();
    v.set("id", Value::Str(c.id));
    v.set("name", Value::Str(c.name));
    Value tracks = Value::Arr();
    for (const std::string& t : c.tracks) tracks.push(Value::Str(t));
    v.set("tracks", std::move(tracks));
    // Packed 0xRRGGBB as a NUMBER, not "#RRGGBB": every shell turns it into its
    // own colour type and none of them wants to parse a string to do it. The
    // web is the exception and already has the authored table on the page.
    v.set("color", Value::Num((double) c.color));
    // The couch's DERIVED progression (see the header): a shell draws these,
    // it never re-derives a threshold or the unlock rule.
    v.set("stars", Value::Num(progression::stars(g_progress.bestOf(c.id))));
    const bool paid = !g_unlockAll && progression::paywalled(c.id, cupIds, g_freeCups);
    const bool locked = paid || (!g_unlockAll && !progression::unlocked(g_progress, c.id, cupIds));
    v.set("locked", Value::Bool(locked));
    // Present only when true: the paywall is a platform's, and a catalogue
    // without one carries exactly the keys it always did.
    if (paid) v.set("paid", Value::Bool(true));
    else if (locked) {
      v.set("unlockDone", Value::Num(progression::unlockDone(g_progress, c.id, cupIds)));
      v.set("unlockNeed", Value::Num(progression::unlockNeed(c.id)));
    }
    cups.push(std::move(v));
  }
  Value cat = Value::Arr();
  for (const ui::CatalogEntry& e : ui::shippedCatalog()) {
    Value v = Value::Obj();
    v.set("id", Value::Str(e.id));
    v.set("name", Value::Str(e.name));
    v.set("cup", e.cup.has ? Value::Str(e.cup.v) : Value::Null());
    v.set("cupDifficulty", e.cupDifficulty.has ? Value::Num(e.cupDifficulty.v) : Value::Null());
    cat.push(std::move(v));
  }
  out.set("cups", std::move(cups));
  out.set("catalog", std::move(cat));
  Value stars = Value::Obj();
  stars.set("earned", Value::Num(progression::starsEarned(g_progress, cupIds)));
  stars.set("total", Value::Num(progression::starsTotal(cupIds)));
  out.set("stars", std::move(stars));
  // Present only when true, like a cup's `paid`.
  if (!ttp_progress_tour_unlocked()) out.set("tourPaid", Value::Bool(true));
  return put(g_bufCatalogue, out);
}

const char* ttp_ui_chooser_tracks_json(void) {
  // ui::shippedCatalog()'s walk, read straight off the cup table: every row is
  // in a cup, so none of the catalogue's nulls can occur here.
  Value rows = Value::Arr();
  for (int i = 0; i < TTP_CUP_COUNT; i++) {
    const CupDef& c = TTP_CUPS[i];
    for (int t = 0; t < c.nTracks; t++) {
      const TrackDef* def = find_track_def(c.tracks[t]);
      if (!def) continue;
      const TrackMapDef* m = find_track_map(def->id);
      Value v = Value::Obj();
      v.set("id", Value::Str(def->id));
      v.set("name", Value::Str(def->name));
      v.set("cup", Value::Str(c.id));
      v.set("cupName", Value::Str(c.name));
      v.set("cupDifficulty", Value::Num((double) c.difficulty));
      v.set("svg", Value::Str(m ? m->packed : ""));
      rows.push(std::move(v));
    }
  }
  return put(g_bufChooser, rows);
}

// ---- the couch's progression record ------------------------------------------

int ttp_ui_progress_load(const char* jsonOrNull, int unlockAll) {
  g_unlockAll = unlockAll != 0;
  bool ok = false;
  const Value v = json::parse(jsonOrNull && *jsonOrNull ? jsonOrNull : "", &ok);
  // Tolerant on purpose: a corrupt save loads a fresh couch, never a failure.
  g_progress = ok ? progression::parse(v) : progression::Record();
  return 1;
}

int ttp_ui_set_free_cups(int freeCups) {
  g_freeCups = freeCups > 0 ? freeCups : 0;
  return 1;
}

const char* ttp_ui_progress_json(void) {
  // CANONICAL, unlike this ABI's other answers (see the header): the blob is a
  // persistence payload, and byte-stability for a given record is the point.
  g_bufProgress = canonical_stringify(progression::serialize(g_progress));
  return g_bufProgress.c_str();
}

// ---- the screens gallery's fabrications ----------------------------------------

const char* ttp_ui_preview_progress_json(void) {
  g_bufPreviewProgress =
      canonical_stringify(progression::serialize(preview::progressRecord(shippedCupIds())));
  return g_bufPreviewProgress.c_str();
}

const char* ttp_ui_preview_board_json(const char* kind, const char* trackId, int players,
                                      double seed, int raceIndex) {
  preview::Kind k;
  if (!kind || !preview::parseKind(kind, &k)) return nullptr;

  // The race behind the board is the bench field the harness launched, so the
  // board names the cars the HUD under it is drawing. The late joiners are the next
  // seats that roster would hand out.
  auto racers = [](const char* json) {
    bool ok = false;
    const Value v = json::parse(json ? json : "", &ok);
    std::vector<preview::Racer> out;
    const Value* field = ok ? v.find("field") : nullptr;
    if (!field || field->type != Value::ARR) return out;
    for (const Value& f : field->arr) {
      preview::Racer r;
      const Value* id = f.find("peerIndex");
      if (id && id->type == Value::NUM) r.id = ScalarId::Num(id->num);
      else if (id && id->type == Value::STR) r.id = ScalarId::Str(id->str);
      r.name = json::str_field(f, "name");
      r.colorIndex = (int) json::num_field(f, "colorIndex");
      r.ai = json::truthy(f.find("ai"));
      out.push_back(std::move(r));
    }
    return out;
  };
  const std::vector<preview::Racer> field = racers(ttp_race_bench_field_json(trackId, players, seed));
  std::vector<preview::Racer> joiners;
  for (const preview::Racer& r : racers(ttp_race_bench_field_json(trackId, players + 2, seed))) {
    if (r.ai) continue;
    const bool seated = std::any_of(field.begin(), field.end(),
                                    [&](const preview::Racer& f) { return f.id == r.id; });
    if (!seated) joiners.push_back(r);
  }

  preview::CupRef cup;
  const std::vector<ui::Cup> cups = ui::shippedCups();
  const std::vector<ui::CatalogEntry> catalog = ui::shippedCatalog();
  if (!cups.empty()) {
    cup.id = cups[0].id;
    cup.name = cups[0].name;
    cup.tracks = cups[0].tracks;
    for (const std::string& t : cup.tracks) {
      std::string name;
      for (const ui::CatalogEntry& e : catalog) if (e.id == t) name = e.name;
      cup.trackNames.push_back(name);
    }
  }
  return put(g_bufPreviewBoard,
             preview::board(k, field, joiners, cup, ttp_race_intermission_ms(), raceIndex));
}

// ---- the ttp_progress.h seam (the store's other readers live in sibling shims)

int ttp_progress_bank(const std::string& cupId, const std::vector<bool>& aiByRank) {
  if (!progression::bankEligible(cupId, shippedCupIds())) return 0;
  return progression::bank(g_progress, cupId, aiByRank) ? 1 : 0;
}

ttp::Value ttp_progress_value(void) { return progression::serialize(g_progress); }

bool ttp_progress_tour_unlocked(void) {
  return g_unlockAll || !progression::tourPaywalled(g_freeCups);
}

bool ttp_progress_cup_unlocked(const std::string& cupId) {
  if (g_unlockAll) return true;
  const std::vector<std::string> cupIds = shippedCupIds();
  return !progression::paywalled(cupId, cupIds, g_freeCups)
      && progression::unlocked(g_progress, cupId, cupIds);
}

// ---- screens -----------------------------------------------------------------

int ttp_ui_screen_step(const char* prevScreen, const char* nextScreen) {
  return ui::screenStep(ui::screenOf(prevScreen ? prevScreen : ""),
                        ui::screenOf(nextScreen ? nextScreen : ""));
}

const char* ttp_ui_back_effect(const char* screen, int paused, int raceEnded) {
  return ui::key(ui::backEffect(ui::screenOf(screen ? screen : ""),
                                paused != 0, raceEnded != 0));
}

const char* ttp_ui_cover(const char* screen, int scenePainted) {
  return ui::key(ui::coverFor(ui::screenOf(screen ? screen : ""), scenePainted != 0));
}

// ---- the lobby ---------------------------------------------------------------

std::vector<ui::RosterEntry> ttp_live_lobby_players(int roomHandle) {
  return rosterOf(ttp_room_roster_value(roomHandle), /*visibleOnly=*/true);
}

const char* ttp_ui_roster_seats_room_json(int roomHandle, const char* hostIdJson) {
  const std::vector<ui::Seat> seats = ui::rosterSeats(ttp_live_lobby_players(roomHandle),
                                                      parse_scalar_id(hostIdJson));
  Value a = Value::Arr();
  for (const ui::Seat& s : seats) {
    Value o = Value::Obj();
    o.set("name", Value::Str(s.name));
    o.set("colorIndex", Value::Num(s.colorIndex));
    o.set("carIndex", valOf(s.carIndex));
    if (s.skinIndex != 0) o.set("skinIndex", Value::Num(s.skinIndex));   // the car's own is unsaid
    o.set("connected", Value::Bool(s.connected));
    o.set("host", Value::Bool(s.host));
    o.set("ready", Value::Bool(s.ready));
    a.push(o);
  }
  return put(g_bufSeats, a);
}

const char* ttp_ui_seat_grid_json(const char* seatsJson) {
  const Value arr = json::parse_or(seatsJson, Value::Arr());
  std::vector<ui::Seat> seats;
  if (arr.type == Value::ARR) {
    for (const Value& v : arr.arr) {
      ui::Seat s;
      s.name = json::str_field(v, "name");
      s.colorIndex = json::num_field(v, "colorIndex");
      s.carIndex = numOf(v.find("carIndex"));
      s.skinIndex = json::num_field(v, "skinIndex");
      s.connected = json::truthy(v.find("connected"));
      s.host = json::truthy(v.find("host"));
      s.ready = json::truthy(v.find("ready"));
      seats.push_back(std::move(s));
    }
  }
  Value a = Value::Arr();
  for (const ui::SeatCell& c : ui::seatGrid(seats, g_maxPlayers, g_carCount)) {
    Value o = Value::Obj();
    if (c.open) {
      o.set("open", Value::Bool(true));   // an open cell carries nothing else
      a.push(o);
      continue;
    }
    o.set("open", Value::Bool(false));
    o.set("name", Value::Str(c.name));
    o.set("colorIndex", Value::Num(c.colorIndex));
    o.set("carIndex", Value::Num(c.carIndex));
    if (c.skinIndex != 0) o.set("skinIndex", Value::Num(c.skinIndex));   // the car's own is unsaid
    o.set("modelIndex", Value::Num(c.modelIndex));
    o.set("off", Value::Bool(c.off));
    o.set("host", Value::Bool(c.host));
    o.set("ready", Value::Bool(c.ready));
    a.push(o);
  }
  return put(g_bufGrid, a);
}

// A pick's race card; false = no pick.
static bool slotOfPick(const Value& in, ui::PickMode mode, ui::CupSlot& slot) {
  // The TOUR spans the UNLOCKED ladder — it counts and races one chip per open
  // cup — but its CARD still shows the whole ladder: a locked cup rides as a
  // LOCKED teaser chip (below), never as a race. Composed HERE like the net
  // walks compose the same lock: the pure layer keeps mapping whatever list it
  // is handed (which is what the frozen corpus replays, over synthetic cups
  // that never lock).
  std::vector<ui::Cup> cups = g_cups;
  if (mode == ui::PickMode::TOUR) {
    std::vector<ui::Cup> open;
    for (const ui::Cup& c : cups)
      if (ttp_progress_cup_unlocked(c.id)) open.push_back(c);
    cups = std::move(open);
  }
  return ui::cupSlot(mode, strOf(in.find("cupId")), strOf(in.find("trackId")),
                     numOf(in.find("randomRaces")), cups, g_catalog, slot);
}

const char* ttp_ui_cup_slot_json(const char* pickJson) {
  const Value in = json::parse_or(pickJson, Value::Obj());
  const ui::PickMode mode = ui::pickModeOf(strOf(in.find("mode")));
  ui::CupSlot slot;
  if (!slotOfPick(in, mode, slot)) return put(g_bufSlot, Value::Null());
  Value o = Value::Obj();
  o.set("nameKey", Value::Str(ui::key(slot.nameKey)));
  o.set("name", valOf(slot.name));
  o.set("racesKey", Value::Str(ui::key(slot.racesKey)));
  o.set("raceCount", valOf(slot.raceCount));
  Value maps = Value::Arr();
  const auto chipVal = [](const ui::MapChip& m) {
    Value e = Value::Obj();
    e.set("trackId", valOf(m.trackId));
    if (m.n.has) e.set("n", Value::Num(m.n.v));   // only a fixed run numbers its chips
    if (m.cup.has) e.set("cup", Value::Str(m.cup.v));   // only the tour cups its chips
    return e;
  };
  if (mode == ui::PickMode::TOUR) {
    // The whole ladder, in ladder order: the open cups' chips are the model's
    // own (1:1 with the filtered list above), and each locked cup interleaves
    // as a locked teaser so the card shows what a finished ladder opens.
    // raceCount stays the OPEN count — the teaser is a chip, never a race.
    size_t next = 0;
    for (const ui::Cup& c : g_cups) {
      if (ttp_progress_cup_unlocked(c.id)) {
        if (next < slot.maps.size()) maps.push(chipVal(slot.maps[next++]));
      } else {
        Value e = Value::Obj();
        e.set("trackId", Value::Null());
        e.set("cup", Value::Str(c.id));
        e.set("locked", Value::Bool(true));
        maps.push(e);
      }
    }
  } else {
    for (const ui::MapChip& m : slot.maps) maps.push(chipVal(m));
  }
  o.set("maps", maps);
  o.set("cupId", valOf(slot.cupId));
  return put(g_bufSlot, o);
}

const char* ttp_ui_cup_slot_room_json(int roomHandle) {
  // The stored pick only. Random and the tour stay undrawn ("?", neutral grey
  // for random): the lobby picture cycles the peeked order, the card does not
  // name it. A cup's chips already carry their authored circuits.
  const std::string json = canonical_stringify(ttp_room_pick_value(roomHandle));
  return ttp_ui_cup_slot_json(json.c_str());
}

const char* ttp_ui_shelf_mark_room_json(int roomHandle, const char* previewTrackId) {
  const Value pick = ttp_room_pick_value(roomHandle);
  ui::CupSlot slot;
  const bool any = slotOfPick(pick, ui::pickModeOf(strOf(pick.find("mode"))), slot);
  ui::OptStr preview;
  for (const ui::CatalogEntry& t : g_catalog)
    if (previewTrackId && t.id == previewTrackId) preview = ui::OptStr::Of(t.name);
  const ui::ShelfMark m = ui::shelfMark(any ? &slot : nullptr, preview);
  Value o = Value::Obj();
  o.set("current", valOf(m.current));
  o.set("subtitle", valOf(m.subtitle));
  return put(g_bufShelfMark, o);
}

// ---- dropped-seat reconnect cards --------------------------------------------

const char* ttp_ui_reconnect_diff_json(const char* shownIdsJson, const char* seatIdsJson) {
  const Value shownV = json::parse_or(shownIdsJson, Value::Arr());
  const Value seatsV = json::parse_or(seatIdsJson, Value::Arr());
  const ui::ReconnectDiff d = ui::reconnectDiff(idListOf(&shownV), idListOf(&seatsV));
  Value o = Value::Obj();
  o.set("remove", idArray(d.remove));
  Value add = Value::Arr();
  for (size_t i : d.add) add.push(Value::Num((double) i));
  o.set("add", add);
  return put(g_bufDiff, o);
}

// ---- the ITEM push -----------------------------------------------------------

// The ITEM push, live: the cars (id / held item / finished) come off the bound
// engine through the seam, the CPU set off the bot registry, and the outbox —
// what each phone was last told — off the session (ttp_session.h). Nothing
// about the push crosses the ABI but the answer. See ttp_ui.h for the
// three-state item contract the outbox encodes, and for the send-order nuance
// stamping here imposes on a shell.
const char* ttp_ui_item_pushes_live_json(int sessionHandle) {
  ui::LastItems* outbox = ttp_session_item_outbox(sessionHandle);
  if (!outbox) return put(g_bufPushes, Value::Arr());   // no session: nothing to push
  const Value carsV = ttp_session_item_cars(sessionHandle);
  const Value aiV = ttp_session_ai_ids(sessionHandle);

  std::vector<ui::PushCar> cars;
  if (carsV.type == Value::ARR) {
    for (const Value& c : carsV.arr) {
      ui::PushCar pc;
      pc.id = idOf(c.find("id"));
      pc.item = itemOf(c);
      pc.finished = json::truthy(c.find("finished"));
      cars.push_back(std::move(pc));
    }
  }
  Value a = Value::Arr();
  for (const ui::ItemPush& p : ui::itemPushes(cars, idSetOf(&aiV), *outbox)) {
    outbox->set(p.id, p.item);   // the rule is PURE; applying its answers is the caller's
    Value o = Value::Obj();
    o.set("id", p.id.toValue());
    setItem(o, p.item);
    a.push(o);
  }
  return put(g_bufPushes, a);
}

// The one-shot relight a (re)joining phone gets, off the live race: the walk's
// welcome-item effect names a seat, and this answers that seat's held item as
// a bare JSON value (a quoted string, or null — the relight message carries
// `item` directly and the phone reads null for an empty slot). It stamps the
// outbox too, so the next push tick does not repeat what this relight just
// said.
const char* ttp_ui_welcome_item_live_json(int sessionHandle, const char* peerIdJson) {
  const ui::Id want = parse_scalar_id(peerIdJson);
  const Value carsV = ttp_session_item_cars(sessionHandle);
  ui::PushCar car;
  bool live = false;
  if (carsV.type == Value::ARR) {
    for (const Value& c : carsV.arr) {
      if (!(idOf(c.find("id")) == want)) continue;
      car.id = want;
      car.item = itemOf(c);
      car.finished = json::truthy(c.find("finished"));
      live = true;
      break;
    }
  }
  const ui::ItemVal item = ui::welcomeItem(live ? &car : nullptr);
  if (ui::LastItems* outbox = ttp_session_item_outbox(sessionHandle)) outbox->set(want, item);
  return put(g_bufWelcome,
             item.kind == ui::ItemVal::STR ? Value::Str(item.str) : Value::Null());
}

// ---- race flow ---------------------------------------------------------------

// Shared by the JSON form (the conformance surface) and the live twin below, so
// the two can only ever differ in how the role sets were GATHERED — which is
// exactly the part abi_check holds them to.
static Value raceFlowValue(const std::vector<ui::Id>& carIds, const ui::IdSet& ai,
                           const ui::IdSet& disc, const ui::IdSet& fin) {
  Value o = Value::Obj();
  o.set("allDone", Value::Bool(ui::humansAllDone(carIds, ai, disc, fin)));
  return o;
}

// The set of `ids[i]` whose parallel `flags[i]` is true — how a seam's
// per-id answer becomes a role set.
static ui::IdSet idSetWhere(const Value& ids, const Value& flags) {
  ui::IdSet s;
  if (ids.type == Value::ARR && flags.type == Value::ARR)
    for (size_t i = 0; i < ids.arr.size() && i < flags.arr.size(); ++i)
      if (flags.arr[i].type == Value::BOOL && flags.arr[i].b)
        s.add(idOf(&ids.arr[i]));
  return s;
}

const char* ttp_ui_race_flow_live_json(int sessionHandle, int roomHandle) {
  const Value carIdsV = ttp_session_car_ids(sessionHandle);
  const Value aiV = ttp_session_ai_ids(sessionHandle);
  const Value finV = ttp_session_finished_flags(sessionHandle, carIdsV);
  const Value discV = ttp_room_disconnected_flags(roomHandle, carIdsV);
  return put(g_bufFlowLive, raceFlowValue(idListOf(&carIdsV), idSetOf(&aiV),
                                          idSetWhere(carIdsV, discV),
                                          idSetWhere(carIdsV, finV)));
}

// ---- pause arbitration -------------------------------------------------------

const char* ttp_ui_freeze_plan_json(int paused, int autoPaused, int sessionPaused) {
  const ui::FreezeMove m =
      ui::freezeTransition(paused != 0, autoPaused != 0, sessionPaused != 0);
  Value o = Value::Obj();
  o.set("transition", Value::Str(ui::key(m)));
  Value ops = Value::Arr();
  for (const char* op : ui::freezePlan(m)) ops.push(Value::Str(op));
  o.set("ops", ops);
  return put(g_bufFreeze, o);
}

// ---- the Grand Prix chip -----------------------------------------------------

// The chip's input off a live series handle — the gather the shell (and the
// tvOS twin, wrongly) used to spell. Reads the series object through the
// ttp_gp_series seam; an empty nextTrackId spells null, as the kit always has.
static ui::SeriesInput seriesInputOfGp(const ttp::CupSeries& s, double autoAdvanceMs) {
  ui::SeriesInput si;
  si.cupId = ui::OptStr::Of(s.cup().id);
  si.cupName = ui::OptStr::Of(s.cup().name);
  si.endless = s.endless();
  si.raceIndex = s.raceIndex();
  si.raceCount = ui::OptNum::Of(s.raceCount());
  si.finished = s.finished();
  const std::string next = s.nextTrackId();
  if (!next.empty()) si.nextTrackId = ui::OptStr::Of(next);
  si.autoAdvanceMs = autoAdvanceMs;
  return si;
}

const char* ttp_ui_series_info_live_json(int gpHandle, double autoAdvanceMs) {
  const ttp::CupSeries* s = ttp_gp_series(gpHandle);
  if (!s) return put(g_bufSeriesGp, Value::Null());
  return put(g_bufSeriesGp,
             seriesValue(ui::seriesInfo(seriesInputOfGp(*s, autoAdvanceMs), g_catalog)));
}

const char* ttp_ui_results_action_json(int roomHandle) {
  const ttp::CupSeries* s = ttp_gp_series(ttp_room_series(roomHandle));
  const bool advance = s && !s->finished();
  return put(g_bufResultsAction,
             Value::Str(advance ? "advance" : "return-to-lobby"));
}

// ---- the standings board -----------------------------------------------------

// The four row parses, shared by the JSON form and the live twin (whose seam
// Values carry the same shapes the JS assembly did).
static std::vector<ui::ResultRow> resultRowsOf(const Value* rV) {
  std::vector<ui::ResultRow> results;
  if (rV && rV->type == Value::ARR) {
    for (const Value& r : rV->arr) {
      ui::ResultRow rr;
      rr.playerId = idOf(r.find("playerId"));
      rr.finished = json::truthy(r.find("finished"));
      rr.time = numOf(r.find("time"));
      results.push_back(std::move(rr));
    }
  }
  return results;
}
static std::vector<ui::FieldRow> fieldRowsOf(const Value* fV) {
  std::vector<ui::FieldRow> field;
  if (fV && fV->type == Value::ARR) {
    for (const Value& f : fV->arr) {
      ui::FieldRow fr;
      fr.peerIndex = idOf(f.find("peerIndex"));
      fr.name = json::str_field(f, "name");
      fr.colorIndex = numOf(f.find("colorIndex"));
      fr.ai = json::truthy(f.find("ai"));
      field.push_back(std::move(fr));
    }
  }
  return field;
}
static std::vector<ui::LateJoiner> lateRowsOf(const Value* lV) {
  std::vector<ui::LateJoiner> late;
  if (lV && lV->type == Value::ARR) {
    for (const Value& l : lV->arr) {
      ui::LateJoiner lj;
      lj.peerIndex = idOf(l.find("peerIndex"));
      lj.name = json::str_field(l, "name");
      lj.colorIndex = json::num_field(l, "colorIndex");
      late.push_back(std::move(lj));
    }
  }
  return late;
}
static std::vector<ui::StandingRow> standingRowsOf(const Value* sV) {
  std::vector<ui::StandingRow> standings;
  if (sV && sV->type == Value::ARR) {
    for (const Value& r : sV->arr) {
      ui::StandingRow sr;
      sr.playerId = idOf(r.find("playerId"));
      sr.points = json::num_field(r, "points");
      sr.gained = json::num_field(r, "gained");
      standings.push_back(std::move(sr));
    }
  }
  return standings;
}

static Value boardValue(const ui::Board& b) {
  Value o = Value::Obj();      // over, hostPeerIndex, [series], total, order
  o.set("over", Value::Bool(b.over));
  o.set("hostPeerIndex", b.hostPeerIndex.toValue());
  if (b.hasSeries) o.set("series", seriesValue(b.series));
  o.set("total", Value::Num((double) b.total()));
  Value order = Value::Arr();
  for (const ui::BoardRow& r : b.order) order.push(rowValue(r));
  o.set("order", order);
  return o;
}

// THE BOARD, off the live handles — the one composition, shared by the JSON
// export below and by the retaining twin the race walk calls. `rowsOrNull` is
// the result rows already extracted; null reads the live session's.
static Value composeBoard(int sessionHandle, int roomHandle, bool over,
                          const Value* rowsOrNull, double autoAdvanceMs) {
  const int gpHandle = ttp_room_series(roomHandle);
  const Value liveRows = rowsOrNull ? Value::Null() : ttp_session_results_rows(sessionHandle);
  const std::vector<ui::ResultRow> results = resultRowsOf(rowsOrNull ? rowsOrNull : &liveRows);

  // The field is the room-retained launch copy, rename/rekey repairs applied
  // by the walks — the last hand-assembled input, gone.
  const Value fieldV = ttp_room_field_value(roomHandle);
  const std::vector<ui::FieldRow> field = fieldRowsOf(&fieldV);

  const Value lateV = ttp_room_late_joiners_synced(roomHandle, sessionHandle);
  const std::vector<ui::LateJoiner> late = lateRowsOf(&lateV);

  // The cup half is composed HERE — one `cup` object holding standings + info,
  // the nesting a shell used to get wrong.
  std::vector<ui::StandingRow> standings;
  ui::CupBoard cup;
  if (const ttp::CupSeries* s = ttp_gp_series(gpHandle)) {
    const Value standingsV = ttp_gp_standings_value(gpHandle);
    standings = standingRowsOf(&standingsV);
    cup.standings = &standings;
    cup.info = ui::seriesInfo(seriesInputOfGp(*s, autoAdvanceMs), g_catalog);
  }

  const Value hostV = ttp_room_host_value(roomHandle);
  return boardValue(ui::standingsPayload(results, field, cup.standings ? &cup : nullptr,
                                         late, idOf(&hostV), over));
}

const char* ttp_ui_standings_live_json(int sessionHandle, int roomHandle, int over,
                                       const char* resultsJsonOrNull, double autoAdvanceMs) {
  // endRace's own results object when the caller holds one (no effect can
  // carry it), else the live session's — broadcastStandings' either-or.
  const Value resultsObj = json::parse_or(resultsJsonOrNull ? resultsJsonOrNull : "null",
                                          Value::Null());
  const Value* rows = resultsObj.type == Value::OBJ ? resultsObj.find("results") : nullptr;
  return put(g_bufBoardLive,
             composeBoard(sessionHandle, roomHandle, over != 0, rows, autoAdvanceMs));
}

int ttp_ui_settle_standings(int roomHandle) {
  Value board = ttp_room_board_value(roomHandle);
  if (board.type != Value::OBJ) return 0;          // no board out: nothing to settle
  // WHOSE board settles is the rule, not the shell's: only a cup's LAST board.
  // Mid-cup the phone stays on the race and the standings stay the TV's, so a
  // shell arms this on every results screen and lets the answer decide.
  const Value* series = board.find("series");
  if (!series || series->type != Value::OBJ || !json::truthy(series->find("final"))) return 0;
  if (board.find("settled")) return 0;             // already stamped: no second publish
  // PATCHED, never recomposed. A recompose here would pick up whatever the
  // roster did during the seconds-long podium reveal, so the second push would
  // differ from the first in more than this one key — and the phones read the
  // difference as the race changing under them.
  board.set("settled", Value::Bool(true));
  ttp_room_store_board(roomHandle, std::move(board));
  return 1;
}

// The overlay's own encoder, over a board that has already been parsed. Shared
// by the board-taking export (the three screenshot harnesses' synthetic boards)
// and the live one (the room's retained board).
static Value resultsViewOf(const ui::Board& board, double intermissionMs) {
  const ui::ResultsView v = ui::resultsView(board, intermissionMs);

  Value o = Value::Obj();
  o.set("podium", Value::Bool(v.podium));
  o.set("intermission", Value::Bool(v.intermission));
  o.set("titleKey", Value::Str(ui::key(v.titleKey)));
  o.set("cupName", valOf(v.cupName));
  if (v.hasSub) {
    Value sub = Value::Obj();
    sub.set("key", Value::Str(ui::key(v.subKey)));
    sub.set("cupName", valOf(v.subCupName));
    sub.set("race", Value::Num(v.subRace));
    sub.set("of", valOf(v.subOf));
    o.set("sub", sub);
  } else {
    o.set("sub", Value::Null());
  }
  o.set("twoPhase", Value::Bool(v.twoPhase));
  o.set("raceTitleKey", Value::Str(ui::key(v.raceTitleKey)));
  o.set("raceRows", listValue(v.raceRows));
  o.set("listRows", listValue(v.listRows));
  o.set("racePhaseMs", Value::Num(v.racePhaseMs));
  if (v.hasNext) {
    Value next = Value::Obj();
    next.set("trackName", Value::Str(v.nextTrackName));
    next.set("secs", Value::Num(v.nextSecs));
    o.set("next", next);
  } else {
    o.set("next", Value::Null());
  }
  o.set("newGameKey", Value::Str(ui::key(v.newGameKey)));
  return o;
}

const char* ttp_ui_results_view_json(const char* boardJson, double intermissionMs) {
  return put(g_bufView,
             resultsViewOf(boardOf(json::parse_or(boardJson, Value::Obj())), intermissionMs));
}

const char* ttp_ui_results_view_live_json(int roomHandle, double intermissionMs) {
  const Value board = ttp_room_board_value(roomHandle);
  // No board retained is not an empty overlay, it is NO overlay — the shell has
  // nothing to paint and must not paint a blank one.
  if (board.type != Value::OBJ) return put(g_bufViewLive, Value::Null());
  return put(g_bufViewLive, resultsViewOf(boardOf(board), intermissionMs));
}

double ttp_ui_intermission_secs(double deadlineMs, double nowMs) {
  return ui::intermissionSecs(deadlineMs, nowMs);
}

// ---- the shared live gathers (ttp_live.h) ------------------------------------
// Implemented here rather than in ttp_race.cc because every reader they compose
// (the roster mapping, the role-set folds, the synced participant read) already
// lives in this file; a second spelling in the race shim is the drift the seam
// headers exist to stop.

Value ttp_live_auto_pause_decision(int sessionHandle, int roomHandle, int raceEnded) {
  ui::AutoPauseInput in;
  in.hasSession = ttp_session_engine(sessionHandle) != nullptr;
  in.raceEnded = raceEnded != 0;
  in.roomState = ui::roomStateOf(ttp_room_state_name(roomHandle));
  const Value carIdsV = ttp_session_car_ids(sessionHandle);
  in.carIds = idListOf(&carIdsV);
  const Value aiV = ttp_session_ai_ids(sessionHandle);
  in.aiIds = idSetOf(&aiV);
  in.seatedIds = idSetWhere(carIdsV, ttp_room_has_flags(roomHandle, carIdsV));
  // "Every participant is gone" has two readings and one answer: the seats all
  // dropped, or OUR link is down and none of them can reach us. Either freezes
  // the race rather than letting it run blind (ttp_net.h, the seam).
  const bool allDisc = ui::autoPauseAsksParticipants(in) &&
      (ttp_net_link_down(roomHandle) ||
       ttp_room_all_participants_disconnected_synced(roomHandle, sessionHandle) != 0);
  const ui::AutoPauseDecision d = ui::autoPause(in, allDisc);
  Value o = Value::Obj();
  o.set("action", Value::Str(ui::key(d.action)));
  o.set("asked", Value::Bool(d.asked));
  if (d.hasAutoPaused) o.set("autoPaused", Value::Bool(d.autoPaused));
  return o;
}

bool ttp_live_humans_all_done(int sessionHandle, int roomHandle) {
  const Value carIdsV = ttp_session_car_ids(sessionHandle);
  const Value aiV = ttp_session_ai_ids(sessionHandle);
  return ui::humansAllDone(idListOf(&carIdsV), idSetOf(&aiV),
                           idSetWhere(carIdsV, ttp_room_disconnected_flags(roomHandle, carIdsV)),
                           idSetWhere(carIdsV, ttp_session_finished_flags(sessionHandle, carIdsV)));
}

bool ttp_live_store_standings(int sessionHandle, int roomHandle, bool over,
                              const Value* resultsRowsOrNull, double autoAdvanceMs) {
  // THE NO-SESSION GUARD, which used to be `if (!session) return` at the top of
  // three shells' broadcastStandings. Composed without a race the board has no
  // rows and no host story, and a phone reads a non-null `standings` as "raise
  // the results overlay" — so retaining one here pops an empty results screen
  // over every wheel. See ttp_live.h.
  if (!ttp_session_engine(sessionHandle)) return false;
  ttp_room_store_board(roomHandle,
                       composeBoard(sessionHandle, roomHandle, over, resultsRowsOrNull,
                                    autoAdvanceMs));
  return true;
}

std::vector<ui::RosterEntry> ttp_live_roster_players(int roomHandle, bool connectedOnly) {
  const std::vector<ui::RosterEntry> roster = rosterOf(ttp_room_roster_value(roomHandle));
  if (!connectedOnly) return roster;
  std::vector<ui::RosterEntry> out;
  for (const ui::RosterEntry* p : ui::connectedPlayers(roster)) out.push_back(*p);
  return out;
}
