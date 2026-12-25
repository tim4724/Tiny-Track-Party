"""finish-d out of its parts   python3 scratch/studio/crew-fd/finish.py [--quiet: keep the rendered sound]
Picture: the pieces end to end, no speed change. Sound: the game's own mix of the race, straight over full-frame game pictures, through tvsound.py
whenever the room is in the picture; the race's voices run out softly under the results board."""
import json, os, subprocess, sys, wave, numpy as np
S = 'scratch/studio'; P = f'{S}/parts'; C = f'{S}/crew-fd'; SPF = 800
B = f'python3 {C}/finish.py'
CL = {'finish-d': dict(by='Astra and Claude', name='One rocket, one winner', what="Leo leads, Ava presses ITEM, her rocket spins him just before the arch and she drives past and wins; the board and the two phones say the same.",
  segs=[('finish-d-game', 0, 108, 0), ('finish-d-press', 3, 30, 1), ('finish-d-game', 138, 142, 0), ('finish-d-board', 20, 36, 0), ('finish-d-room', 0, 132, 1)],
  env=[(0, 8), (2.0, 8), (2.1, 0), (9, 0)], fade=(4.6, 5.3),
  in_=.7, want=6.0, min=5.2, max=6.4, hit=208 / 60, poster=234, gain=-1.5,
  weak='The line shot turns the view round from behind the karts to in front of them; both karts are small in it because the whole arch has to fit. Leo is small and dark blue on a dark road while he leads in the first second. The thumb covers the first letter of ITEM at the press. At the shortest length the room lasts about 0.6 s.',
  source='Tangle, race 14033, 110.5 to 115.1 s. Race shots: node scratch/kart/film.mjs scratch/studio/crew-fd/film.mjs --scale 2 --out scratch/studio/crew-fd/out/final, laid into parts by crew-fd/parts.sh. Board, TV and phones: crew-fd/plates/src/race.mjs, tv.mjs, phones.mjs. The room: crew-fd/blend.sh hd press fd (uhd = 4K), then crew-fd/assemble.py finish-d-press and finish-d-room', snd='--track tangle --seed 14033 --at 110.5 --seats 2')}
def rd(p):
    with wave.open(p) as f: return np.frombuffer(f.readframes(f.getnframes()), '<i2').reshape(-1, 2).astype(float)
def wr(p, x):
    with wave.open(p, 'wb') as f: f.setnchannels(2); f.setsampwidth(2); f.setframerate(48000); f.writeframes(np.clip(np.round(x), -32768, 32767).astype('<i2').tobytes())
def make(id):
    c = CL[id]; d = f'{S}/clips/{id}'; os.makedirs(d, exist_ok=True); t = f'{C}/tmp/{id}'; files = [os.path.abspath(f'{P}/{p}/{a + i:05d}.jpg') for p, a, n, _ in c['segs'] for i in range(n)]; n = len(files); sec = n / 60
    for f in files: assert os.path.exists(f), f
    open(t + '.list', 'w').write(''.join(f"file '{f}'\nduration {1 / 60}\n" for f in files))
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-r', '60', '-f', 'concat', '-safe', '0', '-i', t + '.list', '-vf', 'settb=1/60,setpts=N,scale=1280:720:flags=lanczos:in_color_matrix=bt601:in_range=pc:out_color_matrix=bt709:out_range=tv,format=yuv420p,setsar=1,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv',
      '-r', '60', '-frames:v', str(n), '-c:v', 'libx264', '-preset', 'slow', '-crf', '20', '-g', '15', '-keyint_min', '15', '-sc_threshold', '0', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv', '-an', '-movflags', '+faststart', d + '/v.mp4'], check=True)
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', files[c['poster']], '-vf', 'scale=640:360:flags=lanczos', '-q:v', '3', '-update', '1', '-frames:v', '1', d + '/poster.jpg'], check=True)
    call = f"node {S}/gamesound.mjs {c['snd']} --seconds {sec:.4f}"; raw = t + '-game.wav'
    if '--quiet' not in sys.argv: subprocess.run(call.split() + ['--out', raw], check=True, stdout=subprocess.DEVNULL)
    subprocess.run([sys.executable, f'{S}/tvsound.py', raw, t + '-tv.wav'], check=True); x, y = rd(raw)[:n * SPF], rd(t + '-tv.wav')[:n * SPF]
    tv = np.concatenate([np.full(k * SPF, q, float) for _, _, k, q in c['segs']]); m = 480; tv = np.convolve(np.pad(tv, m // 2, 'edge'), np.ones(m + 1) / (m + 1), 'valid')[:n * SPF, None]
    s = np.arange(n * SPF) / 48000; a, b = c['fade']; k = np.clip((s - a) / (b - a), 0, 1); k = (1 - k * k * (3 - 2 * k))[:, None]; g = 10 ** (np.interp(s, *zip(*c['env'])) / 20)[:, None]; wr(d + '/a.wav', (x * (1 - tv) + y * tv) * k * g)
    q = [f'{p} {a}+{k}' for p, a, k, _ in c['segs']]
    json.dump({'id': id, 'slot': 'finish', 'name': c['name'], 'what': c['what'], 'by': c['by'], 'seconds': round(sec, 4), 'in': c['in_'], 'want': c['want'], 'min': c['min'], 'max': c['max'], 'hit': round(c['hit'], 3), 'gain': c.get('gain', 0), 'titles': [],
      'source': f"{c['source']}. Joined by {B} {id} from scratch/studio/parts: {', '.join(q)} (first frame + number). Sound: {call}, through tvsound.py in the room, levels {c['env']} (second, dB), faded out from {a} to {b} s", 'weak': c.get('weak', '')}, open(d + '/clip.json', 'w'), indent=1, ensure_ascii=False)
    print(subprocess.run(['node', f'{S}/check-clip.mjs', id], capture_output=True, text=True).stdout.strip(), sec)
for i in [a for a in sys.argv[1:] if a[0] != '-'] or CL: make(i)
