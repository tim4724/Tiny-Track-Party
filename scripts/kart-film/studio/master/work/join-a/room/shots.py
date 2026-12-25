# The five clips in the living room. From the repo root, through the lock:
#   scratch/studio/lock.sh blender blender -b --factory-startup --python-exit-code 1 -P scratch/studio/crew-join/room/shots.py -- [preview|final|uhd] join-a ...
#       [--step 2] [--range 0:120] [--frames 0,50] [--skip] [--samples 12] [--scale 50] [--out dir]
# Two layers, put together by ../comp.py: `wall` = one still per camera (CUTS), the room lit and shadowed by hands no camera sees; `hands` = one phone and its gloves,
# lit by the room, with alpha and a mask of its glass, at KEYS only: a held phone is a flat rigid thing, comp.py carries it from key to key by its four corners,
# which are known in every frame, and lays the plate on the glass. Nothing else in the room moves.
# Frame n of a clip shows plate n on every screen and is made by comp.py from room/hands/<clip>/<who>-0000n.png, room/wall/<clip>-<frame>.png and room/wall/<clip>.json (where the TV and the phones are in every frame).
import sys, os, json, time, glob, shutil
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from lib import *
from rig import *

OUT = os.environ.get('JA_OUT', HERE)          # 4K master: tests write elsewhere
SOFT = (1, .95, .88); GLASS = TV_AT[1] - .002
N = {'join-a': 400, 'join-b': 400, 'steer-a': 390, 'steer-b': 360, 'steer-c': 384, 'finder': 1}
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
def solo(R, n, id, who, view, at, deg, pitch=24, seed=6, soft=.09):
    """One phone under its kart, both big. Thumbs lie still: only the tilt can be what turns the kart."""
    only(R, who); phone(R.phones[who], n, Held(drive(steering(id, who, soft), at, pitch, 0, deg), seed=seed, live=.5)); hand_light(R, at)
    camera(R, n, view if callable(view) else lambda f: view.cam())

def steer_a(R, n):
    """S-bend: left, level, right."""
    V = View(.64, v=.335); solo(R, n, 'steer-a', 'mia', lambda f: View(.64 + .012 * f / n, v=.335).cam(), V.at(.5, .835, .30), 17.5)

def steer_b(R, n):
    """Straight, one long right bend, straight. We come a little closer as he goes in."""
    V = View(.66, v=.345); solo(R, n, 'steer-b', 'theo', lambda f: View(.62 + .04 * ease(f, 0, 250, 'io'), v=.325 + .02 * ease(f, 0, 250, 'io')).cam(), V.at(.5, .855, .32), 15, seed=9)

def steer_c(R, n):
    """The bar on the phone's glass first, close; then back until the TV's bar and the kart are there too."""
    A = View(.64, v=.335); at = A.at(.5, .845, .325)
    def cam(f):
        e = ease(f, 52, 130); d = .23 * (1 - e) + (BODY[0] * 30 / 36 / .325) * e; D = GLASS - (at[1] - d)
        w = TV_SIZE[0] * 30 / 36 / D; V = View(w, v=.335); vp = .665 * (1 - e) + .845 * e         # where the phone stands in the frame; low at first, so that the TV's own bar is over it from the start
        c = V.cam(); c['shift'] = (at[2] - V.z) / (d * 20.25 / 30) - .5 + vp; c['fstop'] = math.exp(math.log(9) * (1 - e) + math.log(32) * e)
        RECT[-1] = (w, .5, c['shift'] + .5 - (TV_AT[2] - V.z) / D * 30 / 20.25); c['focus'] = c['loc'] + Vector((0, d + .2 * e, 0)); return c
    solo(R, n, 'steer-c', 'mia', cam, at, 14.5)

# ---- joining -----------------------------------------------------------------
P = json.load(open(f'{FILM}/plates/join.json'))
def tap(J, u=.86, v=.665):
    """The right thumb comes over and presses Join race."""
    p = J['press']; away = (.93, .86, 9)
    return T((0, away), (p - 34, away), (p - 12, (u, v - .02, 17)), (p - 7, (u, v - .02, 16)), (p, (u, v, -.7), 'i2'), (J['up'], (u, v, -.7)), (J['up'] + 26, away))
def level(loc, pitch=0, tilt=0, yaw=0): return dict(loc=np.array(loc, float), pitch=pitch, tilt=tilt, yaw=yaw)
def between(a, b, e): return {k: a[k] * (1 - e) + b[k] * e for k in a}

A1, A2 = 138, 212          # join-a: where it cuts
def join_a(R, n):
    """Phone up, the code in its camera; her name, Join race; and her kart is on the TV."""
    only(R, 'mia'); J = P['join-a']; p = R.phones['mia']
    V1 = View(.80, u=.47, v=.47); up = level(V1.at(.655, .665, .47), 7, 0, 0); low = level(V1.at(.70, 1.30, .47), 26, 5, 0)
    M = (0, -.36, .775)
    V3 = View(.84, u=.5, v=.41); end = level(V3.at(.775, .90, .36), 24, -4, 0)
    def base(f):
        if f < A1: return between(low, up, ease(f, 6, 58))
        if f < A2: g = ease(f, J['press'] - 3, J['press'] + 8) * (1 - ease(f, J['press'] + 8, J['press'] + 34, 'io')); return level((M[0], M[1], M[2] - .002 * g), 42 + .8 * g, 1.5, 1)
        return end
    phone(p, n, Held(base, seed=8, live=.6), right=tap(J)); during(hand_light(R, up['loc']), -1, A1); during(hand_light(R, M, .35), A1, A2); during(hand_light(R, end['loc']), A2, n)
    def cam(f):
        if f < A1: return View(.80 + .02 * f / A1, u=.47, v=.47, focus=.5).cam()
        if f < A2: RECT.append(None); return dict(loc=Vector((-.010, -.665, .975)), look=Vector((.002, -.345, .783)), lens=47, fstop=20, focus=Vector((0, -.36, .775)), shift=0)
        return View(.84 + .03 * ease(f, A2, n, 'io'), u=.5, v=.41).cam()
    camera(R, n, cam)

def join_b(R, n):
    """Three are in; the fourth holds up his phone, joins, and all four seats are taken. One take."""
    for o in bpy.data.objects['tree'].children_recursive: o.hide_render = True          # the frame would leave a crumb of its stool at the right edge
    bpy.data.objects['set-windmill'].location.x -= .37          # as in finder(): not half behind the curtain
    for o in bpy.data.objects:
        if o.name.startswith('cloud'): o.hide_render = True          # the frame's top edge would cut it
    J = P['join-b']; V = View(.66, v=.352); lie = level(V.at(.735, 1.32, .34), 34, 6, 0); up = level(V.at(.750, .575, .43), 7, 0, 0); end = level(V.at(.76, .865, .315), 24, -1.5, 0)
    def base(f): return between(between(lie, up, ease(f, 10, 60)), end, ease(f, J['page'] + 6, J['page'] + 56))
    phone(R.phones['leo'], n, Held(base, seed=17, live=.6), right=tap(J)); hand_light(R, up['loc']); hand_light(R, end['loc'])
    for i, (q, u, t) in enumerate((('mia', .085, 2), ('theo', .262, -2), ('ava', .438, 1.5))):
        s = level(V.at(u, .872 + .012 * (i % 2), .138), 26, t, 4 - 4 * i); phone(R.phones[q], n, Held(lambda f, s=s: s, seed=30 + 7 * i, live=.8)); hand_light(R, s['loc'], .5)
    camera(R, n, lambda f: V.cam())

FINDER = 1.75, (.120, .300)           # metres of wall the camera's picture is cut from; the code's place on the TV
def finder(R, n):
    """The wall as a phone's camera sees it, without anybody: viewfinder.py puts the TV's picture and the frame over it."""
    bpy.data.objects['set-windmill'].location.x -= .37          # clear of the window's middle bar: a red scrap beside it reads as dirt on the phone
    only(R); W, (a, b) = FINDER; w = TV_SIZE[0] / W; x = TV_AT[0] + (a - .5) * TV_SIZE[0]; z = TV_AT[2] + (.5 - b) * TV_SIZE[1]
    camera(R, n, lambda f: View(w, u=.5 - (a - .5) * w, v=.5 - (b - .5) * w, z=z, lens=26, fstop=16, focus=2).cam())

SHOTS = {'steer-a': steer_a, 'steer-b': steer_b, 'steer-c': steer_c, 'join-a': join_a, 'join-b': join_b, 'finder': finder}
WHO = {'steer-a': ['mia'], 'steer-b': ['theo'], 'steer-c': ['mia'], 'join-a': ['mia'], 'join-b': ['mia', 'theo', 'ava', 'leo'], 'finder': []}

CUTS = {'join-a': (0, A1, A2), 'steer-c': (383,)}                    # the frames whose camera takes the still; everything after is a zoom into it
def every(*parts): return sorted({f for a, b, k in parts for f in [*range(a, b, k), b - 1]})
KEYS = {'join-a': {'mia': every((0, 60, 3), (60, A1, 9), (A1, 150, 6), (150, A2, 1), (A2, 222, 1), (A2, 400, 14))},          # 4K master: 213 .. 221 as well, the thumb is still on its way back there and stood double
        'join-b': {'leo': every((9, 60, 3), (60, 118, 9), (118, 160, 3), (160, 232, 1), (232, 400, 14)), 'mia': [100], 'theo': [100], 'ava': [100]},
        **{id: {w: every((0, N[id], 5))} for id, w in (('steer-a', 'mia'), ('steer-b', 'theo'), ('steer-c', 'mia'))}}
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
    n = N[id]; t = time.time(); R = Room(cars=False); plate = 'join-a' if id == 'finder' else id; blank = f'{FILM}/plates/phone-mia/join-b'; RECT.clear(); HELD.clear()
    blank = f'{FILM}/plates/blank'; R.shot(id, n, tv=blank, phones={p: blank for p in PLAYERS})
    SHOTS[id](R, n); settings(q); sc = R.scene; mine = {p: [o for o in R.phones[p].root.children_recursive if o.type == 'MESH'] for p in WHO[id]}; cy = sc.cycles
    cy.denoising_prefilter = 'FAST'; cy.adaptive_threshold = .04; cy.samples = 24 if layer == 'hands' else 48; sc.render.compositor_device = 'GPU'
    if layer == 'wall':
        for o in sum(mine.values(), []): o.visible_camera = False
        rect = RECT[-(n + 2):][1:-1]; still = {f: rect[f] for f in CUTS.get(id, (0,))}; glass = corners(R, n)          # camera() asks for -1 .. n
        if id == 'steer-c': V = View(.50, v=.25, lens=30 * .50 / .64); camera(R, n, lambda f: V.cam()); still = {383: (V.w, V.u, V.v)}          # it looks lower at first: a wider still from the same place
        os.makedirs(OUT + '/wall', exist_ok=True); json.dump(dict(still=still, rect=rect, glass=glass, keys=KEYS.get(id, {}), cuts=CUTS['join-a'] if id == 'join-a' else [0]), open(f'{OUT}/wall/{id}.json', 'w'))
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
# 164 .. 211: only the right thumb moves on the phone. These keys are rendered whole, in the others only the thumb's part of the frame (CROP), and fill.py lays it on the hands carried over from the two whole keys beside it.
WHOLE = (173, 182, 185, 188, 191, 194, 199, 205, 211); CROP = (1180 / 1920, 1800 / 1920, 565 / 1080, 990 / 1080)          # x, x, y, y from the top left
def main():
    """Several jobs in one turn at the lock: job + job; a job is `wall|hands [preview|final] <clip> [--frames 0,50: not KEYS] [--samples n] [--redo]`. After --minutes no new frame is started; what exists is left alone."""
    a = sys.argv[sys.argv.index('--') + 1:]; job = []
    for x in a + ['+']:
        if x == '+': run(job); job = []
        else: job.append(x)
def run(a):
    o = dict(minutes=5.5, frames=None, samples=None, redo=False, crop=False); layer = a.pop(0); q = 'final'
    while a:
        x = a.pop(0)
        if x in SIZES: q = x
        elif x in ('--redo', '--crop'): o[x[2:]] = True
        elif x.startswith('--'): o[x[2:]] = a.pop(0)
        else: id = x
    late = lambda: time.time() - T0 > float(o['minutes']) * 60; only_ = [int(v) for v in o['frames'].split(',')] if o['frames'] else None
    todo = [(None, f, f'{OUT}/wall/{id}-{f}.png') for f in only_ or CUTS.get(id, (0,))] if layer == 'wall' else [(w, f, f'{OUT}/hands/{id}/{w}-{f:05d}.png') for w, k in KEYS[id].items() for f in ([f for f in only_ if len(k) > 1] or k[:1] if only_ else [f for f in k if f <= 324 and (f < 164 or f > 211 or (f in WHOLE) != o['crop'])])]          # the master needs frames 4 .. 315
    if o['crop']: todo = [(w, f, p.replace('/hands/', '/crop/')) for w, f, p in todo if 164 <= f <= 211]
    todo = [x for x in todo if o['redo'] or not os.path.exists(x[2]) or layer == 'wall' and not os.path.exists(f'{OUT}/wall/{id}.json')]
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
            if o['crop']: r = sc.render; r.border_min_x, r.border_max_x, r.border_min_y, r.border_max_y = CROP[0], CROP[1], 1 - CROP[3], 1 - CROP[2]
            tmp = f'{OUT}/hands/{id}/m-{w}-{f}'; shutil.rmtree(tmp, ignore_errors=True); os.makedirs(tmp); R.mask.directory = tmp; R.mask.file_name = 'm'
        sc.render.filepath = name + '.part.png'; bpy.ops.render.render(write_still=True)
        if layer == 'hands': os.replace(glob.glob(tmp + '/*.png')[0], name[:-4] + '-glass.png'); shutil.rmtree(tmp)
        os.replace(name + '.part.png', name); print(f'[{layer}] {id} {w or ""} {f} {time.time() - t:.1f}s', flush=True)

if __name__ == '__main__': main()
