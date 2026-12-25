# The phone's camera: the room's TV with the code, four corners that close on it, the address it holds. One 1688x780 PNG per frame until the name page opens.
#   python3 viewfinder.py [join-a join-b] [--still]      needs room/out/finder/00000.png and plates/tv/<id>
import sys, os, json, math, cv2, numpy as np
from concurrent.futures import ThreadPoolExecutor
from PIL import Image, ImageDraw, ImageFont
H = os.path.dirname(os.path.abspath(__file__)); PL = os.path.dirname(H); CR = os.path.dirname(PL); ROOT = os.path.abspath(CR + '/../../../../..')
J = json.load(open(PL + '/join.json')); K = 2; W, HH = 1688 * K, 780 * K
room = cv2.imread(CR + '/room/wall/finder-0.png'); RW, RH = room.shape[1], room.shape[0]
w = 1.66 / 1.75; TVW = w * RW; TVX = (.5 + .38 * w) * RW - TVW / 2; TVY = (.5 + .2 * w) * RH - w * RH / 2     # the TV's place in that still, as finder() put it
QX, QY, QS = RW / 2, RH / 2, .272 * w * RH                                                                    # the code's middle and size there
smooth = lambda x: (lambda t: t ** 3 * (t * (6 * t - 15) + 10))(min(1, max(0, x)))
wob = lambda f, s: (math.sin(f * .055 + s) + .5 * math.sin(f * .131 + 2.3 * s)) / 1.5
font = ImageFont.truetype(ROOT + '/public/assets/fonts/nunito-variable.woff2', 2 * K * 54); font.set_variation_by_axes([800])
def frame(id, f):
    j = J[id]; tv = cv2.imread(f'{PL}/tv/{id}/{f:05d}.jpg'); TH, TW = tv.shape[:2]; wall = room.copy()
    M = np.float32([[TVW / TW, 0, TVX + .5 * (TVW / TW - 1)], [0, w * RH / TH, TVY + .5 * (w * RH / TH - 1)]])
    m = cv2.warpAffine(np.full((TH, TW), 255, np.uint8), M, (RW, RH), flags=cv2.INTER_AREA)[..., None] / 255.
    wall = (cv2.warpAffine(tv, M, (RW, RH), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE) * m + wall * (1 - m)).astype(np.uint8)
    go = smooth((f - 14) / 54); k = (.84 + .16 * go) * 1.32                                                        # hands bring the code into the picture
    cx = W * .5 + W * .22 * (1 - go) + 5 * K * wob(f, 1); cy = HH * .43 - HH * .16 * (1 - go) + 4 * K * wob(f, 4)
    A = np.float32([[k, 0, cx - k * QX], [0, k, cy - k * QY]]); im = cv2.warpAffine(wall, A, (W, HH), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REFLECT_101)          # the still ends in a curtain on the left: it goes on as its own mirror image
    S = 2; ov = Image.new('RGBA', (W * S, HH * S)); d = ImageDraw.Draw(ov)
    L = smooth((f - (j['lock'] - 9)) / 10); q = QS * k * 1.13 * .5; loose = q * 1.36                                  # the corners: wide and in the middle, then on the code
    x, y, h = (W * .5 * (1 - L) + cx * L) * S, (HH * .43 * (1 - L) + cy * L) * S, (loose * (1 - L) + q * L) * S; a = h * .52; t = 11 * K * S
    col = (255, 255, 255, 255) if L < .5 else (255, 208, 40, 255)
    for c, th in (((14, 22, 39, 130), t + 6 * K * S), (col, t)):
        for sx in (-1, 1):
            for sy in (-1, 1):
                r = 26 * K * S; X, Y = x + sx * h, y + sy * h; bx = sorted((X, X - sx * 2 * r)); by = sorted((Y, Y - sy * 2 * r))
                ang = {(-1, -1): 180, (1, -1): 270, (1, 1): 0, (-1, 1): 90}[(sx, sy)]
                d.arc((bx[0] - th / 2, by[0] - th / 2, bx[1] + th / 2, by[1] + th / 2), ang, ang + 90, fill=c, width=int(th))
                for (px, py), (ex, ey) in (((X - sx * r, Y), (X - sx * a, Y)), ((X, Y - sy * r), (X, Y - sy * a))):
                    d.line((px, py, ex, ey), fill=c, width=int(th)); d.ellipse((ex - th / 2, ey - th / 2, ex + th / 2, ey + th / 2), fill=c)
    im = Image.fromarray(im[..., ::-1]); im.paste(o := ov.resize((W, HH), Image.LANCZOS), (0, 0), o)
    P = smooth((f - j['lock'] - 2) / 9)
    if P > 0:                                                                                                          # what the code says; it lights up as it is opened
        ov = Image.new('RGBA', (W * S, HH * S)); d = ImageDraw.Draw(ov); tw = d.textlength('paperballoon.games', font=font); on = f >= j['page'] - 9
        px, py, pw, ph = W * S / 2, (HH * .885 + 26 * K * (1 - P)) * S, tw / 2 + 48 * K * S, 50 * K * S
        d.rounded_rectangle((px - pw, py - ph + 5 * K * S, px + pw, py + ph + 5 * K * S), ph, fill=(14, 22, 39, 70)); d.rounded_rectangle((px - pw, py - ph, px + pw, py + ph), ph, fill=(255, 208, 40, 255) if on else (22, 39, 69, 255))
        d.text((px, py - 2 * K * S), 'paperballoon.games', font=font, fill=(22, 39, 69, 255) if on else (255, 255, 255, 255), anchor='mm'); o = ov.resize((W, HH), Image.LANCZOS); o.putalpha(o.getchannel('A').point(lambda v: int(v * P))); im.paste(o, (0, 0), o)
    out = f"{PL}/phone-{('mia', 'theo', 'ava', 'leo')[j['seat']]}/{id}"; os.makedirs(out, exist_ok=True); im.save(f'{out}/{f:05d}.png', compress_level=2); return im
if __name__ == '__main__':
    ids = [a for a in sys.argv[1:] if a[0] != '-'] or list(J)
    if '--still' in sys.argv: ims = [frame(ids[0], f) for f in (10, 40, 70, 80, 90, 108)]; s = Image.new('RGB', (W, HH // 2 * 3)); [s.paste(i.resize((W // 2, HH // 2)), ((n % 2) * W // 2, n // 2 * HH // 2)) for n, i in enumerate(ims)]; s.save(CR + '/tmp/vf.jpg'); sys.exit()
    with ThreadPoolExecutor(4) as ex: list(ex.map(lambda a: frame(*a), [(i, f) for i in ids for f in range(J[i]['page'])]))
