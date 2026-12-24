/**
 * Setup offers: inline "Let InfiniBot use X — Connect / Add" cards in the chat.
 *
 * Any brain (native API model, sub-agent, CLI brain such as claude-cli /
 * codex-cli / grok-cli / opencode / gemini over the infinibot MCP server, or
 * an external MCP client) calls `offer_setup` / `browser_connect`
 * (src/agents/tools/setup-offer-tools.ts). The gateway stores a record here
 * and broadcasts it; the control UI chat draws it as a card in the thread
 * (ui/src/ui/setup-offers/). One click does the setup (turn a plugin or skill
 * on, open the browser-extension setup, open a sign-in page in the person's
 * own Chrome, store a key via the request_secret modal) and the outcome comes
 * back to the agent that asked:
 *
 *   kind "connection"  an app/service connector (Gmail, GitHub, Notion, …)
 *   kind "plugin"      an InfiniBot plugin (turn on / install / buy)
 *   kind "skill"       an agent skill (turn on / set up)
 *   kind "browser"     control of the person's own Chrome (extension + pairing)
 *   kind "signin"      "you sign in yourself": InfiniBot opens the site's
 *                      sign-in page in their Chrome; they type it (2FA,
 *                      passkeys) and hand it back. No password ever passes
 *                      through the chat or this record.
 *
 * Same lifecycle as agent → user input (src/user-input/registry.ts): records
 * are tied to the asking session, expire, persist to
 * <stateDir>/setup-offers/offers.json and reload on every UI (re)connect via
 * `setup_offer.list`. Waiters are in-process; after a restart the agent
 * re-polls with `wait_setup_offer`.
 */

import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { resolveStateDir } from "../config/paths.js";
import { redactSensitiveText } from "../logging/redact.js";

export type SetupOfferKind = "connection" | "plugin" | "skill" | "browser" | "signin";
export type SetupOfferStatus = "pending" | "done" | "declined" | "expired";
export type SetupOfferVia = "ui" | "agent" | "system";
/** What one click on the card does. */
export type SetupOfferAction =
  /** Open the full setup modal / page for a connector (OAuth, account form). */
  | "connect"
  /** Store a token/key through the request_secret modal. */
  | "secret"
  /** Turn an installed plugin / skill on. */
  | "enable"
  /** Not on this machine: install from the Plugins / Skills page. */
  | "install"
  /** Paid or plan-gated: buy / upgrade on the Plugins page (never automatic). */
  | "buy"
  /** Browser extension install + automatic pairing. */
  | "browser"
  /** Open a sign-in page in the person's Chrome. */
  | "signin";

export type SetupOfferOutcome =
  | "connected"
  | "enabled"
  | "installed"
  | "signed_in"
  | "stored"
  | "declined"
  | "expired";

export interface SetupOfferTarget {
  /** Plugin id / skill key / connection id / "chrome" / site host. */
  id: string;
  name: string;
  /** One line: what it lets the assistant do. */
  description?: string;
  /** Icon key the UI maps to a logo (gmail, github, chrome, youtube, plugin, skill…). */
  icon?: string;
  action: SetupOfferAction;
  /** Control-UI route with the full setup for this target ("/emails?add=gmail"). */
  route?: string;
  /** signin: the https page to open in the person's Chrome. */
  url?: string;
  /** secret: what to store (named secret + optional env var for tools). */
  secret?: { name: string; envVar?: string; hint?: string; helpUrl?: string };
  /** Short badge ("Free", "Paid", "Pro"). */
  badge?: string;
  /** Small print under the button ("Turning it on restarts InfiniBot for a few seconds."). */
  note?: string;
}

export interface SetupOfferRequester {
  agentId: string | null;
  sessionKey: string | null;
  label: string | null;
  channel: string | null;
}

export interface SetupOfferRecord {
  id: string;
  kind: SetupOfferKind;
  /** Card headline: "Let InfiniBot use Gmail". */
  title: string;
  /** Why the agent suggests it (shown under the headline). */
  reason: string;
  /** Name the assistant goes by in this chat (for "Let <name> use …"). */
  assistantName: string;
  target: SetupOfferTarget;
  requester: SetupOfferRequester;
  status: SetupOfferStatus;
  createdAt: number;
  expiresAt: number;
  /** signin: the page was opened in the person's Chrome (or why it wasn't). */
  opened?: { ok: boolean; at: number; error?: string };
  /** secret: the user_input request that stores the key. */
  secretRequestId?: string;
  resolvedAt?: number;
  resolvedVia?: SetupOfferVia;
  result?: { outcome: SetupOfferOutcome; detail?: string; ref?: string; envVar?: string };
  /**
   * The person picked it up again after it was declined or expired ("Connect" /
   * "Set up" on a finished card). The agent's original wait already returned,
   * so a later completion is announced to its session instead.
   */
  reopenedAt?: number;
  /** How it ended before the reopen (shown nowhere; kept for the audit trail). */
  previous?: { status: SetupOfferStatus; at: number; detail?: string };
}

export type SetupOfferEvent =
  | { type: "requested"; record: SetupOfferRecord }
  | { type: "updated"; record: SetupOfferRecord }
  | { type: "resolved"; record: SetupOfferRecord };
export type SetupOfferListener = (event: SetupOfferEvent) => void;

export interface CreateSetupOfferInput {
  kind: SetupOfferKind;
  title?: string;
  reason?: string;
  assistantName?: string;
  target: SetupOfferTarget;
  requester?: Partial<SetupOfferRequester>;
  timeoutMs?: number;
}

export const SETUP_OFFER_DEFAULT_TIMEOUT_MS = 30 * 60_000;
export const SETUP_OFFER_MAX_TIMEOUT_MS = 24 * 60 * 60_000;
const MIN_TIMEOUT_MS = 10_000;
const KEEP_MS = 3 * 24 * 60 * 60_000;
const KEEP_MAX = 300;
const KINDS: ReadonlySet<string> = new Set(["connection", "plugin", "skill", "browser", "signin"]);
const ACTIONS: ReadonlySet<string> = new Set([
  "connect",
  "secret",
  "enable",
  "install",
  "buy",
  "browser",
  "signin",
]);

interface State {
  records: Map<string, SetupOfferRecord>;
  timers: Map<string, ReturnType<typeof setTimeout>>;
  waiters: Map<string, Set<(r: SetupOfferRecord) => void>>;
  listeners: Set<SetupOfferListener>;
  loaded: boolean;
  dir: string | null;
  persist: boolean;
  now: () => number;
}

const state: State = {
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
  return state.dir ?? path.join(resolveStateDir(), "setup-offers");
}

/** Redact anything secret-shaped and clip. */
export function cleanOfferText(raw: unknown, max: number): string {
  if (typeof raw !== "string" || !raw.trim()) return "";
  const pre = raw.length > max * 4 ? raw.slice(0, max * 4) : raw;
  const out = redactSensitiveText(pre, { mode: "tools", full: true }).replace(/\s+/g, " ").trim();
  return out.length <= max ? out : `${out.slice(0, max - 1)}…`;
}

/** Only plain https pages (no credentials in the URL, no javascript:/data:). */
export function cleanHttpsUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const v = raw.trim();
  if (v.length > 800) return undefined;
  try {
    const u = new URL(v);
    if (u.protocol !== "https:" || u.username || u.password || !u.hostname.includes(".")) {
      return undefined;
    }
    return u.toString();
  } catch {
    return undefined;
  }
}

function cleanRoute(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const v = raw.trim();
  return /^\/[a-z0-9/_?=&.%-]{0,200}$/i.test(v) && !v.startsWith("//") ? v : undefined;
}

function cleanTarget(kind: SetupOfferKind, t: SetupOfferTarget): SetupOfferTarget {
  const id = cleanOfferText(t?.id, 120);
  const name = cleanOfferText(t?.name, 80) || id;
  if (!id || !name) throw new Error("target id and name are required");
  const action = ACTIONS.has(String(t?.action))
    ? t.action
    : kind === "browser"
      ? "browser"
      : kind === "signin"
        ? "signin"
        : "connect";
  const out: SetupOfferTarget = { id, name, action };
  const description = cleanOfferText(t.description, 240);
  if (description) out.description = description;
  const icon = typeof t.icon === "string" && /^[a-z0-9-]{1,32}$/.test(t.icon) ? t.icon : undefined;
  if (icon) out.icon = icon;
  const route = cleanRoute(t.route);
  if (route) out.route = route;
  const url = cleanHttpsUrl(t.url);
  if (url) out.url = url;
  if (kind === "signin" && !out.url) throw new Error("a sign-in offer needs an https url");
  if (
    t.secret &&
    typeof t.secret.name === "string" &&
    /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(t.secret.name)
  ) {
    out.secret = { name: t.secret.name.toLowerCase() };
    if (t.secret.envVar && /^[A-Z][A-Z0-9_]{1,63}$/.test(t.secret.envVar)) {
      out.secret.envVar = t.secret.envVar;
    }
    const hint = cleanOfferText(t.secret.hint, 200);
    if (hint) out.secret.hint = hint;
    const helpUrl = cleanHttpsUrl(t.secret.helpUrl);
    if (helpUrl) out.secret.helpUrl = helpUrl;
  }
  if (out.action === "secret" && !out.secret)
    throw new Error("a key connection needs a secret name");
  const badge = cleanOfferText(t.badge, 24);
  if (badge) out.badge = badge;
  const note = cleanOfferText(t.note, 200);
  if (note) out.note = note;
  return out;
}

function newId(): string {
  return `so_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`;
}

// ── Persistence ────────────────────────────────────────────────────────────

function prune(): void {
  const cutoff = state.now() - KEEP_MS;
  const resolved = [...state.records.values()]
    .filter((r) => r.status !== "pending")
    .sort((a, b) => (b.resolvedAt ?? b.createdAt) - (a.resolvedAt ?? a.createdAt));
  resolved.forEach((r, i) => {
    if (i >= KEEP_MAX || (r.resolvedAt ?? r.createdAt) < cutoff) state.records.delete(r.id);
  });
}

function save(): void {
  if (!state.persist) return;
  try {
    prune();
    const dir = storeDir();
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, "offers.json");
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(
      tmp,
      JSON.stringify({ version: 1, records: [...state.records.values()] }, null, 2),
      { mode: 0o600 },
    );
    fs.renameSync(tmp, file);
  } catch {
    /* best-effort */
  }
}

export function loadSetupOfferRegistry(): void {
  if (state.loaded) return;
  state.loaded = true;
  if (!state.persist) return;
  let raw: { records?: SetupOfferRecord[] } | null = null;
  try {
    raw = JSON.parse(fs.readFileSync(path.join(storeDir(), "offers.json"), "utf8"));
  } catch {
    return;
  }
  const expired: string[] = [];
  for (const rec of raw?.records ?? []) {
    if (!rec || typeof rec.id !== "string" || !KINDS.has(rec.kind)) continue;
    state.records.set(rec.id, rec);
    if (rec.status !== "pending") continue;
    if (rec.expiresAt <= state.now()) expired.push(rec.id);
    else armExpiry(rec);
  }
  for (const id of expired) finish(id, "expired", "system", { outcome: "expired" });
}

function ensureLoaded(): void {
  if (!state.loaded) loadSetupOfferRegistry();
}

// ── Events ─────────────────────────────────────────────────────────────────

export function onSetupOfferEvent(listener: SetupOfferListener): () => void {
  state.listeners.add(listener);
  return () => state.listeners.delete(listener);
}

function emit(event: SetupOfferEvent): void {
  for (const l of state.listeners) {
    try {
      l(event);
    } catch {
      /* a broken surface must never break the registry */
    }
  }
}

function armExpiry(rec: SetupOfferRecord): void {
  const existing = state.timers.get(rec.id);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(
    () => {
      state.timers.delete(rec.id);
      finish(rec.id, "expired", "system", { outcome: "expired" });
    },
    Math.max(0, rec.expiresAt - state.now()),
  );
  (timer as { unref?: () => void }).unref?.();
  state.timers.set(rec.id, timer);
}

function finish(
  id: string,
  status: Exclude<SetupOfferStatus, "pending">,
  via: SetupOfferVia,
  result: NonNullable<SetupOfferRecord["result"]>,
): SetupOfferRecord | null {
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
  const waiters = state.waiters.get(id);
  state.waiters.delete(id);
  for (const w of waiters ?? []) w(rec);
  emit({ type: "resolved", record: rec });
  return rec;
}

// ── Core API ───────────────────────────────────────────────────────────────

export function defaultOfferTitle(
  kind: SetupOfferKind,
  target: Pick<SetupOfferTarget, "name">,
  assistantName: string,
): string {
  if (kind === "browser") return `Let ${assistantName} use your Chrome`;
  if (kind === "signin") return `Sign in to ${target.name}`;
  return `Let ${assistantName} use ${target.name}`;
}

export function createSetupOffer(input: CreateSetupOfferInput): SetupOfferRecord {
  ensureLoaded();
  if (!KINDS.has(input.kind)) throw new Error(`unknown offer kind "${String(input.kind)}"`);
  const target = cleanTarget(input.kind, input.target);
  const assistantName = cleanOfferText(input.assistantName, 40) || "InfiniBot";
  const now = state.now();
  const timeoutMs = Math.min(
    SETUP_OFFER_MAX_TIMEOUT_MS,
    Math.max(MIN_TIMEOUT_MS, input.timeoutMs ?? SETUP_OFFER_DEFAULT_TIMEOUT_MS),
  );
  const rec: SetupOfferRecord = {
    id: newId(),
    kind: input.kind,
    title: cleanOfferText(input.title, 120) || defaultOfferTitle(input.kind, target, assistantName),
    reason: cleanOfferText(input.reason, 400),
    assistantName,
    target,
    requester: {
      agentId: input.requester?.agentId ?? null,
      sessionKey: input.requester?.sessionKey ?? null,
      label: cleanOfferText(input.requester?.label ?? "", 120) || null,
      channel: input.requester?.channel ?? null,
    },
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

/** Patch a pending record's live fields (sign-in tab opened, linked secret request). */
export function updateSetupOffer(
  id: string,
  patch: Pick<Partial<SetupOfferRecord>, "opened" | "secretRequestId">,
): SetupOfferRecord | null {
  ensureLoaded();
  const rec = state.records.get(id);
  if (!rec || rec.status !== "pending") return null;
  if (patch.opened) rec.opened = patch.opened;
  if (patch.secretRequestId) rec.secretRequestId = patch.secretRequestId;
  save();
  emit({ type: "updated", record: rec });
  return rec;
}

/** Reopens get a day: the person is actively working through the setup. */
export const SETUP_OFFER_REOPEN_TIMEOUT_MS = 24 * 60 * 60_000;

/**
 * Bring a declined / expired card back to "pending" so its setup can run again.
 * Idempotent: a pending card is returned unchanged. A finished ("done") card is
 * never reopened — the UI opens it in manage mode instead.
 */
export function reopenSetupOffer(id: string, opts: { timeoutMs?: number } = {}): SetupOfferResolve {
  ensureLoaded();
  const rec = state.records.get(id);
  if (!rec) return { ok: false, error: "unknown offer id" };
  if (rec.status === "pending") return { ok: true, record: rec };
  if (rec.status === "done") return { ok: false, error: "offer is already done" };
  const now = state.now();
  rec.previous = {
    status: rec.status,
    at: rec.resolvedAt ?? now,
    ...(rec.result?.detail ? { detail: rec.result.detail } : {}),
  };
  rec.status = "pending";
  rec.reopenedAt = now;
  rec.expiresAt =
    now +
    Math.min(
      SETUP_OFFER_MAX_TIMEOUT_MS,
      Math.max(MIN_TIMEOUT_MS, opts.timeoutMs ?? SETUP_OFFER_REOPEN_TIMEOUT_MS),
    );
  delete rec.resolvedAt;
  delete rec.resolvedVia;
  delete rec.result;
  delete rec.opened;
  armExpiry(rec);
  save();
  emit({ type: "updated", record: rec });
  return { ok: true, record: rec };
}

export function getSetupOffer(id: string): SetupOfferRecord | null {
  ensureLoaded();
  return state.records.get(id) ?? null;
}

export function findSetupOfferBySecretRequest(requestId: string): SetupOfferRecord | null {
  ensureLoaded();
  for (const r of state.records.values()) if (r.secretRequestId === requestId) return r;
  return null;
}

export function listSetupOffers(filter?: {
  status?: SetupOfferStatus | "all";
  sessionKey?: string;
  limit?: number;
}): SetupOfferRecord[] {
  ensureLoaded();
  const status = filter?.status ?? "pending";
  return [...state.records.values()]
    .filter((r) => status === "all" || r.status === status)
    .filter((r) => !filter?.sessionKey || r.requester.sessionKey === filter.sessionKey)
    .sort((a, b) => a.createdAt - b.createdAt)
    .slice(-Math.max(1, Math.min(500, filter?.limit ?? 100)));
}

export type SetupOfferResolve =
  | { ok: true; record: SetupOfferRecord }
  | { ok: false; error: string };

const DONE_OUTCOMES: ReadonlySet<string> = new Set([
  "connected",
  "enabled",
  "installed",
  "signed_in",
  "stored",
]);

/** The person finished the setup (the caller already verified it where it can). */
export function completeSetupOffer(
  id: string,
  outcome: SetupOfferOutcome,
  opts: { via?: SetupOfferVia; detail?: string; ref?: string; envVar?: string } = {},
): SetupOfferResolve {
  ensureLoaded();
  const rec = state.records.get(id);
  if (!rec) return { ok: false, error: "unknown offer id" };
  if (rec.status !== "pending") return { ok: false, error: `offer is already ${rec.status}` };
  if (!DONE_OUTCOMES.has(outcome)) return { ok: false, error: `bad outcome "${outcome}"` };
  const detail = cleanOfferText(opts.detail, 300);
  const done = finish(id, "done", opts.via ?? "ui", {
    outcome,
    ...(detail ? { detail } : {}),
    ...(opts.ref ? { ref: opts.ref } : {}),
    ...(opts.envVar ? { envVar: opts.envVar } : {}),
  });
  return done ? { ok: true, record: done } : { ok: false, error: "offer is no longer pending" };
}

export function declineSetupOffer(
  id: string,
  reason: string | undefined,
  via: SetupOfferVia,
): SetupOfferResolve {
  ensureLoaded();
  const rec = state.records.get(id);
  if (!rec) return { ok: false, error: "unknown offer id" };
  const detail =
    cleanOfferText(reason ?? "", 300) || (via === "ui" ? "not now" : "withdrawn by the agent");
  const done = finish(id, "declined", via, { outcome: "declined", detail });
  return done ? { ok: true, record: done } : { ok: false, error: `offer is already ${rec.status}` };
}

/** Resolve with the record once it leaves "pending", or with the pending record after `waitMs`. */
export function waitForSetupOffer(id: string, waitMs: number): Promise<SetupOfferRecord | null> {
  ensureLoaded();
  const rec = state.records.get(id);
  if (!rec) return Promise.resolve(null);
  if (rec.status !== "pending") return Promise.resolve(rec);
  return new Promise((resolve) => {
    const set = state.waiters.get(id) ?? new Set();
    const done = (r: SetupOfferRecord) => {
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

export function _resetSetupOfferRegistry(opts?: {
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
