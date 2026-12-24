// Choosing another language in Settings.
import { store, type Settings } from "./store";

const REOPEN = "kanade.reopen";
/** True once, after the page was loaded again for another language. */
export function reopen(): boolean {
  const yes = sessionStorage.getItem(REOPEN) === "yes";
  if (yes) setTimeout(() => sessionStorage.removeItem(REOPEN)); // later: React asks twice while developing
  return yes;
}
/** Every text is made when the page loads, so another language loads it again. */
export function speak(settings: Settings, language: Settings["language"]) {
  store("settings", { ...settings, language });
  sessionStorage.setItem(REOPEN, "yes");
  location.reload();
}
