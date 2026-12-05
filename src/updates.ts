// Keeping track of a newer Kanade between launches, so the notice isn't missed.
import type { UpdateInfo } from "./engine";
import { stored } from "./store";

/** How long between looks at GitHub, at startup or while Kanade stays open. */
export const CHECK_EVERY = 12 * 3600e3;
/** How often the "a new version is ready" notice may appear while one is waiting. */
export const NOTICE_EVERY = 12 * 3600e3;

/** True when version `a` is later than `b` (both "x.y.z"). */
export function isNewer(a: string, b: string): boolean {
  const pa = a.split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d > 0;
  }
  return false;
}

/** The update found by an earlier look, if it's still newer than this copy (it isn't once installed). */
export function waitingUpdate(): UpdateInfo | null {
  return stored<UpdateInfo | null>("updateWaiting", null, (v) => {
    const u = v as Partial<UpdateInfo> | null;
    if (!u || typeof u !== "object" || typeof u.latest !== "string" || typeof u.notes !== "string" || typeof u.page !== "string") return undefined;
    if (!isNewer(u.latest, __APP_VERSION__)) return undefined;
    return { current: __APP_VERSION__, latest: u.latest, newer: true, title: String(u.title ?? ""), notes: u.notes, page: u.page, published: String(u.published ?? ""), size: Number(u.size) || 0 };
  });
}
