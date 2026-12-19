// still_gate.h — when a TV shell's still lifts off a new scene.
//
// A scene change on a TV blocks the main thread for its build, so both TV
// shells lay a copy of the last picture over the surface (a "still") while it
// builds, and fade it off the new scene. Taking the copy is the shell's
// (PixelCopy, drawHierarchy); WHEN the new scene is ready to be seen is this
// rule, so the two shells cannot disagree about it.
//
// Ready is not built, and not the first frame either: right after a build the
// scene's first frames stall behind the GPU (the first use of its pipelines,
// the dressing merge's uploads) for 4 to more than 10 vsyncs on the Apple TV,
// with the picture stopped half drawn. A fade over that stall shows it. So the
// still lifts once a frame of a scene built SINCE THE HOLD has finished on the
// GPU and RUN presents have followed without a stall.
//
// Or after TIMEOUT_MS: a refused build never brings its scene, and a painted one may
// never run smoothly. Only a scene that is built and NOT YET PAINTED waits on, because
// lifting then uncovers a black surface: four cells of a whole new track take the Fire TV
// Stick about that long. LAST_MS ends that wait too, before the race counts down under
// the still (race_flow.h's kSceneWarmCapMs, whose clock starts a moment earlier).
//
// A MISSED TICK IS NOT A STALL. Four cells at full size cost the Google TV Streamer
// more than a vsync, so it declines a tick between presents for as long as that scene
// stands; asked for RUN ticks in a row, such a still waits out the timeout.
#pragma once

#include <cstdint>

namespace ttp::rt {

struct StillGate {
    static constexpr int RUN = 3;
    // Ticks without a present that a slow scene may run: fewer than the shortest stall.
    static constexpr int MISSES = 2;
    static constexpr double TIMEOUT_MS = 3000;
    static constexpr double LAST_MS = 3700;
    // The fade once it lifts. Every shell's crossfade, the web's included.
    static constexpr double FADE_MS = 200;

    bool active = false;
    double holdMs = 0;
    uint32_t heldGen = 0;   // the build generation the hold was taken over
    int run = 0;
    int missed = 0;

    // A still went up over the scene built `buildGen` (or a held still is
    // waiting for another build now): the next scene must be built after this.
    void hold(double nowMs, uint32_t buildGen) {
        active = true;
        holdMs = nowMs;
        heldGen = buildGen;
        run = missed = 0;
    }

    // One tick while the still waits: `presented` this tick, the current
    // scene `settled` (a frame of it finished on the GPU), and the current
    // build generation. True once, when the still should start to fade.
    bool lift(bool presented, bool settled, uint32_t buildGen, double nowMs) {
        if (!active) return false;
        missed = presented ? 0 : missed + 1;
        if (!settled || buildGen == heldGen || missed > MISSES) run = 0;
        else if (presented) run++;
        const bool unpainted = buildGen != heldGen && !settled;
        if (run < RUN && nowMs - holdMs < (unpainted ? LAST_MS : TIMEOUT_MS)) return false;
        active = false;
        return true;
    }
};

}  // namespace ttp::rt
