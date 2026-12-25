"""Titles of the 4K film against the review film: fades at the same frames, and the same place.  python3 titles.py"""
import json, os, subprocess, numpy as np, cv2
M = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'); plan = json.load(open(f'{M}/review-plan.json'))['plan']
def grab(f, a, b):
    r = subprocess.run(['ffmpeg', '-v', 'error', '-threads', '3', '-ss', f'{a / 60 - .004:.6f}' if a else '0', '-i', f'{M}/{f}', '-map', '0:v', '-frames:v', str(b - a), '-vf', 'scale=1280:720:flags=area', '-pix_fmt', 'gray', '-f', 'rawvideo', '-'], capture_output=True, check=True).stdout
    return np.frombuffer(r, np.uint8).reshape(-1, 720, 1280).astype(np.float32)
for t in plan['titles']:
    name = os.path.basename(t['png'].split('?')[0]); im = cv2.resize(cv2.imread(f"{M}/titles/{t['clip']}/{name}", -1), (1280, 720), interpolation=cv2.INTER_AREA); al = im[..., 3] > 200
    ys, xs = np.nonzero(al); y0, y1, x0, x1 = max(0, ys.min() - 8), ys.max() + 9, max(0, xs.min() - 8), xs.max() + 9
    def edge(e):
        a, b = max(0, e - 14), min(2664, e + 16); A, B = grab('tiny-track-party-trailer-4k.mp4', a, b), grab('review-720p.mp4', a, b)
        same = [float(np.abs(x - y)[al].mean()) for x, y in zip(A, B)]; off = [float(np.abs(x - y)[al].mean()) for x, y in zip(A[1:], B)]; off2 = [float(np.abs(x - y)[al].mean()) for x, y in zip(A, B[1:])]
        return f'most {max(same):.2f} (one frame off {max(off):.1f}/{max(off2):.1f})'
    m = t['f0'] + min(60, t['n'] // 2); A, B = grab('tiny-track-party-trailer-4k.mp4', m, m + 1)[0], grab('review-720p.mp4', m, m + 1)[0]; c = np.s_[y0:y1, x0:x1]
    (dx, dy), q = cv2.phaseCorrelate(A[c], B[c], cv2.createHanningWindow((x1 - x0, y1 - y0), cv2.CV_32F))
    print(name, f"frames {t['f0']}..{t['f0'] + t['n'] - 1}; in: {edge(t['f0'])}", '; out: ' + (edge(t['f0'] + t['n']) if not t['hold'] else 'stays'), f'; shift in 720p pixels {dx:.3f} {dy:.3f}')
