"""wall still + the TV's plate + each phone carried from key to key + the plate on its glass -> room/out/<id>/0000n.png, 1280x720.
   python3 comp.py <id> [--frames 0,50] [--out dir] [--size 1920]
Everything behind the hands lies on or near the wall, so a small move of the camera is a zoom of the still that keeps the TV in its place (room/shots.py, View)."""
import sys, os, json, math, cv2, numpy as np
from concurrent.futures import ProcessPoolExecutor
C = os.environ.get('JA_C', 'scratch/studio/master/work/join-a'); cv2.setNumThreads(2); _s = {}; w, h = 3840, 2160          # 4K master: every layer and plate is twice as large, so every ratio below is the old one
def once(p, fl=cv2.IMREAD_COLOR):
    if p not in _s:
        if len(_s) > 12: _s.pop(next(k for k in _s if '/hands/' in k))
        _s[p] = cv2.imread(p, fl)
    return _s[p]
def box(r, w, h): return (r[0] * w, r[0] * h, (r[1] - r[0] / 2) * w, (r[2] - r[0] / 2) * h)          # width, height, left, top of the TV
def put(im, a, b, size, border=cv2.BORDER_REPLICATE):
    kx, ky = b[0] / a[0], b[1] / a[1]; M = np.float32([[kx, 0, b[2] - kx * a[2] + .5 * (kx - 1)], [0, ky, b[3] - ky * a[3] + .5 * (ky - 1)]])
    return cv2.warpAffine(im, M, size, flags=cv2.INTER_LINEAR, borderMode=border)
def glass(p):
    if p not in _s: x = once(p, cv2.IMREAD_UNCHANGED).astype(np.float32) / 65535; _s[p] = np.where(x <= .04045, x / 12.92, ((x + .055) / 1.055) ** 2.4).astype(np.float32) * 255          # Blender writes the mask as a picture
    return _s[p]
quad = lambda c: np.float32([[x * w - .5, y * h - .5] for x, y in c])
def lower(id, f):
    """How much lower the hands stand than they were rendered (share of the height): in steer-b they start clear of the TV's bar and come up as we come closer."""
    e = min(1, max(0, (f - 20) / 220)); return .062 * (1 - e * e * (3 - 2 * e)) if id == 'steer-b' else 0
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
    im = once(f'{C}/room/wall/{id}-{cut}.png')
    if r:
        im = put(im, box(r0, im.shape[1], im.shape[0]), box(r, w, h), (w, h)); tv = cv2.imread(f'{C}/plates/tv/{id}/{f:05d}.jpg'); b = box(r, w, h)
        th, tw = tv.shape[:2]; m = put(np.full((th, tw), 255, np.uint8), (tw, th, 0, 0), b, (w, h), cv2.BORDER_CONSTANT)[..., None] / 255.; im = put(tv, (tw, th, 0, 0), b, (w, h)) * m + im * (1 - m)
        if id == 'steer-c':                                                                                             # the eye is on the phone first
            e = min(1, max(0, (f - 52) / 70)); s = 10 * (1 - e * e * (3 - 2 * e)); im = cv2.GaussianBlur(im, (0, 0), s) if s > .3 else im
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
    if id == 'steer-c': im = cv2.warpAffine(im, np.float32([[1.018, 0, -.009 * w], [0, 1.018, -.018 * h]]), (w, h), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)          # the wall's still ends at the TV's top edge: a hair closer, so that it stays out of the picture
    return np.clip(im + .5, 0, 255).astype(np.uint8)
def one(a):
    id, f, out, size = a; im = frame(id, f); im = im if size == w else cv2.resize(im, (size, size * 9 // 16), interpolation=cv2.INTER_AREA); cv2.imwrite(f'{out}/{f:05d}.png', im, [cv2.IMWRITE_PNG_COMPRESSION, 2])
if __name__ == '__main__':
    a = sys.argv[1:]; id = a[0]; opt = dict(zip(a[1::2], a[2::2])); out = opt.get('--out', f'{C}/room/out/{id}'); os.makedirs(out, exist_ok=True); size = int(opt.get('--size', w))
    fr = [int(x) for x in opt['--frames'].split(',')] if '--frames' in opt else range(len(json.load(open(f'{C}/room/wall/{id}.json'))['rect']))
    with ProcessPoolExecutor(2) as ex: list(ex.map(one, [(id, f, out, size) for f in fr], chunksize=10))
