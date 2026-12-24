/**
 * Standalone <ib-flow-builder> bundle for KinglyVault.
 *
 *   pnpm -C ui flow-embed:build   →   dist/flow-builder-embed/ib-flow-builder.js
 *
 * One ES module, Lit bundled in, no external deps, no global CSS (shadow DOM
 * only). scripts/flows/sync-flow-builder-to-kv.sh copies it into KV.
 */
import { execSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { transform } from "esbuild";
import { defineConfig, type Plugin } from "vite";

const here = path.dirname(fileURLToPath(import.meta.url));
const VERSION = "1.0.0";
let sha = "unknown";
try {
  sha = execSync("git rev-parse --short HEAD", { cwd: here }).toString().trim();
} catch {
  /* not a git checkout */
}

const BANNER = `/*! ib-flow-builder ${VERSION} (InfiniBot ${sha}) | <ib-flow-builder> custom element + flow helpers. Generated file, do not edit. */`;

/** Vite lib mode keeps ES output unminified and drops output.banner; do both here. */
function minifyWithBanner(): Plugin {
  return {
    name: "ib-flow-embed-minify-banner",
    apply: "build",
    enforce: "post",
    async generateBundle(_opts, bundle) {
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== "chunk") continue;
        const out = await transform(chunk.code, { minify: true, format: "esm", target: "es2022", legalComments: "none" });
        chunk.code = `${BANNER}\n${out.code}`;
      }
    },
  };
}

export default defineConfig({
  plugins: [minifyWithBanner()],
  publicDir: false,
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    outDir: path.resolve(here, "../dist/flow-builder-embed"),
    emptyOutDir: true,
    sourcemap: false,
    minify: "esbuild",
    target: "es2022",
    cssCodeSplit: false,
    lib: {
      entry: path.resolve(here, "src/ui/features/flow_builder/embed.ts"),
      formats: ["es"],
      fileName: () => "ib-flow-builder.js",
    },
    rollupOptions: {
      external: [],
      output: {
        inlineDynamicImports: true,
      },
    },
  },
});
