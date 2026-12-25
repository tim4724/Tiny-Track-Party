"""The TV hole's edge. The renderer opens the hole with a few samples a pixel, so its rim comes out ragged; the picture's own outline is known exactly.
rim(r, q): r = the room frame, float32, colour already multiplied by alpha (0..255); q = the TV's corners in pixels, as in room/out/<id>.json -> the frame with a clean rim.
A hand before the edge stays as it was rendered. For crew-room/assemble.py and crew-fd/assemble.py: use it instead of clean()."""
import cv2, numpy as np
def rim(r, q):
    H, W = r.shape[:2]; q = np.float32(q); S = 8 if W < 2000 else 4
    big = np.zeros((H * S, W * S), np.uint8); cv2.fillConvexPoly(big, np.round((np.clip(q, -W, 2 * W)) * S * 16 - .5).astype(np.int32), 255, cv2.LINE_8, 4)
    cov = cv2.resize(big, (W, H), interpolation=cv2.INTER_AREA).astype(np.float32) / 255; k = np.ones((5, 5), np.uint8)
    band = (cv2.dilate(cov, k, borderType=cv2.BORDER_REPLICATE) > 0) & (cv2.erode(cov, k, borderType=cv2.BORDER_REPLICATE) < 1)
    a = r[..., 3]; bright = (r[..., :3].max(2) > 60 * np.maximum(a, 1) / 255) & (a > 40); hand = cv2.dilate(bright.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0          # the bezel is nearly black, a glove or a phone is not
    m = band & ~hand; out = r.copy(); dark = band & ~hand & (a > 250); col = np.median(r[dark][:, :3], 0) if dark.sum() > 20 else np.float32([20, 17, 15])
    out[m, :3] = col * (1 - cov[m])[:, None]; out[m, 3] = 255 * (1 - cov[m]); return out
