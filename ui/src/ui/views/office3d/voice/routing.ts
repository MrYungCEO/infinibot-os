/**
 * Where an office voice note goes.
 *
 *  - A configured (pinned) agent → its ONE stable contact chat session
 *    `agent:<id>:contact` via chat.send, so the note and the reply show in
 *    that contact's chat history (src/shared/agent-contacts/keys.ts).
 *  - A running coder run (contractor desk with a runId) → subagents.message,
 *    i.e. an operator message the run picks up between steps.
 *  - A contractor session without a runId → chat.send to that session.
 */
import { agentContactSessionKey, normalizeContactAgentId } from "../../../../../../src/shared/agent-contacts/keys.js";
import { extractText } from "../../../chat/message-extract";

export interface RoutableAgent {
  id: string;
  name: string;
  sessionKey: string;
  contractor?: boolean;
  run?: { runId?: string; sessionKey?: string; agentId?: string } | undefined;
}

export type VoiceRoute =
  | { kind: "contact"; sessionKey: string; agentId: string }
  | { kind: "run"; runId: string; sessionKey: string }
  | { kind: "session"; sessionKey: string }
  | { kind: "none"; reason: string };

export function routeFor(a: RoutableAgent): VoiceRoute {
  if (a.contractor) {
    if (a.run?.runId) return { kind: "run", runId: a.run.runId, sessionKey: a.run.sessionKey ?? a.sessionKey };
    if (a.sessionKey) return { kind: "session", sessionKey: a.sessionKey };
    return { kind: "none", reason: "This desk has no session to message" };
  }
  const id = normalizeContactAgentId(a.id);
  if (id) return { kind: "contact", sessionKey: agentContactSessionKey(id), agentId: id };
  if (a.sessionKey) return { kind: "session", sessionKey: a.sessionKey };
  return { kind: "none", reason: "Unknown agent" };
}

export const VOICE_NOTE_PREFIX = "[Voice note · Office]";
export const OPERATOR_VOICE_PREFIX = "[Operator voice note · Office]";

export function voiceNoteText(route: VoiceRoute, transcript: string): string {
  const t = transcript.trim();
  return route.kind === "run" ? `${OPERATOR_VOICE_PREFIX} ${t}` : `${VOICE_NOTE_PREFIX} ${t}`;
}

type Req = (method: string, params?: unknown) => Promise<unknown>;

/** A request on a socket that dropped can hang forever: give every call a deadline. */
export function withTimeout<T>(p: Promise<T>, ms: number, what = "request"): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${what} timed out`)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

export interface DeliverResult {
  ok: boolean;
  error?: string;
  /** The exact text sent (to find it in history). */
  sent?: string;
  /** Messages already in the session before we sent (to find the reply). */
  idempotencyKey?: string;
  /** Earlier identical notes in the session (see priorNoteKeys) — waitForReply skips them. */
  exclude?: string[];
}

export async function deliverVoiceNote(req: Req, route: VoiceRoute, transcript: string): Promise<DeliverResult> {
  if (route.kind === "none") return { ok: false, error: route.reason };
  const sent = voiceNoteText(route, transcript);
  try {
    if (route.kind === "run") {
      const res = (await withTimeout(req("subagents.message", { runId: route.runId, message: sent }), 20_000, "Delivery")) as { ok?: boolean; error?: string } | undefined;
      if (res && res.ok === false) return { ok: false, error: res.error || "Run did not accept the message" };
      return { ok: true, sent };
    }
    // Baseline: the same words may already be in this chat from an earlier note.
    let exclude: string[] = [];
    try {
      const h = (await withTimeout(req("chat.history", { sessionKey: route.sessionKey, limit: 30 }), 5000, "History")) as { messages?: HistMsg[] } | null;
      exclude = priorNoteKeys(h?.messages ?? [], sent);
    } catch {
      /* no baseline: fall back to the latest matching note */
    }
    const idempotencyKey = `office-voice-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    const res = (await withTimeout(req("chat.send", { sessionKey: route.sessionKey, message: sent, idempotencyKey }), 20_000, "Delivery")) as { ok?: boolean; error?: string } | undefined;
    if (res && res.ok === false) return { ok: false, error: res.error || "Message not delivered" };
    return { ok: true, sent, idempotencyKey, exclude };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

interface HistMsg {
  role?: string;
  [k: string]: unknown;
}

/**
 * The assistant's reply to `sent` in a history page: every assistant text after
 * the LAST user message carrying `sent`, joined. "" while it hasn't answered.
 */
function carries(m: HistMsg, sent: string): boolean {
  if (m.role !== "user") return false;
  const needle = sent.trim().slice(0, 160);
  const t = (extractText(m) ?? "").trim();
  return !!t && (t.includes(needle) || needle.includes(t.slice(0, 160)));
}

/** Stable identity of a history message (gateway messages carry a timestamp). */
export function messageKey(m: HistMsg, i: number): string {
  const ts = m.timestamp ?? m.ts ?? m.id;
  return ts != null ? `t:${String(ts)}` : `i:${i}`;
}

/** Keys of the user messages that already carry `sent` (the same words said earlier) — never a reply target. */
export function priorNoteKeys(messages: readonly HistMsg[], sent: string): string[] {
  return messages.map((m, i) => (carries(m, sent) ? messageKey(m, i) : null)).filter((k): k is string => !!k && k.startsWith("t:"));
}

export function replyAfter(messages: readonly HistMsg[], sent: string, exclude: readonly string[] = []): string {
  let at = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (!carries(m, sent)) continue;
    // Same words said before this note: that old exchange's reply is not the answer to this one.
    if (exclude.includes(messageKey(m, i))) break;
    at = i;
    break;
  }
  if (at < 0) return "";
  const parts: string[] = [];
  for (let i = at + 1; i < messages.length; i++) {
    const m = messages[i]!;
    if (m.role === "user") break;
    if (m.role !== "assistant") continue;
    const t = (extractText(m) ?? "").trim();
    if (t) parts.push(t);
  }
  return parts.join("\n\n").trim();
}

/** Text to speak: strip markdown noise, cap the length (a spoken reply, not an essay). */
export function speakableText(text: string, max = 600): string {
  let t = text
    .replace(/```[\s\S]*?```/g, " (code omitted) ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_~>|]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (t.length > max) {
    const cut = t.slice(0, max);
    const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("? "), cut.lastIndexOf("! "));
    t = end > max * 0.5 ? cut.slice(0, end + 1) : `${cut}…`;
  }
  return t;
}

/**
 * Poll chat.history until the reply to `sent` is there and stable (two equal
 * polls), or `timeoutMs`. Reconnect-safe: a failed poll just tries again.
 */
export async function waitForReply(
  req: Req,
  sessionKey: string,
  sent: string,
  opts: { timeoutMs?: number; everyMs?: number; pollTimeoutMs?: number; exclude?: readonly string[]; signal?: AbortSignal; sleep?: (ms: number) => Promise<void> } = {},
): Promise<string> {
  const timeout = opts.timeoutMs ?? 180_000;
  const every = opts.everyMs ?? 1200;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const start = Date.now();
  let last = "";
  let stable = 0;
  while (Date.now() - start < timeout) {
    if (opts.signal?.aborted) return "";
    await sleep(every);
    try {
      const res = (await withTimeout(req("chat.history", { sessionKey, limit: 30 }), opts.pollTimeoutMs ?? 6000, "History poll")) as { messages?: HistMsg[] } | null;
      const reply = replyAfter(res?.messages ?? [], sent, opts.exclude);
      if (reply && reply === last) {
        if (++stable >= 1) return reply;
      } else stable = 0;
      last = reply;
    } catch {
      /* gateway reconnecting — keep polling */
    }
  }
  return last;
}
