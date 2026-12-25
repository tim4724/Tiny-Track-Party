# The 4K room frames of finish-d, each at its own exact moment.
#   blender -b --factory-startup --python-exit-code 1 -P uhd.py -- <shot>... [--minutes 12] [--frames 12,40 (film frames)] [--samples n]
# press: film frame = shot frame. fd: the shot's time runs through assemble.py's PACE. Output room/out/<shot>/<film frame>.png; built scenes stay in room/cache (this folder's own).
# Exit 75 while frames are missing.
import sys, os, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import shots
from shots import *
ease_ = lambda x: (lambda t: t * t * (3 - 2 * t))(min(1, max(0, x)))
PACE = dict(fd=lambda f: 14 + sum(1.45 - .77 * ease_((i - 34) / 34) for i in range(f)), press=lambda f: float(f))
# what is rendered: every frame that the clip uses, and its spare
KEY = dict(press=range(3, 33), fd=range(84))
a = sys.argv[sys.argv.index('--') + 1:]; o = dict(minutes='12', frames='', samples=''); ids = []
while a:
    x = a.pop(0)
    if x[:2] == '--': o[x[2:]] = a.pop(0)
    else: ids.append(x)
stop = time.time() + 60 * float(o['minutes']); left = 0
for s in ids:
    id = s.split(':')[0]; out = f'{HERE}/out/{id}'; os.makedirs(out, exist_ok=True)
    fr = [int(v) for v in o['frames'].split(',')] if o['frames'] else KEY[id]
    fr = [f for f in fr if not os.path.exists(f'{out}/{f:05d}.png')]
    if not fr: continue
    if time.time() > stop: left += len(fr); continue
    n = int(o['samples']) if o['samples'] else None; keep = f'{HERE}/cache/{id}.blend'
    if os.path.exists(keep): bpy.ops.wm.open_mainfile(filepath=keep)
    else: build(id, 'uhd', n); bpy.ops.wm.save_as_mainfile(filepath=keep, copy=True, compress=False)
    settings('uhd', n); sc = bpy.context.scene
    for f in fr:
        if time.time() > stop: left += 1; continue
        t = time.time(); g = PACE[id](f); sc.frame_set(int(g), subframe=g - int(g)); tmp = f'{out}/tmp.png'
        sc.render.filepath = tmp; bpy.ops.render.render(write_still=True); os.replace(tmp, f'{out}/{f:05d}.png'); print(f'[room] {id} {f} at {g:.3f} {time.time() - t:.1f}s', flush=True)
print('[left]', left, flush=True)
if left: sys.stdout.flush(); os._exit(75)
