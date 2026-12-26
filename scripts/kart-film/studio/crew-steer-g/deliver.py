"""room/out/<id> -> S/staged/<id> (--live: and clips/<id>): v.mp4, a.wav, poster.jpg, clip.json, title.   python3 deliver.py <id> [--quiet: keep a.wav]
A frame that is not rendered holds the one before (at first only the even ones are there)."""
import json, os, shutil, subprocess, sys
S = 'scratch/studio'; C = f'{S}/crew-steer-g'; id_ = 'steer-g'; FR = f'{C}/room/out/{id_}'
SRC = f'node {C}/plates/src/race.mjs steer-g; node {C}/plates/src/phones.mjs steer-g; STEP=3 {S}/lock.sh blender blender -b --factory-startup --python-exit-code 1 -P {C}/room/shots.py -- wall final steer-g + hands final steer-g; python3 {C}/comp.py steer-g; python3 {C}/deliver.py. Tidepool 227, race second 74.65 on, Mia.'
CL = {'steer-g': dict(name='Between the rivals', what='Left, right, left, right: Mia weaves past two rivals and a puddle, close up. No drift.', n=396, in_=44 / 60, want=304 / 60, min=4.95, max=5.6, hit=272 / 60, poster=132, gain=2,
   titles=[('tilt', .1, 2.4)], race=('tidepool', 227, 74.65, 0), source=SRC)}
WEAK = {'steer-g': 'The same beach as "Out of the TV". Her place is hidden in the middle.'}
c = CL[id_]; n = c['n']; sec = n / 60; live = f'{S}/clips/{id_}'; out = f'{S}/staged/{id_}'; shutil.rmtree(out, ignore_errors=True); os.makedirs(out)
if '--quiet' in sys.argv: shutil.copy(f'{live}/a.wav', out)
run = lambda a: subprocess.run(a, check=True, stdout=subprocess.DEVNULL)
fr = f'{C}/tmp/seq-{id_}'; shutil.rmtree(fr, ignore_errors=True); os.makedirs(fr); last = None; own = 0
for f in range(n):
    p = f'{FR}/{f:05d}.png'
    if os.path.exists(p) and os.path.getsize(p) > 1000: last = p; own += 1
    if last is None: raise SystemExit(f'{id_}: frame 0 is missing')
    os.symlink(os.path.abspath(last), f'{fr}/{f:05d}.png')
print(id_, own, 'of', n, 'frames rendered')
run(['ffmpeg', '-v', 'error', '-y', '-framerate', '60', '-i', f'{fr}/%05d.png', '-vf', 'scale=1280:720:flags=lanczos:out_color_matrix=bt709:out_range=tv,format=yuv420p,setsar=1,setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv',
  '-c:v', 'libx264', '-preset', 'slow', '-crf', '20', '-g', '15', '-keyint_min', '15', '-sc_threshold', '0', '-x264-params', 'colorprim=bt709:transfer=bt709:colormatrix=bt709:range=tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv', '-an', '-movflags', '+faststart', f'{out}/v.mp4'])
run(['ffmpeg', '-v', 'error', '-y', '-ss', f"{c['poster'] / 60:.3f}", '-i', f'{out}/v.mp4', '-frames:v', '1', '-vf', 'scale=640:360:in_color_matrix=bt709:in_range=tv:out_color_matrix=bt601:out_range=pc,format=yuvj420p', '-q:v', '3', f'{out}/poster.jpg'])
T = []
for t, a, b in c['titles']: shutil.copy(f'{S}/titles/{t}.png' if t == 'tilt' else f'{C}/titles/{t}.png', f'{out}/{t}.png'); T.append({'png': f'{t}.png', 'in': a, 'out': b})
cmd = f'node {S}/gamesound.mjs --seconds {sec:.4f} ' + (f"--cues join@{c['cue'] / 60:.4f}" if 'cue' in c else '--track %s --seed %s --at %s --seats %s' % c['race'])
if '--quiet' not in sys.argv: run(cmd.split() + ['--out', f'{C}/tmp/{id_}.wav']); run(['python3', f'{S}/tvsound.py', f'{C}/tmp/{id_}.wav', f'{out}/a.wav'])
json.dump({'id': id_, 'slot': id_[:-2], 'name': c['name'], 'what': c['what'], 'by': 'Claude', 'seconds': round(sec, 4), 'in': round(c['in_'], 4), 'want': round(c['want'], 4), 'min': c['min'], 'max': c['max'], 'hit': c['hit'] and round(c['hit'], 3), 'gain': c.get('gain', 0), 'titles': T,
  'source': c['source'] + f' Sound: {cmd}, then python3 {S}/tvsound.py', 'weak': WEAK[id_] + ('' if own == n else ' Still 30 frames a second, each shown twice.')}, open(f'{out}/clip.json', 'w'), indent=1, ensure_ascii=False)
if '--live' not in sys.argv: print(f'{out} is ready; --live puts it into clips/'); sys.exit()
if os.path.exists(live): shutil.copytree(live, f'{C}/before/{id_}', dirs_exist_ok=True)
os.makedirs(live, exist_ok=True)
for f in sorted(os.listdir(out), key=lambda f: f == 'clip.json'): shutil.copy(f'{out}/{f}', f'{live}/.{f}'); os.replace(f'{live}/.{f}', f'{live}/{f}')          # clip.json last
r = subprocess.run(['node', f'{S}/check-clip.mjs', id_], capture_output=True, text=True); print(r.stdout, r.stderr)
