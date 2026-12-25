"""where-a at 3840x2160: crew-room/assemble.py's where_a() with every length scaled and one resampling only (straight from each layer to twice the picture's size, then halved).
   python3 scratch/studio/master/work/where-a/scripts/assemble.py            -> master/clips/where-a/v.mp4 and clip.json
   ... assemble.py --still 40,130,250 out/                                   -> single frames as PNG"""
import sys, os, json, subprocess, multiprocessing as mp
import cv2, numpy as np
D = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, D); from rim import rim
WK = os.path.dirname(D); S = os.path.abspath(WK + '/../../..'); W, H = 3840, 2160; W2, H2 = 2 * W, 2 * H
FIRST, LAST = 33 - 12, 33 + 288 - 1 + 12; A, B, C = 123, 90, 144          # used frames 33..320 and 12 to spare; browser, Android TV, Apple TV
LOBBY = {'wa2': (f'{S}/crew-screens/plates/join-d', 176), 'wa3': (f'{WK}/plates/join-b', 256)}
cv2.setNumThreads(3); _s = {}
def view(k, cx, cy, w):
    """The old script's slow push as a matrix from a layer w pixels wide to the double picture: it worked at 3840 in and 2560 out, on pixel middles, so its half pixel is kept."""
    s = k * 2560 / 3840; o = .5 - .5 * s; f = W2 / 2560          # edge to edge, in its 2560
    a = f * s * 3840 / w; tx, ty = f * (o + 2560 * cx * (1 - k)), f * (o + 1440 * cy * (1 - k)); return np.float64([[a, 0, tx], [0, a, ty], [0, 0, 1]])
MID = np.float64([[1, 0, -.5], [0, 1, -.5], [0, 0, 1]]); warp = lambda im, M, b=cv2.BORDER_REPLICATE: cv2.warpPerspective(im, MID @ M @ np.linalg.inv(MID), (W2, H2), flags=cv2.INTER_LINEAR, borderMode=b)          # M in edges, cv2 in middles
def lay(under, keep, tv, box):
    """under + tv * keep, inside box only (the plate covers no more), then halved"""
    x0, y0, x1, y1 = box; under[y0:y1, x0:x1] += tv[y0:y1, x0:x1].astype(np.float32) * keep[y0:y1, x0:x1, None]; return cv2.resize(under, (W, H), interpolation=cv2.INTER_AREA).clip(0, 255).astype(np.uint8)          # cut, not rounded, and the same scale filter below: exactly the colours of the 720p clip
def still(id, f, o, cx, cy):
    if id not in _s:
        im = cv2.imread(f'{WK}/room/{id}/00000.png', -1); im = im.astype(np.float32) * (255 / np.iinfo(im.dtype).max); im[..., :3] *= im[..., 3:] / 255
        q = np.float32(json.load(open(f'{WK}/crew/room/out/{id}.json'))['0']) * np.float32([im.shape[1], im.shape[0]]); _s.clear(); _s[id] = rim(im, q), q
    im, q = _s[id]; V = view(1 + .05 * f / 96, cx, cy, im.shape[1]); d, n = LOBBY[id]; p = cv2.imread(f'{d}/{f + o + n:05d}.jpg'); ph, pw = p.shape[:2]; assert pw == 3840
    M = V @ cv2.getPerspectiveTransform(np.float32([[0, 0], [pw, 0], [pw, ph], [0, ph]]), q); r = warp(im, V); c = cv2.perspectiveTransform(q[None].astype(np.float64), V)[0]
    return lay(r[..., :3].copy(), 1 - r[..., 3] / 255, warp(p, M), (max(0, int(c[:, 0].min()) - 8), max(0, int(c[:, 1].min()) - 8), min(W2, int(c[:, 0].max()) + 8), min(H2, int(c[:, 1].max()) + 8)))
def window(f):
    if 'win' not in _s:
        o = cv2.imread(f'{WK}/plates/browser-b.png', -1).astype(np.float32); h, w = o.shape[:2]; a = o[..., 3:] / 255; y = np.linspace(0, 1, h, dtype=np.float32)[:, None, None]
        x0, y0, x1, y1 = 1215, 1109, 5185, 3340; assert (w, h) == (6400, 3600)          # the old picture's place (730, 665, 3111, 2004 of 3840); it covers the window's lower border
        b = (np.float32([250, 226, 200]) * (1 - y) + np.float32([246, 238, 226]) * y) * (1 - a) + o[..., :3] * a; k = np.zeros((h, w), np.float32); k[y0:y1, x0:x1] = 1; b[y0:y1, x0:x1] = 0; _s['win'] = np.dstack([b, 255 * (1 - k)]), (x0, y0, x1, y1)
    b, (x0, y0, x1, y1) = _s['win']; V = view(1 + .05 * f / 96, .5, .35, b.shape[1]); p = cv2.imread(f'{S}/crew-room/plates/tv/wa1/{f:05d}.jpg'); ph, pw = p.shape[:2]; assert pw == 3840
    M = V @ np.float64([[(x1 - x0) / pw, 0, x0], [0, (y1 - y0) / ph, y0], [0, 0, 1]]); r = warp(b, V); a = V[0, 0]; return lay(r[..., :3].copy(), 1 - r[..., 3] / 255, warp(p, M), (int(a * x0 + V[0, 2]) - 4, int(a * y0 + V[1, 2]) - 4, int(a * x1 + V[0, 2]) + 4, int(a * y1 + V[1, 2]) + 4))
def frame(f):
    if f < A: return window(f)
    return still('wa2', f - A, -8, .47, .19) if f - A < B else still('wa3', f - A - B, 0, .62, .19)
def raw(f): return frame(f).tobytes()
if __name__ == '__main__':
    if '--still' in sys.argv:
        os.makedirs(sys.argv[3], exist_ok=True)
        for f in map(int, sys.argv[2].split(',')): cv2.imwrite(f'{sys.argv[3]}/{f:05d}.png', frame(f)); print(f, flush=True)
        sys.exit()
    d = f'{S}/master/clips/where-a'; os.makedirs(d, exist_ok=True); n = LAST - FIRST + 1
    ff = subprocess.Popen(['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'bgr24', '-s', f'{W}x{H}', '-r', '60', '-i', '-', '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=range=tv:colorspace=bt709:color_primaries=bt709:color_trc=bt709', '-an',
        '-c:v', 'libx264', '-preset', 'medium', '-crf', '10', '-threads', '4', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv', '-movflags', '+faststart', d + '/new.mp4'], stdin=subprocess.PIPE)
    with mp.get_context('spawn').Pool(2) as pool:
        for i, b in enumerate(pool.imap(raw, range(FIRST, LAST + 1), chunksize=6)): ff.stdin.write(b); i % 40 or print(i, flush=True)
    ff.stdin.close(); assert ff.wait() == 0; os.replace(d + '/new.mp4', d + '/v.mp4'); json.dump({'id': 'where-a', 'first': FIRST, 'frames': n}, open(d + '/clip.json', 'w'), indent=1); print('where-a', n)
