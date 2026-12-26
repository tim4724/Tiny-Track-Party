# The windmill outside, for the finish clips' straight cameras: whole in the window's left pane, its sails towards us.
# One file for two crews: crew-room/room/mill.py is a link to this one.
import math
import bpy
from mathutils import Vector

def windmill(x=-4.28, y=8.0, k=.61, yaw=-38, turn=0):
    m = next(o for o in bpy.data.objects if o.name.split('.')[0] == 'set-windmill' and abs(o.location.x + 3.75) < .01); bpy.context.view_layer.update()
    tops = [h.matrix_world @ p for h in bpy.data.objects if h.name.split('.')[0] == 'hill' for ok, p, _, _ in [h.ray_cast(h.matrix_world.inverted() @ Vector((x, y, 9)), Vector((0, 0, -1)))] if ok]
    m.location = (x, y, max(p.z for p in tops) - .06); m.scale = [v * k for v in m.scale]; m.rotation_euler.z = math.radians(yaw)
    s = next(o for o in m.children_recursive if o.name.startswith('anim_spin')); s.rotation_mode = 'XYZ'; s.rotation_euler.x += math.radians(turn); print('[shot] windmill', tuple(m.location), 'sails', s.name)
