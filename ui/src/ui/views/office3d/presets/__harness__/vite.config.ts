// Dev-only server for the office3d verification harness (no file watching).
//   node_modules/.bin/vite --config src/ui/views/office3d/presets/__harness__/vite.config.ts
import path from "node:path";
import { defineConfig } from "vite";

export default defineConfig({
  root: path.resolve(__dirname, "../../../../../.."),
  server: { watch: null, host: "127.0.0.1" },
  optimizeDeps: { include: ["three", "lit"], entries: [] },
  logLevel: "info",
});
