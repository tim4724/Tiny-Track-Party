// Behaviour check for ttp/shot_hold.h — the screenshot harnesses' race freeze.
//
// Assertions rather than a corpus, like progression_check: the layer is new and
// has no oracle. What is pinned is what makes three platforms' photographs of a
// card agree — the stop lands ON the named sim moment rather than on whichever
// frame passed it, at any frame rate.
#include <cstdio>
#include <string>
#include <vector>

#include "ttp/canonical.h"
#include "ttp/json_parse.h"
#include "ttp/shot_hold.h"

using namespace ttp;
namespace sh = ttp::rt::shot_hold;

namespace {

int cases = 0, failed = 0;

void check(bool ok, const char* what) {
  cases++;
  if (!ok) {
    failed++;
    std::fprintf(stderr, "FAIL %s\n", what);
  }
}

bool parse(const std::string& s, sh::Spec* out) {
  bool ok = false;
  Value v = json::parse(s.c_str(), &ok);
  return ok && sh::parse(v, out);
}

// Step a race at a fixed frame dt until held, the way ttp_update does. Returns
// the elapsed sim time at the hold.
double run(const sh::Spec& spec, double dt) {
  sh::State st;
  double t = 0;
  while (true) {
    const double step = sh::allow(spec, st, t, dt);
    if (st.held) return t;
    t += step;
  }
}

bool near(double a, double b) { return a - b < 1e-9 && b - a < 1e-9; }

}  // namespace

int main() {
  sh::Spec s;

  // ---- parse ----
  check(parse("{\"simMs\":5000}", &s) && near(s.simS, 5), "a hold parses");
  check(!parse("{}", &s), "simMs is required");
  check(!parse("{\"simMs\":-1}", &s), "a negative simMs is refused");
  check(!parse("[1]", &s), "a non-object is refused");

  // ---- a hold lands exactly on its moment, whatever the frame rate ----
  parse("{\"simMs\":5000}", &s);
  check(near(run(s, 1.0 / 60), 5), "60 fps stops at 5 s");
  check(near(run(s, 0.05), 5), "20 fps stops at 5 s");
  check(near(run(s, 0.037), 5), "an uneven dt still lands on 5 s");
  {
    sh::State st;
    check(near(sh::allow(s, st, 4.99, 0.05), 0.01), "the last step is shortened to the target");
    check(!st.held, "not held before the target");
    check(sh::allow(s, st, 5, 0.05) == 0 && st.held, "held at the target");
    check(sh::allow(s, st, 5, 0.05) == 0, "stays held");
  }

  // ---- the item showcase ----
  check(sh::parseShowcase("rocket") == sh::Showcase::Rocket, "rocket showcase parses");
  check(sh::parseShowcase("monster") == sh::Showcase::Monster, "monster showcase parses");
  check(sh::parseShowcase(nullptr) == sh::Showcase::None, "null turns the showcase off");
  check(sh::parseShowcase("banana") == sh::Showcase::Banana, "banana showcase parses");
  check(sh::parseShowcase("boost") == sh::Showcase::None, "an unknown item turns it off");
  check(sh::parseShowcase("strip") == sh::Showcase::Strip && sh::parseShowcase("strip-on") == sh::Showcase::StripOn &&
        sh::parseShowcase("strip-off") == sh::Showcase::StripOff, "the three strip showcases parse");
  check(sh::parseShowcase("strip-on+monster") == sh::Showcase::StripOn && sh::showcaseMonster("strip-on+monster"),
        "a strip showcase can ask for trucks");
  check(!sh::showcaseMonster("strip-on"), "and has none unless it asks");
  check(sh::parseShowcase("+monster") == sh::Showcase::None && !sh::showcaseMonster("+monster"),
        "the suffix alone is no showcase");
  {
    // {totalS, monster, viewer, finished}
    const std::vector<sh::CarView> field = {
      {30, false, false, false},   // 0: AI, ahead
      {10, false, true, false},    // 1: viewer
      {5, false, false, false},    // 2: AI, furthest back of the running cars
      {2, false, true, true},      // 3: viewer, furthest back, but finished
    };
    sh::ShowcaseState st;
    check(sh::showcasePick(sh::Showcase::Rocket, st, 0.5, field) == -1, "nothing fires before the first 0.8 s");
    check(sh::showcasePick(sh::Showcase::Rocket, st, 0.5, field) == 2,
          "then the furthest-back UNFINISHED car fires, AI or not");
    check(sh::showcasePick(sh::Showcase::Rocket, st, 1.2, field) == -1, "a rocket waits its 1.3 s gap");
    check(sh::showcasePick(sh::Showcase::Rocket, st, 0.2, field) == 2, "and fires again after it");
    check(sh::showcasePick(sh::Showcase::None, st, 5, field) == -1, "an off showcase never fires");
  }
  {
    std::vector<sh::CarView> field = {
      {5, false, false, false},    // 0: AI, furthest back — not a viewer
      {10, false, true, false},    // 1: viewer
    };
    sh::ShowcaseState st;
    check(sh::showcasePick(sh::Showcase::Monster, st, 1, field) == 1, "a monster fires from a viewer seat only");
    check(sh::showcasePick(sh::Showcase::Monster, st, 1.5, field) == -1, "a monster waits its 1.6 s gap");
    field[0].monster = true;
    check(sh::showcasePick(sh::Showcase::Monster, st, 1, field) == -1, "one truck at a time");
    field[0].monster = false;
    check(sh::showcasePick(sh::Showcase::Monster, st, 0, field) == 1, "and the next once it is gone");
  }

  // ---- the staged item ----
  check(parse("{\"simMs\":5000,\"trailMs\":50,\"item\":\"rocket\"}", &s) && s.item == sh::Stage::Rocket,
        "a staged rocket parses");
  check(parse("{\"simMs\":5000,\"trailMs\":1500,\"item\":\"monster\"}", &s) && s.item == sh::Stage::Monster,
        "a staged truck parses");
  check(parse("{\"simMs\":5000,\"trailMs\":1500,\"item\":\"banana\"}", &s) && s.item == sh::Stage::Banana,
        "a banana can be named");
  check(!parse("{\"simMs\":5000,\"item\":\"rocket\"}", &s), "an item needs a trailMs");
  check(!parse("{\"simMs\":5000,\"trailMs\":50,\"item\":\"boost\"}", &s), "an unknown item is refused");
  check(!parse("{\"simMs\":5000,\"trailMs\":50,\"item\":1}", &s), "a non-string item is refused");
  check(!parse("{\"simMs\":25,\"trailMs\":1,\"item\":\"monster\"}", &s),
        "a trail shorter than a step is refused: it could fall inside the last one");
  check(!parse("{\"simMs\":1e309}", &s), "a non-finite simMs is refused");
  {
    // {totalS, monster, viewer, finished, targetGap}
    const std::vector<sh::CarView> field = {
      {40, false, false, false, -1},   // 0: AI, leads
      {30, false, true, false, 10},    // 1: viewer, its target 10 ahead
      {22, false, false, false, 8},    // 2: AI
      {21, false, true, false, 1},     // 3: viewer, its target only 1 ahead
      {20.5, false, true, true, 0.5},  // 4: viewer, finished
    };
    check(sh::stagePick(sh::Stage::Rocket, field, 100) == 1,
          "a rocket goes to the viewer whose target is nearest but far enough to fly at");
    check(sh::stagePick(sh::Stage::Rocket, {{10, false, true, false, -1}}, 100) == -1,
          "a viewer with no target fires nothing");
    check(sh::stagePick(sh::Stage::Monster, field, 100) == 1,
          "a truck goes to the viewer with the nearest racing VIEWER behind, AI cars between or not");
    check(sh::stagePick(sh::Stage::Monster, {{10, false, true, false}, {5, false, false, false}}, 100) == -1,
          "and to nobody when no viewer is behind one");
    // On a 100 m lap a viewer at 7 (a lap down) stands 2 m AHEAD of one at 105,
    // whose cell sees it: the race order would call that gap 98 m.
    check(sh::stagePick(sh::Stage::Monster,
                        {{105, false, true, false}, {7, false, true, false}, {22, false, true, false}}, 100) == 1,
          "a truck reads the gaps along the lap, not the race");
    check(sh::stagePick(sh::Stage::Monster, {{20, false, true, false}, {10, false, true, false},
                                             {30, false, true, false}}, 100) == 0,
          "on a tie the earlier car takes the truck");
  }
  {
    sh::State st;
    parse("{\"simMs\":5000,\"trailMs\":1500,\"item\":\"rocket\"}", &s);
    check(sh::trailDue(s, st, 3.6) && sh::trailDue(s, st, 3.7), "a trail stays due until the caller stages it");
    st.trailed = true;
    check(!sh::trailDue(s, st, 3.8), "and not after");
  }

  // ---- the held banana ----
  check(parse("{\"simMs\":5000,\"trailMs\":1500}", &s) && near(s.trailS, 1.5), "a trail parses");
  check(!parse("{\"simMs\":5000,\"trailMs\":0}", &s), "a zero trail is refused");
  check(!parse("{\"simMs\":1000,\"trailMs\":1500}", &s), "a trail before the race is refused");
  check(parse("{\"simMs\":5000}", &s) && s.trailS == 0, "no trail by default");
  {
    sh::State st;
    check(!sh::trailDue(s, st, 10), "no trail is never due");
    parse("{\"simMs\":5000,\"trailMs\":1500}", &s);
    check(!sh::trailDue(s, st, 3.4), "not due before simMs - trailMs");
    check(sh::trailDue(s, st, 3.5), "due at it");
  }
  {
    // {totalS, monster, viewer, finished}
    const std::vector<sh::CarView> field = {
      {20, false, true, false},    // 0: viewer, 8 ahead of the next car
      {12, false, false, false},   // 1: AI
      {11, false, true, false},    // 2: viewer, 1 ahead of car 3
      {10, false, false, false},   // 3: AI
      {10.5, false, true, true},   // 4: viewer, 0.5 ahead, but finished
    };
    check(sh::trailPick(field) == 2, "the unfinished viewer with the nearest car behind holds it");
    check(sh::trailPick({{10, false, true, false}, {20, false, false, false}}) == -1,
          "a viewer with nobody behind holds nothing");
    check(sh::stagePick(sh::Stage::Banana, field, 100) == 2, "a staged banana is trailPick's");

    sh::ShowcaseState st;
    auto step = sh::bananaShowcase(st, 0.5, field);
    check(step.hold == -1 && !step.release, "the banana showcase waits its first 0.8 s");
    step = sh::bananaShowcase(st, 0.5, field);
    check(step.hold == 2 && !step.release, "then trailPick's car takes one");
    step = sh::bananaShowcase(st, 3.4, field);
    check(step.hold == -1 && !step.release, "and holds it for 3.5 s");
    step = sh::bananaShowcase(st, 0.2, field);
    check(step.hold == -1 && step.release, "then lets go");
    step = sh::bananaShowcase(st, 1.9, field);
    check(step.hold == -1 && !step.release, "the next waits its 2 s gap");
    step = sh::bananaShowcase(st, 0.2, field);
    check(step.hold == 2, "and then comes");
  }
  {
    sh::ShowcaseState st;
    const std::vector<sh::CarView> alone = {{10, false, true, false}, {20, false, false, false}};
    check(sh::bananaShowcase(st, 1, alone).hold == -1, "nobody with a car behind takes none");
    check(sh::bananaShowcase(st, 0.01, {{10, false, true, false}, {5, false, false, false}}).hold == 0,
          "and the next step one is tried again");
  }

  std::printf("shot_hold: %d/%d passed\n", cases - failed, cases);
  return failed ? 1 : 0;
}
