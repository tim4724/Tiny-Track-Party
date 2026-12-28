#include "ttp/race_flow.h"

#include <algorithm>
#include <cmath>
#include <utility>

#include "ttp/ai_driver.h"  // aiSeatMistakes — the field's spread
#include "ttp/car_skins.h"
#include "ttp/jsmath.h"   // js_max — Math.max's ±0 ordering, not std::max's
#include "ttp/jsonnum.h"  // js_number_to_string — Number::toString, not printf
#include "ttp/util.h"     // Mulberry32 — the field deal

namespace ttp {
namespace rt {
namespace race {

// ---- wire spellings ----------------------------------------------------------
// One switch, no table lookup, so a new Op that forgets its spelling is a
// -Wswitch warning rather than an empty string on the wire. raceflow_check pins
// every one of these against the corpus.
const char* key(Op op) {
  switch (op) {
    case Op::STOP_LOBBY_DEMO: return "stop-lobby-demo";
    case Op::SET_FIELD: return "set-field";
    case Op::CLEAR_ITEM_CACHE: return "clear-item-cache";
    case Op::SHOW_SCREEN: return "show-screen";
    case Op::HIDE_RESULTS: return "hide-results";
    case Op::SET_RACE_FLAGS: return "set-race-flags";
    case Op::SET_PAUSE_OVERLAY: return "set-pause-overlay";
    case Op::SET_PAUSE_BUTTON: return "set-pause-button";
    case Op::REVEAL_CHROME: return "reveal-chrome";
    case Op::HOLD_CHROME: return "hold-chrome";
    case Op::RESET_SCENE_CARS: return "reset-scene-cars";
    case Op::CREATE_SESSION: return "create-session";
    case Op::TRANSITION: return "transition";
    case Op::BIND_SESSION: return "bind-session";
    case Op::PAINT_HUD: return "paint-hud";
    case Op::START_COUNTDOWN: return "start-countdown";
    case Op::SHOW_COUNTDOWN: return "show-countdown";
    case Op::BROADCAST_COUNTDOWN: return "broadcast-countdown";
    case Op::REFRESH_AUTO_PAUSE: return "refresh-auto-pause";
    case Op::START_MUSIC: return "start-music";
    case Op::STOP_MUSIC: return "stop-music";
    case Op::STOP_VOICES: return "stop-voices";
    case Op::ITEM_PICKUP: return "item-pickup";
    case Op::ITEM_READY: return "item-ready";
    case Op::BROADCAST_STANDINGS: return "broadcast-standings";
    case Op::APPLY_RACE_POINTS: return "apply-race-points";
    case Op::ARM_RESULTS: return "arm-results";
    case Op::SHOW_RESULTS: return "show-results";
    case Op::ARM_INTERMISSION: return "arm-intermission";
    case Op::CLEAR_INTERMISSION: return "clear-intermission";
    case Op::SERIES_ADVANCE: return "series-advance";
    case Op::CLEAR_SERIES: return "clear-series";
    case Op::SET_TRACK_FROM_SERIES: return "set-track-from-series";
    case Op::SET_TRACK: return "set-track";
    case Op::DISPOSE_SESSION: return "dispose-session";
    case Op::CLEAR_FIELD: return "clear-field";
    case Op::FADE_TO_LOBBY: return "fade-to-lobby";
    case Op::REMOVE_SCENE_CAR: return "remove-scene-car";
    case Op::STOP_CAR_AUDIO: return "stop-car-audio";
    case Op::SYNC_STATE: return "sync-state";
    case Op::SERIES_REKEY: return "series-rekey";
    case Op::REKEY_SCENE_CAR: return "rekey-scene-car";
    case Op::REKEY_FIELD: return "rekey-field";
    case Op::SET_AUTO_PAUSED: return "set-auto-paused";
    case Op::SYNC_FROZEN: return "sync-frozen";
    case Op::RETURN_TO_LOBBY: return "return-to-lobby";
    case Op::CLOSE_ROOM: return "close-room";
    case Op::CLEAR_PICK: return "clear-pick";
    case Op::RENDER_LOBBY_PICK: return "render-lobby-pick";
    case Op::REFRESH_LOBBY_DEMO: return "refresh-lobby-demo";
    case Op::UPDATE_BACKDROP: return "update-backdrop";
    case Op::PERSIST_PROGRESSION: return "persist-progression";
  }
  return "";
}

const char* key(SeriesKind k) {
  switch (k) {
    case SeriesKind::NONE: return "";
    case SeriesKind::CUP: return "cup";
    case SeriesKind::RANDOM_ENDLESS: return "random-endless";
    case SeriesKind::RANDOM_CARD: return "random-card";
  }
  return "";
}
const char* key(StartAction a) { return a == StartAction::LAUNCH ? "launch" : "none"; }
const char* key(StartReason r) {
  switch (r) {
    case StartReason::NONE: return "";
    case StartReason::ROOM_STATE: return "room-state";
    case StartReason::SCENE: return "scene";
    case StartReason::NO_TRACK: return "no-track";
    case StartReason::NO_PLAYERS: return "no-players";
  }
  return "";
}
const char* key(AdvanceAction a) {
  switch (a) {
    case AdvanceAction::NONE: return "none";
    case AdvanceAction::RETURN_TO_LOBBY: return "return-to-lobby";
    case AdvanceAction::ADVANCE: return "advance";
  }
  return "";
}
const char* key(ReturnAction a) { return a == ReturnAction::RETURN ? "return" : "none"; }

namespace {

Effect mk(Op op) {
  Effect e;
  e.op = op;
  return e;
}

// JS `x >>> 0` on a double: ToUint32. Spelled out rather than cast, because a
// plain (uint32_t) cast on a non-finite or out-of-range double is UB in C++ and
// JS defines the whole domain.
double toUint32(double x) {
  if (!std::isfinite(x)) return 0;
  double m = std::fmod(std::trunc(x), 4294967296.0);
  if (m < 0) m += 4294967296.0;
  return m;
}

// Draw uniformly from the same choices as the player, including Original (0).
int randomSkin(Mulberry32& rng) {
  return static_cast<int>(std::floor(rng.next() * kCarSkins));
}

}  // namespace

// ---- the CPU field -----------------------------------------------------------

Value carStatsAt(const std::vector<Value>& table, const OptNum& carIndex) {
  if (table.empty()) return Value::Null();
  const double n = static_cast<double>(table.size());
  // A null/undefined/NaN carIndex is car 0; anything else wraps into range. The
  // modulo is applied twice so a negative index lands positive, exactly as
  // protocol.js does it (JS % is fmod, which keeps the dividend's sign).
  double i = 0;
  if (carIndex.has && !std::isnan(carIndex.v)) {
    i = std::fmod(std::fmod(carIndex.v, n) + n, n);
  }
  const long idx = static_cast<long>(i);
  if (idx < 0 || idx >= static_cast<long>(table.size())) return Value::Null();
  return table[static_cast<size_t>(idx)];
}

int lowestFreeSlot(const std::vector<int>& used, int count) {
  for (int i = 0; i < count; i++) {
    bool taken = false;
    for (int u : used) if (u == i) { taken = true; break; }
    if (!taken) return i;
  }
  return 0;
}

std::vector<CpuSeat> cpuSeats(const std::vector<Human>& humans, const FieldWorld& w) {
  std::vector<int> used;
  used.reserve(humans.size());
  for (const Human& h : humans) used.push_back(h.colorIndex);

  std::vector<CpuSeat> seats;
  // ?bots=<n> caps the AI fill (debug); unset tops the grid up to fieldSize.
  const double fill = w.botCap.has
      ? std::fmin(static_cast<double>(w.fieldSize),
                  static_cast<double>(humans.size()) + w.botCap.v)
      : static_cast<double>(w.fieldSize);
  for (int n = 0; static_cast<double>(humans.size() + seats.size()) < fill; n++) {
    CpuSeat s;
    s.n = n;
    s.colorIndex = lowestFreeSlot(used, w.colorCount);
    used.push_back(s.colorIndex);
    s.carIndex = w.carCount
        ? static_cast<int>(std::fmod(static_cast<double>(s.colorIndex),
                                     static_cast<double>(w.carCount)))
        : 0;
    if (!w.personas.empty()) {
      s.persona = w.personas[static_cast<size_t>(n) % w.personas.size()];
    }
    s.stats = carStatsAt(w.carStats, OptNum::Of(s.carIndex));
    seats.push_back(std::move(s));
    // A zero/negative colourCount would otherwise spin: lowestFreeSlot returns 0
    // forever and the fill condition never advances on its own.
    if (seats.size() > 64) break;
  }
  return seats;
}

BuiltField buildField(const std::vector<Human>& humans, double seed, const FieldWorld& w) {
  BuiltField out;
  // carIndex is the player's lobby car pick; each player carries the handling
  // stats resolved from it, so the engine can give every car its own accel/top
  // speed/turn/weight + collision footprint.
  for (const Human& h : humans) {
    FieldEntry e;
    e.peerIndex = h.peerIndex;
    e.name = h.name;
    e.colorIndex = h.colorIndex;
    e.carIndex = h.carIndex;
    e.skinIndex = h.skinIndex;
    e.stats = carStatsAt(w.carStats, h.carIndex);
    e.ai = false;
    out.field.push_back(std::move(e));
  }
  // cpuSeats reads only colorIndex off the humans it is handed, and the JS hands
  // it the field it has built so far — same list, same answer.
  std::vector<Human> asHumans;
  asHumans.reserve(out.field.size());
  for (const FieldEntry& f : out.field) {
    Human h;
    h.peerIndex = f.peerIndex;
    h.name = f.name;
    h.colorIndex = f.colorIndex;
    h.carIndex = f.carIndex;
    asHumans.push_back(std::move(h));
  }
  std::vector<CpuSeat> seats = cpuSeats(asHumans, w);
  Mulberry32 rng(static_cast<uint32_t>(toUint32(w.fieldSeed)));
  if (w.fieldSeed != 0) {
    // Cars and personas each come out of a SHUFFLED BAG rather than an
    // independent draw, so no bot repeats another's model or name while the
    // roster and the persona table last.
    auto shuffled = [&rng](int n) {
      std::vector<int> bag(static_cast<size_t>(n));
      for (int i = 0; i < n; i++) bag[static_cast<size_t>(i)] = i;
      for (int i = n - 1; i > 0; i--) {
        const int j = static_cast<int>(std::floor(rng.next() * (i + 1)));
        std::swap(bag[static_cast<size_t>(i)], bag[static_cast<size_t>(j)]);
      }
      return bag;
    };
    std::vector<int> cars = shuffled(w.carCount);
    const std::vector<int> personas = shuffled(static_cast<int>(w.personas.size()));
    // Nor a player's model: each player in turn swaps theirs to the bag's end,
    // past the last bot. In PLAYER order, so one who joins mid-cup changes only
    // the bot that held their model.
    auto end = cars.end();
    for (const Human& h : humans) {
      if (!h.carIndex.has) continue;
      const auto at = std::find(cars.begin(), end, static_cast<int>(h.carIndex.v));
      if (at != end) std::iter_swap(at, --end);
    }
    for (CpuSeat& s : seats) {
      if (!cars.empty()) {
        s.carIndex = cars[static_cast<size_t>(s.n) % cars.size()];
        s.stats = carStatsAt(w.carStats, OptNum::Of(s.carIndex));
      }
      if (!personas.empty()) s.persona = w.personas[static_cast<size_t>(personas[static_cast<size_t>(s.n) % personas.size()])];
    }
  }
  for (const CpuSeat& s : seats) {
    const Id id = Id::Str(w.aiPrefix + std::to_string(s.n));
    FieldEntry e;
    e.peerIndex = id;
    e.name = s.persona.name;
    e.colorIndex = s.colorIndex;
    e.carIndex = OptNum::Of(s.carIndex);
    // Draw in CPU seat order after both shuffles. The cup keeps these skins
    // even when a finish reorders the grid or a new player takes a seat.
    e.skinIndex = randomSkin(rng);
    e.stats = s.stats;
    e.ai = true;
    out.field.push_back(std::move(e));

    // Seed each bot's wander from the race seed + its NUMERIC index (s.n, not
    // the "ai-N" id string — in JS a number+string coerces to NaN>>>0 = 0, which
    // had been handing every bot the same stream): distinct per bot, fresh per
    // race. JS `(seed || 1) + n`, so a 0/NaN seed becomes 1.
    BotSpec b;
    b.peerIndex = id;
    b.caution = s.persona.caution;
    b.laneBias = s.persona.laneBias;
    b.skill = w.botSkill;
    b.mistakes = aiSeatMistakes(w.botMistakes, static_cast<int>(out.bots.size()), static_cast<int>(seats.size()));
    const double base = (seed != 0 && !std::isnan(seed)) ? seed : 1.0;
    b.seed = toUint32(base + s.n);
    out.bots.push_back(std::move(b));
    out.aiIds.push_back(id);
  }
  return out;
}

// The bench roster's names. Eight, because FIELD_SIZE is eight and a bench that
// seats every place must still name them all.
static const char* const kBenchNames[] = {
  "Mia", "Theo", "Ava", "Leo", "Zoe", "Max", "Ivy", "Sam",
};

// The skin each car wears on the bench, by carIndex (CAR_SKINS' rows): the store
// pictures and the artwork are bench races, so these are the ones on show. One big
// shape each: checks, tiger stripes and scales read as noise at that size.
static const int kBenchSkins[] = {
  1,  // Dash: Stripes
  2,  // Bolt: Voltage
  3,  // Carve: Splinter
  2,  // Rumble: Compass
  1,  // Ace: Aviator
  3,  // Skip: Sundown
  1,  // Blaze: Inferno
  0,  // Grit: Original, the star
};

std::vector<Human> benchPlayers(int n, const FieldWorld& w) {
  const int names = static_cast<int>(sizeof(kBenchNames) / sizeof(kBenchNames[0]));
  std::vector<Human> out;
  for (int i = 0; i < n; i++) {
    Human h;
    h.peerIndex = Id::Num(i);
    h.name = kBenchNames[i % names];
    h.colorIndex = i;
    // The livery's own model, exactly as an unpicked lobby seat resolves
    // (buildDemoField's rule) — so a bench shows the spread of handling a real
    // field has rather than eight of car 0.
    h.carIndex = w.carCount > 0 ? OptNum::Of(i % w.carCount) : OptNum();
    h.skinIndex = h.carIndex.has ? kBenchSkins[static_cast<size_t>(h.carIndex.v) % std::size(kBenchSkins)] : 0;
    out.push_back(std::move(h));
  }
  return out;
}

std::vector<DemoEntry> buildDemoField(const std::vector<Human>& humans, const FieldWorld& w,
                                      const std::vector<DemoEntry>& previous) {
  const size_t cpus = cpuSeats(humans, w).size();   // the race's own fill rule
  const size_t slots = std::max(static_cast<size_t>(std::max(w.fieldSize, 0)), humans.size() + cpus);
  std::vector<const Human*> seated(slots, nullptr);
  std::vector<const DemoEntry*> last(slots, nullptr);
  for (const DemoEntry& car : previous) {
    if (car.slot >= slots) continue;
    last[car.slot] = &car;
    // Wrapped seat numbers can collide. A departure must not move the
    // remaining driver back into the departing driver's car.
    if (car.player) {
      for (const Human& h : humans) if (h.peerIndex == car.peerIndex) seated[car.slot] = &h;
    }
  }
  std::vector<int> used;
  for (const Human& h : humans) {
    used.push_back(h.colorIndex);
    if (std::find(seated.begin(), seated.end(), &h) != seated.end()) continue;
    // On entry take over the car already wearing this colour. Choosing
    // another slot would also repaint a bystander. After entry the seat
    // above stays put, even when its driver picks a different colour.
    size_t at = 0;
    while (at < slots && (seated[at] || !last[at] || last[at]->colorIndex != h.colorIndex)) ++at;
    if (at == slots) {
      // No previous car in that colour (first build or capped grid).
      at = h.peerIndex.kind == Id::NUM && h.peerIndex.num >= 1
          ? static_cast<size_t>(std::fmod(h.peerIndex.num - 1, static_cast<double>(slots))) : 0;
      while (seated[at]) at = (at + 1) % slots;
    }
    seated[at] = &h;
  }
  // Keep each CPU's last colour wherever possible before dealing spares.
  // That includes a player's colour the instant they leave.
  std::vector<int> cpuColor(slots, -1);
  size_t left = cpus;
  for (size_t i = 0; i < slots && left; i++) {
    if (seated[i]) continue;
    left--;
    const int own = last[i] ? last[i]->colorIndex : static_cast<int>(i);
    const bool free = own >= 0 && own < w.colorCount && std::find(used.begin(), used.end(), own) == used.end();
    cpuColor[i] = free ? own : w.colorCount;   // colorCount: still to be dealt
    if (free) used.push_back(own);
  }
  Mulberry32 rng(static_cast<uint32_t>(toUint32(w.demoSeed)));

  std::vector<DemoEntry> field;
  for (size_t i = 0; i < slots; i++) {
    // Drawn for every slot, so who is seated never changes another car's skin.
    const int skin = randomSkin(rng);
    DemoEntry e;
    e.slot = i;
    if (const Human* h = seated[i]) {
      // A player who never picked drives the car their LIVERY maps to.
      e.carIndex = h->carIndex.has ? h->carIndex : OptNum::Of(h->colorIndex);
      e.name = h->name;
      e.colorIndex = h->colorIndex;
      e.skinIndex = h->skinIndex;
      e.player = true;
      e.peerIndex = h->peerIndex;
    } else if (cpuColor[i] >= 0) {
      e.colorIndex = cpuColor[i];
      if (e.colorIndex == w.colorCount) {
        e.colorIndex = lowestFreeSlot(used, w.colorCount);
        used.push_back(e.colorIndex);
      }
      if (last[i]) {
        e.carIndex = last[i]->carIndex;
        e.skinIndex = last[i]->skinIndex;
      } else {
        e.carIndex = OptNum::Of(w.carCount > 0 ? static_cast<int>(i) % w.carCount : 0);
        e.skinIndex = skin;
      }
    } else {
      continue;   // a bot cap left this slot empty
    }
    e.stats = carStatsAt(w.carStats, e.carIndex);
    const size_t n = field.size();
    e.id = "demo-" + std::to_string(n);
    if (!w.personas.empty()) e.persona = w.personas[n % w.personas.size()];
    if (!e.player) e.name = e.persona.name;
    field.push_back(std::move(e));
  }
  return field;
}

bool demoRotates(double shownMs, bool anySeated, bool hasPick) {
  return shownMs >= DEMO_ROTATE_MS && !anySeated && !hasPick;
}

double previewMoveWaitMs(double nowMs, double lastAskMs, double lastBuildMs) {
  const bool burst = nowMs - lastAskMs < PREVIEW_SETTLE_MS ||
                     nowMs - lastBuildMs < PREVIEW_SETTLE_MS;
  return burst ? PREVIEW_SETTLE_MS : 0;
}

PreviewStep previewCardNext(const std::vector<std::string>& card,
                            const std::string& current, double leaderLap,
                            int previewIndex) {
  PreviewStep out;
  out.index = previewIndex >= 0 ? previewIndex : 0;
  if (card.empty() || current.empty()) return out;
  int resolved = -1;
  if (previewIndex >= 0 && static_cast<size_t>(previewIndex) < card.size() &&
      card[static_cast<size_t>(previewIndex)] == current) {
    resolved = previewIndex;
  } else {
    for (size_t i = 0; i < card.size(); ++i) {
      if (card[i] == current) { resolved = static_cast<int>(i); break; }
    }
  }
  if (resolved < 0) {
    if (leaderLap >= 2.0 && card.size() >= 2) {
      out.trackId = card[0];
      out.index = 0;
    }
    return out;
  }
  out.index = resolved;
  if (leaderLap >= 2.0 && card.size() >= 2) {
    const int next = (resolved + 1) % static_cast<int>(card.size());
    out.trackId = card[static_cast<size_t>(next)];
    out.index = next;
  }
  return out;
}

std::string demoSig(const std::vector<DemoEntry>& field, const std::string& trackId) {
  std::string out = trackId + "|";
  for (size_t i = 0; i < field.size(); i++) {
    if (i) out += ",";
    out += field[i].id;
    out += ":";
    out += js_number_to_string(static_cast<double>(field[i].colorIndex));
    out += ":";
    // JS template-interpolates the raw value, so a null carIndex spells "null".
    out += field[i].carIndex.has ? js_number_to_string(field[i].carIndex.v) : "null";
    if (field[i].player) out += ":p";
    if (field[i].skinIndex > 0) out += ":s" + std::to_string(field[i].skinIndex);
  }
  return out;
}

// ---- the series behind a start ----------------------------------------------

int drawsNeeded(const std::string& mode, double randomRaces) {
  // The tour's randomRaces is its cup count (the pick walk stores it), so both
  // draw-ahead modes share one formula: everything past race 1 is a draw.
  if (mode != "random" && mode != "tour") return 0;
  if (randomRaces == 0 || std::isnan(randomRaces) || randomRaces == 1) return 0;
  return static_cast<int>(js_max(0.0, randomRaces - 1));
}

int returnDrawsNeeded(const std::string& mode) {
  return (mode == "random" || mode == "tour") ? 1 : 0;
}

SeriesForStart seriesForStart(const std::string& mode, const OptStr& cupId,
                              const std::string& trackId, double randomRaces,
                              const std::vector<Cup>& cups,
                              const std::vector<std::string>& draws) {
  SeriesForStart out;
  if (mode == "cup") {
    for (const Cup& c : cups) {
      if (cupId.has && c.id == cupId.v) {
        out.has = true;
        out.series.kind = SeriesKind::CUP;
        out.series.cupId = c.id;
        return out;
      }
    }
    return out;   // no such cup -> null, no draws used
  }
  if (mode == "tour") {
    // The World Tour: race 1 is the pick's own (first-cup) draw, the rest are
    // the walk's per-cup draws in cup order. Mechanically it IS a random card —
    // fixed track list, points, a podium — so it reuses that kind; its identity
    // rides the cupId/cupName the shells and boards show.
    out.has = true;
    out.series.kind = SeriesKind::RANDOM_CARD;
    out.series.cupId = "tour";
    out.series.cupName = "World Tour";
    out.series.tracks.push_back(trackId);
    const size_t want = static_cast<size_t>(js_max(0.0, randomRaces - 1));
    const size_t take = want < draws.size() ? want : draws.size();
    for (size_t i = 0; i < take; i++) out.series.tracks.push_back(draws[i]);
    out.drawsUsed = static_cast<int>(take);
    return out;
  }
  if (mode != "random") return out;
  // Endless: one track on the card, and a draw offered at every intermission.
  if (randomRaces == 0 || std::isnan(randomRaces)) {
    out.has = true;
    out.series.kind = SeriesKind::RANDOM_ENDLESS;
    out.series.cupId = "random";
    out.series.cupName = "Random";
    out.series.tracks.push_back(trackId);
    return out;
  }
  if (randomRaces == 1) return out;   // a single race, which the phone cannot pick
  out.has = true;
  out.series.kind = SeriesKind::RANDOM_CARD;
  out.series.cupId = "random";
  out.series.cupName = "Random";
  out.series.tracks.push_back(trackId);
  // JS slice(0, n-1): fewer draws than asked for simply yields fewer races.
  const size_t want = static_cast<size_t>(js_max(0.0, randomRaces - 1));
  const size_t take = want < draws.size() ? want : draws.size();
  for (size_t i = 0; i < take; i++) out.series.tracks.push_back(draws[i]);
  out.drawsUsed = static_cast<int>(take);
  return out;
}

// ---- start / launch ----------------------------------------------------------

StartResult startRace(const StartInput& in) {
  StartResult r;
  if (in.roomState != RoomState::LOBBY) { r.reason = StartReason::ROOM_STATE; return r; }
  if (!in.sceneReady) { r.reason = StartReason::SCENE; return r; }
  // A track must be chosen first. JS tests truthiness, so an empty string is
  // "no track" just as null is.
  if (!in.selectedTrackId.has || in.selectedTrackId.v.empty()) {
    r.reason = StartReason::NO_TRACK;
    return r;
  }
  if (in.players.empty()) { r.reason = StartReason::NO_PLAYERS; return r; }
  r.action = StartAction::LAUNCH;
  r.series = seriesForStart(in.mode, in.cupId, in.trackId, in.randomRaces, in.cups, in.draws);
  r.drawsUsed = r.series.drawsUsed;
  return r;
}

// launchRace's grid reorder — see LaunchInput::gridOrder, this rule's ONE input
// (a chained race's finish order, empty on a first race). Pure permutation:
// livery, model, persona and bot seed were all fixed by the fill above; only who
// starts where moves. Stable throughout, so ties keep the built (join) order.
static std::vector<FieldEntry> orderGrid(std::vector<FieldEntry> field,
                                         const std::vector<Id>& gridOrder) {
  std::vector<FieldEntry> ordered;
  ordered.reserve(field.size());
  std::vector<char> placed(field.size(), 0);
  for (const Id& id : gridOrder) {
    for (size_t i = 0; i < field.size(); i++) {
      if (!placed[i] && field[i].peerIndex == id) {
        placed[i] = 1;
        ordered.push_back(std::move(field[i]));
        break;
      }
    }
  }
  // The leftovers start at the back, CPU ahead of humans — which is also the
  // whole rule for a first race (empty gridOrder). Two passes over the same
  // array, partitioned by `ai`, so nothing is placed twice.
  for (int wantAi = 1; wantAi >= 0; wantAi--) {
    for (size_t i = 0; i < field.size(); i++) {
      if (placed[i] || field[i].ai != (wantAi == 1)) continue;
      placed[i] = 1;
      ordered.push_back(std::move(field[i]));
    }
  }
  return ordered;
}

LaunchResult launchRace(const LaunchInput& in) {
  LaunchResult out;
  BuiltField built = buildField(in.players, in.seed, in.world);
  // The scene roster is captured BEFORE the grid is ordered. The renderer keys
  // cars by id and reads poses off the session, so the scene never needs the
  // grid order — and a roster that is STABLE across a series is load-bearing:
  // Stage's rebuild signature and the reroster fast path are order-sensitive,
  // so a reordered roster would turn every chained start's reset-scene-cars
  // into a full rebuild of the scene prepared under the intermission board,
  // and shuffle the players' split cells by finish order.
  const std::vector<FieldEntry> sceneRoster = built.field;
  built.field = orderGrid(std::move(built.field), in.gridOrder);
  // AUTOPILOT: every player seat gains a controller, and nothing else about the
  // launch moves. Appended AFTER the grid is ordered so the persona comes off
  // the FINAL grid index, which spreads the personas across the players
  // (buildDemoField's rule, and for the same reason: a bench whose cars all
  // drive the same line measures one car over and over).
  //
  // THE WANDER SEEDS SIT PAST THE FILL'S, deliberately. The fill seeds off its
  // bot ORDINAL (`base + s.n`, 0-based) and a player off its grid index, and
  // those two spaces overlap the moment a grid is not humans-at-back — a
  // chained cup race grids on the previous finish, so a player who finished in
  // the top four lands on an index a CPU seat already used and the two then
  // drive an identical wander stream for the whole leg. `fieldSize` is the
  // width of the fill's space, so starting past it cannot collide.
  //
  // `aiIds` is deliberately untouched: these seats are participants. See
  // BotSpec::player.
  if (in.autopilotPlayers) {
    const double base = (in.seed != 0 && !std::isnan(in.seed)) ? in.seed : 1.0;
    for (size_t i = 0; i < built.field.size(); i++) {
      if (built.field[i].ai) continue;
      BotSpec b;
      b.peerIndex = built.field[i].peerIndex;
      b.player = true;
      if (!in.world.personas.empty()) {
        const Persona& persona = in.world.personas[i % in.world.personas.size()];
        b.caution = persona.caution;
        b.laneBias = persona.laneBias;
      }
      b.seed = toUint32(base + static_cast<double>(in.world.fieldSize) + static_cast<double>(i));
      built.bots.push_back(std::move(b));
    }
  }
  out.field = built.field;
  out.aiIds = built.aiIds;
  out.bots = built.bots;

  // THE ORDER BELOW IS THE CONTRACT. Read race_flow.h's header before moving a
  // single line of it.
  Effect e;

  out.effects.push_back(mk(Op::STOP_LOBBY_DEMO));   // the race owns the scene now

  e = mk(Op::SET_FIELD);                            // kept for the results screen
  e.field = built.field; e.aiIds = built.aiIds; e.bots = built.bots;
  out.effects.push_back(e);

  // first frame resends every phone's (empty) ITEM
  out.effects.push_back(mk(Op::CLEAR_ITEM_CACHE));
  e = mk(Op::SHOW_SCREEN); e.str = "race"; out.effects.push_back(e);
  out.effects.push_back(mk(Op::HIDE_RESULTS));
  e = mk(Op::SET_RACE_FLAGS);
  e.paused = false; e.autoPaused = false; e.raceEnded = false;
  out.effects.push_back(e);
  e = mk(Op::SET_PAUSE_OVERLAY); e.on = false; out.effects.push_back(e);
  // pausable from the countdown on
  e = mk(Op::SET_PAUSE_BUTTON); e.shown = true; out.effects.push_back(e);
  out.effects.push_back(mk(Op::REVEAL_CHROME));

  // (re)build scene cars. AI cars get no split-screen cell — they are opponents
  // in the shared world, not players watching the screen. The rebuild is also
  // what puts the warning cones back upright, clears last race's rubber patina
  // and restores every collected item box.
  e = mk(Op::RESET_SCENE_CARS);
  for (const FieldEntry& p : sceneRoster) {
    SceneCar c;
    c.id = p.peerIndex;
    c.colorIndex = p.colorIndex;
    c.name = p.name;
    c.cell = !p.ai;
    c.carIndex = p.carIndex;
    c.skinIndex = p.skinIndex;
    e.cars.push_back(std::move(c));
  }
  out.effects.push_back(e);

  // The seed rides the effect that consumes it (the session constructor), so
  // a shell threads nothing across ops to perform a launch.
  e = mk(Op::CREATE_SESSION);
  e.str = in.trackId; e.num = in.seed; e.forceItem = in.forceItem; e.bots = built.bots;
  out.effects.push_back(e);

  // Flip to COUNTDOWN only now that the session exists — see the header. No
  // frame or await runs between the create above and here, so this is the first
  // snapshot any phone sees for the race.
  e = mk(Op::TRANSITION); e.str = "countdown"; out.effects.push_back(e);

  // Hand the renderer and the audio this race's session. Binding the audio
  // before the countdown starts is what keeps the opening beat from getting
  // away; the lobby's attract race is never bound, which is why it is silent.
  out.effects.push_back(mk(Op::BIND_SESSION));
  // chrome at final size through the countdown, no pop-in at GO
  out.effects.push_back(mk(Op::PAINT_HUD));
  // …and the last op is the one that has to wait: see countdownReady. It rides
  // its OWN list, so the walk above stays whole.
  e = mk(Op::START_COUNTDOWN); e.num = in.countdownSeconds;
  out.countdownEffects.push_back(e);
  return out;
}

bool countdownReady(bool paused, bool sceneBuilt, bool measuring, int frames,
                    double p50Ms, double p95Ms, double sinceLaunchMs) {
  if (paused) return false;                            // outranks the backstop
  if (sinceLaunchMs >= kSceneWarmCapMs) return true;   // the backstop
  if (!sceneBuilt) return false;
  if (!measuring) return true;      // no evidence is coming; the build is all there is
  if (frames < kSceneWarmMinFrames) return false;
  if (p50Ms <= 0) return false;                        // window not folded yet
  return p95Ms <= p50Ms * kSceneWarmSpread;
}

Effects countdownTick(double n, const CupRace* cup) {
  Effects out;
  Effect e = mk(Op::SHOW_COUNTDOWN);
  e.num = n;
  e.slap = n > 0;
  e.go = n == 0;
  if (cup) {
    e.cupRace = cup->raceIndex + 1;
    e.cupRaceOf = cup->raceCount;
    e.cupRaceKey = cup->endless ? "race"
                 : e.cupRace >= cup->raceCount ? "final_race" : "race_of";
  }
  out.push_back(e);
  if (n >= 0) { e = mk(Op::BROADCAST_COUNTDOWN); e.num = n; out.push_back(e); }
  return out;
}

Effects raceStart(const std::string& trackId, bool audioReady) {
  Effects out;
  Effect e;
  // roomState=playing in the snapshot lands phones on the drive screen
  e = mk(Op::TRANSITION); e.str = "playing"; out.push_back(e);
  // The auto-pause only freezes while PLAYING, so a field that emptied during
  // the countdown has to be re-checked now that we are. DEFERRED off this stack
  // on purpose — see the header.
  e = mk(Op::REFRESH_AUTO_PAUSE); e.deferred = true; out.push_back(e);
  // Background song for the whole race: the track's own. The pick only
  // happens if the device can play it.
  if (audioReady) { e = mk(Op::START_MUSIC); e.str = trackId; out.push_back(e); }
  return out;
}

// ---- the finish --------------------------------------------------------------

Effects raceEvent(const RaceEvent& ev, bool fastForwarding, bool humansAllDone) {
  Effects out;
  if (!ev.present) return out;
  Effect e;
  if (!fastForwarding) {
    // A live car's grab always re-spins its cell roulette (incl. a box swap that
    // re-rolls the same item) — a finished car's victory-lap grab has no usable
    // slot, so no spin.
    if (ev.type == "pickup" && !ev.finished) {
      e = mk(Op::ITEM_PICKUP); e.id = ev.id; e.str = ev.item; out.push_back(e);
    }
    // The sim's reveal gate opened: the roulette lands NOW if it is still
    // spinning, because a press buffered during the reel fires on this tick.
    if (ev.type == "item_ready") {
      e = mk(Op::ITEM_READY); e.id = ev.id; out.push_back(e);
    }
  }
  if (ev.type != "finish") return out;
  // endRace sends the final board once; don't spam one per AI car.
  if (fastForwarding) return out;
  // If that finish was the last human's we are about to fast-forward to the flag
  // and endRace will send the final board — skip this intermediate push so the
  // last human jumps straight to results, with no flash of the "FINISHED" hero
  // for a race that is effectively already decided.
  if (humansAllDone) return out;
  e = mk(Op::BROADCAST_STANDINGS); e.over = false; out.push_back(e);
  return out;
}

Effects flagRace() {
  Effects out;
  Effect e;
  // The cards the flourish is FOR, painted the moment the last human is home.
  // The shells that cache a HUD row repaint it on a tick, and the last car
  // across earns its place on the same update the race is decided on — so this
  // one-shot paint is what puts the card up.
  out.push_back(mk(Op::PAINT_HUD));
  // The phones go to the board NOW rather than with the TV. Everyone holding
  // one has already crossed the line, so they are out of control and there is
  // nothing left for an early board to spoil — and the alternative is four
  // people staring at a dead steering screen through the whole flourish.
  e = mk(Op::BROADCAST_STANDINGS); e.over = true; out.push_back(e);
  // NOTHING ELSE. The race is still running: the field keeps moving, the song
  // keeps playing, the voices keep sounding, and the cars that are home drive
  // themselves (Game's victory-lap autopilot). This only arms the end.
  e = mk(Op::ARM_RESULTS); e.num = FINISH_FLOURISH_MS; out.push_back(e);
  return out;
}

Effects endRace(const EndRaceInput& in) {
  Effects out;
  Effect e;
  e = mk(Op::TRANSITION); e.str = "results"; out.push_back(e);
  // The scoring field is final. The display keeps its own frame-time view
  // through the transition, so the batched finish never moves the camera.
  // Bank the cup points FIRST — the board below must already carry this race's
  // gains, and the intermission/podium read them too.
  if (in.hasSeries) out.push_back(mk(Op::APPLY_RACE_POINTS));
  // A finished series banks the couch's star record — AFTER the points, so the
  // standings the executor reads are final.
  if (in.hasSeries && in.seriesFinished) out.push_back(mk(Op::PERSIST_PROGRESSION));
  // The rows moved during the flourish. Paint the final places.
  out.push_back(mk(Op::PAINT_HUD));
  e = mk(Op::SET_RACE_FLAGS);
  e.paused = false; e.autoPaused = false; e.raceEnded = true;
  out.push_back(e);
  // The field coasts silently.
  out.push_back(mk(Op::STOP_VOICES));
  // The song has played the flourish out; the board is where the race stops
  // being the thing on screen, so it is where the race's music stops.
  out.push_back(mk(Op::STOP_MUSIC));
  e = mk(Op::SET_PAUSE_OVERLAY); e.on = false; out.push_back(e);   // results aren't pausable
  e = mk(Op::SET_PAUSE_BUTTON); e.shown = false; out.push_back(e);
  out.push_back(mk(Op::HOLD_CHROME));
  // The phones already have this board (flagRace) — republish, because the
  // flourish raced on and the places behind the humans are only settled now.
  e = mk(Op::BROADCAST_STANDINGS); e.over = true; out.push_back(e);
  out.push_back(mk(Op::SHOW_RESULTS));
  // The host ends the results screen with "New game", and nothing here overrides
  // that on a clock: an ABANDONED podium is recovered by RoomFlow::graceTick's
  // RESULTS arm, which fires on the room being empty rather than on a timer.
  // Mid-cup, though, this results screen is an INTERMISSION — arm the
  // auto-advance into the next race (the host can jump it early).
  if (in.hasSeries && !in.seriesFinished) {
    e = mk(Op::ARM_INTERMISSION);
    e.num = in.intermissionMs;
    e.deadline = in.nowMs + in.intermissionMs;
    out.push_back(e);
  }
  return out;
}

// ---- the cup chain -----------------------------------------------------------

AdvanceResult advanceSeriesRace(const AdvanceInput& in) {
  AdvanceResult r;
  if (in.roomState != RoomState::RESULTS || !in.hasSeries || in.seriesFinished ||
      !in.sceneReady) {
    return r;   // NONE, no effects
  }
  // An empty roster goes back to the lobby. A roster whose seats are all
  // DROPPED still advances: the seats are reserved for the cup, and the
  // abandoned-room grace is the one rule that decides how long a room with no
  // racer connected waits.
  if (in.players.empty()) { r.action = AdvanceAction::RETURN_TO_LOBBY; return r; }
  r.action = AdvanceAction::ADVANCE;
  r.effects.push_back(mk(Op::CLEAR_INTERMISSION));
  r.effects.push_back(mk(Op::SERIES_ADVANCE));
  // publishes + selects (track/totalLaps swap). Outside the lobby the select
  // only re-aims the shell's track, and nothing places it here: the launch that
  // follows builds it at reset-scene-cars, with the new field. Placing it here
  // too built every chained start's scene twice, the first with the old field.
  r.effects.push_back(mk(Op::SET_TRACK_FROM_SERIES));
  return r;
}

OptStr prepareNext(const PrepareInput& in) {
  if (in.roomState != RoomState::RESULTS || in.seriesFinished || in.nextTrackId.empty() ||
      in.nextTrackId == in.sceneTrackId || !in.sceneBuilt) {
    return OptStr();
  }
  return OptStr::Of(in.nextTrackId);
}

// ---- the way out -------------------------------------------------------------

ReturnResult returnToLobby(const ReturnInput& in) {
  ReturnResult r;
  if (in.roomState == RoomState::LOBBY) return r;   // NONE
  r.action = ReturnAction::RETURN;

  // Re-aim the pick for the next lobby: random (and the tour, whose draw the
  // walk restricts to the first cup) re-rolls every visit, a cup rewinds to its
  // race 1 (a quit or finished cup left trackId mid-cup, and the next Start
  // races a fresh series from the top).
  if (in.mode == "random" || in.mode == "tour") {
    if (!in.draws.empty()) { r.trackSwap = OptStr::Of(in.draws[0]); r.drawsUsed = 1; }
  } else if (in.mode == "cup") {
    for (const Cup& c : in.cups) {
      if (in.cupId.has && c.id == in.cupId.v) {
        if (!c.tracks.empty() && (!in.trackId.has || in.trackId.v != c.tracks[0])) {
          r.trackSwap = OptStr::Of(c.tracks[0]);
        }
        break;
      }
    }
  }

  Effect e;
  // every exit route cancels a running cup (quit, abandon, empty room)
  r.effects.push_back(mk(Op::CLEAR_SERIES));
  r.effects.push_back(mk(Op::CLEAR_INTERMISSION));
  if (r.trackSwap.has) { e = mk(Op::SET_TRACK); e.str = r.trackSwap.v; r.effects.push_back(e); }
  // Tear the session down BEFORE the flow flips to LOBBY — see the header.
  r.effects.push_back(mk(Op::DISPOSE_SESSION));
  e = mk(Op::TRANSITION); e.str = "lobby"; r.effects.push_back(e);
  // Reachable straight from a live race (controller RETURN_TO_LOBBY, solo's R
  // key) — kill any state voices or a boost wind would drone on in the lobby.
  r.effects.push_back(mk(Op::STOP_VOICES));
  r.effects.push_back(mk(Op::STOP_MUSIC));
  e = mk(Op::SET_RACE_FLAGS);
  e.paused = false; e.autoPaused = false; e.raceEnded = false;
  r.effects.push_back(e);
  e = mk(Op::SET_PAUSE_OVERLAY); e.on = false; r.effects.push_back(e);
  e = mk(Op::SET_PAUSE_BUTTON); e.shown = false; r.effects.push_back(e);
  r.effects.push_back(mk(Op::HOLD_CHROME));
  r.effects.push_back(mk(Op::CLEAR_FIELD));
  // controllers return to the lobby off the snapshot (roomState=lobby)
  e = mk(Op::SHOW_SCREEN); e.str = "lobby"; r.effects.push_back(e);
  // Crossfade from the last race frame back to the attract demo: drop the
  // race cars + restart the demo under cover so the reset doesn't pop.
  e = mk(Op::FADE_TO_LOBBY); e.placeTrack = r.trackSwap.has; r.effects.push_back(e);
  return r;
}

const char* key(PauseAction a) {
  switch (a) {
    case PauseAction::PAUSE: return "pause";
    case PauseAction::RESUME: return "resume";
    case PauseAction::NONE: break;
  }
  return "none";
}

PauseResult pauseRace(const PauseInput& in) {
  PauseResult r;
  if (!ui::canPause(in.hasSession, in.paused, in.roomState)) return r;
  r.action = PauseAction::PAUSE;
  Effect e = mk(Op::SET_RACE_FLAGS);
  e.paused = true; e.autoPaused = in.autoPaused; e.raceEnded = in.raceEnded;
  r.effects.push_back(e);
  r.effects.push_back(mk(Op::SYNC_FROZEN));
  r.effects.push_back(mk(Op::SYNC_STATE));
  e = mk(Op::SET_PAUSE_OVERLAY); e.on = true; r.effects.push_back(e);
  // the overlay is a mouse target — cursor + buttons stay put while it's up
  r.effects.push_back(mk(Op::HOLD_CHROME));
  return r;
}

PauseResult resumeRace(const PauseInput& in) {
  PauseResult r;
  if (!ui::canResume(in.hasSession, in.paused)) return r;
  r.action = PauseAction::RESUME;
  Effect e = mk(Op::SET_RACE_FLAGS);
  e.paused = false; e.autoPaused = in.autoPaused; e.raceEnded = in.raceEnded;
  r.effects.push_back(e);
  r.effects.push_back(mk(Op::SYNC_FROZEN));
  r.effects.push_back(mk(Op::SYNC_STATE));
  e = mk(Op::SET_PAUSE_OVERLAY); e.on = false; r.effects.push_back(e);
  // racing again — re-arm the chrome fade
  r.effects.push_back(mk(Op::REVEAL_CHROME));
  return r;
}

Effects endParty() {
  Effects out;
  // The room closes FIRST — phones bail to their party-over overlay before the
  // pick vanishes under them — and the screen flips only once the lobby is
  // re-dressed; the backdrop fades last, over the final state. The shell's own
  // returnToLobby() runs BEFORE this list (it owns the race teardown and the
  // draw protocol); from the lobby that call is a no-op.
  out.push_back(mk(Op::CLOSE_ROOM));
  out.push_back(mk(Op::CLEAR_PICK));
  out.push_back(mk(Op::RENDER_LOBBY_PICK));
  out.push_back(mk(Op::REFRESH_LOBBY_DEMO));
  Effect e = mk(Op::SHOW_SCREEN); e.str = "welcome"; out.push_back(e);
  out.push_back(mk(Op::UPDATE_BACKDROP));
  return out;
}

// ---- the roster-driven repairs ----------------------------------------------

Effects forfeitCar(bool removed, const Id& peerIndex) {
  Effects out;
  if (!removed) return out;
  Effect e;
  e = mk(Op::REMOVE_SCENE_CAR); e.id = peerIndex; out.push_back(e);
  // its id leaves the loop — no zero-level update will come
  e = mk(Op::STOP_CAR_AUDIO); e.id = peerIndex; out.push_back(e);
  // inRace(peerIndex) just flipped false with no roster event — republish
  out.push_back(mk(Op::SYNC_STATE));
  return out;
}

Effects rekeyCarPlayer(bool hasSeries, bool rekeyed, const Id& oldId, const Id& newId) {
  Effects out;
  Effect e;
  // banked cup points follow the player, car or no car
  if (hasSeries) { e = mk(Op::SERIES_REKEY); e.id = oldId; e.id2 = newId; out.push_back(e); }
  if (!rekeyed) return out;
  e = mk(Op::REKEY_SCENE_CAR); e.id = oldId; e.id2 = newId; out.push_back(e);
  // the loop re-creates voices under newId next frame
  e = mk(Op::STOP_CAR_AUDIO); e.id = oldId; out.push_back(e);
  e = mk(Op::REKEY_FIELD); e.id = oldId; e.id2 = newId; out.push_back(e);
  return out;
}

Effects autoPauseEffects(const AutoPauseDecision& d) {
  Effects out;
  if (!d.present || d.action == "none") return out;
  if (d.action == "return-to-lobby") { out.push_back(mk(Op::RETURN_TO_LOBBY)); return out; }
  Effect e = mk(Op::SET_AUTO_PAUSED);
  e.on = d.autoPaused;
  out.push_back(e);
  out.push_back(mk(Op::SYNC_FROZEN));
  return out;
}

}  // namespace race
}  // namespace rt
}  // namespace ttp
