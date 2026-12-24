import { t as say } from "./words";
import { memo, useEffect, useMemo, useRef } from "react";
import type { SongNote } from "./engine";
import { layout } from "./keys";
import { isPhone } from "./phone";
import { whenChanged } from "./quiet";
import { DEFAULT_NAMES, noteName, type NameOptions } from "./noteNames";

/** Index of the first note that starts at or after `t` (notes sorted by start). */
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
 * The latest end time among each note and all before it. It never goes down, so the first
 * note still sounding at `t` is found by halving, however long the song's longest note is.
 */
export function endsBefore(notes: SongNote[]): Float64Array {
  const out = new Float64Array(notes.length);
  let m = -Infinity;
  notes.forEach((n, i) => (out[i] = m = Math.max(m, n.s + n.d)));
  return out;
}

/** Index of the first note that could still be sounding at `t`; `ends` from endsBefore. */
export function firstSounding(ends: Float64Array, t: number) {
  let lo = 0, hi = ends.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ends[mid] <= t) lo = mid + 1;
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

/**
 * Soft glows that look like canvas shadowBlur but cost three image copies each. A box of the
 * note's width is blurred once into a small picture (per colour and width; a keyboard has only
 * a couple of widths), then drawn in three pieces: the top and bottom as they are and the middle
 * stretched to the note's height. On a note too short for both ends, each is cut off where they
 * meet. `blur` is the shadowBlur it stands in for, in device pixels.
 */
export function glowPainter(g: CanvasRenderingContext2D, blur: number) {
  const reach = Math.ceil(blur * 1.7);
  const pictures = new Map<string, HTMLCanvasElement>();
  // A tall box, so the middle row has the glow of a long note and the ends that of its ends.
  const picture = (col: string, w: number, r: number) => {
    const c = document.createElement("canvas");
    c.width = w + 2 * reach;
    c.height = 6 * reach;
    const p = c.getContext("2d")!;
    p.fillStyle = p.shadowColor = col;
    p.shadowBlur = blur;
    p.beginPath();
    p.roundRect(reach, reach, w, 4 * reach, Math.min(r, w / 2));
    p.fill();
    return c;
  };
  /** A glow round the box, in drawing units of `unit` device pixels; corners of `radius` units. */
  return (col: string, x: number, y: number, w: number, h: number, unit = 1, radius = 4) => {
    const wp = Math.max(1, Math.round(w * unit)), r = Math.round(radius * unit), key = col + "|" + wp + "|" + r;
    let img = pictures.get(key);
    if (!img) pictures.set(key, (img = picture(col, wp, r)));
    const m = reach / unit, ox = x - m, ow = w + 2 * m, oy = y - m, oh = h + 2 * m;
    if (h <= 0) return;
    if (h < 2 * m) {
      // They meet on a whole pixel, so no seam shows. The shorter the box, the fainter its shadow.
      const alpha = g.globalAlpha, cut = Math.round((y + h / 2) * unit) / unit - oy, top = cut * unit, bottom = (oh - cut) * unit;
      g.globalAlpha = alpha * (1 - (1 - h / (2 * m)) ** 5);
      g.drawImage(img, 0, 0, img.width, top, ox, oy, ow, cut);
      g.drawImage(img, 0, img.height - bottom, img.width, bottom, ox, oy + cut, ow, oh - cut);
      g.globalAlpha = alpha;
      return;
    }
    // The ends: the glow beyond the note and as far into it as the end still shows.
    const end = 2 * m;
    g.drawImage(img, 0, 0, img.width, 2 * reach, ox, oy, ow, end);
    if (oh > 2 * end) g.drawImage(img, 0, 3 * reach, img.width, 1, ox, oy + end, ow, oh - 2 * end);
    g.drawImage(img, 0, 4 * reach, img.width, 2 * reach, ox, oy + oh - end, ow, end);
  };
}

function readColours(el: Element): Colours {
  const s = getComputedStyle(el);
  const v = (n: string, f: string) => s.getPropertyValue(n).trim() || f;
  return { right: v("--note-right", "#d8b45c"), left: v("--note-left", "#7189ab"), onRight: v("--on-note-right", "#1a1408"), onLeft: v("--on-note-left", "#0b0a08"), line: v("--lane-line", "#221e18") };
}

/** The falling notes, drawn on a canvas at the display's frame rate. */
export const Highway = memo(function Highway({ notes, getNow, from, to, windowSec, height, labels, labelScale = 1, names = DEFAULT_NAMES, scrub }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const display = useMemo(() => tidyNotes(notes), [notes]);
  const ends = useMemo(() => endsBefore(display), [display]);
  const map = useMemo(() => layout(from, to), [from, to]);
  const live = useRef({ display, ends, map, from, to, windowSec, labels, labelScale, names, getNow });
  live.current = { display, ends, map, from, to, windowSec, labels, labelScale, names, getNow };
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
    // Moving the window to a screen with another scale (or zooming) changes the pixel ratio
    // without resizing the box; refit then, and listen again for the new ratio.
    let dprQuery: MediaQueryList | null = null;
    const onDpr = () => {
      fit() && paint();
      watchDpr();
    };
    const watchDpr = () => {
      dprQuery?.removeEventListener("change", onDpr);
      dprQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
      dprQuery.addEventListener("change", onDpr);
    };
    watchDpr();

    // Sounding notes glow (canvas shadowBlur 14 was the look, but far too slow every frame).
    const drawGlow = glowPainter(g, 14);

    // Every key's names and their widths, worked out when the naming or the size changes.
    let names: NameOptions | null = null, namesFs = 0;
    const full: string[] = [], short: string[] = [];
    const fullW = new Float32Array(128), shortW = new Float32Array(128);
    const nameTable = (o: NameOptions, fs: number) => {
      if (o === names && fs === namesFs) return;
      names = o;
      namesFs = fs;
      for (let k = 0; k < 128; k++) {
        full[k] = noteName(k, o, true);
        short[k] = noteName(k, o);
        fullW[k] = g.measureText(full[k]).width;
        shortW[k] = g.measureText(short[k]).width;
      }
    };

    // A picture is only drawn when it differs from the last one: a paused song costs nothing. `redo` goes up when
    // it is needed all the same: the note names' font has arrived, or Windows had taken the picture away.
    let redo = 0;
    const again = () => {
      redo++;
      names = null;
    };
    document.fonts.addEventListener("loadingdone", again);
    c.addEventListener("contextrestored", again);
    const look = whenChanged(() => {
      const L = live.current;
      return [L.getNow(), L.display, L.map, L.windowSec, L.labels, L.labelScale, L.names, colours, W, H, dpr, redo];
    }, () => paint());

    let raf = 0;
    const draw = () => {
      raf = requestAnimationFrame(draw);
      look();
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
      const font = `700 ${fs}px 'JetBrains Mono', ui-monospace, monospace`;
      g.font = font;
      g.textAlign = "center";
      g.textBaseline = "alphabetic";
      if (L.labels) nameTable(L.names, fs);
      const ns = L.display;
      for (let i = firstSounding(L.ends, now); i < ns.length; i++) {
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
        if (w <= 0) continue;
        const right = n.h === 1;
        const col = right ? colours.right : colours.left;
        const sounding = n.s <= now;
        const y = bottom - h;
        if (sounding) drawGlow(col, x, y, w, h, dpr);
        g.beginPath();
        g.roundRect(x, y, w, h, Math.min(4, w / 3));
        g.fillStyle = col;
        g.fill();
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
          const k = n.k;
          const text = fullW[k] <= w - 2 ? full[k] : shortW[k] <= w - 1 ? short[k] : null;
          g.fillStyle = right ? colours.onRight : colours.onLeft;
          if (text) g.fillText(text, x + w / 2, bottom - 3 - fs * 0.25);
          else {
            // Too wide for the note (a long name like "Sol" on a narrow key): set it a little
            // smaller rather than leave the note blank, but never too small to read.
            const small = Math.floor(fs * ((w - 1) / shortW[k]) * 10) / 10;
            if (small >= Math.max(7, fs * 0.6)) {
              g.font = `700 ${small}px 'JetBrains Mono', ui-monospace, monospace`;
              g.fillText(short[k], x + w / 2, bottom - 3 - small * 0.25);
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
      document.fonts.removeEventListener("loadingdone", again);
      c.removeEventListener("contextrestored", again);
      dprQuery?.removeEventListener("change", onDpr);
    };
  }, []);

  // Grab the notes and drag: down moves the music forward, up goes back.
  const drag = useRef<{ y: number; t: number; id: number; waiting: boolean } | null>(null);
  const onPointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.type === "pointerdown") {
      if (e.button !== 0) return;
      // One finger drags; a second one on the notes doesn't take over, or the first would never let go.
      if (drag.current && e.currentTarget.hasPointerCapture(drag.current.id)) return;
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        /* the pointer is already gone; the drag still works while it stays over the notes */
      }
      // On a phone a finger may only be tapping, for the bars: the music goes on until it moves.
      drag.current = { y: e.clientY, t: live.current.getNow(), id: e.pointerId, waiting: isPhone && e.pointerType === "touch" };
      if (!drag.current.waiting) scrubRef.current.begin();
    } else if (drag.current && e.pointerId !== drag.current.id) {
      return;
    } else if (e.type === "pointermove" && drag.current) {
      if (drag.current.waiting) {
        if (Math.abs(e.clientY - drag.current.y) < 8) return;
        drag.current = { y: e.clientY, t: live.current.getNow(), id: e.pointerId, waiting: false };
        scrubRef.current.begin();
      }
      const H = e.currentTarget.clientHeight || 1;
      scrubRef.current.move(drag.current.t + ((e.clientY - drag.current.y) / H) * live.current.windowSec);
    } else if ((e.type === "pointerup" || e.type === "pointercancel") && drag.current) {
      const moved = !drag.current.waiting;
      drag.current = null;
      if (moved) scrubRef.current.end();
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
      <canvas ref={canvas} className="hw-canvas" onPointerDown={onPointer} onPointerMove={onPointer} onPointerUp={onPointer} onPointerCancel={onPointer} aria-label={say("Falling notes: drag or scroll to move through the song")} />
      <div className="kd-hitline" />
    </div>
  );
});

/** Keys the song is holding at `now`, coloured by hand; `ends` from endsBefore; `skip` leaves out a hand's notes. */
export function soundingKeys(notes: SongNote[], ends: Float64Array, now: number, skip?: (hand: 0 | 1) => boolean) {
  const pressed: Record<number, "left" | "right"> = {};
  for (let i = firstSounding(ends, now); i < notes.length; i++) {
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
