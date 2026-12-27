# native/renderer/ — the Filament renderer

`runtime/ttp_display.h` drives it: per frame the shell calls
`ttp_display_frame(dt)` and C++ reads the live `Game` to build the renderer's
input in place. **Nothing about a car is ever serialized to JS and handed back.**

The platform-free half — camera rigs, fog profiles, the frame-input builder —
lives in `libttp-runtime` and is executed on every leg by `runtime_check` and
`frame_builder`. This directory needs the Filament SDK, so **no ctest compiles it**.

This file holds rules. What each one measured when it was decided is in
`docs/perf/androidtv-frame-map.md` (dated) or in a comment beside the code that
carries the value.

## What the renderer draws that a shell might expect to own

**Cell-anchored AND textless goes to the renderer; anything carrying type or
sticker chrome stays in the shell.** That is the steer bar and the cell dividers,
both pinned to a cell whose geometry is already C++. It keeps OUT the place/lap
ordinal, the name chip, the item slot, the FINISHED card and the reconnect QR.

**They take no unit from the shell.** The bar derives from its own cell and the
screen — a damped share of screen height, so a split shrinks it by the square root
of the share rather than proportionally. **Both terms are load-bearing:** drop the
screen term and the bar halves on a 4K panel (the devicePixelRatio trap); drop the
cell term and a split stops mattering. `BAR_SCALE` is the ONE knob. A shell porting
from a revision that called `ttp_display_ui_scale` deletes the call: a UI point
needs the panel's physical size and a viewing distance, and a TV has neither.

The dividers keep a canvas-relative weight, because their span is the canvas too.
The renderer's HUD block (`TTP_HUD_*` in `ttp_render.h`) is the only place the ink
and surface tokens are written down twice, held to `theme.css` by
`tests/design-tokens.test.js`. The surrounding cell chrome is shell-drawn in CSS
pixels and does **not** scale with the split — a known open question, not a rule.

## Framing: two grids, and only one is where the picture is

`ttp_grid_cell` tiles the RAW surface. `TtpRenderer::cellRect` fits that grid into
the `CELL_BASE_ASPECT`..`CELL_MAX_ASPECT` band **as one piece** and centres it, and
that is what the race cameras render into. Whatever the band trims is a bar — a
rendering decision, no part of the layout scoring.

**The band is a cell's rule and only a cell's.** An overview — lobby orbit,
gallery turntable, track preview, inspector cam — takes the surface ENTIRE, or the
window a shell gave it (`ttp_display_stage`, the TV lobbies': the projection keeps
the surface's aspect, the window is only where it is drawn), and says so with
`TTP_FRAME_OVERVIEW`. The renderer cannot infer it, since one cell
and one overview are both `viewCount` 1. Getting it wrong letterboxes the lobby
*and* aims its projection at a shape it is not drawn into.

**Anything placing chrome wants `cellRectTopLeft`**, so the shell's chips and the
renderer's steer bar cannot land on different grids. This bites in ordinary play,
because the 2-player layout is stacked and gets fitted.

**Three cells leave a free tile**, which a shell puts a panel on. The renderer fills it
(`ttp_display_spare_fill`), and only where the overlay is its own pass does a divider
reach through it: folded into the cells' passes a rule stops at their edge, so both TV
shells draw the two missing halves. A fix here has to drop those with it.

The **divider span** is the deliberate exception and stays the whole canvas, since
a rule stopping at the picture's edge would read as a gap. **Which** edges get one
is "cells on both sides", never "away from the border" — the grid is centred, so
testing against 0 draws a rule down the left of an ordinary 2-player pair.

> Every fixture and every ordinary TV is 16:9, the one surface where the fitted
> rect IS the surface. Framing bugs therefore hide from the whole suite unless a
> check drives several surface shapes. `frame_builder` does.

## The lens: a cell is a small screen, not a crop of a big one

The vertical fov is the rig's authored one in EVERY layout. The only thing a split
may do is **widen** the picture inside the band, which ONLY REVEALS more world at
the sides. That is why the floor is hard (narrower would HIDE world) and the cap is
only taste. **The fov never scales by a height fraction** — three such fractions
shipped and each made the lens depend on the window or the layout, invisibly at
one player on 16:9. `frame_builder` gates it.

**A HELD field's chase rig follows the PICTURE, not the sim.** `ttp_display_hold`
parks the bodies at the pose they were last drawn at; the hold is taken at the END
of the finish flourish, and the burst that follows resolves every car still
running, so a rig fed the live car sails off and leaves the parked body behind.
The results board fades up over that held frame, so the discrepancy is on screen.
`frame_builder`'s held-camera case is the gate.

## The deck is a ruled surface, and the car sits on it

Every point of the ASPHALT's cross-section is at `y == 0` in the frame, so at
each arclength the drivable deck is a straight LINE across and the whole surface
is that line swept: `P(s, lat) = frameAt(s).pos + frameAt(s).lat * lat`. A road
strip stands a drawn-only step and cross slope off that line
(`TrackBin::stepOf`, `slopeOf`), which `deckPoint` adds for a wheel on it
(`stripLift`); the sim's deck stays the ruled line. Across the
car there is nothing to fit; along it, where the deck twists, consecutive rulings
are SKEW, so NO rigid pose lands all four wheels. That residual is the WHEELS'
travel to absorb: the body takes the best-fit plane through the four contacts and
each wheel its own residual as a local-Y offset. A body fit that tries to absorb it
is the mistake.

- **The probe is an EVALUATION, not a search.** The sim hands its `(totalS, lat)`
  across in `TtpCarInput`, and `deckFoot` walks that seed to each wheel's foot by
  Gauss-Newton on the surface. Nothing picks a nearest triangle or ring, so
  nothing can HOP; a fit over `project()` probes was reverted for exactly that
  lean noise.
- **Nothing in the conform is damped.** A filter buys smoothness with lag, and
  lag on a hill drags the car behind its contract position. **If a filter ever
  looks necessary here again, the probe is what is wrong.** The one sprung
  term is the road strip's step under a wheel, which is no part of the smooth
  surface: the body takes it through a spring, the wheel at once.
- **`deckFoot`'s step clamp is not a tuning constant.** A lateral offset near a
  tight corner's own radius stalls the offset curve and an unclamped step
  "converges" onto another part of the circuit.

## Decals are shaded into the road, not laid over it

Flat on-deck decals are handed to `vroad.mat` as track-space rectangles and
painted by the road's own fragment shader, so a decal's fragment IS a road
fragment at the road's own depth: **no lift, no chord sag, no polygon offset, no
render order.** The road carries arclength in uv0, which is also why loops work.

**Five things cost a debugging round each:**

1. Filament flips V by default and uv0 here is not an image coordinate, so
   `flipUV : false` — or every decal lands by the far kerb.
2. **The deck mask is a per-vertex FLAG, not a threshold on v.** Thresholds failed
   both ways (excluding real road where the track narrows, or clipping decals to
   a middle band). The section is a CLOSED ring, so track space is written only on
   strips with both endpoints at ground level, or the underside takes every decal.
3. A `MaterialInstance` from `sceneInstance()` is scene-scoped, so a member holding
   one must be nulled in `releaseStatic()`.
4. Anything placed in track space must agree with **what the rasterizer
   computes from uv0** — the road's own ring polyline, the ring-plane blend,
   then the exact per-triangle interpolation, because uv0 kinks at every
   diagonal. Every cheaper approximation saw-tooths at ring-crossing rate;
   `project()`'s comment has the ladder, and the smooth surface `deckFoot`
   walks is one more rung of it (right for seating a body, wrong for placing
   paint — it cost the car shadow a visible shiver through every bend, back
   when it was a track-space layer; it is its own pass now, see below).
5. **A texture sample under NON-UNIFORM control flow must be `textureLod`,
   never `texture()`** — an implicit-derivative sample there is undefined
   behaviour, and the rule is the whole renderer's (the deck's layer taps, the
   ESM decode in `ttp_sunvis.inc`, vpresent's FXAA span taps). Every map involved
   is single-level, so LOD 0 is what an implicit sample would pick. On ANGLE's
   Metal backend the UB read as a car shadow intermittently rendering nothing,
   and any instrumented reshape of the shader moved it; when CPU inputs check out
   at the failing moment, suspect the sample.

**One box gates each loop.** `profBounds` and `paintBounds` are the union of
their entries' own reject windows, so they are exact: a fragment a box rejects
would have rejected each entry in turn. **Build it from the same bound the loop
tests** (`rect.zw`), or the box clips a stamp the loop would have drawn. The
paint list's box was the second one, and it was worth ~0.7 ms of a 4P 720 heavy
second on the Android box (the frame map, 2026-10-14) — a uniform-bounded loop
that early-outs per entry is not free on a GPU with few ALUs. **A per-chunk
gate on a deck TAP is not the same lever**: the deck on screen is the few
chunks under the cars, so disarming most of the lap moves nothing (the rubber
tap, 2026-09-04; the sun-vis tap, 2026-10-14, ~0.15 ms with 26 of 32 chunks
white). And `kFeatRoadShadow` prices three maps at once — it rebinds the
ground's and the structures' maps to 1x1 white — so read its arm as the
ground's tap first, not the deck's.

**Chevrons are SDFs**, so the pads move without an atlas. The apex must LEAD or
every chevron reads as a brake marking. A pad is **flat paint** — a radial
gradient reads as an emissive saucer. The static list is capped by
`kMaxStaticDeckDecals`, not the shader's per-chunk cap; the item boxes come first
in it, because a grab and a respawn rewrite entry i's alpha in place. **A static
at zero alpha keeps its entry but stays out of the frame's decal list**
(`uploadDeckDecals`), and a grab zeroes the box's
stamp at once rather than fading it: the stamp lies where the grabbing player's
camera drives next, and evaluated under it by every road fragment it covered a
1080 frame on every pickup on the Android box. Their grid is
**a margin plus a packed run**, never one chevron per cell; the **stroke is a world
width** while the layout stays normalised (the frame is anisotropic), and the
rectangle's box height is derived from that stroke.

**The asphalt patches (`ttp/wear.h`) and the boost pads are the deck's own PAINT,
not decals**: their own channel, written once per track onto the road chunks,
composited BEFORE the rubber tap while every decal composites after. A
**pad still stays clean**: the stamper never lays rubber under one
(`mSkidPadMasks`), so a marker the player drives at never reads as worn road,
while a repair takes rubber. Masking the TAP in `vroad` instead cost 1.8 ms of
the Streamer's 4P frame; keep it on the CPU. They carry
the decal layout and are painted by the same `paintStamp()`, so a pad cannot look
different for having changed sides.

**A chunk list that overflows its cap keeps the HEAD**, in both channels (one
`foldToChunk` folds and selects for each). Paint uses it as PRIORITY — pads first,
repairs after, so decoration falls off a dense chunk rather than a marker. The
decal list's order is COMPOSITING order — statics, then auras, then item blobs —
because a decal mix REPLACES what is under it; since order is also cap priority,
a full chunk drops the item blobs before the auras. The CAR shadows are not in the
list: they are their own pass (below), drawn after the deck, so an aura lands
UNDER its own car's shadow — accepted when the pass replaced the tap.

## The car contact shadow: one draw for every car, on the road's own surface

**Every car's contact shadow is part of ONE blended draw** (`vshadow.mat`,
`placeCarShadow`): the road's own triangles under each stamp's box in track
space, clipped to that box, with the fitted rounded rect sampled from a texture
locked to the car's frame. The car's frame is per-VERTEX data (its stamp
(u, v) and peak alpha, which the clip already computes), so one primitive and
one instance carry the whole field with no per-frame uniform write: on the
Android GL fallback each draw and each instance's UBO write is backend-thread
CPU (the frame map's shipped levers have what one draw bought). It replaced
a track-space R8 layer that was CPU-rasterized and uploaded every frame and tapped (with a B-spline under the
stamps) on every road fragment; the frame map (2026-10-14) has the whole
ladder. What the pass is built on, and why each piece is what it is:

- **One upload per vertex stream and one per index stream.** Position,
  atlas coordinates, peak alpha and light fit in one 32-byte vertex.
  The shared vertex cap fits in 16-bit indices. Each camera draws the
  contiguous range from the first to the last potentially visible stamp.
  The bounds come from the clipped corners. Keep the shadowed road rings
  pinned near across all views even when trimming a draw.
- **Dust shares the same camera tests.** A puff invisible to every camera
  stays in the simulation. The mesh contains only puffs that can contribute,
  in order, and each camera trims the ends of that batch. Dust wins the
  blend-order tie with contact shadows. `holdEffectPrimitive` keeps each
  buffer pair live outside the scene so returning to a ring slot reuses
  its hardware primitive. Drop those references before freeing the buffers.
- **The geometry IS the deck's own planes.** Per ring cell and per deck
  strip the box touches, the cell's two triangles are clipped in (t, lat) to
  the box and each clipped corner mapped through that triangle's affine map
  (`TrackBin::deckQuadAt` gives the corners), so the depth test is a tie
  that a bias must break. A ruled strip between ring lines was tried first:
  where the deck twists it sat behind the road's chord, a banked stretch
  lost its shadows and the ends flickered. **The clip is to the stamp's
  SUPPORT in (u, v)**, not to a track-space box: the baked field's non-zero
  texel box (`CarShadowStamp::support`) is affine over each road triangle,
  so clipping there is exact, and every fragment a box adds beyond it is
  paid for nothing — a yawed car's box is twice its quad, and that clip was
  about half the pass's cost on the box (the frame map, 2026-10-17).
- **The depth bias is a shrink toward the eye in the vertex shader, not a
  polygon offset.** Each vertex moves a fixed fraction of its distance along
  its own eye ray (`vshadow.mat`): the screen position is unchanged, the
  depth lands in front of the road's by that fraction at every grazing angle
  on every backend, and early depth culling stays on. The two polygon offsets
  both failed: one constant unit is under the rounding between the two
  triangulations of the same plane, so the shadow lost the depth test over
  most of its area (a stippled remnant on the web, "a complete mess" on
  another GPU), and a slope term grows past the car on a face seen at a
  grazing angle. A tyre in front still wins the depth test: the shrink is a
  millimetre at three units. Filament's depth is REVERSED: the material's
  default compare is already "nearer or equal", and a hand-set LE let every
  fragment pass over the cars. `TTP_DEBUG_SHADOW_SOLID` draws every stamp as
  an opaque black die-cut of its fitted rect, which is how placement, depth
  and seams are judged by eye on a TV.
- **The road's own cells cannot be the geometry.** The cross-section has no
  vertex column inside a lane, so the tightest cell under a car is half the
  road wide; drawn that way the pass cost +1.8 ms of a 4P 720 heavy second
  with a trivial shader, and +3.3 with the real one. On the GPU fragments are
  the whole cost of this pass, so the geometry must be the stamp's own area.
- **The shape is a texture, not arithmetic.** The rounded rect's ramp field
  (`carShadowStamp`, one 128-square tile per car MODEL in one R8 atlas,
  mip-mapped, kept for the run) is sampled at the (u, v) the CPU computes per
  vertex, since the stamp's coordinates are affine in world position. The
  tiles sit on power-of-two offsets and the chain stops at 8-texel tiles, so
  no level mixes two models and no tap at a support's edge reaches a
  neighbour. Evaluated per fragment the same
  shape was 1.5 ms. Locked to the car, nothing re-lands on a road grid frame to
  frame: no bands, no shiver, no filter to pay for. The baked field is the
  raster's ramp blurred by a texel (the reconstruction the layer's read
  carried; it also hides the distance field's creases along the corners'
  diagonals). A ramp twice as wide read as a weak shadow with a small core.
- **Lit per vertex, in display space,** from the deck's mean baked full
  light per ring (`mRingLight`, encoded like every light term) times the
  encoded ink, fogged and premultiplied per fragment like vblend. The blend
  lands in display space; a remap of the alpha to the linear mix's weight
  matched the layer on paper and read too weak on the TV, so the stamp's own
  alpha is the look.
- **Its vertex and index buffers are a ring of `mCellRing` pairs** (the
  streak ring's rule, `buildCarShadowDraws`). Written through one pair they
  were STAGED on the Vulkan box every frame: copies and a `VERTEX_INPUT`
  barrier ahead of every frame's first vertex kick, outside the GPU timer's
  interval (the frame map has what the ring bought). Any buffer written per
  frame belongs in a ring.

**THE SHAPE IS A ROUNDED RECT FITTED TO EACH MODEL'S OWN OUTLINE —
four corners for every car, by the user's eye** (`ttp/car_footprint.h`,
executed on every leg by the `carfootprint` ctest). The model's triangles are
projected top-down and rasterized on the CPU out of the same GLB bytes the
merged draw groups already decode — no parse, no GPU pass, no readback — and
the fit (fill across, fill along) is one pass over that coverage. The corner
radius is `CarShadowTuning`'s, one for every car: the fit's area-derived radius
reads wheel gaps as rounding and cut the wheels out of the shadow.
A fitted k-gon and an outline-mask arm were built and not chosen
(`CarShadowTuning`'s header says why).

**The AABB cannot do this job, which is the whole reason the footprint exists.**
All the roster cars are built to nearly the same bounding box and are
origin-centred, so a shape sized off the bounding box is the SAME shape for
every one of them. Only the outline inside the box differs.

**Two things about it are easy to get silently wrong, and both are pinned.**
The mask's v axis runs tail (0) to NOSE (1) and the kit models nose toward −Z
under the renderer's base `FLIP`, so the bake negates both axes; on a
left-right symmetric car the v sign is the only one that can show, and the
ctest pins it. And the outline must be captured while the asset is at its
PARSE POSE — `getWorldTransform` answers where the car IS, so a capture taken
mid-race measures a car hundreds of units from the mask's frame and rasterizes
to nothing at all. That is why the outline is captured and fitted once, at
load (`bakeCarFootprint`), which refuses a capture whose extent does not
straddle the origin rather than let it fail silently.

**The edge is a WIDE MEDIUM BAND cut in the SHADER over a wide field**; both
cliffs beside it are measured, and `CarShadowTuning` carries them. **The band
must stay non-empty** (`remapHi > remapLo`): a degenerate smoothstep is UB.

**Judge a shadow change on the TV, in a race, with each variant in its own
colour — never from stills.** A reconstruction filter the road-space layer
once carried read identical in frozen frames and pulsed bands in motion; the
pass was judged the same way (a colour per variant, `debug.ttp.features`
flipped live, and `TTP_DEBUG_SHADOW_SOLID`). **When a decal channel draws
nothing, suspect the TEXTURE CONTENT first**: stage tints cannot reach inside a
sample. A TRANSLUCENT bake into an R8 array layer once rendered ZERO coverage on
the PowerVR driver while logging success. A bake that renders nothing has to SAY
so.

**The stamp's box is laid from the plane the car SITS on**: a stamp that
changes shape through a flat bend is a placement bug — no pixel work needed.

## Colour: the scene is authored in display space

**No material encodes anything per fragment.** Every colour a scene material
reads is already what the panel shows — sRGB, pre-exposed — and the fragment
stage multiplies and mixes: a vertex colour (`packAlbedo` / `packShown`), a
texture's bytes (every colour texture is plain RGBA8, the kit atlas through
`DisplayTextureProvider`), a colour parameter (`encodeSrgb` at the setter,
`displayKitFactors` for what gltfio sets), a baked light term (`displayLight`
in `bakeVertexLight`, two per receiver vertex: ambient, and ambient plus sun,
mixed through the visibility tap in the fragment). The one shader-side encode
is the live-lit VERTEX stage's (`ttpMatteLightDisplay`), for what moves.
`TtpRendererImpl.h`'s header carries the argument, the exactness, and what is
only near exact; `vpresent` and `voverlay` sit past all of it and read bytes.

- **A new colour input states which it is.** An albedo (something a light term
  multiplies) encodes without the exposure; a colour shown as it is (an unlit
  material's vertex colour, the skybox, the fog) carries it. A light term is
  never clamped — the clip belongs on the product, in the 8-bit buffer.
- **A new colour texture is RGBA8, never SRGB8_A8**: the decode the sampler
  would do is exactly the step this removes.
- **An unlit material writes `baseColor`, never `emissive`**
  (`tests/material-rules.test.js`). Unlit passes `baseColor` through
  untouched; an `emissive` write makes matc compile Filament's `addEmissive`
  (an exposure mix and a multiply-add, highp) into every fragment of that
  material for nothing. The gate lists the exceptions with their reasons:
  `vglbfade`, whose alpha rides `baseColor` and whose colour must be
  premultiplied by it; the bakes (`vesm`, `vvis`, `vroadvis`), which run once
  per track; and `vpresent`, which is off on the box. None of the four was
  priced, so none was moved.
- **Display colour is `precision : medium`** in a scene material's
  `variables`: within 1/2048 of the value, under an eighth of an 8-bit step,
  and the F16 rate on the PowerVR box (on Metal SPIRV-Cross keeps the
  interface at float and only the fragment's own ops go half). Texture
  coordinates and world units stay high. `vshadow` is medium though blended;
  the other blended materials (`vglbfade`, `vblend`, `vcloud`, `vburst`,
  `vpoint`) keep their default precision.
- **A baked vertex's colour is the atlas's own bytes** (`ttp/kit_colors.h`),
  sampled the way the GPU samples them; the merged bake decodes them to
  multiply the light and encodes the product once.
- **A player's paint and skin are baked into their car's GLB bytes**
  (`ttp/car_paint.h`) before gltfio reads them: no shader term, no draw and no
  asset per colour. It finds the paint by atlas swatch, so a new car needs only
  the kit's swatches. Its three skins are drawn for it alone (`ttp/car_skins.h`),
  and a CPU car wears the bare one.
- **Blends, fog and the deck's compositing happen in gamma space**, as they
  did when the grade was per fragment; the frame map (2026-10-17) has the
  paused-frame comparison that priced the receivers' penumbra mix at the
  noise floor.

## The shader path, the views, and the rubber

**The shader path is the ONLY path — do not bring back overlay meshes.** Road and
decal are two chord approximations of one curve, so one always pokes through, and
ALL blended geometry draws after ALL opaque geometry (Filament's pass bits outrank
renderable priority), so a lifted sheet tints every tyre crossing its plane. A
shell without `vroad.filamat` draws a bare deck. **What is still a mesh:** the
hazard cones and wet-floor signs — they are not flat.

**`View::BlendMode::TRANSLUCENT` is a COMPOSITING mode, not a "keep the target"
switch.** It composites the view as premultiplied SRC_OVER, overriding the
material's own blending. Target preservation comes from `Renderer::ClearOptions`
(clear=false, discard=false), never from the blend mode.
> **AND IT IS PRICED IN WHOLE SURFACES.** Compositing a view renders it into a
> full-surface intermediate however few pixels it draws; the 2D cell overlay once
> paid more for that on a 4K Apple TV than the whole game world cost. A view LAST
> in its frame needs no compositing mode: Filament clears colour only for the
> first view into a target, so an OPAQUE view blends its own transparent
> materials onto what is there. Read a view's blend mode before pricing anything
> inside it — and price a pass at each panel size, since one priced at 1080 says
> nothing about 4K.

**A value a shader reads PER CELL rides the cell's view, never a material
parameter.** A MaterialInstance commits its parameters once a frame, so every
cell would draw with the last cell's value. A per-cell input is a per-view
material global (`View::setMaterialGlobal`: 0 the debug knobs, 1 rain's drift,
3 the folded overlay's cell), set on that cell's view before its `render()`;
what differs per cell in geometry is swapped between the `render()` calls.

**Skid marks are the same road-shader paint, accumulated — on the CPU.** Rubber
lands in a per-track R8 texture in track space (u = s / lap, v = lat) that `vroad`
samples with one tap. **Paint, then rubber, then decals** is the compositing
order, and it is a rule about what a thing IS: a repair is the deck's own
surface so ink lays over it (a boost pad is too, but keeps the ink off); a shadow, an aura or an oil film is laid ON the deck
so it composites over the ink. The oil slick stays a decal deliberately, at full
opacity so lines do not ghost through it.

- **The writer is a CPU rasterizer**: each committed segment's quad is filled
  top-left-rule into the layer's CPU truth (`InkLayer::pix`, additive, saturating) and the dirty rects upload
  on EVERY frame that commits a stamp, before `beginFrame`. A throttle lagged the
  trail's head behind the tyre and bought nothing (`renderSkids`).
- **A frame's stamps upload as about ONE box, and only the copy may be priced
  by it.** The boxes charge an upload per event, so the dirty rects merge
  (`kUploadEventTexels`) into a box round every car that stamped: many times
  the texels inked, and wider the further the field strings out along the lap.
  CPU work over the layer runs under the stamps' own rects from before the
  merge, as the near levels' filter does (`uploadSkidRects`); filtered over
  the box, it grew with the field's spread and changed no texel (the frame
  map, 2026-11-28).
- **The ribbon is anchored at the wheel's contact patch, with NO lead along the
  body axis.** Permanent additive ink cannot be drawn ahead and rewritten, so the
  head lags by up to `SKID_SEG_MIN`, under the tyre. A body-axis lead lands the
  mark beside the path whenever the body is yawed off its travel (drift, spin-out).
- **Ink is permanent until the race-restart wipe.** A decay pass was the layer's
  whole recurring GPU cost. **Do not add a per-frame fullscreen pass here without
  measuring on the weakest shell** — the deep mip levels are throttled for
  exactly that reason. The chain is needed (the deck ahead minifies an 8k-wide
  texture; `mMaxTextureDim` is a chosen ceiling, clamped down by the driver,
  never up); its throttle rides `mTime`, so its timestamp is cleared with the
  texture. **The NEAR levels (`kSkidNearLevels`) must follow level 0 on every
  stamping frame**: the tap picks a level by the viewer's distance, so a
  rival's trail ahead is drawn from them (`refreshSkidMips` has the two
  cadences).
  The tap samples the chain bilinear from the NEAREST mip, without
  anisotropy, on every platform, chosen by eye: trilinear + anisotropic read
  the same, and no box has measured a saving either way (`bindSkidLayer` has
  why, the frame map the readings).
- **Every deck tap reads a BARE `.xy` varying of its own**
  (`tests/material-rules.test.js` holds every material to it). A coordinate
  swizzled out of a varying's other components (`.xz`, `.zw`) counts as a
  DEPENDENT read on PowerVR (Imagination's texture-sampling rule), which the
  GPU cannot issue before the shader runs; so the rubber layer's uv and the
  vis map's uv are two varyings, not one packed vec4, and the deck's
  chunk-local arclength and lat ride the spare components instead.
- **The tap reads the uv RAW** (an upload has no per-backend flip; the suite
  audit `tests/render-target-uv.test.js` classifies the sampler), and the stamper
  keeps the texture's outer lat rows empty, which parks the kerbs' and
  underside's out-of-band v on zero ink.

**The rubber layer is not a render target, and must not become one.** An
ACCUMULATING attachment was device-broken in every arrangement on the A10X Apple
TV — below the API, identical command streams from the Metal backend, invisible
to GL and the simulator. Uploads are the path every other texture already proves
out. The bakes stay transient-RT and are fine: they repaint whole layers.

**On the Android GL backend the layer is a ring of two textures** (`InkLayer::ring`),
because that driver answers an upload into a texture a frame in flight samples
with a copy of the whole texture: each frame writes the slot the frame before
last drew (the frame skipper tolerates one frame in flight, so that one is the
oldest it lets through) and owes the write to the other slot. A ring of three
measured worse (every slot owes every upload), and so did issuing the uploads
after `beginFrame`'s fence check instead of before it (the check is a poll, not
a wait, and the uploads then sit between the check and cell 1's draws).
The same backend caps the layer at 4096 wide (the Vulkan driver's own cap),
decided in `TtpRenderer::init`. Any backend with one slot is unchanged.

**A slick's SPILL is a second ink layer, never a channel on the rubber.** A
biome's own slick (`Theme::slick`) leaves its colour on the tyres that roll
through it, left and right apart, spinning or not. Paint can only land in the stretch after a
slick, so `mSpill` covers just those windows, packed along x on the rubber's rows and s density
(`buildSpillLayer`), and a car carries it for a fixed DISTANCE, so a print can
never leave its window. It costs a few hundred texels of width per slick; a
second channel would have doubled the lap-wide layer. Both layers are one
`InkLayer` through one raster, upload and mip path. Its tap is the deck's one
DEPENDENT read (the uv is computed from the chunk's `spillWin`), accepted
because only the chunks overlapping a window take it, where one more varying
would cost every deck fragment on every track.

## The Android GL fallback: the backend THREAD is the frame

Every GL-only decision keys on `mAndroidGl` (`TtpRenderer::init`), never on the
backend alone — the web is a GL backend too. The box's PowerVR GL driver runs
the whole frame as one render kicked at the swap, so the frame is bound by the
CPU of Filament's backend thread: every draw costs driver CPU, a write into a
buffer or texture a queued frame still reads is a flush-and-wait where the same
write into an idle one is free, and the rubber layer's uploads cost per EVENT,
not per byte. The frame map's GL section has every reading and the ledger of
what was measured and not taken; the rules it left:

- **Every per-frame GPU write is ringed on this backend**: `mCellRing` is 3 on
  GL as on Vulkan (the cell Views and their UBOs, the streaks, the car-shadow
  pair, the flake-cull index buffer), and the rubber layer is the ring above.
- **Opaque renderables are grouped by material through their priority**
  (`applyGlPriorities`, after every merge rebuild): Filament sorts opaque draws
  by priority, then depth bucket, then material, and front-to-back order buys
  nothing on a hidden-surface-removal GPU while each program switch costs
  driver CPU. Blended renderables keep their priorities.
- **The engine is flushed around `beginFrame`**, so the backend starts the
  frame's uploads and instance writes before cell 1 is recorded.
- **The set pieces bake in tiles twice as coarse** (`mPieceTile`): fewer
  draws for vertices the GPU is not bound on here.
- **Filament's automatic instancing is OFF** (`TtpRenderer::init`): the merged
  groups are explicit, so the instancer only ever batched the gltfio pools, and
  a pass that batches anything creates, writes and destroys a per-pass
  instancing UBO and descriptor set, per cell, per frame — a waiting buffer
  create on this driver, worth far more than the handful of draws it saved
  (the frame map, 2026-10-29).
- **Material-instance uniform batching is the pin's call, per GPU**
  (`disable_material_instance_uniform_batching`, set by renderer string in
  the fork's `OpenGLContext.cpp`, whose comment has each driver's reason):
  off on the GE9215, on for the GE8300 Fire TV Stick. Never switch it for
  the whole backend in `engineBuilder`.

## The static scene and the build

**THE STATIC SCENE IS A FUNCTION OF ITS KEY, and a build whose key matches the
resident one rebuilds only the FIELD.** The key is the shim's
(`track|biome|showcase|backend`, `bakeKeyFor`) plus the inputs the renderer
latches such as shadows whose setters
drop it on a change (`dropStaticKey`). The track, its dressing, the sky and the
sun bake stay up across a join, a leave, a race launch and a restart; `rebuildField`
rebuilds the cars, and `resetRace` puts back what a race left on the static
scene (rubber, kicked cones, collected boxes, bursts).
`ttp_display_release` drops the field alone, so the static scene holds its GPU
memory until another track builds or the renderer goes.

- **Nothing static may depend on the ROSTER**, the casters least of all
  (`setVisibleLayers` 0x02: cars cast nothing). A static piece that varies with
  the field is silently kept stale — a scene lit by, or dressed for, the last
  field. Keep a thing by what it varies on.
- **Whatever `buildField` makes, `releaseField` frees — unless it is keyed, and
  then its key does.** What depends on the car COUNT (the monster rig and its
  ghost, the boost streaks) is kept for a field of the same size and freed by a
  build of another count. The monster pools vary on nothing else, so they
  outlive the static scene too: besides a new count, only new bytes for a
  monster GLB (`provideAsset`) or the destructor free them
  (`releaseMonsterPools`). The streaks wear the scene's boost colour, so
  `releaseScene` frees them (`releaseStreakPool`). Kept is not left up —
  `releaseField` takes it out of the scene, because frames draw between a
  release and the next build — and the build puts its per-race state back.
  Either way the monster chassis' duplicated instances and the pools'
  `mAssetMeshKey` entries go with their owner: a field resource left on a
  scene-scoped list piles up once per rebuild until the track changes.
  `loadInstancedProp` does not dirty the dressing merge (only `buildStatic`
  does), or every field rebuild would regroup the whole dressing.
- **What stands in the scene is in `fillObstacles`, or the lobby's cameras film
  from inside it.** They know scenery only as the voxels that function fills
  from the drawn triangles (`ttp/obstacles.h`; `LensPlan` in `ttp/camera.h` is
  the reader), so a new family of standing geometry joins its list. It is
  filled inside a `ttp_display_build` with no cells, never on a frame by
  design: it costs tens of milliseconds, which on a TV box would be a visible
  hitch. A race's build leaves it unfilled, because only the lobby's cameras
  read it; a frame fills it only if a lobby camera films a scene no lobby
  build has (`fillScenery`), so it must stay a pure function of the static
  scene, whatever frames have done to it since.
- **Split a build before optimising it**: `bakeShadowMap`, `buildStatic` and
  `buildField` each log their phases (`PhaseLog`).
- **A bake never `flushAndWait`s**: its GPU time belongs behind the thread that
  pumps frames and the relay. `bakeShadowMap`'s header has the ordering argument.
- **TIME A REBUILD, NOT A PROCESS'S FIRST BUILD.** That one pays pipeline creation
  and the kit's texture decode once; read a phase's split off a second build in
  the same process. A cache of parsed assets buys the warm rebuild's phase, never
  the cold build's — price it against that.
- **The one-time half is a warm-up problem.** Filament's Vulkan pipeline-cache
  prewarming needs an extension the reference box lacks, so the effect pools are
  drawn once before the race (`warmEffectPipelines`) and the compiled pipelines
  persist in the directory the Android shell names (`setProgramCacheDir`). So do
  the Android GL backend's linked programs (`persistGlPrograms`): one file per
  program, which a refusing driver just recompiles.
- **Car bodies ARE kept** (`mBodyPool`), and **parking restores nothing**: a
  parked body still wears the last frame's pose, so `takeAsset` hands one back at
  its snapshotted parse pose (`mBodyRest`). Anything added to a reuse path asks
  the same question: what would a fresh `createAsset` have guaranteed?

## The ground meets the road

`groundY` (the track's) is the plain under the deck's LOWEST point. A seeded
track lies near it except on its crossings' ramps and its hills
(`scripts/track-gen.mjs` localLift). The renderer's ground (`terrainY`,
`TtpRendererTrack.cpp`) rises toward the deck and rolls into hills away from
it. LOW road sits IN the land: the field stands `kVergeDrop` under the deck's
top beside it, and the VERGE BAND (below) lays the land up to the kerb's foot,
so only the kerb stands over the ground. Only RAISED road, a crossing or a
ramp from its first pillar, shows stilts (`kRaiseDrop`), the toy-track read.
Road on a hill stands on its berm, which is land (below), its top tucked
just under the kerb, so it too shows only the kerb. Dropping the berm under
the slab cures a sub-pixel sliver of slab side that crawls along a far crest
at 4P, but bares a dark slab edge under every far kerb on a hill; the user
kept the kerb-only look. It is renderer-only: the sim never reads it, and
pillars and the gantry still stand on `groundY` with their feet buried.

**A cup builds its own piers** (`theme.pier`, `buildStructures`): stone in
courses, painted concrete, timber. The sim's pillar is a 0.5 u column whatever
is drawn, so a make stays inside the margin the builder keeps a pillar from
any road (`RADIUS + MARGIN`), and nothing drawn reaches one. **The
deck's underside is lit as the deck in shade**, baked (`buildRoadMesh`): lit as
what it faces, it was a near-black slab over every road that passes under a
bridge.

THE GROUND IS TWO SURFACES IN ONE MESH: the 9 u grid, and the verge band laid
over it along the road (`buildVergeBand`, `TtpRenderer.h` has its numbers). The
drawn ground is the HIGHER of them, and so is every lookup (`groundSurfaceY`,
the camera's `GroundGrid::at`, the bake of the ground's sun map, which is
depth-tested for it). The grid cannot meet a road at the road's height: the
deck cap holds every triangle a deck touches under that deck's LOWEST section,
and its chords cannot rise within a cell of the kerb. The band is a strip of
rows out from the kerb's outer foot on rings a few units apart, fine enough
to do both:

- **The apron.** On low road the band stands just under the deck's top from
  under the kerb out a little past it, then eases down to the land; its
  first row, inside the kerb, stands a hair over the deck's top, so no
  sliver of the slab shows at the kerb's foot. Road climbing past
  `kVergeLow` over the plain rises out of it (fill 0 keeps the grid's
  ground, so a ramp keeps its stilts and what lies under it), and so does
  road on its own pillars however low (a hop over the beach shows every
  pier, not a sand wedge swallowing them); road the
  land itself stands beside keeps it however high it runs (a cut). Road is
  low by its middle as well as by its edge, so a banked bend's high side
  lies in the land too (read at that edge alone it stood on stilts it does
  not have, its slab side bare round the bend). The apron comes down to the
  land as a berm does, `kBermRun` a unit it falls and never in less than
  `kApronRun`: where the land lies well under the kerb (that high side, the
  beach's plain by the sea) a short run stood as a sheer bank. A short
  rise in the deck (a jump's lip, a crest hump) stands out of the land: the
  apron follows the deck's top less what it rises over the chord either side.
- **The land at the kerb.** Past the apron the band is the field as its OWN
  road raises it (another road's raised ground, a ramp's beside it, is the
  grid's), kept within `kBandOver` of the grid but for a form authored
  `near`: the band follows the road, not every swell the grid smoothed away,
  so the land the set pieces were placed and scored against stays put. It
  hands over to the grid at its end (light, normal and colour terms too) and
  dives under it there, from its own last standing corners, never up to the
  grid's height a row out: at a massif's foot that chord runs over the
  grid's concave foot as a pale sliver standing out of the slope. Where the grid cannot draw what stands at the usual
  end (a `near` flank the cap pulls down) it runs on to its last row, eased
  along the road. Inside a tight bend its rows stop short of the bend's
  centre (its reach), and the hand-over ends there too, never in the
  apron: ending past the reach, it leaves the last row at the flank's
  height over the grid, a step that reads as a fin up a hill inside the
  bend, notched ring by ring. Where a tall flank stands there over the grid
  (which lies in the trough the deck cap pulls round a bend's inside), the
  band eases down over a run scaled by that height, its rows spread out to
  the end and the end eased along the road: a short fixed dive with its
  rows piled at the reach cuts a trench and a straight crease down the
  flank. Not where a piece stands in the band there: its land stays, as at
  any other tight bend. Every band vertex is paid in every cell that sees it, so
  it ends at the first row past the apron from which on it would only copy
  the grid (`kBandFlat`): over most of a lap it is a strip a couple of units
  wide (`npm run budget:scene` prices it).
- **It yields**: inside a footprint (it comes down to the grid by
  `kHoldSlope` a unit as it nears one, so a piece's flat parts stand at their
  level; a `near` form's rise passes, below), at the sea and a pond, where another road at its
  height is nearer (that road's band takes the ground), and under another
  strand's deck it is capped like the grid. But for its FIRST ROW, under
  the kerb, which yields to water only: held over damp sand or inside a
  footprint at the kerb, the land beside low road on the beach and between
  a gantry's legs lay at the plain with the slab's dark side bare. No piece
  stands that near the deck (`spotIssue`'s MARGIN), so the face from the
  kerb down to the second row buries nothing.
- **IT WEARS THE GRID'S COLOUR** (`landAlbedo`): the albedo the grid's mesh
  interpolates under it (`gridAlbedoAt`), so wherever the two meet, cross or
  hand over they are one colour. A tint sampled at the band's own step was
  another colour than the grid's 9 u wash wherever it changed inside a
  cell, and every place the grid's chords came up through the band (a
  flank, the band's end) showed it as a sand wedge or a staircase. What is
  the band's own is its shape where it stands clear over the grid (the
  apron, a `near` flank): its normal, for its light only, from
  `kBandOwnLift` over the grid, none at a crossing nor where a footprint
  holds it down. Its steep faces keep the grid's colour too: browned by
  their own normal they stood out of the grid's wash as patches.
- **A BERM IS LAND** (`buildBermLand`). Raised road on no pillars stands on
  an embankment drawn in the ground's mesh after the band, in the ground's
  colour, canvas, light and sun map, and in every lookup (`GroundGrid`'s
  band). Each side runs from under the kerb down to the land drawn beside it
  on a smoothstep, a rounded shoulder and a toe lying into the land,
  `kBermRun` out a unit it falls, never past the builder's `flare` (kept off
  any other strand) nor past the band's reach on a bend's inside. A run
  that ends at height (a bridge on, another strand near) slopes on down
  along the road as its nose, short of any lower road: an abutment the deck
  runs on from. Where a lower road leaves no room for a nose, its own last
  ring comes down to the land instead: left at height, the run ended in the
  air as a white sheet with a hard edge under the bridge. A loft of its own, in the canvas's colour on a straight
  slope to the plain, stood out of a tinted field as a wedge, its end cut
  square. The keep-outs (`inBerm`, `bermY`, `bermEdge`) still read the
  builder's rings, which reach at least as far.

- **NO GROUND THROUGH A DECK, PROVABLY.** The cap is per grid vertex
  (`buildTerrainCap`): every triangle a deck section touches keeps its corners
  `kDeckClear` under that deck's TOP at its lower kerb edge. A linear triangle
  never rises above its corners, so no tuning of the lift can push the surface
  through a road, and a road under a bridge keeps its own clearance; the land
  may meet the slab inside its skirt, where the opaque deck hides it. Change
  the lift freely; never bypass the cap. Beside the road the lift is held
  under every OTHER strand nearby (a crossing's lower road, a hairpin's far
  leg), so no bank walls the road under a bridge. The band holds to the same
  rule its own way: under another strand's deck it is capped per vertex, and
  under its own it never reaches: its first row stops `kBandKerbIn` short of
  the kerb's inner face, and a ring is kept wherever the chord between two
  would leave the kerb by `kBandSag`.
  `tests/e2e/terrain-ground.spec.js` reads the cap and the stilts off the
  drawn ground.
- **The cap, not the lift, sets the GRID's stilt on a short crest.** A grid
  vertex sits under the LOWEST deck section crossing any triangle around it,
  two cells (up to 18 u) of road, so the grid alone stays at a hump's foot.
  The band is what meets the road; a finer grid would cost its step
  everywhere, the band only along the road.
- **NEVER BELOW `groundY`, but for a sunk sea.** The sun bake's flat caster
  proxy sits at the lowest ground: ground under it bakes fully shadowed, and
  the posts standing on the plain would hang. A valley is land left UNRAISED,
  not dug. The one exception is the sea a causeway crosses (below), and what
  stands in it is drawn down to its bed.
- **A PIECE STANDS WHERE THE LAND LIES.** A set piece's or landmark's
  clearing is levelled to the lowest natural ground under its footprint
  (`naturalFootY`) and only ever CUTS: it lowers what stands above that and
  fills nothing, since a piece on its own knoll reads as a plinth, which the
  art direction rejects. Two rules keep what lies FLAT on it (a pitch's
  lines, a path, a bed) out of the ground:
  - a footprint reaching into the verge's level band is a **verge hold**
    (`mVergeHolds`): the band's height carries across it, fading from its
    edge as from the road's, so a piece beside low road stands on the verge
    it meets rather than cutting a step under the deck;
  - every grid triangle a footprint touches is **capped** at its level
    (`capFootprint`), since the 9 u chords from a corner outside, up a bank,
    climb over the footprint's edge. Never a verge corner below the verge:
    a piece lower than the verge it sits by keeps a buried road-side edge,
    and the fix is its spot, not the road's step. A cap reaches a cell past
    the footprint, so a neighbour within it drops to that level (levels are
    settled to a fixed point before anything stands). A box longer than
    `kFloorHalf` a side is a row along the road (a telegraph line), mostly
    bare land, and is neither held nor capped.
- **A `clear` KEEPS THE SEEDED PASSES OFF** a capsule of verge (`inSetFoot`):
  an avenue's verge holds its own trees, never a random one between them.
- **A STREET'S PAVEMENT IS THE ROAD'S.** Neither the grid nor a piece can
  reach the kerb (the cap, spotIssue's margin), so a `street` landform turns
  the kerb along its stretch into a kerbstone's step and paving out to that
  margin (`kStreetKerbW`), and the band lays the village's land a hair under
  the paving's top from the kerb out under the cottages (`kStreetFlat`), a
  ring past either end, before easing down to the field. The street's pieces
  DRAPE on it (their footprints pass its height as a `near` rise does):
  levelled to the field instead, the row stood most of a unit under the
  paving, a wall of paving face and slab between the road and the houses.
- **A SHED'S FLOOR IS THE ROAD'S TOO.** Under a gallery's roof (a `shed`
  landform) the snow cup's plough bank gives way to the plain kerb's section
  as a concrete kerbstone and paving (`kShedKerbW`), out past the gallery's
  columns and to the foot of its back wall: snow lying under a roof read as a
  fault, and no piece can lay a floor at the kerb.
- **NOTHING FALLS UNDER A ROOF.** Snow, rain and dust stop at any roof a set
  piece puts over the road (a gallery, a tunnel, a hull): nothing is authored
  for it. The baked pieces' sky-facing faces are noted on a unit grid, and a
  road vertex with roof all round it lifts the particles' floor to that roof
  (`layAmbientRoofs`); a split's lite cells, which skip the floor's tap, thin
  their own cloud when their camera is under it (`cullAmbientCells`). A cable
  or a banner across the road is narrower than the test and shelters nothing.
- **A PART THAT DRAPES LIES ON THE LAND.** A set piece's node named `drape…`
  (a hose across a lawn, a post's pad) has each baked vertex lifted by the
  ground drawn under it over the placement's foot (`bakePlacements`), so a
  spine longer than any clearing follows the land instead of flattening it,
  and a small part on `SET_GROUND` (a sign, a rock, a rake on a slope) sits
  on the 9 u grid's chords rather than the curve they cut across. A model
  with one stands on the plain and levels nothing (`mSetDrapes`): its other
  parts are built from the plain up (a post sunk through whatever land it
  meets). Only the baked path drapes; a model the bake refuses stands flat.
  A `drape_wall` part (a canyon length) drapes as a wall: each vertex rides
  the lowest land along a few units of the wall's own length, and at most
  its own height over the lowest land between it and the placement's spot
  (the face's foot). A summit stays a summit over a short rise in the land,
  and a tail over a massif's flank sinks into it instead of standing on it
  as a needle.
- **A `drape_grade…` PART LIES ON THE GRADED LAND** (a railway's bed), and
  so does a `drapegrade…` path (its train): `gradeSurfaceY`, the drawn
  ground's highest across a bed's width averaged over a train's length round
  the point (`kGradeRun`: over less, the bed rolled in short waves and the
  train pitched over them), one
  smooth surface in world XZ. A line draped vertex by vertex kinks on every
  crease of the 9 u grid and rolls with every facet; on the graded land it
  takes a rise in a vertical curve, lengths cut from one line meet at one
  height, and what rides it pitches with the grade (`f=2`). The surface
  stands OVER the land on a side slope and in a dip, so the piece brings its
  own bank down to the ground (a skirt built under its foot,
  `drape_grade_turf` in the field's colour). It smooths what is there and
  cannot make a grade: route the line where the land is gentle.
- **A `drape_plane…` PART LIES ON ONE PLANE** (a floral clock's dial): the
  best fit to the ground under its vertices, raised to clear it everywhere
  (`appendBaked`), so a figure drawn on it keeps its shape on a slope; draped
  facet by facet over a crease a circle came out a bean. It stands off the
  land by what the land is not flat, so the part brings its own edge down
  into the turf and wants a spot on one even slope, off a crest.
- **A `drape_floor…` PART CLAIMS NO GROUND** (a gravel lane, the stones along
  it): it drapes like any other, but the piece's footprint is taken without it
  (`mSetBox`), so the verge band does not come down at it and it may run on to
  the kerb's foot; the gallery's clash shape leaves it out the same way
  (`glbTriangles` marks it `print`). Keep what stands (a van, a kiosk) clear
  of the kerb as before: the footprint is theirs. `drape_floor_turf` is one in
  the ground's own colour (the banks under Powder's piste).
- **A `floor…` PART IS A PRINT ON THE FLOOR** (a play mat): it joins
  `mStructures`, the static receiver, instead of the dressing merge, so the
  deck's baked shadow falls on it (`appendFloorPart`), and `spotIssue` lets a
  part that low (`FLOOR_PRINT`) pass under any deck and round any pillar.
- **Everything else grounds through `groundSurfaceY` / `footprintY`** — the
  grid as the mesh draws it — never `tb.groundY`.
- **A track's shapes are authored landforms** (`tracks.js` `land`, summed in
  `landforms`), never more noise: short wavelengths read as lumps tracing the
  road. The grid is laid over the track and every form's reach
  (`setupTerrain`), so a form reaching past the others moves every grid
  vertex round the lap, and with them the footing of every piece placed and
  scored against that ground: reshape a track's land inside the reach it
  already has. A set piece modelled standing on terrain carries it as `SET_GROUND`;
  the Blender builder reads the same numbers, so its parts stand on what the
  renderer lays, and the piece levels no clearing. Its mounds take the land
  under them as the HIGHEST of them or of the raised ground, so two pieces'
  slopes join without a trough and the road along a mountain's foot keeps the
  raised ground's verge (a part at the foot may be buried a little there); its fans
  (debris) add their rise on top. The formula lives three times —
  `landforms`, `set_prototypes.py set_ground()` and `tracks.js setGroundY` —
  and the e2e spec catches the C++ and the GLB disagreeing. Within a grid
  cell of a deck the cap holds the land lower than any of them, so a fan
  stops a cell short of the road: a part built on it there floats, and one
  sunk under the formula has its upper blocks read as feet by the spec. A
  fan narrower than about two grid cells cannot be drawn either: the 9 u
  chords cut through whatever lies on it (a chute's scar).
- **A BIG LANDFORM AT THE KERB is a ridge or ring with `near`**: its flank
  keeps full height to that many units past the kerb (reaching it over
  `kNearRamp`), where every other form clears the road's corridor. The band
  draws it at its own resolution from the verge out, so a massif tens of
  units high and as wide as the scene can rise straight off the kerb zone,
  and the slope rock (below) dresses its face, but on snow (below).
  Author it round the OUTSIDE of a bend or along a straight: on a bend's
  inside it walls the road ahead off.
  A set piece's mound withholds every other form under it, but JOINS a
  `near` one, the higher of the two (`landforms`): a mountainside runs on
  round a piece's slope. Keep it clear of that piece's parts, which stand on
  their own formula. Its rise also passes the band's hold by a piece that
  levels nothing (one that drapes, one on its own ground), never a clearing:
  a gallery stands IN the mountainside it is let into. A rock piece at the
  kerb either stands in front of the flank's ramp and tucks under the land
  past it, built over the plain against the ground drawn there (Avalanche's
  galleries, set_prototypes.py `cut_face`), or is a draped face (a canyon
  length) with `near` set past its BACK: the drape rides the drawn ground,
  so a flank rising under the face lifts it (a wall's drape keeps that from
  stretching it into needles, above, but a back over the ramp's foot still
  stands out of it as a slab); past it, the face stands whole and its back
  sinks into the land at the massif's foot (Gulch). A shoulder low
  enough to need no face may be its own face instead: a `near` of a couple
  of units brings its flank to the verge (Gulch's crest). `near`
  counts from EVERY strand: where a massif's flank reaches toward another
  strand it is cut a ramp's width into a cliff that far off that kerb, and a
  face whose back lies within that reach has no land to sink into, so its
  back stands bare as one flat plane. Give that strand its own face with the
  massif behind it, or end the face and the flank short of it. A massif
  cannot stand in the middle of a loop ringed by road: the cap holds the
  grid there, the band holds it off every footprint nearby and splits it
  between the strands around, so a loop's middle gets a piece's face, not
  land. Nor may a massif run on under a piece that levels a clearing: the
  clearing cuts it and `capFootprint` caps every grid triangle the
  footprint touches, which slices the flank off in a sheer face; end it in
  its own shoulder a grid cell and the clearing's fade short of the
  footprint. Avalanche's mountains round its last loop and Gulch's range
  along its descent are the worked examples.
- **ROCK WHERE THE LAND IS STEEP, decided per FACET.** `gateRock` decides
  each ground triangle, past the biome's slope (`groundRock`), and writes it
  into the vertex alpha exactly (0 rock, 1 not; a corner a rock facet shares
  is split in two), so `vground.mat`'s branch covers whole facets and the edge
  is the mesh's own, as crisp as the rock pieces' cut faces. An interpolated
  weight or a noise threshold blurs it into camouflage blobs: never go back to
  one. Structures and the flat sheet keep 1 and skip the branch; a berm is
  the ground's, and no berm climbs the `rise` a cliff needs.
  Every rock facet has corners of its own carrying its shade in their colour,
  baked from its normal: the shader's screen-derivative normal was most of
  what a bare rock pixel cost on the box.
  Only a CLIFF is rock where the biome asks a `rise` (the badlands): steep
  facets joined through their corners must climb that far between them, so
  a spoil heap, a dune's lee, a road's bank or one lone steep facet keeps its
  sand (banded rock on one paints a striped dome) while a massif's face is
  rock to its foot. The band's skirt (a face diving under the grid) is a
  short run on low land, so its sliver never pokes through the grid as a
  crawling dotted line of rock.
  SNOW HAS NO GROUND ROCK: a 9 u facet is too big to be a crag at any range.
  Alone it read as a painted stripe, in a small mass as a grey panel on the
  slope (Flurry's peaks), and a whole face of them as a stage flat. A snow
  massif is snow and wears its rock as geometry: crags draped on its crest
  (set_prototypes.py `crag`, Avalanche's crags), whole peaks draped on the
  land (`alp`, Glacier's range), the galleries' cut faces. Ribs down a face
  by the road hung into the top of the picture as loose shards, so what
  rises near the road stays low, and a skyline peak keeps its summit under
  the top of the chase camera's picture where it comes nearest in sight. Nor
  does the snow canvas band: laid by world XZ, its bands stood as pleats down
  a steep face. Strata stack on the square root of height over the plain, so a
  tall face shows a few thick bands, not a contour map, and their edges are
  filtered by the pixel's height span (no shimmer in a 4P cell). The beach
  has none either.
  No pass and no tap; the derivatives (the facet's shading normal) sit
  outside the branch because a derivative in a branch a quad splits is
  undefined.
- **A form's `tint` is the ground's colour, never a texture**: a multiplier
  per grid vertex (`landTint`), so at the 9 u step it is a broad wash (a
  piste); a `paint` is a tint with no shape. THE CANVAS UNDER IT IS
  CONTOURS (`groundPalette`, `paletteAt`, `canvasUv`): its bands stack by
  height over the plain, so they run round every hill along its contour
  lines, which is how a racer reads the land's rise and fall (the user's
  call: like a map's contours; laid by world XZ they ran down the fall
  line). The plain lies in the middle of band 0, the base colour, so the
  flat is one colour and the apron's small rise by the kerb barely moves
  it. Edged, the bands stood as terraces, so each eases into the next on a
  cosine. Every ground surface reads the canvas by its own height, the
  grid, the band and the berms alike, so a band runs on across them
  unbroken; a rock facet's corners carry world XZ instead, for the
  strata's lattice (`gateRock`). The canvas's mips are drawn, not
  filtered, with the swing thinning out from level 3 (`kMipSwing`), so
  where the bands crowd (a far or edge-on slope) they ease to their
  middle; the fade is in the mips because a biased or computed tap in
  vground.mat is no longer a plain varying read on the
  box. Snow is one white; the playroom's boards keep their edges. What
  must break crisply is a
  piece draped on the form: a glacier's ice as a tint read as a colour
  gradient (set_prototypes.py `glacier_tongue_build`). The band
  and the berms wear it as the grid lays it (above). On a convex slope the grid's chords run under the curve the
  parts were built on, so `buildTerrainGrid` lifts each vertex there by what a
  chord misses; a part floats only if that is bypassed.
- **The beach rolls inland only** (`beachMask`): its dunes stand inside the
  lap's loop, never on the beach between the road and the sea (a ring of
  dunes read as a wall and hid it).
- **THE SHELF: no land in the damp sand or the sea.** Both are FLAT sheets,
  so ground rising under them cuts them along its own facets (sand wedges in
  the water, the damp band ending on a triangle's edge). From the damp
  sand's visible inner edge out, the ground is the shelf, `kWaterLift` under
  the sheet, and every grid triangle touching it lies in it: the grid's land
  (paints too) starts a cell's diagonal inland of that edge (`mShelfReach`),
  the verge band's at the edge itself. It is measured as DRAWN, the true
  distance to the polylines `buildWater` lays (`shoreDist`, one set of
  spokes for both), never the polar radius: along a bay's flank that is many
  times the distance to the water, and a hill stood out over it. Every shore
  reaches the water through the damp sand (`buildWater`'s `WET`), darkening
  to the waterline and on under the shallows' feather, and a lagoon's
  shallows (no surf) come in clear over it; a spoke's rings never fold back
  over one another, or the sheet drew twice over itself as a hard line. The same
  drawn waterline is every keep-out's (`inSea`: scatter, props, clutter,
  `spotIssue`), and it is rounded over a few spokes, since a spit between
  two bays turns within one and drew as a spike.
- **The sea comes to the track.** A `shore` landform brings the curve in to a
  stretch of road (Riptide's surf beach): the track never moves to meet the
  sea, the sea moves to meet the track. It stops short of the road unless
  the shore carries a `w`, which lets the waterline in that far inside the
  road's reach, so the deck runs over the sea on a causeway (Riptide past
  its hop). There the sea also SINKS (`kSeaSink`, `seaSink`/`bedSink`): low
  road's slab bottoms out a few cm over the plain, so on a sea at its usual
  level it lies on the water. The sunk sea stands clear under the deck, the
  deck stands on timber bents the renderer adds wherever it clears the water
  (nothing collides with them), and its lagoon wears no surf. The shelf goes
  down with it, so the sheet's own feathered edge is the waterline there as
  on the open shore, and the beach comes back up to the plain inland of the
  shelf. Never let the sand's slope meet the water instead: the grid's
  chords set that edge, as angular wedges. The sea goes down along the shore
  over `kSinkFade` at least, or the grid and the sheet disagree on its level.
  A piece standing rigid within the shelf's reach of a sunk bay stands over
  sand that low. The curve is polar about the world origin, so a shore can only
  reach a stretch of road that is the outermost on its bearing; anchored
  anywhere else it lands far off.
- **A BEACH RISE is the one form that stands on that beach**: a ridge with
  both `near` and `w`. The road stands most of a unit over the plain, so a
  piece on the sea side of it is under the kerb from the seat. `landforms`
  keeps such a ridge out of the hills and `terrainField` lays it under its
  own mask (from the shelf's edge, or its `w` inside the waterline, full
  `kBeachRamp` further in) as a FILL: the sand comes up to it and it adds
  nothing where the land already stands that high (the raised ground beside
  a hop). ONLY THE VERGE BAND DRAWS IT (`fine`): its ramps are shorter than
  a grid cell, so the grid laid it as blocks on its own axes with the damp
  sand cut along them. That holds beside RAISED road too, where the band
  otherwise yields to the grid: a rise as high as a hop counts as land the
  road lies in (the apron's `cut`), and a lower one still stands there as
  sand against the berm. The band runs wide for it and hands over to the flat
  grid at its end, so a rise reaches as far as the band does. The piece on
  it must level nothing, or its clearing cuts back down to the rise's foot,
  and it DRAPES whole (`set_prototypes.py lie_on_land()`): no rise is flat,
  so a piece standing rigid at a typed `y` hangs over the sand's fall. The
  authoring side is in `tracks.js`'s landform header.
- **The road ahead stays visible**: a tree or prop that would cut the chase
  camera's sight line on a bend's inside is dropped (`blocksRoadAhead`); the
  raised verge would otherwise stand it over the camera.

## The sun: one static light rule, three receivers, three maps

**A static surface's light is vertex data, and its sun shadow is one tap into a
BAKED visibility map, or nothing.** Filament's shadows are off: it re-renders its
map per VIEW per frame, which a split screen pays per cell for geometry that
never moves. `bakeShadowMap` renders the casters' depth from the sun once per
static scene, filters it into an ESM, decodes that into the visibility maps, and
destroys it — nothing samples the ESM in a frame (`ttp_sunvis.inc` is included by
the bake materials alone). A lit material that MOVES (vlit) receives no shadow.

The receivers' light (custom0 the encoded ambient with the raw NoL in .w for
the bakes, custom1 the encoded ambient plus sun) is one CPU fill,
`bakeVertexLight`, the twin of `ttp_shade.inc`'s smooth terms. Their maps
differ by
parameterisation, and the reasons are the rule:

- **The GROUND** (vground.mat) taps a map on the LIGHT's own grid (vvis.mat
  renders it through the ESM's camera), which works only for a surface that is
  single-valued under a near-overhead sun. Depth-tested, so the verge band
  lying over the grid wins its texels.
- **The STRUCTURES** (also vground.mat, white albedo) share a SECOND
  light-space map, DEPTH-TESTED. One map cannot hold the ground and an occluder
  above it: drawing the occluder erases the very texels of its own cast shadow.
- **The DECK** (vroad.mat) taps a map in TRACK space (vroadvis.mat): a barrel roll
  sits directly over the deck it shadows and a loop has two arclengths at one
  `(x, z)`, so no light-space map can hold it.

**A car is not a receiver: it has ONE shade, eased.** The deck's visibility is
read back at bake time into a small grid (`RoadShade`), sampled under each car,
and dims its sun and a part of its sky in `vglbflat`/`vglb`. The sky's part is
what a player sees: the chase camera looks at the car's unlit side.

**A caller must own the sampling rate, IN BOTH AXES.** Light is smooth over metres
and survives a coarse mesh; a shadow's edge does not. The road's rings are fine
ALONG the track but its cross-section leaves most of a lane with no vertex, so
visibility could never be a vertex term there (`vroadvis.mat` has the
measurement). Any new receiver gets a map, not a per-vertex shadow.

**The maps are a function of the static key**, so the bake's reuse branch keeps
resident ones and an IMPORT is the one way they arrive without their scene: the
blob walk offers a key's blob before that key's static build, `importBlob` adopts
the key, and the bake consumes it. A resident static scene of any OTHER key is
released by the import first, because its receivers still sample the maps the
import replaces.

## Derived bytes: the blob rules

**A blob carries exactly what the runtime samples**: the three visibility maps and
the two numbers that address them (`shadowFromWorld`, the deck map's lat span).
Residency (`blobResident`) is those maps under `mBakedKey`. The walk, its
frame-beat write half and why a readback cannot be waited on inside a build are
`ttp_display.h`'s "derived bytes" section — that is the one home of that rule.

- **Stage, then finish.** `stageBlob` snapshots everything that is not a readback
  (header, key, matrix, the GL row-flip) and issues the reads;
  `collectStagedBlobs` finishes them on a frame beat. A finish that read the
  metadata late would pair one build's pixels with another's matrix.
- **A texture a staged read is still writing into may not be destroyed.**
  `replaceVisMaps` sends it to `mTexGraves`, drained once the read lands.
- **A read that never lands is LEAKED on purpose** at teardown: the driver may
  still hold a pointer into it and no tick is left to fire the callback.
- **A receiver fed by a readback and one fed by a tap disagree silently.** A
  dropped read once left the web deck lit but unshadowed for a whole session
  while the ground looked right. Prefer a tap.

**AN IMPORT OWNS ITS PIXELS.** A `PixelBufferDescriptor` over the caller's bytes
is a use-after-free that a `flushAndWait` does not cover: the shells free their
offer buffer when the ABI call returns, and a shell that reuses one address per
offer then has every layer uploading whichever blob was offered LAST — a shifted
copy of the wrong blob rather than nothing, which reads on screen as one thing
winning everywhere and not as a lifetime bug. Copy on the way in; a shell
promises only that the bytes are valid for the call.

## The per-frame budget

A steady-state race frame is one `ttp_display_frame(dt)`, one
`ttp_audio_frame(now)` and a packed cell-rects read. The rest of the HUD is a
low-rate poll: **nothing in the DOM is written per frame.** Anything tempted onto
the per-frame path needs to actually CHANGE per frame.

**THE DECK IS THE FRAME.** `ttp_display_debug_features` drops one group of
renderables at a time and `scripts/perf-features.mjs` reads the GPU timer around
each arm; run it before optimising anything, because the answer is lopsided:

- The **road** alone costs more than the rest of the scene together on the web.
  On the Android box after the display-space change the map is flatter: terrain
  (the fill the ground, hills, berms and structures cover, no member of it
  dominant) is the largest channel, then dressing, decals and cars within a
  millisecond of each other, and sky and effects in the noise (the frame map,
  2026-10-17 night).
- **Cars are a net NEGATIVE**: they occlude more deck than they cost to draw. On
  this scene, anything that keeps a road fragment from being shaded is worth more
  than anything that makes a car cheaper.
- Inside the road, the **decal channel** is the one worth watching.
- **The deck's cost is the one or two chunks under the cameras.** A per-chunk gate
  that disarmed most chunks moved nothing, which refutes the whole family of
  "gate the deck by region" — distance LOD, fog culling, a cheap far material.
  Spend on the near deck's shader or spend nothing. This holds on the Apple TV
  too, where the deck is the largest content item at 4P 4K.

**A weak mobile GPU adds a second term: `fixed + per-megapixel`.** On the PowerVR
box the fixed part is a large share of the budget on its own, and no render scale
reaches under it. Run an arm at a PINNED render scale at TWO resolutions, or the
halves cannot be told apart; measure the fixed half with the scale near the floor.
`ttp_display_gpu_ms` is REAL on that backend. `shells/androidtv/CLAUDE.md` carries
the method; the frame map carries the numbers.

**The fixed half is vertex ALU on the deck and the ground, and a vertex is
cheaper in the WORLD domain.** `vroad` and `vground` declare `vertexDomain :
world`, which skips the model matrix (a dynamic UBO load and a mat4 multiply per
vertex) — worth ~0.8 ms of a 4P 720 heavy second on the Android box, where the
same twin for the dressing sheets measured nothing (the frame map, 2026-10-14).
Two contracts keep it honest: every mesh those two materials draw is built in
world units on an IDENTITY transform, and `TtpRenderer::init` turns Filament's
camera-at-origin shift off (`d.view.camera_at_origin`), AFTER the first View is
created, because that is where Filament registers the property — set earlier it
is a silent no-op and every world-domain vertex lands offset by the camera. With
the shift off, user world and world coincide (`getUserWorldFromWorldMatrix()` is
the identity), which vground's vertex stage relies on.

**The fixed half is the scene being SUBMITTED, and it has no single hot spot** —
not the deck's vertex count, its draw count, the overlay pass or the present. Do
not go looking for the one thing again. **And it is per-vertex SHADING, not vertex
COUNT**: the lit kit copies cost where the unlit sheets with twice the vertices
cost nothing (`ttp_display_dress_keep` / `ttp_display_dress_sheets` split them).
So:

- **Make a vertex cheaper to shade.** Static unlit SHEETS fold the matte light into
  their vertex colours at build (`Mesh::bakeLight`, `bakedMatteLight`); the static
  kit copies do the same through their merged groups; the shadow RECEIVERS keep it
  in custom0 (above). What lights live is only what MOVES — the cars, the cone
  pool, the plane, the rockets. Lighting the kit material per vertex
  for those measured a null. The one visible difference of a vertex bake is a
  coarse smooth-normal cylinder lit between its vertices.
- **Triangle ORDER is a cost too.** A tiler re-shades a vertex per primitive batch,
  so `buildMesh` reorders every OPAQUE range and its far form for vertex reuse
  (`reorderForVertexReuse`), within the range. **Nothing may depend on triangle
  order inside an opaque range after build**; a blended mesh keeps its order,
  and so does a welded flat body's overlay tail (`FlatWeld::baseTris`).
- **A far-plane cut buys nothing**: the scenery is authored to end where the fog
  saturates (`RACE_FOG_FAR`). Chunking deck and terrain for cullability was
  built and reverted: the GPU it saved, the extra renderables spent on the frame
  thread.
- **The exception is a FAR FORM per cell** (`LodRange`, `chooseLods`): the 4P frame
  is two pictures, the clean seconds and a few a lap where every cell looks across
  the whole circuit. A listed renderable owns a second index range that strays at
  most `err` world units, drawn past the distance where `err` covers `kLodPx`
  pixels OF THAT CELL, counted as its share of a frame no taller than
  `kLodLines`, so a 4K panel swaps where a 1080 one does. **That is lite's
  rule. Full swaps at `kLodPxFull`, of what the haze lets through**: a far
  form is a different picture up close (a fir's snow tiers gone, a pole
  gone altogether, neither of which `err` counts), and at lite's gate whole
  groves changed form 60 to 100 u ahead of a racer. Full's far forms also
  keep every shade where it is (`farForm`'s `keepShades`): the simplifier
  counts how far a surface strays and nothing else, so it slid a fir's snow
  down its cone for free. `npm run see:pops` counts what swaps per frame;
  hold a change to the gate or the forms to it. Full's forms also keep a
  small closed shape whole (`kFarWhole`: a post, a rail, a ring), which the
  simplifier otherwise folds away for no error. In both tiers a shape the
  simplifier left nothing of (thinner than `kFarTol`: a cable, a frond, a
  flag) goes back in at a quarter of its triangles if it is longer than a
  small thing is at the swap; kept whole, those were a tenth to a fifth of
  lite's vertices, and left out, a lift stood with no cable. **No full-tier platform keeps lite's gate in a split, the
  Apple TV included**: lite's gate in a 540-line cell puts 15 to 55 pops a
  lap back against 1 to 3, so a full-tier platform short of frame pays in
  render scale instead.
  **The fog's far exit is the sky's alone** (`TTP_FOG_SKY`, `ttp_fog.inc`):
  the world fogs all the way out, or a roof 400 u off stands crisp before
  hazed hills. The deck's is a
  ribbon over same-coloured rings; a static unlit mesh opts in with
  `simplify`; the verge plants do not (it strips the grass blades).
  It runs at every cell count (the user's call). **A chunk a car shadow lies on
  stays NEAR in every cell** (`mShadowRings`, from `placeCarShadow`): the
  shadow pass is the fine rings' own planes, and under the far ribbon's
  chords (up to `kDeckLodTol` off them) it lost the depth test — no shadow
  under a car two chunks ahead, and none under the player's own with
  `LOD_ALL`. **Read a 4P lever on the heavy seconds (`perf-race --timeline`),
  never the run's median.**

Where four players land against the budget, and why 540 is the floor, is
`ttp/render_scale.h`'s.

**THE KIT'S COPIES ARE MERGED DRAWS** (TtpRenderer.h, "Merged draw groups").
The car field and the per-copy dressing are re-issued as one renderable per
distinct MESH with an explicit `InstanceBuffer` — automatic instancing cannot
batch them (depth-bucketed and winding-split). The rules that keep it honest:

- **The gltfio originals stay the source of truth.** Their entities remain; the
  groups MIRROR node world transforms per frame (`updateMergedTransforms`), so the
  wheel spin/steer/travel, the monster park, the ghost swap and `debugHideCars`
  are inherited, never re-implemented. The monster swap is PER CELL, so
  `renderCells` re-mirrors while one is on.
- **Geometry comes from the same GLB bytes the shell provided**, through
  `ttp/glb_mesh.h` (the `glbmesh` ctest executes it, and reads every kit model
  through it), and materials are SHARED from the originals'. A model the reader
  cannot fully decode keeps drawing as gltfio loaded it — the fallback is
  whole-model, never a partial merge. It decodes the kit's quantized attributes
  (KHR_mesh_quantization) the way gltfio's cgltf does, so the bake and the live
  draw read one vertex.
- **A merged group culls as ONE box.** Teardown order matters twice:
  `destroyCarSlot` kills the groups BEFORE the asset whose instances they share,
  and `releaseScene` destroys them while the source entities are still alive.
- **A STATIC dressing group is BAKED, not instanced** (`MergedGroup::baked`,
  `bakeMergedRun`): the copies expand into one world-space mesh whose vertex
  colour is texture × live baseColorFactor × matte light, drawn unlit. The texture
  half is sampled from the atlas per vertex when a model is first baked
  (`kitColors`, `ttp/kit_colors.h`; the atlas's bytes are `generated/kit_atlas.h`,
  gated by codegen-freshness) — the kit's atlas is flat swatches, so a vertex
  sample interpolates back to the picture. The FACTOR is read from the live instance,
  never the GLB, because the biome recolours untextured models through it.
- **An INSTANCED prim that is not flat is welded on bit-identical (position,
  normal, uv) first** (`weldPrimExact`): same attributes, same quats, same
  pixels, fewer vertices per instance. A baked run expands the prims as they
  came.
- The item-box fade twins stay unmerged: they hold PER-INSTANCE materials.
- **A FLAT-SHADED car body is drawn WELDED on `vglbflat.mat`**: at load an
  all-flat mesh is moved onto a `#flat` clone of its glTF material
  (`flat_material_glb`), the provider hands that vglbflat, and the merge (a
  group of one) draws it from shared corners. The two picture rules — the
  backend's provoking corner and the coplanar overlays — are
  `ttp/flat_weld.h`'s. Filament sets no provoking-vertex convention, so a pin
  that ever sets one breaks the rotation silently. A body that is not all-flat
  keeps vglb and its own vertices, so nothing smooth may be joined into a flat body:
  the jeep's spare is the kit's smooth-normalled wheel, and `scripts/toy_cars.py`
  exports it as a `spare` node of its own, which draws live-lit like a wheel.

**A track's SET PIECES ride the same path** (`buildSetPieces`, the track's
`set` list in `public/shared/tracks.js`): composed GLBs instanced like props,
so they bake with the same colour and light and get a far form. One
difference is in the grouping: a set piece bakes **per PLACEMENT, not per mesh**
(`bakePlacements`). A Blender piece exports a mesh per part and its placements
stand too far apart for a per-mesh run to join two, so the per-mesh merge drew
every part of every placement as its own renderable (a hundred-odd draws a
piece). Each placement's still parts become one mesh per `mPieceTile` tile,
split by whole part, so a big piece still culls and takes its far form a
corner at a time (never through a part, so a tile's far form needs no locked
border). **What hangs under an `anim_*` node is no static merge's**: the
motion pass bakes it (below), and until it does the part draws live-lit and
the live-dressing gate names it.
A `spin` subtree is mirrored per frame like the toy train's. Two more
things differ from the scatter, both deliberate. They CAST into the sun bake
(the baked run inherits the caster layer) — the bake is per track, so it costs
build time, never frame time. And everything seeded after them keeps out of
their oriented footprints (`mSetFeet`): they are authored, so they win their
ground. The scatters keep out of the berms the same way (`inBerm`): a
berm's slope under the kerb is no spot for a piece. **What the scatters stand reads the ground at its own foot**,
since the band's apron is a slope through the very strip they dress: a prop
under its model's own footprint, lying tilted on the slope if it is squat (a
bale on a bank) and standing plumb if tall, dropped, never sunk, where its
uphill edge would still bury a quarter of its height; a boulder at the
lowest point under it, dropped where the land climbs more than its own height
across it (half-sunk in a flank it read as a lump); a tree at the lowest
point under its trunk; each part of the clutter (a tuft, a pebble, a rod
of driftwood) under itself, not its spot's centre. **Clutter is sized by the
seat**: nothing under about half a unit shows over a kerb, so plants stand over
it, in runs with bare verge between (`clutterRuns`) rather than one by one,
and are drawn stem by stem (`tuft`): a low round shrub read as a painted stone.
Flowers are told apart by SHAPE, several modest heads to a plant (a spire, a
daisy, a poppy, a tulip), each track its own mix: one shape recoloured read as
one plant everywhere, and one bloom big enough to see as a giant's.
**Each scatter SPOT draws from its own seeded stream** (`spotSeed`): with one
stream for the pass, a spot a piece's foot skipped shifted the draws of every
spot after it, so moving one set piece re-rolled every tree further round the
lap and no placement could be judged before it was built
(`npm run place:landmarks`). A piece is authored where it stands. What a piece costs at draw time is its vertices in the cells
that see it, so a heavy one belongs where few cells look at once, and is
priced on the box's 4P heavy seconds like any other geometry. A composed
model whose node names point at two meshes is REFUSED by the merge and draws
live-lit with nothing to say so (the budget names it).

**A set piece's MOVING PART is a node named `anim_...`** (the grammar is
`ttp/set_motion.h`, the drawing `TtpRendererMotion.cpp`): baked unlit like
the static runs, light frozen at rest, and moved by one transform a frame that
is a closed form of the scene clock and the cars, so it has no state to reset.
**In full a placement's parts are ONE skinned draw**, that transform each
part's own bone, so a knot of penguins costs a draw and every penguin still
moves by itself; Filament culls a skinned draw on the box it is handed, so
that box holds every pose of what moves in place and, frame by frame, where
each traveller is now. Lite keeps a draw per part (its builds group a knot
into one part), because the skinned draw is a pipeline the box would compile
on first sight, mid-race; warm it there before lite takes it. Hence the verbs: spins about the part's own axis,
sways, bobs, hops, turns of a few tens of degrees, and paths whose hidden half
runs inside something opaque (or whose loop is closed in sight). **Cloth
(`flutter`: a flag, a pennant, a windsock) is the one part that bends**: the
motion pass cuts it across its fly and gives each cut a bone of the skin, so a
ripple runs down it; in lite, with no skin, it swings whole. A plate on a
`sway` read as a board on a hinge. A part inside
another rides on it: its pose composes onto the outer part's pose of the same
frame, so the outer one is built and moved first. A part that travels leaves the sun bake; one that
moves in place keeps its rest shadow. Every part takes a far form (in full, the placement's skin
takes one); one that travels, or rides a traveller, measures it to its reach round that traveller's
pivot THIS frame, since its rest box is wherever it was built. Measured to the whole loop's sweep,
a line round the map (Sidewinder's trains) was never culled and never far. So a traveller's skin
is only as tight as the placement: travellers spread round one loop belong in placements of their own.
A traveller is drawn only on its path, so where it is built is just its pivot: a flier is built on
the floor under its loop, or it would count in the piece's box, its sight points and the floating
check as a part standing in the air. The static merge leaves every `anim_`
slot alone, so a merge change (per-placement bakes) must too.

**New world content is priced on the host first, the box once per batch.**
`npm run budget:scene` counts what each cell submits over a whole lap (the
count is decided in this C++ before any backend sees it, so it transfers to
the box), in BOTH detail tiers (below), and fails a track whose worst frame
grows, a shipped track's lite 4P frame over the box's `ceiling` or its 4P draws
per cell over its `drawCeiling`, and any static dressing the merge left
live-lit (`ttp_display_debug_live_dressing` names it). The ceilings are device
facts, the most vertices and the most draws a track may have while 4P still
holds on the box: there each limits as much as the other, so both are gated
(the calibration is in `scripts/scene-budget.mjs`), and they move only on a
box reading. **FULL IS UNCAPPED** (the user's call): the world is
authored as rich as it should look, and what the box cannot carry is cut in
the lite tier (below), not from the world. Over the box's budget: cut it in
lite (a lite build, `lite: false`), move it off the vista (what every cell
sees down the straight), or merge it. Never a per-fragment term, a blended
material or a new material.
A biome PROP is capped per model in the lite tier (`tests/display-abi.test.js`):
it is stamped many times a lap. Over the cap, it gets a lite build: authored
in its builder (`lite_too`, an `own-<file>-lite` piece) or decimated
(`scripts/bake-lite.mjs`).

## The detail tier

**LITE is the same world with what a racer barely sees taken off the frame**,
so the weakest device (the Android TV box at 4P/540) holds while the web and
the Apple TV draw FULL and keep the headroom over it. The tier is decided in
C++ (`ttp/detail.h`, from the platform each shell names to
`ttp_display_detail`) and latched like the shadows: `setLite` drops the static
key, since most cuts are built in, and the static scene's key (`bakeKeyFor`)
names the tier, since the two tiers build different worlds. The shell asks for
the tier before it fetches a track's models, because the theme names the lite
ones by the tier in force. The landforms, the set pieces, the deck and
the cars are the world and lite leaves them whole unless their author says
otherwise (car far forms were rejected
on look; the deck is the surface the cars sit on). What it cuts, each beside
its code:

- **A model's lite build**: a model with a `<model>-lite.glb` beside it is
  drawn from that file (`ttp/theme.h` `lite_models`, from the generated
  `TTP_LITE_MODELS`), for set pieces, props and scenery alike, recoloured as
  the model it stands in for. A built piece gets one from its own builder
  (`lite_too` in `scripts/blender/set_prototypes.py`): the builder's general
  cuts for a `-lite` piece (`BOX_TIER`: coarser rings, no chamfer on a small
  block) and whatever the piece leaves out under `LITE`.
  `scripts/bake-lite.mjs model:ratio` decimates a static model that has no
  builder.
- **Full-only pieces and land**: a set entry or a `land` form authored
  `lite: false` is left out of the lite tier's list altogether (not a piece
  that brings its own ground, SET_GROUND, nor that ground, which the
  generator refuses).

- **The cup's ambient life** (`theme.life`: petals, motes): blended
  sprites are fill, and none has been priced on the box yet
  (`resolve_theme`).
- **The verge's second, deeper row of plants** (`buildClutter`): full walks
  the verge twice, the second time further out, on a stream of its own.

- **Coarser piece tiles** (`buildStatic`): the Android GL fallback's 16 u
  set-piece tiles. Nothing to see; a few draws a cell for a few thousand more
  vertices. The sheets' 96 u tile is every tier's (`kSheetTile`): it takes a
  fifth or more of full's 4P draws for more vertices (less of each sheet
  culled; most on a sparse circuit like Riptide), with no pixel of the static
  world changed (blended effects across a tile seam may stack in the other
  order).
- **A coarser sky dome** (16 rings, 24 spokes): never culled, so every cell
  paid all of the full one; the gradient between rings strays a few code values.
- **Octagonal ground-shadow discs**: the rim fades to nothing.
- **A lighter strip dust** (`kSandPuffs`, `renderSandSpray`): half the
  pool, the cars taking turns to raise first so a full pool starves none,
  and none from a car far from every camera. Full's pool and reach are the
  user's hand tuning: change lite's and leave them.
- **Rivals' boost wind in a split** (`renderCars`, `orientCellBillboards`):
  each cell draws only its own car's streaks, and a car no cell follows draws
  none. One cell keeps everyone's.
- **Unbanded ground rock** (`setRockParams`): `vground.mat`'s strata are off,
  so a rock facet is the plain `rockA`, still shaded by its own normal. The
  banding is the expensive part of a rock pixel on the box, and a canyon's
  walls are much of its frame.
- **The small-thing cut** (`CutRange`, `chooseCuts`): a run of scatter or
  props, or a chunk of clutter, leaves a cell's scene once what it holds covers
  under `kCutPx` pixels of THAT cell. Per cell like the far forms, so a 1P cell
  keeps what a 4P one drops. By scene membership: a layer bit is spoken for and
  a range of nothing is still a draw.

Tried and left out, each 1-3% of the vertices: far forms from 3 px (a near
tree's canopy swaps at 17 u, not 26) and the cut at 8 px, both pops a
frame-matched still shows; and no copse companions, or a thinner scatter or
clutter, which change the verge in 1P too, where the box has the headroom.

Priced at the box's 4P buffer on the heavy tracks, lite's worst frame has
fewer draws and vertices than full's (the cuts above); most of the rest
of the vertices are the road, the cars and the ground, which it does not touch. It
changes no sim, so `film:laps -- --detail lite` films the same race frame for
frame beside full, and `score:verge -- --detail lite` scores it. `perf:race --
--detail lite|full` prices either tier on any of the three shells; the
readout's `detail` is the tier the display was handed, read in C++. Each TV app
SHIPS only its own tier's models (its `stage-assets.sh`), so pricing the other
tier there takes a build staged with `TTP_STAGE_TIERS=all`.

**What a draw cut buys is a fact about the device.** On a fill-bound frame (the
Android box) it steadies the tail and leaves the median; on a submission-bound one
(the Apple TV) it moves the median. Price it per platform.

**Measured dead — do not rebuild:**

- **Per-cell quarter-size targets.** A pass costs its ATTACHMENT, so a cell drawn
  into a quarter target is cheaper — but the full-surface composite that puts the
  four back costs more than all of it saves (`--aa 1` is that shape). **Price a
  pass by running it, never by fitting a per-pass term** over a resolution sweep;
  the overlay pass is the counter-example.
- **An sRGB surface in place of a per-fragment encode**: pixel-correct on all
  three platforms, a null on the Android box, a win only on the Apple TV — and
  the hunt rule is "improves the weakest device". A two-drawable CAMetalLayer
  dropped frames at 4P 4K. Moot now that no fragment encodes (above), kept
  because the swap-chain reading itself still holds.
- **The sky is a dome at the eye, not a skybox.** Filament's Skybox samples a
cubemap on every sky pixel through its own material, ~0.6 ms of a 4P 720 heavy
second on the Android box; `vsky.mat` over `mSkyDome` writes a varying. The dome
is centred on each cell's camera and scaled to that view's far plane in
renderCells, which is the only placement that can never be clipped (the
world-origin dome's hole; `TtpRenderer.h`, mSkyDome). It is not a caster and not
fogged, and it is not on the `kFeatSky` arm, which is the sky's CONTENT.
Being opaque, it hides whatever is behind it, so the sky SPRITES (clouds,
balloon) are fitted inside the dome (`SKY_DOME_SHARE`), never just inside the
far plane: between the two a cloud is hidden whole and pops in as the car
drives toward it.

**A cheaper antialias.** `ttp_display_antialias` is a switch whose saving is the
  offscreen scene BUFFER, not the FXAA filter, so a shorter span or a 3-tap filter
  chases the small half. **Android TV turns it off**, the Apple TV runs MSAA
  cells (mode 2, below) and the web keeps FXAA. What vpresent's custom shader
  buys is the pass count.
- **MSAA on a tiler: a 4x swap chain for one view, our own per-cell targets for
  a split.** Mode 2's split (`CellTarget`) gives each cell a 4-sample target over
  single-sample textures and copies them on in the one present pass. A 4x MSAA
  SWAP CHAIN (`mMsaaSwapChain`) saves that copy and is a quarter cheaper, but
  only a frame of ONE pass may take it: a memoryless attachment cannot be
  loaded, so each later pass resolves undefined samples over the partial tiles
  of the ones before. Rejected on the A10X: View MSAA (`setMultiSampleAntiAliasingOptions`) adds
  an intermediate plus a blit onto the swap chain PER VIEW, several times the
  cost of the whole mode-2 path. The mode's own measurements sit beside the switch
  (ttp_display.h).
- **Approximating a transcendental** over a full-screen surface: a fitted
  replacement for the sRGB `pow` measured no faster — which is why the encode
  left the fragment stage altogether (above) rather than getting cheaper.

**A puff sprite is its SUPPORT HULL, not a rectangle** (`puffPoly`): vcloud.mat's
alpha is exactly zero past its discs grown by the soft edge, and blended sprites
are the one fill channel on the Fire TV Stick, so their geometry is trimmed
before anything in their shader. Near-identical, not identical (the frame map,
2026-10-29, has the pixel delta). The sky-band fit measures the hull's own
vertices, since the fog is per vertex; `tests/shader-cpp-constants.test.js`
holds the C++ disc table to the shader's.

**THE FOG IS OURS, PER VERTEX** (`ttp_fog.inc`), and the view's fog is off.
Filament's costs a SHADER VARIANT (a cubemap sampler and a pow behind branches this
scene never takes), which its own `linearFog` does not fix; per fragment ours was
still several times the per-vertex cost. **So every material filters the fog
variant out**, along with every other variant no draw asks for (`variantFilter`,
held by `tests/material-rules.test.js`). **A draw that asks for a filtered variant
ABORTS inside Filament, it does not fall back**: `vcolor` keeps `skinning` for
the set pieces' movers, and a second skinned material lifts its own filter first.
Filament's built-in interpolants (`vertex_worldPosition`, `vertex_worldNormal`,
`vertex_position`) reach no unlit fragment here only because matc's default
optimizer strips their reads, which is why the GL blobs are never compiled `-Os`
(`build-materials.sh`, the frame map 2026-11-04).
**A per-vertex term needs vertices**:
anything large, flat and fogged carries enough to interpolate between (the ground
sheet's STEP). On `vroad` and `vground` even the fragment's mix is
folded away (`ttp_fog.inc`, `ttpFogTerm`, has the algebra): `(1 - a)`
multiplies into the light halves per vertex and `F a` rides spare varying
components. Each vertex passes the encoded ambient term and the difference
between full light and ambient. The fragment scales that difference by the
visibility sample, then adds fog to the lit colour. On `vcolor` that add happens in
the vertex stage too. `vcloud` and `vpoint` can also interpolate the fogged
colour directly because each sprite has a single tint.

**A dynamically-indexed uniform ARRAY costs whether or not the loop runs, and it
costs by DECLARED SIZE** (`vroad.mat` has the readings). That is why the car
shadows left the list for their own pass, which declares no array, and why
widening the profile arrays to take far cars was a loss. Those readings were
taken on a longer fragment: after the display-space change, compiling the
deck's loops and arrays out altogether read null at 4P/720 (the frame map,
2026-10-17 night), so measure before spending on this rule again. **Raising a cap is
measurable in the frame**; `tests/road-decal-caps.test.js` holds the material's
array sizes and each loop's clamp to the C++ constants.

**MOVE THE SMOOTH HALF OF THE SHADING TO THE VERTEX STAGE**, the trade the fog
made: light is smooth over metres, COLOUR is the detailed half.
`ttpMatteAmbient` / `ttpMatteSunTerm` are the split (`ttp_shade.inc`), and where
both are frame-invariant they are baked (above), so the per-frame vertex stage is
left with a move and the mesh emits no tangents.

`public/display/render/Display.js` is the browser's whole edge of this; for
measuring frame cost see `public/display/CLAUDE.md`.
