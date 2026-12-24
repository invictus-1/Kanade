import { nameIn } from "./spell";
import { lang, t } from "./words";

/** How notes are named on the falling notes and the keys. */
export type NameStyle = "letters" | "solfege";
/** Which spelling the black keys get: both as a key signature would usually have them, or all one way. */
export type Accidentals = "mixed" | "sharps" | "flats";

export interface NameOptions {
  style: NameStyle;
  accidentals: Accidentals;
}

export const DEFAULT_NAMES: NameOptions = { style: "letters", accidentals: "mixed" };

const SPELLINGS: Record<Accidentals, string[]> = {
  mixed: ["C", "C♯", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B"],
  sharps: ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"],
  flats: ["C", "D♭", "D", "E♭", "E", "F", "G♭", "G", "A♭", "A", "B♭", "B"],
};

/** The name of MIDI key `k`, with its octave (C4 is middle C) when `octave` is set. */
export function noteName(k: number, o: NameOptions, octave = false): string {
  const spelt = SPELLINGS[o.accidentals][k % 12];
  const name = nameIn(lang, spelt, o.style);
  return octave ? name + (Math.floor(k / 12) - 1) : name;
}

export const NAME_STYLES = [
  { value: "letters", label: t("C D E||note names") },
  { value: "solfege", label: t("Do Re Mi||note names") },
];

export const ACCIDENTALS = [
  { value: "mixed", label: t("♯ and ♭") },
  { value: "sharps", label: t("♯ only") },
  { value: "flats", label: t("♭ only") },
];
