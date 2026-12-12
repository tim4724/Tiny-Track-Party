# Reproducing the draw-range measurements

The [candidate patch](../filament-draw-range.patch) contains the engine change and a regression test. The [PR draft](../filament-draw-range.md) and [benchmark comment](../filament-draw-range-comment.md) summarize the results. The benchmark in this directory is a separate review aid.

## Environment

All saved runs used upstream Filament `e0f90eb519105fa148c750c0f771fce2404043ed` in Release mode with threading enabled. No game code or assets were loaded.

| CSV prefix | Device | System | Toolchain | Backends |
|---|---|---|---|---|
| `stick` | Fire TV Stick 4K (AFTMM) | Android API 25, armeabi-v7a | NDK 30.0.16248370 | OpenGL ES |
| `streamer` | Google TV Streamer | Android API 34, armeabi-v7a | NDK 30.0.16248370 | Vulkan, OpenGL ES |
| `mac` | Apple M1 Max | macOS 27.2.1, arm64 | Apple Clang 21.0.0 | Metal, OpenGL, NOOP |

The NOOP run is a software control. The Fire TV linker printed an unsupported `DT_FLAGS_1` warning on both builds. Every measured process exited successfully and produced the expected samples.

## Measurements

I compared Release builds at `e0f90eb51910` with and without this change.
For a single owner, **512 range updates replaced the hardware handle 512
times before and zero times after** for both indexed and non-indexed
geometry. Indexed submission time fell by 66–69% across the five hardware
configurations below. Each saw a lower submission time in all ten pairs.

Median elapsed time in microseconds for 512 indexed updates, before → after.

| Device | Backend | Submit only | Submit + flush and wait |
|---|---|---:|---:|
| Fire TV Stick 4K | OpenGL ES | 297.77 → 91.54 | 1,838.08 → 106.23 |
| Google TV Streamer | OpenGL ES | 241.46 → 77.62 | 1,376.35 → 102.38 |
| Google TV Streamer | Vulkan | 243.65 → 77.54 | 381.62 → 99.27 |
| Apple M1 Max | OpenGL | 19.44 → 6.06 | 306.04 → 13.50 |
| Apple M1 Max | Metal | 18.04 → 6.08 | 74.52 → 56.96 |

Both timers start before the first call. The last column ends after one
`Engine::flushAndWait()`. The benchmark submits no draws. These timings
measure the cost of the updates and do not predict frame rate.

**Controls and trade-off.** When a second primitive held the same cache
entry, both builds reused the handle on every update and median submit
times stayed within 1%. Alternating between two different index buffers
replaced the handle every time in both builds. That case was slower to
submit on Metal in all ten pairs, from 17.90 to 19.19 µs per batch (+7.2%).
Including the wait, the Metal median went from 74.67 to 82.06 µs.

## What the benchmark measures

`draw_range.cpp` uses the public `RenderableManager::setGeometryAt` overloads. A single renderable starts with six vertices and, where applicable, six indices. Each batch alternates between (offset 3, count 3) and (offset 0, count 6) on one primitive with fixed topology. The four cases run in separate processes.

| Case | What changes | Expected handle replacements per 512 calls, before → after |
|---|---|---:|
| indexed | Offset and count, one owner | 512 → 0 |
| nonindexed | Same update without an index buffer | 512 → 0 |
| shared | Same indexed update while a second primitive holds the same key | 0 → 0 |
| switch | Alternate two index buffers as well as the range | 512 → 512 |

Before timing, the benchmark checks the offset, count and indexed flag after each call and counts handle changes using Filament's internal accessors. The timed loop excludes those checks and all setup, logging and teardown. It submits no draws.

Each process discards five warm-up batches and records 21 batches. Each batch starts with the previous work drained and records two elapsed times from the same start using `steady_clock`.

- **Submit** ends when the 512th setter returns. It includes any stalls on the calling thread.
- **Drained** ends after one `Engine::flushAndWait()`. It includes submission and synchronization. This exposes deferred backend work. The intervals overlap, so do not sum them.

The runner discards one process pair per case, then alternates baseline-first and patch-first over ten pairs. The CSVs contain the median of the 21 batches for each process, in microseconds, plus the observed replacement count. The reported times are medians of those ten process medians. Percentage changes use the ratio of the two medians. The paired win count compares each run only with its partner. A batch stresses the setter in isolation. Real frames can overlap backend work and typically have far fewer changes.

## Rebuild

Use a clean Filament worktree at `e0f90eb519105fa148c750c0f771fce2404043ed`. Set `BENCH` to the absolute path of this directory and run the commands from the Filament root. The extra CMake target is local to this benchmark.

```sh
cp "$BENCH/draw_range.cpp" filament/benchmark/
cat >> filament/benchmark/CMakeLists.txt <<'CMAKE'

add_executable(draw_range draw_range.cpp)
target_link_libraries(draw_range PRIVATE filament)
target_compile_options(draw_range PRIVATE ${COMPILER_FLAGS})
CMAKE
./build.sh -p desktop release draw_range
cp out/cmake-release/filament/benchmark/draw_range out/range-base
git apply "$BENCH/../filament-draw-range.patch"
ninja -C out/cmake-release draw_range
cp out/cmake-release/filament/benchmark/draw_range out/range-patch
python3 "$BENCH/compare.py" out/metal.csv --backend metal \
    --base out/range-base --patch out/range-patch
```

Use `gl`, `vk`, `metal` or `noop` as supported by the host. A run requires a fresh output filename. The benchmark checks the selected backend and fails if the engine falls back. To run the regression separately after applying the patch, use the Debug build.

```sh
./build.sh -p desktop debug test_filament
out/cmake-debug/filament/test/test_filament \
    --gtest_filter=SceneCacheTest.ChangingOnlyDrawRangeReusesRenderPrimitive
```

On this Mac the Vulkan shutdown test required `DYLD_FALLBACK_LIBRARY_PATH=/opt/homebrew/lib:/usr/local/lib:/usr/lib` and `VK_DRIVER_FILES=/opt/homebrew/etc/vulkan/icd.d/MoltenVK_icd.json` in the test process. Both builds initially aborted that test without the Vulkan loader.

For Android use the same local CMake target. Start with the unpatched engine, Filament's host tools in `out/prebuilt-tools-release`, the NDK installed under an exported `ANDROID_HOME` and `SERIAL` set to an authorized device. The measured TVs both use 32-bit ARM userspace. Adapt the toolchain for other devices.

```sh
out=out/cmake-android-release-arm7
cmake -G Ninja -B "$out" -S . -DCMAKE_BUILD_TYPE=Release \
    -DFILAMENT_IMPORT_PREBUILT_EXECUTABLES_DIR=out/prebuilt-tools-release \
    -DCMAKE_TOOLCHAIN_FILE="$PWD/build/toolchain-arm7-linux-android.cmake" \
    -DFILAMENT_NDK_VERSION=30.0.16248370 -DFILAMENT_SUPPORTS_VULKAN=ON \
    -DFILAMENT_ENABLE_FGVIEWER=OFF -DFILAMENT_ENABLE_MATDBG=OFF \
    -DFILAMENT_SUPPORTS_WEBGPU=OFF
ninja -C "$out" draw_range
cp "$out/filament/benchmark/draw_range" "$out/range-base"
git apply "$BENCH/../filament-draw-range.patch"
ninja -C "$out" draw_range
cp "$out/filament/benchmark/draw_range" "$out/range-patch"
remote=$(adb -s "$SERIAL" shell mktemp -d /data/local/tmp/drawrange.XXXXXX)
adb -s "$SERIAL" push "$out/range-base" "$out/range-patch" "$remote/"
python3 "$BENCH/compare.py" "$out/gl.csv" --backend gl --serial "$SERIAL" \
    --base "$remote/range-base" --patch "$remote/range-patch"
```

The recorded runs linked the same benchmark object and upstream Release libraries twice, placing the original or revised `RenderPrimitive.cpp` object before the static library. The instructions above rebuild the target after applying the patch for the same source comparison.

## Inspect the saved results

```sh
for file in "$BENCH"/results/*.csv; do
    python3 "$BENCH/compare.py" "$file"
done
```
