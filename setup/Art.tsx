// The setup's art panel: notes of Bach's C major prelude fall onto a keyboard,
// keys light up as files arrive, and finishing sets off a shower of sparks.
import { useEffect, useMemo, useRef, useState } from "react";
import { K } from "../src/ds";

type Hand = "left" | "right";
interface FallingNote { midi: number; start: number; dur: number; hand: Hand }

export const LOW = 48;
export const HIGH = 84;
const BLACK = [0, 1, 0, 1, 0, 0, 1, 0, 1, 0, 1, 0];

/** The design system keyboard's geometry, in fractions of its width. */
function layout(from: number, to: number) {
  const whites: number[] = [];
  for (let m = from; m <= to; m++) if (!BLACK[m % 12]) whites.push(m);
  const ww = 1 / whites.length;
  const map: Record<number, { left: number; width: number; black: boolean }> = {};
  whites.forEach((k, i) => (map[k] = { left: i * ww, width: ww, black: false }));
  for (let m = from; m <= to; m++) if (BLACK[m % 12]) {
    const i = whites.indexOf(m - 1);
    map[m] = { left: (i + 1) * ww - ww * 0.31, width: ww * 0.62, black: true };
  }
  return { map, whites };
}
const GEO = layout(LOW, HIGH);

// Prelude in C, BWV 846 (public domain): each bar is one chord broken in the same figure.
const BARS = [
  [60, 64, 67, 72, 76], [60, 62, 69, 74, 77], [59, 62, 67, 74, 77], [60, 64, 67, 72, 76],
  [60, 64, 69, 76, 81], [60, 62, 66, 69, 74], [59, 62, 67, 74, 79], [59, 60, 64, 67, 72],
];
const STEP = 0.15; // seconds per sixteenth at tempo 1
const PERIOD = BARS.length * 16 * STEP;
const PRELUDE: FallingNote[] = BARS.flatMap((b, bar) => {
  const t0 = bar * 16 * STEP;
  const out: FallingNote[] = [];
  for (const half of [0, 8]) {
    out.push({ midi: b[0], start: t0 + half * STEP, dur: 8 * STEP - 0.02, hand: "left" });
    out.push({ midi: b[1], start: t0 + (half + 1) * STEP, dur: 7 * STEP - 0.02, hand: "left" });
    [2, 3, 4, 2, 3, 4].forEach((n, i) => out.push({ midi: b[n], start: t0 + (half + 2 + i) * STEP, dur: STEP * 0.92, hand: "right" }));
  }
  return out;
});

interface Spark { x: number; y: number; vx: number; vy: number; life: number; age: number; size: number; tone: 0 | 1 }

export interface ArtProps {
  /** Playback speed of the falling notes; 0 freezes them. */
  tempo: number;
  /** "fall" for installing, "rise" for uninstalling: notes leave the keys and float away. */
  direction: "fall" | "rise";
  /** 0–1: how much of the keyboard is lit by the progress sweep. */
  sweep: number;
  /** Keys held down regardless of the music (the finishing chord). */
  chord?: number[];
  /** Fades the falling notes out while true. */
  quiet?: boolean;
  /** Increment to set off a burst of sparks from the keys in `chord`. */
  burst?: number;
  theme: string;
  children?: React.ReactNode;
}

export default function Art({ tempo, direction, sweep, chord, quiet, burst = 0, theme, children }: ArtProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const live = useRef({ tempo, direction, quiet: !!quiet, chord: chord ?? [] });
  live.current = { tempo, direction, quiet: !!quiet, chord: chord ?? [] };
  const sparks = useRef<Spark[]>([]);
  const colours = useRef({ gold: "#d8b45c", royal: "#7189ab", line: "#221e18", strong: "#ecce85" });
  const [pressed, setPressed] = useState<Record<number, Hand>>({});
  const reduced = useMemo(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches, []);

  // Theme colours, read after the theme attribute has changed.
  useEffect(() => {
    const t = setTimeout(() => {
      const s = getComputedStyle(document.documentElement);
      const v = (n: string, f: string) => s.getPropertyValue(n).trim() || f;
      colours.current = { gold: v("--gold", "#d8b45c"), royal: v("--royal", "#7189ab"), line: v("--lane-line", "#221e18"), strong: v("--gold-strong", "#ecce85") };
    }, 30);
    return () => clearTimeout(t);
  }, [theme]);

  // Sparks fly up from the chord.
  useEffect(() => {
    if (!burst || reduced) return;
    const c = canvas.current;
    if (!c) return;
    const w = c.width, hitY = c.height - 2;
    const keys = live.current.chord.length ? live.current.chord : [60, 64, 67, 72];
    for (let i = 0; i < 150; i++) {
      const k = GEO.map[keys[i % keys.length]];
      const x = (k.left + k.width * Math.random()) * w;
      const a = -Math.PI / 2 + (Math.random() - 0.5) * 1.1;
      const speed = (260 + Math.random() * 520) * devicePixelRatio;
      sparks.current.push({ x, y: hitY, vx: Math.cos(a) * speed, vy: Math.sin(a) * speed, life: 1.1 + Math.random() * 1.3, age: 0, size: (1 + Math.random() * 2.2) * devicePixelRatio, tone: Math.random() < 0.8 ? 0 : 1 });
    }
  }, [burst, reduced]);

  useEffect(() => {
    const c = canvas.current!;
    const ctx = c.getContext("2d")!;
    let raf = 0, last = performance.now(), clock = 0, speed = live.current.tempo, alpha = 1, sig = "";
    const fit = () => {
      const r = c.getBoundingClientRect();
      c.width = Math.round(r.width * devicePixelRatio);
      c.height = Math.round(r.height * devicePixelRatio);
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(c);

    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const L = live.current;
      speed += ((reduced ? 0 : L.tempo) - speed) * Math.min(1, dt * 2.5);
      clock += dt * speed;
      alpha += ((L.quiet ? 0 : 1) - alpha) * Math.min(1, dt * 3);
      const { gold, royal, line, strong } = colours.current;
      const W = c.width, H = c.height, hitY = H;
      const pps = 120 * devicePixelRatio; // pixels per second of music
      ctx.clearRect(0, 0, W, H);

      // Octave lanes.
      ctx.fillStyle = line;
      for (let m = LOW; m <= HIGH; m += 12) {
        const k = GEO.map[m];
        ctx.fillRect(Math.round(k.left * W), 0, Math.max(1, devicePixelRatio), H);
      }

      // Notes.
      const down: Record<number, Hand> = {};
      const t = clock % PERIOD;
      const ahead = H / pps + 0.1;
      ctx.save();
      for (const rep of [-1, 0, 1]) {
        for (const n of PRELUDE) {
          const start = n.start + rep * PERIOD;
          const end = start + n.dur;
          const k = GEO.map[n.midi];
          const x = k.left * W + devicePixelRatio, w = k.width * W - 2 * devicePixelRatio;
          let top: number, bottom: number, fade = 1;
          if (L.direction === "fall") {
            if (end < t || start > t + ahead) continue;
            bottom = hitY - (start - t) * pps;
            top = hitY - (end - t) * pps;
            bottom = Math.min(bottom, hitY);
          } else {
            if (start > t || t - end > ahead) continue;
            bottom = hitY - Math.max(0, t - end) * pps;
            top = hitY - (t - start) * pps;
            fade = Math.max(0, 1 - (hitY - bottom) / H);
          }
          if (start <= t && t < end) down[n.midi] = n.hand;
          if (bottom - top < 1) continue;
          const col = n.hand === "right" ? gold : royal;
          ctx.globalAlpha = alpha * fade * (k.black ? 0.95 : 0.85);
          ctx.shadowColor = col;
          ctx.shadowBlur = 10 * devicePixelRatio;
          ctx.fillStyle = col;
          ctx.beginPath();
          ctx.roundRect(x, top, w, bottom - top - devicePixelRatio, 3 * devicePixelRatio);
          ctx.fill();
        }
      }
      ctx.restore();

      // The hit line breathes with the music.
      const pulse = 0.55 + 0.25 * Math.sin(now / 420);
      const g = ctx.createLinearGradient(0, 0, W, 0);
      g.addColorStop(0, "transparent");
      g.addColorStop(0.5, strong);
      g.addColorStop(1, "transparent");
      ctx.globalAlpha = pulse;
      ctx.fillStyle = g;
      ctx.fillRect(0, hitY - 2 * devicePixelRatio, W, 2 * devicePixelRatio);
      ctx.globalAlpha = 1;

      // Sparks.
      const list = sparks.current;
      for (let i = list.length - 1; i >= 0; i--) {
        const s = list[i];
        s.age += dt;
        if (s.age >= s.life) { list.splice(i, 1); continue; }
        s.vy += 380 * devicePixelRatio * dt;
        s.vx *= 1 - dt * 0.8;
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        const k = 1 - s.age / s.life;
        ctx.globalAlpha = k * k;
        ctx.fillStyle = s.tone ? strong : gold;
        ctx.shadowColor = gold;
        ctx.shadowBlur = 8 * devicePixelRatio;
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.size * (0.6 + 0.4 * k), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.shadowBlur = 0;
      ctx.globalAlpha = 1;

      // Keys: the music while it plays, the chord on top.
      const keys: Record<number, Hand> = alpha > 0.3 ? down : {};
      for (const m of L.chord) keys[m] = "right";
      const next = Object.keys(keys).map((m) => m + keys[+m]).join(",");
      if (next !== sig) { sig = next; setPressed({ ...keys }); }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); };
  }, [reduced]);

  // Keys under the progress sweep are underlined in gold.
  const hints = useMemo(() => {
    const h: Record<number, Hand> = {};
    for (let m = LOW; m <= HIGH; m++) {
      const k = GEO.map[m];
      if (k.left + k.width / 2 <= sweep) h[m] = "right";
    }
    return h;
  }, [sweep]);

  return (
    <aside className="art" data-tauri-drag-region>
      <canvas ref={canvas} className="art-notes" aria-hidden />
      <div className="art-head" data-tauri-drag-region>{children}</div>
      <div className="art-keys">
        <K.Keyboard from={LOW} to={HIGH} pressed={pressed} hints={hints} height={92} labels="none" effect="bloom" intensity="vivid" label="Decorative keyboard" />
      </div>
    </aside>
  );
}
