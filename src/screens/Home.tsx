import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { COMMA } from "../rich";
import { K } from "../ds";
import { preludeNotes, type Library, type SongNote } from "../engine";
import { endsBefore, Highway, soundingKeys, type Scrub } from "../Highway";
import { isPhone } from "../phone";
import { LEVELS, type Recent } from "../store";
import { decimal, said, t, tn } from "../words";

interface Props {
  active: boolean;
  library: Library | null;
  folders: string[];
  recents: Recent[];
  lastSong: { path: string; title: string; subtitle: string | null } | null;
  hasSong: boolean;
  onPlay: () => void;
  onContinue: () => void;
  onSettings: () => void;
  /** The version waiting to be installed, if any. */
  updateReady: string | null;
  onQuit: () => void;
  onOpen: (path: string) => void;
}

interface Item { id: string; label: string; hint: string; run: () => void; dot?: boolean }

export function Home({ active, library, folders, recents, lastSong, hasSong, onPlay, onContinue, onSettings, updateReady, onQuit, onOpen }: Props) {
  const count = library?.songs.length ?? 0;
  const hours = library ? library.songs.reduce((all, s) => all + s.duration, 0) / 3600 : 0;
  const items: Item[] = [
    {
      id: "play",
      label: t("Play"),
      hint: !folders.length ? t("Choose where your MIDI files live") : library ? `${tn("{n} songs", count, { one: "{n} song" })} · ${hours >= 1 ? t("{hours} hours of music", { hours: decimal(hours) }) : tn("{n} minutes of music", Math.round(hours * 60), { one: "{n} minute of music" })}` : t("Reading your library…"),
      run: onPlay,
    },
    ...(lastSong ? [{ id: "continue", label: hasSong ? t("Continue") : t("Resume"), hint: lastSong.title, run: onContinue }] : []),
    { id: "settings", label: t("Settings"), hint: updateReady ? t("Kanade {version} is ready to install", { version: updateReady }) : isPhone ? t("Songs, sound, themes and effects") : t("Folders, pianos, themes and effects"), run: onSettings, dot: !!updateReady },
    // A phone's apps are left with its Home or Back.
    ...(isPhone ? [] : [{ id: "quit", label: t("Quit"), hint: "", run: onQuit }]),
  ];
  const [sel, setSel] = useState(0);
  const menu = useRef<HTMLElement>(null);
  // The arrow keys take the keyboard along, so Enter opens the line that is lit and a screen reader says it.
  const go = (i: number) => { setSel(i); menu.current?.querySelectorAll<HTMLElement>(".home-item")[i]?.focus(); };

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement) return;
      if (e.code === "ArrowDown") e.preventDefault(), go((sel + 1) % items.length);
      else if (e.code === "ArrowUp") e.preventDefault(), go((sel - 1 + items.length) % items.length);
      else if (e.code === "Enter" && !(document.activeElement instanceof HTMLButtonElement)) e.preventDefault(), items[sel]?.run();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const recentSongs = useMemo(
    () => recents.map((r) => library?.songs.find((s) => s.path === r.path)).filter((s): s is NonNullable<typeof s> => !!s).slice(0, 4),
    [recents, library],
  );

  return (
    <div className="home">
      <Backdrop active={active} />
      <div className="home-main">
        <div className="home-brand">
          <span className="home-mark" aria-hidden>奏</span>
          <h1 className="home-name" tabIndex={-1}>Kanade</h1>
          <p className="home-tagline">{t("Your MIDI library, played on a real grand piano.")}</p>
        </div>
        <nav ref={menu} className="home-menu" aria-label={t("Main menu")}>
          {items.map((it, i) => (
            <button
              key={it.id}
              aria-label={said(it.label, it.dot && t("Update available"), it.hint)}
              className={"home-item" + (i === sel ? " is-sel" : "") + (it.id === "quit" ? " is-quiet" : "")}
              style={{ animationDelay: 140 + i * 70 + "ms" }}
              onMouseEnter={() => setSel(i)}
              onFocus={() => setSel(i)}
              onClick={it.run}
            >
              <span className="home-item-label">{it.label}{it.dot ? <span className="upd-dot" role="img" aria-label={t("Update available")} /> : null}</span>
              {it.hint ? <span className="home-item-hint">{it.hint}</span> : null}
            </button>
          ))}
        </nav>
        {recentSongs.length ? (
          <section className="home-recent" aria-label={t("Recently played")}>
            <div className="kd-label">{t("Recently played")}</div>
            <div className="home-recent-row">
              {recentSongs.map((s, i) => (
                <button key={s.path} className="recent-card" aria-label={said(s.title, LEVELS[s.difficulty.level], s.subtitle)} style={{ animationDelay: 420 + i * 60 + "ms" }} onClick={() => onOpen(s.path)}>
                  <span className="recent-title">{s.title}</span>
                  <span className="recent-meta">
                    <span className={`lvl lvl-${s.difficulty.level}`}>{LEVELS[s.difficulty.level]}</span>
                    {s.subtitle ? <span className="recent-sub">{s.subtitle}</span> : null}
                  </span>
                </button>
              ))}
            </div>
          </section>
        ) : null}
      </div>
      {isPhone ? null : <footer className="home-foot kd-muted">
        <span><kbd>↑</kbd><kbd>↓</kbd>{COMMA} {t("choose||what the arrow keys do")}</span>{COMMA}
        <span><kbd>{t("Enter||key")}</kbd>{COMMA} {t("open||what Enter does")}</span>{COMMA}
        <span><kbd>Esc</kbd>{COMMA} {t("back||what Esc does")}</span>
      </footer>}
    </div>
  );
}

const NO_SCRUB: Scrub = { begin() {}, move() {}, end() {}, wheel() {} };

/** A silent, endlessly looping performance behind the menu. */
function Backdrop({ active }: { active: boolean }) {
  const { notes, loop, ends } = useMemo(() => {
    const base = preludeNotes();
    const loop = 60 / 72 / 4 * 16 * 8;
    const notes: SongNote[] = [];
    for (let r = 0; r < 3; r++) for (const n of base) notes.push({ ...n, s: n.s + r * loop });
    return { notes, loop, ends: endsBefore(notes) };
  }, []);
  const t0 = useRef(performance.now());
  const getNow = useCallback(() => loop + (((performance.now() - t0.current) / 1000) * 0.9) % loop, [loop]);
  const [pressed, setPressed] = useState<Record<number, "left" | "right">>({});
  const [h, setH] = useState(600);
  const ref = useRef<HTMLDivElement>(null);

  // Only the keys need React, and only when they change; the notes draw themselves.
  useEffect(() => {
    if (!active) return;
    let raf = 0, sig = "";
    const tick = () => {
      const keys = soundingKeys(notes, ends, getNow());
      const next = Object.keys(keys).join(",");
      if (next !== sig) { sig = next; setPressed(keys); }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [active, notes, ends, getNow]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setH(el.clientHeight));
    ro.observe(el);
    setH(el.clientHeight);
    return () => ro.disconnect();
  }, []);

  const keyH = 96;
  // Three octaves on a phone: five would be slivers.
  const [low, high] = isPhone ? [48, 83] : [36, 95];
  return (
    <div className="home-backdrop" ref={ref} aria-hidden>
      <div className="kd-highway home-hw">
        <Highway notes={notes} getNow={getNow} from={low} to={high} windowSec={4.5} height={Math.max(200, h - keyH)} labels={false} scrub={NO_SCRUB} />
        <K.Keyboard low={low} high={high} pressed={pressed} height={keyH} effect="bloom" intensity="subtle" labels="none" label="" />
      </div>
    </div>
  );
}
