// Standalone setGeometryAt benchmark. Link against the Filament target.
// No frames or draws. The timed interval excludes handle validation and setup.
#include "RenderPrimitive.h"

#include "details/Engine.h"

#include <filament/Engine.h>
#include <filament/IndexBuffer.h>
#include <filament/RenderableManager.h>
#include <filament/VertexBuffer.h>

#include <utils/EntityManager.h>

#include <array>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>

using namespace filament;
using Clock = std::chrono::steady_clock;

namespace {

constexpr int BATCH = 512;
constexpr int SAMPLES = 21;
constexpr int WARMUP = 5;
constexpr auto TRIANGLES = RenderableManager::PrimitiveType::TRIANGLES;

enum class Case { INDEXED, NON_INDEXED, SHARED, SWITCH_BUFFER };

struct Sample {
    double submitUs, drainedUs;
};

template<Case CASE>
void measure(Engine& engine, const char* name) {
    auto& rcm = engine.getRenderableManager();
    auto& em = engine.getEntityManager();
    auto const e = em.create();
    auto* vb = VertexBuffer::Builder().vertexCount(6).bufferCount(1)
            .attribute(VertexAttribute::POSITION, 0, VertexBuffer::AttributeType::FLOAT3)
            .build(engine);
    auto const newIndices = [&]() {
        return IndexBuffer::Builder().indexCount(6)
                .bufferType(IndexBuffer::IndexType::USHORT).build(engine);
    };
    auto* ib = newIndices();
    auto* other = newIndices();
    RenderableManager::Builder builder(CASE == Case::SHARED ? 2 : 1);
    builder.boundingBox({{ 0, 0, 0 }, { 1, 1, 1 }});
    if constexpr (CASE == Case::NON_INDEXED) {
        builder.geometry(0, TRIANGLES, vb, 0, 6);
    } else {
        builder.geometry(0, TRIANGLES, vb, ib, 0, 6);
    }
    if constexpr (CASE == Case::SHARED) {
        builder.geometry(1, TRIANGLES, vb, ib, 0, 6);
    }
    if (builder.build(engine, e) != RenderableManager::Builder::Success) std::abort();
    auto const ri = rcm.getInstance(e);
    auto const update = [&](int i) {
        size_t const start = (i & 1) ? 0 : 3;
        if constexpr (CASE == Case::NON_INDEXED) {
            rcm.setGeometryAt(ri, 0, TRIANGLES, vb, start, 6 - start);
        } else {
            auto* next = (CASE == Case::SWITCH_BUFFER && start) ? other : ib;
            rcm.setGeometryAt(ri, 0, TRIANGLES, vb, next, start, 6 - start);
        }
    };

    // Count replacements separately so the timed loop only uses the public API.
    auto const& p = downcast(rcm).getRenderPrimitives(ri, 0)[0];
    int changes = 0;
    for (int i = 0; i < BATCH; ++i) {
        auto const prev = p.getHwHandle();
        update(i);
        size_t const start = (i & 1) ? 0 : 3;
        if (!p.getHwHandle() || p.getOffset() != start || p.getCount() != 6 - start ||
                p.isIndexed() != (CASE != Case::NON_INDEXED)) std::abort();
        changes += p.getHwHandle() != prev;
    }
    engine.flushAndWait();

    std::array<Sample, SAMPLES> samples;
    for (int s = -WARMUP; s < SAMPLES; ++s) {
        auto const begin = Clock::now();
        for (int i = 0; i < BATCH; ++i) update(i);
        auto const submitted = Clock::now();
        engine.flushAndWait();
        auto const drained = Clock::now();
        if (s >= 0) {
            using Us = std::chrono::duration<double, std::micro>;
            samples[s] = { Us(submitted - begin).count(), Us(drained - begin).count() };
        }
    }
    for (auto const& sample : samples) {
        std::printf("sample,%s,%d,%d,%.3f,%.3f\n", name, BATCH, changes,
                sample.submitUs, sample.drainedUs);
    }

    rcm.destroy(e);
    em.destroy(e);
    engine.destroy(other);
    engine.destroy(ib);
    engine.destroy(vb);
    engine.flushAndWait();
}

} // namespace

int main(int argc, char** argv) {
    if (argc != 3) return 1;
    auto backend = Engine::Backend::NOOP;
    if (!std::strcmp(argv[1], "gl")) backend = Engine::Backend::OPENGL;
    else if (!std::strcmp(argv[1], "metal")) backend = Engine::Backend::METAL;
    else if (!std::strcmp(argv[1], "vk")) backend = Engine::Backend::VULKAN;
    else if (std::strcmp(argv[1], "noop")) return 1;
    Engine* engine = Engine::create(backend);
    if (!engine || engine->getBackend() != backend) return 2;
    if (!std::strcmp(argv[2], "indexed")) {
        measure<Case::INDEXED>(*engine, argv[2]);
    } else if (!std::strcmp(argv[2], "nonindexed")) {
        measure<Case::NON_INDEXED>(*engine, argv[2]);
    } else if (!std::strcmp(argv[2], "shared")) {
        measure<Case::SHARED>(*engine, argv[2]);
    } else if (!std::strcmp(argv[2], "switch")) {
        measure<Case::SWITCH_BUFFER>(*engine, argv[2]);
    } else {
        Engine::destroy(&engine);
        return 1;
    }
    Engine::destroy(&engine);
}
