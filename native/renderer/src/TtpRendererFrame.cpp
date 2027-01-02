// The per-frame path: the cell grid, cameras, cars, effects and the per-view
// passes. TtpRendererImpl.h carries what the topic files share.
#include "TtpRendererImpl.h"

#include <cmath>
#include <cstdio>
#include <cstring>
#include <utils/Log.h>

#include "TtpRendererKit.h"

// One warm display-space tint for the hot tyres and their release wind.
static const float3 kDriftHeatTint = srgbUnit(TtpRenderer::kDriftHeatRgb);

bool TtpRenderer::trackFraming(TtpTrackFraming& out) const {
    if (!mTrack || mTrack->samples.empty()) return false;
    float3 lo = mTrack->samples[0].pos, hi = lo;
    for (const TrackBin::Sample& s : mTrack->samples) {
        lo = min(lo, s.pos);
        hi = max(hi, s.pos);
    }
    const float3 c = (lo + hi) * 0.5f, size = hi - lo;
    out.centerX = c.x; out.centerY = c.y; out.centerZ = c.z;
    out.sizeX = size.x; out.sizeY = size.y; out.sizeZ = size.z;
    out.fogTune = mTrack->fogTune;
    return true;
}

float TtpRenderer::maxOrbitDist(float radius, float height) const {
    if (!mTrack || mTrack->samples.empty()) return 0;
    TtpTrackFraming f{};
    trackFraming(f);
    const float ringY = f.centerY + height;
    float worst = 0;
    for (const TrackBin::Sample& s : mTrack->samples) {
        const float horiz = std::hypot(s.pos.x - f.centerX, s.pos.z - f.centerZ) + radius;
        const float d = std::hypot(horiz, s.pos.y - ringY);
        if (d > worst) worst = d;
    }
    return worst;
}

// The split-screen grid for n cells. The column scoring — including the hard
// landscape preference — lives in ttp_grid_cols (renderer/include/ttp_render.h)
// so that the renderer's viewport split and the runtime's per-cell camera aspect
// are one definition rather than copies that can disagree about where a cell is;
// the reasoning lives with it there.
//
// Both counts together because a caller wants the pair: cellRect tiles with
// them. Handing back the columns alone left the `(n + cols - 1) / cols` beside
// each caller, which is the shape of copy this grid has already drifted through
// once.
TtpRenderer::GridDims TtpRenderer::gridDims(uint32_t n) const {
    const uint32_t cols = ttp_grid_cols(n, mWidth, mHeight);
    return { cols, (n + cols - 1) / cols };
}

// Where cell i is drawn: its tile brought into the aspect band, with what that
// trims becoming a bar. Only one end can bind. Past the cap loses WIDTH; under
// the base loses HEIGHT, so a short cell still shows the base picture.
//
// The grid is fitted AS ONE PIECE and centred, so bars land on the screen's outer
// edges. Fitting each cell alone would put a gutter down the middle of a 2x2 on
// an ultrawide — the same pixels, arranged as a seam through the layout. Bars
// cost nothing to draw: the clear colour is black and the scene target is cleared
// whole by the frame's first view.
//
// Rounds rather than truncates: 16.0f/9.0f is 1.77777779, so a true 16:9 tile
// measures 1280 / BASE == 719.99997, and truncating would shave a row off every
// 16:9 display to satisfy a shape it already had.
//
// Bottom-left origin, because GL viewports are; row 0 is the TOP row, as the
// DOM HUD lays it out (Stage.js has the same rules, pinned to these).
TtpRenderer::CellRect TtpRenderer::cellRect(uint32_t n, uint32_t i) const {
    const GridDims g = gridDims(n);
    const uint32_t cols = g.cols, rows = g.rows;
    uint32_t cw = mWidth / cols, ch = mHeight / rows;
    const uint32_t capW = (uint32_t) std::lround((float) ch * CELL_MAX_ASPECT);
    if (capW < cw) {
        cw = capW;
    } else {
#ifdef TTP_APP_CLIP_CAPTURE
        constexpr float baseAspect = 3.0f / 2.0f;
#else
        constexpr float baseAspect = CELL_BASE_ASPECT;
#endif
        const uint32_t baseH = (uint32_t) std::lround((float) cw / baseAspect);
        if (baseH < ch) ch = baseH;
    }
    // Centre what the columns and rows actually cover, so integer division can't
    // drift the grid off-centre by up to cols-1 (rows-1) pixels.
    const uint32_t x0 = (mWidth - cw * cols) / 2;
    const uint32_t y0 = (mHeight - ch * rows) / 2;
    const uint32_t col = i % cols, row = i / cols;
    return { (int32_t) (x0 + col * cw),
             (int32_t) (mHeight - y0 - (row + 1) * ch), cw, ch };
}

// The projection input for an n-cell layout: the shape of the rect a cell really
// renders into, which is the fitted one and never the raw tile.
//
// THE VERTICAL VIEW IS NOT A FUNCTION OF THE LAYOUT AT ALL, which is what this
// used to return a second number for. Every cell gets the rig's authored fov, so
// the only thing a split can do to the picture is widen it within the band, and
// the difference between a stacked pair and a side-by-side one is exactly the
// difference between two window shapes at one player. Three spellings of a
// height fraction shipped before that one: the cell against the SURFACE (the
// picture re-framed as a window resized), the cell against the SINGLE-CELL
// picture (same, once a letterbox bar existed to import), and the cell against
// the GRID (stable under resize, but it made the 2-player stack and the
// 2-player row two different cameras). See buildFrame.
float TtpRenderer::cellAspect(uint32_t n) const {
    const CellRect r = cellRect(n ? n : 1, 0);
    return (float) r.w / (float) (r.h ? r.h : 1u);
}

TtpCellRect TtpRenderer::cellRectTopLeft(uint32_t n, uint32_t i) const {
    if (i >= n) return TtpCellRect{ 0u, 0u, 0u, 0u };
    const CellRect r = cellRect(n, i);
    return TtpCellRect{ (uint32_t) r.x, (uint32_t) ((int32_t) mHeight - r.y - (int32_t) r.h),
                        r.w, r.h };
}

bool TtpRenderer::spareRectTopLeft(uint32_t n, TtpCellRect& out) const {
    if (n != 3 || gridDims(n).cols != 2) return false;
    const TtpCellRect right = cellRectTopLeft(n, 1), bottom = cellRectTopLeft(n, 2);
    out = { right.x, bottom.y, right.w, bottom.h };
    return true;
}

// The fog colour to hand Filament, pre-graded.
//
// FOG IS NOT A POST PASS HERE — surface_main.fs composites it inside every
// surface shader, right after material() returns — so with the scene authored
// in display space (TtpRendererImpl.h) the value it blends toward has to be
// sRGB too, or every distant surface fades toward a colour that skipped the
// encode.
//
// The awkward part is the iblLuminance divide, and it is not avoidable: the
// shader's last step before compositing is `fogColor *= iblLuminance`, so what
// we hand over is the displayed colour PRE-DIVIDED by a scale Filament applies
// on the other side. Both factors are Filament's own (IndirectLight::getIntensity
// and Exposure::exposure of the camera), never a copy of its formula.
//
// What this CANNOT fix, and what a reader should know before judging a
// screenshot: the composite itself is now a lerp in gamma space. Fog reaches
// less far into the midtones than it did — around 0.05 sRGB at half opacity —
// across every fogged surface in the frame. That is the visible price of the
// move, and it is priced in the frame, not here.
float3 TtpRenderer::fogColorGraded(const Camera* cam) const {
    const float lum = (mAmbient && cam)
            ? mAmbient->getIntensity() * Exposure::exposure(*cam) : 0.0f;
    if (!(lum > 0.0f)) return gradeSrgb(mFogColor);
    return gradeSrgb(mFogColor * lum) / lum;
}

// Filament's exponential fog standing in for a three.js LINEAR ramp [near,
// far]. Fitted by least squares WEIGHTED BY SCREEN AREA (a ground plane at
// distance d covers ∝1/d² pixels, so the near half of the ramp carries most of
// the frame): onset a fifteenth of the span past `near`, density 1.85 over the
// span. At the shipped race profile (70 → 170) that is 77.5 / 0.0185 — mean
// |Δfog| 0.055 against the ramp, where fitting the far end alone crushed the
// middle and a uniform-weight fit under-fogged the near deck.
static View::FogOptions fogFor(float near, float far, const float3& color,
        float cutOff = FOG_CUTOFF) {
    View::FogOptions fog{};
    fog.color = color;
    fog.heightFalloff = 0.0f;
    fog.cutOffDistance = cutOff; // keeps SKY_BAND's sky content unfogged (fog:false in the JS)
    // ALWAYS DISABLED, AND THE OPTIONS STILL MATTER. `enabled` selects Filament's
    // fog VARIANT, which is the expensive thing — a cubemap sampler and a sun
    // inscattering pow behind uniform branches this scene never takes, for one
    // exponential's worth of work (18 ms of a 79 ms frame on the reference
    // Android box; see ttp_fog.inc's ttpFogFactor, which reproduces it for a
    // fraction). Everything below is still filled in because
    // ColorPassDescriptorSet::prepareFog runs whether or not the variant does, so
    // these ARE the uniforms our own fog reads.
    //
    // THE NO-FOG CASE MUST ZERO THE DENSITY BY HAND. Filament's FogOptions
    // defaults `density` to 0.1, not 0, and `distance` to 0 — so a branch that
    // simply declined to write them left ttpFogFactor evaluating
    // `1 - exp(-0.1 * d)` from the camera outwards, i.e. near-opaque haze by
    // ~30 world units, on exactly the surfaces that asked for NO fog (track
    // previews and the free-cam inspector, via ttp_display_fog(0), and the
    // TTP_FEAT_FOG ablation arm). Confirmed on the Android box 2026-08-23 by an
    // A/B/A of the mask on one install: the "fog off" frame was the FOGGIER of
    // the two. An earlier comment here asserted the default was 0; it is not.
    fog.distance = 0.0f;
    fog.density = 0.0f;
    if (far > near) {
        const float span = far - near;
        fog.distance = near + 0.075f * span;
        fog.density = 1.85f / span;
    }
    fog.enabled = false;
    return fog;
}

// The scene buffer (canvas-sized RGBA8 + depth) all the cells draw into, plus
// the one-triangle view that grades it onto the canvas. Creation only — the
// teardown half lives in resize(), because freeing a target the views still
// point at has to happen BETWEEN frames: doing it inside beginFrame/endFrame
// (which is where render() would notice a size change) aborts the module.
// Without vpresent.filamat this does nothing and the cells fall back to
// Filament's own post chain — an old asset set still renders, just slower.
void TtpRenderer::ensureSceneTarget() {
    if (!mPresentMaterial || !mWidth || !mHeight || mSceneRT) return;
    // RGBA8, holding sRGB. THE FORMAT FOLLOWS THE CONTENT: the scene is
    // authored in display space (TtpRendererImpl.h), so what lands here is
    // displayed colour, not radiance.
    //
    // This was R11F_G11F_B10F while the buffer held LINEAR, for a real reason —
    // a linear 8-bit step becomes a whole visible sRGB step once something
    // expands the darks, and the parity diff rose 4.0 → 4.5 mean |Δ| over the
    // frame catalogue purely from that. sRGB inverts the argument: eight bits
    // spent in sRGB are eight bits spent where the eye is, exactly the
    // quantisation the 8-bit canvas will apply anyway. Going the other way and
    // keeping the float buffer would have been WORSE than either, since B10F
    // carries a five-bit mantissa and an sRGB blue near 1.0 would step 4/255 —
    // banding in every sky gradient.
    //
    // Still four bytes a pixel either way. No alpha is used: the view is OPAQUE
    // and the present ignores it (blending reads source alpha, not destination).
    mSceneColor = Texture::Builder()
            .width(mWidth).height(mHeight).levels(1)
            .usage(Texture::Usage::COLOR_ATTACHMENT | Texture::Usage::SAMPLEABLE)
            .format(Texture::InternalFormat::RGBA8)
            .build(*mEngine);
    mSceneDepth = Texture::Builder()
            .width(mWidth).height(mHeight).levels(1)
            .usage(Texture::Usage::DEPTH_ATTACHMENT)
            .format(Texture::InternalFormat::DEPTH32F)
            .build(*mEngine);
    mSceneRT = RenderTarget::Builder()
            .texture(RenderTarget::AttachmentPoint::COLOR, mSceneColor)
            .texture(RenderTarget::AttachmentPoint::DEPTH, mSceneDepth)
            .build(*mEngine);

    ensurePresentQuad();
    TextureSampler sampler(TextureSampler::MinFilter::LINEAR, TextureSampler::MagFilter::LINEAR);
    sampler.setWrapModeS(TextureSampler::WrapMode::CLAMP_TO_EDGE);
    sampler.setWrapModeT(TextureSampler::WrapMode::CLAMP_TO_EDGE);
    mPresentInstance->setParameter("scene", mSceneColor, sampler);
    mPresentInstance->setParameter("texel",
            math::float2{ 1.0f / (float) mWidth, 1.0f / (float) mHeight });
    mPresentView->setViewport({ 0, 0, mWidth, mHeight });
}

void TtpRenderer::ensurePresentQuad() {
    if (mPresentInstance || !mPresentMaterial) return;
    {
        mPresentInstance = mPresentMaterial->createInstance();
        // The whole canvas, filtered (vpresent.mat): the MSAA cells' quads are
        // the only instances that say otherwise.
        mPresentInstance->setParameter("cell", math::float4{ 0.0f, 0.0f, 1.0f, 1.0f });
        mPresentInstance->setParameter("fxaa", 1.0f);
        // No exposure parameter — the scene's inputs carry it (kGradeExposure,
        // TtpRendererImpl.h), and this pass only antialiases.
        // The fullscreen triangle, in clip space (vertexDomain:device), exactly
        // as Filament builds its own: one triangle, no camera, no transform.
        static const math::float4 verts[3] = {
            { -1.0f, -1.0f, 1.0f, 1.0f },
            {  3.0f, -1.0f, 1.0f, 1.0f },
            { -1.0f,  3.0f, 1.0f, 1.0f },
        };
        static const uint16_t indices[3] = { 0, 1, 2 };
        mPresentVB = VertexBuffer::Builder()
                .vertexCount(3).bufferCount(1)
                .attribute(VertexAttribute::POSITION, 0,
                        VertexBuffer::AttributeType::FLOAT4, 0, sizeof(math::float4))
                .build(*mEngine);
        mPresentVB->setBufferAt(*mEngine, 0,
                VertexBuffer::BufferDescriptor(verts, sizeof(verts), nullptr));
        mPresentIB = IndexBuffer::Builder()
                .indexCount(3).bufferType(IndexBuffer::IndexType::USHORT)
                .build(*mEngine);
        mPresentIB->setBuffer(*mEngine,
                IndexBuffer::BufferDescriptor(indices, sizeof(indices), nullptr));
        mPresentQuad = utils::EntityManager::get().create();
        RenderableManager::Builder(1)
                .boundingBox({ { 0, 0, 0 }, { 1, 1, 1 } })
                .material(0, mPresentInstance)
                .geometry(0, RenderableManager::PrimitiveType::TRIANGLES,
                        mPresentVB, mPresentIB, 0, 3)
                .culling(false)          // clip-space verts: the box means nothing
                .castShadows(false).receiveShadows(false)
                .build(*mEngine, mPresentQuad);
        mPresentScene = mEngine->createScene();
        mPresentScene->addEntity(mPresentQuad);
        mPresentCameraEntity = utils::EntityManager::get().create();
        mPresentCamera = mEngine->createCamera(mPresentCameraEntity);
        mPresentCamera->setProjection(Camera::Projection::ORTHO, -1, 1, -1, 1, 0, 1);
        mPresentView = mEngine->createView();
        mPresentView->setScene(mPresentScene);
        mPresentView->setCamera(mPresentCamera);
        mPresentView->setPostProcessingEnabled(false); // we ARE the post chain
        mPresentView->setShadowingEnabled(false);
        mPresentView->setFrustumCullingEnabled(false);
    }
    // No "scene" binding here: the AA path's ensureSceneTarget sets it when a
    // real target exists. The bakes only borrow the geometry and views.
}

// Between frames only (resize / teardown): the views and the present instance
// still reference these, so drop those references and let the driver drain
// before freeing.
void TtpRenderer::destroySceneTarget() {
    if (!mSceneRT) return;
    for (View* v : mCellViews) v->setRenderTarget(nullptr);
    // The present instance holds mSceneColor as its "scene" sampler, and a
    // MaterialInstance parameter OUTLIVES a destroy: the next descriptor-set
    // commit validates the handle and a freed one is a driver-thread PANIC
    // (use-after-free of FTexture — it cost a day of "relay flakiness" to
    // find, because it fired exactly on pinned boots, where the resize lands
    // while the first scene build's target is fresh). Point it at something
    // alive BEFORE the free; ensureSceneTarget re-binds the real one whenever
    // the target comes back.
    if (mPresentInstance) {
        if (Texture* w = whiteTexture()) {
            TextureSampler smp(TextureSampler::MinFilter::NEAREST,
                    TextureSampler::MagFilter::NEAREST);
            mPresentInstance->setParameter("scene", w, smp);
        }
    }
    mEngine->flushAndWait();
    mEngine->destroy(mSceneRT); mSceneRT = nullptr;
    mEngine->destroy(mSceneColor); mSceneColor = nullptr;
    mEngine->destroy(mSceneDepth); mSceneDepth = nullptr;
}

// One 4x target per cell of an n-cell layout, and its present quad. Called
// before beginFrame (prepareAntialiasTargets), never inside a frame: an instance
// created there would draw its first frame uncommitted. Every reference to the
// old set (the cell views' targets, the quads in the present scene) is dropped
// before it is destroyed, and Filament orders the destroys after the commands
// already recorded against them.
bool TtpRenderer::ensureCellTargets(const std::vector<CellRect>& rects) {
    if (!mPresentMaterial || !mWidth || !mHeight || rects.empty()) return false;
    auto same = [](const CellRect& a, const CellRect& b) {
        return a.x == b.x && a.y == b.y && a.w == b.w && a.h == b.h;
    };
    if (rects.size() == mCellTargetRects.size()
            && std::equal(rects.begin(), rects.end(), mCellTargetRects.begin(), same)) {
        return true;
    }
    destroyCellTargets();
    ensurePresentQuad();
    if (!mCellPresentScene) mCellPresentScene = mEngine->createScene();
    if (!mCellQuadIB) {
        static const uint16_t idx[6] = { 0, 1, 2, 0, 2, 3 };
        mCellQuadIB = IndexBuffer::Builder()
                .indexCount(6).bufferType(IndexBuffer::IndexType::USHORT)
                .build(*mEngine);
        mCellQuadIB->setBuffer(*mEngine, IndexBuffer::BufferDescriptor(idx, sizeof(idx), nullptr));
    }
    const float W = (float) mWidth, H = (float) mHeight;
    for (const CellRect& r : rects) {
        if (!r.w || !r.h) { destroyCellTargets(); return false; }
        CellTarget t;
        // RGBA8 holding sRGB, as the scene buffer does (ensureSceneTarget).
        t.color = Texture::Builder()
                .width(r.w).height(r.h).levels(1)
                .usage(Texture::Usage::COLOR_ATTACHMENT | Texture::Usage::SAMPLEABLE)
                .format(Texture::InternalFormat::RGBA8)
                .build(*mEngine);
        Texture* depth = nullptr;
        for (Texture* d : mCellDepths) {
            if (d->getWidth() == r.w && d->getHeight() == r.h) depth = d;
        }
        if (!depth) {
            depth = Texture::Builder()
                    .width(r.w).height(r.h).levels(1)
                    .usage(Texture::Usage::DEPTH_ATTACHMENT)
                    .format(Texture::InternalFormat::DEPTH32F)
                    .build(*mEngine);
            mCellDepths.push_back(depth);
        }
        t.rt = RenderTarget::Builder()
                .texture(RenderTarget::AttachmentPoint::COLOR, t.color)
                .texture(RenderTarget::AttachmentPoint::DEPTH, depth)
                .samples(4)
                .build(*mEngine);
        // The cell's rect in clip space; GL convention, bottom-left origin, as
        // cellRect measures it.
        const float x0 = 2.0f * r.x / W - 1.0f, x1 = 2.0f * (r.x + r.w) / W - 1.0f;
        const float y0 = 2.0f * r.y / H - 1.0f, y1 = 2.0f * (r.y + r.h) / H - 1.0f;
        auto* verts = new math::float4[4]{
            { x0, y0, 1.0f, 1.0f }, { x1, y0, 1.0f, 1.0f },
            { x1, y1, 1.0f, 1.0f }, { x0, y1, 1.0f, 1.0f },
        };
        t.vb = VertexBuffer::Builder()
                .vertexCount(4).bufferCount(1)
                .attribute(VertexAttribute::POSITION, 0,
                        VertexBuffer::AttributeType::FLOAT4, 0, sizeof(math::float4))
                .build(*mEngine);
        t.vb->setBufferAt(*mEngine, 0, VertexBuffer::BufferDescriptor(verts,
                4 * sizeof(math::float4),
                [](void* p, size_t, void*) { delete[] static_cast<math::float4*>(p); }));
        t.mi = mPresentMaterial->createInstance();
        TextureSampler smp(TextureSampler::MinFilter::NEAREST, TextureSampler::MagFilter::NEAREST);
        t.mi->setParameter("scene", t.color, smp);
        t.mi->setParameter("texel", math::float2{ 1.0f / (float) r.w, 1.0f / (float) r.h });
        t.mi->setParameter("cell", math::float4{ r.x / W, r.y / H, r.w / W, r.h / H });
        t.mi->setParameter("fxaa", 0.0f);
        t.quad = utils::EntityManager::get().create();
        RenderableManager::Builder(1)
                .boundingBox({ { 0, 0, 0 }, { 1, 1, 1 } })
                .material(0, t.mi)
                .geometry(0, RenderableManager::PrimitiveType::TRIANGLES, t.vb, mCellQuadIB, 0, 6)
                .culling(false)
                .castShadows(false).receiveShadows(false)
                .build(*mEngine, t.quad);
        mCellPresentScene->addEntity(t.quad);
        mCellTargets.push_back(t);
    }
    mCellTargetRects = rects;
    mPresentView->setViewport({ 0, 0, mWidth, mHeight });
    return true;
}

std::vector<TtpRenderer::CellRect> TtpRenderer::frameRects(const TtpFrameInput& input) const {
    if (input.viewCount == 0) return { CellRect{ 0, 0, mWidth, mHeight } };
    if (input.flags & TTP_FRAME_OVERVIEW) {
        const TtpCellRect s = ttp_stage_rect_px(mWidth, mHeight, mStage.x, mStage.y, mStage.z, mStage.w);
        // Bottom-left origin, as cellRect.
        return std::vector<CellRect>(input.viewCount,
                CellRect{ (int32_t) s.x, (int32_t) (mHeight - s.y - s.h), s.w, s.h });
    }
    std::vector<CellRect> rects(input.viewCount);
    for (uint32_t i = 0; i < input.viewCount; i++) rects[i] = cellRect(input.viewCount, i);
    return rects;
}

void TtpRenderer::prepareAntialiasTargets(const TtpFrameInput& input) {
    mUseMsaaSwapChain = false;
    if (!mAntialias) return;
    if (mMsaaCells) {
        const std::vector<CellRect> rects = frameRects(input);
        mUseMsaaSwapChain = mMsaaSwapChain && rects.size() == 1;
        if (mUseMsaaSwapChain) destroyCellTargets();
        else ensureCellTargets(rects);
    } else if (input.viewCount) {
        ensureSceneTarget();
    }
}

void TtpRenderer::presentCellTargets() {
    // Re-bound every frame: a texture attached to a persistent target whose
    // binding goes untouched can sample as zero on the A10X (the rubber
    // layer's lesson, TtpRenderer.h, mSkidPix).
    TextureSampler smp(TextureSampler::MinFilter::NEAREST, TextureSampler::MagFilter::NEAREST);
    for (CellTarget& t : mCellTargets) t.mi->setParameter("scene", t.color, smp);
    mPresentView->setScene(mCellPresentScene);
    mRenderer->render(mPresentView);
}

void TtpRenderer::destroyCellTargets() {
    if (mCellTargets.empty()) return;
    for (View* v : mCellViews) v->setRenderTarget(nullptr);
    mView->setRenderTarget(nullptr);
    for (CellTarget& t : mCellTargets) {
        mCellPresentScene->remove(t.quad);
        mEngine->destroy(t.quad);
        utils::EntityManager::get().destroy(t.quad);
        mEngine->destroy(t.mi);
        mEngine->destroy(t.vb);
        mEngine->destroy(t.rt);
        mEngine->destroy(t.color);
    }
    for (Texture* d : mCellDepths) mEngine->destroy(d);
    mCellDepths.clear();
    mCellTargets.clear();
    mCellTargetRects.clear();
}

// Why a ring (three Views per cell on Vulkan, one elsewhere): a View's uniform
// buffers are rewritten every time it renders, and the staging bypass
// (TtpRenderer.cpp) can only memcpy a buffer no unfinished command buffer
// holds. A View drawn every frame is always held by the last frame's, so every
// write became a staged copy, a transfer job of its own on the reference box.
// With two frames in flight, a View that drew three frames ago is free; if it
// is not, Filament stages the write as before, slower and still correct.
//
// THE RING IS ONLY INVISIBLE WHILE NO VIEW CARRIES ONE FRAME INTO THE NEXT, so
// none of TAA, SSR, dynamic resolution, View shadowing, point or spot lights or
// the grid-based world origin, and no frame uniform that is written only when
// its source exists: matte geometry never draws without the scene's directional
// light, and fog keeps skyColor null and fogColorFromIbl off. Every member is
// configured identically: a setter goes inside this loop, or on the rendered
// View before each render(), never on one member alone.
void TtpRenderer::ensureCells(uint32_t count) {
    while (mCellCameras.size() < count) {
        utils::Entity camEnt = utils::EntityManager::get().create();
        Camera* cam = mEngine->createCamera(camEnt);
        for (uint32_t k = 0; k < mCellRing; k++) {
            View* v = mEngine->createView();
            v->setCamera(cam);
            v->setScene(mScene);
            // Nothing in this scene casts a Filament shadow (the sun's map is
            // baked once per track — see bakeShadowMap) and nothing refracts,
            // but a View defaults both systems ON and re-asks every frame, per
            // cell. Say no once instead.
            v->setShadowingEnabled(false);
            v->setScreenSpaceRefractionEnabled(false);
            // Post OFF, always: the cells write displayed sRGB into the shared
            // scene buffer (display-space inputs) and vpresent antialiases the
            // lot in ONE pass, instead of Filament's two per cell (see
            // vpresent.mat).
            //
            // THERE USED TO BE A FALLBACK HERE — no vpresent.filamat meant
            // Filament's own chain with a linear tonemap and a 1.1 exposure —
            // and moving the grade into the materials is what removed it, not a
            // tidy-up. A shell serving these materials but not vpresent would
            // now grade twice, and there is no sensible middle: the scene buffer
            // either holds displayed colour or it does not. The whole .filamat
            // set is produced by one build-materials.sh run and fetched by one
            // list in Display.js, so a half-set was never a real configuration.
            v->setPostProcessingEnabled(false);
            mCellViews.push_back(v);
        }
        mCellCameras.push_back(cam);
        mCellCameraEntities.push_back(camEnt);
    }
}

// ---------------------------------------------------------------------------
// The 2D cell overlay: the split-screen dividers and the per-player steer bar.
//
// The rule that admits these two and nothing else is in voverlay.mat, which also
// carries why they composite in sRGB. What lives here is the plumbing: a pool of
// unit quads through one ortho camera in PIXEL space, drawn straight onto the
// swap chain AFTER the present pass.
// ---------------------------------------------------------------------------

// 0xRRGGBB as it is written on screen. NOT srgbToLinear: this pass runs past the
// grade, so the value written IS the panel value (see voverlay.mat).
static float3 hudRgb(uint32_t rgb) {
    return { ((rgb >> 16) & 0xff) / 255.0f, ((rgb >> 8) & 0xff) / 255.0f,
             (rgb & 0xff) / 255.0f };
}

void TtpRenderer::ensureOverlay() {
    if (mOverlayView || !mOverlayMaterial) return;
    // The unit quad every element scales out of. Positions only — the material
    // needs no vertex colour, and its one varying is derived from the position.
    static const float3 verts[4] = {
        { 0, 0, -1 }, { 1, 0, -1 }, { 1, 1, -1 }, { 0, 1, -1 },
    };
    static const uint16_t indices[6] = { 0, 1, 2, 0, 2, 3 };
    mOverlayVB = VertexBuffer::Builder()
            .vertexCount(4).bufferCount(1)
            .attribute(VertexAttribute::POSITION, 0,
                    VertexBuffer::AttributeType::FLOAT3, 0, sizeof(float3))
            .build(*mEngine);
    mOverlayVB->setBufferAt(*mEngine, 0,
            VertexBuffer::BufferDescriptor(verts, sizeof(verts), nullptr));
    mOverlayIB = IndexBuffer::Builder()
            .indexCount(6).bufferType(IndexBuffer::IndexType::USHORT)
            .build(*mEngine);
    mOverlayIB->setBuffer(*mEngine,
            IndexBuffer::BufferDescriptor(indices, sizeof(indices), nullptr));

    mOverlayScene = mEngine->createScene(); // deliberately lightless
    mOverlayCameraEntity = utils::EntityManager::get().create();
    mOverlayCamera = mEngine->createCamera(mOverlayCameraEntity);
    mOverlayView = mEngine->createView();
    mOverlayView->setScene(mOverlayScene);
    mOverlayView->setCamera(mOverlayCamera);
    // OPAQUE, and the quads' own `blending : transparent` is what makes this an
    // overlay. NOT `BlendMode::TRANSLUCENT`, which is a different question than
    // it looks: it does not mean "these quads blend", it means "composite this
    // whole VIEW over the destination" — so Filament renders the view into a
    // full-surface intermediate buffer and blends the lot on. Measured on the
    // Apple TV (A10X) at 3840x2160: **4.2-4.5 ms of a 16.68 ms budget**, to
    // deliver a few thousand pixels of divider and steer bar. It was the single
    // largest item in a 4-player frame — larger than the entire game world —
    // and dropping it is what puts a 4-way split back inside 60 Hz at native
    // 4K. Removing the quads instead measured the SAME as this, i.e. the
    // drawing was never the cost.
    //
    // Nothing is wiped by going opaque: this is the LAST view of the frame, and
    // Filament clears colour only for the first view rendered into a given
    // target (details/Renderer.cpp drops COLOR from both the clear and the
    // discard flags after it). So the quads blend against what the present pass
    // left there, which is exactly what the old blend mode was asked for.
    mOverlayView->setBlendMode(View::BlendMode::OPAQUE);
    mOverlayView->setPostProcessingEnabled(false); // we are past the grade
    mOverlayView->setShadowingEnabled(false);
    mOverlayView->setFrustumCullingEnabled(false);
}

MaterialInstance* TtpRenderer::overlayQuad(float x, float y, float w, float h,
        int32_t cell) {
    if (!mOverlayMaterial || w <= 0 || h <= 0) return nullptr;
    ensureOverlay();
    if (mOverlayQuads.size() <= mOverlayUsed) {
        OverlayQuad q;
        q.mi = mOverlayMaterial->createInstance();
        q.entity = utils::EntityManager::get().create();
        RenderableManager::Builder(1)
                .boundingBox({ { 0, 0, 0 }, { 1, 1, 1 } })
                .material(0, q.mi)
                .geometry(0, RenderableManager::PrimitiveType::TRIANGLES,
                        mOverlayVB, mOverlayIB, 0, 6)
                .culling(false)
                // Last in a cell's blend pass, over everything the cell drew.
                .priority(7)
                // On every feature layer but the shadow casters', so a folded
                // overlay stays on screen whatever group an ablation hides.
                .layerMask(0xff, 0xfd)
                .castShadows(false).receiveShadows(false)
                .build(*mEngine, q.entity);
        mOverlayQuads.push_back(q);
    }
    OverlayQuad& q = mOverlayQuads[mOverlayUsed++];
    q.cell = cell;
    Scene* const want = mOverlayFolded ? mScene : mOverlayScene;
    if (q.scene && q.scene != want) { q.scene->remove(q.entity); q.scene = nullptr; }
    if (!q.scene) { want->addEntity(q.entity); q.scene = want; }
    // ttp_grid_cell measures from the TOP left, like the DOM and like every
    // consumer of the answer; the ortho camera below is ordinary GL, measuring
    // from the bottom. This is the one flip — the same one the cell viewports
    // make. It costs the shapes nothing: both are symmetric about their own
    // horizontal midline, so the material never has to know which way is up.
    auto& tcm = mEngine->getTransformManager();
    tcm.setTransform(tcm.getInstance(q.entity),
            mat4f::translation(float3{ x, (float) mHeight - y - h, 0 })
                    * mat4f::scaling(float3{ w, h, 1 }));
    q.mi->setParameter("size", float2{ w, h });
    return q.mi;
}

void TtpRenderer::drawOverlay(const TtpFrameInput& input) {
    const uint32_t before = mOverlayUsed;
    mOverlayUsed = 0;
    // Folded into the cells (last in each cell's own pass) unless FXAA would
    // filter it; MSAA cells copy their buffers 1:1, so the overlay rides inside
    // them and the frame keeps a single pass onto the drawable.
    mOverlayFolded = !mAntialias || mMsaaCells;
    if (mOverlayMaterial && input.hudCount && mWidth && mHeight) {
        // Every size here is a fraction of something this function can measure:
        // the cell and the canvas for the bar, the canvas alone for the rules.
        // No UI unit crosses the
        // ABI — a TV shell cannot supply one honestly, knowing neither the
        // panel's size nor the couch's distance, so the ttp_display_ui_scale
        // this used to take was only ever devicePixelRatio under another name.
        // The bar's glass is the theme ink at half strength, and its tick the
        // surface white at a little under: the web's --glass is a near-ink at
        // 0.55 over the 3D view, and quoting the two tokens the header already
        // carries keeps this a quotation rather than a third colour.
        const float4 glass{ hudRgb(TTP_HUD_INK), 0.5f };
        const float4 tickRgba{ hudRgb(TTP_HUD_SURFACE), 0.45f };
        const float4 none{ 0.0f, 0.0f, 0.0f, 0.0f };
        const uint32_t n = input.hudCount;

        // .cell-divider — a 7 px black rule down every seam that has cells on both
        // sides, SPANNING THE WHOLE CANVAS, deduplicated exactly as the DOM's
        // loop was: one rule per distinct cell edge, not one per cell.
        //
        // The seam positions come from cellRectTopLeft, the band-fitted grid the
        // shell is also handed. For every layout this game can produce that is
        // the same number ttp_grid_cell gave (a 2-column seam is at W/2 either
        // way, and 3+ columns needs 5 players), so this is about being derived
        // from one grid rather than two, not about moving a line.
        //
        // The SPAN stays the canvas, and that is deliberate rather than an
        // oversight: clipping the rules to the picture is visibly wrong on the
        // STACKED PAIR, which is not an exotic layout but the ordinary 2-player
        // one — a 16:9 surface splits into two 3.56:1 tiles, each capped back to
        // CELL_MAX_ASPECT, so the picture is inset with bars either side and the
        // rule between the two views would stop short of the screen edges.
        // tests/e2e/flow.spec.js samples that seam row and holds this.
        //
        // An edge is a seam when it has cells on BOTH sides, which is not the
        // same as "away from the border": the grid is centred, so column 0
        // starts past 0 whenever there are side bars. Testing `> 0` drew a rule
        // down the picture's left edge on the ordinary 2-player pair. The grid is
        // uniform, so "has a cell to its left" is just "is not the smallest x".
        if (input.flags & TTP_FRAME_DIVIDERS) {
            uint32_t xs[8], ys[8], nx = 0, ny = 0;
            uint32_t x0 = UINT32_MAX, y0 = UINT32_MAX;
            for (uint32_t i = 0; i < n; i++) {
                const TtpCellRect r = cellRectTopLeft(n, i);
                if (r.x < x0) x0 = r.x;
                if (r.y < y0) y0 = r.y;
            }
            for (uint32_t i = 0; i < n; i++) {
                const TtpCellRect r = cellRectTopLeft(n, i);
                bool seen = false;
                for (uint32_t k = 0; k < nx; k++) seen = seen || xs[k] == r.x;
                if (r.x > x0 && !seen && nx < 8) xs[nx++] = r.x;
                seen = false;
                for (uint32_t k = 0; k < ny; k++) seen = seen || ys[k] == r.y;
                if (r.y > y0 && !seen && ny < 8) ys[ny++] = r.y;
            }
            // Pure opaque black, NOT the theme ink: the rule is the join between
            // two players' pictures rather than chrome on one of them, and the
            // warm ink at 0.88 read as a tinted stripe over whatever the two
            // scenes put behind it.
            const float4 rule{ 0.0f, 0.0f, 0.0f, 1.0f };
            // Weight off the CANVAS, like the span: the rule belongs to the
            // whole surface, not to one cell. The floor is rasterization — a
            // sub-pixel rule fades out rather than thinning.
            //
            // 7 authored px, up from 4. The cells' chrome moved off the divider
            // when the HUD took a uniform margin, and a hairline with clear air
            // either side of it stopped reading as the join between two pictures
            // and started reading as a scratch on one. It is the only thing
            // separating two players' views, so it is allowed to be a line.
            const float ruleW = std::max(1.0f, (float) mHeight * (7.0f / 1080.0f));
            for (uint32_t k = 0; k < nx; k++) {
                if (MaterialInstance* mi = overlayQuad(xs[k] - ruleW * 0.5f, 0,
                            ruleW, (float) mHeight)) {
                    mi->setParameter("shape", none);
                    mi->setParameter("fill", none);
                    mi->setParameter("ink", rule);
                    mi->setParameter("tick", none);
                    mi->setParameter("bar", none);
                }
            }
            for (uint32_t k = 0; k < ny; k++) {
                if (MaterialInstance* mi = overlayQuad(0, ys[k] - ruleW * 0.5f,
                            (float) mWidth, ruleW)) {
                    mi->setParameter("shape", none);
                    mi->setParameter("fill", none);
                    mi->setParameter("ink", rule);
                    mi->setParameter("tick", none);
                    mi->setParameter("bar", none);
                }
            }
        }

        // The steer bar's composition (a 270 x 34 glass pill, the fill inset 5
        // all round, a 3 tick, 20 clear of the bottom) against a 1080-line
        // panel, times BAR_SCALE. BAR_SCALE is the only knob: scale the shape,
        // never re-proportion the numbers. The phone's .steer__track is the
        // same shape in miniature (controller.css).
        //
        // NOT INSET BY THE SAFE ZONE, and that is a decision rather than an
        // omission. Everything the SHELL places is inset — its rects come out of
        // ttp_display_cell_rects already intersected with what a television
        // leaves — and this bar deliberately keeps the authored clearance:
        //
        //   1. It is the ONE HUD element the player also has in their hand. The
        //      phone draws the same bar off the same tilt eased by the same
        //      STEER_BAR_TAU, so a cropped bar on the TV is the only readout in
        //      this HUD with an uncropped copy two feet away. Nothing else here
        //      — the name chip, the place badge, the lap pill, the item slot —
        //      exists anywhere but the TV.
        //   2. Insetting it costs the picture. `clear` is already 20 * unit, so
        //      the move is only the difference (about 20 px at 1080p solo), but
        //      the cell it moves INTO is the one the car is in: the rig's fixed
        //      vertical fov puts the car's rear contact patch around 13% of a
        //      cell's height above its bottom edge whatever the layout, and in a
        //      STACKED cell 5% of the screen is 10% of the cell. Solo has the
        //      room; the split does not, and one bar that moves in some layouts
        //      and not others is worse than either.
        //
        // What is accepted: on a set that crops, the bar loses the bottom of its
        // glass and part of the fill, and reads as a broken shape rather than a
        // smaller one. Weighed against (1) and taken. Do not "fix" the inconsistency with
        // the chips without re-arguing both points.
        static constexpr float BAR_SCALE = 1.7f;
        const TtpCellHudInput* hud = ttp_frame_hud(&input);
        for (uint32_t i = 0; i < n; i++) {
            if (!(hud[i].flags & TTP_HUD_STEER_BAR)) continue;
            const TtpCellRect cell = cellRectTopLeft(n, i);
            // A SHARE OF THE SCREEN'S HEIGHT, damped by how much of that height
            // this cell owns. Height because that is what a split actually takes
            // away: stack two players and each gets half the screen, so each
            // bar should be smaller — but not HALF as small. Straight proportion
            // made the one-player bar twice the split one, which read oversized
            // on a full screen while the split bars were right.
            //
            // The geometric mean of the two heights is that damping (sqrt of the
            // cell's share) written so it stays RESOLUTION-INDEPENDENT: double
            // the panel's pixels and every bar doubles with it. A sqrt over the
            // cell's absolute pixels would not — it would quietly halve the bar
            // on a 4K set, which is the devicePixelRatio trap this layer already
            // refuses once.
            //
            // cellRectTopLeft is the band-fitted grid, never the raw tile.
            const float unit = BAR_SCALE
                    * std::sqrt((float) cell.h * (float) mHeight) / 1080.0f;
            const float barW = 270 * unit, barH = 34 * unit;
            const float pad = 5 * unit, tick = 3 * unit, clear = 20 * unit;
            const float innerW = barW - 2 * pad, innerH = barH - 2 * pad;
            MaterialInstance* mi = overlayQuad(cell.x + (cell.w - barW) * 0.5f,
                    cell.y + cell.h - clear - barH, barW, barH, (int32_t) i);
            if (!mi) continue;
            // The livery this cell's car wears, straight off the roster the
            // renderer baked its model from — the shell never restates it.
            float4 bar{ hudRgb(TTP_HUD_SURFACE), 0.0f };
            if (mTrack && hud[i].car >= 0
                    && (size_t) hud[i].car < mTrack->carColors.size()) {
                const uint32_t abgr = mTrack->carColors[hud[i].car];
                bar.xyz = hudRgb(((abgr & 0xff) << 16) | (abgr & 0xff00)
                        | ((abgr >> 16) & 0xff));
            }
            // The fill: half the inset width, centred, translated by 50 % of
            // ITS OWN width per unit of tilt, so full lock puts its edge `pad`
            // short of the glass's end and never closer. The clamp is what
            // holds that promise for a tilt reported past full lock.
            const float s = std::clamp(hud[i].steer, -1.0f, 1.0f);
            mi->setParameter("shape", float4{ barH * 0.5f, pad, tick, 0.0f });
            mi->setParameter("fill",
                    float4{ pad + innerW * (0.25f + 0.25f * s),
                            innerW * 0.5f, innerH * 0.5f, 0.0f });
            mi->setParameter("ink", glass);
            mi->setParameter("tick", tickRgba);
            mi->setParameter("bar", bar);
        }
    }
    // Retire what this frame did not claim. Scene membership, not a parked
    // transform: the pool outlives every split it ever drew.
    for (uint32_t i = mOverlayUsed; i < before && i < mOverlayQuads.size(); i++) {
        OverlayQuad& q = mOverlayQuads[i];
        if (!q.scene) continue;
        q.scene->remove(q.entity);
        q.scene = nullptr;
    }
    if (mOverlayUsed && mOverlayView && !mOverlayFolded) {
        mOverlayView->setViewport({ 0, 0, mWidth, mHeight });
        mOverlayCamera->setProjection(Camera::Projection::ORTHO,
                0, (double) mWidth, 0, (double) mHeight, 0, 2);
        mOverlayView->setMaterialGlobal(3, float4{ 0.0f, 0.0f, (float) mWidth, (float) mHeight });
    }
}

// Diagnostic frame profiler. std::chrono::steady_clock is what emscripten maps
// to performance.now(); on the native shells it is the monotonic clock. A dozen
// reads a frame is far below the noise of what it measures.
static double ttpNowMs() {
    using namespace std::chrono;
    return duration<double, std::milli>(steady_clock::now().time_since_epoch()).count();
}

const char* const* TtpRenderer::profileNames() {
    static const char* names[] = { "cars", "world", "skids", "ambient",
            "beginFrame", "cellSetup", "cellRender", "present", "endFrame",
            "total", "decalUp", "build", nullptr };
    return names;
}

// The frame, split along the profiler's own zones. Each phase is a private
// method; what crosses a phase boundary crosses as a parameter, so the seam is
// readable off the signature. Behaviour is unchanged from the single-body form.
void TtpRenderer::renderCars(const TtpFrameInput& input, const TtpCarInput* cars,
        uint32_t nCars, std::vector<float3>& carPosW, std::vector<DeckDecal>& auraDecals, bool draw) {
    auto& tcm = mEngine->getTransformManager();
    mWindOwn = isLiteSplit(input);
    // The shadow draws start every frame empty — unconditionally, ablation
    // arm included, so a car that vanished (or a channel switched off
    // mid-run) leaves nothing behind. Each car places its own below.
    hideCarShadowDraws();
    for (uint32_t i = 0; i < nCars; i++) {
        const TtpCarInput& c = cars[i];
        float3 fwd = { c.forward.x, c.forward.y, c.forward.z };
        float3 up = { c.up.x, c.up.y, c.up.z };
        float3 right = normalize(cross(up, fwd));
        // ── Ground conform: SIT THE CAR ON THE DECK ─────────────────────────
        // The contract pose rides the smooth CENTRELINE, and its up is the
        // TRACK FRAME's — neither of which is the surface the car stands on
        // once the deck twists or crests inside the car's own wheelbase. Posed
        // straight off it, a rigid body floats one corner and buries another,
        // worst exactly where the road is most interesting.
        //
        // So probe the deck under the four wheels and fit the body to what is
        // found: normal from the corner spans, heading re-squared into that
        // plane, seated on their mean. Roll and pitch were never corrected
        // before — only height was — which is why no amount of height tuning
        // ever landed all four wheels.
        //
        // THE PROBE IS AN EVALUATION, NOT A SEARCH. The deck is a ruled surface
        // parameterised by (s, lat) (TrackBin's note), the sim hands its own
        // (s, lat) across in the contract, and `deckFoot` walks that seed to the
        // wheel's own foot by Gauss-Newton. Nothing in the path picks a nearest
        // triangle or a nearest ring, so nothing in it can HOP — which is the
        // whole lesson of the previous attempt at this: it fitted the same plane
        // to four project() probes, and the probes' discrete segment pick put
        // about 0.4 degrees of lean noise per frame into the body on Skyline.
        //
        // NOTHING HERE IS DAMPED, deliberately. A filter was what the old
        // raycast needed, because it read TRIANGLES and stepped at every deck
        // seam; it bought smoothness with lag, and lag on a hill drags the car
        // behind its own contract position. The analytic surface is smooth to
        // begin with, so the seat is a pure function of the pose with no state
        // to ring, lag or re-seed. If a filter ever looks necessary here again,
        // the probe is what is wrong.
        //
        // THE ONE EXCEPTION IS THE STRIP'S STEP, which is not the smooth
        // surface: a few cm of kerb drop under one wheel. The body is fitted
        // to the ruled deck plus each corner's SPRUNG share of that step
        // (STRIP_K), so it settles onto a strip over a few frames while the
        // wheel itself is on the step at once (its travel takes the rest).
        // The lag is of the step alone, never of the road's own shape.
        //
        // The old straight-down raycast is gone with it, along with the `stunt`
        // gate that faded it out past ~14 degrees of roll — a gate that existed
        // only because a vertical ray is meaningless on a rolled deck, i.e. it
        // withdrew the correction exactly where it was needed. deckFoot answers
        // at any roll, loop walls included.
        float3 carPos = { c.pos.x, c.pos.y, c.pos.z };
        float3 wheelDeck[4]{};     // deck point under each wheel — fl, fr, bl, br
        float3 seatMid{};          // the fitted plane's origin (mean of the four)
        bool seated = false;
        // `hasWheelOff` is the four wheel nodes having been found on the model.
        // Without them there is nothing to fit a plane THROUGH, so such a car
        // keeps the contract pose untouched rather than falling back to a
        // cruder conform — and it would already be missing its wheel animation
        // entirely, which is the louder symptom.
        if (mTrack && i < mCarWheels.size() && mCarWheels[i].hasWheelOff) {
            constexpr float RIDE_HEIGHT = -0.004f;
            CarWheels& rw = mCarWheels[i];
            float3 deck[4], real[4];
            bool ok = true;
            // The body bounces after a wheel climbs onto or drops off the strip.
            constexpr float STRIP_K = 420.0f, STRIP_D = 16.0f;
            const float sdt = std::min(std::max(input.dt, 1e-3f), 0.05f);
            for (int k = 0; k < 4; k++) {
                // Where this wheel stands, carried out along the body's axes.
                // Its HEIGHT is dropped: we want the deck under the wheel, and
                // deckFoot answers along the surface normal anyway.
                const float3 off = rw.wheelOff[k];
                const float3 wpos = carPos + right * off.x + fwd * off.z;
                float ws = c.trackS, wl = c.trackLat;   // the car's own spot: the seed
                mTrack->deckFoot(wpos, ws, wl);
                // The wheel takes the strip's lift at once (deckPoint's own
                // expression), the body through the spring.
                const TrackBin::Sample f = mTrack->frameAt(ws);
                const float lift = mTrack->stripLift(f, wl);
                const float3 ruled = f.pos + f.lat * wl;
                real[k] = ruled + f.up * lift;
                rw.stripLiftV[k] += (STRIP_K * (lift - rw.stripLift[k]) - STRIP_D * rw.stripLiftV[k]) * sdt;
                rw.stripLift[k] += rw.stripLiftV[k] * sdt;
                deck[k] = ruled + f.up * rw.stripLift[k];
                ok = ok && std::isfinite(deck[k].x) && std::isfinite(deck[k].y)
                        && std::isfinite(deck[k].z);
            }
            // Wheels are ordered fl, fr, bl, br, so these two spans are the
            // body's own axes measured ON the deck.
            const float3 spanF = ok ? (deck[0] + deck[1]) - (deck[2] + deck[3]) : float3{};
            const float3 spanR = ok ? (deck[1] + deck[3]) - (deck[0] + deck[2]) : float3{};
            float3 n = cross(spanF, spanR);
            const float nl = length(n);
            if (nl > 1e-5f) {
                n /= nl;
                if (dot(n, up) < 0) n = -n;
                up = n;
                // Re-square the heading into the fitted plane: the car's travel
                // direction is authoritative, only its lean is not.
                const float3 f2 = fwd - up * dot(fwd, up);
                if (length(f2) > 1e-4f) fwd = normalize(f2);
                right = normalize(cross(up, fwd));
                // Sit on the MEAN of the four contacts. That is the right seat
                // only because the wheels below have travel: with a rigid axle
                // the mean sinks the body into a crest, which is what the old
                // code's `max(mid, yC)` guard was patching around. The body
                // takes the smooth best fit and each wheel takes its own
                // residual, which is also how the real thing works.
                const float3 mid = (deck[0] + deck[1] + deck[2] + deck[3]) * 0.25f;
                // Off the deck (a kicker), the body rides the sim's height
                // above this seat; the travel below still measures from it.
                carPos = mid + up * (RIDE_HEIGHT + c.air);
                for (int k = 0; k < 4; k++) wheelDeck[k] = real[k];
                seatMid = mid;
                seated = true;
            }
            // The probes were carried out along the CONTRACT axes and the fit
            // then replaced them. Re-probing against the fitted axes would move
            // the answer by the square of the warp angle — under a millimetre on
            // anything in the catalogue — so this stays a single step, and stays
            // a pure function of the frame's input.
        }
        // Landing squash: on touchdown the body drops into its springs and
        // rebounds, deeper the faster it came down, so a hop lands with weight.
        // The wheel travel below measures from the deck, so the wheels stay put
        // while the body dips. The descent rate is read off the frames, the
        // last airborne one's being the speed it hit at.
        if (i < mCarWheels.size()) {
            constexpr float SQUASH_KICK = 0.35f, SQUASH_K = 360.0f, SQUASH_D = 17.0f;
            constexpr float SQUASH_MAX = 0.06f;
            CarWheels& w = mCarWheels[i];
            const float dt = std::max(input.dt, 1e-3f);
            if (c.air > 0) w.airRate = (c.air - w.prevAir) / dt;
            else if (w.prevAir > 0) w.squashV += SQUASH_KICK * std::min(0.0f, w.airRate);
            w.prevAir = c.air;
            w.squashV += (-SQUASH_K * w.squash - SQUASH_D * w.squashV) * dt;
            w.squash = std::max(-SQUASH_MAX, w.squash + w.squashV * dt);
            carPos += up * w.squash;
            // The body's angle eases toward the sim's, so a car that lands
            // nose-up settles its nose onto the deck instead of snapping flat.
            constexpr float AIR_PITCH_RATE = 14.0f;
            w.airPitch += (c.airPitch - w.airPitch) * (1.0f - std::exp(-AIR_PITCH_RATE * dt));
            // The wheels drop as the tyres unload, quickly; on the way down
            // the deck pushes them back up (the min below), so a landing
            // compresses them before the squash takes the body.
            constexpr float AIR_DROOP = 0.04f, AIR_DROOP_RATE = 20.0f;
            const float droopTo = c.airborne > 0.5f ? AIR_DROOP : 0.0f;
            w.droop += (droopTo - w.droop) * (1.0f - std::exp(-AIR_DROOP_RATE * dt));
        }
        carPosW[i] = carPos;
        float carS = 0, carLat = 0;   // this car's spot on the ribbon, projected once
        // The drift's hop lifts the ROOT, wheels and all, while carPos stays
        // on the seat: the wheel travel below is measured from the seat, so
        // the tyres leave the deck with the body instead of reaching down to
        // it, and the shadow stays where the car will land.
        const mat4f m{ float4{ right, 0 }, float4{ up, 0 }, float4{ fwd, 0 },
                       float4{ carPos + up * c.hop, 1 } };
        if (mCarAssets.size() > i && mCarAssets[i]) {
            static const mat4f FLIP = mat4f::rotation(M_PI, float3{ 0, 1, 0 });
            // Spin-out whirl (oil, lightning): the JS yaws the whole model by
            // c.spin on top of its base yaw (car.rotation.y = baseYaw + spin).
            // Off the deck the body pitches about its own right axis; a
            // positive turn there would drop the nose, hence the sign.
            const float airPitch = i < mCarWheels.size() ? mCarWheels[i].airPitch : c.airPitch;
            const mat4f mAir = (airPitch != 0)
                    ? m * mat4f::rotation(-airPitch, float3{ 1, 0, 0 })
                    : m;
            const mat4f base = (c.spin != 0)
                    ? mAir * mat4f::rotation(c.spin, float3{ 0, 1, 0 }) * FLIP
                    : mAir * FLIP;
            // Body lean + weight transfer — SceneRenderer setCarPose, with one
            // deliberate departure: the JS smoothed lean 0.2/frame, which made
            // the steering cue's wall-clock lag double at 30 fps; lean is now
            // dt-based at 13.4/s (the same curve at 60 fps). Pitch
            // from d(spd)/dt of the NORMALIZED spd over PITCH_ACCEL_NORM 0.8,
            // dive gated on real brake (×3, saturates at 1/3 pedal), damped at
            // PITCH_RATE 6/s.
            //
            // The BODY leans, the wheels do NOT: a car banking into a corner
            // rolls on its springs while its tyres stay planted. The JS gets
            // that by reparenting the four wheel nodes (and any exposed axle
            // rod) off the body onto the car group before rolling the body.
            // Here the whole asset hangs off one root transform, so instead
            // the root carries the lean and each wheel's local transform
            // cancels it back out (`bodyRot` below) — the wheel nodes are
            // direct children of the body node with an IDENTITY local frame in
            // every kit GLB, so the plain inverse is the right cancel. Leaning
            // the wheels too was the "whole car tilts on steering" tell.
            mat4f bodyRot{};    // R: the lean/dive the body wears
            mat4f popScale{};   // S: monster morph spring (uniform, commutes)
            if (mCarWheels.size() > i) {
                CarWheels& w = mCarWheels[i];
                w.lean += (c.steer * 0.05f - w.lean)
                        * (1.0f - std::exp(-13.4f * input.dt));
                const float dspd = (c.spd - w.prevSpd) / std::max(input.dt, 1e-3f);
                w.prevSpd = c.spd;
                const float pitchAmt = std::max(-1.0f, std::min(1.0f, dspd / 0.8f));
                w.accelNorm = pitchAmt > 0 ? pitchAmt : 0;
                const float diveGate = std::max(c.sand, std::min(1.0f, c.brake * 3.0f));
                const float pitchTarget = -pitchAmt
                        * (pitchAmt < 0 ? 0.08f * diveGate : 0.03f);
                w.pitch += (pitchTarget - w.pitch)
                        * (1.0f - std::exp(-6.0f * input.dt));
                bodyRot = mat4f::rotation(w.pitch * w.pitchSign, float3{ 1, 0, 0 })
                        * mat4f::rotation(w.lean, float3{ 0, 0, 1 });
                // Morph pop (MonsterRig): on a monster edge the WHOLE rig
                // (chassis + grafted body — this pose feeds both) springs
                // 0.5→1 over POP_TIME 0.34 s with the 1.70158 ease-out-back
                // overshoot. (The JS shrink-out animates the outgoing rig,
                // which here parks instantly — both edges pop in.)
                const bool monNow = c.monster > 0.5f;
                if (monNow != w.monsterOn) w.popT = 0.34f;
                w.monsterOn = monNow;
                if (w.popT > 0) {
                    w.popT -= input.dt;
                    const float t = 1.0f - std::max(0.0f, w.popT) / 0.34f;
                    const float u = t - 1.0f;
                    const float k = 1.70158f;
                    const float s = 0.5f + 0.5f * (1.0f + u * u * ((k + 1) * u + k));
                    popScale = mat4f::scaling(float3{ s });
                }
            }
            // Flat = road-aligned, no lean (the monster chassis and its tyres
            // ride this); pose = the leaning body the car model wears.
            const mat4f flat = base * popScale;
            mat4f pose = base * bodyRot * popScale;
            // bodyRot is a product of two rotations, so its inverse is its
            // transpose. filament's inverse() is the general pivoting
            // Gauss-Jordan (~1.4 µs in wasm); the transpose is a few loads.
            const mat4f bodyRotInv = transpose(bodyRot);
            // Monster occlusion fade — SceneRenderer's _monsterBlocksView rule
            // verbatim: in front of the camera, nearer than that cell's own
            // car, and within MONSTER_BLOCK_DIST (3.0) of it. The JS ghosts it
            // PER CELL, and so do we: the test runs per view into a bitmask and
            // the per-view pass below swaps solid/ghost between render() calls
            // (single-threaded, so each cell sees its own state — the same
            // trick the cloud billboards use). A global swap used to ghost the
            // truck in every cell, including its own driver's.
            uint32_t blockMask = 0;
            if (c.monster > 0.5f && input.viewCount > 0) {
                const TtpViewInput* vws = ttp_frame_views(&input);
                const TtpVec3 mon{ carPos.x, carPos.y, carPos.z };
                for (uint32_t vi = 0; vi < input.viewCount; vi++) {
                    const int own = vws[vi].car;
                    if (own < 0 || own == (int) i || own >= (int) nCars) continue;
                    const TtpVec3 camP{ vws[vi].world[12], vws[vi].world[13], vws[vi].world[14] };
                    if (ttp_monster_ghosted(mon, camP, &cars[own])) blockMask |= (1u << vi);
                }
            }
            const bool isMonster = c.monster > 0.5f
                    && mMonsterInstances.size() > i && mMonsterInstances[i];
            // MonsterRig graft: the kit chassis (cab collapsed) rides the pose;
            // the player's own car body — WHEELS STRIPPED — seats the cab slot,
            // bottom-aligned to the slot floor plus MOUNT_LIFT. (The old code
            // lifted the whole car, own wheels and all, by a flat 0.42.)
            //
            // The rig rides FLAT: the JS grafts the body in as a child node and
            // leans only that, so the truck's own chassis and fat tyres stay
            // planted. The graft's lean therefore composes AFTER the mount —
            // it pivots about the cab slot, not about the car's road origin.
            //
            // Drawn at the footprint's length (mMonsterHalfLen), the grafted
            // body with it — the body first fitted to the truck
            // (monsterBodyScale, measured at load with the mount).
            mat4f rigPose = flat;
            if (isMonster) {
                CarWheels& w = mCarWheels[i];
                w.rigScale = mMonsterHalfLen > 0 ? c.halfLen / mMonsterHalfLen : 1;
                rigPose = flat * mat4f::scaling(float3{ w.rigScale });
                pose = rigPose * mat4f::translation(w.monsterMount)
                     * mat4f::scaling(w.monsterBodyScale) * bodyRot;
            } else if (c.monster > 0.5f && (mMonsterInstances.size() <= i || !mMonsterInstances[i])) {
                pose = pose * mat4f::scaling(float3{ 1.45f, 1.35f, 1.45f }); // no GLB fallback
            }
            // Solid placement now; the per-view pass re-swaps the blocked cells.
            //
            // The monster rig, its ghost and the car's own ghost only exist for
            // one item, so they live OUT of the scene until this car actually
            // needs them (setInstanceInScene / setAssetInScene are edge
            // triggered). Parking them underground instead cost ~78 prepare
            // slots per cell, every frame, for a race in which nobody picks the
            // truck up. `wantGhosts` is deliberately the whole frame's worth:
            // the per-cell pass below decides WHICH cells see the ghost, but
            // membership has to cover any cell that might.
            const bool wantGhosts = isMonster && blockMask != 0;
            if (mMonsterIn.size() > i) {
                setInstanceInScene(mMonsterInstances.size() > i ? mMonsterInstances[i] : nullptr,
                        mMonsterIn[i], isMonster);
            }
            if (mMonsterGhostIn.size() > i) {
                setInstanceInScene(mMonsterGhostInstances.size() > i ? mMonsterGhostInstances[i] : nullptr,
                        mMonsterGhostIn[i], wantGhosts);
            }
            if (mCarGhostIn.size() > i) {
                setAssetInScene(mCarGhostAssets.size() > i ? mCarGhostAssets[i] : nullptr,
                        mCarGhostIn[i], wantGhosts);
            }
            if (isMonster && mMonsterInstances.size() > i && mMonsterInstances[i]) {
                tcm.setTransform(tcm.getInstance(mMonsterInstances[i]->getRoot()),
                        rigPose);
            }
            tcm.setTransform(tcm.getInstance(mCarAssets[i]->getRoot()),
                    pose);
            if (mMonsterViews.size() > i) {
                MonsterView& mv = mMonsterViews[i];
                mv.on = isMonster;
                mv.mask = blockMask;
                mv.rig = rigPose;
                mv.body = pose;
            }
            // Wheel cosmetics (SceneRenderer's readability numbers): roll from
            // the car's REAL travel this frame (ds/r × WHEEL_SPIN_SCALE — the
            // marshalled spd is NORMALIZED and can't drive it), fronts yaw
            // ±0.5 rad with steerYaw. Teleport-sized jumps don't spin the wheels.
            //
            // WHEEL_SPIN_SCALE is the WHOLE readability slowdown and the only
            // place one belongs: the radius it divides by is the measured one
            // (wheelRadiusFor), so this constant reads straight — the wheels
            // turn at two fifths of the rate the ground speed really implies.
            // Spinning them true strobes against the frame rate, which reads
            // as wheels that stall or run backwards. 0.5 was auditioned and
            // rejected on look; the slower wheel is the one that reads.
            if (mCarWheels.size() > i) {
                constexpr float WHEEL_TURN_MAX = 0.5f;
                constexpr float WHEEL_SPIN_SCALE = 0.4f;
                constexpr float ROLL_SEG_MAX = 1.5f;
                CarWheels& w = mCarWheels[i];
                // The WHOLE distance travelled, signed by whether it was
                // forward — a sideways slide still turns the wheels, so this
                // is a length rather than a projection onto fwd.
                float ds = 0;
                if (w.hasLastPos) {
                    const float3 d = carPos - w.lastPos;
                    ds = std::copysign(length(d), dot(d, fwd));
                }
                w.lastPos = carPos;
                w.hasLastPos = true;
                w.lastDs = ds; // the boost streaks cycle at this real travel speed
                // While the monster is up its own fat tyres are the ones on the
                // ground, so the roll accumulates at THEIR radius (the JS swaps
                // c.wheelRadius to the rig's for the same reason).
                const float radius = wheelRadiusFor(w, isMonster);
                if (std::fabs(ds) < ROLL_SEG_MAX) {
                    // Wrapped to (−π, π] so the accumulator cannot drift into
                    // the range where a float has no precision left for a
                    // small step. remainder() IS that wrap — it subtracts the
                    // NEAREST multiple, where fmod subtracts toward zero and
                    // needs a second pass to lift the negative half.
                    w.roll = std::remainder(
                            w.roll + (ds / radius) * WHEEL_SPIN_SCALE,
                            2.0f * (float) M_PI);
                }
                // Steer yaw is about the wheel's local +Y, and the pose's
                // half-turn is ITSELF about Y — so unlike the roll axis, this
                // one is NOT flipped and takes the JS's angle as-is. Negating
                // it steered the front wheels the wrong way.
                // The angle comes off `steerYaw`, not `steer`: the sim turns by
                // |s|^STEER_EXPO, so the raw tilt has the wheels leading the car
                // everywhere but the two ends. Full lock is untouched (both are
                // 1 there); this only takes the slack out of the middle.
                // ttp_render.h has why the ANGLE itself stays exaggerated.
                // A phone's steer lands at the wire rate, so the raw value is a
                // staircase the render frame rate makes visible on the wheels.
                // Damp toward it with a ~50 ms time constant — enough to bridge
                // one input interval — dt-based like `lean` above so the lag
                // doesn't double at 30 fps. Purely cosmetic: the sim keeps
                // turning by the raw value.
                w.steerYawS += (c.steerYaw - w.steerYawS)
                        * (1.0f - std::exp(-20.0f * input.dt));
                const float yaw = w.steerYawS * WHEEL_TURN_MAX;
                const mat4f rollM = mat4f::rotation(w.roll * w.rollSign, float3{ 1, 0, 0 });
                const mat4f steerRoll = mat4f::rotation(yaw, float3{ 0, 1, 0 }) * rollM;
                // ── SUSPENSION TRAVEL ───────────────────────────────────────
                // The body wears the best-fit plane; each wheel takes the bit
                // of the deck that plane could not reach. This is not polish —
                // it is the only thing that CAN close the gap: where the deck
                // twists inside one wheelbase the four contacts are not
                // coplanar (TrackBin's ruled-surface note), so a rigid axle set
                // must leave a corner in the air however the body is posed.
                //
                // Undamped, like the seat above: the contact is a smooth
                // function of the pose, so a spring here would only add lag and
                // a state that can ring. The clamp is a guard against a
                // pathological deck, not a suspension rate — if it ever
                // saturates in ordinary racing, the fit is what to look at.
                //
                // Written into the node's LOCAL translation, which lives inside
                // the asset's own scaled hierarchy, hence assetScale; and its
                // +Y survives the pose's half-turn about Y untouched. It goes in
                // before bodyRotInv, so the travel direction is lean-cancelled
                // with the wheel and stays along the car's own up.
                constexpr float TRAVEL_MAX = 0.08f;
                float travelLocal[4] = { 0, 0, 0, 0 };
                // `seated` already implies the wheel offsets were measured —
                // the fit above cannot run without them.
                if (seated) {
                    for (int k = 0; k < 4; k++) {
                        const float3 seat = carPos - up * c.air
                                + right * w.wheelOff[k].x + fwd * w.wheelOff[k].z;
                        const float t = dot(wheelDeck[k] - seat, up)
                                - std::min(w.droop, c.air);
                        travelLocal[k] = std::min(TRAVEL_MAX, std::max(-TRAVEL_MAX, t))
                                / std::max(1e-4f, w.assetScale);
                    }
                }
                // MonsterRig strips the car's own wheels (and any exposed axle
                // rod) before grafting the body onto the monster chassis — so
                // collapse them while the transform is up, or the little tyres
                // hang in mid-air beside the big ones.
                const auto spin = [&](utils::Entity e, const float3& t, const mat4f& r,
                        float dy) {
                    if (e.isNull()) return;
                    mat4f local = isMonster ? mat4f::scaling(float3{ 1e-4f }) : r;
                    local[3] = float4{ t + float3{ 0, dy, 0 }, 1 };
                    // …and undo the body's lean/dive: the root above carries it,
                    // but tyres stay planted on the road (see `bodyRot`).
                    tcm.setTransform(tcm.getInstance(e), bodyRotInv * local);
                };
                spin(w.fl, w.flT, steerRoll, travelLocal[0]);
                spin(w.fr, w.frT, steerRoll, travelLocal[1]);
                spin(w.bl, w.blT, rollM, travelLocal[2]);
                spin(w.br, w.brT, rollM, travelLocal[3]);
                // The axle ROD spans both rear wheels, so it can only follow
                // their mean — an axle is not a wheel and has nowhere else to
                // go once they part.
                if (!w.axle.isNull()) {
                    spin(w.axle, w.axleT, mat4f{},
                            (travelLocal[2] + travelLocal[3]) * 0.5f);
                }
                // …and the rig's own wheels, which are the ones actually
                // touching the road while the monster is up. Same roll clock,
                // this rig's axis sign, and nothing to collapse.
                if (isMonster && mMonsterWheels.size() > i) {
                    const MonsterWheels& mw = mMonsterWheels[i];
                    const mat4f mRoll = mat4f::rotation(w.roll * mw.rollSign, float3{ 1, 0, 0 });
                    const mat4f mSteer = mat4f::rotation(yaw, float3{ 0, 1, 0 }) * mRoll;
                    const auto turn = [&](utils::Entity e, const float3& t, const mat4f& r) {
                        if (e.isNull()) return;
                        mat4f local = r;
                        local[3] = float4{ t, 1 };
                        tcm.setTransform(tcm.getInstance(e), local);
                    };
                    turn(mw.fl, mw.flT, mSteer);
                    turn(mw.fr, mw.frT, mSteer);
                    turn(mw.bl, mw.blT, mRoll);
                    turn(mw.br, mw.brT, mRoll);
                }
            }
        } else if (!mCars[i].entity.isNull()) {
            tcm.setTransform(tcm.getInstance(mCars[i].entity), m);
        }
        // Ground shadow: the car's shadow pass (placeCarShadow), laid on
        // the deck it sits on (bank, hill, loop deck) and spun by the spin-out
        // whirl so the shape tracks the car. A monster keeps the CAR's shadow,
        // one step larger.
        {
            const mat4f bm = (c.spin != 0)
                    ? m * mat4f::rotation(c.spin, float3{ 0, 1, 0 })
                    : m;
            float sx = 1, sz = 1;
            const bool monsterBlob = c.monster > 0.5f && mCarWheels.size() > i;
            if (monsterBlob) {
                // The CAR's own shadow, wider at the wheels and barely
                // longer — simple, by the user's call, with the two factors
                // set from the truck's measured footprint (TtpRenderer.h).
                sx = kMonsterShadowScaleW * mCarWheels[i].rigScale;
                sz = kMonsterShadowScaleL * mCarWheels[i].rigScale;
            }
            // Load shift: the harder the body pitches, the closer the chassis
            // presses to the road (JS aoMat.opacity = 0.55 + AO_LOAD_GAIN·k).
            // Carried across as the RELATIVE gain it was, 0.08/0.55, so it still
            // deepens the blob by 15% at full pitch now that the base opacity
            // comes from the light rig instead of from that 0.55.
            const float load = mCarWheels.size() > i
                    ? std::min(1.0f, std::fabs(mCarWheels[i].pitch) / 0.08f) : 0.0f;
            // The car's spot on the deck, shared with the boost disc below:
            // both decals hang off the same origin and the same road frame.
            // It comes from the SIM now (ttp_render.h), not from projecting the
            // rendered position back onto the ribbon — the sim knows it exactly
            // and a projection could only lose precision and add a discrete
            // pick. Wrapped here because the decal arrays are periodic in s.
            carS = std::fmod(c.trackS, mTrack->length);
            if (carS < 0) carS += mTrack->length;
            carLat = c.trackLat;
            // The skid trails still project (they stamp into uv0's own field,
            // kinks and all) and seeded their ring hint off this car's. Keep
            // that seed alive now that the car itself does not project.
            if (mDecalProjHint.size() <= i) mDecalProjHint.resize(i + 1, -1);
            mDecalProjHint[i] = mTrack->ringHint(carS);
            if (!mRoadChunks.empty() && mCarShadowMi) {
                // ON THE ROAD'S OWN SURFACE (vshadow.mat): the strip sits on
                // the deck's own planes, biased toward the eye by a fraction
                // of its distance, so a tyre in front wins the depth test and
                // nothing floats.
                const float fw = mCarWheels.size() > i ? mCarWheels[i].footW : 0.95f;
                const float fl = mCarWheels.size() > i ? mCarWheels[i].footL : 2.0f;
                // The stamp quad's halves in the CAR's frame: forward, right.
                // Off the deck the shadow pales by up to AIR_SHADOW_FADE and
                // spreads by up to AIR_SHADOW_SPREAD, all of it by AIR_LOOK_H
                // up: the cue that says how high a car is.
                constexpr float AIR_LOOK_H = 0.5f, AIR_SHADOW_FADE = 0.3f, AIR_SHADOW_SPREAD = 0.1f;
                const float lift = std::min(1.0f, c.air / AIR_LOOK_H);
                const float spread = 1.0f + AIR_SHADOW_SPREAD * lift;
                const float halfF = fl * sz * spread * mShadowTune.size * mShadowTune.overscan * 0.5f;
                const float halfR = fw * sx * spread * mShadowTune.size * mShadowTune.overscan * 0.5f;
                // Heading against the track frame at carS. `bm` already carries
                // the spin-out whirl, so the shadow keeps whirling.
                const TrackBin::Sample f0 = mTrack->frameAt(carS);
                const float3 fwdW = bm[2].xyz;
                float cs = dot(f0.tangent(), fwdW), sn = dot(f0.lat, fwdW);
                const float nl = std::sqrt(cs * cs + sn * sn);
                if (nl > 1e-5f) { cs /= nl; sn /= nl; } else { cs = 1; sn = 0; }
                // THE STAMP IS LAID FROM THE PLANE THE CAR SITS ON: the best
                // fit through its own four wheel contacts, not the track
                // frame's tangent plane at the centreline. On a flat or purely
                // banked deck the two are the same plane; where the deck
                // crests or twists they are not, and the seating above has
                // already paid for the probes.
                const float3 aUp = seated ? up : f0.up;
                const float3 aPos = seated ? seatMid : (f0.pos + f0.lat * carLat);
                float3 wF = fwdW - aUp * dot(fwdW, aUp);
                wF = length(wF) > 1e-5f ? normalize(wF)
                                        : normalize(f0.tangent() * cs + f0.lat * sn);
                const float3 wR = normalize(cross(aUp, wF));
                // Load shift folded into the stamp's peak alpha, one
                // expression for the CPU entry and the pass.
                const float blobA = mTrack->carShadowOpacity
                        * (1.0f + mShadowTune.loadGain * load)
                        * (1.0f - AIR_SHADOW_FADE * lift);
                // Gated by the decal ablation arm and its blob sub-arm: a
                // slot left unplaced draws nothing, so the arm prices the
                // whole channel. THE CAR'S OWN FIT, not one shape for the
                // field: the roster models share a bounding box, so
                // this is the only place they can be told apart.
                if ((mRoadMask & kFeatRoadDecals)
                        && !(mDecalDebug & kDebugNoDecalBlob)) {
                    placeCarShadow(i, aPos, wF, wR, halfF, halfR, carS, blobA,
                            carShadowFitFor(i), draw);
                }
            }
        }
        // Cycle the boost wind past the body at the car's travel speed, dimmed
        // and shortened by its kind's level (TtpRenderer.h, WindKnob). The
        // per-view pass aims the billboards.
        if (mStreaks.size() >= (i + 1) * 4 && mStreakSeed.size() > i) {
            const bool itemOrPad = !mWindHoldAll && c.boostMul > 1.001f;
            const auto& W = kWindAuthored[itemOrPad ? kWindBoost : kWindDrift];
            const float level = mWindHoldAll ? 1.0f
                    : itemOrPad ? std::min(1.0f, (c.boostMul - 1.0f) / 0.6f) : c.driftWind;
            // A LITE SPLIT draws each cell's own car's wind only, and none for
            // a car no cell follows (orientCellBillboards parks the rest per
            // cell): with every car's wind on, all of it in every cell cost the
            // Fire TV Stick ~1.1 fps and ~3 ms of GPU p95 at 4P, the Streamer
            // ~0.6 ms, and 2P nothing measurable (2026-11-30, TTP_DEBUG_WIND_HOLD).
            bool followed = !mWindOwn;
            for (uint32_t v = 0; !followed && v < input.viewCount; v++) {
                const int32_t vc = ttp_frame_views(&input)[v].car;
                followed = vc < 0 || (uint32_t) vc == i;
            }
            const bool on = followed && level > 0;
            const mat4f mInv = on ? inverse(m) : mat4f{};
            const uint32_t rgb = W[kWindTint] < 0 ? mBoostStreakRgb
                    : packAbgr(srgbUnit((uint32_t) W[kWindTint]), 0.0f);
            CarWheels* cwp = mCarWheels.size() > i ? &mCarWheels[i] : nullptr;
            const float dtc = std::max(input.dt, 1e-3f);
            const float travel = cwp ? std::min(std::fabs(cwp->lastDs), 1.5f) : 0.0f;
            const float wspd = (cwp ? travel / dtc + 3.0f : 8.0f) * W[kWindSpeed];
            const bool trail = W[kWindTrail] >= 0.5f;
            const float strength = W[kWindOpacityEnd]
                    + (W[kWindOpacity] - W[kWindOpacityEnd]) * std::pow(level, W[kWindCurve]);
            const float lengthScale = W[kWindLenEnd] + (W[kWindLenFull] - W[kWindLenEnd]) * level;
            const float fw = cwp ? cwp->footW : 0.95f;
            uint32_t& sr = mStreakSeed[i];
            const auto rnd = [&]() {
                sr = sr * 1664525u + 1013904223u;
                return (float) ((double) sr / 4294967296.0);
            };
            constexpr float FRONT = kWindFront, BACK = kWindBack, SPAN = FRONT - BACK;
            // In from FRONT to its brightest at `peak`, out from there to BACK.
            const float peak = std::min(FRONT - 0.05f, std::max(BACK + 0.05f, W[kWindPeak]));
            for (int s = 0; s < 4; s++) {
                Streak& st = mStreaks[i * 4 + s];
                Mesh& sm = mStreakMeshes[i * 4 + s];
                if (sm.entity.isNull()) continue;
                float alpha = 0;
                if (!on) {
                    st.dead = true;
                } else {
                    if (st.dead) {
                        const float z = rnd();
                        // A partial kick can end before a streak spawned ahead
                        // reaches the car. Start drift wind beside the car.
                        st.z = itemOrPad ? FRONT + z * SPAN * 0.8f : FRONT - SPAN * (0.15f + 0.35f * z);
                        const bool randomLeft = rnd() < 0.5f;
                        // Keep some wind visible beyond the tyres on both sides.
                        const bool left = itemOrPad ? randomLeft : (s & 1) == 0;
                        st.x = (left ? -1.0f : 1.0f) * (W[kWindOut] + rnd() * W[kWindJitter]) * fw;
                        st.y = W[kWindLift] + rnd() * W[kWindLiftSpread];
                        st.len = 0.6f + rnd() * 0.5f;
                        st.dead = false;
                        st.basis = m;
                        st.basisInv = mInv;
                    }
                    // Where it is along the car now. A trailing streak moves
                    // through the air in the frame it was born in, so the car
                    // turns away from it rather than swinging it round.
                    float zc;
                    if (trail) {
                        st.z -= wspd * input.dt - travel;
                        const float4 w = st.basis * float4{ st.x, st.y, st.z, 1 };
                        zc = dot(w.xyz - m[3].xyz, m[2].xyz);
                    } else {
                        st.basis = m;
                        st.basisInv = mInv;
                        st.z -= wspd * input.dt;
                        zc = st.z;
                    }
                    if (zc < BACK) {
                        st.dead = true;
                    } else {
                        const float p = zc >= peak ? (FRONT - zc) / (FRONT - peak)
                                                   : (zc - BACK) / (peak - BACK);
                        alpha = std::sin(0.5f * (float) M_PI * std::min(1.0f, std::max(0.0f, p)))
                                * 0.15f * strength;
                        st.drawLen = st.len * lengthScale;
                        st.width = W[kWindWidth];
                    }
                }
                // No mesh samples the buffer while absent. Leave the last
                // upload cached until the next visible colour or opacity.
                if (st.dead || alpha <= 0.0f) {
                    setMeshInScene(sm, false);
                    continue;
                }
                if (!draw) continue;
                if (alpha != st.alpha || rgb != st.rgb) {
                    // Keep the baked feathering; only the tint and opacity change.
                    st.alpha = alpha;
                    st.rgb = rgb;
                    const float k2 = std::min(1.0f, std::max(0.0f, alpha));
                    for (size_t vi = 0; vi < sm.verts.size() && vi < sm.local.size(); vi++) {
                        const uint32_t au = (uint32_t) std::lround(sm.local[vi].a * k2);
                        sm.verts[vi].abgr = rgb | (au << 24);
                    }
                    if (st.ringVbs.empty()) {
                        sm.vb->setBufferAt(*mEngine, 0, VertexBuffer::BufferDescriptor(
                                sm.verts.data(), sm.verts.size() * sizeof(Vertex), nullptr));
                    } else {
                        // THE RING (Vulkan): a buffer written every frame is
                        // still held by the last frame's command buffer, so
                        // Filament stages the write — a copy and a barrier at
                        // the head of the frame — where a buffer no unfinished
                        // command buffer holds takes the staging bypass's
                        // memcpy (TtpRenderer.cpp). Each write moves to the
                        // next slot, uploads the WHOLE array from that slot's
                        // own bytes, and re-points the one primitive at it.
                        // Two things keep a reused slot free, as the cell
                        // Views' ring (ensureCells) relies on:
                        //   (a) every streak write is here, ahead of
                        //       beginFrame, with no flush, readPixels or fence
                        //       before the cell passes, so a drawn frame's
                        //       write and its draws are normally one command
                        //       buffer (the driver's own tick flushes inside
                        //       beginFrame after two skipped frames);
                        //   (b) a slot is written again only after n-1 later
                        //       writes, at most one per frame, so its last
                        //       draw is at least n frames old — and its bytes
                        //       stay untouched until then, so a driver thread
                        //       a frame behind still uploads this frame's
                        //       alpha (the one-slot path rewrites sm.verts
                        //       under it).
                        // An undrawn or skipped frame only lets a slot go idle
                        // sooner. (b) is what makes the memcpy safe: Filament's
                        // in-use test sees only the command buffer that WROTE
                        // a buffer, never a later one that merely drew it.
                        st.ringAt = (st.ringAt + 1) % (uint32_t) st.ringVbs.size();
                        std::vector<Vertex>& rv = st.ringVerts[st.ringAt];
                        std::copy(sm.verts.begin(), sm.verts.end(), rv.begin());
                        VertexBuffer* const vb = st.ringVbs[st.ringAt];
                        vb->setBufferAt(*mEngine, 0, VertexBuffer::BufferDescriptor(
                                rv.data(), rv.size() * sizeof(Vertex), nullptr));
                        auto& rcm = mEngine->getRenderableManager();
                        rcm.setGeometryAt(rcm.getInstance(sm.entity), 0,
                                RenderableManager::PrimitiveType::TRIANGLES,
                                vb, sm.ib, 0, sm.idx.size());
                    }
                }
                setMeshInScene(sm, true);
            }
        }
        // Boost pool: the JS breathes both the opacity (min(0.85, 0.7 + k·0.3)
        // × pulse) and the radius ((footW+footL)/2 × (1.25 + k·1.4) × 0.5).
        // SHADED INTO THE ROAD: the aura's fragment IS a road fragment, at the
        // road's own depth, so there is no lift, no chord sag to clear and no
        // render order to get wrong. Into the held-back aura list (see
        // auraDecals in render(), which has the compositing order and why).
        if (draw && c.boostMul > 1.001f) {
            const float k = c.boostMul - 1.0f;
            const float pulse = 0.9f + 0.1f * std::sin(mTime * 11.0f);
            const float sc = (1.25f + k * 1.4f) * (0.94f + 0.08f * pulse);
            const float fw = mCarWheels.size() > i ? mCarWheels[i].footW : 0.95f;
            const float fl = mCarWheels.size() > i ? mCarWheels[i].footL : 2.0f;
            const float outerR = (fw + fl) * 0.5f * sc * 0.5f;
            // 0.55/0.70, down from 0.70/0.85: the aura composites OVER the
            // blob now, and at the blob's die-cut depth a near-opaque aura
            // read as the shadow vanishing under boost. This is the point
            // where the glow reads AND the shadow ghosts through it.
            float alpha = std::min(0.70f, 0.55f + k * 0.3f) * pulse;
            // The JS alpha holds a 0.7 floor right down to the gate above, and
            // as a decal that reads worse than the mesh it mirrors: the mix
            // REPLACES what is under it, so when the sim's linear fade crossed
            // 1.001 a ~0.7-alpha disc vanished in ONE frame — a hard blink at
            // every boost's end, most visible where launch-pad boosts die in a
            // pack. Ramp the last stretch of the fade (k 0.12 -> 0 = the final
            // quarter second at BOOST_FADE 0.5) to zero instead; above that the
            // look is untouched.
            alpha *= std::min(1.0f, k * (1.0f / 0.12f));
            addDeckDecal(carS, carLat, outerR, outerR, mBoostDiskLin, alpha,
                    0.72f, 0.94f, true, &auraDecals);
        }
    }
}

void TtpRenderer::renderWorld(const TtpFrameInput& input, const TtpCarInput* cars,
        uint32_t nCars, const std::vector<float3>& carPosW, std::vector<DeckDecal>& auraDecals, bool draw) {
    auto& tcm = mEngine->getTransformManager();

    // Clouds drift slowly east, wrapping outside the playfield. The JS drifts
    // 0.7 u/s in AUTHORED space (r ≈ 180–294) and wraps at ±300; these clouds
    // were pushed out by k = 405/r, so both the drift and the wrap scale by
    // the same k or the two panes' clouds shear apart over a race.
    // Cloud drift is CLOSED-FORM off the marshalled scene clock (x0 + 0.7·T,
    // wrapped over the 600u period) — incremental accumulation would carry a
    // phase offset from whenever this renderer booted vs the driving scene.
    // (mCloudPos holds the authored INITIAL; the per-view pass adds drift.)

    // The paper dart glides its lazy banked circle (stepPaperPlane), riding the
    // hill push-out like the balloon. (The birds and kites are SPRITES — they
    // re-aim per cell, down with the cloud billboards.)
    if (mTrack && !mPlane.entity.isNull()) {
        const TrackBin& t = *mTrack;
        const float ph = mTime * t.planeSpeed;
        float cx = std::cos(t.planeA0) * t.planeRc * mHillSf;
        float cz = std::sin(t.planeA0) * t.planeRc * mHillSf;
        float rb = t.planeRb;
        if (mRoom.z > mRoom.x) {   // indoors: round the middle of the room, clear of its walls
            cx = 0.5f * (mRoom.x + mRoom.z);
            cz = 0.5f * (mRoom.y + mRoom.w);
            rb = std::min(rb, 0.5f * std::min(mRoom.z - mRoom.x, mRoom.w - mRoom.y) - 12.0f);
        }
        const float3 p{ cx + std::cos(ph) * rb,
                        t.planeY + std::sin(ph * 2.1f) * 1.1f, // long shallow swoops
                        cz + std::sin(ph) * rb };
        const float yaw = std::atan2(-std::sin(ph), std::cos(ph));
        tcm.setTransform(tcm.getInstance(mPlane.entity),
                mat4f::translation(p) * mat4f::rotation(yaw, float3{ 0, 1, 0 })
                * mat4f::rotation(t.planeBank + std::sin(mTime * 0.7f) * 0.12f,
                        float3{ 0, 0, 1 })
                * mat4f::scaling(float3{ t.planeSize }));
    }

    // Props that carry a "spin" node turn it about its own origin: the toy
    // train walking its rails, and nothing else so far. One transform each, and
    // only for the props that have one — the list is empty in most scenes.
    if (!mPropSpins.empty()) {
        // ~10 s a lap of a 3.2-unit ring: a wind-up toy's trundle, not a train.
        const mat4f turn = mat4f::rotation(mTime * -0.62f, float3{ 0, 1, 0 });
        for (const utils::Entity e : mPropSpins) {
            const auto ti = tcm.getInstance(e);
            if (ti) tcm.setTransform(ti, turn);
        }
    }
    // The set pieces' moving parts (TtpRendererMotion.cpp).
    stepSetMovers(carPosW);

    // Chimney smoke: each puff rises, grows and dissolves over ~7 s, staggered
    // evenly and each taller than the gap to the next, so they overlap into one
    // gentle column leaning off with the breeze (spaced wider, they read as a
    // dotted line of blots). Billboarded toward this frame's first camera (they're tiny and
    // far; a per-cell re-aim isn't worth the extra state). Sized for a
    // chimney or a camp fire beside a 0.9 u car: a puff the size of the cabin
    // it rises from reads as a dark blot in the sky.
    if (!mSmoke.empty() && input.viewCount > 0) {
        const TtpViewInput& v0 = ttp_frame_views(&input)[0];
        const float3 camP{ v0.world[12], v0.world[13], v0.world[14] };
        for (size_t i = 0; i < mSmoke.size(); i++) {
            if (mSmoke[i].entity.isNull()) continue;
            const float k = mSmokeScale;
            float u, w, fade;
            float3 p;
            if (mSmokePeriod > 0) {
                // A gun's smoke: every period a flash at the muzzle (the
                // first puff, there for a tenth of a second) and the rest
                // burst from it together, each thrown a different way out
                // along the bore a stride or two, slow to a stop, swell, lift
                // a little and thin over two seconds; then nothing until the
                // next shot.
                constexpr float kBurst = 2.0f, kFlash = 0.1f;
                const float since = std::fmod(mTime, mSmokePeriod);
                u = std::min(1.0f, since / kBurst);
                const float far = (float) i / (mSmoke.size() - 1);
                const float out = 1 - (1 - u) * (1 - u) * (1 - u);
                p = mSmokeOrigin + mSmokeDir * (out * (0.25f + 1.3f * far) * k);
                p.y += (u * (0.3f + 0.4f * far) + std::sin(i * 2.1f) * 0.1f * out) * k;
                w = (0.4f + 0.25f * far + u * 0.7f) * k;
                fade = std::min(1.0f, u * 12) * std::sqrt(1 - u);
                if (i == 0) {
                    p = mSmokeOrigin + mSmokeDir * (0.2f * k);
                    w = 1.1f * k;
                    fade = since < kFlash ? 1.0f : 0.0f;
                }
            } else {
                u = std::fmod(mTime * 0.14f + (float) i / mSmoke.size(), 1.0f);
                p = float3{ mSmokeOrigin.x + (u * 0.6f
                                    + std::sin(mTime * 0.8f + i * 2.1f) * 0.06f) * k,
                            mSmokeOrigin.y + u * 2.0f * k, mSmokeOrigin.z };
                w = (0.5f + u * 1.0f) * k;
                // The JS fades the sprite's opacity; ours bakes alpha into the mesh,
                // so shrink to nothing at the ends instead (same read at this size).
                fade = std::min(1.0f, u * 5) * std::sqrt(1 - u);
            }
            const float yaw = std::atan2(camP.x - p.x, camP.z - p.z);
            tcm.setTransform(tcm.getInstance(mSmoke[i].entity),
                    mat4f::translation(p) * mat4f::rotation(yaw, float3{ 0, 1, 0 })
                    * mat4f::scaling(float3{ w * fade, w * 0.8f * fade, 1 }));
        }
    }

    // Kickable cones — TrackProps._stepCones, with the kick test upgraded from
    // that port's car-centre disc (r 0.7, which punted signs ~0.4 u off the
    // door panels) to the car's own oriented collision rectangle. A marker
    // standing within KICK_MARGIN of the body (on the SAME deck) is punted
    // away from the contact point; it arcs, tumbles, bounces off the local
    // road surface with friction, is shoved back inside the kerbs, and on
    // settling topples onto its side and stays down.
    if (!mConeStates.empty() && mTrack) {
        constexpr float KICK_MARGIN = 0.15f, KICK_Y = 1.0f, KICK_MIN = 2.5f, KICK_GAIN = 6.0f;
        constexpr float KICK_UP = 2.6f, GRAVITY = 16.0f, RESTITUTION = 0.42f;
        constexpr float FRICTION = 0.6f, SETTLE = 0.4f, TOPPLE = 7.0f;
        constexpr float EDGE_MARGIN = 0.35f, WALL_RESTITUTION = 0.5f;
        // Lowest point of the cone's silhouette under `q`, relative to its
        // origin: the minimum over the base rim and the apex (a cone touches
        // the ground nowhere else), matching the JS's sampled-vertex scan.
        const auto groundOffset = [](const ConeState& cs, const quatf& q) {
            float lo = 1e9f;
            for (int k = 0; k < 12; k++) {
                const float a = (float) k * (2.0f * (float) M_PI / 12);
                const float3 v{ std::cos(a) * cs.radius, cs.loY, std::sin(a) * cs.radius };
                lo = std::min(lo, (q * v).y);
            }
            lo = std::min(lo, (q * float3{ 0, cs.hiY, 0 }).y);
            return std::min(0.0f, lo);
        };
        // A cone lying on its side rests on its SLANT, so its axis pitches up
        // toward the base by ψ = asin(r / h): aim the axis along the lean with
        // the apex dipped ψ below horizontal.
        const auto coneFlatPose = [](const ConeState& cs) {
            const float3 axis = cs.quat * float3{ 0, 1, 0 };
            const float hl = std::sqrt(axis.x * axis.x + axis.z * axis.z);
            float dx, dz;
            if (hl > 1e-3f) { dx = axis.x / hl; dz = axis.z / hl; }
            else {
                const float sl = std::sqrt(cs.spinAxis.x * cs.spinAxis.x
                        + cs.spinAxis.z * cs.spinAxis.z);
                const float n = sl > 1e-6f ? sl : 1.0f;
                dx = cs.spinAxis.z / n; dz = -cs.spinAxis.x / n;
            }
            const float psi = std::asin(std::min(1.0f,
                    cs.radius / std::max(1e-3f, cs.hiY - cs.loY)));
            const float3 target{ dx * std::cos(psi), -std::sin(psi), dz * std::cos(psi) };
            return quatf::fromDirectedRotation(normalize(axis), normalize(target)) * cs.quat;
        };
        const auto rotateTowards = [](const quatf& q, const quatf& t, float maxAngle) {
            const float d = std::fabs(q.x * t.x + q.y * t.y + q.z * t.z + q.w * t.w);
            const float ang = 2.0f * std::acos(std::min(1.0f, d));
            if (ang < 1e-6f) return t;
            return normalize(slerp(q, t, std::min(1.0f, maxAngle / ang)));
        };
        for (size_t ci = 0; ci < mConeStates.size(); ci++) {
            ConeState& cs = mConeStates[ci];
            const bool isSign = mSignMeshes.size() > ci && !mSignMeshes[ci].entity.isNull();
            if (!isSign && (mConeInstances.size() <= ci || !mConeInstances[ci])) continue;
            auto inst = isSign ? tcm.getInstance(mSignMeshes[ci].entity)
                               : tcm.getInstance(mConeInstances[ci]->getRoot());
            if (!cs.airborne) {
                const bool toppling = cs.hasFlat;
                if (cs.hasFlat) {
                    cs.quat = rotateTowards(cs.quat, cs.flatTarget, TOPPLE * input.dt);
                    if (cs.hasRest) cs.pos.y = cs.restRoadY - groundOffset(cs, cs.quat);
                    const float d = std::fabs(cs.quat.x * cs.flatTarget.x
                            + cs.quat.y * cs.flatTarget.y + cs.quat.z * cs.flatTarget.z
                            + cs.quat.w * cs.flatTarget.w);
                    if (2.0f * std::acos(std::min(1.0f, d)) < 1e-3f) cs.hasFlat = false;
                }
                for (uint32_t i = 0; i < nCars && i < carPosW.size(); i++) {
                    const TtpCarInput& c = cars[i];
                    if (c.spd < 0.05f) continue; // a stationary car doesn't kick
                    const float dx = cs.pos.x - carPosW[i].x, dz = cs.pos.z - carPosW[i].z;
                    if (std::fabs(cs.pos.y - carPosW[i].y) >= KICK_Y) continue; // same deck only
                    // Marker origin in the car's body frame (XZ yaw only), then
                    // the closest point on its collision rectangle — the same
                    // clamp construction the sim's collidePole runs in reverse.
                    const float fl = std::sqrt(c.forward.x * c.forward.x
                            + c.forward.z * c.forward.z);
                    const float fn = fl > 1e-6f ? fl : 1.0f;
                    const float fx = c.forward.x / fn, fz = c.forward.z / fn;
                    const float lx = dx * fx + dz * fz;   // along the body
                    const float ly = -dx * fz + dz * fx;  // across it
                    const float qx = std::max(-c.halfLen, std::min(c.halfLen, lx));
                    const float qy = std::max(-c.halfWid, std::min(c.halfWid, ly));
                    const float ex = lx - qx, ey = ly - qy;
                    const float e2 = ex * ex + ey * ey;
                    // A marker wider than the margin (the beach's sign) is
                    // kicked from its own foot's edge.
                    const float reach = std::max(KICK_MARGIN, cs.radius);
                    if (e2 >= reach * reach) continue;
                    float dirx, dirz;
                    if (e2 < 1e-4f) {
                        // Origin inside the body: punt straight along the travel.
                        dirx = fx; dirz = fz;
                    } else {
                        // Away from the contact point, so a nose hit punts
                        // forward and a side-swipe shoves sideways.
                        const float len = std::sqrt(e2);
                        dirx = (ex * fx - ey * fz) / len;
                        dirz = (ex * fz + ey * fx) / len;
                    }
                    const float power = KICK_MIN + KICK_GAIN * c.spd;
                    cs.vel = { dirx * power, KICK_UP, dirz * power };
                    cs.spinAxis = normalize(float3{ -dirz, 0, dirx });
                    cs.spinRate = power * 2.2f;
                    cs.airborne = true;
                    cs.hasFlat = false; // re-kicked mid-topple → tumble afresh
                    break;
                }
                // A settled cone hasn't moved since its topple eased out — only
                // write the transform while something is actually changing (a
                // kick doesn't move it THIS frame; the airborne pass writes).
                if (toppling || !cs.posed) {
                    cs.posed = true;
                    tcm.setTransform(inst, mat4f::translation(cs.pos) * mat4f(cs.quat)
                    * mat4f::scaling(cs.scale));
                }
                continue;
            }
            cs.vel.y -= GRAVITY * input.dt;
            cs.pos += cs.vel * input.dt;
            cs.quat = normalize(quatf::fromAxisAngle(cs.spinAxis, cs.spinRate * input.dt)
                    * cs.quat);
            // Settle onto the road WHERE IT LANDED, not the spawn height: sample
            // the ribbon at the cone's current (s, lat) and use it for both the
            // floor and the kerb clamp.
            const float3 homeP = cs.home[3].xyz;
            const TrackBin::Sample f0 = mTrack->frameAt(cs.homeS);
            const float along = dot(cs.pos - homeP, f0.tangent());
            const TrackBin::Sample f = mTrack->frameAt(cs.homeS + along);
            const float latOff = dot(cs.pos - f.pos, f.lat);
            const float roadY = f.pos.y + f.lat.y * latOff;
            cs.restRoadY = roadY;
            cs.hasRest = true;
            const float gOff = groundOffset(cs, cs.quat);
            if (cs.pos.y + gOff <= roadY) {
                cs.pos.y = roadY - gOff;
                if (cs.vel.y < 0) cs.vel.y = -cs.vel.y * RESTITUTION;
                cs.vel.x *= FRICTION;
                cs.vel.z *= FRICTION;
                cs.spinRate *= FRICTION;
                if (cs.vel.y < SETTLE
                        && (cs.vel.x * cs.vel.x + cs.vel.z * cs.vel.z) < SETTLE * SETTLE) {
                    cs.vel = {};
                    cs.spinRate = 0;
                    cs.airborne = false;
                    cs.flatTarget = coneFlatPose(cs); // topple onto its side
                    cs.hasFlat = true;
                }
            }
            const float edge = f.width / 2 - EDGE_MARGIN;
            if (std::fabs(latOff) > edge) {
                const float sgn = latOff > 0 ? 1.0f : -1.0f;
                cs.pos += f.lat * (sgn * edge - latOff);
                const float vLat = dot(cs.vel, f.lat);
                if (vLat * sgn > 0) cs.vel += f.lat * (-vLat * (1 + WALL_RESTITUTION));
            }
            tcm.setTransform(inst, mat4f::translation(cs.pos) * mat4f(cs.quat)
                    * mat4f::scaling(cs.scale));
        }
    }

    // Ambient drift is entirely in vpoint.mat now (motion + the camera-box
    // wrap + both fades); its whole per-frame cost is the `time` uniform,
    // set in renderAmbient beside the sprite-size fit.

    // Furniture reconcile: boxes hide when collected (respawn = state flips
    // back), bananas place the first N pool entries at their track positions.
    // Idle motion (box spin + bob) runs on the marshalled scene clock (mTime,
    // set at the top of render()).
    if (mTrack) {
        // Gold emissive throb (TrackProps _stepBoxes): synchronized across
        // boxes — 0xffd23f at 0.16 + 0.18·(0.5 + 0.5·sin(4.5t)).
        if (!mBoxGlowMats.empty()) {
            // The pulse is quantized to 20 Hz steps: on a 0.7 Hz throb the
            // steps are invisible, and skipping the redundant writes is the
            // point — every setParameter dirties that instance's UBO for a
            // driver re-upload, per glow instance, per frame, for a value
            // that barely moved. A frozen clock (pause, bench) writes nothing.
            const float qt = std::floor(mTime * 20.0f) * (1.0f / 20.0f);
            const float pulse = 0.16f + 0.18f * (0.5f + 0.5f * std::sin(qt * 4.5f));
            if (pulse != mBoxGlowPulse) {
                mBoxGlowPulse = pulse;
                const float3 gold = srgbToLinear(0xffd23f) * pulse;
                // mBoxGlowMats holds every emissive-bearing instance across both
                // pools (the fade twins carry it too, or a box would drop its glow
                // on the frame it is grabbed — the one frame anyone is looking at
                // it), resolved once at load rather than string-probed here.
                for (MaterialInstance* gm : mBoxGlowMats) gm->setParameter("emissiveFactor", gold);
            }
        }
        const uint32_t* boxStates = ttp_frame_box_states(&input);
        const uint32_t nBoxes = std::min<uint32_t>(input.boxCount,
                (uint32_t) std::min(mBoxInstances.size(), mBoxXf.size()));
        if (mBoxCollectT.size() < nBoxes) mBoxCollectT.assign(nBoxes, 0.0f);
        if (mBoxPrevAvail.size() < nBoxes) mBoxPrevAvail.assign(nBoxes, 1);
        // Collect burst (TrackProps): a grabbed box GROWS (→2.1×) while it fades,
        // spinning up 2.2×. That is the authored beat, and it can finally be
        // rendered as authored — the BLEND twin carries the alpha the solid
        // instance has no channel for, so the growth reads as a poof dispersing
        // instead of a box inflating in the road. The old `pop` tail is gone
        // with it: it only ever existed to stand in for this alpha.
        constexpr float POOF = 0.2f;
        for (uint32_t i = 0; i < nBoxes; i++) {
            auto inst = tcm.getInstance(mBoxInstances[i]->getRoot());
            gltfio::FilamentInstance* fadeInst =
                    mBoxFadeInstances.size() > i ? mBoxFadeInstances[i] : nullptr;
            const bool avail = boxStates[i] != 0;
            // With no BLEND twin there is nothing to fade, and a grow with no
            // fade is the box inflating — so skip the burst and just go.
            if (!avail && mBoxPrevAvail[i]) mBoxCollectT[i] = fadeInst ? POOF : 0.0f;
            mBoxPrevAvail[i] = avail ? 1 : 0;
            // Hover: the box's BASE floats BOX_FLOAT 0.18 over the deck and
            // bobs ±BOX_BOB_AMP 0.07 at ω 3.0 with the 0.9·i phase stagger.
            const float bob = 0.18f + 0.07f * std::sin(mTime * 3.0f + 0.9f * i);
            const mat4f hover = mBoxXf[i] * mat4f::translation(float3{ 0, bob, 0 });
            // A collected box LEAVES the scene (and its fade twin only enters
            // it for the poof) — membership, not an underground park.
            const bool poofing = !avail && mBoxCollectT[i] > 0 && fadeInst;
            if (mBoxIn.size() > i) {
                setInstanceInScene(mBoxInstances[i], mBoxIn[i], avail);
            }
            if (fadeInst && mBoxFadeIn.size() > i) {
                setInstanceInScene(fadeInst, mBoxFadeIn[i], poofing);
            }
            if (poofing) {
                mBoxCollectT[i] = std::max(0.0f, mBoxCollectT[i] - input.dt);
                const float alpha = mBoxCollectT[i] / POOF;      // 1 → 0
                const float grow = 1.0f + (1.0f - alpha) * 1.1f; // 1 → 2.1
                // The idle angle plus the extra spin since the grab, so the
                // twin takes over at the solid box's own yaw; a spin-up phased
                // off the clock alone snaps the box round on the grab frame.
                const float since = POOF - mBoxCollectT[i];
                const float yaw = mTime * 1.6f + since * 1.6f * (2.2f - 1.0f);
                tcm.setTransform(tcm.getInstance(fadeInst->getRoot()),
                        hover * mat4f::rotation(yaw, float3{ 0, 1, 0 })
                        * mat4f::scaling(float3{ mBoxScale * grow }));
                MaterialInstance* const* mats = fadeInst->getMaterialInstances();
                for (size_t mi = 0; mi < fadeInst->getMaterialInstanceCount(); mi++) {
                    if (mats[mi]->getMaterial()->hasParameter("baseColorFactor")) {
                        mats[mi]->setParameter("baseColorFactor",
                                math::float4{ kBoxTintFactor, alpha });
                    }
                }
            } else if (avail) {
                mBoxCollectT[i] = 0;
                // Idle (TrackProps _stepBoxes): spin 1.6 rad/s in unison.
                tcm.setTransform(inst, hover
                        * mat4f::rotation(mTime * 1.6f, float3{ 0, 1, 0 })
                        * mat4f::scaling(float3{ mBoxScale }));
            }
            // The box's contact-shadow stamp goes with the grab and comes back
            // with the respawn; it does NOT fade through the poof. A zero-alpha
            // static leaves the deck's decal list (uploadDeckDecals), and the
            // grabbed box's stamp is exactly where the grabbing player's camera
            // drives next: still fading, every road fragment it covered under
            // that camera evaluated it, which cost a 1080 frame on every pickup
            // on the Android box. buildStaticDeckDecals pushes one decal per box FIRST
            // and in box order, so entry i is box i's stamp.
            if (i < mStaticDeckDecals.size() && i < (uint32_t) kMaxStaticDeckDecals) {
                mStaticDeckDecals[i].color.w = avail ? kBlobShadowAlpha : 0.0f;
            }
        }
        // Ground blob under each dynamic prop (TrackProps shares one blob
        // shape, scaled 0.7 for a banana and 0.95 for a rocket): a road-shader
        // stamp like the boost aura, so it has no lift either. Its falloff is
        // the shape the JS baked into its texture (makeBlobShadowTexture:
        // 1 -> 0.82 at 0.55 of the radius -> 0 at the rim), which is exactly
        // what the stamp's inner/knee pair describes. f came from
        // frameAt(item.s), so the arclength is already exact — no need to
        // project the world point back onto the curve.
        const auto placeBlob = [&](const TrackBin::Sample& f, float lat, float scale) {
            const float r = 0.3f * scale;
            addDeckDecal(f.s, lat, r, r, srgbToLinear(0x1c1a18), kBlobShadowAlpha,
                    /*inner=*/0.55f, /*kneeAlpha=*/0.82f, /*ellipse=*/true);
        };
        const TtpBananaInput* bananas = ttp_frame_bananas(&input);
        for (uint32_t j = 0; j < (uint32_t) mBananaInstances.size(); j++) {
            const bool live = j < input.bananaCount;
            if (mBananaIn.size() > j) {
                setInstanceInScene(mBananaInstances[j], mBananaIn[j], live);
            }
            if (!live) continue;
            const TrackBin::Sample bf = mTrack->frameAt(bananas[j].s);
            placeBlob(bf, bananas[j].lat, 0.7f);
            tcm.setTransform(tcm.getInstance(mBananaInstances[j]->getRoot()),
                    bf.basis(bananas[j].lat));
        }
        const TtpRocketInput* rockets = ttp_frame_rockets(&input);
        const auto ease = [](float t) {
            t = std::clamp(t, 0.0f, 1.0f);
            return t * t * (3.0f - 2.0f * t);
        };
        constexpr float exhaust = (kRocketFlameMount - kRocketFlameLength * 0.8f) * kRocketMeshScale;
        std::array<RocketTrace, kRocketPool> traces{};
        for (uint32_t j = 0; j < (uint32_t) mRockets.size(); j++) {
            if (mRockets[j].entity.isNull()) continue;
            auto inst = tcm.getInstance(mRockets[j].entity);
            const bool haveFlame = mRocketFlames.size() > j
                    && !mRocketFlames[j].entity.isNull();
            if (j >= input.rocketCount) {
                setMeshInScene(mRockets[j], false);
                if (haveFlame) setMeshInScene(mRocketFlames[j], false);
                continue;
            }
            setMeshInScene(mRockets[j], true);
            const TtpRocketInput& rocket = rockets[j];
            // When the sim caps forward movement on a close shot, spend
            // the arming beat visibly closing the last half metre. The
            // setback and launch arc both reach zero by the armed frame.
            const float arm = rocket.arming, warmup = 1.0f - arm;
            const float home = ease(rocket.clearance / 2.4f);
            const float s = rocket.s - 0.58f * warmup * warmup * (1.0f - home);
            const float wobble = ease(rocket.age / 0.18f) * home;
            const float phase = rocket.age * 13.0f + float(rocket.id % 7);
            const float lat = rocket.lat + 0.28f * wobble * std::sin(phase);
            const float hover = 0.32f + (0.36f * (4.0f * arm * warmup)
                    + 0.14f * wobble * std::sin(phase * 0.71f + 0.9f));
            const float roll = 0.52f * wobble * std::cos(phase);
            const TrackBin::Sample f = mTrack->frameAt(s);
            placeBlob(f, lat, 0.95f);
            const float3 p = f.pos + f.lat * lat + f.up * hover;
            float3 forward = f.tangent();
            const auto prior = std::find_if(mRocketTraces.begin(), mRocketTraces.end(),
                    [&](const RocketTrace& t) { return t.id == rocket.id && t.age <= rocket.age; });
            const bool tracked = prior != mRocketTraces.end();
            if (tracked) {
                const float3 travel = p - prior->pos;
                if (dot(travel, forward) > 0.001f && dot(travel, travel) < 25.0f) {
                    // Face the visible flight path, with a little tangent
                    // bias so a sudden lateral correction stays legible.
                    forward = normalize(normalize(travel) + forward * 0.25f);
                } else if (prior->age == rocket.age) {
                    forward = prior->forward;
                }
            }
            const float3 right = normalize(cross(forward, f.up));
            const float3 nozzle = p + forward * exhaust;
            constexpr float interval = 0.023f;
            float emitAt = tracked ? prior->emitAt : rocket.age;
            if (tracked && rocket.age - prior->age > 0.12f) emitAt = rocket.age;
            while (emitAt <= rocket.age) {
                const float ago = rocket.age - emitAt;
                const float3 at = tracked && ago > 0.0f
                        ? nozzle + (prior->nozzle - nozzle) * (ago / (rocket.age - prior->age))
                        : nozzle;
                const float swirl = std::sin(emitAt * 51.0f + float(rocket.id % 11));
                if (mRocketPuffs.size() < kRocketSmokePool) {
                    mRocketPuffs.push_back({ at, f.up, right * (swirl * 0.18f),
                            mRaceTime - ago, 1.0f + swirl * 0.14f });
                }
                emitAt += interval;
            }
            traces[j] = { rocket.id, rocket.age, emitAt, p, forward, nozzle };
            const mat4f rocketXf = mat4f{ float4{ right, 0 }, float4{ forward, 0 },
                    float4{ cross(right, forward), 0 }, float4{ p, 1 } }
                    * mat4f::rotation(roll, float3{ 0, 1, 0 });
            tcm.setTransform(inst, rocketXf);
            if (haveFlame) {
                // STEADY. The flame used to pulse (the JS jittered its
                // opacity, this scaled it) — at the size a rocket reads on a TV
                // that is not a flicker, it is noise: too small to see as fire
                // and too busy to ignore. A constant flame is the clearer cue.
                setMeshInScene(mRocketFlames[j], true);
                tcm.setTransform(tcm.getInstance(mRocketFlames[j].entity), rocketXf);
            }
        }
        mRocketTraces = traces;
        renderRocketSmoke(input, draw);
        // A sim reset (fixture scrubbing) teleports every car — kill any live
        // bursts and wipe the skid layer (the JS cleared marks + patina on
        // restart; here the wipe is one unconditional clear).
        if (input.carCount > 0) {
            // A RESET teleports the whole field; a lone car jumping is a
            // RESPAWN (off the deck, back to the line). The detector once
            // watched car 0 alone, and car 0 is a roster seat — usually a
            // human — so every fall wiped the whole track's rubber mid-race.
            // Two witnesses (first and last car) separate the cases; a solo
            // field keeps the single-witness behaviour, which is the fixture
            // scrubbing this block was built for.
            const float3 c0 = { cars[0].pos.x, cars[0].pos.y, cars[0].pos.z };
            const TtpCarInput& cn = cars[input.carCount - 1];
            const float3 cN = { cn.pos.x, cn.pos.y, cn.pos.z };
            const bool jumped0 = length(c0 - mLastCar0) > 5.0f;
            const bool jumpedN = input.carCount == 1 || length(cN - mLastCarN) > 5.0f;
            if (jumped0 && jumpedN) {
                for (Burst& b : mBursts) b.t = -1;
                if (mRubber.tex) {
                    for (WheelTrail& t : mWheelTrails) t = {};
                    mSkidWipe = true; // the next stamp pass clears the layers
                }
            }
            mLastCar0 = c0;
            mLastCarN = cN;
        }
        // Detonations, as the sim logged them since the last frame.
        //
        // This used to be INFERRED from rocketCount dropping, and the burst was
        // pinned to the rocket's last known spot. That is exactly wrong for a
        // HIT: the rocket detonates on a car, the car drives on, and the burst
        // is left behind — so the victim's own chase camera, the one view
        // guaranteed to be pointed at it, is the only view that never sees it.
        // The log says which case it is, so the fireball can ride the car out
        // like the JS does (TrackProps IMPACT_FOLLOW) while the shockwave ring
        // stays put at the impact point.
        //
        // Both are clipped to the deck under them (vburst.mat point 3), as its
        // normal and how high `at` stands over the deck point at (s, lat).
        const auto deckGround = [&](float s, float lat, const float3& at) {
            const float3 n = mTrack->frameAt(s).up;
            return math::float4{ n, dot(n, at - mTrack->deckPoint(s, lat)) };
        };
        const TtpBurstInput* bursts = ttp_frame_bursts(&input);
        for (uint32_t bi = 0; bi < input.burstCount; bi++) {
            Burst* slot = nullptr;
            for (Burst& b : mBursts) { if (b.t < 0) { slot = &b; break; } }
            if (!slot) break; // two at once is already more than reads
            const TtpBurstInput& ev = bursts[bi];
            if (ev.car >= 0 && (uint32_t) ev.car < nCars && (size_t) ev.car < carPosW.size()) {
                // On the car body, like spawnImpact's carGroup.position + up·0.3.
                const TtpCarInput& hit = cars[ev.car];
                slot->pos = carPosW[ev.car]
                        + float3{ hit.up.x, hit.up.y, hit.up.z } * 0.3f;
                slot->car = ev.car;
                slot->ground = deckGround(hit.trackS, hit.trackLat, slot->pos);
            } else {
                const TrackBin::Sample f = mTrack->frameAt(ev.s);
                slot->pos = f.pos + f.lat * ev.lat + f.up * 0.3f;
                slot->car = -1;
                slot->ground = deckGround(ev.s, ev.lat, slot->pos);
            }
            slot->ball = slot->pos;
            slot->t = 0;
        }
        for (int bi = 0; bi < 2; bi++) {
            Burst& b = mBursts[bi];
            if (mBurstMeshes[bi].entity.isNull()) continue;
            auto ringI = tcm.getInstance(mBurstMeshes[bi].entity);
            auto ballI = tcm.getInstance(mBurstBalls[bi].entity);
            constexpr float DUR = 0.7f, FLASH = 0.5f; // IMPACT_TIME / IMPACT_FLASH_TIME
            if (b.t >= 0) {
                b.t += input.raceDt;
                if (b.t >= DUR) b.t = -1;
            }
            if (b.t < 0) {
                setMeshInScene(mBurstMeshes[bi], false);
                setMeshInScene(mBurstBalls[bi], false);
                continue;
            }
            // The fireball chases the car it hit as that car spins away
            // (TrackProps IMPACT_FOLLOW 10/s); the ring stays at the impact.
            // Followed, it is clipped by the deck under the car NOW.
            math::float4 ballGround = b.ground;
            if (b.car >= 0 && (uint32_t) b.car < nCars && (size_t) b.car < carPosW.size()) {
                const TtpCarInput& hit = cars[b.car];
                const float3 target = carPosW[b.car]
                        + float3{ hit.up.x, hit.up.y, hit.up.z } * 0.3f;
                b.ball += (target - b.ball) * std::min(1.0f, 10.0f * input.raceDt);
                ballGround = deckGround(hit.trackS, hit.trackLat, b.ball);
            }
            // Ring: IMPACT_RING_R0 0.25 → R1 2.0 on the JS ease-out
            // (1-(1-t)²), half-width held at IMPACT_RING_W 0.05 the whole way,
            // alpha IMPACT_RING_OPACITY 0.55 tapering to nothing.
            const float tr = b.t / DUR;
            const float R = 0.25f + 1.75f * (1.0f - (1.0f - tr) * (1.0f - tr));
            setMeshInScene(mBurstMeshes[bi], true);
            tcm.setTransform(ringI, mat4f::translation(b.pos));
            if (mBurstRingMats[bi]) {
                mBurstRingMats[bi]->setParameter("ring", math::float2{ R, 0.05f });
                mBurstRingMats[bi]->setParameter("tint",
                        math::float4{ 1, 1, 1, 0.55f * (1.0f - tr) });
                mBurstRingMats[bi]->setParameter("ground", b.ground);
            }
            // Ball: pops to IMPACT_FLASH_R 0.62 in ~0.1 s and then HOLDS that
            // size while its brightness dies — a fireball that shrank instead
            // read as a balloon deflating.
            const float tf = std::min(1.0f, b.t / FLASH);
            const bool ballUp = b.t < FLASH;
            setMeshInScene(mBurstBalls[bi], ballUp);
            if (ballUp) {
                tcm.setTransform(ballI, mat4f::translation(b.ball)
                        * mat4f::scaling(float3{ 0.62f
                                * (0.5f + 0.5f * std::min(1.0f, tf * 5.0f)) }));
                if (mBurstBallMats[bi]) {
                    const float a = tf < 0.25f ? 1.0f
                            : std::max(0.0f, 1.0f - (tf - 0.25f) / 0.75f);
                    mBurstBallMats[bi]->setParameter("tint", math::float4{ 1, 1, 1, a });
                    mBurstBallMats[bi]->setParameter("ground", ballGround);
                }
            }
        }
    }

    // Dynamic stamps describe only this tick. Keep lastProf at the last
    // uploaded list so the next draw compares against the actual uniforms.
    if (!draw) {
        mDeckDecals.clear();
        mProfile[kProfDecalUp] = 0;
        return;
    }
    // Auras FIRST among the dynamics, so a banana's or rocket's ground blob
    // lands over an aura it sits in (render()'s auraDecals has the whole
    // order), then the frame's one decal upload. This sits after the world
    // block so a prop's stamp lands on the frame its prop appears, not one
    // frame late. uploadDeckDecals still puts the statics ahead of all of it,
    // so an aura keeps landing over the box shadow or slick it crosses.
    if (!auraDecals.empty()) {
        const size_t room = (size_t) std::max(0,
                kMaxDeckDecals - (int) mDeckDecals.size());
        mDeckDecals.insert(mDeckDecals.begin(), auraDecals.begin(),
                auraDecals.begin() + std::min(room, auraDecals.size()));
    }
    // Bracketed into its own profile slot (a sub-span of kProfWorld) because a
    // moving pack defeats the per-chunk memcmp skip: the chunks' uniform
    // rewrites are a per-frame CPU cost the world bucket alone cannot attribute.
    const double tDecal = ttpNowMs();
    uploadDeckDecals();
    mProfile[kProfDecalUp] = ttpNowMs() - tDecal;
}

void TtpRenderer::clearRocketTrail() {
    mRocketTraces = {};
    mRocketPuffs.clear();
    setMeshInScene(mRocketSmoke, false);
}

// The puff's two rings share the same octagon, with the vertical axis
// compressed by 0.89 when it is projected onto the camera-facing plane.
static constexpr float kSmokeDiagonal = 0.70710678f;
static constexpr float2 kSmokeDirections[] = {
    { 1, 0 }, { kSmokeDiagonal, kSmokeDiagonal }, { 0, 1 }, { -kSmokeDiagonal, kSmokeDiagonal },
    { -1, 0 }, { -kSmokeDiagonal, -kSmokeDiagonal }, { 0, -1 }, { kSmokeDiagonal, -kSmokeDiagonal },
};
static constexpr uint32_t kSmokeSideCount = std::size(kSmokeDirections);
static constexpr uint32_t kSmokeVerticesPerPuff = 1 + 2 * kSmokeSideCount;
static constexpr uint32_t kSmokeIndicesPerPuff = 9 * kSmokeSideCount;

void TtpRenderer::buildRocketSmoke() {
    if (!mBlendMaterial) return;
    auto& mesh = mRocketSmoke;
    mesh.verts.resize(kRocketSmokePool * kSmokeVerticesPerPuff);
    mesh.idx.reserve(kRocketSmokePool * kSmokeIndicesPerPuff);
    for (uint32_t i = 0; i < kRocketSmokePool; ++i) {
        const uint32_t c = i * kSmokeVerticesPerPuff;
        for (uint32_t k = 0; k < kSmokeSideCount; ++k) {
            const uint32_t a = c + 1 + k, b = c + 1 + (k + 1) % kSmokeSideCount;
            const uint32_t outerA = a + kSmokeSideCount, outerB = b + kSmokeSideCount;
            mesh.idx.insert(mesh.idx.end(), { c, a, b, a, outerA, outerB, a, outerB, b });
        }
    }
    if (!buildMesh(mesh, false, mBlendMaterial->getDefaultInstance())) return;
    setMeshInScene(mesh, false);
    mRocketPuffs.reserve(kRocketSmokePool);
    mRocketSmokeRing.push_back(mesh.vb);
    for (uint32_t i = 1; i < mCellRing; ++i) {
        VertexBuffer* vb = buildVertexBuffer(kRocketSmokePool * kSmokeVerticesPerPuff, mesh.layout);
        if (!vb) break;
        mRocketSmokeRing.push_back(vb);
    }
    mRocketSmokeAt = 0;
}

void TtpRenderer::renderRocketSmoke(const TtpFrameInput& input, bool draw) {
    if (mRocketPuffs.empty() || mRocketSmoke.entity.isNull()) return;
    constexpr float life = 0.55f;
    std::erase_if(mRocketPuffs, [&](const RocketPuff& p) { return mRaceTime - p.born >= life; });
    const bool visible = !mRocketPuffs.empty() && input.viewCount > 0 && (mFeatureMask & kFeatEffects);
    setMeshInScene(mRocketSmoke, visible);
    if (!visible || !draw) return;

    // A single depth-tested draw for all trails. Puffs are left in world space,
    // so the smoke keeps curling and fading even after its rocket disappears.
    static const uint32_t warm = packShown(srgbToLinear(0xf2e6d4), 1.0f, 0.0f);
    static const uint32_t cool = packShown(srgbToLinear(0xbfccd5), 1.0f, 0.0f);
    const size_t bytes = mRocketPuffs.size() * kSmokeVerticesPerPuff * sizeof(Vertex);
    Vertex* vertices = (Vertex*) malloc(bytes);
    if (!vertices) { setMeshInScene(mRocketSmoke, false); return; }
    const TtpViewInput* views = ttp_frame_views(&input);
    const auto eye = [](const TtpViewInput& v) { return float3{ v.world[12], v.world[13], v.world[14] }; };
    float3 lo{ INFINITY }, hi{ -INFINITY };
    for (size_t i = 0; i < mRocketPuffs.size(); ++i) {
        const RocketPuff& p = mRocketPuffs[i];
        const float age = std::max(0.0f, mRaceTime - p.born), t = age / life;
        const float3 centre = p.pos + (p.up * 0.22f + p.drift) * age;
        float3 toEye = eye(views[0]) - centre;
        float nearest2 = dot(toEye, toEye);
        for (uint32_t j = 1; j < input.viewCount; ++j) {
            const float3 candidate = eye(views[j]) - centre;
            const float d2 = dot(candidate, candidate);
            if (d2 < nearest2) { toEye = candidate; nearest2 = d2; }
        }
        const float3 face = nearest2 > 1e-6f ? toEye / std::sqrt(nearest2) : float3{ 0, 0, 1 };
        const float3 axis = cross(p.up, face);
        const float3 x = dot(axis, axis) > 1e-6f ? normalize(axis)
                : normalize(cross(std::abs(face.x) < 0.9f ? float3{ 1, 0, 0 } : float3{ 0, 0, 1 }, face));
        const float r = (0.085f + 0.28f * t) * p.size;
        const float3 y = cross(face, x) * (0.89f * r);
        const float3 rx = x * r;
        // World-space mesh. Its bounds let split-screen views cull the draw
        // when the trail is outside their frustum.
        lo = min(lo, centre - float3{ r });
        hi = max(hi, centre + float3{ r });
        const float alpha = 0.69f * (1.0f - t) * (1.0f - t);
        const uint32_t tint = t < 0.26f ? warm : cool;
        const uint32_t core = tint | (uint32_t(std::lround(alpha * 255.0f)) << 24);
        const uint32_t middle = tint | (uint32_t(std::lround(alpha * 0.53f * 255.0f)) << 24);
        Vertex* out = vertices + i * kSmokeVerticesPerPuff;
        out[0] = { centre.x, centre.y, centre.z, core };
        for (uint32_t k = 0; k < kSmokeSideCount; ++k) {
            const float2 dir = kSmokeDirections[k];
            const float3 ray = rx * dir.x + y * dir.y;
            const float3 mid = centre + ray * 0.57f, edge = centre + ray;
            out[1 + k] = { mid.x, mid.y, mid.z, middle };
            out[1 + kSmokeSideCount + k] = { edge.x, edge.y, edge.z, tint };
        }
    }
    mRocketSmokeAt = (mRocketSmokeAt + 1) % (uint32_t) mRocketSmokeRing.size();
    VertexBuffer* vb = mRocketSmokeRing[mRocketSmokeAt];
    vb->setBufferAt(*mEngine, 0, VertexBuffer::BufferDescriptor(vertices, bytes,
            [](void* data, size_t, void*) { free(data); }));
    auto& rcm = mEngine->getRenderableManager();
    const auto ri = rcm.getInstance(mRocketSmoke.entity);
    Box bounds;
    bounds.set(lo, hi);
    rcm.setAxisAlignedBoundingBox(ri, bounds);
    rcm.setGeometryAt(ri, 0, RenderableManager::PrimitiveType::TRIANGLES,
            vb, mRocketSmoke.ib, 0, mRocketPuffs.size() * kSmokeIndicesPerPuff);
}

void TtpRenderer::buildSandDraws(const TrackBin& tb) {
    if (!(tb.sand > 0) || !tb.sandDust || !mBlendMaterial) return;
    // As ALBEDO: renderSandSpray mixes the dust's colour from it each frame and
    // multiplies in the deck's own light.
    mSandEnc = encodeSrgb(srgbToLinear(tb.pal[7]));
    for (float& m : mSandDustMul) m = 1.0f;
    mSandDustMul[kDustRate] = tb.dustMul[0]; mSandDustMul[kDustLife] = tb.dustMul[1];
    mSandDustMul[kDustStart] = tb.dustMul[2]; mSandDustMul[kDustEnd] = tb.dustMul[3];
    mSandDustMul[kDustRise] = tb.dustMul[4]; mSandDustMul[kDustWhite] = tb.dustMul[5];
    mSandDustMul[kDustOpacity] = tb.dustMul[6];
    // The tier this scene is built in: a frame draws the dust in the form its
    // buffers hold, whatever setLite has been told since.
    mSandLite = mLite;
    const uint32_t puffs = kSandPuffs[mSandLite], segs = kSandPuffSegs;
    for (uint32_t k = 0; k < mCellRing; k++) {
        mSandVbRing.push_back(VertexBuffer::Builder()
                .vertexCount(puffs * kSandPuffVerts)
                .bufferCount(1)
                .attribute(VertexAttribute::POSITION, 0,
                        VertexBuffer::AttributeType::FLOAT3, 0, sizeof(Vertex))
                .attribute(VertexAttribute::COLOR, 0,
                        VertexBuffer::AttributeType::UBYTE4, 12, sizeof(Vertex))
                .normalized(VertexAttribute::COLOR)
                .build(*mEngine));
    }
    mSandRingAt = 0;
    // A fan per puff (centre, mid ring, rim) in fixed slots, so the index buffer is
    // written once and a frame only says how many puffs to draw.
    const uint32_t idxCount = puffs * kSandPuffIdx;
    mSandIb = IndexBuffer::Builder()
            .indexCount(idxCount)
            .bufferType(IndexBuffer::IndexType::USHORT)
            .build(*mEngine);
    const size_t ib = idxCount * sizeof(uint16_t);
    uint16_t* idx = (uint16_t*) malloc(ib);
    uint32_t at = 0;
    for (uint32_t d = 0; d < puffs; d++) {
        const uint32_t c = d * kSandPuffVerts, mid = c + 1, rim = c + 1 + segs;
        for (uint32_t k = 0; k < segs; k++) {
            const uint32_t n = (k + 1) % segs;
            idx[at++] = (uint16_t) c; idx[at++] = (uint16_t) (mid + k); idx[at++] = (uint16_t) (mid + n);
            idx[at++] = (uint16_t) (mid + k); idx[at++] = (uint16_t) (rim + k); idx[at++] = (uint16_t) (rim + n);
            idx[at++] = (uint16_t) (mid + k); idx[at++] = (uint16_t) (rim + n); idx[at++] = (uint16_t) (mid + n);
        }
    }
    mSandIb->setBuffer(*mEngine, IndexBuffer::BufferDescriptor(idx, ib,
            [](void* b, size_t, void*) { free(b); }));
    MaterialInstance* mi = sceneInstance(mBlendMaterial);
    for (VertexBuffer* vb : mSandVbRing) holdEffectPrimitive(vb, mSandIb, mi);
    mSandEntity = utils::EntityManager::get().create();
    RenderableManager::Builder(1)
            .boundingBox({ float3{ 0.0f }, float3{ 1e4f } })
            .culling(false)
            .receiveShadows(false)
            .castShadows(false)
            .material(0, mi)
            // Dust and contact shadows have identical sorting bounds. Keep
            // dust over the ground shadow even as other draws enter and leave.
            .blendOrder(0, 1)
            .geometry(0, RenderableManager::PrimitiveType::TRIANGLES,
                    mSandVbRing[0], mSandIb, 0, 0)
            .build(*mEngine, mSandEntity);
    mScene->addEntity(mSandEntity);
}

// Each ring slot has a distinct buffer pair. Keep one reference outside
// the scene so switching slots doesn't evict a hardware primitive we'll
// need again on the next rotation. Release the holds before the buffers.
void TtpRenderer::holdEffectPrimitive(VertexBuffer* vb, IndexBuffer* ib, MaterialInstance* material) {
    const utils::Entity e = utils::EntityManager::get().create();
    RenderableManager::Builder(1)
            .boundingBox({ { 0, 0, 0 }, { 1, 1, 1 } })
            .material(0, material)
            .geometry(0, RenderableManager::PrimitiveType::TRIANGLES, vb, ib, 0, 3)
            .castShadows(false)
            .receiveShadows(false)
            .build(*mEngine, e);
    mEffectHolds.push_back(e);
}

// Filament culls whole renderables. Also cull puffs, stamps and static
// blocks within them. Use the same vertical FOV and aspect as
// renderCells. Keep anything touching an edge and ignore near/far entirely.
void TtpRenderer::prepareCellVisibility(const TtpFrameInput& input) {
    mCellVisibility.clear();
    if (mNoCull) return;
    const auto* views = ttp_frame_views(&input);
    mCellVisibility.resize(input.viewCount);
    for (uint32_t i = 0; i < input.viewCount; ++i) {
        const auto& v = views[i];
        mat4f world;
        std::memcpy(&world, v.world, sizeof(world));
        const auto rows = transpose(mat4::perspective(v.fov, v.aspect, v.nearZ, v.farZ)
                * inverse(mat4(world)));
        for (int j = 0; j < 4; ++j) {
            const auto plane = rows[3] + ((j & 1) ? -rows[j / 2] : rows[j / 2]);
            mCellVisibility[i].sides[j] = float4(plane / length(plane.xyz));
            mCellVisibility[i].magnitudes[j] = abs(mCellVisibility[i].sides[j].xyz);
        }
    }
}

bool TtpRenderer::CellVisibility::sees(float3 centre, float radius) const {
    // A centimetre of slack for float projection and rasterizer rounding.
    for (const auto& p : sides) {
        if (dot(p.xyz, centre) + p.w < -radius - 0.01f) return false;
    }
    return true;
}

// Reject only if every corner lies outside the same plane. Allow for
// projection and rasterizer rounding as for the sphere test above.
bool TtpRenderer::CellVisibility::sees(const LodRange::Bounds& box) const {
    for (int i = 0; i < 4; ++i) {
        const float reach = dot(magnitudes[i], box.extent);
        if (dot(sides[i].xyz, box.centre) + sides[i].w < -reach - 0.02f) return false;
    }
    return true;
}

void TtpRenderer::applyEffectRanges(uint32_t cell) {
    if (mCellVisibility.empty()) return;
    auto& rcm = mEngine->getRenderableManager();
    const auto& view = mCellVisibility[cell];
    if (mSandDrawn) {
        const auto& r = view.sand;
        rcm.setGeometryAt(rcm.getInstance(mSandEntity), 0, RenderableManager::PrimitiveType::TRIANGLES,
                mSandVbRing[mSandRingAt], mSandIb, r.first, r.end - r.first);
    }
    if (!mCarShadowIdx.empty() && !mCarShadowEntity.isNull()) {
        const auto& r = view.shadows;
        rcm.setGeometryAt(rcm.getInstance(mCarShadowEntity), 0, RenderableManager::PrimitiveType::TRIANGLES,
                mCarShadowVbRing[mCarShadowRingAt], mCarShadowIbRing[mCarShadowRingAt],
                r.first, r.end - r.first);
    }
}

// A short, low cloud at each rear contact patch. The outside tyre raises
// more in a turn, and a tyre returning to asphalt sheds a little dust.
void TtpRenderer::renderSandSpray(const TtpFrameInput& input, const TtpCarInput* cars,
        uint32_t nCars, bool draw) {
    if (mSandEntity.isNull() || !mTrack) return;
    // The authored puff parameters are in TtpRenderer.h.
    constexpr float SHED = 5.25f;                     // puffs a second off a tyre just off the sand
    constexpr float BODY = 0.78f, RIM = 0.93f;        // a puff's ring radii, as its radius's share
    constexpr float BELLY = 0.45f;                    // the belly's height, as the top's share
    constexpr float SUNK = 0.15f;                     // ...and how much of it is under the deck
    constexpr float EDGE_JITTER = 0.13f;
    constexpr float BELLY_FADE = 0.48f;               // how far its bottom thins
    constexpr float SHADOW = 0.28f, BASE = 0.06f;
    constexpr float DUST_NEAR = 10.0f;                // world units: full dust within this of a camera
    constexpr float DUST_FAR_SHARE = 0.25f;           // the least of it, however far
    constexpr float DUST_CUT_NEAR = 20.0f, DUST_CUT_FAR = 35.0f;  // lite: a car's dust falls to none across these
    const uint32_t pool = kSandPuffs[mSandLite], segs = kSandPuffSegs;
    const TtpViewInput* views = ttp_frame_views(&input);
    constexpr float TURN_FULL = 2.0f;                 // rad/s of heading change = a full turn
    constexpr float BITE_FULL = 0.4f;                 // 1/s of normalized speed lost = full bite
    constexpr float SLIDE_FULL = 0.5f;                // rad of body slip = a full slide
    constexpr float MONSTER_PUFF_MAX = 2.0f;          // a truck's tyre grows its puffs by at most this
    // How a turn and a slide throw the dust outward (shares of kDustDrift),
    // the inner tyre's share of the outer's, and the sideways jitter (u/s).
    constexpr float THROW_TURN = 1.5f, THROW_SLIDE = 2.0f, INNER_THROW = 0.6f, JITTER = 0.13f;
    constexpr float ON = 5.0f, OFF = 1.4f;            // 1/s: how fast `mSandOn` follows
    const float dt = input.dt;
    const auto rnd = [&](float lo, float hi) {
        mSandSeed = mSandSeed * 1664525u + 1013904223u;
        return lo + (hi - lo) * (float) (mSandSeed >> 16) / 65536.0f;
    };
    const float RATE = dustKnob(kDustRate);
    const float drag = std::exp(-dustKnob(kDustDrag) * dt);
    // A bright edge catches the sun on dry sand. On the darker plumes
    // (gravel and wet sand) that same edge would read as white smoke.
    const float white = std::min(1.0f, std::max(-1.0f, dustKnob(kDustWhite)));
    const float litTop = white < 0 ? 0.26f : 0.60f;
    const float3 dustCol = white < 0 ? mSandEnc * (1.0f + white)
            : mSandEnc + (float3{ 0.94f, 0.91f, 0.86f } - mSandEnc) * white;
    size_t live = 0;
    for (SandPuff& p : mSandPuffs) {
        p.age += dt;
        if (p.age >= p.life) continue;
        p.vel *= drag;
        p.pos += p.vel * dt;
        mSandPuffs[live++] = p;
    }
    mSandPuffs.resize(live);
    mSandDue.resize(nCars * 2, 0.0f);
    mSandOn.resize(nCars * 2, 0.0f);
    mSandPrevFwd.resize(nCars, float3{ 0.0f });
    mSandPrevSpd.resize(nCars, 0.0f);

    const float L = mTrack->length;
    const size_t N = mTrack->rings.size();
    // Lite's half pool fills, so its cars take turns going first: the slots
    // a full pool frees each frame go round the field and starve no car.
    const uint32_t first = mSandLite ? mSandTurn++ : 0;
    for (uint32_t n = 0; n < nCars; n++) {
        const uint32_t i = (n + first) % nCars;
        const TtpCarInput& c = cars[i];
        const bool grounded = c.airborne < 0.5f;
        const float speed = i < mCarWheels.size() && dt > 0 ? mCarWheels[i].lastDs / dt : 0.0f;
        const float3 fwd = { c.forward.x, c.forward.y, c.forward.z };
        const float3 up = { c.up.x, c.up.y, c.up.z };
        const float3 right = normalize(cross(up, fwd));
        const float3 pos = { c.pos.x, c.pos.y, c.pos.z };
        const CarWheels* cw = i < mCarWheels.size() && mCarWheels[i].hasWheelOff
                ? &mCarWheels[i] : nullptr;
        // While the monster is up its fat tyres are the ones on the ground (the
        // car's own are scaled to nothing inside it): the dust comes off THEIR
        // contact points, and in puffs their size (the skids' rule, renderSkids).
        const MonsterWheels* mw = cw && c.monster > 0.5f && i < mMonsterWheels.size()
                && !mMonsterWheels[i].bl.isNull() ? &mMonsterWheels[i] : nullptr;
        const float r = cw ? wheelRadiusFor(*cw, mw != nullptr) : 0.125f;
        const float tyreScale = mw ? std::min(MONSTER_PUFF_MAX, r / cw->wheelRadius) : 1.0f;
        // How hard it turns (the heading's change, toward the turn's centre) and
        // how hard the sand bites (the speed it is taking off).
        float3& prevFwd = mSandPrevFwd[i];
        const float3 dFwd = dot(prevFwd, prevFwd) > 0 ? fwd - prevFwd : float3{ 0.0f };
        prevFwd = fwd;
        const float turn = dt > 0 ? std::min(1.0f, length(dFwd) / dt / TURN_FULL) : 0.0f;
        const float bite = dt > 0
                ? std::max(0.0f, std::min(1.0f, (mSandPrevSpd[i] - c.spd) / dt / BITE_FULL)) : 0.0f;
        mSandPrevSpd[i] = c.spd;
        // The outside of the turn (the heading swings toward its centre), and
        // how far the body slides (a drift's slip or a spin-out's whirl).
        const float outward = dot(dFwd, right) > 0 ? -1.0f : 1.0f;
        const float slide = std::min(1.0f, std::fabs(c.spin) / SLIDE_FULL);
        if (!grounded) continue;
        // The deck's light under the car (the car shadow's per-ring term: ambient
        // plus sun, display-encoded), so the dust sits in its light.
        float3 light{ 1.0f };
        if (L > 0 && N > 0 && mRingLight.size() == N) {
            const float u = std::fmod(c.trackS, L) / L;
            const size_t ring = std::min(N - 1, (size_t) std::max(0.0f, (u < 0 ? u + 1 : u) * (float) N));
            light = float3{ (float) mRingLight[ring].x, (float) mRingLight[ring].y,
                    (float) mRingLight[ring].z };
        }
        const uint32_t rgb = packAbgr(dustCol * light, 0.0f);
        // Far from every camera a puff is a few pixels, so a distant car raises
        // fewer of them; near any camera, the dust is all there.
        float nearest = 1e9f;
        for (uint32_t k = 0; k < input.viewCount; k++) {
            const float3 cam{ views[k].world[12], views[k].world[13], views[k].world[14] };
            nearest = std::min(nearest, length(cam - pos));
        }
        float lod = input.viewCount > 0 ? std::max(DUST_FAR_SHARE, DUST_NEAR / std::max(nearest, DUST_NEAR)) : 1.0f;
        if (mSandLite && input.viewCount > 0) {
            lod *= std::min(1.0f, std::max(0.0f, (DUST_CUT_FAR - nearest) / (DUST_CUT_FAR - DUST_CUT_NEAR)));
        }
        const TrackBin::Sample f = mTrack->frameAt(c.trackS);
        for (int wheel = 0; wheel < 2; wheel++) {
            float& due = mSandDue[i * 2 + wheel];
            float& on = mSandOn[i * 2 + wheel];
            // The body's whirl (drift slip, spin-out) yaws the wheels with it.
            // A rig wheel's rest translation, scaled, sits in the posed frame
            // wheelOff does once turned the same half turn about up.
            const float3 rig = mw ? (wheel ? mw->brT : mw->blT) * cw->rigScale : float3{ 0.0f };
            const float3 off = mw ? float3{ -rig.x, rig.y, -rig.z }
                    : cw ? cw->wheelOff[2 + wheel] : float3{ 0.0f };
            const float3 tyre = cw
                    ? right * (off.x * std::cos(c.spin) + off.z * std::sin(c.spin))
                            + fwd * (-off.x * std::sin(c.spin) + off.z * std::cos(c.spin))
                    : right * ((wheel ? 1.0f : -1.0f) * c.halfWid * 0.85f) - fwd * (c.halfLen * 0.7f);
            // Each tyre answers for itself: only the one actually on the sand raises
            // any, so a car straddling the edge shows it on its outer side alone.
            const float tl = dot(pos + tyre - f.pos, f.lat);
            const bool onSand = f.sandOn(tl) > 0 && f.pastAsphalt(tl);
            // The pose rides the ruled deck; the tyre stands on the strip's step
            // (a few cm under it on most cups), and so does its dust.
            const float3 foot = pos + tyre + f.up * mTrack->stripLift(f, tl);
            const float before = on;
            on += ((onSand ? 1.0f : 0.0f) - on) * (1.0f - std::exp(-(onSand ? ON : OFF) * dt));
            const bool shed = !onSand && before > 0.15f;
            if ((!onSand && !shed) || c.spd < 0.1f) { due = 0; continue; }
            // Outer in the turn: the tyre on the far side from the turn's centre.
            const bool outer = dot(tyre, dFwd) < 0;
            const float mul = onSand
                    ? std::max(0.3f, std::min(2.0f, 0.8f + dustKnob(kDustBite) * bite
                            + (outer ? 1.0f : -0.43f) * dustKnob(kDustTurn) * turn))
                    : SHED / RATE * before;
            due += RATE * std::min(1.0f, c.spd / 0.5f) * mul * lod * dt;
            // Thrown sideways only as the car turns or slides, and by BOTH rear
            // tyres to the outside of the turn: they push the car toward the
            // turn's centre and so the loose ground the other way, the outer
            // (loaded) one hardest. On a straight the plume only widens as
            // its puffs grow, with a little jitter so the two tyres' trails
            // don't read as two rails.
            const float throwOut = dustKnob(kDustDrift)
                    * std::min(2.0f, THROW_TURN * turn + THROW_SLIDE * slide)
                    * (outer ? 1.0f : INNER_THROW) * (onSand ? 1.0f : 0.4f);
            const float scale = onSand ? 1.0f : 0.6f;
            while (due >= 1.0f && mSandPuffs.size() < pool) {
                due -= 1.0f;
                SandPuff p;
                p.pos = foot - fwd * (r * 0.6f + speed * dt * rnd(0, 1))
                        + right * rnd(-0.03f, 0.03f);
                const float trail = dustKnob(kDustTrail);
                p.vel = fwd * (speed * std::max(0.0f, trail + rnd(-0.075f, 0.075f)))
                        + right * (outward * throwOut * rnd(0.5f, 1.5f) + rnd(-JITTER, JITTER))
                        + up * (dustKnob(kDustRise) * rnd(0.57f, 1.43f));
                p.age = 0;
                p.life = std::max(0.05f, dustKnob(kDustLife) * rnd(0.8f, 1.2f));
                p.r0 = dustKnob(kDustStart) * rnd(0.83f, 1.17f) * scale * tyreScale;
                p.r1 = dustKnob(kDustEnd) * rnd(0.82f, 1.18f) * scale * tyreScale
                        * (outer ? 1.0f + 0.3f * turn : 1.0f);
                p.peak = std::min(1.0f, dustKnob(kDustOpacity) * rnd(0.9f, 1.1f))
                        * (0.85f + 0.35f * bite) * (onSand ? 1.0f : 0.6f);
                p.rgb = rgb;
                p.seed = (uint32_t) rnd(0, 65535.0f);
                p.car = (int32_t) i;
                mSandPuffs.push_back(p);
            }
            due = std::min(due, 1.0f);
        }
    }
    // Age and spawn under a cover, then rebuild only the visible frame's mesh.
    if (!draw) return;
    const bool any = !mSandPuffs.empty() && input.viewCount > 0;
    if (!any && !mSandDrawn) return;
    auto& rcm = mEngine->getRenderableManager();
    // Hidden with the effects (debugFeatureMask): the puffs live on, so the
    // arm prices their draw AND its rebuild, and the next shown frame has
    // them. The draw is emptied once, or what it held would be that frame's
    // picture.
    if (!(mFeatureMask & kFeatEffects)) {
        if (mSandDrawn) {
            rcm.setGeometryAt(rcm.getInstance(mSandEntity), 0, RenderableManager::PrimitiveType::TRIANGLES,
                    mSandVbRing[mSandRingAt], mSandIb, 0, 0);
            mSandDrawn = false;
        }
        return;
    }
    uint32_t count = 0;
    if (any) {
        // The outline's angles: side k of a puff, turned by the three bits of
        // its seed. A few dozen of them, so their sines are a table, filled
        // once by the calls each puff used to make (through a volatile, so the
        // compiler cannot fold them into constants of its own rounding).
        struct Turn { float ca, sa; };
        static Turn turns[8][kSandPuffSegs];
        static bool turned = false;
        if (!turned) {
            turned = true;
            for (uint32_t bits = 0; bits < 8; bits++) for (uint32_t k = 0; k < segs; k++) {
                volatile float a = (float) k / segs * 6.2831853f + (float) bits;
                turns[bits][k] = { std::cos(a), std::sin(a) };
            }
        }
        const float flat = dustKnob(kDustFlat);
        mSandRingAt = (mSandRingAt + 1) % (uint32_t) mSandVbRing.size();
        const size_t vb = mSandPuffs.size() * kSandPuffVerts * sizeof(Vertex);
        // Handed to Filament, which frees it once the backend has read it: a
        // scratch kept here could be rewritten before then.
        Vertex* v = (Vertex*) malloc(vb);
        for (const SandPuff& p : mSandPuffs) {
            const float t = p.age / p.life;
            // Grows fast and eases out; fades in at once and thins away.
            const float fade = (1.0f - t) * (1.0f - t);
            const float R = p.r0 + (p.r1 - p.r0) * (1.0f - fade);
            const float alpha = p.peak * std::min(1.0f, t / 0.08f) * fade;
            // The centre has the highest opacity. If its byte rounds to
            // zero the whole puff is transparent and writes no depth.
            if (alpha * 255.0f < 0.5f) continue;
            // A dome on the deck: wide, a rounded top, a short belly that just
            // dips under it. Lifted clear of the deck whole, it hung in the air.
            const float rx = R, ry = R * flat, rb = ry * BELLY;
            const float3 centre = p.pos + float3{ 0, rb * (1.0f - SUNK) + 0.004f, 0 };
            // Bound the outermost jittered rim. Keep the simulation untouched, pack
            // only puffs that can reach at least one camera, in order.
            const float radius = (1.0f + EDGE_JITTER) * RIM * std::max(std::abs(rx), std::abs(ry));
            bool visible = mCellVisibility.empty();
            for (auto& cell : mCellVisibility) {
                if (!cell.sees(centre, radius)) continue;
                cell.sand.include(count * kSandPuffIdx, (count + 1) * kSandPuffIdx);
                visible = true;
            }
            if (!visible) continue;
            // Faces the camera that follows its car (the first one, if none does).
            const TtpViewInput* view = &views[0];
            for (uint32_t k = 0; k < input.viewCount; k++) if (views[k].car == p.car) view = &views[k];
            const float3 cam{ view->world[12], view->world[13], view->world[14] };
            const float3 toCam = cam - centre;
            float3 ax = cross(float3{ 0, 1, 0 }, toCam);
            ax = dot(ax, ax) > 1e-8f ? normalize(ax) : float3{ 1, 0, 0 };
            const float3 ay = normalize(cross(normalize(toCam), ax));
            // A lumpy outline, fixed for the puff's life, so a cloud of them reads as
            // dust rather than as a stack of ellipses.
            uint32_t h = p.seed * 2654435761u + 1u;
            const auto jitter = [&]() {
                h = h * 1664525u + 1013904223u;
                return 1.0f - EDGE_JITTER + 2.0f * EDGE_JITTER * (float) (h >> 16) / 65536.0f;
            };
            Vertex* o = v + count++ * kSandPuffVerts;
            // Lit from above: the top paler, the belly darker. The form is what
            // reads where the dust and the ground share a colour (pale sand,
            // grey gravel).
            const uint32_t lit = p.rgb;
            const auto shade = [&](float k, float a) {
                const float dark = 1.0f + std::min(0.0f, k) * SHADOW, pale = std::max(0.0f, k) * litTop;
                const auto ch = [&](uint32_t c) {
                    const float x = (float) c * dark;
                    return (uint32_t) std::min(255.0f, x + (255.0f - x) * pale);
                };
                return ch(lit & 0xff) | (ch((lit >> 8) & 0xff) << 8) | (ch((lit >> 16) & 0xff) << 16)
                        | ((uint32_t) std::lround(std::min(1.0f, std::max(0.0f, a)) * 255.0f) << 24);
            };
            *o++ = { centre.x, centre.y, centre.z, shade(BASE, alpha) };
            Vertex* rimOut = o + segs;
            const Turn* turn = turns[p.seed & 7];
            for (uint32_t k = 0; k < segs; k++) {
                const float ca = turn[k].ca, sa = turn[k].sa, j = jitter();
                // A short fade at the rim keeps the lit and shaded facets readable.
                const float tall = sa > 0 ? ry : rb;
                const float body = alpha * 0.92f * (1.0f + std::min(0.0f, sa) * BELLY_FADE);
                const float3 m = centre + ax * (ca * rx * BODY * j) + ay * (sa * tall * BODY * j);
                const float3 e = centre + ax * (ca * rx * RIM * j) + ay * (sa * tall * RIM * j);
                const float tone = sa > 0.25f ? 1.0f : (sa < -0.25f ? -1.0f : BASE);
                const uint32_t color = shade(tone, body);
                *o++ = { m.x, m.y, m.z, color };
                *rimOut++ = { e.x, e.y, e.z, color & 0x00ffffffu };
            }
        }
        if (count) {
            mSandVbRing[mSandRingAt]->setBufferAt(*mEngine, 0, VertexBuffer::BufferDescriptor(v,
                    count * kSandPuffVerts * sizeof(Vertex), [](void* b, size_t, void*) { free(b); }));
        } else {
            free(v);
        }
    }
    const size_t indices = count * kSandPuffIdx;
    rcm.setGeometryAt(rcm.getInstance(mSandEntity), 0, RenderableManager::PrimitiveType::TRIANGLES,
            mSandVbRing[mSandRingAt], mSandIb, 0, indices);
    mSandDrawn = count != 0;
}

void TtpRenderer::resetSandState() {
    mSandPuffs.clear();
    mSandOn.clear();
    mSandDue.clear();
    mSandPrevFwd.clear();
    mSandPrevSpd.clear();
}

// HOT TYRES (TTP_FRAME_DRIFT_TYRES): a drifting car's tyres glow where they meet
// the road (vglb weights the glow by the surface facing the deck), added over their
// lit albedo through the wheel groups' own instances (rebuildCarMerge).
// The heat BUILDS over the drift, at the rate of its look (what the slide saves),
// so a flick barely warms the tyres and a long clean slide makes them glow; it
// cools once the slide is over. Written only when it moves a step: every setParameter
// dirties that instance's UBO (the item boxes' throb has the same rule).
void TtpRenderer::renderDriftTyres(const TtpFrameInput& input, const TtpCarInput* cars,
        uint32_t nCars) {
    constexpr float BUILD = 0.8f;   // heat a second at the full look: lit through in ~1.25 s
    constexpr float COOL = 2.0f;    // 1/s, exponential
    constexpr float STEPS = 32.0f;                      // glow written in 1/32 steps
    // Warm orange, on the tyre's underside only (vglb): a red glow read as a
    // warning light, and a faint one over the whole tyre as mud.
    static const float3 GLOW = kDriftHeatTint * 0.75f;
    const bool on = (input.flags & TTP_FRAME_DRIFT_TYRES) != 0;
    const bool boostLook = (input.flags & TTP_FRAME_DRIFT_BOOST) != 0;
    mTyreHeat.resize(nCars, 0.0f);
    for (uint32_t i = 0; i < nCars; i++) {
        float& h = mTyreHeat[i];
        if (boostLook) {
            const float heat = on ? cars[i].driftHeat : 0.0f;
            // Linear, so the glow fills as steadily as the charge does. Same
            // line on both sides of release; the sim keeps the heat alive
            // while the kick runs, so there is no cosmetic cooldown clock.
            h = 0.8f * heat;
            continue;
        }
        const float d = on ? std::min(1.0f, std::max(0.0f, cars[i].drift)) : 0.0f;
        if (d > 0.05f) h = std::min(1.0f, h + BUILD * d * input.dt);
        else h *= std::exp(-COOL * input.dt);
        if (d <= 0.05f && h < 0.5f / STEPS) h = 0;
    }
    for (MergedGroup& g : mMergedCars) {
        if (g.car < 0 || g.ownMis.empty()) continue;
        const float h = (uint32_t) g.car < nCars ? mTyreHeat[(size_t) g.car] : 0.0f;
        const float q = std::round(h * STEPS) / STEPS;
        if (q != g.glowSet) {
            g.glowSet = q;
            for (MaterialInstance* mi : g.ownMis) mi->setParameter("glow", GLOW * q);
        }
        // The car can roll while the heat holds steady. Use the same
        // road-relative up as the car, independent of the wheel's spin.
        if (q == 0) continue;
        const auto& up = cars[g.car].up;
        const float3 down{ -up.x, -up.y, -up.z };
        if (dot(down, g.tyreDownSet) > 0.99999f) continue;
        g.tyreDownSet = down;
        for (MaterialInstance* mi : g.ownMis) mi->setParameter("tyreDown", down);
    }
}

// The tail lamps: lit while the brake costs the car speed (TtpCarInput::
// brakeLamp), written only on a change. The lamp cell's texels show at least
// this red (vglbflat.mat), so a lamp in the shade glows as one in the sun.
void TtpRenderer::renderBrakeLamps(const TtpCarInput* cars, uint32_t nCars) {
    static const float3 LIT = { 1.0f, 0.22f, 0.16f };   // display-encoded
    for (MergedGroup& g : mMergedCars) {
        if (g.lampMis.empty()) continue;
        const int lit = (uint32_t) g.car < nCars && cars[g.car].brakeLamp > 0;
        if (lit == g.lampLit) continue;
        g.lampLit = lit;
        for (MaterialInstance* mi : g.lampMis) mi->setParameter("brakeLamp", lit ? LIT : float3{ 0, 0, 0 });
    }
}

// Everything a car draws with: its body, its monster rig, the ghosts of both and the
// merged copies. None of it is shared between cars (loadInstancedProp's
// shareMaterials, off for the monster pools).
void TtpRenderer::collectCarShade() {
    auto& rcm = mEngine->getRenderableManager();
    mCarShade.resize(mCarAssets.size());
    for (uint32_t c = 0; c < mCarShade.size(); c++) {
        CarShade& cs = mCarShade[c];
        cs.mis.clear();
        cs.set = -1.0f;
        const auto take = [&](const utils::Entity* ents, size_t n) {
            for (size_t k = 0; k < n; k++) {
                const auto ri = rcm.getInstance(ents[k]);
                for (size_t p = 0; ri && p < rcm.getPrimitiveCount(ri); p++) {
                    MaterialInstance* mi = rcm.getMaterialInstanceAt(ri, p);
                    if (!mi || !mi->getMaterial()->hasParameter("shade")) continue;
                    if (std::find(cs.mis.begin(), cs.mis.end(), mi) == cs.mis.end()) cs.mis.push_back(mi);
                }
            }
        };
        for (gltfio::FilamentAsset* a : { mCarAssets[c], c < mCarGhostAssets.size() ? mCarGhostAssets[c] : nullptr }) {
            if (a) take(a->getEntities(), a->getEntityCount());
        }
        for (const auto* pool : { &mMonsterInstances, &mMonsterGhostInstances }) {
            if (c < pool->size() && (*pool)[c]) take((*pool)[c]->getEntities(), (*pool)[c]->getEntityCount());
        }
        for (const MergedGroup& g : mMergedCars) if (g.car == (int) c) take(&g.ent, 1);
    }
}

// The deck's shade on the car over it: the sun's share over its footprint, eased so
// a post's thin shadow is no blink, written only when it moves a step (the drift
// glow's rule). Never quite all of the sun, so a livery still reads in a tunnel.
void TtpRenderer::renderCarShade(const TtpCarInput* cars, uint32_t nCars, float dt) {
    constexpr float EASE = 0.1f, MOST = 0.85f, STEPS = 32.0f;
    const bool on = mTrack && mRoadShade.w && mRoadVisLatHalf > 0 && mRoadShade.key == mBakedKey
            && !mGallery;
    for (uint32_t c = 0; c < nCars && c < mCarShade.size(); c++) {
        CarShade& cs = mCarShade[c];
        if (!on) {
            cs.now = -1.0f;   // the first shade read is taken whole, not eased into
        } else {
            const float s = cars[c].trackS, lat = cars[c].trackLat, l = cars[c].halfLen, w = cars[c].halfWid;
            const float want = MOST * (1.0f - 0.2f * (roadSun(s, lat) + roadSun(s + l, lat) + roadSun(s - l, lat)
                    + roadSun(s, lat + w) + roadSun(s, lat - w)));
            cs.now = cs.now < 0 ? want : cs.now + (want - cs.now) * (1.0f - std::exp(-dt / EASE));
        }
        if (mCarMergeDirty) continue;   // its instances may be gone; the regroup writes it
        const float q = std::round(std::max(0.0f, cs.now) * STEPS) / STEPS;
        if (q == cs.set) continue;
        cs.set = q;
        for (MaterialInstance* mi : cs.mis) mi->setParameter("shade", q);
    }
}

void TtpRenderer::renderSkids(const TtpFrameInput& input, const TtpCarInput* cars,
        uint32_t nCars) {

    // The rubber ablation arm gates the WHOLE layer — CPU raster, the
    // setImage uploads and the throttled mip refresh below — not just the
    // shader tap applyRoadDebug zeroes. Without this, a `-rubber` sweep
    // measured only the tap and the upload half of the layer was
    // unattributable (its cost is a p95 item the median cannot see).
    if (!(mRoadMask & kFeatRoadRubber)) return;

    // Skid trails — the SkidMarks.js channels (slip past SKID_THRESH, curb
    // scrub, spin-out scribbles, brake bite, launch scratch) driving STAMPS
    // into the track-space rubber texture instead of a pooled world mesh.
    // Each marking wheel is projected to (s, lat), grows a connected ribbon
    // there — the stamp's rear edge is the previous stamp's front edge — and
    // commits a segment once it spans SKID_SEG_MIN. Ink is PERMANENT until
    // the race-restart wipe — there is no decay pass, by decision: the layer's
    // steady-state cost is then just a few CPU-rasterized quads, their
    // sub-rect uploads, the throttled mip refresh below, and vroad's one tap,
    // and a racing line rubbers in over the laps like a real toy track.
    //
    // What the mesh pool had that this deliberately does not: the live stamp
    // that stretched to the tyre every frame. Additive accumulation cannot
    // rewrite, so a trail trails the tyre by up to SKID_SEG_MIN — which is
    // why SEG_MIN is small. The pool's 0.25 was a RING-BUFFER budget
    // (slots × length = seconds of rubber); no pool, no budget, and 0.25 cost
    // the look twice over: arcs came out as quarter-unit straight facets
    // (~10° corners on a donut), and marks popped in a visible chunk at a
    // time behind the tyre. At 0.06 a marking wheel commits roughly every
    // frame at speed, so the facets shrink to per-frame travel and the trail
    // hugs the tyre. Per-frame stamp count is bounded by wheels, not by
    // SEG_MIN, so this costs nothing.
    if (mRubber.tex && mTrack && !mWheelTrails.empty()) {
        // The restart wipe goes FIRST, so the frame that wipes still lands
        // its own fresh stamps — the order the old clear-on-the-stamp-pass
        // gave. A memset + full upload, never a GPU clear (a draw-less clear
        // rides a pass the FrameGraph is free to cull, and on the A10X it
        // did — the layer has no passes at all now).
        if (mSkidWipe) {
            // Each regenerates its mip chain itself — no mipsDirty needed here.
            clearSkidLayer(mRubber);
            clearSkidLayer(mSpill);
            mSpillCarry.clear();
            mSkidWipe = false;
        }
        constexpr float SKID_MAX_OPACITY = 0.28f, SKID_THRESH = 0.2f;
        // A drift's rubber (TTP_FRAME_DRIFT_RUBBER), by TtpCarInput::drift:
        // laid at the deck's cap on summed ink in one pass (vroad's skidColor
        // .a), and wider than the tyre, so a slid line reads on fresh asphalt.
        constexpr float SKID_DRIFT_OPACITY = 0.48f, SKID_DRIFT_WIDEN = 0.6f;
        constexpr float SKID_SEG_MIN = 0.06f, SKID_SEG_MAX = 1.5f;
        constexpr float SKID_EDGE_DOT = 0.3f, SKID_BRAKE_MIN = 0.6f;
        constexpr float SKID_LAUNCH_MIN = 0.5f;
        constexpr float SKID_ATTACK = 0.1f;  // s from nothing to full strength
        constexpr float SKID_RELEASE = 0.4f; // s from full strength to nothing
        const float L = mTrack->length;
        const auto wrapS = [&](float d) {
            return (L > 0) ? d - L * std::round(d / L) : d;
        };
        // One committed segment → one 4-column stamp rasterized on the CPU
        // into the rubber buffer, in TEXEL space (x = s/L × W unwrapped — the
        // raster wraps per write, so a segment straddling the start line
        // needs no second copy; y = lat mapped across the height). Corner
        // s-values arrive RELATIVE to the segment's own centre so the lap
        // wrap is taken once, not per corner.
        //
        // `x0` is the segment centre's texel column in `ly`: the rubber's runs
        // round the lap, the spill's within its window (buildSpillLayer). Both
        // share the s density (texPerS) and the lat rows, so the shape is the
        // same texels in either.
        const float texPerS = L > 0 ? (float) mRubber.w / L : 0.0f;
        const auto stamp = [&](InkLayer& ly, float x0, const float2& rL, const float2& rR,
                const float2& fL, const float2& fR, float peak) {
            const float2 e[2][2] = { { rL, rR }, { fL, fR } };
            // The outer columns ARE the tyre's contact width and the ink
            // columns sit one small step inside, so the whole footprint —
            // skirt included — is exactly the wheel and the flat core is most
            // of it. The ramp is pure anti-aliasing, sized to the texel
            // footprint ALONG THE MARK'S WIDTH DIRECTION: a straight mark's
            // edges are resolved by the fine lat axis and stay crisp, while a
            // slalom's diagonal segments alias against the coarser s axis and
            // widen to what a smooth diagonal actually needs. One isotropic
            // ramp was tried both ways first: sized to the coarse axis it
            // smeared the straights, sized under a texel the diagonals came
            // out as a staircase. (And the width itself is not the knob: a
            // fraction-of-width feather ate the core into a smear, a skirt
            // OUTSIDE the width read as marks wider than the wheels.)
            const float2 rw{ rR.x - rL.x, rR.y - rL.y };
            const float wlen = std::sqrt(rw.x * rw.x + rw.y * rw.y);
            float ramp = 1.3f * mSkidTexelLat;
            if (wlen > 1e-5f) {
                const float ws = rw.x / wlen, wl = rw.y / wlen;
                ramp = 1.3f * std::sqrt(ws * ws * mSkidTexelS * mSkidTexelS
                        + wl * wl * mSkidTexelLat * mSkidTexelLat);
            }
            // The 8 column points in texel space, and the mesh pool's old ink
            // profile: outer columns zero, inner pair at peak, the ramp being
            // the k2 sliver between them.
            float2 tp[2][4];
            float tink[4];
            const float texH = (float) ly.h;
            for (int ed = 0; ed < 2; ed++) {
                const float2& a = e[ed][0];
                const float2& b = e[ed][1];
                float2 d{ b.x - a.x, b.y - a.y };
                const float len = std::sqrt(d.x * d.x + d.y * d.y);
                const float k2 = len > 1e-5f ? std::min(0.4f, ramp / len) : 0.0f;
                d.x *= k2; d.y *= k2;
                const float2 cols[4] = { a, { a.x + d.x, a.y + d.y },
                                         { b.x - d.x, b.y - d.y }, b };
                for (int k = 0; k < 4; k++) {
                    tp[ed][k] = {
                        x0 + cols[k].x * texPerS,
                        (cols[k].y / mSkidLatHalf * 0.5f + 0.5f) * texH,
                    };
                    tink[k] = (k == 0 || k == 3) ? 0.0f : peak;
                }
            }
            // The same diagonal split the stamp mesh's index pattern used:
            // per column pair, (rear k, front k+1, rear k+1) and
            // (rear k, front k, front k+1).
            for (int k = 0; k < 3; k++) {
                const float2 t1[3] = { tp[0][k], tp[1][k + 1], tp[0][k + 1] };
                const float i1[3] = { tink[k], tink[k + 1], tink[k + 1] };
                rasterSkidTri(ly, t1, i1);
                const float2 t2[3] = { tp[0][k], tp[1][k], tp[1][k + 1] };
                const float i2[3] = { tink[k], tink[k], tink[k + 1] };
                rasterSkidTri(ly, t2, i2);
            }
            // The stamp's dirty rect, one texel padded. Merged into a
            // touching rect when there is one (a car's four wheels land
            // together), appended otherwise — renderSkids uploads and clears
            // the list every frame, so it never grows past this frame's
            // stamps.
            SkidRect r{ (int) std::floor(std::min(std::min(tp[0][0].x, tp[0][3].x),
                                std::min(tp[1][0].x, tp[1][3].x))) - 1,
                        (int) std::floor(std::min(std::min(tp[0][0].y, tp[0][3].y),
                                std::min(tp[1][0].y, tp[1][3].y))) - 1,
                        (int) std::ceil(std::max(std::max(tp[0][0].x, tp[0][3].x),
                                std::max(tp[1][0].x, tp[1][3].x))) + 1,
                        (int) std::ceil(std::max(std::max(tp[0][0].y, tp[0][3].y),
                                std::max(tp[1][0].y, tp[1][3].y))) + 1 };
            for (SkidRect& q : ly.dirty) {
                if (r.x0 <= q.x1 + 8 && q.x0 <= r.x1 + 8
                        && r.y0 <= q.y1 + 8 && q.y0 <= r.y1 + 8) {
                    q.x0 = std::min(q.x0, r.x0); q.y0 = std::min(q.y0, r.y0);
                    q.x1 = std::max(q.x1, r.x1); q.y1 = std::max(q.y1, r.y1);
                    return;
                }
            }
            ly.dirty.push_back(r);
        };
        // A slick's spill (buildSpillLayer): the left or right tyres that roll
        // through one carry its colour for kSpillTravel of travel, printing
        // even where they roll clean, fading over the last part.
        constexpr float SPILL_PEAK = 0.85f;
        constexpr float SPILL_CLEAR = 1.4f, SPILL_FADE_IN = 2.0f;    // radii; u
        if (!mSpillWins.empty() && mSpillCarry.size() < nCars) mSpillCarry.resize(nCars);
        for (uint32_t i = 0; i < nCars; i++) {
            const TtpCarInput& c = cars[i];
            if (mCarWheels.size() <= i) continue;
            if (mWheelTrails.size() < (size_t) (i + 1) * 4) continue;
            CarWheels& cw = mCarWheels[i];
            WheelTrail* trails = &mWheelTrails[i * 4];
            const float spd = c.spd; // NORMALIZED v/vmax, like the JS snapshot
            const bool scrub = c.scrub > 0.5f;
            const bool spinning = std::fabs(c.spin) > 0.05f;
            const float3 fwd = { c.forward.x, c.forward.y, c.forward.z };
            const float3 up = { c.up.x, c.up.y, c.up.z };
            const float3 posW = { c.pos.x, c.pos.y, c.pos.z };
            // Wheel contact patches from the posed wheel nodes (whirl included,
            // lean/dive not — JS wheels are children of the yawed car, not the
            // leaning body). project() takes them to (s, lat); no deck drop and
            // no ridge lift any more — the stamp is paint in the road's own
            // shader, so there is nothing to hover above the facets.
            static const mat4f FLIP = mat4f::rotation(M_PI, float3{ 0, 1, 0 });
            const float3 right = normalize(cross(up, fwd));
            const mat4f m2{ float4{ right, 0 }, float4{ up, 0 }, float4{ fwd, 0 },
                            float4{ posW, 1 } };
            const mat4f poseSpun = (c.spin != 0)
                    ? m2 * mat4f::rotation(c.spin, float3{ 0, 1, 0 }) * FLIP
                    : m2 * FLIP;
            // While the monster transform is up the car's own wheels are scaled
            // to nothing and the RIG's fat tyres are the ones on the road, so
            // the trails come off THEIR contact points and carry THEIR width.
            // The rig rides the same `base` frame the car does (rigPose = flat
            // at the rig's scale), so its rest translations, scaled, live in
            // this very local space.
            const bool onRig = c.monster > 0.5f && mMonsterWheels.size() > i
                    && !mMonsterWheels[i].bl.isNull();
            const MonsterWheels* mwp = onRig ? &mMonsterWheels[i] : nullptr;
            const float rs = cw.rigScale;
            const float3 wlocal[4] = {
                mwp ? mwp->flT * rs : cw.flT, mwp ? mwp->frT * rs : cw.frT,
                mwp ? mwp->blT * rs : cw.blT, mwp ? mwp->brT * rs : cw.brT,
            };
            const float tyreHalfW = (mwp && mMonsterSkidWidth > 0
                    ? mMonsterSkidWidth * rs : cw.skidWidth) / 2;
            const auto wheelAt = [&](int wi) {
                const float3 gp = (poseSpun * float4{ wlocal[wi], 1 }).xyz;
                int& hint = trails[wi].projHint;
                if (hint < 0 && mDecalProjHint.size() > i) hint = mDecalProjHint[i]; // seed from the car
                float2 at{ 0, 0 };
                mTrack->project(gp, up, at.x, at.y, &hint);
                return at;
            };
            // Spill: a side picks it up where one of its tyres touches a slick,
            // spinning or not (a monster truck rolls straight through), uses it
            // up by the distance the car covers (a teleport uses it all), and
            // never prints in the air. Read off all four wheels before anything
            // below decides who marks: a slow or hopping car gets wet too (the
            // hop is only drawn; the sim has it on the deck).
            float spillPeak[2] = { 0, 0 };   // left, right
            SpillCarry* carry = mSpillWins.empty() ? nullptr : &mSpillCarry[i];
            if (carry) {
                const float moved = length(posW - carry->at);
                carry->at = posW;
                for (float& left : carry->left) left = std::max(0.0f, left - moved);
                if (c.airborne < 0.5f) {
                    for (size_t k = 0; k < mSpillWins.size() && k < mTrack->oils.size(); k++) {
                        const TrackBin::Oil& o = mTrack->oils[k];
                        const float reach = o.radius + tyreHalfW;
                        if (std::fabs(wrapS(c.trackS - o.s)) > reach + 1.0f) continue; // no wheel near
                        for (int wi = 0; wi < 4; wi++) {
                            const float2 at = wheelAt(wi);
                            const float ds = wrapS(at.x - o.s), dl = at.y - o.lat;
                            if (ds * ds + dl * dl >= reach * reach) continue;
                            carry->win = (int) k;
                            carry->left[wi & 1] = kSpillTravel;
                        }
                    }
                    for (int side = 0; side < 2; side++) {
                        spillPeak[side] = SPILL_PEAK
                                * std::min(1.0f, 1.6f * carry->left[side] / kSpillTravel);
                    }
                }
            }
            // A hopping car's tyres are off the deck: no rubber until it lands.
            if ((spd <= 0.05f && !scrub) || c.hop > 0) {
                for (int wi = 0; wi < 4; wi++) trails[wi].seeded = false;
                continue;
            }
            const float turn = std::min(1.0f, std::fabs(c.steer));
            const float slip = scrub ? 1.0f
                    : std::max(0.0f, (turn - SKID_THRESH) / (1.0f - SKID_THRESH));
            const float brakeBite = (c.brake > SKID_BRAKE_MIN && spd > 0.25f)
                    ? (c.brake - SKID_BRAKE_MIN) / (1.0f - SKID_BRAKE_MIN) : 0.0f;
            const float launch = (cw.accelNorm > SKID_LAUNCH_MIN && spd < 0.5f)
                    ? std::min(1.0f, (cw.accelNorm - SKID_LAUNCH_MIN) / (1.0f - SKID_LAUNCH_MIN))
                            * (1.0f - spd / 0.5f) * 0.6f : 0.0f;
            const float raw = (scrub || spinning) ? 1.0f
                    : std::min(1.0f, std::max(slip * 1.3f, std::max(brakeBite, launch)));
            // Attack over SKID_ATTACK, release over the slower SKID_RELEASE
            // (SkidMarks.js released only — it attacked in a single frame).
            // The RELEASE is load-bearing: a scuff that stops dead leaves a
            // DASH, because bots weaving down a bendy stretch cross the scuff
            // threshold every few frames, and every dip would end the ribbon.
            // Holding the strength through the dips keeps one trail that fades.
            // The ATTACK is what makes a mark read as being LAID DOWN, because
            // `raw` is all but binary in practice: the phone's brake is a 0/1,
            // so `brakeBite` is only ever exactly 1.0, and `slip * 1.3`
            // saturates at a steer input of 0.815 that any real corner passes.
            // Unramped, every scuff arrived at peak ink already formed. A tenth
            // of a second is roughly the first car length getting dark.
            cw.skidHold = raw > cw.skidHold
                    ? std::min(raw, cw.skidHold + input.dt / SKID_ATTACK)
                    : std::max(raw, cw.skidHold - input.dt / SKID_RELEASE);
            // Tyres off the deck mark nothing, and the mark cuts rather than
            // fading: touching down lays a fresh one through the attack.
            if (c.airborne > 0.5f) cw.skidHold = 0;
            const float strength = cw.skidHold;
            // The four-wheel channel releases on the same taper, so the fronts
            // fade out with the rears instead of stopping mid-mark.
            cw.skidAllHold = (scrub || spinning) ? 1.0f
                    : std::max(0.0f, cw.skidAllHold - input.dt / SKID_RELEASE);
            // A PLAYER's car only (one a view follows): the drift rubber stays
            // on the road, and the bots slide nearly every corner.
            bool followed = false;
            for (uint32_t k = 0; k < input.viewCount; k++) {
                followed = followed || ttp_frame_views(&input)[k].car == (int32_t) i;
            }
            const float drift = followed && (input.flags & TTP_FRAME_DRIFT_RUBBER)
                    ? std::min(1.0f, std::max(0.0f, c.drift)) : 0.0f;
            const float halfW = tyreHalfW * (1.0f + SKID_DRIFT_WIDEN * drift);
            // Anchored at the wheel node's ground point (the contact patch
            // centre), with NO lead along the body axis: a body yawed off its
            // travel (drift slip, spin-out) would put any such shift ACROSS
            // the trail. The head lags by the commit distance (see the block
            // above), which stays under the tyre.
            for (int wi = 0; wi < 4; wi++) {
                WheelTrail& st = trails[wi];
                const float spill = spillPeak[wi & 1];
                // The rears lay rubber; a front only with the four-wheel
                // channel, and it prints its side's spill without it.
                const bool rubber = wi >= 2 || cw.skidAllHold > 0.02f;
                if (!rubber && spill <= 0) {
                    st.seeded = false;
                    continue;
                }
                const float2 cur = wheelAt(wi);
                const float ws = cur.x, wl = cur.y;
                // A tyre on the sand always grooves it, whatever the scuff
                // channels say, and only that tyre: the one still on the
                // asphalt leaves no rubber for it.
                const TrackBin::Sample here = mTrack->sand > 0 ? mTrack->frameAt(ws) : TrackBin::Sample{};
                const bool grooving = here.sandOn(wl) > 0 && c.airborne < 0.5f
                        && here.pastAsphalt(wl);
                const float strengthHere = !rubber ? 0.0f : grooving ? 1.0f : strength;
                if (!st.seeded) {
                    st.last = cur;
                    st.seeded = true;
                    st.hasEdge = false;
                    continue;
                }
                const float2 seg{ wrapS(cur.x - st.last.x), cur.y - st.last.y };
                const float dist = std::sqrt(seg.x * seg.x + seg.y * seg.y);
                if (dist > SKID_SEG_MAX || (strengthHere <= 0.02f && spill <= 0)) {
                    // Teleport, or not marking. Re-anchor on the wheel EVERY
                    // frame while quiet, not just once it has moved a segment:
                    // a parked `last` up to SEG_MIN behind the tyre made the
                    // next scuff's first stamp span the whole gap in one frame
                    // at full ink — at the pool era's SEG_MIN 0.25, a brake
                    // tap POPPED a mark 0.19 u long out of 0.075 u of travel,
                    // on a car 0.88 u long.
                    st.last = cur;
                    st.hasEdge = false;
                    continue;
                }
                if (dist < SKID_SEG_MIN) continue; // grows silently until commit
                const float2 dir{ seg.x / dist, seg.y / dist };
                if (st.hasEdge
                        && st.dir.x * dir.x + st.dir.y * dir.y < SKID_EDGE_DOT) {
                    st.hasEdge = false; // sharp bend: don't stretch back to it
                }
                const float2 perp{ -dir.y * halfW, dir.x * halfW };
                // The rear edge reuses the previous stamp's front edge verbatim
                // (shared joint edges keep bends watertight); its s arrives
                // relative to `cur` so the wrap is consistent across the joint.
                float2 rL, rR;
                if (st.hasEdge) {
                    rL = st.edgeL;
                    rR = st.edgeR;
                } else {
                    rL = { st.last.x - perp.x, st.last.y - perp.y };
                    rR = { st.last.x + perp.x, st.last.y + perp.y };
                }
                const float2 fL{ cur.x - perp.x, cur.y - perp.y };
                const float2 fR{ cur.x + perp.x, cur.y + perp.y };
                const auto rel = [&](const float2& p) {
                    return float2{ wrapS(p.x - cur.x), p.y };
                };
                if (strengthHere > 0.02f) {
                    const float u0 = (L > 0) ? (cur.x - L * std::floor(cur.x / L)) / L : 0.0f;
                    stamp(mRubber, u0 * (float) mRubber.w, rel(rL), rel(rR), rel(fL), rel(fR),
                            (SKID_MAX_OPACITY + (SKID_DRIFT_OPACITY - SKID_MAX_OPACITY) * drift)
                                    * std::min(1.0f, strengthHere));
                }
                if (spill > 0) {
                    // Inside its window only: a print never lands where no
                    // chunk taps the layer. A wheel outside it (a rear one
                    // behind the slick as the car picks it up) skips its
                    // stamp; the car's travel ends the carry, and the window
                    // spans all of it. A stamp reaches at most SKID_SEG_MAX
                    // behind the wheel, inside the gap between windows.
                    const SpillWindow& sw = mSpillWins[(size_t) carry->win];
                    const float local = wrapS(cur.x - sw.s0);
                    // And never round the puddle itself: the spin-out's
                    // scribble would blur its edge. Prints begin SPILL_CLEAR
                    // radii out and fade in over SPILL_FADE_IN.
                    const TrackBin::Oil& o = mTrack->oils[(size_t) carry->win];
                    const float ds = wrapS(cur.x - o.s), dl = cur.y - o.lat;
                    const float clear = std::sqrt(ds * ds + dl * dl) - SPILL_CLEAR * o.radius;
                    if (local > 0.5f && local < sw.span - 0.5f && clear > 0) {
                        stamp(mSpill, (float) sw.x0 + local * texPerS,
                                rel(rL), rel(rR), rel(fL), rel(fR),
                                spill * std::min(1.0f, clear / SPILL_FADE_IN));
                    }
                }
                st.edgeL = fL;
                st.edgeR = fR;
                st.hasEdge = true;
                st.dir = dir;
                st.last = cur;
            }
        }
        // Dirty rects are uploaded by the drawn frame (flushSkidLayer). A frame stepped
        // undrawn (advance) leaves them here, and a wind is thousands of those before a
        // drawn one — so the list is bounded: past kSkidDirtyMax it collapses to its
        // union, one upload of at most the layer. uploadSkidRects wraps and clamps it
        // like any other.
        for (InkLayer* ly : { &mRubber, &mSpill }) {
            std::vector<SkidRect>& d = ly->dirty;
            if (d.size() <= kSkidDirtyMax) continue;
            for (size_t i = 1; i < d.size(); i++) {
                d[0].x0 = std::min(d[0].x0, d[i].x0);
                d[0].y0 = std::min(d[0].y0, d[i].y0);
                d[0].x1 = std::max(d[0].x1, d[i].x1);
                d[0].y1 = std::max(d[0].y1, d[i].y1);
            }
            d.resize(1);
        }
    }
}

// The Android GL fallback only. Filament sorts an opaque draw by PRIORITY, then
// a coarse depth bucket, then material, so the opaque programs interleave across
// the depth buckets of every cell and each program switch costs the driver CPU.
// On a GPU with hidden-surface removal front-to-back order buys nothing, so give
// each opaque MATERIAL its own priority class: draws then group by program
// first. Blended renderables keep their priorities (the blend order is distance,
// and the overlay's 7 must stay last). Pixels are the depth test's either way.
void TtpRenderer::applyGlPriorities() {
    if (!mScene || !mAndroidGl) return;
    auto& rcm = mEngine->getRenderableManager();
    std::unordered_map<const Material*, uint8_t> classes;
    uint32_t touched = 0;
    mScene->forEach([&](utils::Entity e) {
        const auto ri = rcm.getInstance(e);
        if (!ri || rcm.getPrimitiveCount(ri) == 0) return;
        const MaterialInstance* mi = rcm.getMaterialInstanceAt(ri, 0);
        if (!mi) return;
        const Material* m = mi->getMaterial();
        const auto mode = m->getBlendingMode();
        if (mode != Material::BlendingMode::OPAQUE && mode != Material::BlendingMode::MASKED) return;
        auto it = classes.find(m);
        if (it == classes.end()) {
            // Seven classes (0..6): the eighth is the overlay's. Materials past
            // the seventh share the last class.
            it = classes.emplace(m, (uint8_t) std::min<size_t>(classes.size(), 6)).first;
        }
        rcm.setPriority(ri, it->second);
        touched++;
    });
    utils::slog.i << "ttp: Android GL priorities: " << classes.size() << " opaque materials over "
            << touched << " renderables" << utils::io::endl;
}

// The ink layers' GPU side, for a DRAWN frame: this frame's stamps up into the
// textures, then the mip chains. Before beginFrame, so ink stamped this frame is
// drawn this frame.
void TtpRenderer::flushSkidLayers() {
    flushSkidLayer(mRubber);
    flushSkidLayer(mSpill);
}

void TtpRenderer::flushSkidLayer(InkLayer& ly) {
    if (!ly.tex) return;
        // The upload: every frame that commits a stamp, at every cell count.
    // It runs BEFORE beginFrame, so ink stamped this frame is drawn this
    // frame and the ribbon's visible head is the tyre's own position.
    //
    // THERE WAS A ~30 Hz THROTTLE HERE AND IT BOUGHT NOTHING, which is
    // why there is no rate limit to find. It cost the half a player can
    // SEE — a trail's head lags the tyre by upload latency times road
    // speed, up to half a car length of bare road at VMAX — on the theory
    // that the driver pays per upload EVENT on this in-flight texture.
    // Measured against no throttle it is a null, and ablating the layer
    // WHOLE is not: the layer's cost is the tap and the CPU raster.
    // `shells/androidtv/CLAUDE.md` has the sweep and its controls.
    // Do not reintroduce one without re-running that sweep — the reading
    // the throttle originally came from was taken in a frame carrying ~7 ms
    // of a car-shadow path that no longer exists.
        if (!ly.dirty.empty()) {
        uploadSkidRects(ly);
        ly.mipsDirty = true;
    }
    // Frames went by undrawn (advance) since the last draw: the deep levels' throttle
    // below assumes their marks are a few frames stale at worst, which does not hold
    // for marks laid a lap ago, so finish the deep pass now (the near levels went up
    // with the upload above) and the first drawn frame after a wind is complete.
    if (ly.catchUp) {
        ly.catchUp = false;
        ly.mipsDirty = false; ly.mipsAt = mTime;
        do { refreshSkidMips(ly); } while (ly.mipLevel != 0 || !ly.mipDirty.empty());
        return;
    }
        // Refresh the rubber layer's DEEP mip levels, throttled. The tap is mipped
    // (bindSkidLayer): without mips, the deck ahead minifies a
    // 8k-wide layer through single-texel lookups and every mark
    // SCINTILLATES in motion, which the eye reads as the track itself
    // flickering. The refresh is INCREMENTAL — CPU box-filter under the
    // dirty rects, per-level sub-rect uploads (refreshSkidMips) — because
    // the full-chain generateMipmaps this used to be measured ~10 dropped
    // frames/s on the reference Android box, invisible in the GPU median.
    // The near levels already followed level 0 in uploadSkidRects; only the
    // far deck reads what is left, so it rides a ~7 Hz throttle, ONE LEVEL
    // PER FRAME (refreshSkidMips says why both).
    if (ly.mipLevel > 0 || (ly.mipsDirty && mTime - ly.mipsAt > 0.15f)) {
        if (ly.mipLevel == 0) { ly.mipsDirty = false; ly.mipsAt = mTime; }
        refreshSkidMips(ly);
    }
}

void TtpRenderer::renderAmbient(const TtpFrameInput& input) {

    // Ambient sprite size. THREE.Points are sized in SCREEN space — its shader
    // is `gl_PointSize = size * (canvasHeight/2) / distance` — so a particle's
    // world extent works out to `size × rows × tan(fov/2)`, where `rows` is the
    // split-screen row count. That layout term is an accident of three using the
    // WHOLE canvas height while rendering into a cell, and it means the same
    // theme draws snow twice as big in a 4-player race as in a 1-player one.
    // Matching it is the parity goal, so we fit the same number each frame; if
    // the three side ever loses the quirk, this collapses to a constant.
    if (mPollenMat) {
        const uint32_t vc = input.viewCount;
        // (Rain grows by the root of that: a streak doubled for a split's
        // cell is a bar across a picture a quarter the size, and one left at
        // its solo size is under a pixel there.)
        const uint32_t rows = gridDims(vc ? vc : 1).rows;
        const float grow = mAmbStreak > 0 ? std::sqrt((float) rows) : (float) rows;
        const float fov = vc ? ttp_frame_views(&input)[0].fov : 50.0f;
        mAmbHalfSize = mAmbSize * grow * std::tan(fov * (float) M_PI / 360.0f);
        mAmbTime = mTime;
        mPollenMat->setParameter("halfSize", mAmbHalfSize);
        mPollenMat->setParameter("time", mAmbTime); // drives the shader-side drift
        // The COUNT is per camera too: every cell draws its own box, so a
        // split multiplies the cloud's vertex work by its cells — and on the
        // Android box that work was the whole of the snow cup's cost over
        // the beach (docs/perf/androidtv-frame-map.md). A cell draws the
        // first count/cells particles in a box shrunk by sqrt(cells): the
        // same flakes per unit of world as the solo view has, nearest the
        // camera, and the far ones — a few pixels in a quarter-size cell —
        // are what goes. `lite` then drops the floor tap and the fog from
        // the vertex stage in those cells: the shrunk box ends inside the
        // fog's onset, and a flake failing to settle is under what the eye
        // resolves there (vpoint.mat).
        const bool nearby = isLiteSplit(input) && mTrack
                && (mTrack->ambKind == ttp::rt::AMB_FLAKE || mTrack->ambKind == ttp::rt::AMB_RAIN);
        const uint32_t cells = std::max(1u, vc);
        const float normalBox = kAmbBox / std::sqrt((float) cells);
        const float box = nearby ? std::min(normalBox, 20.0f) : normalBox;
        if (vc != mAmbCells || nearby != mNearbyWeather) {
            mNearbyWeather = nearby;
            mPollenMat->setParameter("nearby", nearby ? 1.0f : 0.0f);
            mAmbCells = vc;
            auto& rcm = mEngine->getRenderableManager();
            const auto ri = rcm.getInstance(mPollen.entity);
            const uint32_t particles = (uint32_t) mPollen.idx.size() / 3;
            if (ri && particles) {
                rcm.setGeometryAt(ri, 0, RenderableManager::PrimitiveType::TRIANGLES,
                        mPollen.vb, mPollen.ib, 0, std::max(1u, particles / cells) * 3);
            }
            mPollenMat->setParameter("boxXZ", box);
            mPollenMat->setParameter("lite", vc >= 3 ? 1.0f : 0.0f);
        }
        // Rain blows at each cell's camera: its drift moves on by this
        // frame's step against that camera's heading, so a turn swings the
        // wind round and never moves the field. The drift is kept inside one
        // wrap box, a whole box at a time, which the shader's wrap cannot see
        // (the same float as the boxXZ uniform). An undrawn frame steps too.
        if (mAmbStreak > 0 && vc) {
            const float dt = std::min(0.1f, std::max(0.0f, mTime - mAmbDriftAt));
            mAmbDriftAt = mTime;
            const float bx = box;
            mAmbDrift.resize(vc, float4{ 0.0f });
            const TtpViewInput* views = ttp_frame_views(&input);
            for (uint32_t i = 0; i < vc; i++) {
                // The heading: forward's x/z plus up's, which point the same
                // way at any pitch from level to straight down.
                const float* w = views[i].world;   // column-major: right, up, back, eye
                const float hx = w[4] - w[8], hz = w[6] - w[10];
                const float hl = std::sqrt(hx * hx + hz * hz);
                float4& d = mAmbDrift[i];
                if (hl > 1e-4f) {
                    d.z = -hx / hl * mAmbWind;
                    d.w = -hz / hl * mAmbWind;
                }
                d.x += d.z * dt;
                d.y += d.w * dt;
                d.x -= bx * std::floor(d.x / bx);
                d.y -= bx * std::floor(d.y / bx);
            }
        }
    }
    // The cup's ambient life: world-sized, so no rows fit, and culled on its
    // tiles' bounds.
    if (mLifeMat) {
        mLifeMat->setParameter("time", mTime);
        const uint32_t vc = input.viewCount;
        if (vc && vc != mLifeCells) {
            mLifeCells = vc;
            mLifeMat->setParameter("lite", vc >= 3 ? 1.0f : 0.0f);
        }
    }
}

// ---------------------------------------------------------------------------
// The ambient cloud's per-cell subset. vpoint.mat wraps every sprite into a
// box around the cell's camera, but only a few percent of that box is inside
// the cell's frustum, and the rest of the sprites are vertex-shaded and then
// clipped whole. So each cell draws only the sprites that CAN reach its
// frustum: the shader's motion replayed on the CPU, conservatively, and the
// survivors' indices written in ascending order. Same vertex buffer, same
// material instance, same renderable, same relative order among every sprite
// that touches a pixel: the pixels are the full draw's.
//
// Conservative means: every quantity the GPU rounds differently is an interval
// here. The bob (a sin this never evaluates) is its whole envelope, and every
// wrap is taken on an interval widened by kAmbCullEps plus a bound on the fp32
// error at that magnitude, so a sprite near a seam is tested at BOTH images.
// The uniforms the shader reads at mediump may load as fp32 or as a half,
// rounded to nearest or toward zero, so where time multiplies them (fall,
// wind) the wrap interval also spans every position those loads can reach,
// and where they only bound the sprite (halfSize, bob) they are rounded up:
// a sprite is culled only if it misses the frustum under every reading. The
// parameters themselves stay exactly as authored. The intervals are tested
// against the near and side planes only (the colour pass's projection has no
// far clip that a sprite could hide behind).
// ---------------------------------------------------------------------------
namespace {

constexpr double kAmbCullEps = 0.05;
// ~16 ulp of an fp32 value of magnitude m: 16 * 2^-23 * m.
inline double ambUlp16(double m) { return m * (1.0 / 524288.0); }
// The most a mediump (fp16) load can round a value up: half a half's ulp is
// 2^-11 of it at most; this is 2^-10, plus the subnormal floor.
inline double ambMediumpMax(double m) { return std::fabs(m) * (1.0 + 1.0 / 1024.0) + 1e-7; }

// floor without a libm call where it fits an int32: armv7 has no rounding
// instruction, and -fno-builtin makes even fabs a call.
inline double ambFloor(double x) {
    if (!(x < 2147483647.0 && x > -2147483647.0)) return std::floor(x);
    const double i = (double) (int32_t) x;
    return i > x ? i - 1.0 : i;
}

// The most a mediump load can move x. An fp32 load is exact; a half rounded
// toward zero drops x's remainder on the half grid at its magnitude, and one
// rounded to nearest never moves it further than that.
inline double ambMediumpErr(float x) {
    const double m = std::fabs((double) x);
    int e = 0;
    std::frexp(m, &e);   // m = f 2^e, f in [0.5, 1)
    const double step = std::ldexp(1.0, std::max(e - 1, -14) - 10);   // a half's ulp there
    return m - step * ambFloor(m / step);
}

// One cell's replay of vpoint.mat's motion, set up once per cell per frame.
// Every interval is [lo, lo + len] with a fixed len per axis, in the wrap
// box's local frame (x and z from the box's low corner, y from the band's
// floor). The frustum's near and side planes are WORLD-space planes over that
// frame, h(q) = a . q + b a view-space distance; a plane is linear, so its
// largest h over an interval box is a . lo plus the a > 0 lengths, and both
// those and the sprite's radius are folded into b: the sprite is wholly
// outside plane j when a_j . lo + b_j < 0.
struct AmbCullCell {
    double a[5][3], b[5];
    double xOff, zOff;   // (driftX - camX - epsXZ) and (driftZ - camZ - epsXZ), mod bx
    double yOff;         // -U: the y interval starts U below the replayed height
    double fallT;        // fall t
    double bx, invBx, bandH, invBand;
    double lenXZ, lenY;  // the x/z and y interval lengths
};

// The replay moves each sprite by fall and its x/z drift exactly as given,
// and widens its x/z and y intervals by the most another reading of them
// moves it by time t (speed is at most 2.5); halfSize and bob only bound the
// sprite, so they are rounded UP by what a mediump load can add. Every
// operation on a uniform has a highp operand (time, speed, sin, the camera
// axes) and the vertex stage defaults to highp, so those loads are the only
// fp16 in the position path. The drift is the world wind's wind t, whose
// reading moves by driftErr; rain's is the view's own (material global 1),
// highp and so read exactly (driftErr 0).
void ambCullCell(AmbCullCell& c, float t, float fall, double driftX, double driftZ, double driftErr,
        float bob, float halfSize, float bandH, float boxXZ, float seedBox, uint32_t sprites,
        const mat4f& world, float fov, float aspect, float nearZ) {
    c.bx = boxXZ;
    c.invBx = 1.0 / c.bx;
    c.bandH = bandH;
    c.invBand = 1.0 / c.bandH;
    c.fallT = (double) fall * t;
    const double bob03 = 0.3 * ambMediumpMax(bob);
    const double r = 2.0 * ambMediumpMax(halfSize) + 1e-3;   // the corners sit at radius 2
    const double cx = world[3].x, cy = world[3].y, cz = world[3].z;
    // The slack of each wrap: the mediump readings' drift, then the fp32
    // error at this frame's magnitudes under any of them. The y term also
    // carries the speed's own rounding times fall t.
    const double dFall = ambMediumpErr(fall);
    const double fallT = (std::fabs((double) fall) + dFall) * t;
    const double driftM = std::fabs(driftX) + std::fabs(driftZ) + driftErr;
    const double epsXZ = kAmbCullEps + driftErr
            + ambUlp16(seedBox + c.bx + driftM + std::fabs(cx) + std::fabs(cz));
    // A compiler may also fuse the shader's fract(k * 0.618...) into one fma,
    // which skips the product's rounding: h1 then moves by up to an fp32 ulp
    // of k * 0.618 for the largest k drawn, and speed by 1.4 times that.
    const double dH1 = ((double) sprites * 0.6180339887 + 1.0) * (1.0 / 8388608.0);
    const double epsY = kAmbCullEps + 2.5 * dFall * t + 1.4 * dH1 * fallT
            + ambUlp16(64.0 + c.bandH + 2.5 * fallT + bob03 + std::fabs(cy)) + 2e-6 * fallT;
    const double sx = driftX - cx - epsXZ, sz = driftZ - cz - epsXZ;
    c.xOff = sx - c.bx * ambFloor(sx * c.invBx);
    c.zOff = sz - c.bx * ambFloor(sz * c.invBx);
    const double U = bob03 + epsY;
    c.yOff = -U;
    c.lenXZ = 2 * epsXZ;
    c.lenY = 2 * U;

    const mat4 v = inverse(mat4(world));   // view from world
    const double tanV = std::tan((double) fov * M_PI / 360.0);
    const double tanH = tanV * aspect;
    const double nH = std::sqrt(1.0 + tanH * tanH), nV = std::sqrt(1.0 + tanV * tanV);
    // View space, looking down -z: unit normal and offset, inside >= 0.
    const double pl[5][4] = {
        { 0, 0, -1, -(double) nearZ },
        { -1 / nH, 0, -tanH / nH, 0 }, { 1 / nH, 0, -tanH / nH, 0 },
        { 0, -1 / nV, -tanV / nV, 0 }, { 0, 1 / nV, -tanV / nV, 0 } };
    const double o[3] = { cx - 0.5 * c.bx, 0.5, cz - 0.5 * c.bx };   // the local frame's origin
    const double len[3] = { c.lenXZ, c.lenY, c.lenXZ };
    for (int j = 0; j < 5; j++) {
        double b = pl[j][3] + r;
        for (int row = 0; row < 3; row++) b += pl[j][row] * v[3][row];
        for (int col = 0; col < 3; col++) {
            double s = 0;
            for (int row = 0; row < 3; row++) s += pl[j][row] * v[col][row];
            c.a[j][col] = s;
            b += s * o[col] + std::max(s, 0.0) * len[col];
        }
        c.b[j] = b;
    }
}

// lo taken mod P, with n = 2 when [lo, lo + len] also has an image one period
// down, and n = 0 when it spans a whole period. Not clipped to [0, P]: a GPU
// wrap that rounds to the wrong side of a seam lands just outside it, and that
// is kept too.
inline double ambWrap(double lo, double len, double P, double invP, int& n) {
    const double a = lo - P * ambFloor(lo * invP);
    n = (len >= P) ? 0 : (a + len > P) ? 2 : 1;
    return a;
}

// vpoint's speed depends only on the sprite index. Zero marks a sprite
// close enough to the fract seam that either speed is possible on the GPU.
double ambSpriteSpeed(uint32_t k) {
    const float hf = (float) k * 0.6180339887f;
    const float h1 = hf - (float) (int32_t) hf;
    if (h1 < (1.0f / 512.0f) || h1 > 1.0f - (1.0f / 512.0f)) return 0.0;
    return 1.1 + 1.4 * (double) h1;
}

// Can the sprite reach this cell's frustum, wherever the GPU's rounding
// and the unevaluated bob put it?
bool ambSpriteMayReach(const AmbCullCell& c, float sx, float sy, float sz, double speed) {
    if (speed == 0.0) return true;
    int nx, ny, nz;
    const double x0 = ambWrap(sx + c.xOff, c.lenXZ, c.bx, c.invBx, nx);
    const double z0 = ambWrap(sz + c.zOff, c.lenXZ, c.bx, c.invBx, nz);
    const double y0 = ambWrap(sy - speed * c.fallT + c.yOff, c.lenY, c.bandH, c.invBand, ny);
    if (!nx || !ny || !nz) return true;
    for (int i = 0; i < nx; i++) {
        const double x = x0 - i * c.bx;
        for (int d = 0; d < nz; d++) {
            const double z = z0 - d * c.bx;
            for (int b = 0; b < ny; b++) {
                const double y = y0 - b * c.bandH;
                // All five, then one branch: which plane culls a sprite is a
                // coin toss, so an early out mispredicts more than it saves.
                double h = c.a[0][0] * x + c.a[0][1] * y + c.a[0][2] * z + c.b[0];
                for (int j = 1; j < 5; j++) {
                    h = std::min(h, c.a[j][0] * x + c.a[j][1] * y + c.a[j][2] * z + c.b[j]);
                }
                if (h >= 0) return true;
            }
        }
    }
    return false;
}

} // namespace

float TtpRenderer::ambientShare(uint32_t vc, const float* world) const {
    // A lite cell's particles do not tap the floor (vpoint.mat), so one
    // whose camera is under it (in a gallery, a tunnel, under a bridge)
    // drops its own: the share it keeps falls to nothing over the first
    // unit under, a thinning as the car runs in at a mouth, not a blink.
    float share = 1.0f;
    if (vc >= 3 && !mAmbFloorY.empty()) {
        constexpr int N = kAmbFloorN;
        const float cell = 2 * kAmbR / (N - 1);
        const float fx = std::min((float) N - 1.001f, std::max(0.0f, (world[12] + kAmbR) / cell));
        const float fz = std::min((float) N - 1.001f, std::max(0.0f, (world[14] + kAmbR) / cell));
        const int gx = (int) fx, gz = (int) fz;
        const float tx = fx - gx, tz = fz - gz;
        const float* r0 = &mAmbFloorY[(size_t) gz * N + gx];
        const float* r1 = r0 + N;
        const float floorY = (r0[0] * (1 - tx) + r0[1] * tx) * (1 - tz) + (r1[0] * (1 - tx) + r1[1] * tx) * tz;
        share = 1.0f - std::min(1.0f, std::max(0.0f, floorY - world[13]));
    }
    return share;
}

bool TtpRenderer::cullAmbientCells(const TtpFrameInput& input, uint32_t slot) {
    const uint32_t vc = input.viewCount;
    const uint32_t particles = (uint32_t) mPollen.idx.size() / 3;
    if (!vc || !particles || !mPollenMat || !mPollen.vb || !mTrack || mAmbBandH <= 0) return false;
    auto& rcm = mEngine->getRenderableManager();
    if (!rcm.getInstance(mPollen.entity)) return false;
    const uint32_t per = std::max(1u, particles / vc);
    if (mNearbyWeather) {
        // Each camera takes a different range of immutable seeds. Cover only
        // shortens that range; the GPU animates every submitted particle.
        const uint32_t divisor = mAmbStreak > 0 ? 12u : 16u;
        const uint32_t budget = (per + divisor - 1) / divisor;
        const TtpViewInput* views = ttp_frame_views(&input);
        mAmbCellOff.resize(vc);
        mAmbCellCnt.resize(vc);
        for (uint32_t i = 0; i < vc; ++i) {
            mAmbCellOff[i] = 3 * ((i * per) % particles);
            mAmbCellCnt[i] = 3 * (uint32_t) std::lround(ambientShare(vc, views[i].world) * budget);
        }
        mAmbSubset = true;
        return true;
    }
    // The Apple TV's GPU draws the unseen sprites for nothing measurable; the
    // cull was its frame thread's largest item on a snow track with one player.
    // Not from three cells up, which shelter their flakes here (ambientShare).
    if (vc < 3 && mEngine->getBackend() == Engine::Backend::METAL) return false;
    if (mAmbCullIbs.empty()) {
        // Every cell keeps at most its own `per` sprites, or one degenerate
        // triangle: vc * per * 3 <= 3 * max(vc, particles).
        mAmbSpeed.resize(particles);
        for (uint32_t k = 0; k < particles; ++k) mAmbSpeed[k] = ambSpriteSpeed(k);
        mAmbCullCap = 3 * (particles + 8);
        for (uint32_t k = 0; k < mCellRing; k++) {
            IndexBuffer* ib = IndexBuffer::Builder()
                    .indexCount(mAmbCullCap)
                    .bufferType(IndexBuffer::IndexType::USHORT)
                    .build(*mEngine);
            holdEffectPrimitive(mPollen.vb, ib, mPollenMat);
            mAmbCullIbs.push_back(ib);
        }
    }
    if ((uint64_t) vc * per * 3 > mAmbCullCap || slot >= mAmbCullIbs.size()) return false;

    const double tCull = ttpNowMs();
    const float bx = kAmbBox / std::sqrt((float) vc);   // the boxXZ uniform
    const TtpViewInput* views = ttp_frame_views(&input);

    auto* out = new std::vector<uint16_t>();
    out->reserve((size_t) vc * per * 3);
    mAmbCellOff.assign(vc, 0);
    mAmbCellCnt.assign(vc, 0);
    for (uint32_t i = 0; i < vc; i++) {
        mat4f wf;
        std::memcpy(&wf, views[i].world, sizeof(wf));
        // The uniforms exactly as renderAmbient and buildStatic set them,
        // and rain's drift as this cell's view carries it.
        const bool own = mAmbStreak > 0 && i < mAmbDrift.size();
        AmbCullCell c;
        ambCullCell(c, mAmbTime, mAmbFall,
                own ? (double) mAmbDrift[i].x : (double) mAmbWind * mAmbTime,
                own ? (double) mAmbDrift[i].y : 0.0,
                own ? 0.0 : ambMediumpErr(mAmbWind) * mAmbTime, mTrack->ambBob,
                mAmbHalfSize * std::max(1.0f, mAmbStreak), mAmbBandH, bx, kAmbBox, per, wf, views[i].fov, views[i].aspect, views[i].nearZ);

        const float share = ambientShare(vc, views[i].world);
        mAmbCellOff[i] = (uint32_t) out->size();
        for (uint32_t k = 0; k < per; k++) {
            const Vertex& s = mPollen.verts[(size_t) k * 3];
            // (which flakes go is a hash of their own: 1 / the plastic number)
            const float pick = (float) k * 0.7548777f;
            // NO_CULL keeps every sprite the share leaves, frustum or not.
            const bool keep = (share >= 1.0f || pick - (float) (int32_t) pick < share)
                    && (mNoCull || ambSpriteMayReach(c, s.px, s.py, s.pz, mAmbSpeed[k]));
            if (keep) {
                out->push_back((uint16_t) (k * 3));
                out->push_back((uint16_t) (k * 3 + 1));
                out->push_back((uint16_t) (k * 3 + 2));
            }
        }
        mAmbCellCnt[i] = (uint32_t) out->size() - mAmbCellOff[i];
        if (!mAmbCellCnt[i]) {
            out->insert(out->end(), { 0, 0, 0 });   // degenerate: no fragments
            mAmbCellCnt[i] = 3;
        }
    }
    if ((++mAmbCullFrames % 120) == 1) {
        auto& line = utils::slog.i << "ttp flakecull: " << (int) vc << " cells x "
                << (int) per << " sprites, kept";
        for (uint32_t i = 0; i < vc; i++) line << " " << (int) (mAmbCellCnt[i] / 3);
        line << ", " << (int) ((ttpNowMs() - tCull) * 1000.0) << " us" << utils::io::endl;
    }
    // One write a frame, into this frame's ring slot (renderCars says why a
    // ring). Heap-owned with a release callback: the driver reads it later.
    mAmbCullIbs[slot]->setBuffer(*mEngine, IndexBuffer::BufferDescriptor(
            out->data(), out->size() * sizeof(uint16_t),
            [](void*, size_t, void* user) { delete (std::vector<uint16_t>*) user; }, out));
    mAmbSubset = true;
    return true;
}

// Back to the whole count/cells range (renderAmbient's fit): the overview, and
// any frame the subset cannot cover.
void TtpRenderer::restoreAmbientRange() {
    if (!mAmbSubset) return;
    mAmbSubset = false;
    auto& rcm = mEngine->getRenderableManager();
    const auto ri = rcm.getInstance(mPollen.entity);
    const uint32_t particles = (uint32_t) mPollen.idx.size() / 3;
    if (!ri || !particles || !mPollen.vb || !mPollen.ib) return;
    const uint32_t cnt = mAmbCells ? std::max(1u, particles / mAmbCells) * 3 : particles * 3;
    rcm.setGeometryAt(ri, 0, RenderableManager::PrimitiveType::TRIANGLES,
            mPollen.vb, mPollen.ib, 0, cnt);
}

void TtpRenderer::releaseAmbientCull() {
    if (!mEngine) return;
    restoreAmbientRange();   // the cloud lets go of the ring buffers first
    for (IndexBuffer* ib : mAmbCullIbs) mEngine->destroy(ib);   // after their holders
    mAmbCullIbs.clear();
    mAmbSpeed.clear();
    mAmbCellOff.clear();
    mAmbCellCnt.clear();
    mAmbCullCap = 0;
}

// The clouds move onto the sky dome for a Lite split, and off it again. Called
// before beginFrame, never inside a frame: beginFrame is where Filament commits
// material instances, so one made after it draws its first frame with no
// descriptor set. Vulkan then samples garbage, which hung the Google TV
// Streamer's GPU on the first 4-player frame. Filament's only sign is the log
// line "Descriptor set (handle=4294967295) ... was set between begin/endRenderPass".
void TtpRenderer::placeClouds(const TtpFrameInput& input) {
    const bool cloudSky = isLiteSplit(input) && mCloudSkyMaterial && !mClouds.empty()
            && !mSkyDome.entity.isNull() && (mFeatureMask & kFeatSky);
    if (cloudSky != mCloudsOnDome) {
        if (cloudSky && !mCloudSkyInstance) prepareCloudSky(*mTrack);
        auto& renderables = mEngine->getRenderableManager();
        renderables.setMaterialInstanceAt(renderables.getInstance(mSkyDome.entity), 0,
                cloudSky ? mCloudSkyInstance : mSkyMaterial->getDefaultInstance());
        for (Mesh& cloud : mClouds) setMeshInScene(cloud, !cloudSky);
        mCloudsOnDome = cloudSky;
    }
}

void TtpRenderer::renderCells(const TtpFrameInput& input, double& tMark) {
    const TtpViewInput* views = ttp_frame_views(&input);
    // Feature ablation, off until a caller asks for it: the tag pass has moved
    // every renderable off bit 0 onto its group's, so from here the view's
    // visible layers are what decides. Bits 0 and 1 are left alone — 1 is the
    // shadow bake's caster set, and its view filters on that alone.
    if (mFeatureTagged) mView->setVisibleLayers(kFeatAll, mFeatureMask);
    // The far forms (LodRange) are every race cell's trade past that cell's
    // own gate; only the overviews draw every near range.
    const bool lods = input.viewCount > 0 && (input.flags & TTP_FRAME_OVERVIEW) == 0;
    // No view covers a three-player grid's free tile, so what it shows is the
    // clear: this is the whole of ttp_display_spare_fill. Raw sRGB, like every
    // colour the cells write (hudRgb), and stated every frame because the bakes
    // save and restore whatever is set.
    TtpCellRect spare;
    Renderer::ClearOptions clear{};
    clear.clear = true;
    clear.clearColor = float4{ lods && mSpareFill && spareRectTopLeft(input.viewCount, spare)
            ? hudRgb(mSpareFill) : float3{ 0.0f }, 1.0f };
    mRenderer->setClearOptions(clear);
    if (!lods) {
        chooseLods(float3{ 0 }, 0.0f, 0.0f, 0.0f);
        chooseCuts(float3{ 0 }, 0.0f);
    }
    if (input.viewCount == 0) {
        restoreAmbientRange();   // the overview draws the cloud's whole range
        if (mOverlayFolded) {
            mView->setMaterialGlobal(3, float4{ 0.0f, 0.0f, (float) mWidth, (float) mHeight });
        }
        // MSAA cells draw the overview as one whole-canvas cell.
        const bool msaaCells = mAntialias && mMsaaCells && !mCellTargets.empty();
        mView->setRenderTarget(msaaCells ? mCellTargets[0].rt : nullptr);
        mRenderer->render(mView);
        if (msaaCells) presentCellTargets();
    } else {
        // Split-screen: same cell grid as the display (bestGrid ≈ square-ish,
        // row 0 on top — flipped here because GL viewports are bottom-left).
        mProfile[kProfCellSetup] = 0; mProfile[kProfCellRender] = 0;
        // WITH the antialias pass the cells write into an offscreen buffer and
        // vpresent filters the lot in one go; WITHOUT it they go straight onto
        // the swap chain and there is no second pass at all. Skipping it saves
        // BOTH halves — the buffer's store and the full-screen read — which is
        // why the switch is here rather than a flag inside vpresent. See
        // ttp_display_antialias for the measurement that made it a switch.
        const bool post = mAntialias;
        // A CELL gets its tile of the fitted grid; an OVERVIEW gets the
        // surface entire, or the stage's window of it. The frame says which
        // (TTP_FRAME_OVERVIEW) rather than this guessing from viewCount, which
        // is 1 for both. The targets were built for these same rects before
        // beginFrame (prepareAntialiasTargets).
        const std::vector<CellRect> rects = frameRects(input);
        const bool msaaCells = post && mMsaaCells && !mCellTargets.empty();
        ensureCells(input.viewCount);
        // This frame's ring slot, the same for every cell.
        const uint32_t slot = mCellRingAt;
        mCellRingAt = (mCellRingAt + 1) % mCellRing;
        const bool ambCull = cullAmbientCells(input, slot);
        if (!ambCull) restoreAmbientRange();
        // After ensureCells, or a freshly created cell view keeps Filament's
        // default visible layers (bit 0 alone) and draws an empty picture.
        if (mFeatureTagged) {
            for (View* cv : mCellViews) if (cv) cv->setVisibleLayers(kFeatAll, mFeatureMask);
        }
        for (uint32_t i = 0; i < input.viewCount; i++) {
            const CellRect rect = rects[i];
            View* v = mCellViews[i * mCellRing + slot];
            Camera* cam = mCellCameras[i];
            // Every cell into the one scene buffer, each in its own sub-rect.
            // Filament drops the colour clear after the first view of a frame
            // (depth still clears per view), so the cells accumulate instead of
            // wiping each other — the same thing three does with one target and
            // per-cell viewport + scissor.
            // MSAA cells: the cell owns its whole target, so it draws at the
            // origin and the present quad puts it in place.
            if (msaaCells) {
                v->setRenderTarget(mCellTargets[i].rt);
                v->setViewport({ 0, 0, rect.w, rect.h });
            } else {
                v->setRenderTarget(post && !mMsaaCells ? mSceneRT : nullptr);
                v->setViewport({ rect.x, rect.y, rect.w, rect.h });
            }
            // The folded overlay's cell, in canvas pixels — voverlay.mat.
            if (mOverlayFolded) {
                v->setMaterialGlobal(3, float4{ (float) rect.x, (float) rect.y,
                        (float) rect.w, (float) rect.h });
            }
            mat4f world;
            std::memcpy(&world, views[i].world, sizeof(world));
            cam->setModelMatrix(world);
            cam->setProjection(views[i].fov, views[i].aspect,
                    views[i].nearZ, views[i].farZ, Camera::Fov::VERTICAL);
            // The sky dome rides THIS cell's eye and far plane (TtpRenderer.h,
            // mSkyDome): SKY_DOME_SHARE of farZ keeps every point of it inside
            // the plane and past everything the world holds.
            if (!mSkyDome.entity.isNull()) {
                auto& tcmSky = mEngine->getTransformManager();
                mat4f pose = mat4f::translation(world[3].xyz);
                if (mCloudsOnDome) {
                    pose = pose * mat4f::rotation(mTime * 0.0023f + (float) i * 0.31f, float3{ 0, 1, 0 });
                }
                tcmSky.setTransform(tcmSky.getInstance(mSkyDome.entity),
                        pose * mat4f::scaling(float3{ views[i].farZ * SKY_DOME_SHARE }));
            }
            // Fog rides the VIEW: the race cells, the lobby's perimeter orbit
            // and the overview each run their own ramp, and the gallery runs
            // none (fogFar <= fogNear).
            v->setFogOptions(mFogOn
                    ? fogFor(views[i].fogNear, views[i].fogFar, fogColorGraded(cam),
                            mFogWhole ? 1e9f : FOG_CUTOFF)
                    : fogFor(1.0f, 0.0f, fogColorGraded(cam)));   // far <= near disables
            applyDebugGlobals(v);
            // Rain's drift and wind as THIS cell's camera blows them
            // (renderAmbient; vpoint.mat reads them as global 1).
            if (mAmbStreak > 0 && i < mAmbDrift.size()) v->setMaterialGlobal(1, mAmbDrift[i]);
            // Per-cell monster fade: a truck looming in front of THIS cell's
            // car swaps to its 50%-alpha ghost (chassis + grafted body), while
            // every other cell — including the monster driver's own — keeps it
            // solid. Same between-render() trick as the cloud billboards.
            applyMonsterGhosts(i);
            applyEffectRanges(i);
            // The folded steer bars likewise: THIS cell's in the scene, the
            // rest out, each an empty draw everywhere but its own cell.
            if (mOverlayFolded) applyCellSteerBars(i);
            // Fliers, haze, clouds and boost streaks all turn toward THIS
            // cell's camera between render() calls (single-threaded rendering
            // executes each render() immediately, the JS sprite way).
            orientCellBillboards(world[3].xyz, views[i].farZ, views[i].car);
            if (ambCull) {
                auto& rcm = mEngine->getRenderableManager();
                if (const auto ri = rcm.getInstance(mPollen.entity)) {
                    rcm.setGeometryAt(ri, 0, RenderableManager::PrimitiveType::TRIANGLES,
                            mPollen.vb, mNearbyWeather ? mPollen.ib : mAmbCullIbs[slot],
                            mAmbCellOff[i], mAmbCellCnt[i]);
                }
            }
            v->setFrustumCullingEnabled(!mNoCull);
            if (lods) {
                // THIS cell's pixels per radian, so the trade scales itself to
                // the pixels it has (TtpRenderer.h, LodRange), counted as its
                // share of a frame no taller than kLodLines.
                const float lines = (float) rect.h
                        * std::min(1.0f, kLodLines / (float) std::max(mHeight, 1u));
                const float pxPerRad = lines
                        / (2.0f * std::tan(views[i].fov * 0.5f * (float) M_PI / 180.0f));
                // The haze this cell draws through, as fogFor lays it.
                const float span = mFogOn ? views[i].fogFar - views[i].fogNear : 0.0f;
                chooseLods(world[3].xyz, pxPerRad, views[i].fogNear + 0.075f * span,
                        span > 0.0f ? 1.85f / span : 0.0f,
                        mCellVisibility.empty() ? nullptr : &mCellVisibility[i]);
                chooseCuts(world[3].xyz, pxPerRad);
            }
            mProfile[kProfCellSetup] += ttpNowMs() - tMark; tMark = ttpNowMs();
            mRenderer->render(v);
            mProfile[kProfCellRender] += ttpNowMs() - tMark; tMark = ttpNowMs();
        }
        // One pass for the whole canvas: FXAA over the already-graded colours,
        // or (MSAA cells) every cell's resolved buffer copied into place.
        if (msaaCells) {
            presentCellTargets();
        } else if (post && mSceneRT) {
            mPresentView->setScene(mPresentScene);
            mRenderer->render(mPresentView);
        }
    }
    // The cell overlay goes on LAST, over the graded canvas — see voverlay.mat
    // for why it is past the grade and not inside it.
    if (mOverlayUsed && mOverlayView && !mOverlayFolded) mRenderer->render(mOverlayView);
}

// ---------------------------------------------------------------------------
// The scene mutations the cell loop runs BETWEEN render() calls — rendering is
// single-threaded, so each cell's render() executes against the state set just
// before it. Each is given ONE cell's own answer, and has to be: a state shared
// across cells is the bug both of them were written to fix.
// ---------------------------------------------------------------------------

// The far-form pick for one cell (LodRange): a renderable whose box is farther
// from this cell's camera than the distance at which its error covers kLodPx
// pixels draws its far range. A swap is a geometry re-point on the same
// entity, so nothing about culling, materials or the decal fold moves, and it
// is stated only when it CHANGES, because a renderable near one cell and far
// from the next flips every frame while the rest hold. pxPerRad 0 puts every
// renderable back on its near range.
//
// MEASURED on the Google TV Streamer at 4P pinned 768x432, for the deck: the
// seconds every cell spends looking down the straight, the one stretch of the
// lap that decides whether a 4-way split holds 60, lose about a third of their
// GPU time to its far ribbon. docs/perf/androidtv-frame-map.md, 2026-09-02, has every
// arm; the decoration's far forms are priced beside it.
//
// FULL holds the swap to kLodPxFull pixels of what the haze lets through: a
// far form is a different picture up close (a fir's snow tiers gone green, a
// pole gone altogether, which the simplifier's error does not count), and at
// kLodPx whole groves changed 60 to 100 u ahead of a racer (npm run
// see:pops). Past the haze's onset the error is weighed by the share of a
// surface's colour that still arrives, so a form swaps where the fog has
// taken the difference. Lite keeps kLodPx and no haze term: its frame is the
// box's budget.
void TtpRenderer::chooseLods(const float3& cam, float pxPerRad, float fogStart,
        float fogDensity, const CellVisibility* view) {
    auto& rcm = mEngine->getRenderableManager();
    const float k = mLodOff ? 0.0f : pxPerRad / (mLite ? kLodPx : kLodPxFull);
    const bool haze = !mLite && fogDensity > 0.0f;
    for (LodRange& r : mLods) {
        float near = r.err * k;
        const float3 d = clamp(cam, r.lo, r.hi) - cam;   // to the nearest point of the box
        if (haze && dot(d, d) < near * near && dot(d, d) > fogStart * fogStart) {
            near *= std::exp(-fogDensity * (std::sqrt(dot(d, d)) - fogStart));
        }
        bool pinned = false;
        if (r.ring0 >= 0) {
            for (const auto& [a, b] : mShadowRings) {
                if (a < r.ring1 && b > r.ring0) { pinned = true; break; }
            }
        }
        // Held (the pop probe), a range keeps its form; the shadow pin still wins.
        const bool far = mLodHold ? r.far && !pinned
                : r.farCnt && k > 0.0f && !pinned && (mLodAll || dot(d, d) > near * near);
        // A ribbon or a tiled sheet can cross several sides of the
        // frustum. Keep the span from the first visible block through
        // the last. Interior holes cost vertices but preserve one draw.
        // Overviews and NO_CULL restore the whole selected form.
        const auto& blocks = far ? r.farBlocks : r.blocks;
        const uint32_t count = far ? r.farCnt : r.cnt;
        uint32_t front = 0, back = 0;
        if (view && !blocks.empty()) {
            // Filament will cull this whole draw. Avoid scanning every
            // block and keep the range until another camera needs it.
            if (far == r.far && !view->sees({ (r.lo + r.hi) * 0.5f, (r.hi - r.lo) * 0.5f })) continue;
            size_t first = 0, end = blocks.size();
            while (first < end && !view->sees(blocks[first])) ++first;
            while (first + 1 < end && !view->sees(blocks[end - 1])) --end;
            if (first == end) {
                back = count;
            } else {
                front = uint32_t(first) * kBlockIndices;
                back = count - std::min(count, uint32_t(end) * kBlockIndices);
            }
        }
        if (far == r.far && r.trimFront == front && r.trimBack == back) continue;
        r.far = far;
        r.trimFront = front;
        r.trimBack = back;
        const auto ri = rcm.getInstance(r.entity);
        if (!ri) continue;
        rcm.setGeometryAt(ri, 0, RenderableManager::PrimitiveType::TRIANGLES, r.vb,
                far ? r.farIb : r.ib, (far ? r.farOff : r.off) + front, count - front - back);
    }
}

// Lite's small-thing cut for one cell (CutRange): what holds only things
// smaller than kCutPx pixels of THIS cell leaves its scene. Stated only when it
// changes, like the far forms. On the heavy tracks at the box's 4P cell it
// takes a few percent of the worst frame's vertices (the far clutter, mostly)
// and of its draws (the far scatter runs).
void TtpRenderer::chooseCuts(const float3& cam, float pxPerRad) {
    const float k = pxPerRad / kCutPx;
    if (mLodHold) return;
    for (CutRange& c : mCuts) {
        if (c.sheet && !mDressSheets) continue;   // the ablation holds them out
        const float3 d = clamp(cam, c.lo, c.hi) - cam;
        const float reach = c.size * k;
        const bool cut = k > 0.0f && dot(d, d) > reach * reach;
        if (cut == c.cut) continue;
        c.cut = cut;
        if (cut) mScene->remove(c.entity); else mScene->addEntity(c.entity);
    }
}

// Every cut back in the scene and the list emptied, before what it names is
// rebuilt or destroyed.
void TtpRenderer::restoreCuts() {
    for (const CutRange& c : mCuts) {
        if (c.cut) mScene->addEntity(c.entity);
    }
    mCuts.clear();
}

// The monster ghost swap for one cell: a truck looming in front of THAT cell's
// car swaps to its 50%-alpha ghost (chassis + grafted body) while every other
// cell — the monster driver's own included — keeps it solid. Anything that
// ghosts on a UNION of cells reintroduces the bug the per-cell mask exists for
// (see the blockMask build): the neighbour sees a see-through truck it has no
// reason to.
void TtpRenderer::applyMonsterGhosts(uint32_t cell) {
    auto& tcm = mEngine->getTransformManager();
    bool changed = false;
    for (size_t mi = 0; mi < mMonsterViews.size(); mi++) {
        const MonsterView& mv = mMonsterViews[mi];
        // renderCars already placed the solid roots and removed both
        // ghosts for a truck blocking no camera this frame.
        if (!mv.on || !mv.mask) continue;
        const bool ghost = (mv.mask & (1u << cell)) != 0;
        // renderCells visits every camera in order. The first cell establishes
        // this frame's pose. Adjacent cells with the same state can share it.
        if (cell > 0) {
            const bool previousGhost = (mv.mask & (1u << (cell - 1))) != 0;
            if (ghost == previousGhost) continue;
        }
        changed = true;
        static const mat4f GPARK = mat4f::translation(float3{ 0, -1000, 0 });
        const bool haveRigGhost = mMonsterGhostInstances.size() > mi
                && mMonsterGhostInstances[mi];
        const bool haveBodyGhost = mCarGhostAssets.size() > mi && mCarGhostAssets[mi];
        const bool useGhost = ghost && haveRigGhost && haveBodyGhost;
        if (mMonsterInstances.size() > mi && mMonsterInstances[mi]) {
            tcm.setTransform(tcm.getInstance(mMonsterInstances[mi]->getRoot()),
                    useGhost ? GPARK : mv.rig);
        }
        if (haveRigGhost) {
            tcm.setTransform(tcm.getInstance(mMonsterGhostInstances[mi]->getRoot()),
                    useGhost ? mv.rig : GPARK);
        }
        if (mCarAssets.size() > mi && mCarAssets[mi]) {
            tcm.setTransform(tcm.getInstance(mCarAssets[mi]->getRoot()),
                    useGhost ? GPARK : mv.body);
        }
        if (haveBodyGhost) {
            tcm.setTransform(tcm.getInstance(mCarGhostAssets[mi]->getRoot()),
                    useGhost ? mv.body : GPARK);
        }
    }
    // Mirror the new roots and update their culling bounds before this cell draws.
    if (changed) updateMergedTransforms();
}

// The folded steer bars, one cell at a time. voverlay.mat maps a quad's canvas
// pixels into the DRAWING cell, and drawOverlay places a bar inside its own
// cell, clear of every seam, so in any other cell's pass it is clipped whole
// and still costs a draw — at 4P, three empty bar draws in every cell. The
// dividers cross every cell and keep their membership. Scene membership, not
// a parked transform: the quads never cull, so a parked one would still draw.
void TtpRenderer::applyCellSteerBars(uint32_t cell) {
    for (uint32_t k = 0; k < mOverlayUsed && k < mOverlayQuads.size(); k++) {
        OverlayQuad& q = mOverlayQuads[k];
        if (q.cell < 0) continue;
        const bool here = (uint32_t) q.cell == cell;
        if (here && !q.scene) { mScene->addEntity(q.entity); q.scene = mScene; }
        if (!here && q.scene) { q.scene->remove(q.entity); q.scene = nullptr; }
    }
}

// Everything that turns toward the active camera between render() calls:
// bird / kite / haze / cloud billboards yaw toward camPos, boost streaks spin
// about their length axis toward it, and the sky sprites (clouds, balloon)
// are fitted between this cell's fog cutoff and its sky dome. camPos is THIS
// cell's camera position, farZ its far plane.
void TtpRenderer::orientCellBillboards(const float3& camPos, float farZ, int32_t cellCar) {
    auto& tcm = mEngine->getTransformManager();
    // Slide a sky sprite along its sight line, scaling by the same factor, so
    // its whole extent sits past the fog cutoff (where a vertex flips to the
    // sky colour) and inside the sky DOME: direction and angular size are
    // unchanged (SKY_BAND in TtpRendererImpl.h has the why).
    //
    // THE DOME, NOT THE FAR PLANE, IS THE OUTER BOUND. It is opaque and writes
    // depth at SKY_DOME_SHARE of farZ, so anything past it is hidden whole. A
    // fit to farZ parked the smaller grass clouds between the two, behind the
    // dome, and they popped in as the car drove toward them. A facet's centre
    // sits inside the sphere it is cut from by the cosines of its half-angles.
    //
    // The slide is a scaling about the eye, so every distance in the sprite
    // scales with it: `near`/`far` are its nearest and farthest points from
    // the eye as posed, and the window is exact. It is never empty here (a
    // cloud spans a few percent of its distance, far less than the gap from
    // FOG_CUTOFF to the dome); if it were the fog bound would win, since a
    // hidden edge is the lesser of the two artefacts.
    const float dome = SKY_DOME_SHARE * farZ * mSkyInset;
    const auto fitSkyBand = [&](float3& p, float& scale, float near, float far) {
        if (near <= 0.0f) return;
        const float tMin = FOG_CUTOFF / near;
        const float t = std::min(std::max(1.0f, tMin), std::max(tMin, dome / far));
        if (t != 1.0f) {
            p = camPos + (p - camPos) * t;
            scale *= t;
        }
    };
    // Hot-air balloon: a very slow lap of the horizon at cloud height
    // (stepBalloon — bearing 2.4 + t·0.012, thermal breathe sin(t·0.11)·1.4),
    // pushed past the fog cutoff with the cloud trick (JS fog:false). Not a
    // billboard, but posed here because the fit above is per cell.
    if (!mBalloon.entity.isNull()) {
        const float r = 112.0f * mHillSf;
        const float k = r < SKY_BAND ? SKY_BAND / r : 1.0f;
        const float a = 2.4f + mTime * 0.012f;
        const float y = mBalloonY + std::sin(mTime * 0.11f) * 1.4f;
        float3 p{ std::cos(a) * r * k, y * k, std::sin(a) * r * k };
        float s = mBalloonSize * k;
        const float dist = length(p - camPos), reach = mBalloonExt * s;
        fitSkyBand(p, s, dist - reach, dist + reach);
        tcm.setTransform(tcm.getInstance(mBalloon.entity),
                mat4f::translation(p) * mat4f::scaling(float3{ s }));
    }
    // Fliers ride the same per-cell billboard trick as the clouds. Birds
    // circle their roosts with a wing-beat that squashes the glyph's height
    // (SceneRenderer's flap); kites bob around their anchors and sway on the
    // string.
    if (mTrack && !mBirds.empty()) {
        const TrackBin& t = *mTrack;
        for (size_t bi = 0; bi < mBirds.size(); bi++) {
            if (mBirds[bi].entity.isNull()) continue;
            const float a0 = ((float) bi / 4) * 2.0f * (float) M_PI + (bi % 3) * 0.8f;
            const float dy = (bi % 3) * 2.5f;
            const float ph0 = bi * 2.1f, sp = 0.82f + (bi % 4) * 0.12f;
            const float ph = ph0 + mTime * t.birdSpeed * sp;
            const float3 p{
                std::cos(a0) * t.birdRc * mHillSf + std::cos(ph) * t.birdRb,
                t.birdY + dy * t.birdDys + std::sin(ph * 2.3f) * 0.9f,
                std::sin(a0) * t.birdRc * mHillSf + std::sin(ph) * t.birdRb };
            const float beat = 0.5f + 0.5f * std::sin(
                    (mTime * sp * t.birdFlapHz + ph0) * 2.0f * (float) M_PI);
            const float yaw = std::atan2(camPos.x - p.x, camPos.z - p.z);
            tcm.setTransform(tcm.getInstance(mBirds[bi].entity),
                    mat4f::translation(p) * mat4f::rotation(yaw, float3{ 0, 1, 0 })
                    * mat4f::scaling(float3{ t.birdSize,
                            t.birdSize * 0.5f * (1 - t.birdFlap * 0.48f * beat), 1 }));
        }
    }
    if (mTrack && !mKites.empty()) {
        const TrackBin& t = *mTrack;
        for (size_t ki = 0; ki < mKites.size(); ki++) {
            if (mKites[ki].entity.isNull()) continue;
            const float a0 = 0.9f + ki * 2.6f, r = 105.0f + ki * 18.0f;
            const float ph = ki * 1.7f;
            const float3 p{
                std::cos(a0) * r * mHillSf + std::sin(mTime * 0.55f + ph) * 2.2f,
                t.kiteY + std::sin(mTime * 0.85f + ph * 2) * 1.6f
                        + std::sin(mTime * 2.1f + ph) * 0.35f,
                std::sin(a0) * r * mHillSf + std::cos(mTime * 0.5f + ph) * 2.2f };
            const float yaw = std::atan2(camPos.x - p.x, camPos.z - p.z);
            const float roll = std::sin(mTime * 0.9f + ph) * 0.14f;
            tcm.setTransform(tcm.getInstance(mKites[ki].entity),
                    mat4f::translation(p) * mat4f::rotation(yaw, float3{ 0, 1, 0 })
                    * mat4f::rotation(roll, float3{ 0, 0, 1 })
                    * mat4f::scaling(float3{ t.kiteSize }));
        }
    }
    // Dust banks drift faster than the clouds above them (wind shear sells
    // "dust", not "low cloud"), wrapping outside the hill ring.
    for (size_t hi = 0; hi < mHaze.size(); hi++) {
        if (mHaze[hi].entity.isNull()) continue;
        const float wrap = 300.0f * mHillSf;
        float3 p = mHazePos[hi];
        p.x = std::fmod(std::fmod(p.x + 2.2f * mTime + wrap, 2 * wrap)
                + 2 * wrap, 2 * wrap) - wrap;
        p.z *= mHillSf; // x already spans the mHillSf-scaled range via `wrap`
        const float yaw = std::atan2(camPos.x - p.x, camPos.z - p.z);
        tcm.setTransform(tcm.getInstance(mHaze[hi].entity),
                mat4f::translation(p) * mat4f::rotation(yaw, float3{ 0, 1, 0 }));
    }
    for (size_t ci = 0; !mCloudsOnDome && ci < mClouds.size(); ci++) {
        if (mClouds[ci].entity.isNull()) continue;
        // Push the AUTHORED position out to the SKY_BAND unfogged band along
        // its current direction (drift moves it in authored space, like the
        // JS). Size keeps the k^0.55 softening CALIBRATED AT THE 405 BAND,
        // rescaled to the farther SKY_BAND so the angular look is unchanged.
        const float wrap = 300.0f;
        float3 p0 = mCloudPos[ci];
        p0.x = std::fmod(std::fmod(p0.x + 0.7f * mTime + wrap, 2 * wrap)
                + 2 * wrap, 2 * wrap) - wrap; // JS drift, closed-form
        const float len = std::max(1.0f, length(p0));
        const float k = SKY_BAND / len;
        float3 p = p0 * k;
        float sk = cloudDistanceScale(len) * (SKY_BAND / CLOUD_REFERENCE_DISTANCE);
        // The wrap at x = ±wrap is a JUMP to the other side of the sky, so the
        // sprite's scale smoothsteps to nothing over the last 40 u before it
        // (about a minute at the drift speed) and back in on the far side,
        // instead of vanishing from one spot and appearing in another. The
        // floor keeps the transform invertible at the wrap itself.
        const float edge = std::min(1.0f, (wrap - std::fabs(p0.x)) / 40.0f);
        sk *= std::max(1e-3f, edge * edge * (3.0f - 2.0f * edge));
        // The sprite's vertices as posed (the slide keeps the yaw): its nearest
        // and farthest points from the eye, where a reach either side of the
        // centre overstated the span several times over. The fog is per
        // vertex, so the drawn vertices are the points whose fog matters —
        // the fan centre included, which can sit nearer the eye than any
        // corner of the rectangle the hull is cut from.
        const float yaw = std::atan2(camPos.x - p.x, camPos.z - p.z);
        const float cy = std::cos(yaw), sy = std::sin(yaw);
        float near = 1e30f, far = 0;
        for (const Vertex& v : mClouds[ci].verts) {
            const float3 q = p + float3{ v.px * cy + v.pz * sy, v.py, -v.px * sy + v.pz * cy } * sk;
            const float dq = length(q - camPos);
            near = std::min(near, dq);
            far = std::max(far, dq);
        }
        fitSkyBand(p, sk, near, far);
        tcm.setTransform(tcm.getInstance(mClouds[ci].entity),
                mat4f::translation(p) * mat4f::rotation(yaw, float3{ 0, 1, 0 })
                * mat4f::scaling(float3{ sk }));
    }
    // Boost streaks: AXIAL billboards (streakBillboard) — spin each about its
    // length axis (local Z) so the face (+Y) turns toward the camera; a fixed
    // quad is edge-on from dead astern.
    for (size_t si = 0; si < mStreakMeshes.size(); si++) {
        Mesh& sm = mStreakMeshes[si];
        if (sm.entity.isNull() || !sm.inScene) continue;
        auto sInst = tcm.getInstance(sm.entity);
        const Streak& st = mStreaks[si];
        const size_t car = si / 4;
        if (mWindOwn && cellCar >= 0 && (int32_t) car != cellCar) {
            // Another cell's car: parked out of this cell's frustum.
            tcm.setTransform(sInst, mat4f::translation(float3{ 0, -1000, 0 }));
            continue;
        }
        const mat4f& P = st.basis;
        // The inverse is the streak's frame's, not the cell's — kept with it
        // rather than recomputed for each of the four cells.
        const float3 camL = (st.basisInv
                * float4{ camPos.x, camPos.y, camPos.z, 1 }).xyz;
        const float3 vv = camL - float3{ st.x, st.y, st.z };
        const float beta = std::atan2(-vv.x, vv.y);
        tcm.setTransform(sInst,
                P * mat4f::translation(float3{ st.x, st.y, st.z })
                  * mat4f::rotation(beta, float3{ 0, 0, 1 })
                  * mat4f::scaling(float3{ st.width, 1.0f, st.drawLen }));
    }
}

// THE EFFECT POOLS' PIPELINES, PAID BEFORE THE RACE RATHER THAN IN IT. On a
// Vulkan device without dynamic rendering (the Android reference box) Filament
// cannot prewarm its pipeline cache, so a material and its raster state compile
// on the driver thread the first time they are DRAWN — and every effect pool
// enters the scene only when its effect happens. The first box grab and the
// first rocket each stalled the driver thread 90-220 ms mid-race (measured in
// the shader compiler, the frame thread's beginFrame declining 4-7 frames in a
// row). So the first drawn race frame of a scene puts one member of each pool in
// the scene, shrunk to nothing two units in front of cell 0's camera; the draw
// is issued, no pixel is touched, and the next frame's ordinary reconcile takes
// each one back out. Race views only: the pipeline is keyed on the target it is
// drawn into, and an overview frame is not proof of the race's.
void TtpRenderer::warmEffectPipelines(const TtpFrameInput& input) {
    const TtpViewInput& v = ttp_frame_views(&input)[0];
    const float3 eye{ v.world[12], v.world[13], v.world[14] };
    const float3 ahead{ -v.world[8], -v.world[9], -v.world[10] };
    const mat4f nothing = mat4f::translation(eye + ahead * 2.0f)
            * mat4f::scaling(float3{ 1e-4f });
    auto& tcm = mEngine->getTransformManager();
    const auto place = [&](gltfio::FilamentInstance* inst, std::vector<uint8_t>& in) {
        if (!inst || in.empty()) return;
        setInstanceInScene(inst, in[0], true);
        tcm.setTransform(tcm.getInstance(inst->getRoot()), nothing);
    };
    place(mBoxFadeInstances.empty() ? nullptr : mBoxFadeInstances[0], mBoxFadeIn);
    place(mBananaInstances.empty() ? nullptr : mBananaInstances[0], mBananaIn);
    Mesh* const firsts[] = { mRockets.empty() ? nullptr : &mRockets[0],
                             mRocketFlames.empty() ? nullptr : &mRocketFlames[0],
                             &mBurstMeshes[0], &mBurstBalls[0] };
    for (Mesh* m : firsts) {
        if (!m || m->entity.isNull()) continue;
        setMeshInScene(*m, true);
        tcm.setTransform(tcm.getInstance(m->entity), nothing);
    }
}

bool TtpRenderer::render(const TtpFrameInput& input) { return frame(input, true); }
bool TtpRenderer::advance(const TtpFrameInput& input) { return frame(input, false); }

bool TtpRenderer::frame(const TtpFrameInput& input, bool draw) {
    if (input.version != TTP_FRAME_INPUT_VERSION) return false;
    // Every wall-clock cosmetic phases off the DRIVING scene's clock — an own
    // accumulated clock would drift by the boot-time difference between the
    // two renderers (the balloon hung at a different bearing).
    mTime = input.sceneT;
    mRaceTime += input.raceDt;
    const double tFrame0 = ttpNowMs();
    double tMark = tFrame0;

    // Cars follow the contract poses: basis (right, up, forward) + pos. GLB
    // assets get an extra half-turn — the cars (scripts/toy_cars.py) are
    // modelled facing -Z (same fix as the Three.js renderer's base yaw).
    const TtpCarInput* cars = ttp_frame_cars(&input);
    const uint32_t nCars = std::min<uint32_t>(input.carCount, (uint32_t) mCars.size());
    // Conformed car positions, kept for the props that test against the car's
    // RENDERED spot (cone kicks) rather than the raw contract pose.
    std::vector<float3> carPosW(nCars);
    // Boost auras, held back and put at the FRONT of the frame's dynamic
    // stamps once renderWorld has pushed its own. The deck composites the
    // profile list in this order (vroad.mat is the truth): statics, auras,
    // then the props' ground blobs. The car shadows are not in it: they are
    // their own pass drawn after the deck (placeCarShadow), so a shadow lands
    // over its car's aura.
    std::vector<DeckDecal> auraDecals;
    if (draw) prepareCellVisibility(input);
    renderCars(input, cars, nCars, carPosW, auraDecals, draw);
    if (draw) flushCarShadows();
    mProfile[kProfCars] = ttpNowMs() - tMark; tMark += mProfile[kProfCars];
    renderWorld(input, cars, nCars, carPosW, auraDecals, draw);
    mProfile[kProfWorld] = ttpNowMs() - tMark; tMark += mProfile[kProfWorld];
    renderSkids(input, cars, nCars);
    renderSandSpray(input, cars, nCars, draw);
    renderDriftTyres(input, cars, nCars);
    renderBrakeLamps(cars, nCars);
    renderCarShade(cars, nCars, input.dt);
    mProfile[kProfSkids] = ttpNowMs() - tMark; tMark += mProfile[kProfSkids];
    renderAmbient(input);
    if (draw) drawOverlay(input);
    mProfile[kProfAmbient] = ttpNowMs() - tMark; tMark += mProfile[kProfAmbient];
    const bool warming = draw && !mEffectsWarm && input.viewCount > 0
            && !(input.flags & TTP_FRAME_OVERVIEW);
    if (warming) warmEffectPipelines(input);
    if (!draw) {
        // Undrawn, and done: the merge, the blob readbacks and the GPU frame
        // are a drawn frame's. The phases above still queued driver work (the
        // decal uniform writes, the ambient buffers) that no endFrame will
        // retire, and two halves of retiring it are an endFrame's alone.
        //
        // THE BACKEND'S GARBAGE: Vulkan collects its staging buffers, retired
        // command buffers and deferred destructions only in endFrame and in
        // the driver tick, and only a Renderer frame call ticks it. So every
        // undrawn frame is a skipFrame, Filament's own call for a frame the
        // app chose not to draw: the tick, the frame-graph cache's skipped-
        // frame eviction, and the command stream's flush.
        //
        // THE COMMIT: neither call commits Metal's command buffer, so the
        // uploads' blits piled into one uncommitted buffer until a cover board
        // held ~100-270 s ran the GPU out of shared memory (IOGPUDeviceShmem,
        // then abort). So every kUndrawnFinish-th undrawn frame finishes the
        // queue; nothing is drawing, so the wait is the queue's few blits.
        mRenderer->skipFrame();
        if (++mUndrawnFrames % kUndrawnFinish == 0) mEngine->flushAndWait();
        // The next drawn frame owes the ink layers a full refresh.
        mRubber.catchUp = mSpill.catchUp = true;
        mProfile[kProfTotal] = ttpNowMs() - tFrame0;
        return true;
    }
    stepSkidRings();
    flushSkidLayers();
    flushSkidRing(mRubber);
    flushSkidRing(mSpill);
    // Merged draw groups: regroup lazily — a roster lands one slot at a time
    // and the dressing stages model by model, so grouping at each call site
    // would rebuild many times for one launch — then mirror this frame's node
    // transforms into the instance buffers. After every transform writer above
    // (the car seating, the cone kicks); the per-CELL monster swap re-mirrors
    // in renderCells.
    if (mCarMergeDirty) {
        mCarMergeDirty = false;
        if (mMergeOff) destroyMergedGroups(mMergedCars); else rebuildCarMerge();
        collectCarShade();
        renderCarShade(cars, nCars, 0);
        mGlPrioDirty = true;
    }
    if (mDressMergeDirty) {
        mDressMergeDirty = false;
        if (mMergeOff) {
            restoreCuts();
            destroyMergedGroups(mMergedDress);
            mSetMovers.clear();
            mSetSkins.clear();
        }
        else {
            // The scene build's last leg, a frame after the phases above it
            // printed (buildTrack), and the one that samples a model's colours
            // the first time it is baked (kitColors).
            const double t0 = ttpNowMs();
            mKitColorMs = 0.0;
            buildDressingMerge();
            char line[96];
            std::snprintf(line, sizeof line, "ttp dress merge: %.1f ms (colours %.1f)",
                    ttpNowMs() - t0, mKitColorMs);
            utils::slog.i << line << utils::io::endl;
        }
        if (mSetIdOn) paintSetIds();
        mGlPrioDirty = true;
    }
    if (mGlPrioDirty && mAndroidGl) {
        mGlPrioDirty = false;
        applyGlPriorities();
    }
    updateMergedTransforms();
    // A staged blob's readback lands HERE, because the driver tick that fires
    // it rides endFrame. This is what makes the disk cache work at all on the
    // web: a build cannot finish its own readbacks there, so without a frame to
    // land them nothing would ever be written.
    collectStagedBlobs();
    // On the Android GL fallback, hand the backend everything queued so far
    // (the rubber uploads, the instance writes) before the first cell is
    // recorded: the first flush is otherwise the end of cell 1's render, and
    // the backend thread is that frame's bound. The second hands it
    // beginFrame's own work the same way.
    if (mAndroidGl) mEngine->flush();
    prepareAntialiasTargets(input);
    placeClouds(input);
    // Frame pacing. beginFrame() drops a frame when the GPU is behind — it waits
    // on a fence from two frames ago, and on WEB that fence signals late enough
    // that it dropped ~38% of frames on an idle GPU. The cost is a stale canvas
    // while the page keeps ticking at full rate: the visible framerate falls but
    // the rAF-counting fps meter still reads 60, which is exactly what a stutter
    // with no explanation looks like. In a browser the pacing is already done
    // for us — rAF fires on the compositor's schedule and stops firing when we
    // can't keep up — so we take the choice the API offers: "when beginFrame()
    // returns false, the caller has the choice to either skip the frame ... or
    // proceed as though true was returned" (Renderer.h). Native shells keep the
    // skipper; they have a real display pipeline behind them and no rAF.
    const bool pace = mRenderer->beginFrame(mUseMsaaSwapChain ? mMsaaSwapChain : mSwapChain);
    if (mAndroidGl && pace) mEngine->flush();
    mProfile[kProfBeginFrame] = ttpNowMs() - tMark; tMark += mProfile[kProfBeginFrame];
#if defined(__EMSCRIPTEN__)
    (void) pace;
#else
    if (!pace) return false; // legit frame skip — canvas is STALE
#endif

    renderCells(input, tMark);
    if (warming) mEffectsWarm = true; // drawn, so the pipelines are issued
    mProfile[kProfPresent] = ttpNowMs() - tMark; tMark = ttpNowMs();
    mRenderer->endFrame();
    mSkidRingAdvance = true;  // drawn: stepSkidRing advances on the next frame
    // Arm settled()'s fence behind the scene's FIRST submitted frame — created
    // here, after endFrame, so everything the frame queued is ahead of it.
    if (!mSettled && !mSettleFence) mSettleFence = mEngine->createFence();
    // A PRESENTED frame is the only clock the graveyard may age on: buffers
    // buried by a teardown are waiting for the frames that could still be
    // reading them to go by, and a wall clock keeps running when the GPU does
    // not (a released lobby, a gone surface). See MeshGrave.
    ageGraves();
    mProfile[kProfEndFrame] = ttpNowMs() - tMark;
    mProfile[kProfTotal] = ttpNowMs() - tFrame0;
    readGpuTimer();
    return true;
}

// See the header for what settled means. A poll rather than a blocking wait:
// the caller is the frame thread, and blocking it for the pipeline-compile
// storm would freeze the very cover this exists to hold up.
bool TtpRenderer::settled() {
    if (mSettled) return true;
    if (!mSettleFence) return false;
    // FLUSH + zero timeout: make sure the fence command itself has been
    // handed to the driver (endFrame usually has, but flushing again is
    // idempotent), then QUERY — never block, this is the frame thread.
    if (mSettleFence->wait(Fence::Mode::FLUSH, 0)
            != backend::FenceStatus::CONDITION_SATISFIED) return false;
    mEngine->destroy(mSettleFence);
    mSettleFence = nullptr;
    mSettled = true;
    return true;
}

// The backend's own GPU duration for a recent frame. See ttp_display_gpu_ms for
// where this is real and where it is not — the ONE compiled-out case is
// emscripten, and it is compiled out here too rather than being read and
// disbelieved.
void TtpRenderer::readGpuTimer() {
#if defined(__EMSCRIPTEN__)
    mGpuMs = 0.0;
#else
    // Index 0 is the NEWEST frame, and the newest few are still PENDING (-2):
    // the query has not come back from the GPU yet. So walk forward to the
    // first RESOLVED one, which is the freshest real number there is.
    const auto history = mRenderer->getFrameInfoHistory(8);
    for (size_t i = 0; i < history.size(); i++) {
        const int64_t ns = history[i].gpuFrameDuration;
        if (ns > 0) { mGpuMs = (double) ns / 1.0e6; return; }
    }
#endif
}
