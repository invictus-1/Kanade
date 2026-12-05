// Values that change many times a second (the score, keys held down, the preview's playhead),
// read only by the small components that show them, so the screen around them doesn't redraw.
import { useSyncExternalStore } from "react";

export interface Live<T> {
  get: () => T;
  set: (v: T) => void;
  subscribe: (f: () => void) => () => void;
}

export function live<T>(initial: T): Live<T> {
  let value = initial;
  const subs = new Set<() => void>();
  return {
    get: () => value,
    set: (v) => {
      if (Object.is(v, value)) return;
      value = v;
      subs.forEach((f) => f());
    },
    subscribe: (f) => {
      subs.add(f);
      return () => void subs.delete(f);
    },
  };
}

export const useLive = <T,>(v: Live<T>) => useSyncExternalStore(v.subscribe, v.get);
