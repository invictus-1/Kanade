import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { K } from "../ds";
import { engine, inTauri, type Difficulty, type FolderSuggestion, type Library as LibraryData, type Song, type SongInfo } from "../engine";
import { fmtTime, noteName } from "../keys";
import { fmtDuration, LEVELS, type ProgressMap, type Recent, type SongProgress } from "../store";
import type { Toast } from "../App";

type Scope = { kind: "all" } | { kind: "recent" } | { kind: "fav" } | { kind: "folder"; root: string; folder: string };
type Sort = "name" | "level" | "length" | "newest";

/** Where the user is in the library; kept by the app so it survives a trip to the player. */
export interface LibraryView { scope: Scope; query: string; sort: Sort; level: number; selected: string | null; open: Record<string, boolean> }
export const LIBRARY_VIEW: LibraryView = { scope: { kind: "all" }, query: "", sort: "name", level: 0, selected: null, open: {} };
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
  toast: Toast;
}

interface FolderNode { root: string; folder: string; name: string; count: number; children: FolderNode[] }

function buildTree(lib: LibraryData): FolderNode[] {
  return lib.roots.map((r) => {
    const top: FolderNode = { root: r.path, folder: "", name: r.name, count: 0, children: [] };
    for (const s of lib.songs) {
      if (s.root !== r.path) continue;
      top.count++;
      let node = top;
      const parts = s.folder ? s.folder.split("/") : [];
      parts.forEach((p, i) => {
        const folder = parts.slice(0, i + 1).join("/");
        let child = node.children.find((c) => c.folder === folder);
        if (!child) node.children.push((child = { root: r.path, folder, name: p, count: 0, children: [] }));
        child.count++;
        node = child;
      });
    }
    const sort = (n: FolderNode) => {
      n.children.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
      n.children.forEach(sort);
    };
    sort(top);
    return top;
  });
}

const findNode = (tree: FolderNode[], root: string, folder: string): FolderNode | null => {
  const walk = (n: FolderNode): FolderNode | null => (n.root === root && n.folder === folder ? n : n.children.map(walk).find(Boolean) ?? null);
  return tree.map(walk).find(Boolean) ?? null;
};

/** Case- and accent-insensitive text for search. */
const fold = (s: string) => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();

export function Library({ active, library, scanning, folders, suggestions, favourites, recents, progress, current, view, setView, onBack, onOpen, onToggleFavourite, onSettings, onAddFolders }: Props) {
  const { scope, query, sort, level, open: open_ } = view;
  const selected = view.selected ?? current;
  const field = <K extends keyof LibraryView>(k: K): Setter<LibraryView[K]> => (v) =>
    setView((old) => ({ ...old, [k]: typeof v === "function" ? (v as (o: LibraryView[K]) => LibraryView[K])(old[k]) : v }));
  const setScope = field("scope"), setQuery = field("query"), setSort = field("sort"), setLevel = field("level"), setSelected = field("selected"), setOpen = field("open");
  const searchRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // The design system's SearchField doesn't forward refs, so find its input by id.
  useEffect(() => {
    searchRef.current = document.getElementById("lib-search-input") as HTMLInputElement | null;
  });

  const tree = useMemo(() => (library ? buildTree(library) : []), [library]);
  const byPath = useMemo(() => new Map(library?.songs.map((s) => [s.path, s]) ?? []), [library]);

  const node = scope.kind === "folder" ? findNode(tree, scope.root, scope.folder) : null;
  const searching = query.trim().length > 0;

  const songs = useMemo(() => {
    if (!library) return [];
    let list: SongInfo[];
    if (searching) {
      const words = fold(query).split(/\s+/).filter(Boolean);
      list = library.songs.filter((s) => {
        const hay = fold(`${s.title} ${s.subtitle ?? ""} ${s.folder}`);
        return words.every((w) => hay.includes(w));
      });
    } else if (scope.kind === "recent") list = recents.map((r) => byPath.get(r.path)).filter((s): s is SongInfo => !!s);
    else if (scope.kind === "fav") list = favourites.map((p) => byPath.get(p)).filter((s): s is SongInfo => !!s);
    else if (scope.kind === "folder") list = library.songs.filter((s) => s.root === scope.root && s.folder === scope.folder);
    else list = library.songs;
    if (level) list = list.filter((s) => s.difficulty.level === level);
    if (scope.kind === "recent" && !searching) return list;
    const by: Record<Sort, (a: SongInfo, b: SongInfo) => number> = {
      name: (a, b) => a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: "base" }),
      level: (a, b) => a.difficulty.score - b.difficulty.score,
      length: (a, b) => a.duration - b.duration,
      newest: (a, b) => b.modified - a.modified,
    };
    return [...list].sort(by[sort]);
  }, [library, searching, query, scope, recents, favourites, byPath, level, sort]);

  const subfolders = !searching && node ? node.children : [];
  const showFolder = searching || scope.kind !== "folder";
  const sel = selected ? byPath.get(selected) ?? null : null;

  // Keep a selection inside the visible list.
  useEffect(() => {
    if (!songs.length) return;
    if (!selected || !songs.some((s) => s.path === selected)) setSelected(songs[0].path);
  }, [songs]); // eslint-disable-line react-hooks/exhaustive-deps

  const moveSel = useCallback((d: number) => {
    if (!songs.length) return;
    const i = Math.max(0, songs.findIndex((s) => s.path === selected));
    const next = songs[Math.max(0, Math.min(songs.length - 1, i + d))];
    setSelected(next.path);
    listRef.current?.querySelector(`[data-path="${CSS.escape(next.path)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [songs, selected]);

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      const inSearch = e.target === searchRef.current;
      if ((e.ctrlKey && e.code === "KeyF") || (e.key === "/" && !inSearch)) return e.preventDefault(), searchRef.current?.focus();
      if (e.code === "Escape") {
        e.preventDefault();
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
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, query, scope, selected, moveSel, onBack, onOpen]);

  const openFolder = (root: string, folder: string) => {
    setQuery("");
    setScope({ kind: "folder", root, folder });
    setOpen((o) => ({ ...o, [root + "|" + folder]: true, [root + "|"]: true }));
  };

  const addFolder = async () => {
    if (!inTauri) return onAddFolders(suggestions.map((s) => s.path));
    const picked = await open({ directory: true, multiple: true, title: "Choose folders with MIDI files" });
    const list = Array.isArray(picked) ? picked : picked ? [picked] : [];
    if (list.length) onAddFolders(list);
  };

  const openFile = async () => {
    if (!inTauri) return onOpen(library?.songs[0]?.path ?? "preview://prelude");
    const path = await open({ multiple: false, directory: false, filters: [{ name: "MIDI files", extensions: ["mid", "midi", "kar"] }] });
    if (typeof path === "string") onOpen(path);
  };

  const title = searching ? "Search" : scope.kind === "recent" ? "Recently played" : scope.kind === "fav" ? "Favourites" : scope.kind === "folder" ? node?.name ?? "Folder" : "All songs";
  const crumbs = scope.kind === "folder" && !searching ? crumbsFor(tree, scope.root, scope.folder) : [];
  const empty = !folders.length;

  return (
    <div className="library">
      <header className="lib-top">
        <button className="back" onClick={onBack} aria-label="Back to the main menu (Esc)">
          <K.Icon name="chevron-right" size={18} />
          <span>Menu</span>
        </button>
        <h1 className="lib-heading">Library</h1>
        <div className="lib-search">
          <K.SearchField id="lib-search-input" placeholder="Search titles, original titles and folders" value={query} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setQuery(e.target.value)} shortcut="/" label="Search the library" />
        </div>
        <div className="lib-actions">
          <K.Button variant="ghost" size="sm" icon="import" onClick={openFile}>Open file</K.Button>
          <K.IconButton icon="settings" label="Library settings" onClick={onSettings} />
        </div>
      </header>

      {empty ? (
        <Welcome suggestions={suggestions} onAdd={onAddFolders} onChoose={addFolder} />
      ) : (
        <div className="lib-body">
          <aside className="lib-side" aria-label="Library sections">
            <SideItem icon="library" label="All songs" count={library?.songs.length} on={!searching && scope.kind === "all"} onClick={() => { setQuery(""); setScope({ kind: "all" }); }} />
            <SideItem icon="hourglass" label="Recently played" count={recents.filter((r) => byPath.has(r.path)).length} on={!searching && scope.kind === "recent"} onClick={() => { setQuery(""); setScope({ kind: "recent" }); }} />
            <SideItem icon="heart" label="Favourites" count={favourites.filter((p) => byPath.has(p)).length} on={!searching && scope.kind === "fav"} onClick={() => { setQuery(""); setScope({ kind: "fav" }); }} />
            <div className="side-head">
              <span className="kd-label">Folders</span>
              <button className="side-add" onClick={addFolder} aria-label="Add a folder"><K.Icon name="plus" size={16} /></button>
            </div>
            <div className="side-tree">
              {tree.map((n) => (
                <TreeNode key={n.root} node={n} depth={0} scope={scope} searching={searching} open={open_} setOpen={setOpen} onPick={openFolder} />
              ))}
              {library?.roots.filter((r) => r.missing).map((r) => (
                <div key={r.path} className="side-missing" title={r.path}><K.Icon name="warn" size={16} /> {r.name} is missing</div>
              ))}
            </div>
          </aside>

          <section className="lib-main" aria-label={title}>
            <div className="lib-main-head">
              <div className="lib-title-wrap">
                {crumbs.length > 1 ? (
                  <nav className="crumbs" aria-label="Folder path">
                    {crumbs.slice(0, -1).map((c) => (
                      <button key={c.folder} onClick={() => openFolder(c.root, c.folder)}>{c.name}</button>
                    ))}
                  </nav>
                ) : null}
                <h2 className="lib-title" key={title + (searching ? "" : JSON.stringify(scope))}>{title}</h2>
                <div className="lib-count kd-muted">
                  {scanning && !library ? "Reading your library…" : `${songs.length.toLocaleString("en-US")} ${songs.length === 1 ? "song" : "songs"}`}
                  {subfolders.length ? ` · ${subfolders.length} ${subfolders.length === 1 ? "folder" : "folders"}` : ""}
                </div>
              </div>
              <div className="lib-tools">
                <LevelFilter value={level} onChange={setLevel} />
                <K.SegmentedControl size="sm" label="Sort by" value={sort} onChange={(v: string) => setSort(v as Sort)} options={[{ value: "name", label: "Name" }, { value: "level", label: "Level" }, { value: "length", label: "Length" }, { value: "newest", label: "Newest" }]} />
              </div>
            </div>

            <div className="lib-scroll" ref={listRef}>
              {subfolders.length ? (
                <div className="folder-grid">
                  {subfolders.map((f, i) => (
                    <FolderTile key={f.folder} node={f} songs={library?.songs ?? []} index={i} onOpen={() => openFolder(f.root, f.folder)} />
                  ))}
                </div>
              ) : null}
              {songs.length ? (
                <div className="song-list" role="listbox" aria-label="Songs" key={title + level + sort}>
                  {songs.map((s, i) => (
                    <SongRowItem
                      key={s.path} song={s} index={i} selected={s.path === selected} playing={s.path === current}
                      favourite={favourites.includes(s.path)} showFolder={showFolder} progress={progress[s.path]}
                      onSelect={() => setSelected(s.path)} onOpen={() => onOpen(s.path)} onFavourite={() => onToggleFavourite(s.path)}
                    />
                  ))}
                </div>
              ) : !subfolders.length ? (
                <div className="lib-empty kd-muted">
                  {searching ? `Nothing matches “${query}”.` : scope.kind === "fav" ? "Songs you heart show up here." : scope.kind === "recent" ? "Songs you play show up here." : level ? `No ${LEVELS[level].toLowerCase()} songs here.` : "No songs here."}
                </div>
              ) : null}
            </div>
          </section>

          <Detail song={sel} progress={sel ? progress[sel.path] : undefined} favourite={!!sel && favourites.includes(sel.path)} onOpen={onOpen} onFavourite={onToggleFavourite} />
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

function SideItem({ icon, label, count, on, onClick }: { icon: "library" | "hourglass" | "heart"; label: string; count?: number; on: boolean; onClick: () => void }) {
  return (
    <button className={"side-item" + (on ? " is-on" : "")} onClick={onClick} aria-current={on || undefined}>
      <K.Icon name={icon} size={18} />
      <span>{label}</span>
      {count != null ? <span className="side-count kd-mono">{count}</span> : null}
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
      <div className={"side-item tree-item" + (on ? " is-on" : "")} style={{ paddingLeft: 8 + depth * 14 }}>
        {node.children.length ? (
          <button className={"tree-twist" + (isOpen ? " is-open" : "")} aria-label={isOpen ? "Collapse" : "Expand"} aria-expanded={isOpen} onClick={() => setOpen((o) => ({ ...o, [id]: !isOpen }))}>
            <K.Icon name="chevron-right" size={14} />
          </button>
        ) : <span className="tree-twist" />}
        <button className="tree-label" onClick={() => onPick(node.root, node.folder)} title={node.folder || node.root}>
          <K.Icon name="folder" size={16} />
          <span>{node.name}</span>
          <span className="side-count kd-mono">{node.count}</span>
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

function FolderTile({ node, songs, index, onOpen }: { node: FolderNode; songs: SongInfo[]; index: number; onOpen: () => void }) {
  // How the folder's songs spread across the five levels.
  const spread = useMemo(() => {
    const c = [0, 0, 0, 0, 0];
    const prefix = node.folder + "/";
    for (const s of songs) if (s.root === node.root && (s.folder === node.folder || s.folder.startsWith(prefix))) c[s.difficulty.level - 1]++;
    return c;
  }, [node, songs]);
  const max = Math.max(1, ...spread);
  return (
    <button className="folder-tile" style={{ animationDelay: Math.min(index, 12) * 30 + "ms" }} onClick={onOpen}>
      <span className="folder-icon"><K.Icon name="folder" size={22} /></span>
      <span className="folder-name">{node.name}</span>
      <span className="folder-meta kd-muted">
        {node.count} {node.count === 1 ? "song" : "songs"}
        {node.children.length ? ` · ${node.children.length} ${node.children.length === 1 ? "folder" : "folders"}` : ""}
      </span>
      <span className="folder-spread" aria-label="Songs by level">
        {spread.map((n, i) => <i key={i} className={`lvl-bar lvl-${i + 1}`} style={{ height: 3 + (n / max) * 15 }} title={`${LEVELS[i + 1]}: ${n}`} />)}
      </span>
    </button>
  );
}

function LevelFilter({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  return (
    <div className="level-filter" role="radiogroup" aria-label="Filter by level">
      <button role="radio" aria-checked={value === 0} className={value === 0 ? "is-on" : ""} onClick={() => onChange(0)}>Any level</button>
      {[1, 2, 3, 4, 5].map((l) => (
        <button key={l} role="radio" aria-checked={value === l} className={`lvl-dot lvl-${l}` + (value === l ? " is-on" : "")} title={LEVELS[l]} aria-label={LEVELS[l]} onClick={() => onChange(value === l ? 0 : l)}>
          <i />
        </button>
      ))}
    </div>
  );
}

const SongRowItem = memo(function SongRowItem({ song, index, selected, playing, favourite, showFolder, progress, onSelect, onOpen, onFavourite }: {
  song: SongInfo; index: number; selected: boolean; playing: boolean; favourite: boolean; showFolder: boolean; progress?: SongProgress;
  onSelect: () => void; onOpen: () => void; onFavourite: () => void;
}) {
  return (
    <div
      className={"song-row" + (selected ? " is-sel" : "") + (playing ? " is-playing" : "")}
      role="option"
      aria-selected={selected}
      data-path={song.path}
      style={{ animationDelay: Math.min(index, 18) * 22 + "ms" }}
      onClick={onSelect}
      onDoubleClick={onOpen}
    >
      <button className="row-play" aria-label={`Play ${song.title}`} onClick={(e) => { e.stopPropagation(); onOpen(); }}>
        <K.Icon name="play" size={16} />
      </button>
      <div className="row-text">
        <div className="row-title">{song.title}</div>
        <div className="row-sub">
          {song.subtitle ? <span className="row-subtitle">{song.subtitle}</span> : null}
          {showFolder && song.folder ? <span className="row-folder">{song.folder.split("/").pop()}</span> : null}
        </div>
      </div>
      <div className="row-level">
        <Meter level={song.difficulty.level} />
        <span className={`lvl lvl-${song.difficulty.level}`}>{LEVELS[song.difficulty.level]}</span>
      </div>
      <ProgressMark progress={progress} />
      <div className="row-len kd-mono">{fmtTime(song.duration)}</div>
      <button className={"row-fav" + (favourite ? " is-on" : "")} aria-label={favourite ? "Remove from favourites" : "Add to favourites"} aria-pressed={favourite} onClick={(e) => { e.stopPropagation(); onFavourite(); }}>
        <K.Icon name="heart" size={16} />
      </button>
    </div>
  );
});

/** Nothing yet, a dot once played, a ring for the best accuracy, a gold check once mastered. */
function ProgressMark({ progress }: { progress?: SongProgress }) {
  if (!progress || !progress.plays) return <span className="pmark" />;
  if (progress.mastered) return <span className="pmark is-mastered" title="Mastered"><K.Icon name="check" size={12} strokeWidth={3} /></span>;
  const acc = progress.bestAccuracy;
  if (acc == null) return <span className="pmark is-played" title={`Played ${progress.plays} ${progress.plays === 1 ? "time" : "times"}`}><i /></span>;
  const c = 2 * Math.PI * 7;
  return (
    <span className="pmark is-ring" title={`Best accuracy ${(acc * 100).toFixed(0)}%`}>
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
  { key: "speed", label: "Speed", about: "How fast each hand has to move, and both together" },
  { key: "stretch", label: "Stretch", about: "How wide chords and octaves open the hand" },
  { key: "leaps", label: "Leaps", about: "Quick jumps further than the hand can reach" },
  { key: "chords", label: "Chords", about: "How many notes each hand presses at once" },
  { key: "independence", label: "Hand independence", about: "One hand striking in the middle of the other's figure" },
  { key: "reading", label: "Reading", about: "Sharps, flats and chromatic notes" },
  { key: "stamina", label: "Stamina", about: "How long the hands must keep going" },
];

const INTERVALS = ["unison", "minor 2nd", "2nd", "minor 3rd", "3rd", "4th", "tritone", "5th", "minor 6th", "6th", "minor 7th", "7th", "octave", "minor 9th", "9th", "minor 10th", "10th"];

function Detail({ song, progress, favourite, onOpen, onFavourite }: {
  song: SongInfo | null; progress?: SongProgress; favourite: boolean; onOpen: (path: string, at?: number, loop?: [number, number]) => void; onFavourite: (path: string) => void;
}) {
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

  if (!song) return <aside className="lib-detail is-empty kd-muted">Pick a song to see how it plays.</aside>;
  const d = song.difficulty;
  const top = [...ASPECTS].sort((a, b) => (d[b.key] as number) - (d[a.key] as number)).slice(0, 2).map((a) => a.key);
  const facts = [
    `Up to ${d.handSpeed} notes a second in one hand`,
    d.span >= 7 ? `Widest chord: ${/^[aeiou]/.test(INTERVALS[Math.min(d.span, 16)]) ? "an" : "a"} ${INTERVALS[Math.min(d.span, 16)]}` : "Small hand positions",
    d.leapsPerMinute >= 3 ? `${d.leapsPerMinute} quick leaps a minute` : "Hardly any leaps",
  ];
  return (
    <aside className="lib-detail" aria-label="Song details">
      <div className="detail-inner" key={song.path}>
        <div className="detail-head">
          <h3 className="detail-title">{song.title}</h3>
          {song.subtitle ? <div className="detail-sub">{song.subtitle}</div> : null}
          {song.folder ? <div className="detail-folder kd-muted"><K.Icon name="folder" size={14} /> {song.folder.replace(/\//g, " › ")}</div> : null}
        </div>

        <Roll song={full} info={song} />

        <div className="detail-actions">
          <K.Button variant="primary" size="lg" icon="play" onClick={() => onOpen(song.path)}>Play</K.Button>
          {d.level >= 3 ? (
            <K.Button variant="secondary" size="lg" icon="loop" onClick={() => onOpen(song.path, Math.max(0, d.hardestAt - 1), [Math.max(0, d.hardestAt - 1), Math.min(song.duration, d.hardestAt + 5)])} title="Loop the most demanding passage">
              Hardest part · {fmtTime(d.hardestAt)}
            </K.Button>
          ) : null}
          <K.IconButton icon="heart" variant="outline" size="lg" label={favourite ? "Remove from favourites" : "Add to favourites"} active={favourite} onClick={() => onFavourite(song.path)} />
        </div>

        <Progress progress={progress} />

        <div className="detail-level">
          <div className={`detail-level-name lvl lvl-${d.level}`}>{LEVELS[d.level]}</div>
          <div className="detail-score kd-mono"><b>{d.score.toFixed(1)}</b> / 10</div>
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
          <div><dt>Length</dt><dd className="kd-mono">{fmtTime(song.duration)}</dd></div>
          <div><dt>Notes</dt><dd className="kd-mono">{song.notes.toLocaleString("en-US")}</dd></div>
          <div><dt>Tempo</dt><dd className="kd-mono">{Math.round(song.bpm)} BPM</dd></div>
          <div><dt>Range</dt><dd className="kd-mono">{noteName(song.low)}–{noteName(song.high)}</dd></div>
          <div className="wide"><dt>Hands</dt><dd>{song.handsFromFile ? "From the file's parts" : "Split at middle C"}</dd></div>
        </dl>
      </div>
    </aside>
  );
}

function Progress({ progress: p }: { progress?: SongProgress }) {
  if (!p || !p.plays) return <div className="progress is-new kd-muted">Not played yet.</div>;
  return (
    <div className={"progress" + (p.mastered ? " is-mastered" : "")}>
      <div className="progress-head">
        <span className="kd-label">Your progress</span>
        {p.mastered ? <span className="mastered"><K.Icon name="check" size={14} strokeWidth={3} /> Mastered</span> : null}
      </div>
      <div className="progress-grid">
        <div><b className="kd-mono">{p.bestAccuracy != null ? Math.round(p.bestAccuracy * 100) + "%" : "–"}</b><span>best accuracy</span></div>
        <div><b className="kd-mono">{p.bestSpeed != null ? Math.round(p.bestSpeed * 100) + "%" : "–"}</b><span>fastest clean tempo</span></div>
        <div><b className="kd-mono">{p.completions}</b><span>{p.completions === 1 ? "time finished" : "times finished"}</span></div>
      </div>
      <div className="progress-foot kd-muted">Practised {fmtDuration(p.seconds)} · played {p.plays} {p.plays === 1 ? "time" : "times"}</div>
    </div>
  );
}

/** The whole song at a glance: time across, pitch up, coloured by hand. */
function Roll({ song, info }: { song: Song | null; info: SongInfo }) {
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
    <div className={"roll" + (song ? " is-ready" : "")}>
      <canvas ref={ref} aria-label="Overview of the whole song" />
      {d.level >= 3 ? <span className="roll-hard" style={{ left: (d.hardestAt / info.duration) * 100 + "%", width: (4 / Math.max(1, info.duration)) * 100 + "%" }} /> : null}
    </div>
  );
}

function Welcome({ suggestions, onAdd, onChoose }: { suggestions: FolderSuggestion[]; onAdd: (p: string[]) => void; onChoose: () => void }) {
  return (
    <div className="welcome">
      <div className="welcome-mark" aria-hidden>奏</div>
      <h2 className="welcome-title">Where are your MIDI files?</h2>
      <p className="kd-muted welcome-sub">Pick one or more folders. Kanade reads every song inside, subfolders included, and checks them again each time it starts.</p>
      {suggestions.length ? (
        <div className="welcome-suggest">
          <div className="kd-label">Found on this PC</div>
          {suggestions.map((s, i) => (
            <button key={s.path} className="suggest-row" style={{ animationDelay: 200 + i * 60 + "ms" }} onClick={() => onAdd([s.path])}>
              <K.Icon name="folder" size={20} />
              <span className="suggest-text">
                <span className="suggest-name">{s.name}</span>
                <span className="suggest-path kd-mono kd-muted">{s.path}</span>
              </span>
              <span className="suggest-count">{s.songs} {s.songs === 1 ? "song" : "songs"}</span>
              <K.Icon name="plus" size={18} />
            </button>
          ))}
        </div>
      ) : null}
      <K.Button variant={suggestions.length ? "secondary" : "primary"} size="lg" icon="folder" onClick={onChoose}>Choose a folder…</K.Button>
    </div>
  );
}
