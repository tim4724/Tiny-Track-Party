"""Edge, soft shadow and place: type/*.png (3840 coverage) -> titles/*.png (1920x1080 straight RGBA)."""
import cv2, json, numpy as np, os
D = os.path.dirname(os.path.abspath(__file__)); OUT = os.path.join(D, '..', 'titles'); os.makedirs(OUT, exist_ok=True); INK = np.float32([0x45, 0x27, 0x16])
def ringed(name):
    im = cv2.imread(f'{D}/type/{name}.png', -1); ys, xs = np.nonzero(im[..., 3] > 5); im = im[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
    pad = 90; im = cv2.copyMakeBorder(im, pad, pad, pad, pad, cv2.BORDER_CONSTANT).astype(np.float32); a = im[..., 3:] / 255; col = im[..., :3]
    d = cv2.distanceTransform((a[..., 0] < .5).astype(np.uint8), cv2.DIST_L2, cv2.DIST_MASK_PRECISE); ring = lambda e: np.clip(e + .5 - d, 0, 1)[..., None].astype(np.float32)
    down = lambda r, n: np.maximum.reduce([cv2.warpAffine(r, np.float32([[1, 0, 0], [0, 1, i]]), r.shape[1::-1]).reshape(r.shape) for i in range(0, n + 1)])
    if name == 'wordmark': w = ring(18); A = down(ring(32), 10); rgb = INK * (A - w) + 255 * w            # the logo stands on a white sticker
    else: A = down(np.maximum(ring(17), a), 8); rgb = INK * A
    rgb = rgb * (1 - a) + col * a; A = np.maximum(A, a)
    sh = cv2.GaussianBlur(cv2.warpAffine(A[..., 0], np.float32([[1, 0, 0], [0, 1, 10]]), A.shape[1::-1]), (0, 0), 16)[..., None] * .28   # just enough to lift it off a bright sky
    rgb = rgb + INK * sh * (1 - A); A = A + sh * (1 - A); q = cv2.resize(np.dstack([rgb, A * 255]), None, fx=.5, fy=.5, interpolation=cv2.INTER_AREA)
    return q
def lay(name, xy, scale=1, out=None):
    q = ringed(name); q = cv2.resize(q, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA) if scale != 1 else q; h, w = q.shape[:2]; c = np.zeros((1080, 1920, 4), np.float32); x, y = round(xy[0] - w / 2), round(xy[1] - h / 2)
    x0, y0 = max(0, x), max(0, y); c[y0:y + h, x0:x + w] = q[y0 - y:y0 - y + min(h, 1080 - y0), x0 - x:x0 - x + min(w, 1920 - x0)]
    A = c[..., 3:]; c[..., :3] = np.where(A > 0, c[..., :3] / np.maximum(A, 1e-3) * 255, 0); cv2.imwrite(out or f'{OUT}/{name}.png', np.clip(c + .5, 0, 255).astype(np.uint8)); print(name, w - 90, 'x', h - 90)
if __name__ == '__main__':
    for n, xy in json.load(open(f'{D}/type/place.json')).items(): lay(n, xy)
    lay('players', [960, 503], .88, f'{OUT}/players-mid.png')                     # just over the cross of the four-way split, clear of the HUD and the karts
    lay('scan-play', [960, 960], .85, f'{OUT}/scan-play-low.png')                  # for a lobby whose own wordmark fills the top
    lay('scan-join', [960, 960], .85, f'{OUT}/scan-join-low.png')
