# is a 4K take of a trouble-b shot in the approved film's flag state? state.py <shot> <dir>: worst 16 px block against the approved 1080p frames (the limits are in remake.txt)
import sys,numpy as np
from PIL import Image
s,d=sys.argv[1:3];L=lambda p:np.asarray(Image.open(p).convert('L').resize((1280,720),Image.LANCZOS)).astype(float)
v=[]
for i in {'b1':(16,24),'b2':(36,48,60),'b3':(24,),'b4':(84,120,143)}[s]:
    k=(L(f'{d}/{i:05d}.jpg')-L(f'scratch/studio/crew-trouble/out/{s}/{i:05d}.jpg')).reshape(45,16,80,16).mean((1,3));v.append((round(float(np.abs(k).max()),1),int((np.abs(k)>4).sum())))
print(s,d.split('/')[-2],v)
