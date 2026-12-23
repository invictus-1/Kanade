// Small rules that keep Kanade from working when there is nothing to do.
import type { RootInfo } from "./engine";

/** Calls `act` only when one of the `parts` isn't what it was the last time. */
export function whenChanged(parts: () => readonly unknown[], act: () => void): () => void {
  let last: readonly unknown[] | null = null;
  return () => {
    const now = parts();
    if (last && now.every((v, i) => Object.is(v, last![i]))) return;
    last = now;
    act();
  };
}

/** Reads at once, or, while another reading (`busy`) runs, once more after it, however often it is asked. */
export function oneWaiting(busy: () => Promise<unknown> | null, read: () => Promise<void>): () => Promise<void> {
  let waiting: Promise<void> | null = null;
  const ask = (): Promise<void> => {
    const now = busy();
    if (!now) return read();
    return (waiting ??= now.then(() => {
      waiting = null;
      return ask();
    }));
  };
  return ask;
}

/** A library folder that was missing is there again (its drive was plugged in), so it isn't watched yet. */
export const cameBack = (before: RootInfo[] | undefined, now: RootInfo[]) =>
  now.some((r) => !r.missing && !!before?.some((b) => b.path === r.path && b.missing));

/** Looking for folders to suggest reads a good part of the disk: only for who is choosing folders. */
export const wantsFolders = (folders: string[], screen: string, section: string) => !folders.length || (screen === "settings" && section === "library");

/** A phone's screen stays on while the song plays, and this long after. */
const AFTER = 5 * 60e3;
export function stayAwake(keepOn: (on: boolean) => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    playing(on: boolean) {
      clearTimeout(timer);
      if (on) keepOn(true);
      else timer = setTimeout(() => keepOn(false), AFTER);
    },
    stop() {
      clearTimeout(timer);
      keepOn(false);
    },
  };
}
