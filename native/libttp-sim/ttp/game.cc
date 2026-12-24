#include "ttp/game.h"

#include <algorithm>
#include <cmath>
#include <limits>

#include "ttp/ai_driver.h"
#include "ttp/dmath.h"
#include "ttp/jsmath.h"
#include "ttp/jsonnum.h"
#include "ttp/trackbuilder.h"

namespace ttp {

// ---- module constants (Game.js) ---------------------------------------------
static const double ACCEL = 9.0;
static const double BRAKE_DECEL = 5.8;
static const double TURN_RATE = 1.16;
static const double STEER_EXPO = 1.25;
static const double MAX_HEADING = 1.25;
static const double WALL_DECEL = 20.0;
// While pinned, the wall turns the car along itself, so a car never hangs
// nose-first on the curb: the angle into the wall eases at WALL_TURN_RATE (1/s)
// until the car points WALL_PEEL (rad) away from it. Contact only, into-wall
// only: on open road the car still holds its heading (no grip). An ease swings
// hardest on the first frame of contact, so WALL_TURN_MAX (rad/s) bounds it: a
// big hit turns at a steady pace, a small one still eases.
static const double WALL_TURN_RATE = 3.0;
static const double WALL_TURN_MAX = 1.5;
static const double WALL_PEEL = 0.05;
// The turn is what an impact costs: speed falls by exp(-WALL_IMPACT * angle)
// over the angle the wall turns the car through. Summed per frame that is exact
// whatever the dt, so a glancing scrape keeps its pace and a nose-in hit does
// not, and steering INTO the wall keeps paying while the wall turns it back.
// The engine pulls against the loss while the turn runs, so a slower turn needs
// a larger WALL_IMPACT for a nose-in hit to cost more than a scrape.
static const double WALL_IMPACT = 3.0;
static const double WALL_RASH_T = 0.5;
static const double LAT_MARGIN = 0.3;
static const double STEER_SCRUB = 0.35;
// ---- drift ----
// A TAP starts it: a player's DRIFT tap (Input::d, the phone telling a tap of
// the brake button from a hold) while steering past DRIFT_START at DRIFT_SPEED
// of vmax, on the ground (canStartSlide), SLIDES the car — the hop, the drawn
// body slip and the squeal. It runs on with nothing held until the steer
// eases off for long enough (the steer debt, DRIFT_HOLD_LEAN), and a held
// brake ends it and brakes: a hold always brakes. Nothing shows before the slide: a body
// swung off its travel outside one read as the car swimming.
// A bot's car slides by the rules the cups' bot skills were tuned on: its
// held brake past AI_SLIDE_START starts it, letting go ends it, and so does a
// straightened steer at once, after which the brake still held brakes until it
// comes up (driftSpent).
//
// The slide is the faster way through a corner, and more so the better the car
// handles. It costs no speed and turns the steer's yaw up to
// 1 + SLIDE_TIGHT x lean^DRIFT_TURN_POW times (a bot's at full brake, at any
// lean): the extra is a full lock's, for the tightest corners at a slide's
// speed, and a gentle lean steers nearly as it does anywhere, since a slide
// that turned harder at the same lean put players on the inner curb and made a
// wide bend's slide hard to hold wide. The power was found in playtests: at 2
// a slide was slow to tighten without a hard lean.
// It sheds SLIDE_HOLD x (turn stat)^SLIDE_HOLD_POW of the steer scrub, capped
// at all of it, so a corner car slides free and a top-speed car gains least: a
// slide that held speed alike for every car paid the worst handler most, since
// it scrubs most. The power is the roster's balance and the level only the
// size of the reward: at the power 0 the top-speed car was the drift car, and
// at 8 it fell behind as soon as the level rose (probe:balance). The best
// handler is already at the cap, so a balanced slide gains at most its share.
// The scrub is billed on the yaw the slide really turns, so it can never beat
// a straight.
//
// driftMix carries the look in and out: it rises over DRIFT_ENTER_T and fades
// over DRIFT_RELEASE_T after the slide ends.
static const double SLIDE_TIGHT = 0.15, DRIFT_TURN_POW = 1.5;
static const double SLIDE_HOLD = 0.6, SLIDE_HOLD_POW = 4;
static const double DRIFT_ENTER_T = 0.25;
static const double DRIFT_SLIP = 0.3;        // rad at full lock
static const double DRIFT_SLIP_RATE = 8.0;   // 1/s ease of the drawn slip
// Exit-boost audition: a clean slide's end (a player's eased steer, the steer
// debt; a bot's let-go brake) pays a boost the size of its charge. The charge fills
// over most of a corner's slide, so the tyres that show it warm through the
// corner: full by the corner's entry, they read as a warning light. A short
// slide stays dark. A slide leaves the car at about its top speed, so the
// boost is a push past it: it HOLDS (DRIFT_KICK_HOLD x charge), pulled up to
// at the pads' BOOST_ACCEL, then fades; a bonus that faded from the release
// was back under the top speed in half a second and felt like nothing. The
// charge fills by the lean, not the clock alone: nothing under
// DRIFT_CHARGE_FROM, the full rate from DRIFT_CHARGE_LEAN, so a lazy slide
// earns nothing and the hard one, nearer the inside kerb that takes it all
// away, earns the most. Only a
// held brake, the kerb, the strip or a pad's boost takes it away, never the
// next corner's tap or a jump. The slide trades a little of its speed
// retention for it.
static const double DRIFT_CHARGE_DELAY = 0.30, DRIFT_CHARGE_FULL = 1.5;
static const double DRIFT_KICK_MAX = 0.20, DRIFT_KICK_HOLD = 0.6;
static const double DRIFT_KICK_FADE = DRIFT_KICK_MAX / 0.4;
// ---- contact ----
// The collider's rectangle IS the car mesh's AABB (the cars scripts/toy_cars.py
// builds) — CAR_STATS halfLen/halfWid, measured off the meshes — with no tolerance: the toy bodies are boxes, and
// the widest part of the open-wheel cars is the tyres, so any shrink reads as
// wheels resting inside each other.
// Contact is resolved by sequential impulses: each pass re-runs SAT on the
// positions the last one left, and the `vrel < 0` guard means only the first
// pass that finds a pair closing applies an impulse, so passes cost geometry,
// never energy. Passes are what let a shove travel down a queue and what stop
// a scrum resolving one pair by burying another: one sweep left cars visibly
// buried, and the depth that survives keeps falling until about here. The
// price is ~0.8 us of a ~10 us sim frame per pass, measured at 8 cars.
static const int COLLIDE_PASSES = 4;
// The resting overlap, and ALSO how long a contact persists while a pair drifts
// apart: at 2 mm a monster's plough broke and re-caught its victim (two jolts),
// at 5 mm the knock took a frame longer to clear it. 1 cm is the contact
// check's operating point, not a tolerance to trim.
static const double COLLIDE_SLOP = 0.01;
static const double RESTITUTION = 0.12;
// Below this closing speed a contact is DEAD: no bounce at all. Restitution is
// what breaks a contact every frame, and a broken contact cannot push — the
// pusher re-accelerates faster than the leader sheds the gift, which reads as
// chatter. Real hits (a T-bone, a boost into a stopped car) still bounce.
static const double RESTITUTION_MIN_CLOSE = 1.5;
// A shove can carry a car above its own targetV. At BRAKE_DECEL the whole gift
// was gone in ~3 frames; this bleeds it off gently instead, which is the
// difference between being nudged and being pushed. Off the brake only.
static const double SHOVE_GRACE = 0.6;
static const double SHOVE_DECEL = 1.2;
// applyImpulse divides the track-frame impulse by cos(heading); at the heading
// cap that divisor is 0.315 and every nudge in an angled scrum came back
// tripled. Floor the gain at 1/0.7 and drop the momentum past it.
static const double IMPULSE_COS_FLOOR = 0.7;
// Ground metres per metre of centreline arc at lateral offset `lat` is
// (1 - lat*k). The collider measures in world metres and only needs this to
// convert a separation back into a totalS step; it is clamped because the
// tightest corners in the catalogue turn inside the road's own half-width,
// where the ribbon folds over itself and the ratio would invert.
static const double RIBBON_SCALE_MIN = 0.35;
static const double RIBBON_SCALE_MAX = 1.65;
static const double CURV_PROBE = 0.6;        // metres; centreline probe step for curvature and twist
static const double KNOCK_DAMP = 6.0;
static const double POLE_MIN_KEEP = 0.3;
// A nose-on pole hit glances the car this far sideways per unit pushed back
// (tan of the deflection), toward the side of the pole its centre is on; within
// POLE_GLANCE_TIE of dead in line, toward the road's middle.
static const double POLE_GLANCE = 0.6;
static const double POLE_GLANCE_TIE = 0.02;
static const double OIL_RADIUS = 0.7;
static const double SPIN_TIME = 1.0;
static const double OIL_REARM = 4.0;
// Past this fraction of the radius off the slick's centre, a car has only
// clipped it and spins for half the time: one turn instead of two, so it still
// lands facing forward.
static const double OIL_CLIP_FRAC = 0.6;
static const double SPIN_DRAG_RATE = 1.8;
static const double SPIN_TURNS = 2;
static const double SPREAD_REF_FRAC = 0.15;
static const double T_TAU = 0.6;
static const double PAD_BOOST_MIN = 1.25;
static const double PAD_BOOST_MAX = 1.60;
static const double BOOST_ITEM_MUL = 1.5;
static const double BOOST_ITEM_DUR_MIN = 1.6;
static const double BOOST_ITEM_DUR_MAX = 3.0;
static const double ITEM_USE_READY = 0.9;
static const double BOOST_ACCEL = 28.5;
static const double BOOST_FADE = 0.5;
static const double PAD_RADIUS = 0.65;
static const double BOX_RADIUS = 0.45;
static const double BOX_RESPAWN = 2.0;
static const double LAUNCH_GATE = 1.5;
static const double BANANA_RADIUS = 0.5;
static const double BANANA_OWNER_IMMUNE = 5.0;
static const double ROCKET_HOME = 8.0;
static const double ROCKET_HIT = 0.6;
static const double ROCKET_TARGET_MIN = 0.5;
static const double ROCKET_LIFE = 10.0;
static const double ROCKET_MIN_LIFE = 0.4;
static const double ROCKET_CRUISE = 28.5;
static const double ROCKET_IMPACT = 1.2;
static const double ROCKET_APPROACH_K = 1.8;
static const double ROCKET_ACCEL = 23.0;
static const double ROCKET_DECEL = 20.5;
static const double ROCKET_WHIFF_SPEED = ROCKET_CRUISE;
static const double ROCKET_LAUNCH_AHEAD = 0.7;
static const double MONSTER_DUR_MIN = 4.0;
static const double MONSTER_DUR_MAX = 8.0;
static const double MONSTER_MASS_MUL = 8.0;
static const double MONSTER_VMAX_MUL = 1.25;
// ---- air (kicker ramps and crests) ----
// Every flight falls under GRAVITY, several times a toy car's honest one: at
// these speeds a true arc floats, and sends a car metres off the catalogue's
// sharper hills. With no kick off a crest, it sets how fast a car must take a
// hill to leave it, how high it goes and how long it stays up.
static const double GRAVITY = 12.0;
// Over a crest, an extra pull back toward the road that grows with height
// (1/s^2). Crest height grows with the SQUARE of speed, so no gravity alone
// lets a car raced normally leave a hill without sending a flat-out one too
// high; this pull leaves a small hop almost untouched and reins a big one in.
// Tune it, not GRAVITY, to move crest hops. Crest only, so a kicker, which
// leaves its lip already in the air, flies under GRAVITY alone.
static const double CREST_PULL = 80.0;
// Past the top of a flight the car falls under this alone, no pull: GRAVITY
// plus the pull brought a hop down at twice the gravity it went up against,
// so it drifted up and slammed back. Only the fall is softened, so a hill
// launches the same cars to the same height as before. Never upward: over the
// crest's top the road can still fall away faster than this, and letting that
// lift the car again would hold it hovering at the peak.
static const double GRAVITY_FALL = 6.0;
// Two cars further apart in height than this pass over each other.
static const double AIR_CLEAR = 0.35;
// How fast an airborne body tips toward the road's angle (1/s). Held at its
// takeoff angle, a car flying off a crest lands leaning back by the whole of
// the slope; easing toward the deck, it noses forward through the flight and
// can never pass the road's own angle.
static const double AIR_TIP = 5.0;
// Arclength step of the crest-curvature table.
static const double CREST_STEP = 0.25;
// The body's angle riding a kicker's wedge.
static const double KICKER_PITCH = dmath::atan2(KICKER_RISE, KICKER_LEN);
// A monster bats the car it spins out ASIDE, off its own line, so a victim
// shedding speed in its spin is not caught and shoved again. vlat decays at
// KNOCK_DAMP, so this carries the victim MONSTER_KNOCK / KNOCK_DAMP = 1 m
// sideways.
static const double MONSTER_KNOCK = 6.0;
static const double PI = 3.141592653589793;
static const double INF = std::numeric_limits<double>::infinity();

static bool g_driftBoost = false;

double debugDriftBoost(double on) {
  g_driftBoost = on > 0;
  return 0;
}

bool driftBoostEnabled() { return g_driftBoost; }

double driftBoostCharge(const Car& c) {
  return js_max(0.0, (c.driftChargeT - DRIFT_CHARGE_DELAY) / (DRIFT_CHARGE_FULL - DRIFT_CHARGE_DELAY));
}

double driftBoostHeat(const Car& c) {
  if (c.finished || c.h >= AIR_MIN || c.spinT > 0) return 0;
  return c.drifting ? driftBoostCharge(c) : c.driftKick / DRIFT_KICK_MAX;
}

double driftBoostWind(const Car& c) { return c.driftKick / DRIFT_KICK_MAX; }

double brakeApplied(const Car& c) { return c.spinT > 0 || c.boostMul > 1 || c.drifting ? 0 : c.brake; }

double getSteerExpo() { return STEER_EXPO; }
double steerShape(double s) {
  return js_sign(s) * dmath::pow(std::fabs(s), STEER_EXPO);
}
// How much of its turn rate the car has at its speed: steering firms up to full
// by half of vmax.
static double steerAuthority(const Car& c) {
  return 0.4 + 0.6 * js_min(1.0, c.v / (c.vmax * 0.5));
}

const char* const ITEM_IDS[4] = {"boost", "banana", "rocket", "monster"};
static const int ITEM_PLACE_TABLE[8][4] = {
    {20, 80, 0, 0}, {25, 55, 20, 0}, {30, 30, 40, 0}, {30, 30, 30, 10},
    {30, 25, 25, 20}, {30, 25, 20, 25}, {30, 10, 20, 40}, {30, 0, 20, 50}};

// ---- Event serialization -----------------------------------------------------
Value Event::toValue() const {
  Value o = Value::Obj();
  o.set("type", Value::Str(type));
  o.set("id", id.toValue());
  if (type == "spin") o.set("cause", Value::Str(cause));
  else if (type == "finish") { o.set("rank", Value::Num(rank)); o.set("time", Value::Num(time)); }
  else if (type == "lap") o.set("lap", Value::Num(lap));
  else if (type == "pickup") { o.set("item", Value::Str(item)); o.set("finished", Value::Bool(finished)); }
  else if (type == "item_use") o.set("item", Value::Str(item));
  else if (type == "rocket_expire") { o.set("s", Value::Num(s)); o.set("lat", Value::Num(lat)); }
  // monster_end, item_ready: just {type,id}
  return o;
}

// ---- helpers -----------------------------------------------------------------
static Stats normStats(const Stats& in) {
  Stats o = in;
  o.mass = js_max(0.05, o.mass);
  o.halfLen = js_max(0.05, o.halfLen);
  o.halfWid = js_max(0.05, o.halfWid);
  return o;
}

// byRaceOrder as a strict-weak-ordering `<` predicate (sign of the JS comparator).
// stable_sort with this reproduces V8's stable sort for the consistent comparator.
static bool raceLess(const Car* a, const Car* b) {
  if (a->finished && b->finished) return a->finishTime < b->finishTime;
  if (a->finished) return true;   // a before b  (comparator -1)
  if (b->finished) return false;  // b before a  (comparator +1)
  return b->totalS < a->totalS;   // b.totalS - a.totalS < 0  =>  a first
}

Car* Game::find(const Id& id) const {
  for (const auto& c : cars_) if (c->id == id) return c.get();
  return nullptr;
}

// ---- ctor --------------------------------------------------------------------
// Out-of-line so ~unique_ptr<RacingLine> sees the complete type (ai_driver.h).
Game::~Game() = default;

std::unique_ptr<Game> Game::forDisplay() const {
  return std::unique_ptr<Game>(new Game(*this));
}

// Keep the drivers, items and RNG on the same tick. Leave the event sink
// empty and rebuild scratch pointers from the copy's own cars on update.
Game::Game(const Game& src)
    : centerline_(src.centerline_), length_(src.length_), totalLaps_(src.totalLaps_),
      maxLat_(src.maxLat_), sandSpeed_(src.sandSpeed_), padHold_(src.padHold_), forceItem_(src.forceItem_),
      elapsed_(src.elapsed_), finishedOrder_(src.finishedOrder_), hazards_(src.hazards_),
      pads_(src.pads_), boxes_(src.boxes_), poles_(src.poles_), bananas_(src.bananas_),
      kickers_(src.kickers_), crestK_(src.crestK_), bananaSeq_(src.bananaSeq_),
      bananaSeqAtStep_(src.bananaSeqAtStep_), rockets_(src.rockets_), rocketSeq_(src.rocketSeq_),
      detonations_(src.detonations_), rng_(src.rng_) {
  if (src.racingLine_) racingLine_ = std::make_unique<RacingLine>(*src.racingLine_);
  for (const auto& car : src.cars_) cars_.push_back(std::make_unique<Car>(*car));
}

// Built on first bot drive, from THIS Game's centerline, and destroyed with the
// Game — see the note on the declaration for the address-recycling bug this
// ownership fixes.
RacingLine& Game::racingLine() {
  if (!racingLine_) racingLine_ = std::make_unique<RacingLine>(*centerline_);
  return *racingLine_;
}

Game::Game(const std::vector<PlayerDesc>& players, const GameTrack& track,
           std::function<void(const Event&)> onEvent, std::string forceItem)
    : centerline_(track.centerline),
      length_(track.length),
      totalLaps_(track.totalLaps ? track.totalLaps : 3),
      onEvent_(std::move(onEvent)),
      forceItem_(std::move(forceItem)),
      rng_(track.seed ? track.seed : 1u) {
  maxLat_ = js_max(0.1, (track.roadWidth ? track.roadWidth : 1) / 2 - LAT_MARGIN);
  sandSpeed_ = track.sandSpeed;
  padHold_ = track.padHold;

  for (const Zone& h : track.hazards)
    hazards_.push_back(Zone{h.s, h.lat, h.radius ? h.radius : OIL_RADIUS});
  for (const PadRt& p : track.pads) {
    if (p.strip) pads_.push_back(PadRt{p.s, p.lat, true, 0, p.halfLen, p.halfWidth});
    else pads_.push_back(PadRt{p.s, p.lat, false, p.radius ? p.radius : PAD_RADIUS, 0, 0});
  }
  // Box rows: Math.round((b.s||0)*100) keyed, row index by first-seen order.
  std::map<long, int> boxRows;
  for (const BoxRt& b : track.boxes) {
    long keyv = (long)js_round((b.s ? b.s : 0) * 100);
    auto it = boxRows.find(keyv);
    int row;
    if (it == boxRows.end()) { row = (int)boxRows.size(); boxRows[keyv] = row; }
    else row = it->second;
    boxes_.push_back(BoxRt{b.s, b.lat, b.radius ? b.radius : BOX_RADIUS, 0, row});
  }
  for (const PoleRt& p : track.poles)
    poles_.push_back(PoleRt{p.s, p.lat, p.radius ? p.radius : 0.45});
  for (const BananaRt& b : track.bananas)
    bananas_.push_back(BananaRt{++bananaSeq_, b.s, b.lat, Id::None(), 0, true, 0, false});
  kickers_ = track.kickers;
  // Crest curvature: how fast the tangent turns away from the deck's up,
  // differenced across CURV_PROBE either side. Positive over a hill; negative
  // in a dip and all the way round a loop, which is why loops never launch.
  // Taken along the ASPHALT's centre (Frame::asphaltMid), per ITS arclength:
  // where one side carries more strip the centre line stands off it, on a
  // bend's outside, where it runs longer than the road the cars drive and so
  // reads every crest flatter.
  {
    int n = (int)std::ceil(length_ / CREST_STEP);
    crestK_.resize(n);
    const auto asphaltAt = [&](double s) {
      const Frame g = centerline_->sampleAt(s);
      return g.pos.clone().addScaledVector(g.lateral, g.asphaltMid());
    };
    const auto tangentAt = [&](const Frame& g, double s) {
      if (g.sandL == g.sandR) return g.tangent;
      return asphaltAt(s + CREST_STEP / 2).sub(asphaltAt(s - CREST_STEP / 2)).normalize();
    };
    for (int i = 0; i < n; i++) {
      double s = i * CREST_STEP;
      Frame f = centerline_->sampleAt(s);
      Frame a = centerline_->sampleAt(s - CURV_PROBE);
      Frame b = centerline_->sampleAt(s + CURV_PROBE);
      const double span = (a.sandL == a.sandR && b.sandL == b.sandR && f.sandL == f.sandR)
          ? 2 * CURV_PROBE : asphaltAt(s + CURV_PROBE).distanceTo(asphaltAt(s - CURV_PROBE));
      crestK_[i] = tangentAt(a, s - CURV_PROBE).sub(tangentAt(b, s + CURV_PROBE)).dot(f.up) / span;
    }
  }

  for (size_t i = 0; i < players.size(); i++) {
    const PlayerDesc& desc = players[i];
    Stats st = normStats(desc.hasStats ? desc.stats : Stats{});
    int row = (int)(i / 2);
    double lane = (i % 2 == 0 ? -1.0 : 1.0) * js_min(maxLat_ * 0.6, 0.5);
    auto c = std::make_unique<Car>();
    c->id = desc.id;
    c->bot = desc.bot;
    c->totalS = -(2.5 + row * 1.6);
    c->lat = lane;
    c->rank = (int)i + 1;
    c->accel = ACCEL * st.accel;
    c->vmax = VMAX * st.vmax;
    c->turn = TURN_RATE * st.turn;
    c->mass = st.mass;
    c->halfLen = st.halfLen;
    c->halfWid = st.halfWid;
    cars_.push_back(std::move(c));
  }
  recomputePoses();
  rank();
}

// ---- input / lifecycle -------------------------------------------------------
// A freshly loaded controller starts both counters at zero. Establish that
// baseline without synthesizing either button press or discarding a real one.
void Game::resetActionCounters(const Id& id) {
  if (Car* c = find(id)) {
    c->useSeq = 0;
    c->driftSeq = 0;
  }
}

static void applyInput(Car& car, const Input& msg) {
  if (msg.hasS) car.steer = js_max(-1.0, js_min(1.0, msg.s));
  if (msg.hasB) car.brake = js_max(0.0, js_min(1.0, msg.b));
  if (msg.hasU && msg.u != car.useSeq) { car.useSeq = msg.u; car.wantUse = true; }
  if (msg.hasH) car.itemHeld = msg.h != 0;
  if (msg.hasD && msg.d != car.driftSeq) { car.driftSeq = msg.d; car.wantDrift = true; }
}

void Game::processInput(const Id& id, const Input& msg) {
  Car* c = find(id);
  if (c && !c->finished) applyInput(*c, msg);
}

static long indexOfId(const std::vector<Id>& v, const Id& id) {
  for (size_t i = 0; i < v.size(); i++) if (v[i] == id) return (long)i;
  return -1;
}

bool Game::removeCar(const Id& id) {
  auto it = std::find_if(cars_.begin(), cars_.end(),
                         [&](const std::unique_ptr<Car>& c) { return c->id == id; });
  if (it == cars_.end()) return false;
  dropCarried(**it);
  cars_.erase(it);
  long i = indexOfId(finishedOrder_, id);
  if (i >= 0) finishedOrder_.erase(finishedOrder_.begin() + i);
  rank();
  return true;
}

bool Game::setCarStats(const Id& id, const Stats& stats) {
  Car* c = find(id);
  if (!c) return false;
  Stats st = normStats(stats);
  c->accel = ACCEL * st.accel;
  c->vmax = VMAX * st.vmax;
  c->turn = TURN_RATE * st.turn;
  c->mass = st.mass;
  c->halfLen = st.halfLen;
  c->halfWid = st.halfWid;
  return true;
}

bool Game::rekeyCar(const Id& oldId, const Id& newId) {
  if (oldId == newId) return false;
  auto it = std::find_if(cars_.begin(), cars_.end(),
                         [&](const std::unique_ptr<Car>& c) { return c->id == oldId; });
  if (it == cars_.end() || find(newId)) return false;
  // Map delete + set: move the car to the TAIL of the order, keeping all state.
  std::unique_ptr<Car> car = std::move(*it);
  cars_.erase(it);
  car->id = newId;
  cars_.push_back(std::move(car));
  // Keeping the finished board's ids in step. UNOBSERVABLE as the code stands,
  // and deliberately kept anyway — checked 2026-07-29 rather than assumed, so
  // that nobody has to work it out twice:
  //   finishedOrder_ is read in exactly two places, raceOver() and the finish
  //   event's rank, and BOTH use only its size, which a rename cannot change.
  //   getResults() sorts cars_ and never looks at it. The one guard that reads
  //   the ids, forceFinish's dedup, sits behind `if (c->finished) return false`
  //   — and a rekeyed car carries its finished flag — so it is unreachable too.
  // So there is no test that can catch this line going missing, and one was
  // written and then deleted for exactly that reason: it passed with the line
  // removed, which is worse than no test. Keep it as the invariant it states;
  // if finishedOrder_ ever grows a reader that cares about ORDER or IDENTITY,
  // this becomes load-bearing and gateable on the same commit.
  long fi = indexOfId(finishedOrder_, oldId);
  if (fi != -1) finishedOrder_[fi] = newId;
  for (auto& b : bananas_) if (b.owner == oldId) b.owner = newId;
  for (auto& r : rockets_) { if (r.owner == oldId) r.owner = newId; if (r.targetId == oldId) r.targetId = newId; }
  return true;
}

bool Game::carFinished(const Id& id, bool& out) const {
  Car* c = find(id);
  if (!c) return false;
  out = c->finished;
  return true;
}

// ---- boundary / staging ------------------------------------------------------
bool Game::driveBot(const Id& id, AiController& ai, Input* out) {
  Car* c = find(id);
  if (!c || c->finished) return false;  // pose always present after ctor
  Input m = ai.drive(*c, *centerline_, *this);
  if (out) *out = m;
  applyInput(*c, m);
  return true;
}

bool Game::giveItem(const Id& id, const std::string& item, bool hasTCatch, double tCatch) {
  Car* c = find(id);
  if (!c) return false;
  c->item = item;  // "" clears
  c->pickupAge = 999;
  if (hasTCatch) c->tCatch = tCatch;
  return true;
}

bool Game::useItem(const Id& id) {
  Car* c = find(id);
  if (!c || c->item.empty()) return false;
  useItemImpl(*c);
  return true;
}

bool Game::forceFinish(const Id& id, bool hasTime, double time) {
  Car* c = find(id);
  if (!c || c->finished) return false;
  c->finished = true;
  c->finishTimeNull = false;
  c->finishTime = hasTime ? time : elapsed_;
  if (indexOfId(finishedOrder_, id) < 0) finishedOrder_.push_back(id);
  rank();
  return true;
}

long Game::stageBanana(double s, double lat) {
  BananaRt b{++bananaSeq_, wrap_s(s, length_), lat, Id::None(), 0, false, 0, false};
  bananas_.push_back(b);
  return b.id;
}

long Game::stageRocket(double s, double lat, double v, Id owner) {
  RocketRt r{++rocketSeq_, s, lat, owner, Id::None(), 0, v, false};
  rockets_.push_back(r);
  return r.id;
}

// ---- geometry helpers --------------------------------------------------------
double Game::curbLimit(double width) const {
  return (!std::isnan(width)) ? js_max(0.1, width / 2 - LAT_MARGIN) : maxLat_;
}
Game::HalfExtents Game::halfExtents(const Car& c) const {
  if (c.monsterT > 0) return {MONSTER_HALF_LEN, MONSTER_HALF_WID};
  return {c.halfLen, c.halfWid};
}

// The wheels as shares of the half-extents: the track and the wheelbase.
static const double WHEEL_TRACK = 0.85, WHEEL_BASE = 0.7;
double Game::stripShare(const Car& c) const {
  if (!centerline_ || c.h >= AIR_MIN) return 0;
  const Frame f = centerline_->sampleAt(c.totalS);
  if (!(f.sandL > 0) && !(f.sandR > 0)) return 0;
  const HalfExtents e = halfExtents(c);
  const double yaw = bodyYaw(c), across = e.wid * WHEEL_TRACK * dmath::cos(yaw),
               along = e.len * WHEEL_BASE * dmath::sin(yaw);
  int on = 0;
  for (const double a : { -across, across })
    for (const double b : { -along, along }) {
      const double lat = c.lat + a + b;
      if (std::fabs(lat - f.asphaltMid()) > f.asphaltHalf() && f.sandOn(lat) > 0) on++;
    }
  return on / 4.0;
}

// The yaw the body is DRAWN at, and so the one it collides at: the heading plus
// the drift's slip. The slip is cosmetic to the travel but not to the shape —
// at full slide it swings the tail about 13 cm past the heading's rectangle,
// which is how the rear wheels went through the outer kerb. The spin stays
// out: see cacheColFrame.
double Game::bodyYaw(const Car& c) const { return c.heading + c.slip; }

Game::FP Game::footprint(const Car& c) const {
  HalfExtents e = halfExtents(c);
  double hl = e.len, hw = e.wid;
  double yaw = bodyYaw(c);
  double ch = std::fabs(dmath::cos(yaw)), sh = std::fabs(dmath::sin(yaw));
  return {hl * sh + hw * ch, hw};
}

// The curb as a POSITION constraint: pin the car inside it and say whether it
// had to. Split out of clampCurb because the collision passes have to re-pin
// between sweeps (see resolveCollisions) and must not bill the wall each time.
bool Game::pinCurb(Car& c) {
  double base = c.curbLimSet ? c.curbLim : maxLat_;
  FP fpt = footprint(c);
  double lim = js_max(0.05, base - (fpt.side - fpt.restSide));
  if (c.lat <= lim && c.lat >= -lim) return false;
  c.lat = c.lat > 0 ? lim : -lim;
  if (c.h < AIR_MIN) c.onWall = true;
  return true;
}

// What touching the curb COSTS: the rash timer, the speed cap, and the end of
// any shove (a car scraping a barrier must not keep coasting on a gift).
// Nothing in the air: there the road's edge is a guide rail, not a kerb. The
// kerb is low and a jumping car is above it, so a scrape there would be a wall
// nobody can see, and a tilt player cannot aim a landing.
void Game::billCurb(Car& c, double dt) {
  if (c.h >= AIR_MIN) return;
  double cap = c.vmax * WALL_SPEED_FRAC;
  c.wallRashT = WALL_RASH_T;
  c.shoveT = 0;
  c.driftChargeT = c.driftKick = c.driftKickT = 0;
  if (c.v > cap) c.v = js_max(cap, c.v - WALL_DECEL * dt);
}

// The integration's curb: pin the car, turn it along the wall, bill it (in the
// air the turn costs no speed either, see billCurb). The turn lives here and
// not in billCurb, which resolveCollisions also calls AFTER
// its passes: a car turned there would swing its body into a neighbour the
// passes have already separated it from. A car pinned only by a shove is
// billed, not turned; the next frame's pin turns it.
void Game::clampCurb(Car& c, double dt) {
  if (!pinCurb(c)) return;
  // A positive heading steers toward -lateral, so the angle INTO the wall the
  // car is pinned on is -heading on the +lat side.
  double side = c.lat > 0 ? 1 : -1;
  double into = -c.heading * side;
  if (into > -WALL_PEEL) {
    double turned = js_min((into + WALL_PEEL) * (1 - dmath::exp(-WALL_TURN_RATE * dt)),
                           WALL_TURN_MAX * dt);
    c.heading += turned * side;
    if (c.h < AIR_MIN) c.v *= dmath::exp(-WALL_IMPACT * turned);
  }
  billCurb(c, dt);
}

bool Game::inStrip(const Car& c, const PadRt& z) const {
  double ds = wrap_delta(c.totalS - z.s, length_);
  double dl = c.lat - z.lat;
  return std::fabs(ds) < z.halfLen && std::fabs(dl) < z.halfWidth;
}
bool Game::inZone(const Car& c, double zs, double zlat, double radius) const {
  double ds = wrap_delta(c.totalS - zs, length_);
  double dl = c.lat - zlat;
  return (ds * ds + dl * dl) < radius * radius;
}

// The seconds this car spins for, 0 if it entered no slick. Every car crosses
// the rim, so the distance to the centre says nothing at that moment; the
// lateral offset is where its path runs through the slick, which it crosses too
// fast to steer out of.
double Game::enterZonesOil(Car& c) {
  double spinFor = 0;
  for (int i = 0; i < (int)hazards_.size(); i++) {
    const Zone& z = hazards_[i];
    bool hit = inZone(c, z.s, z.lat, z.radius);
    if (hit) {
      if (!c.oilIn.count(i)) {
        c.oilIn.insert(i);
        auto it = c.oilCd.find(i);
        double cdv = it != c.oilCd.end() ? it->second : 0;
        if (elapsed_ >= cdv) {
          c.oilCd[i] = elapsed_ + OIL_REARM;
          bool clipped = std::fabs(c.lat - z.lat) >= z.radius * OIL_CLIP_FRAC;
          spinFor = js_max(spinFor, clipped ? SPIN_TIME / 2 : SPIN_TIME);
        }
      }
    } else c.oilIn.erase(i);
  }
  return spinFor;
}
bool Game::enterZonesPads(Car& c) {
  bool entered = false;
  for (int i = 0; i < (int)pads_.size(); i++) {
    const PadRt& z = pads_[i];
    bool hit = z.strip ? inStrip(c, z) : inZone(c, z.s, z.lat, z.radius);
    if (hit) {
      if (!c.padIn.count(i)) { c.padIn.insert(i); entered = true; }
    } else c.padIn.erase(i);
  }
  return entered;
}

void Game::computeCatchUp(double dt) {
  double lead = -INF, tail = INF;
  int n = 0;
  for (const auto& c : cars_) {
    if (c->finished) continue;
    n++;
    if (c->totalS > lead) lead = c->totalS;
    if (c->totalS < tail) tail = c->totalS;
  }
  if (!n) return;
  double denom = js_max(lead - tail, SPREAD_REF_FRAC * length_);
  double k = 1 - dmath::exp(-dt / T_TAU);
  for (const auto& c : cars_) {
    if (c->finished) { c->tRaw = 0; c->tCatch = 0; continue; }
    double raw = (lead - c->totalS) / denom;
    raw = raw < 0 ? 0 : raw > 1 ? 1 : raw;
    c->tRaw = raw;
    c->tCatch += (raw - c->tCatch) * k;
  }
}

void Game::tickProps(double dt) {
  for (auto& b : boxes_) if (b.cooldown > 0) b.cooldown = js_max(0.0, b.cooldown - dt);
}

void Game::applyPad(Car& c) {
  double mul = PAD_BOOST_MIN + (PAD_BOOST_MAX - PAD_BOOST_MIN) * c.tRaw;
  c.boostMul = js_max(c.boostMul, mul);
  c.boostT = js_max(c.boostT, padHold_);
}

void Game::enterBox(Car& c) {
  if (boxes_.empty()) return;
  for (int i = 0; i < (int)boxes_.size(); i++) {
    BoxRt& b = boxes_[i];
    bool inside = b.cooldown <= 0 && inZone(c, b.s, b.lat, b.radius);
    if (inside && !c.boxIn.count(i)) {
      c.boxIn.insert(i);
      if (c.rowIn.count(b.row)) continue;
      c.rowIn[b.row] = i;
      if (!c.finished || c.item.empty()) {
        c.item = roll(placeT(c));
        c.pickupAge = 0;
      }
      b.cooldown = BOX_RESPAWN;
      Event e; e.type = "pickup"; e.id = c.id; e.item = c.item; e.finished = c.finished; emit(e);
    } else if (!inside) { c.boxIn.erase(i); }
  }
  if (!c.rowIn.empty()) {
    for (auto it = c.rowIn.begin(); it != c.rowIn.end();) {
      const BoxRt& rb = boxes_[it->second];
      if (std::fabs(wrap_delta(c.totalS - rb.s, length_)) > rb.radius) it = c.rowIn.erase(it);
      else ++it;
    }
  }
}

double Game::placeT(const Car& c) const {
  int n = (int)cars_.size();
  return n > 1 ? (double)(c.rank - 1) / (n - 1) : 0;
}

std::string Game::roll(double t) {
  if (!forceItem_.empty()) return forceItem_;
  // From the table, not retyped from it. The JS this was ported from wrote
  // `ITEM_PLACE_TABLE.length - 1`; the port turned that into a literal 8, so a
  // ninth tier would have been unindexable and every corpus would have stayed
  // green while its author believed it had been added.
  int last = (int)(sizeof(ITEM_PLACE_TABLE) / sizeof(ITEM_PLACE_TABLE[0])) - 1;
  int idx = (int)js_max(0.0, js_min((double)last, js_round(t * last)));
  const int* row = ITEM_PLACE_TABLE[idx];
  double total = 0; for (int i = 0; i < 4; i++) total += row[i];
  double r = rng_.next() * total;
  for (int i = 0; i < 4; i++) { r -= row[i]; if (r <= 0) return ITEM_IDS[i]; }
  return ITEM_IDS[3];
}

Car* Game::nextCarAhead(const Car& c) {
  double L = length_;
  Car* best = nullptr;
  double bestGap = INF;
  for (const auto& o : cars_) {
    if (o.get() == &c) continue;
    double fwd = wrap_s(o->totalS - c.totalS, L);
    if (fwd >= ROCKET_TARGET_MIN && fwd < bestGap) { bestGap = fwd; best = o.get(); }
  }
  return best;
}

double Game::rocketClearance(const RocketRt& r) const {
  const Car* target = r.targetId.isNull() ? nullptr : find(r.targetId);
  return target ? js_max(0.0, wrap_s(target->totalS - r.s, length_) - ROCKET_HIT) : INF;
}

double Game::rocketArmingProgress(const RocketRt& r) const {
  return js_min(1.0, r.life / ROCKET_MIN_LIFE);
}

// Dropped ON the rear bumper, not clear of it: a tailgater a nose behind is
// already over anything further back, and would spin on a banana it never saw.
void Game::bananaDropPoint(const Car& c, double& s, double& lat) const {
  double back = halfExtents(c).len;
  Frame f = centerline_->sampleAt(c.totalS);
  Vec3 fwd = f.tangent.clone().applyAxisAngle(f.up, c.heading);
  Vec3 world = f.pos.clone().addScaledVector(f.lateral, c.lat).addScaledVector(fwd, -back);
  ProjectResult hit = centerline_->projectNear(world, c.totalS, back + 0.5, &f);
  double lim = curbLimit(hit.frame.width);
  lat = js_max(-lim, js_min(lim, hit.lat));
  s = wrap_s(hit.s, length_);
}

void Game::useItemImpl(Car& c) {
  { Event e; e.type = "item_use"; e.id = c.id; e.item = c.item; emit(e); }
  if (c.item == "boost") {
    double t = js_max(0.0, js_min(1.0, c.tCatch));
    c.boostMul = js_max(c.boostMul, BOOST_ITEM_MUL);
    c.boostT = js_max(c.boostT, BOOST_ITEM_DUR_MIN + (BOOST_ITEM_DUR_MAX - BOOST_ITEM_DUR_MIN) * t);
  } else if (c.item == "banana") {
    double s, lat;
    bananaDropPoint(c, s, lat);
    BananaRt dropped{++bananaSeq_, s, lat, c.id, elapsed_ + BANANA_OWNER_IMMUNE, false, 0, false};
    // Used with the button down, it rides the bumper instead, never armed
    // against its carrier (dropCarried arms it on the release).
    if (c.itemHeld) { dropCarried(c); dropped.carried = true; dropped.armAt = INF; c.trailing = true; }
    bananas_.push_back(dropped);
  } else if (c.item == "rocket") {
    Car* target = nextCarAhead(c);
    double fwd = target ? wrap_s(target->totalS - c.totalS, length_) : INF;
    double ahead = js_min(ROCKET_LAUNCH_AHEAD, js_max(0.0, (fwd - ROCKET_HIT) * 0.5));
    rockets_.push_back(RocketRt{++rocketSeq_, c.totalS + ahead, c.lat, c.id,
                                target ? target->id : Id::None(), 0, c.v, false});
  } else if (c.item == "monster") {
    double t = js_max(0.0, js_min(1.0, c.tCatch));
    c.monsterT = MONSTER_DUR_MIN + (MONSTER_DUR_MAX - MONSTER_DUR_MIN) * t;
  }
  c.item = "";
}

// Lets go of the banana this car carries where it is now, armed against its
// owner from here as one dropped on the press is.
void Game::dropCarried(Car& c) {
  if (!c.trailing) return;
  c.trailing = false;
  for (auto& b : bananas_) {
    if (!b.carried || b.owner != c.id) continue;
    b.carried = false;
    b.armAt = elapsed_ + BANANA_OWNER_IMMUNE;
  }
}

// After the collision passes, so a carried banana sits on the bumper of the car
// as it is drawn.
void Game::carryBananas() {
  for (auto& b : bananas_) {
    if (!b.carried) continue;
    if (const Car* c = find(b.owner)) bananaDropPoint(*c, b.s, b.lat);
  }
}

bool Game::enterBanana(Car& c) {
  if (bananas_.empty()) return false;
  bool hit = false;
  for (auto& b : bananas_) {
    if (b.hit) continue;
    if (elapsed_ < b.liveAt) continue;
    if (b.id > bananaSeqAtStep_) continue;  // dropped this step: show it for a frame first
    if (b.owner == c.id && elapsed_ < b.armAt) continue;
    if (inZone(c, b.s, b.lat, BANANA_RADIUS)) {
      hit = true;
      if (b.respawn) b.liveAt = elapsed_ + BOX_RESPAWN;
      else b.hit = true;
      // Hit off a bumper, it is gone from there too.
      if (b.carried) if (Car* o = find(b.owner)) o->trailing = false;
    }
  }
  if (hit) bananas_.erase(std::remove_if(bananas_.begin(), bananas_.end(),
                                         [](const BananaRt& b) { return b.hit; }),
                          bananas_.end());
  return hit;
}

void Game::spinOut(Car& c, const std::string& cause) {
  c.spin = 0;
  c.spinT = SPIN_TIME;
  c.boostT = 0; c.boostMul = 1;
  Event e; e.type = "spin"; e.id = c.id; e.cause = cause; emit(e);
}

// Bounded: the renderer reads each entry on the next frame, and more than a
// handful going off in one frame is more than it draws anyway.
void Game::detonate(Id car, double s, double lat) {
  if (detonations_.size() >= 8) detonations_.erase(detonations_.begin());
  detonations_.push_back({elapsed_, car, s, lat});
}

void Game::stepRockets(double dt) {
  if (rockets_.empty()) return;
  double L = length_;
  for (auto& r : rockets_) {
    r.life += dt;
    Car* t = r.targetId.isNull() ? nullptr : find(r.targetId);
    if (t) {
      double fwd = wrap_s(t->totalS - r.s, L);
      double reach = js_max(0.0, fwd - ROCKET_HIT);
      double close = js_min(ROCKET_CRUISE, ROCKET_IMPACT + reach * ROCKET_APPROACH_K);
      double vWant = js_max(0.0, t->v) + close;
      double accel = vWant > r.v ? ROCKET_ACCEL : ROCKET_DECEL;
      r.v += js_max(-accel * dt, js_min(accel * dt, vWant - r.v));
      r.s += js_min(r.v * dt, fwd);
      r.lat += (t->lat - r.lat) * js_min(1.0, ROCKET_HOME * dt);
      if (fwd <= ROCKET_HIT && r.life >= ROCKET_MIN_LIFE) {
        spinOut(*t, "rocket");
        detonate(t->id, 0, 0);
        r.hit = true;
      }
    } else {
      r.targetId = Id::None();
      r.v += js_max(-ROCKET_DECEL * dt, js_min(ROCKET_ACCEL * dt, ROCKET_WHIFF_SPEED - r.v));
      r.s += r.v * dt;
    }
    if (!r.hit && r.life > ROCKET_LIFE) {
      Event e; e.type = "rocket_expire"; e.id = Id::Num(r.id); e.s = wrap_s(r.s, L); e.lat = r.lat; emit(e);
      detonate(Id::None(), e.s, e.lat);
      r.hit = true;
    }
  }
  bool any = false;
  for (auto& r : rockets_) if (r.hit) any = true;
  if (any) rockets_.erase(std::remove_if(rockets_.begin(), rockets_.end(),
                                         [](const RocketRt& r) { return r.hit; }),
                          rockets_.end());
}

// ---- collisions --------------------------------------------------------------
// Add a track-frame impulse to a car that stores its velocity as (speed along
// heading, lateral rate). The decomposition is exact and unique — v gains
// dS/cos(heading) — so the divisor is not a bug, it is what a body constrained
// to travel along its heading must gain to match a given longitudinal push.
// It is still bad contact: at the heading cap the gain is 3.2x and an angled
// scrum pings. IMPULSE_COS_FLOOR caps it, and the momentum past the cap is
// dropped rather than redirected, which is the damping an angled hit wants.
void Game::applyImpulse(Car& c, double dS, double dL) {
  double sh = dmath::sin(c.heading);
  double gain = 1.0 / js_max(IMPULSE_COS_FLOOR, dmath::cos(c.heading));
  double v = js_max(0.0, c.v + dS * gain);
  c.vlat = c.vlat + dL + (v - c.v) * sh;   // before c.v moves: the term reads the OLD speed
  c.v = v;
}

// ---- the collision frame -----------------------------------------------------
// The collider works in WORLD metres, not in (s, lat).
//
// (s, lat) is not a Cartesian plane and treating it as one was wrong three ways
// at once: a metre of arc is (1 - lat*k) metres of ground, two cars a car-length
// apart sit in track frames rotated by k*ds, and the line between them bows off
// the tangent by the corner's sagitta. On cloverleaf, whose centreline turns
// inside its own half-width, all three are first-order. Correcting them one at a
// time traded misses for phantom contacts — an invisible bump reaching a
// half-car past touching — because a half-corrected frame is not any geometry.
// Measuring in the world costs nothing extra: the track frame is cached once per
// car per step from the frame the integration already sampled, and the pair loop
// that used to spend eight sin/cos on footprint() and yaw now spends none.
void Game::cacheColFrame(Car& c, const Frame& f) {
  c.colPos = f.pos;
  c.colTan = f.tangent;
  c.colLat = f.lateral;
  c.colS = c.totalS;
  // The body follows the DRAWN yaw (bodyYaw: heading plus the drift's slip),
  // never the spin: a spin-out is drawn, not driven (the car still travels
  // along its heading), and a rectangle turning with it would pulse its reach
  // by a quarter metre, shoving anything in contact four times a second. The
  // slip is slow and bounded, so the rectangle it turns is the one on screen.
  c.colFwd = f.tangent.clone().applyAxisAngle(f.up, bodyYaw(c));
  c.colRight = c.colFwd.clone().cross(f.up);
  // Curvature IN THE ROAD PLANE — the only component that stretches a lateral
  // offset. d(lateral)/ds . tangent is -k by construction; a loop's vertical
  // curvature falls out of it, which is correct, since a barrel roll does not
  // change how far apart two cars beside each other are.
  Frame probe = centerline_->sampleAt(c.totalS + CURV_PROBE);
  double curv = -probe.lateral.sub(f.lateral).dot(f.tangent) / CURV_PROBE;
  c.colRib = js_max(RIBBON_SCALE_MIN, js_min(RIBBON_SCALE_MAX, 1 - c.lat * curv));
}

// Where the car is right now. The cached frame is the one sampled at colS, so
// any totalS the collision passes have since added is walked off along the
// tangent — a correction of a few centimetres, where that is exact enough.
Vec3 Game::colWorld(const Car& c) const {
  return c.colPos.clone()
      .addScaledVector(c.colLat, c.lat)
      .addScaledVector(c.colTan, (c.totalS - c.colS) * c.colRib);
}

// SAT between the two bodies, run in A's ground plane: four axes, because two
// rectangles have two distinct normals each. Returns a WORLD normal pointing
// from a to b, and the depth along it.
Game::Hit Game::satRects(const Car& a, const Car& b) const {
  HalfExtents ea = halfExtents(a), eb = halfExtents(b);
  double hla = ea.len, hwa = ea.wid;
  double hlb = eb.len, hwb = eb.wid;
  // b's body axes as seen in a's plane. Normalized because the two cars' ground
  // planes tilt apart on a bank or a crest, which shortens the projection.
  Vec3 d = colWorld(b).sub(colWorld(a));
  double dx = d.dot(a.colFwd), dy = d.dot(a.colRight);
  double ubx = b.colFwd.dot(a.colFwd), uby = b.colFwd.dot(a.colRight);
  double ul = std::sqrt(ubx * ubx + uby * uby);
  if (ul < 1e-9) return {false, Vec3(), 0};   // b stands on end relative to a
  ubx /= ul; uby /= ul;
  double wbx = -uby, wby = ubx;               // +90 degrees, matching fwd x up
  double axes[8] = {1, 0, 0, 1, ubx, uby, wbx, wby};
  double pen = INF, nx = 0, ny = 0;
  for (int i = 0; i < 8; i += 2) {
    double xS = axes[i], xL = axes[i + 1];
    double ra = hla * std::fabs(xS) + hwa * std::fabs(xL);
    double rb = hlb * std::fabs(ubx * xS + uby * xL) + hwb * std::fabs(wbx * xS + wby * xL);
    double sep = dx * xS + dy * xL;
    double overlap = ra + rb - std::fabs(sep);
    if (overlap <= 0) return {false, Vec3(), 0};
    if (overlap < pen) {
      pen = overlap;
      if (sep >= 0) { nx = xS; ny = xL; }
      else { nx = -xS; ny = -xL; }
    }
  }
  Vec3 n = a.colFwd.clone().multiplyScalar(nx).addScaledVector(a.colRight, ny);
  return {true, n, pen};
}

// A world displacement, written back into the car's own (totalS, lat). The
// arc step divides the ribbon out again: `push` is ground metres, totalS is
// centreline metres.
void Game::separate(Car& c, const Vec3& push) {
  c.totalS += push.dot(c.colTan) / c.colRib;
  c.lat += push.dot(c.colLat);
}

// A world impulse, resolved into the track components applyImpulse speaks.
void Game::applyWorldImpulse(Car& c, const Vec3& imp) {
  applyImpulse(c, imp.dot(c.colTan), imp.dot(c.colLat));
}

// Spin the victim out and knock it off the monster's line: away from the side
// the monster is on, or toward the road's middle when they are dead in line.
void Game::monsterHit(const Car& m, Car& v) {
  spinOut(v, "monster");
  double side = v.lat - m.lat;
  if (side == 0) side = -v.lat;
  v.vlat += side < 0 ? -MONSTER_KNOCK : MONSTER_KNOCK;
}

bool Game::collidePair(Car& a, Car& b) {
  // Broadphase in world metres: one subtraction and a length, no trigonometry.
  // Each car contributes its own longer half-extent, and the sum is doubled —
  // comfortably past the diagonals it stands in for, which is the only property
  // a reject needs.
  HalfExtents ea = halfExtents(a), eb = halfExtents(b);
  double reach = (js_max(ea.len, ea.wid) + js_max(eb.len, eb.wid)) * 2;
  Vec3 d = colWorld(b).sub(colWorld(a));
  if (d.lengthSq() >= reach * reach) return false;
  Hit hit = satRects(a, b);
  if (!hit.hit) return false;

  bool aMon = a.monsterT > 0, bMon = b.monsterT > 0;
  if (aMon && !bMon && b.spinT <= 0) monsterHit(a, b);
  if (bMon && !aMon && a.spinT <= 0) monsterHit(b, a);

  double massA = aMon ? a.mass * MONSTER_MASS_MUL : a.mass;
  double massB = bMon ? b.mass * MONSTER_MASS_MUL : b.mass;
  double invA = 1 / massA, invB = 1 / massB, invSum = invA + invB;
  double aShare = invA / invSum;
  double bShare = invB / invSum;

  // Solid is solid: the whole remaining overlap, every pass. Under-relaxing it
  // only leaves depth for the next frame to inherit; the passes are what carry
  // convergence when a third car is in the way.
  double push = js_max(0.0, hit.pen - COLLIDE_SLOP);
  separate(a, hit.n.clone().multiplyScalar(-push * aShare));
  separate(b, hit.n.clone().multiplyScalar(push * bShare));

  // World velocities, so a pair whose track frames have turned apart still
  // exchanges momentum along the real contact normal.
  Vec3 va = a.colTan.clone().multiplyScalar(a.v * dmath::cos(a.heading))
                .addScaledVector(a.colLat, -a.v * dmath::sin(a.heading) + a.vlat);
  Vec3 vb = b.colTan.clone().multiplyScalar(b.v * dmath::cos(b.heading))
                .addScaledVector(b.colLat, -b.v * dmath::sin(b.heading) + b.vlat);
  double vrel = vb.sub(va).dot(hit.n);
  if (vrel < 0) {
    // Dead below RESTITUTION_MIN_CLOSE: queueing traffic must hold contact.
    // A monster never bounces off a car: it ploughs, and the knock clears the
    // victim. Two monsters bounce like any pair.
    double e = (aMon == bMon && -vrel >= RESTITUTION_MIN_CLOSE) ? RESTITUTION : 0.0;
    double j = -(1 + e) * vrel / invSum;
    double va0 = a.v, vb0 = b.v;
    applyWorldImpulse(a, hit.n.clone().multiplyScalar(-j * invA));
    applyWorldImpulse(b, hit.n.clone().multiplyScalar(j * invB));
    // Whoever the contact SPED UP holds the gift on the gentle bleed.
    if (a.v > va0) a.shoveT = SHOVE_GRACE;
    if (b.v > vb0) b.shoveT = SHOVE_GRACE;
  }
  return true;
}

// A pole is a static circle standing on the road. Same world frame as the pair
// collider: the pole's centre is expressed in the car's own body axes, clamped
// to the rectangle, and the residual is the contact.
bool Game::collidePole(Car& c, const PoleRt& p) {
  HalfExtents e = halfExtents(c);
  double hl = e.len, hw = e.wid;
  // The pole's world position. Its frame never moves, so this is the car's
  // cached frame walked to the pole's arclength — near enough over the metre or
  // so a contact spans, and it costs no sample.
  Vec3 poleW = c.colPos.clone()
                   .addScaledVector(c.colTan, wrap_delta(p.s - c.colS, length_) * c.colRib)
                   .addScaledVector(c.colLat, p.lat);
  Vec3 d = poleW.sub(colWorld(c));
  double reach = hl + hw + p.radius;
  if (d.lengthSq() >= reach * reach) return false;
  double lx = d.dot(c.colFwd), ly = d.dot(c.colRight);
  double qx = js_max(-hl, js_min(hl, lx));
  double qy = js_max(-hw, js_min(hw, ly));
  double ex = lx - qx, ey = ly - qy;
  double d2 = ex * ex + ey * ey;
  if (d2 >= p.radius * p.radius) return false;
  double nx, ny, pen;
  if (d2 > 1e-6) {
    double dist = std::sqrt(d2);
    nx = -ex / dist; ny = -ey / dist;
    pen = p.radius - dist;
  } else {
    // The pole's centre is INSIDE the rectangle: push out the nearest face.
    double bx = hl - std::fabs(lx), by = hw - std::fabs(ly);
    nx = 0; ny = 0;
    if (bx <= by) { nx = lx > 0 ? -1 : 1; pen = p.radius + bx; }
    else { ny = ly > 0 ? -1 : 1; pen = p.radius + by; }
  }
  // A NOSE-ON hit glances off toward the side the car is on, so it slides round
  // the pole instead of pinning there while the player holds straight: the
  // wall's peel (WALL_TURN), for a post.
  if (std::fabs(nx) > std::fabs(ny)) {
    // Dead in line, the glance goes toward the road's middle: the pole's side
    // of the track, in the car's own left/right.
    const double towardMiddle = p.lat > 0 ? -1.0 : 1.0;
    const double rightIsPlusLat = c.colLat.dot(c.colRight) >= 0 ? 1.0 : -1.0;
    const double side = std::fabs(ly) > POLE_GLANCE_TIE ? (ly > 0 ? -1.0 : 1.0)
        : towardMiddle * rightIsPlusLat;
    ny += side * POLE_GLANCE;
    double len = std::sqrt(nx * nx + ny * ny);
    nx /= len; ny /= len;
  }
  Vec3 n = c.colFwd.clone().multiplyScalar(nx).addScaledVector(c.colRight, ny);
  separate(c, n.clone().multiplyScalar(pen));
  Vec3 v = c.colTan.clone().multiplyScalar(c.v * dmath::cos(c.heading))
               .addScaledVector(c.colLat, -c.v * dmath::sin(c.heading) + c.vlat);
  double vn = v.dot(n);
  if (vn < 0) {
    applyWorldImpulse(c, n.clone().multiplyScalar(-vn));
    if (c.v < POLE_MIN_KEEP * c.vmax) c.v = POLE_MIN_KEEP * c.vmax;
  }
  c.vlat = 0;
  // A head-on hit kills a boost; a graze down the flank does not.
  if (std::fabs(n.dot(c.colTan)) > 0.6) { c.boostT = 0; c.boostMul = 1; }
  c.onWall = true;
  return true;
}

void Game::resolveCollisions(double dt) {
  // A finished car is a ghost to the racing pack — a coasting winner must never
  // block or deflect a car still fighting for its result — but solid to the
  // other finished cars, so the victory lap doesn't overlap. Poles stay
  // ghosted after the line: the autopilot never aims at one, and nothing a
  // pole hit protects still matters.
  std::vector<Car*>& list = carScratch_;
  list.clear();
  for (const auto& c : cars_) list.push_back(c.get());
  // Relaxation: one sweep resolved pair (0,1) by burying car 0 in car 2 and
  // nothing looked again, so a start-line scrum stayed interpenetrated for
  // whole frames. Each pass re-tests against what the last one left. The
  // impulse is self-limiting (see COLLIDE_PASSES), so this converges the
  // geometry without pumping the velocities.
  for (Car* c : list) c->curbHit = false;
  for (int pass = 0; pass < COLLIDE_PASSES; pass++) {
    // A contact-free sweep leaves every input to the next sweep unchanged.
    // Always visit every pair and pole, even after the first hit.
    bool touched = false;
    for (size_t i = 0; i < list.size(); i++)
      for (size_t j = i + 1; j < list.size(); j++)
        if (list[i]->finished == list[j]->finished
            && std::fabs(list[i]->h - list[j]->h) < AIR_CLEAR)
          touched |= collidePair(*list[i], *list[j]);
    if (!poles_.empty())
      for (Car* c : list)
        if (!c->finished)
          for (const PoleRt& p : poles_) touched |= collidePole(*c, p);
    // The curb is a constraint like any other and belongs INSIDE the loop.
    // Clamped only at the end, two cars pinned on the same wall stayed buried
    // in each other: the sweep separated them laterally, the clamp put them
    // straight back, and no pass was left to find the escape along the road.
    // That was every worst overlap on the catalogue.
    for (Car* c : list) {
      if (pinCurb(*c)) {
        c->curbHit = true;
        touched = true;
      }
    }
    if (!touched) break;
  }
  // Billed once, however many passes had to pin: the wall costs what it costs.
  for (Car* c : list) if (c->curbHit) billCurb(*c, dt);
}

Pose carPose(Centerline& cl, double totalS, double lat, double heading, double h,
             double halfLen) {
  Frame f = cl.sampleAt(totalS);
  Vec3 up = f.up;
  Vec3 forward;
  Frame fR = cl.sampleAt(totalS - halfLen);
  Frame fF = cl.sampleAt(totalS + halfLen);
  Vec3 chord = fF.pos.addScaledVector(fF.lateral, lat)
                   .sub(fR.pos.addScaledVector(fR.lateral, lat));
  if (cl.hasInversion()) {
    // Use one pose calculation for the entire lap on tracks with inversions
    // so the car stays aligned through each transition. The inside
    // rail is much shorter than the centreline, so its pitch cannot be
    // estimated from centreline twist alone. Use the actual axle chord
    // across the bank transition, then steer in that plane.
    Vec3 normal = f.lateral.clone().cross(chord);
    if (normal.dot(f.up) > 1e-6) up = normal.normalize();
    forward = up.clone().cross(f.lateral).applyAxisAngle(up, heading);
  } else {
    if (lat > 0.05 || lat < -0.05) {
      Frame f2 = cl.sampleAt(totalS + CURV_PROBE);
      double tau = dmath::atan2(f.up.clone().cross(f2.up).dot(f.tangent), f.up.dot(f2.up)) / CURV_PROBE;
      if (tau > 1e-3 || tau < -1e-3) up = f.up.clone().addScaledVector(f.tangent, lat * tau).normalize();
    }
    forward = f.tangent.clone().applyAxisAngle(f.up, heading);
    double rise = chord.dot(up);
    double run = chord.addScaledVector(up, -rise).length();
    if (run > 1e-6) forward.addScaledVector(up, rise / run).normalize();
  }
  Pose p;
  p.pos = f.pos.clone().addScaledVector(f.lateral, lat);
  p.pos.addScaledVector(up, h);
  p.forward = forward;
  p.up = up;
  return p;
}

void Game::recomputePoses() {
  for (const auto& cp : cars_) {
    Car& c = *cp;
    c.pose = carPose(*centerline_, c.totalS, c.lat, c.heading, c.h, c.halfLen);
  }
}

// The ramp surface under a car: how far up a kicker's wedge it is, or 0 off
// every kicker (the deck itself).
double Game::kickerFloor(double totalS) const {
  for (double k : kickers_) {
    double d = std::fmod(std::fmod(totalS - k, length_) + length_, length_);
    if (d < KICKER_LEN) return KICKER_RISE * d / KICKER_LEN;
  }
  return 0;
}

// The crest curvature under a car's arclength, interpolated in the table.
double Game::crestAt(double totalS) const {
  const std::vector<double>& t = crestK_;
  double x = std::fmod(std::fmod(totalS, length_) + length_, length_) / CREST_STEP;
  int n = (int)t.size();
  int i = (int)x;
  double f = x - i;
  i %= n;
  return t[i] + (t[(i + 1) % n] - t[i]) * f;
}

void Game::rank() {
  std::vector<Car*>& arr = carScratch_;
  arr.clear();
  for (const auto& c : cars_) arr.push_back(c.get());
  std::stable_sort(arr.begin(), arr.end(), raceLess);
  for (size_t i = 0; i < arr.size(); i++) arr[i]->rank = (int)i + 1;
}

// ---- the frame ---------------------------------------------------------------
void Game::stepDrift(Car& c, double dt, bool spinning) {
  // The slide (DRIFT_* above): a player's tap with a steer at speed starts
  // it, the steer debt or a held brake ends it. A bot's car slides by
  // the rules the cups' bot skills were tuned on: its held brake from
  // AI_SLIDE_START, ended by letting go or, at once, by a straightened steer.
  // A tap the car cannot slide on is spent, not kept for later.
  const bool tapped = c.wantDrift;
  c.wantDrift = false;
  if (c.brake <= 0) c.driftSpent = false;
  if (!c.drifting || c.bot || std::fabs(c.steer) >= DRIFT_HOLD_LEAN) c.endDebt = 0;
  else c.endDebt += dt * (DRIFT_HOLD_LEAN - std::fabs(c.steer));
  if (c.finished || spinning) { c.drifting = false; c.driftMix = 0; }
  else if (c.drifting && (c.bot ? c.brake <= 0 : c.brake > 0)) c.drifting = false;
  else if (c.drifting && (c.bot ? std::fabs(c.steer) < BOT_DRIFT_END : c.endDebt >= DRIFT_END_DEBT)) {
    c.drifting = false;
    c.driftSpent = c.bot;
  }
  else if (!c.drifting && (c.bot ? !c.driftSpent && c.brake > 0 : tapped && c.brake <= 0)
           && std::fabs(c.steer) >= (c.bot ? AI_SLIDE_START : DRIFT_START)
           && canStartSlide(c)) {
    c.drifting = true;
    c.driftT = 0;
  }
  if (c.drifting) {
    c.driftMix = js_min(1.0, c.driftMix + dt / DRIFT_ENTER_T);
    c.driftT += dt;
  } else if (c.driftMix > 0) {
    c.driftMix = js_max(0.0, c.driftMix - dt / DRIFT_RELEASE_T);
  }
}

double Game::stepDrive(Car& c, double dt, bool spinning, bool grounded) {
  const bool wasDrifting = c.drifting;
  stepDrift(c, dt, spinning);
  bool boosting = c.boostMul > 1;
  double brakeEff = brakeApplied(c);
  double steerEff = spinning ? 0 : c.steer;
  double steerIn = steerShape(steerEff);
  double scrubEff = boosting ? 0 : STEER_SCRUB * steerIn * steerIn;
  // a slide turns a little tighter (a bot's by its brake), and the scrub is
  // billed on the yaw it actually turns (capped at full lock's): an extra
  // yaw that skipped the scrub let a slide take every corner on less lean
  // and so at more speed
  if (c.drifting) {
    const double plain = scrubEff;
    steerIn *= 1 + (c.bot ? SLIDE_TIGHT * c.brake
                          : SLIDE_TIGHT * dmath::pow(std::fabs(steerEff), DRIFT_TURN_POW));
    const double billed = js_min(1.0, std::fabs(steerIn));
    const double holdStrength = g_driftBoost ? SLIDE_HOLD * 0.96 : SLIDE_HOLD;
    const double hold = js_min(1.0, holdStrength * dmath::pow(c.turn / TURN_RATE, SLIDE_HOLD_POW));
    if (!boosting) scrubEff = STEER_SCRUB * billed * billed * (1 - hold);
    c.slideGain = grounded && !boosting ? js_max(0.0, plain - scrubEff) / STEER_SCRUB : 0;
  }
  // Tyres off the deck scrub nothing: a tilt held through a flight still
  // steers (at AIR_STEER) but costs no speed, so a tilt never slows a car
  // in flight.
  if (!grounded) scrubEff = 0;
  double slipTo = c.driftMix * STEER_SIGN * DRIFT_SLIP * js_max(-1.0, js_min(1.0, steerIn));
  if (slipTo != 0 || c.slip != 0) {
    c.slip += (slipTo - c.slip) * (1 - dmath::exp(-DRIFT_SLIP_RATE * dt));
    if (slipTo == 0 && std::fabs(c.slip) < 1e-3) c.slip = 0;
  }
  double vmaxEff = c.monsterT > 0 ? c.vmax * MONSTER_VMAX_MUL : c.vmax;
  double targetV = vmaxEff * c.boostMul * (1 - brakeEff) * (1 - scrubEff);
  const double strip = c.lat < 0 ? c.sandL : c.sandR;
  c.onSand = strip > 0 && grounded && c.curbLimSet
             && std::fabs(c.lat) > c.curbLim + LAT_MARGIN - strip;
  if (c.onSand && !boosting) targetV *= sandSpeed_;
  if (g_driftBoost) {
    // A flight is no fault: it holds the charge (only tyres on the road
    // build it) and a kick runs on through it.
    const bool clean = !spinning && !c.finished && !c.onSand
        && c.wallRashT <= 0 && !boosting && c.monsterT <= 0;
    if (clean && c.drifting) {
      const double rate = js_max(0.0, js_min(1.0, (std::fabs(c.steer) - DRIFT_CHARGE_FROM)
                                                     / (DRIFT_CHARGE_LEAN - DRIFT_CHARGE_FROM)));
      if (grounded) c.driftChargeT = js_min(DRIFT_CHARGE_FULL, c.driftChargeT + dt * rate);
    } else {
      const double q = driftBoostCharge(c);
      if (clean && wasDrifting && c.brake <= 0 && q > 0) {
        c.driftKick = js_max(c.driftKick, DRIFT_KICK_MAX * q);
        c.driftKickT = js_max(c.driftKickT, DRIFT_KICK_HOLD * q);
      }
      c.driftChargeT = 0;
    }
    // Leave steering scrub in force. This boost doesn't stack with the
    // pad/item boost, which has its own speed and steering rules.
    if (!clean || c.brake > 0) c.driftKick = c.driftKickT = 0;
    else if (c.driftKickT > 0) c.driftKickT = js_max(0.0, c.driftKickT - dt);
    else c.driftKick = js_max(0.0, c.driftKick - DRIFT_KICK_FADE * dt);
    if (c.driftKick > 0) targetV *= 1 + c.driftKick;
  } else {
    c.driftChargeT = c.driftKick = c.driftKickT = 0;
  }
  if (c.wallRashT > 0) {
    c.wallRashT -= dt;
    if (!boosting) {
      double heal = 1 - js_max(0.0, c.wallRashT) / WALL_RASH_T;
      targetV = js_min(targetV, c.vmax * (WALL_SPEED_FRAC + (1 - WALL_SPEED_FRAC) * heal));
    }
  }
  if (spinning) c.v *= dmath::exp(-SPIN_DRAG_RATE * dt);
  else if (c.v < targetV)
    c.v = js_min(targetV, c.v + (boosting || c.driftKick > 0 ? BOOST_ACCEL : c.accel) * dt);
  // A car carried above its targetV by a shove bleeds it off gently, so a
  // rear-end reads as a push rather than as chatter. Off the brake ONLY:
  // contact must never blunt the brakes.
  else c.v = js_max(targetV,
                    c.v - (c.shoveT > 0 && brakeEff <= 0 ? SHOVE_DECEL : BRAKE_DECEL) * dt);

  double authority = steerAuthority(c);
  if (!grounded) authority *= AIR_STEER;
  return c.heading + STEER_SIGN * steerIn * c.turn * authority * dt;
}

void Game::moveCar(Car& c, double dt, double steerHeading) {
  Frame f0 = centerline_->sampleAt(c.totalS);
  Vec3 fwd = f0.tangent.clone().applyAxisAngle(f0.up, steerHeading);
  Vec3 world = f0.pos.clone()
                   .addScaledVector(f0.lateral, c.lat)
                   .addScaledVector(fwd, c.v * dt)
                   .addScaledVector(f0.lateral, c.vlat * dt);
  c.vlat *= dmath::exp(-KNOCK_DAMP * dt);
  ProjectResult hit = centerline_->projectNear(world, c.totalS, c.v * dt + 0.5, &f0);
  c.totalS = js_max(c.totalS, hit.s);
  c.lat = hit.lat;
  c.curbLim = curbLimit(hit.frame.width); c.curbLimSet = true;
  c.sandL = hit.frame.sandL; c.sandR = hit.frame.sandR;
  c.asphaltMid = hit.frame.asphaltMid();
  c.heading = dmath::atan2(
      hit.frame.tangent.clone().cross(fwd).dot(hit.frame.up),
      hit.frame.tangent.dot(fwd));
  if (c.heading > MAX_HEADING) c.heading = MAX_HEADING;
  else if (c.heading < -MAX_HEADING) c.heading = -MAX_HEADING;

  clampCurb(c, dt);
  // The collision passes run in world space off this frame — cached here
  // because the integration has already paid for it.
  cacheColFrame(c, hit.frame);
}

void Game::stepAir(Car& c, double dt) {
  // Off the deck, measured from the road. A kicker's wedge carries the car
  // up at its slope times its speed. Over a crest nothing kicks it: the car
  // carries on along its own line and the road bends away beneath it, so its
  // height accelerates by v^2*k - GRAVITY (k the crest curvature) and it
  // leaves the deck only when the road falls away faster than gravity pulls
  // it down. In a dip or a loop that term is negative and the deck holds it.
  // On the sharper humps that happens a little before the summit, on purpose:
  // holding the car to the top and releasing it there puts the whole pull
  // into one instant, which reads as a hop off the crest.
  // In the air the body leaves at the angle it had, so against a road that
  // turns away under it the car pitches nose-up by k per metre travelled,
  // and tips back toward the road's angle at AIR_TIP. Once falling it falls
  // under GRAVITY_FALL.
  // Landing is neutral: the car keeps its speed and pays nothing.
  double ramp = kickerFloor(c.totalS);
  double k = crestAt(c.totalS);
  double lift = c.v * c.v * k - GRAVITY - (k > 0 ? CREST_PULL * c.h : 0);
  if (c.h <= ramp && lift <= 0) {
    c.h = ramp;
    // The climb a kicker gives counts the car's speed only up to its own top
    // speed: a boost flies further off the lip, never higher.
    c.vh = ramp > 0 ? js_min(c.v, c.vmax) * (KICKER_RISE / KICKER_LEN) : 0;
    c.pitch = ramp > 0 ? KICKER_PITCH : 0;
  } else {
    if (c.vh < 0) lift = js_min(0.0, c.v * c.v * k - GRAVITY_FALL);
    c.vh += lift * dt;
    c.h += c.vh * dt;
    c.pitch += (k * c.v - AIR_TIP * c.pitch) * dt;
    if (c.h <= ramp) { c.h = ramp; c.vh = 0; }
  }
}

void Game::update(double dtMs) {
  double dt = js_min(dtMs / 1000, 0.05);
  if (dt <= 0) return;
  elapsed_ += dt;
  bananaSeqAtStep_ = bananaSeq_;
  computeCatchUp(dt);
  tickProps(dt);
  stepRockets(dt);

  for (const auto& cp : cars_) {
    Car& c = *cp;
    c.onWall = false;
    c.onSand = false;
    if (c.finished) {
      c.steer = pursue(c, *centerline_, LOOKAHEAD, STEER_GAIN, 0);
      c.brake = cornerBrake(c, *centerline_, 0, 1, nullptr);
    }

    bool spinning = c.spinT > 0;
    if (spinning) {
      c.spinT -= dt;
      c.spin += (SPIN_TURNS * 2 * PI / SPIN_TIME) * dt;
      if (c.spinT <= 0) { c.spinT = 0; c.spin = 0; spinning = false; }
    }
    // Oil, bananas and pads lie ON the deck, so a car in the air clears them.
    bool grounded = c.h < AIR_MIN;
    {
      double oil = grounded ? enterZonesOil(c) : 0;
      bool ban = grounded && enterBanana(c);
      if ((oil > 0 || ban) && c.monsterT <= 0) {
        if (!spinning) c.spin = 0;
        // A clip never cuts short a spin that is already running.
        c.spinT = js_max(c.spinT, ban ? SPIN_TIME : oil); spinning = true;
        c.boostT = 0; c.boostMul = 1;
        Event e; e.type = "spin"; e.id = c.id; e.cause = ban ? "banana" : "oil"; emit(e);
      }
    }

    if (!c.finished) {
      const bool revealing = c.pickupAge < ITEM_USE_READY;
      c.pickupAge += dt;
      // The reveal is over: the shells land the roulette on this beat, so the
      // buffered press below can never fire an item the reel is still hiding.
      if (revealing && c.pickupAge >= ITEM_USE_READY) {
        Event e; e.type = "item_ready"; e.id = c.id; emit(e);
      }
      if (c.wantUse && !c.item.empty() && !spinning && c.pickupAge >= ITEM_USE_READY) { c.wantUse = false; useItemImpl(c); }
      else if (c.wantUse && c.item.empty()) c.wantUse = false;
      // A carried banana stays where it is when the button comes up, or when a
      // spin shakes it loose.
      if (c.trailing && (!c.itemHeld || spinning)) dropCarried(c);
      if (!spinning && grounded && enterZonesPads(c)) applyPad(c);
    }
    if (c.finished || elapsed_ > LAUNCH_GATE) enterBox(c);

    if (c.boostT > 0) { c.boostT -= dt; if (c.boostT < 0) c.boostT = 0; }
    else if (c.boostMul > 1) c.boostMul = js_max(1.0, c.boostMul - BOOST_FADE * dt);
    if (c.monsterT > 0) { c.monsterT -= dt; if (c.monsterT <= 0) { c.monsterT = 0; Event e; e.type = "monster_end"; e.id = c.id; emit(e); } }
    if (c.shoveT > 0) { c.shoveT -= dt; if (c.shoveT < 0) c.shoveT = 0; }

    const double prevTotal = c.totalS;
    const double steerHeading = stepDrive(c, dt, spinning, grounded);
    moveCar(c, dt, steerHeading);
    stepAir(c, dt);

    if (c.finished) continue;

    double prevLap = std::floor(js_max(0.0, prevTotal) / length_);
    double lap = std::floor(js_max(0.0, c.totalS) / length_);
    if (c.totalS >= 0 && lap > prevLap && prevTotal >= 0) {
      c.lap = lap;
      if (lap >= totalLaps_) {
        c.finished = true;
        c.finishTimeNull = false; c.finishTime = elapsed_;
        c.item = ""; c.wantUse = false; dropCarried(c);
        finishedOrder_.push_back(c.id);
        Event e; e.type = "finish"; e.id = c.id; e.rank = (int)finishedOrder_.size(); e.time = c.finishTime; emit(e);
      } else {
        Event e; e.type = "lap"; e.id = c.id; e.lap = (int)c.lap; emit(e);
      }
    } else {
      c.lap = js_max(0.0, lap);
    }
  }

  resolveCollisions(dt);
  recomputePoses();
  carryBananas();
  rank();
}

// ---- snapshot / results ------------------------------------------------------
static Value vec3Value(const Vec3& v) {
  Value o = Value::Obj();
  o.set("x", Value::Num(v.x));
  o.set("y", Value::Num(v.y));
  o.set("z", Value::Num(v.z));
  return o;
}

double Game::displayLap(const Car& c) const {
  return js_min((double)totalLaps_, js_max(1.0, c.lap + (c.totalS >= 0 ? 1.0 : 0.0)));
}

Value Game::getSnapshot() {
  Value cars = Value::Arr();
  for (const auto& cp : cars_) {
    Car& c = *cp;
    HalfExtents body = halfExtents(c);
    Value car = Value::Obj();
    car.set("id", c.id.toValue());
    Value pose = Value::Obj();
    pose.set("pos", vec3Value(c.pose.pos));
    pose.set("forward", vec3Value(c.pose.forward));
    pose.set("up", vec3Value(c.pose.up));
    car.set("pose", pose);
    car.set("lat", Value::Num(c.lat));
    car.set("spd", Value::Num(c.v / c.vmax));
    car.set("lap", Value::Num(displayLap(c)));
    car.set("totalLaps", Value::Num(totalLaps_));
    car.set("position", Value::Num(c.rank));
    car.set("finished", Value::Bool(c.finished));
    car.set("finishTime", c.finishTimeNull ? Value::Null() : Value::Num(c.finishTime));
    car.set("steer", Value::Num(STEER_SIGN * c.steer));
    car.set("steerInput", Value::Num(c.steer));
    car.set("brake", Value::Num(c.brake));
    car.set("onWall", Value::Bool(c.onWall));
    car.set("spin", Value::Num(c.spin));
    car.set("item", c.item.empty() ? Value::Null() : Value::Str(c.item));
    car.set("boostMul", Value::Num(c.boostMul));
    car.set("monster", Value::Bool(c.monsterT > 0));
    car.set("totalS", Value::Num(c.totalS));
    car.set("heading", Value::Num(c.heading));
    car.set("halfLen", Value::Num(body.len));
    car.set("halfWid", Value::Num(body.wid));
    cars.push(std::move(car));
  }
  Value boxes = Value::Arr();
  for (const auto& b : boxes_) boxes.push(Value::Bool(b.cooldown <= 0));
  Value bananas = Value::Arr();
  for (const auto& b : bananas_) {
    if (elapsed_ >= b.liveAt) {
      Value o = Value::Obj();
      o.set("id", Value::Num((double)b.id));
      o.set("s", Value::Num(b.s));
      o.set("lat", Value::Num(b.lat));
      o.set("radius", Value::Num(BANANA_RADIUS));
      bananas.push(std::move(o));
    }
  }
  Value rockets = Value::Arr();
  for (const auto& r : rockets_) {
    Value o = Value::Obj();
    o.set("id", Value::Num((double)r.id));
    o.set("s", Value::Num(wrap_s(r.s, length_)));
    o.set("lat", Value::Num(r.lat));
    rockets.push(std::move(o));
  }
  Value snap = Value::Obj();
  snap.set("version", Value::Num(2));
  snap.set("cars", std::move(cars));
  snap.set("boxes", std::move(boxes));
  snap.set("bananas", std::move(bananas));
  snap.set("rockets", std::move(rockets));
  return snap;
}

Value Game::getResults() {
  std::vector<Car*> ranked;
  for (const auto& c : cars_) ranked.push_back(c.get());
  std::stable_sort(ranked.begin(), ranked.end(), raceLess);
  Value results = Value::Arr();
  for (size_t i = 0; i < ranked.size(); i++) {
    Car* c = ranked[i];
    Value o = Value::Obj();
    o.set("playerId", c->id.toValue());
    o.set("rank", Value::Num((double)i + 1));
    o.set("finished", Value::Bool(c->finished));
    o.set("time", c->finishTimeNull ? Value::Null() : Value::Num(c->finishTime));
    results.push(std::move(o));
  }
  Value out = Value::Obj();
  out.set("results", std::move(results));
  return out;
}

}  // namespace ttp
