import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { K } from "../ds";
import { emptyScore, engine, type AudioInfo, type Score, type Song } from "../engine";
import { comingKeys, Highway, soundingKeys, type Scrub } from "../Highway";
import { fitRange, fmtTime, keyAt, layout } from "../keys";
import { LEVELS, type Hands, type Settings, type SongProgress } from "../store";
import type { PianoState, Toast } from "../App";

const SHORT_NAMES: Record<string, string> = { "accurate-salamander": "Accurate", salamander: "Salamander" };
/** Computer keys that play the piano (one octave and a third from C). */
export const KEYMAP: Record<string, number> = { KeyA: 0, KeyW: 1, KeyS: 2, KeyE: 3, KeyD: 4, KeyF: 5, KeyT: 6, KeyG: 7, KeyY: 8, KeyH: 9, KeyU: 10, KeyJ: 11, KeyK: 12, KeyO: 13, KeyL: 14, KeyP: 15, Semicolon: 16 };
const HAND_OPTIONS: { value: Hands; label: string }[] = [
  { value: "none", label: "Listen" },
  { value: "left", label: "Left" },
  { value: "right", label: "Right" },
  { value: "both", label: "Both" },
];

interface Props {
  active: boolean;
  song: Song;
  startAt: number;
  initialLoop: [number, number] | null;
  settings: Settings;
  update: (p: Partial<Settings>) => void;
  piano: PianoState;
  audio: AudioInfo | null;
  midiDevice: string | null;
  favourite: boolean;
  progress: SongProgress;
  onProgress: (f: (p: SongProgress) => SongProgress) => void;
  onToggleFavourite: () => void;
  onBack: () => void;
  onSettings: () => void;
  toast: Toast;
}

const accuracyOf = (s: Score) => {
  const total = s.perfect + s.good + s.wrong + s.missed;
  return total ? (s.perfect + s.good) / total : null;
};

export function Player({ active, song, startAt, initialLoop, settings, update, piano, audio, midiDevice, favourite, onProgress, onToggleFavourite, onBack, onSettings, toast }: Props) {
  const leadIn = settings.leadIn;
  const hands = settings.hands;
  const practising = hands !== "none";
  const takes = useCallback((h: 0 | 1) => hands === "both" || (hands === "left" && h === 0) || (hands === "right" && h === 1), [hands]);

  const [speed, setSpeedState] = useState(1);
  /** Position for the clock readout and seek bar; updated a few times a second, not every frame. */
  const [position, setPosition] = useState(startAt);
  const [playing, setPlayingState] = useState(false);
  const playingRef = useRef(false);
  const setPlaying = (v: boolean) => { playingRef.current = v; setPlayingState(v); };
  const [waiting, setWaiting] = useState(false);
  const [score, setScore] = useState<Score>(emptyScore);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [voices, setVoices] = useState(0);
  const [userKeys, setUserKeys] = useState<Record<number, "right" | "miss">>({});
  const [missKeys, setMissKeys] = useState<Record<number, "miss">>({});
  const [octave, setOctave] = useState(0);
  const [stageH, setStageH] = useState(480);
  const [loop, setLoopState] = useState<[number, number] | null>(initialLoop);
  const [loopA, setLoopA] = useState<number | null>(null);
  const clock = useRef({ pos: startAt, at: performance.now(), playing: false, speed: 1 });
  /** The display clock: runs smoothly between engine polls. */
  const getNow = useCallback(() => {
    const c = clock.current;
    return c.playing ? c.pos + ((performance.now() - c.at) / 1000) * c.speed : c.pos;
  }, []);
  /** Until this time the poll leaves the clock alone (the engine is catching up with a click). */
  const holdUntil = useRef(0);
  const hold = (ms: number) => (holdUntil.current = performance.now() + ms);
  const scrubbing = useRef<{ wasPlaying: boolean; timer: number } | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const seen = useRef({ count: 0, finished: false, lastPoll: performance.now(), unsaved: 0 });

  // A new song (or the same one reopened) starts from its own position.
  useEffect(() => {
    clock.current = { ...clock.current, pos: startAt, at: performance.now(), playing: false };
    setPosition(startAt);
    setLoopState(initialLoop);
    setLoopA(null);
    seen.current.finished = false;
  }, [song, startAt, initialLoop]);

  // Practice settings and loop go to the engine whenever they change.
  useEffect(() => {
    engine.setPractice({ left: hands === "left" || hands === "both", right: hands === "right" || hands === "both", wait: settings.wait }).catch(() => {});
    setScore(emptyScore());
    seen.current.count = 0;
  }, [hands, settings.wait, song]);
  useEffect(() => {
    engine.setLoop(loop?.[0] ?? null, loop?.[1] ?? null).catch(() => {});
  }, [loop, song]);
  useEffect(() => () => void engine.setLoop(null, null).catch(() => {}), []);

  // The parent passes fresh callbacks each render; keep the latest without restarting timers.
  const onProgressRef = useRef(onProgress);
  onProgressRef.current = onProgress;

  // Time spent with the song playing goes into its progress, now and then and on leaving.
  useEffect(() => {
    const flush = () => {
      const secs = seen.current.unsaved;
      if (secs < 1) return;
      seen.current.unsaved = 0;
      onProgressRef.current((p) => ({ ...p, seconds: p.seconds + secs }));
    };
    const id = setInterval(flush, 15000);
    return () => {
      clearInterval(id);
      flush();
    };
  }, [song]);

  const finish = useCallback((s: Score) => {
    const acc = accuracyOf(s);
    const sp = clock.current.speed;
    onProgressRef.current((p) => ({
      ...p,
      completions: p.completions + 1,
      bestAccuracy: practising && acc != null ? Math.max(p.bestAccuracy ?? 0, acc) : p.bestAccuracy,
      bestSpeed: practising && acc != null && acc >= 0.9 ? Math.max(p.bestSpeed ?? 0, sp) : p.bestSpeed,
      mastered: p.mastered || (hands === "both" && !settings.wait && sp >= 1 && acc != null && acc >= 0.95),
    }));
    if (practising && acc != null) {
      const grade = acc >= 0.95 ? "Superb" : acc >= 0.85 ? "Well played" : acc >= 0.7 ? "Getting there" : "Keep at it";
      toast({ tone: acc >= 0.85 ? "good" : "info", title: `${grade} · ${(acc * 100).toFixed(1)}%`, message: `${s.perfect} perfect, ${s.good} good, ${s.missed} missed, ${s.wrong} wrong · best streak ${s.bestStreak} · ${Math.round(sp * 100)}% tempo` }, 9000);
    }
  }, [practising, hands, settings.wait, toast]);
  const finishRef = useRef(finish);
  finishRef.current = finish;

  // Engine position, polled; the display clock runs smoothly in between.
  useEffect(() => {
    if (!active) return;
    let alive = true;
    const poll = async () => {
      try {
        const s = await engine.status();
        if (!alive) return;
        const c = clock.current;
        const t = performance.now();
        if (s.playing) seen.current.unsaved += (t - seen.current.lastPoll) / 1000;
        seen.current.lastPoll = t;
        setVoices(s.voices);
        setScore((old) => (old.count === s.score.count && old.streak === s.score.streak && old.missed === s.score.missed ? old : s.score));
        // While the user scrubs, or just after a click, the screen leads and the engine follows.
        if (scrubbing.current || t < holdUntil.current) return;
        const predicted = c.playing ? c.pos + ((t - c.at) / 1000) * c.speed : c.pos;
        // While waiting the engine holds still; follow it exactly.
        const run = s.playing && !s.waiting;
        const drift = s.position - predicted;
        if (run !== c.playing || Math.abs(drift) > 0.15) clock.current = { ...c, pos: s.position, at: t, playing: run };
        // Small differences are eased out rather than jumped, so the notes never stutter.
        else if (run && Math.abs(drift) > 0.008) clock.current = { ...c, pos: predicted + drift * 0.25, at: t };
        if (s.playing !== playingRef.current) setPlaying(s.playing);
        setWaiting(s.waiting);
        if (s.score.count !== seen.current.count) {
          seen.current.count = s.score.count;
          if (s.score.last === "wrong") {
            const k = s.score.lastKey;
            setMissKeys((m) => ({ ...m, [k]: "miss" }));
            setTimeout(() => setMissKeys((m) => { const n = { ...m }; delete n[k]; return n; }), 320);
          }
        }
        if (s.finished && !seen.current.finished) finishRef.current(s.score);
        seen.current.finished = s.finished;
        if (s.bufferFrames && s.sampleRate) setLatencyMs((s.bufferFrames / s.sampleRate) * 1000);
      } catch {
        /* engine unavailable: shown in the status line */
      }
    };
    const id = setInterval(poll, 60);
    poll();
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [active]);


  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setStageH(el.clientHeight));
    ro.observe(el);
    setStageH(el.clientHeight);
    return () => ro.disconnect();
  }, []);

  // Keys played on a MIDI keyboard (the engine already sounds and judges them).
  useEffect(() => engine.on<{ key: number; velocity: number }>("midi-note", ({ key, velocity }) => {
    setUserKeys((u) => {
      const n = { ...u };
      if (velocity > 0) n[key] = "right";
      else delete n[key];
      return n;
    });
  }), []);

  const setClock = (pos: number, playingNow = clock.current.playing) => {
    clock.current = { ...clock.current, pos, at: performance.now(), playing: playingNow };
    setPosition(pos);
  };

  // The screen reacts at once; the engine's replies follow in the background.
  const togglePlay = useCallback(() => {
    if (playingRef.current) {
      setClock(getNow(), false);
      setPlaying(false);
      hold(300);
      engine.pause().catch(() => {});
      return;
    }
    let pos = getNow();
    const restart = pos >= song.duration - 0.05;
    if (restart) pos = loop ? loop[0] : -leadIn;
    setClock(pos, true);
    setPlaying(true);
    hold(400);
    if (practising) seen.current.count = 0;
    (async () => {
      if (restart) await engine.seek(pos);
      if (practising) await engine.resetScore();
      await engine.play();
    })().catch(() => {});
  }, [song, leadIn, practising, loop, getNow]);

  const clampPos = useCallback((t: number) => Math.max(-leadIn, Math.min(song.duration, t)), [leadIn, song]);
  const seekTo = useCallback((t: number) => {
    const pos = clampPos(t);
    setClock(pos);
    hold(350);
    engine.seek(pos).catch(() => {});
  }, [clampPos]);

  // Dragging the notes, the seek bar or the mouse wheel: playback pauses while the
  // music moves under the cursor, then carries on from wherever it was left.
  const scrub = useMemo<Scrub>(() => {
    const api: Scrub = {
      begin() {
        if (scrubbing.current) return;
        const was = playingRef.current;
        scrubbing.current = { wasPlaying: was, timer: 0 };
        if (was) {
          setClock(getNow(), false);
          engine.pause().catch(() => {});
        }
      },
      move(t) {
        clock.current = { ...clock.current, pos: clampPos(t), at: performance.now(), playing: false };
      },
      end() {
        const st = scrubbing.current;
        if (!st) return;
        clearTimeout(st.timer);
        scrubbing.current = null;
        const pos = clock.current.pos;
        setClock(pos, st.wasPlaying);
        hold(450);
        engine.seek(pos).then(() => (st.wasPlaying ? engine.play() : undefined)).catch(() => {});
      },
      wheel(dt) {
        api.begin();
        api.move(clock.current.pos + dt);
        const st = scrubbing.current!;
        clearTimeout(st.timer);
        st.timer = window.setTimeout(api.end, 260);
      },
    };
    return api;
  }, [getNow, clampPos]);

  const changeSpeed = useCallback(async (x: number) => {
    const v = Math.round(Math.max(0.25, Math.min(2, x)) * 100) / 100;
    const c = clock.current;
    const cur = c.playing ? c.pos + ((performance.now() - c.at) / 1000) * c.speed : c.pos;
    clock.current = { pos: cur, at: performance.now(), playing: c.playing, speed: v };
    setSpeedState(v);
    await engine.setSpeed(v);
  }, []);

  /** First press sets A, the second sets B and starts the loop, the third clears it. */
  const cycleLoop = useCallback(() => {
    const pos = Math.max(0, getNow());
    if (loop) {
      setLoopState(null);
      setLoopA(null);
    } else if (loopA == null) {
      setLoopA(pos);
    } else {
      const [a, b] = [Math.min(loopA, pos), Math.max(loopA, pos)];
      setLoopA(null);
      if (b - a >= 0.5) {
        setLoopState([a, b]);
        seekTo(a);
      } else toast({ tone: "warn", title: "That loop is too short", message: "Set A and B at least half a second apart." });
    }
  }, [loop, loopA, seekTo, toast, getNow]);

  const press = useCallback((k: number, vel: number) => {
    engine.noteOn(k, vel).catch(() => {});
    setUserKeys((u) => ({ ...u, [k]: "right" }));
  }, []);
  const release = useCallback((k: number) => {
    engine.noteOff(k).catch(() => {});
    setUserKeys((u) => {
      const n = { ...u };
      delete n[k];
      return n;
    });
  }, []);

  useEffect(() => {
    if (!active) return;
    const down = new Set<string>();
    const onDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.code === "Escape") return e.preventDefault(), onBack();
      if (e.code === "Space") return e.preventDefault(), void togglePlay();
      if (e.code === "Home") return e.preventDefault(), void seekTo(loop ? loop[0] : -leadIn);
      if (e.code === "ArrowLeft") return e.preventDefault(), void seekTo(getNow() - 5);
      if (e.code === "ArrowRight") return e.preventDefault(), void seekTo(getNow() + 5);
      if (e.code === "BracketLeft") return void changeSpeed(speed - 0.05);
      if (e.code === "BracketRight") return void changeSpeed(speed + 0.05);
      if (e.shiftKey) {
        if (e.code === "KeyH") return void seekTo(song.difficulty.hardestAt - 1);
        if (e.code === "KeyL") return cycleLoop();
        if (e.code === "KeyW") return update({ wait: !settings.wait });
        const hand = ({ Digit0: "none", Digit1: "left", Digit2: "right", Digit3: "both" } as Record<string, Hands>)[e.code];
        if (hand) return update({ hands: hand });
        return;
      }
      if (e.code === "KeyZ") return setOctave((o) => Math.max(-3, o - 1));
      if (e.code === "KeyX") return setOctave((o) => Math.min(3, o + 1));
      if (e.code in KEYMAP && !e.repeat && !down.has(e.code)) {
        down.add(e.code);
        press(60 + octave * 12 + KEYMAP[e.code], 90);
      }
    };
    const onUp = (e: KeyboardEvent) => {
      if (e.code in KEYMAP && down.has(e.code)) {
        down.delete(e.code);
        release(60 + octave * 12 + KEYMAP[e.code]);
      }
    };
    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    return () => {
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
    };
  }, [active, togglePlay, seekTo, changeSpeed, press, release, speed, octave, onBack, leadIn, song, cycleLoop, loop, update, settings.wait, getNow]);

  const [from, to] = useMemo<[number, number]>(() => (settings.fullKeyboard ? [21, 108] : fitRange(song.lowest, song.highest)), [song, settings.fullKeyboard]);
  const keyMap = useMemo(() => layout(from, to), [from, to]);
  const maxDur = useMemo(() => song.notes.reduce((m, n) => Math.max(m, n.d), 0), [song]);
  // Keys the song presses and the hints for the player's next chord, worked out every
  // frame but handed to React only when they change. In practice the player's own
  // notes show as hints, not as keys the song presses.
  const [songKeys, setSongKeys] = useState<Record<number, "left" | "right">>({});
  const [hints, setHints] = useState<Record<number, "left" | "right">>({});
  useEffect(() => {
    if (!active) return;
    let raf = 0, keySig = "", hintSig = "", shown = NaN;
    const sig = (r: Record<number, string>) => Object.keys(r).map((k) => k + r[+k]).join(",");
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const t = getNow();
      const keys = soundingKeys(song.notes, maxDur, t, practising ? takes : undefined);
      const ks = sig(keys);
      if (ks !== keySig) { keySig = ks; setSongKeys(keys); }
      const h = practising ? comingKeys(song.notes, t, waiting ? 0.05 : 0.22 * speed, takes) : {};
      const hs = sig(h);
      if (hs !== hintSig) { hintSig = hs; setHints(h); }
      if (!(Math.abs(t - shown) < 0.1)) { shown = t; setPosition(t); }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [active, song, maxDur, practising, takes, waiting, speed, getNow]);
  const pressed = useMemo(() => ({ ...songKeys, ...userKeys, ...missKeys }), [songKeys, userKeys, missKeys]);

  const mouseKey = useRef<number | null>(null);
  const onKeysPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
    if (e.type === "pointerdown") captureSafely(e);
    if (e.type === "pointerup" || e.type === "pointercancel") {
      if (mouseKey.current != null) release(mouseKey.current);
      mouseKey.current = null;
      return;
    }
    if (e.type === "pointermove" && mouseKey.current == null) return;
    const k = keyAt(keyMap, x, y);
    if (k === mouseKey.current) return;
    if (mouseKey.current != null) release(mouseKey.current);
    mouseKey.current = k;
    if (k != null) press(k, Math.round(48 + Math.min(1, y / (keyMap[k].black ? 0.62 : 1)) * 72));
  };

  const keyH = Math.round(Math.min(150, Math.max(96, stageH * 0.2)));
  const laneH = Math.max(120, stageH - keyH);
  const windowSec = settings.window / speed;
  const shownPos = Math.max(0, Math.min(song.duration, position));
  const current = piano.instruments.find((i) => i.id === (piano.ready ?? piano.selected));
  const d = song.difficulty;
  const hardPct = (d.hardestAt / song.duration) * 100;
  const acc = accuracyOf(score);
  const judged = score.count > 0;
  const judgement = score.last === "perfect" ? "Perfect" : score.last === "good" ? "Good" : "Miss";

  return (
    <div className="player">
      <header className="topbar">
        <div className="topbar-left">
          <button className="back" onClick={onBack} aria-label="Back to the library (Esc)">
            <K.Icon name="chevron-right" size={18} />
            <span>Library</span>
          </button>
        </div>
        <div className="topbar-song">
          <div className="song-title">{song.title}</div>
          <div className="song-sub kd-muted">
            {song.subtitle ? <span className="song-subtitle">{song.subtitle}</span> : null}
            <span className={`lvl lvl-${d.level}`}>{LEVELS[d.level]}</span>
            <span>{Math.round(song.bpm * speed)} BPM · {song.notes.length.toLocaleString("en-US")} notes · {fmtTime(song.duration)}</span>
          </div>
        </div>
        <div className="topbar-actions">
          <div className="piano-pick" title={current ? `${current.detail}\n${current.credit}` : undefined}>
            <K.SegmentedControl
              size="sm"
              label="Piano"
              value={piano.selected}
              onChange={(v: string) => piano.load(v)}
              options={piano.instruments.filter((i) => i.available).map((i) => ({ value: i.id, label: SHORT_NAMES[i.id] ?? i.name }))}
            />
            <span className={"piano-state" + (piano.loading ? " is-loading" : piano.ready ? " is-ready" : "")} aria-live="polite">
              {piano.loading ? "Loading…" : piano.ready ? "Ready" : ""}
            </span>
          </div>
          <K.IconButton icon="heart" label={favourite ? "Remove from favourites" : "Add to favourites"} active={favourite} onClick={onToggleFavourite} />
          <K.IconButton icon="settings" label="Settings" onClick={onSettings} />
        </div>
      </header>

      <main className="stage" ref={stageRef}>
        <div className={"kd-highway hw" + (waiting ? " is-waiting" : "")}>
          <Highway notes={song.notes} getNow={getNow} from={from} to={to} windowSec={windowSec} height={laneH} labels={settings.labels} labelScale={settings.noteSize / 100} scrub={scrub} />
          <div className="keys" onPointerDown={onKeysPointer} onPointerMove={onKeysPointer} onPointerUp={onKeysPointer} onPointerCancel={onKeysPointer}>
            <K.Keyboard low={from} high={to} pressed={pressed} hints={hints} height={keyH} effect={settings.effects ? settings.effect : "off"} intensity={settings.intensity} labels={settings.labels ? "all" : "c"} label="Piano keyboard" />
            {settings.labels ? <BlackKeyNames map={keyMap} from={from} to={to} height={keyH} scale={settings.noteSize / 100} /> : null}
          </div>
        </div>
        {practising ? (
          <div className="hud-wrap" key={hands + String(settings.wait)}>
            <K.ScoreHUD accuracy={acc != null ? acc * 100 : 100} streak={score.streak} score={score.perfect * 100 + score.good * 60} judgement={judged ? judgement : undefined} judgeKey={score.count} />
          </div>
        ) : null}
        {waiting ? (
          <div className="waiting" style={{ bottom: keyH + 18 }}>
            <span className="waiting-dot" /> Waiting for you · play the marked keys
          </div>
        ) : null}
        {practising && !playing && !judged ? (
          <div className="practice-hint" style={{ bottom: keyH + 18 }}>
            {midiDevice ? `Playing on ${midiDevice}.` : "No MIDI keyboard found: use the mouse or keys A–K."} Press Space to start
            {settings.wait ? ": the song waits for each chord." : "."}
          </div>
        ) : null}
      </main>

      <footer className="transport kd-transport">
        <Seek duration={song.duration} position={shownPos} hardest={d.level >= 3 && hardPct < 100 ? hardPct : null} loop={loop} loopA={loopA} scrub={scrub} />
        <div className="kd-transport-row">
          <div className="time kd-mono">
            {fmtTime(shownPos)} <span className="kd-muted">/ {fmtTime(song.duration)}</span>
          </div>
          <div className="kd-transport-controls">
            <K.IconButton icon="skip-back" label="Back to the start (Home)" onClick={() => seekTo(loop ? loop[0] : -leadIn)} />
            <K.IconButton icon="play" altIcon="pause" variant="play" label={playing ? "Pause (Space)" : "Play (Space)"} active={playing} onClick={togglePlay} disabled={!piano.ready} />
            <K.IconButton icon="skip-forward" label="Forward 5 seconds (→)" onClick={() => seekTo(getNow() + 5)} />
          </div>
          <div className="kd-transport-right">
            <div className="practice-group" title="Which hands you play (Shift+0–3)">
              <K.SegmentedControl size="sm" label="Hands you play" value={hands} onChange={(v: string) => update({ hands: v as Hands })} options={HAND_OPTIONS} />
              <K.IconButton icon="hourglass" label={settings.wait ? "Wait for me: on (Shift+W)" : "Wait for me: off (Shift+W)"} active={practising && settings.wait} disabled={!practising} onClick={() => update({ wait: !settings.wait })} />
              <K.IconButton icon="loop" label={loop ? "Stop looping (Shift+L)" : loopA != null ? "Set loop end B (Shift+L)" : "Set loop start A (Shift+L)"} active={!!loop || loopA != null} onClick={cycleLoop} />
            </div>
            <div className="tempo" role="group" aria-label="Tempo">
              <button className="tempo-step" aria-label="Slower ([)" onClick={() => changeSpeed(speed - 0.05)}>−</button>
              <button className="kd-tempo" aria-label={`Tempo ${Math.round(speed * 100)} percent, reset to 100`} onClick={() => changeSpeed(1)}>
                <K.Icon name="metronome" size={16} />
                <span className="kd-mono">{Math.round(speed * 100)}%</span>
              </button>
              <button className="tempo-step" aria-label="Faster (])" onClick={() => changeSpeed(speed + 0.05)}>+</button>
            </div>
            <label className="volume" title="Volume">
              <K.Icon name="volume" size={18} />
              <input type="range" min={0} max={100} value={settings.volume} onChange={(e) => update({ volume: +e.target.value })} aria-label="Volume" style={{ "--v": settings.volume + "%" } as React.CSSProperties} />
            </label>
            <K.IconButton icon="keys" label={settings.fullKeyboard ? "Fit keyboard to the song" : "Show all 88 keys"} active={settings.fullKeyboard} onClick={() => update({ fullKeyboard: !settings.fullKeyboard })} />
          </div>
        </div>
        <div className="statusline kd-mono kd-muted">
          {audio?.available ? (
            <>
              <span>{audio.device}</span>
              <span>{(audio.sampleRate / 1000).toFixed(1)} kHz</span>
              {latencyMs != null ? <span className={latencyMs < 12 ? "kd-good" : latencyMs > 25 ? "warn" : ""}>{latencyMs.toFixed(1)} ms buffer</span> : null}
              <span>{voices} voices</span>
              <span className={midiDevice ? "kd-good" : ""}>{midiDevice ? `MIDI: ${midiDevice}` : "No MIDI keyboard"}</span>
              {current ? <span className="credit">{current.credit}</span> : null}
            </>
          ) : (
            <span className="warn">Audio output unavailable{audio?.error ? `: ${audio.error}` : ""}</span>
          )}
        </div>
      </footer>
    </div>
  );
}

function Seek({ duration, position, hardest, loop, loopA, scrub }: {
  duration: number; position: number; hardest: number | null; loop: [number, number] | null; loopA: number | null; scrub: Scrub;
}) {
  // While dragging, the thumb follows the pointer and the notes follow the thumb.
  const [drag, setDrag] = useState<number | null>(null);
  const pct = duration ? ((drag ?? position) / duration) * 100 : 0;
  const at = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * duration;
  };
  const p = (t: number) => (t / Math.max(duration, 1)) * 100;
  return (
    <div
      className={"kd-seek" + (drag != null ? " is-dragging" : "")}
      role="slider"
      tabIndex={0}
      aria-label="Position"
      aria-valuemin={0}
      aria-valuemax={Math.round(duration)}
      aria-valuenow={Math.round(position)}
      aria-valuetext={`${fmtTime(position)} of ${fmtTime(duration)}`}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        captureSafely(e);
        const t = at(e);
        setDrag(t);
        scrub.begin();
        scrub.move(t);
      }}
      onPointerMove={(e) => {
        if (drag == null) return;
        const t = at(e);
        setDrag(t);
        scrub.move(t);
      }}
      onPointerUp={() => {
        if (drag == null) return;
        setDrag(null);
        scrub.end();
      }}
      onPointerCancel={() => {
        if (drag == null) return;
        setDrag(null);
        scrub.end();
      }}
    >
      <div className="kd-seek-track">
        {hardest != null ? <span className="seek-hard" style={{ left: hardest + "%", width: Math.max(0.8, p(4)) + "%" }} title="Hardest passage (Shift+H)" /> : null}
        {loop ? <span className="seek-loop" style={{ left: p(loop[0]) + "%", width: p(loop[1] - loop[0]) + "%" }}><b>A</b><b>B</b></span> : null}
        {loopA != null ? <span className="seek-a" style={{ left: p(loopA) + "%" }}><b>A</b></span> : null}
        <span className="kd-seek-fill" style={{ width: pct + "%" }} />
        <span className="kd-seek-thumb" style={{ left: pct + "%" }} />
      </div>
    </div>
  );
}

const KEY_NAMES = ["C", "C♯", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B"];

/** Names on the black keys; the design system's keyboard names the white ones. */
/** Keeps a drag going outside the element; a pointer that has already gone is fine. */
function captureSafely(e: React.PointerEvent<HTMLElement>) {
  try {
    e.currentTarget.setPointerCapture(e.pointerId);
  } catch {
    /* nothing to capture */
  }
}

function BlackKeyNames({ map, from, to, height, scale }: { map: ReturnType<typeof layout>; from: number; to: number; height: number; scale: number }) {
  const els = [];
  for (let m = from; m <= to; m++) {
    const b = map[m];
    if (!b?.black) continue;
    // The span is as wide as the gap to the next black key; the name fits inside it.
    els.push(<span key={m} style={{ left: b.left + b.width / 2 + "%", width: b.width * 1.7 + "%", top: height * 0.62 - 7 - 11 * scale }}><b>{KEY_NAMES[m % 12]}</b></span>);
  }
  return <div className="black-names" aria-hidden>{els}</div>;
}
