// Captures the README's screenshots from the browser previews, which use a made-up library of
// public-domain pieces (nothing from this PC). Start both previews first:
//   npx vite --port 1430
//   npx vite --config vite.setup.config.ts        (port 1431)
//   node tools/readme-shots.mjs
// Writes docs/screenshots/*.png. Uses Chrome or Edge, headless, through its DevTools protocol.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const APP = "http://localhost:1430/";
const SETUP = "http://localhost:1431/";
const OUT = path.resolve("docs/screenshots");
const PORT = 9333;
const BROWSERS = [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
];

// ---------- a lived-in library ----------
const MIDI = "C:\\Users\\Preview\\Documents\\MIDI";
const PIANO = "C:\\Users\\Preview\\Music\\Piano";
const song = (folder, title) => `${MIDI}\\${folder.replace(/\//g, "\\")}\\${title}.mid`;
const PRELUDE = song("Baroque/Bach", "Prelude in C major, BWV 846");
const CLAIR = song("Impressionist/Debussy", "Clair de lune");
const ELISE = song("Classical/Beethoven", "Für Elise");
const NOCTURNE = song("Romantic/Chopin", "Nocturne Op. 9 No. 2");
const ARABESQUE = song("Impressionist/Debussy", "Arabesque No. 1");
const day = 86_400_000, now = Date.now();
const progress = (plays, minutes, completions, bestAccuracy, bestSpeed, mastered = false) =>
  ({ plays, seconds: minutes * 60, lastAt: now - plays * day, completions, bestAccuracy, bestSpeed, mastered });
const STORAGE = {
  "kanade.settings": {
    theme: "noir", piano: "accurate-salamander", volume: 80, folders: [MIDI, PIANO], effects: true, effect: "bloom", intensity: "normal",
    labels: true, fullKeyboard: true, leadIn: 2, window: 3.2, hands: "none", wait: true, checkUpdates: true, noteSize: 100,
  },
  "kanade.settingsVersion": 2,
  "kanade.updateCheckedAt": now,
  "kanade.recents": [PRELUDE, CLAIR, ELISE, NOCTURNE].map((p, i) => ({ path: p, at: now - i * day })),
  "kanade.favourites": [CLAIR, NOCTURNE, PRELUDE],
  "kanade.progress": {
    [PRELUDE]: progress(14, 52, 9, 0.97, 1, true),
    [CLAIR]: progress(6, 31, 2, 0.84, 0.75),
    [ELISE]: progress(9, 27, 5, 0.91, 1),
    [NOCTURNE]: progress(3, 14, 1, 0.72, 0.6),
    [ARABESQUE]: progress(2, 8, 0, null, null),
  },
};

// Helpers available to every scenario (runs in the page).
const HELPERS = `
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const byText = (sel, re) => [...document.querySelectorAll(sel)].find((e) => re.test(e.textContent.trim()));
const click = async (sel, re, ms = 700) => { const e = byText(sel, re); if (!e) throw new Error("missing " + sel + " " + re); e.click(); await wait(ms); };
const quiet = () => { const s = document.createElement("style"); s.textContent = ".toasts{display:none!important} .statusline{visibility:hidden} *{caret-color:transparent}"; document.head.appendChild(s); };
const openSong = async (title) => {
  await click("button", /^Play\\d/, 900);
  const row = byText(".song-row", new RegExp("^" + title));
  row.querySelector(".row-play").click();
  await wait(1400);
};
// Presses keys on the on-screen piano (practice scoring counts them).
const pressHints = async (times) => {
  const keys = document.querySelector(".keys");
  for (let i = 0; i < times; i++) {
    const hint = document.querySelector(".keys .is-hint-right, .keys .is-hint-left");
    if (!hint) break;
    const r = hint.getBoundingClientRect(), x = r.left + r.width / 2, y = r.bottom - 12;
    keys.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: x, clientY: y, pointerId: 50 + i, button: 0 }));
    await wait(90);
    keys.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, clientX: x, clientY: y, pointerId: 50 + i, button: 0 }));
    await wait(60);
  }
};
`;

const SHOTS = [
  {
    name: "player", url: APP, width: 1600, height: 1000,
    run: `quiet(); await openSong("Prelude in C major"); document.querySelector('[aria-label^="Play ("]').click(); await wait(6800);`,
  },
  {
    name: "practice", url: APP, width: 1600, height: 1000, settings: { hands: "right", wait: false, noteSize: 120 },
    run: `quiet(); await openSong("Prelude in C major");
      document.querySelector('[aria-label^="Play ("]').click(); await wait(2600);
      // Play along on the computer keyboard (A-K); practice scoring counts each key.
      for (const code of ["KeyA", "KeyD", "KeyG", "KeyJ", "KeyK", "KeyG", "KeyD", "KeyA", "KeyF", "KeyH", "KeyK", "KeyH", "KeyF", "KeyD"]) {
        window.dispatchEvent(new KeyboardEvent("keydown", { code, key: code.slice(3).toLowerCase(), bubbles: true }));
        await wait(140);
        window.dispatchEvent(new KeyboardEvent("keyup", { code, key: code.slice(3).toLowerCase(), bubbles: true }));
        await wait(120);
      }
      await wait(500);`,
  },
  {
    name: "home", url: APP, width: 1600, height: 1000,
    run: `quiet(); await wait(3200);`,
  },
  {
    name: "library", url: APP, width: 1600, height: 1000,
    run: `quiet(); await click("button", /^Play\\d/, 1100);
      byText(".song-row", /^Clair de lune/).click(); await wait(1400);`,
  },
  {
    name: "folders", url: APP, width: 1600, height: 1000,
    run: `quiet(); await click("button", /^Play\\d/, 1100);
      await click(".tree-label", /^MIDI/, 900);
      byText(".song-row", /^Canon in D/)?.click(); await wait(1200);`,
  },
  ...["ivory", "amethyst", "velvet", "rosewood"].map((theme) => ({
    name: `theme-${theme}`, url: APP, width: 1600, height: 1000, settings: { theme }, part: true,
    run: `quiet(); await openSong("Für Elise"); document.querySelector('[aria-label^="Play ("]').click(); await wait(5200);`,
  })),
  {
    name: "installer", url: SETUP + "?web=1&auto=1&seconds=16", width: 900, height: 560, scale: 2,
    run: `await wait(14500);`,
  },
];

// ---------- DevTools protocol ----------
function launch() {
  const exe = BROWSERS.find((b) => fs.existsSync(b));
  if (!exe) throw new Error("Chrome or Edge wasn't found.");
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "kanade-shots-"));
  const proc = spawn(exe, [
    "--headless=new", `--remote-debugging-port=${PORT}`, "--remote-allow-origins=*", `--user-data-dir=${profile}`,
    "--hide-scrollbars", "--mute-audio", "--no-first-run", "--autoplay-policy=no-user-gesture-required", "about:blank",
  ], { stdio: "ignore" });
  return { proc, profile };
}

async function connect() {
  for (let i = 0; i < 50; i++) {
    try {
      const pages = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const page = pages.find((p) => p.type === "page");
      if (page) return cdp(page.webSocketDebuggerUrl);
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("The browser didn't start.");
}

function cdp(url) {
  const ws = new WebSocket(url);
  let id = 0;
  const pending = new Map(), waiters = [];
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
    } else if (msg.method) {
      for (const w of waiters.splice(0)) (w.method === msg.method ? w.resolve(msg.params) : waiters.push(w));
    }
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const n = ++id;
    pending.set(n, { resolve, reject });
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  const once = (method) => new Promise((resolve) => waiters.push({ method, resolve }));
  return new Promise((resolve) => (ws.onopen = () => resolve({ send, once, close: () => ws.close() })));
}

async function evaluate(c, code) {
  const r = await c.send("Runtime.evaluate", { expression: `(async () => { ${HELPERS}\n${code}\n })()`, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
}

async function load(c, url) {
  const loaded = c.once("Page.loadEventFired");
  await c.send("Page.navigate", { url });
  await loaded;
}

async function capture(c, shot) {
  await c.send("Emulation.setDeviceMetricsOverride", { width: shot.width, height: shot.height, deviceScaleFactor: shot.scale ?? 1, mobile: false });
  await load(c, shot.url);
  // Seed the library, then start the app on it.
  const storage = { ...STORAGE, "kanade.settings": { ...STORAGE["kanade.settings"], ...shot.settings } };
  await evaluate(c, `localStorage.clear(); ${Object.entries(storage).map(([k, v]) => `localStorage.setItem(${JSON.stringify(k)}, ${JSON.stringify(JSON.stringify(v))});`).join("\n")}
    // The page saves its own settings as it unloads; keep that from overwriting the seed.
    Storage.prototype.setItem = () => {};`);
  await load(c, shot.url);
  await evaluate(c, `await document.fonts.ready; await wait(600); ${shot.run}`);
  const { data } = await c.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  const file = path.join(OUT, `${shot.name}.png`);
  fs.writeFileSync(file, Buffer.from(data, "base64"));
  console.log(`${shot.name}.png  ${Math.round(fs.statSync(file).size / 1024)} KB`);
}

/** The four other themes side by side, drawn by the browser from the captures. */
async function themeCollage(c) {
  const names = ["ivory", "amethyst", "velvet", "rosewood"];
  const label = { ivory: "Ivory", amethyst: "Amethyst", velvet: "Velvet", rosewood: "Rosewood" };
  const imgs = names.map((n) => `data:image/png;base64,${fs.readFileSync(path.join(OUT, `theme-${n}.png`)).toString("base64")}`);
  const html = `<!doctype html><meta charset="utf-8"><style>
    body{margin:0;background:#0b0a08;font:600 22px/1 system-ui,sans-serif;color:#d8b45c}
    .g{display:grid;grid-template-columns:1fr 1fr;gap:16px;padding:16px}
    figure{margin:0;position:relative}img{display:block;width:100%;border-radius:10px;box-shadow:0 8px 30px rgba(0,0,0,.5)}
    figcaption{position:absolute;left:22px;top:64px;padding:7px 14px;border-radius:999px;background:rgba(11,10,8,.78);letter-spacing:.02em}
  </style><div class="g">${names.map((n, i) => `<figure><img src="${imgs[i]}"><figcaption>${label[n]}</figcaption></figure>`).join("")}</div>`;
  const page = path.join(os.tmpdir(), "kanade-themes.html");
  fs.writeFileSync(page, html);
  await c.send("Emulation.setDeviceMetricsOverride", { width: 1600, height: 1016, deviceScaleFactor: 1, mobile: false });
  await load(c, "file:///" + page.replace(/\\/g, "/"));
  await evaluate(c, `await Promise.all([...document.images].map((i) => i.decode()));`);
  const { data } = await c.send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(path.join(OUT, "themes.png"), Buffer.from(data, "base64"));
  for (const n of names) fs.rmSync(path.join(OUT, `theme-${n}.png`));
  console.log("themes.png");
}

fs.mkdirSync(OUT, { recursive: true });
const { proc } = launch();
try {
  const c = await connect();
  await c.send("Page.enable");
  const only = process.argv.slice(2);
  for (const shot of SHOTS) if (!only.length || only.some((o) => shot.name.startsWith(o))) await capture(c, shot);
  if (!only.length || only.includes("themes")) await themeCollage(c);
  c.close();
} finally {
  proc.kill();
}
