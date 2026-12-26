import { memo, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { K } from "../ds";
import { engine, inTauri, type Difficulty, type FolderSuggestion, type Library as LibraryData, type Song, type SongInfo } from "../engine";
import { fmtTime } from "../keys";
import { DEFAULT_NAMES, noteName } from "../noteNames";
import { bridge, isPhone } from "../phone";
import { live, useLive, type Live } from "../live";
import { fmtDuration, LEVELS, useStored, type ProgressMap, type Recent, type SongProgress } from "../store";
import { buildTree, byName, type FolderNode } from "../tree";
import type { Toast } from "../App";
import { COMMA } from "../rich";
import { decimal, number, percent, said, t, td, tn } from "../words";

type Scope = { kind: "all" } | { kind: "recent" } | { kind: "fav" } | { kind: "folder"; root: string; folder: string };
type Sort = "name" | "level" | "length" | "newest";

/** Where the user is in the library; kept by the app so it survives a trip to the player. */
export interface LibraryView {
  scope: Scope; query: string; sort: Sort; /** Reverse of the sort's natural order. */ desc?: boolean; level: number; selected: string | null; open: Record<string, boolean>;
  /** In a folder with subfolders: every song inside, as one list, instead of the folder tiles. */
  flat?: boolean;
}
export const LIBRARY_VIEW: LibraryView = { scope: { kind: "all" }, query: "", sort: "name", desc: false, level: 0, selected: null, open: {}, flat: false };

/** Songs in a folder and its subfolders: how many, how hard, how long, the newest, and how many at each level. */
interface FolderStats { n: number; score: number; duration: number; newest: number; levels: number[] }
const NO_STATS: FolderStats = { n: 0, score: 0, duration: 0, newest: 0, levels: [0, 0, 0, 0, 0] };

/** Each sort's natural order and what clicking it again gives. */
const SORTS: { value: Sort; label: string; up: string; down: string }[] = [
  { value: "name", label: t("Name||of the songs"), up: t("A to Z"), down: t("Z to A") },
  { value: "level", label: t("Level||of the songs"), up: t("Easiest first"), down: t("Hardest first") },
  { value: "length", label: t("Length"), up: t("Shortest first"), down: t("Longest first") },
  { value: "newest", label: t("Added||to the library"), up: t("Newest first"), down: t("Oldest first") },
];

/** A song playing in the library before it's opened; `gen` is the start that began it. */
interface Preview { path: string; gen: number }
type Setter<T> = (v: T | ((old: T) => T)) => void;

interface Props {
  active: boolean;
  library: LibraryData | null;
  scanning: boolean;
  folders: string[];
  suggestions: FolderSuggestion[];
  favourites: string[];
  recents: Recent[];
  progress: ProgressMap;
  current: string | null;
  view: LibraryView;
  setView: (f: (v: LibraryView) => LibraryView) => void;
  onBack: () => void;
  onOpen: (path: string, at?: number, loop?: [number, number]) => void;
  onToggleFavourite: (path: string) => void;
  onSettings: () => void;
  onAddFolders: (paths: string[]) => void;
  /** On a phone: takes a song or a folder out of Kanade. */
  onRemove?: (path: string) => void;
  toast: Toast;
}

const findNode = (tree: FolderNode[], root: string, folder: string): FolderNode | null => {
  const walk = (n: FolderNode): FolderNode | null => (n.root === root && n.folder === folder ? n : n.children.map(walk).find(Boolean) ?? null);
  return tree.map(walk).find(Boolean) ?? null;
};

/** Case- and accent-insensitive text for search. */
const fold = (s: string) => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();

export function Library({ active, library, scanning, folders, suggestions, favourites, recents, progress, current, view, setView, onBack, onOpen: openSong, onToggleFavourite, onSettings, onAddFolders, onRemove, toast }: Props) {
  const { scope, query, sort, level, open: open_ } = view;
  // Typing stays quick in a big library: the list catches up with the search a moment later.
  const q = useDeferredValue(query);
  const desc = !!view.desc;
  const selected = view.selected ?? current;
  const field = <K extends keyof LibraryView>(k: K): Setter<LibraryView[K]> => (v) =>
    setView((old) => ({ ...old, [k]: typeof v === "function" ? (v as (o: LibraryView[K]) => LibraryView[K])(old[k]) : v }));
  const setScope = field("scope"), setQuery = field("query"), setLevel = field("level"), setOpen = field("open");
  const select = useCallback((path: string) => setView((v) => ({ ...v, selected: path })), [setView]);
  /** On a phone the details of a song come up over the list when it's tapped. */
  const [sheet, setSheet] = useState(false);
  const pick = useCallback((path: string) => {
    select(path);
    if (isPhone) setSheet(true);
  }, [select]);
  const stopRef = useRef(() => {});
  const closeSheet = useCallback(() => {
    setSheet(false);
    stopRef.current();
  }, []);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  // The design system's SearchField doesn't forward refs, so find its input by id.
  useEffect(() => {
    searchRef.current = document.getElementById("lib-search-input") as HTMLInputElement | null;
  });

  const tree = useMemo(() => (library ? buildTree(library) : []), [library]);
  const byPath = useMemo(() => new Map(library?.songs.map((s) => [s.path, s]) ?? []), [library]);
  const favSet = useMemo(() => new Set(favourites), [favourites]);
  // Each song's searchable text, folded once per library rather than on every keystroke.
  const hay = useMemo(() => library?.songs.map((s) => fold(`${s.title} ${s.subtitle ?? ""} ${s.folder}`)) ?? [], [library]);

  const node = scope.kind === "folder" ? findNode(tree, scope.root, scope.folder) : null;
  const searching = q.trim().length > 0;
  const flat = !!view.flat && !searching && !!node?.children.length;

  // Each folder's songs counted with its subfolders' songs: for sorting and describing the tiles.
  const folderStats = useMemo(() => {
    const m = new Map<string, FolderStats>();
    for (const s of library?.songs ?? []) {
      const parts = s.folder ? s.folder.split("/") : [];
      for (let i = 0; i <= parts.length; i++) {
        const key = s.root + "|" + parts.slice(0, i).join("/");
        let st = m.get(key);
        if (!st) m.set(key, (st = { n: 0, score: 0, duration: 0, newest: 0, levels: [0, 0, 0, 0, 0] }));
        st.n++;
        st.score += s.difficulty.score;
        st.duration += s.duration;
        st.newest = Math.max(st.newest, s.modified);
        st.levels[s.difficulty.level - 1]++;
      }
    }
    return m;
  }, [library]);
  const statsOf = useCallback((f: FolderNode) => folderStats.get(f.root + "|" + f.folder) ?? NO_STATS, [folderStats]);

  const songs = useMemo(() => {
    if (!library) return [];
    let list: SongInfo[];
    if (searching) {
      const words = fold(q).split(/\s+/).filter(Boolean);
      list = library.songs.filter((_, i) => words.every((w) => hay[i].includes(w)));
    } else if (scope.kind === "recent") list = recents.map((r) => byPath.get(r.path)).filter((s): s is SongInfo => !!s);
    else if (scope.kind === "fav") list = favourites.map((p) => byPath.get(p)).filter((s): s is SongInfo => !!s);
    else if (scope.kind === "folder" && flat) {
      const prefix = scope.folder + "/";
      list = library.songs.filter((s) => s.root === scope.root && (!scope.folder || s.folder === scope.folder || s.folder.startsWith(prefix)));
    } else if (scope.kind === "folder") list = library.songs.filter((s) => s.root === scope.root && s.folder === scope.folder);
    else list = library.songs;
    if (level) list = list.filter((s) => s.difficulty.level === level);
    if (scope.kind === "recent" && !searching) return list;
    const by: Record<Sort, (a: SongInfo, b: SongInfo) => number> = {
      name: (a, b) => byName(a.title, b.title),
      level: (a, b) => a.difficulty.score - b.difficulty.score,
      length: (a, b) => a.duration - b.duration,
      newest: (a, b) => b.modified - a.modified,
    };
    const dir = desc ? -1 : 1;
    return [...list].sort((a, b) => dir * by[sort](a, b));
  }, [library, hay, searching, q, scope, recents, favourites, byPath, level, sort, desc, flat]);

  // ---------- listening before opening ----------
  // Starting a preview takes several engine calls. Every start and stop bumps `gen`, so a start
  // that has been overtaken (another song, Stop, leaving the library) gives up at its next step.
  const [preview, setPreview] = useState<Preview | null>(null);
  const previewRef = useRef<Preview | null>(null);
  const gen = useRef(0);
  /** The song a preview is being started for, until it plays. */
  const starting = useRef<string | null>(null);
  const previewAt = useMemo(() => live(0), []);
  const stopPreview = useCallback(() => {
    gen.current++;
    if (!previewRef.current && !starting.current) return;
    starting.current = null;
    previewRef.current = null;
    setPreview(null);
    engine.pause().catch(() => {});
  }, []);
  stopRef.current = stopPreview;
  const startPreview = useCallback(async (path: string, at?: number) => {
    const mine = ++gen.current;
    const stale = () => mine !== gen.current;
    starting.current = path;
    try {
      const s = await engine.openSong(path);
      if (stale()) return;
      // Both hands, no waiting, no loop, as written: just the music.
      await engine.setPractice({ left: false, right: false, wait: false });
      if (stale()) return;
      await engine.setLoop(null, null);
      if (stale()) return;
      await engine.setSpeed(1);
      if (stale()) return;
      const start = Math.max(0, Math.min(s.duration - 1, at ?? (s.notes[0]?.s ?? 0) - 0.2));
      await engine.seek(start);
      if (stale()) return;
      previewAt.set(start);
      await engine.play();
      // Stopped while the engine was starting: stop it again, in case the play came second.
      if (stale()) return void engine.pause().catch(() => {});
      starting.current = null;
      previewRef.current = { path, gen: mine };
      setPreview(previewRef.current);
    } catch (e) {
      if (stale()) return;
      starting.current = null;
      previewRef.current = null;
      setPreview(null);
      toast({ tone: "miss", title: t("Couldn't play that file"), message: td(String(e)) }, 6000);
    }
  }, [toast, previewAt]);
  const openRef = useRef(openSong);
  openRef.current = openSong;
  const onOpen = useCallback((path: string, at?: number, loop?: [number, number]) => {
    stopPreview();
    openRef.current(path, at, loop);
  }, [stopPreview]);
  // The playhead follows the engine; the preview ends with the song or when the library is left.
  useEffect(() => {
    if (!preview) return;
    let alive = true, timer = 0;
    const poll = async () => {
      const st = await engine.status().catch(() => null);
      // A newer start or a stop has taken over: this reply is about something else.
      if (!alive || gen.current !== preview.gen) return;
      if (st && (st.finished || !st.playing)) return stopPreview();
      if (st) previewAt.set(st.position);
      timer = window.setTimeout(poll, 120);
    };
    timer = window.setTimeout(poll, 120);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [preview, stopPreview, previewAt]);
  useEffect(() => { if (!active) stopPreview(); }, [active, stopPreview]);
  useEffect(() => () => stopPreview(), [stopPreview]);

  // Choosing another song ends the preview of the last one (or one still starting).
  useEffect(() => {
    const playing = previewRef.current?.path ?? starting.current;
    if (playing && selected && playing !== selected) stopPreview();
  }, [selected]); // eslint-disable-line react-hooks/exhaustive-deps

  // The folder tiles follow the same sort as the songs.
  const subfolders = useMemo(() => {
    if (searching || !node || flat) return [];
    const avg = (f: FolderNode) => statsOf(f).score / Math.max(1, statsOf(f).n);
    const by: Record<Sort, (a: FolderNode, b: FolderNode) => number> = {
      name: (a, b) => byName(a.name, b.name),
      level: (a, b) => avg(a) - avg(b),
      length: (a, b) => statsOf(a).duration - statsOf(b).duration,
      newest: (a, b) => statsOf(b).newest - statsOf(a).newest,
    };
    const dir = desc ? -1 : 1;
    return [...node.children].sort((a, b) => dir * by[sort](a, b) || byName(a.name, b.name));
  }, [searching, node, flat, statsOf, sort, desc]);
  const showFolder = searching || scope.kind !== "folder" || flat;
  const sel = selected ? byPath.get(selected) ?? null : null;

  // Keep a selection inside the visible list.
  useEffect(() => {
    if (!songs.length) return;
    if (!selected || !songs.some((s) => s.path === selected)) select(songs[0].path);
  }, [songs]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Bumped when the keyboard moves the selection, so the list brings it into view. */
  const [reveal, setReveal] = useState(0);
  const moveSel = useCallback((d: number) => {
    if (!songs.length) return;
    const i = Math.max(0, songs.findIndex((s) => s.path === selected));
    select(songs[Math.max(0, Math.min(songs.length - 1, i + d))].path);
    setReveal((r) => r + 1);
  }, [songs, selected, select]);

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      const inSearch = e.target === searchRef.current;
      if ((e.ctrlKey && e.code === "KeyF") || (e.key === "/" && !inSearch)) return e.preventDefault(), searchRef.current?.focus();
      if (e.code === "Escape") {
        e.preventDefault();
        if (sheet) return closeSheet();
        if (query) return setQuery("");
        if (inSearch) return searchRef.current?.blur();
        if (scope.kind === "folder" && scope.folder) return setScope({ ...scope, folder: scope.folder.split("/").slice(0, -1).join("/") });
        return onBack();
      }
      if (e.code === "ArrowDown") return e.preventDefault(), moveSel(1);
      if (e.code === "ArrowUp") return e.preventDefault(), moveSel(-1);
      if (e.code === "PageDown") return e.preventDefault(), moveSel(10);
      if (e.code === "PageUp") return e.preventDefault(), moveSel(-10);
      if (e.code === "Enter" && selected && (inSearch || !(e.target instanceof HTMLButtonElement))) return e.preventDefault(), onOpen(selected);
      // Space listens to the selected song (or stops it).
      if (e.code === "Space" && selected && !inSearch && !(e.target instanceof HTMLInputElement) && !(e.target instanceof HTMLButtonElement)) {
        e.preventDefault();
        return previewRef.current?.path === selected ? stopPreview() : void startPreview(selected);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, query, scope, selected, sheet, closeSheet, moveSel, onBack, onOpen, startPreview, stopPreview]); // eslint-disable-line react-hooks/exhaustive-deps

  const openFolder = (root: string, folder: string) => {
    setQuery("");
    setScope({ kind: "folder", root, folder });
    setOpen((o) => ({ ...o, [root + "|" + folder]: true, [root + "|"]: true }));
  };

  const addFolder = async () => {
    if (!inTauri) return onAddFolders(suggestions.map((s) => s.path));
    const picked = await open({ directory: true, multiple: true, title: t("Choose folders with MIDI files") });
    const list = Array.isArray(picked) ? picked : picked ? [picked] : [];
    if (list.length) onAddFolders(list);
  };

  const openFile = async () => {
    if (!inTauri) return onOpen(library?.songs[0]?.path ?? "preview://prelude");
    const path = await open({ multiple: false, directory: false, filters: [{ name: t("MIDI files"), extensions: ["mid", "midi", "kar"] }] });
    if (typeof path === "string") onOpen(path);
  };

  // The folder panel can be dragged wider or narrower; the width is remembered.
  const [sideW, setSideW] = useStored("sideWidth", 260);
  const sideDrag = useRef<{ x: number; w: number } | null>(null);
  const onSideHandle = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.type === "pointerdown") {
      e.currentTarget.setPointerCapture(e.pointerId);
      sideDrag.current = { x: e.clientX, w: sideW };
    } else if (e.type === "pointermove" && sideDrag.current) {
      setSideW(Math.round(Math.max(180, Math.min(560, sideDrag.current.w + e.clientX - sideDrag.current.x))));
    } else if (e.type === "pointerup" || e.type === "pointercancel") sideDrag.current = null;
  };

  const title = searching ? t("Search") : scope.kind === "recent" ? t("Recently played") : scope.kind === "fav" ? t("Favourites") : scope.kind === "folder" ? node?.name ?? t("Folder") : t("All songs");
  const crumbs = scope.kind === "folder" && !searching ? crumbsFor(tree, scope.root, scope.folder) : [];
  const empty = !folders.length;

  // Rows rise in when a list first appears, not on every sort, nor as they scroll into view later.
  const listId = title + level + flat;
  const [animate, setAnimate] = useState(true);
  useLayoutEffect(() => {
    setAnimate(true);
    const t = setTimeout(() => setAnimate(false), 900);
    return () => clearTimeout(t);
  }, [listId]);

  return (
    <div className="library">
      <header className="lib-top">
        <button className="back" onClick={onBack} aria-label={t("Back to the main menu (Esc)")}>
          <K.Icon name="chevron-right" size={18} />
          <span>{t("Menu")}</span>
        </button>
        <h1 className="lib-heading" tabIndex={-1}>{t("Library")}</h1>
        <div className="lib-search">
          <K.SearchField id="lib-search-input" placeholder={isPhone ? t("Search songs and folders") : t("Search titles, original titles and folders")} value={query} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setQuery(e.target.value)} shortcut="/" label={t("Search the library")} />
        </div>
        <div className="lib-actions">
          {isPhone ? <AddMenu /> : <K.Button variant="ghost" size="sm" icon="import" onClick={openFile}>{t("Open file")}</K.Button>}
          <K.IconButton icon="settings" label={t("Library settings")} onClick={onSettings} />
        </div>
      </header>

      {empty ? (
        <Welcome suggestions={suggestions} onAdd={onAddFolders} onChoose={addFolder} />
      ) : isPhone && library && !library.songs.length ? (
        <PhoneWelcome />
      ) : (
        <div className="lib-body" style={{ "--side-w": sideW + "px" } as React.CSSProperties}>
          <div
            className="side-resize" role="separator" aria-orientation="vertical" aria-label={t("Resize the folder panel")} aria-valuenow={sideW} aria-valuemin={180} aria-valuemax={560} tabIndex={0}
            title={t("Drag to resize · double-click to reset")}
            onPointerDown={onSideHandle} onPointerMove={onSideHandle} onPointerUp={onSideHandle} onPointerCancel={onSideHandle}
            onDoubleClick={() => setSideW(260)}
            onKeyDown={(e) => { if (e.key === "ArrowLeft") setSideW(Math.max(180, sideW - 20)); if (e.key === "ArrowRight") setSideW(Math.min(560, sideW + 20)); }}
          />
          <aside className="lib-side" aria-label={t("Library sections")}>
            <SideItem icon="library" label={t("All songs")} count={library?.songs.length} on={!searching && scope.kind === "all"} onClick={() => { setQuery(""); setScope({ kind: "all" }); }} />
            <SideItem icon="hourglass" label={t("Recently played")} count={recents.filter((r) => byPath.has(r.path)).length} on={!searching && scope.kind === "recent"} onClick={() => { setQuery(""); setScope({ kind: "recent" }); }} />
            <SideItem icon="heart" label={t("Favourites")} count={favourites.filter((p) => byPath.has(p)).length} on={!searching && scope.kind === "fav"} onClick={() => { setQuery(""); setScope({ kind: "fav" }); }} />
            {isPhone && tree[0]?.children.length ? (
              <SideItem icon="folder" label={t("Folders")} on={!searching && scope.kind === "folder"} onClick={() => openFolder(tree[0].root, "")} />
            ) : null}
            <div className="side-head">
              <span className="kd-label">{t("Folders")}</span>
              <button className="side-add" onClick={addFolder} aria-label={t("Add a folder")}><K.Icon name="plus" size={16} /></button>
            </div>
            <div className="side-tree">
              {tree.map((n) => (
                <TreeNode key={n.root} node={n} depth={0} scope={scope} searching={searching} open={open_} setOpen={setOpen} onPick={openFolder} />
              ))}
              {library?.roots.filter((r) => r.missing).map((r) => (
                <div key={r.path} className="side-missing" title={r.path}><K.Icon name="warn" size={16} /> {t("{folder} is missing", { folder: r.name })}</div>
              ))}
            </div>
          </aside>

          <section className="lib-main" aria-label={title}>
            <div className="lib-main-head">
              <div className="lib-title-wrap">
                {crumbs.length > 1 ? (
                  <nav className="crumbs" aria-label={t("Folder path")}>
                    {crumbs.slice(0, -1).map((c) => (
                      <button key={c.folder} onClick={() => openFolder(c.root, c.folder)}>{c.name}</button>
                    ))}
                  </nav>
                ) : null}
                <h2 className="lib-title" key={title + (searching ? "" : JSON.stringify(scope))}>{title}</h2>
                <div className="lib-count kd-muted">
                  {scanning && !library ? t("Reading your library…") : tn("{n} songs", subfolders.length && node ? node.count : songs.length, { one: "{n} song" })}
                  {node?.children.length && !searching ? ` · ${tn("{n} folders", node.children.length, { one: "{n} folder" })}` : ""}
                  {flat ? " · " + t("subfolders included") : ""}
                </div>
              </div>
              <div className="lib-tools">
                {onRemove && scope.kind === "folder" && scope.folder && node && !searching ? (
                  <Confirm
                    key={scope.folder} label={t("Remove folder")} ask={tn("Remove {n} songs?", node.count, { one: "Remove {n} song?" })}
                    onYes={() => {
                      onRemove(scope.root + "/" + scope.folder);
                      openFolder(scope.root, scope.folder.split("/").slice(0, -1).join("/"));
                    }}
                  />
                ) : null}
                {node?.children.length && !searching ? (
                  <K.SegmentedControl size="sm" label={t("Show||folders or songs")} value={flat ? "all" : "folders"} onChange={(v: string) => setView((o) => ({ ...o, flat: v === "all" }))}
                    options={[{ value: "folders", label: t("Folders") }, { value: "all", label: t("All songs") }]} />
                ) : null}
                <LevelFilter value={level} onChange={setLevel} />
                <div className="sort-ctl" role="group" aria-label={t("Sort by (click again to reverse)")}>
                  {SORTS.map((o) => {
                    const on = sort === o.value;
                    return (
                      <button key={o.value} className={on ? "is-on" : ""} aria-pressed={on} title={on ? `${desc ? o.down : o.up} · ${t("click to reverse")}` : o.up}
                        onClick={() => setView((v) => (v.sort === o.value ? { ...v, desc: !v.desc } : { ...v, sort: o.value, desc: false }))}>
                        {o.label}
                        {on ? <svg className={"sort-arrow" + (desc ? " is-down" : "")} width="10" height="10" viewBox="0 0 10 10" aria-hidden><path d="M5 8V2M2.5 4.5 5 2l2.5 2.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg> : null}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="lib-scroll" ref={scrollRef}>
              {subfolders.length ? (
                <div className="folder-grid">
                  {subfolders.map((f, i) => (
                    <FolderTile key={f.folder} node={f} stats={statsOf(f)} index={i} onOpen={() => openFolder(f.root, f.folder)} />
                  ))}
                </div>
              ) : null}
              {songs.length ? (
                <SongList
                  songs={songs} scroller={scrollRef} selected={selected} reveal={reveal} current={current} listening={preview?.path ?? null} favourites={favSet}
                  showFolder={showFolder} progress={progress} animate={animate} onSelect={pick} onOpen={onOpen} onFavourite={onToggleFavourite}
                />
              ) : !subfolders.length ? (
                <div className="lib-empty kd-muted">
                  {searching ? t("Nothing matches “{search}”.", { search: query }) : scope.kind === "fav" ? t("Songs you heart show up here.") : scope.kind === "recent" ? t("Songs you play show up here.") : NO_SONGS[level]}
                </div>
              ) : null}
            </div>
          </section>

          {sheet ? <div className="sheet-shade" onClick={closeSheet} /> : null}
          {!isPhone || sheet ? (
            <Detail song={sel} progress={sel ? progress[sel.path] : undefined} favourite={!!sel && favSet.has(sel.path)} onOpen={onOpen} onFavourite={onToggleFavourite}
              playhead={preview && sel && preview.path === sel.path ? previewAt : null} onListen={startPreview} onStopListening={stopPreview}
              onRemove={onRemove && sel ? () => { closeSheet(); onRemove(sel.path); } : undefined} />
          ) : null}
        </div>
      )}
    </div>
  );
}

function crumbsFor(tree: FolderNode[], root: string, folder: string) {
  const top = tree.find((t) => t.root === root);
  if (!top) return [];
  const out = [{ root, folder: "", name: top.name }];
  const parts = folder ? folder.split("/") : [];
  parts.forEach((p, i) => out.push({ root, folder: parts.slice(0, i + 1).join("/"), name: p }));
  return out;
}

function SideItem({ icon, label, count, on, onClick }: { icon: "library" | "hourglass" | "heart" | "folder"; label: string; count?: number; on: boolean; onClick: () => void }) {
  return (
    <button className={"side-item" + (on ? " is-on" : "")} onClick={onClick} aria-current={on || undefined} aria-label={said(label, count != null && number(count))}>
      <K.Icon name={icon} size={18} />
      <span>{label}</span>
      {count != null ? <span className="side-count kd-mono">{number(count)}</span> : null}
    </button>
  );
}

function TreeNode({ node, depth, scope, searching, open, setOpen, onPick }: {
  node: FolderNode; depth: number; scope: Scope; searching: boolean; open: Record<string, boolean>;
  setOpen: (f: (o: Record<string, boolean>) => Record<string, boolean>) => void; onPick: (root: string, folder: string) => void;
}) {
  const id = node.root + "|" + node.folder;
  const isOpen = open[id] ?? depth === 0;
  const on = !searching && scope.kind === "folder" && scope.root === node.root && scope.folder === node.folder;
  return (
    <div className="tree-node">
      <div className={"side-item tree-item" + (on ? " is-on" : "")} style={{ paddingLeft: 4 + depth * 12 }}>
        {node.children.length ? (
          <button className={"tree-twist" + (isOpen ? " is-open" : "")} aria-label={isOpen ? t("Collapse") : t("Expand")} aria-expanded={isOpen} onClick={() => setOpen((o) => ({ ...o, [id]: !isOpen }))}>
            <K.Icon name="chevron-right" size={14} />
          </button>
        ) : <span className="tree-twist" />}
        <button className="tree-label" aria-label={said(node.name, number(node.count))} onClick={() => onPick(node.root, node.folder)} title={node.folder || node.root}>
          <K.Icon name="folder" size={16} />
          <span>{node.name}</span>
          <span className="side-count kd-mono">{number(node.count)}</span>
        </button>
      </div>
      {isOpen && node.children.length ? (
        <div className="tree-children">
          {node.children.map((c) => (
            <TreeNode key={c.folder} node={c} depth={depth + 1} scope={scope} searching={searching} open={open} setOpen={setOpen} onPick={onPick} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function FolderTile({ node, stats, index, onOpen }: { node: FolderNode; stats: FolderStats; index: number; onOpen: () => void }) {
  // How the folder's songs spread across the five levels.
  const spread = stats.levels, duration = stats.duration;
  const max = Math.max(1, ...spread);
  const songs = tn("{n} songs", node.count, { one: "{n} song" }), folders = node.children.length ? tn("{n} folders", node.children.length, { one: "{n} folder" }) : "";
  return (
    <button className="folder-tile" aria-label={said(node.name, songs, folders)} style={{ animationDelay: Math.min(index, 12) * 30 + "ms" }} onClick={onOpen}>
      <span className="folder-icon"><K.Icon name="folder" size={22} /></span>
      <span className="folder-name">{node.name}</span>
      <span className="folder-meta kd-muted">
        {songs}{duration ? ` · ${fmtDuration(duration)}` : ""}
        {folders ? ` · ${folders}` : ""}
      </span>
      <span className="folder-spread" aria-label={t("Songs by level")}>
        {spread.map((n, i) => <i key={i} className={`lvl-bar lvl-${i + 1}`} style={{ height: 3 + (n / max) * 15 }} title={`${LEVELS[i + 1]}: ${n}`} />)}
      </span>
    </button>
  );
}

function LevelFilter({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  return (
    <div className="level-filter" role="radiogroup" aria-label={t("Filter by level")}>
      <button role="radio" aria-checked={value === 0} className={value === 0 ? "is-on" : ""} onClick={() => onChange(0)}>{t("Any level")}</button>
      {[1, 2, 3, 4, 5].map((l) => (
        <button key={l} role="radio" aria-checked={value === l} className={`lvl-dot lvl-${l}` + (value === l ? " is-on" : "")} title={LEVELS[l]} aria-label={LEVELS[l]} onClick={() => onChange(value === l ? 0 : l)}>
          <i />
        </button>
      ))}
    </div>
  );
}

/** What an empty list says, by the level picked (0 is any). */
const NO_SONGS = [t("No songs here."), t("No beginner songs here."), t("No easy songs here."), t("No intermediate songs here."), t("No advanced songs here."), t("No virtuoso songs here.")];

/** Row heights, as app.css sets them: rows without a second line are shorter. */
const ROW_H = 52, ROW_H_SHORT = 48;
/** Rows drawn beyond the visible ones, so a quick scroll doesn't show gaps. */
const OVERSCAN = 8;
const hasSubline = (s: SongInfo, showFolder: boolean) => !!s.subtitle || (showFolder && !!s.folder);

/** Index of the row at height `y` in the list (`tops` holds each row's top, then the total). */
function rowAt(tops: Float64Array, y: number) {
  let lo = 0, hi = tops.length - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (tops[mid] <= y) lo = mid;
    else hi = mid - 1;
  }
  return Math.max(0, lo);
}

/**
 * The songs, of which only the rows in view (and a few either side) are on the page; spacers
 * stand in for the rest, so a library of thousands scrolls and sorts as quickly as a short one.
 */
const SongList = memo(function SongList({ songs, scroller, selected, reveal, current, listening, favourites, showFolder, progress, animate, onSelect, onOpen, onFavourite }: {
  songs: SongInfo[]; scroller: React.RefObject<HTMLDivElement>; selected: string | null; reveal: number; current: string | null; listening: string | null;
  favourites: Set<string>; showFolder: boolean; progress: ProgressMap; animate: boolean;
  onSelect: (path: string) => void; onOpen: (path: string) => void; onFavourite: (path: string) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const tops = useMemo(() => {
    const t = new Float64Array(songs.length + 1);
    songs.forEach((s, i) => (t[i + 1] = t[i] + (hasSubline(s, showFolder) ? ROW_H : ROW_H_SHORT)));
    return t;
  }, [songs, showFolder]);
  /** Where the list starts inside the scrolling box (folder tiles may sit above it). */
  const offset = () => {
    const sc = scroller.current, el = list.current;
    return sc && el ? el.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop : 0;
  };

  const [win, setWin] = useState<[number, number]>([0, 40]);
  useLayoutEffect(() => {
    const sc = scroller.current;
    if (!sc) return;
    let raf = 0;
    const measure = () => {
      raf = 0;
      const y = sc.scrollTop - offset(), n = songs.length;
      const a = Math.max(0, rowAt(tops, y) - OVERSCAN), b = Math.min(n, rowAt(tops, y + sc.clientHeight) + 1 + OVERSCAN);
      setWin((w) => (w[0] === a && w[1] === b ? w : [a, b]));
    };
    const later = () => {
      if (!raf) raf = requestAnimationFrame(measure);
    };
    measure();
    sc.addEventListener("scroll", later, { passive: true });
    const ro = new ResizeObserver(later);
    ro.observe(sc);
    return () => {
      sc.removeEventListener("scroll", later);
      ro.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [scroller, songs, tops]); // eslint-disable-line react-hooks/exhaustive-deps

  // The keyboard moved the selection: scroll just enough to show it, as scrollIntoView would.
  useEffect(() => {
    const sc = scroller.current, i = songs.findIndex((s) => s.path === selected);
    if (!reveal || !sc || i < 0) return;
    const top = offset() + tops[i], bottom = offset() + tops[i + 1];
    if (top < sc.scrollTop) sc.scrollTo({ top });
    else if (bottom > sc.scrollTop + sc.clientHeight) sc.scrollTo({ top: bottom - sc.clientHeight });
  }, [reveal]); // eslint-disable-line react-hooks/exhaustive-deps

  const end = Math.min(win[1], songs.length), start = Math.min(win[0], end);
  return (
    <div className="song-list" role="listbox" aria-label={t("Songs")} ref={list} style={{ paddingTop: tops[start], paddingBottom: tops[songs.length] - tops[end] }}>
      {songs.slice(start, end).map((s, j) => (
        <SongRowItem
          key={s.path} song={s} index={start + j} count={songs.length} delay={animate ? Math.min(j, 18) * 22 : null} short={!hasSubline(s, showFolder)}
          selected={s.path === selected} playing={s.path === current} listening={s.path === listening}
          favourite={favourites.has(s.path)} showFolder={showFolder} progress={progress[s.path]} onSelect={onSelect} onOpen={onOpen} onFavourite={onFavourite}
        />
      ))}
    </div>
  );
});

const SongRowItem = memo(function SongRowItem({ song, index, count, delay, short, selected, playing, listening, favourite, showFolder, progress, onSelect, onOpen, onFavourite }: {
  song: SongInfo; index: number; count: number; delay: number | null; short: boolean; selected: boolean; playing: boolean; listening: boolean; favourite: boolean; showFolder: boolean; progress?: SongProgress;
  onSelect: (path: string) => void; onOpen: (path: string) => void; onFavourite: (path: string) => void;
}) {
  return (
    <div
      className={"song-row" + (short ? " is-short" : "") + (delay != null ? " is-in" : "") + (selected ? " is-sel" : "") + (playing ? " is-playing" : "") + (listening ? " is-listening" : "")}
      role="option"
      aria-selected={selected}
      aria-posinset={index + 1}
      aria-setsize={count}
      data-path={song.path}
      style={delay != null ? { animationDelay: delay + "ms" } : undefined}
      onClick={() => onSelect(song.path)}
      onDoubleClick={() => onOpen(song.path)}
    >
      <button className="row-play" aria-label={t("Play {song}", { song: song.title })} onClick={(e) => { e.stopPropagation(); onOpen(song.path); }}>
        <K.Icon name="play" size={16} />
      </button>
      <div className="row-text">
        <div className="row-title">{listening ? <span className="eq" aria-label={t("Listening")}><i /><i /><i /></span> : null}{song.title}</div>
        <div className="row-sub">
          {song.subtitle ? <span className="row-subtitle">{song.subtitle}</span> : null}{song.subtitle && showFolder && song.folder ? COMMA : null}
          {showFolder && song.folder ? <span className="row-folder">{song.folder.split("/").pop()}</span> : null}
        </div>
      </div>
      <div className="row-level">
        <Meter level={song.difficulty.level} />
        <span className={`lvl lvl-${song.difficulty.level}`}>{LEVELS[song.difficulty.level]}</span>
      </div>
      <ProgressMark progress={progress} />
      <div className="row-len kd-mono">{fmtTime(song.duration)}</div>
      <button className={"row-fav" + (favourite ? " is-on" : "")} aria-label={favourite ? t("Remove from favourites") : t("Add to favourites")} aria-pressed={favourite} onClick={(e) => { e.stopPropagation(); onFavourite(song.path); }}>
        <K.Icon name="heart" size={16} />
      </button>
    </div>
  );
});

/** Nothing yet, a dot once played, a ring for the best accuracy, a gold check once mastered. */
function ProgressMark({ progress }: { progress?: SongProgress }) {
  if (!progress || !progress.plays) return <span className="pmark" />;
  if (progress.mastered) return <span className="pmark is-mastered" title={t("Mastered")}><K.Icon name="check" size={12} strokeWidth={3} /></span>;
  const acc = progress.bestAccuracy;
  if (acc == null) return <span className="pmark is-played" title={tn("Played {n} times", progress.plays, { one: "Played {n} time" })}><i /></span>;
  const c = 2 * Math.PI * 7;
  return (
    <span className="pmark is-ring" title={t("Best accuracy {percent}", { percent: percent(acc) })}>
      <svg viewBox="0 0 18 18" width="18" height="18" aria-hidden>
        <circle cx="9" cy="9" r="7" className="ring-bg" />
        <circle cx="9" cy="9" r="7" className="ring-fg" strokeDasharray={`${acc * c} ${c}`} transform="rotate(-90 9 9)" />
      </svg>
    </span>
  );
}

function Meter({ level }: { level: number }) {
  return (
    <span className={`meter lvl-${level}`} aria-hidden>
      {[1, 2, 3, 4, 5].map((i) => <i key={i} className={i <= level ? "is-on" : ""} />)}
    </span>
  );
}

const ASPECTS: { key: keyof Difficulty; label: string; about: string }[] = [
  { key: "speed", label: t("Speed||of the hands"), about: t("How fast each hand has to move, and both together") },
  { key: "stretch", label: t("Stretch||of the hand"), about: t("How wide chords and octaves open the hand") },
  { key: "leaps", label: t("Leaps"), about: t("Quick jumps further than the hand can reach") },
  { key: "chords", label: t("Chords"), about: t("How many notes each hand presses at once") },
  { key: "independence", label: t("Hand independence"), about: t("One hand striking in the middle of the other's figure") },
  { key: "reading", label: t("Reading||sheet music"), about: t("Sharps, flats and chromatic notes") },
  { key: "stamina", label: t("Stamina"), about: t("How long the hands must keep going") },
];

/** The widest chord, from a fifth (7 keys) to a tenth (16 keys) and more. */
const WIDEST = [
  t("Widest chord: a 5th"),
  t("Widest chord: a minor 6th"),
  t("Widest chord: a 6th"),
  t("Widest chord: a minor 7th"),
  t("Widest chord: a 7th"),
  t("Widest chord: an octave"),
  t("Widest chord: a minor 9th"),
  t("Widest chord: a 9th"),
  t("Widest chord: a minor 10th"),
  t("Widest chord: a 10th"),
];

function Detail({ song, progress, favourite, onOpen, onFavourite, playhead, onListen, onStopListening, onRemove }: {
  song: SongInfo | null; progress?: SongProgress; favourite: boolean; onOpen: (path: string, at?: number, loop?: [number, number]) => void; onFavourite: (path: string) => void;
  /** Where the preview of this song is, while it plays. */
  playhead: Live<number> | null; onListen: (path: string, at?: number) => void; onStopListening: () => void;
  onRemove?: () => void;
}) {
  const preview = !!playhead;
  const [full, setFull] = useState<Song | null>(null);
  const cache = useRef(new Map<string, Song>());

  useEffect(() => {
    setFull(null);
    if (!song) return;
    const hit = cache.current.get(song.path);
    if (hit) return setFull(hit);
    let alive = true;
    const t = setTimeout(() => {
      engine.peekSong(song.path).then((s) => {
        cache.current.set(song.path, s);
        if (cache.current.size > 40) cache.current.delete(cache.current.keys().next().value!);
        if (alive) setFull(s);
      }).catch(() => {});
    }, 90);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [song?.path]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!song) return <aside className="lib-detail is-empty kd-muted">{t("Pick a song to see how it plays.")}</aside>;
  const d = song.difficulty;
  const top = [...ASPECTS].sort((a, b) => (d[b.key] as number) - (d[a.key] as number)).slice(0, 2).map((a) => a.key);
  const facts = [
    tn("Up to {n} notes a second in one hand", d.handSpeed, { one: "Up to {n} note a second in one hand" }),
    d.span >= 7 ? WIDEST[Math.min(d.span, 16) - 7] : t("Small hand positions"),
    d.leapsPerMinute >= 3 ? tn("{n} quick leaps a minute", d.leapsPerMinute, { one: "{n} quick leap a minute" }) : t("Hardly any leaps"),
  ];
  return (
    <aside className="lib-detail" aria-label={t("Song details")}>
      <div className="detail-inner" key={song.path}>
        <div className="detail-head">
          <h3 className="detail-title">{song.title}</h3>
          {song.subtitle ? <div className="detail-sub">{song.subtitle}</div> : null}
          {song.folder ? <div className="detail-folder kd-muted"><K.Icon name="folder" size={14} /> {song.folder.replace(/\//g, " › ")}</div> : null}
        </div>

        <Roll song={full} info={song} playhead={playhead} onPick={(t) => onListen(song.path, t)} />

        <div className="detail-actions">
          <K.Button variant="primary" size="lg" icon="play" onClick={() => onOpen(song.path)}>{t("Play")}</K.Button>
          <K.Button variant="secondary" size="lg" icon={preview ? "stop" : "headphones"} onClick={() => (preview ? onStopListening() : onListen(song.path))} title={preview ? t("Stop listening (Space)") : t("Listen without opening (Space) · click the overview to start anywhere")}>
            {preview ? t("Stop||listening") : t("Listen")}
          </K.Button>
          {d.level >= 3 ? (
            <K.Button variant="secondary" size="lg" icon="loop" onClick={() => onOpen(song.path, Math.max(0, d.hardestAt - 1), [Math.max(0, d.hardestAt - 1), Math.min(song.duration, d.hardestAt + 5)])} title={t("Loop the most demanding passage")}>
              {t("Hardest part · {time}", { time: fmtTime(d.hardestAt) })}
            </K.Button>
          ) : null}
          <K.IconButton icon="heart" variant="outline" size="lg" label={favourite ? t("Remove from favourites") : t("Add to favourites")} active={favourite} onClick={() => onFavourite(song.path)} />
        </div>

        <Progress progress={progress} />

        <div className="detail-level">
          <div className={`detail-level-name lvl lvl-${d.level}`}>{LEVELS[d.level]}</div>
          <div className="detail-score kd-mono"><b>{decimal(d.score)}</b> / 10</div>
        </div>
        <div className="aspects">
          {ASPECTS.map((a) => {
            const v = d[a.key] as number;
            return (
              <div key={a.key} className={"aspect" + (top.includes(a.key) && v > 0.35 ? " is-top" : "")} title={a.about}>
                <span className="aspect-label">{a.label}</span>
                <span className="aspect-bar"><i style={{ width: Math.max(2, v * 100) + "%" }} /></span>
              </div>
            );
          })}
        </div>
        <ul className="facts">
          {facts.map((f) => <li key={f}>{f}</li>)}
        </ul>

        <dl className="stats">
          <div><dt>{t("Length")}</dt><dd className="kd-mono">{fmtTime(song.duration)}</dd></div>
          <div><dt>{t("Notes")}</dt><dd className="kd-mono">{number(song.notes)}</dd></div>
          <div><dt>{t("Tempo")}</dt><dd className="kd-mono">{t("{n} BPM", { n: Math.round(song.bpm) })}</dd></div>
          <div><dt>{t("Range||lowest to highest note")}</dt><dd className="kd-mono">{noteName(song.low, DEFAULT_NAMES, true)}–{noteName(song.high, DEFAULT_NAMES, true)}</dd></div>
          <div className="wide"><dt>{t("Hands")}</dt><dd>{song.handsFromFile ? t("From the file's parts") : t("Split at middle C")}</dd></div>
        </dl>
        {onRemove ? <Confirm label={t("Remove from Kanade")} ask={t("Really remove it?")} onYes={onRemove} /> : null}
      </div>
    </aside>
  );
}

function Progress({ progress: p }: { progress?: SongProgress }) {
  if (!p || !p.plays) return <div className="progress is-new kd-muted">{t("Not played yet.")}</div>;
  return (
    <div className={"progress" + (p.mastered ? " is-mastered" : "")}>
      <div className="progress-head">
        <span className="kd-label">{t("Your progress")}</span>
        {p.mastered ? COMMA : null}{p.mastered ? <span className="mastered"><K.Icon name="check" size={14} strokeWidth={3} /> {t("Mastered")}</span> : null}
      </div>
      <div className="progress-grid">
        <div><b className="kd-mono">{p.bestAccuracy != null ? percent(p.bestAccuracy) : "–"}</b>{COMMA}<span>{t("best accuracy")}</span></div>
        <div><b className="kd-mono">{p.bestSpeed != null ? percent(p.bestSpeed) : "–"}</b>{COMMA}<span>{t("fastest clean tempo")}</span></div>
        <div><b className="kd-mono">{number(p.completions)}</b>{COMMA}<span>{tn("times finished", p.completions, { one: "time finished" })}</span></div>
      </div>
      <div className="progress-foot kd-muted">{t("Practised {time}", { time: fmtDuration(p.seconds) })} · {tn("played {n} times", p.plays, { one: "played {n} time" })}</div>
    </div>
  );
}

/** The whole song at a glance: time across, pitch up, coloured by hand. */
function Roll({ song, info, playhead, onPick }: { song: Song | null; info: SongInfo; playhead: Live<number> | null; onPick: (t: number) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    const w = c.clientWidth, h = c.clientHeight;
    c.width = w * dpr;
    c.height = h * dpr;
    const g = c.getContext("2d")!;
    g.scale(dpr, dpr);
    g.clearRect(0, 0, w, h);
    if (!song) return;
    const css = getComputedStyle(c);
    const right = css.getPropertyValue("--note-right").trim() || "#d4af37";
    const left = css.getPropertyValue("--note-left").trim() || "#7c6cf0";
    const lo = song.lowest - 2, hi = song.highest + 2;
    const rowH = Math.max(1, h / (hi - lo));
    const sx = w / Math.max(1, song.duration);
    for (const n of song.notes) {
      g.fillStyle = n.h ? right : left;
      g.globalAlpha = 0.35 + (n.v / 127) * 0.65;
      g.fillRect(n.s * sx, h - (n.k - lo + 1) * rowH, Math.max(1, n.d * sx), Math.max(1, rowH - 0.5));
    }
  }, [song]);
  const d = info.difficulty;
  return (
    <div
      className={"roll" + (song ? " is-ready" : "")}
      title={isPhone ? undefined : t("Click to listen from here")}
      onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        onPick(Math.max(0, ((e.clientX - r.left) / r.width) * info.duration));
      }}
    >
      <canvas ref={ref} aria-label={t("Overview of the whole song")} />
      {playhead ? <RollHead at={playhead} duration={info.duration} /> : null}
      {d.level >= 3 ? <span className="roll-hard" style={{ left: (d.hardestAt / info.duration) * 100 + "%", width: (4 / Math.max(1, info.duration)) * 100 + "%" }} /> : null}
    </div>
  );
}

/** The preview's playhead: the only thing that redraws as it moves. */
function RollHead({ at, duration }: { at: Live<number>; duration: number }) {
  const t = useLive(at);
  return <span className="roll-head" style={{ left: (Math.max(0, t) / Math.max(1, duration)) * 100 + "%" }} />;
}

/** A button that asks once more, in its own place, before it does anything. */
export function Confirm({ label, ask, onYes }: { label: string; ask: string; onYes: () => void }) {
  const [asking, setAsking] = useState(false);
  // The keyboard goes to "Keep" with the question, and back to the button if it's still there when the question goes.
  const box = useRef<HTMLDivElement>(null), back = useRef(false);
  const keep = () => { back.current = !!box.current?.contains(document.activeElement); setAsking(false); };
  useEffect(() => {
    if (!asking) return;
    const t = setTimeout(keep, 6000);
    return () => clearTimeout(t);
  }, [asking]);
  if (!asking) return <K.Button variant="ghost" size="sm" autoFocus={back.current} onClick={() => setAsking(true)}>{label}</K.Button>;
  return (
    <div className="confirm" ref={box}>
      <span role="alert">{ask}</span>
      <K.Button variant="secondary" size="sm" onClick={onYes}>{t("Remove")}</K.Button>
      <K.Button variant="ghost" size="sm" autoFocus onClick={keep}>{t("Keep||don't remove")}</K.Button>
    </div>
  );
}

/** The phone's way to more songs: single files, or a folder with everything in it. */
function AddMenu() {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    // Before the library takes Back as "a screen back".
    const esc = (e: KeyboardEvent) => {
      if (e.code !== "Escape") return;
      e.stopImmediatePropagation();
      setOpen(false);
    };
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("keydown", esc, true);
    return () => {
      window.removeEventListener("pointerdown", away, true);
      window.removeEventListener("keydown", esc, true);
    };
  }, [open]);
  const choose = (what: "addSongs" | "addFolder") => {
    setOpen(false);
    bridge![what]();
  };
  return (
    <div className="add-menu" ref={box}>
      <K.IconButton icon="plus" label={t("Add songs")} active={open} onClick={() => setOpen((o) => !o)} />
      {open ? (
        <div className="add-pop" role="menu">
          <button role="menuitem" onClick={() => choose("addSongs")}><K.Icon name="import" size={18} /> {t("Songs…")}</button>
          <button role="menuitem" onClick={() => choose("addFolder")}><K.Icon name="folder" size={18} /> {t("A whole folder…")}</button>
        </div>
      ) : null}
    </div>
  );
}

function PhoneWelcome() {
  return (
    <div className="welcome">
      <div className="welcome-mark" aria-hidden>奏</div>
      <h2 className="welcome-title">{t("No songs yet")}</h2>
      <p className="kd-muted welcome-sub">{t("Add MIDI files from this phone, one by one or a whole folder. Kanade keeps its own copies, so the originals stay as they are.")}</p>
      <K.Button variant="primary" size="lg" icon="import" onClick={() => bridge!.addSongs()}>{t("Add songs…")}</K.Button>
      <K.Button variant="secondary" size="lg" icon="folder" onClick={() => bridge!.addFolder()}>{t("Add a folder…")}</K.Button>
    </div>
  );
}

function Welcome({ suggestions, onAdd, onChoose }: { suggestions: FolderSuggestion[]; onAdd: (p: string[]) => void; onChoose: () => void }) {
  return (
    <div className="welcome">
      <div className="welcome-mark" aria-hidden>奏</div>
      <h2 className="welcome-title">{t("Where are your MIDI files?")}</h2>
      <p className="kd-muted welcome-sub">{t("Pick one or more folders. Kanade reads every song inside, subfolders included, and checks them again each time it starts.")}</p>
      {suggestions.length ? (
        <div className="welcome-suggest">
          <div className="kd-label">{t("Found on this PC")}</div>
          {suggestions.map((s, i) => (
            <button key={s.path} className="suggest-row" aria-label={said(s.name, s.path, tn("{n} songs", s.songs, { one: "{n} song" }))} style={{ animationDelay: 200 + i * 60 + "ms" }} onClick={() => onAdd([s.path])}>
              <K.Icon name="folder" size={20} />
              <span className="suggest-text">
                <span className="suggest-name">{s.name}</span>
                <span className="suggest-path kd-mono kd-muted">{s.path}</span>
              </span>
              <span className="suggest-count">{tn("{n} songs", s.songs, { one: "{n} song" })}</span>
              <K.Icon name="plus" size={18} />
            </button>
          ))}
        </div>
      ) : null}
      <K.Button variant={suggestions.length ? "secondary" : "primary"} size="lg" icon="folder" onClick={onChoose}>{t("Choose a folder…")}</K.Button>
    </div>
  );
}
