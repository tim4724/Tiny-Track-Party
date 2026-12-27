// roster — who is in this race and what their cars look like, parsed once per
// scene build.
//
// This is the last thing about a race that the SHELL genuinely knows and C++
// does not: the sim's cars carry no livery, because a livery never changes an
// outcome. So a roster crosses the ttp_display_build boundary, and this is
// where it stops being text.
//
// IT USED TO CROSS TWICE, in two shapes. The ids went as a JSON array
// (ttp_display_build's second argument) and the liveries went as "track.bin" —
// a version-stamped little-endian buffer that public/shared/trackBin.js packed
// and TtpRenderer.cpp unpacked, with the layout written down in a comment on
// each side. Two encoders of one list, in two languages, is exactly the drift
// the corpora exist to catch and the one thing they could never see: no fixture
// anywhere held a track.bin. Worse, it was work every shell had to redo, since
// a tvOS display would have needed its own byte-exact writer. Both halves are
// gone; the roster is one JSON argument and the arithmetic below is written
// once.
//
// Nothing here names a platform API, which is why it is in libttp-runtime and
// not beside the ABI: runtimetest/frame_check.cc compiles and runs it on all
// four legs, where the shim is built only with a Filament SDK and no ctest ever
// reaches it.
#pragma once

#include <cstdint>
#include <string>
#include <vector>

#include "ttp/scalar_id.h"
#include "ttp_render.h"

namespace ttp {
namespace rt {

// A parsed roster, split the way the two consumers want it: the frame builder
// tracks SLOTS by id, and the renderer dresses them. `players` marks the slots
// a person owns, which the lobby's coverage films first. All three vectors are
// in slot order and always the same length.
struct Roster {
  std::vector<ScalarId> ids;
  std::vector<TtpRosterCar> cars;
  std::vector<bool> players;
};

// Parse ttp_display_build's roster argument:
//
//   [{"id": <scalar>, "carIndex": <n>, "color": "#rrggbb", "paint": <n>,
//     "skin": <n>, "player": <bool>}, …]
//
// `paint` and `skin` are the body's (ttp/car_paint.h): without a paint the car
// keeps the colours it was built in, without a skin its own livery.
// `player` is optional and defaults to true; only the attract field's CPU fill
// sets it false, because its ids are grid slots and say nothing about who is
// driving.
//
// Lenient in the ABI's usual way — a malformed argument yields an EMPTY roster
// rather than a failure, because a scene with no liveries is a better answer
// than no scene. Entries missing `id` are dropped (a slot with no identity can
// never be matched to a car); every other field falls back.
Roster parseRoster(const char* json);

// What ttp_display_reroster may change IN PLACE on a built scene, per slot —
// or that it may not run at all (`ok` false: the field changed shape, which is
// a build). The decision, separated from the renderer work it names so a ctest
// on every leg can pin it:
//
//   - ok requires the SAME slots in the SAME order: slot identity is baked into
//     the scene (cameras, HUD readback, held poses all go by slot), so an id
//     list that changes (a race's join or leave, a reorder) is never a re-dress.
//   - `remodel` — slots whose BODY changed (carIndex, paint, skin): the slot's
//     GLB and ghost are rebuilt, and its shadow re-points at the model's fit
//     (fitted on that model's first load, then kept by model across scenes).
//   - `redress` — slots whose livery changed on the same body: only what
//     wears it (a GLB-less slot's box marker) is rebuilt.
//   - `featured` — the lowest PLAYER slot that a car pick re-dressed or a
//     joiner took over from the fill, or -1: the car the lobby's coverage
//     cuts to. A slot handed back to the fill is never featured.
struct RerosterPlan {
  bool ok = false;
  std::vector<uint32_t> remodel;
  std::vector<uint32_t> redress;
  int featured = -1;
};
RerosterPlan planReroster(const Roster& prev, const Roster& next);

// '#rrggbb' -> the 0xAABBGGRR word the renderer wants, opaque.
//
// Parsing is JS `parseInt(hex, 16)`: leading hex digits only, stopping at the
// first byte that is not one, and NO digits at all reads as 0 (parseInt's NaN,
// which the JS writer's bit-ops then turned into opaque black). An ABSENT
// colour is the grey the JS default was; an unparseable one is that black. The
// two answers differ, and they did before the port too.
uint32_t liveryABGR(const std::string& css);

}  // namespace rt
}  // namespace ttp
