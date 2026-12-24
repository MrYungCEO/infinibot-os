/**
 * Reaper for finished durable coder sessions.
 *
 * A durable coder run lives in a detached tmux session `infinibot_spawn_<key>`
 * (see durable-spawn.ts). When the CLI never exits after its work is done
 * (idle interactive claude/codex, a CLI waiting on a closed MCP server, …) the
 * session — with the CLI and all its MCP servers, ~130 MB+ — stayed alive for
 * days after the run was verified/failed. This reaps them:
 *
 *   1. Grace reap: the run is TERMINAL (verified / unverified / failed /
 *      stalled / accepted / rejected) and its session is detached → kill the
 *      session's process tree once `reapFinishedAfterMinutes` (default 30)
 *      have passed since the run ended.
 *   2. Stale sweep (periodic + once at startup): a detached
 *      `infinibot_spawn_coder_*` session whose run is terminal or UNKNOWN to
 *      this instance and that has been idle (no tmux activity) for
 *      `reapStaleAfterHours` (default 24).
 *
 * NEVER reaped: attached sessions (someone is watching), anything not named
 * `infinibot_spawn_*` (infinibot_chat*, infinibot_term_*, foreign sessions),
 * runs that are still active (running / reviewing / continuing /
 * interrupted, or registry-only runs without an end time), and runs waiting
 * on a human (needs_input / needs_owner / blocked). Gateway restarts never
 * kill anything by themselves — running tmux agents keep surviving them.
 *
 * Only processes go away: the run's logs, transcript and verification record
 * stay on disk, so history keeps working. The tmux session simply drops out of
 * `terminal.listReattachable`; restoring it opens a fresh shell in its cwd.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { loadConfig } from "../../config/config.js";
import type { InfinibotConfig } from "../../config/types.infinibot.js";
import { createSubsystemLogger } from "../../logging/subsystem.js";
import {
  collectDescendants,
  readProcTable,
  sumRssMb,
  type ProcEntry,
} from "../../process/proc-tree.js";
import { resolveTmuxSocketName } from "../../terminal/tmux-socket.js";

const log = createSubsystemLogger("durable-reaper");
const execFileAsync = promisify(execFile);

export const DEFAULT_REAP_FINISHED_AFTER_MINUTES = 30;
export const DEFAULT_REAP_STALE_AFTER_HOURS = 24;
const SWEEP_INTERVAL_MS = 5 * 60_000;
const STARTUP_DELAY_MS = 45_000;
const KILL_GRACE_MS = 5000;

export const SPAWN_SESSION_PREFIX = "infinibot_spawn_";
const CODER_SESSION_PREFIX = "infinibot_spawn_coder_";

// ── Types ───────────────────────────────────────────────────────────────────

export type TmuxSessionInfo = {
  name: string;
  attached: number;
  createdAtMs: number;
  activityAtMs: number;
};

export type RunLiveness =
  /** Still working: never touch. */
  | { kind: "active"; runId: string }
  /** Waiting on a human (needs_input / needs_owner / blocked): never touch. */
  | { kind: "hold"; runId: string }
  /** Finished: reap after the grace. */
  | { kind: "terminal"; runId: string; endedAtMs: number }
  /** Not a run this instance knows. */
  | { kind: "unknown" };

export type ReapCandidate = {
  session: string;
  runId?: string;
  reason: "finished" | "stale";
};

export type ReaperSettings = { finishedGraceMs: number; staleMs: number };

export function resolveReaperSettings(cfg?: InfinibotConfig): ReaperSettings {
  const sub = cfg?.agents?.defaults?.subagents;
  const minutes = sub?.reapFinishedAfterMinutes ?? DEFAULT_REAP_FINISHED_AFTER_MINUTES;
  const hours = sub?.reapStaleAfterHours ?? DEFAULT_REAP_STALE_AFTER_HOURS;
  return {
    finishedGraceMs: Math.max(0, minutes) * 60_000,
    staleMs: Math.max(0, hours) * 3_600_000,
  };
}

// ── Selection (pure) ────────────────────────────────────────────────────────

/** Sanitize like tmuxSessionName(`spawn-<key>`). */
export function spawnSessionNameForKey(key: string): string {
  return SPAWN_SESSION_PREFIX + key.replace(/[^a-zA-Z0-9_]/g, "_");
}

/**
 * Pick the sessions to reap. Pure: every input is injected so the rules are
 * unit-testable without tmux.
 */
export function selectReapableSessions(params: {
  sessions: readonly TmuxSessionInfo[];
  resolveRun: (sessionName: string) => RunLiveness;
  now: number;
  settings: ReaperSettings;
}): ReapCandidate[] {
  const { now, settings } = params;
  const out: ReapCandidate[] = [];
  for (const s of params.sessions) {
    if (!s.name.startsWith(SPAWN_SESSION_PREFIX)) continue;
    if (s.attached > 0) continue;
    const run = params.resolveRun(s.name);
    if (run.kind === "active" || run.kind === "hold") continue;
    const idleMs = now - Math.max(s.activityAtMs || 0, s.createdAtMs || 0);
    if (run.kind === "terminal") {
      if (settings.finishedGraceMs > 0 && now - run.endedAtMs >= settings.finishedGraceMs) {
        out.push({ session: s.name, runId: run.runId, reason: "finished" });
      } else if (settings.staleMs > 0 && idleMs >= settings.staleMs) {
        out.push({ session: s.name, runId: run.runId, reason: "stale" });
      }
      continue;
    }
    // Unknown run: only coder panes, only after a long idle period.
    if (!s.name.startsWith(CODER_SESSION_PREFIX)) continue;
    if (settings.staleMs > 0 && idleMs >= settings.staleMs) {
      out.push({ session: s.name, reason: "stale" });
    }
  }
  return out;
}

// ── Run-state lookup ────────────────────────────────────────────────────────

const ACTIVE_STATES = new Set(["running", "reviewing", "continuing", "interrupted"]);
const HOLD_STATES = new Set(["needs_input", "needs_owner", "blocked"]);

type VerificationLike = {
  runId: string;
  state: string;
  terminalAt: number | null;
  updatedAt?: number;
  attempts?: Array<{ durableKey?: string | null; endedAt?: number | null }>;
};
type RegistryLike = { runId: string; endedAt?: number };

/**
 * Build a session-name → liveness resolver from verification records (the
 * authoritative end state, incl. continuation attempts `runId-cN`) and the
 * subagent registry (runs without a verification record).
 */
export function buildRunResolver(params: {
  records: readonly VerificationLike[];
  registry: readonly RegistryLike[];
}): (sessionName: string) => RunLiveness {
  const bySession = new Map<string, RunLiveness>();
  const classify = (r: VerificationLike): RunLiveness => {
    if (HOLD_STATES.has(r.state)) return { kind: "hold", runId: r.runId };
    if (ACTIVE_STATES.has(r.state) || !r.terminalAt) return { kind: "active", runId: r.runId };
    return { kind: "terminal", runId: r.runId, endedAtMs: r.terminalAt };
  };
  for (const run of params.registry) {
    bySession.set(
      spawnSessionNameForKey(run.runId),
      run.endedAt
        ? { kind: "terminal", runId: run.runId, endedAtMs: run.endedAt }
        : { kind: "active", runId: run.runId },
    );
  }
  // Verification records win over the registry (a hung CLI never "ends" in
  // the registry even though its run was reviewed and settled).
  for (const rec of params.records) {
    const liveness = classify(rec);
    const keys = new Set<string>([rec.runId]);
    for (const a of rec.attempts ?? []) if (a?.durableKey) keys.add(a.durableKey);
    for (const key of keys) bySession.set(spawnSessionNameForKey(key), liveness);
  }
  return (name) => bySession.get(name) ?? { kind: "unknown" };
}

async function loadRunResolver(): Promise<(sessionName: string) => RunLiveness> {
  const [store, registry] = await Promise.all([
    import("../../verification/store.js"),
    import("../subagent-registry.js"),
  ]);
  return buildRunResolver({
    records: store.listRecords({ limit: 100_000 }),
    registry: registry.listAllSubagentRuns(),
  });
}

// ── tmux + process side ─────────────────────────────────────────────────────

export type TmuxRunner = (args: string[]) => Promise<string>;

export function createTmuxRunner(socket: string = resolveTmuxSocketName()): TmuxRunner {
  return async (args) => {
    const { stdout } = await execFileAsync("tmux", ["-u", "-L", socket, ...args], {
      encoding: "utf8",
      timeout: 10_000,
    });
    return stdout;
  };
}

export function parseTmuxSessions(stdout: string): TmuxSessionInfo[] {
  const out: TmuxSessionInfo[] = [];
  for (const line of stdout.split("\n")) {
    const [name, attached, created, activity] = line.trim().split("\t");
    if (!name) continue;
    out.push({
      name,
      attached: Number(attached) || 0,
      createdAtMs: (Number(created) || 0) * 1000,
      activityAtMs: (Number(activity) || 0) * 1000,
    });
  }
  return out;
}

export async function listTmuxSessions(tmux: TmuxRunner): Promise<TmuxSessionInfo[]> {
  try {
    return parseTmuxSessions(
      await tmux([
        "list-sessions",
        "-F",
        "#{session_name}\t#{session_attached}\t#{session_created}\t#{session_activity}",
      ]),
    );
  } catch {
    return []; // no server / no sessions
  }
}

export async function sessionPanePids(tmux: TmuxRunner, session: string): Promise<number[]> {
  try {
    const out = await tmux(["list-panes", "-s", "-t", `=${session}`, "-F", "#{pane_pid}"]);
    return out
      .split("\n")
      .map((l) => Number(l.trim()))
      .filter((n) => Number.isInteger(n) && n > 1);
  } catch {
    return [];
  }
}

/** Every process under the session's panes (CLI + MCP servers + tools). */
export async function sessionProcessTree(
  tmux: TmuxRunner,
  session: string,
  table: Map<number, ProcEntry> = readProcTable(),
): Promise<number[]> {
  return collectDescendants(await sessionPanePids(tmux, session), table);
}

type KillFn = (pid: number, signal: NodeJS.Signals | 0) => void;

/**
 * Kill a session and every process under it: SIGTERM the tree, kill the tmux
 * session, SIGKILL whatever is left after a grace. Pids are collected BEFORE
 * killing (orphans get reparented and would be lost otherwise).
 */
export async function reapSession(
  tmux: TmuxRunner,
  session: string,
  opts: {
    kill?: KillFn;
    graceMs?: number;
    table?: Map<number, ProcEntry>;
    sleep?: (ms: number) => Promise<void>;
  } = {},
): Promise<{ killed: number; rssMb: number }> {
  const kill: KillFn = opts.kill ?? ((pid, sig) => process.kill(pid, sig));
  const table = opts.table ?? readProcTable();
  const pids = await sessionProcessTree(tmux, session, table);
  const rssMb = sumRssMb(pids, table);
  const self = process.pid;
  const targets = pids.filter((p) => p !== self && p !== process.ppid);
  for (const pid of targets) {
    try {
      kill(pid, "SIGTERM");
    } catch {
      /* gone */
    }
  }
  try {
    await tmux(["kill-session", "-t", `=${session}`]);
  } catch {
    /* already gone */
  }
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  await sleep(opts.graceMs ?? KILL_GRACE_MS);
  // Re-read the table: only SIGKILL a pid that is still the same program
  // (guards against pid reuse during the grace).
  const after = opts.kill ? table : readProcTable();
  for (const pid of targets) {
    const before = table.get(pid);
    const now = after.get(pid);
    if (!opts.kill && (!now || (before && now.comm !== before.comm))) continue;
    try {
      kill(pid, 0);
      kill(pid, "SIGKILL");
    } catch {
      /* exited after SIGTERM */
    }
  }
  return { killed: targets.length, rssMb };
}

// ── Orchestration ───────────────────────────────────────────────────────────

export type ReaperRunResult = {
  reaped: Array<ReapCandidate & { rssMb: number }>;
  skipped?: string;
};

let inFlight: Promise<ReaperRunResult> | null = null;

export function reaperDisabledByEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  return (
    env.INFINIBOT_SKIP_AGENT_REAPER === "1" ||
    env.INFINIBOT_DURABLE_SUBAGENTS === "0" ||
    process.platform === "win32"
  );
}

/** One reaper pass. Concurrent callers share the in-flight pass. */
export function runDurableReaper(
  opts: {
    cfg?: InfinibotConfig;
    tmux?: TmuxRunner;
    resolveRun?: (sessionName: string) => RunLiveness;
    now?: number;
    reason?: string;
    /**
     * Memory pressure: reap finished runs' detached sessions now instead of
     * waiting out the grace (still never attached / active / waiting runs).
     * A disabled grace (0) stays disabled.
     */
    pressure?: boolean;
    reapOpts?: Parameters<typeof reapSession>[2];
  } = {},
): Promise<ReaperRunResult> {
  if (inFlight) {
    // A pressure pass must not settle for a normal pass's (graceful) result.
    return opts.pressure ? inFlight.then(() => runDurableReaper(opts)) : inFlight;
  }
  inFlight = (async (): Promise<ReaperRunResult> => {
    let cfg = opts.cfg;
    if (!cfg) {
      try {
        cfg = loadConfig();
      } catch {
        cfg = undefined;
      }
    }
    const configured = resolveReaperSettings(cfg);
    const settings =
      opts.pressure && configured.finishedGraceMs > 0
        ? { ...configured, finishedGraceMs: 1 }
        : configured;
    if (settings.finishedGraceMs === 0 && settings.staleMs === 0) {
      return { reaped: [], skipped: "disabled" };
    }
    const tmux = opts.tmux ?? createTmuxRunner();
    const sessions = await listTmuxSessions(tmux);
    if (!sessions.some((s) => s.name.startsWith(SPAWN_SESSION_PREFIX))) return { reaped: [] };
    const resolveRun = opts.resolveRun ?? (await loadRunResolver());
    const candidates = selectReapableSessions({
      sessions,
      resolveRun,
      now: opts.now ?? Date.now(),
      settings,
    });
    const reaped: ReaperRunResult["reaped"] = [];
    // In parallel: one shared SIGTERM→SIGKILL grace instead of one per session.
    const table = readProcTable();
    await Promise.all(
      candidates.map(async (c) => {
        try {
          const res = await reapSession(tmux, c.session, { table, ...opts.reapOpts });
          reaped.push({ ...c, rssMb: res.rssMb });
          log.info("reaped finished coder session", {
            session: c.session,
            runId: c.runId,
            reason: c.reason,
            rssMb: res.rssMb,
            trigger: opts.reason ?? "sweep",
          });
        } catch (err) {
          log.warn("reap failed", { session: c.session, error: String(err) });
        }
      }),
    );
    return { reaped };
  })().finally(() => {
    inFlight = null;
  });
  return inFlight;
}

let sweepTimer: ReturnType<typeof setInterval> | null = null;
let startupTimer: ReturnType<typeof setTimeout> | null = null;

/** Start the periodic sweep (plus one pass shortly after startup). Idempotent. */
export function startDurableReaper(): () => void {
  if (reaperDisabledByEnv() || process.env.VITEST) return () => {};
  if (sweepTimer) return stopDurableReaper;
  const tick = (reason: string) => {
    void runDurableReaper({ reason }).catch((err) =>
      log.warn("reaper pass failed", { error: String(err) }),
    );
  };
  // Delay the first pass so the subagent registry + verification store have
  // restored their state (an unrestored run must never look "unknown").
  startupTimer = setTimeout(() => tick("startup"), STARTUP_DELAY_MS);
  startupTimer.unref?.();
  sweepTimer = setInterval(() => tick("sweep"), SWEEP_INTERVAL_MS);
  sweepTimer.unref?.();
  return stopDurableReaper;
}

export function stopDurableReaper(): void {
  if (sweepTimer) clearInterval(sweepTimer);
  if (startupTimer) clearTimeout(startupTimer);
  sweepTimer = null;
  startupTimer = null;
}

/** RSS (MB) of each detached/attached agent session's process tree. */
export async function agentSessionRss(
  tmux: TmuxRunner = createTmuxRunner(),
  table: Map<number, ProcEntry> = readProcTable(),
): Promise<Array<{ session: string; attached: number; rssMb: number }>> {
  const sessions = (await listTmuxSessions(tmux)).filter((s) =>
    s.name.startsWith(SPAWN_SESSION_PREFIX),
  );
  const out: Array<{ session: string; attached: number; rssMb: number }> = [];
  for (const s of sessions) {
    const pids = await sessionProcessTree(tmux, s.name, table);
    out.push({ session: s.name, attached: s.attached, rssMb: sumRssMb(pids, table) });
  }
  return out.sort((a, b) => b.rssMb - a.rssMb);
}
