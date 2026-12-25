import sys; sys.path.insert(0,'master/work/finish-d/scripts')
from cmp import *
F = clip('clips/tracks-c/v.mp4'); print(len(F)); SEG=[('c-hills',0,93,12),('c-canyon',93,150,0),('c-snow',150,207,0),('c-beach',207,264,28),('c-toys',264,360,12)]
def p(f):
    for d,a,b,o in SEG:
        if a<=f<b: return f'master/work/tracks-c/out/{d}/{f-a+o:05d}.jpg'
if __name__=='__main__':
  for f in [30,42,60,80,92,93,110,130,149,150,170,190,206,207,220,240,263,264,280,300,320,341]:
    r,m,d=line(f,cv2.imread(p(f)),F); print(f,p(f)[27:],[round(x,4) for x in r],round(m,2),d.round(2))
