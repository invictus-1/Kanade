import { useCallback, useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { K } from "../ds";
import { engine, inTauri, type AudioInfo, type FolderSuggestion, type Library, type MidiDevices, type ProblemLog, type UpdateInfo, type UpdateProgress, type WindowPrefs } from "../engine";
import { store, stored, THEMES, type Intensity, type KeyEffect, type Settings } from "../store";
import { bridge, isPhone, phoneUpdates } from "../phone";
import type { PianoState } from "../App";
import { layout } from "../keys";
import { KeyNames } from "../KeyNames";
import { Confirm } from "./Library";
import { ACCIDENTALS, NAME_STYLES, type Accidentals, type NameStyle } from "../noteNames";

const PREVIEW_MAP = layout(48, 72);

export type Section = "library" | "sound" | "appearance" | "playback" | "updates" | "problems" | "about";
const SECTIONS: { id: Section; label: string; icon: "folder" | "headphones" | "palette" | "keys" | "import" | "warn" | "info" }[] = [
  { id: "library", label: isPhone ? "Songs" : "Library", icon: "folder" },
  { id: "sound", label: "Sound", icon: "headphones" },
  { id: "appearance", label: "Appearance", icon: "palette" },
  { id: "playback", label: "Playback", icon: "keys" },
  { id: "updates", label: "Updates", icon: "import" },
  { id: "problems", label: "Problems", icon: "warn" },
  { id: "about", label: "About", icon: "info" },
];

interface Props {
  active: boolean;
  section: Section;
  onSection: (s: Section) => void;
  settings: Settings;
  update: (p: Partial<Settings>) => void;
  piano: PianoState;
  audio: AudioInfo | null;
  library: Library | null;
  scanning: boolean;
  suggestions: FolderSuggestion[];
  midi: MidiDevices | null;
  onMidi: (preferred: string | null, enabled: boolean) => void;
  onRescan: () => void;
  onBack: () => void;
  /** The last look at GitHub, shared with the startup check. */
  updateInfo: UpdateInfo | null;
  onUpdateInfo: (u: UpdateInfo) => void;
}

export function SettingsScreen({ active, section, onSection, settings, update, piano, audio, library, scanning, suggestions, midi, onMidi, onRescan, onBack, updateInfo, onUpdateInfo }: Props) {
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.code === "Escape") return e.preventDefault(), onBack();
      if (e.target instanceof HTMLInputElement) return;
      const i = SECTIONS.findIndex((s) => s.id === section);
      if (e.code === "ArrowDown" && e.altKey) onSection(SECTIONS[(i + 1) % SECTIONS.length].id);
      if (e.code === "ArrowUp" && e.altKey) onSection(SECTIONS[(i - 1 + SECTIONS.length) % SECTIONS.length].id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, section, onSection, onBack]);

  return (
    <div className="settings">
      <header className="lib-top">
        <button className="back" onClick={onBack} aria-label="Back (Esc)">
          <K.Icon name="chevron-right" size={18} />
          <span>Back</span>
        </button>
        <h1 className="lib-heading">Settings</h1>
      </header>
      <div className="set-body">
        <nav className="set-nav" aria-label="Settings sections">
          {SECTIONS.map((s) => (
            <button key={s.id} className={"side-item" + (s.id === section ? " is-on" : "")} aria-current={s.id === section || undefined} onClick={() => onSection(s.id)}>
              <K.Icon name={s.icon} size={18} />
              <span>{s.label}</span>
              {s.id === "updates" && updateInfo?.newer ? <span className="upd-dot" role="img" aria-label="Update available" /> : null}
            </button>
          ))}
        </nav>
        <div className="set-content">
          <div className="set-page" key={section}>
            {section === "library" && isPhone ? <PhoneSongs library={library} onRescan={onRescan} /> : null}
            {section === "library" && !isPhone && <LibrarySection settings={settings} update={update} library={library} scanning={scanning} suggestions={suggestions} onRescan={onRescan} />}
            {section === "sound" && <SoundSection settings={settings} update={update} piano={piano} audio={audio} midi={midi} onMidi={onMidi} />}
            {section === "appearance" && <AppearanceSection settings={settings} update={update} />}
            {section === "playback" && <PlaybackSection settings={settings} update={update} />}
            {section === "updates" && <UpdatesSection settings={settings} update={update} updateInfo={updateInfo} onUpdateInfo={onUpdateInfo} />}
            {section === "problems" && <ProblemsSection />}
            {section === "about" && <AboutSection piano={piano} />}
          </div>
        </div>
      </div>
    </div>
  );
}

function Group({ title, intro, children }: { title: string; intro?: string; children: React.ReactNode }) {
  return (
    <section className="set-group">
      <h2 className="set-title">{title}</h2>
      {intro ? <p className="set-intro kd-muted">{intro}</p> : null}
      {children}
    </section>
  );
}

/** A phone has one folder, Kanade's own; songs are copied into it. */
function PhoneSongs({ library, onRescan }: { library: Library | null; onRescan: () => void }) {
  // "path: what was wrong with it". Kanade's names for its copies have no colon.
  const bad = library?.failed.map((f) => f.slice(0, f.indexOf(": "))) ?? [];
  return (
    <Group title="Songs" intro="Kanade plays .mid, .midi and .kar files. It keeps its own copies, so the originals stay where they are, and removing a song from Kanade doesn't touch them. Other apps can also open a song with Kanade, or share it here.">
      <div className="set-row-actions">
        <K.Button variant="primary" icon="plus" onClick={() => bridge!.addSongs()}>Add songs…</K.Button>
        <K.Button variant="secondary" icon="folder" onClick={() => bridge!.addFolder()}>Add a folder…</K.Button>
      </div>
      {library ? (
        <span className="kd-muted set-note">
          {library.songs.length.toLocaleString("en-US")} {library.songs.length === 1 ? "song" : "songs"}
        </span>
      ) : null}
      {bad.length ? (
        <span className="kd-muted set-note">
          {bad.length === 1 ? "One file couldn't be used" : `${bad.length} files couldn't be used`}: {bad.slice(0, 5).map((p) => p.split("/").pop()).join(", ")}{bad.length > 5 ? "…" : ""}{" "}
          <Confirm label={bad.length === 1 ? "Remove it" : "Remove them"} ask={bad.length === 1 ? "Remove Kanade's copy?" : `Remove Kanade's ${bad.length} copies?`} onYes={() => { bad.forEach((p) => bridge!.remove(p)); onRescan(); }} />
        </span>
      ) : null}
      <span className="kd-muted set-note">To remove a song, tap it in the library. Removing Kanade from the phone also removes its copies and your progress.</span>
    </Group>
  );
}

function LibrarySection({ settings, update, library, scanning, suggestions, onRescan }: Pick<Props, "settings" | "update" | "library" | "scanning" | "suggestions" | "onRescan">) {
  const add = (paths: string[]) => update({ folders: [...settings.folders, ...paths.filter((p) => !settings.folders.includes(p))] });
  const choose = async () => {
    if (!inTauri) return add(suggestions.map((s) => s.path));
    const picked = await open({ directory: true, multiple: true, title: "Choose folders with MIDI files" });
    const list = Array.isArray(picked) ? picked : picked ? [picked] : [];
    if (list.length) add(list);
  };
  const rootInfo = (p: string) => library?.roots.find((r) => r.path === p);
  const unused = suggestions.filter((s) => !settings.folders.includes(s.path));
  return (
    <>
      <Group title="MIDI folders" intro="Kanade reads every .mid, .midi and .kar file in these folders and their subfolders. New and changed files show up by themselves.">
        <div className="folder-list">
          {settings.folders.map((f) => {
            const r = rootInfo(f);
            return (
              <div key={f} className="folder-row">
                <K.Icon name={r?.missing ? "warn" : "folder"} size={20} />
                <div className="folder-row-text">
                  <span className="folder-row-name">{f.split(/[\\/]/).filter(Boolean).pop()}</span>
                  <span className="kd-mono kd-muted folder-row-path">{f}</span>
                </div>
                <span className={"folder-row-count" + (r?.missing ? " warn" : "")}>{r ? (r.missing ? "Not found" : `${r.songs} songs`) : "…"}</span>
                <K.IconButton icon="x" label={`Remove ${f}`} size="sm" onClick={() => update({ folders: settings.folders.filter((x) => x !== f) })} />
              </div>
            );
          })}
          {!settings.folders.length ? <div className="kd-muted folder-none">No folders yet.</div> : null}
        </div>
        <div className="set-row-actions">
          <K.Button variant="primary" icon="plus" onClick={choose}>Add folder…</K.Button>
          <K.Button variant="secondary" icon="loop" onClick={onRescan} disabled={scanning || !settings.folders.length}>{scanning ? "Reading…" : "Read again"}</K.Button>
          {library && settings.folders.length ? (
            <span className="kd-muted set-note">
              {library.songs.length.toLocaleString("en-US")} songs · read in {(library.milliseconds / 1000).toFixed(1)} s
              {library.failed.length ? ` · ${library.failed.length} couldn't be read` : ""}
            </span>
          ) : null}
        </div>
      </Group>
      {unused.length ? (
        <Group title="Found on this PC" intro="Folders that already hold MIDI files.">
          <div className="folder-list">
            {unused.map((s) => (
              <button key={s.path} className="folder-row is-suggest" onClick={() => add([s.path])}>
                <K.Icon name="folder" size={20} />
                <div className="folder-row-text">
                  <span className="folder-row-name">{s.name}</span>
                  <span className="kd-mono kd-muted folder-row-path">{s.path}</span>
                </div>
                <span className="folder-row-count">{s.songs} songs</span>
                <K.Icon name="plus" size={18} />
              </button>
            ))}
          </div>
        </Group>
      ) : null}
    </>
  );
}

function SoundSection({ settings, update, piano, audio, midi, onMidi }: Pick<Props, "settings" | "update" | "piano" | "audio" | "midi" | "onMidi">) {
  const inputs = midi?.inputs ?? [];
  return (
    <>
      <Group title="MIDI keyboard" intro={isPhone ? "Connect a digital piano or MIDI keyboard with a USB cable (most phones need a small USB-C adapter) and Kanade finds it by itself. Practice mode judges what you play on it." : "Plug in a digital piano or MIDI keyboard over USB and Kanade connects to it by itself, even after start-up. Practice mode judges what you play on it."}>
        <div className={"midi-status" + (midi?.connected ? " is-on" : "")}>
          <span className="midi-dot" />
          <div className="folder-row-text">
            <span className="folder-row-name">{midi?.connected ?? (midi?.enabled === false ? "MIDI input is off" : "No keyboard connected")}</span>
            <span className="kd-muted midi-sub">{midi?.connected ? "Connected · what you play sounds on the selected piano" : inputs.length ? `${inputs.length} MIDI ${inputs.length === 1 ? "device" : "devices"} found` : "Looking for devices every two seconds"}</span>
          </div>
        </div>
        <div className="set-inline">
          <K.SegmentedControl
            label="Which keyboard"
            value={midi?.enabled === false ? "off" : midi?.preferred ?? "any"}
            onChange={(v: string) => onMidi(v === "any" || v === "off" ? null : v, v !== "off")}
            options={[{ value: "any", label: "Automatic" }, ...inputs.map((n) => ({ value: n, label: n })), { value: "off", label: "Off" }]}
          />
        </div>
      </Group>
      <Group title="Piano" intro={isPhone ? "Sampled from a Yamaha C5 concert grand: the same recordings as on Windows, with half the loudness layers, so they fit a phone." : "Both are sampled from the same Yamaha C5 concert grand. Switching keeps your place in the song."}>
        <div className="piano-cards">
          {piano.instruments.map((i) => {
            const on = piano.selected === i.id;
            const state = piano.loading === i.id ? "Loading…" : piano.ready === i.id ? "In use" : i.available ? "" : "Not installed";
            return (
              <button key={i.id} className={"piano-card" + (on ? " is-on" : "")} disabled={!i.available} onClick={() => piano.load(i.id)} aria-pressed={on}>
                <span className="piano-card-head">
                  <span className="piano-card-name">{i.name}</span>
                  {state ? <span className={"piano-card-state" + (piano.loading === i.id ? " is-loading" : "")}>{state}</span> : null}
                </span>
                <span className="piano-card-detail kd-muted">{i.detail}</span>
                <span className="piano-card-credit kd-muted">{i.credit}</span>
              </button>
            );
          })}
        </div>
      </Group>
      <Group title="Output">
        <div className="set-slider">
          <K.Slider label="Volume" value={settings.volume} min={0} max={100} onChange={(v: number) => update({ volume: v })} format={(v: number) => (v <= 0 ? "Muted" : `${(((v - 80) / 80) * 40).toFixed(1)} dB`)} />
        </div>
        <dl className="stats set-stats">
          <div className="wide"><dt>Device</dt><dd>{audio?.available ? audio.device : "Unavailable"}</dd></div>
          <div><dt>Sample rate</dt><dd className="kd-mono">{audio?.available ? `${(audio.sampleRate / 1000).toFixed(1)} kHz` : "–"}</dd></div>
          <div><dt>Limiter</dt><dd>On, −0.3 dBFS</dd></div>
        </dl>
        <p className="kd-muted set-note">{isPhone ? "The phone decides where the sound goes. Bluetooth headphones play it a moment late: use the speaker or a cable when you play along." : "Kanade plays through Windows' default output device. Device choice and exclusive mode are on the way."}</p>
      </Group>
    </>
  );
}

const EFFECTS: { value: KeyEffect; label: string }[] = [{ value: "bloom", label: "Bloom" }, { value: "ripple", label: "Ripple" }, { value: "rise", label: "Rise" }];
const INTENSITIES: { value: Intensity; label: string }[] = [{ value: "subtle", label: "Subtle" }, { value: "normal", label: "Normal" }, { value: "vivid", label: "Vivid" }];

function AppearanceSection({ settings, update }: Pick<Props, "settings" | "update">) {
  // A little phrase on the preview keyboard so effect changes can be seen.
  const [pressed, setPressed] = useState<Record<number, "left" | "right">>({});
  const timer = useRef<number[]>([]);
  const demo = () => {
    timer.current.forEach(clearTimeout);
    const phrase: [number, "left" | "right", number, number][] = [[48, "left", 0, 900], [55, "left", 120, 780], [64, "right", 240, 300], [67, "right", 420, 300], [72, "right", 600, 520], [76, "right", 760, 480]];
    setPressed({});
    timer.current = phrase.flatMap(([k, h, at, len]) => [
      window.setTimeout(() => setPressed((p) => ({ ...p, [k]: h })), at),
      window.setTimeout(() => setPressed((p) => { const n = { ...p }; delete n[k]; return n; }), at + len),
    ]);
  };
  useEffect(() => {
    const t = window.setTimeout(demo, 350);
    return () => { clearTimeout(t); timer.current.forEach(clearTimeout); };
  }, [settings.effect, settings.intensity, settings.effects]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      <Group title="Theme">
        <div className="theme-grid">
          {THEMES.map((t) => (
            <K.ThemeCard key={t.id} theme={t.id} name={t.name} description={t.description} selected={settings.theme === t.id} onClick={() => update({ theme: t.id })} />
          ))}
        </div>
      </Group>
      <Group title="Key effects" intro="What happens when a key goes down.">
        <div className="set-toggles">
          <K.Toggle label="Key effects" description="Light up keys as they are played" checked={settings.effects} onChange={(v: boolean) => update({ effects: v })} />
        </div>
        <div className={"set-inline" + (settings.effects ? "" : " is-off")}>
          <K.SegmentedControl label="Effect" value={settings.effect} onChange={(v: string) => update({ effect: v as KeyEffect })} options={EFFECTS} />
          <K.SegmentedControl label="Intensity" value={settings.intensity} onChange={(v: string) => update({ intensity: v as Intensity })} options={INTENSITIES} />
          <K.Button variant="ghost" size="sm" icon="play" onClick={demo}>Preview</K.Button>
        </div>
        <div className="set-preview">
          <K.Keyboard low={48} high={83} pressed={pressed} height={96} effect={settings.effects ? settings.effect : "off"} intensity={settings.intensity} labels="c" label="Effect preview" />
        </div>
      </Group>
      <Group title="Notes">
        <div className="set-toggles">
          <K.Toggle label="Note names" description="Name each falling note (C4, F♯3…) and every key" checked={settings.labels} onChange={(v: boolean) => update({ labels: v })} />
        </div>
        <div className={"set-slider" + (settings.labels ? "" : " is-off")}>
          <K.Slider label="Note name size" value={settings.noteSize} min={70} max={200} step={10} onChange={(v: number) => update({ noteSize: v })} format={(v: number) => (v === 100 ? "Standard" : `${v}%`)} />
        </div>
        <div className={"set-inline" + (settings.labels ? "" : " is-off")}>
          <K.SegmentedControl label="Names" value={settings.nameStyle} onChange={(v: string) => update({ nameStyle: v as NameStyle })} options={NAME_STYLES} />
          <K.SegmentedControl label="Black keys" value={settings.accidentals} onChange={(v: string) => update({ accidentals: v as Accidentals })} options={ACCIDENTALS} />
        </div>
        <div className="set-preview note-size-preview" aria-hidden>
          <div className="keys-preview">
            <K.Keyboard low={48} high={72} pressed={{ 60: "right", 55: "left" }} height={110} effect="off" labels={settings.labels ? "none" : "c"} label="Note name preview" />
            {settings.labels ? (
              <KeyNames map={PREVIEW_MAP} from={48} to={72} height={110} scale={settings.noteSize / 100} names={{ style: settings.nameStyle, accidentals: settings.accidentals }} pressed={{ 60: "right", 55: "left" }} />
            ) : null}
          </div>
        </div>
        <span className="kd-muted set-note">Also in the player: the <b>Aa</b> button beside the keyboard switch.</span>
      </Group>
      {isPhone ? null : <WindowGroup />}
    </>
  );
}

/** Full screen, and whether Kanade reopens the way it was left (kept by the app's Rust side,
 *  which puts the window back before it's shown). */
function WindowGroup() {
  const [prefs, setPrefs] = useState<WindowPrefs | null>(null);
  useEffect(() => {
    const read = () => engine.windowPrefs().then(setPrefs).catch(() => {});
    read();
    // F11 or leaving full screen another way changes the window's size. Dragging the window's
    // edge fires many resizes: ask once it settles.
    let t = 0;
    const later = () => {
      clearTimeout(t);
      t = window.setTimeout(read, 200);
    };
    window.addEventListener("resize", later);
    return () => {
      clearTimeout(t);
      window.removeEventListener("resize", later);
    };
  }, []);
  const toggleFullscreen = async () => {
    const on = await engine.setFullscreen().catch(() => prefs?.fullscreen ?? false);
    setPrefs((p) => (p ? { ...p, fullscreen: on } : p));
  };
  return (
    <Group title="Window">
      <div className="set-toggles">
        <K.Toggle label="Remember the window" description="Kanade opens the way you left it: full screen, maximised, or the same size and place." checked={prefs?.remember ?? true}
          onChange={(v: boolean) => { setPrefs((p) => (p ? { ...p, remember: v } : p)); engine.setRememberWindow(v).catch(() => {}); }} />
      </div>
      <div className="set-row-actions">
        <K.Button variant="secondary" size="sm" onClick={toggleFullscreen}>{prefs?.fullscreen ? "Leave full screen" : "Full screen"}</K.Button>
        <span className="kd-muted set-note">Or press <kbd>F11</kbd> on any screen.</span>
      </div>
    </Group>
  );
}

function PlaybackSection({ settings, update }: Pick<Props, "settings" | "update">) {
  return (
    <>
      <Group title="Falling notes">
        <div className="set-slider">
          <K.Slider label="Note speed" value={Math.round((6.4 - settings.window) * 10)} min={4} max={52} onChange={(v: number) => update({ window: Math.round((6.4 - v / 10) * 10) / 10 })} format={() => `${settings.window.toFixed(1)} s on screen at 100 %`} />
        </div>
        <div className="set-slider">
          <K.Slider label="Lead-in" value={settings.leadIn * 2} min={0} max={10} onChange={(v: number) => update({ leadIn: v / 2 })} format={(v: number) => (v ? `${(v / 2).toFixed(1)} s before the first note` : "None")} />
        </div>
        <div className="set-toggles">
          <K.Toggle label="Silent count-in" description="At 50% tempo or slower, count down the last three seconds before the first note. A shorter lead-in gives a shorter count." checked={settings.silentCount} onChange={(v: boolean) => update({ silentCount: v })} />
        </div>
      </Group>
      <Group title="Practice" intro="Pick the hands you play with the Listen / Left / Right / Both switch in the player. The song plays the other hand and scores yours.">
        <div className="set-toggles">
          <K.Toggle label="Wait for me" description="The song stops at each chord until you play it. Off: it keeps going and counts misses." checked={settings.wait} onChange={(v: boolean) => update({ wait: v })} />
        </div>
      </Group>
      <Group title="Keyboard">
        <div className="set-toggles">
          <K.Toggle label="Always show all 88 keys" description="Otherwise the keyboard fits the song's range, so keys are bigger" checked={settings.fullKeyboard} onChange={(v: boolean) => update({ fullKeyboard: v })} />
        </div>
      </Group>
      {isPhone ? null : <Group title="Shortcuts">
        <dl className="shortcuts">
          {[
            ["Space", "Play or pause"], ["← →", "Back or forward 5 seconds"], ["Home", "Back to the start"], ["[ ]", "Slower or faster"],
            ["Shift H", "Jump to the hardest passage"], ["Shift L", "Set loop A, then B, then clear"], ["Shift W", "Wait for me on or off"],
            ["Shift 0–3", "Listen, left hand, right hand, both"], ["A – K", "Play the piano (W, E, T, Y, U for sharps)"], ["Z X", "Octave down or up"],
            ["/", "Search the library"], ["F11", "Full screen on or off"], ["Enter", "Play the selected song"], ["Esc", "Back"],
          ].map(([k, v]) => <div key={k}><dt><kbd>{k}</kbd></dt><dd>{v}</dd></div>)}
        </dl>
      </Group>}
    </>
  );
}

const MB = (n: number) => (n / 1e6).toFixed(n < 10e6 ? 1 : 0);

function ago(ms: number) {
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
}

/** `**bold**` and `code` inside a line of release notes. */
function inline(text: string) {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/).map((part, i) =>
    part.startsWith("**") && part.endsWith("**") ? <b key={i}>{part.slice(2, -2)}</b> : part.startsWith("`") && part.endsWith("`") ? <code key={i}>{part.slice(1, -1)}</code> : part,
  );
}

/** The release notes: paragraphs and bullet lists. The download instructions written
 *  for the GitHub page are left out; here the button does that. */
function ReleaseNotes({ text }: { text: string }) {
  const blocks = text.replace(/\r\n/g, "\n").split(/\n{2,}/).map((b) => b.trim()).filter((b) => b && !/^\*\*Download|isn't signed yet/.test(b));
  return (
    <div className="upd-notes">
      {blocks.map((b, i) => {
        const lines = b.split("\n");
        if (lines.every((l) => /^[-*] /.test(l))) return <ul key={i}>{lines.map((l, j) => <li key={j}>{inline(l.slice(2))}</li>)}</ul>;
        return <p key={i}>{inline(b.replace(/^#+\s*/, "").replace(/\n/g, " "))}</p>;
      })}
    </div>
  );
}

function UpdatesSection({ settings, update, updateInfo, onUpdateInfo }: Pick<Props, "settings" | "update" | "updateInfo" | "onUpdateInfo">) {
  const [phase, setPhase] = useState<"idle" | "checking" | "downloading" | "starting">("idle");
  const [error, setError] = useState<string | null>(null);
  const [got, setGot] = useState<UpdateProgress | null>(null);
  const [checkedAt, setCheckedAt] = useState(() => stored<number>("updateCheckedAt", 0));
  const check = useCallback(async () => {
    setPhase("checking");
    setError(null);
    try {
      onUpdateInfo(await engine.checkUpdate());
      const now = Date.now();
      store("updateCheckedAt", now);
      setCheckedAt(now);
    } catch (e) {
      setError(String(e));
    }
    setPhase("idle");
  }, [onUpdateInfo]);
  // Look as the page opens, unless Kanade looked in the last few minutes.
  useEffect(() => {
    if (!updateInfo || Date.now() - checkedAt > 5 * 60e3) void check();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => engine.on<UpdateProgress>("update-progress", setGot), []);
  // On a phone Android may still say no once it has the update.
  useEffect(() => (isPhone ? phoneUpdates.onRefused((why) => { setError(why); setPhase("idle"); }) : undefined), []);
  // Seen here, so the reminder pop-up can wait for its next turn.
  useEffect(() => {
    if (updateInfo?.newer) store("updateNoticeAt", Date.now());
  }, [updateInfo]);

  const install = async () => {
    setError(null);
    setGot(null);
    setPhase("downloading");
    try {
      await engine.installUpdate();
      setPhase("starting");
    } catch (e) {
      setError(String(e));
      setPhase("idle");
    }
  };

  const u = updateInfo;
  const busy = phase !== "idle";
  const status = phase === "checking" ? "Looking on GitHub…" : !u ? (error ? "Couldn't check just now." : " ") : u.newer ? `Version ${u.latest} is available.` : "You have the latest version.";
  const pct = got && got.total ? got.done / got.total : 0;
  return (
    <>
      <Group title="Updates" intro={isPhone ? "New versions of Kanade are published on GitHub. Updating keeps your songs, settings and progress. Android asks before it installs anything." : "New versions of Kanade are published on GitHub. Updating downloads the small installer, which keeps your pianos, songs, settings and progress. When it's done, choose Open Kanade."}>
        <div className="upd-status">
          <div className="upd-current">
            <div className="upd-version">Kanade {u?.current ?? __APP_VERSION__}</div>
            <div className="kd-muted" aria-live="polite">{status}{checkedAt && phase !== "checking" ? <span className="kd-faint"> · checked {ago(checkedAt)}</span> : null}</div>
          </div>
          <K.Button variant="secondary" size="sm" onClick={check} disabled={busy}>{phase === "checking" ? "Checking…" : "Check for updates"}</K.Button>
        </div>
        {error ? <p className="upd-error" role="alert">{error}</p> : null}
      </Group>
      {u?.newer ? (
        <Group title={`What's new in ${u.latest}`} intro={`${u.published ? `Released ${new Date(u.published).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" })} · ` : ""}${MB(u.size)} MB to download`}>
          <ReleaseNotes text={u.notes} />
          {phase === "downloading" || phase === "starting" ? (
            <div className="upd-progress">
              <div className="upd-bar" role="progressbar" aria-valuenow={Math.round(pct * 100)} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${(phase === "starting" ? 1 : pct) * 100}%` }} /></div>
              <div className="kd-muted">
                {phase === "starting" ? (isPhone ? "Android takes it from here. Kanade closes while it's installed." : "Kanade closes now. When the update is done, choose Open Kanade.") : got ? `Downloading ${MB(got.done)} of ${MB(got.total)} MB…` : "Connecting to GitHub…"}
              </div>
            </div>
          ) : (
            <div className="set-row-actions">
              <K.Button variant="primary" icon="import" onClick={install} disabled={busy}>Update to {u.latest}</K.Button>
              <K.Button variant="ghost" size="sm" onClick={() => engine.openReleasePage(u.page).catch((e) => setError(String(e)))}>View on GitHub</K.Button>
            </div>
          )}
        </Group>
      ) : null}
      <Group title="Automatic check">
        <div className="set-toggles">
          <K.Toggle label="Check for updates automatically" description="About twice a day. Kanade only lets you know; nothing is installed until you choose to update." checked={settings.checkUpdates} onChange={(v: boolean) => update({ checkUpdates: v })} />
        </div>
      </Group>
    </>
  );
}

/** "2026-12-12 16:40" the way this PC writes it. A phone's list is kept in UTC. */
function told(when: string) {
  const [y, m, d, h, min] = when.split(/\D/).map(Number);
  return (isPhone ? new Date(Date.UTC(y, m - 1, d, h, min)) : new Date(y, m - 1, d, h, min)).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

/** What went wrong lately (src-tauri/src/problems.rs), and the whole report before it's copied. */
function ProblemsSection() {
  const [log, setLog] = useState<ProblemLog | null>(null);
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  /** The file couldn't be emptied or switched off, so it would be wrong to act as if it was. */
  const [stuck, setStuck] = useState(false);
  const read = useCallback(() => engine.problemLog().then(setLog).catch(() => {}), []);
  useEffect(() => void read(), [read]);
  const copy = async () => {
    // What is on the screen, not what may have been added since.
    setCopied(await navigator.clipboard.writeText(log!.report).then(() => "yes" as const, () => "no" as const));
  };
  const change = async (done: Promise<boolean>) => {
    setStuck(!(await done.catch(() => false)));
    setCopied(null);
    await read();
  };
  if (!log) return null;
  return (
    <>
      <Group title="Problems" intro={"When something goes wrong, Kanade writes down what, where and when, so it's easier to fix. It never writes down names of songs, files or folders, or anything you typed. The list stays on this " + (isPhone ? "phone" : "PC") + ", and Kanade removes entries older than 30 days."}>
        {log.list.length ? (
          <ul className="problems">
            {log.list.map((p, i) => (
              <li key={i} className="problem">
                <div className="problem-head"><span className="problem-place">{p.place}</span><span className="kd-muted set-note">{told(p.when)}{p.times > 1 ? ` · ${p.times.toLocaleString("en-US")} times` : ""}</span></div>
                <p>{p.what}</p>
                <p className="kd-muted">{p.fix}</p>
                <span className="kd-mono kd-muted problem-code">code {p.code}{p.detail ? ` · ${p.detail}` : ""} · {p.spot} · Kanade {p.version}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="kd-muted folder-none">{log.on ? "The list is empty." : "Recording is off."}</p>
        )}
      </Group>
      {log.list.length ? (
        <Group title="Report" intro="This is all that gets copied. Kanade never sends it: paste it wherever you ask for help.">
          <pre className="problem-report" tabIndex={0} aria-label="The report">{log.report}</pre>
          <div className="set-row-actions">
            <K.Button variant="primary" onClick={copy}>Copy report</K.Button>
            <K.Button variant="secondary" onClick={() => change(engine.clearProblems())}>Delete all</K.Button>
            <span className="kd-muted set-note" aria-live="polite">{copied === "yes" ? "Copied." : copied === "no" ? "Couldn't copy it. Select the text above instead." : ""}</span>
          </div>
        </Group>
      ) : null}
      <Group title="Recording">
        <div className="set-toggles">
          <K.Toggle label="Keep a list of problems" description="Turning it off also deletes the list." checked={log.on} onChange={(v: boolean) => change(engine.recordProblems(v))} />
        </div>
        {stuck ? <p className="upd-error" role="alert">That didn't work, so nothing has changed. {isPhone ? "" : "Another program may be using the file with the list. "}Wait a moment and try again.</p> : null}
      </Group>
    </>
  );
}

/** The phone has no folder to look them up in. */
function Licences() {
  const [text, setText] = useState<string | null>(null);
  return text == null
    ? <div className="set-row-actions"><K.Button variant="secondary" size="sm" onClick={() => setText(bridge!.licences())}>Show the licences</K.Button></div>
    : <pre className="problem-report" tabIndex={0} aria-label="Licences">{text}</pre>;
}

function AboutSection({ piano }: { piano: PianoState }) {
  return (
    <>
      <div className="about-brand">
        <span className="home-mark" aria-hidden>奏</span>
        <div>
          <div className="about-name">Kanade</div>
          <div className="kd-muted kd-mono">Version {__APP_VERSION__}</div>
        </div>
      </div>
      <Group title="Credits" intro="Kanade stands on generous open work.">
        <ul className="credits">
          {piano.instruments.map((i) => <li key={i.id}><b>{i.name}</b><span className="kd-muted">{i.credit}</span></li>)}
          <li><b>sfizz</b><span className="kd-muted">SFZ sampler by the SFZTools team · BSD 2-Clause</span></li>
          <li><b>Tauri, React, cpal, midly</b><span className="kd-muted">MIT / Apache 2.0</span></li>
        </ul>
      </Group>
      <Group title="Licence" intro={`© 2026 invictus-1. Kanade is free software under the GPLv3 with additional terms, and comes without any warranty. ${isPhone ? "The full texts are below." : "The full texts are in the licences folder where Kanade is installed."} If you paid someone for Kanade, the money didn't go to the people who made it.`}>{isPhone ? <Licences /> : null}</Group>
      <Group title="Difficulty levels" intro="Worked out from the notes: speed per hand, chord stretch, leaps, chord thickness, hand independence, accidentals and length. Files without separate hand parts are split at middle C, so treat those ratings as rough.">
        <dl className="shortcuts">
          {["Beginner", "Easy", "Intermediate", "Advanced", "Virtuoso"].map((l, i) => (
            <div key={l}><dt><span className={`lvl lvl-${i + 1}`}>{l}</span></dt><dd>{["Under 2.5", "2.5 – 3.7", "3.7 – 5.1", "5.1 – 6.6", "6.6 and up"][i]} out of 10</dd></div>
          ))}
        </dl>
      </Group>
    </>
  );
}
