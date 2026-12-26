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
LEATHER = (3, 15)    # tan seats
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
    def wheel(self, front, y, x, r, w, style=None):
        section, lugs = WHEELS[style] if style else (None, False)
        for s, side in ((-1, 'l'), (1, 'r')):
            me = wheel_mesh(s < 0, r, w, section=section, lugs=lugs, paint=self.paint)
            self.wheels.append((f"wheel-{'f' if front else 'b'}{side}", me, (s * x, y, r)))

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


def tyre(rim, wall=TYRE):
    """The section outside a rim of that share of the radius, `wall` its outer side."""
    return ((((-1.0, rim), (-1.0, 0.8), wall),) + WHEEL_SECTION[3:])


# THE WHEELS, one design a car: (section, lugs). A cell that is a tuple of 16
# goes round the wheel a flat each, which is how a rim gets spokes for nothing.
# 'paint' is the car's own.
WHEELS = {
    # eight white spokes
    'minilite': ((((-0.75, 0.0), (-0.75, 0.2), WHITE), ((-0.75, 0.2), (-0.85, 0.5), (WHITE, TYRE) * 8),
                  ((-0.85, 0.5), (-1.0, 0.64), WHITE)) + tyre(0.64), False),
    # a polished disc with a gold eye
    'moon': ((((-1.05, 0.0), (-1.05, 0.2), PAINT['gold']), ((-1.05, 0.2), (-1.0, 0.56), LIGHTSLATE),
              ((-1.0, 0.56), (-1.0, 0.62), PAINT['gold'])) + tyre(0.62), False),
    # four broad gold spokes
    'cross': ((((-0.7, 0.0), (-0.7, 0.22), PAINT['gold']), ((-0.7, 0.22), (-0.9, 0.58), ((PAINT['gold'],) * 2 + (TYRE,) * 2) * 4),
               ((-0.9, 0.58), (-1.0, 0.68), PAINT['gold'])) + tyre(0.68), False),
    # a painted cup sunk in a lugged tyre
    'digger': ((((-0.35, 0.0), (-0.35, 0.3), LIGHTSLATE), ((-0.35, 0.3), (-1.0, 0.52), 'paint')) + tyre(0.52), True),
    # fan blades
    'turbine': ((((-1.1, 0.0), (-1.1, 0.16), WHITE), ((-1.1, 0.16), (-0.85, 0.6), (LIGHTSLATE, SLATE) * 8),
                 ((-0.85, 0.6), (-1.0, 0.7), LIGHTSLATE)) + tyre(0.7), False),
    'beach': ((((-0.7, 0.0), (-0.7, 0.24), 'paint'), ((-0.7, 0.24), (-1.0, 0.54), WHITE)) + tyre(0.54), True),
    # a white band on the tyre round a deep gold dish
    'whitewall': ((((-0.4, 0.0), (-0.4, 0.2), LIGHTSLATE), ((-0.4, 0.2), (-1.0, 0.46), PAINT['gold']),
                   ((-1.0, 0.46), (-1.02, 0.66), WHITE)) + tyre(0.66), False),
    # five fat spokes near enough, in a deep silver rim
    'mag': ((((-0.6, 0.0), (-0.6, 0.2), LIGHTSLATE), ((-0.6, 0.2), (-0.8, 0.52), (LIGHTSLATE, LIGHTSLATE, TYRE, LIGHTSLATE) * 4),
             ((-0.8, 0.52), (-1.0, 0.68), LIGHTSLATE)) + tyre(0.68), False),
    # pressed steel, four holes
    'steel': ((((-0.9, 0.0), (-0.9, 0.2), LIGHTSLATE), ((-0.9, 0.2), (-0.7, 0.44), (WHITE, WHITE, WHITE, TYRE) * 4),
               ((-0.7, 0.44), (-1.0, 0.56), WHITE)) + tyre(0.56), False),
}


def wheel_mesh(left, r, w, spare=None, section=None, lugs=False, paint=None):
    """The wheel at radius r and width w, about the origin, hub facing out."""
    key = ('l' if left else 'r', r, w, spare, section, lugs, paint)
    try:
        return _wheel_src[key].copy()
    except (KeyError, ReferenceError):
        pass
    side = 1.0 if left else -1.0
    bm = bmesh.new()
    cells = []          # per face
    n = WHEEL_SIDES
    def ring(x, rr):
        out = []
        for i in range(n):
            k = rr * r * (0.92 if lugs and rr == 1.0 and i * 16 // n % 4 > 1 else 1)
            out.append(bm.verts.new((side * x * w / 2, k * math.cos(2 * math.pi * i / n), k * math.sin(2 * math.pi * i / n))))
        return out
    def face(verts, out, cell, smooth):
        f = bm.faces.new(verts)
        f.normal_update()
        if f.normal.dot(Vector(out)) < 0:
            f.normal_flip()
        f.smooth = smooth
        cells.append(cell)
    for (x0, r0), (x1, r1), cell in spare or section or WHEEL_SECTION:
        # the outside is to the left of the way along the section
        nx, nr = -(r1 - r0) * r, (x1 - x0) * w / 2
        if r0 == 0.0 or r1 == 0.0:
            face(ring(x1 if r0 == 0.0 else x0, max(r0, r1)), (side * nx, 0, 0), cell, False)
            continue
        lo, hi = ring(x0, r0), ring(x1, r1)
        for i in range(n):
            j = (i + 1) % n
            am = 2 * math.pi * (i + 0.5) / n
            face((lo[i], lo[j], hi[j], hi[i]), (side * nx, nr * math.cos(am), nr * math.sin(am)),
                 cell[i * len(cell) // n] if isinstance(cell[0], tuple) else cell, True)
    nr, nx0, nx1 = WHEEL_NUT
    hexa = lambda x: [bm.verts.new((side * x * w / 2, nr * r * math.cos(math.pi * i / 3), nr * r * math.sin(math.pi * i / 3)))
                      for i in range(6)]
    bare = spare or section
    lo, hi = ([], []) if bare else (hexa(nx0), hexa(nx1))
    for i in range(len(lo)):
        am = math.pi * (i + 0.5) / 3
        face((lo[i], lo[(i + 1) % 6], hi[(i + 1) % 6], hi[i]), (0, math.cos(am), math.sin(am)), LIGHTSLATE, True)
    if not bare:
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
            cell = cells[pl.index]
            uv[li].uv = uv_of(paint if cell == 'paint' else cell, 0.5 - z / (2 * r))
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


def turned(c, name, y, z, rings, cells, n, lift=0.0):
    """A round part on the centre line, turned about Y: rings (y, r) from the body out, one colour
    per step between them and one for the face that closes the last. `lift` pitches that end up (degrees)."""
    bm = bmesh.new()
    m = Matrix.Translation((0, y, z)) @ Matrix.Rotation(math.radians(-lift), 4, 'X')
    vs = [[bm.verts.new(m @ Vector((r * math.cos(math.tau * (i + 0.5) / n), dy, r * math.sin(math.tau * (i + 0.5) / n))))
           for i in range(n)] for dy, r in rings]
    for p, q in zip(vs, vs[1:]):
        for i in range(n):
            bm.faces.new((p[i - 1], p[i], q[i], q[i - 1]))
    bm.faces.new(vs[-1])
    o = c._obj(name, bm, cells[0], 0)
    for k, cell in enumerate(cells):
        c._set_uv(o, cell, range(k * n, k * n + n))
    return o


def blade(c, name, pts, cell='paint'):
    """A fin on the centre line: the outline (y, z, half width), so it can thin towards its tip."""
    bm = bmesh.new()
    a, b = [[bm.verts.new((s * hw, y, z)) for y, z, hw in pts] for s in (-1, 1)]
    bm.faces.new(a)
    bm.faces.new(b[::-1])
    for i in range(len(pts)):
        bm.faces.new((a[i - 1], a[i], b[i], b[i - 1]))
    return c._obj(name, bm, cell, 0)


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


def barrel(c, name, a, b, rings, n=8):
    """A round thing about the line a to b: rings (share of the way, radius, cell up to the next ring), closed at both ends. Open underneath, where only the bed sees it."""
    a, d = Vector(a), Vector(b) - Vector(a)
    rot = Vector((0, 1, 0)).rotation_difference(d.normalized()).to_matrix()
    bm = bmesh.new()
    loops = [[bm.verts.new(a + d * t + rot @ Vector((r * math.cos(math.tau * (i + 0.5) / n), 0, r * math.sin(math.tau * (i + 0.5) / n))))
              for i in range(n)] for t, r, _ in rings]
    up = [i for i in range(n) if math.sin(math.tau * i / n) > -0.5]
    for lo, hi in zip(loops, loops[1:]):
        for i in up:
            bm.faces.new((lo[i - 1], lo[i], hi[i], hi[i - 1]))
    bm.faces.new(loops[0])
    bm.faces.new(loops[-1])
    o = c._obj(name, bm, rings[0][2], 0)
    for k, (_, _, cell) in enumerate(rings[:-1]):
        c._set_uv(o, cell, range(k * len(up), (k + 1) * len(up)))
    return o


# Blaze's emblem, (across, up): white round amber on a dark backing, so that it shows on every paint.
FLAME = [(-0.035, 0.0), (0.035, 0.0), (0.072, 0.045), (0.074, 0.1), (0.045, 0.07), (0.043, 0.125), (0.01, 0.19),
         (0.0, 0.12), (-0.03, 0.15), (-0.044, 0.09), (-0.066, 0.115), (-0.072, 0.045)]
BACKING = [(-0.042, -0.014), (0.042, -0.014), (0.086, 0.04), (0.087, 0.127), (0.057, 0.112), (0.053, 0.142), (0.007, 0.22),
           (-0.008, 0.162), (-0.041, 0.178), (-0.052, 0.128), (-0.08, 0.14), (-0.086, 0.04)]
EMBLEM = [(BACKING, TYRE), (FLAME, WHITE), ([(x * 0.62, z * 0.62 + 0.012) for x, z in FLAME], AMBER)]


def hull(c, name, secs, cell='paint', bev=0.012):
    """A loft whose top corners are cut by r, for a rounded back: sections (y, half width, z0, z1, r)."""
    bm = bmesh.new()
    rings = [[bm.verts.new((x, y, z)) for x, z in ((-hw, z0), (hw, z0), (hw, z1 - r), (hw - r, z1), (r - hw, z1), (-hw, z1 - r))]
             for y, hw, z0, z1, r in secs]
    for a, b in zip(rings, rings[1:]):
        for i in range(6):
            bm.faces.new((a[i - 1], a[i], b[i], b[i - 1]))
    bm.faces.new(rings[0])
    bm.faces.new(rings[-1])
    return c._obj(name, bm, cell, bev)


def drum(c, name, y, z, secs, cell, n):
    """A barrel lying across the car: sections (x, r) from left to right."""
    bm = bmesh.new()
    rings = [[bm.verts.new((x, y + r * math.cos(math.tau * (i + 0.5) / n), z + r * math.sin(math.tau * (i + 0.5) / n)))
              for i in range(n)] for x, r in secs]
    for a, b in zip(rings, rings[1:]):
        for i in range(n):
            bm.faces.new((a[i - 1], a[i], b[i], b[i - 1]))
    bm.faces.new(rings[0])
    bm.faces.new(rings[-1])
    return c._obj(name, bm, cell, 0)


def hotrod_roadster(c):
    """Hot rod roadster: an open tub with one leather bench, the blown V8 bare ahead of a low raked screen, flames down a round deck to a strapped-on chrome fuel drum, fat rear tyres, side pipes."""
    c.wheel(True, 0.29, 0.215, 0.115, 0.11)
    c.wheel(False, -0.23, 0.205, 0.155, 0.155)
    hull(c, 'body', [(-0.425, 0.12, 0.105, 0.21, 0.02), (-0.408, 0.128, 0.105, 0.265, 0.035), (-0.17, 0.14, 0.11, 0.315, 0.035),
                     (0.06, 0.15, 0.12, 0.315, 0.03), (0.12, 0.125, 0.12, 0.285, 0.03)])
    marking(c, 'cockpit', [(-0.115, -0.14, 0.32), (0.115, -0.14, 0.32), (0.115, 0.045, 0.32), (-0.115, 0.045, 0.32)], TYRE)
    # The bench: four fat rolls, their tops the seat's outline from behind.
    top = []
    for i in range(4):
        x = 0.108 - 0.054 * i
        top += [(x, 0.354), (x - 0.012, 0.365), (x - 0.042, 0.365), (x - 0.054, 0.354)]
    relief(c, 'bench', -0.105, top + [(-0.108, 0.305), (0.108, 0.305)], 0.05, LEATHER)
    screen = c.box('screen', (-0.128, 0.04, 0.3), (0.128, 0.064, 0.352), LIGHTSLATE, 0, tilt=24)
    c.paint_faces(screen, DIRS['y-'], GLASS)
    c.paint_faces(screen, DIRS['y+'], WINDOW)
    # The engine, from the frame up. Its valve covers stand over the cowl, so
    # from behind the scoop sits on an engine.
    c.box('frame', (-0.1, 0.1, 0.12), (0.1, 0.4, 0.16), SLATE, 0)
    c.box('block', (-0.075, 0.1, 0.14), (0.075, 0.32, 0.27), SLATE, 0)
    c.pair(c.box, 'cover', 0.065, 0.13, (0, 0.13, 0.25), (0, 0.32, 0.335), LIGHTSLATE, 0.014)
    c.box('blower', (-0.06, 0.14, 0.26), (0.06, 0.3, 0.365), SLATE, 0)
    hat = c.loft('hat', [(0.135, 0.07, 0.355, 0.39), (0.31, 0.082, 0.355, 0.435)], bev=0.012)
    c.paint_faces(hat, DIRS['y+'], TYRE)
    c.box('belt', (-0.024, 0.3, 0.19), (0.024, 0.32, 0.35), TYRE, 0)
    for s in (-1, 1):
        for i, y in enumerate((0.15, 0.22, 0.29)):
            c.strut(f'header{i}{s}', (s * 0.1, y, 0.245), (s * 0.165, y - 0.05, 0.15), 0.034, LIGHTSLATE).modifiers.clear()
        disc(c, 'sidePipe', s * 0.17, -0.07, 0.14, 0.027, -0.33, LIGHTSLATE, 8)
    # the grille shell and its lamps
    shell = c.box('shell', (-0.095, 0.38, 0.12), (0.095, 0.425, 0.3))
    c.paint_faces(shell, DIRS['y+'], LIGHTSLATE)
    for x in (-0.054, -0.018, 0.018, 0.054):
        marking(c, 'slot', [(x - 0.009, 0.427, 0.145), (x - 0.009, 0.427, 0.275), (x + 0.009, 0.427, 0.275), (x + 0.009, 0.427, 0.145)], TYRE)
    for x in (-0.135, 0.135):
        disc(c, 'lamp', x, 0.36, 0.24, 0.036, -0.045, WHITE, 8)
    c.box('axleF', (-0.17, 0.27, 0.095), (0.17, 0.31, 0.13), SLATE, 0)
    # the tail: the fuel drum in its straps, two round lamps, a nerf bar
    drum(c, 'tank', -0.395, 0.27, [(-0.105, 0.03), (-0.088, 0.046), (0.088, 0.046), (0.105, 0.03)], LIGHTSLATE, 10)
    for x in (-0.055, 0.055):
        drum(c, 'strap', -0.395, 0.27, [(x - 0.013, 0.05), (x + 0.013, 0.05)], TYRE, 10)
    disc_top(c, 'cap', 0, -0.395, 0.31, 0.022, 0.022, TYRE, 6)
    for x in (-0.083, 0.083):
        disc(c, 'tailRim', x, -0.4, 0.178, 0.04, 0.036, TYRE, 10)
        disc(c, 'tail', x, -0.43, 0.178, 0.03, 0.014, LAMP, 10)
    c.bumper(-0.42, 0.105, front=False, hw=0.12, h=0.035, d=0.035, cell=LIGHTSLATE)
    with c.prints():
        # flames off the engine: along the doors, and out behind the seat down the deck
        deck = lambda y: 0.317 + (y + 0.17) * (0.05 / 0.238)
        for cell, k, dz in ((LAMP_RED, 0, 0), (PAINT['gold'], 0.011, 0.002)):
            half = [(0, -0.172), (0.108 - k, -0.172), (0.1 - k / 2, -0.32 + 4 * k), (0.084, -0.25 + 2 * k), (0.072, -0.218 + k),
                    (0.064, -0.25 + 2 * k), (0.042, -0.345 + 4 * k), (0.027 + k / 3, -0.255 + 2 * k), (0, -0.208 + k)]
            for s in (-1, 1):
                marking(c, 'flame', [(s * x, y, deck(y) + dz) for x, y in half][::-s], cell)
            doors(c, 0.152 + dz, [(0.055, 0.15 + k), (0.055, 0.283 - k), (0.0, 0.283 - k), (-0.09 + 5 * k, 0.262), (0.012, 0.243 - k),
                                  (-0.02, 0.234 - k / 2), (-0.12 + 5 * k, 0.212), (0.012, 0.192 - k),
                                  (-0.08 + 5 * k, 0.163), (0.0, 0.15 + k)], cell, mirror=True)


def tube(c, name, a, b, r, cell=LIGHTSLATE, n=8):
    """An open round pipe from a to its mouth at b, the bore painted on."""
    a, b = Vector(a), Vector(b)
    m = Vector((0, 0, 1)).rotation_difference(b - a).to_matrix()
    ring = lambda at, rr: [at + m @ Vector((rr * math.cos(math.tau * (i + 0.5) / n), rr * math.sin(math.tau * (i + 0.5) / n), 0)) for i in range(n)]
    bm = bmesh.new()
    lo, hi = [[bm.verts.new(p) for p in ring(at, r)] for at in (a, b)]
    bm.faces.new(hi)
    for i in range(n):
        bm.faces.new((lo[i - 1], lo[i], hi[i], hi[i - 1]))
    c._obj(name, bm, cell, 0)
    marking(c, 'bore', ring(b + (b - a).normalized() * 0.002, r * 0.66), TYRE)


def hotrod_coupe(c):
    """Hot rod: a chopped five-window coupe on fat rear tyres, a big flame on its sloping turtle deck, the hood off a chrome V8 under a wide blower, a fat pipe out past each rear tyre."""
    c.wheel(True, 0.29, 0.215, 0.115, 0.11)
    c.wheel(False, -0.23, 0.2, 0.155, 0.165)
    c.box('body', (-0.155, -0.2, 0.13), (0.155, 0.08, 0.3))
    # the roof's front edge hides the blower from the chase camera
    c.loft('cab', [(0.07, 0.138, 0.28, 0.4), (0.03, 0.138, 0.28, 0.415), (-0.13, 0.138, 0.28, 0.415), (-0.215, 0.138, 0.28, 0.31)], bev=0.025)
    # its glass above any skin laid on the cab (car_paint.h's kLift)
    back = lambda x, t: (x, -0.13 - 0.085 * t - 0.0031, 0.415 - 0.105 * t + 0.0026)
    marking(c, 'rearWindow', [back(x, t) for x, t in ((-0.1, 0.72), (-0.085, 0.86), (0.085, 0.86), (0.1, 0.72), (0.085, 0.24), (-0.085, 0.24))], WINDOW)
    marking(c, 'windshield', [(0.108, 0.074, 0.315), (0.108, 0.074, 0.378), (-0.108, 0.074, 0.378), (-0.108, 0.074, 0.315)], WINDOW)
    for s in (-1, 1):
        for yz in ([(-0.045, 0.315), (0.045, 0.315), (0.04, 0.39), (-0.045, 0.39)], [(-0.145, 0.315), (-0.074, 0.315), (-0.074, 0.39), (-0.115, 0.39)]):
            marking(c, 'window', [(s * 0.142, y, z) for y, z in yz[::s]], WINDOW)
    hull(c, 'deck', [(-0.17, 0.153, 0.13, 0.349, 0.055), (-0.385, 0.148, 0.13, 0.25, 0.045), (-0.42, 0.138, 0.13, 0.215, 0.03)])
    c.pair(c.box, 'rail', 0.075, 0.115, (0, 0.06, 0.12), (0, 0.38, 0.165), SLATE, 0)
    c.box('block', (-0.07, 0.1, 0.14), (0.07, 0.31, 0.25), LIGHTSLATE, 0)
    c.pair(c.box, 'head', 0.045, 0.105, (0, 0.11, 0.2), (0, 0.3, 0.26), TYRE, 0.01)
    c.box('blower', (-0.055, 0.12, 0.25), (0.055, 0.28, 0.305), LIGHTSLATE, 0.01)
    hat = c.loft('hat', [(0.12, 0.07, 0.3, 0.33), (0.26, 0.07, 0.3, 0.36)], LAMP_RED, 0.008)
    c.paint_faces(hat, DIRS['y+'], TYRE)
    for s in (-1, 1):
        for i, y in enumerate((0.135, 0.195, 0.255)):
            o = c.strut(f'header{i}{s}', (s * 0.095, y, 0.235), (s * 0.172, y - 0.02, 0.165), 0.034, LIGHTSLATE)
            o.modifiers.clear()
        tube(c, 'lake', (s * 0.172, -0.1, 0.155), (s * 0.172, 0.23, 0.155), 0.028, n=6)
        tube(c, 'pipe', (s * 0.14, -0.33, 0.16), (s * 0.178, -0.447, 0.2), 0.036)
    shell = c.box('shell', (-0.095, 0.37, 0.13), (0.095, 0.42, 0.29))
    c.bar('spreader', (-0.125, 0.4, 0.105), (0.125, 0.445, 0.145), LIGHTSLATE)
    c.paint_faces(shell, DIRS['y+'], LIGHTSLATE)
    for x in (-0.055, -0.018, 0.018, 0.055):
        marking(c, 'slot', [(x + 0.009, 0.422, 0.15), (x + 0.009, 0.422, 0.27), (x - 0.009, 0.422, 0.27), (x - 0.009, 0.422, 0.15)][::-1], TYRE)
    for x in (-0.135, 0.135):
        disc(c, 'lamp', x, 0.365, 0.235, 0.034, -0.04, WHITE, 8)
    c.box('fascia', (-0.128, -0.431, 0.136), (0.128, -0.405, 0.228), TYRE, 0.01)
    for x in (-0.088, 0.088):
        disc(c, 'tail', x, -0.43, 0.184, 0.036, 0.013, LAMP, 10)
    # The big flame lying on the deck, square to the chase camera: white round amber on a dark
    # backing, so that it shows on every paint and under every skin.
    lie = Matrix.Translation((0, -0.385, 0.25)) @ Matrix.Rotation(math.atan2(0.085, 0.185) - math.pi / 2, 4, 'X')
    for outline, k, y, depth, cell in ((BACKING, 0.87, 0.01, 0.022, TYRE), (FLAME, 0.87, -0.0145, 0, WHITE), (FLAME, 0.5, -0.017, 0, AMBER)):
        o = relief(c, 'flame', y, [(x * k, z * k - 0.005 + (0.87 - k) * 0.02) for x, z in outline], depth, cell)
        o.data.transform(lie)
        c._set_uv(o, cell)
    c.bumper(-0.412, 0.1, front=False, hw=0.135, h=0.042, cell=LIGHTSLATE)
    with c.prints():
        # and again off the doors' front edge, licking back
        for k, x, cell in ((1, 0.157, WHITE), (0.55, 0.159, AMBER)):
            doors(c, x, [(0.056 - 0.74 * (z * k + (1 - k) * 0.02), 0.216 + 0.74 * k * x0) for x0, z in FLAME], cell, mirror=True)


def rim(c, front, y, r, w, style):
    """A wheel standing out to the car's full width, whatever its own."""
    c.wheel(front, y, 0.285 - w / 2, r, w, style)


def plan(c, name, xy, z0, z1, cell='paint', bev=0.008):
    """A flat piece with the outline (x, y): a wing, a deck, a board."""
    bm = bmesh.new()
    lo, hi = [[bm.verts.new((x, y, z)) for x, y in xy] for z in (z0, z1)]
    bm.faces.new(lo[::-1])
    bm.faces.new(hi)
    for i in range(len(xy)):
        bm.faces.new((lo[i - 1], lo[i], hi[i], hi[i - 1]))
    return c._obj(name, bm, cell, bev)


def shift(o, x=0.0, y=0.0, z=0.0):
    for v in o.data.vertices:
        v.co.x += x
        v.co.y += y
        v.co.z += z
    return o


def mirrored(xy):
    """The right half of an outline, front to back, closed over the centre line."""
    return xy + [(-x, y) for x, y in reversed(xy)]


def band(c, x0, x1, path, cell, up=0.0):
    """A painted stripe from x0 to x1 following the body front to back: `path` is its (y, z) line."""
    for (ya, za), (yb, zb) in zip(path, path[1:]):
        marking(c, 'band', [(x0, yb, zb + up), (x1, yb, zb + up), (x1, ya, za + up), (x0, ya, za + up)], cell)


def ducktail(c, secs, t):
    """A lip curling up off the boot: sections (y, half width, top z, how far its corners are swept forward), t thick at its root."""
    bm = bmesh.new()
    rings = []
    for i, (y, hw, z, sweep) in enumerate(secs):
        k = t * (1 - 0.35 * i / (len(secs) - 1))
        rings.append([bm.verts.new(p) for p in ((-hw, y + sweep, z), (-hw * 0.55, y, z), (hw * 0.55, y, z), (hw, y + sweep, z),
                                                (hw, y + sweep, z - k), (hw * 0.55, y, z - k), (-hw * 0.55, y, z - k), (-hw, y + sweep, z - k))])
    for a, b in zip(rings, rings[1:]):
        for i in range(8):
            bm.faces.new((a[i - 1], a[i], b[i], b[i - 1]))
    for r in (rings[0], rings[-1]):
        bm.faces.new((r[0], r[1], r[6], r[7]))
        bm.faces.new((r[1], r[2], r[5], r[6]))
        bm.faces.new((r[2], r[3], r[4], r[5]))
    return c._obj('ducktail', bm, 'paint', 0.008)


def gt(c):
    """Club coupe: round shoulders, a small upright bubble of a cabin and one thick ducktail curling up out of the boot, on eight-spoke whites."""
    rim(c, True, 0.275, 0.122, 0.085, 'minilite')
    rim(c, False, -0.265, 0.134, 0.1, 'minilite')
    hull(c, 'body', [(0.435, 0.105, 0.12, 0.185, 0.02), (0.38, 0.13, 0.1, 0.225, 0.035), (0.14, 0.165, 0.1, 0.262, 0.035),
                     (-0.2, 0.172, 0.1, 0.275, 0.04), (-0.4, 0.16, 0.12, 0.27, 0.05), (-0.43, 0.145, 0.14, 0.24, 0.04)])
    c.windows(hull(c, 'cabin', [(0.13, 0.118, 0.25, 0.27, 0.01), (0.03, 0.115, 0.25, 0.385, 0.035), (-0.12, 0.115, 0.25, 0.4, 0.035),
                                (-0.225, 0.122, 0.25, 0.285, 0.012)]), z=(0.25, 0.366))
    # the ducktail: the boot itself turned up, its corners swept forward
    ducktail(c, [(-0.25, 0.12, 0.262, 0.0), (-0.36, 0.15, 0.292, 0.012), (-0.45, 0.166, 0.352, 0.045)], 0.05)
    for s in (-1, 1):    # two bulges over the engine
        shift(c.loft('bulge', [(0.14, 0.03, 0.24, 0.276), (0.3, 0.03, 0.22, 0.268), (0.36, 0.022, 0.2, 0.232)], bev=0.01), s * 0.05)
    # the tail: two pairs of round lamps sunk in the paint, a pipe at each end
    for s in (-1, 1):
        for x in (0.052, 0.112):
            disc(c, 'socket', s * x, -0.42, 0.213, 0.034, 0.014, TYRE, 10)
            disc(c, 'tail', s * x, -0.428, 0.213, 0.025, 0.012, LAMP, 10)
        disc(c, 'pipe', s * 0.105, -0.42, 0.14, 0.025, 0.035, LIGHTSLATE, 8)
        disc(c, 'bore', s * 0.105, -0.457, 0.14, 0.016, 0, TYRE, 8)
    c.bumper(-0.415, 0.105, front=False, hw=0.07, h=0.03, cell=LIGHTSLATE)
    for x in (-0.098, 0.098):
        disc(c, 'lamp', x, 0.4, 0.19, 0.036, -0.03, WHITE, 10)
    c.box('grille', (-0.055, 0.42, 0.14), (0.055, 0.442, 0.178), TYRE, 0)
    c.bumper(0.415, 0.1, hw=0.135, h=0.03, d=0.035, cell=LIGHTSLATE)
    with c.prints():
        # one broad stripe left of the middle with a gold pin beside it, and the lip's edge in white over gold
        for z0, z1, cell in ((0.332, 0.35, WHITE), (0.3215, 0.328, AMBER)):
            for x0, y0, x1, y1 in ((-0.163, -0.4045, -0.0913, -0.4495), (-0.0913, -0.4495, 0.0913, -0.4495), (0.0913, -0.4495, 0.163, -0.4045)):
                marking(c, 'lip', [(x0, y0 - 0.003, z0), (x1, y1 - 0.003, z0), (x1, y1 - 0.003, z1), (x0, y0 - 0.003, z1)], cell)
        for x0, x1, cell in ((-0.052, 0.0, WHITE), (0.01, 0.022, AMBER)):
            band(c, x0, x1, [(0.03, 0.387), (-0.12, 0.402)], cell)
            band(c, x0, x1, [(-0.255, 0.265), (-0.36, 0.294), (-0.45, 0.354)], cell)
            band(c, x0, x1, [(0.36, 0.236), (0.15, 0.2625)], cell, 0.002)
        doors(c, 0.17, [(0.05 * math.cos(j * math.pi / 5), 0.185 + 0.05 * math.sin(j * math.pi / 5)) for j in range(10)], WHITE)
        doors(c, 0.172, [(-0.024, 0.202), (0.007, 0.202), (-0.019, 0.153), (0, 0.153), (0.025, 0.204), (0.025, 0.217), (-0.024, 0.217)], TYRE)


def lemans(c):
    """Grand prix needle: a pencil of a body between bare wheels, huge slicks behind, a low wide wing on end plates with daylight under it."""
    rim(c, True, 0.29, 0.098, 0.078, 'moon')
    rim(c, False, -0.24, 0.16, 0.135, 'moon')
    hull(c, 'body', [(0.43, 0.026, 0.1, 0.135, 0.008), (0.26, 0.052, 0.09, 0.19, 0.02), (0.1, 0.08, 0.08, 0.238, 0.03),
                     (-0.12, 0.082, 0.08, 0.238, 0.03), (-0.38, 0.05, 0.11, 0.2, 0.025)])
    c.box('tip', (-0.03, 0.4, 0.095), (0.03, 0.446, 0.14), WHITE, 0.01)
    marking(c, 'cockpit', [(-0.05, -0.035, 0.244), (0.05, -0.035, 0.244), (0.045, 0.1, 0.244), (-0.045, 0.1, 0.244)], TYRE)
    hull(c, 'cover', [(-0.02, 0.05, 0.22, 0.345, 0.03), (-0.14, 0.048, 0.2, 0.335, 0.03), (-0.37, 0.022, 0.17, 0.235, 0.012)])
    marking(c, 'mouth', [(0.032, -0.0175, 0.265), (0.032, -0.0175, 0.318), (-0.032, -0.0175, 0.318), (-0.032, -0.0175, 0.265)], TYRE)
    c.loft('screen', [(0.1, 0.05, 0.235, 0.245), (0.075, 0.056, 0.235, 0.283), (0.06, 0.056, 0.235, 0.283)], WINDOW, 0)
    for s in (-1, 1):
        pod = c.loft('pod', [(0.1, 0.05, 0.085, 0.19), (-0.06, 0.05, 0.085, 0.19), (-0.17, 0.026, 0.085, 0.15)], bev=0.014)
        shift(pod, s * 0.1)
        marking(c, 'podMouth', [(s * 0.1 + x, 0.102, z) for x, z in ((0.036, 0.1), (-0.036, 0.1), (-0.036, 0.175), (0.036, 0.175))], TYRE)
    # the axles in the open
    for s in (-1, 1):
        for y, hub, x0, x1, z0, z1, d in ((0.29, 0.29, 0.04, 0.215, 0.12, 0.098, 0.06), (-0.24, -0.24, 0.05, 0.16, 0.17, 0.16, 0.085)):
            for k in (-1, 1):
                c.strut('arm', (s * x0, y + k * d, z0), (s * x1, hub, z1), 0.022, TYRE).modifiers.clear()
    # the wings
    c.box('wing', (-0.19, -0.44, 0.33), (0.19, -0.345, 0.36), bev=0.01, tilt=-8)
    c.pair(c.box, 'plate', 0.186, 0.21, (0, -0.452, 0.262), (0, -0.33, 0.39), 'paint', 0.006)
    c.box('pylon', (-0.02, -0.41, 0.19), (0.02, -0.365, 0.34), SLATE, 0)
    c.box('wingF', (-0.19, 0.375, 0.07), (0.19, 0.435, 0.094), bev=0.008)
    c.pair(c.box, 'plateF', 0.19, 0.21, (0, 0.36, 0.06), (0, 0.44, 0.125), 'paint', 0)
    # one big rain light
    c.box('lampBox', (-0.04, -0.415, 0.115), (0.04, -0.375, 0.2), TYRE, 0.008)
    c.box('tail', (-0.028, -0.428, 0.127), (0.028, -0.41, 0.189), LAMP, 0)
    with c.prints():
        # a white saddle on the wing, a white spine with a gold tail, bolts on the pods
        wing_stripes(c, -0.3925, 0.345, -8, [(-0.075, 0.15, 0, WHITE)])
        band(c, -0.017, 0.017, [(-0.022, 0.347), (-0.14, 0.337), (-0.25, 0.292)], WHITE)
        band(c, -0.014, 0.014, [(-0.25, 0.292), (-0.36, 0.241)], AMBER)
        band(c, -0.024, 0.024, [(0.4, 0.147), (0.26, 0.192), (0.13, 0.231)], WHITE)
        for x0, x1 in ((-0.19, -0.12), (0.12, 0.19)):
            band(c, x0, x1, [(0.427, 0.0962), (0.383, 0.0962)], WHITE)
        doors(c, 0.1525, [(0.07, 0.17), (-0.01, 0.13), (0.015, 0.128), (-0.05, 0.1), (0.045, 0.142), (0.02, 0.145)], WHITE, mirror=True)


def stock(c):
    """Wedge: one low flat blade from the nose to a cut-off tail as wide as the wheels, a slatted engine deck, gold wheels, one lamp bar across the whole back."""
    rim(c, True, 0.27, 0.122, 0.105, 'cross')
    rim(c, False, -0.26, 0.125, 0.12, 'cross')
    c.loft('body', [(0.445, 0.125, 0.08, 0.108), (0.13, 0.155, 0.08, 0.225), (-0.41, 0.16, 0.09, 0.27)], bev=0.012)
    # the back: a slab over both rear wheels, swept in to the doors
    plan(c, 'haunch', mirrored([(0.13, 0.04), (0.17, -0.06), (0.272, -0.17), (0.272, -0.4), (0.255, -0.43)]), 0.268, 0.292, bev=0.008)
    c.pair(c.box, 'skirt', 0.15, 0.172, (0, -0.14, 0.09), (0, 0.13, 0.215), 'paint', 0.01)
    can = c.loft('cabin', [(0.24, 0.115, 0.17, 0.188), (0.06, 0.112, 0.2, 0.357), (-0.05, 0.112, 0.2, 0.362), (-0.13, 0.12, 0.25, 0.3)], bev=0.012)
    c.windows(can, ('y+', 'x+', 'x-'))
    for s in (-1, 1):    # ears: the intakes behind the doors
        o = c.loft('ear', [(-0.06, 0.03, 0.29, 0.352), (-0.16, 0.03, 0.29, 0.345), (-0.33, 0.022, 0.28, 0.298)], bev=0.008)
        shift(o, s * 0.15)
        marking(c, 'earMouth', [(s * 0.15 + x, -0.0575, z) for x, z in ((0.022, 0.305), (-0.022, 0.305), (-0.022, 0.342), (0.022, 0.342))], TYRE)
    c.loft('engine', [(-0.12, 0.09, 0.28, 0.347), (-0.38, 0.13, 0.28, 0.297)], TYRE, 0)
    for i in range(4):
        y = -0.15 - 0.057 * i
        w = 0.092 + 0.009 * i
        c.box('slat', (-w, y - 0.03, 0.35 - 0.0115 * i), (w, y, 0.366 - 0.0115 * i), 'paint', 0, tilt=8)
    # the tail
    c.box('fascia', (-0.255, -0.436, 0.21), (0.255, -0.405, 0.272), TYRE, 0.008)
    c.box('tail', (-0.24, -0.443, 0.226), (0.24, -0.43, 0.256), LAMP, 0)
    c.box('diffuser', (-0.13, -0.435, 0.09), (0.13, -0.39, 0.165), TYRE, 0.01)
    c.pair(c.box, 'pipe', 0.015, 0.075, (0, -0.45, 0.118), (0, -0.42, 0.158), LIGHTSLATE, 0.006)
    c.box('lip', (-0.15, 0.4, 0.065), (0.15, 0.452, 0.088), TYRE, 0)
    c.pair(c.box, 'popup', 0.05, 0.125, (0, 0.27, 0.15), (0, 0.325, 0.222), 'paint', 0.008)
    c.pair(c.box, 'lamp', 0.058, 0.117, (0, 0.32, 0.168), (0, 0.332, 0.212), WHITE, 0)
    with c.prints():
        # three slashes over each haunch, one long arrow up the nose
        for s in (-1, 1):
            for x, w, cell in ((0.163, 0.024, WHITE), (0.196, 0.016, TYRE), (0.221, 0.01, AMBER)):
                pts = [(s * x, -0.424, 0.2945), (s * (x + w), -0.424, 0.2945), (s * (x + w + 0.03), -0.18 - 2 * max(0, x + w - 0.21), 0.2945), (s * (x + 0.03), -0.18 - 2 * max(0, x - 0.21), 0.2945)]
                marking(c, 'slash', pts[::s], cell)
        nose = lambda y: 0.1105 + (0.445 - y) * (0.117 / 0.315)
        band(c, -0.028, 0.028, [(0.43, nose(0.43)), (0.25, nose(0.25))], WHITE)
        doors(c, 0.174, [(-0.13, 0.12), (0.12, 0.12), (0.12, 0.14), (-0.1, 0.14)], WHITE, mirror=True)


def rock(c, x, y, r, z0, z1, turn, cell):
    """A lump of stone: a lopsided five-sided stump under a smaller top."""
    bm = bmesh.new()
    rings = []
    for z, k in ((z0, 0.9), (z0 + (z1 - z0) * 0.6, 1.0), (z1, 0.55)):
        rings.append([bm.verts.new((x + r * k * q * math.cos(math.radians(turn + 72 * i)), y + r * k * q * math.sin(math.radians(turn + 72 * i)), z - (0.015 if k < 0.6 and i < 2 else 0)))
                      for i, q in enumerate((1.0, 1.12, 0.92, 1.1, 0.95))])
    for a, b in zip(rings, rings[1:]):
        for i in range(5):
            bm.faces.new((a[i - 1], a[i], b[i], b[i - 1]))
    bm.faces.new(rings[-1])
    bm.faces.new(rings[0])
    return c._obj('rock', bm, cell, 0)


def bucket(c, secs, floor):
    """An open flared bed: sections (y, half width at the floor, at the rim, floor z, rim z), dark inside."""
    bm = bmesh.new()
    rings = []
    for y, w0, w1, z0, z1 in secs:
        t = 0.022
        rings.append([bm.verts.new((x, y, z)) for x, z in ((-w0, z0), (w0, z0), (w1, z1), (w1 - t, z1), (w0 - t, floor), (t - w0, floor), (t - w1, z1), (-w1, z1))])
    for a, b in zip(rings, rings[1:]):
        for i in range(8):
            bm.faces.new((a[i - 1], a[i], b[i], b[i - 1]))
    for r in (rings[0], rings[-1]):
        bm.faces.new(r)
    o = c._obj('bucket', bm, 'paint', 0)
    c._set_uv(o, TYRE, [k * 8 + i for k in range(len(secs) - 1) for i in (4, 5, 6)])
    return o


def jeep(c):
    """Quarry truck: a great flared bucket of rocks tipped up at the back, its lip out over a small square cab, lugged tyres to the cab's waist."""
    rim(c, True, 0.265, 0.152, 0.12, 'digger')
    rim(c, False, -0.24, 0.16, 0.13, 'digger')
    c.box('frame', (-0.1, -0.38, 0.13), (0.1, 0.36, 0.22), SLATE, 0.01)
    c.box('nose', (-0.13, 0.2, 0.17), (0.13, 0.425, 0.3), bev=0.022)
    c.windows(c.box('cab', (-0.132, 0.07, 0.29), (0.132, 0.215, 0.4), bev=0.012))
    for s in (-1, 1):
        for x, y in ((0.1335, 0.2165), (0.1335, 0.07)):
            c.box('post', (s * x - 0.012, y - 0.012, 0.29), (s * x + 0.012, y + 0.012, 0.41), 'paint', 0)
    c.box('door', (-0.138, 0.045, 0.19), (0.138, 0.225, 0.3), bev=0.012)
    bucket(c, [(-0.44, 0.13, 0.185, 0.27, 0.374), (-0.3, 0.12, 0.185, 0.215, 0.376), (0.005, 0.115, 0.15, 0.225, 0.392)], 0.29)
    c.box('head', (-0.15, -0.012, 0.25), (0.15, 0.012, 0.408), bev=0.006)
    # the tailgate, one flat panel
    gate = [(-0.126, 0.25), (0.126, 0.25), (0.186, 0.352), (0.186, 0.378), (-0.186, 0.378), (-0.186, 0.352)]
    relief(c, 'gate', -0.425, gate, 0.02, 'paint')
    c.box('lip', (-0.15, 0.03, 0.408), (0.15, 0.25, 0.432), bev=0.008)
    disc_top(c, 'beacon', 0.1, 0.09, 0.43, 0.026, 0.019, AMBER, 8)
    for x, y, r, h, turn, cell in ((-0.05, -0.12, 0.085, 0.405, 25, SLATE), (0.085, -0.09, 0.052, 0.38, 50, LIGHTSLATE), (0.075, -0.21, 0.06, 0.382, 15, AMBER),
                                   (-0.085, -0.27, 0.05, 0.362, 60, LIGHTSLATE), (0.0, -0.32, 0.062, 0.366, 35, SLATE)):
        rock(c, x, y, r, 0.29, h, turn, cell)
    for y in (-0.36, -0.2):
        for s in (-1, 1):
            c.strut('rib', (s * 0.13, y, 0.24), (s * 0.19, y, 0.365), 0.03, 'paint').modifiers.clear()
    c.box('bar', (-0.17, -0.43, 0.13), (0.17, -0.37, 0.19), TYRE, 0.012)
    c.pair(c.box, 'tail', 0.105, 0.158, (0, -0.442, 0.14), (0, -0.425, 0.18), LAMP, 0)
    c.box('hitch', (-0.035, -0.448, 0.13), (0.035, -0.42, 0.18), AMBER, 0.006)
    c.box('bull', (-0.15, 0.42, 0.13), (0.15, 0.455, 0.19), SLATE, 0.012)
    c.box('grille', (-0.07, 0.42, 0.2), (0.07, 0.432, 0.28), TYRE, 0)
    c.pair(c.box, 'lamp', 0.082, 0.122, (0, 0.415, 0.215), (0, 0.44, 0.265), WHITE, 0)
    with c.prints():
        # hazard stripes along the tailgate's top, a white visor band, a door board
        for i in range(9):
            x = -0.184 + 0.0409 * i
            marking(c, 'hazard', [(x, -0.447, 0.348), (x + 0.0409, -0.447, 0.348), (x + 0.0409, -0.447, 0.3775), (x, -0.447, 0.3775)], AMBER if i % 2 else TYRE)
        band(c, -0.15, 0.15, [(0.24, 0.4345), (0.205, 0.4345)], WHITE)
        doors(c, 0.1405, [(0.065, 0.215), (0.205, 0.215), (0.205, 0.275), (0.065, 0.275)], WHITE, mirror=True)
        doors(c, 0.1425, [(0.075, 0.228), (0.195, 0.228), (0.195, 0.24), (0.075, 0.24)], AMBER, mirror=True)
        doors(c, 0.1425, [(0.075, 0.25), (0.165, 0.25), (0.165, 0.262), (0.075, 0.262)], TYRE, mirror=True)


def streamliner(c):
    """Jet: a round fuselage on small wheels, a swept wing out over the rear pair, one tall fin and a big burning nozzle in a red ring."""
    rim(c, True, 0.27, 0.106, 0.075, 'turbine')
    rim(c, False, -0.25, 0.115, 0.085, 'turbine')
    hull(c, 'body', [(0.4, 0.05, 0.12, 0.2, 0.025), (0.3, 0.098, 0.09, 0.25, 0.05), (0.1, 0.128, 0.09, 0.285, 0.06),
                     (-0.2, 0.128, 0.09, 0.3, 0.06), (-0.37, 0.112, 0.105, 0.295, 0.06)])
    turned(c, 'cone', 0, 0.16, [(0.39, 0.042), (0.415, 0.036), (0.455, 0.012)], [WHITE, WHITE, WHITE], 8)
    hull(c, 'canopy', [(0.24, 0.04, 0.22, 0.268, 0.015), (0.13, 0.075, 0.25, 0.348, 0.03), (-0.01, 0.075, 0.25, 0.362, 0.03), (-0.1, 0.045, 0.25, 0.3, 0.02)], WINDOW)
    plan(c, 'wing', mirrored([(0.1, 0.06), (0.268, -0.28), (0.268, -0.4), (0.1, -0.35)]), 0.252, 0.278)
    blade(c, 'fin', [(-0.09, 0.29, 0.024), (-0.3, 0.446, 0.014), (-0.43, 0.446, 0.014), (-0.385, 0.28, 0.03)])
    for s in (-1, 1):
        o = c.loft('intake', [(0.1, 0.028, 0.14, 0.24), (-0.06, 0.03, 0.14, 0.24), (-0.18, 0.018, 0.15, 0.22)], bev=0.01)
        shift(o, s * 0.145)
        marking(c, 'mouth', [(s * 0.145 + x, 0.1025, z) for x, z in ((0.019, 0.155), (-0.019, 0.155), (-0.019, 0.226), (0.019, 0.226))], TYRE)
    turned(c, 'nozzle', 0, 0.2, [(-0.36, 0.106), (-0.398, 0.106), (-0.398, 0.086), (-0.44, 0.075), (-0.44, 0.056), (-0.4, 0.04)],
           [SLATE, LAMP, LIGHTSLATE, LIGHTSLATE, TYRE, AMBER], 12)
    with c.prints():
        # white wing tips behind a gold line, a white blade to the fin
        for s in (-1, 1):
            for x0, x1, cell in ((0.225, 0.26, WHITE), (0.203, 0.216, AMBER)):
                lead = lambda x: 0.06 - (x - 0.1) * (0.34 / 0.168) - 0.012
                pts = [(s * x0, -0.375, 0.2805), (s * x1, -0.392, 0.2805), (s * x1, lead(x1), 0.2805), (s * x0, lead(x0), 0.2805)]
                marking(c, 'wingTip', pts[::s], cell)
            marking(c, 'finTip', [(s * 0.0195, y, z) for y, z in ((-0.29, 0.442), (-0.428, 0.442), (-0.414, 0.4), (-0.238, 0.4))][::s], WHITE)
        band(c, -0.03, 0.03, [(0.39, 0.207), (0.3, 0.2525), (0.245, 0.262)], WHITE)
        doors(c, 0.178, [(-0.08, 0.19), (0.05, 0.19), (0.08, 0.205), (0.05, 0.22), (-0.08, 0.22)], WHITE, mirror=True)


def arch(c, name, y, x0, x1, z0, z1, t, cell='paint'):
    """A square bar bent into a hoop across the car, its shoulders cut."""
    k = 0.045
    pts = [(x0, z0), (x0, z1 - k), (x0 + k, z1), (x1 - k, z1), (x1, z1 - k), (x1, z0)]
    ins = [(x0 + t, z0), (x0 + t, z1 - k - t * 0.42), (x0 + k + t * 0.42, z1 - t), (x1 - k - t * 0.42, z1 - t), (x1 - t, z1 - k - t * 0.42), (x1 - t, z0)]
    bm = bmesh.new()
    a, b, d, e = [[bm.verts.new((x, yy, z)) for x, z in p] for yy, p in ((y, pts), (y, ins), (y + t, pts), (y + t, ins))]
    for i in range(5):
        bm.faces.new((a[i], a[i + 1], b[i + 1], b[i]))
        bm.faces.new((d[i + 1], d[i], e[i], e[i + 1]))
        bm.faces.new((a[i + 1], a[i], d[i], d[i + 1]))
        bm.faces.new((b[i], b[i + 1], e[i + 1], e[i]))
    return c._obj(name, bm, cell, 0)


BOARD = math.radians(13)     # across the car's own line
BOARD_XY = [(0.0, 0.37), (0.028, 0.31), (0.052, 0.2), (0.06, 0.02), (0.052, -0.17), (0.038, -0.29), (0.0, -0.25), (-0.038, -0.29), (-0.052, -0.17), (-0.06, 0.02),
            (-0.052, 0.2), (-0.028, 0.31)]


def buggy(c):
    """Beach buggy: an open tub with nothing over the seats but two hoops and a surfboard, big paddle tyres, the engine out at the back."""
    rim(c, True, 0.275, 0.112, 0.08, 'beach')
    rim(c, False, -0.225, 0.155, 0.135, 'beach')
    hull(c, 'tub', [(0.43, 0.06, 0.16, 0.215, 0.015), (0.3, 0.115, 0.12, 0.25, 0.04), (0.12, 0.148, 0.1, 0.262, 0.03), (-0.2, 0.142, 0.1, 0.262, 0.03), (-0.26, 0.13, 0.14, 0.285, 0.03)])
    marking(c, 'cockpit', [(-0.112, -0.19, 0.268), (0.112, -0.19, 0.268), (0.112, 0.09, 0.268), (-0.112, 0.09, 0.268)], TYRE)
    # one bench across: two seats stood in the hoop like a pair of eyes
    bench = slab(c, 'bench', [(-0.13, 0.25), (0.02, 0.25), (0.02, 0.292), (-0.065, 0.287), (-0.095, 0.36), (-0.135, 0.36)], 0.1, LEATHER)
    bench.modifiers.clear()
    c._set_uv(bench, LEATHER, pin=0.4)
    c.loft('dash', [(0.07, 0.115, 0.25, 0.3), (0.1, 0.115, 0.25, 0.3), (0.15, 0.115, 0.25, 0.262)], 'paint', 0)
    arch(c, 'hoop', -0.2, -0.138, 0.138, 0.26, 0.412, 0.034)
    arch(c, 'hoopF', 0.09, -0.125, 0.125, 0.25, 0.412, 0.03)
    # the board, slung across the hoops bottom up, its fin in the air
    board = plan(c, 'board', [(x * math.cos(BOARD) - y * math.sin(BOARD), y * math.cos(BOARD) + x * math.sin(BOARD) - 0.05) for x, y in BOARD_XY], 0.41, 0.43)
    fin = slab(c, 'fin', [(-0.25, 0.425), (-0.17, 0.425), (-0.235, 0.449), (-0.255, 0.449)], 0.008, WHITE)
    fin.data.transform(Matrix.Translation((0, -0.05, 0)) @ Matrix.Rotation(BOARD, 4, 'Z'))
    for y in (-0.183, 0.105):
        c.box('strap', (-0.075 - y * 0.23, y - 0.014, 0.4), (0.075 - y * 0.23, y + 0.014, 0.4365), TYRE, 0)
    # the flat four over one long silencer, its outlet to the right
    c.box('engine', (-0.075, -0.4, 0.17), (0.075, -0.25, 0.262), TYRE, 0.012)
    c.pair(c.box, 'head', 0.06, 0.13, (0, -0.4, 0.18), (0, -0.27, 0.245), LIGHTSLATE, 0.012)
    drum(c, 'silencer', -0.41, 0.135, [(-0.105, 0.02), (-0.095, 0.03), (0.075, 0.03), (0.085, 0.02)], LIGHTSLATE, 8)
    tube(c, 'pipe', (0.07, -0.405, 0.14), (0.125, -0.435, 0.15), 0.02)
    c.box('rack', (-0.15, -0.415, 0.262), (0.15, -0.38, 0.292), bev=0.008)
    c.pair(c.box, 'stay', 0.12, 0.15, (0, -0.415, 0.2), (0, -0.24, 0.27), 'paint', 0)
    c.pair(c.box, 'tail', 0.112, 0.148, (0, -0.425, 0.212), (0, -0.41, 0.252), LAMP, 0)
    for x in (-0.075, 0.075):
        disc(c, 'lamp', x, 0.36, 0.245, 0.036, -0.045, WHITE, 8)
    c.bar('bull', (-0.1, 0.42, 0.14), (0.1, 0.452, 0.18), LIGHTSLATE)
    with c.prints():
        # the board's stringer and its two dark nose bands
        for pts, cell in (([(-0.011, -0.245), (0.011, -0.245), (0.011, 0.33), (-0.011, 0.33)], WHITE),
                          ([(-0.05, 0.2), (0.05, 0.2), (0.0445, 0.232), (-0.0445, 0.232)], AMBER), ([(-0.0565, 0.13), (0.0565, 0.13), (0.052, 0.172), (-0.052, 0.172)], WHITE)):
            marking(c, 'stringer', [(x * math.cos(BOARD) - y * math.sin(BOARD), y * math.cos(BOARD) + x * math.sin(BOARD) - 0.05, 0.432 if cell == WHITE else 0.4325) for x, y in pts], cell)
        for i in range(3):
            y = -0.1 + 0.07 * i
            doors(c, 0.1505, [(y, 0.125), (y + 0.034, 0.125), (y + 0.064, 0.225), (y + 0.03, 0.225)], (WHITE, AMBER, WHITE)[i], mirror=True)
        band(c, -0.02, 0.02, [(0.42, 0.219), (0.3, 0.2535), (0.15, 0.2635)], WHITE)


def hotrod(c):
    """Hot rod: a chopped coupe pushed back onto two enormous slicks, a round trunk with a flame on its lid over a gold differential, a long bare engine under a gold scoop, skinny wheels out front."""
    rim(c, True, 0.325, 0.098, 0.055, 'whitewall')
    rim(c, False, -0.225, 0.168, 0.14, 'whitewall')
    hull(c, 'body', [(0.1, 0.115, 0.13, 0.285, 0.03), (0.0, 0.135, 0.12, 0.3, 0.03), (-0.2, 0.135, 0.12, 0.315, 0.04), (-0.36, 0.125, 0.15, 0.3, 0.06), (-0.425, 0.115, 0.17, 0.262, 0.05)])
    cab = hull(c, 'cab', [(0.06, 0.112, 0.28, 0.3, 0.008), (0.03, 0.115, 0.28, 0.39, 0.03), (-0.12, 0.115, 0.28, 0.4, 0.03), (-0.2, 0.112, 0.28, 0.32, 0.02)])
    c.windows(cab, ('y+', 'x+', 'x-'), z=(0.28, 0.372))
    marking(c, 'rearWindow', [(-0.066, -0.1775, 0.352), (-0.054, -0.1435, 0.387), (0.054, -0.1435, 0.387), (0.066, -0.1775, 0.352)][::-1], WINDOW)
    c.box('frame', (-0.075, 0.08, 0.11), (0.075, 0.4, 0.155), SLATE, 0)
    c.box('block', (-0.062, 0.11, 0.14), (0.062, 0.32, 0.25), SLATE, 0)
    c.pair(c.box, 'cover', 0.05, 0.105, (0, 0.13, 0.225), (0, 0.31, 0.285), LIGHTSLATE, 0.012)
    c.paint_faces(c.loft('scoop', [(0.13, 0.066, 0.26, 0.29), (0.28, 0.08, 0.26, 0.335)], AMBER, 0.012), DIRS['y+'], TYRE)
    shell = hull(c, 'shell', [(0.42, 0.075, 0.11, 0.285, 0.035), (0.37, 0.08, 0.11, 0.3, 0.035)])
    c.paint_faces(shell, DIRS['y+'], TYRE)
    c.box('axleF', (-0.24, 0.31, 0.085), (0.24, 0.34, 0.112), LIGHTSLATE, 0)
    for x in (-0.12, 0.12):
        disc(c, 'lamp', x, 0.345, 0.215, 0.036, -0.045, WHITE, 8)
    for s in (-1, 1):    # three pipes a side into one, blown out ahead of the slick
        for y in (0.155, 0.215, 0.275):
            c.strut('header', (s * 0.09, y, 0.235), (s * 0.158, y - 0.05, 0.155), 0.03, LIGHTSLATE).modifiers.clear()
        tube(c, 'lake', (s * 0.158, 0.25, 0.145), (s * 0.185, -0.035, 0.145), 0.032)
        for y in (0.17, 0.23, 0.29):
            c.box('coverRib', (s * 0.078 - 0.02, y - 0.01, 0.28), (s * 0.078 + 0.02, y + 0.01, 0.296), SLATE, 0)
        c.box('lampBack', (s * 0.088 - 0.021, -0.438, 0.166), (s * 0.088 + 0.021, -0.41, 0.242), LIGHTSLATE, 0.006)
        c.box('tail', (s * 0.088 - 0.012, -0.446, 0.176), (s * 0.088 + 0.012, -0.43, 0.232), LAMP, 0)
    # the axle and its gold differential, in the open under the trunk
    c.box('axleR', (-0.16, -0.25, 0.145), (0.16, -0.2, 0.19), LIGHTSLATE, 0)
    c.box('drop', (-0.03, -0.42, 0.12), (0.03, -0.24, 0.17), SLATE, 0)
    disc(c, 'diff', 0, -0.4, 0.135, 0.05, 0.03, AMBER, 8)
    disc(c, 'diffNut', 0, -0.432, 0.135, 0.02, 0.01, LIGHTSLATE, 6)
    with c.prints():
        # one gold-edged stripe over the roof
        band(c, -0.055, 0.055, [(0.035, 0.392), (-0.12, 0.402)], WHITE)
        for x in (-0.072, 0.063):
            band(c, x, x + 0.009, [(0.035, 0.392), (-0.12, 0.402)], AMBER)
        # and a flame lying on the lid, square to the chase camera, on a dark ground so that it shows on every paint
        lie = Matrix.Translation((0, -0.366, 0.3065)) @ Matrix.Rotation(math.atan2(0.015, 0.16) - math.pi / 2, 4, 'X')
        for (outline, cell), y in zip(EMBLEM, (0.0, -0.0015, -0.003)):
            o = relief(c, 'flame', y, [(x * 0.56, z * 0.8 - 0.004) for x, z in outline], 0, cell)
            o.data.transform(lie)
            c._set_uv(o, cell)


def rally(c):
    """Expedition van: a tall square box with a flat back and hardly a nose, a loaded roof rack, a ladder up one side of the tail and the spare on the other."""
    rim(c, True, 0.25, 0.138, 0.105, 'steel')
    rim(c, False, -0.25, 0.138, 0.11, 'steel')
    hull(c, 'body', [(0.43, 0.135, 0.13, 0.225, 0.03), (0.36, 0.145, 0.12, 0.262, 0.03), (0.24, 0.152, 0.12, 0.27, 0.02), (-0.415, 0.155, 0.12, 0.27, 0.0)])
    box = hull(c, 'cabin', [(0.275, 0.138, 0.25, 0.27, 0.01), (0.19, 0.138, 0.25, 0.385, 0.03), (-0.395, 0.14, 0.25, 0.392, 0.03), (-0.415, 0.14, 0.25, 0.375, 0.03)])
    c.windows(box, ('y+',))
    for s in (-1, 1):    # side windows, one body pillar between each
        for y0, y1 in ((0.08, 0.2), (-0.12, 0.045), (-0.33, -0.155)):
            yz = [(y0, 0.285), (y1 if y1 < 0.1 else y1 + 0.02, 0.285), (y1 if y1 < 0.1 else y1 - 0.025, 0.352), (y0, 0.352)]
            marking(c, 'window', [(s * 0.145, y, z) for y, z in yz[::s]], WINDOW)
    # the rack
    c.pair(c.box, 'rail', 0.1, 0.125, (0, -0.37, 0.385), (0, 0.13, 0.418), SLATE, 0)
    c.box('case', (-0.09, -0.35, 0.392), (0.005, -0.12, 0.447), 'paint', 0.012)
    barrel(c, 'duffel', (0.055, -0.34, 0.41), (0.055, -0.08, 0.41), [(0, 0.024, LEATHER), (0.1, 0.037, LEATHER), (0.24, 0.037, TYRE), (0.33, 0.037, LEATHER),
                                                                     (0.67, 0.037, TYRE), (0.76, 0.037, LEATHER), (0.9, 0.037, LEATHER), (1, 0.024, None)])
    c.box('light', (-0.1, 0.14, 0.388), (0.1, 0.17, 0.425), TYRE, 0.006)
    for x in (-0.066, 0, 0.066):
        disc(c, 'roofLamp', x, 0.168, 0.407, 0.021, -0.014, WHITE, 8)
    # the tail
    marking(c, 'rearWindow', [(-0.06, -0.42, 0.29), (0.112, -0.42, 0.29), (0.107, -0.42, 0.345), (-0.06, -0.42, 0.345)], WINDOW)
    c.pair(c.box, 'tail', 0.12, 0.15, (0, -0.43, 0.175), (0, -0.41, 0.255), LAMP, 0)
    c.spare('spare', (0.048, -0.43, 0.215), 0.078, 0.04)
    for x in (-0.112, -0.076):
        c.box('ladder', (x - 0.009, -0.44, 0.15), (x + 0.009, -0.415, 0.4), LIGHTSLATE, 0)
    for z in (0.19, 0.25, 0.31, 0.365):
        c.box('rung', (-0.105, -0.437, z), (-0.083, -0.42, z + 0.016), LIGHTSLATE, 0)
    c.bumper(-0.41, 0.1, front=False, hw=0.165, h=0.045, d=0.04)
    c.box('plate', (-0.11, 0.41, 0.15), (0.11, 0.44, 0.205), TYRE, 0.006)
    for x in (-0.082, 0.082):
        disc(c, 'lamp', x, 0.43, 0.18, 0.028, -0.02, WHITE, 8)
    c.bumper(0.42, 0.095, hw=0.155, h=0.045, d=0.03)
    with c.prints():
        # a white belt with a gold line under it, all the way round, and a dark bonnet
        doors(c, 0.158, [(-0.405, 0.212), (0.33, 0.212), (0.355, 0.248), (-0.405, 0.248)], WHITE, mirror=True)
        doors(c, 0.158, [(-0.405, 0.186), (0.312, 0.186), (0.322, 0.2), (-0.405, 0.2)], AMBER, mirror=True)
        band(c, -0.09, 0.09, [(0.41, 0.236), (0.36, 0.264), (0.3, 0.2685)], TYRE)
        band(c, -0.1, 0.1, [(0.13, 0.3885), (0.03, 0.389)], WHITE)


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


# ============================================================== true to scale
#
# The same characters on the proportions of real cars: low, wheels a fifth of
# the length, the body out over them on cut arches. The price is the
# visibility rule above: a covered front wheel no longer shows its steering
# from behind (Rumble's and Blaze's stay in the open).

def well(ya, za, r, sill):
    """An arch's outline (y, z) from nose to tail: straight down to the sill from the axle's height."""
    over = [math.radians(8 + 164 * i / 6) for i in range(7)]
    return [(ya + r + 0.002, sill)] + [(ya + r * math.cos(a), za + r * math.sin(a)) for a in over] + [(ya - r - 0.002, sill)]


def coach(c, secs, arches, sill, cell='paint'):
    """A car body from nose to tail: sections (y, half width, belt z, half width of the top, top z), the
    wheel arches (y, z, r) cut out of its flanks, dark underneath."""
    secs = sorted(secs)
    def at(y):
        for a, b in zip(secs, secs[1:]):
            if y <= b[0]:
                t = (y - a[0]) / (b[0] - a[0])
                return [p + (q - p) * t for p, q in zip(a, b)]
        return list(secs[-1])
    floor = {s[0]: sill for s in secs}
    for ya, za, r in arches:
        for y in [y for y in floor if abs(y - ya) < r + 0.002]:
            del floor[y]
        floor.update(well(ya, za, r, sill))
    bm = bmesh.new()
    rings = []
    for y in sorted(floor):
        _, hw, zb, ht, zt = at(y)
        z0 = floor[y]
        zb = max(zb, z0 + 0.008)
        half = [(hw - 0.005, z0), (hw, zb), (hw - (hw - ht) * 0.4, zt - (zt - zb) * 0.28), (ht, zt)]
        rings.append([bm.verts.new((x, y, z)) for x, z in half + [(-x, z) for x, z in reversed(half)]])
    for a, b in zip(rings, rings[1:]):
        for i in range(8):
            bm.faces.new((a[i - 1], a[i], b[i], b[i - 1]))
    bm.faces.new(rings[0])
    bm.faces.new(rings[-1])
    o = c._obj('body', bm, cell, 0)
    c._set_uv(o, TYRE, {p.index for p in o.data.polygons if p.normal.z < -0.3})
    return o


def flares(c, arches, x, out, t, sill, cell='paint'):
    """A lip standing out round each arch."""
    for ya, za, r in arches:
        for s in (-1, 1):
            bm = bmesh.new()
            rows = [[bm.verts.new((s * px, y, z)) for px, (y, z) in zip((x - 0.02, x + out, x + out, x - 0.004), at)]
                    for at in zip(*(well(ya, za, rr, sill) for rr in (r, r, r + t * 0.6, r + t)))]
            for p, q in zip(rows, rows[1:]):
                for i in range(1, 4):
                    bm.faces.new((p[i - 1], p[i], q[i], q[i - 1]))
            for row in (rows[0], rows[-1]):
                bm.faces.new(row)
            c._obj('flare', bm, cell, 0)


def cab(c, base, roof, z0, z1, cell='paint', bev=0.012):
    """A cabin narrowing to its roof: base and roof as (y tail, y nose, half width). Returns its faces for `pane`."""
    (y0, y1, hb), (r0, r1, ht) = base, roof
    q = {'front': [(hb, y1, z0), (-hb, y1, z0), (-ht, r1, z1), (ht, r1, z1)],
         'back': [(-hb, y0, z0), (hb, y0, z0), (ht, r0, z1), (-ht, r0, z1)],
         'right': [(hb, y0, z0), (hb, y1, z0), (ht, r1, z1), (ht, r0, z1)],
         'left': [(-hb, y1, z0), (-hb, y0, z0), (-ht, r0, z1), (-ht, r1, z1)],
         'top': [(-ht, r0, z1), (ht, r0, z1), (ht, r1, z1), (-ht, r1, z1)]}
    bm = bmesh.new()
    at = {}
    for face in q.values():
        bm.faces.new([at.setdefault(p, None) or at.__setitem__(p, bm.verts.new(p)) or at[p] for p in face])
    bm.faces.new([at[p] for p in ((-hb, y0, z0), (-hb, y1, z0), (hb, y1, z0), (hb, y0, z0))])
    c._obj('cab', bm, cell, bev)
    return q


def pane(c, quad, u0, u1, v0, v1, cell=WINDOW, up=0.005, lean=0.0):
    """A panel on a face of `cab`: shares of its width and its height, `lean` how far its top edge moves over.
    It stands off the face by more than car_paint.h's layers do, so no skin prints over the glass."""
    a, b, d, e = [Vector(p) for p in quad]
    n = (b - a).cross(e - a).normalized() * up
    put = lambda u, v: (a.lerp(b, u)).lerp(e.lerp(d, u), v) + n
    return marking(c, 'pane', [put(u0, v0), put(u1, v0), put(u1 + lean, v1), put(u0 + lean, v1)], cell)


def sides(c, q, u0, u1, v0=0.12, v1=0.86, cell=WINDOW):
    """The same pane on both flanks, u from the tail."""
    pane(c, q['right'], u0, u1, v0, v1, cell)
    pane(c, q['left'], 1 - u1, 1 - u0, v0, v1, cell)


def under(c, y0, y1, x, z0, z1):
    """What closes the arches on the inside."""
    c.box('under', (-x, y0, z0), (x, y1, z1), TYRE, 0)


SEVEN = [(-0.024, 0.025), (0.007, 0.025), (-0.019, -0.024), (0, -0.024), (0.025, 0.027), (0.025, 0.04), (-0.024, 0.04)]
THREE = [(0, 0), (6, 0), (6, 8), (0, 8), (0, 6), (4, 6), (4, 5), (1, 5), (1, 3), (4, 3), (4, 2), (0, 2)]
FLASH = [(-0.006, 0.244), (0.036, 0.244), (0.005, 0.204), (0.033, 0.204), (-0.03, 0.127), (-0.009, 0.182), (-0.04, 0.182)]


def roundel(c, x, y, z, r):
    doors(c, x, [(y + r * math.cos(j * math.pi / 5), z + r * math.sin(j * math.pi / 5)) for j in range(10)], WHITE)


def star5(r, turn=0.15):
    return [(rr * math.sin(a), rr * math.cos(a)) for rr, a in ((r if i % 2 == 0 else r * 0.48, math.tau * i / 10 + turn) for i in range(10))]


def real_gt(c):
    """Dash as a rally coupe: flared arches, a gold-tipped wing on two posts, round lamps either side of a gold 7."""
    wells = [(0.272, 0.094, 0.107), (-0.262, 0.094, 0.107)]
    for front, y in ((True, 0.272), (False, -0.262)):
        c.wheel(front, y, 0.212, 0.094, 0.082, 'minilite')
    coach(c, [(0.45, 0.185, 0.15, 0.165, 0.18), (0.425, 0.212, 0.165, 0.18, 0.212), (0.3, 0.226, 0.205, 0.188, 0.236),
              (0.1, 0.23, 0.215, 0.195, 0.256), (-0.2, 0.232, 0.222, 0.2, 0.266), (-0.4, 0.228, 0.215, 0.19, 0.266),
              (-0.442, 0.208, 0.2, 0.175, 0.25)], wells, 0.06)
    flares(c, wells, 0.231, 0.024, 0.026, 0.06)
    under(c, -0.4, 0.4, 0.165, 0.05, 0.19)
    q = cab(c, (-0.31, 0.13, 0.185), (-0.165, 0.0, 0.142), 0.25, 0.358)
    pane(c, q['front'], 0.06, 0.94, 0.1, 0.9)
    pane(c, q['back'], 0.08, 0.92, 0.12, 0.88)
    c._set_uv(pane(c, q['back'], 0.2, 0.34, 0.12, 0.88, (0, 5), 0.0065, 0.16), (0, 5), pin=1)
    sides(c, q, 0.08, 0.47)
    sides(c, q, 0.52, 0.93)
    c.paint_faces(c.loft('scoop', [(0.17, 0.05, 0.23, 0.258), (0.31, 0.055, 0.22, 0.285)], SLATE, 0.008), DIRS['y+'], TYRE)
    # the wing
    c.pair(c.box, 'post', 0.1, 0.13, (0, -0.425, 0.25), (0, -0.38, 0.35), SLATE, 0)
    c.box('wing', (-0.2, -0.455, 0.338), (0.2, -0.375, 0.365), bev=0.009)
    c.pair(c.box, 'tip', 0.19, 0.226, (0, -0.463, 0.328), (0, -0.367, 0.376), AMBER, 0.009)
    # the tail
    c.box('fascia', (-0.18, -0.452, 0.142), (0.18, -0.425, 0.232), TYRE, 0.01)
    for s in (-1, 1):
        disc(c, 'tail', s * 0.122, -0.451, 0.188, 0.035, 0.013, LAMP, 10)
        disc(c, 'pipe', s * 0.07, -0.44, 0.088, 0.023, 0.03, LIGHTSLATE, 8)
        disc(c, 'bore', s * 0.07, -0.471, 0.088, 0.015, 0, TYRE, 8)
        disc(c, 'lamp', s * 0.145, 0.42, 0.172, 0.031, -0.036, WHITE, 10)
    c.bumper(-0.43, 0.1, front=False, hw=0.205, h=0.03, d=0.03, cell=LIGHTSLATE)
    c.box('grille', (-0.105, 0.43, 0.128), (0.105, 0.456, 0.178), TYRE, 0)
    marking(c, 'grilleBar', [(-0.1, 0.458, 0.161), (0.1, 0.458, 0.161), (0.1, 0.458, 0.146), (-0.1, 0.458, 0.146)], AMBER)
    c.bumper(0.425, 0.07, hw=0.205, h=0.034, d=0.04, cell=LIGHTSLATE)
    with c.prints():
        relief(c, 'seven', -0.4535, [(x * 1.05, 0.18 + z * 1.05) for x, z in SEVEN], 0, AMBER)
        for u0, u1 in ((0.62, 0.78), (0.84, 0.9)):
            pane(c, q['top'], u0, u1, 0, 1, WHITE)
        # lying on the boot, below the wing as the race camera sees it
        lie = lambda pts, z: [(x, -0.392 + v * 1.9, z) for x, v in pts]
        marking(c, 'board', lie([(-0.066, -0.03), (0.066, -0.03), (0.066, 0.033), (-0.066, 0.033)], 0.2685), TYRE)
        marking(c, 'seven', lie([(x * 1.35, (z - 0.008) * 0.72) for x, z in SEVEN], 0.27), AMBER)
        for x0, x1 in ((0.034, 0.08), (0.097, 0.114)):
            band(c, x0, x1, [(-0.379, 0.367), (-0.451, 0.367)], WHITE)
            marking(c, 'band', [(x0, -0.457, 0.342), (x1, -0.457, 0.342), (x1, -0.457, 0.361), (x0, -0.457, 0.361)], WHITE)
        doors(c, 0.234, [(-0.145, 0.108), (0.155, 0.108), (0.155, 0.126), (-0.145, 0.126)], AMBER)
        roundel(c, 0.2355, 0, 0.158, 0.05)
        doors(c, 0.237, [(x, 0.152 + z) for x, z in SEVEN], TYRE)


def real_lemans(c):
    """Bolt as an endurance racer: a flat nose under two tall fenders, a bubble in the middle, lightning down the flanks, a wing on raked posts."""
    wells = [(0.27, 0.09, 0.101), (-0.262, 0.098, 0.109)]
    c.wheel(True, 0.27, 0.207, 0.09, 0.078, 'moon')
    c.wheel(False, -0.262, 0.2, 0.098, 0.092, 'moon')
    coach(c, [(0.46, 0.19, 0.07, 0.17, 0.09), (0.42, 0.226, 0.1, 0.19, 0.135), (0.33, 0.234, 0.17, 0.2, 0.19), (0.2, 0.238, 0.19, 0.2, 0.212),
              (0.05, 0.236, 0.15, 0.2, 0.19), (-0.12, 0.238, 0.18, 0.2, 0.21), (-0.3, 0.24, 0.205, 0.2, 0.232), (-0.45, 0.226, 0.2, 0.19, 0.22)], wells, 0.045)
    under(c, -0.42, 0.33, 0.15, 0.04, 0.16)
    for s in (-1, 1):   # the fenders stand up over a hollow bonnet
        shift(c.loft('fender', [(0.405, 0.038, 0.1, 0.165), (0.3, 0.046, 0.15, 0.238), (0.2, 0.046, 0.15, 0.238), (0.06, 0.034, 0.15, 0.195)], bev=0.014), s * 0.178)
    q = cab(c, (-0.16, 0.19, 0.135), (-0.075, 0.04, 0.09), 0.19, 0.322, bev=0.016)
    pane(c, q['front'], 0.05, 0.95, 0.12, 0.92)
    sides(c, q, 0.18, 0.9)
    c.loft('spine', [(-0.06, 0.07, 0.2, 0.312), (-0.19, 0.06, 0.2, 0.285), (-0.35, 0.03, 0.2, 0.236)], bev=0.012)
    c.box('intake', (-0.046, -0.17, 0.26), (0.046, -0.06, 0.35), SLATE, 0.012)
    c.box('wing', (-0.215, -0.47, 0.31), (0.215, -0.392, 0.336), bev=0.009, tilt=-9)
    c.pair(c.box, 'fin', 0.208, 0.23, (0, -0.48, 0.285), (0, -0.38, 0.358), TYRE, 0, tilt=-9)
    for sx in (-0.13, 0.13):
        c.strut('strut', (sx, -0.33, 0.215), (sx, -0.43, 0.318), 0.03)
    c.box('fascia', (-0.205, -0.462, 0.115), (0.205, -0.435, 0.192), TYRE, 0.008)
    c.pair(c.box, 'tail', 0.075, 0.18, (0, -0.471, 0.137), (0, -0.458, 0.17), LAMP, 0)
    for s in (-1, 1):
        disc(c, 'pipe', s * 0.1, -0.44, 0.085, 0.022, 0.03, LIGHTSLATE, 6)
        disc(c, 'bore', s * 0.1, -0.471, 0.085, 0.014, 0, TYRE, 6)
        for x in (0.158, 0.197):
            c.box('lamp', (s * x - 0.013, 0.385, 0.118), (s * x + 0.013, 0.424, 0.15), WHITE, 0)
    c.box('splitter', (-0.215, 0.4, 0.045), (0.215, 0.476, 0.066), SLATE, 0.006)
    with c.prints():
        doors(c, 0.2415, [(-0.145, 0.105), (-0.05, 0.105), (-0.085, 0.066), (0.14, 0.12), (0.0, 0.12), (0.03, 0.15), (-0.145, 0.15)], AMBER, mirror=True)
        doors(c, 0.2415, [(-0.145, 0.066), (-0.085, 0.066), (-0.05, 0.105), (-0.145, 0.105)], WHITE, mirror=True)
        relief(c, 'bolt', -0.464, [(x * 1.05, 0.155 + (z - 0.1855) * 1.05) for x, z in FLASH], 0.012, WHITE)
        wing_stripes(c, -0.431, 0.323, -9, [(-0.075, 0.055, 0.85, WHITE), (-0.02, 0.09, 0.85, AMBER)])
        marking(c, 'bolt', [(x * 1.7, -0.398 + (z - 0.1855) * 0.85, 0.2345 - (z - 0.1855) * 0.06) for x, z in reversed(FLASH)], WHITE)
        marking(c, 'bolt', [(-x * 1.25, 0.31 - (z - 0.1855) * 1.25, 0.196 + (z - 0.1855) * 0.32) for x, z in reversed(FLASH)], WHITE)


def real_stock(c):
    """Carve as a muscle fastback: a long bonnet under twin white stripes, louvres down the back window, three upright lamps a side, 33 on the doors."""
    wells = [(0.272, 0.096, 0.108), (-0.255, 0.096, 0.108)]
    for front, y in ((True, 0.272), (False, -0.255)):
        c.wheel(front, y, 0.2, 0.096, 0.08, 'mag')
    coach(c, [(0.452, 0.205, 0.17, 0.19, 0.218), (0.43, 0.222, 0.182, 0.196, 0.234), (0.1, 0.23, 0.213, 0.2, 0.256), (-0.2, 0.236, 0.22, 0.206, 0.268),
              (-0.42, 0.23, 0.215, 0.2, 0.272), (-0.45, 0.218, 0.2, 0.19, 0.258)], wells, 0.065)
    under(c, -0.4, 0.41, 0.158, 0.05, 0.19)
    q = cab(c, (-0.41, 0.09, 0.182), (-0.155, -0.015, 0.142), 0.255, 0.358)
    pane(c, q['front'], 0.05, 0.95, 0.1, 0.9)
    sides(c, q, 0.4, 0.93)
    a, b = Vector((0, -0.41, 0.255)), Vector((0, -0.155, 0.358))
    for t in (0.34, 0.56, 0.78):
        p = a.lerp(b, t)
        c.box('louvre', (-0.115, p.y - 0.019, p.z - 0.01), (0.115, p.y + 0.019, p.z + 0.016), WINDOW, 0)
    c.box('spoiler', (-0.212, -0.465, 0.262), (0.212, -0.415, 0.302), bev=0.01)
    c.box('fascia', (-0.195, -0.462, 0.15), (0.195, -0.435, 0.238), TYRE, 0.008)
    for x in (0.092, 0.126, 0.16):
        c.pair(c.box, 'tail', x - 0.012, x + 0.012, (0, -0.471, 0.164), (0, -0.458, 0.225), LAMP, 0)
    relief(c, 'badge', -0.4635, [(x * 1.1, z - 0.02) for x, z in ((-0.047, 0.235), (0, 0.196), (0.047, 0.235), (0.018, 0.235), (0, 0.221), (-0.018, 0.235))], 0, LIGHTSLATE)
    c.bumper(-0.435, 0.1, front=False, hw=0.222, h=0.036, d=0.036, cell=LIGHTSLATE)
    c.bumper(0.44, 0.1, hw=0.215, h=0.036, d=0.03, cell=LIGHTSLATE)
    c.box('grille', (-0.185, 0.435, 0.145), (0.185, 0.458, 0.202), TYRE, 0)
    for s in (-1, 1):
        for x in (0.1, 0.152):
            disc(c, 'lamp', s * x, 0.45, 0.174, 0.024, -0.02, WHITE, 8)
        c.box('sidepipe', (s * 0.228 - 0.014, -0.12, 0.05), (s * 0.228 + 0.014, 0.13, 0.078), LIGHTSLATE, 0.006)
    with c.prints():
        doors(c, 0.2385, [(-0.108, 0.092), (0.088, 0.092), (0.108, 0.196), (-0.088, 0.196)], WHITE)
        for off in (-0.08, -0.006):
            doors(c, 0.24, [(off + 0.0095 * x + 0.002 * z, 0.107 + 0.0095 * z) for x, z in THREE], TYRE)
        for x in (-0.066, 0.02):
            band(c, x, x + 0.046, [(0.43, 0.2375), (0.1, 0.2595)], WHITE)
            band(c, x, x + 0.046, [(-0.02, 0.36), (-0.15, 0.36)], WHITE)
            band(c, x, x + 0.046, [(-0.424, 0.3035), (-0.456, 0.3035)], WHITE)
            marking(c, 'band', [(x, -0.4665, 0.27), (x + 0.046, -0.4665, 0.27), (x + 0.046, -0.4665, 0.294), (x, -0.4665, 0.294)], WHITE)


def real_jeep(c):
    """Rumble as an open 4x4: a narrow bonnet between flat fenders, an upright screen, a roll cage and a gold star on the spare."""
    for front, y in ((True, 0.262), (False, -0.262)):
        c.wheel(front, y, 0.202, 0.112, 0.088, 'steel')
    under(c, -0.41, 0.4, 0.12, 0.09, 0.2)
    c.box('tub', (-0.165, -0.42, 0.15), (0.165, 0.09, 0.292), bev=0.012)
    c.box('sill', (-0.2, -0.13, 0.13), (0.2, 0.13, 0.155), TYRE, 0)
    c.loft('hood', [(0.08, 0.15, 0.16, 0.296), (0.415, 0.118, 0.16, 0.278)], bev=0.014)
    for s in (-1, 1):   # flat fenders: a lid over each wheel, its front one turned down
        for path in ([(0.4, 0.2), (0.37, 0.24), (0.15, 0.24), (0.1, 0.16)], [(-0.13, 0.18), (-0.165, 0.24), (-0.35, 0.24), (-0.39, 0.222)]):
            bm = bmesh.new()
            rows = [[bm.verts.new((s * x, y, z + dz)) for x, dz in ((0.11, 0), (0.242, 0), (0.242, 0.018), (0.11, 0.018))] for y, z in path]
            for p, r in zip(rows, rows[1:]):
                for i in range(4):
                    bm.faces.new((p[i - 1], p[i], r[i], r[i - 1]))
            bm.faces.new(rows[0])
            bm.faces.new(rows[-1])
            c._obj('fender', bm, 'paint', 0)
    marking(c, 'cockpit', [(-0.135, -0.39, 0.294), (0.135, -0.39, 0.294), (0.135, 0.06, 0.294), (-0.135, 0.06, 0.294)], TYRE)
    screen = c.box('screen', (-0.152, 0.07, 0.29), (0.152, 0.092, 0.4), SLATE, 0)
    for y, back in ((0.094, False), (0.068, True)):
        pts = [(-0.134, y, 0.305), (0.134, y, 0.305), (0.134, y, 0.387), (-0.134, y, 0.387)]
        marking(c, 'glass', pts if back else pts[::-1], GLASS)
    c.pair(c.box, 'seat', 0.03, 0.115, (0, -0.1, 0.285), (0, -0.03, 0.375), LEATHER, 0.01)
    c.pair(c.box, 'hoop', 0.125, 0.155, (0, -0.2, 0.28), (0, -0.17, 0.425), SLATE, 0)
    c.box('hoopTop', (-0.155, -0.2, 0.4), (0.155, -0.17, 0.43), SLATE, 0)
    for s in (-1, 1):
        c.strut('brace', (s * 0.14, -0.39, 0.29), (s * 0.14, -0.19, 0.412), 0.026).modifiers.clear()
    c.pair(c.box, 'strap', 0.09, 0.12, (0, -0.205, 0.396), (0, -0.165, 0.434), WHITE, 0)
    c.spare('spare', (0, -0.437, 0.26), 0.1, 0.05, exposed=True)
    disc(c, 'cover', 0, -0.452, 0.26, 0.074, 0.013, TYRE, 12)
    c.pair(c.box, 'tail', 0.118, 0.156, (0, -0.436, 0.175), (0, -0.41, 0.24), LAMP, 0)
    c.bumper(0.405, 0.125, hw=0.2, h=0.04, d=0.04)
    c.bumper(-0.41, 0.115, front=False, hw=0.2, h=0.04, d=0.04)
    for s in (-1, 1):
        disc(c, 'lamp', s * 0.082, 0.41, 0.238, 0.029, -0.02, WHITE, 8)
    for x in (-0.034, 0, 0.034):
        marking(c, 'slot', [(x - 0.01, 0.417, 0.262), (x + 0.01, 0.417, 0.262), (x + 0.01, 0.417, 0.18), (x - 0.01, 0.417, 0.18)], TYRE)
    relief(c, 'star', -0.466, [(x, 0.26 + z) for x, z in star5(0.064)], 0.006, AMBER)
    with c.prints():
        doors(c, 0.167, [(x, 0.222 + z) for x, z in reversed(star5(0.056))], AMBER)


def real_streamliner(c):
    """Jet as a finned speedster: a long round body, one seat behind a low screen, a tall fin behind the head and one burning pipe."""
    wells = [(0.268, 0.094, 0.106), (-0.262, 0.094, 0.106)]
    for front, y in ((True, 0.268), (False, -0.262)):
        c.wheel(front, y, 0.196, 0.094, 0.074, 'turbine')
    coach(c, [(0.455, 0.085, 0.13, 0.06, 0.152), (0.42, 0.15, 0.145, 0.105, 0.185), (0.34, 0.205, 0.18, 0.13, 0.222), (0.2, 0.226, 0.205, 0.14, 0.245),
              (0.0, 0.222, 0.2, 0.15, 0.25), (-0.2, 0.23, 0.21, 0.15, 0.262), (-0.36, 0.205, 0.19, 0.12, 0.248), (-0.445, 0.13, 0.15, 0.08, 0.205)], wells, 0.055)
    under(c, -0.4, 0.38, 0.155, 0.045, 0.18)
    marking(c, 'cockpit', [(-0.075, -0.09, 0.2555), (0.075, -0.09, 0.2555), (0.075, 0.075, 0.2515), (-0.075, 0.075, 0.2515)], TYRE)
    c.loft('screen', [(0.12, 0.09, 0.24, 0.25), (0.075, 0.095, 0.24, 0.296), (0.06, 0.095, 0.24, 0.296)], WINDOW, 0)
    c.box('seat', (-0.05, -0.085, 0.25), (0.05, -0.055, 0.3), LEATHER, 0.008)
    c.loft('rest', [(-0.08, 0.055, 0.24, 0.318), (-0.2, 0.046, 0.24, 0.31), (-0.41, 0.024, 0.2, 0.252)], SLATE, 0.014)
    blade(c, 'fin', [(-0.11, 0.3, 0.015), (-0.3, 0.405, 0.012), (-0.44, 0.405, 0.012), (-0.42, 0.22, 0.016), (-0.2, 0.25, 0.016)])
    turned(c, 'nozzle', -0.42, 0.165, [(0.0, 0.07), (-0.04, 0.066), (-0.045, 0.05), (-0.035, 0.034)], [LIGHTSLATE, LAMP, TYRE, AMBER], 10)
    c.box('mouth', (-0.075, 0.44, 0.095), (0.075, 0.46, 0.132), TYRE, 0.008)
    for s in (-1, 1):
        disc(c, 'lamp', s * 0.14, 0.385, 0.175, 0.028, -0.035, WHITE, 8)
        c.box('vent', (s * 0.224 - 0.006, 0.09, 0.14), (s * 0.224 + 0.006, 0.13, 0.19), TYRE, 0)
        c.box('tail', (s * 0.145 - 0.024, -0.436, 0.148), (s * 0.145 + 0.024, -0.395, 0.19), LAMP, 0.004)
    with c.prints():
        for s in (-1, 1):   # the fin's top in white over gold
            for z0, z1, cell in ((0.36, 0.402, WHITE), (0.342, 0.354, AMBER)):
                y = lambda z: -0.11 - (z - 0.3) / 0.105 * 0.19
                pts = [(s * 0.0165, -0.437, z0), (s * 0.0165, y(z0) - 0.012, z0), (s * 0.0165, y(z1) - 0.012, z1), (s * 0.0165, -0.437, z1)]
                marking(c, 'fin', pts[::s], cell)
        band(c, -0.035, 0.035, [(0.42, 0.1865), (0.34, 0.2235), (0.2, 0.2465), (0.13, 0.2485)], WHITE)
        for s in (-1, 1):
            for x, w, cell in ((0.062, 0.032, WHITE), (0.1, 0.012, AMBER)):
                x0, x1 = sorted((s * x, s * (x + w)))
                band(c, x0, x1, [(-0.17, 0.2625), (-0.2, 0.264), (-0.355, 0.2505)], cell)
        roundel(c, 0.2315, 0.0, 0.142, 0.046)
        doors(c, 0.233, [(-0.008, 0.112), (0.01, 0.112), (0.01, 0.172), (-0.006, 0.172), (-0.02, 0.158), (-0.02, 0.146), (-0.008, 0.152)], TYRE)


def real_buggy(c):
    """Skip as a beach buggy: a short tub under four round fenders, two hoops, a surfboard along the top and the engine hung out at the back."""
    c.wheel(True, 0.27, 0.205, 0.096, 0.076, 'beach')
    c.wheel(False, -0.24, 0.198, 0.112, 0.104, 'beach')
    under(c, -0.33, 0.36, 0.12, 0.06, 0.16)
    hull(c, 'tub', [(0.44, 0.09, 0.12, 0.18, 0.03), (0.36, 0.13, 0.1, 0.235, 0.04), (0.12, 0.165, 0.08, 0.255, 0.03), (-0.2, 0.17, 0.08, 0.27, 0.03), (-0.33, 0.15, 0.13, 0.27, 0.04)], bev=0)
    for s in (-1, 1):
        for ya, za, r, x0, x1 in ((0.27, 0.096, 0.108, 0.1, 0.24), (-0.24, 0.112, 0.124, 0.1, 0.246)):
            bm = bmesh.new()
            rows = []
            for i in range(7):
                a = math.radians(8 + 27.4 * i)
                y, z = math.cos(a), math.sin(a)
                rows.append([bm.verts.new((s * x, ya + rr * y, za + rr * z)) for x, rr in ((x0, r), (x1, r), (x1, r + 0.012), (x1 - 0.03, r + 0.034), (x0, r + 0.04))])
            for p, q in zip(rows, rows[1:]):
                for i in range(1, 5):
                    bm.faces.new((p[i - 1], p[i], q[i], q[i - 1]))
            bm.faces.new(rows[0])
            bm.faces.new(rows[-1])
            c._obj('fender', bm, 'paint', 0)
        disc(c, 'lamp', s * 0.092, 0.375, 0.235, 0.034, -0.03, WHITE, 8)
        c.box('stalk', (s * 0.092 - 0.012, 0.33, 0.2), (s * 0.092 + 0.012, 0.37, 0.235), LIGHTSLATE, 0)
        c.box('tail', (s * 0.172 - 0.026, -0.392, 0.2), (s * 0.172 + 0.026, -0.36, 0.236), LAMP, 0.004)
        tube(c, 'pipe', (s * 0.05, -0.36, 0.15), (s * 0.085, -0.45, 0.215), 0.02)
    marking(c, 'cockpit', [(-0.13, -0.19, 0.2715), (0.13, -0.19, 0.2715), (0.13, 0.085, 0.2595), (-0.13, 0.085, 0.2595)], TYRE)
    c.box('bench', (-0.12, -0.13, 0.25), (0.12, -0.085, 0.345), LEATHER, 0.012)
    arch(c, 'screen', 0.1, -0.15, 0.15, 0.25, 0.4, 0.022, LIGHTSLATE)
    arch(c, 'hoop', -0.19, -0.155, 0.155, 0.26, 0.4, 0.028)
    c.box('engine', (-0.075, -0.41, 0.12), (0.075, -0.31, 0.225), SLATE, 0.01)
    disc(c, 'fan', 0, -0.405, 0.19, 0.04, 0.02, LIGHTSLATE, 8)
    c.box('bumperF', (-0.12, 0.43, 0.09), (0.12, 0.455, 0.115), LIGHTSLATE, 0.006)
    m = Matrix.Translation((0.03, -0.05, 0.4)) @ Matrix.Rotation(math.radians(7), 4, 'Z')
    for z0, z1, k, cell in ((0.0, 0.02, 1, WHITE),):
        o = plan(c, 'board', mirrored([(0.006 * k, 0.36), (0.05, 0.22), (0.062, 0.02), (0.055, -0.2), (0.03, -0.3)]), z0, z1, cell, 0.005)
        o.data.transform(m)
        c._set_uv(o, cell)
    for y in (-0.176, 0.1):
        x = 0.03 - (y + 0.05) * 0.12
        c.box('strap', (x - 0.064, y - 0.011, 0.39), (x + 0.064, y + 0.011, 0.4235), TYRE, 0)
    with c.prints():
        for x0, x1, cell in ((-0.014, 0.014, AMBER),):
            o = marking(c, 'stringer', [(x0, -0.29, 0.0212), (x1, -0.29, 0.0212), (x1, 0.3, 0.0212), (x0, 0.3, 0.0212)], cell)
            o.data.transform(m)
            c._set_uv(o, cell)
        for k, cell in enumerate((WHITE, AMBER, WHITE)):
            y = -0.05 + 0.05 * k
            doors(c, 0.1715, [(y, 0.105), (y + 0.028, 0.105), (y + 0.048, 0.225), (y + 0.02, 0.225)], cell, mirror=True)


def real_hotrod(c):
    """Blaze as a thirties hot rod: a tall narrow coupe with a chopped roof, wheels out in the open, a chrome V8 behind an upright grille, flames off the cowl."""
    c.wheel(True, 0.315, 0.205, 0.088, 0.062, 'whitewall')
    c.wheel(False, -0.24, 0.19, 0.122, 0.112, 'whitewall')
    c.box('frame', (-0.075, -0.36, 0.085), (0.075, 0.4, 0.125), TYRE, 0)
    hull(c, 'body', [(0.14, 0.105, 0.11, 0.25, 0.03), (0.04, 0.13, 0.1, 0.262, 0.03), (-0.2, 0.135, 0.1, 0.27, 0.035), (-0.36, 0.115, 0.12, 0.25, 0.05), (-0.43, 0.08, 0.14, 0.195, 0.03)], bev=0)
    q = cab(c, (-0.25, 0.075, 0.122), (-0.17, 0.035, 0.105), 0.255, 0.365, bev=0.016)
    pane(c, q['front'], 0.08, 0.92, 0.18, 0.86)
    pane(c, q['back'], 0.24, 0.76, 0.35, 0.8)
    sides(c, q, 0.12, 0.38, 0.22, 0.84)
    sides(c, q, 0.46, 0.92, 0.22, 0.84)
    c.box('block', (-0.055, 0.14, 0.12), (0.055, 0.33, 0.215), SLATE, 0)
    for s in (-1, 1):
        shift(c.box('cover', (-0.028, 0.16, 0.195), (0.028, 0.32, 0.24), LIGHTSLATE, 0.01), s * 0.052)
        for y in (0.175, 0.225, 0.275):
            c.strut('header', (s * 0.07, y, 0.2), (s * 0.125, y - 0.045, 0.125), 0.024, LIGHTSLATE).modifiers.clear()
        tube(c, 'lake', (s * 0.128, 0.245, 0.115), (s * 0.15, -0.07, 0.105), 0.024)
        disc(c, 'lamp', s * 0.115, 0.375, 0.2, 0.033, -0.035, WHITE, 10)
        c.box('tail', (s * 0.088 - 0.012, -0.448, 0.142), (s * 0.088 + 0.012, -0.425, 0.198), LAMP, 0)
    c.box('lampBar', (-0.115, 0.36, 0.19), (0.115, 0.375, 0.205), LIGHTSLATE, 0)
    c.box('carb', (-0.035, 0.185, 0.235), (0.035, 0.295, 0.262), SLATE, 0)
    disc_top(c, 'filter', 0, 0.24, 0.262, 0.05, 0.026, AMBER, 10)
    shell = hull(c, 'shell', [(0.415, 0.062, 0.1, 0.25, 0.03), (0.375, 0.068, 0.1, 0.262, 0.03)], bev=0)
    c.paint_faces(shell, DIRS['y+'], TYRE)
    for x in (-0.03, 0, 0.03):
        marking(c, 'bar', [(x - 0.005, 0.417, 0.228), (x + 0.005, 0.417, 0.228), (x + 0.005, 0.417, 0.112), (x - 0.005, 0.417, 0.112)], LIGHTSLATE)
    c.box('axleF', (-0.2, 0.305, 0.078), (0.2, 0.327, 0.098), LIGHTSLATE, 0)
    c.box('axleR', (-0.16, -0.255, 0.105), (0.16, -0.225, 0.14), SLATE, 0)
    c.box('bumperR', (-0.1, -0.452, 0.118), (0.1, -0.43, 0.142), LIGHTSLATE, 0.006)
    c.box('stay', (-0.02, -0.44, 0.12), (0.02, -0.38, 0.15), SLATE, 0)
    with c.prints():
        for k, x, cell in ((1.0, 0.1375, WHITE), (0.6, 0.139, AMBER)):
            doors(c, x, [(0.085 - 0.8 * (z * k), 0.185 + 0.7 * k * x0) for x0, z in FLAME], cell, mirror=True)
        lie = Matrix.Translation((0, -0.31, 0.2655)) @ Matrix.Rotation(math.radians(-73), 4, 'X')
        for (outline, cell), y in zip(EMBLEM, (0.0, -0.0015, -0.003)):
            o = relief(c, 'flame', y, [(x * 0.72, z * 0.8 - 0.07) for x, z in outline], 0, cell)
            o.data.transform(lie)
            c._set_uv(o, cell)


def real_rally(c):
    """Grit as an expedition wagon: a tall square 4x4 with black arches, a loaded rack, a ladder and the spare on its tail door."""
    wells = [(0.262, 0.106, 0.119), (-0.252, 0.106, 0.119)]
    for front, y in ((True, 0.262), (False, -0.252)):
        c.wheel(front, y, 0.2, 0.106, 0.08, 'steel')
    coach(c, [(0.445, 0.2, 0.19, 0.185, 0.245), (0.42, 0.212, 0.225, 0.19, 0.268), (0.16, 0.216, 0.24, 0.196, 0.28), (-0.4, 0.218, 0.24, 0.2, 0.28), (-0.435, 0.212, 0.23, 0.195, 0.275)], wells, 0.09)
    flares(c, wells, 0.217, 0.022, 0.026, 0.09, TYRE)
    under(c, -0.4, 0.41, 0.16, 0.07, 0.21)
    q = cab(c, (-0.43, 0.165, 0.19), (-0.405, 0.095, 0.168), 0.27, 0.395)
    pane(c, q['front'], 0.05, 0.95, 0.12, 0.88)
    sides(c, q, 0.05, 0.33, 0.14, 0.82)
    sides(c, q, 0.38, 0.63, 0.14, 0.82)
    sides(c, q, 0.68, 0.94, 0.14, 0.82)
    pane(c, q['back'], 0.36, 0.92, 0.16, 0.8)
    c.pair(c.box, 'rail', 0.135, 0.155, (0, -0.38, 0.392), (0, 0.07, 0.416), SLATE, 0)
    c.box('case', (-0.12, -0.34, 0.396), (0.01, -0.13, 0.44), 'paint', 0.01)
    barrel(c, 'duffel', (0.075, -0.33, 0.414), (0.075, -0.08, 0.414), [(0, 0.022, LEATHER), (0.1, 0.034, LEATHER), (0.3, 0.034, TYRE), (0.4, 0.034, LEATHER),
                                                                       (0.65, 0.034, TYRE), (0.75, 0.034, LEATHER), (0.9, 0.034, LEATHER), (1, 0.022, None)])
    c.box('light', (-0.12, 0.062, 0.396), (0.12, 0.09, 0.428), TYRE, 0)
    for x in (-0.08, 0, 0.08):
        disc(c, 'roofLamp', x, 0.088, 0.412, 0.02, -0.012, WHITE, 8)
    c.spare('spare', (0.055, -0.452, 0.212), 0.086, 0.04)
    for x in (-0.15, -0.105):
        c.box('ladder', (x - 0.008, -0.456, 0.15), (x + 0.008, -0.436, 0.395), LIGHTSLATE, 0)
    for z in (0.18, 0.235, 0.29, 0.345):
        c.box('rung', (-0.142, -0.453, z), (-0.113, -0.438, z + 0.014), LIGHTSLATE, 0)
    c.pair(c.box, 'tail', 0.178, 0.204, (0, -0.446, 0.165), (0, -0.425, 0.24), LAMP, 0)
    c.bumper(-0.43, 0.09, front=False, hw=0.215, h=0.042, d=0.04)
    c.bumper(0.435, 0.09, hw=0.215, h=0.046, d=0.035)
    c.box('grille', (-0.12, 0.435, 0.155), (0.12, 0.452, 0.225), TYRE, 0)
    for s in (-1, 1):
        disc(c, 'lamp', s * 0.16, 0.44, 0.19, 0.029, -0.018, WHITE, 8)
    c.strut('snorkel', (0.205, 0.15, 0.24), (0.186, 0.1, 0.42), 0.022, TYRE).modifiers.clear()
    with c.prints():
        doors(c, 0.2205, [(-0.43, 0.235), (0.41, 0.235), (0.41, 0.248), (-0.43, 0.248)], AMBER, mirror=True)
        doors(c, 0.2205, [(-0.122, 0.13), (0.03, 0.13), (0.13, 0.228), (-0.022, 0.228)], WHITE, mirror=True)
        band(c, -0.12, 0.12, [(0.42, 0.2695), (0.17, 0.2815)], TYRE)


# The first four again, as the game had them before the roster was redrawn:
# narrow tubs between big wheels, every wheel in the driver's view.

def first_gt(c, rims=None):
    """GT coupe: long hood with a scoop (the only one on the grid), a fastback glasshouse with a rear window over a short deck, rear wing, twin exhausts, splitter."""
    c.wheel(True, 0.27, 0.21, 0.13, 0.14, rims)
    c.wheel(False, -0.25, 0.21, 0.13, 0.14, rims)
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


def first_lemans(c, rims=None):
    """Group C prototype: low canopy, snorkel, a pitched wing on raked struts and lightning flashes."""
    c.wheel(True, 0.27, 0.21, 0.125, 0.13, rims)
    c.wheel(False, -0.25, 0.21, 0.125, 0.13, rims)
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


def first_stock(c, rims=None):
    """Fastback stocker in muscle dress: twin white stripes the length of the hood and over the roof, louvres down the sail, quad lamps, chrome bumpers, door numbers, side pipes, no scoop."""
    c.wheel(True, 0.26, 0.21, 0.13, 0.14, rims)
    c.wheel(False, -0.26, 0.21, 0.13, 0.14, rims)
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


def first_jeep(c, rims=None, seats=SLATE):
    """Open 4x4: tall tub, flat hood and upright screen, a roll hoop and a spare on the tail."""
    c.wheel(True, 0.27, 0.21, 0.14, 0.15, rims)
    c.wheel(False, -0.25, 0.21, 0.14, 0.15, rims)
    c.box('tub', (-0.16, -0.4, 0.14), (0.16, 0.12, 0.32))
    c.paint_faces(c.box('hood', (-0.14, 0.12, 0.14), (0.14, 0.42, 0.3)), (0, 1, 0), SLATE)
    screen = c.box('screen', (-0.14, 0.084, 0.305), (0.14, 0.11, 0.42), SLATE, 0)
    c.paint_faces(screen, DIRS['y-'], GLASS)
    marking(c, 'windshield', [(-0.126, 0.112, 0.409), (0.126, 0.112, 0.409),
                              (0.126, 0.112, 0.325), (-0.126, 0.112, 0.325)], GLASS)
    c.pair(c.box, 'seat', 0.03, 0.13, (0, -0.1, 0.32), (0, 0.02, 0.4), seats, 0)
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


# The next eight: main's four with rims of their own, and four more on the same
# recipe, judged from the chase camera first. Big wheels at the full width
# frame a narrow tub, its tail carries one bold sign, and something wide or tall
# stands over it.

def next_gt(c):
    """Dash as main has it, on white eight-spoke rims."""
    first_gt(c, 'minilite')


def next_lemans(c):
    """Bolt as main has it, on polished discs with a gold eye."""
    first_lemans(c, 'moon')


def next_stock(c):
    """Carve as main has it, on five-spoke mags."""
    first_stock(c, 'mag')


def next_jeep(c):
    """Rumble as main has it, on gold spokes to match its star, with tan seats."""
    first_jeep(c, 'cross', LEATHER)


def lean(o, s, x, z, k):
    """Stand a part made on the centre line at x on side s, leaning out by k from height z up."""
    for v in o.data.vertices:
        v.co.x += s * (x + (v.co.z - z) * k)


def trough(c, name, y0, y1, hw, z0, z1, wall, floor):
    """An open pickup bed in one piece: its section, a U, run from y0 to y1, dark inside."""
    sec = [(-hw, z0), (hw, z0), (hw, z1), (hw - wall, z1), (hw - wall, floor), (wall - hw, floor), (wall - hw, z1), (-hw, z1)]
    bm = bmesh.new()
    a, b = [[bm.verts.new((x, y, z)) for x, z in sec] for y in (y0, y1)]
    bm.faces.new(a)
    bm.faces.new(b[::-1])
    for i in range(len(sec)):
        bm.faces.new((a[i - 1], a[i], b[i], b[i - 1]))
    o = c._obj(name, bm, 'paint', 0.014)
    c._set_uv(o, TYRE, (6, 7, 8))   # the two inner walls and the floor
    return o


# Blaze's emblem, (across, up): white round amber on a dark backing, so that it shows on every paint.
FLAME = [(-0.035, 0.0), (0.035, 0.0), (0.072, 0.045), (0.074, 0.1), (0.045, 0.07), (0.043, 0.125), (0.01, 0.19),
         (0.0, 0.12), (-0.03, 0.15), (-0.044, 0.09), (-0.066, 0.115), (-0.072, 0.045)]
BACKING = [(-0.042, -0.014), (0.042, -0.014), (0.086, 0.04), (0.087, 0.127), (0.057, 0.112), (0.053, 0.142), (0.007, 0.22),
           (-0.008, 0.162), (-0.041, 0.178), (-0.052, 0.128), (-0.08, 0.14), (-0.086, 0.04)]
EMBLEM = [(BACKING, TYRE), (FLAME, WHITE), ([(x * 0.62, z * 0.62 + 0.012) for x, z in FLAME], AMBER)]


def next_streamliner(c):
    """Jet: a round-nosed tub under a dark bubble, two tall fins leaning out over the rear wheels with a tail lamp down the back of each, and between them one big burning nozzle."""
    c.wheel(True, 0.27, 0.21, 0.125, 0.13, 'turbine')
    c.wheel(False, -0.25, 0.21, 0.13, 0.14, 'turbine')
    c.loft('body', [(0.43, 0.07, 0.12, 0.19), (0.34, 0.13, 0.11, 0.235), (0.2, 0.16, 0.11, 0.265),
                    (-0.26, 0.16, 0.12, 0.28), (-0.4, 0.15, 0.13, 0.27)])
    c.loft('canopy', [(0.17, 0.05, 0.25, 0.275), (0.07, 0.09, 0.25, 0.355), (-0.07, 0.09, 0.25, 0.375),
                      (-0.2, 0.055, 0.25, 0.3)], WINDOW)
    c.loft('spine', [(-0.1, 0.03, 0.26, 0.385), (-0.24, 0.03, 0.26, 0.33), (-0.37, 0.03, 0.26, 0.29)], bev=0.008)
    for s in (-1, 1):
        for name, pts, cell in (('fin', [(-0.08, 0.265, 0.011), (-0.27, 0.395, 0.009), (-0.41, 0.395, 0.009), (-0.375, 0.265, 0.012)], 'paint'),
                                ('finTip', [(-0.255, 0.385, 0.0115), (-0.332, 0.438, 0.0095), (-0.445, 0.438, 0.0095), (-0.425, 0.385, 0.0115)], WHITE),
                                ('tail', [(-0.37, 0.283, 0.015), (-0.39, 0.372, 0.014), (-0.422, 0.372, 0.014), (-0.4, 0.283, 0.015)], LAMP)):
            lean(blade(c, name, pts, cell), s, 0.118, 0.265, 0.62)
        o = c.loft('intake', [(0.04, 0.03, 0.14, 0.235), (-0.1, 0.03, 0.14, 0.235)], SLATE, 0.008)
        shift(o, s * 0.155)
        marking(c, 'mouth', [(s * 0.155 + x, 0.043, z) for x, z in ((0.02, 0.155), (-0.02, 0.155), (-0.02, 0.22), (0.02, 0.22))], TYRE)
    turned(c, 'nozzle', 0, 0.202, [(-0.37, 0.09), (-0.418, 0.09), (-0.418, 0.08), (-0.455, 0.074), (-0.455, 0.062), (-0.415, 0.038)],
           [LIGHTSLATE, LIGHTSLATE, SLATE, LIGHTSLATE, TYRE, AMBER], 12)
    turned(c, 'noseRing', 0, 0.155, [(0.4, 0.052), (0.44, 0.046), (0.44, 0.034)], [LIGHTSLATE, LIGHTSLATE, TYRE], 8)
    for s in (-1, 1):
        o = disc(c, 'lamp', s * 0.105, 0.37, 0.18, 0.026, -0.02, WHITE, 8)
        for v in o.data.vertices:
            v.co.y -= (abs(v.co.x) - 0.105) * 1.6
    with c.prints():
        doors(c, 0.162, [(-0.13, 0.244), (0.13, 0.244), (0.17, 0.254), (0.13, 0.264), (-0.13, 0.264)], WHITE, mirror=True)
        # gold-edged flashes running back over the shoulders to the fins
        for s in (-1, 1):
            for x0, x1, cell in ((0.05, 0.082, WHITE), (0.088, 0.1, AMBER)):
                a, b = sorted((s * x0, s * x1))
                band(c, a, b, [(-0.2, 0.2805), (-0.26, 0.2825), (-0.385, 0.2735)], cell)
        marking(c, 'chevron', [(x, y, 0.267 - (y - 0.2) * 0.21) for x, y in
                               ((0, 0.325), (-0.06, 0.265), (-0.06, 0.215), (0, 0.275), (0.06, 0.215), (0.06, 0.265))], WHITE)


def next_buggy(c):
    """Skip: a dune buggy, a roll cage in its own paint with a white surfboard strapped along the top, a tan bench, and a bare engine in the tail round one gold fan."""
    c.wheel(True, 0.28, 0.215, 0.13, 0.12, 'beach')
    c.wheel(False, -0.24, 0.2, 0.15, 0.16, 'beach')
    c.loft('tub', [(0.43, 0.09, 0.14, 0.19), (0.3, 0.14, 0.13, 0.25), (0.1, 0.16, 0.12, 0.27), (-0.24, 0.16, 0.12, 0.27)])
    marking(c, 'cockpit', [(-0.13, -0.2, 0.275), (0.13, -0.2, 0.275), (0.13, 0.08, 0.275), (-0.13, 0.08, 0.275)], TYRE)
    bench = c.box('bench', (-0.118, -0.165, 0.26), (0.118, -0.115, 0.365), LEATHER, 0.012)
    c._set_uv(bench, LEATHER, pin=0.4)
    c.box('ledge', (-0.13, -0.245, 0.22), (0.13, -0.195, 0.29), 'paint', 0.01)
    c.loft('dash', [(0.055, 0.11, 0.26, 0.325), (0.085, 0.11, 0.26, 0.325), (0.125, 0.11, 0.26, 0.27)], TYRE, 0)
    for s in (-1, 1):
        c.strut(f'cageF{s}', (s * 0.138, 0.14, 0.26), (s * 0.125, 0.04, 0.405), 0.036, 'paint')
        c.strut(f'cageR{s}', (s * 0.125, -0.17, 0.405), (s * 0.14, -0.41, 0.26), 0.036, 'paint')
        c.box('rail', (s * 0.125 - 0.018, -0.18, 0.387), (s * 0.125 + 0.018, 0.05, 0.42), 'paint', 0.006)
    for y in (-0.185, 0.015):
        c.box('cross', (-0.125, y, 0.387), (0.125, y + 0.036, 0.42), 'paint', 0.006)
    # the board, a little across the car
    turn = Matrix.Translation((0.012, -0.07, 0)) @ Matrix.Rotation(math.radians(9), 4, 'Z')
    outline = [(0, 0.33), (0.034, 0.27), (0.058, 0.17), (0.066, 0.02), (0.06, -0.15), (0.044, -0.27), (0, -0.245),
               (-0.044, -0.27), (-0.06, -0.15), (-0.066, 0.02), (-0.058, 0.17), (-0.034, 0.27)]
    plan(c, 'board', outline, 0.418, 0.44, WHITE).data.transform(turn)
    for pts, cell in (([(-0.0105, -0.235), (0.0105, -0.235), (0.0105, 0.3), (-0.0105, 0.3)], AMBER),
                      ([(-0.059, -0.17), (0.059, -0.17), (0.064, -0.09), (-0.064, -0.09)], AMBER)):
        marking(c, 'stringer', [(x, y, 0.4425) for x, y in pts], cell).data.transform(turn)
    for y in (-0.105, 0.105):
        o = c.box('strap', (-0.07, y - 0.011, 0.415), (0.07, y + 0.011, 0.4455), TYRE, 0)
        o.data.transform(turn)
    # the engine
    c.box('engine', (-0.062, -0.39, 0.16), (0.062, -0.26, 0.285), TYRE, 0)
    c.pair(c.box, 'head', 0.05, 0.112, (0, -0.41, 0.16), (0, -0.24, 0.255), LIGHTSLATE, 0.01)
    disc(c, 'fan', 0, -0.38, 0.222, 0.074, 0.045, AMBER, 10)
    disc(c, 'fanMouth', 0, -0.427, 0.222, 0.056, 0, TYRE, 10)
    for i in range(2):
        a = math.pi * (i / 2 + 0.25)
        u, v = (math.cos(a), math.sin(a)), (-math.sin(a), math.cos(a))
        marking(c, 'vane', [(p * 0.057 * u[0] + q * 0.012 * v[0], -0.4285, 0.222 + p * 0.057 * u[1] + q * 0.012 * v[1])
                            for p, q in ((-1, -1), (1, -1), (1, 1), (-1, 1))], AMBER)
    disc(c, 'hub', 0, -0.4295, 0.222, 0.022, 0, LIGHTSLATE, 8)
    # one pipe, to one side: a pair over the fan makes a face
    tube(c, 'stinger', (0.06, -0.29, 0.262), (0.088, -0.4, 0.306), 0.026)
    c.pair(c.box, 'post', 0.112, 0.16, (0, -0.428, 0.14), (0, -0.39, 0.27), 'paint', 0.006)
    c.pair(c.box, 'tail', 0.118, 0.154, (0, -0.44, 0.185), (0, -0.42, 0.25), LAMP, 0)
    c.bar('hang', (-0.165, -0.44, 0.115), (0.165, -0.39, 0.155), LIGHTSLATE)
    for x in (-0.075, 0.075):
        disc(c, 'lamp', x, 0.385, 0.22, 0.034, -0.03, WHITE, 8)
        c.box('lampPost', (x - 0.022, 0.35, 0.18), (x + 0.022, 0.387, 0.234), 'paint', 0)
    c.bar('bull', (-0.12, 0.42, 0.15), (0.12, 0.455, 0.19), LIGHTSLATE)
    with c.prints():
        for y in (-0.07, -0.015, 0.04):
            doors(c, 0.162, [(y, 0.145), (y + 0.03, 0.145), (y + 0.06, 0.245), (y + 0.03, 0.245)], WHITE, mirror=True)


def next_hotrod(c):
    """Blaze: a hot rod pickup on fat whitewalls, a big flame across the tailgate, the V8 standing in the bed under a gold scoop, and a chrome stack either side of the chopped cab."""
    c.wheel(True, 0.29, 0.215, 0.115, 0.12, 'whitewall')
    c.wheel(False, -0.23, 0.2, 0.152, 0.165, 'whitewall')
    # The bed's thick sides swallow the inner faces of the rear tyres, also when the body leans.
    trough(c, 'bed', -0.4, 0.1, 0.15, 0.13, 0.315, 0.04, 0.215)
    c.paint_faces(c.box('firewall', (-0.115, -0.055, 0.2), (0.115, 0.088, 0.314), 'paint', 0), DIRS['y-'], TYRE)
    c.box('gate', (-0.168, -0.435, 0.135), (0.168, -0.397, 0.322), bev=0.014)
    cab = c.loft('cab', [(0.105, 0.132, 0.305, 0.315), (0.055, 0.132, 0.305, 0.418), (-0.06, 0.132, 0.305, 0.418)])
    c.windows(cab, ('y+', 'x+', 'x-'))
    marking(c, 'rearWindow', [(-0.1, -0.0645, 0.325), (0.1, -0.0645, 0.325), (0.09, -0.0645, 0.39), (-0.09, -0.0645, 0.39)], WINDOW)
    # the V8
    c.box('block', (-0.05, -0.33, 0.2), (0.05, -0.12, 0.3), SLATE, 0)
    for s in (-1, 1):
        o = c.box('cover', (-0.026, -0.335, -0.022), (0.026, -0.115, 0.022), LIGHTSLATE, 0.01)
        o.data.transform(Matrix.Translation((s * 0.066, 0, 0.297)) @ Matrix.Rotation(s * math.radians(32), 4, 'Y'))
        tube(c, 'stack', (s * 0.128, -0.095, 0.25), (s * 0.142, -0.125, 0.44), 0.027)
    c.paint_faces(c.loft('scoop', [(-0.32, 0.042, 0.295, 0.335), (-0.14, 0.05, 0.295, 0.385)], AMBER, 0.012), DIRS['y+'], TYRE)
    # the nose
    c.loft('hood', [(0.1, 0.125, 0.14, 0.305), (0.36, 0.095, 0.14, 0.285)])
    shell = c.box('shell', (-0.1, 0.355, 0.125), (0.1, 0.415, 0.3), LIGHTSLATE, 0.014)
    c.paint_faces(shell, DIRS['y+'], TYRE)
    for x in (-0.054, -0.018, 0.018, 0.054):
        marking(c, 'bar', [(x + 0.007, 0.4175, 0.15), (x - 0.007, 0.4175, 0.15), (x - 0.007, 0.4175, 0.275), (x + 0.007, 0.4175, 0.275)], LIGHTSLATE)
    for x in (-0.135, 0.135):
        disc(c, 'lamp', x, 0.365, 0.235, 0.036, -0.045, WHITE, 8)
    c.box('lampBar', (-0.12, 0.33, 0.22), (0.12, 0.355, 0.245), LIGHTSLATE, 0)
    c.bumper(0.415, 0.115, hw=0.13, cell=LIGHTSLATE)
    # the tail
    c.pair(c.box, 'tail', 0.12, 0.15, (0, -0.448, 0.17), (0, -0.43, 0.285), LAMP, 0)
    for (outline, cell), y in zip(EMBLEM, (-0.437, -0.439, -0.441)):
        relief(c, 'flame', y, [(x * 1.12, 0.174 + z * 0.74) for x, z in outline], 0, cell)
    c.bumper(-0.425, 0.11, front=False, hw=0.17, cell=LIGHTSLATE)
    with c.prints():
        for (outline, cell), x in zip(EMBLEM, (0.152, 0.154, 0.156)):
            doors(c, x, [(0.08 - z * 0.7, 0.235 + a * 0.7) for a, z in outline], cell, mirror=True)


def next_rally(c):
    """Grit: an expedition 4x4, tall and square, a loaded rack on its roof, and on its flat tail a snowy peak with the sun behind."""
    c.wheel(True, 0.27, 0.21, 0.14, 0.14, 'steel')
    c.wheel(False, -0.25, 0.21, 0.14, 0.14, 'steel')
    c.loft('body', [(-0.41, 0.16, 0.14, 0.29), (0.2, 0.16, 0.14, 0.29), (0.41, 0.15, 0.14, 0.265)])
    cab = c.loft('cabin', [(0.2, 0.138, 0.28, 0.295), (0.13, 0.138, 0.28, 0.385), (-0.38, 0.138, 0.28, 0.385), (-0.405, 0.138, 0.28, 0.295)])
    c.windows(cab, ('y+',))
    # broad painted pillars either side: from behind they are most of its colour
    marking(c, 'rearWindow', [(-0.092, -0.4115, 0.306), (0.092, -0.4115, 0.306), (0.086, -0.3895, 0.368), (-0.086, -0.3895, 0.368)], WINDOW)
    for s in (-1, 1):
        for y0, y1, y2 in ((0.05, 0.155, 0.115), (-0.15, 0.02, 0.02), (-0.37, -0.18, -0.18)):
            marking(c, 'window', [(s * 0.1405, y, z) for y, z in ((y0, 0.302), (y1, 0.302), (y2, 0.368), (y0, 0.368))[::s]], WINDOW)
    c.box('roof', (-0.148, -0.41, 0.378), (0.148, 0.14, 0.4), 'paint', 0.008)
    # the rack
    for s in (-1, 1):
        c.box('rail', (s * 0.112 - 0.01, -0.3, 0.398), (s * 0.112 + 0.01, 0.07, 0.422), SLATE, 0)
    for y in (-0.3, 0.05):
        c.box('railEnd', (-0.11, y, 0.398), (0.11, y + 0.02, 0.422), SLATE, 0)
    c.box('trunk', (-0.094, -0.27, 0.4), (0.004, -0.06, 0.446), LEATHER, 0.01)
    c.box('trunkStrap', (-0.096, -0.215, 0.4), (0.006, -0.19, 0.4485), TYRE, 0)
    c.box('trunkStrap', (-0.096, -0.14, 0.4), (0.006, -0.115, 0.4485), TYRE, 0)
    for y in (-0.27, -0.165):
        c.box('can', (0.022, y, 0.4), (0.094, y + 0.09, 0.446), AMBER, 0.012)
        marking(c, 'canX', [(0.036, y + 0.038, 0.448), (0.08, y + 0.038, 0.448), (0.08, y + 0.052, 0.448), (0.036, y + 0.052, 0.448)], TYRE)
    c.box('light', (-0.1, 0.1, 0.395), (0.1, 0.135, 0.432), TYRE, 0.006)
    for x in (-0.066, 0, 0.066):
        disc(c, 'roofLamp', x, 0.133, 0.414, 0.018, -0.012, WHITE, 8)
    c.strut('snorkel', (0.156, 0.19, 0.27), (0.156, 0.12, 0.415), 0.026)
    # the tail
    c.box('fascia', (-0.152, -0.42, 0.17), (0.152, -0.4, 0.28), TYRE, 0.009)
    c.pair(c.box, 'tail', 0.108, 0.142, (0, -0.432, 0.185), (0, -0.415, 0.265), LAMP, 0)
    disc(c, 'sun', -0.043, -0.421, 0.247, 0.021, 0.003, AMBER, 10)
    relief(c, 'peak', -0.424, [(-0.09, 0.184), (-0.038, 0.236), (-0.018, 0.216), (0.024, 0.27), (0.09, 0.184)], 0.006, WHITE)
    c.bumper(-0.41, 0.115, front=False, hw=0.18, h=0.045, d=0.045)
    # the nose
    c.box('plate', (-0.12, 0.395, 0.16), (0.12, 0.425, 0.235), TYRE, 0.006)
    for x in (-0.088, 0.088):
        disc(c, 'lamp', x, 0.415, 0.198, 0.031, -0.02, WHITE, 8)
    c.bumper(0.41, 0.11, h=0.045)
    with c.prints():
        doors(c, 0.162, [(-0.11, 0.2), (0.12, 0.2), (0.15, 0.226), (-0.11, 0.226)], WHITE, mirror=True)
        doors(c, 0.162, [(-0.11, 0.176), (0.1, 0.176), (0.112, 0.19), (-0.11, 0.19)], AMBER, mirror=True)
        band(c, -0.08, 0.08, [(0.385, 0.2705), (0.215, 0.291)], TYRE)


# THE ROSTER, in CAR_MODELS order (public/shared/protocol.js): four cars, each
# the extreme of a role, and four that stand between two of them. The paint is
# the car's established colour, so every table keyed on a body tone (the item
# chips, the TV shells' copies) still holds; it is always one of CAR_COLORS,
# and never one the car's own trim wears (ttp/car_paint.h would repaint that too).
# No two share an outline from the chase camera, which is what still tells them
# apart when four of them wear one skin: a ducktail over four round lamps, a
# wing between slicks, a wedge as wide as its wheels, a bucket of rocks, a delta
# round a burning nozzle, a surfboard, a round trunk between fat tyres, a box
# with a ladder and a spare. Their wheels differ too (WHEELS).
#   Dash   balanced                   club coupe                        green
#   Bolt   fastest, lightest          grand prix needle                 red
#   Carve  corner king, heavier       wedge                             blue
#   Rumble heaviest, slow launch      quarry truck                      purple
#   Jet    between Bolt and Dash      jet                               orange
#   Skip   between Dash and Carve     beach buggy                       green
#   Blaze  between Bolt and Rumble    hot rod                           purple
#   Grit   between Carve and Rumble   expedition van                    blue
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
    'tk-hotrod-roadster': (hotrod_roadster, 'purple'),
    'tk-hotrod-coupe': (hotrod_coupe, 'purple'),
    'tk-jeep-engine': (fire_engine, 'purple'),
    'tk-jeep-dumper': (dumper, 'purple'),
    'tk-gt-first': (first_gt, 'green'),
    'tk-lemans-first': (first_lemans, 'red'),
    'tk-stock-first': (first_stock, 'blue'),
    'tk-jeep-first': (first_jeep, 'purple'),
    'tk-gt-next': (next_gt, 'green'),
    'tk-lemans-next': (next_lemans, 'red'),
    'tk-stock-next': (next_stock, 'blue'),
    'tk-jeep-next': (next_jeep, 'purple'),
    'tk-streamliner-next': (next_streamliner, 'orange'),
    'tk-buggy-next': (next_buggy, 'green'),
    'tk-hotrod-next': (next_hotrod, 'purple'),
    'tk-rally-next': (next_rally, 'blue'),
    'tk-gt-real': (real_gt, 'green'),
    'tk-lemans-real': (real_lemans, 'red'),
    'tk-stock-real': (real_stock, 'blue'),
    'tk-jeep-real': (real_jeep, 'purple'),
    'tk-streamliner-real': (real_streamliner, 'orange'),
    'tk-buggy-real': (real_buggy, 'green'),
    'tk-hotrod-real': (real_hotrod, 'purple'),
    'tk-rally-real': (real_rally, 'blue'),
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
