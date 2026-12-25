"""blocks.py <id>: the worst 16 px block of every frame (mean luma difference, 4K shrunk against the 720p clip): finds a small thing in another place"""
import sys, json; sys.path.insert(0,'master/work/finish-d/scripts')
from cmp import *
id=sys.argv[1]; o=json.load(open(f'master/clips/{id}/clip.json'))['first']; F=clip(f'clips/{id}/v.mp4'); G=clip(f'master/clips/{id}/v.mp4'); L=lambda x:cv2.cvtColor(x,cv2.COLOR_BGR2GRAY).astype(float); R=[]
for i in range(len(G)):
    k=abs((L(G[i])-L(F[i+o])).reshape(45,16,80,16).mean((1,3))); y,x=np.unravel_index(k.argmax(),k.shape); R.append((round(k.max(),1),int((k>4).sum()),i+o,(int(x)*16,int(y)*16)))
print('worst',sorted(R)[::-1][:12]); s=sys.argv[2:]
for a in range(0,len(R),12): print(R[a][2],[r[0] for r in R[a:a+12]])
