import sys; sys.path.insert(0,'master/work/finish-d/scripts')
from room4k import *
from cmp import ssim
id,f=sys.argv[1],int(sys.argv[2]); im=room(id,f); cv2.imwrite(f'master/work/finish-d/look/{id}{f}.png',im)
o=lambda g:cv2.imread(f'staged/parts/finish-d-{"press" if id=="press" else "room"}/{g:05d}.jpg'); s=cv2.resize(im,(1280,720),interpolation=cv2.INTER_AREA)
print([round(ssim(s,o(g)),4) for g in (f-1,f,f+1)], (s.astype(float)-o(f)).mean((0,1)).round(2)); d=abs(s.astype(float)-o(f)).max(2); cv2.imwrite(f'master/work/finish-d/look/{id}{f}-diff.png',np.clip(d*6,0,255).astype(np.uint8))
