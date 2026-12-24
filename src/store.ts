// Settings and history kept in localStorage under "kanade.*".
import { bridge, isPhone } from "./phone";
import { useCallback, useState } from "react";
import { LANGUAGES, t, type Lang } from "./words";

/** Checks a stored value: returns it (or a tidied copy) if it has the right shape, else undefined. */
export type Check<T> = (v: unknown) => T | undefined;

/** By default a stored value must be the same kind of thing as its fallback. */
const sameKind = <T,>(fallback: T): Check<T> => (v) => {
  if (fallback === undefined || fallback === null) return v as T;
  if (Array.isArray(fallback)) return Array.isArray(v) ? (v as T) : undefined;
  if (typeof fallback === "number") return typeof v === "number" && Number.isFinite(v) ? (v as T) : undefined;
  if (typeof fallback === "object") return isObject(v) ? (v as T) : undefined;
  return typeof v === typeof fallback ? (v as T) : undefined;
};
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** A stored value; anything missing, unreadable or of the wrong shape gives the fallback. */
export const stored = <T,>(key: string, fallback: T, check: Check<T> = sameKind(fallback)): T => {
  try {
    const v = localStorage.getItem("kanade." + key);
    return v == null ? fallback : check(JSON.parse(v)) ?? fallback;
  } catch {
    return fallback;
  }
};
export const store = (key: string, v: unknown) => {
  try {
    localStorage.setItem("kanade." + key, JSON.stringify(v));
  } catch {
    /* storage full or blocked: the app carries on with what it has in memory */
  }
};

/** Clears Kanade's own keys (and nothing else on the page's storage). */
export function resetStored() {
  for (let i = localStorage.length - 1; i >= 0; i--) {
    const k = localStorage.key(i);
    if (k?.startsWith("kanade.")) localStorage.removeItem(k);
  }
}

/** useState that survives restarts. */
export function useStored<T>(key: string, fallback: T, check?: Check<T>): [T, (v: T | ((old: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => stored(key, fallback, check));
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
  silentCount: boolean;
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
  /** "system" is the language of Windows, or of the phone. */
  language: "system" | Lang;
}

export type Hands = "none" | "left" | "right" | "both";

export const DEFAULTS: Settings = {
  theme: "noir", piano: "accurate-salamander", volume: 80, folders: [], effects: true, effect: "bloom", intensity: "normal",
  labels: true, fullKeyboard: true, leadIn: 2, silentCount: false, window: 3.2, hands: "none", wait: true, checkUpdates: true, noteSize: 100,
  nameStyle: "letters", accidentals: "mixed", language: "system",
};

/** A phone's keyboard is small: there the keys fit the song unless asked for all 88. */
if (isPhone) DEFAULTS.fullKeyboard = false;

const oneOf = <T extends string>(...values: T[]) => (v: unknown): T | undefined => (values.includes(v as T) ? (v as T) : undefined);
const num = (lo: number, hi: number) => (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : undefined);
const bool = (v: unknown) => (typeof v === "boolean" ? v : undefined);
const text = (v: unknown) => (typeof v === "string" ? v : undefined);

/** What each setting may hold; a value that doesn't fit falls back to its default on its own. */
const SETTING_CHECKS: { [K in keyof Settings]: (v: unknown) => Settings[K] | undefined } = {
  theme: (v) => (THEMES.some((t) => t.id === v) ? (v as string) : undefined),
  piano: text,
  volume: num(0, 100),
  folders: (v) => (Array.isArray(v) ? v.filter((f): f is string => typeof f === "string") : undefined),
  effects: bool,
  effect: oneOf<KeyEffect>("bloom", "ripple", "rise"),
  intensity: oneOf<Intensity>("subtle", "normal", "vivid"),
  labels: bool,
  fullKeyboard: bool,
  leadIn: num(0, 5),
  silentCount: bool,
  window: num(1.2, 6),
  hands: oneOf<Hands>("none", "left", "right", "both"),
  wait: bool,
  checkUpdates: bool,
  noteSize: num(70, 200),
  nameStyle: oneOf<NameStyle>("letters", "solfege"),
  accidentals: oneOf<Accidentals>("mixed", "sharps", "flats"),
  language: oneOf<Settings["language"]>("system", ...LANGUAGES.map((l) => l.id)),
};

export function loadSettings(): Settings {
  // Earlier versions stored these one key at a time.
  const legacy: Record<string, unknown> = {};
  for (const k of ["theme", "piano", "volume", "effects", "labels", "fullKeyboard"] as const) {
    const v = stored<unknown>(k, undefined);
    if (v !== undefined) legacy[k] = v;
  }
  const raw: Record<string, unknown> = { ...legacy, ...stored<Record<string, unknown>>("settings", {}) };
  const merged = { ...DEFAULTS };
  for (const k of Object.keys(DEFAULTS) as (keyof Settings)[]) {
    const v = SETTING_CHECKS[k](raw[k]);
    if (v !== undefined) (merged as Record<string, unknown>)[k] = v;
  }
  // Version 2 turned on all 88 keys and note names for everyone, once; after that the
  // player's own choice stands.
  if (stored<number>("settingsVersion", 1) < 2) {
    merged.fullKeyboard = !isPhone;
    merged.labels = true;
    store("settings", merged);
    store("settingsVersion", 2);
  }
  // A phone has one folder, Kanade's own, and its place may change with the phone.
  if (bridge) merged.folders = [bridge.songsFolder()];
  return merged;
}

export interface Recent { path: string; at: number }

/** Favourites: song paths. */
export const checkPaths: Check<string[]> = (v) => (Array.isArray(v) ? v.filter((p): p is string => typeof p === "string") : undefined);
/** Recently played songs, newest first. */
export const checkRecents: Check<Recent[]> = (v) =>
  Array.isArray(v) ? v.filter((r): r is Recent => isObject(r) && typeof r.path === "string" && typeof r.at === "number") : undefined;

export const THEMES = [
  { id: "noir", name: "Noir", description: t("Black and gold") },
  { id: "ivory", name: "Ivory", description: t("White and gold") },
  { id: "amethyst", name: "Amethyst", description: t("White, gold and purple") },
  { id: "velvet", name: "Velvet", description: t("Deep plum and brass") },
  { id: "rosewood", name: "Rosewood", description: t("Warm wood and cream") },
] as const;

export const LEVELS = ["", t("Beginner||level"), t("Easy||level"), t("Intermediate||level"), t("Advanced||level"), t("Virtuoso||level")];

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

/** Progress per song; an entry with odd fields keeps what it can and starts the rest afresh. */
export const checkProgress: Check<ProgressMap> = (v) => {
  if (!isObject(v)) return undefined;
  const n = (x: unknown, f: number) => (typeof x === "number" && Number.isFinite(x) ? x : f);
  const orNull = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : null);
  const out: ProgressMap = {};
  for (const [path, p] of Object.entries(v)) {
    if (!isObject(p)) continue;
    out[path] = {
      plays: n(p.plays, 0), seconds: n(p.seconds, 0), lastAt: n(p.lastAt, 0), completions: n(p.completions, 0),
      bestAccuracy: orNull(p.bestAccuracy), bestSpeed: orNull(p.bestSpeed), mastered: p.mastered === true,
    };
  }
  return out;
};

export function fmtDuration(seconds: number) {
  const m = Math.round(seconds / 60);
  if (m < 1) return t("under a minute");
  if (m < 60) return t("{m} min", { m });
  return t("{h} h {m} min", { h: Math.floor(m / 60), m: m % 60 });
}
