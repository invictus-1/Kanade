import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The installer's own page, built into dist-setup and embedded in Kanade Setup.exe.
export default defineConfig({
  root: "setup",
  base: "./",
  plugins: [react()],
  clearScreen: false,
  server: { port: 1431, strictPort: true },
  build: { outDir: "../dist-setup", emptyOutDir: true, target: "es2022", sourcemap: false },
});
