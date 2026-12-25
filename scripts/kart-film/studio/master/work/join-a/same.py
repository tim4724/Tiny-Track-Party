import cv2,sys,numpy as np
a,b,ext,n=sys.argv[1:5]
for f in map(int,n.split(',')):
    y=cv2.imread(f'{b}/{f:05d}.{ext}'); r=[]
    for d in (-1,0,1):
        x=cv2.imread(f'{a}/{f+d:05d}.{ext}')
        r.append(None if x is None else round(float(np.abs(cv2.resize(x,y.shape[1::-1],interpolation=cv2.INTER_AREA).astype(float)-y).mean()),3))
    x=cv2.imread(f'{a}/{f:05d}.{ext}'); print(f,'mean abs diff -1,0,+1',r,'channel means',(x.mean((0,1))-y.mean((0,1))).round(2))
