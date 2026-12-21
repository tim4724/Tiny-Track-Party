// carfootprint_check — the car contact shadow's SHAPE (ttp/car_footprint.h),
// executed on every leg the way the four-legs rule wants header-inline library
// code to be. The renderer that consumes it is compiled by no ctest at all.
//
// No corpus and no oracle: what a shadow should LOOK like is a taste question
// answered on the glass. What this pins is the handful of claims the
// consumer cannot function without, and every one of them is a claim a silent
// mistake would satisfy just as well as a correct implementation:
//
//   * THE FRAME. The footprint lands at 1/overscan of the mask, centred, so a
//     mask and the stamp quad that samples it agree on scale.
//   * THE ORIENTATION. v = 1 is the car's NOSE. On a left-right symmetric car
//     this is the only axis whose sign can show, and getting it backwards
//     points every shadow the wrong way down the track.
//   * SHAPE SURVIVES. Two different outlines in the SAME bounding box come out
//     as different masks — which is the whole point, because the four roster
//     cars have all but identical AABBs.
//   * FAILURE IS EMPTY. Nothing to rasterize answers {} so the caller can fall
//     back, rather than a blank mask that draws as a car with no shadow.
//   * THE RUN RASTER IS THE PER-TEXEL RASTER. raster_tri fills each row's run
//     between two walked ends; it must cover exactly the texels a test of
//     every texel would, or every car's fit moves.
//
// The geometry is synthesized here, so the check needs no fixture and cannot
// rot with the asset kit.

#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <vector>

#include "ttp/car_footprint.h"

using ttp::rt::car_footprint_mask;
using ttp::rt::FootprintSpec;
using ttp::rt::rounded_rect_coverage;

namespace {

int checked = 0, failed = 0;

void expect(bool ok, const char* what) {
    checked++;
    if (ok) return;
    failed++;
    std::fprintf(stderr, "FAIL %s\n", what);
}

// FROZEN: rounded_rect_coverage as one call, before it became RoundedRectEval.
// The evaluator must reproduce it to the bit, so do not edit this to follow a
// change there; a deliberate change to the shape retires this copy instead.
float frozenRoundedRect(float u, float v, float overscan,
        float corner, float soft, float fillXTail, float fillXNose, float fillZ) {
    const float qy = (v * 2.0f - 1.0f) * overscan / std::max(0.05f, fillZ);
    const float t01 = std::min(1.0f, std::max(0.0f, 0.5f * (qy + 1.0f)));
    const float fillX = fillXTail + (fillXNose - fillXTail) * t01;
    const float qx = (u * 2.0f - 1.0f) * overscan / std::max(0.05f, fillX);
    const float r = std::min(0.999f, std::max(0.0f, corner));
    const float bx = std::fabs(qx) - (1.0f - r);
    const float by = std::fabs(qy) - (1.0f - r);
    const float mx = std::max(bx, 0.0f), my = std::max(by, 0.0f);
    const float outside = std::sqrt(mx * mx + my * my);
    const float inside = std::min(std::max(bx, by), 0.0f);
    const float d = outside + inside - r;
    const float e = std::max(1e-4f, soft);
    const float t = std::min(1.0f, std::max(0.0f, (e - d) / (2.0f * e)));
    return t * t * (3.0f - 2.0f * t);
}

// FROZEN: raster_tri as it tested every texel of the triangle's box, before it
// became a per-row run. Same rule as frozenRoundedRect above: the run raster
// must reproduce it to the bit, and this copy does not follow a change there.
void frozenRasterTri(std::vector<float>& a, int W, int H,
        float ax, float ay, float bx, float by, float cx, float cy) {
    const float area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
    if (area == 0.0f) return;
    if (area < 0.0f) {
        std::swap(bx, cx);
        std::swap(by, cy);
    }
    const int x0 = std::max(0, (int) std::floor(std::min(ax, std::min(bx, cx))));
    const int x1 = std::min(W - 1, (int) std::ceil(std::max(ax, std::max(bx, cx))));
    const int y0 = std::max(0, (int) std::floor(std::min(ay, std::min(by, cy))));
    const int y1 = std::min(H - 1, (int) std::ceil(std::max(ay, std::max(by, cy))));
    const auto edge = [](float e0x, float e0y, float e1x, float e1y, float px, float py) {
        return (e1x - e0x) * (py - e0y) - (e1y - e0y) * (px - e0x);
    };
    for (int y = y0; y <= y1; y++) {
        const float py = (float) y + 0.5f;
        for (int x = x0; x <= x1; x++) {
            const float px = (float) x + 0.5f;
            if (edge(ax, ay, bx, by, px, py) >= 0
                    && edge(bx, by, cx, cy, px, py) >= 0
                    && edge(cx, cy, ax, ay, px, py) >= 0) {
                a[(size_t) y * W + x] = 1.0f;
            }
        }
    }
}

uint32_t bitsOf(float f) {
    uint32_t b;
    std::memcpy(&b, &f, sizeof b);
    return b;
}

// A box on the ground from (x0,z0) to (x1,z1), as two triangles appended to a
// flat (x, z) vertex list. Height is irrelevant — the projection is top-down.
void addQuad(std::vector<float>& xz, std::vector<uint32_t>& idx,
        float x0, float z0, float x1, float z1) {
    const uint32_t b = (uint32_t) (xz.size() / 2);
    xz.insert(xz.end(), { x0, z0, x1, z0, x1, z1, x0, z1 });
    idx.insert(idx.end(), { b, b + 1, b + 2, b, b + 2, b + 3 });
}

float at(const std::vector<float>& m, const FootprintSpec& s, int x, int y) {
    return m[(size_t) y * s.w + x];
}

// Mean coverage of a mask row, as a stand-in for "how wide is the shape here".
float rowMean(const std::vector<float>& m, const FootprintSpec& s, int y) {
    float t = 0;
    for (int x = 0; x < s.w; x++) t += at(m, s, x, y);
    return t / (float) s.w;
}

// The mask row a point ALONG THE FOOTPRINT lands on: 0 = the car's tail, 1 =
// its nose. Needed because the footprint is only 1/overscan of the mask — rows
// 0..19 and 109..127 of a 128-row mask are margin, and a test that samples
// there is measuring the margin rather than the shape.
int rowAlong(const FootprintSpec& s, float frac) {
    const float y = (float) s.h * (0.5f - (1.0f - 2.0f * frac) * 0.5f / s.overscan);
    return std::max(0, std::min(s.h - 1, (int) std::lround(y)));
}

}  // namespace

int main() {
    // The shipped frame.
    FootprintSpec sharp;
    sharp.w = 64;
    sharp.h = 128;

    // ── THE FRAME ───────────────────────────────────────────────────────────
    // A full-footprint rectangle: exactly the AABB the stamp is sized to. It
    // must fill 1/overscan of the mask on both axes, centred.
    {
        const float hx = 0.275f, hz = 0.438f;
        std::vector<float> xz;
        std::vector<uint32_t> idx;
        addQuad(xz, idx, -hx, -hz, hx, hz);
        const auto m = car_footprint_mask(xz.data(), xz.size() / 2,
                idx.data(), idx.size(), hx, hz, sharp);
        expect(m.size() == (size_t) sharp.w * sharp.h, "frame: mask is w*h");
        if (m.size() != (size_t) sharp.w * sharp.h) return 1;

        // The centre is solid, the corners are outside the footprint.
        expect(at(m, sharp, sharp.w / 2, sharp.h / 2) > 0.99f, "frame: centre covered");
        expect(at(m, sharp, 0, 0) < 0.01f, "frame: corner clear");
        expect(at(m, sharp, sharp.w - 1, sharp.h - 1) < 0.01f, "frame: far corner clear");

        // Total coverage is the footprint's share of the frame: 1/overscan each
        // way, so 1/overscan^2 of the area.
        float total = 0;
        for (const float v : m) total += v;
        const float share = total / (float) (sharp.w * sharp.h);
        const float want = 1.0f / (sharp.overscan * sharp.overscan);
        expect(std::fabs(share - want) < 0.02f, "frame: footprint is 1/overscan^2 of the mask");

        // And it is CENTRED: the same in each quadrant.
        float q[4] = { 0, 0, 0, 0 };
        for (int y = 0; y < sharp.h; y++)
            for (int x = 0; x < sharp.w; x++) {
                q[(y < sharp.h / 2 ? 0 : 2) + (x < sharp.w / 2 ? 0 : 1)] += at(m, sharp, x, y);
            }
        expect(std::fabs(q[0] - q[1]) < 1.0f && std::fabs(q[0] - q[2]) < 1.0f
                        && std::fabs(q[0] - q[3]) < 1.0f,
                "frame: footprint is centred");
    }

    // ── THE ORIENTATION ─────────────────────────────────────────────────────
    // The kit models its cars nose toward -Z (the renderer's base FLIP is built
    // on it), and the stamp samples v = 1 IN FRONT of the car. So a wedge whose
    // wide end is at model +z — the TAIL — must come out wide at v = 0.
    {
        const float hx = 0.275f, hz = 0.438f;
        std::vector<float> xz;
        std::vector<uint32_t> idx;
        // Narrow at -z (the nose), full width at +z (the tail).
        const uint32_t b = (uint32_t) (xz.size() / 2);
        xz.insert(xz.end(), { -0.05f, -hz, 0.05f, -hz, hx, hz, -hx, hz });
        idx.insert(idx.end(), { b, b + 1, b + 2, b, b + 2, b + 3 });
        const auto m = car_footprint_mask(xz.data(), xz.size() / 2,
                idx.data(), idx.size(), hx, hz, sharp);
        expect(!m.empty(), "orientation: wedge rasterized");
        if (m.empty()) return 1;
        const float behind = rowMean(m, sharp, rowAlong(sharp, 0.15f));
        const float ahead = rowMean(m, sharp, rowAlong(sharp, 0.85f));
        expect(behind > ahead * 2.0f,
                "orientation: v=0 is the TAIL (model +z), v=1 is the NOSE");
    }

    // ── SHAPE SURVIVES THE SAME BOX ─────────────────────────────────────────
    // The four roster cars have all but identical AABBs, so a footprint is only
    // worth baking if two outlines inside ONE box come out different.
    {
        const float hx = 0.275f, hz = 0.438f;
        FootprintSpec s = sharp;
        // A slab: body the full width, all the way along.
        std::vector<float> axz;
        std::vector<uint32_t> aidx;
        addQuad(axz, aidx, -hx, -hz, hx, hz);
        // An open-wheeler in the SAME box: a narrow body plus four wheels that
        // reach the box's edges. Same AABB, visibly different outline.
        std::vector<float> bxz;
        std::vector<uint32_t> bidx;
        addQuad(bxz, bidx, -0.12f, -hz, 0.12f, hz);              // body
        addQuad(bxz, bidx, -hx, -hz, -0.12f, -hz + 0.2f);        // front left
        addQuad(bxz, bidx, 0.12f, -hz, hx, -hz + 0.2f);          // front right
        addQuad(bxz, bidx, -hx, hz - 0.2f, -0.12f, hz);          // rear left
        addQuad(bxz, bidx, 0.12f, hz - 0.2f, hx, hz);            // rear right

        const auto ma = car_footprint_mask(axz.data(), axz.size() / 2,
                aidx.data(), aidx.size(), hx, hz, s);
        const auto mb = car_footprint_mask(bxz.data(), bxz.size() / 2,
                bidx.data(), bidx.size(), hx, hz, s);
        expect(!ma.empty() && !mb.empty(), "shape: both outlines rasterized");
        if (ma.empty() || mb.empty()) return 1;
        expect(ma.size() == mb.size(), "shape: same mask size");
        float diff = 0;
        for (size_t i = 0; i < ma.size(); i++) diff += std::fabs(ma[i] - mb[i]);
        const float per = diff / (float) ma.size();
        expect(per > 0.05f, "shape: two outlines in ONE box differ");

        // And the difference is in the right place — the open-wheeler is
        // PINCHED at its waist, where the slab is not.
        const int waist = rowAlong(s, 0.5f);
        expect(rowMean(mb, s, waist) < rowMean(ma, s, waist) * 0.75f,
                "shape: the open-wheeler pinches at the waist");
        // while both still reach the box's edges at the axles.
        expect(rowMean(mb, s, rowAlong(s, 0.1f)) > rowMean(mb, s, waist),
                "shape: the rear axle row is wider than the waist");
        expect(rowMean(mb, s, rowAlong(s, 0.9f)) > rowMean(mb, s, waist),
                "shape: the front axle row is wider than the waist");
    }

    // ── FAILURE IS EMPTY, NEVER BLANK ───────────────────────────────────────
    {
        FootprintSpec s = sharp;
        std::vector<float> xz{ 0, 0, 1, 0, 0, 1 };
        std::vector<uint32_t> idx{ 0, 1, 2 };
        expect(car_footprint_mask(nullptr, 3, idx.data(), 3, 0.2f, 0.4f, s).empty(),
                "empty: no vertices");
        expect(car_footprint_mask(xz.data(), 3, nullptr, 3, 0.2f, 0.4f, s).empty(),
                "empty: no indices");
        expect(car_footprint_mask(xz.data(), 3, idx.data(), 2, 0.2f, 0.4f, s).empty(),
                "empty: fewer than three indices");
        expect(car_footprint_mask(xz.data(), 3, idx.data(), 3, 0.0f, 0.4f, s).empty(),
                "empty: a degenerate footprint");
        // An index past the end refuses the WHOLE model, the way glb_mesh does
        // — a partial outline would be a hole with nothing to say so.
        std::vector<uint32_t> bad{ 0, 1, 99 };
        expect(car_footprint_mask(xz.data(), 3, bad.data(), 3, 0.2f, 0.4f, s).empty(),
                "empty: an out-of-range index refuses the whole model");
        // Geometry entirely outside the frame rasterizes nothing, and that is a
        // failed bake rather than a car with no shadow.
        std::vector<float> far;
        std::vector<uint32_t> fidx;
        addQuad(far, fidx, 40.0f, 40.0f, 41.0f, 41.0f);
        expect(car_footprint_mask(far.data(), far.size() / 2,
                       fidx.data(), fidx.size(), 0.275f, 0.438f, s).empty(),
                "empty: geometry off the frame");
    }

    // ── THE RUN RASTER IS THE PER-TEXEL RASTER, TO THE BIT ──────────────────
    // Seeded triangles of every shape the walk has a branch for: off the
    // frame, tiny, slivers, vertices on texel centres and corners (edges
    // through sample points, where `>= 0` is decided by a rounding), level
    // and vertical edges, and near-level ones whose real-number crossing is
    // far from where the rounded test flips.
    {
        const int W = 48, H = 96;
        uint32_t seed = 0x2545F491u;
        const auto rnd = [&](float lo, float hi) {
            seed = seed * 1664525u + 1013904223u;
            return lo + (hi - lo) * (float) (seed >> 8) / 16777216.0f;
        };
        long bad = 0, drawn = 0;
        std::vector<float> want((size_t) W * H), got((size_t) W * H);
        for (int i = 0; i < 30000; i++) {
            float p[6];
            const int kind = i % 6;
            for (int k = 0; k < 3; k++) {
                p[k * 2] = rnd(-6.0f, W + 6.0f);
                p[k * 2 + 1] = rnd(-6.0f, H + 6.0f);
            }
            if (kind == 1) {          // tiny
                for (int k = 1; k < 3; k++) {
                    p[k * 2] = p[0] + rnd(-3.0f, 3.0f);
                    p[k * 2 + 1] = p[1] + rnd(-3.0f, 3.0f);
                }
            } else if (kind == 2) {   // a sliver off the a-b midpoint
                p[4] = 0.5f * (p[0] + p[2]) + rnd(-0.3f, 0.3f);
                p[5] = 0.5f * (p[1] + p[3]) + rnd(-0.3f, 0.3f);
            } else if (kind == 3) {   // on texel centres (odd) and corners (even)
                for (float& c : p) c = std::floor(c * 2.0f) * 0.5f;
            } else if (kind == 4) {   // a level edge and a vertical one
                p[3] = p[1];
                p[4] = p[2];
            } else if (kind == 5) {   // a long, nearly level edge
                p[3] = p[1] + rnd(-1e-3f, 1e-3f);
            }
            std::fill(want.begin(), want.end(), 0.0f);
            std::fill(got.begin(), got.end(), 0.0f);
            frozenRasterTri(want, W, H, p[0], p[1], p[2], p[3], p[4], p[5]);
            ttp::rt::footprint_detail::raster_tri(got, W, H,
                    p[0], p[1], p[2], p[3], p[4], p[5]);
            if (std::memcmp(want.data(), got.data(), want.size() * sizeof(float))) bad++;
            for (const float v : want) {
                if (v != 0.0f) { drawn++; break; }
            }
        }
        expect(bad == 0, "raster: the run raster covers exactly the per-texel set");
        expect(drawn > 10000, "raster: most seeded triangles cover something");
    }

    // ── THE CHEAP SHAPE ─────────────────────────────────────────────────────
    // The rounded rect is what the layer draws, and it is closed-form: no
    // raster stands behind it to catch it being wrong. It has to agree with the
    // footprint masks about the FRAME (the fit is measured off a mask, so a
    // mismatch draws every car at the wrong size), and its corner knob has to
    // actually span rectangle to ellipse.
    {
        const float OV = 1.45f, SOFT = 0.004f;
        // The frame: the footprint fills 1/overscan, centred, on both axes.
        // A point just inside the footprint's edge mid-side is covered; the
        // frame's own corner is far outside it.
        const float in = 0.5f + 0.98f * 0.5f / OV;   // along v, mid-width
        expect(rounded_rect_coverage(0.5f, in, OV, 0.42f, SOFT) > 0.5f,
                "rounded: covered just inside the footprint edge");
        const float out = 0.5f + 1.02f * 0.5f / OV;
        expect(rounded_rect_coverage(0.5f, out, OV, 0.42f, SOFT) < 0.5f,
                "rounded: clear just outside it");
        expect(rounded_rect_coverage(0.5f, 0.5f, OV, 0.42f, SOFT) > 0.99f,
                "rounded: centre solid");
        expect(rounded_rect_coverage(0.0f, 0.0f, OV, 0.42f, SOFT) < 0.01f,
                "rounded: frame corner clear");
        // Symmetric on both axes at equal end widths — the evaluator must not
        // favour an end on its own, or it would read as a handedness bug in
        // every car's fit.
        for (const float u : { 0.2f, 0.35f, 0.5f }) {
            for (const float v : { 0.2f, 0.35f, 0.5f }) {
                const float a = rounded_rect_coverage(u, v, OV, 0.42f, SOFT);
                expect(std::fabs(a - rounded_rect_coverage(1 - u, v, OV, 0.42f, SOFT)) < 1e-5f
                                && std::fabs(a - rounded_rect_coverage(u, 1 - v, OV, 0.42f, SOFT)) < 1e-5f,
                        "rounded: symmetric on both axes");
            }
        }
        // The corner knob spans the two shapes it claims to. At the footprint's
        // own CORNER a rectangle is covered and an ellipse is not.
        const float cu = 0.5f + 0.92f * 0.5f / OV, cv = 0.5f + 0.92f * 0.5f / OV;
        expect(rounded_rect_coverage(cu, cv, OV, 0.0f, SOFT) > 0.9f,
                "rounded: corner 0 fills the box corner");
        expect(rounded_rect_coverage(cu, cv, OV, 1.0f, SOFT) < 0.1f,
                "rounded: corner 1 rounds it away");
        // …and it is MONOTONE in between, or a fitted corner would not read as
        // one shape becoming another.
        float last = 2.0f;
        bool mono = true;
        for (float r = 0.0f; r <= 1.0f; r += 0.1f) {
            const float a = rounded_rect_coverage(cu, cv, OV, r, SOFT);
            if (a > last + 1e-4f) mono = false;
            last = a;
        }
        expect(mono, "rounded: coverage at the corner falls monotonically with radius");
        // A wider ramp only ever SOFTENS: the outline stays put.
        expect(std::fabs(rounded_rect_coverage(0.5f, 0.5f + 0.5f / OV, OV, 0.42f, 0.2f) - 0.5f) < 0.1f,
                "rounded: the edge sits at coverage ~0.5 whatever the ramp");
    }

    // ── THE EVALUATOR IS THE FUNCTION, TO THE BIT ───────────────────────────
    // The raster builds RoundedRectEval once per triangle and skips what its
    // zero() calls empty, so both claims have to hold on every texel it can
    // meet: the split evaluator equals the one-call form bit for bit, and
    // zero() is never true where the coverage is anything but +0. The grid
    // runs 0.1 past the stamp's frame (the raster's uv overshoots it at the
    // quad's padded edge) across a tight ramp (0.02), the shipping ramp
    // (~0.2) and the extremes, and fills down to the 0.05 floor.
    {
        const float softs[] = { 1e-3f, 0.02f, 0.06f, 0.203f, 0.5f };
        const float fills[] = { 0.05f, 0.6f, 1.0f, 1.2f };
        const float corners[] = { 0.0f, 0.42f, 1.0f };
        const int N = 120;
        long bad = 0, lies = 0, skipped = 0;
        for (const float ov : { 1.0f, 1.45f })
        for (const float soft : softs)
        for (const float tail : fills)
        for (const float nose : fills)
        for (const float fz : fills)
        for (const float corner : corners) {
            const ttp::rt::RoundedRectEval rr(ov, corner, soft, tail, nose, fz);
            for (int j = 0; j <= N; j++) {
                const float v = -0.1f + 1.2f * (float) j / (float) N;
                for (int i = 0; i <= N; i++) {
                    const float u = -0.1f + 1.2f * (float) i / (float) N;
                    const float want = frozenRoundedRect(u, v, ov, corner, soft,
                            tail, nose, fz);
                    if (bitsOf(rr(u, v)) != bitsOf(want)) bad++;
                    if (rr.zero(u, v)) {
                        skipped++;
                        if (bitsOf(want) != 0) lies++;
                    }
                }
            }
        }
        expect(bad == 0, "evaluator: bit-identical to the one-call form");
        expect(lies == 0, "evaluator: zero() only where the coverage is exactly +0");
        expect(skipped > 0, "evaluator: zero() fires at all (else the skip is untested)");
        // A NaN is the evaluator's to answer, never the skip's.
        const ttp::rt::RoundedRectEval rr(1.45f, 0.42f, 0.2f);
        expect(!rr.zero(NAN, 5.0f) && !rr.zero(5.0f, NAN),
                "evaluator: a NaN coordinate is never skipped");
    }

    // ── THE FIT INCLUDES WHEELS AND TRIMS OVERHANGS ─────────────────────────
    // An open-wheeler: a narrow bumper tip past the rear wheels. The wheels
    // set the WIDTH (a shadow narrower than the tyres reads as floating
    // rubber), and the short tip is an OVERHANG the box does not stretch to.
    {
        using ttp::rt::fit_rounded_rect;
        const float hx = 0.28f, hz = 0.40f;
        std::vector<float> xz;
        std::vector<uint32_t> idx;
        addQuad(xz, idx, -0.10f, -0.05f, 0.10f, 0.40f);   // body, tip past the wheels
        addQuad(xz, idx, 0.20f, 0.15f, hx, 0.35f);        // rear wheels, GAP to body
        addQuad(xz, idx, -hx, 0.15f, -0.20f, 0.35f);
        addQuad(xz, idx, -hx, -0.40f, hx, 0.05f);         // wide flush front
        const auto m = car_footprint_mask(xz.data(), xz.size() / 2,
                idx.data(), idx.size(), hx, hz, sharp);
        expect(!m.empty(), "extent fit: fixture rasterizes");
        const auto fit = fit_rounded_rect(m, sharp);
        expect(fit.fillXTail > 0.9f,
                "extent fit: the rear WHEELS set the tail's width");
        expect(fit.fillXNose > 0.9f,
                "extent fit: the flush front keeps its width");
        // A tail too WIDE to be trimmed must not outvote the wheels either:
        // the body runs on past them for half of the end's outer sixth.
        std::vector<float> bxz;
        std::vector<uint32_t> bidx;
        addQuad(bxz, bidx, -0.20f, -hz, 0.20f, hz);       // body, full length
        addQuad(bxz, bidx, 0.15f, 0.10f, hx, 0.33f);      // rear wheels, short of the tail
        addQuad(bxz, bidx, -hx, 0.10f, -0.15f, 0.33f);
        const auto bm = car_footprint_mask(bxz.data(), bxz.size() / 2,
                bidx.data(), bidx.size(), hx, hz, sharp);
        expect(!bm.empty(), "extent fit: wide-tail fixture rasterizes");
        const auto bfit = fit_rounded_rect(bm, sharp);
        expect(bfit.fillXTail > 0.9f,
                "extent fit: a wide tail past the wheels keeps the wheels' width");
        expect(bfit.fillXNose < 0.8f,
                "extent fit: the wheel-less nose keeps the body's width");
        // And a plain slab stays a full RECT: both ends full, nothing trimmed.
        std::vector<float> sxz;
        std::vector<uint32_t> sidx;
        addQuad(sxz, sidx, -hx, -hz, hx, hz);
        const auto sm = car_footprint_mask(sxz.data(), sxz.size() / 2,
                sidx.data(), sidx.size(), hx, hz, sharp);
        const auto sfit = fit_rounded_rect(sm, sharp);
        expect(std::fabs(sfit.fillXTail - sfit.fillXNose) < 0.05f
                        && sfit.fillXTail > 0.9f && sfit.fillZ > 0.95f,
                "extent fit: a slab stays a full rect");
        // A GRADUAL taper is the car's real shape and survives as a trapezoid
        // — the overhang trim is clamped to a sixth per end and cannot eat it.
        std::vector<float> wxz;
        std::vector<uint32_t> widx;
        const uint32_t b = (uint32_t) (wxz.size() / 2);
        wxz.insert(wxz.end(), { -0.06f, -hz, 0.06f, -hz, hx, hz, -hx, hz });
        widx.insert(widx.end(), { b, b + 1, b + 2, b, b + 2, b + 3 });
        const auto wm = car_footprint_mask(wxz.data(), wxz.size() / 2,
                widx.data(), widx.size(), hx, hz, sharp);
        const auto wfit = fit_rounded_rect(wm, sharp);
        expect(wfit.fillXTail > 0.85f && wfit.fillXNose < 0.55f,
                "extent fit: a gradual taper keeps its trapezoid");
        // The trapezoid's ORIENTATION reaches the coverage: at the same
        // wide-x offset, the TAIL end is covered and the nose end is not.
        const float OV = sharp.overscan;
        const float uWide = 0.5f + 0.7f * 0.5f / OV;
        const float cTail = ttp::rt::rounded_rect_coverage(uWide,
                0.5f - 0.6f * 0.5f / OV, OV, 0.1f, 0.02f,
                wfit.fillXTail, wfit.fillXNose, wfit.fillZ);
        const float cNose = ttp::rt::rounded_rect_coverage(uWide,
                0.5f + 0.6f * 0.5f / OV, OV, 0.1f, 0.02f,
                wfit.fillXTail, wfit.fillXNose, wfit.fillZ);
        expect(cTail > 0.5f && cNose < 0.5f,
                "extent fit: v=0 wears the tail's width, v=1 the nose's");
    }

    std::printf("carfootprint_check: %d checked, %d failed\n", checked, failed);
    return failed ? 1 : 0;
}
