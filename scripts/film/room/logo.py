# The wordmark as one heavy toy: glossy letters set on a navy plate with a flat foot. Outlines from logotrace.py.
import json
from geo import *
HERE_ = __file__.rsplit('/', 1)[0]
DEEP = 13                                    # half the plate's thickness, in units of the wordmark

def shape(name, loops, half, bev, grow, mat, parent, z):
    cu = bpy.data.curves.new(name, 'CURVE'); cu.dimensions = '2D'; cu.fill_mode = 'BOTH'
    cu.bevel_depth = bev; cu.extrude = half - bev; cu.offset = grow - bev; cu.bevel_resolution = 7
    for l in loops:
        s = cu.splines.new('POLY'); s.points.add(len(l) - 1); s.use_cyclic_u = True; s.use_smooth = True
        s.points.foreach_set('co', [v for x, y in l for v in (x, y, 0, 1)])
    cu.materials.append(mat); o = bpy.data.objects.new(name, cu); bpy.context.scene.collection.objects.link(o)
    o.parent = parent; o.location.z = z; return o

def plastic(name, face, side, glow=0.0, light=None):
    """Polished toy plastic: one colour in front and round the edge, a darker one down the sides."""
    n = Nodes(name); z = n.n('SeparateXYZ', {'Vector': n.n('TexCoord').outputs['Normal']}).outputs[2]
    f = n.n('MapRange', {'Value': z, 'From Min': .22, 'From Max': .30}).outputs[0]
    if light:        # the rounded edge glows less than the face, so it keeps its form; the table and the plate get as little of it as before
        cam = n.n('MapRange', {'Value': n.n('LightPath').outputs['Is Camera Ray'], 'To Min': .72 / glow, 'To Max': 1.0}).outputs[0]
        glow = n.math('MULTIPLY', cam, n.n('MapRange', {'Value': z, 'From Min': .45, 'From Max': .98, 'To Min': glow * .35, 'To Max': glow}).outputs[0])
    n.bsdf(Base_Color=n.mix(f, lin(side), lin(face)), Roughness=.17, Coat_Weight=.8, Coat_Roughness=.05, Subsurface_Weight=.06, Subsurface_Scale=.004,
           Emission_Color=n.mix(f, (0, 0, 0, 1), lin(light or face)), Emission_Strength=glow)
    return n.m

def logo(width):
    """-> (root on the table under the middle of its foot, its front toward -Y; the parts)"""
    d = json.load(open(HERE_ + '/cache/logo.json')); root = empty('logo'); k = width / 539.8
    up = empty('logo up', rot=(math.pi / 2, 0, 0), parent=root); up.scale = (k,) * 3; g = d['grow']
    parts = [shape('logo plate', d['plate'], DEEP, 3.6, 0, plastic('logo navy', '#0f2150', '#0a1738'), up, 0)]
    # the white has its own cool light against the warm lamps: white, not cream
    for key, m in (('ink', plastic('logo white', '#f6f9ff', '#1b2f62', 4.6, '#edf3ff')), ('red', plastic('logo red', '#e61a06', '#6a0d05', .06))):
        parts += [shape('logo ' + key, x, 9, 2.8, g, m, up, DEEP + 5) for x in d[key]]
    return root, parts
