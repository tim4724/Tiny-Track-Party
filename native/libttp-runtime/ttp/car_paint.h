// car_paint — a car's GLB repainted: its body in one of the players' colours,
// and a SKIN printed on it (or its own livery, or nothing).
//
// The renderer paints the bytes before it loads them (loadCarAsset,
// buildCarGhost), so every reader downstream sees an ordinary kit model and
// a paint costs no shader term, no draw and no asset of its own.
//
// HOW IT FINDS THE PAINT. Every kit face samples one swatch of the atlas
// (scripts/gen-colormap.mjs), so the swatch says what a face IS:
//   - the PAINT is the third row's column most of the car wears. A repaint
//     moves those corners to that colour's ramp in the PAINTS row, at the same
//     height on it. Other columns of that row are trim (a gold tip, a red lid)
//     and glass, and stay.
//   - a corner off its column's middle (PRINT_U in scripts/toy_cars.py) is the
//     car's own LIVERY, which any skin but the original drops.
//
// A SKIN is a list of convex shapes cut out of the paint by half-spaces in the
// car's own frame, each piece laid a hair over the face it was cut from, like
// the liveries toy_cars.py prints, and each LAYER of a skin a hair over the one
// before. The lift is mitred at the car's edges, so a stripe runs over a chamfer
// without the paint showing through the fold.
//
// A car's FIT says where its big panels are, so one skin is laid out for each
// body rather than stamped across all of them. A car without one gets the
// first: a new car needs a row in kFits.
//
// HEADER-ONLY for the glb_mesh.h reason: the renderer consumes it and may not
// link libttp-runtime; the `carpaint` ctest executes it on every shipped car.
#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <map>
#include <string>
#include <utility>
#include <vector>

#include "ttp/canonical.h"
#include "ttp/glb_mesh.h"

namespace ttp {
namespace rt {

// The paints, one per protocol CAR_COLORS entry and in its order.
constexpr int kCarPaints = 8;
// The skins a player may pick, one per protocol CAR_SKINS entry and in its
// order; 0 is the car's own livery. kSkinBare prints nothing: what a CPU wears.
constexpr int kCarSkins = 8;
// Up for review in /gallery-cars.html, after those: skins drawn for one car
// alone (own_shapes). No phone can pick one, and a car without any goes bare.
constexpr int kOwnSkins = 3;
constexpr int kSkinBare = -1;

namespace carpaint_detail {

struct P3 { double x, y, z; };
// A point on a face and where it goes when its skin is lifted off it.
struct Lifted { P3 at, off; };
// Keeps a*x + b*y + c*z <= d. The kit's frame: +y up, -z the nose.
struct Half { double a, b, c, d; };
// FLANK is a side less what TOP already holds and the corners round to the ends.
enum class Face { TOP, SIDE, TAIL, ENDS, FLANK };
// SHADE and TINT are the player's own colour, darker and lighter.
enum class Ink { WHITE, GOLD, DARK, SHADE, TINT };
struct Shape {
    Face face;
    Ink ink;
    std::vector<Half> halves;
    int layer = 0;
    bool trim = false;   // on what the car wears unpainted (a wing, a surfboard) instead of on the paint
};

constexpr double kLift = 0.0016;     // over the face; toy_cars.py lays its own prints at 0.002
constexpr double kLayer = 0.0011;    // and each layer over the last
constexpr int kLayers = 4;
constexpr double kMitre = 0.55;      // a box's corner; a knife edge would throw the lift far out
constexpr double kCarHeight = 0.45;  // toy_cars.CAR_H: what a colour's ramp runs over

// A convex outline in two of the axes, as half-spaces (either winding).
inline std::vector<Half> prism(const std::vector<std::pair<double, double>>& pts, int ax, int ay) {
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
using Outline = std::vector<std::pair<double, double>>;
inline Outline rect(double x0, double y0, double x1, double y1) {
    return { { x0, y0 }, { x1, y0 }, { x1, y1 }, { x0, y1 } };
}

// Where a car's picture goes. The kit's frame: x across, z back from the nose,
// y up. Every number is read off the body in scripts/toy_cars.py.
struct Spot2 { Face face; double x, y, r; };   // a disc to fill: (x, z) on TOP, (x, y) on the TAIL
struct Fit {
    const char* model;
    double stripe, wide;            // the stripes' middle and their scale
    double hood, back, lick;        // where the flames leave: the hood's front, the deck's front, and how far those reach
    double hearth;                  // the foot of a tail tall enough for a picture of its own; 0 has none
    double wing;                    // the front edge of a wing worth one; 0 has none
    double span;                    // half the width the flames and the bolt spread over
    double flankZ, flankY, flankR;  // the side panel's middle and half its height
    std::vector<Spot2> stars;       // biggest first
};
inline const std::vector<Fit>& fits() {
    static const std::vector<Fit> all = {
        { "vehicle-gt", -0.035, 1.0, -0.41, 0.25, 0.16, 0, 0.34, 0.15, 0, 0.205, 0.055,
          { { Face::TOP, 0, 0.05, 0.07 }, { Face::TOP, 0.115, 0.38, 0.036 }, { Face::TOP, -0.115, 0.38, 0.036 }, { Face::TOP, 0.1, -0.26, 0.045 }, { Face::TOP, -0.1, -0.26, 0.045 } } },
        { "vehicle-lemans", 0, 0.9, -0.42, 0.17, 0.26, 0, 0.36, 0.15, 0.01, 0.165, 0.045,
          { { Face::TOP, 0, -0.27, 0.08 }, { Face::TOP, 0.12, 0.4, 0.036 }, { Face::TOP, -0.12, 0.4, 0.036 }, { Face::TOP, 0, 0.01, 0.055 }, { Face::TOP, 0.1, 0.2, 0.04 }, { Face::TOP, -0.1, 0.2, 0.04 } } },
        { "vehicle-stock", 0, 1.3, -0.4, 0.2, 0.24, 0, 0, 0.15, 0, 0.21, 0.06,
          { { Face::TOP, 0, 0.11, 0.075 }, { Face::TOP, 0, -0.22, 0.08 }, { Face::TAIL, 0.11, 0.326, 0.02 }, { Face::TAIL, -0.11, 0.326, 0.02 }, { Face::TAIL, 0, 0.326, 0.02 } } },
        { "vehicle-jeep", -0.02, 1.2, -0.41, 0.12, 0.26, 0.17, 0, 0.16, 0, 0.23, 0.07,
          { { Face::TOP, 0, -0.27, 0.08 }, { Face::TOP, 0, 0.13, 0.05 }, { Face::TOP, 0.131, 0.29, 0.026 }, { Face::TOP, -0.131, 0.29, 0.026 } } },
        { "vehicle-vintage", 0, 0.7, -0.4, 0.17, 0.3, 0, 0, 0.1, 0, 0.145, 0.035,
          { { Face::TOP, 0, -0.29, 0.055 }, { Face::TOP, 0, 0.375, 0.03 }, { Face::TOP, 0.1, 0.2, 0.026 }, { Face::TOP, -0.1, 0.2, 0.026 } } },
        { "vehicle-buggy", 0, 0.9, -0.41, 0.14, 0.28, 0, 0, 0.16, 0, 0.2, 0.055,
          { { Face::TOP, 0, -0.22, 0.085 }, { Face::TOP, 0, 0.22, 0.024 }, { Face::TOP, 0.08, 0.22, 0.02 }, { Face::TOP, -0.08, 0.22, 0.02 } } },
        { "vehicle-hotrod", 0, 1.0, -0.35, 0.08, 0.32, 0.135, 0, 0.155, -0.01, 0.23, 0.06,
          { { Face::TOP, 0, 0, 0.055 }, { Face::TOP, 0, -0.23, 0.07 }, { Face::TOP, 0.13, 0.2, 0.02 }, { Face::TOP, -0.13, 0.2, 0.02 } } },
        { "vehicle-rally", -0.06, 1.1, -0.4, 0.3, 0.13, 0.3, 0, 0.15, 0, 0.215, 0.055,
          { { Face::TOP, 0, 0.355, 0.048 }, { Face::TOP, 0.105, 0.355, 0.036 }, { Face::TOP, -0.105, 0.355, 0.036 }, { Face::TOP, 0, -0.3, 0.06 }, { Face::TAIL, 0.115, 0.338, 0.021 }, { Face::TAIL, -0.115, 0.338, 0.021 } } },
    };
    return all;
}
inline const Fit& fit_of(const std::vector<GlbMeshNode>& nodes) {
    for (const Fit& f : fits()) for (const GlbMeshNode& n : nodes) if (n.name == f.model) return f;
    return fits()[0];
}

constexpr double kPi = 3.14159265358979323846;

// Lays convex shapes; `layer` is the one they go on.
struct Printer {
    std::vector<Shape>& out;
    void lay(Face face, Ink ink, const Outline& o, int layer = 0) const {
        const bool across = face == Face::TOP, side = face == Face::SIDE || face == Face::FLANK;
        out.push_back({ face, ink, side ? prism(o, 2, 1) : across ? prism(o, 0, 2) : prism(o, 0, 1), layer });
    }
    // A star with its point `up`: five kites off the middle, so it stays convex.
    void star(Face face, Ink ink, double x, double y, double r, double up, int layer) const {
        const auto at = [&](double rr, double t) { return std::make_pair(x + rr * std::cos(t), y + rr * std::sin(t)); };
        for (int i = 0; i < 5; i++) {
            const double a = up + 2 * kPi * i / 5, h = kPi / 5;
            lay(face, ink, { { x, y }, at(r * 0.45, a - h), at(r, a), at(r * 0.45, a + h) }, layer);
        }
    }
    // A flame from the line at `from`, its root x0 to x1, licking `len` along the
    // second axis and leaning to `tip`.
    void flame(Face face, Ink ink, double x0, double x1, double from, double tip, double len, bool turned, int layer) const {
        const double m = (x0 + x1) / 2, w = (x1 - x0) / 2, mid = m - (tip - m) * 0.35, at = from + len * 0.5;
        const auto put = [&](Outline o) {
            if (turned) for (auto& p : o) std::swap(p.first, p.second);
            lay(face, ink, o, layer);
        };
        put({ { x0, from }, { x1, from }, { mid + w * 0.62, at }, { mid - w * 0.62, at } });
        put({ { mid - w * 0.62, at }, { mid + w * 0.62, at }, { tip, from + len } });
    }
};

inline std::vector<Shape> skin_shapes(int skin, const Fit& f) {
    std::vector<Shape> s;
    const Printer p{ s };
    const double up = -kPi / 2;   // a star's point, towards the nose
    switch (skin) {
        case 1: {   // stripes: an endurance racer's, broad white, dark and gold, off the middle where the body lets them
            const struct { double a, b; Ink ink; } bands[] = {
                { -0.052, 0.018, Ink::WHITE }, { 0.018, 0.04, Ink::DARK }, { 0.052, 0.063, Ink::GOLD } };
            for (const auto& b : bands) {
                const double x0 = f.stripe + b.a * f.wide, x1 = f.stripe + b.b * f.wide;
                p.lay(Face::TOP, b.ink, rect(x0, -1, x1, 1));
                p.lay(Face::ENDS, b.ink, rect(x0, 0, x1, 1));
            }
            // and swept down the flank, thinning towards the nose
            const double z = f.flankZ, y = f.flankY, r = f.flankR;
            p.lay(Face::SIDE, Ink::WHITE, { { z - 0.2, y - r * 0.5 }, { z + 0.5, y - r * 0.1 }, { z + 0.5, y + r * 0.7 }, { z - 0.2, y - r * 0.3 } });
            p.lay(Face::SIDE, Ink::DARK, { { z - 0.2, y - r * 0.72 }, { z + 0.5, y - r * 0.42 }, { z + 0.5, y - r * 0.1 }, { z - 0.2, y - r * 0.5 } });
            break;
        }
        case 2: {   // tiger: claw marks in from both sides, each with its own shade behind it
            for (int k = 0; k < 9; k++) {
                const double z = -0.41 + 0.1 * k + (k % 3 - 1) * 0.014, reach = k & 1 ? 0.06 : 0.012;
                for (const double m : { -1.0, 1.0 }) {
                    const auto claw = [&](double grow) {
                        return Outline{ { m * 0.3, z - 0.032 - grow }, { m * 0.3, z + 0.026 + grow }, { m * (reach + 0.06), z + 0.04 + grow }, { m * (reach - grow), z + 0.052 }, { m * (reach + 0.06), z + 0.014 - grow } };
                    };
                    p.lay(Face::TOP, Ink::SHADE, claw(0.012));
                    p.lay(Face::TOP, Ink::DARK, claw(0), 1);
                }
                const double low = f.flankY - f.flankR * (k & 1 ? 0.9 : 0.35);
                p.lay(Face::SIDE, Ink::SHADE, { { z - 0.045, 0.5 }, { z + 0.04, 0.5 }, { z + 0.038, f.flankY + 0.02 }, { z + 0.02, low - 0.014 }, { z - 0.02, f.flankY + 0.02 } });
                p.lay(Face::SIDE, Ink::DARK, { { z - 0.032, 0.5 }, { z + 0.026, 0.5 }, { z + 0.028, f.flankY + 0.02 }, { z + 0.02, low }, { z - 0.008, f.flankY + 0.02 } }, 1);
            }
            for (const double m : { -1.0, 1.0 }) {
                for (int k = 0; k < 3; k++) {
                    const double y = 0.17 + 0.062 * k, x = (k & 1 ? 0.06 : 0.085) - (f.hearth > 0 ? 0.03 : 0);
                    p.lay(Face::TAIL, Ink::DARK, { { m * 0.3, y - 0.012 }, { m * 0.3, y + 0.022 }, { m * x, y + 0.004 } });
                }
            }
            break;
        }
        case 3:   // checkers: white tiles all over, a darker one set into each square between; the ends stay the player's
            for (int i = -7; i <= 7; i++) {
                for (int j = -7; j <= 7; j++) {
                    const double a = 0.08;   // one square centred on the car's middle
                    const bool white = !((i + j) & 1);
                    const double in = white ? 0.5 : 0.3;
                    const Outline square = rect((i - in) * a, (j - in) * a, (i + in) * a, (j + in) * a);
                    if (std::abs(i) <= 4) p.lay(Face::TOP, white ? Ink::WHITE : Ink::SHADE, square);
                    if (j >= 0 && j <= 5) p.lay(Face::FLANK, white ? Ink::WHITE : Ink::SHADE, square);
                }
            }
            for (int i = -2; f.hearth > 0 && i <= 2; i++) {
                const double a = 0.066;
                for (int j = 0; j < 2; j++) if (!((i + j) & 1)) p.lay(Face::TAIL, Ink::WHITE, rect((i - 0.5) * a, f.hearth + j * a, (i + 0.5) * a, f.hearth + (j + 1) * a));
            }
            break;
        case 4: {   // flames: off the hood, off the deck and out of the front wheels, white in gold in dark
            const struct { Ink ink; double grow, len; } coats[] = { { Ink::DARK, 0.007, 1.0 }, { Ink::GOLD, 0, 0.88 }, { Ink::WHITE, -0.008, 0.62 } };
            for (int c = 0; c < 3; c++) {
                const auto& k = coats[c];
                const auto fire = [&](double from, double len, double span) {
                    const double tall[] = { 0.62, 1.0, 0.74, 0.92, 0.58 };
                    const double w = span * 2 / 5;
                    for (int i = 0; i < 5; i++) {
                        const double x0 = -span + w * i, m = x0 + w / 2;
                        p.flame(Face::TOP, k.ink, x0 - k.grow, x0 + w + k.grow, from, m * 1.12 + (i & 1 ? 0.012 : -0.012), len * tall[i] * k.len, false, c);
                    }
                };
                if (c < 2) p.lay(Face::TOP, k.ink, rect(-0.3, -0.5, 0.3, f.hood + 0.02), c);
                fire(f.hood + 0.02, 0.36, std::min(f.span, 0.17));
                if (c < 2) p.lay(Face::TOP, k.ink, rect(-0.3, f.back - 0.03 + 0.006 * c, 0.3, f.back), c);
                fire(f.back, f.lick, f.span);
                if (f.wing > 0) fire(f.wing, 0.13, 0.21);
                for (int i = 0; f.hearth > 0 && i < 5; i++) {   // up a tall tail
                    const double x0 = (i - 2.5) * 0.066, high[] = { 0.1, 0.15, 0.09, 0.13, 0.11 };
                    p.flame(Face::TAIL, k.ink, x0 - k.grow, x0 + 0.066 + k.grow, f.hearth, x0 + (i & 1 ? 0.045 : 0.02), high[i] * k.len, false, c);
                }
                const double y = f.flankY, r = f.flankR;
                for (int i = 0; i < 3; i++) {
                    const double y0 = y - r + r * 0.72 * i, len = (i == 1 ? 0.34 : 0.24) * k.len;
                    p.flame(Face::SIDE, k.ink, y0 - k.grow * 0.6, y0 + r * 0.72 + k.grow * 0.6, -0.16, y0 + r * 0.6, len, true, c);
                }
            }
            break;
        }
        case 5: {   // lightning: one long bolt from the nose to the tail and one along each door. The white heart is what a gold car shows
            const double a = 0.034 * std::max(0.7, f.span / 0.17), w = a * 0.95;
            const struct { Ink ink; double grow; } coats[] = { { Ink::DARK, 0.012 }, { Ink::GOLD, 0 }, { Ink::WHITE, -0.011 } };
            for (int c = 0; c < 3; c++) {
                const double g = coats[c].grow, x = f.stripe * 0.6;
                for (int i = 0; i < 7; i++) {
                    const double z0 = -0.47 + 0.135 * i, z1 = z0 + 0.155;
                    p.lay(Face::TOP, coats[c].ink, { { x + a - w - g, z0 - g }, { x + a + w + g, z0 - g }, { x - a + w + g, z1 + g }, { x - a - w - g, z1 + g } }, c);
                }
                const double b = f.flankR * 0.42, h = b * 1.0, y = f.flankY;
                for (int i = 0; i < 3; i++) {
                    const double z0 = f.flankZ - 0.2 + 0.125 * i, z1 = z0 + 0.15, k = g * 0.6;
                    p.lay(Face::SIDE, coats[c].ink, { { z0 - k, y - b - h * 0.8 - k }, { z0 - k, y - b + h * 0.8 + k }, { z1 + k, y + b + h * 0.8 + k }, { z1 + k, y + b - h * 0.8 - k } }, c);
                }
                for (int i = 0; f.wing > 0 && i < 4; i++) {   // a wing gets one of its own, across
                    const double x0 = -0.17 + 0.085 * i, z = f.wing + 0.045, k = g * 0.5;
                    p.lay(Face::TOP, coats[c].ink, { { x0 - k, z - 0.026 - k }, { x0 - k, z + 0.002 + k }, { x0 + 0.1 + k, z + 0.026 + k }, { x0 + 0.1 + k, z - 0.002 - k } }, c);
                }
                p.lay(Face::TAIL, coats[c].ink, { { x - a - w - g, 0.5 }, { x - a + w + g, 0.5 }, { x - a + 0.004 + g, 0.2 - g }, { x - a - 0.004 - g, 0.2 - g } }, c);
            }
            break;
        }
        case 6: {   // camo: patches of the player's own colour, light and dark, with a few near black
            unsigned seed = 7;
            const auto next = [&] { seed = seed * 1103515245u + 12345u; return ((seed >> 16) & 1023) / 1023.0; };
            const auto patch = [&](Face face, double x, double y, double r, Ink ink, int layer) {
                Outline o;
                const double turn = next() * kPi, squash = 0.55 + 0.3 * next();
                for (int i = 0; i < 7; i++) {
                    const double t = 2 * kPi * i / 7, u = r * std::cos(t), v = r * squash * std::sin(t);
                    o.push_back({ x + u * std::cos(turn) - v * std::sin(turn), y + u * std::sin(turn) + v * std::cos(turn) });
                }
                p.lay(face, ink, o, layer);
            };
            const Ink inks[] = { Ink::SHADE, Ink::TINT, Ink::DARK };
            for (int k = 0; k < 3; k++) {
                const int rows = k == 2 ? 5 : 6;
                for (int j = 0; j < rows; j++) {
                    for (int i = 0; i < 3; i++) {
                        const double x = -0.19 + 0.19 * i + (next() - 0.5) * 0.09, z = -0.4 + 0.86 * (j + 0.5 * (k & 1) + 0.2) / rows + (next() - 0.5) * 0.08;
                        patch(Face::TOP, x, z, k == 2 ? 0.048 : 0.09, inks[k], k);
                    }
                    const double z = -0.38 + 0.8 * (j + 0.35 * k) / rows;
                    patch(Face::SIDE, z, 0.17 + 0.17 * next(), k == 2 ? 0.042 : 0.072, inks[k], k);
                    if (j < 4) patch(Face::ENDS, -0.17 + 0.11 * j + 0.03 * k, 0.17 + 0.17 * next(), k == 2 ? 0.036 : 0.062, inks[k], k);
                }
            }
            break;
        }
        case 7: {   // stars: big ones on the car's own panels, each throwing a shadow, over light rays from the nose
            for (int i = -3; i <= 3; i++) {
                if (i & 1) p.lay(Face::TOP, Ink::SHADE, { { i * 0.012, -0.6 }, { i * 0.012 + 0.006, -0.6 }, { i * 0.085 + 0.055, 0.5 }, { i * 0.085 - 0.025, 0.5 } });
            }
            for (const Spot2& at : f.stars) {
                const double turn = at.face == Face::TOP ? up : -up, d = at.r * 0.16;
                p.star(at.face, Ink::DARK, at.x + d, at.y + (at.face == Face::TOP ? d : -d), at.r * 1.12, turn, 1);
                p.star(at.face, Ink::WHITE, at.x, at.y, at.r, turn, 2);
            }
            p.star(Face::SIDE, Ink::DARK, f.flankZ + 0.008, f.flankY - 0.006, f.flankR * 1.05, kPi / 2, 1);
            p.star(Face::SIDE, Ink::WHITE, f.flankZ, f.flankY, f.flankR * 0.92, kPi / 2, 2);
            for (const double m : { -1.0, 1.0 }) p.star(Face::SIDE, Ink::WHITE, f.flankZ + m * 0.085, f.flankY, f.flankR * 0.4, kPi / 2, 1);
            break;
        }
        default:   // the original keeps its own prints; bare has none
            break;
    }
    return s;
}

// A skin drawn for one car: 0 to kOwnSkins - 1, over whatever parts that car is
// seen by. From the driver's camera Bolt is its wing and deck, and Skip its
// board, bench and cage.
struct Artist : Printer {
    static Outline disc(double x, double y, double r, int n = 10) {
        Outline o;
        for (int i = 0; i < n; i++) o.push_back({ x + r * std::cos(2 * kPi * (i + 0.5) / n), y + r * std::sin(2 * kPi * (i + 0.5) / n) });
        return o;
    }
    // On the unpainted parts of the car inside the box y0 to y1, z0 to z1.
    void trim(Face face, Ink ink, const Outline& o, int layer, double y0, double y1, double z0, double z1) const {
        lay(face, ink, o, layer);
        Shape& s = out.back();
        s.trim = true;
        for (const Half& h : { Half{ 0, -1, 0, -y0 }, Half{ 0, 1, 0, y1 }, Half{ 0, 0, -1, -z0 }, Half{ 0, 0, 1, z1 } }) s.halves.push_back(h);
    }
};

inline void bolt_shapes(int skin, const Artist& p) {
    const auto wing = [&](Face face, Ink ink, const Outline& o, int layer) {   // between its two fins
        p.trim(face, ink, o, layer, 0.35, 0.42, 0.34, 0.46);
        for (const double m : { -1.0, 1.0 }) p.out.back().halves.push_back({ m, 0, 0, 0.176 });
    };
    const auto both = [](const Outline& o, const auto& put) {
        put(o);
        Outline m = o;
        for (auto& q : m) q.first = -q.first;
        put(m);
    };
    if (skin == 0) {   // shark: jaws on the hood and along the wing, gills behind, a white belly
        p.lay(Face::TOP, Ink::DARK, { { -0.135, -0.35 }, { 0.135, -0.35 }, { 0.15, -0.285 }, { 0.08, -0.262 }, { -0.08, -0.262 }, { -0.15, -0.285 } }, 0);
        for (int i = 0; i < 6; i++) {
            const double x = -0.125 + 0.05 * i, back = -0.262 - 0.0035 * std::abs(i - 2.5) * std::abs(i - 2.5);
            p.lay(Face::TOP, Ink::WHITE, { { x - 0.023, -0.352 }, { x + 0.023, -0.352 }, { x, -0.314 } }, 1);
            if (i < 5) p.lay(Face::TOP, Ink::WHITE, { { x + 0.003, back }, { x + 0.047, back }, { x + 0.025, back - 0.036 } }, 1);
        }
        both({ { 0.05, -0.2 }, { 0.125, -0.245 }, { 0.13, -0.205 }, { 0.1, -0.185 } }, [&](const Outline& o) { p.lay(Face::TOP, Ink::WHITE, o, 1); });
        both(Artist::disc(0.104, -0.212, 0.014, 8), [&](const Outline& o) { p.lay(Face::TOP, Ink::DARK, o, 2); });
        // the back: a darker saddle and three gills a side
        p.lay(Face::TOP, Ink::SHADE, { { -0.075, 0.1 }, { 0.075, 0.1 }, { 0.11, 0.3 }, { 0.075, 0.5 }, { -0.075, 0.5 }, { -0.11, 0.3 } }, 0);
        for (int i = 0; i < 3; i++) {
            const double z = 0.2 + 0.062 * i;
            both({ { 0.075, z }, { 0.2, z - 0.05 }, { 0.2, z - 0.024 }, { 0.08, z + 0.02 } }, [&](const Outline& o) { p.lay(Face::TOP, Ink::DARK, o, 1); });
            const double g = -0.07 + 0.05 * i;
            p.lay(Face::SIDE, Ink::DARK, { { g, 0.165 }, { g + 0.014, 0.165 }, { g + 0.036, 0.222 }, { g + 0.022, 0.222 } }, 1);
        }
        p.lay(Face::SIDE, Ink::WHITE, { { -0.5, 0.05 }, { 0.5, 0.05 }, { 0.5, 0.125 }, { 0.05, 0.15 }, { -0.5, 0.135 } }, 0);
        p.lay(Face::TAIL, Ink::WHITE, rect(-0.3, 0, 0.3, 0.135), 0);
        for (int i = 0; i < 7; i++) {
            const double x = -0.15 + 0.05 * i;
            wing(Face::TOP, Ink::WHITE, { { x - 0.024, 0.46 }, { x + 0.024, 0.46 }, { x, 0.378 } }, 0);
        }
        wing(Face::TAIL, Ink::WHITE, rect(-0.174, 0.3, 0.174, 0.5), 0);
    } else if (skin == 1) {   // voltage: the nose and sills dipped in carbon, a live gold edge on them, bolts down the deck and warning tape on the wing
        const struct { Ink ink; double off, grow; } coats[] = { { Ink::WHITE, 0.022, 0.011 }, { Ink::GOLD, 0.014, 0.004 }, { Ink::DARK, 0, 0 } };
        for (int c = 0; c < 3; c++) {
            const double g = coats[c].off;
            for (int i = 0; i < 6; i++) {
                const double a = i & 1 ? 0.055 : 0, b = 0.055 - a, x0 = -0.21 + 0.07 * i, z0 = -0.2 + 0.07 * i;
                p.lay(Face::TOP, coats[c].ink, { { x0, -0.6 }, { x0 + 0.07, -0.6 }, { x0 + 0.07, -0.31 + b + g }, { x0, -0.31 + a + g } }, c);
                p.lay(Face::SIDE, coats[c].ink, { { z0, 0 }, { z0 + 0.07, 0 }, { z0 + 0.07, 0.14 + b * 0.8 + g }, { z0, 0.14 + a * 0.8 + g } }, c);
            }
        }
        const struct { Ink ink; double grow; } bolt[] = { { Ink::DARK, 0.012 }, { Ink::GOLD, 0.002 }, { Ink::WHITE, -0.008 } };
        for (int c = 0; c < 3; c++) {
            const double g = bolt[c].grow;
            both({ { 0.052 - g, 0.12 }, { 0.1 + g, 0.12 }, { 0.142 + g, 0.29 + g }, { 0.092 - g, 0.29 + g } }, [&](const Outline& o) { p.lay(Face::TOP, bolt[c].ink, o, c); });
            both({ { 0.058 - g, 0.262 - g }, { 0.106 + g, 0.262 - g }, { 0.134 + g * 0.4, 0.44 + g }, { 0.128 - g * 0.4, 0.44 + g } }, [&](const Outline& o) { p.lay(Face::TOP, bolt[c].ink, o, c); });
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
            both({ { t.x - t.w - 0.01, -0.3 }, { t.x + t.w + 0.01, -0.3 }, { t.over + 0.012, t.to + 0.05 }, { t.over - 0.012, t.to + 0.05 } }, [&](const Outline& o) { p.lay(Face::TOP, Ink::SHADE, o, 0); });
            both({ { t.x - t.w, -0.3 }, { t.x + t.w, -0.3 }, { t.over, t.to } }, [&](const Outline& o) { p.lay(Face::TOP, t.ink, o, t.layer); });
        }
        p.lay(Face::TOP, Ink::GOLD, Artist::disc(0, -0.3, 0.082, 12), 1);
        p.lay(Face::TOP, Ink::WHITE, Artist::disc(0, -0.3, 0.06, 12), 2);
        const struct { double x, z, r; } stars[] = { { 0, 0.36, 0.045 }, { -0.12, 0.38, 0.026 }, { 0.125, 0.36, 0.022 }, { 0.09, 0.22, 0.02 }, { -0.085, 0.24, 0.018 } };
        for (const auto& t : stars) p.star(Face::TOP, Ink::WHITE, t.x, t.z, t.r, -kPi / 2, 2);
        p.lay(Face::SIDE, Ink::GOLD, Artist::disc(-0.09, 0.175, 0.045), 1);
        p.lay(Face::SIDE, Ink::WHITE, Artist::disc(-0.09, 0.175, 0.031), 2);
        p.lay(Face::SIDE, Ink::GOLD, { { -0.09, 0.13 }, { -0.09, 0.22 }, { 0.34, 0.2 } }, 1);
        p.lay(Face::SIDE, Ink::WHITE, { { -0.09, 0.146 }, { -0.09, 0.204 }, { 0.2, 0.19 } }, 2);
        wing(Face::TOP, Ink::GOLD, { { -0.13, 0.372 }, { -0.13, 0.448 }, { 0.17, 0.415 }, { 0.17, 0.405 } }, 0);
        wing(Face::TOP, Ink::WHITE, { { -0.13, 0.386 }, { -0.13, 0.434 }, { 0.08, 0.413 }, { 0.08, 0.407 } }, 1);
        wing(Face::TOP, Ink::GOLD, Artist::disc(-0.13, 0.41, 0.036), 0);
        wing(Face::TOP, Ink::WHITE, Artist::disc(-0.13, 0.41, 0.024), 1);
    }
}

inline void skip_shapes(int skin, const Artist& p) {
    // The board lies nine degrees across the car: u over it, v from its middle to its tail.
    const auto board = [&](Ink ink, Outline o, int layer) {
        const double c = std::cos(kPi / 20), s = std::sin(kPi / 20);
        for (auto& q : o) q = { 0.012 + q.first * c + q.second * s, 0.07 + q.second * c - q.first * s };
        p.trim(Face::TOP, ink, o, layer, 0.43, 0.45, -1, 1);
    };
    const auto bench = [&](Ink ink, const Outline& o, int layer) { p.trim(Face::TAIL, ink, o, layer, 0.26, 0.37, 0.13, 0.19); };
    const auto cage = [&](Ink ink, double z0, double z1, int layer) {
        for (const double m : { -1.0, 1.0 }) p.lay(Face::TOP, ink, { { m * 0.1, z0 }, { m * 0.2, z0 }, { m * 0.2, z1 }, { m * 0.1, z1 } }, layer);
    };
    if (skin == 0) {   // big wave: two swells with foam on them, rolling up the hood, the doors, the bench and the board
        const auto swell = [&](const auto& put, double at, double up, double half, double r, Ink water, int layer) {
            const int n = (int) std::ceil(half / (r * 1.7));
            for (int c = 0; c < 2; c++) {
                const Ink ink = c ? water : Ink::WHITE;
                const double y = at - up * c * r * 0.5;
                put(ink, rect(-half, y - up * (c ? 0.6 : r), half, y), layer + c);   // the foam only as deep as it shows
                for (int i = -n; i <= n; i++) put(ink, Artist::disc(i * r * 1.7 + (layer ? r * 0.85 : 0), y, r, 12), layer + c);
            }
        };
        const auto sea = [&](const auto& put, double first, double second, double up, double half, double r) {
            swell(put, first, up, half, r, Ink::TINT, 0);
            swell(put, second, up, half, r, Ink::SHADE, 2);
        };
        sea([&](Ink ink, const Outline& o, int layer) {
            Outline c = o;   // off the bars of the cage behind
            for (auto& q : c) q.second = std::min(q.second, -0.052);
            p.lay(Face::TOP, ink, c, layer);
        }, -0.275, -0.165, -1, 0.2, 0.056);
        sea([&](Ink ink, const Outline& o, int layer) { p.lay(Face::SIDE, ink, o, layer); }, 0.2, 0.145, 1, 0.22, 0.042);   // from wheel to wheel
        sea(board, -0.02, 0.13, -1, 0.09, 0.042);
        sea(bench, 0.322, 0.28, 1, 0.14, 0.034);
        cage(Ink::WHITE, 0.2, 0.225, 0);
        cage(Ink::SHADE, 0.225, 0.5, 0);
    } else if (skin == 1) {   // aloha: hibiscus and leaves, as on the shirt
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
            put(Ink::GOLD, Artist::disc(x, y, r * 0.3, 8), 2);
        };
        const auto hood = [&](Ink ink, const Outline& o, int layer) { p.lay(Face::TOP, ink, o, layer); };
        const auto door = [&](Ink ink, const Outline& o, int layer) { p.lay(Face::SIDE, ink, o, layer); };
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
        const auto hood = [&](Ink ink, const Outline& o, int layer) { p.lay(Face::TOP, ink, o, layer); };
        const auto door = [&](Ink ink, const Outline& o, int layer) { p.lay(Face::SIDE, ink, o, layer); };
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

inline std::vector<Shape> own_shapes(int skin, const Fit& f) {
    std::vector<Shape> s;
    const Artist p{ { s } };
    const std::string model = f.model;
    if (model == "vehicle-lemans") bolt_shapes(skin, p);
    if (model == "vehicle-buggy") skip_shapes(skin, p);
    return s;
}

inline bool faces(Face f, P3 n) {
    switch (f) {
        case Face::TOP: return n.y > 0.3;
        case Face::SIDE: return std::fabs(n.x) > 0.6;
        case Face::TAIL: return n.z > 0.6;
        case Face::ENDS: return std::fabs(n.z) > 0.6;
        case Face::FLANK: return std::fabs(n.x) > 0.8 && std::fabs(n.y) <= 0.3;
    }
    return false;
}

// `poly` cut down to what lies inside every half-space.
inline void clip(std::vector<Lifted>& poly, const std::vector<Half>& halves, std::vector<Lifted>& tmp) {
    for (const Half& h : halves) {
        tmp.clear();
        const auto at = [&](const Lifted& p) { return h.a * p.at.x + h.b * p.at.y + h.c * p.at.z - h.d; };
        const auto mix = [](const P3& p, const P3& q, double t) {
            return P3{ p.x + (q.x - p.x) * t, p.y + (q.y - p.y) * t, p.z + (q.z - p.z) * t };
        };
        for (size_t i = 0; i < poly.size(); i++) {
            const Lifted &p = poly[i], &q = poly[(i + 1) % poly.size()];
            const double dp = at(p), dq = at(q);
            if (dp <= 0) tmp.push_back(p);
            if ((dp < 0 && dq > 0) || (dp > 0 && dq < 0)) {
                const double t = dp / (dp - dq);
                tmp.push_back({ mix(p.at, q.at, t), mix(p.off, q.off, t) });
            }
        }
        poly.swap(tmp);
        if (poly.size() < 3) { poly.clear(); return; }
    }
}

inline double tri_area(const float* p, const float* q, const float* r) {
    const double ux = q[0] - p[0], uy = q[1] - p[1], uz = q[2] - p[2];
    const double vx = r[0] - p[0], vy = r[1] - p[1], vz = r[2] - p[2];
    const double cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    return std::sqrt(cx * cx + cy * cy + cz * cz) / 2;
}

constexpr double kPrintU = 0.375;   // toy_cars.py's PRINT_U
constexpr int kKitPaintRow = 2, kPaintsRow = 1, kGlassColumn = 13;
inline int column(const GlbMeshPrim& p, uint32_t v) { return (int) (p.uv[v * 2] * 16); }
inline int row(const GlbMeshPrim& p, uint32_t v) { return (int) (p.uv[v * 2 + 1] * 4); }
inline bool is_print(const GlbMeshPrim& p, uint32_t v) {
    const float u = p.uv[v * 2] * 16;
    return u - std::floor(u) < 0.44f;
}

// The column most of the car's paint row wears, by area; -1 when it has none.
inline int paint_column(const std::vector<GlbMeshNode>& nodes) {
    std::map<int, double> area;
    for (const GlbMeshNode& n : nodes) {
        for (const GlbMeshPrim& p : n.prims) {
            if (!p.textured) continue;
            for (size_t t = 0; t + 2 < p.idx.size(); t += 3) {
                const uint32_t v = p.idx[t];
                if (row(p, v) != kKitPaintRow || column(p, v) == kGlassColumn || is_print(p, v)) continue;
                area[column(p, v)] += tri_area(&p.pos[v * 3], &p.pos[p.idx[t + 1] * 3], &p.pos[p.idx[t + 2] * 3]);
            }
        }
    }
    int best = -1;
    double most = 0;
    for (const auto& [col, a] : area) if (a > most) { best = col; most = a; }
    return best;
}

// Where an ink sits in the atlas; `row0`, `column0` are the paint's own cell.
// Every ink samples off its column's middle, as toy_cars.py's prints do.
inline void ink_uv(Ink ink, double y, int row0, int column0, float* uv) {
    // toy_cars.py's own ramp: light at the top of the car.
    double pin = 1 - std::max(0.0, std::min(1.0, y / kCarHeight));
    int r = 3, c = 9;
    switch (ink) {
        case Ink::WHITE: break;
        case Ink::GOLD: r = 2; c = 5; break;
        case Ink::DARK: c = 1; break;
        case Ink::SHADE: r = row0; c = column0; pin = std::min(1.0, pin + 0.85); break;
        case Ink::TINT: r = row0; c = column0; pin = std::max(0.0, pin - 0.7); break;
    }
    uv[0] = (float) ((c + kPrintU) / 16);
    uv[1] = (float) (r * 0.25 + 0.03 + 0.19 * pin);
}

using Spot = std::array<int, 3>;
inline Spot spot(const float* p) {
    return { (int) std::lround(p[0] * 1e4), (int) std::lround(p[1] * 1e4), (int) std::lround(p[2] * 1e4) };
}

// Per corner of the mesh, the one offset that stands every face meeting there
// kLift off itself.
inline std::map<Spot, P3> corner_lifts(const GlbMeshPrim& in) {
    std::map<Spot, std::vector<P3>> meet;
    for (const uint32_t v : in.idx) {
        const P3 n{ in.normal[v * 3], in.normal[v * 3 + 1], in.normal[v * 3 + 2] };
        std::vector<P3>& ns = meet[spot(&in.pos[v * 3])];
        const bool known = std::any_of(ns.begin(), ns.end(),
                [&](const P3& m) { return m.x * n.x + m.y * n.y + m.z * n.z > 0.999; });
        if (!known) ns.push_back(n);
    }
    std::map<Spot, P3> out;
    for (const auto& [at, ns] : meet) {
        P3 sum{ 0, 0, 0 };
        for (const P3& n : ns) sum = { sum.x + n.x, sum.y + n.y, sum.z + n.z };
        const double len = std::sqrt(sum.x * sum.x + sum.y * sum.y + sum.z * sum.z);
        if (len < 1e-6) continue;
        double least = 1;
        for (const P3& n : ns) least = std::min(least, (sum.x * n.x + sum.y * n.y + sum.z * n.z) / len);
        const double k = kLift / std::max(least, kMitre) / len;
        out[at] = { sum.x * k, sum.y * k, sum.z * k };
    }
    return out;
}

// One primitive repainted. False when nothing on it is paint or livery.
inline bool paint_prim(const GlbMeshPrim& in, int column0, int color, int skin,
        const std::vector<Shape>& shapes, GlbMeshPrim& out) {
    if (!in.textured || in.normal.size() != in.pos.size()) return false;
    bool touched = false;
    out = in;
    out.idx.clear();
    std::vector<uint32_t> paint, trim;   // the paint triangles and the rest, by their first index
    for (size_t t = 0; t + 2 < in.idx.size(); t += 3) {
        const uint32_t v = in.idx[t];
        if (skin != 0 && is_print(in, v)) { touched = true; continue; }
        out.idx.insert(out.idx.end(), &in.idx[t], &in.idx[t] + 3);
        const bool painted = row(in, v) == kKitPaintRow && column(in, v) == column0;
        if (!is_print(in, v)) (painted ? paint : trim).push_back((uint32_t) t);
    }
    if (paint.empty() && !touched) return false;
    if (color >= 0) {
        std::vector<char> moved(in.pos.size() / 3, 0);
        for (const uint32_t t : paint) {
            for (int k = 0; k < 3; k++) {
                const uint32_t v = in.idx[t + k];
                if (moved[v]) continue;
                moved[v] = 1;
                out.uv[v * 2] = (color * 2 + 0.5f) / 16;
                out.uv[v * 2 + 1] -= (kKitPaintRow - kPaintsRow) * 0.25f;
            }
        }
    }
    std::vector<Lifted> poly, tmp;
    const std::map<Spot, P3> lifts = shapes.empty() ? std::map<Spot, P3>{} : corner_lifts(in);
    for (const Shape& s : shapes) {
        for (const uint32_t t : s.trim ? trim : paint) {
            const float* nf = &in.normal[in.idx[t] * 3];
            const P3 n{ nf[0], nf[1], nf[2] };
            if (!faces(s.face, n)) continue;
            poly.clear();
            for (int k = 0; k < 3; k++) {
                const float* p = &in.pos[in.idx[t + k] * 3];
                const auto off = lifts.find(spot(p));
                poly.push_back({ { p[0], p[1], p[2] },
                                 off != lifts.end() ? off->second : P3{ n.x * kLift, n.y * kLift, n.z * kLift } });
            }
            const double up = (kLift + kLayer * s.layer) / kLift;
            clip(poly, s.halves, tmp);
            if (poly.size() < 3) continue;
            const uint32_t base = (uint32_t) (out.pos.size() / 3);
            for (const auto& [p, off] : poly) {
                float uv[2];
                ink_uv(s.ink, p.y, color < 0 ? kKitPaintRow : kPaintsRow, color < 0 ? column0 : color * 2, uv);
                out.pos.insert(out.pos.end(), { (float) (p.x + off.x * up), (float) (p.y + off.y * up), (float) (p.z + off.z * up) });
                out.normal.insert(out.normal.end(), nf, nf + 3);
                out.uv.insert(out.uv.end(), uv, uv + 2);
            }
            for (uint32_t k = 1; k + 1 < poly.size(); k++) {
                if (tri_area(&out.pos[base * 3], &out.pos[(base + k) * 3], &out.pos[(base + k + 1) * 3]) < 1e-7) continue;
                out.idx.insert(out.idx.end(), { base, base + k, base + k + 1 });
            }
        }
    }
    // Only the corners a triangle still uses.
    std::vector<int32_t> to(out.pos.size() / 3, -1);
    GlbMeshPrim w;
    w.textured = true;
    for (uint32_t& i : out.idx) {
        if (to[i] < 0) {
            to[i] = (int32_t) (w.pos.size() / 3);
            w.pos.insert(w.pos.end(), &out.pos[i * 3], &out.pos[i * 3] + 3);
            w.normal.insert(w.normal.end(), &out.normal[i * 3], &out.normal[i * 3] + 3);
            w.uv.insert(w.uv.end(), &out.uv[i * 2], &out.uv[i * 2] + 2);
        }
        i = (uint32_t) to[i];
    }
    w.idx = std::move(out.idx);
    out = std::move(w);
    return true;
}

// Value::set appends, so an existing key is found and written in place.
inline Value* member(Value& o, const char* key) {
    if (o.type != Value::OBJ) return nullptr;
    for (auto& kv : o.obj) if (kv.first == key) return &kv.second;
    return nullptr;
}

}  // namespace carpaint_detail

// The GLB `bytes` painted in `color` (a kCarPaints index, or -1 for the colour
// it was built in) and wearing `skin`. {} when there is nothing to paint or the
// bytes are not a kit car: the caller then draws the model as it came.
inline std::vector<uint8_t> paint_car_glb(const uint8_t* bytes, size_t len, int color, int skin) {
    using namespace carpaint_detail;
    if (color >= kCarPaints || skin >= kCarSkins + kOwnSkins) return {};
    if (color < 0 && skin == 0) return {};
    const std::vector<GlbMeshNode> nodes = read_glb_meshes(bytes, len);
    const int col = paint_column(nodes);
    std::string text;
    if (col < 0 || !glb_json_chunk(bytes, len, text)) return {};
    Value doc;
    if (!json::Parser(text).parse(doc) || doc.type != Value::OBJ) return {};
    Value* meshes = member(doc, "meshes");
    Value* accessors = member(doc, "accessors");
    Value* views = member(doc, "bufferViews");
    Value* buffers = member(doc, "buffers");
    if (!meshes || !accessors || !views || !buffers || buffers->arr.empty()) return {};
    // read_glb_meshes accepted the file, so the second chunk is its one BIN.
    const size_t binAt = glbmesh_detail::kJsonPayloadStart + ((text.size() + 3) & ~(size_t) 3);
    if (binAt + 8 > len) return {};
    std::vector<uint8_t> bin(bytes + binAt + 8, bytes + std::min(len, binAt + 8 + (size_t) glbmesh_detail::le32(bytes + binAt)));

    const auto accessor = [&](const void* data, size_t size, int component, const char* type, size_t count,
                                  const GlbMeshPrim* bounds) {
        while (bin.size() % 4) bin.push_back(0);
        Value v = Value::Obj();
        v.set("buffer", Value::Num(0));
        v.set("byteOffset", Value::Num((double) bin.size()));
        v.set("byteLength", Value::Num((double) size));
        views->push(std::move(v));
        bin.insert(bin.end(), (const uint8_t*) data, (const uint8_t*) data + size);
        Value a = Value::Obj();
        a.set("bufferView", Value::Num((double) views->arr.size() - 1));
        a.set("componentType", Value::Num(component));
        a.set("count", Value::Num((double) count));
        a.set("type", Value::Str(type));
        if (bounds) {
            Value lo = Value::Arr(), hi = Value::Arr();
            for (int k = 0; k < 3; k++) {
                float mn = bounds->pos[k], mx = mn;
                for (size_t i = k; i < bounds->pos.size(); i += 3) {
                    mn = std::min(mn, bounds->pos[i]);
                    mx = std::max(mx, bounds->pos[i]);
                }
                lo.push(Value::Num(mn));
                hi.push(Value::Num(mx));
            }
            a.set("min", std::move(lo));
            a.set("max", std::move(hi));
        }
        accessors->push(std::move(a));
        return Value::Num((double) accessors->arr.size() - 1);
    };

    const Fit& fit = fit_of(nodes);
    const std::vector<Shape> shapes = skin < kCarSkins ? skin_shapes(skin, fit) : own_shapes(skin - kCarSkins, fit), none;
    std::vector<char> done(meshes->arr.size(), 0);
    bool any = false;
    for (const GlbMeshNode& n : nodes) {
        if (n.mesh < 0 || (size_t) n.mesh >= done.size() || done[n.mesh]) continue;
        done[n.mesh] = 1;
        Value* prims = member(meshes->arr[n.mesh], "primitives");
        if (!prims) return {};
        for (size_t i = 0; i < n.prims.size() && i < prims->arr.size(); i++) {
            GlbMeshPrim p;
            // A wheel turns, so no skin is laid on its hub.
            if (!paint_prim(n.prims[i], col, color, skin, n.name.rfind("wheel", 0) == 0 ? none : shapes, p)) continue;
            Value* attrs = member(prims->arr[i], "attributes");
            Value *pos = attrs ? member(*attrs, "POSITION") : nullptr, *nor = attrs ? member(*attrs, "NORMAL") : nullptr,
                  *uv = attrs ? member(*attrs, "TEXCOORD_0") : nullptr, *idx = member(prims->arr[i], "indices");
            if (!pos || !nor || !uv || !idx) return {};
            const size_t count = p.pos.size() / 3;
            *pos = accessor(p.pos.data(), p.pos.size() * 4, 5126, "VEC3", count, &p);
            *nor = accessor(p.normal.data(), p.normal.size() * 4, 5126, "VEC3", count, nullptr);
            *uv = accessor(p.uv.data(), p.uv.size() * 4, 5126, "VEC2", count, nullptr);
            if (count < 65535) {
                const std::vector<uint16_t> small(p.idx.begin(), p.idx.end());
                *idx = accessor(small.data(), small.size() * 2, 5123, "SCALAR", small.size(), nullptr);
            } else {
                *idx = accessor(p.idx.data(), p.idx.size() * 4, 5125, "SCALAR", p.idx.size(), nullptr);
            }
            any = true;
        }
    }
    if (!any) return {};
    while (bin.size() % 4) bin.push_back(0);
    Value* size = member(buffers->arr[0], "byteLength");
    if (!size) return {};
    *size = Value::Num((double) bin.size());

    std::vector<uint8_t> out = glb_with_json(bytes, binAt, ordered_stringify(doc));
    const size_t at = out.size();
    out.resize(at + 8 + bin.size());
    const auto put = [&](size_t o, uint32_t v) {
        for (int i = 0; i < 4; i++) out[o + i] = (uint8_t) ((v >> (8 * i)) & 0xFF);
    };
    put(8, (uint32_t) out.size());
    put(at, (uint32_t) bin.size());
    put(at + 4, glbmesh_detail::kBin);
    std::memcpy(out.data() + at + 8, bin.data(), bin.size());
    return out;
}

}  // namespace rt
}  // namespace ttp
