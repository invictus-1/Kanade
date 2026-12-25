import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { K } from "../ds";
import { countIn, visibleSongSeconds } from "../fall";
import { emptyScore, engine, type AudioInfo, type Score, type Song, type SongNote } from "../engine";
import { comingKeys, endsBefore, Highway, soundingKeys, type Scrub } from "../Highway";
import { fitRange, fmtTime, keyAt, layout, type KeyBox } from "../keys";
import { KeyNames } from "../KeyNames";
import { live, useLive, type Live } from "../live";
import type { NameOptions } from "../noteNames";
import { NoteNameOptions } from "../NoteNameOptions";
import { bridge, isPhone } from "../phone";
import { choose, jump, NO_RUN, pressPlay, withRun, type Run } from "../run";
import { LEVELS, type Hands, type Intensity, type KeyEffect, type Settings, type SongProgress } from "../store";
import { stayAwake } from "../quiet";
import type { PianoState, Toast } from "../App";
import { decimal, number, percent, t as say, td, tn } from "../words";

const SHORT_NAMES: Record<string, string> = { "accurate-salamander": "Accurate", salamander: "Salamander" };
/** Computer keys that play the piano (one octave and a third from C). */
export const KEYMAP: Record<string, number> = { KeyA: 0, KeyW: 1, KeyS: 2, KeyE: 3, KeyD: 4, KeyF: 5, KeyT: 6, KeyG: 7, KeyY: 8, KeyH: 9, KeyU: 10, KeyJ: 11, KeyK: 12, KeyO: 13, KeyL: 14, KeyP: 15, Semicolon: 16 };
const HAND_OPTIONS: { value: Hands; label: string }[] = [
  { value: "none", label: say("Listen||no hand plays") },
  { value: "left", label: say("Left||hand") },
  { value: "right", label: say("Right||hand") },
  { value: "both", label: say("Both||hands") },
];

/** The design system's keyboard, redrawn only when its props change. */
const Keyboard = memo(K.Keyboard);

/** Inputs that take typing; everywhere else (sliders, buttons) the shortcuts still work. */
const TEXT_INPUTS = new Set(["text", "search", "number", "email", "password", "url", "tel"]);
const typingIn = (t: EventTarget | null) =>
  t instanceof HTMLTextAreaElement || (t instanceof HTMLInputElement && TEXT_INPUTS.has(t.type)) || (t instanceof HTMLElement && t.isContentEditable);
/** Shortcuts that act once per press: holding the key down doesn't repeat them. */
const NO_REPEAT = new Set(["Space", "Escape", "Home", "KeyH", "KeyL", "KeyW"]);

type HandKeys = Record<number, "left" | "right">;
/** What the engine poll learns many times a second, for the parts of the screen that show it. */
interface PlayerLive {
  waiting: Live<boolean>;
  score: Live<Score>;
  voices: Live<number>;
  latencyMs: Live<number | null>;
  /** Keys the player is holding (computer keys, mouse, MIDI keyboard). */
  userKeys: Live<Record<number, "right">>;
  /** Wrong notes, shown red for a moment. */
  missKeys: Live<Record<number, "miss">>;
}

interface Props {
  active: boolean;
  song: Song;
  startAt: number;
  /** Tempo (1 is as written) and the A–B loop: kept by the app, so a trip to Settings keeps them. */
  speed: number;
  onSpeed: (v: number) => void;
  loop: [number, number] | null;
  onLoop: (l: [number, number] | null) => void;
  /** The run through the song, kept by the app as well. */
  run: React.MutableRefObject<Run>;
  /** Where the song was when the player was left. */
  onLeave: (pos: number) => void;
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

export function Player({ active, song, startAt, speed, onSpeed, loop, onLoop, run, onLeave, settings, update, piano, audio, midiDevice, favourite, onProgress, onToggleFavourite, onBack, onSettings, toast }: Props) {
  const leadIn = settings.leadIn;
  const hands = settings.hands;
  const practising = hands !== "none";
  const takes = useCallback((h: 0 | 1) => hands === "both" || (hands === "left" && h === 0) || (hands === "right" && h === 1), [hands]);

  const [playing, setPlayingState] = useState(false);
  const playingRef = useRef(false);
  const setPlaying = (v: boolean) => { playingRef.current = v; setPlayingState(v); };
  // Changes many times a second: kept out of this component's state so the whole screen
  // doesn't redraw while the music plays.
  const [lv] = useState<PlayerLive>(() => ({
    waiting: live(false), score: live(emptyScore()), voices: live(0), latencyMs: live<number | null>(null), userKeys: live({}), missKeys: live({}),
  }));
  const [stageH, setStageH] = useState(480);
  const [loopA, setLoopA] = useState<number | null>(null);
  const speedRef = useRef(speed);
  speedRef.current = speed;
  const clock = useRef({ pos: startAt, at: performance.now(), playing: false, speed });
  /** The display clock: runs smoothly between engine polls. */
  const getNow = useCallback(() => {
    const c = clock.current;
    return c.playing ? c.pos + ((performance.now() - c.at) / 1000) * c.speed : c.pos;
  }, []);
  /** Until this time the poll leaves the clock alone (the engine is catching up with a click). */
  const holdUntil = useRef(0);
  /** When the user last moved the music: engine replies asked for before then are out of date. */
  const actedAt = useRef(0);
  const hold = (ms: number) => {
    actedAt.current = performance.now();
    holdUntil.current = actedAt.current + ms;
  };
  const scrubbing = useRef<{ wasPlaying: boolean; from: number; timer: number } | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  /** `finished` is null until the engine has answered once: a song that had ended before doesn't end again. */
  const seen = useRef({ count: 0, finished: null as boolean | null, lastPoll: performance.now(), unsaved: 0 });
  const first = song.notes[0]?.s ?? 0;

  // A new song (or the same one reopened) starts from its own position.
  useEffect(() => {
    clock.current = { ...clock.current, pos: startAt, at: performance.now(), playing: false };
    seen.current.finished = null;
  }, [song, startAt]);
  useEffect(() => setLoopA(null), [song]);

  // Practice settings, loop and tempo go to the engine whenever they change, and again each
  // time the player opens: the engine keeps its tempo from song to song, and the library's
  // previews change its practice and loop.
  useEffect(() => {
    if (!active) return;
    engine.setPractice({ left: hands === "left" || hands === "both", right: hands === "right" || hands === "both", wait: settings.wait }).catch(() => {});
    lv.score.set(emptyScore());
    seen.current.count = 0;
    run.current = choose(run.current, practising ? `${hands} ${settings.wait}` : "none", getNow(), first);
  }, [active, hands, practising, settings.wait, song, first, lv, run, getNow]);
  useEffect(() => {
    if (loop) run.current = { ...run.current, whole: false };
  }, [loop, run]);
  useEffect(() => {
    if (active) engine.setLoop(loop?.[0] ?? null, loop?.[1] ?? null).catch(() => {});
  }, [active, loop, song]);
  useEffect(() => {
    const c = clock.current;
    if (c.speed !== speed) clock.current = { pos: getNow(), at: performance.now(), playing: c.playing, speed };
    if (active) engine.setSpeed(speed).catch(() => {});
    if (playingRef.current) run.current = { ...run.current, tempo: Math.min(run.current.tempo, speed) };
  }, [active, speed, song, run, getNow]);
  const onLeaveRef = useRef(onLeave);
  onLeaveRef.current = onLeave;
  useEffect(() => {
    if (!active) return;
    return () => {
      engine.setLoop(null, null).catch(() => {});
      // The mouse wheel's timer would start the song again with nothing on screen to stop it.
      if (scrubbing.current) {
        clearTimeout(scrubbing.current.timer);
        scrubbing.current = null;
        engine.seek(getNow()).catch(() => {});
      }
      onLeaveRef.current(getNow());
    };
  }, [active, getNow]);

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
    const acc = practising ? accuracyOf(s) : null;
    const done = run.current;
    const sp = Math.min(done.tempo, speedRef.current);
    run.current = { ...NO_RUN, choice: done.choice };
    if (done.whole) onProgressRef.current((p) => withRun(p, done, acc, hands === "both" && !settings.wait));
    if (acc != null) {
      const grade = acc >= 0.95 ? say("Superb") : acc >= 0.85 ? say("Well played") : acc >= 0.7 ? say("Getting there") : say("Keep at it");
      toast({ tone: acc >= 0.85 ? "good" : "info", title: `${grade} · ${percent(acc, 1)}`, message: say("{perfect} perfect, {good} good, {missed} missed, {wrong} wrong · best streak {streak} · {tempo} tempo", { perfect: s.perfect, good: s.good, missed: s.missed, wrong: s.wrong, streak: s.bestStreak, tempo: percent(sp) }) }, 9000);
    }
  }, [practising, hands, settings.wait, run, toast]);
  const finishRef = useRef(finish);
  finishRef.current = finish;

  // Engine position, polled; the display clock runs smoothly in between. Each poll waits for
  // the last reply, so slow replies never pile up.
  useEffect(() => {
    if (!active) return;
    let alive = true, timer = 0;
    const poll = async () => {
      const asked = performance.now();
      try {
        const s = await engine.status();
        if (!alive) return;
        const c = clock.current;
        const t = performance.now();
        if (s.playing) seen.current.unsaved += (t - seen.current.lastPoll) / 1000;
        seen.current.lastPoll = t;
        lv.voices.set(s.voices);
        if (s.bufferFrames && s.sampleRate) lv.latencyMs.set((s.bufferFrames / s.sampleRate) * 1000);
        const old = lv.score.get();
        if (old.count !== s.score.count || old.streak !== s.score.streak || old.missed !== s.score.missed) lv.score.set(s.score);
        // While the user scrubs, or just after a click, the screen leads and the engine follows;
        // a reply asked for before the click is about the old position.
        if (scrubbing.current || t < holdUntil.current || asked < actedAt.current) return;
        const predicted = c.playing ? c.pos + ((t - c.at) / 1000) * c.speed : c.pos;
        // While waiting the engine holds still; follow it exactly.
        const run = s.playing && !s.waiting;
        const drift = s.position - predicted;
        if (run !== c.playing || Math.abs(drift) > 0.15) clock.current = { ...c, pos: s.position, at: t, playing: run };
        // Small differences are eased out rather than jumped, so the notes never stutter.
        else if (run && Math.abs(drift) > 0.008) clock.current = { ...c, pos: predicted + drift * 0.25, at: t };
        if (s.playing !== playingRef.current) setPlaying(s.playing);
        lv.waiting.set(s.waiting);
        if (seen.current.finished === null) seen.current.count = s.score.count;
        if (s.score.count !== seen.current.count) {
          seen.current.count = s.score.count;
          if (s.score.last === "wrong") {
            const k = s.score.lastKey;
            lv.missKeys.set({ ...lv.missKeys.get(), [k]: "miss" });
            setTimeout(() => { const m = { ...lv.missKeys.get() }; delete m[k]; lv.missKeys.set(m); }, 320);
          }
        }
        if (s.finished && seen.current.finished === false) finishRef.current(s.score);
        seen.current.finished = s.finished;
      } catch {
        /* engine unavailable: shown in the status line */
      } finally {
        // Paused, little changes, and the page itself knows what it asked for.
        if (alive) timer = window.setTimeout(poll, playingRef.current ? 60 : 250);
      }
    };
    poll();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [active, lv]);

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
    const n = { ...lv.userKeys.get() };
    if (velocity > 0) n[key] = "right";
    else delete n[key];
    lv.userKeys.set(n);
  }), [lv]);

  const setClock = (pos: number, playingNow = clock.current.playing) => {
    clock.current = { ...clock.current, pos, at: performance.now(), playing: playingNow };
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
    const next = pressPlay(run.current, pos, first, speedRef.current, !!loop);
    run.current = next.run;
    const afresh = practising && next.fresh;
    if (afresh) seen.current.count = 0;
    (async () => {
      if (restart) await engine.seek(pos);
      if (afresh) await engine.resetScore();
      await engine.play();
    })().catch(() => {});
  }, [song, first, leadIn, practising, loop, run, getNow]);

  // Playing along on a MIDI keyboard isn't input to Windows: without this the screen would go
  // dark in the middle of a song.
  useEffect(() => {
    // (On a phone Android does it, see below.)
    if (!active || !playing || isPhone || !navigator.wakeLock) return;
    let lock: WakeLockSentinel | null = null, gone = false;
    const hold = () => {
      if (gone || document.visibilityState !== "visible") return;
      navigator.wakeLock.request("screen").then((l) => {
        if (gone) void l.release();
        else lock = l;
      }).catch(() => {});
    };
    hold();
    // Windows takes it back when Kanade is minimised.
    document.addEventListener("visibilitychange", hold);
    return () => {
      gone = true;
      document.removeEventListener("visibilitychange", hold);
      lock?.release().catch(() => {});
    };
  }, [active, playing]);

  // On a phone the screen stays on while the song plays, waiting for a key included, and a while after.
  const [awake] = useState(() => (bridge ? stayAwake((on) => bridge!.awake(on)) : null));
  useEffect(() => {
    if (active) awake?.playing(playing);
  }, [active, playing, awake]);
  useEffect(() => (active && awake ? () => awake.stop() : undefined), [active, awake]);

  const clampPos = useCallback((t: number) => Math.max(-leadIn, Math.min(song.duration, t)), [leadIn, song]);
  /** The music goes to another place: does the run through the song still count? */
  const jumped = useCallback((from: number, to: number, playing: boolean) => {
    const next = jump(run.current, from, to, first, speedRef.current, !!loop, playing);
    run.current = next.run;
    if (!practising || !next.fresh) return;
    seen.current.count = 0;
    engine.resetScore().catch(() => {});
  }, [first, loop, practising, run]);
  const seekTo = useCallback((t: number) => {
    const pos = clampPos(t);
    jumped(getNow(), pos, playingRef.current);
    setClock(pos);
    hold(350);
    engine.seek(pos).catch(() => {});
  }, [clampPos, jumped, getNow]);

  // Dragging the notes, the seek bar or the mouse wheel: playback pauses while the
  // music moves under the cursor, then carries on from wherever it was left.
  const scrub = useMemo<Scrub>(() => {
    const api: Scrub = {
      begin() {
        if (scrubbing.current) return;
        const was = playingRef.current, from = getNow();
        scrubbing.current = { wasPlaying: was, from, timer: 0 };
        if (was) {
          setClock(from, false);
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
        jumped(st.from, pos, st.wasPlaying);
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
  }, [getNow, clampPos, jumped]);

  // The clock switches at once; the engine hears of it as the app passes the new tempo back.
  const changeSpeed = useCallback((x: number) => {
    const v = Math.round(Math.max(0.25, Math.min(2, x)) * 100) / 100;
    clock.current = { pos: getNow(), at: performance.now(), playing: clock.current.playing, speed: v };
    onSpeed(v);
  }, [getNow, onSpeed]);

  /** First press sets A, the second sets B and starts the loop, the third clears it. */
  const cycleLoop = useCallback(() => {
    const pos = Math.max(0, getNow());
    if (loop) {
      onLoop(null);
      setLoopA(null);
    } else if (loopA == null) {
      setLoopA(pos);
    } else {
      const [a, b] = [Math.min(loopA, pos), Math.max(loopA, pos)];
      setLoopA(null);
      if (b - a >= 0.5) {
        onLoop([a, b]);
        seekTo(a);
      } else toast({ tone: "warn", title: say("That loop is too short"), message: say("Set A and B at least half a second apart.") });
    }
  }, [loop, loopA, onLoop, seekTo, toast, getNow]);

  const press = useCallback((k: number, vel: number) => {
    engine.noteOn(k, vel).catch(() => {});
    lv.userKeys.set({ ...lv.userKeys.get(), [k]: "right" });
  }, [lv]);
  const release = useCallback((k: number) => {
    engine.noteOff(k).catch(() => {});
    const n = { ...lv.userKeys.get() };
    delete n[k];
    lv.userKeys.set(n);
  }, [lv]);

  const octave = useRef(0);
  /** Computer keys held down, each with the note it started (the octave may change meanwhile). */
  const held = useRef(new Map<string, number>());
  // The latest handler, so the listeners are added once rather than on every change.
  const onKey = useRef<(e: KeyboardEvent) => void>(() => {});
  onKey.current = (e) => {
    if (typingIn(e.target)) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.repeat && NO_REPEAT.has(e.code)) return e.preventDefault();
    if (e.code === "Escape") return e.preventDefault(), onBack();
    if (e.code === "Space") {
      e.preventDefault();
      // As the play button: nothing starts until a piano is ready.
      if (playingRef.current || piano.ready) togglePlay();
      return;
    }
    if (e.code === "Home") return e.preventDefault(), void seekTo(loop ? loop[0] : -leadIn);
    if (e.code === "ArrowLeft") return e.preventDefault(), void seekTo(getNow() - 5);
    if (e.code === "ArrowRight") return e.preventDefault(), void seekTo(getNow() + 5);
    if (e.code === "BracketLeft") return void changeSpeed(speedRef.current - 0.05);
    if (e.code === "BracketRight") return void changeSpeed(speedRef.current + 0.05);
    if (e.shiftKey) {
      if (e.code === "KeyH") return void seekTo(song.difficulty.hardestAt - 1);
      if (e.code === "KeyL") return cycleLoop();
      if (e.code === "KeyW") return update({ wait: !settings.wait });
      const hand = ({ Digit0: "none", Digit1: "left", Digit2: "right", Digit3: "both" } as Record<string, Hands>)[e.code];
      if (hand) return update({ hands: hand });
      return;
    }
    if (e.code === "KeyZ") return void (octave.current = Math.max(-3, octave.current - 1));
    if (e.code === "KeyX") return void (octave.current = Math.min(3, octave.current + 1));
    if (e.code in KEYMAP && !e.repeat && !held.current.has(e.code)) {
      const k = 60 + octave.current * 12 + KEYMAP[e.code];
      held.current.set(e.code, k);
      press(k, 90);
    }
  };
  useEffect(() => {
    if (!active) return;
    const keys = held.current;
    // Every held note is let go when the window loses the keyboard, or its keyups would never come.
    const releaseAll = () => {
      keys.forEach((k) => release(k));
      keys.clear();
    };
    const onDown = (e: KeyboardEvent) => onKey.current(e);
    const onUp = (e: KeyboardEvent) => {
      const k = keys.get(e.code);
      if (k == null) return;
      keys.delete(e.code);
      release(k);
    };
    const onHide = () => {
      if (document.visibilityState === "hidden") releaseAll();
    };
    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    window.addEventListener("blur", releaseAll);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
      window.removeEventListener("blur", releaseAll);
      document.removeEventListener("visibilitychange", onHide);
      releaseAll();
    };
  }, [active, release]);

  const [from, to] = useMemo<[number, number]>(() => (settings.fullKeyboard ? [21, 108] : fitRange(song.lowest, song.highest)), [song, settings.fullKeyboard]);
  const keyMap = useMemo(() => layout(from, to), [from, to]);
  const names = useMemo<NameOptions>(() => ({ style: settings.nameStyle, accidentals: settings.accidentals }), [settings.nameStyle, settings.accidentals]);
  const ends = useMemo(() => endsBefore(song.notes), [song]);

  // On a phone the notes have the whole screen: the bars lie over them, and go as soon as the song plays. A small
  // button at the top brings them back for a moment; a touch on the notes doesn't, as that happens while playing.
  const [bars, setBars] = useState(true);
  const playingNow = useRef(playing);
  playingNow.current = playing;
  const barsTimer = useRef(0);
  const showBars = useCallback((on: boolean) => {
    clearTimeout(barsTimer.current);
    setBars(on);
    if (on && playingNow.current) barsTimer.current = window.setTimeout(() => setBars(false), 4000);
  }, []);
  // They stay for as long as a finger is on them, and while the note names' panel is open.
  const [namesOpen, setNamesOpen] = useState(false);
  const letGoOfBars = useRef<(() => void) | null>(null);
  const holdBars = useCallback(() => {
    letGoOfBars.current?.();
    clearTimeout(barsTimer.current);
    setBars(true);
    const done = () => { letGoOfBars.current?.(); showBars(true); };
    letGoOfBars.current = () => {
      window.removeEventListener("pointerup", done, true);
      window.removeEventListener("pointercancel", done, true);
      letGoOfBars.current = null;
    };
    window.addEventListener("pointerup", done, true);
    window.addEventListener("pointercancel", done, true);
  }, [showBars]);
  useEffect(() => () => { clearTimeout(barsTimer.current); letGoOfBars.current?.(); }, []);
  useEffect(() => { if (isPhone) showBars(!playing); }, [playing, showBars]);
  const barsShown = !isPhone || bars || namesOpen;
  const tapped = useRef<{ x: number; y: number; at: number } | null>(null);
  const onStageTap = !isPhone ? undefined : (e: React.PointerEvent) => {
    if ((e.target as Element).closest(".keys")) return;
    if (e.type === "pointerdown") tapped.current = { x: e.clientX, y: e.clientY, at: performance.now() };
    else if (tapped.current) {
      const t = tapped.current;
      tapped.current = null;
      if (playing && Math.hypot(e.clientX - t.x, e.clientY - t.y) < 10 && performance.now() - t.at < 400) showBars(false);
    }
  };

  const keyH = isPhone ? Math.round(Math.min(170, Math.max(96, stageH * 0.36))) : Math.round(Math.min(150, Math.max(96, stageH * 0.2)));
  const laneH = Math.max(120, stageH - keyH);
  const windowSec = visibleSongSeconds(settings.window, speed);
  // The count sits in its own margin left of the lanes, so it never covers a falling note. The margin stays
  // whenever the count-in is switched on, so the lanes don't jump sideways when the tempo crosses 50 %.
  const countOn = settings.silentCount;
  const cueOn = countOn && speed <= 0.5;
  const counter = useRef<HTMLSpanElement>(null);
  const current = piano.instruments.find((i) => i.id === (piano.ready ?? piano.selected));
  const d = song.difficulty;
  const hardPct = (d.hardestAt / song.duration) * 100;

  return (
    <div className={"player" + (barsShown ? "" : " is-clear")}>
      <header className="topbar" onPointerDownCapture={isPhone ? holdBars : undefined}>
        <div className="topbar-left">
          <button className="back" onClick={onBack} aria-label={say("Back to the library (Esc)")}>
            <K.Icon name="chevron-right" size={18} />
            <span>{say("Library")}</span>
          </button>
        </div>
        <div className="topbar-song">
          <div className="song-title" role="heading" aria-level={1} tabIndex={-1}>{song.title}</div>
          <div className="song-sub kd-muted">
            {song.subtitle ? <span className="song-subtitle">{song.subtitle}</span> : null}<i className="apart"> </i>
            <span className={`lvl lvl-${d.level}`}>{LEVELS[d.level]}</span><i className="apart"> </i>
            <span>{say("{n} BPM", { n: Math.round(song.bpm * speed) })} · {tn("{n} notes", song.noteCount, { one: "{n} note" })} · {fmtTime(song.duration)}</span>
          </div>
        </div>
        <div className="topbar-actions">
          {isPhone ? (piano.loading ? <span className="piano-state is-loading" aria-live="polite">{say("Getting the piano ready…")}</span> : null) : <div className="piano-pick" title={current ? `${td(current.detail)}\n${current.credit}` : undefined}>
            <K.SegmentedControl
              size="sm"
              label={say("Piano")}
              value={piano.selected}
              onChange={(v: string) => piano.load(v)}
              options={piano.instruments.filter((i) => i.available).map((i) => ({ value: i.id, label: SHORT_NAMES[i.id] ?? i.name }))}
            />
            <span className={"piano-state" + (piano.loading ? " is-loading" : piano.ready ? " is-ready" : "")} aria-live="polite">
              {piano.loading ? say("Loading…") : piano.ready ? say("Ready") : ""}
            </span>
          </div>}
          <K.IconButton icon="heart" label={favourite ? say("Remove from favourites") : say("Add to favourites")} active={favourite} onClick={onToggleFavourite} />
          <K.IconButton icon="settings" label={say("Settings")} onClick={onSettings} />
        </div>
      </header>

      <main className={"stage" + (countOn ? " has-count" : "")} ref={stageRef} onPointerDownCapture={onStageTap} onPointerUpCapture={onStageTap}>
        {active && cueOn && playing ? <span ref={counter} className="silent-count" style={{ bottom: keyH + 12 }} aria-hidden="true" /> : null}
        <HighwayFrame waiting={lv.waiting}>
          <Highway notes={song.notes} getNow={getNow} from={from} to={to} windowSec={windowSec} height={laneH} labels={settings.labels} labelScale={settings.noteSize / 100} names={names} scrub={scrub} />
          <KeyboardStage
            active={active} counter={counter} notes={song.notes} ends={ends} from={from} to={to} keyMap={keyMap} height={keyH} getNow={getNow} practising={practising} takes={takes} speed={speed} lv={lv}
            effect={settings.effects ? settings.effect : "off"} intensity={settings.intensity} labels={settings.labels} scale={settings.noteSize / 100} names={names} press={press} release={release}
          />
        </HighwayFrame>
        {practising ? (
          <div className="hud-wrap" key={hands + String(settings.wait)}>
            <PracticeHud score={lv.score} />
          </div>
        ) : null}
        <WaitingBanner waiting={lv.waiting} bottom={keyH + 18} />
        {practising && !playing ? <PracticeHint score={lv.score} bottom={keyH + 18} midiDevice={midiDevice} wait={settings.wait} /> : null}
      </main>

      <footer className="transport kd-transport" onPointerDownCapture={isPhone ? holdBars : undefined}>
        <Seek active={active} duration={song.duration} getNow={getNow} hardest={d.level >= 3 && hardPct < 100 ? hardPct : null} loop={loop} loopA={loopA} scrub={scrub} />
        <div className="kd-transport-row">
          <div className="time kd-mono">
            <Clock active={active} duration={song.duration} getNow={getNow} /> <span className="kd-muted">/ {fmtTime(song.duration)}</span>
          </div>
          <div className="kd-transport-controls">
            <K.IconButton icon="skip-back" label={say("Back to the start (Home)")} onClick={() => seekTo(loop ? loop[0] : -leadIn)} />
            <K.IconButton icon="play" altIcon="pause" variant="play" label={playing ? say("Pause (Space)") : say("Play (Space)")} active={playing} onClick={togglePlay} disabled={!piano.ready} />
            <K.IconButton icon="skip-forward" label={say("Forward 5 seconds (→)")} onClick={() => seekTo(getNow() + 5)} />
          </div>
          <div className="kd-transport-right">
            <div className="practice-group" title={say("Which hands you play (Shift+0–3)")}>
              <K.SegmentedControl size="sm" label={say("Hands you play")} value={hands} onChange={(v: string) => update({ hands: v as Hands })} options={HAND_OPTIONS} />
              <K.IconButton icon="hourglass" label={settings.wait ? say("Wait for me: on (Shift+W)") : say("Wait for me: off (Shift+W)")} active={practising && settings.wait} disabled={!practising} onClick={() => update({ wait: !settings.wait })} />
              <K.IconButton icon="loop" label={loop ? say("Stop looping (Shift+L)") : loopA != null ? say("Set loop end B (Shift+L)") : say("Set loop start A (Shift+L)")} active={!!loop || loopA != null} onClick={cycleLoop} />
            </div>
            <div className="tempo" role="group" aria-label={say("Tempo")}>
              <button className="tempo-step" aria-label={say("Slower ([)")} onClick={() => changeSpeed(speed - 0.05)}>−</button>
              <button className="kd-tempo" aria-label={say("Tempo {percent}, back to {full}", { percent: percent(speed), full: percent(1) })} onClick={() => changeSpeed(1)}>
                <K.Icon name="metronome" size={16} />
                <span className="kd-mono">{percent(speed)}</span>
              </button>
              <button className="tempo-step" aria-label={say("Faster (])")} onClick={() => changeSpeed(speed + 0.05)}>+</button>
            </div>
            {/* A phone has keys for it. */}
            {isPhone ? null : <label className="volume" title={say("Volume")}>
              <K.Icon name="volume" size={18} />
              {/* Focus goes back to the song after a drag, so Space and the arrows work again. */}
              <input type="range" min={0} max={100} value={settings.volume} onChange={(e) => update({ volume: +e.target.value })} onPointerUp={(e) => e.currentTarget.blur()} aria-label={say("Volume")} style={{ "--v": settings.volume + "%" } as React.CSSProperties} />
            </label>}
            <NoteNameOptions settings={settings} update={update} onOpen={isPhone ? setNamesOpen : undefined} />
            <K.IconButton icon="keys" label={settings.fullKeyboard ? say("Fit keyboard to the song") : say("Show all 88 keys")} active={settings.fullKeyboard} onClick={() => update({ fullKeyboard: !settings.fullKeyboard })} />
          </div>
        </div>
        {isPhone ? null : <StatusLine lv={lv} audio={audio} midiDevice={midiDevice} credit={current?.credit ?? null} />}
        {isPhone ? <button className="bars-tab is-up" aria-label={say("Hide the bar")} onClick={() => showBars(false)}><K.Icon name="chevron-right" size={16} /></button> : null}
      </footer>
      {isPhone ? <button className="bars-tab is-down" aria-label={say("Show the bar")} aria-hidden={barsShown} tabIndex={barsShown ? -1 : 0} onClick={() => showBars(true)}><K.Icon name="chevron-right" size={16} /></button> : null}
    </div>
  );
}

/** The lane and keys; the hit line breathes while the song waits for the player. */
function HighwayFrame({ waiting, children }: { waiting: Live<boolean>; children: React.ReactNode }) {
  const w = useLive(waiting);
  return <div className={"kd-highway hw" + (w ? " is-waiting" : "")}>{children}</div>;
}

/**
 * The keyboard under the notes: keys the song presses, hints for the player's next chord and
 * keys the player holds. Worked out every frame, but redrawn only when they change.
 */
const KeyboardStage = memo(function KeyboardStage({ active, counter, notes, ends, from, to, keyMap, height, getNow, practising, takes, speed, lv, effect, intensity, labels, scale, names, press, release }: {
  active: boolean; counter: React.RefObject<HTMLSpanElement>; notes: SongNote[]; ends: Float64Array; from: number; to: number; keyMap: Record<number, KeyBox>; height: number; getNow: () => number;
  practising: boolean; takes: (h: 0 | 1) => boolean; speed: number; lv: PlayerLive; effect: KeyEffect | "off"; intensity: Intensity; labels: boolean; scale: number; names: NameOptions;
  press: (k: number, vel: number) => void; release: (k: number) => void;
}) {
  const userKeys = useLive(lv.userKeys);
  const missKeys = useLive(lv.missKeys);
  // In practice the player's own notes show as hints, not as keys the song presses.
  const [songKeys, setSongKeys] = useState<HandKeys>({});
  const [hints, setHints] = useState<HandKeys>({});
  useEffect(() => {
    if (!active) return;
    // (Nothing is drawn yet for these notes: keys of the song before may still be lit.)
    let raf = 0, keySig: string | null = null, hintSig: string | null = null;
    const sig = (r: Record<number, string>) => Object.keys(r).map((k) => k + r[+k]).join(",");
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const t = getNow();
      const cue = counter.current;
      if (cue) {
        const digit = !lv.waiting.get() && notes.length ? countIn(notes[0].s, t, speed) : "";
        if (cue.textContent !== digit) cue.textContent = digit;
      }
      const keys = soundingKeys(notes, ends, t, practising ? takes : undefined);
      const ks = sig(keys);
      if (ks !== keySig) { keySig = ks; setSongKeys(keys); }
      const h = practising ? comingKeys(notes, t, lv.waiting.get() ? 0.05 : 0.22 * speed, takes) : {};
      const hs = sig(h);
      if (hs !== hintSig) { hintSig = hs; setHints(h); }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [active, counter, notes, ends, practising, takes, speed, getNow, lv]);
  const pressed = useMemo(() => ({ ...songKeys, ...userKeys, ...missKeys }), [songKeys, userKeys, missKeys]);

  /** The key under the mouse, or under each finger. */
  const touching = useRef(new Map<number, number | null>());
  const letGo = useCallback((id: number) => {
    const k = touching.current.get(id);
    touching.current.delete(id);
    // Another finger may still hold the same key.
    if (k != null && ![...touching.current.values()].includes(k)) release(k);
  }, [release]);
  useEffect(() => {
    const all = touching.current;
    return () => [...all.keys()].forEach(letGo);
  }, [letGo]);
  const onPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
    if (e.type === "pointerdown") captureSafely(e);
    if (e.type === "pointerup" || e.type === "pointercancel") {
      letGo(e.pointerId);
      return;
    }
    const was = touching.current.get(e.pointerId) ?? null;
    if (e.type === "pointermove" && was == null) return;
    const k = keyAt(keyMap, x, y);
    if (k === was) return;
    letGo(e.pointerId);
    touching.current.set(e.pointerId, k);
    if (k != null) press(k, Math.round(48 + Math.min(1, y / (keyMap[k].black ? 0.62 : 1)) * 72));
  };

  return (
    <div className="keys" onPointerDown={onPointer} onPointerMove={onPointer} onPointerUp={onPointer} onPointerCancel={onPointer}>
      <Keyboard low={from} high={to} pressed={pressed} hints={hints} height={height} effect={effect} intensity={intensity} labels={labels ? "none" : "c"} label={say("Piano keyboard")} />
      {labels ? <KeyNames map={keyMap} from={from} to={to} height={height} scale={scale} names={names} pressed={pressed} /> : null}
    </div>
  );
});

const HUD = {
  accuracy: say("Accuracy"), streak: say("Streak||notes in a row"), score: say("Score||points"),
  judgement: { Perfect: say("Perfect||judgement"), Good: say("Good||judgement"), Miss: say("Miss||judgement") },
  percent: (n: number) => percent(n / 100, 1), number,
};

function PracticeHud({ score }: { score: Live<Score> }) {
  const s = useLive(score);
  const acc = accuracyOf(s);
  const judgement = s.last === "perfect" ? "Perfect" : s.last === "good" ? "Good" : "Miss";
  return <K.ScoreHUD accuracy={acc != null ? acc * 100 : 100} streak={s.streak} score={s.perfect * 100 + s.good * 60} judgement={s.count > 0 ? judgement : undefined} judgeKey={s.count} words={HUD} />;
}

function WaitingBanner({ waiting, bottom }: { waiting: Live<boolean>; bottom: number }) {
  if (!useLive(waiting)) return null;
  return (
    <div className="waiting" style={{ bottom }}>
      <span className="waiting-dot" /> {say("Waiting for you · play the marked keys")}
    </div>
  );
}

/** How to start practising; gone once the first note is judged. */
function PracticeHint({ score, bottom, midiDevice, wait }: { score: Live<Score>; bottom: number; midiDevice: string | null; wait: boolean }) {
  if (useLive(score).count > 0) return null;
  return (
    <div className="practice-hint" style={{ bottom }}>
      {midiDevice ? say("Playing on {keyboard}.", { keyboard: midiDevice }) : isPhone ? say("No MIDI keyboard found: tap the keys.") : say("No MIDI keyboard found: use the mouse or keys A–K.")}{" "}
      {isPhone
        ? wait ? say("Press play to start: the song waits for each chord.") : say("Press play to start.")
        : wait ? say("Press Space to start: the song waits for each chord.") : say("Press Space to start.")}
    </div>
  );
}

function StatusLine({ lv, audio, midiDevice, credit }: { lv: PlayerLive; audio: AudioInfo | null; midiDevice: string | null; credit: string | null }) {
  const voices = useLive(lv.voices);
  const latencyMs = useLive(lv.latencyMs);
  return (
    <div className="statusline kd-mono kd-muted">
      {audio?.available ? (
        <>
          <span>{audio.device}</span><i className="apart"> </i>
          <span>{say("{n} kHz", { n: decimal(audio.sampleRate / 1000) })}</span><i className="apart"> </i>
          {latencyMs != null ? <span className={latencyMs < 12 ? "kd-good" : latencyMs > 25 ? "warn" : ""}>{say("{ms} ms buffer", { ms: decimal(latencyMs) })}</span> : null}<i className="apart"> </i>
          <span>{tn("{n} voices", voices, { one: "{n} voice" })}</span><i className="apart"> </i>
          <span className={midiDevice ? "kd-good" : ""}>{midiDevice ? `MIDI: ${midiDevice}` : say("No MIDI keyboard")}</span><i className="apart"> </i>
          {credit ? <span className="credit">{credit}</span> : null}
        </>
      ) : (
        <span className="warn">{audio?.error ? say("Audio output unavailable: {error}", { error: td(audio.error) }) : say("Audio output unavailable")}</span>
      )}
    </div>
  );
}

/** Where the song is, to the second; redraws itself once a second while it plays. */
function Clock({ active, duration, getNow }: { active: boolean; duration: number; getNow: () => number }) {
  const at = useCallback(() => Math.floor(Math.max(0, Math.min(duration, getNow()))), [duration, getNow]);
  const [sec, setSec] = useState(at);
  useEffect(() => {
    setSec(at());
    if (!active) return;
    const id = setInterval(() => setSec(at()), 100);
    return () => clearInterval(id);
  }, [active, at]);
  return <>{fmtTime(sec)}</>;
}

function Seek({ active, duration, getNow, hardest, loop, loopA, scrub }: {
  active: boolean; duration: number; getNow: () => number; hardest: number | null; loop: [number, number] | null; loopA: number | null; scrub: Scrub;
}) {
  // While dragging, the thumb follows the pointer and the notes follow the thumb.
  const [dragging, setDragging] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const fill = useRef<HTMLSpanElement>(null);
  const thumb = useRef<HTMLSpanElement>(null);
  /** Moves the thumb and fill directly: they follow the music without a React render. */
  const place = useCallback((t: number) => {
    const pct = (duration ? Math.max(0, Math.min(duration, t)) / duration : 0) * 100 + "%";
    if (fill.current) fill.current.style.width = pct;
    if (thumb.current) thumb.current.style.left = pct;
  }, [duration]);

  useLayoutEffect(() => {
    if (dragging) return;
    let raf = 0, shown = NaN, sec = NaN;
    const tick = () => {
      const t = Math.max(0, Math.min(duration, getNow()));
      if (!(Math.abs(t - shown) < 0.04)) {
        shown = t;
        place(t);
        if (Math.floor(t) !== sec && box.current) {
          sec = Math.floor(t);
          box.current.setAttribute("aria-valuenow", String(Math.round(t)));
          box.current.setAttribute("aria-valuetext", say("{at} of {length}", { at: fmtTime(t), length: fmtTime(duration) }));
        }
      }
      if (active) raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [active, dragging, duration, getNow, place]);

  const at = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * duration;
  };
  const p = (t: number) => (t / Math.max(duration, 1)) * 100;
  const end = () => {
    if (!dragging) return;
    setDragging(false);
    scrub.end();
  };
  return (
    <div
      ref={box}
      className={"kd-seek" + (dragging ? " is-dragging" : "")}
      role="slider"
      tabIndex={0}
      aria-label={say("Position||in the song")}
      aria-valuemin={0}
      aria-valuemax={Math.round(duration)}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        captureSafely(e);
        const t = at(e);
        setDragging(true);
        place(t);
        scrub.begin();
        scrub.move(t);
      }}
      onPointerMove={(e) => {
        if (!dragging) return;
        const t = at(e);
        place(t);
        scrub.move(t);
      }}
      onPointerUp={end}
      onPointerCancel={end}
    >
      <div className="kd-seek-track">
        {hardest != null ? <span className="seek-hard" style={{ left: hardest + "%", width: Math.max(0.8, p(4)) + "%" }} title={say("Hardest passage (Shift+H)")} /> : null}
        {loop ? <span className="seek-loop" style={{ left: p(loop[0]) + "%", width: p(loop[1] - loop[0]) + "%" }}><b>A</b><b>B</b></span> : null}
        {loopA != null ? <span className="seek-a" style={{ left: p(loopA) + "%" }}><b>A</b></span> : null}
        <span className="kd-seek-fill" ref={fill} />
        <span className="kd-seek-thumb" ref={thumb} />
      </div>
    </div>
  );
}

/** Keeps a drag going outside the element; a pointer that has already gone is fine. */
function captureSafely(e: React.PointerEvent<HTMLElement>) {
  try {
    e.currentTarget.setPointerCapture(e.pointerId);
  } catch {
    /* nothing to capture */
  }
}
