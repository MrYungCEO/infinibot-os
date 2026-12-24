/**
 * Schedule chat records — the "custom schedule chat modal" + inline schedule
 * cards, same pattern as agent → user input (src/user-input/registry.ts):
 *
 *   kind "proposal"  an agent (native, sub-agent, CLI brain or MCP client via
 *                    `schedule_propose`) proposes to create / update / delete
 *                    a schedule. The control UI shows a card + modal where the
 *                    person reviews and edits the cadence (presets or cron),
 *                    time / timezone and target, then confirms or cancels. On
 *                    confirm the gateway applies it through the cron service
 *                    (setScheduleApplier) and the agent gets the job id back.
 *   kind "card"      a read-only snapshot of one or more schedules an agent
 *                    showed in chat (`schedule_show`, or after the cron tool
 *                    adds / updates / lists jobs). Status "shown" at once.
 *
 * Records are tied to the asking session, persisted to
 * <stateDir>/schedules/chat.json and reloaded by `schedule_chat.list` on every
 * UI (re)connect — a reload or gateway restart never loses a card or a pending
 * proposal. Waiters are in-process; after a restart the agent re-polls with
 * `wait_schedule_proposal`.
 */

import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { resolveStateDir } from "../config/paths.js";
import { redactSensitiveText } from "../logging/redact.js";
import type { ScheduleEntry } from "./aggregate.js";
import { normalizeDraft, type ScheduleDraft } from "./draft.js";

export type ScheduleChatKind = "proposal" | "card";
export type ProposalAction = "create" | "update" | "delete";
export type ScheduleChatStatus =
  | "pending"
  | "confirmed"
  | "cancelled"
  | "expired"
  | "failed"
  | "shown";
export type ScheduleChatVia = "ui" | "agent" | "system";

export interface ScheduleChatRequester {
  agentId: string | null;
  sessionKey: string | null;
  label: string | null;
  channel: string | null;
}

export interface ScheduleChatRecord {
  id: string;
  kind: ScheduleChatKind;
  title: string;
  /** Agent's note: why / what this schedule is for. */
  note: string;
  /** proposal only */
  action?: ProposalAction;
  draft?: ScheduleDraft;
  /** Existing cron job id (update / delete proposals). */
  jobId?: string;
  /** Card: schedule snapshot (also filled for a confirmed proposal). */
  entries?: ScheduleEntry[];
  ownerTz: string;
  requester: ScheduleChatRequester;
  status: ScheduleChatStatus;
  createdAt: number;
  expiresAt: number;
  resolvedAt?: number;
  resolvedVia?: ScheduleChatVia;
  result?: {
    jobId?: string;
    /** The person changed the agent's draft before confirming. */
    edited?: boolean;
    reason?: string;
    error?: string;
  };
}

export type ScheduleChatEvent =
  | { type: "requested"; record: ScheduleChatRecord }
  | { type: "resolved"; record: ScheduleChatRecord };

/** Applies a confirmed proposal (wired to the cron service by the gateway). */
export type ScheduleApplier = (p: {
  action: ProposalAction;
  draft?: ScheduleDraft;
  jobId?: string;
}) => Promise<{ jobId?: string; entry?: ScheduleEntry }>;

export const SCHEDULE_PROPOSAL_DEFAULT_TIMEOUT_MS = 30 * 60_000;
const MAX_TIMEOUT_MS = 24 * 60 * 60_000;
const MIN_TIMEOUT_MS = 10_000;
const KEEP_MS = 7 * 24 * 60 * 60_000;
const KEEP_MAX = 400;
const ENTRIES_MAX = 50;

interface InMemory {
  records: Map<string, ScheduleChatRecord>;
  timers: Map<string, ReturnType<typeof setTimeout>>;
  waiters: Map<string, Set<(r: ScheduleChatRecord) => void>>;
  listeners: Set<(e: ScheduleChatEvent) => void>;
  applier: ScheduleApplier | null;
  loaded: boolean;
  dir: string | null;
  persist: boolean;
  now: () => number;
}

const state: InMemory = {
  records: new Map(),
  timers: new Map(),
  waiters: new Map(),
  listeners: new Set(),
  applier: null,
  loaded: false,
  dir: null,
  persist: true,
  now: () => Date.now(),
};

function clean(raw: unknown, max: number): string {
  if (typeof raw !== "string" || !raw.trim()) return "";
  const v = redactSensitiveText(raw.slice(0, max * 4), { mode: "tools", full: true }).trim();
  return v.length <= max ? v : `${v.slice(0, max - 1)}…`;
}

function storeFile(): string {
  return path.join(state.dir ?? path.join(resolveStateDir(), "schedules"), "chat.json");
}

function save(): void {
  if (!state.persist) return;
  try {
    const cutoff = state.now() - KEEP_MS;
    const done = [...state.records.values()]
      .filter((r) => r.status !== "pending")
      .sort((a, b) => (b.resolvedAt ?? b.createdAt) - (a.resolvedAt ?? a.createdAt));
    done.forEach((r, i) => {
      if (i >= KEEP_MAX || (r.resolvedAt ?? r.createdAt) < cutoff) state.records.delete(r.id);
    });
    const file = storeFile();
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, records: [...state.records.values()] }), {
      mode: 0o600,
    });
    fs.renameSync(tmp, file);
  } catch {
    /* best-effort */
  }
}

export function loadScheduleChatRegistry(): void {
  if (state.loaded) return;
  state.loaded = true;
  if (!state.persist) return;
  let raw: { records?: ScheduleChatRecord[] } | null = null;
  try {
    raw = JSON.parse(fs.readFileSync(storeFile(), "utf8"));
  } catch {
    return;
  }
  const expired: string[] = [];
  for (const rec of raw?.records ?? []) {
    if (!rec || typeof rec.id !== "string") continue;
    state.records.set(rec.id, rec);
    if (rec.status !== "pending") continue;
    if (rec.expiresAt <= state.now()) expired.push(rec.id);
    else armExpiry(rec);
  }
  for (const id of expired) finish(id, "expired", "system", { reason: "expired" });
}

function ensureLoaded(): void {
  if (!state.loaded) loadScheduleChatRegistry();
}

export function onScheduleChatEvent(l: (e: ScheduleChatEvent) => void): () => void {
  state.listeners.add(l);
  return () => state.listeners.delete(l);
}

export function setScheduleApplier(fn: ScheduleApplier | null): void {
  state.applier = fn;
}

function emit(e: ScheduleChatEvent): void {
  for (const l of state.listeners) {
    try {
      l(e);
    } catch {
      /* a broken surface must never break the registry */
    }
  }
}

function armExpiry(rec: ScheduleChatRecord): void {
  const prev = state.timers.get(rec.id);
  if (prev) clearTimeout(prev);
  const t = setTimeout(
    () => {
      state.timers.delete(rec.id);
      finish(rec.id, "expired", "system", { reason: "expired" });
    },
    Math.max(0, rec.expiresAt - state.now()),
  );
  (t as { unref?: () => void }).unref?.();
  state.timers.set(rec.id, t);
}

function finish(
  id: string,
  status: Exclude<ScheduleChatStatus, "pending" | "shown">,
  via: ScheduleChatVia,
  result: ScheduleChatRecord["result"],
  patch?: Partial<ScheduleChatRecord>,
): ScheduleChatRecord | null {
  const rec = state.records.get(id);
  if (!rec || rec.status !== "pending") return null;
  Object.assign(rec, patch ?? {});
  rec.status = status;
  rec.resolvedAt = state.now();
  rec.resolvedVia = via;
  rec.result = result;
  const t = state.timers.get(id);
  if (t) clearTimeout(t);
  state.timers.delete(id);
  save();
  const waiters = state.waiters.get(id);
  state.waiters.delete(id);
  for (const w of waiters ?? []) w(rec);
  emit({ type: "resolved", record: rec });
  return rec;
}

function newId(): string {
  return `sch_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`;
}

function cleanRequester(r?: Partial<ScheduleChatRequester>): ScheduleChatRequester {
  return {
    agentId: r?.agentId ?? null,
    sessionKey: r?.sessionKey ?? null,
    label: clean(r?.label ?? "", 120) || null,
    channel: r?.channel ?? null,
  };
}

// ── Core API ───────────────────────────────────────────────────────────────

export function createScheduleProposal(input: {
  action: ProposalAction;
  title?: string;
  note?: string;
  draft?: unknown;
  jobId?: string;
  /** Snapshot of the schedule being changed (update / delete). */
  entries?: ScheduleEntry[];
  ownerTz: string;
  requester?: Partial<ScheduleChatRequester>;
  timeoutMs?: number;
}): ScheduleChatRecord {
  ensureLoaded();
  const action: ProposalAction =
    input.action === "update" || input.action === "delete" ? input.action : "create";
  if (action !== "create" && !input.jobId) throw new Error(`${action} needs the schedule's jobId`);
  const draft = action === "delete" ? undefined : normalizeDraft(input.draft, input.ownerTz);
  const now = state.now();
  const timeoutMs = Math.min(
    MAX_TIMEOUT_MS,
    Math.max(MIN_TIMEOUT_MS, input.timeoutMs ?? SCHEDULE_PROPOSAL_DEFAULT_TIMEOUT_MS),
  );
  const defaultTitle =
    action === "delete"
      ? `Delete schedule ${input.entries?.[0]?.name ?? input.jobId}`
      : action === "update"
        ? `Update schedule: ${draft!.name}`
        : `New schedule: ${draft!.name}`;
  const rec: ScheduleChatRecord = {
    id: newId(),
    kind: "proposal",
    action,
    title: clean(input.title, 200) || clean(defaultTitle, 200),
    note: clean(input.note, 2_000),
    ...(draft ? { draft } : {}),
    ...(input.jobId ? { jobId: input.jobId } : {}),
    ...(input.entries?.length ? { entries: input.entries.slice(0, ENTRIES_MAX) } : {}),
    ownerTz: input.ownerTz,
    requester: cleanRequester(input.requester),
    status: "pending",
    createdAt: now,
    expiresAt: now + timeoutMs,
  };
  state.records.set(rec.id, rec);
  armExpiry(rec);
  save();
  emit({ type: "requested", record: rec });
  return rec;
}

/** A read-only schedule card in the asking chat. */
export function postScheduleCard(input: {
  title: string;
  note?: string;
  entries: ScheduleEntry[];
  ownerTz: string;
  requester?: Partial<ScheduleChatRequester>;
}): ScheduleChatRecord {
  ensureLoaded();
  const now = state.now();
  const rec: ScheduleChatRecord = {
    id: newId(),
    kind: "card",
    title: clean(input.title, 200) || "Schedules",
    note: clean(input.note, 2_000),
    entries: input.entries.slice(0, ENTRIES_MAX),
    ownerTz: input.ownerTz,
    requester: cleanRequester(input.requester),
    status: "shown",
    createdAt: now,
    expiresAt: now,
    resolvedAt: now,
    resolvedVia: "agent",
  };
  state.records.set(rec.id, rec);
  save();
  emit({ type: "requested", record: rec });
  return rec;
}

export function getScheduleChatRecord(id: string): ScheduleChatRecord | null {
  ensureLoaded();
  return state.records.get(id) ?? null;
}

export function listScheduleChatRecords(filter?: {
  status?: ScheduleChatStatus | "all";
  kind?: ScheduleChatKind;
  sessionKey?: string;
  limit?: number;
}): ScheduleChatRecord[] {
  ensureLoaded();
  const status = filter?.status ?? "pending";
  const all = [...state.records.values()]
    .filter((r) => status === "all" || r.status === status)
    .filter((r) => !filter?.kind || r.kind === filter.kind)
    .filter((r) => !filter?.sessionKey || sameSession(r.requester.sessionKey, filter.sessionKey))
    .sort((a, b) => a.createdAt - b.createdAt);
  const limit = Math.max(1, Math.min(500, filter?.limit ?? 100));
  return all.slice(Math.max(0, all.length - limit));
}

/** Alias-aware: "main" vs "agent:main:main", "webchat-x" vs "agent:ceo:webchat-x". */
export function sameSession(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  const split = (k: string) => {
    const m = /^agent:([^:]+):(.+)$/.exec(k.trim().toLowerCase());
    return m ? { agent: m[1]!, rest: m[2]! } : { agent: null, rest: k.trim().toLowerCase() };
  };
  const x = split(a);
  const y = split(b);
  if (x.rest !== y.rest) return false;
  return !x.agent || !y.agent || x.agent === y.agent;
}

export type ResolveResult =
  | { ok: true; record: ScheduleChatRecord }
  | { ok: false; error: string; record?: ScheduleChatRecord };

/**
 * The person confirmed (optionally with an edited draft). Applies it through
 * the gateway's applier; a failed apply keeps the proposal pending with the
 * error so the modal can show it and the person can fix the draft.
 */
export async function confirmScheduleProposal(
  id: string,
  editedDraft?: unknown,
  via: ScheduleChatVia = "ui",
  applierOverride?: ScheduleApplier,
): Promise<ResolveResult> {
  ensureLoaded();
  const rec = state.records.get(id);
  if (!rec || rec.kind !== "proposal") return { ok: false, error: "unknown proposal id" };
  if (rec.status !== "pending") return { ok: false, error: `proposal is already ${rec.status}` };
  const applier = applierOverride ?? state.applier;
  if (!applier) return { ok: false, error: "the cron service is not available" };
  let draft = rec.draft;
  let edited = false;
  if (rec.action !== "delete" && editedDraft !== undefined) {
    try {
      draft = normalizeDraft(editedDraft, rec.ownerTz);
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
    edited = JSON.stringify(draft) !== JSON.stringify(rec.draft);
  }
  let applied: { jobId?: string; entry?: ScheduleEntry };
  try {
    applied = await applier({ action: rec.action!, draft, jobId: rec.jobId });
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    return { ok: false, error, record: rec };
  }
  const done = finish(
    id,
    "confirmed",
    via,
    {
      ...(applied.jobId ? { jobId: applied.jobId } : rec.jobId ? { jobId: rec.jobId } : {}),
      ...(edited ? { edited: true } : {}),
    },
    {
      ...(draft ? { draft } : {}),
      ...(applied.entry ? { entries: [applied.entry] } : {}),
    },
  );
  return done ? { ok: true, record: done } : { ok: false, error: "proposal is no longer pending" };
}

export function cancelScheduleProposal(
  id: string,
  reason: string | undefined,
  via: ScheduleChatVia,
): ResolveResult {
  ensureLoaded();
  const rec = state.records.get(id);
  if (!rec || rec.kind !== "proposal") return { ok: false, error: "unknown proposal id" };
  const done = finish(id, "cancelled", via, {
    reason: clean(reason ?? "", 500) || (via === "ui" ? "declined by the user" : "cancelled"),
  });
  return done
    ? { ok: true, record: done }
    : { ok: false, error: `proposal is already ${rec.status}` };
}

export function waitForScheduleProposal(
  id: string,
  waitMs: number,
): Promise<ScheduleChatRecord | null> {
  ensureLoaded();
  const rec = state.records.get(id);
  if (!rec) return Promise.resolve(null);
  if (rec.status !== "pending") return Promise.resolve(rec);
  return new Promise((resolve) => {
    const set = state.waiters.get(id) ?? new Set();
    const done = (r: ScheduleChatRecord) => {
      clearTimeout(timer);
      set.delete(done);
      resolve(r);
    };
    const timer = setTimeout(
      () => {
        set.delete(done);
        resolve(state.records.get(id) ?? null);
      },
      Math.max(0, waitMs),
    );
    (timer as { unref?: () => void }).unref?.();
    set.add(done);
    state.waiters.set(id, set);
  });
}

export function _resetScheduleChatRegistry(opts?: {
  dir?: string | null;
  persist?: boolean;
  now?: () => number;
}): void {
  for (const t of state.timers.values()) clearTimeout(t);
  state.timers.clear();
  state.records.clear();
  state.waiters.clear();
  state.listeners.clear();
  state.applier = null;
  state.dir = opts?.dir ?? null;
  state.persist = opts?.persist ?? Boolean(opts?.dir);
  state.now = opts?.now ?? (() => Date.now());
  state.loaded = !state.persist;
}
