"""The delivered 4K, shrunk to 720p, against clips/steer-g/v.mp4, frame by frame."""
import sys, os, cv2, numpy as np; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); from ref import read
S = 'scratch/studio'; A = list(read(f'{S}/clips/steer-g/v.mp4', 1280, 720)); B = list(read(f'{S}/master2/clips/steer-g/v.mp4', 1280, 720)); F = 32; print(len(A), len(B))
def ssim(a, b):
    a, b = (cv2.cvtColor(x, cv2.COLOR_BGR2GRAY).astype(np.float32) for x in (a, b)); g = lambda x: cv2.GaussianBlur(x, (11, 11), 1.5); m, n = g(a), g(b); va, vb, c = g(a * a) - m * m, g(b * b) - n * n, g(a * b) - m * n
    return float((((2 * m * n + 6.5025) * (2 * c + 58.5225)) / ((m * m + n * n + 6.5025) * (va + vb + 58.5225))).mean())
mad = lambda a, b: float(np.abs(a.astype(np.int16) - b).mean()); R = []
for i, b in enumerate(B):
    f = F + i; R.append((f, ssim(b, A[f]), mad(b, A[f]), min(mad(b, A[f - 1]), mad(b, A[f + 1])), *(b.astype(float) - A[f]).mean((0, 1)), mad(b, B[i - 1]) if i else 9, mad(A[f], A[f - 1])))
R = np.array(R); np.save(os.path.dirname(os.path.abspath(__file__)) + '/check.npy', R); U = R[12:316]
for n, X in (('used 44..347', U), ('all', R)): print(n, 'SSIM min/median', X[:, 1].min().round(4), np.median(X[:, 1]).round(4), 'at', int(X[X[:, 1].argmin(), 0]), '| MAD max/median', X[:, 2].max().round(2), np.median(X[:, 2]).round(2), 'at', int(X[X[:, 2].argmax(), 0]), '| neighbour MAD min', X[:, 3].min().round(2), 'nearest margin', (X[:, 3] / X[:, 2]).min().round(2), '| mean BGR diff worst', np.abs(X[:, 4:7]).max(0).round(2), '| smallest step 4K / 720p', X[:, 7].min().round(2), X[:, 8].min().round(2))
print('ten lowest SSIM', [(int(r[0]), round(r[1], 4)) for r in R[R[:, 1].argsort()[:10]]])
