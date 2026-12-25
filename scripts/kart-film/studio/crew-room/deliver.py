# Sound, titles, poster and clip.json of the room crew's clips.   python3 scratch/studio/crew-room/deliver.py <id>... [--sound]
# The picture comes from assemble.py. --sound renders the game's mix again (kept in crew-room/sound/).
import sys, os, json, subprocess, shutil, wave
import cv2, numpy as np
from weak import WEAK
C = os.path.dirname(os.path.abspath(__file__)); S = os.path.dirname(C); ROOT = os.path.abspath(S + '/../..'); T = S + '/titles'
FPS = 60; SPF = 800
def read(p):
    with wave.open(p) as f: return np.frombuffer(f.readframes(f.getnframes()), '<i2').reshape(-1, 2).astype(np.float64)
def game(track, seed, at, frames, seats, tv=False):
    """The game's own mix of these seconds; tv: out of the TV's speakers."""
    d = C + '/sound'; os.makedirs(d, exist_ok=True); p = f"{d}/{track}-{seed}-{at:.4f}-{frames}-{seats.replace(',', '')}.wav"
    if '--sound' in sys.argv or not os.path.exists(p):
        subprocess.run(['node', S + '/gamesound.mjs', '--track', track, '--seed', str(seed), '--at', f'{at:.5f}', '--seconds', f'{frames / 60:.5f}', '--seats', seats, '--out', p], check=True, cwd=ROOT, stdout=subprocess.DEVNULL)
    if tv:
        q = p[:-4] + '-tv.wav'; subprocess.run([sys.executable, S + '/tvsound.py', p, q], check=True); p = q
    x = read(p); n = frames * SPF; return np.vstack([x, np.zeros((max(0, n - len(x)), 2))])[:n]
CALLS = []
def seg(*a, tv=None):
    """tv None: straight; True: from the TV; (f0, f1): from straight to the TV between these frames"""
    track, seed, at, frames, seats = a; CALLS.append(f"node scratch/studio/gamesound.mjs --track {track} --seed {seed} --at {at:.4f} --seconds {frames / 60:.4f} --seats {seats}" + ('' if tv is None else ' then tvsound.py' if tv is True else f' faded into its tvsound.py from {tv[0] / 60:.2f} to {tv[1] / 60:.2f} s'))
    if tv is None or tv is True: return game(*a, tv=bool(tv))
    x, y = game(*a), game(*a, tv=True); k = np.clip((np.arange(len(x)) / SPF - tv[0]) / (tv[1] - tv[0]), 0, 1)[:, None]; k = k * k * (3 - 2 * k); return x * (1 - k) + y * k
def joined(frames, at):
    """The lobby is silent but for the join sound, out of the TV."""
    p = f'{C}/sound/join-{frames}-{at}.wav'; q = p[:-4] + '-tv.wav'; c = f'node scratch/studio/gamesound.mjs --seconds {frames / 60:.4f} --cues join@{at / 60:.4f}'; CALLS.append(c + ' then tvsound.py')
    if '--sound' in sys.argv or not os.path.exists(q): subprocess.run([*c.split(), '--out', p], check=True, cwd=ROOT, stdout=subprocess.DEVNULL); subprocess.run([sys.executable, S + '/tvsound.py', p, q], check=True)
    x = read(q); return np.vstack([x, np.zeros((max(0, frames * SPF - len(x)), 2))])[:frames * SPF]
def cut(*parts):
    """Hard cuts, 8 ms soft at each side so that nothing clicks."""
    n = 384; r = np.linspace(0, 1, n)[:, None]; out = []
    for p in parts: p = p.copy(); p[:n] *= r; p[-n:] *= r[::-1]; out.append(p)
    return np.vstack(out)
hush = lambda frames: np.zeros((frames * SPF, 2))
def split_where(d):
    """The line of three names in three pieces, each word in its final place."""
    a = cv2.imread(T + '/where.png', -1); ink = (a[..., 3] > 235).any(0); xs = np.nonzero(ink)[0]; gaps = [(int(p), int(q)) for p, q in zip(xs, xs[1:]) if q - p > 14]
    big = sorted(gaps, key=lambda g: g[0] - g[1])                                       # around the two dots stand the widest gaps
    dots = [(gaps[i][0], gaps[i + 1][1], gaps[i][1], gaps[i + 1][0]) for i in range(len(gaps) - 1) if gaps[i + 1][0] - gaps[i][1] < 40]
    assert len(dots) == 2, (gaps, dots)
    c = [0, (dots[0][0] + dots[0][2]) // 2, (dots[1][0] + dots[1][2]) // 2, a.shape[1]]
    for n, x0, x1 in zip(('where-1.png', 'where-2.png', 'where-3.png'), c, c[1:]): b = a.copy(); b[:, :x0] = 0; b[:, x1:] = 0; cv2.imwrite(f'{d}/{n}', b)
def move(src, dst, cy, cx=960):
    a = cv2.imread(f'{T}/{src}', -1); ys, xs = np.nonzero(a[..., 3] > 4); M = np.float32([[1, 0, cx - (xs.min() + xs.max()) / 2], [0, 1, cy - (ys.min() + ys.max()) / 2]]).round()
    cv2.imwrite(dst, cv2.warpAffine(a, M, (1920, 1080)))
copy = lambda n: lambda d: shutil.copy(f'{T}/{n}', d)
SRC = 'scratch/studio/crew-room: node plates/src/race.mjs, tv.mjs %s --scale 2, phones.mjs, then farm.sh "%s" (blend.sh hd; "uhd" renders the room at 4K), assemble.py lays the plates into the TV and makes the frames between the keys. '
CLIPS = {
 'together-a': dict(name='One screen becomes four', what='Mia has the whole screen to herself, then four friends share it in the same race, then we see the TV and all four in front of it.', sound=lambda: cut(seg('ribbon', 108, 14.75, 102, '0'), seg('ribbon', 108, 16.45, 246, '0,1,2,3', tv=(58, 126))),
   **{'in': .5}, want=4.9, min=4.2, max=5.3, hit=1.7, titles=[('players.png', 3.0, 5.3)], files=copy('players.png'), poster=292, source=SRC % ('ta1,ta5', 'ta5') + 'Ribbon 108 from 14.75 s (found by crew-triple/hunt1p.mjs: no computer kart near the four); cut at 1.70 s of the clip, the camera leaves the TV at 2.67 s. '),
 'together-b': dict(name='Four different decisions', what='Four friends on one TV, each steering their own kart; Leo presses ITEM and the full picture shows what it did.', sound=lambda: cut(seg('helix', 301, 20.2, 160, '0,1,2,3', tv=True), seg('helix', 301, 20.2 + 160 / 60, 130, '0,1,2,3')),
   **{'in': .4}, want=4.3, min=3.4, max=4.4, hit=2.0, titles=[('players.png', .2, 2.2)], files=copy('players.png'), poster=128, source=SRC % ('tb', 'tb:0:160') + 'Helix 301 from 20.2 s; cut to the full picture at 2.67 s of the clip.'),
 'together-d': dict(name='Out of the TV', what='The full four-player picture, then the camera backs out of the TV into the living room to four pairs of hands.', sound=lambda: seg('tidepool', 3298, 44.01667, 340, '0,1,2,3', tv=(90, 200)),
   **{'in': .55}, want=4.7, min=3.8, max=5.1, hit=None, titles=[('players.png', 2.4, 5.1)], files=copy('players.png'), poster=255, source=SRC % ('td', 'td:90:340') + 'Tidepool 3298 from 44.017 s, on one take with the old opening.'),
 'where-a': dict(name='The three screens', what='The game in a browser window, on Android TV and on Apple TV, each under its own name.', sound=lambda: cut(seg('powder', 856, 18.4, 123, '0'), joined(90, 42), hush(144)),
   **{'in': .5}, want=4.8, min=4.0, max=5.45, hit=2.05, titles=[('where-1.png', .1, 5.45), ('where-2.png', 1.55, 5.45), ('where-3.png', 3.05, 5.45)], files=split_where, poster=180, source=SRC % ('wa1', 'wa2 wa3') + 'The two room stills: blend.sh uhd wa2 wa3 --out crew-room/room/out/uhd, the slow move is made in assemble.py. The TVs show the real lobby: crew-screens/lobby.mjs join-d from frame 168, crew-join/plates/src/lobby.mjs join-b from frame 256; chrome.mjs draws the browser. Cuts at 2.05 and 3.55 s. '),
 'where-b': dict(name='The same game everywhere', what='A race in a browser window; the window becomes the TV, the picture runs on, and the room with four friends opens up.', sound=lambda: seg('ribbon', 1448, 16.0, 330, '0,1,2,3', tv=(80, 190)),
   **{'in': .4}, want=4.5, min=3.7, max=5.1, hit=None, titles=[('where-up.png', .1, 4.4)], files=lambda d: move('where.png', d + '/where-up.png', 138), poster=60, source=SRC % ('wb', 'wb:78:330') + 'Ribbon 1448 from 16.0 s; chrome.mjs draws the browser, assemble.py dissolves it from 1.30 to 1.73 s.'),
 'end-b': dict(name='Leave it on the TV', what='After the race the phones sink towards the table; the TV shows the game\'s name, the wall above it the address.', sound=lambda: hush(380),
   **{'in': .1}, want=4.6, min=4.0, max=6.2, hit=None, titles=[('url-wall.png', .4, 6.2)], files=lambda d: move('url.png', d + '/url-wall.png', 158), poster=36, source=SRC % ('-', 'eb') + 'The TV shows the Apple TV app\'s own start picture (public/assets/shots/tvos/boot-cover.webp), its wordmark a third larger.'),
}
def deliver(id):
    k = CLIPS[id]; d = f'{S}/staged/{id}'; CALLS.clear(); x = k['sound'](); v = json.loads(subprocess.run(['ffprobe', '-v', 'error', '-count_packets', '-show_entries', 'stream=nb_read_packets', '-of', 'json', d + '/v.mp4'], capture_output=True, text=True).stdout); n = int(v['streams'][0]['nb_read_packets'])
    x = x[:n * SPF]; assert len(x) == n * SPF, (len(x) / SPF, n)
    with wave.open(d + '/a.wav', 'wb') as f: f.setnchannels(2); f.setsampwidth(2); f.setframerate(48000); f.writeframes(np.clip(np.round(x), -32768, 32767).astype('<i2').tobytes())
    k['files'](d + '/'.rstrip('/')); subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', d + '/v.mp4', '-vf', f"select='eq(n,{k['poster']})',scale=640:360", '-frames:v', '1', '-update', '1', '-q:v', '2', d + '/poster.jpg'], check=True)
    old = json.load(open(d + '/clip.json')) if os.path.exists(d + '/clip.json') else {}
    j = dict(id=id, slot=id[:-2], name=k['name'], what=k['what'], by='Claude', seconds=round(n / 60, 4), **{q: k[q] for q in ('in', 'want', 'min', 'max', 'hit')}, gain=old.get('gain', 0), titles=[dict(png=p, **{'in': a, 'out': b}) for p, a, b in k['titles']], source=k['source'] + 'Sound: ' + ('; '.join(CALLS) or 'silence'), weak=WEAK[id])
    json.dump(j, open(d + '/clip.json', 'w'), indent=1, ensure_ascii=False); subprocess.run(['node', S + '/check-clip.mjs', id], cwd=ROOT)
if __name__ == '__main__':
    for id in [a for a in sys.argv[1:] if not a.startswith('--')]: deliver(id)
