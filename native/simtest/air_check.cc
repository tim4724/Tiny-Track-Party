// Air check — the airborne half of the sim, stated as assertions.
//
// Kickers: no catalogue track carries one, so no fixture reaches them. The gym
// does, and this drives cars over it: the ramp launches a car, gravity lands
// it, the landing is free, and a car in the air steers less, clears what lies
// on the deck and passes over a car on the ground.
//
// Crests: the catalogue's hills launch fast cars, and the corpora PIN that
// without judging it. So the whole catalogue is raced here with a bot field
// and the flights are bounded: some hill somewhere must launch, none may send
// a car higher than the crest cap allows, and every flight comes back down.

#include <cmath>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

#include "ttp/ai_driver.h"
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

void place(Car& c, double s, double lat, double v) {
  c.totalS = s; c.lat = lat; c.v = v; c.vlat = 0; c.heading = 0;
}

}  // namespace

int main() {
  BuiltRaceTrack bt;
  std::string err;
  if (!build_race_track_by_id("gym", 3, 42u, bt, err)) {
    std::fprintf(stderr, "FAIL build gym: %s\n", err.c_str());
    return 2;
  }
  if (bt.game.kickers.size() != 1) {
    std::fprintf(stderr, "FAIL the gym should carry one kicker, has %zu\n", bt.game.kickers.size());
    return 2;
  }
  const double K = bt.game.kickers[0];
  // Nothing on the run-up but the ramp itself.
  bt.game.bananas.clear();
  bt.game.hazards.clear();
  bt.game.pads.clear();
  const std::vector<PlayerDesc> one{PlayerDesc{Id::Num(0), false, Stats{}}};

  // ---- launch, flight, landing -----------------------------------------------
  {
    Game game(one, bt.game, [](const Event&) {});
    Car& c = *game.cars()[0];
    place(c, K - 4.0, 0, c.vmax);
    const double vIn = c.v;
    double peak = 0, airT = 0, maxRampH = 0;
    bool climbed = false, launched = false, landed = false;
    for (int i = 0; i < 240 && !landed; i++) {
      const bool onRamp = wrap_delta(c.totalS - K, game.length()) >= 0
                          && wrap_delta(c.totalS - K, game.length()) < KICKER_LEN;
      game.update(DT);
      if (onRamp && c.h > 0) { climbed = true; maxRampH = std::fmax(maxRampH, c.h); }
      if (c.h > 0 && c.totalS > K + KICKER_LEN) { launched = true; airT += DT / 1000; }
      peak = std::fmax(peak, c.h);
      if (launched && c.h == 0) landed = true;
    }
    check(climbed, "the wedge lifts a car that drives onto it");
    check(maxRampH <= KICKER_RISE, "on the wedge the car rides its surface, no higher");
    check(launched, "a full-speed car leaves the lip");
    check(peak > KICKER_RISE, "off the lip it keeps climbing before gravity turns it");
    check(landed && c.vh == 0, "it lands back on the deck");
    check(airT > 0.2 && airT < 1.5, "the hop is a hop: airborne between 0.2 and 1.5 s");
    check(c.v == vIn, "landing is free: the car keeps its full speed");
  }

  // ---- a boost flies further off a kicker, never higher ----------------------
  {
    double peak[2], land[2];
    for (int boosted = 0; boosted < 2; boosted++) {
      Game game(one, bt.game, [](const Event&) {});
      Car& c = *game.cars()[0];
      place(c, K - 4.0, 0, c.vmax);
      if (boosted) { c.v = c.vmax * 1.6; c.boostMul = 1.6; c.boostT = 5; }
      peak[boosted] = 0;
      bool up = false;
      for (int i = 0; i < 240; i++) {
        game.update(DT);
        peak[boosted] = std::fmax(peak[boosted], c.h);
        if (c.h > 0 && c.totalS > K + KICKER_LEN) up = true;
        if (up && c.h == 0) { land[boosted] = c.totalS; break; }
      }
    }
    // Within a step's sampling of the wedge: the boosted car crosses more of it
    // per frame, so it leaves the lip from a slightly different height.
    check(std::fabs(peak[1] - peak[0]) < 0.05, "a boosted car leaves a kicker no higher than a flat-out one");
    check(land[1] > land[0] + 2, "and lands further down the road");
  }

  // ---- steering in the air ---------------------------------------------------
  // The same tilt from the same spot, once on the deck and once a metre up: the
  // airborne heading must turn by AIR_STEER of the grounded one.
  {
    const double S = 28.0;  // the main straight, clear of every kicker
    double turned[2], kept[2], vmax = 0;
    for (int air = 0; air < 2; air++) {
      Game game(one, bt.game, [](const Event&) {});
      Car& c = *game.cars()[0];
      place(c, S, 0, c.vmax);
      c.h = air ? 1.0 : 0.0;
      Input in; in.hasS = true; in.s = 1;
      game.processInput(c.id, in);
      game.update(DT);
      turned[air] = std::fabs(c.heading);
      kept[air] = c.v;
      vmax = c.vmax;
    }
    const double ratio = turned[1] / turned[0];
    check(turned[0] > 0 && std::fabs(ratio - AIR_STEER) < 0.05,
          "a car in the air turns by AIR_STEER of what it turns on the deck");
    // The tilt costs the airborne car nothing: the scrub is a tyre's, and the
    // tyres are off the road. The deck car is the control that proves the
    // scrub exists.
    check(kept[0] < vmax, "the control car on the deck scrubs speed for its tilt");
    check(kept[1] == vmax, "a car in the air keeps its full speed under full lock");
  }

  // ---- the road's edge in the air --------------------------------------------
  // The same car driven nose-first into the edge, once on the deck and once a
  // metre up: in the air the edge holds it and turns it along the road, free.
  {
    const double S = 28.0;
    double kept[2], lat[2], heading[2], vmax = 0;
    bool wall[2];
    for (int air = 0; air < 2; air++) {
      Game game(one, bt.game, [](const Event&) {});
      Car& c = *game.cars()[0];
      place(c, S, 5.0, c.vmax);  // past the edge on the +lat side: pinned
      c.heading = -0.5;          // and pointed into it
      c.h = air ? 1.0 : 0.0;
      game.update(DT);
      kept[air] = c.v; lat[air] = c.lat; heading[air] = c.heading; wall[air] = c.onWall;
      vmax = c.vmax;
    }
    check(kept[0] < vmax && wall[0], "the control car on the deck pays the curb");
    check(lat[1] == lat[0], "in the air the road's edge still holds the car");
    check(heading[1] > -0.5, "and turns it along the road");
    check(kept[1] == vmax, "a car meeting the edge in the air keeps its full speed");
    check(!wall[1], "and is not grinding a wall (no scrub, no curb skids)");
  }

  // ---- the deck's hazards are cleared ----------------------------------------
  {
    GameTrack oily = bt.game;
    const double S = 28.0;
    oily.hazards.push_back(Zone{S + 0.5, 0, 1.0});
    for (int air = 0; air < 2; air++) {
      int spins = 0;
      Game game(one, oily, [&](const Event& e) { if (e.type == "spin") spins++; });
      Car& c = *game.cars()[0];
      place(c, S, 0, c.vmax);
      c.h = air ? 1.0 : 0.0;
      game.update(DT);
      check(air ? spins == 0 : spins == 1,
            air ? "a car in the air flies over an oil slick" : "the control car on the deck spins in it");
    }
  }

  // ---- a car in the air passes over one on the deck --------------------------
  // Two cars in line and overlapping, at the same speed. On the deck the
  // collider splits them sideways (the shallower axis for a pair in line); one
  // of them in the air leaves both exactly on their lines.
  {
    const std::vector<PlayerDesc> two{PlayerDesc{Id::Num(0), false, Stats{}},
                                      PlayerDesc{Id::Num(1), false, Stats{}}};
    const double S = 28.0, GAP = 0.3;
    double spread[2];
    for (int air = 0; air < 2; air++) {
      Game game(two, bt.game, [](const Event&) {});
      Car& a = *game.cars()[0];
      Car& b = *game.cars()[1];
      place(a, S, 0, a.vmax);
      place(b, S + GAP, 0, b.vmax);
      a.h = air ? 1.0 : 0.0;
      game.update(DT);
      spread[air] = std::fabs(b.lat - a.lat);
    }
    check(spread[0] > 0.3, "the control pair on the deck is pushed apart");
    check(spread[1] == 0, "a car in the air passes over a car on the deck");
  }

  // ---- crests across the catalogue -------------------------------------------
  // Four bots, flat out, a minute on every shipped track. The bounds are loose
  // on purpose — they catch a crest that sends a car into orbit or a flight
  // that never ends, not a retune.
  //
  // And the floor: every seeded track has jumps (gen-tracks.mjs places them by
  // hand where its seeded hops were too soft), so its minute must send a car
  // visibly off the deck. A rebake that flattens a track's jumps fails here.
  {
    const double MAX_PEAK = 1.5, MAX_AIR = 2.0, SEEN = 0.2;
    int hops = 0;
    for (int t = 0; t < TTP_TRACK_COUNT; t++) {
      BuiltRaceTrack race;
      std::string why;
      if (!build_race_track_by_id(TTP_TRACKS[t].id, 3, 7u, race, why)) {
        check(false, std::string("build ") + TTP_TRACKS[t].id + ": " + why);
        continue;
      }
      std::vector<PlayerDesc> field;
      std::vector<AiController> ais;
      for (int i = 0; i < 4; i++) {
        field.push_back(PlayerDesc{Id::Num(i), false, Stats{}, true});
        ais.emplace_back(1.0, LOOKAHEAD, STEER_GAIN, -0.6 + 0.4 * i, 300u + i);
      }
      Game game(field, race.game, [](const Event&) {});
      double peak = 0, longest = 0;
      std::vector<double> air(4, 0);
      int trackHops = 0;
      for (int f = 0; f < 3600; f++) {
        for (int i = 0; i < 4; i++) game.driveBot(Id::Num(i), ais[i], nullptr);
        game.update(DT);
        for (int i = 0; i < 4; i++) {
          const Car& c = *game.cars()[i];
          if (c.h > 0) {
            if (air[i] == 0) trackHops++;
            air[i] += DT / 1000;
            peak = std::fmax(peak, c.h);
            longest = std::fmax(longest, air[i]);
          } else {
            air[i] = 0;
          }
        }
      }
      hops += trackHops;
      std::printf("  %-12s hops %3d  peak %.2f  longest %.2f s\n", TTP_TRACKS[t].id, trackHops, peak, longest);
      check(peak < MAX_PEAK, std::string(TTP_TRACKS[t].id) + ": no crest sends a car above the cap");
      check(longest < MAX_AIR, std::string(TTP_TRACKS[t].id) + ": every flight comes back down");
      if (TTP_TRACKS[t].isSpline)
        check(peak >= SEEN, std::string(TTP_TRACKS[t].id) + ": a seeded track sends a car visibly off the deck");
      // Playroom ramps carry the cars smoothly between the floor and the
      // stunts. Even the fastest bot should stay in contact over each crest.
      const char* cup = TTP_TRACKS[t].cup;
      if (cup && std::strcmp(cup, "rooftop") == 0)
        check(trackHops == 0, std::string(TTP_TRACKS[t].id) + ": no launches on the Playroom ramps");
    }
    check(hops > 0, "somewhere in the catalogue a hill launches a fast car");
  }

  std::printf("air_check: %d/%d checks passed\n", checks - failures, checks);
  return failures ? 1 : 0;
}
