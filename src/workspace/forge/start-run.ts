/**
 * Start a UI Forge build from App Builder, the way the ui-forge skill does:
 *
 *   nice ionice node <UI_FORGE_ROOT>/bin/ui-forge.mjs new --type … --brief … [--ref …]
 *
 * The CLI runs detached with its output in a log file, so a gateway restart does
 * not end the build. One build at a time (they share one local model), whether it
 * was started here or from a terminal.
 */
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { resolveStateDir } from "../../config/paths.js";
import { forgeRoot, getTimeline } from "./ui-forge.js";

export type ForgeStartInput = { brief: string; type: "website" | "dashboard"; ref: string | null };

export type ForgeJob = {
  jobId: string;
  pid: number;
  /** null while the CLI is still reading the reference (it names the run after that). */
  runId: string | null;
  state: "preparing" | "running" | "done" | "failed";
  brief: string;
  startedAt: number;
  error: string | null;
};

export class ForgeStartError extends Error {
  constructor(
    readonly code: "FORGE_BUSY" | "FORGE_MODEL_DOWN" | "FORGE_INVALID" | "FORGE_UNAVAILABLE",
    message: string,
  ) {
    super(message);
  }
}

const MIN_BRIEF = 12;
const MAX_BRIEF = 8_000;

export function parseStartInput(params: Record<string, unknown>): ForgeStartInput {
  // The CLI reads a value that begins with "--" as the next flag.
  const brief = (typeof params.brief === "string" ? params.brief : "")
    .trim()
    .replace(/^[-\s]+/, "");
  if (brief.length < MIN_BRIEF) {
    throw new ForgeStartError("FORGE_INVALID", "Describe the site in a sentence or two first");
  }
  if (brief.length > MAX_BRIEF) {
    throw new ForgeStartError(
      "FORGE_INVALID",
      `Keep the description under ${MAX_BRIEF} characters`,
    );
  }
  const raw = typeof params.ref === "string" ? params.ref.trim() : "";
  let ref: string | null = null;
  if (raw) {
    try {
      const u = new URL(raw);
      if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("scheme");
      ref = u.href;
    } catch {
      throw new ForgeStartError("FORGE_INVALID", "The reference must be a full http(s) link");
    }
  }
  return { brief, type: params.type === "dashboard" ? "dashboard" : "website", ref };
}

// ── Job record (survives a gateway restart) ─────────────────────────

const jobDir = () => path.join(resolveStateDir(), "ui-forge");
const jobFile = () => path.join(jobDir(), "job.json");
const logFile = (jobId: string) => path.join(jobDir(), `${jobId}.log`);

type JobRecord = Pick<ForgeJob, "jobId" | "pid" | "brief" | "startedAt">;

function readRecord(): JobRecord | null {
  try {
    return JSON.parse(fs.readFileSync(jobFile(), "utf8")) as JobRecord;
  } catch {
    return null;
  }
}

/** The build this process started. /proc still shows our own command line until the child has exec'd. */
let own: ChildProcess | null = null;

function alive(pid: number): boolean {
  if (own?.pid === pid) return own.exitCode === null && own.signalCode === null;
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    // A finished child stays a zombie until reaped, and pids are reused.
    const cmd = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8");
    return cmd.includes("ui-forge");
  } catch {
    return !fs.existsSync("/proc/self");
  }
}

function readLog(jobId: string): string {
  try {
    return fs.readFileSync(logFile(jobId), "utf8");
  } catch {
    return "";
  }
}

/** The last build started from App Builder, or null. */
export function currentForgeJob(): ForgeJob | null {
  const rec = readRecord();
  if (!rec) return null;
  const running = alive(rec.pid);
  const log = readLog(rec.jobId);
  const runId = /^run: ([\w.-]+)/m.exec(log)?.[1] ?? null;
  const error = running ? null : (/^ui-forge error: (.+)$/m.exec(log)?.[1] ?? null);
  const state = running ? (runId ? "running" : "preparing") : error || !runId ? "failed" : "done";
  return {
    ...rec,
    runId,
    state,
    error:
      state === "failed"
        ? (error?.replace(/^Error: /, "").slice(0, 300) ??
          "UI Forge stopped before the build began")
        : null,
  };
}

// ── Guards ──────────────────────────────────────────────────────────

function modelBaseUrl(root: string): string {
  const read = (name: string) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(root, name), "utf8"));
    } catch {
      return null;
    }
  };
  const url =
    read("forge.config.local.json")?.roles?.coder?.baseUrl ??
    read("forge.config.json")?.roles?.coder?.baseUrl;
  return typeof url === "string" ? url.replace(/\/+$/, "") : "http://localhost:8095/v1";
}

async function assertModelUp(root: string): Promise<void> {
  const base = modelBaseUrl(root);
  try {
    const res = await fetch(`${base}/models`, { signal: AbortSignal.timeout(4_000) });
    await res.body?.cancel();
    if (res.ok) return;
  } catch {
    /* refused or timed out */
  }
  const port = new URL(base).port;
  throw new ForgeStartError(
    "FORGE_MODEL_DOWN",
    `The local model that builds sites (Basalt, port ${port || "80"}) isn't running. Start it in Local Models, then try again.`,
  );
}

async function assertIdle(): Promise<void> {
  const job = currentForgeJob();
  if (job?.state === "preparing" || job?.state === "running") {
    throw new ForgeStartError(
      "FORGE_BUSY",
      "A site is already being built. Wait for it to finish.",
    );
  }
  const tl = await getTimeline();
  // A run of ours that just died still looks live for 10 minutes; its process says otherwise.
  const other = tl
    .listRuns()
    .find((r) => r.live && (r.source ?? "ui-forge") === "ui-forge" && r.id !== job?.runId);
  if (other) {
    throw new ForgeStartError(
      "FORGE_BUSY",
      `“${other.title}” is being built right now. Wait for it to finish.`,
    );
  }
}

const which = (name: string): string | null =>
  (process.env.PATH ?? "")
    .split(path.delimiter)
    .map((d) => path.join(d, name))
    .find((f) => fs.existsSync(f)) ?? null;

let starting = false;

export async function startForgeRun(
  input: ForgeStartInput,
  opts: { waitMs?: number } = {},
): Promise<ForgeJob> {
  if (starting) throw new ForgeStartError("FORGE_BUSY", "A build is already starting");
  starting = true;
  try {
    const root = forgeRoot();
    const cli = path.join(root, "bin", "ui-forge.mjs");
    if (!fs.existsSync(cli)) {
      throw new ForgeStartError("FORGE_UNAVAILABLE", "UI Forge isn't installed on this machine");
    }
    await assertIdle();
    await assertModelUp(root);

    const args = [process.execPath, cli, "new", "--type", input.type, "--brief", input.brief];
    if (input.ref) args.push("--ref", input.ref);
    const ionice = which("ionice");
    if (ionice) args.unshift(ionice, "-c", "3");
    const nice = which("nice");
    if (nice) args.unshift(nice, "-n", "10");

    const jobId = `job-${Date.now().toString(36)}`;
    fs.mkdirSync(jobDir(), { recursive: true });
    const previous = readRecord();
    if (previous) fs.rmSync(logFile(previous.jobId), { force: true });
    const log = fs.openSync(logFile(jobId), "a");
    const child = spawn(args[0]!, args.slice(1), {
      cwd: root,
      detached: true,
      stdio: ["ignore", log, log],
    });
    fs.closeSync(log);
    const failed = new Promise<never>((_, reject) => child.once("error", reject));
    failed.catch(() => {});
    if (!child.pid) await failed;
    child.unref();
    own = child;
    const record: JobRecord = {
      jobId,
      pid: child.pid!,
      brief: input.brief,
      startedAt: Date.now(),
    };
    fs.writeFileSync(jobFile(), JSON.stringify(record));

    // Without a reference the run is named at once; with one, the caller polls startStatus.
    const until = Date.now() + (opts.waitMs ?? 8_000);
    let job = currentForgeJob()!;
    while (job.state === "preparing" && Date.now() < until) {
      await new Promise((r) => setTimeout(r, 200));
      job = currentForgeJob()!;
    }
    return job;
  } finally {
    starting = false;
  }
}
