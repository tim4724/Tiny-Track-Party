#!/usr/bin/env bash
# Precompile the Apple TV DEVICE materials' shaders into Metal libraries.
#
#   build-metal-libraries.sh <matedit> <indir> <outdir> <tvos-min>
#
# matc writes a Metal material's shaders as MSL SOURCE, which the television
# compiles the first time each one draws. The OS caches the result per app, so
# the cost lands on a cold cache, a fresh install above all: seconds of splash
# on every new player's very first look at the game. The fork's matedit swaps
# each MSL shader for a .metallib compiled here (metal-compile.sh), and Filament
# loads a material's METAL_LIBRARY in preference to its MSL
# (Engine::Config::preferredShaderLanguage left at its default). The device
# still lowers the library to its own GPU code, which is the far smaller part.
#
# DEVICE ONLY. A library is built for one SDK; the simulator keeps the MSL set
# in <indir>, which compiles wherever it lands. Gated per blob on its MSL twin,
# matedit and both scripts, like build-materials.sh; an orphan is pruned for the
# reason that script gives.
set -euo pipefail

USAGE="usage: build-metal-libraries.sh <matedit> <indir> <outdir> <tvos-min>"
MATEDIT="${1:?$USAGE}"
INDIR="${2:?$USAGE}"
OUTDIR="${3:?$USAGE}"
TVOS_MIN="${4:?$USAGE}"
COMPILE="$(cd "$(dirname "$0")" && pwd)/metal-compile.sh"

if [ ! -x "$MATEDIT" ]; then
    echo "build-metal-libraries.sh: no matedit at $MATEDIT — build it in the pinned checkout:" >&2
    echo "    cmake --build $(cd "$(dirname "$MATEDIT")/../.." && pwd) --target matedit" >&2
    exit 1
fi
# Xcode 26 stopped bundling the Metal compiler; it is a separate component.
if ! xcrun -sdk appletvos metal --version >/dev/null 2>&1; then
    echo "build-metal-libraries.sh: no Metal toolchain — run: xcodebuild -downloadComponent MetalToolchain" >&2
    exit 1
fi

mkdir -p "$OUTDIR"
stale=()
for blob in "$INDIR"/*.filamat; do
    out="$OUTDIR/$(basename "$blob")"
    if [ ! -f "$out" ] || [ "$blob" -nt "$out" ] || [ "$MATEDIT" -nt "$out" ] \
            || [ "$0" -nt "$out" ] || [ "$COMPILE" -nt "$out" ]; then
        stale+=("$blob")
    fi
done

pruned=0
for out in "$OUTDIR"/*.filamat; do
    [ -f "$out" ] || continue
    [ -f "$INDIR/$(basename "$out")" ] && continue
    rm "$out"
    pruned=$((pruned + 1))
done

# One matedit per material, in parallel: it compiles a material's variants one
# at a time, and a material has dozens. Written beside the blob and renamed, so
# a run that dies midway leaves no fresh-looking partial for the gate to keep.
if [ ${#stale[@]} -gt 0 ]; then
    printf '%s\0' "${stale[@]}" | xargs -0 -P "$(sysctl -n hw.ncpu)" -n 1 sh -c \
        'out="$2/$(basename "$5")"
         "$1" -i "$5" -o "$out.tmp" -t metal external-compile -- "$3" "$4" >/dev/null \
           && mv "$out.tmp" "$out" || { rm -f "$out.tmp"; exit 1; }' \
        _ "$MATEDIT" "$OUTDIR" "$COMPILE" "$TVOS_MIN"
fi
echo "==> metal libraries -> $OUTDIR: ${#stale[@]} compiled, $pruned orphans pruned"
