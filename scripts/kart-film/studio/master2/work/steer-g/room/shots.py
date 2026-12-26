# steer-g in the living room. From the repo root, through the lock:
#   scratch/studio/lock.sh blender blender -b --factory-startup --python-exit-code 1 -P scratch/studio/crew-steer-g/room/shots.py -- [preview|final|uhd] join-a ...
#       [--step 2] [--range 0:120] [--frames 0,50] [--skip] [--samples 12] [--scale 50] [--out dir]
# Two layers, put together by ../comp.py: `wall` = one still per camera (CUTS), the room lit and shadowed by hands no camera sees; `hands` = one phone and its gloves,
# lit by the room, with alpha and a mask of its glass, at KEYS only: a held phone is a flat rigid thing, comp.py carries it from key to key by its four corners,
# which are known in every frame, and lays the plate on the glass. Nothing else in the room moves.
# Frame n of a clip shows plate n on every screen and is made by comp.py from room/hands/<clip>/<who>-0000n.png, room/wall/<clip>-<frame>.png and room/wall/<clip>.json (where the TV and the phones are in every frame).
import sys, os, json, time, glob, shutil
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from lib import *
from rig import *

SOFT = (1, .95, .88); GLASS = TV_AT[1] - .002
N = {'steer-g': 396}
SIZES['wall4k'] = (4320, 2430, 48)          # the camera's push shows each still up to 1.07 times larger
ease = lambda f, a, b, e='io5': float(EASE[e](min(1, max(0, (f - a) / (b - a)))))
mix = lambda a, b, e: tuple(x * (1 - e) + y * e for x, y in zip(a, b))

RECT = []           # every camera asked for, in order: where the TV is in it, None = not the straight kind
class View:
    """A camera that looks straight at the wall, so the TV stays an upright rectangle: w = the TV's share of the frame width, (u, v) = its middle in the frame."""
    def __init__(s, w, u=.5, v=.35, z=1.05, lens=30, fstop=32, focus=None):
        s.w, s.u, s.v = w, u, v; s.D = TV_SIZE[0] * lens / 36 / w; s.lens, s.fstop, s.z = lens, fstop, z; s.x = TV_AT[0] - (u - .5) * s.D * 36 / lens
        s.sh = v - .5 + (TV_AT[2] - z) / s.D * lens / 20.25; s.y = GLASS - s.D; s.focus = focus or min(s.D, .62)
    def cam(s):
        RECT.append((s.w, s.u, s.v)); loc = Vector((s.x, s.y, s.z)); return dict(loc=loc, look=loc + Vector((0, 1, 0)), lens=s.lens, fstop=s.fstop, focus=loc + Vector((0, s.focus, 0)), shift=s.sh)
    def at(s, u, v, w):
        """Where a phone has to be to stand at (u, v) in the frame, w of its width wide."""
        d = BODY[0] * s.lens / 36 / w
        return (s.x + (u - .5) * d * 36 / s.lens, s.y + d, s.z + d * 20.25 / s.lens * (.5 - v + s.sh))

def only(R, *who):
    for q, p in R.phones.items():
        if q not in who: p.away()
def hand_light(R, p, w=1.0): x, y, z = p; return R.key((x - .42, y - .47, z + .39), (x, y, z), .8 * w, SOFT, .30)
def during(o, a, b, off=0.0):
    """A lamp with its power in the frames a .. b-1 only."""
    e = o.data.energy
    for f, v in ((a - 1, e * off), (a, e), (b, e * off)): key(o.data, 'energy', f, v, 'CONSTANT')

# ---- steering ----------------------------------------------------------------
TAPS = json.load(open(f'{FILM}/plates/taps.json'))          # per clip the frames of the drift tap: down, up, slide (plates/src/plan.mjs)
PARK = dict(left=(.02, .90, 8), right=(.98, .90, 8))          # both thumbs at the outer lower corners, both words free: nobody may think she holds BRAKE
def drift_tap(taps, at=(.80, .555)):
    """The right thumb lifts off its rest, comes down on BRAKE, and is gone again before the kart slides."""
    u, v = at; rest = PARK['right']; k = [(0, rest)]
    for t in taps: d, e = t['down'], t['up']; k += [(d - 27, rest), (d - 11, (u + .015, v - .03, 27)), (d - 6, (u + .01, v - .02, 26)), (d, (u, v, -.7), 'i2'), (e, (u, v, -.7)), (e + 7, (u + .02, v + .02, 20)), (e + 28, rest)]
    return T(*k)
def nudge(taps):
    """What the tap does to the phone: it gives a little under the thumb."""
    g = lambda f: sum(ease(f, t['down'] - 1, t['down'] + 5) * (1 - ease(f, t['up'], t['up'] + 18, 'io')) for t in taps); return lambda f: dict(loc=(0, -.002 * g(f), -.0025 * g(f)), pitch=1.0 * g(f))
def solo(R, n, id, who, view, at, deg, pitch=24, seed=6, soft=.09):
    """One phone under its kart, both big. Thumbs lie still but for a drift tap: only the tilt can be what turns the kart."""
    t = TAPS.get(id); only(R, who); phone(R.phones[who], n, Held(drive(steering(id, who, soft), at, pitch, 0, deg, nudge(t) if t else None), seed=seed, live=.5), left=T((0, PARK['left'])), right=drift_tap(t or [])); hand_light(R, at)
    camera(R, n, view if callable(view) else lambda f: view.cam())

LOCK = 18.0        # degrees of tilt for full steering: below the real controller's 24, or these quick changes would be wild hands
C1, C3 = 120, 272          # the cuts: 3 beats of the owner's song (142 bpm) after `in`, and 6 more; C1 = the phone is level between right and left, C3 = still hard left, the flick right comes
#        frames       TV: from w to w, u, v          phone: u, v, w, pitch
ANGLES = [(0, C1, .700, .735, .50, .365, .50, .870, .36, 24),          # over the hands onto the TV
          (C1, C3, 1.09, 1.16, .50, .295, .610, .858, .48, 27),          # close on phone and gloves, the TV large behind; over 1.18 the phone covers the wheels
          (C3, None, .80, .85, .50, .395, .50, .905, .38, 24)]         # back, closer than before
def steer_g(R, n):
    """The same seconds of the race over two cuts, one shot per direction: tilt right, tilt left, and the flick to the right."""
    only(R, 'mia'); st = steering('steer-g', 'mia', .09)
    A = [(a, b or n, *x) for a, b, *x in ANGLES]; now = lambda f: next(x for x in reversed(A) if f >= x[0] or x is A[0])
    def view(f): a, b, w0, w1, u, v, *_ = now(f); return View(w0 + (w1 - w0) * min(1, max(0, (f - a) / (b - a))), u=u, v=v)
    def base(f): *_, pu, pv, pw, pitch = now(f); return drive(st, view(f).at(pu, pv, pw), pitch, 0, LOCK)(f)          # she leans in with us: the phone keeps its place in the picture
    phone(R.phones['mia'], n, Held(base, seed=6, live=.5), left=T((0, PARK['left'])), right=T((0, PARK['right'])), cuts=(C1, C3))
    for a, b, *_ in A: during(hand_light(R, view((a + b) // 2).at(*now(a)[6:9])), a or -1, b)
    camera(R, n, lambda f: view(f).cam())

# ---- joining -----------------------------------------------------------------
SHOTS = {'steer-g': steer_g}; WHO = {'steer-g': ['mia']}
STEP = int(os.environ.get('STEP', 3))          # frames between two rendered keys
CUTS = {'steer-g': (0, C1, C3)}                # the frames whose camera takes a still
def every(*parts): return sorted({f for a, b, k in parts for f in [*range(a, b, k), b - 1]})
KEYS = {'steer-g': {'mia': [f for f in every((0, C1, STEP), (C1, C3, STEP), (C3, N['steer-g'], STEP)) if 30 <= f <= 360]}}          # what the master needs (32 to 359)
HELD = {}
def corners(R, n):
    """Where the four corners of each phone's glass are in the frame (shares of it, from the top left), for every frame."""
    cam, cd = R.cam, R.cam.data; F = {(c.data_path, c.array_index): c for x in (cam, cd) for c in curves(x.animation_data)}; out = {}
    ev = lambda f, path, k: [F[path, i].evaluate(f) for i in range(k)]
    for q, h in HELD.items():
        rows = []
        for f in range(n):
            M = (Matrix.Translation(ev(f, 'location', 3)) @ Quaternion(ev(f, 'rotation_quaternion', 4)).normalized().to_matrix().to_4x4()).inverted() @ h.m(f); k = F['lens', 0].evaluate(f) / 36; sy = F['shift_y', 0].evaluate(f); row = []
            for u, v in ((0, 0), (1, 0), (1, 1), (0, 1)): p = M @ Vector(((u - .5) * SCREEN[0], (.5 - v) * SCREEN[1], .00012)); row.append((.5 + p.x / -p.z * k, .5 - (p.y / -p.z * k - sy) * 16 / 9) if p.z < -.01 else (9, 9))
            rows.append(row)
        out[q] = rows
    return out

def build(id, layer, q):
    n = N[id]; t = time.time(); R = Room(cars=False); plate = id; blank = f'{FILM}/plates/phone-mia/{id}'; RECT.clear(); HELD.clear()
    R.shot(id, n, tv=f'{FILM}/plates/tv/{plate}', phones={p: f'{FILM}/plates/phone-{p}/{plate}' if p in WHO[id] else blank for p in PLAYERS})
    SHOTS[id](R, n); settings(q); sc = R.scene; mine = {p: [o for o in R.phones[p].root.children_recursive if o.type == 'MESH'] for p in WHO[id]}; cy = sc.cycles
    cy.denoising_prefilter = 'FAST'; cy.adaptive_threshold = .02; cy.samples = 64 if layer == 'hands' else 128; sc.render.compositor_device = 'GPU'
    if layer == 'wall':
        for o in sum(mine.values(), []): o.visible_camera = False
        rect = RECT[-(n + 2):][1:-1]; still = {f: rect[f] for f in CUTS.get(id, (0,))}; glass = corners(R, n)          # camera() asks for -1 .. n
        os.makedirs(HERE + '/wall', exist_ok=True); json.dump(dict(still=still, rect=rect, glass=glass, keys=KEYS.get(id, {}), cuts=[0, C1, C3]), open(f'{HERE}/wall/{id}.json', 'w'))
    else:
        for o in sc.objects: o.visible_camera = False
        sc.render.film_transparent = True; alpha(R)
    print(f'[shot] {id} {layer} built {time.time() - t:.1f}s', flush=True); return R, mine

def alpha(R):
    """Instead of compose(): the hands alone with alpha, their glass black, and a mask of the glass as a file of its own (R.mask)."""
    for p in R.phones.values():
        o = next(x for x in p.screen.tree.nodes if x.type == 'OUTPUT_AOV'); s = o.inputs['Color']
        for l in list(s.links): p.screen.tree.links.remove(l)
        s.default_value = (1, 1, 1, 1)
    sc = R.scene; g = sc.compositing_node_group; g.nodes.clear(); N_, link = g.nodes.new, g.links.new; rl = N_('CompositorNodeRLayers'); rl.scene = sc
    def key(src, how): k = N_('CompositorNodePremulKey'); k.inputs['Type'].default_value = how; link(src, k.inputs[0]); return k.outputs[0]
    def display(src, view, invert): c = N_('CompositorNodeConvertToDisplay'); c.view_settings.view_transform = view; c.inputs['Invert'].default_value = invert; link(src, c.inputs[0]); return c.outputs[0]
    im = display(display(key(rl.outputs['Image'], 'To Straight'), 'Khronos PBR Neutral', False), 'Standard', True)
    st = N_('CompositorNodeSetAlpha'); st.inputs['Type'].default_value = 'Replace Alpha'; link(im, st.inputs[0]); link(rl.outputs['Alpha'], st.inputs['Alpha']); link(key(st.outputs[0], 'To Premultiplied'), N_('NodeGroupOutput').inputs[0])
    m = R.mask = N_('CompositorNodeOutputFile'); m.format.media_type = 'IMAGE'; m.format.file_format = 'PNG'; m.format.color_mode = 'BW'; m.file_output_items.new('RGBA', 'mask'); link(rl.outputs['screen'], m.inputs[0])
    sc.render.image_settings.color_mode = 'RGBA'

def border(R, mine):
    """Only the part of the frame the hands are in. False: they are not in it."""
    from bpy_extras.object_utils import world_to_camera_view as see
    sc = R.scene; dg = bpy.context.evaluated_depsgraph_get(); P = [see(sc, R.cam, o.matrix_world @ Vector(c)) for o in mine for e in [o.evaluated_get(dg)] for c in e.bound_box]
    r = sc.render; x0, x1, y0, y1 = min(p.x for p in P), max(p.x for p in P), min(p.y for p in P), max(p.y for p in P); m = .01
    if x1 < 0 or x0 > 1 or y1 < 0 or y0 > 1: return False
    r.use_border, r.use_crop_to_border = True, False; r.border_min_x, r.border_max_x, r.border_min_y, r.border_max_y = (min(1, max(0, v)) for v in (x0 - m, x1 + m, y0 - m, y1 + m)); return True

T0 = time.time()
def main():
    """Several jobs in one turn at the lock: job + job; a job is `wall|hands [preview|final] <clip> [--frames 0,50: not KEYS] [--samples n] [--redo]`. After --minutes no new frame is started; what exists is left alone."""
    a = sys.argv[sys.argv.index('--') + 1:]; job = []
    for x in a + ['+']:
        if x == '+': run(job); job = []
        else: job.append(x)
def run(a):
    o = dict(minutes=4.5, frames=None, samples=None, redo=False); layer = a.pop(0); q = 'final'
    while a:
        x = a.pop(0)
        if x in SIZES: q = x
        elif x == '--redo': o['redo'] = True
        elif x.startswith('--'): o[x[2:]] = a.pop(0)
        else: id = x
    late = lambda: time.time() - T0 > float(o['minutes']) * 60; only_ = [int(v) for v in o['frames'].split(',')] if o['frames'] else None
    todo = [(None, f, f'{HERE}/wall/{id}-{f}.png') for f in only_ or CUTS.get(id, (0,))] if layer == 'wall' else [(w, f, f'{HERE}/hands/{id}/{w}-{f:05d}.png') for w, k in KEYS[id].items() for f in ([f for f in only_ if len(k) > 1] or k[:1] if only_ else k)]
    todo = [x for x in todo if o['redo'] or not os.path.exists(x[2]) or layer == 'wall' and not os.path.exists(f'{HERE}/wall/{id}.json')]
    if not todo or late(): return
    R, mine = build(id, layer, q); os.makedirs(os.path.dirname(todo[0][2]), exist_ok=True); sc = R.scene; seen = None
    if o['samples']: sc.cycles.samples = int(o['samples'])
    for w, f, name in todo:
        if late(): print(f'[time] {id} stops before {w} {f}', flush=True); return
        t = time.time(); sc.frame_set(f)
        if layer == 'hands':
            if w != seen:
                for q_, l in mine.items():
                    for x in l: x.visible_camera = q_ == w; x.hide_render = q_ != w          # neighbours would darken each other where the gloves touch
                seen = w
            if not border(R, mine[w]): continue
            tmp = f'{HERE}/hands/{id}/m-{w}-{f}'; shutil.rmtree(tmp, ignore_errors=True); os.makedirs(tmp); R.mask.directory = tmp; R.mask.file_name = 'm'
        sc.render.filepath = name + '.part.png'; bpy.ops.render.render(write_still=True)
        if layer == 'hands': os.replace(glob.glob(tmp + '/*.png')[0], name[:-4] + '-glass.png'); shutil.rmtree(tmp)
        os.replace(name + '.part.png', name); print(f'[{layer}] {id} {w or ""} {f} {time.time() - t:.1f}s', flush=True)

if __name__ == '__main__': main()
