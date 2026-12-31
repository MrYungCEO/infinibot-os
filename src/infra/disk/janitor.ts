/**
 * Nightly disk janitor (systemd user timer `infinibot-disk-janitor.timer`, and
 * run at once by the disk guard below 15 GB free).
 *
 * Steps (each one independent; a failure is logged and the next step runs):
 *   worktrees  coder-run git worktrees → remove / strip build output / keep
 *              (rules in worktree-lifecycle.ts), then `git worktree prune`
 *   tmp        /tmp/ib-* and /tmp/IB-* older than 2 days that no process uses
 *              (scratch git worktrees go through the worktree rules instead)
 *   logs       gzip coder stdout/stderr logs + verification raw logs older than
 *              14 days (RESULT / verdict / review / proof files stay readable),
 *              gzip dated gateway logs older than 2 days, drop .gz > 30 days
 *
 * Opt-in steps (NEVER run by default — must be explicitly passed via --steps):
 *   docker     ONLY InfiniBot-labeled containers (`label=infinibot.managed=1`)
 *              older than 48h. Never touches user containers, images, or volumes.
 *   pnpm       `pnpm store prune` at most weekly
 *   npm        `npm cache verify`
 *
 * `dryRun` touches nothing and reports what would go. Every run appends a
 * summary to <stateDir>/disk-janitor/runs.jsonl and writes the full item list
 * to <stateDir>/disk-janitor/last-run.json (+ last-dry-run.json).
 */
import { execFileSync } from "node:child_process";
import {
  createReadStream,
  createWriteStream,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  statfsSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
  appendFileSync,
  truncateSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import zlib from "node:zlib";

import { resolveStateDir } from "../../config/paths.js";
import {
  listWorktrees,
  gitCommonDir,
  runGitSync,
  type GitRunner,
  type WorktreeEntry,
} from "./git-worktrees.js";
import { processesUsing, scanProcesses, type ProcInfo } from "./proc-usage.js";
import {
  DEFAULT_GRACE_HOURS,
  DEFAULT_STRIP_AFTER_HOURS,
  evaluateWorktree,
  gatherGitFacts,
  patchRunMeta,
  protectionReason,
  readRunMeta,
  removeWorktree,
  scanFileForPaths,
  stripBuildOutput,
  type WorktreeDecision,
  type WorktreeOwner,
} from "./worktree-lifecycle.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export type JanitorStep = "worktrees" | "tmp" | "docker" | "pnpm" | "npm" | "logs";
export const ALL_STEPS: JanitorStep[] = ["worktrees", "tmp", "docker", "pnpm", "npm", "logs"];
/** Default automatic steps: strictly InfiniBot-owned paths only. Never touches host Docker, pnpm, or npm. */
export const SAFE_DEFAULT_STEPS: JanitorStep[] = ["worktrees", "tmp", "logs"];
/** Ownership label required before stepDocker will ever touch a container. */
export const INFINIBOT_DOCKER_LABEL = "infinibot.managed=1";

export interface JanitorOptions {
  dryRun: boolean;
  steps?: JanitorStep[];
  reason?: string;
  stateDir?: string;
  tmpDir?: string;
  now?: number;
  graceHours?: number;
  stripAfterHours?: number;
  worktreeRemovalEnabled?: boolean;
  protectedPaths?: string[];
  tmpMaxAgeDays?: number;
  logMaxAgeDays?: number;
  /** Extra repos to scan beyond the ones durable runs worked in. */
  repos?: string[];
  git?: GitRunner;
  procs?: ProcInfo[] | null;
  /** Live tmux session names (default: tmux -L <socket> list-sessions). */
  aliveSessions?: Set<string>;
  /** Verdict per runId (default: verification/records.json). */
  verdicts?: Map<string, string>;
  /** Skip `git fetch origin` (tests). */
  noFetch?: boolean;
  /** Command runner for docker/pnpm/npm (tests). */
  exec?: (cmd: string, args: string[], timeoutMs: number) => string;
  log?: (line: string) => void;
}

export interface JanitorItem {
  step: JanitorStep;
  action: string;
  path?: string;
  bytes?: number;
  reasons?: string[];
  error?: string;
}

export interface JanitorReport {
  startedAt: string;
  finishedAt: string;
  dryRun: boolean;
  reason: string;
  freeBefore: number;
  freeAfter: number;
  /** Measured statfs delta (real runs) — other writers on the disk add noise. */
  freedBytes: number;
  /** Sum of item sizes (dry run: what would be freed; hardlinks counted once per item). */
  estimatedBytes: number;
  counts: Record<string, number>;
  items: JanitorItem[];
  errors: string[];
}

export function freeBytes(dir: string): number {
  try {
    const s = statfsSync(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return -1;
  }
}

export function fmtBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "?";
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(0)} MB`;
  return `${Math.round(n / 1024)} KB`;
}

/** Allocated bytes (`du -s`, same filesystem only), null on timeout/error. */
export function duBytes(p: string, timeoutMs = 120_000): number | null {
  try {
    const out = execFileSync("du", ["-sx", "--block-size=1", "--", p], {
      encoding: "utf8",
      timeout: timeoutMs,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const n = Number.parseInt(out.split(/\s/)[0] ?? "", 10);
    return Number.isFinite(n) ? n : null;
  } catch (err) {
    // du exits 1 on unreadable entries but still prints the total.
    const out = (err as { stdout?: string }).stdout;
    const n = Number.parseInt(String(out ?? "").split(/\s/)[0] ?? "", 10);
    return Number.isFinite(n) ? n : null;
  }
}

const defaultExec = (cmd: string, args: string[], timeoutMs: number): string =>
  execFileSync(cmd, args, {
    encoding: "utf8",
    timeout: timeoutMs,
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 16 * 1024 * 1024,
  });

function liveTmuxSessions(): Set<string> {
  const out = new Set<string>();
  for (const sock of [process.env.INFINIBOT_TMUX_SOCKET || "infinibot"]) {
    try {
      const s = execFileSync("tmux", ["-L", sock, "list-sessions", "-F", "#{session_name}"], {
        encoding: "utf8",
        timeout: 5000,
        stdio: ["ignore", "pipe", "ignore"],
      });
      for (const l of s.split("\n")) if (l.trim()) out.add(l.trim());
    } catch {
      /* no server */
    }
  }
  return out;
}

export function loadVerdicts(stateDir: string): Map<string, string> {
  const m = new Map<string, string>();
  try {
    const raw = JSON.parse(
      readFileSync(path.join(stateDir, "verification", "records.json"), "utf8"),
    ) as {
      records?: Array<{ runId?: string; state?: string }>;
    };
    for (const r of raw.records ?? []) if (r.runId && r.state) m.set(r.runId, r.state);
  } catch {
    /* none */
  }
  return m;
}

interface RunInfo {
  runId: string;
  dir: string;
  alive: boolean;
  endedAt?: number;
  created: Set<string>;
  mentioned?: Set<string>;
  meta: ReturnType<typeof readRunMeta>;
}

function tmuxNameFor(runId: string): string {
  return `infinibot_spawn_${runId.replace(/[^A-Za-z0-9]/g, "_")}`;
}

function loadRuns(stateDir: string, alive: Set<string>): RunInfo[] {
  const root = path.join(stateDir, "subagents", "durable");
  let names: string[] = [];
  try {
    names = readdirSync(root);
  } catch {
    return [];
  }
  const runs: RunInfo[] = [];
  for (const runId of names) {
    const dir = path.join(root, runId);
    const meta = readRunMeta(dir);
    if (!meta) continue;
    const session = typeof meta.tmuxSession === "string" ? meta.tmuxSession : tmuxNameFor(runId);
    const isAlive = alive.has(session);
    let endedAt = meta.endedAt;
    if (!isAlive && !endedAt) {
      for (const f of ["exit.code", "stdout.log", "stdout.log.gz", "meta.json"]) {
        try {
          endedAt = statSync(path.join(dir, f)).mtimeMs;
          break;
        } catch {
          /* next */
        }
      }
    }
    runs.push({
      runId,
      dir,
      alive: isAlive,
      endedAt,
      created: new Set((meta.worktreesCreated ?? []).map((r) => r.path)),
      mentioned: Array.isArray(meta.worktreesMentioned)
        ? new Set(meta.worktreesMentioned)
        : undefined,
      meta,
    });
  }
  return runs;
}

function reposFor(runs: RunInfo[], extra: string[], git: GitRunner): Map<string, string> {
  // commonDir → a usable checkout path
  const repos = new Map<string, string>();
  const tried = new Set<string>();
  const consider = (dir: string | undefined) => {
    if (!dir || tried.has(dir)) return;
    tried.add(dir);
    if (!existsSync(dir)) return;
    const common = gitCommonDir(dir, git);
    if (common && !repos.has(common)) repos.set(common, dir);
  };
  for (const r of extra) consider(r);
  for (const r of runs) {
    consider(r.meta?.repoRoot);
    consider(typeof r.meta?.cwd === "string" ? r.meta.cwd : undefined);
  }
  return repos;
}

async function stepWorktrees(
  o: Required<Pick<JanitorOptions, "dryRun">> & JanitorOptions,
  ctx: Ctx,
): Promise<void> {
  const git = o.git ?? runGitSync;
  const now = o.now ?? Date.now();
  const runs = loadRuns(ctx.stateDir, o.aliveSessions ?? liveTmuxSessions());
  const verdicts = o.verdicts ?? loadVerdicts(ctx.stateDir);
  const repos = reposFor(runs, o.repos ?? [], git);
  const tmp = (o.tmpDir ?? os.tmpdir()).replace(/\/+$/, "");
  const policy = {
    enabled: o.worktreeRemovalEnabled !== false,
    graceMs: (o.graceHours ?? DEFAULT_GRACE_HOURS) * HOUR,
    stripAfterMs: (o.stripAfterHours ?? DEFAULT_STRIP_AFTER_HOURS) * HOUR,
    now,
  };
  for (const [, repo] of repos) {
    if (!o.noFetch) {
      try {
        git(["fetch", "origin", "--quiet"], { cwd: repo, timeoutMs: 180_000 });
      } catch (err) {
        ctx.errors.push(`fetch ${repo}: ${String((err as Error).message).split("\n")[0]}`);
      }
    }
    let entries: WorktreeEntry[];
    try {
      entries = listWorktrees(repo, git);
    } catch (err) {
      ctx.errors.push(`worktree list ${repo}: ${(err as Error).message.split("\n")[0]}`);
      continue;
    }
    const candidates = entries.filter((e) => !e.isMain && !e.prunable && existsSync(e.path));
    const paths = candidates.map((e) => e.path);
    // Trees whose build output another tree links to (node_modules -> ../IB-x/node_modules)
    // must keep it: stripping/removing them would break the referrer.
    const linkedFrom = symlinkReferrers(entries.map((e) => e.path));
    // Ownership: diff-recorded creators + runs whose transcript names the tree.
    for (const r of runs) {
      if (r.mentioned && !r.alive) continue; // cached at a previous janitor run
      const found = new Set<string>();
      for (const f of ["stdout.log"]) {
        for (const p of await scanFileForPaths(path.join(r.dir, f), paths)) found.add(p);
      }
      if (r.meta?.cwd && paths.includes(r.meta.cwd)) found.add(r.meta.cwd);
      r.mentioned = new Set([...(r.mentioned ?? []), ...found]);
      if (!r.alive && !o.dryRun) {
        try {
          patchRunMeta(r.dir, (m) => {
            m.worktreesMentioned = [...(r.mentioned ?? [])];
            m.worktreesScannedAt = now;
          });
        } catch {
          /* read-only state dir */
        }
      }
    }
    for (const wt of candidates) {
      const owners: WorktreeOwner[] = [];
      for (const r of runs) {
        const created = r.created.has(wt.path);
        if (!created && !r.mentioned?.has(wt.path)) continue;
        const v = verdicts.get(r.runId);
        owners.push({
          runId: r.runId,
          alive: r.alive,
          endedAt: r.endedAt,
          verified: v === "verified" || v === "accepted",
          // Legacy runs (before diff recording) count as creators when their
          // own workdir was the tree or the tree's name carries their slug.
          created:
            created ||
            r.meta?.cwd === wt.path ||
            (r.meta?.worktreesAtStart === undefined && legacyCreated(r.runId, wt)),
        });
      }
      const scratch = wt.path.startsWith(`${tmp}/`) && /^(ib|IB)-/.test(path.basename(wt.path));
      const facts = {
        wt,
        protectedReason: protectionReason(wt.path, wt, ctx.protectedPaths),
        inUsePids: ctx.procs ? processesUsing(wt.path, ctx.procs) : [-1],
        owners,
        scratch,
        ...gatherGitFacts(wt, repo, git),
      };
      let d = evaluateWorktree(facts, policy);
      const refs = linkedFrom.get(wt.path);
      if (d.action !== "keep" && refs?.length) {
        d = {
          ...d,
          action: "keep",
          reasons: [`build output symlinked from ${refs.slice(0, 3).join(", ")}`, ...d.reasons],
        };
      }
      await applyWorktreeDecision(d, repo, o, ctx);
    }
    if (!o.dryRun) {
      try {
        git(["worktree", "prune"], { cwd: repo, timeoutMs: 60_000 });
      } catch {
        /* ignore */
      }
    }
  }
}

/** tree path → other trees whose node_modules/dist symlink points into it. */
export function symlinkReferrers(trees: string[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const sorted = [...trees].sort((a, b) => b.length - a.length);
  for (const t of trees) {
    for (const rel of ["node_modules", "ui/node_modules", "dist", "mobile/node_modules"]) {
      const p = path.join(t, rel);
      try {
        if (!lstatSync(p).isSymbolicLink()) continue;
        const target = realpathSync(p);
        const owner = sorted.find((x) => target === x || target.startsWith(`${x}/`));
        if (owner && owner !== t) out.set(owner, [...(out.get(owner) ?? []), t]);
      } catch {
        /* dangling link or missing */
      }
    }
  }
  return out;
}

/** Before diff recording existed: a run "created" a tree its brief/slug names, e.g. IB-disk-prevention ↔ coder-disk-…. */
function legacyCreated(runId: string, wt: WorktreeEntry): boolean {
  const slug = runId.replace(/^coder-/, "").replace(/-[a-z0-9]{4}$/, "");
  const words = slug.split("-").filter((w) => w.length >= 4);
  const hay = `${path.basename(wt.path)} ${wt.branch ?? ""}`.toLowerCase();
  return words.filter((w) => hay.includes(w)).length >= 2;
}

async function applyWorktreeDecision(
  d: WorktreeDecision,
  repo: string,
  o: JanitorOptions,
  ctx: Ctx,
): Promise<void> {
  if (d.action === "keep") {
    ctx.items.push({ step: "worktrees", action: "keep", path: d.path, reasons: d.reasons });
    return;
  }
  if (d.action === "strip") {
    const dirs = stripBuildOutput(d.path, { dryRun: true, git: o.git });
    if (dirs.length === 0) {
      ctx.items.push({
        step: "worktrees",
        action: "keep",
        path: d.path,
        reasons: [...d.reasons, "no build output"],
      });
      return;
    }
    const bytes = dirs.reduce((s, rel) => s + (duBytes(path.join(d.path, rel)) ?? 0), 0);
    try {
      if (!o.dryRun) stripBuildOutput(d.path, { dryRun: false, git: o.git });
      ctx.items.push({
        step: "worktrees",
        action: o.dryRun ? "would-strip" : "stripped",
        path: d.path,
        bytes,
        reasons: [...d.reasons, `removed ${dirs.join(", ")}`],
      });
    } catch (err) {
      ctx.items.push({
        step: "worktrees",
        action: "strip-failed",
        path: d.path,
        error: (err as Error).message,
      });
    }
    return;
  }
  const bytes = duBytes(d.path) ?? 0;
  if (o.dryRun) {
    ctx.items.push({
      step: "worktrees",
      action: "would-remove",
      path: d.path,
      bytes,
      reasons: d.reasons,
    });
    return;
  }
  try {
    removeWorktree(repo, d, { git: o.git, stateDir: ctx.stateDir });
    ctx.items.push({
      step: "worktrees",
      action: "removed",
      path: d.path,
      bytes,
      reasons: d.reasons,
    });
  } catch (err) {
    ctx.items.push({
      step: "worktrees",
      action: "remove-refused",
      path: d.path,
      error: String((err as Error).message).split("\n")[0],
    });
  }
}

function newestMtime(p: string, depth: number): number {
  let latest = 0;
  try {
    const st = lstatSync(p);
    latest = st.mtimeMs;
    if (depth > 0 && st.isDirectory()) {
      for (const n of readdirSync(p))
        latest = Math.max(latest, newestMtime(path.join(p, n), depth - 1));
    }
  } catch {
    /* vanished */
  }
  return latest;
}

function stepTmp(o: JanitorOptions, ctx: Ctx): void {
  const tmp = o.tmpDir ?? os.tmpdir();
  const now = o.now ?? Date.now();
  const maxAge = (o.tmpMaxAgeDays ?? 2) * DAY;
  let names: string[] = [];
  try {
    names = readdirSync(tmp);
  } catch {
    return;
  }
  for (const n of names) {
    if (!/^(ib|IB)-/.test(n)) continue;
    const p = path.join(tmp, n);
    let st;
    try {
      st = lstatSync(p);
    } catch {
      continue;
    }
    if (st.isDirectory() && existsSync(path.join(p, ".git"))) {
      const gitFile = path.join(p, ".git");
      // A registered git worktree goes through the worktree rules (its repo is
      // scanned in the worktrees step). An orphan whose repo is gone is plain scratch.
      let orphan = false;
      try {
        const txt = readFileSync(gitFile, "utf8");
        const m = /^gitdir:\s*(.+)$/m.exec(txt);
        orphan = Boolean(m && !existsSync(m[1].trim()));
      } catch {
        orphan = false; // .git is a directory → a real repo, never touch
      }
      if (!orphan) {
        ctx.items.push({
          step: "tmp",
          action: "keep",
          path: p,
          reasons: ["git worktree/repo (worktree rules)"],
        });
        continue;
      }
    }
    const age = now - newestMtime(p, 2);
    if (age < maxAge) {
      ctx.items.push({
        step: "tmp",
        action: "keep",
        path: p,
        reasons: [`recent (${Math.round(age / HOUR)}h)`],
      });
      continue;
    }
    const users = ctx.procs ? processesUsing(p, ctx.procs) : [-1];
    if (users.length > 0) {
      ctx.items.push({
        step: "tmp",
        action: "keep",
        path: p,
        reasons: [
          ctx.procs ? `in use by pid ${users.slice(0, 5).join(",")}` : "process scan unavailable",
        ],
      });
      continue;
    }
    const bytes = st.isDirectory() ? (duBytes(p) ?? 0) : st.blocks * 512;
    if (o.dryRun) {
      ctx.items.push({
        step: "tmp",
        action: "would-delete",
        path: p,
        bytes,
        reasons: [`idle ${Math.round(age / DAY)}d`],
      });
      continue;
    }
    try {
      rmSync(p, { recursive: true, force: true });
      ctx.items.push({
        step: "tmp",
        action: "deleted",
        path: p,
        bytes,
        reasons: [`idle ${Math.round(age / DAY)}d`],
      });
    } catch (err) {
      ctx.items.push({
        step: "tmp",
        action: "delete-failed",
        path: p,
        error: (err as Error).message,
      });
    }
  }
}

function parseReclaimed(out: string): number {
  const m = /Total reclaimed space:\s*([\d.]+)\s*([kKMGT]?B)/.exec(out);
  if (!m) return 0;
  const mult: Record<string, number> = { B: 1, kB: 1e3, KB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12 };
  return Math.round(Number(m[1]) * (mult[m[2]] ?? 1));
}

function stepDocker(o: JanitorOptions, ctx: Ctx): void {
  const exec = o.exec ?? defaultExec;
  try {
    exec("docker", ["version", "--format", "{{.Server.Version}}"], 15_000);
  } catch {
    ctx.items.push({ step: "docker", action: "skip", reasons: ["docker not reachable"] });
    return;
  }
  // SAFETY INVARIANT: Never touch any container without InfiniBot's explicit
  // ownership label (`infinibot.managed=1`), and NEVER prune images, volumes,
  // or networks. User containers and project data must never be deleted.
  const labelFilter = `label=${INFINIBOT_DOCKER_LABEL}`;
  if (o.dryRun) {
    const stopped = exec(
      "docker",
      [
        "ps",
        "-a",
        "-q",
        "--filter",
        labelFilter,
        "--filter",
        "status=exited",
        "--filter",
        "status=created",
        "--filter",
        "status=dead",
      ],
      30_000,
    )
      .split("\n")
      .filter(Boolean).length;
    ctx.items.push({
      step: "docker",
      action: "would-prune",
      reasons: [
        `${stopped} stopped InfiniBot-managed container(s) (${labelFilter}, older than 48h only)`,
        "non-InfiniBot containers, images, and volumes are never touched",
      ],
    });
    return;
  }
  const args = ["container", "prune", "-f", "--filter", labelFilter, "--filter", "until=48h"];
  try {
    const out = exec("docker", args, 600_000);
    ctx.items.push({
      step: "docker",
      action: "docker container prune",
      bytes: parseReclaimed(out),
    });
  } catch (err) {
    ctx.items.push({
      step: "docker",
      action: "docker container prune",
      error: (err as Error).message.split("\n")[0],
    });
  }
}

/** pnpm itself is the program (argv0, or node's script) running install/add/update. */
export function isPnpmInstall(cmdline: string): boolean {
  return (
    /^(?:\S*\/)?(?:node\S*\s+\S*\/)?(?:pnpm|pnpm\.c?js)\s+(?:\S+\s+)*?(?:install|i|add|update|up)(?:\s|$)/.test(
      cmdline.trim(),
    ) && !/^\S*claude\b/.test(cmdline)
  );
}

function stepPnpm(o: JanitorOptions, ctx: Ctx, statePath: string): void {
  const now = o.now ?? Date.now();
  let last = 0;
  try {
    last = Number(
      (JSON.parse(readFileSync(statePath, "utf8")) as { lastPnpmPrune?: number }).lastPnpmPrune ??
        0,
    );
  } catch {
    /* first run */
  }
  if (now - last < 7 * DAY) {
    ctx.items.push({
      step: "pnpm",
      action: "skip",
      reasons: [`weekly; last prune ${new Date(last).toISOString()}`],
    });
    return;
  }
  // A prune during a concurrent install can delete packages it is linking.
  const installing = (ctx.procs ?? []).filter((p) => isPnpmInstall(p.cmdline));
  if (ctx.procs === null || installing.length > 0) {
    ctx.items.push({
      step: "pnpm",
      action: "skip",
      reasons: [
        ctx.procs === null
          ? "process scan unavailable"
          : `pnpm install running (pid ${installing[0].pid})`,
      ],
    });
    return;
  }
  if (o.dryRun) {
    ctx.items.push({ step: "pnpm", action: "would-prune", reasons: ["pnpm store prune (weekly)"] });
    return;
  }
  const exec = o.exec ?? defaultExec;
  try {
    exec("pnpm", ["store", "prune"], 1_800_000);
    ctx.items.push({ step: "pnpm", action: "pnpm store prune" });
    ctx.state.lastPnpmPrune = now;
  } catch (err) {
    ctx.items.push({
      step: "pnpm",
      action: "pnpm store prune",
      error: (err as Error).message.split("\n")[0],
    });
  }
}

function stepNpm(o: JanitorOptions, ctx: Ctx): void {
  if (o.dryRun) {
    ctx.items.push({
      step: "npm",
      action: "would-verify",
      reasons: ["npm cache verify (garbage-collects the cache)"],
    });
    return;
  }
  const exec = o.exec ?? defaultExec;
  try {
    const out = exec("npm", ["cache", "verify"], 900_000);
    const m = /Content garbage-collected:\s*\d+\s*\((\d+) bytes\)/.exec(out);
    ctx.items.push({ step: "npm", action: "npm cache verify", bytes: m ? Number(m[1]) : 0 });
  } catch (err) {
    ctx.items.push({
      step: "npm",
      action: "npm cache verify",
      error: (err as Error).message.split("\n")[0],
    });
  }
}

/** Files that must stay readable (RESULT/verdict/proof/review JSON etc). */
export function isKeepReadable(name: string): boolean {
  return /RESULT|verdict|PROOF|review|records|INCLUDE_IN|summary|meta\.json|exit\.code/i.test(name);
}

const COMPRESSIBLE = /\.(log|txt|out|ndjson|jsonl)$/i;

async function gzipFile(file: string, opts: { truncateInstead?: boolean } = {}): Promise<string> {
  const st = statSync(file);
  let gz = `${file}.gz`;
  if (existsSync(gz)) gz = `${file}.${Math.round(st.mtimeMs)}.gz`;
  const tmp = `${gz}.tmp-${process.pid}`;
  await pipeline(createReadStream(file), zlib.createGzip({ level: 6 }), createWriteStream(tmp));
  renameSync(tmp, gz);
  // Keep the original mtime so age-based rules keep working on the .gz.
  utimesSync(gz, st.atime, st.mtime);
  if (opts.truncateInstead) truncateSync(file, 0);
  else unlinkSync(file);
  return gz;
}

async function compressCandidate(
  p: string,
  o: JanitorOptions,
  ctx: Ctx,
  minAgeMs: number,
  opts: { truncateInstead?: boolean } = {},
): Promise<void> {
  const now = o.now ?? Date.now();
  let st;
  try {
    st = statSync(p);
  } catch {
    return;
  }
  if (!st.isFile() || now - st.mtimeMs < minAgeMs || st.size < 4096) return;
  if (o.dryRun) {
    ctx.items.push({
      step: "logs",
      action: "would-gzip",
      path: p,
      bytes: Math.round(st.size * 0.85),
    });
    return;
  }
  try {
    const gz = await gzipFile(p, opts);
    const gzSize = statSync(gz).size;
    ctx.items.push({
      step: "logs",
      action: "gzipped",
      path: p,
      bytes: Math.max(0, st.size - gzSize),
    });
  } catch (err) {
    ctx.items.push({ step: "logs", action: "gzip-failed", path: p, error: (err as Error).message });
  }
}

async function stepLogs(o: JanitorOptions, ctx: Ctx): Promise<void> {
  const now = o.now ?? Date.now();
  const maxAge = (o.logMaxAgeDays ?? 14) * DAY;
  const alive = o.aliveSessions ?? liveTmuxSessions();
  // 1. coder run stdout/stderr (finished runs only).
  const durable = path.join(ctx.stateDir, "subagents", "durable");
  for (const runId of safeReaddir(durable)) {
    if (alive.has(tmuxNameFor(runId))) continue;
    for (const f of ["stdout.log", "stderr.log"])
      await compressCandidate(path.join(durable, runId, f), o, ctx, maxAge);
  }
  // 2. verification raw logs (never the verdict/RESULT/proof files or the root store).
  const ver = path.join(ctx.stateDir, "verification");
  const walk = async (dir: string, depth: number) => {
    for (const n of safeReaddir(dir)) {
      const p = path.join(dir, n);
      let st;
      try {
        st = lstatSync(p);
      } catch {
        continue;
      }
      if (st.isDirectory() && depth < 4) await walk(p, depth + 1);
      else if (
        st.isFile() &&
        depth > 0 &&
        COMPRESSIBLE.test(n) &&
        !isKeepReadable(n) &&
        st.size >= 256 * 1024
      ) {
        await compressCandidate(p, o, ctx, maxAge);
      }
    }
  };
  await walk(ver, 0);
  // 3. gateway logs: dated files older than 2 days → .gz; .gz older than 30 days → delete.
  const logs = path.join(ctx.stateDir, "logs");
  for (const n of safeReaddir(logs)) {
    const p = path.join(logs, n);
    let st;
    try {
      st = statSync(p);
    } catch {
      continue;
    }
    if (!st.isFile()) continue;
    if (n.endsWith(".gz")) {
      if (now - st.mtimeMs > 30 * DAY) {
        if (!o.dryRun) unlinkSync(p);
        ctx.items.push({
          step: "logs",
          action: o.dryRun ? "would-delete" : "deleted",
          path: p,
          bytes: st.size,
        });
      }
      continue;
    }
    if (!/\.log$/.test(n)) continue;
    const today = new Date(now).toISOString().slice(0, 10);
    if (n.includes(today)) {
      // Live log: rotate only when huge (copy + truncate keeps the writer's fd valid).
      if (st.size > 512 * 1024 * 1024)
        await compressCandidate(p, o, ctx, 0, { truncateInstead: true });
      continue;
    }
    await compressCandidate(p, o, ctx, 2 * DAY);
  }
}

function safeReaddir(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

interface Ctx {
  stateDir: string;
  items: JanitorItem[];
  errors: string[];
  procs: ProcInfo[] | null;
  protectedPaths: string[];
  state: { lastPnpmPrune?: number; [k: string]: unknown };
}

export function janitorDir(stateDir = resolveStateDir()): string {
  return path.join(stateDir, "disk-janitor");
}

export async function runDiskJanitor(opts: JanitorOptions): Promise<JanitorReport> {
  const stateDir = opts.stateDir ?? resolveStateDir();
  const dir = janitorDir(stateDir);
  mkdirSync(dir, { recursive: true });
  const statePath = path.join(dir, "state.json");
  let state: Ctx["state"] = {};
  try {
    state = JSON.parse(readFileSync(statePath, "utf8")) as Ctx["state"];
  } catch {
    state = {};
  }
  const log = opts.log ?? (() => {});
  const ctx: Ctx = {
    stateDir,
    items: [],
    errors: [],
    procs: opts.procs !== undefined ? opts.procs : scanProcesses(),
    protectedPaths: [...(opts.protectedPaths ?? [])],
    state,
  };
  const steps = opts.steps ?? SAFE_DEFAULT_STEPS;
  const startedAt = new Date(opts.now ?? Date.now()).toISOString();
  const freeBefore = freeBytes(stateDir);
  for (const step of steps) {
    log(`step ${step}${opts.dryRun ? " (dry run)" : ""}`);
    try {
      if (step === "worktrees") await stepWorktrees(opts, ctx);
      else if (step === "tmp") stepTmp(opts, ctx);
      else if (step === "docker") stepDocker(opts, ctx);
      else if (step === "pnpm") stepPnpm(opts, ctx, statePath);
      else if (step === "npm") stepNpm(opts, ctx);
      else if (step === "logs") await stepLogs(opts, ctx);
    } catch (err) {
      ctx.errors.push(`${step}: ${(err as Error).message}`);
    }
  }
  const freeAfter = freeBytes(stateDir);
  const counts: Record<string, number> = {};
  for (const it of ctx.items)
    counts[`${it.step}:${it.action}`] = (counts[`${it.step}:${it.action}`] ?? 0) + 1;
  const estimatedBytes = ctx.items
    .filter((i) => !/keep|skip|fail|refused/.test(i.action))
    .reduce((s, i) => s + (i.bytes ?? 0), 0);
  const report: JanitorReport = {
    startedAt,
    finishedAt: new Date().toISOString(),
    dryRun: opts.dryRun,
    reason: opts.reason ?? "manual",
    freeBefore,
    freeAfter,
    freedBytes: opts.dryRun ? 0 : Math.max(0, freeAfter - freeBefore),
    estimatedBytes,
    counts,
    items: ctx.items,
    errors: ctx.errors,
  };
  if (!opts.dryRun) {
    state.lastRunAt = Date.now();
    writeFileSync(statePath, JSON.stringify(state, null, 2));
  }
  writeFileSync(
    path.join(dir, opts.dryRun ? "last-dry-run.json" : "last-run.json"),
    JSON.stringify(report, null, 2),
  );
  const { items: _items, ...summary } = report;
  appendFileSync(path.join(dir, "runs.jsonl"), `${JSON.stringify(summary)}\n`);
  return report;
}

export function formatJanitorSummary(r: JanitorReport): string {
  const byStep = new Map<string, { n: number; bytes: number }>();
  for (const it of r.items) {
    if (/keep|skip/.test(it.action)) continue;
    const k = `${it.step} ${it.action}`;
    const cur = byStep.get(k) ?? { n: 0, bytes: 0 };
    cur.n++;
    cur.bytes += it.bytes ?? 0;
    byStep.set(k, cur);
  }
  const kept = r.items.filter((i) => i.step === "worktrees" && i.action === "keep").length;
  const lines = [
    `Disk janitor ${r.dryRun ? "DRY RUN" : "run"} (${r.reason}) ${r.startedAt}`,
    `free before ${fmtBytes(r.freeBefore)} → after ${fmtBytes(r.freeAfter)}${r.dryRun ? "" : ` (freed ≈ ${fmtBytes(r.freedBytes)})`}; items total ${fmtBytes(r.estimatedBytes)}`,
    ...[...byStep].map(([k, v]) => `  ${k}: ${v.n}${v.bytes ? ` (${fmtBytes(v.bytes)})` : ""}`),
    `  worktrees kept: ${kept}`,
  ];
  if (r.errors.length) lines.push(`errors: ${r.errors.slice(0, 5).join(" | ")}`);
  return lines.join("\n");
}
