"""python3 scratch/studio/music/check.py : proves the grids of songs.json. Never plays anything.
Prints, per song and place, how far the attacks sit from the nearest grid beat (median over 4 bars, ms; + = late), by a detector that
build.py's grids were not fitted with (steepest rise of the plain waveform's energy, no bands). Writes to scratch/studio/music/check/:
  <id>-grid.wav  20 s with a click on every beat (high click = bar line), as the player joins it: calm, cut on the bar, lift
  <id>-film.mp3  about 50 s without clicks, gains applied: calm, lift, the `plans` entry nearest 50 s
Exit 1 if a place is 15 ms or more off."""
import json, sys; sys.path.insert(0, __file__.rsplit('/', 1)[0])
from lib import *
from scipy.io import wavfile
OUT = os.path.join(ROOT, 'scratch/studio/music/check'); os.makedirs(OUT, exist_ok=True)
FADE, PRE = .010, .015   # a cut: 10 ms crossfade, over 5 ms before the beat, so that the new downbeat keeps its attack

def rise(x):
    m = np.diff(x.mean(1), prepend=0)  # tilt up, so hats and plucks count as much as bass
    e = np.convolve((m ** 2)[:len(m) // HOP * HOP].reshape(-1, HOP).sum(1), np.ones(4) / 4, 'same')
    l = 10 * np.log10(e + 1e-5 * np.percentile(e, 99)); d = np.zeros(len(l)); d[3:-3] = l[6:] - l[:-6]; return d

def offsets(d, s, a, bars=4):
    P = 60 / s['bpm']; o = []
    for i in range(bars * s['beatsPerBar']):
        c = int(round((a + i * P) * 1000)); lo = max(0, c - 50); w = d[lo:c + 51]
        if len(w) > 60 and w.max() > 3.5: o.append(lo + w.argmax() - (a + i * P) * 1000)
    return np.array(o)

def assemble(x, segs):
    """segs [(in, out, dB)]: song seconds, joined PRE before each bar line with a FADE crossfade."""
    n = sum(int((b - a) * SR) for a, b, _ in segs) + SR; y = np.zeros((n, 2)); at = PRE; f = int(FADE * SR); up = np.linspace(0, 1, f)[:, None] ** .5
    for i, (a, b, g) in enumerate(segs):
        i0 = max(0, int((a - PRE) * SR)); c = x[i0:int((b - PRE) * SR) + f].copy() * 10 ** (g / 20)
        if i or a > .05: c[:f] *= up
        c[-f:] *= up[::-1]
        p = int((at - min(PRE, a)) * SR); y[p:p + len(c)] += c; at += b - a
    y = y[:int((at + .01) * SR)]; q = int(.4 * SR); y[-q:] *= np.linspace(1, 0, q)[:, None]; return y

def click(y, s, first, bars_from=0):
    P = 60 / s['bpm']; t = np.arange(int(.02 * SR)) / SR
    for i in range(int((len(y) / SR - first) / P)):
        c = np.sin(2 * np.pi * (2400 if i % s['beatsPerBar'] == 0 else 1500) * t) * np.exp(-t * 250) * .5
        p = int((first + i * P) * SR); y[p:p + len(c)] += c[:len(y) - p, None]
    return y
save = lambda n, y: wavfile.write(f'{OUT}/{n}.wav', SR, (np.clip(y, -1, 1) * 32767).astype(np.int16))
def mp3(n, y): save(n, y); subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', f'{OUT}/{n}.wav', '-b:a', '192k', f'{OUT}/{n}.mp3'], check=True); os.remove(f'{OUT}/{n}.wav')

bad = 0
for s in json.load(open(os.path.join(ROOT, 'scratch/studio/songs.json'))):
    x = load(s['file']); d = rise(x); bar = 60 / s['bpm'] * s['beatsPerBar']; e = s['ending']; calm_end = s['calm'] + s['calmBars'] * bar
    plan = min(s['plans'], key=lambda p: abs(p['seconds'] - 50)); segs = plan['segments']
    nbar = round((e['final'] - s['beat0']) / bar - .5)
    places = dict(start=s['beat0'], calm=s['calm'], lift=s['lift'], middle=s['lift'] + 8 * bar, join_out=segs[0][1] - 4 * bar, join_in=segs[-1][0], ending=e['from'], last=s['beat0'] + (nbar - 4) * bar)
    line = []
    for n, a in places.items():
        o = offsets(d, s, a); med = np.median(o) if len(o) else np.nan; used = n != 'start' or s['calm'] == s['beat0']; ok = len(o) >= 4 and abs(med) < 15; bad += used and not ok
        line.append(f"{n} {med:+.0f} ({len(o)}, {np.percentile(o, 25):+.0f}..{np.percentile(o, 75):+.0f}){'' if ok else ' BAD' if used else ' (not in the film)'}")
    print(f"{s['id']:23s}", ' | '.join(line))
    g, c = s['gain'], s['gain'] + s['calmGain']; pre = s['calmBars'] * bar
    save(s['id'] + '-grid', click(assemble(x, [(s['calm'], calm_end, c), (s['lift'], s['lift'] + 20 - pre, g)]) * .7, s, PRE))
    y = assemble(x, [(s['calm'], calm_end, c), *[(a, b, g) for a, b in segs]]); mp3(s['id'] + '-film', y); k = kweight(y)
    P = lambda a, b: lufs(k[int(a * SR):int(b * SR)])
    print(f"{'':23s} film {len(y)/SR:.1f} s, segments {segs}; calm {P(0, pre):.1f}, first 4 bars after the lift {P(pre, pre + 4*bar):.1f}, last calm bar to first lively bar {P(pre, pre+bar)-P(pre-bar, pre):+.1f} LU, peak {20*np.log10(abs(y).max()):.1f} dB")
sys.exit(bad > 0)
