/**
 * Workspace project → UI Forge "ext-run" importer.
 *
 * Turns a normal App Builder project (a git repo edited by Claude Coder) into
 * the ui-forge run layout under <UI_FORGE_ROOT>/viewer/cache/ext-runs/<runId>/
 * so the Workspace Live / Replay views and the ui-forge replay renderer work on
 * it unchanged:
 *
 *   state.json   {spec:{title,type,pages}, phase, round, rounds:[{round,decision}], created, updated, source:'workspace'}
 *   events.jsonl {at, step:'commit'|'edit'|'shot', …}
 *   rounds/round-N/shots/home-1440.png, home-1440-full.png, home-390.png, home-390-full.png
 *
 * Steps = the project's first-parent git commits plus the per-agent-turn
 * checkpoints Workspace keeps (workspace.version.*), sampled evenly to at most
 * 12. Each step is exported with `git archive` into a temp dir, built when it is
 * a Vite app (node_modules borrowed from the live checkout, niced, CPU only) or
 * served as static files, and screenshotted with headless Chromium at 1440x900
 * and 390x844 (viewport + full page). Temp checkouts are deleted; only PNGs stay.
 */
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

export type TimelineSource = {
  sha: string;
  at: number;
  message: string;
  agent: string;
  kind: "commit" | "checkpoint";
};

export type ImportOptions = {
  directoryId: string;
  dirPath: string;
  name: string;
  extRunsDir: string;
  checkpoints?: Array<{ commit: string; createdAt: number; description: string }>;
  maxSteps?: number;
  /** Tests skip the browser. */
  screenshot?: (siteDir: string, outDir: string) => Promise<number>;
  now?: () => Date;
};

export type ImportJob = {
  runId: string;
  directoryId: string;
  state: "importing" | "done" | "error";
  step: number;
  steps: number;
  message: string;
  startedAt: number;
  finishedAt?: number;
};

const jobs = new Map<string, ImportJob>();

export function importJobs(): ImportJob[] {
  return [...jobs.values()];
}

export function importJobFor(directoryId: string): ImportJob | undefined {
  return [...jobs.values()].reverse().find((j) => j.directoryId === directoryId);
}

function run(
  cmd: string,
  args: string[],
  cwd: string,
  opts: { timeoutMs?: number; env?: NodeJS.ProcessEnv } = {},
) {
  return new Promise<string>((resolve, reject) => {
    execFile(
      cmd,
      args,
      {
        cwd,
        maxBuffer: 64 * 1024 * 1024,
        timeout: opts.timeoutMs ?? 60_000,
        env: { ...process.env, ...opts.env },
      },
      (err, stdout, stderr) =>
        err
          ? reject(
              new Error(`${cmd} ${args[0] ?? ""}: ${String(stderr || err.message).slice(0, 400)}`),
            )
          : resolve(stdout),
    );
  });
}

const git = (cwd: string, args: string[]) =>
  run("git", args, cwd, { env: { GIT_CONFIG_NOSYSTEM: "1" } });

export function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || "project"
  );
}

export function importRunId(name: string, now: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}${p(now.getHours())}${p(now.getMinutes())}`;
  return `ws-${slugify(name)}-${stamp}`;
}

/** Evenly sample at most `max` items, always keeping the first and the last. */
export function sampleEvenly<T>(items: T[], max: number): T[] {
  if (items.length <= max) return items.slice();
  if (max <= 1) return [items[items.length - 1]!];
  const out: T[] = [];
  const seen = new Set<number>();
  for (let i = 0; i < max; i++) {
    const idx = Math.round((i * (items.length - 1)) / (max - 1));
    if (!seen.has(idx)) {
      seen.add(idx);
      out.push(items[idx]!);
    }
  }
  return out;
}

export async function collectTimeline(
  dirPath: string,
  checkpoints: ImportOptions["checkpoints"] = [],
): Promise<TimelineSource[]> {
  const inside = (
    await git(dirPath, ["rev-parse", "--is-inside-work-tree"]).catch(() => "")
  ).trim();
  if (inside !== "true")
    throw new Error("This app is not a git repository, so it has no timeline to import");
  const log = await git(dirPath, [
    "log",
    "--first-parent",
    "-n",
    "400",
    "--format=%H%x1f%ct%x1f%an%x1f%s",
    "HEAD",
  ]).catch(() => "");
  const items: TimelineSource[] = [];
  for (const line of log.split("\n").filter(Boolean)) {
    const [sha, ct, author, subject] = line.split("\u001f");
    if (sha)
      items.push({
        sha,
        at: Number(ct) * 1000,
        message: subject ?? "",
        agent: author || "Git",
        kind: "commit",
      });
  }
  for (const c of checkpoints) {
    if (!c.commit || items.some((i) => i.sha === c.commit)) continue;
    const ok = await git(dirPath, ["cat-file", "-e", `${c.commit}^{commit}`]).then(
      () => true,
      () => false,
    );
    if (ok)
      items.push({
        sha: c.commit,
        at: c.createdAt,
        message: c.description,
        agent: "Claude Coder",
        kind: "checkpoint",
      });
  }
  items.sort((a, b) => a.at - b.at);
  if (!items.length) throw new Error("No commits found in this app's repository");
  return items;
}

async function exportCommit(dirPath: string, sha: string, dest: string): Promise<void> {
  fs.mkdirSync(dest, { recursive: true });
  await new Promise<void>((resolve, reject) => {
    const archive = spawn("git", ["archive", "--format=tar", sha], {
      cwd: dirPath,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const tar = spawn("tar", ["-x", "-C", dest], { stdio: ["pipe", "ignore", "pipe"] });
    archive.stdout.pipe(tar.stdin);
    let err = "";
    archive.stderr.on("data", (d) => (err += String(d)));
    tar.stderr.on("data", (d) => (err += String(d)));
    tar.on("close", (code) =>
      code === 0
        ? resolve()
        : reject(new Error(`git archive ${sha.slice(0, 7)} failed: ${err.slice(0, 300)}`)),
    );
    archive.on("error", reject);
    tar.on("error", reject);
  });
}

/**
 * Make a servable site dir out of a checkout: Vite apps are built (relative
 * base, node_modules borrowed from the live checkout); otherwise the first of
 * ., public/, dist/, build/ that has an index.html is served as is.
 */
export async function prepareSite(
  checkout: string,
  liveDir: string,
): Promise<{ siteDir: string | null; note: string }> {
  const pkgFile = path.join(checkout, "package.json");
  if (fs.existsSync(pkgFile)) {
    let pkg: {
      scripts?: Record<string, string>;
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    } = {};
    try {
      pkg = JSON.parse(fs.readFileSync(pkgFile, "utf8"));
    } catch {
      /* unreadable package.json: fall through to static */
    }
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    const viteBin = path.join(liveDir, "node_modules", "vite", "bin", "vite.js");
    if (deps.vite && fs.existsSync(viteBin)) {
      const nm = path.join(checkout, "node_modules");
      if (!fs.existsSync(nm)) fs.symlinkSync(path.join(liveDir, "node_modules"), nm, "dir");
      try {
        await run(
          "nice",
          [
            "-n",
            "12",
            process.execPath,
            viteBin,
            "build",
            "--base",
            "./",
            "--outDir",
            ".ib-dist",
            "--emptyOutDir",
            "--logLevel",
            "error",
          ],
          checkout,
          { timeoutMs: 180_000, env: { CUDA_VISIBLE_DEVICES: "", NODE_ENV: "production" } },
        );
        const out = path.join(checkout, ".ib-dist");
        if (fs.existsSync(path.join(out, "index.html")))
          return { siteDir: out, note: "vite build" };
      } catch (err) {
        return {
          siteDir: staticRoot(checkout),
          note: `build failed: ${(err as Error).message.slice(0, 160)}`,
        };
      }
    }
  }
  const root = staticRoot(checkout);
  return { siteDir: root, note: root ? "static" : "no index.html" };
}

function staticRoot(checkout: string): string | null {
  for (const d of [".", "public", "dist", "build", "site", "www"]) {
    const p = path.join(checkout, d);
    if (fs.existsSync(path.join(p, "index.html"))) return p;
  }
  return null;
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};

/** Loopback-only static server with SPA fallback; returns its base URL and a closer. */
export async function serveStatic(
  root: string,
): Promise<{ url: string; close: () => Promise<void> }> {
  const base = path.resolve(root);
  const server = http.createServer((req, res) => {
    const rel = decodeURIComponent(String(req.url ?? "/").split("?")[0] ?? "/");
    let file = path.resolve(base, `.${rel}`);
    if (file !== base && !file.startsWith(base + path.sep)) {
      res.writeHead(403).end();
      return;
    }
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      const idx = path.join(file, "index.html");
      file = fs.existsSync(idx) ? idx : path.join(base, "index.html");
    }
    fs.readFile(file, (err, buf) => {
      if (err) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, {
        "Content-Type": MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream",
      });
      res.end(buf);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${addr.port}/`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** Headless Chromium: the playwright-core default, else the newest ms-playwright build, else a system Chrome. */
export function resolveChromium(defaultPath?: string): string | undefined {
  const env = process.env.PLAYWRIGHT_CHROMIUM_PATH?.trim();
  if (env && fs.existsSync(env)) return env;
  if (defaultPath && fs.existsSync(defaultPath)) return defaultPath;
  const cache = path.join(os.homedir(), ".cache", "ms-playwright");
  const candidates: string[] = [];
  try {
    for (const d of fs.readdirSync(cache).sort().reverse()) {
      if (d.startsWith("chromium_headless_shell-"))
        candidates.push(
          path.join(cache, d, "chrome-headless-shell-linux64", "chrome-headless-shell"),
        );
      if (d.startsWith("chromium-"))
        candidates.push(
          path.join(cache, d, "chrome-linux64", "chrome"),
          path.join(cache, d, "chrome-linux", "chrome"),
        );
    }
  } catch {
    /* no cache */
  }
  candidates.push("/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome");
  return candidates.find((c) => fs.existsSync(c));
}

type Browserish = {
  newContext(o: unknown): Promise<{ newPage(): Promise<PageLike>; close(): Promise<void> }>;
  close(): Promise<void>;
};
type PageLike = {
  goto(url: string, o: unknown): Promise<unknown>;
  waitForTimeout(ms: number): Promise<void>;
  screenshot(o: { path: string; fullPage?: boolean }): Promise<unknown>;
  evaluate<T>(fn: () => T): Promise<T>;
};

async function launchBrowser(): Promise<Browserish> {
  const { chromium } = await import("playwright-core");
  const executablePath = resolveChromium(chromium.executablePath());
  // CPU only: never touch the GPU from the gateway.
  return (await chromium.launch({
    executablePath,
    headless: true,
    args: [
      "--no-sandbox",
      "--disable-gpu",
      "--disable-gpu-compositing",
      "--use-gl=swiftshader",
      "--disable-dev-shm-usage",
    ],
  })) as unknown as Browserish;
}

export const SHOT_SIZES = [
  { w: 1440, h: 900 },
  { w: 390, h: 844 },
] as const;

async function shootSite(browser: Browserish, url: string, outDir: string): Promise<number> {
  fs.mkdirSync(outDir, { recursive: true });
  let n = 0;
  for (const size of SHOT_SIZES) {
    const ctx = await browser.newContext({
      viewport: { width: size.w, height: size.h },
      deviceScaleFactor: 1,
      reducedMotion: "reduce",
    });
    try {
      const page = await ctx.newPage();
      await page.goto(url, { waitUntil: "networkidle", timeout: 25_000 }).catch(() => undefined);
      await page.waitForTimeout(900);
      await page.screenshot({ path: path.join(outDir, `home-${size.w}.png`) });
      // reveal lazy / scroll-triggered content before the full-page capture
      await page
        .evaluate(async () => {
          const h = document.documentElement.scrollHeight;
          for (let y = 0; y < Math.min(h, 30_000); y += 700) {
            window.scrollTo(0, y);
            await new Promise((r) => setTimeout(r, 60));
          }
          window.scrollTo(0, 0);
        })
        .catch(() => undefined);
      await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(outDir, `home-${size.w}-full.png`), fullPage: true });
      n += 2;
    } finally {
      await ctx.close().catch(() => undefined);
    }
  }
  return n;
}

function writeJson(file: string, value: unknown): void {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 1));
  fs.renameSync(tmp, file);
}

/**
 * Start an import in the background. Returns immediately with the run id; the
 * run dir is created first (phase "importing") so Live can follow it.
 */
export function startTimelineImport(opts: ImportOptions): ImportJob {
  const running = importJobFor(opts.directoryId);
  if (running?.state === "importing") return running;
  const now = (opts.now ?? (() => new Date()))();
  const runId = importRunId(opts.name, now);
  const job: ImportJob = {
    runId,
    directoryId: opts.directoryId,
    state: "importing",
    step: 0,
    steps: 0,
    message: "collecting commits",
    startedAt: Date.now(),
  };
  jobs.set(runId, job);
  void runImport(opts, job, now).catch((err) => {
    job.state = "error";
    job.message = err instanceof Error ? err.message : String(err);
    job.finishedAt = Date.now();
    try {
      const sf = path.join(opts.extRunsDir, runId, "state.json");
      const s = JSON.parse(fs.readFileSync(sf, "utf8"));
      writeJson(sf, { ...s, phase: "done", error: job.message, updated: new Date().toISOString() });
    } catch {
      /* nothing written yet */
    }
  });
  return job;
}

export async function runImport(opts: ImportOptions, job: ImportJob, now: Date): Promise<void> {
  const runDir = path.join(opts.extRunsDir, job.runId);
  fs.mkdirSync(path.join(runDir, "rounds"), { recursive: true });
  const created = now.toISOString();
  const state = {
    spec: {
      title: `${opts.name} — Workspace timeline`,
      brand: { name: opts.name },
      type: "website",
      pages: [{ id: "home", label: "Home", sections: [] as unknown[] }],
    },
    input: {
      brief: `Workspace app ${opts.name} (${opts.dirPath}) replayed from its git history and Claude Coder checkpoints.`,
      slug: slugify(opts.name),
    },
    phase: "importing",
    round: 0,
    rounds: [] as Array<{ round: number; decision: string; sha: string }>,
    best: null,
    created,
    updated: created,
    source: "workspace",
    workspace: { directoryId: opts.directoryId, path: opts.dirPath },
  };
  const eventsFile = path.join(runDir, "events.jsonl");
  const stateFile = path.join(runDir, "state.json");
  writeJson(stateFile, state);
  fs.writeFileSync(eventsFile, "");
  const event = (e: Record<string, unknown>) =>
    fs.appendFileSync(eventsFile, `${JSON.stringify(e)}\n`);

  const timeline = sampleEvenly(
    await collectTimeline(opts.dirPath, opts.checkpoints),
    opts.maxSteps ?? 12,
  );
  job.steps = timeline.length;
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ib-ws-timeline-"));
  let browser: Browserish | null = null;
  try {
    let prev: string | null = null;
    for (const [i, step] of timeline.entries()) {
      job.step = i + 1;
      job.message = `step ${i + 1}/${timeline.length} · ${step.sha.slice(0, 7)}`;
      const range: string[] = prev ? [prev, step.sha] : [`${step.sha}^!`];
      const numstat = await git(opts.dirPath, ["diff", "--numstat", ...range]).catch(() =>
        git(opts.dirPath, ["show", "--numstat", "--format=", step.sha]).catch(() => ""),
      );
      const changes = numstat
        .split("\n")
        .filter(Boolean)
        .map((l) => l.split("\t"))
        .filter((p) => p.length >= 3)
        .map(([add, del, file]) => ({ file: file!, add, del }));
      const at = new Date(step.at).toISOString();
      event({
        at,
        step: "commit",
        sha: step.sha,
        message: step.message,
        files: changes.map((c) => c.file),
        round: i,
        agent: step.agent,
        kind: step.kind,
      });
      for (const c of changes.slice(0, 6)) {
        event({
          at,
          step: "edit",
          file: c.file,
          tool: "edit",
          summary: c.add === "-" ? "binary" : `+${c.add} −${c.del}`,
          round: i,
          agent: step.agent,
        });
      }
      const checkout = path.join(tmpRoot, `step-${i}`);
      const shotDir = path.join(runDir, "rounds", `round-${i}`, "shots");
      let shots = 0;
      let note = "";
      try {
        await exportCommit(opts.dirPath, step.sha, checkout);
        const site = await prepareSite(checkout, opts.dirPath);
        note = site.note;
        if (site.siteDir) {
          if (opts.screenshot) shots = await opts.screenshot(site.siteDir, shotDir);
          else {
            browser ??= await launchBrowser();
            const srv = await serveStatic(site.siteDir);
            try {
              shots = await shootSite(browser, srv.url, shotDir);
            } finally {
              await srv.close();
            }
          }
        }
      } catch (err) {
        note = (err as Error).message.slice(0, 200);
      } finally {
        fs.rmSync(checkout, { recursive: true, force: true });
      }
      fs.mkdirSync(shotDir, { recursive: true });
      if (shots) event({ at: new Date(step.at + 1).toISOString(), step: "shot", round: i });
      else
        event({
          at: new Date(step.at + 1).toISOString(),
          step: "preview-skipped",
          round: i,
          reason: note || "nothing to render",
        });
      state.rounds.push({ round: i, decision: "commit", sha: step.sha });
      state.round = i;
      state.updated = new Date().toISOString();
      writeJson(stateFile, state);
      prev = step.sha;
    }
  } finally {
    await browser?.close().catch(() => undefined);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
  writeJson(stateFile, { ...state, phase: "done", updated: new Date().toISOString() });
  job.state = "done";
  job.message = `imported ${timeline.length} steps`;
  job.finishedAt = Date.now();
}
