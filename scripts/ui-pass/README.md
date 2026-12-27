# Tiny Track Party · Pit Pass artwork and design studies

Open [the local gallery](../../scratch/ui-pass/index.html) in a browser. The [single-file edition](../../scratch/ui-pass/tiny-track-ui.html) includes the images, fonts, trailer and race replay, so it travels on its own. Both outputs live in the ignored `scratch` folder. This directory contains their source. The game loads only the exported artwork. It uses its own live UI and race data.

## Play the browser build

From the repository root run `npm start` and open [the game](http://localhost:4000/) or [keyboard solo](http://localhost:4000/?solo). For the live layouts with sample data, open [the display gallery](http://localhost:4000/gallery.html) or [the controller gallery](http://localhost:4000/gallery-controller.html). A phone on local HTTP can use button steering. Motion sensors require HTTPS.

The game reads the checked-in assets from `public/assets/pit-pass/`. To refresh them after the capture and Blender steps, run `node scripts/ui-pass/export.mjs`.

The playable lobby keeps the join code and all five cups on the left. The host’s selection highlights a row. The automatic camera fills the rectangle above the driver strip. The gallery below preserves the earlier design alternatives, including their progress popups.

## Car renders

To update only the cars, build from the same Blender source as the race models. The menu bake uses 64 sides per wheel. The gameplay GLBs stay unchanged. Both still angles are 1380×876. For the selected car, ImageMagick packs 24 lossless intermediate frames into one 6×4 WebP sheet. Each frame is 625×485, matching the picker’s 125∶97 window. The first frame uses the same camera as the still.

Every car is baked in layers: `body` in white paint, `own` the same with the car's own livery, a white mask of where the player's colour goes on each (`bare` and `0`), and the inks of each of its other skins (`1` to `3`, by its `CAR_SKINS` row). `public/shared/carArt.js` multiplies the colour and the inks in, and each TV app does the same in its `PitArt`. So a new colour needs no bake, and a new skin or a changed car needs this one. The skins come from `native/libttp-runtime/ttp/car_skins.h`, printed by the native build's `carpaint_check`: build that first (`npm run test:native -- -R carpaint`).

```sh
blender -b --factory-startup -t 6 --python-exit-code 1 -P scripts/ui-pass/art.py -- cars
node scripts/ui-pass/export.mjs --cars
```

## Track and cup miniatures

The display and controller load the upcoming track by ID. The five cup scenes and the 20 tracks share the Studio lights, circular road and platform. `track_scenes.py` records the selected landmarks and their poses. `art.py` builds the road and smaller details such as the lighthouse, ski gates and mine cart. The export produces transparent 800 × 708 WebPs.

Run these commands from the repository root to refresh just the miniatures. After the first bake you can rerender a single job such as `track-driftwood` or `platform0` and repeat the export. Platform numbers follow the cup order in `public/shared/tracks.js`.

```sh
blender -b --factory-startup -t 6 --python-exit-code 1 -P scripts/ui-pass/art.py -- tracks platform0 platform1 platform2 platform3 platform4
node scripts/ui-pass/export.mjs --miniatures
```

## Offline comparison

**Pit Pass** opens the fifth round. All 40 big-screen and 48 phone views use cool whites, flat controls and dark lettering. Each cup has its own round platform with the game's scenery. The car picker uses softly lit renders of the four game models.

**Previous** opens Pit Pass v4 with track photographs. **Compare** puts it beside this revision. The two selectors also offer the game as it appeared at capture time, the earlier Pit Pass rounds and Night Rally. Every review choice is local.

- **Title** has seven photographs from the browser game. The **Photo** selector changes the shot on the title and phone welcome screens. Riptide is the default.
- **Lobby** frames the race with a light course strip and a single roster. **Lineup** keeps the code on the left, the route at the top and the cars along the bottom. **Paddock** groups the code and roster together and gives the course maps more room. Both use the seat number for player colour. Check cup progress with the star count and press Escape or Close to return.
- **Cars** shows the whole roster. Their paint and decals follow them into the lobby, race panels and results.
- **Cups** keeps the two rows from Night Rally. **Cup art** switches between **Round platforms**, **Earlier miniatures** and **Track views**, preserving your selected cup. In **TV + phone**, you can change the lobby layout independently.
- **Settings** anchors the heading and Done at opposite ends of the column. The steering and TV choices occupy the middle.
- **Items** and **Replay** put the larger item directly beneath the white driver plate, including on the left margin in a two-player race. An empty slot has a translucent fill and a dashed outline. The item appears on solid white. Nearby driver tags move clear of the slot.
- **Controls** uses blue for steering, lavender for items and coral for braking. Settings shows the controls in the same colours.
- **Podium** pairs each of the top three cars with its own step, name and score. The remaining five places and scores stay visible below. **Final** shows the personal result after the big-screen reveal.

## What to try

- Use **TV + phone** to see how the two devices work together. Choose a car, try the cups and see how a locked cup explains itself. The replay always switches to the recorded Riptide field. The phone mirrors the first driver's inputs. The two finish examples use the big screen's standings to show the matching personal result.
- Open **Compare** and choose any two versions. On **Replay**, try the first item boxes around 5.8 seconds and the lighthouse bend towards the end. Use **All screens** for the separate host and guest paths, recovery, feedback, credits and other circuits.
- Look at Powder, Ribbon and a four-way race in turn. Two players use the side margins for instruments. Three players get a map and the human positions in the unused quadrant. Four use compact corner instruments. These proposals leave the camera viewports alone.

| Key | Action |
| --- | --- |
| 1 / 2 / 3 | Game / Pit Pass / Previous |
| Left / right | Step through the screen list or the six paired examples |
| G | Browse all screens |
| T | Toggle TV and phone together |
| C | Compare designs |
| F / Escape | Focus on the preview / exit focus |
| ? | Show the guide |

The join and reclaim codes are demo labels. The info board links to the real privacy and imprint pages. Name entry, car and race picks, settings, button presses, pauses and the feedback form are local examples. The study has no relay, motion permission request, app install, OS sharing or feedback submission. The race is recorded. Browser layout checks do not establish native TV performance, overscan or physical touch comfort.

## Rebuild

The cup selector, lobby, unlock guide and standings share these platforms. The scenes combine meshes from `public/assets/toycar` with details modelled for the miniatures.

| Cup | Scene | Landmarks |
| --- | --- | --- |
| Beach | Beach tour | Trawler, pirate ship, lighthouse and lifeguard tower |
| Snow | Snow tour | Snowman, cocoa hut, penguin and avalanche sign |
| Backyard | Windmill village | Windmill, church and cottages |
| Canyon | Desert butte | Sandstone butte, spires and cacti |
| Playroom | Toy town | Wind-up robot, dice and block towers |

With the earlier captures in place, rebuild only these images and the two galleries from the repository root.

```sh
blender -b --factory-startup -t 6 --python-exit-code 1 -P scripts/ui-pass/art.py -- platform0 platform1 platform2 platform3 platform4
node scripts/ui-pass/build.mjs
node scripts/ui-pass/build.mjs --portable
```

### Full build

Use the project's Node version, Playwright Chromium, Blender with Cycles, ImageMagick and FFmpeg with libx264. Run from the repository root. The art pass uses a fresh headless Blender scene and the checked-in toy kit. No new dependencies are needed in the game.

```sh
npm run setup
node scripts/ui-pass/capture.mjs
node scripts/ui-pass/welcome.mjs
node scripts/ui-pass/scenery.mjs
blender -b --factory-startup -t 6 --python-exit-code 1 -P scripts/ui-pass/art.py --
node scripts/ui-pass/film.mjs
node scripts/ui-pass/build.mjs
node scripts/ui-pass/build.mjs --portable
```

For layout or gallery changes only the two build commands are needed once the captures and artwork exist. The capture script also accepts a key such as `tv-lobby-cup` or `phone-settings`. The film script stages JPEGs in `scratch/ui-check/frames`.

## Verify

```sh
node scripts/ui-pass/check.mjs --audit --variants --hud --interact --portable
node scripts/ui-pass/check.mjs --audit --variants --hud --interact --portable --webkit --quiet
npm test
```

The check takes a screenshot of each of the two latest proposals under `scratch/ui-check/` unless given `--quiet`. Add `--pit` for only the latest revision, or screen keys or a device (`tv` or `phone`) to narrow the captures. Use `--full` for the whole gallery window. The audit checks for unintended lighting, dark backgrounds and low-contrast text on flat fills. It verifies the car and landmark artwork against the gallery assets. It does not measure colours in photographs or video. The HUD check measures all driver tags and item slots against the recorded race.

## Scope of the comparison

The catalog picks the display scenarios to compare. The build checks that it covers the controller gallery, then adds phone orientation, permission, recovery and guest examples, three-player racing, points before the cup tally and the license text. Development instruments are outside the player journey. Current uses local browser captures plus the repository's tvOS info image. The credit list uses the web catalogue. The Android and Apple TV packages still maintain their own notices.

Pit Pass uses HUD-free race screenshots from the checked-in engine. `welcome.mjs` fixes the simulation frame and uses the game's artwork camera for each photograph. The lobby shots come from the game's own demo camera. `scenery.mjs` frames landmarks in Cove, Powder, Ribbon, Gulch and Skysnake. `art.py` renders both sides of each car for the podium so decals read correctly. `illustrations.mjs` supplies the flat trophy and the earlier illustrated cars and cups.

For the replay, two runs of the same seed step at 60 Hz. The capture checks the field at every step. One encoded video carries the original and clean frames together. The proposals draw over the latter with recorded player, position, item and steering data. There is no new runtime geometry or lighting in the game.
