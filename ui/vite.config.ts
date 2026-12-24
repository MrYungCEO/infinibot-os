import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const here = path.dirname(fileURLToPath(import.meta.url));

function normalizeBase(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return "/";
  if (trimmed === "./") return "./";
  if (trimmed.endsWith("/")) return trimmed;
  return `${trimmed}/`;
}

/**
 * Hand control runs MediaPipe in a CLASSIC worker (ui/public/hand-control/hand-landmarker.worker.js) so
 * the WASM glue loads through native, synchronous importScripts — WebKit/Electron would not see
 * `ModuleFactory` via the old module-worker eval shim. Mirror the runtime into the public dir
 * (unhashed, gitignored) so it ships at <base>/hand-control/wasm/ next to the model.
 */
function syncHandControlWasm(): void {
  const pkg = [path.resolve(here, "node_modules/@mediapipe/tasks-vision"), path.resolve(here, "../node_modules/@mediapipe/tasks-vision")].find(
    (p) => fs.existsSync(path.join(p, "vision_bundle.cjs")),
  );
  if (!pkg) return;
  const dest = path.resolve(here, "public/hand-control/wasm");
  fs.mkdirSync(dest, { recursive: true });
  const files: Array<[string, string]> = [
    [path.join(pkg, "vision_bundle.cjs"), "vision_bundle.js"] /* .js: importScripts needs a JS MIME type */,
    ...fs.readdirSync(path.join(pkg, "wasm")).map((f): [string, string] => [path.join(pkg, "wasm", f), f]),
  ];
  for (const [src, name] of files) {
    const out = path.join(dest, name);
    const a = fs.statSync(src);
    const b = fs.existsSync(out) ? fs.statSync(out) : null;
    if (!b || b.size !== a.size || b.mtimeMs < a.mtimeMs) fs.copyFileSync(src, out);
  }
}

export default defineConfig(({ command }) => {
  syncHandControlWasm();
  const envBase = process.env.INFINIBOT_CONTROL_UI_BASE_PATH?.trim();
  const base = envBase ? normalizeBase(envBase) : "./";
  return {
    base,
    publicDir: path.resolve(here, "public"),
    // First-party plugin pages (extensions/*/ui) import "lit" from outside
    // this package; resolve it to the control UI's single copy. "three" too:
    // every three-based dependency (react-three, postprocessing, three-stdlib,
    // reactbits…) has its own nested node_modules/three, which bundled the r184
    // core 9× (~3 MB) and logged "Multiple instances of Three.js" per copy.
    resolve: {
      dedupe: ["lit", "lit-html", "lit-element", "@lit/reactive-element", "three"],
      // On-device Whisper (ui/src/ui/lib/stt/whisper.worker.ts): self-host the
      // onnxruntime-web runtime transformers.js ships, as hashed assets that
      // work under / (desktop) and /app/ (cloud). Its exports map hides dist/.
      alias: {
        "ib-transformers-dist": path.resolve(here, "../node_modules/@huggingface/transformers/dist"),
        // Hand control (ui/src/ui/hand-control/hand-landmarker.worker.ts): self-host the MediaPipe
        // WASM runtime as hashed assets. Installed via @react-three/drei; ui/ first, then the root.
        "ib-mediapipe-vision": [path.resolve(here, "node_modules/@mediapipe/tasks-vision"), path.resolve(here, "../node_modules/@mediapipe/tasks-vision")].find((p) =>
          fs.existsSync(p),
        ) ?? path.resolve(here, "node_modules/@mediapipe/tasks-vision"),
      },
    },
    worker: { format: "es" },
    optimizeDeps: {
      include: ["lit/directives/repeat.js"],
    },
    build: {
      outDir: path.resolve(here, "../dist/control-ui"),
      emptyOutDir: true,
      sourcemap: false,
      // Build memory (Fly's 8–16 GB builders SIGKILLed this build): the gzip
      // pass re-compresses every chunk only to print sizes.
      reportCompressedSize: false,
      rollupOptions: {
        // Rollup's transform cache keeps a second copy of every module's code +
        // AST for incremental rebuilds; a one-shot build never reads it.
        cache: false,
        maxParallelFileOps: 64,
        // ~1000 identical "use client" warnings (react libs) per build.
        onwarn(warning, warn) {
          if (warning.code === "MODULE_LEVEL_DIRECTIVE") return;
          warn(warning);
        },
        external: [],
        // The app, and the local setup wizard (`infinibot
        // quickstart`), which shares the onboarding console but not the shell.
        input: {
          main: path.resolve(here, "index.html"),
          setup: path.resolve(here, "setup.html"),
          // Desktop hotkey orb (Hyprland layer-shell / Electron window).
          orb: path.resolve(here, "orb.html"),
        },
        output: {
          manualChunks(id) {
            if (!id.includes("node_modules")) return undefined;

            // 3D engines
            if (/[\\/]node_modules[\\/](three|three-stdlib|@react-three)[\\/]/.test(id)) return "three-vendor";
            if (/[\\/]node_modules[\\/](pixi\.js|pixi-viewport)[\\/]/.test(id)) return "pixi-vendor";
            if (/[\\/]node_modules[\\/](ogl|gl-matrix|meshline)[\\/]/.test(id)) return "ogl-vendor";

            // Heavy media / ML
            if (id.includes("/livekit-client/")) return "livekit-vendor";
            // CSS files imported via ?raw stay in the main chunk (they're tiny
            // string literals). Without this exclusion, the ?raw import of
            // xterm.css in masonry-grid.ts creates a static link to xterm-vendor
            // that forces the whole 336KB chunk to execute on every page load.
            if (id.includes("/@xterm/") && !id.includes(".css")) return "xterm-vendor";
            if (id.includes("/@excalidraw/")) return "excalidraw-vendor";
            if (/[\\/]node_modules[\\/](onnxruntime-web|@ricky0123[\\/]vad-web)[\\/]/.test(id)) return "onnx-vendor";

            // Animation libs
            if (/[\\/]node_modules[\\/](framer-motion|gsap|@motionone)[\\/]/.test(id)) return "motion-vendor";

            // React + Chakra/Emotion must share a chunk to avoid duplicate React
            if (/[\\/]node_modules[\\/](react|react-dom|scheduler|@chakra-ui|@emotion)[\\/]/.test(id)) return "react-vendor";

            // Lit
            if (/[\\/]node_modules[\\/](lit|lit-html|lit-element|@lit)[\\/]/.test(id)) return "lit-vendor";

            // Markdown
            if (/[\\/]node_modules[\\/](marked|dompurify)[\\/]/.test(id)) return "markdown-vendor";

            // Other heavy oddballs (also helps if they're ever imported)
            if (id.includes("/matter-js/")) return "matter-vendor";
            if (id.includes("/@xyflow/")) return "xyflow-vendor";
            if (/[\\/]node_modules[\\/]d3(-[a-z]+)?[\\/]/.test(id)) return "d3-vendor";

            return undefined;
          },
        },
      },
    },
    server: {
      host: true,
      port: 5173,
      strictPort: true,
      proxy: {
        "/api/connection-details": "http://localhost:3001",
        "/api/voice": "http://localhost:3001",
        "/api/voices": "http://localhost:3001",
        "/api/settings": "http://localhost:3001",
        "/api/wake": "http://localhost:3001",
        "/api/wake-word": "http://localhost:3001",
        "/api/setup": "http://localhost:3001",
        "/media": "http://localhost:18789",
        "/api/compositions": "http://localhost:18789",
      }
    },
  };
});
