# tests/ — conformance

Conformance is the frozen corpora and golden traces under `tests/fixtures/`,
replayed by `native/` ctest — the same tests on every leg (linux / macOS / wasm /
tvOS-sim), because each leg just runs `ctest`.

## The rule that outranks everything here

The corpora exist so an entire module can be rewritten and still prove it does
what it did — regression evidence, not a freeze on the game's behaviour. (Rule
lowered 2026-08-08; before that they were permanent JS-recorded parity
evidence, never re-recordable, and the 2026-08-07 pace retune that first spent
that evidence is documented in the traces' README.)

**An unexplained replay failure is a defect in the change, never in the
fixture.** Fix the code; never touch a corpus to make a broken change pass.

**A deliberate behaviour change re-records, from green.** Prove the suite green
on the old recording FIRST, make the change, re-emit through the check's
`--record` mode (`npm run test:native -- -R "^record_"` names them), and read
the fixture diff — it must contain the intended change and nothing else. A
corpus whose check has no record mode (raceflow) is edited by hand under the
same green-first, read-the-diff rule.

## Two classes of fixture

**Class 1 — JS-recorded**: cross-implementation evidence from the port era. A
deliberate re-record demotes the fixture to class 2 from that commit on; the
JS-parity claim stays with the old bytes in git history. The traces, audio, theme,
session, raceflow, ui and roomflow corpora have been demoted this way.

**Class 2 — C++-authored** (the `--record` mode of the sim, sweep and runtime
checks): regression evidence only. It proves the sim and cameras still do what
they did, never that the port was right.

`--record` exists on both and **means different things**. On a class-2 fixture it
AUTHORS: hand it a header and it produces a new fixture. On a class-1 fixture it
only RE-EMITS: each line's own recorded input is fed back through the port and the
answers written out again, so scenarios are read off the committed file and can
never be invented. Byte identity there proves the port reproduces every recorded
answer and its exact JSON spelling — strictly more than the structural replays
assert, and still **not** parity evidence. Every re-record is held by a `record_*`
ctest.

One fixture is **quantized** and has to be: the camera math is cosmetic float
calling the platform's trig, not the vendored fdlibm, and the four legs' libms
agree to a ulp rather than to the bit. **Do not read bit-exactness into it.**

See `tests/fixtures/traces/README.md`.

## The oracle generators

Some `scripts/gen-*-corpus.mjs` are **frozen** — their JS twin is retired, so they
can no longer run against a live implementation. Frozen headers name the `git show`
that restores a twin, and `npm run revive:js-oracle` restores the whole set into a
throwaway worktree to run one in. **That path is worth keeping for exactly three
corpora** — math, trackbuilder and track-sampler — because their oracles have never
been re-emitted from C++, which makes them the last cross-implementation evidence
in the tree. One exception: a trackbuilder line for a track the JS builder cannot
express (a sand strip) is re-emitted from C++ through `record_trackbuilder`, and
is regression evidence from that commit on; the other lines keep the claim, all
but their `furniture.boxes` (and its key), re-emitted when the box rows were
spread wider. The
audio, ui, session, schematic, theme, raceflow and roomflow oracles
were **deleted outright** with their twins; those corpora can never be re-derived from
JS at all. The `record_*`
roundtrip carries the freshness obligation for all of those except raceflow, whose
check replays structurally and deliberately has no record mode: a re-emit would
only reproduce a JSON spelling the structural replay never reads, so there is
nothing for it to assert.

`tests/codegen-freshness.test.js` is the only thing in the tree that runs any
generator, so **an entry missing from it is not a weaker gate, it is no gate** —
live ones were dropped from it once already. What belongs there is a generator
that **re-derives a committed artifact from an input that can move**, whether that
input is JS or an ABI; a generator can rot without its own source changing.

**A frozen generator must stay OUT**, even though its source is still sitting
there. Running one would rewrite a corpus outside the deliberate green-first
re-record path. The list is the authority — read it rather than inferring
membership.

A corpus can still be judged redundant, but check what else covers its ground
first — the session corpus, for instance, is the only thing exercising the
SET_CAR/SET_READY **rejection** paths, the claim URL, the rejoin-token
normalizer and the cross-device seat claim, since wire-compat drives the
accepted paths only.

## A synthetic world rides in the corpus, never in the C++

A generator that invents cups, a catalogue, personas, stats or caps writes them
into the FIXTURE, and every replayer configures itself from what it reads.
Transcribing it instead is a constant edited in N places that rots in N−1 of them,
and one corpus has several replayers. **If you are typing a constant that also
exists in a `.mjs`, put it in the fixture instead.**

## What the traces cannot see

**Traces are one race per process**, so they cannot see state leaking from one race
into the next — a racing-line cache keyed by a recycled pointer made bots drive the
previous track's line, invisible to every trace. Three gates cover that blind spot:
`race_isolation` forces the address collision, `catalogue_sweep` re-races the
catalogue in reverse order demanding identical digests, and `replay_sequence`
replays every trace in one process. **When adding cross-race state, own it per
`Game`.**

**Traces also only race CATALOGUE tracks**, so anything no shipped layout contains
is unreachable by any fixture. No track builds with a pole, which is why pole
collision is covered by `hazards` constructing the situation directly.

**NO SUITE HERE CAN SEE THE DERIVED-BYTES CACHE**, and that is by construction
rather than by omission: all three shells switch the blob store off under
automation, because a suite asserting what a BUILD produces must not be served
what a previous run left on disk. So the warm path — plan, read, offer, import,
and the layers a build then draws from — had no gate of any kind, and shipped an
import that put the last offered blob's bytes into every layer.
`npm run check:blob-cache` is the one thing that covers it, and its header says
how; nothing in CI runs it, so **run it whenever anything on the blob walk moves**
— the store, the plan, an import or an export. **Anything else that survives a
run inherits the same blind spot, and that check is where to widen.**

## The abi ctest

The C ABI is not on the replay path, so the `abi` ctest covers the marshalling
layer the browser actually talks to — every ABI except the display shim (which no
ctest compiles) and the GLB loader, wire bytes included, plus every boundary
export against its header contract. It recompiles the shims rather than
linking a lib, so the shipped export list is untouched.

`tests/party-abi.test.js` covers the same ground in Node against the SHIPPED wasm
— **the one gate on the shipped artifact's party ABI** (the ctest recompiles the
shims, so it never touches the artifact; the other `tests/*-abi.test.js` suites
exercise the shipped wasm's other surfaces).

**A known, deliberate hole:** the audio decisions, the world they read and the ABI
wiring are each gated, but their ASSEMBLY inside the shipped wasm is not — the
check that raced the artifact against a second live implementation went with the
retired JS oracle. Do not claim coverage there that no longer exists.

## Gating a feature on its OUTCOME

Two checks in this tree assert what the code PRODUCES rather than what it hands
over, and both exist because a payload assertion had already passed while the
feature was broken.

`abi_check.cc`'s `autopilotedPlayerSeats` is the worked example. The feature is
"a race seat that is a participant and drives itself", and the thing that goes
wrong is not the shape of the create-session arguments — it is that nothing
moves. So the check RACES 900 frames and demands the marked cars covered a
comparable distance to the AI they started behind, **beside an unmarked control
arm** that must fail the same predicate. Without that second arm the assertion
is unfalsifiable, which is the failure mode a shape assertion has by
construction.

`perf_check.cc` is the other shape: a NEW layer with no JS oracle, pinned by
assertions rather than a corpus (as `render_scale_check` and
`progression_check` are). What it holds beyond the thresholds is the two
properties the bench rests on — that a platform with no GPU timer still gets a
verdict, and that an ABSENT cost is never read as a free one.

## Wire-compat

`tests/wire-compat.test.js` + `tests/wire-fastlane.test.js` are the only place two
LANGUAGES must agree on bytes at RUNTIME — phones stay on the JS controller
forever on all three TV platforms.

**Both ends are real:** the shipped wasm through the display's own adapters, and
`partyplug/` plus the controller's modules unmodified. Only TRANSPORT is
fabricated. It covers what neither the corpora nor E2E can, since the corpora
replay recorded JS rather than a live peer, and E2E's stub relay is permissive
enough that it cannot produce the frames that break a real party.

So the relay here is a **model** of the contract Party-Sockets publishes (its
README and black-box suite), with every prod/stub divergence listed in
`tests/wire-compat/relay.js`'s header. **Nothing here reads that repo**: when the
relay's promises change, the model is updated by hand. **Green is not
"prod-faithful"**: read that header for what the model still is not.

`scripts/wire-mutate.mjs` is the gate's own gate — it patches `native/`, rebuilds,
swaps the artifact in and requires the named test to go red. It immediately found
the suite's blind spot: the display is the RECEIVER, so nothing ran the C++ link
as a SENDER. The cases are data in `scripts/wire-mutations.mjs`; **add one
whenever a shell gains a new send path.** `tests/wire-mutation-anchors.test.js`
runs on every `npm test` and exists because mutations silently stopped matching
anything when code moved — a mutation whose anchor is gone cannot fail.

## E2E

`tests/e2e/` drives real display + controller pages against a local relay stub via
the server's `RELAY_URL`, so it needs no production relay. The pages are
`site/`'s, built by the run itself, so a spec sees the bundles players get.
Import `test`/`expect` from `tests/e2e/helpers.js` (it reaps leaked phone
contexts), and run `npx playwright install chromium webkit` once.

**The suite is Chromium, and the phone's audience is not.** No project is
declared, so every spec runs on Chromium — while the controller's real users are
on iOS Safari, and both of the ways that engine differs have shipped broken (see
`public/controller/CLAUDE.md`). One spec therefore opts into WebKit
(`test.use({ browserName: 'webkit' })`) and gates what a Chromium run cannot
see; it stays DOM-only — a gallery scenario, no display and no relay — which is
what keeps the second engine cheap, and CI installs the second browser for it.
Put a phone defect that is ENGINE-shaped there, not a second copy of a behaviour
the Chromium specs already cover.

`airconsole.spec.js` is the exception to the relay stub: it drives the generated
AC entries over a mocked SDK (`airconsole-mock.js`, a BroadcastChannel transport)
with the real SDK's CDN URL blocked — controllers must share the DISPLAY's
browser context, or the channel cannot reach them. Its LIVE mode (`AC_LIVE=1`,
local only) runs the REAL SDK through AirConsole's HTTP simulator in headed
Firefox instead — the one automatable real-platform path, since the HTTPS
simulator wants a developer login and phone controllers are app-only now.

`/gallery.html` is a manual no-relay preview surface (what its cards' buttons and
toolbar load is `gallery-screens.spec.js`'s, against stubbed frames); `/gallery-assets.html` is one
live scene you fly, and is dev-only.
`/gallery-landmarks.html` is the same kind of page for each track's set pieces;
how its camera poses look is judged by eye, so `gallery-landmarks.spec.js` pins
the set layout and the scenery read-back reaching the page, the lap score
(`__landmarks.score()`, what `npm run score:landmarks` prints) covering every
piece with none standing on the road or under a deck, no still part of a piece
left live-lit by the bake, the split following the seats, every view
switching on a scene that keeps drawing, each cell's camera
(`__landmarks.poses()`) being finite with its landmark inside the driver's lens,
and the driver views parking each cell's car at a spot of its own (half a car
gap clear in its lane) on level, upright road. It reads what
the page PUSHED: whether the renderer applied a look or a car pose is the
`frame_builder` ctest's.

## Auditing the suite itself

`npm run mutation-check` audits the SUITE rather than the code — weekly and on
demand, never on PRs. It breaks the engine many ways and requires the matching
ctest to go red for each; gates have been found blind this way. Its anchors
are held on every `npm test` by `tests/mutation-anchors.test.js`, so a commit
that moves the code a mutation patches fails there, not weeks later in the
weekly run.

A second check used to revive the JS twin, re-record the golden traces and demand
byte identity, on the theory that parity evidence stayed renewable while it passed.
It went with the traces' parity claim: once those were re-emitted from C++ the
compare could not pass again, and nothing was left for it to prove. Its restore
half survives as a tool (see the oracle generators above); **do not rebuild the
gate on top of it.**
