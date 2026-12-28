"""Offline key art for the proposals, using the actual toy kit. No runtime changes.
   blender -b --factory-startup -t 6 -P scripts/ui-pass/art.py -- [--draft] [names ...]
"""
from math import cos, sin, radians, pi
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
cars = list(toy_cars.ROSTER)
scene = bpy.context.scene
scene.render.engine = 'CYCLES'
scene.cycles.samples = 4 if draft else 32
if sys.platform == 'darwin':   # Metal, so a bake leaves the CPU to the rest of the machine
    cycles = bpy.context.preferences.addons['cycles'].preferences
    cycles.compute_device_type = 'METAL'
    cycles.get_devices()
    for device in cycles.devices:
        device.use = device.type == 'METAL'
    scene.cycles.device = 'GPU'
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

def toy(name, x, y, z, width, yaw=0, keep=None, height=None, glb=None):
    prev = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=str(glb or kit / (name+'.glb')))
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

SKINS = 4     # car_skins.h's kCarSkins; its -1 is the car with nothing printed on it
KEY_PAINT = 3  # any player's colour: the masks below are read off its cell

def menu_glb(name):
    """The menu car as a kit GLB, for car_paint.h to print on."""
    work = out / 'painted'
    work.mkdir(exist_ok=True)
    source = work / (name + '.glb')
    body, children = toy_cars.build(name, live=False)
    bpy.ops.object.select_all(action='DESELECT')
    for child, mesh, at in children:
        o = bpy.data.objects.new(child, mesh)
        o.location = at
        o.parent = body
        scene.collection.objects.link(o)
        o.select_set(True)
    body.select_set(True)
    bpy.ops.export_scene.gltf(filepath=str(source), use_selection=True,
                              export_image_format='NONE')
    toy_cars.kit_material(str(source))
    reset()

def print_glb(name, color, skin):
    """menu_glb's car as car_paint.h prints it, so a picture and the race agree on
    every shape."""
    import subprocess
    work = out / 'painted'
    done = work / f'{name}.{color}.{skin}.glb'
    subprocess.run([str(root / 'native/build/carpaint_check'), str(work), name,
                    str(color), str(skin), str(done)], check=True)
    return done

def painted_car(name, skin):
    """The printed menu car's stand and meshes, the faces in the player's colour
    as material 1, over a white swatch the page multiplies a colour into."""
    done = print_glb(name, KEY_PAINT, skin)
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=str(done))
    added = [o for o in bpy.data.objects if o not in before]
    lit = toy_cars.material().copy()
    bsdf = next(n for n in lit.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    bsdf.inputs['Roughness'].default_value = .86
    bsdf.inputs['Specular IOR Level'].default_value = .06
    seen = set()
    for o in added:
        if o.type != 'MESH' or o.data.name in seen:
            continue
        seen.add(o.data.name)
        o.data.materials.clear()
        o.data.materials.append(lit)
        o.data.materials.append(lit.copy())
        uv = o.data.uv_layers.active.data
        for face in o.data.polygons:
            u, v = uv[face.loop_start].uv
            face.material_index = int(int(u * 16) == KEY_PAINT * 2 and int((1 - v) * 4) == 1)
            if face.material_index:
                for loop in face.loop_indices:
                    uv[loop].uv = ((9 + uv[loop].uv[0] * 16 % 1) / 16, uv[loop].uv[1] - .5)   # the white, at the same height
    stand = bpy.data.objects.new(name + '-stand', None)
    scene.collection.objects.link(stand)
    for o in added:
        if not o.parent:
            o.parent = stand
    bpy.context.view_layer.update()
    meshes = [o for o in added if o.type == 'MESH']
    corners = [o.matrix_world @ Vector(v) for o in meshes for v in o.bound_box]
    lo, hi = Vector(map(min, zip(*corners))), Vector(map(max, zip(*corners)))
    pivot = Vector(((hi.x+lo.x)*.5, (hi.y+lo.y)*.5, lo.z))
    for o in stand.children:
        o.location -= pivot
    stand.scale = [1.8 / max(hi.x-lo.x, hi.y-lo.y)] * 3
    return stand, meshes

# car_paint.h's inks as they lie over white paint: the cell each is drawn from
# (column, row up), its colour and how much of the paint it hides. The player's
# own two sit at the ends of KEY_PAINT's cell.
INKS = {(9, 0): ((1, 1, 1), 1), (5, 1): ((1, .73, .22), 1), (1, 0): ((.17, .17, .2), 1)}
SHADE, TINT = ((0, 0, 0), .24), ((1, 1, 1), .3)

def ink_faces(meshes):
    """Leave the skin's prints alone in the picture, each flat in its ink; the
    rest of the car still hides what is behind it."""
    def flat(name, ink):
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        nodes, links = m.node_tree.nodes, m.node_tree.links
        nodes.clear()
        end, hole = nodes.new('ShaderNodeOutputMaterial'), nodes.new('ShaderNodeHoldout')
        if not ink:
            links.new(hole.outputs[0], end.inputs[0])
            return m
        glow, mix = nodes.new('ShaderNodeEmission'), nodes.new('ShaderNodeMixShader')
        glow.inputs['Color'].default_value = (*ink[0], 1)
        mix.inputs[0].default_value = ink[1]
        links.new(hole.outputs[0], mix.inputs[1])
        links.new(glow.outputs[0], mix.inputs[2])
        links.new(mix.outputs[0], end.inputs[0])
        return m
    slots = [None, *INKS.values(), SHADE, TINT]
    made = [flat('ink' + str(i), ink) for i, ink in enumerate(slots)]
    for mesh in {o.data for o in meshes}:
        uv = mesh.uv_layers.active.data
        which = []
        for face in mesh.polygons:
            painted = face.material_index == 1    # painted_car has moved these to the white
            corners = [uv[loop].uv for loop in face.loop_indices]
            u, v = corners[0][0] * 16, sum(c[1] for c in corners) / len(corners) * 4
            if u % 1 > .44:
                which.append(0)
            elif painted:
                which.append(slots.index(SHADE if v % 1 < .5 else TINT))
            else:
                which.append(slots.index(INKS[int(u), int(v)]))
        mesh.materials.clear()
        for m in made:
            mesh.materials.append(m)
        mesh.polygons.foreach_set('material_index', which)

def car_layers(i):
    """One car's pictures as public/shared/carArt.js puts them together: `body`
    (nothing printed) and `own` (its own livery), both in white paint, a mask of
    where the player's colour goes on each (`bare` and `0`), and per other skin
    its inks. Each as the still, the still from the other side (-right) and the
    24-frame turntable (.strip)."""
    import subprocess
    name = cars[i]
    samples = scene.cycles.samples
    scene.render.image_settings.file_format = 'PNG'
    views = [('', 129), ('-right', 231)]
    menu_glb(name)
    for skin in range(-1, SKINS):
        # Light the menu car with a large, soft key and very little specular.
        reset('f4f9ff',.92)
        light((-3,-4,6),(0,0,.4),5,320,'fffafa')
        light((4,2,5),(0,0,.4),5,260,'e4f2ff')
        stand, meshes = painted_car(name, skin)
        camera((0,-5,1.64),(0,0,.41),lens=81)
        passes = [('body' if skin < 0 else 'own', False)] if skin < 1 else []
        for layer, mask in passes + [('bare' if skin < 0 else str(skin), True)]:
            inks = skin > 0
            if inks:
                ink_faces(meshes)
            elif mask:
                for mesh in {o.data for o in meshes}:
                    for slot, value in enumerate((0, 1)):
                        m = bpy.data.materials.new('mask')
                        m.use_nodes = True
                        shader = m.node_tree.nodes.get('Principled BSDF')
                        shader.inputs['Base Color'].default_value = (0, 0, 0, 1)
                        shader.inputs['Specular IOR Level'].default_value = 0
                        shader.inputs['Emission Color'].default_value = (1, 1, 1, 1)
                        shader.inputs['Emission Strength'].default_value = value
                        mesh.materials[slot] = m
            scene.view_settings.view_transform = 'Raw' if mask else 'Khronos PBR Neutral'
            scene.cycles.use_denoising = not mask
            scene.cycles.max_bounces = 0 if mask else 4
            scene.cycles.samples = 16 if mask else samples
            files = []
            for suffix, yaw in views:
                stand.rotation_euler.z = radians(yaw)
                files.append(([f'{name}{suffix}.{layer}'], f'{name}{suffix}.{layer}'))
                render(files[-1][1], 1380, 876)
            # The picker's 125:97 window. Six columns keep both sheet dimensions
            # below 4096 pixels at 625 x 485 a frame (carThumbs.js).
            scene.cycles.samples = min(16, samples)
            frames = []
            for frame in range(24):
                stand.rotation_euler.z = radians(129+frame*15)
                frames.append(f'{name}-{frame:02}.{layer}')
                render(frames[-1], 625, 485)
            files.append((frames, f'{name}.strip.{layer}'))
            for parts, target in files:
                sheet = ['-tile', '6x4', '-geometry', '+0+0', '-background', 'none'] if len(parts) > 1 else []
                png = str(out / (target + '.sheet.png'))
                subprocess.run(['magick', *(['montage'] if sheet else []), *[str(out/(f+'.png')) for f in parts],
                                *sheet, png], check=True)
                # A mask ships as white with the coverage for its alpha.
                shape = ['-alpha', 'off', '-channel', 'R', '-separate', '+channel', '-level', '1%,99%', '-write', 'mpr:a', '-fill', 'white',
                         '-colorize', '100', 'mpr:a', '-compose', 'CopyOpacity', '-composite'] if mask and not inks else []
                lossy = ['-define', 'webp:alpha-quality=80'] if mask else []
                subprocess.run(['magick', png, *shape, '-quality', '75' if inks else '92', *lossy, str(out / (target + '.webp'))], check=True)
    scene.cycles.samples = samples
    scene.cycles.max_bounces = 4
    scene.cycles.use_denoising = True
    scene.view_settings.view_transform = 'Khronos PBR Neutral'
    scene.render.image_settings.file_format = 'WEBP'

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
    # Dash in red with its Stripes, as on the title photo, and Carve in blue as a
    # Splinter behind it.
    for i, color, skin, yaw, distance, elevation, lens, aim in [
            (0, 0, 1, 144, 2.8, .85, 35, .32), (2, 3, 3, 149, 2.6, 1.03, 34, .38)]:
        menu_glb(cars[i])
        printed = print_glb(cars[i], color, skin)
        reset('f4f9ff', .76)
        light((-3,-4,6), (0,0,.4), 4, 410, 'fffbef')
        light((4,2,5), (0,0,.4), 4, 370, 'dcefff')
        light((-1,3,2), (0,0,.25), 3, 140, 'fff9ee')
        body = toy(cars[i], 0, 0, 0, 1.8, yaw, glb=printed)
        lit = toy_cars.material().copy()
        bsdf = next(n for n in lit.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
        bsdf.inputs['Roughness'].default_value = .68
        bsdf.inputs['Specular IOR Level'].default_value = .14
        for obj in body.children_recursive:
            for slot in obj.material_slots:
                slot.material = lit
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

# The miniatures share a toy circuit around the landmarks from the race.
def miniature_road(index):
    asphalt, kerb, alternate, line = [
        ('505b75','ef4631','fffdfa','ffffff'),
        ('52627f','f03932','447df5','ffffff'),
        ('505b75','20954d','ffffff','ffffff'),
        ('54495f','c34121','fed699','ffda55'),
        ('ff731a','2368d5','2368d5','ffffff'),
    ][index]
    # One angular grid keeps the kerb joins radial and the centre dashes
    # evenly spaced. Each dash and gap spans a pair of kerb blocks.
    inner, outer, kerb_width = .65, .958, .043
    mid = (inner + outer) / 2
    blocks, steps = 40, 8
    segments = blocks * steps

    def ring(name, low, high, z, colours, pattern):
        vertices, faces, materials = [], [], []
        for i in range(segments):
            angle = 2*pi*i/segments
            for r in (low, high):
                vertices.append((r*sin(angle), -r*cos(angle), z))
            material = pattern(i)
            if material is None:
                continue
            j, k = 2*i, 2*((i+1)%segments)
            faces.append((j,j+1,k+1,k))
            materials.append(material)
        mesh = bpy.data.meshes.new(name)
        mesh.from_pydata(vertices,[],faces)
        mesh.update()
        obj = bpy.data.objects.new(name,mesh)
        scene.collection.objects.link(obj)
        for colour in colours:
            mesh.materials.append(paint(colour,.85))
        for face, material in zip(mesh.polygons,materials):
            face.material_index = material
        return obj

    def block(i):
        return ((i + steps//2) // steps) % 2

    ring('Road',inner,outer,.003,[asphalt],lambda i: 0)
    ring('Centre line',mid-.016,mid+.016,.005,[line],lambda i: None if block(i) else 0)
    for r in (inner,outer-kerb_width):
        kerb_obj = ring('Kerb',r,r+kerb_width,.016,[kerb,alternate],block)
        kerb_obj.modifiers.new('Kerb','SOLIDIFY').thickness = .016

    # Two rows of chequers in the gap at the front left.
    finish = 7*segments//8
    tile = (outer-inner-2*kerb_width)/5
    for row in range(5):
        r = inner + kerb_width + row*tile
        ring('Finish',r,r+tile,.005,['fffdfa','20263c'],
             lambda i: (row + (i < finish)) % 2 if finish-3 <= i < finish+3 else None)

# Extra pieces for the infield, in the same units as the kit placements.
def pin(pos, r, h, color):
    return drum(pos, r, h, color, min(r*.22, .006), sides=16)

def orb(x, y, z, r, color):
    ball((x,y,z), (r,r,r), paint(color,.26), 3)

def water(x, y, rx, ry, yaw=0, color='39bce6'):
    obj = drum((x,y,.001), rx, .012, paint(color,.45), .004, sides=80)
    obj.scale.y = ry/rx
    obj.rotation_euler.z = radians(yaw)

def sandbar(x, y, rx, ry):
    drum((x,y,.002), rx, .024, paint('ffda83',.75), .009, sides=48).scale.y = ry/rx

def lighthouse(x, y, h):
    for k in range(5):
        a,b = k*.141,(k+1)*.141
        drum((x,y,(a+b)*.5*h), (.126-a*.073)*h, (b-a)*h,
             'f3422b' if k%2 else 'fff9ed', .002, (.126-b*.073)*h, 24)
    navy = '243457'
    for z,r,d,c in [(.04,.144,.08,'46526c'), (.715,.14,.044,navy),
                    (.785,.087,.113,'ffdb56'), (.846,.125,.024,navy)]:
        drum((x,y,z*h), r*h, d*h, paint(c,.35,.55 if c=='ffdb56' else 0), .005, sides=20)
    for k in range(8):
        a = pi*.25*k
        pin((x+.094*h*cos(a),y+.094*h*sin(a),.787*h), .008*h, .111*h, navy)
    drum((x,y,.896*h), .139*h, .089*h, 'f3422b', .004, .021*h, 12)
    orb(x,y,.959*h,.026*h,navy)
    box((x,y-.122*h,.147*h), (.076*h,.021,.159*h), navy, .006)
    for z,side in [(.33,-1),(.561,1)]:
        box((x+side*.025*h,y-(.119-z*.072)*h,z*h), (.039*h,.016,.06*h), navy, .005)

def cottage(x, y, w, wall, roof, yaw):
    a = radians(yaw)
    def part(dx, dy, z, size, color, tilt=0):
        pos = (x+w*(dx*cos(a)-dy*sin(a)), y+w*(dx*sin(a)+dy*cos(a)), z*w)
        box(pos, Vector(size)*w, color, .008, yaw).rotation_euler.y = tilt
    part(0,0,.313,(.91,.73,.63),wall)
    part(0,0,.65,(.54,.71,.26),wall)
    for side in (-1,1):
        part(side*.264,0,.747,(.66,.88,.103),roof,side*.59)
        part(side*.292,-.372,.34,(.161,.041,.19),'243457')
    part(.27,.12,.817,(.115,.148,.351),wall)
    part(0,-.372,.19,(.202,.042,.38),'984831')

def beach_details(name):
    if name in ('beach','cove'):
        water(0,0,.628,.628,color='30c7d4')
        for x,y,w in [(-.30,-.424,.108),(.24,-.48,.085),(.34,-.42,.09),
                      (-.39,-.327,.14),(.018,-.53,.125),(.49,.245,.11)]:
            box((x,y,.012), (w,.014,.006), 'ecffff', .003, 4)
    if name == 'beach':
        sandbar(.082,.256,.454,.212)
        sandbar(-.319,.219,.205,.157)
        lighthouse(-.327,.205,1.027)
    elif name == 'cove':
        sandbar(-.307,.174,.273,.242)
        orb(.339,-.319,.032,.048,'f24924')
        pin((.339,-.319,.054),.046,.014,'fff9ed')
        pin((.339,-.319,.09),.014,.042,'f3422b')
    elif name == 'riptide':
        water(-.138,-.433,.198,.117,-3,'29bdd6')
        for x,y,w in [(-.153,-.468,.125),(-.069,-.407,.125)]:
            box((x,y,.012), (w,.014,.006), 'ecffff', .003)
    elif name == 'driftwood':
        lighthouse(-.115,.039,1.19)
        cottage(.258,.07,.389,'fff0cd','f3422b',-19)

    if name in ('tidepool','driftwood'):
        x,y = (.377,-.182) if name=='tidepool' else (.379,-.231)
        bpy.ops.mesh.primitive_torus_add(major_radius=.098, minor_radius=.098*.27,
            major_segments=40, minor_segments=8, location=(x,y,.156), rotation=(pi/2,0,0))
        ring = apply(bpy.context.object,'f3422b')
        ring.data.materials.append(paint('fff9ed'))
        for face in ring.data.polygons:
            face.material_index = int((face.index//8+2)%10<4)
        for side in (-1,1):
            pin((x+.067*side,y+.025,.112),.012,.224,'243457')
    if name in ('tidepool','driftwood','riptide'):
        x,y = {'tidepool':(.227,-.32),'driftwood':(.008,-.36),'riptide':(-.379,-.245)}[name]
        star((x,y,.004),.068,.022,'fa6843').rotation_euler = (0,0,.31)
        ball((x+.08,y-.04,.012),(.026,.019,.016),'fff1ca')

def snow_details(name):
    peaks = {'snow':(.035,.35,.902,.179), 'flurry':(-.077,.353,.924,.173),
             'avalanche':(-.024,.34,1.083,.174)}
    if name in peaks:
        x,y,h,r = peaks[name]
        for dx,dy,k in [(-.205,-.014,.66),(.205,0,.74),(0,.018,1)]:
            for a,b,base,tip,color in [(0,.71,1,.34,'65799a'),(.645,1,.42,.055,'f1faff')]:
                peak = drum((x+dx,y+dy,(a+b)*h*k/2),base*r*k,(b-a)*h*k,color,.006,tip*r*k,7)
                peak.scale.y = .74
    if name == 'powder':
        for x,h,color in [(-.351,.558,'f3422b'),(.338,.558,'2683ee')]:
            for dx in (-.088,.088):
                pin((x+dx,-.226,h/2),.012,h,color)
                pin((x+dx,-.226,h-.018),.013,.028,'fff9ed')
            box((x,-.226,h-.136),(.186,.021,.154),color,.008)
            for k in (-1,1):
                a = Vector((x+.028*k,-.24,h-.168))
                b = Vector((x-.013*k,-.24,h-.109))
                ski = box((a+b)*.5,(.012,.012,(b-a).length),'fff9ed',.00204)
                ski.rotation_euler = (b-a).to_track_quat('Z','Y').to_euler()
    elif name == 'flurry':
        for side,color in [(-1,'f3422b'),(1,'2683ee')]:
            ski = box((.363+.026*side,-.329,.202),(.047,.031,.424),color,.011)
            ski.rotation_euler.y = side*.279
            box((.363+.022*side,-.349,.163),(.045,.018,.062),'243457',.006)
    x,y = {'snow':(.234,-.351),'powder':(-.04,-.414),'flurry':(-.334,-.421),
           'glacier':(-.232,-.439),'avalanche':(-.167,-.43)}[name]
    for dx,dy,r,lift in [(0,0,.059,0),(.093,.005,.044,0),(.028,.07,.051,0),(.05,.024,.044,.075)]:
        ball((x+dx,y+dy,r*.8+lift),(r,r,r),'faffff',3)

def garden_details(name):
    if name == 'backyard':
        cottage(-.064,-.22,.243,'ffe19b','ed4a37',17)
        cottage(.231,-.217,.211,'fff6eb','346bd3',-12)
    elif name == 'tangle':
        water(.094,-.302,.393,.197,15)
        x,y,w = .086,-.33,.139
        ball((x,y,.04),(w*.56,w*.325,w*.30),'fff9ed',2)
        ball((x-.35*w,y,.04+.305*w),(.245*w,)*3,'fff9ed',2)
        box((x-.585*w,y,.04+.24*w),(.265*w,.19*w,.102*w),'ff9e16',.003)
        orb(x-.408*w,y-.224*w,.04+.364*w,.043*w,'151920')
    elif name == 'cloverleaf':
        for k in range(7):
            a = pi*k*2/7
            ball((.414+.07*.735*cos(a),-.322+.057*.735*sin(a),.035*.735),
                 (.052*.735,.048*.735,.057*.735),'498936')
    flowers = {'backyard':(-.302,-.281),'ribbon':(-.419,-.313),'cloverleaf':(.372,-.355)}
    if name in flowers:
        x,y = flowers[name]
        for dx,dy,c in [(0,0,'fff6e3'),(.075,.026,'ffa431'),(.025,.069,'ff7197')]:
            drum((x+dx,y+dy,.035),.007,.07,'21904a',0,sides=6)
            for k in range(5):
                ball((x+dx+.021*cos(k*1.257),y+dy+.021*sin(k*1.257),.075),(.019,.019,.014),c,1)
            ball((x+dx,y+dy,.085),(.018,.018,.012),'ffb523',1)
    daisies = {'ribbon':(.115,-.492,3),'pretzel':(-.323,-.396,3),
               'tangle':(-.185,-.502,3),'cloverleaf':(-.241,-.438,5)}
    if name in daisies:
        x,y,count = daisies[name]
        for i in range(count):
            px,py = x+i*.067,y+.031*sin(i*2)
            color = ['fff9ed','ffa519','ff7395','fff9ed'][i%4]
            pin((px,py,.035),.005,.074,'318740')
            for k in range(5):
                ball((px+.023*cos(k*1.257),py+.023*sin(k*1.257),.072),(.017,.017,.013),color,1)
            orb(px,py,.081,.013,'ffcc25')

def canyon_details(name):
    if name == 'wash':
        for k in range(5):
            a = 2*pi*k/5
            ball((-.374+.031*cos(a),-.105+.031*sin(a),.983*1.004),(.025,.025,.02),'ff4a53')
            leaf = drum((-.121+.024*cos(a),-.345+.024*sin(a),.046),.024,.119,'49ac78',.002,.002,5)
            leaf.rotation_euler = (.58*sin(a),-.58*cos(a),0)
        orb(-.374,-.105,.983*1.004+.012,.023,'ffca32')
    elif name == 'gulch':
        # A mine cart and two rails angled across the front of the portal.
        a = radians(7)
        for j in range(8):
            k = (j-3.5)*.068
            box((-.022+k*cos(a),-.35+k*sin(a),.016),(.042,.185,.029),'8c492d',.004,7)
        def cart(x,y,z,size,color):
            box((-.034+x*cos(a)-y*sin(a),-.354+x*sin(a)+y*cos(a),z),size,color,.006,7)
        cart(0,0,.123,(.211,.148,.085),'8e5342')
        for s in (-1,1):
            box((-.022-s*.059*sin(a),-.35+s*.059*cos(a),.038),(.544,.017,.024),'463f51',.004,7)
            cart(0,s*.076,.164,(.236,.015,.037),'bd8060')
            for f in (-1,1):
                cart(.071*f,s*.068,.079,(.06,.025,.06),'3a3042')
                ball((-.034+.055*f,-.354+.025*s,.181),(.043,.047,.046),'ffbe22',1)
        ball((-.034,-.354,.203),(.05,.037,.039),'ffdd48',1)
    elif name == 'sidewinder':
        for x,y in [(.192,-.191),(.381,-.163)]:
            pin((x,y,.137),.102,.268,'f7e6cc')
            pin((x,y,.145),.103,.054,'ec4c24')
            drum((x,y,.289),.105,.043,'dddcdd',.006,.03,18)
            pin((x,y,.324),.017,.041,'243457')
    stones = {'wash':(.052,-.323),'gulch':(.241,-.315),'crag':(-.122,-.424),'sidewinder':(.094,-.34)}
    if name in stones:
        x,y = stones[name]
        for dx,dy,r in [(0,0,.065),(.083,.012,.043),(.057,-.04,.031)]:
            ball((x+dx,y+dy,r*.63),(r,r,r),'d9824c',1)

def playroom_details(name):
    blocks = {'rooftop':(.263,-.282),'gauntlet':(-.14,-.38)}
    if name in blocks:
        x,y = blocks[name]
        for j,c in enumerate(('fa5141','3498fb','ffcb42')):
            box((x+.10*(j%2),y,.048+.096*(j//2)),(.095,.095,.096),c,.008,[-9,8,2][j])

def platform(index, cup, track=None):
    reset('deeaff',.29)
    light((-3.3,-3,5),(0,0,.23),1.85,365,'fff1dd')
    light((2,2,3.8),(0,0,.4),2.7,218,'ddeeff')
    light((3,-3,1.4),(0,0,.3),3.6,62,'e9f2ff')
    floor,edge,highlight,details = [
        ('ffda86','06b6c0','84f9ed',beach_details),
        ('effbff','287be5','bce9ff',snow_details),
        ('8ed446','17a363','98ed77',garden_details),
        ('ffab66','b94423','ffba64',canyon_details),
        ('ffdb84','2356dd','83bcff',playroom_details),
    ][index]
    drum((0,0,-.041),.987,.082,paint(floor,.85),.012)
    miniature_road(index)
    drum((0,0,-.147),.96,.071,paint(edge,.35),.023,sides=160)
    drum((0,0,-.105),1,.115,paint(edge,.28),.03,sides=160)
    drum((0,0,-.097),1.001,.014,paint(highlight,.3,.03),.005,sides=160)
    drum((0,0,-.058),.994,.037,paint('fff9ed',.32),.012,sides=160)

    name = track or cup
    for model,x,y,width,stretch,yaw,z in track_scenes.LANDMARKS[name]:
        group = toy(model,x,y,z,width,yaw,lambda obj:track_scenes.include(model,obj))
        group.scale.z *= stretch
        if model == 'set-windmill':
            # The sails pivot around local X. Preserve the shaft length and
            # shorten their sweep to clear the trees and the village roofs.
            sails = next(o for o in group.children_recursive if o.name.startswith('anim_spin:'))
            sails.scale.y = .86
            sails.scale.z = .76
        for obj in group.children_recursive:
            for slot in obj.material_slots:
                shader = slot.material.node_tree.nodes.get('Principled BSDF')
                shader.inputs['Roughness'].default_value = .86
                shader.inputs['Specular IOR Level'].default_value = .06
    details(name)
    camera((0,-6,3.32),(0,0,.32),ortho=2.15)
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
for n in range(len(cars)):
    jobs['car'+str(n)] = lambda i=n: car(i)
    jobs['layers'+str(n)] = lambda i=n: car_layers(i)
for n, (cup, tracks) in enumerate(track_scenes.CUPS.items()):
    jobs['cup'+str(n)] = lambda i=n: island(i)
    jobs['platform'+str(n)] = lambda i=n,c=cup: platform(i,c)
    for track in tracks:
        jobs['track-'+track] = lambda i=n,c=cup,t=track: platform(i,c,t)
if 'cars' in names:
    names.remove('cars')
    for i in range(len(cars)):
        names.append(f'layers{i}')
if 'tracks' in names:
    names.remove('tracks')
    names.extend('track-'+t for tracks in track_scenes.CUPS.values() for t in tracks)
for name in names or jobs.keys():
    jobs[name]()
