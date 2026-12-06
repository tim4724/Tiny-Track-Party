// setmotion_check — the set pieces' `anim_` grammar and poses (ttp/set_motion.h).
//
// A BEHAVIOURAL gate like showcase_check: the motion has no JS twin and no
// corpus. What it holds is what a moving part is useless or ugly without:
//
//   1. THE NAMES PARSE as the builders write them, a tag and an unknown verb
//      included, and a name that is not `anim_` is not a part.
//   2. A POSE IS A FUNCTION of its inputs: no hidden state, so an undrawn wind
//      and a restarted race see the same thing.
//   3. A TURN TO WATCH never passes its clamp, never snaps when a car circles
//      the part (behind it included) or when two cars pull it opposite ways,
//      and rests when no car is in reach.
//   4. A HOP lifts only while a car is close, and never past its height. A
//      GESTURE (a sway or bob with a rest) goes one way and back, eased, and
//      then stands still for its rest; with a hold it stands at the far end
//      for its share first, and parts timed alike move in proportion.
//   4d. A CLOTH FLUTTERS: its frame is read off its own vertices however it
//      was built, its hoist stays on the pole, its segments keep their length
//      (it bends, it does not stretch), no joint bends past its bound, the
//      bend moves smoothly, it does not come round with its period like a
//      pendulum, and two cloths keep phases of their own.
//   5. THE SHIPPED PIECES SAY WHAT THEY MEAN: in every set-*.glb, each `anim_`
//      node parses with no unknown verb or key (a typo parses to a part that
//      stands still, and nothing else would notice), does something (moves,
//      smokes, or is a rigid part laid on the land: a bare `anim_drape`), and
//      a path names a chain of two or more distinct points.
//
// Usage: setmotion_check [public/assets/toycar]

#include <dirent.h>

#include <cmath>
#include <cstdio>
#include <fstream>
#include <iterator>
#include <map>
#include <vector>
#include <string>

#include "ttp/glb_mesh.h"
#include "ttp/json_parse.h"
#include "ttp/set_motion.h"

using ttp::rt::SetMotion;
using ttp::rt::SetMotionCar;
using ttp::rt::SetMotionPose;

namespace {

int failures = 0;
int checks = 0;

void check(bool ok, const std::string& what) {
  checks++;
  if (!ok) {
    failures++;
    std::fprintf(stderr, "FAIL %s\n", what.c_str());
  }
}

bool near(float a, float b, float eps = 1e-5f) { return std::fabs(a - b) <= eps; }

// 5. Every `anim_` node of one set piece.
void checkPiece(const std::string& path, const std::string& label) {
  std::ifstream f(path, std::ios::binary);
  const std::vector<uint8_t> bytes((std::istreambuf_iterator<char>(f)), std::istreambuf_iterator<char>());
  std::string json;
  ttp::Value doc;
  if (!ttp::rt::glb_json_chunk(bytes.data(), bytes.size(), json)
      || !ttp::json::Parser(json).parse(doc) || doc.type != ttp::Value::OBJ) {
    check(false, label + " reads as a GLB");
    return;
  }
  const ttp::Value* nodes = doc.find("nodes");
  if (!nodes) return;
  // Chains first: `path_<chain>_<k>` by their translation (siblings under the
  // piece's root, so their local spots are the loop's shape).
  std::map<std::string, std::vector<std::vector<double>>> chains;
  for (const ttp::Value& n : nodes->arr) {
    const ttp::Value* nm = n.find("name");
    if (!nm || nm->str.compare(0, 5, "path_") != 0) continue;
    const size_t us = nm->str.rfind('_');
    std::vector<double> t{ 0, 0, 0 };
    if (const ttp::Value* tr = n.find("translation")) {
      for (size_t i = 0; i < 3 && i < tr->arr.size(); i++) t[i] = tr->arr[i].num;
    }
    chains[nm->str.substr(5, us - 5)].push_back(t);
  }
  for (const ttp::Value& n : nodes->arr) {
    const ttp::Value* nm = n.find("name");
    if (!nm || !ttp::rt::is_set_motion_name(nm->str.c_str())) continue;
    SetMotion m;
    std::string unknown;
    ttp::rt::parse_set_motion(nm->str.c_str(), m, &unknown);
    const std::string who = label + " " + nm->str;
    check(unknown.empty(), who + " has no unknown verb or key (" + unknown + ")");
    check(m.any() || m.smoke || m.drape, who + " does something");
    if (!m.path) continue;
    const auto c = chains.find(m.chain);
    double loop = 0;
    if (c != chains.end()) {
      const auto& p = c->second;
      for (size_t i = 0; i < p.size(); i++) {
        const auto& a = p[i];
        const auto& b = p[(i + 1) % p.size()];
        loop += std::sqrt((a[0] - b[0]) * (a[0] - b[0]) + (a[1] - b[1]) * (a[1] - b[1])
                          + (a[2] - b[2]) * (a[2] - b[2]));
      }
    }
    check(c != chains.end() && c->second.size() >= 2 && loop > 1e-3,
          who + " rides a chain of two or more distinct points");
  }
}

}  // namespace

int main(int argc, char** argv) {
  constexpr float DEG = 0.0174532925f;
  SetMotion m;

  // 1. The grammar.
  check(!ttp::rt::parse_set_motion("Cube.003", m), "a plain node is not a part");
  check(!ttp::rt::parse_set_motion(nullptr, m), "no name is not a part");
  check(ttp::rt::parse_set_motion("anim_waddle+watch+hop#7", m)
            && m.waddle && m.watch && m.hop && !m.spin && !m.path, "the penguin's verbs");
  check(ttp::rt::parse_set_motion("anim_spin:a=x:w=-2.5", m)
            && m.spin && m.spinAxis == 'x' && near(m.spinRate, -2.5f), "spin with axis and rate");
  check(ttp::rt::parse_set_motion("anim_sway:a=y:d=30:p=1.6#3", m)
            && m.sway && m.swayAxis == 'y' && near(m.swayDeg, 30) && near(m.swayPeriod, 1.6f),
        "sway parameters, tag dropped");
  check(ttp::rt::parse_set_motion("anim_path:c=chute:p=7.5:o=0.33:f=1", m)
            && m.path && m.chain == "chute" && near(m.pathPeriod, 7.5f)
            && near(m.pathOffset, 0.33f) && m.pathFace == 1 && m.travels(), "a path traveller");
  {
    std::string unknown;
    check(ttp::rt::parse_set_motion("anim_path:c=walk:p=36:f=1+waddle:d=10:p=0.42#0", m, &unknown)
              && unknown.empty() && m.path && m.waddle && m.travels() && near(m.waddleDeg, 10)
              && near(m.waddlePeriod, 0.42f), "a walker waddles along its path");
    // what the renderer composes onto a traveller: the rock and its lift, no turn
    const SetMotionPose w = ttp::rt::set_motion_pose(m, 0.105f, 0, nullptr, 0);
    check(near(w.roll, 10 * 0.0174532925f, 1e-4f) && w.lift >= 0 && w.yaw == 0,
          "a walker rocks to its clamp a quarter step in");
  }
  {
    std::string unknown;
    check(ttp::rt::parse_set_motion("anim_drape+sway:a=x:d=22:p=1.9#flag", m, &unknown)
              && unknown.empty() && m.drape && m.sway && m.swayAxis == 'x' && !m.travels(),
          "a flag on a draped pole stands on the drawn ground");
    check(ttp::rt::parse_set_motion("anim_sway:a=x", m) && !m.drape, "a part is not draped unless it says so");
  }
  check(ttp::rt::parse_set_motion("anim_wobble+bob:h=0.3:q=9", m)
            && m.bob && near(m.bobHeight, 0.3f) && !m.travels(), "an unknown verb and key are skipped");
  check(ttp::rt::parse_set_motion("anim_spin:a=q", m) && m.spinAxis == 'y', "a bad axis falls back to y");
  check(ttp::rt::parse_set_motion("anim_smoke", m) && m.smoke && !m.any(), "smoke is a marker, not a motion");
  check(near(m.smokeScale, 1), "a chimney's smoke by default");
  check(ttp::rt::parse_set_motion("anim_smoke:s=2.5", m) && m.smoke && near(m.smokeScale, 2.5f) && !m.any(),
        "a stack's smoke, bigger");
  check(near(m.smokePeriod, 0), "a steady column by default");
  check(ttp::rt::parse_set_motion("anim_drape+smoke:s=0.6:p=11", m) && m.smoke && m.drape && near(m.smokePeriod, 11)
        && !m.any(), "a gun's smoke, a burst now and then");
  check(ttp::rt::parse_set_motion("anim_sway:a=y:d=9:p=2:o=0.25#t3", m)
            && m.sway && m.inStep && near(m.step, 0.25f) && near(m.swayPeriod, 2), "a sway in step");
  check(ttp::rt::parse_set_motion("anim_path:c=x:o=0.5", m) && !m.inStep && near(m.pathOffset, 0.5f),
        "a path's o is where it starts round its loop, not a step");

  // 1b. In step: parts of one placement that name `o` keep one clock, `o`
  // apart, whatever their own spots; the rest keep phases of their own.
  {
    SetMotion s0, s1, own;
    ttp::rt::parse_set_motion("anim_sway:a=y:d=9:p=2:o=0", s0);
    ttp::rt::parse_set_motion("anim_bob:h=0.2:p=2:o=0.75", s1);
    ttp::rt::parse_set_motion("anim_sway:a=y:d=9:p=2", own);
    for (uint32_t place : { 1u, 977u, 0xdeadbeefu }) {
      const float a0 = ttp::rt::set_motion_part_phase(s0, 11, place);
      const float a1 = ttp::rt::set_motion_part_phase(s1, 4242, place);
      float d = a1 - a0;
      d -= std::floor(d);
      check(near(d, 0.75f, 1e-5f), "two parts in step stay their offsets apart");
      check(a0 >= 0 && a0 < 1 && a1 >= 0 && a1 < 1, "an in-step phase stays in [0, 1)");
    }
    check(ttp::rt::set_motion_part_phase(own, 11, 1) == ttp::rt::set_motion_phase(11)
              && ttp::rt::set_motion_part_phase(own, 12, 1) != ttp::rt::set_motion_part_phase(own, 11, 1),
          "a part not in step keeps a phase of its own");
  }

  // 2. Purity and the clock.
  ttp::rt::parse_set_motion("anim_waddle+watch+hop", m);
  const SetMotionCar car{ 3, 1, 4 };
  const SetMotionPose a = ttp::rt::set_motion_pose(m, 12.3f, 0.4f, &car, 1);
  const SetMotionPose b = ttp::rt::set_motion_pose(m, 12.3f, 0.4f, &car, 1);
  check(a.yaw == b.yaw && a.roll == b.roll && a.lift == b.lift, "a pose is a function of its inputs");
  ttp::rt::parse_set_motion("anim_spin:w=2", m);
  check(near(ttp::rt::set_motion_pose(m, 3, 0, nullptr, 0).spin
                 - ttp::rt::set_motion_pose(m, 1, 0, nullptr, 0).spin, 4), "spin turns at its rate");
  ttp::rt::parse_set_motion("anim_spin:w=2:o=0.25", m);
  check(m.spinPinned && near(ttp::rt::set_motion_pose(m, 0, 0.7f, nullptr, 0).spin, 0.25f * 6.2831853f),
        "a pinned spin starts at its own turn, whatever the part's phase");
  ttp::rt::parse_set_motion("anim_path:p=4:o=0.75", m);
  for (float t : { 0.0f, 0.99f, 1.0f, 7.3f, 1e4f }) {
    const float u = ttp::rt::set_motion_path_at(m, t);
    check(u >= 0 && u < 1, "a path position stays in [0, 1) at t=" + std::to_string(t));
  }
  check(ttp::rt::parse_set_motion("anim_path:c=parrots:p=17:f=3", m) && m.pathFace == 3, "a flier banks");
  check(ttp::rt::set_motion_bank(0, 1, 3) == 0, "flying straight, no bank");
  // a turn of radius 2 at 3 u/s pulls 4.5 u/s^2: tan(bank) = 4.5 / 9.81
  check(near(ttp::rt::set_motion_bank(0.5f, 1, 3), std::atan(4.5f / 9.81f), 1e-5f), "a turn to the right leans right");
  check(ttp::rt::set_motion_bank(-0.5f, 1, 3) == -ttp::rt::set_motion_bank(0.5f, 1, 3), "and to the left, left");
  check(near(ttp::rt::set_motion_bank(3, 0.2f, 9), 60 * DEG, 1e-5f), "a bank holds at 60 degrees");

  // 3. Watching.
  ttp::rt::parse_set_motion("anim_watch:r=20:d=60", m);
  check(ttp::rt::set_motion_pose(m, 0, 0, nullptr, 0).yaw == 0, "no car, no turn");
  const SetMotionCar far{ 0, 5, 25 };
  check(ttp::rt::set_motion_pose(m, 0, 0, &far, 1).yaw == 0, "a car out of reach is ignored");
  const SetMotionCar ahead{ 5, 0, 5 };
  check(near(ttp::rt::set_motion_pose(m, 0, 0, &ahead, 1).yaw, 0), "a car dead ahead is looked at straight");
  const SetMotionCar side{ 0, -5, 5 };   // -z is where +x turns to under a +y turn
  check(near(ttp::rt::set_motion_pose(m, 0, 0, &side, 1).yaw, 60 * DEG, 1e-4f), "the turn stops at its clamp");
  const SetMotionCar behind{ -5, 0, 5 };
  check(near(ttp::rt::set_motion_pose(m, 0, 0, &behind, 1).yaw, 0, 1e-4f), "a car behind fades the turn out");
  float prev = 0, worst = 0;
  for (int i = 0; i <= 3600; i++) {
    const float th = (float) i / 3600.0f * 6.28318530718f;
    const SetMotionCar c{ 6 * std::cos(th), -6 * std::sin(th), 6 };
    const float y = ttp::rt::set_motion_pose(m, 0, 0, &c, 1).yaw;
    check(std::fabs(y) <= 60 * DEG + 1e-5f, "the clamp holds round the circle");
    if (i) worst = std::max(worst, std::fabs(y - prev));
    prev = y;
  }
  check(worst < 2 * DEG, "a car circling the part never snaps its head (worst step "
        + std::to_string(worst / DEG) + " deg)");
  // Two cars: one ahead and one behind sliding past the part side by side, and
  // two abreast on opposite sides sliding forward. Averaged directions cancel
  // to a sideways resultant here and flip the head to the clamp in one step.
  const float lanes[][4] = { { 8, -8, 1, 1 }, { 8, -8, 1, -1 }, { 0, 0, 8, -8 } };
  for (const auto& l : lanes) {
    worst = 0;
    for (int i = 0; i <= 2000; i++) {
      const float s = -10 + i * 0.01f;   // 0.01 u a step, under a frame of driving
      SetMotionCar two[2];
      for (int k = 0; k < 2; k++) {
        const float x = l[k] != 0 ? l[k] : s, z = l[k] != 0 ? s * l[2 + k] : l[2 + k];
        two[k] = SetMotionCar{ x, z, std::sqrt(x * x + z * z) };
      }
      const float y = ttp::rt::set_motion_pose(m, 0, 0, two, 2).yaw;
      check(std::fabs(y) <= 60 * DEG + 1e-5f, "the clamp holds with two cars");
      if (i) worst = std::max(worst, std::fabs(y - prev));
      prev = y;
    }
    check(worst < 2 * DEG, "two cars on opposite sides never snap the head (worst step "
          + std::to_string(worst / DEG) + " deg)");
  }

  // 4. Hopping.
  ttp::rt::parse_set_motion("anim_hop:r=8:h=0.4", m);
  check(ttp::rt::set_motion_pose(m, 0.25f, 0, nullptr, 0).lift == 0, "no car, no hop");
  const SetMotionCar close{ 1, 0, 1 };
  float top = 0;
  for (int i = 0; i < 200; i++) {
    top = std::max(top, ttp::rt::set_motion_pose(m, i * 0.01f, 0, &close, 1).lift);
  }
  check(top > 0.3f && top <= 0.4f + 1e-6f, "a close car makes it hop, never past its height");
  const SetMotionCar gone{ 9, 0, 9 };
  check(ttp::rt::set_motion_pose(m, 0.25f, 0, &gone, 1).lift == 0, "a car past the radius stops the hops");

  // 4b. A gesture: a sway or a bob with a rest moves one way and back in the
  // first share of its period, eased in and out, and stands still after.
  check(ttp::rt::parse_set_motion("anim_sway:a=z:d=30:p=8:r=0.75#a", m)
            && m.sway && near(m.swayRest, 0.75f) && near(m.swayPeriod, 8), "a sway with a rest");
  float lo = 1e9f, hi = -1e9f, step = 0, last = 0, still = 0;
  for (int i = 0; i <= 1600; i++) {
    const float t = i * 0.01f;   // two periods, a hundredth of a second apart
    const float s = ttp::rt::set_motion_pose(m, t, 0, nullptr, 0).sway;
    lo = std::min(lo, s);
    hi = std::max(hi, s);
    if (i) step = std::max(step, std::fabs(s - last));
    last = s;
    const float u = t / 8 - std::floor(t / 8);
    if (u >= 0.25f) still = std::max(still, std::fabs(s));
  }
  check(lo >= 0 && near(hi, 30 * DEG, 1e-3f), "a gesture swings one way, all the way");
  check(still == 0, "and rests for the rest of its period");
  check(step < 0.5f * DEG, "and never jumps (worst step " + std::to_string(step / DEG) + " deg)");
  check(ttp::rt::parse_set_motion("anim_bob:h=0.3:p=0.8:r=0.4", m) && near(m.bobRest, 0.4f), "a bob with a rest");
  lo = 1e9f, hi = -1e9f, still = 0;
  for (int i = 0; i <= 800; i++) {
    const float t = i * 0.002f;
    const float l = ttp::rt::set_motion_pose(m, t, 0.3f, nullptr, 0).lift;
    lo = std::min(lo, l);
    hi = std::max(hi, l);
    const float u = t / 0.8f + 0.3f - std::floor(t / 0.8f + 0.3f);
    if (u >= 0.6f) still = std::max(still, l);
  }
  check(lo >= 0 && near(hi, 0.3f, 1e-3f) && still == 0, "a bounce lands and waits on the ground");
  // A hold: a skip up, held at the top, down, held at the bottom, and the
  // wheel winding its rope in step turning as far as it has climbed.
  {
    std::string unk;
    SetMotion skip, wheel;
    check(ttp::rt::parse_set_motion("anim_bob:h=3.5:p=14:r=0.25:t=0.25:o=0#skip", skip, &unk) && unk.empty()
              && near(skip.bobHold, 0.25f)
              && ttp::rt::parse_set_motion("anim_sway:a=z:d=-236:p=14:r=0.25:t=0.25:o=0#wheel", wheel, &unk)
              && unk.empty() && near(wheel.swayHold, 0.25f), "a bob and a sway with a hold");
    float held = 1e9f, rested = 0, worst = 0, lastLift = 0, jump = 0;
    bool climbs = true;
    for (int i = 0; i <= 2800; i++) {
      const float t = i * 0.01f;   // two periods
      const float lift = ttp::rt::set_motion_pose(skip, t, 0, nullptr, 0).lift;
      const float turn = ttp::rt::set_motion_pose(wheel, t, 0, nullptr, 0).sway;
      const float u = t / 14 - std::floor(t / 14);
      if (u > 0.25f && u < 0.5f) held = std::min(held, lift);
      if (u > 0.75f) rested = std::max(rested, lift);
      if (u > 0.0f && u < 0.25f && i && lift < lastLift) climbs = false;
      worst = std::max(worst, std::fabs(turn / (-236 * DEG) - lift / 3.5f));
      if (i) jump = std::max(jump, std::fabs(lift - lastLift));
      lastLift = lift;
    }
    check(near(held, 3.5f, 1e-4f), "it holds at the top for its share");
    check(rested == 0, "and rests at the bottom for its rest");
    check(climbs, "and only climbs on the way up");
    // (its fastest, mid-way up: pi h / 2 over a 3.5 s climb, 0.0157 a hundredth)
    check(jump < 0.0165f, "and never jumps (worst step " + std::to_string(jump) + ")");
    check(worst < 1e-5f, "a wheel with the same timing turns with the lift at every moment");
    SetMotion plain, zero;
    ttp::rt::parse_set_motion("anim_bob:h=3.5:p=14:r=0.25", plain);
    ttp::rt::parse_set_motion("anim_bob:h=3.5:p=14:r=0.25:t=0", zero);
    bool same = true;
    for (int i = 0; i < 300; i++) {
      same = same && ttp::rt::set_motion_pose(plain, i * 0.05f, 0.1f, nullptr, 0).lift
                         == ttp::rt::set_motion_pose(zero, i * 0.05f, 0.1f, nullptr, 0).lift;
    }
    check(same, "a one-way bob with no hold is the old one, bit for bit");
  }
  ttp::rt::parse_set_motion("anim_bob:h=0.3:p=2", m);
  SetMotion r0;
  ttp::rt::parse_set_motion("anim_bob:h=0.3:p=2:r=0", r0);
  check(ttp::rt::set_motion_pose(m, 0.7f, 0.2f, nullptr, 0).lift
            == ttp::rt::set_motion_pose(r0, 0.7f, 0.2f, nullptr, 0).lift, "a bob with no rest is the old bob");
  // 4c. A bouncing bob touches down every period and never passes its height.
  ttp::rt::parse_set_motion("anim_bob:h=0.2:p=0.5:b=1", m);
  float high = 0;
  for (int i = 0; i < 100; i++) high = std::max(high, ttp::rt::set_motion_pose(m, i * 0.01f, 0, nullptr, 0).lift);
  check(m.bobBounce && high > 0.19f && high <= 0.2f + 1e-6f, "a bounce never passes its height");
  check(near(ttp::rt::set_motion_pose(m, 1.0f, 0, nullptr, 0).lift, 0, 1e-5f)
            && near(ttp::rt::set_motion_pose(m, 0.25f, 0, nullptr, 0).lift, 0.2f, 1e-5f),
        "a bounce lands every period and tops out between");

  // 4d. Cloth.
  {
    std::string unk;
    check(ttp::rt::parse_set_motion("anim_flutter:d=16:p=1.4:n=5#flag", m, &unk) && unk.empty()
              && m.flutter && m.any() && !m.travels() && near(m.flutterDeg, 16)
              && near(m.flutterPeriod, 1.4f) && m.flutterJoints == 5 && !m.flutterHoist, "a flag's flutter");
    check(ttp::rt::parse_set_motion("anim_flutter:a=y:p=2.4#fb1", m, &unk) && unk.empty()
              && m.flutterHoist == 'y', "a feather banner names its hoist");
    check(ttp::rt::parse_set_motion("anim_drape+flutter#1", m, &unk) && unk.empty() && m.drape && m.flutter
              && m.flutterJoints == 4, "a flag on a draped pole, four segments by default");
    check(ttp::rt::parse_set_motion("anim_flutter:n=40", m) && m.flutterJoints == ttp::rt::kFlutterMax
              && ttp::rt::parse_set_motion("anim_flutter:n=0", m) && m.flutterJoints == 2,
          "the segments are clamped to what a skin can carry");
    // A flag flying along +z off the top of its pole (the pivot), hanging
    // down -y, a slab thin in x: the builders' flag_across.
    std::vector<float> slab;
    for (int i = 0; i < 8; i++) {
      slab.insert(slab.end(), { (i & 1) ? 0.03f : -0.03f, (i & 2) ? 0.0f : -0.5f, (i & 4) ? 0.84f : 0.04f });
    }
    const ttp::rt::SetFlutterFrame f = ttp::rt::set_motion_flutter_frame(slab.data(), 8, 3);
    check(near(f.u[2], 1, 1e-3f) && near(std::fabs(f.h[1]), 1, 1e-3f) && near(std::fabs(f.n[0]), 1, 1e-3f)
              && near(f.len, 0.84f, 1e-3f), "a cloth's fly, hoist and normal are read off its vertices");
    // The same slab built the other way round its pole flies the other way.
    for (size_t i = 2; i < slab.size(); i += 3) slab[i] = -slab[i];
    check(near(ttp::rt::set_motion_flutter_frame(slab.data(), 8, 3).u[2], -1, 1e-3f),
          "the fly points off the pivot");
    // A kit flag: a little taller than it flies, off a pole along y. It flies
    // sideways all the same; a signal flag hung twice as long as wide hangs.
    std::vector<float> kit, hung;
    for (int i = 0; i < 8; i++) {
      kit.insert(kit.end(), { (i & 1) ? 0.03f : -0.03f, (i & 2) ? -0.14f : -0.68f, (i & 4) ? 0.45f : 0.0f });
      hung.insert(hung.end(), { (i & 1) ? 0.03f : -0.03f, (i & 2) ? -0.14f : -1.06f, (i & 4) ? 0.25f : -0.25f });
    }
    check(near(ttp::rt::set_motion_flutter_frame(kit.data(), 8, 3).u[2], 1, 1e-3f),
          "a cloth near as tall as it flies flies sideways");
    check(near(ttp::rt::set_motion_flutter_frame(hung.data(), 8, 3).u[1], -1, 1e-3f), "a hung cloth's fly points down");
    // A feather banner: taller than it flies, held up its pole (y), flying to -x.
    std::vector<float> feather;
    for (int i = 0; i < 8; i++) {
      feather.insert(feather.end(), { (i & 1) ? -0.03f : -0.6f, (i & 2) ? 0.5f : 2.2f, (i & 4) ? 0.02f : -0.02f });
    }
    const ttp::rt::SetFlutterFrame tall = ttp::rt::set_motion_flutter_frame(feather.data(), 8, 3);
    const ttp::rt::SetFlutterFrame held = ttp::rt::set_motion_flutter_frame(feather.data(), 8, 3, 'y');
    check(near(tall.u[1], 1, 1e-3f) && near(held.u[0], -1, 1e-3f) && near(held.h[1], 1, 1e-3f)
              && near(std::fabs(held.n[2]), 1, 1e-3f) && near(held.len, 0.6f, 1e-3f),
          "a named hoist turns the fly across it");
    ttp::rt::parse_set_motion("anim_flutter:d=14:p=1.5:n=4", m);
    const int n = m.flutterJoints;
    constexpr int kMax = ttp::rt::kFlutterMax;
    ttp::rt::SetFlutterJoint q[kMax + 1], q2[kMax + 1];
    ttp::rt::set_motion_flutter_joints(m, f, 7.7f, 0.3f, q);
    ttp::rt::set_motion_flutter_joints(m, f, 7.7f, 0.3f, q2);
    bool same = true;
    for (int j = 0; j <= n; j++) for (int c = 0; c < 3; c++) same = same && q[j].pos[c] == q2[j].pos[c];
    check(same, "a cloth's pose is a function of its inputs");
    float stretch = 0, skew = 0, bend = 0, dipMost = 0, jump = 0, tip = 0;
    float lastOut[kMax] = {}, lastTip[3] = {};
    for (int i = 0; i <= 6000; i++) {
      const float t = i / 60.0f;          // a hundred seconds, a frame apart
      ttp::rt::set_motion_flutter_joints(m, f, t, 0.3f, q);
      check(q[0].pos[0] == 0 && q[0].pos[1] == 0 && q[0].pos[2] == 0, "the hoist stays on its pole");
      for (int j = 0; j < n; j++) {
        float d2 = 0;
        for (int c = 0; c < 3; c++) d2 += (q[j + 1].pos[c] - q[j].pos[c]) * (q[j + 1].pos[c] - q[j].pos[c]);
        stretch = std::max(stretch, std::fabs(std::sqrt(d2) - f.len / n));
        float out, dip;
        ttp::rt::set_motion_flutter_bend(m, t, 0.3f, j, out, dip);
        bend = std::max(bend, std::fabs(out));
        dipMost = std::max(dipMost, std::fabs(dip));
        if (i) jump = std::max(jump, std::fabs(out - lastOut[j]));
        lastOut[j] = out;
      }
      for (int j = 0; j <= n; j++) {
        const float* r = q[j].rot;
        skew = std::max(skew, std::fabs(r[0] * r[3] + r[1] * r[4] + r[2] * r[5]));
        skew = std::max(skew, std::fabs(r[0] * r[0] + r[1] * r[1] + r[2] * r[2] - 1));
      }
      if (i) for (int c = 0; c < 3; c++) tip = std::max(tip, std::fabs(q[n].pos[c] - lastTip[c]));
      for (int c = 0; c < 3; c++) lastTip[c] = q[n].pos[c];
    }
    check(stretch < 1e-4f, "a cloth bends and never stretches");
    check(skew < 1e-4f, "a cut turns, it does not shear");
    check(bend > 8 * DEG && bend <= 1.5f * 14 * DEG + 1e-5f && dipMost <= 0.9f * 14 * DEG + 1e-5f,
          "a joint bends, never past its bound (" + std::to_string(bend / DEG) + " deg)");
    check(jump < 3 * DEG && tip < 0.05f * f.len, "a cloth never jumps between frames (joint "
          + std::to_string(jump / DEG) + " deg, tip " + std::to_string(tip / f.len) + " of its fly)");
    // Not a pendulum: a period on, the cloth is somewhere else, every time.
    float back = 0;
    for (int i = 0; i < 40; i++) {
      float o0, o1, d;
      ttp::rt::set_motion_flutter_bend(m, i * 0.37f, 0.3f, n - 1, o0, d);
      for (float beat : { 0.5f, 1.0f }) {   // the ripple's own period, and the cloth's
        ttp::rt::set_motion_flutter_bend(m, i * 0.37f + beat * m.flutterPeriod, 0.3f, n - 1, o1, d);
        back += std::fabs(o1 - o0) / 80;
      }
    }
    check(back > 1 * DEG, "a cloth does not come round with its period (" + std::to_string(back / DEG)
          + " deg off, on average)");
    // The ripple runs hoist to fly: each joint's main swing lags the one before.
    float lead = 0;
    for (int i = 0; i < 3000; i++) {
      float o1, o2, d;
      const float t = i / 60.0f;
      ttp::rt::set_motion_flutter_bend(m, t, 0.3f, 1, o1, d);
      ttp::rt::set_motion_flutter_bend(m, t + m.flutterPeriod / (2.4f * n), 0.3f, 2, o2, d);
      lead += o1 * o2;
    }
    check(lead > 0, "the ripple travels from the hoist to the fly");
    float o0, o1, d;
    ttp::rt::set_motion_flutter_bend(m, 3.0f, ttp::rt::set_motion_phase(11), n - 1, o0, d);
    ttp::rt::set_motion_flutter_bend(m, 3.0f, ttp::rt::set_motion_phase(12), n - 1, o1, d);
    check(o0 != o1, "two cloths keep phases of their own");
  }

  check(ttp::rt::parse_set_motion("anim_swing+sway:deg=30", m) && m.sway && near(m.swayDeg, 25),
        "a typo'd verb or key changes nothing");
  std::string unknown;
  ttp::rt::parse_set_motion("anim_swing+sway:deg=30:d=22", m, &unknown);
  check(unknown == "verb 'swing', key 'deg=30' of sway" && near(m.swayDeg, 22),
        "and is reported (" + unknown + ")");
  unknown.clear();
  ttp::rt::parse_set_motion("anim_waddle+watch:r=30+hop:r=14:h=0.4#3", m, &unknown);
  check(unknown.empty(), "the penguin reports nothing");

  // 5. The shipped pieces.
  int pieces = 0;
  if (argc > 1) {
    if (DIR* d = opendir(argv[1])) {
      while (const dirent* e = readdir(d)) {
        const std::string name = e->d_name;
        if (name.compare(0, 4, "set-") != 0 || name.size() < 8
            || name.compare(name.size() - 4, 4, ".glb") != 0) continue;
        checkPiece(std::string(argv[1]) + "/" + name, name);
        pieces++;
      }
      closedir(d);
    }
    check(pieces > 0, std::string("set pieces found under ") + argv[1]);
  }

  std::printf("setmotion: %d checks, %d failures, %d pieces\n", checks, failures, pieces);
  return failures ? 1 : 0;
}
