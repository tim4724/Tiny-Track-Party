# CLAUDE.md

Guidance for Claude Code (claude.ai/code) working in this repository.

This file is deliberately **general**. Detailed rules live in a `CLAUDE.md` next
to the code they govern, and load when you work in that directory — see
[Where the detailed rules live](#where-the-detailed-rules-live). Put a new rule
beside its code, not here; this file only holds what applies everywhere.

Keep all of it durable. A number that will drift, a date, or a test function name
does not belong in any of these files: state the rule, name the gate that
enforces it, and let the code carry the value.

## Commands

```bash
npm run setup                     # Make a FRESH WORKTREE ready: deps + native/build.
                                  # Idempotent, and it reports what is missing.
npm test                          # Lint + unit tests (node:test)
node --test tests/track.test.js   # A single unit test
npm run test:native               # Native conformance: builds, then runs ctest -j
                                  # (plain `ctest --test-dir native/build` also works,
                                  # but is serial and will run stale binaries)
npm run test:native -- -R raceflow    # One ctest by name
npm run test:native -- -R "^record_"  # Re-record roundtrips (byte identity)
node --test tests/wire-*.test.js  # Wire-compat only (C++ host vs the JS phone)
npm run test:e2e                  # Playwright E2E (builds site/, real pages + hermetic relay stub)
npx playwright test tests/e2e/flow.spec.js   # A single E2E spec
npm run check:artifact            # Is the checked-in wasm current?
npm run check:blob-cache          # Do blobs kept between RUNS survive the round
                                  # trip? No suite can see that (tests/CLAUDE.md)
npm run perf:race -- --platform web|androidtv|tvos [--players 1|2|3|4] [--track id]
                   [--detail lite|full]   # THE BENCH: one live race, autopiloted players at
                                  # the back of a full grid, one readout shape on all three;
                                  # --detail overrides the platform's tier, and the header
                                  # names the tier the engine drew
npm run budget:scene [-- --track id]  # what each track's WORLD submits per cell over a lap, in
                                  # each detail tier (full: web + Apple TV, lite: Android
                                  # TV), against tests/fixtures/scene-budget.json. Run it
                                  # after adding scenery; the box is the verdict per batch
npm run score:landmarks [-- --track id] [--board dir]
                                  # how long a racer sees each set piece over a lap, and
                                  # why not; --board photographs every model for review
npm run see:landmarks [-- --track id] [--out dir] [--four]
                                  # the same, counted in PIXELS off the real picture: every
                                  # piece in a flat id colour (TTP_DEBUG_SET_ID) over a driven
                                  # lap; readable s, what hides it, stills of the worst
npm run see:pops [-- --track id] [--lines 540] [--out dir]
                                  # what swaps form in a racer's picture per frame over a
                                  # lap (far forms, cull boxes, the fog's cutoff), in pixels
npm run see:bends [-- --track id] [--out dir] [--four] [--lite]
                                  # blind bends: how long before turn-in a racer SEES which
                                  # way the road goes on (the deck painted by its own s,
                                  # TTP_DEBUG_DECK_S), and what hides it: crest, frame, piece
npm run see:pads [-- --track id]  # how long a racer sees each puddle coming, in pixels, and the
                                  # straight road each boost pad has. Review them in
                                  # /gallery-pads.html
npm run check:floating [-- --track id] [--detail lite]
                                  # every set piece's standing parts against the ground DRAWN
                                  # under them where they are placed: what hangs over the land
npm run place:landmarks [-- --track id] [--write]
                                  # better spots for the pieces a racer barely sees;
                                  # --write moves them in tracks.js (then rebuild, re-score)
npm run repin:world -- ref|solve [--write]   # after the ROAD changes (strip rules or widths,
                                  # a layout re-bake): record every set piece's and landform's
                                  # world pose first, then solve their rows back onto it
npm run film:laps -- --track id [--tree path] [--players 4] [--detail lite]   # cell 0's lap 2, frame-gated:
                                  # two trees' (or tiers') films are one race
npm run score:verge -- --track id|--all [--tree path] [--detail lite] [--map] # how much of the lap the
                                  # world reaches the kerb, + skyline
npm run probe:cost                # what a SIM frame costs in CPU us. The bench above
                                  # cannot see it: the sim is ~10us inside ~8000.
npm start / npm run dev           # Serve (with --watch)
BEFORE=<ref> npm run dev          # ...and serve <ref>'s world under /before/: the landmark
                                  # gallery's Compare can stand it beside this one (Beside: Before)
npm run build:site                # site/, the static tree every deployed host serves
native/scripts/build-runtime-web.sh   # Rebuild the engine wasm → public/display/engine/native/
npm run build:tvos [device|simulator] # The Apple TV app: engine, bundle and project included
npm run build:tvos -- release install [--device UDID] # Optimized local build for a paired Apple TV
npm run build:androidtv -- [release|debug] [install]   # The Android TV app, likewise
npm run bake:shelf                    # The Apple TV shelf art: nine carousel frames +
                                      # the four catalogue strips, all captured GAMEPLAY
npm run shots:web                     # Freeze the reference column of /gallery-shots.html
npm run shots:tvos / shots:tvos-sim   # Photograph the Apple TV (device or sim), one shot per scenario
npm run shots:androidtv[-emu]         # …and the Android TV box, or the AVD. The `store` cards
                                      # ARE the store listings: that page zips each TV's set.
                                      # Re-shot only with --store; --out <dir> is a proof
node scripts/diff-chrome.mjs --web <dir> --tv <dir>   # a TV's chrome against the web's, box by
                                      # box, over two --out folders
node scripts/film-ui.mjs / film-tv.mjs    # a film of the web display / a TV app, for the
                                      # order of things, never their cost
npm run gen:airconsole            # Regenerate the committed AirConsole entries from index.html
npm run build:airconsole          # AirConsole upload zip (screen.html/controller.html at its root)
npm run cover                     # Square store cover tile → artwork/ (uploaded by hand)
```

`npm run setup` is the only command a fresh worktree needs, and it prints the
current inventory. Prefer it over rediscovering what is missing from a failure.

## What this is

A couch party game: 1–4 phones become tilt controllers for one shared screen.
The display browser is **authoritative** — it runs the race simulation and
broadcasts state to every phone over a WebSocket relay, with steering input on a
WebRTC fastlane. Every deployed host is static: Apache serving `site/`
(`scripts/build-site.mjs`) under `public/.htaccess`. `server/index.js` is the
local twin for dev and E2E, and what both must agree on lives in
`server/site.js`. No game logic and no WebSocket on either.

In `site/` the code the two apps load is **named by its content** and cached
for good: one esbuild bundle per app, the scripts and stylesheets their pages
name, and the engine's folder (`build-site.mjs`'s header has the layout). Dev
serves the sources as they are; the E2E suite runs against `site/`
(`SERVE_SITE=1`), where `tests/e2e/code-loading.spec.js` fails on code an app
loads around the build and boots both apps from the sources. The galleries load
the sources on main, previews and local dev. Tagged releases omit the galleries.

## Architecture

**The engine is NATIVE.** The sim, the cup series, the party layer's decisions,
the UI model, the audio decisions, the track builder and the renderer are all
C++ compiled to wasm (`native/`), loaded from `public/display/engine/native/` by
the `Native*.js` adapters. There is **no JS engine and no fallback**. The JS twins
were deleted once each layer was conformance-proven; git history has them.

**Still JS by design** — do not "finish the port" on these:
- the HUD/screens **rendering** (`main.js`, `Stage.js`); their decisions are C++
- the track **descriptors** (`shared/tracks.js`, `shared/devTracks.js`) — authored
  data, codegen'd into the wasm
- the audio **device** half and the DSP palette
- the whole **controller** page — phones stay on the JS controller on all three
  TV platforms, forever
- the transport **I/O** (`partyplug/PartyConnection.js`, `PartyFastlane.js`)

`partyplug/` is a reusable party-game transport kit shared across games, served
under `/partyplug/`. It is a **verbatim copy** of the reference game's, so it is
never edited here: change the kit upstream, then copy it back whole
(`docs/partyplug.md`). `tests/partyplug-copy.test.js` fails on any local edit.

The 3D models are under `public/assets/toycar/` (`toycar` names the asset pack, after the Kenney Toy Car Kit whose style and palette
layout they follow, not the game) and every one is BUILT by a script, none
downloaded: `SOURCES.json` beside them names it. The cars are
`scripts/toy_cars.py`, exported by `gen-concept-cars.py --roster` (its header
lists the bakes that follow); everything else is
`scripts/blender/set_prototypes.py`; the one colour atlas is
`scripts/gen-colormap.mjs`.

**AirConsole is a swapped transport, not a mode.** The generated
`display/screen.html` / `controller/controller.html` entries load the kit's
`AirConsoleAdapter` behind the same PartyConnection surface plus one classic
bootstrap per page (`display-airconsole.js` / `controller-airconsole.js`); the
room machine, the walks and the wire vocabulary run unchanged. Gates in shared
modules test `window.airconsole`.

Browser code is ES modules. Modules Node imports directly via dynamic `import()`
(`shared/tracks.js`, `shared/devTracks.js`, `shared/protocol.js`,
`engine/contract.js`) must stay dependency-free so they load in both browser and
Node. The CSP lives in `public/.htaccess` (the dev server reads it from there)
— update it when adding external resources. There is no nonce and no inline
script: every script is a same-origin file, so `script-src` is
`'self' 'wasm-unsafe-eval'`.

## The rules that outrank local detail

These six apply everywhere. Everything else is in a subtree file.

**1. One source per shared number.** A constant two layers must agree on is
declared once and read from there — never re-typed with a "keep in sync" comment.
`public/shared/protocol.js` is that source for the wire, tilt and presence
contracts, and a new shared number is added there first. If you are typing a
constant that also exists in a `.mjs`, a `.h`, or a fixture, read it instead. See
`public/shared/CLAUDE.md`.

**2. C++ decides, the shell performs.** Every layer is split the same way: pure
decision functions in C++ returning plain data or an ordered effect list, and a
shell that performs sockets, timers, DOM and audio devices while deciding
nothing. A shell that has to re-derive a rule from prose is the bug.

**3. Cross-layer reads go through a seam, never through the shell.** If you are
about to pull state out of one wasm layer only to hand it straight to another,
add a seam accessor in C++ instead. See `native/CLAUDE.md`.

**4. The corpora are the refactor net, re-recorded only on purpose.** An
unexplained replay failure is a defect in the change, never in the fixture — fix
the code. A DELIBERATE behaviour change may re-record through the check's
`--record` mode, but only from a green suite, so the fixture diff is exactly the
intended change; read that diff before committing it. See `tests/CLAUDE.md`.

**5. Bit-exactness is the contract.** The strict-FP flags (`-ffp-contract=off`,
`-fno-builtin`) are why four platforms agree to the bit. **Never add fast-math**,
and never swap a math call for a faster one that is not bit-identical.

**6. After touching `native/`, rebuild and commit the artifact.**
`public/display/engine/native/ttp_runtime.{mjs,wasm}` and the `*.filamat` blobs
are CHECKED IN and are what the browser actually runs. Run
`native/scripts/build-runtime-web.sh`, then `npm run check:artifact` (one test)
rather than a full `npm test`. Batch the whole `native/` edit before rebuilding —
the stamped hash is over bytes, so comment-only edits count.

## Look and feel

The browser display and phone controller use **Pit Pass**. The `.pit-pass`
rules in `public/shared/theme.css` define the pale blue background, white
surfaces, navy Nunito lettering, navy actions with white labels and
red selection borders. Next race fills in lighter navy (`--ink-3`). Green signals status such as
Ready. Name badges use the player's colour. While driving, the phone's whole
screen is that colour, with the badge, steering fill and pads in white. Use the game's
rendered cars and track miniatures in `public/assets/pit-pass/`. The
rendering instructions are in `scripts/ui-pass/README.md`.

Both TV shells draw the same Pit Pass screens, from the `pitPass` key of
`design-tokens.json` and the pictures in `public/assets/pit-pass/`; the web is
their pixel authority. Android TV is deliberately simpler: no blur, no shadow
and no per-frame chrome animation (`shells/androidtv/CLAUDE.md`). What differs
on purpose is in `docs/native-port/shells.md` (Decided, not owed).

Design tokens and reusable bits (`.card .btn .chip .pill .field`, the `.wordmark`
badge, the `.scene` paper stage) live in `public/shared/theme.css`, `<link>`ed by
both display and controller before their page CSS. Build new UI from those
tokens and classes: page CSS owns layout, the theme owns colour/type/surface.

**Never outline or toon-shade anything inside the 3D scene.** Paper backgrounds
belong only on full-screen boards — chrome floats bare over the live 3D view.
Fonts are self-hosted variable woff2 (SIL OFL) so the CSP keeps `font-src 'self'`.

## Where the detailed rules live

| File | Covers |
|---|---|
| `native/CLAUDE.md` | C++ layering, who may link what, ABI conventions, seams, the track builder, the artifact, the build |
| `native/renderer/CLAUDE.md` | Filament, cell framing and lens, decals, the renderer's HUD elements, the frame budget |
| `native/libttp-runtime/CLAUDE.md` | the decision layers: ui model, race orchestration, audio decisions, biome theme, the asset gallery |
| `native/libttp-party/CLAUDE.md` | session policy, the retained room snapshot, liveness and teardown |
| `tests/CLAUDE.md` | conformance: the two fixture classes, frozen corpora, trace blind spots, wire-compat, the suite audits |
| `public/display/CLAUDE.md` | the browser shell: adapters, boot and back-stack, the audio device half, measuring frame cost |
| `public/controller/CLAUDE.md` | the phone: why none of it becomes C++, what lives in which module, previews through the live renderer |
| `public/shared/CLAUDE.md` | the protocol manifest, design tokens as data, the schematic codec |
| `scripts/CLAUDE.md` | the bakes: the capture seam and its two invisible traps, naming, what gates each output |
| `public/assets/audio/CLAUDE.md` | cues are generated, music is acquired; the MP3 and re-encode traps |
| `shells/androidtv/CLAUDE.md` | the Android TV app: one thread, the generated JNI bridge, byte[] strings, the authored-pixel density override, sharing the one box between sessions |
| `docs/native-port/shells.md` | the audited ledger of what a new TV platform still owes |

## Dev loop

This tree is worked in **many git worktrees at once**, and `node_modules` +
`native/build` are per-worktree and gitignored, so the cold cost is paid over and
over. `npm run setup` is the one command that fixes that; `native/CLAUDE.md`
covers the caching that keeps rebuilds cheap.

A throwaway that drives the app goes in `scratch/` (gitignored, eslint-ignored).
It has to be inside the repo — ESM resolves from the file's own directory, so a
probe in the system temp dir cannot import `@playwright/test` — and the ones
written at the tree root keep outliving their session and failing `npm run lint`.

**Measure CPU seconds, not wall-clock.** Concurrent worktrees swing wall-clock by
well over 100%, so a reading taken while another build runs is noise — quote
`user`+`sys`, or the min of three runs. For the same reason nothing here records
expected durations: they rot, and a stale one sends someone chasing a phantom
regression. Time the command yourself and compare against a second run on the
same machine.

## CI

`.github/workflows/`; each file's header says what it is for and why it is shaped
that way.

| Workflow | Runs on | Gates |
|---|---|---|
| `test.yml` | every branch push and, via Release, every version tag | lint, `npm run test:unit`, the E2E suite across runners |
| `native.yml` | changes under `native/` or `tests/fixtures/` | the ctest suite on every platform leg, plus the full Android link; on main it also keeps `release.yml`'s Filament Android cache warm |
| `tvos.yml`, `androidtv.yml` | changes to a shell or to what it stages | that the TV app still builds |
| `preview.yml` / `hetzner-deploy.yml` | other branches / main and version tags | see [Deploys](#deploys) |
| `release.yml` | a version tag | tests, then the production site and both store builds |
| `web-release.yml` | a `x.y.z-web.n` tag | tests, then the production site alone |
| `test-the-tests.yml`, `partyplug-upstream.yml` | a schedule | nothing a push watches: read them when surveying CI health |

A workflow is as slow as its slowest job, so **find that job before changing
anything**: `gh run view <id> --json jobs` has every job's and step's start and
end, and a job's log carries Playwright's and ctest's time per test. Two shapes
to look for. One test or one shard much slower than its siblings sets the
whole run's time and hides in a green suite. And the Filament SDK builds in
`native.yml` and `tvos.yml` are the slowest thing CI has by far, are cached by
the pin, and GitHub drops a cache nothing has read for a week or once the
repository's caches pass their size limit: `gh cache list` shows what is there,
and both workflows run on a schedule to keep theirs read.

## Deploys

On each push to `main`, `.github/workflows/hetzner-deploy.yml` waits for Tests
to pass, then publishes that commit to `https://tinytrack-main.paperballoon.games`.
Manual deploys target `main` only. Pushing a bare version tag such as `1.2.3`
starts `release.yml`, which runs Tests once on that commit. A successful suite
unblocks both store builds and the web deployment to
`https://tinytrack.paperballoon.games`, the host the TV apps and the Paper
Balloon launcher use. A deleted tag skips all three.

A `1.2.3-web.1` tag deploys the production site alone (`web-release.yml`), so a
store review in progress is left alone. The installed TV apps use that site's
phone controller: a change to the wire between them needs a full release.

`scripts/check-site.mjs` checks the built tree before upload and the live
display, join route, bundles, engine and App Clip association afterward.
The cleanup pass retains retired content-named files for 24 hours so an
open phone chooser can still start a game. The first deploy after expiry
removes them. Expiry lives in the host's private `.deploy.json` manifest.

The GitHub `hetzner` environment must allow branch `main` and tag pattern
`[0-9]*.[0-9]*.[0-9]*`. In konsoleH each subdomain must point to its own
`public_html/<hostname>` folder.

Every other branch builds the Dockerfile's
Apache image and deploys a preview to `https://tinytrack-<branch>.paperballoon.games`
(`.github/workflows/preview.yml`). All of them serve the same `site/` under the
same `.htaccess`, so a route or header is changed there once.

The engine wasm is a committed binary, so two branches that both touch `native/`
will conflict on `ttp_runtime.wasm`. The artifact is wholly derived from
`native/`, so which side you keep is irrelevant: take either, re-run
`native/scripts/build-runtime-web.sh`, commit. Never hand-merge the binary.
