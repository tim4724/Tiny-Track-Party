"""The room parts of finish-d in 4K: every frame was rendered at its own moment (room/uhd.py), so nothing is made in between; the TV's 4K picture is laid into the hole.
python3 master/work/finish-d/scripts/room4k.py [press|fd] [frames..]   -> work/finish-d/parts/<shot>/00000.jpg   (from scratch/studio; film frame of the shot)"""
import cv2, json, os, sys, numpy as np
D = 'master/work/finish-d'; W, H = 3840, 2160; OFF = {'press': 0, 'fd': 45}; NEED = {'press': range(3, 33), 'fd': range(0, 84)}
ease = lambda x: (lambda t: t * t * (3 - 2 * t))(min(1, max(0, x)))
PACE = {'fd': lambda f: 14 + sum(1.45 - .77 * ease((i - 34) / 34) for i in range(f)), 'press': lambda f: f}
Q = {}
def quad(id, f):
    if id not in Q: Q[id] = {int(k): np.float32(v) * np.float32([W, H]) for k, v in json.load(open(f'{D}/room/out/{id}.json')).items()}
    q = Q[id]; a = int(f); return q[a] if a == f else q[a] * (1 - f + a) + q[a + 1] * (f - a)
def rim(r, q, band=9, grow=7, S=4):
    """crew-fd/rim.py at three times the size, worked out only round the TV"""
    x0, y0 = np.maximum(np.floor(q.min(0)).astype(int) - 24, 0); x1, y1 = np.minimum(np.ceil(q.max(0)).astype(int) + 24, (W, H)); z = r[y0:y1, x0:x1]; h, w = z.shape[:2]
    big = np.zeros((h * S, w * S), np.uint8); cv2.fillConvexPoly(big, np.round((q - np.float32([x0, y0])) * S * 16 - .5).astype(np.int32), 255, cv2.LINE_8, 4)
    cov = cv2.resize(big, (w, h), interpolation=cv2.INTER_AREA).astype(np.float32) / 255; k = np.ones((band, band), np.uint8)
    near = (cv2.dilate(cov, k, borderType=cv2.BORDER_REPLICATE) > 0) & (cv2.erode(cov, k, borderType=cv2.BORDER_REPLICATE) < 1)
    a = z[..., 3]; bright = (z[..., :3].max(2) > 60 * np.maximum(a, 1) / 255) & (a > 40); hand = cv2.dilate(bright.astype(np.uint8), np.ones((grow, grow), np.uint8)) > 0
    m = near & ~hand; dark = m & (a > 250); col = np.median(z[dark][:, :3], 0) if dark.sum() > 20 else np.float32([20, 17, 15])
    z[m, :3] = col * (1 - cov[m])[:, None]; z[m, 3] = 255 * (1 - cov[m]); return r
def room(id, f):
    r = cv2.imread(f'{D}/room/out/{id}/{f:05d}.png', -1).astype(np.float32); r[..., :3] *= r[..., 3:] / 255
    q = quad(id, PACE[id](f)); r = rim(r, q)
    p = cv2.imread(f'{D}/plates/tv4k/{id}/{f + OFF[id]:05d}.jpg'); h, w = p.shape[:2]; assert w == W
    # the picture is about twice as large as its place on the wall: warped at twice the size, then halved, only round the TV
    x0, y0 = np.floor(q.min(0)).astype(int) - 2; x1, y1 = np.ceil(q.max(0)).astype(int) + 2
    M = cv2.getPerspectiveTransform(np.float32([[-.5, -.5], [w - .5, -.5], [w - .5, h - .5], [-.5, h - .5]]), (q - np.float32([x0, y0])) * 2 - .5)
    tv = cv2.resize(cv2.warpPerspective(p, M, (2 * int(x1 - x0), 2 * int(y1 - y0)), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE), (int(x1 - x0), int(y1 - y0)), interpolation=cv2.INTER_AREA).astype(np.float32)
    a, b, c, d = max(x0, 0), max(y0, 0), min(x1, W), min(y1, H); o = r[..., :3]; al = r[..., 3:] / 255; o[b:d, a:c] += tv[b - y0:d - y0, a - x0:c - x0] * (1 - al[b:d, a:c])
    return np.rint(o.clip(0, 255)).astype(np.uint8)
def save(id, f):
    d = f'{D}/parts/{id}'; os.makedirs(d, exist_ok=True); cv2.imwrite(f'{d}/{f:05d}.jpg', room(id, f), [cv2.IMWRITE_JPEG_QUALITY, 98, cv2.IMWRITE_JPEG_SAMPLING_FACTOR, cv2.IMWRITE_JPEG_SAMPLING_FACTOR_420])
if __name__ == '__main__':
    for id in [sys.argv[1]] if len(sys.argv) > 1 else NEED:
        for f in map(int, sys.argv[2:]) if len(sys.argv) > 2 else NEED[id]: save(id, f)
        print(id, len(os.listdir(f'{D}/parts/{id}')))
