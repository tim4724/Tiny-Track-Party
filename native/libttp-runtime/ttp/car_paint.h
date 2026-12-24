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
// the liveries toy_cars.py prints. The lift is mitred at the car's edges, so a
// stripe runs over a chamfer without the paint showing through the fold. So one skin fits every car, chamfers and
// wings included, and a new car needs nothing.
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
enum class Face { TOP, SIDE, TAIL, FLANK, ANY };
enum class Ink { WHITE, GOLD, RED };
struct Shape {
    Face face;
    Ink ink;
    std::vector<Half> halves;
};

constexpr double kLift = 0.0022;     // over the face; toy_cars.py lays its own prints at 0.002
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
inline Shape top(Ink ink, const Outline& xz) { return { Face::TOP, ink, prism(xz, 0, 2) }; }
inline Shape side(Ink ink, const Outline& zy) { return { Face::SIDE, ink, prism(zy, 2, 1) }; }
inline Shape tail(Ink ink, const Outline& xy) { return { Face::TAIL, ink, prism(xy, 0, 1) }; }
inline Outline rect(double x0, double y0, double x1, double y1) {
    return { { x0, y0 }, { x1, y0 }, { x1, y1 }, { x0, y1 } };
}
inline Outline disc(double x, double y, double r, int n = 8) {
    Outline o;
    for (int i = 0; i < n; i++) {
        const double a = 2 * 3.14159265358979323846 * (i + 0.5) / n;
        o.push_back({ x + r * std::cos(a), y + r * std::sin(a) });
    }
    return o;
}

// The flames' ink has to stand off the paint it licks over.
inline Ink flame_ink(int color) {
    return color == 1 || color == 6 ? Ink::RED : Ink::GOLD;   // amber, orange
}

inline std::vector<Shape> skin_shapes(int skin, int color) {
    std::vector<Shape> s;
    const Ink w = Ink::WHITE;
    switch (skin) {
        case 1:   // stripes: a pair the length of the car
            for (const double m : { -1.0, 1.0 }) {
                s.push_back(top(w, rect(m * 0.018, -1, m * 0.066, 1)));
                s.push_back(tail(w, rect(m * 0.018, 0, m * 0.066, 1)));
            }
            break;
        case 2:   // two-tone: white from the belt line up
            s.push_back({ Face::ANY, w, { { 0, -1, 0, -0.302 } } });
            break;
        case 3:   // checkers: all over, but for the two ends, which stay the player's colour
            for (int i = -7; i <= 7; i++) {
                for (int j = -7; j <= 7; j++) {
                    if ((i + j) & 1) continue;
                    const double a = 0.08;   // one square centred on the car's middle
                    const Outline square = rect((i - 0.5) * a, (j - 0.5) * a, (i + 0.5) * a, (j + 0.5) * a);
                    s.push_back(top(w, square));
                    if (j >= 0) s.push_back({ Face::FLANK, w, prism(square, 2, 1) });
                }
            }
            break;
        case 4: {   // flames: licking back from the nose, and again off the roof
            const Ink f = flame_ink(color);
            const auto tongues = [&](double z0, double len) {
                const double xs[] = { -0.2, -0.12, -0.04, 0.04, 0.12, 0.2 };
                const double tip[] = { 0.62, 0.82, 1.0, 0.82, 0.62 };
                for (int i = 0; i < 5; i++) {
                    s.push_back(top(f, { { xs[i], z0 }, { xs[i + 1], z0 },
                                         { (xs[i] + xs[i + 1]) / 2, z0 + len * tip[i] } }));
                }
            };
            s.push_back(top(f, rect(-0.2, -0.5, 0.2, -0.3)));
            tongues(-0.3, 0.3);
            s.push_back(top(f, rect(-0.2, 0.02, 0.2, 0.07)));
            tongues(0.07, 0.36);
            s.push_back(side(f, rect(-0.5, 0, -0.13, 0.5)));
            const double y[] = { 0.1, 0.155, 0.205, 0.255, 0.31 };
            const double reach[] = { 0.12, 0.26, 0.2, 0.3 };
            for (int i = 0; i < 4; i++) {
                s.push_back(side(f, { { -0.13, y[i] }, { -0.13, y[i + 1] },
                                      { -0.13 + reach[i], (y[i] + y[i + 1]) / 2 + 0.012 } }));
            }
            break;
        }
        case 5:   // zigzag: arrowheads pointing where the car goes
            for (int k = 0; k < 6; k++) {
                const double z = -0.4 + 0.15 * k, t = 0.06, d = 0.11;
                for (const double m : { -1.0, 1.0 }) {
                    s.push_back(top(w, { { 0, z }, { 0, z + t }, { m * 0.2, z + d + t }, { m * 0.2, z + d } }));
                }
            }
            for (int k = 0; k < 4; k++) {
                const double z = -0.2 + 0.1 * k;
                s.push_back(side(w, { { z, 0.17 }, { z + 0.05, 0.235 }, { z + 0.05, 0.263 }, { z, 0.198 } }));
                s.push_back(side(w, { { z + 0.05, 0.235 }, { z + 0.1, 0.17 }, { z + 0.1, 0.198 }, { z + 0.05, 0.263 } }));
            }
            break;
        case 6:   // dots
            for (int j = 0; j < 9; j++) {
                const double z = -0.41 + 0.1 * j;
                for (int i = -2; i <= 2; i++) {
                    s.push_back(top(w, disc(i * 0.092 + (j & 1 ? 0.046 : 0), z, 0.026)));
                }
                s.push_back(side(w, disc(z, j & 1 ? 0.18 : 0.24, 0.024)));
            }
            break;
        case 7: {   // stars: a big one on the roof, one on the deck, one a door
            const auto star = [&](Face face, double x, double y, double r, double up) {
                Outline in;
                std::vector<Outline> parts;
                for (int i = 0; i < 5; i++) {
                    const double a = up + 2 * 3.14159265358979323846 * i / 5, h = 3.14159265358979323846 / 5;
                    const auto at = [&](double rr, double t) {
                        return std::make_pair(x + rr * std::cos(t), y + rr * std::sin(t));
                    };
                    in.push_back(at(r * 0.45, a + h));
                    parts.push_back({ at(r, a), at(r * 0.45, a + h), at(r * 0.45, a - h) });
                }
                parts.push_back(in);
                for (const Outline& o : parts) {
                    s.push_back(face == Face::TOP ? top(w, o) : side(w, o));
                }
            };
            const double half = 3.14159265358979323846 / 2;
            star(Face::TOP, 0, -0.27, 0.085, -half);
            star(Face::TOP, 0, 0.06, 0.095, -half);
            star(Face::TOP, 0, 0.3, 0.085, -half);
            star(Face::TOP, -0.12, 0.4, 0.05, -half);
            star(Face::TOP, 0.12, 0.4, 0.05, -half);
            star(Face::SIDE, 0.0, 0.205, 0.06, half);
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
        case Face::FLANK: return std::fabs(n.x) > 0.8 && std::fabs(n.y) <= 0.3;
        case Face::ANY: return true;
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

inline void ink_uv(Ink ink, double y, float* uv) {
    // RED is the first paint, never the kit's own red: that cell is a car's body.
    const int r = ink == Ink::WHITE ? 3 : ink == Ink::GOLD ? 2 : kPaintsRow;
    const int c = ink == Ink::WHITE ? 9 : ink == Ink::GOLD ? 5 : 0;
    // toy_cars.py's own ramp: light at the top of the car.
    const double pin = 1 - std::max(0.0, std::min(1.0, y / kCarHeight));
    uv[0] = (float) ((c + 0.5) / 16);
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
        const double k = kLift / std::max(least, 0.4) / len;   // a knife edge would throw it far out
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
            clip(poly, s.halves, tmp);
            if (poly.size() < 3) continue;
            const uint32_t base = (uint32_t) (out.pos.size() / 3);
            for (const auto& [p, off] : poly) {
                float uv[2];
                ink_uv(s.ink, p.y, uv);
                out.pos.insert(out.pos.end(), { (float) (p.x + off.x), (float) (p.y + off.y), (float) (p.z + off.z) });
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

    const std::vector<Shape> shapes = skin_shapes(skin, color);
    std::vector<char> done(meshes->arr.size(), 0);
    bool any = false;
    for (const GlbMeshNode& n : nodes) {
        if (n.mesh < 0 || (size_t) n.mesh >= done.size() || done[n.mesh]) continue;
        done[n.mesh] = 1;
        Value* prims = member(meshes->arr[n.mesh], "primitives");
        if (!prims) return {};
        for (size_t i = 0; i < n.prims.size() && i < prims->arr.size(); i++) {
            GlbMeshPrim p;
            if (!paint_prim(n.prims[i], col, color, skin, shapes, p)) continue;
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
