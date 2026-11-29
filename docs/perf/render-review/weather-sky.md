# Cheaper split-screen weather and clouds

Lite races with at least two split cameras now use nearby world-space rain and snow plus painted distant clouds. Full detail, solo Lite and overviews use the original effects. In the comparisons and tables below, “Before” and “Current” refer to the Lite renderer at the time of measurement. The alternative half-density version keeps the larger weather volume and refreshes one camera’s visibility list per frame. Painting distant clouds into the sky saves draws, though its standalone frame-rate benefit varied between runs. The prototypes use the shared application renderer. [Moving comparisons with divider and flicker](weather-sky.html)

## What to look for

- **Glacier snow.** Watch the far side of the next bend. Half-density snow still moves independently of the car and extends into the distance. The nearby version puts more of the visible flakes close to the car. Follow one against the hillside as the car turns. [Nearby world-space snow](weather-sky.html?clip=glacier-lens) · [Half-density snow](weather-sky.html?clip=glacier-thin)
- **Driftwood rain.** Watch the streaks against the hills and the dark sky. In a four-player race the GPU can draw the effect with 42 seeds per camera. It retains the lean of the rain, scene depth and the per-view roof suppression. [Rain comparison](weather-sky.html?clip=driftwood-lens)
- **Driftwood clouds.** Watch a cloud against a hill crest through a turn. On the first eligible split view, the renderer bakes the authored cloud silhouettes and placement into a 1024 × 256 single-channel texture and applies the biome tint when drawing. It samples the texture in the existing sky draw. The clouds turn slowly as a group, with less individual motion and parallax. Low haze, birds, kites and the balloon retain their own animation. [Clouds alone](weather-sky.html?clip=driftwood-painted) · [Rain and clouds across four cameras](weather-sky.html?clip=driftwood-both)

The full four-player clip shows the final implementation. Each camera reads a different contiguous range of a shared, immutable particle buffer. Each uses a world-aligned volume and has a fixed cloud-heading offset of about 18° from the adjacent view. Even cameras with the same heading can see different weather. The four close-ups show the first player's view, whose seed and cloud-heading offsets are both zero.

## Correcting the sideways motion

The first prototype placed particles in screen-aligned coordinates and explicitly scrolled the field when the camera turned. It also moved the rain sideways in those coordinates while pointing its streaks along the biome’s wind and fall velocity. This made particles slide across the picture through a corner.

In the revised version, the camera picks the nearest repeating copy of each particle around a point slightly ahead of the driver. Between repeats, its position depends only on its seed, fall speed and wind. The boundaries fade as each copy enters or leaves the volume. Rain uses the same wind for its position and its streak direction. Snow uses the biome’s original fall, wind and bob. This also removes the per-camera yaw and travel accumulator.

In a browser diagnostic, the weather clock and camera positions were held fixed. Each of the four cameras turned two degrees left or right across 16 sampled race moments per track. With precipitation isolated, 99.8% of 26,399 measured snow pixels and 99.1% of 13,934 rain pixels landed within two pixels of their projected world-space positions. Looking for weather at the old screen positions instead gave 18.5% and 1.4%. The saved clips show the ordinary moving race with wind, falling particles and steering active. To repeat the pixel check, apply the archive’s additional `pan-test/instrument.patch` after the prototype patch in an isolated checkout, rebuild the browser engine and start the development server. Run `pan-test/check-pan.mjs` with Node from the checkout, with Playwright installed. Set `TTP_REVIEW_URL` if the server uses a port other than 4000.

## Cost of the weather

Current four-player Glacier checks up to 1,500 seeds per camera per rendered frame and streams the visible indices. The corrected prototype submits up to 94 snow particles per camera on Glacier and 42 rain particles on Driftwood. The extra seeds keep nearby precipitation visible as the cars turn. For both rain and snow, each camera gets separate seeds. The CPU performs zero per-particle visibility tests and uploads zero weather indices per frame.

| Four-player browser experiment | Seeds considered per camera refresh, Glacier | Weather indices drawn per frame, Glacier | Visible snow area vs current | Visible rain area vs current |
|---|---:|---:|---:|---:|
| Current Lite | 1,500 | 626 | 100% | 100% |
| Full-density, staggered visibility | 1,500 on refresh | 786 | 100% | 100% |
| Half-density, staggered visibility | 750 on refresh | 392 | 49% | 49% |
| Smaller world-space box | 0 CPU tests, up to 250 drawn | 2,835 | 63% | 20% |
| Original camera-scrolling prototype | 0 CPU tests, up to 63 drawn | 714 | 34% | 43% |
| Revised nearby world-space weather | 0 CPU tests, up to 94 drawn | 1,066 | 36% | 40% |

One camera normally refreshes its list per rendered frame in the staggered variants. Large camera moves and visibility changes trigger earlier refreshes. A wider culling margin keeps the cached list usable while turning. At full density that margin made the GPU do more work. The Google TV Streamer skipped 45 and 75 frames on Glacier with staggered full-density weather versus 33 and 32 with current Lite. At half density it skipped 28 and 30. The smaller world-space box kept the CPU saving but submitted over four times as many indices on Glacier.

The coverage column counts pixels whose strongest RGB channel changes by more than 8 levels when precipitation alone is switched off. It averages 39 matched 1280 × 720 frames across all four views with unrelated animated dressing hidden. Both copies rendered the same frame with precipitation enabled before each comparison and matched exactly. Current snow affected 6,724 pixels per frame and the revised snow affected 2,425. The rain figures were 2,835 and 1,133. These measure how much of the picture the weather touches. Shape, depth and how the motion feels are easier to judge in the clips. Geometry counts use a separate 40-frame run. [Coverage by frame and camera](weather-sky-coverage.csv)

## Cost of the sky

Four-player Driftwood went from 172.4 to 167.2 whole-scene draws per frame in Chromium. Glacier saved 4.5 draws per frame in the combined test. The painted sky uses about 256 KiB for its cloud coverage texture and adds a texture sample wherever the sky is shaded. The cheaper transform work and fewer transparent draws compete with that sample on each GPU.

On Driftwood the painted sky alone saved about 0.2 ms of typical four-player cell setup on the Fire TV Stick. At 720p with a 30 fps target, current Lite skipped 9 and 10 frames across the two races and painted clouds skipped 11 and 2. The Streamer at 1080p with a 60 fps target skipped 25 and 10 versus 35 and 8. A second prototype grouped the cloud geometry onto a rotating shell. It saved only 1.2 draws per frame on Driftwood and its frame-rate results also depended on the device. The standalone trials showed a draw-count saving and mixed frame rates.

## Device runs

The Fire TV Stick 4K used OpenGL ES and four players. The Google TV Streamer used Vulkan and three players. All races used Lite, a fixed render buffer and a 32-second measurement window after the pre-roll. Each variant had two runs per operating point with reversed order in the second half. Typical cell setup includes all cameras. GPU timing near a presentation limit includes pacing. The row-level results retain the actual readout count, whole-race mean FPS, skipped frames and the average GPU median across the heaviest 30% of seconds. [Per-race measurements](weather-sky-races.csv)

### Corrected motion

These 16 additional races changed only the weather on the candidate side. Each pair of FPS values gives the mean of each of two individual races. The Fire Stick ran at 540p, and the Streamer ran at 1080p, both with a 60 fps target.

| Device and track | Current cell setup, ms | Revised cell setup, ms | Current FPS | Revised FPS |
|---|---:|---:|---:|---:|
| Fire Stick, four-player Driftwood | 1.2 | 0.7 | 41.2 / 38.9 | 39.7 / 42.4 |
| Fire Stick, four-player Glacier | 2.0–2.1 | 0.7 | 43.3 / 43.4 | 43.4 / 42.4 |
| Streamer, three-player Driftwood | 0.6 | 0.3–0.4 | 59.3 / 59.0 | 59.8 / 59.2 |
| Streamer, three-player Glacier | 1.3 | 0.3 | 58.5 / 58.2 | 58.0 / 58.3 |

The CPU saving repeated on both tracks and devices. Overall FPS showed no consistent improvement. In particular, Glacier's heavy GPU time on the Streamer rose from 16.31–16.44 ms to 16.69–16.80 ms. The Lite split-screen implementation retains the CPU saving.

### Earlier prototypes

In the initial four-player Glacier series at 540p with a 60 fps target, current Lite averaged 43.2 and 42.7 fps. Half density reached 44.2 and 43.5, and camera-local snow reached 44.7 and 43.5. Typical cell setup fell from 2.0–2.1 ms to 0.9 ms with half density and 0.7 ms with camera-local snow. On the Streamer at 1080p, camera-local snow reduced cell setup from 1.3 to 0.3 ms. Both implementations averaged about 59 fps there. The Glacier camera-local timings used the initial version with shared seed indices and independent camera travel. The combined Driftwood tests used disjoint seed ranges and independent cloud headings, before the correction to particle motion.

On four-player Driftwood at 540p, the initial camera-local rain and painted clouds together reduced Fire TV cell setup from 1.2 to 0.6 ms. The two controls averaged 41.5 and 42.4 fps. The two prototype races averaged 42.5 and 43.0 fps. On the Streamer, setup fell from 0.6–0.7 to 0.3 ms and both configurations averaged between 59.2 and 59.8 fps. These figures cover the combination. The separate cloudy-sky trials above isolate the sky change.

These 54 earlier races cover the initial weather and cloud prototypes. Both the camera-scrolling timings and coverage are labelled `camera-local` in the datasets. The revised version is labelled `nearby world-space`.

## Reproducing the review

The saved clips run offline in Chromium and WebKit. Each clip packs both renders of the same simulation tick into one video frame, so pausing or flickering preserves alignment. The live gallery can run the same race twice, with current Lite on the left and the candidate on the right. Both views start together and pause or step together. Use the View menu to switch to the draggable divider and flicker. The live gallery forces the existing Lite tier for comparison. The tested effects engage in split racing with at least two cameras. The live gallery keeps its original reference for comparison.

To reproduce the pre-rebase experiment, extract the archive and start with an isolated checkout of `aaf5a7d4`. Apply `review-base.patch` there to reconstruct the renderer sources used as the benchmark baseline. The archive includes the prototype shaders, their OpenGL/Vulkan packages, the renderer experiment and the live comparison page. Apply the extracted patch with `git apply weather-sky.patch`, rebuild the browser engine with the project's WebAssembly build and serve the normal game. Open `/gallery-performance.html?layout=parallel&arm=both&track=driftwood&players=4&lines=720`. The Android benchmark reads the experiment number from `debug.ttp.skyweather` at launch. The default is 0, nearby world-space weather is 32, painted clouds are 16, and both together are 48. The archive also contains the preceding camera-scrolling patch for reproducing the earlier measurements. The two new materials also compiled for Metal. The timing data come from the two Android TVs. Apple TV performance remains unmeasured. [Prototype source and review gallery](weather-sky-prototype.zip)
