import { memo, useEffect, useMemo, useRef } from "react";
import type { SongNote } from "./engine";
import { layout } from "./keys";
import { DEFAULT_NAMES, noteName, type NameOptions } from "./noteNames";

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

/**
 * Notes as drawn: a note that is struck again before it ends (common when two parts
 * share a key, or with pedalled repeats) is cut where the next one starts, so repeated
 * notes read as separate blocks instead of piling up inside each other.
 */
export function tidyNotes(notes: SongNote[]): SongNote[] {
  const out = notes.map((n) => ({ ...n }));
  const last: Record<number, SongNote> = {};
  for (const n of out) {
    const prev = last[n.k];
    if (prev && prev.s + prev.d > n.s) prev.d = Math.max(0.02, n.s - prev.s);
    last[n.k] = n;
  }
  return out;
}

export interface Scrub {
  /** The user grabbed the notes (or the seek bar): playback holds while they move it. */
  begin: () => void;
  move: (t: number) => void;
  end: () => void;
  /** Mouse-wheel scrolling through the song. */
  wheel: (seconds: number) => void;
}

interface Props {
  notes: SongNote[];
  /** The playback clock, read every frame (no React re-render needed). */
  getNow: () => number;
  from: number;
  to: number;
  /** Seconds of music visible above the hit line. */
  windowSec: number;
  height: number;
  labels: boolean;
  /** Size of the note names: 1 is 10 px. */
  labelScale?: number;
  /** How the notes are named. */
  names?: NameOptions;
  scrub: Scrub;
}

interface Colours { right: string; left: string; onRight: string; onLeft: string; line: string }

function readColours(el: Element): Colours {
  const s = getComputedStyle(el);
  const v = (n: string, f: string) => s.getPropertyValue(n).trim() || f;
  return { right: v("--note-right", "#d8b45c"), left: v("--note-left", "#7189ab"), onRight: v("--on-note-right", "#1a1408"), onLeft: v("--on-note-left", "#0b0a08"), line: v("--lane-line", "#221e18") };
}

/** The falling notes, drawn on a canvas at the display's frame rate. */
export const Highway = memo(function Highway({ notes, getNow, from, to, windowSec, height, labels, labelScale = 1, names = DEFAULT_NAMES, scrub }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const display = useMemo(() => tidyNotes(notes), [notes]);
  const maxDur = useMemo(() => display.reduce((m, n) => Math.max(m, n.d), 0), [display]);
  const map = useMemo(() => layout(from, to), [from, to]);
  const live = useRef({ display, maxDur, map, from, to, windowSec, labels, labelScale, names, getNow });
  live.current = { display, maxDur, map, from, to, windowSec, labels, labelScale, names, getNow };
  const scrubRef = useRef(scrub);
  scrubRef.current = scrub;

  useEffect(() => {
    const c = canvas.current!;
    const g = c.getContext("2d")!;
    let colours = readColours(c);
    const themeWatch = new MutationObserver(() => requestAnimationFrame(() => (colours = readColours(c))));
    themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class", "style"] });
    let W = 0, H = 0, dpr = 1;
    /** Sizes the canvas to its box; false when nothing changed (resizing clears it). */
    const fit = () => {
      const d = window.devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight;
      if (w === W && h === H && d === dpr && c.width) return false;
      dpr = d;
      W = w;
      H = h;
      c.width = Math.round(W * dpr);
      c.height = Math.round(H * dpr);
      return true;
    };
    fit();
    // Repaint straight away, so a resize never shows a blank frame.
    const ro = new ResizeObserver(() => fit() && paint());
    ro.observe(c);
    // Text widths at the current label size, measured once each.
    const widths = new Map<string, number>();
    const textW = (t: string) => {
      const k = g.font + t;
      let w = widths.get(k);
      if (w == null) widths.set(k, (w = g.measureText(t).width));
      return w;
    };

    let raf = 0;
    const draw = () => {
      raf = requestAnimationFrame(draw);
      paint();
    };
    const paint = () => {
      const L = live.current;
      const now = L.getNow();
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, W, H);

      // Guides at every C and F.
      for (let m = L.from; m <= L.to; m++) {
        const pc = m % 12;
        if (pc !== 0 && pc !== 5) continue;
        g.globalAlpha = pc === 0 ? 1 : 0.6;
        g.fillStyle = colours.line;
        g.fillRect(Math.round((L.map[m].left / 100) * W), 0, 1, H);
      }
      g.globalAlpha = 1;

      const pps = H / L.windowSec;
      const fs = Math.round(10 * L.labelScale * 10) / 10;
      g.font = `700 ${fs}px 'JetBrains Mono', ui-monospace, monospace`;
      g.textAlign = "center";
      g.textBaseline = "alphabetic";
      const ns = L.display;
      for (let i = firstVisible(ns, now - L.maxDur); i < ns.length; i++) {
        const n = ns[i];
        if (n.s > now + L.windowSec) break;
        if (n.s + n.d < now) continue;
        const box = L.map[n.k];
        if (!box) continue;
        const bottom = Math.min(H, H - (n.s - now) * pps);
        const top = H - (n.s + n.d - now) * pps;
        const h = Math.max(4, bottom - top) - 1.5; // a hair of space between repeated notes
        if (h <= 0) continue;
        const x = (box.left / 100) * W + 1, w = (box.width / 100) * W - 2;
        const right = n.h === 1;
        const col = right ? colours.right : colours.left;
        const sounding = n.s <= now;
        const y = bottom - h;
        g.beginPath();
        g.roundRect(x, y, w, h, Math.min(4, w / 3));
        if (sounding) {
          g.shadowColor = col;
          g.shadowBlur = 14;
        }
        g.fillStyle = col;
        g.fill();
        g.shadowBlur = 0;
        if (box.black) {
          g.fillStyle = "rgba(0,0,0,0.16)";
          g.fill();
        }
        // A soft top highlight and bottom shade, as on the design system's notes.
        g.fillStyle = "rgba(255,255,255,0.28)";
        g.fillRect(x + 2, y, w - 4, 1);
        if (h > 6) {
          g.fillStyle = "rgba(0,0,0,0.18)";
          g.fillRect(x + 1, bottom - 2, w - 2, 2);
        }
        if (L.labels && h >= fs + 5) {
          const full = noteName(n.k, L.names, true);
          const short = noteName(n.k, L.names);
          const text = textW(full) <= w - 2 ? full : textW(short) <= w - 1 ? short : null;
          g.fillStyle = right ? colours.onRight : colours.onLeft;
          if (text) g.fillText(text, x + w / 2, bottom - 3 - fs * 0.25);
          else {
            // Too wide for the note (a long name like "Sol" on a narrow key): set it a little
            // smaller rather than leave the note blank, but never too small to read.
            const small = Math.floor(fs * ((w - 1) / textW(short)) * 10) / 10;
            if (small >= Math.max(7, fs * 0.6)) {
              const font = g.font;
              g.font = `700 ${small}px 'JetBrains Mono', ui-monospace, monospace`;
              g.fillText(short, x + w / 2, bottom - 3 - small * 0.25);
              g.font = font;
            }
          }
        }
      }
    };
    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      themeWatch.disconnect();
    };
  }, []);

  // Grab the notes and drag: down moves the music forward, up goes back.
  const drag = useRef<{ y: number; t: number; id: number } | null>(null);
  const onPointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.type === "pointerdown") {
      if (e.button !== 0) return;
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        /* the pointer is already gone; the drag still works while it stays over the notes */
      }
      drag.current = { y: e.clientY, t: live.current.getNow(), id: e.pointerId };
      scrubRef.current.begin();
    } else if (e.type === "pointermove" && drag.current) {
      const H = e.currentTarget.clientHeight || 1;
      scrubRef.current.move(drag.current.t + ((e.clientY - drag.current.y) / H) * live.current.windowSec);
    } else if ((e.type === "pointerup" || e.type === "pointercancel") && drag.current) {
      drag.current = null;
      scrubRef.current.end();
    }
  };
  useEffect(() => {
    const c = canvas.current!;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const px = e.deltaMode === 1 ? e.deltaY * 40 : e.deltaY;
      scrubRef.current.wheel((px / (c.clientHeight || 1)) * live.current.windowSec * 0.6);
    };
    c.addEventListener("wheel", onWheel, { passive: false });
    return () => c.removeEventListener("wheel", onWheel);
  }, []);

  return (
    <div className="kd-lane hw-lane" style={{ height }}>
      <canvas ref={canvas} className="hw-canvas" onPointerDown={onPointer} onPointerMove={onPointer} onPointerUp={onPointer} onPointerCancel={onPointer} aria-label="Falling notes: drag or scroll to move through the song" />
      <div className="kd-hitline" />
    </div>
  );
});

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
