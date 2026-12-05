"""Writes Kanade's test MIDI files into songs/.

- kanade-probe.mid: single notes across the range (pitch check), a velocity
  ramp on middle C (dynamics check) and a sustain-pedal phrase.
- Prelude in C (BWV 846).mid: J. S. Bach's Prelude in C major (public domain),
  entered by Kanade from the chord progression, right and left hand on
  separate tracks.

No dependencies: writes Standard MIDI Files by hand.
"""
import struct
from pathlib import Path

PPQ = 480
OUT = Path(__file__).resolve().parent.parent / "songs"


def vlq(n):
    out = [n & 0x7F]
    n >>= 7
    while n:
        out.append((n & 0x7F) | 0x80)
        n >>= 7
    return bytes(reversed(out))


def track(events, name):
    """events: list of (tick, bytes). Returns an MTrk chunk."""
    data = b"\x00\xff\x03" + vlq(len(name.encode())) + name.encode()
    last = 0
    for tick, msg in sorted(events, key=lambda e: (e[0], e[1][0] & 0xF0 != 0x80)):
        data += vlq(tick - last) + msg
        last = tick
    data += b"\x00\xff\x2f\x00"
    return b"MTrk" + struct.pack(">I", len(data)) + data


def smf(tracks):
    return b"MThd" + struct.pack(">IHHH", 6, 1, len(tracks), PPQ) + b"".join(tracks)


def tempo_track(bpm, title):
    us = round(60_000_000 / bpm)
    return track([(0, b"\xff\x51\x03" + us.to_bytes(3, "big")), (0, b"\xff\x58\x04\x04\x02\x18\x08")], title)


def note(events, ch, key, start, dur, vel):
    events.append((start, bytes([0x90 | ch, key, vel])))
    events.append((start + dur, bytes([0x80 | ch, key, 0])))


def probe():
    q = PPQ  # 120 bpm: one quarter = 0.5 s
    ev = []
    t = 0
    # 1. Pitch: A0, A2, C4, A4, A6, C8 — 1.5 s each, 2 s apart.
    for key in (21, 45, 60, 69, 93, 108):
        note(ev, 0, key, t, 3 * q, 90)
        t += 4 * q
    # 2. Dynamics: middle C at rising velocities.
    for vel in (8, 24, 40, 56, 72, 88, 104, 120, 127):
        note(ev, 0, 60, t, q, vel)
        t += 2 * q
    # 3. Sustain pedal: short notes that must keep ringing while the pedal is down.
    ev.append((t, bytes([0xB0, 64, 127])))
    for i, key in enumerate((48, 55, 60, 64, 67, 72)):
        note(ev, 0, key, t + i * q // 2, q // 4, 80)
    ev.append((t + 6 * q, bytes([0xB0, 64, 0])))
    return smf([tempo_track(120, "Kanade probe"), track(ev, "Probe")])


# Bars 1–32 of the Prelude: five voices per bar (lowest first). The lowest two
# are held by the left hand; the top three are the right hand's figuration.
BARS = [
    (60, 64, 67, 72, 76), (60, 62, 69, 74, 77), (59, 62, 67, 74, 77), (60, 64, 67, 72, 76),
    (60, 64, 69, 76, 81), (60, 62, 66, 69, 74), (59, 62, 67, 74, 79), (59, 60, 64, 67, 72),
    (57, 60, 64, 67, 72), (50, 57, 62, 66, 72), (55, 59, 62, 67, 71), (55, 58, 64, 67, 73),
    (53, 57, 62, 69, 74), (53, 56, 62, 65, 71), (52, 55, 60, 67, 72), (52, 53, 57, 60, 65),
    (50, 53, 57, 60, 65), (43, 50, 55, 59, 65), (48, 52, 55, 60, 64), (48, 55, 58, 60, 64),
    (41, 53, 57, 60, 64), (42, 48, 57, 60, 63), (44, 53, 59, 60, 62), (43, 53, 55, 59, 62),
    (43, 52, 55, 60, 64), (43, 50, 55, 60, 65), (43, 50, 55, 59, 65), (43, 51, 57, 60, 66),
    (43, 52, 55, 60, 67), (43, 50, 55, 60, 65), (43, 50, 55, 59, 65), (36, 48, 55, 58, 64),
]


def prelude():
    s = PPQ // 4  # sixteenth
    bar = 16 * s
    rh, lh = [], []
    for b, (a, bb, c, d, e) in enumerate(BARS):
        for half in (0, 8 * s):
            t = b * bar + half
            note(lh, 1, a, t, 8 * s - 10, 62)
            note(lh, 1, bb, t + s, 7 * s - 10, 58)
            for i, k in enumerate((c, d, e, c, d, e)):
                vel = 70 if i % 3 == 0 else 60
                note(rh, 0, k, t + (2 + i) * s, s - 8, vel)
    # Bars 33–34 (simplified figuration over the tonic pedal) and the final chord.
    t = len(BARS) * bar
    for b, voices in enumerate([(36, 48, 53, 57, 60, 65), (36, 47, 55, 62, 65, 67)]):
        start = t + b * bar
        note(lh, 1, voices[0], start, bar - 10, 64)
        note(lh, 1, voices[1], start + s, bar - s - 10, 58)
        fig = voices[2:] + voices[2:][::-1]
        for i in range(14):
            note(rh, 0, fig[i % len(fig)], start + (2 + i) * s, s - 8, 62)
    end = t + 2 * bar
    for k in (36, 48):
        note(lh, 1, k, end, 2 * bar, 66)
    for k in (64, 67, 72):
        note(rh, 0, k, end, 2 * bar, 66)
    # A light pedal through each half bar, as most performers use.
    for b in range(len(BARS) + 2):
        for half in (0, 8 * s):
            t0 = b * bar + half
            rh.append((t0 + 10, b"\xb0\x40\x7f"))
            rh.append((t0 + 8 * s - 20, b"\xb0\x40\x00"))
    return smf([tempo_track(72, "Prelude in C major, BWV 846"), track(rh, "Right hand"), track(lh, "Left hand")])


if __name__ == "__main__":
    OUT.mkdir(exist_ok=True)
    (OUT / "kanade-probe.mid").write_bytes(probe())
    (OUT / "Prelude in C (BWV 846).mid").write_bytes(prelude())
    print("wrote", *sorted(p.name for p in OUT.glob("*.mid")))
