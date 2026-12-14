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
// GPU and RUN presents have followed in a row, or after TIMEOUT_MS whatever
// (a refused build never brings its scene).
#pragma once

#include <cstdint>

namespace ttp::rt {

struct StillGate {
    static constexpr int RUN = 3;
    static constexpr double TIMEOUT_MS = 3000;
    // The fade once it lifts. Every shell's crossfade, the web's included.
    static constexpr double FADE_MS = 200;

    bool active = false;
    double holdMs = 0;
    uint32_t heldGen = 0;   // the build generation the hold was taken over
    int run = 0;

    // A still went up over the scene built `buildGen` (or a held still is
    // waiting for another build now): the next scene must be built after this.
    void hold(double nowMs, uint32_t buildGen) {
        active = true;
        holdMs = nowMs;
        heldGen = buildGen;
        run = 0;
    }

    // One tick while the still waits: `presented` this tick, the current
    // scene `settled` (a frame of it finished on the GPU), and the current
    // build generation. True once, when the still should start to fade.
    bool lift(bool presented, bool settled, uint32_t buildGen, double nowMs) {
        if (!active) return false;
        run = presented && settled && buildGen != heldGen ? run + 1 : 0;
        if (run < RUN && nowMs - holdMs < TIMEOUT_MS) return false;
        active = false;
        return true;
    }
};

}  // namespace ttp::rt
