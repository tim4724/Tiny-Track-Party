#!/usr/bin/env python3
"""Contact sheets of the cut, for reviewers: every nth frame, shot id + frame inside the shot under each picture.
  python3 scripts/film/cut/sheet.py [film.mp4] [--every 10] [--range a:b] [--cols 6] [--rows 7] [--width 480] [--out cut/sheet]
A film that is only a range of the edit: say where it starts with --offset. Writes <out>-01.jpg, <out>-02.jpg ..."""
import argparse, glob, json, os, sys, cv2, numpy as np
CUT = os.path.dirname(os.path.abspath(__file__)); E = json.load(open(f'{CUT}/../edit.json'))['shots']
ap = argparse.ArgumentParser(); ap.add_argument('film', nargs='?', default=f'{CUT}/trailer.mp4'); ap.add_argument('--every', type=int, default=10); ap.add_argument('--range'); ap.add_argument('--offset', type=int, default=0)
ap.add_argument('--cols', type=int, default=6); ap.add_argument('--rows', type=int, default=7); ap.add_argument('--width', type=int, default=480); ap.add_argument('--out', default=f'{CUT}/sheet'); o = ap.parse_args()
a, b = map(int, o.range.split(':')) if o.range else (0, 10 ** 9); v = cv2.VideoCapture(o.film); cells = []; n = o.offset; w, h = o.width, o.width * 9 // 16
while n < b and v.grab():
    if n >= a and (n - a) % o.every == 0:
        im = cv2.resize(v.retrieve()[1], (w, h), interpolation=cv2.INTER_AREA); s = next((s for s in E if s['start'] <= n < s['start'] + s['frames']), None)
        bar = np.full((26, w, 3), 24, np.uint8); cv2.putText(bar, f"{s['id']} +{n - s['start']}   {n}   {n / 24:.2f}s" if s else str(n), (8, 18), cv2.FONT_HERSHEY_SIMPLEX, .5, (235, 235, 235), 1, cv2.LINE_AA); cells.append(np.vstack([im, bar]))
    n += 1
per = o.cols * o.rows
for old in glob.glob(o.out + '-[0-9][0-9].jpg'): os.remove(old)
for i in range(0, len(cells), per):
    c = cells[i:i + per]; c += [np.zeros_like(c[0])] * (-len(c) % o.cols); p = f'{o.out}-{i // per + 1:02d}.jpg'
    cv2.imwrite(p, np.vstack([np.hstack(c[j:j + o.cols]) for j in range(0, len(c), o.cols)]), [1, 88]); print(p)
