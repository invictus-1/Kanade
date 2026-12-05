// Keyboard geometry, identical to the design system's Keyboard so falling notes
// line up with the keys exactly.
const BLACK = [0, 1, 0, 1, 0, 0, 1, 0, 1, 0, 1, 0];
export const isBlack = (m: number) => BLACK[m % 12] === 1;
export interface KeyBox { left: number; width: number; black: boolean }

export function layout(from: number, to: number): Record<number, KeyBox> {
  const whites: number[] = [];
  for (let m = from; m <= to; m++) if (!isBlack(m)) whites.push(m);
  const ww = 100 / whites.length;
  const map: Record<number, KeyBox> = {};
  whites.forEach((k, i) => (map[k] = { left: i * ww, width: ww, black: false }));
  for (let m = from; m <= to; m++)
    if (isBlack(m)) {
      const i = whites.indexOf(m - 1);
      map[m] = { left: (i + 1) * ww - ww * 0.31, width: ww * 0.62, black: true };
    }
  return map;
}

/** Which key is under a point, as fractions of the keyboard's width and height. */
export function keyAt(map: Record<number, KeyBox>, x: number, y: number): number | null {
  const pct = x * 100;
  if (y < 0.62)
    for (const k in map) {
      const b = map[k];
      if (b.black && pct >= b.left && pct < b.left + b.width) return +k;
    }
  for (const k in map) {
    const b = map[k];
    if (!b.black && pct >= b.left && pct < b.left + b.width) return +k;
  }
  return null;
}

/** Widens [lo, hi] to whole octaves (C to B), at least three, inside the 88 keys. */
export function fitRange(lo: number, hi: number): [number, number] {
  let a = Math.max(21, Math.floor(lo / 12) * 12);
  let b = Math.min(108, Math.ceil((hi + 1) / 12) * 12 - 1);
  while (b - a < 35) {
    if (a > 21) a = Math.max(21, a - 12);
    if (b - a < 35 && b < 108) b = Math.min(108, b + 12);
    if (a === 21 && b === 108) break;
  }
  return [a, b];
}

const NAMES = ["C", "C♯", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B"];
export const noteName = (m: number) => NAMES[m % 12] + (Math.floor(m / 12) - 1);

export function fmtTime(s: number) {
  s = Math.max(0, Math.floor(s));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
