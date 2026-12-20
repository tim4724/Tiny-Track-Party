// Behaviour check for ttp/still_gate.h — when a TV shell's still lifts.
//
// Assertions rather than a corpus, like shot_hold_check: the rule is small and
// has no oracle. What is pinned is what the shells rely on: never over the
// scene the still was taken of, never on a stalled first frame, always in the
// end.
#include <cstdio>

#include "ttp/race_flow.h"
#include "ttp/still_gate.h"

using ttp::rt::StillGate;

namespace {

int cases = 0, failed = 0;

void check(bool ok, const char* what) {
  cases++;
  if (!ok) {
    failed++;
    std::fprintf(stderr, "FAIL %s\n", what);
  }
}

}  // namespace

int main() {
  {
    StillGate g;
    check(!g.lift(true, true, 1, 0), "no hold, no lift");
  }
  {
    // The old scene keeps presenting under the still: not ready.
    StillGate g;
    g.hold(0, 7);
    bool lifted = false;
    for (int i = 0; i < 20; i++) lifted = lifted || g.lift(true, true, 7, i * 16.0);
    check(!lifted, "the scene the still was taken of never lifts it");
  }
  {
    // A new build presents, stalls, then runs: lifts on the RUN-th present after the stall.
    StillGate g;
    g.hold(0, 1);
    check(!g.lift(true, false, 2, 100), "unsettled frame does not count");
    check(!g.lift(true, true, 2, 116), "first settled present");
    for (int i = 0; i < 4; i++) check(!g.lift(false, true, 2, 133 + i * 16), "a stall");
    check(!g.lift(true, true, 2, 200), "the stall reset the run: run 1");
    check(!g.lift(true, true, 2, 216), "run 2");
    check(g.lift(true, true, 2, 233), "run 3 lifts");
    check(!g.lift(true, true, 2, 250), "lifts once");
  }
  {
    // A GPU too slow for the panel declines every third tick for good, and behind
    // the still nothing makes that scene any cheaper.
    StillGate g;
    g.hold(0, 1);
    int ticks = 0;
    while (ticks < 30 && !g.lift(ticks % 3 != 2, true, 2, ticks * 16.0)) ticks++;
    check(ticks == 3, "a scene that misses ticks lifts on its third present");
    // And one that presents every third tick only.
    g.hold(1000, 2);
    ticks = 0;
    while (ticks < 30 && !g.lift(ticks % 3 == 0, true, 3, 1000 + ticks * 16.0)) ticks++;
    check(ticks == 6, "at a third of the panel's rate too");
  }
  {
    // A re-hold before the build lands moves the generation on.
    StillGate g;
    g.hold(0, 1);
    g.lift(true, true, 2, 10);
    g.hold(20, 2);
    bool early = g.lift(true, true, 2, 30) || g.lift(true, true, 2, 40) || g.lift(true, true, 2, 50);
    check(!early, "a re-hold waits for the next build");
  }
  {
    // A refused build never brings its scene: the timeout lifts.
    StillGate g;
    g.hold(1000, 3);
    check(!g.lift(false, false, 3, 1000 + StillGate::TIMEOUT_MS - 1), "before the timeout");
    check(g.lift(false, false, 3, 1000 + StillGate::TIMEOUT_MS), "the timeout lifts");
  }
  {
    // Built but not painted: the timeout would uncover a black surface, so it waits for
    // the paint, and past the timeout the first painted tick is enough.
    StillGate g;
    g.hold(1000, 3);
    check(!g.lift(true, false, 4, 1000 + StillGate::TIMEOUT_MS), "an unpainted scene outlasts the timeout");
    check(g.lift(false, true, 4, 1000 + StillGate::TIMEOUT_MS + 16), "its paint lifts at once");
  }
  {
    // Painted, but too rough to run: no later than before.
    StillGate g;
    g.hold(1000, 3);
    check(!g.lift(false, true, 4, 1000 + StillGate::TIMEOUT_MS - 1), "a rough scene before the timeout");
    check(g.lift(false, true, 4, 1000 + StillGate::TIMEOUT_MS), "the timeout lifts a painted scene");
  }
  {
    // One that never paints cannot hold the still for good, nor into the countdown.
    StillGate g;
    g.hold(1000, 3);
    check(!g.lift(true, false, 4, 1000 + StillGate::LAST_MS - 1), "before the last fallback");
    check(g.lift(true, false, 4, 1000 + StillGate::LAST_MS), "the last fallback lifts");
    check(StillGate::LAST_MS < ttp::rt::race::kSceneWarmCapMs, "and before a countdown starts under it");
  }
  std::printf("still_gate: %d cases, %d failed\n", cases, failed);
  return failed ? 1 : 0;
}
