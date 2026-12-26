// What Kanade's pages say, in the language of whoever reads them. The English text is the key; what lang/*.json
// don't have stays English. src-tauri/src/words_list.rs finds every key and checks the six files.
//
// In a key {name} is a place to fill, and what follows || is a hint for translators that nobody sees.
import de from "../lang/de.json" with { type: "json" };
import es from "../lang/es.json" with { type: "json" };
import ja from "../lang/ja.json" with { type: "json" };
import ko from "../lang/ko.json" with { type: "json" };
import ru from "../lang/ru.json" with { type: "json" };
import zh from "../lang/zh.json" with { type: "json" };

type Table = Record<string, string | string[]>;
export type Lang = "en" | "de" | "es" | "ru" | "zh" | "ja" | "ko";

/** As Settings lists them, each by its own name. */
export const LANGUAGES: { id: Lang; name: string }[] = [
  { id: "en", name: "English" }, { id: "de", name: "Deutsch" }, { id: "es", name: "Español" }, { id: "ru", name: "Русский" },
  { id: "zh", name: "中文" }, { id: "ja", name: "日本語" }, { id: "ko", name: "한국어" },
];
const TABLES: Record<Lang, Table> = { en: {}, de, es, ru, zh, ja, ko };
export const isLang = (v: unknown): v is Lang => LANGUAGES.some((l) => l.id === v);

/** `de`, `de-AT` or `zh_Hans_CN`; anything Kanade doesn't speak is English. */
export function langOf(tag: unknown): Lang {
  const first = String(tag ?? "").toLowerCase().split(/[-_.]/)[0];
  return isLang(first) ? first : "en";
}

declare global {
  interface Window {
    /** The language Windows is shown in, put there by Kanade itself. */
    __kanadeLanguage?: string;
  }
}

/** The language of Windows, or of the phone. */
export const systemLang = (): Lang => langOf((typeof window === "undefined" ? undefined : window.__kanadeLanguage) ?? navigator.language);

/** The one picked in Settings; undefined for "same as Windows" and for anything damaged. */
function chosen(): Lang | undefined {
  try {
    const v = (JSON.parse(localStorage.getItem("kanade.settings") ?? "{}") as { language?: unknown } | null)?.language;
    return isLang(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

/** Fixed for as long as the page lives: another choice loads the page again. */
export const lang: Lang = chosen() ?? systemLang();

/** Which form a number takes: Russian has three, Chinese, Japanese and Korean one. */
export function form(l: Lang, n: number): number {
  if (l === "ru") return !Number.isInteger(n) ? 1 : n % 10 === 1 && n % 100 !== 11 ? 0 : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 1 : 2;
  return l === "zh" || l === "ja" || l === "ko" || n === 1 ? 0 : 1;
}

type Values = Record<string, string | number>;

/** A number as the language writes it. */
export const number = (n: number) => new Intl.NumberFormat(lang).format(n);
export const decimal = (n: number, digits = 1) => new Intl.NumberFormat(lang, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n);
/** 0.97 as "97%", or "97 %" where that is how it's written. */
export const percent = (p: number, digits = 0) => new Intl.NumberFormat(lang, { style: "percent", minimumFractionDigits: digits, maximumFractionDigits: digits }).format(p);
export const date = (d: Date, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(lang, options).format(d);

const fill = (text: string, values: Values) =>
  text.replace(/\{(\w+)\}/g, (all, k: string) => (values[k] == null ? all : typeof values[k] === "number" ? number(values[k]) : values[k]));
const english = (key: string) => key.split("||")[0];

export function say(l: Lang, key: string, values: Values = {}): string {
  const has = TABLES[l][key];
  return fill(typeof has === "string" ? has : has?.[0] ?? english(key), values);
}
export function count(l: Lang, key: string, n: number, one: string, values: Values = {}): string {
  const has = TABLES[l][key], all = { n, ...values };
  if (has === undefined) return fill(english(n === 1 ? one : key), all);
  const forms = typeof has === "string" ? [has] : has;
  return fill(forms[Math.min(form(l, n), forms.length - 1)], all);
}

/** A text in the chosen language. */
export const t = (key: string, values?: Values) => say(lang, key, values);
/** The same for `n` things: the key is the plural, `one` the English for a single one. */
export const tn = (key: string, n: number, { one, ...values }: { one: string } & Values) => count(lang, key, n, one, values);
/** A text that comes from somewhere else, such as the app's other half. */
export const td = (text: string) => say(lang, text);

/** The name of a button with more than one text in it. A screen reader reads those as one word ("PlayChoose"), whatever gap or space is between them. */
export const said = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(", ");

/** Tells the page (screen readers, the choice of typeface) and the app's other half. */
export function wear() {
  document.documentElement.lang = lang;
}
