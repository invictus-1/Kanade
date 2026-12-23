// A run through a song. Only a whole one counts for the song's progress: begun at or before the first note and
// played to the end without a jump forward, a loop, or another choice of hands or Wait on the way. A pause is fine.
import type { SongProgress } from "./store";

export interface Run {
  whole: boolean;
  /** The slowest tempo it was played at (1 is as written). */
  tempo: number;
  /** Not going on from where the last one was: the next Play starts a new score. */
  moved: boolean;
  /** Which hands the player takes, and whether the song waits for them. */
  choice: string;
}

export const NO_RUN: Run = { whole: false, tempo: Infinity, moved: true, choice: "" };
/** Closer than this is the same place: the screen's clock and the sound's are never quite equal. */
const SAME = 0.05;
const atStart = (at: number, first: number) => at <= first + 0.001;

/** Play is pressed. `fresh`: the score starts again. */
export function pressPlay(run: Run, at: number, first: number, tempo: number, looping: boolean): { run: Run; fresh: boolean } {
  if (atStart(at, first)) return { run: { ...run, whole: !looping, tempo, moved: false }, fresh: true };
  return { run: { ...run, whole: run.whole && !looping, tempo: run.moved ? tempo : Math.min(run.tempo, tempo), moved: false }, fresh: run.moved };
}

/** The music is moved, by a click, a key, the wheel or by dragging. */
export function jump(run: Run, from: number, to: number, first: number, tempo: number, looping: boolean, playing: boolean): { run: Run; fresh: boolean } {
  if (playing && atStart(to, first)) return pressPlay(run, to, first, tempo, looping);
  const whole = run.whole && to <= from + SAME;
  return { run: { ...run, whole, moved: run.moved || (!playing && !whole) }, fresh: false };
}

/** Other hands, or Wait on or off: the sound part clears the score. Before the first note nothing is lost. */
export function choose(run: Run, choice: string, at: number, first: number): Run {
  return run.choice === choice ? run : { ...run, choice, whole: run.whole && atStart(at, first) };
}

/** What a finished run adds to the song's progress. `accuracy` is null when nothing was judged. */
export function withRun(p: SongProgress, run: Run, accuracy: number | null, fullHands: boolean): SongProgress {
  if (!run.whole) return p;
  return {
    ...p,
    completions: p.completions + 1,
    bestAccuracy: accuracy != null ? Math.max(p.bestAccuracy ?? 0, accuracy) : p.bestAccuracy,
    bestSpeed: accuracy != null && accuracy >= 0.9 ? Math.max(p.bestSpeed ?? 0, run.tempo) : p.bestSpeed,
    mastered: p.mastered || (fullHands && run.tempo >= 1 && accuracy != null && accuracy >= 0.95),
  };
}
