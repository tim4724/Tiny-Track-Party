import json,subprocess,numpy as np
S='scratch/studio/'
def get(p,n,vf):
    b=subprocess.run(['ffmpeg','-v','error','-i',p,'-vf',f"select='eq(n,{n})'"+vf,'-frames:v','1','-f','rawvideo','-pix_fmt','yuv420p','-'],capture_output=True).stdout
    a=np.frombuffer(b,np.uint8);Y=a[:921600].reshape(720,1280);U=a[921600:1152000].reshape(360,640);V=a[1152000:].reshape(360,640);return [x.astype(float) for x in(Y,U,V)]
for id,fr in {'start-d':[60,120,220,260,330],'trouble-b':[40,100,128,150,190,260,319,370],'end-a':[40,130,197,221,300]}.items():
    c=json.load(open(S+f'master/clips/{id}/clip.json'))
    for n in fr:
        a=get(S+f'master/clips/{id}/v.mp4',n-c['first'],',scale=1280:720:flags=lanczos');b=get(S+f'clips/{id}/v.mp4',n,'')
        Y=a[0]-b[0];k=Y.reshape(45,16,80,16).mean((1,3));i=np.unravel_index(np.argsort(-np.abs(k).ravel())[:4],k.shape)
        print(id,n,'dY dU dV',*[round(float((x-y).mean()),2) for x,y in zip(a,b)],'mad',round(np.abs(Y).mean(),2),'worst blocks',[(int(x)*16,int(y)*16,round(float(k[y,x]),1)) for y,x in zip(*i)])
