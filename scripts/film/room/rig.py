# Animation helpers for shots.py: tracks, springs, hand-held noise, and a bake that writes one linear key per frame
# (so motion blur and layered motion come out exactly as computed).
import math, json, random, zlib
import bpy, numpy as np
from mathutils import Vector, Matrix, Euler, Quaternion
import lib
from lib import SCREEN, FILM, curves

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

def ring(f, f0, period, half):
    """A struck spring: 0 before f0, first swing +1-ish, halves every `half` frames."""
    x = f - f0
    return 0.0 if x <= 0 else math.sin(2 * math.pi * x / period) * .5 ** (x / half)
def bump(f, f0, up, down):
    """0 -> 1 in `up` frames, then dies away."""
    x = f - f0
    return 0.0 if x <= 0 else x / up if x < up else .5 ** ((x - up) / down)
def wob(f, seed, hz=.5):
    t = f / 24 * hz * 2 * math.pi; s = seed * 7.13
    return (math.sin(t + s) + .6 * math.sin(t * 1.73 + 2.1 * s) + .35 * math.sin(t * 2.9 + .7 * s)) / 1.6
def shake(f, hits, seed=0):
    """Camera kicked at frames: hits = [(frame, size, half life)] -> (x, y, z) noise"""
    k = sum(a * .5 ** ((f - g) / h) for g, a, h in hits if f >= g)
    return np.array([k * math.sin(f * w + seed + i) for i, w in enumerate((2.3, 1.9, 2.7))])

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
def steering(id, who, n, stiff=.42, damp=.62):
    """The plate's steering, followed by hands with a little weight: about a frame late, a touch of overshoot."""
    s = TEL[id][who]; x = s[0] - (s[1] - s[0]); v = s[1] - s[0]; out = {}
    for f in range(-1, n + 1):
        t = s[min(max(f, 0), len(s) - 1)]
        for _ in range(2): v = v * (1 - damp / 2) + (t - x) * stiff / 2; x += v / 2 * 1.6
        out[f] = x
    return out

class Held:
    """state(f) -> dict(loc, tilt, pitch, yaw) of a phone; adds the breathing. at() gives world points on it."""
    def __init__(s, base, seed=0, live=1.0, tremor=0.0):
        s.base, s.seed, s.live, s.tremor = base, seed, live, tremor; s.memo = {}
    def __call__(s, f):
        if f in s.memo: return s.memo[f]
        st = dict(tilt=0, pitch=30, yaw=0); st.update(s.base(f)); k, q = s.live, s.seed
        br = math.sin(2 * math.pi * f / 24 * .30 + q)
        t = s.tremor
        st['loc'] = Vector(np.array(st['loc'], float) + np.array([.0011 * wob(f, q + 1, .33), .0010 * wob(f, q + 2, .28), .0022 * br + .0008 * wob(f, q + 3, .6)]) * k
                           + np.array([.00022 * wob(f, q + 8, 7.3), 0, .0003 * wob(f, q + 9, 8.1)]) * t)
        st['tilt'] = float(st['tilt'] + k * (.55 * wob(f, q + 4, .37)) + t * .10 * wob(f, q + 7, 7.7)); st['pitch'] = float(st['pitch'] + k * (.6 * br * .5 + .4 * wob(f, q + 5, .4))); st['yaw'] = float(st['yaw'] + k * .5 * wob(f, q + 6, .31))
        s.memo[f] = st; return st
    def m(s, f):
        st = s(f)
        return Matrix.Translation(st['loc']) @ Euler((math.radians(90 - st['pitch']), 0, math.radians(st['yaw']))).to_matrix().to_4x4() @ Matrix.Rotation(-math.radians(st['tilt']), 4, 'Z')
    def at(s, f, u=.5, v=.5, lift=0.0):
        return s.m(f) @ Vector(((u - .5) * SCREEN[0], (.5 - v) * SCREEN[1], lift / 1000))

def drive(id, who, n, loc, pitch, yaw=0, deg=30, more=None):
    """Hands steering from the telemetry: they turn about a point below the phone and lean into it."""
    s = steering(id, who, n)
    def at(f):
        a = s[min(max(f, -1), n)] * deg; r = math.radians(a)
        st = dict(loc=np.array(loc, float) + np.array([.055 * math.sin(r), -.012 * abs(math.sin(r)), -.055 * (1 - math.cos(r))]), tilt=a, pitch=pitch + 3 * abs(math.sin(r)), yaw=yaw - .16 * a)
        for k, v in (more(f) if more else {}).items(): st[k] = st[k] + (np.array(v, float) if k == 'loc' else v)
        return st
    return at

def phone(p, n, held, left=None, right=None, loose=None, squash=None):
    """Bake a phone, its thumbs ((u, v, lift) tracks) and a squash of the left / right pad (f -> 0..1)."""
    F = list(range(-1, n + 1)); st = [held(f) for f in F]
    p.root.rotation_mode = 'XYZ'
    bake(p.root, 'location', F, [s['loc'] for s in st])
    bake(p.root, 'rotation_euler', F, [(math.radians(90 - s['pitch']), 0, math.radians(s['yaw'])) for s in st])
    bake(p.wheel, 'rotation_euler', F, [(0, 0, -math.radians(s['tilt'])) for s in st])
    for side, tr, h in (('left', left, p.left), ('right', right, p.right)):
        sd = held.seed + (3 if side == 'left' else 11)
        rest = np.array(lib.THUMB[side]['rest'] if side == 'right' else lib.THUMB[side]['rest'], float)
        qs = [[], [], []]
        for f in F:
            t = np.array(tr(f), float) if tr else rest
            free = min(1, max(0, t[2] / 6)); k = held.live; sh = held.tremor
            t = t + free * np.array([.006 * k * wob(f, sd, .42) + .0022 * sh * wob(f, sd + 4, 6.9), .010 * k * wob(f, sd + 1, .5) + .004 * sh * wob(f, sd + 5, 8.3), 1.0 * k * wob(f, sd + 2, .45) + .55 * sh * wob(f, sd + 6, 7.6)])
            for i, q in enumerate(h.solve(tuple(t))):
                if qs[i] and qs[i][-1].dot(q) < 0: q.negate()
                qs[i].append(q)
        for i in range(3): bake(h.arm.pose.bones['b%d' % (i + 1)], 'rotation_quaternion', F, qs[i], owner=h.arm)
        if squash and side in squash:
            sq = squash[side]; bake(h.arm.pose.bones['b3'], 'scale', F, [(1 + .10 * sq(f), 1 + .10 * sq(f), 1 - .22 * sq(f)) for f in F], owner=h.arm)
        if loose and side in loose:     # the hand lags on the phone: degrees about its own middle
            bake(h.root, 'rotation_euler', F, [[math.radians(v) for v in loose[side](f)] for f in F])

# ---- camera ------------------------------------------------------------------

def camera(R, n, fn, hand=1.0, seed=0, off=0):
    """fn(f) -> dict(loc, look, lens, fstop, focus, roll); hand = how much of an operator holds it (1 = shoulder); off = where this shot starts in its take."""
    ks = []
    for f in range(-1, n + 1):
        k = dict(fn(f)); hd = hand(f + off) if callable(hand) else hand; d = (Vector(k['look']) - Vector(k['loc'])).length
        k['loc'] = Vector(k['loc']) + Vector((wob(f + off, seed + 1, .31), wob(f + off, seed + 2, .27), wob(f + off, seed + 3, .39))) * .0045 * hd
        k['look'] = Vector(k['look']) + Vector((wob(f + off, seed + 4, .43), 0, wob(f + off, seed + 5, .37))) * d * .0045 * hd
        k['roll'] = k.get('roll', 0) + .25 * hd * wob(f + off, seed + 6, .29); k['focus'] = Vector(k.get('focus', k['look']))
        ks.append((f, k))
    return R.camera(ks, ease=False)

def energy(light, n, fn):
    F = range(-1, n + 1); bake(light.data, 'energy', F, [max(0, fn(f)) for f in F])
def power(screen, n, fn):
    F = list(range(-1, n + 1)); o = screen.power.outputs[0]
    for f in F: screen.key_power(f, fn(f))
def rnd(name): return random.Random(zlib.crc32(name.encode()))
