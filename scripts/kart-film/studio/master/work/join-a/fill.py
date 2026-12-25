"""Hands 164 .. 211 that were not rendered whole: the two whole keys beside them carried to the frame by the phone's corners (as comp.py does between keys), the thumb's own render of that frame laid over, soft at its edge.
   python3 fill.py -> room/hands/join-a/mia-<f>.png + -glass.png (delete these, never the whole ones, to redo)"""
import sys, os, json, cv2, numpy as np
sys.dont_write_bytecode = True; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); import comp
C = comp.C; W, H = comp.w, comp.h; G = json.load(open(f'{C}/room/wall/join-a.json'))['glass']['mia']; WHOLE = (163, 173, 182, 185, 188, 191, 194, 199, 205, 211); CROP = [2360, 3600, 1130, 1980]
enc = lambda x: np.where(x <= .0031308, x * 12.92, 1.055 * np.clip(x, 0, 1) ** (1 / 2.4) - .055)
f0, d = 8, 22                                                       # the render's outermost pixels are the denoiser's edge: not used; then the blend
x0, x1, y0, y1 = CROP; X, Y = np.arange(W), np.arange(H); r = lambda a, lo, hi: np.clip((np.minimum(a - lo, hi - 1 - a) - f0) / d, 0, 1)
M = np.minimum.outer(r(Y, y0, y1), r(X, x0, x1)).astype(np.float32); M = (M * M * (3 - 2 * M))
def fill(f, src=f'{C}/room/crop/join-a', out=f'{C}/room/hands/join-a'):
    lo, hi = max(k for k in WHOLE if k < f), min(k for k in WHOLE if k > f); a, ma, va = comp.layer('join-a', 'mia', lo, G, f); b, mb, vb = comp.layer('join-a', 'mia', hi, G, f); e = (f - lo) / (hi - lo); p, q = (1 - e) * (va + 1e-4), e * (vb + 1e-4); e = q / (p + q)
    t = a * (1 - e) + b * e; m = ma * (1 - e[..., 0]) + mb * e[..., 0]
    i = cv2.imread(f'{src}/mia-{f:05d}.png', -1).astype(np.float32); i[..., :3] *= i[..., 3:] / 255; g = cv2.imread(f'{src}/mia-{f:05d}-glass.png', -1).astype(np.float32) / 65535; g = np.where(g <= .04045, g / 12.92, ((g + .055) / 1.055) ** 2.4) * 255
    t = t * (1 - M[..., None]) + i * M[..., None]; m = m * (1 - M) + g * M
    al = np.clip(t[..., 3:], 0, 255); c = np.clip(t[..., :3] * 255 / np.maximum(al, .5), 0, 255); n = f'{out}/mia-{f:05d}'
    cv2.imwrite(n + '-glass.png', np.clip(enc(np.clip(m / 255, 0, 1)) * 65535 + .5, 0, 65535).astype(np.uint16)); cv2.imwrite(n + '.png', np.dstack([c, al]).__add__(.5).astype(np.uint8), [cv2.IMWRITE_PNG_COMPRESSION, 2])
if __name__ == '__main__':
    for f in range(164, 211):
        if f not in WHOLE: fill(f)
