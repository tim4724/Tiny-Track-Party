#!/usr/bin/env python3
"""Builds the film from edit.json: shots -> grade and finish -> titles -> picture + sound.

  python3 scripts/film/cut/conform.py                        cut/trailer.mp4 at 1920x1080
      --scale .5|1|2      of 1920x1080
      --range 1280:1400   film frames (end exclusive)   --shots d6,d7   the same by id
      --jobs 3            shots rendered side by side (--threads each)
      --master            also cut/trailer.mov, 10-bit ProRes 422 HQ, 5.1 (L R C LFE Ls Rs) as track 1 and stereo as track 2
      --mono51            also cut/trailer.L.wav .R .C .LFE .Ls .Rs, 24 bit 48 kHz, for the DCP
      --out path.mp4      another name (two ranges at once need two names)
      --still 1300,1305   finished frames as cut/still/<frame>.png, no film; --before: the source beside it
      --strict            stop when a shot is missing or short

Every shot becomes a ProRes segment in cut/seg/, named by a hash of all that goes into it, so a second
run only renders the shots that changed. A frame depends on nothing but its number and its sources.
Where things are tuned: GRADE (look), HITS (impact), TITLES (type), fire.py (flame, blast, smoke, dust).
Nothing is placed by hand on the game's pictures: fire, dust and sun glow read px from out/<id>.json.
"""
import argparse, glob, hashlib, json, math, os, subprocess, sys
from concurrent.futures import ProcessPoolExecutor
import cv2, numpy as np, numba
from numba import njit, prange
from PIL import Image, ImageDraw, ImageFont
import fire as F

CUT = os.path.dirname(os.path.abspath(__file__)); FILM = os.path.dirname(CUT); ROOT = os.path.dirname(os.path.dirname(FILM))
EDIT = json.load(open(f'{FILM}/edit.json')); FPS = EDIT['fps']; SHOTS = {s['id']: s for s in EDIT['shots']}
FONT = f'{ROOT}/public/assets/fonts/nunito-variable.woff2'

# ---------------------------------------------------------------- the look
# exp stops, con contrast about the pivot, sat, warm (+ warm highlights / cool shadows), sky (stops off the top of
# frame), vig (stops at the corner), bloom, hal(ation), soft (edge softness), grain, teal (how far cyan goes to blue),
# vio (violet in the shadows), gold (gold in the highlights), sun (glow round px.sun while it can be seen)
GAME = dict(exp=.12, con=1.24, sat=1.08, warm=.6, sky=.34, vig=.42, bloom=.20, hal=.05, soft=.55, grain=1., teal=.6, vio=0., gold=0., sun=0.)   # A: a crisp blue morning, and the worlds
GOLD = {**GAME, **dict(exp=-.06, con=1.30, sat=1.10, warm=0., sky=0., vig=.55, bloom=.28, hal=.07, teal=0., vio=1., gold=1., sun=1.)}            # B: the last lap
ROOM = dict(exp=.1, con=1.07, sat=1.04, warm=.5, sky=0., vig=.4, bloom=.16, hal=.07, soft=0., grain=1., teal=0., vio=0., gold=0., sun=0.)         # C: the room
LAST_LAP = 'a1 a2 a4 c9 d1 d4 d5 d6 d7 d8 d9'.split()
GRADE = {
    'a1': dict(soft=.8, con=1.38, vig=.65), 'a2': dict(con=1.38, vig=.65), 'a4': dict(soft=.4, con=1.38, vig=.65),
    'b4': dict(soft=.3, vig=.55), 'b6': dict(soft=1.), 'c1': dict(soft=.9),
    'c3': dict(con=1.3, exp=0., vig=.7), 'c5': dict(soft=1.), 'c7': dict(vig=.65),
    'c9': dict(con=1.14, sat=1.02, vig=.5, soft=.35, bloom=.36, exp=.02),                                           # the breath: the softest of them
    'd1': dict(soft=.7), 'd2': dict(vig=.6), 'd3': dict(vig=.6),
    'd4': dict(soft=.8), 'd5': dict(soft=1.), 'd6': dict(con=1.36), 'd7': dict(con=1.32),
    'd8': dict(soft=.6, con=1.24, exp=.06), 'd9': dict(soft=.4, bloom=.34, exp=.02),
    'e4': dict(exp=.24, con=1.18, sat=1.12, warm=.7, vig=.55, bloom=.24, hal=.09),                                   # the poster
}
GLOVE = {'a5', 'd2', 'd3'}                                         # Mia's glove under the close-up's warm key: from rust back to her red
HAZE = {'d7': (.06, .05), 'd8': (.06, .015)}                       # what the blast leaves in the air, first and last frame; d9 is clear
# The hits. at: film frame inside the shot, or t: race second looked up in the shot's telemetry (at = the fallback).
# flash: exposure gain per frame from the hit; shake: px at 1080p, decaying; split: colour fringe at the corner, share of the width
HITS = {
    'b6': [dict(at=0, flash=[1.2], shake=5)],
    'c3': [dict(at=14, t=8.617, flash=[.62, .74, .92], shake=13, split=.005)],
    'd4': [dict(at=2, shake=4)],
    'd6': [dict(at=20, shake=20, split=.009, sway=9)],
    'd9': [dict(at=20, flash=[1.5, 1.2], shake=2), dict(at=45, flash=[1.12])],
    'e3': [dict(at=30, flash=[1.35, 1.15], shake=8, split=.005), dict(at=58, shake=6), dict(at=62, shake=3), dict(at=66, shake=3), dict(at=70, shake=4), dict(at=92, shake=2)],
    'e4': [dict(at=10, flash=[1.25, 1.1], shake=9, split=.004)],
    'x1': [dict(at=0, flash=[1.1])], 'x8': [dict(at=8, flash=[.45, .10])], 'x5': [dict(at=0, flash=[1.35, 1.1])],
}
CARRY = {'d7': 'd6'}                                               # a shot that opens in the smoke of another's blast
IGNITE = {'d4': 2}                                                 # the frame a rocket lights up; elsewhere it burns already
PUNCH = {f'x{i}': .035 for i in range(1, 9)} | {f'w{i}': .02 for i in range(1, 9)}   # montage: each picture lands, scale over 4 frames
WHIP = {('w2', 'w3'), ('w4', 'w5'), ('w6', 'w7'), ('w8', 'x1')}                     # joins smeared sideways for one frame a side
FADE_IN = {'b1': 14}; FADE_OUT = {'e4': 10}
INK, RED = '#162745', '#f33c29'
# centre x,y in the 3840x2160 frame; arrive: frame the word is in place
TITLES = {
    'b3': [dict(sprite='b3a', xy=(1920, 478), arrive=10, how='left', drift=.02), dict(sprite='b3b', xy=(1920, 716), arrive=30, how='slam', drift=.03, fall=.55)],
    'c8': [dict(sprite='c8a', xy=(1020, 430), arrive=4, how='left', drift=.02), dict(sprite='c8b', xy=(2556, 430), arrive=7, how='right', drift=.02)],
    'e4': [dict(sprite='url', xy=(1920, 1822), arrive=61, how='rise', drift=.0)],
}
TITLE_DIM = {}                                                     # shot: (frame, stops the picture gives way behind the words)
LOGO2D = False                                                     # the logo is an object in the room's render; True: the flat one, if that render fails
if LOGO2D:
    TITLES['e4'] = [dict(sprite='logo-ink', xy=(1920, 740), arrive=10, how='slam', drift=.03, sweep=(30, 22)), dict(sprite='logo-red', xy=(1920, 740), arrive=10, how='slam', drift=.03, sweep=(30, 22), face=RED, side='#7a1409')] + TITLES['e4']
    TITLE_DIM['e4'] = (10, .45)

rgb = lambda h: np.array([(lambda c: c / 12.92 if c <= .04045 else ((c + .055) / 1.055) ** 2.4)(int(h[i:i + 2], 16) / 255) for i in (1, 3, 5)], np.float32)
smooth = lambda x: (lambda t: t * t * (3 - 2 * t))(min(1., max(0., x)))
LUT16 = np.where((v := np.arange(65536) / 65535) <= .04045, v / 12.92, ((v + .055) / 1.055) ** 2.4).astype(np.float32)
LUT8 = LUT16[np.arange(256) * 257]

# ---------------------------------------------------------------- sources
ALIAS = {}                         # --as d6=t-hit: tune a shot on a test take (stills only)
def folder(s): return os.path.normpath(f"{FILM}/{'out' if s['kind'] == 'game' else 'room/out'}/{ALIAS.get(s['id'], s['id'])}")
def sources(s, more=''):
    """frame number -> file. Any extension, whatever is there so far."""
    return {} if s['kind'] == 'black' else {int(b): p for p in sorted(glob.glob(folder(s) + more + '/[0-9]*.*')) for b, e in [os.path.splitext(os.path.basename(p))] if e in ('.jpg', '.png', '.jpeg') and b.isdigit()}
def pick(src, f): return src.get(f) or (src[max([k for k in src if k <= f], default=min(src))] if src else None)

def load(path, W, H):
    im = cv2.imread(path, cv2.IMREAD_UNCHANGED)
    if im is None: return None                      # still being written
    if im.ndim == 2: im = cv2.cvtColor(im, cv2.COLOR_GRAY2BGR)
    lin = (LUT16 if im.dtype == np.uint16 else LUT8)[im[..., 2::-1]]
    h, w = lin.shape[:2]
    if (w, h) != (W, H):                            # fill the frame, crop what is over
        k = max(W / w, H / h)
        lin = cv2.resize(lin, (round(w * k), round(h * k)), interpolation=cv2.INTER_AREA if k < 1 else cv2.INTER_CUBIC)
        y, x = (lin.shape[0] - H) // 2, (lin.shape[1] - W) // 2; lin = np.maximum(lin[y:y + H, x:x + W], 0)
    return np.ascontiguousarray(lin)

def slate(s, f, W, H):
    im = Image.new('RGB', (1920, 1080), (30, 34, 46) if s['kind'] == 'game' else (46, 33, 26)); d = ImageDraw.Draw(im)
    def font(px):
        o = ImageFont.truetype(FONT, px); o.set_variation_by_axes([850]); return o
    d.rectangle([0, 1068, int(1920 * (f + 1) / s['frames']), 1080], fill=(243, 60, 41))
    d.text((130, 150), s['id'].upper(), font=font(260), fill=(235, 238, 245)); d.text((130, 470), f"{s['kind']}   {f:03d} / {s['frames']}   film {s['start'] + f}", font=font(48), fill=(150, 158, 178))
    y, line, fn = 570, '', font(54)
    for w in s['note'].split() + [None]:
        if w is None or d.textlength(line + ' ' + w, font=fn) > 1600: d.text((130, y), line, font=fn, fill=(200, 205, 218)); y += 70; line = w or ''
        else: line = (line + ' ' + w).strip()
    return cv2.resize(LUT8[np.asarray(im)], (W, H), interpolation=cv2.INTER_AREA)

# ---------------------------------------------------------------- pixels
@njit(parallel=True, cache=True, fastmath=True)
def grade_px(im, bloom, hal, soft, p):
    """Scene-linear in, graded linear out, in place. p = exp, con, sat, warm, sky, vig, bloom, hal, soft, teal, vio, gold"""
    H, W = im.shape[0], im.shape[1]
    ex, con, sat, warm, sky, vig, kb, kh, ks, teal, vio, gold = p
    piv = .16
    for y in prange(H):
        v = (y + .5) / H * 2 - 1
        g = 2.0 ** (-sky * max(0., 1 - (y / H) / .45) ** 1.3)
        for x in range(W):
            u = (x + .5) / W * 2 - 1; r2 = (u * u + v * v * .8) / 1.8
            a = ks * min(1., max(0., (r2 - .22) / .6)) if ks > 0 else 0.
            n0 = min(im[y, x, 0], min(im[y, x, 1], im[y, x, 2])) / (max(im[y, x, 0], max(im[y, x, 1], im[y, x, 2])) + 1e-6)   # whites keep their light under the sky's falloff
            m = ex * (g + (1 - g) * n0) * 2.0 ** (-vig * r2 ** 1.4)
            c0 = ((im[y, x, 0] * (1 - a) + soft[y, x, 0] * a) + bloom[y, x, 0] * kb + hal[y, x] * kh) * m
            c1 = ((im[y, x, 1] * (1 - a) + soft[y, x, 1] * a) + bloom[y, x, 1] * kb + hal[y, x] * kh * .22) * m
            c2 = ((im[y, x, 2] * (1 - a) + soft[y, x, 2] * a) + bloom[y, x, 2] * kb + hal[y, x] * kh * .05)* m
            # cyan leans to blue, so the morning is clean and not teal; greens and whites stay
            if teal > 0 and c2 > c1 * .9 and c1 > c0:
                q = (c1 - c0) / (c2 + 1e-6) * min(1., (c2 / (c1 + 1e-6) - .9) / .25); c1 -= teal * .30 * q * (c1 - c0); c0 += teal * .10 * q * (c1 - c0)
            Y = .2126 * c0 + .7152 * c1 + .0722 * c2 + 1e-6
            # contrast: mostly on luminance, so the toy colours keep their hue; it eases off above white
            e = con if Y < piv else 1 + (con - 1) * piv / Y * 1.6 if Y > piv * 1.6 else con
            k = (Y / piv) ** (e - 1) if Y < piv else (1 + (con - 1) * .32 * (1 - .85 * gold) * math.log(Y / piv) / (1 + .9 * math.log(Y / piv)))
            c0 *= k; c1 *= k; c2 *= k; Y *= k
            # shadows cool, highlights warm
            t = min(1., Y / .5); sh = (1 - t) ** 3 * warm; hi = t * t * warm
            c0 *= 1 - .10 * sh + .045 * hi; c1 *= 1 - .015 * sh + .008 * hi; c2 *= 1 + .16 * sh - .06 * hi
            # golden hour: violet weight in the shadows, gold on top. Full colours (the cars) keep theirs
            if vio > 0 or gold > 0:
                hi3 = max(c0, max(c1, c2)); cs = (hi3 - min(c0, min(c1, c2))) / (hi3 + 1e-6); free = 1 - .75 * min(1., max(0., (cs - .45) / .35))
                if c1 < c0 * .62 and c0 > c2 * .55: q = 1 + .45 * min(1., max(0., (cs - .5) / .25)) * max(0., 1 - Y / .22) * vio; c0 *= q; c1 *= q; c2 *= q; Y *= q      # red and purple cars stay readable against the light
                sh = max(0., 1 - Y / .22); sh = sh * sh * vio * free; hi = min(1., max(0., (Y - .16) / .5)) * gold * free
                c0 *= (1 - .10 * sh) * (1 + .07 * hi); c1 *= (1 - .16 * sh) * (1 + .005 * hi); c2 *= (1 + .20 * sh) * (1 - .17 * hi)
            # saturation backs off where a colour is already full or nearly white
            hi3 = max(c0, max(c1, c2)); lo3 = min(c0, min(c1, c2)); cs = (hi3 - lo3) / (hi3 + 1e-6)
            s = 1 + (sat - 1) * (1.6 - cs) * (1 - .6 * min(1., Y))
            im[y, x, 0] = max(0., Y + (c0 - Y) * s); im[y, x, 1] = max(0., Y + (c1 - Y) * s); im[y, x, 2] = max(0., Y + (c2 - Y) * s)

@njit(parallel=True, cache=True, fastmath=True)
def print_px(im, noise, ox, oy, amp, out):
    """Linear to 16-bit display code: a soft shoulder instead of a clip, then grain, strongest in the mid tones."""
    H, W = im.shape[0], im.shape[1]; N = noise.shape[0]
    a = .70
    for y in prange(H):
        for x in range(W):
            # a colour over full scale runs to white the way film does
            top = max(im[y, x, 0], max(im[y, x, 1], im[y, x, 2])); w = min(1., max(0., (top - 1.) / 3.)) * .75
            q = noise[(y + oy) % N, (x + ox) % N]
            t = (top - a) / (1 - a); ts = a + (1 - a) * (1 - math.exp(-t - .22 * t * t)) if top > a else top      # leaves the straight line without a kink: a kink draws a ring round the sun
            for c in range(3):
                l = im[y, x, c]; l = l + (top - l) * w * (.45 if c == 2 else 1.); hold = l * ts / (top + 1e-9)
                if l > a: t = (l - a) / (1 - a); l = a + (1 - a) * (1 - math.exp(-t - .22 * t * t))
                l = .68 * hold + .32 * l                       # most of the shoulder keeps the hue: sand stays gold, not lemon
                l = min(1., max(0., l))
                v = 12.92 * l if l <= .0031308 else 1.055 * l ** (1 / 2.4) - .055
                v += amp * (.85 * q[0] + .25 * q[c + 1]) * (.25 + 1.5 * math.sqrt(max(0., v * (1 - v))))
                out[y, x, c] = int(min(1., max(0., v)) * 65535 + .5)

def grain_tile(scale):
    """One seeded tile of soft clumps; every frame reads it from its own offset. Clump size is a share of the frame."""
    n = 1024 if scale <= 1 else 2048; g = np.random.default_rng(7).standard_normal((n, n, 4)).astype(np.float32)
    sig = .62 * max(scale, .7); k = lambda x: cv2.GaussianBlur(x, (0, 0), sig, borderType=cv2.BORDER_WRAP if False else cv2.BORDER_REFLECT)
    g = k(g) - .35 * k(k(g)); return (g / g.std()).astype(np.float32)

def glow(im, H, W):
    """What the lens adds: light over the knee spread in three widths, and the red halation ring close in."""
    s = cv2.resize(im, (480, 270), interpolation=cv2.INTER_AREA); m = s.max(2, keepdims=True)
    hot = s * np.clip((m - .62) / .38, 0, 1) ** 2 * (1 + .6 * np.clip((m - .9) / .12, 0, 1))
    b = .5 * cv2.GaussianBlur(hot, (0, 0), 2.2) + .32 * cv2.GaussianBlur(hot, (0, 0), 9) + .18 * cv2.GaussianBlur(hot, (0, 0), 34)
    h = cv2.GaussianBlur(hot.max(2), (0, 0), 1.6)
    up = lambda x: cv2.resize(x.astype(np.float32), (W, H), interpolation=cv2.INTER_LINEAR)
    return up(b), up(h)

def warp(im, k=1., dx=0., dy=0., border=cv2.BORDER_REFLECT):
    H, W = im.shape[:2]
    return cv2.warpAffine(im, np.float32([[k, 0, (1 - k) * W / 2 + dx], [0, k, (1 - k) * H / 2 + dy]]), (W, H), flags=cv2.INTER_LINEAR, borderMode=border)

def streak(im, amount, axis):
    """Directional smear, amount as a share of the frame width; axis 'x' or 'z' (zoom)."""
    H, W = im.shape[:2]; n = 14; out = np.zeros_like(im)
    for i in range(n):
        t = (i + .5) / n - .5
        out += warp(im, 1 + max(0, t + .5) * amount) if axis == 'z' else warp(im, 1, t * amount * W)
    return out / n

# ---------------------------------------------------------------- type
SPR = {}
def sprite(t, scale):
    """A word as an object: a face with a rounded edge and an extruded side, premultiplied linear RGBA + the face's cover."""
    key = (t['sprite'], scale)
    if key in SPR: return SPR[key]
    a = cv2.imread(f"{CUT}/type/{t['sprite']}.png", cv2.IMREAD_UNCHANGED)[..., 3].astype(np.float32) / 255
    ys, xs = np.nonzero(a > .02); pad = 90
    x0, x1, y0, y1 = max(0, xs.min() - pad), min(3840, xs.max() + pad), max(0, ys.min() - pad), min(2160, ys.max() + pad)
    a = a[y0:y1, x0:x1]; big = ys.max() - ys.min() > 250; h = ys.max() - ys.min()
    logo = t['sprite'].startswith('logo')
    face, side = rgb(t.get('face', '#ffffff')), rgb(t.get('side', INK))
    bev = (15 if logo else 11) if big else 4
    dist = cv2.distanceTransform((a > .5).astype(np.uint8), cv2.DIST_L2, 5); hgt = cv2.GaussianBlur(np.sqrt(np.clip(1 - (1 - np.clip(dist / bev, 0, 1)) ** 2, 0, 1)).astype(np.float32) * bev, (0, 0), 2.2)
    gx, gy = cv2.Sobel(hgt, cv2.CV_32F, 1, 0, scale=1 / 8), cv2.Sobel(hgt, cv2.CV_32F, 0, 1, scale=1 / 8)
    nz = 1 / np.sqrt(gx * gx + gy * gy + 1); lit = (-gx * -.45 + -gy * -.75 + .6) * nz                      # light from the upper left
    v = np.clip((np.arange(a.shape[0]) - (ys.min() - y0)) / max(1, h), 0, 1)[:, None]
    shade = np.clip(.58 + .72 * lit, .35, 1.6) * (1.06 - .20 * v)
    F = face[None, None] * shade[..., None] + np.clip(lit - .92, 0, 1)[..., None] * (.5 if logo else .25)
    # the side: the same outline pushed down and away, dark at the bottom
    depth = (34 if logo else 22) if big else 9; ex = np.zeros_like(a); exs = np.zeros_like(a)
    for i in range(depth, 0, -1):
        m = cv2.warpAffine(a, np.float32([[1, 0, i * .28], [0, 1, i]]), a.shape[::-1], flags=cv2.INTER_LINEAR); q = 1.25 - .75 * i / depth; exs = exs * (1 - m) + q * m; ex = np.maximum(ex, m)
    S = side[None, None] * exs[..., None]
    A = np.maximum(a, ex); col = F * a[..., None] + S * (1 - a[..., None])
    out = np.dstack([col, A, a]).astype(np.float32)
    if scale != 2: out = cv2.resize(out, None, fx=scale / 2, fy=scale / 2, interpolation=cv2.INTER_AREA)
    # where the sprite's canvas centre sits in the frame: the word's own middle on xy, a logo part keeps the shared canvas
    c = (np.array([(x0 + x1) / 2, (y0 + y1) / 2]) - (np.array([1920, 1080]) if logo else np.array([(xs.min() + xs.max()) / 2, (ys.min() + ys.max()) / 2]))) * scale / 2
    SPR[key] = (out, c); return SPR[key]

def pose(t, f):
    """scale, dx, dy (px at 3840), opacity at film time f (fractional) inside the shot"""
    a = t['arrive']; n = f - a; k = 1 + t['drift'] * max(0, n) / 60; dx = dy = 0.; o = 1.
    if t['how'] == 'slam':
        L = 6                                       # falls from in front of the lens, lands on `arrive`, gives a little, settles
        if n < 0: q = max(0, (n + L) / L); k = 1 + t.get('fall', 3.2) * (1 - q ** 2.2); o = smooth((n + L) / 2.5)
        else: k *= 1 - .035 * math.sin(min(1, n / 7) * math.pi) * math.exp(-n / 5)
        if n < -L: o = 0
    elif t['how'] in ('left', 'right'):
        L, sg = 7, -1 if t['how'] == 'left' else 1
        if n < 0: q = (n + L) / L; dx = sg * 2600 * (1 - max(0, q)) ** 2.4 ; o = smooth((n + L) / 3)
        dx += sg * 26 * (1 - math.exp(-max(0, n) / 30)) if n > 0 else 0
        if n < -L: o = 0
    else:
        L = 12; q = min(1, max(0, (n + L) / L)); e = 1 - (1 - q) ** 3; dy = 70 * (1 - e); o = smooth(q * 1.3)
    return k, dx, dy, o

def titles(im, s, f, scale, sx, sy):
    H, W = im.shape[:2]; layer = np.zeros((H, W, 5), np.float32)
    for t in TITLES[s['id']]:
        spr, c = sprite(t, scale); h, w = spr.shape[:2]
        ps = [pose(t, f + i / 48 * .7) for i in range(49)]                                          # the shutter
        if max(p[3] for p in ps) <= 0: continue
        move = max(abs(ps[0][0] - ps[-1][0]) * W / 2, abs(ps[0][1] - ps[-1][1]), abs(ps[0][2] - ps[-1][2])); still = move < 1.2
        if still: ps = ps[:1]
        elif move < 40: ps = ps[::4]
        acc = np.zeros((H, W, 5), np.float32)
        for k, dx, dy, o in ps:
            if o <= 0: continue
            px, py = (t['xy'][0] + dx) * scale / 2 + sx, (t['xy'][1] + dy) * scale / 2 + sy
            M = np.float32([[k, 0, px + c[0] * k - w / 2 * k], [0, k, py + c[1] * k - h / 2 * k]])
            for ch in ((0, 3), (3, 5)): acc[..., ch[0]:ch[1]] += cv2.warpAffine(spr[..., ch[0]:ch[1]], M, (W, H), flags=cv2.INTER_LINEAR).reshape(H, W, -1) * o
        acc /= len(ps)
        if 'sweep' in t:                                                                                  # a bar of light crosses the faces once
            a, n = t['sweep']; q = (f - a) / n
            if 0 <= q <= 1:
                X = (np.arange(W)[None] + (np.arange(H)[:, None] - H * .36) * .45) / W; d = (X - (-.05 + 1.15 * q)) / .055
                acc[..., :3] += (np.exp(-d * d) * 1.2 * acc[..., 4])[..., None] * np.float32([1., .93, .8])
        inv = 1 - acc[..., 3:4]; layer = np.concatenate([layer[..., :3] * inv + acc[..., :3], layer[..., 3:4] * inv + acc[..., 3:4], layer[..., 4:] * inv + acc[..., 4:]], 2)
    if layer[..., 3].max() <= 0: return im
    # the words sit in the picture: they shade what is behind them and throw their own light on it
    q = W // 480; lo = cv2.resize(layer, (480, 270), interpolation=cv2.INTER_AREA); up = lambda x: cv2.resize(x, (W, H), interpolation=cv2.INTER_LINEAR).reshape(H, W, -1)
    d0, st = TITLE_DIM.get(s['id'], (0, 0)); dim = st * smooth((f - d0 + 5) / 6)
    shadow = np.clip(1.15 * cv2.GaussianBlur(warp(lo[..., 3], 1, 1, 4, cv2.BORDER_CONSTANT), (0, 0), 4) , 0, 1) * .55 + np.clip(1.4 * cv2.GaussianBlur(lo[..., 3], (0, 0), 24), 0, 1) * .35
    light = lo[..., :3] * lo[..., 4:]; light = .04 * cv2.GaussianBlur(light, (0, 0), 3) + .07 * cv2.GaussianBlur(light, (0, 0), 14) + .06 * cv2.GaussianBlur(light, (0, 0), 46)
    im = im * (1 - up(shadow.astype(np.float32))) * 2 ** -dim + up(light.astype(np.float32))
    return im * (1 - layer[..., 3:4]) + layer[..., :3]

# ---------------------------------------------------------------- one frame
TELE = {}
def tele(s):
    """Race second of every frame, from the film camera's telemetry."""
    if s['id'] not in TELE:
        try: TELE[s['id']] = [x['t'] for x in json.load(open(f"{FILM}/out/{ALIAS.get(s['id'], s['id'])}.json"))['frames']]
        except (OSError, ValueError, KeyError): TELE[s['id']] = []
    return TELE[s['id']]
def when(s, h):
    return next((i for i, t in enumerate(tele(s)) if t >= h['t'] - 1e-3), h['at']) if 't' in h else h['at']

PX = {}
def px(s):
    """Where cars, sun, rocket and blast are in every frame: {name: [x, y, unit]}, shares of the frame."""
    if s['id'] not in PX:
        try: PX[s['id']] = [x.get('px') or {} for x in json.load(open(f"{FILM}/out/{ALIAS.get(s['id'], s['id'])}.json"))['frames']]
        except (OSError, ValueError, KeyError): PX[s['id']] = []
    return PX[s['id']]
CARS = ('mia', 'theo', 'ava', 'leo')
at = lambda P, f, k: (P[f].get(k) or [0, 0, 0]) if 0 <= f < len(P) else [0, 0, 0]

def effects(im, s, f):
    """Fire, smoke and dust on a clean plate, all of it from the shot's own tracks and matte."""
    id_, P = s['id'], px(s); H, W = im.shape[:2]
    if f >= len(P): return im
    if id_ == 'c3':                                                 # the truck comes down on Mia: dust from under the tyre
        h = when(s, HITS['c3'][0]); m = at(P, f, 'mia'); e = f - h
        if 0 <= e < 26 and m[2] > 0: F.dust(im, m, e, 31, floor=-.22, thin=.6, day=True, size=.42, life=20)
        return im
    solid = pick(sources(s, '-m'), f) if os.path.isdir(folder(s) + '-m') else None
    if not solid: return im                                          # not a clean plate: the game's own fire is in it
    solid = load(solid, W, H); clean = im.copy(); segs = F.segments(P); day = id_ not in LAST_LAP
    if solid is None: solid = clean
    sun = at(P, f, 'sun'); ahead = sun != [0, 0, 0] and -.5 < sun[0] < 1.5; key = (.45, .55, -.55) if ahead else (.42, .55, .70)
    # the shots it burns in
    lit = IGNITE.get(id_, -99); noz, nose = at(P, f, 'nozzle'), at(P, f, 'nose')
    if f >= lit and noz[2] > 0 and nose[2] > 0 and not (id_ == 'd6' and segs and f >= segs[0][0]):
        near = min(CARS, key=lambda c: abs(at(P, f, c)[0] - noz[0]) / (at(P, f, c)[2] + .01)); c = at(P, f, near)
        hidden = F.cone(F.matte(clean, solid), noz) < .25                                                              # the game's own cone does not show there: a car stands in front of it
        F.jet(im, noz, nose, f, s['start'], F.ahead(clean, None, noz, 0, c, c[2]) if hidden and c[2] > noz[2] * 1.02 and c[2] < 2.5 else None, f - lit, ahead, day, .62 if id_ == 'x6' else 1.)                   # x6 looks straight into the nozzle: a full flame would hide the rocket
    if id_[0] == 'x': F.embers(im, clean, solid, noz)
    old = CARRY.get(id_)
    if old:                                                          # its smoke still stands here
        Q = px(SHOTS[old]); q = F.segments(Q)
        if q and segs:
            e = SHOTS[old]['frames'] - q[0][0] + f; b = at(P, f, 'blast'); l = segs[0][1]
            if f > l and l: v = [2 * (x - y) for x, y in zip(P[l]['blast'][:3], P[l - 2]['blast'][:3])] if l > 1 else [0, 0, 0]; b = [x + y * (f - l) / 4 for x, y in zip(P[l]['blast'][:3], v)]
            thin = .6 * (1 - smooth((f - 2) / 13)); t = at(P, f, 'theo')
            if thin > .01 and b[2] > 0: F.blast(im, b, e, 1280, float(np.median([p['blast'][2] for p in P[:l + 1]])), key, F.ahead(im, None, b, 0, t, t[2]) if t[2] > 0 else None, -.3, thin, at(P, f, 'mia') if at(P, f, 'mia')[2] > 0 else None)
        return im
    for a, z in segs:
        if not a <= f <= z + 4: continue
        b = P[min(f, z)]['blast']; e = f - a; ref = float(np.median([P[k]['blast'][2] for k in range(a, min(z, a + 12) + 1)]))
        if f > z:
            if z > a: v = [x - y for x, y in zip(P[z]['blast'][:3], P[z - 1]['blast'][:3])]; b = [x + y * (f - z) for x, y in zip(b[:3], v)]
        c = min((at(P, a, c) for c in CARS if at(P, a, c)[2] > 0), key=lambda c: abs(c[0] - b[0]) / c[2] + abs(c[1] - b[1]) / c[2], default=[0, 0, 0]); name = next((k for k in CARS if at(P, a, k) == c), 'theo'); c = at(P, f, name)
        floor = -min(.42, max(.22, (at(P, a, name)[1] - P[a]['blast'][1]) / P[a]['blast'][2])); m = F.matte(clean, solid)
        mask = F.ahead(clean, m, b, .36 * b[2], c, c[2]) if c[2] > 0 else None
        dark = {0: .40, 1: .36, 2: .70, 3: .88} if id_ == 'd6' else {0: .62, 1: .8}
        im *= dark.get(e, 1.)
        F.blast(im, b, e, s['start'] + a, ref, key, mask, floor, 1 - .5 * smooth((e - 17) / 13) if id_ == 'd6' else 1., speed=1. if id_ == 'd6' else 1.7, day=day, over=m)
        if id_ == 'd6' and e == 1: im *= .8                           # the eye shuts for one frame
    return im

def red(im):
    """Lifts the dark pure reds and turns them off orange; the lit phone screen, the TV and the skin of everything else stay."""
    r, o = im[..., 0], np.maximum(im[..., 1], im[..., 2]); ramp = lambda x: (lambda t: t * t * (3 - 2 * t))(np.clip(x, 0, 1))
    m = ramp((1 - o / (r + 1e-4) - .72) / .2) * (1 - ramp((r - .28) / .35)); out = im * (1 + .5 * m)[..., None]; out[..., 1] -= .10 * m * out[..., 1]; out[..., 2] += .020 * m * out[..., 0]
    return out

def sunglow(im, s, f):
    """The low sun spreads in the lens while its disc can be seen."""
    x, y, _ = at(px(s), f, 'sun'); H, W = im.shape[:2]
    if not (0 < x < 1 and 0 < y < 1): return im
    r = max(2, int(.022 * H)); cx, cy = int(x * W), int(y * H); disc = im[max(0, cy - r):cy + r, max(0, cx - r):cx + r].min(2); seen = float((disc > .72).mean()) if disc.size else 0.
    if seen < .05: return im
    Y, X = np.ogrid[0:H, 0:W]; d = np.sqrt((X - x * W) ** 2 + (Y - y * H) ** 2).astype(np.float32) / H; g = (.16 * np.exp(-(d / .12) ** 1.2) + .05 * np.exp(-d / .42)) * min(1., seen * 1.3)
    return im + g[..., None].astype(np.float32) * np.float32([1., .62, .26])

def frame(n, scale, tile, raw=False):
    """Film frame n, finished, uint16 RGB."""
    W, H = round(1920 * scale), round(1080 * scale); s = next(s for s in EDIT['shots'] if s['start'] <= n < s['start'] + s['frames']); f = n - s['start']; id_ = s['id']
    out = np.zeros((H, W, 3), np.uint16)
    if s['kind'] == 'black': return out
    p = pick(sources(s), f); im = load(p, W, H) if p else None; real = im is not None
    if not real: im = slate(s, f, W, H)
    if raw: return (np.where(im <= .0031308, im * 12.92, 1.055 * np.maximum(im, 1e-9) ** (1 / 2.4) - .055).clip(0, 1) * 65535).astype(np.uint16)
    g = {**(ROOM if s['kind'] != 'game' else GOLD if id_ in LAST_LAP else GAME), **GRADE.get(id_, {})}
    if id_ == 'b5':                                  # the push into the TV hands over to the game: same picture, same grade
        k = smooth((f - (s['frames'] - 12)) / 11); gg = {**GAME, **GRADE.get('b6', {})}; g = {q: g[q] * (1 - k) + gg[q] * k for q in g}
        plate = f"{FILM}/plates/tv/b5/{f:05d}.jpg"
        if real and f == s['frames'] - 1 and os.path.exists(plate) and (b := load(plate, W, H)) is not None: im = b     # the last frame is the TV's picture itself; hard cut on GO
    if real and id_ in GLOVE: im = red(im)
    if real and s['kind'] == 'game':
        im = effects(im, s, f)
        if g['sun']: im = sunglow(im, s, f)
        if id_ in HAZE: h = HAZE[id_]; h = h[0] + (h[1] - h[0]) * f / s['frames']; im = im * (1 - h) + h * np.float32([.62, .40, .30])
    # impact
    gain = 1.; dx = dy = 0.; zoom = 1.; split = 0.
    for h in HITS.get(id_, []):
        e = f - when(s, h)
        if e < 0: continue
        if e < len(h.get('flash', [])): gain *= h['flash'][e]
        A = h.get('shake', 0) * scale * math.exp(-e / 5.5)
        if A > .15 * scale: dx += A * math.sin(e * 2.9 + 1.2) ; dy += A * math.sin(e * 3.7 + 2.0) * .8; zoom += 2.2 * A / H
        if 'sway' in h and 2 <= e < 12: q = (e - 2) / 10; w = h['sway'] * scale * math.sin(q * 2 * math.pi) * (1 - q) ** 1.2; dx += w; dy += .5 * w; zoom += 1.4 * h['sway'] * scale / H * math.sin(q * math.pi)
        split += h.get('split', 0) * [1, .6, .3][e] if e < 3 else 0
    if real and id_ in PUNCH: zoom += PUNCH[id_] * (1 - smooth(f / 4)) + .012 * f / s['frames']
    if zoom != 1 or dx or dy or split:
        im = np.dstack([warp(im[..., c], zoom + split * (1 - c), dx, dy) for c in range(3)]) if split else warp(im, zoom, dx, dy)
    ids = [x['id'] for x in EDIT['shots']]; i = ids.index(id_)
    if real and f == s['frames'] - 1 and (id_, ids[min(i + 1, len(ids) - 1)]) in WHIP: im = streak(im, .05, 'x')
    if real and f == 0 and i and (ids[i - 1], id_) in WHIP: im = streak(im, .015, 'x')           # the new picture opens almost sharp
    if real:
        im = np.ascontiguousarray(im, np.float32); bl, ha = glow(im * min(gain, 1.25), H, W)
        so = cv2.resize(cv2.GaussianBlur(cv2.resize(im, (W // 2, H // 2), interpolation=cv2.INTER_AREA), (0, 0), 1.7 * max(scale, .5)), (W, H), interpolation=cv2.INTER_LINEAR) if g['soft'] else im
        grade_px(im, bl, ha, so, (2. ** g['exp'] * gain, g['con'], g['sat'], g['warm'], g['sky'], g['vig'], g['bloom'], g['hal'], g['soft'], g['teal'], g['vio'], g['gold']))
    if id_ in TITLES: im = titles(im, s, f, scale, dx * .6, dy * .6)
    if id_ in FADE_IN: im = im * smooth((f + 1) / FADE_IN[id_]) ** 1.5
    if id_ in FADE_OUT: im = im * smooth((s['frames'] - 1 - f) / FADE_OUT[id_]) ** 1.5
    r = np.random.default_rng(n)
    print_px(np.ascontiguousarray(im, np.float32), tile, int(r.integers(tile.shape[0])), int(r.integers(tile.shape[0])), .0092 * g['grain'], out)
    return out

# ---------------------------------------------------------------- the film
TAGS = '-color_primaries bt709 -color_trc bt709 -colorspace bt709 -color_range tv'.split()
CODE = hashlib.sha1(open(__file__, 'rb').read() + open(F.__file__, 'rb').read() + b''.join(open(p, 'rb').read() for p in sorted(glob.glob(f'{CUT}/type/*.png')))).hexdigest()

def segment(job):
    """Frames a..b of one shot as ProRes 422 HQ. Returns (path, what was missing)."""
    id_, a, b, scale, threads = job; s = SHOTS[id_]; src = sources(s)
    miss = 0 if s['kind'] == 'black' else sum((f - s['start']) not in src for f in range(a, b))
    stat = [(p, os.stat(p).st_mtime_ns) for p in [*src.values(), *sources(s, '-m').values()]] + [(p, os.stat(p).st_mtime_ns) for p in [f'{FILM}/out/{i}.json' for i in (id_, CARRY.get(id_)) if i] + (sorted(glob.glob(f'{FILM}/plates/tv/b5/*')) if id_ == 'b5' else []) if os.path.exists(p)]
    key = hashlib.sha1(json.dumps([CODE, s, a, b, scale, stat]).encode()).hexdigest()[:12]; out = f'{CUT}/seg/{id_}-{a}-{b}-{scale}-{key}.mov'
    if os.path.exists(out): return out, miss
    numba.set_num_threads(threads); cv2.setNumThreads(threads); tile = grain_tile(scale); tmp = f'{out}.{os.getpid()}.mov'
    ff = subprocess.Popen(['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb48le', '-s', f'{round(1920 * scale)}x{round(1080 * scale)}', '-r', str(FPS), '-i', '-', '-vf', 'scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int+bicubic,format=yuv422p10le,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv',
                           '-c:v', 'prores_ks', '-profile:v', '3', '-vendor', 'apl0', '-threads', str(threads), *TAGS, '-video_track_timescale', '24000', tmp], stdin=subprocess.PIPE)
    for n in range(a, b): ff.stdin.write(frame(n, scale, tile).tobytes())
    ff.stdin.close()
    if ff.wait(): raise SystemExit(f'ffmpeg failed on {id_}')
    for old in glob.glob(f'{CUT}/seg/{id_}-{a}-{b}-{scale}-*.mov'):
        if old != out and '.mov.' not in old[len(CUT):]: os.remove(old)
    os.replace(tmp, out); print(f'  {id_} {b - a} frames', flush=True); return out, miss

def main():
    ap = argparse.ArgumentParser(); ap.add_argument('--scale', type=float, default=1); ap.add_argument('--range'); ap.add_argument('--shots'); ap.add_argument('--jobs', type=int, default=3); ap.add_argument('--threads', type=int, default=3)
    ap.add_argument('--master', action='store_true'); ap.add_argument('--mono51', action='store_true'); ap.add_argument('--strict', action='store_true'); ap.add_argument('--out', default=f'{CUT}/trailer.mp4'); ap.add_argument('--still'); ap.add_argument('--before', action='store_true'); ap.add_argument('--as', dest='take', default=''); o = ap.parse_args()
    if not all(os.path.exists(f"{CUT}/type/{t['sprite']}.png") for T in TITLES.values() for t in T): subprocess.run(['node', f'{CUT}/type.mjs'], check=True, cwd=ROOT)
    os.makedirs(f'{CUT}/seg', exist_ok=True); os.makedirs(f'{CUT}/still', exist_ok=True)
    ALIAS.update(x.split('=') for x in o.take.split(',') if x)
    if o.still:
        tile = grain_tile(o.scale)
        for n in map(int, o.still.split(',')):
            im = frame(n, o.scale, tile); im = np.hstack([frame(n, o.scale, tile, True), im]) if o.before else im; cv2.imwrite(f'{CUT}/still/{n:05d}.png', (im[..., ::-1] / 257).round().astype(np.uint8)); print(f'{CUT}/still/{n:05d}.png')
        return
    a, b = map(int, o.range.split(':')) if o.range else (0, EDIT['total'])
    jobs = [(s['id'], max(a, s['start']), min(b, s['start'] + s['frames']), o.scale, o.threads) for s in EDIT['shots'] if s['start'] < b and s['start'] + s['frames'] > a and (not o.shots or s['id'] in o.shots.split(','))]
    if o.strict and (bad := [i for i, x, y, *_ in jobs if SHOTS[i]['kind'] != 'black' and any((f - SHOTS[i]['start']) not in sources(SHOTS[i]) for f in range(x, y))]): sys.exit('missing or short: ' + ' '.join(bad))
    with ProcessPoolExecutor(o.jobs) as ex: segs = list(ex.map(segment, jobs))
    base = os.path.splitext(o.out)[0]; lst = f'{base}.{os.getpid()}.txt'; open(lst, 'w').writelines(f"file '{p}'\n" for p, _ in segs)
    wav = f'{FILM}/sound/stereo.wav'; sound = os.path.exists(wav) and not (o.shots and len(jobs) > 1 and any(x[2] != y[1] for x, y in zip(jobs, jobs[1:])))
    dur = sum(y - x for _, x, y, *_ in jobs) / FPS; ins = ['-f', 'concat', '-safe', '0', '-i', lst] + (['-ss', str(jobs[0][1] / FPS), '-t', str(dur), '-i', wav, '-map', '0:v', '-map', '1:a'] if sound else [])
    run = lambda *x: subprocess.run(['ffmpeg', '-v', 'error', '-y', *ins, *x], check=True)
    # Apple's AAC, a hair down: ffmpeg's own overshoots the master's true peak by 1 dB. Only with sound
    run('-vf', 'scale=in_color_matrix=bt709:out_color_matrix=bt709:flags=accurate_rnd+bicubic+full_chroma_inp,format=yuv420p', '-c:v', 'libx264', '-profile:v', 'high', '-preset', 'slow' if o.scale >= 1 else 'veryfast', '-crf', '16', '-x264-params', 'aq-mode=3:deblock=-1,-1:colorprim=bt709:transfer=bt709:colormatrix=bt709', *TAGS, '-af', 'volume=-0.3dB', '-c:a', 'aac_at', '-b:a', '320k', '-movflags', '+faststart', o.out)
    around = f'{FILM}/sound/surround51.wav'; six = sound and os.path.exists(around); cut51 = ['-ss', str(jobs[0][1] / FPS), '-t', str(dur), '-i', around]
    if (o.master or o.mono51) and not six: print('NO 5.1: sound/surround51.wav is missing')
    if o.master:
        pic, two = ['-f', 'concat', '-safe', '0', '-i', lst], ['-ss', str(jobs[0][1] / FPS), '-t', str(dur), '-i', wav]
        ins = [*pic, *cut51, *two, '-map', '0:v', '-map', '1:a', '-map', '2:a', '-filter:a:0', 'aformat=channel_layouts=5.1(side)', '-metadata:s:a:0', 'title=5.1 L R C LFE Ls Rs', '-metadata:s:a:1', 'title=Stereo', '-disposition:a:0', 'default', '-disposition:a:1', '0'] if six else [*pic, *two, '-map', '0:v', '-map', '1:a'] if sound else pic
        subprocess.run(['ffmpeg', '-v', 'error', '-y', *ins, '-c:v', 'copy', '-c:a', 'pcm_s24le', '-ar', '48000', *TAGS, base + '.mov'], check=True)
    if o.mono51 and six:
        for i, ch in enumerate('L R C LFE Ls Rs'.split()): subprocess.run(['ffmpeg', '-v', 'error', '-y', *cut51, '-af', f'pan=mono|c0=c{i}', '-c:a', 'pcm_s24le', '-ar', '48000', f'{base}.{ch}.wav'], check=True)
    os.remove(lst); print(o.out, f'{dur:.2f} s', 'with sound' if sound else 'SILENT: no sound/stereo.wav')
    if bad := [f'{j[0]}({m}/{j[2] - j[1]})' for j, (_, m) in zip(jobs, segs) if m]: print('NOT FINAL, frames missing:', ' '.join(bad))
if __name__ == '__main__': main()
