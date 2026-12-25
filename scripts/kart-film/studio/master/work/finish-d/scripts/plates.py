# the 4K TV plates against the 1080p ones, and the board part against the 720p clip
import sys; sys.path.insert(0,'master/work/finish-d/scripts')
from cmp import *
D='master/work/finish-d/plates/tv4k'; F=clip('clips/finish-d/v.mp4')
for id,fr in (('press',[0,3,12,24,32]),('fd',[20,35,45,55,80,128])):
    for f in fr:
        a=cv2.resize(cv2.imread(f'{D}/{id}/{f:05d}.jpg'),(1280,720),interpolation=cv2.INTER_AREA); o=[cv2.resize(cv2.imread(f'crew-fd/plates/tv/{id}/{max(g,0):05d}.jpg'),(1280,720),interpolation=cv2.INTER_AREA) for g in (f-1,f,f+1)]
        print(id,f,[round(ssim(a,b),4) for b in o],abs(a.astype(float)-o[1]).mean().round(2))
for f in range(280,316,5): print(f, [round(x,4) for x in line(f,cv2.imread(f'{D}/fd/{f-260:05d}.jpg'),F)[0]])
