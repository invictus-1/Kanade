import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { K } from "./ds";
import { engine, inTauri, type UpdateInfo, type AudioInfo, type FolderSuggestion, type Instrument, type Library as LibraryData, type MidiDevices, type Song } from "./engine";
import { loadSettings, NEW_PROGRESS, store, stored, useStored, type ProgressMap, type Recent, type Settings, type SongProgress } from "./store";
import { Home } from "./screens/Home";
import { Library, LIBRARY_VIEW, type LibraryView } from "./screens/Library";
import { SettingsScreen, type Section } from "./screens/Settings";
import { Player } from "./screens/Player";

export type Screen = "home" | "library" | "settings" | "player";
/** Deeper screens slide in from the right; going back reverses it. */
const DEPTH: Record<Screen, number> = { home: 0, library: 1, settings: 1, player: 2 };
const EXIT_MS = 420;

export interface ToastMsg { id: number; tone: "info" | "good" | "warn" | "miss"; title: string; message?: string; action?: string; onAction?: () => void }
export type Toast = (t: Omit<ToastMsg, "id">, ms?: number) => void;

export interface PianoState {
  instruments: Instrument[];
  selected: string;
  loading: string | null;
  ready: string | null;
  load: (id: string) => void;
}

export default function App() {
  const [settings, setSettings] = useState<Settings>(loadSettings);
  const update = useCallback((patch: Partial<Settings>) => setSettings((s) => {
    const next = { ...s, ...patch };
    store("settings", next);
    return next;
  }), []);

  // ---------- navigation ----------
  const [history, setHistory] = useState<Screen[]>(["home"]);
  const [leaving, setLeaving] = useState<{ screen: Screen; key: number; dir: "fwd" | "back" } | null>(null);
  const [dir, setDir] = useState<"fwd" | "back">("fwd");
  const [settingsSection, setSettingsSection] = useState<Section>("library");
  const screenKey = useRef(0);
  const screen = history[history.length - 1];
  const leaveTimer = useRef<number>();

  const transition = useCallback((nextHistory: Screen[]) => {
    const from = history[history.length - 1];
    const to = nextHistory[nextHistory.length - 1];
    if (from === to) return setHistory(nextHistory);
    const d = DEPTH[to] >= DEPTH[from] && !(to === "settings" && from === "player") ? "fwd" : "back";
    if (from === "player") engine.pause().catch(() => {});
    setLeaving({ screen: from, key: screenKey.current, dir: d });
    screenKey.current += 1;
    setDir(d);
    setHistory(nextHistory);
    window.clearTimeout(leaveTimer.current);
    leaveTimer.current = window.setTimeout(() => setLeaving(null), EXIT_MS);
  }, [history]);

  const go = useCallback((to: Screen) => {
    // Going to a screen already in the history returns to it instead of stacking.
    const i = history.lastIndexOf(to);
    transition(i >= 0 ? history.slice(0, i + 1) : [...history, to]);
  }, [history, transition]);
  const back = useCallback(() => {
    if (history.length > 1) transition(history.slice(0, -1));
  }, [history, transition]);
  const openSettings = useCallback((section: Section = "library") => {
    setSettingsSection(section);
    go("settings");
  }, [go]);

  // ---------- toasts ----------
  const [toasts, setToasts] = useState<ToastMsg[]>([]);
  const toastId = useRef(0);
  const toast = useCallback<Toast>((t, ms = 4200) => {
    const id = ++toastId.current;
    setToasts((list) => [...list.slice(-2), { ...t, id }]);
    setTimeout(() => setToasts((list) => list.filter((x) => x.id !== id)), ms);
  }, []);

  // ---------- updates ----------
  // Once a day, a quiet look at GitHub for a newer release.
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const openSettingsRef = useRef(openSettings);
  openSettingsRef.current = openSettings;
  useEffect(() => {
    if (!settings.checkUpdates || Date.now() - stored<number>("updateCheckedAt", 0) < 20 * 3600e3) return;
    const t = setTimeout(() => {
      engine.checkUpdate().then((u) => {
        store("updateCheckedAt", Date.now());
        setUpdateInfo(u);
        if (u.newer) {
          toast({ tone: "info", title: `Kanade ${u.latest} is available`, message: `You have ${u.current}. Updating keeps your pianos, songs and progress.`, action: "See what's new", onAction: () => openSettingsRef.current("updates") }, 15000);
        }
      }).catch(() => {});
    }, 4000);
    return () => clearTimeout(t);
    // Only at startup.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---------- theme ----------
  useEffect(() => {
    document.documentElement.setAttribute("data-theme", settings.theme);
  }, [settings.theme]);
  // F11: full screen on or off, from any screen (Kanade remembers it for next time).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "F11") return;
      e.preventDefault();
      engine.setFullscreen().catch(() => {});
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // Note names on the keys follow the note size setting (CSS); the falling notes read it as a prop.
  useEffect(() => {
    document.documentElement.style.setProperty("--note-scale", String(settings.noteSize / 100));
  }, [settings.noteSize]);

  // ---------- audio and pianos ----------
  const [audio, setAudio] = useState<AudioInfo | null>(null);
  const [instruments, setInstruments] = useState<Instrument[]>([]);
  const [loadingPiano, setLoadingPiano] = useState<string | null>(null);
  const [readyPiano, setReadyPiano] = useState<string | null>(null);

  useEffect(() => {
    engine.audioInfo().then(setAudio).catch(() => setAudio(null));
    engine.instruments().then(setInstruments);
  }, []);

  const loadPiano = useCallback(async (id: string) => {
    update({ piano: id });
    setLoadingPiano(id);
    try {
      const r = await engine.loadInstrument(id);
      setReadyPiano(r.id);
      const name = instruments.find((i) => i.id === id)?.name ?? id;
      toast({ tone: "good", title: `${name} is ready`, message: `${r.regions.toLocaleString("en-US")} sample zones loaded in ${r.seconds.toFixed(1)} s.` }, 3000);
    } catch (e) {
      toast({ tone: "miss", title: "Couldn't load that piano", message: String(e) }, 8000);
    } finally {
      setLoadingPiano((cur) => (cur === id ? null : cur));
    }
  }, [instruments, toast, update]);

  useEffect(() => {
    if (!instruments.length || readyPiano || loadingPiano) return;
    const pick = instruments.find((i) => i.id === settings.piano && i.available) ?? instruments.find((i) => i.available);
    if (pick) loadPiano(pick.id);
    else toast({ tone: "warn", title: "No pianos found", message: "Put the instrument folders in Kanade's instruments folder." }, 10000);
  }, [instruments]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    engine.setVolume(settings.volume <= 0 ? -90 : ((settings.volume - 80) / 80) * 40).catch(() => {});
  }, [settings.volume]);

  const piano: PianoState = { instruments, selected: settings.piano, loading: loadingPiano, ready: readyPiano, load: loadPiano };

  // ---------- library ----------
  const [library, setLibrary] = useState<LibraryData | null>(null);
  const [scanning, setScanning] = useState(false);
  const [suggestions, setSuggestions] = useState<FolderSuggestion[]>([]);
  const [libraryView, setLibraryView] = useState<LibraryView>(LIBRARY_VIEW);
  const [favourites, setFavourites] = useStored<string[]>("favourites", []);
  const [recents, setRecents] = useStored<Recent[]>("recents", []);

  const libraryRef = useRef<LibraryData | null>(null);
  const scan = useCallback(async (force = false, quiet = false) => {
    if (!quiet) setScanning(true);
    try {
      const lib = await engine.scanLibrary(settings.folders, force);
      const before = libraryRef.current;
      libraryRef.current = lib;
      setLibrary(lib);
      if (force) toast({ tone: "good", title: "Library refreshed", message: `${lib.songs.length.toLocaleString("en-US")} songs, read in ${(lib.milliseconds / 1000).toFixed(1)} s.` }, 3000);
      else if (quiet && before) {
        // A watched folder changed: say what arrived or left.
        const old = new Set(before.songs.map((x) => x.path));
        const now = new Set(lib.songs.map((x) => x.path));
        const added = lib.songs.filter((x) => !old.has(x.path));
        const gone = before.songs.filter((x) => !now.has(x.path)).length;
        if (added.length === 1) toast({ tone: "good", title: "New song in your library", message: added[0].title }, 4000);
        else if (added.length > 1) toast({ tone: "good", title: `${added.length} new songs in your library` }, 4000);
        else if (gone) toast({ tone: "info", title: gone === 1 ? "A song left your library" : `${gone} songs left your library` }, 3000);
      }
    } catch (e) {
      toast({ tone: "miss", title: "Couldn't read the library", message: String(e) }, 8000);
    } finally {
      setScanning(false);
    }
  }, [settings.folders, toast]);

  useEffect(() => {
    scan(false);
    engine.watchFolders(settings.folders).catch(() => {});
  }, [settings.folders]); // eslint-disable-line react-hooks/exhaustive-deps

  // Watched folders changed on disk: read again (the cache makes this quick).
  const scanRef = useRef(scan);
  scanRef.current = scan;
  useEffect(() => engine.on("library-changed", () => void scanRef.current(false, true)), []);

  // ---------- MIDI keyboard ----------
  const [midi, setMidi] = useState<MidiDevices | null>(null);
  useEffect(() => {
    engine.midiDevices().then(setMidi).catch(() => {});
    const stored = localStorage.getItem("kanade.midiInput");
    if (stored) {
      const { preferred, enabled } = JSON.parse(stored) as { preferred: string | null; enabled: boolean };
      engine.setMidiInput(preferred, enabled).then(setMidi).catch(() => {});
    }
    return engine.on<MidiDevices>("midi-devices", (d) => {
      setMidi((old) => {
        if (d.connected && d.connected !== old?.connected) toast({ tone: "good", title: "MIDI keyboard connected", message: d.connected }, 3500);
        else if (!d.connected && old?.connected) toast({ tone: "info", title: "MIDI keyboard disconnected", message: old.connected }, 3500);
        return d;
      });
    });
  }, [toast]);
  const chooseMidi = useCallback((preferred: string | null, enabled: boolean) => {
    localStorage.setItem("kanade.midiInput", JSON.stringify({ preferred, enabled }));
    engine.setMidiInput(preferred, enabled).then(setMidi).catch(() => {});
  }, []);

  // ---------- progress ----------
  const [progress, setProgress] = useStored<ProgressMap>("progress", {});
  const updateProgress = useCallback((path: string, f: (p: SongProgress) => SongProgress) => {
    setProgress((all) => ({ ...all, [path]: f(all[path] ?? NEW_PROGRESS) }));
  }, [setProgress]);

  useEffect(() => {
    engine.suggestFolders().then(setSuggestions).catch(() => {});
  }, []);

  const toggleFavourite = useCallback((path: string) => {
    setFavourites((f) => (f.includes(path) ? f.filter((x) => x !== path) : [path, ...f]));
  }, [setFavourites]);

  // ---------- the song ----------
  const [song, setSong] = useState<Song | null>(null);
  const [startAt, setStartAt] = useState(-2);
  const [initialLoop, setInitialLoop] = useState<[number, number] | null>(null);

  const openPath = useCallback(async (path: string, at?: number, loop?: [number, number]) => {
    try {
      const s = await engine.openSong(path);
      const pos = at ?? -settings.leadIn;
      await engine.seek(pos);
      setSong(s);
      setStartAt(pos);
      setInitialLoop(loop ?? null);
      updateProgress(path, (p) => ({ ...p, plays: p.plays + 1, lastAt: Date.now() }));
      setRecents((r) => [{ path, at: Date.now() }, ...r.filter((x) => x.path !== path)].slice(0, 30));
      go("player");
    } catch (e) {
      toast({ tone: "miss", title: "Couldn't open that file", message: String(e) }, 8000);
    }
  }, [go, settings.leadIn, setRecents, toast, updateProgress]);

  // What Kanade Setup chose, and a file Explorer asked us to open.
  const openRef = useRef(openPath);
  openRef.current = openPath;
  useEffect(() => {
    engine.startup().then((s) => {
      const seed = s.firstRun;
      if (seed) {
        setSettings((old) => {
          const next = {
            ...old,
            ...(seed.theme ? { theme: seed.theme } : {}),
            folders: [...old.folders, ...(seed.folders ?? []).filter((f) => !old.folders.includes(f))],
          };
          store("settings", next);
          return next;
        });
      }
      if (s.open) void openRef.current(s.open);
    }).catch(() => {});
  }, []);

  // Drop a MIDI file anywhere on the window.
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    if (!inTauri) return;
    getCurrentWebview()
      .onDragDropEvent((e) => {
        const p = e.payload;
        if (p.type === "enter" || p.type === "over") setDragging(true);
        else if (p.type === "leave") setDragging(false);
        else if (p.type === "drop") {
          setDragging(false);
          const mid = p.paths.find((x) => /\.(mid|midi|kar)$/i.test(x));
          if (mid) openPath(mid);
          else toast({ tone: "warn", title: "That isn't a MIDI file", message: "Drop a .mid or .midi file." });
        }
      })
      .then((u) => (unlisten = u));
    return () => unlisten?.();
  }, [openPath, toast]);

  const quit = useCallback(() => {
    if (inTauri) getCurrentWindow().close();
    else toast({ tone: "info", title: "Quit closes the app window", message: "Not available in the browser preview." });
  }, [toast]);

  const lastSong = useMemo(() => {
    if (song) return { path: song.path, title: song.title, subtitle: song.subtitle };
    const r = recents[0];
    const info = r && library?.songs.find((s) => s.path === r.path);
    return info ? { path: info.path, title: info.title, subtitle: info.subtitle } : null;
  }, [song, recents, library]);

  const render = (s: Screen, active: boolean) => {
    switch (s) {
      case "home":
        return (
          <Home
            active={active} library={library} folders={settings.folders} recents={recents} lastSong={lastSong} hasSong={!!song}
            onPlay={() => go("library")} onContinue={() => (song ? go("player") : lastSong && openPath(lastSong.path))}
            onSettings={() => openSettings("library")} onQuit={quit} onOpen={openPath}
          />
        );
      case "library":
        return (
          <Library
            active={active} library={library} scanning={scanning} folders={settings.folders} suggestions={suggestions}
            favourites={favourites} recents={recents} progress={progress} current={song?.path ?? null} view={libraryView} setView={setLibraryView}
            onBack={back} onOpen={openPath} onToggleFavourite={toggleFavourite} onSettings={() => openSettings("library")}
            onAddFolders={(paths) => update({ folders: [...settings.folders, ...paths.filter((p) => !settings.folders.includes(p))] })}
            toast={toast}
          />
        );
      case "settings":
        return (
          <SettingsScreen
            active={active} section={settingsSection} onSection={setSettingsSection} settings={settings} update={update}
            piano={piano} audio={audio} library={library} scanning={scanning} suggestions={suggestions} midi={midi} onMidi={chooseMidi}
            updateInfo={updateInfo} onUpdateInfo={setUpdateInfo}
            onRescan={() => scan(true)} onBack={back}
          />
        );
      case "player":
        return song ? (
          <Player
            active={active} song={song} startAt={startAt} initialLoop={initialLoop} settings={settings} update={update} piano={piano} audio={audio}
            midiDevice={midi?.connected ?? null} progress={progress[song.path] ?? NEW_PROGRESS} onProgress={(f) => updateProgress(song.path, f)}
            favourite={favourites.includes(song.path)} onToggleFavourite={() => toggleFavourite(song.path)}
            onBack={back} onSettings={() => openSettings("sound")} toast={toast}
          />
        ) : null;
    }
  };

  return (
    <div className="shell">
      {leaving ? (
        <div key={leaving.key} className={`screen is-leaving exit-${leaving.dir}`} aria-hidden>
          {render(leaving.screen, false)}
        </div>
      ) : null}
      <div key={screenKey.current} className={`screen enter-${dir}`}>
        {render(screen, true)}
      </div>

      {dragging ? <div className="dropzone"><K.Icon name="import" size={32} /><span>Drop to play</span></div> : null}

      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className="toast-in">
            <K.Toast tone={t.tone} title={t.title} message={t.message} action={t.action} onAction={t.onAction && (() => { t.onAction!(); setToasts((l) => l.filter((x) => x.id !== t.id)); })} onClose={() => setToasts((l) => l.filter((x) => x.id !== t.id))} />
          </div>
        ))}
      </div>
    </div>
  );
}
