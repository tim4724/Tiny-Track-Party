# The wordmark as outlines for logo.py: public/assets/pit-pass/wordmark.svg (glyph paths of M H V L Q Z only), its skew,
# four degrees up, corners rounded; and the navy plate that holds the letters together: their outline grown by PAD,
# holes closed, filled down to a flat foot so it can stand on a table. Written to cache/logo.json, y up, foot at 0,
# x centred, one unit = one unit of the svg.      python3 scripts/film/room/logotrace.py
import json, math, os, re
import numpy as np, cv2
HERE = os.path.dirname(os.path.abspath(__file__)); SVG = os.path.abspath(HERE + '/../../../public/assets/pit-pass/wordmark.svg')
UP, PAD, GROW, FOOT = 4, 8.5, 1.0, 3.0         # degrees, the plate's rim, half the svg's stroke, plate below the lowest letter
s = open(SVG).read()
def glyphs(cls):
    g = s[s.index(f'class="{cls}"'):]; g = g[:g.index('</g></g>')]
    tx, ty, sx, sy = map(float, re.search(r'<g transform="translate\(([\d.-]+),([\d.-]+)\) scale\(([\d.-]+),([\d.-]+)\)"', g).groups())
    for m in re.finditer(r'<path transform="translate\(([\d.-]+),([\d.-]+)\)" d="([^"]+)"', g):
        ox, oy = float(m[1]), float(m[2]); out = []; cur = []; p = (0, 0)
        for c, a in re.findall(r'([MHVLQZ])([^MHVLQZ]*)', m[3]):
            v = [float(x) for x in re.findall(r'-?[\d.]+', a)]
            if c == 'Z': out.append(cur); cur = []; continue
            if c == 'H': v = [q for x in v for q in (x, p[1])]
            if c == 'V': v = [q for y in v for q in (p[0], y)]
            if c == 'Q':
                for i in range(0, len(v), 4):
                    b, e = (v[i], v[i + 1]), (v[i + 2], v[i + 3])
                    for k in range(1, 13): t = k / 12; cur.append(tuple((1 - t) ** 2 * p[j] + 2 * t * (1 - t) * b[j] + t * t * e[j] for j in (0, 1)))
                    p = e
                continue
            if c == 'M' and cur: out.append(cur); cur = []
            for i in range(0, len(v), 2): p = (v[i], v[i + 1]); cur.append(p)
        yield [np.array([(tx + (ox + x) * sx, ty + (oy + y) * sy) for x, y in c]) for c in out]
K = math.tan(math.radians(-11)); A = math.radians(UP)
def place(c):
    x, y = c[:, 0] + K * c[:, 1], c[:, 1]
    return np.stack([x * math.cos(A) + y * math.sin(A), -(-x * math.sin(A) + y * math.cos(A))], 1)   # svg's y runs down
def fillet(c, r, n=7):
    c = [p for p, q in zip(c, np.roll(c, 1, 0)) if np.hypot(*(p - q)) > 1e-6]; m = len(c); out = []
    for i in range(m):
        a, p, b = c[i - 1], c[i], c[(i + 1) % m]; u, v = a - p, b - p; lu, lv = np.hypot(*u), np.hypot(*v); u, v = u / lu, v / lv
        if u @ v < -.94: out.append(p); continue
        d = min(r, .45 * lu, .45 * lv); s0, s1 = p + u * d, p + v * d
        out += [(1 - t) ** 2 * s0 + 2 * t * (1 - t) * p + t * t * s1 for t in np.linspace(0, 1, n)]
    return np.array(out)
L = {k: [[place(c) for c in g] for g in glyphs('logo-' + k)] for k in ('ink', 'red')}
allp = np.concatenate([c for g in L.values() for x in g for c in x]); lo, hi = allp.min(0), allp.max(0)
off = np.array([(lo[0] + hi[0]) / 2, lo[1] - FOOT])
Z = 8; M = 40; w, h = int((hi[0] - lo[0] + 2 * M) * Z), int((hi[1] - lo[1] + 2 * M) * Z)
px = lambda c: np.round((c - lo + M) * Z * 16).astype(np.int32)
im = np.zeros((h, w), np.uint8)
for g in L.values():
    for x in g: cv2.fillPoly(im, [px(x[0])], 255, shift=4)                 # the counters stay closed
near = cv2.distanceTransform(255 - im, cv2.DIST_L2, 5) / Z < PAD
P = L['red'][0][0]; E_ = L['red'][-1][-1]; dn = place(np.array([[0, 0], [0, 1.0]])); dn = dn[1] - dn[0]     # down, along the slant of the letters
bl, br = P[P[:, 1].argmin()] - (PAD * .55, 0), E_[(E_ @ (1, -.6)).argmax()] + (PAD * 1.05 + 1, 0)
foot = lo[1] - FOOT; q = near.astype(np.uint8); far = br + dn * (br[1] - foot) / -dn[1]
cv2.fillPoly(q, [px(np.array([bl + (0, 6), (bl[0], foot), far, br, br + (-6, 14)]))], 1, shift=4); near = q > 0; foot = int((M - FOOT) * Z)
near[:foot] = False
im = near.astype(np.uint8) * 255
R = int(34 * Z); e = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (R, R)); im = cv2.copyMakeBorder(im, R, R, R, R, cv2.BORDER_CONSTANT)
im = cv2.morphologyEx(cv2.morphologyEx(im, cv2.MORPH_CLOSE, e), cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (15 * Z, 15 * Z)))[R:-R, R:-R]
im = cv2.GaussianBlur(im, (0, 0), 1.2 * Z); im = (im > 127).astype(np.uint8)
c = max(cv2.findContours(im, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)[0], key=len)[:, 0].astype(float)
k = 21; g = np.hanning(k + 2)[1:-1]; g /= g.sum(); c = np.stack([np.convolve(np.r_[c[-k:, i], c[:, i], c[:k, i]], g, 'same')[k:-k] for i in (0, 1)], 1)[::10]
c = c / Z - M + lo
out = dict(plate=[(c - off).round(3).tolist()], **{k: [[(fillet(np.array(p), 2.2) - off).round(3).tolist() for p in g] for g in v] for k, v in L.items()}, grow=GROW)
os.makedirs(HERE + '/cache', exist_ok=True); json.dump(out, open(HERE + '/cache/logo.json', 'w')); q = np.array(out['plate'][0]); print('plate', q.min(0), q.max(0), len(q))
