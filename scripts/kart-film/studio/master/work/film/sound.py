"""Compares the sound of the masters with the review film's and looks for clicks at the cuts and a natural end.  python3 sound.py"""
import json, os, re, subprocess, numpy as np
M = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'); plan = json.load(open(f'{M}/review-plan.json'))['plan']
def load(f): return np.frombuffer(subprocess.run(['ffmpeg', '-v', 'error', '-i', f'{M}/{f}', '-map', '0:a', '-f', 'f32le', '-ar', '48000', '-ac', '2', '-'], capture_output=True, check=True).stdout, np.float32).reshape(-1, 2)
db = lambda x: 20 * np.log10(max(float(np.sqrt(np.mean(np.square(x, dtype=np.float64)))), 1e-9))
wav = load('trailer-mix.wav'); rev = load('review-720p.mp4')
for f in ['review-720p.mp4', 'trailer-mix.wav', 'tiny-track-party-trailer-4k.mp4', 'tiny-track-party-trailer-1080p.mp4']:
    if not os.path.exists(f'{M}/{f}'): continue
    a = load(f); n = min(len(a), len(rev)); e = subprocess.run(['ffmpeg', '-hide_banner', '-nostats', '-i', f'{M}/{f}', '-map', '0:a', '-af', 'ebur128=peak=true:framelog=quiet', '-f', 'null', '-'], capture_output=True, text=True).stderr
    m = a[:n].mean(1); r = rev[:n].mean(1); X = np.fft.rfft(m, 2 * n) * np.conj(np.fft.rfft(r, 2 * n)); lag = int(np.argmax(np.fft.irfft(X))); lag -= 2 * n * (lag > n)
    print(f, len(a), 'samples', 'I', re.search(r'I:\s+(\S+) LUFS', e)[1], 'TP', re.search(r'Peak:\s+(\S+) dBFS', e)[1], 'lag to review', lag, 'level', round(db(a), 2), 'difference to review', round(db(a[:n] - rev[:n]), 1), 'corr', round(float(np.corrcoef(m, r)[0, 1]), 6))
# A click is a jump from sample to sample far above what the seconds around it have.
d = np.abs(np.diff(wav, axis=0)).max(1)
for t in [s['f0'] / 60 for s in plan['segs'][1:]] + [plan['song']['parts'][1]['at']]:
    i = int(t * 48000); near = d[i - 1440:i + 1440].max(); round_ = d[i - 48000:i + 48000]
    print(f'cut {t:.2f} s: largest step within 30 ms {near:.4f}, 99.9% of the seconds around {np.quantile(round_, .999):.4f}, largest there {round_.max():.4f}')
print('last 3 s, level per 0.25 s:', [round(db(wav[len(wav) - 12000 * k:len(wav) - 12000 * (k - 1)]), 1) for k in range(12, 0, -1)], 'last 10 ms', round(db(wav[-480:]), 1))
