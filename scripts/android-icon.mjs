// node scripts/android-icon.mjs: the phone's icon, in the two layers Android crops to the phone's own shape.
// The drawing is src-tauri/app-icon.png without its tile, small enough to stay whole in a circle.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const res = "src-tauri/gen/android/app/src/main/res", tmp = mkdtempSync(join(tmpdir(), "kanade-icon-"));
const defs = `<defs>
  <linearGradient id="b" x2="0" y2="1"><stop stop-color="#392c1a"/><stop offset="1" stop-color="#110e0a"/></linearGradient>
  <linearGradient id="n" x2="0" y2="1"><stop stop-color="#fffac8"/><stop offset="1" stop-color="#de9c30"/></linearGradient>
  <linearGradient id="k" x2="0" y2="1"><stop stop-color="#fff5a8"/><stop offset="1" stop-color="#eda338"/></linearGradient>
</defs>`;
const box = (x, y, w, h, r, fill) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}"/>`;
const art = [
  box(320, 112, 160, 80, 34, "#ffda74"), box(528, 96, 176, 288, 48, "url(#n)"), box(112, 224, 176, 160, 48, "#8aabdf"),
  ...[112, 320, 528, 736].map((x) => box(x, 448, 176, 448, 32, x === 528 ? "url(#k)" : "#fff2d9")),
  ...[240, 448, 656].map((x) => box(x, 432, 128, 256, 24, "#18161b")),
].join("");
const k = 0.062; // the drawing's farthest corner stays inside the circle that always shows (33 of 108 units)
const layer = (body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 108 108" width="432" height="432">${defs}${body}</svg>`;
const layers = {
  ic_launcher_foreground: layer(`<g transform="translate(${54 - 512 * k} ${54 - 496 * k}) scale(${k})">${art}</g>`),
  ic_launcher_background: layer('<rect width="108" height="108" fill="url(#b)"/>'),
};
const sizes = { mdpi: 108, hdpi: 162, xhdpi: 216, xxhdpi: 324, xxxhdpi: 432 };
for (const [name, svg] of Object.entries(layers)) {
  const file = join(tmp, `${name}.svg`);
  writeFileSync(file, svg);
  execFileSync(process.execPath, ["node_modules/@tauri-apps/cli/tauri.js", "icon", file, "-o", tmp, ...Object.values(sizes).flatMap((s) => ["-p", String(s)])], { stdio: "ignore" });
  for (const [d, s] of Object.entries(sizes)) writeFileSync(`${res}/mipmap-${d}/${name}.png`, readFileSync(join(tmp, `${s}x${s}.png`)));
}
mkdirSync(`${res}/mipmap-anydpi-v26`, { recursive: true });
writeFileSync(`${res}/mipmap-anydpi-v26/ic_launcher.xml`, `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@mipmap/ic_launcher_background"/>
    <foreground android:drawable="@mipmap/ic_launcher_foreground"/>
</adaptive-icon>
`);
console.log(`the icon's two layers are in ${res}`);
