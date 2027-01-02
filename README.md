# Tiny Track Party

Multiplayer toy-car racing where phones become tilt controllers and a shared screen is the track.

![4-player split-screen](public/assets/brand/tv/shelf/split.jpg)

**▶ Play it live: [tinytrack.paperballoon.games](https://tinytrack.paperballoon.games/)** · **[UI gallery](https://tinytrack-main.paperballoon.games/gallery.html)**

## Overview

A couch party game for 1–4 players on one shared screen — a TV, monitor, or laptop. Players join by scanning a QR code and tilt their phones to steer; empty seats fill with CPU racers, so every race runs a full grid. The display runs the race simulation and drives the renderer, whether you play in a browser, on Android TV, or on Apple TV.

## Architecture

**One C++ engine powers all three displays.** It handles simulation, AI, track building, party decisions, and 3D rendering with [Filament](https://github.com/google/filament). The browser loads the engine as WebAssembly and uses WebGL2. The Android TV and tvOS apps link the engine natively.

Each shell draws its menus and HUD, plays audio, and handles network I/O. The phone controller runs in the browser.

The display broadcasts game state to every phone through a [Party-Sockets](https://github.com/tim4724/Party-Sockets) WebSocket relay. Steering normally uses a lower-latency WebRTC DataChannel (`partyplug/PartyFastlane.js`). If the channel closes or stops acknowledging inputs, the phone sends the current controls over the relay while it retries the direct connection.

During a race, a phone whose relay socket drops makes an extra immediate attempt to reclaim its seat before the normal retry schedule. If the direct channel is still carrying steering, a compatible display keeps the driver in control for up to 15 seconds. A gap of 1.5 seconds in direct input ends this grace period. A replacement page or a new room also retires the channel. If the relay loses the room, the display keeps the race and shows fresh per-seat QR codes.

The usual once-per-second ping measures latency. On updated displays its pong also reports the last numbered relay input received from that phone. When steering switches paths, the display uses those numbers to ignore late turns from the previous path. A phone that falls behind skips intermediate turns while keeping button changes and releases responsive. The phone checks its own route through the relay before treating a missed pong as a broken socket. Older displays can keep sending timestamp-only pongs and use their existing reconnect behavior.

## Quick Start

```bash
npm run setup      # deps + a configured native/build; safe to re-run
npm start          # serves on http://localhost:4000
```

1. Open `http://localhost:4000` on a big screen.
2. Players scan the QR code with their phones to join.
3. The first player to join is the host and starts the race.
4. Tilt to steer, hold BRAKE to slow down. First across the line wins.

> Phones need HTTPS for the tilt sensors — when testing on real devices, point `TLS_KEY` / `TLS_CERT` at a PEM key and certificate (e.g. a self-signed LAN cert) to serve over HTTPS, or front the server with a tunnel.

`npm run setup` is the only command a fresh checkout needs, and it reports anything still missing. Rebuilding the engine itself is a separate, heavier step (`native/scripts/build-runtime-web.sh`) that needs a Filament fork and emsdk — the built wasm is checked in, so most work never needs it.

### Install an optimized build on Apple TV

On a Mac with the pinned Filament tvOS SDK, pair the Apple TV in Xcode and run
`npm run build:tvos -- release install`. This builds the app and Top Shelf in Release
with your Apple Development identity and installs them without launching the game.
If several Apple TVs are available, append `--device <UDID>` to choose one.

Omit `install` to build only. The existing `npm run build:tvos` and
`npm run build:tvos -- simulator` commands still build Debug.

## Controls

| Input | Action |
|---|---|
| Tilt phone left/right | Steer |
| Hold BRAKE | Slow down |
| Tap USE (when lit) | Fire your power-up |

Cars auto-accelerate — tilt, brake, and USE are the only inputs. Drive over an item box to roll a power-up (a **boost** burst, a **banana** to drop behind you, a homing **rocket**, or a catch-up **monster truck**), which arms USE. Boost pads and rubber-banded item odds give trailing cars a catch-up edge.

Open `/?solo` to race with a keyboard. Steer with the arrow keys or A/D, brake with Down or S, and use items with Space or Q. R returns to the lobby and Enter starts another race.

## Configuration

Add `?unlockAll=1` to open every cup for the current display session while keeping your saved star progress.

Add `?laps=1` to the browser display URL for one lap per race, including every track in a cup. Use `/?unlockAll=1&laps=1` to combine both settings. Stars earned in shortened cups still count toward saved progress.

Set the relay URL in `public/shared/protocol.js` (and the CSP `connect-src` in `public/.htaccess` if you self-host one). Dev server env vars:

| Variable | Default | Description |
|---|---|---|
| `PORT` | `4000` | HTTP server port |
| `BASE_URL` | Auto-detected LAN IP | Base URL for join links / QR codes |
| `RELAY_URL` | — | Points every page at another relay (the E2E stub) |

Local development serves ES modules directly. For production, `npm run build:site` uses esbuild to bundle and minify the display and controller, splitting shared and dynamically imported code into chunks. The build names code and game images by content and creates Brotli copies of code and models. Apache serves the resulting `site/` tree with `public/.htaccess`. Repeat builds reuse compressed bytes from `.cache/brotli/`. You can delete this directory to reclaim space.

The display and controller share a small list of image URLs for artwork chosen at runtime. Changing a skin updates its URL and the list while other images and the app bundles stay cached. Hetzner keeps retired files for open pages until the first deployment after 24 hours. Galleries and direct links still use the original image paths.

The site build packs the renderer's materials together and groups models used by the same set of tracks. This lets a browser reuse scenery across races without downloading other tracks' landmarks. The display requests the material pack and model index alongside the engine after device selection. If a pack is unavailable or incomplete, the display falls back to the original files.

## Project Structure

```
native/        # The C++ engine: sim, track builder, party layer, UI model,
               # audio decisions, Filament renderer
shells/
  androidtv/   # Android TV display (Kotlin and Jetpack Compose)
  tvos/        # Apple TV display (Swift and SwiftUI)
public/
  display/     # Browser display and checked-in WebAssembly runtime
  controller/  # Phone tilt controller
  shared/      # protocol.js — wire contract, tilt/presence manifest, theme
server/        # Local dev host; deploys serve site/ via Apache
partyplug/     # Reusable party-game transport kit
tests/         # Unit, wire-compat and E2E suites; conformance fixtures
```

## Testing

```bash
npm test             # lint + unit and wire compatibility tests
npm run test:unit    # the same node:test suites without lint
npm run test:native  # engine conformance suite (ctest)
npm run test:e2e     # Playwright end-to-end, against a local relay stub
```

The original JavaScript engine supplied the scenarios and expected answers used to check the C++ port. Some corpora still retain those answers. The [simulation traces](tests/fixtures/traces/README.md) and several other corpora now use expected results recorded from C++. Replaying them detects changes in engine behavior. The original JS parity evidence for those cases lives in Git history.

Playwright drives the real display and controller pages against a local relay stub. Install the browsers once with `npx playwright install chromium webkit`.

Use `/gallery.html` for manual UI checks on main, branch previews and local development. Each screen is one card, with its states, player counts and host on the card's own buttons. The toolbar sets every card at once, and **Every variation** lays all the states out side by side. Tagged builds (`RELEASE` set) omit the galleries and their screenshots.

Open `/?scenario=chain&players=3` for the automatic welcome, lobby, four races and cup podium. Each preview race finishes after eight seconds of driving, in running order. The engine scores the full field. The preview restarts after the podium. Add `&track=powder` to watch Snow Cup, or `&intro=0` to start at the grid. A track later in a cup starts the preview on that race with a fresh score.

### Race tours

Open `/gallery-shots.html` to compare the web, Apple TV and Android TV recordings. Click **Race times** for race three or **Standings** to see points count up and the leaders trade places. **Watch finishes** jumps to the final race. For a closer look at the transitions, choose **0.25×** or **0.5×** and click **Results** or **Podium**. The clocks above the videos show elapsed time in each recording. Choose **1×** to restore normal speed.

Each recording uses two autopiloted players and staged finishes. The edit skips from the first race to the end of race three, then to the final. The game calculates the scores and animates the standings. Only Web opens with the welcome screen.

To refresh a recording, build and install the matching TV app on the target first. The web recorder starts its own local server and simulates the relay. The TV commands take a named simulator or emulator. Use an Apple TV simulator at 1080p: recorded in 4K, the races stutter.

```sh
node scripts/film-ui.mjs --tour
node scripts/film-tv.mjs --platform tvos --device "$UDID" --scenario screen-tour --players 2 --track tidepool --seed 6717 --seconds 73 --out scratch/films/tvos.mp4
node scripts/film-tv.mjs --platform androidtv --serial "$SERIAL" --scenario screen-tour --players 2 --track tidepool --seed 6717 --seconds 81 --out scratch/films/androidtv.mp4
```

Check the recording for both the race and the overlays. Trim startup, the early races and idle holds to match the shared `tourChapters` timestamps in `public/assets/shots/manifest.json`. Give `--finish` and `--poster` in seconds from the start of the **edited** video. This example keeps the standings tally and the fades at normal speed.

```sh
npm run bake:screen-tour -- --platform web --input scratch/films/web.mp4 --device Chromium \
  --keep 0.267-2.967,4.3-9.1,9.5-10.9,24.4-25.567,27.1-29.433,43-46.733,48.167-52.034 \
  --finish 12.4 --poster 0.54
```

The bake uses FFmpeg and ffprobe. It replaces that platform's silent H.264 video, JPEG poster and tour entry in `public/assets/shots/manifest.json`. Store ZIPs include only the stills. Tagged releases omit the entire gallery.

## Artwork

Open `/gallery-artwork.html#trophies` to compare the cup drawings on light and dark backgrounds. Select a trophy to open its SVG. **View lobby** shows a partially filled collection. **View podium** lets you change the best human finish. **View finish line** shows the banner from the starting grid. All three previews support one to four players and leave saved progress alone.

Below the trophies, **Podiums** compares the same cup podium with the best human in first through fourth place. Only a human champion receives the cup trophy and three stars. The lobby shows saved progress for every cup.

The finish gates and controller use the same cup drawings in `public/assets/pit-pass/trophies/`. After editing a trophy, run `node scripts/gen-cup-trophies.mjs` to rebuild the gate meshes, then `native/scripts/build-runtime-web.sh` to include them in the browser engine. Use a 200 × 200 viewBox with solid fills and simple strokes. The `data-rim` color sets the edge of the finish plate.

Open `/gallery-artwork.html` to browse the selected gameplay screenshots by biome. On localhost, **Next 10 random screenshots** and **Find new shots** swap in batches prepared in the background. **Find new shots** prioritizes uncaptured combinations of track, split-screen layout and camera angle, using both the saved gallery and local captures. Add the candidates you want and click **Save gallery**.

Saving copies the selected 3840×2160 JPEGs into `public/assets/artwork/` and records the selection in `gallery.json` in that directory. Commit those files to share the gallery. Candidate images remain in `scratch/artwork-candidates/` for local review. Generation uses the Chromium installed by Playwright.

Review the launcher icons, link preview, tvOS Top Shelf and web landing assets at `/gallery-brand.html`. Run `npm run bake:icon` to build the launcher icons, banner, social preview and startup images. The Snow Drift icons and banner use the car renders in `scripts/ui-pass/launcher/` and the Pit Pass wordmark. To refresh the two car renders after a model change, run `blender -b --factory-startup --python-exit-code 1 -P scripts/ui-pass/art.py -- launcher` with ImageMagick installed and the native build ready (its `carpaint_check` prints their skins), then run `npm run bake:icon`. The link preview uses the saved Cove race photograph. To retake the gallery stills, run `npm run bake:stills` (`-- --only <ids>` for some, `-- --out <dir>` for half-size proofs). To recapture the carousel photographs from the game, run `npm run bake:shelf -- --capture` before rebuilding the icons. To replace a screenshot marked **Used in brand assets**, assign another selected gallery ID to the appropriate slot in `SHELF_FRAMES` in `public/shared/artworkManifest.js` and run `npm run bake:shelf`. The bake copies the 4K carousel originals and derives the other sizes and crops from those files.

The gallery also previews the 3000×2000 Tiny Track App Clip header. Run `npm run bake:appclip` to capture the four-player scene at 3:2 with its HUD. The command uses the same emsdk and Filament setup as the web engine build and keeps its capture renderer under `native/build/web-app-clip/`. Copy the baked JPEG to `store/appclip/` in the Paper Balloon Controller repo for App Store Connect.

## Trailer

Open `/gallery-trailer.html` on the dev server to make a new trailer. **10 random clips** picks ten moments (launch, racing, a set piece, a rocket, a hit, a monster truck) on ten tracks. The toggles beside it narrow a batch to some cups' tracks or to some kinds of moment. Each card shows a still of its take with the chosen camera (1P, 2P or 4P split, or the overview of the lead battle) and plays the take live in place, with pause and mute. The game's HUD is off unless a card turns it on. **Add to trailer** puts a take on the timeline as a clip with its own cut. Drag clips to reorder them, and select one to change its start, length, camera, HUD, or whether it dissolves or cuts in from the clip before. A clip's footage is filmed with three seconds to spare at each end, so trimming within that is instant. Under the clips is the song's waveform, so cuts can land on the beat, with where in the song the trailer starts. The preview plays the timeline in the page from each clip's footage (a clip not filmed yet plays live, as its card does), so it follows every change at once, and Undo / Redo (⌘Z / ⇧⌘Z) step through the edits. **Save trailer** writes the trailer, song included, to `scripts/trailer/trailer.json`. Then `npm run trailer` films it in 4K and `npm run trailer:web` makes the copy the welcome board plays, which needs a new file name first (the header of `scripts/trailer/web.js` says where). Everything else stays in `scratch/trailer-studio/`.

## Tech Stack

The engine uses C++17 and the renderer uses C++20. The web apps use vanilla JavaScript and ES modules. The repo's Blender scripts generate the toy-car models. The local server uses only Node.js built-ins.
