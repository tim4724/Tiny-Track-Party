// Game — the authoritative ribbon-
// follow car simulation; a bit-exact transliteration under strict FP
// (docs/native-port/fp-profile.md). Reuses libttp-track (Vec3/Centerline/util/
// jsmath) wholesale; transcendentals route through ttp/dmath.h (fdlibm).
//
// Operation order is load-bearing: every Math.round/%/min/max/sign site is
// mapped to the fp-profile helper (js_round/js_min/js_max/js_sign), every ±0 and
// falsy-OR guard is preserved. getSnapshot()/getResults() build the canonical
// Value tree (ttp/canonical.h) with EXACTLY the contract fields.
#pragma once

#include <cstdint>
#include <functional>
#include <map>
#include <memory>
#include <set>
#include <string>
#include <vector>

#include "ttp/canonical.h"
#include "ttp/centerline.h"
#include "ttp/scalar_id.h"
#include "ttp/util.h"
#include "ttp/vec3.h"

namespace ttp {

// A car id. NONE = null/absent (an ownerless banana, a target-less rocket).
using Id = ScalarId;

// A car's top speed in world units per second is VMAX times its stat; the
// chase rig normalises speed by it, which is why the display core reads it too.
constexpr double VMAX = 11.6;
struct Stats { double accel = 1, vmax = 1, turn = 1, mass = 1, halfLen = 0.44, halfWid = 0.28; };

// A processInput / AI-drive message. Fields are applied only when present with
// the right type (a partial message is valid; production always sends all three).
struct Input {
  bool hasS = false; double s = 0;
  bool hasB = false; double b = 0;   // number form only (fixtures never send boolean)
  bool hasU = false; double u = 0;
  // The ITEM button is down (non-zero) or up. Only a banana reads it: used while
  // the button is down, it trails the car and drops when the button comes up. A
  // sender that never carries it drops on the press, as before it existed.
  bool hasH = false; double h = 0;
  // The DRIFT tap counter (a player's phone): a change asks the car to slide,
  // as `u` asks it to use its item. The phone tells a tap from a held brake.
  bool hasD = false; double d = 0;
};

struct Pose { Vec3 pos, forward, up; };

// The pose a car at accumulated arclength `totalS`, lateral `lat`, `heading` off
// the tangent and `h` above the deck is drawn and collided at, pitched to the
// chord between its axles `halfLen` either side. Game's own poses are this
// function; it is free so the display can stand a car at a spot the sim never
// put it (the landmark gallery's ttp_display_car_pose) by the same rule.
Pose carPose(Centerline& cl, double totalS, double lat, double heading, double h,
             double halfLen);

struct Car {
  Id id;
  bool bot = false;  // PlayerDesc::bot: it slides by the bots' rules (Game::update)
  double totalS = 0, lat = 0, v = 0, vlat = 0, heading = 0, steer = 0, brake = 0;
  double spin = 0, spinT = 0, wallRashT = 0;
  std::set<int> oilIn;
  std::map<int, double> oilCd;
  std::set<int> padIn;
  std::set<int> boxIn;
  std::map<int, int> rowIn;
  double boostT = 0, boostMul = 1, monsterT = 0;
  // Contact state, all sim-internal: none of it crosses the wire.
  //   shoveT  — time left on a hit that is still carrying the car above targetV
  //   curbHit — the curb had to pin this car during the collision passes
  //   col*    — the track frame under the car at the end of its integration,
  //             cached because the collision passes work in WORLD space and
  //             re-sampling per pair per pass would cost the frame all over
  //             again. colRib is ground metres per metre of centreline arc at
  //             this car's lateral offset, which is how a world separation
  //             converts back into a totalS correction.
  double shoveT = 0;
  bool curbHit = false;
  Vec3 colPos, colTan, colLat, colFwd, colRight;
  double colS = 0, colRib = 1;
  std::string item;          // "" = null slot
  double pickupAge = 999;
  double useSeq = 0;
  bool wantUse = false;
  double driftSeq = 0;       // the last DRIFT tap counter seen (Input::d)
  bool wantDrift = false;    // a tap arrived since the last update
  bool itemHeld = false;     // the ITEM button is down (Input::h)
  bool trailing = false;     // a BananaRt::carried of this car's rides its bumper
  double tRaw = 0, tCatch = 0;
  double lap = 0;
  bool finished = false;
  bool finishTimeNull = true;
  double finishTime = 0;
  int rank = 1;
  Pose pose;
  double accel = 0, vmax = 0, turn = 0, mass = 1, halfLen = 0.44, halfWid = 0.28;
  bool curbLimSet = false;
  double curbLim = 0;
  // The strip on each side where the car is (L: -lateral), and the lat of the
  // asphalt's centre there (Frame::asphaltMid), which a bot's lanes are
  // measured from
  double sandL = 0, sandR = 0, asphaltMid = 0;
  bool onWall = false;
  bool onSand = false;
  // The slide (Game::update): a player's tap, a bot's brake, with a steer at
  // speed.
  //   drifting    — sliding now
  //   driftSpent  — a bot's slide ended on a straightened steer: its brake
  //                 brakes until it comes up
  //   driftMix    — how much of the look is in force: rises in, fades out
  //   slip        — the body's angle off its travel, in heading space: drawn
  //                 and collided at (bodyYaw), never driven
  //   driftT      — seconds since this slide started (cosmetic: the drawn hop)
  //   endDebt     — a player's slide's steer debt: lean-seconds under
  //                 DRIFT_HOLD_LEAN since the steer last reached it
  //   slideGain   — the speed this slide saves over plain steering at its lean,
  //                 as a share of full lock's scrub: 1 is the best handler at
  //                 lock, a light lean or a poor handler near 0. Cosmetic (the
  //                 drift's look scales by it), held through the release fade
  bool drifting = false, driftSpent = false;
  double driftMix = 0, slip = 0, slideGain = 0;
  double driftT = 0, endDebt = 0;
  double driftChargeT = 0;  // this clean slide's charge for the exit boost, in seconds at the full rate
  double driftKick = 0;     // the exit boost's fractional speed bonus
  double driftKickT = 0;    // seconds the boost holds at driftKick before it fades
  // Height above the deck, along its up, and its rate. Non-zero only on a
  // kicker ramp and in the flight off its lip; the pose carries it.
  double h = 0, vh = 0;
  // The body's pitch against the deck under it (rad, + = nose up): the wedge's
  // angle on a kicker; in the air, the angle the car left at as the road turns
  // away beneath it, tipping back toward the road. Cosmetic; the renderer
  // eases it the rest of the way on landing.
  double pitch = 0;
};

struct Zone { double s, lat, radius; };  // oil hazard (circle)
struct PadRt { double s, lat; bool strip; double radius, halfLen, halfWidth; };
struct BoxRt { double s, lat, radius, cooldown; int row; };
struct PoleRt { double s, lat, radius; };
// carried — riding its owner's rear bumper (the ITEM button held): live for every
// other car, moved each step to bananaDropPoint, left where it is on the release.
struct BananaRt { long id; double s, lat; Id owner; double armAt; bool respawn; double liveAt; bool hit;
                  bool carried = false; };
struct RocketRt { long id; double s, lat; Id owner; Id targetId; double life; double v; bool hit; };

struct Event {
  std::string type;
  Id id;
  std::string cause;    // spin
  int rank = 0;         // finish
  double time = 0;      // finish
  int lap = 0;          // lap
  std::string item;     // pickup / item_use
  bool finished = false;// pickup
  double s = 0, lat = 0;// rocket_expire
  Value toValue() const;
};

// Track input to the Game ctor (== the augmented race-track object).
struct GameTrack {
  Centerline* centerline;
  double length;
  int totalLaps;
  double roadWidth;
  double sand = 0;
  // The speed ceiling with the car's centre past the asphalt, on a track that
  // has a strip between the asphalt and the curb, as a share of what it would
  // be. The cup's own (CupDef::stripSpeed) on a catalogue track.
  double sandSpeed = 0.75;
  // Seconds a pad's boost holds before it fades, a loop's launch strip
  // included. The cup's own (CupDef::padHold) on a catalogue track.
  double padHold = 1.4;
  uint32_t seed;
  std::vector<Zone> hazards;
  std::vector<PadRt> pads;
  std::vector<BoxRt> boxes;   // .cooldown/.row filled by ctor
  std::vector<PoleRt> poles;
  std::vector<BananaRt> bananas;  // authored (dev tracks); .id/.respawn/.liveAt filled by ctor
  std::vector<double> kickers;    // each ramp's FOOT arclength (ttp::Kicker)
};

// bot: an AiController drives this car.
struct PlayerDesc { Id id; bool hasStats = false; Stats stats; bool bot = false; };

class AiController;  // ai_driver.h
class RacingLine;    // ai_driver.h

// Which way a positive steer input turns the car. It lives in the header
// because it is not only physics: the RENDERER has to apply the same sign to
// the front-wheel yaw and the body lean, or the car visibly leans out of the
// corner it is turning into. `Car::steer` stores the raw input, so every
// consumer of it as a DIRECTION multiplies by this (see Game::update and
// getSnapshot's "steer", which is what libttp-runtime's frame builder mirrors).
inline constexpr double STEER_SIGN = -1;

// A monster truck's body, whichever car grew it, because the truck drawn is one
// truck: the kit model's wheel-to-wheel box (vehicle-monster-truck.glb, 0.3125
// by 0.4375 half) grown to 1.3x the roster's common car half-length of 0.44. In
// the header because it is also the truck's DRAWN size: the renderer scales the
// rig to the half-length it is handed, so the truck is exactly what it hits.
// tests/devtrack.test.js holds the shape to the GLB.
inline constexpr double MONSTER_HALF_LEN = 0.572;
inline constexpr double MONSTER_HALF_WID = MONSTER_HALF_LEN * 0.3125 / 0.4375;

// Below this height off the deck a car still drives as grounded: a crest taken
// just fast enough lifts it by millimetres, which nothing should notice. In the
// header because what a flight LOOKS and SOUNDS like keys off the same line:
// tyres that leave no rubber, a squeal that stops, an engine that flares.
inline constexpr double AIR_MIN = 0.02;
// Steering authority off the deck, as a fraction of the ground's: enough that a
// tilt visibly moves a car through a short crest hop, too little to turn it
// around on a kicker's long flight. It costs no speed: the steer scrub is a
// tyre's, and the tyres are off the road (game.cc).
inline constexpr double AIR_STEER = 0.7;
// The steer and the fraction of vmax past which a tap slides a grounded car,
// and how a player's slide ends: by STEER DEBT. Every moment the steer sits
// under DRIFT_HOLD_LEAN adds (DRIFT_HOLD_LEAN - |steer|) x dt, a steer back at
// it clears the debt, and the slide ends once the debt reaches DRIFT_END_DEBT.
// So the less a player steers the sooner it ends: centred in DRIFT_END_DEBT /
// DRIFT_HOLD_LEAN (150 ms), at half the hold lean in twice that, and a slide
// no longer runs on out of its corner on a small lean (playtests: a hold lean
// of 0.35 still ran on too long). The centred time is the grace a tap and a
// steer can come in either order within, and it lets a swing from one side to
// the other cross the centre without ending the slide. In the header because the probes' drivers tap at
// them, and only into a slide that can start. DRIFT_START is protocol.js
// STEER's (the phone tells a tap from a held brake by the same lean);
// partytest/protocol_check pins it.
// A bot's car slides by the rules the cups were tuned on (Game::update): its
// held brake, from its own harder lean (AI_SLIDE_START) and BOT_DRIFT_SPEED, so
// its plain corner braking under that stays a brake, and it ends at once under
// BOT_DRIFT_END.
inline constexpr double DRIFT_START = 0;
inline constexpr double DRIFT_HOLD_LEAN = 0.5;
inline constexpr double DRIFT_END_DEBT = 0.075;
inline constexpr double DRIFT_SPEED = 0.5;
inline constexpr double BOT_DRIFT_END = 0.1;
inline constexpr double BOT_DRIFT_SPEED = 0.6;
inline constexpr double DRIFT_RELEASE_T = 0.4;
inline constexpr double WALL_SPEED_FRAC = 0.30;
inline bool canStartSlide(const Car& c) {
  return c.v >= (c.bot ? BOT_DRIFT_SPEED : DRIFT_SPEED) * c.vmax && c.h < AIR_MIN;
}
// The exit-boost audition's charge fills by the lean (game.cc): nothing under
// DRIFT_CHARGE_FROM, the full rate from DRIFT_CHARGE_LEAN. In the header
// because drift_check slides at them.
inline constexpr double DRIFT_CHARGE_FROM = 0.3, DRIFT_CHARGE_LEAN = 0.7;

double getSteerExpo();

// DEBUG: the exit boost is an opt-in audition; the heat reads its charge.
double debugDriftBoost(double on);
bool driftBoostEnabled();
double driftBoostCharge(const Car& car);
// Heat tracks charge while sliding and the remaining kick after release, on
// the ground; the wind is the remaining kick alone, in the air too.
double driftBoostHeat(const Car& car);
double driftBoostWind(const Car& car);

// The brake that costs speed: none in a spin (its drag alone slows the car) or
// a slide, where a held brake at most shapes it. It works through a boost. What
// Game::update slows the car by, and what lights its brake lamps (frame_builder).
double brakeApplied(const Car& car);

// That exponent APPLIED: sign(s)*|s|^expo, the factor Game::update multiplies
// its turn rate by. Sim-side this is one line of one function, so it lived
// inline there until libttp-runtime's frame builder needed the SAME curve to
// yaw the front wheels by (a wheel on the raw input leads the car everywhere
// but the two ends). A second spelling of it in the frame builder would be a
// rule written twice that only shows up as wheels quietly disagreeing with the
// car, so it is a function instead. Not inline: the shape must not depend on
// which translation unit asks.
double steerShape(double s);

// The item vocabulary a box can yield, in ROLL-TABLE order: index i is the item
// ITEM_PLACE_TABLE's column i weights, and `roll` walks the two together.
//
// It is here rather than file-static in game.cc because that order is now a
// CONTRACT, not an implementation detail: TTP_ITEM_* (libttp-runtime/ttp_hud.h)
// is this index plus one, which is how a held item reaches a shell without a
// string crossing the boundary, and ttp_item_id (runtime/ttp_runtime.h) reads
// the table back out so the browser's mirror in
// public/display/engine/contract.js is pinned to it by a test.
extern const char* const ITEM_IDS[4];

class Game {
 public:
  ~Game();  // out-of-line: racingLine_ points at a type this header only forward-declares

  // The AI's precomputed racing line for THIS race's centerline, built on first
  // use and shared by every bot in the race.
  //
  // Owned by the Game on purpose. It used to live in a function-static cache in
  // ai_driver.cc keyed by `Centerline*` — "a WeakMap analogue", except a WeakMap
  // keys on object identity for as long as the object lives, while a raw address
  // gets RECYCLED. Build one race, destroy it, build another, and the new
  // Centerline could land on the freed one's address: the bots then drove the
  // PREVIOUS track's racing line on the current track. Only reachable when a
  // process runs several races (a cup series, or probe_cli's catalogue sweep), so
  // every single-race golden trace was blind to it.
  RacingLine& racingLine();

  Game(const std::vector<PlayerDesc>& players, const GameTrack& track,
       std::function<void(const Event&)> onEvent = nullptr,
       std::string forceItem = "");

  // Continue the visible race at normal speed while the scoring race runs
  // ahead. The copy shares the session's centerline and emits no events.
  std::unique_ptr<Game> forDisplay() const;

  void processInput(const Id& id, const Input& msg);
  void resetActionCounters(const Id& id);
  bool removeCar(const Id& id);
  bool setCarStats(const Id& id, const Stats& stats);
  bool rekeyCar(const Id& oldId, const Id& newId);

  // boundary queries
  bool hasCar(const Id& id) const { return find(id) != nullptr; }
  bool carFinished(const Id& id, bool& out) const;  // false if unknown car
  Car* nextCarAhead(const Car& c);
  // Flight cues for the renderer. A rocket with no target has infinite clearance.
  double rocketClearance(const RocketRt& r) const;
  double rocketArmingProgress(const RocketRt& r) const;
  // Where a banana dropped by this car lands, on its rear bumper. The drop uses
  // it, and carryBananas re-places a carried banana with it every step.
  void bananaDropPoint(const Car& c, double& s, double& lat) const;

  // driveBot: run one AI controller for its car and apply the result. Writes the
  // derived input to *out when given (ai-live compare). Returns false for an
  // unknown/finished/poseless car (no input applied).
  bool driveBot(const Id& id, AiController& ai, Input* out);

  // staging hooks
  bool giveItem(const Id& id, const std::string& item, bool hasTCatch, double tCatch);
  bool useItem(const Id& id);
  bool forceFinish(const Id& id, bool hasTime, double time);
  long stageBanana(double s, double lat);
  long stageRocket(double s, double lat, double v, Id owner);

  void update(double dtMs);

  Value getSnapshot();
  Value getResults();

  // The lap number to SHOW for a car: its completed laps plus the one it is on,
  // held at 1 before the start line and capped at totalLaps once it is home.
  // getSnapshot's "lap" and the HUD block's (libttp-runtime/ttp/hud.h) are this
  // one function, because they must never differ by a lap — the whole point of
  // the packed readback is that it replaces the snapshot, not that it agrees
  // with it by inspection.
  double displayLap(const Car& c) const;
  int totalLaps() const { return totalLaps_; }
  bool raceOver() const { return finishedCount() >= carCount(); }
  long finishedCount() const { return (long)finishedOrder_.size(); }
  long carCount() const { return (long)cars_.size(); }

  double length() const { return length_; }
  double maxLat() const { return maxLat_; }
  double elapsed() const { return elapsed_; }
  Centerline* centerline() const { return centerline_; }
  const std::vector<Zone>& hazards() const { return hazards_; }
  const std::vector<PoleRt>& poles() const { return poles_; }
  const std::vector<BananaRt>& bananas() const { return bananas_; }
  // Read-only, for the renderer (libttp-runtime builds its frame off these
  // rather than off a serialized snapshot). getSnapshot() derives the same two:
  // a box is available when its cooldown has run out, a rocket's `s` wraps.
  const std::vector<BoxRt>& boxes() const { return boxes_; }
  const std::vector<RocketRt>& rockets() const { return rockets_; }
  // The last few rocket detonations, newest last, for the renderer's fireball:
  // it outlives the rocket, which leaves rockets() on the step it goes off.
  // `car` is the car it hit, or none for a rocket that ran out at (s, lat).
  struct Detonation { double t; Id car; double s, lat; };
  const std::vector<Detonation>& detonations() const { return detonations_; }
  // cars in insertion order (Map iteration order).
  const std::vector<std::unique_ptr<Car>>& cars() const { return cars_; }
  // The half-extents the car collides with: its own, or the monster truck's
  // while it lasts. Public so the frame builder can hand the renderer the same
  // rectangle the sim collides with.
  struct HalfExtents { double len, wid; };
  HalfExtents halfExtents(const Car& c) const;
  // The share of the car's four wheels over a road strip (0, 1/4 .. 1): a
  // wheel is on it past the asphalt's edge on its side. For the strip's
  // sound; the sim's own `onSand` (the slow-down) asks where the centre is.
  double stripShare(const Car& c) const;

 private:
  Game(const Game& src);
  Car* find(const Id& id) const;
  void emit(const Event& e) { if (onEvent_) onEvent_(e); }

  // internal steps
  void computeCatchUp(double dt);
  void tickProps(double dt);
  void stepRockets(double dt);
  void stepDrift(Car& c, double dt, bool spinning);
  double stepDrive(Car& c, double dt, bool spinning, bool grounded);
  void moveCar(Car& c, double dt, double steerHeading);
  void stepAir(Car& c, double dt);
  void resolveCollisions(double dt);
  void recomputePoses();
  void rank();

  double curbLimit(double width) const;
  // The yaw the body is drawn AND collided at: heading plus the drift's slip.
  double bodyYaw(const Car& c) const;
  struct FP { double side, restSide; };
  FP footprint(const Car& c) const;
  void cacheColFrame(Car& c, const Frame& f);
  Vec3 colWorld(const Car& c) const;
  bool pinCurb(Car& c);
  void billCurb(Car& c, double dt);
  void clampCurb(Car& c, double dt);
  double enterZonesOil(Car& c);
  bool enterZonesPads(Car& c);
  bool inStrip(const Car& c, const PadRt& z) const;
  bool inZone(const Car& c, double zs, double zlat, double radius) const;
  double kickerFloor(double totalS) const;
  double crestAt(double totalS) const;
  void applyPad(Car& c);
  void enterBox(Car& c);
  double placeT(const Car& c) const;
  std::string roll(double t);
  void useItemImpl(Car& c);
  void dropCarried(Car& c);
  void carryBananas();
  bool enterBanana(Car& c);
  bool collidePole(Car& c, const PoleRt& p);
  void monsterHit(const Car& m, Car& v);
  bool collidePair(Car& a, Car& b);
  // A contact normal in WORLD units, plus how deep the pair is along it.
  struct Hit { bool hit; Vec3 n; double pen; };
  Hit satRects(const Car& a, const Car& b) const;
  void applyImpulse(Car& c, double dS, double dL);
  void applyWorldImpulse(Car& c, const Vec3& imp);
  void separate(Car& c, const Vec3& push);
  void spinOut(Car& c, const std::string& cause);

  Centerline* centerline_;
  double length_;
  int totalLaps_;
  double maxLat_;
  double sandSpeed_;
  double padHold_;
  std::function<void(const Event&)> onEvent_;
  std::string forceItem_;
  double elapsed_ = 0;
  std::vector<Id> finishedOrder_;
  std::vector<std::unique_ptr<Car>> cars_;
  std::vector<Zone> hazards_;
  std::vector<PadRt> pads_;
  std::vector<BoxRt> boxes_;
  std::vector<PoleRt> poles_;
  std::vector<BananaRt> bananas_;
  std::vector<double> kickers_;
  // The deck's crest curvature (1/m, + where the road bends away from its own
  // up) at every CREST_STEP of arclength, built once per race: a car's flight
  // reads it every frame.
  std::vector<double> crestK_;
  long bananaSeq_ = 0;
  // bananaSeq_ when this step began. A banana with a later id was dropped in this
  // step and hits nobody until the next one, so it reaches at least one rendered
  // frame even when the car behind is already inside its radius.
  long bananaSeqAtStep_ = 0;
  std::vector<RocketRt> rockets_;
  long rocketSeq_ = 0;
  std::vector<Detonation> detonations_;
  void detonate(Id car, double s, double lat);
  Mulberry32 rng_{1};
  std::unique_ptr<RacingLine> racingLine_;
  // Scratch reused by resolveCollisions() and rank() so the per-tick path
  // allocates nothing steady-state.
  std::vector<Car*> carScratch_;
};

}  // namespace ttp
