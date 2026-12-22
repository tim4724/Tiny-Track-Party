# e3 and e4 are one take: everything here runs on finale frames g (e3 = 0..109, e4 = 110..229), so the cars, the
# confetti, the props, the TV and the camera carry through the cut without a seam. All paths are hand tuned.
from lib import *
from rig import *
import logo as W3

N3, N4 = 110, 120
STAGE = dict(mia=(-.455, -.36), theo=(-.155, -.25), ava=(.155, -.25), leo=(.455, -.36))      # the four phones: the outer two nearer to us
TOP = TABLE[2]; GLASS = TV_AT[1] - .002
BURST, HIT, LOGO = 30, 58, 120           # LOGO = e4 frame 10
BUMP, BACK = 92, 102                     # Theo rolls into Mia; she answers
END = 1.24                               # out of the glass they are bigger than toys, and shrink into the room while they fly
#          out of the glass, how big        over the top   touches   where           ends up           facing
CARS = {
    'mia':  dict(b=30, big=6.0, S=(-.02, .80), t=58, L=(-.05, .36), F=(-.069, .150), yaw=30, skid=23),
    'theo': dict(b=31, big=4.4, S=(-.60, .72), apex=1.20, t=62, L=(.20, .46),  F=(.070, .162), yaw=-34, skid=18),
    'ava':  dict(b=32, big=4.2, S=(-.52, 1.04), apex=1.44, t=66, L=(-.225, .50), F=(-.262, .168), yaw=26, skid=22),
    'leo':  dict(b=33, big=4.2, S=(.60, .98), apex=1.40, t=70, L=(.335, .50),  F=(.258, .182), yaw=-27, skid=20),
}
LAND = [c['t'] for c in CARS.values()]
# Mia comes straight at the lens, over it, up out of the picture, and down on to the table
MIA = S((30, (-.02, 2.10, .80)), (34, (-.02, 1.50, .82)), (38, (-.01, .99, .85)), (41, (0, .60, 1.05)), (44, (0, .28, 1.45)), (49, (-.03, .30, 1.85)), (54, (-.05, .36, 1.12)), (58, (-.05, .36, TOP)), ends=(True, True))
# Theo crosses behind her, left to right, at half her size
THEO = S((31, (-.66, 2.12, .70)), (36, (-.60, 1.62, .74)), (41, (-.34, 1.20, .80)), (46, (.10, 1.00, .84)), (51, (.40, .86, .84)), (56, (.40, .64, .82)), (62, (.20, .46, TOP)), ends=(True, True))
WAY = dict(mia=MIA, theo=THEO)
# along the way each points: Theo waits, rolls into her; she is pushed back, and gives it back
ALONG = {'mia': T((BUMP, 0), (BUMP + 3, -.034, 'o2'), (BUMP + 5, -.035), (BACK, 0, 'i2'), (BACK + 2, .003, 'o2'), (BACK + 7, 0)),
         'theo': T((BUMP - 9, -.078), (BUMP - 6, -.086), (BUMP, .002, 'i2'), (BUMP + 3, .008, 'o2'), (BACK - 2, .004), (BACK, .002), (BACK + 3, -.024, 'o2'), (BACK + 8, -.015)),
         'ava': T((0, 0)), 'leo': T((0, 0))}

def car_state(q):
    c = CARS[q]; b, t, big = c['b'], c['t'], c['big']; D = t - b
    S0 = np.array((c['S'][0], GLASS + big * .055)); L0 = np.array(c['L']); F0 = np.array(c['F'])
    if q not in WAY: a, d = math.sqrt(2 * (c['apex'] - c['S'][1])), math.sqrt(2 * (c['apex'] - TOP)); G = ((a + d) / D) ** 2; vz = a * math.sqrt(G)
    # attitude in the air: every car has its own jump
    yaw_f = {'mia': T((b, -3), (b + 9, 3), (t - 6, 10), (t, 4)), 'theo': T((b, 38), (b + 14, 46), (b + 22, 20), (t, -6)), 'ava': T((b, 6), (t, 10)), 'leo': T((b, 352, 'lin'), (t - 3, -12, 'o2'))}[q]
    roll_f = {'mia': T((b, 3), (b + 8, -9), (b + 13, -16), (t - 2, 4), (t, 2)), 'theo': T((b, -6), (b + 13, -24), (b + 22, 8), (t - 2, -5), (t, -3)), 'ava': T((b, 0), (b + 4, -14, 'io'), (t - 5, 363, 'io'), (t, 358)), 'leo': T((b, 0), (b + 14, 12), (t, 2))}[q]
    pit_f = T((b, 0), (b + 4, 6), (b + 14, -24), (t - 6, -20), (t, 9, 'io'))      # noses down: paint to the camera, not the belly
    if q == 'theo': pit_f = T((b, 8), (b + 7, 10), (b + 17, -8), (t - 6, -20), (t, 11, 'io'))
    if q == 'mia': pit_f = T((b, 4), (b + 8, 15), (b + 12, 30), (t - 9, -24), (t - 4, -18), (t, 9, 'io'))        # but Mia shows it
    m = {'mia': 1, 'theo': -1, 'ava': 1, 'leo': -1}[q]; Y1 = float(yaw_f(t)); end = c['yaw']
    yaw_g = T((t, Y1), (t + 13, end + m * 27, 'io'), (t + c['skid'] + 3, end - m * 3, 'io'), (t + c['skid'] + 7, end, 'io'))
    size = T((b + 3, big), (t, END, 'i2')) if q != 'mia' else T((b, big), (b + 12, big), (t - 6, END, 'io'))
    al = ALONG[q]; hx = np.array((math.sin(math.radians(end)), -math.cos(math.radians(end))))
    def at(g):
        x = g - b; s = float(size(g))
        if g < t:
            u = x / D; xy = S0 + (L0 - S0) * u
            if q in WAY: p = WAY[q](max(g, b - 2)); xy, z = p[:2], p[2]
            else: z = c['S'][1] + vz * x - .5 * G * x * x if x > 0 else c['S'][1] + vz * x
            pit, rol, yaw = float(pit_f(g)), float(roll_f(g)), float(yaw_f(g)); z += .034 * s * abs(math.sin(math.radians(pit))) * min(1, max(0, (g - t + 6) / 6))
            sp = .075 * x; st = 0; sus = (.0045, 0, 0)              # wheels hang in the air
        else:
            y = g - t; u = min(1, y / c['skid']); k = 1 - (1 - u) ** 3.3; w = float(al(g)); w0 = float(al(0))
            xy = L0 + (F0 + hx * w0 - L0) * k + hx * (w - w0) + np.array((m * .030, 0)) * math.sin(math.pi * k); z = TOP
            for h0, h1, hh in ((1.5, 7.5, .017), (8.5, 12.5, .0045), (LOGO - t + .5 + (q in ('mia', 'ava')) * .6, LOGO - t + 5.5, .0085)):   # it does not stick: one hop and a skip; and the logo
                if h0 < y < h1: z += hh * 4 * (y - h0) * (h1 - y) / (h1 - h0) ** 2
            pit = float(T((0, 9), (2, -3, 'o2'), (6, 3), (9, 0))(y)) * (1 if q != 'theo' else 1.15); z += .034 * s * abs(math.sin(math.radians(pit)))
            rol = float(T((0, 2 * m), (4, -7 * m), (8, 3 * m), (12, 0))(y)); yaw = float(yaw_g(g)); z += .026 * s * abs(math.sin(math.radians(rol)))
            sp = .075 * D + .20 * (1 - (1 - min(1, y / 9)) ** 2) + w - w0       # locked wheels while it slides
            st = float(T((0, 0), (8, -26 * m), (c['skid'], 10 * m), (c['skid'] + 9, 6 * m))(y))
            if q == 'mia': st += float(T((182, 0), (196, 17, 'io'))(g)); yaw += 5 * bump(g, BUMP - .2, 2, 9)        # her wheels look into the lens
            if q == 'theo': yaw -= 4 * bump(g, BACK - .2, 2, 9)
            lg = LOGO
            sz = -.0088 * ring(g, t - .6, 8, 4.5) - .0075 * ring(g, t + 7, 8, 5) - .0060 * bump(g, lg + 4, 1, 3) + .0030 * ring(g, lg + 5, 7, 4) + .0045 * max(0, 1 - y)
            knock = {'mia': (3.6, 2.6), 'theo': (-3.6, 4.2)}.get(q, (0, 0))
            sp_ = -4.2 * min(1, y / 3) * (1 - u) ** 1.2 + 4.0 * ring(g, t + c['skid'] - 4, 13, 6) - .8 * ring(g, lg, 8, 4) + knock[0] * ring(g, BUMP - .3, 9, 5) + knock[1] * ring(g, BACK - .3, 9, 5)
            sr_ = 6.5 * m * math.sin(math.pi * min(1, y / c['skid'])) - 4.0 * m * ring(g, t + c['skid'] - 2, 11, 6) + m * (3.4 * ring(g, BUMP, 8, 5) + 2.6 * ring(g, BACK, 8, 5))
            sus = (sz, sp_, sr_)
        return dict(loc=(*xy, z), yaw=yaw, pitch=pit, roll=rol, spin=sp, steer=st, scale=s, sus=sus)
    return at

def put_cars(R, F, off):
    cars = bpy.data.collections.new('cars')
    for q, car in R.cars.items():
        car.show(True); seen = [f for f in F if f + off >= CARS[q]['b']]
        for o in car.root.children_recursive if seen and seen[0] > F[0] else ():
            if o.type == 'MESH':
                for f, h in ((F[0], True), (seen[0], False)): o.hide_render = h; o.keyframe_insert('hide_render', frame=f)
        for o in car.root.children_recursive:
            if o.type == 'MESH': cars.objects.link(o)
        at = car_state(q); st = [at(f + off) for f in F]
        shell = next(o for o in car.scale.children if o.type == 'MESH'); k = car.scale.scale[0]
        for w in car.wheels.values(): w.parent = car.scale          # wheels off the body, so the body can sink on them
        bake(car.root, 'location', F, [s['loc'] for s in st]); bake(car.root, 'rotation_euler', F, [(0, 0, math.radians(s['yaw'])) for s in st])
        bake(car.root, 'scale', F, [(s['scale'],) * 3 for s in st])
        c = Vector((0, 0, .024)); rot = [Euler((math.radians(-s['pitch']), math.radians(s['roll']), 0)) for s in st]
        full = [1 if f + off < CARS[q]['t'] - 6 else max(0, (CARS[q]['t'] - f - off) / 6) for f in F]
        bake(car.body, 'rotation_euler', F, [tuple(r) for r in rot]); bake(car.body, 'location', F, [(c - r.to_matrix() @ c) * w for r, w in zip(rot, full)])
        bake(shell, 'location', F, [(0, 0, s['sus'][0] / k) for s in st]); bake(shell, 'rotation_euler', F, [(math.radians(s['sus'][1]), -math.radians(s['sus'][2]), 0) for s in st])
        for n, w in car.wheels.items():
            w.rotation_mode = 'XYZ'; bake(w, 'rotation_euler', F, [(-s['spin'] / car.radius, 0, -math.radians(s['steer']) if n[0] == 'f' else 0) for s in st])

DEPTH, FRONT = .82, -.13              # the table is a little deeper here than in the evening, so the address stands on nothing but wood
def deepen():
    o = bpy.data.objects['table top']; o.scale.y = DEPTH / L.TABLE_SIZE[1]; o.location.y = FRONT + DEPTH / 2
def on_table(x, y, r=0.0):
    hx, hy = L.TABLE_SIZE[0] / 2 - r, DEPTH / 2 - r; dx, dy = abs(x - TABLE[0]), abs(y - FRONT - DEPTH / 2); c = .20
    return dx < hx and dy < hy and (dx < hx - c or dy < hy - c or (dx - hx + c) ** 2 + (dy - hy + c) ** 2 < c * c)


def calm(p): return abs(p[0]) < .34 and -.14 < p[1] < .062 and p[2] < TOP + .06       # the address stands here

def confetti(F, off, n=350):
    r = rnd('confetti'); G0, G1 = BURST, N3 + N4 + 2
    mats = [plain('confetti ' + c, c, .45, Sheen_Weight=.2, Transmission_Weight=.0, Emission_Color=lin(c), Emission_Strength=.10) for c in ('#ff4a2e', '#9a55ea', '#2fc074', '#2f9be8', '#ffc53a', '#fff4e0')]
    pts = rrect(1, .58, .16, 4); mesh = []
    for m in mats:      # a slip of paper with a soft curl
        o = obj('slip', [(x, y, .10 * math.cos(x * 2.6)) for x, y in pts], [tuple(range(len(pts)))], m, sharp=None); o.location.z = -9; mesh.append(o.data)
    fin = [(np.array(c['F']), .095) for c in CARS.values()]
    for i in range(n):
        big = r.uniform(.013, .021); late = r.random() < .45
        t0 = BURST - 1 + r.expovariate(.35) if not late else BURST + r.uniform(4, 60)
        x = np.array((r.uniform(-.80, .80), GLASS - .01, TV_AT[2] + r.uniform(-.42, .42))); a = r.uniform(-.9, .9)
        s = r.uniform(.05, .135) * (.8 if late else 1.05); v = np.array((math.sin(a) * s * .75 + x[0] * .03, -math.cos(a) * s, r.uniform(-.01, .062)))
        rot = np.array([r.uniform(0, 6.28) for _ in range(3)]); w = np.array((r.uniform(-.5, .5), r.uniform(-.5, .5), r.uniform(-.25, .25))) * 1.3; ph, fr = r.uniform(0, 6.28), r.uniform(.16, .30); vt = r.uniform(.0095, .0155)
        if i >= 320: t0 = r.uniform(LOGO - 6, LOGO + 50); x = np.array((r.choice((-1, 1)) * r.uniform(.36, .60), r.uniform(.05, .9), r.uniform(1.15, 1.35))); v = np.array((r.uniform(-.004, .004), r.uniform(-.004, .002), 0))
        rest = None; P = {}; Q = {}; up = r.random() < .75
        for g in range(0, G1 + 1):
            if g == LOGO and rest and up and x[2] > TOP - .01: rest = None; v = np.array((r.uniform(-.006, .006), r.uniform(-.006, .003), r.uniform(.020, .050)))
            if g > t0 and rest is None:
                v = v * .905 + np.array((0, 0, -vt * .095)); sw = .0040 * math.sin(g * fr + ph) * min(1, (g - t0) / 25)
                x = x + v + np.array((sw, .6 * sw * math.cos(ph), 0)); rot = rot + w * (.35 + .65 * .5 ** ((g - t0) / 40))
                if x[1] < -1.9: v[1] = abs(v[1]) * .2
                gnd = TOP if x[2] > TOP - .02 and on_table(x[0], x[1], .01) else .024
                if x[2] < gnd + .002:
                    x[2] = gnd + .0012 + r.uniform(0, .001); rest = True
                    if gnd == TOP:
                        for c, rad in fin:
                            d = x[:2] - c; l = float(np.hypot(*d))
                            if l < rad: x[:2] = c + d / max(l, 1e-4) * (rad + r.uniform(0, .02))
                    rot = np.array((r.uniform(-.08, .08) + (math.pi if r.random() < .5 else 0), r.uniform(-.08, .08), rot[2]))
            P[g] = tuple(x); Q[g] = tuple(rot)
        if any(calm(P[g]) for g in (N3 - 10, G1 - 60, G1)): continue
        o = bpy.data.objects.new('slip', mesh[i % 6]); bpy.context.scene.collection.objects.link(o)
        at = lambda f: min(G1, max(0, f + off))
        bake(o, 'location', F, [P[at(f)] for f in F]); bake(o, 'rotation_euler', F, [Q[at(f)] for f in F]); bake(o, 'scale', F, [(big if f + off > t0 else 0,) * 3 for f in F])

def sparks(F, off, n=150):
    r = rnd('sparks'); mats = []
    for c, k in (('#ffd27a', 26), ('#fff1d0', 34), ('#ff8a4a', 22), ('#ffb347', 24)):
        m = Nodes('spark ' + c); e = m.n('Emission', {'Color': lin(c), 'Strength': float(k)}); m.put(m.out.inputs[0], e); m.m.cycles.emission_sampling = 'NONE'; mats.append(m.m)
    ms = []
    for m in mats:
        bpy.ops.mesh.primitive_uv_sphere_add(segments=10, ring_count=6, radius=1); o = bpy.context.object; o.data.materials.append(m); o.location.z = -9; ms.append(o.data)
    def one(p, v, t0, life, size, g0=.0032, drag=.955):
        P, D, Z = {}, {}, {}; x = np.array(p, float); v = np.array(v, float)
        for g in range(0, N3 + N4 + 3):
            k = (g - t0) / life
            if g > t0 and k < 1:
                v = v * drag - np.array((0, 0, g0)); x = x + v
                gnd = TOP if on_table(x[0], x[1]) and x[2] > TOP - .06 else .024
                if x[2] < gnd + .002: x[2] = gnd + .002; v[2] = abs(v[2]) * .45; v[:2] *= .7
            P[g] = tuple(x); D[g] = Vector(v); Z[g] = size * (1 - max(0, k)) ** .7 if 0 < k < 1 else 0
        o = bpy.data.objects.new('spark', r.choice(ms)); bpy.context.scene.collection.objects.link(o); o.rotation_mode = 'QUATERNION'
        at = lambda f: max(0, f + off); q = [D[at(f)].to_track_quat('Z', 'Y') for f in F]
        for a, b in zip(q, q[1:]):
            if a.dot(b) < 0: b.negate()
        bake(o, 'location', F, [P[at(f)] for f in F]); bake(o, 'rotation_quaternion', F, q)
        bake(o, 'scale', F, [(Z[at(f)], Z[at(f)], Z[at(f)] * (1 + min(7, D[at(f)].length * 60))) for f in F])
    if off > 0: return
    for i in range(n):
        c = r.choice(list(CARS.values())); a, e = r.uniform(-1.25, 1.25), r.uniform(-.35, .9); s = r.uniform(.03, .17)
        one((c['S'][0] + r.uniform(-.10, .10), GLASS - .01, c['S'][1] + .05 + r.uniform(-.08, .08)), (math.sin(a) * math.cos(e) * s, -math.cos(a) * math.cos(e) * s, math.sin(e) * s), c['b'] + r.uniform(-1, 2.5), r.uniform(7, 22), r.uniform(.0022, .0048))
    for q, c in CARS.items():         # rubber and wood: a few off every touch
        for j in range(9): a = r.uniform(-1.3, 1.3); s = r.uniform(.008, .026); one((c['L'][0] + r.uniform(-.03, .03), c['L'][1] + .02, TOP + .004), (math.sin(a) * s, -math.cos(a) * s * r.choice((1, 1, -.4)), r.uniform(.008, .030)), c['t'] - .5 + r.uniform(0, 2), r.uniform(8, 20), r.uniform(.0008, .0016), .0030)

BOWL = Vector((-.105, -.24, 0))         # the bowl moves to the side of the picture
def props(R, F, off):
    """The table is struck four times: the bowl hops, the mugs answer, popcorn leaves."""
    def jump(g, hits): return sum(h * 4 * u * (1 - u) for t, d, h in hits for u in [(g - t) / d] if 0 < u < 1)
    def hop(o, c, hits, rock, turn, to):
        L_, E_ = [], []
        for f in F:
            g = f + off; k = sum(rock * ring(g, t, 7, 4) * (h / .02) for t, d, h in hits); e = Euler((math.radians(k), math.radians(k * .7), math.radians(turn * EASE['o2'](min(1, max(0, (g - hits[0][0]) / 14))))))
            L_.append(to + c - e.to_matrix() @ c + Vector((0, 0, jump(g, hits) + .034 * abs(math.sin(math.radians(k)))))); E_.append(tuple(e))
        bake(o, 'location', F, L_); bake(o, 'rotation_euler', F, E_)
    hop(R.props['bowl'], Vector((-.40, .54, TOP)), ((BURST + 2, 6, .006), (HIT + .5, 7, .020), (HIT + 8, 6, .013), (HIT + 15, 4, .005), (LOGO + .5, 6, .016), (LOGO + 7, 4, .004)), 2.2, 7, BOWL)
    mugs = [o for o in R.props['mugs'].children if o.name.startswith('mug')]
    for i, m in enumerate(sorted(mugs, key=lambda o: o.name)):
        c = Vector(m.location); y0 = m.rotation_euler.z; e0 = empty('mug hop %d' % i); m.parent = e0
        hop(e0, c, ((HIT + 1 + i, 6, .015), (HIT + 6 + i, 5, .008), (LAND[3] + .5, 7, .021), (LAND[3] + 8, 4, .006), (LOGO + .5 + i, 6, .013), (LOGO + 7 + i, 4, .003)), (3.4, -4.2)[i], (-9, 14)[i], (Vector((.075, -.17, 0)), Vector((.045, -.02, 0)))[i])
    # the room leans away from the blast
    for o in [o for o in bpy.data.objects if o.name.startswith(('curtain', 'lamp shade')) and 'rail' not in o.name]:
        c = Vector((0, 0, 1.86 if o.name.startswith('curtain') else .20)); l0 = Vector(o.location); k = 7 if o.name.startswith('curtain') else 9
        e = [Euler((0, math.radians(k * (ring(f + off, BURST + .5, 15, 5) + .12 * ring(f + off, HIT, 11, 5))), 0)) for f in F]
        bake(o, 'rotation_euler', F, [tuple(x) for x in e]); bake(o, 'location', F, [l0 + c - x.to_matrix() @ c for x in e])
    if off == 0:                    # one slip goes by the lens
        o = copy(next(o for o in bpy.data.objects if o.name.startswith('slip') and o.scale.x >= 0 and o.data.materials[0].name == 'confetti #ffc53a')); o.animation_data_clear()
        pa = S((40, (.10, .62, .93)), (46, (.125, .24, .80)), (52, (.16, -.02, .60)), (58, (.24, -.12, .40)), ends=(True, True))
        bake(o, 'location', F, [pa(f) for f in F]); bake(o, 'rotation_euler', F, [(f * .23, f * .31, .4 + f * .09) for f in F]); bake(o, 'scale', F, [((.024 if 38 < f < 60 else 0),) * 3 for f in F])
    r = rnd('kernels'); src = [o.data for o in R.props['bowl'].children_recursive if o.name.startswith('pop')][:4]
    LATE = 206                       # the last one falls when everything is said
    for i in range(38):
        wave = 'burst' if i < 9 else 'land' if i < 24 else 'logo' if i < 37 else 'late'
        x = np.array((-.40 + BOWL.x + r.uniform(-.06, .07), .54 + BOWL.y + r.uniform(-.07, .05), TOP + .085)); a = r.uniform(-1.9, 1.5); s = r.uniform(.003, .010)
        t0 = {'burst': BURST + 1.5, 'land': HIT + (.5 if i < 18 else 8.5), 'logo': LOGO + .5, 'late': LATE}[wave]
        v = np.array((math.cos(a) * s + .002, math.sin(a) * s - .002, r.uniform(.013, .026)))
        if wave == 'burst': v = np.array((r.uniform(-.008, .006), -r.uniform(.006, .022), r.uniform(.014, .028)))
        if wave == 'late': x = np.array((-.40 + BOWL.x + .085, .54 + BOWL.y - .02, TOP + .088)); v = np.array((.0042, -.0012, .004))
        rot = np.array([r.uniform(0, 6) for _ in range(3)]); w = np.array([r.uniform(-.5, .5) for _ in range(3)]); P, Q = [], []; gn = {}
        for g in range(0, N3 + N4 + 3):
            if g > t0:
                v[2] -= .0021; x = x + v; rot = rot + w; tb = on_table(x[0], x[1]) and x[2] > TOP - .03; gnd = (TOP if tb else .024) + .010
                if x[2] < gnd: x[2] = gnd; v = v * (.62, .62, -.38); w = w * .6; v[2] = 0 if v[2] < .003 else v[2]; v[:2] *= 1 if v[2] else .6
            gn[g] = (tuple(x), tuple(rot), 1 if g > t0 else 0)
        if calm(gn[N3 + N4][0]) or calm(gn[N3][0]): continue
        o = bpy.data.objects.new('kernel', src[i % len(src)]); bpy.context.scene.collection.objects.link(o); z = r.uniform(.0095, .0120)
        q = [gn[max(0, f + off)] for f in F]; bake(o, 'location', F, [k[0] for k in q]); bake(o, 'rotation_euler', F, [k[1] for k in q]); bake(o, 'scale', F, [(z * k[2],) * 3 for k in q])

# drawn in to the light; she comes over the lens; blown back and down on to the table before the first wheel is; then up, to the picture on the wall
CAM = S((-1, (0, -1.40, .99, 0, .9, .89, 27)), (12, (0, -1.10, .985, 0, .9, .95, 27)), (24, (0, .02, .95, 0, 1.6, 1.03, 26)), (30, (0, .28, .90, 0, 1.6, 1.05, 24)), (38, (0, .33, .86, 0, 1.6, 1.06, 24)), (43, (.0, .20, .80, .0, 1.4, 1.06, 24)),
        (51, (.02, -.14, .62, .01, .90, .82, 24)), (58, (.02, -.265, .490, .015, .6, .60, 24)), (72, (.02, -.285, .468, .01, .5, .535, 24)), (90, (.005, -.36, .515, .0, .5, .50, 25.5)), (112, (0, -.470, .608, 0, .53, .474, 26.6)), (124, (0, -.475, .610, 0, .53, .474, 26.6)), (229, (0, -.435, .605, 0, .53, .474, 26.6)), ends=(True, True))
def view(R, n, off):
    hits = ((BURST, .8, 2.6), (39.5, 1.2, 2.4), (LAND[0], 1.5, 2.6), (LAND[1], 1.0, 2.6), (LAND[2], .8, 2.4), (LAND[3], .9, 2.8), (BUMP, .14, 2), (BACK, .10, 2), (LOGO, .8, 2.4))
    def cam(f):
        g = f + off; v = CAM(g); j = shake(g, hits, 3); far = 1 if g < 44 else .35
        fo = Vector(T((22, (0, 1.9, 1.0)), (30, (0, 1.75, 1.0)), (38, (0, .82, .95)), (43, (0, 1.2, 1.0), 'o2'), (57, (.0, .50, .45), 'io'), (78, (.01, .13, .43)), (100, (0, .12, .43)), (118, (0, .24, .50)))(g))
        return dict(loc=Vector(v[:3]) + Vector(j * .0085 * (.8 if far == 1 else .45)), look=Vector(v[3:6]) + Vector(j * .020 * far), lens=float(v[6]), fstop=float(T((26, 4), (34, 9), (44, 7), (58, 7), (84, 7), (112, 9))(g)), focus=fo, roll=float(j[1]) * .5)
    camera(R, n, cam, hand=lambda g: .35 if g < 80 else .35 - .27 * min(1, (g - 80) / 30), seed=41, off=off)

LOGO_AT, LOGO_W = Vector((0, .585, TOP)), .83
def put_logo(R, F, off):
    """It falls, slams on LOGO, takes one small bounce and stands."""
    root, parts = W3.logo(LOGO_W); L_, E_ = [], []
    for o in parts: bpy.data.collections['cars'].objects.link(o)
    for f in F:
        g = f + off; u = LOGO - g
        z = .0080 * u * u + .034 * u if u > 0 else .013 * 4 * (-u - .6) * (5.4 + u) / 4.8 ** 2 if .6 < -u < 5.4 else .003 * 4 * (-u - 5.4) * (8 + u) / 2.6 ** 2 if 5.4 < -u < 8 else 0
        r = 2.6 * min(1, u / 6) if u > 0 else -1.0 * ring(g, LOGO, 9, 2.6)
        p = -3 * min(1, u / 6) if u > 0 else 1.1 * ring(g, LOGO, 7, 2.6)
        z += LOGO_W * .5 * abs(math.sin(math.radians(r))) * (1 if u <= 0 else 0) + .02 * abs(math.sin(math.radians(p)))
        L_.append(tuple(LOGO_AT + Vector((0, 0, z)))); E_.append((math.radians(p), math.radians(r), 0))
    bake(root, 'location', F, L_); bake(root, 'rotation_euler', F, E_)
    hide = [1.0 if f + off < LOGO - 12 else 0.0 for f in F]
    for o in parts:
        for f, h in zip(F, hide): o.hide_render = bool(h); o.keyframe_insert('hide_render', frame=f)
    return parts

def light_up(R, n, off):
    P = T((0, 1), (25, 1.05), (28, 2.2, 'i2'), (30, 2.2), (33, 1.0, 'o2'), (56, .75), (84, .5), (100, .5), (119, 1.2), (229, 1.2))
    power(R.tv, n, lambda f: float(P(f + off)))
    sp = R.tv.spill.outputs[0]; SP = T((10, 4.5), (28, 13, 'i2'), (30, 11), (34, 5, 'o2'), (229, 6))        # the white throws far more than it shows
    for f in range(-1, n + 1): sp.default_value = float(SP(f + off)); sp.keyframe_insert('default_value', frame=f)
    for q in R.tv.tree.nodes:                   # no lamps mirrored in the glass here: it would sit under the logo
        if q.type == 'BSDF_PRINCIPLED': q.inputs['Specular IOR Level'].default_value = 0
    top = bpy.data.materials['oak top'].node_tree.nodes['Principled BSDF'].inputs; top['Coat Weight'].default_value = .55; top['Coat Roughness'].default_value = .20       # polished: a soft mirror for toys and letters
    for m in bpy.data.materials:                  # the same enamel, less milk: these four are the stars now
        if m.name.startswith('toy '):
            for q in m.node_tree.nodes:
                if q.type == 'HUE_SAT': q.inputs['Saturation'].default_value = 1.4
    def lamp(name, loc, aim, col, size, tr, cars=False):
        o = R.key(loc, aim, 0, col, size, name=name); energy(o, n, lambda f: float(tr(f + off)))
        if cars: o.visible_glossy = False; o.light_linking.receiver_collection = bpy.data.collections['cars']       # the toys only: no pool of light on wood and wall
        return o
    lamp('hero warm', (-.62, -.62, 1.35), (.02, .20, TOP + .05), (1, .84, .68), .7, T((26, .8), (33, 4, 'io'), (50, 9), (100, 8), (124, 5), (229, 5)))
    lamp('hero cool', (1.05, -.15, .80), (.05, .2, TOP), (.55, .68, 1), .5, T((26, .2), (40, 2.0, 'io'), (229, 3.0)))
    lamp('toys', (-.55, -.60, 1.45), (0, .16, TOP + .05), (1, .88, .72), .8, T((28, 0), (35, 7), (56, 10), (78, 8), (124, 15), (229, 15)), True)
    lamp('logo key', (-.50, -.62, 1.55), tuple(LOGO_AT + Vector((0, 0, .22))), (1, .90, .76), .6, T((108, 0), (119, 20), (229, 20)), True).visible_glossy = True
    lamp('gold rim', (.10, 1.45, 1.62), (0, .35, .60), (1, .72, .38), .9, T((60, 0), (112, 16), (229, 16)), True)

def e3(R, n):
    R.shutter = .32          # she fills the lens: less smear
    F = list(range(-1, n + 1)); R.tv.show(HERE + '/cache/tv-e3')
    for q, (x, y) in STAGE.items():       # four players lean back from the light, and are gone
        i = PLAYERS.index(q); o = (0, 1.5, .5, 2)[i]
        back = T((7 + o, 0), (13 + o, .14), (16 + o, .24, 'o2'), (25 + o, 1.8, 'i2'))
        h = Held(lambda f, x=x, y=y, back=back, i=i: dict(loc=(x, y - .06 * back(f), .75 - .30 * back(f)), pitch=27 + 24 * back(f), tilt=(5, 4, -4, -5)[i] + (-9, 7, -8, 10)[i] * back(f), yaw=-x * 14), seed=60 + i)
        phone(R.phones[q], n, h)
    deepen(); put_cars(R, F, 0); confetti(F, 0); sparks(F, 0); props(R, F, 0); view(R, n, 0); light_up(R, n, 0)

def e4(R, n):
    F = list(range(-1, n + 1)); R.tv.show(HERE + '/cache/tv-e4')
    for p in R.phones.values(): p.away()
    deepen(); put_cars(R, F, N3); put_logo(R, F, N3); confetti(F, N3); props(R, F, N3); view(R, n, N3); light_up(R, n, N3)
