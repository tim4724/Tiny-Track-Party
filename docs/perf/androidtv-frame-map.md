# The Android TV box: where the frame goes, and what has been tried

The one perf record for the reference Android box. It replaces two files that
had grown to 2,500 lines between them: this file's earlier dated narrative and
`androidtv-4p-plan.md`, the four-player plan whose goal was met and whose
machinery (sub-floor rungs, the 30 Hz backstop, the masked silhouette loop,
the road-space shadow layer) no longer exists. Every reading below is dated
and names its build, so a code comment pointing at "the frame map, <date>"
still lands on its entry. The full text of each entry, with its arms and
readings, is in git: `git show e3299bc5:docs/perf/androidtv-frame-map.md` and
`git show e3299bc5:docs/perf/androidtv-4p-plan.md`.

The RULES for measuring (and the traps behind them) are in
`shells/androidtv/CLAUDE.md`; the renderer's mechanisms are in
`native/renderer/CLAUDE.md`. This file holds what was MEASURED: numbers rot,
so they live here, stamped, and nowhere else.

## The box

| | |
|---|---|
| Device | Google TV Streamer (kirkwood), Android 14 / API 34, 32-bit userspace (armeabi-v7a) |
| GPU | PowerVR Rogue GE9215, Vulkan driver 23.2. A tile-based deferred renderer with hidden-surface removal: opaque overdraw is free and draw ORDER is not a lever |
| Vulkan facts (`cmd gpu vkjson`) | max 2D image 4096 (GL reports 8192); `samplerAnisotropy` supported (16x); `shaderFloat16` supported and real (forcing vroad's fragment highp cost +1.3 ms, 2026-10-04) |
| Backend | Vulkan, the shipping default. GL is the fallback for boxes without a Vulkan 1.1 driver; it has its own section below, GL-era numbers do not transfer to Vulkan arms, and the GL frame is bound by Filament's backend THREAD where the Vulkan frame is bound by fill |
| Output | The HDMI mode does not reach the app's buffers: at 3840x2160@60 (a capture card, 2026-10-17) the SurfaceView is still 1080 lines tall and the hardware composer scales it, so `--pin 0.666667` is 720 lines on either panel. The shell user cannot switch the HDMI mode (`set-user-preferred-display-mode` is refused), so whether a 4K output costs the GPU anything through scan-out bandwidth is unmeasured |
| Thermal | Cold after a reboot reads 3% off warm. Never throttles: a 15-minute 4P soak peaked at 48 C on the board against a 76 C first trip point, GPU cooling device at 0 (2026-10-09) |

## Where it stands

The [December 17 measurements](#android-tv-race-performance-2026-12-17)
cover per-camera geometry trimming and the rejected 864p experiment.
Android TV keeps the shared resolution ladder and input handling.

**What each split gets** (2026-12-11, `9ab27c11`, lite, adaptive 100 s
races, one per track on glacier, gulch, driftwood, pretzel and gauntlet; the
Streamer on Vulkan, the stick on GL). The rung is where the race settled: a
bench race is a fresh launch from 1080, so the opening seconds above it are
not what a party sees (a split starts where its last same-size split settled).

| split | Streamer, Performance | stick, Performance | stick, Quality (`--hz 30`) |
|---|---|---|---|
| 1P | 1080, or 720 on gulch and gauntlet; 59.4-59.9 fps | 720, 59.2-59.9 fps | not run (1080 on 2026-11-13) |
| 2P | 1080 on all five, 59.6-60.0 fps, 0-0.3 skips/s | 540 (pretzel 720), 59.1-59.6 fps | not run (1080 on 2026-11-13) |
| 3P | 1080 for 64-94 s, then 720 (gulch holds 1080); 58-59.9 fps | 540, 53.5-58.4 fps, 1.6-6.4 skips/s | 1080, 28.7-29.9 fps, 0.1-0.4 skips/s |
| 4P | 720 on all five, 59.8-60.0 fps, 0-0.2 skips/s | 540, 43.7-51.5 fps, 8-16 skips/s | 720 on all five, 29.0-30.0 fps, 0 skips/s |

The Streamer in Quality holds 1080 at 30 fps with no skips at 3P and 4P
(glacier, gauntlet). Against the record: the Streamer reads as on
2026-10-22 and 2026-11-28; the stick's 4P/540 at 60 Hz is +1.2-1.4 fps on
driftwood and glacier against "The road strip per cup", inside that table's
noise; the stick's 4P Quality now holds 720 on every track (see Open,
Driftwood). One race per cell, so none of these is a paired verdict.

**The pinned frame** (2026-10-22, the package on `0d2e5286`). Every player
count runs at 60 fps; what differs is the resolution. Pinned, pretzel, 75 s
races, after the fragment package and the car-shadow ring (the last two rows
of the shipped-levers table):

| players | rung | heavy p50 | skipped frames a race | clean seconds |
|---|---|---|---|---|
| 1 | 1080 | 11.4-11.9 ms | 14-23 | 68-69 of 75 |
| 2 | 1080 | 12.1 ms | none | 75 of 75 |
| 3 | 1080 | 13.6-14.3 ms | 9-18, at most 4-6 in any 10 s | 65-67 of 75 |
| 4 | 720 | 11.9-12.6 ms | 8-9 | 67-68 of 75 |

These were three-core readings. On four cores (2026-10-23) the same pinned
races read 1P/1080 14.3-14.7 ms heavy (skips 28-45), 3P/1080 14.8-15.6 and
4P/720 12.6-13.3, on both `2402e26a` (the old pin) and `191648db` (the new
one), alternated installs: the pin bump is not the difference.

Adaptive, 100 s: one and three players race the first ~59 s at 1080 (0.3-0.4
skips/s) and step to 720 once, where they stay; four players place from the
lobby's 1080, fail it in 2 s and hold 720 with 0.2 skips/s (83 of 97 clean
seconds). The 720 rung is 40-60% idle for every count, so the next lever on
the box is the ladder (Open), not the frame.

Re-read on the road strip's tracks on 2026-11-28: "The road strip per cup"
has the table per player count.

Before the package, pinned on `0d2e5286` the same day, 4P/720 read 14.2-14.9
ms heavy and 1P/1080 17.2-18.7 (1.9-2.8 skips/s): the built roster
(`44ed7176`) and the kerb bevel (`95b5edea`) had grown the frame from the
13.0-13.2 / 15.7 of the 2026-10-17 record (the scene budget's recorded worst
frames are +2.8% / +7.8% on pretzel since its last record), and neither was
priced on the box.

**The 4P heavy second at 720, assembled** (2026-10-17, `eca93da5`, before
the two levers above; pretzel, ablations against two base
runs at 12.98 / 13.22 ms heavy):

| item | ms | |
|---|---|---|
| the deck | 3.8 | its AREA: the fragment is two taps and a mix, and `LOD_ALL` null says its vertex count is not it |
| the empty frame | 2.7 | four passes, their clears, the sky dome's fill; ~0.4 ms per extra cell: per-pass fixed work and kick gaps, the first pass's full clear, and the HUD window's GL work inside the timer (Closed > Pass structure) |
| terrain | 1.5 | the fill it covers; no member dominates (hills, ground, lawn discs, structures each 0.0-0.5) |
| dressing | 0.8 | |
| decals + the car-shadow pass | 0.8 | `TTP_FEAT_ROAD_DECALS` also hides the shadow pass |
| cars | 0.7 | |
| rubber tap | 0.4 | |
| sun-vis taps | 0.3 | the deck's, the ground's and the structures' |
| paint, effects, sky, fog | under 0.3 each | |

About 11.5 of 13; the remainder is the overlap an ablation cannot see.
Every static surface is unlit with its light baked; only what moves lights
live, per vertex. Nothing per-pixel is left to strip without changing the look.

**What the GPU is doing in a heavy frame** (2026-10-22, `0d2e5286`, the
vendor render-stage trace with its 28 counters at 1 ms, pretzel):

| | 4P/720 | 1P/1080 |
|---|---|---|
| kicks per frame | exactly 4 TA (vertex/binning) + 4 3D (fragment), no partial renders | 1 + 1 |
| the chains | TA 1.80 / 3.19 / 2.54 / 2.95 ms serial on its queue (10.5), 3D 3.80 / 2.66 / 3.39 / 1.98 (11.8), first TA exposed 1.7-2.0, ~0.15 between 3D kicks | TA 2.65-3.0 exposed, 3D 12.2-13.5 |
| fragment shader load | 55-60% | 90% (saturated) |
| vertex shader load | 21% | 21% of a frame whose TA phase is ~17% of it: the TA is vertex-ALU bound |
| texture unit / memory interface / register overload | 37% / 12% / 0 | 47% / 2% / 0 |
| cycles per fragment, per vertex | 12-15, ~51 | ~29, ~50 |

The GPU clock reads 650 MHz on every sample of every race (DVFS never moves;
the operating-point table is unreadable without root). Memory bandwidth, the
texture unit, register pressure and depth traffic (never stored) are not the
bound anywhere; shader ALU is, fragment first. Within a frame the later cells'
TA hides under the earlier cells' 3D with 0.6 / 0.9 / 1.5 ms of slack, so at
4P/720 a fragment cut converts up to ~1.2-1.5 ms before the TA chain binds;
at 1P/1080 fragment cuts convert 1:1 and the exposed first TA is on the
critical path of every frame. Whether frame N+1's first TA can run under
frame N's last 3D cannot be read off a trace (the tracer stalls submission so
no traced boundary is backed up; two counts read off traces, "5 of 715" and
"268 of 682", were both artefacts, see the traps). The early swap-chain wait
arm answered it (Closed > Pass structure): where the GPU runs behind the
compositor, at 1080, the image-ready wait is on the critical path and letting
the vertex work run ahead of it is worth 0.5-1 ms of the heavy seconds; at 720
the image is free before the frame is submitted and the arm is null, so the
driver overlaps frames no further than that. Until 2026-10-22 the command
stream forbade even that much (the car-shadow pass staged three buffer copies
at the head of every frame, each waiting on the previous submission and fenced
by a `TRANSFER -> VERTEX_INPUT` barrier; the ring below removed them, and the
first TA still starts ~0.25 ms after the two head kicks that remain).

**The cost model.** The frame is `fixed + fill * s^2` (`s` = lines/1080). 4P
pretzel on 2026-10-12 fitted `6.6 + 23.9 s^2` within 0.3 ms at four pins;
after the display-space change the fixed half is near 4 ms. By that split two
players would cost ~12 ms heavy at 1080 and three ~17; pinned, they read 13.5
and 15.7 (Open, below).

**The CPU side is not the bound.** At 4P both the frame thread and Filament's
backend (`FEngine::loop`) sit near 6.5 ms of the 16.7 budget (2026-10-03,
pinned 432). On the frame thread `cellRender` (cull and command generation,
per cell) is the only phase that scales with cells; `cars` fell from ~1 ms to
0.2-0.4 when the shadow left the CPU raster. What is left on the backend is the
present submit (~24%) and ~7-9 us of driver per draw — not one fault.

## The shipped levers, in order

What each bought, on the build and arm of its day (4P unless noted; "heavy" is
the heavy-30% GPU p50, the only saturated number). Mechanisms are in the
comments beside the code.

| date | change | measured |
|---|---|---|
| 2026-08 | Vulkan the default | 4P/540 GPU median ~27 -> ~17 ms; 32 -> 48 fps |
| 2026-08-23 | staging-buffer bypass | ~1.5 ms off the fixed half |
| 2026-08-24 | `timeBeforeEvictionFbo` 3 -> 60 (`TtpVulkanPlatform`) | backend thread 9.3 -> 7.0 ms/frame; `RGXAddRenderTarget` and FBO churn gone from the profile |
| 2026-09-02 | the deck's far ribbon (`LodRange`, `chooseLods`), chunks of 26 rings, `kLodPx` 2 | vista heavy 20.95 -> 14.2-14.5 at 432 |
| 2026-09-02 | static sheets and kit copies BAKED (`Mesh::bakeLight`, `MergedGroup::baked`) | heavy 14.6 -> 13.5-13.9 at 432 |
| 2026-09-03 | upload rects merged per frame (`kUploadEventTexels`): every `setImage` is its own kick | 540 heavy 17.4 -> 15.4-15.9 |
| 2026-09-04 | the 2D overlay folded into the cells' passes (a load and store of the whole canvas for a few rects) | -0.7 to -1.1 ms heavy |
| 2026-09-04 | rubber mips: one level per frame (`refreshSkidMips`) | clean 28/31 -> 31/34 of 40 |
| 2026-09-09 | snow cloud: `count / cells` sprites, three vertices each, `lite` at 3+ cells | glacier 4P/540 typical 18.4 -> 15.5 |
| 2026-09-09 | terrain relief grid 4.5 u -> 9 u | ribbon 720 heavy 23.4 -> 22.5 |
| 2026-09-10 | sheets cut tile-major (`kSheetTile` 48 u) | -1 ms on quiet seconds, vista unchanged; +0.5 ms frame thread |
| 2026-10-03 | car-shadow texture kept bound, three Views per cell (`mCellRing`), no software divides in the raster | backend -1.1 ms/frame, main -0.5 |
| 2026-10-03 | boost-streak buffers in a ring of three: one staged write serialises the whole frame | 540 skips 1.5-1.7 -> 0.4-0.7/s |
| 2026-10-03/08 | the window stops painting under the surface, then clears only tracked rects (`WindowErase`) | pretzel 720 skips 539 -> 416 per 80 s, tidepool 394 -> 259 |
| 2026-10-04 | deck layer uvs computed per vertex (non-dependent reads) | 1080 heavy 34.0-34.9 -> 33.1-33.6 |
| 2026-10-04 | race HUD sticker groups in retained layers | RenderThread 328 -> 132 ms/s; 540 skips to 0.0-0.1/s |
| 2026-10-04 | snow flakes and cars drawn only into the cells that can see them | glacier typical 12.6-12.9 -> 11.7-12.0 |
| 2026-10-06 | coarse flowers (the user's pick over fewer or swapped ones), exact vertex weld, per-cell far forms (`meshopt_simplify`) | flowers: pretzel heavy 15.7-16.9 -> 14.8-15.7; weld: flurry skips 43 -> 24 per 80 s; far forms: flurry 13 -> 8 |
| 2026-10-06 | compositor timing off (`isCompositorTimingSupported`), clamp-free mip filter | beginFrame worst 4.3-5.4 -> 1.5-3.5 ms |
| 2026-10-06 | the bench compiles `speed`; the APK carries a baseline profile | an adb install runs at `verify`, which is not what a player runs |
| 2026-10-08 | AudioMixer / DisplayHost keep rules (an interpreted mixer starved the driver thread) | pretzel drops per race 15.4 -> 9.8 |
| 2026-12-10 | a GENERATED baseline + startup profile (`:baselineprofile`, so R8 lays the startup classes out first), installed with its `.dm`; the relay dialled before the boot's preview build; the roulette's flicks and the lobby/results fades read in draw, the item ticks and the results tally in scoped `derivedStateOf` reads | speed-profile both arms, same data, two interleaved rounds of 7 cold launches: first frame 445 -> 423 ms, cover lift 1888 -> 1855, `racing` scene up 2950 -> 2914. In race (tidepool 4P, 720, `--compile profile`) both hold 60; worst-second GPU 17.8-18.2 -> 15.2-16.9 ms, within the lap's spread |
| 2026-10-08 | later cells clear their own viewport instead of loading it (fork, proposed upstream) | pretzel 720 drops 425 -> 237 per 80 s, tidepool 232 -> 58 |
| 2026-10-09 | opaque triangles reordered for vertex reuse (deck ACMR 2.0 -> 1.14) | tidepool heavy 15.9 -> 15.1 |
| 2026-10-09 | the item roulette without its transform (Android only) | pretzel skips 158 -> 119 a race; the window's cost, not Filament's |
| 2026-12-11 | a collected box's shadow stamp drops out of the deck's decal list at the grab instead of fading over the poof (zero-alpha statics are skipped) | Streamer, Vulkan, 1P pinned 1080: a dropped frame ~105 ms after EVERY own pickup (31/31 on tidepool; pretzel and gulch alike) -> 0/9 on tidepool. The roulette, the whole HUD, the item effects and the cues each ablated null; `TTP_DEBUG_NO_DECAL_STATICS` removed it; snapping the fade (no per-frame uniform rewrites) without skipping the zero-alpha stamp did not |
| 2026-10 | VkPipelineCache persisted across launches (off by accident from the fork's gate on 2026-10-07 until 2026-11-04: it needs `backend.vulkan.enable_pipeline_cache_persistence`) | first-use pipeline compiles off the race |
| 2026-10-14 | paint loop bounds box; B-spline gate at 0.6 x remapLo; deck and ground in `vertexDomain : world` | -0.9 to -1.75 ms heavy together; clean 38-41 -> 57-59 of 75 |
| 2026-10-14 | sky as a vertex-gradient dome at each cell's eye, not a cubemap skybox | -0.5 / -0.7 ms heavy |
| 2026-10-17 | the car shadow as one draw per car on the deck, clipped to the stamp's support | -1.4 to -1.8 ms heavy against the road-space layer; skips ~75 -> ~20 per 75 s |
| 2026-10-17 | the scene authored in display space: no fragment encodes | -1.4 / -1.5 ms all seconds; 4P holds 720 all race |
| 2026-10-22 | the car-shadow pass's vertex and index buffers in a ring of three (the streak ring's rule: a buffer an in-flight frame still references is STAGED, three copies and a `VERTEX_INPUT` barrier ahead of every frame's first TA) | head transfer kicks per frame 5 -> 2 (per-submission trace fold); skipped frames per 75 s, three alternated rounds on one install: 1P/1080 555 -> 474, 3P/1080 839 -> 652, 4P/720 153 -> 74 (one round dominates); the GPU timer cannot see it (its interval starts after the copies) |
| 2026-10-22 | the fragment package: no scene material writes `emissive` (Filament's addEmissive exposure maths left every unlit fragment), display-colour varyings mediump, the fog composite and the deck's chunk-local arclength folded per vertex, the deck's vis tap on a bare .xy varying | against the ring arm, alternated installs, pretzel: 1P/1080 heavy p50 18.0-18.8 -> 11.4-11.9 (-6.6 ms), skipped frames per 75 s 606 -> 54, clean seconds 53-54 -> 68-69; 4P/720 heavy 14.5-14.6 -> 11.9-12.1 (-2.6), skips 46 -> 17, clean 60-62 -> 67-68. Far beyond the deck's flat ceiling (-1.8 / -0.2 below), so most of it is the emissive and mediump halves on EVERY material: the folds alone had read -0.76 at 1P/1080 and null at 4P/720 |
| 2026-10-23 | every car's contact shadow in ONE draw: the car's frame per vertex, the model stamps as tiles of one atlas, one instance with no per-frame uniform write (all backends; the pixels are the same, judged on GL, Vulkan and the web with `TTP_DEBUG_SHADOW_SOLID`) | GL, four cores, 4P/720 pinned, three alternated installs against `191648db`: Filament's backend thread 574-593 -> 541-569 ms of CPU a second (~-0.5 ms a frame, no overlap on either track), pretzel skips 33 / 63 / 43 -> 38 / 28 / 45, tangle 58 / 53 / 28 -> 34 / 16 / 39, clean seconds 54-61 -> 59-66 |
| 2026-11-08 | rubber mip levels 1-3 refreshed every stamping frame, the rest on the throttled pass (`kSkidNearLevels`): rivals' trails ahead had stepped ~4x a second | tidepool 4P, rotated rounds on one probe install, mip copies/frame 1.0 -> 3.5: Vulkan 1080 heavy 19.05 -> 19.44 (eight arms spread 18.5-19.5; the whole chain, 10.8 copies, read 18.50), Vulkan 720 clean 45/45 both rounds (whole chain 44/45); GL fallback 540 clean 40-41 -> 33-37 (whole chain 7-15: its ring doubles every copy); levels 1-2, or a capped 4-level chain, read the same on GL |
| 2026-11-28 | the rubber's near-mip filter under the stamps' own rects, the copies still the merged box (`uploadSkidRects`); with it the dust's outline from a table and no quads for a step strip of no height | against `05a8a86b`, lite: `beginFrame` on the Streamer's six shipping arms 0.98-1.40 -> 0.65-0.79 ms and their frame-thread cpu -0.30 to -0.60 ms, all outside noise; on the stick `beginFrame` -0.2 to -0.3 ms; no fps and no GPU on either box ("The road strip per cup") |

## The resolution rule, replaced (2026-10-18)

**The old rule could not climb back inside a scene.** It steered off the GPU
timer through a `fixed + fill * s^2` model fitted from two windows at two
resolutions. On a step down, the window it recorded as the model's point was
the late one (GPU p95 over 0.90 of budget), so the rung just left was always
predicted at its own retreat cost, over the 0.85 climb target: no climb back
until the next scene build. One to three players left 1080 on the opening
pack and spent the rest of the race at 720 with 40-55% of the budget idle.

What 1080 is worth to them, pinned for a whole race (`eca93da5`, pretzel,
100 s counted):

| players | fps | skips/s | clean seconds | heavy p50 | most frames missed in any 10 s |
|---|---|---|---|---|---|
| 1 | 58.8 | 1.2 | 79 of 100 | 15.7 | 40 (13-18 s) |
| 2 | 59.9 | 0.1 | 92 of 100 | 13.5 | 4 |
| 3 | 59.2 | 0.8 | 83 of 100 | 15.7 | 46 (28-32 s) |

One full-screen cell frames more deck than two half cells, which is why one
player is no cheaper than three.

**The rule now (`ttp/render_scale.h`, whose comments carry the thresholds)
counts LATE PRESENTS and nothing else**, so it is the same on a browser with no
GPU timer. It steps down on a quarter second of late picture in a 10 s window
once the lateness has lasted, climbs on a run of clean seconds, and bars a rung
it tried and lost, at that player count and clocked from the loss. The rate is
the panel's own: a 120 Hz panel is held at 120 with pixels.

**Presents, not missed vsyncs**, because a frozen frame is not load: a 300 ms
freeze at 120 Hz is 36 missed vsyncs, past the step-down bar alone, so a Mac's
brightness and volume overlays walked Chrome down a rung a press. Counted as
presents it is one. **A window, not a streak of bad seconds**, because on the
box a streak took a 2.5 s lobby stutter for load, and four players' periodic
vista seconds at 1080 never formed one; the window keeps the thresholds the
tables below were tuned on.

A whole cup in one process on the box (`session`, Vulkan, adaptive):

| players | moves | lobby | at the settled rung | at 1080 |
|---|---|---|---|---|
| 2 | 0 | 1080 throughout, through a 2 s boot stutter of 27 late frames | 1080, 10 skipped in 491 s | — |
| 4 | 3 | 1080 throughout | 720, 4 skipped in 476 s | 126 skipped in 16 s: race 1's opening on the lobby's rung, and one retry when the bar ran out |

The streak form moved nine times in the same 4P cup.

Against the old rule, adaptive pretzel races, 100 s counted, seconds at 1080
and moves per race read off the rule's own log (`1.0-e3299bc5-dirty` builds,
installs alternated; four races of the old rule, two of the final rule):

| players | old rule: 1080 / moves | new rule: 1080 / moves |
|---|---|---|
| 1 | 14-30 s / 1 | 16-49 s / 1-3 |
| 2 | 16-39 s / 1, once 100 s / 0 | 59-100 s / 0-2 |
| 3 | 15-16 s / 1 | 19-59 s / 2 |
| 4 | 0 / 1 | 0 / 1 |

Two players now keep 1080 for most or all of a race; one and three players
still leave it on the opening pack, as they should (pinned there they skip
0.8-1.2 frames a second), and get it back late in some races. The threshold
was 10 first: two players then always left 1080 at the same ~38 s stretch and
came back 40 s later, and one 4P race dipped 720 to 540 on its vista. And
before the instant-fail jump, four players tried 1080 once a race and paid
2 s at ~50 fps for it.

**A whole cup in one process** (the `session` scenario: 45 s of lobby, then the
first cup with four players; the bench above relaunches the app per race and
cannot show this):

| rule | lobby | race 1 | races 2-4 |
|---|---|---|---|
| no player count | held 1080 | started at 1080: 62 frames missed in its first 6 s (~37 fps), down to 720 at 5.4 s | 720, no move, 0-7 skipped frames each |
| per player count, a new count placed a rung lower (tried, dropped) | dipped to 720 on its own boot (~20 frames, 20-25 s in) | started at 720; one try of 1080 at 80 s, 15 frames in 3 s, back | 720, no move, 1-3 skipped frames each |

So each scene starts on the rung its player count last held, and the lobby,
back from a cup, is placed straight on its own rung. A count not seen yet
starts where the scene before it was, and only missed frames move the rung,
so its race 1 pays the first row's opening seconds. Placing it lower was
tried: it cost every 1080-ceiling device its pixels on each new count,
whether it could hold 1080 or not, and put the host's half-rate offer in
front of devices that never missed a frame.

## The GL backend (the fallback), 2026-10-22/23

What a box without a usable Vulkan driver gets (`VulkanPolicy`), measured on
the reference box with `--vk -1`, pinned, pretzel, 75 s races, 4P/720 unless
noted. The GL arms were profiled with simpleperf (the APK is shell-profileable;
symbolize the backend thread against the unstripped `.so` of the build under
test, aggregated per GL entry point by `buckets.py` of the 2026-10-23 session),
traced with atrace (`sched gfx view`) and priced per GL call with a standalone
EGL pbuffer microbenchmark on the box (`glbench`, left at `/data/local/tmp`).

**The frame's shape under GL is not the Vulkan frame's.** The driver turns the
four cell passes into ONE render kicked at `eglSwapBuffers` (one TA + one 3D
kick a frame, ~5.1 + 5.2 ms heavy), so the GPU is never the bound; the frame is
bound by the CPU of Filament's backend thread (`FEngine::loop`, 14-15 ms a
frame at the start of this work against Vulkan's 8.3), which also sits
RUNNABLE 16% of the time on four A55 cores shared with HWUI, SurfaceFlinger and
the mixer. The main thread is NOT blocked on it (62 ms off-CPU in 2.1 s of
render spans): main and backend pipeline, and the skips are the backend's wall
time plus the GPU exceeding the FrameSkipper's two-vsync window.

**What the driver charges, per call (microbenchmark, CPU us):** a bare draw
2.35, and `glDrawElementsInstanced(1)` costs the SAME, so single-instance draws
are not a lever; `glBindBufferRange` +2.5, `glBindVertexArray` +2.6,
`glUseProgram` +8.2, texture+sampler rebind +5.2 (Filament's per-draw shape is
~8.3); `glClearBufferfv` 5.4; a render-target switch ~13; sync objects 1.5-2.4.
**A write into a buffer that queued draws still read is a ~325 us CPU + ~0.5-1
ms wall FLUSH-AND-WAIT, flat from 4 KB to 256 KB; orphaning first
(`glBufferData`) is 24 us; a write into an idle buffer 0.6 us.** A
`glTexSubImage2D` into a texture the queued draws sample is ~600-800 us + a
wait, into an idle one 16 us: the price is per EVENT, not per byte. Only the
creation of a sync object (GL or EGL, any type) kicks the GPU before the swap;
`glFlush`, a render-target switch and a readback of another FBO do not.

**Where the backend thread's frame went** (lever build, before this round):
the draw command 54% (the `glDrawElementsInstanced` call itself 50%),
`eglSwapBuffers` 9% (BLAST `queueBuffer` ~1 ms), the rubber layer's
`glTexSubImage2D` 9%, buffer updates 6%, descriptor/VAO/pipeline binds ~8%,
clears 2%, fences ~2%, per-frame object churn ~2.4% (Filament's per-pass
instancing UBO and descriptor set, the pollen `setGeometryAt`); Filament's own
code ~6%. The host counter puts the frame at 464 draws (116 a cell) and 149
program switches.

| lever (in order, each on top of the last) | measured |
|---|---|
| the rubber layer capped at 4096 wide on Android GL (the Vulkan driver's own cap) — SHIPPED 2026-10-22 | 34 -> 38 fps, 26 -> 22 skips/s |
| fork patch: per-frame UBO writes through `glBufferSubData` instead of `glMapBufferRange` on PowerVR (`bugs.disable_map_buffer_for_updates`) | map+unmap 1.7 ms/frame -> 0.9; 38 -> 40 fps |
| the rubber layer's textures in a ring of two on Android GL | transfer kicks 1.5 -> 0.4 ms a frame; fps unchanged (CPU-bound) |
| material-instance uniform batching OFF on Android GL (`disable_material_instance_uniform_batching`) — withdrawn app-side 2026-10-29: the pin now sets it for the GE9215 only (see "The Fire TV Stick 4K") | 40 -> 46 fps; with the three above 49-50 fps / 10 skips (2026-10-22), 45-49 / 11-15 on 2026-10-23 |
| **`mCellRing` 3 on Android GL** (the cell Views, streaks, car-shadow pair, flake-cull IB rotate, so no per-frame write lands on a buffer a queued frame reads) | **+6..+10 fps, -6 skips/s** in three batches (49/11 -> 55/5); the largest GL lever |
| fork patch: no fence-emulated GPU timer on PowerVR (`disable_gpu_time_fence_emulation`; two sync objects and a waiting thread a frame, for a span that included CPU submit) | +1 fps / -1 skip over four interleaved pairs; `gpu ms` reads 0 on GL from here |
| opaque renderables grouped by material through their priority + an engine flush around `beginFrame` (`applyGlPriorities`) | +2 fps / -2 skips (pairs 58/2, 59/1 against 56/4, 57/3); each half alone was within noise |
| terrain sheets tiled twice as coarse on Android GL (`mSheetTile` 96 u, `mSheetMinTris` 256) | +2 fps / -2 skips (58/2, 59/1) |
| all of the above | 4P/720 **59 fps / 1 skip/s** with the box's kernel thread spinning (below), backend thread ~10 ms a frame; **60 fps / 0 skips after the reboot** (worst second 54 fps / 6 skips, against 48 / 12 for the ring alone, which also holds a 60 median on four cores). Vulkan: 60 / 0 |

**The rubber ring and the batching flag alone, pinned SDK, four cores
(2026-10-23):** main's code with and without those two decisions (`mSkidRingN`
1 and the engine feature at its default), without the cell ring and the
grouping of the lever table above, installs interleaved twice, the first arm
after every install discarded, pretzel, GL. A cross-check of that table's
first, third and fourth rows on four cores; the "ring alone" base the "all of
the above" row quotes (48 / 12 worst) is a different build, with the cell ring.

| arm | cap alone | cap + ring + batching OFF |
|---|---|---|
| 4P/720 pinned, 75 s | 37 fps / 22-23 skips typical, worst second 28 / 31 (two arms) | 46-48 / 12-13 typical, worst 36-38 / 22-23 (two arms) |
| 4P unpinned, 100 s | steps down to 540, then 39-42 / 17-20 there | steps down to 540, then 49-50 / 10-11 there |

**What the fork patch is worth (four cores, 2026-10-23):** the branch's game
code built against the pinned SDK and against the patched one, installs
interleaved, the first arm after every install discarded, pretzel unless noted.

| arm, GL unless noted | pinned SDK (no fork patch) | patched SDK | Vulkan, same build |
|---|---|---|---|
| 4P/720, pinned rung | 60 fps / 0 skips typical; worst second 43-46 / 14-17 (four arms) | 60 / 0; worst 50-56 / 4-10 (three arms) | 60 / 0; worst 59 / 1 |
| 1P/1080, pinned rung | 60 / 0; worst 52 / 8 | 60 / 0; worst 54-56 / 4-6 | 60 / 0; worst 49 / 11 (fill) |
| 4P/720 glacier, pinned rung | — | 60 / 0; worst 54-56 / 4-6 | 60 / 0; worst 59-60 / 0-1 |
| 4P/720 tangle, pinned rung | — | 60 / 0; worst 44 / 16 | 60 / 0; worst 60 / 0 |
| **4P unpinned, 100 s: does the ladder hold 720?** | **falls to 540**, on pretzel and on tangle | **holds 720** on both (worst 53 / 7) | holds 720 on tangle (worst 52 / 7) |

The three flags do not move the median — the game-side levers alone put the
pinned SDK at 60 / 0 — but they are worth ~7 fps / 7 skips in the worst second,
and that is the difference between a GL box racing four players at 720 and at
540: the rule steps a rung on missed frames, and the pinned SDK's worst seconds
trip it. The bench's verdict column is unusable on the pinned SDK (its
fence-emulated `gpu ms` reads the vsync interval, so every second is "bad" by
GPU time); judge those arms by fps and skips.

**The pin that shipped two of the three (`ttp-pin-2026-10-23`, four cores):**
upstream main of that day plus the open PRs, carrying the batching and
mapped-buffer flags (google/filament#10692) and NOT the fence-timer flag, which
stayed out of the PR. Pretzel, two arms each, interleaved with Vulkan:

| arm | GL | Vulkan |
|---|---|---|
| 4P/720 pinned | 60 / 0 typical, worst 49-51 / 9-11 | 60 / 0, worst 59 / 1 |
| 4P unpinned, 100 s | **steps down to 540** (both arms), then 60 / 0 | holds 720, worst 49 / 11 |

**The fence-timer flag is not what holds 720** (A/B the same day: the pin as
shipped against the pin plus `disable_gpu_time_fence_emulation`, interleaved,
the first arm after every install discarded, pretzel, GL, `--timeline`):

| build | unpinned 4P, seconds at 720 of ~98 | 4P/720 pinned, worst second |
|---|---|---|
| pin as shipped | 50 (stepped down, climbed back), 68 | 55 / 5, 53 / 7 |
| pin + fence-timer flag | 98 (held throughout), 28 | 52 / 8, 54 / 6 |

The same build spends anywhere from a quarter to all of an unpinned race at
720: 4P on GL sits on the rung rule's threshold, and whether a race trips it is
the run's luck more than the build's. The three-flag arms that "held 720" were
that luck too. The flag stays fork-only.

**What is left on GL.** The typical column is saturated at 60 on four cores;
what moves now is the worst second and the skips a race (2026-10-23, after the
car-shadow draw: 4P/720 pinned, pretzel and tangle 59.3-59.8 fps, worst second
48-57, 16-70 skips a race against Vulkan's 1-3):

| item | measured / estimated |
|---|---|
| the HWUI name tags: they move every frame, so HWUI redraws the 1080p window at the race's rate (RenderThread 3.2 ms a frame, mostly `eglSwapBuffersWithDamage` + `queueBuffer`; main-thread traversal/draw 1.2 ms) and contends for the cores and the driver | three-core pairs on the ring base: `debug.ttp.tags 0` 57/3 and 58/2 against 51/8 and 53/7, +5.5 fps / -5.5 skips; not re-paired on four cores. Nothing but drawing them inside the renderer's surface removes the second present: this composer takes two app layers and a third drops the stack to GPU composition (18.5 ms heavy), so a tag that moves every frame lives in the HUD window or in the 3D buffer. Renderer-placed quads of shell-rasterized bitmaps are the one shape left, and at the 720 rung they are 720-line text on a 2160 panel — the sharpness call the tags were decided on |
| the rubber layer's uploads: 1.3 ms of backend CPU a frame, per event | no uploads at all (three cores): +5.5 fps / -5 skips. A ring of three WORSE (more owed events); no mip refresh null; async uploads on Filament's worker WORSE; the uploads after `beginFrame`'s fence check WORSE (closed below). The ring makes every rect two events (its own slot, then the owed one), so what is left is fewer events: a larger merge budget on GL (`kUploadEventTexels`), since bytes are free here too. GPU-side stamping is ruled out (`native/renderer/CLAUDE.md`) |
| the draw count, ESTIMATED from the composition above (the backend charges ~8-11 us a draw; only the car shadows are measured, in the shipped-levers table) | deck chunks twice as long on GL (`kRoadChunkRings` 26 -> 52): -16 draws, more far ribbon per cell (78 rings read +1.2 ms GPU on Vulkan 4P/432, the ceiling of that cost); the folded 2D overlay's quads only in the cell they touch: 24 -> 12 draws (16 are fragment-free today); car groups per MODEL instead of per car: -30 draws, but a cross-car group culls as one box that spans the lap, so the box must arbitrate; streaks as one mesh per car (boost bursts only). The static dressing is already one draw per baked run, and widening its span measured null |

**Closed on GL (measured, not worth taking):**

| lever | verdict |
|---|---|
| `glFlush` at the end of every swap-chain pass (fork) | still one vertex kick per frame by trace; the microbenchmark confirms `glFlush` is a no-op on this driver |
| a sync object after each cell's render, to kick the GPU early (sync creation does kick here) | null: 56/4 and 55/5 against 56/4 twice; the frame is the backend's CPU, not the chain |
| plain `glDrawElements` for single-instance draws (fork flag) | dead before building: the microbenchmark prices both entry points at 2.35 us |
| never orphaning buffers on PowerVR (`glBufferSubData` for whole updates, `resetBufferObject` a no-op; fork flag) | +1 fps, within noise; orphaning is 24 us where an in-place write into a busy buffer is ~1 ms, so Filament's default is right |
| a 4 MiB minimum command buffer (`Engine::Config`) | null: the frame thread never waits for ring space |
| merged draw groups cut at 64 instances in locality order (fewer draws on GL) | null (2026-10-22): the draws it saves are few and the culling it costs is paid four times |
| a smaller upload budget on GL (`kUploadEventTexels` 128x128) | WORSE: events are the cost on this driver too |
| the unmerged draw groups (`TTP_DEBUG_NO_MERGE`) | +272 draws a frame cost the backend thread 2.8 ms |
| Filament's backend thread raised from its own display priority to nice -8 (`Process.setThreadPriority` on `FEngine::loop`, 2026-10-23, four cores, car-shadow build, 4P/720 pinned, three alternated rounds per track on one install) | null to WORSE: pretzel skips 26 / 23 / 55 against 34 / 28 / 33, tangle 60 / 70 / 20 against 23 / 11 / 44, backend CPU unchanged. With four free cores the thread is not waiting for one; the 16% Runnable that suggested it was a three-core reading |
| the rubber uploads issued after `beginFrame`'s fence check instead of before it (GL only, 2026-10-23) | WORSE: worst second 46/14 and 44/16 against 48/12 and 50/9 beside them. The check polls frame N-2's EGL fence without waiting, so the old order never guaranteed the slot's readers were done either, and the new one parks the uploads between the check and cell 1's draws on the backend |

**The box's own condition (2026-10-23):** the kernel thread `pvr_defer_free`
(the PowerVR DDK's deferred cleanup) was spinning at a full core, with the game
stopped and for 53 of the box's 65 hours of uptime, so every reading on both
backends up to the reboot ran on three cores; the game's GL operations feed it
nothing measurable. A reboot returned it to idle (3 ms/s), and it stayed idle
through the next day's sweeps (every table above marked "four cores"). What pegs
it again is unknown; read `/proc/<pid>/stat` of that thread before trusting a
sweep.

**Traps:** the vendor render-stage producer is started by an adb-launched
binary that dlopens `/vendor/lib/libgpudataproducer.so` and calls `start`;
its `gpu_slice` rows fold per frame by the context-0 `Vertex` kick. The GL
readout has no `gpu ms` any more (the fork reports no GPU time on this driver):
judge a GL arm by fps and skips, the backend thread's CPU per frame
(`/proc/<pid>/task/*/stat` over a window) and the trace. The FIRST arm after
an install reads 4 fps low (45 against 49 on the same build); interleave pairs.

## A race's opening (2026-12-22)

A player count's first race starts on the lobby's rung, and the lobby holds
1080 on the stick because its picture is a window of the screen. Under the
usual rule the race left 1080 around GO or in the seconds after it. Such a race
is now judged from its countdown, on one late second (`ttp/render_scale.h`,
`kOpeningSec`). Both rules in one build, lobby then countdown then race,
adaptive, arms alternated; Fire TV Stick 4K, five pairs a row (tidepool and
driftwood twice, gauntlet once):

| players | fps in the first 5 s after GO, usual rule -> opening |
|---|---|
| 1 | 57 -> 58 |
| 2 | 55 -> 59 |
| 3 | 44 -> 54 |
| 4 | 36 -> 44 |

The Streamer and an Apple TV at 1080p output kept every rung they kept before
(three tracks, 1-4 players). Letting the race climb back into a rung lost in the
opening was tried and dropped: one player on the stick and four on the Streamer
took 1080 again 17 s in and lost it 3 s later.

Tidepool's opening stays heavy at four players: pinned at 540 it runs at 28-42
fps, where cove holds 58-60.

## The Fire TV Stick 4K: a second GL GPU, 2026-10-28/29

Fire TV Stick 4K 2018 (mantis): MT8695, four A53 at 754-1690 MHz under the
`interactive` governor, PowerVR Rogue **GE8300**, GL ES 3.2 driver 1.9, Fire
OS 6 (Android 7.1.2), 32-bit. Vulkan is 1.0.3, under Filament's 1.1 floor, so
it races on GL. Pretzel, 8-car grid, the scale pinned at 960x540 (`--pin 0.5`),
interleaved arms, first arm after an install discarded. Fps is the run's mean.

| arm | 2P | 4P |
|---|---|---|
| the build on `46290663` | 40-45 | 24-27 |
| cars hidden (`kFeatCars` off) | 52 | 39-40 |
| car vertices parked off screen AFTER shading (probe) | — | = base |
| car materials single-sided | — | null |
| car merge off (gltfio draws) | — | -2 |
| render scale 360 / 540 / 720 | flat to 720; 1080 costs | 28 / 26.5 / 25 |
| CPU held at 1690 MHz (a spinner) | +3 | null |
| **material-instance uniform batching ON** (Filament's default), shipped builds, 4 rounds in alternating order | 45.4 -> 47.9, up in 2 of 4 (and in 3 of 3 probe pairs); noisy | **26.9 -> 31.0, up in 4 of 4** (and in 5 of 5 probe pairs) |
| `ttp-pin-2026-10-29` vs `ttp-pin-2026-10-23` (on this GPU only `glMapBufferRange` against `glBufferSubData`) | null over 7 pairs in both orders | null |
| rendering through a FrameSkipper skip; `setSustainedPerformanceMode` | null | null |
| vertex fog off; `debug.ttp.tags 0` | null; tags off is SLOWER | null; slower |
| on batching: every car draw kept at 3 indices / a quarter of its triangles (probe) | — | car share ~8.5 ms -> 1.4 (3 indices) / 2.8 (a quarter): ~7 ms is GEOMETRY, linear in it; all 96 draws ~1.4 |
| on batching: the bodies welded, source triangle order / reordered for reuse (probe, look off) | — | 30.1 -> 30.7 / **33.4** in 4 of 4 rounds: the saving needs the reorder |
| **the flat bodies welded** (`vglbflat`, `ttp/flat_weld.h`; gt/lemans/stock ~1.7-2.4k -> ~0.5-0.9k vertices, the jeep unchanged), shipped build vs main `3f2dfa75`, 10 pairs alternating (2P: 4) | 47.1 -> 48.9 | **31.3 -> 33.2**, ahead in 9 of 10 pairs; race-to-race spread 2-3 fps |

The cars are ~13 ms of the 4P frame, and none of it is past vertex shading:
parking their vertices after the vertex stage reads the same as the base, and
their share is flat across the render scale, so it is neither fill nor a
parameter-buffer overflow. Batching ON takes their share to ~7 ms, so this GPU
answers the batching question the other way round from the GE9215, and
`engineBuilder` no longer switches it for the whole GL backend. Of what is
left, nearly all is the car GEOMETRY (cutting the index ranges, every draw
kept), so fewer draws is not a lever here and fewer shaded vertices is: the
flat bodies are drawn welded. What is left is the wheels (smooth tyre bands,
which do not weld) and the jeep's mixed body.

**The same weld pair on the Google TV Streamer (2026-10-29, pretzel, 3 rounds
alternating, each install warmed):** at 4P and 2P pinned 720 both builds hold
60 / 0 on both backends, so nothing there can be priced. At 4P pinned 1080 (the
saturated column): Vulkan 53.8 -> 54.2 fps, heavy GPU p50 20.23 -> 19.88 ms
(lower in 3 of 3); GL 52.1 -> 52.2 fps, a null. The GE9215's car cost was
small to begin with (~0.3-0.45 ms of vertex cost at 4P/720, "Closed"
below), so the stick is
where this pays.

### The whole frame, the probes and the interpolant strip (2026-10-29 afternoon)

Same box, pretzel, 8-car grid, pinned 960x540, 60 s counted, build `02b74cef`
plus probe APKs that differ from it by mask-gated probe code (every arm below
names which). The box drifts 2-3 fps race to race and slid ~2 fps over the
hour, so every delta is against the base of its OWN round or install pair,
and an APK A/B is three alternated install pairs with the first race after
each install discarded. The box has no readable thermal zone.

**Where the 4P/540 frame goes** (two rounds in alternating order; ms recovered
when a group is hidden, against the base of its round, 32.7 fps = 30.6 ms):

| hidden | fps | ms | what it is |
|---|---|---|---|
| cars (`0x9FBC`) | 43.9 | **7.8** | car GLBs, merged groups, streaks |
| road (`0x9FF8`) | 39.4 | **5.2** | the deck and every channel its shader carries |
| terrain (`0x9FF4`) | 39.1 | **5.0** | ground, hills, berms, structures, lawn discs, gantry, the sky dome |
| effects (`0x9F7C`) | 38.8 | **4.8** | the item SYSTEM's consequences: no boxes, so no rockets, bursts or monster rigs in the race (the 8 boxes are 328 verts each) |
| dressing (`0x9FEC`) | 37.1 | 3.6 | sheets, baked runs, props |
| rubber (`0x9DFC`), inside road | 36.3 | 3.0 | the layer whole: raster, uploads, mips and the deck's tap |
| sky billboards (`0x9FDC`) | 35.3 | 2.3 | the cloud sprites (rectangles then, before the hull) and the balloon (not the dome) |
| the deck's sun-vis taps (`0x97FC`), inside road | 34.4 | ~1.5 | noisy (0.3 / 2.8 in its two rounds) |
| the decal loop (`0x9EFC`), inside road | 34.1 | ~1.3 | |
| vertex fog (`0x1FFC`), far forms (`0x1009FFC`) | 32.5 / 32.0 | null | |
| everything (`0x9F00`) | 60.0 | | the skeleton holds the panel |

The six content groups SUM to the frame (28.7 of 30.6 ms; the three rows
marked "inside road" are channels of the road's shader, not more content): the
GL frame is one TA+3D render, nothing overlaps anything, and a millisecond cut
anywhere is a millisecond off the frame.

**At 2P/540** (46.7 fps = 21.4 ms, round 1 against its base): cars 3.2, effects
2.9, road 2.5, terrain 1.9, dressing 1.1, rubber 0.4, sky 0.1. The fill-class
channels vanish at two cells. Per-thread CPU over a 30 s window at 2P: Filament's
backend 46% of a core, the frame thread 41%, the mixer 25%, all four cores 42%
busy, and the CPU clock SAGGING from 1690 to 1456 MHz mid-race under the
`interactive` governor — that sag is what the spinner's +3 fps was. At 4P the
same threads read 46 / 44 / 35% with the clock held at 1690: GPU-bound.

**Probes that read NULL on this GPU** (one APK, mask-bit arms, two rounds):

| arm | reading |
|---|---|
| the car vertex light with no `pow()` (three fewer transcendentals a vertex) | 31.0 vs 31.2 |
| no light maths at all on the car vertex (no normalize, SH, sun, encode) | 30.1 vs 31.2 |
| no rubber uploads at all (rects and mips; the ink goes stale) | 31.9 vs 31.2 |
| no rubber mip refresh | 31.5 vs 31.2 |
| no item-box glow retint (the per-frame `emissiveFactor` writes) | 30.9 vs 31.2 |

So the ~65 ns a car vertex costs is a per-INVOCATION fixed cost (attribute
fetch, the dynamically indexed `objectUniforms` fetch, the parameter-buffer
output), not shader ALU; the rubber channel's 3 ms is the deck's TEXTURE TAP
(fill), not upload events, the opposite of the GE9215; and the mixer thread's
32% is its real cost on these A53s (oatdump: every hot method compiled).

**SHIPPED: the puff sprites as their support hull** (`puffPoly`): vcloud.mat's
alpha is exactly zero outside its five discs grown by SOFT, so the octagon of
support lines draws the rectangle's pixels on 56% of its fragments. A build-time
knob, so the mask was set before launch; three alternated pairs on one install:
base 29.7 / 31.4 / 31.0, hull 31.8 / 32.9 / 31.6 fps = **30.7 -> 32.1 fps, -1.4
ms at 4P**, ahead in 3 of 3. NEAR-identical, not identical: web frames of the
bench scenario under the capture gate at a fixed 1/60 step, pumped to the same
frame with the HUD off (two runs of one build diff to zero, so the method is
exact) differ from the previous build on 0.07% of their pixels
by at most 6 of 255 inside a near puff's soft edge, and on a puff a few pixels
across by up to 16 on 40 pixels; the rectangle fed through the same path diffs
to zero, so it is the rasterizer's interpolation over the new triangulation
(fanned from the centroid, which halved the worst delta), nothing in the field.

**The built-in surface interpolants, a misread win.** Filament emits
`vertex_worldPosition`, `vertex_position` and, with tangents, `vertex_worldNormal`
on every material, and nothing in an unlit fragment here uses them. A filamat commit
that left them out read 30.9 -> 36.2 fps, -4.8 ms at 4P/540. The cost was our own
`-Os`: it skips spirv-opt on GL, so the fragments kept reading the three varyings
into unused globals. At matc's default the reads are gone and the commit is a null
(45.0 vs 45.0 fps), so it was closed upstream and left the pin (see "Build flags").

**SHIPPED: Filament's automatic instancing OFF on Android GL**
(`setAutomaticInstancingEnabled(false)` under `mAndroidGl`). The merged groups
are explicit, so the instancer only ever batched the gltfio pools (the item
boxes), and a pass that batches anything creates, writes and destroys a
per-pass instancing UBO and descriptor set every frame, per cell — on this
driver a buffer create or `glBufferData` waits for the queued frame. Three
alternated rounds on one install, 4P/540: base 32.8 / 31.7 / 31.3, off 35.1 /
35.6 / 37.1 fps = **31.9 -> 35.9 fps, -3.5 ms**, ahead in 3 of 3; the pixels are
the same (the instancer keeps stream order). This is most of what the "effects"
ablation was: the boxes are the one family it could batch.

**Measured and NOT taken (same session, 4P/540, three alternated rounds or
install pairs each):**

| lever | reading | verdict |
|---|---|---|
| a `Fence` after each cell's `render()` on GL (the Vulkan shape: cell k's fragments under cell k+1's vertices) | 31.4 vs 31.3; 2P 47.2 vs 45.2 / 47.8 | null — the driver still runs one render |
| the smooth merged prims (wheels) welded on exact (pos, uv) + a 0.5 degree normal cluster at the merge build | 31.9 vs 32.1 | null as built (the merge count was not logged; the flat-body weld needed the vertex-reuse reorder to pay, which this had) |
| `vcolor` in the world domain for every mesh (a probe: the movers draw at the origin, the static set is priced) | 31.4 vs 32.1, ahead in 2 of 3 | +0.7 fps, inside the race-to-race spread; a world-domain twin for the static vcolor meshes is not worth its half day |
| a CONSTANT per-instance index in the vertex stage (no dynamically indexed `objectUniforms.data[i]`; probe matc) on top of the strip | 35.8 vs 35.4 | null — the per-instance fetch is not the cost |

**The three together, `02b74cef` against the build that ships them** (three
alternated install pairs, the first race after each install discarded):
4P/540 **34.5 / 34.3 / 33.1 -> 43.3 / 46.7 / 42.0 fps** (34.0 -> 44.0: 29.4 ->
22.7 ms, -6.7 ms), ahead in 3 of 3. Less than the levers' own readings summed
(1.4 + 4.8 + 3.5 = 9.7): each was priced on a different base over a day on
which the box drifted, and the strip and the instancer both lift the same
vertex-bound frame, so the second lever has less left to take. 2P/540 (two
pairs) **48.6 / 48.8 -> 58.8 /
58.7 fps, skipped frames a race ~670 -> ~77**: two players at 540 now hold the
panel's rate on this box. **The same pair on the Google TV Streamer** (GE9215,
4P pinned 1080, the saturated column, three alternated install pairs, first race
after each install discarded): Vulkan 53.6 / 53.3 / 52.5 -> 53.1 / 53.3 / 53.1
fps, a null (that frame is fill-bound; the interpolants and the instancer were
never its cost); GL 49.5 / 49.8 / 49.4 -> 50.9 / 51.5 / 50.7 fps, **+1.5 fps,
ahead in 3 of 3** (skips a race ~607 -> ~528), so the GL fallback gains there
too and the Vulkan default loses nothing. The strip ALONE is null on that box
(pin `ttp-pin-2026-10-29` against `-29b` on `3858ca72`, five GL pairs 53.3 vs
52.8 fps, two Vulkan pairs 55.1 vs 55.0, 2026-10-30): the GL gain is the
instancer and the hull.

**What that says about this GPU.** The TA is bound by what a vertex WRITES,
not by what it computes or fetches: 11 floats of output were worth 4.8 ms where
the whole light computation and the per-instance fetch were worth nothing, and
a driver-side buffer temporary per pass was worth 3.5 ms. What is left of the
car channel is its vertex COUNT (the welded flat bodies paid; the wheels'
0.5-degree weld did not move it) and whatever else writes a varying a fragment
never reads.

### The crumbs and the look tiers (2026-10-30)

Same box and protocol, on `3858ca72` (the three levers above shipped).

**Where the 4P/540 frame goes now** (two rounds, against each round's base,
44.2 fps = 22.6 ms): cars 4.4 ms, road 4.1, terrain 3.1, dressing 2.9, rubber
0.65, sky 0.45, the deck's sun-vis taps null. The same arms pinned at 720
(+2.4 ms for +0.40 MP) move every channel by less than the pair noise: no
channel is fill-bound at 4P. The rubber channel the afternoon priced at 3 ms
is now under a millisecond. **By cell count at 540**: 1P 59.9, 2P 58.8, 3P
55.4, 4P 44.2 fps.

**The pixel-identical crumbs together are NOT a millisecond.** The merged
prims welded on bit-identical corners (a kit wheel 384 -> 368), the balloon
welded on exact (position, normal, colour) (1236 -> 355 vertices), and the
folded steer bars drawn only in their own cell (4P: 24 -> 12 overlay draws),
against the shipped build, six alternated install pairs at 4P/540: 42.7 ->
43.4 fps, **-0.35 ms**, ahead in 4, level in 1, behind in 1, inside the
race-to-race spread. Web frames diff to 0 px at 4/2/1P, HUD on and off,
antialias folded or not. On top of them the NEAR pieces (the jeep's body
welded once its spare is a node of its own, 1680 -> 305; the flat weld's
provoking corners assigned by hitting set, GT 542 -> 480, Le Mans 515 -> 468,
stock 738 -> 662), three pairs: 44.0 -> 44.6 fps, ~-0.3 ms, one pair behind.
Their pixels: the jeep's chamfers shade like the other bodies' (02b74cef's
class), 46 px of depth ties at body/panel contacts on three of nine
SwiftShader web frames (none under ANGLE-Metal), and the jeep's monster
ghost, which now draws the spare as a blended renderable of its own, sorted
back to front, instead of mid-body under the bumpers and lamps: 0 px in
every ghosted frame found (a ghosted truck sits on the chase eye, its tail
behind it), while from a camera further back the spare would composite over
them. Streamer 4P/1080, the whole set against the shipped build: Vulkan
52.8 vs 53.0, GL 50.4 vs 50.8 fps (three pairs each).

**The look tiers**, debug-bit arms (the bits are gone since) on one install
of the whole set, three rounds in alternating order, 4P/540, base 44.7 fps:

| tier | fps | ms | Streamer Vulkan 4P/1080 |
|---|---|---|---|
| car far forms per cell | 47.9 | **-1.5**, ahead 3 of 3 | 53.5 -> 54.1, null |
| far forms + bilinear rubber | 48.8 | -1.9 | |
| rubber tap without anisotropy | 45.9 | -0.6 | |
| rubber tap bilinear, nearest mip | 44.5 | null | null |

**Decided on look (2026-10-30).** The rubber tap is bilinear from the nearest
mip, without anisotropy, as the DEFAULT on every platform (`bindSkidLayer`),
chosen because beside trilinear + 4x it reads the same by eye at 540, 720
and 1080, not for a saving. In the rounds above its own arm read null, and
the trilinear arm without anisotropy, strictly more work, read -0.6 ms, so
both are inside the noise; the Streamer read it null, as it read the
filtering on 2026-10-17 (the cost there is the fetch over the layer). A
saving on this box needs a one-variable A/B: the build against itself with
only the sampler reverted. The car far forms are REJECTED and closed below:
at the 4P gate (~2 world units in a 360-line cell) a near rival's far form
drops thin parts, the Le Mans wing plate collapsing inside the simplifier's
tolerance, and the swap is too obvious to buy the 1.5 ms with.

**What shipped, against main** (`7729f280`, the welds, the steer bars, the
jeep and the bilinear tap together, alternated install pairs, first race
after each install discarded): 4P/540 six pairs, 44.0 vs 44.2 fps, three
ahead and three behind, a null on this box; 2P/540 two pairs, 58.6 both (the
panel's rate). Streamer 4P/1080 two pairs each: Vulkan 53.4 vs 53.6, GL 49.3
vs 50.9 (ahead in both). They ship because they are cheaper by construction
and cost no pixel the user did not accept, not for a frame-time step.

## Build flags (2026-11-04)

`ttp-pin-2026-11-04` (the same tree as `ttp-pin-2026-11-04b` on these two paths: the
GE9215's GL workarounds are all that differs), pretzel 4P, one warm race per install then a counted 60 s
race. Streamer on Vulkan at 1080, stick on GL at 540. Five arms over 15 installs in
balanced order, n=3 each; "main CPU" is the frame thread's typical `cpu ms`.

| arm | Streamer fps / heavy ms / main CPU | stick fps / heavy ms / main CPU | verdict |
|---|---|---|---|
| **matc default** (shipped) | **56.1** / 18.3 / 4.35 | **45.5** / 24.5 / 6.59 | the base of every arm below |
| matc `-Os` | 55.0 / 19.5 / 4.33 | 39.7 / 28.3 / 6.51 | never; also 528K of GL blobs against 400K and 792K of Metal against 580K |
| ThinLTO, Filament + game | 55.5 / 18.9 / 4.23 | 44.8 / 24.8 / 6.41 | -0.15 ms of frame thread, no frames |
| `-march=armv7ve -mtune=cortex-a53` | 55.4 / 19.2 / 4.32 | 45.9 / 24.9 / 6.51 | null |
| `-marm` instead of Thumb-2 | 55.5 / 18.7 / 4.60 | 44.7 / 25.5 / 6.82 | slower, and a 21% larger `.so` |

Race-to-race spread is 2-3 fps on the stick, so only `-Os` clears the noise. At 4P
both boxes are GPU-bound, so a CPU flag has little to convert. At 2P they are at the
panel's cap, so it has nothing to convert either: 9 installs in balanced order, base /
ThinLTO / armv7ve, stick 58.8 / 59.2 / 58.8 fps, Streamer 60.0 / 59.9 / 60.0 (base
n=2, one race failed to start). 3P is unmeasured. `-fno-exceptions` does not
build: Filament's own assimp uses `try`. Web, three rounds each, link `-O3`, ThinLTO
and `-msimd128` on the Filament SDK against the base: 120 fps, 0.8 ms CPU and 2.7 ms
GPU on every arm, and ThinLTO's wasm is 6% larger. The flags stay as they were. Web
pixels at `-O` and `-Os` differ less than two runs of one build.

Metal on the Apple TV 4K, 4P at 2160 on a 50 Hz panel, three alternated installs per
arm: both hold 50 fps with no skips, heavy 10.2 at the default and 10.3 at `-Os`,
inside that box's 0.5 ms noise floor. The default is one flag everywhere and 27% smaller.

**This pin against the one before** (`ttp-pin-2026-10-29b` at `-Os`, four alternated
pairs): Streamer 55.3 -> 55.3 fps, heavy 18.9 -> 19.1; stick 43.8 -> 43.4, heavy 25.2
-> 25.0. The frame cost is unchanged with 6 fork commits instead of 15. The stick's frame
thread is up 0.33 ms (6.29 -> 6.62, in every pair), not yet traced.

`-O` on the GE9215's GL fallback, with the pin's GL workarounds: 52.9 fps (52.5, 52.7, 53.4; heavy 19.3 ms).
Without them it is 35 fps (35.0, 34.5, 35.5; heavy 32 ms), which is what
google/filament#10692 is worth to this path.

**The persisted pipeline cache was off.** Warm launches on the Streamer, four each:
race-ready 3.9 -> 3.2 s, `FEngine::loop` CPU by then 2.45 -> 0.87 s.

## The road strip per cup, 2026-11-27/28

Three builds: `636cfeec` (the merge-base), `05a8a86b` (the branch: a strip per
cup beside the asphalt that slows a car, raises dust and takes ruts, with a bot
field spread to suit) and `05a8a86b` plus **the levers** below (versionName
`1.0-05a8a86b-dirty`). Lite tier; the Streamer on Vulkan, the stick on GL
against its 30 fps target (`--hz 30`). Pinned races are 75 s with `--timeline`,
adaptive ones 100 s; installs alternate (A B B A), the first race after each
dropped; n=2 per build unless noted. A delta carries its noise band in
brackets, the larger repeat spread of the two arms. Seven identical gulch
4P/1080 races of one session spanned 18.79-20.02 ms heavy and 425-535 skips,
so on the saturated arm nothing under about half a millisecond is resolved
without pairs.

**The branch holds 60 fps on the Streamer and 30 on the stick wherever the
merge-base does.**

| arm | `636cfeec` | `05a8a86b` |
|---|---|---|
| Streamer 4P/720, the shipping rung (sidewinder, wash, glacier) | 60.0 fps, 0-2 skips a race | 59.9-60.0, 0-1 after the opening (one wash race lost 7 in seconds 2-3) |
| Streamer 2P/1080 (sidewinder) | 60.0, 0-2 skips | 60.0, 1-3 |
| Streamer 1P/1080 (sidewinder, wash, cove, driftwood, glacier) | 59.0-59.8 fps, 19-70 skips a race | 59.3-59.8, 16-50 |
| Streamer 4P/1080, saturated, heavy ms in that track order | 19.33, 19.05, 20.45, 21.58, 21.59 | +0.51 (0.58), +0.41 (0.19), -0.93 (0.34), -0.79 (0.83), -0.50 (0.71) |
| stick 4P/540 uncapped, fps in that order | 44.7, 48.0, 46.6, 40.0, 44.1 | +1.18 (0.33), +0.43 (0.76), -0.39 (0.55), +2.30 (1.13), +0.43 (0.83) |
| stick 4P/720 `--hz 30` | sidewinder, wash, cove, glacier hold, 0-12 skips a race | hold, 0-6; driftwood misses on both (Open) |
| stick 2P/1080 `--hz 30` (sidewinder, driftwood) | 0 skips | 0-1 |

Why some tracks read cheaper on the branch (cove, driftwood and glacier on the
Streamer, sidewinder and driftwood on the stick) was not tested; the host
counts point at the strung-out field, fewer cars in a cell.

**What it costs: the dust's fill on the saturated arm, and frame-thread CPU
everywhere, in two phases.**

- **The dust's whole GPU price** is 0.1-0.9 ms of the Streamer's 4P/1080 heavy
  band over three sessions, at or inside the noise each time: EFFECTS hidden
  on `05a8a86b` (an upper bound, it hides the item effects too), sidewinder
  0.44 (0.42), with 0.86 ms of GPU p50 (0.56), 89 skips a race (56) and 1.2
  fps (0.8); dust off in the levers build, gulch 0.61 (1.23) and sidewinder
  0.92 (0.54), then 0.31 (0.66) and 0.10 (0.35) a session later. Paired by
  block in that last session, off is +0.7 fps and -52 skips a race in 6 pairs
  of 6. Nothing at a shipping rung (4P/720 heavy, branch minus merge-base:
  -0.02 (0.37), +0.05 (0.82), +0.07 (0.33)). On the stick at 4P/540 uncapped
  it is 0.97 (0.55) and 0.74 (0.45) ms of heavy band on gulch and sidewinder,
  which is +1.24 and +0.62 fps against a band of 1.4, and +0.53 fps of 42
  (0.89) on driftwood.
- **`skids`, the dust's per-frame rebuild:** +0.07 to +0.20 ms on the
  Streamer's four dust tracks (bands 0.01-0.04), nothing on glacier. With the
  dust off the phase reads 0.19-0.20 ms against 0.33-0.34, the level of the
  tracks that raise none.
- **`beginFrame`, the rubber flush:** +0.14 to +0.65 ms on nine of the
  Streamer's ten 1080 arms (sidewinder 4P reads none); cove the worst, 0.72
  -> 1.33 at 1P and 1.37 at 4P.
- Frame-thread cpu at 1P/1080 on the Streamer: +0.68 sidewinder, +0.69 cove,
  +0.66 driftwood, +0.31 wash, +0.14 glacier (inside noise). On the stick
  +0.12 to +0.97 ms a frame, outside noise in 13 of 14 paired arms (`skids`
  +0.2-0.5, `beginFrame` +0.1-0.8). It costs no frame on either: the thread
  stays at or under 5.8 ms at 4P on the Streamer and at 7-9 ms of a 21-33 ms
  frame on the stick.

**Why `beginFrame` grew: the rubber flush is priced by the AREA of one merged
box, and the strip strings the field out.** Host probe on the boxes' 4096x512
layer, 4800 frames of the bench race per arm. All eight cars stamp nearly
every frame (17-21 stamps on both builds), `mergeUploadRects` unions them into
about one level-0 copy, and that copy and the three near levels were memcpy'd
AND box-filtered over the whole box: 50-120k texels for the 1,100-1,700 the
stamps ink. `636cfeec` -> `05a8a86b`:

| 1P | flurry | ribbon | gulch | gauntlet |
|---|---|---|---|---|
| the field's arc along the lap, mean units | 31.3 -> 70.9 | 31.8 -> 74.8 | 51.9 -> 66.7 | 39.9 -> 41.4 |
| widest level-0 copy, mean columns | 232 -> 576 | 255 -> 549 | 435 -> 563 | 247 -> 262 |
| texels copied a frame, all levels, k | 73.7 -> 167.7 | 78.7 -> 183.0 | 128.6 -> 169.5 | 65.3 -> 57.0 |
| host time in the flush, us a frame | 43.5 -> 77.1 | 43.6 -> 89.0 | 60.1 -> 74.8 | 37.5 -> 33.8 |

Not events (4.87 -> 4.99 a frame on flurry 1P) and not the ruts: with the
strip's forced groove off the level-0 texels read 113.5k against 116.3k, and
grooves are 0.7-3.2 of a frame's stamps. The strip's wider lat span makes the
layer's rows coarser, which is why gauntlet got cheaper. Across 16 Streamer
arms `beginFrame` p50 = 0.424 ms + 0.0077 x the host's flush in us (r 0.84),
the intercept being the rubber-off floor of 0.40 ms, and the phase climbs
through a race as the field spreads (0.4 ms on the grid, 1.3-2.2 late on the
branch).

**The levers**, against `05a8a86b` (two sessions, the second on a rebuild
with review fixes; n=2 per build and arm):

| lever | host | Streamer | stick |
|---|---|---|---|
| the near levels filtered under the stamps' own rects, from before the merge; every copy unchanged (events and copied texels identical in 38,400 probed frames) | flush 77.1 -> 39.5 us on flurry 1P, under the merge-base's on every arm | `beginFrame` cove 4P/720 1.35 -> 0.79, cove 1P/1080 1.40 -> 0.78, gulch 1P/1080 1.09 -> 0.66, driftwood 0.98-1.19 -> 0.65-0.69 on three arms: 0.59-0.79 ms on every arm read (the merge-base's cove read 0.72 in its own session) | -0.2 to -0.3 ms on seven arms, outside noise on five; the driver thread's share does not move (-0.5 points (2.3), +1.5 (4.8) at 2P/1080 uncapped); the two-texture ring draws the marks right, with no alternation over 14 near-consecutive frames |
| the dust's outline angles from a table (vertex bytes identical, proven on wasm) | the dust's share of an undrawn gulch 4P frame 39.1 -> 31.1 us | not seen in `skids`: -0.02 to -0.04 ms (0.04-0.07) | |
| no quads for a step strip of no height | skyline's road back at the merge-base's index count (fine 98214 -> 89286) | skyline 4P/1080 heavy +0.34 (0.68), GPU p50 -0.18 (0.52): null | fps -0.60 (1.05): null (heavy +0.69 (0.45), unexplained) |
| the track builder's fold walk and strand loop, output bit-identical | all 20 tracks 122.1 -> 51.9 ms (merge-base 7.67); through the wasm 7.85 -> 4.88 ms a build on tidepool, 21.56 -> 10.66 on avalanche | a scene build's cost, not a frame's; not timed on a box | |
| together | | frame-thread cpu -0.30 to -0.60 ms on six shipping arms, all outside noise; fps and skips as before | -0.10 to -0.54 ms at 4P `--hz 30`, -0.27 and -0.49 at 2P/1080 uncapped; fps as before |

The GPU has no consistent direction between the two builds: cove 4P/720 reads
0.19 ms of heavy band cheaper, driftwood 1P/1080 0.88 dearer at n=2, and a
third race on that arm read `05a8a86b`'s level (three races span 13.15-14.54
ms). A lower merge budget was counted on the host only (65536 texels: +0.6-0.9
events a frame for 33-44% fewer texels) and not taken: events are what these
drivers charge, so it needs a box A/B.

**The dust's puff is six-sided in both tiers; the lite tier draws it from a
pool of 256, with a far cut** (the user's call, 2026-11-28, from
`/gallery-dust.html`; `kSandPuffSegs`, `kSandPuffs`, `renderSandSpray`). A
puff is 13 vertices for the 17 it had: one shape in both tiers because the
user could not tell them apart, not for a price (the full tier was not
raced with it). Lite's pool is 256 for 512 with the cars taking turns to
raise first, so a full pool starves none, and a car's dust falls to none
20-35 u from the nearest camera. Why this one: nothing past the six-sided
puff resolved on the GPU (below), the pool takes the dust's geometry in a
cell from 8,704 vertices to 3,328 at the cap, and the user accepted the
thinner haze when the pack is on the strip. Full's pool and reach were
tuned by hand and stay.

The variants priced, on builds that carried them as debug knobs. **Eight**:
the dust in both tiers when these were read. **Six**: the six-sided puff and
the far cut. **Six/256**: six with the pool at 256, lite's dust now.
**Shared**: six/256 with at most 96 puffs a car. **Denser**: shared at 0.6 of
the rate, each puff more opaque. **One-ring**: shared with 7-vertex puffs.
Streamer 4P/1080 on the levers build, where eight reads 53.1 fps / 19.22 ms
heavy / 509 skips a race on gulch and 51.8 / 20.09 / 601 on sidewinder;
variant minus the eight race of its block, three interleaved blocks a track,
mean (sd) and the pairs agreeing in sign:

| variant | fps | heavy ms | `skids` ms | skips a race | an earlier session's heavy, n=3, gulch / sidewinder (bands 1.23 / 0.54) |
|---|---|---|---|---|---|
| six | +0.8 (0.2), 6 of 6 | -0.21 (0.15), 6 of 6 | -0.03 (0.04), 5 of 6 | -59 (16), 6 of 6 | |
| six/256 | +0.8 (0.6), 5 of 6 | -0.32 (0.27), 5 of 6 | -0.03 (0.02), 5 of 6 | -59 (40), 5 of 6 | shared: -0.29 / -0.38 |
| denser | +1.0 (0.4), 6 of 6 | -0.33 (0.34), 5 of 6 | -0.08 (0.03), 6 of 6 | -68 (31), 6 of 6 | -0.60 / -0.82 |
| one-ring | | | | | -0.40 / -0.63 |
| no dust | +0.7 (0.3), 6 of 6 | -0.21 (0.29), 5 of 6 | -0.15 (0.02), 6 of 6 | -52 (27), 6 of 6 | -0.61 / -0.92 |

Every variant recovers about what no dust does, a frame per second and a
tenth of the skips on an arm that is no shipped rung; the box cannot rank
them on the GPU, and one-ring's coarser puff buys nothing over denser. Only
the `skids` half is resolved, and of the lighter variants only denser takes a
share of it in every pair. At the shipping rungs denser against eight changed
nothing (n=1 each): 4P/720 60.0 fps with 0-1 skips either way, 3P/1080
59.8-59.9 with 8-17 skips against 59.7-59.8 with 19-20.

**Lite's dust as the tier builds it, against eight** (2026-11-28, the two
builds interleaved, n=2 each, no Studio mirror on the box; the stick's
six/256 build still drew eight-sided puffs in full, which lite does not
draw). Streamer 4P/1080: sidewinder +1.0 fps (0.8), GPU p50 -0.73 ms (0.60),
-80 skips a race (73); gulch nothing on fps or GPU p50. `skids` -0.04 to
-0.08 ms on all seven arms, outside the band on six: the one resolved gain.
At the shipping rungs (4P/720 on sidewinder and driftwood, 3P/1080 on both,
1P/1080 on gulch) the two builds read alike, 60.0 / 59.5-59.9 / 59.6-59.8
fps. As shipped (adaptive, 100 s, n=1): 4P at 720 inside 5 s, then 59.9-60.0
and no second under 58; 2P 59.9 at 1080; 1P and 3P 59.7 at 1080 with 4-6
seconds under 58 and about 0.3 skips/s, as with eight. Stick, 4P/540
uncapped: sidewinder +1.24 fps of 45 (1.01), driftwood and gulch inside
noise, the worst second 2-4 fps higher on all three; its `--hz 30` arms
read as with eight, driftwood 4P/720 still missing (Open). No abort in 41
launches on the Streamer; the fence's double closes stay in the 4P/1080 arm,
about three a launch on either build.

**The stick cannot resolve any of them.** 4P/540 uncapped, n=3, heavy band
against eight on gulch / sidewinder: shared -0.38 (0.50) / -0.51 (0.50),
denser -0.02 (0.78) / -0.50 (0.97), one-ring -0.71 (0.61) / -0.30 (0.61), no
dust -0.97 (0.55) / -0.74 (0.45), while eight alone spans 1.26 fps over seven
gulch races and 1.72 over five on sidewinder. On driftwood, its worst track:
six +0.05 fps of 42 (1.21), six/256 -0.40 (0.83), no dust +0.53 (0.89). Each
change alone (the puff's form, the pool, the far cut, the rate; n=1 or 2) is
inside the heavy band's noise on both boxes; on the Streamer only the puff's
form showed alone (six-sided -82 skips a race against a band of 42, one-ring
no better).

By stills in the browser six differs from eight on 0.01-0.38% of the pixels on
sidewinder and tidepool and on 4.29% with large puffs right behind the camera
car on ribbon (the same lumps, their outlines a little different); the half
pool thins the haze behind the cars ahead, and one-ring is plainly worse (a
faint cone). No variant changes a target verdict, so the choice was the look.

**The levers build as raced** (adaptive, the eight-sided dust, 100 s, n=1 or 2):

| players | Streamer | stick, `--hz 30` |
|---|---|---|
| 1 | 1080 all race on gulch, driftwood and glacier: 59.7-59.8 fps, 0.18-0.27 skips/s, worst second 55-56. Gauntlet steps to 720 after 5 counted seconds, then 59.9 and 0.13 | 1080, 1 skip in 101 s (gulch, driftwood) |
| 2 | 1080, 60.0 fps, 0.01-0.04 skips/s (gulch, driftwood) | 1080, 0 skips but for 5 in one driftwood run's last second |
| 3 | 1080 and never steps: gulch 59.9, 0.15 skips/s; driftwood 59.6, 0.42, worst second 52 | gulch 1080, 0 skips; driftwood on the rule's threshold: 1080 all race with 12 skips, or 720 after 15 s and 1 skip in the 85 s there |
| 4 | 720 inside 4 counted seconds on gulch, driftwood, gauntlet and glacier, then 59.9-60.0 and 0.00-0.04 skips/s | 720 on all four tracks; gulch, flurry and glacier hold there (0-4 skips a race), driftwood does not (Open) |

The bench's fresh process opens most 4P races at 1080 (up to 4 counted
seconds on the Streamer, 3-9 s under target on the stick); a session was not
compared. The Streamer's GL fallback on the levers build (gulch 1P/1080, one
race with two screencaps inside it): 59.6 fps, 29 skips, and the road, strip,
ruts and skid marks drawn right.

Metal on the Apple TV 4K (full tier, native 2160, adaptive; gulch and cove at
1P and 4P, n=5-13 per build): `05a8a86b` and the levers read alike, 59.9-60.0
fps at 4P and 59.2-59.8 at 1P (11-34 late presents per 45 s on either build),
never off 2160 in 2,635 counted seconds, GPU and late presents inside noise.
The levers give back 0.05-0.16 ms of frame-thread CPU, resolved on cove 1P
only (2.26 -> 2.10 ms, band 0.09): about a quarter of the 0.6 ms the branch
added to gulch 1P there.

Not read: the far cut in motion on a TV, the merge-base beside the levers
build in one session, 540 on the Streamer, the full tier on either box.

## The scene build on the Fire TV Stick, 2026-12-11

A track build blocks the Android main thread (`SceneStaging.build`), so a
phone's tap in the lobby waits it out. **On the stick the cost is its libm**
(Fire OS 6, API 25, 32-bit softfp), measured in an NDK microbenchmark: `powf`
240 ns, `lroundf` 53, `atan2f` 91, `expf` 58, `floorf` 25 (`sqrtf` inlines).
A desktop or the tvOS simulator ranks the build's phases differently, so split
it on the stick: `PhaseLog` marks, and libm calls counted per phase with a
temporary `-Wl,--wrap` build. simpleperf does not run there (the NDK's needs
API 26).

Taken, each bit-identical to the build before (the rounding and the floor
checked exhaustively against libm on the Mac and the stick, `roadLift` against
the old walk on every call of seven tracks, `read_glb_meshes` hashed over all
810 kit GLBs):

- **The sRGB curve** (`TtpRendererImpl.h`): bytes decode through a table,
  encodes are memoised on their input, `packAbgr` rounds inline. The road
  230-310 -> 140-170 ms.
- **`roadLift`** walks a packed index and skips the cells that cannot reach.
  The verge band 190-220 -> 150-200 ms; Cove's dune scan 449 -> 209.
- **The lobby's obstacle fill** (`Obstacles::add`): quotients once a face, the
  floor inline. 150-190 -> 74-94 ms.
- **JSON a caller never reads is skipped** (`Parser::skipKeys`): a glTF's
  transforms and bounds for the mesh reader, its big sections (nodes, meshes,
  accessors, ...) for the texture list. The shell's texture step 25-47 -> 7-14 ms.
- **The shell reads an asset in one call** (`AssetStore.bundled`; `readBytes`
  copied it in 8 KB calls and again). Its models step 49-93 -> 25-45 ms.

`lobby-empty` per track, build `74ac58dc` against the same plus all five,
three rounds (ms, the track's build in a warm process):

| track | before | after |
|---|---|---|
| tidepool | 986-1043 | 636-742 |
| cove | 1116-1141 | 794-801 |
| glacier | 852-886 | 670-675 |
| gulch | 974-989 | 724-750 |
| pretzel | 798-818 | 579-596 |
| skysnake | 766-793 | 514-581 |
| the launch's cold build | 1177-1293 | 898-979 |

**What is left** (warm build): gltfio's load of the set pieces ~130-200 ms
(tangents and buffers; the shared `colormap.png` decoded once per model,
20-35 of it, because gltfio clears its texture cache per load and an asset
frees the textures it was handed); the verge band 150-200, now the blend
itself (~370 samples a call, a sqrt and a divide each), which only a shorter
reach or sparser samples would cut, and both move the ground; the track
builder 20-78 (fdlibm, the sim's); the obstacle fill 74-94; the road's light
~40.

## Four-player rendering, 2026-12-11

Release builds from `fa78807e` and the renderer changes on top. Lite, 4P,
60 Hz, fixed scale, all features enabled. Each install discarded a 9 s
Pretzel warm-up. Each build ran both track orders, counting 55 s per
track with `scripts/perf-race.mjs`. The table lists runs in time order
within each build, starting with Pretzel on the baseline and Driftwood
on the revision. The second revised pair followed the adaptive probes
on the same install. FPS is the mean at the pinned resolution. Heavy
averages the highest 30% of per-second median GPU times on Vulkan.
Use FPS on the stick where GL timing also reflects driver stalls.

| Device and track | Baseline fps | Revised fps | Baseline heavy ms | Revised heavy ms |
|---|---:|---:|---:|---:|
| Streamer Vulkan 1080p, Driftwood | 48.1 / 47.8 | 48.3 / 47.8 | 21.95 / 21.49 | 21.59 / 21.71 |
| Streamer Vulkan 1080p, Pretzel | 50.3 / 51.5 | 52.2 / 51.8 | 21.35 / 20.69 | 20.51 / 20.86 |
| Fire TV Stick 4K GL 540p, Driftwood | 42.7 / 42.9 | 42.8 / 43.3 | | |
| Fire TV Stick 4K GL 540p, Pretzel | 52.0 / 50.2 | 51.2 / 51.7 | | |

The Streamer shows a small gain on Pretzel and overlapping results on
Driftwood. Its heavy seconds still need roughly 4–5 ms off the GPU time
for 1080p60. Both stick ranges overlap the baseline. Neither the quality tiers nor the resolution
controller changed. The pass structure stays as measured below to preserve
overlap between one cell's fragments and the next cell's geometry.

Separate 60 s runs on the revised build, same split and detail. On
Driftwood, `--pin 0.833333` on the Streamer gave 1600×900, 58.0 fps,
16.80 ms heavy and 40 of 61 seconds at 60 with no skips. Adaptive Quality
on the stick (`--hz 30`) settled at 720p for 57 seconds at 29.7 fps.
On Gauntlet, adaptive Performance settled at 720p and 59.9 fps on the
Streamer, 540p and 50.5 fps on the stick (58 seconds each).

The changes reduce work in specific parts of a frame.

- A welded car body with one copy inherits its source transform and local
  bounds. GL tyre texture rotation leaves the chunk's decal uniforms alone.
  Fogged tint interpolates directly on scenery, clouds and particles. A
  launch strip now tests four segments per pixel instead of twenty. The
  WebGL test compares the actual material against an exhaustive search.
- In Chromium, with all scenery and effects active, 4P Lite WebGL buffer
  payload fell 882.85 → 846.52 MB (4.1%) across Pretzel, Glacier, Driftwood
  and Gauntlet. Uniform buffers account for 35.61 MB of the 36.32 MB
  difference. This counts data passed to `bufferData` and `bufferSubData`
  over 1,200 continuously drawn fixed steps per track after 10 warm-up
  frames, at a 1920×1080 viewport. It excludes textures and measures
  browser API traffic only.
- After the shadow bake, identical road corners share indices. On Pretzel,
  Tidepool, Skyline, Flurry and Tangle, `meshopt_analyzeVertexCache`
  (16, 32, 0) estimates 212,321 → 205,017 vertex transforms near and
  56,672 → 53,971 far, including the far index reorder. These are model
  counts. All 30 road-only 4P 1080p comparisons were pixel-identical.
- While a board covers the race, the renderer maintains effect state and
  tyre history and defers geometry until the next draw. Across 2,570
  covered ticks per track in Chromium, Lite 4P buffer uploads with data
  fell from 13,154–14,405 to zero on Glacier, Pretzel, Gauntlet and
  Driftwood. This excludes textures. In 54 resumed and 36 continuously
  drawn 720p frames including Full 1P and 4P, with scenery disabled for
  comparison, car progress matched and no RGB channel differed by more
  than one level. The check excludes the initial load frame. The
  animation phase of moving scenery varied even across repeated baseline
  captures.

## Visibility and draw ranges, 2026-12-12

The revised build from the preceding section is the baseline here.
Both releases use Filament `279d14d01acf`. One 55 s race per track per
build after a discarded warm-up, Lite 4P, all graphics features, pinned
60 Hz target. FPS is the mean. The last column counts frame skips in
the worst rolling ten seconds of each race, lower is better.

| Device | Track | FPS before → after | Worst 10 s skips before → after |
|---|---|---:|---:|
| Streamer Vulkan 1080p | Driftwood | 47.9 → 49.1 | 153 → 148 |
| | Pretzel | 51.9 → 52.6 | 129 → 118 |
| | Gulch | 49.8 → 50.6 | 151 → 128 |
| Fire TV Stick 4K GL 540p | Driftwood | 44.2 → 44.6 | 211 → 217 |
| | Pretzel | 51.8 → 51.0 | 121 → 135 |
| | Gulch | 48.9 → 50.3 | 168 → 147 |

These are small changes within or close to the variation between races.
The Streamer's heavy GPU times were 21.83 → 21.27, 20.51 → 20.74 and
20.62 → 19.88 ms respectively. Pretzel's worst second dropped from
39 to 32 fps even as its worst ten-second window improved. The stick
still struggles in busy views. Its results support no general FPS or
frame-pacing claim.

With the existing adaptive controller, one 65 s run per track on the
Streamer averaged 60.0 fps at 720p on Driftwood, Gulch and Pretzel.
Of the seconds at that resolution, 62/64, 65/66 and 64/65 respectively
had 60 frames with zero skips. The GL fallback also ran Gauntlet in
a short smoke test. On the stick, Performance settled at 540p with
45.3 fps on Driftwood and 52.5 on Pretzel. Quality settled at 720p
with 29.2 fps on Driftwood. These are averages after settling. The
scale ladder, pacing and detail settings are unchanged.

**What changed across platforms**

- Each camera trims the ends of the shadow and dust batches. The renderer
  skips building invisible dust puffs, keeps their simulation and resolves
  a draw-order tie in favour of dust over the ground shadow. That last
  change can make the dust lighter where the two overlap. Shadow vertices
  now upload as one interleaved stream plus 16-bit indices. Monster trucks
  omit the hidden original wheels and stripped rig parts.
- Level coastal water and wet sand have eight independently culled
  sectors. The trade on Driftwood, Tidepool and Cove was 10–11% fewer
  total submitted indices for 4–6% more indexed draws in the browser
  runs below. Sunk bays and scenes with ponds keep their original order.
  The road and ground shaders interpolate the difference between sunlight
  and ambient, leaving the visibility sample and colour composition per pixel.
- The game holds a reference to each effect buffer pair outside the
  scene so rotating back to a slot reuses its hardware primitive. On
  `279d14d01acf`, used for these races and browser measurements, the
  same holds also prevented eviction when only the draw range changed.
  The subsequent pin `096c3411a81e` includes [Filament PR #10934](https://github.com/google/filament/pull/10934),
  which handles range-only changes in the engine. Switching buffer pairs
  still benefits from the holds. See the [patch and regression test](render-review/filament-draw-range.patch)
  and [standalone measurements](render-review/filament-draw-range/README.md).

**Browser measurements** in Chromium at a 1920×1080 viewport. Each race
ran 1,200 fixed steps at 60 Hz after ten warm-up frames, seed 1234, with
all scenery present and the monster showcase triggered after step 277.
Lite 4P ran Pretzel, Gulch, Driftwood, Gauntlet and Glacier. The other
scenarios were Full 1P Flurry, Lite 2P Tidepool, Lite 3P Cove and Full 4P
Sidewinder. Car progress agreed at all checkpoints.

| WebGL calls or payload across 10,800 frames | Before | After | Reduction |
|---|---:|---:|---:|
| Vertex array creations | 58,311 | 33,039 | 43.3% |
| Buffer uploads carrying data | 266,108 | 243,815 | 8.4% |
| Buffer payload, MB | 1,860.5 | 1,743.1 | 6.3% |
| Indices × instances, millions | 4,206.4 | 3,983.6 | 5.3% |

The buffer counts cover `bufferData` and `bufferSubData` with data, excluding
textures. Index counts cover `drawElements` and `drawElementsInstanced`.
Separately, 77 settled 1080p frames matched pixel for pixel on the new
build with culling on versus `NO_CULL`. That comparison isolated the
race from moving scenery on seven tracks. It tests the visibility decisions.
The shader arithmetic and dust ordering can differ from the earlier build.

## Android TV race performance, 2026-12-17

Baseline `49559983`, then the Android TV changes on that source. Both use
Filament `096c3411a81e`, the stock Lite assets and release code. The devices
were a Google TV Streamer (kirkwood, API 34, Vulkan) and a Fire TV Stick 4K
(mantis, API 25, GLES). Both run the 32-bit ARM build.

### Work removed from a split

Filament culls whole renderables. Even a narrow slice of a ground tile
could put every triangle of that tile through the GPU. Lite now builds
bounds for blocks of 32 triangles in the final index order, separately
for each near and far form. Each camera keeps the span from the first
block that could be visible to the last. This preserves drawing order
and needs one draw even if the span contains gaps. The blocks cover the
road, static sheets, baked scenery and water. Moving parts keep their
existing culling. The distance thresholds, models, materials, effects
and physics are unchanged. In a separate WebAssembly
probe, the block arrays reserved 54–79 KiB per track, excluding vector
headers and allocator overhead.

The WebGL comparison covered 360 frames across all 20 race tracks at
4P 960×540. On the original artwork, trimming saved 14.1% of submitted
indices. Repeating with the artwork through `cc6827ce` gave
**127,411,146 → 109,514,472 indices × instances (−14.0%)** with 102,230
indexed draws in both runs. Per-track savings ranged from 10.2% on
Riptide to 22.4% on Helix. These are WebGL calls in Chromium on Metal
with all features enabled. GPU vertex invocations and TV timing require
separate measurements.

To repeat the comparison, apply the [test-only switch](render-review/trim-toggle.patch)
in a disposable copy and rebuild the web runtime. In the same view,
alternate `display.debugFeatures(mask | 0x10000)` (trimming off) with
`display.debugFeatures(mask)` (on). Count `drawElements` indices and
`drawElementsInstanced` indices times instances with mask `0x9ffc`.
The browser ran the bench with seed 1 and a fixed
1/60 s step, sampling 18 times per track after groups of 144 undrawn steps
and a drawn step. Each sample settled for 16 repaints, then alternated the
two settings twice, with four zero-time draws per setting. The last draw
supplied the counts and pixels. A second pass kept just the surfaces being
checked (mask `0x981c`, road, terrain, dressing, sun and fog). Their RGBA
bytes matched in all 450 views, including 18 each on Flurry 3P/720,
Driftwood 4P/864, Tangle 1P/1080, Skyline 2P/720 and Gauntlet 4P/1080.
With all effects enabled even repeat draws of one setting changed pixels,
so the exact image comparison is limited to the isolated surfaces.

### Hardware measurements

Use `node scripts/perf-race.mjs --platform androidtv --serial DEVICE
--players 4 --track TRACK --seconds 55 --timeline`. Add `--vk 1 --pin 1`
on the Streamer and `--vk -1 --pin 0.5` on the Stick. Each install ran
a discarded nine-second Pretzel warm-up. The harness compiles with
`speed`, drives a full grid on autopilot, skips six seconds after readiness
and reports the engine's frame submissions and skips. The table uses the
mean FPS of each run at its fixed resolution. A callback that Filament
declines contributes no frame. The GL timer includes driver stalls, so
compare FPS on that device.

[Per-run results](render-review/androidtv-races-2026-12-17.csv) include
the number of one-second readouts. For fixed runs the file also gives
the worst second, the most skips in any ten successive readouts, the
mean GPU median in the heaviest 30% of seconds on Vulkan, and typical
renderer CPU and camera setup times. The revised passes used the same
32-bit library in the single-ABI and dual-ABI APKs. These comparisons
predate removal of the experimental Vulkan scale step and WebRTC
receiver changes. The fixed buffer bypasses scaling, and the offline
race has no controller traffic.

| Four-player race | Baseline FPS | Revised FPS |
|---|---:|---:|
| Streamer 1080p, Driftwood | 50.6 / 50.7 | 51.3 / 50.4 |
| Streamer 1080p, Pretzel | 54.4 / 53.8 | 54.6 / 55.1 |
| Streamer 1080p, Gulch | 51.5 / 51.9 | 53.1 / 53.4 |
| Streamer 1080p, Glacier | 49.9 | 51.5 / 50.6 |
| Stick 540p, Driftwood | 44.9 / 46.2 / 46.1 | 47.0 / 45.9 |
| Stick 540p, Pretzel | 53.3 / 53.0 / 53.6 | 55.0 / 55.4 |
| Stick 540p, Gulch | 49.6 / 50.5 / 51.1 | 52.8 / 52.3 |
| Stick 540p, Glacier | 47.0 / 46.6 | 48.3 / 48.3 |

The two revised passes ran in opposite track orders. Averaging the
runs per track, then weighting the four tracks equally, the Stick went
from **49.1 to 50.6 FPS** and 10.8 to 9.2 skips/s. The Streamer went
from **51.6 to 52.5 FPS** and 8.3 to 7.4 skips/s. Driftwood overlaps on
both devices. The clearest Stick gains were on Pretzel and Gulch.

Trimming trades CPU time for GPU work. Typical renderer CPU time,
averaged the same way, went from 5.76 to 6.03 ms on the Stick and 3.73
to 4.00 ms on the Streamer. This includes camera setup, which went
from 0.52 to 0.84 ms on the Stick and 0.38 to 0.58 ms on the Streamer.
Full detail skips block construction and trimming.
The [Apple TV Full comparison](render-review/apple-tv-full-trimming.md)
found no frame-rate gain from enabling them there. Both detail tiers
passed the scene budget. After restoring the original ladder and input
handling, a four-player Driftwood smoke test on the Streamer averaged
59.9 FPS at 720p across 54 readouts.

### Trials excluded from the renderer change

- The Streamer tried 1536×864 between 1080p and 720p. On Glacier it
  dropped to 720p, retried 864p and dropped again. With the shared
  ladder restored, the 85-second repeat resized just once, directly
  from 1080p to 720p, then averaged 59.9 FPS there. The CSV separates
  the Vulkan trial from the restored ladder. The Stick always used
  the original GLES ladder.
- Simpler wheels gained about 0.6 FPS across one Stick pass, within
  normal variation. The original hubs remain visible on nearby rivals.
- A controller timer helped short button releases but showed no median
  improvement over 52 simulated tilt reversals. The controller and
  Android receiver are unchanged.

## Pit Pass on the Streamer, 2026-12-19/20

Vulkan, lite, tidepool, pinned, 45 s races, three runs an arm, interleaved
installs; medians. Old is `6618b8dd`, the last build before Pit Pass, new is
`f5d6fc5d`.

| | 3P 1080, old | new | 4P 720, old | new |
|---|---|---|---|---|
| mean fps | 59.2 | 58.8 | 60.0 | 60.0 |
| skips/s | 0.76 | 1.18 | 0 | 0 |
| GPU p50 | 13.17 ms | 13.23 | 9.95 | 10.18 |
| frame callback p95 | 4.5 ms | 4.8 | 5.1 | 5.2 |

So the UI costs a race next to nothing. The 3P skips overlap between the arms
(0.53-0.87 against 0.76-1.27), and the 0.3 ms of callback is the panel's HUD tick.

**A covered board costs almost nothing** (`6dbb04e0`, 4P, under settled
standings and the podium, where the old UI went on drawing the race): main plus
Filament thread 610-780 ms of CPU a second before, 52-62 after, and no presents.
The lobby at 1080 went from 14.4 to 10.1 ms of GPU, for its smaller window.

**Memory depends on the road taken** (PSS, one real party of two phones an arm):
4 to 29 MB under the old UI in the lobby and the races, 26 MB over it under a
board. A scripted 4P cup (`session`, three runs an arm) instead ends 60 MB over it
on the podium and 54 MB in the lobby after. Why the two differ is not known.

**Covers, 4P**, how long each stands:

| | Pit Pass |
|---|---|
| START | 0.66 s |
| Next race the moment the board is up, three circuits | 0.69-0.85 s |
| Next race with the circuit prepared | 0.28-0.35 s |

The old UI had no cover for the next race. Its picture stood frozen for the build
(0.4 s), and its first beat came 0.84-0.91 s after the press; now 0.89-1.03 s
early and 0.46-0.54 s prepared.

**What the covers taught** (the rules are in `shells/androidtv/CLAUDE.md`,
"Changing the scene"):

- A gate that wants presents in a ROW never lifts on this box: four cells at 1080
  decline a tick now and then, so it waited out its timeout. `still_gate.h`
  forgives a missed tick, not a stall.
- Home and back makes a new surface, black until about 0.6 s after its build
  (1.2-1.6 s after the return). A race built bare there ran its countdown over the
  black. It now waits under paper (`3541b0ec`): ten returns, Home 0 to 7000 ms after
  START's cover went up, all uncovered 29-48 ms after the paint.

## The three-player panel and the covers on the Fire TV Stick, 2026-12-19

Stick, GL, lite, tidepool, 3P pinned at 540, 45 s races, interleaved installs;
mean fps per run. Old is `6618b8dd`, the last build before Pit Pass.

| arm | mean fps |
|---|---|
| old UI | 56.9-57.8 (seven runs) |
| Pit Pass, the panel in retained layers | 55.4-56.7 (nine runs) |
| ... no dot step and no redraw | 55.6, 56.6 |
| ... dots stepped, never redrawn | 56.2, 56.8 |
| ... dots every second tick | 56.2, 56.7 |
| ... no panel at all | 57.0, 57.3 |
| ... opaque but still a layer, not erased | 55.9-56.4 |
| opaque pictures, no layer, not erased (shipped) | 56.5, 57.0, 57.0 |

The panel's price is that it STANDS there: about 0.34 MP erased and blended back
in every window frame. The dots' steps cost 0.4 ms of a HUD tick (p95 `slow`
1.4 to 1.8) and no frames. 4P is unmoved (49.9 old, 50.2 new).

**Covers, 4P, from the press to the picture** (the heaviest build of each cup by
the scene-build log, plus tidepool):

| | old UI | Pit Pass |
|---|---|---|
| START, the lobby on another circuit | 3.2-3.3 s | 2.6-3.3 s |
| Next race the moment the board is up | 2.5-3.2 s | 2.2-3.2 s |
| Next race by the timer, circuit prepared | not run | 1.0-1.9 s after the hold |

Nearly all of it is the GPU reaching the first picture of a new track: painted
1.8-3.1 s after the hold, then 0.1 s for the gate's run. So the 3 s timeout used to
fall on the paint itself, and uncovered a scene not yet painted on 2 of 15 early
presses (1 of 9 in the old UI); since `still_gate.h` waits for the paint, 0 of 24,
the latest at 3.10 s.

## Steering's way in, and Driftwood on the Fire TV Stick, 2026-12-22

**The Wi-Fi radio sleeps between packets.** A TV with no other traffic picks a
packet up at the access point's beacon, so a steering message waits for one.
Ping to the Streamer, 0.5 s apart, one phone joined: 23.5 ms mean, 75 at p90,
199 worst; under the app's `WifiLock` (low latency from API 29, high
performance below) 4.2, 6.2 and 12.0. Held while a party is on screen
(`MainActivity.kt`). The lock costs no frames (four races an arm on each
box). The delay is not read on the stick, whose test network the Mac cannot
reach. `cmd wifi force-low-latency-mode` is refused to the shell user, so only
an app's own lock tests this.

**Driftwood 4P/540 on the stick is bound by its set pieces' geometry.** Races of
22-40 s, uncapped, one install; base 47.0-49.0 fps over ten races, GPU p50 of
the heaviest 30% of seconds ~25 ms:

| arm | fps | heavy |
|---|---|---|
| dressing off | 59.2 | |
| every set piece hidden (twice) | 57.8 / 57.8 | 17.0 |
| the first 20 of the 61 rows | 53.8 | 19.4 |
| the same 20 in four lots | 47.7-48.9 | 23.6-24.9 |
| the lighthouse dune alone, the largest piece | 47.7 | 23.6 |
| sheets off / cars off / road off / terrain off | 48.4 / 51.5 / 50.9 / 49.3 | |
| far forms everywhere / nowhere | 46.6 / 44.7 | 25.0 / 28.6 |
| 270 lines instead of 540 | 51.4 | 22.9 |

No one piece is the cost and fewer pixels barely help. Filament's backend
thread is at 45-65% of a core, so it is not the draws' CPU either. The far forms
are already in where they pay. On the host, 45% of Driftwood's lite dressing
vertices belong to triangles no race camera saw in two laps, but a rule that
is safe without looking (faces turned from every camera) finds 9%; the rest
takes a visibility bake per track and tier, and a set sampled from two laps lost
up to 5.6% of single held-out views (Flurry, Gauntlet, Skyline). Not built.
`dresskeep` used to drop every piece with one placement at any fraction, so the
older rows read with it overstate what a thinner scatter saves.

## The cars' shade, 2026-12-26

A car takes the shade of the deck under it (`renderCarShade`): five reads of a
small CPU grid per car per frame, and a `shade` uniform rewritten only when it
moves a step. No GPU or frame-rate cost on either box, about 0.1-0.2 ms of CPU.
Builds without and with it, installs interleaved, 4P, lite:

| | fps without | fps with | CPU ms without | CPU ms with |
|---|---|---|---|---|
| Stick 540p GL, Avalanche | 49.6 | 50.2 | 5.77 | 5.90 |
| Stick 540p GL, Riptide | 49.6 | 49.7 | 6.38 | 6.47 |
| Streamer 720p Vulkan, Avalanche | 59.7 | 59.8 | 3.65 | 3.85 |
| Streamer 720p Vulkan, Riptide (one run without) | 59.7 | 59.6 | 4.25 | 4.24 |

## AirConsole's page over the race, 2026-12-18

What AirConsole's Android TV arrangement costs: its page in a WebView over the
native game (`docs/airconsole-androidtv.md`), here with a live session, its top
bar, one phone connected and four phones' steering sent through the page. The
prototype on `9197633c`, Streamer, Vulkan, lite, 4P tidepool, the same 45 s of
the race in every run.

| render scale | game alone | under AirConsole |
|---|---|---|
| adaptive, 2 runs each | 720, 60 fps, 0 and 0 skips, 25 and 28 good seconds of 44 | 720, 60 fps, 1 and 2 skips, 5 and 10 good seconds |
| pinned 1080 | 51.9, 51.3, 51.8 fps | 48.0, 47.9 fps |
| memory (PSS) | 206-216 MB | 265-274 MB, plus 187 MB for the page's process |

The connect page, full screen over the same race at 1080, read 42.6-43.2 fps
(three runs). The hardware composer takes the page's layer directly. The
steering was made inside the page, so nothing here is about latency.

## Earlier intermediate resolution tests

**An intermediate rung for one and three players** (the user's call: the
ladder's clean-fraction doctrine, shared with the web and tvOS). Measured
before the package (`0d2e5286`, pretzel, 100 s, 2026-10-22), when 1080 missed
40-46 frames in its worst 10 s window against the 15 the rule leaves a rung
at; after it (three cores; see "The dressing at 3P/1080" for the four-core
3P reading), one and three players hold 1080 for the first ~59 s and step
down once, so the rung's case is now the second half of the race rather than
the opening pack. Pinned with no code:

| arm | heavy p50 | clean seconds | skips | most missed in any 10 s |
|---|---|---|---|---|
| 1P 1600x900 (`--pin 0.833333`) | 12.3 | 96 of 103 | 13 | 3 |
| 3P 1600x900 | 13.7 | 91 of 100 | 10 | 4 |
| 1P 1408x810 (`--pin 0.75`; the 64-wide rule turns 1440 into 1408) | 10.3 | 95 of 100 | 8 | 2 |
| 3P 1408x810 | 12.1 | 97 of 100 | 3 | 2 |

Both hold on pretzel; 900 is +56% pixels over 720 at the same 60 fps, 810
+24% with more margin but an anisotropic 15/11 x 4/3 upscale. Whether the
6/5 scaler pattern reads as the crawl the ladder doctrine forbids has not
been photographed on this box (the look probe: pins 1.0, 0.833333, 0.75,
0.666667 at the 4K output on a held frame and a slow pan). The cost is one
extra failed rung on a session's first 4P race unless the instant-fail jump
steps two rungs. A 900 rung is `kScaleLadder` plus the ctest's rung counts.

Re-read on the road strip's tracks (2026-11-28, "The road strip per cup"
has the readings), and the same on every build: pinned, 1P/1080 is 59.0-59.8
fps with 16-79 skips a race on `636cfeec` and `05a8a86b` over five tracks,
and adaptive the rule now leaves one and three players at 1080 for the whole
100 s. So the rung's case is the whole race again.

## Open

**The dressing at 3P/1080** (2026-10-23, `191648db`, Vulkan, four cores,
pretzel pinned, 75 s, alternated arms on one install; each arm is two rounds
against eight base races). After the package the
geometry ceiling's verdict flips for three players only. Base 3P/1080 read
14.65-15.59 ms heavy and crossed the rule's then 15 missed frames in a 10 s window
in 4 of 8 races (worst windows 9-28), so it steps to 720 in about half of
them; the scene alone is the margin:

| 3P/1080 arm | heavy p50 | skips a race | most missed in any 10 s |
|---|---|---|---|
| base (8 races) | 14.65-15.59 | 19-55 | 9-28 |
| no dressing (`--features 0x9FEC`, `TTP_FEAT_DRESSING` off) | 13.95 / 14.05 | 8 / 9 | 3 / 4 |
| no cars (`--features 0x9FBC`, `TTP_FEAT_CARS` off) | 14.50 / 14.53 | 30 / 23 | 16 / 9 |
| dressing sheets out (`debug.ttp.dresssheets 0`) | 14.44 / 14.42 | 16 / 12 | 8 / 5 |
| half the kit copies (`debug.ttp.dresskeep 0.5`) | 15.12 / 14.74 | 26 / 14 | 13 / 4 |

The sheets are most of it; the copies are a weaker second. Cars are not a
3P lever. The same sweep at 1P/1080 read the ceiling WORSE (+0.5 / +1.0 ms,
skips 22-29 -> 45-62; most likely the deck filling what the pack covered,
not verified by a trace), and at 4P/720 -2.6 / -2.75 ms on a base
that already skips 1-3 times a race. A realistic sheet cut (the lean flowers,
null at 4P/720 on 2026-10-21) has not been priced at 3P/1080.

**Driftwood, four players at 720, on the Fire TV Stick** (2026-11-28, lite,
`--hz 30`). The one arm of the strip bench that misses the stick's 30 fps,
and it misses on every build: pinned 720, skips per 75 s race 24 / 31 on
`636cfeec`, 14 / 23 and 17 / 18 on `05a8a86b`, 18 / 16 and 19 / 14 on the
levers, worst second 24-27, 5-12 seconds under 29 fps, where five other
tracks hold the same arm with 0-12. Its 540 floor holds (0-4 skips a race,
worst second 28-29, on the branch and on the levers). At 720 the rule sits on
its threshold: adaptive, the merge-base fell to 540 after 30 s, the branch
held 720 for 97 s (0.2 skips/s, 10 seconds under 29 fps), and the levers
build fell to 540 in three runs of four. A lighter dust only moves which
side a race lands on (one-ring held 720 in both of its runs) and does not make
720 hold (17 / 14 skips pinned against 19 / 14). On `9ab27c11` (2026-12-11)
one adaptive race held 720 for 98 s at 29.9 fps and 0 skips/s; whether it
now holds needs the pinned pairs above.

**The PowerVR fence double close can abort the app** (2026-11-28, Streamer,
Vulkan). Two native crashes in 72 launches of the levers build, both mid-race
at 4P pinned 1080: `fdsan: attempted to close file descriptor N, expected to
be unowned, actually owned by unique_fd`, through `PVRSRVFenceDestroyI` in
`/vendor/lib/libsrv_um.so`, once on HWUI's RenderThread inside
`eglSwapBuffers` and once on `FEngine::loop` inside `vkAcquireNextImageKHR`.
The driver logs each double close itself (`IMGSRV ... PVRSRVFenceDestroyI:
Fence close fd=N failed`) and `05a8a86b` has them too: at the saturated arm
1-8 a race on the levers build (mean 3.5, n=15) and 3 in the branch's one
race; where vsync holds, 1 double close in 12 pinned races on each build and
5 in the 12 adaptive ones. A crash needs the fd reused between the two
closes, so exposure follows saturation, and no crash came in 49 races that
held vsync. Whether one build crashes more than another is not settled:
nobody counted double closes before, and no race of the earlier sessions has
a short readout. `perf-race` exits 0 on a crashed race; its readout is short
(19 and 11 seconds of 75).

## Closed — measured, and not worth taking

Do not rebuild these without a reason the entry does not already answer. Dated
by the reading that closed it; the build is the one of its day.

**Pass structure and the swap chain**

| lever | verdict |
|---|---|
| per-cell quarter-size targets | ~0.4 ms won at identical fill, the composite back cost ~5x that |
| Vulkan `renderArea` confined to the pass viewport (fork patch) | NULL (2026-09-04): the GPU only touches the tiles a draw reaches. The first version shipped for an hour as a BLACK picture — a Vulkan-backend change is verified by a screen capture on the box |
| the swap chain's first pass scoped to its viewport | NULL by the timer (2026-10-12). The 2026-10-22 trace (below the table) prices it at ~0.3 ms of GPU, inside the heavy seconds' noise |
| one render pass for all the cells (a fork change, aimed at the empty frame's per-cell term) | a LOSS by construction (2026-10-22): the cells' geometry, 9.5 ms of a heavy 4P frame, runs under the earlier cells' fragment work, which one pass would forbid. (The "consecutive frames do not overlap, 5 of 715" this row once cited was the tracer's own stall, not a property of the frame; see the traps) |
| swap-chain compression (`VK_EXT_image_compression_control_swapchain`), an RGB565 swap chain, the first pass's clear scoped to its grid slot | closed by the counters (2026-10-22): `dumpsys SurfaceFlinger` reads `compressed: false` on every buffer, the pixel back end is at 4% and the memory interface at 2-12%, so the stores are not what a frame waits on; the first pass's full clear+store is ~0.3 ms by trace and null by the timer |
| submitting each cell's command buffer as it is recorded (per-View `driver.flush`) | pacing only: the GPU span is unchanged and the frame-skipper's window is fresh at every count (S, vsync to submit, cannot reach it), so at most a few of a race's skips (2026-10-22, by arithmetic) |
| the cheapest cell drawn first | ~0.1 ms at most: the first cell's geometry already takes about as long as the cheapest cell's (2026-10-22) |
| the swap-chain acquire semaphore waited at `COLOR_ATTACHMENT_OUTPUT` instead of `ALL_COMMANDS`, so the frame's vertex work and transfers run before the compositor releases the image (a flag-gated fork patch: the transition out of `PRESENT` sourced at that stage so its barrier chains after the wait, and the submission chain kept across present with a second signal semaphore for the presentation engine, which is what orders the next frame's buffer writes after this frame's reads once the blanket wait is gone) | small at 1080, NULL at 720, declined (2026-10-22; one install, both arms proven by the backend's log line, three alternated 75 s rounds per rung): heavy-second p50 1P/1080 -0.48/-0.26/-0.75 ms and skips 118 -> 107, 3P/1080 -2.33/-0.38/-0.29 and 134 -> 76 (one round carried it), 4P/720 +0.26/-0.34/-0.41 and 20 -> 20. The wait is on the critical path only where the GPU runs behind the compositor, and the driver overlaps frames no further; half a millisecond at two rungs is not worth a fork commit and a pin bump that rebuilds every leg. Never run under validation layers. Upstream has waited at `ALL_COMMANDS` since 2021 (#3875) and narrowed only the in-frame chain (#8993, #9155); a per-frame buffer audit found no app write that should still be a staged copy on the box (Views ringed, material uniforms batched and shared, the instancing UBO fresh per pass), so the remaining head "copy" kick is most likely the skid layer's image upload, which cannot hold vertex work |
| multiview (`OVR_multiview2`) | DELETED: GL-only, re-runs per-view geometry by design, regressed 2P and 3P |
| depth-EQUAL stamp pass for the masked shadows | NULL (2026-08-24): the fragments cost the same in any pass |
| 4x MSAA, each cell into its own 4-sample target (`ttp_display_antialias(2)`, the Apple TV's) | no (2026-12-15, Tidepool, Vulkan): 12.6 to 19.4 ms at 1P/1080, 10.8 to 15.9 at 4P/720, and the samples are nearly all of it (1-sample targets 14.5 and 11.5); 2x +2 ms at 4P. GL is no cheaper at 2x, ~3 ms under Vulkan at 4x and 2880x1620. The colour samples are already on chip (the driver has lazily allocated memory); keeping the 4x depth there too (a Filament patch) is a NULL. An MSAA swap chain, which Filament's Vulkan backend does not have, would save only the copy (~0.3 ms at 4P, ~2 at 1P) and takes one view a frame |

**The per-cell term, traced per pass (2026-10-22, `0d2e5286`, pretzel).** The
GPU timer read the empty frame (every group off, pinned 720) at 1.44 ms heavy
p50 for one player and 2.7 for four. Perfetto's `gpu.renderstages`, fed by the
box's vendor producer (`/vendor/lib/libgpudataproducer.so`, whose `start` an
adb-launched binary calls), times each pass's vertex/binning (TA) and fragment
(3D) phases. A heavy 4P/720 frame is 2.1 ms of the first cell's TA with the 3D
unit idle, 11.8 of fragment and 0.36 of idle between 3D kicks (14.5 span, the
rest small TA waits). In the empty frame, one to four players adds 0.9 ms of
GPU span: ~0.3 the first pass clearing and storing the whole surface (536 us
against ~250 for a later quarter), 0.17 kick gaps, ~0.35 per-pass fixed work.
The timer's remaining ~0.3 was the HUD window's GL work landing inside its
interval (tags off, empty 4P/720 heavy p50: 2.35 -> 2.04 ms); at the full
frame it costs nothing (CPU, driver and platform: the HUD window). Depth is
never loaded or stored (the `Z Load/Store` counter reads 0).
| sRGB swap chain instead of a shader encode | a 3.5 ms LOSS on GL (`EGL_KHR_gl_colorspace`), NULL on Vulkan (2026-09-02); moot since display space |
| swap-chain image count / MAILBOX | latency 48-49 ms in every arm: it is the platform's frame timeline (SurfaceFlinger's +70 ms slot), not the queue (2026-09-02) |
| starting the frame later than its vsync callback | frame start to panel, 2026-12-22 (Tidepool, `SurfaceFlinger --latency` joined to the app's own frame log): the Streamer sweeps 53 to 36 ms as a sawtooth of about 3.5 min, because its vsync timer runs at 16.668 ms against the panel's 16.66667; the Fire TV Stick holds 32 at 1P and splits between 32 and 49 at 4P. Slept into the callback, 4 ms saved 4 at the Streamer's 4P; 8 and 12 ended a whole refresh later, since one hiccup leaves a picture standing in the queue and nothing drains it; on the stick 6 and 10 ended 6 to 11 ms later. Not built |
| a third app layer (an overlay SurfaceView for the tags) | the composer takes two app layers; a third drops both to GPU composition, heavy 18.5 ms (2026-10-14) |

**Geometry, culling and draws**

| lever | verdict |
|---|---|
| distance LOD for anything but the deck, fog culling, a far-plane cut | the scenery ends where the fog saturates: 600 -> 100 u moved the submitted count ~2% |
| deck: a second coarser ribbon past 60 u, a nearer gate, `kLodPx` 4, chunks of 13 or 52 rings, a 6-strip far cross-section | all NULL (2026-09-02..10-17): the camera's own chunk is always near |
| far forms for the CARS (each rival's merged group re-pointed per cell past the `LodRange` gate, simplified per atlas swatch; built behind a debug bit and removed) | REJECTED on look (2026-10-30): "too obvious", a near rival drops thin parts at the 4P gate (the Le Mans wing plate collapses). It was the one look tier that bought a step on the Fire TV Stick, -1.5 ms at 4P/540 ahead in 3 of 3, null on the Streamer at 4P/1080 ("The crumbs and the look tiers"); on the Streamer at 4P/720 an earlier cut read 0.4-0.7 ms of heavy p50, ~85% of it in TAs that hide within the frame |
| `LOD_ALL` (far ribbon everywhere) | its -1.1 ms was the car shadow failing the depth test on chords; with shadowed chunks pinned near it is NULL (2026-10-17) |
| a tighter ribbon chord (0.005 u) | the far ribbon's value IS the loose chord on gently curved far rings (2026-09-10) |
| back-face culling the deck and the ground (per-instance `setCullingMode`) | NULL (2026-10-04) |
| static sheets as range chunks (by triangle ORDER) | NULL by construction; tile-major chunks shipped instead (2026-09-10) |
| six-sided far pillars, baked train rails, flower stand-ins past 0.4 u | NULL (2026-10-06) |
| chase FOV 48 instead of 55 degrees | a wash: fewer primitives, each covering more tiles (2026-09-10) |
| merged vs unmerged draw groups, one shared MaterialInstance | draw COUNT does not matter here; the merge steadies the tail and is load-bearing on tvOS |
| coarser deck / terrain geometry | -0.4 ms GPU for +0.55 ms of frame thread |
| the road's ring step 0.48 -> 0.72 u | 0.3 ms, for real chord sag on every track (GL era) |
| bigger deck chunks (13 -> 6 a lap) | +2.7 ms of fill: the per-chunk cull and decal window widen (GL era) |
| ground and hills drawn after every opaque | NULL: the tiler already rejects the overdraw |
| terrain by member (hills, ground sheet, lawn discs, structures) | 0.0-0.5 each against the group's 1.3-1.4 (2026-10-17) |
| simpler models, priced against their own ceiling (2026-10-21, `0d2e5286`, pretzel, per-second pairs, heavy p50 ~14.3 base; pairs are two rounds) | geometry here costs by the OBJECT, not by its vertex count. The ceiling, dressing and cars both removed: 4P/720 heavy p50 -3.0 / -3.3 ms (dressing -1.4 / -2.2, cars -2.0 / -2.4; skipped frames ~25 -> ~4 a minute); 1P/1080 null (the deck's fill); 3P/1080 -0.8 / -2.2 and still 69-77 skipped frames a minute, so no geometry bought any player count a rung BEFORE the fragment package; after it, the dressing is 3P/1080's margin (Open, "The dressing at 3P/1080"). Dressing split: sheets -0.5 / -1.1, kit copies -0.3 / -0.8. The REALISTIC cut does not follow the ceiling: lean flowers (3x2 spheres, capless stems, same stream, about half the flower vertices) NULL over three alternated installs (+0.1 / -0.1 / -0.5); the smooth+12 cars bought ~0.5 (2026-10-20) |
| 16-bit indices and narrower attributes, dead varyings stripped, f16 varyings (a fork patch), the live-lit car vertex at fp16, a light cubemap for the car vertex, flat shading by provoking vertex (null on this GPU; shipped for the GE8300, "The Fire TV Stick 4K"), back-face culling the cars, a leaner sky dome and lawn discs | closed by the counters and the frame shape (2026-10-22): the TA phase is vertex-ALU bound with the memory interface at 2-12% and register overload 0, so bytes per vertex are not what it waits on; the cars' whole vertex cost is ~0.3-0.45 ms at 4P/720 (the Smooth reading) so no term of it clears 0.3; and a TA cut converts only in the first cell's exposed TA until fragment cuts use the within-frame slack |

**The deck's shader**

| lever | verdict |
|---|---|
| the masked silhouette loop's five escapes (fetch, precision, uniform writes, texture space, pass) | all dead (2026-08-24); the loop itself is deleted |
| a per-chunk box in front of the shadow tap (`shadowBounds`, `blobBounds`) | NULL twice; the second "win" was the shadow not drawing (2026-09-04). Verify a car-shadow change on a frame where the shadow is VISIBLE |
| a per-chunk gate on the rubber tap, on the sun-vis tap | NULL / ~0.15 ms (2026-09-04, 2026-10-14): what is on screen is the few chunks under the cars |
| the paint and profile loops compiled OUT (a `lean` material constant) | NULL (2026-10-17): once the fragment is short, the arrays' declared size stops costing |
| the loops gated by a 32-bin occupancy mask; the chevron loop bounded | NULL (2026-10-17). A chevron loop with DYNAMIC bounds hung the GPU outright (`waitForever: Pipeline stage signal fence`) |
| one two-channel layer for rubber + shadow | NULL as a probe (2026-10-14) |
| `doubleSided : false` on vroad | NULL: Filament drops the unread normal varying anyway |
| skipping the rubber's mip refresh | ~0.6 ms, and the far field scintillates without it |
| a mip chain on the sun-vis maps | NULL, and it softens the far shadow (2026-10-14) |
| the fog per vertex removed (`TTP_FEAT_FOG_VERTEX`), a fog early-out past 95% | NULL (2026-08-23, 2026-08-24) |
| fp16 in the vertex stage | the ALU is Filament's own transform pipeline; ours moves under 0.2 ms (2026-08-23, counted in the SPIR-V) |
| the deck's fragment BODY at 4P/720 (a flat fragment, in-build arm, `0d2e5286`, two alternated rounds) | -0.2 ms heavy (+0.35 / -0.73): the deck's 3.8 ms there is its area, its TA share and its iterators, not its shader; no diet of the deck's own fragment ops can move 4P/720 (2026-10-22). At 1P/1080 the same arm reads -1.8 ms (-1.94 / -1.62), the ceiling of every deck fragment lever at that rung |
| boost pads kept clean by masking the rubber TAP under each pad's paint (`vroad`: one multiply on every deck fragment, a compare per paint entry) | a LOSS (2026-12-11, `90f21e42`, tidepool, Vulkan 4P pinned 1080, three alternated whole races an arm): GPU typical 16.4 -> 18.2 ms (no overlap), 54 -> 50 fps, skips 6 -> 10/s. The pads are masked where the stamper lays the ink instead (`mSkidPadMasks`), off the GPU |
| the rubber layer's texel density (4096 -> 2048 wide) | not built: the Vulkan box already caps the layer at 4096 (the frame map's "8192" is GL's), the texture unit sits at 37-47% and the near deck magnifies level 0 whatever the width (2026-10-22) |
| the painted lines drawn by pixel coverage in `vroad`, instead of hard vertex colours | looks right, declined (2026-12-15, Tidepool and Tangle, main against a build with nothing else in it, A B B A): +0.2 to +0.8 ms at 1P/1080 and 4P/720 with the pixel widths worked out per vertex (the road's frame as a vertex attribute; assuming flat road fades the lines on a banked bend), and at 1P a worse slowest second in three of four runs. The widths per pixel cost +2.5 ms at 1P (a derivative on every deck pixel), and a first version with about six divisions a deck pixel +16. It smooths the edge lines alone: not the kerbs, the cars or any outline |

**Shading, lighting, colour**

| lever | verdict |
|---|---|
| matte light moved to the vertex stage for the kit and lit sheets | a LOSS at 4 cells (2026-09-02): the frame was vertex-bound; BAKING it is what paid |
| the kit material lit per vertex | the vertex light costs what the fragment shade saved (2026-09-02) |
| a world-domain twin of `vcolor` for sheets and kit runs | NULL (2026-10-14): the dressing's vertices are not where the vertex cost is |
| the grade at the vertex on flat sheets; an ALU sRGB approximation | NULL / no cheaper (one full-screen transcendental is ~3 ms here); the grade is gone since display space |
| the cloud puffs' discs baked to a texture | NULL: the sky arm is fill (2026-10-17) |
| the B-spline under the car shadow dropped | -0.6 ms but bands pulse in motion; kept (2026-10-14), and moot since the pass |

**Uploads**

| lever | verdict |
|---|---|
| barrier stage masks, a twin texture nothing samples, fewer rows, no mip usage | all NULL (2026-09-03): the COUNT of copies is the cost, which the merge took |
| the rubber's level-0 upload throttled | NULL (2026-08-26); the throttle is gone, the trail's head sits at the tyre |
| the car shadow's raster + upload | +0.03 ms GPU (2026-10-12); the layer is gone since the pass |
| the road strip's rut groove off (a tyre on a strip stamps only as hard as it skids) | NULL on both boxes (2026-11-28, the levers build): `beginFrame` with the groove against without, on the stick at 4P/540 1.2 vs 1.2 ms (flurry) and 1.3 vs 1.2 (gulch, band 0.2), on the Streamer at 1P/1080 0.67 vs 0.70 (gulch) and 0.68 vs 0.68 (flurry). Grooves are 0.7-3.2 of a frame's 17-21 stamps, and the flush is priced by the merged box, not by them ("The road strip per cup") |
| coalescing a frame's `setImage` copies into one command (fork), deferring the deep rubber mip levels, capping the per-frame kicks | priced, not taken (2026-10-22): the rubber's kicks beyond the constant head kicks are ~0.05-0.07 ms each, serial between 3D kicks, 0.2-0.35 ms a frame on average and 0.5-1.3 on the burst frames; days of layout-tracking fork work whose failure mode is stale ink, on the unverified premise that one multi-region copy is one kick on this driver |

**CPU, driver and platform**

| lever | verdict |
|---|---|
| Filament's queue at VK global priority HIGH | ~-13% skips, but the window's frames finish ~2 ms later and tags can pair with the wrong 3D frame; not taken (2026-10-04). Revisit only with a rule that counts the window's GPU time |
| `Engine::flush` after the uploads | NULL (2026-10-03) |
| `set-fixed-performance-mode-enabled` | NULL (2026-10-12); devfreq is not readable from adb |
| GPU clock: a game power mode, an ADPF hint, any governor lever | the clock counter reads 650 MHz on every sample of every race, quiet and heavy seconds alike (2026-10-22); the MT8696 exposes no `/proc/gpufreq` and devfreq is denied, so whether 650 is the top operating point cannot be read from adb |
| a render thread (the main thread's drops) | drops/s 0 typical and 0 worst on a speed-compiled 4P/720 race (2026-10-22): every missed frame is a frame-skipper decline, the GPU's |
| the rule's tolerance (a longer scene grace, a wider window, a higher threshold) | nothing for 1P/3P (2026-10-22): their 1080 skipping is 5-7 a second on the vistas inside every lap, not the pack alone; only 2P's late retreats would move |
| the frame-timeline API (`postVsyncCallback`) | the +53 ms slot needs the GPU done within ~6 ms of the callback; not built |
| a fork patch to `FView::partition`, PGO | priced, not taken (2026-10-03); C++ build flags are measured in "Build flags", and the frame is not CPU-bound on either box, so PGO has nothing to convert into |
| inlining the mixer's `lerp` | 21% SLOWER: R8 folds the mixer into one method ART compiles worse |
| the HUD window (tags off, hud off) | NULL since the window erase (2026-10-14, 2026-10-17); it was 2.3 ms on 2026-09-28. Still NULL with ~0.45 ms of GPU a 4P frame left in its own GL context, where the game's timer cannot see it: that work lands in the GPU's idle time (`0d2e5286`, tags off vs on, 4P/720 pretzel, three alternated rounds: heavy p50 -0.07 / +0.11 / +0.41 ms, skipped frames per 60 s 11 -> 23, 25 -> 29, 7 -> 8; 2026-10-22) |

## Traps that live only in this file's history

- **A feature bit is a LOWER bound on a channel's cost.** It gates shading; it
  cannot un-bind a sampler, un-declare an attribute or un-send an upload. Two
  shadow commits that cost a rung at 432 could not be bought back with their
  own bits (bisected, 2026-08-28), and the grade's bit read 0.8 ms where
  removing the grade bought 1.5 (register pressure in a long fragment). Never
  size a revert from an ablation.
- **Photograph an arm that reads too good.** `camera_at_origin` set before the
  first View is a silent no-op: an arm read 10 ms against 17 because the deck
  had left the screen (2026-10-14). The render-area patch read as a win while
  the screen was black (2026-09-04).
- **A render-stage trace is per-kick physics, never cadence.** The vendor
  producer (`/vendor/lib/libgpudataproducer.so`) halves the frame rate while
  it streams, with or without counters (60 fps before and after a 20 s
  window, 19-40 fps with 20-40 skips/s inside it), so no traced boundary is
  backed up and nothing about inter-frame gaps, overlap or late presents can
  be read off one. Two overlap counts were published off traces and both were
  wrong: "5 of 715" (the tracer's stall) and "268 of 682" (a frame stride
  that ignored the HUD window's GL context, whose ~1 ms 3D kick per frame
  rides the same queue, so every "overlap" was a cell boundary inside one
  frame). Count per `vkQueueSubmit` with the context tagged, or not at all.
- **A build-time arm needs the mask before the build.** The shell applied
  `debug.ttp.features` at the frame loop's first slow tick, 45 ms after the
  scene built; a material picked per instance at build read the shipped arm
  whatever the mask said, and the first probe run measured nothing. The
  knobs are polled before the first build now (`GameCoordinator`); an arm's
  picture is the check (the flat deck still showed rubber).
- **An arm without EFFECTS stopped paying for the dust's rebuild on
  2026-11-28.** Until the levers, hiding EFFECTS (`0x9F7C`) hid the dust's
  draw while `renderSandSpray` still rebuilt and uploaded it (`skids` 0.37-0.39
  ms hidden or shown on `05a8a86b`); since, the hidden arm skips both. The
  `skids` phase of a hidden arm does not compare across that change.
- **Two dirty builds of one commit carry one `versionName`.** The stick came
  to a session holding an earlier `1.0-05a8a86b-dirty` than the one under
  test; only the sha256 of the installed `base.apk` against the local file
  tells them apart (the stick has no `sha256sum`: pull the file).
- **A knob the RENDERER holds is lost with the surface, and `PerfDebug` does
  not notice.** It latches the last value sent and a new surface builds a new
  renderer at its defaults. An arm that pins `debug.ttp.features`, `aa`,
  `dresskeep` or `dresssheets` across a surface re-create measures the
  shipped arm under the pinned arm's name (2026-11-28, read off the code, not
  caught on a box).
- **`perf-race` leaves its numeric knobs at `0`, not empty.** `0` is "not
  set" for each of them, so the box is clean; a state check that expects
  empty properties reads it as a leftover.
