"""finish-d in 4K: clip frames 16..399, the pieces end to end as in clips/finish-d/clip.json"""
import sys; sys.path.insert(0, 'master/work/finish-d/scripts')
from enc import enc
O = 'crew-fd/out/final'; D = 'master/work/finish-d'
def p(f):
    if f < 108: return f'{O}/ca/{f:05d}.jpg'                 # filmed at --scale 2 on 24 Dec, the very frames the 720p clip was shrunk from
    if f < 138: return f'{D}/parts/press/{f - 105:05d}.jpg'
    if f < 240: return f'{O}/cb/{f - 136:05d}.jpg'
    if f < 280: return f'{O}/d/{f - 230:05d}.jpg'
    if f < 316: return f'{D}/plates/tv4k/fd/{f - 260:05d}.jpg'
    return f'{D}/parts/fd/{f - 316:05d}.jpg'
if __name__ == '__main__': enc('finish-d', 16, [p(f) for f in range(16, 400)])
