#include "ttp/map_dots.h"

#include <algorithm>
#include <cmath>
#include <limits>

#include "generated/track_maps.h"
#include "ttp/jsmath.h"

namespace ttp {
namespace rt {

namespace {

// What leaving the branch a dot is on costs against a nearer point of another
// one: this much per squared unit of route between them, up to the cap, which a
// genuine respawn still beats.
constexpr double BRANCH_COST = 0.004, BRANCH_COST_MAX = 64;
constexpr int SPREAD_PASSES = 4;
// A step of more than this share of the lap is a respawn, not driving.
constexpr double CUT_SHARE = 1.0 / 8;

constexpr double NONE = std::numeric_limits<double>::quiet_NaN();

}  // namespace

MapDots::MapDots(const std::string& trackId) {
  const TrackMapDef* m = find_track_map(trackId);
  if (!m) return;
  const schematic::Schematic map = schematic::baked(*m);
  proj_ = map.proj;
  const std::vector<schematic::Point> pts = schematic::points_of(map.d);
  for (size_t i = 0; i < pts.size(); i++) {
    const schematic::Point& next = pts[(i + 1) % pts.size()];
    route_.push_back({pts[i].x, pts[i].y, length_});
    length_ += std::hypot(next.x - pts[i].x, next.y - pts[i].y);
  }
}

// The signed short way round.
double MapDots::lapStep(double delta) const {
  return delta - length_ * js_round(delta / length_);
}

double MapDots::onRoute(double x, double y, const double* previous) const {
  double best = std::numeric_limits<double>::infinity(), along = 0;
  for (const Sample& s : route_) {
    const double dx = s.x - x, dy = s.y - y;
    const double step = previous ? lapStep(s.distance - *previous) : 0;
    const double score = dx * dx + dy * dy + std::min(BRANCH_COST_MAX, step * step * BRANCH_COST);
    if (score >= best) continue;
    best = score;
    along = previous ? *previous + step : s.distance;
  }
  return along;
}

void MapDots::pointAt(double along, double& x, double& y) const {
  const double d = along - length_ * std::floor(along / length_);
  // The last sample at or before d; the first stands at 0, so there is one.
  const auto after = std::upper_bound(route_.begin(), route_.end(), d,
                                      [](double v, const Sample& s) { return v < s.distance; });
  const Sample& a = *(after - 1);
  const Sample& b = after == route_.end() ? route_.front() : *after;
  const double span = (after == route_.end() ? length_ : b.distance) - a.distance;
  const double t = span > 0 ? (d - a.distance) / span : 0;
  x = a.x + (b.x - a.x) * t;
  y = a.y + (b.y - a.y) * t;
}

std::vector<MapDot> MapDots::step(const std::vector<MapCar>& cars) {
  std::vector<MapDot> dots;
  if (length_ <= 0) return dots;
  std::vector<double> at(cars.size(), NONE);  // the true samples, which the spread leaves alone
  for (size_t i = 0; i < cars.size(); i++) {
    const MapCar& c = cars[i];
    if ((size_t) c.slot >= along_.size()) along_.resize((size_t) c.slot + 1, NONE);
    double& last = along_[(size_t) c.slot];
    MapDot d;
    d.slot = c.slot;
    d.shown = c.live;
    if (c.live) {
      const bool had = !std::isnan(last);
      at[i] = onRoute(proj_.offX + (c.x - proj_.minX) * proj_.scale,
                      proj_.offZ + (c.z - proj_.minZ) * proj_.scale, had ? &last : nullptr);
      d.cut = !had || std::fabs(at[i] - last) > length_ * CUT_SHARE;
      d.along = at[i];
    }
    last = at[i];
    dots.push_back(d);
  }
  for (int pass = 0; pass < SPREAD_PASSES; pass++) {
    for (size_t i = 0; i < dots.size(); i++) {
      if (!dots[i].shown) continue;
      for (size_t j = 0; j < i; j++) {
        if (!dots[j].shown) continue;
        // Who is ahead comes off the true samples, so moving one pair cannot
        // re-order a third driver.
        const double step = lapStep(at[i] - at[j]);
        if (std::fabs(step) >= 2 * MAP_DOT_GAP) continue;
        const int ahead = cars[j].place - cars[i].place;
        const double dir = step != 0 ? js_sign(step) : ahead < 0 ? -1 : 1;
        const double spacing = dir * lapStep(dots[i].along - dots[j].along);
        if (spacing >= MAP_DOT_GAP) continue;
        const double push = (MAP_DOT_GAP - spacing) * dir * 0.5;
        dots[i].along += push;
        dots[j].along -= push;
      }
    }
  }
  for (MapDot& d : dots)
    if (d.shown) pointAt(d.along, d.x, d.y);
  return dots;
}

}  // namespace rt
}  // namespace ttp
