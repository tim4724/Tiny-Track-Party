# Every room shot of the trailer, animated. From the repo root:
#   blender -b --factory-startup --python-exit-code 1 -P scripts/film/room/shots.py -- [preview|final|uhd] [ids...]
#       [--step 4] [--range 0:20] [--skip] [--samples 12] [--out dir]
# Frames go to room/out/<id>/00000.png. Lengths come from edit.json; helpers are in rig.py, the finale in finale.py.
import sys, os, json, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from lib import *
from rig import *
import finale
from finale import STAGE

EDIT = {s['id']: s for s in json.load(open(FILM + '/edit.json'))['shots'] if s['kind'] == 'room'}
OVER = (.120, .80)                       # the pad of Mia's thumb beside ITEM: the word stays free
WARMKEY = (1, .80, .62)

def only(R, *who):
    for q, p in R.phones.items():
        if q not in who: p.away()

def bare_wall(left, right, up):
    """The words stand on this wall: window, shelves and picture move out of their way, the bulbs up over them."""
    bpy.context.view_layer.update()
    for o in list(bpy.data.objects):
        if o.parent: continue
        n = o.name.split('.')[0]
        if n in ('cable', 'bulb', 'cap', 'string glow'): o.location.z += up if o.location.z > -1 else 0; continue
        c = o.matrix_world @ (sum((Vector(b) for b in o.bound_box), Vector()) / 8) if o.type in ('MESH', 'CURVE') else o.matrix_world.translation
        if c.y < WALL - .3 or c.z < .6 or n.startswith(('back wall', 'ceiling', 'tv', 'halo', 'side wall')): continue
        if c.x < -1.2: o.location.x -= left
        elif c.x > 1.25: o.location.x += right
WALL = L.WALL_Y
def level(loc, lens, frac, y=TV_AT[1], z=TV_AT[2] + TV_SIZE[1] / 2):
    """The look that puts a height (the TV's top edge) at a share of the frame height."""
    p = math.atan((z - loc[2]) / (y - loc[1])) - math.atan((.5 - frac) * 20.25 / lens); return Vector((0, 2.4, 2.4 * math.tan(p)))

# ---- act 0: the thumb --------------------------------------------------------

def contact(p, reach=.020, dark=.22):
    """Glass that shines has no shadows; what comes near this one still dims it."""
    n = Nodes.__new__(Nodes); n.m, n.t = p.screen.mat, p.screen.tree; e = next(x for x in n.t.nodes if x.type == 'EMISSION'); old = e.inputs['Strength'].links[0].from_socket
    ao = n.n('AmbientOcclusion', {'Distance': reach}, samples=12); k = n.n('MapRange', {'Value': ao.outputs['AO'], 'From Min': .25, 'From Max': .95, 'To Min': dark, 'To Max': 1.0}, interpolation_type='SMOOTHSTEP').outputs[0]
    n.put(e.inputs['Strength'], n.math('MULTIPLY', old, k))

def a3(R, n):
    """The slot lights up (frame 5). The thumb flinches, rises, and hangs over the pad, clear of the word."""
    only(R, 'mia'); p = R.phones['mia']; contact(p)
    h = Held(drive('a3', 'mia', n, (0, -.35, .805), 44, 1, deg=20, more=lambda f: dict(pitch=1.2 * bump(f, 5, 2, 4), loc=(0, 0, .002 * bump(f, 5, 2, 5)))), seed=1, live=1, tremor=.45)
    phone(p, n, h, left=T((0, (.085, .86, 7)), (5, (.085, .86, 7)), (8, (.075, .88, 4.5), 'o2'), (17, (.105, .80, 27), 'io'), (25, (.115, .80, 17), 'io'), (39, (.098, .80, 14), 'io')),
          right=T((0, (.93, .82, 9)), (8, (.92, .84, 7)), (20, (.945, .87, 9))))
    R.key((-.42, -.60, 1.12), (-.05, -.35, .80), 1.1, WARMKEY, .22); R.key((.35, -.1, 1.0), (0, -.35, .80), .5, (.5, .65, 1), .2)
    loc = S((0, (.045, -.632, .888)), (39, (-.018, -.562, .868)), ends=(True, True))
    camera(R, n, lambda f: dict(loc=loc(f), look=h.at(0, .42, .10) * .8 + h.at(f, .42, .10) * .2, lens=36, fstop=5, focus=h.at(f, .30, .70, 6)), hand=.55, seed=3)

HANG = (.213, .70, 10.5)                 # where the thumb hangs over ITEM: the end of d2 is the start of d3
LAND_ON = (.245, .60)                    # on the bolt, behind the word

def tap_cam(R, n, at, k, hand, hits=(), seed=7, lens=34, fstop=11):
    """Low over the glass: thumb, gap and pad in profile, the word in front, the TV race behind. k: 0 .. 1 in; under 0 it stands back on the same line."""
    def cam(f):
        q = k(f); j = shake(f, hits, 2); loc, look = at(.36, 1.86, 40), at(.27, .60, 5); a = max(0, q); loc = at(.36 - .02 * a, 1.86 - .13 * a, 40 - 4 * a)
        if q < 0: loc = look + (loc - look) * (1 - q)
        return dict(loc=loc + Vector(j * .0016), look=look + Vector(j * .0011), lens=lens, fstop=fstop, focus=at(.26, .74, 2), roll=-3)
    camera(R, n, cam, hand=hand, seed=seed)

def thumb_light(R):
    """One light for a5, d2 and d3. AgX turns a bright red to pink, and flat on the glass the thumb shows its top to the room and its side to
    the white pad: so both give little here, and a warm key from the left that sees every side alike keeps the glove red."""
    p = R.phones['mia']; p.screen.spill.outputs[0].default_value = .30
    for o in bpy.data.objects:
        if o.type == 'LIGHT': o.data.energy *= .30
    b = next(x for x in p.glove.node_tree.nodes if x.type == 'BSDF_PRINCIPLED').inputs
    b['Sheen Weight'].default_value = .08; b['Specular IOR Level'].default_value = .22; b['Subsurface Weight'].default_value = .05
    R.key((-.40, -.62, .93), (-.04, -.36, .81), 1.35, WARMKEY, .26); R.key((.34, -.42, .98), (-.02, -.35, .81), .40, (1, .80, .66), .24)

def d2(R, n):
    """The same thumb over the same word, from a step further back on the line d3 looks down. Almost nothing moves: a heartbeat in the glove, a tremble."""
    only(R, 'mia'); p = R.phones['mia']; contact(p)
    beat = lambda f: sum(bump(f, b, 1.5, 1.6) + .6 * bump(f, b + 5, 1.5, 1.8) for b in (2, 16))
    h = Held(drive('d2', 'mia', n, (0, -.35, .80), 77, 0, deg=8, more=lambda f: dict(loc=(0, 0, .0006 * beat(f)))), seed=2, live=.35, tremor=.7)
    hang = T((0, (HANG[0] - .012, HANG[1] + .015, 14)), (n, HANG, 'io'))
    phone(p, n, h, left=lambda f: hang(f) + np.array((.0016 * wob(f, 5, 8.1), .002 * wob(f, 9, 7.3), 1.3 * beat(f) * min(1, (n - f) / 6))), right=T((0, (.95, .86, 9))))
    thumb_light(R)
    tap_cam(R, n, lambda u, v, l: h.at(n, u, v, l), lambda f: -.82 + .38 * f / n, .10, seed=5, fstop=8)

def a5(R, n):
    """The thumb comes down. The cut takes the last half millimetre."""
    only(R, 'mia'); p = R.phones['mia']; contact(p)
    h = Held(drive('a5', 'mia', n, (0, -.35, .80), 77, 0, deg=8), seed=2, live=.6, tremor=.4)
    phone(p, n, h, left=T((0, (.215, .70, 12)), (4, (.213, .705, 14), 'io'), (20, (*LAND_ON, .35), 'i2')), right=T((0, (.95, .86, 9))))
    thumb_light(R)
    tap_cam(R, n, lambda u, v, l: h.at(0, u, v, l), T((0, 0), (20, .7, 'i2')), .25)

def d3(R, n):
    """TAP. Contact on frame 8: the glove squashes, its shadow closes, the pad goes down and the phone gives."""
    only(R, 'mia'); p = R.phones['mia']; contact(p)
    hit = lambda f: bump(f, 7.0, 1.0, 5)
    h = Held(drive('d3', 'mia', n, (0, -.35, .80), 77, 0, deg=8, more=lambda f: dict(loc=(0, .0014 * hit(f), -.0062 * hit(f) + .0022 * ring(f, 9, 7, 4)), pitch=3.4 * hit(f) - 1.0 * ring(f, 9, 7, 4))), seed=2, live=.5, tremor=.2)
    down = T((0, 0), (7.2, 0), (8, 1.25, 'o2'), (13, 1.0), (15, 0, 'o2'))
    phone(p, n, h, left=T((0, HANG), (3.5, (.210, .71, 12.5), 'io'), (8, (*LAND_ON, -.9), 'i2'), (13, (*LAND_ON, -.9)), (20, (.20, .72, 13), 'o3')), right=T((0, (.95, .86, 9)), (8, (.95, .86, 9)), (11, (.94, .87, 12), 'o2')), squash=dict(left=down))
    thumb_light(R)
    tap_cam(R, n, lambda u, v, l: h.at(0, u, v, l), T((0, .5), (7, .7, 'io'), (9, 1.0, 'o3'), (20, 1.1, 'o2')), .22, hits=((8, 1.0, 2.2),))

# ---- act 1: the evening ------------------------------------------------------

def b1(R, n):
    """In over the back of the sofa and down to four sleeping phones, dark: the TV does not mirror in them."""
    for p in R.phones.values():
        g = next(x for x in p.screen.tree.nodes if x.type == 'BSDF_PRINCIPLED'); g.inputs['Roughness'].default_value = .5; g.inputs['Specular IOR Level'].default_value = .12
    for q, (x, y, a) in zip(PLAYERS, ((-.30, .13, 14), (-.10, .085, -7), (.11, .10, 5), (.31, .14, -15))): R.phones[q].lie((x, y, TABLE[2]), a)
    loc = S((0, (.86, -2.36, 1.50)), (40, (.50, -1.72, 1.27)), (79, (.15, -.80, .90)), ends=(True, True))
    look = S((0, (-.34, 1.5, .98)), (40, (-.16, 1.3, .90)), (79, (-.005, .62, .62)), ends=(True, True))
    camera(R, n, lambda f: dict(loc=loc(f), look=look(f), lens=25, fstop=math.exp(T((0, math.log(2.8)), (79, math.log(2.2)))(f)), focus=Vector(T((0, (0, 1.9, 1.0)), (30, (0, 1.9, 1.0)), (70, (0, .15, .42), 'io5'))(f))), hand=.45, seed=11)

def b2(R, n):
    """Picked up in the dark; it wakes (4..9) and lights the gloves; M, i, a (14, 19, 24); Join (34); the TV answers (38)."""
    only(R, 'mia'); p = R.phones['mia']; p.screen.hdr.outputs[0].default_value = 2.8
    rise = T((-3, 1), (13, 0, 'o3'))
    def base(f):
        r = float(rise(f)); j = bump(f, 33.6, .8, 3); t = sum(bump(f, g - .4, .6, 1.6) for g in (14, 19, 24))
        return dict(loc=(-.012, -.36 + .01 * r, .800 - .10 * r - .0024 * j - .0007 * t + .003 * bump(f, 38, 2, 5)), pitch=38 + 26 * r + 1.8 * j + .5 * t - 1.5 * bump(f, 38, 2, 6), tilt=-1.5 - 9 * r + 2.0 * ring(f, 8, 22, 9), yaw=-2 + 5 * r)
    h = Held(base, seed=4, live=.7)
    low = (.905, .985, 5)                 # it waits below the button, so the word Join stays free
    tap = lambda f0, u, v: ((f0 - 3, (u + .02, v, 7), 'io'), (f0 - .2, (u, v, -.4), 'i2'), (f0 + 1, (u, v, -.4)), (f0 + 3, (u + .02, v, 7), 'o2'))
    phone(p, n, h, left=T((0, (.085, .86, 9)), *tap(19, .13, .95), (26, (.085, .87, 9))),
          right=T((0, (.93, .86, 9)), (8, low), *tap(14, .885, .975), *tap(24, .875, .975), (29, (.885, .97, 8), 'io'), (31, (.86, .92, 12), 'io'), (34, (.775, .665, -.7), 'i3'), (37, (.775, .665, -.7)), (41, (.91, .86, 11), 'o3')),
          squash=dict(right=T((33, 0), (34, 1.1), (36, .8), (38, 0, 'o2'))))
    R.key((-.42, -.62, 1.15), (0, -.36, .80), .8, WARMKEY, .22); R.key((.42, -.12, 1.02), (0, -.36, .80), .5, (.45, .62, 1), .22)
    loc = S((0, (.040, -.640, .955)), (12, (.032, -.607, .938)), (33, (.026, -.594, .934)), (44, (.010, -.640, .925)), (49, (.009, -.642, .925)), ends=(True, True))
    look = S((0, (.018, -.10, .735)), (33, (.018, -.10, .715)), (37, (.012, -.10, .735)), (44, (-.055, -.10, .862)), (49, (-.058, -.10, .866)), ends=(False, True))
    fd = T((36.5, 0), (43, 1, 'io'))
    camera(R, n, lambda f: dict(loc=loc(f), look=look(f), lens=float(T((0, 35), (36, 35), (44, 41, 'io'), (49, 42))(f)), fstop=float(T((0, 7), (36, 7), (43, 5))(f)), focus=h.at(f, .62, .50) * (1 - float(fd(f))) + Vector((0, 2.06, 1.0)) * float(fd(f))), hand=.35, seed=13)

def b3(R, n):
    """Red is up. Purple swaggers in on 8, close, and falls back into the row; green hops in on 22, blue late and fast on 36."""
    R.shutter = .3
    bare_wall(.95, .62, .20)
    J = dict(theo=8, ava=22, leo=36); AT = dict(mia=(-.418, -.385), theo=(-.158, -.272), ava=(.158, -.322), leo=(.418, -.405)); NEAR = dict(theo=.43, ava=.08, leo=.05)
    def mk(q):
        x, y = AT[q]; j = J.get(q)
        def base(f):
            st = dict(loc=np.array((x, y, .838 + (.012 if q in ('theo', 'ava') else 0))), pitch=17, tilt=0, yaw=-x * 16)
            nod = sum(bump(f, g, 2, 3) * (.6 if abs(AT[k][0] - x) > .5 else 1) for k, g in J.items() if k != q and (j is None or g > j))
            st['loc'] = st['loc'] + np.array((0, 0, .008 * nod)); st['tilt'] += 1.5 * nod * (1 if x < 0 else -1)
            if j is None: st['loc'] = st['loc'] - np.array((0, .06, 0)) * (1 - EASE['io'](min(1, max(0, (f - 2) / 14))))
            if j is not None:
                up = T((j - (8 if q == 'leo' else 9), 0), (j - 1, 1, 'back'))(f)
                near = NEAR[q] * (1 - EASE['io'](min(1, max(0, (f - j - 9) / 13))))        # each comes up nearer to us than the row, and joins it
                st['loc'] = st['loc'] - np.array((.45 * x * near, near, .06 * near)) - np.array((0, .06, .42)) * (1 - up) + np.array((0, 0, .013 * bump(f, j, 1.5, 3)))
                st['pitch'] += 34 * (1 - min(1, up)) - 4 * ring(f, j - 1, 12, 5)
                st['tilt'] += {'theo': -26 * (1 - up) + 5 * ring(f, j - 1, 14, 6), 'ava': 14 * (1 - up) + 4 * ring(f, j - 1, 9, 5), 'leo': 34 * (1 - up) - 11 * ring(f, j - 2, 11, 5)}[q]
            return st
        return Held(base, seed=20 + len(q) + ord(q[0]))
    H = {q: mk(q) for q in PLAYERS}
    for i, (q, h) in enumerate(H.items()):
        j = J.get(q); lt = T((0, (.075, .81, 9)))
        if j is None: rt = T((0, (.92, .82, 9)))
        else:
            r = j + 9
            rt = T((j - 8, (.86, .74, 15)), (j - 4, (.775, .655, -.7), 'i2'), (j - 1, (.775, .655, -.7)), (j + 2, (.88, .80, 13), 'o2'), (r - 3, (.88, .84, 14)), (r, (.86, .89, -.7), 'i2'), (r + 2, (.86, .89, -.7)), (r + 5, (.93, .82, 9), 'o2'))
        phone(R.phones[q], n, h, left=lt, right=rt)
        power(R.phones[q].screen, n, lambda f: 1.02); R.phones[q].screen.spill.outputs[0].default_value = 1.6; R.phones[q].screen.hdr.outputs[0].default_value = 2.4      # less white, so the name tags keep their letters
        # the player's own colour, out of the glass on to the gloves
        g = R.key((0, 0, 0), (0, 0, -1), 0, lin(COLOR[q][1])[:3], .10, name='own ' + q); g.parent = R.phones[q].root; g.location = (0, .015, .17); g.rotation_euler = (0, 0, 0); g.visible_glossy = False
        energy(g, n, lambda f, j=j: .45 * (1 if j is None else float(T((j - 6, 0), (j, 1))(f))))
    R.key((-.9, -1.0, 1.35), (-.2, -.3, .78), 2.4, WARMKEY, .4); R.key((.9, -.8, 1.3), (.3, -.3, .78), 1.6, (.62, .74, 1), .4)
    loc = S((-1, (-.27, -1.06, .845)), (12, (-.23, -1.08, .845)), (38, (.0, -1.20, .85)), (59, (.0, -1.255, .852)), ends=(True, True))
    camera(R, n, lambda f: dict(loc=loc(f), look=Vector(loc(f)) + level(loc(f), 26, .425), lens=26, fstop=float(T((0, 11), (20, 11), (34, 12))(f)), focus=(loc(f)[0], T((0, -.42), (8, -.73), (17, -.73), (32, -.34))(f), .8)), hand=.4, seed=17)

def b5(R, n):
    """Three, two, one: over the four phones and into the picture. On the last frame the TV IS the frame."""
    R.tv.show(FILM + '/plates/tv-4k/b5')
    for q, (x, y) in STAGE.items():
        sq = lambda f, x=x: T((20, 0), (39, 1, 'io'))(f)
        h = Held(drive('b5', q, n, (x, y, .785), 23, -x * 14, deg=40, more=lambda f, sq=sq: dict(loc=(0, 0, .012 * sq(f)), pitch=-5 * sq(f))), seed=30 + ord(q[0]), live=1.1)
        phone(R.phones[q], n, h, left=T((0, (.08, .81, 9)), (22, (.08, .81, 9)), (32, (.10, .84, 5))), right=T((0, (.92, .82, 9)), (18, (.92, .82, 9)), (30, (.90, .84, 5))))
    R.key((-.9, -.9, 1.35), (-.2, -.3, .74), 2.4, WARMKEY, .4); R.key((.9, -.7, 1.3), (.3, -.3, .74), 1.5, (.62, .74, 1), .4)
    L_ = 26; end = Vector((TV_AT[0], TV_AT[1] - TV_SIZE[0] * L_ / 36 - .002, TV_AT[2])); st = Vector((.0, -1.24, 1.06)); g = T((-2, 0), (13, .035, 'lin'), (39, 1, 'lin'))
    go = lambda f: .05 * (f / 39) + .95 * max(0, f / 39) ** 3.2           # creeps on 3 and 2, falls in on 1
    def cam(f):
        k = min(1, go(f)); loc = st.lerp(end, k); loc.z += .10 * math.sin(math.pi * min(1, k * 1.0)) ** 2 * (1 - k)
        a = EASE['io'](min(1, k * 1.25)); look = Vector((0, 2.058, .93)).lerp(Vector(TV_AT), a); look.x = loc.x * (1 - a) + TV_AT[0] * a
        if f >= 39: loc, look = end.copy(), Vector(TV_AT)
        return dict(loc=loc, look=look, lens=L_, fstop=5 + 11 * a, focus=Vector((0, -.30, .74)).lerp(Vector((0, 2.058, TV_AT[2])), T((3, 0), (20, 1, 'io'))(f)))
    ks = [(f, cam(f)) for f in range(-1, n)]
    R.camera(ks, ease=False); R.sharp = {39}

# ---- act 2: the race ---------------------------------------------------------

def race_cam(f, n, x=0.0, top=.075):
    """The room stands level: the phone under the car on the TV, both sharp."""
    k = f / (n - 1); loc = Vector((x, -.700 + .024 * k, 1.050)); return loc, loc + level(loc, 27, top)

def c2(R, n):
    """Hard right. Only the phone, the bar on its glass and the red car on the TV lean."""
    only(R, 'mia'); p = R.phones['mia']; s = steering('c2', 'mia', n)
    h = Held(drive('c2', 'mia', n, (-.012, -.300, .934), 24, 0, deg=33, more=lambda f: dict(loc=(0, 0, .012 * abs(s[max(-1, f)])))), seed=6, live=.6, tremor=.1)
    sway = lambda m: (lambda f: (0, 0, 2.2 * (s[f] - s[max(f - 2, -1)]) * 4))
    phone(p, n, h, left=T((0, (.10, .84, 8)), (17, (.09, .86, 6)), (29, (.10, .84, 9))), right=T((0, (.91, .84, 8)), (15, (.90, .86, 5)), (29, (.92, .84, 9))), loose=dict(left=sway(1), right=sway(1)))
    R.key((-.42, -.68, 1.30), (0, -.36, .945), 1.5, WARMKEY, .22); R.key((.45, -.15, 1.16), (0, -.36, .945), .7, (.45, .62, 1), .22)
    def cam(f):
        loc, look = race_cam(f, n, top=.05); return dict(loc=loc, look=look, lens=27, fstop=20, focus=(0, .02, .95), roll=0)
    camera(R, n, cam, hand=.12, seed=19)

def c4(R, n):
    """Flattened (frame 2). Everything in the hands jumps; then the wheel is just gone."""
    only(R, 'mia'); p = R.phones['mia']
    hit = lambda f: bump(f, 1.2, 1.3, 2.6)
    def more(f): return dict(loc=(.022 * ring(f, 1.2, 6, 3.5), -.045 * hit(f), .046 * hit(f) - .024 * ring(f, 3, 8, 4.5)), pitch=-20 * hit(f) + 9 * ring(f, 3, 7, 4.5), tilt=22 * ring(f, 1.2, 7, 4.5), yaw=9 * ring(f, 1.5, 9, 4))
    h = Held(drive('c4', 'mia', n, (0, -.375, .935), 25, 0, deg=26, more=more), seed=6, live=1, tremor=.5)
    off = lambda f, m: (0, 0, m * 5 * ring(f, 1.5, 8, 4))
    phone(p, n, h, left=T((0, (.10, .84, 6)), (1, (.10, .84, 6)), (4, (.11, .70, 26), 'o3'), (11, (.10, .82, 12)), (19, (.11, .86, 6))), right=T((0, (.90, .84, 6)), (1, (.90, .84, 6)), (4, (.89, .70, 24), 'o3'), (12, (.91, .82, 12)), (19, (.89, .86, 6))), loose=dict(left=lambda f: off(f, 1), right=lambda f: off(f, -1)))
    R.key((-.42, -.68, 1.30), (0, -.36, .945), 1.5, WARMKEY, .22); R.key((.45, -.15, 1.16), (0, -.36, .945), .7, (.45, .62, 1), .22)
    def cam(f):
        j = shake(f, ((2, 1, 2.6),), 1); loc, look = race_cam(f, n); loc.y -= .025 * hit(f)
        return dict(loc=loc + Vector(j * .012), look=look + Vector(j * .030), lens=27, fstop=14, focus=(0, .02, .95), roll=2.6 * ring(f, 1.5, 8, 4))
    camera(R, n, cam, hand=.4, seed=23)

def c8(R, n):
    """All four at once, each in their own bend. The wall above the TV is the title's."""
    bare_wall(1.36, .98, .22)
    for x0, (q, (x, y)) in zip((-.54, -.18, .18, .54), STAGE.items()):
        h = Held(drive('c8', q, n, (x0, y - .10, .785), 23, -x0 * 12, deg=26), seed=40 + ord(q[0]))
        phone(R.phones[q], n, h, left=T((0, (.09, .82, 8)), (15, (.08, .83, 6)), (29, (.10, .82, 9))), right=T((0, (.91, .82, 8)), (13, (.92, .82, 9)), (29, (.90, .83, 6))))
        power(R.phones[q].screen, n, lambda f: 1.02)
    R.key((-.9, -.9, 1.35), (-.2, -.3, .74), 2.8, WARMKEY, .4); R.key((.9, -.7, 1.3), (.3, -.3, .74), 1.7, (.62, .74, 1), .4)
    x = S((0, (-.13,)), (29, (.11,)), ends=(True, True))
    cam = lambda f: Vector((x(f) * .6, -1.38 + .02 * f / 29, .985))
    camera(R, n, lambda f: dict(loc=cam(f), look=cam(f) + level(cam(f), 22, .335) - Vector((x(f) * .5, 0, 0)), lens=22, fstop=5, focus=(0, -.24, .77)), hand=.35, seed=29)

# ---- act 4: after the line ---------------------------------------------------

def e1(R, n):
    """From below her hands: a dip, then up, 1st against the light. Theo, beside her, runs out of air. Green and blue knock gloves on 20."""
    up = T((0, 0), (4, -.14, 'io'), (10, 1.05, 'io'), (13, .98), (22, 1.0), (25, .93, 'io'), (28, 1.09, 'io'), (31, 1.0), (39, .98), (49, .52, 'io'))
    off = T((37, 0), (47, 1, 'io'))              # and down beside the TV, not across it
    def mia(f):
        u = float(up(f))
        return dict(loc=(-.200 - .026 * u - .075 * off(f), -.46 - .100 * u, .725 + .176 * u), pitch=22 - 40 * u, tilt=-2 - 5 * u + 5 * ring(f, 9, 11, 7) + 3.5 * ring(f, 27, 9, 6), yaw=-5 * u)
    sag = T((0, 0), (14, 0), (30, 1, 'io5'))
    theo = lambda f: dict(loc=(.225 + .012 * sag(f), -.43 + .03 * sag(f), .705 - .055 * sag(f)), pitch=4 + 44 * sag(f), tilt=-2 + 17 * sag(f), yaw=4 + 6 * sag(f))
    meet = lambda f: float(T((8, 0), (15, -.18, 'io'), (20, 1, 'i2'), (24, .55, 'o2'), (32, .40), (49, .35))(f))
    lift = lambda f: float(T((5, 0), (14, 1, 'io'), (30, .85), (49, .4))(f))
    aside = T((34, 0), (49, .080, 'io'))         # these two stay right of the podium on the TV, also while the camera drifts
    ava = lambda f: dict(loc=(.445 + .052 * meet(f) + aside(f), .315, .84 + .11 * lift(f) + .012 * bump(f, 20, 1, 3)), pitch=8, tilt=3 + 12 * meet(f) + 7 * ring(f, 20, 9, 5), yaw=-10)
    leo = lambda f: dict(loc=(.860 - .068 * meet(f) + aside(f), .375, .84 + .11 * lift(f) + .012 * bump(f, 20, 1, 3)), pitch=8, tilt=-3 - 12 * meet(f) - 7 * ring(f, 20, 8, 5), yaw=-14)
    H = {q: Held(b, seed=50 + ord(q[0]), live=1.0 if q != 'theo' else .7) for q, b in dict(mia=mia, theo=theo, ava=ava, leo=leo).items()}
    for q, h in H.items():
        lt = T((0, (.08, .81, 9))); rt = T((0, (.92, .82, 9)))
        if q == 'mia': lt = T((0, (.09, .84, 6)), (4, (.09, .84, 4)), (11, (.055, .74, 16), 'o2'), (49, (.06, .78, 12))); rt = T((0, (.91, .84, 6)), (4, (.91, .84, 4)), (12, (.945, .74, 16), 'o2'), (49, (.94, .78, 12)))
        phone(R.phones[q], n, h, left=lt, right=rt); R.phones[q].screen.hdr.outputs[0].default_value = 2.6
    R.key((-.95, -1.0, .95), (-.2, -.45, .95), 2.6, WARMKEY, .4); R.key((.9, -.9, 1.1), (.2, -.3, .8), 1.5, (.62, .74, 1), .4)
    finale.confetti(list(range(-1, n + 1)), 33)
    # what the confetti on the board throws into the room
    for i, (x, y, z, col) in enumerate(((-1.2, 1.2, 1.9, (1, .25, .12)), (1.1, 1.1, 1.9, (.15, .45, 1)), (-.3, .9, 2.3, (1, .72, .2)), (.5, .6, 2.2, (.2, 1, .5)))):
        g = R.key((x, y, z), (x * .3, -.1, .8), 0, col, .3, name='confetti %d' % i); energy(g, n, lambda f, i=i: 26 * min(1, max(0, (f - 6) / 5)) * max(0, .35 + .65 * math.sin(f * .52 + i * 1.7)))
    loc = S((-1, (-.015, -1.00, .715)), (12, (-.025, -1.02, .700)), (36, (-.005, -1.01, .705)), (49, (.085, -.93, .745)), ends=(True, True))
    look = S((-1, (-.01, 1.4, .97)), (12, (-.01, 1.4, 1.10)), (36, (.02, 1.4, 1.10)), (49, (.27, 1.4, .86)), ends=(True, True))
    fo = T((0, 0), (36, 0), (45, 1, 'io'))
    camera(R, n, lambda f: dict(loc=loc(f) + shake(f, ((10, 1, 4), (28, .5, 3))) * .005, look=look(f), lens=26, fstop=9, focus=H['mia'].at(f, .5, .5) * (1 - float(fo(f))) + H['theo'].at(f, .5, .5) * float(fo(f))), hand=.55, seed=31)

def e2(R, n):
    """Second. A beat. A thumb with no hurry at all, and one more: again (26)."""
    only(R, 'theo'); p = R.phones['theo']
    give = lambda f: bump(f, 25.4, .8, 3.5)
    lift = T((0, 0), (29, 0), (38, 1, 'io'))
    h = Held(lambda f: dict(loc=(0, -.36, .775 - .003 * give(f) + .010 * lift(f)), pitch=42 + 1.8 * give(f) - 3 * lift(f), tilt=7 - .6 * ring(f, 26, 9, 5) - 4.5 * lift(f), yaw=4), seed=8, live=.55)
    phone(p, n, h, left=T((0, (.075, .85, 5)), (12, (.075, .85, 5)), (15, (.070, .87, 4), 'io'), (21, (.30, .84, 17), 'io'), (23.4, (.36, .835, 16.5), 'io'), (26, (.425, .82, -.7), 'i3'), (32, (.425, .82, -.7)), (39, (.20, .87, 12), 'o2')), right=T((0, (.925, .86, 5)), (30, (.925, .86, 5)), (38, (.92, .83, 8))), squash=dict(left=T((25, 0), (26, 1, 'o2'), (31, .8), (34, 0))))
    R.key((-.42, -.62, 1.13), (0, -.36, .78), .9, WARMKEY, .22); R.key((.42, -.12, 1.0), (0, -.36, .78), .5, (.45, .62, 1), .22)
    camera(R, n, lambda f: dict(loc=(.045 - .0004 * f, -.665 + .0007 * f, .955 - .0003 * f), look=(.004, -.32, .800), lens=38, fstop=6.3, focus=h.at(f, .55, .5)), hand=.25, seed=37)

SHOTS = dict(a3=a3, a5=a5, b1=b1, b2=b2, b3=b3, b5=b5, c2=c2, c4=c4, c8=c8, d2=d2, d3=d3, e1=e1, e2=e2, e3=finale.e3, e4=finale.e4)

def main():
    a = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    o = dict(step=1, range=None, samples=None, out=None, skip=False); ids = []; q = 'preview'
    while a:
        x = a.pop(0)
        if x in ('preview', 'final', 'uhd'): q = x
        elif x == '--skip': o['skip'] = True
        elif x.startswith('--'): o[x[2:]] = a.pop(0)
        else: ids.append(x)
    for id in ids or list(SHOTS):
        n = EDIT[id]['frames']; t = time.time(); R = Room(); R.shot(id, n); R.sharp = set()
        SHOTS[id](R, n); settings(q, samples=int(o['samples']) if o['samples'] else None); R.scene.render.motion_blur_shutter = getattr(R, 'shutter', .5)
        print(f'[shot] {id} built {time.time() - t:.1f}s', flush=True)
        a0, b0 = (int(v) for v in o['range'].split(':')) if o['range'] else (0, n)
        for f in range(a0, min(b0, n), int(o['step'])):
            R.scene.render.use_motion_blur = f not in R.sharp
            R.render(f, out=f"{o['out']}/{id}" if o['out'] else None, skip=o['skip'])

if __name__ == '__main__': main()
