"""room/out/<id> -> clips/<id>: v.mp4, a.wav, poster.jpg, clip.json, title.   python3 deliver.py <id> [--quiet: keep a.wav]
A frame that is not rendered holds the one before (at first only the even ones are there)."""
import json, os, shutil, subprocess, sys
S = 'scratch/studio'; C = f'{S}/crew-join'; id_ = sys.argv[1]; FR = f'{C}/room/out/{id_}'
B = f'{S}/lock.sh blender blender -b --factory-startup --python-exit-code 1 -P {C}/room/shots.py -- wall uhd {id_} + hands uhd {id_}; python3 {C}/comp.py {id_} --size 3840'; P = f'node {C}/plates/src'
join = lambda t, s: f'{P}/lobby.mjs {id_}; {P}/phones.mjs {id_}; blender ... shots.py -- wall finder; python3 {C}/plates/src/viewfinder.py {id_}; {B}; python3 {C}/deliver.py {id_}. Lobby on {t}, attract race second {s}.'
steer = lambda t, a, w: f'{P}/race.mjs {id_}; {P}/phones.mjs {id_}; {B}; python3 {C}/deliver.py {id_}. {t}, race second {a} on, {w}.'
CL = {
 'join-a': dict(name='Mia joins', what='Mia scans the code on the TV, taps Join race on her phone, and her red kart is in the lobby.', n=400, in_=.35, want=4.7, min=4.2, max=6.0, hit=232 / 60, poster=104,
   titles=[('scan-play', .3, 3.1)], cue=232, source=join('Riptide', 26)),
 'join-b': dict(name='The fourth seat', what='Three friends are in; Leo scans the code, joins, and the last seat fills.', n=400, in_=.2, want=5.0, min=4.3, max=6.2, hit=210 / 60, poster=100,
   titles=[('scan-join', .3, 3.2)], cue=210, source=join('Tidepool', 26)),
 'steer-a': dict(name='One S-bend', what='Mia tilts her phone left, level, right, and her kart follows the bends in the same moment.', n=390, in_=1.0, want=4.5, min=3.4, max=5.3, hit=None, poster=100,
   titles=[('tilt', .3, 4.2)], race=('tidepool', 819, 49.6, 0), source=steer('Tidepool 819', 49.6, 'Mia')),
 'steer-b': dict(name='Learning the corner', what='A straight, one long right bend, a straight: Theo turns his phone and the purple kart goes round.', n=360, in_=1.3, want=4.1, min=3.4, max=4.6, hit=None, poster=190,
   titles=[], race=('flurry', 1522, 49.7, 1), source=steer('Flurry 1522', 49.7, 'Theo')),
 'steer-c': dict(name='The steering bar', what='First the bar on the phone, close; then the TV behind it, where the bar and the kart do the same.', n=384, in_=.75, want=4.6, min=3.7, max=5.55, hit=None, poster=200,
   titles=[('tilt', 1.3, 4.3)], race=('powder', 856, 24.9, 0), source=steer('Powder 856', 24.9, 'Mia')),
}
sys.path.insert(0, f'{S}/crew-room'); from weak import WEAK
for k, v in {'join-a': 11, 'join-b': 11, 'steer-a': 16, 'steer-b': 15.5, 'steer-c': 15}.items(): CL[k]['gain'] = v          # dB, as crew-final/gains.py set them
c = CL[id_]; n = c['n']; sec = n / 60; out = f'{S}/staging/{id_}'; os.makedirs(out, exist_ok=True); run = lambda a: subprocess.run(a, check=True, stdout=subprocess.DEVNULL)
fr = f'{C}/tmp/seq-{id_}'; shutil.rmtree(fr, ignore_errors=True); os.makedirs(fr); last = None; own = 0
for f in range(n):
    p = f'{FR}/{f:05d}.png'
    if os.path.exists(p) and os.path.getsize(p) > 1000: last = p; own += 1
    if last is None: raise SystemExit(f'{id_}: frame 0 is missing')
    os.symlink(os.path.abspath(last), f'{fr}/{f:05d}.png')
print(id_, own, 'of', n, 'frames rendered')
run(['ffmpeg', '-v', 'error', '-y', '-framerate', '60', '-i', f'{fr}/%05d.png', '-vf', 'scale=1280:720:flags=lanczos:out_color_matrix=bt709:out_range=tv,format=yuv420p,setsar=1,setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv',
  '-c:v', 'libx264', '-preset', 'slow', '-crf', '20', '-g', '15', '-keyint_min', '15', '-sc_threshold', '0', '-x264-params', 'colorprim=bt709:transfer=bt709:colormatrix=bt709:range=tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv', '-an', '-movflags', '+faststart', f'{out}/v.mp4'])
run(['ffmpeg', '-v', 'error', '-y', '-ss', f"{c['poster'] / 60:.3f}", '-i', f'{out}/v.mp4', '-frames:v', '1', '-vf', 'scale=640:360', '-q:v', '3', f'{out}/poster.jpg'])
T = []
for t, a, b in c['titles']: shutil.copy(f'{C}/titles/{t}.png' if os.path.exists(f'{C}/titles/{t}.png') else f'{S}/titles/{t}.png', f'{out}/{t}.png'); T.append({'png': f'{t}.png', 'in': a, 'out': b})
cmd = f'node {S}/gamesound.mjs --seconds {sec:.4f} ' + (f"--cues join@{c['cue'] / 60:.4f}" if 'cue' in c else '--track %s --seed %s --at %s --seats %s' % c['race'])
if '--quiet' not in sys.argv: run(cmd.split() + ['--out', f'{C}/tmp/{id_}.wav']); run(['python3', f'{S}/tvsound.py', f'{C}/tmp/{id_}.wav', f'{out}/a.wav'])
json.dump({'id': id_, 'slot': id_[:-2], 'name': c['name'], 'what': c['what'], 'by': 'Claude', 'seconds': round(sec, 4), 'in': c['in_'], 'want': c['want'], 'min': c['min'], 'max': c['max'], 'hit': c['hit'] and round(c['hit'], 3), 'gain': c.get('gain', 0), 'titles': T,
  'source': c['source'] + f' Sound: {cmd}, then python3 {S}/tvsound.py', 'weak': WEAK[id_] + ('' if own == n else ' Still 30 frames a second, each shown twice.')}, open(f'{out}/clip.json', 'w'), indent=1, ensure_ascii=False)
r = subprocess.run(['node', f'{S}/check-clip.mjs', id_], capture_output=True, text=True); print(r.stdout, r.stderr)
