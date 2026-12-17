# Apple TV 4K • Full-detail geometry trimming

17 December 2026

**Keep trimming in Lite only.** At native 4K, four players achieved
60 FPS with both settings on all four tracks. The renderer submitted
48,001 frames in the 16 measured windows with zero missed refreshes.
Heavy GPU time averaged 13.93 ms either way. Trimming increased renderer
CPU time in all eight pairs, by 0.15 ms per frame on average. Camera setup
accounted for 0.10 ms of that increase. The extra block arrays reserved
60–125 KiB per track, excluding vector headers and allocator overhead.

## Native 3840×2160 results

Each entry compares trimming off → on, two races per setting on each
track. CPU and heavy GPU times are milliseconds per frame. Misses are
totals across both runs. The CPU and GPU can overlap, so their times
should be read independently.

| Players and track | FPS | Missed vsyncs | CPU (ms) | Heavy GPU (ms) |
|---|---:|---:|---:|---:|
| 1P Avalanche | 59.83 → 59.81 | 17 → 19 | 3.65 → 3.63 | 10.88 → 10.86 |
| 2P Tidepool | 59.94 → 59.91 | 4 → 6 | 2.50 → 2.50 | 9.48 → 9.46 |
| 3P Flurry | 59.99 → 60.00 | 1 → 0 | 2.53 → 2.65 | 11.62 → 11.59 |
| 4P Avalanche | 60.00 → 60.00 | 0 → 0 | 1.76 → 2.01 | 14.15 → 14.12 |
| 4P Driftwood | 60.00 → 60.00 | 0 → 0 | 1.88 → 2.00 | 14.12 → 14.07 |
| 4P Pretzel | 60.00 → 60.00 | 0 → 0 | 1.45 → 1.58 | 13.36 → 13.39 |
| 4P Ribbon | 60.00 → 60.00 | 0 → 0 | 1.72 → 1.81 | 14.10 → 14.13 |
| 4P combined | 60.00 → 60.00 | 0 → 0 | 1.70 → 1.85 | 13.93 → 13.93 |

## Above-4K stress test

To check whether the 60 FPS cap hid a gain, four more four-player Ribbon
races used a 4608×2592 render buffer (1.2× per axis) for roughly 45 seconds
each. This was a benchmark override only. Combined FPS was **56.82 → 56.63**.
Trimming trailed by 0.16 and 0.20 FPS in the two pairs. The median GPU p95
improved from 17.13 to 16.73 ms, but heavy GPU time went from 15.33 to
15.39 ms. The two pairs show no clear throughput gain.

## Method

The physical **Apple TV 4K (AppleTV6,2, A10X)** ran tvOS 26.6.1 and
reported the Metal backend, a 3840×2160 drawable and a 60 Hz frame
budget. The timings come from the game on that device. CoreDevice did
not expose panel state. FPS counts frames submitted by the renderer,
so it excludes frames Filament declined but cannot verify panel scanout.

An isolated, development-signed Release build used the renderer from
`49559983` plus the Lite range changes (source stamp `292ddbf9884a`),
Filament `096c3411a81e`, Full assets, Full distance thresholds and 4× MSAA.
Both cases shared one binary. The control used the normal Full path.
The trial allowed `buildBlockBounds` and the `trimToView` check in
`buildMesh` to run for Full too. The trial logged nonzero block storage
on every run and the control logged zero. No model or shader changed.

The offline `bench` scenario ran a full grid on autopilot. The harness
passed seed 1 through to `startDemoRace`, pinned the drawable scale
at 1 for native runs and hid the performance overlay. Two short
Driftwood launches warmed the install, one per setting. Each measured
race was a fresh launch. Recording started after the first usable GPU
readout and at least six more seconds. Each comparison ran twice with
the order reversed. Windows target 50 seconds at one and four players,
35 at two and three, ending on a complete readout.

[Per-race data](apple-tv-full-trimming.csv) lists runs in chronological
order. `trim=1` enables trimming. Renderer CPU is the mean of the
`total` profile time on submitted frames. It includes camera setup
and excludes simulation and UI. The harness counted ticks, submitted
frames and elapsed display-link time directly. Missed vsyncs are the
difference between expected and submitted frames. The GPU columns
summarize the engine's one-second readouts of its rolling 120-tick
window. Heavy GPU time averages the highest 30% of GPU medians per
run. FPS divides total submitted frames by total elapsed time. The timing
columns average the runs equally. Small GPU differences
can reflect clock changes on a paced GPU.

## Geometry check

The same optimization did cut geometry in the shared renderer. A separate
Chromium/Metal check on the Mac at 3840×2160, Full, four players and
all features enabled counted 46,515,405 → 40,087,248 submitted indices
times instances (−13.8%) across the four tracks. Both cases issued 22,138
indexed draws. These are WebGL counts. All timing results above are from
the physical Apple TV.

For each of the seven track and player combinations in the native table,
18 fixed-step views compared the road, terrain and dressing with sun and
fog (mask `0x981c`). The 126 paired RGBA images matched exactly. An
additional Glacier check outside the timing set showed a small difference
in one view. Repeating the same setting also produced differences there,
so that view was inconclusive. The image check excludes cars and effects
and does not verify physical panel output.
