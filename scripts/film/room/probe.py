# Where things sit in the frame (shares from the top left), and test frames of a shot, in one Blender run:
#   blender -b --factory-startup --python-exit-code 1 -P scripts/film/room/probe.py -- <shot> <f,f,f> [preview|final] [scale %] [out dir] [samples]
import sys, os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import shots
from shots import *
from bpy_extras.object_utils import world_to_camera_view as w2c
a = sys.argv[sys.argv.index('--') + 1:]; id, fr = a[0], [int(x) for x in a[1].split(',')]; q = a[2] if len(a) > 2 else 'preview'; pc = int(a[3]) if len(a) > 3 else 50; out = a[4] if len(a) > 4 else HERE + '/work/t/' + id
def box2(objs):
    dg = bpy.context.evaluated_depsgraph_get(); P = []
    for o in objs:
        if o.hide_render: continue
        e = o.evaluated_get(dg); me = e.to_mesh(); n = len(me.vertices); c = np.empty(3 * n); me.vertices.foreach_get('co', c); c = c.reshape(-1, 3)[::max(1, n // 400)]
        M = np.array(e.matrix_world); P += list((c @ M[:3, :3].T) + M[:3, 3]); e.to_mesh_clear()
    if not P: return None
    v = [w2c(bpy.context.scene, R.cam, Vector(p)) for p in P]; v = np.array([(p.x, 1 - p.y) for p in v if p.z > .02])
    return None if not len(v) else [round(float(x), 3) for x in (*v.min(0), *v.max(0))]
n = EDIT[id]['frames']; R = Room(); R.shot(id, n); R.sharp = set(); SHOTS[id](R, n); settings(q, samples=int(a[5]) if len(a) > 5 else None); R.scene.render.motion_blur_shutter = getattr(R, 'shutter', .5); R.scene.render.resolution_percentage = pc
for f in fr:
    R.scene.frame_set(f); print(f'[probe] {id} {f} (x0 y0 x1 y1) cam', [round(v, 3) for v in R.cam.location], 'lens', round(R.cam.data.lens, 1))
    for p, c in R.cars.items(): print('   car', p, box2([o for o in c.root.children_recursive if o.type == 'MESH']))
    for p, h in R.phones.items(): print('   phone', p, box2([o for o in h.wheel.children if o.name.startswith(('picture', 'case'))]), 'hands', box2(h.left.parts + h.right.parts))
    for k in ('plate', 'ink', 'red'):
        o = [o for o in bpy.data.objects if o.name.startswith('logo ' + k)]
        if o: print('   logo', k, box2(o))
    print('   tv', box2([R.tv_glass]), flush=True)
    if pc: R.scene.render.use_motion_blur = f not in R.sharp; R.render(f, out=out)
