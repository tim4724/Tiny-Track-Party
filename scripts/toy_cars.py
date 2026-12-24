# toy_cars.py — the game's cars, built in the Toy Car Kit's own construction,
# each a type whose design leaves the FRONT WHEELS in the open, because the
# player reads steering off them from the chase camera.
#
# The kit's grammar, measured off its vehicles: a 1/16 grid, chunky
# axis-aligned blocks with one 0.02 chamfer, flat shading, a whole face
# coloured at a time from the shared colormap (paint = an odd column of row 2,
# light at the top of the car; trim = row 3), one wheel (wheel_mesh), windows and
# glass painted onto faces. No thin rods: a strut or a pipe is a square bar
# about 0.04 across.
#
# The visibility rule, from the game's chase rig (ttp/camera.h: 1.15 behind,
# 0.69 up, aimed 1.7 ahead): the sightline to a front wheel passes about 0.3
# above the car's middle, so between the axles nothing wider than the wheels'
# inner face (|x| > 0.15) stands above 0.27, nothing covers a front wheel, and
# the body around the front axle stays inside the wheels. Tall is for the
# spine. Nose +Y, up Z, game units, under 0.45 high.
#
# One recipe (the user's pick, 2026-10-17): a solid tub between the wheels
# (half width about 0.16, so the wheels at 0.21 stand out of it), big wheels,
# and few bold details — windows, lamps, bumpers, a wing, a spare — which are
# what make a toy car read as one from behind.
#
# Imported by gen-concept-cars.py (headless export). For live work in Blender
# via the MCP: exec this file with REPO set, then build_all() lays every car
# out along X in its own collection.

import bmesh
import bpy
import contextlib
import json
import math
import os
import struct
from mathutils import Matrix, Vector

REPO = globals().get('REPO') or os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
KIT = os.path.join(REPO, 'public', 'assets', 'toycar')

BEV = 0.02
CAR_H = (0.0, 0.45)  # the height the paint gradient runs over, light on top

# toy atlas cells (row, col)
PAINT = {'cream': (2, 1), 'green': (2, 3), 'gold': (2, 5), 'orange': (2, 7),
         'red': (2, 9), 'blue': (2, 11), 'sky': (2, 13), 'purple': (2, 15)}
SLATE = (3, 3)       # bumpers, struts
TYRE = (3, 1)        # graphite
WINDOW = (0, 10)     # marine blue, flat part of the reef cell
LIGHTSLATE = (3, 7)  # chrome
WHITE = (3, 9)       # hubs, lamps
LAMP = (0, 8)        # the tail lamps alone: the car shader lights it on the brake (gen-colormap.mjs)
GLASS = (2, 13)      # pale glass, pinned near its top (up-facing glass washes white)
DIRS = {'y+': (0, 1, 0), 'y-': (0, -1, 0), 'x+': (1, 0, 0), 'x-': (-1, 0, 0)}

_mat = None
_wheel_src = {}


def material():
    global _mat
    try:
        _mat.name  # a stale pointer after read_factory_settings raises
    except (AttributeError, ReferenceError):
        _mat = next((m for m in bpy.data.materials if m.name.startswith('colormap')), None)
    if _mat is None:
        _mat = bpy.data.materials.new('colormap')
        _mat.use_nodes = True
        tex = _mat.node_tree.nodes.new('ShaderNodeTexImage')
        tex.image = bpy.data.images.load(os.path.join(KIT, 'Textures', 'colormap.png'))
        tex.interpolation = 'Closest'
        bsdf = next(n for n in _mat.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
        _mat.node_tree.links.new(tex.outputs['Color'], bsdf.inputs['Base Color'])
        bsdf.inputs['Roughness'].default_value = 1.0
    return _mat


PRINT_U = 0.375      # where in its column a PRINT samples (paint: 0.5); see Car.prints


def uv_of(cell, pin, u=0.5):
    row, col = cell
    return ((col + u) / 16, 1 - (row * 0.25 + 0.03 + 0.19 * max(0.0, min(1.0, pin))))


def pin_z(z):
    return 1 - (z - CAR_H[0]) / (CAR_H[1] - CAR_H[0])


class Car:
    """Collects parts; `finish` joins them, chamfers applied, into one body."""

    def __init__(self, name, paint):
        self.name = name
        self.paint = PAINT[paint] if isinstance(paint, str) else paint
        self.parts = []
        self.wheels = []   # (node name, mesh, location)
        self.loose = []    # one child node each: joined on their own, never into the body
        self.cell_u = 0.5
        self.col = bpy.data.collections.new(name)
        bpy.context.scene.collection.children.link(self.col)

    @contextlib.contextmanager
    def prints(self):
        """Everything made in here is this car's own LIVERY (numbers, stripes):
        it samples its colour a hair off the column's middle, which looks the
        same and is how ttp/car_paint.h finds it to drop it under another skin."""
        self.cell_u = PRINT_U
        yield
        self.cell_u = 0.5

    # ---- geometry
    def _obj(self, name, bm, cell, bev):
        me = bpy.data.meshes.new(name)
        # A print has no volume. Keep its authored winding, since Blender
        # can pick the inside of a panel when orienting an isolated face.
        if len(bm.faces) > 1:
            bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        bm.to_mesh(me)
        bm.free()
        me.materials.append(material())
        o = bpy.data.objects.new(name, me)
        self.col.objects.link(o)
        if bev > 0:
            b = o.modifiers.new('bevel', 'BEVEL')
            b.width, b.segments, b.limit_method, b.angle_limit = bev, 1, 'ANGLE', math.radians(40)
            b.use_clamp_overlap = True
        me.uv_layers.new()
        for p in me.polygons:
            p.use_smooth = False
        self._set_uv(o, self.paint if cell == 'paint' else cell)
        self.parts.append(o)
        return o

    def _set_uv(self, o, cell, polys=None, pin=None):
        me = o.data
        uv = me.uv_layers.active.data
        for p in me.polygons:
            if polys is not None and p.index not in polys:
                continue
            for li in p.loop_indices:
                z = me.vertices[me.loops[li].vertex_index].co.z
                uv[li].uv = uv_of(cell, pin_z(z) if pin is None else pin, self.cell_u)

    def box(self, name, lo, hi, cell='paint', bev=BEV, tilt=0.0):
        """An axis-aligned block, or with `tilt` one pitched about its own
        centre (degrees about X; negative lifts the tail end)."""
        bm = bmesh.new()
        bmesh.ops.create_cube(bm, size=1.0)
        lo, hi = Vector(lo), Vector(hi)
        bmesh.ops.scale(bm, vec=hi - lo, verts=bm.verts)
        if tilt:
            bmesh.ops.rotate(bm, cent=(0, 0, 0), matrix=Matrix.Rotation(math.radians(tilt), 3, 'X'), verts=bm.verts)
        bmesh.ops.translate(bm, vec=(lo + hi) / 2, verts=bm.verts)
        return self._obj(name, bm, cell, bev)

    def strut(self, name, a, b, t=0.04, cell=SLATE):
        """A square bar of side t running from point a to point b: a raked
        wing support, where a vertical bar would read as a fence post."""
        a, b = Vector(a), Vector(b)
        d = b - a
        bm = bmesh.new()
        bmesh.ops.create_cube(bm, size=1.0)
        bmesh.ops.scale(bm, vec=(t, d.length, t), verts=bm.verts)
        rot = Vector((0, 1, 0)).rotation_difference(d.normalized()).to_matrix()
        bmesh.ops.rotate(bm, cent=(0, 0, 0), matrix=rot, verts=bm.verts)
        bmesh.ops.translate(bm, vec=(a + b) / 2, verts=bm.verts)
        return self._obj(name, bm, cell, 0.008)

    def loft(self, name, secs, cell='paint', bev=BEV):
        """Rectangular sections (y, half width, z0, z1) lofted along Y."""
        bm = bmesh.new()
        rings = []
        for y, hw, z0, z1 in secs:
            rings.append([bm.verts.new((x, y, z)) for x, z in ((-hw, z0), (hw, z0), (hw, z1), (-hw, z1))])
        for r0, r1 in zip(rings, rings[1:]):
            for a in range(4):
                b = (a + 1) % 4
                bm.faces.new((r0[a], r0[b], r1[b], r1[a]))
        bm.faces.new(rings[0][::-1])
        bm.faces.new(rings[-1])
        return self._obj(name, bm, cell, bev)

    def bar(self, name, lo, hi, cell=SLATE):
        return self.box(name, lo, hi, cell, 0.008)

    def plate(self, name, lo, hi, cell='paint'):
        return self.box(name, lo, hi, cell, 0.01)

    def pair(self, fn, name, x0, x1, lo, hi, *args, **kw):
        """Left and right copies of a box-like part spanning |x| in x0..x1."""
        out = []
        for s in (-1, 1):
            l, h = list(lo), list(hi)
            l[0], h[0] = sorted((s * x0, s * x1))
            out.append(fn(f'{name}{"L" if s < 0 else "R"}', l, h, *args, **kw))
        return out

    def paint_faces(self, o, dirn, cell, pin=None, **bounds):
        """Recolour the faces of o facing dirn whose centre lies in bounds (x=, y=, z= ranges)."""
        d = Vector(dirn).normalized()
        me = o.data
        sel = set()
        for p in me.polygons:
            if p.normal.dot(d) < 0.5:
                continue
            c = p.center
            if all(bounds[k][0] <= c[i] <= bounds[k][1] for k, i in (('x', 0), ('y', 1), ('z', 2)) if k in bounds):
                sel.add(p.index)
        self._set_uv(o, cell, sel, pin)
        return o

    # ---- the details, bold and few
    def lamps(self, y, z, x0=0.07, x1=0.12, size=0.05):
        """A front pair of white lamp blocks standing proud of the nose face at y."""
        return self.pair(self.box, 'lamp', x0, x1, (0, y - 0.01, z), (0, y + 0.03, z + size), WHITE, 0)

    def tails(self, y, z, x0=0.08, x1=0.14):
        """A rear pair of tail lamps on the tail face at y, in the brake lamp cell."""
        return self.pair(self.box, 'tail', x0, x1, (0, y - 0.025, z), (0, y + 0.01, z + 0.04),
                         LAMP, 0.006)

    def bumper(self, y, z, front=True, hw=0.18, h=0.04, d=0.04, cell=SLATE):
        """A bumper slab across the nose (front) or the tail at y, slate unless chrome."""
        lo = (-hw, y if front else y - d, z)
        hi = (hw, (y + d) if front else y, z + h)
        return self.box('bumper' + ('F' if front else 'R'), lo, hi, cell, 0.01)

    def windows(self, o, dirs=('y+', 'y-', 'x+', 'x-'), **bounds):
        """The kit's dark windows painted onto the faces of o facing dirs."""
        for d in dirs:
            self.paint_faces(o, DIRS[d], WINDOW, **bounds)
        return o

    def grille(self, y, z0, z1, hw=0.08):
        """A slate grille block standing a little proud of the nose face at y."""
        return self.box('grille', (-hw, y - 0.01, z0), (hw, y + 0.015, z1), SLATE, 0)

    def wing(self, y0, y1, z, hw=0.17, struts=(0.08, 0.12), base=0.27):
        """A rear wing plate on two struts rising from `base`."""
        self.pair(self.box, 'strut', *struts, (0, y0 + 0.02, base), (0, y0 + 0.08, z), SLATE, 0)
        return self.plate('wing', (-hw, y0, z), (hw, y1, z + 0.03))

    def exhausts(self, y, z, x0=0.05, x1=0.1):
        """A pair of slate exhaust blocks under the tail."""
        return self.pair(self.bar, 'exhaust', x0, x1, (0, y - 0.03, z), (0, y + 0.01, z + 0.04))

    def splitter(self, y, z, hw=0.18):
        """A slate splitter lip low across the nose."""
        return self.plate('splitter', (-hw, y - 0.04, z), (hw, y + 0.02, z + 0.03), SLATE)

    # ---- wheels
    def wheel(self, front, y, x, r, w):
        for s, side in ((-1, 'l'), (1, 'r')):
            self.wheels.append((f"wheel-{'f' if front else 'b'}{side}", wheel_mesh(s < 0, r, w), (s * x, y, r)))

    def spare(self, name, loc, r, w, exposed=False):
        """A spare wheel on the tail, hub along Y, placed in the mesh and
        exported as a child node of its own: the kit's wheel carries smooth
        normals, and joined into the body they kept the body off the
        renderer's flat weld (ttp/flat_weld.h)."""
        # On an open 4x4 the inner face shows through the hoop above the tub.
        section = (((-1.0, 0.0), (-1.0, 1.0), TYRE),) + SPARE_SECTION if exposed else SPARE_SECTION
        me = wheel_mesh(False, r, w, spare=section)
        me.transform(Matrix.Translation(loc) @ Matrix.Rotation(math.radians(90), 4, 'Z'))
        o = bpy.data.objects.new(name, me)
        self.col.objects.link(o)
        self.loose.append(o)
        return o

    # ---- finish
    def _join(self, name, parts):
        """One mesh out of `parts`, modifiers applied, every face flat."""
        dg = bpy.context.evaluated_depsgraph_get()
        bm = bmesh.new()
        for o in parts:
            me = bpy.data.meshes.new_from_object(o.evaluated_get(dg))
            me.transform(o.matrix_world)
            bm.from_mesh(me)
            bpy.data.meshes.remove(me)
            bpy.data.objects.remove(o)
        me = bpy.data.meshes.new(name)
        bm.to_mesh(me)
        bm.free()
        for p in me.polygons:
            p.use_smooth = False
        me.materials.append(material())
        return me

    def finish(self, x_offset=0.0, live=False):
        """Join the parts into one body object at x_offset. Returns (body,
        children) with the children as (node name, mesh, location): the
        wheels, then each loose part at the identity, its placement already in
        the mesh (the same bytes it had joined into the body). `live` also
        makes the child objects, parented, for looking at in Blender."""
        children = list(self.wheels)
        for o in self.loose:
            name = o.name
            children.append((name, self._join(name, [o]), (0, 0, 0)))
        me = self._join(self.name, self.parts)
        body = bpy.data.objects.new(self.name, me)
        self.col.objects.link(body)
        body.location.x = x_offset
        if live:
            for cname, cme, loc in children:
                o = bpy.data.objects.new(cname, cme)
                self.col.objects.link(o)
                o.parent = body
                o.location = loc
        # The loose parts sit at the identity, so their vertices are in the
        # body's frame: the height is over all of it, as when they were joined.
        hi = max(v.co.z for m in [me] + [cme for _, cme, _ in children[len(self.wheels):]]
                 for v in m.vertices)
        wid = max(abs(loc[0]) + max(abs(v.co.x) for v in wme.vertices) for _, wme, loc in self.wheels)
        assert hi <= CAR_H[1] + 1e-6, f'{self.name} is {hi:.3f} high'
        print(f'{self.name}: height {hi:.3f}, width over wheels {2 * wid:.3f}')
        return body, children


# The wheel every car rides on: a slate tyre with a chamfered shoulder each side, its
# outer face a white rim dished in to the hub, a six-sided nut standing out
# of it (WHEEL_NUT). Turned about its axle in WHEEL_SIDES
# flats and shaded round (the one round thing on a car), each ring of the
# section its own vertices where the surface breaks, so the shoulder and the
# dish keep their edges. The ramp runs down the wheel as it does the body.
WHEEL_SIDES = 16
# the section, hub face to back face: (x across as a share of the half width, r as a share of the radius, cell)
WHEEL_SECTION = (
    ((-0.6, 0.0), (-0.6, 0.3), WHITE),       # the hub
    ((-0.6, 0.3), (-1.0, 0.48), WHITE),     # the dish, out to the rim
    ((-1.0, 0.48), (-1.0, 0.8), TYRE),      # the side wall
    ((-1.0, 0.8), (-0.6, 1.0), TYRE),       # the shoulder
    ((-0.6, 1.0), (0.6, 1.0), TYRE),        # the tread
    ((0.6, 1.0), (1.0, 0.8), TYRE),         # the inner shoulder, as round as the outer (it shows as the car turns)
    ((1.0, 0.8), (1.0, 0.0), TYRE),         # the back face
)


# The spare on a tail shows its back, the tyre under a pale cover.
SPARE_SECTION = (
    ((-1.0, 1.0), (0.3, 1.0), TYRE),
    ((0.3, 1.0), (0.7, 0.8), TYRE),
    ((0.7, 0.8), (0.7, 0.56), TYRE),
    ((0.7, 0.56), (1.0, 0.47), LIGHTSLATE),  # the cover's edge
    ((1.0, 0.47), (1.0, 0.0), LIGHTSLATE),   # its face
)
WHEEL_NUT = (0.17, -0.6, -0.85)   # its radius as a share of the wheel's, from x to x (shares of the half width)


def wheel_mesh(left, r, w, spare=None):
    """The wheel at radius r and width w, about the origin, hub facing out."""
    key = ('l' if left else 'r', r, w, spare)
    try:
        return _wheel_src[key].copy()
    except (KeyError, ReferenceError):
        pass
    side = 1.0 if left else -1.0
    bm = bmesh.new()
    cells = []          # per face
    n = WHEEL_SIDES
    def ring(x, rr):
        return [bm.verts.new((side * x * w / 2, rr * r * math.cos(2 * math.pi * i / n),
                              rr * r * math.sin(2 * math.pi * i / n))) for i in range(n)]
    def face(verts, out, cell, smooth):
        f = bm.faces.new(verts)
        f.normal_update()
        if f.normal.dot(Vector(out)) < 0:
            f.normal_flip()
        f.smooth = smooth
        cells.append(cell)
    for (x0, r0), (x1, r1), cell in spare or WHEEL_SECTION:
        # the outside is to the left of the way along the section
        nx, nr = -(r1 - r0) * r, (x1 - x0) * w / 2
        if r0 == 0.0 or r1 == 0.0:
            face(ring(x1 if r0 == 0.0 else x0, max(r0, r1)), (side * nx, 0, 0), cell, False)
            continue
        lo, hi = ring(x0, r0), ring(x1, r1)
        for i in range(n):
            j = (i + 1) % n
            am = 2 * math.pi * (i + 0.5) / n
            face((lo[i], lo[j], hi[j], hi[i]), (side * nx, nr * math.cos(am), nr * math.sin(am)), cell, True)
    nr, nx0, nx1 = WHEEL_NUT
    hexa = lambda x: [bm.verts.new((side * x * w / 2, nr * r * math.cos(math.pi * i / 3), nr * r * math.sin(math.pi * i / 3)))
                      for i in range(6)]
    lo, hi = ([], []) if spare else (hexa(nx0), hexa(nx1))
    for i in range(len(lo)):
        am = math.pi * (i + 0.5) / 3
        face((lo[i], lo[(i + 1) % 6], hi[(i + 1) % 6], hi[i]), (0, math.cos(am), math.sin(am)), LIGHTSLATE, True)
    if not spare:
        face(hexa(nx1), (-side, 0, 0), LIGHTSLATE, False)
    me = bpy.data.meshes.new('wheel-' + key[0])
    smooth = [f.smooth for f in bm.faces]
    bm.to_mesh(me)
    bm.free()
    me.materials.append(material())
    uv = me.uv_layers.new().data
    for pl in me.polygons:
        pl.use_smooth = smooth[pl.index]
        for li in pl.loop_indices:
            z = me.vertices[me.loops[li].vertex_index].co.z
            uv[li].uv = uv_of(cells[pl.index], 0.5 - z / (2 * r))
    _wheel_src[key] = me
    return me.copy()


# ============================================================== the cars

def marking(c, name, corners, cell):
    """A single painted face. Points wind outwards in the car's local frame."""
    bm = bmesh.new()
    bm.faces.new([bm.verts.new(point) for point in corners])
    return c._obj(name, bm, cell, 0)


def doors(c, x, yz, cell, mirror=False):
    """Print a counterclockwise outline on both doors. Mirror directional graphics only."""
    marking(c, 'livery', [(x, y, z) for y, z in yz], cell)
    if mirror:
        marking(c, 'livery', [(-x, y, z) for y, z in reversed(yz)], cell)
    else:
        marking(c, 'livery', [(-x, -y, z) for y, z in yz], cell)


def relief(c, name, y, outline, depth, cell):
    """Raised badge, open where it meets the body. Negative depth faces the nose."""
    if not depth:
        return marking(c, name, [(x, y, z) for x, z in outline], cell)
    bm = bmesh.new()
    back, front = [[bm.verts.new((x, yp, z)) for x, z in outline] for yp in (y, y - depth)]
    bm.faces.new(front)
    for i in range(len(outline)):
        bm.faces.new((back[i - 1], back[i], front[i], front[i - 1]))
    return c._obj(name, bm, cell, 0)


def disc(c, name, x, y, z, r, depth, cell, n):
    angles = [math.tau * (i + 0.5) / n for i in range(n)]
    outline = [(x + r * math.cos(a), z + r * math.sin(a)) for a in angles]
    return relief(c, name, y, outline, depth, cell)


def wing_stripes(c, y, z, tilt, bands):
    """Wrap the paint over a wing's rear chamfer, in its pitched frame."""
    m = Matrix.Translation((0, y, z)) @ Matrix.Rotation(math.radians(tilt), 4, 'X')
    for x, w, skew, color in bands:
        bm = bmesh.new()
        rows = []
        for v, h in ((-0.042, -0.012), (-0.042, 0.008), (-0.032, 0.017), (0.032, 0.017)):
            rows.append([bm.verts.new(m @ Vector((x + dx + skew * v, v, h))) for dx in (0, w)])
        for p, q in zip(rows, rows[1:]):
            bm.faces.new((p[0], p[1], q[1], q[0]))
        c._obj('band', bm, color, 0)


def gt(c):
    """GT coupe: long hood with a scoop (the only one on the grid), a fastback glasshouse with a rear window over a short deck, rear wing, twin exhausts, splitter."""
    c.wheel(True, 0.27, 0.21, 0.13, 0.14)
    c.wheel(False, -0.25, 0.21, 0.13, 0.14)
    c.loft('body', [(-0.4, 0.16, 0.13, 0.27), (0.14, 0.16, 0.13, 0.27),
                    (0.42, 0.15, 0.13, 0.23)])
    # The rear window is pitched steeper than the deck behind it: windows()
    # paints a face only within 60 degrees of its direction, and the old
    # one-piece fastback slope missed that, so the GT had no back window.
    c.windows(c.loft('glass', [(0.14, 0.14, 0.27, 0.29), (0.02, 0.14, 0.27, 0.4),
                               (-0.12, 0.14, 0.27, 0.4), (-0.24, 0.14, 0.27, 0.32)]))
    c.loft('deck', [(-0.24, 0.14, 0.27, 0.32), (-0.34, 0.14, 0.27, 0.3)], bev=0)
    scoop = c.loft('scoop', [(0.18, 0.05, 0.25, 0.27), (0.34, 0.05, 0.23, 0.31)], SLATE, 0.009)
    c.paint_faces(scoop, DIRS['y+'], TYRE)
    c.wing(-0.42, -0.34, 0.36)
    c.pair(c.box, 'tip', 0.15, 0.186, (0, -0.429, 0.352), (0, -0.332, 0.4), PAINT['gold'], 0.009)
    with c.prints():
        bands = [(0.031, 0.039, 0, WHITE), (0.082, 0.014, 0, WHITE)]
        wing_stripes(c, -0.38, 0.375, 0, bands)
        for x, w, _, color in bands:
            marking(c, 'roofStripe', [(x, -0.115, 0.402), (x + w, -0.115, 0.402),
                                      (x + w, 0.017, 0.402), (x, 0.017, 0.402)], color)
        # A single painted flash on the sloping rear glass.
        points = [(-0.109, -0.221), (-0.064, -0.221), (0.003, -0.135), (-0.042, -0.135)]
        flash = marking(c, 'flash', [(x, y, 0.403 + (y + 0.12) * 2 / 3) for x, y in points], (0, 5))
        c._set_uv(flash, (0, 5), pin=1)
        # A door roundel and the little seven are flat prints. The wheels
        # keep their full travel, and the number reads from either side.
        doors(c, 0.162, [(-0.14, 0.173), (0.126, 0.173), (0.126, 0.192), (-0.14, 0.192)], PAINT['gold'])
        doors(c, 0.164, [(0.051 * math.cos(j * math.pi / 5), 0.205 + 0.051 * math.sin(j * math.pi / 5))
                         for j in range(10)], WHITE)
        seven = [(-0.024, 0.222), (0.007, 0.222), (-0.019, 0.173), (0, 0.173),
                 (0.025, 0.224), (0.025, 0.237), (-0.024, 0.237)]
        doors(c, 0.166, seven, TYRE)
    # Two circular brake buttons in a dark recess and twin little pipes.
    c.box('fascia', (-0.149, -0.409, 0.168), (0.149, -0.381, 0.266), TYRE, 0.012)
    relief(c, 'seven', -0.411, [(x, z + 0.013) for x, z in seven], 0, PAINT['gold'])
    for side in (-1, 1):
        disc(c, 'tail', side * 0.098, -0.408, 0.218, 0.035, 0.013, LAMP, 10)
        disc(c, 'pipe', side * 0.058, -0.405, 0.146, 0.027, 0.037, LIGHTSLATE, 8)
        disc(c, 'bore', side * 0.058, -0.444, 0.146, 0.017, 0, TYRE, 8)
    c.splitter(0.42, 0.1)
    c.grille(0.42, 0.15, 0.21, 0.08)
    marking(c, 'grilleBar', [(-0.076, 0.437, 0.19), (0.076, 0.437, 0.19),
                              (0.076, 0.437, 0.173), (-0.076, 0.437, 0.173)], PAINT['gold'])
    c.lamps(0.41, 0.17, 0.09, 0.14, 0.04)
    c.bumper(-0.4, 0.114, front=False, hw=0.17, h=0.032, cell=LIGHTSLATE)


def jeep(c):
    """Open 4x4: tall tub, flat hood and upright screen, a roll hoop and a spare on the tail."""
    c.wheel(True, 0.27, 0.21, 0.14, 0.15)
    c.wheel(False, -0.25, 0.21, 0.14, 0.15)
    c.box('tub', (-0.16, -0.4, 0.14), (0.16, 0.12, 0.32))
    c.paint_faces(c.box('hood', (-0.14, 0.12, 0.14), (0.14, 0.42, 0.3)), (0, 1, 0), SLATE)
    screen = c.box('screen', (-0.14, 0.084, 0.305), (0.14, 0.11, 0.42), SLATE, 0)
    c.paint_faces(screen, DIRS['y-'], GLASS)
    marking(c, 'windshield', [(-0.126, 0.112, 0.409), (0.126, 0.112, 0.409),
                              (0.126, 0.112, 0.325), (-0.126, 0.112, 0.325)], GLASS)
    c.pair(c.box, 'seat', 0.03, 0.13, (0, -0.1, 0.32), (0, 0.02, 0.4), SLATE, 0)
    c.pair(c.box, 'hoop', 0.12, 0.16, (0, -0.2, 0.31), (0, -0.16, 0.4), SLATE, 0)
    c.box('hoopTop', (-0.16, -0.2, 0.4), (0.16, -0.16, 0.44), SLATE, 0)
    c.pair(c.box, 'brace', 0.10, 0.132, (0, -0.36, 0.34), (0, -0.16, 0.374),
           SLATE, 0, tilt=32)
    # Above any skin laid on the tub (car_paint.h's kLift).
    marking(c, 'bed', [(-0.1, -0.373, 0.325), (0.1, -0.373, 0.325),
                       (0.1, -0.205, 0.325), (-0.1, -0.205, 0.325)], TYRE)
    # Seat the spare against the tub.
    c.spare('spare', (0, -0.425, 0.275), 0.109, 0.06, exposed=True)
    disc(c, 'cover', 0, -0.444, 0.275, 0.079, 0.014, TYRE, 12)
    star = []
    for i in range(10):
        a = math.tau * i / 10 + 0.15
        r = 0.068 if i % 2 == 0 else 0.033
        star.append((r * math.sin(a), 0.275 + r * math.cos(a)))
    relief(c, 'star', -0.456, star, 0.009, PAINT['gold'])
    with c.prints():
        doors(c, 0.162, [(x, z - 0.045) for x, z in reversed(star)], PAINT['gold'])
    c.pair(c.box, 'step', 0.15, 0.192, (0, -0.111, 0.139), (0, 0.111, 0.168), TYRE, 0)
    c.pair(c.box, 'strap', 0.085, 0.123, (0, -0.205, 0.397), (0, -0.155, 0.444), WHITE, 0)
    c.bumper(0.42, 0.12)
    c.bumper(-0.4, 0.12, front=False, d=0.06)
    for x in (-0.093, 0.093):
        disc(c, 'lamp', x, 0.415, 0.232, 0.033, -0.025, WHITE, 8)
    for x in (-0.04, 0, 0.04):
        marking(c, 'slot', [(x - 0.011, 0.422, 0.272), (x + 0.011, 0.422, 0.272),
                            (x + 0.011, 0.422, 0.177), (x - 0.011, 0.422, 0.177)], TYRE)
    c.pair(c.box, 'tail', 0.111, 0.15, (0, -0.424, 0.185), (0, -0.39, 0.26), LAMP, 0)


def lemans(c):
    """Group C prototype: low canopy, snorkel, a pitched wing on raked struts and lightning flashes."""
    c.wheel(True, 0.27, 0.21, 0.125, 0.13)
    c.wheel(False, -0.25, 0.21, 0.125, 0.13)
    c.loft('body', [(0.4375, 0.12, 0.1, 0.15), (0.3, 0.16, 0.1, 0.22), (-0.42, 0.16, 0.1, 0.25)])
    can = c.loft('canopy', [(0.16, 0.1, 0.2, 0.26), (0.06, 0.1, 0.2, 0.35), (-0.08, 0.1, 0.2, 0.35),
                            (-0.16, 0.1, 0.2, 0.28)])
    c.windows(can, ('y+', 'x+', 'x-'))
    c.box('snorkel', (-0.04, -0.3, 0.22), (0.04, -0.12, 0.33), SLATE)
    # The wing pitched nose-down like a real one, on struts raked back from
    # the deck ahead of it — they meet the wing at an angle, not as posts.
    c.box('wing', (-0.19, -0.44, 0.355), (0.19, -0.36, 0.385), bev=0.01, tilt=-12)
    c.pair(c.box, 'fin', 0.177, 0.197, (0, -0.448, 0.336), (0, -0.352, 0.404), TYRE, 0, tilt=-12)
    for sx in (-0.12, 0.12):
        c.strut(f'strut{sx:+.2f}', (sx, -0.28, 0.23), (sx, -0.41, 0.365))
    with c.prints():
        # Keep the gold and white of the wing moving down the flanks.
        doors(c, 0.162, [(-0.15, 0.165), (-0.046, 0.165), (-0.082, 0.122), (0.145, 0.18),
                         (-0.008, 0.18), (0.023, 0.212), (-0.15, 0.212)], PAINT['gold'], mirror=True)
        doors(c, 0.162, [(-0.15, 0.122), (-0.082, 0.122), (-0.046, 0.165),
                         (-0.15, 0.165)], WHITE, mirror=True)
    c.splitter(0.4375, 0.08)
    c.lamps(0.4, 0.14, 0.04, 0.07, 0.03)
    c.lamps(0.4, 0.14, 0.08, 0.11, 0.03)
    for x in (-0.085, 0.085):
        disc(c, 'exhaust', x, -0.41, 0.14, 0.026, 0.04, LIGHTSLATE, 6)
        disc(c, 'bore', x, -0.452, 0.14, 0.016, 0, TYRE, 6)
    with c.prints():
        wing_stripes(c, -0.4, 0.37, -12, [(-0.069, 0.052, 0.85, WHITE), (-0.017, 0.084, 0.85, PAINT['gold'])])
    c.box('fascia', (-0.152, -0.428, 0.149), (0.152, -0.407, 0.22), TYRE, 0.009)
    c.pair(c.box, 'tail', 0.061, 0.132, (0, -0.436, 0.17), (0, -0.425, 0.2), LAMP, 0)
    bolt = [(-0.006, 0.244), (0.036, 0.244), (0.005, 0.204), (0.033, 0.204),
            (-0.03, 0.127), (-0.009, 0.182), (-0.04, 0.182)]
    relief(c, 'bolt', -0.418, bolt, 0.017, WHITE)
    with c.prints():
        # Nose slopes from z=.25 at the tail to .22 at y=.3.
        marking(c, 'bolt', [(-x, 0.425 - z, 0.223 + (z - 0.125) / 24) for x, z in reversed(bolt)], WHITE)


def jeep_hardtop(c):
    """Hardtop 4x4: a roofed cab with windows all round, roof rails with lamps, a bull bar, the spare on the tail."""
    c.wheel(True, 0.27, 0.21, 0.14, 0.15)
    c.wheel(False, -0.25, 0.21, 0.14, 0.15)
    c.box('tub', (-0.16, -0.4, 0.14), (0.16, 0.12, 0.3))
    c.paint_faces(c.box('hood', (-0.14, 0.12, 0.14), (0.14, 0.42, 0.3)), (0, 1, 0), SLATE)
    c.windows(c.box('cab', (-0.14, -0.38, 0.3), (0.14, 0.12, 0.42)))
    c.pair(c.bar, 'rail', 0.1, 0.14, (0, -0.36, 0.42), (0, 0.0, 0.45))
    c.pair(c.box, 'rooflamp', 0.04, 0.08, (0, 0.08, 0.42), (0, 0.12, 0.45), WHITE, 0.006)
    c.spare('spare', (0, -0.44, 0.26), 0.1, 0.06)
    c.bar('bull', (-0.16, 0.44, 0.17), (0.16, 0.48, 0.21))
    c.pair(c.bar, 'bullpost', 0.08, 0.12, (0, 0.44, 0.12), (0, 0.48, 0.28))
    c.bumper(0.42, 0.12)
    c.bumper(-0.4, 0.12, front=False, d=0.06)
    c.pair(c.box, 'lamp', 0.07, 0.12, (0, 0.4, 0.22), (0, 0.44, 0.27), WHITE, 0.01)
    c.tails(-0.4, 0.19, 0.11, 0.15)


def pony(c):
    """Pony fastback: a long hood under twin white stripes, a fastback roof with rear louvres, quad lamps, chrome bumpers."""
    c.wheel(True, 0.26, 0.21, 0.13, 0.14)
    c.wheel(False, -0.26, 0.21, 0.13, 0.16)
    c.box('body', (-0.16, -0.42, 0.13), (0.16, 0.42, 0.27))
    cab = c.loft('cabin', [(0.12, 0.14, 0.27, 0.29), (0.02, 0.14, 0.27, 0.4), (-0.12, 0.14, 0.27, 0.4),
                           (-0.34, 0.14, 0.27, 0.3)])
    c.windows(cab, ('y+', 'x+', 'x-'), y=(-0.14, 0.14))
    louvres(c, -0.12, 0.4, -0.34, 0.3)
    with c.prints():
        c.pair(c.plate, 'stripe', 0.02, 0.06, (0, 0.14, 0.27), (0, 0.4, 0.278), WHITE)
        c.pair(c.plate, 'roofstripe', 0.02, 0.06, (0, -0.12, 0.4), (0, 0.02, 0.408), WHITE)
    c.plate('spoiler', (-0.16, -0.44, 0.27), (0.16, -0.4, 0.31))
    c.grille(0.42, 0.17, 0.25, 0.03)
    c.bumper(0.42, 0.12, hw=0.17, cell=LIGHTSLATE)
    c.bumper(-0.4, 0.12, front=False, hw=0.17, cell=LIGHTSLATE)
    c.lamps(0.42, 0.18, 0.04, 0.08, 0.04)
    c.lamps(0.42, 0.18, 0.1, 0.14, 0.04)
    c.exhausts(-0.42, 0.13, 0.05, 0.1)
    c.tails(-0.42, 0.2)


def muscle_trim(c, hood, roof, nose_y, nose_z, tail_y, z0=0.12):
    """The pony's dress on another body: twin white stripes over the hood
    (a (y0, y1, z, tilt) slope) and the roof (y0, y1, z), quad lamps on the
    nose face at nose_y / nose_z, chrome bumpers at nose_y and tail_y."""
    with c.prints():
        y0, y1, z, tilt = hood
        c.pair(c.box, 'stripe', 0.02, 0.06, (0, y0, z), (0, y1, z + 0.008), WHITE, 0.01, tilt=tilt)
        y0, y1, z = roof
        c.pair(c.plate, 'roofstripe', 0.02, 0.06, (0, y0, z), (0, y1, z + 0.008), WHITE)
    c.lamps(nose_y, nose_z, 0.04, 0.08, 0.04)
    c.lamps(nose_y, nose_z, 0.1, 0.14, 0.04)
    c.bumper(nose_y, z0, hw=0.17, cell=LIGHTSLATE)
    c.bumper(tail_y, z0, front=False, hw=0.17, cell=LIGHTSLATE)


def louvres(c, y0, z0, y1, z1, n=3, hw=0.1):
    """Slate louvres laid down a rear slope from (y0, z0) to (y1, z1)."""
    for i in range(1, n + 1):
        t = i / (n + 1)
        y, z = y0 + (y1 - y0) * t, z0 + (z1 - z0) * t
        c.box(f'louvre{i}', (-hw, y - 0.012, z), (hw, y + 0.012, z + 0.025), WINDOW, 0)


def stock(c):
    """Fastback stocker in muscle dress: twin white stripes the length of the hood and over the roof, louvres down the sail, quad lamps, chrome bumpers, door numbers, side pipes, no scoop."""
    c.wheel(True, 0.26, 0.21, 0.13, 0.14)
    c.wheel(False, -0.26, 0.21, 0.13, 0.14)
    c.loft('body', [(-0.42, 0.16, 0.13, 0.28), (0.26, 0.16, 0.13, 0.28),
                    (0.4, 0.15, 0.13, 0.2)])
    c.windows(c.loft('cabin', [(0.08, 0.14, 0.28, 0.3), (-0.02, 0.14, 0.28, 0.4), (-0.2, 0.14, 0.28, 0.4)]))
    c.loft('sail', [(-0.2, 0.14, 0.28, 0.4), (-0.42, 0.14, 0.28, 0.3)])
    louvres(c, -0.2, 0.4, -0.42, 0.3)
    c.plate('spoiler', (-0.17, -0.44, 0.3), (0.17, -0.4, 0.35))
    with c.prints():
        # Lean both threes into the turn on the number board.
        doors(c, 0.162, [(-0.104, 0.159), (0.084, 0.159), (0.104, 0.26), (-0.084, 0.26)], WHITE)
        three = [(0, 0), (6, 0), (6, 8), (0, 8), (0, 6), (4, 6),
                 (4, 5), (1, 5), (1, 3), (4, 3), (4, 2), (0, 2)]
        for offset in (-0.077, -0.005):
            doors(c, 0.164, [(offset + 0.009 * x + 0.002 * z, 0.174 + 0.009 * z) for x, z in three], TYRE)
    c.pair(c.bar, 'pipe', 0.15, 0.2, (0, -0.108, 0.13), (0, 0.108, 0.16))
    with c.prints():
        # Painted stripes meet at the hood crease and follow the slope down to the grille.
        for x in (-0.06, 0.02):
            for y0, z0, y1, z1 in ((-0.18, 0.402, -0.04, 0.402), (0.08, 0.282, 0.26, 0.282),
                                   (0.26, 0.282, 0.39, 0.208)):
                marking(c, 'stripe', [(x, y0, z0), (x + 0.04, y0, z0),
                                      (x + 0.04, y1, z1), (x, y1, z1)], WHITE)
    c.grille(0.4, 0.15, 0.203, 0.14)
    c.lamps(0.4, 0.16, 0.04, 0.08, 0.04)
    c.lamps(0.4, 0.16, 0.095, 0.135, 0.04)
    c.bumper(0.4, 0.12, hw=0.17, cell=LIGHTSLATE)
    c.bumper(-0.42, 0.12, front=False, hw=0.17, cell=LIGHTSLATE)
    c.box('fascia', (-0.153, -0.428, 0.171), (0.153, -0.403, 0.264), TYRE, 0.011)
    relief(c, 'badge', -0.43, [(-0.047, 0.235), (0, 0.196), (0.047, 0.235),
                               (0.018, 0.235), (0, 0.221), (-0.018, 0.235)], 0, LIGHTSLATE)
    for x in (0.071, 0.101, 0.131):
        c.pair(c.box, 'tail', x - 0.01, x + 0.01, (0, -0.437, 0.187), (0, -0.425, 0.248), LAMP, 0)
    with c.prints():
        c.pair(c.box, 'spoilerStripe', 0.02, 0.06, (0, -0.442, 0.302), (0, -0.403, 0.352), WHITE, 0)


def hatch_muscle(c):
    """Hot hatch in the pony's dress: stripes over bonnet and roof, quad lamps, chrome bumpers; the roof vent gives way to the stripes."""
    c.wheel(True, 0.26, 0.21, 0.13, 0.14)
    c.wheel(False, -0.26, 0.21, 0.13, 0.14)
    c.box('body', (-0.16, -0.42, 0.13), (0.16, 0.2, 0.28))
    c.loft('nose', [(0.42, 0.15, 0.13, 0.22), (0.2, 0.16, 0.13, 0.28)])
    c.windows(c.loft('cabin', [(0.2, 0.14, 0.28, 0.29), (0.08, 0.14, 0.28, 0.41), (-0.36, 0.14, 0.28, 0.41),
                               (-0.4, 0.14, 0.28, 0.36)]))
    c.plate('roofspoiler', (-0.15, -0.42, 0.4), (0.15, -0.34, 0.43))
    c.grille(0.42, 0.14, 0.2, 0.03)
    muscle_trim(c, hood=(0.22, 0.4, 0.25, -15.3), roof=(-0.33, 0.06, 0.41), nose_y=0.4, nose_z=0.16,
                tail_y=-0.42)
    c.tails(-0.42, 0.2, 0.1, 0.15)
    c.pair(c.bar, 'pipe', 0.05, 0.09, (0, -0.45, 0.12), (0, -0.41, 0.16))


LAMP_RED = PAINT['red']  # red trim that is no brake lamp
AMBER = PAINT['gold']


def disc_top(c, name, x, y, z, r, h, cell, n):
    """A short upright round peg standing on a face at height z."""
    bm = bmesh.new()
    lo, hi = [[bm.verts.new((x + r * math.cos(math.tau * (i + 0.5) / n), y + r * math.sin(math.tau * (i + 0.5) / n), zz))
               for i in range(n)] for zz in (z, z + h)]
    bm.faces.new(hi)
    for i in range(n):
        bm.faces.new((lo[i - 1], lo[i], hi[i], hi[i - 1]))
    return c._obj(name, bm, cell, 0)


def slab(c, name, yz, hw, cell='paint'):
    """A plate standing on the centre line: the outline (y, z), hw either side of it."""
    bm = bmesh.new()
    a, b = [[bm.verts.new((x, y, z)) for y, z in yz] for x in (-hw, hw)]
    bm.faces.new(a)
    bm.faces.new(b[::-1])
    for i in range(len(yz)):
        bm.faces.new((a[i - 1], a[i], b[i], b[i - 1]))
    return c._obj(name, bm, cell, 0.008)


def roadster(c):
    """Open two-seater: a long hood, a low raked screen, two seats, a pair of head fairings running back into a short tail, a chrome filler cap."""
    c.wheel(True, 0.27, 0.21, 0.13, 0.14)
    c.wheel(False, -0.25, 0.21, 0.13, 0.14)
    c.loft('body', [(-0.42, 0.15, 0.13, 0.25), (-0.3, 0.16, 0.13, 0.28), (0.14, 0.16, 0.13, 0.28),
                    (0.42, 0.14, 0.13, 0.22)])
    c.box('cockpit', (-0.13, -0.11, 0.27), (0.13, 0.1, 0.286), TYRE, 0)
    screen = c.loft('screen', [(0.1, 0.14, 0.28, 0.37), (0.14, 0.14, 0.27, 0.285)], SLATE, 0)
    c.paint_faces(screen, DIRS['y+'], GLASS, pin=0.1)
    c.paint_faces(screen, DIRS['y-'], GLASS, pin=0.1)
    c.pair(c.box, 'seat', 0.025, 0.115, (0, -0.1, 0.27), (0, -0.05, 0.375), SLATE, 0.012)
    for s in (-1, 1):
        o = c.loft('fairing', [(-0.1, 0.045, 0.26, 0.365), (-0.2, 0.045, 0.26, 0.345), (-0.38, 0.03, 0.24, 0.27)])
        for v in o.data.vertices:
            v.co.x += s * 0.07
        c.box('hoop', (s * 0.07 - 0.045, -0.105, 0.365), (s * 0.07 + 0.045, -0.075, 0.4), LIGHTSLATE, 0.01)
    disc_top(c, 'cap', 0, -0.2, 0.283, 0.022, 0.016, LIGHTSLATE, 8)
    c.pair(c.box, 'vent', 0.05, 0.1, (0, 0.2, 0.255), (0, 0.24, 0.285), TYRE, 0)
    c.box('fascia', (-0.13, -0.43, 0.165), (0.13, -0.41, 0.235), TYRE, 0.01)
    for x in (-0.092, 0.092):
        disc(c, 'tail', x, -0.425, 0.2, 0.027, 0.014, LAMP, 10)
    disc(c, 'pipe', 0, -0.425, 0.15, 0.03, 0.03, LIGHTSLATE, 8)
    disc(c, 'bore', 0, -0.456, 0.15, 0.02, 0, TYRE, 8)
    c.bumper(-0.42, 0.115, front=False, hw=0.15, h=0.03, cell=LIGHTSLATE)
    c.grille(0.42, 0.14, 0.2, 0.09)
    for x in (-0.105, 0.105):
        disc(c, 'lamp', x, 0.4, 0.2, 0.034, -0.035, WHITE, 8)
    with c.prints():
        doors(c, 0.163, [(-0.16, 0.24), (0.14, 0.24), (0.14, 0.258), (-0.16, 0.258)], WHITE)
        doors(c, 0.163, [(-0.16, 0.213), (0.14, 0.213), (0.14, 0.229), (-0.16, 0.229)], WHITE)


def rally(c):
    """Rally hatch: square arches, a roof scoop, a big end-plated tailgate wing, a four-lamp pod on the nose, red mud flaps."""
    c.wheel(True, 0.27, 0.21, 0.135, 0.15)
    c.wheel(False, -0.25, 0.21, 0.135, 0.15)
    c.box('body', (-0.16, -0.41, 0.14), (0.16, 0.18, 0.29))
    c.loft('nose', [(0.42, 0.15, 0.14, 0.235), (0.18, 0.16, 0.14, 0.29)])
    c.windows(c.loft('cabin', [(0.18, 0.14, 0.29, 0.3), (0.07, 0.14, 0.29, 0.405), (-0.3, 0.14, 0.29, 0.405),
                               (-0.38, 0.14, 0.29, 0.33)]))
    scoop = c.loft('scoop', [(-0.1, 0.045, 0.4, 0.408), (0.03, 0.045, 0.4, 0.44)], SLATE, 0.008)
    c.paint_faces(scoop, DIRS['y+'], TYRE)
    c.pair(c.box, 'wingPost', 0.11, 0.135, (0, -0.37, 0.33), (0, -0.33, 0.42), SLATE, 0)
    c.box('wing', (-0.17, -0.44, 0.405), (0.17, -0.34, 0.435), bev=0.01, tilt=-8)
    c.pair(c.box, 'endplate', 0.165, 0.185, (0, -0.445, 0.36), (0, -0.33, 0.445), SLATE, 0)
    c.pair(c.box, 'flap', 0.15, 0.27, (0, -0.4, 0.05), (0, -0.385, 0.17), LAMP_RED, 0)
    for x in (-0.105, -0.035, 0.035, 0.105):
        disc(c, 'pod', x, 0.43, 0.265, 0.033, -0.03, WHITE, 8)
    c.box('podBar', (-0.14, 0.4, 0.225), (0.14, 0.43, 0.3), TYRE, 0.01)
    c.grille(0.42, 0.155, 0.21, 0.1)
    c.bumper(0.42, 0.115)
    c.bumper(-0.41, 0.12, front=False)
    c.box('fascia', (-0.15, -0.42, 0.18), (0.15, -0.4, 0.27), TYRE, 0.01)
    c.pair(c.box, 'tail', 0.085, 0.14, (0, -0.432, 0.2), (0, -0.415, 0.25), LAMP, 0)
    c.box('plate', (-0.045, -0.43, 0.2), (0.045, -0.415, 0.245), WHITE, 0)
    disc(c, 'pipe', 0.09, -0.41, 0.135, 0.026, 0.05, LIGHTSLATE, 8)
    with c.prints():
        doors(c, 0.163, [(-0.1, 0.165), (0.1, 0.165), (0.1, 0.275), (-0.1, 0.275)], WHITE)
        eight = [(-0.03, 0.18), (0.03, 0.18), (0.03, 0.262), (-0.03, 0.262)]
        doors(c, 0.165, eight, TYRE)
        for z in (0.194, 0.228):
            doors(c, 0.167, [(-0.013, z), (0.013, z), (0.013, z + 0.02), (-0.013, z + 0.02)], WHITE)


def wedge(c):
    """Eighties wedge: one flat plane from nose to screen, a low cabin, a slatted engine deck, side intakes and a wide flat wing on two fins."""
    c.wheel(True, 0.27, 0.21, 0.12, 0.13)
    c.wheel(False, -0.25, 0.21, 0.13, 0.15)
    c.loft('body', [(0.4375, 0.14, 0.1, 0.14), (0.12, 0.16, 0.1, 0.245), (-0.42, 0.16, 0.1, 0.275)])
    can = c.loft('cabin', [(0.2, 0.13, 0.21, 0.225), (0.0, 0.12, 0.24, 0.355), (-0.1, 0.12, 0.24, 0.355),
                           (-0.16, 0.13, 0.24, 0.29)])
    c.windows(can, ('y+', 'x+', 'x-'))
    c.box('engine', (-0.115, -0.37, 0.262), (0.115, -0.15, 0.284), TYRE, 0)
    for i in range(4):
        y = -0.19 - 0.05 * i
        c.box(f'slat{i}', (-0.115, y - 0.02, 0.283 - 0.002 * i), (0.115, y + 0.008, 0.306 - 0.004 * i), 'paint', 0, tilt=14)
    c.pair(c.box, 'intake', 0.12, 0.185, (0, -0.12, 0.16), (0, 0.02, 0.24), 'paint', 0.012)
    c.pair(c.box, 'mouth', 0.128, 0.178, (0, 0.012, 0.168), (0, 0.026, 0.232), TYRE, 0)
    c.pair(c.box, 'fin', 0.13, 0.155, (0, -0.42, 0.26), (0, -0.31, 0.37), 'paint', 0.008, tilt=-10)
    c.box('wing', (-0.195, -0.44, 0.365), (0.195, -0.335, 0.39), bev=0.01, tilt=-6)
    c.pair(c.box, 'popup', 0.06, 0.12, (0, 0.27, 0.175), (0, 0.32, 0.235), 'paint', 0.008)
    c.pair(c.box, 'lamp', 0.066, 0.114, (0, 0.315, 0.19), (0, 0.328, 0.228), WHITE, 0)
    c.splitter(0.4375, 0.08, 0.16)
    c.box('fascia', (-0.153, -0.431, 0.17), (0.153, -0.41, 0.255), TYRE, 0.01)
    c.box('tailBar', (-0.14, -0.441, 0.205), (0.14, -0.428, 0.235), LAMP, 0)
    for x in (-0.05, 0, 0.05):
        disc(c, 'pipe', x, -0.42, 0.14, 0.022, 0.035, LIGHTSLATE, 6)
    with c.prints():
        # one white bar down the nose's flat plane, off-centre as the posters had it
        nose = lambda y: 0.142 + (0.4375 - y) * (0.105 / 0.3175)
        marking(c, 'bar', [(x, y, nose(y)) for x, y in ((0.03, 0.41), (0.03, 0.2), (0.075, 0.2), (0.075, 0.41))][::-1], WHITE)
        doors(c, 0.187, [(-0.11, 0.175), (0.005, 0.175), (0.005, 0.187), (-0.11, 0.187)], WHITE, mirror=True)


def streamliner(c):
    """Record car: a round-nosed tub, a bubble canopy on the centre line, a tall shark fin down the spine and one big jet nozzle."""
    c.wheel(True, 0.27, 0.21, 0.12, 0.12)
    c.wheel(False, -0.25, 0.21, 0.125, 0.13)
    c.loft('body', [(0.4375, 0.07, 0.12, 0.19), (0.36, 0.125, 0.1, 0.235), (0.2, 0.16, 0.1, 0.265),
                    (-0.26, 0.16, 0.1, 0.275), (-0.4, 0.12, 0.12, 0.25)])
    c.windows(c.loft('canopy', [(0.14, 0.05, 0.25, 0.275), (0.06, 0.085, 0.25, 0.345), (-0.06, 0.085, 0.25, 0.36),
                                (-0.14, 0.06, 0.25, 0.33)]), ('y+', 'x+', 'x-'))
    fin = [(-0.08, 0.27), (-0.1, 0.355), (-0.34, 0.445), (-0.42, 0.445), (-0.4, 0.25)]
    slab(c, 'fin', fin, 0.022)
    slab(c, 'finTip', [(-0.32, 0.4385), (-0.34, 0.4465), (-0.4225, 0.4465), (-0.42, 0.4165), (-0.3, 0.4165)], 0.026, WHITE)
    c.pair(c.box, 'tailplane', 0.02, 0.17, (0, -0.42, 0.3), (0, -0.33, 0.322), 'paint', 0.008)
    disc(c, 'nozzle', 0, -0.385, 0.19, 0.075, 0.05, LIGHTSLATE, 12)
    disc(c, 'bore', 0, -0.436, 0.19, 0.056, 0, TYRE, 12)
    disc(c, 'core', 0, -0.4365, 0.19, 0.026, 0.004, AMBER, 8)
    c.pair(c.box, 'tail', 0.135, 0.17, (0, -0.432, 0.296), (0, -0.415, 0.326), LAMP, 0)
    c.pair(c.box, 'pod', 0.13, 0.182, (0, -0.1, 0.14), (0, 0.12, 0.22), 'paint', 0.015)
    c.pair(c.box, 'podMouth', 0.137, 0.175, (0, 0.112, 0.15), (0, 0.126, 0.21), TYRE, 0)
    disc(c, 'nose', 0, 0.43, 0.155, 0.03, -0.014, WHITE, 10)
    c.pair(c.box, 'lamp', 0.075, 0.11, (0, 0.36, 0.17), (0, 0.395, 0.205), WHITE, 0)
    with c.prints():
        doors(c, 0.184, [(-0.09, 0.172), (0.105, 0.172), (0.105, 0.19), (-0.09, 0.19)], PAINT['gold'], mirror=True)


def buggy(c):
    """Dune buggy: a short tub under a full roll cage with a canvas top, big rear tyres, the engine hanging out of the back between two upswept pipes."""
    c.wheel(True, 0.28, 0.215, 0.13, 0.12)
    c.wheel(False, -0.24, 0.195, 0.15, 0.17)
    c.loft('tub', [(0.3, 0.14, 0.13, 0.25), (0.1, 0.16, 0.12, 0.27), (-0.24, 0.16, 0.12, 0.27)])
    c.loft('nose', [(0.43, 0.09, 0.14, 0.19), (0.3, 0.14, 0.13, 0.25)])
    c.box('cockpit', (-0.13, -0.19, 0.262), (0.13, 0.08, 0.275), TYRE, 0)
    c.pair(c.box, 'seat', 0.025, 0.115, (0, -0.16, 0.26), (0, -0.1, 0.38), WHITE, 0.012)
    for s in (-1, 1):
        x = s * 0.135
        c.strut(f'cageF{s}', (x, 0.13, 0.26), (s * 0.12, 0.03, 0.42), 0.036)
        c.strut(f'cageR{s}', (x, -0.22, 0.26), (s * 0.12, -0.17, 0.42), 0.036)
        c.strut(f'stay{s}', (s * 0.12, -0.17, 0.41), (s * 0.12, -0.38, 0.25), 0.034)
        c.strut(f'pipe{s}', (s * 0.075, -0.3, 0.2), (s * 0.095, -0.435, 0.31), 0.044, LIGHTSLATE)
    c.box('top', (-0.14, -0.19, 0.415), (0.14, 0.05, 0.44), 'paint', 0.01)
    c.box('engine', (-0.085, -0.38, 0.16), (0.085, -0.24, 0.27), TYRE, 0.012)
    c.pair(c.box, 'fins', 0.02, 0.075, (0, -0.37, 0.265), (0, -0.26, 0.295), LIGHTSLATE, 0)
    c.box('fan', (-0.035, -0.4, 0.19), (0.035, -0.375, 0.26), AMBER, 0.008)
    c.bar('hang', (-0.15, -0.42, 0.135), (0.15, -0.38, 0.17))
    c.pair(c.box, 'tail', 0.1, 0.145, (0, -0.432, 0.165), (0, -0.4, 0.205), LAMP, 0)
    for x in (-0.085, 0.085):
        disc(c, 'lamp', x, 0.31, 0.285, 0.036, -0.03, WHITE, 8)
        c.box('lampPost', (x - 0.015, 0.28, 0.22), (x + 0.015, 0.31, 0.29), SLATE, 0)
    c.bar('bull', (-0.12, 0.42, 0.15), (0.12, 0.45, 0.185))
    with c.prints():
        for y in (-0.115, -0.045, 0.025):
            marking(c, 'canvas', [(-0.13, y - 0.0175, 0.442), (0.13, y - 0.0175, 0.442),
                                  (0.13, y + 0.0175, 0.442), (-0.13, y + 0.0175, 0.442)], WHITE)


def hotrod(c):
    """Hot rod: a chopped coupe on fat rear tyres, the hood off a chrome V8 with a red-lidded blower, three pipes a side."""
    c.wheel(True, 0.29, 0.215, 0.115, 0.11)
    c.wheel(False, -0.23, 0.195, 0.155, 0.18)
    c.box('body', (-0.15, -0.4, 0.14), (0.15, 0.08, 0.29))
    c.windows(c.loft('cabin', [(0.08, 0.135, 0.29, 0.3), (0.05, 0.135, 0.29, 0.385), (-0.2, 0.135, 0.29, 0.385),
                               (-0.28, 0.135, 0.29, 0.32)]))
    c.loft('boot', [(-0.24, 0.14, 0.27, 0.335), (-0.42, 0.13, 0.2, 0.25)])
    c.pair(c.box, 'rail', 0.075, 0.115, (0, 0.06, 0.12), (0, 0.4, 0.165), SLATE, 0.01)
    c.box('block', (-0.07, 0.1, 0.14), (0.07, 0.31, 0.25), LIGHTSLATE, 0.012)
    c.pair(c.box, 'head', 0.05, 0.1, (0, 0.11, 0.2), (0, 0.3, 0.255), TYRE, 0.01)
    c.box('blower', (-0.045, 0.14, 0.25), (0.045, 0.27, 0.36), LIGHTSLATE, 0.01)
    lid = c.loft('hat', [(0.14, 0.055, 0.36, 0.385), (0.27, 0.055, 0.36, 0.43)], LAMP_RED, 0.008)
    c.paint_faces(lid, DIRS['y+'], TYRE)
    for i, y in enumerate((0.135, 0.195, 0.255)):
        for s in (-1, 1):
            c.strut(f'pipe{i}{s}', (s * 0.09, y, 0.215), (s * 0.145, y - 0.045, 0.165), 0.032, LIGHTSLATE)
    shell = c.box('shell', (-0.095, 0.37, 0.13), (0.095, 0.42, 0.29))
    c.paint_faces(shell, DIRS['y+'], LIGHTSLATE)
    for x in (-0.055, -0.018, 0.018, 0.055):
        marking(c, 'slot', [(x + 0.009, 0.422, 0.15), (x + 0.009, 0.422, 0.27), (x - 0.009, 0.422, 0.27), (x - 0.009, 0.422, 0.15)][::-1], TYRE)
    for x in (-0.135, 0.135):
        disc(c, 'lamp', x, 0.365, 0.235, 0.034, -0.04, WHITE, 8)
    c.box('fascia', (-0.12, -0.425, 0.15), (0.12, -0.4, 0.21), TYRE, 0.01)
    louvres(c, -0.28, 0.32, -0.42, 0.25, hw=0.08)
    # the drag racer's parachute pack, strapped on the tail
    c.box('chute', (-0.05, -0.4375, 0.15), (0.05, -0.39, 0.25), WHITE, 0.014)
    c.box('strap', (-0.014, -0.4425, 0.15), (0.014, -0.39, 0.254), LAMP_RED, 0)
    for x in (-0.095, 0.095):
        disc(c, 'tail', x, -0.42, 0.18, 0.03, 0.016, LAMP, 10)
    c.bumper(-0.42, 0.105, front=False, hw=0.13, h=0.032, cell=LIGHTSLATE)
    with c.prints():
        # flame licks off the front edge of the doors
        doors(c, 0.152, [(0.075, 0.16), (0.075, 0.275), (0.0, 0.262), (0.03, 0.247), (-0.07, 0.235), (0.02, 0.218),
                         (-0.04, 0.2), (0.035, 0.193), (0.0, 0.172)], PAINT['gold'], mirror=True)


def fire_engine(c):
    """Fire engine: a square cab-over with a blue beacon, a ladder on the roof, hose drums in the open tail and chrome tread plates."""
    c.wheel(True, 0.27, 0.21, 0.14, 0.15)
    c.wheel(False, -0.25, 0.21, 0.14, 0.15)
    c.box('chassis', (-0.15, -0.42, 0.12), (0.15, 0.4, 0.17), SLATE, 0.01)
    c.windows(c.box('cab', (-0.155, 0.16, 0.15), (0.155, 0.42, 0.385)), z=(0.2, 0.4))
    c.box('visor', (-0.16, 0.15, 0.352), (0.16, 0.43, 0.392), 'paint', 0.012)
    c.box('sill', (-0.16, 0.16, 0.15), (0.16, 0.425, 0.262), 'paint', 0.012)
    c.box('body', (-0.155, -0.4, 0.15), (0.155, 0.13, 0.335))
    c.pair(c.box, 'locker', 0.15, 0.16, (0, -0.12, 0.185), (0, 0.1, 0.3), LIGHTSLATE, 0)
    for s in (-1, 1):
        c.bar(f'ladder{s}', (s * 0.075 - 0.014, -0.44, 0.38), (s * 0.075 + 0.014, 0.14, 0.41), WHITE)
        c.box(f'rest{s}', (s * 0.075 - 0.018, -0.3, 0.33), (s * 0.075 + 0.018, -0.26, 0.385), SLATE, 0)
    for i in range(7):
        y = -0.41 + 0.085 * i
        c.box(f'rung{i}', (-0.065, y - 0.011, 0.386), (0.065, y + 0.011, 0.404), WHITE, 0)
    c.box('beaconBase', (-0.1, 0.25, 0.388), (0.1, 0.32, 0.405), SLATE, 0)
    c.pair(c.box, 'beacon', 0.03, 0.09, (0, 0.255, 0.4), (0, 0.315, 0.44), (0, 7), 0.01)
    c.box('bay', (-0.125, -0.41, 0.19), (0.125, -0.39, 0.31), TYRE, 0)
    for x in (-0.06, 0.06):
        disc(c, 'reel', x, -0.4, 0.255, 0.05, 0.03, WHITE, 10)
        disc(c, 'hub', x, -0.431, 0.255, 0.02, 0.008, AMBER, 8)
    c.box('step', (-0.16, -0.4375, 0.125), (0.16, -0.38, 0.165), LIGHTSLATE, 0.008)
    c.pair(c.box, 'tail', 0.13, 0.153, (0, -0.412, 0.2), (0, -0.395, 0.29), LAMP, 0)
    c.bumper(0.42, 0.12, hw=0.165, cell=LIGHTSLATE, d=0.03)
    c.grille(0.425, 0.175, 0.225, 0.07)
    c.lamps(0.425, 0.18, 0.09, 0.14, 0.04)
    with c.prints():
        doors(c, 0.158, [(-0.38, 0.158), (0.12, 0.158), (0.12, 0.178), (-0.38, 0.178)], WHITE, mirror=True)
        doors(c, 0.158, [(-0.38, 0.306), (0.12, 0.306), (0.12, 0.323), (-0.38, 0.323)], WHITE, mirror=True)


def dumper(c):
    """Dump truck: a tall hopper with a rock load and ribbed sides, a half cab under its visor, an amber beacon and a hazard-striped tailgate."""
    c.wheel(True, 0.27, 0.21, 0.145, 0.15)
    c.wheel(False, -0.24, 0.21, 0.15, 0.17)
    c.box('chassis', (-0.12, -0.38, 0.13), (0.12, 0.38, 0.2), SLATE, 0.01)
    c.windows(c.box('cab', (-0.14, 0.12, 0.17), (0.14, 0.28, 0.4)), z=(0.28, 0.4))
    c.box('door', (-0.145, 0.115, 0.17), (0.145, 0.285, 0.29))
    c.box('hood', (-0.12, 0.27, 0.17), (0.12, 0.42, 0.28))
    hop = c.loft('hopper', [(-0.42, 0.16, 0.24, 0.37), (-0.32, 0.16, 0.2, 0.37), (0.06, 0.16, 0.2, 0.37), (0.11, 0.16, 0.25, 0.37)])
    c.plate('visor', (-0.155, 0.08, 0.4), (0.155, 0.3, 0.425))
    c.box('well', (-0.135, -0.39, 0.362), (0.135, 0.085, 0.374), TYRE, 0)
    for x, y, r, z in ((-0.06, -0.02, 0.06, 0.41), (0.06, -0.08, 0.065, 0.42), (-0.055, -0.17, 0.07, 0.425),
                       (0.07, -0.24, 0.055, 0.41), (-0.03, -0.31, 0.055, 0.405)):
        c.box('rock', (x - r, y - r * 0.8, 0.35), (x + r, y + r * 0.8, z), (3, 11) if x < 0 else (3, 15), 0.022)
    for y in (-0.3, -0.16, -0.02):
        c.pair(c.box, 'rib', 0.155, 0.17, (0, y - 0.015, 0.215), (0, y + 0.015, 0.36), 'paint', 0)
    disc_top(c, 'beacon', 0.09, 0.19, 0.424, 0.024, 0.024, AMBER, 8)
    gate = c.box('gate', (-0.15, -0.4375, 0.25), (0.15, -0.415, 0.36), AMBER, 0)
    for i in range(4):
        x = -0.15 + 0.08 * i
        marking(c, 'hazard', [(x, -0.4395, 0.252), (x + 0.035, -0.4395, 0.252),
                              (min(0.15, x + 0.075), -0.4395, 0.358), (x + 0.04, -0.4395, 0.358)], TYRE)
    c.bumper(-0.39, 0.12, front=False, hw=0.15, h=0.05, d=0.03)
    c.pair(c.box, 'tail', 0.09, 0.14, (0, -0.432, 0.128), (0, -0.415, 0.162), LAMP, 0)
    c.bar('exhaust', (0.12, 0.29, 0.26), (0.15, 0.32, 0.43), LIGHTSLATE)
    c.grille(0.42, 0.18, 0.26, 0.07)
    c.lamps(0.42, 0.19, 0.08, 0.12, 0.04)
    c.bumper(0.42, 0.125, d=0.0175, cell=TYRE)


def monster(c):
    """The monster truck an item turns a car into: big wheels far apart under a ladder frame, its axles on four raked struts, a pick-up cab on top."""
    R, W, X, Y = 0.1875, 0.1875, 0.21875, 0.25
    c.wheel(True, Y, X, R, W)
    c.wheel(False, -Y, X, R, W)
    # THE CHASSIS, all the rig keeps (TtpRendererCars: the car's own body is
    # seated on it, its floor at 0.4375 less the mount's 0.07): two axles,
    # a ladder frame slung between them, a drive block, four struts raked up
    # to the deck the body stands on, bumper bars. Every bar chamfered as the
    # roster's are (square, the truck read harder than the cars).
    for y in (-Y, Y):
        c.bar('axle', (-X + W / 2 - 0.02, y - 0.035, R - 0.035), (X - W / 2 + 0.02, y + 0.035, R + 0.035))
        c.box('diff', (-0.05, y - 0.06, R - 0.06), (0.05, y + 0.06, R + 0.06), LIGHTSLATE, 0.015)
    c.pair(c.bar, 'rail', 0.06, 0.1, (0, -0.3, 0.24), (0, 0.3, 0.29))
    c.box('drive', (-0.07, -0.12, 0.2), (0.07, 0.1, 0.31), LIGHTSLATE)
    c.box('deck', (-0.15, -0.3, 0.325), (0.15, 0.3, 0.365), SLATE, 0.01)
    for sy in (-1, 1):
        for sx in (-1, 1):
            c.strut(f'strut{sx}{sy}', (sx * 0.09, sy * Y, R + 0.02), (sx * 0.12, sy * 0.13, 0.33), 0.045, LIGHTSLATE)
        c.bar('bar' + 'RF'[(sy + 1) // 2], (-0.13, sy * 0.33 - 0.02, 0.24), (0.13, sy * 0.33 + 0.02, 0.29), LIGHTSLATE)
    chassis = list(c.parts)
    c.parts = []
    # THE CAB (the rig drops it for the car's own body): a pick-up, the roster's dress.
    # Its small blocks stay square : a race never draws them,
    # and chamfered they took the truck past the roster's vertex count.
    c.box('bed', (-0.2, -0.3, 0.4375), (0.2, 0.3, 0.56))
    c.windows(c.loft('glass', [(0.13, 0.17, 0.56, 0.58), (0.06, 0.17, 0.56, 0.72), (-0.1, 0.17, 0.56, 0.72),
                               (-0.14, 0.17, 0.56, 0.6)]))
    c.box('load', (-0.16, -0.27, 0.54), (0.16, -0.15, 0.575), SLATE, 0)
    for o in [c.grille(0.3, 0.46, 0.53, 0.09)] + c.lamps(0.29, 0.48, 0.11, 0.17, 0.045) + c.tails(-0.3, 0.48, 0.12, 0.18):
        o.modifiers.clear()
    c.bumper(0.3, 0.4375, hw=0.2, h=0.035)
    c.bumper(-0.3, 0.4375, front=False, hw=0.2, h=0.035)
    cab = list(c.parts)
    c.parts = []
    # THE TRIM (dropped with it): an arch over each wheel, let into the bed's side, a roll bar behind the cab
    # (square, as the cab's small blocks)
    for sy in (-1, 1):
        for o in c.pair(c.box, 'arch' + 'RF'[(sy + 1) // 2], 0.18, 0.3, (0, sy * Y - 0.15, 0.445), (0, sy * Y + 0.15, 0.53), 'paint', 0.02):
            for v in o.data.vertices:          # drawn in at the top: a flare over the wheel, not a shelf
                if v.co.z > 0.5:
                    v.co.y = sy * Y + (v.co.y - sy * Y) * 0.55
                    v.co.x *= 0.87
    c.pair(c.box, 'roll', 0.13, 0.17, (0, -0.2, 0.56), (0, -0.16, 0.7), SLATE, 0)
    c.box('rollTop', (-0.17, -0.2, 0.7), (0.17, -0.16, 0.74), SLATE, 0)
    trim = list(c.parts)
    c.parts = chassis
    return [('cab', cab), ('chassis-trim', trim)]


MONSTER = 'vehicle-monster-truck'


def build_monster():
    """(chassis, children): the truck in the node layout the renderer's rig
    reads (TtpRendererTrack: `chassis` it keeps and repaints, `cab` and
    `chassis-trim` it drops, the four wheels it turns)."""
    c = Car('chassis', 'purple')
    extra = monster(c)
    children = list(c.wheels)
    for name, parts in extra:
        children.append((name, c._join(name, parts), (0, 0, 0)))
    body = bpy.data.objects.new('chassis', c._join('chassis', c.parts))
    c.col.objects.link(body)
    return body, children


# THE ROSTER, in CAR_MODELS order (public/shared/protocol.js): four cars, each
# the extreme of a role, and four that stand between two of them. The paint is
# the car's established colour, so every table keyed on a body tone (the item
# chips, the TV shells' copies) still holds; it is always one of CAR_COLORS,
# and never one the car's own trim wears (ttp/car_paint.h would repaint that too).
# Rear signatures seen from the chase camera: round lamps, a bolt, six vertical
# lights, a star on the spare; a jet nozzle under a fin, an engine between two
# pipes, a parachute pack, a wing over red mud flaps.
#   Dash   balanced                   GT coupe                          green
#   Bolt   fastest, lightest          Group C prototype                 red
#   Carve  corner king, heavier       fastback stocker, muscle dress    blue
#   Rumble heaviest, slow launch      jeep                              purple
#   Jet    between Bolt and Dash      record car                        orange
#   Skip   between Dash and Carve     dune buggy                        green
#   Blaze  between Bolt and Rumble    hot rod                           purple
#   Grit   between Carve and Rumble   rally hatch                       blue
# Exported into public/assets/toycar/ by gen-concept-cars.py --roster.
ROSTER = {
    'vehicle-gt': (gt, 'green'),
    'vehicle-lemans': (lemans, 'red'),
    'vehicle-stock': (stock, 'blue'),
    'vehicle-jeep': (jeep, 'purple'),
    'vehicle-streamliner': (streamliner, 'orange'),
    'vehicle-buggy': (buggy, 'green'),
    'vehicle-hotrod': (hotrod, 'purple'),
    'vehicle-rally': (rally, 'blue'),
}

# The concept cars still in the asset gallery, the basis for whatever comes
# next: name -> (builder, paint), in the gallery's order, a roster car's
# variations named tk-<car>-<cut> after it. The note is the builder's docstring.
CARS = {
    'tk-stock-hatch-muscle': (hatch_muscle, 'blue'),
    'tk-jeep-b': (jeep_hardtop, 'purple'),
    'tk-muscle-c': (pony, 'orange'),
    'tk-gt-roadster': (roadster, 'green'),
    'tk-lemans-wedge': (wedge, 'red'),
    'tk-jeep-engine': (fire_engine, 'purple'),
    'tk-jeep-dumper': (dumper, 'purple'),
}


def build(name, x=0.0, live=False):
    """(body, [(child node, mesh, location)]) for one car, roster or concept."""
    if name == MONSTER:
        return build_monster()
    fn, paint = ROSTER[name] if name in ROSTER else CARS[name]
    c = Car(name, paint)
    fn(c)
    return c.finish(x, live)


def kit_material(path):
    """Rewrite the export to the kit's layout: the single colormap material by
    URI (the kit's shared Textures/colormap.png), and the root node first."""
    with open(path, 'rb') as f:
        data = f.read()
    jlen = struct.unpack_from('<I', data, 12)[0]
    doc = json.loads(data[20:20 + jlen])
    rest = data[20 + jlen:]
    doc['extensionsUsed'] = ['KHR_texture_transform']
    doc.pop('extensionsRequired', None)
    doc['images'] = [{'uri': 'Textures/colormap.png', 'name': 'colormap'}]
    doc['samplers'] = [{'magFilter': 9728, 'minFilter': 9984}]
    doc['textures'] = [{'sampler': 0, 'source': 0, 'name': 'colormap'}]
    doc['materials'] = [{
        'pbrMetallicRoughness': {
            'baseColorTexture': {'index': 0, 'extensions': {'KHR_texture_transform': {'texCoord': 0}}},
            'metallicFactor': 0,
        },
        'doubleSided': True,
        'name': 'colormap',
    }]
    for mesh in doc['meshes']:
        for p in mesh['primitives']:
            p['material'] = 0
    root = doc['scenes'][0]['nodes'][0]
    order = [root] + [i for i in range(len(doc['nodes'])) if i != root]
    where = {old: new for new, old in enumerate(order)}
    doc['nodes'] = [doc['nodes'][i] for i in order]
    for n in doc['nodes']:
        if 'children' in n:
            n['children'] = [where[c] for c in n['children']]
    doc['scenes'] = [{'nodes': [0], 'name': doc['nodes'][0]['name']}]
    js = json.dumps(doc, separators=(',', ':')).encode()
    js += b' ' * ((4 - len(js) % 4) % 4)
    out = struct.pack('<III', 0x46546C67, 2, 12 + 8 + len(js) + len(rest))
    out += struct.pack('<II', len(js), 0x4E4F534A) + js + rest
    with open(path, 'wb') as f:
        f.write(out)


def build_all(names=None, spacing=1.2):
    """Live: rebuild every car (or `names`) side by side in Blender."""
    for col in [c for c in bpy.data.collections if c.name in ROSTER or c.name in CARS]:
        for o in list(col.objects):
            bpy.data.objects.remove(o)
        bpy.data.collections.remove(col)
    for i, name in enumerate(names or list(ROSTER) + list(CARS)):
        build(name, i * spacing, live=True)
