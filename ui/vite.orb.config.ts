/**
 * Build ONLY the desktop orb page (orb.html) — small and fast, for side-instance
 * checks and the Electron orb window. The full app build (vite.config.ts) also
 * includes orb.html as an entry.
 *   ../node_modules/.bin/vite build -c vite.orb.config.ts --outDir <dir>
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const here = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  base: "./",
  publicDir: false,
  resolve: {
    dedupe: ["lit", "lit-html", "lit-element", "@lit/reactive-element"],
    // Same alias as vite.config.ts: on-device Whisper runtime (the call's STT).
    alias: { "ib-transformers-dist": path.resolve(here, "../node_modules/@huggingface/transformers/dist") },
  },
  worker: { format: "es" },
  build: {
    outDir: path.resolve(here, "../dist/orb-ui"),
    emptyOutDir: true,
    sourcemap: false,
    reportCompressedSize: false,
    rollupOptions: { cache: false, input: { orb: path.resolve(here, "orb.html") } },
  },
});
