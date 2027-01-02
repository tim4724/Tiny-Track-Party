// frame_check — buildFrame, buildHud, atRest, parseIds and parseRoster,
// driven directly.
//
// WHY IT EXISTS. runtime_check pins the cameras, the framing/fog solve and the
// split-screen grid, but it calls those three primitives itself: it never runs
// the 200-line block that ASSEMBLES a frame out of them. That block — which car
// lands in which roster slot, which cell gets which camera, what "held" means,
// which bananas are live — was the largest thing lifted out of the
// Filament-gated shim, and moving it into libttp-runtime bought it COMPILE
// coverage on all four legs and nothing more. This is the gate that executes it.
//
// ttp::rt::buildHud is here for exactly the same reason. hud_check replays the
// ui-corpus through `hudSlot`, which settles the per-car RULE and nothing else:
// the corpus carries snapshot-level values, not a live Game, so the block
// ASSEMBLY around it — roster-slot mapping, zeroing the slots no car claims, the
// header, the reused scratch — had compile-only coverage too. It needs a Game
// with a shuffled roster and a car-less seat, which is the fixture this file
// already stands up. It stays OUT of hud_check because these are behavioural
// assertions (see below), and that file is class-1 JS-recorded evidence.
//
// WHAT THIS IS. A BEHAVIOURAL gate, like hazard_check — not a corpus and not
// conformance evidence. SceneRenderer's frame assembly was deleted with the JS
// renderer, so there is no oracle left to record against; the assertions encode
// the invariants the code states, and say NOTHING about whether the port from JS
// was right. Only the golden traces can settle a parity question.
//
// WHY ASSERTIONS AND NOT A QUANTIZED CORPUS. Almost everything buildFrame does
// is exactly reproducible on every leg: the car block is `(float)` casts, one
// division and one multiply by STEER_SIGN; the counts and the roster mapping are
// integers; the fog bands and the still/free eyes are copies and adds. The two
// places that touch the platform's libm — the chase spring and the orbit
// cos/sin — are checked against a REFERENCE ChaseCam driven with the same
// inputs in this same process, so they are bit-equal here whatever the libm
// does. Nothing in this file needs the 4-significant-digit treatment
// runtime_check's corpus needs, so nothing in it takes it.

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <iterator>
#include <map>
#include <string>
#include <vector>

#include "ttp/camera.h"
#include "ttp/dmath.h"
#include "ttp/frame_builder.h"
#include "ttp/framing.h"
#include "ttp/game.h"
#include "ttp/hud.h"
#include "ttp/name_tags.h"
#include "ttp/jsmath.h"
#include "ttp/roster.h"
#include "ttp/race_track.h"
#include "ttp/util.h"
#include "ttp/vecmath.h"
#include "ttp_display.h"
#include "ttp_render.h"

using namespace ttp;
using ttp::rt::ChaseCam;
using ttp::rt::DisplayState;
using ttp::rt::Framing;
using ttp::rt::V3;

// The renderer measures the cell rect on the shipping path; this check has no
// renderer, so it reproduces the aspect off the raw grid instead. The rects
// differ (the renderer fits its grid to an aspect band), but the wiring these
// cases assert does not care which number it is handed.
static float caseAspect(const rt::DisplayState& d) {
  const uint32_t n = d.cells.empty() ? 1u : (uint32_t) d.cells.size();
  const uint32_t cols = ttp_grid_cols(n, d.width, d.height);
  const uint32_t rows = (n + cols - 1) / cols;
  const uint32_t w = d.width / cols, h = d.height / rows;
  return (float) w / (float) (h ? h : 1);
}


// ---------------------------------------------------------------------------
// The ABI's camera modes and libttp-runtime's enum are two spellings of one set
// of values. The ABI (runtime/ttp_display.h) is frozen and the library
// deliberately does not include it — it is emscripten-tagged and platform-facing
// — so the pair needs exactly one binding, and this is it.
//
// It used to live in the ABI shim, which is added to the build only with
// -DFILAMENT_SDK: no CI leg compiled it, so a renumbered enum reached every
// green leg and failed on one dev box. A test TU may include both headers (the
// emscripten tag is harmless here), and this one is built and ctested on
// ubuntu/macOS/wasm/tvOS-sim.
// ---------------------------------------------------------------------------
static_assert(TTP_CAM_STILL == ttp::rt::CAM_STILL, "camera mode drift");
static_assert(TTP_CAM_ORBIT == ttp::rt::CAM_ORBIT, "camera mode drift");
static_assert(TTP_CAM_BBOX == ttp::rt::CAM_BBOX, "camera mode drift");
static_assert(TTP_CAM_FREE == ttp::rt::CAM_FREE, "camera mode drift");
static_assert(TTP_CAM_FOLLOW == ttp::rt::CAM_FOLLOW, "camera mode drift");
static_assert(TTP_CAM_COVERAGE == ttp::rt::CAM_COVERAGE, "camera mode drift");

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

void checkF(float got, float want, const std::string& what) {
  checks++;
  if (got != want) {
    failures++;
    std::fprintf(stderr, "FAIL %s: got %.9g, want %.9g\n", what.c_str(), (double)got, (double)want);
  }
}

void checkU(uint32_t got, uint32_t want, const std::string& what) {
  checks++;
  if (got != want) {
    failures++;
    std::fprintf(stderr, "FAIL %s: got %u, want %u\n", what.c_str(), got, want);
  }
}

void checkMat(const float got[16], const float want[16], const std::string& what) {
  checks++;
  if (std::memcmp(got, want, 16 * sizeof(float)) != 0) {
    failures++;
    std::fprintf(stderr, "FAIL %s: camera world matrix differs\n", what.c_str());
    for (int i = 0; i < 16; i++) {
      if (got[i] != want[i])
        std::fprintf(stderr, "     [%2d] got %.9g, want %.9g\n", i, (double)got[i], (double)want[i]);
    }
  }
}

bool sameVec(const TtpVec3& o, const Vec3& v) {
  return o.x == (float)v.x && o.y == (float)v.y && o.z == (float)v.z;
}

// Every field of one car slot, against the Car the roster put in it.
void checkCar(const TtpCarInput& o, const Car& c, const std::string& what) {
  check(sameVec(o.pos, c.pose.pos), what + ".pos");
  check(sameVec(o.forward, c.pose.forward), what + ".forward");
  check(sameVec(o.up, c.pose.up), what + ".up");
  checkF(o.spd, c.vmax != 0 ? (float)(c.v / c.vmax) : 0.0f, what + ".spd");
  checkF(o.steer, (float)(ttp::STEER_SIGN * c.steer), what + ".steer");
  // steerYaw is the same input on the SIM'S curve — what the front wheels yaw
  // by (ttp_render.h). Deliberately SPELLED OUT rather than routed through
  // ttp::steerShape: the builder calls that function, so asking it the answer
  // would only prove the builder called it. This is the independent statement
  // of what the curve must be, and changing the shaping should turn it red.
  checkF(o.steerYaw,
         (float)(ttp::STEER_SIGN * ttp::js_sign(c.steer)
                 * ttp::dmath::pow(std::fabs(c.steer), ttp::getSteerExpo())),
         what + ".steerYaw");
  // …and the PROPERTY behind it, which is what actually catches a revert to the
  // raw tilt: expo > 1 pulls every interior point toward centre, so a shaped
  // wheel is always inside the tilt that produced it.
  if (c.steer != 0 && std::fabs(c.steer) < 1) {
    check(std::fabs(o.steerYaw) < std::fabs(o.steer),
          what + ".steerYaw is SHAPED — the wheels must not lead the car mid-range");
  }
  checkF(o.brake, (float)c.brake, what + ".brake");
  // Spelled out, as steerYaw is: a held brake lights nothing in a spin or
  // a slide, where it costs no speed, and lights in a boost (dressCars has one).
  checkF(o.brakeLamp, c.spinT > 0 || c.drifting ? 0.0f : (float)c.brake,
         what + ".brakeLamp");
  checkF(o.boostMul, (float)c.boostMul, what + ".boostMul");
  checkF(o.monster, c.monsterT > 0 ? 1.0f : 0.0f, what + ".monster");
  checkF(o.spin, (float)c.spin, what + ".spin");
  checkF(o.scrub, c.onWall ? 1.0f : 0.0f, what + ".scrub");
  if (c.drifting) checkF(o.hop, rt::driftHop((float) c.driftT), what + ".hop");
  else check(o.hop == 0, what + " hops only in a drift");
  checkF(o.airborne, c.h >= AIR_MIN ? 1.0f : 0.0f, what + ".airborne");
  // The kick rectangle is the sim's CURRENT footprint: the truck's while it
  // is a monster, the car's rest stats otherwise.
  if (c.monsterT > 0) {
    checkF(o.halfLen, (float)MONSTER_HALF_LEN, what + ".halfLen is the truck's");
    checkF(o.halfWid, (float)MONSTER_HALF_WID, what + ".halfWid is the truck's");
  } else {
    checkF(o.halfLen, (float)c.halfLen, what + ".halfLen");
    checkF(o.halfWid, (float)c.halfWid, what + ".halfWid");
  }
}

void checkEmptyHudSlot(const TtpHudSlot& s, const std::string& what) {
  TtpHudSlot zero;
  std::memset(&zero, 0, sizeof zero);
  check(std::memcmp(&s, &zero, sizeof zero) == 0,
        what + " — a roster slot no live car claims is zeroed, not stale");
}

void checkEmptySlot(const TtpCarInput& o, const std::string& what) {
  TtpCarInput zero;
  std::memset(&zero, 0, sizeof zero);
  check(std::memcmp(&o, &zero, sizeof zero) == 0,
        what + " — a roster slot with no car in the field is left entirely zeroed");
}

void checkView(const TtpViewInput& v, const float world[16], float fov, float aspect,
               float nearZ, float farZ, float fogNear, float fogFar, const std::string& what) {
  checkMat(v.world, world, what + ".world");
  checkF(v.fov, fov, what + ".fov");
  checkF(v.aspect, aspect, what + ".aspect");
  checkF(v.nearZ, nearZ, what + ".nearZ");
  checkF(v.farZ, farZ, what + ".farZ");
  checkF(v.fogNear, fogNear, what + ".fogNear");
  checkF(v.fogFar, fogFar, what + ".fogFar");
}

const double DT_MS = 1000.0 / 60.0;
const float DT = 1.0f / 60;

// The "square" case from runtime_check's framing table, so both gates solve the
// same rig and a framing change shows up in the corpus rather than only here.
const TtpTrackFraming TF = {12.5f, 1.5f, -30.25f, 182.0f, 14.0f, 176.0f, 1.0f};
const float MAX_ORBIT_DIST = 214.37f;

const Id P0 = Id::Num(0);
const Id P1 = Id::Num(1);
const Id P2 = Id::Str("cpu-bolt");
// In the roster, never in the field: a seat whose car has not been added (or has
// just been removed), which the shell can and does hand us mid-build.
const Id GHOST = Id::Str("no-such-car");

std::vector<PlayerDesc> threePlayers() {
  return {PlayerDesc{P0, false, Stats{}}, PlayerDesc{P1, false, Stats{}},
          PlayerDesc{P2, false, Stats{}}};
}

// THE DEFAULT camMode, asserted where nothing else can see it.
//
// `freshState` below force-sets it, and so does every other builder in this
// file — deliberately, because a test that wants ORBIT should say ORBIT. The
// consequence is that the DEFAULT-CONSTRUCTED value was exercised by nothing in
// the tree: flipping it back to CAM_STILL left all 48 ctests green.
//
// That matters more than a default usually would. Its whole job is to protect a
// shell that has NOT found `ttp_display_camera` — the web pushes a mode on the
// first cell-less frame and never reads it — so the only thing standing between
// a new platform and a lobby preview that is a still photograph is this one
// initialiser, and it was unguarded.
void testCameraDefault() {
  const DisplayState fresh;
  check(fresh.camMode == TTP_CAM_COVERAGE,
        "DisplayState default camMode is TTP_CAM_COVERAGE (the lobby's cuts)");
}

DisplayState freshState() {
  DisplayState d;
  d.width = 1920;
  d.height = 1080;
  d.framing = rt::solveFraming(TF, MAX_ORBIT_DIST);
  d.camMode = TTP_CAM_STILL;
  d.fog = true;
  return d;
}

// Give each car a distinct, non-zero set of cosmetic cues, so a slot that reads
// the wrong car (or a field that is never copied) cannot look right by accident.
void dressCars(Game& game) {
  Car& a = *game.cars()[0];
  a.v = 12.5; a.vmax = 25.0; a.steer = 0.37; a.brake = 0.5; a.boostMul = 1.75;
  a.monsterT = 0.0; a.spin = 0.9; a.onWall = true;

  Car& b = *game.cars()[1];
  // vmax 0 is the guard arm: a car with no top speed must read spd 0, not inf.
  b.v = 9.0; b.vmax = 0.0; b.steer = -0.62; b.brake = 0.125; b.boostMul = 1.0;
  b.monsterT = 1.5; b.spin = 0.0; b.onWall = false;

  Car& c = *game.cars()[2];
  // A held brake in a spin: its drag slows the car, not the brake (brakeLamp).
  c.v = 3.25; c.vmax = 26.5; c.steer = 0.11; c.brake = 0.25; c.boostMul = 1.0;
  c.monsterT = 0.0; c.spin = 0.25; c.spinT = 0.5; c.onWall = false;
}

float carSpd(const Car& c) { return c.vmax != 0 ? (float)(c.v / c.vmax) : 0.0f; }

// ---------------------------------------------------------------------------
// 1. parseIds — the ABI's JSON id arrays. Numbers and strings are DISTINCT
//    identities; anything else in the array, and any non-array text, is dropped
//    rather than decayed into car 0.
// ---------------------------------------------------------------------------
void testParseIds() {
  check(rt::parseIds(nullptr).empty(), "parseIds(nullptr) is empty");
  check(rt::parseIds("").empty(), "parseIds(\"\") is empty");
  check(rt::parseIds("[]").empty(), "parseIds(\"[]\") is empty");
  check(rt::parseIds("not json").empty(), "parseIds ignores unparseable text");
  check(rt::parseIds("{\"0\":1}").empty(), "parseIds ignores a non-array");
  check(rt::parseIds("3").empty(), "parseIds ignores a bare scalar");

  const std::vector<Id> ids = rt::parseIds("[2, \"cpu-bolt\", null, true, [7], {\"a\":1}, 0]");
  check(ids.size() == 3, "parseIds keeps only the numbers and strings, in array order");
  if (ids.size() == 3) {
    check(ids[0] == Id::Num(2), "parseIds: a number id");
    check(ids[1] == Id::Str("cpu-bolt"), "parseIds: a string id");
    check(ids[2] == Id::Num(0), "parseIds: 0 is an id, not an absence");
    check(!(ids[1] == Id::Num(0)), "parseIds keeps string and number identities distinct");
  }
}

// ---------------------------------------------------------------------------
// 1b. parseRoster — ttp_display_build's roster argument.
//
//     THIS IS THE GATE THAT REPLACED A FORMAT. The liveries used to reach the
//     renderer as "track.bin", packed by public/shared/trackBin.js and unpacked
//     by TtpRenderer.cpp, and NOTHING in the tree could see the two disagree —
//     no corpus recorded a track.bin, and the renderer compiles on one machine
//     configuration. The arithmetic lives in libttp-runtime now precisely so a
//     ctest on every leg can run it, and this is that ctest.
//
//     A behavioural gate, like its neighbours: these assertions encode what the
//     JS writer did, transcribed from it, and are not parity evidence.
// ---------------------------------------------------------------------------
void testParseRoster() {
  check(rt::parseRoster(nullptr).ids.empty(), "parseRoster(nullptr) is empty");
  check(rt::parseRoster("not json").ids.empty(), "parseRoster ignores unparseable text");
  check(rt::parseRoster("[]").ids.empty(), "an empty roster is legal — it is the lobby preview");
  check(rt::parseRoster("[{\"carIndex\":1}]").ids.empty(),
        "a slot with no id is dropped: it could never be matched to a car");

  // The livery: '#rrggbb' -> 0xAABBGGRR, opaque.
  check(rt::liveryABGR("#ff8000") == 0xFF0080FFu, "livery: red/green/blue land in the right bytes");
  check(rt::liveryABGR("") == 0xFF888888u, "an ABSENT colour is the grey the JS default was");
  check(rt::liveryABGR("#zzzzzz") == 0xFF000000u,
        "an UNPARSEABLE colour is opaque black — parseInt's NaN through the old bit-ops");

  const rt::Roster r = rt::parseRoster(
      "[{\"id\":2,\"carIndex\":1,\"color\":\"#112233\"},"
      " {\"id\":\"ai-0\",\"carIndex\":0,\"color\":\"#445566\"},"
      " {\"id\":7}]");
  check(r.ids.size() == 3 && r.cars.size() == 3, "ids and cars are the same list, in slot order");
  if (r.ids.size() == 3 && r.cars.size() == 3) {
    check(r.ids[0] == Id::Num(2) && r.ids[1] == Id::Str("ai-0"),
          "a slot id keeps its JSON-scalar identity");
    check(r.cars[0].carIndex == 1 && r.cars[1].carIndex == 0,
          "carIndex crosses raw — it is the re-roster plan's model-change signal");
    check(r.cars[2].colorABGR == 0xFF888888u && r.cars[2].carIndex == 0,
          "a slot with only an id still builds — grey, first model");
  }
  check(r.players == std::vector<bool>{ true, true, true },
        "a slot with no `player` key is a player's: only the attract fill says otherwise");
  check(rt::parseRoster("[{\"id\":\"demo-0\",\"player\":false}]").players
            == std::vector<bool>{ false },
        "`player: false` marks a CPU slot");
}

// ---------------------------------------------------------------------------
// 1c. planReroster — what ttp_display_reroster may change on a LIVE scene.
//
//     The stakes are the lobby preview's camera: a car pick used to tear the
//     whole scene down (build resets the orbit to its start bearing), so the
//     decision "this is a re-dress, not a build" is what keeps the turntable
//     turning. The renderer work is SDK-gated and untestable here; the
//     decision is not, which is why it lives in ttp/roster.h.
// ---------------------------------------------------------------------------
void testPlanReroster() {
  const auto roster = [](const char* json) { return rt::parseRoster(json); };
  const rt::Roster base = roster(
      "[{\"id\":1,\"carIndex\":0,\"color\":\"#112233\"},"
      " {\"id\":\"ai-0\",\"carIndex\":1,\"color\":\"#445566\"}]");

  const rt::RerosterPlan same = rt::planReroster(base, base);
  check(same.ok && same.remodel.empty() && same.redress.empty(),
        "an identical roster is a legal re-dress that touches nothing");

  check(!rt::planReroster(base, roster("[{\"id\":1,\"carIndex\":0}]")).ok,
        "a slot count change is a build, never a re-dress");
  check(!rt::planReroster(base, roster(
            "[{\"id\":\"ai-0\",\"carIndex\":1,\"color\":\"#445566\"},"
            " {\"id\":1,\"carIndex\":0,\"color\":\"#112233\"}]")).ok,
        "reordered ids are a build — slot identity is baked into the scene");

  const rt::RerosterPlan model = rt::planReroster(base, roster(
      "[{\"id\":1,\"carIndex\":3,\"color\":\"#112233\"},"
      " {\"id\":\"ai-0\",\"carIndex\":1,\"color\":\"#445566\"}]"));
  check(model.ok && model.remodel == std::vector<uint32_t>{ 0 } && model.redress.empty(),
        "a car pick is a REMODEL of that slot alone");

  const rt::RerosterPlan dress = rt::planReroster(base, roster(
      "[{\"id\":1,\"carIndex\":0,\"color\":\"#112233\"},"
      " {\"id\":\"ai-0\",\"carIndex\":1,\"color\":\"#0000ff\"}]"));
  check(dress.ok && dress.remodel.empty() && dress.redress == std::vector<uint32_t>{ 1 },
        "a livery change under the same model is a RE-DRESS");

  // A model change wins over a simultaneous livery change: the remodel path
  // rebuilds everything the redress path would have.
  const rt::RerosterPlan both = rt::planReroster(base, roster(
      "[{\"id\":1,\"carIndex\":2,\"color\":\"#ff0000\"},"
      " {\"id\":\"ai-0\",\"carIndex\":1,\"color\":\"#445566\"}]"));
  check(both.ok && both.remodel == std::vector<uint32_t>{ 0 } && both.redress.empty(),
        "a slot changing model AND livery is listed once, as a remodel");

  // The body wears its paint and its skin, so either one is a remodel too, and
  // a roster that names neither is a car as it was built.
  const auto worn = [&](const char* wear) {
    return rt::planReroster(base, roster((std::string("[{\"id\":1,\"carIndex\":0,\"color\":\"#112233\"") + wear +
        "},{\"id\":\"ai-0\",\"carIndex\":1,\"color\":\"#445566\"}]").c_str())).remodel;
  };
  check(base.cars[0].paint == -1 && base.cars[0].skin == 0, "no paint, no skin: as built");
  check(worn(",\"paint\":4") == std::vector<uint32_t>{ 0 }, "a new paint is a remodel");
  check(worn(",\"skin\":2") == std::vector<uint32_t>{ 0 }, "a new skin is a remodel");
  check(worn(",\"paint\":-1,\"skin\":0").empty(), "the same wear is no change");

  // The car a phone just picked or joined in, which the lobby's coverage cuts to.
  check(same.featured == -1, "featured: nothing changed, no car");
  check(model.featured == 0, "featured: the remodelled slot");
  check(dress.featured == 1, "featured: the re-dressed slot");
  check(rt::planReroster(base, roster(
            "[{\"id\":1,\"carIndex\":0,\"color\":\"#ff0000\"},"
            " {\"id\":\"ai-0\",\"carIndex\":2,\"color\":\"#445566\"}]")).featured == 0,
        "featured: the LOWEST changed slot, whichever list holds it");

  // The attract field's slots keep their ids whoever drives them, so a join
  // is a CPU slot turning into a player's — a re-dress even when its car and
  // livery happen to match, and featured; a leave hands one back, never featured.
  const rt::Roster fill = roster(
      "[{\"id\":\"demo-0\",\"carIndex\":0,\"color\":\"#112233\",\"player\":false},"
      " {\"id\":\"demo-1\",\"carIndex\":1,\"color\":\"#445566\",\"player\":false}]");
  const rt::Roster joined = roster(
      "[{\"id\":\"demo-0\",\"carIndex\":0,\"color\":\"#112233\",\"player\":false},"
      " {\"id\":\"demo-1\",\"carIndex\":1,\"color\":\"#445566\"}]");
  const rt::RerosterPlan join = rt::planReroster(fill, joined);
  check(join.ok && join.remodel.empty() && join.redress.empty() && join.featured == 1,
        "a join is a re-dress that features the joiner's slot");
  const rt::Roster left = roster(
      "[{\"id\":\"demo-0\",\"carIndex\":0,\"color\":\"#112233\",\"player\":false},"
      " {\"id\":\"demo-1\",\"carIndex\":3,\"color\":\"#445566\",\"player\":false}]");
  const rt::RerosterPlan leave = rt::planReroster(joined, left);
  check(leave.ok && leave.remodel == std::vector<uint32_t>{ 1 } && leave.featured == -1,
        "a leave re-dresses the slot back to the fill and features nobody");
}

// ---------------------------------------------------------------------------
// 2. atRest — the pose survives, every motion cue dies. This is the whole
//    definition of a "held" car (ttp_display_hold).
// ---------------------------------------------------------------------------
void testAtRest() {
  TtpCarInput c;
  std::memset(&c, 0, sizeof c);
  c.pos = {1.5f, 2.25f, -3.75f};
  c.forward = {0.5f, 0.0f, 0.5f};
  c.up = {0.0f, 1.0f, 0.0f};
  c.spd = 0.8f; c.steer = -0.4f; c.steerYaw = -0.3f; c.brake = 0.6f; c.brakeLamp = 0.6f; c.boostMul = 1.9f;
  c.monster = 1.0f; c.spin = 2.5f; c.scrub = 1.0f;
  c.hop = 0.1f; c.drift = c.driftHeat = c.driftWind = 1.0f;

  rt::atRest(c);
  check(c.hop == 0, "atRest lands a hop");
  check(c.drift == 0, "atRest ends a drift's tint");
  check(c.driftHeat == 0, "atRest cools the tyres");
  check(c.driftWind == 0, "atRest stops drift wind");

  check(c.pos.x == 1.5f && c.pos.y == 2.25f && c.pos.z == -3.75f, "atRest keeps the position");
  check(c.forward.x == 0.5f && c.up.y == 1.0f, "atRest keeps the orientation");
  checkF(c.spd, 0.0f, "atRest zeroes spd");
  checkF(c.steer, 0.0f, "atRest zeroes steer");
  checkF(c.steerYaw, 0.0f, "atRest zeroes steerYaw — a held car's wheels centre too");
  checkF(c.brake, 0.0f, "atRest zeroes brake");
  checkF(c.brakeLamp, 0.0f, "atRest puts the brake lamps out");
  checkF(c.spin, 0.0f, "atRest zeroes spin");
  checkF(c.scrub, 0.0f, "atRest zeroes scrub");
  checkF(c.boostMul, 1.0f, "atRest returns boostMul to 1, not 0");
  checkF(c.monster, 1.0f, "atRest keeps the monster transform (a shape, not a motion cue)");
}

// A drift's look (TtpCarInput::drift) is driftMix grown with what the slide
// saves, on every car (the renderer keeps the rubber to a followed car).
void testDriftTint(const GameTrack& track) {
  Game game(threePlayers(), track, nullptr);
  dressCars(game);
  for (auto& c : game.cars()) { c->drifting = true; c->driftMix = 0.5; c->slideGain = 0.6; }
  DisplayState d = freshState();
  d.roster = {P0, P2};
  d.cells = {P0};
  const auto* frame = rt::buildFrame(d, &game, DT, caseAspect(d));
  const TtpCarInput* cars = ttp_frame_cars(frame);
  const float want = 0.5f * (rt::DRIFT_LOOK_FLOOR + (1 - rt::DRIFT_LOOK_FLOOR) * 0.6f);
  checkF(cars[0].drift, want, "a slide looks by driftMix, grown with what it saves");
  checkF(cars[1].drift, want, "…a bot's as well as a player's");

  constexpr auto tyreLooks = TTP_FRAME_DRIFT_TYRES | TTP_FRAME_DRIFT_RUBBER;
  checkU(frame->flags & tyreLooks, tyreLooks, "heat and skid marks are on");

  checkU(frame->flags & TTP_FRAME_DRIFT_BOOST, 0, "the boost look is opt-in");
  debugDriftBoost(1);
  Car& car = *game.cars()[0];
  car.driftChargeT = 0.6;
  frame = rt::buildFrame(d, &game, DT, caseAspect(d));
  checkU(frame->flags & TTP_FRAME_DRIFT_BOOST, TTP_FRAME_DRIFT_BOOST, "the renderer reads sim heat in boost mode");
  checkF(ttp_frame_cars(frame)[0].driftHeat, (float) driftBoostCharge(car), "wheel heat receives the sim's charge");
  checkF(ttp_frame_cars(frame)[0].driftWind, 0, "charging has no wind streaks");
  checkF(ttp_frame_cars(frame)[1].driftHeat, 0, "a slide alone does not warm the tyres in boost mode");
  car.drifting = false;
  car.driftChargeT = 0;
  car.driftKick = 0.02;
  car.boostMul = 1;
  frame = rt::buildFrame(d, &game, DT, caseAspect(d));
  cars = ttp_frame_cars(frame);
  check(cars[0].driftHeat > 0, "tyres still look warm during the exit kick");
  checkF(cars[0].driftHeat, (float) driftBoostHeat(car), "wheel heat receives the remaining boost");
  checkF(cars[0].driftWind, (float) driftBoostWind(car), "drift wind tracks the remaining exit kick");
  checkF(cars[0].boostMul, 1, "drift wind leaves the item boost input alone");
  car.driftKick = 0;
  frame = rt::buildFrame(d, &game, DT, caseAspect(d));
  checkF(ttp_frame_cars(frame)[0].driftWind, 0, "drift wind ends when the kick runs out");
  debugDriftBoost(-1);
}

// ---------------------------------------------------------------------------
// 3. The car block: ROSTER order, by identity. The renderer bakes each slot's
//    model and livery at scene build, so slot i must keep carrying the car the
//    roster named — `cars()` is insertion order and is deliberately not it.
// ---------------------------------------------------------------------------
void testCarsAndRoster(const GameTrack& track) {
  Game game(threePlayers(), track, nullptr);
  dressCars(game);
  const Car& c0 = *game.cars()[0];
  const Car& c1 = *game.cars()[1];
  const Car& c2 = *game.cars()[2];

  DisplayState d = freshState();
  // Deliberately NOT insertion order, and with a seat whose car is absent.
  d.roster = {P2, P0, GHOST, P1};



  const TtpFrameInput* h = rt::buildFrame(d, &game, DT, caseAspect(d));
  const TtpCarInput* cars = ttp_frame_cars(h);

  checkU(h->version, TTP_FRAME_INPUT_VERSION, "header version");
  checkF(h->dt, DT, "header dt");
  checkU(h->carCount, 4, "carCount is the ROSTER size, not the field size");
  checkU(h->viewCount, 1, "no cells means one overview view");
  checkU(h->boxCount, (uint32_t)game.boxes().size(), "boxCount");
  checkU(h->burstCount, 0, "no detonations, no bursts");
  checkU(h->flags & TTP_FRAME_DIVIDERS, TTP_FRAME_DIVIDERS,
         "the cell dividers are on unless a shell says otherwise");
  checkU(h->hudCount, 0, "no cells means no cell overlays");
  checkF(h->sceneT, DT, "sceneT accumulates dt");

  checkCar(cars[0], c2, "slot 0 (cpu-bolt)");
  checkCar(cars[1], c0, "slot 1 (0)");
  checkEmptySlot(cars[2], "slot 2 (no-such-car)");
  checkCar(cars[3], c1, "slot 3 (1)");

  // The mapping is by identity, so it must survive the field being reordered
  // under a fixed roster.
  check(!sameVec(cars[0].pos, c0.pose.pos) || !sameVec(cars[1].pos, c2.pose.pos),
        "the roster mapping is not simply insertion order");

  // No bound session: every slot empty, no props, still exactly one view.
  DisplayState e = freshState();
  e.roster = {P0, P1};
  const TtpFrameInput* n = rt::buildFrame(e, nullptr, DT, caseAspect(e));
  checkU(n->carCount, 2, "an unbound display still emits a slot per roster entry");
  checkU(n->boxCount, 0, "an unbound display has no boxes");
  checkU(n->bananaCount, 0, "an unbound display has no bananas");
  checkU(n->rocketCount, 0, "an unbound display has no rockets");
  checkU(n->viewCount, 1, "an unbound display draws one overview");
  checkEmptySlot(ttp_frame_cars(n)[0], "unbound slot 0");
  checkEmptySlot(ttp_frame_cars(n)[1], "unbound slot 1");
}

// ---------------------------------------------------------------------------
// 4. Hold — the pause overlay and the end-of-race fast-forward. While the sizes
//    match the last-read field is re-emitted verbatim; when a seat expires
//    mid-pause the roster shrinks, the memcpy cannot fire, and the LIVE read has
//    to be put at rest instead or the frozen field spins its wheels behind the
//    overlay.
// ---------------------------------------------------------------------------
void testHold(const GameTrack& track) {
  Game game(threePlayers(), track, nullptr);
  dressCars(game);

  DisplayState d = freshState();
  d.roster = {P0, P1, GHOST, P2};

  const TtpFrameInput* h = rt::buildFrame(d, &game, DT, caseAspect(d));
  std::vector<TtpCarInput> live(ttp_frame_cars(h), ttp_frame_cars(h) + h->carCount);
  check(d.held.size() == 4, "a live frame keeps the field, so a later hold has something to hold");

  // Move the world on. A held frame must not notice.
  Car& a = *game.cars()[0];
  a.pose.pos = Vec3(a.pose.pos.x + 25.0, a.pose.pos.y + 4.0, a.pose.pos.z - 9.0);
  a.v = 24.0;
  a.steer = -0.9;
  a.spin = 3.0;

  d.hold = true;
  h = rt::buildFrame(d, &game, DT, caseAspect(d));
  checks++;
  if (std::memcmp(ttp_frame_cars(h), live.data(), live.size() * sizeof(TtpCarInput)) != 0) {
    failures++;
    std::fprintf(stderr, "FAIL a held frame re-emits the last-read field verbatim\n");
  }

  // A seat expires mid-pause: its car is forfeit and the scene rebuilds with a
  // shorter roster, so the sizes no longer match.
  d.roster = {P0, P1, P2};
  h = rt::buildFrame(d, &game, DT, caseAspect(d));
  const TtpCarInput* held = ttp_frame_cars(h);
  checkU(h->carCount, 3, "the shortened roster is what the frame carries");
  check(sameVec(held[0].pos, a.pose.pos),
        "a hold that outlived its field falls back to the LIVE pose");
  checkF(held[0].spd, 0.0f, "…with speed at rest");
  checkF(held[0].steer, 0.0f, "…with steer at rest");
  checkF(held[0].spin, 0.0f, "…with spin at rest");
  checkF(held[0].brake, 0.0f, "…with brake at rest");
  checkF(held[0].scrub, 0.0f, "…with scrub at rest");
  checkF(held[0].boostMul, 1.0f, "…and boostMul back at 1");
  check(d.held.size() == 3, "the re-read field replaces the stale one");

  // Releasing the hold goes straight back to the live read.
  d.hold = false;
  h = rt::buildFrame(d, &game, DT, caseAspect(d));
  checkCar(ttp_frame_cars(h)[0], a, "released hold, slot 0");

  const uint32_t before = h->rocketCount;
  rt::setHold(d, true);
  game.stageRocket(12, 0, 9, P0);
  h = rt::buildFrame(d, &game, DT, caseAspect(d));
  checkU(h->rocketCount, before, "a finish batch cannot reveal a new projectile");
  rt::setHold(d, false);
  h = rt::buildFrame(d, &game, DT, caseAspect(d));
  checkU(h->rocketCount, before + 1, "the release reads live projectiles again");
}

// ---------------------------------------------------------------------------
// 4a. WHICH FRAMES READ THE SCENERY (filmsScenery). A race's build leaves the
//     lens's obstacles and the loop shots unfilled, and a frame fills them the
//     first time this says yes — so a yes it misses films the lobby from
//     inside a house, and a yes too many is a race frame that hitches.
// ---------------------------------------------------------------------------
void testFilmsScenery(const GameTrack& track) {
  Game game(threePlayers(), track, nullptr);
  DisplayState d = freshState();
  d.roster = {P0, P1, P2};
  d.camMode = TTP_CAM_COVERAGE;
  check(rt::filmsScenery(d, &game), "the lobby's coverage over a field reads the scenery");
  d.camMode = TTP_CAM_FOLLOW;
  check(rt::filmsScenery(d, &game), "…and so does the follow cam");
  for (const int mode : { TTP_CAM_STILL, TTP_CAM_ORBIT, TTP_CAM_BBOX, TTP_CAM_FREE }) {
    d.camMode = mode;
    check(!rt::filmsScenery(d, &game), "camera mode " + std::to_string(mode) + " reads no scenery");
  }
  d.camMode = TTP_CAM_COVERAGE;
  check(!rt::filmsScenery(d, nullptr), "no field to film: coverage holds its wide shot");
  d.cells = {P0};
  check(!rt::filmsScenery(d, &game), "a cell car drawn: the race's chase rigs read none");
  d.cells = {GHOST};
  check(rt::filmsScenery(d, &game), "a cell whose car is not in the field is the overview again");
  d.cells.clear();
  rt::buildFrame(d, &game, DT, caseAspect(d));   // a live frame to hold
  d.hold = true;
  check(rt::filmsScenery(d, nullptr), "a held field is filmed with no session behind it");
}

// ---------------------------------------------------------------------------
// 4b. A held field's chase rig stays with its parked car even if the sim
//     has moved under it.
// ---------------------------------------------------------------------------
void testHeldChaseCam(const GameTrack& track) {
  Game game(threePlayers(), track, nullptr);
  dressCars(game);

  DisplayState d = freshState();
  d.roster = {P0, P1, P2};
  d.cells = {P0};

  Car& a = *game.cars()[0];
  const Vec3 parked = a.pose.pos;
  rt::buildFrame(d, &game, DT, caseAspect(d));   // a live frame to hold

  // The victory lap: the sim carries this car a long way from where it is drawn.
  a.pose.pos = Vec3(parked.x + 120.0, parked.y, parked.z + 120.0);
  a.v = 30.0;

  d.hold = true;
  const TtpFrameInput* h = nullptr;
  for (int i = 0; i < 90; i++) h = rt::buildFrame(d, &game, DT, caseAspect(d));

  const float* w = ttp_frame_views(h)[0].world;
  const V3 eye{ w[12], w[13], w[14] };
  const V3 body{ ttp_frame_cars(h)[0].pos.x, ttp_frame_cars(h)[0].pos.y,
                 ttp_frame_cars(h)[0].pos.z };
  const V3 live{ (float) a.pose.pos.x, (float) a.pose.pos.y, (float) a.pose.pos.z };
  const auto dist = [](V3 a, V3 b) { return std::sqrt(rt::dot(a - b, a - b)); };
  const float toBody = dist(eye, body), toLive = dist(eye, live);
  // A settled parked shot is CHASE_DIST behind and CHASE_HEIGHT above, so the
  // eye sits within a couple of units of the body it is watching. The live pose
  // is 170 units away: the two arms cannot both be satisfied by accident.
  check(toBody < 3.0f,
        "a held cell's camera settles on the body ON SCREEN (" +
            std::to_string(toBody) + "u)");
  check(toLive > 100.0f,
        "…and not on the pose the sim moved on to (" + std::to_string(toLive) + "u)");
}

// ---------------------------------------------------------------------------
// 4b'. A screenshot's held race keeps the camera a driven car had: the rig moves
//      for the race time stepped (rigDt), so none once held. On frame time it
//      closes up on the stopped car, which is the control arm. The frame carries
//      the same time (raceDt), which is what an explosion burns by.
// ---------------------------------------------------------------------------
void testShotHoldChaseCam(const GameTrack& track) {
  const auto gap = [&](float heldRigDt, float* driven) {
    Game game(threePlayers(), track, nullptr);
    dressCars(game);
    DisplayState d = freshState();
    d.roster = {P0, P1, P2};
    d.cells = {P0};
    Car& a = *game.cars()[0];
    a.v = a.vmax;
    const auto eyeGap = [&](const TtpFrameInput* h) {
      const float* w = ttp_frame_views(h)[0].world;
      const V3 off = V3{ w[12], w[13], w[14] } - rt::v3(a.pose.pos);
      return std::sqrt(rt::dot(off, off));
    };
    const TtpFrameInput* h = nullptr;
    for (int i = 0; i < 120; i++) {
      a.pose.pos.addScaledVector(a.pose.forward, a.v * DT);
      d.rigDt = DT;
      h = rt::buildFrame(d, &game, DT, caseAspect(d));
    }
    *driven = eyeGap(h);
    for (int i = 0; i < 60; i++) {
      d.rigDt = heldRigDt;
      h = rt::buildFrame(d, &game, DT, caseAspect(d));
    }
    checkF(h->raceDt, heldRigDt < 0 ? DT : heldRigDt, "raceDt is the race time stepped");
    return eyeGap(h);
  };
  float driven = 0;
  const float held = gap(0, &driven), settled = gap(-1, &driven);
  check(std::fabs(held - driven) < 1e-4f, "a held shot keeps the driven car's camera (" +
        std::to_string(held) + "u against " + std::to_string(driven) + "u)");
  check(driven - settled > 0.1f, "…which on frame time closes up on it (" + std::to_string(settled) + "u)");
}

// ---------------------------------------------------------------------------
// 4c. THE CHASE FRAMES A CAR THE SAME AT ANY FRAME RATE. The rig was tuned as a
//     plain lerp at 60 Hz, whose lag behind a moving car shrinks as the frame
//     grows: with frame times mixing 33 and 50 ms the car surged at the lens and
//     back several times a second. The oracle is that tuned lerp, written out
//     here. At 60 Hz the rig must BE it, frame for frame from the first; at
//     30/20 fps it must hold the lerp's settled 60 Hz gap to a millimetre. The
//     same lerp on the uneven run is the control arm: it must move by far more,
//     or the check could not fail.
// ---------------------------------------------------------------------------
void testChaseFrameRate() {
  const float uneven[] = { 1.0f / 30, 1.0f / 30, 1.0f / 20, 1.0f / 30, 1.0f / 20, 1.0f / 20, 1.0f / 30 };
  for (float spd : { 0.3f, 1.0f, 1.5f }) {
    const std::string w = "chase at spd " + std::to_string(spd).substr(0, 3);
    const double v = spd * ttp::VMAX;
    struct Lerp { V3 pos, target; bool init = false; };
    const auto lerpStep = [spd](Lerp& l, const Pose& p, float dt) {
      const V3 c = rt::v3(p.pos), fwd = rt::v3(p.forward), up = rt::v3(p.up);
      const V3 want = c + fwd * -(rt::CHASE_DIST + rt::CHASE_DIST_GAIN * spd) + up * rt::CHASE_HEIGHT;
      const V3 wantTgt = c + fwd * rt::CHASE_LOOK + up * rt::CHASE_TGT_UP;
      const float k = rt::CAM_POS_RATE + rt::CAM_POS_RATE_SPD * spd * spd;
      if (!l.init) { l.pos = want; l.target = wantTgt; l.init = true; return; }
      l.pos = rt::lerp(l.pos, want, 1 - std::exp(-k * dt));
      l.target = rt::lerp(l.target, wantTgt, 1 - std::exp(-rt::CAM_TGT_RATE * dt));
    };
    // A straight run along +X, well off the origin: `visit` sees each step's
    // pose, dt and the time so far.
    const auto drive = [v](auto dtAt, auto visit) {
      Pose pose;
      pose.forward = Vec3(1.0, 0.0, 0.0);
      pose.up = Vec3(0.0, 1.0, 0.0);
      double x = 40.0, t = 0;
      for (int i = 0; t < 4.0; i++) {
        const float dt = dtAt(i);
        x += v * dt;
        t += dt;
        pose.pos = Vec3(x, 3.0, 25.0);
        visit(pose, dt, t);
      }
    };
    const auto dist = [](V3 a, V3 b) { return std::sqrt(rt::dot(a - b, a - b)); };
    // The eye's gap behind the car and the look point's lead ahead of it.
    const auto gapOf = [](const Pose& p, V3 eye) { return (float) p.pos.x - eye.x; };
    const auto leadOf = [](const Pose& p, V3 tgt) { return tgt.x - (float) p.pos.x; };

    ChaseCam a;
    Lerp ref;
    float off60 = 0, gap = 0, lead = 0;
    drive([](int) { return 1.0f / 60; }, [&](const Pose& p, float dt, double) {
      a.update(p, spd, dt);
      lerpStep(ref, p, dt);
      off60 = std::max({ off60, dist(a.pos, ref.pos), dist(a.target, ref.target) });
      gap = gapOf(p, ref.pos);
      lead = leadOf(p, ref.target);
    });
    ChaseCam b;
    Lerp ctl;
    float offGap = 0, offLead = 0, ctlGap = 0;
    drive([&](int i) { return uneven[i % std::size(uneven)]; }, [&](const Pose& p, float dt, double t) {
      b.update(p, spd, dt);
      lerpStep(ctl, p, dt);
      if (t < 2.0) return;
      offGap = std::max(offGap, std::fabs(gapOf(p, b.pos) - gap));
      offLead = std::max(offLead, std::fabs(leadOf(p, b.target) - lead));
      ctlGap = std::max(ctlGap, std::fabs(gapOf(p, ctl.pos) - gap));
    });
    const auto mm = [](float m) { return std::to_string(m * 1000).substr(0, 5) + " mm"; };
    check(off60 < 1e-4f, w + ": at 60 Hz the rig IS the tuned lerp, every frame (off by " + mm(off60) + ")");
    check(offGap < 1e-3f, w + ": at 30/20 fps the eye keeps the 60 Hz gap (off by " + mm(offGap) + ")");
    check(offLead < 1e-3f, w + ": …and the look point its lead (off by " + mm(offLead) + ")");
    check(ctlGap > 1e-2f, w + ": the plain lerp at 30/20 fps does not (off by " + mm(ctlGap) + ")");
  }
}

// ---------------------------------------------------------------------------
// 5. The single overview view: all four camera modes, both fog arms, the
//    aspect, and the near/far planes that differ between the fitted rigs and the
//    free inspector cam.
// ---------------------------------------------------------------------------
void testOverviewViews(const GameTrack& track) {
  Game game(threePlayers(), track, nullptr);
  DisplayState d = freshState();
  d.roster = {P0, P1, P2};
  const Framing& f = d.framing;
  const float aspect = 1920.0f / 1080.0f;

  // --- STILL: the fitted whole-track iso view, held still.
  {
    d.camMode = TTP_CAM_STILL;
    const float before = d.orbitAngle;
    const TtpFrameInput* h = rt::buildFrame(d, &game, DT, caseAspect(d));
    float want[16];
    rt::lookAtWorld(want, f.center + f.ovOffset, f.center, V3{0, 1, 0});
    checkView(ttp_frame_views(h)[0], want, rt::OVERVIEW_FOV, aspect, rt::OV_NEAR, rt::OV_FAR,
              f.ovFogNear, f.ovFogFar, "still");
    checkF(d.orbitAngle, before, "the still view does not advance the turntable");
  }

  // --- ORBIT: the turntable, at the overview ring.
  {
    d.camMode = TTP_CAM_ORBIT;
    const float want_angle = d.orbitAngle + rt::LOBBY_ORBIT_SPEED * DT;
    const TtpFrameInput* h = rt::buildFrame(d, &game, DT, caseAspect(d));
    checkF(d.orbitAngle, want_angle, "orbit advances by LOBBY_ORBIT_SPEED * dt");
    const V3 eye = {f.center.x + std::cos(want_angle) * f.ovRadius, f.center.y + f.ovHeight,
                    f.center.z + std::sin(want_angle) * f.ovRadius};
    float want[16];
    rt::lookAtWorld(want, eye, f.center, V3{0, 1, 0});
    checkView(ttp_frame_views(h)[0], want, rt::OVERVIEW_FOV, aspect, rt::OV_NEAR, rt::OV_FAR,
              f.ovFogNear, f.ovFogFar, "orbit");
  }

  // --- BBOX: the lobby's perimeter sweep, with its OWN fog band.
  {
    d.camMode = TTP_CAM_BBOX;
    const float want_angle = d.orbitAngle + rt::BBOX_ORBIT_SPEED * DT;
    const TtpFrameInput* h = rt::buildFrame(d, &game, DT, caseAspect(d));
    checkF(d.orbitAngle, want_angle, "bbox advances by BBOX_ORBIT_SPEED * dt");
    const V3 eye = {f.center.x + std::cos(want_angle) * f.bbAx, f.center.y + f.bbHeight,
                    f.center.z + std::sin(want_angle) * f.bbAz};
    float want[16];
    rt::lookAtWorld(want, eye, f.center, V3{0, 1, 0});
    checkView(ttp_frame_views(h)[0], want, rt::OVERVIEW_FOV, aspect, rt::OV_NEAR, rt::OV_FAR,
              f.bbFogNear, f.bbFogFar, "bbox");
    check(f.bbFogNear != f.ovFogNear,
          "premise: the lobby band really does differ from the overview band");
  }

  // --- FREE: the shell drives, and the near plane comes right in.
  {
    d.camMode = TTP_CAM_FREE;
    d.freeEye = {40.0f, 18.0f, -5.5f};
    d.freeTarget = {12.5f, 1.5f, -30.25f};
    const float before = d.orbitAngle;
    const TtpFrameInput* h = rt::buildFrame(d, &game, DT, caseAspect(d));
    float want[16];
    rt::lookAtWorld(want, d.freeEye, d.freeTarget, V3{0, 1, 0});
    checkView(ttp_frame_views(h)[0], want, rt::OVERVIEW_FOV, aspect, rt::FREE_NEAR, rt::OV_FAR,
              f.ovFogNear, f.ovFogFar, "free");
    checkF(d.orbitAngle, before, "the free cam does not advance the turntable");
  }

  // --- Fog off: both ends collapse to 0, which is what the renderer reads as
  //     "no fog" (fogFar <= fogNear).
  {
    d.camMode = TTP_CAM_BBOX;
    d.fog = false;
    const TtpFrameInput* h = rt::buildFrame(d, &game, DT, caseAspect(d));
    checkF(ttp_frame_views(h)[0].fogNear, 0.0f, "fog off: near");
    checkF(ttp_frame_views(h)[0].fogFar, 0.0f, "fog off: far");
    d.fog = true;
  }

  // --- A zero-height surface must not divide by it.
  {
    d.camMode = TTP_CAM_STILL;
    d.width = 800;
    d.height = 0;
    const TtpFrameInput* h = rt::buildFrame(d, &game, DT, caseAspect(d));
    checkF(ttp_frame_views(h)[0].aspect, 800.0f, "a zero-height surface falls back to height 1");
  }
}

// ---------------------------------------------------------------------------
// 5b. The FOLLOW overview: a low camera on the lead battle. What it is FOR is
//     pinned here — who is in the battle, that it looks INWARD across it at
//     the circuit, that the aim moves WITH the race and not a spring behind
//     it, that a change of leader does not jump the aim, and that a leader
//     pointing up a loop does not spin the camera.
// ---------------------------------------------------------------------------
void placeCar(Car& c, V3 pos, V3 fwd, double totalS) {
  c.pose.pos = {pos.x, pos.y, pos.z};
  c.pose.forward = {fwd.x, fwd.y, fwd.z};
  c.pose.up = {0, 1, 0};
  c.totalS = totalS;
}

void checkNear(V3 got, V3 want, const std::string& what) {
  const V3 e = got - want;
  check(std::sqrt(rt::dot(e, e)) < 1e-4f, what);
}

// A fresh follow-cam state over the three-player roster.
DisplayState followState() {
  DisplayState d = freshState();
  d.roster = {P0, P1, P2};
  d.camMode = TTP_CAM_FOLLOW;
  return d;
}

// A flat strip of road: one piece, `halfX` either side of `c` across and
// `halfZ` along Z.
rt::NameTagDeck stripDeck(V3 c, float halfX, float halfZ) {
  rt::NameTagDeck deck;
  deck.left = {c + V3{-halfX, 0, -halfZ}, c + V3{-halfX, 0, halfZ}};
  deck.right = {c + V3{halfX, 0, -halfZ}, c + V3{halfX, 0, halfZ}};
  deck.chunks.push_back({c + V3{-halfX, 0, -halfZ}, c + V3{halfX, 0, halfZ}, 0, 1});
  return deck;
}

void testFollowView(const GameTrack& track) {
  Game game(threePlayers(), track, nullptr);
  Car& a = *game.cars()[0];
  Car& b = *game.cars()[1];
  Car& c = *game.cars()[2];
  DisplayState d = followState();

  // A leader, a car 3 units of track behind it (in the battle), and one 20
  // behind (out of it, and far away so it would drag the aim if counted).
  placeCar(a, {0, 0, 0}, {0, 0, 1}, 100);
  placeCar(b, {2, 0, -3}, {0, 0, 1}, 97);
  placeCar(c, {50, 0, -80}, {0, 0, 1}, 80);

  const TtpFrameInput* h = rt::buildFrame(d, &game, DT, caseAspect(d));
  const TtpViewInput& v = ttp_frame_views(h)[0];
  checkNear(d.follow.target, {1, 0, -1.5f}, "follow: aims at the battle's centre, the straggler out");
  checkF(v.world[12], d.follow.pos.x, "follow: the view sits at the rig's eye (x)");
  checkF(v.world[14], d.follow.pos.z, "follow: the view sits at the rig's eye (z)");
  {
    // The eye stands OUTSIDE the battle and faces the track's centre across
    // it, swung FOLLOW_LEAD toward the leader's front (it heads +Z, so its
    // front is seen from +Z, facing -Z).
    V3 in = d.framing.center - d.follow.target;
    in.y = 0;
    const V3 face = rt::norm(in) * std::cos(rt::FOLLOW_LEAD) + V3{0, 0, -1} * std::sin(rt::FOLLOW_LEAD);
    check(std::fabs(d.follow.yaw - std::atan2(face.x, face.z)) < 1e-5f,
          "follow: faces inward, swung FOLLOW_LEAD toward the cars' fronts");
    V3 eyeOut = d.follow.pos - d.framing.center, tgtOut = d.follow.target - d.framing.center;
    eyeOut.y = tgtOut.y = 0;
    check(rt::dot(eyeOut, eyeOut) > rt::dot(tgtOut, tgtOut) && d.follow.pos.y > d.follow.target.y,
          "follow: the eye is further out from the circuit's centre than the battle, and above");
  }
  // The world's Z column points BACK at the eye, so its y is the pitch's sine.
  check(std::fabs(v.world[9] - std::sin(rt::FOLLOW_PITCH)) < 1e-5f, "follow: looks down at FOLLOW_PITCH");
  checkF(v.fov, rt::FOLLOW_FOV, "follow.fov");
  checkF(v.nearZ, rt::CAM_NEAR, "follow.nearZ");
  checkF(v.farZ, rt::CAM_FAR, "follow.farZ");
  checkF(v.fogNear, d.framing.raceFogNear, "follow: the race fog band (near)");
  checkF(v.fogFar, d.framing.raceFogFar, "follow: the race fog band (far)");

  // The battle drives on at a steady 24 u/s (0.4 a frame) for four seconds —
  // long enough for the carried velocity's start-up to wash out: the aim rides
  // with it and settles ON its centre. A spring on the aim alone would be left
  // v/omega behind.
  auto drive = [&](int i) {
    placeCar(a, {0, 0, 0.4f * i}, {0, 0, 1}, 100 + 0.4 * i);
    placeCar(b, {2, 0, -3 + 0.4f * i}, {0, 0, 1}, 97 + 0.4 * i);
  };
  for (int i = 1; i <= 240; i++) {
    drive(i);
    rt::buildFrame(d, &game, DT, caseAspect(d));
  }
  {
    const V3 off = d.follow.target - V3{1, 0, -1.5f + 0.4f * 240};
    check(std::sqrt(rt::dot(off, off)) < 0.02f, "follow: at a steady speed the aim sits on the battle, no lag");
  }

  // b takes the lead on track progress mid-stride: the aim moves exactly as it
  // does on the same frame with the old leader still ahead.
  {
    DisplayState same = d;
    drive(241);
    rt::buildFrame(same, &game, DT, caseAspect(same));
    b.totalS = a.totalS + 1;
    rt::buildFrame(d, &game, DT, caseAspect(d));
    checkNear(d.follow.target, same.follow.target, "follow: a change of leader does not jolt the aim");
  }

  // A third car joins the battle and its centre shifts: the aim must GATHER
  // speed toward it — under 1% of the way in the first frame, where a plain
  // ease covers ~5% and a snap all of it — and still be there within 3 s.
  {
    placeCar(a, {0, 0, 0}, {0, 0, 1}, 100);
    placeCar(b, {2, 0, -3}, {0, 0, 1}, 97);
    placeCar(c, {50, 0, -80}, {0, 0, 1}, 80);
    DisplayState joined = followState();
    rt::buildFrame(joined, &game, DT, caseAspect(joined));
    const V3 from = joined.follow.target;
    placeCar(c, {4, 0, -4.5f}, {0, 0, 1}, 98);  // into the battle
    const V3 to = V3{6, 0, -7.5f} * (1.0f / 3);
    const V3 jump = to - from;
    const float span = std::sqrt(rt::dot(jump, jump));
    rt::buildFrame(joined, &game, DT, caseAspect(joined));
    const V3 moved = joined.follow.target - from;
    check(std::sqrt(rt::dot(moved, moved)) < 0.01f * span, "follow: the aim gathers speed, it does not jump");
    for (int i = 0; i < 180; i++) rt::buildFrame(joined, &game, DT, caseAspect(joined));
    const V3 left = joined.follow.target - to;
    check(std::sqrt(rt::dot(left, left)) < 0.05f * span, "follow: …and arrives within 3 s");
    placeCar(c, {50, 0, -80}, {0, 0, 1}, 80);
  }

  // The leader points straight up a loop: the camera turns exactly as it would
  // have with the leader still level, against a copy of the rig that saw it so.
  DisplayState level = d;
  const V3 bAt = {(float) b.pose.pos.x, (float) b.pose.pos.y, (float) b.pose.pos.z};
  placeCar(b, bAt, {0, 1, 0}, b.totalS);
  rt::buildFrame(d, &game, DT, caseAspect(d));
  placeCar(b, bAt, {0, 0, 1}, b.totalS);
  rt::buildFrame(level, &game, DT, caseAspect(level));
  checkF(d.follow.yaw, level.follow.yaw, "follow: a leader pointing up a loop keeps its last level heading");

  // A BRIDGE across the sight line. Film the battle once with no deck to find
  // where the camera wants to be, lay a strip of road across the middle of its
  // line to the cars, and film the same battle again: the camera must drop
  // under it and see every car, where the control never leaves FOLLOW_PITCH.
  {
    placeCar(a, {0, 0, 0}, {0, 0, 1}, 100);
    placeCar(b, {2, 0, -3}, {0, 0, 1}, 97);
    // The race runs on a raised deck, 3 over the ground (Gulch's shape), so
    // there is room under a bridge for a lens that keeps FOLLOW_LENS_CLEAR off
    // the ground.
    DisplayState open = followState();
    open.ground.flatY = -3;
    rt::buildFrame(open, &game, DT, caseAspect(open));
    const V3 mid = (open.follow.pos + open.follow.target) * 0.5f;
    // Two samples of road laid flat across that midpoint: 8 wide, but only 2
    // along the camera's line (which runs mostly along Z), so it is a bridge in
    // between and not a roof over the camera itself.
    const rt::NameTagDeck deck = stripDeck(mid, 4, 1);
    const V3 aim = {0, rt::FOLLOW_AIM_UP, 0};
    check(rt::deckBlocks(deck, open.follow.pos, V3{0, 0, 0} + aim, 0, rt::FOLLOW_CAR_CLEAR),
          "premise: the bridge hides the leader from where the open camera stands");

    DisplayState bridged = followState();
    bridged.ground.flatY = -3;
    bridged.tagDeck = deck;
    for (int i = 0; i < 120; i++) {
      rt::buildFrame(open, &game, DT, caseAspect(open));
      rt::buildFrame(bridged, &game, DT, caseAspect(bridged));
    }
    checkF(open.follow.pitch, rt::FOLLOW_PITCH, "follow: with nothing in the way the pitch stays put");
    check(bridged.follow.pitch < rt::FOLLOW_PITCH, "follow: a bridge ahead brings the camera DOWN");
    check(!rt::deckBlocks(deck, bridged.follow.pos, V3{0, 0, 0} + aim, 0, rt::FOLLOW_CAR_CLEAR) &&
              !rt::deckBlocks(deck, bridged.follow.pos, V3{2, 0, -3} + aim, 0, rt::FOLLOW_CAR_CLEAR),
          "follow: …to where the bridge hides neither car in the battle");
    const V3 up = {0, rt::FOLLOW_LENS_CLEAR, 0};
    check(!rt::deckBlocks(deck, bridged.follow.pos - up, bridged.follow.pos + up, 0, 0),
          "follow: …and the lens is not grazing it");

    // A deck 0.3 under the open camera, 1 along its line: it hides no car (the
    // sight line falls about 0.15 over that span), so only the rule that the
    // lens keeps FOLLOW_LENS_CLEAR off any deck can move the camera.
    const V3 eye = open.follow.pos - V3{0, 0.3f, 0};
    const rt::NameTagDeck under = stripDeck(eye, 1, 0.5f);
    check(!rt::deckBlocks(under, open.follow.pos, V3{0, 0, 0} + aim, 0, rt::FOLLOW_CAR_CLEAR) &&
              !rt::deckBlocks(under, open.follow.pos, V3{2, 0, -3} + aim, 0, rt::FOLLOW_CAR_CLEAR),
          "premise: the deck under the open camera hides no car");
    // The deck arrives under a camera already settled above it. A lens only
    // NEAR a deck is no reason to cut through it, so the camera must stay on
    // its own side every frame and still end up off it.
    DisplayState grazed = open;
    grazed.tagDeck = under;
    bool stayed = true;
    for (int i = 0; i < 120; i++) {
      rt::buildFrame(grazed, &game, DT, caseAspect(grazed));
      stayed = stayed && grazed.follow.pos.y > eye.y;
    }
    check(stayed, "follow: a lens near a deck that hides nothing never cuts through it");
    check(grazed.follow.pitch != rt::FOLLOW_PITCH &&
              !rt::deckBlocks(under, grazed.follow.pos - up, grazed.follow.pos + up, 0, 0),
          "follow: a lens grazing a deck moves off it");

    // A deck spanning from under the camera to over the cars hides them from
    // every pitch above it: easing down would fly the lens through the road,
    // so it must cut, landing under it in one frame. 8 across, and 1 past
    // each end of the camera's line to the battle's centre (1, 0, -1.5).
    const V3 roofAt = (eye + V3{1, eye.y, -1.5f}) * 0.5f;
    const V3 reach = open.follow.target - eye;
    const rt::NameTagDeck roof = stripDeck(roofAt, 4, std::fabs(reach.z) * 0.5f + 1);
    check(rt::deckBlocks(roof, open.follow.pos, V3{0, 0, 0} + aim, 0, rt::FOLLOW_CAR_CLEAR),
          "premise: the roof hides the leader from where the open camera stands");
    DisplayState roofed = open;
    roofed.tagDeck = roof;
    rt::buildFrame(roofed, &game, DT, caseAspect(roofed));
    check(roofed.follow.pos.y < eye.y,
          "follow: a camera whose way down crosses a deck cuts under it, never through");
  }

  // A HILL in the foreground. On a flat field the camera keeps its pitch —
  // the ground the road runs across is not a hill, even as a real grid. Raise
  // a mound there instead, 40% of the way from the lens to the battle and
  // nearly up to the sight line (it hides no car): the camera must climb
  // until the mound sits low in the shot.
  {
    placeCar(a, {0, 0, 0}, {0, 0, 1}, 100);
    placeCar(b, {2, 0, -3}, {0, 0, 1}, 97);
    DisplayState field = followState();
    rt::buildFrame(field, &game, DT, caseAspect(field));
    const V3 at = field.follow.pos * 0.6f + field.follow.target * 0.4f;
    rt::GroundGrid flat;
    flat.cols = flat.rows = 2;
    flat.sx = flat.sz = 2.5f;
    flat.x0 = at.x - 2.5f;
    flat.z0 = at.z - 2.5f;
    flat.h.assign(9, 0.0f);
    rt::GroundGrid mound = flat;
    mound.h[4] = at.y - 0.3f;  // the centre vertex, just under the sight line
    check(mound.at(at.x, at.z) - mound.flatY > rt::FOLLOW_HILL_RISE,
          "premise: the mound rises more than FOLLOW_HILL_RISE over the battle's ground");

    DisplayState onField = field, onMound = field;
    onField.ground = flat;
    onMound.ground = mound;
    for (int i = 0; i < 120; i++) {
      rt::buildFrame(onField, &game, DT, caseAspect(onField));
      rt::buildFrame(onMound, &game, DT, caseAspect(onMound));
    }
    checkF(onField.follow.pitch, rt::FOLLOW_PITCH, "follow: a flat field is not a hill");
    check(onMound.follow.pitch > rt::FOLLOW_PITCH, "follow: a hill in the foreground sends the camera UP");

    // …and over that flat field, with the road ON the ground, a bridge still
    // brings the camera down: the field it dips toward is not a hill either.
    // A small strip (0.6 across, 0.8 along the line) just under the middle of
    // the open camera's line to the leader's body: that line dips through it,
    // while the lines from one pitch lower pass beneath and beside it.
    const V3 mid = (field.follow.pos + V3{0, rt::FOLLOW_AIM_UP, 0}) * 0.5f;
    const V3 span = mid - V3{0, 0.05f, 0};
    const rt::NameTagDeck low = stripDeck(span, 0.3f, 0.4f);
    DisplayState underField = field;
    underField.ground = flat;
    underField.tagDeck = low;
    check(rt::deckBlocks(low, field.follow.pos, V3{0, rt::FOLLOW_AIM_UP, 0}, 0, rt::FOLLOW_CAR_CLEAR),
          "premise: the low bridge hides the leader from where the open camera stands");
    for (int i = 0; i < 120; i++) rt::buildFrame(underField, &game, DT, caseAspect(underField));
    check(underField.follow.pitch < rt::FOLLOW_PITCH,
          "follow: on a road across a flat field, a bridge still brings the camera DOWN");

    // A RIDGE 80% of the way to the battle — past the stretch the hill rule
    // looks at — rising over the line to the leader: only the sight-line test
    // can see it, and the camera must lift until the leader shows over it.
    // A 2x2-cell patch of ground centred on `c`, peaking at `y` there.
    auto patchAt = [&](V3 c, float y, float cell) {
      rt::GroundGrid g = flat;
      g.sx = g.sz = cell;
      g.x0 = c.x - cell;
      g.z0 = c.z - cell;
      g.h[4] = y;
      return g;
    };
    const V3 ridgeAt = field.follow.pos * 0.2f + V3{0, rt::FOLLOW_AIM_UP, 0} * 0.8f;
    DisplayState behindRidge = field;
    behindRidge.ground = patchAt(ridgeAt, ridgeAt.y + 0.2f, 1.0f);  // narrow: all of it past the hill reach
    for (int i = 0; i < 120; i++) rt::buildFrame(behindRidge, &game, DT, caseAspect(behindRidge));
    check(behindRidge.follow.pitch > rt::FOLLOW_PITCH, "follow: a ridge hiding the leader sends the camera UP");

    // Ground rising to just under the LENS (hides nothing): the lens must end
    // up FOLLOW_LENS_CLEAR over it.
    const V3 eyeAt = field.follow.pos;
    DisplayState onSlope = field;
    onSlope.ground = patchAt(eyeAt, eyeAt.y - 0.5f, 2.5f);
    for (int i = 0; i < 120; i++) rt::buildFrame(onSlope, &game, DT, caseAspect(onSlope));
    const V3 lens = onSlope.follow.pos;
    check(lens.y >= onSlope.ground.at(lens.x, lens.z) + rt::FOLLOW_LENS_CLEAR,
          "follow: the lens keeps FOLLOW_LENS_CLEAR over the ground");
  }

  // A KERB along the road edge. A road laid across the camera's line (which
  // runs mostly along -Z), its near edge 0.3 on the camera's side of the
  // leader: from the camera's own pitch that kerb covers the leader's wheels,
  // and the camera must climb until it does not. The same road with no kerb
  // leaves the pitch alone.
  {
    placeCar(a, {0, 0, 0}, {0, 0, 1}, 100);
    placeCar(b, {2, 0, -3}, {0, 0, 1}, 97);
    rt::NameTagDeck road;  // runs along X, edges at z = 0.3 and z = -3.3
    road.left = {{-5, 0, 0.3f}, {7, 0, 0.3f}};
    road.right = {{-5, 0, -3.3f}, {7, 0, -3.3f}};
    road.chunks.push_back({{-5, 0, -3.3f}, {7, 0, 0.3f}, 0, 1});
    DisplayState flush = followState(), kerbed = followState();
    flush.tagDeck = road;
    road.kerbH = 0.3f;
    kerbed.tagDeck = road;
    for (int i = 0; i < 120; i++) {
      rt::buildFrame(flush, &game, DT, caseAspect(flush));
      rt::buildFrame(kerbed, &game, DT, caseAspect(kerbed));
    }
    const V3 wheels = {0, rt::FOLLOW_KERB_AIMS[0], 0};
    check(rt::kerbBlocks(road, flush.follow.pos, V3{0, 0, 0} + wheels) ||
              rt::kerbBlocks(road, flush.follow.pos, V3{2, 0, -3} + wheels),
          "premise: from the camera's own pitch a kerb covers a car's wheels");
    checkF(flush.follow.pitch, rt::FOLLOW_PITCH, "follow: a road with no kerb leaves the pitch alone");
    check(kerbed.follow.pitch > rt::FOLLOW_PITCH, "follow: a kerb covering the cars sends the camera UP");
    check(!rt::kerbBlocks(road, kerbed.follow.pos, V3{0, 0, 0} + wheels) &&
              !rt::kerbBlocks(road, kerbed.follow.pos, V3{2, 0, -3} + wheels),
          "follow: …until neither car's wheels are behind it");

    // A leader alone (the other car placed 10 behind, out of the battle)
    // behind a taller kerb, 0.45: its wheels are behind it from every pitch,
    // so none is kerb-free. The one showing most of the car wins, and that is a higher
    // one than the camera's own.
    placeCar(b, {2, 0, -3}, {0, 0, 1}, 90);
    road.kerbH = 0.45f;
    DisplayState hugging = followState();
    hugging.tagDeck = road;
    for (int i = 0; i < 120; i++) rt::buildFrame(hugging, &game, DT, caseAspect(hugging));
    check(rt::kerbBlocks(road, hugging.follow.pos, V3{0, 0, 0} + wheels),
          "premise: the leader hugs a kerb no pitch sees its wheels over");
    check(hugging.follow.pitch > rt::FOLLOW_PITCH,
          "follow: with no kerb-free pitch, it takes the one showing most of the cars");
  }
}

// ---------------------------------------------------------------------------
// 5c. COVERAGE: the lobby's cuts. The cycle and its holds, which fight the pack
//     shot picks and what it films, who the chase rotates over, that a car pick
//     cuts straight to that car, and that each shot is drawn by its own rig,
//     starting fresh on the cut.
// ---------------------------------------------------------------------------
void testCoverageShots() {
  using rt::Shot;
  // A lead battle (0, 1), and behind it a tight fight (2 a car's length
  // ahead of 3): the pack shot's fight.
  TtpCarInput cars[4] = {};
  cars[0].trackS = 100;
  cars[1].trackS = 99;
  cars[2].trackS = 60;
  cars[3].trackS = 58;
  // Half-second steps add up exactly, so each hold ends on a known step.
  const float step = 0.5f;
  const auto run = [&](rt::Coverage& c, float seconds, const std::vector<bool>& live,
                       const std::vector<bool>& player) {
    int cuts = 0;
    for (float t = 0; t < seconds; t += step) {
      c.step(step, cars, live, player, {});
      cuts += c.cut;
    }
    return cuts;
  };
  const std::vector<bool> all(4, true), nobody(4, false);
  const std::vector<bool> players = {false, true, false, true};

  // packFocus: the car closest behind another, both clear of the lead battle.
  check(rt::packFocus(cars, all) == 3, "packFocus: the back of the tightest fight behind the lead");
  {
    std::vector<bool> live = all;
    live[2] = false;
    check(rt::packFocus(cars, live) == -1, "packFocus: a lone car is no fight");
    TtpCarInput spread[4] = {};
    for (int i = 0; i < 4; i++) spread[i].trackS = 100.0f - 10.0f * i;
    check(rt::packFocus(spread, all) == -1, "packFocus: nobody within FOLLOW_GAP of anybody");
    TtpCarInput bunched[4] = {};
    for (int i = 0; i < 4; i++) bunched[i].trackS = 100.0f - 1.0f * i;
    check(rt::packFocus(bunched, all) == -1, "packFocus: everyone is in the lead battle");
  }

  rt::Coverage c;
  check(c.shot == Shot::WIDE, "coverage: nothing to film until there is a field");
  c.step(step, cars, all, players, {});
  check(c.cut && c.shot == Shot::LEAD, "coverage: a field opens on the lead battle at once");
  check(run(c, rt::COVER_HOLD_BATTLE - step, all, players) == 0, "coverage: LEAD holds");
  c.step(step, cars, all, players, {});
  check(c.cut && c.shot == Shot::CHASE && c.subject == 1,
        "coverage: LEAD cuts to a CHASE on the first PLAYER's car, not slot 0");
  check(run(c, rt::COVER_HOLD_CHASE - step, all, players) == 0, "coverage: CHASE holds");
  c.step(step, cars, all, players, {});
  check(c.cut && c.shot == Shot::PACK && c.subject == 3, "coverage: CHASE cuts to the PACK fight");
  {
    std::vector<bool> filmed = all;
    c.battleField(cars, filmed);
    check(filmed == std::vector<bool>({false, false, true, true}),
          "coverage: PACK films the fight and not the lead battle");
  }
  check(run(c, rt::COVER_HOLD_BATTLE - step, all, players) == 0, "coverage: PACK holds");
  c.step(step, cars, all, players, {});
  check(c.cut && c.shot == Shot::CHASE && c.subject == 3, "coverage: the next chase takes the next player");
  c.step(rt::COVER_HOLD_CHASE, cars, all, players, {});
  check(c.cut && c.shot == Shot::LEAD, "coverage: …and round to LEAD");
  {
    std::vector<bool> filmed = all;
    c.battleField(cars, filmed);
    check(filmed == all, "coverage: LEAD hands the follow cam the whole field");
  }
  c.step(rt::COVER_HOLD_BATTLE, cars, all, players, {});
  check(c.shot == Shot::CHASE && c.subject == 1, "coverage: the chase wraps round the players");

  // Nobody has joined: the chase rotates over the whole field.
  {
    rt::Coverage cpu;
    run(cpu, rt::COVER_HOLD_BATTLE + step, all, nobody);
    check(cpu.shot == Shot::CHASE && cpu.subject == 0, "coverage: no players, the fill is chased");
  }

  // A car pick cuts at once, mid-hold; the chase holds from there and the
  // cycle carries on with a battle, not a second chase.
  {
    rt::Coverage pick;
    pick.step(step, cars, all, players, {});
    pick.featured = 2;
    pick.step(step, cars, all, players, {});
    check(pick.cut && pick.shot == Shot::CHASE && pick.subject == 2 && pick.featured == -1,
          "coverage: a car pick cuts straight to that car");
    check(run(pick, rt::COVER_HOLD_CHASE - step, all, players) == 0,
          "coverage: …and holds a full chase from the pick");
    pick.featured = 2;
    pick.step(step, cars, all, players, {});
    check(!pick.cut && pick.shot == Shot::CHASE && pick.subject == 2 && pick.held == 0,
          "coverage: picking again restarts the hold and keeps the rig — no cut");
    pick.featured = 0;
    pick.step(step, cars, all, players, {});
    check(pick.cut && pick.shot == Shot::CHASE && pick.subject == 0,
          "coverage: a pick on ANOTHER car mid-chase is a cut");
    pick.featured = 2;
    pick.step(step, cars, all, players, {});
    check(pick.cut && pick.subject == 2, "coverage: …and back again");
    pick.step(rt::COVER_HOLD_CHASE, cars, all, players, {});
    check(pick.shot == Shot::PACK, "coverage: after a picked chase, the cycle goes on to a battle");
  }

  // A pick of a slot with no car is ignored; a car or a fight that leaves
  // ends its shot.
  {
    rt::Coverage gone;
    gone.step(step, cars, all, players, {});
    std::vector<bool> live = all;
    live[2] = false;
    gone.featured = 2;
    gone.step(step, cars, live, players, {});
    check(!gone.cut && gone.shot == Shot::LEAD, "coverage: a pick of an empty slot is ignored");
    gone.featured = 1;
    gone.step(step, cars, all, players, {});
    live = all;
    live[1] = false;
    gone.step(step, cars, live, players, {});
    check(gone.cut && gone.shot == Shot::PACK && gone.subject == 3,
          "coverage: a chase whose car leaves cuts on");
    live = all;
    live[3] = false;
    gone.step(step, cars, live, players, {});
    check(gone.cut && gone.shot == Shot::CHASE, "coverage: a pack whose focus leaves cuts on");
  }

  // No field: only the wide shot has anything to look at.
  {
    rt::Coverage empty;
    empty.featured = 1;
    check(run(empty, 60, nobody, nobody) == 0 && empty.shot == Shot::WIDE,
          "coverage: with no cars it stays on the wide shot");
  }
}

// A battle shot does not cut away from a looping: it waits for the ride to finish.
void testCoverageHoldsThroughALoop() {
  using rt::Shot;
  const std::vector<rt::LoopShot> loops = {{50, 60, 70, 1000, {}, 0, 0}, {150, 160, 170, 1000, {}, 0, 0}};
  const std::vector<bool> all(4, true), nobody(4, false);
  TtpCarInput cars[4] = {};
  const auto place = [&](float lead, float pack) {
    cars[0].trackS = lead;
    cars[1].trackS = lead - 1;
    cars[2].trackS = pack;
    cars[3].trackS = pack - 2;
  };

  place(55, 10);
  rt::Coverage c;
  c.step(0.5f, cars, all, nobody, loops);
  check(c.shot == Shot::LEAD, "premise: the lead battle is on a loop");
  c.step(rt::COVER_HOLD_BATTLE, cars, all, nobody, loops);
  check(c.shot == Shot::LEAD && !c.cut, "loop hold: LEAD outlasts its hold while the battle is on the loop");
  place(1055, 10);
  c.step(0.5f, cars, all, nobody, loops);
  check(c.shot == Shot::LEAD && !c.cut, "loop hold: the same loop a lap on");
  place(90, 10);
  c.step(0.5f, cars, all, nobody, loops);
  check(c.shot == Shot::CHASE && c.cut, "loop hold: ...and goes on the moment the battle has left it");

  // PACK waits for its own fight, not for the leaders up the road.
  rt::Coverage pack;
  pack.shot = Shot::PACK;
  pack.subject = 3;
  place(55, 300);
  pack.step(rt::COVER_HOLD_BATTLE, cars, all, nobody, loops);
  check(pack.shot == Shot::CHASE, "loop hold: PACK ignores a loop its fight is not on");
  pack = {};
  pack.shot = Shot::PACK;
  pack.subject = 3;
  place(300, 155);
  pack.step(rt::COVER_HOLD_BATTLE, cars, all, nobody, loops);
  check(pack.shot == Shot::PACK, "loop hold: PACK holds while its own fight is on one");

  // A chase rides the loop itself and keeps its clock; a pick still cuts.
  rt::Coverage chase;
  chase.featured = 0;
  place(55, 10);
  chase.step(0.5f, cars, all, nobody, loops);
  chase.step(rt::COVER_HOLD_CHASE, cars, all, nobody, loops);
  check(chase.shot != Shot::CHASE, "loop hold: a CHASE keeps its own hold through a loop");
  rt::Coverage pick;
  pick.step(0.5f, cars, all, nobody, loops);
  pick.featured = 2;
  pick.step(0.5f, cars, all, nobody, loops);
  check(pick.shot == Shot::CHASE && pick.subject == 2, "loop hold: a car pick still cuts to that car");
}

// The follow cam on the shipped loopings, driven round the real centerline at a
// boosted car's speed: it films the cars, on the side of the deck they are on,
// and it gets there without a cut. `hiddenShare` is how much of a track's rides may
// be hidden from one car at a steady speed: more on Gauntlet, whose ramp stands on
// the ring's axis.
void testFollowOnLoopings() {
  const struct { const char* id; float hiddenShare; } tracks[] = {
      {"skysnake", 0.1f}, {"skyline", 0.1f}, {"helix", 0.1f}, {"gauntlet", 0.25f}};
  for (const auto& t : tracks) {
    const std::string id = t.id;
    const RaceTrack geo = build_catalogue_track(*find_track_def(t.id), 1, 0u);
    const rt::NameTagDeck deck = rt::nameTagDeck(geo.samples, geo.closed);
    rt::GroundGrid ground;
    ground.flatY = -20;
    const std::vector<rt::LoopShot> loops = rt::loopShots(geo.samples, (float) geo.length, deck, ground, rt::Obstacles());
    check(!loops.empty(), id + ": has a looping");
    V3 mid;
    for (const OutSample& o : geo.samples) mid = mid + rt::v3(o.pos);
    mid = mid * (1.0f / (float) geo.samples.size());
    const auto carAt = [&](float at) {
      size_t k = 0;
      while (k + 1 < geo.samples.size() && geo.samples[k + 1].s <= at) k++;
      const OutSample& o = geo.samples[k];
      TtpCarInput c = {};
      c.pos = {(float) o.pos.x, (float) o.pos.y, (float) o.pos.z};
      c.up = {(float) o.up.x, (float) o.up.y, (float) o.up.z};
      c.forward = {(float) o.tangent.x, (float) o.tangent.y, (float) o.tangent.z};
      c.trackS = at;
      return c;
    };
    // A whole lap, so the rig comes to each looping from wherever the last left it.
    rt::FollowCam cam;
    const std::vector<bool> live(2, true);
    const float speed = 18.0f;
    int ride = 0, hidden = 0, behind = 0, outOfFrame = 0;
    float maxStep = 0;
    std::map<float, float> heightLo, heightHi;   // per stretch (rideFrom); lo > hi: unseen
    for (const rt::LoopShot& l : loops) heightLo[l.rideFrom] = 1, heightHi[l.rideFrom] = 0;
    V3 prev;
    bool have = false;
    for (float at = 2; at < (float) geo.length; at += speed * DT) {
      const TtpCarInput cars[2] = {carAt(at), carAt(at - 1.5f)};
      cam.update(cars, live, mid, deck, ground, loops, DT);
      // Only on a looping: off one the rig cuts under a bridge, as it always has.
      if (have && cam.loop >= 0) {
        const V3 step = cam.pos - prev;
        maxStep = std::fmax(maxStep, std::sqrt(rt::dot(step, step)));
      }
      prev = cam.pos;
      have = cam.loop >= 0;
      bool onRide = false;
      for (const rt::LoopShot& l : loops) onRide = onRide || (at >= l.start && at < l.to);
      // The eye's height over each whole stretch: held, the cars go up and
      // down through the picture and the camera does not.
      for (size_t l = 0; l < loops.size(); l++) {
        if (at < loops[l].rideFrom || at >= loops[l].rideTo) continue;
        float& lo = heightLo[loops[l].rideFrom], & hi = heightHi[loops[l].rideFrom];
        if (lo > hi) lo = hi = cam.pos.y;
        lo = std::fmin(lo, cam.pos.y);
        hi = std::fmax(hi, cam.pos.y);
      }
      if (!onRide) continue;
      ride++;
      const V3 p{cars[0].pos.x, cars[0].pos.y, cars[0].pos.z}, up{cars[0].up.x, cars[0].up.y, cars[0].up.z};
      const V3 toEye = cam.pos - p;
      hidden += rt::deckBlocks(deck, cam.pos, p + up * rt::FOLLOW_AIM_UP, 0, rt::FOLLOW_CAR_CLEAR);
      behind += rt::dot(toEye, up) < -0.1f * std::sqrt(rt::dot(toEye, toEye));
      const V3 fwd = rt::norm(cam.target - cam.pos), right = rt::norm(V3{fwd.z, 0, -fwd.x});
      const float z = -rt::dot(toEye, fwd), half = z * std::tan(rt::FOLLOW_FOV * 0.5f * 3.14159265f / 180);
      outOfFrame += z <= 0 || std::fabs(rt::dot(toEye, right)) > half * rt::FOLLOW_LOOP_ASPECT || std::fabs(toEye.y) > half * 1.2f;
    }
    const std::string counts = " (" + std::to_string(hidden) + " hidden, " + std::to_string(behind) + " behind, of "
                             + std::to_string(ride) + ")";
    check(ride > 0, id + ": premise: the drive covers the rides");
    check(hidden <= t.hiddenShare * ride, id + ": the deck hides the leader only as much as the track must" + counts);
    check(behind <= 0.1f * ride, id + ": the camera stays on the deck's top side round the ring" + counts);
    check(outOfFrame == 0, id + ": the leader stays in the picture round the ring");
    check(maxStep < 1.0f, id + ": the camera never jumps on its way to a looping or round it");
    float range = 0;
    for (const auto& kv : heightLo) range = std::fmax(range, heightHi[kv.first] - kv.second);
    std::printf("  %s: eye height range over a ride %.3f\n", t.id, range);
    check(range < 0.05f, id + ": the eye holds its height through a looping (" + std::to_string(range) + ")");
  }
  const RaceTrack flat = build_catalogue_track(*find_track_def("cove"), 1, 0u);
  check(rt::loopShots(flat.samples, (float) flat.length, rt::nameTagDeck(flat.samples, flat.closed), rt::GroundGrid(), rt::Obstacles()).empty(),
        "a track with no looping has no place for one");
}

void testCoverageView(const GameTrack& track) {
  const Framing& f = freshState().framing;
  const float aspect = 1920.0f / 1080.0f;

  // No field: WIDE, the bbox sweep, to the bit.
  {
    DisplayState d = freshState();
    d.camMode = TTP_CAM_COVERAGE;
    const float want_angle = d.orbitAngle + rt::BBOX_ORBIT_SPEED * DT;
    const TtpFrameInput* h = rt::buildFrame(d, nullptr, DT, caseAspect(d));
    const V3 eye = {f.center.x + std::cos(want_angle) * f.bbAx, f.center.y + f.bbHeight,
                    f.center.z + std::sin(want_angle) * f.bbAz};
    float want[16];
    rt::lookAtWorld(want, eye, f.center, V3{0, 1, 0});
    checkView(ttp_frame_views(h)[0], want, rt::OVERVIEW_FOV, aspect, rt::OV_NEAR, rt::OV_FAR,
              f.bbFogNear, f.bbFogFar, "coverage wide");
    check(ttp_frame_views(h)[0].car == -1, "coverage wide follows nobody");
    check((h->flags & TTP_FRAME_OVERVIEW) != 0, "coverage is an overview: it owns the surface");
  }

  Game game(threePlayers(), track, nullptr);
  dressCars(game);
  // A leader, and a fight well behind it: the pack shot's.
  placeCar(*game.cars()[0], {0, 0, 0}, {0, 0, 1}, 100);
  placeCar(*game.cars()[1], {30, 0, -40}, {0, 0, 1}, 60);
  placeCar(*game.cars()[2], {31, 0, -42}, {0, 0, 1}, 58);
  DisplayState d = freshState();
  d.roster = {P0, P1, P2};
  d.camMode = TTP_CAM_COVERAGE;
  d.follow.init = true;   // a stale rig, which the cut must throw away

  // The first frame with a field is the lead battle: the follow cam, fresh.
  {
    const TtpFrameInput* h = rt::buildFrame(d, &game, DT, caseAspect(d));
    check(d.coverage.shot == rt::Shot::LEAD, "premise: the first frame is LEAD");
    DisplayState ref = freshState();
    ref.roster = d.roster;
    ref.camMode = TTP_CAM_FOLLOW;
    rt::buildFrame(ref, &game, DT, caseAspect(ref));
    float want[16];
    rt::lookAtWorld(want, ref.follow.pos, ref.follow.target, V3{0, 1, 0});
    checkView(ttp_frame_views(h)[0], want, rt::FOLLOW_FOV, aspect, rt::CAM_NEAR, rt::CAM_FAR,
              f.raceFogNear, f.raceFogFar, "coverage lead");
  }

  // CHASE trails the subject, off the frame's own car input, and aims AT it:
  // the car sits in the middle of the picture, clear of the lobby's boards.
  d.coverage.held = rt::COVER_HOLD_BATTLE;
  d.coverChase.init = true;   // stale, as above
  {
    const TtpFrameInput* h = rt::buildFrame(d, &game, DT, caseAspect(d));
    check(d.coverage.shot == rt::Shot::CHASE && d.coverage.subject == 0,
          "premise: the frame cut to a CHASE on slot 0");
    const TtpCarInput& car = ttp_frame_cars(h)[0];
    const V3 at{car.pos.x, car.pos.y, car.pos.z};
    const V3 fwd{car.forward.x, car.forward.y, car.forward.z};
    const V3 up{car.up.x, car.up.y, car.up.z};
    checkNear(d.coverChase.pos, at + fwd * -rt::COVER_CHASE_DIST + up * rt::COVER_CHASE_HEIGHT,
              "coverage chase: a cut lands behind and above the car");
    checkNear(d.coverChase.target, at + up * rt::COVER_CHASE_AIM_UP,
              "coverage chase: aimed at the car's body");
    float want[16];
    rt::lookAtWorld(want, d.coverChase.pos, d.coverChase.target, up);
    checkView(ttp_frame_views(h)[0], want, rt::COVER_CHASE_FOV, aspect, rt::CAM_NEAR, rt::CAM_FAR,
              f.raceFogNear, f.raceFogFar, "coverage chase");
    check(ttp_frame_views(h)[0].car == 0, "coverage chase names its car");
  }

  // PACK is the follow cam on the fight behind, and only on it.
  d.coverage.held = rt::COVER_HOLD_CHASE;
  {
    const TtpFrameInput* h = rt::buildFrame(d, &game, DT, caseAspect(d));
    check(d.coverage.shot == rt::Shot::PACK && d.coverage.subject == 2,
          "premise: the frame cut to the PACK fight");
    const V3 eye{ttp_frame_views(h)[0].world[12], ttp_frame_views(h)[0].world[13],
                 ttp_frame_views(h)[0].world[14]};
    checkNear(d.follow.target, V3{30.5f, 0, -41}, "coverage pack: aims at the fight, the leader out");
    checkNear(eye, d.follow.pos, "coverage pack: the view sits at the rig's eye");
  }

  // At a steady speed the eye and the aim lag alike, so the car holds its
  // place in the picture: the aim stays within a car length of it flat out.
  {
    rt::CoverChase cam;
    ttp::Pose pose;
    pose.forward = {0, 0, 1};
    pose.up = {0, 1, 0};
    for (int i = 0; i < 240; i++) {
      pose.pos = {0, 0, 0.4 * i};
      cam.update(pose, DT);
    }
    const V3 lag = V3{0, rt::COVER_CHASE_AIM_UP, 0.4f * 239} - cam.target;
    check(std::sqrt(rt::dot(lag, lag)) < 1.0f, "coverage chase: the aim keeps up with the car");
    check(std::fabs(cam.target.z - cam.pos.z - rt::COVER_CHASE_DIST) < 1e-3f,
          "coverage chase: …and the eye keeps its distance behind it");
  }

  // A car pick lands on the next frame, whatever was on screen.
  d.coverage.featured = 1;
  rt::buildFrame(d, &game, DT, caseAspect(d));
  check(d.coverage.shot == rt::Shot::CHASE && d.coverage.subject == 1,
        "coverage: a pick is drawn on the very next frame");

  // Cells win: a race never sees the coverage.
  d.cells = {P1};
  const rt::Coverage before = d.coverage;
  rt::buildFrame(d, &game, DT, caseAspect(d));
  check(d.coverage.held == before.held, "coverage: a frame with race cells does not step it");
}

// The six faces of a box, as the renderer would hand a block's triangles over.
void addBox(rt::Obstacles& o, V3 lo, V3 hi) {
  const auto quad = [&](V3 a, V3 b, V3 c, V3 d) { o.add(a, b, c); o.add(a, c, d); };
  const V3 p[8] = {{lo.x, lo.y, lo.z}, {hi.x, lo.y, lo.z}, {hi.x, lo.y, hi.z}, {lo.x, lo.y, hi.z},
                   {lo.x, hi.y, lo.z}, {hi.x, hi.y, lo.z}, {hi.x, hi.y, hi.z}, {lo.x, hi.y, hi.z}};
  quad(p[0], p[1], p[2], p[3]);
  quad(p[4], p[5], p[6], p[7]);
  quad(p[0], p[1], p[5], p[4]);
  quad(p[3], p[2], p[6], p[7]);
  quad(p[0], p[3], p[7], p[4]);
  quad(p[1], p[2], p[6], p[5]);
}

// The lobby's lens against the scenery (LensPlan): never in a block or
// behind one, and getting there SMOOTHLY, which is the whole of the design:
// the eye's acceleration never steps, so it never lurches.
void testLensPlan(const GameTrack& track) {
  // The volume: a shell, so a block is solid at its faces and a gate's
  // opening is not; and what a wall is to a sight line.
  {
    rt::Obstacles gate;
    addBox(gate, {-2, 0, 10}, {-1.5f, 3, 10.5f});
    addBox(gate, {1.5f, 0, 10}, {2, 3, 10.5f});
    addBox(gate, {-2, 2.5f, 10}, {2, 3, 10.5f});
    gate.seal();
    check(gate.solid({-1.75f, 1, 10}) && gate.solid({0, 2.5f, 10.2f}), "obstacles: a face is solid");
    check(!gate.solid({0, 1, 10.2f}), "obstacles: the opening of a gate is not");
    check(!gate.solid({0, 1, 5}), "obstacles: nor is the open air");
    check(!rt::wallBlocks(gate, {0, 1, 6}, {0, 1, 14}), "the line through the gate is clear");
    rt::Obstacles house;
    addBox(house, {-2, 0, 10}, {2, 4, 12});
    house.seal();
    check(rt::wallBlocks(house, {0, 1, 6}, {0, 1, 14}), "a house is a wall");
    check(!rt::wallBlocks(house, {3, 1, 6}, {3, 1, 14}), "…to the line through it, not the one past it");
    rt::Obstacles mast;
    addBox(mast, {-0.2f, 0, 12}, {0.2f, 6, 12.4f});
    mast.seal();
    check(mast.solid({0, 1, 12.1f}), "premise: the mast is there");
    check(!rt::wallBlocks(mast, {0, 1, 6}, {0, 1, 14}), "a mast beside the subject is not a wall");
    check(rt::wallBlocks(mast, {0, 1, 11.3f}, {0, 1, 20}), "a mast before the lens is");
    check(rt::lensCrowded(mast, {0.6f, 1, 12.2f}) && !rt::lensCrowded(mast, {1.5f, 1, 12.2f}),
          "the lens keeps LENS_RADIUS off a face");
  }

  // A battle drives along a street at a steady speed, the rig standing off
  // its side; a block stands between them for a stretch. The views ahead are
  // exact here, which is the planner's ideal: what is left to judge is the
  // move itself.
  {
    rt::Obstacles town;
    addBox(town, {-5, 0, 30}, {-2, 1.5f, 40});
    town.seal();
    const float speed = 10;
    const auto view = [&](float t, rt::LensView& v) {
      v.aim = {0, 0.25f, speed * t};
      v.eye = v.aim + V3{-7, 2, -2};
      v.subjects = {v.aim};
    };
    rt::LensPlan lens;
    lens.views.resize(1 + std::size(rt::LENS_AHEAD));
    std::vector<float> u;
    int rigBlind = 0, lensBlind = 0, cuts = 0;
    float distErr = 0;
    for (int i = 0; i < 1200; i++) {
      const float t = i * DT;
      view(t, lens.views[0]);
      for (size_t k = 0; k < std::size(rt::LENS_AHEAD); k++) view(t + rt::LENS_AHEAD[k], lens.views[k + 1]);
      const V3 eye = lens.apply(town, rt::NameTagDeck{}, lens.views.size(), false, DT);
      const rt::LensView& now = lens.views[0];
      rigBlind += rt::lensCrowded(town, now.eye) || rt::wallBlocks(town, now.eye, now.aim);
      lensBlind += rt::lensCrowded(town, eye) || rt::wallBlocks(town, eye, now.aim);
      cuts += lens.blind;
      const V3 a = eye - now.aim, b = now.eye - now.aim;
      distErr = std::max(distErr, std::fabs(std::sqrt(rt::dot(a, a)) - std::sqrt(rt::dot(b, b))));
      u.push_back(lens.u);
    }
    check(rigBlind > 20, "premise: the rig's own eye goes behind the block");
    check(lensBlind == 0, "the lens is never in the block or behind it");
    check(cuts == 0, "…and the shot is never blind: a lift clears it");
    check(distErr < 1e-3f, "the lift keeps the rig's distance, so the battle stays framed");
    check(u.back() == 0, "past the block the lens is home: the rig's own eye, to the bit");
    // Smooth: the third difference of u is bounded by a full-range step into
    // the three poles, so its acceleration never steps (a plain ease, the
    // first attempt's, steps its SPEED, and that is the lurch).
    float jerk = 0, accel = 0;
    for (size_t i = 2; i + 1 < u.size(); i++) {
      const float a0 = (u[i] - 2 * u[i - 1] + u[i - 2]) / (DT * DT);
      const float a1 = (u[i + 1] - 2 * u[i] + u[i - 1]) / (DT * DT);
      accel = std::max(accel, std::fabs(a1));
      jerk = std::max(jerk, std::fabs(a1 - a0) / DT);
    }
    const float r = rt::LENS_RATE;
    check(jerk <= 1.05f * r * r * r, "the lift's acceleration never steps: jerk " + std::to_string(jerk));
    check(accel <= 0.25f * r * r, "…and stays under a full move's peak: " + std::to_string(accel));
    // ...and it began before the block reached the line: anticipation, not a reaction.
    int firstLift = -1, firstRigBlind = -1;
    for (int i = 0; i < 1200; i++) {
      rt::LensView v;
      view(i * DT, v);
      if (firstRigBlind < 0 && (rt::lensCrowded(town, v.eye) || rt::wallBlocks(town, v.eye, v.aim))) firstRigBlind = i;
      if (firstLift < 0 && u[(size_t) i] > 0) firstLift = i;
    }
    check(firstLift >= 0 && firstRigBlind - firstLift > (int) (1.0f / DT),
          "the lens starts up a second or more before the wall arrives");
  }

  // No scenery: the rig's eye, to the bit.
  {
    rt::LensPlan lens;
    lens.views.resize(1);
    lens.views[0] = {{-7, 2, 3}, {0, 0.25f, 5}, {{0, 0.25f, 5}}};
    bool same = true;
    for (int i = 0; i < 10; i++) {
      const V3 e = lens.apply(rt::Obstacles{}, rt::NameTagDeck{}, 1, false, DT);
      same = same && e.x == lens.views[0].eye.x && e.y == lens.views[0].eye.y && e.z == lens.views[0].eye.z;
    }
    check(same && lens.u == 0 && !lens.blind, "no scenery: the lens leaves the rig alone");
  }

  // Through the frame builder: a block standing on the battle shot's own eye
  // lifts the view's eye clear of it; a battle no level can see is passed
  // over at its cut for the CHASE; the CHASE is the rig's own.
  Game game(threePlayers(), track, nullptr);
  dressCars(game);
  placeCar(*game.cars()[0], {0, 0, 0}, {0, 0, 1}, 100);
  placeCar(*game.cars()[1], {0.5f, 0, -1.5f}, {0, 0, 1}, 98.5);
  placeCar(*game.cars()[2], {-0.5f, 0, -3}, {0, 0, 1}, 97);
  const auto viewEye = [](const TtpFrameInput* h) {
    const float* w = ttp_frame_views(h)[0].world;
    return V3{w[12], w[13], w[14]};
  };
  {
    DisplayState bare = freshState();
    bare.roster = {P0, P1, P2};
    bare.camMode = TTP_CAM_COVERAGE;
    const TtpFrameInput* b = rt::buildFrame(bare, &game, DT, caseAspect(bare));
    check(bare.coverage.shot == rt::Shot::LEAD, "premise: the lead battle");
    const V3 rigEye = bare.follow.pos, aim = bare.follow.target;
    checkNear(viewEye(b), rigEye, "coverage lead: no scenery, the rig's own eye");

    DisplayState d = freshState();
    d.roster = bare.roster;
    d.camMode = TTP_CAM_COVERAGE;
    addBox(d.obstacles, rigEye - V3{0.5f, 0.5f, 0.5f}, rigEye + V3{0.5f, 0.5f, 0.5f});
    d.obstacles.seal();
    check(rt::wallBlocks(d.obstacles, rigEye, aim), "premise: the block hides the battle from the rig");
    const V3 eye = viewEye(rt::buildFrame(d, &game, DT, caseAspect(d)));
    check(d.coverage.shot == rt::Shot::LEAD, "a battle a lift can clear is filmed");
    check(!rt::lensCrowded(d.obstacles, eye) && !rt::wallBlocks(d.obstacles, eye, aim),
          "coverage lead: the view's eye is lifted clear of the block");
  }
  {
    DisplayState d = freshState();
    d.roster = {P0, P1, P2};
    d.camMode = TTP_CAM_COVERAGE;
    // A lid over the battle: no lift sees in.
    addBox(d.obstacles, {-3, -1, -5}, {3, 1.2f, 2});
    d.obstacles.seal();
    const TtpFrameInput* h = rt::buildFrame(d, &game, DT, caseAspect(d));
    check(d.coverage.cut && d.coverage.shot == rt::Shot::CHASE,
          "a battle no lift can see is passed over at its cut, for the CHASE");
    const TtpCarInput& car = ttp_frame_cars(h)[d.coverage.subject];
    const V3 up{car.up.x, car.up.y, car.up.z};
    checkNear(viewEye(h), V3{car.pos.x, car.pos.y, car.pos.z} + V3{car.forward.x, car.forward.y, car.forward.z} * -rt::COVER_CHASE_DIST
              + up * rt::COVER_CHASE_HEIGHT, "…which is the chase rig's own, scenery or not");
  }
  // The same lid over a battle on a looping: no skip and no cut. A looping
  // is one unbroken move, however blind.
  {
    DisplayState d = freshState();
    d.roster = {P0, P1, P2};
    d.camMode = TTP_CAM_COVERAGE;
    const rt::LoopPlace end{{0, 2, 0}, 0, 0.1f, 8, 0};
    d.loops = {{80, 105, 120, 1000, {end, end}, 105, 120}};
    addBox(d.obstacles, {-3, -1, -5}, {3, 1.2f, 2});
    d.obstacles.seal();
    rt::buildFrame(d, &game, DT, caseAspect(d));
    check(d.coverage.shot == rt::Shot::LEAD && d.follow.loop == 0, "premise: a battle on a looping opens");
    bool cut = false, finite = true;
    for (int i = 0; i < 120; i++) {
      const V3 e = viewEye(rt::buildFrame(d, &game, DT, caseAspect(d)));
      cut = cut || d.coverage.cut;
      finite = finite && std::isfinite(e.x) && std::isfinite(e.y) && std::isfinite(e.z);
    }
    check(!cut && d.coverage.shot == rt::Shot::LEAD && finite, "a battle on a looping is never cut, blind or not");
  }
}

// ---------------------------------------------------------------------------
// 6. Split-screen: one chase camera per cell, the cell aspect that has to match
//    the renderer's own viewport split, and the fallback for a cell whose car is
//    not in this scene.
// ---------------------------------------------------------------------------
void testRaceViews(const GameTrack& track) {
  Game game(threePlayers(), track, nullptr);
  dressCars(game);
  const Car& c0 = *game.cars()[0];
  const Car& c2 = *game.cars()[2];

  DisplayState d = freshState();
  d.roster = {P2, P0, GHOST, P1};
  d.cells = {P0, P2};

  const uint32_t cols = ttp_grid_cols(2, d.width, d.height);
  const uint32_t rows = (2 + cols - 1) / cols;
  const float cellAspect = (float)(d.width / cols) / (float)(d.height / rows);

  // The reference rig: the same spring, fed the same poses in the same order.
  ChaseCam refA, refC;
  const TtpFrameInput* h = nullptr;
  for (int frame = 0; frame < 4; frame++) {
    h = rt::buildFrame(d, &game, DT, caseAspect(d));
    refA.update(c0.pose, carSpd(c0), DT);
    refC.update(c2.pose, carSpd(c2), DT);

    const TtpViewInput* views = ttp_frame_views(h);
    checkU(h->viewCount, 2, "one view per cell");
    float wantA[16], wantC[16];
    rt::lookAtWorld(wantA, refA.pos, refA.target, rt::v3(c0.pose.up));
    rt::lookAtWorld(wantC, refC.pos, refC.target, rt::v3(c2.pose.up));
    // The rig's own fov, UNMODIFIED: a split does not re-frame (see buildFrame).
    checkView(views[0], wantA, refA.fov, cellAspect, rt::CAM_NEAR, rt::CAM_FAR,
              d.framing.raceFogNear, d.framing.raceFogFar, "cell 0");
    checkView(views[1], wantC, refC.fov, cellAspect, rt::CAM_NEAR, rt::CAM_FAR,
              d.framing.raceFogNear, d.framing.raceFogFar, "cell 1");
    // WHOSE camera it is, and it is a SLOT index, not the cell's position:
    // the roster here is deliberately scrambled ({P2, P0, GHOST, P1} against
    // cells {P0, P2}), so a builder that handed back the cell index would
    // pass every other check in this function and still point the renderer at
    // the wrong car. Anything budgeting a per-player resource reads this.
    check(views[0].car == 1, "cell 0 follows P0, whose SLOT is 1");
    check(views[1].car == 0, "cell 1 follows P2, whose SLOT is 0");
  }
  check(refA.pos.x != 0 || refA.pos.z != 0, "premise: the chase rig actually moved off the origin");
  check(d.framing.raceFogNear == rt::RACE_FOG_NEAR,
        "racing cells run the fixed race band, not a track-sized one");

  // Cells are ORDER, not identity-sorted: swapping them swaps the views, and
  // each cell keeps its own spring across the swap (keyed by car id).
  {
    d.cells = {P2, P0};
    h = rt::buildFrame(d, &game, DT, caseAspect(d));
    refA.update(c0.pose, carSpd(c0), DT);
    refC.update(c2.pose, carSpd(c2), DT);
    float wantC[16];
    rt::lookAtWorld(wantC, refC.pos, refC.target, rt::v3(c2.pose.up));
    checkMat(ttp_frame_views(h)[0].world, wantC, "swapped cells put cpu-bolt in cell 0");
    check(ttp_frame_views(h)[0].car == 0, "…and cell 0 now follows P2's slot");
    check(d.chase.size() == 2, "one spring per cell car, keyed by id");
  }

  // A cell whose car is not in this scene's roster: no spring has ever been
  // seeded for it, so it gets the unseeded rig rather than a camera pointed at
  // whatever happens to be at the origin — and the OTHER cell still races.
  {
    DisplayState m = freshState();
    m.roster = {P0, P1, P2};
    m.cells = {P0, Id::Str("stranger")};
    const TtpFrameInput* f = rt::buildFrame(m, &game, DT, caseAspect(m));
    checkU(f->viewCount, 2, "an unknown cell still occupies its cell");
    ChaseCam unseeded;
    float want[16];
    rt::lookAtWorld(want, unseeded.pos, unseeded.target, V3{0, 1, 0});
    checkMat(ttp_frame_views(f)[1].world, want, "an unknown cell gets the unseeded rig");
    checkF(ttp_frame_views(f)[1].fov, rt::BASE_FOV, "…at the base FOV");
    check(ttp_frame_views(f)[1].car == -1, "…and follows nobody");
    check(ttp_frame_views(f)[0].car == 0, "while the racing cell still names its car");
  }

  // …but if NO cell has a car in this scene, fall back to the overview
  // entirely: this is reachable whenever the cells are set before the scene
  // holding those cars has finished building.
  {
    DisplayState m = freshState();
    m.roster = {P0, P1, GHOST};
    m.cells = {GHOST};
    const TtpFrameInput* f = rt::buildFrame(m, &game, DT, caseAspect(m));
    checkU(f->viewCount, 1, "a cell list with no car in the field falls back to the overview");
    checkF(ttp_frame_views(f)[0].fov, rt::OVERVIEW_FOV, "…which is the overview rig");
    checkF(ttp_frame_views(f)[0].fogNear, m.framing.ovFogNear, "…on the overview fog band");
    check(ttp_frame_views(f)[0].car == -1, "…and an overview follows nobody");
  }
}

// ---------------------------------------------------------------------------
// 7. The props: box availability, the banana liveness filter, the rocket wrap
//    and the scene clock.
// ---------------------------------------------------------------------------
void testProps(const BuiltRaceTrack& base) {
  // A fresh track, with two authored bananas spliced in. Authored bananas
  // RESPAWN, which is the only way a banana is in the list but not yet live —
  // exactly the state the liveness filter exists for.
  BuiltRaceTrack bt;
  std::string err;
  if (!build_race_track_by_id("tidepool", 3, 42u, bt, err)) {
    std::fprintf(stderr, "FAIL rebuild tidepool: %s\n", err.c_str());
    failures++;
    return;
  }
  check(bt.game.bananas.empty(), "premise: the catalogue track carries no bananas of its own");
  check(!base.game.boxes.empty(), "premise: the catalogue track carries item boxes");

  const double BANANA_S = 60.0, BANANA_LAT = 0.25;
  const double SPARE_S = 160.0, SPARE_LAT = -0.5;
  bt.game.bananas.push_back(BananaRt{0, BANANA_S, BANANA_LAT, Id::None(), 0, true, 0, false});
  bt.game.bananas.push_back(BananaRt{0, SPARE_S, SPARE_LAT, Id::None(), 0, true, 0, false});

  Game game(threePlayers(), bt.game, nullptr);

  // Park one car on an item box and another on the first banana, and hold them
  // there while the sim runs: a car with no brake input drives itself at full
  // throttle, and item boxes are inert until LAUNCH_GATE (1.5 s) has passed, so
  // "place and step once" collects nothing.
  const BoxRt box0 = game.boxes()[0];
  Car& collector = *game.cars()[0];
  Car& slipper = *game.cars()[1];
  bool collected = false;
  for (int i = 0; i < 300 && !collected; i++) {
    collector.totalS = box0.s;
    collector.lat = box0.lat;
    collector.v = 0;
    slipper.totalS = BANANA_S;
    slipper.lat = BANANA_LAT;
    slipper.v = 0;
    game.update(DT_MS);
    collected = game.boxes()[0].cooldown > 0;
  }
  check(collected, "premise: the parked car collected the box it is sitting on");

  std::vector<uint32_t> wantBoxes;
  uint32_t taken = 0;
  for (const BoxRt& b : game.boxes()) {
    const uint32_t state = b.cooldown <= 0 ? 1u : 0u;
    if (!state) taken++;
    wantBoxes.push_back(state);
  }
  check(taken > 0, "premise: at least one box was collected, so both arms are on the path");
  check(taken < wantBoxes.size(), "premise: not every box was collected");

  check(game.bananas().size() == 2, "premise: both authored bananas are still in the list");
  uint32_t liveBananas = 0;
  for (const BananaRt& b : game.bananas()) {
    if (game.elapsed() < b.liveAt) continue;
    liveBananas++;
  }
  checkU(liveBananas, 1, "premise: the driven-over banana is respawning, the spare is live");

  // Rockets are staged AFTER the last update, so their arclength is exactly what
  // was handed in — including the unwrapped values stepRockets legitimately
  // produces, which the frame has to wrap before the renderer places them.
  const double len = game.length();
  game.stageRocket(len + 12.5, 0.75, 9.0, P0);
  game.stageRocket(-3.0, -1.25, 9.0, P1);

  DisplayState d = freshState();
  d.roster = {P0, P1, P2};

  const TtpFrameInput* h = rt::buildFrame(d, &game, DT, caseAspect(d));

  checkU(h->boxCount, (uint32_t)wantBoxes.size(), "boxCount");
  const uint32_t* boxes = ttp_frame_box_states(h);
  bool boxesOk = true;
  for (size_t i = 0; i < wantBoxes.size(); i++) {
    if (boxes[i] != wantBoxes[i]) boxesOk = false;
  }
  check(boxesOk, "a box reads available exactly while its respawn cooldown has run out");

  checkU(h->bananaCount, 1, "an unarmed banana is not on the track yet and is not drawn");
  checkF(ttp_frame_bananas(h)[0].s, (float)SPARE_S, "the live banana is compacted to index 0");
  checkF(ttp_frame_bananas(h)[0].lat, (float)SPARE_LAT, "…with its lateral offset");

  checkU(h->rocketCount, 2, "rocketCount");
  checkF(ttp_frame_rockets(h)[0].s, (float)ttp::wrap_s(len + 12.5, len), "a rocket past the line wraps");
  checkF(ttp_frame_rockets(h)[0].lat, 0.75f, "rocket 0 lateral");
  checkF(ttp_frame_rockets(h)[1].s, (float)ttp::wrap_s(-3.0, len), "a rocket behind the line wraps");
  checkF(ttp_frame_rockets(h)[1].lat, -1.25f, "rocket 1 lateral");
  check(ttp_frame_rockets(h)[0].s != (float)(len + 12.5), "premise: the wrap actually moved it");

  checkF(h->sceneT, DT, "the scene clock starts at the first dt");
  h = rt::buildFrame(d, &game, DT, caseAspect(d));
  checkF(h->sceneT, DT + DT, "the scene clock accumulates");
}

// ---------------------------------------------------------------------------
// 7a. The fireballs (takeDetonations): each detonation in the sim's log once,
//     on the frame after the step that fired it, a hit on its victim's slot and
//     a whiff at its track point; none for what the log held before the
//     picture or the field began, or for what went off under a hold.
// ---------------------------------------------------------------------------
void testDetonations(const GameTrack& track) {
  Game game(threePlayers(), track, nullptr);
  DisplayState d = freshState();
  d.roster = {P0, P1, P2};
  const auto frame = [&] { return rt::buildFrame(d, &game, DT, caseAspect(d)); };
  // Steps the sim a frame at a time until `until` holds, and sums the bursts.
  struct Seen { uint32_t bursts = 0; TtpBurstInput last{}; };
  const auto race = [&](auto until) {
    Seen seen;
    for (int i = 0; i < 60 * 15 && !until(); i++) {
      game.update(DT_MS);
      const TtpFrameInput* h = frame();
      seen.bursts += h->burstCount;
      if (h->burstCount) seen.last = ttp_frame_bursts(h)[h->burstCount - 1];
    }
    return seen;
  };

  // A hit: the car at the back of the grid fires at the one ahead of it.
  Car* back = game.cars()[0].get();
  for (const auto& c : game.cars()) if (c->totalS < back->totalS) back = c.get();
  back->item = "rocket";
  check(game.useItem(back->id), "premise: the rocket fires");
  checkU(frame()->burstCount, 0, "nothing has gone off yet");
  Seen hit = race([&] { return !game.detonations().empty(); });
  const bool didHit = !game.detonations().empty() && !game.detonations().back().car.isNull();
  check(didHit, "premise: the rocket hit a car");
  checkU(hit.bursts, 1, "a hit is one fireball");
  check(didHit && hit.last.car >= 0 && (size_t) hit.last.car < d.roster.size() &&
            d.roster[hit.last.car] == game.detonations().back().car,
        "…on its victim's slot");
  checkU(frame()->burstCount, 0, "…started once");

  // A whiff: an untargeted rocket runs out at a track point.
  const auto whiffAfter = [&](size_t n) {
    game.stageRocket(game.cars()[2]->totalS + 30, 0.5, 9.0, P2);
    return [&game, n] { return game.detonations().size() > n; };
  };
  Seen whiff = race(whiffAfter(1));
  check(game.detonations().size() == 2, "premise: the rocket ran out");
  checkU(whiff.bursts, 1, "a whiff is one fireball");
  check(game.detonations().size() == 2 && whiff.last.car == -1 &&
            whiff.last.s == (float) game.detonations().back().s &&
            whiff.last.lat == (float) game.detonations().back().lat,
        "…at the point it ran out");

  // Under a hold, nothing starts, and the release does not replay it.
  rt::setHold(d, true);
  Seen held = race(whiffAfter(2));
  check(game.detonations().size() == 3, "premise: a rocket ran out under the hold");
  checkU(held.bursts, 0, "a held field starts no fireball");
  rt::setHold(d, false);
  checkU(frame()->burstCount, 0, "…and its release replays none");

  // Steps with no frame between them (the sim outrunning the picture) still
  // reach the next frame: the control for the two cases after it.
  const auto stepUntil = [&](auto until) {
    for (int i = 0; i < 60 * 15 && !until(); i++) game.update(DT_MS);
  };
  stepUntil(whiffAfter(3));
  check(game.detonations().size() == 4, "premise: a rocket ran out between frames");
  checkU(frame()->burstCount, 1, "what went off between frames starts on the next");

  // A hold taken and released with no frame between, the sim stepped inside
  // it. Its release replays none.
  rt::setHold(d, true);
  stepUntil(whiffAfter(4));
  rt::setHold(d, false);
  check(game.detonations().size() == 5, "premise: a rocket ran out inside the fast-forward");
  checkU(frame()->burstCount, 0, "what went off inside a frameless hold starts no fireball");

  // A new field (a build, a bind) starts nothing the log held before it.
  stepUntil(whiffAfter(5));
  rt::newField(d);
  check(game.detonations().size() == 6, "premise: a rocket ran out before the new field");
  checkU(frame()->burstCount, 0, "a new field starts nothing the log already held");

  // A picture that begins on a log already holding entries starts none of them.
  DisplayState fresh = freshState();
  fresh.roster = {P0, P1, P2};
  checkU(rt::buildFrame(fresh, &game, DT, caseAspect(fresh))->burstCount, 0,
         "a first sight of the log starts nothing it already held");
}

// ---------------------------------------------------------------------------
// 8. Showcase mode is inert on the frame. The gallery stands its own meshes
//    in the renderer; it does not graft rockets or monster trucks onto a
//    parked field. The sim's own monster still reads through.
// ---------------------------------------------------------------------------
void testShowcaseExhibits(const GameTrack& track) {
  Game game(threePlayers(), track, nullptr);
  dressCars(game);   // car P1 is mid-monster in the SIM, which must read through
  DisplayState d = freshState();
  d.roster = {P0, P1, P2};

  const auto monsters = [](const TtpFrameInput* h) {
    std::string s;
    for (uint32_t i = 0; i < h->carCount; i++) {
      s += ttp_frame_cars(h)[i].monster > 0.5f ? '1' : '0';
    }
    return s;
  };

  const TtpFrameInput* h = rt::buildFrame(d, &game, DT, caseAspect(d));
  checkU(h->rocketCount, 0, "a shipping display stands no rockets");
  check(monsters(h) == "010", "premise: only the sim's own monster is up");

  d.showcase = true;
  d.hold = true;
  h = rt::buildFrame(d, &game, DT, caseAspect(d));
  checkU(h->rocketCount, 0, "showcase mode adds no rockets");
  check(monsters(h) == "010", "showcase mode adds no monster rig");
}

// ---------------------------------------------------------------------------
// 9. The cell overlay — the steer bar's per-cell block (TtpCellHudInput).
//
//    This is the one place a HUD value is assembled in C++ at all, and the two
//    fields in it are both places a plausible-looking mistake is invisible on
//    screen. `steer` must be the RAW tilt: every other steer number in this file
//    carries STEER_SIGN, because the front wheels and the body lean have to turn
//    the way the car turns, and a bar that took the same treatment would simply
//    lean the wrong way — which reads as "the phone is mis-calibrated", not as a
//    renderer bug. `car` must be the ROSTER SLOT, because that is what indexes
//    the liveries the renderer baked; the cell INDEX is a different number that
//    happens to be equal in the easy case.
// ---------------------------------------------------------------------------
void testCellHud(const GameTrack& track) {
  Game game(threePlayers(), track, nullptr);
  dressCars(game);
  const Car& c0 = *game.cars()[0];
  const Car& c2 = *game.cars()[2];

  check(ttp::STEER_SIGN != 1, "premise: raw and signed steer are actually different numbers");
  check(c0.steer != 0 && c2.steer != 0, "premise: both cells' cars are steering");

  DisplayState d = freshState();
  // Cell order and roster order deliberately disagree, and the roster carries a
  // seat with no car: cell 0 is roster slot 1, cell 1 is roster slot 0.
  d.roster = {P2, P0, GHOST, P1};
  d.cells = {P0, P2};

  {
    const TtpFrameInput* h = rt::buildFrame(d, &game, DT, caseAspect(d));
    const TtpCellHudInput* hud = ttp_frame_hud(h);
    checkU(h->hudCount, 2, "one cell overlay per cell");
    check(hud[0].car == 1, "cell 0's car is its ROSTER SLOT, not its cell index");
    check(hud[1].car == 0, "cell 1's car is its roster slot");
    // The bar EASES toward the tilt, so one frame from centred is a fraction of
    // the way there — same sign, strictly short of it (DT is well under the
    // 50 ms constant). What it must never be is the car cue's signed value.
    const float a = 1 - std::exp(-DT / rt::STEER_BAR_TAU);
    checkF(hud[0].steer, (float)c0.steer * a, "the bar eases toward RAW tilt");
    checkF(hud[1].steer, (float)c2.steer * a, "…in every cell");
    check(hud[0].steer != ttp_frame_cars(h)[1].steer,
          "the bar's steer is NOT the car cue's — that one carries STEER_SIGN");
    checkU(hud[0].flags, TTP_HUD_STEER_BAR, "the bar is drawn by default");
    checkU(hud[1].flags, TTP_HUD_STEER_BAR, "…in every cell");
  }

  // The easing itself: hold the tilt still and the bar converges on it, from the
  // same side, without overshooting. A bar written straight from the packet rate
  // steps instead, which is what this replaced.
  {
    DisplayState m = freshState();
    m.roster = {P0};
    m.cells = {P0};
    const float target = (float)game.cars()[0]->steer;
    check(target != 0, "premise: the car is steering");
    float prev = 0;
    for (int f = 0; f < 40; f++) {
      const TtpFrameInput* h = rt::buildFrame(m, &game, DT, caseAspect(m));
      const float now = ttp_frame_hud(h)[0].steer;
      check(std::fabs(now) <= std::fabs(target) + 1e-6f, "the bar never overshoots the tilt");
      check(std::fabs(now) >= std::fabs(prev), "…and only ever closes the gap");
      prev = now;
    }
    // Tolerance, not checkF: easing is asymptotic, so it arrives to within a
    // float's noise rather than landing on the value exactly.
    check(std::fabs(prev - target) < 1e-6f, "40 frames of a held tilt lands the bar on it");
    // One time constant in, an exponential is ~63% of the way. Pinning the shape
    // rather than just the endpoint is what would catch a snap or a linear ramp
    // wearing the same constant.
    DisplayState q = freshState();
    q.roster = {P0};
    q.cells = {P0};
    float shown = 0;
    for (float t = 0; t < rt::STEER_BAR_TAU - 1e-6f; t += DT) {
      const TtpFrameInput* h = rt::buildFrame(q, &game, DT, caseAspect(q));
      shown = ttp_frame_hud(h)[0].steer;
    }
    check(shown / target > 0.5f && shown / target < 0.75f,
          "one time constant in, the bar is about two thirds of the way");

    // THE FRAME RATE MUST NOT CHANGE THE EASE. Two 60 Hz frames and one 30 Hz
    // frame cover the same time and must land the bar in the same place; the
    // linear dt / tau this replaced put the 30 Hz bar ~20% further along, so a
    // box pinned to half rate eased visibly less.
    DisplayState s60 = freshState(), s30 = freshState();
    s60.roster = s30.roster = {P0};
    s60.cells = s30.cells = {P0};
    rt::buildFrame(s60, &game, DT, caseAspect(s60));   // frame 1 of 2
    const float at60 = ttp_frame_hud(rt::buildFrame(s60, &game, DT, caseAspect(s60)))[0].steer;
    const float at30 = ttp_frame_hud(rt::buildFrame(s30, &game, 2 * DT, caseAspect(s30)))[0].steer;
    check(std::fabs(at60 - at30) < 1e-5f * std::fabs(target),
          "two 60 Hz frames ease the bar as far as one 30 Hz frame");
  }

  // A centred card (FINISHED, or the reconnect QR) owns a cell: that cell's bar
  // goes, and ONLY that cell's — the mask is per cell, in cell order.
  {
    d.cardMask = 0x2;
    const TtpFrameInput* h = rt::buildFrame(d, &game, DT, caseAspect(d));
    const TtpCellHudInput* hud = ttp_frame_hud(h);
    checkU(hud[0].flags, TTP_HUD_STEER_BAR, "a card over cell 1 leaves cell 0 alone");
    checkU(hud[1].flags, 0, "a card over cell 1 takes cell 1's bar");
    check(hud[1].car == 0, "…but the cell still names its car");
    d.cardMask = 0;
  }

  // Steer bars off (a trailer's clean chase shot): every cell's bar goes, and
  // each cell still names its car. Back on, they return.
  {
    d.steerBars = false;
    const TtpFrameInput* h = rt::buildFrame(d, &game, DT, caseAspect(d));
    const TtpCellHudInput* hud = ttp_frame_hud(h);
    checkU(hud[0].flags | hud[1].flags, 0, "steer bars off takes every cell's bar");
    check(hud[1].car == 0, "…but the cells still name their cars");
    d.steerBars = true;
    h = rt::buildFrame(d, &game, DT, caseAspect(d));
    checkU(ttp_frame_hud(h)[0].flags, TTP_HUD_STEER_BAR, "steer bars back on draws them again");
  }

  // Held (the pause overlay or a still capture): the field is at
  // rest, so the bars are centred with it. A bar still showing full lock behind
  // the pause glass says the player is steering, which they are not.
  {
    d.hold = true;
    const TtpFrameInput* h = rt::buildFrame(d, &game, DT, caseAspect(d));
    const TtpCellHudInput* hud = ttp_frame_hud(h);
    checkF(hud[0].steer, 0.0f, "a held field centres its bars");
    checkU(hud[0].flags, TTP_HUD_STEER_BAR, "…without hiding them");
    d.hold = false;
    d.held.clear();
  }

  // ?dividers=0 — the seams go, the bars stay.
  {
    d.dividers = false;
    const TtpFrameInput* h = rt::buildFrame(d, &game, DT, caseAspect(d));
    checkU(h->flags & TTP_FRAME_DIVIDERS, 0, "the divider flag follows the toggle");
    checkU(h->hudCount, 2, "…and takes nothing else with it");
    d.dividers = true;
  }

  // A cell naming a car this scene has never heard of: no slot, so no livery to
  // wear and nothing to draw a bar for. The OTHER cell is unaffected.
  {
    DisplayState m = freshState();
    m.roster = {P0, P1, P2};
    m.cells = {P0, Id::Str("stranger")};
    const TtpFrameInput* h = rt::buildFrame(m, &game, DT, caseAspect(m));
    const TtpCellHudInput* hud = ttp_frame_hud(h);
    checkU(h->hudCount, 2, "an unknown cell still occupies its cell");
    check(hud[1].car < 0, "…with no roster slot behind it");
    checkF(hud[1].steer, 0.0f, "…and no tilt to show");
    check(hud[0].car == 0, "the known cell is untouched");
  }

  // A roster seat whose car has left the field (or has not been added yet): the
  // slot is real — the renderer baked a livery into it — but there is no car to
  // read a tilt off.
  {
    DisplayState m = freshState();
    m.roster = {P0, GHOST};
    m.cells = {P0, GHOST};
    const TtpFrameInput* h = rt::buildFrame(m, &game, DT, caseAspect(m));
    const TtpCellHudInput* hud = ttp_frame_hud(h);
    check(hud[1].car == 1, "a car-less roster seat still names its slot");
    checkF(hud[1].steer, 0.0f, "…and reads centred");
  }

  // No cell has a car in this scene, so the views collapse to the single
  // overview — and a bar anchored to a cell that is not being drawn would be
  // hanging in the middle of it.
  {
    DisplayState m = freshState();
    m.roster = {P0, P1, GHOST};
    m.cells = {GHOST};
    const TtpFrameInput* h = rt::buildFrame(m, &game, DT, caseAspect(m));
    checkU(h->viewCount, 1, "premise: this is the overview fallback");
    checkU(h->hudCount, 0, "the overview carries no cell overlays");
  }
}

// ---------------------------------------------------------------------------
// 10. The HUD block (ttp/hud.h) — the ASSEMBLY around hudSlot.
//
//     What the per-car RULE answers is hud_check's, replayed against the
//     JS-recorded ui-corpus; nothing here re-litigates it. What is left is
//     everything the corpus cannot reach because it carries values instead of a
//     race: which car lands in which slot, what a slot no car claims contains,
//     the header a shell strides the array with, and the scratch the block is
//     assembled into being REUSED across rosters of different lengths.
// ---------------------------------------------------------------------------
void checkHudSlot(const TtpHudSlot& got, const Game& g, const Car& c, const std::string& what) {
  const TtpHudSlot want =
      rt::hudSlot((int32_t) c.rank, (int32_t) g.displayLap(c), (int32_t) g.totalLaps(),
                  c.item, c.finished, !c.finishTimeNull, c.finishTime);
  checks++;
  if (std::memcmp(&got, &want, sizeof want) != 0) {
    failures++;
    std::fprintf(stderr,
                 "FAIL %s: place %d/%d lap %d/%d laps %d/%d item %d/%d flags %u/%u t %g/%g\n",
                 what.c_str(), got.place, want.place, got.lap, want.lap, got.totalLaps,
                 want.totalLaps, got.item, want.item, got.flags, want.flags, got.finishTime,
                 want.finishTime);
  }
}

void testHud(const GameTrack& track) {
  Game game(threePlayers(), track, nullptr);
  Car& a = *game.cars()[0];
  Car& b = *game.cars()[1];
  Car& c = *game.cars()[2];
  // Distinct on every field a slot carries, so a slot reading the wrong car
  // cannot look right by accident.
  a.rank = 3; a.lap = 1.5; a.item = "banana";
  b.rank = 1; b.lap = 3.0; b.item = "rocket";
  b.finished = true; b.finishTimeNull = false; b.finishTime = 42.5;
  c.rank = 2; c.lap = 2.25; c.item = "";
  check(a.rank != c.rank, "premise: the cars really do disagree about their places");

  DisplayState d = freshState();
  // Deliberately NOT insertion order, and with a seat whose car is absent —
  // the same fixture the frame builder is driven with above.
  d.roster = {P2, P0, GHOST, P1};

  const TtpHudBlock* h = rt::buildHud(d, &game);
  const TtpHudSlot* s = ttp_hud_slots(h);

  checkU(h->version, TTP_HUD_BLOCK_VERSION, "header version");
  checkU(h->slotCount, 4, "slotCount is the ROSTER size, not the field size");
  checkU(h->stride, (uint32_t) sizeof(TtpHudSlot),
         "the header carries the stride, so a shell can walk the array without this struct");
  checkU(h->flags, 0, "header flags are reserved and zero");

  checkHudSlot(s[0], game, c, "slot 0 (cpu-bolt)");
  checkHudSlot(s[1], game, a, "slot 1 (0)");
  checkEmptyHudSlot(s[2], "slot 2 (no-such-car)");
  checkHudSlot(s[3], game, b, "slot 3 (1)");
  check(s[0].place == c.rank && s[1].place == a.rank,
        "slots map by ROSTER position, not the sim's insertion order");
  checkU(s[0].flags & TTP_HUD_SLOT_LIVE, TTP_HUD_SLOT_LIVE, "a claimed slot is LIVE");
  checkU(s[2].flags & TTP_HUD_SLOT_LIVE, 0, "a car-less seat comes back without LIVE");
  // Not the gate itself (that is hud_check's, against the corpus) — only that
  // the three facts behind it reach the block at all.
  check(s[1].item == TTP_ITEM_BANANA, "a live slot carries its held item's code");
  check(s[3].item == TTP_ITEM_NONE, "a finished car's slot reads empty");
  checkU(s[3].flags, TTP_HUD_SLOT_LIVE | TTP_HUD_SLOT_FINISHED | TTP_HUD_SLOT_TIMED,
         "…with the finish flags, and a time that is a number");

  // No bound session: a slot per seat, none of them live. This is the display
  // between scenes, and it must not answer with the last race's places.
  {
    const TtpHudBlock* n = rt::buildHud(d, nullptr);
    checkU(n->slotCount, 4, "an unbound display still emits a slot per roster entry");
    for (uint32_t i = 0; i < n->slotCount; i++)
      checkEmptyHudSlot(ttp_hud_slots(n)[i], "unbound slot " + std::to_string(i));
  }

  // The scratch is grown and never shrunk, so a roster that gets longer and
  // then shorter is where a stale slot would survive: the short block must
  // report the short count and re-resolve every slot in it, including the ones
  // a live car held one build ago.
  {
    DisplayState m = freshState();
    m.roster = {P0, P1, P2, GHOST, GHOST, GHOST};
    const TtpHudBlock* big = rt::buildHud(m, &game);
    checkU(big->slotCount, 6, "the long roster");
    const size_t grown = m.hudBlock.size();
    check(grown >= sizeof(TtpHudBlock) + 6 * sizeof(TtpHudSlot), "premise: the scratch grew to fit");
    checkU(ttp_hud_slots(big)[0].flags & TTP_HUD_SLOT_LIVE, TTP_HUD_SLOT_LIVE,
           "premise: slot 0 of the long roster is live");

    m.roster = {GHOST, P1};
    const TtpHudBlock* small = rt::buildHud(m, &game);
    checkU(small->slotCount, 2, "a shorter roster reports the SHORT count");
    check(m.hudBlock.size() == grown, "…out of the same scratch, which is not shrunk");
    checkEmptyHudSlot(ttp_hud_slots(small)[0], "shrunk slot 0");
    checkHudSlot(ttp_hud_slots(small)[1], game, b, "shrunk slot 1");
  }
}

// ---------------------------------------------------------------------------
// The camera basis, as a PROPERTY.
//
// Everything else in this file that touches lookAtWorld builds its `want` by
// calling lookAtWorld — so those assertions pin the WIRING (that a view got the
// eye and target the rig chose) and say nothing whatever about the function
// itself. Measured: reversing the camera's Z basis left the whole suite green.
// One function on the steady-state race frame, with no oracle anywhere.
//
// The lens used to be the other half of this. It is no longer a function: the
// view gets the rig's authored fov whatever the layout, so testRaceViews and
// testSplitLensIsLayoutInvariant pin it against BASE_FOV directly.
//
// There is no JS left to record against — SceneRenderer went with the JS
// renderer — so the oracle here is the DEFINITION rather than a recording: one
// hand-computed matrix for the conventions, then the algebra a look-at basis
// must satisfy for rigs the code actually produces. Both are things a reader
// can check against the comment on lookAtWorld without running anything.
void testCameraMath() {
  const auto col = [](const float m[16], int c) {
    return rt::V3{ m[c * 4], m[c * 4 + 1], m[c * 4 + 2] };
  };

  // Hand-computed, not called: eye 5 up the +Z axis looking at the origin, Y up.
  // z = norm(eye-target) = +Z, x = cross(up,z) = +X, y = cross(z,x) = +Y.
  // Pins ALL FOUR conventions at once — column-major storage, the basis order,
  // the Z column pointing BACK from the target (a camera looks down -Z), and the
  // eye living in the translation column.
  {
    float m[16];
    rt::lookAtWorld(m, { 0, 0, 5 }, { 0, 0, 0 }, { 0, 1, 0 });
    const float want[16] = { 1, 0, 0, 0,
                             0, 1, 0, 0,
                             0, 0, 1, 0,
                             0, 0, 5, 1 };
    checkMat(m, want, "lookAtWorld: eye +5Z at the origin is the identity basis");
  }

  // The rigs the display actually builds: a chase from behind and above, an
  // overview from high and off-axis, and a banked car whose `up` is not +Y.
  struct Rig { rt::V3 eye, target, up; const char* what; };
  const Rig rigs[] = {
    { { 0, 3, -8 }, { 0, 1, 0 }, { 0, 1, 0 }, "chase" },
    { { 40, 60, 40 }, { 0, 0, 0 }, { 0, 1, 0 }, "overview" },
    { { -12, 4, 7 }, { -3, 1.5f, 2 }, { 0.26f, 0.95f, 0 }, "banked" },
    { { 0, 25, 0.001f }, { 0, 0, 0 }, { 0, 1, 0 }, "near-degenerate up" },
  };
  for (const Rig& r : rigs) {
    float m[16];
    rt::lookAtWorld(m, r.eye, r.target, r.up);
    const std::string w = std::string("lookAtWorld[") + r.what + "]";
    const rt::V3 x = col(m, 0), y = col(m, 1), z = col(m, 2);

    // Orthonormal, and RIGHT-handed. cross(x,y)==z is what a mirrored basis
    // fails while every length and angle still checks out.
    const auto unit = [&](rt::V3 v, const char* n) {
      check(std::fabs(std::sqrt(rt::dot(v, v)) - 1.0f) < 1e-5f, w + "." + n + " is unit length");
    };
    unit(x, "x"); unit(y, "y"); unit(z, "z");
    check(std::fabs(rt::dot(x, y)) < 1e-5f, w + ": x . y == 0");
    check(std::fabs(rt::dot(x, z)) < 1e-5f, w + ": x . z == 0");
    check(std::fabs(rt::dot(y, z)) < 1e-5f, w + ": y . z == 0");
    const rt::V3 xy = rt::cross(x, y);
    check(std::fabs(xy.x - z.x) < 1e-5f && std::fabs(xy.y - z.y) < 1e-5f
              && std::fabs(xy.z - z.z) < 1e-5f,
          w + ": cross(x, y) == z (right-handed, not mirrored)");

    // The Z column points from the TARGET to the EYE, which is the half of the
    // convention a sign flip inverts while leaving the basis orthonormal — the
    // whole scene would render backwards and every assertion above would pass.
    const rt::V3 back = rt::norm(r.eye - r.target);
    check(std::fabs(z.x - back.x) < 1e-5f && std::fabs(z.y - back.y) < 1e-5f
              && std::fabs(z.z - back.z) < 1e-5f,
          w + ": the Z column is norm(eye - target), pointing BACK");

    checkF(m[12], r.eye.x, w + ": translation.x is the eye");
    checkF(m[13], r.eye.y, w + ": translation.y is the eye");
    checkF(m[14], r.eye.z, w + ": translation.z is the eye");
    checkF(m[3], 0.0f, w + ": [3] is affine");
    checkF(m[7], 0.0f, w + ": [7] is affine");
    checkF(m[11], 0.0f, w + ": [11] is affine");
    checkF(m[15], 1.0f, w + ": [15] is affine");
  }

  // Degenerate: eye directly above the target, so cross(up, z) is zero and the
  // nudge branch runs. It must still hand back a usable basis rather than NaNs.
  {
    float m[16];
    rt::lookAtWorld(m, { 0, 10, 0 }, { 0, 0, 0 }, { 0, 1, 0 });
    for (int i = 0; i < 16; i++) check(std::isfinite(m[i]), "degenerate up stays finite");
    const rt::V3 x = col(m, 0), y = col(m, 1), z = col(m, 2);
    check(std::fabs(std::sqrt(rt::dot(x, x)) - 1.0f) < 1e-3f, "degenerate up: x still unit");
    check(std::fabs(rt::dot(x, z)) < 1e-3f, "degenerate up: x still perpendicular to z");
    check(std::fabs(rt::dot(y, z)) < 1e-3f, "degenerate up: y still perpendicular to z");
  }
}

// ---------------------------------------------------------------------------
// THE LENS IS INVARIANT UNDER THE LAYOUT, which is the whole of the split-screen
// camera rule and the one thing three shipped spellings of it each got wrong in
// a different place. A player joining, a column count flipping, or a window
// reshaping may change a cell's SHAPE and nothing else about the picture.
//
// The pair that matters most is the 2-player one: it is STACKED on a 16:9
// surface and SIDE BY SIDE on an ultrawide, so under the old crop-by-rows lens
// the same two players got two different cameras depending on the window. Both
// must now read BASE_FOV.
//
// caseAspect is deliberately NOT used here — the point is that the answer does
// not depend on it, so every case is driven at the raw grid's own shape.
// ---------------------------------------------------------------------------
void testSplitLensIsLayoutInvariant(const GameTrack& track) {
  Game game(threePlayers(), track, nullptr);
  dressCars(game);

  const std::vector<Id> all = {P0, P1, P2};
  // What each cell's rig answers with no layout term anywhere: one fresh spring,
  // one update, that car's own speed kick. Every layout below must reproduce it.
  float want[3];
  for (uint32_t i = 0; i < 3; i++) {
    ChaseCam ref;
    ref.update(game.cars()[i]->pose, carSpd(*game.cars()[i]), DT);
    want[i] = ref.fov;
  }
  check(want[0] != rt::BASE_FOV, "premise: the speed kick has moved the rig off BASE_FOV");

  struct Surface { uint32_t w, h; const char* what; };
  for (const Surface& s : { Surface{ 1920, 1080, "16:9" },
                            Surface{ 3840, 1080, "ultrawide" },
                            Surface{ 1000, 1400, "portrait" },
                            Surface{ 1600, 1400, "squarish" } }) {
    for (uint32_t n = 1; n <= 3; n++) {
      DisplayState d = freshState();
      d.width = s.w;
      d.height = s.h;
      d.roster = all;
      d.cells.assign(all.begin(), all.begin() + n);
      const TtpFrameInput* f = rt::buildFrame(d, &game, DT, caseAspect(d));
      checkU(f->viewCount, n, std::string("one view per cell on ") + s.what);
      for (uint32_t i = 0; i < n; i++) {
        checkF(ttp_frame_views(f)[i].fov, want[i],
               std::string("cell ") + std::to_string(i) + " of " + std::to_string(n)
                   + " on " + s.what + " is the rig's own fov");
      }
    }
  }
}

// ---------------------------------------------------------------------------
// ttp_display_cell_look: the landmark gallery's per-cell camera. It replaces a
// cell's CAMERA and nothing else: the cell is still a cell (no overview flag,
// so the renderer still fits it into the band and widens only), at the cell's
// aspect, on the race fog band, with its steer bar, following its car. The
// rect itself is TtpRenderer's and out of this check's reach; what decides
// which rect the view lands in is the flag and the view count, both pinned.
// Driven on an ultrawide so the cell aspect is not the surface's by accident.
// ---------------------------------------------------------------------------
void testCellLook(const GameTrack& track) {
  Game game(threePlayers(), track, nullptr);
  dressCars(game);
  const Car& c0 = *game.cars()[0];
  const Car& c2 = *game.cars()[2];   // not [1]: its monster rig is not the plain ChaseCam

  DisplayState d = freshState();
  d.width = 3840;
  d.height = 1080;
  d.roster = {P0, P1, P2};
  d.cells = {P0, P2};
  const float aspect = caseAspect(d);
  const V3 eye{12.5f, 20.0f, -30.0f}, target{-4.0f, 1.5f, 6.0f};
  rt::setCellLook(d, 1, eye, target, 0);
  // Indices the cell list does not have: ignored, not grown into. Index 2 is
  // a cell a 3P split would have, and still not one this split has.
  rt::setCellLook(d, -1, eye, target, 0);
  rt::setCellLook(d, 2, eye, target, 0);
  rt::setCellLook(d, 99, eye, target, 0);
  checkU((uint32_t) d.cellLooks.size(), 2, "only a cell the list has takes a look");

  ChaseCam refA, refB;
  const TtpFrameInput* h = nullptr;
  float wantLook[16];
  rt::lookAtWorld(wantLook, eye, target, V3{0, 1, 0});
  for (int frame = 0; frame < 4; frame++) {
    h = rt::buildFrame(d, &game, DT, aspect);
    refA.update(c0.pose, carSpd(c0), DT);
    refB.update(c2.pose, carSpd(c2), DT);
    const TtpViewInput* views = ttp_frame_views(h);
    checkU(h->viewCount, 2, "a look keeps one view per cell");
    check((h->flags & TTP_FRAME_OVERVIEW) == 0, "…and a looked cell is still a CELL, not an overview");
    checkU(h->hudCount, 2, "…with its cell overlay");
    check((ttp_frame_hud(h)[1].flags & TTP_HUD_STEER_BAR) != 0, "…and its steer bar");
    float wantA[16];
    rt::lookAtWorld(wantA, refA.pos, refA.target, rt::v3(c0.pose.up));
    checkView(views[0], wantA, refA.fov, aspect, rt::CAM_NEAR, rt::CAM_FAR,
              d.framing.raceFogNear, d.framing.raceFogFar, "the cell with no look is its chase rig");
    // fov 0 keeps the rig's own, so the split's lens rule is untouched.
    checkView(views[1], wantLook, refB.fov, aspect, rt::CAM_NEAR, rt::CAM_FAR,
              d.framing.raceFogNear, d.framing.raceFogFar, "the looked cell");
    check(views[1].car == 2, "…still names its car");
  }
  // FROM the eye, TOWARD the target: the position column is the eye, and the
  // camera's back (+Z) column points from the target to it.
  const float* w = ttp_frame_views(h)[1].world;
  check(w[12] == eye.x && w[13] == eye.y && w[14] == eye.z, "the looked cell's camera sits at the eye");
  const V3 back = rt::norm(eye - target);
  check(std::fabs(w[8] - back.x) < 1e-6f && std::fabs(w[9] - back.y) < 1e-6f
            && std::fabs(w[10] - back.z) < 1e-6f,
        "…and looks at the target");

  // A lens of its own when asked for one.
  rt::setCellLook(d, 1, eye, target, 70.0f);
  h = rt::buildFrame(d, &game, DT, aspect);
  refA.update(c0.pose, carSpd(c0), DT);
  refB.update(c2.pose, carSpd(c2), DT);
  checkF(ttp_frame_views(h)[1].fov, 70.0f, "a look's own fov replaces the rig's");
  checkF(ttp_frame_views(h)[0].fov, refA.fov, "…in its cell alone");

  // The rig kept springing underneath the look, so clearing it hands back the
  // chase shot exactly where an unlooked rig would be.
  d.cellLooks.clear();
  h = rt::buildFrame(d, &game, DT, aspect);
  refB.update(c2.pose, carSpd(c2), DT);
  float wantB[16];
  rt::lookAtWorld(wantB, refB.pos, refB.target, rt::v3(c2.pose.up));
  checkMat(ttp_frame_views(h)[1].world, wantB, "a cleared look is the chase rig again");
  checkF(ttp_frame_views(h)[1].fov, refB.fov, "…at the rig's fov");

  // The look sent for cell 2 while there were two cells was dropped, not kept:
  // a third cell arriving later does not inherit it.
  d.cells = {P0, P2, P1};
  h = rt::buildFrame(d, &game, DT, aspect);
  checkU(h->viewCount, 3, "the split grew to three");
  const float* w2 = ttp_frame_views(h)[2].world;
  check(!(w2[12] == eye.x && w2[13] == eye.y && w2[14] == eye.z),
        "…and its new cell does not wake a look sent before it existed");
}

// ---------------------------------------------------------------------------
// ttp_display_car_pose: the landmark gallery's per-cell CAR. The car owning a
// posed cell is drawn parked at the track frame for (s, lat), as the car input
// a sim pose would be (world pose and the deck spot the renderer conforms to),
// and the cell's chase rig follows THAT car: springing while it holds, cutting
// when the pose jumps. The sim never hears of it, so clearing hands back the
// sim's pose, and a look still wins the cell's camera over the rig.
// ---------------------------------------------------------------------------
void testCarPose(const GameTrack& track) {
  Game game(threePlayers(), track, nullptr);
  dressCars(game);
  const Car& c0 = *game.cars()[0];
  const Car& c2 = *game.cars()[2];
  const double L = game.length();

  DisplayState d = freshState();
  d.roster = {P0, P1, P2};
  d.cells = {P0, P2};
  const float aspect = caseAspect(d);
  // Past the lap on purpose: the pose wraps, as the ABI promises.
  const double s = L + L * 0.37, lat = 0.8;
  rt::setCarPose(d, 1, s, lat);
  rt::setCarPose(d, -1, s, lat);
  rt::setCarPose(d, 2, s, lat);
  checkU((uint32_t) d.carPoses.size(), 2, "only a cell the list has takes a car pose");

  // The track frame for (s, lat), stated straight off the centreline.
  const double sw = ttp::wrap_s(s, L);
  const Frame f = game.centerline()->sampleAt(sw);
  const Vec3 at = f.pos.clone().addScaledVector(f.lateral, lat);
  // …and its orientation, the sim's own pose rule there: heading along the
  // track, the deck's up twisted across to `lat`.
  const Pose want = ttp::carPose(*game.centerline(), sw, lat, 0, 0, c2.halfLen);

  ChaseCam refA, refB;
  const TtpFrameInput* h = nullptr;
  for (int frame = 0; frame < 4; frame++) {
    h = rt::buildFrame(d, &game, DT, aspect);
    const TtpCarInput& o = ttp_frame_cars(h)[2];
    check(sameVec(o.pos, at), "the posed car stands at the track frame for (s, lat)");
    check(o.forward.x * f.tangent.x + o.forward.y * f.tangent.y + o.forward.z * f.tangent.z > 0.99,
          "…nose along the track there");
    check(sameVec(o.forward, want.forward) && sameVec(o.up, want.up),
          "…oriented by the sim's pose rule at that spot, heading 0");
    checkF(o.trackS, (float) sw, "…its deck spot wrapped to the lap");
    checkF(o.trackLat, (float) lat, "…and at its lateral");
    check(o.spd == 0 && o.steer == 0 && o.steerYaw == 0 && o.spin == 0 && o.air == 0,
          "…parked, at rest");
    checkF(o.halfLen, (float) c2.halfLen, "…keeping the sim's footprint");
    checkCar(ttp_frame_cars(h)[0], c0, "an unposed car is the sim's");
    check(!sameVec(o.pos, c2.pose.pos),
          "…and the sim's car is not where the posed one is drawn");

    refA.update(c0.pose, carSpd(c0), DT);
    refB.update(rt::heldPose(o), 0, DT);
    float wantA[16], wantB[16];
    rt::lookAtWorld(wantA, refA.pos, refA.target, rt::v3(c0.pose.up));
    rt::lookAtWorld(wantB, refB.pos, refB.target, V3{o.up.x, o.up.y, o.up.z});
    checkMat(ttp_frame_views(h)[0].world, wantA, "the unposed cell chases the sim's car");
    checkMat(ttp_frame_views(h)[1].world, wantB, "the posed cell's rig chases the posed car, at rest");
    checkF(ttp_frame_views(h)[1].fov, refB.fov, "…on the rig's lens");
  }
  // It LOOKS AT the car: the eye is a chase distance off it, the car ahead.
  {
    const float* w = ttp_frame_views(h)[1].world;
    const TtpCarInput& o = ttp_frame_cars(h)[2];
    const V3 eye{w[12], w[13], w[14]}, car{o.pos.x, o.pos.y, o.pos.z};
    const V3 toCar = car - eye;
    check(std::sqrt(rt::dot(toCar, toCar)) < 4.0f, "the posed cell's eye sits just behind its car");
    check(-(w[8] * toCar.x + w[9] * toCar.y + w[10] * toCar.z) > 0, "…facing it");
  }

  // A pose that JUMPS is a cut: the rig snaps behind the car at once, it does
  // not sweep across the track after it. The cut is a fresh shot in full: a
  // lens left wide by the race and a landing dip under way start over too.
  {
    ChaseCam& cam = d.chase[d.cells[1].key()];
    cam.fov = rt::BASE_FOV + 6;
    cam.dipT = 0;
    cam.dipDepth = 1;
  }
  rt::setCarPose(d, 1, s + L * 0.5, -lat);
  h = rt::buildFrame(d, &game, DT, aspect);
  refA.update(c0.pose, carSpd(c0), DT);
  refB = ChaseCam{};
  refB.update(rt::heldPose(ttp_frame_cars(h)[2]), 0, DT);
  {
    float want[16];
    const TtpCarInput& o = ttp_frame_cars(h)[2];
    rt::lookAtWorld(want, refB.pos, refB.target, V3{o.up.x, o.up.y, o.up.z});
    checkMat(ttp_frame_views(h)[1].world, want, "a jumped pose CUTS the rig onto the car");
    checkF(ttp_frame_views(h)[1].fov, rt::BASE_FOV, "…on the parked lens, not the race's");
  }

  // A look wins the camera; the car stays posed under it.
  const V3 eye{12.5f, 20.0f, -30.0f}, target{-4.0f, 1.5f, 6.0f};
  rt::setCellLook(d, 1, eye, target, 0);
  h = rt::buildFrame(d, &game, DT, aspect);
  refA.update(c0.pose, carSpd(c0), DT);
  refB.update(rt::heldPose(ttp_frame_cars(h)[2]), 0, DT);
  {
    float want[16];
    rt::lookAtWorld(want, eye, target, V3{0, 1, 0});
    checkMat(ttp_frame_views(h)[1].world, want, "a look wins the posed cell's camera");
    check(!sameVec(ttp_frame_cars(h)[2].pos, c2.pose.pos), "…and the car stays posed under it");
  }
  d.cellLooks.clear();

  // Clearing hands the car back to the sim, every field of it.
  d.carPoses.clear();
  h = rt::buildFrame(d, &game, DT, aspect);
  checkCar(ttp_frame_cars(h)[2], c2, "a cleared pose is the sim's car again");
  checkF(ttp_frame_cars(h)[2].trackS, (float) c2.totalS, "…on the sim's deck spot");
}

// ---------------------------------------------------------------------------
// TTP_FRAME_OVERVIEW — which of the two rects the single view is drawn into.
//
// The renderer cannot infer it: one cell and one overview are both viewCount 1,
// and the two want opposite answers (the fitted 16:9..21:9 tile, or the whole
// surface). So the flag is the whole binding, and it has to agree with the
// `aspect` the view already carries — an overview measures the SURFACE, so it
// must land on the surface. Only the flag is reachable from here; the rect it
// picks is TtpRenderer's, which no ctest compiles.
//
// Every case is driven at surfaces OUTSIDE the aspect band on purpose. Inside
// it, the fitted rect IS the surface and the bug this pins was invisible — which
// is exactly why it survived: 1920x1080 is what every other fixture measures.
// ---------------------------------------------------------------------------
void testOverviewOwnsTheSurface(const GameTrack& track) {
  Game game(threePlayers(), track, nullptr);
  dressCars(game);

  struct Surface { uint32_t w, h; const char* what; };
  const Surface SURFACES[] = { { 1920, 1080, "16:9" },       // inside the band
                               { 1920, 1200, "16:10" },      // letterboxed
                               { 2560, 720, "ultrawide" },   // pillarboxed
                               { 1000, 1000, "square" } };

  const auto on = [](const Surface& s) {
    DisplayState d = freshState();
    d.width = s.w;
    d.height = s.h;
    d.roster = {P0, P1, P2};
    return d;
  };

  for (const Surface& s : SURFACES) {
    const float surfaceAspect = (float) s.w / (float) s.h;

    for (int mode : {TTP_CAM_STILL, TTP_CAM_ORBIT, TTP_CAM_BBOX, TTP_CAM_FREE}) {
      DisplayState d = on(s);  // …and no cells, so nothing owns a view
      d.camMode = mode;
      const TtpFrameInput* f = rt::buildFrame(d, &game, DT, caseAspect(d));
      const std::string what = std::string("mode ") + std::to_string(mode) + " on " + s.what;
      checkU(f->viewCount, 1, what + ": one overview view");
      check((f->flags & TTP_FRAME_OVERVIEW) != 0, what + ": flagged as an overview");
      checkF(ttp_frame_views(f)[0].aspect, surfaceAspect,
             what + ": …projected at the whole surface, which is the rect it lands in");
    }

    // Racing cells are the other answer, at every layout the game can produce.
    for (uint32_t n = 1; n <= 3; n++) {
      DisplayState d = on(s);
      d.cells.assign(d.roster.begin(), d.roster.begin() + n);
      const TtpFrameInput* f = rt::buildFrame(d, &game, DT, caseAspect(d));
      check((f->flags & TTP_FRAME_OVERVIEW) == 0,
            std::to_string(n) + " racing cells on " + s.what
                + " are cells, not an overview — they keep the fitted grid");
    }

    // The no-car fallback collapses to the overview, so it takes the flag with
    // it: the cells are set but the scene holding them has not built yet, and a
    // view drawn into a tile of a grid nobody is racing on is the same bug.
    {
      DisplayState d = on(s);
      d.roster = {P0, P1, GHOST};
      d.cells = {GHOST};
      const TtpFrameInput* f = rt::buildFrame(d, &game, DT, caseAspect(d));
      check((f->flags & TTP_FRAME_OVERVIEW) != 0,
            std::string("the no-car fallback on ") + s.what + " is an overview");
      checkF(ttp_frame_views(f)[0].aspect, surfaceAspect,
             std::string("…measured against the whole surface on ") + s.what);
    }

    // The two flags are independent BITS, not a mode: an overview carries
    // whatever the divider toggle says, so a shell reading either must mask.
    {
      DisplayState d = on(s);
      d.dividers = false;
      const TtpFrameInput* f = rt::buildFrame(d, &game, DT, caseAspect(d));
      check((f->flags & TTP_FRAME_OVERVIEW) != 0,
            std::string("?dividers=0 does not take the overview bit with it on ") + s.what);
    }
  }
}

}  // namespace

// nameTags over a hand-built three-cell frame: each cell tags every OTHER
// player's car in front of its camera (never the CPU's), by roster slot, over
// that car's OWN roof, fades them out by distance, and lists them far to near.
// Plain float projection, so it is checked to a tolerance.
void testNameTags() {
  const uint32_t nCars = 5, nViews = 3;
  std::vector<uint8_t> buf(sizeof(TtpFrameInput) + nCars * sizeof(TtpCarInput)
                           + nViews * sizeof(TtpViewInput));
  TtpFrameInput* f = (TtpFrameInput*) buf.data();
  f->version = TTP_FRAME_INPUT_VERSION;
  f->carCount = nCars;
  f->viewCount = nViews;
  TtpCarInput* cars = (TtpCarInput*) (f + 1);
  // A different roof per car, each car sunk by its own roof plus the gap, so
  // every tag lands on the horizon only if it is anchored over its OWN roof.
  const std::vector<float> roofs = { 0.45f, 0.325f, 0.85f, 0.375f, 0.45f };
  std::vector<ttp::rt::NameTagShape> shapes;
  for (const float r : roofs) shapes.push_back({ r, 0, 0, 0 });
  const std::vector<ttp::rt::NameTagSize> sizes(nCars, { 0.04f, 0.035f, 0.011f });
  auto sunk = [&](uint32_t i) { return -(roofs[i] + ttp::rt::NAME_TAG_ROOF_GAP); };
  // Slots 0-2 own the three cells, slot 3 is a CPU car with no cell, and slot 4
  // is a seat with no live car: zeroed, exactly as the frame builder leaves it.
  cars[0].pos = { 0, sunk(0), -2 };
  cars[1].pos = { 1, sunk(1), -4 };
  cars[2].pos = { 0, sunk(2), -28 };
  cars[3].pos = { -1, sunk(3), -12 };
  for (uint32_t i = 0; i < 4; i++) cars[i].up = { 0, 1, 0 };
  TtpViewInput* views = (TtpViewInput*) (cars + nCars);
  using ttp::rt::V3;
  ttp::rt::lookAtWorld(views[0].world, V3{ 0, 0, 0 }, V3{ 0, 0, -1 }, V3{ 0, 1, 0 });
  ttp::rt::lookAtWorld(views[1].world, V3{ 0, 0, -30 }, V3{ 0, 0, -31 }, V3{ 0, 1, 0 });
  ttp::rt::lookAtWorld(views[2].world, V3{ 0, 0, -10 }, V3{ 0, 0, -9 }, V3{ 0, 1, 0 });
  for (uint32_t i = 0; i < nViews; i++) {
    views[i].fov = 90;
    views[i].aspect = 1;
    views[i].nearZ = 0.1f;
    views[i].farZ = 600;
    views[i].car = (int32_t) i;
  }
  const float pictures[] = { 0, 0, 0.5f, 0.5f,   0.5f, 0, 0.5f, 0.5f,   0, 0.5f, 0.5f, 0.5f };
  auto near = [](float got, float want, const std::string& what) {
    check(std::fabs(got - want) < 1e-4f, what + ": got " + std::to_string(got)
                                         + ", want " + std::to_string(want));
  };
  // Past NAME_TAG_NEAR: the far leg, NEAR_SCALE down to FAR_SCALE.
  auto scaleAt = [](float dist) {
    const float k = (dist - ttp::rt::NAME_TAG_NEAR) / (ttp::rt::NAME_TAG_FAR - ttp::rt::NAME_TAG_NEAR);
    return ttp::rt::NAME_TAG_NEAR_SCALE - (ttp::rt::NAME_TAG_NEAR_SCALE - ttp::rt::NAME_TAG_FAR_SCALE) * k;
  };

  const ttp::rt::NameTagDeck noDeck;
  std::vector<ttp::rt::NameTagCover> cover;
  const std::vector<ttp::rt::NameTag> tags = ttp::rt::nameTags(*f, pictures, shapes.data(), sizes.data(), noDeck, cover);
  checkU((uint32_t) tags.size(), 4, "nameTags: the CPU car in cell 0's view gets no tag, cell 1 sees nobody");
  if (tags.size() != 4) return;
  // Cell 0, far to near: car 2 dead ahead in its fade band, then car 1. The CPU
  // car between them owns no cell, so it is nobody's tag.
  checkU(tags[0].cell, 0, "tag 0 cell");
  checkU(tags[0].target, 2, "tag 0 names the far car first");
  near(tags[0].x, 0.25f, "tag 0 x centred in cell 0");
  near(tags[0].y, 0.25f, "tag 0 y on the horizon");
  near(tags[0].alpha, (ttp::rt::NAME_TAG_FAR - 28) / (ttp::rt::NAME_TAG_FAR - ttp::rt::NAME_TAG_FADE),
       "tag 0 fades inside the band");
  near(tags[0].scale, scaleAt(28), "tag 0 scale");
  checkU(tags[1].target, 1, "tag 1 names the near car last, on top");
  near(tags[1].x, 0.3125f, "tag 1 x: a quarter right of centre");
  near(tags[1].alpha, 1, "tag 1 is fully up close");
  near(tags[1].scale, scaleAt(std::sqrt(17.0f)), "tag 1 scale");
  // Cell 2 faces +Z from z=-10: car 0 (8 away) before car 1 (~6).
  checkU(tags[2].cell, 2, "tag 2 cell");
  checkU(tags[2].target, 0, "tag 2 names car 0");
  near(tags[2].x, 0.25f, "tag 2 x in cell 2");
  near(tags[2].y, 0.75f, "tag 2 y in cell 2");
  checkU(tags[3].target, 1, "tag 3 names car 1");
  near(tags[3].x, 0.25f - 0.25f / 6, "tag 3 x mirrors: the camera faces +Z");

  // The near leg: full size at NAME_TAG_CLOSE and nearer, NEAR_SCALE at NAME_TAG_NEAR.
  auto cell0Car1 = [&](const std::vector<ttp::rt::NameTag>& tags) -> float {
    for (const auto& t : tags) if (t.cell == 0 && t.target == 1) return t.scale;
    return -1;
  };
  cars[1].pos = { 0, sunk(1), -1.2f };
  near(cell0Car1(ttp::rt::nameTags(*f, pictures, shapes.data(), sizes.data(), noDeck, cover)), 1, "a rival within NAME_TAG_CLOSE is full size");
  cars[1].pos = { 0, sunk(1), -ttp::rt::NAME_TAG_NEAR };
  near(cell0Car1(ttp::rt::nameTags(*f, pictures, shapes.data(), sizes.data(), noDeck, cover)), ttp::rt::NAME_TAG_NEAR_SCALE,
       "a rival at NAME_TAG_NEAR is NEAR_SCALE");

  // A car dropping back past the camera's right side: its middle is out of the
  // cell, its nose still in it, and the tag stands over the part in view.
  cars[1].forward = { 0, 0, -1 };
  cars[1].pos = { 0.6f, sunk(1), -0.55f };
  auto cell0Tag = [&]() -> ttp::rt::NameTag {
    for (const auto& t : ttp::rt::nameTags(*f, pictures, shapes.data(), sizes.data(), noDeck, cover))
      if (t.cell == 0 && t.target == 1) return t;
    return { -1, -1, 0, 0, 0, 0 };
  };
  check(cell0Tag().cell == -1, "arm check: a car with no length loses its tag with its middle");
  shapes[1].bodyHalfL = 0.4f;
  const ttp::rt::NameTag nose = cell0Tag();
  check(nose.cell == 0, "a car half out of the cell keeps its tag");
  const float room = 0.04f * (0.5f - ttp::rt::NAME_TAG_SHIFT_LIMIT)
                     + 0.046f * (ttp::rt::NAME_TAG_SKEW_SIDE + ttp::rt::NAME_TAG_EDGE_FADE);
  near(nose.x, 0.5f - room, "...with just the room its sticker needs beside the edge");
  // Turned across the view, the end still in the cell is the one behind.
  cars[1].forward = { 0.96f, 0, -0.28f };
  check(cell0Tag().cell == 0, "a car leaving sideways keeps its tag on the end in view");
  // ...and it is the car as drawn that counts, spun about its up.
  cars[1].forward = { 1, 0, 0 };
  cars[1].spin = (float) M_PI / 2;
  near(cell0Tag().x, nose.x, "a spun car's tag follows the nose as drawn");
  cars[1].spin = 0;
  cars[1].forward = { 0, 0, -1 };
  cars[1].pos.z = 0.5f;
  check(cell0Tag().cell == -1, "a car wholly behind the camera has none");
  shapes[1].bodyHalfL = 0;
  cars[1].pos = { 1, sunk(1), -4 };

  f->flags = TTP_FRAME_OVERVIEW;
  check(ttp::rt::nameTags(*f, pictures, shapes.data(), sizes.data(), noDeck, cover).empty(), "nameTags: an overview tags nobody");
  f->flags = 0;

  // A solo race: one cell, the CPU field in plain view of it, and no tags.
  f->viewCount = 1;
  cover.clear();
  check(ttp::rt::nameTags(*f, pictures, shapes.data(), sizes.data(), noDeck, cover).empty(), "nameTags: a solo race tags nobody");
}

// Cover: a cell whose camera looks down -Z past its own car at a rival player 8
// units out (the rival's own cell only makes it a player; nothing inspects it),
// with a monster truck placed: squarely between (the tag fades and goes),
// ghosted in front of the cell's own car (see-through, the tag stays), across
// the share thresholds and their hysteresis band, and clear of the sticker (the
// tag stays); then an ordinary car squarely between, which never hides a tag,
// and the cell's own car as a truck, which does; then the cover fade and the
// road deck.
void testNameTagCover() {
  const uint32_t nCars = 3;
  std::vector<uint8_t> buf(sizeof(TtpFrameInput) + nCars * sizeof(TtpCarInput) + 2 * sizeof(TtpViewInput));
  TtpFrameInput* f = (TtpFrameInput*) buf.data();
  f->version = TTP_FRAME_INPUT_VERSION;
  f->carCount = nCars;
  f->viewCount = 2;
  TtpCarInput* cars = (TtpCarInput*) (f + 1);
  for (uint32_t i = 0; i < nCars; i++) { cars[i].up = { 0, 1, 0 }; cars[i].forward = { 0, 0, -1 }; }
  cars[0].pos = { 0, 0, -1.15f };           // the cell's own car
  cars[1].pos = { 0, 0, -8 };               // the rival
  cars[2].monster = 1;                      // the truck, placed per arm
  TtpViewInput* v = (TtpViewInput*) (cars + nCars);
  using ttp::rt::V3;
  ttp::rt::lookAtWorld(v->world, V3{ 0, 0.64f, 0 }, V3{ 0, 0.3f, -1 }, V3{ 0, 1, 0 });
  v->fov = 90;
  v->aspect = 1;
  v->nearZ = 0.1f;
  v->farZ = 600;
  v->car = 0;
  v[1] = v[0];
  v[1].car = 1;
  const float pictures[] = { 0, 0, 1, 1,   0, 0, 1, 1 };
  // Cell 0's tag for the rival.
  auto rival = [&](const std::vector<ttp::rt::NameTag>& tags) -> const ttp::rt::NameTag* {
    for (const auto& t : tags) if (t.cell == 0 && t.target == 1) return &t;
    return nullptr;
  };
  const ttp::rt::NameTagDeck noDeck;
  // The trucks stand 0.8 tall, a 0.26 x 0.44 body on a seat at 0.3675; the
  // rival's roof is 0.45. Its sticker is a short name at the authored size on
  // this square surface.
  const ttp::rt::NameTagShape truck{ 0.8f, 0.3675f, 0.26f, 0.44f };
  const std::vector<ttp::rt::NameTagShape> shapes = { truck, { 0.45f, 0, 0, 0 }, truck };
  const std::vector<ttp::rt::NameTagSize> sizes(nCars, { 0.08f, 0.035f, 0.011f });

  f->dt = 1;  // long enough to finish any fade in one frame
  std::vector<ttp::rt::NameTagCover> cover;
  cars[2].pos = { 0, 0, -5 };
  check(!rival(ttp::rt::nameTags(*f, pictures, shapes.data(), sizes.data(), noDeck, cover)), "a truck squarely in front hides the rival's tag");
  cover.clear();
  cars[2].pos = { 0, 0, -0.6f };
  check(ttp_monster_ghosted(cars[2].pos, TtpVec3{ 0, 0.64f, 0 }, &cars[0]),
        "arm check: the truck in front of the own car is one the renderer ghosts");
  for (const float side : { 0.45f, -0.45f }) {
    cars[2].pos.x = side;
    check(!ttp_monster_ghosted(cars[2].pos, TtpVec3{ 0, 0.64f, 0 }, &cars[0]),
          "…but not 0.45 to either side of the car, which leaves the car in view");
  }
  cars[2].pos.x = 0;
  check(rival(ttp::rt::nameTags(*f, pictures, shapes.data(), sizes.data(), noDeck, cover)) != nullptr, "a ghosted truck is see-through");
  cover.clear();
  // What decides is the SHARE covered. Sliding the truck right, off the
  // sticker: over most of it (x 0.3), the tag goes; over a corner only (x 0.5),
  // it stays; at x 0.4 the share sits between SHOW_AT and HIDE_AT, so the tag
  // keeps whichever state it was in.
  cars[2].pos = { 0.3f, 0, -5 };
  check(!rival(ttp::rt::nameTags(*f, pictures, shapes.data(), sizes.data(), noDeck, cover)), "a truck over most of the sticker hides the tag");
  cover.clear();
  cars[2].pos = { 0.5f, 0, -5 };
  check(rival(ttp::rt::nameTags(*f, pictures, shapes.data(), sizes.data(), noDeck, cover)) != nullptr, "a truck over a corner keeps the tag");
  cover.clear();
  cars[2].pos = { 0.4f, 0, -5 };
  check(rival(ttp::rt::nameTags(*f, pictures, shapes.data(), sizes.data(), noDeck, cover)) != nullptr, "in the band, a shown tag stays shown");
  cover.clear();
  cars[2].pos = { 0, 0, -5 };
  ttp::rt::nameTags(*f, pictures, shapes.data(), sizes.data(), noDeck, cover);
  cars[2].pos = { 0.4f, 0, -5 };
  check(!rival(ttp::rt::nameTags(*f, pictures, shapes.data(), sizes.data(), noDeck, cover)), "in the band, a hidden tag stays hidden");
  cars[2].pos = { 0.5f, 0, -5 };
  check(rival(ttp::rt::nameTags(*f, pictures, shapes.data(), sizes.data(), noDeck, cover)) != nullptr, "below SHOW_AT, a hidden tag comes back");
  cover.clear();
  // A truck is its chassis up to the seat and its car's narrower body above,
  // not one box the chassis's width all the way up: at x 0.35 the body clears
  // enough of the sticker to keep it, where a chassis-wide body would not.
  cars[2].pos = { 0.35f, 0, -5 };
  check(rival(ttp::rt::nameTags(*f, pictures, shapes.data(), sizes.data(), noDeck, cover)) != nullptr, "the narrower body keeps the tag");
  cover.clear();
  std::vector<ttp::rt::NameTagShape> boxy = shapes;
  boxy[2].bodyHalfW = ttp::rt::NAME_TAG_MONSTER_HALF_W;
  check(!rival(ttp::rt::nameTags(*f, pictures, boxy.data(), sizes.data(), noDeck, cover)), "arm check: a chassis-wide body hides it");
  cover.clear();
  // The sticker's own width decides too: the same truck (x 0.4) that a short
  // name's sticker shows past covers more than HIDE_AT of a long name's.
  cars[2].pos = { 0.4f, 0, -5 };
  check(rival(ttp::rt::nameTags(*f, pictures, shapes.data(), sizes.data(), noDeck, cover)) != nullptr, "arm check: the short name stays");
  cover.clear();
  std::vector<ttp::rt::NameTagSize> wide = sizes;
  wide[1].w = 0.2f;
  check(!rival(ttp::rt::nameTags(*f, pictures, shapes.data(), wide.data(), noDeck, cover)), "a long name's sticker hides where a short one's stays");
  cover.clear();
  cars[2].pos = { 1.2f, 0, -5 };
  check(rival(ttp::rt::nameTags(*f, pictures, shapes.data(), sizes.data(), noDeck, cover)) != nullptr, "a truck clear of the whole sticker keeps it");
  cover.clear();
  cars[2].pos = { 0, 0, -5 };
  cars[2].monster = 0;
  check(rival(ttp::rt::nameTags(*f, pictures, shapes.data(), sizes.data(), noDeck, cover)) != nullptr,
        "an ordinary car squarely in front never hides a tag");
  cars[2].monster = 1;
  // The cell's own car as the truck: the chase camera rides below its roof, so
  // it stands in the tag's line like any other truck. One the camera is INSIDE
  // shows it no faces and hides nothing.
  cover.clear();
  cars[2].pos = { 4, 0, -5 };
  cars[0].monster = 1;
  check(!rival(ttp::rt::nameTags(*f, pictures, shapes.data(), sizes.data(), noDeck, cover)), "the cell's own truck hides a tag behind it");
  cover.clear();
  cars[0].pos = { 0, 0, -0.2f };
  check(rival(ttp::rt::nameTags(*f, pictures, shapes.data(), sizes.data(), noDeck, cover)) != nullptr, "a truck around the camera hides nothing");
  cars[0].pos = { 0, 0, -1.15f };
  cars[0].monster = 0;

  // The fade: a quarter of NAME_TAG_COVER_FADE behind the truck is a quarter gone.
  cover.clear();
  cars[2].pos = { 0, 0, -5 };
  f->dt = ttp::rt::NAME_TAG_COVER_FADE * 0.25f;
  const std::vector<ttp::rt::NameTag> tags = ttp::rt::nameTags(*f, pictures, shapes.data(), sizes.data(), noDeck, cover);
  const ttp::rt::NameTag* t = rival(tags);
  check(t && std::fabs(t->alpha - 0.75f) < 1e-4f, "the covered tag fades rather than popping");

  // The deck: a bridge 4 wide at y=3 running along X over z=-8, and the rival on
  // the road under it. Seen from above and behind the bridge, the deck hides it;
  // from the lower road, the ray runs under the bridge and the tag stays.
  std::vector<ttp::OutSample> bridge(9);
  for (int i = 0; i < 9; i++) {
    bridge[i].pos = ttp::Vec3(-8 + 2 * i, 3, -8);
    bridge[i].lateral = ttp::Vec3(0, 0, 1);
    bridge[i].up = ttp::Vec3(0, 1, 0);
    bridge[i].width = 4;
  }
  const ttp::rt::NameTagDeck deck = ttp::rt::nameTagDeck(bridge, false);
  checkU((uint32_t) deck.chunks.size(), 1, "nameTagDeck: 8 pieces are one chunk");
  cars[2].pos = { 20, 0, 20 };  // the truck out of the way
  f->dt = 1;
  cover.clear();
  check(rival(ttp::rt::nameTags(*f, pictures, shapes.data(), sizes.data(), deck, cover)) != nullptr,
        "a rival under a bridge keeps its tag, seen from the road below");
  ttp::rt::lookAtWorld(v->world, V3{ 0, 8, -4 }, V3{ 0, 0, -8 }, V3{ 0, 1, 0 });
  cover.clear();
  check(rival(ttp::rt::nameTags(*f, pictures, shapes.data(), sizes.data(), noDeck, cover)) != nullptr,
        "arm check: from above, with no deck, the rival is tagged");
  cover.clear();
  check(!rival(ttp::rt::nameTags(*f, pictures, shapes.data(), sizes.data(), deck, cover)), "the bridge deck hides a rival under it");
}

// The sticker laid out inside its cell: a 2x2 split of a 16:9 surface with the
// TV safe margin, one sticker a tenth of the surface wide.
void testNameTagPlacement() {
  const float aspect = 9.0f / 16.0f, inset = 0.025f;
  float cells[4 * 8];
  for (int i = 0; i < 4; i++) {
    float* c = cells + 8 * i;
    c[0] = (i % 2) * 0.5f;
    c[1] = (i / 2) * 0.5f;
    c[2] = c[3] = 0.5f;
    c[4] = c[0] + inset;
    c[5] = c[1] + inset;
    c[6] = c[7] = 0.5f - 2 * inset;
  }
  const float w = 0.1f;
  const std::vector<rt::NameTagSize> sizes(2, { w, 0.04f, 0.01f });
  const float hang = 0.05f * aspect * rt::NAME_TAG_SKEW_SIDE;  // a side's skew, of the width
  const auto tag = [](int cell, int target, float x, float y) {
    return rt::NameTag{ cell, target, x, y, 1, 1 };
  };
  const auto place = [&](const std::vector<rt::NameTag>& tags) {
    return rt::placeNameTagBadges(tags, cells, sizes, aspect);
  };
  const auto near = [](float got, float want, const std::string& what) {
    check(std::fabs(got - want) < 1e-5f, what + ": got " + std::to_string(got) + ", want " + std::to_string(want));
  };

  auto one = place({ tag(0, 0, 0.3f, 0.35f) });
  check(one.size() == 1 && one[0].shift == 0 && one[0].alpha == 1, "a tag in the open stays as it was");

  // The corner instruments draw over a tag; it never moves or hides for them.
  one = place({ tag(0, 0, 0.12f, 0.2f) });
  check(one.size() == 1 && one[0].shift == 0 && one[0].alpha == 1, "a tag under the item slot stays over its car");

  // The bottom edge fades it too.
  one = place({ tag(0, 0, 0.3f, 0.5f - 0.0125f) });
  check(one.size() == 1, "a tag near the cell's bottom is drawn");
  if (one.size() == 1) near(one[0].alpha, 0.0125f / (0.05f * rt::NAME_TAG_EDGE_FADE), "...and fading");

  // At the cell's own top it fades out rather than running into the cell above.
  const float h = 0.05f * aspect;
  one = place({ tag(2, 0, 0.25f, 0.5f + 0.05f + 0.0125f) });
  check(one.size() == 1, "a tag near the cell's top is drawn");
  if (one.size() == 1) near(one[0].alpha, 2 * 0.0125f * aspect / h, "...and fading");
  check(place({ tag(2, 0, 0.25f, 0.5f + 0.04f) }).empty(), "past the cell's top it is gone");

  // Against the right edge the sticker slides in, up to its limit, and the tag
  // is fading by then; past it the tag is gone before its pointer is.
  const float reach = w / 2 + hang, limit = w * rt::NAME_TAG_SHIFT_LIMIT;
  one = place({ tag(0, 0, 0.5f - reach + 0.01f, 0.35f) });
  check(one.size() == 1, "a tag near the edge is drawn");
  if (one.size() == 1) near(one[0].shift, -0.01f, "...slid in by what hung over");
  one = place({ tag(0, 0, 0.5f - reach + limit - 0.005f, 0.35f) });
  check(one.size() == 1, "a tag at the end of its slide is drawn");
  if (one.size() == 1) {
    near(one[0].shift, 0.005f - limit, "...slid almost as far as it may");
    near(one[0].alpha, 2 * 0.005f / (0.05f * aspect), "...and fading");
  }
  check(place({ tag(0, 0, 0.5f - reach + limit + 0.001f, 0.35f) }).empty(), "past the slide the tag is gone");

  // Two abreast in one cell share the overlap; in two cells they never meet.
  auto pair = place({ tag(0, 0, 0.28f, 0.35f), tag(0, 1, 0.34f, 0.35f) });
  check(pair.size() == 2, "both tags of a pair are drawn");
  if (pair.size() == 2) {
    const float over = w + 0.05f * aspect * rt::NAME_TAG_SKEW_PAIR - 0.06f;
    near(pair[0].shift, -over / 2, "the left one gives way to the left");
    near(pair[1].shift, over / 2, "...and the right one to the right");
  }
  pair = place({ tag(0, 0, 0.44f, 0.35f), tag(1, 1, 0.56f, 0.35f) });
  check(pair.size() == 2 && pair[0].shift == 0 && pair[1].shift == 0, "tags of two cells do not push");
}

// The lobby's window (ttp_stage_rect_px).
void testStageRect() {
  const auto is = [](TtpCellRect r, uint32_t x, uint32_t y, uint32_t w, uint32_t h, const std::string& what) {
    check(r.x == x && r.y == y && r.w == w && r.h == h,
          what + ": got " + std::to_string(r.x) + "," + std::to_string(r.y) + " "
              + std::to_string(r.w) + "x" + std::to_string(r.h));
  };
  is(ttp_stage_rect_px(1920, 1080, 0, 0, 1, 1), 0, 0, 1920, 1080, "the default stage is the surface");
  is(ttp_stage_rect_px(1920, 1080, 0.24f, 0, 0.76f, 0.76f), 460, 0, 1460, 821, "the window rounds outward");
  is(ttp_stage_rect_px(1000, 500, 0.1f, 0.2f, 0.5f, 0.5f), 100, 100, 500, 250, "whole pixels stay put");
  is(ttp_stage_rect_px(1920, 1080, 0.1f, 0, 0.5f, 0.6f), 0, 0, 1920, 1080, "w != h is ignored");
  is(ttp_stage_rect_px(1920, 1080, 0.5f, 0, 0.76f, 0.76f), 0, 0, 1920, 1080, "a window off the surface is ignored");
  is(ttp_stage_rect_px(1920, 1080, 1.0006f, 0, 0.0002f, 0.0002f), 0, 0, 1920, 1080,
     "an origin just past the right edge cannot wrap the unsigned width");
  is(ttp_stage_rect_px(1920, 1080, 0, 0, 1e-7f, 1e-7f), 0, 0, 1920, 1080,
     "a window rounding down to zero cannot produce an empty render target");
  is(ttp_stage_rect_px(1920, 1080, 0, 0, 0, 0), 0, 0, 1920, 1080, "an empty window is ignored");
  is(ttp_stage_rect_px(1920, 1080, NAN, 0, NAN, NAN), 0, 0, 1920, 1080, "a NaN window is ignored");
  // Every buffer size the render scale hands over keeps the surface's shape to
  // the pixel the rounding costs, and stays on the surface.
  for (uint32_t h = 360; h <= 2160; h += 36) {
    const uint32_t w = h * 16 / 9;
    const TtpCellRect r = ttp_stage_rect_px(w, h, 0.24f, 0, 0.76f, 0.76f);
    check(r.x + r.w == w && r.y == 0 && r.y + r.h <= h, "the window's outer edges sit on the surface's at " + std::to_string(h));
    check(std::fabs((float) r.h * w / h - (float) r.w) <= 2.0f, "the window keeps the surface's shape at " + std::to_string(h));
  }
}

// The drift's hop: one parabola off the deck that peaks halfway and is back
// down after DRIFT_HOP_TIME.
void testDriftHop() {
  check(rt::driftHop(0) == 0, "the hop starts on the deck");
  checkF(rt::driftHop(rt::DRIFT_HOP_TIME / 2), rt::DRIFT_HOP_HEIGHT, "the hop peaks at its height halfway");
  check(rt::driftHop(rt::DRIFT_HOP_TIME / 4) < rt::DRIFT_HOP_HEIGHT, "…and rises toward it");
  check(rt::driftHop(rt::DRIFT_HOP_TIME) == 0 && rt::driftHop(1) == 0, "the hop is back on the deck after its time");
}

int main() {
  BuiltRaceTrack bt;
  std::string err;
  if (!build_race_track_by_id("tidepool", 3, 42u, bt, err)) {
    std::fprintf(stderr, "FAIL build tidepool: %s\n", err.c_str());
    return 2;
  }

  testCameraDefault();
  testParseIds();
  testParseRoster();
  testPlanReroster();
  testCameraMath();
  testAtRest();
  testDriftHop();
  testCarsAndRoster(bt.game);
  testDriftTint(bt.game);
  testHold(bt.game);
  testFilmsScenery(bt.game);
  testHeldChaseCam(bt.game);
  testShotHoldChaseCam(bt.game);
  testChaseFrameRate();
  testOverviewViews(bt.game);
  testFollowView(bt.game);
  testCoverageShots();
  testCoverageHoldsThroughALoop();
  testFollowOnLoopings();
  testCoverageView(bt.game);
  testLensPlan(bt.game);
  testRaceViews(bt.game);
  testSplitLensIsLayoutInvariant(bt.game);
  testCellLook(bt.game);
  testCarPose(bt.game);
  testOverviewOwnsTheSurface(bt.game);
  testCellHud(bt.game);
  testHud(bt.game);
  testProps(bt);
  testDetonations(bt.game);
  testShowcaseExhibits(bt.game);
  testNameTags();
  testNameTagCover();
  testNameTagPlacement();
  testStageRect();

  std::printf("frame builder check: %d assertions, %d failures\n", checks, failures);
  return failures == 0 ? 0 : 1;
}
