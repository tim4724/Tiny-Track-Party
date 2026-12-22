"""Sound tools for build.py. Mono = (n,), stereo = (2,n), 48 kHz. One film frame is exactly 2000 samples."""
import subprocess, numpy as np
from numba import njit
from scipy.signal import butter, sosfilt, sosfiltfilt, resample_poly, oaconvolve, stft, istft
from scipy.ndimage import minimum_filter1d
SR = 48000; FR = 2000; AUDIO = '../../../public/assets/audio/'
TUNE = 72 / 71                                  # the song runs 142 -> 144 bpm by varispeed, so the whole score sits 24 cents high
NAMES = 'C C# D Eb E F F# G Ab A Bb B'.split()
def note(s): return 440 * TUNE * 2 ** ((NAMES.index(s[:-1]) + 12 * (int(s[-1]) + 1) - 69) / 12)
def db(x): return 10 ** (x / 20)
def rng(s): return np.random.default_rng(s)
def secs(d): return np.arange(int(d * SR)) / SR
def nk(x): return x / (np.abs(x).max() + 1e-12)
def nr(x, d=-20): return x * db(d) / (np.sqrt(np.mean(x ** 2)) + 1e-12)
def sat(x, k): return np.tanh(x * k) / np.tanh(k)
def lp(x, f, o=2): return sosfilt(butter(o, f, 'lp', fs=SR, output='sos'), x)
def hp(x, f, o=2): return sosfilt(butter(o, f, 'hp', fs=SR, output='sos'), x)
def bp(x, a, b, o=2): return sosfilt(butter(o, [a, b], 'bp', fs=SR, output='sos'), x)
def curve(pts, n):
    """Breakpoints [(second, value)...], straight lines between."""
    p = np.array(pts, float); return np.interp(np.arange(n) / SR, p[:, 0], p[:, 1])
def fades(x, a=.003, b=.01):
    x = np.array(x, float); i, o = int(a * SR), int(b * SR)
    if i: x[..., :i] *= np.sin(np.linspace(0, np.pi / 2, i)) ** 2
    if o: x[..., -o:] *= np.cos(np.linspace(0, np.pi / 2, o)) ** 2
    return x
def load(p, ch=1):
    r = subprocess.run(['ffmpeg', '-v', 'error', '-i', AUDIO + p, '-f', 'f32le', '-ac', str(ch), '-ar', str(SR), '-'], capture_output=True, check=True).stdout
    x = np.frombuffer(r, np.float32).astype(float); return x if ch == 1 else x.reshape(-1, ch).T
def read(src, pos, loop=True):
    """Tape read: src at (fractional) sample positions, cubic."""
    n = len(src); i = np.floor(pos).astype(np.int64); f = pos - i
    g = (lambda k: src[(i + k) % n]) if loop else (lambda k: np.where((i + k >= 0) & (i + k < n), src[np.clip(i + k, 0, n - 1)], 0))
    a, b, c, d = g(-1), g(0), g(1), g(2)
    return b + .5 * f * (c - a + f * (2 * a - 5 * b + 4 * c - d + f * (3 * (b - c) + d - a)))
def speed(x, r):
    """Whole sound at another tape speed (r<1: longer and lower)."""
    one = lambda y: read(y, np.arange(int(len(y) / r)) * r, False)
    return one(x) if x.ndim == 1 else np.stack([one(y) for y in x])
def tv(x, mask, win=1024):
    """Time-varying filter: mask(f[:,None], t[None,:]) -> gain. Zero phase."""
    f, t, X = stft(x, SR, nperseg=win, noverlap=win * 3 // 4); y = istft(X * mask(f[:, None], t[None]), SR, nperseg=win, noverlap=win * 3 // 4)[1]
    n = x.shape[-1]; return y[..., :n] if y.shape[-1] >= n else np.pad(y, [(0, 0)] * (x.ndim - 1) + [(0, n - y.shape[-1])])
def sweep(x, pts, order=2, win=1024):
    """Low-pass with a moving cutoff (Hz breakpoints, log-interpolated)."""
    p = np.array(pts, float); return tv(x, lambda f, t: 1 / (1 + (f / np.exp(np.interp(t, p[:, 0], np.log(p[:, 1])))) ** (2 * order)), win)
def air(dur, amp, freq, width, seed, tilt=.5, win=1024):
    """Moving air: decorrelated stereo noise in a band that travels. amp dB, freq Hz, width octaves; breakpoints in seconds."""
    a, c = np.array(amp, float), np.array(freq, float); n = int(dur * SR)
    m = lambda f, t: 10 ** (np.interp(t, a[:, 0], a[:, 1]) / 20) * np.exp(-.5 * (np.log2((f + 5) / np.exp(np.interp(t, c[:, 0], np.log(c[:, 1])))) / width) ** 2) * (100 / (f + 100)) ** tilt
    return tv(rng(seed).standard_normal((2, n)), m, win)
def saw(f):
    """Band-limited saw; f = array of Hz."""
    dt = f / SR; p = np.cumsum(dt) % 1; y = 2 * p - 1; a = p < dt; b = p > 1 - dt; t = p[a] / dt[a]; y[a] -= t + t - t * t - 1; t = (p[b] - 1) / dt[b]; y[b] -= t * t + t + t + 1; return y
def supersaw(f, voices, cents, seed, spread=.8):
    r = rng(seed); L = np.zeros(len(f)); R = L.copy()
    for k in range(voices):
        d = (k / (voices - 1) * 2 - 1) if voices > 1 else 0; w = 1 + .0008 * np.sin(2 * np.pi * r.uniform(.3, .9) * np.arange(len(f)) / SR + r.uniform(0, 6))
        x = saw(f * 2 ** (d * cents / 1200) * w); x = np.roll(x, r.integers(0, 900)); a = (d * spread * (-1) ** k + 1) * np.pi / 4; L += x * np.cos(a); R += x * np.sin(a)
    return np.stack([L, R]) / np.sqrt(voices)
def modes(fr, tau, amp, dur, seed=0):
    t = secs(dur); r = rng(seed); return sum(a * np.sin(2 * np.pi * f * t + r.uniform(0, .4)) * np.exp(-t / d) for f, d, a in zip(fr, tau, amp))
def glide(f0, f1, tg, tau, dur):
    """A drum's falling tone."""
    t = secs(dur); f = f1 + (f0 - f1) * np.exp(-t / tg); return np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / tau) * np.minimum(1, t / .002)
def ir(rt, seed, pre=.02, early=(), ch=4):
    """Impulse response, ch decorrelated channels. rt: [(Hz, RT60 s)...]; early: [(ms, dB)...]. Unit energy."""
    r = rng(seed); dur = max(x[1] for x in rt) * 1.05; n = int(dur * SR); t = np.arange(n) / SR; out = []
    ed = [20] + [np.sqrt(a[0] * b[0]) for a, b in zip(rt, rt[1:])] + [20000]
    for _ in range(ch):
        y = sum(bp(r.standard_normal(n), a, b) * 10 ** (-3 * t / x[1]) for a, b, x in zip(ed, ed[1:], rt)); y *= np.minimum(1, t / .012 + .15); y = np.concatenate([np.zeros(int(pre * SR)), y])
        y /= np.sqrt((y ** 2).sum()) * (1.5 if early else 1)
        for ms, d in early: y[int((ms * r.uniform(.85, 1.15)) * SR / 1000)] += db(d) * r.choice([-1, 1])
        out.append(y / np.sqrt((y ** 2).sum()))
    return np.stack(out)
def conv(x, h): return oaconvolve(x, h, axes=-1)[..., :x.shape[-1]]
@njit(cache=True)
def _release(g, k):
    y = np.empty_like(g); e = 0.
    for i in range(len(g)):
        e = g[i] if g[i] < e else e + (g[i] - e) * k; y[i] = e
    return y
def limiter(chs, ceil_db, look=.004, rel=.09):
    """Gain curve that keeps the TRUE peak (4x) of every channel under the ceiling."""
    pk = np.zeros(chs.shape[-1])
    for c in chs: pk = np.maximum(pk, np.abs(resample_poly(c, 4, 1)).reshape(-1, 4).max(1))
    need = np.minimum(0, ceil_db - 20 * np.log10(np.maximum(pk, 1e-9))); L = int(look * SR)
    g = minimum_filter1d(need, 2 * L + 1); g = _release(g, 1 - np.exp(-1 / (rel * SR))); g = minimum_filter1d(g, L)
    h = np.hanning(L); h /= h.sum(); return db(np.convolve(g, h, 'same'))
def kweight(x):
    """BS.1770 weighting."""
    y = sosfilt([[1.53512485958697, -2.69169618940638, 1.19839281085285, 1, -1.69065929318241, .73248077421585]], x); return sosfilt([[1, -2, 1, 1, -1.99004745483398, .99007225036621]], y)
def loudness(x, w=None, win=.4, hop=.1):
    """Block loudness (LUFS) per hop."""
    k = kweight(x) ** 2; w = np.ones(len(x)) if w is None else np.array(w); c = np.cumsum(np.pad((k * w[:, None]).sum(0), (1, 0))); n, h = int(win * SR), int(hop * SR)
    i = np.arange(0, x.shape[-1] - n + 1, h); return -.691 + 10 * np.log10((c[i + n] - c[i]) / n + 1e-12)
def integrated(x, w=None):
    b = loudness(x, w); b = b[b > -70]; m = lambda v: 10 * np.log10(np.mean(10 ** (v / 10))); return m(b[b > m(b) - 10])
def leqm(x):
    """Leq(m) of a 5.1 mix (ISO 21727), the number cinemas limit trailers by (85): CCIR 468 weighting with 0 dB at 2 kHz, power over all channels and
    the whole length, played where a -20 dBFS (sine) tone reads 85 dB in a screen channel and 82 in a surround. L R C LFE Ls Rs."""
    n = x.shape[-1]; f = np.fft.rfftfreq(n, 1 / SR); a = -4.737338981378384e-24 * f ** 6 + 2.043828333606125e-15 * f ** 4 - 1.363894795463638e-7 * f ** 2 + 1; b = 1.306612257412824e-19 * f ** 5 - 2.118150887518656e-11 * f ** 3 + 5.559488023498642e-4 * f
    w = 1.246332637532143e-4 * f / np.hypot(a, b) * db(18.2 - 5.6); p = sum((np.abs(np.fft.rfft(c) * w) ** 2).sum() * 2 / n ** 2 * g for c, g in zip(x, (1, 1, 1, 1, .5, .5))); return 10 * np.log10(p + 1e-20) + 108.01
