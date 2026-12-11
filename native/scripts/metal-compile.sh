#!/usr/bin/env bash
# matedit's external-compile callback: one MSL shader -> one Apple TV .metallib.
#
#   metal-compile.sh <in.metal> <out.metallib> <stage> <platform> <tvos-min>
#
# Called only by build-metal-libraries.sh. Fast math stays at the compiler's
# default (on), which is what Filament asks for when it compiles the same MSL
# on the device (MetalShaderCompiler: fastMathEnabled = YES), so a library
# draws what the source did. The deployment target must not exceed the app's:
# a library built for a newer tvOS loads, then fails to yield its function.
# -w: matc's MSL carries unused constants by the hundred.
set -euo pipefail

air="${2%.metallib}.air"
trap 'rm -f "$air"' EXIT
xcrun -sdk appletvos metal -c -w -mtvos-version-min="$5" "$1" -o "$air"
xcrun -sdk appletvos metallib "$air" -o "$2"
