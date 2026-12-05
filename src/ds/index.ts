import "./setup";
import "./bundle.js";
import "./tokens.css";
import "./bundle.css";

/** The Kanade design system components (types in kanade.d.ts). */
export const K: Window["Kanade"] = (window as unknown as { Kanade: Window["Kanade"] }).Kanade;
