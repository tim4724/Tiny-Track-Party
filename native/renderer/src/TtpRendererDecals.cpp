// The road-shader channels — the skid raster, the car-shadow pass, deck decals and
// paint — plus their 3D markers. TtpRendererImpl.h carries what the topic
// files share.
#include "TtpRendererImpl.h"

#include <utils/Log.h>

#include <algorithm>
#include <cfloat>

// Zero the rubber layer — the build-time init and the race-restart wipe. A
// memset of the CPU accumulation buffer, a whole-level-0 upload, and a mip
// regeneration. Deliberately not a GPU clear: a draw-less clear rides a pass
// the FrameGraph may cull (it did, on the A10X), and this layer has no
// passes at all any more — see InkLayer and mRubber in TtpRenderer.h.
void TtpRenderer::clearSkidLayer(InkLayer& ly) {
    if (!ly.tex || ly.pix.empty()) return;
    std::fill(ly.pix.begin(), ly.pix.end(), (uint8_t) 0);
    ly.dirty.clear();
    // The CPU mip truth zeroes with it — generateMipmaps below zeroes the
    // GPU chain, and the two must agree before the next incremental refresh.
    for (auto& level : ly.mips) std::fill(level.begin(), level.end(), (uint8_t) 0);
    ly.mipDirty.clear();
    ly.mipRects.clear();
    ly.mipLevel = 0;
    const size_t bytes = ly.pix.size();
    // Every slot of the ring, and nothing is owed after a wipe.
    for (Texture* t : ly.ring) {
        auto* zeros = new uint8_t[bytes]();
        t->setImage(*mEngine, 0,
                Texture::PixelBufferDescriptor(zeros, bytes,
                        Texture::Format::R, Texture::Type::UBYTE,
                        [](void* b, size_t, void*) { delete[] (uint8_t*) b; },
                        nullptr));
        // The whole mip chain too. The GL backend clamps sampling to level 0
        // until the first generateMipmaps; Metal has no such clamp, so an
        // un-generated chain is garbage under the mipped tap.
        t->generateMipmaps(*mEngine);
    }
    for (auto& owed : ly.owed) owed.clear();
}

// One ink layer's textures (a ring of mSkidRingN) and its CPU truth, zeroed.
// UPLOAD-ONLY — no COLOR_ATTACHMENT, no RenderTarget, ever. The GPU-stamped
// shape was tried in every RT arrangement on the A10X and each tripped a
// different below-the-API device behaviour; the full account is at mRubber in
// TtpRenderer.h. The CPU raster in renderSkids is the only writer, through
// setImage.
bool TtpRenderer::buildInkLayer(InkLayer& ly, uint32_t w, uint32_t h) {
    releaseInkLayer(ly);
    // Every slot of the ring, or none: a layer missing a slot would draw
    // stale ink every other frame.
    for (uint32_t k = 0; k < mSkidRingN; k++) {
        ly.ring.push_back(Texture::Builder()
                .width(w).height(h).levels(0xff) // full chain — see the mip
                                                 // refresh in the stamp block
                .format(Texture::InternalFormat::R8)
                .usage(Texture::Usage::SAMPLEABLE | Texture::Usage::UPLOADABLE
                        | Texture::Usage::GEN_MIPMAPPABLE)
                .build(*mEngine));
    }
    if (std::find(ly.ring.begin(), ly.ring.end(), nullptr) != ly.ring.end()) {
        releaseInkLayer(ly);
        return false;
    }
    ly.owed.assign(ly.ring.size(), {});
    ly.tex = ly.ring[0];
    ly.w = w;
    ly.h = h;
    ly.pix.assign((size_t) w * h, 0);
    // The chain's CPU truth, one buffer per level below 0 — about a third of
    // level 0 again. refreshSkidMips keeps them in step under the dirty rects.
    for (uint32_t lw = w, lh = h; lw > 1 || lh > 1;) {
        lw = std::max(1u, lw >> 1);
        lh = std::max(1u, lh >> 1);
        ly.mips.emplace_back((size_t) lw * lh, (uint8_t) 0);
    }
    // Zero the texture NOW, not via mSkidWipe on the first frame: a fresh
    // texture holds garbage, and the frame loop's skid block only runs when
    // the scene has wheel trails — the LOBBY preview has none, so a deferred
    // wipe left its road speckled with uninitialized memory. clearSkidLayer
    // also generates the mip chain off the zeroed level 0 (the GL backend
    // clamps sampling to level 0 until the first generateMipmaps; Metal has no
    // such clamp, so an un-generated chain is garbage under the mipped tap).
    clearSkidLayer(ly);
    return true;
}

// Per-track, sized by the lap (or the slicks): megabytes, actually released.
void TtpRenderer::releaseInkLayer(InkLayer& ly) {
    for (Texture* t : ly.ring) if (t) mEngine->destroy(t);
    ly = InkLayer{};
}

// The spill a biome's own slick leaves on the tyres (Theme::slick: the
// playroom's paint): the tyres that roll through the slick, left and right
// apart, print its colour for kSpillTravel, fading. Rather than a second
// channel on the whole-lap rubber, a layer covering only the WINDOWS a print
// can land in (mSpillWins), so it costs a few hundred texels of width per
// slick instead of the lap's. Built after the rubber, whose rows and s
// density it shares, and after the road chunks, each of which learns the
// window it overlaps (spillWin; vroad taps the layer only there).
void TtpRenderer::buildSpillLayer(const TrackBin& tb) {
    releaseInkLayer(mSpill);
    mSpillWins.clear();
    mSpillCarry.clear();
    mSpillInk = 0;
    const float L = tb.length;
    if (tb.slick.kind != ttp::rt::SLICK_OIL && !tb.oils.empty() && mRubber.tex
            && mSkidTexelS > 0.0f && L > 0.0f) {
        // Texels before, between and after the windows: wider than a stamp
        // reaches past its window (SKID_SEG_MAX plus a tyre) and than the
        // filter footprint of every mip level but the last few, which only the
        // far horizon reads. The ends too: the raster wraps x.
        constexpr uint32_t GAP = 64;
        uint32_t x = GAP;
        for (const TrackBin::Oil& o : tb.oils) {
            float s0 = o.s - o.radius * 1.3f;
            s0 -= L * std::floor(s0 / L);
            const float span = o.radius * 2.6f + kSpillTravel + 2.0f;
            mSpillWins.push_back({ s0, span, x });
            x += (uint32_t) std::ceil(span / mSkidTexelS) + GAP;
        }
        if (buildInkLayer(mSpill, x, mRubber.h)) mSpillInk = tb.slick.fill;
        else mSpillWins.clear();
    }
    // Each chunk's window: x its start relative to the chunk's mid (the
    // shader's sLocal origin, chunkMid), y its span (0: none), z its first
    // texel's u, w the u per unit of s. A slick is never within a chunk of
    // another, so a chunk overlaps one window at most.
    for (RoadChunk& rc : mRoadChunks) {
        if (!rc.mi) continue;
        math::float4 win{ 0, 0, 0, 0 };
        const float mid = (rc.sMin + rc.sMax) * 0.5f, half = (rc.sMax - rc.sMin) * 0.5f;
        for (const SpillWindow& sw : mSpillWins) {
            float d = sw.s0 - mid;
            d -= L * std::round(d / L);
            if (d < half && d + sw.span > -half) {
                win = { d, sw.span, (float) sw.x0 / (float) mSpill.w,
                        1.0f / (mSkidTexelS * (float) mSpill.w) };
                break;
            }
        }
        rc.mi->setParameter("spillWin", win);
    }
    if (mRoadInst) mRoadInst->setParameter("spillWin", math::float4{ 0, 0, 0, 0 });
}

// Record each change for both Android GL textures. The slot about to draw gets
// its older debt and this frame's changes in the same upload per merged region.
// Other backends have one texture and upload immediately.
void TtpRenderer::queueSkidLevel(InkLayer& ly, int level, int x0, int y0, int x1, int y1) {
    if (ly.ring.size() < 2) {
        uploadSkidLevel(ly, level, x0, y0, x1, y1);
        return;
    }
    for (auto& owed : ly.owed) owed.push_back({ level, x0, y0, x1, y1 });
}

// Copy the final CPU bytes for one mip rectangle into the drawn texture.
void TtpRenderer::uploadSkidLevel(InkLayer& ly, int level, int x0, int y0, int x1, int y1) {
    const int w = std::max(1, (int) ly.w >> level);
    const int h = std::max(1, (int) ly.h >> level);
    x0 = std::max(0, x0); y0 = std::max(0, y0);
    x1 = std::min(w, x1); y1 = std::min(h, y1);
    const int uw = x1 - x0, uh = y1 - y0;
    if (uw <= 0 || uh <= 0) return;
    const uint8_t* src = level == 0 ? ly.pix.data()
            : ((size_t) level - 1 < ly.mips.size() ? ly.mips[level - 1].data() : nullptr);
    if (!src) return;
    auto* buf = new uint8_t[(size_t) uw * uh];
    for (int y = 0; y < uh; y++) {
        std::memcpy(buf + (size_t) y * uw, src + (size_t) (y0 + y) * w + x0, (size_t) uw);
    }
    ly.tex->setImage(*mEngine, (size_t) level,
            (uint32_t) x0, (uint32_t) y0, (uint32_t) uw, (uint32_t) uh,
            Texture::PixelBufferDescriptor(buf, (size_t) uw * uh,
                    Texture::Format::R, Texture::Type::UBYTE,
                    [](void* b, size_t, void*) { delete[] (uint8_t*) b; },
                    nullptr));
}

// Only advance after a presented frame. A skipped beginFrame keeps its slot.
// Both ink layers step together: they share the frame skipper's window.
void TtpRenderer::stepSkidRings() {
    if (mSkidRingN < 2 || !mSkidRingAdvance) return;
    mSkidRingAdvance = false;
    for (InkLayer* ly : { &mRubber, &mSpill }) {
        if (ly->ring.size() < 2) continue;
        ly->ringAt = (ly->ringAt + 1) % (uint32_t) ly->ring.size();
        ly->tex = ly->ring[ly->ringAt];
    }
    if (mRoadInst) bindInkTextures(mRoadInst, true);
    for (RoadChunk& rc : mRoadChunks) {
        if (rc.mi) bindInkTextures(rc.mi, true);
    }
}

void TtpRenderer::flushSkidRing(InkLayer& ly) {
    if (ly.ring.size() < 2) return;
    auto& owed = ly.owed[ly.ringAt];
    if (owed.empty()) return;
    const size_t levels = ly.mips.size() + 1;
    for (size_t l = 0; l < levels; l++) {
        std::vector<SkidRect> rects;
        for (const SkidOwed& o : owed) {
            if ((size_t) o.level == l) rects.push_back({ o.x0, o.y0, o.x1, o.y1 });
        }
        if (rects.empty()) continue;
        mergeUploadRects(rects);
        for (const SkidRect& r : rects) {
            // Not owed again: the others already hold, or are owed, this rect.
            uploadSkidLevel(ly, (int) l, r.x0, r.y0, r.x1, r.y1);
        }
    }
    owed.clear();
}

// The pads' masks over the rubber layer (mSkidPadMasks), from the pads as
// buildDeckPaint painted them. Coverage is paintStamp's fill profile in vroad,
// evaluated at each texel's centre in the layer's own mapping (u = s / L,
// v = lat across ±mSkidLatHalf), so the mask's rim is the paint's rim.
void TtpRenderer::buildSkidPadMasks(float L, const std::vector<DeckDecal>& padPaint) {
    mSkidPadMasks.clear();
    const int W = (int) mRubber.w, H = (int) mRubber.h;
    if (W <= 0 || H <= 0 || L <= 0.0f || mSkidLatHalf <= 0.0f) return;
    for (const DeckDecal& d : padPaint) {
        const float4& r = d.rect;
        const float inner = d.shape.x, knee = d.shape.z;
        const bool ell = d.shape.y > 0.5f;
        const int x0 = (int) std::floor((r.x - r.z) / L * (float) W);
        const int x1 = (int) std::ceil((r.x + r.z) / L * (float) W);
        const auto row = [&](float lat) { return (lat / mSkidLatHalf * 0.5f + 0.5f) * (float) H; };
        const int y0 = std::max(0, (int) std::floor(row(r.y - r.w)));
        const int y1 = std::min(H - 1, (int) std::ceil(row(r.y + r.w)));
        if (y1 < y0) continue;
        SkidPadMask m{ ((x0 % W) + W) % W, y0, std::min(W, x1 - x0 + 1), y1 - y0 + 1, {} };
        m.keep.resize((size_t) m.w * m.h);
        for (int y = 0; y < m.h; y++) {
            const float dl = (((float) (y0 + y) + 0.5f) / (float) H - 0.5f)
                    * 2.0f * mSkidLatHalf - r.y;
            for (int x = 0; x < m.w; x++) {
                const float ds = ((float) (x0 + x) + 0.5f) / (float) W * L - r.x;
                const float qx = ds / r.z, qy = dl / r.w;
                const float dd = ell ? std::sqrt(qx * qx + qy * qy)
                                     : std::max(std::fabs(qx), std::fabs(qy));
                float prof = 0.0f;
                if (dd < 1.0f) {
                    prof = dd <= inner
                            ? 1.0f + (knee - 1.0f) * (inner > 0.0f ? dd / inner : 0.0f)
                            : knee * (1.0f - (dd - inner) / std::max(1.0f - inner, 1e-4f));
                }
                const float cover = std::min(1.0f, std::max(0.0f, d.color.w * prof));
                m.keep[(size_t) y * m.w + x] = (uint8_t) std::lround((1.0f - cover) * 255.0f);
            }
        }
        mSkidPadMasks.push_back(std::move(m));
    }
}

// One stamp triangle into the CPU accumulation buffer: texel space, top-left
// fill rule (shared joint edges never double-ink — the same guarantee the GPU
// rasterizer gave the connected ribbons), ink linearly interpolated across
// the triangle and added with saturation (vskid.mat was blending:add on R8).
// x arrives UNWRAPPED (a segment near the seam runs past W); the write wraps
// per row. y is clamped-out rather than wrapped — the stamper's lat margin
// keeps real marks rows away from the CLAMP edge anyway.
void TtpRenderer::rasterSkidTri(InkLayer& ly, const float2* p, const float* ink) {
    const int W = (int) ly.w, H = (int) ly.h;
    if (W <= 0 || H <= 0) return;
    const float area = (p[1].x - p[0].x) * (p[2].y - p[0].y)
                     - (p[2].x - p[0].x) * (p[1].y - p[0].y);
    if (area == 0.0f) return;
    // Winding-independent: flip to counter-clockwise once so the edge tests
    // and the top-left rule read the same for both triangles of a quad.
    const float2 a = p[0];
    const float2 b = area > 0 ? p[1] : p[2];
    const float2 c = area > 0 ? p[2] : p[1];
    const float ib = area > 0 ? ink[1] : ink[2];
    const float ic = area > 0 ? ink[2] : ink[1];
    const float inv = 1.0f / std::fabs(area);
    const int y0 = std::max(0, (int) std::ceil(
            std::min(a.y, std::min(b.y, c.y)) - 0.5f));
    const int y1 = std::min(H - 1, (int) std::floor(
            std::max(a.y, std::max(b.y, c.y)) - 0.5f + 1.0f));
    const int x0 = (int) std::ceil(std::min(a.x, std::min(b.x, c.x)) - 0.5f);
    const int x1 = (int) std::floor(std::max(a.x, std::max(b.x, c.x)) - 0.5f + 1.0f);
    // Edge functions at pixel centres (x+0.5, y+0.5); top-left rule: a pixel
    // exactly on an edge belongs to the triangle whose edge is top or left.
    const auto edge = [](const float2& e0, const float2& e1, float px, float py) {
        return (e1.x - e0.x) * (py - e0.y) - (e1.y - e0.y) * (px - e0.x);
    };
    const auto topLeft = [](const float2& e0, const float2& e1) {
        return (e0.y == e1.y && e1.x < e0.x) || e1.y > e0.y;
    };
    const bool tlAB = topLeft(a, b), tlBC = topLeft(b, c), tlCA = topLeft(c, a);
    // The pads this triangle's box reaches (mSkidPadMasks, the rubber's
    // alone): none, nearly always, which leaves the loop below as it was.
    const SkidPadMask* pads[4];
    int nPads = 0;
    for (const SkidPadMask& m : mSkidPadMasks) {
        if (nPads == 4 || &ly != &mRubber) break;
        if (y1 < m.y0 || y0 >= m.y0 + m.h) continue;
        // Columns from the mask's first to the box's, and back, both wrapped:
        // the two spans overlap when either start lies inside the other.
        const int boxFromMask = (((x0 - m.x0) % W) + W) % W;
        const int maskFromBox = (((m.x0 - x0) % W) + W) % W;
        if (boxFromMask < m.w || maskFromBox <= x1 - x0) pads[nPads++] = &m;
    }
    // The wrapped x of the first column, once; each row counts on from it
    // rather than paying two software divides a texel on the armv7 box.
    const int wx0 = ((x0 % W) + W) % W;
    for (int y = y0; y <= y1; y++) {
        uint8_t* row = ly.pix.data() + (size_t) y * W;
        const float py = (float) y + 0.5f;
        for (int x = x0, wx = wx0; x <= x1;
                x++, wx = (wx + 1 == W) ? 0 : wx + 1) {
            const float px = (float) x + 0.5f;
            const float eAB = edge(a, b, px, py);
            const float eBC = edge(b, c, px, py);
            const float eCA = edge(c, a, px, py);
            if ((eAB > 0 || (eAB == 0 && tlAB))
                    && (eBC > 0 || (eBC == 0 && tlBC))
                    && (eCA > 0 || (eCA == 0 && tlCA))) {
                // Barycentric ink: eBC weighs vertex a, eCA weighs b, eAB c.
                const float w = (ink[0] * eBC + ib * eCA + ic * eAB) * inv;
                const int add = (int) std::lround(std::max(0.0f, w) * 255.0f);
                int cap = 255;
                for (int k = 0; k < nPads; k++) {
                    const SkidPadMask& m = *pads[k];
                    int mx = wx - m.x0;
                    if (mx < 0) mx += W;
                    if (mx < m.w && y >= m.y0 && y < m.y0 + m.h) {
                        cap = std::min(cap, (int) m.keep[(size_t) (y - m.y0) * m.w + mx]);
                    }
                }
                row[wx] = (uint8_t) std::min(cap, (int) row[wx] + add);
            }
        }
    }
}

// UPLOAD EVENTS ARE THE COST, NOT UPLOAD BYTES. On the Android box's Vulkan
// driver every setImage is its own kick, and a 4P frame was issuing a dozen
// or two of them across the two deck layers (counted on the device log: 400
// to 870 rubber copies and 300 to 490 shadow copies per 60 frames, a few
// hundred texels each) for ~1.7 ms of a 17 ms 540-line frame. Sending every
// rubber rect of a frame as ONE copy — a hundred times the bytes — took a
// millisecond of that back. The barrier's stage masks (a fork arm that
// skipped the fragment-read wait), an in-flight reader (uploads into a twin
// that nothing samples) and the texture's shape (one level, no mip usage,
// half the rows) all measured null first. So a frame's rects are merged
// here by arclength until a merge would exceed a byte budget: cars in a
// pack share a copy, a lone car gets its own. The budget is the ONLY
// test — two rects need not touch to share a copy — because bytes were free
// at the sizes the one-copy arm reached (up to 650 KB in a frame); it is
// set where a merged copy stays a block of the layer rather than a strip of
// the whole lap.
static constexpr size_t kUploadEventTexels = 512 * 512;

void TtpRenderer::mergeUploadRects(std::vector<SkidRect>& rects) {
    if (rects.size() < 2) return;
    std::sort(rects.begin(), rects.end(),
            [](const SkidRect& a, const SkidRect& b) { return a.x0 < b.x0; });
    std::vector<SkidRect> out;
    out.reserve(rects.size());
    out.push_back(rects[0]);
    for (size_t i = 1; i < rects.size(); i++) {
        SkidRect& m = out.back();
        const SkidRect& r = rects[i];
        const SkidRect u{ std::min(m.x0, r.x0), std::min(m.y0, r.y0),
                          std::max(m.x1, r.x1), std::max(m.y1, r.y1) };
        if ((size_t) (u.x1 - u.x0) * (size_t) (u.y1 - u.y0) <= kUploadEventTexels) {
            m = u;
        } else {
            out.push_back(r);
        }
    }
    rects.swap(out);
}

// Push this frame's dirty rects into the texture. Each rect is a tight copy
// with its own free callback — the CPU buffer is mutated again next frame,
// and native drivers read uploads asynchronously, so handing them a pointer
// into ly.pix would race. Merged first: see kUploadEventTexels.
//
// THE MIP FILTER KEEPS THE RECTS FROM BEFORE THAT MERGE. The merge trades
// bytes for events: a frame's one copy is the box round every car that
// stamped, a hundred times the texels the stamps inked, and the rest of the
// box holds what it held. Copying it is the price of the one event; filtering
// it again is not, and that work grew with how far the field strings out
// along the lap. What is copied, level by level, is unchanged.
void TtpRenderer::uploadSkidRects(InkLayer& ly) {
    const int W = (int) ly.w, H = (int) ly.h;
    // Unwrapped x splits at the lap seam here, once per rect, for the copies
    // and the filter alike, so the two cannot disagree on it.
    const auto physical = [&](const std::vector<SkidRect>& rects) {
        std::vector<SkidRect> out;
        for (const SkidRect& r : rects) {
            const int y0 = std::max(0, r.y0), y1 = std::min(H, r.y1);
            if (y0 >= y1 || r.x1 <= r.x0) continue;
            // A rect spanning the whole width (a teleport-length segment cannot
            // happen, but belt and braces) collapses to one full-width strip.
            if (r.x1 - r.x0 >= W) { out.push_back({ 0, y0, W, y1 }); continue; }
            const int wx0 = ((r.x0 % W) + W) % W;
            const int wx1 = wx0 + (r.x1 - r.x0);
            if (wx1 <= W) {
                out.push_back({ wx0, y0, wx1, y1 });
            } else {                       // crosses the seam: two strips
                out.push_back({ wx0, y0, W, y1 });
                out.push_back({ 0, y0, wx1 - W, y1 });
            }
        }
        return out;
    };
    std::vector<SkidRect> inked = physical(ly.dirty);
    mergeUploadRects(ly.dirty);
    std::vector<SkidRect> copies = physical(ly.dirty);
    for (const SkidRect& r : copies) queueSkidLevel(ly, 0, r.x0, r.y0, r.x1, r.y1);
    ly.dirty.clear();
    // The near mip levels follow level 0 in the same frame; what they leave is
    // the deep pass's work (refreshSkidMips has the two cadences).
    for (int l = 1; l <= kSkidNearLevels; l++) filterSkidLevel(ly, l, copies, &inked);
    ly.mipDirty.insert(ly.mipDirty.end(), copies.begin(), copies.end());
}

// One mip level of the rubber layer: box-filter the dirty rects down from the
// level above on the CPU and upload only those sub-rects. This REPLACED
// the throttled generateMipmaps, and the difference is not the filtering — the
// 2x2 average below is what the blit computed — it is what the driver was
// asked to do: a full-chain generateMipmaps on the 8192-wide layer is a dozen
// render passes re-filtering megatexels to update a few hundred, issued
// mid-frame, and on the reference Android box it measured as ~10 dropped
// frames per second on its own (live A/B, rubber gated whole vs on — the GPU
// MEDIAN did not move, which is why no frozen bench ever saw it). Rects are
// merged per level (a car's four wheels collapse to one rect within a couple
// of levels), so the deep chain is a handful of texel-sized uploads.
//
// Reads at a rect's edge reach one texel OUTSIDE it on odd boundaries; those
// neighbours did not change this round, and the CPU chain is kept globally
// consistent by construction, so what they hold is exactly what the filter
// wants. The seam is deliberately NOT wrapped — generateMipmaps never wrapped
// either, and the marks the stamper lays keep clear of the clamp rows.
//
// Rects arrive in level l-1 texels and leave in level l texels; past the last
// level they leave empty. `inked` is what changed INSIDE them, where the
// caller knows (uploadSkidRects): the filter then runs under those alone and
// the copies stay the merged rects. It is carried down the same way.
void TtpRenderer::filterSkidLevel(InkLayer& ly, int l, std::vector<SkidRect>& rects,
        std::vector<SkidRect>* inked) {
    const size_t li = (size_t) l - 1;
    if (li >= ly.mips.size()) {
        rects.clear();
        if (inked) inked->clear();
        return;
    }
    const int W0 = (int) ly.w, H0 = (int) ly.h;
    const int sw = std::max(1, W0 >> (l - 1)), sh = std::max(1, H0 >> (l - 1));
    const int dw = std::max(1, W0 >> l), dh = std::max(1, H0 >> l);
    const uint8_t* src = li == 0 ? ly.pix.data() : ly.mips[li - 1].data();
    uint8_t* dst = ly.mips[li].data();
    // Halve every rect, then merge overlaps — O(n²) over a handful.
    const auto halve = [&](const std::vector<SkidRect>& in) {
        std::vector<SkidRect> out;
        for (const SkidRect& r : in) {
            SkidRect d{ std::max(0, r.x0 >> 1), std::max(0, r.y0 >> 1),
                        std::min(dw, (r.x1 + 1) >> 1), std::min(dh, (r.y1 + 1) >> 1) };
            if (d.x0 >= d.x1 || d.y0 >= d.y1) continue;
            bool merged = false;
            for (SkidRect& m : out) {
                if (d.x0 <= m.x1 && m.x0 <= d.x1 && d.y0 <= m.y1 && m.y0 <= d.y1) {
                    m.x0 = std::min(m.x0, d.x0); m.y0 = std::min(m.y0, d.y0);
                    m.x1 = std::max(m.x1, d.x1); m.y1 = std::max(m.y1, d.y1);
                    merged = true;
                    break;
                }
            }
            if (!merged) out.push_back(d);
        }
        return out;
    };
    std::vector<SkidRect> next = halve(rects);
    mergeUploadRects(next);
    std::vector<SkidRect> fine;
    if (inked) fine = halve(*inked);
    for (const SkidRect& d : inked ? fine : next) {
        for (int y = d.y0; y < d.y1; y++) {
            const uint8_t* row0 = src + (size_t) std::min(2 * y, sh - 1) * sw;
            const uint8_t* row1 = src + (size_t) std::min(2 * y + 1, sh - 1) * sw;
            uint8_t* drow = dst + (size_t) y * dw;
            // 2x+1 <= sw-1 for every x < sw/2, so the clamps only bind on
            // the tail. The interior is the same integer sum unclamped, which
            // the clamps kept scalar and which vectorises on armeabi-v7a.
            const int xe = std::min(d.x1, sw / 2);
            int x = d.x0;
            for (; x < xe; x++) {
                drow[x] = (uint8_t) (((int) row0[2 * x] + row0[2 * x + 1]
                        + row1[2 * x] + row1[2 * x + 1] + 2) >> 2);
            }
            for (; x < d.x1; x++) {
                const int sx0 = std::min(2 * x, sw - 1);
                const int sx1 = std::min(2 * x + 1, sw - 1);
                drow[x] = (uint8_t) (((int) row0[sx0] + row0[sx1]
                        + row1[sx0] + row1[sx1] + 2) >> 2);
            }
        }
    }
    for (const SkidRect& d : next) queueSkidLevel(ly, l, d.x0, d.y0, d.x1, d.y1);
    rects.swap(next);
    if (inked) inked->swap(fine);
}

// The mip chain runs at TWO CADENCES, because the tap picks its level by the
// VIEWER's distance, not the stamping car's. The NEAR levels (kSkidNearLevels)
// follow level 0 on every frame that stamps (uploadSkidRects): a rival's trail
// a few car lengths ahead is drawn from them, and on the throttled pass alone
// that trail grew in visible jumps beside the player's own, which sits at
// level 0 under the camera. The DEEP levels only draw the far deck, where a
// mark is a few pixels, and ride this pass.
//
// How many levels are near is measured (the 2026-11-08 row of
// docs/perf/androidtv-frame-map.md): the whole chain every frame is free on
// the box's Vulkan but not on its GL fallback, where the ring makes every copy
// two; fewer near levels buy GL nothing and let the stepping back in; a
// CAPPED chain (fewer levels in the texture) costs the same and sharpens the
// far deck into streaks.
//
// The deep pass goes ONE LEVEL PER CALL. A pass used to land every level's
// copies in one frame, and on the Android box each copy is its own kick
// (kUploadEventTexels): the pass was the p95 of otherwise-quiet seconds, twice
// a second at four cells. Spread over the chain's frames it is one copy a
// frame, like any other. The chain stays consistent: a level is always the
// filter of the level above as of an earlier frame, and the next pass
// recomputes every level under whatever the near levels left in ly.mipDirty
// since it began.
void TtpRenderer::refreshSkidMips(InkLayer& ly) {
    if (!ly.tex || ly.mips.size() <= (size_t) kSkidNearLevels) {
        ly.mipDirty.clear(); ly.mipRects.clear(); ly.mipLevel = 0;
        return;
    }
    if (ly.mipLevel == 0) {                    // start a pass
        if (ly.mipDirty.empty()) return;
        ly.mipRects.swap(ly.mipDirty);
        ly.mipDirty.clear();
        ly.mipLevel = kSkidNearLevels + 1;
    }
    filterSkidLevel(ly, ly.mipLevel, ly.mipRects);
    ly.mipLevel = (ly.mipRects.empty() || (size_t) ly.mipLevel >= ly.mips.size())
            ? 0 : ly.mipLevel + 1;
}


// ── The blob's SHAPE, per car model ─────────────────────────────────────────
//
// One model's outline, CAPTURED, rasterized top-down and FITTED, once.
//
// The GEOMETRY comes from `ttp/glb_mesh.h` — the same decode the merged draw
// groups already memoise off the same bytes, so this adds no parse — and the
// NODE TRANSFORMS come from the gltfio asset, matched by node name exactly as
// buildMergedCarGroups matches them. That split is deliberate: glb_mesh reads
// geometry and has no business knowing a scene hierarchy, and the renderer is
// the only thing here that holds one.
//
// **THE ASSET MUST BE AT ITS PARSE POSE.** This is the load path's to call and
// nobody else's: `getWorldTransform` answers where the car IS, and a car that
// has started racing is hundreds of units from the mask's frame, so a capture
// taken then rasterizes to nothing at all. That failure is silent on the glass
// — every car simply falls back to the default fit — which is why the capture
// is refused below rather than let through.
bool TtpRenderer::bakeCarFootprint(uint64_t key, const std::vector<uint8_t>& glb,
        gltfio::FilamentAsset* asset, const float3& bbMin, const float3& bbMax) {
    if (!key || !asset || !mEngine) return false;
    const std::vector<ttp::rt::GlbMeshNode>* nodes = glbMeshes(key, glb);
    if (!nodes || nodes->empty()) return false;
    const float halfX = (bbMax.x - bbMin.x) * 0.5f;
    const float halfZ = (bbMax.z - bbMin.z) * 0.5f;
    if (!(halfX > 0.0f) || !(halfZ > 0.0f)) return false;
    std::vector<float> xz;      // 2 floats per vertex, model (x, z)
    std::vector<uint32_t> idx;

    auto& tcm = mEngine->getTransformManager();
    for (const ttp::rt::GlbMeshNode& n : *nodes) {
        if (n.name.empty()) continue;
        const utils::Entity e = asset->getFirstEntityByName(n.name.c_str());
        if (e.isNull()) continue;
        const auto ti = tcm.getInstance(e);
        // A node the asset does not own under that name contributes nothing —
        // its geometry would land at the origin and print a blot in the middle
        // of the shadow, which is worse than the outline it was meant to add.
        if (!ti) continue;
        const mat4f wm = tcm.getWorldTransform(ti);
        for (const ttp::rt::GlbMeshPrim& p : n.prims) {
            const uint32_t base = (uint32_t) (xz.size() / 2);
            const size_t verts = p.pos.size() / 3;
            for (size_t v = 0; v < verts; v++) {
                const float3 wp = (wm * float4{ p.pos[v * 3], p.pos[v * 3 + 1],
                        p.pos[v * 3 + 2], 1.0f }).xyz;
                xz.push_back(wp.x);
                xz.push_back(wp.z);
            }
            for (const uint32_t i : p.idx) idx.push_back(base + i);
        }
    }
    // A CAPTURE OFF A POSED ASSET IS THE ONE MISTAKE THIS CANNOT SURVIVE, and
    // it is invisible downstream, so it is refused here instead: every roster
    // model is origin-centred at rest, so an outline whose extent does not
    // straddle the origin was measured somewhere out on the track.
    float lo = 1e30f, hi = -1e30f;
    for (size_t v = 0; v + 1 < xz.size(); v += 2) {
        lo = std::min(lo, xz[v]);
        hi = std::max(hi, xz[v]);
    }
    if (xz.empty() || lo > halfX || hi < -halfX) {
        utils::slog.w << "bakeCarFootprint: model " << (unsigned long long) key
                << " was not at its rest pose — outline refused" << utils::io::endl;
        return false;
    }
    ttp::rt::FootprintSpec spec;
    spec.w = kCarShadowMaskW;
    spec.h = kCarShadowMaskH;
    spec.overscan = mShadowTune.overscan;
    const std::vector<float> mask = ttp::rt::car_footprint_mask(xz.data(), xz.size() / 2,
            idx.data(), idx.size(), halfX, halfZ, spec);
    // An outline that came out blank is a FAILED bake, not a car with no
    // shadow. Leave the model absent from the store and it stamps the default
    // fit: a blank mask would fit to nothing, and no screenshot gate separates
    // that from a car that simply has no shadow.
    if (mask.empty()) {
        utils::slog.w << "carFootprint: empty outline for model "
                << (unsigned long long) key << " — the default fit stands in"
                << utils::io::endl;
        return false;
    }
    mCarShadowFits[key] = ttp::rt::fit_rounded_rect(mask, spec);
    return true;
}

// Which shape slot `i` stamps: its model's fit, or the default fit when the
// model has none — the fallback is a shape, not a blank. A car wearing the
// MONSTER keeps its own shape — the stamp just scales (kMonsterShadowScale).
ttp::rt::RoundedFit TtpRenderer::carShadowFitFor(size_t slot) const {
    ttp::rt::RoundedFit fit;
    const uint64_t key =
            mCarShadowMaskOfSlot.size() > slot ? mCarShadowMaskOfSlot[slot] : 0;
    const auto it = key ? mCarShadowFits.find(key) : mCarShadowFits.end();
    if (it != mCarShadowFits.end()) fit = it->second;
    return fit;
}

// THE CAR SHADOW: one primitive for every car over the pass's own vertex and
// index buffers (TtpRenderer.h, mCarShadowVbRing), empty until flushCarShadows
// fills them with this frame's strips. Culling off: the bounds would have to
// follow the cars, and the draw is a few dozen triangles a car. No polygon
// offset: the depth bias is vshadow.mat's vertex shrink.
void TtpRenderer::buildCarShadowDraws() {
    mCarShadowMi = nullptr;
    // A fresh instance has neither arm's fill and ink yet (flushCarShadows).
    mCarShadowSolidBound = -1;
    // No mTrack test: the track is adopted after the road is built, and the
    // buffers need only the material.
    if (!mShadowMaterial) return;
    if (!mCarShadowAtlas) {
        const uint32_t n = kCarShadowAtlasTiles * kCarShadowStampTexels;
        mCarShadowAtlas = Texture::Builder()
                .width(n).height(n).levels(kCarShadowAtlasLevels)
                .format(Texture::InternalFormat::R8)
                .usage(Texture::Usage::SAMPLEABLE | Texture::Usage::UPLOADABLE
                        | Texture::Usage::GEN_MIPMAPPABLE)
                .build(*mEngine);
        if (!mCarShadowAtlas) return;
    }
    // A RING of buffer pairs, mCellRing deep, under the streak ring's rule
    // (renderCars): a buffer an in-flight frame still references is STAGED on
    // the Vulkan path (a copy and a barrier at the head of the frame, before
    // the first pass may start), while a slot written mCellRing uploads ago is
    // free and its write is a memcpy. flushCarShadows advances the slot per
    // upload; the frame map has what the ring bought.
    for (uint32_t k = 0; k < mCellRing; k++) {
        VertexBuffer* vb = VertexBuffer::Builder()
                .vertexCount((uint32_t) kCarShadowVtxCap)
                .bufferCount(1)
                .attribute(VertexAttribute::POSITION, 0, VertexBuffer::AttributeType::FLOAT3,
                        offsetof(ShadowVertex, pos), sizeof(ShadowVertex))
                .attribute(VertexAttribute::CUSTOM0, 0, VertexBuffer::AttributeType::HALF4,
                        offsetof(ShadowVertex, light), sizeof(ShadowVertex))
                .attribute(VertexAttribute::CUSTOM1, 0, VertexBuffer::AttributeType::FLOAT3,
                        offsetof(ShadowVertex, uvPeak), sizeof(ShadowVertex))
                .build(*mEngine);
        IndexBuffer* ib = IndexBuffer::Builder()
                .indexCount((uint32_t) kCarShadowIdxCap)
                .bufferType(IndexBuffer::IndexType::USHORT)
                .build(*mEngine);
        if (!vb || !ib) {
            if (vb) mEngine->destroy(vb);
            if (ib) mEngine->destroy(ib);
            return;
        }
        mCarShadowVbRing.push_back(vb);
        mCarShadowIbRing.push_back(ib);
    }
    mCarShadowRingAt = 0;
    mCarShadowMi = sceneInstance(mShadowMaterial);
    for (size_t i = 0; i < mCarShadowVbRing.size(); ++i) {
        holdEffectPrimitive(mCarShadowVbRing[i], mCarShadowIbRing[i], mCarShadowMi);
    }
    TextureSampler smp(TextureSampler::MinFilter::LINEAR_MIPMAP_LINEAR,
            TextureSampler::MagFilter::LINEAR);
    smp.setWrapModeS(TextureSampler::WrapMode::CLAMP_TO_EDGE);
    smp.setWrapModeT(TextureSampler::WrapMode::CLAMP_TO_EDGE);
    mCarShadowMi->setParameter("stamp", mCarShadowAtlas, smp);
    RenderableManager::Builder builder(1);
    builder.boundingBox({ float3{ 0.0f }, float3{ 1e4f } })
            .culling(false)
            .receiveShadows(false)
            .castShadows(false)
            .material(0, mCarShadowMi)
            .geometry(0, RenderableManager::PrimitiveType::TRIANGLES,
                    mCarShadowVbRing[0], mCarShadowIbRing[0], 0, 0);
    mCarShadowEntity = utils::EntityManager::get().create();
    builder.build(*mEngine, mCarShadowEntity);
    mScene->addEntity(mCarShadowEntity);
}

void TtpRenderer::hideCarShadowDraws() {
    mShadowRings.clear();
    mShadowVertices.clear();
    mCarShadowIdx.clear();
}

// Append slot `slot`'s clipped road strips, each vertex carrying its atlas
// (u, v) and the car's peak alpha. The box: the yawed quad's extents along and across the track plus
// the ramp, clamped to the deck's width (the shadow stops at the edge; the
// kerb is raised geometry and would hide it anyway). The geometry: the
// road's own triangles under that box, clipped to it (TtpRenderer.h,
// mCarShadowVbRing).
namespace {
// A clip vertex: (t, lat) along and across the ring cell, and the stamp's
// (u, v) there. Both pairs are affine over one road triangle (world position
// is affine in uv0 inside it, and the stamp's frame is affine in world), so
// linear interpolation along a clipped edge is exact for all four.
struct ClipV { float t, l, u, v; };
// Sutherland-Hodgman against one half-plane: keep where f(v) >= 0.
template <typename F>
int clipPoly(const ClipV* in, int n, ClipV* out, F f) {
    int m = 0;
    for (int i = 0; i < n; i++) {
        const ClipV& p = in[i];
        const ClipV& q = in[(i + 1) % n];
        const float fp = f(p), fq = f(q);
        if (fp >= 0.0f) out[m++] = p;
        if ((fp >= 0.0f) != (fq >= 0.0f)) {
            const float w = fp / (fp - fq);
            out[m++] = { p.t + (q.t - p.t) * w, p.l + (q.l - p.l) * w,
                         p.u + (q.u - p.u) * w, p.v + (q.v - p.v) * w };
        }
    }
    return m;
}
}  // namespace

void TtpRenderer::placeCarShadow(size_t slot, const float3& origin, const float3& fwd,
        const float3& right, float halfF, float halfR, float carS, float alpha,
        const ttp::rt::RoundedFit& fit, bool draw) {
    if (slot >= kCarShadowSlots || !mCarShadowMi || !mTrack) return;
    const float L = mTrack->length;
    const int N = (int) mTrack->rings.size();
    if (L <= 0.0f || N < 2 || halfF <= 0.0f || halfR <= 0.0f) return;
    if (mRingLight.size() != (size_t) N) return;
    // The model's stamp first: its support box is what the geometry is
    // clipped to below.
    const uint64_t key = mCarShadowMaskOfSlot.size() > slot ? mCarShadowMaskOfSlot[slot] : 0;
    const CarShadowStamp* stamp = carShadowStamp(key, fit);
    // Warm the atlas under cover. Clipping is specific to the next visible pose.
    if (!stamp || !draw) return;
    const float4 sup = stamp->support;
    // The stamp-local (u, v) lands in its atlas tile; the peak alpha rides
    // with it, doubled under TTP_DEBUG_SHADOW_SOLID so the field saturates at
    // the half line the solid arm's band cuts at (flushCarShadows).
    const float tileScale = 1.0f / (float) kCarShadowAtlasTiles;
    const float peak = mShadowSolid ? 2.0f : alpha;
    const TrackBin::Sample f0 = mTrack->frameAt(carS);
    float cs = dot(f0.tangent(), fwd), sn = dot(f0.lat, fwd);
    const float nl = std::sqrt(cs * cs + sn * sn);
    if (nl > 1e-5f) { cs /= nl; sn /= nl; } else { cs = 1; sn = 0; }
    // The box only has to CONTAIN the stamp's quad (the (u, v) clip below is
    // the exact edge), so its margin is rounding slack, not the ramp.
    const float margin = 0.05f;
    const float reachS = std::fabs(halfF * cs) + std::fabs(halfR * sn) + margin;
    const float reachL = std::fabs(halfF * sn) + std::fabs(halfR * cs) + margin;
    const float carLat = dot(origin - f0.pos, f0.lat);
    const float h = f0.width * 0.5f;
    const float l0 = std::max(-h, carLat - reachL), l1 = std::min(h, carLat + reachL);
    if (l1 <= l0) return;
    const float ringLen = L / (float) N;
    const float s0 = carS - reachS, s1 = carS + reachS;   // unwrapped
    const int i0 = (int) std::floor(s0 / ringLen), i1 = (int) std::floor(s1 / ringLen);
    // The rings this stamp lies on, for chooseLods (LodRange::ring0): one
    // interval, or two where it wraps the lap seam.
    {
        const int a = ((i0 % N) + N) % N;
        const int span = std::min(N, i1 - i0 + 2);   // cell i1 ends at ring i1 + 1
        if (a + span <= N) {
            mShadowRings.push_back({ a, a + span });
        } else {
            mShadowRings.push_back({ a, N });
            mShadowRings.push_back({ 0, a + span - N });
        }
    }
    // The stamp's (u, v) at a world point, vshadow.mat's own expression.
    const float invR2 = 0.5f / halfR, invF2 = 0.5f / halfF;
    const auto stampUV = [&](const float3& W, float& u, float& v) {
        const float3 d = W - origin;
        u = dot(d, right) * invR2 + 0.5f;
        v = dot(d, fwd) * invF2 + 0.5f;
    };
    TrackBin::DeckQuad q;
    // The caps are shared by every car, so one placed late keeps only what
    // fits after the cars before it.
    const uint32_t first = (uint32_t) mCarShadowIdx.size();
    float3 lo{ FLT_MAX }, hi{ -FLT_MAX };
    bool full = false;
    for (int ii = i0; ii <= i1 && ii - i0 <= 2 * kCarShadowRings && !full; ii++) {
        const int i = ((ii % N) + N) % N;
        const int j = (i + 1) % N;
        mTrack->deckQuadAt(i, q);
        // The box's share of this cell, as t along it.
        const float ta = std::max(0.0f, (s0 - (float) ii * ringLen) / ringLen);
        const float tb = std::min(1.0f, (s1 - (float) ii * ringLen) / ringLen);
        if (tb <= ta) continue;
        const math::half4& la = mRingLight[(size_t) i];
        const math::half4& lb = mRingLight[(size_t) j];
        const float4 lightA{ (float) la.x, (float) la.y, (float) la.z, (float) la.w };
        const float4 lightB{ (float) lb.x, (float) lb.y, (float) lb.z, (float) lb.w };
        for (int k = 0; k < 7 && !full; k++) {   // the deck's seven strips, bounds k..k+1
            if (std::max(q.bA[k + 1], q.bB[k + 1]) <= l0 || std::min(q.bA[k], q.bB[k]) >= l1) continue;
            // The cell's two triangles, (a@i, b@i, b@ni) and (a@i, b@ni, a@ni),
            // in (t, lat) with their world corners — the road's own soup.
            // The two sand strips stand at the strip's step, their kerb edges
            // the cross slope higher (TrackBin::stepOf, slopeOf): a stamp left
            // on the slab's plane is buried under a raised strip and cuts
            // through the tyres over a sunk one. The edge line's strips beside
            // them stay flat on the slab: the step between is a vertical face,
            // which no stamp lies on.
            const bool onStrip = k == 0 || k == 6;
            const auto lift = [&](int b, const float3& in, const float3& out) {
                return !onStrip ? float3{} : (b == 0 || b == 7) ? out : in;
            };
            const int sd = k == 6 ? 1 : 0;   // which strip: 0 on the left, 6 on the right
            const float3 WAlo = q.posA + q.latA * q.bA[k] + lift(k, q.liftA[sd], q.outA[sd]);
            const float3 WAhi = q.posA + q.latA * q.bA[k + 1] + lift(k + 1, q.liftA[sd], q.outA[sd]);
            const float3 WBlo = q.posB + q.latB * q.bB[k] + lift(k, q.liftB[sd], q.outB[sd]);
            const float3 WBhi = q.posB + q.latB * q.bB[k + 1] + lift(k + 1, q.liftB[sd], q.outB[sd]);
            ClipV Alo{ 0.0f, q.bA[k], 0, 0 }, Ahi{ 0.0f, q.bA[k + 1], 0, 0 };
            ClipV Blo{ 1.0f, q.bB[k], 0, 0 }, Bhi{ 1.0f, q.bB[k + 1], 0, 0 };
            stampUV(WAlo, Alo.u, Alo.v); stampUV(WAhi, Ahi.u, Ahi.v);
            stampUV(WBlo, Blo.u, Blo.v); stampUV(WBhi, Bhi.u, Bhi.v);
            const ClipV* tris[2][3] = { { &Alo, &Ahi, &Bhi }, { &Alo, &Bhi, &Blo } };
            const float3* wtri[2][3] = { { &WAlo, &WAhi, &WBhi }, { &WAlo, &WBhi, &WBlo } };
            for (int tri = 0; tri < 2 && !full; tri++) {
                ClipV poly[12], tmp[12];
                int n = 3;
                for (int c = 0; c < 3; c++) poly[c] = *tris[tri][c];
                // The box in (t, lat) first — a cheap bound — then THE STAMP'S
                // OWN SUPPORT in (u, v): the field is zero outside it, and
                // every fragment the box adds beyond that is a fragment this
                // GPU pays for nothing (a yawed car's box is twice its quad,
                // and the ramp's margin on top of that).
                n = clipPoly(poly, n, tmp, [&](const ClipV& v) { return v.t - ta; });
                n = clipPoly(tmp, n, poly, [&](const ClipV& v) { return tb - v.t; });
                n = clipPoly(poly, n, tmp, [&](const ClipV& v) { return v.l - l0; });
                n = clipPoly(tmp, n, poly, [&](const ClipV& v) { return l1 - v.l; });
                n = clipPoly(poly, n, tmp, [&](const ClipV& v) { return v.u - sup.x; });
                n = clipPoly(tmp, n, poly, [&](const ClipV& v) { return sup.y - v.u; });
                n = clipPoly(poly, n, tmp, [&](const ClipV& v) { return v.v - sup.z; });
                n = clipPoly(tmp, n, poly, [&](const ClipV& v) { return sup.w - v.v; });
                if (n < 3) continue;
                if (mShadowVertices.size() + (size_t) n > kCarShadowVtxCap
                        || mCarShadowIdx.size() + (size_t) (n - 2) * 3 > kCarShadowIdxCap) {
                    full = true;
                    break;
                }
                // Barycentric in (t, lat) — uv0 is affine over the triangle,
                // so this IS the map the rasterizer interpolates.
                const ClipV& P0 = *tris[tri][0]; const ClipV& P1 = *tris[tri][1]; const ClipV& P2 = *tris[tri][2];
                const float det = (P1.t - P0.t) * (P2.l - P0.l) - (P2.t - P0.t) * (P1.l - P0.l);
                if (std::fabs(det) < 1e-12f) continue;
                const uint32_t base = (uint32_t) mShadowVertices.size();
                for (int c = 0; c < n; c++) {
                    const ClipV& v = poly[c];
                    const float w1 = ((v.t - P0.t) * (P2.l - P0.l) - (P2.t - P0.t) * (v.l - P0.l)) / det;
                    const float w2 = ((P1.t - P0.t) * (v.l - P0.l) - (v.t - P0.t) * (P1.l - P0.l)) / det;
                    const float w0 = 1.0f - w1 - w2;
                    const float3 pos = *wtri[tri][0] * w0 + *wtri[tri][1] * w1 + *wtri[tri][2] * w2;
                    lo = min(lo, pos);
                    hi = max(hi, pos);
                    const float4 lf = mix(lightA, lightB, v.t);
                    mShadowVertices.push_back({ pos, { stamp->tile.x + v.u * tileScale,
                            stamp->tile.y + v.v * tileScale, peak }, math::half4{ lf.x, lf.y, lf.z, lf.w } });
                }
                for (int c = 1; c + 1 < n; c++) {
                    mCarShadowIdx.push_back(base);
                    mCarShadowIdx.push_back(base + (uint32_t) c);
                    mCarShadowIdx.push_back(base + (uint32_t) c + 1);
                }
            }
        }
    }
    // Use the actual clipped corners. The shader's depth bias moves them
    // along the eye ray, leaving all four screen edges unchanged.
    if (mCarShadowIdx.size() > first && !mCellVisibility.empty()) {
        const float3 centre = (lo + hi) * 0.5f;
        const float radius = length(hi - lo) * 0.5f;
        for (auto& view : mCellVisibility) {
            if (view.sees(centre, radius)) view.shadows.include(first, (uint32_t) mCarShadowIdx.size());
        }
    }
}

// Upload this frame's strips and point the primitive at them; a
// frame nothing placed draws nothing.
void TtpRenderer::flushCarShadows() {
    if (!mTrack || mCarShadowVbRing.empty() || mCarShadowEntity.isNull()) return;
    auto& rcm = mEngine->getRenderableManager();
    const auto ri = rcm.getInstance(mCarShadowEntity);
    if (!ri) return;
    if (mCarShadowSolidBound != (int) mShadowSolid) {
        if (mShadowSolid) {
            // TTP_DEBUG_SHADOW_SOLID: the fitted rect as an opaque black
            // die-cut at the ramp's half line, so placement, depth and seams
            // can be judged by eye on the TV with nothing soft to hide
            // behind. The peak doubled (placeCarShadow) saturates the field
            // at the half line; the band just under 1 cuts there.
            mCarShadowMi->setParameter("fill", float4{ 0.98f, 1.0f, 1.0f, 0.0f });
            mCarShadowMi->setParameter("ink", float4{ 0.0f, 0.0f, 0.0f, 0.0f });
        } else {
            mCarShadowMi->setParameter("fill", float4{ mShadowTune.remapLo * mTrack->carShadowOpacity,
                    mShadowTune.remapHi * mTrack->carShadowOpacity, mShadowTune.cap, 0.0f });
            mCarShadowMi->setParameter("ink", float4{ encodeSrgb(mShadowInkLinear), 0.0f });   // display space
        }
        mCarShadowSolidBound = (int) mShadowSolid;
    }
    if (!mShadowVertices.empty()) {
        // Next ring slot (buildCarShadowDraws): the one written mCellRing
        // uploads ago is free, so this write is a memcpy, not a staged copy.
        mCarShadowRingAt = (mCarShadowRingAt + 1) % (uint32_t) mCarShadowVbRing.size();
        VertexBuffer* vb = mCarShadowVbRing[mCarShadowRingAt];
        const size_t pb = mShadowVertices.size() * sizeof(ShadowVertex);
        void* pbuf = malloc(pb);
        std::memcpy(pbuf, mShadowVertices.data(), pb);
        vb->setBufferAt(*mEngine, 0, VertexBuffer::BufferDescriptor(pbuf, pb,
                [](void* b, size_t, void*) { free(b); }));
        const size_t ib = mCarShadowIdx.size() * sizeof(uint16_t);
        void* ibuf = malloc(ib);
        std::memcpy(ibuf, mCarShadowIdx.data(), ib);
        mCarShadowIbRing[mCarShadowRingAt]->setBuffer(*mEngine,
                IndexBuffer::BufferDescriptor(ibuf, ib, [](void* b, size_t, void*) { free(b); }));
    }
    rcm.setGeometryAt(ri, 0, RenderableManager::PrimitiveType::TRIANGLES,
            mCarShadowVbRing[mCarShadowRingAt], mCarShadowIbRing[mCarShadowRingAt],
            0, mCarShadowIdx.size());
}

// The stamp for one fit, in the next free atlas tile: RoundedRectEval's linear
// ramp field over the stamp's (u, v), the ramp the raster targeted (blur over
// the overscan box), 128 texels a side so the ramp is several texels wide,
// mip-mapped so a far stamp minifies without shimmer. The outermost texels are
// zero (the shape sits inside its overscan), and the geometry is clipped to
// the support, so no sample reaches a neighbouring tile.
const TtpRenderer::CarShadowStamp* TtpRenderer::carShadowStamp(uint64_t key,
        const ttp::rt::RoundedFit& fit) {
    const auto it = mCarShadowStamps.find(key);
    if (it != mCarShadowStamps.end()) return &it->second;
    if (!mCarShadowAtlas) return nullptr;
    const size_t slot = mCarShadowStamps.size();
    if (slot >= (size_t) kCarShadowAtlasTiles * kCarShadowAtlasTiles) {
        // More models than tiles in one run. An empty support clips every
        // strip away, so that model draws no shadow, and says so once; its
        // entry still counts, so every later model lands here too.
        utils::slog.w << "carShadowStamp: atlas full, model " << (unsigned long long) key
                << " draws no shadow" << utils::io::endl;
        return &mCarShadowStamps.emplace(key, CarShadowStamp{}).first->second;
    }
    constexpr uint32_t N = kCarShadowStampTexels;
    const float soft = std::max(1e-3f, mShadowTune.blur * 2.0f * mShadowTune.overscan);
    const ttp::rt::RoundedRectEval rr(mShadowTune.overscan,
            mShadowTune.corner, soft,
            fit.fillXTail, fit.fillXNose, fit.fillZ);
    std::vector<float> f((size_t) N * N), g((size_t) N * N);
    for (uint32_t y = 0; y < N; y++) {
        for (uint32_t x = 0; x < N; x++) {
            const float u = ((float) x + 0.5f) / N, v = ((float) y + 0.5f) / N;
            f[(size_t) y * N + x] = rr.ramp(u, v);
        }
    }
    // A texel of blur (two 3x3 box passes, ~a gaussian of one texel): the
    // layer's read carried that much reconstruction, and it also smooths the
    // distance field's own creases along the corners' diagonals, which a
    // wide ramp printed as faint lines through the shadow.
    for (int pass = 0; pass < 2; pass++) {
        for (uint32_t y = 0; y < N; y++) {
            for (uint32_t x = 0; x < N; x++) {
                float acc = 0.0f;
                for (int dy = -1; dy <= 1; dy++) {
                    for (int dx = -1; dx <= 1; dx++) {
                        const int xx = std::min<int>(N - 1, std::max(0, (int) x + dx));
                        const int yy = std::min<int>(N - 1, std::max(0, (int) y + dy));
                        acc += f[(size_t) yy * N + xx];
                    }
                }
                g[(size_t) y * N + x] = acc / 9.0f;
            }
        }
        f.swap(g);
    }
    uint8_t* px = (uint8_t*) malloc((size_t) N * N);
    // The support: the texel box holding every non-zero texel, padded by one
    // so bilinear's reach at its edge still reads the ramp's foot.
    int x0 = (int) N, x1 = -1, y0 = (int) N, y1 = -1;
    for (uint32_t y = 0; y < N; y++) {
        for (uint32_t x = 0; x < N; x++) {
            // The outermost texels stay zero: the tile's own empty border.
            const float v = (x == 0 || y == 0 || x == N - 1 || y == N - 1) ? 0.0f : f[(size_t) y * N + x];
            const uint8_t b = (uint8_t) std::lround(std::min(1.0f, std::max(0.0f, v)) * 255.0f);
            px[(size_t) y * N + x] = b;
            if (b) {
                x0 = std::min(x0, (int) x); x1 = std::max(x1, (int) x);
                y0 = std::min(y0, (int) y); y1 = std::max(y1, (int) y);
            }
        }
    }
    float4 support{ 0.0f, 1.0f, 0.0f, 1.0f };
    if (x1 >= x0) {
        support = { (float) std::max(0, x0 - 1) / N, (float) std::min<int>(N, x1 + 2) / N,
                    (float) std::max(0, y0 - 1) / N, (float) std::min<int>(N, y1 + 2) / N };
    }
    const uint32_t tx = (uint32_t) slot % kCarShadowAtlasTiles;
    const uint32_t ty = (uint32_t) slot / kCarShadowAtlasTiles;
    mCarShadowAtlas->setImage(*mEngine, 0, tx * N, ty * N, N, N,
            Texture::PixelBufferDescriptor(px, (size_t) N * N,
                    Texture::Format::R, Texture::Type::UBYTE,
                    [](void* b, size_t, void*) { free(b); }));
    mCarShadowAtlas->generateMipmaps(*mEngine);
    const float tile = 1.0f / (float) kCarShadowAtlasTiles;
    return &mCarShadowStamps.emplace(key,
            CarShadowStamp{ support, float2{ (float) tx * tile, (float) ty * tile } }).first->second;
}

// Bound to every vroad instance, because a declared sampler must be bound even
// while no track gives it anything to hold. skidLatHalf 0 is what actually
// disables the tap.
void TtpRenderer::bindSkidLayer(MaterialInstance* mi) {
    if (!mSkidNullTex) {
        mSkidNullTex = Texture::Builder()
                .width(1).height(1).levels(1)
                .format(Texture::InternalFormat::R8)
                .build(*mEngine);
        if (mSkidNullTex) {
            auto* px = new uint8_t[1]{ 0 };
            mSkidNullTex->setImage(*mEngine, 0,
                    Texture::PixelBufferDescriptor(px, 1,
                            Texture::Format::R, Texture::Type::UBYTE,
                            [](void* b, size_t, void*) { delete[] (uint8_t*) b; },
                            nullptr));
        }
    }
    bindInkTextures(mi, false);
    mi->setParameter("skidLatHalf", mRubber.tex ? mSkidLatHalf : 0.0f);
    mi->setParameter("invSkidLatSpan",
            (mRubber.tex && mSkidLatHalf > 0.0f) ? 0.5f / mSkidLatHalf : 0.0f);
    // rgb = the pool's SKID_COLOR as the deck wants it, display-encoded (its
    // own bytes); a = the cap on summed ink — two crossing trails darken
    // (1-(1-a)^2 composited to ~0.48 when they were meshes), a donut spot
    // saturates there instead of going black.
    mi->setParameter("skidColor",
            math::float4{ srgbUnit(mSkidColor), 0.48f });
    // What the same ink multiplies the sand strip by (the biome's, buildRoadMesh).
    mi->setParameter("rutTint", math::float4{ srgbUnit(mSandRut), mSandRutInk });
    mi->setParameter("spillInk", math::float4{ srgbUnit(mSpillInk), mSpill.tex ? 0.9f : 0.0f });
}

// Only samplers change when the GL ring advances. Writing the same five
// constants would dirty the entire decal uniform buffer of every chunk,
// even on frames when uploadDeckDecals found nothing to update.
void TtpRenderer::bindInkTextures(MaterialInstance* mi, bool rotating) {
    Texture* t = mRubber.tex ? mRubber.tex : mSkidNullTex;
    if (!t) return;
    // MIPPED, because the deck ahead minifies this layer hard: a no-mip LINEAR
    // tap made every mark scintillate in motion (deck-wide temporal aliasing).
    // There is no window on ungenerated mips: the build-time wipe generates
    // the chain off the cleared level 0 (the GL backend's own level-0 clamp
    // covered this, Metal's does not exist — see the wipe in
    // TtpRendererTrack.cpp). The null texture has no chain: plain LINEAR.
    //
    // Bilinear from the NEAREST mip, no anisotropy, on every platform, chosen
    // by eye: beside trilinear + 4x anisotropic the marks read the same at
    // 540, 720 and 1080 lines, and no box measured either filter dearer than
    // the noise (the frame map has the readings).
    TextureSampler smp(t == mRubber.tex
                    ? TextureSampler::MinFilter::LINEAR_MIPMAP_NEAREST
                    : TextureSampler::MinFilter::LINEAR,
            TextureSampler::MagFilter::LINEAR);
    // REPEAT along s carries the lap wrap; CLAMP across lat parks the kerbs'
    // and underside's out-of-band v on an edge row the stamper never writes.
    smp.setWrapModeS(TextureSampler::WrapMode::REPEAT);
    smp.setWrapModeT(TextureSampler::WrapMode::CLAMP_TO_EDGE);
    mi->setParameter("skidLayer", t, smp);
    if (rotating && mSpill.ring.size() < 2) return;
    // The spill layer, mipped like the rubber, CLAMPED both ways (its windows
    // do not wrap; a chunk's spillWin masks the tap to its own). Its colour's
    // alpha is the cap on summed ink, near opaque: a print is paint.
    Texture* sp = mSpill.tex ? mSpill.tex : mSkidNullTex;
    TextureSampler ssmp(sp == mSpill.tex
                    ? TextureSampler::MinFilter::LINEAR_MIPMAP_NEAREST
                    : TextureSampler::MinFilter::LINEAR,
            TextureSampler::MagFilter::LINEAR);
    ssmp.setWrapModeS(TextureSampler::WrapMode::CLAMP_TO_EDGE);
    ssmp.setWrapModeT(TextureSampler::WrapMode::CLAMP_TO_EDGE);
    mi->setParameter("spillLayer", sp, ssmp);
}

// The deck's own instance, created on first use so the road (built before the
// bake) can already reference it; bindRoadVisMap fills its map in afterwards.
MaterialInstance* TtpRenderer::roadInstance() {
    if (!mRoadMaterial) return nullptr;  // no vroad served: bare vertex colours
    if (!mRoadInst) {
        mRoadInst = sceneInstance(mRoadMaterial);
        mRoadInst->setParameter("profCount", 0);
        mRoadInst->setParameter("paintCount", 0);
        mRoadInst->setParameter("invTrackLength", 0.0f);
        mRoadInst->setParameter("chunkMid", 0.0f);
        bindSkidLayer(mRoadInst);
    }
    return mRoadInst;
}

// ONE entry, laid out once. Both deck channels and every producer build the
// same aggregate — the shader reads rect/color/shape identically whichever
// array it came from — so the layout is written here and nowhere else.
TtpRenderer::DeckDecal TtpRenderer::makeStamp(float s, float lat,
        float halfS, float halfLat, const float3& col, float alpha,
        float inner, float knee, bool ellipse, int chevrons) {
    return {
            float4{ s, lat, std::max(halfS, 1e-4f), std::max(halfLat, 1e-4f) },
            float4{ col.x, col.y, col.z, alpha },
            float4{ inner, ellipse ? 1.0f : 0.0f, knee, (float) chevrons } };
}

void TtpRenderer::addDeckDecal(float s, float lat, float halfS, float halfLat,
        const float3& linCol, float alpha, float inner, float kneeAlpha, bool ellipse,
        std::vector<DeckDecal>* out) {
    std::vector<DeckDecal>& dst = out ? *out : mDeckDecals;
    if ((int) dst.size() >= kMaxDeckDecals) return;
    dst.push_back(makeStamp(s, lat, halfS, halfLat, linCol, alpha, inner, kneeAlpha,
            ellipse, /*chevrons=*/0));
}

// The deck's fixed furniture, as stamps: the item-box contact shadows and the
// oil slicks, both DISCS. These used to be separate meshes floating 0.004 to
// 0.014 above the road; shading them into it removes the lift and the meshes
// both. Each keeps the profile its mesh baked into vertex alpha, so nothing
// about the look is re-derived here.
// Which side of a biome's own slick its tipped pot lies on: the outer one,
// so the pot stands clear of the line and the chase camera sees the splat
// past it. +1 is +lat. The splat's poured lobe and the pot both read it.
static float slickPotSide(float lat) {
    return lat >= 0 ? 1.0f : -1.0f;
}

void TtpRenderer::buildStaticDeckDecals(const TrackBin& tb) {
    mStaticDeckDecals.clear();
    const auto pushDisc = [&](float s, float lat, float r,
            const float3& col, float alpha, float inner, float knee) {
        if ((int) mStaticDeckDecals.size() >= kMaxStaticDeckDecals) return;
        mStaticDeckDecals.push_back(makeStamp(s, lat, r, r, col, alpha, inner, knee,
                /*ellipse=*/true, /*chevrons=*/0));
    };

    // Item-box contact shadows: 1 -> 0.82 at 0.55r. FIRST, one per box in box
    // order — a grab and a respawn in render() rewrite entry i's alpha in
    // place, so box i must stay decal i.
    const float3 BOXSH = srgbToLinear(0x1c1a18);
    for (const TrackBin::Box& b : tb.boxes) {
        pushDisc(b.s, b.lat, kBoxHeight, BOXSH, kBlobShadowAlpha, 0.55f, 0.82f);
    }

    // The patches and the pads are deck PAINT now — see buildDeckPaint.

    // Oil slicks, opaque flat paint, picked in the gallery to read from the
    // chase camera (players saw them too late): on the beach a water puddle,
    // the sea's own blue inside a dark rim; on snow the glacial ice at full
    // strength; everywhere else the near-black film at full strength. The beach
    // puddle is two discs, the fill composited over the rim (a decal mix
    // replaces what is under it).
    //
    // A biome's own slick (Theme::slick) is a SPLAT of overlapping discs
    // instead, one lobe poured from the tipped pot at its outer side
    // (buildSlickPots): one flat colour with two flung drops. The bodies go
    // in first and the lobes and drops after them as the list's TAIL
    // (mSlickTrim), which takes only the profile slots a chunk's moving
    // decals leave (foldToChunk): a boost aura or an item's shadow by a
    // slick keeps its slot, and the splat loses its edge first.
    mSlickTrim = 0;
    const ttp::rt::SlickSpec& sl = tb.slick;
    if (sl.kind != ttp::rt::SLICK_OIL) {
        const auto blob = [&](float s, float lat, float hs, float hl, uint32_t hex) {
            if ((int) mStaticDeckDecals.size() >= kMaxStaticDeckDecals) return;
            mStaticDeckDecals.push_back(makeStamp(s, lat, hs, hl, srgbToLinear(hex),
                    1.0f, 0.96f, 1.0f, /*ellipse=*/true, /*chevrons=*/0));
        };
        // The body covers the sim's whole hit circle (radius r), so no part
        // of the hazard is bare deck; the lobes and drops shape the edge
        // outside it.
        for (const TrackBin::Oil& o : tb.oils) blob(o.s, o.lat, o.radius, o.radius, sl.fill);
        const size_t bodies = mStaticDeckDecals.size();
        constexpr float DEG = (float) M_PI / 180.0f;
        for (size_t k = 0; k < tb.oils.size(); k++) {
            const TrackBin::Oil& o = tb.oils[k];
            const float r = o.radius;
            const float turn = (float) k * 37.0f * DEG;    // no two splats alike
            const float pour = slickPotSide(o.lat) * 90 * DEG;  // toward the pot
            // (s, lat) at `d` radii along angle `a` (0: downstream, 90: +lat).
            const auto at = [&](float a, float d, float& ds, float& dl) {
                ds = o.s + std::cos(a) * d * r;
                dl = o.lat + std::sin(a) * d * r;
            };
            float ds, dl;
            at(pour, 0.85f, ds, dl); blob(ds, dl, 0.30f * r, 0.40f * r, sl.fill);
            at(pour + 125 * DEG + turn, 0.80f, ds, dl); blob(ds, dl, 0.36f * r, 0.36f * r, sl.fill);
            at(pour - 110 * DEG + turn, 0.78f, ds, dl); blob(ds, dl, 0.38f * r, 0.32f * r, sl.fill);
            at(pour + 175 * DEG + turn, 1.35f, ds, dl); blob(ds, dl, 0.11f * r, 0.11f * r, sl.fill);
            at(pour - 45 * DEG + turn, 1.30f, ds, dl); blob(ds, dl, 0.08f * r, 0.08f * r, sl.fill);
        }
        mSlickTrim = mStaticDeckDecals.size() - bodies;
    } else if (tb.hasWater) {
        const float3 water = srgbToLinear(tb.waterDeep);
        for (const TrackBin::Oil& o : tb.oils) {
            pushDisc(o.s, o.lat, o.radius, water * 0.22f, 1.0f, 0.96f, 1.0f);
            pushDisc(o.s, o.lat, o.radius * 0.8f, water, 1.0f, 0.96f, 1.0f);
        }
    } else {
        const float3 slick = srgbToLinear(tb.hasIce ? tb.iceSheet : 0x161425);
        for (const TrackBin::Oil& o : tb.oils) {
            pushDisc(o.s, o.lat, o.radius, slick, 1.0f, 0.96f, 1.0f);
        }
    }
}

// Which of `src` reaches the chunk centred on `mid`, folded into that chunk's
// own frame. ONE copy of the lap wrap for both deck channels: the arclength is
// PERIODIC, so an entry is in range if its footprint reaches this span measured
// the short way round, and folding x here is what lets the shader take the wrap
// out of its per-entry test (a subtract and a compare). Fills up to `cap` in
// list order and returns how many landed — an overflowing chunk keeps the HEAD
// of the list, which is why each caller orders its list by priority. The
// entries in [trimFrom, trimTo) are the exception: they take only the slots
// every other entry reaching the chunk leaves, and keep their place in the
// order (the compositing order) when they land.
int TtpRenderer::foldToChunk(const std::vector<DeckDecal>& src, float mid,
        float halfSpan, float L, DeckDecal* out, int cap, size_t trimFrom, size_t trimTo) {
    const auto reach = [&](const DeckDecal& d, float& ds) {
        ds = d.rect.x - mid;
        if (L > 0.0f) ds -= L * std::floor(ds / L + 0.5f);
        return std::fabs(ds) <= halfSpan + d.rect.z;
    };
    float ds;
    int spare = cap;
    if (trimTo > trimFrom) {
        for (size_t i = 0; i < src.size() && spare > 0; i++) {
            if ((i < trimFrom || i >= trimTo) && reach(src[i], ds)) spare--;
        }
    }
    int n = 0;
    for (size_t i = 0; i < src.size() && n < cap; i++) {
        if (!reach(src[i], ds)) continue;
        if (i >= trimFrom && i < trimTo) {
            if (spare == 0) continue;
            spare--;
        }
        out[n] = src[i];
        out[n].rect.x = ds;
        n++;
    }
    return n;
}

// THE DECK'S OWN PAINT: the asphalt patches (ttp/wear.h) and the boost pads,
// onto the chunks that carry them. Answers the pads' entries, from which the
// rubber layer builds its masks (buildSkidPadMasks).
//
// WHY THESE ARE NOT DECALS. The decal loop runs AFTER the rubber tap, which is
// right for everything laid ON the deck — a contact shadow, a boost aura or an
// oil film composites over laid rubber the way it would over asphalt. A repair
// IS the deck, so rubber has to run across it: as opaque decals the repairs
// blanked the ink under their own footprint and left clean holes punched in
// the racing line. The deck's lane dashes already behaved correctly for free,
// being vertex colour on the road mesh — this channel is what puts the paint
// on that same side of the ink. A boost pad is deck too, but it is a marker
// the player drives at, so the rubber layer lays no ink on it at all
// (mSkidPadMasks): its trail ends at the rim, a repair's runs across.
//
// The entry layout is EXACTLY the decal layout (rect, colour, shape), which is
// what lets vroad paint both channels through one shared function: a pad must
// not look different for having changed sides.
//
// Written STRAIGHT TO THE CHUNK INSTANCES rather than into a list: none of this
// moves, and each chunk keeps only its own, so it is off every per-frame path
// (uploadDeckDecals re-packs its list every frame).
std::vector<TtpRenderer::DeckDecal> TtpRenderer::buildDeckPaint(const TrackBin& tb,
        const ttp::rt::WearPlan& wear) {
    // A patch is the deck's own asphalt shifted a shade. The shade scales in
    // sRGB space, not linear, on purpose: the authored 0.86/1.10 are PERCEPTUAL
    // steps (a linear scale of the same factor darkens visibly harder), and the
    // patch look was approved with exactly these values.
    const auto shadeHex = [](uint32_t hex, float k) -> uint32_t {
        const auto m = [&](uint32_t c) {
            return (uint32_t) std::min(255.0f, std::round((float) c * k));
        };
        return (m((hex >> 16) & 255) << 16) | (m((hex >> 8) & 255) << 8) | m(hex & 255);
    };

    // The track-wide list. PADS FIRST, repairs after — order here is SELECTION
    // PRIORITY, because a chunk that overflows kMaxChunkPaint keeps the head of
    // the list: decoration falls off the end, never a boost pad, which is a
    // marker the player drives at. Compositing order does not compete for the
    // slot, because the two can never overlap in the first place — the planner
    // keeps a patch 4u of ARCLENGTH clear of a pad (wear.cc, asserted by
    // wear_check), which is wider than their half-lengths put together, since a
    // repair under a pad reads as a broken pad.
    std::vector<DeckDecal> paint;
    const auto add = [&](float s, float lat, float halfS, float halfLat,
            const float3& col, float inner, bool ellipse, int chevrons) {
        paint.push_back(makeStamp(s, lat, halfS, halfLat, col, /*alpha=*/1.0f,
                inner, /*knee=*/1.0f, ellipse, chevrons));
    };
    // Boost pads. The disc's flat fill and hard edge are its profile; the cream
    // chevrons ride the shader's segment distance instead of the stroked
    // geometry they used to be.
    const ttp::rt::BoostShades boost = ttp::rt::boost_shades(tb.boostCol);
    for (const TrackBin::Pad& pad : tb.pads) {
        if (pad.kind == 1) {
            // 5 across x 2 along, not one chevron stretched over the full lane.
            // Three columns over a five-metre lane made each mark two and a half
            // times wider than it was deep, so the pair read as two flat waves
            // rather than as chevron paint; five brings it to 1.4.
            add(pad.s, pad.lat, pad.p0, pad.p1, srgbToLinear(boost.strip),
                    0.99f, /*ellipse=*/false, /*chevrons=*/52);
        } else {
            // FLAT PAINT, NOT A GLOW. The mesh drew a radial gradient (light core,
            // base at 0.7, dark rim) and reproducing that as a soft profile came
            // out as an emissive saucer — which is the exact read this tree
            // already rejected once: a marker on the road grounds itself with a
            // flat fill and a hard edge, not a gradient. So the disc is solid to
            // 0.9 and then falls off over a tenth of its radius, which is an
            // antialiased edge rather than a feather.
            add(pad.s, pad.lat, pad.p0, pad.p0, srgbToLinear(boost.base),
                    0.97f, /*ellipse=*/true, /*chevrons=*/13);
        }
    }
    const std::vector<DeckDecal> pads = paint;
    // The repairs (ttp/wear.h): the deck's own asphalt shifted a shade.
    for (const ttp::rt::WearMark& w : wear.marks) {
        add(w.s, w.lat, w.halfS, w.halfLat, srgbToLinear(shadeHex(tb.pal[0], w.shade)),
                0.96f, /*ellipse=*/false, /*chevrons=*/0);
    }

    // tb, not mTrack: buildStatic only adopts the bin at the very end, so
    // during the build mTrack is still the track this one replaces.
    const float L = tb.length;
    // The BOX in front of the loop is the union of the per-entry reject
    // windows (uploadDeckDecals builds the profile list's the same way): a
    // fragment outside it would have rejected every entry, so the box is exact.
    const auto writeTo = [&](MaterialInstance* mi, float mid, float halfSpan) {
        DeckDecal sel[kMaxChunkPaint];
        const int n = foldToChunk(paint, mid, halfSpan, L, sel, kMaxChunkPaint);
        float4 box{ 1e9f, -1e9f, 1e9f, -1e9f };
        if (n > 0) {
            float4 rect[kMaxChunkPaint], col[kMaxChunkPaint], shape[kMaxChunkPaint];
            for (int i = 0; i < n; i++) {
                rect[i] = sel[i].rect; shape[i] = sel[i].shape;
                col[i] = { encodeSrgb(sel[i].color.xyz), sel[i].color.w };   // display space
                const float4& r = sel[i].rect;
                box.x = std::min(box.x, r.x - r.z);
                box.y = std::max(box.y, r.x + r.z);
                box.z = std::min(box.z, r.y - r.w);
                box.w = std::max(box.w, r.y + r.w);
            }
            mi->setParameter("paintRect", rect, (size_t) n);
            mi->setParameter("paintColor", col, (size_t) n);
            mi->setParameter("paintShape", shape, (size_t) n);
        }
        mi->setParameter("paintBounds", box);
        mi->setParameter("paintCount", n);
        return n;
    };
    for (RoadChunk& ch : mRoadChunks) {
        ch.paintN = writeTo(ch.mi, (ch.sMin + ch.sMax) * 0.5f, (ch.sMax - ch.sMin) * 0.5f);
    }
    // The whole-lap fallback instance, when the chunk pass produced nothing.
    if (mRoadChunks.empty() && mRoadInst) {
        mRoadInstPaintN = writeTo(mRoadInst, 0.0f, L > 0.0f ? L : 1.0e9f);
    }
    return pads;
}

void TtpRenderer::uploadDeckDecals() {
    // Statics FIRST: the array is composited in order, so an aura or a prop's
    // blob lands over the box shadow or slick it is crossing, which is the
    // order the separate meshes used to get from their render priorities. The
    // car shadows are not in this array: vroad taps their layer before the
    // whole list, so they sit under the statics too.
    //
    // A static at zero alpha (a collected box's shadow, until the respawn)
    // stays OUT: it draws nothing, yet every fragment inside its window would
    // still evaluate it, and a collected box's stamp lies exactly where the
    // grabbing player's camera is about to drive. On the Android box at 1080
    // that pass over it cost a frame on every pickup.
    size_t trimFrom = 0, trimTo = 0;   // the slick's lobes, as mDeckDecals holds them
    if (!mStaticDeckDecals.empty() && !(mDecalDebug & kDebugNoDecalStatics)) {
        size_t live = 0;
        for (const DeckDecal& d : mStaticDeckDecals) live += d.color.w > 0.0f;
        mDeckDecals.insert(mDeckDecals.begin(), live, DeckDecal{});
        size_t k = 0;
        for (const DeckDecal& d : mStaticDeckDecals) {
            if (d.color.w > 0.0f) mDeckDecals[k++] = d;
        }
        // The trim is the static list's tail and never goes dark, so it is
        // the tail of what was copied.
        trimTo = live;
        trimFrom = live - std::min(live, mSlickTrim);
    }
    const float L = mTrack ? mTrack->length : 0.0f;

    // PER CHUNK, not per road. A fragment only ever needs the decals near its own
    // arclength, and the road is already split into ~35u chunks for culling, so
    // handing each chunk its own short list is what keeps the loop off the 99% of
    // the deck that has nothing on it. The statics never move, and the dynamics
    // (auras, item blobs) cross 1–2 chunks — so each chunk's folded list is
    // compared to what it was last handed, and an unchanged chunk (which in a
    // steady frame is every chunk) writes no uniforms at all.
    //
    // The BOX in front of the loop is the union of the reject windows the loop
    // actually tests — r.zw per stamp — so a fragment it rejects had nothing
    // to draw. Build it from anything the fold DROPPED and it clips a stamp
    // that is not there; build it from the wrong bound and it clips one that
    // is.
    const auto uploadTo = [&](MaterialInstance* mi, float mid, float halfSpan,
            std::vector<DeckDecal>& lastProf) {
        DeckDecal prof[kMaxProfileDeckDecals];
        const int profCap = (mDecalDebug & kDebugDecalCapsHalf)
                ? kMaxProfileDeckDecals / 2 : kMaxProfileDeckDecals;
        const int np = foldToChunk(mDeckDecals, mid, halfSpan, L, prof, profCap,
                trimFrom, trimTo);
        const bool profSame = (size_t) np == lastProf.size()
                && (np == 0 || std::memcmp(prof, lastProf.data(),
                        np * sizeof(DeckDecal)) == 0);
        if (profSame) return;
        lastProf.assign(prof, prof + np);

        float4 pBounds{ 1e9f, -1e9f, 1e9f, -1e9f };
        if (np > 0) {
            float4 rect[kMaxProfileDeckDecals], col[kMaxProfileDeckDecals],
                    shape[kMaxProfileDeckDecals];
            for (int i = 0; i < np; i++) {
                rect[i] = prof[i].rect; shape[i] = prof[i].shape;
                col[i] = { encodeSrgb(prof[i].color.xyz), prof[i].color.w };   // display space
                const float4& r = prof[i].rect;
                pBounds.x = std::min(pBounds.x, r.x - r.z);
                pBounds.y = std::max(pBounds.y, r.x + r.z);
                pBounds.z = std::min(pBounds.z, r.y - r.w);
                pBounds.w = std::max(pBounds.w, r.y + r.w);
            }
            mi->setParameter("profRect", rect, (size_t) np);
            mi->setParameter("profColor", col, (size_t) np);
            mi->setParameter("profShape", shape, (size_t) np);
            mi->setParameter("profBounds", pBounds);
        }
        mi->setParameter("profCount", np);
    };
    if (!mRoadChunks.empty()) {
        for (RoadChunk& ch : mRoadChunks) {
            uploadTo(ch.mi, (ch.sMin + ch.sMax) * 0.5f, (ch.sMax - ch.sMin) * 0.5f,
                    ch.lastProf);
        }
    } else if (mRoadInst) {
        // Degenerate: the deck material exists but the chunk pass produced
        // nothing. One "chunk" spanning the whole lap keeps the decals drawing
        // (its wrap constants are set at build, like the chunks').
        uploadTo(mRoadInst, 0.0f, L > 0.0f ? L : 1.0e9f, mRoadInstLastProf);
    }
    applyRoadDebug();   // no-op unless a caller asked for an ablation
    // The list is this frame's alone: the next one gathers its own. Kept, it
    // grew by the statics every frame, held the first frames' boost auras and
    // prop blobs on the road for the rest of the race (teal discs with no car
    // on them) and, once over kMaxDeckDecals, took no new dynamic stamp.
    mDeckDecals.clear();
}

// The structures' instance of the static-receiver material: their colour is
// the vertex's, so the albedo is white (their uvs are zero). Made on
// first ask because the structures are built before the ground; the bake binds
// its visibility map afterwards.
MaterialInstance* TtpRenderer::staticInstance() {
    if (!mStaticInst && mGroundMaterial) {
        Texture* w = whiteTexture();
        if (!w) return nullptr;
        mStaticInst = sceneInstance(mGroundMaterial);
        mStaticInst->setParameter("albedo", w, TextureSampler(
                TextureSampler::MinFilter::NEAREST, TextureSampler::MagFilter::NEAREST));
        bindVisMap(mStaticInst, nullptr);
    }
    return mStaticInst;
}

// The bake passes' five shadow parameters (ttp_sunvis.inc), by name.
void TtpRenderer::bindShadowMap(MaterialInstance* mi, const SunEsm& esm) {
    TextureSampler smp(TextureSampler::MinFilter::LINEAR, TextureSampler::MagFilter::LINEAR);
    smp.setWrapModeS(TextureSampler::WrapMode::CLAMP_TO_EDGE);
    smp.setWrapModeT(TextureSampler::WrapMode::CLAMP_TO_EDGE);
    mi->setParameter("shadowMap", esm.map, smp);
    mi->setParameter("shadowFromWorld", mShadowFromWorld);
    // Sampling step for the slope-scaled bias (three refits the same guard to
    // its texel size).
    mi->setParameter("shadowTexel", esm.texel);
    mi->setParameter("shadowK", kShadowEsmK);
    mi->setParameter("shadowDepthScale", esm.depthScale);
}

// The DECK's baked sun-visibility map (vroadvis.mat), in TRACK space. White
// with a 0 lat span = fully lit, for a track that baked no map.
//
// The sampler is CLAMP on BOTH axes, and clamping v is what carries the kerbs:
// an off-deck fragment's OFF_DECK_LAT lands on the outermost deck column and
// inherits its shadow. u clamps rather than repeats because the map covers the
// lap exactly once and a wrap would fold the finish line's shadow onto the
// start line's.
void TtpRenderer::bindRoadVisMap(MaterialInstance* mi) {
    if (!mi) return;
    Texture* tex = mRoadVisMap ? mRoadVisMap : whiteTexture();
    if (!tex) return;
    // Level 0 only, on purpose: a mip chain on this 4k-wide map, sampled
    // trilinear, measured a null on the Android box (2026-10-14, 4P 720
    // pretzel, three interleaved pairs) and softens the far shadow.
    TextureSampler smp(TextureSampler::MinFilter::LINEAR,
            TextureSampler::MagFilter::LINEAR);
    smp.setWrapModeS(TextureSampler::WrapMode::CLAMP_TO_EDGE);
    smp.setWrapModeT(TextureSampler::WrapMode::CLAMP_TO_EDGE);
    mi->setParameter("sunVis", tex, smp);
    mi->setParameter("invSunVisLatSpan", roadVisLatSpan());
}

// A static receiver's baked sun-visibility map (vvis.mat) — its uv is
// shadowFromWorld's own output, so the matrix rides along with the texture.
// Null binds white = fully lit: a track that baked no map, or the ablation arm.
void TtpRenderer::bindVisMap(MaterialInstance* mi, Texture* map) {
    if (!mi) return;
    Texture* tex = map ? map : whiteTexture();
    if (!tex) return;
    TextureSampler smp(TextureSampler::MinFilter::LINEAR,
            TextureSampler::MagFilter::LINEAR);
    smp.setWrapModeS(TextureSampler::WrapMode::CLAMP_TO_EDGE);
    smp.setWrapModeT(TextureSampler::WrapMode::CLAMP_TO_EDGE);
    mi->setParameter("visMap", tex, smp);
    mi->setParameter("shadowFromWorld", mShadowFromWorld);
}

// Oil slicks + warning cones. The slick is a deck stamp (its look is in
// buildStaticDeckDecals); the cones ring it exactly like _buildHazards (n on
// radius×1.05, half-step offset, clamped inside the kerb). (Authored poles are
// concrete posts — see buildStructures.)
//
// The slick itself is a road-shader stamp (buildStaticDeckDecals); this builds
// its 3D markers only.
void TtpRenderer::buildOils(const TrackBin& tb) {
    if (tb.oils.empty()) return;
    // Cones: hazard rings, one instanced pool.
    struct ConeSpot { float s, lat; };
    std::vector<ConeSpot> spots;
    const float coneEdge = tb.roadWidth / 2 - 0.35f;
    for (const TrackBin::Oil& o : tb.oils) {
        const uint32_t n = o.cones ? o.cones : 4;
        const float ring = o.radius * 1.05f;
        for (uint32_t i = 0; i < n; i++) {
            const float a = (i + 0.5f) * (2.0f * (float) M_PI / n);
            const float lat = o.lat + std::sin(a) * ring;
            spots.push_back({ o.s + std::cos(a) * ring,
                    std::max(-coneEdge, std::min(coneEdge, lat)) });
        }
    }
    if (!spots.empty() && tb.hasWater) {
        // Beach: the slick's markers are folding "wet floor" signs, not cones —
        // two safety-yellow panels hinged at a ridge and splayed at the base,
        // and on each outward face the "slippery road" pictogram every driver
        // already knows (MUTCD W8-5): a car head-on over two snaking skid
        // tracks, in black on the safety yellow.
        constexpr float WETSIGN_H = 0.58f;
        constexpr float RIDGE = 1.0f, SPLAY = 0.30f;      // proto: ridge y, foot half-splay
        const float S = WETSIGN_H / RIDGE;                 // scaled to the marker height
        const float L = std::sqrt(RIDGE * RIDGE + SPLAY * SPLAY);
        const float Wp = L * 0.66f, topHW = Wp * 0.33f, botHW = Wp * 0.50f;
        constexpr float TD = 0.05f;
        constexpr float TAU = 2.0f * (float) M_PI;
        // ---- the shell ------------------------------------------------------
        // A MOULDED panel, not a cut card: rounded corners, and a shallow
        // chamfer running the whole way round the face. The chamfer is what
        // sells it — the face is flat, so under a single key light it can only
        // ever be one shade; a band angled out of that plane is the only thing
        // on the panel that catches the light differently.
        constexpr float R_TOP = 0.10f, R_BOT = 0.06f;   // corner radii, in panel units
        constexpr float BEV = 0.024f, BEVD = 0.012f;    // chamfer: wide and shallow
        constexpr int ARC = 4, NPT = 4 * (ARC + 1);     // outline: 4 rounded corners
        constexpr float FACE_W = TD / 2, LIP_W = FACE_W - BEVD, BACK_W = -TD / 2;
        // Hinge barrel over the ridge, wide enough to swallow both panel tops —
        // the detail that reads "one folding sign" rather than "two boards".
        constexpr float HINGE_R = 0.042f, HINGE_HW = 0.150f;
        constexpr int HINGE_SEG = 8;
        constexpr uint32_t PANEL_FACE = 0xf6c400, PANEL_BEV = 0xefb70e,
                           PANEL_WALL = 0xd9a300;
        struct Pt { float u, v; };
        // ---- the pictogram --------------------------------------------------
        // In panel units (u across, v up the panel, origin at its centre), laid
        // on planes a hair proud of the face: ink first, then the cut-outs a
        // hair proud of THAT, so the depth test alone stacks them. The cut-outs
        // are painted in PANEL_FACE — being the face's own yellow is the whole
        // trick, so they must never drift apart.
        constexpr uint32_t INK = 0x141414;
        constexpr float Z = FACE_W + 0.004f, ZCUT = FACE_W + 0.007f;
        // The car, head-on, sized off the PANEL WIDTH — all the room there is.
        // Wide and low (~6:5 including tyres); a squarer silhouette reads as a
        // tower. What makes it a CAR at size is the two cut-outs, the
        // windscreen and the headlamps: without them it is a black blob
        // whatever the outline does. The whole symbol sits a touch low so its
        // top and bottom margins LOOK equal — the panel leans away at the top,
        // where an equal margin subtends less.
        constexpr float CAR_Y = 0.135f;                     // car centre up the panel
        constexpr float TYRE_V = -0.18f, SILL = -0.105f, SHOULDER = 0.04f, ROOF = 0.18f;
        constexpr float ROOF_HW = 0.122f, SHLD_HW = 0.215f; // cabin, flaring down to the body
        constexpr float BODY_LO = 0.205f;                   // body tucks in a touch at the bumper
        constexpr float TYRE_LO = 0.100f, TYRE_HI = 0.185f; // wheel tabs, yellow showing between
        constexpr float SCR_HI = 0.152f, SCR_LO = 0.058f;   // windscreen, inset in the cabin
        constexpr float SCR_HW_HI = 0.108f, SCR_HW_LO = 0.168f;
        constexpr float LAMP_U = 0.140f, LAMP_V = -0.036f, LAMP_R = 0.042f;
        // The tracks: no longer than the car is tall — this is a car with skid
        // marks, not skid marks with a car on top. Only the SPLAY is mirrored;
        // the wobble is common to both, because these are one car's two tyres
        // and they swing left and right together. Mirroring the wobble too made
        // the pair pinch and splay like a bowtie, which no skid does.
        constexpr float TRACK_V0 = -0.01f, TRACK_V1 = -0.35f;
        constexpr float TRACK_U0 = 0.085f, TRACK_U1 = 0.185f;
        constexpr float SPLAY_EXP = 1.25f;                  // fans late: close under the car
        constexpr float WOB = 0.058f, WAVES = 1.45f;
        constexpr float WOB_FADE = 0.72f;                   // straight run-out at the tail
        // One width end to end. A taper into a flared foot was tried and read
        // as a paint drip rather than a tyre print — and it is the stroke that
        // caps the wobble, since the ribbon folds on the inside of its own
        // bends once the turn radius (~1/(WOB·WAVES²)) drops under the
        // half-stroke. Even and thin buys the wobble its room.
        constexpr float STROKE = 0.020f;
        mSignMeshes.resize(spots.size());
        mConeStates.resize(spots.size());
        auto& tcm = mEngine->getTransformManager();
        for (size_t i = 0; i < spots.size(); i++) {
            Mesh& m = mSignMeshes[i];
            const auto panel = [&](int sd) {
                // Panel frame: foot → ridge is "up", the sign's width is x.
                const float3 up = normalize(float3{ 0, RIDGE, -(float) sd * SPLAY });
                const float3 wide{ (float) sd, 0, 0 };
                const float3 nrm = normalize(cross(wide, up));
                const float3 org{ 0, RIDGE / 2 * S, (float) sd * SPLAY / 2 * S };
                const auto vert = [&](float u, float v, float w) {
                    const float3 p = org + wide * (u * S) + up * (v * S) + nrm * (w * S);
                    return p;
                };
                const float hl = L / 2;
                const auto face = [&](const float3& a, const float3& b, const float3& c,
                        const float3& d, uint32_t hex) {
                    const uint32_t col = packAlbedo(srgbToLinear(hex), 1.0f);
                    const uint32_t base = (uint32_t) m.verts.size();
                    for (const float3& p : { a, b, c, d }) m.verts.push_back({ p.x, p.y, p.z, col });
                    m.idx.insert(m.idx.end(), { base, base + 2, base + 1,
                                                base + 1, base + 2, base + 3 });
                };
                const auto tri3 = [&](const float3& a, const float3& b, const float3& c,
                        uint32_t hex) {
                    const uint32_t col = packAlbedo(srgbToLinear(hex), 1.0f);
                    const uint32_t base = (uint32_t) m.verts.size();
                    for (const float3& p : { a, b, c }) m.verts.push_back({ p.x, p.y, p.z, col });
                    m.idx.insert(m.idx.end(), { base, base + 1, base + 2 });
                };
                // Rounded-trapezoid outline, CCW in (u, v) seen from the face.
                const auto rounded = [](float tw, float bw, float h, float rT, float rB, Pt* out) {
                    const Pt cor[4] = { { -tw, h }, { -bw, -h }, { bw, -h }, { tw, h } };
                    const float rad[4] = { rT, rB, rB, rT };
                    int n = 0;
                    for (int c = 0; c < 4; c++) {
                        const Pt prev = cor[(c + 3) & 3], at = cor[c], next = cor[(c + 1) & 3];
                        float au = prev.u - at.u, av = prev.v - at.v;
                        float bu = next.u - at.u, bv = next.v - at.v;
                        const float la = std::sqrt(au * au + av * av);
                        const float lb = std::sqrt(bu * bu + bv * bv);
                        au /= la; av /= la; bu /= lb; bv /= lb;
                        const float dotv = std::max(-1.0f, std::min(1.0f, au * bu + av * bv));
                        const float half = std::acos(dotv) / 2;         // half the interior angle
                        const float r = rad[c];
                        const float back = r / std::tan(half);          // tangent point set-back
                        float xu = au + bu, xv = av + bv;               // inward bisector
                        const float lx = std::sqrt(xu * xu + xv * xv);
                        xu /= lx; xv /= lx;
                        const float hub = r / std::sin(half);           // corner → arc centre
                        const float cu = at.u + xu * hub, cv = at.v + xv * hub;
                        const float a0 = std::atan2(at.v + av * back - cv, at.u + au * back - cu);
                        float a1 = std::atan2(at.v + bv * back - cv, at.u + bu * back - cu);
                        while (a1 - a0 > (float) M_PI) a1 -= TAU;   // sweep the short way
                        while (a1 - a0 < -(float) M_PI) a1 += TAU;
                        for (int k = 0; k <= ARC; k++) {
                            const float a = a0 + (a1 - a0) * k / ARC;
                            out[n++] = { cu + std::cos(a) * r, cv + std::sin(a) * r };
                        }
                    }
                };
                // The face outline is the shell's, inset by the chamfer width.
                // Offsetting the SLANTED sides needs the true perpendicular
                // step, not a plain shave off the half-width.
                const float slope = (botHW - topHW) / (-2 * hl);
                const float perp = BEV * std::sqrt(1 + slope * slope);
                Pt shell[NPT], flat[NPT];
                rounded(topHW, botHW, hl, R_TOP, R_BOT, shell);
                rounded(topHW - slope * BEV - perp, botHW + slope * BEV - perp, hl - BEV,
                        R_TOP - BEV, R_BOT - BEV, flat);
                // Ring between two loops; the first must be the nearer one, which
                // is what puts the winding the right way out.
                const auto ring = [&](const Pt* A, float za, const Pt* B, float zb, uint32_t hex) {
                    for (int k = 0; k < NPT; k++) {
                        const int k2 = (k + 1) % NPT;
                        face(vert(A[k].u, A[k].v, za), vert(A[k2].u, A[k2].v, za),
                             vert(B[k].u, B[k].v, zb), vert(B[k2].u, B[k2].v, zb), hex);
                    }
                };
                const auto fanFill = [&](const Pt* P, float z, uint32_t hex, bool outward) {
                    for (int k = 1; k + 1 < NPT; k++) {
                        const float3 a = vert(P[0].u, P[0].v, z);
                        const float3 b = vert(P[k].u, P[k].v, z);
                        const float3 c = vert(P[k + 1].u, P[k + 1].v, z);
                        if (outward) tri3(a, b, c, hex); else tri3(a, c, b, hex);
                    }
                };
                fanFill(flat, FACE_W, PANEL_FACE, true);        // the printed face
                ring(flat, FACE_W, shell, LIP_W, PANEL_BEV);    // chamfer
                ring(shell, LIP_W, shell, BACK_W, PANEL_WALL);  // side wall
                fanFill(shell, BACK_W, PANEL_WALL, false);      // inside of the A
                const auto band = [&](float vT, float hwT, float vB, float hwB,
                        float z, uint32_t hex) {
                    face(vert(-hwT, CAR_Y + vT, z), vert(hwT, CAR_Y + vT, z),
                         vert(-hwB, CAR_Y + vB, z), vert(hwB, CAR_Y + vB, z), hex);
                };
                band(ROOF, ROOF_HW, SHOULDER, SHLD_HW, Z, INK);  // cabin, flaring outward
                band(SHOULDER, SHLD_HW, SILL, BODY_LO, Z, INK);  // body + grille
                for (const float sd2 : { -1.0f, 1.0f }) {        // wheel tabs under the sill
                    const float a = sd2 < 0 ? -TYRE_HI : TYRE_LO;
                    const float b = sd2 < 0 ? -TYRE_LO : TYRE_HI;
                    face(vert(a, CAR_Y + SILL, Z), vert(b, CAR_Y + SILL, Z),
                         vert(a, CAR_Y + TYRE_V, Z), vert(b, CAR_Y + TYRE_V, Z), INK);
                }
                band(SCR_HI, SCR_HW_HI, SCR_LO, SCR_HW_LO, ZCUT, PANEL_FACE); // windscreen
                const auto lamp = [&](float cu) {
                    constexpr int SEG = 12;
                    const uint32_t col = packAlbedo(srgbToLinear(PANEL_FACE), 1.0f);
                    const uint32_t base = (uint32_t) m.verts.size();
                    const float3 c0 = vert(cu, CAR_Y + LAMP_V, ZCUT);
                    m.verts.push_back({ c0.x, c0.y, c0.z, col });
                    for (int j = 0; j <= SEG; j++) {
                        const float a = (float) j / SEG * TAU;
                        const float3 p = vert(cu + std::cos(a) * LAMP_R,
                                CAR_Y + LAMP_V + std::sin(a) * LAMP_R, ZCUT);
                        m.verts.push_back({ p.x, p.y, p.z, col });
                    }
                    for (uint32_t j = 0; j < SEG; j++) {
                        m.idx.insert(m.idx.end(), { base, base + 1 + j, base + 2 + j });
                    }
                };
                lamp(-LAMP_U);
                lamp(LAMP_U);
                // Each track is swept PERPENDICULAR to its own path, so the
                // stroke keeps its weight through the curves instead of
                // squashing wherever the path runs diagonally.
                const auto skid = [&](float sd2) {
                    constexpr int SEG = 26;
                    constexpr float DV = TRACK_V1 - TRACK_V0;   // v is linear in t
                    constexpr float TAIL = 1.0f - WOB_FADE;
                    float pu = 0, pv = 0, pnu = 0, pnv = 0;
                    for (int j = 0; j <= SEG; j++) {
                        const float t = (float) j / SEG;
                        const float ph = t * WAVES * TAU;
                        const float fan = std::pow(t, SPLAY_EXP);
                        const float ease = t < WOB_FADE ? 1.0f : (1.0f - t) / TAIL;
                        const float dease = t < WOB_FADE ? 0.0f : -1.0f / TAIL;
                        const float wob = WOB * ease * std::sin(ph);
                        const float u = sd2 * (TRACK_U0 + (TRACK_U1 - TRACK_U0) * fan) + wob;
                        const float v = TRACK_V0 + DV * t;
                        const float dfan = t > 0 ? SPLAY_EXP * std::pow(t, SPLAY_EXP - 1) : 0.0f;
                        const float du = sd2 * (TRACK_U1 - TRACK_U0) * dfan
                                + WOB * (dease * std::sin(ph)
                                        + ease * WAVES * TAU * std::cos(ph));
                        const float inv = STROKE / std::sqrt(du * du + DV * DV);
                        const float nu = DV * inv, nv = -du * inv; // |n| = half-stroke, to the left
                        if (j) {
                            face(vert(pu + pnu, pv + pnv, Z), vert(pu - pnu, pv - pnv, Z),
                                 vert(u + nu, v + nv, Z), vert(u - nu, v - nv, Z), INK);
                        }
                        pu = u; pv = v; pnu = nu; pnv = nv;
                    }
                };
                skid(-1.0f);
                skid(1.0f);
            };
            panel(1);
            panel(-1);
            // The hinge, in the SIGN's own frame (x across, y up off the road,
            // z fore-aft) rather than either panel's: it belongs to both. Both
            // panel tops land exactly on (0, RIDGE, 0), so a barrel there
            // swallows the seam.
            {
                const auto barrel = [&](float x, float a) {
                    return float3{ x * S, (RIDGE + std::sin(a) * HINGE_R) * S,
                                   std::cos(a) * HINGE_R * S };
                };
                for (int k = 0; k < HINGE_SEG; k++) {
                    const float a0 = (float) k / HINGE_SEG * TAU;
                    const float a1 = (float) (k + 1) / HINGE_SEG * TAU;
                    const float3 A = barrel(-HINGE_HW, a0), B = barrel(HINGE_HW, a0);
                    const float3 C = barrel(-HINGE_HW, a1), D = barrel(HINGE_HW, a1);
                    const uint32_t col = packAlbedo(srgbToLinear(PANEL_WALL), 1.0f);
                    const uint32_t base = (uint32_t) m.verts.size();
                    for (const float3& p : { A, B, C, D }) {
                        m.verts.push_back({ p.x, p.y, p.z, col });
                    }
                    m.idx.insert(m.idx.end(), { base, base + 1, base + 2,
                                                base + 1, base + 3, base + 2 });
                    // Knuckle ends, so the barrel is a closed solid.
                    for (const float end : { -HINGE_HW, HINGE_HW }) {
                        const float3 hub{ end * S, RIDGE * S, 0 };
                        const float3 p0 = barrel(end, a0), p1 = barrel(end, a1);
                        const uint32_t cb = (uint32_t) m.verts.size();
                        for (const float3& p : { hub, p0, p1 }) {
                            m.verts.push_back({ p.x, p.y, p.z, col });
                        }
                        if (end < 0) m.idx.insert(m.idx.end(), { cb, cb + 1, cb + 2 });
                        else         m.idx.insert(m.idx.end(), { cb, cb + 2, cb + 1 });
                    }
                }
            }
            accumulateNormals(m);
            buildMesh(m);
            const TrackBin::Sample f = tb.frameAt(spots[i].s);
            // Cones are radial, but the A-frame has a front and a back: stand it
            // on the road normal with its faces along the track.
            const mat4f home = f.basis(spots[i].lat);
            mConeStates[i].home = home;
            mConeStates[i].quat = mat3f(home.upperLeft()).toQuaternion();
            mConeStates[i].pos = home[3].xyz;
            mConeStates[i].homeS = spots[i].s;
            mConeStates[i].radius = botHW * S;
            mConeStates[i].loY = 0;
            mConeStates[i].hiY = (RIDGE + HINGE_R) * S; // the barrel is the high point now
            tcm.setTransform(tcm.getInstance(m.entity), home);
        }
    } else if (!spots.empty()) {
        mConeAsset = loadInstancedProp("item-cone.glb", spots.size(), mConeInstances);
        if (mConeAsset) {
            auto& tcm = mEngine->getTransformManager();
            mConeStates.resize(spots.size());
            // Silhouette proxy for the ground clamp: a cone's lowest point under
            // any rotation is on its base rim or at the apex, so those points
            // alone reproduce the JS's sampled-vertex _groundOffset exactly.
            // The kit cone is drawn a quarter over its 0.25 u, so it reads from
            // further back (players saw the slicks too late).
            constexpr float CONE_SCALE = 1.25f;
            float coneR = 0.1f, coneLo = 0.0f, coneHi = 0.3f;
            {
                const filament::Aabb bb = mConeAsset->getBoundingBox();
                if (bb.max.y > bb.min.y) {
                    coneLo = bb.min.y * CONE_SCALE;
                    coneHi = bb.max.y * CONE_SCALE;
                    coneR = std::max(bb.max.x - bb.min.x, bb.max.z - bb.min.z) * 0.5f * CONE_SCALE;
                }
            }
            for (size_t i = 0; i < spots.size(); i++) {
                const TrackBin::Sample f = tb.frameAt(spots[i].s);
                const mat4f home = f.basis(spots[i].lat);
                mConeStates[i].home = home;
                mConeStates[i].quat = mat3f(home.upperLeft()).toQuaternion();
                mConeStates[i].pos = home[3].xyz;
                mConeStates[i].homeS = spots[i].s;
                mConeStates[i].radius = coneR;
                mConeStates[i].loY = coneLo;
                mConeStates[i].hiY = coneHi;
                mConeStates[i].scale = CONE_SCALE;
                tcm.setTransform(tcm.getInstance(mConeInstances[i]->getRoot()),
                        home * mat4f::scaling(CONE_SCALE));
            }
        }
    }
    if (tb.slick.kind != ttp::rt::SLICK_OIL) buildSlickPots(tb, coneEdge);
}

// What a biome's own slick spilled from (Theme::slick): a pot lying on its
// side at the splat's outer edge (slickPotSide), across the lane with its open
// mouth to the splat, so the chase camera sees its label and the splat past
// it: a paint tin, cream with its label and beads in the paint. A marker like
// the cones: a car kicks it, after them in mConeStates, drawn as a built mesh
// like the beach's signs (null entities stand at the cones' indices).
void TtpRenderer::buildSlickPots(const TrackBin& tb, float edge) {
    const ttp::rt::SlickSpec& sl = tb.slick;
    constexpr float R = 0.19f, H = 0.40f;   // radius; length
    constexpr uint32_t TIN = 0xfbf6ec;      // the tin's cream; its label and beads are the paint
    constexpr int SEG = 16;
    constexpr float TAU = 2.0f * (float) M_PI;
    const size_t base = mConeStates.size();
    mConeStates.resize(base + tb.oils.size());
    mSignMeshes.resize(base + tb.oils.size());
    auto& tcm = mEngine->getTransformManager();
    for (size_t k = 0; k < tb.oils.size(); k++) {
        const TrackBin::Oil& o = tb.oils[k];
        Mesh& m = mSignMeshes[base + k];
        // Pot frame: y up, the axis along z at height R, so it lies on the
        // deck; the mouth is +z, turned across the lane below.
        const auto P = [&](float a, float rr, float z) {
            return float3{ std::cos(a) * rr, R + std::sin(a) * rr, z };
        };
        // Normals by hand: the walls are smooth round (house style), the ends flat.
        const auto quad = [&](const float3 (&p)[4], const float3 (&n)[4], uint32_t hex) {
            const uint32_t col = packAlbedo(srgbToLinear(hex), 1.0f);  // p: CCW from outside
            const uint32_t v0 = (uint32_t) m.verts.size();
            for (int q = 0; q < 4; q++) {
                m.verts.push_back({ p[q].x, p[q].y, p[q].z, col });
                m.normals.push_back(n[q]);
            }
            m.idx.insert(m.idx.end(), { v0, v0 + 1, v0 + 2, v0, v0 + 2, v0 + 3 });
        };
        const auto radial = [](float a, float sg) {
            return float3{ std::cos(a) * sg, std::sin(a) * sg, 0 };
        };
        // A band of wall between z0 and z1 (radius r), facing out (or in).
        const auto wall = [&](float z0, float z1, float rr, uint32_t hex, bool out) {
            const float sg = out ? 1.0f : -1.0f;
            for (int j = 0; j < SEG; j++) {
                const float a0 = TAU * j / SEG, a1 = TAU * (j + 1) / SEG;
                const float3 n0 = radial(a0, sg), n1 = radial(a1, sg);
                if (out) quad({ P(a0, rr, z0), P(a1, rr, z0), P(a1, rr, z1), P(a0, rr, z1) },
                              { n0, n1, n1, n0 }, hex);
                else     quad({ P(a0, rr, z0), P(a0, rr, z1), P(a1, rr, z1), P(a1, rr, z0) },
                              { n0, n0, n1, n1 }, hex);
            }
        };
        // A ring between radii r0 < r1 at z, facing +z (or -z); r0 = 0 is a disc.
        const auto ring = [&](float z, float r0, float r1, uint32_t hex, bool plusZ) {
            const float3 n{ 0, 0, plusZ ? 1.0f : -1.0f };
            for (int j = 0; j < SEG; j++) {
                const float a0 = TAU * j / SEG, a1 = TAU * (j + 1) / SEG;
                if (plusZ) quad({ P(a0, r0, z), P(a0, r1, z), P(a1, r1, z), P(a1, r0, z) },
                                { n, n, n, n }, hex);
                else       quad({ P(a0, r0, z), P(a1, r0, z), P(a1, r1, z), P(a0, r1, z) },
                                { n, n, n, n }, hex);
            }
        };
        const float z0 = -H / 2, z1 = H / 2, bead = 0.03f, lip = R * 0.84f;
        ring(z0, 0, R, TIN, false);                               // the base
        wall(z0, z0 + bead, R, sl.fill, true);                       // bead at the base
        wall(z0 + bead, -H * 0.22f, R, TIN, true);
        wall(-H * 0.22f, H * 0.22f, R, sl.fill, true);               // the label
        wall(H * 0.22f, z1 - bead, R, TIN, true);
        wall(z1 - bead, z1, R, sl.fill, true);                       // bead at the mouth
        ring(z1, lip, R, sl.fill, true);                             // the lip
        wall(z1 - 0.05f, z1, lip, sl.fill, false);                   // inside, coated
        ring(z1 - 0.05f, 0, lip, sl.fill, true);                     // what is left in it
        buildMesh(m);
        // The basis's x is -lat, so a mouth facing -side*lat is +side*x: the
        // pot's z turned a quarter about y by side.
        const float side = slickPotSide(o.lat);
        const float lat = std::max(-edge, std::min(edge, o.lat + side * (o.radius * 1.1f + H / 2)));
        const float s = o.s;
        const mat4f home = tb.frameAt(s).basis(lat)
                * mat4f::rotation(side * (float) M_PI / 2, float3{ 0, 1, 0 });
        ConeState& cs = mConeStates[base + k];
        cs.home = home;
        cs.quat = mat3f(home.upperLeft()).toQuaternion();
        cs.pos = home[3].xyz;
        cs.homeS = s;
        cs.radius = R;
        cs.loY = 0;
        cs.hiY = 2 * R;
        tcm.setTransform(tcm.getInstance(m.entity), home);
    }
}
