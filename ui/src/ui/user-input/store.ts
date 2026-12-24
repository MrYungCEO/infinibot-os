/**
 * Agent → user input requests, client side (server: src/user-input/registry.ts).
 *
 * Pending requests are (re)loaded with `user_input.list` on every gateway hello
 * and kept in sync by the `user_input.requested` / `user_input.resolved` WS
 * events, so a reload, a reconnect or a gateway restart never loses one.
 * Changes are re-broadcast as the window event `infinibot:user-input`
 * (detail = UserInputState) for <ib-user-input-modal> and the inline chat chip.
 *
 * Secrets: the typed value is sent once with `user_input.provide_secret` and
 * then dropped. This store never holds a value; the modal keeps it only in its
 * own input element until it is sent or cancelled.
 */

export type QuestionOption = { value: string; label?: string; description?: string };
export type QuestionSpec = {
  type: "text" | "single" | "multi" | "confirm";
  options?: QuestionOption[];
  default?: string | string[];
  placeholder?: string;
  multiline?: boolean;
  allowOther?: boolean;
};
export type SecretSpec = {
  target: "provider" | "named";
  provider?: string;
  name?: string;
  envVar?: string;
  hint?: string;
  helpUrl?: string;
  validate?: boolean;
};
export type UserInputRecord = {
  id: string;
  kind: "question" | "secret";
  title: string;
  prompt: string;
  question?: QuestionSpec;
  secret?: SecretSpec;
  requester: { agentId: string | null; sessionKey: string | null; label: string | null; channel: string | null };
  status: "pending" | "answered" | "stored" | "cancelled" | "expired";
  createdAt: number;
  expiresAt: number;
  result?: { answer?: string | string[]; profileId?: string; ref?: string; envVar?: string; validated?: boolean; reason?: string };
};

export type UserInputState = {
  /** Pending requests, oldest first. */
  pending: UserInputRecord[];
  /** The request the modal shows (null = the oldest pending one). */
  focusId: string | null;
  /** The modal is hidden (user pressed "Later"); the inline chip still shows. */
  dismissed: string[];
  busy: boolean;
  error: string | null;
  /** Last "Check key" outcome for the focused secret request. */
  check: { id: string; ok: boolean; message: string } | null;
  supported: boolean | null;
};

export const USER_INPUT_EVENT = "infinibot:user-input";
const REQUESTED = "user_input.requested";
const RESOLVED = "user_input.resolved";

type RequestClient = {
  request<T = unknown>(method: string, params?: unknown): Promise<T>;
  supports?: (method: string) => boolean;
};

export function initialUserInputState(): UserInputState {
  return { pending: [], focusId: null, dismissed: [], busy: false, error: null, check: null, supported: null };
}

function isRecord(v: unknown): v is UserInputRecord {
  if (!v || typeof v !== "object") return false;
  const r = v as Partial<UserInputRecord>;
  return typeof r.id === "string" && (r.kind === "question" || r.kind === "secret") && typeof r.title === "string";
}

export function parseRecord(payload: unknown): UserInputRecord | null {
  const rec = payload && typeof payload === "object" ? (payload as { record?: unknown }).record ?? payload : null;
  return isRecord(rec) ? rec : null;
}

/** Insert / replace a pending record, or drop a resolved one. Pure. */
export function applyRecord(state: UserInputState, rec: UserInputRecord, now = Date.now()): UserInputState {
  const rest = state.pending.filter((r) => r.id !== rec.id && r.expiresAt > now);
  const pending =
    rec.status === "pending" && rec.expiresAt > now
      ? [...rest, rec].sort((a, b) => a.createdAt - b.createdAt)
      : rest;
  const gone = rec.status !== "pending";
  return {
    ...state,
    pending,
    focusId: gone && state.focusId === rec.id ? null : state.focusId,
    dismissed: gone ? state.dismissed.filter((id) => id !== rec.id) : state.dismissed,
    check: gone && state.check?.id === rec.id ? null : state.check,
    error: gone && state.focusId === rec.id ? null : state.error,
  };
}

/** The request the modal should show, or null. Pure. */
export function activeRequest(state: UserInputState): UserInputRecord | null {
  if (state.focusId) {
    const hit = state.pending.find((r) => r.id === state.focusId);
    if (hit) return hit;
  }
  return state.pending.find((r) => !state.dismissed.includes(r.id)) ?? null;
}

/**
 * Split a session key into { agentId, rest }. The UI may hold the short alias
 * ("main", "webchat-x") while the gateway records the canonical
 * "agent:<id>:<rest>" — the form a CLI brain's MCP call (and any tool that
 * resolves "main") is stamped with.
 */
function splitSessionKey(key: string): { agentId: string | null; rest: string } {
  const k = key.trim().toLowerCase();
  const m = /^agent:([^:]+):(.+)$/.exec(k);
  return m ? { agentId: m[1]!, rest: m[2]! } : { agentId: null, rest: k };
}

/** True when two session keys name the same chat (alias vs canonical form). Pure. */
export function sameChatSession(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  const x = splitSessionKey(a);
  const y = splitSessionKey(b);
  if (x.rest !== y.rest) return false;
  return !x.agentId || !y.agentId || x.agentId === y.agentId;
}

/** Pending requests asked from this chat session (the inline chip). Pure. */
export function pendingForSession(state: UserInputState, sessionKey: string | null | undefined): UserInputRecord[] {
  if (!sessionKey) return [];
  return state.pending.filter(
    (r) => sameChatSession(r.requester.sessionKey, sessionKey) || sameGroupChat(r.requester.sessionKey, sessionKey),
  );
}

/**
 * Group id of a group chat's shared key ("agent:<owner>:groupchat-<id>") or of a
 * member's private key inside it ("agent:<member>:gcmember-<id>"). Pure.
 */
function groupIdOfKey(key: string): string | null {
  const m = /^agent:[^:]+:(groupchat-|gcmember-)(.+)$/.exec(key.trim().toLowerCase());
  return m ? m[2]! : null;
}

/**
 * True when `requester` is a member turn of the group chat open as `viewKey`.
 * Members ask from their own gcmember-<id> session (API or CLI via MCP), so an
 * exact match would hide every group question from the group view. Pure.
 */
export function sameGroupChat(requester: string | null | undefined, viewKey: string | null | undefined): boolean {
  if (!requester || !viewKey) return false;
  const v = groupIdOfKey(viewKey);
  return v !== null && v === groupIdOfKey(requester);
}

/** The initial answer for a question (its default, or empty). Pure. */
export function defaultAnswer(q: QuestionSpec | undefined): string | string[] {
  if (!q) return "";
  if (q.type === "multi") return Array.isArray(q.default) ? q.default : q.default ? [q.default] : [];
  return typeof q.default === "string" ? q.default : "";
}

/** Can the modal submit this answer? Pure. */
export function answerReady(q: QuestionSpec | undefined, answer: string | string[]): boolean {
  if (!q) return false;
  if (q.type === "multi") return Array.isArray(answer) && answer.length > 0;
  return typeof answer === "string" && answer.trim().length > 0;
}

/** Where the modal tells the user the secret will be kept. Pure. */
export function storageLabel(spec: SecretSpec | undefined, agentId: string | null): string {
  if (!spec) return "";
  if (spec.target === "provider") {
    return `Saved as your ${spec.provider} API key (auth profile ${spec.provider}:default) — the same place as Setup › AI brain. Every agent can use it; none can read it back.`;
  }
  const env = spec.envVar ? ` and given to its tools as $${spec.envVar}` : "";
  return `Encrypted on this InfiniBot for agent ${agentId || "main"} (vault://agents/${agentId || "main"}/${spec.name})${env}. The agent gets the reference, never the value.`;
}

// ── Module state ───────────────────────────────────────────────────────────

let current: UserInputState = initialUserInputState();
let client: RequestClient | null = null;

function set(next: UserInputState): UserInputState {
  current = next;
  try {
    window.dispatchEvent(new CustomEvent(USER_INPUT_EVENT, { detail: current }));
  } catch {
    /* non-browser test env */
  }
  return current;
}

export function getUserInputState(): UserInputState {
  return current;
}

/** ?input=<id> deep link (from a Telegram/Discord "open the secure form" link). */
function focusFromUrl(): string | null {
  try {
    const id = new URL(window.location.href).searchParams.get("input");
    return id && /^uin_[a-z0-9_]+$/i.test(id) ? id : null;
  } catch {
    return null;
  }
}

/** Called on every gateway hello: remember the client and reload pending requests. */
export function attachUserInputClient(next: RequestClient | null): void {
  client = next;
  if (!next) return;
  if (typeof next.supports === "function" && !next.supports("user_input.list")) {
    set({ ...current, supported: false });
    return;
  }
  void loadPendingUserInput();
}

export async function loadPendingUserInput(): Promise<UserInputState> {
  if (!client) return current;
  try {
    const res = await client.request<{ requests?: unknown[] }>("user_input.list", {});
    const now = Date.now();
    const pending = (res?.requests ?? [])
      .filter(isRecord)
      .filter((r) => r.status === "pending" && r.expiresAt > now)
      .sort((a, b) => a.createdAt - b.createdAt);
    const urlFocus = focusFromUrl();
    return set({
      ...current,
      supported: true,
      pending,
      focusId: urlFocus && pending.some((r) => r.id === urlFocus) ? urlFocus : current.focusId,
    });
  } catch {
    return set({ ...current, supported: false });
  }
}

/** WS events → store. Returns true when the event was ours. */
export function handleUserInputGatewayEvent(event: string, payload: unknown): boolean {
  if (event !== REQUESTED && event !== RESOLVED) return false;
  const rec = parseRecord(payload);
  if (rec) set(applyRecord(current, rec));
  return true;
}

export function focusUserInput(id: string | null): void {
  set({ ...current, focusId: id, dismissed: id ? current.dismissed.filter((d) => d !== id) : current.dismissed });
}

/** "Later": hide the modal for this request; the inline chip keeps it reachable. */
export function dismissUserInput(id: string): void {
  set({ ...current, focusId: current.focusId === id ? null : current.focusId, dismissed: [...new Set([...current.dismissed, id])], error: null });
}

function friendly(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return msg.replace(/^Error:\s*/, "") || "Something went wrong.";
}

async function run<T>(fn: (c: RequestClient) => Promise<T>): Promise<T | null> {
  if (!client) {
    set({ ...current, error: "Not connected to InfiniBot." });
    return null;
  }
  set({ ...current, busy: true, error: null });
  try {
    const out = await fn(client);
    set({ ...current, busy: false });
    return out;
  } catch (err) {
    set({ ...current, busy: false, error: friendly(err) });
    return null;
  }
}

export async function answerUserInput(id: string, answer: string | string[]): Promise<boolean> {
  const rec = await run((c) => c.request<unknown>("user_input.answer", { id, answer }));
  const parsed = parseRecord(rec);
  if (parsed) set(applyRecord(current, parsed));
  return Boolean(parsed);
}

export async function cancelUserInput(id: string): Promise<boolean> {
  const rec = await run((c) => c.request<unknown>("user_input.cancel", { id, reason: "declined by the user" }));
  const parsed = parseRecord(rec);
  if (parsed) set(applyRecord(current, parsed));
  return Boolean(parsed);
}

/**
 * Send the secret once. The caller clears its input afterwards whatever the
 * outcome. A provider rejection keeps the request open with a message.
 */
export async function provideSecret(id: string, value: string, validate?: boolean): Promise<boolean> {
  const res = await run((c) =>
    c.request<{ ok?: boolean; rejected?: boolean; error?: string; record?: unknown }>("user_input.provide_secret", {
      id,
      value,
      ...(typeof validate === "boolean" ? { validate } : {}),
    }),
  );
  if (!res) return false;
  if (res.ok === false) {
    set({ ...current, error: res.error || "That key was rejected.", check: { id, ok: false, message: res.error || "Rejected" } });
    return false;
  }
  const parsed = parseRecord(res.record);
  if (parsed) set(applyRecord(current, parsed));
  return true;
}

/** Setup's "Check key" (quickstart.providers.validate) without storing anything. */
export async function checkProviderKey(id: string, provider: string, value: string): Promise<boolean> {
  const res = await run((c) =>
    c.request<{ ok?: boolean; error?: string; modelCount?: number }>("quickstart.providers.validate", {
      provider,
      apiKey: value,
    }),
  );
  if (!res) return false;
  const ok = res.ok === true;
  set({
    ...current,
    check: {
      id,
      ok,
      message: ok
        ? `Key works${typeof res.modelCount === "number" ? ` — ${res.modelCount} models available` : ""}.`
        : /unknown provider/i.test(res.error ?? "")
          ? "No live check for this provider — it will be saved as typed."
          : res.error || "The provider rejected this key.",
    },
  });
  return ok;
}

/** For tests. */
export function _resetUserInputStore(): void {
  current = initialUserInputState();
  client = null;
}
