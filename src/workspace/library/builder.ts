/** Runs build-worker in a child process, one build at a time (Tailwind + esbuild take ~170 MB). */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { resolveStateDir } from "../../config/paths.js";
import { forgeRoot } from "../forge/ui-forge.js";
import type { BuildJob, BuildResult } from "./build-worker.js";
import { node22 } from "./service.js";

const BUILD_TIMEOUT_MS = 90_000;
let tail: Promise<unknown> = Promise.resolve();

function workerPath(): string {
  return fileURLToPath(new URL("./build-worker.js", import.meta.url));
}

function runWorker(job: BuildJob): Promise<BuildResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(node22(), ["--max-old-space-size=1024", workerPath()], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: "production" },
    });
    let out = "";
    let err = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), BUILD_TIMEOUT_MS);
    child.stdout.on("data", (d) => (out += String(d)));
    child.stderr.on("data", (d) => (err = (err + String(d)).slice(-2000)));
    child.once("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.once("close", () => {
      clearTimeout(timer);
      const line = out.split("\n").find((l) => l.startsWith("IB_LIBRARY_RESULT "));
      if (!line)
        return reject(
          new Error(
            `The library build stopped early. ${err.trim().split("\n").pop() ?? ""}`.trim(),
          ),
        );
      const res = JSON.parse(line.slice(18)) as BuildResult;
      if (!res.ok) return reject(new Error(res.error ?? "The library build failed"));
      resolve(res);
    });
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(job));
  });
}

export function runLibraryBuild(job: Omit<BuildJob, "forgeRoot">): Promise<BuildResult> {
  const next = tail.then(() => runWorker({ ...job, forgeRoot: forgeRoot() }));
  tail = next.catch(() => {});
  return next;
}

export function liveRoot(): string {
  return path.join(resolveStateDir(), "workspace-library", "live");
}

/** Changes whenever the kit changes, so cached previews are never stale. */
function kitStamp(): string {
  const kit = path.join(forgeRoot(), "kit", "template", "src", "kit");
  return [
    "theme.css",
    "packs.css",
    "index.ts",
    "motion/hover/hover.css",
    "motion/entrance/entrance.css",
  ]
    .map((f) => {
      try {
        return String(fs.statSync(path.join(kit, f)).mtimeMs);
      } catch {
        return "-";
      }
    })
    .join();
}

const inflight = new Map<string, Promise<string>>();
const MAX_LIVE = 60;

/**
 * Build a stand-alone preview page once and reuse it. Returns the cache key
 * (served at /api/workspace/library/live/<key>/).
 */
export function buildLivePage(
  parts: Omit<BuildJob, "forgeRoot" | "outDir" | "srcDir" | "standalone"> & {
    title: string;
    body?: string;
  },
): Promise<string> {
  const key = createHash("sha256")
    .update(JSON.stringify([parts, kitStamp()]))
    .digest("hex")
    .slice(0, 24);
  const dir = path.join(liveRoot(), key);
  if (fs.existsSync(path.join(dir, "index.html"))) {
    fs.utimesSync(dir, new Date(), new Date());
    return Promise.resolve(key);
  }
  const running = inflight.get(key);
  if (running) return running;
  const job = (async () => {
    const { title, body, ...rest } = parts;
    await runLibraryBuild({ ...rest, outDir: dir, srcDir: "", standalone: true });
    const esc = title.replace(/[<&>"]/g, (c) => `&#${c.charCodeAt(0)};`);
    fs.writeFileSync(
      path.join(dir, "index.html"),
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc}</title><link rel="stylesheet" href="library.css"></head><body>${body ?? '<div id="stage" class="ib-lib"></div>'}<script src="library.js"></script></body></html>`,
    );
    prune();
    return key;
  })().finally(() => inflight.delete(key));
  inflight.set(key, job);
  return job;
}

function prune(): void {
  try {
    const root = liveRoot();
    const dirs = fs
      .readdirSync(root)
      .map((n) => ({ n, t: fs.statSync(path.join(root, n)).mtimeMs }))
      .sort((a, b) => b.t - a.t);
    for (const d of dirs.slice(MAX_LIVE))
      fs.rmSync(path.join(root, d.n), { recursive: true, force: true });
  } catch {
    /* cache only */
  }
}
