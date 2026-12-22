#!/usr/bin/env python3
"""The trailer's soundtrack, from edit.json.   python3 scripts/film/sound/build.py [--sections] [--pictures]

Writes stereo.wav (-14 LUFS), surround51.wav (the cinema: L R C LFE Ls Rs, 83 Leq(m)), music.wav + fx.wav (float stems; they add
up to the stereo master), events.json (every sync hit), analysis/ (report, spectrograms with --pictures). --sections only reports on what is there.

ONE SCORE: the song ("Vivacity") is in C. Its chorus climbs Eb, F, G and wants C. Act a climbs it in the bass and is
cut off on G; the montage climbs it and drains on G; the drop climbs it in full and only Mia's win (e1) lands on C.
The brass line Bb C D ... C says the same: hinted in c9, played at the drop, answered at e1 and on the logo.
Song: "Vivacity" by Kevin MacLeod (incompetech.com), CC BY 4.0; edited, re-pitched and overlaid here. The film owes him that credit.
Race moments come from the shots' telemetry in out/<id>.json at run time (at, near, boom), the shared hit frames from the README.
Levels: RIDE_ below. THE DROP is alone at the top, the logo second, 3 dB under it; `levels` in the report checks that.
"""
import os, sys, json; os.chdir(os.path.dirname(os.path.abspath(__file__)))
from dsp import *
E = json.load(open('../edit.json')); N = E['total'] * FR; S = {s['id']: s for s in E['shots']}
def f0(s): return S[s]['start']
def shot(s):
    """A shot's telemetry frames, or None before it is filmed."""
    try: F = json.load(open(f'../out/{s}.json'))['frames']; return F if len(F) == S[s]['frames'] else None
    except (OSError, ValueError, KeyError): return None
def at(s, t, fallback):
    """Film frame at which this shot shows race second t; fallback counts from the shot's start."""
    T = [f['t'] for f in shot(s) or []]
    return f0(s) + (float(np.interp(t, T, range(len(T)))) if T and T[0] <= t <= T[-1] else fallback)
def pace(s):
    """How fast race time runs in each frame of a shot: 1 is real time."""
    F = shot(s); return np.ones(S[s]['frames']) if F is None else np.gradient([f['t'] for f in F]) * 24
def px(s, who, k):
    """Screen track of a thing over a shot: k 0/1 its place, 2 its size (0: behind the camera); None without one."""
    F = shot(s); return np.array([f['px'][who][k] for f in F], float) if F and all(who in f.get('px', {}) for f in F) else None
def near(s, who, a, b, fallback):
    """The frame between a and b of a shot in which a thing is closest to the lens."""
    z = px(s, who, 2); return f0(s) + (a + int(np.argmax(z[a:b])) if z is not None and z[a:b].max() > 0 else fallback)
def boom(s, fallback):
    """The first frame in which a shot shows its explosion."""
    F = shot(s) or []; return f0(s) + next((i for i, f in enumerate(F) if f.get('px', {}).get('blast')), fallback)
if '--sections' in sys.argv: import report; report.sections(); sys.exit()
# The hits everybody shares (README.md). The two noses are the picture's, not the race's: the timing is taken there.
C9, D1, D2, D3, D4, D5, D6, D7, D8, D9 = (f0(s) for s in 'c9 d1 d2 d3 d4 d5 d6 d7 d8 d9'.split()); WIN = f0('e1')
TAP, FIRE, DROP, NOSE, NOSE2, BURST, LOGO = D3 + 8, D4 + 2, D6 + 20, D9 + 20, D9 + 45, f0('e3') + 30, f0('e4') + 10; HOLE = DROP - 3.5
PASS = at('d7', 91.535, 16)

# ------------------------------------------------------------------ the desk
BUS = ['song', 'bed', 'score', 'eng', 'fx']; Z = lambda c: np.zeros((c, N), np.float32)
st = {b: Z(2) for b in BUS}; su = {b: Z(6) for b in BUS}; hall = {b: Z(2) for b in BUS}; room = {b: Z(2) for b in BUS}
events = []; ducks = {b: np.zeros(N) for b in BUS}
def hit(frame, what): events.append(dict(frame=round(float(frame), 2), time=round(frame / 24, 4), what=what))
CENTRE = dict(song=.2, bed=.12, score=.3, eng=.2, fx=.2)
def put(bus, x, frame, g=0, pan=0, rear=0, c=None, lfe=None, h=None, r=None):
    """Lay a sound at a film frame. pan -1..1 and rear 0..1 may move (arrays); c: share for the centre speaker (mono sounds);
    lfe / h(all) / r(oom): send levels in dB."""
    c = CENTRE[bus] if c is None else c; a = int(round(frame * FR)); n = x.shape[-1]; k = max(0, -a); e = min(n, N - a)
    if e <= k: return
    q = lambda v: v[k:e] if np.ndim(v) else v
    x = x[..., k:e] * db(g); pan, rear = q(pan), q(rear); sl = slice(a + k, a + e)
    if x.ndim == 1: th = (np.clip(pan, -1, 1) + 1) * np.pi / 4; y = np.stack([x * np.cos(th), x * np.sin(th)]) * 1.2
    else: y = x * np.stack([np.minimum(1, 1 - np.asarray(pan)) * np.ones(e - k), np.minimum(1, 1 + np.asarray(pan)) * np.ones(e - k)])
    st[bus][:, sl] += y * (1 - .2 * rear); w = su[bus][:, sl]; fr = np.sqrt(np.clip(1 - rear, 0, 1)); re = np.sqrt(np.clip(rear, 0, 1))
    m = y.mean(0); w[0] += y[0] * fr * (1 - c); w[1] += y[1] * fr * (1 - c); w[2] += m * 1.41 * c * fr; w[4] += y[0] * re; w[5] += y[1] * re
    if lfe is not None: w[3] += lp(m, 90, 4) * db(lfe - 8)          # the LFE channel plays 10 dB hot in a cinema
    if h is not None: hall[bus][:, sl] += y * db(h)
    if r is not None: room[bus][:, sl] += y * db(r)
def duck(frame, depth, hold=.05, rel=.35, buses=('song', 'bed', 'eng'), pre=.006):
    """Beds step back under a hit; pre: how long before it they already lean away (the breath in)."""
    a = int(frame * FR); t = (np.arange(N - a)) / SR; g = -depth * np.where(t < hold, 1, np.exp(-(t - hold) / rel)); pre = int(pre * SR)
    for b in buses:
        ducks[b][a:] = np.minimum(ducks[b][a:], g); ducks[b][max(0, a - pre):a] = np.minimum(ducks[b][max(0, a - pre):a], np.linspace(0, -depth, pre)[-min(a, pre):] if a else 0)

# ------------------------------------------------------------------ the song, 142 -> 144 bpm on the film's beat
def song():
    if not os.path.exists('work/viv144.npy'): os.makedirs('work', exist_ok=True); np.save('work/viv144.npy', resample_poly(load('music/vivacity.mp3', 2), 71, 72, axis=1).astype(np.float32))
    return np.load('work/viv144.npy').astype(float)
SONG = song() * db(-2.5); SONG = SONG + .45 * hp(SONG, 3800, 1); BAR0 = int(.4367 * SR)                      # bar 0's first beat (measured, onset fold)
def cut(bar, frames, pre=.004): a = BAR0 + int(bar * 80000) - int(pre * SR); return SONG[:, a:a + int(frames * FR)]
def play(bar, frame, frames, g=0, how=None, a=.004, b=.02, **kw):
    x = cut(bar, frames); x = fades(how(x) if how else x, a, b)
    amb = lp(hp(np.stack([np.roll(x[1], 1100), np.roll(x[0], 1370)]), 220), 7000) * db(-9 + g)                # what the rear speakers hear of it
    put('song', x, frame - .096, g, **kw); i = int(frame * FR); n = min(x.shape[1], N - i); su['song'][4:, i:i + n] += amb[:, :n]
def small(x):
    """Out of a TV set in a room."""
    m = np.atleast_2d(x).mean(0); m = sat(bp(m, 170, 5200, 2) * 1.3 + bp(m, 700, 1500, 1) * .5, 1.2); return np.stack([m, m]) * .8
def half(x): return sweep(speed(x, .5), [(0, 1500), (9, 1500)])        # half speed is an octave down: same key, half the tempo

# ------------------------------------------------------------------ instruments
R = {k: note(k + '1') for k in ('C', 'D', 'Eb', 'F', 'G', 'Ab')}
def drum(f, tau=.34, seed=1, players=5, skin=1., dur=2.):
    """An ensemble of big low drums."""
    r = rng(seed); out = np.zeros((2, int(dur * SR)))
    for k in range(players):
        w = f * (1 + r.normal(0, .018)); d = 0 if k == 0 else int(r.uniform(.001, .013) * SR); n = r.standard_normal(int(dur * SR)); t = secs(dur)
        y = glide(w * 2.3, w, .022, tau * r.uniform(.85, 1.1), dur) + .42 * glide(w * 2.9, w * 1.59, .02, tau * .45, dur) + .22 * glide(w * 3.4, w * 2.24, .02, tau * .3, dur)
        y += skin * (.55 * lp(n, 1100) * np.exp(-t / .028) + .5 * bp(n, 1600, 5200) * np.exp(-t / .006)); y = np.roll(y, d); y[:d] = 0; p = (r.uniform(-.75, .75) + 1) * np.pi / 4 if k else np.pi / 4
        out += np.stack([y * np.cos(p), y * np.sin(p)]) / np.sqrt(players)
    return nk(sat(nk(out), 1.9))
def crackle(seed, tau=.16):
    """The back beat: a wide, wooden, gated slap."""
    t = secs(.9); r = rng(seed); n = r.standard_normal((2, len(t))); y = bp(n, 350, 7500) * (np.exp(-t / .02) + .42 * np.exp(-t / tau) * (t < .24)) + .9 * (glide(330, 186, .012, .07, .9) + .5 * glide(500, 297, .01, .045, .9))
    return nk(sat(nk(fades(y, .0004, .1)), 1.8))
def sub(root, tau=1.1, drop=2.6, dur=4, late=.03):
    """The low end that comes after the hit. Driven, so small speakers still hear where it is."""
    y = glide(root * drop, root, .085, tau, dur); y = sat(y, 1.7) * np.minimum(1, secs(dur) / .02); return np.concatenate([np.zeros(int(late * SR)), nk(y)])
DR = {'lo': [drum(note('C2') * .98, .42, s) for s in (1, 2, 3)], 'mid': [drum(note('G2'), .26, s) for s in (4, 5, 6)], 'hi': [drum(note('C3'), .17, s, skin=1.3) for s in (7, 8, 9)], 'sn': [crackle(s) for s in (10, 11, 12)]}
EXPL = fades(load('sfx/explosion-punch.ogg', 2)[:, int(.0165 * SR):], .001, .05); cnt = [0]
def tom(frame, kind='lo', g=-9, h=-9, **kw): cnt[0] += 1; put('score', DR[kind][cnt[0] % 3], frame, g, h=h, lfe=kw.pop('lfe', -4 if kind == 'lo' else None), **kw)
def slam(frame, size=1., root='C', g=0, what=None, dk=10, bus='score', c=None, deep=-3):
    """A trailer hit: the beds breathe in, a dry crack on the frame, drums, the game's own explosion far below its pitch, then the sub (deep: how much of it)."""
    r = rng(int(frame * 7)); t = secs(1.8); n = r.standard_normal((2, len(t))); th = .15 + .28 * size
    crack = nk(fades(1.2 * hp(n, 1800) * np.exp(-t / .009) + bp(n, 260, 2400) * np.exp(-t / .04), .0002, .2)); put(bus, crack, frame, g - 4, h=-8, rear=.12, c=c)
    put(bus, DR['lo'][0], frame, g - 3, h=-6, rear=.1, c=c); put(bus, nk(speed(EXPL, .62)), frame, g - 6 + 2 * (size - 1), h=-8, rear=.3, c=c)
    if size >= 1.2: put(bus, nk(hp(n, 2600) * np.exp(-t / .38) * np.minimum(1, t / .01)), frame, g - 15, h=-9, rear=.45)
    put(bus, sub(R[root], .3 + .42 * size, dur=1.5 + 2 * size), frame, g - 6 + .6 * (size - 1) + deep, lfe=5 - deep)
    duck(frame, dk, .04, .12 + .12 * size, ('song', 'bed'), .045 * min(1, size)); duck(frame, dk * .8, .03, .14, ('eng',), .02)
    if what: hit(frame, what)
def hats(frame, frames, g=-24, g1=None):
    """Sixteenths of dry sand: the top of the drive."""
    out = np.zeros((2, int(frames * FR) + 9600)); r = rng(int(frame)); t = secs(.12); g1 = g if g1 is None else g1
    for i, f in enumerate(np.arange(0, frames - .1, 2.5)): x = hp(r.standard_normal((2, len(t))), 6500) * np.exp(-t / (.03 if i % 4 == 2 else .012)) * (1, .45, .8, .5)[i % 4] * db(g + (g1 - g) * f / frames); k = int(f * FR); out[:, k:k + len(t)] += x
    put('bed', out, frame, 8, c=0)
def braam(frame, root, beats, g=-9, bright=1., h=-10):
    """The brass bass: root, octave, fifth; opens and closes like a mouth."""
    d = beats * 5 / 12 + .5; n = int(d * SR); r = R[root]; bend = 1 + .012 * np.exp(-secs(d) / .05); x = sum(a * supersaw(r * k * bend, 5, 13, int(frame) + int(k * 10), .7) for k, a in ((1, .8), (2, 1), (3, .5), (4, .35)))
    x *= 1 + .16 * np.sin(2 * np.pi * r * .75 * secs(d)); e = d - .5; x = sweep(x, [(0, 260), (.09, 2100 * bright), (.35 * e, 1000 * bright), (e, 260), (d, 120)], 1.5)
    x = sat(nk(x), 2.4) * curve([(0, 0), (.018, 1), (.4 * e, .8), (e, .55), (d, 0)], n); put('bed', hp(nk(x), 30), frame, g, h=h, lfe=-9)
def strings(frame, frames, roots, g=-20, step=2.5, g1=None, bright=(1500, 1500), acc=(1, .5, .6, .85, .45, .6, .9, .5)):
    """Short bowed sixteenths: root, fifth, octave. roots: [(frame offset, note)...]."""
    n = int(frames * FR); out = np.zeros((2, n + SR)); k = 0; r = rng(int(frame)); q = np.array([o for o, _ in roots])
    for f in np.arange(0, frames - .1, step):
        nm = roots[np.searchsorted(q, f + .01) - 1][1]; b = note(nm + '2'); d = .16; t = secs(d); y = sum(a * supersaw(np.full(len(t), b * m * (1 + r.normal(0, .0012))), 3, 9, r.integers(1e9), .9) for m, a in ((1, 1), (1.4983, .7), (2, .8), (4, .25)))
        i = int(f * FR); out[:, i:i + len(t)] += y * np.exp(-t / .055) * np.minimum(1, t / .004) * acc[k % len(acc)] * r.uniform(.9, 1.1); k += 1
    s = frames / 24; out = sweep(out, [(0, bright[0]), (s, bright[1])], 1); out = nr(out + .5 * bp(out, 900, 2600, 1), -18); e = np.interp(np.arange(out.shape[1]) / SR, [0, s], [g, g if g1 is None else g1]); put('bed', hp(out, 70) * 10 ** ((e + 18) / 20), frame, 0, h=-12, rear=.1)
def horn(frame, frames, names, g=-17, dark=1., rel=.35, h=-8):
    """Low brass section."""
    d = frames / 24 + rel; n = int(d * SR); x = sum(supersaw(np.full(n, note(m)) * (1 - .01 * np.exp(-secs(d) / .04)), 5, 7, int(frame) * 3 + i, .8) for i, m in enumerate(names))
    x = sweep(x, [(0, 350 * dark), (.12, 2300 * dark), (d - rel, 1300 * dark), (d, 300)], 1); put('bed', fades(nr(x, 0), .03, rel), frame, g, h=h, rear=.1)
def pad(frame, frames, names, g, a, b, cut0=500, cut1=500, seed=0, rear=.35):
    d = frames / 24; n = int(d * SR); x = sum(supersaw(np.full(n, note(m)), 6, 11, seed + i, 1) for i, m in enumerate(names)); put('bed', fades(nr(sweep(x, [(0, cut0), (d, cut1)], 1), 0), a, b), frame, g, h=-8, rear=rear)
def reverse(end, frames, names, g=-14, hiss=1.):
    """A chord's own echo, backwards, that stops where the hit starts."""
    d = frames / 24; n = int(d * SR); t = secs(.35); x = sum(supersaw(np.full(len(t), note(m)), 5, 12, 40 + i, 1) for i, m in enumerate(names)) * np.exp(-t / .1) / 3 + hiss * rng(5).standard_normal((2, len(t))) * np.exp(-t / .05)
    y = oaconvolve(np.pad(x, [(0, 0), (0, n)]), ir([(200, 2.6), (1200, 2.2), (5000, 1.3)], 77, 0, ch=2), axes=-1)[:, :n][:, ::-1]; y = nk(y * np.linspace(0, 1, n) ** 1.4); put('bed', fades(hp(y, 90), .01, .004), end - frames, g, rear=.25)
def riser(start, end, g=-14, seed=1, f=(250, 5200), engine=True, tone=None):
    """Tension: air that climbs, an engine that never changes up, and (tone) a string that slides."""
    d = (end - start) / 24; n = int(d * SR); u = np.arange(n) / n; put('bed', nk(fades(air(d, [(0, -42), (d * .6, -17), (d, 0)], [(0, f[0]), (d, f[1])], .75, seed, .3), .05, .004)), start, g, rear=np.linspace(.1, .6, n), h=-14)
    if engine:
        y = read(ENG[0], np.cumsum(.55 * 4.2 ** (u ** 1.3)), True); y2 = read(ENG[1], np.cumsum(.555 * 4.2 ** (u ** 1.3)) + 9000, True); x = np.stack([y, y2]) * u ** 2.2 * (1 - .35 * (np.sin(2 * np.pi * np.cumsum(5 + 13 * u) / SR) > .2)); put('bed', fades(nk(hp(sat(x, 2), 110)), .05, .004), start, g - 4, rear=.15, h=-14)
    if tone:
        x = sum(supersaw(note(m) * 2 ** (u ** 2 * k / 12), 4, 14, seed + i, 1) for i, (m, k) in enumerate(tone)); put('bed', fades(nk(sweep(x, [(0, 500), (d, 5200)], 1) * u ** 1.7), .1, .004), start, g - 3, rear=.25, h=-12)

# ------------------------------------------------------------------ the physical world
ENG = load('engine_loop.ogg', 2); ENG = ENG - .68 * bp(ENG, 390, 428, 1)     # its 408 Hz partial whistles once it is sped up
def eng(dur, rate, seed=1, road=.5, load_=1.6):
    """A car, close: the game's engine loop at a speed that moves, its own octave below for weight, tyres on tarmac."""
    n = int(dur * SR); v = curve(rate, n); r = rng(seed); p = np.cumsum(v) + r.uniform(0, 1e5); x = np.stack([read(ENG[k], p + k * 600) + 1.1 * lp(read(ENG[k], p * .5 + 3e4), 190) for k in (0, 1)])
    fl = 1 + .3 * lp(r.standard_normal(n), 14) * 25; t = lp(hp(r.standard_normal((2, n)), 160), 1500) * np.clip(v - .3, 0, 3) * fl; return nr(hp(sat(x, load_), 36), -16) + road * nr(t, -20)
def passing(dur, tc, v, d, rate, seed, side=1, up=None, tyre=.8):
    """A car (or anything) going by: distance, doppler and place all from one straight path. Returns mono, across (-1..1), along (-1 ahead .. 1 behind)."""
    s = eng(dur + 1, [(0, rate), (dur + 1, rate)], seed, tyre).mean(0) if up is None else up; t = secs(dur); x = v * (t - tc); r = np.sqrt(x * x + d * d); y = read(s, np.clip((t - r / 343 + .5) * SR, 0, len(s) - 2), False)
    y = y * (d / r) ** 1.15; far = np.clip(r / 60, 0, 1); y = y * (1 - far * .5) + lp(y, 900) * far * .5; return y, side * x / r, x / r
def across(frame, dur, tc, v=38, d=3, rate=1.7, g=-8, seed=1, side=1, h=-16, bus='eng', **k):
    y, p, _ = passing(dur, tc, v, d, rate, seed, side, **k); put(bus, fades(y, .02, .05), frame, g, pan=p * .9, h=h)
def over(frame, dur, tc, v=30, d=2.5, rate=1.7, g=-8, seed=1, pan=0., h=-14, bus='eng', r=None, **k):
    """From the screen, past us, to the back wall."""
    y, _, z = passing(dur, tc, v, d, rate, seed, **k); s = np.clip(z * .5 + .5, 0, 1); put(bus, fades(y, .02, .05), frame, g, pan=pan * (1 - .3 * s), rear=s * s * (3 - 2 * s), h=h, r=r)
def whoosh(frame, dur, peak=.5, f=(300, 1600, 500), g=-14, seed=3, width=.8, pan=(0, 0), rear=(0, 0), h=-16, r=None, bus='fx'):
    """The camera moving through air; frame is where it is loudest."""
    c = dur * peak; n = int(dur * SR); x = nk(air(dur, [(0, -46), (c * .6, -20), (c, 0), (c + (dur - c) * .35, -14), (dur, -50)], [(0, f[0]), (c, f[1]), (dur, f[2])], width, seed)); put(bus, fades(x, .01, .03), frame - c * 24, g, pan=np.linspace(*pan, n), rear=np.linspace(*rear, n), h=h, r=r)
def loop(name, dur, rate=1.): x = load(f'cues/{name}.wav'); return read(x, np.cumsum(np.full(int(dur * SR), rate) if np.isscalar(rate) else curve(rate, int(dur * SR))))
def skid(dur, seed=1, f=780, wood=False):
    """Rubber letting go: a few unsteady resonances, not a cartoon squeal."""
    n = int(dur * SR); r = rng(seed); x = r.standard_normal(n); t = secs(dur); y = np.zeros(n)
    for k, a in ((1, 1), (1.52, .5), (2.31, .3)):
        w = f * k * (1 + .05 * np.sin(2 * np.pi * r.uniform(4, 9) * t + r.uniform(0, 6))) * np.linspace(1.08, .8, n); y += a * tv(x, lambda q, u, w=w: np.exp(-.5 * ((q - np.interp(u, t, w)) / (w[0] * .055)) ** 2))
    y = nr(y, -18) * (1 + .5 * np.sign(np.sin(2 * np.pi * np.cumsum(np.linspace(46, 25, n)) / SR))) + nr(lp(hp(x, 220), 2600 if wood else 1700), -20); return nk(y)
def cloth(dur=.3, seed=1): n = int(dur * SR); r = rng(seed); fl = np.abs(lp(r.standard_normal(n), 28)); return nk(fades(bp(r.standard_normal(n), 260, 3400) * fl * np.sin(np.linspace(0, np.pi, n)) ** 1.3, .01, .05))
def tap(seed=1, hard=1.):
    """A fingertip on a phone's glass."""
    t = secs(.16); r = rng(seed); y = .75 * glide(300, 165, .006, .011, .16) + .5 * hard * bp(r.standard_normal(len(t)), 1300, 6500) * np.exp(-t / .0016) + .42 * modes([412, 905, 1630, 2480, 3900], [.013, .009, .007, .005, .003], [1, .7, .6, .35, .2], .16, seed); return nk(fades(y, .0003, .05))
def buzz(dur=.035): t = secs(dur + .03); return nk(fades(np.sin(2 * np.pi * 172 * t) + .3 * np.sin(2 * np.pi * 344 * t), .004, .025))
def heart(frame, g=-6, h=None):
    """Felt more than heard: inside the head, no room around it."""
    lub = lp(sat(glide(92, 47, .03, .085, .5) + .25 * lp(rng(1).standard_normal(SR // 2), 160) * np.exp(-secs(.5) / .04) * 6, 2.2), 260); dub = lp(sat(glide(110, 60, .02, .055, .4), 2.), 300)
    put('fx', nk(lub), frame, g, lfe=0, c=.3, h=h); put('fx', nk(dub), frame + 6.4, g - 5, lfe=-2, c=.3, h=h)
def thud(seed, w=1.):
    """A toy car, solid as a paperweight, coming down on a wooden table."""
    t = secs(1.1); r = rng(seed); n = r.standard_normal(len(t)); y = 1.25 * glide(150, 46 / w, .02, .09 * w, 1.1) + .85 * modes(np.array([81, 124, 189, 268, 355, 502]) * r.uniform(.95, 1.05), [.12, .1, .075, .055, .04, .028], [1, .9, .8, .55, .4, .3], 1.1, seed) + .8 * lp(n, 2300) * np.exp(-t / .006) + .4 * bp(n, 2500, 7000) * np.exp(-t / .002)
    for k in range(7): # axles, bumper, body: small parts settling
        i = int((.008 + .16 * r.uniform() ** 1.5) * SR); m = modes(r.uniform(900, 3600, 3), [.012, .008, .006], [1, .7, .5], .08, k); y[i:i + len(m)] += m * .16 * np.exp(-i / SR / .07)
    i = int(r.uniform(.12, .17) * SR); y[i:] += .3 * y[:-i]; return nk(sat(nk(fades(y, .0003, .2)), 1.6))
def rocket(dur, rate, seed=1):
    n = int(dur * SR); r = rng(seed); a = nr(loop('rocket_fire-l100', dur, rate), -16); b = nr(loop('rocket_fire-l050', dur, [(t, v * .5) for t, v in rate]), -18); w = nr(lp(r.standard_normal(n), 130, 3), -16) * (1 + .4 * nr(lp(r.standard_normal(n), 9), 0)); return a + b + w
def tone_room(frame, frames, g=-58, a=.4, b=.3):
    """Night, a quiet house."""
    n = int(frames * FR); r = rng(3); x = r.standard_normal((2, n)); y = nr(lp(x, 160, 1), -3) + nr(lp(hp(x, 300), 2600, 1), -12) + .2 * np.sin(2 * np.pi * 50 * np.arange(n) / SR) + .1 * np.sin(2 * np.pi * 100 * np.arange(n) / SR); y = fades(y, a, b)
    put('fx', y, frame, g); i = int(frame * FR); su['fx'][4:, i:i + n] += y[::-1][:, :N - i] * db(g - 3)
def tvsend(x, frame, g=0, r=-9, bus='fx'): put(bus, small(x), frame, g, c=.7, r=r)
def cue(name, rate=TUNE): return nk(speed(load(f'cues/{name}.wav'), rate))
def knock(seed, w=1.):
    """Two small plastic bumpers."""
    t = secs(.35); y = .9 * glide(260 / w, 150 / w, .008, .022 * w, .35) + modes(np.array([410, 760, 1290, 2140, 3300]) / w, [.02, .015, .011, .007, .004], [1, .8, .55, .35, .2], .35, seed) + .5 * lp(rng(seed).standard_normal(len(t)), 3500) * np.exp(-t / .0025); return nk(fades(y, .0003, .1))
def shutter(size=1., seed=1):
    """The line: a big camera's mirror and shutter, close. Slap, clack, and the body it sits in. No ring."""
    t = secs(.6); n = rng(seed).standard_normal(len(t)); y = 1.5 * glide(190, 62, .012, .075 * size, .6) + .8 * modes(np.array([148, 236, 392, 655, 1130]) / size ** .3, [.035, .026, .017, .01, .006], [1, .9, .7, .5, .3], .6, seed)
    for d, a in ((0, 1.25), (.031, .4), (.047, .6)): m = a * (bp(n, 700, 6500) * np.exp(-t / .0035) + .7 * bp(n, 240, 1500) * np.exp(-t / .012)); i = int(d * SR); y[i:] += 1.6 * m[:len(y) - i]
    return nk(sat(nk(fades(y, .0002, .2)), 3))
def slab(seed=1, bounce=1.):
    """The logo: a slab of thick plastic, heavy as a doorstop, falling flat on a wooden table."""
    t = secs(1.8); n = rng(seed).standard_normal(len(t)); y = 1.5 * glide(128, 43, .03, .15, 1.8) + 1.1 * modes([58, 91, 138, 206, 291, 408], [.21, .17, .12, .085, .06, .04], [1, 1, .9, .7, .5, .35], 1.8, seed)
    y += .8 * modes([232, 371, 598, 962, 1480], [.05, .04, .03, .02, .012], [1, .9, .7, .45, .25], 1.8, seed + 1) + 1.1 * lp(n, 3200) * np.exp(-t / .008) + .5 * bp(n, 1800, 7000) * np.exp(-t / .003); return nk(sat(nk(fades(y, .0003, .3)), 2.2))
def tape(frame, frames, rate, cutoff, end=None, start=0, g=0, pan=0, h=None):
    """The song at a speed that moves, from bar start, or so that it arrives at bar end. rate, cutoff: breakpoints in film frames."""
    n = int(frames * FR); v = curve([(f / 24, k) for f, k in rate], n); p = np.cumsum(v); p += BAR0 + (start * 80000 if end is None else end * 80000 - p[-1]); x = np.stack([read(SONG[k], p) for k in (0, 1)])
    put('song', fades(sweep(x, [(f / 24, c) for f, c in cutoff], 2), .004, .01), frame, g, pan=pan, rear=.15, h=h)
def water(dur, seed=1): n = int(dur * SR); r = rng(seed); return np.stack([bp(r.standard_normal(n), 250, 2600) * (1 + .8 * nr(lp(r.standard_normal(n), 11), 0)) + .7 * lp(r.standard_normal(n), 300) for _ in (0, 1)])

# ================================================================== THE SCORE
def slow(bar, frame, frames, g, cutoff=1500):
    x = sweep(speed(cut(bar, frames / 2), .5), [(0, cutoff * 2), (.25, cutoff), (frames / 24, cutoff)], 2); put('song', fades(x, .004, .02), frame, g, rear=.2, h=-10)
def beat(frame, frames, g=0, fill=True):
    """Half-time drums on the film's bars, from this frame on."""
    for f in np.arange(frame, frame + frames - .1, 5):
        p = (f % 40) / 5
        if p == 0: tom(f, 'lo', g - 6); duck(f, 4, .03, .13, ('song',))
        elif p == 3: tom(f, 'lo', g - 10)
        elif p == 4: put('score', DR['sn'][int(f) % 3], f, g - 6, h=-6, rear=.15); duck(f, 4, .03, .13, ('song',))
        elif p == 6 and fill: tom(f, 'mid', g - 12)
        elif p == 7 and fill: tom(f, 'hi', g - 13)
# --- a: the pulse. C C Eb F G, and the plug is pulled
A1 = pace('a1'); k = int(np.argmin(A1[4:40])) + 4; SNAP = next((i for i in range(k, 50) if A1[i] > .8), 26) if A1.min() < .7 else 26          # the frame a1 is back at full speed
slam(0, 1.1, 'C', -6, 'cold open'); braam(0, 'C', 5, -15, .7)
strings(0, 100, [(0, 'C'), (80, 'Eb')], -34, 2.5, -24, (500, 1900)); slam(SNAP, .8, 'C', -5, 'a1 at full speed')
strings(100, 40, [(0, 'Eb'), (20, 'F')], -31, 2.5, -28, (480, 700)); strings(140, 30, [(0, 'F'), (20, 'G')], -24, 2.5, -20, (1800, 3200)); strings(170, 20, [(0, 'G')], -21, 1.25, -15, (2600, 8500))
for f in (40, 55, 60, 80, 95): tom(f, 'lo', -18 + f / 40)
for f in (120, 135): tom(f, 'lo', -25)
for f in (140, 150, 155, 160, 165): tom(f, 'lo' if f in (140, 160) else 'mid', -16 + (f - 140) / 12)
for f in np.arange(170, 190, 2.5): tom(f, 'mid' if f < 180 else 'hi', -20 + (f - 170) / 4)
braam(80, 'Eb', 2, -18, .7); braam(140, 'F', 2, -16, 1); braam(160, 'G', 2, -14, 1.4); riser(100, 190, -13, 1, tone=[('G3', 1), ('D4', 1)]); hit(190, 'cut to black: everything stops')
# --- b: the song, small, out of the TV; it grows until it is the film's
play(5, 200, 80, -19, small, .5, .05, c=.7, r=-7); play(7, 280, 50, -15, small, .05, .05, c=.7, r=-7); play(8.25, 330, 60, -12, small, .05, .05, c=.6, r=-8)
play(8.25, 330, 60, -15, lambda x: lp(x, 420), .8, .02); pad(330, 110, ['C2', 'G2'], -33, 1.8, .3, 180, 420, 60); pad(390, 86, ['C2', 'G2', 'C3', 'G3'], -27, 1, .02, 250, 2200, 61)
play(9.75, 390, 50, -4, lambda x: sweep(x, [(0, 700), (2.08, 5500)], 1)); play(11, 440, 36, -5, lambda x: hp(x, 180), b=.006)
for f, g in ((330, -26), (340, -16), (350, -24), (360, -13), (380, -18)): tom(f, 'lo', g)
put('score', sub(R['C'], .5, dur=2), 340, -19, lfe=0); put('score', sub(R['C'], .8, dur=2.5), 360, -13, lfe=0); hit(340, 'title YOUR PHONE IS THE'); hit(360, 'title CONTROLLER')
for i, (f, n) in enumerate(zip((440, 453, 466), '321')): put('score', DR['lo'][i], f, -10 + i * 2, h=-5, lfe=-2); duck(f, 8, .04, .16, pre=.03); put('score', sub(R['C'], .3, dur=1), f, -16 + i * 2, lfe=0); hit(f, 'countdown ' + n)
for i, f in enumerate(np.arange(466, 476.5, 1.667)): tom(f, 'mid', -22 + i * 1.7)
riser(392, 476.5, -15, 2, tone=[('G3', 5), ('C4', 0)]); reverse(476.5, 34, ['C3', 'G3', 'C4'], -15)
# --- c: GO
slam(480, 1.7, 'C', 1, 'GO', 14); hats(500, 90, -25); braam(480, 'C', 7, -9, 1.3); play(12, 480, 80, 0); play(14, 560, 30, -3, lambda x: .7 * lp(x, 1600) + .5 * small(x), r=-9); beat(480, 80, -1); beat(560, 30, -5)
strings(520, 70, [(0, 'C')], -22, 2.5, -19, (1500, 2600)); braam(560, 'C', 3, -13)
C3 = at('c3', 8.617, 14); C7 = at('c7', 41.696, 6); GONE = at('c7', 43.35, 36)
slow(16, 590, 70, -4); reverse(C3, C3 - 592, ['C2', 'G2'], -16, .6); slam(C3, 1.5, 'C', -2, 'monster truck flattens Mia', 14); braam(C3, 'C', 4, -11, .7); riser(638, 660, -13, 4, (500, 5000))
B5 = at('c5', 23.979, 10); slam(660, .5, 'C', -7); slam(B5, 1.1, 'C', -2, 'boost'); hats(660, 70, -23); play(16.5, 660, 70, 0); beat(660, 70, 0); strings(660, 70, [(0, 'C')], -20, 2.5, -17, (2000, 3400)); braam(B5, 'C', 5, -12)
k = C7 - 730; j = GONE - 730                                   # the song trips on the oil, limps, and Theo pulls it away with him, into c8
tape(730, 40, [(0, 1), (k, 1), (k + 1, .3), (k + 4, .66), (k + 8, .38), (k + 14, .5), (j - 4, .47), (j, .7), (j + 3, 1.06), (40, 1)], [(0, 9000), (k, 9000), (k + 1, 1300), (j - 4, 800), (j, 2500), (40, 9000)], 19.25, g=-2, pan=curve([(0, 0), (j / 24, 0), (40 / 24, .55)], 80000)); slam(C7, .95, 'G', -4, 'Mia spins on oil', 9)
play(19.25, 770, 30, -2, lambda x: hp(x, 140), b=.006, pan=np.linspace(.55, 0, 60000)); riser(730, 800, -10, 5, tone=[('G3', 1), ('D4', 1)]); hit(774, 'title 1 TO 4'); hit(777, 'title PLAYERS'); [put('score', DR['lo'][i], 774 + 3 * i, -13 + 2 * i, h=-8, c=.4) for i in (0, 1)]
for i, f in enumerate(np.arange(770, 798, 2.5)): tom(f, 'mid' if i < 6 else 'hi', -20 + i * 1.1)
# --- montage: a hit on every cut. Eb F D, down Ab G F Eb with the last four, then G, G, G, G and no answer
play(68, 800, 160, -2.5); play(74, 960, 40, -2, b=.03); hats(800, 200, -25, -16); strings(800, 200, [(0, 'Eb'), (40, 'F'), (80, 'D'), (120, 'Ab'), (130, 'G'), (140, 'F'), (150, 'Eb'), (160, 'G')], -25, 2.5, -16, (1800, 7000))
for i in range(8):
    f = 800 + 15 * i; slam(f, .55 + .03 * i, ['Eb', 'Eb', 'Eb', 'F', 'F', 'D', 'D', 'D'][i], -6 + .3 * i, f'cut w{i + 1}', 12)
    if i % 2: put('score', DR['sn'][i % 3], f, -8 + .3 * i, h=-6, rear=.15)
    for k in (5, 10, 12.5): tom(f + k, 'mid' if k == 5 else 'hi', -20 + .5 * i)
for f, r, b in ((800, 'Eb', 4), (840, 'F', 4), (880, 'D', 4)): braam(f, r, b, -15, 1.1)
for i in range(8):
    f = 920 + 10 * i; slam(f, .6 + .06 * i, ['Ab', 'G', 'F', 'Eb', 'G', 'G', 'G', 'G'][i], -4.5 + .35 * i, f'cut x{i + 1}', 13); put('score', DR['sn'][i % 3], f + (0 if i > 3 else 5), -8 + .5 * i, h=-6, rear=.15); braam(f, ['Ab', 'G', 'F', 'Eb', 'G', 'G', 'G', 'G'][i], 1, -14 + .4 * i, 1.2 + .12 * i, -14)
    for k in ((2.5, 5, 7.5) if i < 6 else (1.25, 2.5, 3.75, 5, 6.25, 7.5, 8.75)): tom(f + k, 'hi' if k % 5 else 'mid', -19 + .7 * i)
riser(880, 998, -13, 6, (300, 8000), tone=[('G3', 12), ('D4', 12)]); slam(998, 1.3, 'G', -1, 'x8 the wheel comes down, dark', 12)
# --- c9, d1: it drains. The line Bb C D, alone, asks the question again
put('score', sub(R['G'], .75, 3, 4), C9, -12, lfe=3); put('score', lp(DR['lo'][1], 400), C9, -15, h=-1); hit(C9, 'the music falls away')
pad(C9, D2 - C9, ['G1', 'D2', 'G2'], -33, .4, .004, 420, 200, 62); pad(C9, 60, ['G3', 'D4'], -38, 1., .7, 900, 500, 63)
for f, n in ((10, 'Bb3'), (30, 'C4'), (50, 'D4')): horn(C9 + f, 20, [n], -34, .6, .8, -2)
strings(D1, 40, [(0, 'G')], -36, 2.5, -24, (450, 2600)); riser(D1 - 10, D2, -19, 7, tone=[('G3', 1)])
for f, g in ((0, -17), (15, -20), (20, -15), (30, -14), (35, -13)): tom(D1 + f, 'lo', g)
hit(D2, 'silence but for a heartbeat')
# --- d4, d5: held under water, then wound up. G, the note that wants to move. Everything stops three frames before the drop
pad(FIRE, HOLE - FIRE, ['G1', 'D2'], -27, .3, .004, 260, 900, 64); slow(74, D4 + 20, 40, -17, 420); slow(74.5, D5, 40, -13, 700); slow(75, D5 + 40, HOLE - D5 - 40, -9, 1300)
strings(D5, HOLE - D5, [(0, 'G')], -35, 2.5, -19, (500, 7000)); riser(D4 + 30, HOLE, -11, 8, (200, 9000), tone=[('G3', 1), ('D4', 1), ('G4', 1)])
for i, f in enumerate([100, 80, 70, 60, 50, 40, 35, 30, 25, 20, 17.5, 15, 12.5, 10, 8.75, 7.5, 6.25, 5]): tom(DROP - f, 'lo' if i < 7 else 'mid' if i < 13 else 'hi', -25 + i * .75)
# --- d6: THE DROP on the bar line, and four bars to the win: Eb, F, G, and G held. The band ducks for the wreck, comes back on F with Mia
slam(DROP, 2.4, 'Eb', -2, 'THE DROP: rocket hits Theo', 18, deep=1, c=.45); LINE = D9 + 15; play(32, DROP, LINE - DROP, 1, b=.006); beat(DROP, LINE - DROP, 2); hats(DROP + 40, LINE - DROP - 40, -20, -17)
for f, r, b in ((0, 'Eb', 4), (40, 'F', 4), (80, 'G', 3)): braam(DROP + f, r, b, -13, 1.7)
strings(DROP, LINE - DROP, [(0, 'Eb'), (40, 'F'), (80, 'G')], -20, 2.5, -17, (5200, 8500))
for f, n, c in ((0, 16, 'G3 Bb3 Eb4 Bb4'), (40, 40, 'A3 C4 F4 C5'), (80, 34, 'B3 D4 G4 D5')): horn(DROP + f, n, c.split(), -18, 1.7, .12)
slam(DROP + 40, .8, 'F', -4, None, 8); slam(DROP + 80, .8, 'G', -4, None, 8)
# --- d9: time stretches. The song sags to half its speed, one chord is left, and it goes out when both are over the line
tape(LINE, 11, [(0, 1), (6, .5), (11, .42)], [(0, 9000), (5, 1800), (11, 400)], start=32 + (LINE - DROP) / 40, g=-1, h=-8); horn(LINE + 2, 24, 'G2 D3 G3 B3 D4'.split(), -24, .55, .35, -8); pad(LINE, 34, ['G1', 'D2', 'G2'], -30, .15, .5, 500, 220, 67)
hit(LINE, 'time stretches')
# --- e1, e2: home. C at last, then only the TV, then not even that
slam(WIN, 1.4, 'C', .5, 'MIA WINS: the C arrives', 12); braam(WIN, 'C', 4, -12); horn(WIN, 24, 'G3 C4 E4 G4 C5'.split(), -17, 1.6, 1., -6)
play(44, WIN, 22, -3, lambda x: sweep(x, [(0, 9000), (.45, 5000), (.9, 700)], 1), b=.5); play(44, WIN, 76, -13, lambda x: small(x) * curve([(0, .1), (.7, 1), (1.9, .55), (3.1, .16)], x.shape[1]), b=.01, c=.6, r=-6)
# --- e3: it comes for the room
LAND = [BURST + k for k in (28, 32, 36, 40)]
pad(BURST - 26, 54, ['G1', 'D2', 'G2'], -24, .8, .02, 160, 1500, 65); riser(BURST - 28, BURST, -13, 9, (150, 7000), tone=[('G3', 5), ('D4', 5)]); slam(BURST, 1.8, 'G', 0, 'cars burst out of the TV', 10, c=.45)
strings(BURST + 4, 24, [(0, 'G')], -29, 2.5, -21, (900, 2600))
# --- e4: the name. A thing falls on a table, and the band answers it with C
put('score', sub(R['C'], .5, dur=3), LOGO, -7.5, c=.3, lfe=9.5); put('score', DR['lo'][0], LOGO, -4, h=-8, c=.4); braam(LOGO, 'C', 3, -13, 1.2, -9); horn(LOGO, 24, 'C3 G3 C4 E4 G4'.split(), -18, 1.4, .7, -8); pad(LOGO, 46, ['C2', 'G2', 'C3', 'E3'], -29, .02, 1.6, 1500, 200, 66)
hit(LOGO, 'logo lands on the table'); hit(f0('e4') + 61, 'address')

# ================================================================== THE WORLD
d = lambda f: f / 24
# --- a. Theo over the lens, Mia behind him, and we are dragged along after her
MIA = near('a1', 'mia', 10, 27, 17); v = np.concatenate([A1, pace('a2')]); v = (.32 + .68 * np.clip(v, 0, 1.1)) * np.linspace(1.75, 2.35, len(v)); n = int(d(100) * SR)          # her engine runs at the speed the picture runs
put('eng', eng(d(100), [(i / 24, k) for i, k in enumerate(v)], 1, .9) * curve([(0, .4), (d(MIA - 13), .7), (d(MIA + 1), 1.05), (4.2, .9)], n), 0, 0, lfe=-12, rear=.15)
A = near('a1', 'theo', 0, 14, 6), MIA; over(A[0] - 9, 1.3, .375, 26, 1.3, 1.25, 9, 40, .25); over(A[1] - 12, 1.5, .5, 17, 1.6, 1.5, 7.5, 41, -.3); hit(A[0], 'Theo rips over the lens'); hit(A[1], 'Mia, right behind him')
put('eng', eng(d(74), [(0, 1.5), (3, 1.9)], 2, .3), 26, -12, pan=.55, h=-18); whoosh(SNAP, 1.1, .8, (90, 1700, 500), -9, 10, 1., rear=(.7, 0)); whoosh(60, .7, .4, (300, 1500, 400), -11, 11)
P = at('a2', 88.763, 22); put('fx', cue('pickup', 1), P, -10, c=.4); whoosh(P, .5, .4, (300, 2200, 700), -10, 12, rear=(0, 1)); hit(P, 'item box'); whoosh(92, .9, .5, (150, 600, 200), -11, 13)
tone_room(100, 40, -52, .02, .02); tvsend(eng(d(40), [(0, 1.7), (.4, 1.8), (.8, .9), (1.7, .85)], 3), 100, -12); tvsend(cue('roulette', 1), 105, -24); put('fx', buzz(), 114, -21, c=.5, r=-14); put('fx', cloth(.45, 2), 117, -27, r=-12)
put('eng', eng(d(30), [(0, 1.05), (1.25, 1.35)], 4, .7, 2.4), 140, -3, lfe=-14, rear=.1); put('eng', eng(d(30), [(0, .95), (1.25, 1.3)], 5, .4), 140, -8, pan=-.35, rear=.25); whoosh(141, .5, .3, (400, 1800, 400), -15, 13)
put('fx', cloth(.6, 3), 172, -25, r=-12); tvsend(eng(d(20), [(0, 1.5), (.83, 1.2)], 6), 170, -19); heart(171, -15); heart(181, -11)
# --- b. The room
tone_room(200, 190, -50, .5, .05); whoosh(240, 3.2, .5, (120, 260, 120), -34, 14, 1., r=-10)
put('fx', buzz(), 283, -21, c=.5, r=-13); put('fx', cloth(.5, 21), 284, -27, r=-11); hit(283, "Mia's phone wakes")
for i, f in enumerate((294, 299, 304)): put('fx', tap(20 + i, .6), f, -19 + i, c=.5, r=-12); hit(f, 'types ' + 'Mia'[i])
put('fx', tap(30), 314, -14, c=.5, r=-11); hit(314, 'Join pressed')
for f, w in ((318, 'Mia'), (338, 'Theo'), (352, 'Ava'), (366, 'Leo')): tvsend(cue('join'), f, -17); hit(f, w + "'s car lands in the TV lobby")
for i, f in enumerate((330, 334, 348, 362)): p = (-.6, -.2, .2, .6)[i]; put('fx', cloth(.34, 30 + i), f - 1, -14, pan=p, r=-9); i and put('fx', tap(40 + i, .7), f, -17, pan=p, r=-11); i and hit(f, ('', 'Theo', 'Ava', 'Leo')[i] + ' presses Join')
for f, p in ((348, -.2), (362, .2), (376, .6)): put('fx', tap(int(f), .4), f + .5, -21, pan=p, r=-11)
for i in range(4): # the grid, almost stopped: four idling engines slide past, an octave down
    across(384 + 11 * i, 1.5, .62, 9, 2.2, (.44, .52, .5, .47)[i], -4, 50 + i, 1, -12, tyre=0)
whoosh(415, 2., .5, (90, 260, 90), -11, 15, 1., rear=(.2, .5)); tone_room(440, 40, -54, .02, .02)
for i, f in enumerate((440, 453, 466)): tvsend(cue('countdown_tick'), f, -17 + i)
tvsend(eng(d(40), [(0, .8), (.5, 1.2), (.6, .8), (1.1, 1.4), (1.2, .9), (1.66, 1.7)], 7), 440, -17, -8); whoosh(476, 1.5, .93, (150, 2400, 1200), -9, 16, rear=(0, .7), r=-14)
# --- c
put('fx', cue('countdown_go'), 480, -18, c=.5); put('eng', eng(d(80), [(0, .9), (.5, 2.1), (.56, 1.5), (1.6, 2.3), (1.66, 1.9), (3.3, 2.4)], 8, .9), 480, 0, lfe=-12, rear=.15); put('fx', skid(.9, 1, 700), 480, -9, pan=-.4, h=-14); put('fx', skid(.7, 2, 860), 482, -11, pan=.5, h=-14)
for i, (f, p) in enumerate(((486, -1), (488, 1), (494.5, -1), (497, 1))): over(f - 9, 1.2, .375, 34, 1.8, 1.7 + .12 * i, 2, 60 + i, .8 * p)
whoosh(502.5, .7, .5, (300, 2200, 500), -6, 9, 1., pan=(-.7, .7), rear=(.8, .1))
whoosh(536, 1.6, .7, (160, 1100, 400), -8, 17, rear=(.8, 0)); put('fx', skid(1.1, 3, 640), 532, -11, pan=np.linspace(-.5, .5, int(1.1 * SR)), h=-14)
for i in range(3): across(536 + 6 * i, 1., .4, 30, 4, 2 - .12 * i, -2, 70 + i, (-1) ** i)
tvsend(eng(d(30), [(0, 1.8), (.6, 2.1), (1.25, 1.8)], 9), 560, -6, -8); tvsend(skid(.7, 4), 570, -15); put('fx', cloth(.5, 5), 562, -10, r=-9); put('fx', cloth(.45, 6), 576, -11, pan=.3, r=-9)
# the truck: the same engine at a third of its speed, then the ground
TR = eng(d(50), [(0, .62), (.9, .4), (2.1, .33)], 10, .3, 3); put('eng', TR, 590, 1, lfe=-6, h=-12, rear=np.linspace(.5, .1, TR.shape[1])); put('fx', nk(lp(speed(load('cues/monster_inflate.wav'), .4), 900)), 591, -9, h=-12)
for f in (595, 612, 621): put('fx', lp(thud(80 + int(f), 1.4), 300), f, -10, lfe=-2, h=-12)
put('fx', nk(speed(skid(.8, 5, 900), .55)), C3 + .5, -8, pan=.3, h=-10, rear=.2); put('fx', nk(lp(speed(load('cues/monster_deflate.wav'), .5), 1200)), C3 + 3, -13, h=-12); put('fx', thud(77, 1.3), C3, -5, h=-10, lfe=-3)
tone_room(640, 20, -54, .02, .02); put('fx', thud(90, .5), 640, -9, c=.4, r=-9); put('fx', cloth(.4, 7), 641, -8, r=-8); put('fx', buzz(.16), 640, -11, c=.5, r=-12); hit(640, "Mia's phone jolts"); tvsend(skid(.6, 6), 642, -14)
def boost(frame, dur, g): put('fx', fades(nr(loop('boost-l100', dur, [(0, .7), (.12, 1.15), (dur, .95)]), -16) * curve([(0, .4), (.06, 1), (dur, .5)], int(dur * SR)), .002, .2), frame, g, c=.3, h=-14, lfe=-10)
boost(B5, 1.1, -3); put('eng', eng(d(70), [(0, 1.3), (d(B5 - 660), 1.4), (d(B5 - 654), 2.7), (1.3, 2.75), (1.8, 1.9), (2.9, 2.5)], 11, .9), 660, 0, lfe=-14, rear=.25); whoosh(B5 + 2, .9, .25, (400, 2600, 500), -4, 18, 1., rear=(0, .8)); whoosh(686, .5, .5, (120, 420, 140), -4, 16, 1., rear=(0, .9))
C6 = at('c6', 24.773, 17); hit(C6, 'Mia takes the lead'); across(C6 - 10, 1.2, .42, 14, 2, 2., 2, 73, -1); whoosh(692, .5, .4, (300, 1300, 400), -9, 19)
put('eng', eng(d(40), [(0, 1.7), (d(C7 - 730), 1.8), (d(C7 - 727), .85), (1.2, .45), (1.66, .55)], 12, .3, 2) * curve([(0, 1), (1., .8), (1.66, .5)], int(d(40) * SR)), 730, -3, h=-12, rear=.2); over(near('c7', 'theo', 26, 40, 36) - 13.2, 1.4, .55, 30, 1.6, 2.3, 9, 74, .5, -12); whoosh(near('c7', 'theo', 26, 40, 36), .6, .5, (250, 1800, 400), -5, 29, 1., pan=(-.3, .6)); put('score', DR['lo'][1], GONE, -9, h=-8); hit(GONE, 'Theo goes by'); put('fx', nk(speed(skid(.95, 7, 1050), .5)), C7, -5, pan=.55 * np.sin(np.linspace(0, 9, int(.95 * SR) * 2)), h=-9); whoosh(C7 + 6, 1.6, .4, (120, 420, 100), -8, 20, 1., rear=(.1, .9))
for f, p in ((C7 + 2, .35), (C7 + 8, -.3)): put('fx', nk(modes(np.array([310, 520, 890, 1420]) * (1 + .1 * p), [.06, .045, .03, .02], [1, .8, .5, .3], .4, int(f)) + .6 * lp(rng(int(f)).standard_normal(int(.4 * SR)), 3000) * np.exp(-secs(.4) / .006)), f, -13, pan=p, h=-9); hit(f, 'a warning sign goes flying')
tone_room(770, 30, -54, .02, .02); tvsend(eng(d(30), [(0, 1.7), (1.25, 2.4)], 13), 770, -7, -8)
for i, f in enumerate((770, 773, 777, 781)): put('fx', cloth(.36, 40 + i), f, -11, pan=(-.7, -.25, .25, .7)[i], r=-9)
# the montage, picture by picture
def rock(f, dur, g, rate=((0, 1.2), (.4, .8)), rear=(0, .9)): put('fx', fades(nr(rocket(dur, list(rate), int(f)), -14), .004, .15), f, g, rear=np.linspace(*rear, int(dur * SR)), h=-14)
def blast(f, g, what): duck(f, 9, .04, .2, ('song', 'bed', 'eng'), .02); put('fx', EXPL, f, g + 6, h=-9, rear=.3); put('fx', drum(48, .2, int(f), 3, 1.6, .8), f, g - 1, lfe=0); hit(f, what)
def ground(name, f, dur, g): put('fx', nr(np.stack([loop(name, dur, .8), loop(name, dur, .83)]), -16) * curve([(0, .3), (.06, 1), (dur - .1, .8), (dur, 0)], int(dur * SR)), f, g, rear=.2)
def hum(f, frames, rate, g, seed, load_=1.8): put('eng', fades(eng(d(frames), rate, seed, .8, load_), .004, .01), f, g, lfe=-14, rear=.15)
hum(800, 15, [(0, 2.1), (.6, 1.6)], -3, 112); put('fx', skid(.5, 38, 720), 800, -8, pan=.5); ground('sand_dirt', 800, .66, -4); over(813 - 12, .75, .5, 20, 1.3, .7, 9, 120, -.6); put('fx', thud(172, 1.4), at('w1', 4.6, 6), 0, pan=-.3, lfe=-3, h=-12)          # w1 canyon: the truck comes down on the pack and its wheel goes by on the left
for i in range(3): across(815 + 5 * i - 8, .9, .36, 26, 3, 1.8 + .15 * i, 4, 102 + i, (-1) ** i, -9); [put('fx', knock(200 + i, .8 + .3 * (i % 2)), 815 + 1.25 * i, -7, pan=.7 * np.sin(i), rear=.3) for i in range(12)]          # w2 round the loop: cars over the joints of a plastic track
hum(830, 15, [(0, 2.3), (.5, 2.6), (.62, 1.9)], -8, 105); whoosh(836, .8, .5, (500, 1300, 300), -6, 203, rear=(0, .3)); put('fx', lp(thud(171, 1.2), 700), 843, -3, lfe=-3, h=-12); ground('sand_snow', 842.5, .3, -2)          # w3 airborne, and down in snow: a hush
hum(845, 15, [(0, 1.1), (.6, 1.3)], 2, 106, 3); ground('sand_dirt', 845, .66, -3)                                                                                               # w4 the truck in the sand
over(860 - 6, .9, .37, 30, 1.6, .8, 7, 107, -.4); hum(867, 8, [(0, 1.7), (.33, 1.3)], -3, 108); put('fx', skid(.4, 34, 760), 866, -9, h=-14); [put('fx', nk(modes([170, 296, 455, 720], [.05, .035, .022, .012], [1, .8, .5, .3], .3, 210 + i)), 868 + 2.6 * i, -3 - i, pan=-.3 + .3 * i, h=-14) for i in range(3)]          # w5 backyard: the truck wipes the lens, wood knocks
hum(875, 15, [(0, 1.7), (.6, 2.5)], 1, 109); whoosh(887, 1., .8, (160, 1100, 500), -5, 206, 1., rear=(.9, .2))                                                                    # w6 into the snake
over(890 - 4, 1., .62, 24, 1.8, 2., 4, 110, .6); hum(890, 15, [(0, 1.8), (.6, 2.1)], -3, 111)                                                                                   # w7 out from under the mountain
hum(905, 15, [(0, 1.8), (.6, 2.1)], 0, 101); whoosh(915, .5, .4, (300, 2000, 600), -7, 201, rear=(0, .8)); put('fx', fades(nr(water(.66), -17), .01, .08), 905, 0, rear=.35); put('fx', cue('pickup', 1), 914, -17)          # w8 beach: water
hum(920, 10, [(0, .75), (.4, .5)], 3, 113, 3); [put('fx', thud(180 + k, 1.), 923 + 1.6 * k, -5, pan=(.6, -.6)[k], h=-12) for k in (0, 1)]; put('fx', skid(.4, 35, 820), 924, -10, pan=.5)      # x1 swatted left and right
hum(930, 10, [(0, 2.), (.4, 2.4)], 2, 114); whoosh(935, .5, .5, (300, 1500, 300), -6, 211, 1., pan=(-.9, .9))                                                               # x2 upside down
rock(938.5, .45, 0); hum(940, 10, [(0, 2.), (.4, 1.6)], -4, 115); blast(boom('x3', 7), 1, 'x3 explosion')          # x3 past the ear, into Theo
hum(950, 10, [(0, 2.4), (.4, 2.7)], 0, 116); whoosh(955, .6, .5, (400, 1400, 400), -6, 213)                                                                                    # x4 four cars in the air
hum(960, 10, [(0, 1.6), (.2, .7), (.4, .55)], 3, 117, 3); put('fx', skid(.42, 36, 700), 963, -8, pan=-.4); put('fx', thud(184, 1.3), 964.5, -6, lfe=-3)                     # x5 a truck erupts
rock(970, .42, 1, ((0, .7), (.4, 1.3)), (.5, 0)); blast(boom('x6', 4), 1, 'x6 explosion')          # x6 riding it
[put('fx', skid(.5, 37 + k, 640 + 170 * k), 980 + k, -7, pan=(-.7, 0, .7)[k], h=-14) for k in range(3)]; hum(980, 10, [(0, 2.2), (.4, 1.4)], -2, 118)                     # x7 like tops
over(998 - 16.3, 1., .68, 26, 1.1, .62, 12, 119, 0); put('fx', thud(185, 1.7), 998, 0, lfe=0, c=.5, h=-10); put('fx', nk(lp(skid(.3, 39, 420), 900)), 997.5, -5)          # x8 it drives over us
# --- c9. High over the island: wind, and two engines very far down
# --- c9. High over the island: wind, and two engines very far down
wn = d(D2 - C9 + 5); wind = air(wn, [(0, -30), (1, -3), (3, 0), (wn - .2, -5)], [(0, 340), (1.4, 520), (2.4, 330), (3.6, 640), (wn, 380)], .8, 21, .2); wind *= 1 + .5 * nr(lp(rng(8).standard_normal((2, wind.shape[1])), 1.2), 0); put('fx', fades(nr(wind, -20), .5, .05), C9 - 5, -9, rear=.45)
put('eng', fades(lp(eng(d(60), [(0, 2.0), (1., 1.75), (2.5, 2.05)], 14, .2), 900), .4, .1), C9, -16, pan=-.2, h=-10); put('eng', fades(lp(eng(d(60), [(0, 1.8), (2.5, 1.95)], 15, .2), 800), .4, .1), C9, -18, pan=.25, h=-10)
put('eng', fades(eng(d(40), [(0, 1.9), (1.66, 2.45)], 16, .8), .05, .004), D1, -6, lfe=-16, rear=.15); put('eng', eng(d(40), [(0, 1.7), (1.66, 2.05)], 17, .4), D1, -13, pan=.35); whoosh(at('d1', 88.763, 21), .5, .4, (300, 1800, 500), -12, 22, rear=(0, 1))
# --- d2, d3: the inside of her head. It stops; eight frames of nothing; one fingertip on glass, and the whole phone under it
heart(D2 + 2, -15); heart(D2 + 18.5, -13.5); hit(D3, 'the heart stops')
t = secs(.16); touch = nk(fades(nk(tap(1)) + .9 * glide(210, 82, .007, .02, .16) + .55 * modes([138, 231, 340], [.022, .017, .012], [1, .8, .5], .16, 5) + .35 * bp(rng(6).standard_normal(len(t)), 900, 4200) * np.exp(-t / .003), .0002, .06))
put('fx', sat(touch, 1.7), TAP, 1.5, c=.8); hit(TAP, 'TAP')
# --- d4, d5: the rocket at a quarter of its speed. Gas first, then it catches and tears off the car. Nothing else matters
put('fx', fades(nr(hp(rng(41).standard_normal(int(d(3) * SR)), 2200), -20) * np.linspace(.1, 1, int(d(3) * SR)) ** 2, .002, .002), FIRE - 3, -13, c=.7); hit(FIRE, 'rocket ignites')
put('fx', nk(lp(speed(EXPL, .4), 1700)), FIRE, -2.5, h=-6, lfe=2, c=.85); put('fx', sub(note('G1'), 1., 2.6, 3), FIRE, -5, lfe=5, c=.4)
t = secs(1.1); n = rng(42).standard_normal(len(t)); put('fx', nk(hp(n, 900) * np.exp(-t / .016) + .5 * sweep(n, [(0, 7000), (.5, 1200), (1.1, 300)]) * np.minimum(1, t / .015) * np.exp(-t / .24)), FIRE, -5, c=.85, h=-10)
rk = rocket(d(DROP - FIRE), [(0, .85), (.4, .42), (2.4, .4), (4.2, .62), (d(DROP - FIRE), .95)], 3); n = rk.shape[-1]; lv = curve([(0, .3), (.08, 1), (1., .5), (2.42, .4), (2.6, .75), (d(DROP - FIRE - 2), 1.35), (d(DROP - FIRE), 1.4)], n); tm = 1 + .3 * np.sin(2 * np.pi * np.cumsum(np.linspace(7, 19, n)) / SR)
X = [px(s, 'nozzle', 0) for s in ('d4', 'd5', 'd6')]; X = np.concatenate([x if x is not None else np.full(S[s]['frames'], .4) for x, s in zip(X, ('d4', 'd5', 'd6'))])[FIRE - D4:DROP - D4]      # it sounds from where its flame is
put('fx', fades(sweep(rk * lv * tm, [(0, 5000), (.5, 1500), (2.4, 1200), (d(DROP - FIRE), 7500)], 1), .003, .004), FIRE, -3, pan=.6 * np.clip(2 * np.interp(np.arange(n) / FR, np.arange(len(X)), X) - 1, -1, 1), rear=curve([(0, .1), (.5, .1), (2.42, 0), (2.6, .35), (5.3, .5)], n), h=-13, lfe=-8)
whoosh(D4 + 6, 2.2, .3, (140, 650, 120), -12, 23, 1., rear=(.8, 0)); put('eng', lp(eng(d(58), [(0, .75), (2.4, .5)], 18, .3, 2), 500), FIRE, -17, rear=.2, h=-12); whoosh(D5, .8, .5, (200, 1500, 500), -13, 24); whoosh(D5 + 32, 1.4, .5, (150, 500, 200), -14, 25, 1., rear=(0, 1))
# --- d6: the fireball in the middle of the screen, a second one an octave under it, and the ground that keeps rolling away behind us
put('fx', nk(sat(nk(hp(EXPL, 90)), 2.6)), DROP, 0, h=-8, rear=.12, c=.85); put('fx', nk(sat(nk(hp(speed(EXPL, .55), 110)), 3)), DROP, -2, h=-8, rear=.3, c=.5); t = secs(3.2); n = rng(43).standard_normal((2, len(t))); put('fx', nk(lp(hp(n, 24), 52, 3)) * np.minimum(1, t / .03) * np.exp(-t / .75), DROP + .5, -6, lfe=13, rear=.35)
put('fx', sub(note('Bb0'), 1.3, 2.4, 3.5, .12), DROP, -8, lfe=11); put('fx', nk(bp(n, 180, 3200, 1) * (np.abs(lp(n, 26)) ** 1.5) * np.exp(-t / .5)), DROP + 1, 0, rear=.3, h=-10)          # the roll of the fire
put('fx', nk(speed(skid(1.4, 8, 760), .7)), DROP + 6, -9, pan=np.linspace(.1, .6, int(1.4 * SR / .7) + 1)[:len(speed(skid(1.4, 8, 760), .7))], h=-12); hit(DROP + 20, 'wreck: debris, a car sliding')
for i, (f, w) in enumerate(((9, .7), (14, .5), (19, .6), (23, .4), (26, .55), (31, .35), (35, .4))): put('fx', knock(120 + i, 2.2 * w + .4) if i % 2 else thud(120 + i, w), DROP + f, -9 - i, pan=(-.6, .5, -.2, .7, -.45, .3, -.7)[i], rear=(.1, .5, .3, .7, .2, .6, .4)[i], h=-13)
t = secs(1.5); put('fx', fades(nr(bp(rng(44).standard_normal(len(t)), 2750, 3050, 2), -20) * np.exp(-t / .6), .25, .3), DROP + 14, -22, rear=.3, c=.3)                                                            # what a bang leaves in your ears
# --- d7: out of the smoke, over us, away
V = near('d7', 'mia', 10, 26, PASS - D7); put('eng', eng(d(30), [(0, .9), (.4, 1.1), (1.25, 2.2)], 88, .5, 2) * curve([(0, .15), (.4, .4), (d(max(4, V - D7)), 1), (1.25, .7)], int(d(30) * SR)), D7, -2, rear=.1); over(V - 13.2, 1.3, .55, 24, 1.4, 2.1, 10.5, 90, -.5); whoosh(V, 1., .5, (200, 1900, 300), -1, 26, 1., rear=(0, 1)); hit(PASS, 'Mia tears past, takes the lead')
# --- d8: she holds it; he comes from the back of the room to her bumper
put('eng', eng(d(LINE - D8), [(0, 2.1), (1.66, 2.45), (d(LINE - D8), 2.75)], 19, .9), D8, -2, pan=-.3, lfe=-14); n = int(d(LINE - D8) * SR); u = curve([(0, 0), (1.55, 1), (d(LINE - D8), 1)], n)
put('eng', eng(d(LINE - D8), [(0, 2.), (.15, 2.5), (1.66, 2.75), (d(LINE - D8), 2.85)], 20, .7, 2) * db(-13 * (1 - u)), D8, 5, pan=.45, rear=.92 * (1 - u) ** .7 + .04)
put('fx', fades(nr(loop('boost-l100', d(48), [(0, .7), (.12, 1.15), (2, .95)]), -16) * db(-11 * (1 - u[:int(d(48) * SR)])), .003, .3), D8, 2.5, pan=.4, rear=.9 * (1 - u[:int(d(48) * SR)]) ** .7, c=.2, h=-14); whoosh(D8 + 34, 1., .55, (200, 1300, 400), -7, 27, 1., rear=(1, 0)); hit(D8, 'Theo comes back on a boost')
# --- d9: both engines fall an octave as time stretches; two shutters, and the gap between them is the film
for s, p, g in ((21, -.35, -3), (22, .4, -4)): n = int(d(36) * SR); put('eng', lp(eng(d(36), [(0, 2.7), (.2, 1.35), (.5, .62), (1.5, .5)], s, .3, 2), 1100) * curve([(0, .9), (.2, .75), (.5, .5), (1.1, .34), (1.5, 0)], n), LINE, g, pan=p, h=-12, rear=.15)
put('fx', shutter(1., 1), NOSE, 1.5, c=.75, r=-16, h=-22); duck(NOSE, 9, .03, .3, ('eng', 'song', 'bed'), .02); hit(NOSE, "Mia's nose on the line")
put('fx', lp(shutter(.62, 2), 1500), NOSE2, -5.5, c=.75, r=-18); hit(NOSE2, "Theo's nose on the line")
# --- e1, e2
put('fx', cloth(.5, 9), WIN + 1, -4, r=-8); whoosh(WIN + 5, .8, .4, (200, 900, 300), -9, 28, r=-10); put('fx', knock(61, .8), WIN + 20, -12, pan=.35, r=-9); put('fx', cloth(.45, 13), WIN + 19, -13, pan=.3, r=-9); put('fx', cloth(.6, 10), WIN + 27, -12, r=-9); tone_room(WIN, 90, -50, .1, .2)
pf = rng(12); [put('fx', cloth(.12, 300 + i), WIN + 6 + pf.uniform(0, 38), -28 + pf.uniform(-4, 3), pan=pf.uniform(-.8, .8), rear=pf.uniform(0, .7), r=-10) for i in range(26)]
T2 = f0('e2') + 26; put('fx', cloth(.35, 11), T2 - 9, -31, r=-11); put('fx', tap(2), T2, -14, c=.6, r=-11); hit(T2, 'New game tapped')
# --- e3. The floor first, then the glasses on the shelf, then the TV
ROLL = BURST - 32; n = int(d(BURST - ROLL) * SR); u = np.arange(n) / n; r = rng(31); rum = nr(lp(r.standard_normal((2, n)), 48, 3), -14) + .5 * nr(bp(r.standard_normal((2, n)), 60, 180), -18); rum *= u ** 1.8 * (1 + .35 * np.sin(2 * np.pi * np.cumsum(4 + 7 * u) / SR)); put('fx', fades(rum, .1, .01), ROLL, 1, rear=.45, lfe=4, r=-12)
for f in np.arange(ROLL + 13, BURST, .5):
    k = (f - ROLL - 13) / (BURST - ROLL - 13)
    if r.uniform() < .35 + .6 * k: put('fx', modes(r.uniform(1400, 5200, 3), [.02, .012, .008], [1, .6, .4], .12, int(f * 10)), f + r.uniform(0, .4), -36 + 17 * k + r.uniform(-4, 2), pan=r.uniform(-1, 1), rear=r.uniform(.2, 1), r=-8)
tvsend(eng(d(BURST - ROLL - 14), [(0, .5), (d(BURST - ROLL - 14), 2.3)], 32), ROLL + 14, -14, -7); put('fx', fades(air(d(BURST - ROLL - 16), [(0, -40), (d(BURST - ROLL - 16), 0)], [(0, 3000), (d(BURST - ROLL - 16), 8500)], .5, 33) , .1, .004) * 3, ROLL + 16, -20, r=-12)
over(BURST + 8.5 - 13.2, 1.7, .55, 15, 1.5, 1.5, 8, 130, -.1, -14, 'fx', -9, tyre=0); hit(BURST + 8.5, "Mia's car goes over our heads")
across(BURST + 12 - 12, 1.4, .5, 13, 2.4, 1.25, 2, 131, 1, -14, 'fx', tyre=0); hit(BURST + 12, "Theo's jeep crosses")
for i, (o, p) in enumerate(((17, -.3), (21, .35))): over(BURST + o - 13.2, 1.5, .55, 14, 2.6, (1.65, 1.4)[i], 0, 132 + i, p, -14, 'fx', -9, tyre=0)
whoosh(BURST + 8.5, 1.4, .3, (150, 1400, 160), -3, 34, 1., rear=(0, 1), r=-12)
for i, f in enumerate(LAND):
    p = (-.35, .3, -.05, .5)[i]; g = (0, -1, -1.5, -1.5)[i]; put('fx', thud(140 + i, 1.15), f, 0 + g, pan=p, c=.7, r=-7, lfe=0, rear=.05); put('fx', sub(note('C1') * (1.25, 1.1, 1.4, 1.)[i], .11, 2.2, .6, .004), f, -7 + g, lfe=1); duck(f, 9, .05, .15, ('bed',)); hit(f, f'{("Mia", "Theo", "Ava", "Leo")[i]} lands on the table')
    n = int((.62 - .05 * i) * SR); put('fx', fades(skid(n / SR, 50 + i, 520 + 60 * i, True) * curve([(0, .3), (.05, 1), (n / SR, 0)], n), .01, .1), f + 1, -14 + g / 2, pan=np.linspace(p, p * .4, n), r=-9)
    put('fx', thud(150 + i, .7), f + 4.3 + .5 * i, -11, pan=p, r=-9)
tone_room(f0('e3'), 230, -50, .5, 2.5)
# the payoff: two toys, one shove, one answer
BUMP = [f0('e3') + 92, f0('e3') + 102]
for f, s, p, rt, g in ((BUMP[0], 1, .3, 1.5, -16), (BUMP[1], 2, -.25, 1.9, -17)):
    n = int(d(9) * SR); put('fx', fades(hp(eng(d(9), [(0, rt * .6), (d(6), rt), (d(9), rt * .5)], 170 + s, 0), 260) * curve([(0, .1), (d(6), 1), (d(9), .2)], n), .02, .1), f - 6.5, g, pan=np.linspace(p * 1.6, p * .4, n), c=.3, r=-7)
    put('fx', knock(62 + s, 1. + .15 * (s == 1)), f, -9 - s, pan=p * .3, c=.5, r=-7); [put('fx', knock(70 + s * 4 + i, .7), f + o, -24 - 4 * i, pan=p * .3, r=-7) for i, o in enumerate((2.6, 4.7))]; hit(f, ("Theo's jeep bumps Mia", 'she bumps back')[s - 1])
# the name: a slab on wood, one small bounce, and everything on the table hops
put('fx', slab(1), LOGO, 4.5, c=.8, lfe=3, r=-7, rear=.05); [put('fx', slab(2 + i), LOGO + f, g, c=.5, r=-8) for i, (f, g) in enumerate(((4.6, -13), (7.2, -21)))]; duck(LOGO, 7, .05, .2, ('bed',), .001)
for i, (f, p) in enumerate(((3.1, -.4), (3.7, .35), (4.4, -.1), (5.2, .55))): put('fx', thud(190 + i, .6), LOGO + f, -14 - i, pan=p, r=-8)
pk = rng(77); t = secs(.05)
for i in range(46): put('fx', nk(bp(pk.standard_normal(len(t)), pk.uniform(500, 900), pk.uniform(1800, 3600)) * np.exp(-t / .004)), LOGO + 1.5 + 17 * pk.uniform() ** 1.6, -25 - 14 * pk.uniform(), pan=pk.uniform(-.9, .9), rear=pk.uniform(0, .4), r=-8)
for f, g in ((LOGO + 72, -30), (LOGO + 74.6, -37)): put('fx', nk(bp(rng(int(f)).standard_normal(len(t)), 600, 2400) * np.exp(-t / .004)), f, g, pan=.4, r=-6)          # one late kernel

# ================================================================== THE MIX
X = -90
def gate(pts): f, v = zip(*pts); return db(np.interp(np.arange(N) / FR, f, v))
# The rewind: the last second and a half before the cut runs backwards, out through the back of the room, and is gone by frame 196
i, j = 190 * FR, int(196.4 * FR); y = sum(st[b][:, 150 * FR:i] * db(ducks[b][150 * FR:i]) for b in BUS)[:, ::-1]; n = j - i; u = np.linspace(0, 1, n)
for b in BUS:
    for q in (st, su, hall, room): q[b][:, i:200 * FR] = 0
p = np.cumsum(np.linspace(1.3, 4.2, n)); put('fx', fades(sweep(np.stack([read(c, p, False) for c in y]), [(0, 9000), (.1, 5000), (n / SR, 260)], 2) * (1 - u) ** 1.5, .0005, .01), 190, 1, rear=np.linspace(0, .95, n), pan=0)
def hole(a, b, deep=-60, into=.4): return [(a - into, 0), (a, deep), (b - .05, deep), (b, 0)]
GAP = hole(HOLE + .2, DROP, into=.2); SUCK = hole(BURST - 2.2, BURST, -24); LAST = hole(LOGO - 2.8, LOGO, -40, .2)
A6 = [(0, 0), (190, 0), (190.05, X), (199.9, X), (200, 0)]; HOLES = A6 + hole(D2, FIRE, X, .05) + GAP; OUT = [(WIN + 12, 0), (WIN + 46, -30), (WIN + 65, X), (f0('e3'), X), (f0('e3') + 1, 0)]
WRECK = [(DROP + 13, 0), (DROP + 22, -13), (DROP + 36, -10), (DROP + 40, 0)]; QUIET = [(NOSE2 + 2, 0), (NOSE2 + 8, -34), (WIN - .1, -40), (WIN, 0)]          # the band steps back for the wreck; nothing between the noses and the C
CHASE = [(D8 + 4, 0), (D8 + 16, -4.5), (LINE, -5), (LINE + 3, 0)]                                                                                    # and lets his engine through as he comes back
G = {'song': gate(HOLES + WRECK + CHASE + QUIET), 'eng': gate(HOLES + QUIET + SUCK), 'bed': gate(HOLES + WRECK + CHASE + QUIET + OUT + SUCK + LAST + [(LOGO + 26, 0), (LOGO + 50, -24)]), 'score': gate(HOLES + QUIET + OUT + SUCK + [(LAND[3] + 4, 0), (BUMP[0], -24), (BUMP[0] + 6, X), (LOGO - .05, X), (LOGO, 0), (LOGO + 26, 0), (LOGO + 54, -40)]),
     'fx': gate(A6[:2] + [(197, 0), (197.05, X)] + A6[3:] + [(D3 - .3, 0), (D3, X), (TAP - .1, X), (TAP, 0), (TAP + 6, 0), (TAP + 7, X), (FIRE - 3.1, X), (FIRE - 3, 0)] + GAP + QUIET + SUCK + LAST)}
# Every act has its own echo, so a silence stays silent and the next act starts clean: (from, to, where its tail is gone)
ACTS = [(0, 192, 196.5), (192, 478, 484), (478, D2, D2 + 8), (D2, FIRE - 4, FIRE - 3.5), (FIRE - 4, HOLE + .1, DROP - .4), (HOLE + .1, NOSE2 + 5, WIN - .5), (NOSE2 + 5, BURST - 35, BURST - 30), (BURST - 35, LOGO - 2, LOGO - .1), (LOGO - 2, 1760, 1760)]
LATE = {6: gate([(WIN + 48, 0), (WIN + 60, -14), (WIN + 72, -40), (WIN + 85, X)]), 2: gate([(D2 - 1, 0), (D2 + 4, -34), (D2 + 8, X)])}
# The ride: where the film is loud and where it holds back. The drop is the only place at the top; the logo comes next
RIDE_ = [(0, -3), (95, -3), (100, 0), (170, -2), (190, -3), (200, 0), (440, 0), (453, -2), (470, -4), (480, -8.1), (498, -5.3), (555, -4), (562, -3), (588, -3), (592, -3.5), (640, -3.5), (660, -5), (795, -4.5), (800, -11.4), (814, -11.4), (815, -10.6), (859, -10.4), (860, -8), (919, -7.6), (920, -6.4), (959, -6.4), (960, -5.6), (969, -5.8), (972, -7), (980, -6), (997.9, -6.2), (998, -6.4), (C9 - .1, -6.4), (C9, -10.5), (C9 + 20, -4), (D1, -1), (FIRE, -4.6), (D5, -2), (HOLE, -3), (DROP, -4), (DROP + 14, -4), (DROP + 22, -6), (DROP + 40, -6.8), (DROP + 58, -6.4), (LINE, -5.4), (WIN - 4, -2), (WIN, -4.8), (WIN + 40, 0), (BURST - 1, -3), (BURST, -6.5), (BURST + 14, -4), (BURST + 25, -9), (LAND[0] - .1, -9), (LAND[0], -5.3), (BUMP[0] - 6, 0), (LOGO - .1, 0), (LOGO, -6.1), (LOGO + 50, -3)]
RIDE = db(np.interp(np.arange(N) / FR, *zip(*RIDE_)))
def echo(send, h):
    """Four channels of reverb, act by act."""
    out = np.zeros((4, N)); tail = h.shape[1]
    for n, (a, b, e) in enumerate(ACTS):
        i, j, k = int(a * FR), int(b * FR), int(e * FR); x = send[:, i:j]
        if not x.any(): continue
        z = min(j + int(6 * SR), k, N); f = np.ones(z - i); m = z - j; f[j - i:] = np.linspace(1, 0, m) ** 6 if m else 1; x = np.pad(hp(x, 45), [(0, 0), (0, z - j)])
        for q in range(4): out[q, i:z] += conv(x[q % 2], h[q]) * f * (LATE[n][i:z] if n in LATE else 1)
    return out
END = gate([(1725, 0), (1750, -40), (1757, X)])
IRH = ir([(150, 3.4), (600, 3.), (2500, 2.2), (7000, 1.1)], 21, .028); IRR = ir([(200, .42), (900, .34), (3000, .28), (8000, .18)], 22, .004, [(5, -9), (9, -11), (13, -10), (19, -13), (27, -15)])
stem2, stem6 = {}, {}
for name, bs in (('music', ('song', 'bed', 'score')), ('fx', ('eng', 'fx'))):
    a, b = np.zeros((2, N)), np.zeros((6, N))
    for k in bs:
        a += st[k] * db(ducks[k]) * G[k]; b += su[k] * db(ducks[k]) * G[k]
        for snd, h, back in ((hall[k], IRH, .9), (room[k], IRR, .8)):
            if not snd.any(): continue
            w = echo(snd * G[k], h); a += w[:2]; b[:2] += w[:2] * .9; b[4:] += w[2:] * back
    stem2[name] = hp(a, 22) * END * RIDE; stem6[name] = hp(b, 18) * END * RIDE
def shoulder(x, t=.5):
    """Rounds the tips of the hits off, sample by sample, so that the limiter does not have to push the whole band down for them."""
    a = np.abs(x) + 1e-12; return np.where(a > t, (t + (1.12 - t) * np.tanh((a - t) / (1.12 - t))) / a, 1.)
def finish(stems, target, ceil, loud):
    """Gain to a loudness, then a true-peak limiter; the same on both stems, so they still add up. loud: what measures it."""
    k = 'music', 'fx'; g = 0.
    for _ in range(6): mix = sum(stems[x] for x in k) * db(g); soft = shoulder(mix); lim = limiter(mix * soft, ceil - .15); g += target - loud(mix * soft * lim)
    return {x: stems[x] * db(g) * soft * lim for x in k}, lim
import soundfile as sf
def write(p, x, sub='PCM_24'): sf.write(p, x.T, SR, subtype=sub)
m2, l2 = finish(stem2, -14, -1.05, integrated); write('music.wav', m2['music'], 'FLOAT'); write('fx.wav', m2['fx'], 'FLOAT'); write('stereo.wav', m2['music'] + m2['fx'])
# The cinema master: the LFE plays at full level at five moments only (truck, ignition, drop, burst, logo) and stands back elsewhere
LOW = gate([(0, -9)] + [p for f, k in ((C3, 30), (FIRE, 30), (DROP, 60), (BURST, 24), (LOGO, 44)) for p in ((f - .1, -9), (f, 0), (f + k, 0), (f + k + 12, -9))])
for x in stem6.values(): x[3] *= LOW
m6, l6 = finish(stem6, 83, -1.4, leqm); np.save('work/lim6.npy', l6[::FR // 4]); os.makedirs('work', exist_ok=True); subprocess.run(['ffmpeg', '-y', '-v', 'error', '-f', 'f64le', '-ar', str(SR), '-channel_layout', '5.1(side)', '-i', '-', '-c:a', 'pcm_s24le', 'surround51.wav'], input=(m6['music'] + m6['fx']).T.astype('<f8').tobytes(), check=True)
json.dump(sorted(events, key=lambda e: e['frame']), open('events.json', 'w'), indent=1)
np.save('work/lim.npy', l2[::FR // 4]); print(f'limiter at most {-20 * np.log10(l2.min()):.1f} dB (stereo), {-20 * np.log10(l6.min()):.1f} dB (surround)'); import report; report.sections()
if '--pictures' in sys.argv: report.pictures()
