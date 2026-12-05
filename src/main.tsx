import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./ds"; // design system: sets window.React, then loads the component bundle
import "./app.css";
import App from "./App";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
