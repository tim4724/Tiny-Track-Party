#!/usr/bin/env bash
# Build the browser engine — libttp-sim + libttp-party + libttp-renderer behind
# ttp_runtime.h / ttp_party.h / ttp_display.h — to one ES6 wasm module, and copy
# it plus the compiled materials into public/display/engine/native/.
#
# The artifacts are CHECKED IN (like the fdlibm blob in public/display/engine/
# math.js): the no-build preview deploy serves them straight from the repo, and
# the display's Native* adapters + tests/{runtime,party}-abi.test.js load them.
# Rebuild and commit whenever native/ changes — tests/native-artifact.test.js
# compares the stamped source hash and fails when they drift.
#
# Layers, each produced on demand and then reused:
#   1. emsdk        — pinned emscripten toolchain (~/emsdk unless EMSDK_DIR)
#   2. Filament SDK — the fork commit pinned in native/filament.pin (carrying
#                     our tvOS + newer-clang patches), resolved by
#                     scripts/filament-checkout.sh into a version-addressed
#                     checkout, built for wasm and installed to
#                     out/wasm-release/filament
#   3. materials    — compiled with the FORK'S OWN matc (never a system matc:
#                     .filamat blobs are MATERIAL_VERSION-locked to the tree)
#   4. the module   — native/ configured with -DFILAMENT_SDK
#
# Env: FILAMENT_SRC (override; must sit at the pinned commit), EMSDK_DIR.
#
# The strict-FP flags (-ffp-contract=off / -fno-builtin, applied by CMake to the
# sim targets) are the determinism contract — never add fast-math.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
BUILD="$ROOT/native/build/web"
APP_CLIP_CAPTURE=OFF
if [[ $# -eq 1 && "$1" == --app-clip-capture ]]; then
    APP_CLIP_CAPTURE=ON
    BUILD="$ROOT/native/build/web-app-clip"
elif [[ $# -ne 0 ]]; then
    echo "usage: $0 [--app-clip-capture]" >&2
    exit 2
fi
# shellcheck disable=SC1091
source "$ROOT/native/scripts/filament-checkout.sh"   # sets FILAMENT_SRC + FILAMENT_COMMIT
require_local_install wasm-
EMSDK_DIR="${EMSDK_DIR:-${EMSDK:-$HOME/emsdk}}"
EMSDK_VERSION="6.0.9"   # 6.0.4 was the first green build (2026-07-24); bump deliberately, and REBUILD the Filament wasm SDK with it
OUTDIR="$ROOT/public/display/engine/native"

# --- 1. emsdk ---------------------------------------------------------------
if [ ! -x "$EMSDK_DIR/emsdk" ]; then
    git clone https://github.com/emscripten-core/emsdk.git "$EMSDK_DIR"
fi
"$EMSDK_DIR/emsdk" install "$EMSDK_VERSION" > /dev/null
"$EMSDK_DIR/emsdk" activate "$EMSDK_VERSION" > /dev/null
# shellcheck disable=SC1091
source "$EMSDK_DIR/emsdk_env.sh" > /dev/null 2>&1

# --- 2. Filament wasm SDK ---------------------------------------------------
SDK="$FILAMENT_SRC/out/wasm-release/filament"
MATC="$FILAMENT_SRC/out/cmake-release/tools/matc/matc"
if [ ! -f "$SDK/include/filament/Engine.h" ] || [ ! -x "$MATC" ]; then
    echo "==> building the Filament wasm SDK (once; this is the slow part)"
    (cd "$FILAMENT_SRC" && ./build.sh -p wasm release)
    (cd "$FILAMENT_SRC" && ninja -C out/cmake-wasm-release install > /dev/null)
fi

# The renderer calls the meshoptimizer every SDK slice links, through a header
# vendored because no SDK installs it (native/vendor/meshoptimizer/VENDOR.md).
# Its API has C linkage, so a header that drifted from the library would still
# link: hold it to the pinned checkout's copy here, where that copy exists.
if ! cmp -s "$FILAMENT_SRC/third_party/meshoptimizer/src/meshoptimizer.h" \
        "$ROOT/native/vendor/meshoptimizer/meshoptimizer.h"; then
    echo "native/vendor/meshoptimizer/meshoptimizer.h differs from the pinned Filament's; re-vendor it (VENDOR.md)" >&2
    exit 1
fi

build_module() {
    emcmake cmake -S "$ROOT/native" -B "$BUILD" -G Ninja \
        -DCMAKE_BUILD_TYPE=Release -DFILAMENT_SDK="$SDK" \
        -DTTP_APP_CLIP_CAPTURE="$APP_CLIP_CAPTURE" > /dev/null
    cmake --build "$BUILD" --target ttp_runtime_web --parallel
}

if [[ "$APP_CLIP_CAPTURE" == ON ]]; then
    # The banner uses the existing materials. Keep its renderer in the separate
    # build directory so the capture cannot replace the game's web artifact.
    build_module
    exit
fi

# The licence texts the binary owes to the two pinned toolchains, regenerated
# here because this is where both checkouts exist; commit them with the wasm
# (public/assets/licenses/SOURCES.md).
node "$ROOT/scripts/gen-upstream-licenses.mjs"

# --- 3. materials -----------------------------------------------------------
# opengl/mobile, via the shared compiler script — an Android TV build wants the
# SAME two arguments (GLES3 is GLES3), tvOS wants -a metal.
"$ROOT/native/scripts/build-materials.sh" "$MATC" "$OUTDIR" opengl mobile

# --- 4. the module ----------------------------------------------------------
build_module

cp "$BUILD/ttp_runtime.mjs" "$BUILD/ttp_runtime.wasm" "$OUTDIR/"

# Stamp WHICH sources these artifacts came from. tests/native-artifact.test.js
# recomputes the hash and fails if the checked-in wasm is older than native/ —
# the one way a native-only game can ship an engine conformance never saw.
HASH="$(node "$ROOT/native/scripts/runtime-source-hash.mjs")"
EMCC_VERSION="$(emcc --version | head -1)"
cat > "$OUTDIR/BUILD_STAMP.json" <<JSON
{
  "sourceHash": "$HASH",
  "filament": "$FILAMENT_COMMIT",
  "emcc": "$EMCC_VERSION",
  "note": "sourceHash covers every file feeding ttp_runtime_web (native/scripts/runtime-source-hash.mjs). Rebuild with native/scripts/build-runtime-web.sh after touching native/."
}
JSON

echo "==> $OUTDIR:"
ls -la "$OUTDIR" | awk 'NR>1 {print "    " $5 "\t" $9}'
