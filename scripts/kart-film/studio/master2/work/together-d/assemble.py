# together-d at 3840x2160 from its layers: room/out/td (every frame rendered) with plates/tv-4k/td laid into the TV, then the plates alone.
#   python3 assemble.py            -> S/master2/clips/together-d/v.mp4 + clip.json
#   python3 assemble.py --frames 12,60 dir  -> PNGs to look at
# The same steps as crew-room/assemble.py room(); every room frame exists, so nothing is made between keys (the plates alone first, then the room).
import sys, os, json, subprocess, multiprocessing as mp
import cv2, numpy as np
from rim import rim
C = os.path.dirname(os.path.abspath(__file__)); S = os.path.abspath(C + '/../../..'); W, H = 3840, 2160
FIRST, FRAMES, CUT = 22, 303, 90          # the picture fills the frame up to CUT, then the camera leaves the TV
Q = {int(k): np.float32(v) * np.float32([W, H]) for k, v in json.load(open(f'{C}/room/out/td.json')).items()}
plate = lambda f: cv2.imread(f'{C}/plates/tv-4k/td/{f:05d}.jpg')
def room(f, src='room/out/td', edge=rim):
    r = cv2.imread(f'{C}/{src}/{f:05d}.png', -1).astype(np.float32); r[..., :3] *= r[..., 3:] / 255
    q = Q[f]; p = plate(f); w = min(int(np.ptp(q[:, 0]) * 2), p.shape[1]); p = cv2.resize(p, (w, round(w * 9 / 16)), interpolation=cv2.INTER_AREA); h, w = p.shape[:2]
    M = cv2.getPerspectiveTransform(np.float32([[-.5, -.5], [w - .5, -.5], [w - .5, h - .5], [-.5, h - .5]]), q * 2 - .5)          # at twice the size, then halved: clean edges
    tv = cv2.resize(cv2.warpPerspective(p, M, (2 * W, 2 * H), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE), (W, H), interpolation=cv2.INTER_AREA)
    r = edge(r, q); return (r[..., :3] + tv * (1 - r[..., 3:] / 255)).clip(0, 255).astype(np.uint8)
frame = lambda f: plate(f) if f <= CUT else room(f)
def raw(f): cv2.setNumThreads(1); return frame(f).tobytes()
if __name__ == '__main__':
    if '--frames' in sys.argv:
        i = sys.argv.index('--frames'); os.makedirs(sys.argv[i + 2], exist_ok=True)
        for f in map(int, sys.argv[i + 1].split(',')): cv2.imwrite(f'{sys.argv[i + 2]}/{f:05d}.png', frame(f))
        sys.exit()
    d = f'{S}/master2/clips/together-d'; os.makedirs(d, exist_ok=True)
    ff = subprocess.Popen(['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'bgr24', '-s', f'{W}x{H}', '-r', '60', '-i', '-', '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=range=tv:colorspace=bt709:color_primaries=bt709:color_trc=bt709', '-an',
        '-c:v', 'libx264', '-preset', 'medium', '-crf', '10', '-threads', '4', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv', '-movflags', '+faststart', d + '/v.mp4'], stdin=subprocess.PIPE)
    with mp.get_context('spawn').Pool(3) as pool:
        for b in pool.imap(raw, range(FIRST, FIRST + FRAMES)): ff.stdin.write(b)
    ff.stdin.close(); assert ff.wait() == 0
    json.dump(dict(id='together-d', first=FIRST, frames=FRAMES), open(d + '/clip.json', 'w')); print('done', FRAMES)
