"""Local differences: the worst 40-pixel blocks of the mean colour (sharpness does not change a block's mean, other content does)."""
import sys,cv2,numpy as np; sys.path.insert(0,'scratch/studio/master/work/steer-f'); from ref import read
A=list(read('scratch/studio/clips/steer-f/v.mp4',1280,720))[59:335]; B=read('scratch/studio/master/clips/steer-f/v.mp4',1280,720); r=[]
for i,(a,b) in enumerate(zip(A,B)):
    s=lambda x:cv2.resize(x.astype(np.float32),(32,18),interpolation=cv2.INTER_AREA); d=np.abs(s(a)-s(b)).max(2)
    for k in np.argsort(-d.ravel())[:3]: y,x=divmod(int(k),32); r.append((round(float(d[y,x]),1),i+59,x*40,y*40))
r.sort(reverse=True); print(r[:40]); print('blocks over 6 outside the bottom row:',[x for x in r if x[0]>6 and x[3]<680][:20])
