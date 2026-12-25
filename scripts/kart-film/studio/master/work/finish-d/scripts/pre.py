import sys; sys.path.insert(0,'master/work/finish-d/scripts')
from cmp import *
F = clip('clips/finish-d/v.mp4'); O='crew-fd/out/final'
def p(f): return f'{O}/ca/{f:05d}.jpg' if f<108 else f'{O}/cb/{f-136:05d}.jpg' if f<240 else f'{O}/d/{f-230:05d}.jpg'
for f in [16,28,50,75,90,107,138,150,180,208,220,239,240,250,265,279]:
    r,m,d=line(f,cv2.imread(p(f)),F); print(f,[round(x,4) for x in r],round(m,2),d.round(2))
