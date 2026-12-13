// Errors in the page, noted in the problem log (src-tauri/src/problems.rs). Only where one happened
// is handed over, as a line and a column of Kanade's own code: never the error's text, which can
// hold a song's name or a folder.
import { engine } from "./engine";

/** Plenty to see what's wrong; an error on every frame mustn't keep the app busy. */
let left = 40;

function send(whole: boolean, line: number, column: number) {
  if (left-- <= 0) return;
  const n = (x: number) => (Number.isInteger(x) && x >= 0 && x < 1e9 ? x : 0);
  engine.pageProblem(whole, n(line), n(column)).catch(() => {});
}

/** The line and column where an error started, from its stack. The text in front is cut off first,
 *  and only places in Kanade's own files count. */
export function placeOf(error: unknown): [number, number] {
  if (!(error instanceof Error) || typeof error.stack !== "string" || !error.message) return [0, 0];
  const at = error.stack.indexOf(error.message);
  if (at < 0) return [0, 0]; // can't tell the text from the places
  const calls = error.stack.slice(at + error.message.length).split("\n").slice(1);
  for (const call of calls) {
    const m = /^\s+at (?:.* \()?(https?:\/\/[^\s()]+?):(\d+):(\d+)\)?$/.exec(call);
    if (m && m[1].startsWith(location.origin + "/")) return [Number(m[2]), Number(m[3])];
  }
  return [0, 0];
}

/** The whole page broke and the "Something went wrong" screen is showing. */
export const noteBroken = (error: unknown) => send(true, ...placeOf(error));

export function watchPage() {
  window.addEventListener("error", (e) => {
    // Not errors: the browser only says it will finish measuring a frame later. And files that
    // don't load come without an error.
    if (e.error) send(false, ...placeOf(e.error));
  });
  window.addEventListener("unhandledrejection", (e) => {
    // Anything else thrown is an answer from the app's other half, which notes its own problems.
    if (e.reason instanceof Error) send(false, ...placeOf(e.reason));
  });
}
