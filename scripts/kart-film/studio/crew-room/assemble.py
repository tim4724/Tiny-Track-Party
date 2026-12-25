# Puts a clip together from plates and room frames.   python3 scratch/studio/crew-room/assemble.py <clip id|part id> [--draft dir]
# The plates (TV pictures, browser) are laid in here at 60 a second; room frames between two rendered keys are moved from both sides.
import sys, os, json, glob, subprocess
import multiprocessing as mp
import cv2, numpy as np
from rim import rim          # room-final: the TV hole's clean edge
C = os.path.dirname(os.path.abspath(__file__)); S = os.path.dirname(C); W, H = 1280, 720
OUT = C + '/room/out'
def fit(im): return im if im.shape[1] == W else cv2.resize(im, (W, H), interpolation=cv2.INTER_AREA if im.shape[1] > W else cv2.INTER_CUBIC)
def plate(id, f):
    p = f'{C}/plates/tv/{id}/{f:05d}.jpg'; return fit(cv2.imread(p))
# ---- the room: rendered every few frames with a hole where the TV's picture is; the frames between are made here
_f, _k, _q, _w = {}, {}, {}, {}
TVPLATE = {'eb': ('native/cover', 0), 'fa': ('tv/fa', 45), 'fb': ('tv/fb', 45), 'fc': ('tv/fc', 45)}
LOBBY = {'wa2': ('crew-screens/plates/join-d', 176), 'wa3': ('crew-join/plates/tv/join-b', 256)}          # two moments of the real lobby: Ava joins on frame 34; all four are in
PACE = {'fa': lambda f: 14 + sum(1.45 - .77 * ease((i - 34) / 34) for i in range(f))}         # the reaction a little quicker, the hold a little calmer
def keys(id):
    if id not in _k: _k[id] = sorted(int(os.path.basename(p)[:5]) for p in glob.glob(f'{OUT}/{id}/*.png')); assert _k[id], id
    return _k[id]
def rendered(id, f):
    if (id, f) not in _f:
        for k in [k for k in _f if k[0] != id or abs(k[1] - f) > 40]: del _f[k]
        im = cv2.imread(f'{OUT}/{id}/{f:05d}.png', -1).astype(np.float32); im[..., :3] *= im[..., 3:] / 255
        _f[(id, f)] = cv2.resize(im, (W, H), interpolation=cv2.INTER_CUBIC) if im.shape[1] != W else im
    return _f[(id, f)]
def quad(id, f):
    if id not in _q: _q[id] = {int(k): np.float32(v) * np.float32([W, H]) for k, v in json.load(open(f'{OUT}/{id}.json')).items()}
    q = _q[id]; m = max(q); f = min(max(f, 0), m); a = int(f)
    return q[a] if a == f or a + 1 not in q else q[a] * (1 - f + a) + q[a + 1] * (f - a)
def shift(im, a, b):
    """im as the wall would be seen from another frame's camera: the TV's corners a go to b"""
    M = cv2.getPerspectiveTransform(a, b); return cv2.warpPerspective(im, M, (W, H), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE), cv2.warpPerspective(np.ones((H, W), np.float32), M, (W, H))
_dis = cv2.DISOpticalFlow_create(cv2.DISOPTICAL_FLOW_PRESET_MEDIUM)
X, Y = np.meshgrid(np.arange(W, dtype=np.float32), np.arange(H, dtype=np.float32))
def trusted(ab, ba, g):
    """Only what both directions agree on and what has a drawing to hold on to counts; the blank white of a phone's screen takes its way from the edges round it."""
    out = []
    for u, v, im in ((ab, ba, g[0]), (ba, ab, g[1])):
        back = cv2.remap(v, X + u[..., 0], Y + u[..., 1], cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE); err = np.linalg.norm(u + back, axis=2)
        i = im.astype(np.float32); edge = cv2.blur(cv2.magnitude(cv2.Sobel(i, cv2.CV_32F, 1, 0), cv2.Sobel(i, cv2.CV_32F, 0, 1)), (5, 5)); w = np.exp(-(err / .35) ** 2) * np.minimum(1, edge / 40) + 1e-5
        num = den = 0
        for sg, k in ((2, 1), (6, .1), (18, .01), (50, .001)): num = num + k * cv2.GaussianBlur(u * w[..., None], (0, 0), sg); den = den + k * cv2.GaussianBlur(w, (0, 0), sg)
        out.append(num / den[..., None])
    return out
def flows(id, a, b):
    """The hands' way from frame a to b, both seen by b's camera"""
    if (id, a, b) not in _w:
        _w.clear(); A, _ = shift(rendered(id, a), quad(id, a), quad(id, b)); B = rendered(id, b); g = [cv2.cvtColor(x[..., :3].clip(0, 255).astype(np.uint8), cv2.COLOR_BGR2GRAY) for x in (A, B)]
        ab, ba = _dis.calc(*g, None), _dis.calc(*g[::-1], None); _w[(id, a, b)] = [cv2.GaussianBlur(ab, (0, 0), 2), cv2.GaussianBlur(ba, (0, 0), 2)], trusted(ab, ba, g)
    return _w[(id, a, b)]
def between(id, f):
    ks = keys(id)
    if f in ks: return rendered(id, int(f))
    if f < ks[0] or f > ks[-1]: return rendered(id, ks[0] if f < ks[0] else ks[-1])
    b = next(k for k in ks if k > f); a = ks[ks.index(b) - 1]; t = (f - a) / (b - a)
    A, va = shift(rendered(id, a), quad(id, a), quad(id, b)); B = rendered(id, b); w = ((1 - t) * va)[..., None]
    ft = lambda m, u: cv2.remap(m, X + u[..., 0], Y + u[..., 1], cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    # both keys moved to the moment t, in b's camera, along both flows; at each spot the one counts whose two keys agree better
    r = []
    for fab, fba in flows(id, a, b):
        A2, B2 = ft(A, -t * fab), ft(B, -(1 - t) * fba); r.append(((A2 * w + B2 * t) / np.maximum(w + t, 1e-4), cv2.GaussianBlur(np.abs(A2 - B2).max(2), (0, 0), 1.5)))
    k = cv2.GaussianBlur((r[1][1] < r[0][1] - 1.5).astype(np.float32), (0, 0), 1)[..., None]; m = r[0][0] * (1 - k) + r[1][0] * k
    return shift(m, quad(id, b), quad(id, f))[0]
def picture(id, f):
    if id in LOBBY: d, o = LOBBY[id]; return cv2.imread(f'{S}/{d}/{f + o:05d}.jpg')
    if id == 'eb':                                                    # the start picture's wordmark a third larger on its own flat ground: it has to be read from the back of a room
        c = cv2.imread(f'{C}/plates/native/cover/00000.png'); h, w = c.shape[:2]; k = 1.36; return cv2.warpAffine(c, np.float32([[k, 0, w / 2 * (1 - k)], [0, k, h * .47 * (1 - k)]]), (w, h), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)
    d, o = TVPLATE.get(id, ('tv/' + id, 0)); fs = f'{C}/plates/{d}/%05d'; g = f + o
    for g in range(g, -1, -1):
        for e in ('.jpg', '.png'):
            if os.path.exists(fs % g + e): return cv2.imread(fs % g + e)
def room(id, f):
    g = PACE[id](f) if id in PACE else f                              # the hands' own time
    r = between(id, g); q = quad(id, g); p = picture(id, f); w = int(max(np.ptp(q[:, 0]) * 2, 64)); w = min(w, p.shape[1]); p = cv2.resize(p, (w, round(w * 9 / 16)), interpolation=cv2.INTER_AREA)
    h, w = p.shape[:2]; M = cv2.getPerspectiveTransform(np.float32([[-.5, -.5], [w - .5, -.5], [w - .5, h - .5], [-.5, h - .5]]), q * 2 - .5)       # at twice the size, then halved: clean edges
    tv = cv2.resize(cv2.warpPerspective(p, M, (2 * W, 2 * H), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE), (W, H), interpolation=cv2.INTER_AREA)
    r = rim(r, q)
    return (r[..., :3] + tv * (1 - r[..., 3:] / 255)).clip(0, 255).astype(np.uint8)
def clean(r, q):
    """The bezel's inner edge comes out of the renderer a little ragged; where it runs straight across the picture, smooth it along itself."""
    if abs(q[0, 1] - q[1, 1]) > .5: return r
    r = r.copy(); x0, y0, x1, y1 = q[0, 0], q[0, 1], q[2, 0], q[2, 1]; a, b = max(0, int(x0) + 6), min(W, int(x1) - 6); c, d = max(0, int(y0) + 6), min(H, int(y1) - 6)
    # only where the TV's picture itself shows beside the edge: a hand in front of the bezel stays as it is
    see = (r[..., 3] < 90).astype(np.float32)
    def soften(u, v, k, t0, t1, inside):                                # rows u..v (or columns), k: 0 along x, 1 along y
        if u < 0 or v > (H if k == 0 else W) or not 0 <= inside < (H if k == 0 else W): return
        m = cv2.erode((see[inside, t0:t1] if k == 0 else see[t0:t1, inside])[None], np.ones((1, 25)))[0]
        if k == 0: z = r[u:v, t0:t1]; z[:] = np.where(m[None, :, None] > 0, cv2.blur(z, (9, 1)), z)
        else: z = r[t0:t1, u:v]; z[:] = np.where(m[:, None, None] > 0, cv2.blur(z, (1, 9)), z)
    if b > a:
        soften(int(y0) - 2, int(y0) + 4, 0, a, b, int(y0) + 6); soften(int(y1) - 2, int(y1) + 4, 0, a, b, int(y1) - 6)
    if d > c:
        soften(int(x0) - 2, int(x0) + 4, 1, c, d, int(x0) + 6); soften(int(x1) - 2, int(x1) + 4, 1, c, d, int(x1) - 6)
    return r
def push(im, k, cy=.5):
    """a small slow push made in the edit, for a camera that stands still"""
    return cv2.warpAffine(im, np.float32([[k, 0, W / 2 * (1 - k)], [0, k, H * cy * (1 - k)]]), (W, H), flags=cv2.INTER_CUBIC)
ease = lambda x: (lambda t: t * t * (3 - 2 * t))(min(1, max(0, x)))
# ---- the browser: a pale desk, the window, the game in it
_c = {}
def desk():
    y = np.linspace(0, 1, H)[:, None, None]; a, b = np.array([250, 226, 200.]), np.array([246, 238, 226.]); return np.broadcast_to(a * (1 - y) + b * y, (H, W, 3)).copy()
def browser(pic, k, w, v, z=1.0):
    if k not in _c:
        o = cv2.imread(f'{C}/plates/browser-{k}.png', cv2.IMREAD_UNCHANGED).astype(np.float32); _c[k] = o
    o = _c[k]; s = 3; w3, h3 = W * s, H * s
    gw, gh = round(w3 * w), round(h3 * w); x, y = round((w3 - gw) / 2), round(h3 * v - gh / 2)
    M = lambda m: cv2.warpAffine(m, np.float32([[z / s, 0, W / 2 * (1 - z)], [0, z / s, H * v * (1 - z)]]), (W, H), flags=cv2.INTER_AREA)
    if (k, z) not in _c: _c[(k, z)] = cv2.resize(o, (W, H), interpolation=cv2.INTER_AREA) if z == 1 else M(o)
    ov = _c[(k, z)]; a = ov[..., 3:] / 255
    base = desk(); base = base * (1 - a) + ov[..., :3] * a
    x0, y0, x1, y1 = [round(q) for q in ((W - W * w * z) / 2, H * v - H * w * z / 2, (W + W * w * z) / 2, H * v + H * w * z / 2)]
    base[y0:y1, x0:x1] = cv2.resize(pic, (x1 - x0, y1 - y0), interpolation=cv2.INTER_AREA); return base.clip(0, 255).astype(np.uint8)
def mix(a, b, k): return cv2.addWeighted(a, 1 - k, b, k, 0)
def where_b(f):
    p = cv2.imread(f'{C}/plates/tv/wb/{f:05d}.jpg')
    if f < 78: return browser(p, 'a', .66, .60)
    k = ease((f - 78) / 26); r = room('wb', f)
    return r if k >= 1 else mix(browser(p, 'a', .66, .60), r, k)
# where-a: each screen moves slowly towards us: 5 percent in 1.6 s, about the gap between the names and the screen, so neither runs into the other
_s = {}
def still(id, f, o, cx, cy):
    """A room still rendered at 4K with the lobby laid in, moving in: (cx, cy) is the point that stays where it is."""
    if id not in _s:
        im = cv2.imread(f'{OUT}/uhd/{id}/00000.png', -1).astype(np.float32); im[..., :3] *= im[..., 3:] / 255
        q = np.float32(json.load(open(f'{OUT}/{id}.json'))['0']) * np.float32([im.shape[1], im.shape[0]]); im = rim(im, q); _s[id] = im, q
    im, q = _s[id]; h, w = im.shape[:2]; k = 1 + .05 * f / 96; p = picture(id, f + o); ph, pw = p.shape[:2]
    if pw > 2560: p = cv2.resize(p, (2560, 1440), interpolation=cv2.INTER_AREA); ph, pw = 1440, 2560
    M = cv2.getPerspectiveTransform(np.float32([[-.5, -.5], [pw - .5, -.5], [pw - .5, ph - .5], [-.5, ph - .5]]), q - .5)
    tv = cv2.warpPerspective(p, M, (w, h), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    full = im[..., :3] + tv * (1 - im[..., 3:] / 255); s = k * 2 * W / w                                     # to twice the clip's size, then halved
    big = cv2.warpAffine(cv2.GaussianBlur(full, (0, 0), .6), np.float32([[s, 0, 2 * W * cx * (1 - k)], [0, s, 2 * H * cy * (1 - k)]]), (2 * W, 2 * H), flags=cv2.INTER_LINEAR)
    return cv2.resize(big, (W, H), interpolation=cv2.INTER_AREA).clip(0, 255).astype(np.uint8)
def window(p, f):
    """The browser window with the game in it, laid together at three times the size, moving in the same way."""
    if 'win' not in _s:
        o = cv2.imread(f'{C}/plates/browser-b.png', cv2.IMREAD_UNCHANGED).astype(np.float32); h, w = o.shape[:2]; a = o[..., 3:] / 255; y = np.linspace(0, 1, h, dtype=np.float32)[:, None, None]
        _s['win'] = (np.float32([250, 226, 200]) * (1 - y) + np.float32([246, 238, 226]) * y) * (1 - a) + o[..., :3] * a
    b = _s['win'].copy(); h, w = b.shape[:2]; gw, gh = round(w * .62), round(h * .62); x, y = round((w - gw) / 2), round(h * .618 - gh / 2); b[y:y + gh, x:x + gw] = cv2.resize(p, (gw, gh), interpolation=cv2.INTER_AREA)
    k = 1 + .05 * f / 96; s = k * 2 * W / w; big = cv2.warpAffine(cv2.GaussianBlur(b, (0, 0), .5), np.float32([[s, 0, W * (1 - k)], [0, s, 2 * H * .35 * (1 - k)]]), (2 * W, 2 * H), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    return cv2.resize(big, (W, H), interpolation=cv2.INTER_AREA).clip(0, 255).astype(np.uint8)
WHERE = (123, 90, 144)                                                # frames: browser, Android TV, Apple TV
def where_a(f):
    a, b, _ = WHERE
    if f < a: return window(cv2.imread(f'{C}/plates/tv/wa1/{f:05d}.jpg'), f)
    f -= a
    if f < b: return still('wa2', f, -8, .47, .19)
    return still('wa3', f - b, 0, .62, .19)          # .62: the tree stays whole at the right edge
def together_a(f):
    if f < 102: return plate('ta1', f)
    f -= 102
    return plate('ta5', f) if f <= 58 else room('ta5', f)
CLIPS = {
 'together-a': (348, together_a),
 'together-b': (290, lambda f: room('tb', f) if f < 160 else plate('tb', f)),
 'together-d': (340, lambda f: plate('td', f) if f <= 90 else room('td', f)),
 'where-a': (sum(WHERE), where_a), 'where-b': (330, where_b),
 'end-b': (380, lambda f: room('eb', f)),
}
PARTS = {'finish-a-press': 'press', 'finish-a-room': 'fa', 'finish-b-room': 'fb', 'finish-c-room': 'fc'}
NOTE = {
 'finish-a-room': dict(clip='finish-a', race=['crag', 523], result='Theo 1st 119.7s, Mia 2nd 119.8s (of the four: Ava 3rd, Leo 4th)', what="Mia (red) and Theo (purple) under the results board: his phone goes up, hers sinks. Readable from frame 20, done by about frame 55, then hold."),
 'finish-b-room': dict(clip='finish-b', race=['ribbon', 671], result='Theo 1st 117.3s, Ava 2nd 117.6s', what='Theo (purple, left) turns his phone towards Ava (green, right) from frame 20 to 78. She does not move.'),
 'finish-c-room': dict(clip='finish-c', race=['glacier', 190], result='Theo 1st 114.0s, Ava 2nd 114.2s, Leo 3rd 114.8s, Mia 4th 115.0s', what='All four phones with their own place sink towards the table one after the other, frames 34 to 130.')}
def one_(a): f, d, src = a; cv2.imwrite(f'{d}/{f:05d}.jpg', room(src, f), [cv2.IMWRITE_JPEG_QUALITY, 95])
def clip_(a): return CLIPS[a[1]][1](a[0]).tobytes()
if __name__ == '__main__':
    id = sys.argv[1]
    if id in PARTS:
        src = PARTS[id]; n = next(s['frames'] for s in json.load(open(C + '/edit.json'))['shots'] if s['id'] == src); d = f'{S}/staged/parts/{id}'; os.makedirs(d, exist_ok=True)
        with mp.get_context('spawn').Pool(4) as pool: pool.map(one_, [(f, d, src) for f in range(n)], chunksize=15)
        if id in NOTE: json.dump(dict(NOTE[id], fps=60, frames=n, size='1280x720', board_age_on_frame_0="0.75 s: cut here after the board has stood full frame for about .7 s", use='Start at frame 0, about 2.7 s (162 frames); frames up to 179 are spare.', source=f'scratch/studio/crew-room, shot {src}'), open(d + '/note.json', 'w'), indent=1)
        print(id, n)
    else:
        n, fn = CLIPS[id]; d = f'{S}/staged/{id}'; os.makedirs(d, exist_ok=True)
        ff = subprocess.Popen(['ffmpeg', '-v', 'error', '-y', '-threads', '4', '-f', 'rawvideo', '-pix_fmt', 'bgr24', '-s', f'{W}x{H}', '-r', '60', '-i', '-', '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=range=tv:colorspace=bt709:color_primaries=bt709:color_trc=bt709', '-an',
            '-c:v', 'libx264', '-preset', 'slow', '-crf', '20', '-g', '15', '-keyint_min', '15', '-sc_threshold', '0', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-movflags', '+faststart', d + '/v.mp4'], stdin=subprocess.PIPE)
        with mp.get_context('spawn').Pool(4) as pool:
            for b in pool.imap(clip_, [(f, id) for f in range(n)], chunksize=15): ff.stdin.write(b)
        ff.stdin.close(); assert ff.wait() == 0; print(id, n, n / 60)
