# Race renderer performance review

The split-screen weather and sky follow-up compares nearby world-space snow and rain, half-density weather and clouds painted into the sky. The moving comparisons include a four-player race and individual player views. [Open the weather and sky viewer](weather-sky.html) · [Read the measurements](weather-sky.md)

This review was recorded on 29 November 2026 after the Android GLES tyre-mark upload change. “Shipping” in the measurements refers to the baseline at the time. The renderer now reuses monster poses across cameras, uses coarser outer ground in Lite, and draws nearby weather and painted clouds in Lite split-screen races. The board-cover experiment and the other alternatives are recorded here for comparison.

Open the browser comparison and drag the divider or select **Flicker**. Start with Driftwood's outer ground and look towards the horizon. Then try Pretzel's shorter road sections and look at the distant kerbs. The six saved frame pairs work offline. [Open the comparison](compare.html)

## Look-neutral work

**Defer shadow and dust geometry while a board covers the race.** All three hosts can explicitly advance the simulation without drawing the world. The renderer still clipped each car's contact shadow to the road, rotated and filled its geometry buffers, and rebuilt the airborne dust mesh. The patch maintains tyre history, advances the dust particles and warms new shadow stamps. It builds the display geometry from the current state on the first visible tick. The saving applies during the cover. Normal racing and a backlogged GPU declining a frame use the existing draw path. [Covered-geometry patch](covered-geometry.patch)

| Four-player Lite, 1,440 covered ticks per run | Shipping renderer CPU, ms/tick | Deferred CPU, ms/tick | Buffer payload in Chromium |
|---|---:|---:|---:|
| Driftwood, Chromium | 0.095–0.096 | 0.054 | 59.23–59.27 → 4.72 MB |
| Driftwood, WebKit | 0.106–0.108 | 0.047–0.058 | |
| Glacier, Chromium | 0.089–0.091 | 0.064–0.066 | 27.89 → 8.30 MB |
| Glacier, WebKit | 0.085–0.092 | 0.065–0.076 | |

Both browsers issued zero draws during these runs. Chromium's Driftwood buffer uploads fell from 9,138–9,139 to 2,006 per run. The counters count WebGL buffer calls carrying data. Texture traffic and energy use require different measurements. [Covered-run data](browser-covered.csv)

To check whether deferral caused a hitch on the first visible frame, I alternated holds of 1, 2, 8, 60, 120 and 300 ticks, sampling 960 resumes. Driftwood's Chromium median rose from 0.9 to 1.0 ms and its per-run 95th percentiles ranged from 1.3–1.5 ms in control to 1.5–1.8 ms with deferral. Both arms uploaded about 12.07 MB across 60 resumes. WebKit's median was 3 ms on both tracks in both arms. There was no accumulated geometry upload proportional to the duration of the cover. These are browser CPU timings. [First-frame measurements](browser-resume.csv)

**Reuse the monster truck's state across adjacent cameras.** One camera can see a solid truck while the next sees a transparent truck because it blocks that player's view. Shipping rebuilds the instance transforms and culling boxes after every camera's decision while a truck is active. Set the first camera's state each frame, then update only when any truck switches between solid and transparent. This helps split-screen races during the item. [Monster-camera patch](monster-camera-updates.patch)

In a forced-item four-player browser race, Driftwood's 5,872 per-camera refreshes fell to 1,468. Pretzel's 4,732 fell to 1,290, including camera views where the truck actually blocked a player. A separate audit compared the required root matrices, instance transforms and culling boxes on each skipped update. Across Driftwood, Pretzel, Glacier and Gulch at two to four players, all 149,672 root checks and 407,182 instance-group checks matched. A one-player control performed every required refresh. On four-player Pretzel the routine used 0.21 ms per monster-active frame on the Streamer and 0.045–0.055 ms with reuse. The Fire Stick used 0.31–0.33 ms and 0.079–0.084 ms respectively. Each estimate divides the accumulated routine time by its active camera count and multiplies by four. Whole-race FPS on the Streamer overlapped. [Device runs](races.csv)

## Refining shipping Lite

Shipping Lite already selects simplified scenery per camera and removes qualifying groups when their largest item projects below six pixels. Earlier attempts to split disconnected scenery by bounds saved only 0.12% of submitted indices on Driftwood and increased submissions on Flurry. A general refinement should account for the geometry a split actually submits, the extra draws it creates, and what a player can see from the road. The ground test meets the first two conditions across four tracks.

**Double the outer ground's fog-sample spacing from 20 to 40 world units.** Shaped terrain is surrounded by four flat strips out to the edge of the world. Their subdivisions mainly interpolate vertex fog. Leave the heightfield, verge, entirely flat tracks and all authored scenery at shipping settings. This makes the change a rule of the existing Lite tier across tracks. The audition patch uses the current tier selection without introducing a device list or another adaptive control. [Outer-ground patch](outer-ground.patch)

| Four-player Lite, 15 synchronized browser frames per track | Outer ground, submitted indices | Outer ground, draws/frame | 13-ring road, submitted indices | 13-ring road, draws/frame |
|---|---:|---:|---:|---:|
| Driftwood | −3.09% | −19.2 | −1.63% | +36.5 |
| Pretzel | −3.35% | −20.0 | −3.67% | +43.4 |
| Glacier | −2.24% | −13.1 | −2.12% | +55.5 |
| Gulch | −2.98% | −11.7 | −3.19% | +39.7 |

Counts cover all cameras and include instancing. The ground is grouped into spatial batches. Reducing its subdivisions can cut both the number of batches and the geometry they submit. A separate trial kept 20-unit spacing and doubled the minimum triangles per batch from 256 to 512. That saved 13–15 draws per frame on average but sent 1.37–3.74% more indices. [Per-frame counts and image differences](browser-geometry.csv)

The outer ground improved four-player Driftwood on the Fire Stick at 540p under a 60 fps target, from 41.2 / 42.8 to 43.3 / 43.2 fps. Its heavy GPU times fell from 29.19 / 28.73 to 28.23 / 28.14 ms. On the Streamer at 1080p, four-player Pretzel went from 52.8 / 53.4 to 54.2 / 54.2 fps. Driftwood had more run-to-run variation. The stronger reason to consider the change is what happens near the real presentation targets, where a small saving can avoid a missed frame. [Device runs](races.csv)

The Streamer's three-player Glacier runs at 1080p and 60 Hz initially recorded **54 / 80 skipped frames** with shipping Lite and **38 / 13** with the coarser ground. Two longer races per arm, starting with the candidate on a fresh install, gave **51 / 126** and **33 / 61** skips respectively. The averages favoured the candidate in both series. The longer runs overlapped, so a guaranteed improvement of a particular number of frames would overstate these results.

The Fire Stick's four-player Driftwood target is 30 fps at 720p. In the short races, control recorded 22 / 11 frame skips and the coarser ground recorded 5 / 19. In the 75-second confirmation, the counts were 8 / 25 and 13 / 6 respectively. The longer runs' heavy GPU readings were 33.43 / 33.96 ms in control and 33.39 / 33.25 ms with the candidate, close to the 33.33 ms frame budget. This modest saving is worth a Lite visual review. It does not establish that every Driftwood race can hold 720p.

**Watch the fog and the moving scenery separately.** In the saved Driftwood player view, 29 of 230,400 pixels changed by one colour level. On Gulch it was seven pixels, and the saved Glacier ground pair matched exactly. Whole frames from independent runs also differ in their animated scenery, even with identical settings, car poses and scene clocks. The Glacier control shows the penguins doing this. With dressing hidden on both sides for diagnosis, at most 11 pixels per 1280 × 720 sample changed by more than eight levels on Driftwood, and zero on Glacier. These are sampled views of a moving race. When reviewing the moving race, look for bands in the fog gradient as the camera turns. The ground tests built fresh scenes. A release trial should also exercise a warm baked-visibility cache. [Frame comparison](compare.html)

I also checked larger player views at native 1080p. With all scenery present, the outer ground reduced submitted indices by 3.55% on one-player Driftwood, 1.88% on one-player Glacier, 2.83% on two-player Gulch and 2.39% on three-player Glacier. In the corresponding runs with dressing hidden on both sides, the largest difference above eight colour levels was 31 pixels in a 2,073,600-pixel frame. The browser review includes a single-player Driftwood frame at its original 1080p resolution. [HD samples](browser-geometry.csv)

## Lower priorities

- **Shorter road sections.** Cutting 26 rings to 13 allows the high-detail road pinned under cars and contact shadows to end sooner. On four-player Pretzel the Streamer improved from 52.8 / 53.4 to 54.9 / 54.6 fps. The Fire Stick showed little benefit. With 36–55 extra draws per frame across the four tracks and a visible change to distant kerbs, this is a poor general Lite default. [Pretzel comparison](compare.html)
- **Packed contact-shadow vertices.** Packing position, baked light and UV into one stream saved two upload calls per flush while retaining the same 36 bytes per vertex. This implementation repacked the arrays on the CPU. Across 16 four-player Android races the frame-rate and heavy GPU ranges overlapped or moved in opposite directions. Generating the packed data directly would be a different experiment. [Shadow-stream runs](races.csv)
- **Fewer tyre-material writes.** On Android GLES the alternating tyre texture needs rebinding. Skipping four constant material writes alongside it gave no consistent win on either tested Fire Stick track. The pinned Filament uniform buffer already compares the bytes before marking them dirty. The previously committed tyre upload coalescing remains the valuable change here.
- **Duplicate asset triangles.** A scan of 322 Lite GLBs found 226 zero-area triangles and 410 redundant same-winding indexed faces with identical vertex attributes among 386,863 opaque source triangles. Together that is about 0.16% before placement, simplification and camera culling. A bulk asset rewrite has little support from that count.
- **Apple TV contact shadows.** On A10X Metal at four-player 4K Full, removing the whole contact-shadow channel and its high-detail road pin on Ribbon moved the heavy GPU metric from 13.06 / 13.25 to 12.72 / 12.39 ms. The renderer reported 59.9–60.0 fps for both. The TV reported its backlight was off. These four runs used the harness's awake override and produced physical GPU and presentation telemetry. A later Driftwood tier comparison returned no readouts, and the normal display check still reported the panel off. The roughly 0.60 ms is an exploratory GPU difference including both effects. Visible-panel pacing and the individual patches still need a panel-on Apple TV test. [Apple TV races](races.csv)

## Measurement notes

The 76 timed races comprise 38 on the Fire Stick, 34 on the Streamer and four on the Apple TV. The Android experiments used an isolated release-mode app and the shipping backend on each physical device, OpenGL ES on the Fire TV Stick 4K and Vulkan on the Google TV Streamer. Each comparison used the same binary with a test-only selector. The race harness pinned the render buffer and excluded the starting grid. Short ground trials used control, outer ground, larger batches, larger batches, outer ground, control. The longer confirmation used outer ground, control, control, outer ground. Install and thermal variation can affect the first run. Per-race rows include the actual number of readouts, skipped frames and the benchmark's GPU median in the heaviest 30% of seconds. A small FPS difference can fit inside variation between two controls. Full and Lite share the renderer. The two neutral patches built together for Android armv7, tvOS arm64 and WebAssembly. The physical Apple TV used its installed renderer for the diagnostic. [Race harness](../../../scripts/perf-race.mjs) · [Platform context and prior measurements](../androidtv-frame-map.md)

Browser geometry comparisons used seed 1, a fixed 1/60-second simulation step, 480 warm-up ticks and then one measured frame every 128 ticks. Each pair had matching race-car snapshots. The index percentages compare summed submissions over all samples, and draws/frame is the arithmetic mean of the paired differences. Headless Chromium used ANGLE Metal on an M1 Max. WebKit supplied a second browser for the covered tests. The release-patch WebAssembly comparison exercised immediate resumes and holds up to 300 simulated ticks. Car snapshots matched. With animated dressing isolated on both sides, all 15 Chromium frame pairs on each of Driftwood and Glacier matched pixel for pixel for the covered and monster comparisons. The saved browser captures and research patches are review artifacts. The game still runs the committed renderer.

## Further split-camera reuse

These probes used the benchmark baseline with the monster-camera and Lite outer-ground changes. In a four-player Glacier race, that baseline tested the same 1,500 particle seeds against each of four cameras. Each particle's fall speed depends only on its index. Its height before wrapping depends on that speed and the frame time. The conservative wrapping interval, floor thinning, rain drift and frustum tests used each camera’s data. [Reconstruct the benchmark baseline](weather-sky.md#reproducing-the-review)

| Physical TV, isolated CPU replay | Current, ms/frame | Cache speed | Cache speed and share height across cameras |
|---|---:|---:|---:|
| Fire TV Stick 4K, Glacier 4P | 1.286 | 1.220 | 1.207 |
| Google TV Streamer, Glacier 4P | 1.063 | 1.020 | 1.012 |
| Fire TV Stick 4K, Driftwood 4P | 0.432 | 0.413 | 0.408 |
| Google TV Streamer, Driftwood 4P | 0.363 | 0.350 | 0.342 |
| Fire TV Stick 4K, Glacier 1P | 1.315 | 1.250 | 1.294 |
| Google TV Streamer, Glacier 1P | 1.097 | 1.053 | 1.083 |

The table gives the median of eight interleaved timing blocks per variant. Each block replayed 42 captured frames four times. The replay used the renderer's conservative particle test, the captured seeds and camera coefficients, and the ordered index writes, compiled for the TVs' 32-bit ARM runtime. Each alternate produced byte-identical index lists on both TVs across all 42 frames of each of four scenarios (Glacier 1P, 3P and 4P, Driftwood 4P). The measurements cover the CPU loop. GPU submission, display timing and the Apple TV were outside this replay. The speed-only variant offers most of the saving without a second pass over the particles. [All replay blocks](split-camera-replay.csv)

A separate headless Chromium probe timed six live races, covering one to four players and both tiers. In Glacier 4P, sharing the unwrapped height reduced the mean time in the weather-culling routine from 0.117 to 0.104 ms. It also checked two smaller candidates. On Driftwood 4P, 48 sky animation evaluations fell to 12 when each camera reused the birds', kites', clouds', haze and balloon's frame-wide inputs wherever present. Each camera still oriented and fitted its sprites. The billboard routine went from 0.0162 to 0.0145 ms. Caching which road chunks overlapped contact shadows cut roughly three quarters of the interval comparisons at 4P and saved less than 0.001 ms/frame in the browser's road and scenery detail selection. Each camera still picked its own near and far geometry. Across the six races, 804,672 checks of sprite motion inputs, road shadow pins and particle visibility decisions found zero mismatches.
