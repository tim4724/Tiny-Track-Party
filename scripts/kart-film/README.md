# The kart racer trailer

60 fps, 3840x2160: a race on the beach, the phone that joins by QR code, steering by tilt, four players, trouble, the worlds, the finish, where to play. Real time, the game's own sound, one song. Beside it, the studio it was cut in: a page with several clips for every part.

Two cuts, each with its own `cut.txt`:

- **`studio/master2/`, the current one**: 42.25 s to "Vivacity". It takes four clips from the first (join-a, tracks-c, finish-d, where-a).
- `studio/master/`, the first: 44.4 s to "Glitter Blast".

`../film/` is the older, cinematic one. `../trailer/` films the welcome board's.

**These files run from `scratch/`, not from here.** They are the ones that made the film, unchanged, and their paths say so. From the repo root:

```bash
mkdir -p scratch && cp -Rn scripts/kart-film/studio scripts/kart-film/kart scratch/
```

**The races belong to the engine they were filmed on** (`c91902ef`). A change to the sim, the bots, a track or its scenery deals other races or other pictures. Remake it on that commit.

## What is not in git

- Every frame, clip, sound and film. The scripts make them again; keep the masters somewhere safe.
- **The 720p review clips** of both cuts (`scratch/studio/clips/<id>/v.mp4`, `a.wav`). `master.mjs` takes the sound and the plan from them, and the checks compare against them. `source` in each `clip.json` says how each was made.
- The songs are the game's own, in `public/assets/audio/music/`.

## The first cut

S = `scratch/studio`, M = `S/master`, W = `M/work/<clip>`.

1. The film engine: `bash scratch/kart/dusk/build.sh`.
2. The review clips, by the `source` line of each `S/clips/<id>/clip.json`.
3. The Blender queue, left running: `S/master/farm.sh`. It runs the jobs put into `M/queue/<priority>-<name>.sh`, one at a time; make `M/queue`, `queue/done` and `queue/log` first. A job that exits 75 is not finished and runs again. Move a job in, never write it there. Stop: `touch M/queue/STOP`.
4. The clips in 4K, into `M/clips/<id>/`:

| Clip | How |
|---|---|
| start-d, trouble-b, end-a | `M/work/remake.txt` |
| tracks-c | `node scratch/kart/film.mjs S/crew-worlds/tc.mjs --scale 2 --lanes 1 --out W/out`; from S: `python3 master/work/tracks-c/make.py` |
| join-a | `bash W/remake.sh` |
| steer-f | `node W/plates/src/race.mjs steer-f --from 59 --to 334`, `node W/plates/src/phones.mjs steer-f`; queue `W/sub/5-steer-f-room.sh`; `python3 W/comp.py steer-f --range 59:334`; `bash W/deliver.sh` |
| together-b | `node W/plates/src/tv.mjs tb --scale 2 --out tv-4k --to 276 --lanes 1`; queue `W/render.sh`; `python3 W/assemble.py` |
| finish-d | `node W/plates/src/tv.mjs --scale 2 --out tv4k --lanes 1`; queue `W/render-room.sh`; from S: `python3 master/work/finish-d/scripts/room4k.py`, then `make.py` beside it |
| where-a | `node W/scripts/lobby-join-b.mjs join-b --n0 19`; `node W/scripts/chrome.mjs`; queue `W/scripts/5-where-a-wa2.sh` and `-wa3.sh`; `python3 W/scripts/assemble.py` |

   together-b and where-a (`W/crew`) take the phones' screens and `telemetry.json` from `S/crew-room/plates`: link or copy them into their `plates/` once `crew-room/plates/src/phones.mjs` has run.

5. The titles: `node M/work/titles/type.mjs`, `python3 M/work/titles/titles.py`.
6. The film: `node M/master.mjs`. `cut.txt` is the chosen cut, `review-plan.json` the plan it must give; it stops if they differ.
7. The checks: `M/work/film/check.py`, `titles.py`, `sound.py`, and a `check.py` with most clips.

A race replays exactly, except for the flags on Riptide: they load in one of two flutter phases. `remake.txt` says how to tell.

## The current cut

M = `S/master2` from here on; the rest as above. Steps 1 and 2 first, for this cut's nine clips, and join-a, tracks-c, finish-d and where-a in 4K, copied with their titles from `S/master/clips` and `S/master/titles`.

1. Link or copy what two rooms take from their review clips: `S/crew-steer-g/plates` (`phone-mia/`, `src/races/`, the `.json` files) into `M/work/steer-g/plates/`, `S/crew-room/plates` (`phone-*/td`, `src/races/`, the `.json` files) into `M/work/together-d/plates/`. Make `M/work/steer-g/tmp`.
2. `bash M/work/film-game.sh` films the game and the TV pictures in 4K. Then `node M/work/build-game.mjs` makes start-a, trouble-f and end-e, and `check-game.py` compares them. steer-g films only the frames the film uses; the room wants the few before and after them too, so copy those from the 1080p plates.
3. The titles: those of steer-g and together-d are steer-f's and together-b's from `S/master/titles`; end-e's come from `type.mjs` of the first cut, its `type/` linked beside `M/work/titles/titles.py`, and that script.
4. The Blender queue: `M/farm.sh`, with `5-steer-g-room.sh` and `5-together-d-room.sh` from their `M/work/` folders in `M/queue`. Keep its process id in `M/farm.pid`.
5. `bash M/finish.sh` waits for both rooms, composes them, cuts the film, runs the checks and makes the poster and the small copy. The film check reads the studio's own 720p render of the cut, `M/review-720p.mp4`.

Needs a Mac (Cycles on Metal), Blender 5.3, ffmpeg, emsdk with the pinned Filament SDK, and Python with numpy, scipy, OpenCV, Pillow and librosa.

## The studio

`node scratch/studio/server.mjs` serves it on port 4877 (`--port` for another). It lists the clips it finds in `S/clips/`; a clip is a folder with `v.mp4`, `a.wav`, `poster.jpg` and `clip.json`, checked by `check-clip.mjs`. The choice is one `TTP1...` line, which `--render` turns into a film.

## Wherever the film is shown

The line in the cut's `CREDIT.txt` goes with it. The current one:

> "Vivacity" by Kevin MacLeod (incompetech.com), licensed under Creative Commons: By Attribution 4.0, https://creativecommons.org/licenses/by/4.0/. Edited.
