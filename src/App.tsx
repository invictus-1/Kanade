import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { K } from "./ds";
import { engine, inTauri, loadedSong, type UpdateInfo, type AudioInfo, type FolderSuggestion, type Instrument, type Library as LibraryData, type MidiDevices, type Song } from "./engine";
import { checkPaths, checkProgress, checkRecents, loadSettings, NEW_PROGRESS, store, stored, useStored, type ProgressMap, type Recent, type Settings, type SongProgress } from "./store";
import { Home } from "./screens/Home";
import { Library, LIBRARY_VIEW, type LibraryView } from "./screens/Library";
import { SettingsScreen, type Section } from "./screens/Settings";
import { Player } from "./screens/Player";
import { bridge, isPhone, onPhone } from "./phone";
import { cameBack, oneWaiting, wantsFolders } from "./quiet";
import { CHECK_EVERY, NOTICE_EVERY, waitingUpdate } from "./updates";
import { NO_RUN, type Run } from "./run";
import { reopen } from "./speak";
import { decimal, t as say, td, tn } from "./words";

export type Screen = "home" | "library" | "settings" | "player";
/** Deeper screens slide in from the right; going back reverses it. */
const DEPTH: Record<Screen, number> = { home: 0, library: 1, settings: 1, player: 2 };
const EXIT_MS = 420;

export interface ToastMsg { id: number; tone: "info" | "good" | "warn" | "miss"; title: string; message?: string; action?: string; onAction?: () => void }
export type Toast = (t: Omit<ToastMsg, "id">, ms?: number) => void;

interface MidiChoice { preferred: string | null; enabled: boolean }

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
  // Another language loads the page again: back to where it was picked.
  const [reopened] = useState(reopen);
  const [history, setHistory] = useState<Screen[]>(reopened ? ["home", "settings"] : ["home"]);
  const [leaving, setLeaving] = useState<{ screen: Screen; key: number; dir: "fwd" | "back" } | null>(null);
  const [dir, setDir] = useState<"fwd" | "back">("fwd");
  const [settingsSection, setSettingsSection] = useState<Section>(reopened ? "appearance" : "library");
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

  // The button that led here is gone with its screen. The keyboard goes to the new screen's title, so a screen
  // reader says once where it is; what the screen itself has given the keyboard to keeps it.
  const shown = useRef<HTMLDivElement>(null), was = useRef(screen);
  useEffect(() => {
    if (was.current === screen) return;
    was.current = screen;
    if (!shown.current?.contains(document.activeElement)) shown.current?.querySelector<HTMLElement>("h1, .song-title")?.focus({ preventScroll: true });
  }, [screen]);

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
  // A quiet look at GitHub every 12 hours (at startup, and while Kanade stays open). A newer
  // version is remembered until it's installed, so the notice comes back if it was missed.
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(waitingUpdate);
  const onUpdateInfo = useCallback((u: UpdateInfo) => {
    setUpdateInfo(u);
    store("updateWaiting", u.newer ? u : null);
  }, []);
  const updateReady = !!updateInfo?.newer;
  const openSettingsRef = useRef(openSettings);
  openSettingsRef.current = openSettings;
  useEffect(() => {
    if (!settings.checkUpdates) return;
    const look = () => {
      if (Date.now() - stored<number>("updateCheckedAt", 0) < CHECK_EVERY) return;
      engine.checkUpdate().then((u) => {
        store("updateCheckedAt", Date.now());
        onUpdateInfo(u);
      }).catch(() => {});
    };
    const first = setTimeout(look, 4000);
    const every = setInterval(look, 15 * 60e3);
    return () => (clearTimeout(first), clearInterval(every));
  }, [settings.checkUpdates, onUpdateInfo]);
  // The notice: never over a song, at most every 12 hours while an update waits.
  useEffect(() => {
    if (!updateInfo?.newer || screen === "player" || screen === "settings" || Date.now() - stored<number>("updateNoticeAt", 0) < NOTICE_EVERY) return;
    const u = updateInfo;
    const t = setTimeout(() => {
      store("updateNoticeAt", Date.now());
      toast({ tone: "info", title: say("Kanade {version} is ready", { version: u.latest }), message: say("You have {version}. Updating keeps your pianos, songs and progress.", { version: __APP_VERSION__ }), action: say("See what's new"), onAction: () => openSettingsRef.current("updates") }, 20000);
    }, 2500);
    return () => clearTimeout(t);
  }, [updateInfo, screen, toast]);

  // ---------- theme ----------
  useEffect(() => {
    document.documentElement.setAttribute("data-theme", settings.theme);
    // Windows' title bar fades along with the page.
    let on = true;
    const follow = async () => {
      for (let fading = true; on && fading; await new Promise(requestAnimationFrame)) {
        fading = document.body.getAnimations().length > 0;
        const [r, g, b] = getComputedStyle(document.body).backgroundColor.match(/\d+/g)!.map(Number);
        await engine.setTitleBar([r, g, b]);
      }
    };
    follow().catch(() => {});
    return () => void (on = false);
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

  // The output can change, go away or turn up at any time.
  useEffect(() => {
    const look = () => engine.audioInfo().then((a) => setAudio((old) => (JSON.stringify(old) === JSON.stringify(a) ? old : a))).catch(() => setAudio(null));
    look();
    const every = setInterval(look, 3000);
    return () => clearInterval(every);
  }, []);
  useEffect(() => {
    engine.instruments().then(setInstruments);
  }, []);

  const loadPiano = useCallback(async (id: string) => {
    update({ piano: id });
    setLoadingPiano(id);
    try {
      const r = await engine.loadInstrument(id);
      if (!r) return; // another piano was picked meanwhile
      setReadyPiano(r.id);
      const name = instruments.find((i) => i.id === id)?.name ?? id;
      if (!isPhone) toast({ tone: "good", title: say("{piano} is ready", { piano: name }), message: tn("{n} sample zones loaded in {seconds} s.", r.regions, { one: "{n} sample zone loaded in {seconds} s.", seconds: decimal(r.seconds) }) }, 3000);
    } catch (e) {
      toast({ tone: "miss", title: say("Couldn't load that piano"), message: td(String(e)) }, 8000);
    } finally {
      setLoadingPiano((cur) => (cur === id ? null : cur));
    }
  }, [instruments, toast, update]);

  useEffect(() => {
    if (!instruments.length || readyPiano || loadingPiano) return;
    const pick = instruments.find((i) => i.id === settings.piano && i.available) ?? instruments.find((i) => i.available);
    if (pick) loadPiano(pick.id);
    else toast({ tone: "warn", title: say("No pianos found"), message: isPhone ? say("Install Kanade again.") : say("Put the instrument folders in Kanade's instruments folder.") }, 10000);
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
  const [favourites, setFavourites] = useStored<string[]>("favourites", [], checkPaths);
  const [recents, setRecents] = useStored<Recent[]>("recents", [], checkRecents);

  const libraryRef = useRef<LibraryData | null>(null);
  // Reads can overlap (a folder added while the last read runs): only the newest one counts.
  const scanSeq = useRef(0);
  const read = useCallback(async (force: boolean, quiet: boolean) => {
    const seq = ++scanSeq.current;
    if (!quiet) setScanning(true);
    try {
      const lib = await engine.scanLibrary(settings.folders, force);
      if (seq !== scanSeq.current) return;
      const before = libraryRef.current;
      libraryRef.current = lib;
      setLibrary(lib);
      if (!isPhone && cameBack(before?.roots, lib.roots)) engine.watchFolders(settings.folders).catch(() => {});
      if (force) toast({ tone: "good", title: say("Library refreshed"), message: tn("{n} songs, read in {seconds} s.", lib.songs.length, { one: "{n} song, read in {seconds} s.", seconds: decimal(lib.milliseconds / 1000) }) }, 3000);
      else if (quiet && before) {
        // A watched folder changed: say what arrived or left.
        const old = new Set(before.songs.map((x) => x.path));
        const now = new Set(lib.songs.map((x) => x.path));
        const added = lib.songs.filter((x) => !old.has(x.path));
        const gone = before.songs.filter((x) => !now.has(x.path)).length;
        if (added.length === 1) toast({ tone: "good", title: say("New song in your library"), message: added[0].title }, 4000);
        else if (added.length > 1) toast({ tone: "good", title: tn("{n} new songs in your library", added.length, { one: "New song in your library" }) }, 4000);
        else if (gone) toast({ tone: "info", title: tn("{n} songs left your library", gone, { one: "A song left your library" }) }, 3000);
      }
    } catch (e) {
      if (seq === scanSeq.current) toast({ tone: "miss", title: say("Couldn't read the library"), message: td(String(e)) }, 8000);
    } finally {
      if (seq === scanSeq.current) setScanning(false);
    }
  }, [settings.folders, toast]);
  const reading = useRef<Promise<void> | null>(null);
  const scan = useCallback((force = false, quiet = false) => {
    const p: Promise<void> = read(force, quiet).finally(() => {
      if (reading.current === p) reading.current = null;
    });
    return (reading.current = p);
  }, [read]);

  useEffect(() => {
    scan(false);
    // On a phone songs only come and go through Kanade itself, which says so.
    if (!isPhone) engine.watchFolders(settings.folders).catch(() => {});
  }, [settings.folders]); // eslint-disable-line react-hooks/exhaustive-deps

  // Watched folders changed on disk: read again (the cache makes this quick).
  const scanRef = useRef(scan);
  scanRef.current = scan;
  // In a busy folder changes come faster than the library is read: one reading then does for all of them.
  useEffect(() => engine.on("library-changed", oneWaiting(() => reading.current, () => scanRef.current(false, true))), []);

  // ---------- MIDI keyboard ----------
  const [midi, setMidi] = useState<MidiDevices | null>(null);
  useEffect(() => {
    engine.midiDevices().then(setMidi).catch(() => {});
    const choice = stored<MidiChoice | null>("midiInput", null, (v) => {
      const c = v as MidiChoice | null;
      return c && (c.preferred === null || typeof c.preferred === "string") && typeof c.enabled === "boolean" ? c : undefined;
    });
    if (choice) engine.setMidiInput(choice.preferred, choice.enabled).then(setMidi).catch(() => {});
    return engine.on<MidiDevices>("midi-devices", (d) => {
      setMidi((old) => {
        if (d.connected && d.connected !== old?.connected) toast({ tone: "good", title: say("MIDI keyboard connected"), message: d.connected }, 3500);
        else if (!d.connected && old?.connected) toast({ tone: "info", title: say("MIDI keyboard disconnected"), message: old.connected }, 3500);
        return d;
      });
    });
  }, [toast]);
  const chooseMidi = useCallback((preferred: string | null, enabled: boolean) => {
    store("midiInput", { preferred, enabled });
    engine.setMidiInput(preferred, enabled).then(setMidi).catch(() => {});
  }, []);

  // ---------- progress ----------
  const [progress, setProgress] = useStored<ProgressMap>("progress", {}, checkProgress);
  const updateProgress = useCallback((path: string, f: (p: SongProgress) => SongProgress) => {
    setProgress((all) => ({ ...all, [path]: f(all[path] ?? NEW_PROGRESS) }));
  }, [setProgress]);

  const suggested = useRef(false);
  useEffect(() => {
    if (isPhone || suggested.current || !wantsFolders(settings.folders, screen, settingsSection)) return;
    suggested.current = true;
    engine.suggestFolders().then(setSuggestions).catch(() => {});
  }, [settings.folders, screen, settingsSection]);

  const toggleFavourite = useCallback((path: string) => {
    setFavourites((f) => (f.includes(path) ? f.filter((x) => x !== path) : [path, ...f]));
  }, [setFavourites]);

  // ---------- the song ----------
  const [song, setSong] = useState<Song | null>(null);
  /** Where the player starts: where the song was opened, then wherever it was left. */
  const [startAt, setStartAt] = useState(-2);
  // Tempo and loop belong to the open song, so leaving for Settings and coming back keeps them.
  const [speed, setSpeed] = useState(1);
  const [loop, setLoop] = useState<[number, number] | null>(null);
  const songPath = useRef<string | null>(null);
  /** The run through the song that counts for its progress. A look into Settings doesn't end it. */
  const run = useRef<Run>(NO_RUN);

  const openPath = useCallback(async (path: string, at?: number, loopAt?: [number, number]) => {
    try {
      const s = await engine.openSong(path);
      const pos = at ?? -settings.leadIn;
      await engine.seek(pos);
      // The same song again keeps its practice tempo; another starts as written.
      if (songPath.current !== path) setSpeed(1);
      songPath.current = path;
      run.current = NO_RUN;
      setSong(s);
      setStartAt(pos);
      setLoop(loopAt ?? null);
      updateProgress(path, (p) => ({ ...p, plays: p.plays + 1, lastAt: Date.now() }));
      setRecents((r) => [{ path, at: Date.now() }, ...r.filter((x) => x.path !== path)].slice(0, 30));
      go("player");
    } catch (e) {
      toast({ tone: "miss", title: say("Couldn't open that file"), message: td(String(e)) }, 8000);
    }
  }, [go, settings.leadIn, setRecents, toast, updateProgress]);

  // Back to the open song. Listening in the library loads other songs into the engine (and
  // moves it), so the song goes back in where the player left it.
  const resume = useCallback(async () => {
    if (!song) return;
    try {
      if (loadedSong() !== song.path) await engine.openSong(song.path);
      await engine.seek(startAt);
      run.current = NO_RUN; // the library uses the same score
      go("player");
    } catch (e) {
      toast({ tone: "miss", title: say("Couldn't open that file"), message: td(String(e)) }, 8000);
    }
  }, [song, startAt, go, toast]);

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
      if (s.crashed) toast({ tone: "info", title: say("Kanade didn't close properly last time"), message: say("What Kanade knows about it is in Settings."), action: say("Show me"), onAction: () => openSettingsRef.current("problems") }, 12000);
      const opened = s.open ?? bridge?.openedWith();
      if (opened) void openRef.current(opened);
      else if (s.settings) openSettingsRef.current();
    }).catch(() => {});
    return engine.on("open-settings", () => openSettingsRef.current());
  }, [toast]);

  // ---------- the phone ----------
  const screenRef = useRef(screen);
  screenRef.current = screen;
  useEffect(() => bridge?.stage(screen === "player"), [screen]);
  useEffect(() => {
    if (!isPhone) return;
    // Android's Back does what Esc does: it closes what is open, then goes a screen back. On the first screen
    // Kanade goes to the background.
    window.__kanadeBack = () => {
      if (screenRef.current === "home") return false;
      // From inside the page, as a real key comes: what is open catches it on the way before the screen does.
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", cancelable: true, bubbles: true }));
      return true;
    };
    // Out of sight, the headphones pulled out, or another app that plays: the music stops, and nothing hangs on.
    const quiet = () => void engine.pause().then(() => (document.hidden ? engine.panic() : undefined)).catch(() => {});
    const hidden = () => { if (document.hidden) quiet(); };
    document.addEventListener("visibilitychange", hidden);
    const off = [
      onPhone("quiet", quiet),
      onPhone("open", ({ path }) => void scanRef.current(false, true).then(() => openRef.current(path))),
      onPhone("copying", () => toast({ tone: "info", title: say("Adding songs…") }, 2500)),
      onPhone("nopicker", () => toast({ tone: "warn", title: say("This phone has no app for picking files") }, 6000)),
      onPhone("added", ({ added, had, not, unread, full }) => {
        void scanRef.current(false, true);
        if (full) toast({ tone: "miss", title: say("The phone is full"), message: tn("{n} songs were added before it ran out of room.", added, { one: "{n} song was added before it ran out of room." }) }, 9000);
        else if (unread) toast({ tone: "warn", title: tn("{n} songs couldn't be opened", unread, { one: "One song couldn't be opened" }), message: say("The app they are in didn't hand them over.") }, 6000);
        else if (not) toast({ tone: "warn", title: tn("{n} files aren't MIDI files", not, { one: "One file isn't a MIDI file" }), message: say("Those were left out.") }, 6000);
        else if (had && !added) toast({ tone: "info", title: tn("Those songs are already here", had, { one: "That song is already here" }) }, 4000);
        else if (!added) toast({ tone: "info", title: say("No MIDI files in there") }, 4000);
      }),
    ];
    return () => {
      delete window.__kanadeBack;
      document.removeEventListener("visibilitychange", hidden);
      off.forEach((f) => f());
    };
  }, [toast]);
  const removeFromPhone = useCallback((path: string) => {
    if (!bridge?.remove(path)) toast({ tone: "miss", title: say("That couldn't be removed") }, 5000);
    // The menu doesn't offer to go on with a song that is gone.
    else if (songPath.current && (songPath.current === path || songPath.current.startsWith(path + "/"))) {
      songPath.current = null;
      setSong(null);
    }
    void scanRef.current(false, true);
  }, [toast]);

  // Drop a MIDI file anywhere on the window. Listened for once: the listener is added
  // asynchronously, so it is removed through its promise, even if that hasn't settled yet.
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    if (!inTauri) return;
    let gone = false;
    const listening = getCurrentWebview().onDragDropEvent((e) => {
      if (gone) return;
      const p = e.payload;
      if (p.type === "enter" || p.type === "over") setDragging(true);
      else if (p.type === "leave") setDragging(false);
      else if (p.type === "drop") {
        setDragging(false);
        const mid = p.paths.find((x) => /\.(mid|midi|kar)$/i.test(x));
        if (mid) void openRef.current(mid);
        else toast({ tone: "warn", title: say("That isn't a MIDI file"), message: say("Drop a .mid or .midi file.") });
      }
    });
    return () => {
      gone = true;
      listening.then((off) => off()).catch(() => {});
    };
  }, [toast]);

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
            onPlay={() => go("library")} onContinue={() => (song ? void resume() : lastSong && openPath(lastSong.path))}
            onSettings={() => openSettings(updateReady ? "updates" : "library")} updateReady={updateReady ? updateInfo!.latest : null} onQuit={quit} onOpen={openPath}
          />
        );
      case "library":
        return (
          <Library
            active={active} library={library} scanning={scanning} folders={settings.folders} suggestions={suggestions}
            favourites={favourites} recents={recents} progress={progress} current={song?.path ?? null} view={libraryView} setView={setLibraryView}
            onBack={back} onOpen={openPath} onToggleFavourite={toggleFavourite} onSettings={() => openSettings("library")}
            onAddFolders={(paths) => update({ folders: [...settings.folders, ...paths.filter((p) => !settings.folders.includes(p))] })}
            onRemove={isPhone ? removeFromPhone : undefined} toast={toast}
          />
        );
      case "settings":
        return (
          <SettingsScreen
            active={active} section={settingsSection} onSection={setSettingsSection} settings={settings} update={update}
            piano={piano} audio={audio} library={library} scanning={scanning} suggestions={suggestions} midi={midi} onMidi={chooseMidi}
            updateInfo={updateInfo} onUpdateInfo={onUpdateInfo}
            onRescan={() => scan(true)} onBack={back}
          />
        );
      case "player":
        return song ? (
          <Player
            active={active} song={song} startAt={startAt} speed={speed} onSpeed={setSpeed} loop={loop} onLoop={setLoop} run={run} onLeave={setStartAt}
            settings={settings} update={update} piano={piano} audio={audio}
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
      <div key={screenKey.current} ref={shown} className={`screen enter-${dir}`}>
        {render(screen, true)}
      </div>

      {dragging ? <div className="dropzone"><K.Icon name="import" size={32} /><span>{say("Drop to play")}</span></div> : null}

      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className="toast-in">
            <K.Toast tone={t.tone} title={t.title} message={t.message} action={t.action} onAction={t.onAction && (() => { t.onAction!(); setToasts((l) => l.filter((x) => x.id !== t.id)); })} closeLabel={say("Dismiss")} onClose={() => setToasts((l) => l.filter((x) => x.id !== t.id))} />
          </div>
        ))}
      </div>
    </div>
  );
}
