# Tuning sheet, no film: cells.py out.jpg cols width n,n,n [before|x] [id=folder,...]   (before = the source beside each frame)
import sys,cv2,numpy as np,numba; sys.path.insert(0,__file__.rsplit('/',1)[0]); import conform as c
c.ALIAS.update(x.split('=') for x in sys.argv[6].split(',')) if len(sys.argv)>6 else 0
S=.5; t=c.grain_tile(S); w=int(sys.argv[3]); B=len(sys.argv)>5 and sys.argv[5]=='before'; o=[]
for n in map(int,sys.argv[4].split(',')):
    for raw in ([True,False] if B else [False]):
        im=cv2.resize((c.frame(n,S,t,raw)[...,::-1]/257).astype('u1'),(w,w*9//16),interpolation=3); s=next(s for s in c.EDIT['shots'] if s['start']<=n<s['start']+s['frames']); cv2.putText(im,f"{s['id']}+{n-s['start']}",(8,w*9//16-10),0,.6,(255,255,255),2); o.append(im)
k=int(sys.argv[2]); o+=[o[0]*0]*(-len(o)%k); cv2.imwrite(sys.argv[1],np.vstack([np.hstack(o[i:i+k]) for i in range(0,len(o),k)]),[1,90])
