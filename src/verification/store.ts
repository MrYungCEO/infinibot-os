/**
 * Completion records + event inbox for verified completion.
 *
 * Files under `<stateDir>/verification/`:
 *   records.json   runId → CompletionRecord (attempts, RESULT, review, terminal state)
 *   events.jsonl   append-only completion events with a monotonic `seq` cursor
 *   <runId>/       visual_verify screenshots + reports for that run
 *
 * The event log is the delivery guarantee for orchestrators that cannot be
 * pushed to (MCP clients, CLIs): every terminal state is written here before
 * any push is attempted, and `subagents_events` / `subagents_wait` read it by
 * cursor. Terminal transitions are idempotent — a run ends in exactly one
 * terminal state per round (an operator Continue/Retry opens a new round).
 */

import { EventEmitter } from "node:events";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";

import { resolveStateDir } from "../config/paths.js";
import type { RunResult } from "./contract.js";
import type { ExitClass } from "./classifier.js";
import type { EvidenceItem } from "./evidence.js";
import type { LlmReview, Verdict } from "./reviewer.js";

export type CompletionState =
  | "running"
  | "reviewing"
  | "continuing"
  /** The current attempt died with a gateway restart/shutdown — rechecked after boot. */
  | "interrupted"
  | "verified"
  | "unverified"
  | "failed"
  | "stalled"
  | "blocked"
  | "needs_input"
  /** Auto-continuation stopped: the same review reasons came back twice — a human must look. */
  | "needs_owner"
  | "accepted"
  | "rejected";

export const TERMINAL_STATES: ReadonlySet<CompletionState> = new Set([
  "verified",
  "unverified",
  "failed",
  "stalled",
  "blocked",
  "needs_input",
  "needs_owner",
  "accepted",
  "rejected",
]);

export interface CompletionAttempt {
  n: number;
  startedAt: number;
  endedAt: number | null;
  exitCode: number | null;
  kind: ExitClass | null;
  reasons: string[];
  sessionId: string | null;
  /** Durable tmux key the attempt ran under (runId for attempt 1, runId-cN after). */
  durableKey: string | null;
  /** Prompt that started this attempt (continuations only). */
  prompt?: string;
  verdict?: Verdict;
  /** Record round this attempt belongs to (continuation budget is per round). */
  round?: number;
  /** Review reasons for this attempt (drives the repeated-reasons continuation guard). */
  reviewReasons?: string[];
  /** Directories the agent worked in this attempt (from its transcript). */
  workdirs?: string[];
}

export interface CompletionReview {
  verdict: Verdict;
  reasons: string[];
  evidence: EvidenceItem[];
  visualFiles: string[];
  visualSatisfied: boolean;
  screenshots: string[];
  llm: LlmReview | null;
  changedFiles: string[];
  /** Real count when `changedFiles` was capped for storage (see MAX_STORED_CHANGED_FILES). */
  changedFilesTotal?: number;
  /** Real count when `visualFiles` was capped for storage. */
  visualFilesTotal?: number;
  /** Real count when `evidence` was capped for storage. */
  evidenceTotal?: number;
  commits: string[];
  reviewedAt: number;
  /** Non-blocking notes (checks the gateway could not re-run for environmental reasons). */
  warnings?: string[];
  /** The tree the review ran against (the run's own worktree when it used one). */
  workspace?: { top: string | null; branch: string | null; source: string };
}

export interface CompletionRecord {
  runId: string;
  /** Short id used in Telegram callback data. */
  token: string;
  childSessionKey: string;
  requesterSessionKey: string;
  label: string;
  task: string;
  backend: string | null;
  model: string | null;
  workdir: string | null;
  baseCommit: string | null;
  startedAt: number;
  updatedAt: number;
  state: CompletionState;
  attempts: CompletionAttempt[];
  maxContinuations: number;
  result: RunResult | null;
  review: CompletionReview | null;
  terminalAt: number | null;
  /** Round counter — bumped when an operator reopens a terminal run. */
  round: number;
  /** Operator decision (Continue / Retry / Accept / Reject). */
  decision?: { action: string; by: string | null; at: number; note?: string };
  delivered?: { telegram?: number; ui?: number; push?: number };
  goalId?: string | null;
  /** Arbitrary caller tags (scheduled tasks put their task id here). */
  tags?: Record<string, string>;
  /** Directories the agent worked in across attempts (transcript cwd / cd targets / edited files). */
  agentWorkdirs?: string[];
  /** visual_verify capture dirs the agent produced (from tool results). */
  visualDirs?: string[];
}

export interface CompletionEvent {
  seq: number;
  ts: number;
  type: "run.started" | "run.attempt" | "run.continued" | "run.terminal" | "run.decision";
  runId: string;
  requesterSessionKey: string;
  label: string;
  state: CompletionState;
  verdict?: Verdict;
  summary?: string;
  reasons?: string[];
  attempt?: number;
  round?: number;
}

const MAX_RECORDS = 2000;
const MAX_EVENTS_IN_MEMORY = 5000;

/**
 * Storage caps for the per-record lists. A review in a worktree full of
 * untracked build backups (dist.pre-*) used to store ~78k changed paths per
 * record: records.json reached 192 MB, every update re-stringified all of it
 * synchronously (1–2 s event-loop stall, +400 MB heap), and verification.list
 * answered with up to 165 MB — the live gateway's recurring heap-limit crash.
 * The pipeline still sees the full lists while it reviews; only what is kept
 * in memory / on disk / on the wire is capped, with the real counts alongside.
 */
export const MAX_STORED_CHANGED_FILES = 200;
export const MAX_STORED_VISUAL_FILES = 100;
export const MAX_STORED_EVIDENCE = 120;
const MAX_STORED_LIST_STRINGS = 100;
/** Coalesce bursts of record updates into one write. */
// records.json holds up to MAX_RECORDS full records (~40 MB on a busy
// install): one JSON.stringify of it blocks the event loop ~0.2-0.7 s. At 1 s
// a busy minute meant a stall every second; 5 s caps it at one per 5 s. Waiters
// read the in-memory map; shutdown/exit still flush synchronously.
const PERSIST_DEBOUNCE_MS = 5000;

let records: Map<string, CompletionRecord> | null = null;
let events: CompletionEvent[] = [];
let seq = 0;
let loadedDir: string | null = null;
const bus = new EventEmitter();
bus.setMaxListeners(0);

export function verificationDir(): string {
  return path.join(resolveStateDir(), "verification");
}

export function verificationRunDir(runId: string): string {
  const safe = runId.replace(/[^a-zA-Z0-9._-]/g, "_");
  return path.join(verificationDir(), safe);
}

function recordsPath(): string {
  return path.join(verificationDir(), "records.json");
}

function eventsPath(): string {
  return path.join(verificationDir(), "events.jsonl");
}

function ensureLoaded(): Map<string, CompletionRecord> {
  const dir = verificationDir();
  if (records && loadedDir === dir) return records;
  // Switching state dirs (tests): write the old dir's pending changes first.
  if (records) flushVerificationStore();
  records = new Map();
  events = [];
  seq = 0;
  loadedDir = dir;
  try {
    const raw = JSON.parse(readFileSync(recordsPath(), "utf8")) as { records?: CompletionRecord[] };
    let compacted = 0;
    for (const r of raw.records ?? []) {
      if (!r?.runId) continue;
      if (compactRecord(r)) compacted += 1;
      records.set(r.runId, r);
    }
    // Rewrite an oversized legacy file once so the next boot parses the small one.
    if (compacted > 0) schedulePersist();
  } catch {
    /* fresh */
  }
  try {
    const lines = readFileSync(eventsPath(), "utf8").split("\n");
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const ev = JSON.parse(line) as CompletionEvent;
        events.push(ev);
        if (ev.seq > seq) seq = ev.seq;
      } catch {
        /* torn line */
      }
    }
    if (events.length > MAX_EVENTS_IN_MEMORY) events = events.slice(-MAX_EVENTS_IN_MEMORY);
  } catch {
    /* fresh */
  }
  return records;
}

function capList<T>(list: T[] | undefined, max: number): { list: T[]; total: number } | null {
  if (!Array.isArray(list) || list.length <= max) return null;
  return { list: list.slice(0, max), total: list.length };
}

/**
 * Cap the unbounded per-record lists in place. Returns true when anything was
 * trimmed. Idempotent: the `*Total` fields keep the original counts.
 */
export function compactRecord(rec: CompletionRecord): boolean {
  let changed = false;
  const review = rec.review;
  if (review) {
    const cf = capList(review.changedFiles, MAX_STORED_CHANGED_FILES);
    if (cf) {
      review.changedFiles = cf.list;
      review.changedFilesTotal = Math.max(review.changedFilesTotal ?? 0, cf.total);
      changed = true;
    }
    const vf = capList(review.visualFiles, MAX_STORED_VISUAL_FILES);
    if (vf) {
      review.visualFiles = vf.list;
      review.visualFilesTotal = Math.max(review.visualFilesTotal ?? 0, vf.total);
      changed = true;
    }
    const ev = capList(review.evidence, MAX_STORED_EVIDENCE);
    if (ev) {
      review.evidence = ev.list;
      review.evidenceTotal = Math.max(review.evidenceTotal ?? 0, ev.total);
      changed = true;
    }
    for (const key of ["screenshots", "commits", "warnings", "reasons"] as const) {
      const c = capList(review[key], MAX_STORED_LIST_STRINGS);
      if (c) {
        review[key] = c.list;
        changed = true;
      }
    }
  }
  for (const key of ["agentWorkdirs", "visualDirs"] as const) {
    const c = capList(rec[key], MAX_STORED_LIST_STRINGS);
    if (c) {
      rec[key] = c.list;
      changed = true;
    }
  }
  for (const a of rec.attempts ?? []) {
    const w = capList(a.workdirs, MAX_STORED_LIST_STRINGS);
    if (w) {
      a.workdirs = w.list;
      changed = true;
    }
  }
  return changed;
}

let persistTimer: ReturnType<typeof setTimeout> | null = null;
let exitHookInstalled = false;

function schedulePersist(): void {
  if (!exitHookInstalled) {
    exitHookInstalled = true;
    // Last-chance synchronous flush (graceful shutdown / process.exit).
    process.once("exit", () => flushVerificationStore());
  }
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    writeRecordsNow({ async: true });
  }, PERSIST_DEBOUNCE_MS);
  persistTimer.unref?.();
}

/** Write any pending record changes to disk now (shutdown, tests). */
export function flushVerificationStore(): void {
  if (!persistTimer && asyncWritesInFlight === 0) return;
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = null;
  // Also covers an async write that has not landed yet (it is superseded).
  writeRecordsNow();
}

function persist(): void {
  ensureLoaded();
  schedulePersist();
}

/** Bumped per write; an async write only lands if nothing newer was written meanwhile. */
let writeGeneration = 0;
let asyncWritesInFlight = 0;

/**
 * Serialize synchronously (consistent snapshot), then write. The debounced
 * path writes asynchronously so a slow disk never stalls the event loop; the
 * flush path (shutdown, exit, tests) writes synchronously.
 */
function writeRecordsNow(opts?: { async?: boolean }): void {
  if (!records) return;
  const map = records;
  const dir = loadedDir ?? verificationDir();
  const gen = ++writeGeneration;
  try {
    mkdirSync(dir, { recursive: true });
    let list = [...map.values()].sort((a, b) => a.startedAt - b.startedAt);
    if (list.length > MAX_RECORDS) {
      // Drop the oldest terminal records first.
      const drop = list
        .filter((r) => TERMINAL_STATES.has(r.state))
        .slice(0, list.length - MAX_RECORDS);
      for (const r of drop) map.delete(r.runId);
      list = [...map.values()];
    }
    const file = path.join(dir, "records.json");
    const body = JSON.stringify({ version: 1, records: list });
    if (opts?.async) {
      const tmp = `${file}.${process.pid}.${gen}.tmp`;
      asyncWritesInFlight += 1;
      void writeFile(tmp, body)
        .finally(() => {
          asyncWritesInFlight -= 1;
        })
        .then(() => {
          // Rename is synchronous and checked in the same tick, so a newer
          // write (sync flush or a later async one) is never replaced by an older one.
          if (gen === writeGeneration) renameSync(tmp, file);
          else rmSync(tmp, { force: true });
        })
        .catch(() => {
          try {
            rmSync(tmp, { force: true });
          } catch {
            /* ignore */
          }
        });
      return;
    }
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, body);
    renameSync(tmp, file);
  } catch {
    /* best effort — in-memory state still serves waiters */
  }
}

function shortToken(runId: string): string {
  let h = 0;
  for (let i = 0; i < runId.length; i++) h = (Math.imul(31, h) + runId.charCodeAt(i)) | 0;
  return `${(h >>> 0).toString(36)}${Date.now().toString(36).slice(-3)}`;
}

export function getRecord(runId: string): CompletionRecord | undefined {
  return ensureLoaded().get(runId);
}

export function getRecordByToken(token: string): CompletionRecord | undefined {
  for (const r of ensureLoaded().values()) if (r.token === token) return r;
  return undefined;
}

export function listRecords(filter?: {
  requesterSessionKey?: string;
  states?: CompletionState[];
  limit?: number;
}): CompletionRecord[] {
  let list = [...ensureLoaded().values()];
  if (filter?.requesterSessionKey)
    list = list.filter((r) => r.requesterSessionKey === filter.requesterSessionKey);
  if (filter?.states?.length) list = list.filter((r) => filter.states!.includes(r.state));
  list.sort((a, b) => b.updatedAt - a.updatedAt);
  return list.slice(0, filter?.limit ?? 100);
}

const LIST_FILES = 50;
const LIST_PROMPT_CHARS = 600;

/**
 * Wire projection for list responses (verification.list polls every few
 * seconds from several clients): the same record shape with the file lists
 * and continuation prompts shortened. `verification.get` still returns the
 * stored record.
 */
export function summarizeRecordForList(rec: CompletionRecord): CompletionRecord {
  const review = rec.review
    ? {
        ...rec.review,
        changedFiles: rec.review.changedFiles.slice(0, LIST_FILES),
        changedFilesTotal: rec.review.changedFilesTotal ?? rec.review.changedFiles.length,
        visualFiles: rec.review.visualFiles.slice(0, LIST_FILES),
        visualFilesTotal: rec.review.visualFilesTotal ?? rec.review.visualFiles.length,
      }
    : null;
  return {
    ...rec,
    review,
    attempts: rec.attempts.map((a) =>
      a.prompt && a.prompt.length > LIST_PROMPT_CHARS
        ? { ...a, prompt: `${a.prompt.slice(0, LIST_PROMPT_CHARS)}…` }
        : a,
    ),
  };
}

export function createRecord(init: {
  runId: string;
  childSessionKey: string;
  requesterSessionKey: string;
  label: string;
  task: string;
  backend?: string | null;
  model?: string | null;
  workdir?: string | null;
  baseCommit?: string | null;
  startedAt?: number;
  maxContinuations?: number;
  goalId?: string | null;
  tags?: Record<string, string>;
}): CompletionRecord {
  const map = ensureLoaded();
  const existing = map.get(init.runId);
  if (existing) return existing;
  const now = Date.now();
  const rec: CompletionRecord = {
    runId: init.runId,
    token: shortToken(init.runId),
    childSessionKey: init.childSessionKey,
    requesterSessionKey: init.requesterSessionKey,
    label: init.label,
    task: init.task,
    backend: init.backend ?? null,
    model: init.model ?? null,
    workdir: init.workdir ?? null,
    baseCommit: init.baseCommit ?? null,
    startedAt: init.startedAt ?? now,
    updatedAt: now,
    state: "running",
    attempts: [
      {
        n: 1,
        startedAt: init.startedAt ?? now,
        endedAt: null,
        exitCode: null,
        kind: null,
        reasons: [],
        sessionId: null,
        durableKey: init.runId,
      },
    ],
    maxContinuations: init.maxContinuations ?? DEFAULT_MAX_CONTINUATIONS,
    result: null,
    review: null,
    terminalAt: null,
    round: 1,
    goalId: init.goalId ?? null,
    tags: init.tags,
  };
  map.set(rec.runId, rec);
  persist();
  appendEvent({ type: "run.started", rec });
  return rec;
}

export const DEFAULT_MAX_CONTINUATIONS = 3;

export function updateRecord(
  runId: string,
  patch: (rec: CompletionRecord) => void,
): CompletionRecord | undefined {
  const rec = ensureLoaded().get(runId);
  if (!rec) return undefined;
  patch(rec);
  compactRecord(rec);
  rec.updatedAt = Date.now();
  persist();
  bus.emit("record", rec);
  return rec;
}

function appendEvent(p: {
  type: CompletionEvent["type"];
  rec: CompletionRecord;
  summary?: string;
  reasons?: string[];
}): CompletionEvent {
  ensureLoaded();
  seq += 1;
  const ev: CompletionEvent = {
    seq,
    ts: Date.now(),
    type: p.type,
    runId: p.rec.runId,
    requesterSessionKey: p.rec.requesterSessionKey,
    label: p.rec.label,
    state: p.rec.state,
    verdict: p.rec.review?.verdict,
    summary: p.summary,
    reasons: p.reasons,
    attempt: p.rec.attempts.length,
    round: p.rec.round,
  };
  events.push(ev);
  if (events.length > MAX_EVENTS_IN_MEMORY) events.splice(0, events.length - MAX_EVENTS_IN_MEMORY);
  try {
    mkdirSync(verificationDir(), { recursive: true });
    appendFileSync(eventsPath(), `${JSON.stringify(ev)}\n`);
  } catch {
    /* best effort */
  }
  bus.emit("event", ev);
  return ev;
}

export function recordEvent(
  runId: string,
  type: CompletionEvent["type"],
  extra?: { summary?: string; reasons?: string[] },
): CompletionEvent | null {
  const rec = getRecord(runId);
  if (!rec) return null;
  return appendEvent({ type, rec, ...extra });
}

/**
 * Move a record into a terminal state exactly once per round. Returns the
 * event when this call made the transition, null when it was already terminal.
 */
export function markTerminal(
  runId: string,
  state: CompletionState,
  extra?: { summary?: string; reasons?: string[] },
): CompletionEvent | null {
  const rec = getRecord(runId);
  if (!rec) return null;
  if (!TERMINAL_STATES.has(state)) throw new Error(`not a terminal state: ${state}`);
  if (TERMINAL_STATES.has(rec.state) && rec.terminalAt) return null;
  rec.state = state;
  rec.terminalAt = Date.now();
  rec.updatedAt = rec.terminalAt;
  persist();
  bus.emit("record", rec);
  return appendEvent({ type: "run.terminal", rec, ...extra });
}

/**
 * Correct a terminal state after an owner-requested re-review (e.g. the
 * original review had no working judge). Same round; appends a run.terminal
 * event so inbox readers see the new verdict. Owner decisions are final.
 */
export function resettleRecord(
  runId: string,
  state: CompletionState,
  extra?: { summary?: string; reasons?: string[] },
): CompletionEvent | null {
  const rec = getRecord(runId);
  if (!rec) return null;
  if (!TERMINAL_STATES.has(state)) throw new Error(`not a terminal state: ${state}`);
  if (rec.state === "accepted" || rec.state === "rejected") return null;
  if (rec.state === state && rec.terminalAt) return null;
  rec.state = state;
  rec.terminalAt = Date.now();
  rec.updatedAt = rec.terminalAt;
  persist();
  bus.emit("record", rec);
  return appendEvent({ type: "run.terminal", rec, ...extra });
}

/** Reopen a terminal record for another round (operator Continue / Retry). */
export function reopenRecord(runId: string): CompletionRecord | undefined {
  return updateRecord(runId, (rec) => {
    rec.state = "continuing";
    rec.terminalAt = null;
    rec.round += 1;
  });
}

export function isTerminal(rec: CompletionRecord | undefined): boolean {
  return Boolean(rec && TERMINAL_STATES.has(rec.state) && rec.terminalAt);
}

export function listEvents(params: {
  cursor?: number;
  requesterSessionKey?: string;
  runIds?: string[];
  types?: CompletionEvent["type"][];
  limit?: number;
}): { events: CompletionEvent[]; cursor: number } {
  ensureLoaded();
  const from = params.cursor ?? 0;
  const runIds = params.runIds?.length ? new Set(params.runIds) : null;
  const out: CompletionEvent[] = [];
  for (const ev of events) {
    if (ev.seq <= from) continue;
    if (params.requesterSessionKey && ev.requesterSessionKey !== params.requesterSessionKey)
      continue;
    if (runIds && !runIds.has(ev.runId)) continue;
    if (params.types?.length && !params.types.includes(ev.type)) continue;
    out.push(ev);
    if (out.length >= (params.limit ?? 100)) break;
  }
  // Truncated by limit → resume after the last returned event; otherwise
  // nothing else matched up to the head, so the caller can skip to it.
  const truncated = out.length >= (params.limit ?? 100);
  return { events: out, cursor: truncated ? out[out.length - 1].seq : Math.max(from, seq) };
}

export function currentCursor(): number {
  ensureLoaded();
  return seq;
}

export function onCompletionEvent(fn: (ev: CompletionEvent) => void): () => void {
  bus.on("event", fn);
  return () => bus.off("event", fn);
}

/**
 * Block until the given runs are terminal. `mode: "any"` resolves on the
 * first terminal run; `"all"` when every run is terminal (unknown runIds are
 * reported as `unknown` immediately so a typo never hangs the caller).
 */
export async function waitForRuns(params: {
  runIds: string[];
  mode?: "any" | "all";
  timeoutMs: number;
  /** Resolver for runs with no completion record (e.g. legacy registry runs). */
  fallback?: (runId: string) => CompletionRecord | "running" | "unknown";
}): Promise<{ done: CompletionRecord[]; pending: string[]; unknown: string[]; timedOut: boolean }> {
  const mode = params.mode ?? "all";
  const ids = [...new Set(params.runIds)];
  const evaluate = () => {
    const done: CompletionRecord[] = [];
    const pending: string[] = [];
    const unknown: string[] = [];
    for (const id of ids) {
      const rec = getRecord(id);
      if (rec) {
        if (isTerminal(rec)) done.push(rec);
        else pending.push(id);
        continue;
      }
      const fb = params.fallback?.(id) ?? "unknown";
      if (fb === "unknown") unknown.push(id);
      else if (fb === "running") pending.push(id);
      else done.push(fb);
    }
    const satisfied =
      mode === "any" ? done.length > 0 || pending.length === 0 : pending.length === 0;
    return { done, pending, unknown, satisfied };
  };
  const first = evaluate();
  if (first.satisfied || params.timeoutMs <= 0) {
    return {
      done: first.done,
      pending: first.pending,
      unknown: first.unknown,
      timedOut: !first.satisfied,
    };
  }
  return await new Promise((resolve) => {
    let finished = false;
    const finish = (timedOut: boolean) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearInterval(poll);
      bus.off("record", onRecord);
      const r = evaluate();
      resolve({
        done: r.done,
        pending: r.pending,
        unknown: r.unknown,
        timedOut: timedOut && !r.satisfied,
      });
    };
    const onRecord = (rec: CompletionRecord) => {
      if (ids.includes(rec.runId) && evaluate().satisfied) finish(false);
    };
    bus.on("record", onRecord);
    // Fallback runs (no record) do not emit — poll them cheaply.
    const poll = setInterval(() => {
      if (evaluate().satisfied) finish(false);
    }, 2000);
    const timer = setTimeout(() => finish(true), params.timeoutMs);
  });
}

export function resetVerificationStoreForTests(): void {
  // A real restart flushes on exit; mirror that so reload tests see the writes.
  flushVerificationStore();
  records = null;
  events = [];
  seq = 0;
  loadedDir = null;
  bus.removeAllListeners();
  bus.setMaxListeners(0);
  if (existsSync(verificationDir())) {
    /* tests use a temp state dir */
  }
}
