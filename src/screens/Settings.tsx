import { useCallback, useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { K } from "../ds";
import { engine, inTauri, type AudioInfo, type FolderSuggestion, type Library, type MidiDevices, type ProblemLog, type UpdateInfo, type UpdateProgress, type WindowPrefs } from "../engine";
import { LEVELS, store, stored, THEMES, type Intensity, type KeyEffect, type Settings } from "../store";
import { bridge, isPhone, phoneUpdates } from "../phone";
import type { PianoState } from "../App";
import { speak } from "../speak";
import { layout } from "../keys";
import { KeyNames } from "../KeyNames";
import { Confirm } from "./Library";
import { ACCIDENTALS, NAME_STYLES, type Accidentals, type NameStyle } from "../noteNames";
import { date, decimal, LANGUAGES, percent, systemLang, t, td, tn } from "../words";
import { Rich } from "../rich";

const PREVIEW_MAP = layout(48, 72);

export type Section = "library" | "sound" | "appearance" | "playback" | "updates" | "problems" | "about";
const SECTIONS: { id: Section; label: string; icon: "folder" | "headphones" | "palette" | "keys" | "import" | "warn" | "info" }[] = [
  { id: "library", label: isPhone ? t("Songs") : t("Library"), icon: "folder" },
  { id: "sound", label: t("Sound||settings page"), icon: "headphones" },
  { id: "appearance", label: t("Appearance"), icon: "palette" },
  { id: "playback", label: t("Playback||settings page"), icon: "keys" },
  { id: "updates", label: t("Updates"), icon: "import" },
  { id: "problems", label: t("Problems"), icon: "warn" },
  { id: "about", label: t("About||settings page"), icon: "info" },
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
        <button className="back" onClick={onBack} aria-label={t("Back (Esc)")}>
          <K.Icon name="chevron-right" size={18} />
          <span>{t("Back")}</span>
        </button>
        <h1 className="lib-heading" tabIndex={-1}>{t("Settings")}</h1>
      </header>
      <div className="set-body">
        <nav className="set-nav" aria-label={t("Settings sections")}>
          {SECTIONS.map((s) => (
            <button key={s.id} className={"side-item" + (s.id === section ? " is-on" : "")} aria-current={s.id === section || undefined} onClick={() => onSection(s.id)}>
              <K.Icon name={s.icon} size={18} />
              <span>{s.label}</span>
              {s.id === "updates" && updateInfo?.newer ? <span className="upd-dot" role="img" aria-label={t("Update available")} /> : null}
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
    <Group title={t("Songs")} intro={t("Kanade plays .mid, .midi and .kar files. It keeps its own copies, so the originals stay where they are, and removing a song from Kanade doesn't touch them. Other apps can also open a song with Kanade, or share it here.")}>
      <div className="set-row-actions">
        <K.Button variant="primary" icon="plus" onClick={() => bridge!.addSongs()}>{t("Add songs…")}</K.Button>
        <K.Button variant="secondary" icon="folder" onClick={() => bridge!.addFolder()}>{t("Add a folder…")}</K.Button>
      </div>
      {library ? (
        <span className="kd-muted set-note">
          {tn("{n} songs", library.songs.length, { one: "{n} song" })}
        </span>
      ) : null}
      {bad.length ? (
        <span className="kd-muted set-note">
          {tn("{n} files couldn't be used: {names}", bad.length, { one: "One file couldn't be used: {names}", names: bad.slice(0, 5).map((p) => p.split("/").pop()).join(", ") + (bad.length > 5 ? "…" : "") })}{" "}
          <Confirm label={tn("Remove them", bad.length, { one: "Remove it" })} ask={tn("Remove Kanade's {n} copies?", bad.length, { one: "Remove Kanade's copy?" })} onYes={() => { bad.forEach((p) => bridge!.remove(p)); onRescan(); }} />
        </span>
      ) : null}
      <span className="kd-muted set-note">{t("To remove a song, tap it in the library. Removing Kanade from the phone also removes its copies and your progress.")}</span>
    </Group>
  );
}

function LibrarySection({ settings, update, library, scanning, suggestions, onRescan }: Pick<Props, "settings" | "update" | "library" | "scanning" | "suggestions" | "onRescan">) {
  const add = (paths: string[]) => update({ folders: [...settings.folders, ...paths.filter((p) => !settings.folders.includes(p))] });
  const choose = async () => {
    if (!inTauri) return add(suggestions.map((s) => s.path));
    const picked = await open({ directory: true, multiple: true, title: t("Choose folders with MIDI files") });
    const list = Array.isArray(picked) ? picked : picked ? [picked] : [];
    if (list.length) add(list);
  };
  const rootInfo = (p: string) => library?.roots.find((r) => r.path === p);
  const unused = suggestions.filter((s) => !settings.folders.includes(s.path));
  return (
    <>
      <Group title={t("MIDI folders")} intro={t("Kanade reads every .mid, .midi and .kar file in these folders and their subfolders. New and changed files show up by themselves.")}>
        <div className="folder-list">
          {settings.folders.map((f) => {
            const r = rootInfo(f);
            return (
              <div key={f} className="folder-row">
                <K.Icon name={r?.missing ? "warn" : "folder"} size={20} />
                <div className="folder-row-text">
                  <span className="folder-row-name">{f.split(/[\\/]/).filter(Boolean).pop()}</span><i className="apart"> </i>
                  <span className="kd-mono kd-muted folder-row-path">{f}</span>
                </div>
                <i className="apart"> </i><span className={"folder-row-count" + (r?.missing ? " warn" : "")}>{r ? (r.missing ? t("Not found") : tn("{n} songs", r.songs, { one: "{n} song" })) : "…"}</span>
                <K.IconButton icon="x" label={t("Remove {folder}", { folder: f })} size="sm" onClick={() => update({ folders: settings.folders.filter((x) => x !== f) })} />
              </div>
            );
          })}
          {!settings.folders.length ? <div className="kd-muted folder-none">{t("No folders yet.")}</div> : null}
        </div>
        <div className="set-row-actions">
          <K.Button variant="primary" icon="plus" onClick={choose}>{t("Add folder…")}</K.Button>
          <K.Button variant="secondary" icon="loop" onClick={onRescan} disabled={scanning || !settings.folders.length}>{scanning ? t("Reading…") : t("Read again")}</K.Button>
          {library && settings.folders.length ? (
            <span className="kd-muted set-note">
              {tn("{n} songs", library.songs.length, { one: "{n} song" })} · {t("read in {seconds} s", { seconds: decimal(library.milliseconds / 1000) })}
              {library.failed.length ? ` · ${tn("{n} couldn't be read", library.failed.length, { one: "{n} couldn't be read" })}` : ""}
            </span>
          ) : null}
        </div>
      </Group>
      {unused.length ? (
        <Group title={t("Found on this PC")} intro={t("Folders that already hold MIDI files.")}>
          <div className="folder-list">
            {unused.map((s) => (
              <button key={s.path} className="folder-row is-suggest" onClick={() => add([s.path])}>
                <K.Icon name="folder" size={20} />
                <div className="folder-row-text">
                  <span className="folder-row-name">{s.name}</span><i className="apart"> </i>
                  <span className="kd-mono kd-muted folder-row-path">{s.path}</span>
                </div>
                <i className="apart"> </i><span className="folder-row-count">{tn("{n} songs", s.songs, { one: "{n} song" })}</span>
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
      <Group title={t("MIDI keyboard")} intro={isPhone ? t("Connect a digital piano or MIDI keyboard with a USB cable (most phones need a small USB-C adapter) and Kanade finds it by itself. Practice mode judges what you play on it.") : t("Plug in a digital piano or MIDI keyboard over USB and Kanade connects to it by itself, even after start-up. Practice mode judges what you play on it.")}>
        <div className={"midi-status" + (midi?.connected ? " is-on" : "")}>
          <span className="midi-dot" />
          <div className="folder-row-text">
            <span className="folder-row-name">{midi?.connected ?? (midi?.enabled === false ? t("MIDI input is off") : t("No keyboard connected"))}</span><i className="apart"> </i>
            <span className="kd-muted midi-sub">{midi?.connected ? t("Connected · what you play sounds on the selected piano") : inputs.length ? tn("{n} MIDI devices found", inputs.length, { one: "{n} MIDI device found" }) : t("Looking for devices every two seconds")}</span>
          </div>
        </div>
        <div className="set-inline">
          <K.SegmentedControl
            label={t("Which keyboard")}
            value={midi?.enabled === false ? "off" : midi?.preferred ?? "any"}
            onChange={(v: string) => onMidi(v === "any" || v === "off" ? null : v, v !== "off")}
            options={[{ value: "any", label: t("Automatic") }, ...inputs.map((n) => ({ value: n, label: n })), { value: "off", label: t("Off||no MIDI keyboard") }]}
          />
        </div>
      </Group>
      <Group title={t("Piano")} intro={isPhone ? t("Sampled from a Yamaha C5 concert grand: the same recordings as on Windows, with half the loudness layers, so they fit a phone.") : t("Both are sampled from the same Yamaha C5 concert grand. Switching keeps your place in the song.")}>
        <div className="piano-cards">
          {piano.instruments.map((i) => {
            const on = piano.selected === i.id;
            const state = piano.loading === i.id ? t("Loading…") : piano.ready === i.id ? t("In use") : i.available ? "" : t("Not installed");
            return (
              <button key={i.id} className={"piano-card" + (on ? " is-on" : "")} disabled={!i.available} onClick={() => piano.load(i.id)} aria-pressed={on}>
                <span className="piano-card-head">
                  <span className="piano-card-name">{i.name}</span><i className="apart"> </i>
                  {state ? <span className={"piano-card-state" + (piano.loading === i.id ? " is-loading" : "")}>{state}</span> : null}
                </span><i className="apart"> </i>
                <span className="piano-card-detail kd-muted">{td(i.detail)}</span><i className="apart"> </i>
                <span className="piano-card-credit kd-muted">{i.credit}</span>
              </button>
            );
          })}
        </div>
      </Group>
      <Group title={t("Output||of the sound")}>
        <div className="set-slider">
          <K.Slider label={t("Volume")} value={settings.volume} min={0} max={100} onChange={(v: number) => update({ volume: v })} format={(v: number) => (v <= 0 ? t("Muted") : t("{n} dB", { n: decimal(((v - 80) / 80) * 40) }))} />
        </div>
        <dl className="stats set-stats">
          {/* A phone only calls it "Default Device", in English whatever the language; the note below says it better. */}
          {isPhone && audio?.available ? null : <div className="wide"><dt>{t("Device")}</dt><dd>{audio?.available ? audio.device : t("Unavailable")}</dd></div>}
          <div><dt>{t("Sample rate")}</dt><dd className="kd-mono">{audio?.available ? t("{n} kHz", { n: decimal(audio.sampleRate / 1000) }) : "–"}</dd></div>
          <div><dt>{t("Limiter")}</dt><dd>{t("On, {level} dBFS", { level: "−" + decimal(0.3) })}</dd></div>
        </dl>
        <p className="kd-muted set-note">{isPhone ? t("The phone decides where the sound goes. Bluetooth headphones play it a moment late: use the speaker or a cable when you play along.") : t("Kanade plays through Windows' default output device. Device choice and exclusive mode are on the way.")}</p>
      </Group>
    </>
  );
}

const EFFECTS: { value: KeyEffect; label: string }[] = [{ value: "bloom", label: t("Bloom") }, { value: "ripple", label: t("Ripple") }, { value: "rise", label: t("Rise||light over a key") }];
const INTENSITIES: { value: Intensity; label: string }[] = [{ value: "subtle", label: t("Subtle") }, { value: "normal", label: t("Normal||strength") }, { value: "vivid", label: t("Vivid") }];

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
      <LanguageGroup settings={settings} />
      <Group title={t("Theme")}>
        <div className="theme-grid">
          {THEMES.map((t) => (
            <K.ThemeCard key={t.id} theme={t.id} name={t.name} description={t.description} selected={settings.theme === t.id} onClick={() => update({ theme: t.id })} />
          ))}
        </div>
      </Group>
      <Group title={t("Key effects")} intro={t("What happens when a key goes down.")}>
        <div className="set-toggles">
          <K.Toggle label={t("Key effects")} description={t("Light up keys as they are played")} checked={settings.effects} onChange={(v: boolean) => update({ effects: v })} />
        </div>
        <div className={"set-inline" + (settings.effects ? "" : " is-off")}>
          <K.SegmentedControl label={t("Effect")} value={settings.effect} onChange={(v: string) => update({ effect: v as KeyEffect })} options={EFFECTS} />
          <K.SegmentedControl label={t("Intensity")} value={settings.intensity} onChange={(v: string) => update({ intensity: v as Intensity })} options={INTENSITIES} />
          <K.Button variant="ghost" size="sm" icon="play" onClick={demo}>{t("Preview")}</K.Button>
        </div>
        <div className="set-preview">
          <K.Keyboard low={48} high={83} pressed={pressed} height={96} effect={settings.effects ? settings.effect : "off"} intensity={settings.intensity} labels="c" label={t("Effect preview")} />
        </div>
      </Group>
      <Group title={t("Notes")}>
        <div className="set-toggles">
          <K.Toggle label={t("Note names")} description={t("Name each falling note (C4, F♯3…) and every key")} checked={settings.labels} onChange={(v: boolean) => update({ labels: v })} />
        </div>
        <div className={"set-slider" + (settings.labels ? "" : " is-off")}>
          <K.Slider label={t("Note name size")} value={settings.noteSize} min={70} max={200} step={10} onChange={(v: number) => update({ noteSize: v })} format={(v: number) => (v === 100 ? t("Standard") : percent(v / 100))} />
        </div>
        <div className={"set-inline" + (settings.labels ? "" : " is-off")}>
          <K.SegmentedControl label={t("Names||of notes")} value={settings.nameStyle} onChange={(v: string) => update({ nameStyle: v as NameStyle })} options={NAME_STYLES} />
          <K.SegmentedControl label={t("Black keys")} value={settings.accidentals} onChange={(v: string) => update({ accidentals: v as Accidentals })} options={ACCIDENTALS} />
        </div>
        <div className="set-preview note-size-preview" aria-hidden>
          <div className="keys-preview">
            <K.Keyboard low={48} high={72} pressed={{ 60: "right", 55: "left" }} height={110} effect="off" labels={settings.labels ? "none" : "c"} label={t("Note name preview")} />
            {settings.labels ? (
              <KeyNames map={PREVIEW_MAP} from={48} to={72} height={110} scale={settings.noteSize / 100} names={{ style: settings.nameStyle, accidentals: settings.accidentals }} pressed={{ 60: "right", 55: "left" }} />
            ) : null}
          </div>
        </div>
        <span className="kd-muted set-note"><Rich text="Also in the player: the {button} button beside the keyboard switch." button={<b>Aa</b>} /></span>
      </Group>
      {isPhone ? null : <WindowGroup />}
    </>
  );
}

/** Each language by its own name, whatever Kanade speaks now. */
function LanguageGroup({ settings }: Pick<Props, "settings">) {
  const own = LANGUAGES.find((l) => l.id === systemLang())!;
  return (
    <Group title={t("Language")}>
      <div className="languages" role="radiogroup" aria-label={t("Language")}>
        {[{ id: "system" as const, name: isPhone ? t("Same as the phone ({language})", { language: own.name }) : t("Same as Windows ({language})", { language: own.name }) }, ...LANGUAGES].map((l) => {
          const on = settings.language === l.id;
          return (
            <button key={l.id} role="radio" aria-checked={on} className={"language" + (on ? " is-on" : "")} lang={l.id === "system" ? undefined : l.id} onClick={() => { if (!on) speak(settings, l.id); }}>{l.name}</button>
          );
        })}
      </div>
    </Group>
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
    <Group title={t("Window")}>
      <div className="set-toggles">
        <K.Toggle label={t("Remember the window")} description={t("Kanade opens the way you left it: full screen, maximised, or the same size and place.")} checked={prefs?.remember ?? true}
          onChange={(v: boolean) => { setPrefs((p) => (p ? { ...p, remember: v } : p)); engine.setRememberWindow(v).catch(() => {}); }} />
      </div>
      <div className="set-row-actions">
        <K.Button variant="secondary" size="sm" onClick={toggleFullscreen}>{prefs?.fullscreen ? t("Leave full screen") : t("Full screen")}</K.Button>
        <span className="kd-muted set-note"><Rich text="Or press {key} on any screen." key_={<kbd>F11</kbd>} /></span>
      </div>
    </Group>
  );
}

function PlaybackSection({ settings, update }: Pick<Props, "settings" | "update">) {
  return (
    <>
      <Group title={t("Falling notes")}>
        <div className="set-slider">
          <K.Slider label={t("Note speed")} value={Math.round((6.4 - settings.window) * 10)} min={4} max={52} onChange={(v: number) => update({ window: Math.round((6.4 - v / 10) * 10) / 10 })} format={() => t("{seconds} s on screen at {tempo}", { seconds: decimal(settings.window), tempo: percent(1) })} />
        </div>
        <div className="set-slider">
          <K.Slider label={t("Lead-in")} value={settings.leadIn * 2} min={0} max={10} onChange={(v: number) => update({ leadIn: v / 2 })} format={(v: number) => (v ? t("{seconds} s before the first note", { seconds: decimal(v / 2) }) : t("None||lead-in"))} />
        </div>
        <div className="set-toggles">
          <K.Toggle label={t("Silent count-in")} description={t("At 50% tempo or slower, count down the last three seconds before the first note. A shorter lead-in gives a shorter count.")} checked={settings.silentCount} onChange={(v: boolean) => update({ silentCount: v })} />
        </div>
      </Group>
      <Group title={t("Practice")} intro={t("Pick the hands you play with the Listen / Left / Right / Both switch in the player. The song plays the other hand and scores yours.")}>
        <div className="set-toggles">
          <K.Toggle label={t("Wait for me")} description={t("The song stops at each chord until you play it. Off: it keeps going and counts misses.")} checked={settings.wait} onChange={(v: boolean) => update({ wait: v })} />
        </div>
      </Group>
      <Group title={t("Keyboard")}>
        <div className="set-toggles">
          <K.Toggle label={t("Always show all 88 keys")} description={t("Otherwise the keyboard fits the song's range, so keys are bigger")} checked={settings.fullKeyboard} onChange={(v: boolean) => update({ fullKeyboard: v })} />
        </div>
      </Group>
      {isPhone ? null : <Group title={t("Shortcuts")}>
        <dl className="shortcuts">
          {[
            [t("Space||key"), t("Play or pause")], ["← →", t("Back or forward 5 seconds")], [t("Home||key"), t("Back to the start")], [t("[ ]||keys"), t("Slower or faster")],
            [t("Shift||key") + " H", t("Jump to the hardest passage")], [t("Shift||key") + " L", t("Set loop A, then B, then clear")], [t("Shift||key") + " W", t("Wait for me on or off")],
            [t("Shift||key") + " 0–3", t("Listen, left hand, right hand, both")], ["A – K", t("Play the piano (W, E, T, Y, U for sharps)")], [t("Z X||keys"), t("Octave down or up")],
            ["/", t("Search the library")], ["F11", t("Full screen on or off")], [t("Enter||key"), t("Play the selected song")], ["Esc", t("Back")],
          ].map(([k, v]) => <div key={k}><dt><kbd>{k}</kbd></dt><dd>{v}</dd></div>)}
        </dl>
      </Group>}
    </>
  );
}

const MB = (n: number) => decimal(n / 1e6, n < 10e6 ? 1 : 0);

function ago(ms: number) {
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 1) return t("just now");
  if (m < 60) return t("{n} min ago", { n: m });
  const h = Math.round(m / 60);
  return h < 24 ? t("{n} h ago", { n: h }) : tn("{n} days ago", Math.round(h / 24), { one: "{n} day ago" });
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
      setError(td(String(e)));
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
      setError(td(String(e)));
      setPhase("idle");
    }
  };

  const u = updateInfo;
  const busy = phase !== "idle";
  const status = phase === "checking" ? t("Looking on GitHub…") : !u ? (error ? t("Couldn't check just now.") : " ") : u.newer ? t("Version {version} is available.", { version: u.latest }) : t("You have the latest version.");
  const pct = got && got.total ? got.done / got.total : 0;
  return (
    <>
      <Group title={t("Updates")} intro={isPhone ? t("New versions of Kanade are published on GitHub. Updating keeps your songs, settings and progress. Android asks before it installs anything.") : t("New versions of Kanade are published on GitHub. Updating downloads the small installer, which keeps your pianos, songs, settings and progress. When it's done, choose Open Kanade.")}>
        <div className="upd-status">
          <div className="upd-current">
            <div className="upd-version">Kanade {u?.current ?? __APP_VERSION__}</div>
            <div className="kd-muted" aria-live="polite">{status}{checkedAt && phase !== "checking" ? <span className="kd-faint"> · {t("checked {ago}", { ago: ago(checkedAt) })}</span> : null}</div>
          </div>
          <K.Button variant="secondary" size="sm" onClick={check} disabled={busy}>{phase === "checking" ? t("Checking…") : t("Check for updates")}</K.Button>
        </div>
        {error ? <p className="upd-error" role="alert">{error}</p> : null}
      </Group>
      {u?.newer ? (
        <Group title={t("What's new in {version}", { version: u.latest })} intro={`${u.published ? `${t("Released {date}", { date: date(new Date(u.published), { day: "numeric", month: "long", year: "numeric" }) })} · ` : ""}${t("{size} MB to download", { size: MB(u.size) })}`}>
          <ReleaseNotes text={u.notes} />
          {phase === "downloading" || phase === "starting" ? (
            <div className="upd-progress">
              <div className="upd-bar" role="progressbar" aria-valuenow={Math.round(pct * 100)} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${(phase === "starting" ? 1 : pct) * 100}%` }} /></div>
              <div className="kd-muted">
                {phase === "starting" ? (isPhone ? t("Android takes it from here. Kanade closes while it's installed.") : t("Kanade closes now. When the update is done, choose Open Kanade.")) : got ? t("Downloading {done} of {total} MB…", { done: MB(got.done), total: MB(got.total) }) : t("Connecting to GitHub…")}
              </div>
            </div>
          ) : (
            <div className="set-row-actions">
              <K.Button variant="primary" icon="import" onClick={install} disabled={busy}>{t("Update to {version}", { version: u.latest })}</K.Button>
              <K.Button variant="ghost" size="sm" onClick={() => engine.openReleasePage(u.page).catch((e) => setError(td(String(e))))}>{t("View on GitHub")}</K.Button>
            </div>
          )}
        </Group>
      ) : null}
      <Group title={t("Automatic check")}>
        <div className="set-toggles">
          <K.Toggle label={t("Check for updates automatically")} description={t("About twice a day. Kanade only lets you know; nothing is installed until you choose to update.")} checked={settings.checkUpdates} onChange={(v: boolean) => update({ checkUpdates: v })} />
        </div>
      </Group>
    </>
  );
}

/** "2026-12-12 16:40" the way this PC writes it. A phone's list is kept in UTC. */
function told(when: string) {
  const [y, m, d, h, min] = when.split(/\D/).map(Number);
  return date(isPhone ? new Date(Date.UTC(y, m - 1, d, h, min)) : new Date(y, m - 1, d, h, min), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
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
      <Group title={t("Problems")} intro={isPhone
        ? t("When something goes wrong, Kanade writes down what, where and when, so it's easier to fix. It never writes down names of songs, files or folders, or anything you typed. The list stays on this phone, and Kanade removes entries older than 30 days.")
        : t("When something goes wrong, Kanade writes down what, where and when, so it's easier to fix. It never writes down names of songs, files or folders, or anything you typed. The list stays on this PC, and Kanade removes entries older than 30 days.")}>
        {log.list.length ? (
          <ul className="problems">
            {log.list.map((p, i) => (
              <li key={i} className="problem">
                <div className="problem-head"><span className="problem-place">{td(p.place)}</span><i className="apart"> </i><span className="kd-muted set-note">{told(p.when)}{p.times > 1 ? ` · ${tn("{n} times", p.times, { one: "{n} time" })}` : ""}</span></div>
                <p>{td(p.what)}</p>
                <p className="kd-muted">{td(p.fix)}</p>
                <span className="kd-mono kd-muted problem-code">{t("code {n}", { n: p.code })}{p.detail ? ` · ${p.detail}` : ""} · {p.spot} · Kanade {p.version}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="kd-muted folder-none">{log.on ? t("The list is empty.") : t("Recording is off.")}</p>
        )}
      </Group>
      {log.list.length ? (
        <Group title={t("Report||of problems")} intro={t("This is all that gets copied. Kanade never sends it: paste it wherever you ask for help.")}>
          <pre className="problem-report" tabIndex={0} aria-label={t("The report")}>{log.report}</pre>
          <div className="set-row-actions">
            <K.Button variant="primary" onClick={copy}>{t("Copy report")}</K.Button>
            <K.Button variant="secondary" onClick={() => change(engine.clearProblems())}>{t("Delete all")}</K.Button>
            <span className="kd-muted set-note" aria-live="polite">{copied === "yes" ? t("Copied.") : copied === "no" ? t("Couldn't copy it. Select the text above instead.") : ""}</span>
          </div>
        </Group>
      ) : null}
      <Group title={t("Recording||of problems")}>
        <div className="set-toggles">
          <K.Toggle label={t("Keep a list of problems")} description={t("Turning it off also deletes the list.")} checked={log.on} onChange={(v: boolean) => change(engine.recordProblems(v))} />
        </div>
        {stuck ? <p className="upd-error" role="alert">{isPhone ? t("That didn't work, so nothing has changed. Wait a moment and try again.") : t("That didn't work, so nothing has changed. Another program may be using the file with the list. Wait a moment and try again.")}</p> : null}
      </Group>
    </>
  );
}

/** The phone has no folder to look them up in. */
function Licences() {
  const [text, setText] = useState<string | null>(null);
  return text == null
    ? <div className="set-row-actions"><K.Button variant="secondary" size="sm" onClick={() => setText(bridge!.licences())}>{t("Show the licences")}</K.Button></div>
    : <pre className="problem-report" tabIndex={0} aria-label={t("Licences")}>{text}</pre>;
}

/** The difficulty score where each level begins, and the last one's has no end. */
const SCORES = [
  t("Under {score} out of 10", { score: decimal(2.5) }),
  ...([[2.5, 3.7], [3.7, 5.1], [5.1, 6.6]] as const).map(([a, b]) => t("{from} – {to} out of 10", { from: decimal(a), to: decimal(b) })),
  t("{score} and up out of 10", { score: decimal(6.6) }),
];

function AboutSection({ piano }: { piano: PianoState }) {
  return (
    <>
      <div className="about-brand">
        <span className="home-mark" aria-hidden>奏</span>
        <div>
          <div className="about-name">Kanade</div>
          <div className="kd-muted kd-mono">{t("Version {version}", { version: __APP_VERSION__ })}</div>
        </div>
      </div>
      <Group title={t("Credits")} intro={t("Kanade stands on generous open work.")}>
        <ul className="credits">
          {piano.instruments.map((i) => <li key={i.id}><b>{i.name}</b><i className="apart"> </i><span className="kd-muted">{i.credit}</span></li>)}
          <li><b>sfizz</b><i className="apart"> </i><span className="kd-muted">{t("SFZ sampler by the SFZTools team · BSD 2-Clause")}</span></li>
          <li><b>Tauri, React, cpal, midly</b><i className="apart"> </i><span className="kd-muted">MIT / Apache 2.0</span></li>
        </ul>
      </Group>
      <Group title={t("Licence")} intro={isPhone
        ? t("© 2026 invictus-1. Kanade is free software under the GPLv3 with additional terms, and comes without any warranty. The full texts are below. If you paid someone for Kanade, the money didn't go to the people who made it.")
        : t("© 2026 invictus-1. Kanade is free software under the GPLv3 with additional terms, and comes without any warranty. The full texts are in the licences folder where Kanade is installed. If you paid someone for Kanade, the money didn't go to the people who made it.")}>{isPhone ? <Licences /> : null}</Group>
      <Group title={t("Difficulty levels")} intro={t("Worked out from the notes: speed per hand, chord stretch, leaps, chord thickness, hand independence, accidentals and length. Files without separate hand parts are split at middle C, so treat those ratings as rough.")}>
        <dl className="shortcuts">
          {LEVELS.slice(1).map((l, i) => (
            <div key={l}><dt><span className={`lvl lvl-${i + 1}`}>{l}</span></dt><dd>{SCORES[i]}</dd></div>
          ))}
        </dl>
      </Group>
    </>
  );
}
