"""wall still + the TV's plate + each phone carried from key to key + the plate on its glass -> out/0000n.png, 3840x2160: the 4K twin of crew-steer-f/comp.py.
   python3 comp.py <id> [--frames 0,50 | --range 59:334] [--out dir] [--lanes 2] [--redo]
Everything behind the hands lies on or near the wall, so a small move of the camera is a zoom of the still that keeps the TV in its place (room/shots.py, View)."""
import sys, os, json, math, cv2, numpy as np
from concurrent.futures import ProcessPoolExecutor
from PIL import Image
C = 'scratch/studio/master/work/steer-f'; cv2.setNumThreads(2); _s = {}; w, h = 3840, 2160
def once(p, fl=cv2.IMREAD_COLOR):
    if p not in _s:
        if len(_s) > 6: _s.pop(next(k for k in _s if '/hands/' in k))
        _s[p] = cv2.imread(p, fl)
        if '/hands/' in p and _s[p].shape[1] != w: _s[p] = cv2.resize(_s[p], (w, h), interpolation=cv2.INTER_CUBIC)          # preview keys
    return _s[p]
def box(r, w, h): return (r[0] * w, r[0] * h, (r[1] - r[0] / 2) * w, (r[2] - r[0] / 2) * h)          # width, height, left, top of the TV
def put(im, a, b):
    """The picture im, whose rectangle a (width, height, left, top) shall lie on b, over the whole frame: filtered for its size, so that nothing glitters while it grows. Past its edges it goes on as at its edge."""
    H, W = im.shape[:2]; kx, ky = b[0] / a[0], b[1] / a[1]; X = lambda x: a[2] + (x - b[2]) / kx; Y = lambda y: a[3] + (y - b[3]) / ky
    x0, y0, x1, y1 = (max(0, math.floor(b[2] - a[2] * kx)), max(0, math.floor(b[3] - a[3] * ky)), min(w, math.ceil(b[2] + (W - a[2]) * kx)), min(h, math.ceil(b[3] + (H - a[3]) * ky)))          # what it reaches
    P = 4; im = cv2.copyMakeBorder(im, P, P, P, P, cv2.BORDER_REPLICATE); o = np.asarray(Image.fromarray(im).resize((x1 - x0, y1 - y0), Image.BICUBIC, box=(X(x0) + P, Y(y0) + P, X(x1) + P, Y(y1) + P)))
    return cv2.copyMakeBorder(o, y0, h - y1, x0, w - x1, cv2.BORDER_REPLICATE) if o.shape[:2] != (h, w) else o
cover = lambda n, a, b: np.clip(np.minimum(np.arange(n) + 1, b) - np.maximum(np.arange(n), a), 0, 1).astype(np.float32)          # how much of each pixel lies between a and b
def under(r, f):
    """The TV's lower black edge used to stay behind for ten frames after the sides had left. From frame 250 on the picture goes on below its lower edge, mirrored, so that all of it leaves together: how many pixels."""
    e = min(1, max(0, (f - 250) / 9)); return (.5 - r[2]) * h * e * e * (3 - 2 * e)
SLIVER = {'steer-f': 14 / 1920}          # left of here the curtain opens and a scrap of the garden shows at the picture's edge: mirror the cloth over it
def wall(id, p):
    if p not in _s and id in SLIVER: im = once(p); H, W = im.shape[:2]; b = round(SLIVER[id] * W); k = min(b, W // 60); im[:round(.31 * H), b - k:b] = im[:round(.31 * H), b + 1:b + 1 + k][:, ::-1]
    return once(p)
def glass(p):
    if p not in _s: x = once(p, cv2.IMREAD_UNCHANGED).astype(np.float32) / 65535; _s[p] = np.where(x <= .04045, x / 12.92, ((x + .055) / 1.055) ** 2.4).astype(np.float32) * 255          # Blender writes the mask as a picture
    return _s[p]
quad = lambda c: np.float32([[x * w - .5, y * h - .5] for x, y in c])
def lower(id, f):
    """How much lower the hands stand than they were rendered (share of the height): they sink as the TV grows, so that the kart stays free."""
    r = json.load(open(f'{C}/room/wall/{id}.json'))['rect'] if id not in _r else _r[id]; _r[id] = r; return DOWN * (r[f][0] - r[0][0]) / (r[-1][0] - r[0][0])
DOWN = .11; _r = {}
def layer(id, q, k, G, f):
    """The key k of phone q as it stands in frame f: premultiplied colour + alpha, mask of the glass."""
    p = f'{C}/room/hands/{id}/{q}-{k:05d}'; t, m = p + '.png', p + '-glass.png'
    if t not in _s: i = once(t, cv2.IMREAD_UNCHANGED).astype(np.float32); i[..., :3] *= i[..., 3:] / 255; _s[t] = i
    t = _s[t]; m = glass(m); H = cv2.getPerspectiveTransform(quad(G[k]), quad([(x, y + lower(id, f)) for x, y in G[f]]))
    if k == f and not lower(id, f): return t, m, 1.
    o = dict(flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)          # hands the frame cut off go on past its edge...
    return cv2.warpPerspective(t, H, (w, h), **o), cv2.warpPerspective(m, H, (w, h), **o), cv2.warpPerspective(np.pad(np.ones((h - 16, w - 16), np.float32), 8), H, (w, h))[..., None]          # ...but the key that has them really comes first
def frame(id, f):
    J = json.load(open(f'{C}/room/wall/{id}.json')); st = [int(k) for k in J['still']]; cut = max([k for k in st if k <= f] or [min(st)]); r0, r = J['still'][str(cut)], J['rect'][f]
    im = wall(id, f'{C}/room/wall/{id}-{cut}.png')
    if r:
        im = put(im, box(r0, im.shape[1], im.shape[0]), box(r, w, h)); tv = cv2.imread(f'{C}/plates/tv/{id}/{f:05d}.jpg'); b = box(r, w, h); u = under(r, f); H, W = tv.shape[:2]
        if u: tv = cv2.copyMakeBorder(tv, 0, 40, 0, 0, cv2.BORDER_REFLECT)
        m = np.outer(cover(h, b[3], b[3] + b[1] + u), cover(w, b[2], b[2] + b[0]))[..., None]; im = put(tv, (W, H, 0, 0), b) * m + im * (1 - m)
    im = im.astype(np.float32); a, z = max(c for c in J['cuts'] if c <= f), min([c for c in J['cuts'] if c > f] + [10 ** 6])
    for q, ks in sorted(J['keys'].items(), key=lambda x: len(x[1]) > 1):          # the nearest hands last
        G = J['glass'][q]
        if min(y for x, y in G[f]) > 1.25: continue
        ks = [k for k in ks if (len(ks) == 1 or a <= k < z) and os.path.exists(f'{C}/room/hands/{id}/{q}-{k:05d}-glass.png')]
        if not ks: continue
        lo, hi = max([k for k in ks if k <= f] or [min(ks)]), min([k for k in ks if k >= f] or [max(ks)]); t, m, v = layer(id, q, lo, G, f)
        if hi != lo: t2, m2, v2 = layer(id, q, hi, G, f); e = (f - lo) / (hi - lo); a_, b_ = (1 - e) * (v + 1e-4), e * (v2 + 1e-4); e = b_ / (a_ + b_); t = t * (1 - e) + t2 * e; m = m * (1 - e[..., 0]) + m2 * e[..., 0]
        pl = f'{C}/plates/phone-{q}/{id}'; pic = cv2.imread(f'{pl}/{f:05d}.png' if os.path.exists(f'{pl}/{f:05d}.png') else f'{pl}/00000.png'); K = quad([(x, y + lower(id, f)) for x, y in G[f]]); s = np.linalg.norm(K[1] - K[0]) / pic.shape[1]; K_ = quad(G[min(z, len(G)) - 1]); e = np.linalg.norm(K_[1] - K_[0]) / pic.shape[1]
        s = e if abs(s / e - 1) < .06 else .75 * .8 ** math.floor(math.log(s / .75, .8)) if s < .75 else 1                  # shrink first, or fine print glitters; in steps, or the print shivers
        if s < .75: pic = cv2.resize(pic, None, fx=s * 1.15, fy=s * 1.15, interpolation=cv2.INTER_AREA)
        ph, pw = pic.shape[:2]; H = cv2.getPerspectiveTransform(np.float32([[-.5, -.5], [pw - .5, -.5], [pw - .5, ph - .5], [-.5, ph - .5]]), K)
        pic = cv2.warpPerspective(pic, H, (w, h), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE); im = im * (1 - np.clip(t[..., 3:], 0, 255) / 255) + t[..., :3] + pic * (np.clip(m, 0, 255)[..., None] / 255)
    return np.clip(im + .5, 0, 255).astype(np.uint8)
def one(a):
    id, f, out = a; p = f'{out}/{f:05d}.png'; cv2.imwrite(p + '.part.png', frame(id, f), [cv2.IMWRITE_PNG_COMPRESSION, 1]); os.replace(p + '.part.png', p)
if __name__ == '__main__':
    a = sys.argv[1:]; id = a[0]; redo = '--redo' in a; a = [x for x in a if x != '--redo']; opt = dict(zip(a[1::2], a[2::2])); out = opt.get('--out', f'{C}/out'); os.makedirs(out, exist_ok=True); A, B = (int(x) for x in opt.get('--range', '59:334').split(':'))
    fr = [int(x) for x in opt['--frames'].split(',')] if '--frames' in opt else [f for f in range(A, B + 1) if redo or not os.path.exists(f'{out}/{f:05d}.png')]
    with ProcessPoolExecutor(int(opt.get('--lanes', 2))) as ex: list(ex.map(one, [(id, f, out) for f in fr], chunksize=5))
