# frame identity of a 4K master against its 720p clip: python3 check-game.py <id>
import json,subprocess,sys,numpy as np
S='scratch/studio/';id=sys.argv[1];c=json.load(open(S+f'master2/clips/{id}/clip.json'));a0,n=c['first'],c['frames']
seg=next(s for s in json.load(open(S+'master2/review-plan.json'))['plan']['segs'] if s['clip']==id)
W,H=1280,720
def pipe(p,vf):
    q=subprocess.Popen(['ffmpeg','-v','error','-threads','4','-i',p,'-vf',vf,'-f','rawvideo','-pix_fmt','rgb24','-'],stdout=subprocess.PIPE)
    while True:
        b=q.stdout.read(W*H*3)
        if len(b)<W*H*3:break
        yield np.frombuffer(b,np.uint8).reshape(H,W,3)
cv='in_color_matrix=bt709:in_range=tv'
low=[f.copy() for i,f in enumerate(pipe(S+f'clips/{id}/v.mp4','scale=1280:720:'+cv)) if a0-1<=i<=a0+n]
off=0 if a0==0 else 1
def lum(x):return x.astype(np.float32)@np.array([.2126,.7152,.0722],np.float32)
def box(x,k=8):
    c=np.cumsum(np.cumsum(np.pad(x,((1,0),(1,0))).astype(np.float64),0),1);return (c[k:,k:]-c[:-k,k:]-c[k:,:-k]+c[:-k,:-k])/k/k
def ssim(a,b):
    ma,mb=box(a),box(b);va,vb,cv=box(a*a)-ma*ma,box(b*b)-mb*mb,box(a*b)-ma*mb
    return float((((2*ma*mb+6.5)*(2*cv+58.5))/((ma*ma+mb*mb+6.5)*(va+vb+58.5))).mean())
rows=[];prev=None;cnt=0
for i,f in enumerate(pipe(S+f'master2/clips/{id}/v.mp4','scale=1280:720:flags=lanczos:'+cv)):
    cnt+=1;j=i+off;L=lum(f)
    g=lambda k:lum(low[k]) if 0<=k<len(low) else None
    m=lambda k:float(np.abs(L-g(k)).mean()) if g(k) is not None else 99
    blk=np.abs(box(L,16)-box(g(j),16)).max()
    d=(f.astype(np.float32)-low[j]).mean((0,1))
    rows.append((a0+i,ssim(L,g(j)),m(j),m(j-1),m(j+1),float(blk),*map(float,d),float(np.abs(L-prev).mean()) if prev is not None else 9,float(np.abs(g(j)-g(j-1)).mean()) if j else 9));prev=L
r=np.array(rows);u=(r[:,0]>=seg['src'])&(r[:,0]<seg['src']+seg['n']);q=r[u]
print(id,'frames',cnt,'expected',n,'used',len(q))
print(' ssim mean %.4f min %.4f @%d | mad mean %.3f max %.3f @%d'%(q[:,1].mean(),q[:,1].min(),q[q[:,1].argmin(),0],q[:,2].mean(),q[:,2].max(),q[q[:,2].argmax(),0]))
print(' prev-frame mad mean %.3f, next %.3f; frames where a neighbour is as near:'%(q[:,3].mean(),q[:,4].mean()),[int(x[0]) for x in r if min(x[3],x[4])<=x[2]])
print(' worst 16px block mean diff: max %.1f @%d, median %.1f'%(q[:,5].max(),q[q[:,5].argmax(),0],np.median(q[:,5])),'top',[(int(x[0]),round(x[5],1)) for x in sorted(q,key=lambda x:-x[5])[:6]])
print(' rgb mean diff',q[:,6:9].mean(0).round(2),'max abs',np.abs(q[:,6:9]).max(0).round(2))
print(' doubles (step<.05) 4K:',[int(x[0]) for x in r if x[9]<.05],'720p:',[int(x[0]) for x in r if x[10]<.05])
print(' lowest ssim:',[(int(x[0]),round(x[1],4)) for x in sorted(q,key=lambda x:x[1])[:6]])
np.save(S+f'master2/work/{id}/check.npy',r)
