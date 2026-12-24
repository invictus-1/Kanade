import { memo } from "react";
import type { layout } from "./keys";
import { noteName, type NameOptions } from "./noteNames";

interface Props {
  map: ReturnType<typeof layout>;
  from: number;
  to: number;
  /** The keyboard's height in px. */
  height: number;
  /** Size of the names: 1 is the standard size. */
  scale: number;
  names: NameOptions;
  /** Keys down right now, so their names take the note colour's ink. */
  pressed?: Record<number, string>;
}

/**
 * Names on every key, laid over the design system's keyboard (drawn with labels="none"),
 * so they can follow the naming style. White keys carry the octave on C, as the keyboard does.
 */
/** Rough width of a name in ems (bold sans), so longer names like "Sol♯" can be set smaller than "C". */
function ems(text: string) {
  let w = 0;
  for (const ch of text) w += /[A-ZА-Я]/.test(ch) ? 0.68 : ch >= "\u3000" ? 1 : /[0-9]/.test(ch) ? 0.58 : ch === "♯" || ch === "♭" ? 0.6 : 0.56;
  return w;
}

/**
 * The largest size that keeps the name on its key: a cap on the chosen size, in widths of the
 * name's box (cqw). A white key's box is the key; a black key's is 1.7 keys wide, so its name
 * fills at most 90% of the key itself, never spilling onto the white keys beside it.
 */
const fit = (text: string, share: number) => ({ "--fit": ((share * 100) / ems(text)).toFixed(1) + "cqw" }) as React.CSSProperties;

const NONE: Record<number, string> = {};

/** Redrawn only when its props change (the player passes stable ones). */
export const KeyNames = memo(function KeyNames({ map, from, to, height, scale, names, pressed = NONE }: Props) {
  const els = [];
  for (let m = from; m <= to; m++) {
    const b = map[m];
    if (!b) continue;
    const state = pressed[m] === "left" || pressed[m] === "right" ? " is-" + pressed[m] : "";
    if (b.black) {
      // As wide as the gap to the next black key; the name fits inside it.
      const text = noteName(m, names);
      els.push(
        <span key={m} className="kn-black" style={{ left: b.left + b.width / 2 + "%", width: b.width * 1.7 + "%", top: height * 0.62 - 7 - 11 * scale }}>
          <b style={fit(text, 0.9 / 1.7)}>{text}</b>
        </span>,
      );
    } else {
      const text = noteName(m, names, m % 12 === 0);
      els.push(
        <span key={m} className={"kn-white" + state} style={{ left: b.left + "%", width: b.width + "%" }}>
          <b style={fit(text, 0.8)}>{text}</b>
        </span>,
      );
    }
  }
  return <div className="key-names" aria-hidden>{els}</div>;
});
