import { Component, StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import "./fonts";
import "./ds"; // design system: sets window.React, then loads the component bundle
import "./app.css";
import "./lang.css";
import App from "./App";
import { noteBroken, watchPage } from "./problems";
import { resetStored } from "./store";
import { engine } from "./engine";
import { lang, t, wear } from "./words";

watchPage();
wear();
engine.speak(lang).catch(() => {});

/** If the app breaks, a way out instead of a blank window. Plain markup: the design system may be what broke. */
class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error) {
    noteBroken(error);
  }
  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="crash" role="alert">
        <h1>{t("Something went wrong")}</h1>
        <p>{t("Kanade ran into a problem it couldn't get past. Reloading usually sorts it out. If it keeps happening, resetting clears Kanade's settings, favourites and progress; your MIDI files and pianos aren't touched.")}</p>
        <code>{error.message}</code>
        <div className="crash-actions">
          <button type="button" className="is-primary" onClick={() => location.reload()}>{t("Reload")}</button>
          <button type="button" onClick={() => { resetStored(); location.reload(); }}>{t("Reset settings and reload")}</button>
        </div>
      </div>
    );
  }
}

// Windows' web menu and the browser's own shortcuts (reload, print, find) have no place in the app.
window.addEventListener("contextmenu", (e) => {
  if (!(e.target instanceof HTMLInputElement) && !import.meta.env.DEV) e.preventDefault();
});
window.addEventListener("keydown", (e) => {
  const browser = e.key === "F5" || e.key === "F3" || e.key === "F7" || (e.ctrlKey && !e.altKey && ["r", "p", "f", "g", "j", "s", "u"].includes(e.key.toLowerCase()));
  if (browser && !import.meta.env.DEV) e.preventDefault();
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
