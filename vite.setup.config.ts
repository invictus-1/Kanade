import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import pkg from "./package.json";

// The installer's own page, built into dist-setup and embedded in Kanade Setup.exe.
export default defineConfig({
  root: "setup",
  base: "./",
  // Its own: in one folder with the app, whichever server starts second takes away the other one's libraries.
  cacheDir: "../node_modules/.vite-setup",
  plugins: [react()],
  // The browser preview shows the real version; the real setup gets it from Rust.
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  clearScreen: false,
  server: { port: 1431, strictPort: true },
  build: { outDir: "../dist-setup", emptyOutDir: true, target: "es2022", sourcemap: false },
});
