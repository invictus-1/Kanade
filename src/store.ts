// Settings and history kept in localStorage under "kanade.*".
import { useCallback, useState } from "react";

export const stored = <T,>(key: string, fallback: T): T => {
  try {
    const v = localStorage.getItem("kanade." + key);
    return v == null ? fallback : (JSON.parse(v) as T);
  } catch {
    return fallback;
  }
};
export const store = (key: string, v: unknown) => localStorage.setItem("kanade." + key, JSON.stringify(v));

/** useState that survives restarts. */
export function useStored<T>(key: string, fallback: T): [T, (v: T | ((old: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => stored(key, fallback));
  const set = useCallback(
    (v: T | ((old: T) => T)) =>
      setValue((old) => {
        const next = typeof v === "function" ? (v as (o: T) => T)(old) : v;
        store(key, next);
        return next;
      }),
    [key],
  );
  return [value, set];
}

import type { Accidentals, NameStyle } from "./noteNames";

export type KeyEffect = "bloom" | "ripple" | "rise";
export type Intensity = "subtle" | "normal" | "vivid";

export interface Settings {
  theme: string;
  piano: string;
  /** 0–100; 80 is 0 dB. */
  volume: number;
  folders: string[];
  effects: boolean;
  effect: KeyEffect;
  intensity: Intensity;
  labels: boolean;
  fullKeyboard: boolean;
  /** Seconds of falling notes before bar one. */
  leadIn: number;
  /** Seconds of music visible above the keyboard at 100% tempo. */
  window: number;
  /** Which hands the player takes in the player screen. */
  hands: Hands;
  /** Wait for the player at each chord. */
  wait: boolean;
  /** Look for a newer release on GitHub when Kanade starts (at most once a day). */
  checkUpdates: boolean;
  /** Size of the note names on the falling notes and keys, in percent. */
  noteSize: number;
  /** Letter names (C D E) or fixed-do solfège (Do Re Mi). */
  nameStyle: NameStyle;
  /** How the black keys are spelt. */
  accidentals: Accidentals;
}

export type Hands = "none" | "left" | "right" | "both";

export const DEFAULTS: Settings = {
  theme: "noir", piano: "accurate-salamander", volume: 80, folders: [], effects: true, effect: "bloom", intensity: "normal",
  labels: true, fullKeyboard: true, leadIn: 2, window: 3.2, hands: "none", wait: true, checkUpdates: true, noteSize: 100,
  nameStyle: "letters", accidentals: "mixed",
};

export function loadSettings(): Settings {
  // Earlier versions stored these one key at a time.
  const legacy: Partial<Settings> = {};
  for (const k of ["theme", "piano", "volume", "effects", "labels", "fullKeyboard"] as const) {
    const v = stored<unknown>(k, undefined);
    if (v !== undefined) (legacy as Record<string, unknown>)[k] = v;
  }
  const merged = { ...DEFAULTS, ...legacy, ...stored<Partial<Settings>>("settings", {}) };
  // Version 2 turned on all 88 keys and note names for everyone, once; after that the
  // player's own choice stands.
  if (stored<number>("settingsVersion", 1) < 2) {
    merged.fullKeyboard = true;
    merged.labels = true;
    store("settings", merged);
    store("settingsVersion", 2);
  }
  return merged;
}

export interface Recent { path: string; at: number }

export const THEMES = [
  { id: "noir", name: "Noir", description: "Black and gold" },
  { id: "ivory", name: "Ivory", description: "White and gold" },
  { id: "amethyst", name: "Amethyst", description: "White, gold and purple" },
  { id: "velvet", name: "Velvet", description: "Deep plum and brass" },
  { id: "rosewood", name: "Rosewood", description: "Warm wood and cream" },
] as const;

export const LEVELS = ["", "Beginner", "Easy", "Intermediate", "Advanced", "Virtuoso"] as const;

/** What the player has done with one song. */
export interface SongProgress {
  plays: number;
  /** Seconds spent with the song playing. */
  seconds: number;
  lastAt: number;
  /** Times played to the end. */
  completions: number;
  /** Best accuracy (0–1) of a practice run to the end, any tempo. */
  bestAccuracy: number | null;
  /** Fastest tempo (1 = written) finished with at least 90% accuracy. */
  bestSpeed: number | null;
  /** True once played to the end with both hands, at full tempo, without waiting, at 95% or better. */
  mastered: boolean;
}
export type ProgressMap = Record<string, SongProgress>;
export const NEW_PROGRESS: SongProgress = { plays: 0, seconds: 0, lastAt: 0, completions: 0, bestAccuracy: null, bestSpeed: null, mastered: false };

export function fmtDuration(seconds: number) {
  const m = Math.round(seconds / 60);
  if (m < 1) return "under a minute";
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}
