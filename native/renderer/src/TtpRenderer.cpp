// Engine and scene lifecycle: materials, mesh build/teardown, releaseScene and
// the ablation plumbing. TtpRendererImpl.h carries what the topic files share.
#include <algorithm>
#include <array>
#include <cstdio>
#include <cstring>
#include <string>
#include <utility>
#include <chrono>
#include <condition_variable>
#include <memory>
#include <mutex>

#include "TtpRendererImpl.h"
#include "ttp/kit_colors.h"
#include "../generated/kit_atlas.h"

#include "ttp/glb.h"
// The meshoptimizer the Filament SDK already links (native/vendor/meshoptimizer):
// the far forms' simplifier and the vertex-reuse order.
#include <meshoptimizer.h>

#include <filament/DebugRegistry.h>
#include <utils/Log.h>

static uint64_t fnv1a(const uint8_t* p, size_t n, uint64_t h = 14695981039346656037ull) {
    for (size_t i = 0; i < n; i++) { h ^= p[i]; h *= 1099511628211ull; }
    return h;
}

// __has_include on bluevk, not just __ANDROID__: CI's android link leg
// compiles against a BARE SDK install with no fork checkout beside it, so the
// bluevk headers VulkanPlatform.h includes are absent there and the override
// must compile away. Every build that reaches a device is made beside the
// checkout (FilamentSdk.cmake resolves the include path from it), so the
// shipped engine always carries the fix; only the compile-only leg loses it.
#if defined(__ANDROID__)
// mPlatform's unique_ptr needs the BASE type complete here for its reset()
// whether or not the overrides below compile in.
#include <backend/Platform.h>
#endif
#if defined(__ANDROID__) && __has_include(<bluevk/BlueVK.h>)
#define TTP_VK_PLATFORM_OVERRIDE 1
#include <backend/platforms/VulkanPlatformAndroid.h>

namespace {
// The default VulkanPlatform evicts an unused VkFramebuffer after THREE
// frames — and a triple-buffered swapchain reuses each image's framebuffers
// exactly every third frame, so the cache sits on the eviction edge and any
// jitter in acquire order (ordinary at 4P, where frames skip) pushes a gap
// past it. Measured with simpleperf on the reference box (4P, Vulkan, 540):
// ~VulkanFramebuffer alone was 7.4% of the backend thread, getFramebuffer
// re-created what gc had just destroyed, and each fresh VkFramebuffer made
// the PowerVR ICD rebuild its kernel render-target dataset at every
// vkCmdEndRenderPass (RGXAddRenderTarget, 9.3%). Sixty frames keeps a
// framebuffer alive across any realistic swapchain rotation for a few KB of
// idle handles — the FrameGraph transient-cache age fix (Engine::Config
// below), one layer down.
// VulkanPlatformAndroid, not the base VulkanPlatform: the Android surface
// and AHardwareBuffer plumbing live in the subclass, and a base-class
// platform here would build an engine with no way to make a VkSurfaceKHR.
class TtpVulkanPlatform : public filament::backend::VulkanPlatformAndroid {
public:
    Customization getCustomization() const noexcept override {
        Customization c = VulkanPlatformAndroid::getCustomization();
        c.timeBeforeEvictionFbo = 60;
        return c;
    }
    // FrameInfoManager asks the Surface for compositor timing and ~14 frame
    // timestamps inside every Renderer::beginFrame, on the frame thread, under
    // Surface::mMutex -- which FEngine::loop holds across vkQueuePresentKHR
    // (queueBuffer, including its wait on the previous frame's GPU fence). Nothing
    // here reads those fields: readGpuTimer takes gpuFrameDuration, a timer query.
    bool isCompositorTimingSupported() const noexcept override { return false; }
};

// THE COMPILED PIPELINES OUTLIVE THE PROCESS. The reference box cannot prewarm
// pipelines (no VK_EXT_vertex_input_dynamic_state), so every launch compiled
// each one again on the driver thread before the first race could start. The
// fork's Vulkan backend seeds its VkPipelineCache from the platform's blob
// cache and writes it back once pipeline creation goes quiet. One entry, so one
// file and the key is not looked at: the data carries its own device and driver
// header, which the driver checks before using any of it. Written beside and
// renamed over, so a process killed mid-write never leaves a torn cache behind
// (a power cut can, unsynced: the read gives back 0 bytes or a header the driver
// refuses). One writer: Filament saves from its driver thread, once per burst.
void persistPipelineCache(filament::backend::Platform& platform, std::string const& file) {
    platform.setBlobFunc(
            [file](const void*, size_t, const void* value, size_t size) {
                std::string const tmp = file + ".tmp";
                FILE* f = std::fopen(tmp.c_str(), "wb");
                if (!f) return;
                bool const wrote = std::fwrite(value, 1, size, f) == size;
                if (std::fclose(f) == 0 && wrote) {
                    std::rename(tmp.c_str(), file.c_str());
                } else {
                    std::remove(tmp.c_str());
                }
            },
            [file](const void*, size_t, void* value, size_t size) -> size_t {
                FILE* f = std::fopen(file.c_str(), "rb");
                if (!f) return 0;
                std::fseek(f, 0, SEEK_END);
                long const length = std::ftell(f);
                std::fseek(f, 0, SEEK_SET);
                size_t stored = length > 0 ? (size_t) length : 0;
                if (stored && stored <= size && std::fread(value, 1, stored, f) != stored) {
                    stored = 0;
                }
                std::fclose(f);
                return stored;
            });
}
}  // namespace
#endif

// The GL twin of the override above, guarded the same way: PlatformEGLAndroid.h
// includes a utils header only the checkout carries (FilamentSdk.cmake).
#if defined(__ANDROID__) && __has_include(<utils/android/PerformanceHintManager.h>)
#define TTP_GL_PLATFORM_OVERRIDE 1
#include <backend/platforms/PlatformEGLAndroid.h>
#include <dirent.h>
#include <sys/stat.h>
#include <unistd.h>
#include <atomic>
#include <vector>
namespace {
// THE LINKED GL PROGRAMS OUTLIVE THE PROCESS TOO. A GL driver links every
// program from source on every launch: on the Fire TV Stick that was most of a
// minute of CPU on the compile threads before the lobby could draw. Filament's
// GL backend hands each program it links to the platform's blob cache
// (glGetProgramBinary) and asks there before compiling one (glProgramBinary). A
// blob the driver refuses (a driver update, a torn file) fails Filament's link
// check and the program compiles from source as it always did, and its insert
// replaces the refused one.
//
// Many entries, so one file per key, named by its hash and carrying the key
// itself: a hash collision reads as a miss. Written beside and renamed over,
// per thread, since the compile pool inserts concurrently. BOUNDED twice: the
// directory goes with the code cache on every app update, and inserts stop at
// kGlProgramBytes, counted from what it already holds.
constexpr size_t kGlProgramBytes = 32u << 20;

std::string glProgramFile(std::string const& dir, const void* key, size_t keySize) {
    uint64_t const h = fnv1a(static_cast<const uint8_t*>(key), keySize);
    char name[24];
    std::snprintf(name, sizeof name, "/%016llx", (unsigned long long) h);
    return dir + name;
}

void persistGlPrograms(filament::backend::Platform& platform, std::string const& dir) {
    ::mkdir(dir.c_str(), 0700);
    // What the store already holds, and the leftovers of a process killed
    // mid-write, which nothing would ever read.
    auto held = std::make_shared<std::atomic<size_t>>(0);
    size_t programs = 0;
    if (DIR* d = ::opendir(dir.c_str())) {
        while (const dirent* e = ::readdir(d)) {
            if (e->d_name[0] == '.') continue;
            std::string const path = dir + "/" + e->d_name;
            struct stat st;
            if (std::strchr(e->d_name, '.')) {
                ::unlink(path.c_str());
            } else if (::stat(path.c_str(), &st) == 0) {
                *held += (size_t) st.st_size;
                programs++;
            }
        }
        ::closedir(d);
    }
    utils::slog.i << "ttp: gl program store holds " << (unsigned) programs << " programs, "
            << (unsigned) held->load() << " bytes" << utils::io::endl;
    platform.setBlobFunc(
            [dir, held](const void* key, size_t keySize, const void* value, size_t size) {
                size_t const bytes = sizeof(uint32_t) + keySize + size;
                if (held->fetch_add(bytes) + bytes > kGlProgramBytes) return;
                std::string const file = glProgramFile(dir, key, keySize);
                std::string const tmp = file + ".tmp" + std::to_string(::gettid());
                FILE* f = std::fopen(tmp.c_str(), "wb");
                if (!f) return;
                uint32_t const ks = (uint32_t) keySize;
                bool const wrote = std::fwrite(&ks, sizeof ks, 1, f) == 1
                        && std::fwrite(key, 1, keySize, f) == keySize
                        && std::fwrite(value, 1, size, f) == size;
                if (std::fclose(f) == 0 && wrote) {
                    std::rename(tmp.c_str(), file.c_str());
                } else {
                    std::remove(tmp.c_str());
                }
            },
            // The value's size whenever the key matches, as the contract asks;
            // its bytes only when they fit (Filament asks again with room).
            [dir](const void* key, size_t keySize, void* value, size_t size) -> size_t {
                FILE* f = std::fopen(glProgramFile(dir, key, keySize).c_str(), "rb");
                if (!f) return 0;
                size_t stored = 0;
                uint32_t ks = 0;
                std::vector<unsigned char> k(keySize);
                if (std::fread(&ks, sizeof ks, 1, f) == 1 && ks == keySize
                        && std::fread(k.data(), 1, keySize, f) == keySize
                        && std::memcmp(k.data(), key, keySize) == 0) {
                    long const at = std::ftell(f);
                    std::fseek(f, 0, SEEK_END);
                    long const end = std::ftell(f);
                    std::fseek(f, at, SEEK_SET);
                    stored = end > at ? (size_t) (end - at) : 0;
                    if (stored && stored <= size && std::fread(value, 1, stored, f) != stored) {
                        stored = 0;
                    }
                }
                std::fclose(f);
                return stored;
            });
}
}  // namespace
#endif

// Every engine's recipe: init builds it on the spot, and on Android prepare
// starts it ahead of the window.
static Engine::Builder engineBuilder(backend::Backend backend) {
    Engine::Builder builder;
    builder.backend(backend)
            // The gpu-complete metric costs a glFenceSync EVERY FRAME plus a
            // dedicated thread blocked in fenceWait on it, and nothing reads
            // it — readGpuTimer consumes gpuFrameDuration, which is the TIMER
            // QUERY and survives this. A per-frame fence is exactly the kind
            // of kick-boundary pin that stops a tiler overlapping frame N+1's
            // vertex work with frame N's fill.
            .feature("engine.frame_info.disable_gpu_complete_metric", true)
            // VULKAN, and inert on every other backend. Filament's default is a
            // staging allocation, a vkCmdCopyBuffer and a pipeline barrier
            // either side of it for every buffer write that follows a read in
            // the same command buffer; on a UNIFIED-MEMORY device the buffer is
            // already mapped, so the bypass writes it with a plain memcpy and
            // the barrier pair — a pipeline drain on a tiler — goes away. That
            // pair is paid PER CELL, so a four-way split pays it four times:
            // measured -1.5 ms of a 40 ms 4P/1080 frame on the reference box,
            // interleaved, with the boards pixel-identical either way.
            //
            // A View rendered every frame still stages its own uniforms (the
            // last frame holds them), and a vertex buffer written every frame
            // its vertices; the cell Views and the boost streaks' buffers
            // reach the memcpy because they rotate as rings (ensureCells,
            // renderCars).
            //
            // Filament ships this OFF and calls it experimental. It is enabled
            // here as a MEASURED decision about one device family, not a
            // statement that the feature is finished upstream.
            .feature("backend.vulkan.enable_staging_buffer_bypass", true)
            // Off by default upstream, and without it the blob cache
            // persistPipelineCache installs is never read or written.
            .feature("backend.vulkan.enable_pipeline_cache_persistence", true);
    // `material.enable_material_instance_uniform_batching` stays at Filament's
    // default: the pin's GL Bugs turn it off by renderer string for the GPU
    // that stalls on it (the GE9215), and the GE8300 is the other way round.
    // Never switch it for the whole GL backend here (the frame map,
    // 2026-10-29).
    return builder;
}

TtpRenderer::TtpRenderer() = default;

#if defined(__ANDROID__)
struct TtpRenderer::PendingEngine {
    std::mutex lock;
    std::condition_variable ready;
    void* token = nullptr;
};

void TtpRenderer::prepare(backend::Backend backend) {
    Engine::Builder builder = engineBuilder(backend);
#if defined(TTP_VK_PLATFORM_OVERRIDE)
    // The framebuffer-eviction override above. A provided platform is
    // caller-owned and must outlive the engine, so it is a member destroyed
    // after Engine::destroy in shutdown.
    if (backend == backend::Backend::VULKAN) {
        mPlatform = std::make_unique<TtpVulkanPlatform>();
        if (!mProgramCacheDir.empty()) {
            persistPipelineCache(*mPlatform, mProgramCacheDir + "/vk-pipeline-cache.bin");
        }
        builder.platform(mPlatform.get());
    }
#endif
#if defined(TTP_GL_PLATFORM_OVERRIDE)
    // The platform Filament would make for GL itself, with the program store.
    if (backend == backend::Backend::OPENGL && !mProgramCacheDir.empty()) {
        mPlatform = std::make_unique<backend::PlatformEGLAndroid>();
        persistGlPrograms(*mPlatform, mProgramCacheDir + "/gl-programs");
        builder.platform(mPlatform.get());
    }
#endif
    // Filament answers on a thread of its own once the driver is up, or has
    // failed. Only the token crosses: the engine is taken on THIS thread.
    mPending = std::make_shared<PendingEngine>();
    builder.build([pending = mPending](void* token) {
        std::lock_guard<std::mutex> hold(pending->lock);
        pending->token = token;
        pending->ready.notify_one();
    });
}

Engine* TtpRenderer::collectEngine() {
    std::shared_ptr<PendingEngine> pending = std::move(mPending);
    std::unique_lock<std::mutex> hold(pending->lock);
    pending->ready.wait(hold, [&] { return pending->token != nullptr; });
    hold.unlock();
    // FEngine::init runs here, on the caller's thread; a driver that failed
    // has its thread joined and answers null.
    return Engine::getEngine(pending->token);
}
#endif

bool TtpRenderer::init(backend::Backend backend, void* nativeWindow,
        uint32_t width, uint32_t height) {
#if defined(__ANDROID__)
    if (!mPending) prepare(backend);
    mEngine = collectEngine();
#else
    mEngine = engineBuilder(backend).build();
#endif
    if (!mEngine) return false;
#if defined(__ANDROID__)
    // The RESOLVED backend, not the one asked for: a DEFAULT request lands on
    // Vulkan or GL by device. The web is a GL backend too, so the GL fallback's
    // decisions below key on this and never on the backend alone.
    mAndroidGl = mEngine->getBackend() == Engine::Backend::OPENGL;
    // Both shadow passes require DEPTH24. Some Vulkan devices advertise the
    // right API level but lack this format. Refuse before attaching the window
    // so DisplayHost can retry on GL on this launch. Waiting for Texture::build
    // would abort the process in the first lobby scene.
    if (mEngine->getBackend() == Engine::Backend::VULKAN &&
            !Texture::isTextureFormatSupported(*mEngine, Texture::InternalFormat::DEPTH24)) {
        utils::slog.w << "ttp: Vulkan lacks DEPTH24 for the shadow bake" << utils::io::endl;
        Engine::destroy(&mEngine);
        return false;
    }
#endif
    // Filament merges identical primitives that share a MaterialInstance into
    // one instanced draw. Off on the Android GL fallback: the merged groups
    // (buildStatic, buildField) are explicit, so it only ever batched the
    // gltfio pools, and a pass that batches anything creates and destroys an
    // instancing UBO per cell per frame — a waiting buffer create on PowerVR
    // GL. See native/renderer/CLAUDE.md, "The Android GL fallback".
    mEngine->setAutomaticInstancingEnabled(!mAndroidGl);
    // Vulkan and the Android GL fallback rotate (ensureCells; the per-frame
    // buffers: streaks in renderCars, car shadows in flushCarShadows, flake
    // culling in cullAmbientCells). On the box's GL driver a write into a buffer
    // the queued frame still reads is a flush-and-wait on the backend thread and
    // a write into an idle one is free; the ring keeps every per-frame write on
    // an idle buffer (the frame map's GL section).
    mCellRing = (mEngine->getBackend() == Engine::Backend::VULKAN || mAndroidGl) ? 3 : 1;
    // The driver's texture ceiling can sit UNDER the conservative default:
    // this box's GL driver reports 8192 while its Vulkan driver caps 2D
    // images at 4096, and a skid layer built past the cap is a
    // Texture::build PreconditionPanic in the middle of a scene build (which
    // the ARM EHABI unwinder then turns into a silent 100%-CPU hang rather
    // than an abort). Clamp rather than assign: mMaxTextureDim is the policy
    // ceiling and a driver answering more than it must not raise it. No floor
    // under the min — a driver answering even less just gets a coarser rubber
    // grid, which is the same quality trade this box already takes.
    mMaxTextureDim = (uint32_t) std::min<size_t>(mMaxTextureDim,
            Texture::getMaxTextureSize(*mEngine, Texture::Sampler::SAMPLER_2D));
#if defined(__ANDROID__)
    // The GL fallback's decisions. The rubber layer: the Android GL driver
    // answers every upload into a texture a frame in flight samples with a
    // copy of the WHOLE texture, so the layer is capped at the same 4096 the
    // box's Vulkan driver imposes (its GL driver admits 8192, and the width is
    // the price of each upload), and it is a ring of two (TtpRenderer.h,
    // InkLayer::ring) so each upload lands in a texture no in-flight frame samples.
    // The terrain sheets: a draw costs this driver CPU where the extra vertices
    // a coarser tile submits cost the GPU nothing it is bound on, so the sheets
    // tile twice as coarse here (buildStatic, which the lite tier shares). The
    // frame map's GL section has every reading.
    if (mAndroidGl) {
        mMaxTextureDim = std::min<uint32_t>(mMaxTextureDim, 4096);
        mSkidRingN = 2;
    }
#endif
    mSwapChain = mEngine->createSwapChain(nativeWindow);
    if (mEngine->getBackend() == Engine::Backend::METAL
            && SwapChain::isMSAASwapChainSupported(*mEngine, 4)) {
        mMsaaSwapChain = mEngine->createSwapChain(nativeWindow, SwapChain::CONFIG_MSAA_4_SAMPLES);
    }
    mRenderer = mEngine->createRenderer();
    // Clear the colour buffer at the start of a frame. It costs nothing (a load
    // action) and it defines the slivers no cell viewport covers: cell width is
    // floor(canvas/cols), so up to cols-1 columns belong to no view at all, and
    // the present pass reads them.
    Renderer::ClearOptions clear{};
    clear.clear = true;
    clear.clearColor = { 0.0f, 0.0f, 0.0f, 1.0f };
    mRenderer->setClearOptions(clear);
    mScene = mEngine->createScene();
    mView = mEngine->createView();
    // NO CAMERA-AT-ORIGIN SHIFT. Filament defaults to translating the whole
    // world so the camera sits at the origin (precision for large worlds; this
    // one is a few hundred units across, where fp32 is already 1e-4 u). With
    // it on, a `vertexDomain : world` material (vroad, vground) lands every
    // vertex offset by the camera, since the shift is folded into each
    // renderable's model matrix and a world-domain vertex skips that matrix.
    // Off, user world and world coincide, and those two materials skip a mat4
    // multiply per vertex on the scene's biggest meshes.
    //
    // AFTER THE FIRST VIEW, not after the engine: Filament registers the
    // property in FView's constructor, and a set before that is a silent no-op
    // (it measured as the road vanishing into a shifted ground plane).
    if (!mEngine->getDebugRegistry().setProperty("d.view.camera_at_origin", false)) {
        utils::slog.e << "ttp: d.view.camera_at_origin not settable — "
                "world-domain materials will render displaced" << utils::io::endl;
    }
    mCameraEntity = utils::EntityManager::get().create();
    mCamera = mEngine->createCamera(mCameraEntity);
    mView->setCamera(mCamera);
    mView->setScene(mScene);
    mView->setPostProcessingEnabled(false);
    resize(width, height);
    return true;
}

void TtpRenderer::drain() {
    if (mEngine) mEngine->flushAndWait();
}

void TtpRenderer::resize(uint32_t width, uint32_t height) {
    mWidth = width;
    mHeight = height;
    mView->setViewport({ 0, 0, width, height });
    updateCamera();
    // Called between frames, which is the only safe place to swap the scene
    // buffer: render() must never find a size mismatch, so rebuild it here.
    destroySceneTarget();
    destroyCellTargets();
    // Only where the antialias pass will actually read it: with AA off (the
    // Android shell) this allocated a full-surface RGBA8+depth on EVERY
    // adaptive-scale move, for nothing. The frame path ensures whichever targets
    // its mode needs (prepareAntialiasTargets).
    if (mAntialias && !mMsaaCells) ensureSceneTarget();
}

void TtpRenderer::updateCamera() {
    constexpr double ZOOM = 1.5;
    const double aspect = mHeight ? (double) mWidth / mHeight : 1.0;
    mCamera->setProjection(Camera::Projection::ORTHO,
            -aspect * ZOOM, aspect * ZOOM, -ZOOM, ZOOM, 0.0, 1.0);
}

// A cheap likeness of a buffer — its length and its two ends, which for a GLB
// are the header and the start of its JSON (node names, counts) and the tail
// of its binary chunk. Enough to tell one model from another; never a key.
static uint64_t bytesPrint(const uint8_t* p, size_t n) {
    constexpr size_t kEnd = 1024;
    const uint64_t len = n;
    uint64_t h = fnv1a(reinterpret_cast<const uint8_t*>(&len), sizeof len);
    h = fnv1a(p, std::min(n, kEnd), h);
    return fnv1a(p + n - std::min(n, kEnd), std::min(n, kEnd), h);
}

bool TtpRenderer::provideAsset(const char* name, const uint8_t* bytes,
        uint32_t len) {
    if (!name || (!bytes && len)) return false;
    if (len) {
        mAssets[name].assign(bytes, bytes + len);
        // A same-track build normally keeps the scenery, including any holes.
        if (mMissingProps.erase(name)) dropStaticKey();
    } else {
        mAssets.erase(name);
    }
    // Stamp what the last plan said these bytes would be a function of. An asset
    // handed over WITHOUT a plan (the .filamat blobs at boot) has no provenance
    // this class can vouch for, so it keeps none and a plan would always ask for
    // it again — which is the safe direction to be wrong in.
    //
    // NOR DOES ONE WHOSE BYTES CONTRADICT THE PLAN. The last plan is not always
    // the one these bytes answer: a tvOS build overtaken while it fetches still
    // hands over what it fetched, under the newer build's want. Bytes unlike the
    // first ever provided under that tag keep no tag, because the memos below
    // and glbKey trust a tag to name its bytes.
    const auto want = mAssetWantTag.find(name);
    // A failed download clears the old slot without satisfying the next plan.
    bool vouched = len != 0 && want != mAssetWantTag.end();
    if (vouched) {
        const uint64_t print = bytesPrint(bytes, len);
        vouched = mTagPrint.try_emplace(want->second, print).first->second == print;
        if (!vouched) {
            utils::slog.w << "provideAsset: " << name << " is not the bytes its tag named; kept untagged"
                    << utils::io::endl;
        }
    }
    if (vouched) mAssetTag[name] = want->second;
    else mAssetTag.erase(name);
    // …and whatever was memoised ABOUT the old bytes BY NAME goes with them. This
    // is the one place an asset's content changes, which is what lets
    // assetTextures and glbKey key their memos by name for an untagged asset.
    mAssetUriCache.erase(name);
    mGlbKeyOf.erase(name);
    // The monster pools are built out of these two (buildField).
    if (!std::strcmp(name, kMonsterGlb) || !std::strcmp(name, kMonsterGhostGlb)) {
        mMonsterPoolCars = -1;
    }
    return true;
}

std::vector<std::string> TtpRenderer::assetPlan(const std::vector<AssetWant>& want) {
    std::vector<std::string> need;
    for (const AssetWant& w : want) {
        if (w.name.empty()) continue;
        // A derivative is other bytes than its source under the same tag (a
        // ghost is its model's), so it is stamped apart. Every derivative is
        // the one ghost transform (ttp_glb_ghost); a second would need its own.
        const std::string tag = w.from.empty() ? w.tag : w.tag + "\x1f" "derived";
        mAssetWantTag[w.name] = tag;
        const auto held = mAssetTag.find(w.name);
        if (held != mAssetTag.end() && held->second == tag) continue;
        need.push_back(w.name);
    }
    // A wanted DERIVATIVE brings its source: the shell makes a ghost out of the
    // model's bytes, and those bytes are exactly what it would otherwise have
    // been told not to fetch.
    for (const AssetWant& w : want) {
        if (w.from.empty()) continue;
        if (std::find(need.begin(), need.end(), w.name) == need.end()) continue;
        if (std::find(need.begin(), need.end(), w.from) != need.end()) continue;
        need.push_back(w.from);
    }
    return need;
}

std::vector<std::string> TtpRenderer::assetTextures() {
    std::vector<std::string> out;
    for (const auto& [name, bytes] : mAssets) {
        if (bytes.empty()) continue;
        if (name.size() < 4 || name.compare(name.size() - 4, 4, ".glb") != 0) continue;
        const std::string memo = memoKey(name);
        auto it = mAssetUriCache.find(memo);
        if (it == mAssetUriCache.end()) {
            it = mAssetUriCache.emplace(memo,
                    ttp::rt::glb_image_uris(bytes.data(), bytes.size())).first;
        }
        for (const std::string& uri : it->second) {
            if (mAssets.count(uri)) continue;
            if (std::find(out.begin(), out.end(), uri) == out.end()) out.push_back(uri);
        }
    }
    // Stable, so two builds of the same scene ask in the same order and a shell
    // logging its fetches reads the same either time.
    std::sort(out.begin(), out.end());
    return out;
}

const std::vector<uint8_t>* TtpRenderer::asset(const char* name) const {
    const auto it = mAssets.find(name);
    return it == mAssets.end() ? nullptr : &it->second;
}

// Reorders one range's triangles, in place, so a shared corner is shaded once
// rather than again for every triangle that reaches it after it left the GPU's
// post-transform reuse window. The deck as generated re-shaded both new corners
// of every triangle. The optimiser clears per-vertex tables as long as the
// vertex count it is given, so a range is rebased onto the window of vertices
// it spans: a chunked mesh would otherwise pay its whole buffer once per chunk.
// The order it picks depends on the adjacency, not on the labels.
void TtpRenderer::reorderForVertexReuse(uint32_t* idx, size_t n) {
    if (!n) return;
    const auto [lo, hi] = std::minmax_element(idx, idx + n);
    const uint32_t base = *lo, span = *hi - *lo + 1;
    std::vector<uint32_t> src(idx, idx + n);   // the optimiser reads a copy
    for (uint32_t& k : src) k -= base;
    meshopt_optimizeVertexCache(idx, src.data(), n, span);
    for (size_t i = 0; i < n; i++) idx[i] += base;
}

// Only an OPAQUE draw may be reordered: a blended one composites in triangle
// order.
static bool isOpaque(const MaterialInstance* mi) {
    return mi->getMaterial()->getBlendingMode() == BlendingMode::OPAQUE;
}

std::pair<float3, float3> TtpRenderer::Mesh::boundsOf(
        const uint32_t* indices, size_t count) const {
    float3 lo{ 1e30f }, hi{ -1e30f };
    for (size_t i = 0; i < count; ++i) {
        const Vertex& v = verts[indices[i]];
        const float3 p{ v.px, v.py, v.pz };
        lo = min(lo, p);
        hi = max(hi, p);
    }
    return { lo, hi };
}

// After the vertex-reuse reorder. Sheets append the far form to the
// same index buffer. The road stores its far ribbon separately.
void TtpRenderer::buildBlockBounds(LodRange& r, const Mesh& m,
        const std::vector<uint32_t>& farIndices) {
    if (!mLite) return;
    auto build = [&](uint32_t off, uint32_t count, const auto& indices, auto& blocks) {
        if (count < kMinTrimIndices) return;
        blocks.reserve((count + kBlockIndices - 1) / kBlockIndices);
        for (uint32_t j = off; j < off + count; j += kBlockIndices) {
            const auto [lo, hi] = m.boundsOf(indices.data() + j, std::min(kBlockIndices, off + count - j));
            blocks.push_back({ (lo + hi) * 0.5f, (hi - lo) * 0.5f });
        }
    };
    build(r.off, r.cnt, m.idx, r.blocks);
    build(r.farOff, r.farCnt, farIndices, r.farBlocks);
}

bool TtpRenderer::buildMesh(Mesh& m, bool addToScene,
        MaterialInstance* materialInstance, uint8_t priority, uint32_t chunkTris) {
    if (m.verts.empty() || m.idx.empty() || m.idx.size() % 3) return false;
    static_assert(sizeof(Vertex) == 16, "unexpected vertex layout");
    // BAKED per-vertex light (every static shadow receiver, bakeVertexLight):
    // CUSTOM0/1 replace TANGENTS — the material reads no normal at draw time,
    // and the qtangent was a 16-byte fetch per vertex on the scene's biggest
    // mesh.
    const bool baked = !m.custom0.empty();
    // A static sheet folds its light into its colours and draws unlit (see
    // Mesh::bakeLight). Measured on the Android box the lit vertex was the
    // dressing's cost — ~28 ns against the deck's ~7 baked — not the fragment.
    // The sheet arrives with ALBEDO bytes (packAlbedo) and leaves with SHOWN
    // ones (packShown): the product is encoded here, once, exactly.
    const bool fold = m.bakeLight && !baked && !m.normals.empty()
            && materialInstance == nullptr && mBakeRig.valid;
    if (fold) {
        m.normals.resize(m.verts.size(), float3{ 0, 1, 0 });
        for (size_t i = 0; i < m.verts.size(); i++) {
            Vertex& v = m.verts[i];
            const float alpha = (float) (v.abgr >> 24) / 255.0f;
            v.abgr = packShown(unpackAlbedo(v.abgr) * bakedMatteLight(m.normals[i]), 1.0f, alpha);
        }
    }
    const bool lit = !baked && !fold && !m.normals.empty() && mLitMaterial != nullptr;
    const bool uv = !m.uvs.empty();
    // An unlit static mesh carries nothing per vertex but its position and its
    // colour, so two vertices equal in both bits ARE one vertex. The kit's GLBs
    // split vertices for attributes the bake has already consumed, so a baked
    // run comes out with about half of them doubled; each cell pays for every
    // one. Every rasterised value is unchanged, and so is the triangle order
    // until the reorder below.
    const bool welded = (fold || m.weld) && !lit && !uv && !baked;
    if (welded) weldExact(m);
    const bool skin = !m.bones.empty();
    m.layout = Mesh::Layout{ lit, uv, baked, skin };
    const uint8_t uvSlot = m.layout.uvSlot();
    const uint8_t customSlot = m.layout.customSlot();
    m.vb = buildVertexBuffer((uint32_t) m.verts.size(), m.layout);
    m.vb->setBufferAt(*mEngine, 0, VertexBuffer::BufferDescriptor(
            m.verts.data(), m.verts.size() * sizeof(Vertex), nullptr));
    if (uv) {
        m.uvs.resize(m.verts.size(), math::float2{ 0, 0 });
        m.vb->setBufferAt(*mEngine, uvSlot, VertexBuffer::BufferDescriptor(
                m.uvs.data(), m.uvs.size() * sizeof(math::float2), nullptr));
    }
    if (skin) {
        m.bones.resize(m.verts.size(), Mesh::Bone{ { 0, 0, 0, 0 }, { 255, 0, 0, 0 } });
        m.vb->setBufferAt(*mEngine, m.layout.skinSlot(), VertexBuffer::BufferDescriptor(
                m.bones.data(), m.bones.size() * sizeof(Mesh::Bone), nullptr));
    }
    if (baked) {
        m.custom0.resize(m.verts.size(), math::half4{ 1.0f, 1.0f, 1.0f, 1.0f });
        m.custom1.resize(m.verts.size(), math::half4{ 1.0f, 1.0f, 1.0f, 1.0f });
        m.vb->setBufferAt(*mEngine, customSlot, VertexBuffer::BufferDescriptor(
                m.custom0.data(), m.custom0.size() * sizeof(math::half4),
                nullptr));
        m.vb->setBufferAt(*mEngine, (uint8_t) (customSlot + 1), VertexBuffer::BufferDescriptor(
                m.custom1.data(), m.custom1.size() * sizeof(math::half4),
                nullptr));
    }
    if (lit) {
        m.normals.resize(m.verts.size(), float3{ 0, 1, 0 });
        m.quats.resize(m.verts.size());
        geometry::SurfaceOrientation* so = geometry::SurfaceOrientation::Builder()
                .vertexCount(m.verts.size())
                .normals(m.normals.data())
                .build();
        if (so) {
            so->getQuats(m.quats.data(), m.quats.size());
            delete so;
        }
        m.vb->setBufferAt(*mEngine, 1, VertexBuffer::BufferDescriptor(
                m.quats.data(), m.quats.size() * sizeof(math::quatf), nullptr));
    }
    const size_t triCount = m.idx.size() / 3;
    // One renderable, or a chain of them over ranges of the SAME buffers. The
    // road is the reason: a whole circuit in one draw is a whole circuit's
    // worth of vertices every frame, in every split-screen cell, however little
    // of it is on screen. Three chunks its ribbon for the same reason.
    const size_t perChunk = chunkTris ? std::min<size_t>(chunkTris, triCount) : triCount;
    // The ranges: the tile ranges tileMajor() left, or `perChunk` off the order.
    std::vector<std::pair<size_t, size_t>> ranges;
    if (!m.tileStarts.empty()) {
        for (size_t i = 0; i < m.tileStarts.size(); i++) {
            const size_t t0 = m.tileStarts[i];
            const size_t t1 = i + 1 < m.tileStarts.size() ? m.tileStarts[i + 1] : triCount;
            if (t1 > t0) ranges.emplace_back(t0, t1 - t0);
        }
    } else {
        for (size_t t0 = 0; t0 < triCount; t0 += perChunk) {
            ranges.emplace_back(t0, std::min(perChunk, triCount - t0));
        }
    }
    // Each range's FAR FORM (mLods), appended to the same index buffer: the
    // simplifier only ever drops triangles and re-points corners at vertices
    // the range already owns, so colours and the baked light come along exact.
    std::vector<LodRange> far(ranges.size());
    if (welded && m.simplify) {
        const float scale = meshopt_simplifyScale(&m.verts[0].px, m.verts.size(), sizeof(Vertex));
        for (size_t i = 0; i < ranges.size(); i++) {
            const auto [t0, n] = ranges[i];
            far[i] = skin ? farFormByBone(m, t0 * 3, n * 3, !mLite)
                          : farForm(m, t0 * 3, n * 3, scale, ranges.size() > 1, !mLite);
        }
    }
    MaterialInstance* const mi = materialInstance ? materialInstance
            : lit ? mLitMaterial->getDefaultInstance()
                  : mMaterial->getDefaultInstance();
    // Within each range only, so every renderable keeps its own triangles, its
    // box and its far form. What it bought on the Android box is in
    // docs/perf/androidtv-frame-map.md (2026-10-09).
    if (isOpaque(mi)) {
        for (size_t i = 0; i < ranges.size(); i++) {
            reorderForVertexReuse(m.idx.data() + ranges[i].first * 3, ranges[i].second * 3);
            if (far[i].farCnt) {
                reorderForVertexReuse(m.idx.data() + far[i].farOff, far[i].farCnt);
            }
        }
    }
    m.ib = IndexBuffer::Builder()
            .indexCount((uint32_t) m.idx.size())
            .bufferType(IndexBuffer::IndexType::UINT)
            .build(*mEngine);
    m.ib->setBuffer(*mEngine, IndexBuffer::BufferDescriptor(
            m.idx.data(), m.idx.size() * sizeof(uint32_t), nullptr));
    // Real bounds, per renderable. These were a ±1000 stand-in for years —
    // harmless while nothing used them, fatal once the sun started casting
    // (Filament sizes the shadow frustum from the CASTERS' bounds, and a 2 km
    // cube of "road" stretched a 2048² map over the whole world) and useless
    // for culling. Meshes whose verts are rewritten in world space every frame
    // keep whatever their template spanned, which is exactly why culling is
    // opt-in: they must never be culled on a stale box.
    const bool trim = mLite && m.trimToView;
    for (size_t i = 0; i < ranges.size(); i++) {
        const auto [t0, n] = ranges[i];
        const auto [lo, hi] = m.boundsOf(m.idx.data() + t0 * 3, n * 3);
        utils::Entity e = utils::EntityManager::get().create();
        RenderableManager::Builder rb(1);
        // A skinned mesh's bones start at the identity; its owner poses them
        // and states the box they sweep (buildSetMovers).
        if (skin) rb.skinning(m.boneCount);
        rb.boundingBox({ (lo + hi) * 0.5f, max((hi - lo) * 0.5f, float3{ 1e-3f }) })
                // Blend-pass draw order (default 4), for the few blended
                // sheets that must stack deterministically instead of by an
                // arbitrary depth sort.
                .priority(priority)
                .material(0, mi)
                .geometry(0, RenderableManager::PrimitiveType::TRIANGLES,
                        m.vb, m.ib, t0 * 3, n * 3)
                // Frustum culling for everything. Pointing the camera at empty
                // sky used to still cost 69 draw calls; per-draw GPU cost is
                // ~18 µs, so that was over a millisecond of drawing nothing —
                // and off-screen scenery drawn in every cell made a 4-way
                // split pay for the whole circuit four times. A mesh the
                // shader expands past its build-time bounds (the burst ring)
                // opts OUT via setMeshCulling.
                .culling(true)
                .receiveShadows(false)
                .castShadows(false)
                .build(*mEngine, e);
        if (t0 == 0) m.entity = e; else m.chunks.push_back(e);
        if (addToScene) mScene->addEntity(e);
        if (far[i].farCnt || (trim && n * 3 >= kMinTrimIndices)) {
            LodRange& r = far[i];
            r.entity = e;
            r.vb = m.vb;
            r.ib = r.farIb = m.ib;
            r.off = (uint32_t) (t0 * 3);
            r.cnt = (uint32_t) (n * 3);
            r.lo = lo;
            r.hi = hi;
            if (trim) buildBlockBounds(r, m, m.idx);
            mLods.push_back(std::move(r));
        }
    }
    m.inScene = addToScene;
    return true;
}

// One range's far form: the range simplified to at most kFarTol world units
// of error, appended to m.idx. Kept only where it saves a fifth or more of
// the range, since below that the swap is not worth a renderable's state.
// A tiled mesh locks each range's open edges: two neighbours simplified apart
// would otherwise each move their shared seam, and a near tile beside a far
// one (or two far ones) would open a crack along it.
// Answers the far offset, count and reached error (farCnt 0 = no far form).
// [v0, v1) is the window of vertices the range draws from (v1 0: all of them),
// which is all the simplifier is shown.
//
// `keepShades` (the full tier) holds every colour where it is: the simplifier
// joins corners by position and counts only how far a surface strays, so it
// slid a fir's snow tiers down its cone for no error at all, and the grove
// turned green until the near form came back. Shown each shade a hair apart,
// it sees a patch of one shade as a surface of its own and the locked border
// keeps the patch's outline. Lite keeps the cheaper form: its frame is the
// box's budget.
TtpRenderer::LodRange TtpRenderer::farForm(Mesh& m, size_t idx0, size_t idxN,
        float scale, bool lockBorder, bool keepShades, uint32_t v0, uint32_t v1) {
    LodRange r;
    if (!v1) v1 = (uint32_t) m.verts.size();
    if (!(scale > 0.0f)) return r;
    // A BIG FACE KEEPS ITS OWN CORNERS. A vertex carries its face's baked
    // light, and a collapse re-points a corner at a vertex the range already
    // owns: across a block's chamfer that hands a wall a corner lit as the
    // roof is. On a small block nobody sees it; a house's wall wore a
    // gradient from end to end until the near form swapped back in (a toy
    // house changing colour as the racer came up to it). So a triangle over
    // kFarFace is kept as it is, and so is every triangle at one of its
    // corners that spans two shades (the chamfer beside it: corners further
    // apart than kFarShade a channel). The rest is simplified with its
    // border locked, which holds what it shares with the kept ones.
    const uint32_t* src = m.idx.data() + idx0;
    const auto shade = [&](uint32_t a, uint32_t b) {
        const uint32_t x = m.verts[a].abgr, y = m.verts[b].abgr;
        for (int sh = 0; sh < 24; sh += 8) {
            if (std::abs((int) (x >> sh & 255) - (int) (y >> sh & 255)) > kFarShade) return true;
        }
        return false;
    };
    const auto big = [&](size_t i) {
        const Vertex& a = m.verts[src[i]];
        const Vertex& b = m.verts[src[i + 1]];
        const Vertex& c = m.verts[src[i + 2]];
        const float3 n = cross(float3{ b.px - a.px, b.py - a.py, b.pz - a.pz },
                float3{ c.px - a.px, c.py - a.py, c.pz - a.pz });
        return dot(n, n) > 4.0f * kFarFace * kFarFace;
    };
    std::vector<bool> faced(m.verts.size(), false);
    for (size_t i = 0; i < idxN; i += 3) {
        if (big(i)) faced[src[i]] = faced[src[i + 1]] = faced[src[i + 2]] = true;
    }
    // A SMALL THING IS KEPT WHOLE (with `keepShades`). A post, a rail, a ring
    // is a closed shape of its own with a few dozen triangles, and the
    // simplifier folds one along its own length for no error it counts: the
    // far form simply had no post, and it stood up out of nothing as the car
    // came on. So the range's triangles are grouped into the shapes they
    // close (corners joined by position), and a shape of kFarWhole triangles
    // or fewer stays as it is. The shapes are found in both tiers: what the
    // simplifier leaves nothing of is judged by them below.
    std::vector<uint32_t> shape, count;
    {
        // The range's vertices, each once and in index order (a mark per
        // vertex of the window rather than a sort of every index).
        std::vector<uint8_t> used(v1 - v0, 0);
        for (size_t i = 0; i < idxN; i++) used[src[i] - v0] = 1;
        // Sorted by position with each vertex's position beside its index,
        // so the sort compares in place rather than reaching into m.verts.
        // The same comparisons on the same sequence: the same order.
        struct Keyed { float px, py, pz; uint32_t v; };
        std::vector<Keyed> keyed;
        for (uint32_t v = v0; v < v1; v++) {
            if (used[v - v0]) keyed.push_back({ m.verts[v].px, m.verts[v].py, m.verts[v].pz, v });
        }
        std::sort(keyed.begin(), keyed.end(), [](const Keyed& p, const Keyed& q) {
            return p.px != q.px ? p.px < q.px : p.py != q.py ? p.py < q.py : p.pz < q.pz;
        });
        std::vector<uint32_t> order(keyed.size());
        for (size_t k = 0; k < keyed.size(); k++) order[k] = keyed[k].v;
        const auto before = [&](uint32_t a, uint32_t b) {
            const Vertex& p = m.verts[a];
            const Vertex& q = m.verts[b];
            return p.px != q.px ? p.px < q.px : p.py != q.py ? p.py < q.py : p.pz < q.pz;
        };
        shape.resize(m.verts.size());
        for (const uint32_t v : order) shape[v] = v;
        const auto root = [&](uint32_t v) {
            while (shape[v] != v) v = shape[v] = shape[shape[v]];
            return v;
        };
        for (size_t k = 1; k < order.size(); k++) {
            if (!before(order[k - 1], order[k])) shape[root(order[k])] = root(order[k - 1]);
        }
        for (size_t i = 0; i < idxN; i += 3) {
            shape[root(src[i + 1])] = root(src[i]);
            shape[root(src[i + 2])] = root(src[i]);
        }
        count.assign(m.verts.size(), 0);
        for (size_t i = 0; i < idxN; i += 3) count[root(src[i])]++;
        for (const uint32_t v : order) shape[v] = root(v);
    }
    std::vector<uint32_t> keep, pool;
    for (size_t i = 0; i < idxN; i += 3) {
        const uint32_t a = src[i], b = src[i + 1], c = src[i + 2];
        const bool held = big(i) || ((faced[a] || faced[b] || faced[c])
                && (shade(a, b) || shade(b, c) || shade(c, a)))
                || (keepShades && count[shape[a]] <= kFarWhole);
        (held ? keep : pool).insert(held ? keep.end() : pool.end(), src + i, src + i + 3);
    }
    std::vector<uint32_t> dst(pool.size());
    float err = 0;
    if (!pool.empty()) {
        for (uint32_t& k : pool) k -= v0;
        const float* at = &m.verts[v0].px;
        size_t stride = sizeof(Vertex);
        std::vector<float3> apart;
        if (keepShades) {
            // Eight steps a channel, each a fifth of a millimetre: apart to the
            // simplifier's bitwise join, nothing to its error.
            constexpr float kApart = 2e-4f;
            apart.resize(v1 - v0);
            for (uint32_t i = v0; i < v1; i++) {
                const Vertex& v = m.verts[i];
                apart[i - v0] = float3{ v.px + (float) (v.abgr >> 5 & 7) * kApart,
                        v.py + (float) (v.abgr >> 13 & 7) * kApart,
                        v.pz + (float) (v.abgr >> 21 & 7) * kApart };
            }
            at = &apart[0].x;
            stride = sizeof(float3);
        }
        dst.resize(meshopt_simplify(dst.data(), pool.data(), pool.size(), at,
                v1 - v0, stride, 0, kFarTol / scale,
                lockBorder || keepShades || !keep.empty() ? meshopt_SimplifyLockBorder : 0, &err));
        for (uint32_t& k : dst) k += v0;
        // NOTHING BIG IS SIMPLIFIED AWAY (both tiers). Lite does not keep
        // the small shapes whole, and a shape thinner than the tolerance (a
        // lift's cable, a palm's fronds, a flag) folded to no triangles at
        // all, which the simplifier counts as no error: pylons with no
        // cable, trunks with no crown, until the near form came back. So a
        // shape the simplifier left nothing of is simplified again on its
        // own, to a quarter of its triangles and no further, if it is longer
        // than lite's own small thing is at the swap (kCutPx pixels where
        // kFarTol covers kLodPx); a shorter one stays out, and whole ones
        // would hand back most of what a far form saves the box.
        const float small = kFarTol * kCutPx / kLodPx / scale;
        std::vector<bool> left(m.verts.size(), false);
        for (const uint32_t k : dst) left[shape[k]] = true;
        for (const uint32_t k : keep) left[shape[k]] = true;
        std::vector<float3> lo(m.verts.size(), float3{ 1e30f }), hi(m.verts.size(), float3{ -1e30f });
        for (const uint32_t k : pool) {
            const Vertex& v = m.verts[k + v0];
            const float3 p{ v.px, v.py, v.pz };
            lo[shape[k + v0]] = min(lo[shape[k + v0]], p);
            hi[shape[k + v0]] = max(hi[shape[k + v0]], p);
        }
        std::vector<std::pair<uint32_t, uint32_t>> gone;   // (shape, its triangle in the pool)
        for (size_t i = 0; i < pool.size(); i += 3) {
            const uint32_t sh = shape[pool[i] + v0];
            const float3 box = hi[sh] - lo[sh];
            if (!left[sh] && std::max(box.x, std::max(box.y, box.z)) > small) gone.push_back({ sh, (uint32_t) i });
        }
        std::sort(gone.begin(), gone.end());
        std::vector<uint32_t> one, less;
        for (size_t a = 0, b = 0; a < gone.size(); a = b) {
            one.clear();
            for (; b < gone.size() && gone[b].first == gone[a].first; b++) {
                one.insert(one.end(), pool.begin() + gone[b].second, pool.begin() + gone[b].second + 3);
            }
            less.resize(one.size());
            float e = 0;
            less.resize(meshopt_simplify(less.data(), one.data(), one.size(), at, v1 - v0, stride,
                    std::max<size_t>(12, one.size() / 12 * 3), kFarTol / scale, 0, &e));
            if (less.empty()) less = one;
            err = std::max(err, e);
            for (const uint32_t k : less) dst.push_back(k + v0);
        }
    }
    dst.insert(dst.end(), keep.begin(), keep.end());
    if (dst.empty() || dst.size() * 5 > idxN * 4) return r;
    r.farOff = (uint32_t) m.idx.size();
    r.farCnt = (uint32_t) dst.size();
    r.err = err * scale;
    m.idx.insert(m.idx.end(), dst.begin(), dst.end());
    return r;
}

// A SKINNED range's far form, a bone at a time: each part simplified on its
// own vertices, as it was when each part was a draw of its own. Shown the
// lot, the simplifier joins corners by POSITION, and parts may stand on one
// another at rest (a run's marbles are built on one pivot), which left the
// whole skin without a far form. A part that saves too little keeps its near
// triangles in the far range; the range keeps a far form on farForm's terms.
TtpRenderer::LodRange TtpRenderer::farFormByBone(Mesh& m, size_t idx0, size_t idxN, bool keepShades) {
    LodRange r;
    const uint32_t start = (uint32_t) m.idx.size();
    float err = 0;
    std::vector<uint32_t> near;
    for (size_t a = idx0; a < idx0 + idxN;) {
        const uint16_t bone = m.bones[m.idx[a]].idx[0];
        uint32_t lo = UINT32_MAX, hi = 0;
        size_t b = a;
        for (; b < idx0 + idxN && m.bones[m.idx[b]].idx[0] == bone; b += 3) {
            for (size_t k = b; k < b + 3; k++) {
                lo = std::min(lo, m.idx[k]);
                hi = std::max(hi, m.idx[k]);
            }
        }
        const float scale = meshopt_simplifyScale(&m.verts[lo].px, hi - lo + 1, sizeof(Vertex));
        const LodRange part = farForm(m, a, b - a, scale, false, keepShades, lo, hi + 1);
        if (part.farCnt) {
            err = std::max(err, part.err);
        } else {
            near.assign(m.idx.begin() + (std::ptrdiff_t) a, m.idx.begin() + (std::ptrdiff_t) b);
            m.idx.insert(m.idx.end(), near.begin(), near.end());
        }
        a = b;
    }
    const size_t cnt = m.idx.size() - start;
    if (!cnt || cnt * 5 > idxN * 4) {
        m.idx.resize(start);
        return r;
    }
    r.farOff = start;
    r.farCnt = (uint32_t) cnt;
    r.err = err;
    return r;
}

// A kit prim with its bitwise-equal vertices (position, normal, uv) made one,
// for a merged draw: weldExact's recipe, unindexed so meshopt numbers the
// unique vertices in order of first appearance and each keeps its first slot.
// The triangle order is the UNWELDED draw's: the vertex-reuse reorder runs
// over the corners as the kit split them and the weld renumbers them after,
// so what changes is which vertex a corner names, never which of two
// coplanar triangles a depth tie goes to.
ttp::rt::GlbMeshPrim TtpRenderer::weldPrimExact(const ttp::rt::GlbMeshPrim& p, bool reorder) {
    struct Packed { float pos[3], normal[3], uv[2]; };
    static_assert(sizeof(Packed) == 32, "no padding to zero");
    const size_t nv = p.pos.size() / 3;
    const bool hasUv = p.uv.size() == nv * 2;
    std::vector<Packed> packed(nv);
    for (size_t i = 0; i < nv; i++) {
        std::memcpy(packed[i].pos, &p.pos[i * 3], 12);
        std::memcpy(packed[i].normal, &p.normal[i * 3], 12);
        if (hasUv) std::memcpy(packed[i].uv, &p.uv[i * 2], 8);
        else packed[i].uv[0] = packed[i].uv[1] = 0.0f;
    }
    std::vector<uint32_t> remap(nv);
    meshopt_generateVertexRemap(remap.data(), nullptr, nv, packed.data(), nv, sizeof(Packed));
    ttp::rt::GlbMeshPrim w;
    for (size_t i = 0; i < nv; i++) {
        if (remap[i] != w.pos.size() / 3) continue;   // not its first appearance
        w.pos.insert(w.pos.end(), &p.pos[i * 3], &p.pos[i * 3] + 3);
        w.normal.insert(w.normal.end(), &p.normal[i * 3], &p.normal[i * 3] + 3);
        if (hasUv) w.uv.insert(w.uv.end(), &p.uv[i * 2], &p.uv[i * 2] + 2);
    }
    w.idx = p.idx;
    if (reorder) reorderForVertexReuse(w.idx.data(), w.idx.size());
    for (uint32_t& k : w.idx) k = remap[k];
    return w;
}

void TtpRenderer::weldExact(Mesh& m) {
    // The key is every attribute the vertex carries to the GPU, bit for bit —
    // its position and colour, and a skinned mesh's bone; buildMesh only welds
    // a mesh that has nothing else. A folded sheet's normals are spent and
    // must not split it. meshopt
    // numbers the unique vertices in order of first appearance, which keeps
    // each one's first slot; the order it is handed is the vertices' own,
    // padded to whole triangles (its precondition) with the last one again.
    const size_t nv = m.verts.size();
    std::vector<uint32_t> order(nv + (3 - nv % 3) % 3, (uint32_t) nv - 1);
    for (size_t i = 0; i < nv; i++) order[i] = (uint32_t) i;
    std::vector<uint32_t> remap(nv);
    const meshopt_Stream streams[] = { { m.verts.data(), sizeof(Vertex), sizeof(Vertex) },
                                       { m.bones.data(), sizeof(Mesh::Bone), sizeof(Mesh::Bone) } };
    const size_t unique = meshopt_generateVertexRemapMulti(remap.data(), order.data(),
            order.size(), nv, streams, m.bones.size() == nv ? 2 : 1);
    std::vector<uint32_t> keep;
    keep.reserve(unique);
    for (size_t i = 0; i < nv; i++) {
        if (remap[i] == keep.size()) keep.push_back((uint32_t) i);
    }
    if (keep.size() == nv) return;
    for (uint32_t& k : m.idx) k = remap[k];
    const auto compact = [&](auto& a) {
        if (a.size() != nv) return;
        for (size_t i = 0; i < keep.size(); i++) a[i] = a[keep[i]];
        a.erase(a.begin() + (std::ptrdiff_t) keep.size(), a.end());
    };
    compact(m.verts);
    compact(m.normals);
    compact(m.bones);
}

VertexBuffer* TtpRenderer::buildVertexBuffer(uint32_t vertexCount, const Mesh::Layout& l) {
    VertexBuffer::Builder vbb;
    vbb.vertexCount(vertexCount)
            .bufferCount((uint8_t)
                    (1 + (l.lit ? 1 : 0) + (l.uv ? 1 : 0) + (l.baked ? 2 : 0) + (l.skin ? 1 : 0)))
            .attribute(VertexAttribute::POSITION, 0,
                    VertexBuffer::AttributeType::FLOAT3, 0, sizeof(Vertex))
            .attribute(VertexAttribute::COLOR, 0,
                    VertexBuffer::AttributeType::UBYTE4, 12, sizeof(Vertex))
            .normalized(VertexAttribute::COLOR);
    if (l.uv) {
        vbb.attribute(VertexAttribute::UV0, l.uvSlot(),
                VertexBuffer::AttributeType::FLOAT2, 0, sizeof(math::float2));
    }
    if (l.lit) {
        // Lit shading needs the TANGENTS frame; buildMesh derives qtangents
        // from the builder-supplied normals (arbitrary tangent — no normal maps).
        vbb.attribute(VertexAttribute::TANGENTS, 1,
                VertexBuffer::AttributeType::FLOAT4, 0, sizeof(math::quatf));
    }
    if (l.baked) {
        vbb.attribute(VertexAttribute::CUSTOM0, l.customSlot(),
                VertexBuffer::AttributeType::HALF4, 0, sizeof(math::half4));
        vbb.attribute(VertexAttribute::CUSTOM1, (uint8_t) (l.customSlot() + 1),
                VertexBuffer::AttributeType::HALF4, 0, sizeof(math::half4));
    }
    if (l.skin) {
        vbb.attribute(VertexAttribute::BONE_INDICES, l.skinSlot(),
                VertexBuffer::AttributeType::USHORT4, 0, sizeof(Mesh::Bone));
        vbb.attribute(VertexAttribute::BONE_WEIGHTS, l.skinSlot(),
                VertexBuffer::AttributeType::UBYTE4, offsetof(Mesh::Bone, w), sizeof(Mesh::Bone))
                .normalized(VertexAttribute::BONE_WEIGHTS);
    }
    return vbb.build(*mEngine);
}

void TtpRenderer::tileMajor(Mesh& m, float tile, uint32_t minTris) {
    m.trimToView = true;
    m.tileStarts.clear();
    const size_t triCount = m.idx.size() / 3;
    if (triCount < 2 * minTris) return;   // one renderable is the right answer
    // Tile key per triangle: row-major over the tile grid, so the sort walks
    // tiles in rows and a merged run of small tiles is a short strip of one
    // row rather than a scatter.
    std::vector<std::pair<int64_t, uint32_t>> keyed(triCount);
    float x0 = 1e30f, z0 = 1e30f;
    for (const Vertex& v : m.verts) { x0 = std::min(x0, v.px); z0 = std::min(z0, v.pz); }
    for (size_t t = 0; t < triCount; t++) {
        const Vertex& a = m.verts[m.idx[t * 3]];
        const Vertex& b = m.verts[m.idx[t * 3 + 1]];
        const Vertex& c = m.verts[m.idx[t * 3 + 2]];
        const float cx = (a.px + b.px + c.px) / 3 - x0, cz = (a.pz + b.pz + c.pz) / 3 - z0;
        const int64_t tx = (int64_t) (cx / tile), tz = (int64_t) (cz / tile);
        keyed[t] = { tz * 65536 + tx, (uint32_t) t };
    }
    std::stable_sort(keyed.begin(), keyed.end(),
            [](const auto& p, const auto& q) { return p.first < q.first; });
    std::vector<uint32_t> idx(m.idx.size());
    for (size_t t = 0; t < triCount; t++) {
        for (int k = 0; k < 3; k++) idx[t * 3 + k] = m.idx[(size_t) keyed[t].second * 3 + k];
    }
    m.idx.swap(idx);
    // Ranges: the open range keeps absorbing tiles until it holds minTris,
    // and only then does the next tile change open a new one — small tiles
    // merge forward into the next.
    uint32_t openTris = 0;
    for (size_t t = 0; t < triCount; t++) {
        const bool newTile = t == 0 || keyed[t].first != keyed[t - 1].first;
        if (t == 0 || (newTile && openTris >= minTris)) {
            m.tileStarts.push_back((uint32_t) t);
            openTris = 0;
        }
        openTris++;
    }
}

// Called from releaseScene() and the car-slot rebuild paths, with no flush
// anywhere — the BufferDescriptors carry no release callback, so the CPU
// copies are BURIED rather than dropped (buryMeshBuffers / MeshGrave has the
// argument). Clearing them is not optional: every builder push_backs, so a
// mesh rebuilt over stale vectors comes out with its previous contents still
// in it (doubled geometry AND a leak, ~14 MB a race).
void TtpRenderer::destroyMesh(Mesh& m) {
    for (utils::Entity e : m.chunks) {
        mScene->remove(e);
        mEngine->destroy(e);
        utils::EntityManager::get().destroy(e);
    }
    m.chunks.clear();
    if (!m.entity.isNull()) {
        mScene->remove(m.entity);
        mEngine->destroy(m.entity);
        utils::EntityManager::get().destroy(m.entity);
        m.entity = {};
    }
    if (m.vb) {
        std::erase_if(mLods, [&](const LodRange& r) { return r.vb == m.vb; });
        mEngine->destroy(m.vb);
        m.vb = nullptr;
    }
    if (m.ib) { mEngine->destroy(m.ib); m.ib = nullptr; }
    m.inScene = false;
    // The CPU copies are BURIED, not dropped — the driver may still be reading
    // them. See MeshGrave for the whole argument.
    buryMeshBuffers(m);
    m.layout = {};
    m.local = {};
}

void TtpRenderer::buryMeshBuffers(Mesh& m) {
    // An empty mesh buries nothing: most of what releaseScene walks was never
    // built for this scene, and a grave per never-used slot would age a hundred
    // empty vectors every frame.
    if (m.verts.empty() && m.idx.empty() && m.normals.empty()
            && m.quats.empty() && m.uvs.empty() && m.custom0.empty() && m.custom1.empty()
            && m.bones.empty()) {
        return;
    }
    MeshGrave g;
    g.verts = std::move(m.verts);
    g.idx = std::move(m.idx);
    g.normals = std::move(m.normals);
    g.quats = std::move(m.quats);
    g.uvs = std::move(m.uvs);
    g.custom0 = std::move(m.custom0);
    g.custom1 = std::move(m.custom1);
    g.bones = std::move(m.bones);
    g.grace = kGraveGraceFrames;
    mGraves.push_back(std::move(g));
    // A moved-from vector is valid but unspecified; these are re-used by the
    // next build, so they are put back to a known empty rather than trusted.
    m.verts = {}; m.idx = {}; m.normals = {};
    m.quats = {}; m.uvs = {}; m.custom0 = {}; m.custom1 = {}; m.tileStarts = {};
    m.bones = {}; m.boneCount = 0;
}

void TtpRenderer::ageGraves() {
    if (mGraves.empty()) return;
    for (MeshGrave& g : mGraves) {
        if (g.grace) g.grace--;
    }
    mGraves.erase(std::remove_if(mGraves.begin(), mGraves.end(),
            [](const MeshGrave& g) { return g.grace == 0; }), mGraves.end());
}

void TtpRenderer::drainGravesBlocking() {
    if (mGraves.empty()) return;
    // The one place the old fence still belongs: nobody is going to present the
    // frames these graves are waiting for, so waiting is the only way to know
    // the driver is done with them. Called on engine teardown, where a stall
    // costs nothing anyone can see.
    if (mEngine) mEngine->flushAndWait();
    mGraves.clear();
}

// The roster half of TrackBin, copied off the slots the shell handed over.
//
// This used to be a byte parser over "track.bin" — a version word, three
// parallel arrays and four length checks, mirrored by a writer in JS. The
// liveries arrive as plain structs now (libttp-runtime's parseRoster does the
// colour arithmetic once), so what is left is a copy.
void TtpRenderer::applyRoster(TrackBin& out, const std::vector<TtpRosterCar>& roster) {
    const size_t n = roster.size();
    out.carColors.resize(n);
    out.carModels.resize(n);
    out.carPaints.resize(n);
    out.carSkins.resize(n);
    for (size_t i = 0; i < n; i++) {
        out.carColors[i] = roster[i].colorABGR;
        out.carModels[i] = roster[i].carIndex;
        out.carPaints[i] = roster[i].paint;
        out.carSkins[i] = roster[i].skin;
    }
}

// The biome half of TrackBin, taken straight off the resolved theme.
//
// This used to arrive in track.bin, authored in the browser: ~120 colours and
// intensities per biome serialized into a flat tag/value block that a JS writer
// and this reader had to keep in lockstep by hand. The palette is C++ data now
// (libttp-runtime/ttp/theme.h), already resolved — the ambient kind's motion
// preset, the cloud/bird/plane defaults and the per-track ambient patch are all
// folded in — so this is a copy, not a decode, and there is no defaulting left
// to disagree about.
//
// The field names are kept verbatim from the payload they replace, so every
// reader downstream (buildRoadMesh, buildScenery, the sky dome, the fog bands)
// is untouched by the move.
void TtpRenderer::applyTheme(TrackBin& out, const ttp::rt::Theme& th) const {
    out.carShadowOpacity = th.carShadowOpacity > 0.0f ? th.carShadowOpacity : mShadowTune.ao;
    out.pal[0] = th.road.asphalt; out.pal[1] = th.road.line; out.pal[2] = th.road.dash;
    out.pal[3] = th.road.kerbA;   out.pal[4] = th.road.kerbB;
    out.pal[5] = th.road.skirt;   out.pal[6] = th.road.shoulder;
    out.pal[7] = th.road.sand;
    out.sandRut = th.road.rut;
    out.sandDust = th.road.sandDust;
    out.sandRutInk = th.road.rutInk;
    out.sandStep = th.road.sandStep;
    out.sandSink = th.road.sandSink;
    out.sandEdge = th.road.sandEdge;
    out.sandSlope = th.road.sandSlope;
    for (int k = 0; k < ttp::rt::kRoadDustMuls; k++) out.dustMul[k] = th.road.dust[k];
    out.kerbW = th.road.kerbW;
    out.kerbH = th.road.kerbH;
    out.kerbHighlights = th.road.kerbHighlights;
    out.kerbBank = th.road.kerbBank;
    out.kerbSlush = th.road.kerbSlush;
    out.edgeLines = th.road.edgeLines;

    out.sky[0] = th.sky[0]; out.sky[1] = th.sky[1]; out.sky[2] = th.sky[2];
    out.horizonGlow = th.horizonGlow;
    out.skyCurve = th.skyCurve;
    out.fog = th.fog;
    out.hillShape = th.hillShape;
    out.hillColors = th.hills;

    // Scenery models are named in the theme and indexed here: the index IS the
    // scenery<i>.glb slot the shell provided them in (ttp_theme_scenery_models
    // hands out the same list, in the same order).
    const ttp::rt::ScenerySpec& sc = th.scenery;
    const auto modelIndex = [&](const std::string& m) -> uint32_t {
        for (size_t i = 0; i < sc.models.size(); i++) if (sc.models[i] == m) return (uint32_t) i;
        return 0;
    };
    out.scDensity = sc.density;
    out.scMixTree = sc.mixTree;
    out.scMixBush = sc.mixBush;
    out.scTrees.clear();
    for (const ttp::rt::TreeSpec& t : sc.trees) {
        out.scTrees.push_back({ modelIndex(t.model), t.w, t.s0, t.s1 });
    }
    out.scHasBush = sc.hasBush;
    if (sc.hasBush) {
        out.scBush = { modelIndex(sc.bush.model), sc.bush.s0, sc.bush.s1, sc.bush.sink };
    }
    out.scRocks = sc.rocks;
    out.scRockS[0] = sc.rockS[0];
    out.scRockS[1] = sc.rockS[1];
    out.scRockBlocks = sc.rockBlocks;
    out.scModelCount = (uint32_t) sc.models.size();
    out.clDensity = sc.clutterDensity;
    out.clRuns = sc.clutterRuns;
    out.clKinds.clear();
    for (const ttp::rt::ClutterSpec& c : sc.clutter) out.clKinds.push_back({ c.kind, c.w, c.tints });

    // Props ride the same slot contract (ttp_theme_prop_models / prop<i>.glb).
    out.prModelCount = (uint32_t) th.props.models.size();
    out.prDensity = th.props.scatterDensity;
    out.prScatter.clear();
    for (const ttp::rt::PropStamp& p : th.props.scatter) {
        out.prScatter.push_back({ p.slot, p.w, p.s0, p.s1, p.face, p.verge });
    }

    out.lmKinds = th.landmarks;
    out.setModels = th.set.models;
    out.setPieces.clear();
    for (const ttp::rt::SetPiece& p : th.set.pieces) {
        out.setPieces.push_back({ p.slot, p.u, p.lat, p.yaw, p.y, p.scale });
    }
    out.land = th.land;
    out.structureCol = th.structure;
    out.structureStack = th.structureStack;
    out.pier = th.pier;

    out.groundKind = th.groundKind;
    out.groundBase = th.groundBase;
    out.fogTune = th.fogTune;
    out.keyCol = th.key.color;
    out.keyIntensity = th.key.intensity;
    out.hemiSky = th.hemi.sky;
    out.hemiGround = th.hemi.ground;
    out.hemiIntensity = th.hemi.intensity;
    out.cloudCount = th.clouds.count;
    out.cloudOpacity = th.clouds.opacity;
    out.cloudScale = th.clouds.scale;
    out.cloudAspect = th.clouds.aspect;
    out.cloudTint = th.clouds.tint;
    out.gateCol = th.gate;
    out.gantryPylon = th.gantry.pylon;
    out.gantryFinial = th.gantry.finial;
    out.gantryHasRings = th.gantry.hasRings;
    out.gantryRings = th.gantry.rings;
    out.boostCol = th.boost;
    out.hasWater = th.hasWater;
    if (th.hasWater) {
        out.waterFoam = th.water.foam;
        out.waterShallow = th.water.shallow;
        out.waterDeep = th.water.deep;
        out.waterWet = th.water.wet;
        out.shoreSeed = th.water.shoreSeed;
    }
    out.hazeCount = th.haze.count;
    out.hazeOpacity = th.haze.opacity;
    out.hazeTint = th.haze.tint;
    out.hazeScale = th.haze.scale;
    out.ambKind = th.ambient.kind;
    out.ambCount = th.ambient.count;
    out.ambSize = th.ambient.size;
    out.ambOpacity = th.ambient.opacity;
    out.ambTint = th.ambient.tint;
    out.ambFall = th.ambient.fall;
    out.ambWind = th.ambient.wind;
    out.ambBob = th.ambient.bob;
    out.ambBand = th.ambient.band;
    out.life = th.life;
    out.setNear.assign(th.set.models.size(), false);
    for (size_t i = 0; i < th.set.models.size(); i++) {
        out.setNear[i] = !th.life.near.empty() && th.set.models[i].find(th.life.near) != std::string::npos;
    }
    out.birdCount = th.birds.count;
    out.birdTint = th.birds.tint;
    out.birdSize = th.birds.size;
    out.birdY = th.birds.y;
    out.birdRc = th.birds.rc;
    out.birdRb = th.birds.rb;
    out.birdSpeed = th.birds.speed;
    out.birdFlap = th.birds.flap;
    out.birdFlapHz = th.birds.flapHz;
    out.birdDys = th.birds.dys;
    out.kiteCount = th.kites.count;
    out.kiteSize = th.kites.size;
    out.kiteY = th.kites.y;
    out.kiteTints = th.kites.tints;
    out.hasPlane = th.hasPlane;
    if (th.hasPlane) {
        out.planeTint = th.plane.tint;
        out.planeSize = th.plane.size;
        out.planeY = th.plane.y;
        out.planeA0 = th.plane.a0;
        out.planeRc = th.plane.rc;
        out.planeRb = th.plane.rb;
        out.planeSpeed = th.plane.speed;
        out.planeBank = th.plane.bank;
    }
    out.balloonPanels = th.balloon.panels;
    out.balloonY = th.balloon.y;
    out.balloonSize = th.balloon.size;
    out.hasIce = th.hasIce;
    if (th.hasIce) { out.iceSheet = th.ice.sheet; out.iceFrost = th.ice.frost; }
    out.slick = th.slick;

    out.modelTints.clear();
    for (const std::vector<ttp::rt::MatTint>& model : th.modelTints) {
        std::vector<TrackBin::MatTint> pairs;
        for (const ttp::rt::MatTint& t : model) pairs.push_back({ t.name, t.rgb });
        out.modelTints.push_back(std::move(pairs));
    }
}

// How far past its top a berm ring's slope lands on the ground. The slope is a
// sand pile's, so a jump's ramp sits on a hill rather than a ridge. Where
// another strand of road passes close by, the flare stops short of burying it,
// but never goes steeper than base + 0.8 h, which the builder's own clearance
// (trackbuilder.cc, the hills' REACH) already keeps off every road.
static float bermFlare(const ttp::HillRing& r, const ttp::RaceTrack& geo) {
    const float base = kBermBase;
    const float gy = (float) geo.groundY;
    const float top = (float) std::max(r.topL, r.topR), h = top - gy;
    if (h <= 0) return base;
    const float cx = (float) r.cx, cz = (float) r.cz, lx = (float) r.lx, lz = (float) r.lz;
    const float halfW = (float) r.halfW;
    const float steep = base + 0.8f * h;
    float flare = base + kBermRun * h;
    // The ring's slopes run along its lateral axis, so only road crossing that
    // cross-section can be buried. Road overlapping the ring's own deck (d <= 0)
    // is the hill's own road: the builder never raises a hill over another one.
    // The slope's height at x past halfW is top - h * x / flare, so a road at
    // height y, d past halfW, stays clear while d >= flare * q, q the share of
    // the drop the slope must make before it is below that road.
    const float margin = 0.05f;
    for (const ttp::OutSample& sm : geo.samples) {
        const float y = (float) sm.pos.y - margin;
        if (y >= top) continue;
        const float dx = (float) sm.pos.x - cx, dz = (float) sm.pos.z - cz;
        const float half = (float) sm.width / 2;
        if (std::fabs(dx * lz - dz * lx) > half + 1.0f) continue;
        const float d = std::fabs(dx * lx + dz * lz) - half - halfW;
        if (d <= 0) continue;
        const float q = 1.0f - std::max(0.0f, y - gy) / h;
        flare = std::min(flare, d / q);
    }
    return std::max(steep, flare);
}

// The geometry half of TrackBin, taken straight off the built track.
//
// This used to arrive in track.bin, serialized by a SECOND implementation of the
// track builder that ran in JS on every race. There is one builder now, it runs
// here, and the object below is the same ttp::RaceTrack the sim is racing on —
// so the road the player drives and the road they see cannot disagree.
//
// Everything narrows double -> float: the renderer's whole vertex path is float,
// and the sim's doubles never come back the other way.
void TtpRenderer::fillGeometry(TrackBin& out, const ttp::RaceTrack& geo) {
    out.roadWidth = (float) geo.roadWidth;
    out.sand = (float) geo.sand;
    out.groundY = (float) geo.groundY;
    out.length = (float) geo.length;
    out.closed = geo.closed;

    out.samples.resize(geo.samples.size());
    for (size_t i = 0; i < geo.samples.size(); i++) {
        const ttp::OutSample& s = geo.samples[i];
        TrackBin::Sample& d = out.samples[i];
        d.pos = { (float) s.pos.x, (float) s.pos.y, (float) s.pos.z };
        d.lat = { (float) s.lateral.x, (float) s.lateral.y, (float) s.lateral.z };
        d.up = { (float) s.up.x, (float) s.up.y, (float) s.up.z };
        d.width = (float) s.width;
        d.sandL = (float) s.sandL;
        d.sandR = (float) s.sandR;
        d.s = (float) s.s;
    }

    out.boxes.clear();
    for (const ttp::Box& b : geo.boxes) out.boxes.push_back({ (float) b.s, (float) b.lat });

    out.pads.clear();
    out.zones.clear();
    for (const ttp::Pad& p : geo.pads) {
        if (p.strip) {
            out.pads.push_back({ 1u, (float) p.s, (float) p.lat,
                                 (float) p.halfLen, (float) p.halfWidth });
            // Bare-asphalt blanking around a launch strip: the road's dashes and
            // edge lines stop short of it, with a small margin so the paint does
            // not graze the chevrons.
            out.zones.push_back({ (float) p.s, (float) (p.halfLen + kStripMargin) });
        } else {
            out.pads.push_back({ 0u, (float) p.s, (float) p.lat, (float) p.radius, 0.0f });
        }
    }

    out.oils.clear();
    for (const ttp::Hazard& h : geo.hazards) {
        // Cone count is fixed: no shipped track authors one, and the codegen
        // (gen-track-defs-header.mjs) refuses a furniture entry that carries
        // `cones` rather than silently dropping it.
        out.oils.push_back({ (float) h.s, (float) h.lat, (float) h.radius, kOilCones });
    }

    // Ghost poles are collision proxies for supports that are already drawn
    // elsewhere (bridge pillars, loop shafts) — meshing them would double them up.
    out.poles.clear();
    for (const ttp::Pole& p : geo.poles) {
        if (p.ghost) continue;
        out.poles.push_back({ (float) p.s, (float) p.lat, (float) p.radius });
    }

    out.kickers.clear();
    for (const ttp::Kicker& k : geo.kickers) out.kickers.push_back((float) k.s);

    out.pillars.clear();
    for (const ttp::Pillar& p : geo.pillars) {
        out.pillars.push_back({ (float) p.x, (float) p.z, (float) p.baseY,
                                (float) p.topY, (float) p.radius });
    }

    out.supportPosts.clear();
    for (const ttp::SupportPost& p : geo.supportPosts) {
        out.supportPosts.push_back({ (float) p.x, (float) p.z, (float) p.radius,
                { (float) p.contactPos.x, (float) p.contactPos.y, (float) p.contactPos.z },
                { (float) p.contactUp.x, (float) p.contactUp.y, (float) p.contactUp.z } });
    }

    out.berms.clear();
    out.berms.reserve(geo.hills.size());
    for (const std::vector<ttp::HillRing>& run : geo.hills) {
        std::vector<TrackBin::BermRing> rings;
        rings.reserve(run.size());
        // Each ring is cut at a sample, consecutive along the lap.
        size_t at = 0;
        for (const ttp::HillRing& r : run) {
            TrackBin::BermRing b{ (float) r.cx, (float) r.cz, (float) r.lx, (float) r.lz,
                                  (float) r.halfW, (float) r.topL, (float) r.topR, bermFlare(r, geo) };
            const size_t n = geo.samples.size();
            const auto same = [&](size_t i) {
                return geo.samples[i].pos.x == r.cx && geo.samples[i].pos.z == r.cz;
            };
            if (n && !same(at % n)) {
                for (size_t i = 0; i < n; i++) if (same(i)) { at = i; break; }
            }
            if (n) {
                const ttp::OutSample& sm = geo.samples[at % n];
                b.deck = { (float) sm.pos.x, (float) sm.pos.y, (float) sm.pos.z };
                b.deckLat = { (float) sm.lateral.x, (float) sm.lateral.y, (float) sm.lateral.z };
                b.s = (float) sm.s;
                b.width = (float) sm.width;
                at = (at + 1) % n;
            }
            rings.push_back(b);
        }
        out.berms.push_back(std::move(rings));
    }

    // The scatter streams' seeds. These are a function of the GEOMETRY — the
    // built length, rounded to the centimetre and spelled as a decimal string,
    // hashed three ways — so they are derived here rather than sent. Reproducing
    // the JS exactly matters: a different seed reshuffles every tree, landmark
    // and clutter piece on every track.
    //
    // NOTE the string is length ALONE. The JS read `track.id || track.name`
    // first, but buildTrack's output object carried neither, so that prefix was
    // always empty and the shipped scatter has only ever depended on length.
    {
        const double rounded = std::floor(geo.length * 100.0 + 0.5); // JS Math.round
        char digits[32];
        std::snprintf(digits, sizeof digits, "%.0f", rounded);
        uint32_t s1 = 2166136261u, s2 = 5381u, s3 = 51966u; // scatter, clutter, landmarks
        for (const char* c = digits; *c; ++c) {
            const uint32_t ch = (uint32_t) (unsigned char) *c;
            s1 = (s1 ^ ch) * 16777619u;
            s2 = (s2 ^ ch) * 16777619u;
            s3 = (s3 ^ ch) * 16777619u;
        }
        out.scSeed1 = s1;
        out.scSeed2 = s2;
        out.lmSeed = s3;
    }
}

// Unit UV-sphere (widthSegments × heightSegments, THREE.SphereGeometry layout):
// the hill domes and the burst ball. Appends transformed verts with a
// per-vertex colour callback into a Mesh. Like primSphereBand, a pole row
// keeps one triangle per quad: the other covers nothing.
void TtpRenderer::appendSphere(Mesh& mesh, int wseg, int hseg,
        const std::function<float3(const float3&)>& transform,
        const std::function<uint32_t(const float3&)>& colorAt, bool lit) {
    auto& verts = mesh.verts;
    auto& idx = mesh.idx;
    const uint32_t base = (uint32_t) verts.size();
    for (int iy = 0; iy <= hseg; iy++) {
        const float v = (float) iy / hseg;
        const float phi = v * (float) M_PI;
        for (int ix = 0; ix <= wseg; ix++) {
            const float u = (float) ix / wseg;
            const float theta = u * 2.0f * (float) M_PI;
            const float3 p = { -std::cos(theta) * std::sin(phi), std::cos(phi),
                               std::sin(theta) * std::sin(phi) };
            const float3 w = transform(p);
            verts.push_back({ w.x, w.y, w.z, colorAt(p) });
            if (lit) mesh.normals.push_back(p); // unit-sphere dir ≈ good enough
        }
    }
    const int stride = wseg + 1;
    for (int iy = 0; iy < hseg; iy++) {
        for (int ix = 0; ix < wseg; ix++) {
            const uint32_t a = base + iy * stride + ix;
            const uint32_t b = a + stride;
            if (iy != 0) idx.insert(idx.end(), { a, b, a + 1 });
            if (iy != hseg - 1) idx.insert(idx.end(), { a + 1, b, b + 1 });
        }
    }
}

// ttp_shade.inc's two SMOOTH terms on the CPU, the one spelling both bakes
// below fold: (ambient.rgb, NoL). The ambient is ttpMatteAmbient (sh2/sh3 are
// zero — the hemisphere has no horizontal band), pre-exposed exactly as the
// shader's iblLuminance is.
float4 TtpRenderer::matteTerms(const float3& n) const {
    const float NoL = std::min(1.0f, std::max(0.0f, dot(n, kToSun)));
    return float4{ max(mBakeRig.sh0 + mBakeRig.sh1 * n.y, float3{ 0.0f }) * mBakeRig.hemiPre,
                   NoL };
}

float3 TtpRenderer::bakedMatteLight(const float3& n) const {
    const float4 t = matteTerms(n);
    return t.xyz + mBakeRig.sunPre * t.w;
}

// The SMOOTH halves only, each ENCODED FOR DISPLAY (TtpRendererImpl.h): the
// ambient alone in custom0.xyz, ambient + sun in custom1.xyz, so the fragment
// can mix the two through VISIBILITY — the one term that is not smooth, which
// comes from a baked map's tap. custom0.w keeps the raw NoL: the visibility
// BAKES read it (vvis.mat's slope bias and edge-on fade, vroadvis.mat's
// probe), not the frame. Arithmetic over the mesh's own normals: it reads no
// map and completes inside the build on every backend.
void TtpRenderer::bakeVertexLight(Mesh& m) const {
    m.custom0.resize(m.verts.size(), math::half4{ 0.0f });
    m.custom1.resize(m.verts.size(), math::half4{ 0.0f });
    // The terms are a function of the normal's bits alone, and flat land and
    // deck repeat normals: a small direct-mapped table of the last answer per
    // slot saves the six encodes a repeat would pay.
    struct Slot { uint32_t n[3]; bool full; math::half4 c0, c1; };
    std::vector<Slot> seen(1024, Slot{ { 0, 0, 0 }, false, math::half4{ 0.0f }, math::half4{ 0.0f } });
    for (size_t i = 0; i < m.verts.size(); i++) {
        const float3 n = i < m.normals.size() ? m.normals[i] : float3{ 0, 1, 0 };
        uint32_t b[3];
        __builtin_memcpy(b, &n, sizeof b);   // (sameBits has why)
        Slot& s = seen[((b[0] * 0x9E3779B1u) ^ (b[1] * 0x85EBCA77u) ^ (b[2] * 0xC2B2AE3Du)) >> 22];
        if (!s.full || s.n[0] != b[0] || s.n[1] != b[1] || s.n[2] != b[2]) {
            const float4 t = matteTerms(n);
            s = { { b[0], b[1], b[2] }, true, math::half4{ displayLight(t.xyz), t.w },
                  math::half4{ displayLight(t.xyz + mBakeRig.sunPre * t.w), 0.0f } };
        }
        m.custom0[i] = s.c0;
        m.custom1[i] = s.c1;
    }
}

// Area-weighted per-vertex normal accumulation: soup faces come out flat,
// shared-ring surfaces smooth — the toy read either way.
void TtpRenderer::accumulateNormals(Mesh& m) {
    m.normals.assign(m.verts.size(), float3{ 0, 0, 0 });
    for (size_t i = 0; i + 2 < m.idx.size(); i += 3) {
        const Vertex& A = m.verts[m.idx[i]];
        const Vertex& B = m.verts[m.idx[i + 1]];
        const Vertex& C = m.verts[m.idx[i + 2]];
        const float3 a{ A.px, A.py, A.pz }, b{ B.px, B.py, B.pz }, c{ C.px, C.py, C.pz };
        const float3 n = cross(b - a, c - a); // area-weighted
        m.normals[m.idx[i]] += n;
        m.normals[m.idx[i + 1]] += n;
        m.normals[m.idx[i + 2]] += n;
    }
    for (float3& n : m.normals) {
        const float len = length(n);
        n = len > 1e-9f ? n / len : float3{ 0, 1, 0 };
    }
}

Texture* TtpRenderer::whiteTexture() {
    if (!mWhiteTex) {
        static const uint8_t WHITE[4] = { 255, 255, 255, 255 };
        mWhiteTex = Texture::Builder()
                .width(1).height(1).levels(1)
                .format(Texture::InternalFormat::RGBA8)   // display space: bytes are what is sampled
                .sampler(Texture::Sampler::SAMPLER_2D)
                .build(*mEngine);
        if (mWhiteTex) {
            mWhiteTex->setImage(*mEngine, 0, Texture::PixelBufferDescriptor(
                    WHITE, sizeof(WHITE), Texture::Format::RGBA, Texture::Type::UBYTE));
        }
    }
    return mWhiteTex;
}

// Shadow opt-in. buildMesh and gltfio disagree on the default (mesh: neither,
// glTF: both), so every renderable that matters says so explicitly — see the
// caster/receiver note in buildStatic for who is in which set.
void TtpRenderer::setMeshShadows(Mesh& m, bool cast, bool receive) {
    if (m.entity.isNull()) return;
    setShadows(&m.entity, 1, cast, receive);
    if (!m.chunks.empty()) setShadows(m.chunks.data(), m.chunks.size(), cast, receive);
}

void TtpRenderer::setMeshCulling(Mesh& m, bool enable) {
    if (m.entity.isNull()) return;
    auto& rcm = mEngine->getRenderableManager();
    const auto set = [&](utils::Entity e) {
        const auto ri = rcm.getInstance(e);
        if (ri) rcm.setCulling(ri, enable);
    };
    set(m.entity);
    for (utils::Entity e : m.chunks) set(e);
}

// Scene membership as the on/off switch, instead of a transform that parks the
// thing 1000 units underground.
//
// Parking is invisible but not free: an entity in the Scene pays a full
// FScene::prepare slot — a double-precision world transform, a frustum test, a
// UBO slot, a draw command and its place in the sort — and it pays it ONCE PER
// CELL. A 4-way split HAD ~126 permanently-parked renderables (the four car
// ghosts, the monster rigs and their ghosts, the item boxes and their fade
// twins, the banana/rocket/blob pools, the impact bursts, the boost streaks and
// discs), so that was ~500 prepare slots a frame spent on things nobody can
// see. FScene::prepare only walks SET bits, so removing an entity costs it
// exactly nothing — every one of those pools now rides these helpers.
//
// Both helpers are edge-triggered — the flag is the last state pushed, so a
// pool that stays parked for a whole race issues one remove and nothing else.
void TtpRenderer::setMeshInScene(Mesh& m, bool on) {
    if (m.entity.isNull() || m.inScene == on) return;
    m.inScene = on;
    if (on) {
        mScene->addEntity(m.entity);
        for (utils::Entity e : m.chunks) mScene->addEntity(e);
    } else {
        mScene->remove(m.entity);
        for (utils::Entity e : m.chunks) mScene->remove(e);
    }
}

void TtpRenderer::setInstanceInScene(gltfio::FilamentInstance* inst, uint8_t& state, bool on) {
    if (!inst || state == (on ? 1 : 0)) return;
    state = on ? 1 : 0;
    if (on) mScene->addEntities(inst->getEntities(), inst->getEntityCount());
    else mScene->removeEntities(inst->getEntities(), inst->getEntityCount());
}

void TtpRenderer::setAssetInScene(gltfio::FilamentAsset* asset, uint8_t& state, bool on) {
    if (!asset || state == (on ? 1 : 0)) return;
    state = on ? 1 : 0;
    if (on) mScene->addEntities(asset->getEntities(), asset->getEntityCount());
    else mScene->removeEntities(asset->getEntities(), asset->getEntityCount());
}

void TtpRenderer::setShadows(const utils::Entity* e, size_t n, bool cast, bool receive) {
    auto& rcm = mEngine->getRenderableManager();
    for (size_t i = 0; i < n; i++) {
        const auto ri = rcm.getInstance(e[i]);
        if (!ri) continue;
        // Layer bit 1 IS the caster set: it is what bakeShadowMap's view filters
        // on. Bit 0 (every renderable's default) stays set, so the main views
        // are unaffected. The engine's own flags follow along for the day
        // Filament's shadows come back for something dynamic.
        rcm.setLayerMask(ri, 0x02, cast ? 0x02 : 0x00);
        rcm.setCastShadows(ri, cast);
        rcm.setReceiveShadows(ri, receive);
    }
}

// ---------------------------------------------------------------------------
// Merged draw groups — the design note is in TtpRenderer.h. This file holds
// the shared machinery; what to merge is decided beside what it merges
// (rebuildCarMerge in TtpRendererCars.cpp, buildDressingMerge in
// TtpRendererDressing.cpp).
// ---------------------------------------------------------------------------

std::string TtpRenderer::memoKey(const std::string& name) const {
    const auto tag = mAssetTag.find(name);
    if (tag == mAssetTag.end()) return name;
    return "\x1f" + tag->second;   // no asset name starts with it
}

uint64_t TtpRenderer::glbKey(const std::string& name, const std::vector<uint8_t>& glb) {
    // One key is one model's bytes, which is the whole grouping rule. A
    // tagged asset's bytes are what its tag names (provideAsset vouches), so
    // its key is the TAG's hash, and a new track's models are not read for
    // it; anything else is FNV-1a over the bytes. The top bit keeps the two
    // apart. Two tags naming identical files get two keys: a parse each,
    // never two models drawn as one. Never 0 — every caller reserves 0 for
    // "none". Memoised by name, which provideAsset drops with the bytes it
    // replaces.
    constexpr uint64_t kTagBit = 1ull << 63;
    const auto it = mGlbKeyOf.find(name);
    if (it != mGlbKeyOf.end()) return it->second;
    const std::string memo = memoKey(name);
    if (memo != name) {
        const uint64_t key = fnv1a(reinterpret_cast<const uint8_t*>(memo.data()), memo.size()) | kTagBit;
        // Two tags on one key would draw two models as one.
        const auto [at, fresh] = mKeyTag.try_emplace(key, memo);
        if (fresh || at->second == memo) return mGlbKeyOf[name] = key;
        utils::slog.e << "glbKey: two tags hash alike; " << name << " is keyed by its bytes"
                << utils::io::endl;
    }
    const uint64_t key = fnv1a(glb.data(), glb.size()) & ~kTagBit;
    return mGlbKeyOf[name] = key ? key : 1;
}

const std::vector<ttp::rt::GlbMeshNode>* TtpRenderer::glbMeshes(uint64_t key,
        const std::vector<uint8_t>& glb) {
    auto it = mGlbMeshCache.find(key);
    if (it == mGlbMeshCache.end()) {
        it = mGlbMeshCache.emplace(key,
                ttp::rt::read_glb_meshes(glb.data(), glb.size())).first;
        if (it->second.empty()) {
            // The fallback is silent on the glass (the originals keep drawing),
            // so say it here: a kit model this reader cannot decode is a model
            // whose copies stay one draw each.
            utils::slog.w << "glbMeshes: undecodable GLB (" << glb.size()
                    << " bytes) — its copies stay unmerged" << utils::io::endl;
        }
    }
    return it->second.empty() ? nullptr : &it->second;
}

const ttp::kitcolors::Model* TtpRenderer::kitColors(uint64_t key) {
    const auto meshIt = mGlbMeshCache.find(key);
    if (meshIt == mGlbMeshCache.end() || meshIt->second.empty()) return nullptr;
    const auto it = mKitColors.find(key);
    if (it != mKitColors.end()) return it->second.get();
    const auto t0 = std::chrono::steady_clock::now();
    auto model = std::make_unique<ttp::kitcolors::Model>();
    ttp::kitcolors::model_colors(meshIt->second, ttp::kitcolors::kAtlas,
            ttp::kitcolors::kAtlasWidth, ttp::kitcolors::kAtlasHeight, *model);
    mKitColorMs += std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
    return (mKitColors[key] = std::move(model)).get();
}

// The baked form of one run (MergedGroup::baked): every copy's vertices in
// world space, coloured with the kit's texture colour (kitColors) (the atlas's own
// sRGB bytes) times the LIVE instance's baseColorFactor (the biome's recolour
// lands there, not in the GLB) times the matte light of the copy's own world
// normal, as one unlit mesh in display space. Refuses — and the caller falls back to the instanced draw — when the
// table and the decoded geometry disagree about a count, so a regenerated GLB
// can never be drawn with another model's colours.
bool TtpRenderer::bakeMergedRun(MergedGroup& g,
        const std::vector<ttp::rt::GlbMeshPrim>& prims,
        const ttp::kitcolors::Mesh& colors, utils::Entity src0) {
    std::vector<float3> factor;
    if (!bakeFactors(src0, prims, colors, factor)) return false;
    auto& tcm = mEngine->getTransformManager();
    auto& rcm = mEngine->getRenderableManager();
    const uint8_t layer = rcm.getLayerMask(rcm.getInstance(src0));
    Mesh& m = g.baked;
    m.weld = true;
    m.simplify = true;
    m.trimToView = true;
    for (const utils::Entity src : g.sources) {
        const auto ti = tcm.getInstance(src);
        if (!ti) return false;
        appendBaked(m, tcm.getWorldTransform(ti), prims, colors, factor);
    }
    if (!buildMesh(m)) return false;
    g.ent = m.entity;
    // Whatever layer the originals sit on (a sweep may have tagged the scene).
    if (const auto ri = rcm.getInstance(m.entity)) rcm.setLayerMask(ri, 0xFF, layer);
    return true;
}

// The bake's check and colour inputs for one mesh as `src` draws it: the kit
// table must agree with the decoded geometry about every count, and each prim
// takes the live material's baseColorFactor, decoded to linear (the live factor
// is display-encoded, displayKitFactors; the bake multiplies in linear and
// encodes the product once).
bool TtpRenderer::bakeFactors(utils::Entity src,
        const std::vector<ttp::rt::GlbMeshPrim>& prims,
        const ttp::kitcolors::Mesh& colors, std::vector<float3>& factor) {
    if (colors.primCount != prims.size()) return false;
    auto& rcm = mEngine->getRenderableManager();
    const auto ri = rcm.getInstance(src);
    if (!ri || rcm.getPrimitiveCount(ri) != prims.size()) return false;
    factor.assign(prims.size(), float3{ 1.0f });
    for (size_t p = 0; p < prims.size(); p++) {
        if (colors.prims[p].vertexCount * 3 != prims[p].pos.size()
                || prims[p].normal.size() != prims[p].pos.size()) {
            return false;
        }
        const MaterialInstance* mi = rcm.getMaterialInstanceAt(ri, p);
        if (!mi || !mi->getMaterial()->hasParameter("baseColorFactor")) return false;
        const float3 f = mi->getParameter<float4>("baseColorFactor").xyz;
        factor[p] = { srgbChannel(f.x), srgbChannel(f.y), srgbChannel(f.z) };
    }
    return true;
}

const std::vector<uint32_t>& TtpRenderer::primTwins(const ttp::rt::GlbMeshPrim& sp) {
    const auto it = mPrimTwins.find(&sp);
    if (it != mPrimTwins.end()) return it->second;
    const size_t nv = sp.pos.size() / 3;
    std::vector<uint32_t> twin(nv);
    std::unordered_map<std::string_view, uint32_t> first;
    first.reserve(nv);
    const char* bytes = reinterpret_cast<const char*>(sp.pos.data());
    for (size_t i = 0; i < nv; i++) {
        twin[i] = first.try_emplace(std::string_view(bytes + i * 3 * sizeof(float), 3 * sizeof(float)),
                (uint32_t) i).first->second;
    }
    return mPrimTwins.emplace(&sp, std::move(twin)).first->second;
}

// One copy of a mesh into a baked mesh: its vertices in world space under
// `xf`, each coloured with the kit's texture colour times the prim's factor
// times the matte light of its own world normal.
void TtpRenderer::appendBaked(Mesh& m, const mat4f& xf,
        const std::vector<ttp::rt::GlbMeshPrim>& prims,
        const ttp::kitcolors::Mesh& colors, const std::vector<float3>& factor,
        const TrackBin* drapeOn, float foot, const float2* wallAt, bool turf, bool grade,
        bool plane) {
    const mat3f nm = transpose(inverse(mat3f{ xf[0].xyz, xf[1].xyz, xf[2].xyz }));
    // A `drape_plane` part: the least-squares plane through the ground under
    // its vertices (about the part's own origin, in doubles: the sums are of
    // world coordinates), raised until it clears the ground under every one.
    float pl[3] = { 0.0f, 0.0f, 0.0f };
    const float3 po = xf[3].xyz;
    if (drapeOn && plane) {
        double sx = 0, sz = 0, sy = 0, sxx = 0, szz = 0, sxz = 0, sxy = 0, szy = 0, n = 0;
        const auto each = [&](const auto& fn) {
            for (const ttp::rt::GlbMeshPrim& sp : prims) {
                for (size_t i = 0; i + 2 < sp.pos.size(); i += 3) {
                    const float3 pw = (xf * float4{ sp.pos[i], sp.pos[i + 1], sp.pos[i + 2], 1.0f }).xyz;
                    fn(pw.x - po.x, pw.z - po.z, groundSurfaceY(*drapeOn, pw.x, pw.z) - foot);
                }
            }
        };
        each([&](double x, double z, double y) {
            sx += x; sz += z; sy += y; sxx += x * x; szz += z * z; sxz += x * z; sxy += x * y; szy += z * y; n += 1;
        });
        if (n > 0) {
            const double mx = sx / n, mz = sz / n, my = sy / n;
            const double cxx = sxx - n * mx * mx, czz = szz - n * mz * mz, cxz = sxz - n * mx * mz;
            const double cxy = sxy - n * mx * my, czy = szy - n * mz * my;
            const double det = cxx * czz - cxz * cxz;
            const double b = det > 1e-9 ? (cxy * czz - czy * cxz) / det : 0.0;
            const double c = det > 1e-9 ? (czy * cxx - cxy * cxz) / det : 0.0;
            double a = my - b * mx - c * mz, up = -1e30;
            each([&](double x, double z, double y) { up = std::max(up, y - (a + b * x + c * z)); });
            pl[0] = (float) (a + up); pl[1] = (float) b; pl[2] = (float) c;
        }
    }
    // How many points of the way from a wall's vertex to its foot are read,
    // and how far along the wall (each way, kWallAlong apart) its lift may
    // dip: a wall rides the lowest land along that much of its own length,
    // so a short rise under its crest never pulls a summit up into a spike.
    constexpr int kWallSteps = 4, kWallAlongSteps = 1;
    constexpr float kWallAlong = 2.0f;
    const float3 along = normalize(float3{ xf[2].x, 0.0f, xf[2].z });
    std::vector<float> lifts;
    for (size_t p = 0; p < prims.size(); p++) {
        const ttp::rt::GlbMeshPrim& sp = prims[p];
        const uint8_t* rgb = colors.prims[p].rgb;
        const uint32_t base = (uint32_t) m.verts.size();
        const size_t nv = sp.pos.size() / 3;
        const std::vector<uint32_t>* twins = drapeOn ? &primTwins(sp) : nullptr;
        if (drapeOn) lifts.resize(nv);
        for (size_t i = 0; i < nv; i++) {
            float3 pw = (xf * float4{ sp.pos[i * 3], sp.pos[i * 3 + 1],
                    sp.pos[i * 3 + 2], 1.0f }).xyz;
            if (drapeOn && (*twins)[i] != i) {
                // A twin of an earlier corner: the same pw, so the same lift.
                pw.y += lifts[i] = lifts[(*twins)[i]];
            } else if (drapeOn) {
                float lift = plane ? pl[0] + pl[1] * (pw.x - po.x) + pl[2] * (pw.z - po.z)
                        : (grade ? gradeSurfaceY(*drapeOn, pw.x, pw.z)
                        : groundSurfaceY(*drapeOn, pw.x, pw.z)) - foot;
                if (wallAt) {
                    float low = lift;
                    for (int k = 1; k <= kWallSteps; k++) {
                        const float t = (float) k / kWallSteps;
                        low = std::min(low, groundSurfaceY(*drapeOn, pw.x + (wallAt->x - pw.x) * t,
                                                           pw.z + (wallAt->y - pw.z) * t) - foot);
                    }
                    for (int k = -kWallAlongSteps; k <= kWallAlongSteps; k++) {
                        const float3 q = pw + along * ((float) k * kWallAlong);
                        lift = std::min(lift, groundSurfaceY(*drapeOn, q.x, q.z) - foot);
                    }
                    lift = std::min(lift, low + std::max(0.0f, pw.y - foot));
                }
                pw.y += lifts[i] = lift;
            }
            const float3 nw = normalize(nm * float3{ sp.normal[i * 3],
                    sp.normal[i * 3 + 1], sp.normal[i * 3 + 2] });
            const float3 lin = turf ? groundColorAt(pw) * landTint(pw.x, pw.z)
                    : srgbBytesToLinear(rgb + 3 * i) * factor[p];
            m.verts.push_back({ pw.x, pw.y, pw.z,
                    packShown(lin * bakedMatteLight(nw), 1.0f) });
        }
        for (const uint32_t k : sp.idx) m.idx.push_back(base + k);
    }
}

bool TtpRenderer::buildMergedGroup(std::vector<MergedGroup>& out,
        const std::vector<utils::Entity>& sources,
        const std::vector<ttp::rt::GlbMeshPrim>& prims, bool dynamic,
        uint8_t feat, const ttp::kitcolors::Mesh* colors) {
    if (sources.empty() || prims.empty() || !mScene) return false;
    auto& rcm = mEngine->getRenderableManager();
    auto& tcm = mEngine->getTransformManager();
    const auto ri0 = rcm.getInstance(sources[0]);
    // The parsed geometry and the loaded renderable must agree about the
    // primitive count, every primitive needs normals for vglb's TANGENTS, and
    // every slot needs a material to share — any miss keeps the originals.
    if (!ri0 || rcm.getPrimitiveCount(ri0) != prims.size()) return false;
    for (const auto& p : prims) {
        if (p.pos.empty() || p.normal.size() != p.pos.size()
                || p.idx.empty() || p.idx.size() % 3) {
            return false;
        }
    }
    for (size_t p = 0; p < prims.size(); p++) {
        if (!rcm.getMaterialInstanceAt(ri0, p)) return false;
    }
    // A prim on vglbflat is drawn WELDED (ttp/flat_weld.h, memoised per
    // model): that is worth a draw of its own, so a lone flat body merges as a
    // group of one. The provoking corner is the backend's to pick.
    std::vector<const ttp::rt::FlatWeld*> welds(prims.size(), nullptr);
    bool anyFlat = false;
    for (size_t p = 0; p < prims.size(); p++) {
        if (rcm.getMaterialInstanceAt(ri0, p)->getMaterial() != mGlbFlatMaterial) continue;
        auto it = mFlatWelds.find(&prims[p]);
        if (it == mFlatWelds.end()) {
            const bool provokingLast = mEngine->getBackend() == Engine::Backend::OPENGL;
            it = mFlatWelds.emplace(&prims[p],
                    ttp::rt::weld_flat_prim(prims[p], provokingLast)).first;
        }
        if (it->second.prim.idx.empty()) return false;   // not flat after all
        welds[p] = &it->second;
        anyFlat = true;
    }

    const size_t maxInst =
            std::min<size_t>(64, mEngine->getMaxAutomaticInstances());

    // GROUP BY LOCALITY, NOT BY ARRAY ORDER. A merged group is ONE renderable
    // carrying ONE bounding box that spans every instance in it, so a group
    // whose copies are scattered around the whole circuit can never be rejected
    // by a cell's frustum: every copy is submitted to every cell, and at four
    // cells that is paid four times. Ordering by position and cutting a chunk
    // when its span would exceed kMergeSpan keeps each box local, so the
    // culling that merging used to defeat works on merged groups again.
    //
    // The cut is on SPAN rather than a fixed world grid: a grid splits two
    // copies a unit apart across a boundary and merges nothing in a sparse
    // region, while the span guard adapts to whatever density the track has.
    // Dynamic groups (the cars, the cone pool) are grouped from their transforms
    // at BUILD time and drift afterwards; mirrorMergedGroup re-folds their box
    // every frame, so drift costs culling, never correctness.
    static constexpr float kMergeSpan = 16.0f;
    std::vector<std::vector<utils::Entity>> runs;
    {
        std::vector<size_t> order(sources.size());
        for (size_t i = 0; i < order.size(); i++) order[i] = i;
        std::vector<float3> at(sources.size(), float3{ 0 });
        for (size_t i = 0; i < sources.size(); i++) {
            const auto ti = tcm.getInstance(sources[i]);
            if (ti) at[i] = tcm.getWorldTransform(ti)[3].xyz;
        }
        std::sort(order.begin(), order.end(), [&](size_t a, size_t b) {
            const int az = (int) std::floor(at[a].z / kMergeSpan);
            const int bz = (int) std::floor(at[b].z / kMergeSpan);
            if (az != bz) return az < bz;
            return at[a].x < at[b].x;
        });
        // Cut into runs: maxInst instances, or the moment the run's own box
        // would outgrow kMergeSpan on any axis.
        std::vector<utils::Entity> run;
        float3 rmn{ 0 }, rmx{ 0 };
        for (const size_t i : order) {
            const float3 pWorld = at[i];
            const float3 nmn = run.empty() ? pWorld : min(rmn, pWorld);
            const float3 nmx = run.empty() ? pWorld : max(rmx, pWorld);
            const float3 span = nmx - nmn;
            if (!run.empty() && (run.size() >= maxInst
                    || std::max({ span.x, span.y, span.z }) > kMergeSpan)) {
                runs.push_back(std::move(run));
                run.clear();
                rmn = pWorld; rmx = pWorld;
            } else {
                rmn = nmn; rmx = nmx;
            }
            run.push_back(sources[i]);
        }
        if (!run.empty()) runs.push_back(std::move(run));
    }

    // A static run kitColors can colour is BAKED (MergedGroup::baked):
    // same draw count, no instancing, nothing lit at draw time. That holds for
    // a run of ONE as well: a straggler has nothing to instance with, but left
    // on its gltfio draw it is lit per vertex and per fragment beside identical
    // baked copies a few units away.
    const bool bake = !dynamic && colors && mBakeRig.valid;
    // Every other prim is welded on bit-identical (position, normal, uv) for
    // an INSTANCED run: the kit's exporter splits corners the merged draw has
    // no attribute left to tell apart, and equal attributes in are equal
    // quats and pixels out. Filled by the first run that is instanced, since
    // a baked run reads the prims as they came.
    std::vector<ttp::rt::GlbMeshPrim> exact;
    for (const std::vector<utils::Entity>& chunk : runs) {
        const size_t n = chunk.size();
        if (n < 2 && !bake && !anyFlat) continue;   // nothing to merge it with
        MergedGroup g;
        g.dynamic = dynamic;
        g.feat = feat;
        g.sources = chunk;
        if (bake && bakeMergedRun(g, prims, *colors, sources[0])) {
            for (size_t i = 0; i < n; i++) mScene->remove(g.sources[i]);
            out.push_back(std::move(g));
            continue;
        }
        if (n < 2 && !anyFlat) continue;   // the bake refused: it keeps its original draw
        if (exact.empty()) {
            exact.resize(prims.size());
            for (size_t p = 0; p < prims.size(); p++) {
                if (welds[p]) continue;
                exact[p] = weldPrimExact(prims[p], isOpaque(rcm.getMaterialInstanceAt(ri0, p)));
            }
        }
        float r2 = 0;
        for (size_t primIndex = 0; primIndex < prims.size(); primIndex++) {
            const ttp::rt::FlatWeld* weld = welds[primIndex];
            const ttp::rt::GlbMeshPrim& sp = weld ? weld->prim : exact[primIndex];
            MergedPrim mp;
            const size_t nv = sp.pos.size() / 3;
            mp.pos.resize(nv);
            for (size_t i = 0; i < nv; i++) {
                mp.pos[i] = { sp.pos[i * 3], sp.pos[i * 3 + 1], sp.pos[i * 3 + 2] };
                if (n > 1) r2 = std::max(r2, dot(mp.pos[i], mp.pos[i]));
            }
            std::vector<float3> normals(nv);
            for (size_t i = 0; i < nv; i++) {
                normals[i] = { sp.normal[i * 3], sp.normal[i * 3 + 1],
                               sp.normal[i * 3 + 2] };
            }
            mp.quats.resize(nv);
            geometry::SurfaceOrientation* so = geometry::SurfaceOrientation::Builder()
                    .vertexCount(nv).normals(normals.data()).build();
            if (so) {
                so->getQuats(mp.quats.data(), nv);
                delete so;
            }
            // UV0 is required by vglb; an untextured model rides its
            // baseColorFactor over the provider's white 1x1, so zeros are
            // exactly what gltfio's own dummy buffer would sample.
            mp.uvs.assign(nv, math::float2{ 0, 0 });
            if (sp.uv.size() == nv * 2) {
                for (size_t i = 0; i < nv; i++) {
                    mp.uvs[i] = { sp.uv[i * 2], sp.uv[i * 2 + 1] };
                }
            }
            mp.idx = sp.idx;
            // The same material the merged draw is built with, below. A weld's
            // overlays stay after its front range, in order: only the front
            // is free to reorder (meshopt keeps each triangle's corner order,
            // so the provoking corner survives it). An exact prim arrived
            // reordered (weldPrimExact).
            if (weld && isOpaque(rcm.getMaterialInstanceAt(ri0, primIndex))) {
                auto [order, fresh] = mWeldOrder.try_emplace(weld);
                if (fresh) {
                    order->second = mp.idx;
                    reorderForVertexReuse(order->second.data(), weld->baseTris * 3);
                }
                mp.idx = order->second;
            }
            // vglbflat requires COLOR and overwrites it before anything reads it.
            if (weld) mp.colors.assign(nv, 0);
            VertexBuffer::Builder vbb;
            vbb.vertexCount((uint32_t) nv)
                    .bufferCount(weld ? 4 : 3)
                    .attribute(VertexAttribute::POSITION, 0,
                            VertexBuffer::AttributeType::FLOAT3)
                    .attribute(VertexAttribute::TANGENTS, 1,
                            VertexBuffer::AttributeType::FLOAT4)
                    .attribute(VertexAttribute::UV0, 2,
                            VertexBuffer::AttributeType::FLOAT2);
            if (weld) {
                vbb.attribute(VertexAttribute::COLOR, 3, VertexBuffer::AttributeType::UBYTE4)
                        .normalized(VertexAttribute::COLOR);
            }
            mp.vb = vbb.build(*mEngine);
            mp.ib = IndexBuffer::Builder()
                    .indexCount((uint32_t) mp.idx.size())
                    .bufferType(IndexBuffer::IndexType::UINT)
                    .build(*mEngine);
            g.prims.push_back(std::move(mp));
            // Descriptors AFTER the move: they point into the vectors' heap
            // storage, which the move carried over intact.
            MergedPrim& fp = g.prims.back();
            fp.vb->setBufferAt(*mEngine, 0, VertexBuffer::BufferDescriptor(
                    fp.pos.data(), fp.pos.size() * sizeof(float3), nullptr));
            fp.vb->setBufferAt(*mEngine, 1, VertexBuffer::BufferDescriptor(
                    fp.quats.data(), fp.quats.size() * sizeof(math::quatf), nullptr));
            fp.vb->setBufferAt(*mEngine, 2, VertexBuffer::BufferDescriptor(
                    fp.uvs.data(), fp.uvs.size() * sizeof(math::float2), nullptr));
            if (weld) {
                fp.vb->setBufferAt(*mEngine, 3, VertexBuffer::BufferDescriptor(
                        fp.colors.data(), fp.colors.size() * sizeof(uint32_t), nullptr));
            }
            fp.ib->setBuffer(*mEngine, IndexBuffer::BufferDescriptor(
                    fp.idx.data(), fp.idx.size() * sizeof(uint32_t), nullptr));
        }
        g.ent = utils::EntityManager::get().create();
        Box box;
        RenderableManager::Builder b(g.prims.size());
        if (n == 1) {
            // A welded body keeps the original node's frame and local box.
            // Follow it directly, including per-cell monster swaps. An explicit
            // InstanceBuffer would duplicate its per-renderable UBO record in
            // every visible cell and need a new world box each frame.
            tcm.create(g.ent, tcm.getInstance(chunk[0]));
            box = rcm.getAxisAlignedBoundingBox(rcm.getInstance(chunk[0]));
        } else {
            // Instances carry world transforms, so the group is at identity
            // and its box is in world space. Dynamic groups mirror each frame.
            tcm.create(g.ent);
            g.radius = std::sqrt(r2);
            g.xf.resize(n);
            float3 mn, mx;
            mirrorMergedGroup(g, mn, mx);
            box.set(mn, mx);
            g.ibuf = InstanceBuffer::Builder(n)
                    .localTransforms(g.xf.data())
                    .build(*mEngine);
            b.instances(n, g.ibuf);
        }
        b.boundingBox(box)
                .culling(true)
                // Neither the cars nor the per-copy dressing are shadow casters
                // (each carries its own baked ground blob; see setShadows at
                // their load sites).
                .castShadows(false)
                .receiveShadows(false)
                // Whatever layer the originals sit on — bit 0, or their
                // feature-group bit when a sweep already tagged the scene.
                .layerMask(0xFF, rcm.getLayerMask(ri0));
        for (size_t p = 0; p < g.prims.size(); p++) {
            b.geometry(p, RenderableManager::PrimitiveType::TRIANGLES,
                    g.prims[p].vb, g.prims[p].ib);
            b.material(p, rcm.getMaterialInstanceAt(ri0, p));
        }
        b.build(*mEngine, g.ent);
        mScene->addEntity(g.ent);
        // The originals leave the scene; their entities (and every transform
        // behaviour riding them) stay.
        for (size_t i = 0; i < n; i++) mScene->remove(g.sources[i]);
        out.push_back(std::move(g));
    }
    return true;
}

// Mirror the sources' current world transforms into g.xf and fold the union
// world box of the instances (each bounded by g.radius under its own scale).
// A source mid-teardown keeps its last mirrored transform; the rebuild that
// follows a roster change replaces the group.
void TtpRenderer::mirrorMergedGroup(MergedGroup& g, float3& mn, float3& mx) {
    auto& tcm = mEngine->getTransformManager();
    mn = float3{ 1e30f, 1e30f, 1e30f };
    mx = -mn;
    for (size_t i = 0; i < g.sources.size(); i++) {
        const auto ti = tcm.getInstance(g.sources[i]);
        if (ti) g.xf[i] = tcm.getWorldTransform(ti);
        const float3 t = g.xf[i][3].xyz;
        const float s = std::sqrt(std::max({ dot(g.xf[i][0].xyz, g.xf[i][0].xyz),
                dot(g.xf[i][1].xyz, g.xf[i][1].xyz),
                dot(g.xf[i][2].xyz, g.xf[i][2].xyz) }));
        const float r = g.radius * s;
        mn = min(mn, t - float3{ r });
        mx = max(mx, t + float3{ r });
    }
}

void TtpRenderer::destroyMergedGroups(std::vector<MergedGroup>& groups) {
    if (!mEngine) {
        groups.clear();
        return;
    }
    auto& em = utils::EntityManager::get();
    for (MergedGroup& g : groups) {
        if (!g.baked.entity.isNull() || g.baked.vb) {
            destroyMesh(g.baked);   // owns g.ent: the mesh's entity
            g.ent = {};
        }
        if (!g.ent.isNull()) {
            mScene->remove(g.ent);
            mEngine->destroy(g.ent);
            em.destroy(g.ent);
        }
        for (MergedPrim& p : g.prims) {
            if (p.vb) mEngine->destroy(p.vb);
            if (p.ib) mEngine->destroy(p.ib);
            // Buried, not freed: a group replaced soon after it was built can
            // still be waiting for its upload.
            MeshGrave grave;
            grave.pos = std::move(p.pos);
            grave.quats = std::move(p.quats);
            grave.uvs = std::move(p.uvs);
            grave.colors = std::move(p.colors);
            grave.idx = std::move(p.idx);
            grave.grace = kGraveGraceFrames;
            mGraves.push_back(std::move(grave));
        }
        // After the renderable — the buffer must outlive it, and so must the
        // instances a wheel group owns.
        if (g.ibuf) mEngine->destroy(g.ibuf);
        for (MaterialInstance* mi : g.ownMis) mEngine->destroy(mi);
        // The originals come back: a REBUILD decides afresh what to merge, and
        // whatever it leaves unmerged has to draw again.
        for (utils::Entity e : g.sources) {
            if (em.isAlive(e)) mScene->addEntity(e);
        }
    }
    groups.clear();
}

// Mirror the gltfio nodes' world transforms into the instance buffers, and
// keep each dynamic group's cull box honest. Runs once per frame after the
// car seating, and again per CELL while a monster is on (the ghost swap parks
// transforms per cell — renderCells).
void TtpRenderer::updateMergedTransforms() {
    if (mMergedCars.empty() && mMergedDress.empty()) return;
    auto& rcm = mEngine->getRenderableManager();
    for (auto* vec : { &mMergedCars, &mMergedDress }) {
        for (MergedGroup& g : *vec) {
            if (!g.dynamic) continue;
            if (g.graftWheels) {
                // The rig supplies the tyres in every cell, solid or ghost.
                // Collapsing the original nodes alone still submits their
                // geometry. On return, refresh the poses and box below.
                const bool hidden = (size_t) g.car < mMonsterViews.size()
                        && mMonsterViews[g.car].on;
                if (hidden != g.wheelsHidden) {
                    if (hidden) mScene->remove(g.ent); else mScene->addEntity(g.ent);
                    g.wheelsHidden = hidden;
                }
                if (hidden) continue;
            }
            if (!g.ibuf) continue;
            float3 mn, mx;
            mirrorMergedGroup(g, mn, mx);
            g.ibuf->setLocalTransforms(g.xf.data(), g.xf.size(), 0);
            const auto ri = rcm.getInstance(g.ent);
            if (ri && mx.x >= mn.x) {
                Box box;
                box.set(mn, mx);
                rcm.setAxisAlignedBoundingBox(ri, box);
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Feature ablation (debugFeatureMask — see the header for why it is layers).
// ---------------------------------------------------------------------------

// Move a renderable off the default layer bit onto its feature's. It has to be
// a MOVE: bit 0 is set on everything and every view draws it, so a renderable
// keeping bit 0 would still draw with its own group hidden. mGroundProxy
// exists for the bake only and is deliberately in no group. Permanently
// stripped monster parts have no layer and must stay hidden in debug too.
void TtpRenderer::tagEntities(const utils::Entity* e, size_t n, uint8_t bit) {
    auto& rcm = mEngine->getRenderableManager();
    for (size_t i = 0; i < n; i++) {
        const auto ri = rcm.getInstance(e[i]);
        if (!ri || (bit == kFeatCars && !rcm.getLayerMask(ri))) continue;
        rcm.setLayerMask(ri, (uint8_t) (0x01 | bit), bit);
    }
}

// THE DRESSING ABLATION. `ttp_display_debug_features` can hide the group whole
// (kFeatDressing) but cannot split it, and the group's cost turned out to be
// lopsided in a way that matters: its merged kit COPIES are lit models and its
// SHEETS carry no normals, so on the reference Android box the copies hold
// every millisecond the render scale cannot reach and the sheets, at twice the
// vertices, hold none of it. Splitting the arm is what found that.
//
// The copies are thinned inside the merge (mergeInstancedSet); the sheets are
// taken out by SCENE MEMBERSHIP, because every layer bit is spoken for and
// because a hidden layer is still walked by FScene::prepare -- which is the
// half a vertex question is asking about. Membership is safe here for the same
// reason it is unsafe for the feature mask: these are static meshes, not pools
// the frame rewrites.
void TtpRenderer::setDressKeep(float frac) {
    const float f = frac < 0.0f ? 0.0f : (frac > 1.0f ? 1.0f : frac);
    if (f == mDressKeep) return;
    mDressKeep = f;
    mDressMergeDirty = true;   // the thin lives in the merge, so redo the merge
}

void TtpRenderer::setDressSheets(bool on) {
    if (on == mDressSheets) return;
    mDressSheets = on;
    applyDressSheets();
}

// THE sheet set, written once: applyDressSheets and tagFeatures are both
// measurement instruments over exactly these meshes, and a sheet added to one
// list but not the other makes an ablation arm silently stop covering it —
// which reads as "this feature is free".
void TtpRenderer::forEachDressSheet(const std::function<void(const Mesh&)>& fn) const {
    for (const Mesh* m : { &mBoulders, &mLandmarks, &mClutter }) fn(*m);
    for (const Mesh& m : mSmoke) fn(m);
    for (const Mesh& m : mSignMeshes) fn(m);
}

// Re-stated after every build as well as on the knob: a build adds the sheets
// back, so the flag is the DESIRED state rather than a record of one edit.
void TtpRenderer::applyDressSheets() {
    if (!mScene) return;
    const bool on = mDressSheets;
    // Every sheet is in (or out) whole now, so no lite cut stands on one; the
    // next cell's chooseCuts takes the small ones out again.
    for (CutRange& c : mCuts) {
        if (c.sheet) c.cut = false;
    }
    forEachDressSheet([&](const Mesh& m) {
        const auto one = [&](utils::Entity e) {
            if (e.isNull()) return;
            if (on) mScene->addEntity(e); else mScene->remove(e);
        };
        one(m.entity);
        for (const utils::Entity e : m.chunks) one(e);
    });
}

void TtpRenderer::tagMesh(const Mesh& m, uint8_t bit) {
    if (!m.entity.isNull()) tagEntities(&m.entity, 1, bit);
    if (!m.chunks.empty()) tagEntities(m.chunks.data(), m.chunks.size(), bit);
}

void TtpRenderer::tagFeatures() {
    auto meshes = [&](std::initializer_list<const Mesh*> ms, uint8_t bit) {
        for (const Mesh* m : ms) tagMesh(*m, bit);
    };
    auto meshVec = [&](const std::vector<Mesh>& v, uint8_t bit) {
        for (const Mesh& m : v) tagMesh(m, bit);
    };
    auto instVec = [&](const std::vector<gltfio::FilamentInstance*>& v, uint8_t bit) {
        for (gltfio::FilamentInstance* in : v) {
            if (in) tagEntities(in->getEntities(), in->getEntityCount(), bit);
        }
    };

    // The deck the race is driven on — decals, laid rubber and deck paint all
    // ride its fragment shader, so this bit carries them too.
    tagMesh(mRoad, kFeatRoad);

    // The world the deck stands in. mGroundProxy stays out (see tagEntities).
    meshes({ &mGround, &mHills, &mWater, &mWet, &mPond, &mStructures,
             &mGroundShadows, &mGantry }, kFeatTerrain);

    // Set dressing: everything scattered beside the track. The sheets come
    // through forEachDressSheet, the one statement of that set.
    forEachDressSheet([&](const Mesh& m) { tagMesh(m, kFeatDressing); });
    instVec(mConeInstances, kFeatDressing);
    for (const auto& per : mSceneryInstances) instVec(per, kFeatDressing);
    for (const auto& per : mPropInstances) instVec(per, kFeatDressing);
    // The set pieces, which every merge of them copies its layer from: left
    // out, a mask set before the dressing merge (a launch argument, ?features=)
    // drew every set piece and priced scatter and props only.
    for (const auto& per : mSetInstances) instVec(per, kFeatDressing);

    // The sky's moving furniture — all billboards, all re-aimed per cell.
    meshVec(mClouds, kFeatSky);
    meshVec(mHaze, kFeatSky);
    meshVec(mBirds, kFeatSky);
    meshVec(mKites, kFeatSky);
    meshes({ &mPlane, &mBalloon }, kFeatSky);

    // The field.
    meshVec(mCars, kFeatCars);
    meshVec(mStreakMeshes, kFeatCars);
    for (gltfio::FilamentAsset* a : mCarAssets) {
        if (a) tagEntities(a->getEntities(), a->getEntityCount(), kFeatCars);
    }
    for (gltfio::FilamentAsset* a : mCarGhostAssets) {
        if (a) tagEntities(a->getEntities(), a->getEntityCount(), kFeatCars);
    }
    instVec(mMonsterInstances, kFeatCars);
    instVec(mMonsterGhostInstances, kFeatCars);

    // The merged draw groups carry their family's bit — each replaced a set of
    // renderables that would have been tagged with exactly it.
    for (const MergedGroup& g : mMergedCars) {
        if (!g.ent.isNull()) tagEntities(&g.ent, 1, g.feat);
    }
    for (const MergedGroup& g : mMergedDress) {
        if (!g.ent.isNull()) tagEntities(&g.ent, 1, g.feat);
    }

    // Items and the transient pools.
    tagMesh(mPollen, kFeatEffects);
    tagMesh(mLife, kFeatEffects);
    meshVec(mRockets, kFeatEffects);
    meshVec(mRocketFlames, kFeatEffects);
    tagMesh(mRocketSmoke, kFeatEffects);
    for (const Mesh& m : mBurstMeshes) tagMesh(m, kFeatEffects);
    for (const Mesh& m : mBurstBalls) tagMesh(m, kFeatEffects);
    instVec(mBoxInstances, kFeatEffects);
    instVec(mBoxFadeInstances, kFeatEffects);
    instVec(mBananaInstances, kFeatEffects);
    // The sand a car kicks up: left untagged it drew through every ablation,
    // and its puffs are dealt afresh on every draw.
    tagEntities(&mSandEntity, 1, kFeatEffects);
}

// The road shader's channels, switched by the uniforms that already gate them.
// Called once per frame from uploadDeckDecals — after it, so the decal count it
// just wrote is the one being overridden.
void TtpRenderer::applyRoadDebug() {
    if (mRoadMask == kFeatRoadAll && mDecalDebug == 0) return;
    const auto set = [&](MaterialInstance* mi) {
        if (!mi) return;
        if (!(mRoadMask & kFeatRoadDecals)) {
            // The car shadow rides this arm in renderCars (the pass leaves
            // every slot unplaced); here it is the profile loop.
            mi->setParameter("profCount", 0);
        }
        if (!(mRoadMask & kFeatRoadPaint)) mi->setParameter("paintCount", 0);
        if (!(mRoadMask & kFeatRoadRubber)) mi->setParameter("skidLatHalf", 0.0f);
        // The decal sub-arms. STATICS acts upstream (the gather), so only the
        // loop with a shader-side count and the tap need an override here.
        if (mDecalDebug & kDebugNoDecalProfile) mi->setParameter("profCount", 0);
        // THE ROAD HALF OF THIS ARM IS LIVE AGAIN. It was structurally zero
        // while the deck's sun visibility was vertex data, and it is one
        // bilinear tap of the track-space bake now (vroadvis.mat) — so the arm
        // measures what it says again, and the tap this change ADDED is priced
        // by the instrument that already exists. A 0 lat span is the shader's
        // own "no map" path, so the ablated arm takes no tap at all rather
        // than one against a white texture.
        mi->setParameter("invSunVisLatSpan",
                (mRoadMask & kFeatRoadShadow) ? roadVisLatSpan() : 0.0f);
    };
    for (RoadChunk& ch : mRoadChunks) set(ch.mi);
    // The other static receivers' taps ride the same arm. Their only knob IS
    // the texture — white reads as fully lit.
    if (!(mRoadMask & kFeatRoadShadow)) {
        bindVisMap(mGroundInst, nullptr);
        bindVisMap(mStaticInst, nullptr);
    }
}

// Push the ablation globals onto a View. Called for EVERY view a frame renders
// into, on every frame — Filament stores the globals per View, and a cell view
// created after a mask was set would otherwise keep the zeros and render the
// full picture while wearing an ablated label. That exact shape (state applied
// once, to the views that happened to exist) is what made a feature mask read
// as "this feature is free" before.
void TtpRenderer::applyDebugGlobals(View* v) const {
    if (v) v->setMaterialGlobal(0, mDebugGlobals);
}

void TtpRenderer::debugFeatureMask(uint32_t mask) {
    mFeatureMask = (uint8_t) (mask & kFeatAll);
    mRoadMask = mask & kFeatRoadAll;
    mDecalDebug = mask & kDebugDecalAll;
    mFogOn = (mask & kFeatFog) != 0;
    // INVERTED on the way to the shaders: they read "ablate", so that a View
    // nobody has touched draws the shipped picture (ttp_fog.inc's note).
    mDebugGlobals.y = (mask & kFeatFogVertex) ? 0.0f : 1.0f;
    // The far forms: renderCells reads these per frame (TtpRenderer.h, LodRange).
    mLodOff = (mask & kDebugNoLod) != 0;
    mLodAll = (mask & kDebugLodAll) != 0;
    mLodHold = (mask & kDebugLodHold) != 0;
    mNoCull = (mask & kDebugNoCull) != 0;
    mFogWhole = (mask & kDebugFogWhole) != 0;
    mWindHoldAll = (mask & kDebugWindHold) != 0;
    mShadowSolid = (mask & kDebugShadowSolid) != 0;   // read per frame by placeCarShadow
    const bool setId = (mask & kDebugSetId) != 0;
    if (setId != mSetIdOn) {
        mSetIdOn = setId;
        paintSetIds();
    }
    const bool deckS = (mask & kDebugDeckS) != 0;
    if (deckS != mDeckSOn) {
        mDeckSOn = deckS;
        paintDeckS();
    }
    // The merge ablation: flipping it marks both families dirty and the lazy
    // sites take the groups apart (restoring the originals) or regroup.
    const bool mergeOff = (mask & kFeatNoMerge) != 0;
    if (mergeOff != mMergeOff) {
        mMergeOff = mergeOff;
        mCarMergeDirty = true;
        mDressMergeDirty = true;
    }
    // Re-tag on every call rather than once, and every build re-tags what it
    // adds (buildField, which every scene build ends in): a scene built after a call — a Grand
    // Prix's next track, a biome rebuild, or the first scene when the shell
    // sent the mask before it — arrives untagged, and an ablation sweep that
    // silently stopped ablating would read as "this feature is free".
    if (!mScene) return;
    tagFeatures();
    mFeatureTagged = true;
    // uploadDeckDecals only writes a chunk whose folded list CHANGED, so a
    // channel switched back on would stay off for the rest of the run. Forget
    // what each chunk was last handed and let the next frame rewrite it.
    const auto restore = [&](MaterialInstance* mi, int paintN,
            std::vector<DeckDecal>& lastProf) {
        lastProf.clear();
        if (!mi) return;
        mi->setParameter("skidLatHalf", mRubber.tex ? mSkidLatHalf : 0.0f);
        mi->setParameter("invSkidLatSpan",
                (mRubber.tex && mSkidLatHalf > 0.0f) ? 0.5f / mSkidLatHalf : 0.0f);
        // The deck's sun-visibility tap likewise: applyRoadDebug forces its lat
        // span to 0, and it has no per-frame writer, so nothing else would ever
        // put it back — and applyRoadDebug returns early once the mask is whole.
        mi->setParameter("invSunVisLatSpan", roadVisLatSpan());
        mi->setParameter("paintCount", paintN);   // written once per track
    };
    for (RoadChunk& ch : mRoadChunks) restore(ch.mi, ch.paintN, ch.lastProf);
    // The other receivers' maps are overridden by the same arm (applyRoadDebug),
    // so a mask switched back on has to restore them here too or they stay lit.
    bindVisMap(mGroundInst, mVisMap);
    bindVisMap(mStaticInst, mStructVisMap);
}

// A MaterialInstance owned by the scene: recorded for releaseScene().
MaterialInstance* TtpRenderer::sceneInstance(Material* m) {
    MaterialInstance* mi = m->createInstance();
    mSceneMatInstances.push_back(mi);
    return mi;
}

int TtpRenderer::backendId() const {
    return mEngine ? (int) mEngine->getBackend() : 0;
}

// The field's teardown: every car slot and what is sized by the field, bar the
// count-keyed pools (releaseMonsterPools, releaseStreakPool). A field rebuild
// (rebuildField) and ttp_display_release come through here alone; the static
// scene stays up under its key.
void TtpRenderer::releaseField() {
    if (!mEngine) return;
    // A released scene is unsettled by definition — the next build re-arms, and
    // a new field has new car pipelines for the countdown gate to wait out.
    if (mSettleFence) { mEngine->destroy(mSettleFence); mSettleFence = nullptr; }
    mSettled = false;
    // The merged car groups first, while their source entities are still alive
    // to be handed back to the scene: they share the car assets' material
    // instances, and the park below takes those away.
    destroyMergedGroups(mMergedCars);
    mCarMergeDirty = false;
    mCarShade.clear();
    for (auto& m : mCars) destroyMesh(m);
    // The count-keyed pools stay for the next field (releaseMonsterPools,
    // releaseStreakPool), but OUT OF THE SCENE: a frame drawn before that
    // build must not show a monster or a streak the last race left up.
    for (size_t i = 0; i < mMonsterIn.size(); i++) {
        if (i < mMonsterInstances.size()) {
            setInstanceInScene(mMonsterInstances[i], mMonsterIn[i], false);
        }
    }
    for (size_t i = 0; i < mMonsterGhostIn.size(); i++) {
        if (i < mMonsterGhostInstances.size()) {
            setInstanceInScene(mMonsterGhostInstances[i], mMonsterGhostIn[i], false);
        }
    }
    for (auto& m : mStreakMeshes) setMeshInScene(m, false);
    // THE SHADOW FITS SURVIVE: a footprint is a fact about the KIT, not about
    // this race, so a cup's four races fit them once. Only the per-SLOT
    // pointers into the store are per-roster.
    mCarShadowMaskOfSlot.clear();
    // PARKED, NOT DESTROYED — see mBodyPool. The next build's field is usually
    // the same one, and parsing these back is the biggest phase it would pay.
    // mCarModelKey is read here to know what each body IS (key 0 is "unknown
    // model", which parkAsset destroys), so it is cleared only after.
    for (size_t i = 0; i < mCarAssets.size(); i++) {
        parkAsset(i < mCarModelKey.size() ? mCarModelKey[i] : 0, mCarAssets[i]);
    }
    for (size_t i = 0; i < mCarGhostAssets.size(); i++) {
        parkAsset(i < mCarGhostKey.size() ? mCarGhostKey[i] : 0, mCarGhostAssets[i]);
    }
    mCarModelKey.clear();
    mCarGhostKey.clear();
    mCars.clear();
    mCarAssets.clear();
    mCarGhostAssets.clear();
    mCarWheels.clear();
    mMonsterViews.clear();
    mCarGhostIn.clear();
    mStreakSeed.clear();
    mWheelTrails.clear();
    mDecalProjHint.clear();
    mLastCar0 = {};
    mLastCarN = {};
}

// The pools sized by the field's car COUNT — the monster rig and its ghost,
// the boost streaks. releaseField keeps both for a field of the same size.
// The monster pools are made of the count and their GLB bytes alone, so a new
// scene keeps them too: they go for a build of another count (buildField) or
// with the renderer. The streaks are made in the scene's boost colour, so
// releaseScene drops them as well.
void TtpRenderer::releaseMonsterPools() {
    // The monster pools are loadInstancedProp assets, so their mesh-key
    // entries go with them: a freed pointer left in the map could match the
    // next asset allocated at that address.
    mAssetMeshKey.erase(mMonsterAsset);
    mAssetMeshKey.erase(mMonsterGhostAsset);
    dropAsset(mMonsterAsset);
    dropAsset(mMonsterGhostAsset);
    for (auto* mi : mMonsterMatInstances) mEngine->destroy(mi); // after their renderables
    mMonsterMatInstances.clear();
    mMonsterInstances.clear();
    mMonsterGhostInstances.clear();
    mMonsterIn.clear();
    mMonsterGhostIn.clear();
    mMonsterWheels.clear();
    mMonsterWheelRadius = 0;
    mMonsterSkidWidth = 0;
    mMonsterHalfLen = 0;
    mMonsterPoolCars = -1;
}

void TtpRenderer::releaseStreakPool() {
    for (auto& m : mStreakMeshes) destroyMesh(m);
    // The streak ring's other slots, after every renderable that could draw
    // them; slot 0 was the mesh's own vb. Their bytes are buried like any
    // mesh's (MeshGrave) — the last write may not have been uploaded yet.
    for (Streak& st : mStreaks) {
        for (size_t k = 1; k < st.ringVbs.size(); k++) mEngine->destroy(st.ringVbs[k]);
        st.ringVbs.clear();
        for (auto& rv : st.ringVerts) {
            Mesh grave;
            grave.verts.swap(rv);
            buryMeshBuffers(grave);
        }
        st.ringVerts.clear();
    }
    mStreaks.clear();
    mStreakMeshes.clear();
    mStreakPoolCars = -1;
}

// What one race leaves on the static scene, put back the way a fresh build
// would have it. The rocket bodies follow the sim, but their smoke outlives
// them. mTime is the core's cosmetic clock,
// which a field rebuild keeps running so the lobby camera does not snap.
void TtpRenderer::resetRace() {
    for (InkLayer* ly : { &mRubber, &mSpill }) {
        clearSkidLayer(*ly);
        ly->mipsDirty = false;
        ly->mipsAt = 0;
    }
    mSkidWipe = false;
    mSpillCarry.clear();
    for (ConeState& cs : mConeStates) {
        cs.quat = mat3f(cs.home.upperLeft()).toQuaternion();
        cs.pos = cs.home[3].xyz;
        cs.vel = {};
        cs.spinRate = 0;
        cs.hasFlat = cs.airborne = cs.hasRest = cs.posed = false;
    }
    mBoxCollectT.clear();
    mBoxPrevAvail.clear();
    for (Burst& b : mBursts) b = {};
    clearRocketTrail();
    resetSandState();
    mTyreHeat.clear();
    mDeckDecals.clear();
}

// Both halves, back to bare engine + materials + provided bytes, bar the
// monster pools (releaseMonsterPools): the destructor's teardown, and a build
// of a different key.
void TtpRenderer::releaseScene() {
    if (!mEngine) return;
    const auto tRelease = std::chrono::steady_clock::now();
    releaseField();
    releaseStreakPool();
    releaseStatic();
    // `graves` is the standing guard on the burial: it climbs during a build,
    // which presents no frames, and must be back at 0 at rest. A number that
    // stays up is CPU copies of whole scenes never being freed.
    utils::slog.i << "ttp release: graves " << (int) mGraves.size() << " teardown "
            << (int) (std::chrono::duration<double, std::milli>(
                    std::chrono::steady_clock::now() - tRelease).count() + 0.5)
            << " ms" << utils::io::endl;
}

// Everything buildStatic made. Only after releaseField: the dressing merge and
// the asset drops below assume no car still shares their scene.
void TtpRenderer::releaseStatic() {
    mStaticKey.clear();
    // NO FENCE HERE, and the danger it used to answer has not gone away: the
    // meshes' CPU copies are handed to Filament as raw pointers, so the driver
    // must not still be reading a BufferDescriptor into one when it is freed.
    // This used to drain the whole pipeline to guarantee that — 24-205 ms on the
    // Android box against 6-8 ms of actual teardown, paid on every rebuild.
    // destroyMesh BURIES those buffers instead (see MeshGrave): same guarantee,
    // and this returns immediately.
    // The merged dressing first, while its source entities are still alive to
    // be handed back to the scene (the asset drops below take them out again,
    // properly, on their own path). The parsed-geometry cache stays — it is
    // keyed by the kit's bytes, which do not change between scenes.
    restoreCuts();
    destroyMergedGroups(mMergedDress);
    mDressMergeDirty = false;
    mAssetMeshKey.clear();
    // Drop the extra references before releasing any effect buffers.
    for (const utils::Entity e : mEffectHolds) {
        mEngine->destroy(e);
        utils::EntityManager::get().destroy(e);
    }
    mEffectHolds.clear();
    // The shadow draw: its entity and its ring of vertex and index buffers go
    // (buildCarShadowDraws); the instances are scene instances.
    if (!mCarShadowEntity.isNull()) {
        mScene->remove(mCarShadowEntity);
        mEngine->getRenderableManager().destroy(mCarShadowEntity);
        utils::EntityManager::get().destroy(mCarShadowEntity);
        mCarShadowEntity = utils::Entity{};
    }
    mCarShadowMi = nullptr;
    for (IndexBuffer* ib : mCarShadowIbRing) mEngine->destroy(ib);
    for (VertexBuffer* vb : mCarShadowVbRing) mEngine->destroy(vb);
    mCarShadowIbRing.clear();
    mCarShadowVbRing.clear();
    if (!mSandEntity.isNull()) {
        mScene->remove(mSandEntity);
        mEngine->getRenderableManager().destroy(mSandEntity);
        utils::EntityManager::get().destroy(mSandEntity);
        mSandEntity = utils::Entity{};
    }
    for (VertexBuffer* vb : mSandVbRing) mEngine->destroy(vb);
    mSandVbRing.clear();
    if (mSandIb) { mEngine->destroy(mSandIb); mSandIb = nullptr; }
    resetSandState();
    mSandDrawn = false;
    destroyMesh(mRoad);
    mDeckSSaved.clear();
    mDeckSSaved0.clear();
    mDeckSSaved1.clear();
    if (mRoadFarIb) { mEngine->destroy(mRoadFarIb); mRoadFarIb = nullptr; }
    {
        Mesh far;
        far.idx.swap(mRoadFarIdx);
        buryMeshBuffers(far);
    }
    destroyMesh(mGround);
    destroyMesh(mGroundProxy);
    destroyMesh(mSkyDome);
    destroyMesh(mHills);
    destroyMesh(mBalloon);
    destroyMesh(mGantry);
    for (auto& m : mClouds) destroyMesh(m);
    destroyMesh(mBoulders);
    destroyMesh(mLandmarks);
    destroyMesh(mGroundShadows);
    destroyMesh(mClutter);
    destroyMesh(mStructures);
    for (auto& m : mHaze) destroyMesh(m);
    for (auto& m : mSmoke) destroyMesh(m);
    for (auto& m : mSignMeshes) destroyMesh(m);
    destroyMesh(mWater);
    destroyMesh(mWet);
    destroyMesh(mPond);
    destroyMesh(mPlane);
    for (auto& m : mBirds) destroyMesh(m);
    for (auto& m : mKites) destroyMesh(m);
    // The ink layers' textures and CPU accumulation buffers are per-track
    // (sized by lap length); the 1x1 null tap texture is engine-lifetime.
    // Their mip throttles reset with them: mTime restarts at 0 per scene, and
    // a stale stamp would hold the refresh gate shut for the whole next race.
    releaseInkLayer(mRubber);
    releaseInkLayer(mSpill);
    mSpillWins.clear();
    mSpillCarry.clear();
    mSpillInk = 0;
    mSkidPadMasks.clear();
    mSkidLatHalf = 0;
    mSkidWipe = false;
    for (auto& m : mBurstMeshes) destroyMesh(m);
    for (auto& m : mBurstBalls) destroyMesh(m);
    releaseAmbientCull();
    destroyMesh(mPollen);
    destroyMesh(mLife);
    mLifeAnchors.clear();
    mLifeCells = 0;
    mNearbyWeather = false;
    mAmbCells = 0; // the next build's cloud is fitted to its cells on its first frame
    mAmbDrift.clear();
    mAmbDriftAt = 0;   // mTime restarts at 0 per scene
    for (auto& m : mRockets) destroyMesh(m);
    for (auto& m : mRocketFlames) destroyMesh(m);
    clearRocketTrail();
    destroyMesh(mRocketSmoke);
    for (size_t i = 1; i < mRocketSmokeRing.size(); ++i) mEngine->destroy(mRocketSmokeRing[i]);
    mRocketSmokeRing.clear();
    for (auto*& a : mSceneryAssets) dropAsset(a);
    for (auto*& a : mPropAssets) dropAsset(a);
    for (auto*& a : mSetAssets) dropAsset(a);
    for (auto*& a : mGalleryAssets) dropAsset(a);
    mGalleryAssets.clear();
    mGallery = false;
    mGallerySpots.clear();
    dropAsset(mBoxAsset);
    dropAsset(mBoxFadeAsset);
    dropAsset(mBananaAsset);
    dropAsset(mConeAsset);
    if (mResourceLoader) mResourceLoader->evictResourceData(); // decoded glTF source cache
    for (auto* mi : mSceneMatInstances) mEngine->destroy(mi);
    mSceneMatInstances.clear();
    mStaticInst = nullptr;    // was one of those — never dangle into the next build
    mRoadChunks.clear();      // ditto: every chunk's instance is scene-scoped too
    mLods.clear();            // every listed renderable died with its mesh
    mDeckDecals.clear();
    // NOT the visibility maps: they are mBakedKey's, which an import can set
    // with no scene at all, and bakeShadowMap replaces them when the key moves.
    if (!mSun.isNull()) {
        mScene->remove(mSun);
        mEngine->destroy(mSun);
        utils::EntityManager::get().destroy(mSun);
    }
    mSun = {};
    if (mAmbient) { mScene->setIndirectLight(nullptr); mEngine->destroy(mAmbient); mAmbient = nullptr; }

    // Pools and per-scene state, back to their constructed values.
    mBoxInstances.clear();
    mBoxFadeInstances.clear();
    mBananaInstances.clear();
    mConeInstances.clear();
    mSceneryAssets.clear();
    mSceneryInstances.clear();
    mPropAssets.clear();
    mPropInstances.clear();
    mPropSpins.clear();
    mSetMovers.clear();
    mSetPaths.clear();
    mSetSkins.clear();
    mSetAssets.clear();
    mSetInstances.clear();
    mSetRowOf.clear();
    mSetFeet.clear();
    mSetLayout = kNoSetLayout;
    mScatterLayout = "[]";
    mBoxXf.clear();
    mGroundInst = nullptr; // a scene instance; sceneInstance() owns the teardown
    mBoxCollectT.clear();
    mBoxPrevAvail.clear();
    mBananaIn.clear();
    mBoxIn.clear();
    mBoxFadeIn.clear();
    mBoxGlowMats.clear(); // the box assets own them (dropAsset above) — handles only
    mConeStates.clear();
    mSignMeshes.clear();
    mRockets.clear();
    mRocketFlames.clear();
    for (Burst& b : mBursts) b = {};
    // The instances themselves are scene-scoped (sceneInstance), already
    // destroyed above — just drop the dangling handles.
    for (int bi = 0; bi < 2; bi++) { mBurstRingMats[bi] = nullptr; mBurstBallMats[bi] = nullptr; }
    mClouds.clear();
    mCloudPos.clear();
    mHaze.clear();
    mHazePos.clear();
    mBirds.clear();
    mKites.clear();
    mSmoke.clear();
    mSmokeIdSaved.clear();
    mSmokeRow = -1;
    mSmokeDrape = false;
    mShadowSpots.clear();
    mPollenMat = nullptr; // a scene-scope instance — sceneInstance() destroyed it
    mLifeMat = nullptr;
    if (mGroundTex) { mEngine->destroy(mGroundTex); mGroundTex = nullptr; }
    mCloudsOnDome = false;
    mCloudSkyInstance = nullptr;
    if (mCloudCoverage) { mEngine->destroy(mCloudCoverage); mCloudCoverage = nullptr; }
    if (mAmbFloorTex) { mEngine->destroy(mAmbFloorTex); mAmbFloorTex = nullptr; }
    mAmbFloorY.clear();
    mAmbFloorBase.clear();
    mAmbRoof.clear();
    if (mLifeTex) { mEngine->destroy(mLifeTex); mLifeTex = nullptr; }
    mGroundBands.clear();
    mHillAnchors.clear();
    mShoreFn = nullptr;
    mShoreLine.clear();
    mWetLine.clear();
    mTrack.reset();
    mHillSf = 1;
    mRoom = { 0, 0, -1, -1 };
    mTime = 0;
    mRaceTime = 0;
    mBoxScale = 1.0f;
}

TtpRenderer::~TtpRenderer() {
#if defined(__ANDROID__)
    // Prepared and never given a window: the engine still has its driver
    // thread to stop, and nothing else of this renderer was made.
    if (mPending) {
        mEngine = collectEngine();
        if (mEngine) Engine::destroy(&mEngine);
        return;
    }
#endif
    if (!mEngine) return;
    // FIRST: destroySceneTarget re-binds the present instance to the white
    // texture before freeing the scene buffer, so it must run while that
    // texture still exists (it is destroyed with the other shared textures
    // below).
    destroySceneTarget();
    destroyCellTargets();
    releaseScene();
    // The engine is going away, so no frame will ever age these out. This is
    // the one teardown that still has to pay the fence — and the only one where
    // nobody can see it.
    drainGravesBlocking();
    // The parked bodies go with the loader that made them, and only here: a
    // scene release parks, it does not destroy.
    drainBodyPool();
    // Likewise the monster pools, which outlive a scene.
    releaseMonsterPools();
    // A staged blob's unlanded reads are LEAKED on purpose, and retireStaged
    // already states the trade: the driver may still be writing into that
    // buffer and there is no tick left to complete it. The textures they were
    // reading from can simply go — the engine is going with them.
    for (auto& s : mStaged) retireStaged(*s);
    mStaged.clear();
    for (Texture* t : mTexGraves) mEngine->destroy(t);
    mTexGraves.clear();
    if (mBlendMaterial) mEngine->destroy(mBlendMaterial);
    if (mPointMaterial) mEngine->destroy(mPointMaterial);
    if (mCloudMaterial) mEngine->destroy(mCloudMaterial);
    if (mBurstMaterial) mEngine->destroy(mBurstMaterial);
    if (mGroundMaterial) mEngine->destroy(mGroundMaterial);
    if (mEsmMaterial) mEngine->destroy(mEsmMaterial);
    if (mSkidNullTex) mEngine->destroy(mSkidNullTex);
    if (mWhiteTex) mEngine->destroy(mWhiteTex);
    if (mVisMap) mEngine->destroy(mVisMap);
    if (mStructVisMap) mEngine->destroy(mStructVisMap);
    if (mRoadVisMap) mEngine->destroy(mRoadVisMap);
    if (mGlbMaterial) mEngine->destroy(mGlbMaterial);
    if (mGlbFadeMaterial) mEngine->destroy(mGlbFadeMaterial);
    if (mGlbFlatMaterial) mEngine->destroy(mGlbFlatMaterial);
    delete mResourceLoader;
    delete mStbProvider;
    if (mAssetLoader) gltfio::AssetLoader::destroy(&mAssetLoader);
    delete mNames; // outlives the loader: it holds the name components
    mNames = nullptr;
    if (mMatProvider) { mMatProvider->destroyMaterials(); delete mMatProvider; }
    if (mCellPresentScene) mEngine->destroy(mCellPresentScene);
    if (mCellQuadIB) mEngine->destroy(mCellQuadIB);
    if (mPresentView) mEngine->destroy(mPresentView);
    if (mPresentScene) mEngine->destroy(mPresentScene);
    if (mPresentCamera) {
        mEngine->destroyCameraComponent(mPresentCameraEntity);
        utils::EntityManager::get().destroy(mPresentCameraEntity);
    }
    if (mPresentQuad) {
        mEngine->destroy(mPresentQuad);
        utils::EntityManager::get().destroy(mPresentQuad);
    }
    if (mPresentVB) mEngine->destroy(mPresentVB);
    if (mPresentIB) mEngine->destroy(mPresentIB);
    if (mPresentInstance) mEngine->destroy(mPresentInstance);
    if (mPresentMaterial) mEngine->destroy(mPresentMaterial);
    for (OverlayQuad& q : mOverlayQuads) {
        mEngine->destroy(q.entity);
        utils::EntityManager::get().destroy(q.entity);
        if (q.mi) mEngine->destroy(q.mi);
    }
    mOverlayQuads.clear();
    if (mOverlayView) mEngine->destroy(mOverlayView);
    if (mOverlayScene) mEngine->destroy(mOverlayScene);
    if (mOverlayCamera) {
        mEngine->destroyCameraComponent(mOverlayCameraEntity);
        utils::EntityManager::get().destroy(mOverlayCameraEntity);
    }
    if (mOverlayVB) mEngine->destroy(mOverlayVB);
    if (mOverlayIB) mEngine->destroy(mOverlayIB);
    if (mOverlayMaterial) mEngine->destroy(mOverlayMaterial);
    if (mMaterial) mEngine->destroy(mMaterial);
    if (mLitMaterial) mEngine->destroy(mLitMaterial);
    if (mVisMaterial) mEngine->destroy(mVisMaterial);
    if (mRoadVisMaterial) mEngine->destroy(mRoadVisMaterial);
    if (mSkyMaterial) mEngine->destroy(mSkyMaterial);
    if (mCloudSkyMaterial) mEngine->destroy(mCloudSkyMaterial);
    if (mShadowMaterial) mEngine->destroy(mShadowMaterial);
    if (mCarShadowAtlas) mEngine->destroy(mCarShadowAtlas);
    mCarShadowStamps.clear();
    if (mRoadMaterial) mEngine->destroy(mRoadMaterial);
    for (View* v : mCellViews) mEngine->destroy(v);
    for (utils::Entity e : mCellCameraEntities) {
        mEngine->destroyCameraComponent(e);
        utils::EntityManager::get().destroy(e);
    }
    mEngine->destroy(mView);
    mEngine->destroy(mScene);
    mEngine->destroy(mRenderer);
    mEngine->destroy(mSwapChain);
    if (mMsaaSwapChain) mEngine->destroy(mMsaaSwapChain);
    mEngine->destroyCameraComponent(mCameraEntity);
    utils::EntityManager::get().destroy(mCameraEntity);
    Engine::destroy(&mEngine);
#if defined(__ANDROID__)
    mPlatform.reset();   // caller-owned platform, after the engine using it
#endif
}

