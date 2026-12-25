# before any compression: 4K frames shrunk against the approved 720p frames; also the largest local (16 px block) difference and jumps from frame to frame
import cv2,numpy as np
S='scratch/studio/'; o={f:cv2.imread(f'{S}crew-join/room/out/join-a/{f:05d}.png').astype(np.int16) for f in range(3,317)}
R=[];pa=None
for f in range(4,316):
    A=cv2.resize(cv2.imread(f'{S}master/work/join-a/room/out/join-a/{f:05d}.png'),(1280,720),interpolation=cv2.INTER_AREA).astype(np.int16); d=np.abs(A-o[f]).astype(np.float32); b=cv2.resize(d.mean(2),(80,45),interpolation=cv2.INTER_AREA); y,x=np.unravel_index(b.argmax(),b.shape)
    j=(np.abs(A-pa).mean(),np.abs(o[f]-o[f-1]).mean()) if pa is not None else (0,0); pa=A
    R.append((f,*[np.abs(A-o[f+k]).mean() for k in (-1,0,1)],b.max(),x*16,y*16,np.abs((A-o[f]).mean((0,1))).max(),*j))
R=np.array(R); print('same',R[:,2].mean().round(3),'max',R[:,2].max().round(3),'before',R[1:,1].mean().round(2),'after',R[:-1,3].mean().round(2),'not best',[int(r[0]) for r in R if r[2]>=min(r[1],r[3])],'brightness worst',R[:,7].max().round(3))
print('largest blocks',[(int(r[0]),r[4].round(1),int(r[5]),int(r[6])) for r in R[np.argsort(-R[:,4])[:14]]])
print('frame to frame, 4K minus 720p, largest',[(int(r[0]),(r[8]-r[9]).round(2)) for r in R[np.argsort(-np.abs(R[:,8]-R[:,9]))[:8]]])
