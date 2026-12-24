#!/usr/bin/env node
// Bundle the standalone federation replica agent (dist/replica-agent.cjs).
// The master pushes this file to satellites whose installed gateway predates
// in-process replica sync; it runs under the desktop app's own runtime.
import { build } from "esbuild";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
await build({
  entryPoints: [path.join(root, "src/federation/replica/agent-cli.ts")],
  outfile: path.join(root, "dist/replica-agent.cjs"),
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  external: ["better-sqlite3"],
  logLevel: "warning",
});
console.log("[replica-agent] dist/replica-agent.cjs");
