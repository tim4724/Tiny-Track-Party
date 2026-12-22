# The living room: metres, X right, Y toward the TV wall, Z up. Night, practical lamps,
# and the TV as the key light. living() returns nothing the shots need; lib.py owns
# the TV, the phones, the hands and the cars.
import math, random, os
import bpy
import numpy as np
from geo import *

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '../../..'))
KIT = ROOT + '/public/assets/toycar/'
WALL_Y = 2.30
TABLE = (0.0, 0.34, 0.40)           # centre x, y and the height of the coffee table's top
TABLE_SIZE = (1.24, 0.70)
WARM = (1.0, .50, .20)

def light(name, kind, loc, power, col, size=.05, rot=None, aim=None, spread=None, size_y=None, camera=False):
    l = bpy.data.lights.new(name, kind); l.energy = power; l.color = col
    if kind == 'AREA':
        l.size = size
        if size_y: l.shape = 'RECTANGLE'; l.size_y = size_y
        if spread: l.spread = math.radians(spread)
    else: l.shadow_soft_size = size
    o = bpy.data.objects.new(name, l); bpy.context.scene.collection.objects.link(o); o.location = loc
    if aim: o.rotation_euler = (Vector(aim) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
    elif rot: o.rotation_euler = rot
    o.visible_camera = camera; o.visible_glossy = False
    return o

def toy(name, loc, height, yaw=0, parent=None, bevel=.012):
    """One of the game's own models as a painted toy, scaled to a height."""
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=KIT + name + '.glb')
    new = [o for o in bpy.data.objects if o not in before]
    bpy.context.view_layer.update()
    pts = [o.matrix_world @ Vector(c) for o in new if o.type == 'MESH' for c in o.bound_box]
    lo, hi = [min(p[i] for p in pts) for i in range(3)], [max(p[i] for p in pts) for i in range(3)]
    k = height / (hi[2] - lo[2])
    root = empty(name, loc, (0, 0, math.radians(yaw)), parent); root.scale = (k,) * 3
    for o in new:
        if o.parent is None:
            o.parent = root; o.location = o.location - Vector(((lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, lo[2]))
        if o.type == 'MESH':
            o.data.materials.clear(); o.data.materials.append(paint())
            soften(o, bevel / k)
    return root

def soften(o, width, seg=3):
    """Round the toy's chamfered edges; the atlas swatches are flat enough to stretch."""
    me = o.data
    if me.has_custom_normals:
        bpy.context.view_layer.objects.active = o
        with bpy.context.temp_override(object=o, active_object=o): bpy.ops.mesh.customdata_custom_splitnormals_clear()
    w = o.modifiers.new('weld', 'WELD'); w.merge_threshold = 1e-4
    b = o.modifiers.new('round', 'BEVEL'); b.width = width; b.segments = seg; b.limit_method = 'ANGLE'; b.angle_limit = math.radians(24)
    b.harden_normals = False; b.use_clamp_overlap = True
    me.polygons.foreach_set('use_smooth', [True] * len(me.polygons))
    a = [e for e in me.attributes if e.name == 'sharp_edge']
    if a: me.attributes.remove(a[0])

_paint = {}
def paint(gloss=True):
    """The game's colour atlas as toy paint: glossy enamel on the colours, soft rubber on the darks."""
    if gloss in _paint: return _paint[gloss]
    img = bpy.data.images.load(KIT + 'Textures/colormap.png', check_existing=True)
    n = Nodes('toy paint' if gloss else 'toy matte')
    t = n.n('TexImage', image=img, interpolation='Linear').outputs[0]
    lum = n.n('RGBToBW', {'Color': t}).outputs[0]
    k = n.ramp(lum, (.03, (0, 0, 0)), (.09, (1, 1, 1)))        # 0 on rubber, 1 on paint
    c = n.n('HueSaturation', {'Color': t, 'Saturation': 1.12, 'Value': 1.0}).outputs[0]
    n.bsdf(Base_Color=c, Roughness=n.n('MapRange', {'Value': k, 'To Min': .5, 'To Max': .28}).outputs[0],
           Coat_Weight=n.math('MULTIPLY', k, .9 if gloss else 0), Coat_Roughness=.06, Coat_IOR=1.5)
    _paint[gloss] = n.m
    return n.m

# ---- pieces ------------------------------------------------------------------

def shell():
    n = Nodes('plaster')
    a = n.n('TexNoise', {'Vector': n.coord(), 'Scale': 3.0, 'Detail': 6.0, 'Roughness': .6}).outputs[0]
    b = n.n('TexNoise', {'Vector': n.coord(), 'Scale': 60.0, 'Detail': 4.0}).outputs[0]
    n.bsdf(Base_Color=n.ramp(a, (.3, lin('#2d5768')), (.75, lin('#3f7285'))), Roughness=.85, Specular_IOR_Level=.25,
           Normal=bump(n, n.math('ADD', a, n.math('MULTIPLY', b, .3)), .35, .006))
    wall = n.m
    W, D, H = 2.75, 2.75, 2.7
    for nm, s, l in (('back', (2 * W + .2, .1), (0, WALL_Y + .05, 0)), ('rear', (2 * W + .2, .1), (0, -D - .05, 0))):
        box(nm + ' wall', s[0], s[1], H, .01, wall, loc=l)
    for sx in (-1, 1): box('side wall', .1, WALL_Y + D + .2, H, .01, wall, loc=(sx * (W + .05), (WALL_Y - D) / 2, 0))
    box('ceiling', 2 * W + .3, WALL_Y + D + .3, .1, .01, plain('ceiling', '#6c675f', .9), loc=(0, (WALL_Y - D) / 2, H))
    trim = plain('trim', '#d9cdb8', .45)
    box('skirting', 2 * W, .03, .13, .012, trim, loc=(0, WALL_Y - .012, 0))
    # floor: planks
    n = Nodes('floor')
    c = n.coord()
    br = n.n('TexBrick', {'Vector': n.n('Mapping', {'Vector': c, 'Rotation': (0, 0, math.pi / 2)}).outputs[0], 'Scale': 1.0, 'Mortar Size': .0025, 'Brick Width': 1.3,
                          'Row Height': .14, 'Color1': (.2, .2, .2, 1), 'Color2': (.9, .9, .9, 1), 'Mortar': (0, 0, 0, 1)})
    g = n.n('TexNoise', {'Vector': n.coord((22, 1.6, 22)), 'Scale': 2.2, 'Detail': 6.0, 'Distortion': .6}).outputs[0]
    f = n.math('ADD', n.math('MULTIPLY', n.n('RGBToBW', {'Color': br.outputs[0]}).outputs[0], .35), n.math('MULTIPLY', g, .65))
    col = n.mix(br.outputs[1], n.ramp(f, (.25, lin('#4a2a18')), (.75, lin('#9a6238'))), lin('#1c0f08'))
    n.bsdf(Base_Color=col, Roughness=n.math('ADD', .28, n.math('MULTIPLY', g, .2)), Normal=bump(n, n.math('SUBTRACT', n.math('MULTIPLY', g, .15), br.outputs[1]), .4, .002))
    box('floor', 2 * W + .2, WALL_Y + D + .2, .1, .005, n.m, loc=(0, (WALL_Y - D) / 2, -.1))

def window(x=-1.86, z=1.46, w=1.02, h=1.34):
    n = Nodes('night')
    sep = n.n('SeparateXYZ', {'Vector': n.coord()})
    y = n.math('DIVIDE', sep.outputs[1], h / 2)
    sky = n.ramp(n.math('MULTIPLY_ADD', y, .5, .5), (0, lin('#3b6cc4')), (.45, lin('#1f3f94')), (1, lin('#0c1c52')))
    d = n.n('VectorMath', {0: n.coord(), 1: (.20, .30, 0)}, operation='DISTANCE').outputs['Value']
    moon = n.math('SUBTRACT', 1.0, n.math('SMOOTH_MIN', 1.0, n.math('MAXIMUM', 0.0, n.math('MULTIPLY', n.math('SUBTRACT', d, .085), 160.0)), 0.0))
    halo = n.math('POWER', n.math('MAXIMUM', 0.0, n.math('SUBTRACT', 1.0, n.math('MULTIPLY', d, 1.7))), 3.0)
    vo = n.n('TexVoronoi', {'Vector': n.coord(), 'Scale': 9.0})
    star = n.math('LESS_THAN', vo.outputs['Distance'], .035)
    c = n.mix(star, sky, lin('#dfe8ff'))
    c = n.mix(n.math('MULTIPLY', halo, .55), c, lin('#8fb2ff')); c = n.mix(moon, c, lin('#fff4d6'))
    e = n.n('Emission', {'Color': c, 'Strength': n.math('ADD', .85, n.math('MULTIPLY', moon, 1.6))})
    n.put(n.out.inputs[0], e); n.m.cycles.emission_sampling = 'NONE'
    y0 = WALL_Y - .004
    loft('night sky', w, h, .10, [(0, 0), (0, .002)], n.m, loc=(x, y0, z), rot=(math.pi / 2, 0, 0))
    tr = plain('window paint', '#efe6d4', .4)
    fr = loft('window frame', w + .14, h + .14, .16, [(0, 0), (0, .04)] + arc(.022, .04, .022, 180, 90, 5) + arc(.055, .045, .017, 90, 0, 4)[0:] + [(.075, .0)], tr, cap=(False, False), loc=(x, y0, z), rot=(math.pi / 2, 0, 0))
    for sx, a, b in ((0, .03, h), (1, w, .03)):
        loft('bar', a, b, .012, [(0, 0), (0, .02), (.006, .028), (.012, .03)], tr, loc=(x, y0, z + (.10 if sx else 0)), rot=(math.pi / 2, 0, 0))
    box('sill', w + .26, .15, .035, .015, tr, loc=(x, WALL_Y - .07, z - h / 2 - .10))
    cloth = fabric('linen', '#c06a4c', .35, .9, 1.6)
    for sx in (-1, 1):
        v, f = [], []
        NX, NZ = 90, 26
        for j in range(NZ + 1):
            q = j / NZ; pinch = 1 - .30 * math.exp(-((q - .40) / .17) ** 2)
            for i in range(NX + 1):
                u = i / NX
                wv = math.sin(u * math.pi * 2 * 5.5 + .5 * math.sin(q * 3)) * (.030 + .012 * (1 - q)) * (.65 + .35 * pinch)
                v.append((sx * (.30 * u * pinch), wv, q * (h + .52)))
        for j in range(NZ):
            for i in range(NX):
                a = j * (NX + 1) + i; f.append((a, a + 1, a + NX + 2, a + NX + 1))
        o = obj('curtain', v, f, cloth, sharp=None, loc=(x + sx * (w / 2 + .20) - sx * .30 + (0 if sx > 0 else 0), WALL_Y - .11, z - h / 2 - .22))
        o.location.x = x + sx * (w / 2 - .02)
        m = o.modifiers.new('t', 'SOLIDIFY'); m.thickness = .006
    tube('curtain rail', [(x - w / 2 - .42, WALL_Y - .11, z + h / 2 + .30), (x, WALL_Y - .11, z + h / 2 + .30), (x + w / 2 + .42, WALL_Y - .11, z + h / 2 + .30)], .013, plain('brass', '#c89545', .25, Metallic=1.0))
    light('moon', 'AREA', (x, WALL_Y - .25, z + .1), 26, (.30, .48, 1.0), w, aim=(.3, -.3, .5), size_y=h, spread=140)

def mushroom(loc, h=.36, r=.15, col='#ffb765', power=5.0, base='#d8643f', glowing=1.5):
    b = plain('lamp base ' + base, base, .3, Coat_Weight=.5)
    root = empty('lamp', loc)
    lathe('lamp foot', smooth([(0, 0), (r * .52, 0), (r * .56, .012), (r * .50, .03), (r * .16, .05), (r * .13, h * .4), (r * .17, h * .7), (0, h * .7)], 3), b, parent=root)
    n = Nodes('shade')
    z = n.n('SeparateXYZ', {'Vector': n.coord(kind='Generated')}).outputs[2]
    n.bsdf(Base_Color=lin('#ffd9a0'), Roughness=.35, Emission_Color=n.ramp(z, (0, lin('#ffd48a')), (.55, lin(col)), (1, lin('#f08a3c'))), Emission_Strength=n.math('MULTIPLY', n.math('SUBTRACT', 1.35, z), glowing))
    n.m.cycles.emission_sampling = 'NONE'
    lathe('lamp shade', smooth([(r * .86, h * .58), (r * 1.0, h * .60), (r * 1.02, h * .74), (r * .78, h * .95), (r * .3, h * 1.02), (0, h * 1.02)], 3), n.m, parent=root)
    light('lamp light', 'POINT', (loc[0], loc[1], loc[2] + h * .50), power, WARM, .05)
    light('lamp glow', 'POINT', (loc[0], loc[1] - r * 1.5, loc[2] + h * .95), power * .5, WARM, .08)

def plant(loc, h=1.0, n=11, seed=3, pot='#e7dccb', leaf=('#1d5b3c', '#2f8a55')):
    rnd = random.Random(seed)
    lathe('pot', smooth([(0, 0), (h * .13, 0), (h * .16, h * .04), (h * .175, h * .24), (h * .16, h * .26), (h * .145, h * .24), (h * .14, h * .20), (0, h * .20)], 3), plain('pot ' + pot, pot, .55), loc=loc)
    nn = Nodes('leaf %s' % leaf[0])
    u = nn.n('SeparateXYZ', {'Vector': nn.coord()}).outputs[1]
    rib = nn.math('ABSOLUTE', nn.math('SINE', nn.math('MULTIPLY', nn.math('ADD', u, nn.math('ABSOLUTE', nn.n('SeparateXYZ', {'Vector': nn.coord()}).outputs[0])), 55.0)))
    nn.bsdf(Base_Color=nn.mix(rib, lin(leaf[0]), lin(leaf[1])), Roughness=.35, Coat_Weight=.3, Coat_Roughness=.2, Subsurface_Weight=0.0, Normal=bump(nn, rib, .25, .003))
    st = plain('stem', '#3f7a48', .5)
    # one leaf, a cupped rounded heart
    v, f = [], []; A, B = 26, 12
    for i in range(A + 1):
        t = i / A; w = math.sin(math.pi * min(1, t ** .62)) ** .8 * .40 if 0 < t < 1 else 0
        for j in range(B + 1):
            s = 2 * j / B - 1
            v.append((s * w, t, .10 * abs(s) ** 1.6 * w / .4 - .32 * t * t))
    for i in range(A):
        for j in range(B):
            a = i * (B + 1) + j; f.append((a, a + 1, a + B + 2, a + B + 1))
    L = obj('leaf', v, f, nn.m, sharp=None); so = L.modifiers.new('t', 'SOLIDIFY'); so.thickness = .018; L.location = (0, 0, -9)
    for k in range(n):
        a = k * 2.4 + rnd.uniform(-.3, .3); q = k / max(1, n - 1)
        el = math.radians(38 + 42 * q); ln = h * rnd.uniform(.42, .62) * (.75 + .5 * q)
        p0 = Vector(loc) + Vector((0, 0, h * .2)); d = Vector((math.cos(a) * math.cos(el), math.sin(a) * math.cos(el), math.sin(el)))
        p1 = p0 + d * ln
        if p1.y > WALL_Y - .2: p1.y = WALL_Y - .2
        mid = (p0 + p1) / 2 + Vector((0, 0, ln * .12))
        tube('stem', [p0, mid, p1], h * .008, st)
        c = copy(L, p1); s = h * rnd.uniform(.30, .40); c.scale = (s, s, s)
        c.rotation_euler = Matrix.Rotation(a - math.pi / 2, 4, 'Z').to_euler(); c.rotation_euler.x = math.radians(rnd.uniform(-5, 30))

def strings():
    """Warm bulbs sagging along the wall: bokeh for every close-up."""
    cable = plain('cable', '#20242a', .6)
    bulb = glow('bulb', '#ffb45e', 9.0); cap = plain('bulb cap', '#2a2622', .4)
    B = lathe('bulb', smooth([(0, -.052), (.016, -.048), (.021, -.030), (.012, -.008), (.008, 0), (0, 0)], 3), bulb, n=20); B.location.z = -9
    C = lathe('cap', smooth([(0, -.010), (.0105, -.010), (.0105, .012), (0, .014)], 2), cap, n=16); C.location.z = -9
    posts = [(-2.70, 2.42), (-1.16, 2.34), (.05, 2.40), (1.18, 2.33), (2.70, 2.45)]
    for (x0, z0), (x1, z1) in zip(posts, posts[1:]):
        pts = []
        for i in range(17):
            t = i / 16; pts.append((x0 + (x1 - x0) * t, WALL_Y - .06, z0 + (z1 - z0) * t - .26 * 4 * t * (1 - t)))
        tube('cable', pts, .0032, cable, n=6)
        for i in range(1, 16, 2):
            copy(B, pts[i]); copy(C, pts[i])
        light('string glow', 'AREA', ((x0 + x1) / 2, WALL_Y - .22, (z0 + z1) / 2 - .22), 2.0, WARM, x1 - x0, aim=((x0 + x1) / 2, WALL_Y, (z0 + z1) / 2 - .35), size_y=.10)

def posters():
    fr = plain('oak frame', '#b98952', .4)
    def poster(x, z, w, h, paintit):
        n = Nodes('poster'); c = paintit(n, w, h)
        n.bsdf(Base_Color=c, Roughness=.6)
        loft('poster', w, h, .02, [(0, 0), (0, .004)], n.m, loc=(x, WALL_Y - .004, z), rot=(math.pi / 2, 0, 0))
        loft('poster frame', w + .05, h + .05, .035, [(0, 0), (0, .018), (.006, .024), (.018, .024), (.026, .016), (.026, 0)], fr, cap=(False, False), loc=(x, WALL_Y - .004, z), rot=(math.pi / 2, 0, 0))
    def sunset(n, w, h):
        s = n.n('SeparateXYZ', {'Vector': n.coord()}); x, y = s.outputs[0], s.outputs[1]
        d = n.n('VectorMath', {0: n.coord(), 1: (0, .05, 0)}, operation='DISTANCE').outputs['Value']
        c = n.mix(n.math('LESS_THAN', d, .105), lin('#f3dcb4'), lin('#e8603c'))
        for a, b, off, col in ((13, .030, -.03, '#3f8f8a'), (17, .024, -.09, '#1f5a66'), (9, .03, -.16, '#f0a63c')):
            hgt = n.math('ADD', off, n.math('MULTIPLY', b, n.math('SINE', n.math('ADD', n.math('MULTIPLY', x, a), a))))
            c = n.mix(n.math('LESS_THAN', y, hgt), c, lin(col))
        return c
    poster(2.14, 1.98, .40, .50, sunset)

def shelves():
    w = wood('shelf wood', '#7d4a28', '#c08450', 1.4)
    for z, x, L in ((1.52, 1.86, 1.12), (1.10, 1.86, 1.12)):
        box('shelf', L, .22, .035, .014, w, loc=(x, WALL_Y - .12, z))
    y = WALL_Y - .13
    toy('set-castle-watchtower', (1.46, y, 1.555), .27, 200)
    toy('set-toy-dragon', (1.84, y, 1.555), .15, 30)
    toy('vehicle-monster-truck', (2.20, y, 1.555), .13, 215)
    toy('set-block-towers', (1.47, y, 1.135), .20, 20)
    toy('set-windmill', (2.24, y, 1.135), .26, 200)
    cols = ('#d8643f', '#e9b44c', '#3f8f8a', '#efe6d4', '#7a4a86', '#2f5f9a')
    x = 1.72
    for i, c in enumerate(cols):
        h = (.20, .23, .19, .215, .20, .225)[i]; t = (.026, .034, .022, .03, .028, .024)[i]
        box('book', t, .15, h, .006, plain('book ' + c, c, .6), loc=(x + t / 2, y, 1.135)); x += t + .002

def sideboard():
    w = wood('walnut', '#4b2917', '#8d5530', 1.0)
    dr = wood('walnut light', '#6b3c20', '#aa6c3f', 1.0)
    box('sideboard', 2.30, .44, .40, .035, w, loc=(0, WALL_Y - .26, .13), r=.07)
    k = lathe('knob', smooth([(0, 0), (.010, 0), (.010, .012), (.019, .018), (.019, .028), (0, .030)], 3), plain('brass2', '#d6a04c', .25, Metallic=1.0)); k.location.z = -9
    for i in range(4):
        x = -.825 + .55 * i
        loft('drawer', .52, .31, .03, [(0, 0), (0, .010)] + arc(.012, .010, .012, 180, 90, 5), dr, loc=(x, WALL_Y - .478, .33), rot=(math.pi / 2, 0, 0))
        copy(k, (x, WALL_Y - .498, .40), (math.pi / 2, 0, 0))
    for x in (-1.0, 1.0):
        for y in (-.12, .12):
            lathe('leg', smooth([(0, 0), (.016, 0), (.026, .14), (0, .14)], 2), dr, n=20, loc=(x, WALL_Y - .26 + y, 0))
    mushroom((-1.00, WALL_Y - .24, .53), .34, .125, power=9.0)
    toy('set-pirate-ship', (1.00, WALL_Y - .25, .53), .32, 150)

def table():
    w = wood('oak top', '#8a5830', '#c78f57', 1.0, .30)
    x, y, z = TABLE
    box('table top', *TABLE_SIZE, .045, .020, w, r=.20, n=8, loc=(x, y, z - .045))
    box('table shelf', TABLE_SIZE[0] - .26, TABLE_SIZE[1] - .24, .02, .009, w, r=.14, loc=(x, y, .14))
    for sx in (-1, 1):
        for sy in (-1, 1):
            tube('table leg', [(x + sx * .47, y + sy * .22, z - .03), (x + sx * .49, y + sy * .235, .2), (x + sx * .52, y + sy * .26, .012)], .020, w)
    for i, (c, s) in enumerate((('#d8643f', .30), ('#efe6d4', .27), ('#3f8f8a', .24))):
        box('table book', s, s * .72, .03, .008, plain('tb' + c, c, .6), loc=(x + .22, y, .16 + i * .031), rot=(0, 0, .2 * i))

def popcorn(loc, r=.115, seed=5):
    g = plain('bowl', '#2f6f78', .25, Coat_Weight=.8)
    prof = smooth([(0, 0), (r * .5, 0), (r * .62, .006), (r * .98, r * .52), (r * 1.02, r * .62), (r * .97, r * .64), (r * .90, r * .56), (r * .5, r * .12), (0, r * .10)], 3)
    lathe('snack bowl', prof, g, n=64, loc=loc)
    rnd = random.Random(seed)
    m = Nodes('popcorn'); q = m.n('TexNoise', {'Vector': m.coord(), 'Scale': 60.0, 'Detail': 3.0}).outputs[0]
    m.bsdf(Base_Color=m.ramp(q, (.30, lin('#f0c878')), (.48, lin('#fff6de'))), Roughness=.75, Normal=bump(m, q, .4, .002))
    kinds = []
    for k in range(4):
        bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=4, radius=1); o = bpy.context.object
        lob = [np.array((rnd.gauss(0, 1), rnd.gauss(0, 1), rnd.gauss(0, 1))) for _ in range(13)]; lob = [l / np.linalg.norm(l) for l in lob]
        for v in o.data.vertices:
            d = np.array(v.co); v.co = Vector(d * (.52 + .62 * max(max(0, d @ l) ** 9 for l in lob) + .10 * sum(max(0, d @ l) ** 22 for l in lob)))
        o.data.materials.append(m.m); o.data.polygons.foreach_set('use_smooth', [True] * len(o.data.polygons)); o.location.z = -9; o.name = 'pop'; kinds.append(o)
    for i in range(95):
        a = i * 2.39996; q = math.sqrt(i / 95)
        copy(kinds[i % 4], (loc[0] + math.cos(a) * q * r * .76, loc[1] + math.sin(a) * q * r * .76, loc[2] + r * .56 + .036 * (1 - q * q) + rnd.uniform(-.003, .004)),
             [rnd.uniform(0, 6.28) for _ in range(3)], r * rnd.uniform(.10, .135))
    for dx, dy in ((.15, -.05), (.17, .02)):
        copy(kinds[0], (loc[0] + dx, loc[1] + dy, loc[2] + .009), (dx * 9, 1, 2), r * .11)

def mug(loc, col, yaw=0, r=.042, h=.088):
    m = plain('mug ' + col, col, .28, Coat_Weight=.6)
    root = empty('mug', loc, (0, 0, yaw))
    lathe('mug body', smooth([(0, .003), (r * .70, 0), (r * .92, .006), (r, .02), (r, h * .9), (r * 1.0, h), (r * .93, h), (r * .90, h * .9), (r * .88, .02), (0, .012)], 3), m, parent=root)
    lathe('cocoa', [(0, h * .80), (r * .90, h * .80)], plain('cocoa', '#4a2613', .15), parent=root)
    tube('mug handle', [(r * .9, 0, h * .78), (r * 1.55, 0, h * .80), (r * 1.75, 0, h * .5), (r * 1.45, 0, h * .24), (r * .9, 0, h * .26)], .0068, m, parent=root)

def sofa(y=-1.12):
    v = fabric('velvet', '#c27a2c', .9, .7, 1.0, '#ffcf8a', .06)
    root = empty('sofa', (0, y, 0))
    puff('sofa base', 2.34, .92, .28, v, p=9, loc=(0, 0, .22), parent=root)
    for i in (-1, 0, 1):
        puff('seat', .70, .74, .20, v, p=5, crown=.18, loc=(i * .67, .09, .40), parent=root)
        puff('back', .69, .24, .50, v, p=4.5, crown=.1, loc=(i * .67, -.30, .66), rot=(math.radians(-10), 0, 0), parent=root)
    puff('sofa back', 2.36, .22, .74, v, p=8, loc=(0, -.42, .46), parent=root)
    for s in (-1, 1): puff('arm', .24, .94, .52, v, p=5, loc=(s * 1.13, 0, .36), parent=root)
    puff('pillow', .42, .15, .42, knit('knit teal', '#1f4f58', '#4f9aa0', 70), p=3, loc=(-.78, .02, .68), rot=(math.radians(-18), .1, .25), parent=root)
    puff('pillow', .40, .14, .40, fabric('coral', '#d8643f', .7), p=3, loc=(.80, .02, .67), rot=(math.radians(-18), -.1, -.3), parent=root)

PROPS = {}        # things on the table a shot may push aside: name -> empty

def living():
    PROPS.clear(); PROPS.update({k: empty(k) for k in ('bowl', 'mugs')})
    shell(); window(); shelves(); sideboard(); table(); strings(); posters(); sofa()
    rug = box('rug', 2.7, 1.9, .022, .010, knit('rug knit', '#b39a7c', '#f1e4cc', 34), r=.42, n=5, loc=(0, .22, 0))
    plant((-2.36, 1.86, 0), 1.05, 12, 3)
    # a reading lamp in the right corner
    b = plain('lamp black', '#23262b', .35); x, y = 2.36, 1.62
    lathe('floor lamp foot', smooth([(0, 0), (.15, 0), (.15, .022), (.02, .03), (0, .03)], 2), b, loc=(x, y, 0))
    tube('floor lamp pole', [(x, y, .02), (x, y, .7), (x, y, 1.42)], .011, b)
    n = Nodes('linen shade'); z = n.n('SeparateXYZ', {'Vector': n.coord(kind='Generated')}).outputs[2]
    n.bsdf(Base_Color=lin('#f0d2a0'), Roughness=.8, Emission_Color=n.ramp(z, (0, lin('#ffc46e')), (1, lin('#ef8f43'))), Emission_Strength=1.3); n.m.cycles.emission_sampling = 'NONE'
    lathe('linen shade', [(.20, 0), (.204, .004), (.150, .270), (.146, .272), (.146, .268), (.198, .004), (.20, 0)], n.m, loc=(x, y, 1.36), sharp=None)
    light('reading down', 'POINT', (x, y, 1.40), 12, WARM, .06); light('reading up', 'POINT', (x - .02, y, 1.72), 9, WARM, .06)
    light('halo', 'AREA', (0, WALL_Y - .20, 1.09), 9, (.40, .50, 1.0), 1.5, aim=(0, WALL_Y, 1.09), size_y=.75)
    def group(name, make):
        old = set(bpy.data.objects); make()
        for o in set(bpy.data.objects) - old:
            if o.parent is None: o.parent = PROPS[name]
    group('bowl', lambda: popcorn((-.40, .54, TABLE[2])))
    group('mugs', lambda: (mug((.40, .56, TABLE[2]), '#e9b44c', .6), mug((.52, .47, TABLE[2]), '#efe6d4', 2.4)))
    puff('pouf', .56, .56, .40, knit('knit pouf', '#8f3f2a', '#d8744e', 40), p=2.8, loc=(1.42, .55, .20))
    # soft fill so the darks keep their shape: cool from the room behind, warm from the right
    light('fill', 'AREA', (0, -2.4, 2.4), 7, (.55, .62, 1.0), 2.2, aim=(0, .3, .5))
    light('warm side', 'AREA', (2.55, .3, 1.7), 9, WARM, .5, aim=(0, .1, .5), size_y=.9)
    w = bpy.data.worlds.new('w'); bpy.context.scene.world = w; w.use_nodes = True
    w.node_tree.nodes['Background'].inputs[0].default_value = (.02, .03, .06, 1); w.node_tree.nodes['Background'].inputs[1].default_value = .4
