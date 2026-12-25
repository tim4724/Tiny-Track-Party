# master/clips/join-a against clips/join-a, frame by frame: mean absolute difference at the same frame and one before / after, brightness, doubles
import subprocess, cv2, numpy as np
S='scratch/studio/'; F=4; N=312; w,h=1280,720
def rd(p,first,W,H):
    # swscale's own area shrink comes out 2 levels darker: decode at full size with exact rounding, shrink in OpenCV
    q=subprocess.Popen(['ffmpeg','-v','error','-threads','4','-i',p,'-vf',f"select='gte(n,{first})',scale=in_color_matrix=bt709:in_range=tv:flags=accurate_rnd+full_chroma_int+bicubic,format=rgb24",'-frames:v',str(N+2),'-fps_mode','passthrough','-f','rawvideo','-'],stdout=subprocess.PIPE); r=[]
    while len(b:=q.stdout.read(W*H*3))==W*H*3: b=np.frombuffer(b,np.uint8).reshape(H,W,3); r.append(b if W==w else cv2.resize(b,(w,h),interpolation=cv2.INTER_AREA))
    return np.array(r)
m=rd(S+'master/clips/join-a/v.mp4',0,3840,2160); o=rd(S+'clips/join-a/v.mp4',F-1,w,h)
print('frames',len(m)); D=lambda a,b: float(np.abs(a.astype(np.int16)-b).mean()); r=[]
for i in range(N): r.append((D(m[i],o[i+1]),D(m[i],o[i]),D(m[i],o[i+2]),*(m[i].mean((0,1))-o[i+1].mean((0,1)))))
r=np.array(r); u=r[12:300]
print('used: same frame mean %.3f max %.3f at %d; before %.3f; after %.3f'%(u[:,0].mean(),u[:,0].max(),u[:,0].argmax()+16,u[:,1].mean(),u[:,2].mean()))
b=[i+F for i in range(N) if r[i,0]>=min(r[i,1],r[i,2])]; print('frames where a neighbour fits as well or better:',b)
print('brightness: mean',u[:,3:].mean(0).round(3),'worst',np.abs(u[:,3:]).max(0).round(3))
print('ten highest',[(int(i)+F,round(r[i,0],2)) for i in np.argsort(-r[:,0])[:10]])
q=[i+F for i in range(1,N) if (m[i]==m[i-1]).all()]; p=[i+F for i in range(1,N) if (o[i+1]==o[i]).all()]; print('doubles 4K',q,'720p',p)
np.save(S+'master/work/join-a/check.npy',r)
