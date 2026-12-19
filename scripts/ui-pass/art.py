"""Offline key art for the proposals, using the actual toy kit. No runtime changes.
   blender -b --factory-startup -t 6 -P scripts/ui-pass/art.py -- [--draft] [names ...]
"""
from math import acos, cos, sin, radians, pi
from pathlib import Path
import sys
import bpy
from mathutils import Vector

args = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
draft = '--draft' in args
names = [a for a in args if a != '--draft']
root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(Path(__file__).resolve().parent))
import track_scenes
sys.path.insert(0, str(root / 'scripts'))
import toy_cars
# Only this offline process builds the rounder menu wheels. The exported
# race meshes keep the game's wheel budget, paint and steering rig.
toy_cars.WHEEL_SIDES = 64
kit = root / 'public/assets/toycar'
out = root / 'scratch/ui-pass' / ('draft' if draft else 'art')
out.mkdir(parents=True, exist_ok=True)
cars = ['vehicle-gt', 'vehicle-lemans', 'vehicle-stock', 'vehicle-jeep']
scene = bpy.context.scene
scene.render.engine = 'CYCLES'
scene.cycles.samples = 4 if draft else 32
scene.cycles.use_denoising = True
scene.cycles.max_bounces = 4
scene.cycles.diffuse_bounces = 2
scene.cycles.glossy_bounces = 2
scene.cycles.sample_clamp_indirect = 4.0
scene.render.image_settings.file_format = 'WEBP'
scene.render.image_settings.quality = 97
scene.render.image_settings.color_mode = 'RGBA'
scene.view_settings.view_transform = 'Khronos PBR Neutral'
scene.render.film_transparent = True
scene.render.resolution_percentage = 45 if draft else 100
scene.world = bpy.data.worlds.new("Sky")
scene.world.use_nodes = True
mats = {}

def rgba(code):
    return [((int(code[i:i+2],16) / 255. + .055) / 1.055) ** 2.4 for i in [0,2,4]] + [1.]

def reset(sky='dcecff', strength=.8):
    bpy.ops.object.select_all(action='SELECT')
    bpy.ops.object.delete(use_global=False)
    scene.world.node_tree.nodes['Background'].inputs[0].default_value = rgba(sky)
    scene.world.node_tree.nodes['Background'].inputs[1].default_value = strength
    scene.render.film_transparent = True

def paint(code, shine=.45, lit=0):
    key = (code, shine, lit)
    if key not in mats:
        m = bpy.data.materials.new(str(key))
        m.use_nodes = True
        shader = m.node_tree.nodes.get('Principled BSDF')
        shader.inputs['Base Color'].default_value = rgba(code)
        shader.inputs['Roughness'].default_value = shine
        if lit:
            shader.inputs['Emission Color'].default_value = rgba(code)
            shader.inputs['Emission Strength'].default_value = lit
        mats[key] = m
    return mats[key]

def apply(o, color, bevel=0):
    o.data.materials.append(paint(color) if isinstance(color, str) else color)
    if bevel:
        b = o.modifiers.new('Round corners', 'BEVEL')
        b.width = bevel
        b.segments = 3
        b.harden_normals = True
    return o

def box(pos, size, color, bevel=.01, yaw=0):
    bpy.ops.mesh.primitive_cube_add(size=1, location=pos)
    obj = bpy.context.object
    obj.dimensions = size
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    obj.rotation_euler.z = radians(yaw)
    return apply(obj, color, bevel)

def ball(pos, size, color, detail=2):
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=detail, radius=1, location=pos)
    obj = bpy.context.object
    obj.scale = size
    return apply(obj, color)

def drum(pos, r, h, color, bevel=.01, top=None, sides=64):
    bpy.ops.mesh.primitive_cone_add(vertices=sides, radius1=r, radius2=top if top is not None else r, depth=h, location=pos)
    return apply(bpy.context.object, color, bevel)

def toy(name, x, y, z, width, yaw=0, keep=None, height=None, menu_car=False):
    prev = set(bpy.data.objects)
    if menu_car:
        toy_cars.build(name, live=True)
    else:
        bpy.ops.import_scene.gltf(filepath=str(kit / (name+'.glb')))
    added = set(bpy.data.objects) - prev
    for o in list(added):
        if o.name.startswith(('path_', 'portal_', 'anim_smoke', 'anim_drape+smoke')) or (keep and not keep(o.name)):
            added.remove(o)
            bpy.data.objects.remove(o, do_unlink=True)
    group = bpy.data.objects.new(name + '-stand', None)
    scene.collection.objects.link(group)
    for o in added:
        if not o.parent:
            o.parent = group
        for slot in o.material_slots:
            mat = slot.material
            bsdf = mat.node_tree.nodes.get('Principled BSDF')
            bsdf.inputs['Roughness'].default_value = .35 if name.startswith('vehicle') else .52
            bsdf.inputs['Specular IOR Level'].default_value = .33
    bpy.context.view_layer.update()
    corners = [o.matrix_world @ Vector(v) for o in added if o.type == 'MESH' for v in o.bound_box]
    lo = Vector(map(min, zip(*corners)))
    hi = Vector(map(max, zip(*corners)))
    pivot = Vector(((hi.x+lo.x)*.5, (hi.y+lo.y)*.5, lo.z))
    for obj in group.children:
        obj.location -= pivot
    group.scale = [height / (hi.z - lo.z) if height else width / max(hi.x-lo.x,hi.y-lo.y)]*3
    group.rotation_euler.z = radians(yaw)
    group.location = (x,y,z)
    return group

def camera(pos, target, lens=42, ortho=0, roll=0, focus=None):
    bpy.ops.object.camera_add(location=pos)
    cam = bpy.context.object
    orient = (Vector(target)-Vector(pos)).to_track_quat('-Z','Y')
    cam.rotation_euler = orient.to_euler()
    cam.rotation_euler.rotate_axis('Z', radians(roll))
    cam.data.lens = lens
    cam.data.clip_start = .01
    if ortho:
        cam.data.type = 'ORTHO'
        cam.data.ortho_scale = ortho
    if focus:
        cam.data.dof.use_dof = True
        cam.data.dof.focus_distance = (Vector(focus) - Vector(pos)).dot((Vector(target)-Vector(pos)).normalized())
        cam.data.dof.aperture_fstop = 1.6
    scene.camera = cam

def light(pos, target, size, power, color, sun=False):
    bpy.ops.object.light_add(type='SUN' if sun else 'AREA',location=pos)
    lamp = bpy.context.object
    lamp.rotation_euler = (Vector(target)-Vector(pos)).to_track_quat('-Z','Y').to_euler()
    lamp.data.energy = power
    lamp.data.color = rgba(color)[:3]
    if sun:
        lamp.data.angle = radians(size)
    else:
        lamp.data.shape = 'DISK'
        lamp.data.size = size
    return lamp

def studio():
    light((-3,-4,5),(0,0,0),4,395,'fff5e3')
    light((2,2,4),(0,0,0),3,365,'d2eaff')
    light((4,-3,1.8),(0,0,.3),4,96,'ffeedf')

def render(name, w, h):
    scene.render.resolution_x, scene.render.resolution_y = w,h
    scene.render.filepath = str(out / name)
    bpy.ops.render.render(write_still=True)

def car(i):
    reset('e0eeff',.52)
    studio()
    toy(cars[i],0,0,0,1.8,135)
    camera((0,-5,1.84), (0,0,.42), lens=76)
    render('car'+str(i),920,600)

def grid_car(i, right=False, spin=False):
    # Light the game mesh with a large, soft key and very little specular.
    # The runner-up faces inwards, so photograph the other side of the car.
    reset('f4f9ff',.92)
    light((-3,-4,6),(0,0,.4),5,320,'fffafa')
    light((4,2,5),(0,0,.4),5,260,'e4f2ff')
    body = toy(cars[i],0,0,0,1.8,231 if right else 129,menu_car=True)
    for obj in body.children_recursive:
        for slot in obj.material_slots:
            bsdf = slot.material.node_tree.nodes.get('Principled BSDF')
            bsdf.inputs['Roughness'].default_value = .86
            bsdf.inputs['Specular IOR Level'].default_value = .06
    camera((0,-5,1.64),(0,0,.41),lens=81)
    if not spin:
        render('grid-car'+str(i)+('-right' if right else ''),1380,876)
        return
    # Match the controller's 125:97 turntable and its 24-frame shared clock.
    import subprocess
    samples = scene.cycles.samples
    scene.cycles.samples = min(16, samples)
    # Encode only once, after packing. Six columns keep both dimensions
    # below 4096 pixels at 625 x 485 per frame (see carThumbs.js).
    scene.render.image_settings.file_format = 'PNG'
    files = []
    for frame in range(24):
        body.rotation_euler.z = radians(129+frame*15)
        name = f'{cars[i]}-{frame:02}'
        render(name,625,485)
        files.append(str(out/(name+'.png')))
    scene.cycles.samples = samples
    scene.render.image_settings.file_format = 'WEBP'
    subprocess.run(['magick','montage',*files,'-tile','6x4','-geometry','+0+0',
                    '-background','none','-quality','92',
                    str(out/(cars[i]+'.strip.webp'))],check=True)

def launcher():
    # Keep these low-angle portraits outside public/. Only the composed
    # launcher images ship. The normal icon bake needs no Blender install.
    import subprocess
    target = root / 'scripts/ui-pass/launcher'
    if not draft:
        target.mkdir(exist_ok=True)
    samples = scene.cycles.samples
    scene.cycles.samples = min(12, samples)
    scene.render.image_settings.file_format = 'PNG'
    for i, yaw, distance, elevation, lens, aim in [
            (1, 144, 2.68, .78, 35, .3), (2, 149, 2.6, 1.03, 34, .38)]:
        reset('f4f9ff', .76)
        light((-3,-4,6), (0,0,.4), 4, 410, 'fffbef')
        light((4,2,5), (0,0,.4), 4, 370, 'dcefff')
        light((-1,3,2), (0,0,.25), 3, 140, 'fff9ee')
        body = toy(cars[i], 0, 0, 0, 1.8, yaw, menu_car=True)
        for obj in body.children_recursive:
            for slot in obj.material_slots:
                bsdf = slot.material.node_tree.nodes.get('Principled BSDF')
                bsdf.inputs['Roughness'].default_value = .68
                bsdf.inputs['Specular IOR Level'].default_value = .14
        camera((0,-distance,elevation), (0,0,aim), lens=lens)
        name = 'launcher-' + cars[i]
        render(name, 1280, 1280)
        if not draft:
            subprocess.run(['magick', str(out / (name+'.png')), '-trim', '+repage',
                            '-define', 'webp:lossless=true', str(target / (cars[i]+'.webp'))], check=True)
    scene.cycles.samples = samples
    scene.render.image_settings.file_format = 'WEBP'

# A swept toy track with paired kerbs, edge lights and old tyre marks.
def road(night):
    def curve(y):
        return .72*y - .19*y*y
    def band(x1,x2,y1,y2,z,paint,depth=0,steps=1):
        vertices = []
        faces = []
        for i in range(steps+1):
            y = y1+(y2-y1)*i/steps
            x = curve(y)
            vertices.extend([(x+x1,y,z), (x+x2,y,z)])
            if i:
                j=2*i
                faces.append((j-2,j-1,j+1,j))
        mesh=bpy.data.meshes.new("Track")
        mesh.from_pydata(vertices,[],faces)
        mesh.update()
        obj=bpy.data.objects.new('Strip',mesh)
        scene.collection.objects.link(obj)
        if depth:
            solid=obj.modifiers.new('Rise','SOLIDIFY')
            solid.thickness=depth
        apply(obj,paint,.009 if depth else 0)
    band(-1.32,1.32,-5,13,0,paint('222846' if night else '595a70',.29 if night else .62),.1,128)
    for side in (-1, 1):
        for i in range(-9,27):
            a = 1.23*side
            color = ('7567ff' if side == -1 else '20faee') if night else 'ff3e25'
            mat = paint(color,.4,2 if night else 0) if i%2 else ('26326b' if night else 'fffffa')
            band(a-.095, a+.095, i*.38, (i+1)*.38-.001, .037, mat, .071, 4)
        band(1.088*side-.015,1.088*side+.015,-5,10,.002,paint('77a4ee',.3,.25) if night else 'fdfcf9',0,120)
        if night:
            band(1.337*side-.012,1.337*side+.012,-5,10,.003,paint('47e8ff', .2,3),0,100)
    for offset in [-.65,-.19,.25,.71]:
        band(offset-.037, offset+.037,-5,9,.0007, '1b203e' if night else '4e5066',0,90)
    for row in range(3):
        for i in range(-8,8):
            band(i*.14, (i+1)*.14, 2.95+row*.14, 3.09+row*.14, .003, '262746' if (row+i)%2 else 'ffffff')

def gate(night):
    y=3.12
    x=.72*y-.19*y*y
    for side in [-1,1]:
        box((x+1.47*side,y,.52),(.12,.12,1.24),'273357' if night else 'fb422c')
        for n in range(3):
            box((x+1.47*side,y,.25+.28*n),(.124,.124,.14),paint('3fe7f0',.26,1) if night else 'ffffff')
    box((x,y,1.24),(3.1,.14,.33),'1c203c',.018)
    for row in range(2):
        for col in range(19):
            if (row+col)%2==0:
                box((x+(col-9)*.16,y-.074,1.16+row*.16),(.16,.01,.16),paint('96f5ff',.3,1.7) if night else 'ffffff',.002)
    box((x,y,1.405),(3.05,.135,.05),paint('885bf8',.3,3) if night else 'fd493a')

def poster(night=False, wide=False):
    reset('6094de' if night else 'cce4ff', .34 if night else .81)
    road(night)
    if not wide:
        gate(night)
    if night:
        light((-2,-2.5,2.4),(0,0,.1),2.1,108,'9fc1ff')
        light((1.8,-.25,1.4),(0,-.35,0),1.2,110,'31fdff')
        light((-.4,2,1.9),(0,-.4,0),2,165,'9951ff')
        light((.08,-1.7,.1),(0,0,.3),1.7,12,'ffffff')
        box((0,0,-.11),(90,90,.075),'263056')
        for j in range(10):
            for side in (-1,1):
                n=j+(1 if side==1 else 0)
                ht=.4+((n*17)%11)*.19
                x=side*(2.44+j*.15)
                box((x,1.05+j,ht/2-.07),(.78,.97,ht),'21234a')
                for i in range(int(ht/.24)-1):
                    box((x,1.05+j-.49,.11+.24*i),(.53,.04,.063),paint('376deb' if (i+j)%3 else '6336d9',.23,.98))
        toy('palm-bend',-1.4,2.25,0,1.84,-17)
        toy('palm-tall',2.28,1.8,0,1.76,33)
        for i in range(-10,11):
            h=.65+((i*13)%7)*.23
            box((.84*i,10,h/2),(.75,.95,h),'232447')
            for f in range(int(h/.21)-1):
                box((.84*i,9.52,.12+.21*f),(.6,.05,.058),paint('7757fa' if i%2 else '215cff',.4,1.5))
    else:
        light((-5,-4,7),(0,0,0),7,3.8,'fff3d4',sun=True)
        light((1.6,-1.3,2.9),(0,0,.3),2.8,70,'fff4de')
        box((0,0,-.16),(30,14,.2),'f8c677')
        box((0,8,-.21),(50,20,.16),'50cad3')
        toy('set-lighthouse-dune',-1.62,3.33,-.1,1, -69, lambda s:s=='light' or 'lamp' in s or 'pennant' in s,2.25)
        ball((-1.5,3.45,-.04),(1.2,.9,.28),'98ce5a')
        for x,y,z,w in [(-2.11,1.62,-.09,1.36),(2.24,1.35,-.1,1.62),(2.09,3.8,-.08,1.26),(-2.97,4.55,-.09,1.5),(-3.9,5.25,-.13,1.4)]:
            toy('palm-bend',x,y,z,w,33*x-20)
        for j in range(6):
            ball((j*4-12,9.3,-.29),(3.2,1.9,.86+(j%3)*.51),['78c48c','81c57b','82bd91'][j%3])
    if wide:
        toy(cars[1], -.19,-.46,0,.98,145)
        toy(cars[0], .94,.32,0,.88,149)
        toy(cars[3], -.71,.01,0,.87,153)
        camera((-.91,-2.14,.28),(-.035,.13,.348),lens=27,roll=-3,focus=(-.24,-.58,.12))
        render('boulevard',2400,1350)
        return
    toy(cars[1 if night else 0], -.15 if night else -.04,-.43,0,1,123 if night else 139)
    toy(cars[3 if night else 1], 1.055,.46,0,.89,151)
    toy(cars[0 if night else 2], -.23,1.45,.002,.83,154)
    toy(cars[2 if night else 3], .835,2.23,.002,.86,191)
    if night:
        camera((-.75,-2.12,.52),(.18,.13,.32),lens=36,roll=6,focus=(-.13,-.52,.21))
    else:
        camera((0,-2.33,.817),(.015,.1,.387),lens=32,roll=-7,focus=(0,-.49,.18))
    render('night' if night else 'day',2100,1800)

def island(index):
    reset(strength=.65)
    studio()
    base, rim = [('fbd187','49c6cb'),('edf7ff','82bcf6'),('9fd45c','4b9c68'),
                 ('ee9c57','bc603a'),('ff8152','3771cc')][index]
    drum((0,0,.03),1,.21,rim,.04)
    drum((0,0,.14),.98,.11,base,.04)
    if index == 0:
        ball((.17,.13,.17),(.65,.65,.14), 'a9dc61')
        toy('set-lighthouse-dune',.21,.12,.27,1,-86,
            lambda s:s=='light' or 'lamp' in s or 'pennant' in s, 1.19)
        toy('palm-bend',-.50,-.22,.19,.78,-8)
        toy('palm-tall',.73,-.22,.19,.40,33)
        for i in range(3):
            ball((-.28+.15*i,-.6,.2),(.08,.09,.07),'8f8480',1)
    elif index == 1:
        for x,y,r,h in [(-.42,.09,.48,.8),(.1,.32,.56,1.24),(.48,.16,.47,.8)]:
            drum((x,y,.18+h/2),r,h,'7b95c1',.018,.052,6)
            drum((x,y,.18+h*.798),r*.48+.02,h*.45,'f8fdff',.02,.04,6)
        toy('snowman',-.22,-.51,.19,1,16,height=.63)
        for x,y,h in [(.65,-.25,.78),(-.74,-.39,.52),(.39,-.5,.51)]:
            toy('tree-snow-b',x,y,.17,1,height=h)
    elif index == 2:
        toy('set-windmill',.09,.21,.17,1,-69,height=1.35)
        toy('set-tree-oak',-.52,.03,.19,1,22,height=.78)
        toy('set-tree-cherry',.61,-.18,.19,1,-45,height=.7)
        for x in [-.57,-.25,.07,.39]:
            box((x,-.55,.29),(.055,.058,.24),'f9f3dd')
        box((-.08,-.55,.325),(1.08,.054,.062),'f9f3dd')
    elif index == 3:
        for x,y,r,h in [(-.48,.175,.31,.76),(-.065,.31,.398,1.2),(.256,.25,.24,.63)]:
            for f,t in enumerate([.38,.26,.29,.07]):
                b=[.0,.38,.64,.93][f]
                drum((x,y,.179+h*(b+t/2)),r*(1-b*.56),h*t,
                     ['cb6443','db794a','b95136','ef9b57'][f],.014,r*(1-(b+t)*.56),8)
        for x,y,h in [(.59,-.13,1.02),(-.52,-.35,.55)]:
            toy('set-cactus-saguaro',x,y,.184,1,12,height=h)
        for i in range(4):
            ball((-.17+i*.17,-.46,.21),(.13,.14,(4-i)*.041),'b0522c',1)
    else:
        toy('set-block-fortress',.1,.12,.18,1.4,-67)
        toy('set-stacking-rings',-.47,-.39,.17,.52)
    camera((0,-6,2.44), (0,0,.62), ortho=2.36)
    render('cup'+str(index),680,552)

# Round five. Use the same GLBs as the circuits. The stand and the short
# strip of road are sized for the menu, not a reconstruction of a whole lap.
def cup_bend(index):
    asphalt, kerb, alternate, line = [
        ('505b75','ef4631','fffdfa','ffffff'),
        ('52627f','f03932','447df5','ffffff'),
        ('505b75','20954d','ffffff','ffffff'),
        ('54495f','c34121','fed699','ffda55'),
        ('ff731a','2368d5','2368d5','ffffff'),
    ][index]
    # Intersect two circles to end each band exactly at the platform rim.
    offset = 1.08
    def band(inner, outer, z, colour, count=1, fraction=1, other=None, across=1):
        vertices, faces = [], []
        def point(r, t):
            limit = acos((offset**2 + r*r - .974**2) / (2*offset*r))
            a = (2*t-1) * limit
            return (r*sin(a),offset-r*cos(a),z)
        for i in range(count):
            start = (i+(1-fraction)*.5)/count
            for j in range(9):
                t = start+j*fraction/(count*8)
                for step in range(across+1):
                    vertices.append(point(inner+(outer-inner)*step/across,t))
                    if j and step:
                        k=len(vertices)-1
                        prev=k-across-1
                        faces.append((prev-1,prev,k,k-1))
        mesh = bpy.data.meshes.new('Bend')
        mesh.from_pydata(vertices,[],faces)
        mesh.update()
        obj = bpy.data.objects.new('Bend',mesh)
        scene.collection.objects.link(obj)
        apply(obj,paint(colour,.85))
        if other:
            mesh.materials.append(paint(other,.85))
            for face in mesh.polygons:
                face.material_index = (face.index//(8*across))%2
        if z>.01:
            obj.modifiers.new('Kerb','SOLIDIFY').thickness = z
    # Subdivide across the tarmac so the two ends follow the circular cut.
    band(1.52,1.92,.003,asphalt,6,across=16)
    band(1.704,1.736,.005,line,7,.54)
    for r in (1.52,1.875):
        band(r,r+.045,.035,kerb,13,other=alternate)

def platform(index, track=None):
    reset('f4f9ff',.85)
    light((-3,-4,6),(0,0,.4),4.6,350,'fffafa')
    light((4,2,5),(0,0,.4),5,240,'e4f2ff')
    floor, edge = [('ffda86','29cfce'),('effbff','58a7ff'),('8ed446','31ac64'),
                   ('ffab66','cd5826'),('ffdb84','3478ec')][index]
    drum((0,0,-.106),1,.135,paint(edge,.85),.028)
    drum((0,0,-.041),.987,.082,paint(floor,.85),.012)
    cup_bend(index)

    def prop(name,x,y,h,yaw=0,keep=None,z=0):
        group=toy(name,x,y,z,1,yaw,keep,height=h)
        for obj in group.children_recursive:
            for slot in obj.material_slots:
                shader=slot.material.node_tree.nodes.get('Principled BSDF')
                shader.inputs['Roughness'].default_value=.86
                shader.inputs['Specular IOR Level'].default_value=.06
        return group

    if track:
        for model,x,y,h,yaw,width in track_scenes.TRACKS[track][1]:
            name = model if (kit / (model+'.glb')).exists() else 'set-'+model
            group = prop(name,x,y,h,yaw,lambda obj:track_scenes.include(model,obj))
            bpy.context.view_layer.update()
            corners = [o.matrix_world @ Vector(v) for o in group.children_recursive if o.type=='MESH' for v in o.bound_box]
            span = max(max(p[i] for p in corners)-min(p[i] for p in corners) for i in [0,1])
            group.scale *= min(1, width / span)
            if model == 'avalanche-peaks-east':
                # Compress the mountain into the back of the disc so its
                # snowfield stops behind the depot and its peak clears the roof.
                group.scale.y *= .5
                group.scale.z *= 1.86
    elif index==0:
        # Driftwood's light station without the full road tunnel.
        prop('set-lighthouse-dune',.13,.14,1.2,-79,
             lambda name:name=='light' or 'lamp' in name or 'pennant' in name,z=-.032)
        prop('set-palm-stand',-.54,-.055,1.04,-85,lambda name:name.endswith('#b'))
        prop('palm-tall',.73,-.125,.61,-14)
        prop('rock-sand',-.28,-.24,.105,18)
    elif index==1:
        prop('set-snowman-field',-.11,-.10,1.13,-77,lambda name:name.endswith('snowman1'),z=-.023)
        prop('set-cocoa-hut',.42,.26,.85,-74,lambda name:name=='drape_kiosk')
        prop('tree-snow-b',-.61,.24,.98)
        prop('tree-snow-a',-.72,-.15,.49)
        prop('tree-snow-b',.70,-.16,.60)
    elif index==2:
        prop('set-windmill',.03,.22,1.22,-77)
        prop('set-tree-oak',-.57,-.03,.85,27)
        prop('set-tree-cherry',.61,-.02,.68,-40)
        prop('set-farm-fence',-.02,-.26,.096,90)
    elif index==3:
        prop('set-wash-butte',-.19,.275,.96,9,lambda name:name.startswith('rock'))
        prop('set-rimrock-spires',.37,.27,.71,-8,lambda name:name.startswith('rock'))
        prop('set-cactus-saguaro',.64,-.14,.86,24)
        prop('set-cactus-saguaro',-.71,-.11,.57,-8)
    else:
        prop('set-board-teddy',.05,.14,1.19,7,z=-.023)
        prop('set-stacking-rings',-.57,-.075,.8,11)
        prop('set-dice-tower',.64,-.09,.82,-17)
    camera((0,-6,2.81),(0,0,.365),ortho=2.15)
    render('track-'+track if track else 'platform'+str(index),800,708)

def star(pos, radius, depth, color):
    pts=[]
    for z in [0,depth]:
        for k in range(10):
            a=k*pi/5+pi/2
            r=radius*(.54 if k%2 else 1)
            pts.append((cos(a)*r,sin(a)*r,z))
    mesh=bpy.data.meshes.new('Star')
    faces = [list(range(9,-1,-1)), list(range(10,20))]
    faces.extend((k,(k+1)%10,(k+1)%10+10,k+10) for k in range(10))
    mesh.from_pydata(pts,[],faces)
    mesh.update()
    obj=bpy.data.objects.new('Star',mesh)
    scene.collection.objects.link(obj)
    obj.location=pos
    obj.rotation_euler.x=pi/2
    return apply(obj,color,depth*.37)

def trophy():
    reset(strength=.65)
    studio()
    red=paint('ff3621',.24)
    for side in (-1,1):
        bpy.ops.mesh.primitive_torus_add(major_segments=32,minor_segments=10,
            major_radius=.27,minor_radius=.056,location=(side*.406,0,1.13),rotation=(pi/2,0,0))
        apply(bpy.context.object,red)
    drum((0,0,.12),.45,.21,'242942',.026,.4)
    drum((0,0,.25),.34,.08,'fff6ec',.02)
    drum((0,0,.39),.265,.28,red,.02,.1)
    ball((0,0,.565),(.169,.169,.145),'fff6ec',3)
    drum((0,0,.86),.128,.48,red,.02,.465)
    drum((0,0,1.24),.463,.33,red,.017,.505)
    drum((0,0,1.433),.548,.09,red,.022)
    drum((0,0,1.481),.467,.013,'b52a25',.006)
    star((0,-.478,1.207),.207,.065,'fff6ec')
    camera((1.24,-5.7,2.44), (0,0,.74), ortho=1.77,roll=-9)
    render('trophy',780,780)

def rostrum():
    # The example's top three sit on a single, lit presentation model.
    # Labels, rank numbers and point totals stay live in the interface.
    reset(strength=.79)
    light((-5,-6,9),(0,0,1.3),7,1380,'fff6ec')
    light((4,4,7),(0,0,1.2),5,1430,'e2f5ff')
    light((4,-6,3),(0,0,1.3),6,285,'ffede2')
    # Width, height, paint and yaw for the cup fixture in left-to-right order.
    steps = [(-2.87,2.77,1.08,'182c50',0,221), (0,2.96,1.69,'f83b26',2,142),
             (2.87,2.77,.88,'182c50',1,137)]
    for x,w,h,tone,model,yaw in steps:
        depth = 2.3 if x==0 else 2.0
        blob = paint(tone,.32)
        # A deeper front face for contrast with the printed white score.
        box((x,0,h*.5),(w,depth,h),paint('ce2419',.48) if x==0 else blob,.09)
        box((x,0,h-.028),(w+.005,depth+.005,.128),'fff8e9',.04)
        box((x,0,h+.052),(w-.06,depth-.08,.078),blob,.033)
        box((x,0,.086),(w-.101,depth-.049,.17),'101d39',.041)
        toy(cars[model],x,.06,h+.093,1.99 if x else 2.29,yaw)
    camera((0,-15,4.36),(0,0,1.36),ortho=8.91)
    render('rostrum',2560,1032)

jobs = {'day': lambda:poster(False), 'night':lambda:poster(True), 'boulevard':lambda:poster(True,True), 'trophy':trophy, 'rostrum':rostrum}
jobs['launcher'] = launcher
for n in range(4):
    jobs['car'+str(n)] = lambda i=n: car(i)
    jobs['spin'+str(n)] = lambda i=n: grid_car(i,spin=True)
    jobs['grid-car'+str(n)] = lambda i=n: grid_car(i)
    jobs['grid-car'+str(n)+'-right'] = lambda i=n: grid_car(i,True)
for n in range(5):
    jobs['cup'+str(n)] = lambda i=n: island(i)
    jobs['platform'+str(n)] = lambda i=n: platform(i)
for track, (index, _) in track_scenes.TRACKS.items():
    jobs['track-'+track] = lambda i=index,t=track: platform(i,t)
if 'cars' in names:
    names.remove('cars')
    for i in range(len(cars)):
        names.extend([f'grid-car{i}', f'grid-car{i}-right', f'spin{i}'])
if 'tracks' in names:
    names.remove('tracks')
    names.extend('track-'+t for t in track_scenes.TRACKS)
for name in names or jobs.keys():
    jobs[name]()
