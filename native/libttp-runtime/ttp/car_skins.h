// car_skins — what each car may wear: three SKINS of its own, drawn for its
// body. A skin is a list of convex shapes; ttp/car_paint.h cuts them out of the
// car and prints them.
//
// Every number is read off the body in scripts/toy_cars.py, in the kit's frame:
// x across, z back from the nose, y up. A TOP outline is (x, z), a SIDE one
// (z, y) and both flanks wear it, a TAIL one (x, y).
//
// The driver sees the car from behind and above, so a skin has to say what it is
// on the tail, the deck and the roof: `trim` prints on the parts a car wears
// unpainted there (a wing, a tailgate's dark panel, a surfboard). The player's
// colour stays what most of the car is.
//
// The names are protocol CAR_SKINS' rows, in this order.
#pragma once

#include <algorithm>
#include <cmath>
#include <string>
#include <utility>
#include <vector>

namespace ttp {
namespace rt {

// The skins a car has, its own livery (0) among them: the length of every
// protocol CAR_SKINS row. kSkinBare prints nothing on a neutral paint: what a CPU
// races in.
constexpr int kCarSkins = 4;
constexpr int kSkinBare = -1;

namespace carpaint_detail {

// Keeps a*x + b*y + c*z <= d. The kit's frame: +y up, -z the nose.
struct Half { double a, b, c, d; };
enum class Face { TOP, SIDE, TAIL };
// SHADE and TINT are the player's own colour, darker and lighter.
enum class Ink { WHITE, GOLD, DARK, SHADE, TINT };
struct Shape {
    Face face;
    Ink ink;
    std::vector<Half> halves;
    int layer = 0;
    bool trim = false;   // on what the car wears unpainted instead of on the paint
};
constexpr int kLayers = 4;

using Outline = std::vector<std::pair<double, double>>;
constexpr double kPi = 3.14159265358979323846;

// A convex outline in two of the axes, as half-spaces (either winding).
inline std::vector<Half> prism(const Outline& pts, int ax, int ay) {
    double area = 0;
    const size_t n = pts.size();
    for (size_t i = 0; i < n; i++) {
        const auto& p = pts[i];
        const auto& q = pts[(i + 1) % n];
        area += p.first * q.second - q.first * p.second;
    }
    const double s = area < 0 ? -1 : 1;
    std::vector<Half> out;
    for (size_t i = 0; i < n; i++) {
        const auto& p = pts[i];
        const auto& q = pts[(i + 1) % n];
        const double nx = s * (q.second - p.second), ny = s * (p.first - q.first);
        double v[3] = { 0, 0, 0 };
        v[ax] += nx;
        v[ay] += ny;
        out.push_back({ v[0], v[1], v[2], nx * p.first + ny * p.second });
    }
    return out;
}

// --- outlines
inline Outline rect(double x0, double y0, double x1, double y1) {
    return { { x0, y0 }, { x1, y0 }, { x1, y1 }, { x0, y1 } };
}
inline Outline oval(double x, double y, double rx, double ry, int n = 10) {
    Outline o;
    for (int i = 0; i < n; i++) o.push_back({ x + rx * std::cos(2 * kPi * (i + 0.5) / n), y + ry * std::sin(2 * kPi * (i + 0.5) / n) });
    return o;
}
inline Outline disc(double x, double y, double r, int n = 10) { return oval(x, y, r, r, n); }
// `o`, drawn about the origin, turned by `a` and moved to (x, y).
inline Outline placed(Outline o, double x, double y, double a) {
    const double c = std::cos(a), s = std::sin(a);
    for (auto& q : o) q = { x + q.first * c - q.second * s, y + q.first * s + q.second * c };
    return o;
}
inline Outline mirrored(Outline o) {
    for (auto& q : o) q.first = -q.first;
    return o;
}

// What of a convex `o` lies at a*x + b*y <= d.
inline Outline kept(const Outline& o, double a, double b, double d) {
    Outline out;
    for (size_t i = 0; i < o.size(); i++) {
        const auto &p = o[i], &q = o[(i + 1) % o.size()];
        const double dp = a * p.first + b * p.second - d, dq = a * q.first + b * q.second - d;
        if (dp <= 0) out.push_back(p);
        if ((dp < 0 && dq > 0) || (dp > 0 && dq < 0)) {
            const double t = dp / (dp - dq);
            out.push_back({ p.first + (q.first - p.first) * t, p.second + (q.second - p.second) * t });
        }
    }
    return out;
}

// Lays convex shapes on the car; `layer` is the one they go on. Two shapes that
// overlap on one layer must share an ink.
struct Printer {
    std::vector<Shape>& out;
    void lay(Face face, Ink ink, const Outline& o, int layer = 0) const {
        out.push_back({ face, ink, face == Face::SIDE ? prism(o, 2, 1) : face == Face::TOP ? prism(o, 0, 2) : prism(o, 0, 1), layer });
    }
    void top(Ink ink, const Outline& o, int layer = 0) const { lay(Face::TOP, ink, o, layer); }
    void side(Ink ink, const Outline& o, int layer = 0) const { lay(Face::SIDE, ink, o, layer); }
    void tail(Ink ink, const Outline& o, int layer = 0) const { lay(Face::TAIL, ink, o, layer); }
    // The unpainted parts of the car inside the box y0 to y1, z0 to z1.
    void trim(Face face, Ink ink, const Outline& o, int layer, double y0, double y1, double z0, double z1) const {
        lay(face, ink, o, layer);
        Shape& s = out.back();
        s.trim = true;
        for (const Half& h : { Half{ 0, -1, 0, -y0 }, Half{ 0, 1, 0, y1 }, Half{ 0, 0, -1, -z0 }, Half{ 0, 0, 1, z1 } }) s.halves.push_back(h);
    }
};

// --- figures of several shapes. `put` is where they go: (ink, outline, layer).
template <class Put> void both(const Put& put, Ink ink, const Outline& o, int layer) {
    put(ink, o, layer);
    put(ink, mirrored(o), layer);
}
// Five kites off the middle, its point towards `up`.
template <class Put> void star(const Put& put, Ink ink, double x, double y, double r, double up, int layer) {
    const auto at = [&](double rr, double t) { return std::make_pair(x + rr * std::cos(t), y + rr * std::sin(t)); };
    for (int i = 0; i < 5; i++) {
        const double a = up + 2 * kPi * i / 5, h = kPi / 5;
        put(ink, { { x, y }, at(r * 0.45, a - h), at(r, a), at(r * 0.45, a + h) }, layer);
    }
}
// A flame from the line at `from`, its root x0 to x1, licking `len` along the
// second axis and leaning to `tip`; `turned` swaps the axes.
template <class Put> void flame(const Put& put, Ink ink, double x0, double x1, double from, double tip, double len, bool turned, int layer) {
    const double m = (x0 + x1) / 2, w = (x1 - x0) / 2, mid = m - (tip - m) * 0.35, at = from + len * 0.5;
    const auto lick = [&](Outline o) {
        if (turned) for (auto& p : o) std::swap(p.first, p.second);
        put(ink, o, layer);
    };
    lick({ { x0, from }, { x1, from }, { mid + w * 0.62, at }, { mid - w * 0.62, at } });
    lick({ { mid - w * 0.62, at }, { mid + w * 0.62, at }, { tip, from + len } });
}
// The same numbers on every machine, for what has to look scattered.
struct Dice {
    unsigned seed;
    double operator()() { seed = seed * 1103515245u + 12345u; return ((seed >> 16) & 1023) / 1023.0; }
};

// --- Dash: a hood with a scoop, a fastback, a wing, a dark panel between the lamps
inline void dash_skins(int skin, const Printer& p) {
    const auto top = [&](Ink ink, const Outline& o, int layer) { p.top(ink, o, layer); };
    const auto panel = [&](Ink ink, const Outline& o, int layer) {   // between the lamps
        p.trim(Face::TAIL, ink, o, layer, 0.17, 0.27, 0.4, 0.415);
        for (const double m : { -1.0, 1.0 }) p.out.back().halves.push_back({ m, 0, 0, 0.06 });
    };
    if (skin == 1) {   // stripes: the endurance racer's, one broad and two fine, over the whole car
        const auto run = [&](const auto& put, double a, double b) {
            both(put, Ink::GOLD, { { 0.064, a }, { 0.077, a }, { 0.077, b }, { 0.064, b } }, 0);
            put(Ink::WHITE, rect(-0.05, a, 0.05, b), 0);
        };
        run(top, -1, 1);
        run([&](Ink ink, const Outline& o, int layer) { p.tail(ink, o, layer); }, 0, 1);
        panel(Ink::WHITE, rect(-0.05, 0, 0.05, 1), 0);
        p.side(Ink::WHITE, rect(-0.5, 0.16, 0.5, 0.186), 0);
        p.side(Ink::GOLD, rect(-0.5, 0.194, 0.5, 0.202), 0);
        p.side(Ink::WHITE, disc(0, 0.203, 0.05, 12), 1);
        p.side(Ink::DARK, disc(0, 0.203, 0.034, 12), 2);
        p.side(Ink::WHITE, disc(0, 0.203, 0.02, 10), 3);
    } else if (skin == 2) {   // falcon: the bird on the rear window, its wings spread off the scoop and swept down the flanks
        const auto feather = [&](const auto& put, double x, double y, double a, double len, double w, Ink ink, int layer) {
            put(ink, placed({ { 0, -w * 0.4 }, { len * 0.7, -w }, { len, 0 }, { len * 0.7, w }, { 0, w * 0.4 } }, x, y, a), layer);
        };
        const auto pair = [&](Ink ink, const Outline& o, int layer) { both(top, ink, o, layer); };
        for (int i = 0; i < 3; i++) {
            const double z = -0.33 + 0.05 * i, len = 0.125 - 0.018 * i;
            feather(pair, 0.034, z, 0.42, len + 0.012, 0.022, Ink::DARK, 0);
            feather(pair, 0.034, z, 0.42, len, 0.0145, i == 2 ? Ink::GOLD : Ink::WHITE, 1);
        }
        const auto glass = [&](Ink ink, const Outline& o, int layer) { p.trim(Face::TOP, ink, o, layer, 0.325, 0.4, 0.122, 0.232); };
        for (int i = 0; i < 3; i++) {
            const double z = 0.142 + 0.021 * i, w = 0.112 - 0.026 * i;
            both(glass, i == 2 ? Ink::GOLD : Ink::WHITE, { { 0, z }, { w, z + 0.012 - 0.004 * i }, { w - 0.016, z + 0.027 - 0.003 * i }, { 0, z + 0.017 } }, 0);
        }
        glass(Ink::WHITE, { { -0.014, 0.14 }, { 0, 0.124 }, { 0.014, 0.14 }, { 0.014, 0.19 }, { 0.026, 0.226 }, { -0.026, 0.226 }, { -0.014, 0.19 } }, 1);
        for (int i = 0; i < 4; i++) {   // the wing's trailing edge
            const double x = 0.02 + 0.04 * i;
            pair(i & 1 ? Ink::GOLD : Ink::WHITE, { { x - 0.017, 0.345 }, { x + 0.017, 0.345 }, { x + 0.017, 0.38 }, { x, 0.408 }, { x - 0.017, 0.38 } }, 0);
        }
        const auto flank = [&](Ink ink, const Outline& o, int layer) { p.side(ink, o, layer); };
        for (int i = 0; i < 4; i++) {
            const double a = 0.52 - 0.17 * i, len = 0.13 + 0.03 * i;
            feather(flank, -0.12, 0.168, a, len + 0.012, 0.016, Ink::DARK, i & 1);
            feather(flank, -0.12, 0.168, a, len, 0.0105, i == 0 ? Ink::GOLD : Ink::WHITE, 2 + (i & 1));
        }
        for (int i = -1; i <= 1; i++) {
            const double x = i * 0.034, y = i ? 0.196 : 0.182;
            panel(i ? Ink::GOLD : Ink::WHITE, { { x - 0.014, 0.256 }, { x + 0.014, 0.256 }, { x + 0.014, y + 0.014 }, { x, y }, { x - 0.014, y + 0.014 } }, 0);
        }
    } else {   // finish: the chequered flag, breaking up towards the nose
        const double a = 0.056;
        for (int j = -7; j <= 7; j++) {
            for (int i = -3; i <= 3; i++) {
                if ((i + j) & 1) continue;
                const double z = j * a + 0.012, in = a * (0.5 - 0.3 * std::max(0.0, std::min(1.0, (0.12 - z) / 0.45)));
                p.top(Ink::WHITE, rect(i * a - in, z - in, i * a + in, z + in), 0);
            }
            for (int i = 0; i < 2; i++) {
                if ((i + j) & 1) continue;
                const double z = j * a + 0.012, in = 0.05 * (0.5 - 0.3 * std::max(0.0, std::min(1.0, (0.12 - z) / 0.45)));
                p.side(Ink::WHITE, rect(z - in, 0.175 + i * 0.05 - in, z + in, 0.175 + i * 0.05 + in), 0);
            }
        }
        for (int i = -1; i <= 1; i++) for (int j = 0; j < 2; j++) {
            if (!((i + j) & 1)) panel(Ink::WHITE, rect((i - 0.5) * 0.038, 0.179 + j * 0.038, (i + 0.5) * 0.038, 0.217 + j * 0.038), 0);
        }
    }
}

// --- Bolt: its wing and its deck are what the driver sees
inline void bolt_skins(int skin, const Printer& p) {
    const auto wing = [&](Face face, Ink ink, const Outline& o, int layer) {   // between its two fins
        p.trim(face, ink, o, layer, 0.35, 0.42, 0.34, 0.46);
        for (const double m : { -1.0, 1.0 }) p.out.back().halves.push_back({ m, 0, 0, 0.176 });
    };
    const auto top = [&](Ink ink, const Outline& o, int layer) { p.top(ink, o, layer); };
    if (skin == 1) {   // shark: jaws on the hood and along the wing, gills behind, a white belly
        p.top(Ink::DARK, { { -0.135, -0.35 }, { 0.135, -0.35 }, { 0.15, -0.285 }, { 0.08, -0.262 }, { -0.08, -0.262 }, { -0.15, -0.285 } }, 0);
        for (int i = 0; i < 6; i++) {
            const double x = -0.125 + 0.05 * i, back = -0.262 - 0.0035 * std::abs(i - 2.5) * std::abs(i - 2.5);
            p.top(Ink::WHITE, { { x - 0.023, -0.352 }, { x + 0.023, -0.352 }, { x, -0.314 } }, 1);
            if (i < 5) p.top(Ink::WHITE, { { x + 0.003, back }, { x + 0.047, back }, { x + 0.025, back - 0.036 } }, 1);
        }
        both(top, Ink::WHITE, { { 0.05, -0.2 }, { 0.125, -0.245 }, { 0.13, -0.205 }, { 0.1, -0.185 } }, 1);
        both(top, Ink::DARK, disc(0.104, -0.212, 0.014, 8), 2);
        // the back: a darker saddle and three gills a side
        p.top(Ink::SHADE, { { -0.075, 0.1 }, { 0.075, 0.1 }, { 0.11, 0.3 }, { 0.075, 0.5 }, { -0.075, 0.5 }, { -0.11, 0.3 } }, 0);
        for (int i = 0; i < 3; i++) {
            const double z = 0.2 + 0.062 * i;
            both(top, Ink::DARK, { { 0.075, z }, { 0.2, z - 0.05 }, { 0.2, z - 0.024 }, { 0.08, z + 0.02 } }, 1);
            const double g = -0.07 + 0.05 * i;
            p.side(Ink::DARK, { { g, 0.165 }, { g + 0.014, 0.165 }, { g + 0.036, 0.222 }, { g + 0.022, 0.222 } }, 1);
        }
        p.side(Ink::WHITE, { { -0.5, 0.05 }, { 0.5, 0.05 }, { 0.5, 0.125 }, { 0.05, 0.15 }, { -0.5, 0.135 } }, 0);
        p.tail(Ink::WHITE, rect(-0.3, 0, 0.3, 0.135), 0);
        for (int i = 0; i < 7; i++) {
            const double x = -0.15 + 0.05 * i;
            wing(Face::TOP, Ink::WHITE, { { x - 0.024, 0.46 }, { x + 0.024, 0.46 }, { x, 0.378 } }, 0);
        }
        wing(Face::TAIL, Ink::WHITE, rect(-0.174, 0.3, 0.174, 0.5), 0);
    } else if (skin == 2) {   // voltage: the nose and sills dipped in carbon, a live gold edge on them, bolts down the deck and warning tape on the wing
        const struct { Ink ink; double off, grow; } coats[] = { { Ink::WHITE, 0.022, 0.011 }, { Ink::GOLD, 0.014, 0.004 }, { Ink::DARK, 0, 0 } };
        for (int c = 0; c < 3; c++) {
            const double g = coats[c].off;
            for (int i = 0; i < 6; i++) {
                const double a = i & 1 ? 0.055 : 0, b = 0.055 - a, x0 = -0.21 + 0.07 * i, z0 = -0.2 + 0.07 * i;
                p.top(coats[c].ink, { { x0, -0.6 }, { x0 + 0.07, -0.6 }, { x0 + 0.07, -0.31 + b + g }, { x0, -0.31 + a + g } }, c);
                p.side(coats[c].ink, { { z0, 0 }, { z0 + 0.07, 0 }, { z0 + 0.07, 0.14 + b * 0.8 + g }, { z0, 0.14 + a * 0.8 + g } }, c);
            }
        }
        const struct { Ink ink; double grow; } bolt[] = { { Ink::DARK, 0.012 }, { Ink::GOLD, 0.002 }, { Ink::WHITE, -0.008 } };
        for (int c = 0; c < 3; c++) {
            const double g = bolt[c].grow;
            both(top, bolt[c].ink, { { 0.052 - g, 0.12 }, { 0.1 + g, 0.12 }, { 0.142 + g, 0.29 + g }, { 0.092 - g, 0.29 + g } }, c);
            both(top, bolt[c].ink, { { 0.058 - g, 0.262 - g }, { 0.106 + g, 0.262 - g }, { 0.134 + g * 0.4, 0.44 + g }, { 0.128 - g * 0.4, 0.44 + g } }, c);
        }
        for (int i = 0; i < 5; i++) {
            const double x = -0.2 + 0.08 * i;
            wing(Face::TOP, Ink::GOLD, { { x, 0.46 }, { x + 0.04, 0.46 }, { x + 0.075, 0.34 }, { x + 0.035, 0.34 } }, 0);
            wing(Face::TAIL, Ink::GOLD, { { x - 0.012, 0.35 }, { x + 0.028, 0.35 }, { x + 0.046, 0.42 }, { x + 0.006, 0.42 } }, 0);
        }
    } else {   // comet: it lands on the hood and trails over the whole car, thinning into stars
        const struct { double x, w, over, to; Ink ink; int layer; } trails[] = {   // fanned out of the head, round the canopy
            { 0.0, 0.05, 0.0, 0.1, Ink::WHITE, 2 }, { 0.036, 0.042, 0.105, 0.44, Ink::GOLD, 1 }, { 0.06, 0.02, 0.165, 0.3, Ink::WHITE, 2 } };
        for (const auto& t : trails) {
            both(top, Ink::SHADE, { { t.x - t.w - 0.01, -0.3 }, { t.x + t.w + 0.01, -0.3 }, { t.over + 0.012, t.to + 0.05 }, { t.over - 0.012, t.to + 0.05 } }, 0);
            both(top, t.ink, { { t.x - t.w, -0.3 }, { t.x + t.w, -0.3 }, { t.over, t.to } }, t.layer);
        }
        p.top(Ink::GOLD, disc(0, -0.3, 0.082, 12), 1);
        p.top(Ink::WHITE, disc(0, -0.3, 0.06, 12), 2);
        const struct { double x, z, r; } stars[] = { { 0, 0.36, 0.045 }, { -0.12, 0.38, 0.026 }, { 0.125, 0.36, 0.022 }, { 0.09, 0.22, 0.02 }, { -0.085, 0.24, 0.018 } };
        for (const auto& t : stars) star(top, Ink::WHITE, t.x, t.z, t.r, -kPi / 2, 2);
        p.side(Ink::GOLD, disc(-0.09, 0.175, 0.045), 1);
        p.side(Ink::WHITE, disc(-0.09, 0.175, 0.031), 2);
        p.side(Ink::GOLD, { { -0.09, 0.13 }, { -0.09, 0.22 }, { 0.34, 0.2 } }, 1);
        p.side(Ink::WHITE, { { -0.09, 0.146 }, { -0.09, 0.204 }, { 0.2, 0.19 } }, 2);
        wing(Face::TOP, Ink::GOLD, { { -0.13, 0.372 }, { -0.13, 0.448 }, { 0.17, 0.415 }, { 0.17, 0.405 } }, 0);
        wing(Face::TOP, Ink::WHITE, { { -0.13, 0.386 }, { -0.13, 0.434 }, { 0.08, 0.413 }, { 0.08, 0.407 } }, 1);
        wing(Face::TOP, Ink::GOLD, disc(-0.13, 0.41, 0.036), 0);
        wing(Face::TOP, Ink::WHITE, disc(-0.13, 0.41, 0.024), 1);
    }
}

// --- Carve: a long flat hood, louvres down the sail, a spoiler across the tail
inline void carve_skins(int skin, const Printer& p) {
    if (skin == 1) {   // tiger: claw marks in from both sides, each with its own shade behind it
        for (int k = 0; k < 9; k++) {
            const double z = -0.41 + 0.1 * k + (k % 3 - 1) * 0.014, reach = k & 1 ? 0.06 : 0.012;
            for (const double m : { -1.0, 1.0 }) {
                const auto claw = [&](double grow) {
                    return Outline{ { m * 0.3, z - 0.032 - grow }, { m * 0.3, z + 0.026 + grow }, { m * (reach + 0.06), z + 0.04 + grow }, { m * (reach - grow), z + 0.052 }, { m * (reach + 0.06), z + 0.014 - grow } };
                };
                p.top(Ink::SHADE, claw(0.012), 0);
                p.top(Ink::DARK, claw(0), 1);
            }
            const double low = k & 1 ? 0.156 : 0.189;
            p.side(Ink::SHADE, { { z - 0.045, 0.5 }, { z + 0.04, 0.5 }, { z + 0.038, 0.23 }, { z + 0.02, low - 0.014 }, { z - 0.02, 0.23 } }, 0);
            p.side(Ink::DARK, { { z - 0.032, 0.5 }, { z + 0.026, 0.5 }, { z + 0.028, 0.23 }, { z + 0.02, low }, { z - 0.008, 0.23 } }, 1);
        }
        for (const double m : { -1.0, 1.0 }) {   // down the spoiler's face
            for (int k = 0; k < 3; k++) p.tail(Ink::DARK, { { m * (0.03 + 0.05 * k), 0.36 }, { m * (0.056 + 0.05 * k), 0.36 }, { m * (0.036 + 0.05 * k), 0.306 } }, 0);
        }
    } else if (skin == 2) {   // koi: scales in rows from the nose to the tail, a carp's white patches over them and a few gold
        const double a = 0.052, b = 0.046;
        const auto scale = [&](double x, double y, double k) {   // pointed at the head, round behind
            return Outline{ { x - 0.4 * a * k, y - 0.3 * b * k }, { x, y - 0.5 * b * k }, { x + 0.4 * a * k, y - 0.3 * b * k }, { x + 0.42 * a * k, y + 0.12 * b * k }, { x + 0.2 * a * k, y + 0.44 * b * k }, { x - 0.2 * a * k, y + 0.44 * b * k }, { x - 0.42 * a * k, y + 0.12 * b * k } };
        };
        const auto ink = [](double u, double v) {
            const double at = std::sin(u * 14 + 0.9) + std::sin(v * 13 + u * 9 + 0.9);
            return at > 0.55 ? Ink::WHITE : at > 0.25 ? Ink::GOLD : Ink::SHADE;
        };
        for (int j = -9; j <= 9; j++) {
            for (int i = -3; i <= 3; i++) {
                const double x = (i + (j & 1 ? 0.5 : 0)) * a, z = j * b;
                p.top(ink(x, z), scale(x, z, 1), 0);
            }
            for (int i = 0; i < 3; i++) {
                const double z = (j + (i & 1 ? 0.5 : 0)) * b, y = 0.17 + i * 0.038;
                Outline o = scale(0, 0, 0.9);
                for (auto& q : o) q = { z + q.second, y + q.first * 0.8 };
                p.side(ink(0.2 - y, z), o, 0);
            }
        }
    } else {   // splinter: shards thrown across the car from either side, over two broad facets
        const struct { Outline o; Ink ink; int layer; } shards[] = {
            { { { -0.2, 0.5 }, { 0.04, 0.5 }, { -0.2, -0.1 } }, Ink::SHADE, 0 }, { { { 0.2, 0.1 }, { 0.2, -0.45 }, { -0.03, -0.14 } }, Ink::TINT, 0 },
            { { { 0.2, 0.33 }, { 0.2, 0.21 }, { -0.11, 0.04 } }, Ink::WHITE, 1 }, { { { -0.2, 0.31 }, { -0.2, 0.2 }, { 0.09, 0.1 } }, Ink::DARK, 2 },
            { { { 0.2, -0.05 }, { 0.2, -0.12 }, { -0.07, -0.28 } }, Ink::WHITE, 1 }, { { { -0.2, -0.13 }, { -0.2, -0.21 }, { 0.08, -0.37 } }, Ink::DARK, 2 },
            { { { -0.2, -0.27 }, { -0.2, -0.31 }, { 0.0, -0.41 } }, Ink::GOLD, 1 }, { { { 0.2, 0.44 }, { 0.07, 0.44 }, { 0.12, 0.34 } }, Ink::GOLD, 1 }, { { { -0.17, 0.44 }, { -0.1, 0.44 }, { -0.05, 0.34 } }, Ink::WHITE, 1 } };
        for (const auto& s : shards) p.top(s.ink, s.o, s.layer);
        p.tail(Ink::WHITE, { { -0.17, 0.36 }, { -0.1, 0.36 }, { -0.145, 0.29 } }, 0);
        p.tail(Ink::GOLD, { { 0.07, 0.36 }, { 0.2, 0.36 }, { 0.13, 0.29 } }, 0);
        const struct { double y0, y1, z, tip, at; Ink ink; int layer; } cuts[] = {
            { 0.15, 0.27, 0.45, 0.16, -0.36, Ink::SHADE, 0 }, { 0.2, 0.245, 0.2, 0.19, -0.2, Ink::WHITE, 1 },
            { 0.14, 0.185, 0.2, 0.175, -0.13, Ink::DARK, 1 }, { 0.255, 0.285, 0.3, 0.245, -0.1, Ink::GOLD, 1 } };
        for (const auto& s : cuts) p.side(s.ink, { { s.z, s.y0 }, { s.z, s.y1 }, { s.at, s.tip } }, s.layer);
    }
}

// --- Rumble: a slate hood, an open tub, the spare on its tail with a dark cover
inline void rumble_skins(int skin, const Printer& p) {
    const auto hood = [&](Ink ink, const Outline& o, int layer) { p.trim(Face::TOP, ink, o, layer, 0.29, 0.31, -0.42, -0.13); };
    const auto cover = [&](Ink ink, const Outline& o, int layer) { p.trim(Face::TAIL, ink, o, layer, 0.18, 0.37, 0.45, 0.47); };
    const double cy = 0.275;   // the cover's middle; it is 0.076 across
    if (skin == 1) {   // camo: patches of the player's own colour, light and dark, a few near black, and an army star
        Dice next{ 7 };
        const auto patch = [&](const auto& put, double x, double y, double r, Ink ink, int layer) {
            const double squash = 0.55 + 0.3 * next();
            put(ink, placed(oval(0, 0, r, r * squash, 7), x, y, next() * kPi), layer);
        };
        const auto top = [&](Ink ink, const Outline& o, int layer) { p.top(ink, o, layer); hood(ink, o, layer); };
        const auto side = [&](Ink ink, const Outline& o, int layer) { p.side(ink, o, layer); };
        const auto tail = [&](Ink ink, const Outline& o, int layer) { p.tail(ink, o, layer); };
        const Ink inks[] = { Ink::SHADE, Ink::TINT, Ink::DARK };
        for (int k = 0; k < 3; k++) {
            const int rows = k == 2 ? 4 : 5;
            for (int j = 0; j < rows; j++) {
                for (int i = 0; i < 3; i++) {
                    patch(top, -0.15 + 0.15 * i + (next() - 0.5) * 0.08, -0.38 + 0.84 * (j + 0.5 * (k & 1) + 0.2) / rows + (next() - 0.5) * 0.07, k == 2 ? 0.036 : 0.075, inks[k], k);
                }
                patch(side, -0.38 + 0.8 * (j + 0.35 * k) / rows, 0.18 + 0.13 * next(), k == 2 ? 0.036 : 0.066, inks[k], k);
                if (j < 4) patch(tail, -0.15 + 0.1 * j + 0.03 * k, 0.18 + 0.13 * next(), k == 2 ? 0.03 : 0.05, inks[k], k);
            }
        }
        star(hood, Ink::WHITE, 0, -0.27, 0.07, -kPi / 2, 3);
        star(side, Ink::WHITE, 0, 0.232, 0.052, kPi / 2, 3);
        cover(Ink::WHITE, disc(0, cy, 0.072, 14), 0);
        cover(Ink::DARK, disc(0, cy, 0.062, 14), 1);
        star(cover, Ink::WHITE, 0, cy, 0.056, kPi / 2, 2);
    } else if (skin == 2) {   // zebra: white stripes breaking from the back and tapering down the flanks
        for (int k = 0; k < 10; k++) {
            const double z = -0.4 + 0.088 * k, w = 0.017 + 0.004 * (k % 3), bend = 0.03;
            for (const double m : { -1.0, 1.0 }) {
                const Outline half{ { 0, z - w - (k % 2 ? 0 : 0.01) }, { m * 0.09, z - w * 0.9 + bend * 0.5 }, { m * 0.3, z - w * 0.4 + bend * 2.6 }, { m * 0.3, z + w * 0.7 + bend * 2.6 }, { m * 0.09, z + w + bend * 0.5 }, { 0, z + w * 0.6 } };
                // two halves of a chevron with a knee in them, each cut where it folds
                const Outline in{ half[0], half[1], half[4], half[5] }, out{ half[1], half[2], half[3], half[4] };
                for (const Outline& o : { in, out }) { p.top(Ink::WHITE, o, 0); hood(Ink::WHITE, o, 0); }
            }
            const double s = z + 0.04, low = k & 1 ? 0.15 : 0.2;
            p.side(Ink::WHITE, { { s - w, 0.33 }, { s + w, 0.33 }, { s + w * 0.9 + 0.012, 0.25 }, { s + 0.03, low }, { s - w * 0.7 + 0.012, 0.25 } }, 0);
        }
        for (int k = 0; k < 3; k++) for (const double m : { -1.0, 1.0 }) {
            const double y = cy + 0.044 - 0.04 * k;
            cover(Ink::WHITE, { { m * 0.09, y + 0.03 }, { m * 0.09, y + 0.008 }, { m * 0.012, y - 0.014 }, { m * 0.02, y + 0.002 } }, 0);
            p.tail(Ink::WHITE, { { m * 0.2, 0.3 - 0.05 * k }, { m * 0.2, 0.278 - 0.05 * k }, { m * 0.06, 0.28 - 0.05 * k } }, 0);
        }
    } else {   // dino: plates down its back, spots, a pale belly, and its footprint on the spare
        for (int i = 0; i < 5; i++) {
            const double z = -0.375 + 0.056 * i, r = 0.032 + 0.004 * i;
            hood(Ink::DARK, { { -r * 1.0, z + 0.026 }, { 0, z - 0.034 }, { r * 1.0, z + 0.026 }, { 0, z + 0.04 } }, 0);
            hood(Ink::GOLD, { { -r * 0.72, z + 0.02 }, { 0, z - 0.024 }, { r * 0.72, z + 0.02 }, { 0, z + 0.03 } }, 1);
        }
        const struct { double x, z, r; } spots[] = { { 0.092, -0.345, 0.027 }, { 0.09, -0.21, 0.034 }, { 0.125, -0.06, 0.034 }, { 0.12, 0.14, 0.032 }, { 0.125, 0.235, 0.03 }, { 0.118, 0.34, 0.034 } };
        const auto top = [&](Ink ink, const Outline& o, int layer) { p.top(ink, o, layer); hood(ink, o, layer); };
        for (const auto& s : spots) { both(top, Ink::SHADE, disc(s.x, s.z, s.r, 9), 0); both(top, Ink::TINT, disc(s.x - 0.004, s.z - 0.004, s.r * 0.5, 8), 1); }
        for (int i = 0; i < 14; i++) {   // the belly's edge, scale by scale
            const double z = -0.39 + 0.062 * i;
            p.side(Ink::WHITE, { { z - 0.033, 0.1 }, { z - 0.029, 0.178 }, { z, 0.203 }, { z + 0.029, 0.178 }, { z + 0.033, 0.1 } }, 0);
        }
        const struct { double z, y, r; } marks[] = { { -0.075, 0.268, 0.032 }, { 0.005, 0.248, 0.036 }, { 0.085, 0.272, 0.032 }, { -0.34, 0.25, 0.028 }, { -0.22, 0.252, 0.032 }, { 0.17, 0.29, 0.026 } };
        for (const auto& s : marks) { p.side(Ink::SHADE, disc(s.z, s.y, s.r, 9), 1); p.side(Ink::TINT, disc(s.z, s.y + 0.004, s.r * 0.5, 8), 2); }
        cover(Ink::GOLD, oval(0, cy - 0.036, 0.021, 0.026, 10), 0);
        for (int i = -1; i <= 1; i++) {   // three toes, a claw on each
            const double a = -i * 0.85, reach = i ? 0.066 : 0.072;
            cover(Ink::GOLD, placed({ { -0.01, 0 }, { 0.01, 0 }, { 0.0155, reach * 0.55 }, { 0.009, reach * 0.8 }, { -0.009, reach * 0.8 }, { -0.0155, reach * 0.55 } }, i * 0.006, cy - 0.034, a), 0);
            cover(Ink::WHITE, placed({ { -0.008, reach * 0.88 }, { 0.008, reach * 0.88 }, { 0, reach * 1.35 } }, i * 0.006, cy - 0.034, a), 0);
        }
    }
}

// --- Ace: a bare metal hood and a tail drawn to a point, which is what a driver sees
inline void ace_skins(int skin, const Printer& p) {
    const auto hood = [&](Ink ink, const Outline& o, int layer) {   // ahead of its strap
        p.trim(Face::TOP, ink, o, layer, 0.2, 0.3, -0.39, -0.202);
        for (const double m : { -1.0, 1.0 }) p.out.back().halves.push_back({ m, 0, 0, 0.112 });
    };
    const auto hoodSide = [&](Ink ink, const Outline& o, int layer) {
        p.trim(Face::SIDE, ink, o, layer, 0.1, 0.27, -0.39, -0.202);
        for (const double m : { -1.0, 1.0 }) p.out.back().halves.push_back({ m, 0, 0, 0.113 });
    };
    const auto band = [&](Ink ink, double z0, double z1, int layer) {
        p.top(ink, rect(-0.2, z0, 0.2, z1), layer);
        p.side(ink, rect(z0, 0, z1, 0.5), layer);
        hood(ink, rect(-0.2, z0, 0.2, z1), layer);
        hoodSide(ink, rect(z0, 0, z1, 0.5), layer);
    };
    const double cz = 0.262, lean = 0.85;   // where the number was, on a tail sloping that much
    if (skin == 1) {   // aviator: a fighter's bands round the tail and the shoulders, a roundel between them, wings on the door
        band(Ink::WHITE, 0.335, 0.425, 0);
        band(Ink::DARK, 0.352, 0.372, 1);
        band(Ink::DARK, 0.39, 0.41, 1);
        band(Ink::WHITE, -0.13, -0.06, 0);
        band(Ink::DARK, -0.108, -0.082, 1);
        band(Ink::GOLD, -0.39, -0.33, 0);
        const struct { Ink ink; double r; } rings[] = { { Ink::WHITE, 0.056 }, { Ink::SHADE, 0.044 }, { Ink::WHITE, 0.028 }, { Ink::GOLD, 0.016 } };
        for (int i = 0; i < 4; i++) p.top(rings[i].ink, oval(0, cz, rings[i].r, rings[i].r * lean, 14), i);
        for (int i = 0; i < 3; i++) {
            const double y = 0.212 - 0.02 * i, w = 0.062 - 0.013 * i;
            for (const double m : { -1.0, 1.0 }) p.side(Ink::GOLD, { { 0.055 + m * 0.014, y - 0.007 }, { 0.055 + m * 0.014, y + 0.007 }, { 0.055 + m * w, y + 0.009 }, { 0.055 + m * (w - 0.008), y - 0.004 } }, 0);
        }
        p.side(Ink::WHITE, disc(0.055, 0.194, 0.019, 10), 1);
    } else if (skin == 2) {   // bumblebee: dark bands with a gold edge to each, two wings folded back and a sting
        const struct { double z, w; } bands[] = { { -0.1, 0.034 }, { 0.02, 0.034 }, { 0.225, 0.026 }, { 0.315, 0.024 } };
        for (const auto& b : bands) {
            band(Ink::GOLD, b.z - b.w - 0.009, b.z + b.w + 0.009, 0);
            band(Ink::DARK, b.z - b.w, b.z + b.w, 1);
        }
        band(Ink::DARK, 0.412, 0.5, 0);
        band(Ink::GOLD, -0.36, -0.33, 0);
        band(Ink::GOLD, -0.29, -0.26, 0);
        const auto top = [&](Ink ink, const Outline& o, int layer) { p.top(ink, o, layer); };
        both(top, Ink::WHITE, placed({ { -0.012, 0 }, { 0.012, 0 }, { 0.03, 0.075 }, { 0.02, 0.115 }, { 0, 0.128 }, { -0.02, 0.115 }, { -0.03, 0.075 } }, 0.018, 0.185, -0.3), 2);
    } else {   // spades: the ace itself on the tail, the other suits down the side
        const auto spade = [&](const auto& put, double x, double y, double r, double up, double k, Ink ink, int layer) {
            const auto at = [&](double u, double v) { return std::make_pair(x + u * r, y + up * v * r * k); };
            put(ink, { at(-0.86, -0.12), at(0, 1.0), at(0.86, -0.12), at(0, -0.3) }, layer);
            for (const double m : { -1.0, 1.0 }) put(ink, oval(x + m * 0.46 * r, y - up * 0.26 * r * k, 0.42 * r, 0.42 * r * k, 10), layer);
            put(ink, { at(-0.1, -0.2), at(0.1, -0.2), at(0.34, -0.92), at(-0.34, -0.92) }, layer);
        };
        const auto top = [&](Ink ink, const Outline& o, int layer) { p.top(ink, o, layer); };
        const auto side = [&](Ink ink, const Outline& o, int layer) { p.side(ink, o, layer); };
        top(Ink::WHITE, { { -0.052, 0.19 }, { 0.052, 0.19 }, { 0.056, 0.2 }, { 0.046, 0.33 }, { 0.038, 0.338 }, { -0.038, 0.338 }, { -0.046, 0.33 }, { -0.056, 0.2 } }, 0);
        spade(top, 0, 0.262, 0.044, -1, 1.12, Ink::DARK, 1);
        side(Ink::WHITE, rect(-0.115, 0.135, -0.05, 0.225), 0);
        side(Ink::WHITE, rect(-0.025, 0.135, 0.04, 0.225), 0);
        side(Ink::WHITE, rect(0.065, 0.135, 0.13, 0.225), 0);
        spade(side, -0.0825, 0.18, 0.026, 1, 1.2, Ink::DARK, 1);
        side(Ink::GOLD, { { -0.015, 0.18 }, { 0.0075, 0.212 }, { 0.03, 0.18 }, { 0.0075, 0.148 } }, 1);
        for (const double m : { -1.0, 1.0 }) side(Ink::DARK, disc(0.0975 + m * 0.012, 0.172, 0.0115, 9), 1);   // clubs
        side(Ink::DARK, disc(0.0975, 0.193, 0.0125, 9), 1);
        side(Ink::DARK, { { 0.0935, 0.18 }, { 0.1015, 0.18 }, { 0.108, 0.15 }, { 0.087, 0.15 } }, 1);
        band(Ink::GOLD, -0.39, -0.365, 0);
        spade(hood, 0, -0.29, 0.05, -1, 1.1, Ink::DARK, 0);
        band(Ink::WHITE, 0.375, 0.392, 0);
        band(Ink::GOLD, 0.405, 0.42, 0);
    }
}

// --- Skip: its board, its bench and the bars of its cage
inline void skip_skins(int skin, const Printer& p) {
    // The board lies nine degrees across the car: u over it, v from its middle to its tail.
    const auto board = [&](Ink ink, Outline o, int layer) {
        const double c = std::cos(kPi / 20), s = std::sin(kPi / 20);
        for (auto& q : o) q = { 0.012 + q.first * c + q.second * s, 0.07 + q.second * c - q.first * s };
        p.trim(Face::TOP, ink, o, layer, 0.43, 0.45, -1, 1);
    };
    const auto bench = [&](Ink ink, const Outline& o, int layer) { p.trim(Face::TAIL, ink, o, layer, 0.26, 0.37, 0.13, 0.19); };
    const auto cage = [&](Ink ink, double z0, double z1, int layer) {
        for (const double m : { -1.0, 1.0 }) p.top(ink, { { m * 0.1, z0 }, { m * 0.2, z0 }, { m * 0.2, z1 }, { m * 0.1, z1 } }, layer);
    };
    if (skin == 1) {   // big wave: two swells with foam on them, rolling up the hood, the doors, the bench and the board
        const auto swell = [&](const auto& put, double at, double up, double half, double r, Ink water, int layer) {
            const int n = (int) std::ceil(half / (r * 1.7));
            for (int c = 0; c < 2; c++) {
                const Ink ink = c ? water : Ink::WHITE;
                const double y = at - up * c * r * 0.5;
                put(ink, rect(-half, y - up * (c ? 0.6 : r), half, y), layer + c);   // the foam only as deep as it shows
                for (int i = -n; i <= n; i++) put(ink, disc(i * r * 1.7 + (layer ? r * 0.85 : 0), y, r, 12), layer + c);
            }
        };
        const auto sea = [&](const auto& put, double first, double second, double up, double half, double r) {
            swell(put, first, up, half, r, Ink::TINT, 0);
            swell(put, second, up, half, r, Ink::SHADE, 2);
        };
        sea([&](Ink ink, const Outline& o, int layer) {
            Outline c = o;   // off the bars of the cage behind
            for (auto& q : c) q.second = std::min(q.second, -0.052);
            p.top(ink, c, layer);
        }, -0.275, -0.165, -1, 0.2, 0.056);
        sea([&](Ink ink, const Outline& o, int layer) { p.side(ink, o, layer); }, 0.2, 0.145, 1, 0.22, 0.042);   // from wheel to wheel
        sea(board, -0.02, 0.13, -1, 0.09, 0.042);
        sea(bench, 0.322, 0.28, 1, 0.14, 0.034);
        cage(Ink::WHITE, 0.2, 0.225, 0);
        cage(Ink::SHADE, 0.225, 0.5, 0);
    } else if (skin == 2) {   // aloha: hibiscus and leaves, as on the shirt
        const auto flower = [&](const auto& put, double x, double y, double r, double turn) {
            for (int i = 0; i < 2; i++) {   // leaves
                const double a = turn + 0.6 + i * kPi * 0.86, c = std::cos(a), s = std::sin(a);
                const auto at = [&](double u, double v) { return std::make_pair(x + u * c - v * s, y + u * s + v * c); };
                put(Ink::SHADE, Outline{ at(r * 0.3, -r * 0.1), at(r * 1.05, -r * 0.36), at(r * 1.7, 0), at(r * 1.05, r * 0.36), at(r * 0.3, r * 0.1) }, 0);
            }
            for (int i = 0; i < 5; i++) {
                const double a = turn + 2 * kPi * i / 5, c = std::cos(a), s = std::sin(a);
                const auto at = [&](double u, double v) { return std::make_pair(x + r * (u * c - v * s), y + r * (u * s + v * c)); };
                put(Ink::WHITE, Outline{ at(0, 0), at(0.45, -0.34), at(0.85, -0.36), at(1, 0), at(0.85, 0.36), at(0.45, 0.34) }, 1);
            }
            put(Ink::GOLD, disc(x, y, r * 0.3, 8), 2);
        };
        const auto hood = [&](Ink ink, const Outline& o, int layer) { p.top(ink, o, layer); };
        const auto door = [&](Ink ink, const Outline& o, int layer) { p.side(ink, o, layer); };
        flower(hood, 0.045, -0.225, 0.075, 0.3);
        flower(hood, -0.085, -0.15, 0.048, 1.1);
        flower(hood, -0.045, -0.335, 0.04, 0.7);
        flower(door, -0.015, 0.2, 0.054, 0.5);
        flower(door, 0.075, 0.165, 0.032, 0.1);
        board(Ink::SHADE, rect(-0.1, -0.4, 0.1, 0.4), 0);
        flower(board, 0.012, 0.2, 0.05, 0.4);
        flower(board, -0.018, 0.005, 0.036, 1.2);
        flower(board, 0.012, -0.2, 0.036, 0.1);
        flower(bench, -0.06, 0.318, 0.04, 0.35);
        flower(bench, 0.066, 0.322, 0.032, 0.9);
        cage(Ink::WHITE, 0.24, 0.262, 0);
        cage(Ink::WHITE, 0.3, 0.322, 0);
    } else {   // sundown: a striped sun going down over the hood, the doors and the bench, and its bands up the board
        const auto sun = [&](const auto& put, double x, double y, double r, double up) {   // the half towards `up` whole, the other cut to slats
            const auto cut = [&](double a, double b) {
                const auto w = [&](double t) { return std::sqrt(std::max(0.0, 1 - t * t)) * r; };
                put(Ink::GOLD, Outline{ { x - w(a), y + up * a * r }, { x + w(a), y + up * a * r }, { x + w(b), y + up * b * r }, { x - w(b), y + up * b * r } }, 1);
            };
            cut(0.1, 0.5); cut(0.5, 0.82); cut(0.82, 0.99);
            cut(-0.16, 0.0); cut(-0.42, -0.28); cut(-0.66, -0.56); cut(-0.86, -0.8);
        };
        const auto hood = [&](Ink ink, const Outline& o, int layer) { p.top(ink, o, layer); };
        const auto door = [&](Ink ink, const Outline& o, int layer) { p.side(ink, o, layer); };
        for (int i = 0; i < 9; i++) {   // rays
            const double a = kPi * (0.02 + 0.12 * i), b = a + 0.06 * kPi;
            hood(Ink::TINT, { { 0, -0.2 }, { 0.6 * std::cos(a), -0.2 - 0.6 * std::sin(a) }, { 0.6 * std::cos(b), -0.2 - 0.6 * std::sin(b) } }, 0);
        }
        hood(Ink::SHADE, rect(-0.3, -0.2, 0.3, -0.02), 0);
        sun(hood, 0, -0.2, 0.1, -1);
        door(Ink::SHADE, rect(-0.5, 0, 0.5, 0.175), 0);
        sun(door, -0.02, 0.175, 0.066, 1);
        const struct { double v0, v1; Ink ink; } bands[] = { { -0.4, -0.13, Ink::GOLD }, { -0.11, -0.07, Ink::GOLD }, { -0.05, -0.025, Ink::GOLD },
            { 0.06, 0.085, Ink::SHADE }, { 0.105, 0.15, Ink::SHADE }, { 0.17, 0.4, Ink::SHADE } };
        for (const auto& b : bands) board(b.ink, rect(-0.1, b.v0, 0.1, b.v1), 0);
        bench(Ink::DARK, rect(-0.2, 0.2, 0.2, 0.4), 0);
        sun(bench, 0, 0.312, 0.05, 1);
        cage(Ink::GOLD, 0.19, 0.225, 0);
        cage(Ink::GOLD, 0.245, 0.265, 0);
        cage(Ink::GOLD, 0.285, 0.297, 0);
    }
}

// --- Blaze: a tall tailgate between its lamps, a tan top, a narrow hood
inline void blaze_skins(int skin, const Printer& p) {
    const auto roof = [&](Ink ink, const Outline& o, int layer) { p.trim(Face::TOP, ink, o, layer, 0.4, 0.42, -0.06, 0.06); };
    const auto gate = [&](Ink ink, const Outline& o, int layer) {   // clear of the bed's inside walls
        p.tail(ink, o, layer);
        p.out.back().halves.push_back({ 0, 0, -1, -0.41 });
    };
    if (skin == 1) {   // inferno: the whole truck alight, white in gold in dark
        const struct { Ink ink; double grow, len; } coats[] = { { Ink::DARK, 0.007, 1.0 }, { Ink::GOLD, 0, 0.86 }, { Ink::WHITE, -0.008, 0.6 } };
        const auto top = [&](Ink ink, const Outline& o, int layer) { p.top(ink, o, layer); };
        const auto side = [&](Ink ink, const Outline& o, int layer) { p.side(ink, o, layer); };
        for (int c = 0; c < 3; c++) {
            const auto& k = coats[c];
            const double high[] = { 0.13, 0.18, 0.125, 0.165, 0.12 }, far[] = { 0.62, 1.0, 0.74, 0.92, 0.58 };
            for (int i = 0; i < 5; i++) {
                const double x0 = (i - 2.5) * 0.054;
                flame(gate, k.ink, x0 - k.grow, x0 + 0.054 + k.grow, 0.14, x0 + (i & 1 ? 0.036 : 0.016), high[i] * k.len, false, c);
                const double h0 = (i - 2.5) * 0.05;
                flame(top, k.ink, h0 - k.grow, h0 + 0.05 + k.grow, -0.345, h0 + 0.025 + (i & 1 ? 0.012 : -0.012), 0.22 * far[i] * k.len, false, c);
                const double r0 = (i - 2.5) * 0.05;
                flame(roof, k.ink, r0 - k.grow * 0.7, r0 + 0.05 + k.grow * 0.7, -0.05, r0 + (i & 1 ? 0.034 : 0.016), 0.095 * far[i] * k.len, false, c);
            }
            for (int i = 0; i < 3; i++) {   // off the front wheels, and off the back of the cab
                const double y0 = 0.15 + 0.045 * i;
                flame(side, k.ink, y0 - k.grow * 0.6, y0 + 0.045 + k.grow * 0.6, -0.2, y0 + 0.036, (i == 1 ? 0.36 : 0.26) * k.len, true, c);
            }
        }
    } else if (skin == 2) {   // lava: a crust broken into plates, the paint glowing up through the cracks
        Dice next{ 21 };
        // One plate per seed of a shaken grid, as far as the seeds around it, less the crack's width `gap`.
        const auto crust = [&](const auto& put, double x0, double y0, double a, int nx, int ny, const auto& gap) {
            Outline seeds;
            for (int j = 0; j < ny; j++) for (int i = 0; i < nx; i++) seeds.push_back({ x0 + a * (i + (j & 1) * 0.5 + (next() - 0.5) * 0.6), y0 + a * 0.86 * (j + (next() - 0.5) * 0.5) });
            for (const auto& s : seeds) {
                for (int c = 0; c < 2; c++) {
                    const double g = gap(s.first, s.second) + 0.0045 * c;
                    Outline o = rect(s.first - a, s.second - a, s.first + a, s.second + a * 0.5);
                    for (const auto& t : seeds) {
                        const double dx = t.first - s.first, dy = t.second - s.second, len = std::sqrt(dx * dx + dy * dy);
                        if (len > 0 && len < a * 2.5) o = kept(o, dx / len, dy / len, (dx * (s.first + t.first) + dy * (s.second + t.second)) / 2 / len - g);
                    }
                    if (o.size() > 2) put(c ? Ink::DARK : Ink::GOLD, o, c);
                }
            }
        };
        const auto up = [](double, double y) { return 0.003 + 0.02 * std::max(0.0, (y - 0.17) / 0.14); };   // wider cracks the higher it is
        crust(gate, -0.17, 0.12, 0.068, 6, 4, up);
        crust([&](Ink ink, const Outline& o, int layer) { p.side(ink, o, layer); }, -0.37, 0.12, 0.068, 8, 3, up);   // the rear tyre hides the rest
        crust([&](Ink ink, const Outline& o, int layer) { p.top(ink, o, layer); }, -0.13, -0.35, 0.068, 5, 5, [](double, double z) { return 0.003 + 0.02 * std::max(0.0, (z + 0.3) / 0.18); });
        crust(roof, -0.13, -0.06, 0.068, 5, 3, [](double, double) { return 0.004; });
    } else {   // eight ball: on the gate and the roof, the rack on the hood, dice on the doors
        const auto ball = [&](const auto& put, double x, double y, double r, double up) {
            put(Ink::DARK, disc(x, y, r, 14), 0);
            put(Ink::WHITE, disc(x, y, r * 0.58, 12), 1);
            for (const double m : { -1.0, 1.0 }) {
                put(Ink::DARK, disc(x, y + up * m * r * 0.2, r * (m > 0 ? 0.24 : 0.27), 9), 2);
                put(Ink::WHITE, disc(x, y + up * m * r * 0.21, r * 0.1, 6), 3);
            }
        };
        const auto top = [&](Ink ink, const Outline& o, int layer) { p.top(ink, o, layer); };
        ball(gate, 0, 0.231, 0.07, 1);
        for (const double m : { -1.0, 1.0 }) {   // speed lines off it
            gate(Ink::WHITE, { { m * 0.066, 0.262 }, { m * 0.11, 0.262 }, { m * 0.11, 0.27 }, { m * 0.062, 0.27 } }, 0);
            gate(Ink::GOLD, { { m * 0.074, 0.227 }, { m * 0.11, 0.227 }, { m * 0.11, 0.235 }, { m * 0.074, 0.235 } }, 0);
            gate(Ink::WHITE, { { m * 0.062, 0.192 }, { m * 0.11, 0.192 }, { m * 0.11, 0.2 }, { m * 0.066, 0.2 } }, 0);
        }
        ball(roof, 0, 0.002, 0.044, -1);
        int n = 0;
        for (int j = 0; j < 4; j++) for (int i = 0; i <= j; i++, n++) {
            const double x = (i - j * 0.5) * 0.056, z = -0.315 + j * 0.049;
            top(Ink::DARK, disc(x, z, 0.0265, 9), 0);
            top(n == 4 ? Ink::WHITE : n % 3 == 0 ? Ink::GOLD : n % 3 == 1 ? Ink::WHITE : Ink::TINT, disc(x, z, n == 4 ? 0.011 : 0.02, 8), 1);
        }
        const auto die = [&](double z, double y, double r, double a, const Outline& pips) {
            p.side(Ink::DARK, placed(rect(-r - 0.006, -r - 0.006, r + 0.006, r + 0.006), z, y, a), 0);
            p.side(Ink::WHITE, placed(rect(-r, -r, r, r), z, y, a), 1);
            for (const auto& q : pips) p.side(Ink::DARK, placed(disc(q.first * r, q.second * r, r * 0.2, 7), z, y, a), 2);
        };
        die(-0.045, 0.215, 0.034, 0.3, { { 0, 0 }, { 0.55, 0.55 }, { -0.55, -0.55 }, { 0.55, -0.55 }, { -0.55, 0.55 } });
        die(0.045, 0.242, 0.029, -0.24, { { 0, 0 }, { 0.55, 0.55 }, { -0.55, -0.55 } });
    }
}

// --- Grit: a boxy 4x4, its white roof bare behind the rack, a dark panel between the lamps
inline void grit_skins(int skin, const Printer& p) {
    const auto roof = [&](Ink ink, const Outline& o, int layer) { p.trim(Face::TOP, ink, o, layer, 0.39, 0.405, 0.302, 0.41); };
    const auto panel = [&](Ink ink, const Outline& o, int layer) {
        p.trim(Face::TAIL, ink, o, layer, 0.17, 0.28, 0.415, 0.425);
        for (const double m : { -1.0, 1.0 }) p.out.back().halves.push_back({ m, 0, 0, 0.104 });
    };
    const auto top = [&](Ink ink, const Outline& o, int layer) { p.top(ink, o, layer); };
    const auto side = [&](Ink ink, const Outline& o, int layer) { p.side(ink, o, layer); };
    if (skin == 1) {   // blizzard: flakes, icicles under the windows and a drift along the sills
        const auto flake = [&](const auto& put, double x, double y, double r, double turn, Ink ink, int layer) {
            const double w = r * 0.1;
            for (int i = 0; i < 3; i++) put(ink, placed(rect(-r, -w, r, w), x, y, turn + i * kPi / 3), layer);
            for (int i = 0; i < 6; i++) {
                const double a = turn + i * kPi / 3, bx = x + std::cos(a) * r * 0.55, by = y + std::sin(a) * r * 0.55;
                for (const double m : { -1.0, 1.0 }) put(ink, placed(rect(0, -w * 0.8, r * 0.42, w * 0.8), bx, by, a + m * 0.9), layer);
            }
        };
        flake(top, 0.0, -0.295, 0.082, 0.26, Ink::WHITE, 1);
        flake(top, -0.105, -0.355, 0.03, 0.1, Ink::WHITE, 1);
        flake(top, 0.112, -0.235, 0.03, 0.4, Ink::WHITE, 1);
        flake(side, -0.02, 0.212, 0.046, 0.5, Ink::WHITE, 2);
        flake(side, 0.092, 0.226, 0.026, 0.2, Ink::WHITE, 2);
        flake(side, -0.115, 0.23, 0.024, 0.1, Ink::WHITE, 2);
        flake(panel, 0, 0.225, 0.046, kPi / 2, Ink::WHITE, 0);
        flake(panel, -0.072, 0.243, 0.022, 0.3, Ink::TINT, 0);
        flake(panel, 0.074, 0.206, 0.024, 0.7, Ink::TINT, 0);
        const double long_[] = { 0.05, 0.028, 0.062, 0.036, 0.022, 0.054, 0.032 };
        for (int i = 0; i < 16; i++) {   // hanging off the shoulder, all round
            const double z = -0.375 + 0.052 * i, x = -0.13 + 0.052 * i;
            side(Ink::WHITE, { { z - 0.026, 0.274 }, { z + 0.026, 0.274 }, { z + 0.004, 0.274 - long_[i % 7] * 0.62 } }, 1);
            if (i < 6) roof(Ink::SHADE, { { x - 0.02, 0.302 }, { x + 0.02, 0.302 }, { x, 0.302 + long_[(i + 2) % 7] * 0.9 } }, 0);
        }
        side(Ink::WHITE, rect(-0.5, 0.26, 0.5, 0.285), 1);
        for (int i = 0; i < 9; i++) side(Ink::WHITE, oval(-0.38 + 0.095 * i, 0.145, 0.062, i & 1 ? 0.028 : 0.038, 10), 0);
    } else if (skin == 2) {   // compass: its rose on the hood, the doors and the tail, a map's scale along the roof
        const auto rose = [&](const auto& put, double x, double y, double r, double up, int layer) {
            put(Ink::GOLD, disc(x, y, r * 0.74, 16), layer);
            put(Ink::DARK, disc(x, y, r * 0.62, 16), layer + 1);
            for (int i = 0; i < 8; i++) {   // half of every point in the light
                const double a = up + i * kPi / 4, len = i & 1 ? 0.52 * r : r, w = (i & 1 ? 0.13 : 0.19) * r;
                put(Ink::WHITE, placed({ { 0, 0 }, { w * 0.8, w }, { len, 0 } }, x, y, a), layer + 2);
                if (!(i & 1)) put(i ? Ink::TINT : Ink::GOLD, placed({ { 0, 0 }, { w * 0.8, -w }, { len, 0 } }, x, y, a), layer + 2);
            }
        };
        rose(top, 0, -0.295, 0.105, -kPi / 2, 0);
        rose(side, -0.015, 0.212, 0.062, kPi / 2, 0);
        rose(panel, 0, 0.225, 0.056, kPi / 2, 0);
        for (const double m : { -1.0, 1.0 }) {
            for (int i = 0; i < 3; i++) panel(i & 1 ? Ink::GOLD : Ink::WHITE, rect(m * (0.07 + 0.012 * i), 0.225 - 0.018 + 0.004 * i, m * (0.075 + 0.012 * i), 0.225 + 0.018 - 0.004 * i), 0);
            side(Ink::WHITE, rect(-0.015 + m * 0.075, 0.208, -0.015 + m * 0.17, 0.216), 0);
            for (int i = 0; i < 4; i++) side(Ink::WHITE, rect(-0.017 + m * (0.09 + 0.024 * i), i & 1 ? 0.2 : 0.192, -0.013 + m * (0.09 + 0.024 * i), i & 1 ? 0.224 : 0.232), 0);
        }
        for (int i = 0; i < 8; i++) {   // the scale bar
            const double x = -0.14 + 0.035 * i;
            roof(i & 1 ? Ink::GOLD : Ink::DARK, rect(x, i & 1 ? 0.352 : 0.33, x + 0.035, i & 1 ? 0.374 : 0.352), 0);
            if (!(i & 1)) roof(Ink::DARK, rect(x, 0.352, x + 0.035, 0.374), 0);
        }
    } else {   // chevron: a sharp bend's boards on the tail and the roof, arrows along the doors and up the hood
        const auto arrow = [&](const auto& put, Ink ink, double x, double w, double y0, double y1, double lead, int layer) {
            const double m = (y0 + y1) / 2;   // points towards -x
            put(ink, { { x, m }, { x + lead, y1 }, { x + lead + w, y1 }, { x + w, m } }, layer);
            put(ink, { { x, m }, { x + w, m }, { x + lead + w, y0 }, { x + lead, y0 } }, layer);
        };
        const auto paint = [](int i) { return i & 1 ? Ink::GOLD : Ink::WHITE; };
        for (int i = 0; i < 4; i++) arrow(side, paint(i), -0.19 + 0.092 * i, 0.044, 0.14, 0.29, 0.05, 0);
        const auto turned = [&](Ink ink, Outline o, int layer) { for (auto& q : o) std::swap(q.first, q.second); top(ink, o, layer); };
        for (int i = 0; i < 3; i++) arrow(turned, paint(i), -0.385 + 0.06 * i, 0.034, -0.17, 0.17, 0.07, 0);
        const auto right = [](const auto& put) { return [&put](Ink ink, Outline o, int layer) { put(ink, mirrored(o), layer); }; };
        for (int i = 0; i < 4; i++) arrow(right(panel), paint(i), -0.092 + 0.046 * i, 0.024, 0.18, 0.27, 0.03, 0);
        for (int i = 0; i < 5; i++) arrow(right(roof), i & 1 ? Ink::GOLD : Ink::DARK, -0.135 + 0.054 * i, 0.028, 0.306, 0.396, 0.034, 0);
    }
}

inline std::vector<Shape> skin_shapes(const std::string& model, int skin) {
    std::vector<Shape> s;
    if (skin < 1) return s;   // the car's own livery is in its model
    const Printer p{ s };
    if (model == "vehicle-gt") dash_skins(skin, p);
    if (model == "vehicle-lemans") bolt_skins(skin, p);
    if (model == "vehicle-stock") carve_skins(skin, p);
    if (model == "vehicle-jeep") rumble_skins(skin, p);
    if (model == "vehicle-vintage") ace_skins(skin, p);
    if (model == "vehicle-buggy") skip_skins(skin, p);
    if (model == "vehicle-hotrod") blaze_skins(skin, p);
    if (model == "vehicle-rally") grit_skins(skin, p);
    return s;
}

}  // namespace carpaint_detail
}  // namespace rt
}  // namespace ttp
