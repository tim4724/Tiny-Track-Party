#include "ttp/preview.h"

#include <algorithm>

#include "ttp/grand_prix.h"

namespace ttp {
namespace rt {
namespace preview {

namespace {

// Banked cup points per row COMING INTO each race of a cup, by race index.
//
// RACE 1 IS ALL ZEROS, because that is what a first race is: nobody has scored,
// so the standings after it ARE the finishing order. From race 2 the gaps are
// ONES, on purpose: the race pays POINTS_BY_RANK down the finishing order, so a
// row one point behind a row that scores three fewer overtakes it part way
// through the count — which is the whole thing the standings phase exists to
// show.
constexpr int BANKED_BY_RACE[4][8] = {
  {0, 0, 0, 0, 0, 0, 0, 0},
  {12, 13, 20, 9, 4, 5, 1, 0},
  {26, 27, 32, 21, 12, 13, 5, 2},
  {40, 41, 48, 33, 20, 21, 9, 4},
};

// As long as a phone can send (protocol.h NAME_MAX_UNITS).
constexpr const char* LONG_NAMES[6] = {"Maximiliane-Rose", "Wilhelmina Weber", "Bartholomew Finn",
                                       "Alessandro Conti", "Persephone Wolff", "Montgomery-James"};

Value rowBase(const Racer& r) {
  Value v = Value::Obj();
  v.set("playerId", r.id.toValue());
  v.set("name", Value::Str(r.name));
  v.set("colorIndex", Value::Num(r.colorIndex));
  return v;
}

}  // namespace

progression::Record progressRecord(const std::vector<std::string>& cupIds) {
  progression::Record r;
  if (cupIds.size() > 0) r.bests.push_back({cupIds[0], 1});
  if (cupIds.size() > 1) r.bests.push_back({cupIds[1], 2});
  return r;
}

bool parseKind(const std::string& s, Kind* out) {
  if (s == "results") *out = Kind::Results;
  else if (s == "intermission") *out = Kind::Intermission;
  else if (s == "podium") *out = Kind::Podium;
  else if (s == "results-dnf") *out = Kind::ResultsDnf;
  else if (s == "intermission-joiner") *out = Kind::IntermissionJoiner;
  else if (s == "intermission-endless") *out = Kind::IntermissionEndless;
  else if (s == "podium-crowded") *out = Kind::PodiumCrowded;
  else return false;
  return true;
}

Value board(Kind kind, const std::vector<Racer>& field, const std::vector<Racer>& joiners, const CupRef& cup,
            double autoAdvanceMs, int raceIndex) {
  const bool podium = kind == Kind::Podium || kind == Kind::PodiumCrowded;
  const bool isCup = kind != Kind::Results && kind != Kind::ResultsDnf;
  const bool endless = kind == Kind::IntermissionEndless;
  const size_t dnf = kind == Kind::ResultsDnf || kind == Kind::IntermissionJoiner ? 2 : 0;
  const size_t late = kind == Kind::PodiumCrowded ? 2 : !isCup || kind == Kind::IntermissionJoiner;

  // Players finish first, then the CPU fill; each keeps its grid order within.
  std::vector<Racer> roster;
  for (const Racer& r : field) if (!r.ai) roster.push_back(r);
  const size_t players = roster.size();
  for (const Racer& r : field) if (r.ai) roster.push_back(r);
  std::vector<Racer> under(joiners.begin(), joiners.begin() + std::min(late, joiners.size()));
  if (kind == Kind::IntermissionJoiner && players) roster[0].name = LONG_NAMES[0];
  if (kind == Kind::PodiumCrowded) {
    size_t n = 0;
    for (size_t i = 0; i < players; i++) roster[i].name = LONG_NAMES[n++ % 6];
    for (Racer& r : under) r.name = LONG_NAMES[n++ % 6];
  }

  struct Row { Value v; int points = 0; };
  std::vector<Row> rows;
  const int raceCount = (int) cup.tracks.size();
  const int raceIdx = raceIndex >= 0 ? std::min(raceIndex, std::max(0, raceCount - 1))
                     : podium ? std::max(0, raceCount - 1) : 1;
  const int banked = std::min(raceIdx, 3);
  for (size_t i = 0; i < roster.size(); i++) {
    const bool finished = i + dnf < roster.size();
    Row row{rowBase(roster[i])};
    row.v.set("ai", Value::Bool(roster[i].ai));
    row.v.set("finished", Value::Bool(finished));
    row.v.set("time", finished ? Value::Num(FINISH_TIMES[i % 8]) : Value::Null());
    // What carries the FINISHING order through the cup re-sort below.
    row.v.set("racePlace", Value::Num((double) i + 1));
    if (isCup) {
      const int gained = finished && i < (size_t) POINTS_RANKS ? POINTS_BY_RANK[i] : 0;
      row.points = BANKED_BY_RACE[banked][i % 8] + gained;
      row.v.set("gained", Value::Num(gained));
      row.v.set("points", Value::Num(row.points));
    }
    rows.push_back(std::move(row));
  }
  if (isCup) {
    std::stable_sort(rows.begin(), rows.end(),
                     [](const Row& a, const Row& b) { return a.points > b.points; });
  }

  Value order = Value::Arr();
  for (Row& r : rows) order.push(std::move(r.v));
  for (const Racer& r : under) {
    Value j = rowBase(r);
    j.set("joining", Value::Bool(true));
    order.push(std::move(j));
  }

  Value out = Value::Obj();
  out.set("over", Value::Bool(true));
  const Value* first = order.arr.empty() ? nullptr : order.arr[0].find("playerId");
  out.set("hostPeerIndex", first ? *first : Value::Null());
  out.set("order", std::move(order));
  if (isCup) {
    Value s = Value::Obj();
    // An endless run wears the random series' own name (race_flow.cc).
    s.set("cupId", Value::Str(endless ? "random" : cup.id));
    s.set("cupName", Value::Str(endless ? "Random" : cup.name));
    s.set("endless", Value::Bool(endless));
    s.set("raceIndex", Value::Num(raceIdx));
    s.set("raceCount", endless ? Value::Null() : Value::Num(raceCount));
    const bool hasNext = raceIdx + 1 < raceCount;
    s.set("nextTrackId", hasNext ? Value::Str(cup.tracks[raceIdx + 1]) : Value::Null());
    const bool hasName = hasNext && (size_t) raceIdx + 1 < cup.trackNames.size();
    s.set("nextTrackName", hasName ? Value::Str(cup.trackNames[raceIdx + 1]) : Value::Null());
    s.set("final", Value::Bool(podium));
    s.set("autoAdvanceMs", Value::Num(autoAdvanceMs));
    out.set("series", std::move(s));
  }
  return out;
}

}  // namespace preview
}  // namespace rt
}  // namespace ttp
