# The room, its TV, four phones in gloved hands and four toy cars. README.md is the manual.
import math, os, re, sys, glob, time
HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path: sys.path.insert(0, HERE)
import bpy
import numpy as np
from mathutils import Vector, Matrix, Quaternion, Euler
from geo import *
import hand as H
import living as L

FILM = os.path.dirname(HERE)
PLAYERS = ('mia', 'theo', 'ava', 'leo')
#            case       glove      cuff trim
COLOR = {'mia': ('#d93a1f', '#d24c35'), 'theo': ('#7f3bd0', '#824dca'), 'ava': ('#1f9e5a', '#34a672'), 'leo': ('#1a7cc6', '#3793d0')}
CAR = {'mia': 'vehicle-lemans', 'theo': 'vehicle-jeep', 'ava': 'vehicle-gt', 'leo': 'vehicle-stock'}
SCREEN = (.147, .147 * 390 / 844)       # the phone's glass picture, metres
BODY = (.160, .082)
TV_SIZE = (1.66, 1.66 * 9 / 16)
TV_AT = (0, L.WALL_Y - .24, .62 + TV_SIZE[1] / 2)
TABLE = L.TABLE
# thumb targets on the screen: u, v from the top left as in the plates, lift of the pad over the glass in mm
THUMB = {'left': {'rest': (.075, .80, 10), 'hover': (.175, .90, 17), 'press': (.262, .68, -.7)},
         'right': {'rest': (.925, .80, 10), 'hover': (.825, .90, 17), 'press': (.738, .68, -.7)}}

# ---- keyframes ---------------------------------------------------------------

def key(o, path, frame, value=None, ease='BEZIER', index=-1):
    if value is not None: setattr(o, path, value)
    o.keyframe_insert(path, frame=frame, index=index)
    ad = (o.id_data if hasattr(o, 'id_data') else o).animation_data
    for fc in curves(ad):
        for k in fc.keyframe_points:
            if abs(k.co.x - frame) < 1e-3 and fc.data_path.endswith(path): k.interpolation = ease

def curves(ad):
    act = ad.action
    if hasattr(act, 'fcurves'): return act.fcurves
    return [fc for la in act.layers for st in la.strips for cb in st.channelbags for fc in cb.fcurves if cb.slot == ad.action_slot]

# ---- screens -----------------------------------------------------------------

def neutral_inverse(n, tex, top):
    """The light that would give this plate back through Khronos PBR Neutral, as far as it can; its brightest channel is held at `top`."""
    M = n.math; hi = lambda v: M('MAXIMUM', M('MAXIMUM', v[0], v[1]), v[2]); split = lambda c: n.n('SeparateXYZ', {'Vector': c}).outputs
    c = [split(tex)[i] for i in range(3)]; p = M('MAXIMUM', hi(c), 1e-4); np_ = M('MINIMUM', p, top); k = M('DIVIDE', np_, p); c = [M('MULTIPLY', x, k) for x in c]
    peak = M('ADD', M('DIVIDE', .0576, M('SUBTRACT', 1.0, np_)), .52); g = M('SUBTRACT', 1.0, M('DIVIDE', 1.0, M('MULTIPLY_ADD', M('SUBTRACT', peak, np_), .15, 1.0)))
    over = M('GREATER_THAN', np_, .76); up = [M('MULTIPLY', M('DIVIDE', M('MAXIMUM', 0.0, M('SUBTRACT', x, M('MULTIPLY', np_, g))), M('SUBTRACT', 1.0, g)), M('DIVIDE', peak, np_)) for x in c]
    c = [M('ADD', x, M('MULTIPLY', over, M('SUBTRACT', u, x))) for x, u in zip(c, up)]
    m = M('MINIMUM', M('MINIMUM', c[0], c[1]), c[2]); dark = M('LESS_THAN', m, .04); x = M('SQRT', M('DIVIDE', M('MAXIMUM', m, 0.0), 6.25))
    off = M('ADD', M('MULTIPLY', dark, M('SUBTRACT', x, m)), M('MULTIPLY', M('SUBTRACT', 1.0, dark), .04))
    return n.n('CombineXYZ', {i: M('ADD', v, off) for i, v in enumerate(c)}).outputs[0]

class Screen:
    """An emissive picture that shows a file per film frame. What the camera sees of it goes into a pass of its own
    ('screen'), past the view transform (settings()): a screen that fills the camera is the plate again, in every colour."""
    def __init__(s, name, spill, hole=False):
        """hole: the camera sees nothing here; the frame's alpha is left open and assemble.py lays the plate in, sharp and at 60 a second."""
        n = Nodes(name)
        s.tex = n.n('TexImage', interpolation='Linear', extension='EXTEND')
        s.user = s.tex.image_user
        s.power = n.n('Value'); s.power.outputs[0].default_value = 1
        s.spill = n.n('Value'); s.spill.outputs[0].default_value = spill
        s.flash = n.n('Value'); s.flash.outputs[0].default_value = 0
        pw, fl = s.power.outputs[0], s.flash.outputs[0]
        seen = n.n('VectorMath', {0: n.mix(fl, s.tex.outputs[0], (1, 1, 1, 1)), 'Scale': pw}, operation='SCALE').outputs[0]
        if hole: n.n('OutputAOV', {'Value': 1.0}, aov_name='hole')
        else: n.n('OutputAOV', {'Color': seen}, aov_name='screen')
        if not spill:                                  # daylight: what a screen throws into the room cannot be seen, and costs a sixth of the frame
            n.put(n.out.inputs[0], n.n('BsdfDiffuse', {'Color': (.004, .004, .005, 1)})); s.mat, s.tree = n.m, n.t; return
        # the light it throws into the room and into other things' gloss: no camera ray sees this one
        dark = n.math('SUBTRACT', 1.0, n.n('LightPath').outputs['Is Camera Ray'])
        col = n.mix(fl, neutral_inverse(n, s.tex.outputs[0], .95), (3.6, 3.7, 3.8, 1))
        e = n.n('Emission', {'Color': col, 'Strength': n.math('MULTIPLY', n.math('MULTIPLY', dark, s.spill.outputs[0]), pw)})
        g = n.n('BsdfDiffuse', {'Color': (.004, .004, .005, 1)})       # no reflections on the glass: the picture is the game's
        a = n.n('AddShader'); n.put(a.inputs[0], e); n.put(a.inputs[1], g); n.put(n.out.inputs[0], a)
        n.m.cycles.emission_sampling = 'FRONT'
        s.mat = n.m; s.tree = n.t

    def show(s, folder, frames=None):
        """folder of 00000.jpg|png...; frames = None (film frame n shows file n), an int (a still),
        or a function film frame -> file number, keyed over the scene's range."""
        files = sorted(f for f in glob.glob(os.path.join(folder, '*')) if re.search(r'\d+\.(png|jpe?g)$', f))
        if not files: raise FileNotFoundError(folder)
        img = bpy.data.images.load(files[0], check_existing=False)
        img.colorspace_settings.name = 'sRGB'
        last = int(re.search(r'(\d+)\.\w+$', files[-1]).group(1))
        first = int(re.search(r'(\d+)\.\w+$', files[0]).group(1))
        s.tex.image = img
        sc = bpy.context.scene
        f = frames if callable(frames) else (lambda n: n) if frames is None else (lambda n: frames)
        if s.tree.animation_data: s.tree.animation_data_clear()
        if last == first:
            img.source = 'FILE'; return
        img.source = 'SEQUENCE'
        s.user.frame_duration = 1; s.user.frame_start = 1; s.user.use_auto_refresh = True
        prev = None
        for n in range(sc.frame_start - 1, sc.frame_end + 2):
            v = max(first, min(last, int(round(f(n))))) - 1
            if v == prev: continue
            s.user.frame_offset = v
            s.user.keyframe_insert('frame_offset', frame=n); prev = v
        for fc in curves(s.tree.animation_data):
            for k in fc.keyframe_points: k.interpolation = 'CONSTANT'

    def key_flash(s, frame, v):
        """0 the picture .. 1 a white flare."""
        o = s.flash.outputs[0]; o.default_value = v; o.keyframe_insert('default_value', frame=frame)

    def key_power(s, frame, v):
        """0 a dark screen .. 1 the plate."""
        o = s.power.outputs[0]; o.default_value = v; o.keyframe_insert('default_value', frame=frame)

def plane(name, w, h, r, mat, **k):
    pts = rrect(w, h, r, 10)
    return obj(name, [(x, y, 0) for x, y in pts], [tuple(range(len(pts)))], mat, sharp=None, uv=[(x / w + .5, y / h + .5) for x, y in pts], **k)

# ---- the glove ---------------------------------------------------------------

_hand = {}
def hand_mesh(side):
    if side in _hand: return _hand[side]
    src = os.path.join(HERE, 'hand.py'); npz = os.path.join(HERE, 'cache', 'hand.npz')
    if not os.path.exists(npz) or os.path.getmtime(npz) < os.path.getmtime(src):
        v, f, w = H.build(1.5); np.savez(npz, v=v, f=f, w=w, seam=np.stack(H.seam(v), 1))
    d = np.load(npz); v, f, w = d['v'], d['f'], d['w']
    if side == 'right': v = v * (-1, 1, 1); f = f[:, ::-1]
    _hand[side] = (v / 1000, f, w, d['seam'])
    return _hand[side]

def glove_mat(name, col):
    n = Nodes('glove ' + name)
    c = lin(col)
    lw = n.n('LayerWeight', {'Blend': .35}).outputs['Facing']
    a = n.n('TexNoise', {'Vector': n.coord(), 'Scale': 1500.0, 'Detail': 3.0, 'Roughness': .7}).outputs[0]
    b = n.n('TexNoise', {'Vector': n.coord(), 'Scale': 55.0, 'Detail': 2.0}).outputs[0]
    deep = tuple(v * .82 for v in c[:3]) + (1,); lift = tuple(min(1, v * 1.15 + .012) for v in c[:3]) + (1,)
    att = lambda k: n.n('Attribute', attribute_name=k).outputs['Fac']
    off, run, th = att('seam'), att('run'), att('thumb')
    on = n.math('MULTIPLY', n.math('GREATER_THAN', th, .93), n.math('GREATER_THAN', run, 31.0))
    # the seam: a pressed groove with a pillow of cloth each side, and a running stitch just inside it
    g = n.math('EXPONENT', n.math('MULTIPLY', n.math('POWER', n.math('DIVIDE', off, .55), 2.0), -1.0))
    puffy = n.math('EXPONENT', n.math('MULTIPLY', n.math('POWER', n.math('DIVIDE', off, 2.6), 2.0), -1.0))
    dash = n.math('ABSOLUTE', n.math('SUBTRACT', n.math('FRACT', n.math('DIVIDE', run, 4.2)), .5))          # 0 mid stitch .. .5 between
    e = n.math('SQRT', n.math('ADD', n.math('POWER', n.math('DIVIDE', n.math('SUBTRACT', off, 1.9), .52), 2.0), n.math('POWER', n.math('DIVIDE', dash, .32), 4.0)))
    st = n.math('MULTIPLY', on, n.n('MapRange', {'Value': e, 'From Min': .75, 'From Max': 1.05, 'To Min': 1.0, 'To Max': 0.0}).outputs[0])
    hgt = n.math('MULTIPLY', on, n.math('SUBTRACT', n.math('MULTIPLY', puffy, .5), g))
    hgt = n.math('ADD', hgt, n.math('MULTIPLY', st, n.math('SUBTRACT', .9, n.math('MULTIPLY', e, .5))))
    cloth = n.mix(n.math('MULTIPLY_ADD', b, .8, n.math('MULTIPLY', lw, .3)), deep, lift)
    cloth = n.mix(n.math('MULTIPLY', n.math('MULTIPLY', g, on), .55), cloth, tuple(v * .3 for v in c[:3]) + (1,))
    felt = n.n('TexNoise', {'Vector': n.coord(), 'Scale': 620.0, 'Detail': 4.0, 'Roughness': .75}).outputs[0]
    cloth = n.mix(n.math('MULTIPLY', n.math('SUBTRACT', felt, .42), 1.6), cloth, tuple(v * .62 for v in c[:3]) + (1,))
    fine = n.n('Bump', {'Height': n.math('ADD', a, n.math('MULTIPLY', felt, 1.5)), 'Strength': .5, 'Distance': .0005})
    n.bsdf(Base_Color=n.mix(st, cloth, lin('#fff3dc')), Roughness=.62, Specular_IOR_Level=.35,
           Sheen_Weight=.35, Sheen_Roughness=.4, Sheen_Tint=lift, Subsurface_Weight=.12, Subsurface_Scale=.004, Subsurface_Radius=(1, .4, .3),
           Normal=n.n('Bump', {'Height': hgt, 'Strength': .8, 'Distance': .0009, 'Normal': fine.outputs[0]}))
    return n.m

class Hand:
    def __init__(s, phone, side):
        s.side, s.phone = side, phone
        m = -1 if side == 'right' else 1
        s.m = m
        s.root = empty(f'{phone.name} hand {side}', parent=phone.wheel)
        v, f, w, seam = hand_mesh(side)
        o = obj('glove ' + side, v, f, None, sharp=None, parent=s.root)
        o.data.materials.append(phone.glove)
        for i, nm in enumerate(('seam', 'run', 'thumb')):
            o.data.attributes.new(nm, 'FLOAT', 'POINT').data.foreach_set('value', (seam[:, i] if i < 2 else w[:, 1:].sum(1)).astype('f'))
        arm = bpy.data.armatures.new('thumb'); ao = bpy.data.objects.new(f'{phone.name} thumb {side}', arm)
        bpy.context.scene.collection.objects.link(ao); ao.parent = s.root; ao.hide_render = True
        bpy.context.view_layer.objects.active = ao; ao.select_set(True)
        bpy.ops.object.mode_set(mode='EDIT')
        prev = None
        for i, j in enumerate([H.V(-104, -10, -5)] + H.J):
            b = arm.edit_bones.new('b%d' % i); p = Vector(j * (m, 1, 1) / 1000); b.head = p; b.tail = p + Vector((0, .01, 0)); b.roll = 0
            b.parent = prev; prev = b
        bpy.ops.object.mode_set(mode='OBJECT')
        for i in range(4):
            g = o.vertex_groups.new(name='b%d' % i)
            for q in np.flatnonzero(w[:, i] > .002): g.add([int(q)], float(w[q, i]), 'REPLACE')
        md = o.modifiers.new('rig', 'ARMATURE'); md.object = ao
        s.arm, s.mesh = ao, o
        for i in range(4): ao.pose.bones['b%d' % i].rotation_mode = 'QUATERNION'
        s.parts = [o] + s.cuff(phone, m)
        s.pose('rest')

    def cuff(s, phone, m):
        """A fat rolled cuff that closes the glove: nothing to miss behind it."""
        d = Vector(H.ARM * (m, 1, 1)); at = Vector(H.WRIST * (m, 1, 1)) / 1000 + d * .011
        prof = smooth([(.012, -.006), (.0225, -.007), (.0285, -.003), (.0300, .005), (.0285, .0125), (.0245, .0145), (.0285, .0165), (.0305, .024), (.0285, .032), (.0225, .035), (.016, .033), (.013, .027), (0, .026)], 3)
        c = lathe('cuff', prof, phone.cuff, n=64, sharp=None, parent=s.root)
        c.location = at; c.rotation_euler = d.to_track_quat('Z', 'X').to_euler()
        return [c]

    def solve(s, pose, flex=0.0):
        u, v, lift = THUMB[s.side][pose] if isinstance(pose, str) else pose
        t = H.V((u - .5) * SCREEN[0] * 1000 * s.m, (.5 - v) * SCREEN[1] * 1000, lift)
        x = H.solve(t, flex)
        _, R0, R1, R2 = H.fk(x)
        out = []
        for R in (R0, R0.T @ R1, R1.T @ R2):
            q = Matrix(R.tolist()).to_quaternion()
            out.append(Quaternion((q.w, q.x, q.y * s.m, q.z * s.m)))
        return out

    def pose(s, pose, frame=None, flex=0.0, ease='BEZIER'):
        """'rest' | 'hover' | 'press' or (u, v, lift mm), keyed when a frame is given."""
        for i, q in enumerate(s.solve(pose, flex)):
            b = s.arm.pose.bones['b%d' % (i + 1)]
            if frame is not None and b.rotation_quaternion.dot(q) < 0: q.negate()
            b.rotation_quaternion = q
            if frame is not None:
                b.keyframe_insert('rotation_quaternion', frame=frame)
        if frame is not None:
            for fc in curves(s.arm.animation_data):
                for k in fc.keyframe_points:
                    if abs(k.co.x - frame) < 1e-3: k.interpolation = ease

    def offset(s, loc=(0, 0, 0), rot=(0, 0, 0), frame=None):
        """Slide or turn the whole hand on the phone (mm, degrees): a loosening grip, a hand arriving."""
        s.root.location = [v / 1000 for v in loc]; s.root.rotation_euler = [math.radians(v) for v in rot]
        if frame is not None:
            s.root.keyframe_insert('location', frame=frame); s.root.keyframe_insert('rotation_euler', frame=frame)

    def show(s, on, frame=None):
        for o in s.parts:
            o.hide_render = o.hide_viewport = not on
            if frame is not None: o.keyframe_insert('hide_render', frame=frame)

# ---- the phone ---------------------------------------------------------------

class Phone:
    def __init__(s, name, loc=(0, -.35, .75)):
        s.name = name
        case, glove = COLOR[name]
        s.root = empty('phone ' + name, loc); s.root.rotation_mode = 'XYZ'
        s.wheel = empty('wheel ' + name, parent=s.root)
        w, h = BODY; z0 = -.0112
        cm = bpy.data.materials.get('case ' + name) or plain('case ' + name, case, .38, Coat_Weight=.25, Coat_Roughness=.25, Subsurface_Weight=.05, Subsurface_Scale=.002)
        prof = arc(.0042, z0 + .0042, .0042, 270, 180, 8) + [(0, -.003)] + arc(.0015, -.0003, .0015, 180, 60, 6) + [(.0022, .0006), (.0024, -.0006)]
        loft('case', w, h, .0150, prof, cm, n=14, cap=(True, False), parent=s.wheel, sharp=60)
        blk = bpy.data.materials.get('bezel') or plain('bezel', '#050609', .06, Coat_Weight=1.0, Coat_Roughness=.02)
        loft('bezel', w - .0046, h - .0046, .0127, [(0, -.002), (0, -.0004), (.0004, -.00005), (.0008, 0)], blk, n=14, parent=s.wheel)
        s.screen = Screen('screen ' + name, spill=0)
        plane('picture', *SCREEN, .0095, s.screen.mat, loc=(0, 0, .00012), parent=s.wheel)
        # the back: a camera island and the side keys
        loft('camera island', .030, .030, .010, [(0, 0), (0, .0012)] + arc(.0012, .0012, .0012, 180, 90, 4), cm, loc=(0, .016, z0), rot=(math.pi, 0, 0), parent=s.wheel)
        for x, y in ((-.007, .023), (.007, .023), (-.007, .009)):
            lathe('lens', [(.0048, 0), (.0048, .0026), (.0040, .0032), (.0036, .0024), (0, .0024)], blk, n=24, loc=(x, y, z0), rot=(math.pi, 0, 0), parent=s.wheel)
        loft('key', .016, .0028, .0013, [(0, 0), (0, .0008), (.0005, .0012)], cm, loc=(.030, h / 2, z0 / 2), rot=(-math.pi / 2, 0, 0), parent=s.wheel)
        s.glove = glove_mat(name, glove)
        s.cuff = knit('cuff ' + name, '#c4b9a6', '#e2d8c5', 330, around=54)
        s.left, s.right = Hand(s, 'left'), Hand(s, 'right')
        s.hold()

    def pose(s, loc=None, tilt=0, pitch=25, yaw=0, frame=None, ease='BEZIER'):
        """tilt: the steering, degrees clockwise as the player sees it (+ = right).
        pitch: 0 upright, 90 flat on its back. yaw: turned about the vertical."""
        if loc is not None: s.root.location = loc
        s.root.rotation_euler = (math.radians(90 - pitch), 0, math.radians(yaw))
        s.wheel.rotation_euler = (0, 0, -math.radians(tilt))
        if frame is not None:
            for o, p in ((s.root, 'location'), (s.root, 'rotation_euler'), (s.wheel, 'rotation_euler')): key(o, p, frame, ease=ease)

    def thumb(s, side, pose, frame=None, flex=0.0, ease='BEZIER'):
        (s.left if side == 'left' else s.right).pose(pose, frame, flex, ease)

    def hold(s, on=True, frame=None):
        s.left.show(on, frame); s.right.show(on, frame)

    def breathe(s, f0, f1, amount=1.0, seed=0):
        """The small life of a held phone, on top of its keys: bakes noise into a parent."""
        p = empty('breath ' + s.name); s.root.parent = p
        c = Vector(s.root.location)
        for f in range(f0, f1 + 1):
            t = f / 60; k = amount
            r = [math.radians(k * (.35 * math.sin(t * 2.1 + seed + i * 1.7) + .16 * math.sin(t * 5.3 + 2 * seed + i))) for i in range(3)]
            R = Euler(r).to_matrix()
            p.rotation_euler = r; p.location = c - R @ c + Vector((0, 0, k * .0012 * math.sin(t * 1.9 + seed)))
            p.keyframe_insert('location', frame=f); p.keyframe_insert('rotation_euler', frame=f)

    def away(s):
        """Not in this shot at all."""
        for o in s.root.children_recursive:
            if o.type == 'MESH': o.hide_render = o.hide_viewport = True

    def lie(s, loc, yaw=0):
        """Flat on the table, hands gone."""
        s.hold(False); s.pose((loc[0], loc[1], loc[2] + .0113), pitch=90, yaw=yaw)

# ---- the cars ----------------------------------------------------------------

class Car:
    """root sits on the ground under the car's middle."""
    def __init__(s, player, length=.12):
        s.root = empty('car ' + player); s.body = empty('lean ' + player, parent=s.root)
        before = set(bpy.data.objects)
        bpy.ops.import_scene.gltf(filepath=f'{L.KIT}{CAR[player]}.glb')
        new = [o for o in bpy.data.objects if o not in before]
        k = length / .92
        s.wheels = {}
        s.scale = empty('scale', rot=(0, 0, math.pi), parent=s.body); s.scale.scale = (k,) * 3
        for o in new:
            if o.parent is None: o.parent = s.scale
            o.rotation_mode = 'XYZ'
            o.data.materials.clear(); o.data.materials.append(L.paint('wheel' not in o.name))
            r = max(v.co.z for v in o.data.vertices)
            L.soften(o, .004 if 'wheel' in o.name else .012, 3)
            m = re.match(r'wheel-(\w\w)', o.name)
            if not m: continue
            s.wheels[m.group(1)] = o; s.radius = r * k
            # a wheel is chamfered in the game; here it is round, and grown back to the size the rounding took
            d = o.modifiers.new('round tyre', 'SUBSURF'); d.levels = d.render_levels = 2
            o.modifiers.remove(o.modifiers['round']); bpy.context.view_layer.update()
            z = max(v.co.z for v in o.evaluated_get(bpy.context.evaluated_depsgraph_get()).data.vertices); o.scale = (r / z,) * 3

    def pose(s, loc, yaw=0, frame=None, pitch=0, roll=0, spin=0, steer=0, ease='BEZIER'):
        """yaw 0 drives toward the sofa (-Y), + turns counter-clockwise from above.
        pitch + lifts the nose, roll + leans to its right; spin: wheel roll in metres driven; steer + turns the front wheels right."""
        s.root.location = loc; s.root.rotation_euler = (0, 0, math.radians(yaw))
        s.body.rotation_euler = (math.radians(-pitch), math.radians(roll), 0)
        for n, w in s.wheels.items():
            w.rotation_mode = 'XYZ'
            w.rotation_euler = (-spin / s.radius, 0, -math.radians(steer) if n[0] == 'f' else 0)
        if frame is not None:
            for o, p in ((s.root, 'location'), (s.root, 'rotation_euler'), (s.body, 'rotation_euler')): key(o, p, frame, ease=ease)
            for w in s.wheels.values(): key(w, 'rotation_euler', frame, ease='LINEAR')

    def show(s, on, frame=None):
        for o in s.root.children_recursive:
            if o.type == 'MESH':
                o.hide_render = o.hide_viewport = not on
                if frame is not None: o.keyframe_insert('hide_render', frame=frame)

# ---- the room ----------------------------------------------------------------

class Room:
    def __init__(s, players=PLAYERS, cars=True, room=True):
        t0 = time.time(); L._paint.clear(); bpy.ops.wm.read_factory_settings(use_empty=True)
        s.scene = bpy.context.scene
        if room: L.living()
        s.props = L.PROPS
        print('[room] dressed %.1fs' % (time.time() - t0))
        s.tv = Screen('tv', spill=0, hole=True); s.build_tv()
        s.phones = {p: Phone(p) for p in players}
        s.cars = {p: Car(p) for p in PLAYERS} if cars else {}
        held = [o for ph in s.phones.values() for o in ph.root.children_recursive if o.type == 'MESH']
        if held and room: L.hand_sun(held)
        n = len(players)
        for i, (p, ph) in enumerate(s.phones.items()): ph.pose((.35 * (i - (n - 1) / 2), -.35, .75), pitch=25)
        for i, c in enumerate(s.cars.values()):
            c.pose((TABLE[0] + .2 * (i - 1.5), TABLE[1], TABLE[2])); c.show(False)
        s.cam = None
        settings('preview')

    def build_tv(s):
        w, h = TV_SIZE; x, y, z = TV_AT
        s.tv_root = empty('tv', TV_AT, (math.pi / 2, 0, 0))
        m = plain('tv metal', '#15171b', .32, Metallic=.6)
        loft('tv body', w + .026, h + .026, .0135, arc(.02, -.035, .02, 270, 180, 6) + arc(.006, .003, .006, 180, 90, 6) + [(.0125, .009), (.0128, .001)], m, parent=s.tv_root, cap=(True, False))
        s.tv_glass = plane('tv picture', w, h, .0001, s.tv.mat, loc=(0, 0, .002), parent=s.tv_root)
        for sx in (-1, 1): box('tv foot', .05, .24, .012, .005, m, loc=(x + sx * .55, y, .53)); box('tv neck', .035, .02, z - h / 2 - .55, .006, m, loc=(x + sx * .55, y - .012, .535))

    def shot(s, id, frames, tv=None, phones=None):
        """Frames 0..frames-1; every screen on its plates (plates/tv/<id>, plates/phone-<p>/<id>).
        tv / phones override the folder."""
        s.id = id; s.scene.frame_start, s.scene.frame_end = 0, frames - 1; L.dress(id)
        def pick(*c):
            for d in c:
                if d and glob.glob(d + '/*[0-9].*'): return d
            raise FileNotFoundError(c[-1])
        s.tv.show(pick(tv, f'{FILM}/plates/tv/{id}'))
        for p, ph in s.phones.items():
            ph.screen.show(pick((phones or {}).get(p), f'{FILM}/plates/phone-{p}/{id}'))

    def key(s, loc, aim, power=3, col=(1, .8, .6), size=.4, name='key'):
        """A soft light for one shot (watts, metres); unseen by the camera, but a gloss on what it lights."""
        o = L.light(name, 'AREA', loc, power, col, size, aim=aim); o.visible_glossy = True; return o

    def row(s, spacing=.35, y=-.35, z=.75, pitch=25, fan=0, order=PLAYERS):
        """The four phones side by side toward the TV; fan turns the outer ones inward."""
        for i, p in enumerate(order):
            k = i - (len(order) - 1) / 2
            s.phones[p].pose((k * spacing, y, z), pitch=pitch, yaw=-k * fan)

    def camera(s, keys, lens=35, fstop=4.0, ease=True):
        """keys: [(frame, {loc, look, lens, fstop, focus, roll, shift}), ...]; look and focus are points, objects or phones; shift slides the picture (share of its height, + = things lower);
        what a key leaves out carries on from the one before. Baked per frame through a smooth spline."""
        cd = bpy.data.cameras.new('cam'); c = bpy.data.objects.new('cam', cd); s.scene.collection.objects.link(c)
        s.scene.camera = s.cam = c
        cd.sensor_width = 36; cd.clip_start = .005; cd.clip_end = 50; cd.dof.use_dof = True; cd.dof.aperture_blades = 0
        c.rotation_mode = 'QUATERNION'
        def pt(v, f):
            if isinstance(v, (tuple, list, Vector)): return Vector(v)
            o = v.wheel if isinstance(v, Phone) else v.root if hasattr(v, 'root') else v
            s.scene.frame_set(int(f)); return o.matrix_world.translation.copy()
        st = dict(loc=(0, -2, 1.2), look=TV_AT, lens=lens, fstop=fstop, focus=None, roll=0, shift=0)
        rows = []
        for f, k in keys:
            st = {**st, **k}
            a, b = pt(st['loc'], f), pt(st['look'], f); g = pt(st['focus'], f) if st['focus'] is not None else b
            rows.append((f, [*a, *b, st['lens'], math.log(st['fstop']), st['roll'], *g, st['shift']]))
        T = np.array([r[0] for r in rows], float); P = np.array([r[1] for r in rows], float)
        M = np.zeros_like(P)
        for i in range(len(P)):
            if 0 < i < len(P) - 1: M[i] = (P[i + 1] - P[i - 1]) / (T[i + 1] - T[i - 1])
            elif not ease and len(P) > 1: M[i] = (P[1] - P[0]) / (T[1] - T[0]) if i == 0 else (P[-1] - P[-2]) / (T[-1] - T[-2])
        last = None
        for f in range(int(T[0]) - 1, int(T[-1]) + 2) if len(T) > 1 else [int(T[0])]:
            t = np.clip(f, T[0], T[-1]); i = min(max(np.searchsorted(T, t, 'right') - 1, 0), max(len(T) - 2, 0))
            if len(T) == 1: v = P[0]
            else:
                h = T[i + 1] - T[i]; u = (t - T[i]) / h
                v = (2 * u ** 3 - 3 * u * u + 1) * P[i] + (u ** 3 - 2 * u * u + u) * h * M[i] + (3 * u * u - 2 * u ** 3) * P[i + 1] + (u ** 3 - u * u) * h * M[i + 1]
            a, b = Vector(v[0:3]), Vector(v[3:6]); d = b - a
            q = d.to_track_quat('-Z', 'Y') @ Quaternion((0, 0, 1), math.radians(-v[8]))
            if last and last.dot(q) < 0: q.negate()
            last = q
            c.location, c.rotation_quaternion = a, q
            cd.lens, cd.dof.aperture_fstop, cd.shift_y = v[6], math.exp(v[7]), v[12] * 9 / 16
            cd.dof.focus_distance = max(.01, (Vector(v[9:12]) - a).dot(q @ Vector((0, 0, -1))))
            for p in ('location', 'rotation_quaternion'): c.keyframe_insert(p, frame=f)
            cd.keyframe_insert('lens', frame=f); cd.keyframe_insert('shift_y', frame=f); cd.dof.keyframe_insert('focus_distance', frame=f); cd.dof.keyframe_insert('aperture_fstop', frame=f)
        return c

    def render(s, frames=None, out=None, step=1, skip=False):
        """PNGs to room/out/<shot>/00000.png...; frames = None, a frame or a list. skip = leave what exists."""
        d = out or f'{HERE}/out/{s.id}'; os.makedirs(d, exist_ok=True)
        fr = range(s.scene.frame_start, s.scene.frame_end + 1, step) if frames is None else [frames] if isinstance(frames, int) else frames
        for f in fr:
            p = f'{d}/{f:05d}.png'
            if skip and os.path.exists(p): continue
            t = time.time(); s.scene.frame_set(f); s.scene.render.filepath = p
            bpy.ops.render.render(write_still=True); print(f'[room] {s.id} {f} {time.time() - t:.1f}s', flush=True)

# ---- render settings ---------------------------------------------------------

def compose(sc):
    """The room through Khronos PBR Neutral, plus the screens as they are (display-linear), out through plain sRGB."""
    vl = sc.view_layers[0]
    if 'screen' not in vl.aovs: vl.aovs.add().name = 'screen'
    if 'hole' not in vl.aovs: a = vl.aovs.add(); a.name = 'hole'; a.type = 'VALUE'
    g = bpy.data.node_groups.get('screens over room') or bpy.data.node_groups.new('screens over room', 'CompositorNodeTree'); sc.compositing_node_group = g; g.nodes.clear()
    if not g.interface.items_tree: g.interface.new_socket('Image', in_out='OUTPUT', socket_type='NodeSocketColor')
    N, link = g.nodes.new, g.links.new; rl = N('CompositorNodeRLayers'); rl.scene = sc
    def display(src, view, invert):
        c = N('CompositorNodeConvertToDisplay'); c.view_settings.view_transform = view; c.inputs['Invert'].default_value = invert; link(src, c.inputs[0]); return c.outputs[0]
    room = display(display(rl.outputs['Image'], 'Khronos PBR Neutral', False), 'Standard', True)
    dn = N('CompositorNodeDenoise'); link(rl.outputs['screen'], dn.inputs[0])
    add = N('ShaderNodeVectorMath'); add.operation = 'ADD'; link(room, add.inputs[0]); link(dn.outputs[0], add.inputs[1]); 
    inv = N('ShaderNodeMath'); inv.operation = 'SUBTRACT'; inv.inputs[0].default_value = 1; link(rl.outputs['hole'], inv.inputs[1])
    al = N('CompositorNodeSetAlpha'); al.inputs['Type'].default_value = 'Replace Alpha'; link(add.outputs[0], al.inputs['Image']); link(inv.outputs[0], al.inputs['Alpha']); link(al.outputs[0], N('NodeGroupOutput').inputs[0])
    sc.render.use_compositing = True
    v = sc.view_settings; v.view_transform = 'Standard'; v.look = 'None'; v.exposure = 0; v.gamma = 1

SIZES = {'preview': (960, 540, 48), 'hd': (1280, 720, 28), 'final': (1920, 1080, 40), 'uhd': (3840, 2160, 24), 'k5': (5120, 2880, 256)}
def settings(q='preview', samples=None, engine='CYCLES', blur=False, bounces=3):
    sc = bpy.context.scene; r = sc.render
    w, h, n = SIZES[q]
    r.resolution_x, r.resolution_y, r.resolution_percentage = w, h, 100
    r.fps = 60; r.image_settings.file_format = 'PNG'; r.image_settings.color_mode = 'RGBA'; r.image_settings.color_depth = '8'; r.image_settings.compression = 20
    r.use_motion_blur = blur; r.motion_blur_shutter = .5; r.use_persistent_data = True; r.compositor_device = 'GPU'
    compose(sc)
    if engine == 'EEVEE':
        r.engine = 'BLENDER_EEVEE'; e = sc.eevee
        e.taa_render_samples = samples or 64; e.use_raytracing = True; e.ray_tracing_options.resolution_scale = '1'
        e.use_shadows = True; e.shadow_ray_count = 2; e.shadow_step_count = 8; e.use_bokeh_jittered = True; e.motion_blur_steps = 2
        return
    r.engine = 'CYCLES'; c = sc.cycles
    pr = bpy.context.preferences.addons['cycles'].preferences; pr.compute_device_type = 'METAL'; pr.get_devices()
    for d in pr.devices: d.use = d.type == 'METAL'
    c.device = 'GPU'; c.samples = samples or n; c.use_adaptive_sampling = True; c.adaptive_threshold = .02; c.adaptive_min_samples = 16
    c.use_denoising = True; c.denoiser = 'OPENIMAGEDENOISE'; c.denoising_use_gpu = True; c.denoising_prefilter = 'ACCURATE'; c.denoising_quality = 'HIGH'
    c.max_bounces = bounces + 1; c.diffuse_bounces = bounces - 1; c.glossy_bounces = 2; c.transmission_bounces = 2; c.transparent_max_bounces = 4
    c.caustics_reflective = c.caustics_refractive = False; c.sample_clamp_indirect = 3; c.sample_clamp_direct = 0; c.blur_glossy = 1
    if q == 'k5': r.image_settings.color_depth = '16'; c.adaptive_threshold = .005; c.adaptive_min_samples = 64          # 4K master: two still pictures, as clean as they get
    c.use_light_tree = False      # as clean at the same samples here, and a quarter faster
