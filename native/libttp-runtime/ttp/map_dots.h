// map_dots — where each driver's dot goes on the three-player minimap.
//
// A port of the dot pass in public/display/racePanels.js, which is still the
// web's: tests/fixtures/map-dots-corpus.jsonl is recorded off that file and the
// `map_dots` ctest replays it, so the two cannot drift apart silently.
//
// A dot sits ON the road's line, not where its car is across the road, and a
// pack spreads along that line, never across it. Where the route crosses itself
// the nearest point is ambiguous, so a dot remembers how far round it was and
// prefers the branch it is on.
#pragma once

#include <string>
#include <vector>

#include "ttp/schematic.h"

namespace ttp {
namespace rt {

// A dot's radius in the map's 256-unit box, and how far apart two dots are kept
// along the route.
inline constexpr double MAP_DOT_RADIUS = 9;
inline constexpr double MAP_DOT_GAP = MAP_DOT_RADIUS * 1.65;

// One driver as the map sees them: the roster slot, the world position, the race
// position that settles who goes ahead when two cars are level.
struct MapCar {
  int slot = 0;
  bool live = false;  // false = no such car right now; the rest is unread
  double x = 0, z = 0;
  int place = 0;
};

struct MapDot {
  int slot = 0;
  bool shown = false;
  // Not a step from the last tick's place but a jump: the first sample, or a
  // respawn. A shell that tweens must not draw the way between.
  bool cut = false;
  double along = 0;  // distance round the route, map units, running on past a lap
  double x = 0, y = 0;
};

class MapDots {
 public:
  MapDots() = default;
  // The built track's map. A track with no baked map (a dev track) has no dots.
  explicit MapDots(const std::string& trackId);

  // One HUD tick, a dot per car in the order given. Empty without a map.
  std::vector<MapDot> step(const std::vector<MapCar>& cars);
  // A new field: every dot's next sample is its first.
  void forget() { along_.clear(); }

  double length() const { return length_; }

 private:
  struct Sample { double x, y, distance; };
  double lapStep(double delta) const;
  double onRoute(double x, double y, const double* previous) const;
  void pointAt(double along, double& x, double& y) const;

  schematic::Projection proj_;
  std::vector<Sample> route_;
  double length_ = 0;                // the closed loop, back to the first point
  std::vector<double> along_;        // per slot, the last sample; NaN = none
};

}  // namespace rt
}  // namespace ttp
