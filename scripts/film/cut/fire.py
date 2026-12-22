"""The film's fire, drawn by conform.py over the clean plates (fx:'plate'): the rocket's flame, the blast, its sparks and smoke.

Small lit volumes (rounded puffs, no stock footage), marched in the plate's own space: px in out/<id>.json says where
the blast and the nozzle are and how big one world unit is there. The blast is driven by FILM frames since the hit
(the race runs slowly after it). Everything is seeded; a frame depends on nothing but its number and its sources.
Local space: world units round the source, x right, y up, z toward the lens. Colours are scene-linear."""
import math, cv2, numpy as np
from numba import njit, prange

# temperature -> light: deep red, orange, yellow, white
RAMP = np.float32([[0, .10, .006, .001], [.14, .42, .035, .003], [.30, .80, .105, .005], [.48, 1.08, .30, .010], [.68, 1.40, .74, .045], [.86, 1.9, 1.45, .34], [1.1, 3.4, 3.1, 1.9]])
_t = np.linspace(0, 1.1, 256); LUT = np.stack([np.interp(_t, RAMP[:, 0], RAMP[:, c]) for c in (1, 2, 3)], 1).astype(np.float32)

@njit(cache=True, parallel=True)
def _tile(pts, n, cells):
    """Round lumps that repeat: 1 in the middle of a lump, 0 in the creases between them."""
    out = np.empty((n, n, n), np.float32)
    for a in prange(n):
        for b in range(n):
            for c in range(n):
                p0, p1, p2 = a / n * cells, b / n * cells, c / n * cells; i0, i1, i2 = int(p0), int(p1), int(p2); best = 9.
                for x in range(-1, 2):
                    for y in range(-1, 2):
                        for z in range(-1, 2):
                            q = pts[(i0 + x) % cells, (i1 + y) % cells, (i2 + z) % cells]
                            d = (i0 + x + q[0] - p0) ** 2 + (i1 + y + q[1] - p1) ** 2 + (i2 + z + q[2] - p2) ** 2
                            if d < best: best = d
                out[a, b, c] = max(0., 1 - best / .95)
    return out
N, CELLS = 96, 6
TILE = _tile(np.random.default_rng(5).random((CELLS, CELLS, CELLS, 3)), N, CELLS)

@njit(cache=True, fastmath=True, inline='always')
def lump(T, x, y, z):
    """The tile at a point given in lump sizes."""
    k = T.shape[0] / 6.; x *= k; y *= k; z *= k; n = T.shape[0]
    a, b, c = math.floor(x), math.floor(y), math.floor(z); u, v, w = x - a, y - b, z - c
    a = int(a) % n; b = int(b) % n; c = int(c) % n; a1 = (a + 1) % n; b1 = (b + 1) % n; c1 = (c + 1) % n
    return (((T[a, b, c] * (1 - w) + T[a, b, c1] * w) * (1 - v) + (T[a, b1, c] * (1 - w) + T[a, b1, c1] * w) * v) * (1 - u)
            + ((T[a1, b, c] * (1 - w) + T[a1, b, c1] * w) * (1 - v) + (T[a1, b1, c] * (1 - w) + T[a1, b1, c1] * w) * v) * u)

@njit(cache=True, fastmath=True, inline='always')
def puff(T, x, y, z, B, scr, erode, lumpy):
    """How deep a point lies in a cloud of blobs with lumpy skins (< 0: outside), and how high on its lump it is."""
    best = -9.; near = 1.
    for i in range(B.shape[0]):
        dx, dy, dz = x - B[i, 0], y - B[i, 1], z - B[i, 2]; r = math.sqrt(dx * dx + dy * dy / (B[i, 4] * B[i, 4]) + dz * dz) / B[i, 3]
        if 1 - r > best: best = 1 - r; near = B[i, 3]
    if best < -.8: return -1., 0.
    f = 1.5 / near
    n = .56 * lump(T, x * f + 3.1, y * f - scr, z * f + 1.7) + .30 * lump(T, x * f * 2.1 + 1.3, y * f * 2.1 - scr * 1.7, z * f * 2.1 + 4.2) + .14 * lump(T, x * f * 4.6, y * f * 4.6 - scr * 2.6, z * f * 4.6 + 2.2)
    return best + lumpy * (n - .52) - erode, n

@njit(cache=True, parallel=True, fastmath=True)
def march(T, LUT, B, box, w, h, scr, erode, lumpy, thick, heat, core, floor, alb, sun, sunc, amb, out):
    """Premultiplied light and cover of a cloud over box = x0, x1, ytop, ybot, depth. heat: temperature at the skin, core: how much it rises inside."""
    x0, x1, y0, y1, D = box; n = 44; dz = 2 * D / n
    for j in prange(h):
        y = y0 + (y1 - y0) * (j + .5) / h
        for i in range(w):
            x = x0 + (x1 - x0) * (i + .5) / w; tr = 1.; r = g = b = 0.
            jit = ((i * 73 + j * 151) % 17) / 17.
            for k in range(n):
                z = D - (k + jit) * dz; d, nn = puff(T, x, y, z, B, scr, erode, lumpy)
                if d <= 0: continue
                fl = min(1., max(0., (y - floor) / .15 + .1 + (nn - .55) * 1.1)); a = 1 - math.exp(-min(1., d / .10) * thick * dz * fl)
                if a < 1e-4: continue
                t = heat + core * d - (nn - .5) * .55                       # creases look into the fire, the tops of the lumps are its cooler skin
                e = LUT[min(255, max(0, int(t / 1.1 * 255)))]; lit = min(1., max(0., t / .10 + 1.))
                s = 0.
                for q in (.10, .24):
                    dd, _ = puff(T, x + sun[0] * q, y + sun[1] * q, z + sun[2] * q, B, scr, erode, lumpy); s += min(1., max(0., dd / .12))
                s = math.exp(-1.25 * s) * (1 - lit); up = (.55 + .45 * min(1., max(0., (nn - .15) / .6))) * (1 - lit)
                r += tr * a * (e[0] * lit + alb[0] * (amb[0] * up + sunc[0] * s)); g += tr * a * (e[1] * lit + alb[1] * (amb[1] * up + sunc[1] * s)); b += tr * a * (e[2] * lit + alb[2] * (amb[2] * up + sunc[2] * s))
                tr *= 1 - a
                if tr < .015: break
            out[j, i, 0] = r; out[j, i, 1] = g; out[j, i, 2] = b; out[j, i, 3] = 1 - tr

@njit(cache=True, parallel=True, fastmath=True)
def jet_march(T, LUT, ax, L, r0, box, w, h, scr, wob, out):
    """The flame: a tongue along ax (unit vector) from the nozzle at 0, white at the root."""
    x0, x1, y0, y1, D = box; n = 40; dz = 2 * D / n
    for j in prange(h):
        y = y0 + (y1 - y0) * (j + .5) / h
        for i in range(w):
            x = x0 + (x1 - x0) * (i + .5) / w; tr = 1.; r = g = b = 0.; jit = ((i * 73 + j * 151) % 17) / 17.
            for k in range(n):
                z = D - (k + jit) * dz; s = x * ax[0] + y * ax[1] + z * ax[2]
                s += .10
                if s < 0 or s > L * 1.35: continue
                u = max(0., s / L); q2 = max(0., x * x + y * y + z * z - (s - .10) * (s - .10)); f = .55 / r0
                m = .65 * lump(T, x * f - ax[0] * scr, y * f - ax[1] * scr, z * f - ax[2] * scr) + .35 * lump(T, x * f * 2.2 - ax[0] * scr * 1.5, y * f * 2.2 - ax[1] * scr * 1.5, z * f * 2.2 - ax[2] * scr * 1.5 + 2.)
                R = r0 * (.55 + .75 * math.sin(min(1., u * 1.25 + .06) * math.pi)) * (1 - min(1., u * .80) ** 2) + r0 * .12; d = 1 - math.sqrt(q2) / (R + 1e-4) + wob * (m - .5) * (.25 + 1.5 * u) - .55 * max(0., u - .75)
                if d <= 0: continue
                a = 1 - math.exp(-min(1., d / .55) * 26. * dz * (1.15 - .55 * min(1., u))); t = 1.12 - .62 * u - .42 * (1 - min(1., d)) + .15 * (m - .5)
                e = LUT[min(255, max(0, int(t / 1.1 * 255)))]; r += tr * a * e[0]; g += tr * a * e[1]; b += tr * a * e[2]; tr *= 1 - a
                if tr < .02: break
            out[j, i, 0] = r; out[j, i, 1] = g; out[j, i, 2] = b; out[j, i, 3] = 1 - tr

@njit(cache=True, parallel=True, fastmath=True)
def capsules(S, out):
    """Hot streaks, added: S rows are x0,y0,x1,y1, radius, r,g,b (pixels). Bright and thick at the head, thin at the tail."""
    H, W = out.shape[0], out.shape[1]
    for y in prange(H):
        for i in range(S.shape[0]):
            x0, y0, x1, y1, R = S[i, 0], S[i, 1], S[i, 2], S[i, 3], S[i, 4]; m = R * 3
            if y < min(y0, y1) - m or y > max(y0, y1) + m: continue
            dx, dy = x1 - x0, y1 - y0; l2 = dx * dx + dy * dy + 1e-6
            for x in range(max(0, int(min(x0, x1) - m)), min(W, int(max(x0, x1) + m) + 1)):
                t = min(1., max(0., ((x - x0) * dx + (y - y0) * dy) / l2)); px, py = x - x0 - t * dx, y - y0 - t * dy; r = R * (.35 + .65 * t)
                v = math.exp(-(px * px + py * py) / (r * r)) * (.15 + .85 * t)
                if v > .004:
                    for c in range(3): out[y, x, c] += S[i, 5 + c] * v

# ---------------------------------------------------------------- what the plate knows
def segments(px):
    """The blasts of a shot: [(first frame, last frame)], a new one where the age falls back."""
    out = []; last = None
    for f, p in enumerate(px):
        b = p.get('blast')
        if not b or b[2] <= 0: last = None; continue
        if last is None or b[3] < last - 1e-3: out.append([f, f])
        out[-1][1] = f; last = b[3]
    return out

def matte(clean, solid):
    """Cover of the game's own ball and cone, which knows what stands in front of them: 480x270."""
    s = lambda x: cv2.resize(x, (480, 270), interpolation=cv2.INTER_AREA)
    return np.clip((np.abs(s(solid) - s(clean)).max(2) - .035) / .12, 0, 1).astype(np.float32)

def cone(m, noz):
    """How much of the game's own flame cone the matte shows round the nozzle, 1 = about all of it."""
    Y, X = np.mgrid[0:270, 0:480]; u = noz[2] * 270; return float(m[np.hypot(X - noz[0] * 480, Y - noz[1] * 270) < .32 * u].sum() / (.018 * u * u + 1))

def ahead(clean, m, c, r, car, unit):
    """What stands in front of the blast, 0..1, 480x270: the car's outline, grown from the part of it the matte shows."""
    im = (np.clip(cv2.resize(clean, (480, 270), interpolation=cv2.INTER_AREA), 0, 1) ** (1 / 2.2) * 255).astype(np.uint8)
    Y, X = np.mgrid[0:270, 0:480].astype(np.float32); u = unit * 270; g = np.full((270, 480), cv2.GC_BGD, np.uint8)
    cx, cy = car[0] * 480, car[1] * 270; box = (abs(X - cx) < 1.4 * u) & (Y < cy + .24 * u) & (Y > cy - .80 * u); g[box] = cv2.GC_PR_BGD
    g[(abs(X - cx) < .60 * u) & (Y < cy + .10 * u) & (Y > cy - .48 * u)] = cv2.GC_PR_FGD
    disc = (X - c[0] * 480) ** 2 + (Y - c[1] * 270) ** 2 < (r * 270 * .9) ** 2
    if m is not None: g[disc & box & (m < .1) & (Y < cy + .05 * u)] = cv2.GC_FGD
    if not ((g == cv2.GC_PR_FGD) | (g == cv2.GC_FGD)).any(): return np.zeros((270, 480), np.float32)
    cv2.setRNGSeed(3); a, b = np.zeros((1, 65)), np.zeros((1, 65)); cv2.grabCut(im, g, None, a, b, 4, cv2.GC_INIT_WITH_MASK)
    k = ((g == cv2.GC_FGD) | (g == cv2.GC_PR_FGD)).astype(np.uint8); rgb = cv2.GaussianBlur(im, (0, 0), 1.).astype(np.float32)
    low = Y > cy - .26 * u; away = (Y > cy) & (abs(X - cx) > .75 * u); road = np.median(rgb[away], 0) if away.sum() > 200 else np.median(rgb[230:], (0, 1))
    k[(Y > cy - .07 * u) & (np.abs(rgb - road).max(2) < 15) & (rgb[..., 2] > rgb[..., 0] * 1.03)] = 0           # what has the colour of this road is road; tyres are darker and browner
    q = max(3, int(.075 * u)) | 1; k = np.where(low, cv2.morphologyEx(k, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (q, q))), k).astype(np.uint8)       # the kerb behind it is a thin strip
    n, lab, st, _ = cv2.connectedComponentsWithStats(k)
    if n > 1: k = (lab == 1 + int(np.argmax(st[1:, 4]))).astype(np.uint8)
    if k.sum() < .07 * u * u or (m is not None and (seen := (k > 0) & disc).any() and m[seen].mean() > .9): return np.zeros((270, 480), np.float32)      # a scrap of background, not a car: the matte shows the ball right over it
    k = cv2.morphologyEx(k, cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8)); hole = 1 - k; n, lab, st, _ = cv2.connectedComponentsWithStats(hole, connectivity=4)
    for i in range(1, n):                                                                         # a bright hub inside its tyre belongs to the car
        if st[i, 4] < .06 * u * u and st[i, 0] > 0 and st[i, 0] + st[i, 2] < 480 and st[i, 1] + st[i, 3] < 270: k[lab == i] = 1
    edge = np.clip((1.4 - abs(X - cx) / u) / .16, 0, 1) * np.clip((.22 - (Y - cy) / u) / .10, 0, 1)            # and a piece of road taken for the car ends softly
    return cv2.GaussianBlur(k.astype(np.float32), (0, 0), .8) * edge

# ---------------------------------------------------------------- the pictures
def lay(im, cloud, box, bx, by, unit, keep=1.):
    """A marched cloud over the picture. keep: the picture's own mask of where the cloud may show (full size or 1)."""
    H, W = im.shape[:2]; k = unit * H; x0, x1, y0, y1 = bx * W + box[0] * k, bx * W + box[1] * k, by * H - box[2] * k, by * H - box[3] * k; h, w = cloud.shape[:2]
    M = np.float32([[(x1 - x0) / w, 0, x0], [0, (y1 - y0) / h, y0]]); cloud = cv2.GaussianBlur(cloud, (0, 0), .9)
    L = np.dstack([cv2.warpAffine(cloud[..., :3], M, (W, H), flags=cv2.INTER_CUBIC), cv2.warpAffine(cloud[..., 3], M, (W, H), flags=cv2.INTER_CUBIC)]).clip(0); L = L * (keep[..., None] if np.ndim(keep) else keep)
    im *= 1 - np.minimum(L[..., 3:], 1); im += L[..., :3]; return L

def grid(box, unit, H, res):
    k = min(unit * H, 4 * res) * res / H if H > res else unit * H
    return max(8, min(1300, int((box[1] - box[0]) * k))), max(8, min(1000, int((box[2] - box[3]) * k)))

def shine(im, x, y, r, amount, col=(1., .42, .10), flat=1.):
    """Fire light on what is there: the surfaces keep their colour and shape, dark ones pick up a little of it."""
    H, W = im.shape[:2]; Y, X = np.ogrid[0:H, 0:W]; d = ((X - x * W) / (r * H)) ** 2 + ((Y - y * H) / (r * H * flat)) ** 2
    f = (amount / (1 + 2.2 * d) ** 2).astype(np.float32)[..., None]; col = np.float32(col)
    Y = im @ np.float32([.21, .72, .07]); f = f / (1 + 5 * Y[..., None]); im += (im * 1.3 + Y[..., None] * 1.5 + .035) * f * col      # what is bright already (sky, snow) hardly shows it

def dust(im, p, e, seed, peak=.6, floor=0., sun=(.42, .55, .70), front=1., thin=1., glow=0., day=False, size=1., life=34):
    """Runs out along the road from under a hit, e frames after it, and thins. size: of the puffs, for a lens close by."""
    a = min(1, e / 3) * thin * max(0., 1 - e / life); H, W = im.shape[:2]; bx, by, unit = p[:3]; r = np.random.default_rng(seed + 7); s = 1 - math.exp(-e / 6); n = 11; B = np.zeros((n, 5), np.float32)
    if a <= 0: return
    for i in range(n):
        t = (i + .5) / n * 2 - 1 + r.uniform(-.08, .08); B[i] = t * (.55 + 1.35 * s) * peak, floor + .07 + r.uniform(0, .05) + .004 * e, r.uniform(-.25, .5), (.16 + .16 * s) * size * r.uniform(.75, 1.25), .62
    m = B[:, 3].max() * 1.5; box = np.float32([B[:, 0].min() - m, B[:, 0].max() + m, floor + .75, floor - .12, .8]); w, h = grid(box, unit, H, 400 if H <= 700 else 540 if H <= 1400 else 800); o = np.zeros((h, w, 4), np.float32); hot = np.float32([1.5, .55, .16]) * glow * 1.6
    march(TILE, LUT, B, box, w, h, .035 * e, .012 * e, .75, 4.2 * a, -.3, 0., floor - .1, np.float32([.42, .33, .28]) if not day else np.float32([.52, .52, .55]), np.float32(sun), (np.float32([.95, .62, .40]) if not day else np.float32([.95, .93, .90])) + hot, np.float32([.34, .30, .42]) + hot * .3, o); lay(im, o, box, bx, by, unit, front)

def blast(im, p, e, seed, unitref, sun, mask, floor, thin=1., torn=None, speed=1., day=False, over=None):
    """The blast e film frames after the hit. p = px.blast, unitref: the shot's size of a unit at the peak (fixes how big it gets),
    mask: 480x270 of what stands in front, floor: the road's height under the blast (units, < 0)."""
    H, W = im.shape[:2]; e = e * speed; bx, by, unit = p[:3]; res = 400 if H <= 700 else 540 if H <= 1400 else 800
    peak = min(1.15, max(.55, .43 / unitref)); g = 1 - math.exp(-(e + .9) / 2.6); R = peak * (.30 + .60 * g + .012 * min(e, 30)); r = np.random.default_rng(seed)
    if mask is not None and over is not None: mask = np.minimum(mask, 1 - cv2.GaussianBlur(over, (0, 0), 1.2) * np.interp(e, [0, 1, 2, 5], [1, .85, .45, 0]))   # at first it bursts over the body, then the car stands dark in front
    front = 1 - cv2.resize(mask, (W, H), interpolation=cv2.INTER_LINEAR) if mask is not None else 1.; kl = .45 if day else 1.
    # its light, first: the smoke stands in it
    glow = max(0., 1 - e / 11) ** 1.4 * thin * kl
    if glow > 0: shine(im, bx, by - .02, 1.25 * peak * unit, 3.4 * glow); shine(im, bx, by - floor * unit, 1.9 * peak * unit, 3.0 * glow, flat=.35)
    if e >= 1: dust(im, p, e, seed, peak, floor, sun, front, thin, glow * kl, day)
    # the ball: one heart and arms thrown out of it, so it never has a round outline
    n = 9; B = np.zeros((n, 5), np.float32); B[0] = 0, 0, 0, R * .74, .95
    for i in range(1, n):
        th = i / (n - 1) * 2 * math.pi + r.uniform(-.3, .3); v = r.uniform(.55, 1.); up = math.sin(th); B[i] = math.cos(th) * v * R * .78, (up * .72 + .16) * v * R * .9, r.uniform(-.35, .45) * R, R * r.uniform(.30, .50), 1.
    rise = (.012 * max(0, e - 3) + .0006 * max(0, e - 8) ** 2) * peak; B[:, 1] += rise * (1 + .6 * B[:, 1] / max(R, .01)); B[:, 1] = np.maximum(B[:, 1], floor + B[:, 3] * .45)
    B[:, 0] += .010 * max(0, e - 8) * peak * -1; B[:, 3] *= 1 + .012 * max(0, e - 10);
    q = B[:, 3] * 1.42; box = np.float32([(B[:, 0] - q).min(), (B[:, 0] + q).max(), (B[:, 1] + q).max(), max(floor - .12, (B[:, 1] - q).min()), (np.abs(B[:, 2]) + q).max()]); w, h = grid(box, unit, H, res); o = np.zeros((h, w, 4), np.float32)
    heat = np.interp(e, [0, 1, 2, 5, 9, 13, 17, 24], [.95, .56, .42, .26, .08, -.10, -.28, -.6]); core = np.interp(e, [0, 1, 2, 5, 9, 16, 24], [1.0, .75, .62, .66, .62, .45, .1])
    erode = np.interp(e, [0, 13, 22, 30, 45], [0, .03, .14, .24, .42]); thick = np.interp(e, [0, 10, 18, 29, 44], [15, 13, 6.5, 2.8, 1.2]) * thin
    smoke = np.float32([.20, .16, .165]) if not day else np.float32([.26, .24, .26]); hot = np.float32([1.5, .40, .08]) * glow
    march(TILE, LUT, B, box, w, h, .030 * e + .3, erode, .95, thick, heat, core, floor, smoke, np.float32(sun), np.float32([1.25, .78, .48]) if not day else np.float32([1.1, 1.05, 1.]), np.float32([.30, .26, .42]) + hot * .5, o)
    keep = front
    if torn:                                                                                      # a car comes through: it opens the smoke and drags the hole along
        Y, X = np.mgrid[0:H, 0:W].astype(np.float32); u = torn[2] * H; d = ((X - torn[0] * W) / (.75 * u)) ** 2 + ((Y - (torn[1] - .10 * torn[2]) * H) / (.52 * u)) ** 2; keep = keep * np.clip((np.sqrt(d) - .75) / .7, 0, 1)
    L = lay(im, o, box, bx, by, unit, keep)
    # the ball's glare spills round what stands in front of it
    lo = cv2.resize(L[..., :3], (480, 270), interpolation=cv2.INTER_AREA); sp = .10 * cv2.GaussianBlur(lo, (0, 0), 5) + .10 * cv2.GaussianBlur(lo, (0, 0), 18) + .10 * cv2.GaussianBlur(lo, (0, 0), 55)
    im += cv2.resize(sp * np.float32([1., .75, .55]) * min(1, .25 + glow) * kl, (W, H), interpolation=cv2.INTER_CUBIC).clip(0)
    sparks(im, p, e, seed, peak, floor, speed, 95 if speed == 1 else 40)           # a short blast in the montage: no firework

def sparks(im, p, e, seed, peak, floor, speed=1., n=95):
    """Embers thrown from the hit: drag, gravity, one bounce on the road."""
    H, W = im.shape[:2]; bx, by, unit = p[:3]; r = np.random.default_rng(seed + 99); k = unit * H; rows = []
    th = r.uniform(0, 2 * math.pi, n); el = r.uniform(-.25, 1.15, n); v = r.uniform(.12, .42, n) ** 1.0 * peak; life = r.uniform(6, 13, n) + (r.random(n) < .2) * r.uniform(3, 9, n); size = r.uniform(.5, 1.5, n) ** 1.6; delay = r.uniform(0, 1.2, n)
    vx, vy, vz = np.cos(th) * np.cos(el) * v, (np.sin(el) + .35) * v, np.sin(th) * np.cos(el) * v * .6; G = .0125; D = .90
    def at(i, t):
        t = max(0., t); q = (1 - D ** t) / (1 - D); x, z = vx[i] * q, vz[i] * q; y = vy[i] * q - G * .5 * t * t * .8
        fl = floor + .02
        if y < fl:                                              # find the landing, then a flat second hop
            a, b = 0., t
            for _ in range(14):
                c = (a + b) / 2; yc = vy[i] * (1 - D ** c) / (1 - D) - G * .4 * c * c
                a, b = (c, b) if yc > fl or c < 1 else (a, c)
            s = t - b; y = fl + max(0., .055 * s - G * .5 * s * s); q = (1 - D ** (b + s * .5)) / (1 - D); x, z = vx[i] * q, vz[i] * q
        s = 1 / max(.35, 1 - z * .45); return bx * W + x * k * s, by * H - y * k * s, s
    for i in range(n):
        t = e - delay[i]
        if t < 0 or t > life[i]: continue
        x1, y1, s = at(i, t + .5 * speed); x0, y0, _ = at(i, t - .75 * speed * (1 - .45 * t / life[i])); c = t / life[i]; heat = 1 - c ** 1.6
        col = LUT[int(min(1, .30 + .78 * heat) * 235)] * (1.9 * heat + .08); out = math.hypot(x1 - bx * W, y1 - by * H) / k / peak; col = col * min(1, max(0, (out - .22) / .25)); rows.append([x0, y0, x1, y1, max(.55, .0011 * H * size[i] * s * (1.1 - .5 * c)), *col])
    if rows: capsules(np.float32(rows), im)

def jet(im, nozzle, nose, f, seed, mask=None, since=99, backlit=True, day=False, size=1.):
    """The rocket's flame. nozzle, nose = px [x, y, unit], .6 world units apart (the opening itself is .09 up from the first); since: frames after the ignition."""
    H, W = im.shape[:2]; u0, u1 = nozzle[2], nose[2]; unit = u0; dx, dy = (nozzle[0] - nose[0]) * W / H, -(nozzle[1] - nose[1])
    um = (u0 + u1) / 2; ax = np.float32([dx / um / .6, dy / um / .6, 0]); l = min(.999, float(np.hypot(ax[0], ax[1]))); ax[2] = math.copysign(math.sqrt(1 - l * l), u0 - u1); ax /= np.linalg.norm(ax)
    r = np.random.default_rng(seed * 977 + f); fl = r.uniform(.86, 1.14); kick = 1 + 1.1 * math.exp(-since / 2.2); L = .50 * size * fl * min(1.35, kick); r0 = .082 * size * r.uniform(.94, 1.08) * min(1.25, kick)
    front = 1.
    if mask is not None: front = 1 - cv2.resize(mask, (W, H), interpolation=cv2.INTER_LINEAR)
    if ax[2] < 0:                                                                                   # it flies at us: its own body hides the root
        Y, X = np.mgrid[0:H, 0:W].astype(np.float32); a = np.float32([nozzle[0] * W, nozzle[1] * H]); b = np.float32([nose[0] * W, nose[1] * H]); ab = b - a; a = a + .30 * ab; ab = b - a; t = np.clip(((X - a[0]) * ab[0] + (Y - a[1]) * ab[1]) / max(1, ab @ ab), 0, 1)
        front = front * np.clip((np.hypot(X - a[0] - t * ab[0], Y - a[1] - t * ab[1]) - .095 * (u0 + (u1 - u0) * (.3 + .7 * t)) * H) / (.02 * um * H) + .5, 0, 1)
    bx, by = nozzle[0], nozzle[1]; res = 400 if H <= 700 else 540 if H <= 1400 else 800
    # smoke from the tip backwards
    n = 9; B = np.zeros((n, 5), np.float32)
    for i in range(n):
        s = .30 + i * .17 + .08 * ((f * .9) % 1.); w = .05 * (i + 1) ** .7; B[i, :3] = ax * s + np.float32([math.sin(i * 2.1 + seed) * w * .5, i * .012 + math.cos(i * 1.7) * w * .35, 0]); B[i, 3] = .075 + .030 * i; B[i, 4] = .9
    if since < 12: B = B[:max(1, int(since * .8) + 1)]
    m = .22; cut = B[:, 2].max(); box = np.float32([B[:, 0].min() - B[:, 3].max() * 1.6, B[:, 0].max() + B[:, 3].max() * 1.6, B[:, 1].max() + B[:, 3].max() * 1.6, B[:, 1].min() - B[:, 3].max() * 1.6, max(abs(B[:, 2]).max() + .35, .4)])
    lim = lambda b: np.float32([max(b[0], (-.05 - bx) * W / H / unit), min(b[1], (1.05 - bx) * W / H / unit), min(b[2], (by + .05) / unit), max(b[3], (by - 1.05) / unit), b[4]])   # only what the frame sees
    box = lim(box)
    if box[1] - box[0] > .02 and box[2] - box[3] > .02:
        w, h = grid(box, unit, H, res); o = np.zeros((h, w, 4), np.float32); sun = np.float32([.45, .62, -.55] if backlit else [.35, .6, .72]); sun /= np.linalg.norm(sun)
        march(TILE, LUT, B, box, w, h, f * .55, .05, .9, 3.2 if day else 5.5, -.4, 0., -9., np.float32([.50, .42, .42]) if not day else np.float32([.62, .60, .60]), sun, np.float32([1.35, .85, .52]) if not day else np.float32([1.05, .98, .90]), np.float32([.46, .34, .42]) if not day else np.float32([.42, .46, .54]), o); lay(im, o, box, bx, by, unit, front)
    shine(im, bx + dx * .3 * H / W, by, .34 * unit, 1.1 * min(2.4, kick) * fl)
    if since < 7: shine(im, bx, by + .15 * unit, .95 * unit, 1.6 * math.exp(-since / 2.4))
    e = ax * L; m = r0 * 2.2; box = lim(np.float32([min(0, e[0]) * 1.4 - m, max(0, e[0]) * 1.4 + m, max(0, e[1]) * 1.4 + m, min(0, e[1]) * 1.4 - m, abs(e[2]) * 1.4 + m]))
    if box[1] - box[0] < .02 or box[2] - box[3] < .02: return
    w, h = grid(box, unit, H, res); o = np.zeros((h, w, 4), np.float32); jet_march(TILE, LUT, ax, L, r0, box, w, h, f * 1.37 + seed, 1.0, o)
    # what lies behind the flame shimmers
    k = unit * H; cx, cy = bx * W + e[0] * 1.5 * k, by * H - e[1] * 1.5 * k; q = int(.34 * k); X0, X1, Y0, Y1 = max(0, int(cx - q)), min(W, int(cx + q)), max(0, int(cy - q)), min(H, int(cy + q))
    if X1 - X0 > 16 and Y1 - Y0 > 16:
        gy, gx = np.mgrid[Y0:Y1, X0:X1].astype(np.float32); fall = np.clip(1 - np.hypot(gx - cx, gy - cy) / q, 0, 1); s = .012 * k
        im[Y0:Y1, X0:X1] = cv2.remap(im, gx + s * fall * np.sin(gy / (.045 * k) + f * 2.1), gy + s * fall * np.sin(gx / (.052 * k) + f * 1.7), cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT)
    F = lay(im, o, box, bx, by, unit, front); lo = cv2.resize(F[..., :3], (480, 270), interpolation=cv2.INTER_AREA); k = unit * 270
    im += cv2.resize((.16 * cv2.GaussianBlur(lo, (0, 0), max(1., .05 * k)) + .16 * cv2.GaussianBlur(lo, (0, 0), max(2., .16 * k))) * np.float32([1., .62, .32]), (W, H), interpolation=cv2.INTER_CUBIC).clip(0)

def embers(im, clean, solid, noz):
    """A flame cone nobody tracked (a second rocket): its own pixels, soft and hot."""
    H, W = im.shape[:2]; s = lambda x: cv2.resize(x, (480, 270), interpolation=cv2.INTER_AREA); a, b = s(solid), s(clean)
    m = np.clip((np.abs(a - b).max(2) - .05) / .12, 0, 1) * np.clip((np.minimum(a[..., 0], a[..., 1]) - 1.8 * a[..., 2]) / .2, 0, 1)
    if noz[2] > 0: Y, X = np.mgrid[0:270, 0:480]; m = m * (np.hypot(X - noz[0] * 480, Y - noz[1] * 270) > .3 * noz[2] * 270)          # the tracked one is drawn already
    if m.sum() < 25: return
    g = cv2.GaussianBlur(m.astype(np.float32), (0, 0), 2.); t = np.clip(g * 1.0, 0, 1); col = LUT[(t * 225).astype(int)] * t[..., None]; col = col + .2 * cv2.GaussianBlur(col, (0, 0), 9) * np.float32([1, .6, .3])
    up = lambda x: cv2.resize(x.astype(np.float32), (W, H), interpolation=cv2.INTER_CUBIC); im *= 1 - up(t)[..., None].clip(0, 1) * .9; im += up(col).clip(0)
