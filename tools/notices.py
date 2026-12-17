"""Collects the licence texts of everything built into Kanade and its setup.

Run after changing dependencies:  python tools/notices.py
"""
import json, pathlib, subprocess

root = pathlib.Path(__file__).resolve().parent.parent
texts, missing = {}, []


def add(folder, label):
    files = [f for f in sorted(folder.rglob("*")) if f.is_file() and len(f.relative_to(folder).parts) <= 2 and "node_modules" not in f.relative_to(folder).parts
             and f.name.upper().startswith(("LICENSE", "LICENCE", "COPYING", "NOTICE", "COPYRIGHT"))]
    if not files and label not in missing:
        missing.append(label)
    for f in files:
        text = "\n".join(line.rstrip() for line in f.read_text("utf-8", "replace").strip().splitlines())
        texts.setdefault(text, []).append(label)


for crate in (".",):
    meta = json.loads(subprocess.check_output(
        ["cargo", "metadata", "--format-version", "1", "--locked", "--filter-platform", "x86_64-pc-windows-msvc", "--filter-platform", "aarch64-linux-android"], cwd=root / crate))
    packages = {p["id"]: p for p in meta["packages"]}
    nodes = {n["id"]: n for n in meta["resolve"]["nodes"]}
    todo, used = [i for i, p in packages.items() if not p["source"]], set()
    while todo:
        at = todo.pop()
        if at not in used:
            used.add(at)
            todo += [d["pkg"] for d in nodes[at]["deps"] if any(k["kind"] is None for k in d["dep_kinds"])]
    for p in sorted((packages[i] for i in used if packages[i]["source"]), key=lambda p: p["name"]):
        add(pathlib.Path(p["manifest_path"]).parent, f'{p["name"]} {p["version"]} ({p["license"]})')

# sfizz.dll, and the libraries inside it
sfizz = root / "third_party" / "sfizz"
for f in sorted(sfizz.rglob("*")):
    part = f.relative_to(sfizz).parts
    if f.is_file() and f.name.upper().startswith(("LICENSE", "LICENCE", "COPYING")) and not {"build", "build-vs", "tests", "xmms", "cxxopts"} & set(part):
        text = "\n".join(line.rstrip() for line in f.read_text("utf-8", "replace").strip().splitlines())
        texts.setdefault(text, []).append("sfizz" if len(part) == 1 else f"{part[-2]} (in sfizz)")

lock = json.loads((root / "package-lock.json").read_text("utf-8"))["packages"]
for path, p in sorted(lock.items()):
    if path and not p.get("dev") and not p.get("optional"):
        add(root / path, f'{path.split("node_modules/")[-1]} {p["version"]} ({p.get("license", "see its page")})')

out = "Kanade is built with the work of many people. Thank you.\n"
for text, labels in sorted(texts.items(), key=lambda t: t[1][0].lower()):
    out += "\n" + "=" * 80 + "\n" + "\n".join(dict.fromkeys(labels)) + "\n" + "-" * 80 + "\n" + text + "\n"
if missing:
    out += "\n" + "=" * 80 + "\nAlso used, under the licence named beside each:\n" + "\n".join(missing) + "\n"
(root / "licenses").mkdir(exist_ok=True)
(root / "licenses" / "libraries.txt").write_text(out, "utf-8", newline="\n")
print(f"{len(texts)} texts, {len(missing)} without a licence file")
