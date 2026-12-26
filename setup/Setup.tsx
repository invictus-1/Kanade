// Kanade Setup: welcome → music → options → installing → ready, and the uninstaller's
// confirm → removing → removed. All motion lives in Art.tsx and setup.css.
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { K } from "../src/ds";
import { live, type Live } from "../src/live";
import { THEMES } from "../src/store";
import { percent, said, t as say, td, tn } from "../src/words";
import { COMMA, Rich } from "../src/rich";
import Art from "./Art";
import { api, fmtBytes, type Progress, type Room, type SetupInfo, type Suggestion } from "./api";

type Stage = "welcome" | "music" | "options" | "installing" | "ready" | "failed" | "confirm" | "removing" | "removed";

const CHORD = [48, 55, 60, 64, 67, 72, 76, 79, 84];

function phaseTitle(p: Progress | null, uninstalling: boolean, quick = false) {
  if (uninstalling) return p?.phase === "finishing" ? say("Tidying up…") : say("Lowering the lid…");
  if (!p) return quick ? say("Waiting for Kanade to close…") : say("Getting ready…");
  if (p.phase === "finishing") return say("Finishing touches…");
  if (p.phase === "download") return p.file.startsWith("instruments/accurate-salamander") ? say("Fetching the concert grand…") : say("Fetching the second piano…");
  if (p.file.startsWith("instruments/accurate-salamander")) return say("Tuning the concert grand…");
  if (p.file.startsWith("instruments/")) return say("Voicing the second piano…");
  if (p.file.startsWith("songs/")) return say("Shelving the music…");
  return say("Placing Kanade…");
}

function fmtEta(s: number) {
  if (!isFinite(s) || s <= 0) return "";
  if (s < 5) return say("a few seconds left");
  if (s < 60) return say("about {n} s left", { n: Math.ceil(s / 5) * 5 });
  return say("about {n} min left", { n: Math.round(s / 60) });
}

/** Letters that rise one after another. */
function Rise({ text, delay = 0, className }: { text: string; delay?: number; className?: string }) {
  return (
    <span className={className} aria-label={text}>
      {[...text].map((ch, i) => (
        <span key={i} className="rise-ch" aria-hidden style={{ animationDelay: `${delay + i * 38}ms` }}>{ch === " " ? " " : ch}</span>
      ))}
    </span>
  );
}

/** The big percentage: redraws only when the whole number changes. */
function Percent({ shown }: { shown: Live<number> }) {
  const pct = useSyncExternalStore(shown.subscribe, () => Math.floor(shown.get() * 100));
  return <div className="big-pct"><span className="kd-mono">{pct}</span><small>{percent(0).replace(/\d/, "")}</small></div>;
}

/** The progress bar, in steps of a tenth of a percent (well under a pixel). */
function Bar({ shown }: { shown: Live<number> }) {
  const v = useSyncExternalStore(shown.subscribe, () => Math.round(shown.get() * 1000) / 10);
  return (
    <div className="kd-inst-progress big" role="progressbar" aria-valuenow={Math.round(v)} aria-valuemin={0} aria-valuemax={100}>
      <span style={{ width: `${v}%` }} />
    </div>
  );
}

function Steps({ names, at }: { names: string[]; at: number }) {
  return (
    <ol className="kd-steps" style={{ ["--done" as string]: at / (names.length - 1) }}>
      {names.map((s, i) => (
        <li key={s} className={i < at ? "is-done" : i === at ? "is-on" : undefined}>
          <span className="kd-step-dot">{i < at ? <K.Icon name="check" size={12} strokeWidth={2.5} /> : null}</span>
          <span>{s}</span>
        </li>
      ))}
    </ol>
  );
}

export default function Setup() {
  const [info, setInfo] = useState<SetupInfo | null>(null);
  const [stage, setStageRaw] = useState<Stage>("welcome");
  const [back, setBack] = useState(false);
  const [theme, setTheme] = useState("noir");
  const [suggestions, setSuggestions] = useState<Suggestion[] | null>(null);
  const [folders, setFolders] = useState<string[]>([]);
  const [dir, setDir] = useState("");
  const [room, setRoom] = useState<Room | null>(null);
  const [desktop, setDesktop] = useState(true);
  const [startMenu, setStartMenu] = useState(true);
  const [associate, setAssociate] = useState(true);
  const [keepData, setKeepData] = useState(true);
  const [launch, setLaunch] = useState(true);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [left, setLeft] = useState<string | null>(null);
  const [burst, setBurst] = useState(0);
  const [chord, setChord] = useState<number[]>([]);
  // The shown fraction glides every frame: kept outside React state, so only the number, the bar
  // and the lit keys redraw, not the whole window.
  const [shown] = useState(() => live(0));
  const [sweep] = useState(() => live(0));
  const samples = useRef<{ t: number; done: number }[]>([]);
  const [rate, setRate] = useState(0);

  const uninstalling = info?.mode === "uninstall";
  const updating = !uninstalling && !!info?.existing;
  const flow: Stage[] = uninstalling ? ["confirm", "removing", "removed"] : updating ? ["welcome", "options", "installing", "ready"] : ["welcome", "music", "options", "installing", "ready"];
  const stepNames = uninstalling ? [say("Confirm||setup step"), say("Remove||setup step"), say("Done||setup step")] : updating ? [say("Welcome||setup step"), say("Options||setup step"), say("Update||setup step"), say("Ready||setup step")] : [say("Welcome||setup step"), say("Music||setup step"), say("Options||setup step"), say("Install||setup step"), say("Ready||setup step")];
  const stepAt = Math.max(0, flow.indexOf(stage === "failed" ? (uninstalling ? "removing" : "installing") : stage));
  const busy = stage === "installing" || stage === "removing";
  const free = room?.free ?? null, need = room?.need ?? info?.bytes ?? 0, download = room?.download ?? info?.download ?? 0;
  const short = free != null && free < need + 64e6;
  /** As the Install button: room on the drive and something to install. */
  const canInstall = !short && !!info?.hasPayload;

  const go = useCallback((s: Stage, backwards = false) => { setBack(backwards); setStageRaw(s); }, []);

  useEffect(() => {
    api.info().then((i) => {
      setInfo(i);
      setDir(i.defaultDir);
      // An update keeps the choices the install was made with.
      if (i.existing) {
        setDesktop(i.existing.desktop);
        setStartMenu(i.existing.startMenu);
        setAssociate(i.existing.associate);
      }
      if (i.mode === "uninstall") setStageRaw("confirm");
      // Show the window once the first frame with content has painted.
      requestAnimationFrame(() => requestAnimationFrame(() => api.show()));
    });
  }, []);
  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);
  useEffect(() => {
    if (!info || uninstalling || updating || suggestions) return;
    api.suggest().then((s) => {
      setSuggestions(s);
      setFolders(s.filter((x) => x.songs >= 5 || /synthesia/i.test(x.path)).slice(0, 2).map((x) => x.path));
    });
  }, [info, uninstalling, updating, suggestions]);
  useEffect(() => {
    if (!dir) return;
    const t = setTimeout(() => api.room(dir).then(setRoom), 200);
    return () => clearTimeout(t);
  }, [dir]);

  // Progress and the end of the job.
  useEffect(() => {
    const offs: Promise<() => void>[] = [
      api.onProgress((p) => {
        setProgress(p);
        if (p.phase !== "finishing") {
          const now = performance.now();
          const list = samples.current;
          list.push({ t: now, done: p.done });
          while (list.length > 2 && now - list[0].t > 2000) list.shift();
          if (list.length > 1) setRate((list[list.length - 1].done - list[0].done) / ((now - list[0].t) / 1000));
        }
      }),
      api.onFinished((f) => {
        if (!f.ok) { setError(f.error ?? say("Something went wrong.")); go("failed"); return; }
        setLeft(f.left ?? null);
        setTimeout(() => go(uninstalling ? "removed" : "ready"), 450);
      }),
    ];
    return () => offs.forEach((o) => o.then((off) => off()));
  }, [go, uninstalling]);

  const fraction = progress ? (progress.phase !== "finishing" ? (progress.total ? progress.done / progress.total : 0) * 0.96 : 0.96 + 0.04 * (progress.done / Math.max(1, progress.total))) : 0;
  // The shown percentage glides toward the real one; the keyboard's sweep follows it (backwards
  // while uninstalling).
  useEffect(() => {
    const sweepOf = (v: number) => (uninstalling ? (stage === "removed" ? 0 : busy ? 1 - v : 1) : busy || stage === "ready" ? v : 0);
    sweep.set(sweepOf(shown.get()));
    if (!busy && stage !== "ready" && stage !== "removed") return;
    const target = stage === "ready" || stage === "removed" ? 1 : fraction;
    let raf = 0;
    const step = () => {
      const s = shown.get(), next = s + (target - s) * 0.12;
      const v = Math.abs(target - next) < 0.0005 ? target : next;
      shown.set(v);
      sweep.set(sweepOf(v));
      if (v !== target) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [fraction, busy, stage, uninstalling, shown, sweep]);

  // The finale: the new piano plays a chord and the keys throw sparks.
  useEffect(() => {
    if (stage !== "ready") return;
    setChord(CHORD);
    setBurst((b) => b + 1);
    const audio = new Audio("chord.wav");
    audio.volume = 0.8;
    audio.play().catch(() => {});
    const t = setTimeout(() => setChord([]), 2600);
    return () => clearTimeout(t);
  }, [stage]);

  const start = () => {
    setError(null);
    setProgress(null);
    shown.set(0);
    samples.current = [];
    if (uninstalling) {
      go("removing");
      api.uninstall(keepData).catch((e) => { setError(td(String(e))); go("failed"); });
    } else {
      go("installing");
      api.install({ dir, desktop, startMenu, associate, theme, folders }).catch((e) => { setError(td(String(e))); go("failed"); });
    }
  };

  const finish = async () => {
    if (stage === "ready" && launch) await api.launch(dir).catch(() => {});
    api.close();
  };

  const addFolder = async () => {
    const p = await api.pickFolder();
    if (!p) return;
    setFolders((f) => (f.includes(p) ? f : [...f, p]));
    setSuggestions((s) => (s && !s.some((x) => x.path === p) ? [...s, { path: p, name: p.split(/[\\/]/).pop() || p, songs: -1 }] : s));
  };

  const next = () => {
    const i = flow.indexOf(stage);
    if (stage === "options" || stage === "confirm") start();
    else if (stage === "ready" || stage === "removed") finish();
    else if (i >= 0 && i < flow.length - 1 && !busy) go(flow[i + 1]);
  };
  const prev = () => {
    const i = flow.indexOf(stage);
    if (stage === "failed") go(uninstalling ? "confirm" : "options", true);
    else if (i > 0 && !busy && stage !== "ready" && stage !== "removed") go(flow[i - 1], true);
  };

  // An update started with --update: straight away, without questions. It never opens Kanade by
  // itself: with --stay (Kanade's own "Update now") the finished page waits for a click; without it
  // (Seikatsu, which waits for this setup) it closes a moment after finishing.
  const quickStarted = useRef(false);
  const startRef = useRef(start);
  startRef.current = start;
  const finishRef = useRef(finish);
  finishRef.current = finish;
  useEffect(() => {
    if (!info?.quick || !dir || quickStarted.current) return;
    quickStarted.current = true;
    startRef.current();
  }, [info, dir]);
  useEffect(() => {
    if (!info?.quick || info.stay || stage !== "ready") return;
    const t = setTimeout(() => api.close(), 3200);
    return () => clearTimeout(t);
  }, [info, stage]);

  // Test runs (?auto=1) click through every step by themselves.
  const nextRef = useRef(next);
  nextRef.current = next;
  useEffect(() => {
    if (!info || !new URLSearchParams(location.search).has("auto")) return;
    if (stage === "music" && suggestions == null) return;
    const wait: Partial<Record<Stage, number>> = { welcome: 2600, music: 2600, options: 2200, confirm: 2200, ready: 5000, removed: 3000 };
    if (stage === "ready") setLaunch(false);
    const ms = wait[stage];
    if (ms == null) return;
    const t = setTimeout(() => nextRef.current(), ms);
    return () => clearTimeout(t);
  }, [info, stage, suggestions]);

  // Enter continues, Escape goes back; a held key acts once. Enter stops where the buttons
  // would (no room, nothing to install) and never confirms removing Kanade: that takes a click.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat) return;
      const el = e.target as HTMLElement;
      if (e.key === "Enter" && el.tagName !== "BUTTON" && el.getAttribute("role") !== "switch" && el.tagName !== "INPUT") {
        if (stage === "confirm" || (stage === "options" && !canInstall)) return;
        next();
      }
      if (e.key === "Escape") prev();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const tempo = busy ? 1.2 + Math.min(1.8, rate / 150e6) : stage === "ready" || stage === "removed" ? 0.55 : 0.8;

  let pane: React.ReactNode = null;
  if (!info) pane = null;
  else if (stage === "welcome") {
    pane = (
      <div className="pane" key="welcome">
        <h1 className="kd-inst-title">{updating ? say("Update Kanade") : say("Welcome to Kanade")}</h1>
        {updating ? (
          <p className="kd-inst-text">{say("Version {old} is installed. Setup will bring it to {new}; your songs, settings and progress stay as they are.", { old: info.existing!.version || "?", new: info.version })}</p>
        ) : (
          <p className="kd-inst-text">{say("Play, practise and listen to any MIDI file on a concert grand. First, choose how Kanade should look; you can change it any time in Settings.")}</p>
        )}
        {!updating && (
          <div className="themes" role="radiogroup" aria-label={say("Theme")}>
            {THEMES.map((t) => (
              <button key={t.id} type="button" role="radio" aria-checked={theme === t.id} className={"theme" + (theme === t.id ? " is-on" : "")} onClick={() => setTheme(t.id)}>
                <span className="kd-inst-swatch" data-theme={t.id}><i /><b /></span>
                <span className="theme-name">{t.name}</span>
              </button>
            ))}
          </div>
        )}
        <div className="actions">
          <K.Button variant="primary" iconRight="chevron-right" onClick={next} autoFocus>{say("Continue")}</K.Button>
        </div>
      </div>
    );
  } else if (stage === "music") {
    pane = (
      <div className="pane" key="music">
        <h1 className="kd-inst-title">{say("Where's your music?")}</h1>
        <p className="kd-inst-text">{say("Kanade keeps your library up to date as you add MIDI files. Pick folders now, or add them later in Settings.")}</p>
        <div className="folders">
          {suggestions == null ? (
            <div className="folders-searching"><span className="dot-pulse" /> {say("Looking for MIDI files…")}</div>
          ) : suggestions.length === 0 ? (
            <div className="folders-empty">{say("No MIDI files turned up in Documents, Music, Downloads or the desktop.")}</div>
          ) : (
            suggestions.map((s, i) => {
              const on = folders.includes(s.path);
              return (
                <button key={s.path} type="button" role="checkbox" aria-checked={on} aria-label={said(s.name, s.path, s.songs >= 0 && tn("{n} songs", s.songs, { one: "{n} song" }))} className={"folder" + (on ? " is-on" : "")} style={{ animationDelay: `${i * 60}ms` }}
                  onClick={() => setFolders((f) => (on ? f.filter((x) => x !== s.path) : [...f, s.path]))}>
                  <span className="folder-check">{on && <K.Icon name="check" size={14} strokeWidth={2.5} />}</span>
                  <span className="folder-text">
                    <span className="folder-name">{s.name}</span>
                    <span className="folder-path kd-mono">{s.path}</span>
                  </span>
                  {s.songs >= 0 && <span className="folder-count">{tn("{n} songs", s.songs, { one: "{n} song" })}</span>}
                </button>
              );
            })
          )}
        </div>
        <div className="actions">
          <K.Button variant="ghost" icon="folder" onClick={addFolder}>{say("Add a folder")}</K.Button>
          <span className="grow" />
          <K.Button variant="ghost" onClick={prev}>{say("Back")}</K.Button>
          <K.Button variant="primary" iconRight="chevron-right" onClick={next}>{say("Continue")}</K.Button>
        </div>
      </div>
    );
  } else if (stage === "options") {
    pane = (
      <div className="pane" key="options">
        <h1 className="kd-inst-title">{say("Final touches")}</h1>
        <div className="kd-inst-path">
          <K.Icon name="folder" size={18} />
          <span className="kd-mono" title={dir}>{dir}</span>
          <K.Button size="sm" onClick={async () => { const p = await api.pickFolder(dir); if (p) setDir(/kanade$/i.test(p) ? p : p.replace(/[\\/]$/, "") + "\\Kanade"); }}>{say("Change")}</K.Button>
        </div>
        <p className={"kd-inst-note" + (short ? " is-short" : "")}>
          {info.download > 0 && download === 0 ? say("{size} needed", { size: fmtBytes(need) }) : say("{size} needed, with both grand pianos", { size: fmtBytes(need) })}{free != null && <> · {say("{size} free", { size: fmtBytes(free) })}</>}
          {download > 0 && <><br />{say("The pianos ({size}) download from GitHub during the install.", { size: fmtBytes(download) })}</>}
          {short && <> {say("There isn't enough room on this drive.")}</>}
        </p>
        <div className="toggles">
          <K.Toggle label={say("Desktop shortcut")} checked={desktop} onChange={setDesktop} />
          <K.Toggle label={say("Start menu shortcut")} checked={startMenu} onChange={setStartMenu} />
          <K.Toggle label={say("Offer Kanade for MIDI files")} description={say("Adds Kanade to “Open with”. Your default app stays the same.")} checked={associate} onChange={setAssociate} />
        </div>
        <div className="actions">
          <span className="fine">{say("Installs for you only · no administrator needed")}{info.test && " · test run"}</span>
          <span className="grow" />
          <K.Button variant="ghost" onClick={prev}>{say("Back")}</K.Button>
          <K.Button variant="primary" icon="import" onClick={next} disabled={!canInstall}>{updating ? say("Update") : say("Install")}</K.Button>
        </div>
      </div>
    );
  } else if (stage === "installing" || stage === "removing") {
    const p = progress;
    const files = p?.phase === "files" || p?.phase === "download";
    pane = (
      <div className="pane" key="busy">
        <h1 className="kd-inst-title phase" key={phaseTitle(p, uninstalling, info.quick)}>{phaseTitle(p, uninstalling, info.quick)}</h1>
        <Percent shown={shown} />
        <Bar shown={shown} />
        <div className="kd-inst-file">
          <span className="kd-mono kd-muted">{p?.file || " "}</span>
          {files && !uninstalling && p && COMMA}{files && !uninstalling && p && <span className="kd-mono">{say("{done} of {total}", { done: fmtBytes(p.done), total: fmtBytes(p.total) })}</span>}
        </div>
        <p className="kd-inst-note">
          {!uninstalling && files && rate > 0 ? <>{p!.phase === "download" ? say("Downloading at {size}/s", { size: fmtBytes(rate) }) : say("{size}/s", { size: fmtBytes(rate) })} · {fmtEta((p!.total - p!.done) / rate)}</> : " "}
        </p>
      </div>
    );
  } else if (stage === "ready") {
    pane = (
      <div className="pane ready" key="ready">
        <span className="done-mark"><span className="ring" /><span className="ring r2" /><span className="kd-inst-done"><K.Icon name="check" size={30} strokeWidth={2.2} /></span></span>
        <h1 className="kd-inst-title"><Rise text={updating ? say("Up to date") : say("Ready to play")} delay={250} /></h1>
        <p className="kd-inst-text">{updating ? say("Kanade {version} is installed.", { version: info.version }) : say("Kanade is installed.")} {info.quick ? (info.stay ? say("Open it now, or close this window.") : say("This window closes in a moment.")) : say("That chord was its piano, so your sound works.")}</p>
        {!info.quick && <K.Toggle label={say("Open Kanade now")} checked={launch} onChange={setLaunch} />}
        <div className="actions">
          {info.quick && info.stay && <K.Button variant="ghost" size="lg" onClick={() => api.close()}>{say("Close")}</K.Button>}
          {(!info.quick || info.stay) && <K.Button variant="primary" size="lg" onClick={finish} autoFocus>{launch ? say("Open Kanade") : say("Finish")}</K.Button>}
        </div>
      </div>
    );
  } else if (stage === "confirm") {
    pane = (
      <div className="pane" key="confirm">
        <h1 className="kd-inst-title">{say("Uninstall Kanade?")}</h1>
        <p className="kd-inst-text"><Rich text="This removes Kanade and its pianos from {folder}. Your MIDI files are never touched." folder={<span className="kd-mono">{info.defaultDir}</span>} /></p>
        {info.hasUserData && (
          <K.Toggle label={say("Keep my settings and progress")} description={say("Favourites, practice progress and library folders stay, ready if you reinstall.")} checked={keepData} onChange={setKeepData} />
        )}
        <div className="actions">
          <span className="grow" />
          <K.Button variant="ghost" onClick={() => api.close()}>{say("Cancel")}</K.Button>
          <K.Button variant="royal" onClick={next}>{say("Uninstall")}</K.Button>
        </div>
      </div>
    );
  } else if (stage === "removed") {
    pane = (
      <div className="pane ready" key="removed">
        <h1 className="kd-inst-title"><Rise text={say("Until next time")} delay={150} /></h1>
        <p className="kd-inst-text">{keepData && info.hasUserData ? say("Kanade has been removed; your settings and progress are kept.") : say("Kanade has been removed.")} {left ?? say("Thank you for playing.")}</p>
        <div className="actions">
          <K.Button variant="primary" onClick={finish} autoFocus>{say("Close")}</K.Button>
        </div>
      </div>
    );
  } else if (stage === "failed") {
    pane = (
      <div className="pane" key="failed">
        <span className="fail-mark"><K.Icon name="warn" size={26} /></span>
        <h1 className="kd-inst-title">{say("That didn't work")}</h1>
        <p className="kd-inst-text">{error}</p>
        <div className="actions">
          <span className="grow" />
          <K.Button variant="ghost" onClick={prev}>{say("Back")}</K.Button>
          <K.Button variant="primary" onClick={start}>{say("Try again")}</K.Button>
        </div>
      </div>
    );
  }

  const title = useMemo(() => "Kanade", []);
  return (
    <div className={"setup" + (busy ? " is-busy" : "")}>
      <Art tempo={tempo} direction={uninstalling ? "rise" : "fall"} sweep={sweep} chord={chord} quiet={chord.length > 0} burst={burst} theme={theme}>
        <span className="mark" aria-hidden>奏</span>
        <div className="name"><Rise text={title} delay={180} /></div>
        <div className="tag">{say("Every note, beautifully played.")}</div>
        <div className="ver kd-mono">{info ? `${uninstalling ? say("Uninstall||noun") : say("Setup||the program")} · ${info.version}` : " "}</div>
      </Art>
      <main className="main">
        <div className="titlebar" data-tauri-drag-region>
          <button type="button" className="tb" aria-label={say("Minimise")} onClick={() => api.minimize()}><svg width="10" height="10" viewBox="0 0 10 10"><path d="M1 5h8" stroke="currentColor" strokeWidth="1.2" /></svg></button>
          <button type="button" className="tb tb-close" aria-label={say("Close")} disabled={busy} title={busy ? say("Setup is working; it'll be done soon") : undefined} onClick={() => api.close()}>
            <svg width="10" height="10" viewBox="0 0 10 10"><path d="M1 1l8 8M9 1l-8 8" stroke="currentColor" strokeWidth="1.2" /></svg>
          </button>
        </div>
        {info && <Steps names={stepNames} at={stepAt} />}
        <div className={"stage" + (back ? " is-back" : "")}>{pane}</div>
      </main>
    </div>
  );
}
