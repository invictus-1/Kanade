"""Checks a render of songs/kanade-probe.mid: pitch of each probe note, loudness
rising with velocity, and notes ringing on while the sustain pedal is down.

usage: python tools/check_render.py renders/probe-<piano>.wav [more.wav ...]
"""
import sys

import numpy as np


def read(path):
    """Reads a 32-bit float WAV (the stdlib wave module only does PCM)."""
    raw = open(path, "rb").read()
    pos, channels, rate, data = 12, 2, 48000, None
    while pos + 8 <= len(raw):
        cid, size = raw[pos:pos + 4], int.from_bytes(raw[pos + 4:pos + 8], "little")
        body = raw[pos + 8:pos + 8 + size]
        if cid == b"fmt ":
            channels = int.from_bytes(body[2:4], "little")
            rate = int.from_bytes(body[4:8], "little")
            if int.from_bytes(body[14:16], "little") != 32:
                raise SystemExit("expected 32-bit float WAV")
        elif cid == b"data":
            data = np.frombuffer(body, dtype="<f4")
        pos += 8 + size + (size & 1)
    return data.reshape(-1, channels).mean(axis=1), rate


def rms_db(x):
    if len(x) == 0:  # the render stopped because everything had gone silent
        return -120.0
    return 20 * np.log10(np.sqrt(np.mean(x ** 2)) + 1e-12)


def f0_of(seg, rate, expected):
    """Finds the strongest spectral peak within +-60 cents of the expected
    fundamental or, for the lowest notes, its 2nd-4th partial."""
    win = seg * np.hanning(len(seg))
    n = 1 << 20
    spec = np.abs(np.fft.rfft(win, n))
    freqs = np.fft.rfftfreq(n, 1 / rate)
    best = None
    for h in (1, 2, 3, 4):
        lo, hi = expected * h * 2 ** (-60 / 1200), expected * h * 2 ** (60 / 1200)
        band = (freqs >= lo) & (freqs <= hi)
        if not band.any():
            continue
        i = np.argmax(np.where(band, spec, 0))
        strength = spec[i] / (np.median(spec[(freqs > 20) & (freqs < 8000)]) + 1e-12)
        if best is None or strength > best[2] * 1.5:
            best = (freqs[i] / h, h, strength)
        if h == 1 and strength > 50:
            break
    f, h, strength = best
    return f, h, strength


def check(path):
    x, rate = read(path)
    print(f"\n{path}  ({len(x) / rate:.1f}s, {rate} Hz)")
    ok = True
    # 1. Pitch: notes at 0, 2, 4, 6, 8, 10 s, each 1.5 s long.
    print("  pitch")
    for i, key in enumerate((21, 45, 60, 69, 93, 108)):
        expected = 440 * 2 ** ((key - 69) / 12)
        seg = x[int((i * 2 + 0.15) * rate): int((i * 2 + 1.2) * rate)]
        f, h, strength = f0_of(seg, rate, expected)
        cents = 1200 * np.log2(f / expected)
        # Stretch tuning: real pianos are tuned flat in the bass and sharp in the top
        # octave; Salamander's top C sits about +60 cents in the samples themselves.
        tol = {21: 40, 108: 70}.get(key, 15)
        good = abs(cents) <= tol and strength > 8
        ok &= good
        print(f"    MIDI {key:3d}  expected {expected:8.2f} Hz  measured {f:8.2f} Hz  {cents:+6.1f} cents  (partial {h}, peak {strength:6.0f}x)  {'ok' if good else 'CHECK'}")
    # 2. Dynamics: middle C at 9 velocities from 12 s, 1 s apart.
    levels = [rms_db(x[int((12 + i + 0.02) * rate): int((12 + i + 0.4) * rate)]) for i in range(9)]
    rising = all(b > a - 0.5 for a, b in zip(levels, levels[1:])) and levels[-1] - levels[0] > 15
    ok &= rising
    print(f"  dynamics  vel 8 to 127: {' '.join(f'{l:.0f}' for l in levels)} dB  span {levels[-1] - levels[0]:.0f} dB  {'ok' if rising else 'CHECK'}")
    # 3. Sustain: six short notes from 21 s, pedal down until 24 s. The last key is
    #    released at ~23.6 s but must still ring between 23.4 and 23.9 s.
    held = rms_db(x[int(23.4 * rate): int(23.9 * rate)])
    after = rms_db(x[int(24.8 * rate): int(25.3 * rate)])
    pedal = held > -45 and held - after > 6
    ok &= pedal
    print(f"  sustain   while pedal down {held:.0f} dB, after release {after:.0f} dB  {'ok' if pedal else 'CHECK'}")
    # 4. Clipping and silence.
    peak = np.max(np.abs(x))
    print(f"  peak      {20 * np.log10(peak):.1f} dBFS  {'ok' if 0.05 < peak < 1.0 else 'CHECK'}")
    ok &= 0.05 < peak < 1.0
    print("  RESULT", "PASS" if ok else "NEEDS A LOOK")
    return ok


if __name__ == "__main__":
    results = [check(p) for p in sys.argv[1:]]
    sys.exit(0 if all(results) else 1)
