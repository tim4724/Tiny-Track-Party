#!/usr/bin/env bash
# Build the Apple TV app, engine and bundle included.
#
#   build.sh [device|simulator]                 # Debug (default: device)
#   build.sh release [install [--device UDID]] # local Release for Apple TV
#
# It used to ASSUME its two prerequisites — the static library and the staged
# bundle — on the grounds that each fails with a pointer here when missing. They
# do when missing; they say nothing when merely STALE, which is the case that
# actually happens. prepare.sh now runs them in the order they require, on every
# build — every step is incremental, so a warm tree barely notices, and the
# failure mode is gone rather than left to a rule someone has to remember.
#
# A device build signs with the keychain's own Apple Development certificate —
# the team id is the OU field of that cert, so any machine that can sign at all
# can answer it (same derivation as scripts/capture-shots-tvos.mjs, and the same
# TTP_DEVELOPMENT_TEAM override for a keychain with several teams). The
# simulator runs unsigned.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
TVOS="$(cd "$HERE/.." && pwd)"
# shellcheck source=lib.sh
source "$HERE/lib.sh"

usage() {
  echo "usage: build.sh [device|simulator] | release [install [--device UDID]]" >&2
  exit 2
}

WHICH="${1:-device}"
CONFIG=Debug
INSTALL=false
UDID=""
if [ "$WHICH" = release ]; then
  WHICH=device
  CONFIG=Release
  if [ "$#" -gt 1 ]; then
    [ "$2" = install ] || usage
    INSTALL=true
    if [ "$#" -gt 2 ]; then
      [ "$#" -eq 4 ] && [ "$3" = --device ] && [[ "$4" =~ ^[[:xdigit:]][[:xdigit:]-]*$ ]] || usage
      UDID="$4"
    fi
  fi
elif [ "$#" -gt 1 ]; then
  usage
fi

BUILD_ARGS=()
case "$WHICH" in
  device)
    DEST="generic/platform=tvOS"
    TEAM="$(development_team)"
    if [ -z "$TEAM" ]; then
      echo "build.sh: no Apple Development certificate — set TTP_DEVELOPMENT_TEAM=<team id>, or build 'simulator'" >&2
      exit 1
    fi
    BUILD_ARGS=("DEVELOPMENT_TEAM=$TEAM" "CODE_SIGNING_ALLOWED=YES" "-allowProvisioningUpdates")
    if [ "$CONFIG" = Release ]; then
      # Only the local build overrides the App Store profiles for the app and
      # Top Shelf. The tag workflow archives with project.yml's signing intact.
      BUILD_ARGS+=("CODE_SIGN_STYLE=Automatic" "CODE_SIGN_IDENTITY=Apple Development"
                   "PROVISIONING_PROFILE_SPECIFIER=")
      # Use the product from this checkout even with other worktrees in DerivedData.
      PRODUCTS="$TVOS/Generated/Release-appletvos"
      BUILD_ARGS+=("CONFIGURATION_BUILD_DIR=$PRODUCTS")
    fi
    ;;
  simulator)
    DEST="generic/platform=tvOS Simulator"
    BUILD_ARGS=("CODE_SIGNING_ALLOWED=NO")
    ;;
  *) usage ;;
esac

"$HERE/prepare.sh" "$WHICH"

PROJECT="$TVOS/TinyTrackParty.xcodeproj"
if "$INSTALL"; then
  if [ -n "$UDID" ]; then
    DEST="platform=tvOS,id=$UDID"
  else
    DEST="$(resolve_destination "$PROJECT" TinyTrackParty device --unique)"
    UDID="${DEST##*id=}"
  fi
fi

# The build tag the DEBUG lobby shows (LobbyView), so the TV itself answers
# "which commit is this?" — a stale install otherwise looks identical to a
# fresh one. AFTER prepare.sh, which wipes Generated/assets while staging;
# nothing but this line writes the file.
printf '%s%s\n' "$(git -C "$TVOS" rev-parse --short HEAD)" \
  "$(git -C "$TVOS" diff --quiet HEAD 2>/dev/null || echo '-dirty')" \
  > "$TVOS/Generated/assets/version.txt"

xcodebuild -project "$PROJECT" -scheme TinyTrackParty -configuration "$CONFIG" \
  -destination "$DEST" -quiet build "${BUILD_ARGS[@]}"

if "$INSTALL"; then
  APP="$PRODUCTS/TinyTrackParty.app"
  cmp "$TVOS/Generated/assets/version.txt" "$APP/assets/version.txt"
  echo "==> Installing Release $(cat "$APP/assets/version.txt") on Apple TV $UDID"
  xcrun devicectl device install app --device "$UDID" "$APP"
fi
