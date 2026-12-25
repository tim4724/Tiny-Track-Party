"""Every title of the film at 3840x2160 straight RGBA -> master/titles/<clip>/<png>.   python3 scratch/studio/master/work/titles/titles.py   (type.mjs first)
crew-screens/titles.py's drawing on lettering twice as large (7680), every length doubled, then one step down to 3840. Prints how it compares with the 1920 PNG of the clip."""
import cv2, os, numpy as np
D = os.path.dirname(os.path.abspath(__file__)); S = os.path.abspath(D + '/../../..'); INK = np.float32([0x45, 0x27, 0x16]); PAD = 90
#  clip, png, lettering, centre in 1920x1080, scale (crew-screens lay()); fit: the end card's two were moved and scaled again by hand, their place is measured from the PNG itself
T = [('join-a', 'scan-play', 'scan-play', (1140, 150), .8), ('steer-f', 'tilt', 'tilt', (960, 150), 1), ('together-b', 'players', 'players', (960, 150), 1), ('tracks-c', 'title', 'tracks', (960, 150), 1),
     ('where-a', 'web', 'web', (960, 150), 1), ('where-a', 'android-tv', 'android-tv', (960, 150), 1), ('where-a', 'apple-tv', 'apple-tv', (960, 150), 1), ('end-a', 'wordmark', 'wordmark', None, .92 * .89), ('end-a', 'url', 'url', None, .94 * .89)]
def drift(name):
    """Chromium puts the words on whole pixels: at twice the size they may stand half a pixel elsewhere (3840 pixels)"""
    a, b = (cv2.imread(f'{D}/type/{name}{v}.png', -1)[..., 3].astype(np.float32) for v in ('1', '')); b = cv2.resize(b, (3840, 2160), interpolation=cv2.INTER_AREA); ys, xs = np.nonzero(a > 5); r = np.s_[ys.min() - 20:ys.max() + 20, xs.min() - 20:xs.max() + 20]
    M = np.eye(2, 3, dtype=np.float32); cc, M = cv2.findTransformECC(b[r], a[r], M, cv2.MOTION_TRANSLATION, (3, 200, 1e-9)); return M[0, 2], M[1, 2]
def box(name):
    ys, xs = np.nonzero(cv2.imread(f'{D}/type/{name}1.png', -1)[..., 3] > 5); return xs.min(), ys.min(), xs.max() + 1, ys.max() + 1
def ringed(name):
    """premultiplied, 7680 scale, the original's crop doubled"""
    im = cv2.imread(f'{D}/type/{name}.png', -1); p = 2 * PAD; x0, y0, x1, y1 = (2 * int(v) for v in box(name)); im = cv2.copyMakeBorder(im, p, p, p, p, cv2.BORDER_CONSTANT)[y0:y1 + 2 * p, x0:x1 + 2 * p].astype(np.float32); a = im[..., 3:] / 255; col = im[..., :3]
    d = cv2.distanceTransform((a[..., 0] < .5).astype(np.uint8), cv2.DIST_L2, cv2.DIST_MASK_PRECISE); ring = lambda e: np.clip(2 * e - d, 0, 1)[..., None].astype(np.float32)          # d counts from pixel middles: e + .5 - d at the old size is 2e - .5 + .5 - d here
    down = lambda r, n: np.maximum.reduce([cv2.warpAffine(r, np.float32([[1, 0, 0], [0, 1, i]]), r.shape[1::-1]).reshape(r.shape) for i in range(0, 2 * n + 1)])
    if name == 'wordmark': w = ring(18); A = down(ring(32), 10); rgb = INK * (A - w) + 255 * w
    else: A = down(np.maximum(ring(17), a), 8); rgb = INK * A
    rgb = rgb * (1 - a) + col * a; A = np.maximum(A, a)
    sh = cv2.GaussianBlur(cv2.warpAffine(A[..., 0], np.float32([[1, 0, 0], [0, 1, 20]]), A.shape[1::-1]), (0, 0), 32)[..., None] * .28
    return np.dstack([rgb + INK * sh * (1 - A), (A + sh * (1 - A)) * 255])
def lay(q, kx, ky, x, y):
    """crop pixel u (of the 3840 drawing) goes to x + kx * u on the 1920 picture -> 3840x2160 premultiplied"""
    M = np.float64([[2 * kx, 0, 4 * x + kx - .5], [0, 2 * ky, 4 * y + ky - .5]]); return cv2.resize(cv2.warpAffine(q, M, (7680, 4320), flags=cv2.INTER_LINEAR), (3840, 2160), interpolation=cv2.INTER_AREA)
half = lambda p: cv2.resize(p, (1920, 1080), interpolation=cv2.INTER_AREA)
def old(clip, png): i = cv2.imread(f'{S}/clips/{clip}/{png}.png', -1).astype(np.float32); return np.dstack([i[..., :3] * i[..., 3:] / 255, i[..., 3]])
for clip, png, name, xy, s in T:
    q = ringed(name); w0, h0 = q.shape[1] / 2, q.shape[0] / 2; ref = old(clip, png); r2 = lambda v: int(np.rint(v))
    if xy: w, h = r2(r2(w0 * .5) * s), r2(r2(h0 * .5) * s); k = .5 * s, .5 * s; dx, dy = drift(name); at = round(xy[0] - w / 2) + dx * k[0], round(xy[1] - h / 2) + dy * k[1]; print('   Chromium moved it by', dx, dy)
    else:
        k = (s / 2, s / 2); ys, xs = np.nonzero(ref[..., 3] > 0); c = (xs.min() + xs.max() + 1) / 2, (ys.min() + ys.max() + 1) / 2; at = c[0] - w0 * k[0] / 2, c[1] - h0 * k[1] / 2
        for _ in range(3):          # where the PNG really has it
            m = half(lay(q, *k, *at)); M = np.eye(2, 3, dtype=np.float32); g = lambda i: (i[..., 3] + i[..., 2]).astype(np.float32); cc, M = cv2.findTransformECC(g(m), g(ref), M, cv2.MOTION_AFFINE, (3, 200, 1e-9)); a, b = M[0, 0], M[1, 1]
            at = a * (at[0] - .5) + M[0, 2] + .5, b * (at[1] - .5) + M[1, 2] + .5; k = k[0] * a, k[1] * b
        print('   fit', name, 'scale', k[0] * 2, k[1] * 2, 'at', at, 'ecc', cc)
    p = lay(q, *k, *at); A = p[..., 3:]; o = p.copy(); o[..., :3] = np.where(A > 0, p[..., :3] / np.maximum(A, 1e-3) * 255, 0); o = np.clip(o + .5, 0, 255).astype(np.uint8); os.makedirs(f'{S}/master/titles/{clip}', exist_ok=True); cv2.imwrite(f'{S}/master/titles/{clip}/{png}.png', o)
    # check from the file: premultiplied, shrunk to 1920
    f = cv2.imread(f'{S}/master/titles/{clip}/{png}.png', -1).astype(np.float32); f[..., :3] *= f[..., 3:] / 255; m = half(f); d = abs(m - ref); M = np.eye(2, 3, dtype=np.float32); cc, M = cv2.findTransformECC(m[..., 3], ref[..., 3], M, cv2.MOTION_TRANSLATION, (3, 200, 1e-9))
    bb = lambda i: (lambda y, x: (int(x.min()), int(y.min()), int(x.max()) + 1, int(y.max()) + 1))(*np.nonzero(i[..., 3] > 127)); on = ref[..., 3] > 4
    print(f'{clip}/{png}: {o.shape[1]}x{o.shape[0]}  shift {M[0, 2]:+.3f} {M[1, 2]:+.3f} px  mean diff on the title {d[on].mean():.2f}, max {d.max():.0f}/255  box {bb(m)} was {bb(ref)}')
