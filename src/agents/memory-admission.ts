/**
 * Memory-pressure admission for agent spawns (Linux; no-op elsewhere).
 *
 * Starting another coder CLI (+ its MCP servers, often 300 MB – 1 GB) when the
 * machine is nearly out of memory hangs the whole host and the gateway with it.
 * Before every coder / sub-agent / group-chat CLI spawn:
 *
 *   - available memory below the SOFT floor: run the durable reaper in
 *     pressure mode (finished runs' detached sessions are reaped without
 *     waiting out their grace) and wait briefly for memory to return.
 *   - still below the HARD floor:
 *       · small machine (< 8 GB), no other agent running → admit anyway (one
 *         spawn always runs);
 *       · small machine, other agents running → QUEUE: wait in line ("waiting for memory,
 *         position N") and start as soon as memory frees or the other agents
 *         finish; refused only when that wait runs out (a real OOM risk);
 *       · large machine → refuse at once with a message naming the biggest
 *         agent sessions (the long-standing behaviour on big hosts).
 *
 * The floors scale with the machine: total = min(MemTotal, cgroup limit),
 * hard = min(2048, max(192, 10% of total)), soft = min(4096, 25% of total).
 * A 32 GB+ host keeps the old 4096 / 2048. Explicit config always wins:
 * agents.defaults.subagents.memoryGuard.{softFloorMb,hardFloorMb,queueMaxWaitMinutes}
 * (0 disables that floor). INFINIBOT_SKIP_MEMORY_GUARD=1 disables the guard.
 */

import { loadConfig } from "../config/config.js";
import type { InfinibotConfig } from "../config/types.infinibot.js";
import { createSubsystemLogger } from "../logging/subsystem.js";

import { isSmallMachine, readMemAvailableMb, readMemTotalMb } from "./machine-memory.js";

export {
  applySmallMachineNodeCap,
  capNodeOptionsForSmallMachine,
  computeMachineMemory,
  isSmallMachine,
  parseMemAvailableMb,
  parseMemTotalMb,
  readCgroupMemory,
  readMachineMemory,
  readMemAvailableMb,
  readMemTotalMb,
  SMALL_MACHINE_MB,
  smallMachineHeapCapMb,
} from "./machine-memory.js";
export type { CgroupMemory, MachineMemory } from "./machine-memory.js";

const log = createSubsystemLogger("memory-admission");

/** Ceilings: what a large (32 GB+) host gets — the original fixed floors. */
export const DEFAULT_SOFT_FLOOR_MB = 4096;
export const DEFAULT_HARD_FLOOR_MB = 2048;
/** Never let the scaled hard floor drop below this. */
export const MIN_HARD_FLOOR_MB = 192;
export const DEFAULT_QUEUE_MAX_WAIT_MINUTES = 20;
const WAIT_AFTER_REAP_MS = 6000;
const WAIT_POLL_MS = 1000;
const QUEUE_POLL_MS = 2000;
/** After admitting one queued spawn, let it allocate before admitting the next. */
const QUEUE_SETTLE_MS = 8000;

export type MemoryAdmissionKind = "coder" | "agent" | "group-chat" | "chat-cli";

export type MemoryAdmissionRefusal = {
  code: "memory_pressure";
  message: string;
  availableMb: number;
  hardFloorMb: number;
  topSessions: Array<{ session: string; rssMb: number }>;
};

export type MemoryQueueStatus = {
  state: "waiting";
  kind: MemoryAdmissionKind;
  /** 1-based place in line. */
  position: number;
  availableMb: number;
  hardFloorMb: number;
  message: string;
};

// ── Floors ───────────────────────────────────────────────────────────────────

/** Default floors for a machine with `totalMb` of memory (null = unknown → ceilings). */
export function defaultFloorsForTotal(totalMb: number | null): { softMb: number; hardMb: number } {
  if (totalMb === null || !Number.isFinite(totalMb) || totalMb <= 0) {
    return { softMb: DEFAULT_SOFT_FLOOR_MB, hardMb: DEFAULT_HARD_FLOOR_MB };
  }
  const hardMb = Math.min(
    DEFAULT_HARD_FLOOR_MB,
    Math.max(MIN_HARD_FLOOR_MB, Math.round(totalMb * 0.1)),
  );
  const softMb = Math.max(hardMb, Math.min(DEFAULT_SOFT_FLOOR_MB, Math.round(totalMb * 0.25)));
  return { softMb, hardMb };
}

export function resolveMemoryGuard(
  cfg?: InfinibotConfig,
  totalMb: number | null = readMemTotalMb(),
): { softMb: number; hardMb: number; queueMaxWaitMs: number } {
  const g = cfg?.agents?.defaults?.subagents?.memoryGuard;
  const d = defaultFloorsForTotal(totalMb);
  const waitMin = g?.queueMaxWaitMinutes ?? DEFAULT_QUEUE_MAX_WAIT_MINUTES;
  return {
    softMb: Math.max(0, g?.softFloorMb ?? d.softMb),
    hardMb: Math.max(0, g?.hardFloorMb ?? d.hardMb),
    queueMaxWaitMs: Math.max(0, waitMin) * 60_000,
  };
}

// ── Messages ─────────────────────────────────────────────────────────────────

function fmtGb(mb: number): string {
  return `${(mb / 1024).toFixed(1)} GB`;
}

function fmtMem(mb: number): string {
  return mb < 1024 ? `${mb} MB` : fmtGb(mb);
}

function describeKind(kind: MemoryAdmissionKind): string {
  return kind === "coder"
    ? "a new coder agent"
    : kind === "group-chat"
      ? "this group-chat agent"
      : kind === "chat-cli"
        ? "this CLI chat turn"
        : "a new sub-agent";
}

export function formatRefusal(params: {
  kind: MemoryAdmissionKind;
  availableMb: number;
  hardFloorMb: number;
  topSessions: Array<{ session: string; rssMb: number }>;
  waitedMs?: number;
}): string {
  const what = describeKind(params.kind);
  const waited =
    params.waitedMs && params.waitedMs > 0
      ? ` after waiting ${Math.round(params.waitedMs / 60_000)} min for other agents to free memory`
      : "";
  const lines = [
    `Not starting ${what}: the computer only has ${fmtMem(params.availableMb)} of memory free${waited} (the safety floor is ${fmtMem(params.hardFloorMb)}). Starting it now could freeze the machine and the gateway.`,
  ];
  if (params.topSessions.length) {
    lines.push(
      `Biggest agent sessions: ${params.topSessions
        .map((s) => `${s.session.replace(/^infinibot_spawn_/, "")} (${s.rssMb} MB)`)
        .join(", ")}.`,
    );
  }
  lines.push(
    "What to do: stop agents you no longer need (subagents_list → stop, or Agents › Sub-agents), close heavy apps, then try again. Finished agents are cleaned up automatically. To change the floor set agents.defaults.subagents.memoryGuard.hardFloorMb (0 turns it off).",
  );
  return lines.join(" ");
}

export function formatQueueStatus(params: {
  kind: MemoryAdmissionKind;
  position: number;
  availableMb: number;
  hardFloorMb: number;
}): string {
  return `Waiting for memory, position ${params.position}: ${describeKind(params.kind)} starts by itself as soon as memory frees up (${fmtMem(params.availableMb)} free, needs ${fmtMem(params.hardFloorMb)}).`;
}

// ── The wait queue (process-wide, FIFO) ─────────────────────────────────────

type Waiter = { id: number; kind: MemoryAdmissionKind; since: number };
const queue: Waiter[] = [];
let nextWaiterId = 1;
let lastQueueAdmitAt = 0;

/** Who is waiting for memory right now (for status surfaces). */
export function getMemoryAdmissionQueue(): Array<{
  kind: MemoryAdmissionKind;
  position: number;
  waitingMs: number;
}> {
  const now = Date.now();
  return queue.map((w, i) => ({ kind: w.kind, position: i + 1, waitingMs: now - w.since }));
}

/** Test hook. */
export function resetMemoryAdmissionQueueForTest(): void {
  queue.length = 0;
  lastQueueAdmitAt = 0;
}

// ── Admission ────────────────────────────────────────────────────────────────

export type MemoryAdmissionDeps = {
  cfg?: InfinibotConfig;
  readMem?: () => number | null;
  /** Effective machine memory (MB); default = min(MemTotal, cgroup limit). */
  totalMb?: number | null;
  /** Reap finished sessions now (pressure mode). */
  reap?: () => Promise<unknown>;
  topSessions?: () => Promise<Array<{ session: string; rssMb: number }>>;
  /** How many other agent sessions are alive (default: live tmux spawn sessions). */
  runningAgents?: () => Promise<number>;
  /** Called when the spawn has to wait, and whenever its place in line changes. */
  onQueued?: (status: MemoryQueueStatus) => void;
  signal?: AbortSignal;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  waitMs?: number;
  /** Upper bound on the queue wait for this call (e.g. an RPC that must answer soon). */
  maxQueueWaitMs?: number;
  /** Queue poll interval (tests). */
  queuePollMs?: number;
  /** Delay between two queued admissions (tests). */
  queueSettleMs?: number;
  env?: NodeJS.ProcessEnv;
};

async function defaultRunningAgents(): Promise<number> {
  const { agentSessionRss } = await import("./coder-backend/durable-reaper.js");
  return (await agentSessionRss()).filter((s) => s.rssMb > 0).length;
}

async function countRunning(deps: MemoryAdmissionDeps): Promise<number> {
  try {
    return await (deps.runningAgents ?? defaultRunningAgents)();
  } catch {
    // Unknown → assume others run, so we never skip the floor on a guess.
    return 1;
  }
}

/**
 * Null when the spawn may proceed; a refusal (with a user-facing message) when
 * memory stays below the hard floor. On small machines this may wait (queue)
 * before answering; `deps.onQueued` reports the wait to the user.
 */
export async function admitAgentSpawn(
  kind: MemoryAdmissionKind,
  deps: MemoryAdmissionDeps = {},
): Promise<MemoryAdmissionRefusal | null> {
  const env = deps.env ?? process.env;
  if (env.INFINIBOT_SKIP_MEMORY_GUARD === "1") return null;
  const readMem = deps.readMem ?? readMemAvailableMb;
  let available = readMem();
  if (available === null) return null; // not Linux / unreadable
  let cfg = deps.cfg;
  if (!cfg) {
    try {
      cfg = loadConfig();
    } catch {
      cfg = undefined;
    }
  }
  const totalMb = deps.totalMb !== undefined ? deps.totalMb : readMemTotalMb();
  const { softMb, hardMb, queueMaxWaitMs } = resolveMemoryGuard(cfg, totalMb);
  const soft = Math.max(softMb, hardMb);
  if (soft === 0 || available >= soft) return null;
  const now = deps.now ?? Date.now;

  // Soft floor: give memory back first, then wait briefly for it to show.
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  try {
    const reap =
      deps.reap ??
      (async () => {
        const { runDurableReaper } = await import("./coder-backend/durable-reaper.js");
        return runDurableReaper({ cfg, reason: "memory-pressure", pressure: true });
      });
    const res = (await reap()) as { reaped?: unknown[] } | undefined;
    const reapedCount = Array.isArray(res?.reaped) ? res.reaped.length : 0;
    log.warn("low memory before agent spawn", { kind, availableMb: available, reapedCount });
    const waitMs = deps.waitMs ?? (reapedCount > 0 ? WAIT_AFTER_REAP_MS : WAIT_POLL_MS * 2);
    const until = now() + waitMs;
    while (now() < until) {
      const cur = readMem();
      if (cur !== null) available = cur;
      if (available >= soft) return null;
      await sleep(WAIT_POLL_MS);
    }
    const cur = readMem();
    if (cur !== null) available = cur;
  } catch (err) {
    log.warn("memory-pressure reap failed", { error: String(err) });
  }

  if (hardMb === 0 || available >= hardMb) return null;

  // One spawn always runs: with no other agent alive there is nothing to wait
  // for, and refusing would just leave the user with no agent at all.
  const small = isSmallMachine(totalMb);
  if (small && queue.length === 0 && (await countRunning(deps)) === 0) {
    log.info("admitting agent spawn below the hard floor: no other agent is running", {
      kind,
      availableMb: available,
      hardFloorMb: hardMb,
    });
    return null;
  }

  let waitedMs = 0;
  const maxWait = Math.min(queueMaxWaitMs, deps.maxQueueWaitMs ?? Number.POSITIVE_INFINITY);
  if (small && maxWait > 0) {
    const outcome = await waitInQueue(kind, hardMb, maxWait, readMem, sleep, now, deps);
    if (outcome.admitted) return null;
    available = outcome.availableMb;
    waitedMs = outcome.waitedMs;
    if (outcome.aborted) {
      return {
        code: "memory_pressure",
        message: `Stopped waiting for memory: ${describeKind(kind)} was cancelled before memory freed up.`,
        availableMb: available,
        hardFloorMb: hardMb,
        topSessions: [],
      };
    }
  }

  let topSessions: Array<{ session: string; rssMb: number }> = [];
  try {
    const top =
      deps.topSessions ??
      (async () => {
        const { agentSessionRss } = await import("./coder-backend/durable-reaper.js");
        return agentSessionRss();
      });
    topSessions = (await top()).filter((s) => s.rssMb > 0).slice(0, 5);
  } catch {
    topSessions = [];
  }
  const message = formatRefusal({
    kind,
    availableMb: available,
    hardFloorMb: hardMb,
    topSessions,
    waitedMs,
  });
  log.warn("refused agent spawn: memory below hard floor", {
    kind,
    availableMb: available,
    hardFloorMb: hardMb,
    waitedMs,
  });
  return {
    code: "memory_pressure",
    message,
    availableMb: available,
    hardFloorMb: hardMb,
    topSessions,
  };
}

async function waitInQueue(
  kind: MemoryAdmissionKind,
  hardMb: number,
  maxWaitMs: number,
  readMem: () => number | null,
  sleep: (ms: number) => Promise<void>,
  now: () => number,
  deps: MemoryAdmissionDeps,
): Promise<{ admitted: boolean; aborted?: boolean; availableMb: number; waitedMs: number }> {
  const me: Waiter = { id: nextWaiterId++, kind, since: now() };
  queue.push(me);
  const pollMs = deps.queuePollMs ?? QUEUE_POLL_MS;
  const settleMs = deps.queueSettleMs ?? QUEUE_SETTLE_MS;
  let available = readMem() ?? 0;
  let lastPosition = 0;
  const report = (position: number) => {
    if (position === lastPosition) return;
    lastPosition = position;
    const status: MemoryQueueStatus = {
      state: "waiting",
      kind,
      position,
      availableMb: available,
      hardFloorMb: hardMb,
      message: formatQueueStatus({ kind, position, availableMb: available, hardFloorMb: hardMb }),
    };
    log.warn("agent spawn waiting for memory", { kind, position, availableMb: available, hardMb });
    try {
      deps.onQueued?.(status);
    } catch {
      // a broken status sink must not break admission
    }
  };
  try {
    for (;;) {
      if (deps.signal?.aborted) {
        return {
          admitted: false,
          aborted: true,
          availableMb: available,
          waitedMs: now() - me.since,
        };
      }
      const position = queue.indexOf(me) + 1;
      report(position);
      const cur = readMem();
      if (cur !== null) available = cur;
      if (position === 1 && now() - lastQueueAdmitAt >= settleMs) {
        if (available >= hardMb || (await countRunning(deps)) === 0) {
          lastQueueAdmitAt = now();
          log.info("queued agent spawn admitted", {
            kind,
            availableMb: available,
            waitedMs: now() - me.since,
          });
          return { admitted: true, availableMb: available, waitedMs: now() - me.since };
        }
      }
      if (now() - me.since >= maxWaitMs) {
        return { admitted: false, availableMb: available, waitedMs: now() - me.since };
      }
      await sleep(pollMs);
    }
  } finally {
    const i = queue.indexOf(me);
    if (i >= 0) queue.splice(i, 1);
  }
}

/**
 * Turn a tool's streaming `onUpdate` into an `onQueued` sink, so a queued
 * spawn shows "waiting for memory, position N" in the chat / tool card.
 */
export function toolQueueReporter(
  onUpdate:
    | ((partial: { content: Array<{ type: "text"; text: string }>; details: unknown }) => void)
    | undefined,
): ((status: MemoryQueueStatus) => void) | undefined {
  if (typeof onUpdate !== "function") return undefined;
  return (status) =>
    onUpdate({
      content: [{ type: "text", text: status.message }],
      details: { status: "waiting_for_memory", ...status },
    });
}
