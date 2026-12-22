"""What the soundtrack measures: python3 build.py --sections. Pictures for eyes that stand in for ears: --pictures."""
import json, os, subprocess, re, numpy as np, soundfile as sf
from scipy.signal import stft, sosfilt, butter
from PIL import Image, ImageDraw
from dsp import *
E = json.load(open('../edit.json')); SH = E['shots']
def groups():
    """The shots, and the stretches that have to be told apart inside them."""
    S = {s['id']: s['start'] for s in SH}; D = S['d6'] + 20; B = S['e3'] + 30; L = S['e4'] + 10; g = [(s['id'], s['start'], s['start'] + s['frames']) for s in SH if s['id'] not in ('d3', 'd4', 'd6', 'd7', 'd9', 'e2', 'e3', 'e4')]
    g += [('a6 true 0', 197, 200), ('d3 nothing', S['d3'], S['d3'] + 8), ('d3 TAP', S['d3'] + 8, S['d3'] + 12), ('vacuum', S['d3'] + 15, S['d4'] - 1), ('d4', S['d4'] + 2, S['d5']), ('d6 before', S['d6'], D - 4), ('hole', D - 3, D - .2), ('DROP', D, D + 16), ('wreck', D + 18, D + 38), ('d7 pass', D + 40, S['d8']), ('d9 full', S['d9'], S['d9'] + 15), ('nose', S['d9'] + 20, S['d9'] + 25), ('between', S['d9'] + 28, S['d9'] + 44), ('nose 2', S['d9'] + 45, S['d9'] + 50), ('d9 quiet', S['d9'] + 53, S['e1'] - .2),
          ('e2', S['e2'], S['e2'] + 26), ('e2 tap', S['e2'] + 26, S['e2'] + 30), ('e3 rumble', S['e3'], B - 3), ('e3 burst', B, B + 24), ('e3 landing', B + 28, B + 48), ('e3 settle', B + 50, B + 60), ('e3 bumps', B + 61, B + 80), ('e4 logo', L, L + 30), ('e4 tail', L + 35, L + 50), ('e4 address', L + 51, L + 75), ('e4 end', S['e4'] + 112, S['e4'] + 120)]
    return sorted(g, key=lambda x: x[1])
MAIN = [('Theo rips', 10), ('Mia, right', 10), ('title CONT', 10), ('GO', 12), ('monster truck fl', 12), ('boost', 12), ('Mia takes the lead', 10), ('Mia spins', 10), ('Theo goes by', 10), ('cut w1', 14), ('cut w5', 14), ('cut x1', 9), ('x3 exp', 6), ('x6 exp', 6), ('x8', 6), ('TAP', 5), ('rocket ign', 20), ('THE DROP', 16), ('wreck', 16), ('Mia tears', 12), ('Theo comes', 40), ("Mia's nose", 10), ("Theo's nose", 10), ('MIA WINS', 14), ('New game', 6), ('cars burst', 16), ("Mia's car", 10), ('Mia lands', 14), ("Theo's jeep bumps", 8), ('she bumps', 8), ('logo', 14)]
def levels(p, x, y):
    """How loud each hit really is: the loudest 400 ms and the loudest 3 s that begin near it, against the drop; and how it sits in the cinema's speakers."""
    ev = json.load(open('events.json')); m, s = loudness(x, None, .4, 1 / 48), loudness(x, None, 3, 1 / 48); m6 = loudness(y, [1, 1, 1, 0, 1.41, 1.41], .4, 1 / 48); lo = np.abs(sosfilt(butter(4, 45, 'lp', fs=SR, output='sos'), x.mean(0))); fr = lambda f: int(round(f * 2)); ref = None; rows = []
    for name, n in MAIN:
        e = next((e for e in ev if e['what'].startswith(name)), None)
        if e is None: p(f'  no event {name}'); continue
        f = e['frame']; a, b = int(f * FR), int((f + n) * FR); rows.append((f, e['what'], m[fr(f):fr(f + max(2, n - 9)) + 1].max(), s[max(0, fr(f) - 72):fr(f) + 1].max(), 20 * np.log10(np.abs(x[:, a:b]).max()), 20 * np.log10(lo[a:b].max() + 1e-9), m6[fr(f):fr(f + max(2, n - 9)) + 1].max(), *(d(y[k, a:b]) for k in (slice(0, 2), 2, 3, slice(4, 6)))))
    top = next(r for r in rows if r[1].startswith('THE DROP')); p('levels per hit (stereo): loudest 400 ms from the hit, under the drop; short-term (3 s windows that hold it); peak; peak below 45 Hz | 5.1: loudest 400 ms, under its drop, rms'); p(f"  {'frame':>7s} {'hit':34s} {'400ms':>6s} {'drop':>6s} {'3 s':>6s} {'peak':>6s} {'<45':>6s} | {'400ms':>6s} {'drop':>6s} {'LR':>5s} {'C':>5s} {'LFE':>5s} {'rear':>5s}")
    for r in rows: p(f'  {r[0]:7.1f} {r[1][:34]:34s} {r[2]:6.1f} {r[2] - top[2]:+6.1f} {r[3]:6.1f} {r[4]:6.1f} {r[5]:6.1f} | {r[6]:6.1f} {r[6] - top[6]:+6.1f} ' + ' '.join(f'{v:5.0f}' for v in r[7:]))
def d(x): return 20 * np.log10(np.sqrt(np.mean(x ** 2)) + 1e-9)
def ebur(p):
    t = subprocess.run(['ffmpeg', '-hide_banner', '-nostats', '-i', p, '-filter_complex', 'ebur128=peak=true', '-f', 'null', '-'], capture_output=True, text=True).stderr; t = t[t.rindex('Summary'):]
    return {k: float(re.search(k + r':\s+(-?[\d.]+|-inf)', t)[1]) for k in ('I', 'LRA', 'Peak')}
def sections():
    x = sf.read('stereo.wav')[0].T; y = sf.read('surround51.wav')[0].T; mu, fx = sf.read('music.wav')[0].T, sf.read('fx.wav')[0].T; out = []; p = lambda s: (print(s), out.append(s)); n = E['total'] * FR
    p(f"length stereo {x.shape[1]} surround {y.shape[1]} edit {n} samples: {'OK' if x.shape[1] == y.shape[1] == n else 'WRONG'}   stems sum to master within {20 * np.log10(np.abs(mu + fx - x).max() + 1e-9):.0f} dB")
    for f in ('stereo.wav', 'surround51.wav'): e = ebur(f); p(f"{f:16s} integrated {e['I']} LUFS, range {e['LRA']} LU, true peak {e['Peak']} dBTP" + (f', Leq(m) {leqm(y):.1f}' if '51' in f else ''))
    p(f"{'section':12s} {'LUFS':>6s} {'peak':>6s} {'crest':>5s} | {'<60':>5s} {'60-250':>6s} {'-2k':>5s} {'2k+':>5s} | {'music':>6s} {'fx':>6s} | {'LR':>5s} {'C':>5s} {'LFE':>5s} {'rear':>5s} | corr | limiter mean/max"); lim = -20 * np.log10(np.load('work/lim.npy'))
    k = kweight(x)
    for nm, a, b in groups():
        s = slice(int(a * FR), int(b * FR)); z = x[:, s]; l = -.691 + 10 * np.log10((k[:, s] ** 2).mean(1).sum() + 1e-12); X = np.abs(np.fft.rfft(z * 1.0, axis=1)) ** 2; f = np.fft.rfftfreq(z.shape[1], 1 / SR); tot = 2 * (z.shape[1]) ** 2 / 2
        bd = [10 * np.log10(X[:, (f >= lo) & (f < hi)].sum() / tot + 1e-12) for lo, hi in ((15, 60), (60, 250), (250, 2000), (2000, 20000))]; pk = 20 * np.log10(np.abs(z).max() + 1e-9); c = np.corrcoef(z)[0, 1] if z.any() else 0
        p(f"{nm:12s} {l:6.1f} {pk:6.1f} {pk - d(z):5.1f} | {bd[0]:5.0f} {bd[1]:6.0f} {bd[2]:5.0f} {bd[3]:5.0f} | {d(mu[:, s]):6.1f} {d(fx[:, s]):6.1f} | {d(y[:2, s]):5.0f} {d(y[2, s]):5.0f} {d(y[3, s]):5.0f} {d(y[4:, s]):5.0f} | {c:.2f} | {lim[int(a * 4):int(b * 4)].mean():.1f}/{lim[int(a * 4):int(b * 4)].max():.1f}")
    levels(p, x, y)
    # every sync hit: where the energy really jumps, against the frame it was laid on
    ev = json.load(open('events.json')); h = np.abs(hp(x, 2500)).max(0); p('sync, judged above 2.5 kHz (rise = 20 ms after against 20 ms before, all bands):')
    for e in ev:
        i = int(round(e['frame'] * FR)); w = h[max(0, i - 2400):i + 2400]; en = np.convolve(w ** 2, np.ones(96) / 96, 'same'); j = np.diff(np.log10(en[::24] + 1e-9), n=1); k0 = np.argmax(np.convolve(j, np.ones(4), 'same')); ms = (k0 * 24 - min(i, 2400)) / 48
        p(f"  {e['frame']:7.1f} {e['what'][:42]:42s} jump at {ms:+6.1f} ms, rise {d(x[:, i:i + 960]) - d(x[:, max(0, i - 960):max(1, i)]):+5.1f} dB")
    os.makedirs('analysis', exist_ok=True); open('analysis/report.txt', 'w').write('\n'.join(out))
def spec(x, a, b, w, h, fmin=25, fmax=18000, hop=None):
    s = x[a:b]; win = 4096 if (b - a) > 6 * SR else 2048; f, t, X = stft(s, SR, nperseg=win, noverlap=win - max(64, (b - a) // w), nfft=8192); L = 20 * np.log10(np.abs(X) + 1e-7); fy = np.exp(np.linspace(np.log(fmax), np.log(fmin), h)); L = L[np.searchsorted(f, fy).clip(0, len(f) - 1)][:, np.linspace(0, L.shape[1] - 1, w).astype(int)]
    v = np.clip((L + 95) / 80, 0, 1); return np.stack([np.clip(v * 1.8 - .5, 0, 1), np.clip(v * 1.6 - .75, 0, 1) + .15 * v, np.clip(np.sin(v * np.pi) * .75, 0, 1) + np.clip(v * 3 - 2.2, 0, 1)], -1).clip(0, 1)
def strip(path, a, b, name, w=1900):
    x = sf.read(path)[0].T; m = x[:2].mean(0) if x.shape[0] == 2 else x.sum(0); A, B = a * FR, b * FR; im = Image.new('RGB', (w, 760), 'black'); im.paste(Image.fromarray((spec(m, A, B, w, 480) * 255).astype(np.uint8)), (0, 30)); g = ImageDraw.Draw(im); X = lambda f: (f - a) / (b - a) * w
    for f in (30, 60, 120, 250, 500, 1000, 2000, 5000, 10000): y = 30 + 480 * np.log(18000 / f) / np.log(18000 / 25); g.text((2, y - 6), str(f), fill='#aaa'); g.line((30, y, w, y), fill='#333')
    e = np.abs(x[:, A:B]).max(0); q = len(e) // w; e = e[:q * w].reshape(w, q).max(1); [g.line((i, 600 - 78 * v, i, 600 + 78 * v), fill='#6cf') for i, v in enumerate(e)]
    l = loudness(x[:2], None, .4, .05); t = (np.arange(len(l)) * .05 + .2) * 24; pts = [(X(f), 690 - (max(v, -60) + 60) * 0 + (-max(v, -60) - 0) * 1.1) for f, v in zip(t, l) if a <= f <= b]; g.line(pts, fill='#fc6', width=2); [g.text((2, 690 + d_ * 1.1 - 6), str(-d_), fill='#a83') for d_ in (10, 30, 50)]
    for s in SH:
        if a <= s['start'] < b: g.line((X(s['start']), 14, X(s['start']), 760), fill='#777'); g.text((X(s['start']) + 2, 1), s['id'], fill='white')
    for e in json.load(open('events.json')):
        if a <= e['frame'] < b: g.line((X(e['frame']), 16, X(e['frame']), 30), fill='#f55', width=2)
    im.save(f'analysis/{name}.png')
def pictures():
    os.makedirs('analysis', exist_ok=True); strip('stereo.wav', 0, 1760, 'all'); [strip('stereo.wav', a, b, n) for n, a, b in (('a', 0, 210), ('b', 200, 520), ('c', 480, 800), ('montage', 790, 1070), ('d', 1050, 1450), ('e', 1430, 1760))]
