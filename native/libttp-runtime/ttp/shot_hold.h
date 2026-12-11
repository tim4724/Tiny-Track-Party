// shot_hold.{h,cc} — the gallery harnesses' two race rules: the HOLD, which
// freezes a race at the moment a screenshot card is about, and the item
// SHOWCASE, which the item showroom fires its item on a loop with.
//
// The screens gallery photographs the same card on three platforms, and a card
// shot "a couple of seconds after the scene stood up" lands at a different RACE
// time on each: a software-rendered browser advances the sim a fraction of what
// a simulator does in the same wall time, and the chase camera's distance is a
// function of speed (camera.cc), so the same card came back with a different
// camera per platform.
//
// So a card names a SIM moment, and the sim stops there. The rule lives here
// because all three shells step the race through one call (ttp_update), and a
// hold decided in each shell would be three copies of it.
//
// A hold is `simMs`, the race time to stop at. An item card STAGES its item
// rather than waiting for a race to produce one: `trailMs` before the stop, a
// player is handed `item` and uses it (stagePick below). A moment a race
// produced on its own moved with every sim change, and the card still came back
// as a plausible race with no item in it; a staged one is there by construction.
// The banana, the default, is staged for a second reason too: no bot holds the
// ITEM button, so no real race has a held one.
//
// Harness-only: nothing in a party arms one.
#pragma once

#include <vector>

#include "ttp/canonical.h"

namespace ttp {
namespace rt {
namespace shot_hold {

// What `trailMs` stages: a banana taken with ITEM held, a rocket fired, a
// truck. The hold's `item` key, "banana" when absent.
enum class Stage { Banana, Rocket, Monster };

struct Spec {
  double simS = 0;
  double trailS = 0;    // > 0: stage `item` this long before the stop
  Stage item = Stage::Banana;
};

// A malformed hold is a harness bug, not a save to tolerate: false, and nothing
// armed. simMs is required, finite and >= 0; trailMs is optional, at least one
// FIXED_STEP_MS and no later than simMs; item is optional, one of the three, and
// needs a trailMs.
bool parse(const Value& blob, Spec* out);

struct State {
  bool held = false;    // latched: once held, the race never steps again
  bool trailed = false; // latched by the caller once the item is staged
};

// One car as the item showcase reads it.
struct CarView {
  double totalS = 0;
  bool monster = false;
  bool viewer = false;
  bool finished = false;
  // How far ahead along the lap the car a rocket fired now would fly at is
  // (the sim's own pick, Game::nextCarAhead); < 0 when there is none.
  double targetGap = -1;
};

// A held race steps in FIXED increments of this, whatever the frame rate, so a
// card is the same race on every platform — the sim is bit-exact for identical
// inputs, and a frame-rate-dependent dt was the one input that differed.
inline constexpr double FIXED_STEP_MS = 1000.0 / 60.0;

// Seconds the race may advance this frame, given `dtS` wanted: the whole dt, a
// shorter step that lands exactly on the target, or 0 once held. Latches
// `state.held` on the frame the target is reached.
double allow(const Spec& spec, State& state, double elapsedS, double dtS);

// ---- the staged item ---------------------------------------------------------
// True from the first step at or past `trailS` before the stop until the caller
// latches `state.trailed`, which it does once a car has been handed the item:
// a step on which stagePick finds nobody tries again on the next. How far
// before the stop is the card's choice: for a banana, long enough for the aim
// rig (camera.h) to finish moving; for a rocket, a few steps of flight; for a
// truck, long enough for it to grow.
bool trailDue(const Spec& spec, const State& state, double elapsedS);

// Which car is handed it, among the unfinished viewers (a car with a camera),
// or -1 when none fits:
//   banana  — the one with the nearest car behind, since that car is what
//             aiming a banana is about (trailPick);
//   rocket  — the one whose target is nearest, among those whose target is
//             at least STAGE_ROCKET_MIN_GAP_M ahead, so its own cell sees the
//             rocket in flight rather than a burst on its bumper;
//   monster — the one with the nearest racing VIEWER behind it along the lap of
//             `trackLen`, so another cell sees the truck beside ordinary cars
//             (its own chase camera reads it as a taller car).
inline constexpr double STAGE_ROCKET_MIN_GAP_M = 3.0;
int stagePick(Stage item, const std::vector<CarView>& cars, double trackLen);
int trailPick(const std::vector<CarView>& cars);

// ---- the item showcase ------------------------------------------------------
// The item showroom GIVES its item and uses it at once, on a loop, so the
// showroom shows its event every couple of seconds instead of
// whenever a car happens through a box. This is WHO and WHEN: the car furthest
// back (the most dramatic user, and the one the catch-up items are for; the
// launch grids players at the back, so a rocket normally flies at the car in
// front of a camera), on a cooldown so it is not a barrage; a monster only on a
// viewer seat (its own cell then holds the truck, and the audio voices non-AI
// cars only) and one truck at a time.
//
// The banana is the live Banana aim card's, and it is HELD rather than fired:
// trailPick's car takes it with ITEM down, which trails it and brings up the
// aim view, and lets go SHOWCASE_BANANA_HOLD_S later, which drops it.
enum class Showcase { None, Rocket, Monster, Banana, Strip, StripOn, StripOff };

// The strip showcase's loop: every AI-driven car holds a lane on the road for
// SHOWCASE_STRIP_ROAD_S, then on the strip beside it for the rest of
// SHOWCASE_STRIP_CYCLE_S, wherever the road carries one. StripOn ("strip-on")
// holds the strip all the way round and StripOff ("strip-off") the road, for
// comparing strips side by side. A field drives in formation, the cars
// SHOWCASE_STRIP_GAP_M apart along the road and spread across the lane, so
// one chase view sees each car and its dust (ttp_runtime.cc has the rule).
inline constexpr double SHOWCASE_STRIP_CYCLE_S = 6.0;
inline constexpr double SHOWCASE_STRIP_ROAD_S = 3.0;
inline constexpr double SHOWCASE_STRIP_GAP_M = 2.5;

inline constexpr double SHOWCASE_FIRST_FIRE_S = 0.8;
inline constexpr double SHOWCASE_ROCKET_GAP_S = 1.3;
inline constexpr double SHOWCASE_MONSTER_GAP_S = 1.6;
inline constexpr double SHOWCASE_BANANA_HOLD_S = 3.5;  // the aim view's delay, move and a beat
inline constexpr double SHOWCASE_BANANA_GAP_S = 2.0;

struct ShowcaseState {
  double fireCd = SHOWCASE_FIRST_FIRE_S;
  double releaseCd = -1;  // the held banana's hold still to run; < 0 = none held
  double stripT = 0;      // the strip showcase's clock
};

// "rocket" | "monster" | "banana" | "strip" | "strip-on" | "strip-off" -> the
// kind; anything else is None. A strip kind may end in "+monster"
// (showcaseMonster): its field drives the strip as monster trucks.
Showcase parseShowcase(const char* kind);
bool showcaseMonster(const char* kind);

// Called once per sim step of `dtS`. Returns the index in `cars` of the car to
// give the item to and fire it from now, or -1. Not for the banana.
int showcasePick(Showcase kind, ShowcaseState& state, double dtS, const std::vector<CarView>& cars);

// The banana's step: the index of the car to take a banana with ITEM held, or
// -1, and whether the car holding the last one lets go now.
struct BananaStep {
  int hold = -1;
  bool release = false;
};
BananaStep bananaShowcase(ShowcaseState& state, double dtS, const std::vector<CarView>& cars);

}  // namespace shot_hold
}  // namespace rt
}  // namespace ttp
