/**
 * Agent → user input requests: one standard way for any agent (native,
 * sub-agent, or a CLI coder / external client over MCP) to ask the person at
 * the control UI for something it cannot get on its own.
 *
 *   kind "question"  Q&A: free text, single / multi choice or yes/no, with an
 *                    optional default. The answer goes back to the agent.
 *   kind "secret"    a provider API key or any named secret. The VALUE never
 *                    touches this registry: the control UI modal sends it to
 *                    `user_input.provide_secret`, which writes it straight to
 *                    the existing store (src/user-input/secret-sink.ts) and
 *                    resolves the request with a reference only
 *                    (`{profileId}` / `{ref}`). Records, events, the audit log
 *                    and tool results therefore never carry a secret.
 *
 * Pending requests are tied to the agent session that asked, expire, can be
 * cancelled by the agent or the user, are persisted to
 * <stateDir>/user-input/requests.json (no values in there, ever) and are
 * listed on every UI (re)connect via `user_input.list`, so a reload or a
 * gateway restart never loses one. Waiters are in-process: after a restart the
 * agent re-polls with `wait_user_input`.
 */

import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { resolveStateDir } from "../config/paths.js";
import { redactSensitiveText } from "../logging/redact.js";

export type UserInputKind = "question" | "secret";
export type UserInputStatus = "pending" | "answered" | "stored" | "cancelled" | "expired";
export type QuestionType = "text" | "single" | "multi" | "confirm";
export type SecretTarget = "provider" | "named";
export type UserInputVia = "ui" | "mcp" | "chat" | "system" | "agent";

export interface QuestionOption {
  value: string;
  label?: string;
  description?: string;
}

export interface QuestionSpec {
  type: QuestionType;
  options?: QuestionOption[];
  /** Default answer: a value (text / single / confirm "yes"|"no") or values (multi). */
  default?: string | string[];
  placeholder?: string;
  multiline?: boolean;
  /** Allow a typed answer besides the options (single / multi). */
  allowOther?: boolean;
}

export interface SecretSpec {
  target: SecretTarget;
  /** Provider id for target "provider" (e.g. "openrouter"); stored as `<provider>:default`. */
  provider?: string;
  /** Secret name for target "named" (e.g. "stripe-api-key"). */
  name?: string;
  /** Also expose it to tools/exec as this environment variable (named secrets). */
  envVar?: string;
  /** Shown under the input, e.g. "Starts with sk-or-…; from openrouter.ai/keys". */
  hint?: string;
  /** Where to create the key (opened from the modal). https only. */
  helpUrl?: string;
  /** Offer "Check key" before storing (providers with a live check). */
  validate?: boolean;
}

export interface UserInputResult {
  /** Question: the answer (string, or string[] for multi). */
  answer?: string | string[];
  /** Secret target "provider": the auth profile it was stored as. */
  profileId?: string;
  /** Secret target "named": the vault reference it was stored under. */
  ref?: string;
  /** Secret: the env var it is exported as, when requested. */
  envVar?: string;
  /** Secret: the key passed the live check before it was stored. */
  validated?: boolean;
  /** Cancel / expiry reason, or the user's note when declining. */
  reason?: string;
}

export interface UserInputRequester {
  agentId: string | null;
  sessionKey: string | null;
  /** Human label: agent name, coder label or MCP client. */
  label: string | null;
  /** Channel the asking turn came from (webchat, telegram…), when known. */
  channel: string | null;
}

export interface UserInputRecord {
  id: string;
  kind: UserInputKind;
  title: string;
  /** Why the agent needs it / the question body (redacted, clipped). */
  prompt: string;
  question?: QuestionSpec;
  secret?: SecretSpec;
  requester: UserInputRequester;
  status: UserInputStatus;
  createdAt: number;
  expiresAt: number;
  resolvedAt?: number;
  resolvedVia?: UserInputVia;
  result?: UserInputResult;
}

export type UserInputEvent =
  | { type: "requested"; record: UserInputRecord }
  | { type: "resolved"; record: UserInputRecord };
export type UserInputListener = (event: UserInputEvent) => void;

export interface CreateUserInputInput {
  kind: UserInputKind;
  title: string;
  prompt?: string;
  question?: QuestionSpec;
  secret?: SecretSpec;
  requester?: Partial<UserInputRequester>;
  timeoutMs?: number;
}

export const USER_INPUT_DEFAULT_TIMEOUT_MS = 30 * 60_000;
export const USER_INPUT_MAX_TIMEOUT_MS = 24 * 60 * 60_000;
export const USER_INPUT_MIN_TIMEOUT_MS = 10_000;
const TITLE_MAX = 200;
const PROMPT_MAX = 4_000;
const OPTION_MAX = 40;
const ANSWER_MAX = 8_000;
const RESOLVED_KEEP_MS = 3 * 24 * 60 * 60_000;
const RESOLVED_KEEP_MAX = 300;

const ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
export const SECRET_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
export const ENV_VAR_RE = /^[A-Z][A-Z0-9_]{1,63}$/;
/** Env vars a named secret may never overwrite (process + platform plumbing). */
const RESERVED_ENV = new Set([
  "PATH",
  "HOME",
  "NODE_OPTIONS",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "SHELL",
  "USER",
]);
const RESERVED_ENV_PREFIX = /^(INFINIBOT_|FLEET_|CLERK_|NEON_|FLY_|SAAS_)/;

// ── State ──────────────────────────────────────────────────────────────────

interface InMemory {
  records: Map<string, UserInputRecord>;
  timers: Map<string, ReturnType<typeof setTimeout>>;
  waiters: Map<string, Set<(r: UserInputRecord) => void>>;
  listeners: Set<UserInputListener>;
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
  loaded: false,
  dir: null,
  persist: true,
  now: () => Date.now(),
};

function storeDir(): string {
  return state.dir ?? path.join(resolveStateDir(), "user-input");
}

// ── Sanitising ─────────────────────────────────────────────────────────────

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1))}…`;
}

/** Redact anything secret-shaped (an agent may paste a key into its prompt) and clip. */
export function sanitizeUserInputText(raw: unknown, max: number): string {
  if (typeof raw !== "string" || !raw.trim()) return "";
  const pre = raw.length > max * 4 ? raw.slice(0, max * 4) : raw;
  return clip(redactSensitiveText(pre, { mode: "tools", full: true }).trim(), max);
}

function cleanId(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const v = raw.trim().toLowerCase();
  return ID_RE.test(v) ? v : undefined;
}

export function isAllowedSecretEnvVar(name: string): boolean {
  return ENV_VAR_RE.test(name) && !RESERVED_ENV.has(name) && !RESERVED_ENV_PREFIX.test(name);
}

function cleanQuestion(q: QuestionSpec | undefined): QuestionSpec {
  const type: QuestionType =
    q?.type === "single" || q?.type === "multi" || q?.type === "confirm" ? q.type : "text";
  const options = (q?.options ?? [])
    .map((o) => {
      const value = sanitizeUserInputText(typeof o === "string" ? o : o?.value, 200);
      if (!value) return null;
      const label = sanitizeUserInputText((o as QuestionOption)?.label, 200);
      const description = sanitizeUserInputText((o as QuestionOption)?.description, 400);
      return {
        value,
        ...(label ? { label } : {}),
        ...(description ? { description } : {}),
      } as QuestionOption;
    })
    .filter((o): o is QuestionOption => Boolean(o))
    .slice(0, OPTION_MAX);
  if ((type === "single" || type === "multi") && options.length === 0) {
    throw new Error(`a "${type}" question needs at least one option`);
  }
  const out: QuestionSpec = { type };
  if (type === "single" || type === "multi") out.options = options;
  if (type === "confirm")
    out.options = [
      { value: "yes", label: "Yes" },
      { value: "no", label: "No" },
    ];
  if (Array.isArray(q?.default)) {
    const d = q.default.map((v) => sanitizeUserInputText(v, 200)).filter(Boolean);
    if (d.length) out.default = type === "multi" ? d : d[0];
  } else if (typeof q?.default === "string" && q.default.trim()) {
    out.default = sanitizeUserInputText(q.default, 2_000);
  }
  const placeholder = sanitizeUserInputText(q?.placeholder, 200);
  if (placeholder) out.placeholder = placeholder;
  if (q?.multiline) out.multiline = true;
  if (q?.allowOther && (type === "single" || type === "multi")) out.allowOther = true;
  return out;
}

function cleanSecret(s: SecretSpec | undefined): SecretSpec {
  const target: SecretTarget =
    s?.target === "named" || (!s?.provider && s?.name) ? "named" : "provider";
  const out: SecretSpec = { target };
  if (target === "provider") {
    const provider = cleanId(s?.provider);
    if (!provider)
      throw new Error('secret requests need a provider id (e.g. "openrouter") or a name');
    out.provider = provider;
    if (s?.validate !== false) out.validate = true;
  } else {
    const name = typeof s?.name === "string" ? s.name.trim().toLowerCase() : "";
    if (!SECRET_NAME_RE.test(name)) {
      throw new Error("secret name must be 1-64 chars: letters, digits, '.', '_' or '-'");
    }
    out.name = name;
  }
  const envVar = typeof s?.envVar === "string" ? s.envVar.trim().toUpperCase() : "";
  if (envVar) {
    if (!isAllowedSecretEnvVar(envVar)) throw new Error(`envVar "${envVar}" is not allowed`);
    out.envVar = envVar;
  }
  const hint = sanitizeUserInputText(s?.hint, 300);
  if (hint) out.hint = hint;
  const helpUrl = typeof s?.helpUrl === "string" ? s.helpUrl.trim() : "";
  if (/^https:\/\/[^\s"'<>]+$/.test(helpUrl) && helpUrl.length <= 500) out.helpUrl = helpUrl;
  return out;
}

function newId(): string {
  return `uin_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`;
}

// ── Persistence ────────────────────────────────────────────────────────────

function audit(entry: Record<string, unknown>): void {
  if (!state.persist) return;
  try {
    const dir = storeDir();
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.appendFileSync(
      path.join(dir, "audit.jsonl"),
      `${JSON.stringify({ ts: new Date(state.now()).toISOString(), ...entry })}\n`,
      { mode: 0o600 },
    );
  } catch {
    /* best-effort */
  }
}

function prune(): void {
  const cutoff = state.now() - RESOLVED_KEEP_MS;
  const resolved = [...state.records.values()]
    .filter((r) => r.status !== "pending")
    .sort((a, b) => (b.resolvedAt ?? b.createdAt) - (a.resolvedAt ?? a.createdAt));
  resolved.forEach((r, i) => {
    if (i >= RESOLVED_KEEP_MAX || (r.resolvedAt ?? r.createdAt) < cutoff)
      state.records.delete(r.id);
  });
}

function save(): void {
  if (!state.persist) return;
  try {
    prune();
    const dir = storeDir();
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, "requests.json");
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(
      tmp,
      JSON.stringify({ version: 1, records: [...state.records.values()] }, null, 2),
      {
        mode: 0o600,
      },
    );
    fs.renameSync(tmp, file);
  } catch {
    /* best-effort */
  }
}

export function loadUserInputRegistry(): void {
  if (state.loaded) return;
  state.loaded = true;
  if (!state.persist) return;
  let raw: { records?: UserInputRecord[] } | null = null;
  try {
    raw = JSON.parse(fs.readFileSync(path.join(storeDir(), "requests.json"), "utf8"));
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
  if (!state.loaded) loadUserInputRegistry();
}

// ── Events ─────────────────────────────────────────────────────────────────

export function onUserInputEvent(listener: UserInputListener): () => void {
  state.listeners.add(listener);
  return () => state.listeners.delete(listener);
}

function emit(event: UserInputEvent): void {
  for (const l of state.listeners) {
    try {
      l(event);
    } catch {
      /* a broken surface must never break the registry */
    }
  }
}

function armExpiry(rec: UserInputRecord): void {
  const existing = state.timers.get(rec.id);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(
    () => {
      state.timers.delete(rec.id);
      finish(rec.id, "expired", "system", { reason: "expired" });
    },
    Math.max(0, rec.expiresAt - state.now()),
  );
  (timer as { unref?: () => void }).unref?.();
  state.timers.set(rec.id, timer);
}

function finish(
  id: string,
  status: Exclude<UserInputStatus, "pending">,
  via: UserInputVia,
  result: UserInputResult,
): UserInputRecord | null {
  const rec = state.records.get(id);
  if (!rec || rec.status !== "pending") return null;
  rec.status = status;
  rec.resolvedAt = state.now();
  rec.resolvedVia = via;
  rec.result = result;
  const t = state.timers.get(id);
  if (t) clearTimeout(t);
  state.timers.delete(id);
  save();
  // The audit line names WHAT was stored where, never the value.
  audit({
    event: "resolved",
    id,
    kind: rec.kind,
    status,
    via,
    ...(rec.kind === "secret"
      ? { profileId: result.profileId, ref: result.ref, envVar: result.envVar }
      : { answered: result.answer !== undefined }),
  });
  const waiters = state.waiters.get(id);
  state.waiters.delete(id);
  for (const w of waiters ?? []) w(rec);
  emit({ type: "resolved", record: rec });
  return rec;
}

// ── Core API ───────────────────────────────────────────────────────────────

export function createUserInputRequest(input: CreateUserInputInput): UserInputRecord {
  ensureLoaded();
  const title = sanitizeUserInputText(input.title, TITLE_MAX);
  if (!title) throw new Error("title is required");
  const now = state.now();
  const timeoutMs = Math.min(
    USER_INPUT_MAX_TIMEOUT_MS,
    Math.max(USER_INPUT_MIN_TIMEOUT_MS, input.timeoutMs ?? USER_INPUT_DEFAULT_TIMEOUT_MS),
  );
  const rec: UserInputRecord = {
    id: newId(),
    kind: input.kind === "secret" ? "secret" : "question",
    title,
    prompt: sanitizeUserInputText(input.prompt, PROMPT_MAX),
    requester: {
      agentId: input.requester?.agentId ?? null,
      sessionKey: input.requester?.sessionKey ?? null,
      label: sanitizeUserInputText(input.requester?.label ?? "", 120) || null,
      channel: input.requester?.channel ?? null,
    },
    status: "pending",
    createdAt: now,
    expiresAt: now + timeoutMs,
  };
  if (rec.kind === "question") rec.question = cleanQuestion(input.question);
  else rec.secret = cleanSecret(input.secret);
  state.records.set(rec.id, rec);
  armExpiry(rec);
  save();
  audit({ event: "requested", id: rec.id, kind: rec.kind, agentId: rec.requester.agentId });
  emit({ type: "requested", record: rec });
  return rec;
}

export function getUserInputRequest(id: string): UserInputRecord | null {
  ensureLoaded();
  return state.records.get(id) ?? null;
}

export function listUserInputRequests(filter?: {
  status?: UserInputStatus | "all";
  sessionKey?: string;
  limit?: number;
}): UserInputRecord[] {
  ensureLoaded();
  const status = filter?.status ?? "pending";
  return [...state.records.values()]
    .filter((r) => status === "all" || r.status === status)
    .filter((r) => !filter?.sessionKey || r.requester.sessionKey === filter.sessionKey)
    .sort((a, b) => a.createdAt - b.createdAt)
    .slice(0, Math.max(1, Math.min(500, filter?.limit ?? 100)));
}

/** Validate an answer against the question; returns the normalised answer or throws. */
export function normalizeAnswer(q: QuestionSpec, raw: unknown): string | string[] {
  const values = (q.options ?? []).map((o) => o.value);
  if (q.type === "multi") {
    const list = (Array.isArray(raw) ? raw : typeof raw === "string" && raw ? [raw] : [])
      .map((v) => (typeof v === "string" ? v.trim() : ""))
      .filter(Boolean);
    if (!q.allowOther && list.some((v) => !values.includes(v)))
      throw new Error("answer is not one of the options");
    return [...new Set(list)].slice(0, OPTION_MAX).map((v) => clip(v, 500));
  }
  const v =
    typeof raw === "string" ? raw.trim() : Array.isArray(raw) ? String(raw[0] ?? "").trim() : "";
  if (!v) throw new Error("answer is empty");
  if (q.type === "confirm") {
    const yes = /^(y|yes|true|ok|sure|1)$/i.test(v);
    const no = /^(n|no|false|0)$/i.test(v);
    if (!yes && !no) throw new Error('answer "yes" or "no"');
    return yes ? "yes" : "no";
  }
  if (q.type === "single" && !q.allowOther && !values.includes(v)) {
    // Let a typed label or 1-based index pick the option (chat fallback).
    const byLabel = q.options?.find((o) => (o.label ?? "").toLowerCase() === v.toLowerCase());
    const n = /^\d+$/.test(v) ? q.options?.[Number(v) - 1] : undefined;
    const hit = byLabel ?? n;
    if (!hit) throw new Error("answer is not one of the options");
    return hit.value;
  }
  return clip(v, ANSWER_MAX);
}

export type ResolveResult = { ok: true; record: UserInputRecord } | { ok: false; error: string };

export function answerUserInputRequest(
  id: string,
  answer: unknown,
  via: UserInputVia = "ui",
): ResolveResult {
  ensureLoaded();
  const rec = state.records.get(id);
  if (!rec) return { ok: false, error: "unknown request id" };
  if (rec.status !== "pending") return { ok: false, error: `request is already ${rec.status}` };
  if (rec.kind !== "question" || !rec.question)
    return { ok: false, error: "not a question request" };
  let normalized: string | string[];
  try {
    normalized = normalizeAnswer(rec.question, answer);
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
  const done = finish(id, "answered", via, { answer: normalized });
  return done ? { ok: true, record: done } : { ok: false, error: "request is no longer pending" };
}

/**
 * Mark a secret request stored. Only the secret sink calls this, AFTER the
 * value is safely in its store; `result` carries references, never the value.
 */
export function markSecretStored(
  id: string,
  result: Pick<UserInputResult, "profileId" | "ref" | "envVar" | "validated">,
  via: UserInputVia = "ui",
): ResolveResult {
  const rec = state.records.get(id);
  if (!rec || rec.kind !== "secret") return { ok: false, error: "not a secret request" };
  const done = finish(id, "stored", via, {
    ...(result.profileId ? { profileId: result.profileId } : {}),
    ...(result.ref ? { ref: result.ref } : {}),
    ...(result.envVar ? { envVar: result.envVar } : {}),
    ...(result.validated ? { validated: true } : {}),
  });
  return done ? { ok: true, record: done } : { ok: false, error: "request is no longer pending" };
}

export function cancelUserInputRequest(
  id: string,
  reason: string | undefined,
  via: UserInputVia,
): ResolveResult {
  ensureLoaded();
  const rec = state.records.get(id);
  if (!rec) return { ok: false, error: "unknown request id" };
  const done = finish(id, "cancelled", via, {
    reason:
      sanitizeUserInputText(reason ?? "", 500) ||
      (via === "ui" ? "declined by the user" : "cancelled"),
  });
  return done
    ? { ok: true, record: done }
    : { ok: false, error: `request is already ${rec.status}` };
}

/** Resolve with the record once it leaves "pending", or with the pending record after `waitMs`. */
export function waitForUserInput(id: string, waitMs: number): Promise<UserInputRecord | null> {
  ensureLoaded();
  const rec = state.records.get(id);
  if (!rec) return Promise.resolve(null);
  if (rec.status !== "pending") return Promise.resolve(rec);
  return new Promise((resolve) => {
    const set = state.waiters.get(id) ?? new Set();
    const done = (r: UserInputRecord) => {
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

// ── Test hooks ─────────────────────────────────────────────────────────────

export function _resetUserInputRegistry(opts?: {
  dir?: string | null;
  persist?: boolean;
  now?: () => number;
}): void {
  for (const t of state.timers.values()) clearTimeout(t);
  state.timers.clear();
  state.records.clear();
  state.waiters.clear();
  state.listeners.clear();
  state.dir = opts?.dir ?? null;
  state.persist = opts?.persist ?? Boolean(opts?.dir);
  state.now = opts?.now ?? (() => Date.now());
  state.loaded = !state.persist;
}
