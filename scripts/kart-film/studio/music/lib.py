"""Measuring helpers for the song list: onset envelope at 1 ms, beat grid by comb fit, loudness per bar."""
import numpy as np, subprocess, os
from scipy.signal import stft, butter, sosfiltfilt, lfilter
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '../../..'))
SR = 48000; HOP = 48  # 1 ms

def load(path):
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', os.path.join(ROOT, path), '-ar', str(SR), '-ac', '2', '-f', 'f32le', '-'], capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.float32).reshape(-1, 2).astype(np.float64)

BANDS = [(30, 150), (150, 500), (500, 2000), (2000, 6000), (6000, 15000)]
def onset(x, bands=BANDS):
    """Sum over bands of the rise of log energy, 1 ms steps; index = time of the steepest rise, in ms. Zero phase."""
    m = x.mean(1); out = 0
    for lo, hi in bands:
        y = sosfiltfilt(butter(2, [lo, hi], 'band', fs=SR, output='sos'), m) ** 2
        n = len(y) // HOP; e = y[:n * HOP].reshape(n, HOP).sum(1)
        w = 9 if lo < 500 else 5
        e = np.convolve(e, np.hanning(w + 2)[1:-1] / np.hanning(w + 2).sum(), 'same')
        l = np.log10(e + 1e-4 * np.percentile(e, 95) + 1e-9)
        k = 4 if lo < 500 else 2
        d = np.zeros(n); d[k:-k] = l[2 * k:] - l[:-2 * k]
        out = out + np.maximum(d, 0)
    return out

def comb(env, period, phase, width=6):
    """Mean onset strength at phase + k*period (all in ms)."""
    k = np.arange(int((len(env) - phase) // period))
    i = np.round(phase + k * period).astype(int); i = i[i < len(env)]
    return env[i].mean()

def kweight(x):
    b, a = [1.53512485958697, -2.69169618940638, 1.19839281085285], [1, -1.69065929318241, .73248077421585]
    y = lfilter(b, a, x, axis=0)
    return lfilter([1, -2, 1], [1, -1.99004745483398, .99007225036621], y, axis=0)
def lufs(k):  # k = k-weighted stretch, ungated
    return -.691 + 10 * np.log10((k ** 2).mean(0).sum() + 1e-12)
