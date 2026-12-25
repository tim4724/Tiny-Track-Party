import cv2,numpy as np
full=lambda p:cv2.resize(cv2.imread(p),(960,540),interpolation=cv2.INTER_AREA).astype(int)
import sys
for n in map(int,sys.argv[1:]): 
    b=full(f'master/work/where-a/plates/join-b/{n:05d}.jpg'); print(n,sorted((round(abs(full(f'crew-join/plates/tv/join-b/{f:05d}.jpg')-b)[:440,300:].mean(),2),f) for f in range(max(212,n-60),min(400,n+60)))[:2])
