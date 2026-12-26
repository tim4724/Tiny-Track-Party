# The living room of the trailer: the game's own Playroom world as a real room. Metres, X right, Y toward the TV wall, Z up.
# Flat matte colours, round shapes, one sun over our left shoulder that throws a window on the wall right of the TV, the game's hills outside.
# Every material is one plain colour: nothing here is finer than a pixel, nothing can flicker.
# One file for every crew: same names and places as the old living.py (living, light, toy, paint, soften, WALL_Y, TABLE, KIT, PROPS).
# lib.py calls dress(<clip id>) by itself; the crews' bare_wall() finds nothing loose to move, and that is right.
import math, os, random, re
import bpy
import numpy as np
from geo import *

ROOT = os.path.dirname(os.path.abspath(__file__))
while not os.path.isdir(ROOT + '/public/assets/toycar'): ROOT = os.path.dirname(ROOT)
KIT = ROOT + '/public/assets/toycar/'
WALL_Y = 2.30
TABLE = (0.0, 0.34, 0.40); TABLE_SIZE = (1.24, 0.70)
# all colours, one place. Khronos PBR Neutral (lib.compose, the crews' alpha()) takes about .04 off each channel, so they are written a little lighter than they arrive.
C = dict(wall='#ecd9b6', board='#fffaf0', trim='#fffaf0', body='#d29a66', top='#dfab78', door='#7aa29c', knob='#fbeed6', floor=('#eed9ba', '#e8d1b0', '#f3e0c4'), seam='#c9ad88',
         curtain='#35a09c', tie='#e2ab45', rod='#c98f5c', foot='#2a9591', shade='#fff0d2', cream='#fbf1df', rug='#dccaa6', rug2='#f0e2c6', table='#cfb08a', bowl='#35a09c', shelf='#d9a673',
         pot='#d9704f', soil='#6b4a36', stool='#d29a66', hills=('#7cc04a', '#66b04a', '#90cb62'))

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

def toy(name, loc, height, yaw=0, parent=None, bevel=.012, drop=None):
    """One of the game's own models, scaled to a height; drop = parts that are too small to read, by name."""
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=KIT + name + '.glb')
    if drop: [bpy.data.objects.remove(o) for o in set(bpy.data.objects) - before if re.match(drop, o.name)]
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
def paint(gloss=True, sat=1.0, val=1.0):
    """The game's colour atlas, flat; sat and val calm a loud toy."""
    k = (sat, val)
    if k not in _paint:
        n = Nodes('toy'); t = n.n('TexImage', image=bpy.data.images.load(KIT + 'Textures/colormap.png', check_existing=True), interpolation='Linear').outputs[0]
        n.bsdf(Base_Color=t if k == (1, 1) else n.n('HueSaturation', {'Color': t, 'Saturation': sat, 'Value': val}).outputs[0]); _paint[k] = n.m
    return _paint[k]
def repaint(root, m):
    for o in root.children_recursive:
        if o.type == 'MESH': o.data.materials.clear(); o.data.materials.append(m)

# ---- pieces ------------------------------------------------------------------

def shell():
    W, D, H = 2.75, 2.75, 2.7; wall = plain('wall', C['wall']); X, Z, w, h = WIN
    # the wall with the window's opening
    x0, x1, z0, z1 = X - w / 2, X + w / 2, Z - h / 2, Z + h / 2; y = WALL_Y
    for a, b, c, d in ((-W - .1, x0, 0, H), (x1, W + .1, 0, H), (x0, x1, 0, z0), (x0, x1, z1, H)):
        obj('back wall', [(a, y, c), (b, y, c), (b, y, d), (a, y, d)], [(0, 1, 2, 3)], wall, sharp=None)
    for sx in (-1, 1): box('side wall', .1, y + D + .2, H, .01, wall, loc=(sx * (W + .05), (y - D) / 2, 0))
    # boards up to the window sill, each one round at its edges
    bd, tr = plain('board', C['board']), plain('trim', C['trim']); p = .19; b0 = None
    for i in range(-15, 16):
        if b0 is None: b0 = loft('panel', p - .004, BOARDS, .012, [(0, 0), (0, .008)] + arc(.010, .008, .010, 180, 90, 6), bd, loc=(i * p, y + .002, BOARDS / 2), rot=(math.pi / 2, 0, 0))
        else: copy(b0, (i * p, y + .002, BOARDS / 2))
    box('rail', 2 * W, .05, .05, .018, tr, loc=(0, y - .02, BOARDS - .01)); box('skirting', 2 * W, .045, .15, .016, tr, loc=(0, y - .018, 0))
    # floor: wide planks, three tones, no grain
    mats = [plain('floor %d' % i, c) for i, c in enumerate(C['floor'])]; gap = plain('floor gap', C['seam']); P = .24
    obj('floor gap', [(-3, -3, -.012), (3, -3, -.012), (3, 2.4, -.012), (-3, 2.4, -.012)], [(0, 1, 2, 3)], gap, sharp=None)
    for i in range(-12, 13): box('plank', P - .007, 5.4, .05, .006, mats[(i * 2 + i // 3) % 3], loc=(i * P, -.35, -.05))

WIN = (-1.36, 1.50, .46, .84); BOARDS = .90              # the window's middle, width and height; how high the boards go
CLOTH = dict(right=(-1.225, -.985), left=(-1.49, -1.70)); HEM, HEAD, TIE = .955, 2.07, 1.28          # inner edge, outer edge
def drape(side, x0, x1, folds=3):
    """A curtain of three fat round folds, held at TIE towards its outer edge x1; it ends just above the boards, clear of the lamp."""
    s = 1 if x1 > x0 else -1; w = abs(x1 - x0); NX, NZ = 96, 56; v, f = [], []; y = WALL_Y - .13; amp = min(.045, .42 * w / folds)
    for j in range(NZ + 1):
        z = HEM + (HEAD - HEM) * j / NZ; d = z - TIE; q = math.exp(-(d / (.34 if d > 0 else .15)) ** 2); k = w * (1 - .46 * q)
        for i in range(NX + 1): u = i / NX; v.append((x1 - s * k * u, y - amp * (1 - .30 * q) * math.cos(u * 2 * math.pi * folds) * (-1), z))
    for j in range(NZ):
        for i in range(NX): a = j * (NX + 1) + i; f.append((a, a + 1, a + NX + 2, a + NX + 1))
    o = obj('curtain ' + side, v, f, _m('curtain'), sharp=None); m = o.modifiers.new('t', 'SOLIDIFY'); m.thickness = .012; m.offset = 0; b = o.modifiers.new('r', 'BEVEL'); b.width = .005; b.segments = 3
    c = x1 - s * w * .27; k = loft('tieback ' + side, w * .54 + .03, .105, .05, [(.010, -.024), (0, -.016), (0, .016), (.010, .024)], _m('tie'), loc=(c, y, TIE)); k.modifiers.new('r', 'BEVEL').width = .008
    return o

_mat = {}
def _m(name):
    if name not in _mat: _mat[name] = plain('c ' + name, C[name])
    return _mat[name]

def window():
    X, Z, w, h = WIN; tr = _m('cream'); y = WALL_Y
    loft('window frame', w + .12, h + .12, .05, [(0, -.10), (0, .020)] + arc(.018, .020, .018, 180, 90, 5) + arc(.050, .020, .018, 90, 0, 5) + [(.068, -.10)], tr, cap=(False, False), loc=(X, y, Z), rot=(math.pi / 2, 0, 0))
    for a, b, c, q in ((.034, h, 0, 0), (w, .034, .10, .006)): loft('bar', a, b, .004, [(0, -.03), (0, .004), (.004, .010), (.010, .012)], tr, loc=(X, y + .03 + q, Z + c), rot=(math.pi / 2, 0, 0))
    box('sill', w + .20, .08, .045, .018, tr, loc=(X, y - .028, Z - h / 2 - .085))
    for k, e in CLOTH.items(): drape(k, *e)
    a, b = CLOTH['left'][1] - .02, CLOTH['right'][1] + .02; z = HEAD + .012; tube('curtain rail', [(a, y - .13, z), ((a + b) / 2, y - .13, z), (b, y - .13, z)], .014, _m('rod'))
    for x in (a, b): puff('rail end', .046, .046, .046, _m('rod'), p=2, n=10, loc=(x, y - .13, z))

def outside():
    """The hills of Ribbon behind the glass: the game's own windmill and trees on round green hills, lit by a sun of their own."""
    old = set(bpy.data.objects); g = [plain('hill %d' % i, c) for i, c in enumerate(C['hills'])]
    for x, y, z, sx, sy, sz, m in ((-2.6, 7.0, -.75, 4.4, 3.4, 4.3, 0), (-5.6, 8.0, -.6, 5.0, 3.5, 4.9, 1), (-3.4, 13, -.5, 14, 6, 6.0, 2), (-9, 12, -.5, 9, 6, 6.6, 1)):
        puff('hill', sx, sy, sz, g[m], p=2, n=30, loc=(x, y, z))
    toy('set-windmill', (-3.75, 7.2, 1.18), 1.15, 25, bevel=.02); toy('set-windmill', (-5.4, 7.7, 1.72), 1.05, 50, bevel=.02)
    for x, y, z, s, a in ((-2.25, 6.4, 1.22, .62, 0), (-1.75, 6.6, 1.02, .55, 130), (-4.55, 7.0, 1.36, .55, 60), (-2.9, 6.3, 1.15, .40, 200)): repaint(toy('set-tree-oak', (x, y, z), s, a, bevel=.02), paint(sat=.92, val=.92))
    n = Nodes('sky'); z = n.n('SeparateXYZ', {'Vector': n.coord()}).outputs[2]
    e = n.n('Emission', {'Color': n.ramp(n.math('DIVIDE', z, 14.0), (.12, lin('#a9ddf7')), (.62, lin('#4aa8ea'))), 'Strength': 1.0}); n.put(n.out.inputs[0], e); n.m.cycles.emission_sampling = 'NONE'
    obj('sky', [(-34, 22, -4), (14, 22, -4), (14, 22, 16), (-34, 22, 16)], [(0, 1, 2, 3)], n.m, sharp=None)
    w = glow('cloud', '#ffffff', .93)
    for cx, cz, k in CLOUDS:
        for dx, dz, r in ((-1.0, 0, .42), (-.35, .22, .62), (.45, .26, .66), (1.1, .02, .46), (0, -.10, .5)): puff('cloud', 2.3 * r * k, .3, 1.5 * r * k, w, p=2, n=20, loc=(cx + dx * k, 20, cz + dz * k))
    return [o for o in bpy.data.objects if o not in old]
CLOUDS = ((-10.3, 6.1, .46), (-17.0, 6.3, .5))          # one whole cloud for each place we look from: straight, and from the right (wa3)

def lamp(loc, h=.32, r=.118):
    n = Nodes('shade'); n.bsdf(Base_Color=lin(C['shade']), Emission_Color=lin('#ffdf9c'), Emission_Strength=.10); n.m.cycles.emission_sampling = 'NONE'; shade = n.m          # it is on, a little
    root = empty('lamp', loc); b = _m('foot')
    lathe('lamp foot', smooth([(0, 0), (r * .60, 0), (r * .64, .016), (r * .50, .036), (r * .20, .05), (r * .19, h * .4), (r * .20, h * .7), (0, h * .7)], 3), b, parent=root)
    lathe('lamp shade', smooth([(0, h * .56), (r * .86, h * .56), (r * 1.02, h * .58), (r * 1.04, h * .74), (r * .80, h * .95), (r * .3, h * 1.02), (0, h * 1.02)], 3), shade, parent=root, sharp=None)

def tree(x=1.345, y=2.0):
    """The game's own oak in a pot on a round stool: its foot stands higher than any phone, so it never grows out of a hand."""
    root = empty('tree', (x, y, 0)); w = _m('stool'); r, h = .085, .15; z = .62
    lathe('stool top', smooth([(0, 0), (.120, 0), (.132, .010), (.132, .030), (.122, .040), (0, .040)], 3), w, loc=(0, 0, z - .04), parent=root)
    for i in range(3): a = math.radians(90 + 120 * i); tube('stool leg', [(math.cos(a) * .075, math.sin(a) * .075, z - .03), (math.cos(a) * .092, math.sin(a) * .092, z / 2), (math.cos(a) * .11, math.sin(a) * .11, .01)], .016, w, parent=root)
    lathe('pot', smooth([(0, 0), (r * .70, 0), (r * .78, .01), (r * .98, h * .80), (r * 1.10, h * .82), (r * 1.10, h), (r * .92, h), (r * .90, h * .9), (0, h * .9)], 2), _m('pot'), loc=(0, 0, z), parent=root)
    lathe('soil', [(0, h * .91), (r * .91, h * .91)], _m('soil'), loc=(0, 0, z), parent=root)
    t = toy('set-tree-oak', (0, 0, z + h * .85), .50, 20, parent=root, bevel=.008); repaint(t, paint(sat=.82, val=.58)); return root

def shelf():
    """One board of toys, all of them the game's own."""
    x, z = 1.22, 1.64; y = WALL_Y - .108; root = empty('shelf', (x, y, z))
    box('shelf board', .48, .20, .04, .016, _m('shelf'), parent=root); z = .04
    toy('set-castle-watchtower', (-.150, 0, z), .215, 118, bevel=.006, parent=root, drop=r'quad|Cone\.|Cube\.0(2[4-9]|[3-6])'); toy('set-board-teddy', (.012, -.012, z), .190, 0, bevel=.006, parent=root); toy('set-stacking-rings', (.165, -.01, z), .165, 0, bevel=.006, parent=root); return root

def sideboard():
    w, dr, top, kn = _m('body'), _m('door'), _m('top'), _m('knob'); y = WALL_Y - .26
    box('sideboard', 2.26, .43, .37, .030, w, loc=(0, y, .12), r=.05); box('sideboard top', 2.36, .49, .055, .024, top, loc=(0, y, .475), r=.07)
    for i in range(4):
        x = -.822 + .548 * i; loft('door', .500, .285, .042, [(0, 0), (0, .010)] + arc(.018, .010, .018, 180, 90, 8), dr, loc=(x, y - .214, .305), rot=(math.pi / 2, 0, 0))
        puff('knob', .046, .036, .046, kn, p=2.4, n=14, loc=(x + (.17 if i % 2 == 0 else -.17), y - .254, .345))
    for x in (-.98, .98):
        for dy in (-.13, .13): lathe('leg', smooth([(0, 0), (.026, 0), (.038, .13), (0, .13)], 2), w, n=24, loc=(x, y + dy, 0))
    lamp((-1.02, y + .01, .53)); PROPS['ship'] = toy('set-pirate-ship', (1.035, y + .015, .53), .245, 112, bevel=.005, drop='anim_bob:h|anim_flutter')

def table():
    x, y, z = TABLE; w = _m('table')
    box('table top', *TABLE_SIZE, .045, .021, w, r=.20, n=8, loc=(x, y, z - .045))
    for sx in (-1, 1):
        for sy in (-1, 1): tube('table leg', [(x + sx * .47, y + sy * .22, z - .03), (x + sx * .49, y + sy * .235, .2), (x + sx * .52, y + sy * .26, .012)], .022, w)

def bowl(loc, r=.115, seed=5):
    """The one thing on the table: a bowl of popcorn, big smooth pieces."""
    lathe('snack bowl', smooth([(0, 0), (r * .5, 0), (r * .62, .006), (r * .98, r * .52), (r * 1.03, r * .62), (r * .97, r * .65), (r * .90, r * .56), (r * .5, r * .12), (0, r * .10)], 3), _m('bowl'), n=64, loc=loc)
    rnd = random.Random(seed); m = plain('popcorn', '#f3e3bd'); kinds = []
    for k in range(3):
        bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=4, radius=1); o = bpy.context.object
        lob = [np.array((rnd.gauss(0, 1), rnd.gauss(0, 1), rnd.gauss(0, 1))) for _ in range(8)]; lob = [l / np.linalg.norm(l) for l in lob]
        for v in o.data.vertices: d = np.array(v.co); v.co = Vector(d * (.62 + .46 * max(max(0, d @ l) ** 6 for l in lob)))
        o.data.materials.append(m); o.data.polygons.foreach_set('use_smooth', [True] * len(o.data.polygons)); o.location.z = -9; o.name = 'pop'; kinds.append(o)
    for i in range(62):
        a = i * 2.39996; q = math.sqrt(i / 62)
        copy(kinds[i % 3], (loc[0] + math.cos(a) * q * r * .76, loc[1] + math.sin(a) * q * r * .76, loc[2] + r * .56 + .034 * (1 - q * q) + rnd.uniform(-.003, .004)), [rnd.uniform(0, 6.28) for _ in range(3)], r * rnd.uniform(.135, .165))

def living():
    PROPS.clear(); _mat.clear(); PROPS.update({k: empty(k) for k in ('bowl', 'mugs')}); old = set(bpy.data.objects)
    shell(); window(); sideboard(); table()
    box('rug', 2.7, 1.86, .022, .010, _m('rug2'), r=.40, n=6, loc=(0, .30, 0)); box('rug', 2.5, 1.66, .026, .010, _m('rug'), r=.31, n=6, loc=(0, .30, 0))
    PROPS['tree'], PROPS['shelf'] = tree(), shelf()
    was = set(bpy.data.objects); bowl((-.36, .50, TABLE[2]))
    for o in set(bpy.data.objects) - was: o.parent = PROPS['bowl']
    daylight(outside())
    home = empty('home')                    # everything hangs on one thing: the crews' bare_wall() moves loose pieces only
    for o in set(bpy.data.objects) - old:
        if o.parent is None and o.type != 'LIGHT' and o is not home: o.parent = home
PROPS = {}                       # what a shot may push aside, by name

def dress(id):
    """lib.Room.shot() calls this with the clip's id. The furniture stands still for the whole trailer; only what the frame would cut into a sliver steps out."""
    hide = lambda k: [setattr(o, 'hide_render', True) for o in PROPS[k].children_recursive]
    if id.startswith('steer'):              # close: the curtain is drawn over the window, the tree would be one leaf at the edge
        hide('tree')
        for n in ('curtain right', 'tieback right'): bpy.data.objects.remove(bpy.data.objects[n])
        o = drape('right', -1.80, CLOTH['right'][1], folds=3); o.parent = bpy.data.objects['home']; bpy.data.collections['fill lands on'].objects.link(o)
    if id.startswith(('press', 'fa', 'fb', 'fc', 'fd', 'steer', 'join')): hide('shelf')
    if id == 'join-a': hide('ship')
    if id.startswith(('ta', 'tb', 'td', 'wa', 'wb')):                    # the lower edge of the picture would cut the door knobs in half
        for o in bpy.data.objects:
            if o.name.split('.')[0] == 'knob': o.hide_render = True
    if id in ('press', 'fa', 'fb', 'fc', 'fd'): hide('bowl')          # the frame would cut the shelf's toys, and the bowl peeps in from below

SUN = Vector((.62, .70, -.42))   # the way it shines: over our left shoulder, so every shadow falls to the right and down
DAY, SUN_W, HAND_W, OUT_W = 1.17, 5.2, 1.0, 1.15          # the even light; the sun in the room, on hands and phones, on the hills
LEFT, FILL_W = ('back wall', 'panel', 'rail', 'skirting', 'curtain', 'tieback', 'window frame', 'bar', 'sill', 'lamp'), 15
def group(name, objs):
    c = bpy.data.collections.new(name)
    for o in objs: c.objects.link(o)
    return c
def sun(name, power, col, only=None, angle=3.0):
    s = light(name, 'SUN', (0, 0, 4), power, col, aim=Vector((0, 0, 4)) + SUN); s.data.angle = math.radians(angle)
    if only: g = group(name + ' only', only); s.light_linking.receiver_collection = g; s.light_linking.blocker_collection = g
    return s
# the sun's patches on the wall, in the wall's own metres: left, bottom, width, height; two panes by three
PATCHES = ((.60, .02, 1.16, 1.80),)
def daylight(out):
    """An even sky from everywhere (there is no ceiling: no camera looks up) and one sun, cut to a window's shape close before the wall."""
    w = bpy.data.worlds.new('w'); bpy.context.scene.world = w; w.use_nodes = True; b = w.node_tree.nodes['Background']; w.cycles.sampling_method = 'NONE'; b.inputs[0].default_value = (.97, .98, 1.0, 1); b.inputs[1].default_value = DAY
    s = sun('sun room', SUN_W, (1, .955, .87), angle=1.8); out = [o for o in out if o.type == 'MESH']
    sun('sun outside', OUT_W, (1, .95, .85), out)
    f = light('fill left', 'AREA', (-1.9, -.5, 1.7), FILL_W, (1, .97, .90), 1.6, aim=(-1.35, WALL_Y, .75))          # the window's own light on the boards beside it: they are cream, not grey
    f.light_linking.receiver_collection = group('fill lands on', [o for o in bpy.data.objects if o.name.startswith(LEFT)])
    walls = [o for o in bpy.data.objects if o.name.startswith(('side wall', 'back wall'))]
    c = group('sun passes', walls + out); s.light_linking.blocker_collection = c
    for x in c.collection_objects: x.light_linking.link_state = 'EXCLUDE'
    c = group('sun misses', out); s.light_linking.receiver_collection = c
    for x in c.collection_objects: x.light_linking.link_state = 'EXCLUDE'
    gy = 1.50; k = (WALL_Y - gy) / SUN.y; lean = .22; mat = plain('gobo', '#000000')
    for x0, z0, pw, ph in PATCHES:
        m = .055; U = [-9, 0, pw / 2 - m / 2, pw / 2 + m / 2, pw, 9]; a, b = ph / 3 - m / 2, ph / 3 + m / 2; V = [-9, 0, a, b, a + ph / 3, b + ph / 3, ph, 9]; v, f = [], []
        for b_ in V:
            for a in U: v.append((x0 + a - SUN.x * k, gy, z0 + b_ - lean * a - SUN.z * k))
        for j in range(7):
            for i in range(5):
                if (i in (1, 3)) and (j in (1, 3, 5)): continue
                a = j * 6 + i; f.append((a, a + 1, a + 7, a + 6))
        o = obj('gobo', v, f, mat, sharp=None)
        for q in ('camera', 'diffuse', 'glossy', 'transmission'): setattr(o, 'visible_' + q, False)
def hand_sun(held):
    """The same sun on hands and phones, a lamp of its own, so that they look alike wherever they are held and no glove burns out. Its name is `sun`: join-a turns that one down for its close part."""
    c = bpy.data.collections['sun misses']
    for o in held: c.objects.link(o)
    for x in c.collection_objects: x.light_linking.link_state = 'EXCLUDE'
    sun('sun', HAND_W, (1, .95, .86), held, 4.0)
