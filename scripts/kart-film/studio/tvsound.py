#!/usr/bin/env python3
# The same mix out of a living-room TV: python3 scratch/studio/tvsound.py in.wav out.wav
# Small speakers (gentle roll-off below 140 Hz and above 7 kHz), a little narrower, 6 dB quieter. Same length to the sample; no echo, nothing added.
import sys, wave, numpy as np
from scipy.signal import butter, sosfilt
with wave.open(sys.argv[1], 'rb') as f:
    rate, ch, width = f.getframerate(), f.getnchannels(), f.getsampwidth()
    assert ch == 2 and width == 2, 'wants 16 bit stereo'
    x = np.frombuffer(f.readframes(f.getnframes()), '<i2').reshape(-1, 2) / 32768
x = sosfilt(butter(2, 140, 'highpass', fs=rate, output='sos'), x, axis=0)
x = sosfilt(butter(2, 7000, 'lowpass', fs=rate, output='sos'), x, axis=0)
mid = x.mean(axis=1, keepdims=True)
x = (mid + (x - mid) * .6) * 10 ** (-6 / 20)
with wave.open(sys.argv[2], 'wb') as f:
    f.setnchannels(2); f.setsampwidth(2); f.setframerate(rate)
    f.writeframes(np.clip(np.round(x * 32767), -32768, 32767).astype('<i2').tobytes())
