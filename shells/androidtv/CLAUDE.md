# shells/androidtv/ — the Android TV app

The third shell. `docs/native-port/shells.md` is the audited ledger of what any
shell owes; this file holds only what is **decided here and true nowhere else**,
plus the traps this platform has already sprung.

The tvOS app in `shells/tvos/` is the reference implementation for every screen
and every performer. Read it before writing the Kotlin twin of anything — it has
solved each problem once, with the reason written next to the solution. Where the
two shells differ, that difference is in this file.

## The three rules that outrank local detail

**1. One thread.** Every `ttp_*` call happens on the main thread. The display ABI
is a documented singleton whose returns point into per-call scratch, so a second
thread reading the HUD while the first draws is a data race with no diagnostic
and no crash. tvOS gets this free by being `@MainActor` throughout; here it is a
rule, and the way it is kept is that nothing outside `DisplayHost` calls a
`ttp_display_*` or `ttp_update`. A render thread is a later MEASURED decision,
not a starting assumption.

It is also why `Fastlane.kt` is not a transcription of HexStacker's Android
fastlane: that one runs its whole peer/netcode state on a serial executor, which
it can because its netcode is Kotlin. Ours is `ttp::fastlane::Link`, so every
`ttp_link_*` call, every peer and every watchdog is on MAIN and libwebrtc's
observers hop before they touch anything. The ONE thing that must not be on main
is `PeerConnectionFactory` creation (it loads a ~100-300 ms native library during
boot), so it runs on a one-shot thread and a signal that lands meanwhile is
QUEUED — not dropped, because the phone re-offers only when a channel it already
had closes, so an unanswered offer strands that seat on the relay for the whole
session.

**2. The bridge is generated. Do not hand-edit either half.**
`scripts/gen-jni.mjs` reads the `TTP_ABI` declarations out of the ABI headers and
emits `native/runtime/ttp_jni.cc` and `Ttp.kt` from one parse, so the two cannot
disagree about a signature. `tests/jni-generated.test.js` holds the committed
files to it. Adding an export means regenerating, never typing. The
non-mechanical exports are named in the generator's `OVERRIDES` with the reason
each is there; a new one belongs beside them.

**3. Strings cross as `ByteArray`.** Never `jstring`. `NewStringUTF` and
`GetStringUTFChars` speak *modified* UTF-8, in which a non-BMP character is a
surrogate pair of three-byte sequences and U+0000 is two bytes. The controller's
name field is free text off a phone and reaches every JSON-taking export in the
ABI.

## The device this was built against

A **Google TV Streamer**, Android 14 / API 34, and two of its properties are not
incidental:

- **32-bit userspace.** `ro.product.cpu.abilist` is `armeabi-v7a,armeabi` and
  there is no `/system/bin/linker64`. armeabi-v7a is therefore not a legacy
  fallback on this platform, it is the primary ABI, and an arm64-only APK does
  not run at all — a valid ELF whose interpreter does not exist, which `execve`
  reports as "No such file or directory". Build both.
- **PowerVR Rogue GE9215**, a low-end part driving a 4K-capable output. The
  adaptive render scale (`ttp_display_scale_poll`) is not a nicety here; it is
  why the thing holds 60 fps.

`native/scripts/android-device-spawn.sh` runs the whole ctest suite on a box over
adb, which is how the NDK leg stopped being compile-only.

**The two backends do not share driver facts, so read the one you run.** The
GL driver's extension string (`dumpsys SurfaceFlinger | grep GLES`) has no
`GL_EXT_texture_filter_anisotropic`, so on the GL fallback every
`setAnisotropy(...)` in the tree is a no-op. The Vulkan driver, the default,
reports `samplerAnisotropy` (16x) and caps 2D images at 4096 where GL says
8192 (`adb shell cmd gpu vkjson`). A cost or quality argument about either
belongs to the backend it was read on. Three more GL facts carry rules of
their own (the frame map's GL section has the readings): the GL driver copies
a WHOLE texture on every upload into one a frame in flight samples, it has no
timer-query extension so the GL `gpu ms` readout is a fence interval that
includes the backend thread's submit time, and its frame is bound by that
thread, so a GL arm is judged by fps, skips and the backend thread's CPU per
frame, never by `gpu ms`.

## Traps already sprung

**GOOGLE TV CREATES NO STARTING WINDOW, so there is no system splash to hold.**
On a phone, API 31+ shows one for every cold start whether the app asks or not,
and `installSplashScreen().setKeepOnScreenCondition` keeps it until the app says
it is ready. On the Streamer `dumpsys window` lists no splash window for this app —
and none for Settings either, which is how you tell it is the platform and not
us. The hold therefore held nothing, and it was not harmless: it blocks the
Activity's first draw, so the launcher stayed up until the app's own first frame
and then the black SurfaceView hole stood in for the splash. The boot cover is a
board this app DRAWS ([RootScreen]), from the same `ttp_ui_cover` answer the web
and tvOS perform, over the same `launch-tv.png` bake tvOS uses. `installSplashScreen()`
stays for one job only: swapping the launch theme for `postSplashScreenTheme`.
**Fire OS 6 (API 25) DOES draw one**, from the launch theme's `windowBackground`,
which the compat library defaults to the splash icon CIRCLE-MASKED on paper — it
cut the wordmark's edges off before the cover replaced it with another picture.
So `windowBackground` is `launch_tv` itself (`themes.xml`), and a box with a
starting window opens on the cover's own picture.

**Fire OS letterboxes the square app icon in its 16:9 tile** for an app it did
not install from its own store (it ignores `android:banner`). Accepted: the fix
would give the launcher activity a 16:9 icon, which every other platform shows
in a square.

**API 25'S HWUI RASTERISES A PATH AT ITS LOCAL SIZE** and stretches the texture
by the canvas matrix (the pre-Skia OpenGLRenderer; the Skia pipeline from API 28
does not). A 24-unit SVG under a `scale()` drew as a blurred 24 px icon on the
Fire TV Stick and sharp on the Streamer. Hand paths over already at device size
(`pathAt` in `Sticker.kt`; `ItemIcon.Doc.draw` for the item SVGs).

**A FLAT PNG IN `android:icon` IS A *LEGACY* ICON, AND THE PLATFORM DRAWS IT ON
A WHITE PLATE.** From API 26 the launcher masks icons to a shape of its own, and
it cannot tell subject from background in a bitmap — so rather than cut into one
it shrinks the WHOLE FILE and centres it on a system-drawn plate. This shell
shipped the square brand bake that way for months and the result was two nested
backgrounds, the theme's warm paper inside a white squircle, with the car at
about half the icon's width. Nothing reports it: the build is clean, the resource
resolves, and the TV HOME ROW shows the banner rather than the icon, so it is
only wrong in Settings, the Apps row, notifications and the share sheet. The fix
is `res/mipmap-anydpi-v26/ic_launcher.xml` — an `<adaptive-icon>` naming two
staged layers — and it is not only plumbing: the platform draws only part of the
canvas and guarantees less, so the layers are their own composition and not the
square icon cut in two (`scripts/bake-launcher.mjs` owns that geometry).
`mipmap-nodpi/ic_launcher.png` is the pre-26 fallback, which minSdk keeps live.

**The surface joins the view tree ONE FRAME LATE, and the cover is why.** Attach
it in the first traversal and the whole boot happens inside that traversal —
`surfaceChanged` creates the engine and runs `displayReady` inline, one ~10 s
frame on a cold box (HWUI: "Skipped 572 frames", `Davey! duration=9721ms`) before
Compose has drawn a pixel. The Filament surface exists from the middle of it, and
the window manager shows the app as soon as that layer has a buffer: an
unrendered buffer is BLACK. `root.post { root.addView(surfaceView, 0) }` gives
Compose a traversal of its own first, so the cover is on the glass in
milliseconds and stays there — opaque, in the window layer, over the surface —
for the whole boot. Index 0 keeps it under the ComposeView.

**A visible window that blocks its main thread for 5 s is a killed activity.**
The boot is one unbroken main-thread stretch by design (rule 1), and it used to
get away with it by being invisible for the whole of it. Once the cover is up
early the window is real, and the system dispatches it a FocusEvent that must be
consumed within 5 s — otherwise `ANR in games.paperballoon.tinytrack ... Waited
5003ms for FocusEvent(hasFocus=true)` and `Force finishing activity`. So the
window carries `FLAG_NOT_FOCUSABLE` while the cover is up and drops it the moment
the cover lifts: while the cover is up there is nothing to respond to, and every
button in this game is on a phone anyway.

**The GE9215's GLSL compiler can reject a valid `vroad`, and says nothing useful.**
At matc's default optimization an August revision of the material failed with
`IMGSRV DoCompileShader: Failed to compile shader` and only warnings in the log;
removing either early-out `continue` from its decal loop made it compile, and a
minimal shader with the same loop shape compiles, so the trigger is internal to
the driver. The GE8300 compiled every revision. It stops the material linking and
the GL thread aborts the process, so after an edit to `vroad.mat` race once on the
Streamer with `--vk -1`, because nothing else takes that path: the Streamer's
default is Vulkan.

**THE WEBRTC AAR SHIPS NO CONSUMER R8 RULES**, and `libjingle_peerconnection_so`
`FindClass()`es `org.webrtc` and `org.jni_zero` from its own `JNI_OnLoad` —
references the shrinker cannot see. Without the keeps in `proguard-rules.pro` the
release APK aborts at library load, which is the same failure shape as the
generated bridge's keep and equally invisible until a release build runs on a
box. The dependency also carries four ABIs of `.so`; `abiFilters` keeps the two
this platform needs, and `armeabi-v7a` is not the droppable one here.

**Filament installs every Android ABI under one root**, so `lib/*/*.a` would put
two architectures on one link line. `FilamentSdk.cmake` prefers `lib/${ANDROID_ABI}`
and fails on a repeated archive basename, which catches the tvOS xcframework-root
version of the same mistake too.

**A destroyed surface takes the asset map with it.** `ttp_display_destroy` deletes
the `TtpRenderer`, which owns every provided asset, so a box that went to the home
screen and came back has no materials and no scene — and nothing on the roster path
rebuilds one, because the attract demo's signature check sees an unchanged picture
and returns early. The lobby looks perfect (its paper is Compose) over a dead
surface, and then START refuses with `scene`. `onSurfaceReady` fires on EVERY
create for exactly this.

The map also OUTLIVES a `releaseScene`, which is why a build re-provisions only
what changed. **Which assets those are is the ENGINE's answer**
(`ttp_display_asset_plan`), not this shell's: `SceneStaging` states what it would
hand over, tagged by the kit model each one's bytes come from, and gets back the
subset still missing. It kept a `provided` memo of its own for a while — a mirror
of the asset map, with an invalidation hook on `SceneStaging.materials` because
that is the beat a destroyed surface takes the map away on. The mirror is gone
and so is the hook; nothing here mirrors the asset map any more, and nothing
should.

**`optString` READS AN EXPLICIT JSON NULL AS THE STRING `"null"`.** Android's
`org.json` is not json.org's: `optString` delegates to `JSON.toString`, which
reaches `String.valueOf(JSONObject.NULL)` with no NULL guard, and the fallback
argument only covers an ABSENT key. `.ifEmpty { null }` never fires, because
`"null"` is not empty. Swift's `as? String` gives nil and JS gives null, so
**neither reference shell can show you this** — a transcription that is faithful
line for line is still wrong, and wrong silently. It shipped three times here:
every item box in every race rolled an item named `"null"`, the join QR carried
`#null` as a shard pin, and the tour's undrawn chips asked for a track named
`"null"`. Read every nullable key with `TtpJson.optStr`;
`tests/androidtv-nullable-json.test.js` derives the nullable keys from the C++
writers and fails on any other spelling.

**`kotlin.assert` IS A NO-OP ON ANDROID.** It compiles to
`if (kotlin._Assertions.ENABLED)`, which is `desiredAssertionStatus()`, which ART
answers `false` for in every build — debug included, because Android has no
`-ea`. Every check in `Tokens.kt` was dead code, including the one that exists to
catch the liveries drifting from the engine's `CAR_COLORS`. Use `tokenRequire`:
it logs always and throws in debug.

**AGP 8 GENERATES NO `BuildConfig` UNLESS ASKED**, and that was the second way
this shell's assertions lost their teeth. `BuildConfigIsDebug` reflects onto the
class; with `buildFeatures { buildConfig = true }` missing it answered false in a
debug build, so `tokenRequire` — written specifically to fix the `kotlin.assert`
trap above — threw nowhere either. Two mechanisms, one symptom, and neither has
any output to notice it by.

**A CHOREOGRAPHER CALLBACK IS NOT A PRESENT, and counting them reads 60 fps on
a box showing 15.** Filament's `beginFrame` declines when the buffer queue is
still full — the GPU is behind — and `ttp_display_frame` answers 0 for exactly
that skip; the callback still arrives on the NEXT VSYNC either way, because
Choreographer ticks on the display and not on our swap. Neither sibling shell is
exposed to this (rAF is throttled by presentation, and so is a display link), so
this is Android's alone, and it is not a small inaccuracy: the adaptive render
scale's fallback signal is LATE PRESENTS, and fed vsync ticks it saw a perfect
cadence and **never rescued anything** — the box sat at 11 fps with the
mechanism reporting it was fine. So the SCALE's window samples only frames
`ttp_display_frame` says were drawn. The readout is the other way round and must
stay that way: it takes EVERY tick's cadence plus the `presented` flag
(`ttp_perf.h`) and separates `hz` from `fps` itself. Filtering its input instead
is the same mistake wearing the other hat — fed presents, its `frame` series and
its drop count described the presents (60 samples at a p50 of 33 ms where the web
logged 120 at 16.7), so the two shells' columns of the bench table stopped being
the same measurement.

**`SoundPool.play` IS A DEVICE CALL, AND A COLD ONE BLOCKS FOR 34-52 ms.** It is
not a queue write: when the channel a play lands on does not already hold an
AudioTrack for that sample at that rate, it builds one, and here that is a round
trip through AudioFlinger and the HDMI output. A repeat of the same sample moments
later costs 1-3 ms, which is what makes it so easy to miss — it is fast in every
situation you would think to test. The audio drain runs inside the render
callback, so this was a **dropped frame every time a car took an item box**, which
is exactly how it was reported ("a small stutter, something is not hot"). One-shot
cues now play through `AudioMixer`'s always-warm stream, and the palette decode
runs on a short-lived named thread in `AudioDevice.start()`. Note what did NOT fix
it: pinning the playback rate to 1.0 warms most plays (37 ms median to 6) and
still leaves a 38 ms tail, and it costs the detune the bake deliberately left to
the player.

**COMPOSE IS ON THE FRAME'S THREAD, AND ON THIS CPU IT IS NOT CHEAP.** A HUD
recomposition that reaches measure/layout costs 10-30 ms here — a whole frame or
two — so the Compose rules that are merely tidy on a phone are load-bearing on
this box. Three that each cost real frames:

- **`rememberInfiniteTransition` never stops.** It runs from first composition
  until the composable leaves, whether or not anything reads it, and Compose
  broadcasts a frame to every awaiter on every vsync. One idle wobble on the item
  slot (since removed) was ~1.1 ms of main thread on 100 % of frames.
- **An animated value read in the composition body recomposes the whole
  composable.** Read it inside `graphicsLayer { }` (or any deferred lambda)
  instead and only the layer re-runs. The item slot's old roll animation
  recomposed the slot on every vsync of every pickup.
- **`clear()` + `addAll()` on a `mutableStateListOf` is a structural change**, so
  it invalidates every reader even when nothing differs. `paintHUD` did that at
  6 Hz and recomposed the entire race chrome six times a second for nothing; it
  now writes only the entries that moved.

**A `DrawScope` is in PHYSICAL pixels.** The density override buys the Compose
LAYOUT tree its `1.dp == 1 authored px` and buys a Canvas body nothing, so an
absolute length inside `Canvas { }` needs `* 1.dp.toPx()`. It is exact on a
1080p panel, where density is 1.0 — which is why bare literals survive review and
then draw at half size on the 4K output this box actually drives.

**Read the header (`ttp_ui.h`, `ttp_abi.h`), not a sibling shell's transcription
of it.** The results view answers `raceRows`, and a shell that decoded
`podiumRows` instead got an EMPTY LIST rather than an error — its board was a
whole phase short and nothing anywhere said so (the tvOS Swift shipped exactly
that). `TTP.swift`'s polarity comment was stale the same way, and cost a device
run — int returns are ONE polarity, truth is non-zero (`ttp_abi.h`). Two shells
agreeing is not evidence — the header is.

## Units: the density override

tvOS is always 1920x1080 **points**, so a design token's px value transfers with
no conversion and Swift writes `152` literally. Android is not: a 1080p TV is
1920x1080 px at density 2.0, so Compose sees **960x540 dp** and `152.dp` would
draw at double size.

So the root overrides `LocalDensity` with `density = windowWidthPx / 1920f` and
`fontScale = 1f`. Below that provider **one `dp` is one authored pixel**, every
number in `theme.css` and in the tvOS Swift transfers unchanged, and there is no
per-call-site conversion to forget. `fontScale` is pinned because a HUD anchored
to engine-supplied rects must not reflow under a system font-size setting.

Two consequences:

- **Nothing inside the override may read `LocalConfiguration.screenWidthDp`.** It
  still returns the real 960, not the virtual 1920, and mixing the two is the one
  way this arrangement goes quietly wrong.
- **Engine rects scale by the AUTHORED canvas, and by nothing else.**
  `ttp_display_cell_rects` answers FRACTIONS of the surface, so `toAuthored()`
  multiplies by the authored width and the authored height the window's aspect
  gives — never by anything the render scale can move. It used to answer physical
  pixels and need the buffer width alongside — and that width reached Compose as
  a plain field through a `staticCompositionLocalOf`, which Compose cannot see
  change, so a scale move left fresh rects divided by a stale width and parked
  the whole layout at a fraction of its size in a corner. **Never reintroduce a
  second value here**: if a rect needs the surface size to mean something, the
  bug is one recomposition away.

The full-screen boards (lobby, results) are authored for a 16:9 window only; the
race HUD follows the window's aspect.

## The HUD

Everything `ttp_display.h` and `RaceHUDView.swift` say, and they say the same
thing:

- Every element is placed from `ttp_display_cell_rects` and nothing else. A grid
  computed here is a second opinion and it will disagree — two players on a 16:9
  screen are STACKED, and their cells are letterboxed to 1260x540 with 330 px
  bars, not 1920x540.
- The steer bar and the cell dividers are the RENDERER's (`voverlay.mat`).
  Drawing them here doubles them. The line: **cell-anchored and textless goes to
  the renderer; anything carrying type or chrome stays here.**
- The HUD layer takes **no window insets**, and does not need any: each cell
  answers with TWO rects, and the second is already the first inset by the TV
  overscan margin (`ttp_display_safe_insets`, pushed once at surface create).
  Chrome anchored to a CORNER is laid out in the safe rect; a card CENTRED on
  the cell keeps the picture rect. A `WindowInsets` padding on the layer would
  shift every chip off the picture it labels, and it knows nothing about cells.
- Full-screen boards DO take the margin themselves, from `Tokens.safeMarginX/Y`
  — they are laid out by Compose against the whole window, so nothing has inset
  them. Never re-spell it as `96.dp` / `54.dp`; `tests/safe-zone.test.js` fails
  if you do.
- Nothing in the HUD is focusable. The focus engine drives the pause overlay and
  the results button, and a focusable HUD element steals from them.
- Poll `ttp_display_hud()` at ~6 Hz. Nothing in it moves faster than a place.
- **Anything new the window draws over a race calls `UnboundedContent()`** (a
  plain View: `WindowErase.unbounded`), or it leaves trails. Under a covering
  surface the window does not clear whole: Skia's GL backend performs every
  clear on this PowerVR as a full-window draw
  (`fPerformColorClearsAsDraws`), and HWUI hands back buffers still holding
  earlier frames, so `WindowErase` (GameWindow.kt) clears only the rects it
  tracks — the name tags and the HUD's retained groups (`erasedBounds`). Any
  other content, while composed, puts the whole clear back.
- **A large piece of HUD is paid for by standing there**, not by changing: every
  window frame erases its box and blends its layer back over the race. One on a
  flat ground carries that ground in its pixels and is `opaque` (`HudLayer`,
  `PitRaster.sprite`'s `ground`), which takes both away. The three-player panel is
  that; its dots' steps measured as nothing.

## Changing the scene

A build blocks this thread for most of a second on the reference box, so **no build
that changes the picture runs bare** (`DisplayHost.buildUnderCover`):

- **A START holds the lobby**, over a copy of its own picture, until the grid has
  painted. Then the copy, the lobby and the HUD change in one frame.
- **An advance and the way back to the lobby stand on paper.** A copy is
  asynchronous, so it could not be up in the frame the board leaves in.
- **After Home, the lobby shows its photograph and a race shows the launch art.**
  The new surface starts black. Keep the race on hold until the surface can show a
  frame (`DisplayHost.liftCover`, `GameCoordinator.frame`). A scene build can finish
  long before the first frame clears shader compilation.
- **The cup's next circuit is built under the settled results board**, the one moment
  nobody can see the thread stop. Nothing is bound to it and it is not drawn. A seat
  that moves meanwhile changes `sceneCars` alone, and the launch carries the roster.

What makes a cover safe to leave up:

- **The picture is on the glass BEFORE the thread blocks**: one drawn frame, then the
  build. So whatever the cover replaces must leave in that same frame, which an
  `AnimatedVisibility` does not (it takes one more, and stands frozen for the build).
  And what the incoming screen draws must be decoded already.
- **`ttp_display_still_hold` has ONE call**, in the turn the build runs in. Held
  anywhere else, a cover whose build never comes lifts only on the gate's timeout.
- **The advance asks the walk first** and touches nothing on "none". The timer, the
  button and a phone can all ask for the same race.
- **Whether a board is up is READ, never latched.** A return to the lobby emits no
  `hide-results`, and arming an intermission starts by clearing one.

The cover's whole life is in the `DisplayHost` log. An emulator shows the ORDER of
these steps and nothing of their cost.

## The frame budget on this GPU

**The STEADY frame is GPU-bound on Vulkan.** Measured with the backend's own timer
(`ttp_display_gpu_ms`, real on the Vulkan backend, unlike the two sibling
shells; on the GL fallback it is a fence interval that includes the CPU
submit, that driver has no timer query, and the GL frame is bound by Filament's
backend THREAD, not the GPU — the frame map's GL section): the frame thread
and Filament's backend thread each sit
near a third of the budget at four players, while every dropped present is the
GPU's. `PerfMonitor` shows both — it
GATHERS, and every judgement in it (the ring, the percentiles, the two rates, the
drop count, the verdict) is `ttp_perf.h`'s, so a run this box calls amber is one
the browser and the Apple TV call amber too. It logs that readout as one JSON
object a second under `TtpPerf`, which is the bench's whole wire on all three
platforms. `PerfDebug`
pins the render scale and drives `ttp_display_debug_features` from `adb setprop`,
which is the only way to get two comparable ablation arms (an unpinned sweep
resizes the buffer underneath itself, and it will happily hand you a 3x swing
between arms that differ in nothing). It is polled before the first scene
build as well as at the HUD tick, so a knob set before launch is in force from
the scene's first frame — a probe material picked per instance at build time
reads the sweep's `debug.ttp.features`; the arm's picture is the check.

**THE TAIL IS NOT ONLY THE GPU, AND `ttp_display_profile` ALONE CANNOT SEE IT.**
That profile is the RENDERER's own, and the main thread also carries the sim
tick, the per-frame race-event drain, the ~6 Hz HUD poll and every line of Compose
that runs after the Choreographer callback returns — so a frame lost up there once
read as a healthy GPU and a mystery. A MEDIAN taken here said nothing on the
Kotlin side was worth optimising, and it was wrong about the tail: two Kotlin-side
defects were each costing whole frames (a cold `SoundPool.play`, and an
always-running Compose animation), and the readout showed neither.

**Three of those four are now IN the readout.** `DisplayHost` times its own
callback and hands `PerfMonitor` the spans beside the renderer's zones — `sim`,
`slow` (the HUD and knob polls) and `other` (the remainder), summing to
`callback` — and `PerfMonitor` logs a per-phase `phase50` / `phase95` line beside
its worst-frame `spike` pair, so what a TYPICAL frame spends per step is on the
wire and foldable. **What is still invisible is COMPOSE**, which runs after the
callback returns and is nobody's span.

**The instrument for that, and for anything sub-frame, is still `atrace`**, and
`DisplayHost` emits the three markers that make it work — `ttp:sim`,
`ttp:render`, `ttp:slowTick` split the callback, and Compose emits
`Recomposer:recompose` and `traversal` itself:

```
adb shell atrace -b 16384 -a games.paperballoon.tinytrack -t 30 \
    -o /data/local/tmp/tr.txt gfx view sched am wm
```

Read the frame CADENCE out of the gaps between `Choreographer#doFrame` slices,
not out of the slice durations — that is the same present-versus-callback
distinction the trap below is about. **Leave the perf readout DOWN** — it is off
unless a previous session asked for it (`setprop debug.ttp.perf 1` or keyevent
165), and it is a View redrawn at 4 Hz in the window HWUI composites over the
race, which is work of the same order as anything being hunted: up, it hands you its
own cost as the finding. Clear the property between runs the way every other knob
is cleared.

**The GPU's own kicks and counters come from the vendor producer**
(`/vendor/lib/libgpudataproducer.so`, whose `start` a tiny adb-launched binary
calls; Perfetto's `gpu.renderstages` and `gpu.counters` then record every TA
and 3D kick per queue and the GPU's counters, release APK included). Two
rules for reading one. **It is per-kick physics, never cadence**: the
producer halves the frame rate while it streams, so inter-frame gaps,
overlap and late presents cannot be read off a trace; judge cadence with the
bench. **Count anything per `vkQueueSubmit`, with the HUD window's GL context
tagged**: HWUI's own 3D kick per frame rides the same queue, and a frame
stride that ignores it turns every cell boundary into a "cross-frame
overlap" (the frame map's traps have both failures).

**THIS BOX DRAWS THE LITE DETAIL TIER.** The C++ decides it from
`PartyNet.CP_PLATFORM` (`ttp_display_detail`, called on `DisplayHost`'s create
branch, before any build), and what lite takes off the frame is
`native/renderer/CLAUDE.md`'s "The detail tier". So the scene budget's `lite`
baseline and ceilings are this box's, and a world change is priced against
them; `full`'s are the Apple TV's. `setprop debug.ttp.detail full` draws the
full world here instead, read when the surface is created: the A/B for what
lite buys on this GPU, which no host count can say (the APK carries only
lite's models unless it was built with `TTP_STAGE_TIERS=all`). `perf-race --detail
lite|full` sets the property before its launch and clears it after, and every
create logs its answer (`DisplayHost: detail tier lite (debug.ttp.detail
unset)`). Read the tier off the bench header, which prints the readout's
`detail` — the engine's word for the world it drew, not the flag's.

`docs/perf/androidtv-frame-map.md` is the perf record: where the frame stands,
what each shipped lever bought, what is still open, and the ledger of levers
measured dead — dated, stamped with its build, and kept out of this file
because a number here rots into a phantom regression. A lever gets priced and
struck off there. What is durable about how the readings were taken is below.

`scripts/perf-frame.mjs` is the FRAME MAP: one table per player count with every
step of a frame in it, fusing the three instruments that no single one of them
can replace — the main thread's split above, Filament's backend thread sampled
from `/proc/<pid>/task/*/stat` (GL command EXECUTION, the largest consumer in
this process and invisible to everything in-process), and the GPU timer with a
per-group ablation sweep. Run it twice and keep the second; see below for why.

`scripts/perf-race.mjs` is the one in-race harness, and
`scripts/perf-race.android.mjs` is this box's half of it: it launches the `bench`
scenario — a REAL race whose player seats the engine drives — with the scaler
free or pinned, a `TTP_FEAT_*` ablation mask, and the cell count set by how many
players it seats. It reads back the readout the app logs, plus the renderer-CPU
spike attribution per phase, which is Android's alone. One run answers "where
does it settle"; interleaved runs at a pinned scale answer "what does this
feature cost". It joins no phones and touches no relay: the bench seats its own
players, so a measurement no longer depends on a service on the internet.
It relaunches the app for every race, so what one race leaves the next — the
scale rule's carry-over across a cup — needs the `session` scenario instead
(`am start -S ... --es ttpScenario session --ei ttpPlayers 4`): the lobby, then
the first cup played through in one process, its moves and scene builds in
the `DisplayHost` log.

**THE BOX IS ONE DEVICE SHARED BY EVERY WORKTREE AND EVERY SESSION.** The
bench measures whatever is installed, and an install or a launch from another
session lands in the middle of a run as a cold-start spike or a different
build under the same name. So before installing to it or benching on it: list
the other live sessions (`ListAgents`) and ask the ones that look active on
this tree whether they hold the box (`SendMessage`); say what you are about to
install and for how long. While a run of yours is in progress, answer such a
request with when you will be done rather than silence. When you finish, leave
the box in a stated state — which build is installed, and whether the user
still needs it for manual testing — and tell whoever asked. A dev APK is
cheap to reinstall; a bench series interrupted halfway is not.

**MEASURE AT A PINNED SCALE, AND SET THE MASK EVERY TIME.** Two traps have cost
an experiment each. `debug.ttp.features` is a SYSTEM PROPERTY that survives a
force-stop, so an arm that does not set it silently inherits the last one. And
the cost windows are DEEP — the readout's percentiles fold 120 frames with no age
bound (`ttp/perf_stats.h`), which at 12 fps is ten seconds of history — so an arm
whose mask lands mid-run reads as a blend of itself and the arm before it.
`PerfDebug` drops both windows when the mask moves, which retires that one. Each
arm is still ITS OWN RACE, and the first seconds of each (the grid, the first
corner, the scaler settling) are thrown away rather than folded.

**INTERLEAVING SHORT ARMS INSIDE ONE RACE WAS TRIED HERE AND IT DOES NOT WORK.**
The reasoning is sound everywhere else — hold the process, the driver state and
the shader cache still, and round-robin the arms — and it is what the web sweep
does. On a LIVE race none of those is the confound: WHERE ON THE LAP the sample
lands is, and a lap's own cost varies by about 4 ms here. Short arms taken seconds
apart are priced at different corners, and the readings say so out loud — the
unablated arm alone came back with a 7.4 ms spread across rounds, and one ablated
arm read HIGHER than the full picture. Only a fold over a large slice of circuit
averages it out. A whole-race arm either side of a sweep repeats to ~0.2 ms, which
is the resolution to expect and the one to check before believing a row.

**AN ARM THAT FITS THE BUDGET CANNOT BE PRICED AT ALL.** A frame that presents on
every vsync leaves the GPU idle, the box downclocks into the gap, and this
backend's timer reads the PACED span instead of the work — so every arm comes
back at the same number whatever it dropped, and the differences between them are
noise wearing the shape of a result. It is loud once you know to look (at one
player and 540 lines, hiding the ROAD read 2.9 ms slower than drawing it) and
invisible in a table of marginals. Pin the column up until it saturates and
measure there; `perf-frame.mjs` names the columns this applies to rather than
leaving it to be noticed.

**THE BENCH RACE ENDS, AND A SWEEP OUTLIVES ONE.** It is a real race over a real
number of laps; a multi-round sweep runs longer than that, and the rounds past the
finish measure the RESULTS board — which is one cell whatever the race was, so a
4-player split reads as costing what one player does. Nothing in the numbers looks
wrong. Every readout carries its own `cells`, so fold only the lines the race you
meant logged; `perf-frame.mjs` does that, and gives every arm its own launch so
no arm can straddle a finish line in the first place.

**MEASURE THE BUILD THAT SHIPS.** `PerfDebug`'s knobs — and the perf readout
itself, which is LIVE in release, though off until asked for — are deliberately
NOT debug-gated. Gated (as they once were), they are inert AND SILENT in release: a
sweep runs, logs nothing about it, and reports the free-running scaler's numbers
as pinned arms — and the shipping configuration cannot be ablated at all.
Checked once on release at a pinned scale: the GPU-bound half of this section
does transfer between the variants, which was previously an assumption.
`perf-race.android.mjs` restores EVERY knob it sets on every exit path, because a
property outlives a force-stop and a reinstall, and a leftover one reaches a
RELEASE build too. It used to skip `debug.ttp.hz` — the one knob nothing else
ever cleared — while this file claimed every knob was restored.

**THE FIRST RUN AFTER AN INSTALL MEASURES THE INSTALL.** Same build, same track,
scaler free: straight off a `androidtv-cycle.sh` it settles at 720x405 with 5.6
drops/s, and the very next run settles at 960x540 with 0.3. That is a whole rung
and a visible drop rate, out of dex/JIT and shader warmup rather than out of
anything in the frame, and `sleep 22` does not clear it — it clears the boot. So
throw the first run away. It is also the reason a debug/release comparison is
easy to get backwards: run them in that order and the variant gets the credit for
the warmup.

**AN adb INSTALL IS NOT WHAT A PLAYER RUNS.** A bare `adb install` leaves the
app at dexopt `verify`, so Compose recomposes in the interpreter and its frames
stack on the very thread the renderer shares — a 4P race reads main-thread
overruns a store install never has, because Play compiles `speed-profile` from
the APK's baseline profile. `build.sh release install` therefore installs the APK
WITH its `.dm` (`install-multiple`), which is the same compile at install.
`perf-race.android.mjs` compiles `speed` before it launches, so no arm depends
on the profile's coverage; `--compile profile` is the arm that measures what a
player runs instead, and refuses a box whose compile is no longer the install's
(one `speed` arm upgrades it until the next install). A harness that goes through neither has to compile itself
(`adb shell cmd package compile -m speed games.paperballoon.tinytrack`).

**THE BASELINE PROFILE IS GENERATED, AND COMMITTED.** It is three layers:
Compose's own, `app/src/main/baseline-prof.txt` (a wildcard that marks the whole
app hot, so a method no journey reached is still compiled), and what
`:baselineprofile` recorded ART running on the box, under
`app/src/release/generated/` — the libraries' code too, and a STARTUP profile
that R8's DEX layout puts first. `scripts/gen-baseline-profile.sh` regenerates
it; re-run it after a change that moves what boot or a race executes. The race
and the screens around it are scenarios; the boot and the lobby launch plainly (a scenario
skips the cover and the relay), so they open the relay once per iteration and
leave a saved room behind. The startup journey ends where the cover lifts,
deliberately: what runs after that is the lobby journey's, and a startup
profile that keeps going stops being a layout for startup. Generating uninstalls
the app unless told otherwise, which wipes its data; the script tells it.

**The lobby's attract demo is deterministic but it does NOT pick a fixed track**
— it previews whatever the last pick resolved to, and an EMPTY lobby moves on to
another circuit on a timer (`race_flow.h`'s DEMO_ROTATE_MS), so two runs are two
different scenes. Pin the track: the bench takes one.

**THE COST IS `fixed + per-megapixel`**, and the fixed half is what the render
scale cannot spend against — no buffer size reaches under it — so it is what
decides how much resolution a budget buys. Price a feature by interleaved A/B
medians of live runs at a pinned scale, at TWO pinned scales when the
fixed-versus-per-MP split matters — and only against fits taken with the same
instrument, because a live lap averages camera angles no frozen scene can. (The
historical fits behind this section were taken with a frozen-bench script since
deleted; git history has it.) The MECHANISMS — why the fixed half is the scene
being submitted, why the fill half is the deck's fragment shader, and the levers
that paid (the per-vertex light move, the declared-size law, the ground's `vvis`
bake) — are `native/renderer/CLAUDE.md`'s; what each measured is in
`docs/perf/androidtv-frame-map.md` and beside the code that carries it.

- The lobby OVERVIEW and a RACE are different scenes and rank differently.
  Over the lobby the ground dominates (it is most of the picture); in a chase
  camera the deck fills the screen, which is the ranking `native/renderer/`
  documents from the web. **Benchmark the case you mean to improve.**
- **A FROZEN VIEW IS OPTIMISTIC.** Pausing to make two arms comparable parks
  the camera on one spot, and cost varies well over 1.5x around a lap. The live
  run over the whole circuit is the number to quote for "does this hold 60".
- **A GPU MEDIAN UNDER BUDGET IS NOT 60 fps. THE p95 HAS TO BE.** A present lands
  on a vsync or it does not, so a frame at 17 ms does not show at 57 fps, it
  shows at 30 — and a lap whose median is under budget but whose worst sections
  are not comes out at the average of 60 and 30, not at 57. Measured at a pinned
  1280x720: a GPU median of 18.0 ms with a p95 of 22.3 reads as a rock-steady 46
  fps across four identical runs. **So the number to close is the p95, and the
  gap to 60 fps is (p95 - 16.7), not (median - 16.7).** Getting that wrong makes
  a 25 % problem look like a 5 % one, which is the difference between "one more
  optimisation" and "cut something". **But judge whether a rung HOLDS by
  skips/s and clean seconds, not by the p95 alone**: the timer reads a paced
  span where the GPU idles and under-reads the seconds that skip by 3-6 ms, so
  a rung presenting a clean 60 has read a p95 over 16.7 — which is why the
  scale rule steers off missed frames and not off the timer
  (`ttp/render_scale.h`).
- The readings repeat to about 0.6 ms of GPU median and to a whole fps in
  the cadence, so anything under half a millisecond is not a result.
- **THE LAP IS NOT ONE NUMBER, and the spread is the whole problem.** Around one
  circuit the same pinned frame varies by about 4 ms: a third of it presents at
  a clean 60 while the open vistas — the far side of the loop in shot across the
  ground, so the deck appears twice and the terrain fills the rest — do not.
  That is why the p95 and not the median is the number, and why the adaptive
  scale exists: it trades the resolution the open sections cannot afford rather
  than letting them drop frames.
- **A FROZEN VIEW CANNOT SEE A TAIL AT ALL**, because nothing moves in it.
  The rubber layer is the worked example: ablated whole (raster, uploads and mip
  refresh, not just the tap — `--features 0x1DFC` on the LIVE script; the gate
  at the top of `renderSkids` is what makes that bit cover the upload half) it
  leaves the GPU median unchanged and moves the TAIL. Re-measured live at 4
  players / pinned 720 / Vulkan (2026-08-26, three whole-race reps an arm):
  ablating the layer whole is 43 -> 48 fps, 20.08 -> 19.33 ms of GPU median and
  17 -> 13 skips/s, with no overlap between the two sets of runs.
  Throttling the level-0 uploads to ~30 Hz — which this file used to name as
  "the half that pays" — measured a clean null on that sweep (43 fps both
  arms, 20.08 vs 19.87 ms, 17 skips/s both), so the throttle is GONE from
  `renderSkids` and the trail's head sits at the tyre. **That verdict was
  the 20 ms frame's, not the driver's.** Re-priced at four players pinned
  540 on the far-ribbon build (2026-09-03, `docs/perf/androidtv-frame-map.md`),
  the two deck layers' `setImage` calls were 1.7 ms of a 17 ms frame at a
  few kilobytes a frame, and the count was the whole of it: every copy is
  its own kick on this driver, bytes are nearly free. Both layers now merge
  a frame's rects under a byte budget (`kUploadEventTexels`). The mip blits
  moved nothing on their own (replacing the ~7 Hz full-chain
  `generateMipmaps` with CPU box-filtered per-level sub-rect uploads is kept
  anyway — it completes the layer's no-passes design). The earlier
  attribution was taken in a frame carrying ~7 ms of a car-shadow path that
  no longer exists;
  **re-price a lever whose frame has
  changed under it rather than inheriting its verdict.** A cost that is
  invisible in the median and decides the p95 is what sets the frame rate on a
  vsync-locked display, so measure both.

**What has been measured and NOT taken** — each cost a build and a sweep —
is the "Closed" ledger in `docs/perf/androidtv-frame-map.md`. Check it before
building a lever, and add to it when one fails.

The full-screen antialias pass is OFF here (`ttp_display_antialias`) and that is a
MEASURED trade, not a dislike of the filter: turning it off buys back about one
step of render scale, which on flat high-contrast art is worth more than the
filter is. The measured cost lives beside the switch in `DisplayHost.kt`.

## Can it do 1280x720 at 60 fps? And the 30 fps mode

**MEASURE ON THE VIEW A PLAYER SEES, and no earlier number applies.** The old
harness's phone could not steer — its car scraped a wall while the AI pack drove
away, so for two days every "live" figure priced an EMPTYING ROAD. A real player
starts LAST with seven cars, their contact shadows, items and auras in frame, and
that view runs several milliseconds of GPU heavier than the wall-grinder at the
same pinned scale — the difference between "nearly 60" and "not close". A fit or
a verdict taken on any other view is about a different game.

The bench IS that view now: its player seats are autopiloted, so they drive the
racing line in the pack they started behind, in their own split-screen cells.
(The camera knob that used to stand in for this — follow the car that started in
place 7 — is deleted along with the reason for it. It also collapsed the cells to
one, so it could never price a real 2- or 4-player split.)

**540@60 IS THE FLOOR AT EVERY CELL COUNT, and a box that cannot hold it drops
frames there** (`ttp/render_scale.h` has the rule and why). The shell fact
behind it: every resolution switch resizes this window's buffer, which recreates
the Vulkan swapchain — ~54 ms on the Filament thread, one to three skipped
frames — so a move costs a hitch of its own. Where each player count actually
settles is a reading, not a rule: `docs/perf/androidtv-frame-map.md`.

**THE PRESENT RATE IS THE RULE'S NOW, and `debug.ttp.hz` is a PIN over it**
(`pinVsyncInterval`, not a setter — a setter would be overwritten a second
later and the knob would look broken). `ttp_display_scale_poll` answers a
resolution AND a divisor as one operating point. The rule only ever moves the
resolution: the rate stays the panel's own, on every panel — unless the HOST
picks Quality on the phone, which lays the same ladder out at half the rate
(`ttp_display_scale_half_rate`, `GameCoordinator.setHalfRate`). This box is
what the choice exists for: it sits below the 1080-line anchor, which is
exactly where the phone offers it.

**A PIN IS DECLARED AS A PERIOD, NOT AS A DIVISOR** (`rulePanelMs`). The rule
owns the divisor half of the point and multiplies the period it is given by the
divisor IT chose, so what crosses is ONE VSYNC — times the PIN, and nothing else.
Fold `vsyncInterval` in and the two multiplications double-count the moment the
rule picks a divisor of its own; leave the pin out and a pinned 30 Hz box is
priced against a 16.7 ms budget and shredded down the ladder to hold a rate
nobody asked for.

**`debug.ttp.hz 30` pins every OTHER vsync** — a locked, evenly-paced 30 with
the sim still ticking at 60 (only picture latency doubles; see
`DisplayHost.pinVsyncInterval`). It is an adb knob for measurement, not the
rule: on a 60 Hz panel the rule never halves the rate on its own judgement.

**THE READOUT FOLLOWS THAT PIN**, because the shell tells it to:
`DisplayHost.declarePacing` hands `ttp_perf_pacing` the panel's own present
period and the divisor in force, and the budget every share on that line is
measured against follows the divisor. So a pinned 30 on an idle box reads GOOD
against a doubled budget instead of scoring its own pacing as a dropped budget
per frame, which is what it did before the readout was told — and a readout that
stays red however healthy the run is stops being read. It is re-declared at the
HUD tick, because both halves move under a running app: the divisor from the rule
or the pin, the period from an HDMI mode change.

A scene build carries the point over: a race starts where its player count
left off and steps down if it has to, and a rung that count lost stays barred
through the build until its bar runs out. What a build also buys is a grace in
which nothing is judged (`kScaleSceneGraceSec`), because a race's first seconds
are its assembly.
`DisplayHost.build` calls `ttp_display_scale_scene` and `PerfMonitor.reset()`;
the rule does the rest.

## The picture at a reduced resolution

The box does not render at the panel's size and will not, so what it looks like
is decided by HOW it is reduced as much as by how far.

**The buffer is always a clean fraction of the panel** (`ttp/render_scale.h`'s
ladder). A scale that is not a simple ratio blurs UNEVENLY — at 2.02x some
output rows take almost one source row and their neighbours take a blend of two
— and the bands CRAWL as the camera moves, which on flat colour with thick ink
outlines is the most visible artefact there is. The rungs are LINE COUNTS (540,
720, 1080, 1620, 2160) rather than fractions, which is what makes them come out
whole on both TV panels at once — 1, 3/4, 1/2, 1/3, 1/4 against 2160 and 1, 2/3,
1/2 against 1080 — and makes the bottom rung one floor for every shell instead
of a fraction that meant a different picture on each.

**The chrome is already at native resolution** and must stay there. Only the
SurfaceView is scaled; Compose draws the HUD, the boards and the QR into the app
window at the panel's own size, which is why text stays razor sharp over a
half-resolution 3D picture. Anything that moved a label into the renderer would
lose that.

**EVERY MOVE IS A HITCH, so the rule moves rarely** (`ttp/render_scale.h`): a
rung is left on a quarter second of missed picture in ten seconds and no
sooner than three judged seconds after it was entered, climbed after a long
clean stretch, and a climb that fails doubles the wait before the next try —
across the races of a cup, which is one session, not one per race. Each scene
starts on the rung its player count last held, so a four-player race does not
start on the lobby's 1080. A lap's cost swings by milliseconds, so a rung
climbed on a quiet stretch of a track that cannot hold it on the vista is left
once and then tried rarely, never pumped. Nothing here steers off the GPU timer: it reads a paced span when the
GPU idles, and this box's resolution-independent half made every timer-based
"is there headroom?" threshold wrong for it.

**THE BUFFER'S WIDTH IS A MULTIPLE OF 64** (`applyScale`), so a two-column
split puts every cell's right edge on a 32-pixel boundary. A Pixel 7's Mali
dropped the last 16-pixel sub-tile column of a cell whose edge was 16- but not
32-aligned — a few unshaded 16x16 tiles a frame, on the frame's last pass,
in the horizon band, all race long — and they read as black squares against
the divider (2026-09-04: 2400x1080 and 1440x648 showed them in three
quarters of frames, 1920x864 never; a clear-to-magenta probe proved them
unshaded rather than drawn). Neither the folded overlay nor a constrained
render area moved them, and the box's PowerVR never had them. A 16:9 panel's
buffers were multiples of 64 already; a 20:9 phone gives up under three
percent of its width to the composer's scaling. The check is a screen
RECORDING scanned for 16x16 blocks of the clear colour (session history); a
screenshot every few seconds missed it twenty times running.

## Multiview: tried, measured, REMOVED

Every split renders the classic one-`render()`-per-cell frame here, on both
backends. A 2-eye `OVR_multiview2` arrangement shipped for a while — four cells
as two stereo passes into an array target, resolved by a `vpresentmv` pass — and
was deleted. Do not rebuild it:

- **It cannot collect the per-cell cost.** Multiview shares the SUBMISSION, and
  the per-cell term on this GPU is the scene being vertex-processed, binned and
  rasterised PER EYE, which `OVR_multiview2` re-runs per view by design.
  Decomposed on an empty scene the classic 4-pass frame floored LOWER than the
  stereo one: the array target's load/stores plus the full-canvas resolve cost
  more than the ~1 ms/cell pass floor they collected. What was left was a few
  fps of tail at four cells, and measured REGRESSIONS at two and three.
- **It was GL-only** (`glFramebufferTextureMultiviewOVR` is compiled out under
  `__EMSCRIPTEN__` and `FILAMENT_IOS`; Metal implements INSTANCED stereo, not
  MULTIVIEW), so once Vulkan became the default it was reachable on the
  FALLBACK backend at exactly four players.
- **The classic frame is slightly more correct.** A two-eye pass renders ONE
  scene state, so the per-cell mutations had to become per-PAIR approximations:
  a midpoint camera for the billboards, a cell-mask UNION for the monster ghost
  swap. Both are exact per cell again.

The measurements, the union-frustum cull, the per-eye camera setup and the
injected `stereoscopicType` material set are in git history.

## Vulkan

**VULKAN IS THE DEFAULT BACKEND on this shell, decided once per launch in
`VulkanPolicy`** (property override `debug.ttp.vk`: 1 forces Vulkan, -1 forces
GL; then the device must advertise Vulkan 1.1 via
`FEATURE_VULKAN_HARDWARE_VERSION` — Filament's floor, and Vulkan is optional
on Android, so no-ICD and 1.0-only boxes go GL from launch one instead of
after two dead boots; then the SPIR-V blob set must be in the APK; then the
boot canary — two Vulkan boots that never presented a frame and every later
launch runs GL until a reinstall). The decision is made when `DisplayHost` is
constructed and carried into `nativePrepare` and `nativeCreate` as a parameter
— the shared `ttp_display_create` ABI cannot grow a platform-private argument —
and `DisplayHost` retries the create on GL in the same call when the Vulkan
engine refuses, so a refusing driver still shows a picture. The renderer checks
for the shadow bake's `DEPTH24` format before accepting the Vulkan engine.

**THE ENGINE IS STARTED BEFORE THE SURFACE EXISTS.** A Filament engine needs no
window until its swap chain, and the surface only arrives after Compose's first
frame and the posted attach above — so `DisplayHost`'s constructor starts it
(`nativePrepare`, `TtpRenderer::prepare`: Filament's async build), the driver
comes up on Filament's own thread while main draws the cover, and the first
`surfaceChanged` collects it, waiting only for what is left. Main still makes
every `ttp_*` call: Filament hands the engine back only on the thread that
started it. A later surface (Home and back) builds its engine there, as before,
because `ttp_display_destroy` still deletes the renderer. The canary is marked
at the prepare, before the driver starts, so a driver that kills the process
still counts. Both calls carry the directory the engine keeps its compiled
shaders in between runs (Vulkan's pipeline cache, GL's program binaries),
`codeCacheDir`, which Android empties on an app update so a build with new
materials never starts from the last one's. A Vulkan
engine reads the SPIR-V twins from `assets/materials-vk/`
(compiled by `build-runtime-android.sh`; a GL blob does not parse on a Vulkan
engine, so `SceneStaging` follows `DisplayHost.usingVulkan`, never the
property). `perf-race` arms take `--vk 1`, PIN GL when unflagged (the
GL-era ledgers stay comparable), and restore the property to unset on every
exit path.

**Why it exists: the GL driver was nearly half the 4-player frame.** On this
box's PowerVR GL driver the 4P/540 GPU median reads ~27 ms; the same race on
the same box's Vulkan driver reads ~17, and the delivered rate follows (32 →
48 fps; 2P and 3P land on ~60 typical; solo's median drops too). The per-cell
"fixed term" every GL-era note calls uncollectable is therefore a large part
GL DRIVER OVERHEAD, not per-eye geometry — the `gpu ms` timer reads a
first-to-last-command span, and the GL backend thread was stretching it. The
GL-era cost model and its refuted-lever list DO NOT TRANSFER to this backend;
re-price before citing either.

**Traps already sprung:**

- **The driver's fence queries are not thread-safe, and the symptom is an fdsan
  abort somewhere else.** It backs a submitted fence with a sync fd that the
  query seeing the signal destroys, so two threads querying one fence (Filament
  does, legally: the frame thread's `FrameSkipper` and `FEngine::loop`'s
  `updateFences`) both close it. fdsan then names whoever closes the reused
  number next: libvulkan's `QueuePresentKHR`, HWUI's `eglSwapBuffers`, the ICD's
  `PVRSRVFenceDestroyI`. It is the DRIVER's bug, reproduced in a standalone
  program with no Filament, and it is per fence: two threads polling two fences
  never double-close. The pinned Filament serializes each fence's queries on
  the proprietary PowerVR driver before DDK 25.2, the first release seen with
  a lock of its own, so do not add a lock of our own. The tombstone always
  blames a bystander. What names the culprit is a GOT hook on every loaded
  library's `close()` that aborts on EBADF: it fired within seconds of launch
  before the fix, where the fdsan abort itself was rare.

- **The Vulkan driver caps 2D images at 4096 where GL reports 8192**, on the
  same GPU. The skid layer asked for 8192 and `Texture::Builder::build`'s
  precondition panicked. `TtpRenderer::init` now clamps `mMaxTextureDim` to
  `Texture::getMaxTextureSize` on every backend — the rubber grid just clamps
  one step earlier here, the quality trade the skid comment already documents.
- **A Filament panic on this shell is a silent 100% CPU hang, not a crash.**
  The ARM EHABI unwinder livelocks walking our apk-mapped `.so` (main thread
  pegged, PC bouncing between the lib and the linker's `dl_unwind_find_exidx`,
  nothing in logcat — the panic text never prints). When boot sticks under the
  cover with one thread at 100%, suspect a thrown `TPanic` BEFORE suspecting a
  loop; the debugging route that cracked it (lldb-server in the app sandbox via
  `run-as`, a raw gdb-remote PC sampler, offline symbolization against the
  unstripped `.so`) is in the session notes, since `debuggerd` wants root.

The readout, the scale rule and hz30 all behave identically on it;
`OpenGLTimerQuer`'s thread simply does not exist under Vulkan. The wider-box
driver story is what the canary + GL retry exist for: PowerVR Vulkan drivers
vary, and the observed failure shape (the silent unwinder hang above) is
invisible to a crash-loop detector.

**The Vulkan refuted-lever list is its own.** Cars are near-zero NET (their
GL-era cost was submission, and Vulkan ate it), and **the merged draw groups
move this backend's median nothing** — the merge stays for tvOS, where it is
load-bearing. Refuted here, so nobody re-derives them: a fork patch confining
each pass's Vulkan `renderArea` to its viewport while the passes still LOADED (built, verified ACTIVE in-log, measured ZERO at
720 — the driver already handles untouched tiles cheaply). The tiles a cell
DOES reach were the cost: every cell after the first loaded its whole rect back
from memory. The pinned Filament (a change proposed upstream) clears a later
view's viewport instead whenever it overlaps no earlier view's this frame: it
still holds the first view's clear colour, so the pixels are identical
(docs/perf/androidtv-frame-map.md has what it bought). Keep the cells from
overlapping, or they go back to loading. Also refuted: the sRGB-swapchain ROP encode (the prize was
~1 ms of fill when the grade was a LUT, and it flips translucent blending
gamma→linear — a look change; the fragment encode is gone altogether now); the engine's feature flags (nothing
Vulkan-tunable exists).

**`readPixels` on this driver has no `HOST_CACHED` staging memory**, so
Filament's per-texel reshape used to walk an UNCACHED mapping — every 2-4 byte
load its own memory transaction, which made every Vulkan readback several
times its GL cost. Filament carries the fix (`vulkan: bounce readPixels staging
through a cached copy before reshape`, upstream as #10347): one bulk memcpy into cached
heap before the reshape. The residual gap to GL is the bounce copy itself plus
GPU waits — not worth chasing, and no build waits on a readback any more (the
blob's reads land on the frame beat).

## Audio

**Fire OS 6 can mute this app even when the host has Sound on and remote
clicks are audible.** Use the built-in mute for tests. `ttpScenario` launches
already run silently without touching the saved setting. An explicit
`PLAY_AUDIO: default` override survived APK updates on the Fire TV Stick 4K.
In a live race, `dumpsys media.audio_flinger` showed both the mix and the
music advancing at `-inf` on both channels.

Check with `adb -s "$SERIAL" shell appops get games.paperballoon.tinytrack PLAY_AUDIO`.
To clear that override on this Stick, use
`adb -s "$SERIAL" shell appops set games.paperballoon.tinytrack PLAY_AUDIO allow`.
The check then reports `No operations.` and both streams recover immediately.
Setting the mode to `default` leaves the override in place.

**Every cue is mixed here, in Kotlin, into one `AudioTrack`, open while the app
is on screen.** It closes on `onStop` and reopens on `onStart`: an open track,
silent or not, keeps AudioFlinger's output out of standby and holds an `AudioMix`
partial wake lock charged to the app. The music bed pauses there too, and
only a bed paused there plays again on `onStart` (`AudioDevice.suspend`).
`AudioMixer` is the port of the render half of tvOS's `AudioDevice.swift` and
`CueBank` is the port of its `CueBank.swift`; read those two Swift files for the
reasoning behind the DSP, which is not repeated in the Kotlin.

It used to be a `SoundPool`, and that could only ever play eleven of the sixteen
cue families. The other five are not one-shots: four are SUSTAINED — a loop
crossfaded between baked level stops, in ONE loop phase, which is what the
manifest means by "sample-aligned" — and one is the recorded engine loop with a
LIVE lowpass whose cutoff tracks the throttle. SoundPool can loop, set a rate and
set a volume; it cannot filter and it cannot phase-align two streams. So the
engine note and the boost, squeal and brake beds were silent on this shell while
the web and tvOS played them, which is most of what a race sounds like.

What follows is worth knowing before touching it:

- **The one-shots moved into the mixer too.** The web sums everything into one
  master gain and limiter, so a one-shot on a separate output sits at the wrong
  level against the rest; the detune is a resample here, so it is free and is not
  clamped to SoundPool's 0.5-2.0; and the stream never goes cold, which retires
  the cold-play trap above rather than moving it.
- **The stream's buffer is delay on every cue**, on top of the output's own, so
  `AudioMixer` does not keep the size Android suggests: it starts short and
  grows only on a device that underruns (`fitBuffer`, logged under `AudioMixer`).
  Read the output's own share with `dumpsys media.metrics --all`
  (`device_latency_millis`), with the TV ON: without HDMI the box routes to its
  internal speaker, which is a different output. What is left of the delay the
  countdown runs ahead of (`AudioDevice.leadCountdown`, `ttp_audio_lead`), from
  what the output itself reports, and the item roulette starts that far into its
  ticking so it still ends on the reveal; no other cue is known before its picture.
- **The MUSIC is deliberately NOT in the mix**, exactly as on the web and tvOS: it
  is a `MediaPlayer` playing the APK's bundled copy (the origin is the fallback),
  outside the limiter, and it LOOPS BY A SECOND PLAYER, never `isLooping`, which
  leaves an audible hole at every wrap here (`AudioDevice.queueLoop`). To
  check a loop, wrap it while the race still runs: the results board stops the
  music by design, so a race that ends near the wrap reads as a loop that died.
  It still carries the master 0.6 (`Audio.js` sets the element's volume to
  `level * this._volume()`), and without that it sits 1.67x loud against its cues.
  The player lives on its own `ttp-music` thread: standing one up is synchronous
  binder calls and the song starts at GO, so only the engine's song pick stays on
  the frame thread.
- **It costs about 5-6% of one core** on this box — measured off
  `/proc/<pid>/task/*/stat` for the `ttp-mix` thread over a live race — for up to
  32 voices with a per-sample biquad on each engine. It is on its own thread at
  `THREAD_PRIORITY_AUDIO` and reaches the frame's thread only through a
  single-producer ring of numbers, so it cannot stall a frame and does not show in
  `doFrame`.
- **That figure is the COMPILED loop's.** Interpreted, the same mixer costs ~65%
  of a core and starves Filament's driver thread into dropped frames, and an
  install can leave it interpreted: a compile that reuses the install's vdex
  drops a few methods' code, a different few per APK, and once that was the
  merged Runnable R8 had inlined the whole mixer into. `proguard-rules.pro`
  keeps the mixer's and DisplayHost's methods as real calls for that reason. To
  check a build, dump the installed odex and look for `code_offset=0x00000000`
  on a hot method: `adb shell oatdump --oat-file=<the base.odex dumpsys package
  dexopt names> --no-disassemble`.

**The manifest is the contract and `org.json` will not tell you when you misread
it** — see `tests/androidtv-cue-manifest.test.js`, which exists because the detune
was read as a number for the life of the port while `jitter` is an object.

**A SONG'S `file` IS ORIGIN-ABSOLUTE, and the music 404'd for the whole port
because this shell added a second `/assets/`.** `audio.cc`'s `SONG` macro bakes
the path in as `/assets/audio/music/<name>.mp3`, so the URL is `baseUrl + file`
and nothing else; `baseUrl + "/assets/" + file` normalises server-side to a
directory that does not exist. Nothing said so: `setOnErrorListener` returns true
and swallows it, so the race simply ran without a bed. Both twins
RESOLVE the path rather than concatenating (`assetUrl` on the web,
`URL(string:relativeTo:)` on tvOS), which is why neither of them can show you
this one either.

## Look

Compose for layout, animation and focus; **no `androidx.tv:tv-material`**. Every
screen is **Pit Pass**, the web's `.pit-pass` scope: opaque paper, white and
livery-tinted surfaces, leaning navy Nunito, navy actions, green for Ready, red for
what is picked. All of it is custom drawing (the `Pit` kit in `Sticker.kt`), and a
Material component library would be fought at every step. What a TV needs from
Compose is the focus system, and that is in `foundation`. FOCUS is the TV's whole
pointer, so every focusable wears `pitFocusRing` whenever it holds focus, the same
navy ring as tvOS (inset on rows a list would clip), and nothing scales.

**The web is the pixel authority.** A box, a type size or a radius is typed once,
beside the piece it places, in the web's px at 1920x1080. The proof is
`scripts/diff-chrome.mjs` over `capture-shots-androidtv.mjs --out`, read by a person.

After changing track miniatures in `public/assets/pit-pass/tracks/`, run
`node shells/androidtv/scripts/bake-tracks.mjs` with `cwebp` installed. Commit
`shells/androidtv/tracks/` with its manifest. The 400 px files keep the same
decode sizes as before, 400 px for results and 100 px in the lobby.

**WHAT LEANS OR SITS OVER THE RACE IS A PICTURE, NOT A TRANSFORM.** `PitRaster`
draws each skewed piece once, with the lean in its pixels, for two reasons: API 25
rasterises a path at its local size (above), and a retained HUD layer the window
erases by its rect may carry none. The HUD's layers are static, and a place, a lap
or an item is read in their draw lambdas only.

**THIS SHELL IS DELIBERATELY SIMPLER THAN THE OTHER TWO** (the user's call, for
the box above): no blur, no shadow, no per-frame animation added for a look. The
lite set, where the web moves and this does not: pictures of the cars for its
turntables, nothing slaps in, the confetti and the champion's stars stand still, the
panel's rows snap to their rank and its dots step with the HUD poll, the countdown's
numeral cuts, the item slot lands without a pop, and "Next race" fills in six steps.
The final race times fade to paper and the podium fades in as one screen.
Keep the same focused button across the swap. The between-race standings
keep their separate points count and row movement.

**Pictures come through `PitArt`**, which is the only thing that decodes them: at
file size they do not fit this process. A picture is decoded near the size it is drawn
at, a board's large ones go with the board, and the lobby's small ones stay.

`Tokens.kt` reads the staged `design-tokens.json` — the same file the web's CSS is
baked to, and Pit Pass is its `pitPass` key, read through `Tokens.pit`. Of the
top-level tokens this shell reads only the liveries and the unitless numbers. **No
colour that exists in that file may be spelled again in
Kotlin.** What the file does not carry, the ABI usually does: the cup palette is
`ttp_ui_cup_tint_rgb`, the cup-less wash is `ttp_ui_neutral_tint_rgb`, the
schematic is `ttp_track_schematic_json`. Look for the export before concluding
there is none — a TODO in this shell claimed one did not exist while `ttp_ui.h`
was recording that the FIRST TV shell had made the same claim and copied the
table anyway.

Compose behaviours that quietly break chrome, all found by putting a shot beside
the browser's:

- **`Modifier.alpha` CLIPS.** It is `graphicsLayer(alpha, clip = true)`, so
  anything drawn OUTSIDE its own bounds under it — the focus ring, a seat's
  corner mark — is cut off. Fold the opacity into the colours instead, or use
  `graphicsLayer { this.alpha = … }`, which does not clip.
- **`Box` does not pass its minimum constraints down** (`propagateMinConstraints`
  is false) and aligns `TopStart`. A `defaultMinSize` handed to a composable that
  wraps its content in a Box inflates the WRAPPER: the visible face stays at its
  natural width and the surplus becomes dead space beside it.
- **Draw modifiers run in CHAIN ORDER**: a `drawBehind` is behind everything
  AFTER it in the chain, not behind the composable, so the focus ring goes
  before the face's `background` or it is painted over.
- **`focusable()` ON A SCROLL CONTAINER IS AN ANR.** A focusable asks its nearest
  scrollable ancestor to reveal its own bounds when it takes focus, so
  `verticalScroll(state).focusable()` on ONE modifier chain asks a container to
  scroll itself into view — content taller than the viewport and all — and it
  never settles. Nothing is logged about scrolling and nothing crashes: the
  process is killed with `ANR ... Force finishing activity` a beat after the
  press, having drawn nothing. Focus goes on the VIEWPORT and the scroll on the
  content inside it. This is the shape every d-pad-scrolled page wants (see
  `LicensesScreen.LicenseText`), so it will come up again.

**The pause and link bands stand on a FLAT wash, as on the web.** Nothing here can
blur the race: that picture is the SurfaceView, composited by SurfaceFlinger in a
layer BELOW the app window, so no `RenderEffect` or modifier anywhere in the view
hierarchy can ever see it. The scene's edge vignette is
decided the same way and is not Android's alone: see `docs/native-port/shells.md`
(Decided, not owed).

## The info board

The legal branch behind the lobby's ⓘ: privacy and imprint as QR cards, the
attribution list, and the license texts it drills into. `docs/native-port/shells.md`
item 16 is the obligation and `Screens/InfoView.swift` + `LicensesView.swift` are
the reference; what is decided HERE is below.

**The list is STAGED DATA, not generated Kotlin.** tvOS bakes a `Legal.swift`
because its bundle compiles out of the directory it stages into; here `assets/`
is already how this shell reads everything it did not type (the tokens, the cue
manifest, the fonts), so `scripts/gen-legal.mjs` writes `assets/legal/credits.json`
and `Legal.kt` reads it. A generated source set in Gradle would buy nothing. Both
generators share `scripts/shell-credits.mjs`, so only the DELTA — what an .apk
ships that a browser does not, and the reverse — is this shell's. **This is the
one reason `stage-assets.sh` needs node**, and it says so by name if there is
none.

**Every row opens, and that is more than the web page does.** On /licenses.html
each licence chip is a LINK to the entry's terms — the served notice, else the
canonical URL — and a television can follow neither, so a CC-BY or CC0 row named
its licence and gave the room no way to read it. Notice-tier rows open the notice
this build ships; the rest open the licence's own text, one shared copy per id in
`shells/licenses/` (both TV shells read it; the web still links out). The
distinction between the two is the GENERATOR's, never a board's: `notice` still
means the copy that discharges an obligation, and the gates still key on it.

**The branch is the SHELL's navigation, and the model knows nothing about it.**
`ttp_ui.h` owns the screens a party moves through; this stack is reachable only
by the remote, pushes nothing on the wire, and no phone can open or close it —
so `GameState.infoPath` is shell state and `MainActivity`'s back callback unwinds
it BEFORE asking `ttp_ui_back_effect`. Ask the model first and a viewer reading a
license text gets dropped into the lobby, because what it answers is the lobby's
answer.

**The boards are laid out from tvOS's safe area, not the token's.** Every
other full-screen board takes `Tokens.safeMarginX/Y`; these three take
`Tokens.legalInsetX/Y`, the system safe area the tvOS twins stand on. The screens
gallery reads the two shells' boards side by side, and at the token's 2.5% this
shell's list and version line sat visibly nearer the bezel than the Apple TV's for no
reason a viewer could name. They are typed by hand because their source is Apple's
platform.

**The ⓘ is in the top right corner, as on tvOS**, where the web keeps its own corner
keys. The perf readout and the error box are at the bottom right, out of its way.

**The lobby's focus park ports, and do not delete it as tvOS ceremony.**
Compose looks like it seats focus on nothing until a d-pad press arrives, and it
does not: it grants focus to the first focusable in traversal order the moment
the WINDOW takes focus, which here is the moment the cover lifts and
`FLAG_NOT_FOCUSABLE` drops. So a board with one control opens with that control
lit up — the first build of the ⓘ came up already blue, in the corner of a screen
the room is reading a join code off. The park is an empty focusable strip along
the bottom edge, and it REQUESTS focus when the cover lifts. Declaring it first
in the Box is NOT what makes the grant land on it — that was tried, measured, and
the badge still came up blue; tree order only decides where the strip sits.
tvOS needs the same park (`LobbyView.focusPark`) for the same reason.

**A COVERED BOARD MUST REFUSE FOCUS, and being covered is not refusing.** The
board under an info page keeps every focus target it had, park included — so the
symptom is focus on NOTHING, not focus somewhere wrong. `RootScreen` cancels the
ENTRY and the park reclaims focus when the page closes; both sites carry the why.
The trap is reaching for `canFocus = false`, which is what `focusGroup` already
sets: it deactivates the group and leaves its children reachable.

**THE LINK OVERLAY TRAPS THE FOCUS**, which is what keeps a press off every board under
it: `LinkOverlay` takes it and cancels each exit, so a board's `requestFocus` is refused
while it stands. A board therefore takes its focus through `firstFocus`, which asks
again when the overlay goes; a bare `LaunchedEffect(Unit)` leaves it dead after a
dropped link.

**The license text scrolls by handling the d-pad itself.** `verticalScroll` is
driven by drags and by the focus system bringing a child into view, and a page of
unbroken text on a box with no pointer has neither — so the container is
focusable and turns Up/Down into a half-page `animateScrollBy`. The tvOS twin
slices its text into invisible focus stops instead, because a tvOS ScrollView
moves ONLY to reveal a focused view; that mechanism is that platform's tax, not a
design to copy.

## The screenshot harness

`Scenarios.kt` stands each gallery screen up from fake data so it can be
photographed with no relay, no phone and no party — the Kotlin twin of
`shells/tvos/.../Harness/Scenarios.swift` and of `public/display/TestHarness.js`,
sharing their scenario NAMES through `public/shared/galleryScenarios.js`.

To check recovery from a missing field, launch `--es ttpScenario chain` with
`--ez ttpTestMissingScene true`. The harness releases the old field under the
first results board. A working surface must still let Next race build the new
field. Look for `TtpShot: ready chain` after the second countdown appears.

It is **cheaper here than anywhere else**, and the reason is worth knowing before
anyone ports the tvOS approach: Android has a screenshot verb. `adb exec-out
screencap -p` returns the panel with the Filament SurfaceView composited under the
Compose chrome, so there is no test target, no `androidTest` source set and no
result-bundle export — the whole runner is `scripts/capture-shots-androidtv.mjs`,
which is `am start`, `logcat`, `screencap`.

Three consequences of that:

- **The scenario arrives as an INTENT EXTRA** (`--es ttpScenario <id>`, plus an
  optional `--es ttpTrack <id>` and `--ei ttpPlayers <n>`), read once in `onCreate`
  and applied at the end of `boot()` — nothing game-side exists before the surface
  does. `--ei` for the count: `--es` hands `getIntExtra` a String and it answers
  the default without a word.
- **Readiness is a LOG LINE**, `TtpShot: ready|unsupported|failed <id>`, because a
  log line is what adb can observe. It is emitted once the scenario's own scene has
  landed AND the engine has PRESENTED a few more frames; never sleep instead, or
  one run in five photographs a cold shader compile.
- **A BUILT scene is not a scene on the glass**, and on this emulator the gap is
  seconds: the engine stops presenting for as long as eight of them a little after
  a scene lands (`ttp_display_frame` answers 0 throughout), so every card whose
  dressing ran a few seconds past the build came back as a perfect HUD over a BLACK
  surface. `DisplayHost.framesPresented` is what the harness waits on, and its
  timeout has to OUTLAST that stall rather than expire inside it. A scene under
  a full-screen board stops presenting once it has settled (`DisplayHost.tick`),
  so `DisplayHost.idling` answers the wait too. This is the
  "frames presented counter" the tvOS harness names in its own comment as the
  honest fix and does not have.
- **IT PHOTOGRAPHS WHATEVER IS INSTALLED**, because it never builds and never
  installs — and it stamps every row with the WORKING TREE's sha, so a box one
  build behind produced an Android column labelled with a commit it does not
  show, beside three columns that do. `versionName` carries the short sha for
  exactly this, and the script now refuses to shoot a box that disagrees with the
  tree. A dirty tree can only be checked as far as its commit; that is the honest
  limit, not a reason to skip.
- **A MOVING SCALE PHOTOGRAPHS A GLITCH.** A render-scale move can land under
  the shot, and the frame it catches — laid out for the old buffer, drawn into
  the new one — is one cell blown up over the whole surface: the one-vsync
  flash `DisplayHost` accepts at every step, not a driver fault. The script
  counts `DisplayHost`'s `render scale ->` line around each screencap and
  retakes when it moved.
- **`am start -S`** (force-stop first) is REQUIRED, not tidy: the activity is
  `singleTask`, so without it a second launch reaches `onNewIntent`, `onCreate`
  never re-runs, and every scenario after the first photographs the first one's
  screen. It is safe here despite the shell's usual never-force-stop rule, because
  a scenario never opens the relay and so creates no room to recover.

One scenario is not a screen: **`bench` is a live race for the frame-cost bench**,
with no picture anybody wants a photograph of, so it has no gallery card. It is
here because it needs exactly what the other scenarios need — a race with no
relay, no phone and no party — and because the seats a harness fills now DRIVE:
`Scenarios.standUp` latches `ttp_race_autopilot_players`, so every scenario races
a real field instead of a row of cars that accelerate away, never turn, and pile
into the first corner. The latch is a process global, and Back does not end the
process, so `MainActivity.onCreate` clears it on every launch.

The rule it lives under is the ledger's: **a harness may fabricate its INPUTS, but
it must not own a second copy of the road.** Every screen goes through the walk the
live game takes — `applyPick` for a pick, `ttp_room_add_player` for a party,
`ttp_race_start_live_json` for a launch, `ttp_ui_results_view_json` for a board.
`PartyNet.applyPick` and `PartyNet.setTrack` came back with it, which is what
`tests/shell-deadcode.test.js` had been holding them out for.

## Build

```
npm run build:androidtv -- release install     # engine (both ABIs), assets, APK, onto the box
npm run build:androidtv -- debug              # the same, unsigned-by-any-real-key debug variant
scripts/androidtv-cycle.sh                    # the perf loop: materials + one ABI + install + launch
```

`shells/androidtv/scripts/build.sh` is the tvOS `build.sh`'s twin and the only
thing that needs to be remembered. What it wraps:

- **The engine** (`native/scripts/build-runtime-android.sh`) stays a separate
  cross-compile. Gradle is deliberately NOT wired to CMake through
  `externalNativeBuild` — that would put the Filament SDK path, the pinned NDK and
  the fork checkout behind an IDE's idea of when to build. Two build systems, one
  hand-off, and the hand-off is a directory of `.so` files.
- **The staging** (`scripts/stage-assets.sh`) is Gradle's, on `preBuild`. It is a
  file copy rather than a build, and the ordering rule it used to carry in prose —
  staging copies what the engine step produced, so running it first bundles the
  PREVIOUS build's materials — is now a property of the build instead of a rule
  someone has to remember.
- **A stale engine is an error**, not a silent success. `checkEngine` fails the
  build when `jniLibs/*/*.so` is older than the newest source under `native/`,
  because Gradle will otherwise package last week's engine into a perfectly good
  APK. This is the shell's answer to what `npm run check:artifact` is for the web
  (root rule 6). `-PttpNoEngine` is how the CI leg says it has no engine on
  purpose.
- **The engine exports only what the VM binds by name** (`native/runtime/
  ttp_android.map`): `JNI_OnLoad` and the `Java_*` surface natives. So the
  shipped `.so` names none of its own functions, and anything that symbolizes
  it — a tombstone, a profile — reads the unstripped link the script keeps per
  build id under `native/build/android-symbols/` (a store build's are a
  `release.yml` artifact): `ndk-stack -sym native/build/android-symbols -i
  <tombstone>` picks the right one by the build id each frame carries.

**NEVER `./gradlew install<Variant>`. Assemble, then `adb -s "$SERIAL" install`.**
Gradle's install task installs on EVERY attached device, and this tree is worked
in many worktrees at once — so one agent's install lands its APK on the box
another is measuring, and on any emulator either has open. It does not read as an
install: it reads as YOUR build crashing, because the process that starts is
someone else's. `shells/androidtv/scripts/android-device.sh` is the one device
rule (`ro.build.characteristics` says `tv`, `TTP_SERIAL` overrides, an AVD only
ever by name) and both shell entry points source it.

**The release variant is signed, and which key depends on the machine.** The
secrets are looked for in two places (`app/build.gradle.kts`): `keystore.properties`
beside the Gradle root, which is what the release workflow writes on a runner,
then `~/.android/tinytrack.keystore.properties`. THE HOME ONE IS THE NORMAL
ANSWER on a dev machine, because it is per-machine like the .jks it names and
this tree is worked in many worktrees at once — the in-repo file is gitignored,
so a per-worktree copy reaches exactly one checkout and the others quietly sign
with something else. With neither, `signingConfigs.debug`, which AGP generates on
demand — so a fresh clone and CI still build an installable APK with no secret,
and release and debug upgrade over each other there. Unsigned is the one thing it
is never: `app-release-unsigned.apk` is what no device takes. That debug-key
fallback is also why the release workflow verifies the shipped bundle's
certificate against the keystore instead of trusting the build to have failed.

**A box remembers which key it was installed with**, and Android refuses an
update across signers (`INSTALL_FAILED_UPDATE_INCOMPATIBLE`). The only way over
is `adb uninstall`, which takes the app's data with it: the cup progression, the
mute flag and the last track (`SharedPreferences`), plus the blob cache and the
saved room in `cacheDir` — of which only the progression does not rebuild itself.
That is the whole cost of letting one worktree fall back to the debug key.

**R8 is ON in release**, and `app/proguard-rules.pro` is worth reading before
touching either: the bridge is bound by NAME from `JNI_OnLoad`, so a rename is an
`UnsatisfiedLinkError` at the first frame, and the file's most important entry is
the keep it deliberately does NOT have (`BuildConfig`, and why). Off, the dex was
20.1 MB of a 22.8 MB APK; on, it is 2.0 and the APK is 16.8, of which 12.3 is the
two ABIs of the engine. R8 also needs more than Gradle's default daemon heap —
`gradle.properties` exists only for that, and the failure without it names neither
R8 nor memory ("Gradle build daemon has been stopped").

**CI compiles the Kotlin half** (`.github/workflows/androidtv.yml`), release
variant, without an engine. It is compile-only for the reason `native.yml`'s NDK
leg is: a runner has no TV. Nothing built the app at all before it.

**A release tag ships the signed `release` bundle** (`.github/workflows/release.yml`)
to Play's Android TV open test (`tv:beta`). It is a separate workflow rather than
`androidtv.yml` with a keystore because a store build needs the REAL engine, so
it carries the whole native chain a runner lacks — the pinned Filament fork built
for both ABIs, the NDK that fork pins, and the host `matc` for the SPIR-V
material set. That is cached on `filament.pin` and kept warm on `main` by
`native.yml`'s `release-android-sdk` job.

`versionCode` is pinned at 1 in the build file and overridden per upload with
`-PttpVersionCode`, because Play refuses a code it has already seen while a
sideload refuses one lower than what is installed. Codes are one space across
every track, including the ones a retired phone-test bundle used, which is why
the workflow's formula looks odd; its comment says why it must not be simplified.
