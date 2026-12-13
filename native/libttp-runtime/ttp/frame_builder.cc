#include "ttp/frame_builder.h"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <iterator>

#include "ttp/audio.h"
#include "ttp/game.h"
#include "ttp/json_parse.h"
#include "ttp/util.h"

namespace ttp {
namespace rt {

// How far a car may be from its chase rig before the rig cuts to it instead
// of springing there (see the cut below). World units; the rig sits ~1.3 back,
// and the aim rig (camera.h) under 4.
constexpr float CHASE_CUT_DIST = 6.0f;

void newField(DisplayState& d) {
    d.frame.clear();
    d.heldFrame.clear();
    d.chase.clear();
    d.follow = {};
    d.coverage = {};   // a new field starts the cycle over
    d.coverChase = {};
    d.lens = {};
    d.steerBar.clear();
    d.detonationsOf = nullptr;
}

// Drop every motion cue but keep the pose — what "held" means (ttp_display_hold).
void atRest(TtpCarInput& c) {
    c.spd = c.steer = c.steerYaw = c.brake = c.brakeLamp = c.spin = c.scrub = 0;
    c.hop = c.drift = c.driftHeat = c.driftWind = 0;
    c.boostMul = 1;
}

void setHold(DisplayState& d, bool held) {
    d.hold = held;
    if (!held) { d.held.clear(); d.heldFrame.clear(); return; }
    // A finish can span several drawn frames. Keep the last visible items
    // too, so no pickup or projectile jumps through the frozen field.
    d.heldFrame = d.frame;
    // Freeze the poses already on screen and drop every motion cue with them,
    // so the held field neither drives nor spins its wheels.
    for (TtpCarInput& c : d.held) atRest(c);
    d.detonationsOf = nullptr;
}

float driftHop(float t) {
    const float u = t / DRIFT_HOP_TIME;
    return u > 0 && u < 1 ? DRIFT_HOP_HEIGHT * 4 * u * (1 - u) : 0.0f;
}

// The pose a HELD car is drawn at, read back out of the frame's own car input so
// the chase rig can follow the picture rather than the simulation.
ttp::Pose heldPose(const TtpCarInput& c) {
    return { { c.pos.x, c.pos.y, c.pos.z },
             { c.forward.x, c.forward.y, c.forward.z },
             { c.up.x, c.up.y, c.up.z } };
}

void setCellLook(DisplayState& d, int cell, V3 eye, V3 target, float fov) {
    if (cell < 0 || (size_t) cell >= d.cells.size()) return;
    if (d.cellLooks.size() <= (size_t) cell) d.cellLooks.resize((size_t) cell + 1);
    d.cellLooks[(size_t) cell] = { true, eye, target, fov };
}

void setCarPose(DisplayState& d, int cell, double s, double lat) {
    if (cell < 0 || (size_t) cell >= d.cells.size()) return;
    if (d.carPoses.size() <= (size_t) cell) d.carPoses.resize((size_t) cell + 1);
    d.carPoses[(size_t) cell] = { true, s, lat };
}

std::vector<ScalarId> parseIds(const char* json) {
    std::vector<ScalarId> out;
    if (!json) return out;
    bool ok = false;
    const Value v = ttp::json::parse(json, &ok);
    if (!ok || v.type != Value::ARR) return out;
    for (const Value& e : v.arr) {
        if (e.type == Value::NUM) out.push_back(ScalarId::Num(e.num));
        else if (e.type == Value::STR) out.push_back(ScalarId::Str(e.str));
    }
    return out;
}

namespace {

// A battle shot's eye: the follow cam stepped, and the lobby's lens planned
// over it (LensPlan) off where the rig will stand as its battle drives on.
V3 coverFollow(DisplayState& d, const std::vector<const Car*>& cars, const Game* eng,
               const TtpCarInput* outCars, const std::vector<bool>& live, float dt) {
    std::vector<bool> filmed = live;
    d.coverage.battleField(outCars, filmed);
    FollowCam& f = d.follow;
    f.update(outCars, filmed, d.framing.center, d.tagDeck, d.ground, d.loops, dt);
    LensPlan& lens = d.lens;
    lens.views.resize(1 + std::size(LENS_AHEAD));
    for (LensView& v : lens.views) v.subjects.clear();
    lens.views[0].eye = f.pos;
    lens.views[0].aim = f.target;
    for (const int i : f.battle) {
        const TtpCarInput& c = outCars[i];
        lens.views[0].subjects.push_back(V3{ c.pos.x, c.pos.y, c.pos.z } + V3{ c.up.x, c.up.y, c.up.z } * FOLLOW_AIM_UP);
    }
    // Only a live field runs on (a held one is a still), only past scenery, and
    // never on a looping, where the lens stays home.
    Centerline* cl = eng && !d.hold ? eng->centerline() : nullptr;
    bool runs = cl && !f.battle.empty() && !d.obstacles.empty() && f.loop < 0;
    for (const int i : f.battle) runs = runs && (size_t) i < cars.size() && cars[(size_t) i];
    size_t n = 1;
    if (runs) {
        // The rig itself, run on over its battle driven on: each car along the
        // road at its speed and its lateral. A copy, so the springs and a
        // looping's swing are the rig's own; it keeps its pitch (`steady`).
        FollowCam& run = lens.rig;
        run = f;
        run.steady = true;
        lens.field.assign(outCars, outCars + live.size());
        std::vector<bool> battle(live.size(), false);
        for (const int i : f.battle) battle[(size_t) i] = true;
        float t = 0;
        for (const float secs : LENS_AHEAD) {
            LensView& v = lens.views[n++];
            for (const int i : f.battle) {
                const Car& c = *cars[(size_t) i];
                const double s = c.totalS + c.v * secs;
                const Frame fr = cl->sampleAt(s);
                const V3 p = v3(fr.pos) + v3(fr.lateral) * (float) c.lat;
                TtpCarInput& o = lens.field[(size_t) i];
                o.pos = { p.x, p.y, p.z };
                o.forward = { (float) fr.tangent.x, (float) fr.tangent.y, (float) fr.tangent.z };
                o.up = { (float) fr.up.x, (float) fr.up.y, (float) fr.up.z };
                o.trackS = (float) s;
                v.subjects.push_back(p + v3(fr.up) * FOLLOW_AIM_UP);
            }
            run.update(lens.field.data(), battle, d.framing.center, d.tagDeck, d.ground, d.loops, secs - t);
            t = secs;
            v.eye = run.pos;
            v.aim = run.target;
        }
    }
    return lens.apply(d.obstacles, d.tagDeck, n, f.loop >= 0, dt);
}

// Cars, in ROSTER order: the renderer baked each slot's model and livery at
// build time, so slot i must keep carrying the car the roster named. Ids,
// not indices — `cars()` is insertion order and the roster is cell order.
void resolveCars(const DisplayState& d, const Game* eng, std::vector<const Car*>& cars) {
    cars.assign(d.roster.size(), nullptr);
    if (eng) {
        for (const auto& cp : eng->cars()) {
            for (size_t i = 0; i < d.roster.size(); i++) {
                if (d.roster[i] == cp->id) { cars[i] = cp.get(); break; }
            }
        }
    }
}

// The fireballs this frame starts: each detonation in the sim's log
// (Game::detonations) once, on the first frame built after the step that
// fired it, a hit riding its victim's slot. A frame with no cursor on the log
// starts none and only marks what is there as seen: newField forgets the
// cursor (a build, a bind), and so does a hold (setHold, and every held frame),
// so its release replays nothing that went off under it — the end-of-race
// fast-forward runs inside one.
void takeDetonations(DisplayState& d, const Game* eng, const std::vector<const Car*>& cars) {
    d.bursts.clear();
    if (!eng || d.hold) { d.detonationsOf = nullptr; return; }
    const auto& log = eng->detonations();
    const bool fresh = eng != d.detonationsOf;
    if (fresh) d.detonationSeen = -1;
    if (!fresh) {
        for (const Game::Detonation& det : log) {
            if (det.t <= d.detonationSeen) continue;
            TtpBurstInput b{-1, (float) det.s, (float) det.lat};
            if (!det.car.isNull()) {
                auto slot = std::find_if(cars.begin(), cars.end(),
                                         [&](const Car* c) { return c && c->id == det.car; });
                if (slot == cars.end()) continue;  // a car this scene does not draw
                b = TtpBurstInput{(int32_t) (slot - cars.begin()), 0, 0};
            }
            d.bursts.push_back(b);
        }
    }
    d.detonationsOf = eng;
    if (!log.empty()) d.detonationSeen = log.back().t;
}

// Views: one chase camera per cell car, or a single overview when no car
// owns a cell (the lobby's attract race, the gallery, a track preview).
//
// A cell whose car is not in THIS scene's roster gets no camera worth
// pointing: the spring has never been seeded, so it would sit at the origin
// and stare at whatever happens to be there. That is reachable whenever the
// cells are set before the scene that holds those cars has finished
// building, so fall back to the overview until at least one of them lands.
bool resolveCells(const DisplayState& d, const std::vector<const Car*>& cars,
                  std::vector<int32_t>& slots) {
    bool raceCams = false;
    slots.clear();
    for (const ScalarId& cell : d.cells) {
        const auto it = std::find(d.roster.begin(), d.roster.end(), cell);
        const int32_t slot = it == d.roster.end() ? -1 : (int32_t) (it - d.roster.begin());
        slots.push_back(slot);
        if (slot >= 0 && cars[slot]) raceCams = true;
    }
    return raceCams;
}

}  // namespace

bool filmsScenery(const DisplayState& d, const Game* eng) {
    if (d.camMode != CAM_COVERAGE && d.camMode != CAM_FOLLOW) return false;
    // A race can leave scenery pending for every frame. Stop at the first
    // live cell without allocating or constructing the full slot table.
    bool hasCar = false;
    for (const auto& id : d.roster) {
        if (!eng || !eng->hasCar(id)) continue;
        if (std::find(d.cells.begin(), d.cells.end(), id) != d.cells.end()) return false;
        hasCar = true;
    }
    return hasCar || (d.hold && d.held.size() == d.roster.size() && !d.roster.empty());
}

TtpFrameInput* buildFrame(DisplayState& d, const Game* eng, float dt,
                          float cellAspect) {
    auto& cars = d.slotCars;
    resolveCars(d, eng, cars);
    takeDetonations(d, eng, cars);
    const bool raceCams = resolveCells(d, cars, d.cellSlots);
    uint32_t viewCount = raceCams ? (uint32_t) d.cells.size() : 1;
    // The renderer owns the rect — it fits the grid as ONE piece, so a cell is a
    // tile of the fitted picture and not of the raw surface. The caller measured
    // it; deriving it here would be a second implementation that could disagree
    // with the viewport the cell actually lands in.
    const float aspect = raceCams
            ? cellAspect
            : (float) d.width / (float) (d.height ? d.height : 1);

    const bool fromHeld = d.hold && d.held.size() == cars.size();
    const auto* held = fromHeld && !d.heldFrame.empty()
            ? reinterpret_cast<const TtpFrameInput*>(d.heldFrame.data()) : nullptr;
    const size_t nBananas = held ? held->bananaCount : eng ? eng->bananas().size() : 0;
    const size_t nRockets = held ? held->rocketCount : eng ? eng->rockets().size() : 0;
    const size_t nBoxes = held ? held->boxCount : eng ? eng->boxes().size() : 0;

    // A cell overlay per cell, but only once the cells are REAL: the no-car
    // fallback above collapses to a single overview camera, and a steer bar
    // hanging in the middle of it would belong to no cell at all.
    const uint32_t hudCount = raceCams ? (uint32_t) d.cells.size() : 0;

    const size_t bytes = sizeof(TtpFrameInput) + cars.size() * sizeof(TtpCarInput)
            + viewCount * sizeof(TtpViewInput) + nBoxes * sizeof(uint32_t)
            + nBananas * sizeof(TtpBananaInput) + nRockets * sizeof(TtpRocketInput)
            + d.bursts.size() * sizeof(TtpBurstInput) + hudCount * sizeof(TtpCellHudInput);
    if (d.frame.size() < bytes) d.frame.resize(bytes);
    auto* head = reinterpret_cast<TtpFrameInput*>(d.frame.data());
    std::memset(head, 0, sizeof(TtpFrameInput));
    head->version = TTP_FRAME_INPUT_VERSION;
    head->dt = dt;
    head->carCount = (uint32_t) cars.size();
    head->viewCount = viewCount;
    head->boxCount = (uint32_t) nBoxes;
    head->burstCount = (uint32_t) d.bursts.size();
    head->hudCount = hudCount;
    if (d.dividers) head->flags |= TTP_FRAME_DIVIDERS;
    // …and which rect the renderer is to draw the view into, on the same
    // predicate `aspect` above already turns on: an overview measures the WHOLE
    // SURFACE, so it has to land on the whole surface too (ttp_render.h). The
    // renderer cannot work it out for itself — one cell and one overview are
    // both viewCount 1 — and reading it off hudCount would make a HUD count
    // decide a camera's framing.
    if (!raceCams) head->flags |= TTP_FRAME_OVERVIEW;
    head->flags |= TTP_FRAME_DRIFT_TYRES | TTP_FRAME_DRIFT_RUBBER;
    const bool boostLook = ttp::driftBoostEnabled();
    if (boostLook) head->flags |= TTP_FRAME_DRIFT_BOOST;

    auto* outCars = const_cast<TtpCarInput*>(ttp_frame_cars(head));
    if (fromHeld) {
        std::memcpy(outCars, d.held.data(), cars.size() * sizeof(TtpCarInput));
    } else {
        for (size_t i = 0; i < cars.size(); i++) {
            TtpCarInput& o = outCars[i];
            std::memset(&o, 0, sizeof(o));
            const Car* c = cars[i];
            if (!c) continue;
            o.pos = { (float) c->pose.pos.x, (float) c->pose.pos.y, (float) c->pose.pos.z };
            o.forward = { (float) c->pose.forward.x, (float) c->pose.forward.y, (float) c->pose.forward.z };
            o.up = { (float) c->pose.up.x, (float) c->pose.up.y, (float) c->pose.up.z };
            o.spd = c->vmax != 0 ? (float) (c->v / c->vmax) : 0;
            // STEER_SIGN, exactly as getSnapshot applies it. `Car::steer` is the
            // raw input; the sim turns the car by STEER_SIGN * steer, so the
            // VISUAL cues (front-wheel yaw, body lean) have to carry the same
            // sign or the car leans out of its own corners. The HUD's steer bar
            // is the one thing that wants the raw value — it mirrors phone tilt,
            // which is why it reads `steerInput` off the snapshot instead.
            o.steer = (float) (ttp::STEER_SIGN * c->steer);
            // …and the same input on the sim's own curve, which is what the
            // front wheels yaw by. `steerShape` is the sim's, not a copy of it:
            // it is the very factor Game::update multiplies its turn rate by, so
            // the wheels cannot drift from the car by a retyped exponent or by a
            // ulp of some other leg's pow.
            o.steerYaw = (float) (ttp::STEER_SIGN * ttp::steerShape(c->steer));
            o.brake = (float) c->brake;
            o.brakeLamp = (float) ttp::brakeApplied(*c);
            o.boostMul = (float) c->boostMul;
            o.monster = c->monsterT > 0 ? 1.0f : 0.0f;
            // A drift's slip is the same cosmetic body yaw as the whirl: the
            // car travels along its heading, the body is drawn turned in.
            o.spin = (float) (c->spin + c->slip);
            if (c->drifting) o.hop = driftHop((float) c->driftT);
            o.drift = (float) c->driftMix
                    * (DRIFT_LOOK_FLOOR + (1 - DRIFT_LOOK_FLOOR) * (float) c->slideGain);
            if (boostLook) {
                o.driftHeat = (float) ttp::driftBoostHeat(*c);
                o.driftWind = (float) ttp::driftBoostWind(*c);
            }
            o.scrub = c->onWall ? 1.0f : 0.0f;
            o.sand = c->onSand ? 1.0f : 0.0f;
            // The sim's own body, so the kick rectangle grows with the monster
            // transform exactly as the collision footprint does.
            const Game::HalfExtents body = eng->halfExtents(*c);
            o.halfLen = (float) body.len;
            o.halfWid = (float) body.wid;
            // The car's spot on the deck, straight off the sim (ttp_render.h).
            // NOT wrapped here: the renderer's frameAt wraps, and a wrap applied
            // twice at different moduli is how a car at the start line lands a
            // lap away from its own shadow.
            o.trackS = (float) c->totalS;
            o.trackLat = (float) c->lat;
            o.air = (float) c->h;
            o.airborne = c->h >= AIR_MIN ? 1.0f : 0.0f;
            // The body's own angle against the deck (Car::pitch): the wedge's up
            // a kicker, and in the air the angle it left at, tipping toward the
            // road. Capped so a long flight never stands the car up.
            constexpr double AIR_PITCH_MAX = 0.45;
            o.airPitch = (float) std::max(-AIR_PITCH_MAX, std::min(AIR_PITCH_MAX, c->pitch));
        }
        // A hold that OUTLIVED the field it was taken on lands here, because the
        // memcpy above only fires while the sizes still match: a seat expiring
        // mid-pause forfeits its car, which rebuilds the scene with a shorter
        // roster. Re-apply the rest to the live read, or the frozen field would
        // spin its wheels and lay rubber behind the pause overlay.
        if (d.hold) for (size_t i = 0; i < cars.size(); i++) atRest(outCars[i]);
        // Keep this frame's field, so a hold taken mid-race has something to
        // hold — ttp_display_hold zeroes the motion cues on the way in.
        d.held.assign(outCars, outCars + cars.size());
    }

    // The gallery's posed cars (ttp_display_car_pose), parked where it asked:
    // Game's own pose rule at that spot, at rest, on the deck. Like the
    // exhibits below, applied to `outCars` and NOT to `d.held`, so clearing the
    // poses hands every car straight back to the sim. `posed[j]` is per SLOT,
    // for the chase rigs further down.
    auto& posed = d.posed;
    posed.assign(cars.size(), false);
    if (eng) {
        const double L = eng->length();
        for (size_t i = 0; i < d.cells.size() && i < d.carPoses.size(); i++) {
            if (!d.carPoses[i].on) continue;
            const int32_t j = d.cellSlots[i];
            if (j < 0 || !cars[j]) continue;
            const double s = ttp::wrap_s(d.carPoses[i].s, L);
            const double lat = d.carPoses[i].lat;
            const ttp::Pose p = ttp::carPose(*eng->centerline(), s, lat, 0, 0, cars[j]->halfLen);
            TtpCarInput& o = outCars[j];
            o.pos = { (float) p.pos.x, (float) p.pos.y, (float) p.pos.z };
            o.forward = { (float) p.forward.x, (float) p.forward.y, (float) p.forward.z };
            o.up = { (float) p.up.x, (float) p.up.y, (float) p.up.z };
            o.trackS = (float) s;
            o.trackLat = (float) lat;
            o.air = o.airborne = o.airPitch = 0;
            atRest(o);
            posed[j] = true;
        }
    }

    auto* outViews = const_cast<TtpViewInput*>(ttp_frame_views(head));
    // COVERAGE decides this frame's shot, and the shot is then drawn by its
    // own rig: LEAD and PACK as the follow cam, CHASE as a
    // CoverChase on the shot's subject. A cut starts that rig fresh, so it
    // snaps onto its subject instead of easing in from the last shot.
    //
    // `camMode` is what the shell asked for; `mode` is the rig drawing this
    // frame, which for coverage is the shot's.
    auto& live = d.live;
    if (!raceCams) {
        live.resize(cars.size());
        for (size_t i = 0; i < cars.size(); i++) live[i] = fromHeld || cars[i];
    }
    const bool covered = !raceCams && d.camMode == CAM_COVERAGE;
    int mode = d.camMode;
    bool chase = false;
    if (covered) {
        d.coverage.step(dt, outCars, live, d.rosterPlayers, d.loops);
        if (d.coverage.cut) {
            d.follow = {};
            d.coverChase = {};
            d.lens = {};
        }
        const Shot shot = d.coverage.shot;
        chase = shot == Shot::CHASE;
        mode = shot == Shot::LEAD || shot == Shot::PACK ? CAM_FOLLOW : CAM_BBOX;
    }
    // The follow cam and the chase work at race distances, so they take the
    // race fog band.
    bool follow = !raceCams && !chase && mode == CAM_FOLLOW;
    const float fogNear = !d.fog ? 0
            : raceCams || follow || chase ? d.framing.raceFogNear
            : mode == CAM_BBOX ? d.framing.bbFogNear
            : d.framing.ovFogNear;
    const float fogFar = !d.fog ? 0
            : raceCams || follow || chase ? d.framing.raceFogFar
            : mode == CAM_BBOX ? d.framing.bbFogFar
            : d.framing.ovFogFar;
    if (raceCams) {
        for (size_t i = 0; i < d.cells.size(); i++) {
            ChaseCam& cam = d.chase[d.cells[i].key()];
            const int32_t slot = d.cellSlots[i];
            const Car* c = slot >= 0 ? cars[slot] : nullptr;
            const int32_t subject = c ? slot : -1;
            // THE RIG FOLLOWS THE PICTURE, NOT THE SIM. While the field is
            // held, the live pose is not what is on screen: the end-of-race hold
            // is taken at the flag and the sim then runs ON to the flag for the
            // AI, with the just-finished human driving a victory lap — so a
            // camera fed `c->pose` sails away down the track leaving the parked
            // body behind it. The finish flourish (race_flow.h) holds that frame
            // for seconds, which is how this became visible; a held car is at
            // rest, so the rig settles into its parked shot and stays there.
            // A posed car is the picture too, at rest.
            const bool still = fromHeld || (c && posed[(size_t) subject]);
            if (c) {
                ttp::Pose rig = still ? heldPose(outCars[subject]) : c->pose;
                // A posed car that has just appeared or jumped is a fresh shot:
                // the cut below snaps the rig's position, and this its lens and
                // landing dip, which would otherwise ease in from the race (a
                // lens a few degrees wide for a second, a dip begun off the
                // sim car's last flight).
                if (posed[(size_t) subject]) {
                    const V3 gap = cam.pos - v3(rig.pos);
                    if (!cam.init || dot(gap, gap) > CHASE_CUT_DIST * CHASE_CUT_DIST) {
                        cam.init = false;
                        cam.fov = BASE_FOV;
                        cam.dipT = -1;
                        cam.prevAir = 0;
                    }
                }
                const float air = outCars[subject].air;
                const float vh = still ? 0.0f : (float) c->vh;
                if (air <= 0 && cam.prevAir > 0) {
                    const float hard = (float) audio::landHardness(cam.prevVh);
                    cam.dipDepth = CAM_LAND_DIP * hard;
                    cam.dipT = 0;
                }
                cam.prevAir = air;
                cam.prevVh = vh;
                float dip = 0;
                if (cam.dipT >= 0) {
                    const float x = cam.dipT / CAM_DIP_T;
                    dip = cam.dipDepth * x * std::exp(1 - x);
                    // done by 8 peak-times, where x*e^(1-x) is under 0.1%
                    cam.dipT = x > 8 ? -1 : cam.dipT + dt;
                }
                rig.pos.addScaledVector(rig.up, -(1 - CHASE_AIR_FOLLOW) * air - dip);
                // A CUT, not a chase, when the car is suddenly far from its rig.
                // That is the end-of-race hold lifting: the field was held while
                // the sim ran on to the flag, the finished car drove a stretch of
                // victory lap meanwhile, and springing after it swept the camera
                // across the track as the board came up. A rig at rest trails its
                // car by well under this, so no driven frame ever trips it.
                const V3 gap = cam.pos - v3(rig.pos);
                if (cam.init && dot(gap, gap) > CHASE_CUT_DIST * CHASE_CUT_DIST) cam.init = false;
                const float swing = still ? 0.0f : DRIFT_CAM_SWING * (float) c->slip;
                cam.update(rig,
                           still ? 0 : c->vmax != 0 ? (float) (c->v / c->vmax) : 0, dt,
                           outCars[subject].monster > 0, !still && c->trailing, swing);
            }
            TtpViewInput& v = outViews[i];
            v.car = subject;
            // …and the roll comes off the same pose, for the same reason.
            const V3 up = !c ? V3{ 0, 1, 0 }
                    : still ? V3{ outCars[subject].up.x, outCars[subject].up.y,
                                     outCars[subject].up.z }
                    : v3(c->pose.up);
            // A gallery's look replaces the camera and only the camera, level
            // rather than rolled with a car it is no longer behind.
            const DisplayState::CellLook* look =
                    i < d.cellLooks.size() && d.cellLooks[i].on ? &d.cellLooks[i] : nullptr;
            if (look) lookAtWorld(v.world, look->eye, look->target, V3{ 0, 1, 0 });
            else lookAtWorld(v.world, cam.pos, cam.target, up);
            // The rig's own authored vertical fov, whatever the layout. A cell
            // is a SMALL SCREEN, not a crop — see the note on buildFrame.
            v.fov = look && look->fov > 0 ? look->fov : cam.fov;
            v.aspect = aspect;
            v.nearZ = CAM_NEAR;
            v.farZ = CAM_FAR;
            v.fogNear = fogNear;
            v.fogFar = fogFar;
        }
    } else {
        const Framing& f = d.framing;
        V3 eye, target = f.center, up = { 0, 1, 0 };
        int32_t subject = -1;   // an overview follows nobody, a chase its car
        if (covered && follow) {
            eye = coverFollow(d, cars, eng, outCars, live, dt);
            target = d.follow.target;
            // A battle shot the lens has no place for at its cut is passed
            // over at once: the lobby cuts to a clear shot rather than open
            // on a wall. Once a shot is up, its next step cuts away from it.
            // Never on a looping: that is one unbroken move.
            for (int tries = 0; d.coverage.cut && d.lens.blind && d.follow.loop < 0 && tries < 3; tries++) {
                d.coverage.blind = true;
                d.coverage.step(0, outCars, live, d.rosterPlayers, d.loops);
                d.follow = {};
                d.lens = {};
                chase = d.coverage.shot == Shot::CHASE;
                follow = !chase;
                if (chase) break;
                eye = coverFollow(d, cars, eng, outCars, live, dt);
                target = d.follow.target;
            }
            d.coverage.blind = follow && d.lens.blind && d.follow.loop < 0;
        }
        if (mode == CAM_FREE) {
            eye = d.freeEye;
            target = d.freeTarget;
        } else if (chase) {
            // Off the frame's own car input, like a held race cell: the rig
            // follows the picture.
            subject = d.coverage.subject;
            const TtpCarInput& c = outCars[subject];
            d.coverChase.update(heldPose(c), dt);
            eye = d.coverChase.pos;
            target = d.coverChase.target;
            up = { c.up.x, c.up.y, c.up.z };
        } else if (follow) {
            // The lobby's is drawn above; CAM_FOLLOW, the trailer's, as the rig has it.
            if (!covered) {
                d.follow.update(outCars, live, f.center, d.tagDeck, d.ground, d.loops, dt);
                eye = d.follow.pos;
                target = d.follow.target;
            }
        } else if (mode == CAM_BBOX) {
            d.orbitAngle += BBOX_ORBIT_SPEED * dt;
            eye = { f.center.x + std::cos(d.orbitAngle) * f.bbAx,
                    f.center.y + f.bbHeight,
                    f.center.z + std::sin(d.orbitAngle) * f.bbAz };
        } else if (mode == CAM_ORBIT) {
            d.orbitAngle += LOBBY_ORBIT_SPEED * dt;
            eye = { f.center.x + std::cos(d.orbitAngle) * f.ovRadius,
                    f.center.y + f.ovHeight,
                    f.center.z + std::sin(d.orbitAngle) * f.ovRadius };
        } else {
            eye = f.center + f.ovOffset;  // the fitted whole-track iso view, held still
        }
        TtpViewInput& v = outViews[0];
        v.car = subject;
        lookAtWorld(v.world, eye, target, up);
        v.fov = chase ? COVER_CHASE_FOV : follow ? FOLLOW_FOV
              : mode == CAM_FREE && d.freeFov > 0 ? d.freeFov : OVERVIEW_FOV;
        v.aspect = aspect;
        v.nearZ = follow || chase ? CAM_NEAR : mode == CAM_FREE ? FREE_NEAR : OV_NEAR;
        v.farZ = follow || chase ? CAM_FAR : OV_FAR;
        v.fogNear = fogNear;
        v.fogFar = fogFar;
    }

    auto* outBoxes = const_cast<uint32_t*>(ttp_frame_box_states(head));
    if (held) std::copy_n(ttp_frame_box_states(held), nBoxes, outBoxes);
    else if (eng) {
        const auto& boxes = eng->boxes();
        for (size_t i = 0; i < boxes.size(); i++) outBoxes[i] = boxes[i].cooldown <= 0 ? 1u : 0u;
    }

    // Bananas are live only once armed — an unarmed one is not on the track yet
    // and drawing it would show the dropper a hazard they haven't dropped.
    auto* outBananas = const_cast<TtpBananaInput*>(ttp_frame_bananas(head));
    uint32_t nb = 0;
    if (held) {
        nb = held->bananaCount;
        std::copy_n(ttp_frame_bananas(held), nb, outBananas);
    } else if (eng) {
        const double now = eng->elapsed();
        for (const auto& b : eng->bananas()) {
            if (now < b.liveAt) continue;
            outBananas[nb].s = (float) b.s;
            outBananas[nb].lat = (float) b.lat;
            nb++;
        }
    }
    head->bananaCount = nb;

    auto* outRockets = const_cast<TtpRocketInput*>(ttp_frame_rockets(head));
    uint32_t nr = 0;
    if (held) {
        nr = held->rocketCount;
        std::copy_n(ttp_frame_rockets(held), nr, outRockets);
    } else if (eng) {
        for (const auto& rk : eng->rockets()) {
            outRockets[nr].s = (float) ttp::wrap_s(rk.s, eng->length());
            outRockets[nr].lat = (float) rk.lat;
            outRockets[nr].age = (float) rk.life;
            outRockets[nr].clearance = (float) eng->rocketClearance(rk);
            outRockets[nr].arming = (float) eng->rocketArmingProgress(rk);
            outRockets[nr].id = (uint32_t) rk.id;
            nr++;
        }
    }
    head->rocketCount = nr;

    auto* outBursts = const_cast<TtpBurstInput*>(ttp_frame_bursts(head));
    for (size_t i = 0; i < d.bursts.size(); i++) outBursts[i] = d.bursts[i];

    // Cell overlays. The steer bar mirrors the PHONE's own bar, so it carries
    // `Car::steer` — the raw tilt — where the car cues twenty lines up carry
    // STEER_SIGN * steer for the opposite reason.
    //
    // EASED, not stepped: tilt arrives at the phone's packet rate, so a bar
    // written straight from it holds still and then jumps, several frames apart.
    // One time constant, matching the 50 ms transition the phone puts on its own
    // bar (controller.css .steer #steer-fill), so both ends lag the same.
    // The EXACT exponential, as camera.cc eases: the linear dt / tau overshot it
    // more the longer the frame, so a 30 Hz bar eased ~30 ms where 60 Hz eased
    // ~41 ms, and showed the packet-rate steps it exists to hide.
    const float steerAlpha = dt > 0 ? 1 - std::exp(-dt / STEER_BAR_TAU) : 0.0f;
    auto* outHud = const_cast<TtpCellHudInput*>(ttp_frame_hud(head));
    for (uint32_t i = 0; i < hudCount; i++) {
        TtpCellHudInput& o = outHud[i];
        const int32_t j = d.cellSlots[i];
        o.car = j;
        o.steer = 0;
        o.flags = d.steerBars && !((d.cardMask >> i) & 1u) ? TTP_HUD_STEER_BAR : 0u;
        if (j < 0) continue;
        float& shown = d.steerBar[d.cells[i].key()];
        // A held field is at rest, so its bars are centred with it — the
        // pause overlay must not show a car steering it is not doing. That
        // one SNAPS: easing would leave the bar the only thing still moving
        // in a frozen scene.
        if (!cars[j] || d.hold) shown = 0;
        else shown += ((float) cars[j]->steer - shown) * steerAlpha;
        o.steer = shown;
    }

    cars.clear();  // Keep the storage, never the borrowed pointers.
    d.sceneT += dt;
    head->sceneT = d.sceneT;
    return head;
}

}  // namespace rt
}  // namespace ttp
