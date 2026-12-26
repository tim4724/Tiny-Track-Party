"""Contact sheet of film frames.  python3 sheet.py <film> <out.jpg> <columns> <tile width> <n,n,... or a:b:step>"""
import subprocess, sys, numpy as np, cv2
f, out, cols, w, want = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4]), sys.argv[5]
ns = list(range(*map(int, want.split(':')))) if ':' in want else [int(x) for x in want.split(',')]; h = w * 9 // 16
sel = '+'.join(f'eq(n,{n})' for n in sorted(set(ns)))
raw = subprocess.run(['ffmpeg', '-v', 'error', '-threads', '3', '-i', f, '-map', '0:v', '-vf', f"select='{sel}',scale={w}:{h}:flags=area", '-fps_mode', 'passthrough', '-pix_fmt', 'bgr24', '-f', 'rawvideo', '-'], capture_output=True, check=True).stdout
got = dict(zip(sorted(set(ns)), np.frombuffer(raw, np.uint8).reshape(-1, h, w, 3))); sheet = np.full((-(-len(ns) // cols) * (h + 4), cols * (w + 4), 3), 255, np.uint8)
for i, n in enumerate(ns):
    t = got[n].copy(); cv2.rectangle(t, (0, 0), (64, 22), (0, 0, 0), -1); cv2.putText(t, str(n), (5, 17), cv2.FONT_HERSHEY_SIMPLEX, .55, (255, 255, 255), 1, cv2.LINE_AA)
    y, x = i // cols * (h + 4), i % cols * (w + 4); sheet[y:y + h, x:x + w] = t
cv2.imwrite(out, sheet, [cv2.IMWRITE_JPEG_QUALITY, 92])
