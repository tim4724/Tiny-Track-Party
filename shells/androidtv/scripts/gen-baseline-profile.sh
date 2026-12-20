#!/usr/bin/env bash
# Regenerate the app's baseline + startup profile on the connected box, into
# app/src/release/generated/baselineProfiles/ (committed). The journeys are
# baselineprofile/src/main/.../BaselineProfileGenerator.kt.
#
#   shells/androidtv/scripts/gen-baseline-profile.sh
#
# It builds the engine first (the generator drives a real build of the app) and
# takes the box for several minutes: follow the shared-box rule in the shell's
# CLAUDE.md before running it. It leaves the generator's own build of the app
# installed, so reinstall what you meant to have on the box afterwards.
#
# KEEP THE APKS INSTALLED, or the box loses the app's DATA: AGP's connected
# tests uninstall the tested app after the run, which takes the cup progression
# with it (the one thing in there that does not rebuild itself).
#
# A REFUSED INSTALL (an app signed with another key, say) is no failure to Gradle,
# which then deletes the committed profiles and exits 0. So they are set aside first,
# and come back unless the run wrote both of them anew.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
SHELL_DIR="$(cd "$HERE/.." && pwd)"
ROOT="$(cd "$SHELL_DIR/../.." && pwd)"

# shellcheck disable=SC1091
source "$HERE/android-sdk.sh"
ADB="${ADB:-${ANDROID_HOME:-$HOME/Library/Android/sdk}/platform-tools/adb}"
# shellcheck disable=SC1091
source "$HERE/android-device.sh"

"$ROOT/native/scripts/build-runtime-android.sh" "${TTP_ABI:-both}"

PROFILES="$SHELL_DIR/app/src/release/generated/baselineProfiles"
KEPT="$(mktemp -d)/baselineProfiles"
mv "$PROFILES" "$KEPT"
trap '[ ! -d "$KEPT" ] || { rm -rf "$PROFILES"; mv "$KEPT" "$PROFILES"; }' EXIT

# ANDROID_SERIAL is what keeps Gradle's connected tests to ONE device: without
# it they install on every attached one, which here is someone else's box.
( cd "$SHELL_DIR" && ANDROID_SERIAL="$SERIAL" ./gradlew :app:generateReleaseBaselineProfile \
    -Pandroid.injected.androidTest.leaveApksInstalledAfterRun=true )

[ -s "$PROFILES/baseline-prof.txt" ] && [ -s "$PROFILES/startup-prof.txt" ] \
  || { echo "no profile was generated on $SERIAL; the committed ones are kept (was the install refused?)" >&2; exit 1; }
rm -rf "$KEPT"

git -C "$ROOT" status --short -- "$SHELL_DIR/app/src/release/generated"
