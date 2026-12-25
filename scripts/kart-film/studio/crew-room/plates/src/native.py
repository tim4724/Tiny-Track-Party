# The TV apps' real captures (public/assets/shots) as plates: the lobby of each app's screen tour, its ticket re-lettered so that no code leads to a test room.
import cv2, os, subprocess, shutil
A = 'public/assets/shots'; P = 'scratch/studio/crew-room/plates'
t = cv2.imread(P + '/still/ticket.png'); box = (slice(96, 432), slice(4, 302))
for p in ('androidtv', 'tvos'):
    d = f'{P}/native/{p}'; shutil.rmtree(d, ignore_errors=True); os.makedirs(d)
    v = cv2.VideoCapture(f'{A}/{p}/screen-tour.mp4'); start = {'androidtv': 18, 'tvos': 4}[p]
    for i in range(start + 47):
        ok, im = v.read(); k = i - start
        if k < 0: continue
        im[box] = t[box]
        for j in (0, 1): cv2.imwrite(f'{d}/{2 * k + j:05d}.jpg', im, [cv2.IMWRITE_JPEG_QUALITY, 96])
    q = cv2.QRCodeDetector().detectAndDecode(im); print(p, q[0], len(os.listdir(d)))
os.makedirs(P + '/native/cover', exist_ok=True); subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', A + '/tvos/boot-cover.webp', P + '/native/cover/00000.png'], check=True)
