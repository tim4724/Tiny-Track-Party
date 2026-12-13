#include "ttp/ai_driver.h"

#include <cmath>
#include <limits>
#include <memory>
#include <utility>

#include "ttp/dmath.h"
#include "ttp/game.h"
#include "ttp/jsmath.h"

namespace ttp {

static const double INF = std::numeric_limits<double>::infinity();

// clamp = Math.max(lo, Math.min(hi, x)) — js_min/js_max so ±0 matches (fp §3.4).
static inline double clampd(double x, double lo, double hi) { return js_max(lo, js_min(hi, x)); }

// ---- constants (AiDriver.js) ------------------------------------------------
static const int AI_HOLD_MIN = 90;
static const int AI_HOLD_SPAN = 150;
static const int AI_HOLD_MAX = 480;
static const double BANANA_DROP_FAR = 14;
static const double ROCKET_FIRE_RANGE = 80;
static const double STEER_WANDER = 0.12;
static const double WEAVE_EASE = 0.045;
static const int WEAVE_HOLD_MIN = 35, WEAVE_HOLD_SPAN = 55;
static const double WANDER_FADE = 0.5;
static const double WANDER_CURB = 1.3;
// The wobble of a weaker bot: the weave moves its TARGET LANE by up to this much
// at skill 0. A steer offset alone is cancelled by the pursuit into a lane shift.
static const double WOBBLE_LANE = 1.2;
// The kerb mistake: every so often a weaker bot runs wide, aiming this far past
// the road edge (the kerb, past any road strip) on the side it is already on
// for MISTAKE_FRAMES, so it reaches the barrier and scrapes along it. A single touch costs almost nothing (the
// wall bills its decel per frame of contact); the scrape is the cost. The gap
// between mistakes is drawn from [MIN, MIN+SPAN) frames and divided by
// (1 - skill), so skill 1 never makes one.
//
// The wobble alone is cosmetic: in a grip-free model steering barely costs pace.
// The mistakes are what make a weaker bot beatable (probe_cli laptime --skill).
static const double MISTAKE_OVERSHOOT = 0.6;
static const int MISTAKE_FRAMES = 100;
// Rarer than the harsher curb allowed at first: at 300 a cup bot lost more to
// its own mistakes than the cups were tuned against.
static const double MISTAKE_GAP_MIN = 400, MISTAKE_GAP_SPAN = 400;
static const double EVADE_NEAR = -1.5;
static const double EVADE_FAR = 13.0;
static const double EVADE_CLEAR = 0.5;
static const double EVADE_LOOK = 1.5;
static const double BANANA_AVOID_R = 0.5;
// Box seeking: an empty-handed bot looks SEEK_FAR ahead for the next box row and,
// unless its line already crosses a box that will be live on arrival, steers for
// the nearest one within SEEK_REACH * skill of its line.
static const double SEEK_FAR = 20.0;
static const double SEEK_REACH = 2.0;
static const double SEEK_ON_LINE = 0.6;  // of the box radius: the line already takes it

static const double RL_STEP = 1.25;
// The line relaxes by projected SOR: each point over-steps toward its neighbours'
// mean by RL_OMEGA, so it settles in a fraction of plain Gauss-Seidel's sweeps. A
// solve stops once no point moves more than RL_SETTLED m in a sweep; RL_MAX_SWEEPS
// only bounds a track that never settles.
static const double RL_OMEGA = 1.9;
static const double RL_SETTLED = 1e-4;
static const int RL_MAX_SWEEPS = 1000;
static const double RL_LAT_MARGIN = 0.3;
static const double RL_EDGE = 0.5;
static const double RL_FALLBACK_HALF = 1.5;
static const double RL_MIN_ROOM = 0.45;
static const double RL_CORNER_K = 0.02;
static const double RL_PAYOFF = 0.95;
static const double FAN_MIN_ROOM = 0.7;

static const double TURN_RATE_FALLBACK = 1.16;
static const double BRAKE_LOOK_NEAR = 1.5;
static const double BRAKE_LOOK_FAR = 22.0;
static const double BRAKE_LOOK_STEP = 1.0;
static const double CORNER_MARGIN = 1.25;
static const double BRAKE_DECEL_REF = 5.8;

// Seven so a FIELD_SIZE-8 single-player race fills without a repeated name.
// The first four are the originals and stay first: cpuSeats deals personas in
// order, so short fields keep the exact roster they always had. New entries
// stay inside the proven caution band [0.94, 1.05] (the ladder below it was
// removed on purpose) and avoid the CAR names (Dash/Bolt/Carve/Rumble aside —
// Bolt's double duty predates this table).
const Persona AI_PERSONALITIES[7] = {
    {"Bolt", 1.05, -0.6}, {"Pixel", 1.00, 0.6}, {"Rusty", 0.97, -0.25}, {"Zippy", 0.94, 0.25},
    {"Turbo", 1.02, 0.4}, {"Gizmo", 0.99, -0.4}, {"Scoot", 0.96, 0.1}};

// Skill by cup difficulty, index tier-1 (Beach, Snow, Backyard, Canyon, Playroom).
// Tuned on solo laps averaged over AI seeds so that a player who SLIDES meets
// each cup's bots as close as the cups once put a player who could not: the
// cup's lap before the slide, quickened by what sliding gains a player there.
// Canyon's step was set on `npm run probe:balance`, so the expert's share of
// wins falls from Backyard to Canyon: the same skill costs a bot more on
// hairpins. No cup races the full bot (skill 1).
static const double AI_TIER_SKILL[5] = {0.15, 0.6, 0.65, 0.8, 0.9};

// A bot slides a corner the way a player does: the brake down once its steer
// passes AI_SLIDE_START, up again once it eases under AI_SLIDE_RELEASE on the way out,
// and only into a slide it can start (canStartSlide), since otherwise that
// brake is a plain one, on a bend that turns its way (AI_DRIFT_BEND). Which
// corners it slides so is rolled once each at its skill, on its own stream so
// the wander and the mistakes draw exactly what they always did. The other
// corners keep the plain corner braking, which past AI_SLIDE_START slides too
// (the sim's rule for a bot's car), just not held through; off such a bend
// the brake comes up there instead, so no plain brake slides either.
static const uint32_t SLIDE_RNG_SALT = 0x9e3779b9u;

double aiSkillForTier(int tier) {
  if (tier < 1 || tier > 5) return 1.0;
  return AI_TIER_SKILL[tier - 1];
}

// ---- RacingLine --------------------------------------------------------------
RacingLine::RacingLine(Centerline& centerline) {
  double L = centerline.length();
  int n = (int)js_max(16.0, js_round(L / RL_STEP));
  double h = L / n;
  std::vector<Frame> frames;
  frames.reserve(n);
  for (int i = 0; i < n; i++) frames.push_back(centerline.sampleAt(i * h));

  // The line is solved about the ASPHALT's centre (pos + lateral * mid), so
  // its curvature is that line's: where one side carries more strip the centre
  // line stands off it, and bends where the strips change, which the asphalt
  // does not. Where the two coincide the tangents give it directly.
  std::vector<double> mid(n);
  for (int i = 0; i < n; i++) mid[i] = frames[i].asphaltMid();
  std::vector<Vec3> asphalt(n);
  for (int i = 0; i < n; i++) asphalt[i] = frames[i].pos.clone().addScaledVector(frames[i].lateral, mid[i]);

  std::vector<double> kappa(n);
  for (int i = 0; i < n; i++) {
    const int prev = (i - 1 + n) % n, next = (i + 1) % n;
    if (mid[prev] == 0 && mid[i] == 0 && mid[next] == 0) {
      const Vec3& a = frames[prev].tangent;
      const Vec3& b = frames[next].tangent;
      double cross = a.clone().cross(b).dot(frames[i].up);
      double dot = clampd(a.dot(b), -1, 1);
      kappa[i] = dmath::atan2(cross, dot) / (2 * h);
    } else {
      Vec3 a = asphalt[i].clone().sub(asphalt[prev]);
      Vec3 b = asphalt[next].clone().sub(asphalt[i]);
      const double la = a.length(), lb = b.length();
      if (la < 1e-9 || lb < 1e-9) { kappa[i] = 0; continue; }
      double dot = clampd(a.dot(b) / (la * lb), -1, 1);   // before cross() — cross MUTATES a
      double cross = a.cross(b).dot(frames[i].up) / (la * lb);
      kappa[i] = dmath::atan2(cross, dot) / ((la + lb) / 2);
    }
  }

  auto boundFor = [&](double kAbs, int i) -> double {
    const Frame& f = frames[i];
    double half = (!std::isnan(f.width)) ? f.asphaltHalf() : RL_FALLBACK_HALF;
    double cut = js_min(1.1, kAbs * LOOKAHEAD * LOOKAHEAD / 8);
    double b = half - RL_LAT_MARGIN - RL_EDGE - cut;
    return b < RL_MIN_ROOM ? 0 : b;
  };

  // The sweep is the whole solve's cost: no % in it (a libcall on the 32-bit
  // Android box) and the per-point constant computed once, by the same expression.
  std::vector<double> pull(n);
  for (int i = 0; i < n; i++) pull[i] = kappa[i] * h * h / 2;
  std::vector<double> e(n, 0.0);
  auto relax = [&](const std::vector<double>& bound) {
    for (int sweep = 0; sweep < RL_MAX_SWEEPS; sweep++) {
      double moved = 0;
      for (int i = 0, prev = n - 1; i < n; prev = i++) {
        const int next = i + 1 == n ? 0 : i + 1;
        double want = (e[prev] + e[next]) / 2 - pull[i];
        double v = clampd(e[i] + RL_OMEGA * (want - e[i]), -bound[i], bound[i]);
        moved = js_max(moved, std::fabs(v - e[i]));
        e[i] = v;
      }
      if (moved <= RL_SETTLED) return;
    }
  };

  auto measure = [&]() -> std::vector<double> {
    std::vector<Vec3> pts(n);
    for (int i = 0; i < n; i++) pts[i] = frames[i].pos.clone().addScaledVector(frames[i].lateral, mid[i] + e[i]);
    std::vector<double> out(n);
    for (int i = 0; i < n; i++) {
      Vec3 v1 = pts[i].clone().sub(pts[(i - 1 + n) % n]);
      Vec3 v2 = pts[(i + 1) % n].clone().sub(pts[i]);
      double l1 = v1.length(), l2 = v2.length();
      if (l1 < 1e-6 || l2 < 1e-6) { out[i] = 0; continue; }
      double dot = v1.dot(v2);                  // before cross() — cross MUTATES v1
      double cross = v1.cross(v2).dot(frames[i].up);
      out[i] = std::fabs(dmath::atan2(cross / (l1 * l2), clampd(dot / (l1 * l2), -1, 1))) / ((l1 + l2) / 2);
    }
    return out;
  };

  std::vector<double> bound(n);
  for (int i = 0; i < n; i++) bound[i] = boundFor(std::fabs(kappa[i]), i);
  relax(bound);
  std::vector<double> kLine = measure();

  int PAD = (int)js_max(2.0, js_round(4 / h));
  int i0 = 0;
  while (i0 < n && std::fabs(kappa[i0]) > RL_CORNER_K) i0++;
  if (i0 < n) {
    for (int i = i0; i < i0 + n; i++) {
      if (std::fabs(kappa[i % n]) <= RL_CORNER_K) continue;
      int j = i;
      while (j + 1 < i0 + n && std::fabs(kappa[(j + 1) % n]) > RL_CORNER_K) j++;
      double kcMax = 0, klMax = 0;
      for (int m = i - PAD; m <= j + PAD; m++) {
        kcMax = js_max(kcMax, std::fabs(kappa[((m % n) + n) % n]));
        klMax = js_max(klMax, kLine[((m % n) + n) % n]);
      }
      if (klMax > kcMax * RL_PAYOFF) {
        for (int m = i - PAD; m <= j + PAD; m++) bound[((m % n) + n) % n] = 0;
      }
      i = j;
    }
  }
  for (int i = 0; i < n; i++) {
    if (bound[i] > 0) bound[i] = boundFor(js_max(std::fabs(kappa[i]), kLine[i]), i);
    e[i] = clampd(e[i], -bound[i], bound[i]);
  }
  relax(bound);
  kLine = measure();

  std::vector<double> k(n);
  for (int i = 0; i < n; i++) k[i] = (kLine[(i - 1 + n) % n] + 2 * kLine[i] + kLine[(i + 1) % n]) / 4;
  length_ = L; n_ = n; h_ = h;
  e_ = std::move(e); k_ = std::move(k); bound_ = std::move(bound); mid_ = std::move(mid);
}

double RacingLine::at(const std::vector<double>& arr, double s) const {
  double L = length_;
  s = std::fmod(std::fmod(s, L) + L, L);
  double x = s / h_;
  int i = (int)std::floor(x) % n_;
  double f = x - std::floor(x);
  return arr[i] * (1 - f) + arr[(i + 1) % n_] * f;
}

// ---- race-context reads ------------------------------------------------------
static double nearestBehind(const Car& car, Game& game) {
  double L = game.length();
  double best = INF;
  for (const auto& o : game.cars()) {
    if (o->id == car.id || o->finished) continue;
    double ds = wrap_delta(car.totalS - o->totalS, L);
    if (ds > 0 && ds < best) best = ds;
  }
  return best;
}

// gap to the car physically ahead; returns false when nothing is ahead (whiff).
static bool gapToCarAhead(Car& car, Game& game, double& out) {
  Car* o = game.nextCarAhead(car);
  if (!o) return false;
  out = wrap_s(o->totalS - car.totalS, game.length());
  return true;
}

// ---- pursue / cornerBrake ----------------------------------------------------
double pursue(const Car& car, Centerline& centerline, double lookahead, double gain, double laneBias) {
  Frame f = centerline.sampleAt(car.totalS + lookahead);
  Vec3 tgt = f.pos.clone().addScaledVector(f.lateral, laneBias);
  const Vec3& up = car.pose.up;
  const Vec3& fwd = car.pose.forward;
  tgt.sub(car.pose.pos);                 // to = tgt (mutated in place)
  tgt.addScaledVector(up, -tgt.dot(up)); // flatten onto the road plane
  if (tgt.lengthSq() < 1e-6) return 0;
  tgt.normalize();
  double cross = fwd.clone().cross(tgt).dot(up);
  double dot = clampd(fwd.dot(tgt), -1, 1);
  double err = dmath::atan2(cross, dot);
  return clampd(-err * gain, -1, 1);
}

// A bot slides only a real bend in the direction it steers (AI_DRIFT_BEND),
// not a correction across a straight or a long sweeper.
static bool tightDriftBend(Centerline& centerline, double s, double steer) {
  const auto a = centerline.directionAt(s - 1.5), b = centerline.directionAt(s + 6.5);
  const double cross = a.tangent.clone().cross(b.tangent).dot(a.up);
  const double dot = clampd(a.tangent.dot(b.tangent), -1, 1);
  const double bend = dmath::atan2(cross, dot);
  return std::fabs(bend) >= AI_DRIFT_BEND && bend * steer < 0;
}

static double curvatureAt(Centerline& centerline, double s, double step) {
  const auto a = centerline.directionAt(s), b = centerline.directionAt(s + step);
  double cross = a.tangent.clone().cross(b.tangent).dot(b.up);
  double dot = a.tangent.dot(b.tangent);
  return std::fabs(dmath::atan2(cross, dot)) / step;
}

double cornerBrake(const Car& car, Centerline& centerline, double turn, double caution, const RacingLine* line,
                   double lineUse) {
  double yaw = turn != 0 ? turn : (car.turn != 0 ? car.turn : TURN_RATE_FALLBACK);
  double margin = CORNER_MARGIN * caution * clampd(yaw / TURN_RATE_FALLBACK, 0.88, 1.0);
  double v = car.v;
  double brake = 0;
  for (double d = BRAKE_LOOK_NEAR; d <= BRAKE_LOOK_FAR; d += BRAKE_LOOK_STEP) {
    double k = line ? line->curvAt(car.totalS + d) : curvatureAt(centerline, car.totalS + d, 0.6);
    // A bot driving only part of the line corners on part of its relief.
    if (line && lineUse < 1)
      k = lineUse * k + (1 - lineUse) * curvatureAt(centerline, car.totalS + d, 0.6);
    if (k <= 1e-3) continue;
    double vSafe = (margin * yaw) / k;
    if (v <= vSafe) continue;
    double need = (v * v - vSafe * vSafe) / (2 * d);
    brake = js_max(brake, need / BRAKE_DECEL_REF);
  }
  return clampd(brake, 0, 1);
}

// ---- avoidThreat -------------------------------------------------------------
namespace {
struct Dodge { bool has = false; double lane = 0; };
struct Best { bool has = false; double lat = 0, r = 0, s = 0; };
}  // namespace

template <class LaneFor>
static Dodge avoidThreat(const Car& car, LaneFor laneFor, const RacingLine& line, Game& game, double maxLat,
                         bool prevSet, double prevLane) {
  double L = game.length();
  double lane = prevSet ? prevLane : laneFor(car.totalS);
  Best best;
  double bestDs = INF;
  auto consider = [&](double hs, double hlat, double radius) {
    double ds = wrap_delta(hs - car.totalS, L);
    if (ds < EVADE_NEAR || ds > EVADE_FAR) return;
    // The car reaches the hazard somewhere between where it is and where its
    // line is: pursuit cuts corners, so testing the line alone drove bots
    // straight over oil and their own bananas from the lap before.
    double plan = laneFor(hs), clear = radius + EVADE_CLEAR;
    if (hlat < js_min(car.lat, plan) - clear || hlat > js_max(car.lat, plan) + clear) return;
    if (ds < bestDs) { bestDs = ds; best.has = true; best.lat = hlat; best.r = radius; best.s = hs; }
  };
  for (const auto& h : game.hazards()) consider(h.s, h.lat, h.radius);
  for (const auto& p : game.poles()) consider(p.s, p.lat, p.radius);
  for (const auto& b : game.bananas())
    if (b.owner != car.id || game.elapsed() >= b.armAt) consider(b.s, b.lat, BANANA_AVOID_R);
  if (!best.has) return {};
  double m = js_max(0.1, maxLat - 0.1);
  double c = line.midAt(best.s);   // the asphalt's centre there
  double off = best.r + EVADE_CLEAR;
  double left = best.lat - off, right = best.lat + off;
  bool okL = left >= c - m, okR = right <= c + m;
  if (okL && okR) {
    double clearL = m - std::fabs(left - c), clearR = m - std::fabs(right - c);
    if (std::fabs(clearL - clearR) < 0.05)
      return {true, std::fabs(left - lane) <= std::fabs(right - lane) ? left : right};
    return {true, clearL > clearR ? left : right};
  }
  if (okL) return {true, left};
  if (okR) return {true, right};
  return {true, best.lat >= c ? c - m : c + m};
}

// ---- seekBox -----------------------------------------------------------------
// Only for an EMPTY hand: every box rerolls a held item (Game::enterBox), so a
// detour while holding one would only throw it away.
static bool seekBox(const Car& car, Game& game, double lane, double reach, double& out) {
  double L = game.length();
  int row = -1;
  double rowDs = INF;
  for (const BoxRt& b : game.boxes()) {
    double ds = wrap_delta(b.s - car.totalS, L);
    if (ds > 0 && ds <= SEEK_FAR && ds < rowDs) { rowDs = ds; row = b.row; }
  }
  if (row < 0) return false;
  double eta = rowDs / js_max(car.v, 1.0);
  // A box a car between us and the row is lined up on will be gone when we arrive.
  auto claimed = [&](const BoxRt& b) {
    for (const auto& o : game.cars()) {
      if (o.get() == &car) continue;
      double ods = wrap_delta(b.s - o->totalS, L);
      if (ods > 0 && ods < rowDs && std::fabs(o->lat - b.lat) < b.radius) return true;
    }
    return false;
  };
  double best = INF;
  for (const BoxRt& b : game.boxes()) {
    if (b.row != row || b.cooldown > eta || claimed(b)) continue;
    double d = std::fabs(b.lat - lane);
    if (d < b.radius * SEEK_ON_LINE) return false;
    if (d < best) { best = d; out = b.lat; }
  }
  return best <= reach;
}

// ---- AiController ------------------------------------------------------------
AiController::AiController(double caution, double lookahead, double gain, double laneBias, uint32_t seed,
                           double skill, double mistakes)
    : caution_(clampd(caution, 0.5, 1.1)),
      lookahead_(lookahead),
      gain_(gain),
      laneBias_(laneBias),
      skill_(clampd(skill, 0, 1)),
      rng_(seed ? seed : 1u),
      slideRng_((seed ? seed : 1u) ^ SLIDE_RNG_SALT),
      mistakes_(js_max(1.0, mistakes)) {}

Input AiController::drive(Car& car, Centerline& centerline, Game& game) {
  if (--weaveT_ <= 0) {
    weaveTarget_ = (rng_.next() * 2 - 1);
    weaveT_ = WEAVE_HOLD_MIN + (int)std::floor(rng_.next() * WEAVE_HOLD_SPAN);
  }
  weave_ += (weaveTarget_ - weave_) * WEAVE_EASE;

  double maxLat = game.maxLat();
  RacingLine& line = game.racingLine();
  // Every lane is laid about the asphalt's centre (RacingLine::midAt), and
  // answered in centre-line lat.
  auto laneFor = [&](double sAbs) -> double {
    // A weaker bot uses less of the racing line: skill 0 drives the asphalt's centre.
    double c = line.midAt(sAbs);
    double e = line.offsetAt(sAbs) * skill_;
    double room = line.roomAt(sAbs);
    double fade = room > 0.05 ? clampd(1 - std::fabs(e) / room, 0, 1) : 1;
    double lim = js_min(js_max(room, FAN_MIN_ROOM), maxLat - 0.1);
    return c + clampd(e + laneBias_ * fade, -lim, lim);
  };
  double lane = laneFor(car.totalS + lookahead_);
  if (skill_ < 1) {
    double lim = maxLat - 0.1, c = line.midAt(car.totalS + lookahead_);
    lane = c + clampd(lane - c + weave_ * WOBBLE_LANE * (1 - skill_), -lim, lim);
    if (mistakeGap_ < 0) drawMistakeGap();
    if (mistakeT_ > 0) {
      mistakeT_--;
      lane = c + mistakeSide_ * (maxLat + (mistakeSide_ > 0 ? car.sandR : car.sandL) + MISTAKE_OVERSHOOT);
    } else if (--mistakeGap_ <= 0) {
      mistakeT_ = MISTAKE_FRAMES;
      mistakeSide_ = car.lat - car.asphaltMid >= 0 ? 1 : -1;
      drawMistakeGap();
    }
  }
  double look = lookahead_;
  double seekLane = lane;
  if (car.item.empty() && mistakeT_ == 0 && seekBox(car, game, lane, SEEK_REACH * skill_, seekLane)) {
    lane = seekLane;
    look = EVADE_LOOK;
  }
  Dodge dodge = avoidThreat(car, laneFor, line, game, maxLat, dodgeSet_, dodgeLane_);
  dodgeSet_ = dodge.has; dodgeLane_ = dodge.lane;
  if (dodge.has) { lane = dodge.lane; look = EVADE_LOOK; }
  if (held_) lane = heldLat_;   // the strip showcase's lane outranks all of it

  double s = pursue(car, centerline, look, gain_, lane);
  if (!dodge.has) {
    double room = clampd(1 - std::fabs(s) / WANDER_FADE, 0, 1);
    double curbRoom = clampd((maxLat - std::fabs(car.lat - car.asphaltMid)) / WANDER_CURB, 0, 1);
    s = clampd(s + weave_ * STEER_WANDER * room * curbRoom, -1, 1);
  }
  double corner = cornerBrake(car, centerline, 0, caution_, &line, skill_);

  const std::string& item = car.item;  // "" == null
  if (!item.empty() && item == lastItem_) {
    heldFrames_++;
  } else {
    lastItem_ = item;  // item || null → "" for null
    heldFrames_ = 0;
    holdMin_ = !item.empty() ? AI_HOLD_MIN + (int)std::floor(rng_.next() * AI_HOLD_SPAN) : 0;
  }
  if (!item.empty() && heldFrames_ >= holdMin_ && wantsToUse(item, car, game, corner)) {
    useSeq_ = (useSeq_ + 1) & 255;
  }
  Input out;
  out.hasS = true; out.s = s;
  out.hasB = true; out.b = corner;
  out.hasU = true; out.u = useSeq_;
  const bool hard = std::fabs(s) >= (hardSteer_ ? AI_SLIDE_RELEASE : AI_SLIDE_START);
  if (hard && !hardSteer_) slideCorner_ = slideRng_.next() < skill_;
  hardSteer_ = hard;
  // A new slide only from AI_SLIDE_START: the sim starts none under it, so a
  // brake asked for there (a hard steer whose bend came later, at a lean
  // eased under the start) would be a full plain brake.
  const bool canStart = std::fabs(s) >= AI_SLIDE_START && canStartSlide(car);
  const bool wide = canStart && !car.drifting && !tightDriftBend(centerline, car.totalS, s);
  if (slideCorner_ && hard && (car.drifting || (canStart && !wide))) out.b = 1;
  else if (slideCorner_ && car.drifting) out.b = 0;
  // Off a real bend, don't let ordinary braking start a slide.
  if (wide && std::fabs(s) >= AI_SLIDE_START) out.b = 0;
  // The strip showcase's pace. A slide spends no speed on the brake, so a
  // car held back ends its slide and starts none: off the brake on a steer
  // that would start one, else at least the pace's brake.
  if (held_ && heldBrake_ > 0)
    out.b = car.drifting || std::fabs(s) >= AI_SLIDE_START ? 0 : js_max(out.b, heldBrake_);
  return out;
}

void AiController::drawMistakeGap() {
  mistakeGap_ = (MISTAKE_GAP_MIN + rng_.next() * MISTAKE_GAP_SPAN) / (1 - skill_) / mistakes_;
}

bool AiController::wantsToUse(const std::string& item, Car& car, Game& game, double corner) {
  bool overdue = heldFrames_ >= AI_HOLD_MAX;
  if (item == "boost") return corner < 0.05 || (overdue && corner < 0.2);
  // A banana is only ever dropped on a car behind, never because it is overdue:
  // with nobody close it lands on the bot's own line and spins it a lap later.
  // Holding it costs nothing, since the next box rerolls it anyway.
  if (item == "banana") { double d = nearestBehind(car, game); return d > 0 && d <= BANANA_DROP_FAR; }
  if (item == "rocket") { double d; return gapToCarAhead(car, game, d) && d <= ROCKET_FIRE_RANGE; }
  return true;
}

}  // namespace ttp
