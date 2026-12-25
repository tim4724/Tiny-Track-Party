import subprocess, numpy as np
def read(p, w, h, vf='', a=0, n=None):
    """BGR frames of a bt709 file, one after the other."""
    q = subprocess.Popen(['ffmpeg', '-v', 'error', '-threads', '4', '-i', p, '-vf', f'{vf}scale={w}:{h}:flags=area+accurate_rnd+full_chroma_int:in_color_matrix=bt709:in_range=tv,format=bgr24', '-f', 'rawvideo', '-'], stdout=subprocess.PIPE)
    while True:
        b = q.stdout.read(w * h * 3)
        if len(b) < w * h * 3: return
        yield np.frombuffer(b, np.uint8).reshape(h, w, 3)
