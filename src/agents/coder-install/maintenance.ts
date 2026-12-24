/**
 * Keeping the AI CLIs healthy: version compare, broken/outdated detection,
 * a tiny real-prompt self-test, "update all", and an opt-in auto-update.
 *
 * Works the same on desktop, npm installs and cloud tenants: every path comes
 * from coder-install/paths.ts (a tenant's own volume in SaaS), and installs
 * run inside whichever machine serves the gateway.
 */

import fs from "node:fs";
import path from "node:path";

import { classifyBrainError, type BrainErrorInfo } from "../../shared/brain-errors.js";
import { describeBinSearch } from "../coder-backend/bin-detect.js";
import { CODER_CATALOG, getCoderEntry, type CoderCatalogEntry, type CoderId } from "./catalog.js";
import {
  getJob,
  managedBinPath,
  runProcess,
  scrubbedEnv,
  startJob,
  type CoderJob,
  type JobAction,
} from "./installer.js";
import { coderKeyEnv } from "./keys.js";
import { codersRoot } from "./paths.js";
import { cleanLogText } from "./redact.js";

// ── versions ──────────────────────────────────────────────────────────────

/** First x.y.z in a `--version` output ("2.1.319 (Claude Code)" → "2.1.319"). */
export function parseVersion(raw: string | undefined | null): string | undefined {
  const m = String(raw ?? "").match(/(\d+)\.(\d+)(?:\.(\d+))?(?:[-.]?([0-9A-Za-z.-]+))?/);
  if (!m) return undefined;
  return `${m[1]}.${m[2]}.${m[3] ?? "0"}${m[4] && !/^\d/.test(m[4]) ? `-${m[4]}` : ""}`;
}

/** Semver-ish compare: <0 when a is older than b. Pre-releases sort before releases. */
export function compareVersions(a: string, b: string): number {
  const split = (v: string) => {
    const [core, pre] = v.split("-", 2);
    return { nums: (core ?? "").split(".").map((n) => Number.parseInt(n, 10) || 0), pre };
  };
  const x = split(a);
  const y = split(b);
  for (let i = 0; i < 3; i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d) return d;
  }
  if (x.pre && !y.pre) return -1;
  if (!x.pre && y.pre) return 1;
  return (x.pre ?? "").localeCompare(y.pre ?? "");
}

export function isOlder(installed: string | undefined, latest: string | undefined | null): boolean {
  const a = parseVersion(installed);
  const b = parseVersion(latest);
  return Boolean(a && b && compareVersions(a, b) < 0);
}

// ── health ────────────────────────────────────────────────────────────────

export type CoderHealth = "ok" | "outdated" | "broken" | "not-installed";

/**
 * broken: the binary is there but won't even print its version (deleted
 * node, half-finished install, corrupt shim). outdated: newer release out.
 */
export function coderHealth(s: {
  installed: boolean;
  version?: string;
  error?: string;
  updateAvailable?: boolean;
}): { health: CoderHealth; reason?: string } {
  if (!s.installed) return { health: "not-installed" };
  if (!s.version && s.error)
    return { health: "broken", reason: cleanLogText(s.error).slice(0, 300) };
  if (s.updateAvailable) return { health: "outdated" };
  return { health: "ok" };
}

/**
 * Which action brings this coder up to date:
 *   managed      — InfiniBot's own copy: reinstall it at latest
 *   self         — a system install whose CLI has its own updater (`claude update`)
 *   managed-install — a system install: put a managed latest copy in front of it
 *   none         — nothing InfiniBot can do (manual installs)
 */
export function updateRoute(
  entry: Pick<CoderCatalogEntry, "selfUpdateArgs" | "install">,
  s: { managed: boolean; installed: boolean },
): { route: "managed" | "self" | "managed-install" | "none"; action: JobAction | null } {
  if (s.managed) return { route: "managed", action: "update" };
  if (s.installed && entry.selfUpdateArgs?.length) return { route: "self", action: "self-update" };
  if (entry.install.some((m) => m.kind !== "manual"))
    return { route: "managed-install", action: "install" };
  return { route: "none", action: null };
}

// ── self-test ─────────────────────────────────────────────────────────────

export const SELF_TEST_PROMPT = "Reply with exactly the word OK and nothing else.";

/** argv for a one-shot, read-only answer from each CLI (null = no headless mode). */
export function selfTestArgs(id: CoderId, prompt = SELF_TEST_PROMPT): string[] | null {
  switch (id) {
    case "claude-code":
      // No tools, no MCP: just "does the CLI + account answer".
      return ["-p", prompt, "--output-format", "text", "--strict-mcp-config", "--tools", ""];
    case "codex":
      return ["exec", "--skip-git-repo-check", "--sandbox", "read-only", prompt];
    case "gemini":
      return ["-p", prompt];
    case "opencode":
      return ["run", prompt];
    case "grok-build":
      return ["-p", prompt];
    case "qwen-code":
      return ["-p", prompt];
    default:
      return null;
  }
}

export type SelfTestResult = {
  ok: boolean;
  ms: number;
  binPath?: string;
  reply?: string;
  error?: BrainErrorInfo;
  /** Last lines of the CLI output (redacted), for "Details". */
  log: string[];
};

export async function runSelfTest(
  id: CoderId,
  opts: { timeoutMs?: number; run?: typeof runProcess } = {},
): Promise<SelfTestResult> {
  const entry = getCoderEntry(id);
  const started = Date.now();
  if (!entry)
    return { ok: false, ms: 0, log: [], error: classifyBrainError(`Unknown coder ${id}`) };
  const bin = managedBinPath(entry) ?? describeBinSearch(entry.bin).resolved;
  if (!bin) {
    return {
      ok: false,
      ms: 0,
      log: [],
      error: {
        ...classifyBrainError(`${entry.name} is not installed`, { backend: entry.id }),
        kind: "cli_outdated",
        title: `${entry.name} isn't installed`,
        message: `Install ${entry.name} to use it.`,
        actions: ["update_cli"],
      },
    };
  }
  const args = selfTestArgs(entry.id);
  if (!args) {
    return {
      ok: false,
      ms: 0,
      binPath: bin,
      log: [],
      error: classifyBrainError(`${entry.name} has no headless test mode`, { backend: entry.id }),
    };
  }
  const keys = coderKeyEnv(entry.id);
  const lines: string[] = [];
  const res = await (opts.run ?? runProcess)(bin, args, {
    cwd: fs.existsSync(codersRoot()) ? codersRoot() : undefined,
    env: scrubbedEnv(keys),
    timeoutMs: opts.timeoutMs ?? 120_000,
    onLine: (l) => {
      lines.push(l);
      if (lines.length > 80) lines.shift();
    },
  });
  const secrets = Object.values(keys);
  const log = lines.map((l) => cleanLogText(l, secrets)).slice(-30);
  const out = cleanLogText(res.output ?? "", secrets).trim();
  const ms = Date.now() - started;
  const reply =
    out
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .pop() ?? "";
  if (res.code === 0 && /\bOK\b/i.test(out)) {
    return { ok: true, ms, binPath: bin, reply: reply.slice(0, 120), log };
  }
  return {
    ok: false,
    ms,
    binPath: bin,
    reply: reply.slice(0, 200),
    log,
    error: classifyBrainError(out || `exit code ${res.code}`, { backend: brainBackendOf(entry) }),
  };
}

function brainBackendOf(entry: CoderCatalogEntry): string {
  return entry.id === "grok-build" ? "grok" : entry.id;
}

// ── auto-update ───────────────────────────────────────────────────────────

export type AutoUpdateState = { enabled: boolean; lastRunAt?: number; lastResult?: string[] };

function autoUpdateFile(): string {
  return path.join(codersRoot(), "auto-update.json");
}

export function readAutoUpdate(): AutoUpdateState {
  try {
    const raw = JSON.parse(fs.readFileSync(autoUpdateFile(), "utf8")) as Partial<AutoUpdateState>;
    return { enabled: raw.enabled === true, lastRunAt: raw.lastRunAt, lastResult: raw.lastResult };
  } catch {
    return { enabled: false };
  }
}

export function writeAutoUpdate(next: AutoUpdateState): AutoUpdateState {
  const file = autoUpdateFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  return next;
}

// ── update all ────────────────────────────────────────────────────────────

export type UpdatePlanItem = {
  id: CoderId;
  name: string;
  action: JobAction;
  from?: string;
  to?: string;
};

/** Which installed coders have an update and how each gets it. Pure. */
export function planUpdates(
  statuses: Array<{
    id: CoderId;
    installed: boolean;
    managed: boolean;
    version?: string;
    latestVersion?: string;
    updateAvailable?: boolean;
    health?: CoderHealth;
  }>,
  opts: { includeBroken?: boolean } = {},
): UpdatePlanItem[] {
  const out: UpdatePlanItem[] = [];
  for (const s of statuses) {
    const entry = CODER_CATALOG.find((e) => e.id === s.id);
    if (!entry || !s.installed) continue;
    if (s.health === "broken" && opts.includeBroken) {
      out.push({ id: s.id, name: entry.name, action: "repair", from: s.version });
      continue;
    }
    if (!s.updateAvailable) continue;
    const r = updateRoute(entry, s);
    if (r.action)
      out.push({
        id: s.id,
        name: entry.name,
        action: r.action,
        from: s.version,
        to: s.latestVersion,
      });
  }
  return out;
}

/**
 * Run the plan one coder at a time (parallel npm installs fight over the
 * cache). Resolves when all are done; each job is visible in coders.status.
 */
export async function runUpdatePlan(
  plan: UpdatePlanItem[],
  opts: { listener?: (job: CoderJob) => void; start?: typeof startJob } = {},
): Promise<Array<{ id: CoderId; ok: boolean; error?: string; version?: string }>> {
  const results: Array<{ id: CoderId; ok: boolean; error?: string; version?: string }> = [];
  for (const item of plan) {
    if (getJob(item.id) && !getJob(item.id)!.finishedAt) {
      results.push({ id: item.id, ok: false, error: "busy" });
      continue;
    }
    const started = (opts.start ?? startJob)(item.id, item.action, { listener: opts.listener });
    if (!started.ok) {
      results.push({ id: item.id, ok: false, error: started.message });
      continue;
    }
    const job = await started.done;
    results.push({ id: item.id, ok: job.ok === true, error: job.error, version: job.version });
  }
  return results;
}
