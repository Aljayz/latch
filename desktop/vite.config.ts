import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Tauri points its web view at this fixed port during development.
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: "127.0.0.1",
  },
  build: {
    target: "es2021",
    minify: "esbuild",
  },
});
