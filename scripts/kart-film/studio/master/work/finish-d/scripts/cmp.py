"""cmp.py <clip mp4> <a> <b> <path pattern of 4K file by clip frame, python expr f>  : 4K frame shrunk against the 720p clip at the same number and at +-1"""
import cv2, subprocess, sys, numpy as np
def clip(p, w=1280, h=720, every=1):
    """decoded with the right matrix (cv2.VideoCapture takes bt601)"""
    x = subprocess.run(['ffmpeg', '-v', 'error', '-i', p, '-vf', f'scale={w}:{h}:flags=area+accurate_rnd+full_chroma_int:in_color_matrix=bt709:in_range=tv:out_range=pc', '-fps_mode', 'passthrough', '-f', 'rawvideo', '-pix_fmt', 'bgr24', '-'], capture_output=True, check=True).stdout
    return np.frombuffer(x, np.uint8).reshape(-1, h, w, 3)
def ssim(a, b):
    a, b = [cv2.cvtColor(x, cv2.COLOR_BGR2GRAY).astype(np.float32) for x in (a, b)]; g = lambda x: cv2.GaussianBlur(x, (11, 11), 1.5)
    m, n = g(a), g(b); va, vb, c = g(a * a) - m * m, g(b * b) - n * n, g(a * b) - m * n
    return float(((2 * m * n + 6.5) * (2 * c + 58.5) / ((m * m + n * n + 6.5) * (va + vb + 58.5))).mean())
def line(f, im, F):
    s = cv2.resize(im, (1280, 720), interpolation=cv2.INTER_AREA); r = [ssim(s, F[g]) if 0 <= g < len(F) else 0 for g in (f - 1, f, f + 1)]
    d = s.astype(float) - F[f]; return r, abs(d).mean(), d.mean((0, 1))
