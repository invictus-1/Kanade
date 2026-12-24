// Typed wrappers over the Rust commands in src-tauri/src/lib.rs.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { bridge, phoneUpdates } from "./phone";

export interface Instrument { id: string; name: string; detail: string; credit: string; available: boolean }
export interface LoadResult { id: string; regions: number; seconds: number }
/** k key, s start (s), d duration (s), v velocity, h hand (0 left, 1 right), t track */
export interface SongNote { k: number; s: number; d: number; v: number; h: 0 | 1; t: number }
export interface Track { index: number; name: string; notes: number; hand: "left" | "right" | null }
/** Each aspect is 0–1; score is 0–10; see engine/src/difficulty.rs. */
export interface Difficulty {
  level: 1 | 2 | 3 | 4 | 5; score: number;
  speed: number; stretch: number; leaps: number; chords: number; independence: number; reading: number; stamina: number;
  handSpeed: number; span: number; leapsPerMinute: number; hardestAt: number;
}
export interface Song { path: string; title: string; subtitle: string | null; difficulty: Difficulty; duration: number; bpm: number; /** How many the song has; `notes` holds fewer of a huge one. */ noteCount: number; notes: SongNote[]; tracks: Track[]; lowest: number; highest: number }
export interface SongFile { name: string; path: string }
export interface SongInfo {
  path: string; root: string; folder: string; title: string; subtitle: string | null; duration: number; notes: number; bpm: number;
  difficulty: Difficulty; low: number; high: number; handsFromFile: boolean; size: number; modified: number;
}
export interface RootInfo { path: string; name: string; songs: number; missing: boolean }
export interface Library { roots: RootInfo[]; songs: SongInfo[]; failed: string[]; milliseconds: number; fromCache: number }
export interface FolderSuggestion { path: string; name: string; songs: number }
export interface Score { perfect: number; good: number; wrong: number; missed: number; streak: number; bestStreak: number; count: number; last: "perfect" | "good" | "wrong" | "missed"; lastKey: number }
export interface Status { position: number; playing: boolean; finished: boolean; ready: boolean; voices: number; sampleRate: number; bufferFrames: number; overruns: number; instrument: string | null; waiting: boolean; score: Score }
export interface MidiDevices { inputs: string[]; connected: string | null; preferred: string | null; enabled: boolean }
export interface Practice { left: boolean; right: boolean; wait: boolean }
export interface Startup { firstRun: { theme?: string; folders?: string[] } | null; open: string | null; settings: boolean; /** The last run ended without closing. */ crashed: boolean }
export interface AudioInfo { available: boolean; device: string; sampleRate: number; error: string | null }
/** The latest release on GitHub; `notes` is GitHub Markdown, `size` the installer's bytes. */
export interface UpdateInfo { current: string; latest: string; newer: boolean; title: string; notes: string; page: string; published: string; size: number }
export interface UpdateProgress { done: number; total: number }
/** Something that went wrong (src-tauri/src/problems.rs). `when` is "2026-12-12 16:40"; `spot` a source file and line. */
export interface ProblemEntry { when: string; version: string; place: string; what: string; fix: string; code: number; detail: string; spot: string; times: number }
/** `report` is exactly what gets copied. */
export interface ProblemLog { on: boolean; list: ProblemEntry[]; report: string }
export interface WindowPrefs { remember: boolean; fullscreen: boolean }

const real = {
  instruments: () => invoke<Instrument[]>("instruments"),
  loadInstrument: (id: string) => invoke<LoadResult | null>("load_instrument", { id }),
  openSong: (path: string) => invoke<Song>("open_song", { path }),
  peekSong: (path: string) => invoke<Song>("peek_song", { path }),
  bundledSongs: () => invoke<SongFile[]>("bundled_songs"),
  scanLibrary: (folders: string[], force: boolean) => invoke<Library>("scan_library", { folders, force }),
  suggestFolders: () => invoke<FolderSuggestion[]>("suggest_folders"),
  play: () => invoke<void>("play"),
  pause: () => invoke<void>("pause"),
  seek: (seconds: number) => invoke<void>("seek", { seconds }),
  setSpeed: (speed: number) => invoke<void>("set_speed", { speed }),
  setVolume: (db: number) => invoke<void>("set_volume", { db }),
  noteOn: (key: number, velocity: number) => invoke<void>("note_on", { key, velocity }),
  noteOff: (key: number) => invoke<void>("note_off", { key }),
  control: (cc: number, value: number) => invoke<void>("control", { cc, value }),
  panic: () => invoke<void>("panic"),
  status: () => invoke<Status>("status"),
  audioInfo: () => invoke<AudioInfo>("audio_info"),
  /** Read once: the first call takes the setup's choices, so later calls get none. */
  startup: (() => {
    let once: Promise<Startup> | null = null;
    return () => (once ??= invoke<Startup>("startup"));
  })(),
  watchFolders: (folders: string[]) => invoke<number>("watch_folders", { folders }),
  midiDevices: () => invoke<MidiDevices | null>("midi_devices"),
  setMidiInput: (preferred: string | null, enabled: boolean) => invoke<MidiDevices | null>("set_midi_input", { preferred, enabled }),
  setPractice: (p: Practice) => invoke<void>("set_practice", { ...p }),
  setLoop: (from: number | null, to: number | null) => invoke<void>("set_loop", { from, to }),
  resetScore: () => invoke<void>("reset_score"),
  checkUpdate: () => invoke<UpdateInfo>("check_update"),
  /** Downloads the update, starts its installer and closes Kanade (progress: "update-progress"). */
  installUpdate: () => invoke<void>("install_update"),
  openReleasePage: (url: string) => invoke<void>("open_release_page", { url }),
  windowPrefs: () => invoke<WindowPrefs>("window_prefs"),
  setRememberWindow: (remember: boolean) => invoke<void>("set_remember_window", { remember }),
  /** Full screen on, off, or (no argument) the other way; returns the new state. */
  setFullscreen: (on?: boolean) => invoke<boolean>("set_fullscreen", { on: on ?? null }),
  /** The title bar's colour: red, green, blue. */
  setTitleBar: (colour: [number, number, number]) => invoke<void>("set_title_bar", { colour }),
  problemLog: () => invoke<ProblemLog>("problem_log"),
  /** Both say whether the file could be changed. */
  clearProblems: () => invoke<boolean>("clear_problems"),
  recordProblems: (on: boolean) => invoke<boolean>("record_problems", { on }),
  /** Where the page failed. It takes numbers only. */
  /** What the messages of the app's other half are written in. */
  speak: (language: string) => invoke<void>("speak", { language }),
  pageProblem: (whole: boolean, line: number, column: number) => invoke<void>("page_problem", { whole, line, column }),
  /** Subscribes to an engine event; returns the unsubscribe function. */
  on: <T,>(event: "midi-note" | "midi-devices" | "library-changed" | "update-progress" | "open-settings", cb: (payload: T) => void): (() => void) => {
    const p = listen<T>(event, (e) => cb(e.payload));
    return () => void p.then((u) => u());
  },
};

/** On a phone updates go through Android (phone.ts), and the system's bars follow the theme. */
if (bridge) {
  const on = real.on;
  const { play, pause } = real;
  Object.assign(real, {
    // Out of sight Kanade is silent: a play asked for just before the screen went dark comes too late.
    play: () => (document.hidden ? Promise.resolve() : (bridge!.sound(true), play())),
    pause: () => (bridge!.sound(false), pause()),
    checkUpdate: phoneUpdates.check,
    installUpdate: phoneUpdates.install,
    openReleasePage: async (url: string) => bridge!.openReleasePage(url),
    setTitleBar: async ([r, g, b]: [number, number, number]) => bridge!.lightBars(r * 0.3 + g * 0.59 + b * 0.11 > 140),
    on: ((event, cb) => (event === "update-progress" ? phoneUpdates.onProgress(cb as never) : on(event, cb))) as typeof real.on,
  } satisfies Partial<typeof real>);
}

/** Running in a plain browser (UI development): a silent stand-in with a simulated clock. */
export const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** Bach, Prelude in C, bars 1–8 (public domain): arpeggiated, two hands. Also the home screen's backdrop. */
export function preludeNotes(): SongNote[] {
  const bars = [[60, 64, 67, 72, 76], [60, 62, 69, 74, 77], [59, 62, 67, 74, 77], [60, 64, 67, 72, 76], [60, 64, 69, 76, 81], [60, 62, 66, 69, 74], [59, 62, 67, 74, 79], [59, 60, 64, 67, 72]];
  const s = 60 / 72 / 4, notes: SongNote[] = [];
  bars.forEach((b, i) => [0, 8].forEach((half) => {
    const t = (i * 16 + half) * s;
    notes.push({ k: b[0] - 12, s: t, d: 8 * s, v: 62, h: 0, t: 2 }, { k: b[1] - 12, s: t + s, d: 7 * s, v: 58, h: 0, t: 2 });
    [b[2], b[3], b[4], b[2], b[3], b[4]].forEach((k, j) => notes.push({ k, s: t + (2 + j) * s, d: s * 0.9, v: 64, h: 1, t: 1 }));
  }));
  return notes.sort((a, b) => a.s - b.s);
}

function makePreviewEngine(): typeof real {
  let pos = 0, at = performance.now(), playing = false, speed = 1, duration = 0;
  const cur = () => (playing ? pos + ((performance.now() - at) / 1000) * speed : pos);
  const set = (p: number, pl = playing) => { pos = p; at = performance.now(); playing = pl; };
  const lib = previewLibrary();
  let practice: Practice = { left: false, right: false, wait: false };
  let score = emptyScore();
  let problems = previewProblems();
  const demo = (path: string): Song => {
    const notes = preludeNotes();
    duration = Math.max(...notes.map((n) => n.s + n.d));
    const info = lib.songs.find((s) => s.path === path);
    return {
      path, title: info?.title ?? "Prelude in C major, BWV 846", subtitle: info?.subtitle ?? null,
      difficulty: info?.difficulty ?? previewDifficulty(2, 3), duration, bpm: 72, noteCount: notes.length, notes, tracks: [], lowest: 47, highest: 81,
    };
  };
  const ok = async () => {};
  return {
    instruments: async () => [
      { id: "accurate-salamander", name: "Accurate-Salamander", detail: "Yamaha C5, remastered and retuned · 16 layers", credit: "Accurate-Salamander Project · CC BY 3.0", available: true },
      { id: "salamander", name: "Salamander Grand", detail: "Yamaha C5, original recording · 16 layers", credit: "Salamander Grand Piano V3 by Alexander Holm · CC BY 3.0", available: true },
    ],
    loadInstrument: async (id) => { await new Promise((r) => setTimeout(r, 700)); return { id, regions: id === "salamander" ? 1121 : 1739, seconds: 0.7 }; },
    openSong: async (path) => { set(-2, false); return demo(path); },
    peekSong: async (path) => demo(path),
    bundledSongs: async () => [{ name: "Prelude in C (BWV 846)", path: "preview://prelude" }],
    scanLibrary: async (folders) => {
      await new Promise((r) => setTimeout(r, 350));
      const roots = lib.roots.filter((r) => folders.includes(r.path));
      return { ...lib, roots, songs: lib.songs.filter((s) => folders.includes(s.root)) };
    },
    suggestFolders: async () => lib.roots.map((r) => ({ path: r.path, name: r.name, songs: r.songs })),
    play: async () => set(cur(), true),
    pause: async () => set(cur(), false),
    seek: async (t) => set(t),
    setSpeed: async (x) => { set(cur()); speed = x; },
    setVolume: ok, noteOff: ok, control: ok, panic: ok,
    noteOn: async (key) => {
      if (!practice.left && !practice.right) return;
      // A stand-in judge: alternate perfect and good so the HUD can be seen.
      score = { ...score, count: score.count + 1, last: score.count % 3 ? "perfect" : "good", lastKey: key, streak: score.streak + 1 };
      if (score.last === "perfect") score.perfect++; else score.good++;
      score.bestStreak = Math.max(score.bestStreak, score.streak);
    },
    status: async () => {
      let finished = false;
      if (playing && duration && cur() >= duration) { set(duration, false); finished = true; }
      return { position: cur(), playing, finished, ready: true, voices: playing ? 12 : 0, sampleRate: 48000, bufferFrames: 480, overruns: 0, instrument: null, waiting: false, score };
    },
    watchFolders: async (f) => f.length,
    midiDevices: async () => ({ inputs: ["Preview Keyboard"], connected: "Preview Keyboard", preferred: null, enabled: true }),
    setMidiInput: async (preferred, enabled) => ({ inputs: ["Preview Keyboard"], connected: enabled ? "Preview Keyboard" : null, preferred, enabled }),
    setPractice: async (p) => { practice = p; score = emptyScore(); },
    setLoop: ok,
    resetScore: async () => { score = emptyScore(); },
    on: () => () => {},
    audioInfo: async () => ({ available: true, device: "Preview (no sound)", sampleRate: 48000, error: null }),
    startup: async () => ({ firstRun: null, open: null, settings: false, crashed: new URLSearchParams(location.search).has("crashed") }),
    checkUpdate: async () => {
      await new Promise((r) => setTimeout(r, 600));
      // One patch release ahead of this copy.
      const next = __APP_VERSION__.replace(/\d+$/, (n) => String(Number(n) + 1));
      return {
        current: __APP_VERSION__, latest: next, newer: true, title: `Kanade ${next}`, page: "https://github.com/invictus-1/Kanade/releases", published: new Date().toISOString(), size: 26.6e6,
        notes: ["A preview of the update notes.", "", "- **Smoother:** something got faster.", "- **New:** a `feature` you'll like."].join("\n"),
      };
    },
    installUpdate: async () => {
      await new Promise((r) => setTimeout(r, 900));
      throw new Error("Updating works in the installed app, not in the browser preview.");
    },
    openReleasePage: async (url) => void window.open(url, "_blank"),
    windowPrefs: async () => ({ remember: localStorage.getItem("kanade.previewRememberWindow") !== "false", fullscreen: !!document.fullscreenElement }),
    setRememberWindow: async (remember) => localStorage.setItem("kanade.previewRememberWindow", String(remember)),
    setFullscreen: async (on) => {
      const want = on ?? !document.fullscreenElement;
      if (want && !document.fullscreenElement) await document.documentElement.requestFullscreen().catch(() => {});
      if (!want && document.fullscreenElement) await document.exitFullscreen().catch(() => {});
      return want;
    },
    setTitleBar: async () => {},
    problemLog: async () => problems,
    clearProblems: async () => { problems = { ...problems, list: [], report: "" }; return true; },
    recordProblems: async (on) => { problems = { on, list: [], report: "" }; return true; },
    speak: async () => {},
    pageProblem: async (whole, line, column) => {
      const e: ProblemEntry = { when: "2026-12-12 16:40", version: __APP_VERSION__, place: "Kanade's window", what: whole ? "The whole window stopped working." : "Part of the window stopped working.", fix: "Close Kanade and open it again.", code: whole ? 4 : 3, detail: `page ${line}:${column}`, spot: "lib.rs 1", times: 1 };
      if (problems.on) problems = { ...problems, list: [e, ...problems.list] };
    },
  };
}

/** Made-up problems for UI work in the browser. */
function previewProblems(): ProblemLog {
  const v = __APP_VERSION__;
  return {
    on: true,
    list: [
      { when: "2026-12-12 16:40", version: v, place: "Opening a song", what: "The file is damaged, or isn't really a MIDI file.", fix: "Get the file again.", code: 31, detail: "", spot: "lib.rs 292", times: 1 },
      { when: "2026-12-11 09:12", version: v, place: "Playing sound", what: "Windows had no sound output Kanade could use.", fix: "Check that speakers or headphones are connected and picked in Windows' sound settings.", code: 10, detail: "", spot: "lib.rs 467", times: 214 },
      { when: "2026-12-08 21:03", version: v, place: "Reading the library", what: "The song list couldn't be saved, so the next start is slower.", fix: "Check that the disk isn't full.", code: 41, detail: "Windows error 112", spot: "library.rs 226", times: 1 },
    ],
    report: `Kanade ${v}, Windows 10.0.26300\n\n2026-12-12 16:40  Kanade ${v}\nOpening a song: The file is damaged, or isn't really a MIDI file.\ncode 31, lib.rs 292\n\n2026-12-11 09:12  Kanade ${v}\nPlaying sound: Windows had no sound output Kanade could use.\ncode 10, lib.rs 467, 214 times\n\n2026-12-08 21:03  Kanade ${v}\nReading the library: The song list couldn't be saved, so the next start is slower.\ncode 41, Windows error 112, library.rs 226\n`,
  };
}

export const emptyScore = (): Score => ({ perfect: 0, good: 0, wrong: 0, missed: 0, streak: 0, bestStreak: 0, count: 0, last: "perfect", lastKey: 0 });

function previewDifficulty(level: number, seed: number): Difficulty {
  const r = (i: number) => Math.min(1, Math.max(0, (level - 1) / 4 + Math.sin(seed * 7.3 + i * 2.1) * 0.22));
  return {
    level: level as Difficulty["level"], score: Math.round((level * 1.6 + r(9) * 1.2) * 10) / 10,
    speed: r(1), stretch: r(2), leaps: r(3), chords: r(4), independence: r(5), reading: r(6), stamina: r(7),
    handSpeed: Math.round((3 + level * 1.6) * 2) / 2, span: 8 + level, leapsPerMinute: Math.round(level * level * 4), hardestAt: 12 + seed * 7,
  };
}

/** A made-up library for UI work in the browser: well-known public-domain pieces. */
function previewLibrary(): Library {
  const root = "C:\\Users\\Preview\\Documents\\MIDI";
  const second = "C:\\Users\\Preview\\Music\\Piano";
  const pieces: [string, string, string | null, number, number][] = [
    ["Baroque/Bach", "Prelude in C major, BWV 846", null, 2, 140],
    ["Baroque/Bach", "Invention No. 1 in C major", null, 3, 85],
    ["Baroque/Bach", "Invention No. 8 in F major", null, 3, 70],
    ["Baroque/Bach", "Minuet in G major", null, 1, 95],
    ["Baroque/Bach", "Goldberg Variations – Aria", null, 3, 260],
    ["Baroque/Scarlatti", "Sonata in D minor, K. 141", null, 5, 250],
    ["Classical/Mozart", "Sonata No. 16 in C major – Allegro", null, 3, 280],
    ["Classical/Mozart", "Rondo alla Turca", null, 4, 210],
    ["Classical/Beethoven", "Für Elise", null, 2, 175],
    ["Classical/Beethoven", "Moonlight Sonata – Adagio sostenuto", null, 2, 360],
    ["Classical/Beethoven", "Moonlight Sonata – Presto agitato", null, 5, 420],
    ["Classical/Beethoven", "Pathétique – Adagio cantabile", null, 3, 300],
    ["Romantic/Chopin", "Nocturne Op. 9 No. 2", null, 3, 270],
    ["Romantic/Chopin", "Prelude Op. 28 No. 4", null, 1, 130],
    ["Romantic/Chopin", "Prelude Op. 28 No. 15 'Raindrop'", null, 3, 330],
    ["Romantic/Chopin", "Fantaisie-Impromptu", null, 5, 300],
    ["Romantic/Chopin", "Waltz Op. 64 No. 1 'Minute'", null, 4, 110],
    ["Romantic/Chopin", "Étude Op. 10 No. 3 'Tristesse'", null, 4, 250],
    ["Romantic/Liszt", "Liebestraum No. 3", null, 4, 290],
    ["Romantic/Liszt", "La Campanella", null, 5, 290],
    ["Romantic/Schumann", "Träumerei", null, 2, 160],
    ["Romantic/Grieg", "Arietta, Op. 12 No. 1", null, 1, 90],
    ["Impressionist/Debussy", "Clair de lune", null, 4, 300],
    ["Impressionist/Debussy", "Arabesque No. 1", null, 4, 255],
    ["Impressionist/Debussy", "The Girl with the Flaxen Hair", "La fille aux cheveux de lin", 3, 150],
    ["Impressionist/Satie", "Gymnopédie No. 1", null, 1, 200],
    ["Impressionist/Satie", "Gnossienne No. 1", null, 2, 220],
    ["Impressionist/Ravel", "Pavane pour une infante défunte", null, 3, 380],
    ["", "Canon in D", "Pachelbel, arr. for piano", 2, 300],
    ["", "Greensleeves", "Traditional", 1, 120],
    ["", "Sakura Sakura", "さくら さくら", 1, 95],
    ["", "Arirang", "아리랑", 1, 110],
  ];
  // ?songs=5000 grows the list with numbered copies, to try the library at scale.
  const want = Number(new URLSearchParams(location.search).get("songs")) || 0;
  for (let i = 0, n = pieces.length; pieces.length < Math.min(want, 50000); i++) {
    const [folder, title, subtitle, level, duration] = pieces[i % n];
    pieces.push([folder ? `${folder}/Set ${Math.floor(i / n / 20) + 1}` : `Extra ${Math.floor(i / n / 20) + 1}`, `${title} (${Math.floor(i / n) + 2})`, subtitle, (((level + i) % 5) + 1), duration + (i % 97)]);
  }
  const songs: SongInfo[] = pieces.map(([folder, title, subtitle, level, duration], i) => {
    const r = i % 5 === 4 ? second : root;
    const f = r === second ? folder.split("/").pop() ?? "" : folder;
    return {
      path: `${r}\\${f.replace(/\//g, "\\")}${f ? "\\" : ""}${title}.mid`, root: r, folder: f, title, subtitle, duration,
      notes: Math.round(duration * (1.5 + level * 1.7)), bpm: 60 + ((i * 17) % 90), difficulty: previewDifficulty(level, i),
      low: 33 + (i % 7), high: 84 + (i % 9), handsFromFile: i % 3 !== 0, size: 12000 + i * 731, modified: 1_760_000_000 + i * 86_400,
    };
  });
  const count = (r: string) => songs.filter((s) => s.root === r).length;
  return {
    roots: [{ path: root, name: "MIDI", songs: count(root), missing: false }, { path: second, name: "Piano", songs: count(second), missing: false }],
    songs, failed: [], milliseconds: 180, fromCache: songs.length,
  };
}

const base: typeof real = inTauri ? real : makePreviewEngine();
let loading: Promise<unknown> = Promise.resolve();
let loaded: string | null = null;

export const engine: typeof real = {
  ...base,
  // Songs load one at a time, in the order asked for, so the last one asked for is the
  // one the engine ends up holding (the library's previews and the player share it).
  openSong: (path) => {
    const p = loading.then(() => base.openSong(path)).then((s) => {
      loaded = path;
      return s;
    });
    loading = p.catch(() => {});
    return p;
  },
};

/** The song the engine's player holds now, whoever opened it. */
export const loadedSong = () => loaded;
