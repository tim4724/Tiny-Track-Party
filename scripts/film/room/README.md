# The living room

`lib.py` is the library, `living.py` the furniture and light, `hand.py` the glove (implicit surface, mesher, thumb solver), `geo.py` shapes and materials, `look.py` the look-dev stills in `look/`. Metres, X right, Y toward the TV, Z up. Run from the repo root, always with `--factory-startup --python-exit-code 1`; the glove mesh is cached in `cache/` and rebuilt when `hand.py` changes.

    blender -b --factory-startup --python-exit-code 1 -P scripts/film/room/look.py -- final macro

## A shot

```python
import sys; sys.path.insert(0, 'scripts/film/room')
from lib import *
R = Room()                                   # wipes the file, builds everything, ~3 s
R.shot('d3', 20)                             # frames 0..19; TV and phones on plates/<...>/d3
for q in ('theo', 'ava', 'leo'): R.phones[q].away()
p = R.phones['mia']
p.pose((0, -.35, .78), tilt=-4, pitch=38, frame=0); p.pose((0, -.35, .78), tilt=3, pitch=38, frame=19)
p.thumb('left', 'hover', 0); p.thumb('left', 'press', 8, ease='LINEAR'); p.thumb('left', 'press', 12); p.thumb('left', 'hover', 19)
R.key((-.40, -.55, 1.15), (-.05, -.35, .78), 1.6, (1, .80, .62), .25)
R.camera([(0, dict(loc=(.055, -.60, .985), look=(-.026, -.345, .778), lens=50, fstop=8)), (19, dict(loc=(.02, -.55, .93)))])
settings('final'); R.render(skip=True)       # room/out/d3/00000.png...
```

Animate after `R.shot` (it sets the range), and after `p.breathe` do not move the phone's parent.

| Call | What it does |
|---|---|
| `R.shot(id, frames, tv=, phones={'mia': dir})` | Range and plates. A missing plate folder stops the render. |
| `R.tv.show(dir, frames)`, `R.phones[p].screen.show(...)` | `frames`: None = film frame n shows file n; an int = that still; a function film frame -> file number (hold, retime). |
| `screen.key_power(f, 0..1)`, `screen.key_flash(f, 0..1)` | A screen waking; the TV flaring white. |
| `screen.spill`, `screen.hdr` (`.outputs[0].default_value`) | Light thrown into the room (TV 4.5, phone .8); the ceiling on white (below). |
| `phone.pose(loc, tilt, pitch, yaw, frame, ease)` | `tilt` = steering, + clockwise as the player sees it (right). `pitch` 0 upright, 90 flat on its back. |
| `phone.lie((x, y, TABLE[2]), yaw)`, `phone.hold(on, frame)`, `phone.away()` | On the table without hands; hands on or off; out of the shot (also saves time). |
| `R.row(spacing, y, z, pitch, fan)` | The four side by side. Neighbouring cuffs touch at .345 once the phones tilt toward each other; use .37 for hard tilts. |
| `phone.breathe(f0, f1, amount, seed)` | Small hand-held life on top of the keys. |
| `phone.thumb(side, pose, frame, flex, ease)` | `'rest'`, `'hover'`, `'press'` or `(u, v, lift_mm)`: any point of the plate from its top left. The solver bends the three joints; lift -.7 is firm contact. ITEM = left thumb. Theo's New game is about `(.42, .80, -.7)`. |
| `phone.left.offset(mm, degrees, frame)` | Moves the whole hand on the phone: arriving, loosening. |
| `car.pose((x, y, z), yaw, frame, pitch, roll, spin, steer)` | `R.cars[p]`, hidden until `car.show(True)`. Yaw 0 drives toward the sofa and the camera; 180 toward the TV. `spin` = metres rolled, `steer` + right. z = `TABLE[2]` on the table. |
| `R.camera([(frame, {loc, look, lens, fstop, focus, roll})...], ease=)` | A smooth spline baked per frame. Missing keys carry on; `look` and `focus` take a point, a phone or a car. `ease=False` keeps speed at the ends, for a move that runs through the cut. |
| `R.key(loc, aim, watts, colour, size)` | A soft light for one shot. Needed on close hands (about 1.5 W) and on the cars (9 W warm from front left plus 2.5 W cool from the right, see `look.py`). |
| `R.props['bowl']`, `['mugs']` | Empties at the origin: set `.location` to push the snacks aside. |
| `R.render(frames, out, step, skip)` | One PNG a frame. |

Macro f-stops are 7 to 9 (real scale, so depth of field is shallow), room shots 1.8 to 4.

## Why it is set up like this

- **Cycles, not EEVEE.** EEVEE does not light the room from an emissive picture, and here the TV and the phones are the light. `final` is 40 samples plus OpenImageDenoise; expect 6 to 7 s a frame at 1080p for room shots, up to 12 s for hand macros, and 21 to 23 s at `uhd` (24 samples) while other agents use the GPU. The seed stays fixed: animated, the denoised walls shimmer more.
- **Screens go through the inverse of AgX** (`AgX Base sRGB` as the plate's colour space), so a plate comes back as itself. Do not add a look, exposure or gamma to the scene, or that breaks: grade in the edit.
- **White is capped** (`hdr`), because uncapped it is 16 times mid grey and eats thin letters in blur and depth of field. On the TV white lands near 240. Strong cyans come back a little less saturated. For b5, where the picture must match the next cut, dissolve to the raw plate over the last 2 or 3 frames.
- To fill the frame exactly with the TV: camera at `(TV_AT[0], TV_AT[1] - TV_SIZE[0] * lens / 36 - .002, TV_AT[2])`, looking at `TV_AT`.

## The film's shots

`shots.py` directs every room shot of `edit.json` (one function each), `rig.py` holds the animation helpers, `finale.py` runs e3 and e4 as one take on shared frames. `tvmix.py` writes the TV pictures of the finale to `cache/` (win board, white, golden road, sunset): run it again when the e3 or e4 plates change. `logotrace.py` turns the wordmark svg into `cache/logo.json` and `logo.py` builds the 3D logo from it: run the first again when the svg changes. `probe.py` renders single test frames and prints where cars, phones, hands, logo and TV sit in the frame.

`thumb_light` is the one light of a5, d2 and d3: AgX turns a bright red to pink, so the room and the white pad give little there and a warm key does the work. d2 and d3 share one camera line (`tap_cam`) and one thumb position (`HANG`): change them together, and a5 with them.

`bare_wall` pushes the window, shelves and poster outwards in b3 and c8 only, so the titles have a clean wall. `R.shutter` sets a shot's motion blur (e3 and b3 use a short one).

    python3 scripts/film/room/tvmix.py
    blender -b --factory-startup --python-exit-code 1 -P scripts/film/room/shots.py -- final a3 a5 [--range 0:20] [--step 4] [--skip] [--out dir]

`out/` is shared by all qualities: render another quality to its own `--out`, or clear the folder before `--skip`.
