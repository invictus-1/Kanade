import { memo, useMemo } from "react";
import type { SongNote } from "./engine";
import { layout } from "./keys";

interface Props {
  notes: SongNote[];
  /** Longest note duration, so the visible-window search can start early enough. */
  maxDur: number;
  now: number;
  from: number;
  to: number;
  /** Seconds of music visible above the hit line. */
  windowSec: number;
  height: number;
  labels: boolean;
}

/** Index of the first note that could still be visible at `t` (notes sorted by start). */
export function firstVisible(notes: SongNote[], t: number) {
  let lo = 0, hi = notes.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (notes[mid].s < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

const NAMES = ["C", "C♯", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B"];

const Guides = memo(function Guides({ from, to }: { from: number; to: number }) {
  const map = useMemo(() => layout(from, to), [from, to]);
  const els = [];
  for (let m = from; m <= to; m++)
    if (m % 12 === 0 || m % 12 === 5)
      els.push(<span key={m} className={"kd-guide" + (m % 12 === 0 ? " is-c" : "")} style={{ left: map[m].left + "%" }} />);
  return <>{els}</>;
});

export function Highway({ notes, maxDur, now, from, to, windowSec, height, labels }: Props) {
  const map = useMemo(() => layout(from, to), [from, to]);
  const els = [];
  const start = firstVisible(notes, now - maxDur);
  for (let i = start; i < notes.length; i++) {
    const n = notes[i];
    if (n.s > now + windowSec) break;
    if (n.s + n.d < now) continue;
    const g = map[n.k];
    if (!g) continue;
    const bottom = ((n.s - now) / windowSec) * height;
    const h = Math.max(4, (n.d / windowSec) * height);
    const vis = bottom < 0 ? h + bottom : h;
    if (vis <= 0) continue;
    const sounding = n.s <= now;
    els.push(
      <div
        key={i}
        className={`kd-note ${n.h ? "is-right" : "is-left"}${g.black ? " is-black" : ""}${sounding ? " is-sounding" : ""}`}
        style={{ left: `calc(${g.left}% + 1px)`, width: `calc(${g.width}% - 2px)`, bottom: Math.max(bottom, 0), height: vis }}
      >
        {labels && vis > 18 ? <span className="kd-note-label">{NAMES[n.k % 12]}</span> : null}
      </div>,
    );
  }
  return (
    <div className="kd-lane hw-lane" style={{ height }}>
      <Guides from={from} to={to} />
      {els}
      <div className="kd-hitline" />
    </div>
  );
}

/** Keys the song is holding at `now`, coloured by hand; `skip` leaves out a hand's notes. */
export function soundingKeys(notes: SongNote[], maxDur: number, now: number, skip?: (hand: 0 | 1) => boolean) {
  const pressed: Record<number, "left" | "right"> = {};
  for (let i = firstVisible(notes, now - maxDur); i < notes.length; i++) {
    const n = notes[i];
    if (n.s > now) break;
    if (n.s + n.d > now && !skip?.(n.h)) pressed[n.k] = n.h ? "right" : "left";
  }
  return pressed;
}

/** Keys about to be needed from the player's hands: the coming chord, as hints. */
export function comingKeys(notes: SongNote[], now: number, ahead: number, takes: (hand: 0 | 1) => boolean) {
  const hints: Record<number, "left" | "right"> = {};
  for (let i = firstVisible(notes, now - 0.03); i < notes.length; i++) {
    const n = notes[i];
    if (n.s > now + ahead) break;
    if (takes(n.h)) hints[n.k] = n.h ? "right" : "left";
  }
  return hints;
}
