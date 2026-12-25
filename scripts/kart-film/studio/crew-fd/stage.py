"""A finish clip out of its parts into scratch/studio/staged/<id>, never into clips/   python3 scratch/studio/crew-fd/stage.py finish-d [--quiet: keep the rendered sound]
The cut, the sound's levels and the fade are those of the clip's own finish.py; a part in staged/parts (the new room) goes before the one in parts/.
clip.json is the one in clips/ now (only the script's name in `source` changes), checked by check-clip.mjs's own rules. A contact sheet lands beside the folder."""
import json, os, re, shutil, subprocess, sys, tempfile
S = 'scratch/studio'; WHO = {'finish-a': 'refix-finish', 'finish-b': 'refix-finish', 'finish-c': 'crew-final', 'finish-d': 'crew-fd'}
def check(id):
    with tempfile.TemporaryDirectory() as t:
        t = os.path.realpath(t)
        shutil.copy(f'{S}/check-clip.mjs', t); os.symlink(os.path.abspath(f'{S}/staged'), t + '/clips'); return subprocess.run(['node', t + '/check-clip.mjs', id], capture_output=True, text=True).stdout.strip()
def stage(id):
    s = open(f'{S}/{WHO[id]}/finish.py').read(); s = s[:s.rindex('\nfor i in ')]
    for a, b in ((f"d = f'{{S}}/clips/{{id}}'", "d = f'{S}/staged/{id}'"), ("os.path.abspath(f'{P}/{p}/{a + i:05d}.jpg')", "part(p, a + i)")): assert s.count(a) == 1, a; s = s.replace(a, b)
    s = re.sub(r"\n    print\(subprocess.run\(\['node', f'\{S\}/check-clip[^\n]*", '', s)
    def part(p, i): n = f'{S}/staged/parts/{p}'; return os.path.abspath(f"{n if os.path.isdir(n) else f'{S}/parts/{p}'}/{i:05d}.jpg")
    g = dict(part=part); exec(s, g); d = f'{S}/staged/{id}'
    for p in {q[0] for q in g['CL'][id]['segs']}: print(p, 'from', os.path.relpath(os.path.dirname(part(p, 0))))
    g['make'](id); c = open(f'{S}/clips/{id}/clip.json').read(); c = c.replace(f'{S}/{WHO[id]}/finish.py {id} from {S}/parts:', f'{S}/crew-fd/stage.py {id} from {S}/staged/parts (the room) and {S}/parts:'); open(d + '/clip.json', 'w').write(c)
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', d + '/v.mp4', '-vf', r"select='not(mod(n\,12))',scale=384:-1,tile=6x7:padding=4", '-frames:v', '1', '-q:v', '3', f'{S}/staged/{id}.jpg'], check=True); print(check(id))
if __name__ == '__main__':
    for i in [a for a in sys.argv[1:] if a[0] != '-']: stage(i)
