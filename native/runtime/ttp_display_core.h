// ttp_display_core.h — INTERNAL header, not an ABI (like ttp_session.h): the
// display singleton that ttp_display_core.cc (the shared extern "C" bodies)
// and each platform's surface file (ttp_display_web.cc, and the tvOS/Android
// siblings) both hold.
//
// The split it exists for: everything about the display that names NO platform
// API — which is every ABI body except creating and destroying the surface —
// compiles ONCE, in ttp_display_core.cc, for every shell. A platform's own
// file derives from DisplayCore (adding its GL context / CAMetalLayer /
// ANativeWindow), fills these fields in ttp_display_create, and parks the
// object here for the core to work on.
#pragma once

#include "ttp/frame_builder.h"
#include "ttp/map_dots.h"
#include "ttp/name_tags.h"
#include "ttp/still_gate.h"
#include "ttp/trackbuilder.h"

#include <string>

class TtpRenderer;

namespace ttp {
namespace rt {

// The platform half of the display, over the platform-free state the frame
// builder works on. Deriving rather than embedding keeps every field reading
// exactly as it did when the two halves were one file.
struct DisplayCore : DisplayState {
    TtpRenderer* renderer = nullptr;
    bool built = false;
    // Counts the builds that landed, so a still knows a scene from the one it
    // was taken of (ttp_display_still_*).
    uint32_t buildGen = 0;
    StillGate still;

    // The static scene's `obstacles` and `loops` are still to be filled
    // (fillScenery), out of the renderer's scene and these samples of its road.
    bool sceneryPending = false;
    std::vector<OutSample> scenerySamples;
    float sceneryLap = 0;

    // The last drawn frame's name tags (ttp_display_name_tags), and the
    // covered/clear fade they carry across frames, one per (view, car). Worked
    // out once per ttp_display_frame, so reading them is free of side effects.
    std::vector<NameTag> nameTags;
    std::vector<NameTagCover> tagCover;
    // Each slot's sticker as its shell measured it (ttp_display_name_tag_size).
    // Kept across builds: the shell re-measures whenever a slot's name changes,
    // and w <= 0 is a slot never measured, which falls back to the estimate.
    std::vector<NameTagSize> tagSizes;

    // The three-player minimap's dots (ttp_display_map_step): the built track's
    // route and where each dot last was on it.
    MapDots mapDots;

    // A blob walk's state between its crossings (ttp_display.h), in two halves
    // with two different lifetimes — which is the whole lesson of the version
    // that had one.
    //
    // PLANNED spans `plan` → `offer` → `build` and never outlives it: `plan`
    // resets it, so a shell that skips a step gets a walk that declines rather
    // than one that writes the wrong blob.
    //
    // OUTBOUND OUTLIVES ITS BUILD, and it has to. A build never finishes its
    // own readbacks (ttp_display.h), so the bytes land a frame or more later —
    // after the next `plan` may already have run. When the two were one, the
    // only blob the web ever managed to write was one whose track had been built
    // twice in a row; a Grand Prix's second, third and fourth circuits were
    // never stored at all, in any session.
    struct BlobPlanned {
        std::string key;    // the renderer's own name for the thing
        std::string name;   // …and the file it reads and writes under
        bool held = false;  // whether the store already had it
        bool primed = false;// the engine took the blob the shell offered
    };
    // One blob on its way to the store. Recorded when the build STAGES it, not
    // when the pixels land: the renderer knows only the key, the filename is the
    // plan's, and a second build with no frame between would otherwise clear the
    // pairing while the read was still in flight and strand the bytes.
    struct BlobOutbound {
        std::string key;
        std::string name;
        std::vector<uint8_t> bytes;   // empty until the reads land
    };
    // `name` empty is a walk with nothing planned.
    BlobPlanned blobPlanned;
    // `ready` names the first that has bytes, `export` hands the same buffer
    // straight back, and `wrote` drops the entry. A LIST although there is one
    // plan: a build's bytes can still be in flight when the next one stages.
    std::vector<BlobOutbound> blobOutbound;
};

// The process-wide display slot — the ABI is a deliberate singleton (see
// ttp_display.h). The platform surface file creates and destroys the object;
// the shared core only ever reads the slot.
DisplayCore*& displayCore();

}  // namespace rt
}  // namespace ttp
