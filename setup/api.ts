// The setup program's commands, with a stand-in for previewing the screens in a browser.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import { decimal, t } from "../src/words";

export interface SetupInfo {
  mode: "install" | "uninstall";
  version: string;
  hasPayload: boolean;
  test: boolean;
  /** Started with --update (Kanade's "Update now", Seikatsu): update without asking. Kanade isn't opened by itself. */
  quick: boolean;
  /** With --stay (Kanade's own "Update now"): the finished page waits for Open Kanade or Close. Otherwise it closes by itself. */
  stay: boolean;
  bytes: number;
  /** Bytes the web installer downloads (0 offline). */
  download: number;
  files: number;
  defaultDir: string;
  /** The install being updated, with the choices it was made with. */
  existing: { dir: string; version: string; desktop: boolean; startMenu: boolean; associate: boolean } | null;
  hasUserData: boolean;
}
export interface Room { free: number | null; need: number; download: number }
export interface Suggestion { path: string; name: string; songs: number }
export interface InstallOptions { dir: string; desktop: boolean; startMenu: boolean; associate: boolean; theme: string; folders: string[] }
export interface Progress { phase: "files" | "download" | "finishing"; done: number; total: number; file: string }
export interface Finished { ok: boolean; error: string | null; /** What an uninstall had to leave behind. */ left?: string | null }

export const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

type Off = () => void;
interface Api {
  info(): Promise<SetupInfo>;
  /** What an install into this folder takes. An update keeps the pianos that haven't changed. */
  room(dir: string): Promise<Room>;
  suggest(): Promise<Suggestion[]>;
  install(o: InstallOptions): Promise<void>;
  uninstall(keepData: boolean): Promise<void>;
  launch(dir: string): Promise<void>;
  pickFolder(start?: string): Promise<string | null>;
  onProgress(cb: (p: Progress) => void): Promise<Off>;
  onFinished(cb: (f: Finished) => void): Promise<Off>;
  show(): void;
  minimize(): void;
  close(): void;
}

const real: Api = {
  info: () => invoke("setup_info"),
  room: (dir) => invoke("room", { dir }),
  suggest: () => invoke("suggest_library"),
  install: (options) => invoke("install", { options }),
  uninstall: (keepData) => invoke("uninstall", { keepData }),
  launch: (dir) => invoke("launch", { dir }),
  pickFolder: async (start) => {
    const r = await open({ directory: true, multiple: false, defaultPath: start });
    return typeof r === "string" ? r : null;
  },
  onProgress: (cb) => listen<Progress>("progress", (e) => cb(e.payload)),
  onFinished: (cb) => listen<Finished>("finished", (e) => cb(e.payload)),
  show: () => void getCurrentWindow().show(),
  minimize: () => void getCurrentWindow().minimize(),
  close: () => void getCurrentWindow().close(),
};

// ---- browser stand-in ----
const params = typeof location !== "undefined" ? new URLSearchParams(location.search) : new URLSearchParams();
const web = params.has("web");
const listeners = { progress: new Set<(p: Progress) => void>(), finished: new Set<(f: Finished) => void>() };
const FAKE_FILES = [
  ["kanade.exe", 14e6], ["sfizz.dll", 4e6],
  ...Array.from({ length: 24 }, (_, i) => [`instruments/accurate-salamander/48khz24bit/${String(21 + i * 3).padStart(3, "0")}_v${(i % 16) + 1}.flac`, 31e6] as const),
  ...Array.from({ length: 22 }, (_, i) => [`instruments/salamander/Samples/${"CDEFGAB"[i % 7]}${1 + (i % 7)}v${(i % 16) + 1}.flac`, 32e6] as const),
  ["songs/Prelude in C (BWV 846).mid", 4e3],
] as const;

function simulate(kind: "install" | "uninstall") {
  const total = FAKE_FILES.reduce((s, f) => s + f[1], 0);
  const seconds = Number(params.get("seconds") ?? (kind === "install" ? 9 : 4));
  const t0 = performance.now();
  const tick = () => {
    const k = Math.min(1, (performance.now() - t0) / (seconds * 1000));
    // Uneven like a real disk: bursts and stalls.
    const eased = k + Math.sin(k * 40) * 0.006 * (1 - k);
    let done = Math.max(0, Math.min(total, eased * total)), acc = 0, file = "";
    for (const [name, size] of FAKE_FILES) { if (acc + size >= done) { file = name; break; } acc += size; }
    const phase = web && file.startsWith("instruments/") ? "download" : "files";
    if (kind === "uninstall") listeners.progress.forEach((cb) => cb({ phase: "files", done: Math.round(k * 300), total: 300, file }));
    else listeners.progress.forEach((cb) => cb({ phase, done, total, file }));
    if (k < 1) setTimeout(tick, 33);
    else {
      let s = 0;
      const fin = () => {
        listeners.progress.forEach((cb) => cb({ phase: "finishing", done: s, total: 3, file: ["Uninstall Kanade.exe", "Shortcuts", "Registry", ""][s] }));
        if (s++ < 3) setTimeout(fin, 260);
        else {
          const fail = params.get("fail");
          listeners.finished.forEach((cb) => cb(fail ? { ok: false, error: fail === "1" ? "Kanade is open. Close it, then try again." : fail } : { ok: true, error: null }));
        }
      };
      fin();
    }
  };
  setTimeout(tick, 200);
}

const preview: Api = {
  info: async () => ({
    mode: params.get("mode") === "uninstall" ? "uninstall" : "install",
    version: __APP_VERSION__,
    hasPayload: true,
    test: false,
    quick: params.has("quick"),
    stay: params.has("stay"),
    bytes: FAKE_FILES.reduce((s, f) => s + f[1], 0),
    download: web ? 1.56e9 : 0,
    files: 1408,
    defaultDir: "C:\\Users\\you\\AppData\\Local\\Programs\\Kanade",
    existing: params.has("update") || params.has("quick") ? { dir: "C:\\Users\\you\\AppData\\Local\\Programs\\Kanade", version: "0.1.0", desktop: false, startMenu: true, associate: true } : null,
    hasUserData: true,
  }),
  room: async () => ({ free: 212e9, need: params.has("update") ? 24e6 : FAKE_FILES.reduce((s, f) => s + f[1], 0), download: web && !params.has("update") ? 1.56e9 : 0 }),
  suggest: () =>
    new Promise((r) =>
      setTimeout(() => r(params.get("empty") ? [] : [
        { path: "C:\\Users\\you\\Documents\\Synthesia", name: "Synthesia", songs: 478 },
        { path: "C:\\Users\\you\\Music\\MIDI", name: "MIDI", songs: 62 },
        { path: "C:\\Users\\you\\Downloads", name: "Downloads", songs: 7 },
      ]), 1100)),
  install: async () => simulate("install"),
  uninstall: async () => simulate("uninstall"),
  launch: async () => {},
  pickFolder: async () => "C:\\Users\\you\\Music\\Piano",
  onProgress: async (cb) => { listeners.progress.add(cb); return () => listeners.progress.delete(cb); },
  onFinished: async (cb) => { listeners.finished.add(cb); return () => listeners.finished.delete(cb); },
  show: () => {},
  minimize: () => {},
  close: () => {},
};

export const api: Api = inTauri ? real : preview;

export function fmtBytes(n: number) {
  if (n >= 1e9) return t("{n} GB", { n: decimal(n / 1e9, n >= 10e9 ? 0 : 2) });
  if (n >= 1e6) return t("{n} MB", { n: Math.round(n / 1e6) });
  if (n >= 1e3) return t("{n} KB", { n: Math.round(n / 1e3) });
  return t("{n} B||bytes", { n });
}
