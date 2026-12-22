# Look-dev stills, one per camera idea:
#   blender -b --factory-startup --python-exit-code 1 -P scripts/film/room/look.py -- [preview|final|uhd] [name ...]
import sys, os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy, lib, time
from lib import Room, settings, TABLE, TV_AT

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
Q = argv[0] if argv else 'preview'; only = argv[1:]
E = os.environ.get
T = TABLE[2]

def wide(R):
    for p, (x, y, a) in zip(lib.PLAYERS, ((-.30, .16, 12), (-.10, .12, -7), (.11, .13, 5), (.31, .17, -14))): R.phones[p].lie((x, y, T), a)
    R.camera([(0, dict(loc=(.42, -2.05, 1.52), look=(-.05, 1.6, .83), lens=24, fstop=1.8, focus=(0, .4, .4)))])
def macro(R):
    p = R.phones['mia']; p.pose((0, -.35, .78), tilt=-4, pitch=38)
    for q in ('theo', 'ava', 'leo'): R.phones[q].away()
    p.thumb('left', 'hover'); p.thumb('right', 'rest')
    R.key((-.40, -.55, 1.15), (-.05, -.35, .78), 1.6, (1, .80, .62), .25)
    R.camera([(0, dict(loc=(.055, -.60, .985), look=(-.026, -.345, .778), lens=50, fstop=8, focus=p.left.root, roll=0))])
def row(R):
    R.row(spacing=.345, y=-.30, z=.70, pitch=30, fan=5)
    for i, p in enumerate(R.phones.values()): p.wheel.rotation_euler.z = -.0175 * (-14, 9, 17, -8)[i]
    R.camera([(0, dict(loc=(.0, -1.45, 1.12), look=(0, .6, .84), lens=30, fstop=2.8, focus=(0, -.3, .70)))])
def theo(R):
    p = R.phones['theo']; p.pose((0, -.35, .78), tilt=5, pitch=35, yaw=8)
    for q in ('mia', 'ava', 'leo'): R.phones[q].away()
    p.thumb('left', (.36, .70, 15)); R.key((-.40, -.55, 1.15), (0, -.35, .78), 1.4, (1, .80, .62), .25)
    R.camera([(0, dict(loc=(.10, -.70, .93), look=(-.005, -.35, .785), lens=48, fstop=4.5, focus=p))])
def cars(R):
    for p in R.phones.values(): p.lie((0, 0, -3))
    R.props['mugs'].location.x = .10; R.props['bowl'].location.x = -.10
    for (n, c), (x, y, a) in zip(R.cars.items(), ((-.055, .135, 20), (.105, .20, -14), (-.215, .235, 34), (.265, .275, -34))): c.show(True); c.pose((x, y, T), a, steer=14)
    R.key((-.55, -.50, 1.25), (.02, .18, T), 9, (1, .84, .68), .7); R.key((1.0, -.1, .75), (.1, .2, T), 2.5, (.55, .68, 1), .5)
    R.camera([(0, dict(loc=(.02, -.20, .447), look=(.02, .5, .515), lens=24, fstop=9, focus=(0, .13, .43)))])
def back(R):
    R.row(spacing=.345, y=-.30, z=.70, pitch=20, fan=5)
    R.camera([(0, dict(loc=(.35, .62, .72), look=(-.05, -.4, .72), lens=35, fstop=2.8, focus=R.phones['ava']))])

LOOKS = dict(wide=(wide, 'b1', 40), macro=(macro, 'a3', 20), row=(row, 'c8', 6), theo=(theo, 'e2', 12), cars=(cars, 'e4', 60), back=(back, 'c8', 6))   # shot = whose plates
for n, (f, shot, fr) in LOOKS.items():
    if only and n not in only: continue
    t = time.time(); R = Room(); R.shot(shot, fr + 1)
    f(R); settings(Q, engine=E('ENGINE', 'CYCLES'), samples=int(E('SPP', 0)) or None)
    print('[build] %.1fs' % (time.time() - t)); os.makedirs(lib.HERE + '/look', exist_ok=True)
    R.scene.frame_set(fr); R.scene.render.filepath = f"{lib.HERE}/look/{n}{E('TAG', '')}.png"
    t = time.time(); bpy.ops.render.render(write_still=True); print('[look] %s %.1fs' % (n, time.time() - t), flush=True)
