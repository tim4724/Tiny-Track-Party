"""Every film frame of the 4K master, shrunk to 720p, against the approved review film.  python3 check.py -> check.json and a summary"""
import json, os, subprocess, sys, numpy as np, cv2
cv2.setNumThreads(3)
H = os.path.dirname(os.path.abspath(__file__)); M = f'{H}/../..'; plan = json.load(open(f'{M}/review-plan.json'))['plan']; f = sys.argv[1] if len(sys.argv) > 1 else 'tiny-track-party-trailer-4k.mp4'
def frames(name):
    p = subprocess.Popen(['ffmpeg', '-v', 'error', '-threads', '3', '-i', f'{M}/{name}', '-map', '0:v', '-vf', 'scale=1280:720:flags=area', '-pix_fmt', 'yuv420p', '-f', 'rawvideo', '-'], stdout=subprocess.PIPE)
    while len(b := p.stdout.read(1382400)) == 1382400: yield np.frombuffer(b, np.uint8)
def ssim(a, b):
    a, b = a.astype(np.float32), b.astype(np.float32); g = lambda x: cv2.GaussianBlur(x, (11, 11), 1.5); ma, mb = g(a), g(b)
    va, vb, c = g(a * a) - ma * ma, g(b * b) - mb * mb, g(a * b) - ma * mb
    return float((((2 * ma * mb + 6.5025) * (2 * c + 58.5225)) / ((ma * ma + mb * mb + 6.5025) * (va + vb + 58.5225))).mean())
Y = lambda x: x[:921600].reshape(720, 1280); UV = lambda x: (x[921600:1152000].mean(dtype=np.float64), x[1152000:].mean(dtype=np.float64))
mad = lambda a, b: float(cv2.absdiff(Y(a), Y(b)).mean())
out = []; prev = {}; A, B = frames(f), frames('review-720p.mp4'); a1 = None; b0 = None; b1 = next(B, None); n = 0; pa = None
while True:
    a = next(A, None); b2 = next(B, None)
    if a is None or b1 is None: extra = (a is not None, b1 is not None); break
    d = cv2.blur(cv2.absdiff(Y(a), Y(b1)).astype(np.float32), (40, 40)); y, x = np.unravel_index(int(d.argmax()), d.shape)
    out.append(dict(n=n, ssim=ssim(Y(a), Y(b1)), mad=mad(a, b1), before=mad(a, b0) if b0 is not None else None, after=mad(a, b2) if b2 is not None else None,
        step=mad(a, pa) if pa is not None else None, stepReview=mad(b1, b0) if b0 is not None else None,
        dy=float(Y(a).mean(dtype=np.float64) - Y(b1).mean(dtype=np.float64)), du=UV(a)[0] - UV(b1)[0], dv=UV(a)[1] - UV(b1)[1], block=float(d.max()), at=[int(x), int(y)]))
    b0, b1, pa = b1, b2, a; n += 1
json.dump(out, open(f'{H}/check-{os.path.splitext(f)[0]}.json', 'w'))
print(n, 'frames; one film longer:', extra); g = lambda k, r=out: np.array([o[k] for o in r])
print('SSIM lowest %.4f mean %.4f; mad mean %.2f most %.2f; dY %.2f..%.2f dU %.2f..%.2f dV %.2f..%.2f' % (g('ssim').min(), g('ssim').mean(), g('mad').mean(), g('mad').max(), *[v for k in ('dy', 'du', 'dv') for v in (g(k).min(), g(k).max())]))
for s in plan['segs']:
    r = out[s['f0']:s['f0'] + s['n']]; w = min(r, key=lambda o: o['ssim'])
    print(s['clip'], 'ssim %.4f mean %.4f (frame %d), dY %.2f dU %.2f dV %.2f, mad %.2f, neighbours %.2f' % (w['ssim'], g('ssim', r).mean(), w['n'], g('dy', r).mean(), g('du', r).mean(), g('dv', r).mean(), g('mad', r).mean(), np.mean([min(o['before'] or 99, o['after'] or 99) for o in r[1:-1]])))
print('neighbour fits as well or better:', [(o['n'], round(o['mad'], 2), round(o['before'] or 99, 2), round(o['after'] or 99, 2)) for o in out if min(o['before'] or 99, o['after'] or 99) <= o['mad']])
print('doubled (4K / review):', [o['n'] for o in out[1:] if o['step'] < .02], [o['n'] for o in out[1:] if o['stepReview'] < .02])
print('20 worst:', [(o['n'], round(o['ssim'], 4), o['at'], round(o['block'], 1)) for o in sorted(out, key=lambda o: o['ssim'])[:20]])
print('20 largest local differences:', [(o['n'], round(o['block'], 1), o['at']) for o in sorted(out, key=lambda o: -o['block'])[:20]])
