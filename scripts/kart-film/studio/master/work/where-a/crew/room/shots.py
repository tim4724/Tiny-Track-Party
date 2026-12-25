# The room crew's shots, animated. From the repo root:
#   blender -b --factory-startup --python-exit-code 1 -P scratch/studio/crew-room/room/shots.py -- [preview|final|uhd] [ids...]
#       [--step 2] [--range 0:20] [--frames 0,50] [--skip] [--samples 12] [--scale 50] [--out dir]
# Frames go to room/out/<id>/00000.png, numbered like the film's frames of the shot. Lengths come from ../edit.json.
# People on a sofa enjoying a game: small eased moves, nothing thrown (BRIEF.md). [moves] lines print the speeds.
import sys, os, json, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from lib import *
from rig import *

FILM_EDIT = json.load(open(FILM + '/edit.json')); EDIT = {s['id']: s for s in FILM_EDIT['shots'] }
SOFT = (1, .95, .88); WALL = L.WALL_Y; GLASS = TV_AT[1] - .002
X = dict(mia=-.525, theo=-.175, ava=.175, leo=.525)                    # their places on the sofa
# everybody holds the phone a little differently: height, pitch, tilt at full lock, how late the hands follow (frames)
WHO = dict(mia=(0, 24, 11, 0), theo=(.012, 27, 9.5, 3), ava=(-.006, 22, 12, 1.5), leo=(.006, 25, 10.5, 4))

def only(R, *who):
    for q, p in R.phones.items():
        if q not in who: p.away()

def bare_wall(left, right):
    """The words stand on this wall: window, shelves and picture move out of their way, pennants and ceiling up out of the picture."""
    bpy.context.view_layer.update()
    for o in list(bpy.data.objects):
        if o.parent: continue
        n = o.name.split('.')[0]
        if n in ('cable', 'pennant', 'ceiling', 'soft top'): o.location.z += .75; continue
        if n.endswith(' wall'): o.scale.z = 1.3; continue
        c = o.matrix_world @ (sum((Vector(b) for b in o.bound_box), Vector()) / 8) if o.type in ('MESH', 'CURVE') else o.matrix_world.translation
        if c.y < WALL - .3 or c.z < .6 or n.startswith(('back wall', 'ceiling', 'tv', 'side wall')): continue
        if c.x < -1.2: o.location.x -= left
        elif c.x > 1.25: o.location.x += right

def straight(w, v, x=0.0, z=TV_AT[2], lens=26, fstop=16, focus=1.6):
    """A camera that looks straight at the wall, so the TV stays an upright rectangle: w = its share of the frame width,
    v = its middle in the frame height, x and z = where we stand. w 1, v .5: the TV is the frame."""
    D = TV_SIZE[0] * lens / 36 / w; loc = Vector((x, GLASS - D, z))
    return dict(loc=loc, look=loc + Vector((0, 1, 0)), lens=lens, fstop=fstop, focus=loc + Vector((0, min(focus, D), 0)), shift=v - .5 + (TV_AT[2] - z) / D * lens / 20.25)

def between(a, b, e, **k):
    """From one straight() to another, growing at an even rate: a and b = (w, v, z)."""
    return straight(math.exp(math.log(a[0]) * (1 - e) + math.log(b[0]) * e), a[1] * (1 - e) + b[1] * e, z=a[2] * (1 - e) + b[2] * e, **k)
FULL = (1.003, .5, TV_AT[2])          # a hair more than the frame: its edge pixels would mix with the TV's black rim
ease = lambda f, a, b, e='io5': float(EASE[e](min(1, max(0, (f - a) / (b - a)))))

def hand_light(R, x, y, z, w=1.0): R.key((x - .42, y - .47, z + .39), (x, y, z), .8 * w, SOFT, .30)

def friends(R, n, ids, y, z, lock=1.0, off=0, close=1.0):
    """All four in their places, each steering their own race; lock: more tilt where the race asks for little; close: how near they sit."""
    for i, q in enumerate(PLAYERS):
        dz, pitch, deg, lag = WHO[q]
        h = Held(drive(steering(ids, q, .08, lag), (X[q] * close, y - .02 * (i in (0, 3)), z + dz), pitch, -X[q] * 16, deg * lock), seed=20 + i * 7, off=off)
        phone(R.phones[q], n, h)
    hand_light(R, 0, y, z, 2.6)

def spot(w, v, z, lens, d, vp):
    """Where a phone must be to stand d metres before a straight(w, v, z=z, lens=lens) camera with its middle at vp of the frame height -> (y, z)."""
    D = TV_SIZE[0] * lens / 36 / w
    return GLASS - D + d, z - (vp - v - (TV_AT[2] - z) / D * lens / 20.25) * d * 20.25 / lens

# ---- the shots ---------------------------------------------------------------

def press(R, n):
    """Mia's thumb comes down on ITEM (contact on 25, the rocket leaves on the TV in that frame). Close: the button is the subject."""
    from mill import windmill; windmill()
    only(R, 'mia'); at = (0, *spot(.50, .285, 1.05, 30, .40, .735))
    give = lambda f: ease(f, 24, 31) * (1 - ease(f, 31, 50, 'io')); away = (.02, .96, 10); hit = (.16, .92)          # from below, so that the word ITEM stays readable, as in finish-d
    phone(R.phones['mia'], n, Held(drive(steering('press', 'mia', .13), at, 24, 0, 11, lambda f: dict(loc=(0, -.004 * give(f), .005 * give(f)), pitch=1.6 * give(f))), seed=6, live=.8),
          left=T((0, away), (7, away), (17, (hit[0] - .02, hit[1] + .01, 18)), (21, (hit[0] - .01, hit[1], 18)), (25, (*hit, -.7), 'i2'), (34, (*hit, -.7)), (48, (.12, .88, 11))), right=T((0, (.98, .90, 8))))          # the right thumb rests beside BRAKE, as in the steering shots
    hand_light(R, *at); camera(R, n, lambda f: straight(.50 + .006 * f / n, .285, z=1.05, lens=30, focus=.45))

def duo(R, n, P, w, v, light=2.0, z=1.06):
    """Two friends side by side under the board, everybody else out of the picture. P: who -> state(f)."""
    only(R, *P); R.tv.show(f"{FILM}/plates/tv/{R.id}", lambda f: max(0, f) + 45)          # the board has been up full frame for .7 s already
    for i, (q, b) in enumerate(P.items()): phone(R.phones[q], n, Held(b, seed=50 + i * 7))
    hand_light(R, 0, P0[0], P0[1], light)
    camera(R, n, lambda f: straight(w + .010 * f / (n - 1), v, z=z, lens=30, focus=.62))
P0 = spot(.50, .30, 1.06, 30, .60, .745)

def fa(R, n):
    """Theo first, Mia second, both in the picture: his phone goes up a few centimetres, hers sinks."""
    from mill import windmill; windmill()
    for o in bpy.data.objects:
        if o.name.split('.')[0] == 'knob': o.hide_render = True          # two of them peeped over the lower phone
    for o in L.PROPS['ship'].children_recursive: o.hide_render = True          # its masts stood on Theo's glove
    y, z = P0; up = lambda f: ease(f, 18, 74); show = lambda f: math.sin(math.pi * 2 * ease(f, 92, 170, 'io')); sag = lambda f: ease(f, 30, 112)
    duo(R, n, dict(mia=lambda f: dict(loc=(-.18, y, z + .010 - .034 * sag(f)), pitch=21 + 10 * sag(f), tilt=1 + 5 * sag(f), yaw=5),
                   theo=lambda f: dict(loc=(.18, y, z - .008 + .044 * up(f)), pitch=27 - 9 * up(f), tilt=-1 - 5 * up(f) + 2.5 * show(f), yaw=-4 - 2 * up(f))), .50, .30)

def fb(R, n):
    """First and second: Theo turns his phone a little to Ava. Ava does not move at all."""
    from mill import windmill; windmill()
    for o in bpy.data.objects:
        if o.name.split('.')[0] == 'knob': o.hide_render = True          # two of them peeped over the lower phone
    y, z = P0; turn = lambda f: ease(f, 20, 78)
    duo(R, n, dict(theo=lambda f: dict(loc=(-.18 + .020 * turn(f), y, z + .024 * turn(f)), pitch=24 - 4 * turn(f), tilt=0 + 7 * turn(f), yaw=4 - 20 * turn(f)),
                   ava=lambda f: dict(loc=(.185, y, z), pitch=23, tilt=-1, yaw=-5)), .50, .30)

def fc(R, n):
    """All four results on the TV and on the phones; one after the other the phones go down towards the table."""
    from mill import windmill; windmill(x=-4.44, k=.55)          # seen from further back: a step to the left keeps its sails clear of the bar
    for o in bpy.data.objects:
        if o.name.split('.')[0] == 'knob': o.hide_render = True          # they peeped out between the gloves
    R.tv.show(f"{FILM}/plates/tv/{R.id}", lambda f: max(0, f) + 45)
    y, z = spot(.46, .33, 1.10, 26, .98, .775)
    for i, q in enumerate(PLAYERS):
        dz, pitch, _, _ = WHO[q]; a = 34 + (14, 0, 7, 21)[i]; down = lambda f, a=a: ease(f, a, a + 74)
        phone(R.phones[q], n, Held(lambda f, q=q, dz=dz, pitch=pitch, down=down: dict(loc=(X[q] * .985, y, z + dz - .050 * down(f)), pitch=pitch + 15 * down(f), tilt=0, yaw=-X[q] * 16), seed=70 + i * 7))
    hand_light(R, 0, y, z, 2.6)
    camera(R, n, lambda f: straight(.46 + .012 * f / (n - 1), .33, z=1.10, lens=26, focus=1.0))

def row(R, n, id, cam, lens=26, d=1.0, vp=.884, lock=1.15, close=1.0, thumbs={}, light=2.6, more={}):
    """All four before a straight() camera cam = (w, v, z), d metres away, vp of the frame height down, each steering their own race."""
    y, z = spot(*cam, lens, d, vp)
    for i, q in enumerate(PLAYERS):
        dz, pitch, deg, lag = WHO[q]
        h = Held(drive(steering(id, q, .08, lag), (X[q] * close, y - .02 * (i in (0, 3)), z + dz), pitch, -X[q] * 16, deg * lock, more.get(q)), seed=20 + i * 7)
        phone(R.phones[q], n, h, **thumbs.get(q, {}))
    hand_light(R, 0, y, z, light)
def tap(f, at=(.23, .70)):
    """The left thumb on ITEM, contact on frame f."""
    u, v = at; away = (.10, .82, 8)
    return dict(left=T((0, away), (f - 22, away), (f - 9, (u - .03, v + .02, 20)), (f - 5, (u - .01, v, 20)), (f, (u, v, -.7), 'i2'), (f + 9, (u, v, -.7)), (f + 24, (.13, .79, 11))))
DRIFT = dict(mia=(25, 35), leo=(84, 94))          # down, up: the pads of crew-steer/together-b's phone plates are dark in these frames
def drift_tap(d, e, at=(.80, .555), rest=(.90, .83, 7)):
    """The right thumb lifts off its rest, comes down on BRAKE, and is gone again before the kart slides (crew-steer's)."""
    u, v = at; return T((d - 27, rest), (d - 11, (u + .015, v - .03, 27)), (d - 6, (u + .01, v - .02, 26)), (d, (u, v, -.7), 'i2'), (e, (u, v, -.7)), (e + 7, (u + .02, v + .02, 20)), (e + 28, rest))
def nudge(d, e):
    """What the tap does to the phone: it gives a little under the thumb."""
    g = lambda f: ease(f, d - 1, d + 5) * (1 - ease(f, e, e + 18, 'io')); return lambda f: dict(loc=(0, -.002 * g(f), -.0025 * g(f)), pitch=1.0 * g(f))
REST = (.485, .560, 1.08)               # the TV under its title, room below for four pairs of hands

def outside(name, x): return next(o for o in bpy.data.objects if o.name.split('.')[0] == name and abs(o.location.x - x) < .01)
def stand(o, cam, px, foot, wide=None, of=None, turn=None):
    """Something outside goes where a straight(cam) sees it stand at px, foot of 1280x720, wide pixels across (of = the part that is measured). turn: its front (+X) to us and that many degrees to our right."""
    w, v, z = cam; D = TV_SIZE[0] * 26 / 36 / w; k = 1280 * 26 / 36; eye = GLASS - D; h0 = v * 720 + (TV_AT[2] - z) * k / D; hills = [h for h in bpy.data.objects if h.name.split('.')[0] == 'hill']; spots = []
    bpy.context.view_layer.update()
    for i in range(80):                                     # along that line of sight: where the ground is seen at foot
        y = 6.0 + .1 * i; d = y - eye; x = (px - 640) * d / k
        t = [h.matrix_world @ p for h in hills for ok, p, _, _ in [h.ray_cast(h.matrix_world.inverted() @ Vector((x, y, 9)), Vector((0, 0, -1)))] if ok]
        if not t: continue
        g = max(p.z for p in t); at, to = Vector((0, eye, z)), Vector((x, y, g + .06)); seen = (to - at).length
        if not any(ok and (h.matrix_world @ p - at).length < seen - .05 for h in hills for q in [h.matrix_world.inverted()] for ok, p, _, _ in [h.ray_cast(q @ at, q @ to - q @ at)]): spots.append((abs(h0 - (g - z) * k / d - foot), x, y, g, d))
    e, x, y, g, d = min(spots)
    if turn is not None: o.rotation_euler.z = math.atan2(eye - y, -x) + math.radians(turn)
    if wide: size = 2 * max(max(abs(c[1]), abs(c[2])) for c in of.bound_box) * of.matrix_world.to_scale().x; o.scale = [a * wide * d / k / size for a in o.scale]
    o.location = (x, y, g - .06); print(f'[shot] {o.name} outside at {x:.2f} {y:.2f} {g:.2f}, {e:.1f} px off, scale {o.scale.x:.3f}')
def away(o):
    for c in o.children_recursive: c.hide_render = True
def mill_in_pane():
    """One windmill, whole in the window's lower left pane as REST sees it, its sails to us; the other one, which only showed as scraps, is gone."""
    away(outside('set-windmill', -5.4)); m = outside('set-windmill', -3.75); stand(m, REST, 146, 338, 50, of=next(c for c in m.children_recursive if c.name.startswith('anim_spin')), turn=22)

def ta5(R, n):
    """The four-player picture is the frame for a second; then the camera backs out just far enough for the TV and the four phones."""
    bare_wall(1.40, 1.05); mill_in_pane(); row(R, n, 'ta5', REST); camera(R, n, lambda f: between(FULL, REST, ease(f, 58, 146)))

def td(R, n):
    """The same way out of the picture, calmer, and time to look round."""
    bare_wall(1.0, .75); mill_in_pane(); row(R, n, 'td', REST, lock=1.3); camera(R, n, lambda f: between(FULL, REST, ease(f, 90, 235)))

def tb(R, n):
    """Four phones, four races; Mia, then Leo tap BRAKE and their karts slide (frames 38 and 97); Leo's other thumb comes down on ITEM."""
    ev = json.load(open(f'{FILM}/plates/src/races/helix-301.json'))['ev']; t = next(e['t'] for e in ev if e['type'] == 'item_use' and e['id'] == 3 and e['t'] > 20.2); f0 = round((t - 20.2) * 60); print('Leo taps on', f0)
    cam = (.485, .560, 1.08); bare_wall(1.40, 1.05); mill_in_pane()
    row(R, n, 'tb', cam, lock=1.3, thumbs=dict(mia=dict(right=drift_tap(*DRIFT['mia'])), leo=dict(tap(f0), right=drift_tap(*DRIFT['leo']))), more={q: nudge(*d) for q, d in DRIFT.items()})
    camera(R, n, lambda f: between((.470, .560, 1.08), (.490, .560, 1.08), f / 160))

BROWSER = (.66, .60, 1.08)              # where the browser window holds the game (assemble.py)
def wb(R, n):
    """The TV hangs exactly where the browser's picture was; then the room opens."""
    bare_wall(1.40, 1.05); mill_in_pane(); row(R, n, 'wb', REST); camera(R, n, lambda f: between(BROWSER, REST, ease(f, 112, 225)))

# the player on the sideboard, nobody's product: width, depth, height, corner of the box; its colour, the remote's, the remote's key
BOX = dict(android=(.19, .12, .036, .055, '#e9ebee', '#e2e5ea', '#8d97a5'), apple=(.14, .14, .044, .034, '#15171c', '#a3aab4', '#23262d'))
def box_and_remote(x, kind):
    """Side by side before the TV, both in the shade, the remote turned a little."""
    w, d, h, r, col, rem, key = BOX[kind]; m, k, c = plain('player box', col, .7), plain('player remote', rem, .65), plain('player key', key, .7); top = .53; y = 1.90
    box('player', w, d, h, .016, m, r=r, loc=(x, y, top)); box('player light', .010, .004, .005, .002, plain('player light', '#eef1f4', .6), loc=(x + w * .28, y - d / 2 - .0005, top + h * .42))
    a = math.radians(-12); X = x + w / 2 + .09; box('remote', .042, .15, .018, .008, k, r=.019, loc=(X, y, top), rot=(0, 0, a)); lathe('remote key', [(0, .004), (.013, .004), (.014, 0)], c, n=32, loc=(X - math.sin(a) * .04, y + math.cos(a) * .04, top + .018))

# camera and aim of the two TV shots: the screen is 53 % of the width; shelf, lamp and ship stay whole through assemble.py's push, window and tree are cut or whole on purpose
TVCAM = dict(android=((-0.550, -0.283, 1.240), (0.012, 2.060, 1.123), 28), apple=((0.450, -0.084, 1.240), (0.161, 2.060, 1.108), 25))
def tvroom(R, n, side, kind):
    """Android TV from the left, Apple TV from the right."""
    only(R); box_and_remote(-.16, kind); loc, look, lens = TVCAM[kind]
    camera(R, n, lambda f: dict(loc=Vector(loc), look=Vector(look), lens=lens, fstop=11, focus=Vector((0, 2.0, 1.0))))
def wa2(R, n): tvroom(R, n, -1, 'android')
def wa3(R, n):
    """From the right only one narrow pane shows: a whole tree and a whole small cloud stand in it, instead of half a windmill behind the bar."""
    tvroom(R, n, 1, 'apple'); at = lambda n, x: next(o for o in bpy.data.objects if o.name.split('.')[0] == n and abs(o.location.x - x) < .01)
    for o in at('set-windmill', -5.4).children_recursive: o.hide_render = True
    for o in bpy.data.objects:
        if o.name.split('.')[0] == 'cloud' and o.location.x < -14: o.location = Vector((-15.57, 20, 5.55)) + (o.location - Vector((-17.0, 20, 6.3))) * .56; o.scale = [v * .56 for v in o.scale]
    t = at('set-tree-oak', -4.55); t.scale = [v * .85 for v in t.scale]; bpy.context.view_layer.update()
    tops = [h.matrix_world @ p for h in bpy.data.objects if h.name.split('.')[0] == 'hill' for ok, p, _, _ in [h.ray_cast(h.matrix_world.inverted() @ Vector((-5.20, 7.0, 9)), Vector((0, 0, -1)))] if ok]
    t.location = (-5.20, 7.0, max(p.z for p in tops) - .02); print('[shot] tree outside stands at', t.location)
def wa4(R, n):
    """The four of them play on, the three names above."""
    bare_wall(1.40, 1.05); row(R, n, 'wa4', REST); camera(R, n, lambda f: between((.472, .560, 1.08), (.492, .560, 1.08), f / (n - 1)))

def eb(R, n):
    """After the race: the phones sink towards the table, the TV shows the game's name, the wall above it is the address's."""
    cam = (.65, .615, 1.08); y, z = spot(*cam, 26, .95, .845); bare_wall(1.40, 1.05)
    for i, q in enumerate(PLAYERS):
        dz, pitch, _, _ = WHO[q]; a = (14, 0, 26, 8)[i]; down = lambda f, a=a: ease(f, a, a + 88)
        phone(R.phones[q], n, Held(lambda f, q=q, dz=dz, pitch=pitch, down=down: dict(loc=(X[q], y, z + dz - .078 * down(f)), pitch=pitch + 22 * down(f), tilt=0, yaw=-X[q] * 16), seed=90 + i * 7, live=1.0))
    gone = [*L.PROPS['ship'].children_recursive, *L.PROPS['tree'].children_recursive, *[o for r in L.PROPS['shelf'].children_recursive if r.name.startswith('set-stacking-rings') for o in [r, *r.children_recursive]]]
    for o in gone: o.hide_render = True          # the right edge would cut the tree and the rings; the ship stuck out under Leo's phone
    away(outside('set-windmill', -5.4)); away(outside('set-windmill', -3.75)); t = outside('set-tree-oak', -4.55); t.scale = [a * .8 for a in t.scale]; stand(t, (.662, .615, 1.08), 14, 404)          # the strip of window at the left edge: no scraps of sails, the tree whole
    hand_light(R, 0, y, z, 2.6); camera(R, n, lambda f: between((.635, .615, 1.08), (.662, .615, 1.08), ease(f, 0, n - 1, 'io')))

# The frames that are rendered; assemble.py makes the ones between them (the hands move slowly, the TV's picture is laid in at 60 a second)
def every(*parts): return sorted({f for a, b, st in parts for f in [*range(a, b, st), b]})
KEYS = dict(fa=every((0, 14, 7), (14, 179, 2)), fb=every((0, 179, 2)), fc=every((0, 179, 2)),
            ta5=every((58, 245, 1)), td=every((90, 339, 1)), tb=every((0, 160, 1)),
            wb=every((78, 329, 1)), wa2=[0], wa3=[0], wa4=every((0, 169, 2)), eb=every((0, 379, 1)))
SHOTS = dict(press=press, fa=fa, fb=fb, fc=fc, ta5=ta5, tb=tb, td=td, wb=wb, wa2=wa2, wa3=wa3, wa4=wa4, eb=eb)

def build(id, q='preview', samples=None):
    n = EDIT[id]['frames']; t = time.time(); R = Room(cars=False)
    e = EDIT[id]; ph = {p: f"{FILM}/plates/phone-{p}/{e.get('phones') or 'fa'}" for p in PLAYERS} if 'tv' in e else None
    R.shot(id, n, tv=f"{FILM}/plates/{e['tv']}" if 'tv' in e else None, phones=ph); SHOTS[id](R, n); settings(q, samples=samples); print(f'[shot] {id} built {time.time() - t:.1f}s', flush=True)
    return R

def main():
    a = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    o = dict(step=1, range=None, frames=None, samples=None, out=None, scale=100, skip=False, minutes=1e9); ids = []; q = 'preview'
    while a:
        x = a.pop(0)
        if x in ('preview', 'hd', 'final', 'uhd', 'k5'): q = x
        elif x == '--skip': o['skip'] = True
        elif x.startswith('--'): o[x[2:]] = a.pop(0)
        else: ids.append(x)
    stop = time.time() + 60 * float(o['minutes'])               # one Blender turn: whoever waits gets the next
    for id in ids or list(SHOTS):                               # "td:90:340" = a shot from frame 90 to 339
        id, *r = id.split(':'); n = EDIT[id]['frames']; r = [int(v) for v in (r or (o['range'] or f'0:{n}').split(':'))]
        fr = [int(v) for v in o['frames'].split(',')] if o['frames'] else [f for f in KEYS.get(id, range(n)) if r[0] <= f < r[1]][::int(o['step'])]
        out = f"{o['out']}/{id}" if o['out'] else f'{HERE}/out/{id}'
        if o['skip']: fr = [f for f in fr if not os.path.exists(f'{out}/{f:05d}.png')]
        if not len(fr): continue
        if time.time() > stop: break
        keep = f'{HERE}/cache/{id}.blend'                       # a built shot is kept: building takes longer than ten frames. Delete it after a change.
        if os.path.exists(keep): bpy.ops.wm.open_mainfile(filepath=keep); settings(q, int(o['samples']) if o['samples'] else None)
        else: build(id, q, int(o['samples']) if o['samples'] else None); bpy.ops.wm.save_as_mainfile(filepath=keep, copy=True, compress=False)
        sc = bpy.context.scene; sc.render.resolution_percentage = int(o['scale']); os.makedirs(out, exist_ok=True)
        for f in fr:
            if time.time() > stop: break
            t = time.time(); sc.frame_set(f); sc.render.filepath = f'{out}/{f:05d}.png'; bpy.ops.render.render(write_still=True); print(f'[room] {id} {f} {time.time() - t:.1f}s', flush=True)

if __name__ == '__main__': main()
