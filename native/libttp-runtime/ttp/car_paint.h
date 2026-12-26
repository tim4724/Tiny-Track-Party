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
//     The bare car goes to a neutral swatch instead (kCpuPaints).
//   - a corner off its column's middle (PRINT_U in scripts/toy_cars.py) is the
//     car's own LIVERY, which any skin but the original drops.
//
// A SKIN is a list of convex shapes (ttp/car_skins.h, drawn car by car) cut out
// of the car by half-spaces in its own frame, each piece laid a hair over the
// face it was cut from, like the liveries toy_cars.py prints, and each LAYER of
// a skin a hair over the one before. The lift is mitred at the car's edges, so a
// stripe runs over a chamfer without the paint showing through the fold.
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
#include "ttp/car_skins.h"
#include "ttp/glb_mesh.h"

namespace ttp {
namespace rt {

// The paints, one per protocol CAR_COLORS entry and in its order.
constexpr int kCarPaints = 8;

namespace carpaint_detail {

struct P3 { double x, y, z; };
// A point on a face and where it goes when its skin is lifted off it.
struct Lifted { P3 at, off; };

constexpr double kLift = 0.0016;     // over the face; toy_cars.py lays its own prints at 0.002
constexpr double kLayer = 0.0011;    // and each layer over the last
constexpr double kMitre = 0.55;      // a box's corner; a knife edge would throw the lift far out
constexpr double kCarHeight = 0.45;  // toy_cars.CAR_H: what a colour's ramp runs over

inline bool faces(Face f, P3 n) {
    switch (f) {
        case Face::TOP: return n.y > 0.3;
        case Face::SIDE: return std::fabs(n.x) > 0.6;
        case Face::TAIL: return n.z > 0.6;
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
// What the bare car, a CPU's, is painted: the kit's own white, silver and cream
// ramps, so every bright car on the track is a player's. theme.css's --cpu-*
// tokens are the same three for the flat pictures.
struct Cell { int column, row; };
constexpr Cell kCpuPaints[] = { { 9, 3 }, { 7, 3 }, { 1, 2 } };
constexpr int kCpuPaintCount = 3;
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
                const Cell to = skin == kSkinBare ? kCpuPaints[color % kCpuPaintCount] : Cell{ color * 2, kPaintsRow };
                out.uv[v * 2] = (to.column + 0.5f) / 16;
                out.uv[v * 2 + 1] += (to.row - kKitPaintRow) * 0.25f;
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

    std::vector<Shape> shapes;
    const std::vector<Shape> none;
    for (const GlbMeshNode& n : nodes) if (shapes.empty()) shapes = skin_shapes(n.name, skin);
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
