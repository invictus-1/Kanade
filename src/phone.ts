// The phone side of Kanade (src-tauri/gen/android/…/MainActivity.kt): songs, the screen and updates go through
// Android, which the page reaches as window.KanadePhone. On Windows none of this is there.
import type { UpdateInfo, UpdateProgress } from "./engine";
import { t } from "./words";

interface Bridge {
  /** Space the camera and the system's bars take, in pixels: "top,right,bottom,left". */
  insets(): string;
  songsFolder(): string;
  openedWith(): string;
  addSongs(): void;
  addFolder(): void;
  remove(path: string): boolean;
  stage(on: boolean): void;
  /** Keep the screen on, or let Android turn it off as usual. */
  awake(on: boolean): void;
  /** Kanade is about to play, or has stopped: other apps make way, and Kanade for them ("quiet"). */
  sound(on: boolean): void;
  lightBars(light: boolean): void;
  licences(): string;
  checkUpdate(): void;
  installUpdate(): void;
  openReleasePage(url: string): void;
}
interface News {
  insets: { insets: string };
  /** A song Kanade was opened with while it was running. */
  open: { path: string };
  copying: object;
  /** `not`: no MIDI files. `unread`: Android or the other app didn't give them. */
  added: { added: number; had: number; not: number; unread: number; full: boolean };
  nopicker: object;
  /** Headphones pulled out, a call, or another app that plays. */
  quiet: object;
  update: { update: { kind: "checked"; info: UpdateInfo } | { kind: "progress"; done: number; total: number } | { kind: "installing" } | { kind: "error"; why: string; of: "check" | "install" } };
}

declare global {
  interface Window {
    KanadePhone?: Bridge;
    __kanadePhone?: (json: string) => void;
    __kanadeBack?: () => boolean;
  }
}

/** `?phone` in a browser shows the phone's layout, for working on it. */
const preview = !window.KanadePhone && !("__TAURI_INTERNALS__" in window) && new URLSearchParams(location.search).has("phone");
export const bridge: Bridge | null = window.KanadePhone ?? (preview ? standIn() : null);
export const isPhone = !!bridge;

type Listener = (news: never) => void;
const listeners = new Map<keyof News, Set<Listener>>();

/** Listens for news from Android; returns the way to stop. */
export function onPhone<K extends keyof News>(kind: K, cb: (news: News[K]) => void): () => void {
  let set = listeners.get(kind);
  if (!set) listeners.set(kind, (set = new Set()));
  set.add(cb as Listener);
  return () => void set.delete(cb as Listener);
}

function place(insets: string) {
  const [t, r, b, l] = insets.split(",").map((n) => Number(n) || 0);
  const s = document.documentElement.style;
  s.setProperty("--in-t", t + "px");
  s.setProperty("--in-r", r + "px");
  s.setProperty("--in-b", b + "px");
  s.setProperty("--in-l", l + "px");
}

if (bridge) {
  document.documentElement.classList.add("is-phone");
  window.__kanadePhone = (json) => {
    const news = JSON.parse(json) as { kind: keyof News };
    listeners.get(news.kind)?.forEach((cb) => cb(news as never));
  };
  place(bridge.insets());
  onPhone("insets", (n) => place(n.insets));
}

// ---------- updates ----------
const WHY: Record<string, string> = {
  none: t("There is no version for phones on GitHub yet."),
  busy: t("GitHub is busy. Try again in a while."),
  offline: t("Kanade couldn't reach GitHub. Check the internet connection."),
  github: t("GitHub didn't answer properly. Try again later."),
  working: t("Kanade is still working on the last one."),
  newest: t("You have the latest version."),
  unsigned: t("The update couldn't be proven to be ours, so it wasn't downloaded."),
  key: t("The update couldn't be proven to be ours, so it wasn't used."),
  damaged: t("The download arrived damaged, so it wasn't used. Try again."),
  save: t("The update couldn't be saved. Check that the phone isn't full."),
  install: t("Android couldn't start the installation."),
  start: t("Android didn't install the update."),
  cancelled: t("Nothing was installed."),
};

function answer<T>(of: "check" | "install", ask: () => void, take: (u: News["update"]["update"]) => T | undefined): Promise<T> {
  return new Promise((yes, no) => {
    const off = onPhone("update", ({ update }) => {
      if (update.kind === "error") {
        if (update.of !== of) return;
        return off(), no(WHY[update.why] ?? WHY.github);
      }
      const v = take(update);
      if (v !== undefined) off(), yes(v);
    });
    ask();
  });
}

export const phoneUpdates = {
  check: () => answer("check", () => bridge!.checkUpdate(), (u) => (u.kind === "checked" ? u.info : undefined)),
  /** Ends when Android has the update; from there Android asks, and closes Kanade to install it. */
  install: () => answer("install", () => bridge!.installUpdate(), (u) => (u.kind === "installing" ? true : undefined)).then(() => {}),
  onProgress: (cb: (p: UpdateProgress) => void) => onPhone("update", ({ update: u }) => { if (u.kind === "progress") cb({ done: u.done, total: u.total }); }),
  /** Android's answer after the download: cancelled, or refused. */
  onRefused: (cb: (why: string) => void) => onPhone("update", ({ update: u }) => { if (u.kind === "error" && u.of === "install") cb(WHY[u.why] ?? WHY.start); }),
};

function standIn(): Bridge {
  const tell = (o: object) => void setTimeout(() => window.__kanadePhone?.(JSON.stringify(o)), 400);
  return {
    insets: () => new URLSearchParams(location.search).get("insets") ?? "0,0,0,0",
    songsFolder: () => "C:\\Users\\Preview\\Documents\\MIDI",
    openedWith: () => "",
    addSongs: () => tell({ kind: "added", added: 2, had: 1, not: 0, unread: 0, full: false }),
    addFolder: () => tell({ kind: "added", added: 12, had: 0, not: 3, unread: 0, full: false }),
    remove: () => true,
    stage: () => {},
    awake: () => {},
    sound: () => {},
    lightBars: () => {},
    licences: () => "The licences are in the app.",
    checkUpdate: () => tell({ kind: "update", update: { kind: "error", why: "none", of: "check" } }),
    installUpdate: () => tell({ kind: "update", update: { kind: "error", why: "cancelled", of: "install" } }),
    openReleasePage: (url) => void window.open(url, "_blank"),
  };
}
