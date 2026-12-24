import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../src/fonts";
import "../src/ds"; // design system: sets window.React, then loads the component bundle
import "./setup.css";
import "../src/lang.css";
import Setup from "./Setup";
import { wear } from "../src/words";

wear();

// No browser context menu or reload shortcuts in an installer.
window.addEventListener("contextmenu", (e) => e.preventDefault());
window.addEventListener("keydown", (e) => {
  if (e.key === "F5" || (e.ctrlKey && (e.key === "r" || e.key === "R"))) e.preventDefault();
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Setup />
  </StrictMode>,
);
