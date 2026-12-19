#!/usr/bin/env bash
# Assemble shells/androidtv/app/src/main/assets/ — everything the APK bundles,
# copied from the one place each thing is authored.
#
# A COPY rather than a symlink into ../../public, deliberately and for the same
# reason the tvOS script gives: that directory holds bakes, per-platform sets and
# turntable strips this app has no use for, so pointing the packager at it would
# ship whatever lands there next. Staging makes what ships a list rather than an
# accident.
#
# WHAT SHIPS (the copy below is the list, and the script prints its own total at
# the end rather than stating one here that the next asset would falsify):
#   toycar/     GLB + PNG — the renderer's whole model kit
#   toycar/thumbs/  the lobby's 2D car stills
#   pit-pass/   car stills, cup and track miniatures, the lobby photo, tv/ twins
#   audio/cues/ WAV + manifest — pre-baked; the shell only plays them
#   audio/engine_loop.ogg — the one passthrough voice with live DSP
#   audio/music/ the race-music catalogue, ~62 MB (see below)
#   items/      the four shared item SVGs
#   materials/  the .filamat blobs, COMMITTED, not built here — see below
#   design-tokens.json
#   legal/      the attribution list + the license texts the build owes
#
# THE MUSIC SHIPS, and it used to be the one thing here that did not. Streaming
# it leaned on an argument that does not survive inspection: yes, the origin is
# already a hard dependency (the join QR and the controller page — shells.md's
# base-URL item), but that dependency is a PAGE LOAD at the start of a night,
# and this one is a continuous stream for the length of every race. A TV app
# can just carry its own music. Bundling costs no ABI change:
# `audio.cc`'s SONG table bakes an ORIGIN-ABSOLUTE path with its `.mp3`
# extension, and AudioDevice.startMusic resolves that same string locally FIRST
# and falls back to `baseUrl + file`. So a build that stages no music still
# plays; it just streams like it used to.
#
# It is ~62 MB rather than the 81 MB it was, because SOURCES.json now encodes at
# `-q:a 7`. That is a plain bitrate change with the extension untouched, so no
# corpus moved. Read its `note` before lowering it further: q9 saves another
# 15 MB and passes every gate in this tree while quietly deleting everything
# above 15 kHz.
#
# NO noCompress KNOB IS NEEDED. aapt2 already refuses to deflate `.mp3` (its
# built-in extension list, the same one that keeps the cue `.wav`s mappable), so
# `assets.openFd` hands back a real offset+length. If that ever changes, openFd
# throws and the URL fallback above catches it — degraded, not broken.
#
# TWO THINGS ARE EASIER HERE THAN ON tvOS, and both are worth knowing rather
# than rediscovering:
#
#   MATERIALS ARE ALREADY BUILT. build-materials.sh's default is `opengl mobile`,
#   which is what the web ships and what this wants — GLES3 is GLES3 — so these
#   are the SAME BYTES the browser loads, copied out of the committed artifact
#   directory. There is no matc in this pipeline at all. tvOS is the one leg
#   that needs its own set, because Metal.
#
#   THE ENGINE LOOP NEEDS NO TRANSCODE. It ships as Ogg Vorbis, which no Apple
#   platform can decode (there is no Core Audio codec for it, so the tvOS script
#   shells out to ffmpeg and pays ~1 MB for PCM). Android decodes Vorbis
#   natively, like a browser, so the authored file ships as authored.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
SHELL_DIR="$(cd "$HERE/.." && pwd)"
ROOT="$(cd "$SHELL_DIR/../.." && pwd)"
OUT="$SHELL_DIR/app/src/main/assets"
MATERIALS="$ROOT/public/display/engine/native"

say() { printf '==> %s\n' "$*"; }

if [ -z "$(ls "$MATERIALS"/*.filamat 2>/dev/null)" ]; then
  echo "stage-assets.sh: no .filamat under $MATERIALS" >&2
  echo "  They are CHECKED IN (root CLAUDE.md rule 6). If they are missing," >&2
  echo "  run native/scripts/build-runtime-web.sh — not a per-platform build." >&2
  exit 1
fi

rm -rf "$OUT"
mkdir -p "$OUT/toycar/Textures" "$OUT/toycar/thumbs" "$OUT/audio/cues" \
         "$OUT/materials" "$OUT/items"

# The model kit. Textures/ keeps its subdirectory because the name IS the lookup
# key: gltfio resolves an external texture by the exact URI authored in the GLB
# ("Textures/colormap.png"), and the shell provides bytes under that same string.
#
# ONLY THE LITE TIER'S MODELS: this box draws lite (ttp/detail.h), where a
# model with a <model>-lite.glb beside it is drawn from that file and its full
# build is never asked for (ttp/theme.h lite_models). TTP_STAGE_TIERS=all
# stages both, for a bench that prices the other tier here
# (`npm run perf:race -- --platform androidtv --detail full`).
for glb in "$ROOT/public/assets/toycar"/*.glb; do
  if [ "${TTP_STAGE_TIERS:-}" != all ] && [ -f "${glb%.glb}-lite.glb" ]; then continue; fi
  cp "$glb" "$OUT/toycar/"
done
cp "$ROOT/public/assets/toycar/Textures"/*.png "$OUT/toycar/Textures/"

# Each car's front-3/4 HERO STILL — what makes a lobby seat show the car the
# player actually picked rather than a shape standing in for one. The 24-frame
# turntable strips (`.strip.webp`, so the *.png skips them) are left behind for
# the reason the tvOS script gives: bundle bytes to make seats rotate behind a
# board nobody is looking at yet.
cp "$ROOT/public/assets/toycar/thumbs"/*.png "$OUT/toycar/thumbs/"

# The Pit Pass pictures: car stills, cup and track miniatures, the lobby photo and
# the PNG twins of the vector art (npm run bake:pit-pass-tv). Copied as authored;
# PitArt decodes them downsampled. The turntable sheets (.strip.webp) stay
# behind: one is about 28 MiB decoded.
mkdir -p "$OUT/pit-pass/tracks" "$OUT/pit-pass/tv"
for still in "$ROOT/public/assets/pit-pass"/vehicle-*.webp; do
  case "$still" in *.strip.webp) continue;; esac
  cp "$still" "$OUT/pit-pass/"
done
cp "$ROOT/public/assets/pit-pass"/{beach,snow,backyard,canyon,rooftop,riptide}.webp "$OUT/pit-pass/"
cp "$ROOT/public/assets/pit-pass/tracks"/*.webp "$OUT/pit-pass/tracks/"
cp "$ROOT/public/assets/pit-pass/tv"/* "$OUT/pit-pass/tv/"

# The item icons, as the SHARED SVGs byte for byte (ledger item 11). The two CSS
# custom properties they are recoloured through (--icon-accent from
# ttp_theme_boost_icon, --icon-car from the car model's body tone) are
# substituted at runtime; a pre-baked PNG per (biome x car) would be a second
# source for the artwork these replaced.
cp "$ROOT/public/assets/items"/*.svg "$OUT/items/"

# The cues and their manifest — which carries each cue's detune spread. The
# jitter is the PLAYER's job by design (the bake froze it at 1.0), so the
# manifest is not optional decoration.
cp "$ROOT/public/assets/audio/cues"/*.wav "$OUT/audio/cues/"
cp "$ROOT/public/assets/audio/cues/manifest.json" "$OUT/audio/cues/"

# The engine voice, as authored. See the header for why there is no ffmpeg here.
cp "$ROOT/public/assets/audio/engine_loop.ogg" "$OUT/audio/"
cp "$ROOT/public/assets/audio/engine_loop.LICENSE.txt" "$OUT/audio/"

# The race music. The directory name is the lookup key the same way Textures/ is:
# the shell strips the leading "/assets/" off `audio.cc`'s baked path and asks
# the AssetManager for what is left, so this has to land at audio/music/<name>.
# CREDITS.txt travels with it because CC-BY attribution is a licence obligation
# and the long-form text is part of the asset, not documentation about it.
mkdir -p "$OUT/audio/music"
cp "$ROOT/public/assets/audio/music"/*.mp3 "$OUT/audio/music/"
cp "$ROOT/public/assets/audio/music/CREDITS.txt" "$OUT/audio/music/"

# The compiled materials — the web's own bytes, because GLES3 is GLES3 and this
# shell's GL arm loads exactly what the browser does. Most of the set degrades
# SILENTLY if absent (no voverlay = the steer bar and cell dividers simply
# vanish, with nothing logged), so the shell asserts on the whole set at load
# rather than skipping like the web's `if (res.ok)`.
say "materials: committed shared set"
cp "$MATERIALS"/*.filamat "$OUT/materials/"

# The SPIR-V twins for the Vulkan backend — this shell's DEFAULT
# (build-runtime-android.sh compiles them). Staged only when built:
# VulkanPolicy probes for this directory and pins an APK without it to GL from
# launch one, so a matc-less build still runs — it just runs the fallback
# backend.
MATERIALS_VK="$ROOT/native/build/materials-android-vk"
if [ -n "$(ls "$MATERIALS_VK"/*.filamat 2>/dev/null)" ]; then
  say "materials: VULKAN experiment set ($MATERIALS_VK)"
  mkdir -p "$OUT/materials-vk"
  cp "$MATERIALS_VK"/*.filamat "$OUT/materials-vk/"
fi

# The design tokens, as DATA — the same file the web's CSS is baked to, so the
# sticker palette has ONE source across all three shells rather than three
# hand-typed copies. Tokens.kt reads this; no colour in it may be spelled again
# in Kotlin.
cp "$ROOT/public/shared/design-tokens.json" "$OUT/"

# The type. The web ships ONE variable woff2 per family and lets the browser
# interpolate the weight axis; Android's font loader reads neither woff2 nor
# that arrangement, so it wants the same STATIC TTFs tvOS bakes.
#
# TAKEN FROM THE tvOS TREE, which is the one uncomfortable line in this script.
# They are generated build output (shells/tvos/scripts/gen-fonts.py, which needs
# fontTools + brotli — not repo dependencies, which is why the bake is committed
# rather than run here), and they are now shared by two shells rather than owned
# by one. The right home is beside the woff2 in public/assets/fonts/, and moving
# them means editing the Xcode project's resource references; the day a third
# consumer appears, do that instead of adding a second copy.
mkdir -p "$OUT/fonts"
cp "$ROOT/shells/tvos/TinyTrackParty/Resources/Fonts"/*.ttf "$OUT/fonts/"
# The SIL OFL requires the licence to travel with the font.
cp "$ROOT/public/assets/fonts"/OFL-*.txt "$OUT/fonts/"

# THE ATTRIBUTION LIST AND THE LICENSE TEXTS IT NAMES.
#
# An obligation, not an About page: this APK ships CC-BY music, OFL fonts and
# several notice-tier libraries, and a build that shows nobody is in breach.
# GENERATED rather than staged, because the list is not a file in this tree —
# it is public/shared/credits.js plus the live music catalogue, minus what only
# a browser ships, plus this APK's own packages. The generator's header has the
# whole story; it copies the texts it names itself, so the set can never be a
# list two scripts have to agree on.
#
# THIS IS WHY THIS SCRIPT NEEDS node. Nothing else here does, so say so plainly
# rather than failing inside the generator with a shell error.
if ! command -v node >/dev/null 2>&1; then
  echo "stage-assets.sh: node is not on PATH, and the legal board is baked from" >&2
  echo "  the web's own credit data. Build through shells/androidtv/scripts/build.sh" >&2
  echo "  (or any shell where \`npm run setup\` works) rather than from an IDE." >&2
  exit 1
fi
node "$HERE/gen-legal.mjs"

# THE BRAND PNGs, and these two directories are the only staged files that go to
# res/ rather than assets/. Most of them are consumed before a line of app code
# runs — the launcher tile by the home screen from the installed package, the
# splash icon by the window manager from the theme — so they cannot ask Compose
# to draw, and a VectorDrawable has no text primitive: the wordmark reaches them
# through the shared `.wordmark` rule (npm run bake:icon). res/ is
# also simply where a Compose `painterResource` reads, which is what launch_tv
# is for.
#
# Staged, not committed, for the reason everything else here is: the bake in
# public/assets/brand/ is the one copy.
#
# EMPTIED FIRST, like $OUT above, and that is not tidiness. Both directories are
# gitignored and wholly written here, so a file this script stops copying is
# invisible to git and survives in every existing worktree and CI cache — and
# gets packed into the APK. `app_icon.png` did exactly that when the launcher
# icon moved to $MIP below.
RES="$SHELL_DIR/app/src/main/res/drawable-nodpi"
MIP="$SHELL_DIR/app/src/main/res/mipmap-nodpi"
rm -rf "$RES" "$MIP"
mkdir -p "$RES" "$MIP"
cp "$ROOT/public/assets/brand/wordmark.png" "$RES/"
cp "$ROOT/public/assets/brand/banner.png" "$RES/"
# The system splash's icon. Square and laid out to survive the CIRCULAR MASK the
# platform applies to it — see the bake, which sizes the mark to the inscribed
# circle rather than to the canvas.
#
# RENAMED on the way in: an Android resource filename may only hold a-z, 0-9 and
# underscore, so the bake's hyphen would fail the resource merger rather than
# just being ignored.
cp "$ROOT/public/assets/brand/splash-icon.png" "$RES/splash_icon.png"
# The boot cover's picture, and the SAME BAKE tvOS shows (its launch image and
# its CoverView both come from this file). Google TV creates no starting window
# for any app, so unlike the two above this one IS drawn by app code — see
# RootScreen's cover — and a shell that drew live type instead would put a
# second, subtly different mark on the same beat. Fire OS does create one, and
# it draws this file too (the launch theme's windowBackground).
cp "$ROOT/public/assets/brand/launch-tv.png" "$RES/launch_tv.png"

# THE LAUNCHER ICON. `mipmap` rather than `drawable` because `@mipmap/ic_launcher`
# is the launcher-icon convention the platform's own tooling assumes, and because
# `mipmap-anydpi-v26/ic_launcher.xml` — COMMITTED beside these, since it is
# Android source rather than a bake — has to live in a mipmap directory for the
# adaptive declaration to be found. The bitmaps it names live beside it.
#
# ic_launcher.png is the PRE-26 FALLBACK and nothing else: a launcher that
# predates adaptive icons masks nothing, so the flat full-bleed square is exactly
# right there, and minSdk still reaches those boxes. From 26 the two layers below
# are what draws; the XML says why.
#
# Hyphens again: an Android resource filename may only hold a-z, 0-9 and _.
cp "$ROOT/public/assets/brand/icon.png" "$MIP/ic_launcher.png"
cp "$ROOT/public/assets/brand/icon-adaptive-back.png" "$MIP/ic_launcher_background.png"
cp "$ROOT/public/assets/brand/icon-adaptive-fore.png" "$MIP/ic_launcher_foreground.png"

# NOT staged: public/shared/trackSchematics.js, the PHONE's copy of the baked
# mini-maps. The engine carries the same bake (ttp_track_schematic_json, and
# ttp_ui_chooser_tracks_json for the packed form the phones' chooser payload
# rides). Copying it would be a second source for something the engine answers.

say "$(find "$OUT" -type f | wc -l | tr -d ' ') files, $(du -sh "$OUT" | cut -f1) -> app/src/main/assets"
