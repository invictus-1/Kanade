import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { nameIn } from "../src/spell.ts";
import { count, form, isLang, langOf, LANGUAGES, say } from "../src/words.ts";
// Every key in every language: src-tauri/src/words_list.rs.

const root = new URL("../", import.meta.url);

test("the languages of Windows and phones are understood", () => {
  for (const [tag, l] of [["de-AT", "de"], ["zh-TW", "zh"], ["zh-Hans-CN", "zh"], ["es-MX", "es"], ["ru", "ru"], ["ja-JP", "ja"], ["ko-KR", "ko"], ["pt-BR", "en"], ["en-GB", "en"], ["", "en"], [undefined, "en"]]) assert.equal(langOf(tag), l, String(tag));
  assert.deepEqual(LANGUAGES.map((l) => l.id), ["en", "de", "es", "ru", "zh", "ja", "ko"]);
});

test("numbers take the right form", () => {
  assert.deepEqual([1, 2, 5, 11, 12, 21, 22, 25, 101, 111, 1.5].map((n) => form("ru", n)), [0, 1, 2, 2, 2, 0, 1, 2, 0, 2, 1]);
  assert.deepEqual([0, 1, 2].map((n) => form("de", n)), [1, 0, 1]);
  assert.deepEqual([0, 1, 2].map((n) => form("ja", n)), [0, 0, 0]);
  const songs = (l, n) => count(l, "{n} songs", n, "{n} song");
  assert.deepEqual([1, 3, 5, 21].map((n) => songs("ru", n)), ["1 пьеса", "3 пьесы", "5 пьес", "21 пьеса"]);
  assert.deepEqual([songs("en", 1), songs("en", 2), songs("de", 1), songs("ko", 1)], ["1 song", "2 songs", "1 Stück", "1곡"]);
});

test("a missing text stays English, without its hint", () => {
  assert.equal(say("de", "{song} is made up||a hint", { song: "{song}" }), "{song} is made up");
  assert.equal(say("de", "Back"), "Zurück");
});

test("the choice counts, and a damaged one doesn't", async () => {
  const start = async (settings, windows) => {
    globalThis.window = { __kanadeLanguage: windows };
    globalThis.localStorage = { getItem: () => settings };
    try {
      return (await import(`../src/words.ts?${encodeURIComponent(settings + windows)}`)).lang;
    } finally {
      delete globalThis.window;
      delete globalThis.localStorage;
    }
  };
  assert.equal(await start('{"language":"ja"}', "de-DE"), "ja");
  for (const settings of ['{"language":"system"}', '{"language":"klingon"}', '{"language":7}', "{}", "null", "{broken", null]) assert.equal(await start(settings, "de-DE"), "de", String(settings));
  assert.equal(await start(null, "fr-FR"), "en");
  assert.ok(!isLang("system") && !isLang("constructor"));
});

test("notes are named as musicians write them", () => {
  assert.deepEqual(["B", "B♭", "C♯"].map((n) => nameIn("de", n, "letters")), ["H", "B", "C♯"]);
  assert.deepEqual([nameIn("en", "B♭", "letters"), nameIn("ru", "G♯", "solfege"), nameIn("ja", "C", "solfege"), nameIn("es", "B♭", "solfege")], ["B♭", "Соль♯", "ド", "Si♭"]);
});

// Names stay as they are; the browser preview is never seen by anybody, nor is the drawn keyboard read out.
const NAMES = /^(Quit closes the app window|Not available in the browser preview\.|Decorative keyboard|Tauri, React, cpal, midly|MIT \/ Apache 2\.0|Kanade|invictus-1|GitHub|Accurate-Salamander|Salamander Grand|sfizz|KB|F11|Esc|Aa|Yamaha C5.*|Noir|Ivory|Amethyst|Velvet|Rosewood)$/;
test("no page has an English text of its own", () => {
  const left = [];
  for (const dir of ["src/", "src/screens/", "setup/"]) {
    for (const file of readdirSync(new URL(dir, root)).filter((f) => f.endsWith(".tsx") && f !== "rich.tsx")) {
      const code = readFileSync(new URL(dir + file, root), "utf8").replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
      const say = (text) => /[A-Za-z]{2}/.test(text) && !NAMES.test(text.trim()) && left.push(`${dir}${file}: ${text.trim()}`);
      for (const [, , text] of code.matchAll(/\b(title|label|aria-label|alt|placeholder|message|action|intro|note|hint|description|sub)(?:=|: )"([^"]+)"/g)) say(text);
      for (const [, text] of code.matchAll(/<[a-zA-Z.]+(?:\s[^<>]*[^<>=])?>([^<>{}=;()]*[A-Za-z]{2}[^<>{}=;()]*)</g)) say(text);
    }
  }
  assert.deepEqual(left, []);
});
