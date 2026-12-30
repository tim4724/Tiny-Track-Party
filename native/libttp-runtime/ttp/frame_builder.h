// frame_builder — the per-frame TtpFrameInput, assembled straight off the live
// Game, and the display state it is assembled from.
//
// This is the reason the display layer exists at all. The two-module shape
// serialized every car pose and camera matrix through JS on every frame —
// snapshot JSON out of the sim, Float32Array into the renderer. Here the sim and
// the renderer share a heap, so the frame is assembled from `Game::cars()` in
// place and the boundary is one call with a dt.
//
// Lifted verbatim out of runtime/ttp_display.cc (DELETED — git history has it;
// its platform half is runtime/ttp_display_web.cc). What did NOT come with it is
// everything that names a platform: the GL context, the TtpRenderer handle and
// the session-handle lookup all stay in the ABI shim beside the extern "C"
// surface. The shim's Display DERIVES from DisplayState, so the state fields
// read the same on both sides of the split.
#pragma once

#include <cstdint>
#include <map>
#include <string>
#include <vector>

#include "ttp/camera.h"
#include "ttp/framing.h"
#include "ttp/ground_grid.h"
#include "ttp/name_tags.h"
#include "ttp/scalar_id.h"
#include "ttp/vecmath.h"
#include "ttp_render.h"

namespace ttp {

class Game;
struct Car;

namespace rt {

// Camera mode for a surface with no cells. These are the values of the TTP_CAM_*
// macros in runtime/ttp_display.h — the FROZEN C ABI, which this library
// deliberately does not include (it is emscripten-tagged and platform-facing).
//
// The two are tied together by static_asserts at the top of
// runtimetest/frame_check.cc: exactly one binding, in a translation unit EVERY
// leg compiles. They used to sit in the ABI shim, which the build adds only with
// -DFILAMENT_SDK — so no CI leg ever compiled them and a renumbered enum reached
// four green legs before failing on the one dev box with the SDK. The assert
// below is the local half: it freezes these numbers where a reorder would happen.
enum CamMode : int {
    CAM_STILL = 0,  // the fitted whole-track iso view, held still
    CAM_ORBIT = 1,  // turntable: circle the track at the overview radius
    CAM_BBOX  = 2,  // sweep an ellipse hugging the track's bbox (coverage's WIDE shot)
    CAM_FREE  = 3,  // inspector: the shell drives, via ttp_display_look
    CAM_FOLLOW = 4, // trailer: a low camera outside the circuit on the lead battle (FollowCam)
    CAM_COVERAGE = 5, // lobby: cuts between battles and chases (Coverage)
};
static_assert(CAM_STILL == 0 && CAM_ORBIT == 1 && CAM_BBOX == 2 && CAM_FREE == 3 && CAM_FOLLOW == 4
              && CAM_COVERAGE == 5,
              "CamMode carries the frozen TTP_CAM_* ABI values — do not renumber");

// How fast a steer bar chases the tilt behind it, as an exponential time
// constant in seconds. 50 ms is what the phone puts on its OWN bar
// (controller.css), so the two ends of the same reading lag alike.
constexpr float STEER_BAR_TAU = 0.05f;

// The drawn HOP a drift starts with, so the moment it takes reads on screen:
// the whole car lifts DRIFT_HOP_HEIGHT world units and lands DRIFT_HOP_TIME
// seconds later, on a parabola. Kept small (Mario Kart's is a few percent of
// the kart): our chase camera sits close and low, so a bigger one reads as a
// jump. driftHop answers the lift `t` seconds into a drift.
constexpr float DRIFT_HOP_HEIGHT = 0.02f;
constexpr float DRIFT_HOP_TIME = 0.18f;
float driftHop(float t);

// A drift's looks: tyre heat and rubber cross as renderer flags, and the
// chase rig swings the camera by the slip. The looks grow with what the slide is SAVING (Car::slideGain), so they
// promise no more than the drift pays; every slide keeps this share of them,
// so a drift that saves nothing still reads as one.
constexpr float DRIFT_LOOK_FLOOR = 0.25f;

// Everything the display owns that is not the renderer or the platform surface.
struct DisplayState {
    // The surface, in its own physical pixels — the only unit this struct
    // speaks. A uiScale lived here until frame ABI v11; see TtpFrameInput.
    uint32_t width = 1, height = 1;

    // What a television may be cropping off each edge of that surface, as a
    // fraction per side (ttp_display_safe_insets). The shell reports it; the
    // only thing that reads it is the cell-rect intersection, which is what
    // keeps the HUD's chrome out from under the bezel.
    //
    // 2.5% per side until a shell says otherwise, matching --safe-frac-x/y. The
    // default is the SAFE one on purpose: an unreported inset is a shell that
    // has not been taught about overscan, and a slightly inset HUD on a monitor
    // costs nothing a clipped one on a TV does not cost more.
    float safeFracX = 0.025f, safeFracY = 0.025f;

    int session = 0;                    // bound session handle (0 = draw an empty track)
    std::vector<ScalarId> roster;       // slot order, fixed at build
    // The same slots as the renderer dressed them — ttp_display_reroster's diff
    // base (ttp/roster.h planReroster). Set with `roster`, updated on re-roster.
    std::vector<TtpRosterCar> rosterCars;
    // Which slots a person owns (ttp/roster.h), for the coverage's CHASE.
    std::vector<bool> rosterPlayers;
    std::vector<ScalarId> cells;        // cars owning a split-screen cell, in cell order
    std::map<std::string, ChaseCam> chase;
    FollowCam follow;                   // CAM_FOLLOW's rig; reset with `chase`
    Coverage coverage;                  // CAM_COVERAGE's shot; reset with `chase`
    CoverChase coverChase;              // ...and its CHASE shot's rig
    std::vector<LoopShot> loops;        // where the follow cam films each looping of the scene from
    // The built track's road as an occluder, per scene: the name tags hide
    // behind it, and the follow cam keeps the battle out from under it.
    NameTagDeck tagDeck;
    // The built scene's ground surface, handed over by the renderer after each
    // build (it alone samples the relief): the follow cam keeps above it.
    GroundGrid ground;
    // The built scene's standing scenery, handed over by the renderer: the
    // lobby's lens keeps out of it (LensPlan). Like `loops`, which are placed
    // clear of it, filled only once a camera that reads it looks (filmsScenery).
    Obstacles obstacles;
    LensPlan lens;                      // the coverage shot's; reset with `chase` and at every cut

    // Where each cell car's steer bar is actually DRAWN, eased toward the live
    // tilt (STEER_BAR_TAU). Keyed and cleared exactly like `chase`, and for the
    // same reason: it is smoothing state, so a new track or field must not drag
    // the last one's value in. Absent reads as 0, which is the centred bar a
    // car starts at.
    std::map<std::string, float> steerBar;

    // Cell overlay state (TtpCellHudInput). `cardMask` bit i = a centred card
    // owns cell i (finished, or dropped and showing the reconnect QR), which is
    // exactly when its steer bar is hidden. Latched by the shell rather than
    // read per frame: it is a state transition a handful of times a race, and
    // the alternative — the shell describing its cards to C++ every frame — is
    // the serialized-HUD shape this whole layer exists to avoid.
    uint32_t cardMask = 0;
    bool steerBars = true;              // ttp_display_steer_bars: off for a clean trailer shot
    bool dividers = true;               // ?dividers=0 debug toggle

    bool hold = false;                  // draw the last-read field, at rest
    std::vector<TtpCarInput> held;
    std::vector<uint8_t> heldFrame;   // item positions at the start of a hold

    // The ?biome= inspector override: force a biome on every track regardless
    // of its cup, so any track can be compared in any look. Empty = the cup
    // decides (ttp::rt::biome_for_track). Held here rather than in a shell so
    // all three read the same field.
    std::string biome;

    // The asset gallery (ttp_display_showcase). The next build resolves through
    // showcase_theme instead of the track's biome. Off on the shipping path.
    bool showcase = false;
    // Which gallery categories to stand (ttp_display_gallery_mask). Bits, in
    // the inventory's category order: cars 1, items 2, scenery 4, props 8,
    // landmarks 16, clutter 32, set pieces 64. 0x7f is every category. 0 is
    // the pads with nothing on them, and is not coerced. Read only while
    // `showcase` is set. Not a theme.h include: this header stays free of the
    // palette, so the bits are restated rather than named.
    uint32_t galleryMask = 0x7f;

    // THE SHIPPING GAME'S RIG, not "no rig". With no cells the only surface
    // this library draws is the LOBBY PREVIEW, and its answer is the coverage
    // cuts; the other modes belong to the gallery, the inspector and the
    // trailer, and every one of those surfaces pushes what it wants explicitly.
    //
    // It defaulted to CAM_STILL, a mode the game never asks for, and that fails
    // INVISIBLY: a shell that has not found `ttp_display_camera` renders the
    // circuit perfectly and never moves it, so a lobby preview is a photograph
    // and nothing anywhere reports a problem. A default that is one of the real
    // answers costs nothing to override and removes the whole class.
    int camMode = CAM_COVERAGE;
    V3 freeEye, freeTarget;
    float freeFov = 0;   // the free camera's lens; 0 = the overview's (ttp_display_look_fov)

    // The landmark gallery's per-CELL camera (ttp_display_cell_look): cell i
    // looks from `eye` to `target` instead of from its car's chase rig, and
    // nothing else about the cell changes: its rect, its aspect, the race fog
    // band, its steer bar, the car it budgets for. The rig keeps springing
    // underneath, so dropping the look hands back a settled chase shot rather
    // than one easing in from wherever it was left. Indexed by cell, and only a
    // cell the current list has takes one (setCellLook). newField and a
    // shrinking cell list leave the entries alone: the page that set them
    // clears them before it aims again.
    struct CellLook { bool on = false; V3 eye, target; float fov = 0; };  // fov 0 = the rig's
    std::vector<CellLook> cellLooks;
    // …and its per-CELL car (ttp_display_car_pose): the car owning cell i is
    // DRAWN parked at accumulated arclength `s`, lateral `lat`, instead of where
    // the sim has it. Display only, the sim never hears of it. It enters the
    // frame as the car input a sim pose would (world pose AND the deck spot the
    // renderer conforms the wheels to), so the cell's chase rig follows it like
    // a race car's, cutting to a moved pose past CHASE_CUT_DIST. Indexed,
    // bounded and cleared exactly like cellLooks; a cell can have both.
    struct CarPose { bool on = false; double s = 0, lat = 0; };
    std::vector<CarPose> carPoses;
    bool fog = true;
    Framing framing;

    float rigDt = -1;                   // the driven chase rigs' dt (ttp_session_rig_dt); < 0 = the frame's
    float sceneT = 0;                   // cosmetic clock (see TtpFrameInput.sceneT)
    float orbitAngle = 0;
    // The detonations this frame starts (takeDetonations), and the cursor on
    // the sim's log: whose log, and the newest entry already handled.
    std::vector<TtpBurstInput> bursts;
    const Game* detonationsOf = nullptr;
    double detonationSeen = -1;
    // Refreshed on every build, including rekeys, holds and partial rosters.
    std::vector<const Car*> slotCars;
    std::vector<int32_t> cellSlots;
    std::vector<bool> live, posed;
    std::vector<uint8_t> frame;         // TtpFrameInput scratch, reused every frame
    // TtpHudBlock scratch (ttp/hud.h), likewise reused. The HUD is a ~6 Hz POLL
    // rather than a per-frame push — the one element that needed 60 Hz, the
    // steer bar, is drawn by the renderer now — so this is refilled far more
    // rarely than `frame`, and for a different reader.
    std::vector<uint8_t> hudBlock;
};

// A new FIELD on the same scene — a build, a release, a new session: the
// camera rigs are smoothing state, so the springs must not drag the last
// field's camera into it. What belongs to the SCENE stands: its framing, the
// track occluders, the cosmetic clock and the lobby orbit's phase, so a join
// on a resident static scene does not snap the preview camera to its start.
void newField(DisplayState& d);

// Freeze one car: pose kept, every motion cue dropped (see the definition).
void atRest(TtpCarInput& c);

// ttp_display_hold: freeze the field on screen at rest, or let it go. A hold
// also forgets the detonation cursor (takeDetonations), so its release starts
// no fireball for what went off under it.
void setHold(DisplayState& d, bool held);

// The pose a car is DRAWN at, read back off the frame's own car input — what
// a camera follows when the picture and the sim may disagree (a held field).
ttp::Pose heldPose(const TtpCarInput& c);

// Whether the next frame's camera reads `obstacles` and `loops`: the lobby's
// coverage or the follow cam, filming at least one car. A race's chase rigs
// read neither, which is what lets a race's build leave them unfilled.
bool filmsScenery(const DisplayState& d, const Game* eng);

// ttp_display_cell_look's body, so the frame_builder ctest drives the same
// bounds the ABI does: a look for a cell the current list does not have is
// ignored, not kept for when the split grows.
void setCellLook(DisplayState& d, int cell, V3 eye, V3 target, float fov);

// ttp_display_car_pose's body, on the same bounds as setCellLook.
void setCarPose(DisplayState& d, int cell, double s, double lat);

// The ABI's JSON array of scalar ids (a roster, a cell list) as ids.
std::vector<ScalarId> parseIds(const char* json);

// WHERE THE CELLS ARE IS THE RENDERER'S ANSWER, not this library's, and there is
// no cellRects here on purpose. A declaration used to sit at this spot claiming
// the opposite — that the rects are a pure function of the surface and the cell
// list, so the body belonged in libttp-runtime where a ctest could reach it. It
// had no definition and no caller, and the premise was wrong: the grid is
// fitted to an aspect band as one piece and centred (TtpRenderer::cellRect), so
// the rect depends on constants only the renderer holds — a cell's SHAPE is a
// rendering decision, where the grid that placed it is a layout one. What
// ships is ttp_display_cell_rects -> TtpRenderer::cellRectTopLeft, and the
// renderer's own steer bar and dividers read the same function.
//
// The cost of leaving the wrong story in a header is not hypothetical: it is
// what let drawOverlay place two HUD elements on the raw surface grid for as
// long as it did, with a comment claiming they came from the shell's rects.

// Assemble one frame into d.frame and return its header, which is followed
// CONTIGUOUSLY by the arrays (ttp_render.h). `eng` is the bound session's live
// Game, or nullptr for an empty track. Never returns null; the pointer is valid
// until the next buildFrame on the same state.
//
// `aspect` describes the CELL the race cameras render into, and comes from the
// renderer because only it knows the grid (it fits it as one piece). It is
// ignored when no car owns a cell; the overview measures the whole surface.
//
// A CELL IS A SMALL SCREEN, NOT A CROP OF A BIG ONE — the whole camera story is
// that one line, and the vertical fov is therefore the rig's authored one in
// every layout. What varies between cells is only their SHAPE, held to
// TtpRenderer's 16:9..21:9 band, and aspect enters at the projection alone: a
// wider cell reveals more world at the sides and changes nothing else.
//
// It used to CROP instead, scaling tan(vFov/2) by the cell's share of the grid's
// height, so a row of cells saw 1/rows of the authored view and the car held its
// PIXEL size across a split. Two layouts of the same player count then framed the
// car completely differently: a 2-player pair is STACKED on a 16:9 surface (2
// rows, half the fov) and SIDE BY SIDE on an ultrawide (1 row, all of it), so the
// car filled its cell in one and sat small in the other — while single player,
// resized through both shapes, never moved. Splitting now does what shrinking the
// window does, which is what a player reads it as.
TtpFrameInput* buildFrame(DisplayState& d, const Game* eng, float dt, float aspect);

}  // namespace rt
}  // namespace ttp
