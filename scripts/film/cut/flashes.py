#!/usr/bin/env python3
"""Flash check of a cut, a rough stand-in for the certified test: counts opposing luminance swings of 10 % or more
(darker side under .80) per pixel in every running second and says where over a quarter of the frame has more than three flashes.
  python3 scripts/film/cut/flashes.py film.mp4 [--offset first film frame]"""
import argparse, cv2, numpy as np
ap = argparse.ArgumentParser(); ap.add_argument('film'); ap.add_argument('--offset', type=int, default=0); o = ap.parse_args()
v = cv2.VideoCapture(o.film); L = []
while (r := v.read())[0]: x = cv2.resize(r[1], (64, 36), interpolation=cv2.INTER_AREA).astype(np.float32) / 255; x = np.where(x <= .04045, x / 12.92, ((x + .055) / 1.055) ** 2.4); L.append(x @ np.float32([.0722, .7152, .2126]))
L = np.stack(L); ext = L[0].copy(); sgn = np.zeros_like(ext); T = np.zeros_like(L)
for f in range(1, len(L)):
    d = L[f] - ext; swing = (abs(d) >= .10) & (np.minimum(L[f], ext) < .80) & (np.sign(d) != sgn); T[f][swing] = 1; sgn[swing] = np.sign(d)[swing]
    go = swing | ((sgn != 0) & (d * sgn > 0)) | ((sgn == 0) & (abs(d) >= .10)); ext[go] = L[f][go]
worst = [(float((T[f:f + 24].sum(0) > 6).mean()), float((T[f:f + 24].sum(0) >= 6).mean()), f + o.offset) for f in range(max(1, len(L) - 23))]
bad = [w for w in worst if w[0] > .25]; top = max(worst)
print('worst second starts at film frame', top[2], f'{top[0]:.0%} of the frame over three flashes, {max(w[1] for w in worst):.0%} at three (limit 25% over)'); print('FAIL at ' + ', '.join(str(w[2]) for w in bad) if bad else 'ok')
