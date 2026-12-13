#include "ttp/centerline.h"

#include <cmath>

namespace ttp {

// (x) || 1e-6 : JS logical-OR falls through to 1e-6 when x is falsy, i.e. +0 OR
// -0 (and NaN, which never occurs on the sim path). `d != 0.0` is false for both
// signed zeros, so it reproduces the guard. Centerline.js:75,79,80.
static inline double or_eps(double d) { return d != 0.0 ? d : 1e-6; }

Centerline::Centerline(std::vector<Sample> samples, double length)
    : samples_(std::move(samples)), length_(length) {
  // The four-point stencil depends only on the segment. Unwrap it once,
  // keeping the exact finite-difference tangents of the non-uniform spline.
  const int n = (int)samples_.size();
  segments_.reserve(n);
  for (int i = 0; i < n; i++) {
    const Sample& a = samples_[(i + n - 1) % n];
    const Sample& b = samples_[i];
    if (b.up.y < 0) hasInversion_ = true;
    const Sample& c = samples_[(i + 1) % n];
    const Sample& d = samples_[(i + 2) % n];
    double sA = a.s, sC = c.s, sD = d.s;
    while (sA > b.s) sA -= length_;
    while (sC < b.s) sC += length_;
    while (sD < sC) sD += length_;
    const double h = or_eps(sC - b.s);
    segments_.push_back({h, c.pos.clone().sub(a.pos).multiplyScalar(h / or_eps(sC - sA)),
                            d.pos.clone().sub(b.pos).multiplyScalar(h / or_eps(sD - b.s))});
  }
}

// Largest index i with samples[i].s <= s (capped at n-1, the wrap segment).
//
// THE ANSWER IS THE BINARY SEARCH'S, always — the walk in front of it is a pure
// short-circuit and returns only when it has PROVEN the same index (a[i].s <= s
// and either i is the last segment or a[i+1].s > s, which is the definition).
// So this is bit-exact by construction, not by measurement, and no fixture can
// tell the two spellings apart.
//
// It pays because callers arrive in order. A car advances a few centimetres per
// tick along a centreline sampled every ~0.5 units, so consecutive lookups land
// in the same segment or the next one or two; the search meanwhile is ~10 levels
// of dependent loads. Most probes in the AI's braking scan land within
// a few segments of the previous one.
//
// Four steps and no more: past that the walk is losing to the search, which is
// what a fresh lookup after a teleport, a respawn or a new car gets.
int Centerline::seg(double s) const {
  const auto& a = samples_;
  const int n = (int)a.size();
  for (int i = lastSeg_, step = 0; step < 4 && i >= 0 && i < n; step++, i++) {
    if (a[i].s <= s && (i == n - 1 || a[i + 1].s > s)) { lastSeg_ = i; return i; }
    if (a[i].s > s) break;     // hint is ahead of s: walking forward cannot help
  }
  int lo = 0, hi = n - 1, i = 0;
  while (lo <= hi) {
    int mid = (lo + hi) >> 1;
    if (a[mid].s <= s) { i = mid; lo = mid + 1; } else hi = mid - 1;
  }
  lastSeg_ = i;
  return i;
}

Centerline::Span Centerline::spanAt(double s) const {
  s = std::fmod(std::fmod(s, length_) + length_, length_);
  const int i = seg(s);
  const int next = i + 1 == (int)samples_.size() ? 0 : i + 1;
  return {samples_[i], samples_[next], segments_[i], (s - samples_[i].s) / segments_[i].h};
}

Centerline::Direction Centerline::Span::direction() const {
  const double u2 = u * u;
  const double g00 = 6 * u2 - 6 * u, g10 = 3 * u2 - 4 * u + 1;
  const double g01 = -6 * u2 + 6 * u, g11 = 3 * u2 - 2 * u;
  Direction out;
  out.tangent.copy(b.pos).multiplyScalar(g00)
      .addScaledVector(segment.mB, g10).addScaledVector(c.pos, g01).addScaledVector(segment.mC, g11).normalize();
  out.up.copy(b.up).lerp(c.up, u).normalize();
  return out;
}

Centerline::Direction Centerline::directionAt(double s) const {
  return spanAt(s).direction();
}

Frame Centerline::sampleAt(double s) const {
  const Span span = spanAt(s);
  const auto& [b, c, segment, u] = span;
  const double u2 = u * u, u3 = u2 * u;
  const double h00 = 2 * u3 - 3 * u2 + 1, h10 = u3 - 2 * u2 + u;
  const double h01 = -2 * u3 + 3 * u2, h11 = u3 - u2;
  Frame out;
  out.pos.copy(b.pos).multiplyScalar(h00)
      .addScaledVector(segment.mB, h10).addScaledVector(c.pos, h01).addScaledVector(segment.mC, h11);
  const Direction dir = span.direction();
  out.tangent = dir.tangent;
  out.up = dir.up;
  out.lateral.copy(out.tangent).cross(out.up).normalize();
  out.width = b.width + (c.width - b.width) * u;
  out.sandL = b.sandL + (c.sandL - b.sandL) * u;
  out.sandR = b.sandR + (c.sandR - b.sandR) * u;
  return out;
}

double Centerline::widthAt(double s) const {
  const Span span = spanAt(s);
  return span.b.width + (span.c.width - span.b.width) * span.u;
}

// The foot is the root of g(s) = (point - pos(s)) . tangent(s). Stepping by g
// alone assumes its slope is -1, which holds only ON the centreline: at lateral
// offset lat it is -(1 + lat*k), k > 0 toward the outside, so at lat*k = 1 (a
// hairpin's outer curb) that step returns sHint and the car hangs
// (simtest/curb_hang_check.cc). Only the first step assumes the slope; every
// later one is a secant through the last two probes, which measures it.
ProjectResult Centerline::projectNear(const Vec3& point, double sHint, double maxStep,
                                      const Frame* initial) const {
  double lo = sHint - maxStep, hi = sHint + maxStep;
  double s = sHint, sPrev = 0, gPrev = 0;
  Frame f = initial ? *initial : sampleAt(s);
  for (int i = 0; i < 8; i++) {
    double along = point.clone().sub(f.pos).dot(f.tangent);
    if (std::fabs(along) < 1e-6) break;
    // The first step, or a flat secant, falls back to the plain step.
    double step = i > 0 && along != gPrev ? -along * (s - sPrev) / (along - gPrev) : along;
    sPrev = s; gPrev = along;
    s += step;
    if (s < lo) s = lo; else if (s > hi) s = hi;   // clamp every step
    f = sampleAt(s);  // Keep the frame at the final s even if we exhaust the eight steps.
  }
  return {s, point.clone().sub(f.pos).dot(f.lateral), f};
}

}  // namespace ttp
