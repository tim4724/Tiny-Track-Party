"""The poster: film frame 2340, built from the end clip (file frame 2340 - 2256 + 36 - 24 = 96) and its two titles.  python3 poster.py"""
import os, subprocess, numpy as np, cv2
M = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..')
r = subprocess.run(['ffmpeg', '-v', 'error', '-i', f'{M}/clips/end-e/v.mp4', '-i', f'{M}/titles/end-e/title.png', '-i', f'{M}/titles/end-e/title2.png', '-filter_complex',
    "[0:v]select='eq(n,96)',scale=in_color_matrix=bt709:in_range=tv:flags=accurate_rnd+full_chroma_int+full_chroma_inp,format=gbrp[a];[a][1:v]overlay=format=gbrp[b];[b][2:v]overlay=format=gbrp",
    '-frames:v', '1', '-pix_fmt', 'bgr24', '-f', 'rawvideo', '-'], capture_output=True, check=True).stdout
cv2.imwrite(f'{M}/tiny-track-party-trailer-poster.jpg', np.frombuffer(r, np.uint8).reshape(2160, 3840, 3), [cv2.IMWRITE_JPEG_QUALITY, 95, cv2.IMWRITE_JPEG_SAMPLING_FACTOR, cv2.IMWRITE_JPEG_SAMPLING_FACTOR_444])
