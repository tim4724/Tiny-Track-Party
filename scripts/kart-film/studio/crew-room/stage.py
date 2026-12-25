# Builds the complete clip folder S/staged/<id> beside the live one:   python3 scratch/studio/crew-room/stage.py <id>... [--no-picture]
# Picture from assemble.py, sound from deliver.py's own recipe, titles and clip.json as they stand in clips/<id>; then check-clip.mjs's rules on staged/, and a sheet staged/<id>.jpg. Reads clips/, never writes there.
import sys, os, json, shutil, subprocess
A = [a for a in sys.argv[1:] if not a.startswith('--')]; FLAG = sys.argv; sys.argv = sys.argv[:1]
import cv2, numpy as np, wave, deliver as D
S = D.S; ST = S + '/staged'
def frames(p):
    c = cv2.VideoCapture(p)
    while True:
        ok, f = c.read()
        if not ok: return
        yield f
if __name__ == '__main__':
    for id in A:
        o, d = f'{S}/clips/{id}', f'{ST}/{id}'; os.makedirs(d, exist_ok=True)
        if '--no-picture' not in FLAG: subprocess.run([sys.executable, D.C + '/assemble.py', id], check=True, cwd=D.ROOT)
        j = json.load(open(o + '/clip.json')); shutil.copy2(o + '/clip.json', d)
        for t in j['titles']: shutil.copy2(f"{o}/{t['png']}", d)
        n = sum(1 for _ in frames(d + '/v.mp4')); x = D.CLIPS[id]['sound'](); assert len(x) >= n * 800, (id, len(x) / 800, n); x = np.clip(np.round(x[:n * 800]), -32768, 32767).astype('<i2')
        with wave.open(d + '/a.wav', 'wb') as f: f.setnchannels(2); f.setsampwidth(2); f.setframerate(48000); f.writeframes(x.tobytes())
        print(id, n, 'frames; sound the same as live:', open(d + '/a.wav', 'rb').read() == open(o + '/a.wav', 'rb').read())
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', d + '/v.mp4', '-vf', f"select='eq(n,{D.CLIPS[id]['poster']})',scale=640:360", '-frames:v', '1', '-update', '1', '-q:v', '2', d + '/poster.jpg'], check=True)
        # the sheet: twenty frames over the whole clip, with the titles that stand there
        T = {t['png']: cv2.resize(cv2.imread(f"{d}/{t['png']}", -1), (1280, 720), interpolation=cv2.INTER_AREA).astype(np.float32) for t in j['titles']}; pick = {round(i * (n - 1) / 19) for i in range(20)}; r = []
        for i, f in enumerate(frames(d + '/v.mp4')):
            if i not in pick: continue
            f = f.astype(np.float32); s = i / 60 - j['in']
            for t in j['titles']:
                if t['in'] <= s < t['out']: p = T[t['png']]; a = p[..., 3:] / 255; f = f * (1 - a) + p[..., :3] * a
            f = cv2.resize(f, (640, 360), interpolation=cv2.INTER_AREA).clip(0, 255).astype(np.uint8); cv2.putText(f, f'{i / 60:.2f}', (8, 350), 0, .5, (0, 0, 0), 3, cv2.LINE_AA); cv2.putText(f, f'{i / 60:.2f}', (8, 350), 0, .5, (255, 255, 255), 1, cv2.LINE_AA); r.append(f)
        cv2.imwrite(f'{ST}/{id}.jpg', np.vstack([np.hstack(r[i:i + 4]) for i in range(0, 20, 4)]), [1, 90])
    q = D.C + '/check-staged.mjs'; s = open(S + '/check-clip.mjs').read(); m = s.replace("fileURLToPath(import.meta.url)), 'clips')", "fileURLToPath(import.meta.url)), '../staged')"); assert m != s; open(q, 'w').write(m)
    subprocess.run(['node', q, *A], cwd=D.ROOT)
