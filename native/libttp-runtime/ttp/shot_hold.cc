#include "ttp/shot_hold.h"

#include <cmath>
#include <string>

#include "ttp/json_read.h"
#include "ttp/util.h"

namespace ttp {
namespace rt {
namespace shot_hold {

bool parse(const Value& blob, Spec* out) {
  if (!json::is_obj(&blob)) return false;
  const Value* sim = blob.find("simMs");
  if (!json::is_num(sim) || !(sim->num >= 0) || !std::isfinite(sim->num)) return false;
  // At least one fixed step: the trail is due on a step that STARTS past its
  // moment, and a shorter one can fall inside the last step and never be due.
  const Value* trail = blob.find("trailMs");
  if (trail && !(json::is_num(trail) && trail->num >= FIXED_STEP_MS && trail->num <= sim->num)) return false;
  const Value* item = blob.find("item");
  Stage stage = Stage::Banana;
  if (item) {
    if (!trail || !json::is_str(item)) return false;
    if (item->str == "rocket") stage = Stage::Rocket;
    else if (item->str == "monster") stage = Stage::Monster;
    else if (item->str != "banana") return false;
  }
  out->simS = sim->num / 1000;
  out->trailS = trail ? trail->num / 1000 : 0;
  out->item = stage;
  return true;
}

double allow(const Spec& spec, State& state, double elapsedS, double dtS) {
  if (state.held) return 0;
  if (elapsedS >= spec.simS) {
    state.held = true;
    return 0;
  }
  return dtS < spec.simS - elapsedS ? dtS : spec.simS - elapsedS;
}

bool trailDue(const Spec& spec, const State& state, double elapsedS) {
  return spec.trailS > 0 && !state.trailed && elapsedS >= spec.simS - spec.trailS;
}

int trailPick(const std::vector<CarView>& cars) {
  int pick = -1;
  double best = 0;
  for (int i = 0; i < (int) cars.size(); i++) {
    if (!cars[i].viewer || cars[i].finished) continue;
    for (const CarView& o : cars) {
      const double gap = cars[i].totalS - o.totalS;
      if (gap > 0 && (pick < 0 || gap < best)) { pick = i; best = gap; }
    }
  }
  return pick;
}

int stagePick(Stage item, const std::vector<CarView>& cars, double trackLen) {
  if (item == Stage::Banana) return trailPick(cars);
  int pick = -1;
  double best = 0;
  for (int i = 0; i < (int) cars.size(); i++) {
    const CarView& c = cars[i];
    if (!c.viewer || c.finished) continue;
    double gap = -1;
    if (item == Stage::Rocket) {
      if (c.targetGap >= STAGE_ROCKET_MIN_GAP_M) gap = c.targetGap;
    } else {
      // Along the lap, not the race: a viewer a lap down but a length behind
      // is the one whose cell sees the truck.
      for (const CarView& o : cars) {
        if (&o == &c || !o.viewer || o.finished) continue;
        const double behind = wrap_s(c.totalS - o.totalS, trackLen);
        if (behind > 0 && (gap < 0 || behind < gap)) gap = behind;
      }
    }
    // Strictly less: on a tie the earlier car wins.
    if (gap > 0 && (pick < 0 || gap < best)) { pick = i; best = gap; }
  }
  return pick;
}

static const std::string MONSTER_SUFFIX = "+monster";

bool showcaseMonster(const char* kind) {
  const std::string k(kind ? kind : "");
  return k.size() > MONSTER_SUFFIX.size() && k.compare(k.size() - MONSTER_SUFFIX.size(), MONSTER_SUFFIX.size(), MONSTER_SUFFIX) == 0;
}

Showcase parseShowcase(const char* kind) {
  if (!kind) return Showcase::None;
  std::string k(kind);
  if (showcaseMonster(kind)) k.resize(k.size() - MONSTER_SUFFIX.size());
  if (k == "rocket") return Showcase::Rocket;
  if (k == "monster") return Showcase::Monster;
  if (k == "banana") return Showcase::Banana;
  if (k == "strip") return Showcase::Strip;
  if (k == "strip-on") return Showcase::StripOn;
  if (k == "strip-off") return Showcase::StripOff;
  return Showcase::None;
}

int showcasePick(Showcase kind, ShowcaseState& state, double dtS, const std::vector<CarView>& cars) {
  if (kind == Showcase::None) return -1;
  state.fireCd -= dtS;
  if (state.fireCd > 0) return -1;
  if (kind == Showcase::Monster) {
    for (const CarView& c : cars) if (c.monster) return -1;
  }
  int pick = -1;
  for (int i = 0; i < (int) cars.size(); i++) {
    const CarView& c = cars[i];
    if (c.finished) continue;
    if (kind == Showcase::Monster && !c.viewer) continue;
    // Strictly less: on a tie the earlier car wins, as a stable sort would.
    if (pick < 0 || c.totalS < cars[pick].totalS) pick = i;
  }
  if (pick < 0) return -1;
  state.fireCd = kind == Showcase::Monster ? SHOWCASE_MONSTER_GAP_S : SHOWCASE_ROCKET_GAP_S;
  return pick;
}

BananaStep bananaShowcase(ShowcaseState& state, double dtS, const std::vector<CarView>& cars) {
  BananaStep step;
  if (state.releaseCd >= 0) {
    state.releaseCd -= dtS;
    if (state.releaseCd < 0) {
      step.release = true;
      state.fireCd = SHOWCASE_BANANA_GAP_S;
    }
    return step;
  }
  state.fireCd -= dtS;
  if (state.fireCd > 0) return step;
  // Nobody with a car behind: try again next step.
  step.hold = trailPick(cars);
  if (step.hold >= 0) state.releaseCd = SHOWCASE_BANANA_HOLD_S;
  return step;
}

}  // namespace shot_hold
}  // namespace rt
}  // namespace ttp
