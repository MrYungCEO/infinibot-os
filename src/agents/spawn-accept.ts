/**
 * Fast-accept spawns.
 *
 * A spawn tool (claude_coder / codex_coder / … in detach mode, sessions_spawn)
 * answers `{status:"accepted", runId}` as soon as the run is recorded here; the
 * slow part of the launch (disk / memory admission, Notion project + kanban
 * card, git/gh context, the CLI launch itself, gateway self-calls) runs in the
 * background. Before, all of that ran inside the `agent.tools.invoke` request,
 * so under load — or while the disk guard held the spawn for up to 30 min —
 * the MCP caller hit "Timeout calling method: agent.tools.invoke" with no run
 * to wait on, and a run could still start after the caller gave up.
 *
 * This module owns:
 *  - the pending-launch state that `subagents_wait` / `subagents_events` see
 *    until the launched run has its own registry + completion record,
 *  - background failures: a launch that fails settles the run as `failed`
 *    (completion record + run.terminal event) with the reason,
 *  - idempotency: a retried spawn (same requestId, or same label+task from the
 *    same session within a short window) returns the first runId instead of
 *    starting a duplicate run,
 *  - a small on-disk mirror so a gateway restart that lands mid-launch settles
 *    those runs as failed ("respawn it") instead of leaving them unknown.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { resolveStateDir } from "../config/paths.js";
import { createSubsystemLogger } from "../logging/subsystem.js";
import {
  createRecord,
  getRecord,
  isTerminal,
  markTerminal,
  updateRecord,
} from "../verification/store.js";

const log = createSubsystemLogger("spawn-accept");

export type PendingSpawnKind = "coder" | "session";

export type PendingSpawnPhase =
  | "launching"
  | "waiting_for_disk"
  | "waiting_for_memory"
  | "launched"
  | "failed";

export interface PendingSpawn {
  runId: string;
  kind: PendingSpawnKind;
  tool: string;
  label: string;
  task: string;
  requesterSessionKey: string;
  childSessionKey: string;
  acceptedAt: number;
  phase: PendingSpawnPhase;
  /** Last status line (e.g. "Waiting for disk space, position 1: …"). */
  message?: string;
  error?: string;
  endedAt?: number;
  requestKey?: string;
  backend?: string | null;
  workdir?: string | null;
  /** Gateway process that accepted it (restart detection). */
  pid: number;
  /** Extra fields returned to the caller on a deduplicated retry. */
  acceptedPayload?: Record<string, unknown>;
}

/** Derived (label+task) keys dedupe only within this window. */
export const SPAWN_DEDUPE_WINDOW_MS = 120_000;
/** Explicit requestIds dedupe for a day. */
export const SPAWN_REQUEST_ID_WINDOW_MS = 24 * 60 * 60_000;
/** Settled entries are kept this long so waiters / retries still find them. */
const SETTLED_TTL_MS = 6 * 60 * 60_000;

const byRun = new Map<string, PendingSpawn>();
const byKey = new Map<string, string>();
let loadedFrom: string | null = null;
let persistTimer: ReturnType<typeof setTimeout> | null = null;

function storePath(): string {
  return path.join(resolveStateDir(), "subagents", "pending-spawns.json");
}

function ensureLoaded(): void {
  const file = storePath();
  if (loadedFrom === file) return;
  byRun.clear();
  byKey.clear();
  loadedFrom = file;
  let list: PendingSpawn[] = [];
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as { spawns?: PendingSpawn[] };
    list = Array.isArray(raw.spawns) ? raw.spawns : [];
  } catch {
    return;
  }
  const orphaned: PendingSpawn[] = [];
  for (const e of list) {
    if (!e?.runId) continue;
    byRun.set(e.runId, e);
    if (e.requestKey) byKey.set(e.requestKey, e.runId);
    if (e.pid !== process.pid && !isSettled(e)) orphaned.push(e);
  }
  // Accepted by a previous gateway process and never launched: the background
  // launch died with it. Settle them so waiters get an answer.
  for (const e of orphaned) {
    settleFailed(
      e,
      "The gateway restarted before this run launched, so it never started. Spawn it again.",
    );
  }
  if (orphaned.length > 0) schedulePersist();
}

function isSettled(e: PendingSpawn): boolean {
  return e.phase === "launched" || e.phase === "failed";
}

function prune(now = Date.now()): void {
  for (const [runId, e] of byRun) {
    if (isSettled(e) && now - (e.endedAt ?? e.acceptedAt) > SETTLED_TTL_MS) {
      byRun.delete(runId);
      if (e.requestKey && byKey.get(e.requestKey) === runId) byKey.delete(e.requestKey);
    }
  }
}

function schedulePersist(): void {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    writeNow();
  }, 250);
  persistTimer.unref?.();
}

function writeNow(): void {
  try {
    prune();
    const file = storePath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const body = JSON.stringify({ version: 1, spawns: [...byRun.values()] });
    // Small file (pending + recently settled spawns); async so a slow disk never stalls.
    const tmp = `${file}.${process.pid}.tmp`;
    void fs.promises
      .writeFile(tmp, body)
      .then(() => fs.promises.rename(tmp, file))
      .catch((err) => log.warn("pending-spawns write failed", { error: String(err) }));
  } catch (err) {
    log.warn("pending-spawns write failed", { error: String(err) });
  }
}

/** Write pending state now (tests / shutdown). */
export function flushPendingSpawns(): void {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = null;
  try {
    const file = storePath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ version: 1, spawns: [...byRun.values()] }));
  } catch {
    /* best effort */
  }
}

// ── Idempotency ─────────────────────────────────────────────────────────────

export function spawnRequestKey(p: {
  tool: string;
  requesterSessionKey: string;
  requestId?: string | null;
  label?: string | null;
  task: string;
}): { key: string; explicit: boolean } {
  const scope = `${p.tool}|${p.requesterSessionKey}`;
  const rid = p.requestId?.trim();
  if (rid) return { key: `${scope}|id:${rid}`, explicit: true };
  const h = crypto
    .createHash("sha256")
    .update(`${p.label ?? ""}\u0000${p.task}`)
    .digest("hex")
    .slice(0, 24);
  return { key: `${scope}|h:${h}`, explicit: false };
}

/**
 * The earlier spawn this request repeats, if any: same explicit requestId (any
 * state but a failed launch), or the same label+task from the same session
 * within {@link SPAWN_DEDUPE_WINDOW_MS} that has not failed.
 */
export function findDuplicateSpawn(
  req: { key: string; explicit: boolean },
  now = Date.now(),
): PendingSpawn | undefined {
  ensureLoaded();
  const runId = byKey.get(req.key);
  if (!runId) return undefined;
  const e = byRun.get(runId);
  if (!e || e.phase === "failed") return undefined;
  const window = req.explicit ? SPAWN_REQUEST_ID_WINDOW_MS : SPAWN_DEDUPE_WINDOW_MS;
  if (now - e.acceptedAt > window) return undefined;
  return e;
}

// ── Lifecycle ───────────────────────────────────────────────────────────────

export function acceptSpawn(
  init: Omit<PendingSpawn, "acceptedAt" | "phase" | "pid"> & { acceptedAt?: number },
): PendingSpawn {
  ensureLoaded();
  const entry: PendingSpawn = {
    ...init,
    acceptedAt: init.acceptedAt ?? Date.now(),
    phase: "launching",
    pid: process.pid,
  };
  byRun.set(entry.runId, entry);
  if (entry.requestKey) byKey.set(entry.requestKey, entry.runId);
  schedulePersist();
  return entry;
}

export function getPendingSpawn(runId: string): PendingSpawn | undefined {
  ensureLoaded();
  return byRun.get(runId);
}

/** Spawns accepted but not launched yet (they count toward fan-out limits). */
export function countLaunchingSpawns(requesterSessionKey: string): number {
  ensureLoaded();
  let n = 0;
  for (const e of byRun.values()) {
    if (e.requesterSessionKey === requesterSessionKey && !isSettled(e)) n += 1;
  }
  return n;
}

export function updatePendingSpawn(
  runId: string,
  patch: Partial<Pick<PendingSpawn, "phase" | "message" | "backend" | "workdir">>,
): PendingSpawn | undefined {
  const e = getPendingSpawn(runId);
  if (!e || isSettled(e)) return e;
  Object.assign(e, patch);
  schedulePersist();
  return e;
}

/** The background launch produced a live run (it now has its own records). */
export function markSpawnLaunched(runId: string, extra?: { message?: string }): void {
  const e = getPendingSpawn(runId);
  if (!e || isSettled(e)) return;
  e.phase = "launched";
  e.endedAt = Date.now();
  if (extra?.message) e.message = extra.message;
  schedulePersist();
}

/**
 * The background launch failed: settle the run as `failed` so subagents_wait /
 * subagents_events (and the inbox) report the reason instead of hanging.
 */
export function markSpawnFailed(runId: string, error: string): void {
  const e = getPendingSpawn(runId);
  if (!e || isSettled(e)) return;
  settleFailed(e, error);
  schedulePersist();
}

function settleFailed(e: PendingSpawn, error: string): void {
  e.phase = "failed";
  e.error = error;
  e.endedAt = Date.now();
  log.warn("spawn launch failed after accept", { runId: e.runId, tool: e.tool, error });
  try {
    // Synchronous: a waiter must never see the run vanish between "launching"
    // and its failed record.
    settleCompletionRecordFailed(e, error);
  } catch (err) {
    log.warn("could not settle failed spawn record", { runId: e.runId, error: String(err) });
  }
}

function settleCompletionRecordFailed(e: PendingSpawn, error: string): void {
  const rec = getRecord(e.runId);
  if (rec && isTerminal(rec)) return;
  if (!rec)
    createRecord({
      runId: e.runId,
      childSessionKey: e.childSessionKey,
      requesterSessionKey: e.requesterSessionKey,
      label: e.label,
      task: e.task,
      backend: e.backend ?? null,
      workdir: e.workdir ?? null,
      startedAt: e.acceptedAt,
    });
  const now = Date.now();
  updateRecord(e.runId, (r) => {
    r.review = {
      verdict: "FAILED",
      reasons: [`launch failed: ${error}`],
      evidence: [],
      visualFiles: [],
      visualSatisfied: false,
      screenshots: [],
      llm: null,
      changedFiles: [],
      commits: [],
      reviewedAt: now,
    };
    const a = r.attempts[r.attempts.length - 1];
    if (a && a.endedAt == null) {
      a.endedAt = now;
      a.reasons = [`launch failed: ${error}`];
    }
  });
  markTerminal(e.runId, "failed", { reasons: [`launch failed: ${error}`] });
}

/** What subagents_wait reports for a run that is still launching. */
export function describePendingSpawn(e: PendingSpawn): {
  state: string;
  message?: string;
  waitingMs: number;
} {
  return {
    state: e.phase === "launching" ? "launching" : e.phase,
    message: e.message,
    waitingMs: Date.now() - e.acceptedAt,
  };
}

/** Test hook. */
export function resetPendingSpawnsForTest(): void {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = null;
  byRun.clear();
  byKey.clear();
  loadedFrom = null;
}
