# the finished 4K file against clips/together-b/v.mp4, frame by frame (both decoded as bt709, 4K shrunk by area)
import cv2, numpy as np, subprocess, json, os
S = os.path.abspath(os.path.dirname(os.path.abspath(__file__)) + '/../../..'); D = S + '/master/clips/together-b'
j = json.load(open(D + '/clip.json')); n0, N = j['first'], j['frames']
def vid(p, w, h):
    q = subprocess.Popen(['ffmpeg', '-v', 'error', '-threads', '4', '-i', p, '-vf', 'scale=in_color_matrix=bt709:in_range=tv:out_range=pc,format=bgr24', '-fps_mode', 'passthrough', '-f', 'rawvideo', '-'], stdout=subprocess.PIPE)
    while len(b := q.stdout.read(w * h * 3)) == w * h * 3: a = np.frombuffer(b, np.uint8).reshape(h, w, 3).astype(np.float32); yield a if w == 1280 else cv2.resize(a, (1280, 720), interpolation=cv2.INTER_AREA)
old = list(vid(S + '/clips/together-b/v.mp4', 1280, 720))
new = list(vid(D + '/v.mp4', 3840, 2160))
print('frames', len(new), 'expected', N)
def ssim(a, b):
    a, b = (cv2.cvtColor(x, cv2.COLOR_BGR2GRAY) for x in (a, b)); g = lambda x: cv2.GaussianBlur(x, (11, 11), 1.5)
    ma, mb = g(a), g(b); va, vb, c = g(a * a) - ma * ma, g(b * b) - mb * mb, g(a * b) - ma * mb
    return float((((2 * ma * mb + 6.5) * (2 * c + 58.5)) / ((ma * ma + mb * mb + 6.5) * (va + vb + 58.5))).mean())
R = []
for i, x in enumerate(new):
    f = i + n0; m = lambda g: float(np.abs(x - old[g]).mean()) if 0 <= g < len(old) else 99.
    R.append((m(f), m(f - 1), m(f + 1), ssim(x, old[f]), *(x - old[f]).mean((0, 1)), float(np.abs(x - new[i - 1]).mean()) if i else 9, float(np.abs(old[f] - old[f - 1]).mean()) if f else 9))
R = np.array(R); np.save('check.npy', R)
for nm, s in (('room', slice(0, 160)), ('split', slice(160, None))):
    r = R[s]; print(nm, 'mad mean/max %.2f %.2f at %d' % (r[:, 0].mean(), r[:, 0].max(), r[:, 0].argmax() + s.start), 'ssim mean/min %.4f %.4f at %d' % (r[:, 3].mean(), r[:, 3].min(), r[:, 3].argmin() + s.start), 'mean bgr', r[:, 4:7].mean(0).round(2), 'worst', np.abs(r[:, 4:7]).max(0).round(2))
print('a neighbour fits better in', [i + n0 for i, r in enumerate(R) if r[0] >= min(r[1], r[2])]); print('smallest lead over a neighbour %.2f' % (np.minimum(R[:, 1], R[:, 2]) - R[:, 0]).min())
print('smallest step to the frame before: new %.2f old %.2f' % (R[1:, 7].min(), R[1:, 8].min()), 'ratio min', (R[1:, 7] / R[1:, 8]).min().round(2))
