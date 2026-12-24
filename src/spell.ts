// How a note is written in a language.
import type { NameStyle } from "./noteNames";
import type { Lang } from "./words";

/** Fixed do: C is always Do. As musicians write it in the language: C D E F G A B. */
const SOLFEGE: Partial<Record<Lang, string[]>> & { en: string[] } = {
  en: ["Do", "Re", "Mi", "Fa", "Sol", "La", "Si"],
  ru: ["До", "Ре", "Ми", "Фа", "Соль", "Ля", "Си"],
  ja: ["ド", "レ", "ミ", "ファ", "ソ", "ラ", "シ"],
  ko: ["도", "레", "미", "파", "솔", "라", "시"],
};

/** "B♭" in a language: German letters say H for B and B for B♭. */
export function nameIn(l: Lang, spelt: string, style: NameStyle): string {
  if (style === "solfege") return (SOLFEGE[l] ?? SOLFEGE.en)["CDEFGAB".indexOf(spelt[0])] + spelt.slice(1);
  return l !== "de" || spelt[0] !== "B" ? spelt : spelt === "B♭" ? "B" : "H" + spelt.slice(1);
}
