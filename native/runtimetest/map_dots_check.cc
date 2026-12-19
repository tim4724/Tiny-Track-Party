// map_dots_check — replays tests/fixtures/map-dots-corpus.jsonl against
// ttp/map_dots.h.
//
// JS-RECORDED evidence off the live web pass (scripts/gen-map-dots-corpus.mjs
// says what a line holds), so a disagreement means the two minimaps differ: a
// deliberate change starts in public/display/racePanels.js, and map_dots.cc
// follows the re-generated corpus. Compared to a tolerance, for the generator's
// reason: the route's length is a sum of hypots.
#include <cmath>
#include <cstdio>
#include <fstream>
#include <string>
#include <vector>

#include "corpus_diff.h"
#include "ttp/json_read.h"
#include "ttp/map_dots.h"
#include "ttp/schematic.h"
#include "generated/track_maps.h"

using namespace ttp;

namespace {

constexpr double EPS = 1e-6;  // map units

int cases = 0, failed = 0;

void check(bool ok, const std::string& what) {
  cases++;
  if (ok) return;
  if (failed++ < 20) std::fprintf(stderr, "FAIL %s\n", what.c_str());
}

// How far (x, y) is from the route's line.
double offRoute(const std::vector<schematic::Point>& pts, double x, double y) {
  double best = 1e9;
  for (size_t i = 0; i < pts.size(); i++) {
    const schematic::Point &a = pts[i], &b = pts[(i + 1) % pts.size()];
    const double dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
    const double t = l2 > 0 ? std::min(1.0, std::max(0.0, ((x - a.x) * dx + (y - a.y) * dy) / l2)) : 0;
    best = std::min(best, std::hypot(a.x + dx * t - x, a.y + dy * t - y));
  }
  return best;
}

}  // namespace

int main(int argc, char** argv) {
  std::ifstream in(argc > 1 ? argv[1] : "tests/fixtures/map-dots-corpus.jsonl");
  if (!in) { std::fprintf(stderr, "cannot open the map-dots corpus\n"); return 2; }

  rt::MapDots dots;
  std::vector<schematic::Point> route;
  int steps = 0, cuts = 0, hidden = 0;
  std::string line, track;
  while (std::getline(in, line)) {
    Value v;
    std::string err;
    if (!corpus::read_line(line, v, &err)) { std::fprintf(stderr, "parse: %s\n", err.c_str()); return 2; }
    const std::string op = json::str_field(v, "op");
    if (op == "track") {
      track = json::str_field(v, "id");
      dots = rt::MapDots(track);
      route = schematic::points_of(schematic::baked(*find_track_map(track)).d);
      continue;
    }
    if (op != "step") continue;
    steps++;
    std::vector<rt::MapCar> cars;
    for (const Value& c : json::arr_field(v, "cars").arr) {
      rt::MapCar m;
      m.slot = (int) cars.size() + 2;  // any slot: a cell's car is not slot 0 in a race
      m.live = c.find("x") != nullptr;
      m.x = json::num_field(c, "x");
      m.z = json::num_field(c, "z");
      m.place = (int) json::num_field(c, "place");
      cars.push_back(m);
    }
    const std::vector<rt::MapDot> got = dots.step(cars);
    const Value want = json::arr_field(v, "dots");
    const std::string at = track + " step " + std::to_string(steps);
    check(got.size() == want.arr.size(), at + ": a dot per car");
    for (size_t i = 0; i < got.size() && i < want.arr.size(); i++) {
      const std::string who = at + " dot " + std::to_string(i);
      const Value& w = want.arr[i];
      check(got[i].slot == cars[i].slot, who + ": its slot");
      check(got[i].shown == (w.type == Value::OBJ), who + ": shown or not");
      if (w.type != Value::OBJ) { hidden++; continue; }
      const double along = json::num_field(w, "at") / 100 * dots.length();
      check(std::fabs(got[i].along - along) < EPS,
            who + ": along " + std::to_string(got[i].along) + ", want " + std::to_string(along));
      check(got[i].cut == json::truthy(w.find("cut")), who + ": cut or not");
      check(offRoute(route, got[i].x, got[i].y) < EPS, who + ": on the road's line");
      cuts += got[i].cut;
    }
  }
  check(steps > 0 && cuts > 3 && hidden > 0, "the corpus drives, cuts and loses a car");

  // What the corpus cannot say. The point IS at that distance round the line:
  // a quarter lap on from the start is a quarter of the way.
  rt::MapDots tide("tidepool");
  rt::MapCar car;
  car.live = true;
  const TrackMapDef* m = find_track_map("tidepool");
  car.x = (m->startX - m->offX) / m->scale + m->minX;
  car.z = (m->startY - m->offZ) / m->scale + m->minZ;
  std::vector<rt::MapDot> one = tide.step({car});
  check(one.size() == 1 && one[0].cut && std::hypot(one[0].x - m->startX, one[0].y - m->startY) < EPS,
        "a car on the start line has its dot there");
  check(!tide.step({car})[0].cut, "a car that stands still is not a cut");
  tide.forget();
  check(tide.step({car})[0].cut, "a new field starts over");
  check(rt::MapDots("gym").step({car}).empty(), "a track with no map has no dots");

  std::printf("map dots: %d/%d checks passed (%d steps)\n", cases - failed, cases, steps);
  return failed ? 1 : 0;
}
