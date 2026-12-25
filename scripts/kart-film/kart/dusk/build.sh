#!/bin/bash
# The film engine: python3 patch.py, then the wasm next to it (dusk/engine/). About 20 s. Touches nothing outside scratch/kart/dusk.
set -e; cd "$(dirname "$0")/../../.."; source native/filament.pin; source ~/emsdk/emsdk_env.sh >/dev/null 2>&1
python3 scratch/kart/dusk/patch.py
emcmake cmake -S scratch/kart/dusk/native -B scratch/kart/dusk/build -G Ninja -DCMAKE_BUILD_TYPE=Release -DFILAMENT_SDK=$HOME/Projects/filament-${FILAMENT_COMMIT:0:12}/out/wasm-release/filament >/dev/null 2>&1
cmake --build scratch/kart/dusk/build --target ttp_runtime_web --parallel 6 2>&1 | grep -E "error|FAILED|Linking" || true
mkdir -p scratch/kart/dusk/engine; cp scratch/kart/dusk/build/ttp_runtime.{mjs,wasm} scratch/kart/dusk/engine/; ls -la scratch/kart/dusk/engine
