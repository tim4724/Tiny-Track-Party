"""Writes scratch/studio/songs.json: python3 scratch/studio/music/build.py
SONGS holds what was read off the measurements (bar numbers, tempo, words); every second and every dB in the json is computed here."""
import json, sys; sys.path.insert(0, __file__.rsplit('/', 1)[0])
from lib import *; import librosa

TARGET = -16.0   # LUFS after `gain` of what the plan nearest 50 s plays from the lift on
STEP = 6.0       # LU wanted between calm and lively, song and mix together
CREDIT = '"%s" by Kevin MacLeod (incompetech.com), licensed under Creative Commons: By Attribution 4.0, https://creativecommons.org/licenses/by/4.0/. Edited.'
# bars are counted from beat0. calm/bars: the calm part; lift: bar of the lift; end: bar the ending phrase starts; final/out: seconds
SONGS = [
 dict(id='glitter-blast', title='Glitter Blast', bpm=100, beat0=.165, calm=45, bars=3, lift=48, end=68, final=171.17, out=174.1,
      character='toy ukulele, glockenspiel, flutes, small shuffling drums',
      why='The best fit on paper: its own quiet break (drums and bass out) steps up into the full band by exactly the amount we want, and the song then runs to its own ending.',
      weak='The last chord is light: hit at 171.17, a small flute turn after it, then it rings for two seconds.'),
 dict(id='vivacity', title='Vivacity', bpm=142, beat0=.023, calm=0, bars=4, lift=12, end=128, final=223.12, out=228.0,
      character='peppy vibraphone and organ, late 1950s',
      why='The song of the last cut, for comparison, now with a much smaller step: its four intro bars go straight to where the bass and the tune come in.',
      weak='The intro is small rather than calm: the same drums already play. It has the clearest long last chord of the six.'),
 dict(id='new-friendly', title='New Friendly', bpm=115, beat0=.020, calm=5, bars=3, lift=8, end=72, final=158.63, out=165.0,
      hand=[[(8, 16), (72, 0)], [(8, 20), (72, 0)], [(8, 24), (72, 0)], [(8, 24), (68, 0)], [(8, 24), (64, 0)]],  # A A D D all through: whole groups of four only
      character='round warm synths and choir, gently building',
      why='The softest start and the most natural lift of all: a bare synth line for 17 seconds, then bass and drums join on the bar.',
      weak='No real final chord: the band stops at 158.63 and the synth line echoes away for six seconds. Changes key from 50 s to 108 s, so the film uses the part before.'),
 dict(id='beachfront-celebration', title='Beachfront Celebration', bpm=120, beat0=.023, calm=16, bars=4, lift=20, end=88, final=183.41, out=184.3,
      character='steel drums, brass and piano, beach party',
      why='The sunniest one, close to the beach tracks: four bars of tune over percussion, then the whole band is back.',
      weak='Mastered very dense and loud: calm means fewer instruments, not soft. Ends on a short dry stab, so the end card gets no long ring.'),
 dict(id='surf-shimmy', title='Surf Shimmy', bpm=170, beat0=.022, calm=61, bars=4, lift=9, end=77, final=114.38, out=116.6,
      character='fast surf guitar, organ and drums',
      why='The fastest and most race-like of the six without being serious, with a short clean last chord.',
      weak='The calm part is its quietest verse, cut to an earlier loud one; drums play in it too, so it is relaxed rather than still.'),
 dict(id='happy-happy-game-show', title='Happy Happy Game Show', bpm=115, beat0=.030, calm=9, bars=3, lift=12, end=68, final=151.55, out=153.2,
      hand=[[(12, 24), (68, 0)], [(12, 24), (66, 0)], [(12, 24), (64, 0)], [(12, 24), (60, 0)]],  # 12-bar blues: a whole chorus, then into the last one
      character='swinging big band blues, organ, then horns',
      why='The happiest and nearest to a kart game: the organ trio plays the last line of its blues and then the horns come in, with a big band ending.',
      weak='It has no calm part: the opening is the full trio played quieter by us (calmGain). Choose it only if the opening may bounce from the first second.'),
]

def chroma(x):
    m = x.mean(1).astype(np.float32).reshape(-1, 1)[:len(x) // 4 * 4].reshape(-1, 4).mean(1)  # 12 kHz is plenty for harmony
    S = np.abs(librosa.stft(m, n_fft=4096, hop_length=240)); S[librosa.fft_frequencies(sr=12000, n_fft=4096) < 90] = 0
    return librosa.feature.chroma_stft(S=S, sr=12000, tuning=0)  # 20 ms steps

def plans(x, k, s, bar):
    """For film lengths of about 40 to 70 s: which stretches of the song to play, [[in, out], ...] in song seconds, all on bar lines.
    A jump from bar i to bar j is fair when the bars before it match (i-1, j-1) and the bars after it (i, j), in chords and in loudness.
    match: chord likeness of the worst jump, 1 = the song itself; null = joined by hand at the song's own phrase lines."""
    C = chroma(x); C = C / (np.linalg.norm(C, axis=0) + 1e-9); C -= C.mean(1, keepdims=True)  # what is left is the chord, not the key
    n = int((s['final'] - s['beat0']) / bar) + 1; sec = lambda i: s['beat0'] + i * bar
    V = np.array([np.concatenate([C[:, int(sec(i + h / 4) * 50):int(sec(i + (h + 1) / 4) * 50)].mean(1) for h in range(4)]) for i in range(n)])
    V /= np.linalg.norm(V, axis=1, keepdims=True); S = V @ V.T
    L = np.array([lufs(k[int(sec(i) * SR):int(sec(i + 1) * SR)]) for i in range(n)])
    jumps = []
    for i in range(s['lift'] + 4, n):
        for j in range(s['lift'] + 4, s['end'] + 1):
            if i == j or (i - j) % 2: continue
            m = min(S[i - 1, j - 1], S[i, j])
            if m > .6 and 'hand' not in s: jumps.append((i, j, m, (1 - m) + abs(L[i] - L[j]) / 8 + (.15 if (i - j) % 4 else 0) + .25))
    lift, tail = s['lift'], (s['out'] - s['beat0']) / bar; best = {}
    top = np.percentile(L[s['lift']:], 80)
    dull = lambda segs: np.mean([max(0, top - L[i] - 1.5) for a, b in segs for i in range(a, min(int(b), n - 1))]) / 3  # lively to the end
    def put(segs, cost, m):
        cost += dull(segs); sc = round(sum(b - a for a, b in segs) * bar + s['bars'] * bar, 1); key = round(sc / bar)
        if 40 <= sc <= 70 and cost < best.get(key, (9,))[0]: best[key] = (cost, sc, segs, m)
    for h in s.get('hand', []): put([(a, b or tail) for a, b in h], -9, None)
    put([(lift, tail)], 0, 1)
    for i, j, m, c in jumps:
        put([(lift, i), (j, tail)], c, m)
        for i2, j2, m2, c2 in jumps:
            if i2 >= j + 4: put([(lift, i), (j, i2), (j2, tail)], c + c2 + .1, min(m, m2))
    return [dict(seconds=sc, match=m and round(float(m), 2), segments=[[round(sec(a), 3), round(sec(b), 3)] for a, b in segs]) for _, (cost, sc, segs, m) in sorted(best.items()) if cost < 1.3]

def main():
    res = []
    for s in SONGS:
        f = f"public/assets/audio/music/{s['title'].lower().replace(' ', '_')}.mp3"
        x = load(f); k = kweight(x); bar = 240 / s['bpm']; t = lambda i: round(s['beat0'] + i * bar, 3)
        L = lambda a, b: lufs(k[int(a * SR):int(b * SR)])
        calm = L(t(s['calm']), t(s['calm'] + s['bars'])); P = plans(x, k, s, bar); near = min(P, key=lambda p: abs(p['seconds'] - 50))['segments']
        lively = lufs(np.concatenate([k[int(a * SR):int(min(b, s['final']) * SR)] for a, b in near])); after = L(t(s['lift']), t(s['lift'] + 8))
        bars = lambda i: L(t(i), t(i + 1)); back = s['calm']
        while back > 0 and bars(back - 1) < calm + 2: back -= 1  # the song is this calm from here on already
        step = after - calm; e = dict(**{'from': t(s['end'])}, final=s['final'], end=s['out'])
        o = dict(id=s['id'], title=s['title'], file=f, bpm=s['bpm'], beat0=s['beat0'], beatsPerBar=4, gain=round(TARGET - lively, 1), character=s['character'], why=s['why'],
                 lift=t(s['lift']), calm=t(s['calm']), calmBars=s['bars'], calmFrom=t(back), splice=s['calm'] + s['bars'] != s['lift'], calmGain=round(min(0, step - STEP), 1) if step < 5 else 0,
                 step=round(step, 1), ending=e, plans=P, preview=f"scratch/studio/music/check/{s['id']}-film.mp3", weak=s['weak'], credit=CREDIT % s['title'])
        res.append(o)
        print(f"{s['id']:24s} calm {calm:6.1f} after {after:6.1f} 50 s film {lively:6.1f} step {step:4.1f} gain {o['gain']:5.1f} calmGain {o['calmGain']:4.1f} | calm {o['calm']}..{t(s['calm']+s['bars'])} lift {o['lift']} ending {list(e.values())}")
        for p in o['plans']: print('    ', p['seconds'], p['match'], ' '.join(f"{(a-s['beat0'])/bar:.0f}-{(b-s['beat0'])/bar:.0f}" for a, b in p['segments']))
    json.dump(res, open(os.path.join(ROOT, 'scratch/studio/songs.json'), 'w'), indent=1)
main()
