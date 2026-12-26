# Shapes and materials: everything here is round by construction.
import math, random
import bpy
import numpy as np
from mathutils import Vector, Matrix

def lin(c):
    """'#rrggbb' or an sRGB triple -> linear RGBA."""
    if isinstance(c, str):
        c = [int(c[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    return (*[v / 12.92 if v <= .04045 else ((v + .055) / 1.055) ** 2.4 for v in c[:3]], 1)

# ---- objects -----------------------------------------------------------------

def obj(name, verts, faces, mat=None, loc=(0, 0, 0), rot=(0, 0, 0), parent=None, sharp=40, uv=None):
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(map(float, v)) for v in verts], [], [tuple(int(i) for i in f) for f in faces])
    me.validate(); me.update()
    me.polygons.foreach_set('use_smooth', [True] * len(me.polygons))
    if sharp: me.set_sharp_from_angle(angle=math.radians(sharp))
    if uv is not None:
        l = me.uv_layers.new(name='UV')
        for k in me.loops: l.data[k.index].uv = uv[k.vertex_index]
    o = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(o)
    o.location, o.rotation_euler, o.parent = loc, rot, parent
    if mat: me.materials.append(mat)
    return o

def empty(name, loc=(0, 0, 0), rot=(0, 0, 0), parent=None):
    o = bpy.data.objects.new(name, None)
    bpy.context.scene.collection.objects.link(o)
    o.empty_display_size = .03
    o.location, o.rotation_euler, o.parent = loc, rot, parent
    return o

def rrect(w, h, r, n=10):
    r = max(r, 1e-5); p = []
    for cx, cy, a in ((w / 2 - r, h / 2 - r, 0), (-w / 2 + r, h / 2 - r, 90), (-w / 2 + r, -h / 2 + r, 180), (w / 2 - r, -h / 2 + r, 270)):
        for i in range(n + 1):
            t = math.radians(a + 90 * i / n); p.append((cx + r * math.cos(t), cy + r * math.sin(t)))
    return p

def loft(name, w, h, r, prof, mat=None, n=10, cap=(True, True), **k):
    """Rounded rectangle through a profile of (inset, z), bottom to top."""
    v, f = [], []
    m = 4 * (n + 1)
    for ins, z in prof:
        v += [(x, y, z) for x, y in rrect(w - 2 * ins, h - 2 * ins, r - ins, n)]
    for j in range(len(prof) - 1):
        for i in range(m):
            a, b = j * m + i, j * m + (i + 1) % m
            f.append((a, b, b + m, a + m))
    if cap[0]: f.append(tuple(range(m))[::-1])
    if cap[1]: f.append(tuple(range((len(prof) - 1) * m, len(prof) * m)))
    return obj(name, v, f, mat, **k)

def arc(cx, cz, r, a0, a1, n=6):
    """Profile points (inset, z) on an arc, degrees."""
    return [(cx + r * math.cos(math.radians(a0 + (a1 - a0) * i / n)), cz + r * math.sin(math.radians(a0 + (a1 - a0) * i / n))) for i in range(n + 1)]

def box(name, w, d, h, e, mat=None, r=None, n=8, **k):
    """A box standing on z = 0 with every edge rounded by e; r = the plan's corner radius."""
    return loft(name, w, d, r or e * 1.5, arc(e, e, e, 270, 180, n) + arc(e, h - e, e, 180, 90, n), mat, **k)

def puff(name, w, d, h, mat=None, p=4.5, n=28, crown=.0, **k):
    """A stuffed cushion: a cube-sphere pushed to an Lp ball; crown bulges the middle of the big faces."""
    v, f, key = [], [], {}
    for ax in range(3):
        for sg in (-1, 1):
            g = []
            for i in range(n + 1):
                for j in range(n + 1):
                    a, b = math.tan((2 * i / n - 1) * math.pi / 4), math.tan((2 * j / n - 1) * math.pi / 4)
                    c = [0, 0, 0]; c[ax] = sg; c[(ax + 1) % 3] = a * sg; c[(ax + 2) % 3] = b
                    q = np.array(c, float); q /= (abs(q) ** p).sum() ** (1 / p)
                    kk = tuple(np.round(q, 5))
                    if kk not in key:
                        key[kk] = len(v)
                        x, y, z = q
                        z *= 1 + crown * (1 - x * x) * (1 - y * y)
                        v.append((x * w / 2, y * d / 2, z * h / 2))
                    g.append(key[kk])
            for i in range(n):
                for j in range(n):
                    a = i * (n + 1) + j; f.append((g[a], g[a + n + 1], g[a + n + 2], g[a + 1]))
    return obj(name, v, f, mat, sharp=None, **k)

def lathe(name, prof, mat=None, n=48, sharp=50, **k):
    """Profile of (radius, z), revolved."""
    v, f = [], []
    m = len(prof)
    for i in range(n):
        a = 2 * math.pi * i / n
        v += [(r * math.cos(a), r * math.sin(a), z) for r, z in prof]
    for i in range(n):
        for j in range(m - 1):
            a, b = i * m + j, ((i + 1) % n) * m + j
            f.append((a, b, b + 1, a + 1))
    return obj(name, v, f, mat, sharp=sharp, **k)

def smooth(prof, n=4):
    """Chaikin: a soft profile from a few corners, ends kept."""
    for _ in range(n):
        q = [prof[0]]
        for a, b in zip(prof, prof[1:]):
            q += [tuple(.75 * x + .25 * y for x, y in zip(a, b)), tuple(.25 * x + .75 * y for x, y in zip(a, b))]
        prof = q + [prof[-1]]
    return prof

def tube(name, pts, r, mat=None, n=14, **k):
    cu = bpy.data.curves.new(name, 'CURVE'); cu.dimensions = '3D'
    cu.bevel_depth = r; cu.bevel_resolution = n // 3; cu.resolution_u = 10; cu.use_fill_caps = True
    s = cu.splines.new('NURBS'); s.points.add(len(pts) - 1); s.use_endpoint_u = True; s.order_u = min(4, len(pts))
    for p, q in zip(s.points, pts): p.co = (*q, 1)
    o = bpy.data.objects.new(name, cu); bpy.context.scene.collection.objects.link(o)
    if mat: cu.materials.append(mat)
    for a, b in k.items(): setattr(o, {'loc': 'location', 'rot': 'rotation_euler'}.get(a, a), b)
    return o

def copy(o, loc=None, rot=None, scale=None, parent=None):
    c = o.copy(); bpy.context.scene.collection.objects.link(c)
    if loc is not None: c.location = loc
    if rot is not None: c.rotation_euler = rot
    if scale is not None: c.scale = (scale,) * 3 if isinstance(scale, (int, float)) else scale
    if parent: c.parent = parent
    return c

# ---- materials ---------------------------------------------------------------

class Nodes:
    def __init__(s, name):
        s.m = bpy.data.materials.new(name)
        s.m.use_nodes = True
        s.t = s.m.node_tree; s.t.nodes.clear()
        s.out = s.t.nodes.new('ShaderNodeOutputMaterial')
    def n(s, kind, inputs=None, **props):
        x = s.t.nodes.new('ShaderNode' + kind)
        for k, v in props.items(): setattr(x, k, v)
        for k, v in (inputs or {}).items(): s.put(x.inputs[k], v)
        return x
    def put(s, sock, v):
        if isinstance(v, bpy.types.NodeSocket): s.t.links.new(v, sock)
        elif isinstance(v, bpy.types.Node): s.t.links.new(v.outputs[0], sock)
        else: sock.default_value = v
    def math(s, op, a, b=0.0, c=0.0):
        x = s.n('Math', operation=op)
        for i, v in enumerate((a, b, c)): s.put(x.inputs[i], v)
        return x.outputs[0]
    def mix(s, f, a, b, blend='MIX'):
        x = s.n('Mix', data_type='RGBA', blend_type=blend)
        s.put(x.inputs[0], f); s.put(x.inputs[6], a); s.put(x.inputs[7], b)
        return x.outputs[2]
    def ramp(s, f, *stops):
        x = s.n('ValToRGB'); e = x.color_ramp.elements
        while len(e) < len(stops): e.new(.5)
        for q, (p, c) in zip(e, stops): q.position = p; q.color = c if len(c) == 4 else (*c, 1)
        s.put(x.inputs[0], f); return x.outputs[0]
    def coord(s, scale=(1, 1, 1), kind='Object', rot=(0, 0, 0)):
        c = s.n('TexCoord').outputs[kind]
        return s.n('Mapping', {'Vector': c, 'Scale': scale, 'Rotation': rot}).outputs[0]
    def bsdf(s, **k):
        """Everything in this room is matte, like the game's picture: whatever a material asks for, no varnish, no metal, no highlight."""
        k = {a: v for a, v in k.items() if not a.startswith('Coat') and a != 'Metallic'}
        k.update(Roughness=1.0, Specular_IOR_Level=.08)
        b = s.n('BsdfPrincipled')
        for a, v in k.items(): s.put(b.inputs[a.replace('_', ' ')], v)
        s.put(s.out.inputs[0], b); return b

def bump(n, height, strength=.3, dist=.001):
    return n.n('Bump', {'Height': height, 'Strength': strength, 'Distance': dist}).outputs[0]

def plain(name, col, rough=.5, **k):
    n = Nodes(name); n.bsdf(Base_Color=lin(col), Roughness=rough, **k); return n.m

def glow(name, col, power):
    n = Nodes(name); n.put(n.out.inputs[0], n.n('Emission', {'Color': lin(col), 'Strength': power}))
    n.m.cycles.emission_sampling = 'NONE'; return n.m

def wood(name, a, b, scale=1.0, rough=.38, axis=0):
    n = Nodes(name)
    s = [9 * scale] * 3; s[axis] = .9 * scale
    v = n.coord(tuple(s))
    warp = n.n('TexNoise', {'Vector': v, 'Scale': 1.3, 'Detail': 3.0})
    ring = n.math('SINE', n.math('MULTIPLY', warp.outputs[0], 34.0))
    fine = n.n('TexNoise', {'Vector': n.coord(tuple(x * (9 if i != axis else 2) for i, x in enumerate(s))), 'Scale': 3.0, 'Detail': 4.0}).outputs[0]
    f = n.math('ADD', n.math('MULTIPLY', ring, .22), n.math('MULTIPLY', fine, .9))
    c = n.ramp(f, (.25, lin(a)), (.8, lin(b)))
    n.bsdf(Base_Color=c, Roughness=n.math('ADD', rough - .06, n.math('MULTIPLY', fine, .14)), Normal=bump(n, f, .12, .0008), Coat_Weight=.25, Coat_Roughness=.2)
    return n.m

def fabric(name, col, sheen=.6, rough=.85, scale=1.0, tint=None, mottled=.16):
    """Velvet or felt: sheen, soft mottling and a fine nap."""
    n = Nodes(name)
    big = n.n('TexNoise', {'Vector': n.coord(), 'Scale': 7.0 * scale, 'Detail': 3.0}).outputs[0]
    nap = n.n('TexNoise', {'Vector': n.coord(), 'Scale': 900.0 * scale, 'Detail': 2.0}).outputs[0]
    c = lin(col); hi = tuple(min(1, v * (1 + 2.2 * mottled)) for v in c[:3]); lo = tuple(v * (1 - 2 * mottled) for v in c[:3])
    n.bsdf(Base_Color=n.ramp(big, (.3, lo), (.7, hi)), Roughness=rough, Sheen_Weight=sheen, Sheen_Roughness=.35,
           Sheen_Tint=lin(tint or col), Normal=bump(n, nap, .35, .0006), Specular_IOR_Level=.2)
    return n.m

def knit(name, a, b, scale=60.0, around=0):
    """Rows of V stitches, flat in the object's XY, or `around` its Z with that many to the lap."""
    n = Nodes(name)
    sep = n.n('SeparateXYZ', {'Vector': n.coord((scale, scale, scale))})
    x, y = sep.outputs[0], sep.outputs[1]
    if around: x, y = n.math('MULTIPLY', n.math('ARCTAN2', y, x), around / (2 * math.pi)), sep.outputs[2]
    fx = n.math('ABSOLUTE', n.math('SUBTRACT', n.math('FRACT', x), .5))
    row = n.math('ABSOLUTE', n.math('SUBTRACT', n.math('FRACT', n.math('ADD', n.math('MULTIPLY', y, .8), n.math('MULTIPLY', fx, 1.1))), .5))
    h = n.math('MULTIPLY', n.math('SUBTRACT', .5, row), n.math('SINE', n.math('MULTIPLY', fx, math.pi * 2)))
    h = n.math('POWER', n.math('MAXIMUM', n.math('MULTIPLY', h, 2.0), 0.0), .6)
    fuzz = n.n('TexNoise', {'Vector': n.coord(), 'Scale': 700.0}).outputs[0]
    n.bsdf(Base_Color=n.mix(h, lin(a), lin(b)), Roughness=.95, Sheen_Weight=.5, Sheen_Tint=lin(b), Specular_IOR_Level=.1,
           Normal=bump(n, n.math('ADD', h, n.math('MULTIPLY', fuzz, .25)), .9, .25 / scale))
    return n.m
