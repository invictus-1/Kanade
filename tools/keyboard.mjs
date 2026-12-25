// The keyboard and a screen reader in Kanade's main menu and in "Remove?", in a browser without a window and with the made-up
// library of the preview: node tools/keyboard.mjs <work folder>. Needs Edge, no phone and no internet.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const work = process.argv[2], own = join(work, "edge-" + process.pid), root = fileURLToPath(new URL("../", import.meta.url));
mkdirSync(own, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const soon = async (f, ms = 20000) => { for (const end = Date.now() + ms; ; await sleep(50)) { const v = await Promise.resolve().then(f).catch(() => null); if (v || Date.now() > end) return v; } };
let fails = 0;
const check = (name, ok, extra = "") => { console.log(ok ? "ok  " : "FAIL", name, ok ? "" : extra); if (!ok) fails++; };

const vite = await createServer({ root, configFile: join(root, "vite.config.ts"), logLevel: "error", cacheDir: join(work, "vite"), server: { port: 0, strictPort: false, hmr: false, watch: null } });
await vite.listen();
const edge = spawn(["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].find((f) => existsSync(f)),
  ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${own}`, "--no-first-run", "--mute-audio", "--disable-background-networking", "about:blank"], { stdio: "ignore" });
process.on("exit", () => edge.kill());
setTimeout(() => { console.log("FAIL took longer than 3 minutes"); process.exit(1); }, 180000).unref();

const port = await soon(() => readFileSync(join(own, "DevToolsActivePort"), "utf8").split("\n")[0]);
const page = await soon(async () => (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page"));
const ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
let id = 0; const waiting = new Map();
ws.onmessage = (m) => { const d = JSON.parse(m.data); waiting.get(d.id)?.(d); waiting.delete(d.id); };
const send = (method, params = {}) => new Promise((r) => { waiting.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
const js = async (expression) => { const r = (await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result; if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400)); return r.result.value; };
const KEYS = { Tab: 9, Enter: 13, ArrowDown: 40, ArrowUp: 38 };
const key = async (k) => { for (const type of ["rawKeyDown", ...(k === "Enter" ? ["char"] : []), "keyUp"]) await send("Input.dispatchKeyEvent", { type, key: k, code: k, windowsVirtualKeyCode: KEYS[k], ...(type === "char" ? { text: "\r" } : {}) }); };
const go = async (query, there) => { await send("Page.navigate", { url: vite.resolvedUrls.local[0] + query }); if (!(await soon(() => js(`!!(${there})`), 60000))) throw new Error(`${query || "the page"} never came: ${await js("document.body.innerText.slice(0, 300)")}`); };
const button = (text) => `[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === ${JSON.stringify(text)})`;
const at = () => js("document.activeElement?.textContent.trim().slice(0, 60)");
const shot = async (name) => writeFileSync(join(work, name), Buffer.from((await send("Page.captureScreenshot")).result.data, "base64"));
const ring = () => js(`(() => { const s = getComputedStyle(document.activeElement); return document.activeElement.matches(".home-item") && s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0; })()`);

await send("Page.enable"); await send("Emulation.setFocusEmulationEnabled", { enabled: true });
await go("", `document.querySelectorAll(".home-item").length > 1`);
check("nothing is outlined before a key is pressed", !(await js(`!!document.querySelector(".home-item:focus-visible")`)));
await shot("home-before.png");
await key("Tab");
check("Tab shows where it is in the main menu", await ring(), await at());
await sleep(900); await shot("home-tab.png");                     // the picture only: the line's own move has ended
await key("ArrowDown");
const lit = `document.querySelector(".home-item.is-sel")`;
check("the arrow keys take the keyboard along", await soon(() => js(`document.activeElement === ${lit} && ${lit} !== document.querySelector(".home-item")`), 3000), await at());
await key("ArrowUp");
check("and back", await soon(() => js(`document.activeElement === ${lit} && ${lit} === document.querySelector(".home-item")`), 3000), await at());

// Another screen: its title has the keyboard, without an outline.
const title = (name) => soon(() => js(`!document.querySelector(".is-leaving") && document.activeElement.matches("h1, .song-title") && getComputedStyle(document.activeElement).outlineStyle === "none" && document.activeElement.textContent === ${JSON.stringify(name)}`), 5000);
// Side by side in a flex box is a gap for the eye only, and a plain space between them never reaches a screen reader: it
// says "Today1". What it is given is asked here: the pieces of text in each button and switch, and the line under a song's title.
const stuck = async () => {
  const { nodes } = (await send("Accessibility.getFullAXTree")).result, by = new Map(nodes.map((n) => [n.nodeId, n]));
  const texts = (n) => (n.role?.value === "StaticText" ? [n.name.value] : (n.childIds ?? []).flatMap((c) => texts(by.get(c)))), found = [];
  for (const n of nodes) if (["button", "LabelText"].includes(n.role?.value)) texts(n).forEach((t, i, all) => { if (i && /[\p{L}\p{N}%]$/u.test(all[i - 1]) && /^[\p{L}\p{N}]/u.test(t)) found.push(all[i - 1] + "|" + t); });
  return [...found, ...await js(`[...document.querySelectorAll(".song-sub, .row-sub, .statusline, .folder-row-text, .credits li")].flatMap((e) => [...e.children].filter((c) => c.textContent.trim() && c.nextElementSibling?.textContent.trim()).map((c) => c.textContent + "|" + c.nextElementSibling.textContent))`)];
};
// And they take no room: without them every single thing is where it was.
const places = () => js(`JSON.stringify([...document.querySelectorAll(".shell *:not(.apart)")].filter((e) => !e.closest("svg, [aria-hidden], .home-stage")).map((e) => [e.offsetLeft, e.offsetTop, e.offsetWidth, e.offsetHeight]))`);
const apart = async (where) => {
  const all = await stuck(); check("words stay apart: " + where, !all.length, all.join("; "));
  await sleep(700); const before = await places();
  await js(`document.head.insertAdjacentHTML("beforeend", "<style id=bare>.apart { display: none }</style>")`); const bare = await places(); await js(`document.querySelector("#bare").remove()`);
  const a = JSON.parse(before), b = JSON.parse(bare), moved = a.filter((x, i) => String(x) !== String(b[i]));
  check("and nothing moves for it: " + where, a.length === b.length && !moved.length, `${moved.length} of ${a.length}: ${JSON.stringify(moved.slice(0, 3))}`);
};
await apart("main menu");
await js(`document.querySelectorAll(".home-item")[0].focus()`); await key("Enter");
check("the library is said", await title("Library"), await at());
await apart("where the songs are");
await js(`document.querySelector(".suggest-row").click()`); await soon(() => js(`!!document.querySelector(".side-item")`)); await sleep(500); await apart("folders");
await js(`document.querySelector(".side-item").click()`); await soon(() => js(`!!document.querySelector("[data-path]")`)); await js(`document.querySelector("[data-path]").click()`); await sleep(300);
await apart("library");
await js(`document.querySelector(".row-play").click()`);
check("the player says its song", await soon(() => js(`document.activeElement.matches(".song-title[role=heading]")`), 8000), await at());
await sleep(500); await apart("player");
await js(`document.querySelector(".topbar .back").click()`); check("and back", await title("Library"), await at());
await js(`document.querySelector(".lib-top .back").click()`); check("the main menu is said", await title("Kanade"), await at());
await js(`[...document.querySelectorAll(".home-item")].find((b) => b.textContent.startsWith("Settings")).click()`); check("the settings are said", await title("Settings"), await at());
for (let i = 0, n = await js(`document.querySelectorAll(".side-item").length`); i < n; i++) { await js(`document.querySelectorAll(".side-item")[${i}].click()`); await sleep(250); await apart("settings " + (i + 1)); }

// "Remove?" belongs to the phone.
await go("?phone", `document.querySelectorAll(".home-item").length > 1`);
await js(`document.querySelector(".home-item").click()`);
const REMOVE = "Remove from Kanade";
await soon(() => js(`!!document.querySelector(".song-row, .lib-row, [data-path], .kd-songcard")`));
await js(process.env.OPEN ?? `document.querySelector(".song-row, .lib-row, [data-path], .kd-songcard").click()`);
if (!(await soon(() => js(`!!${button(REMOVE)}`), 5000))) { await shot("phone.png"); throw new Error("no song's page: " + (await js("document.body.innerHTML.slice(-3000)"))); }
await js(`${button(REMOVE)}.focus()`); await key("Enter");
await soon(() => js(`!!document.querySelector(".confirm")`));
check("the question is said", (await js(`document.querySelector(".confirm [role=alert]")?.textContent`)) === "Really remove it?");
check("and the keyboard is on Keep", (await at()) === "Keep", await at());
await key("Enter"); await soon(() => js(`!document.querySelector(".confirm")`));
check("Keep gives the keyboard back to the button", (await at()) === REMOVE, await at());
await key("Enter"); await soon(() => js(`!!document.querySelector(".confirm")`));
check("the question goes by itself", await soon(() => js(`!document.querySelector(".confirm")`), 12000));
check("and gives the keyboard back too", (await at()) === REMOVE, await at());
await key("Enter"); await soon(() => js(`!!document.querySelector(".confirm")`)); await js("document.activeElement.blur()");
await soon(() => js(`!document.querySelector(".confirm")`), 12000);
check("but takes it from nowhere else", !(await js(`document.activeElement === ${button(REMOVE)}`)), await at());

console.log(fails ? `${fails} failed` : "all passed");
await send("Browser.close"); await vite.close(); await Promise.race([new Promise((r) => edge.once("exit", r)), sleep(5000)]);
process.exit(fails ? 1 : 0);
