# The TV's pictures for the finale: e3 is the plate, goes white (20..28, full for three frames), and the white opens on
# the golden road of e4 rushing at us, radially blurred; it slows into the calm race, and before the logo lands the race
# has gone soft into the sunset that stands behind it. Written to cache/tv-e3 and cache/tv-e4.
#   python3 scripts/film/room/tvmix.py
import os
import numpy as np, cv2
HERE = os.path.dirname(os.path.abspath(__file__)); P = os.path.dirname(HERE) + '/plates/tv'
N3, N4 = 110, 120; W, H = 1920, 1080; BURST = 30; VP = (1010, 330)          # where the road comes from
sm = lambda x: (lambda k: k * k * (3 - 2 * k))(float(np.clip(x, 0, 1)))
load = lambda d, i: cv2.imread(f'{P}/{d}/{i:05d}.jpg').astype(np.float32)
speed = [4.5 * .5 ** (max(0, g - 34) / 7) + .16 for g in range(BURST - 2, N3 + N4)]; took = np.r_[0, np.cumsum(speed)]; took *= 118 / took[-1]

def road(g):
    t = float(took[max(0, g - BURST + 2)]); i = int(t); a = t - i; im = load('e4', i) * (1 - a) + load('e4', min(119, i + 1)) * a
    z = .55 * (1 - sm((g - 38) / 30))                         # the rush: every point smeared away from the vanishing point
    if z > .01:
        s = cv2.resize(im, (W // 2, H // 2), interpolation=cv2.INTER_AREA); acc = np.zeros_like(s); n = 40
        for k in range(n):
            q = 1 + z * (k / n) ** 1.3; M = np.float32([[q, 0, VP[0] / 2 * (1 - q)], [0, q, VP[1] / 2 * (1 - q)]]); acc += cv2.warpAffine(s, M, (W // 2, H // 2), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
        k = min(1, z / .12); im = im * (1 - k) + cv2.resize(acc / n, (W, H), interpolation=cv2.INTER_CUBIC) * k
    return im

y, x = np.mgrid[0:H, 0:W].astype(np.float32); D = np.hypot((x - VP[0]) / W, (y - VP[1] - 60) / H * .75)
bgr = lambda c: np.array([int(c[i:i + 2], 16) for i in (5, 3, 1)], np.float32)
def grad(d, *stops):
    p = [s[0] for s in stops]; c = np.array([bgr(s[1]) for s in stops]); return np.stack([np.interp(d, p, c[:, i]) for i in range(3)], -1).astype(np.float32)
SUN = grad(D, (0, '#fff0c4'), (.10, '#ffd98c'), (.28, '#ffb040'), (.52, '#f38c2c'), (.9, '#b65f22'))
CORE = np.exp(-(D / .20) ** 2)[..., None]

for d in ('tv-e3', 'tv-e4'): os.makedirs(f'{HERE}/cache/{d}', exist_ok=True)
for g in range(N3 + N4):
    if g < BURST - 2:
        im = load('e3', int(min(g, 13 + max(0, g - 13) * .16))); k = float(np.clip((g - 19) / 9, 0, 1)) ** 1.9; im = im * (1 - k) + 255 * k
    else:
        im = road(g); hot = .95 * .5 ** ((g - 34) / 9) if g > 34 else .95; im = im * (1 - .62 * hot) + SUN * (.30 + .70 * im.mean(2, keepdims=True) / 130) * .62 * hot
        im = 255 - (255 - im) * (1 - np.clip(CORE * hot * 1.1, 0, 1) * (np.array([.62, .86, 1.0], np.float32)))        # the light it all comes out of
        w = 1 - sm((g - BURST) / 3.2); im = im * (1 - w) + 255 * w
        b = 46 * sm((g - 96) / 24)
        if b > .5:
            s = cv2.resize(im, (W // 4, H // 4), interpolation=cv2.INTER_AREA); s = cv2.GaussianBlur(s, (0, 0), b / 4, borderType=cv2.BORDER_REPLICATE); q = cv2.resize(s, (W, H), interpolation=cv2.INTER_CUBIC); k = min(1, b / 6); im = im * (1 - k) + q * k
        k = .80 * sm((g - 98) / 20); im = im * (1 - k) + SUN * k
    d, f = ('tv-e3', g) if g < N3 else ('tv-e4', g - N3)
    cv2.imwrite(f'{HERE}/cache/{d}/{f:05d}.jpg', np.clip(im + np.random.default_rng(g).uniform(-.5, .5, (H, W, 1)), 0, 255).astype(np.uint8), [cv2.IMWRITE_JPEG_QUALITY, 95])
