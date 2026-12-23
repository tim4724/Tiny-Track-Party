#pragma once
// The primitive/model kit the set-dressing, track and frame files share:
// unit prims, the bench/landmark model ids, and the toy-train path helpers.
// Split out of the original single-file TtpRenderer.cpp; header-inline so each
// including file sees one definition and no TU exports a symbol.
#include "TtpRendererImpl.h"

// Minimal primitive soup generators for the landmark builders (THREE-geometry
// layouts: primitives centred like their THREE counterparts). Verts append as
// {pos} + a caller-side transform + flat colour.
using PrimVerts = std::vector<float3>;
struct Prim { PrimVerts v; std::vector<uint32_t> i; };

// Per-FACE vertices, like THREE.BoxGeometry. Sharing the 8 corners let
// accumulateNormals average the three face normals into each corner, so every
// box came out SMOOTH-shaded — a gradient across each wall instead of six flat
// tones (the doghouse's brown was the tell).
inline Prim primBox(float w, float h, float d) {
    Prim p;
    const float x = w / 2, y = h / 2, z = d / 2;
    const float3 c[8] = { { -x, -y, -z }, { x, -y, -z }, { -x, y, -z }, { x, y, -z },
                          { -x, -y, z }, { x, -y, z }, { -x, y, z }, { x, y, z } };
    static const uint32_t FACE[6][6] = {
        { 0,2,1, 1,2,3 }, { 4,5,6, 5,7,6 }, { 0,1,4, 1,5,4 },
        { 2,6,3, 3,6,7 }, { 0,4,2, 2,4,6 }, { 1,3,5, 3,7,5 },
    };
    for (const auto& f : FACE) {
        uint32_t map[8];
        bool has[8] = {};
        for (int k = 0; k < 6; k++) {
            const uint32_t src = f[k];
            if (!has[src]) {
                map[src] = (uint32_t) p.v.size();
                p.v.push_back(c[src]);
                has[src] = true;
            }
            p.i.push_back(map[src]);
        }
    }
    return p;
}
inline Prim primCylinder(float rTop, float rBot, float h, int seg) {
    Prim p;
    for (int j = 0; j <= seg; j++) {
        const float a = (float) j / seg * 2.0f * (float) M_PI;
        p.v.push_back({ std::cos(a) * rBot, -h / 2, std::sin(a) * rBot });
        p.v.push_back({ std::cos(a) * rTop, h / 2, std::sin(a) * rTop });
    }
    for (int j = 0; j < seg; j++) {
        const uint32_t a = j * 2, b = a + 1, c2 = a + 2, d = a + 3;
        p.i.insert(p.i.end(), { a, c2, b, b, c2, d });
    }
    // Caps get their OWN rim vertices (THREE.CylinderGeometry does the same):
    // sharing the wall's rim rounds the top edge off into the side.
    const uint32_t capBase = (uint32_t) p.v.size();
    for (int j = 0; j <= seg; j++) {
        const float a = (float) j / seg * 2.0f * (float) M_PI;
        p.v.push_back({ std::cos(a) * rBot, -h / 2, std::sin(a) * rBot });
        p.v.push_back({ std::cos(a) * rTop, h / 2, std::sin(a) * rTop });
    }
    const uint32_t botC = (uint32_t) p.v.size(); p.v.push_back({ 0, -h / 2, 0 });
    const uint32_t topC = (uint32_t) p.v.size(); p.v.push_back({ 0, h / 2, 0 });
    for (int j = 0; j < seg; j++) {
        p.i.insert(p.i.end(), { botC, capBase + (uint32_t) j * 2,
                capBase + (uint32_t) (j + 1) * 2 });
        p.i.insert(p.i.end(), { topC, capBase + (uint32_t) (j + 1) * 2 + 1,
                capBase + (uint32_t) j * 2 + 1 });
    }
    return p;
}
inline Prim primCone(float r, float h, int seg) { return primCylinder(0.001f, r, h, seg); }
inline Prim primIco(float r) {
    Prim p;
    const float T = (1.0f + std::sqrt(5.0f)) / 2.0f;
    const float3 V[12] = { { -1, T, 0 }, { 1, T, 0 }, { -1, -T, 0 }, { 1, -T, 0 },
                           { 0, -1, T }, { 0, 1, T }, { 0, -1, -T }, { 0, 1, -T },
                           { T, 0, -1 }, { T, 0, 1 }, { -T, 0, -1 }, { -T, 0, 1 } };
    const int F[20][3] = { { 0,11,5 },{ 0,5,1 },{ 0,1,7 },{ 0,7,10 },{ 0,10,11 },
                           { 1,5,9 },{ 5,11,4 },{ 11,10,2 },{ 10,7,6 },{ 7,1,8 },
                           { 3,9,4 },{ 3,4,2 },{ 3,2,6 },{ 3,6,8 },{ 3,8,9 },
                           { 4,9,5 },{ 2,4,11 },{ 6,2,10 },{ 8,6,7 },{ 9,8,1 } };
    const float inv = r / std::sqrt(1 + T * T);
    // SOUP, not shared corners: PolyhedronGeometry flat-shades at detail 0
    // (computeVertexNormals per face), and the faceted read is the point —
    // boulders, pebbles, scrub and the hoodoo caps all want it.
    for (const auto& f : F) {
        for (const int k : { 0, 1, 2 }) {
            p.i.push_back((uint32_t) p.v.size());
            p.v.push_back(V[f[k]] * inv);
        }
    }
    return p;
}
// A tuft of `n` blades leaning out of one root, the tallest `h`: three-sided
// spikes with no base, three triangles a blade.
inline Prim primTuft(float h, int n) {
    Prim p;
    for (int i = 0; i < n; i++) {
        const float a = (float) i * 2.4f, k = (float) i / (float) n;
        const float lean = 0.1f + 0.5f * k, tall = h * (1.0f - 0.35f * k), w = 0.07f;
        const float3 root = { std::cos(a) * 0.12f * k, 0, std::sin(a) * 0.12f * k };
        const float3 tip = root + float3{ std::cos(a) * lean * h, tall, std::sin(a) * lean * h };
        for (int s = 0; s < 3; s++) {
            const float b0 = a + (float) s * 2.0944f, b1 = a + (float) (s + 1) * 2.0944f;
            for (const float3& v : { tip, root + float3{ std::cos(b1) * w, -0.1f, std::sin(b1) * w },
                                     root + float3{ std::cos(b0) * w, -0.1f, std::sin(b0) * w } }) {
                p.i.push_back((uint32_t) p.v.size());
                p.v.push_back(v);
            }
        }
    }
    return p;
}
// The flowers on the first `n` blades of a primTuft(h, blades): one head each,
// soup in the head's own frame laid at the blade's tip. `tilt` is how far a
// head leans out of the vertical with its blade's bearing (0 upright, 1 facing
// the horizon); `head(tri)` emits its triangles as (out, up, along) points,
// `up` the way the flower faces.
template <class Head>
inline Prim primTuftHeads(float h, int blades, int n, float tilt, Head head) {
    Prim p;
    for (int i = 0; i < n; i++) {
        const float a = (float) i * 2.4f, k = (float) i / (float) blades;
        const float lean = 0.1f + 0.5f * k, tall = h * (1.0f - 0.35f * k);
        const float ca = std::cos(a), sa = std::sin(a);
        const float3 tip = { ca * (0.12f * k + lean * h), tall, sa * (0.12f * k + lean * h) };
        const float c = std::cos(tilt * 1.5708f), s = std::sin(tilt * 1.5708f);
        const float3 up = { ca * s, c, sa * s }, out = { ca * c, -s, sa * c }, along = cross(out, up);
        head([&](float3 u, float3 v, float3 w) {
            for (const float3& q : { u, v, w }) {
                p.i.push_back((uint32_t) p.v.size());
                p.v.push_back(tip + out * q.x + up * q.y + along * q.z);
            }
        });
    }
    return p;
}
// A ring of `n` points of radius `r` at height `y`, point `i` (a half counts).
inline float3 headRing(float r, float y, int n, float i) {
    const float b = i * 6.2831853f / (float) n;
    return { std::cos(b) * r, y, std::sin(b) * r };
}
// A cone's worth of triangles between a ring and a point, facing away from it
// (`out`) or, a bowl's inside, toward it.
template <class Tri>
inline void headFan(const Tri& tri, float r, float y, int n, float3 apex, bool outward, float off = 0) {
    for (int i = 0; i < n; i++) {
        const float3 a = headRing(r, y, n, (float) i + off), b = headRing(r, y, n, (float) i + 1 + off);
        if ((apex.y > y) == outward) tri(apex, b, a); else tri(apex, a, b);
    }
}
// One level of THREE.IcosahedronGeometry's subdivision (detail 1): each face
// split into four, every vertex pushed back onto the sphere.
inline Prim primIcoDetail(float r, int detail) {
    Prim p = primIco(1.0f);
    if (detail <= 0) { for (float3& v : p.v) v = v * r; return p; }
    for (int d = 0; d < detail; d++) {
        Prim q;
        // SHARE the corners: PolyhedronGeometry normalizes its normals once it
        // subdivides (detail > 0), so the result reads as a smooth ball, and
        // shared corners are what let accumulateNormals average into that.
        std::unordered_map<uint64_t, uint32_t> seen;
        const auto vert = [&](const float3& v) {
            const auto key = [](float f) { return (uint64_t) (uint32_t) std::lround(f * 100000.0f); };
            const uint64_t k = key(v.x) * 73856093ull ^ key(v.y) * 19349663ull ^ key(v.z) * 83492791ull;
            const auto it = seen.find(k);
            if (it != seen.end()) return it->second;
            const uint32_t idx = (uint32_t) q.v.size();
            q.v.push_back(v);
            seen[k] = idx;
            return idx;
        };
        for (size_t t = 0; t + 2 < p.i.size(); t += 3) {
            const float3 a = p.v[p.i[t]], b = p.v[p.i[t + 1]], c = p.v[p.i[t + 2]];
            const float3 ab = normalize((a + b) * 0.5f);
            const float3 bc = normalize((b + c) * 0.5f);
            const float3 ca = normalize((c + a) * 0.5f);
            const uint32_t ia = vert(a), ib = vert(b), ic = vert(c);
            const uint32_t iab = vert(ab), ibc = vert(bc), ica = vert(ca);
            for (const uint32_t k : { ia, iab, ica, iab, ib, ibc, ica, ibc, ic, iab, ibc, ica }) {
                q.i.push_back(k);
            }
        }
        p = q;
    }
    for (float3& v : p.v) v = v * r;
    return p;
}

// UV sphere over a PHI RANGE (THREE.SphereGeometry's phiStart/phiLength args):
// the seashell is the top half of a squashed dome. A row that ends at a pole
// keeps one triangle per quad, as THREE's does: the other has two corners on
// the pole and covers nothing (at phi = PI only to float precision).
inline Prim primSphereBand(float r, int ws, int hs, float phi0, float phiLen) {
    Prim p;
    for (int iy = 0; iy <= hs; iy++) {
        const float phi = phi0 + (float) iy / hs * phiLen;
        for (int ix = 0; ix <= ws; ix++) {
            const float th = (float) ix / ws * 2.0f * (float) M_PI;
            p.v.push_back({ -std::cos(th) * std::sin(phi) * r, std::cos(phi) * r,
                            std::sin(th) * std::sin(phi) * r });
        }
    }
    const int stride = ws + 1;
    const bool topPole = phi0 <= 0.0f;
    const bool bottomPole = phi0 + phiLen >= (float) M_PI;
    for (int iy = 0; iy < hs; iy++) {
        for (int ix = 0; ix < ws; ix++) {
            const uint32_t a = iy * stride + ix, b = a + stride;
            if (iy != 0 || !topPole) p.i.insert(p.i.end(), { a, b, a + 1 });
            if (iy != hs - 1 || !bottomPole) p.i.insert(p.i.end(), { a + 1, b, b + 1 });
        }
    }
    return p;
}

inline Prim primSphere(float r, int ws, int hs) {
    return primSphereBand(r, ws, hs, 0.0f, (float) M_PI);
}
inline Prim primTorusArc(float R, float tube, int tubeSeg, int radSeg, float arc) {
    Prim p;
    for (int j = 0; j <= radSeg; j++) {
        const float u = (float) j / radSeg * arc;
        for (int k = 0; k <= tubeSeg; k++) {
            const float v = (float) k / tubeSeg * 2.0f * (float) M_PI;
            p.v.push_back({ (R + tube * std::cos(v)) * std::cos(u),
                            tube * std::sin(v),
                            (R + tube * std::cos(v)) * std::sin(u) });
        }
    }
    const int stride = tubeSeg + 1;
    for (int j = 0; j < radSeg; j++) {
        for (int k = 0; k < tubeSeg; k++) {
            const uint32_t a = j * stride + k, b = a + stride;
            p.i.insert(p.i.end(), { a, b, a + 1, a + 1, b, b + 1 });
        }
    }
    return p;
}
inline Prim applyPre(Prim p, const mat4f& m) {
    for (auto& v : p.v) v = (m * float4{ v, 1 }).xyz;
    return p;
}

// A flat PLATE: a convex outline in the (y,z) plane, extruded by `t` along x.
//
// The one shape neither a box nor a cylinder makes — a fin, a cowcatcher, a
// hat brim, a nameplate. Every model that wanted one before either did without
// or spent a rotated box on it, which is why the rocket's fins were rectangles
// standing straight up rather than anything swept. Outline points are (y, z)
// and must be convex and consistently wound; the material culls nothing, so a
// backwards winding costs shading, not visibility.
inline Prim primPlate(const std::vector<std::pair<float, float>>& yz, float t) {
    Prim p;
    const uint32_t n = (uint32_t) yz.size();
    if (n < 3) return p;
    const float h = t / 2;
    for (int side = 0; side < 2; side++) {
        for (const auto& q : yz) p.v.push_back({ side ? h : -h, q.first, q.second });
    }
    for (uint32_t k = 1; k + 1 < n; k++) {
        p.i.insert(p.i.end(), { 0u, k + 1, k });                    // -x face
        p.i.insert(p.i.end(), { n, n + k, n + k + 1 });             // +x face
    }
    for (uint32_t k = 0; k < n; k++) {                              // the rim
        const uint32_t a = k, b = (k + 1) % n;
        p.i.insert(p.i.end(), { a, b, n + b, a, n + b, n + a });
    }
    return p;
}

// ---------------------------------------------------------------------------
// Procedural props and items
//
// Everything emits through a `part` callback in the model's OWN local frame
// (y up, +z forward, origin on the ground for the standing models and at the
// body centre for the rocket, whose +y is its nose). Placement, yaw and world
// offset are the caller's.

// ---------------------------------------------------------------------------

using PartFn = std::function<void(const Prim&, float, float, float, uint32_t, float)>;

inline const mat4f rotXm(float a) { return mat4f::rotation(a, float3{ 1, 0, 0 }); }
inline const mat4f rotYm(float a) { return mat4f::rotation(a, float3{ 0, 1, 0 }); }
inline const mat4f rotZm(float a) { return mat4f::rotation(a, float3{ 0, 0, 1 }); }

// ---- Comet Long rocket ----------------------------------------------------
// The flight meshes, smoke origin, and asset gallery share the model scale.
constexpr float kRocketMeshScale = 1.12f * 0.90f;
constexpr float kRocketFlameLength = 0.135f;
constexpr float kRocketBodyExtension = 0.095f;
constexpr float kRocketTailY = -0.140f - kRocketBodyExtension * 0.5f;
constexpr float kRocketTailHeight = 0.090f;
constexpr float kRocketFlameMount = -0.192f - kRocketBodyExtension * 0.5f;

inline void buildRocketModel(const PartFn& part) {
    constexpr float shift = kRocketBodyExtension * 0.5f;
    constexpr uint32_t TEAL = 0x21b9b0, CREAM = 0xfff3e0, DARK = 0x37414f, PEACH = 0xff885f;
    part(primCylinder(0.098f, 0.105f, 0.190f + kRocketBodyExtension, 16), 0, 0, 0, TEAL, 1.0f);
    part(applyPre(primSphere(0.098f, 16, 10), mat4f::scaling(float3{ 1, 1.25f, 1 })),
            0, 0.095f + shift, 0, CREAM, 1.0f);
    part(primCylinder(0.105f, 0.050f, kRocketTailHeight, 16), 0, kRocketTailY, 0, DARK, 1.0f);
    const Prim fin = primPlate({ { 0.010f, 0.083f }, { -0.132f, 0.085f },
                                 { -0.164f, 0.153f }, { -0.082f, 0.163f } }, 0.025f);
    for (int i = 0; i < 3; ++i) {
        const float angle = (float) i * (2.0f * (float) M_PI / 3);
        part(applyPre(fin, rotYm(angle)), 0, -shift, 0, PEACH, 1.0f);
    }
}

// ---- garden gnome ---------------------------------------------------------
// Origin on the ground, facing +z.
inline void buildGnomeModel(const PartFn& part) {
    constexpr uint32_t COAT = 0x3b6fb0, BOOT = 0x4a3a2e, SKIN = 0xf0c8a2,
                       NOSE = 0xe8a87e, HAIR = 0xf5f2ea, HAT = 0xd8463f,
                       GOLD = 0xf2c14e, INK = 0x2a2735, ROSY = 0xe89a86;
    for (const int sd : { -1, 1 }) {
        part(primIcoDetail(0.155f, 1), sd * 0.25f, 0.11f, 0.13f, BOOT, 1.0f);
        part(primIcoDetail(0.095f, 1), sd * 0.25f, 0.075f, 0.29f, BOOT, 0.92f);
    }
    part(primCone(0.64f, 1.28f, 14), 0, 0.64f, 0, COAT, 1.0f);
    part(primTorusArc(0.375f, 0.072f, 8, 22, 2.0f * (float) M_PI), 0, 0.62f, 0, BOOT, 1.0f);
    part(primBox(0.17f, 0.15f, 0.07f), 0, 0.62f, 0.40f, GOLD, 1.0f);
    for (const int sd : { -1, 1 }) {
        part(applyPre(primCylinder(0.085f, 0.105f, 0.44f, 9), rotZm(sd * 0.62f)),
                sd * 0.31f, 0.82f, 0.07f, COAT, 1.0f);
        part(primSphere(0.10f, 9, 7), sd * 0.50f, 0.63f, 0.13f, SKIN, 1.0f);
    }
    part(primSphere(0.36f, 14, 10), 0, 1.42f, 0, SKIN, 1.0f);
    for (const int sd : { -1, 1 }) {
        part(primSphere(0.046f, 8, 6), sd * 0.135f, 1.505f, 0.305f, INK, 1.0f);
        part(primIcoDetail(0.078f, 1), sd * 0.225f, 1.40f, 0.255f, ROSY, 1.0f);
        part(primIcoDetail(0.10f, 1), sd * 0.125f, 1.305f, 0.305f, HAIR, 1.0f);
    }
    part(primIcoDetail(0.115f, 1), 0, 1.40f, 0.335f, NOSE, 1.0f);
    {
        Prim b1 = primIcoDetail(0.335f, 1);
        for (auto& v : b1.v) { v.y *= 1.15f; v.z *= 0.62f; }
        part(b1, 0, 1.14f, 0.18f, HAIR, 1.0f);
        Prim b2 = primIcoDetail(0.245f, 1);
        for (auto& v : b2.v) { v.y *= 1.20f; v.z *= 0.60f; }
        part(b2, 0, 0.88f, 0.215f, HAIR, 0.97f);
        part(primIcoDetail(0.15f, 1), 0, 0.70f, 0.235f, HAIR, 0.94f);
    }

    part(primCylinder(0.50f, 0.545f, 0.09f, 16), 0, 1.66f, 0, HAT, 1.0f);
    part(applyPre(primCone(0.44f, 1.20f, 14), rotXm(-0.14f)), 0, 2.28f, -0.02f, HAT, 1.0f);
    part(primSphere(0.085f, 8, 6), 0, 2.874f, -0.104f, HAT, 0.95f);
}

// ---- starfish -------------------------------------------------------------
// Beach clutter. The theme supplies the tint.
inline void buildStarfishModel(const PartFn& part, uint32_t hex) {
    const float TAU = 2.0f * (float) M_PI;
    // Extrude a single low silhouette so the arms share one flat top.
    Prim p;
    constexpr int ARMS = 5, PTS = ARMS * 4; // 3-point blunt tip + 1 valley
    constexpr float H = 0.06f, INSET = 0.9f;
    float ox[PTS], oz[PTS];
    for (int k = 0; k < ARMS; k++) {
        const float a = (float) k / ARMS * TAU;
        const float ta[4] = { a - 0.14f, a, a + 0.14f, a + (float) M_PI / ARMS };
        const float tr[4] = { 0.43f, 0.47f, 0.43f, 0.18f };
        for (int j = 0; j < 4; j++) {
            ox[k * 4 + j] = std::cos(ta[j]) * tr[j];
            oz[k * 4 + j] = std::sin(ta[j]) * tr[j];
        }
    }
    // Wall vertex pairs, wrap-duplicated like primCylinder's — same axis
    // convention and winding, so the two can be compared line for line.
    for (int j = 0; j <= PTS; j++) {
        const int i = j % PTS;
        p.v.push_back({ ox[i], 0, oz[i] });
        p.v.push_back({ ox[i] * INSET, H, oz[i] * INSET });
    }
    for (int j = 0; j < PTS; j++) {
        const uint32_t a = j * 2, b = a + 1, c2 = a + 2, d = a + 3;
        p.i.insert(p.i.end(), { a, c2, b, b, c2, d });
    }
    // Flat top: its own rim verts so the edge stays crisp, fanned from the
    // centroid at the same height — no peak, per the pick.
    const uint32_t capBase = (uint32_t) p.v.size();
    for (int j = 0; j <= PTS; j++) {
        const int i = j % PTS;
        p.v.push_back({ ox[i] * INSET, H, oz[i] * INSET });
    }
    const uint32_t mid = (uint32_t) p.v.size();
    p.v.push_back({ 0, H, 0 });
    for (int j = 0; j < PTS; j++)
        p.i.insert(p.i.end(), { mid, capBase + (uint32_t) j + 1, capBase + (uint32_t) j });
    part(p, 0, 0, 0, hex, 1.0f);
}
