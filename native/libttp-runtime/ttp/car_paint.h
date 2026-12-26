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
};

constexpr double kLift = 0.0016;     // over the face; toy_cars.py lays its own prints at 0.002
constexpr double kLayer = 0.0011;    // and each layer over the last
constexpr int kLayers = 3;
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
        { "vehicle-streamliner", 0, 0.9, -0.42, 0.04, 0.36, 0, 0, 0.16, 0, 0.2, 0.055,
          { { Face::TOP, 0, -0.28, 0.07 }, { Face::TOP, 0.185, 0.33, 0.045 }, { Face::TOP, -0.185, 0.33, 0.045 }, { Face::TOP, 0.085, 0.27, 0.03 }, { Face::TOP, -0.085, 0.27, 0.03 } } },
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
    std::vector<uint32_t> paint;   // the paint triangles, by their first index
    for (size_t t = 0; t + 2 < in.idx.size(); t += 3) {
        const uint32_t v = in.idx[t];
        if (skin != 0 && is_print(in, v)) { touched = true; continue; }
        out.idx.insert(out.idx.end(), &in.idx[t], &in.idx[t] + 3);
        if (row(in, v) == kKitPaintRow && column(in, v) == column0 && !is_print(in, v)) paint.push_back((uint32_t) t);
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
        for (const uint32_t t : paint) {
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
    if (color >= kCarPaints || skin >= kCarSkins) return {};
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

    const std::vector<Shape> shapes = skin_shapes(skin, fit_of(nodes)), none;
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
