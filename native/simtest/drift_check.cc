// Drift check — the slide behind Game::update's DRIFT_* block.
//
// A player's tap with a steer at speed slides, easing off the steer or a held
// brake ends it, the look rises in and fades out, the slide turns tighter and
// holds more speed than plain steering and more the better the car handles, a
// held brake is a plain brake, and a bot slides by its own held-brake rule, as
// often as its skill, on real bends only. Assertions rather than a corpus, like hazard_check.

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <string>
#include <vector>

#include "ttp/ai_driver.h"
#include "ttp/dmath.h"
#include "ttp/game.h"
#include "ttp/race_track.h"

using namespace ttp;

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

const double DT = 1000.0 / 60.0;
// Frames a steer held at `lean` takes to end a player's slide (the steer debt).
int endFrames(double lean) { return (int) std::ceil(DRIFT_END_DEBT / (DRIFT_HOLD_LEAN - lean) * 60); }
// ...centred, the grace a tap and a steer can come in either order within.
const int graceFrames = endFrames(0);

// One car alone at the start of tidepool, at racing speed (a gentle bend: s 48 on is straight).
struct Rig {
  BuiltRaceTrack bt;
  std::unique_ptr<Game> game;
  Car* car = nullptr;

  explicit Rig(bool bot, double turn = 1) {
    std::string err;
    if (!build_race_track_by_id("tidepool", 3, 42u, bt, err)) {
      std::fprintf(stderr, "FAIL build tidepool: %s\n", err.c_str());
      std::exit(2);
    }
    bt.game.pads.clear();   // a boost would hide what the slide holds
    Stats st; st.turn = turn;
    game = std::make_unique<Game>(std::vector<PlayerDesc>{PlayerDesc{Id::Num(0), turn != 1, st, bot}},
                                  bt.game);
    car = game->cars()[0].get();
    car->totalS = 30.0;
    car->lat = 0.0;
    car->heading = 0.0;
    car->v = car->vmax * 0.9;
  }

  // One frame with a DRIFT tap (the phone's counter moving) at steer `s`.
  void tap(double s) {
    Input in;
    in.hasS = true; in.s = s;
    in.hasB = true; in.b = 0;
    in.hasD = true; in.d = ++taps;
    game->processInput(Id::Num(0), in);
    game->update(DT);
  }
  int taps = 0;

  // Hold one input for `frames` frames.
  void drive(double s, double b, int frames) {
    Input in;
    in.hasS = true; in.s = s;
    in.hasB = true; in.b = b;
    for (int i = 0; i < frames; i++) {
      game->processInput(Id::Num(0), in);
      game->update(DT);
    }
  }
};

// How far the car has turned toward a positive-steer corner since `h0`.
double turned(const Car& c, double h0) { return STEER_SIGN * (c.heading - h0); }

// …and in WORLD yaw since forward `f0`: `heading` is against the track's
// tangent, which turns under the car and swamps a short window.
double yawed(const Car& c, const Vec3& f0) {
  const Pose& p = c.pose;
  return STEER_SIGN * std::atan2(f0.clone().cross(p.forward).dot(p.up), f0.dot(p.forward));
}

// The road's turn from 1.5 u behind `s` to 6.5 u ahead, the window a bot
// reads a bend over (ai_driver.cc).
// The same maths as the bot's (vendored atan2, clamped dot), so a bend at the
// cutoff reads the same on every leg.
double roadBend(Centerline& road, double s) {
  const Frame a = road.sampleAt(s - 1.5), b = road.sampleAt(s + 6.5);
  return dmath::atan2(a.tangent.clone().cross(b.tangent).dot(a.up),
                      std::max(-1.0, std::min(1.0, a.tangent.dot(b.tangent))));
}

}  // namespace

int main() {
  // A tap with a steer at speed slides toward the steer, and the slide runs
  // on with nothing held; steering hard alone, a held brake or a slow car's tap
  // does not, and a tap that cannot slide is spent. A tap with the steer
  // centred slides too, and holds only if a steer past the end lean follows
  // inside the grace: the tap and the steer come in either order.
  {
    Rig hard(false), noTap(false), held(false), light(false), slow(false), late(false);
    hard.tap(1);
    hard.drive(1, 0, 20);
    check(hard.car->drifting, "a tap with a steer at speed slides, and runs on with nothing held");
    check(hard.car->driftMix == 1, "the slide is fully in after its rise");
    check(STEER_SIGN * hard.car->slip > 0, "the drawn body slips into the corner");
    noTap.drive(1, 0, 20);
    check(!noTap.car->drifting && noTap.car->slip == 0, "steering hard without a tap does not slide, nor swing the body");
    held.drive(1, 1, 20);
    check(!held.car->drifting && held.car->v < held.car->vmax * 0.8, "a held brake with a hard steer brakes");
    light.tap(0);
    check(light.car->drifting, "a tap with the steer centred slides");
    light.drive(0, 0, graceFrames + 1);
    check(!light.car->drifting, "…and ends after the grace if no steer follows");
    late.tap(0);
    late.drive(0, 0, graceFrames - 2);
    late.drive(DRIFT_HOLD_LEAN, 0, 30);
    check(late.car->drifting, "a steer past the end lean inside the grace holds it: tap, then steer");
    slow.car->v = slow.car->vmax * 0.3;
    slow.tap(1);
    check(!slow.car->drifting, "a slow car's tap does not slide");
    slow.car->v = slow.car->vmax * 0.9;
    slow.drive(1, 0, 1);
    check(!slow.car->drifting, "…nor is the tap kept for later");
  }

  // It rises in over a few frames (the hop), ends the moment a brake is held,
  // holds through an eased steer, and the look fades out over the release.
  {
    Rig r(false), back(false);
    r.tap(1);
    check(r.car->drifting && r.car->driftMix > 0 && r.car->driftMix < 0.25, "the slide rises in rather than snapping on");
    r.drive(1, 0, 20);
    r.drive(1, 1, 1);
    check(!r.car->drifting, "a held brake ends the slide at once");
    check(r.car->driftMix > 0.9, "…but the look fades out rather than snapping off");
    const int releaseFrames = (int) std::ceil(DRIFT_RELEASE_T * 60);
    r.drive(0, 0, releaseFrames + 1);
    check(r.car->driftMix == 0, "the release ends in plain driving");
    back.tap(1);
    back.drive(1, 0, 10);
    back.drive(0.3, 0, 5);
    check(back.car->drifting, "easing off the steer keeps the slide");
  }

  // Straightening up ends the slide once it has stayed straight for the
  // grace; a steer back past DRIFT_START does not slide again until a fresh
  // tap.
  {
    Rig r(false);
    r.tap(1);
    r.drive(1, 0, 19);
    r.drive(0, 0, graceFrames - 1);
    r.drive(1, 0, 1);
    check(r.car->drifting, "a dip under the end shorter than the grace keeps the slide");
    r.drive(0, 0, graceFrames - 1);
    check(r.car->drifting, "…and each dip gets a fresh grace");
    r.drive(0, 0, 2);
    check(!r.car->drifting, "straightening up for the grace ends the slide");
    r.drive(1, 0, 5);
    check(!r.car->drifting, "steering hard again does not slide without a tap");
    r.tap(1);
    check(r.car->drifting, "a fresh tap slides again");
  }

  // A small lean ends it too, the later the more the steer: the debt builds by
  // how far under DRIFT_HOLD_LEAN the steer sits, and a lean at it holds.
  {
    Rig small(false), bigger(false), at(false);
    for (Rig* r : { &small, &bigger, &at }) { r->tap(1); r->drive(1, 0, 19); }
    small.drive(0.1, 0, endFrames(0.1) - 1);
    bigger.drive(0.25, 0, endFrames(0.1) - 1);
    check(small.car->drifting, "a small lean keeps the slide a while");
    small.drive(0.1, 0, 1);
    check(!small.car->drifting, "...then ends it");
    check(bigger.car->drifting, "a bigger lean keeps it longer");
    bigger.drive(0.25, 0, endFrames(0.25) - endFrames(0.1) + 1);
    check(!bigger.car->drifting, "...but ends it too");
    at.drive(DRIFT_HOLD_LEAN, 0, 120);
    check(at.car->drifting, "a lean at DRIFT_HOLD_LEAN holds the slide");
  }

  // A bot's car slides by its own rule: its held brake past AI_SLIDE_START,
  // ended by letting go or at once by a straightened steer, after which the
  // brake still held brakes. A tap means nothing to it.
  {
    Rig r(true), light(true), tapped(true);
    r.drive(1, 1, 20);
    check(r.car->drifting, "a bot's held brake with a hard steer slides");
    r.drive(1, 0, 1);
    check(!r.car->drifting, "letting go ends a bot's slide at once");
    r.drive(1, 1, 20);
    r.drive(0, 1, 1);
    check(!r.car->drifting, "a bot's straightened steer ends its slide at once");
    const double v0 = r.car->v;
    r.drive(0, 1, 20);
    check(r.car->v < v0 - 1, "…and its brake still held brakes");
    r.car->v = r.car->vmax * 0.9;
    r.drive(1, 1, 5);
    check(!r.car->drifting, "steering hard again on the same press does not slide");
    r.drive(1, 0, 1);
    r.drive(1, 1, 1);
    check(r.car->drifting, "a fresh press slides again");
    light.drive(0.4, 1, 20);
    check(!light.car->drifting, "a bot's brake under AI_SLIDE_START is a plain brake");
    tapped.tap(1);
    tapped.drive(1, 0, 5);
    check(!tapped.car->drifting, "a bot's car ignores a tap");
  }

  // A bot slides corners on its own inputs, by its skill: the full bot brakes
  // into a slide at every hard steer it can slide on a bend that turns its way
  // (AI_DRIFT_BEND), the Beach bot (skill 0) keeps its plain corner braking there. No bot holds a slide's brake while too
  // slow to start one (that brake would be a plain one).
  {
    BuiltRaceTrack bt; std::string err;
    if (!build_race_track_by_id("drift", 1, 42u, bt, err)) { std::fprintf(stderr, "FAIL build drift: %s\n", err.c_str()); std::exit(2); }
    int slid = 0, loose[2] = {0, 0};
    bool slowBrake = false;
    for (int k = 0; k < 2; k++) {
      Game g(std::vector<PlayerDesc>{PlayerDesc{Id::Num(0), false, Stats{}, true}}, bt.game);
      AiController ai(1.0, LOOKAHEAD, STEER_GAIN, 0, 1, k == 0 ? 0.0 : 1.0);
      Car& c = *g.cars()[0];
      for (int f = 0; f < 60 * 30; f++) {
        Input m = ai.drive(c, *g.centerline(), g);
        const bool canSlide = c.drifting || canStartSlide(c);
        const double bend = roadBend(*g.centerline(), c.totalS);
        const bool onBend = std::fabs(bend) >= AI_DRIFT_BEND && bend * m.s < 0;
        if (m.b == 1 && !canSlide && std::fabs(m.s) >= AI_SLIDE_START && k == 1) slowBrake = true;
        loose[k] += canSlide && !c.drifting && onBend && std::fabs(m.s) >= AI_SLIDE_START && m.b < 1;
        g.processInput(Id::Num(0), m);
        g.update(DT);
        if (k == 1) slid += c.drifting;
      }
    }
    check(slid > 60, "the full bot slides corners on its own inputs");
    check(loose[1] == 0, "the full bot brakes into a slide at every hard steer it can slide on a bend");
    check(loose[0] > 0, "the Beach bot keeps its plain corner braking there");
    check(!slowBrake, "a bot never holds a slide's brake too slow to slide");
  }

  // A slide at lock holds more speed than plain lock steering, and a better
  // handler holds more of it. Each frame puts the car back mid-road at the
  // same heading so the curb never joins in.
  {
    auto lockSpeed = [](double turn, bool slide) {
      Rig r(false, turn);
      if (slide) r.tap(1);
      for (int i = 0; i < 90; i++) { r.car->lat = 0; r.car->heading = 0; r.drive(1, 0, 1); }
      return r.car->v / r.car->vmax;
    };
    const double goodSlide = lockSpeed(1.24, true), goodPlain = lockSpeed(1.24, false);
    const double poorSlide = lockSpeed(0.88, true), poorPlain = lockSpeed(0.88, false);
    check(poorSlide > poorPlain, "a slide holds more speed than plain lock steering");
    check(goodSlide - goodPlain > 2 * (poorSlide - poorPlain), "a better handler's slide holds far more of it");
  }

  // slideGain (cosmetic: the look scales by it) is what the slide saves: all of
  // lock's scrub for the best handler at lock, less on a lighter lean, well
  // under half of it for a poor handler.
  {
    auto gainAt = [](double turn, double s) {
      Rig r(false, turn);
      r.tap(s);
      for (int i = 0; i < 30; i++) { r.car->lat = 0; r.car->heading = 0; r.drive(s, 0, 1); }
      return r.car->slideGain;
    };
    const double goodLock = gainAt(1.24, 1), goodHalf = gainAt(1.24, 0.6), poorLock = gainAt(0.88, 1);
    check(std::fabs(goodLock - 1) < 1e-9, "the best handler at lock saves all of lock's scrub");
    check(goodHalf > 0 && goodHalf < 0.5 * goodLock, "a lighter lean saves much less");
    check(poorLock > 0 && poorLock < 0.5 * goodLock, "a poor handler's slide saves well under half");
  }

  // A slide turns tighter than plain steering at the same lean: a player's at
  // lock, a bot's by its brake, which costs no speed.
  {
    Rig slide(false), plain(false), botSlide(true), botPlain(true);
    for (Rig* r : { &slide, &plain, &botSlide, &botPlain }) {
      r->car->totalS = 48; r->car->lat = -2.0; r->drive(1, 0, 4);
    }
    const double hs = slide.car->heading, hp = plain.car->heading;
    const double hbs = botSlide.car->heading, hbp = botPlain.car->heading;
    slide.tap(1);
    slide.drive(1, 0, 9);
    plain.drive(1, 0, 10);
    botSlide.drive(1, 1, 10);
    botPlain.drive(1, 0, 10);
    check(slide.car->drifting && botSlide.car->drifting, "(the tighter-slide test is sliding)");
    check(turned(*slide.car, hs) > turned(*plain.car, hp) * 1.1, "a slide at lock turns tighter");
    check(turned(*botSlide.car, hbs) > turned(*botPlain.car, hbp) * 1.1, "a bot's braked slide turns tighter");
    // At full lock the billed scrub is capped, so a bot's half and full brake
    // turn differently and hold the same speed; each frame puts the car back
    // mid-road so the curb never joins in.
    Rig full(true), half(true);
    for (Rig* r : { &full, &half }) {
      const double b = r == &full ? 1 : 0.5;
      for (int i = 0; i < 90; i++) { r->car->lat = 0; r->car->heading = 0; r->drive(1, b, 1); }
    }
    check(full.car->drifting && half.car->drifting, "(the slide-brake cost test slides)");
    check(full.car->v == half.car->v, "a bot's slide brake costs no speed");
  }

  // A straight brake is a plain brake, for a player as for a bot.
  {
    Rig player(false), bot(true);
    player.drive(0, 1, 30);
    bot.drive(0, 1, 30);
    check(player.car->v < player.car->vmax * 0.7, "a player's brake brakes");
    check(bot.car->v < bot.car->vmax * 0.7, "a bot's brake brakes");
  }

  // The exit-boost audition heats only during a clean slide, then spends the
  // same charge once, on the slide's clean end: a player's eased steer,
  // a bot's let-go brake. Keep these rigs mid-road to isolate the input rules.
  // The charge fills by the lean, so the slides here lean past its full rate.
  {
    debugDriftBoost(1);
    auto slideAt = [](Rig& r, int frames, double s, double b = 0) {
      for (int i = 0; i < frames; ++i) {
        r.car->totalS = 30;
        r.car->lat = r.car->heading = 0;
        r.drive(s, b, 1);
      }
    };
    auto hold = [&slideAt](Rig& r, int frames, double b) { slideAt(r, frames, 0.8, b); };
    // Run straight, mid-road, so the strip never takes the boost away.
    auto cruise = [](Rig& r, int frames) {
      for (int i = 0; i < frames; ++i) {
        r.car->totalS = 30;
        r.car->lat = r.car->heading = 0;
        r.drive(0, 0, 1);
      }
    };
    // Straighten up until the slide ends (the grace), on the frame it ends.
    auto straighten = [&cruise](Rig& r) {
      for (int i = 0; i <= graceFrames && r.car->drifting; ++i) cruise(r, 1);
    };
    Rig shortSlide(false), full(false), next(false), braked(false), curb(false), item(false), bot(true);
    Rig lazy(false), mid(false);
    lazy.tap(0.65);
    double was = lazy.car->driftChargeT;
    slideAt(lazy, endFrames(DRIFT_CHARGE_FROM * 0.9) - 1, DRIFT_CHARGE_FROM * 0.9);
    check(lazy.car->drifting && lazy.car->driftChargeT == was, "a slide under the charge's lean earns nothing");
    mid.tap(0.65);
    was = mid.car->driftChargeT;
    slideAt(mid, 60, (DRIFT_CHARGE_FROM + DRIFT_CHARGE_LEAN) / 2);
    check(std::fabs(mid.car->driftChargeT - was - 0.5) < 1e-9,
          "a slide halfway to the full-charge lean charges at half the rate");

    shortSlide.tap(0.65);
    hold(shortSlide, 7, 0);
    straighten(shortSlide);
    check(!shortSlide.car->drifting && shortSlide.car->driftKick == 0, "a short slide earns no boost");

    full.tap(0.65);
    hold(full, 34, 0);
    const double warm = driftBoostCharge(*full.car);
    check(warm > 0 && warm < 1, "a sustained slide charges progressively");
    hold(full, 60, 0);
    check(driftBoostCharge(*full.car) == 1, "a one-and-a-half-second clean slide earns full boost");
    full.car->v = full.car->vmax;
    straighten(full);
    check(!full.car->drifting && driftBoostCharge(*full.car) == 0 && full.car->driftKick > 0,
          "straightening up ends the slide and spends the charge");
    check(full.car->boostMul == 1, "the boost does not use the item boost's scrub immunity");
    check(driftBoostHeat(*full.car) == 1, "a full charge stays fully hot as the boost starts");
    cruise(full, 10);
    check(std::fabs(full.car->v / full.car->vmax - 1.20) < 1e-9,
          "a full boost pulls the car to 120% of its top speed within a sixth of a second, and no further");
    cruise(full, 20);
    check(full.car->driftKick > 0 && std::fabs(full.car->v / full.car->vmax - 1.20) < 1e-9,
          "…and holds it for half a second");
    cruise(full, 15);
    check(driftBoostHeat(*full.car) > 0 && driftBoostHeat(*full.car) < 1, "the tyres cool while the boost fades");
    cruise(full, 30);
    check(full.car->driftKick == 0 && driftBoostHeat(*full.car) == 0, "the boost fades out without re-firing");

    next.tap(0.65);
    hold(next, 95, 0);
    straighten(next);
    cruise(next, 5);
    next.tap(0.65);
    hold(next, 5, 0);
    check(next.car->drifting && next.car->driftKick > 0, "the next corner's tap keeps the boost");
    next.drive(0.65, 1, 1);
    check(next.car->driftKick == 0, "a held brake takes the boost away");

    braked.tap(0.65);
    hold(braked, 50, 0);
    braked.drive(0.65, 1, 1);
    check(!braked.car->drifting && braked.car->driftKick == 0 && driftBoostCharge(*braked.car) == 0,
          "a held brake ends the slide and loses the charge");
    curb.tap(0.65);
    hold(curb, 50, 0);
    curb.car->lat = 10;
    curb.drive(0.65, 0, 1);
    check(curb.car->onWall && driftBoostCharge(*curb.car) == 0, "scraping a curb immediately loses the charge");
    item.tap(0.65);
    hold(item, 50, 0);
    item.car->boostMul = 1.3;
    item.car->boostT = 0.5;
    straighten(item);
    check(item.car->driftKick == 0 && driftBoostCharge(*item.car) == 0, "an item boost cannot stack with a kick");

    // Hold the car up off the deck, mid-road.
    auto fly = [](Rig& r, int frames, double s) {
      for (int i = 0; i < frames; ++i) {
        r.car->totalS = 30;
        r.car->lat = r.car->heading = 0;
        r.car->h = 1;
        r.car->vh = 0;
        r.drive(s, 0, 1);
      }
      r.car->h = r.car->vh = 0;
    };
    Rig air(false);
    air.tap(0.65);
    hold(air, 50, 0);
    const double charged = air.car->driftChargeT;
    fly(air, 20, 0.65);
    check(air.car->drifting && air.car->driftChargeT == charged,
          "a jump holds the slide's charge: the air neither builds it nor spends it");
    hold(air, 5, 0);
    check(air.car->driftChargeT > charged, "the charge builds again on landing");
    straighten(air);
    check(air.car->driftKick > 0, "(the jump test's slide paid its boost)");
    fly(air, 10, 0);
    check(air.car->driftKick > 0, "a boost runs on through a jump");

    hold(bot, 95, 1);
    check(bot.car->drifting, "(the bot's boost test is sliding)");
    bot.drive(0.65, 0, 1);
    check(!bot.car->drifting && bot.car->driftKick > 0, "a bot's slide pays its boost on letting go");
    debugDriftBoost(-1);
  }

  // A hard steer by itself doesn't start a bot's slide: only a bend that turns
  // its way does (AI_DRIFT_BEND), with or without the boost audition, and
  // tight corners still slide and pay the audition's kick. Tangle has both
  // sweepers and tight turns in each direction.
  {
    BuiltRaceTrack bt; std::string err;
    if (!build_race_track_by_id("tangle", 1, 13u, bt, err)) {
      std::fprintf(stderr, "FAIL build tangle: %s\n", err.c_str());
      return 1;
    }
    for (bool audition : {false, true}) {
      debugDriftBoost(audition ? 1 : 0);
      Game game(std::vector<PlayerDesc>{PlayerDesc{Id::Num(0), false, Stats{}, true}}, bt.game);
      AiController ai(1.0, LOOKAHEAD, STEER_GAIN, 0, 13, 1.0);
      Car& c = *game.cars()[0];
      int wide = 0, tight = 0, kicks = 0;
      for (int i = 0; i < 3600 && !game.raceOver(); ++i) {
        const bool wasDrifting = c.drifting;
        Centerline& road = *game.centerline();
        const Input m = ai.drive(c, road, game);
        const double bend = roadBend(road, c.totalS);
        game.processInput(c.id, m);
        game.update(DT);
        if (c.drifting && !wasDrifting) {
          if (std::fabs(bend) < AI_DRIFT_BEND || bend * m.s >= 0) wide++;
          else tight++;
        }
        if (!c.drifting && wasDrifting && c.driftKick > 0) kicks++;
      }
      const std::string mode = audition ? " (boost audition)" : "";
      check(wide == 0, "a bot starts no slide on a sweeper or a correction" + mode);
      check(tight > 0, "tight corners still let a bot slide" + mode);
      if (audition) check(kicks > 0, "...and charge a kick" + mode);
    }
    debugDriftBoost(-1);
  }

  std::printf("drift check: %d assertions, %d failures\n", checks, failures);
  return failures == 0 ? 0 : 1;
}
