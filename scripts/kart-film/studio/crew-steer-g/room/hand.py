# The glove hand: one implicit surface (swept ellipses, smooth unions), meshed by
# surface nets and projected back on the field, so there is no joint to see.
# Everything is the LEFT hand in phone space, millimetres: x right along the long
# side, y up the screen, z out of the glass toward the player, glass at z = 0.
# The right hand is its mirror.
import numpy as np

V = lambda *a: np.array(a, float)

# ---- the field ---------------------------------------------------------------

def curve(ctrl, n=28):
    """Catmull-Rom through control rows (x, y, z, ...any radii)."""
    c = np.array(ctrl, float)
    c = np.vstack([2 * c[0] - c[1], c, 2 * c[-1] - c[-2]])
    out = []
    k = len(c) - 3
    for t in np.linspace(0, k, n):
        i = min(int(t), k - 1); u = t - i
        a, b, d, e = c[i:i + 4]
        out.append(.5 * (2 * b + (d - a) * u + (2 * a - 5 * b + 4 * d - e) * u * u + (3 * b - 3 * d + e - a) * u ** 3))
    return np.array(out)

def sweep(p, cv, normal=None):
    """Signed distance to a tube along cv (x, y, z, r across, r along normal). Returns d, s in 0..1."""
    best = np.full(len(p), 1e9); par = np.zeros(len(p)); q = np.zeros((len(p), 3)); rr = np.zeros((len(p), 2)); tt = np.zeros((len(p), 3))
    m = len(cv) - 1
    for i in range(m):
        a, b = cv[i], cv[i + 1]
        ab = b[:3] - a[:3]
        u = np.clip((p - a[:3]) @ ab / (ab @ ab), 0, 1)
        c = a[:3] + u[:, None] * ab
        v = p - c
        r = a[3] + u * (b[3] - a[3])
        d = np.linalg.norm(v, axis=1) - r
        w = d < best
        best[w] = d[w]; par[w] = (i + u[w]) / m; q[w] = v[w]
        rr[w] = (a[3:5] + u[:, None] * (b[3:5] - a[3:5]))[w]; tt[w] = ab / np.linalg.norm(ab)
    if normal is None:
        return best, par
    n = normal - (tt @ normal)[:, None] * tt
    n /= np.linalg.norm(n, axis=1)[:, None]
    qn = (q * n).sum(1); qr = q - qn[:, None] * n
    lr = np.linalg.norm(qr, axis=1)
    k0 = np.sqrt((lr / rr[:, 0]) ** 2 + (qn / rr[:, 1]) ** 2) + 1e-9
    k1 = np.sqrt((lr / rr[:, 0] ** 2) ** 2 + (qn / rr[:, 1] ** 2) ** 2) + 1e-9
    return k0 * (k0 - 1) / k1, par

def ellipsoid(p, c, r, axes=np.eye(3)):
    q = (p - c) @ axes.T
    k0 = np.linalg.norm(q / r, axis=1) + 1e-9
    k1 = np.linalg.norm(q / (r * r), axis=1) + 1e-9
    return k0 * (k0 - 1) / k1

def smin(a, b, k):
    h = np.maximum(k - np.abs(a - b), 0) / k
    return np.minimum(a, b) - h * h * h * k / 6

# ---- the anatomy -------------------------------------------------------------

J = [V(-106, -38, 3), V(-88, -28, 19), V(-60, -14, 25)]      # thumb joints: base, knuckle, last
TIP = V(-35, -3, 17)
THUMB = curve([(*(J[0] + V(-6, -6, -4)), 18, 17), (*J[0], 18, 17), (*J[1], 15.2, 14), (*J[2], 12.8, 11),
               (*(J[2] * .45 + TIP * .55 + V(0, 0, -1.2)), 14.8, 11.0), (*(TIP + V(0, 0, 1.2)), 13.4, 9.2)], 44)
N_THUMB = V(.18, .10, 1)                                      # the nail side
PAD = TIP + V(1.5, .6, -8.4)                               # what touches the glass
WRIST = V(-121, -58, 2); ARM = V(-.62, -.74, .26) / np.linalg.norm(V(-.62, -.74, .26))

FINGERS = [
    curve([(-104, 12, -8, 12, 12), (-99, 30, -14, 12.2, 12), (-80, 37.5, -19, 11.6, 11.6), (-58, 37, -20, 11.2, 11), (-43, 34, -19.5, 10.8, 10.4)], 30),
    curve([(-106, -4, -10, 12, 12), (-101, 9, -19, 12.4, 12), (-78, 12, -22, 11.8, 11.6), (-52, 12, -21.5, 11.4, 11), (-34, 11, -20.4, 11, 10.6)], 30),
    curve([(-108, -20, -8, 12, 12), (-101, -14, -19, 12.2, 12), (-80, -13, -22, 11.6, 11.4), (-56, -12, -21.5, 11.2, 11), (-41, -12, -20.2, 10.6, 10.4)], 30),
]

def seam(p):
    """Where the stitched seam runs: mm off its line (0 on it, one lap round the thumb) and mm along it."""
    c = THUMB; best = np.full(len(p), 1e9); off = np.zeros(len(p)); run = np.zeros(len(p))
    L = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(c[:, :3], axis=0), axis=1))])
    for i in range(len(c) - 1):
        ab = c[i + 1, :3] - c[i, :3]; l = np.linalg.norm(ab); t = ab / l
        n = N_THUMB - (t @ N_THUMB) * t; n /= np.linalg.norm(n)
        x = (p - c[i, :3]) @ t; lo = -1e9 if i == 0 else 0; hi = 1e9 if i == len(c) - 2 else l
        q = p - c[i, :3] - np.clip(x, 0, l)[:, None] * t
        d = np.linalg.norm(q, axis=1); w = d < best - 1e-6
        best[w] = d[w]; off[w] = ((p - c[i, :3]) @ n - 4.2)[w]; run[w] = (L[i] + np.clip(x, lo, hi))[w]
    return off, run

def field(p):
    f = None
    for c in FINGERS:
        d, _ = sweep(p, c)
        f = d if f is None else smin(f, d, 3.0)
    palm = ellipsoid(p, V(-104, -8, -5), V(20, 37, 19))
    heel = sweep(p, curve([(-104, -22, -2, 22, 20), (-113, -44, 0, 21, 20), (*WRIST, 19, 19), (*(WRIST + ARM * 16), 20, 20)], 16))[0]
    palm = smin(palm, heel, 16)
    web = sweep(p, curve([(-94, 27, -17, 11, 11), (-93, 10, -18, 12, 12), (-94, -10, -18, 11, 11)], 10))[0]   # no daylight between the fingers
    palm = smin(palm, web, 6)
    th, s = sweep(p, THUMB, N_THUMB)
    rest = smin(palm, f, 13)
    whole = smin(rest, th, 9)
    return whole, th, rest, s

# ---- surface nets ------------------------------------------------------------

def mesh(fn, lo, hi, h):
    ax = [np.arange(lo[i], hi[i] + h, h) for i in range(3)]
    n = [len(a) for a in ax]
    P = np.stack(np.meshgrid(*ax, indexing='ij'), -1).reshape(-1, 3)
    D = np.concatenate([fn(P[i:i + 200000]) for i in range(0, len(P), 200000)]).reshape(n)
    ins = D < 0
    c = np.zeros([k - 1 for k in n], int)
    for i in (0, 1):
        for j in (0, 1):
            for k in (0, 1):
                c += ins[i:n[0] - 1 + i, j:n[1] - 1 + j, k:n[2] - 1 + k]
    act = (c > 0) & (c < 8)
    idx = -np.ones(act.shape, int); idx[act] = np.arange(act.sum())
    cells = np.argwhere(act)
    acc = np.zeros((len(cells), 3)); cnt = np.zeros(len(cells))
    for d in range(3):
        o = [x for x in range(3) if x != d]
        for a in (0, 1):
            for b in (0, 1):
                s = cells.copy(); s[:, o[0]] += a; s[:, o[1]] += b
                e = s.copy(); e[:, d] += 1
                da, db = D[tuple(s.T)], D[tuple(e.T)]
                w = (da < 0) != (db < 0)
                t = np.where(w, da / np.where(w, da - db, 1), 0)
                pt = s.astype(float); pt[:, d] += t
                acc[w] += pt[w]; cnt[w] += 1
    v = lo + acc / cnt[:, None] * h
    faces = []
    for d in range(3):
        o1, o2 = (d + 1) % 3, (d + 2) % 3
        sl0 = [slice(None)] * 3; sl1 = [slice(None)] * 3
        sl0[d] = slice(0, -1); sl1[d] = slice(1, None)
        A, B = ins[tuple(sl0)], ins[tuple(sl1)]
        e = np.argwhere(A != B)
        flip = A[tuple(e.T)]
        def cell(a, b):
            q = e.copy(); q[:, o1] -= a; q[:, o2] -= b
            return idx[tuple(q.T)]
        f = np.stack([cell(1, 1), cell(0, 1), cell(0, 0), cell(1, 0)], 1)
        f[~flip] = f[~flip][:, ::-1]
        faces.append(f)
    F = np.concatenate(faces)
    # relax the net along the surface, back onto the field each time: even quads, true curvature
    E = np.concatenate([F[:, [0, 1]], F[:, [1, 2]], F[:, [2, 3]], F[:, [3, 0]]])
    def project(v, it=2):
        for _ in range(it):
            g = grad(fn, v)
            v = v - fn(v)[:, None] * g / np.maximum((g * g).sum(1), .2)[:, None]
        return v
    for _ in range(6):
        s = np.zeros_like(v); k = np.zeros(len(v))
        for a, b in ((0, 1), (1, 0)):
            np.add.at(s, E[:, a], v[E[:, b]]); np.add.at(k, E[:, a], 1)
        v = project(v * .4 + s / k[:, None] * .6, 1)
    return project(v), F

def grad(fn, v, e=.15):
    return np.stack([(fn(v + e * np.eye(3)[i]) - fn(v - e * np.eye(3)[i])) / (2 * e) for i in range(3)], 1)

def build(h=1.5):
    """verts (mm), quads, weights over (palm, t0, t1, t2) in the hover bind pose."""
    lo, hi = V(-165, -110, -45), V(-5, 65, 48)
    v, F = mesh(lambda p: field(p)[0], lo, hi, h)
    _, th, rest, s = field(v)
    ss = lambda a, b, x: (lambda t: t * t * (3 - 2 * t))(np.clip((x - a) / (b - a), 0, 1))
    own = ss(-7, 7, rest - th)                                # on the thumb, not on the palm or a finger
    at = lambda j: np.argmin(np.linalg.norm(THUMB[:, :3] - j, axis=1)) / (len(THUMB) - 1)
    s0, s1, s2 = at(J[0]), at(J[1]), at(J[2])
    a0 = ss(s0 - .10, s0 + .24, s); a1 = ss(s1 - .11, s1 + .11, s); a2 = ss(s2 - .10, s2 + .10, s)
    w = np.stack([1 - a0, a0 * (1 - a1), a1 * (1 - a2), a2], 1)
    w = w * own[:, None]; w[:, 0] += 1 - own
    # smooth the weights over the surface so the web of the thumb stretches softly
    E = np.concatenate([F[:, [0, 1]], F[:, [1, 2]], F[:, [2, 3]], F[:, [3, 0]]])
    for _ in range(14):
        q = np.zeros_like(w); k = np.zeros(len(v))
        for a, b in ((0, 1), (1, 0)):
            np.add.at(q, E[:, a], w[E[:, b]]); np.add.at(k, E[:, a], 1)
        w = w * .3 + q / k[:, None] * .7
    return v, F, w

# ---- the thumb solver --------------------------------------------------------

def rot(r):
    a = np.linalg.norm(r)
    if a < 1e-9: return np.eye(3)
    k = r / a; K = np.array([[0, -k[2], k[1]], [k[2], 0, -k[0]], [-k[1], k[0], 0]])
    return np.eye(3) + np.sin(a) * K + (1 - np.cos(a)) * K @ K

FLEX = np.cross(TIP - J[0], V(0, 0, 1)); FLEX /= np.linalg.norm(FLEX)   # + bends the tip into the glass

def fk(x):
    """x = base rotvec (3), knuckle flex, last flex -> joints and pad in phone space, and the rotations."""
    R0 = rot(x[:3]); R1 = R0 @ rot(-FLEX * x[3]); R2 = R1 @ rot(-FLEX * x[4])
    p1 = J[0] + R0 @ (J[1] - J[0]); p2 = p1 + R1 @ (J[2] - J[1])
    return p2 + R2 @ (PAD - J[2]), R0, R1, R2

def solve(target, flex=0.0):
    """Angles that put the pad on target (mm, phone space); flex > 0 asks for a more bent tip."""
    x = np.zeros(5)
    want = V(0, 0, 0, .10 + flex, .10 + flex); wr = V(3.0, 3.0, 5.0, 2.2, 2.6)
    def res(x):
        p, *_ = fk(x)
        return np.concatenate([(p - target) * 4, (x - want) * wr])
    for _ in range(40):
        r = res(x)
        Jm = np.stack([(res(x + 1e-4 * np.eye(5)[i]) - r) / 1e-4 for i in range(5)], 1)
        dx = np.linalg.solve(Jm.T @ Jm + 1e-3 * np.eye(5), -Jm.T @ r)
        x = x + np.clip(dx, -.3, .3)
    return x
