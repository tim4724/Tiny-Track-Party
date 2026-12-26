# Animation helpers for shots.py, at the film's 60 frames a second: eased tracks, breathing, hands that steer, and a
# bake that writes one linear key per frame. phone() and camera() print how fast everything really moves.
import math, json, os, random, zlib
import bpy, numpy as np
from mathutils import Vector, Matrix, Euler, Quaternion
import lib
from lib import SCREEN, FILM, curves

FPS = 60
EASE = {
    'lin': lambda x: x, 'io': lambda x: x * x * (3 - 2 * x), 'io5': lambda x: x ** 3 * (x * (6 * x - 15) + 10),
    'i2': lambda x: x * x, 'i3': lambda x: x ** 3, 'i4': lambda x: x ** 4,
    'o2': lambda x: 1 - (1 - x) ** 2, 'o3': lambda x: 1 - (1 - x) ** 3, 'o5': lambda x: 1 - (1 - x) ** 5,
    'back': lambda x: 1 + 2.7 * (x - 1) ** 3 + 1.7 * (x - 1) ** 2, 'hold': lambda x: 0.0 if x < 1 else 1.0,
}
def T(*keys):
    """(frame, value, how it arrives) ... -> f -> value"""
    ks = [(k[0], np.array(k[1], float), k[2] if len(k) > 2 else 'io') for k in keys]
    def at(f):
        if f <= ks[0][0]: return ks[0][1]
        for (a, u, _), (b, v, e) in zip(ks, ks[1:]):
            if f <= b: return u + (v - u) * EASE[e]((f - a) / (b - a))
        return ks[-1][1]
    return at

def S(*keys, ends=(False, False)):
    """A smooth spline through (frame, value) keys; ends: keep moving at the first / last key."""
    t = np.array([k[0] for k in keys], float); P = np.array([np.atleast_1d(np.array(k[1], float)) for k in keys]); M = np.zeros_like(P); n = len(P)
    for i in range(1, n - 1):
        a, b = (P[i] - P[i - 1]) / (t[i] - t[i - 1]), (P[i + 1] - P[i]) / (t[i + 1] - t[i])
        M[i] = (a * (t[i + 1] - t[i]) + b * (t[i] - t[i - 1])) / (t[i + 1] - t[i - 1])
    if ends[0]: M[0] = 1.5 * (P[1] - P[0]) / (t[1] - t[0]) - .5 * M[1]
    if ends[1]: M[-1] = 1.5 * (P[-1] - P[-2]) / (t[-1] - t[-2]) - .5 * M[-2]
    def at(f):
        if f <= t[0]: v = P[0] + M[0] * (f - t[0])
        elif f >= t[-1]: v = P[-1] + M[-1] * (f - t[-1])
        else:
            i = np.searchsorted(t, f, 'right') - 1; h = t[i + 1] - t[i]; u = (f - t[i]) / h
            v = (2 * u ** 3 - 3 * u * u + 1) * P[i] + (u ** 3 - 2 * u * u + u) * h * M[i] + (3 * u * u - 2 * u ** 3) * P[i + 1] + (u ** 3 - u * u) * h * M[i + 1]
        return v if len(v) > 1 else float(v[0])
    return at

def wob(f, seed, hz=.5):
    t = f / FPS * hz * 2 * math.pi; s = seed * 7.13
    return (math.sin(t + s) + .6 * math.sin(t * 1.73 + 2.1 * s) + .35 * math.sin(t * 2.9 + .7 * s)) / 1.6
def bake(o, path, F, V, owner=None):
    """One linear key per frame of F for a property of o (owner = the thing whose animation holds it)."""
    V = np.array(V, float)
    if V.ndim == 1: V = V[:, None]
    F = np.array(F, float); cur = getattr(o, path)
    setattr(o, path, tuple(V[0]) if hasattr(cur, '__len__') else float(V[0, 0]))
    o.keyframe_insert(path, frame=F[0])
    full = o.path_from_id(path); n = len(F)
    for fc in curves((owner or o.id_data).animation_data):
        if fc.data_path != full: continue
        kp = fc.keyframe_points
        if len(kp) < n: kp.add(n - len(kp))
        co = np.empty(2 * n); co[0::2] = F; co[1::2] = V[:, fc.array_index]
        kp.foreach_set('co', co); kp.foreach_set('interpolation', [1] * n); fc.update()

# ---- a held phone ------------------------------------------------------------

TEL = json.load(open(f'{FILM}/plates/telemetry.json'))
def steering(ids, who, soft=.05, lag=0.0):
    """The plates' steering, -1..1, + right, of one shot or of several that are one take -> f -> value. Softened evenly to both
    sides (soft: seconds), so it never overshoots; lag in frames, no two people steer in the same instant."""
    x = np.concatenate([TEL[i][who] for i in ([ids] if isinstance(ids, str) else ids)]); w = 40
    k = np.exp(-.5 * (np.arange(-w, w + 1) / (soft * FPS)) ** 2); y = np.convolve(np.pad(x, 2 * w, mode='reflect', reflect_type='odd'), k / k.sum(), 'same')
    return lambda f: float(np.interp(f - lag + 2 * w, np.arange(len(y)), y))

class Held:
    """state(f) -> dict(loc, tilt, pitch, yaw) of a phone; adds the breathing. at() gives world points on it."""
    def __init__(s, base, seed=0, live=1.0, off=0): s.base, s.seed, s.live, s.off = base, seed, live, off
    def __call__(s, f):
        st = dict(tilt=0, pitch=30, yaw=0); st.update(s.base(f)); k, q = s.live, s.seed
        br = math.sin(2 * math.pi * f / FPS * (.24 + .02 * (q % 4)) + q)
        st['loc'] = Vector(np.array(st['loc'], float) + k * np.array([.004 * wob(f, q + 1, .11), .003 * wob(f, q + 2, .09), .0024 * br + .002 * wob(f, q + 3, .13)]))
        for a, b, c, hz in (('tilt', .7, 4, .17), ('pitch', .6, 5, .19), ('yaw', .6, 6, .12)): st[a] = float(st[a] + k * b * wob(f, q + c, hz))
        st['pitch'] += k * .3 * br; return st
    def m(s, f):
        st = s(f)
        return Matrix.Translation(st['loc']) @ Euler((math.radians(90 - st['pitch']), 0, math.radians(st['yaw']))).to_matrix().to_4x4() @ Matrix.Rotation(-math.radians(st['tilt']), 4, 'Z')
    def at(s, f, u=.5, v=.5, lift=0.0):
        return s.m(f) @ Vector(((u - .5) * SCREEN[0], (.5 - v) * SCREEN[1], lift / 1000))

def drive(steer, loc, pitch, yaw=0, deg=11, more=None):
    """Hands steering: they turn about a point a little below the phone. deg = the tilt at full lock."""
    def at(f):
        a = steer(f) * deg; r = math.radians(a)
        st = dict(loc=np.array(loc, float) + np.array([.055 * math.sin(r), 0, -.055 * (1 - math.cos(r))]), tilt=a, pitch=pitch, yaw=yaw - .12 * a)
        for k, v in (more(f) if more else {}).items(): st[k] = st[k] + (np.array(v, float) if k == 'loc' else v)
        return st
    return at

MOVES = {}
def phone(p, n, held, left=None, right=None, slide=None):
    """Bake a phone and its thumbs ((u, v, lift) tracks). slide: f -> metres the left hand has moved along the phone."""
    F = list(range(-1, n + 1)); st = [held(f + held.off) for f in F]
    X = np.array([s['loc'] for s in st]) * 100; t = np.array([s['tilt'] for s in st]); q = [held.m(f + held.off).to_3x3() for f in F]
    turn = [math.degrees(2 * math.asin(min(1, sum((u - v).length_squared for u, v in zip(a, b)) ** .5 / 8 ** .5))) for a, b in zip(q, q[1:])]
    row = MOVES[p.name] = dict(tilt=abs(t).max(), tilt_s=abs(np.diff(t)).max() * FPS, turn_s=max(turn) * FPS, travel=np.linalg.norm(X - X[0], axis=1).max(), travel_s=np.linalg.norm(np.diff(X, axis=0), axis=1).max() * FPS)
    print(f'[moves] {p.name:5s} tilt max {row["tilt"]:.1f} deg, {row["tilt_s"]:.1f} deg/s (all axes {row["turn_s"]:.1f}); travel {row["travel"]:.1f} cm, {row["travel_s"]:.1f} cm/s', 'TOO FAST' if row['turn_s'] > 60 or row['travel_s'] > 12 else '')
    bake(p.root, 'location', F, [s['loc'] for s in st])
    bake(p.root, 'rotation_euler', F, [(math.radians(90 - s['pitch']), 0, math.radians(s['yaw'])) for s in st])
    bake(p.wheel, 'rotation_euler', F, [(0, 0, -math.radians(s['tilt'])) for s in st])
    for side, tr, h in (('left', left, p.left), ('right', right, p.right)):
        sd = held.seed + (3 if side == 'left' else 11); d = .004 * math.sin(sd * 5.1)         # everybody's thumbs lie a little differently
        rest = (.10 + d, .83 + d, 7) if side == 'left' else (.90 + d, .83 - d, 7); qs = [[], [], []]; G = F if tr else sorted({*F[::6], F[-1]})       # an idle thumb hardly moves
        for f in G:
            t = np.array(tr(f) if tr else rest, float); g = f + held.off; k = held.live * min(1, max(0, t[2] / 6))
            t = t + k * np.array([.006 * wob(g, sd, .21), .010 * wob(g, sd + 1, .24), 1.0 * wob(g, sd + 2, .2)])
            for i, q in enumerate(h.solve(tuple(t))):
                if qs[i] and qs[i][-1].dot(q) < 0: q.negate()
                qs[i].append(q)
        for i in range(3): bake(h.arm.pose.bones['b%d' % (i + 1)], 'rotation_quaternion', G, qs[i], owner=h.arm)
    if slide: bake(p.left.root, 'location', F, [(slide(f), 0, 0) for f in F])

# ---- camera ------------------------------------------------------------------

def camera(R, n, fn):
    """fn(f) -> dict(loc, look, lens, fstop, focus, shift)"""
    ks = []
    for f in range(-1, n + 1): k = dict(fn(f)); k['focus'] = Vector(k.get('focus', k['look'])); ks.append((f, k))
    P = np.array([k['loc'] for _, k in ks]) * 100; V = np.linalg.norm(np.diff(P, axis=0), axis=1) * FPS; D = [(Vector(k['look']) - Vector(k['loc'])).normalized() for _, k in ks]
    print(f'[moves] camera {V.max():.1f} cm/s, changes of speed {abs(np.diff(V)).max():.2f} cm/s a frame, turn {max(math.degrees(a.angle(b)) for a, b in zip(D, D[1:])) * FPS:.2f} deg/s')
    # where the TV's picture is in every frame (corners, shares of the frame): assemble.py lays the plate there
    w, h = lib.TV_SIZE; c = Vector(lib.TV_AT) + Vector((0, -.002, 0)); quad = {}
    for f, k in ks:
        d = (Vector(k['look']) - Vector(k['loc'])).normalized(); r = d.cross(Vector((0, 0, 1))).normalized(); u = r.cross(d); q = []
        for x, z in ((-1, 1), (1, 1), (1, -1), (-1, -1)):
            v = c + Vector((x * w / 2, 0, z * h / 2)) - Vector(k['loc']); a = k['lens'] / 36 / v.dot(d); q.append((.5 + v.dot(r) * a, .5 - v.dot(u) * a * 16 / 9 + k.get('shift', 0)))
        quad[f] = q
    os.makedirs(f'{lib.HERE}/out', exist_ok=True); json.dump(quad, open(f'{lib.HERE}/out/{R.id}.json', 'w'))
    return R.camera(ks, ease=False)
