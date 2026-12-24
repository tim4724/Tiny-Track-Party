# native/libttp-runtime/ — the decision layers

Platform-free C++: no DOM, no sockets, no timers, no graphics API. Everything here
is executed on every leg by ctest, which is why rules that must not drift silently
live here rather than in a shell.

Every layer has the same shape: **pure functions of plain data returning plain
data or an ordered effect list.** The shell performs and decides nothing.

Beyond the layers below, this directory also holds the camera rigs, the frame
builder and the framing/grid maths (`camera`, `frame_builder`, `framing`) plus the
roster reader. **The rules governing those live in `native/renderer/CLAUDE.md`** —
the overview flag, the aspect band, and the lens invariance rule that no split may
change the authored fov. Read it before touching the frame builder; they are the
rules most easily broken from here, and the ones a fixture is least likely to
catch.

`render_scale` is here for a different reason: it decides how big the drawing
buffer should be from the frames the panel got late, and every platform meets
the same spread of devices. It is TWO files — `render_scale.h`, the pure rule,
and `render_scale_controller.{h,cc}`, the state around it: the late presents
per judged second drained off the readout's monitor, the running fastest
present, the rung each player count left off at and the rungs it lost this
session (both in buffer lines), and the scene and rung clocks. A shell names
its BAND and its panel period and performs the answer; it holds nothing else,
because three shells that held that state by hand had already drifted from each
other.

## The UI model

`ttp/ui_model.{h,cc}` behind `runtime/ttp_ui.h` owns the decisions behind the 2D
screens — the seat grid, readiness, the race HUD values, the standings and results
boards, the pause and finish predicates, and the screen enum with its per-screen
back EFFECT. `ttp/hud.{h,cc}` is separate and packed, so HUD values never come out
of a snapshot.

**Strings come out as KEYS plus data**, never composed English, so each shell
keeps its own copy tables.

Deliberately NOT in it: DOM/CSS, fades, canvas sizing, rAF, fullscreen, QR
painting, and the back-stack TRAVERSAL — the table crossed, the walk did not.

**The catalogue is not an argument.** With no explicit lists, `ttp_ui_configure`
installs the world this build ships, read from the codegen'd track header, so no
shell carries its own copy of the cups. Passing lists still OVERRIDES, which is
what the corpus's synthetic world rides and why the layer stays
catalogue-agnostic. `tests/ui-model.test.js` is the drift gate, being the only
place that sees both the authored JS and the wasm.

A held item crosses as a **CODE**, pinned to the browser's mirror by
`tests/display-abi.test.js` — nothing else can see both lists at once.

## Race orchestration

`ttp/race_flow.{h,cc}` behind `runtime/ttp_race.h` is the state machine the
display used to run inline. `ttp_ui.h` holds the predicates; this calls them IN
ORDER.

**Every answer is an ordered effect list, and that is the whole design.** Nothing
returns a verdict for a shell to sequence, because sequencing is the part that is
load-bearing AND silent when wrong. Four constraints live in the order alone:

1. The countdown is published only after the session exists, else every racer's
   `inRace` reads false and phones flash "you're in the next race".
2. The post-GO auto-pause re-check is DEFERRED off the launch stack — it runs
   inside the session update, whose no-seats-left branch tears the session down
   under the caller.
3. Cup points are banked BEFORE the final board goes out.
4. The session is disposed BEFORE the flow flips to LOBBY.

**The flag is not the end of the race.** The sim raises the last car's finish and
`raceOver` in ONE update, so a board shown when every human is home lands on the
frame the flag does — it replaces a race that was being driven a moment ago, and
the finisher never sees the place card their own cell just earned. So the two are
separate walks. `flagRace` paints the HUD (the one paint that card gets) and hands
the phones their board — everyone holding one has already crossed, so there is
nothing left for an early board to spoil — and arms the end. Between them the race
KEEPS RUNNING: the shell sets `ttp_hold_end`, which stops `RaceSession` finishing
itself, and the field carries on (`Game` already drives a finished car round a
victory lap). `endRace` is the far end — it banks the points, lands the board and
arms the intermission, whose clock therefore starts AFTER the flourish so a
chained race keeps its whole budget.
Nor does the board freeze the race. Behind it the shell steps the ended session
with `ttp_coast`: every car is home and on its victory lap, the step is muted and
whatever it raises is dropped, so the picture under the glass stays alive until
the next race or the lobby takes the scene. The render scale judges none of those
frames (`RenderScaleController::coasted`): they price the board, not the race.

The freeze is deliberately NOT an effect. `endRace` runs off the `_raceEnd` event,
and that event is raised BY the burst that resolves the cars still running, so a
hold emitted here would land after the teleport it exists to hide; bracketing the
burst is the shell's (`main.js`'s finish branch). And the flag must fire ONCE —
`racing` and humans-all-done are both still true on every poll inside the
flourish, so each shell latches it or the arm re-fires six times a second and
leaves stale timers that freeze the NEXT race.

`FINISH_FLOURISH_MS` is the one taste knob and lives in `race_flow.h`; nothing
waits on it and no phone is told about it, which is why it is emitted rather than
passed in the way the intermission is.

**The countdown is GATED on the scene, not on the build returning.** A launch
answers with two effect lists: the walk, and `start-countdown` alone, held until
`countdownReady` says the scene has stopped assembling. The wait is measured in
FRAMES because that is what pays a scene's staging cost — `render_scale.h`'s
scene grace records an A10X presenting at 7-25 fps for ~2.6 s *after* the build
call came back — and the test is SPREAD (p95 over p50 of the present series), not
speed, because a 4-cell race on the weakest box is steadily over budget and
should still start. There is no other shape: EVERY launch answers with both
lists, and a shell that walks only the first starts a race that never counts
down. **A paused race never counts down**: the gate reads the pause off the
session handle, and it outranks the backstop. The backstop's clock runs on
through the pause, so a resume past it goes at once. That is the gate's rule and
not a shell's, because the TV shells keep framing, and so keep asking, under the
Paused board.

**Three launch knobs were baked in and are now the layer's only behaviour** —
the humans-at-back grid, the deferred countdown and the finished series banking
progression. Each was default-OFF purely so the raceflow corpus's recorded lines
stayed byte-identical, which meant every shipping caller hard-coded it true and
the OFF branch was dead code exercised only by the fixture. The corpus was
re-recorded instead (and demoted to class 2 for it — `tests/CLAUDE.md`), so the
shipped grid and countdown finally have a fixture. `autopilotPlayers` below is
the one flag that survives, for the reason stated there.

**A draw cannot be put back**, which is why the start/return walks ask the
rules for the verdict BEFORE drawing: a refused start must not advance the
shuffle bag, or "random" repeats sooner and silently skips a track nobody saw.
The bag itself lives behind the room handle now (seeded once with the shell's
page entropy); the decision layer still takes draws as inputs, and the walk
supplies them.

The persona table is single-sourced from libttp-sim and configured straight back.
It used to be a hand-synced JS copy held together by a "keep in sync" comment —
the exact drift root rule 1 exists to stop.

**Bot skill follows the cup.** The CPU fill races at `ttp::aiSkillForTier` of
the track's cup difficulty (authored per cup in `tracks.js`): `ttp_race.cc`
resolves it per launch into `FieldWorld::botSkill`, so this layer stays
catalogue-agnostic. Skill is
behaviour (line, wobble, kerb mistakes, how often it drifts a corner), never
top speed: bots stay flat-out.
The bot spec carries `skill` only below 1, so full-skill launches and every
recording keep their shape.

**The CPU fill's cars and personas are dealt, once per cup.** `buildField` deals
them from shuffled bags seeded by `FieldWorld::fieldSeed`, which `ttp_race.cc`
takes from the race that started the series, so a bot keeps its name and car
for the whole cup, unless a player who joins mid-cup drives that model. No model
is dealt twice, nor one a player drives, while the roster has others; a player's
own pick may still match another player's. Unset (0), the fill keeps the fixed
colour/table order that the lobby demo and the corpora read. The bench field deals from its seed like a
fresh live start, because the TV harnesses launch through the live walk and a
seeded gallery card must be one race on all three platforms.

Deliberately did NOT cross: the lobby demo and the performing itself. The
host's mode pick and the shuffle bag crossed into the net walks
(`runtime/ttp_net.cc`), not here — see `native/libttp-party/CLAUDE.md`. The
walks in `runtime/ttp_race.cc` are EXECUTORS over this layer: they perform the
series/field/pick ops themselves and answer only platform ops, while this
layer keeps emitting the full corpus-pinned lists.

## The bench: an autopiloted PLAYER seat

A seat that IS a participant and ALSO carries a controller (`BotSpec::player`).
It exists because a perf bench, a screenshot run and an attract race all need a
field that DRIVES with nobody holding a phone, and neither of the two buckets
could express it: throttle is automatic, so an unsteered seat does not sit on
the grid — it accelerates away, never turns, and piles into the first corner
(45.7 units of track in 900 frames against a driving car's 151).

**The tempting spelling does not survive the walk.** Specifying every seat as a
bot works only in BARE mode, where no session counts participants. Through the
real walk those entries file under `bots` and not `humans`, the session has no
players left, and the race is torn down a second after it starts. So the marker
files the seat under BOTH, and `ttp_session_ai_ids` and the audio's AI set ask
the FLAG rather than the bucket — a marked seat keeps its split-screen cell, is
heard, and is counted by `ui::autoPause`.

`LaunchInput::autopilotPlayers` is default-OFF, and unlike the three flags baked
in above it CANNOT be: OFF is what a shipping race does — a real party steers
from phones — and `ttp_race_autopilot_players` sets a runtime latch the live
launch path reads. `ttp_race.cc` emits the marker key only when it is set, so no
recorded launch gains a byte. `benchPlayers` decides the bench
roster (names, liveries, cars) once, because three shells photographing the same
screen side by side must differ in the UI under inspection and in nothing else.

The gate is on the OUTCOME (`abi_check.cc`, `autopilotedPlayerSeats`): the cars
RACE, against an unmarked control arm that proves the assertion can fail. An
earlier attempt at this feature asserted the create-session PAYLOAD and passed
green while nothing on the grid moved.

## The frame-cost readout

`ttp/perf_stats.{h,cc}` behind `runtime/ttp_perf.h` owns the ring, its trim, the
warm-up filter, the percentile formula, the two rates (`hz` counts ticks, `fps`
counts presents), the drop and skip counts and the health verdict. A shell hands
over MEASUREMENTS — its own clocks, its profile buffer, whatever GPU timer its
backend has — and may not judge them. Same contract as `render_scale`, and the
same WINDOW: `perf::monitor()` is the process's one ring and the scale
controller folds off it, so a shell cannot steer its resolution off numbers its
overlay disagrees with. It carries two present series for that — `frame` is the
tick cadence and `present` the gaps between frames that reached the panel, which
are one measurement on rAF and two on a display link.

It is here because the three shells had already drifted while **all three
carried a comment saying they had not**: each said "the web's thresholds, kept so
the readouts mean the same thing", and by the time this was written tvOS folded
skipped presents into its verdict and the other two did not. A run a television
called amber a browser called green, on the same numbers.

`ttp_perf_readout_json` is ONE canonical line, and it is deliberately the same
bytes the overlay draws from, so a screenshot and a logged number cannot
disagree. **An absent series is `null`, never 0** — a platform with no GPU timer
has no signal, not a free frame.

## Audio decisions

`ttp/audio.{h,cc}` behind `runtime/ttp_audio.h` decides which cue at what gain,
which sustained voice at what level, the audibility curve, the scrub throttle, the
rocket jet lifecycle, the race music, and the rain bed under a race whose sky
rains (the track's theme ambient, read at bind). The device half is browser code —
see `public/display/CLAUDE.md`.

**Every catalogue track races to its own song** (`TRACK_MUSIC`, picked by ear on
the music gallery); any other id — a dev track — draws a no-repeat fallback
song, never silence. The GO beat's `start-music` effect carries the SESSION's
track (`ttp_session_track_id`) and the shell hands it to `ttp_audio_music` as
is, so no shell looks a track (or a biome) up for the music. A new catalogue
track needs its song: `tests/audio-abi.test.js` holds the table's keys to the
catalogue.

**Nothing about a car crosses to decide a sound.** `ttp_audio_frame(nowMs)` reads
the bound session's Game itself, so the shell hands over a clock and takes back
commands. A cue crosses as a CODE and a voice's identity is an opaque interned
SUBJECT, so no car id is handed back and a rocket cannot collide with a peer index.

Four rules live only on the C side and are invisible above the ABI, which is why
the `abi` ctest asserts each: only the BOUND session is heard (so the lobby's attract
race is silent for free), the end-of-race fast-forward is MUTED, a disposed
handle takes its queued beats with it, and a PAUSED race decides nothing (the TV
shells keep framing through a pause, so anything decided there would sound again
under the overlay).

**Two things the checks pin:** the distance metric must be
`sqrt(dx*dx+dy*dy+dz*dz)` and never `hypot` — one ULP flips a knee of the curve
and changes the command outright — and the music trims are AUTHORED LITERALS;
deriving them with the vendored `pow` turns the corpus red on the first pick.

## The biome palette

`ttp/theme.{h,cc}`, resolved inside `ttp_display_build` from the track's cup, with
an ABI for the `?biome=` override. `boost_shades` is `inline` in `theme.h` for the
linkage reason in `native/CLAUDE.md`.

**A track's hour is colour only** (`timeOfDay`, `theme.cc`): sky, fog and light
colours, on the track's own biome alone. The sun's direction is one for every
track, because the baked shadow maps need it near overhead
(`native/renderer/CLAUDE.md`, the sun).

**No colour of it crosses back.** `public/shared/biomes.js` hands out the biome
name, the scenery list to fetch, and colours for the few 2D widgets the renderer
does not draw. **Wanting another colour getter means the look is being rebuilt in
the DOM; put it in the renderer instead.**

`ttp/wear.{h,cc}` beside it plans the road's asphalt patches as plain
track-space data the renderer stamps. Render-only (the sim never reads it),
deterministic from the track, pinned by the `wear` ctest. **The deck decides
whether it has ever been repaired** (`RoadPalette::patched`): the playroom's
moulded plastic plans none, because a patch on it reads as a stain rather than
as a season of racing. Two siblings were built and removed by decision (git
history has both): a pre-rubbered racing groove, and left/right turn chevrons —
parked for a later revisit of how sharp turns announce themselves.

## Shapes the renderer draws with

`ttp/car_footprint.h` makes the car contact shadow's shape: a per-model
FOOTPRINT rasterized from the car's own triangles, the ROUNDED RECT fitted to
it, and the rect's closed-form evaluator the layer raster calls. Header-only
because the renderer consumes it and may not link this library (`boost_shades`
in `theme.h` is the same shape), and the `carfootprint` ctest executes it on
every leg, which matters more here than usual: the shape is something a person judges by
eye on a television, so the parts that are NOT taste (the frame, the
orientation, that two outlines in one bounding box come out different, that a
failed bake answers empty rather than blank) are the parts a check has to hold.

**It takes geometry, not an asset.** The caller applies the node transforms and
hands over flat (x, z) triangles, because a scene hierarchy is the renderer's
to know and the rest is arithmetic. `native/renderer/CLAUDE.md` carries the two
traps that live on the renderer's side of that line — the v-axis sign, and that
the capture only means anything at the asset's rest pose.

`ttp/flat_weld.h`, the car bodies' welded draw (`native/renderer/CLAUDE.md`,
merged draw groups), is header-only for the same reason and gated by the
`flatweld` ctest.

## The asset gallery

`/gallery-assets.html` stands the kit on flat coloured pads, one pad per biome
plus a neutral pad for the cars and the items. It is **dev-only** and reached by
nothing on the shipping path. There is no race and no single biome palette.
`showcase.cc` sits beside `theme.cc` rather than inside it so a gallery can never
move a number the shipping game draws with.

**The showcase theme** unions every biome's scenery, props, landmarks and clutter,
and every catalogue track's set pieces, first-appearance-wins, then lays that
out as spots on the pads. A filter mask (`ttp_display_gallery_mask`, GalleryCat
bits) drops a category's spots and leaves the model lists alone, so the shell's
GLB slots do not move when a chip toggles. A biome added to `theme.cc` joins the
gallery on the same commit. The `showcase` ctest says so, and that the sky is
the one studio rather than the named biome.

The renderer reads the pads and spots off `Theme` and does not call `showcase.cc`.
Landmark and clutter builders place those spots and skip their race streams. The
rocket is one shipping variant in the landmark mesh. The frame builder adds
nothing: showcase mode does not stand rockets or monster trucks.

The gallery's control surface is `window.__showroom` (`filter`, `home`, `goto`)
over `ttp_display_showcase` / `ttp_display_gallery_mask`. Category names and
per-pad bounds come from `ttp_showcase_inventory_json`. `bounds` is the opening
pad, not the whole row; `goto` frames one named pad.


**Two standing constraints on rocket-like shapes**, both rediscovered the
expensive way:

- **NO BANDS.** The hue changes where the OBJECT changes, never across one part. A
  banded rocket reads as a traffic cone whatever silhouette it is given — that was
  a palette problem being solved as a shape problem for several rounds.
- Rendering whizz-rolls a rocket about its travel axis, so anything not
  three-fold, four-fold or on the axis WHIRLS: wings, a winding key or a stripe
  down one side read as a propeller.

`tests/display-abi.test.js` diffs what is staged against the GLBs actually
present — a kit model nothing plants is either dead weight or an unfinished
wiring job.
