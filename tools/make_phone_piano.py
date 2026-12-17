"""Makes the phone's piano from the Accurate-Salamander: the same 30 recorded keys, 16-bit, with the tails that
nobody can hear cut off, and without the release and pedal noises (Kanade never turns those on). Eight of the
sixteen layers are kept: the recordings are all equally loud, so fewer of them change the shades of tone only.

  python tools/make_phone_piano.py <out folder> [--layers 8]

Accurate-Salamander Project (Chisato Yamauchi), from Salamander Grand by Alexander Holm, CC BY 3.0. The licence asks
to say what was changed: that is written into the sfz and the README beside it.
"""
import hashlib, re, subprocess, sys, pathlib, concurrent.futures as cf
import numpy as np

root = pathlib.Path(__file__).resolve().parent.parent / "instruments" / "accurate-salamander"
src = root / "sfz_daw" / "Accurate-SalamanderGrandPiano_flat.Recommended.sfz"
out = pathlib.Path(sys.argv[1]).resolve()
layers = int(sys.argv[sys.argv.index("--layers") + 1]) if "--layers" in sys.argv else 8
RATE = 48_000


def read(f):
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", f, "-f", "f32le", "-ac", "2", "-"], capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.float32).reshape(-1, 2).astype(np.float64)


def write(x, f):
    # Triangular dither, so the quiet end of a note fades into noise and not into steps.
    rng = np.random.default_rng(1)
    d = (rng.random(x.shape) - rng.random(x.shape)) / 32768
    pcm = np.clip(np.round((x + d) * 32767), -32768, 32767).astype("<i2")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "s16le", "-ar", str(RATE), "-ac", "2", "-i", "-", "-map_metadata", "-1", "-fflags", "+bitexact",
                    "-flags:a", "+bitexact", "-compression_level", "12", f], input=pcm.tobytes(), check=True)


def tail(x):
    """Where the note has sunk 50 dB below its own loudest moment. It fades out over the second and a half before that."""
    n = RATE // 20
    blocks = x[: len(x) // n * n].reshape(-1, n, 2)
    level = 20 * np.log10(np.sqrt((blocks ** 2).mean(axis=(1, 2))) + 1e-12)
    floor = max(level.max() - 50, -84)
    loud = np.nonzero(level > floor)[0]
    return min(len(x), (loud[-1] + 1) * n)


def one(name):
    x = read(root / "48khz24bit" / name)
    end = tail(x)
    y = x[:end].copy()
    f = min(len(y) // 2, RATE * 3 // 2)
    y[-f:] *= (np.cos(np.linspace(0, np.pi, f)) / 2 + 0.5)[:, None]
    to = out / "samples" / name.replace("#", "s")
    write(y, to)
    return name, len(x) / RATE, end / RATE, to.stat().st_size


lines = src.read_text("utf-8").replace("\r\n", "\n").split("\n")
notes = []
for l in lines:
    if "locc23=1" in l or re.search(r"48khz24bit\\rel|48khz24bit\\harm|48khz24bit\\pedal", l):
        break
    notes.append(l)
# The last header before the releases belongs to them.
while notes and "<region>" not in notes[-1]:
    notes.pop()
keep = [round(1 + i * 15 / (layers - 1)) for i in range(layers)]
done, body, low = set(), [], {}
for l in notes:
    m = re.search(r"sample=\.\.\\48khz24bit\\(\S+v(\d\d)\.flac)", l)
    if m:
        if int(m[2]) not in keep:
            continue
        done.add(m[1])
        l = l.replace(m[0], "sample=samples/" + m[1].replace("#", "s"))
        k = re.search(r"lokey=(\d+)", l)[1]
        l = re.sub(r"lovel=\d+", f"lovel={low.get(k, 1)}", l)
        low[k] = int((re.search(r"hivel=(\d+)", l) or [0, 127])[1]) + 1
    body.append(l)
changed = "// Changed for Kanade's phone version: 16-bit, 8 of the 16 velocity layers, quiet tails cut off, no release or pedal noises. tools/make_phone_piano.py"
(out / "samples").mkdir(parents=True, exist_ok=True)
(out / "piano.sfz").write_text(changed + "\n" + "\n".join(body) + "\n", "utf-8", newline="\n")
(out / "README.txt").write_text((root / "README.txt").read_text("utf-8", "replace") + "\n\n" + changed[3:] + "\n", "utf-8", newline="\n")
with cf.ThreadPoolExecutor(24) as pool:
    r = list(pool.map(one, sorted(done)))
print(f"{len(r)} samples, {sum(a[1] for a in r):.0f} s -> {sum(a[2] for a in r):.0f} s, {sum(a[3] for a in r) / 1e6:.0f} MB, {sum('<region>' in l for l in body)} regions")
# The app takes the piano out again when this changes (Files.kt).
h = hashlib.sha256()
for f in [out / "piano.sfz", *sorted((out / "samples").iterdir())]:
    h.update(f.name.encode() + f.read_bytes())
(out / "version.txt").write_text(h.hexdigest()[:16], "ascii")
