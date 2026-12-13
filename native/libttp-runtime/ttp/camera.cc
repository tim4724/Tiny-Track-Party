#include "ttp/camera.h"

#include <algorithm>
#include <climits>
#include <iterator>
#include <cmath>
#include <utility>

#include "ttp/game.h"

namespace ttp {
namespace rt {

namespace {

// One step of a rig point trailing a MOVING `want`, framed as it was tuned: at
// 60 Hz, as `x = lerp(x, want, 1 - exp(-k*dt))`. That lerp is frame-rate
// independent only for a `want` standing still. Behind a moving one it lags
// v*dt/(exp(k*dt) - 1), which shrinks as dt grows: a long frame snapped the eye
// at the car and the next short ones let it fall back, a fore-aft lurch
// whenever frame times vary. Here `want` moves in a straight line across the
// step and the gap is solved exactly: it decays at k as before and settles on
// the lag the lerp had at 60 Hz, whatever dt is. At dt = 1/60 this IS that
// lerp, for any motion, so the tuned framing is kept as it was.
V3 trail(V3 x, V3 wantWas, V3 want, float k, float dt) {
    if (dt <= 0) return x;
    constexpr float TUNED_DT = 1.0f / 60;
    const float decay = std::exp(-k * dt);
    const float lag = TUNED_DT / (std::exp(k * TUNED_DT) - 1);  // per unit of want's speed
    return want - (want - wantWas) * (lag * (1 - decay) / dt) - (wantWas - x) * decay;
}

}  // namespace

void ChaseCam::update(const ttp::Pose& pose, float spd, float dt, bool monster, bool aim, float swing) {
    const V3 p = v3(pose.pos), fwd = v3(pose.forward), up = v3(pose.up);
    // The eye's way back from the car: the travel, turned by the swing so the
    // eye moves to the side the drawn body's nose turns to (the renderer draws a
    // yaw `a` as a local +z going to right*sin(a)), i.e. the drift's inside.
    V3 rear = fwd;
    if (swing != 0) {
        const V3 right = norm(cross(up, fwd));
        rear = fwd * std::cos(swing) - right * std::sin(swing);
    }
    const float blendRate = monster ? MONSTER_CAM_UP : MONSTER_CAM_DOWN;
    monsterBlend += ((monster ? 1.0f : 0.0f) - monsterBlend) * (1 - std::exp(-blendRate * dt));
    aimHeldT = aim ? aimHeldT + dt : 0;
    const bool aiming = aimHeldT >= AIM_CAM_DELAY;
    aimT += aiming ? dt / AIM_CAM_IN_S : -dt / AIM_CAM_OUT_S;
    aimT = aimT < 0 ? 0 : aimT > 1 ? 1 : aimT;
    const float aimBlend = aimT * aimT * (3 - 2 * aimT);
    const V3 want = p + rear * -(CHASE_DIST + CHASE_DIST_GAIN * spd + monsterBlend * MONSTER_CAM_BACK
                                + aimBlend * AIM_CAM_BACK)
                  + up * (CHASE_HEIGHT + monsterBlend * MONSTER_CAM_RISE + aimBlend * AIM_CAM_RISE);
    const V3 wantTgt = p + fwd * (CHASE_LOOK * (1 - aimBlend)) + up * CHASE_TGT_UP;
    // Damped trailing → smooth lag/swing behind through turns.
    const float rateSpd = spd < CAM_RATE_SPD_MAX ? spd : CAM_RATE_SPD_MAX;
    const float kPos = CAM_POS_RATE + CAM_POS_RATE_SPD * rateSpd * rateSpd;
    if (!init) { pos = want; target = wantTgt; init = true; }
    else { pos = trail(pos, wantWas, want, kPos, dt); target = trail(target, tgtWas, wantTgt, CAM_TGT_RATE, dt); }
    wantWas = want;
    tgtWas = wantTgt;
    // Overspeed only, off the already-clamped rateSpd (see FOV_BOOST_GAIN).
    const float over = rateSpd > 1 ? rateSpd - 1 : 0;
    const float fovTarget = BASE_FOV + spd * FOV_GAIN + over * FOV_BOOST_GAIN;
    const float fovRate = fovTarget > fov ? FOV_RISE : FOV_FALL;
    fov += (fovTarget - fov) * (1 - std::exp(-fovRate * dt));
}

namespace {

constexpr float PI = 3.14159265f;

// An angle, the short way round.
float wrapPi(float a) {
    while (a > PI) a -= 2 * PI;
    while (a < -PI) a += 2 * PI;
    return a;
}

float clamp01(float x) { return x < 0 ? 0.0f : x > 1 ? 1.0f : x; }

// Where in a lap a car's unwrapped trackS is.
float lapPos(const LoopShot& l, float trackS) {
    const float s = std::fmod(trackS, l.lap);
    return s < 0 ? s + l.lap : s;
}

// One step of a critically damped spring of natural frequency `w` toward
// `goal` — the exact solution, so it is stable at any dt.
void spring(float& x, float& v, float goal, float w, float dt) {
    const float e = std::exp(-w * dt), d = x - goal, k = (v + w * d) * dt;
    v = (v - w * k) * e;
    x = goal + (d + k) * e;
}

}  // namespace

void FollowCam::update(const TtpCarInput* cars, const std::vector<bool>& live, V3 trackCentre,
                       const NameTagDeck& deck, const GroundGrid& ground,
                       const std::vector<LoopShot>& loops, float dt) {
    const size_t n = live.size();
    int lead = -1;
    for (size_t i = 0; i < n; i++) {
        if (live[i] && (lead < 0 || cars[i].trackS > cars[lead].trackS)) lead = (int) i;
    }
    if (lead < 0) return;  // no field: stay wherever the last one left it
    auto at = [&](size_t i) { return V3{ cars[i].pos.x, cars[i].pos.y, cars[i].pos.z }; };
    const float battleFrom = cars[lead].trackS - FOLLOW_GAP;
    auto inBattle = [&](size_t i) { return live[i] && cars[i].trackS >= battleFrom; };

    V3 centre;
    int count = 0;
    for (size_t i = 0; i < n; i++) {
        if (inBattle(i)) {
            centre = centre + at(i);
            count++;
        }
    }
    centre = centre * (1.0f / (float) count);
    float r = 0;
    for (size_t i = 0; i < n; i++) {
        if (!inBattle(i)) continue;
        const V3 d = at(i) - centre;
        r = std::fmax(r, std::sqrt(dot(d, d)));
    }
    r = std::fmin(FOLLOW_MAX_R, std::fmax(FOLLOW_MIN_R, r + FOLLOW_MARGIN));
    // Back far enough that a sphere of radius r fills the vertical fov.
    const float halfFov = std::tan(FOLLOW_FOV * 0.5f * PI / 180.0f);
    const float wantDist = r / halfFov;

    // Face inward across the battle, swung toward the cars' fronts.
    V3 in = trackCentre - centre;
    in.y = 0;
    const TtpVec3& f = cars[lead].forward;
    const V3 flat = { -f.x, 0, -f.z };
    if (dot(flat, flat) > 0.04f) back = norm(flat);  // else pointing up or down a loop
    const bool hasIn = dot(in, in) > 1.0f;           // not AT the track's centre
    const V3 face = (hasIn ? norm(in) * std::cos(FOLLOW_LEAD) : V3{}) + back * std::sin(FOLLOW_LEAD);
    float wantYaw = std::atan2(face.x, face.z);
    float goalDist = wantDist;

    // The looping the battle is on, if any. A battle strung across two stays on the
    // one it is already on, so it does not flip between their ends.
    int atLoop = -1;
    for (size_t i = 0; i < n; i++) {
        if (!inBattle(i)) continue;
        const int l = loopAt(loops, cars[i].trackS);
        if (l >= 0 && (atLoop < 0 || l == loop)) atLoop = l;
    }
    float furthest = -1;   // how far round the looping the battle has got
    for (size_t i = 0; i < n && atLoop >= 0; i++) {
        if (!inBattle(i) || loopAt(loops, cars[i].trackS) != atLoop) continue;
        furthest = std::fmax(furthest, lapPos(loops[atLoop], cars[i].trackS));
    }
    const bool riding = atLoop >= 0 && furthest >= loops[atLoop].start - FOLLOW_LOOP_SETTLE;
    if (atLoop != loop) {
        // The end to film from is chosen once, on arrival, and the parts of one
        // stretch are one swing from one end.
        const bool sameStretch = loop >= 0 && atLoop >= 0 && loops[loop].rideFrom == loops[atLoop].rideFrom;
        loop = atLoop;
        if (loop >= 0 && !sameStretch) {
            entryYaw = init ? yaw : wantYaw;
            entryDist = init ? dist : wantDist;
            const auto swing = [&](const LoopPlace& e) {
                return FOLLOW_LOOP_HIDDEN_COST * e.hidden + std::fabs(wrapPi(entryYaw - e.yaw)) / PI;
            };
            loopEnd = swing(loops[loop].ends[1]) < swing(loops[loop].ends[0]) ? 1 : 0;
        }
    }
    const LoopPlace* place = loop >= 0 ? &loops[loop].ends[loopEnd] : nullptr;
    V3 aimGoal = centre;
    float ridePitch = 0;
    if (place) {
        const LoopShot& l = loops[loop];
        const float way = clamp01((furthest - (l.rideFrom - FOLLOW_LOOP_LEAD)) / (FOLLOW_LOOP_LEAD - FOLLOW_LOOP_SETTLE));
        const float swung = way * way * (3 - 2 * way);
        const float round = 2 * clamp01((furthest - l.rideFrom) / (l.rideTo - l.rideFrom)) - 1;
        float rideYaw = place->yaw;
        float rideDist = place->dist * (1 - FOLLOW_LOOP_PUSH * round);
        if (riding) {
            // The aim follows the battle round the ring and the eye only leans
            // that way, so the view turns after the cars from inside the tube.
            V3 off = centre - place->aim;
            const float far = std::sqrt(dot(off, off));
            if (far > FOLLOW_LOOP_REACH) off = off * (FOLLOW_LOOP_REACH / far);
            const float out = rideDist * std::cos(place->pitch);
            const V3 eye = V3{ place->aim.x - std::sin(place->yaw) * out, place->aim.y + rideDist * std::sin(place->pitch),
                               place->aim.z - std::cos(place->yaw) * out }
                         + V3{ off.x, 0, off.z } * FOLLOW_LOOP_LEAN;   // not up or down: it would dive behind what crosses the ring
            aimGoal = place->aim + V3{ off.x * FOLLOW_LOOP_PAN, off.y * FOLLOW_LOOP_PAN_UP, off.z * FOLLOW_LOOP_PAN };
            const V3 sight = aimGoal - eye;
            rideDist = std::sqrt(dot(sight, sight));
            rideYaw = std::atan2(sight.x, sight.z);
            ridePitch = std::asin(-sight.y / rideDist);
        }
        wantYaw = entryYaw + wrapPi(rideYaw - entryYaw) * swung;
        goalDist = entryDist + (rideDist - entryDist) * swung;
    }
    // Riding, the aim is carried at the share of the battle's speed it is pulled toward.
    const V3 flowShare = riding ? V3{ FOLLOW_LOOP_PAN, FOLLOW_LOOP_PAN_UP, FOLLOW_LOOP_PAN } : V3{ 1, 1, 1 };

    // The eye a pitch puts us at, from the aim and the eased yaw and distance.
    auto eyeAt = [&](float p) {
        const float out = dist * std::cos(p);
        return V3{ target.x - std::sin(yaw) * out, target.y + dist * std::sin(p),
                   target.z - std::cos(yaw) * out };
    };
    // Does the ground stand between `eye` and `p`, short of the last `farClear`?
    auto groundBlocks = [&](V3 eye, V3 p, float farClear) {
        const V3 d = p - eye;
        const float len = std::sqrt(dot(d, d));
        if (len <= farClear) return false;
        const float tEnd = 1 - farClear / len;
        for (int k = 1; k < FOLLOW_SIGHT_STEPS; k++) {
            const float t = tEnd * (float) k / FOLLOW_SIGHT_STEPS;
            const V3 q = eye + d * t;
            if (q.y < ground.at(q.x, q.z)) return true;
        }
        return false;
    };
    // Does a hill climb too far up the shot from `eye`? Measured on the line to
    // the aim, which is the frame's centre row.
    const float battleGround = ground.at(target.x, target.z);
    auto hillTooHigh = [&](V3 eye) {
        const V3 d = target - eye;
        const float len = std::sqrt(dot(d, d));
        for (int k = 1; k <= FOLLOW_SIGHT_STEPS; k++) {
            const float t = FOLLOW_HILL_REACH * (float) k / FOLLOW_SIGHT_STEPS;
            const V3 q = eye + d * t;
            const float g = ground.at(q.x, q.z);
            if (g < battleGround + FOLLOW_HILL_RISE) continue;  // not a hill
            // How far below the centre row its top shows, in half-frames.
            if ((q.y - g) / (t * len * halfFov) < FOLLOW_HILL_ROW) return true;
        }
        return false;
    };
    // Car i's point `h` up its own up axis.
    auto above = [&](size_t i, float h) {
        const TtpVec3& u = cars[i].up;
        return at(i) + V3{ u.x, u.y, u.z } * h;
    };
    // The pitch with the fewest faults, ranked as camera.h lists them (the fault
    // rank first, then the kerbs); ties go to the earlier in FOLLOW_PITCHES. It
    // says whether the way there crosses a deck, which is what makes it a cut.
    struct Pick { float pitch; bool across; };
    auto clearPitch = [&]() {
        const V3 from = eyeAt(pitch);
        Pick best = { FOLLOW_PITCH, false };
        std::pair<int, int> bestScore = { INT_MAX, INT_MAX };
        for (float p : FOLLOW_PITCHES) {
            const V3 eye = eyeAt(p);
            const V3 up = { 0, FOLLOW_LENS_CLEAR, 0 };
            bool hidden = false;
            for (size_t i = 0; i < n && !hidden; i++) {
                if (!inBattle(i)) continue;
                const V3 aim = above(i, FOLLOW_AIM_UP);
                hidden = deckBlocks(deck, eye, aim, 0, FOLLOW_CAR_CLEAR) || groundBlocks(eye, aim, FOLLOW_CAR_CLEAR);
            }
            const bool across = deckBlocks(deck, from, eye, 0, 0);
            const bool crowded = deckBlocks(deck, eye - up, eye + up, 0, 0)
                    || eye.y < ground.at(eye.x, eye.z) + FOLLOW_LENS_CLEAR || hillTooHigh(eye);
            const int rank = (hidden ? 4 : 0) + (across ? 2 : 0) + (crowded ? 1 : 0);
            if (rank > bestScore.first) continue;  // the kerbs cannot make up for it
            int kerbed = 0;
            for (size_t i = 0; i < n; i++) {
                if (!inBattle(i)) continue;
                for (float h : FOLLOW_KERB_AIMS) kerbed += kerbBlocks(deck, eye, above(i, h));
            }
            const std::pair<int, int> score = { rank, kerbed };
            if (score < bestScore) { best = { p, across }; bestScore = score; }
            if (score == std::pair<int, int>{ 0, 0 }) break;
        }
        return best;
    };

    if (!init) {
        target = aimGoal;
        yaw = wantYaw;
        dist = goalDist;
        pitch = pitchGoal = riding ? ridePitch : clearPitch().pitch;
        hold = riding ? 1.0f : 0.0f;
        holdVel = 0;
        holdY = eyeAt(pitch).y;   // a cut onto a ride holds the height it lands at
        init = true;
    } else if (dt > 0) {
        if (lead < (int) seen.size() && seen[lead]) {
            const V3 v = (at(lead) - last[lead]) * (1.0f / dt);
            flow = lerp(flow, V3{ v.x * flowShare.x, v.y * flowShare.y, v.z * flowShare.z }, 1 - std::exp(-FOLLOW_FLOW_RATE * dt));
        }
        target = target + flow * dt;
        spring(target.x, aimVel.x, aimGoal.x, FOLLOW_AIM_OMEGA, dt);
        spring(target.y, aimVel.y, aimGoal.y, FOLLOW_AIM_OMEGA, dt);
        spring(target.z, aimVel.z, aimGoal.z, FOLLOW_AIM_OMEGA, dt);
        spring(yaw, yawVel, yaw + wrapPi(wantYaw - yaw), riding ? FOLLOW_LOOP_YAW_OMEGA : FOLLOW_YAW_OMEGA, dt);
        spring(dist, distVel, goalDist, FOLLOW_DIST_OMEGA, dt);
        // Riding, the pitch is the place's: every pitch but that looks through the
        // deck somewhere round the ring.
        const Pick want = riding ? Pick{ ridePitch, false } : steady ? Pick{ pitchGoal, false } : clearPitch();
        pitchGoal = want.pitch;
        if (want.across && !place) {   // a looping's way in is one unbroken swing
            pitch = want.pitch;  // cut, never through
            pitchVel = 0;
        } else {
            spring(pitch, pitchVel, want.pitch, FOLLOW_PITCH_OMEGA, dt);
        }
    }
    last.resize(n);
    seen.assign(live.begin(), live.end());
    battle.clear();
    for (size_t i = 0; i < n; i++) if (inBattle(i)) battle.push_back((int) i);
    for (size_t i = 0; i < n; i++) if (live[i]) last[i] = at(i);

    pos = eyeAt(pitch);
    // The ride's held eye height: taken as the eye starts onto it, so the move
    // onto it and off it again is the spring's, and never a step.
    if (dt > 0 && init) {
        if (riding && hold < 1e-4f && holdVel <= 0) holdY = pos.y;
        spring(hold, holdVel, riding ? 1.0f : 0.0f, riding ? FOLLOW_LOOP_HOLD_OMEGA : FOLLOW_LOOP_RELEASE_OMEGA, dt);
        if (!riding && hold < 1e-4f) hold = holdVel = 0;
    }
    pos.y += (holdY - pos.y) * hold;
}

void CoverChase::update(const ttp::Pose& pose, float dt) {
    const V3 p = v3(pose.pos), fwd = v3(pose.forward), up = v3(pose.up);
    const V3 want = p + fwd * -COVER_CHASE_DIST + up * COVER_CHASE_HEIGHT;
    const V3 wantTgt = p + up * COVER_CHASE_AIM_UP;
    if (!init) { pos = want; target = wantTgt; init = true; }
    else { pos = trail(pos, wantWas, want, CAM_POS_RATE, dt); target = trail(target, tgtWas, wantTgt, CAM_POS_RATE, dt); }
    wantWas = want;
    tgtWas = wantTgt;
}

bool lensCrowded(const Obstacles& o, V3 p) {
    // Its own voxel and the 26 around it, then the 26 a voxel further out,
    // and so on to LENS_RADIUS: spaced wider, a probe would step over a wall.
    for (float r = Obstacles::kVoxel; r <= LENS_RADIUS + 1e-3f; r += Obstacles::kVoxel) {
        for (int x = -1; x <= 1; x++) {
            for (int y = -1; y <= 1; y++) {
                for (int z = -1; z <= 1; z++) {
                    if ((x || y || z || r == Obstacles::kVoxel) && o.solid(p + V3{ (float) x, (float) y, (float) z } * r)) return true;
                }
            }
        }
    }
    return false;
}

bool wallBlocks(const Obstacles& o, V3 eye, V3 p) {
    const V3 d = p - eye;
    const float len = std::sqrt(dot(d, d));
    if (o.empty() || len <= FOLLOW_CAR_CLEAR) return false;
    const V3 dir = d * (1.0f / len);
    V3 right = cross(dir, V3{ 0, 1, 0 });
    right = dot(right, right) > 1e-6f ? norm(right) : V3{ 1, 0, 0 };
    const V3 up = cross(right, dir);
    // The line itself first, then to either side of `p` and over it. Not
    // under it: that is the road.
    const V3 around[] = { {}, right * LENS_WALL_RADIUS, right * -LENS_WALL_RADIUS, up * LENS_WALL_RADIUS };
    const float share = 1 - FOLLOW_CAR_CLEAR / len;
    // Half-voxel steps: the fill can miss a voxel a face only clips.
    const int steps = (int) std::ceil(len * share / (0.5f * Obstacles::kVoxel));
    int blocked = 0;
    for (int i = 0; i < 4; i++) {
        const V3 line = (p + around[i] - eye) * share;
        bool hit = false;
        for (int k = 0; k <= steps && !hit; k++) hit = o.solid(eye + line * ((float) k / (float) steps));
        if (!hit && i == 0) return false;   // the line itself is clear
        blocked += hit;
    }
    return blocked >= 3;
}

V3 lensEye(V3 eye, V3 aim, float u) {
    if (u <= 0) return eye;
    const V3 d = eye - aim;
    const float flat = std::sqrt(d.x * d.x + d.z * d.z), len = std::sqrt(dot(d, d));
    const float from = std::atan2(d.y, flat);
    const float elev = from + (std::fmax(from, LENS_ELEV_MAX) - from) * u;   // never lowered
    const V3 out = flat > 1e-4f ? V3{ d.x / flat, 0, d.z / flat } : V3{ 0, 0, 1 };
    return aim + (out * std::cos(elev) + V3{ 0, std::sin(elev), 0 }) * len;
}

V3 LensPlan::apply(const Obstacles& o, const NameTagDeck& deck, size_t n, bool settle, float dt) {
    if (o.empty()) {   // no scenery, or not yet: the rig's own eye
        u = uVel = uIn = goal = lowFor = late = 0;
        blind = false;
        init = true;
        return views[0].eye;
    }
    // Is the eye `at` along view v's path a shot? The deck faults of the rig's
    // own eye are forgiven (camera.h): `deckNear` and `deckHides` hold them
    // for `asked`, the view they were worked out for.
    std::vector<bool> deckHides;
    bool deckNear = false;
    const LensView* asked = nullptr;
    const V3 lift = { 0, FOLLOW_LENS_CLEAR * 0.5f, 0 };
    const auto clear = [&](const LensView& v, float at) {
        // Only a raised eye compares its obstructions to the original view.
        if (at > 0 && asked != &v) {
            asked = &v;
            deckNear = deckBlocks(deck, v.eye - lift, v.eye + lift, 0, 0);
            deckHides.resize(v.subjects.size());
            for (size_t s = 0; s < v.subjects.size(); s++) deckHides[s] = deckBlocks(deck, v.eye, v.subjects[s], 0, FOLLOW_CAR_CLEAR);
        }
        const V3 eye = lensEye(v.eye, v.aim, at);
        if (lensCrowded(o, eye)) return false;
        if (at > 0 && !deckNear && deckBlocks(deck, eye - lift, eye + lift, 0, 0)) return false;
        size_t seen = 0;
        for (size_t s = 0; s < v.subjects.size(); s++) {
            if (wallBlocks(o, eye, v.subjects[s])) continue;
            if (at > 0 && !deckHides[s] && deckBlocks(deck, eye, v.subjects[s], 0, FOLLOW_CAR_CLEAR)) continue;
            if (2 * ++seen >= v.subjects.size()) return true;
        }
        return v.subjects.empty();
    };
    const auto level = [](int k) { return (float) k / (LENS_LEVELS - 1); };
    // Each view's lowest level that is a shot (LENS_LEVELS: none), and the
    // highest of those: where the eye has to be by the time it gets there...
    int need[1 + std::size(LENS_AHEAD)] = {};
    int want = 0;
    for (size_t i = 0; !settle && i < n; i++) {
        int k = 0;
        while (k < LENS_LEVELS && !clear(views[i], level(k))) k++;
        need[i] = k;
        if (k < LENS_LEVELS) want = std::max(want, k);
    }
    // ...but no higher than now and LENS_AHEAD[0] on still take.
    for (size_t i = 0; !settle && i < 2 && i < n; i++) {
        while (want > std::max(need[0], need[i]) && !clear(views[i], level(want))) want--;
    }
    const float wanted = level(want);
    const bool opening = !init;
    if (!init) {
        u = uIn = goal = wanted;
        uVel = lowFor = 0;
        init = true;
    } else if (dt > 0) {
        // Up at once, down after LENS_HOLD, and a level is held only while it
        // is still a shot.
        if (wanted >= goal || settle || !clear(views[0], goal)) {
            goal = wanted;
            lowFor = 0;
        } else if ((lowFor += dt) >= LENS_HOLD) {
            goal = wanted;
            lowFor = 0;
        }
        uIn += (goal - uIn) * (1 - std::exp(-(goal < uIn && !settle ? LENS_RATE_DOWN : LENS_RATE) * dt));
        spring(u, uVel, uIn, LENS_RATE, dt);
        if (goal == 0 && u < 1e-4f && uIn < 1e-4f) u = uVel = uIn = 0;   // home: the rig's own eye, to the bit
    }
    late = settle || clear(views[0], u) ? 0 : late + dt;
    blind = !settle && (opening ? std::count(need, need + n, LENS_LEVELS) > 0 : late > LENS_LATE);
    return lensEye(views[0].eye, views[0].aim, u);
}

int packFocus(const TtpCarInput* cars, const std::vector<bool>& live) {
    const int n = (int) live.size();
    int lead = -1;
    for (int i = 0; i < n; i++) {
        if (live[i] && (lead < 0 || cars[i].trackS > cars[lead].trackS)) lead = i;
    }
    if (lead < 0) return -1;
    const float battleFrom = cars[lead].trackS - FOLLOW_GAP;
    int best = -1;
    float bestGap = FOLLOW_GAP;
    for (int c = 0; c < n; c++) {
        if (!live[c] || cars[c].trackS >= battleFrom) continue;
        int ahead = -1;
        for (int a = 0; a < n; a++) {
            if (a == c || !live[a] || cars[a].trackS < cars[c].trackS) continue;
            if (ahead < 0 || cars[a].trackS < cars[ahead].trackS) ahead = a;
        }
        if (ahead < 0 || cars[ahead].trackS >= battleFrom) continue;
        const float gap = cars[ahead].trackS - cars[c].trackS;
        if (gap <= bestGap) { best = c; bestGap = gap; }
    }
    return best;
}

namespace {

// The places off a ring's axis an end may take: FOLLOW_LOOP_YAWS x FOLLOW_LOOP_RISES.
constexpr size_t LOOP_PLACES = std::size(FOLLOW_LOOP_YAWS) * std::size(FOLLOW_LOOP_RISES);

// The looping for the steep stretch of samples first..last, each end at place
// `chosen[e]` (an index into the yaws x rises). `hidden[e][c]`, when asked
// for, is how much of it each place c hides, in STRETCH_WEIGHTs.
LoopShot loopShot(const std::vector<OutSample>& samples, size_t first, size_t last, float lap,
                  const NameTagDeck& deck, const GroundGrid& ground, const Obstacles& scenery,
                  const size_t chosen[2], int (*hiddenBy)[LOOP_PLACES]) {
    // The ring's axis is the AVERAGE lateral: a drifting ring's swings to either
    // side of it as the car climbs and comes back down.
    V3 axis;
    for (size_t k = first; k <= last; k++) axis = axis + v3(samples[k].lateral);
    axis.y = 0;
    axis = norm(axis);
    const V3 side = { axis.z, 0, -axis.x };
    // Each deck point of the stretch, edge to edge, against one function.
    auto eachEdge = [&](auto&& visit) {
        for (size_t k = first; k <= last; k++) {
            const OutSample& s = samples[k];
            const V3 across = v3(s.lateral) * (float) (s.width * 0.5);
            visit(v3(s.pos) - across);
            visit(v3(s.pos) + across);
        }
    };
    // The middle of the stretch's box, seen along the axis.
    V3 lo = { 1e9f, 1e9f, 1e9f }, hi = { -1e9f, -1e9f, -1e9f };
    eachEdge([&](V3 p) {
        const V3 q = { dot(p, axis), p.y, dot(p, side) };
        lo = { std::fmin(lo.x, q.x), std::fmin(lo.y, q.y), std::fmin(lo.z, q.z) };
        hi = { std::fmax(hi.x, q.x), std::fmax(hi.y, q.y), std::fmax(hi.z, q.z) };
    });
    const V3 target = axis * ((lo.x + hi.x) * 0.5f) + side * ((lo.z + hi.z) * 0.5f)
                    + V3{ 0, (lo.y + hi.y) * 0.5f, 0 };
    const float tanV = std::tan(FOLLOW_FOV * 0.5f * PI / 180.0f), tanH = tanV * FOLLOW_LOOP_ASPECT;

    // How far back facing `look` the stretch fits the lens.
    auto fit = [&](V3 look) {
        const V3 right = norm(V3{ -look.z, 0, look.x });
        const V3 lensUp = { -right.z * look.y, right.z * look.x - right.x * look.z, right.x * look.y };
        float dist = 0;
        eachEdge([&](V3 p) {
            const V3 d = p - target;
            const float toEye = -dot(d, look);   // a point nearer the eye needs more room
            dist = std::fmax(dist, toEye + FOLLOW_LOOP_MARGIN * std::fabs(dot(d, lensUp)) / tanV);
            dist = std::fmax(dist, toEye + FOLLOW_LOOP_MARGIN * std::fabs(dot(d, right)) / tanH);
        });
        return dist;
    };
    // The samples the rig is settled on this place for: the stretch and its way in.
    size_t settled = first;
    while (settled > 0 && samples[settled - 1].s >= samples[first].s - FOLLOW_LOOP_SETTLE) settled--;
    // Can this eye not see the top of the deck at sample k?
    auto blockedAt = [&](V3 eye, size_t k) {
        const V3 p = v3(samples[k].pos), up = v3(samples[k].up), car = p + up * FOLLOW_AIM_UP;
        bool blocked = dot(eye - p, up) < 0 || deckBlocks(deck, eye, car, 0, FOLLOW_CAR_CLEAR)
                    || wallBlocks(scenery, eye, car);
        for (int j = 1; j < FOLLOW_SIGHT_STEPS && !blocked; j++) {
            const V3 q = lerp(eye, car, (float) j / FOLLOW_SIGHT_STEPS);
            blocked = q.y < ground.at(q.x, q.z);
        }
        return blocked;
    };
    // How many of them this eye cannot see the top of, the stretch's own first: they
    // count in STRETCH_WEIGHTs, the way in in ones.
    constexpr int STRETCH_WEIGHT = 1000;
    auto hidden = [&](V3 eye) {
        if (lensCrowded(scenery, eye)) return STRETCH_WEIGHT * (int) (last - first + 1);
        int count = 0;
        for (size_t k = settled; k <= last; k++) {
            count += blockedAt(eye, k) ? (k >= first ? STRETCH_WEIGHT : 1) : 0;
        }
        return count;
    };
    LoopShot shot;
    const float from = (float) samples[first].s - FOLLOW_LOOP_LEAD;
    shot.from = from > 0 ? from : 0;
    shot.start = (float) samples[first].s;
    shot.to = (float) samples[last].s + FOLLOW_LOOP_TAIL;
    shot.lap = lap;
    for (int e = 0; e < 2; e++) {
        for (size_t c = 0; c < LOOP_PLACES; c++) {
            if (!hiddenBy && c != chosen[e]) continue;
            const float yaw = FOLLOW_LOOP_YAWS[c / std::size(FOLLOW_LOOP_RISES)];
            const float rise = FOLLOW_LOOP_RISES[c % std::size(FOLLOW_LOOP_RISES)];
            const V3 flat = axis * ((e == 0 ? 1.0f : -1.0f) * std::cos(yaw)) + side * std::sin(yaw);
            const V3 look = flat * std::cos(rise) + V3{ 0, -std::sin(rise), 0 };
            const float dist = fit(look);
            const V3 eye = target - look * dist;
            const int count = hidden(eye);
            if (hiddenBy) hiddenBy[e][c] = count;
            if (c != chosen[e]) continue;
            // Aimed a little under the middle, which lifts the ring off the seat cards.
            const V3 aim = target - V3{ 0, FOLLOW_LOOP_LIFT * tanV * dist, 0 };
            const V3 d = aim - eye;
            const float len = std::sqrt(dot(d, d));
            shot.ends[e] = { aim, std::atan2(d.x, d.z), std::asin(-d.y / len), len,
                             (float) (count / STRETCH_WEIGHT) / (float) (last - first + 1) };
        }
    }
    return shot;
}

}  // namespace

std::vector<LoopShot> loopShots(const std::vector<OutSample>& samples, float lap,
                                const NameTagDeck& deck, const GroundGrid& ground,
                                const Obstacles& scenery) {
    std::vector<LoopShot> out;
    for (size_t i = 0; i < samples.size(); i++) {
        if (samples[i].up.y >= FOLLOW_LOOP_STEEP) continue;
        const size_t first = i;
        size_t top = i;
        while (i + 1 < samples.size() && samples[i + 1].up.y < FOLLOW_LOOP_STEEP) {
            i++;
            if (samples[i].up.y < samples[top].up.y) top = i;
        }
        if (samples[top].up.y >= 0) continue;
        // A long stretch is several places, each fitted to its own part, all
        // swung and risen off the axis alike: each end takes the place that hides
        // least over the whole stretch, ties to the earlier, because the swing
        // from one part's place to the next is a move of its own.
        const size_t count = (size_t) std::ceil((samples[i].s - samples[first].s) / FOLLOW_LOOP_MAX_LEN);
        const size_t span = i - first + 1;
        const auto part = [&](size_t w) { return std::make_pair(first + span * w / count, first + span * (w + 1) / count - 1); };
        long total[2][LOOP_PLACES] = {};
        for (size_t w = 0; w < count; w++) {
            int hiddenBy[2][LOOP_PLACES];
            const size_t none[2] = { LOOP_PLACES, LOOP_PLACES };
            loopShot(samples, part(w).first, part(w).second, lap, deck, ground, scenery, none, hiddenBy);
            for (int e = 0; e < 2; e++) for (size_t c = 0; c < LOOP_PLACES; c++) total[e][c] += hiddenBy[e][c];
        }
        size_t chosen[2] = { 0, 0 };
        for (int e = 0; e < 2; e++) {
            for (size_t c = 1; c < LOOP_PLACES; c++) if (total[e][c] < total[e][chosen[e]]) chosen[e] = c;
        }
        const size_t base = out.size();
        float worst[2] = { 0, 0 };
        for (size_t w = 0; w < count; w++) {
            out.push_back(loopShot(samples, part(w).first, part(w).second, lap, deck, ground, scenery, chosen, nullptr));
            for (int e = 0; e < 2; e++) worst[e] = std::fmax(worst[e], out.back().ends[e].hidden);
        }
        // One stretch is filmed from one end, so an end answers for all its parts.
        for (size_t w = base; w < out.size(); w++) {
            for (int e = 0; e < 2; e++) out[w].ends[e].hidden = worst[e];
            out[w].rideFrom = (float) samples[first].s;
            out[w].rideTo = (float) samples[i].s;
        }
    }
    return out;
}

int loopAt(const std::vector<LoopShot>& loops, float trackS) {
    for (size_t l = 0; l < loops.size(); l++) {
        const float s = lapPos(loops[l], trackS);
        if (s >= loops[l].from && s < loops[l].to) return (int) l;
    }
    return -1;
}

void Coverage::step(float dt, const TtpCarInput* cars, const std::vector<bool>& live,
                    const std::vector<bool>& player, const std::vector<LoopShot>& loops) {
    // CHASE holds the odd beats.
    static constexpr Shot CYCLE[] = { Shot::LEAD, Shot::CHASE, Shot::PACK, Shot::CHASE };
    static constexpr uint32_t BEATS = sizeof CYCLE / sizeof *CYCLE;
    cut = false;
    const int n = (int) live.size();
    const auto isLive = [&](int i) { return i >= 0 && i < n && live[i]; };
    const auto cutTo = [&](Shot s) { shot = s; held = 0; cut = true; };
    const int pick = featured;
    featured = -1;
    const bool noPlace = blind;
    blind = false;
    if (isLive(pick)) {
        // Already chasing this car: restart the hold only. A cut would reset
        // the chase spring to zero lag, which shows as the car jumping back.
        if (shot == Shot::CHASE && subject == pick) { held = 0; return; }
        subject = pick;
        beat |= 1;   // the chase after this battle, so the next battle is still due
        cutTo(Shot::CHASE);
        return;
    }
    bool any = false;
    for (int i = 0; i < n; i++) any = any || live[i];
    // No field (a preview before the demo has cars): only the wide shot has
    // anything to look at.
    if (!any) {
        if (shot != Shot::WIDE) cutTo(Shot::WIDE);
        else held += dt;
        return;
    }
    held += dt;
    const float hold = shot == Shot::CHASE ? COVER_HOLD_CHASE : COVER_HOLD_BATTLE;
    // A shot whose car or fight has left ends at once, and so does one whose
    // lens has no place (LensPlan). PACK's -1 is the whole field, which
    // cannot leave.
    const bool lost = noPlace || (shot == Shot::CHASE && !isLive(subject))
            || (shot == Shot::PACK && subject >= 0 && !isLive(subject));
    // A battle shot does not end on a looping: it waits for the ride to finish.
    if (!lost && (shot == Shot::LEAD || shot == Shot::PACK) && battleOnLoop(cars, live, loops)) return;
    if (shot != Shot::WIDE && held < hold && !lost) return;
    // WIDE gives way to the beat the cycle is on; anything else moves it on.
    if (shot != Shot::WIDE) beat = (beat + 1) % BEATS;
    const Shot next = CYCLE[beat];
    if (next == Shot::CHASE) {
        // The next car in turn: the players' cars when there are any, the
        // whole field when nobody has joined.
        std::vector<int> pool;
        for (int i = 0; i < n; i++) if (live[i] && i < (int) player.size() && player[i]) pool.push_back(i);
        if (pool.empty()) for (int i = 0; i < n; i++) if (live[i]) pool.push_back(i);
        subject = pool[turn++ % pool.size()];
    } else {
        subject = next == Shot::PACK ? packFocus(cars, live) : -1;
    }
    cutTo(next);
}

void Coverage::battleField(const TtpCarInput* cars, std::vector<bool>& live) const {
    if (shot != Shot::PACK || subject < 0) return;
    const float at = cars[subject].trackS;
    for (size_t i = 0; i < live.size(); i++) {
        live[i] = live[i] && std::fabs(cars[i].trackS - at) <= FOLLOW_GAP;
    }
}

bool Coverage::battleOnLoop(const TtpCarInput* cars, const std::vector<bool>& live,
                            const std::vector<LoopShot>& loops) const {
    std::vector<bool> filmed = live;
    battleField(cars, filmed);
    int lead = -1;
    for (size_t i = 0; i < filmed.size(); i++) {
        if (filmed[i] && (lead < 0 || cars[i].trackS > cars[lead].trackS)) lead = (int) i;
    }
    if (lead < 0) return false;
    for (size_t i = 0; i < filmed.size(); i++) {
        if (filmed[i] && cars[i].trackS >= cars[lead].trackS - FOLLOW_GAP && loopAt(loops, cars[i].trackS) >= 0) return true;
    }
    return false;
}

}  // namespace rt
}  // namespace ttp
