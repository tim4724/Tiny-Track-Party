# scripts/ — the bakes

Render gameplay captures with the shipping renderer and commit the pixels.
Use the shipping AudioWorklet for cues and project schematics with the game wasm.

Pit Pass uses illustrated art for the launcher, banners and menus. The brand
bake combines Blender car portraits with a painted snow course. The menu
bake stages the toy kit on miniature platforms and exports the shared
wordmark. See [the artwork workflow](ui-pass/README.md) for the sources and
commands. The offline design studies stay separate from the live game.

## Driving a browser: use `lib/capture.mjs`

Anything here that drives a page goes through the seam — a bake, and equally a
measurement tool like `lobby-fit-check.mjs` — and does not stand up its own
server or launch its own Chromium. Two traps live in that plumbing and both are
**invisible when you get them wrong**: the pictures come out looking entirely
plausible, and the measurements come out looking clean.

**The automation trap.** `Stage.js` changes two things when `navigator.webdriver`
is set: it caps the render scale at 0.25, and it skips the sun's shadow bake.
Correct for the E2E suite, which asserts DOM and engine state and never pixels.
Ruinous for a capture. `?dpr=` lifts the render scale; **the shadow skip has no
URL knob**, so the only way back is a page that believes it is an ordinary tab.
`launchBrowser()` does both by default. A caller that genuinely wants the
automation path — a DOM measurement like `lobby-fit-check.mjs`, which never
reads a pixel — passes `realUser: false` and says why. The benches are not that
caller: they keep their own browser and spoof webdriver false themselves,
because the automation path would measure a different renderer.

**The port trap.** This tree is worked in many worktrees at once, so a literal
port number is not a race, it is a standing collision: the capture connects to
another worktree's dev server and photographs a different branch — or measures
it. `serveApp()` allocates, and stands the server up for you. Never write a port
literal here, and never make the caller start a server by hand: a script that
does dies in an unhandled rejection when one isn't there.

The seam also owns `waitForScene` (wait, never sleep — a cold Filament shader
compile behind a `setTimeout` yields half-loaded scenes and nobody notices for a
week), `hideChrome` (the page's chrome only — the steer bar is drawn by C++, so
CSS cannot hide the race HUD; `?hud=0` is the switch that can), and `encode` (Chromium has the JPEG and WebP
encoders; Node does not, and this repo does not need an image dependency for a
dev-only tool).

## The trailers

`trailer/` films the welcome board's trailer, gameplay only. `film/` makes the
cinema trailer: one race filmed with free cameras, a Blender living room, its own
sound and grade. [Its README](film/README.md) has the order of the steps, and why
the race only exists on the engine it was filmed on. `kart-film/` makes the
kart racer trailer and the edit studio it was cut in. It is a copy that runs from
`scratch/`, not in place: [its README](kart-film/README.md).

## Measuring pop-in: `npm run see:pops`

`pop-see.mjs` drives the pixel lap's stepped race and draws each sample twice
from one camera: with the far-form choices of the sample before held, then
free. What differs is what swapped on that frame, with no camera motion in it.
It also draws samples with no far forms, unculled, and with the fog carried
past its cutoff, so a box that loses what it draws and world standing out past
the fog are counted too. **The cars and the effects are out of every probe
frame**: a second draw of one moment does not repeat their shadows and rubber,
which reads as a culling fault that is not there. Run it before and after any
change to a draw range, a far form or a cull box. It is a one-player probe
(the forms' choice is latched per frame, not per cell): `--lines 540` is a
four-way split's cell on a 1080 panel.

## Naming and homes

`bake:*` renders and commits. `shots:*` photographs a platform for the screens
gallery. `gen:*` derives text. Outputs land under `public/assets/<family>/`, and
`artwork/` is for things a human takes away rather than things the game ships.

## The kit's one GLB layout

Every model under `public/assets/toycar/` stores its normals as normalized i8
and its uvs as normalized u16 (KHR_mesh_quantization), positions float: those
two need no dequantizing transform, so the node tree every reader walks (the
car rig, the movers, `glbTriangles`) stays as built. A bake gets it by writing
through `lib/glb-compose.mjs`'s `encodeGlb`; a model written any other way (the
cars' Blender export) goes through `quantize-glbs.mjs`, and
`tests/kit-glb-layout.test.js` fails on one that skipped it. The `glbmesh` ctest
reads every kit model through the renderer's reader, because one it refused
would draw unmerged and live-lit with nothing on the glass to say so.

## What guards each output

Nothing here diffs pixels, on purpose: a pixel gate over a Filament scene under
software GL is a flake factory that says less than it appears to. The gates are
**coverage, size and freshness** instead, and every baked family has one —
`codegen-freshness` for the derived text, `bake-cues` for the cue bytes,
`shots-manifest` for the screens, `pit-pass-tv` for the TVs' PNG twins,
`artwork-manifest` for the brand stills.
Judging the pictures is what the galleries are for.

Adding a bake means adding it to whichever manifest its family already has. A
bake with no manifest entry is a bake nobody is looking at, which is how a top
shelf sat as a paper drawing and a carousel shipped at half the resolution it
needed.
