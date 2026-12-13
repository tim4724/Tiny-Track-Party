// Centerline — a closed polyline
// of oriented frames (pos, tangent, up, lateral) with cumulative arclength,
// interpolated with a non-uniform Catmull-Rom spline. The sampler mirrors the
// JS operation order and the 1e-6 guards on segment spans for bit-exact replay.
// See docs/native-port/fp-profile.md.
#pragma once

#include <cstddef>
#include <limits>
#include <vector>

#include "ttp/vec3.h"

namespace ttp {

struct Frame {
  Vec3 pos, tangent, up, lateral;
  double width = 0.0;
  // The strip on each side (L: -lateral, R: +lateral), inside `width`, which
  // runs kerb to kerb about `pos`; the asphalt's centre stands asphaltMid().
  double sandL = 0.0, sandR = 0.0;
  double asphaltHalf() const { return width / 2 - (sandL + sandR) / 2; }  // the drivable asphalt's half-width
  double asphaltMid() const { return (sandL - sandR) / 2; }
  double sandOn(double lat) const { return lat < 0 ? sandL : sandR; }    // the strip on lat's side
};

struct Sample {
  Vec3 pos, tangent, up, lateral;
  double width = 0.0;
  double sandL = 0.0, sandR = 0.0;
  double s = 0.0;
};

struct ProjectResult {
  double s;
  double lat;
  Frame frame;
};

class Centerline {
 public:
  Centerline(std::vector<Sample> samples, double length);

  // Interpolated frame at arclength s (a fresh frame the caller owns).
  Frame sampleAt(double s) const;

  // AI bend probes need just these two axes of the same interpolated frame.
  struct Direction { Vec3 tangent, up; };
  Direction directionAt(double s) const;

  // Project a world point onto the centreline near arclength sHint. Returns the
  // foot's accumulated (NOT wrapped) arclength, the signed lateral offset, and
  // the frame there. Pass sampleAt(sHint) if the caller already has it.
  ProjectResult projectNear(const Vec3& point, double sHint,
                            double maxStep = std::numeric_limits<double>::infinity(),
                            const Frame* initial = nullptr) const;

  // Drivable width at arclength s.
  double widthAt(double s) const;

  const std::vector<Sample>& samples() const { return samples_; }
  double length() const { return length_; }
  bool hasInversion() const { return hasInversion_; }

 private:
  struct Segment { double h; Vec3 mB, mC; };
  struct Span {
    const Sample& b;
    const Sample& c;
    const Segment& segment;
    double u;
    Direction direction() const;
  };
  int seg(double s) const;
  Span spanAt(double s) const;

  std::vector<Sample> samples_;
  std::vector<Segment> segments_;
  double length_;
  bool hasInversion_ = false;

  // Where seg() landed last time. A HINT, never an answer: seg validates it and
  // falls back to the full binary search, so the value it returns does not
  // depend on it and a stale or wrong hint costs a branch, not a bug. That is
  // what makes it safe to carry across calls and across races — and it is why it
  // may be `mutable` under a const seg(). See seg() for why it pays.
  mutable int lastSeg_ = 0;
};

}  // namespace ttp
