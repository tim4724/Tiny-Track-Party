"""A folder of 4K stills, or the finished v.mp4, against clips/where-a/v.mp4 at 1280x720: same frame, one before, one after."""
import cv2,sys,os,numpy as np
S='scratch/studio'; import subprocess
def frames(p,w,h):          # through ffmpeg with the right matrix; cv2 reads HD as bt601
    q=subprocess.Popen(['ffmpeg','-v','error','-threads','4','-i',p,'-vf','scale=in_color_matrix=bt709:in_range=tv:flags=accurate_rnd+full_chroma_int','-f','rawvideo','-pix_fmt','bgr24','-'],stdout=subprocess.PIPE)
    while len(b:=q.stdout.read(w*h*3))==w*h*3: yield np.frombuffer(b,np.uint8).reshape(h,w,3)
O=list(frames(S+'/clips/where-a/v.mp4',1280,720))
g=lambda i:cv2.GaussianBlur(i,(0,0),1).astype(np.float32)
def ssim(a,b):
    a,b=[cv2.cvtColor(i,cv2.COLOR_BGR2GRAY).astype(np.float64) for i in (a,b)]; G=lambda i:cv2.GaussianBlur(i,(11,11),1.5); ma,mb=G(a),G(b); va,vb,c=G(a*a)-ma*ma,G(b*b)-mb*mb,G(a*b)-ma*mb; return (((2*ma*mb+6.5025)*(2*c+58.5225))/((ma*ma+mb*mb+6.5025)*(va+vb+58.5225))).mean()
def row(n,big):
    s=cv2.resize(big,(1280,720),interpolation=cv2.INTER_AREA); m=[abs(g(s)-g(O[n+d])).mean() if 0<=n+d<len(O) else 99 for d in (-1,0,1)]; b=(s.astype(np.float32).mean((0,1))-O[n].astype(np.float32).mean((0,1))); return ssim(s,O[n]),*m,*b
if __name__=='__main__':
    if len(sys.argv)>1:
        for f in sorted(os.listdir(sys.argv[1])): n=int(f[:5]); print(n,' '.join('%.3f'%v for v in row(n,cv2.imread(f'{sys.argv[1]}/{f}'))))
        sys.exit()
    R=[]; n=21; last=None; dbl=[]
    for f in frames(S+'/master/clips/where-a/v.mp4',3840,2160):
        R.append((n,*row(n,f)))
        if last is not None and abs(f[::4,::4].astype(int)-last).mean()<.02: dbl.append(n)
        last=f[::4,::4].astype(int); n+=1
    A=np.array(R); print('frames',len(A),'first',A[0,0],'last',A[-1,0]); u=A[(A[:,0]>=33)&(A[:,0]<=320)]
    print('used: ssim min/mean',u[:,1].min(),u[:,1].mean(),'at',u[u[:,1].argmin(),0]); print('mad same min/mean/max',u[:,3].min(),u[:,3].mean(),u[:,3].max()); print('frames where a neighbour is nearer',[int(r[0]) for r in u if r[3]>=min(r[2],r[4])]); print('neighbour mad min',u[:,[2,4]].min(0)); print('mean colour difference BGR, range',u[:,5:].min(0),u[:,5:].max(0)); print('doubles',dbl)
    print('doubles in the old clip', [i for i in range(22,333) if abs(O[i].astype(int)-O[i-1]).mean()<.02]); print('ssim lowest', [(int(r[0]),round(r[1],4)) for r in sorted(u,key=lambda r:r[1])[:6]])
