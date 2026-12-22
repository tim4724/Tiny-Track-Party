# The cinema trailer

73 seconds, 24 fps, up to 3840x2160. Four friends on a sofa: Mia is second on the last lap, her thumb over ITEM, and we rewind to how the evening began. One rocket decides it.

`npm run trailer` is the other one: gameplay only, for the welcome board (`scripts/trailer/`).

**It is one real race**: Tidepool, seed 597, autopiloted, stepped at 240 Hz. No game event is staged. The montage (w1 to x8) comes from other real races. Film-only: the golden hour, the fire, smoke and sparks, and the room.

**The race belongs to the engine it was filmed on** (`505539da`). A change to the sim, the bots or the track deals another race, and every race second in `shots-hero.mjs`, `plates/src/plan.mjs` and `sound/build.py` is then wrong. Re-render on that commit, or find a new race with `search.mjs` and `score.mjs`.

## The cast

Mia: seat 0, red, Bolt. Theo: seat 1, purple, Rumble. Ava: seat 2, green, Dash. Leo: seat 3, blue, Carve.

## Making it

From the repo root, in this order. Everything written is git-ignored.

```bash
node scripts/film/mkedit.mjs                 # edit.json: every shot's length and what it is
bash scripts/film/dusk/build.sh              # the film engine: a patched COPY of native/
node scripts/film/plates/src/race.mjs        # the race as numbers
node scripts/film/plates/src/phones.mjs      # the phones' screens, and the telemetry the hands follow
node scripts/film/plates/src/tv.mjs          # the TV's picture
node scripts/film/plates/src/tv.mjs b5 --scale 2 --out tv-4k   # b5 pushes into the screen
node scripts/film/film.mjs scripts/film/shots-hero.mjs       # the game shots
node scripts/film/film.mjs scripts/film/shots-montage.mjs
python3 scripts/film/room/logotrace.py       # the wordmark as outlines
python3 scripts/film/room/tvmix.py           # the finale's TV
blender -b --factory-startup --python-exit-code 1 -P scripts/film/room/shots.py -- final   # the room: hours
python3 scripts/film/sound/build.py          # stereo and 5.1
python3 scripts/film/cut/conform.py --strict # grade, fire, titles, sound: the film
python3 scripts/film/cut/flashes.py scripts/film/cut/trailer.mp4
```

4K: `--scale 2` for `film.mjs`, `uhd` for the room, `--scale 2 --master` for `conform.py`.

Needs a Mac (Cycles on Metal, the `aac_at` encoder), Blender 5.3, ffmpeg, emsdk with the pinned Filament SDK, and Python with numpy, scipy, numba, OpenCV, Pillow and soundfile.

Manuals: the header of `film.mjs` (cameras), `room/README.md`, the headers of `sound/build.py` and `cut/conform.py`.

## The hits

Sound, picture and room share these frames. Move one and all three follow by hand.

| What | Shot frame |
|---|---|
| Title: YOUR PHONE IS THE / CONTROLLER | b3+10 / b3+30 |
| GO | b6+0 |
| Mia flattened | c3, race second 8.617 |
| Title: 1 TO 4 / PLAYERS | c8+4 / c8+7 |
| The tap | d3+8 |
| The rocket ignites | d4+2 |
| **The hit, the music's drop** | d6+20 |
| Mia, then Theo, on the line | d9+20, d9+45 |
| MIA WINS | e1+0 |
| New game | e2+26 |
| The cars leave the TV | e3+30 |
| They land: Mia, Theo, Ava, Leo | e3+58, 62, 66, 70 |
| The logo lands | e4+10 |

A beat is 10 frames (144 bpm). Cuts sit on beats.

## Rules

- On-screen text is the two titles, the logo and the web address. No slogans.
- Sounds are physical, never jingly or cartoonish.
- People are glove hands in the player's colour. No faces, no arms.

## Before it is shown

- **Credit**, wherever it is published, because the film does not carry it: "Vivacity" by Kevin MacLeod (incompetech.com), licensed under Creative Commons: By Attribution 4.0. Edited.
- `flashes.py` is a rough check, not the certified flash test a cinema or broadcaster asks for. The push into the TV at GO passes narrowly.
- Store previews may have to show the game as it is: cut those without the film-only light, fire and room.
