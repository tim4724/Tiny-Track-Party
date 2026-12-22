#!/bin/bash
# The film engine: python3 patch.py, then the wasm next to it (dusk/engine/). About 20 s. Touches nothing outside scripts/film/dusk.
set -e; cd "$(dirname "$0")/../../.."; source native/filament.pin; source ~/emsdk/emsdk_env.sh >/dev/null 2>&1
python3 scripts/film/dusk/patch.py
emcmake cmake -S scripts/film/dusk/native -B scripts/film/dusk/build -G Ninja -DCMAKE_BUILD_TYPE=Release -DFILAMENT_SDK=$HOME/Projects/filament-${FILAMENT_COMMIT:0:12}/out/wasm-release/filament >/dev/null 2>&1
cmake --build scripts/film/dusk/build --target ttp_runtime_web --parallel 6 2>&1 | grep -E "error|FAILED|Linking" || true
mkdir -p scripts/film/dusk/engine; cp scripts/film/dusk/build/ttp_runtime.{mjs,wasm} scripts/film/dusk/engine/; ls -la scripts/film/dusk/engine
