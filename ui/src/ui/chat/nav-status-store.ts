/**
 * Live status for chat NAV rows (webchat sessions list, agent contacts, group
 * rows) — typing / working / waiting on you / error / unread.
 *
 * Built ON the per-session live turn store (live-turns.ts): the running turn,
 * its streamed text and its tool calls come from there. This module only adds
 * what that store doesn't keep:
 *   - the last turn's outcome (error until the next turn / the chat is opened),
 *   - unread replies per chat (persisted, so a reload keeps them),
 *   - pending exec approvals per chat (ask_user / secrets come from the
 *     user-input store),
 *   - group member turns from `groupchat` turn.start / turn.end (members run
 *     in their own `gcmember-<id>` sessions; their streamed text arrives as
 *     ordinary chat/agent events on those keys, so live-turns tracks it).
 *
 * No timers: everything changes on a gateway event, and listeners are
 * coalesced to one notification per microtask.
 */
import { GROUP_CHAT_EVENT, type GroupChatEvent } from "../../../../src/shared/group-chat/types.js";
import {
  agentOfKey,
  deriveNavStatus,
  groupIdOf,
  type NavStatus,
  type NavTurn,
} from "../../../../src/shared/chat/nav-status.js";
import { getUserInputState, pendingForSession, sameChatSession, USER_INPUT_EVENT } from "../user-input/store";
import {
  clearLiveTurn,
  erroredTailMessage,
  getLiveTurn,
  seedLiveTurn,
  subscribeLiveTurns,
  workingSessionKeys,
  type LiveTurn,
} from "./live-turns";

export type { NavStatus } from "../../../../src/shared/chat/nav-status.js";

const UNREAD_STORAGE_KEY = "infinibot.chatNav.unread";
const MAX_TRACKED = 200;

const errors = new Map<string, number>();
const unread = new Map<string, number>();
const approvals = new Map<string, string>(); // approval id → session key
const seenFinals = new Set<string>();
let activeKey: string | null = null;
const listeners = new Set<() => void>();
let queued = false;
let loaded = false;
let unsubLive: (() => void) | null = null;
type HistoryClient = { request<T = unknown>(method: string, params?: unknown): Promise<T> };
let historyClient: HistoryClient | null = null;

/**
 * A provider failure ends as a normal `final` with no message; the error is
 * only in the transcript (an assistant row with errorMessage). Surfaces that
 * own a gateway client attach it so an off-screen chat can be checked.
 */
export function attachNavClient(client: HistoryClient | null | undefined): void {
  historyClient = client ?? null;
}

async function probeErroredFinal(key: string): Promise<void> {
  const c = historyClient;
  if (!c) return;
  try {
    const res = await c.request<{ messages?: unknown[] }>("chat.history", { sessionKey: key, limit: 4 });
    if (activeKey && sameChatSession(activeKey, key)) return;
    if (getLiveTurn(key)) return; // a new turn already started
    if (erroredTailMessage(Array.isArray(res?.messages) ? res.messages : [])) {
      errors.set(key, Date.now());
      cap(errors);
      notify();
    }
  } catch {
    /* best-effort */
  }
}

function notify(): void {
  if (queued) return;
  queued = true;
  queueMicrotask(() => {
    queued = false;
    for (const fn of listeners) {
      try {
        fn();
      } catch {
        /* a listener must never break the store */
      }
    }
  });
}

function loadUnread(): void {
  if (loaded) return;
  loaded = true;
  try {
    const raw = globalThis.localStorage?.getItem(UNREAD_STORAGE_KEY);
    const obj = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    for (const [k, v] of Object.entries(obj)) if (typeof v === "number" && v > 0) unread.set(k, v);
  } catch {
    /* private mode */
  }
}

function saveUnread(): void {
  try {
    globalThis.localStorage?.setItem(UNREAD_STORAGE_KEY, JSON.stringify(Object.fromEntries(unread)));
  } catch {
    /* quota / private mode */
  }
}

function cap<K, V>(m: Map<K, V> | Set<K>): void {
  while (m.size > MAX_TRACKED) {
    const first = m.keys().next().value as K;
    m.delete(first);
  }
}

function findKey(map: Map<string, unknown>, key: string): string | undefined {
  if (map.has(key)) return key;
  for (const k of map.keys()) if (sameChatSession(k, key)) return k;
  return undefined;
}

/** Re-render hook for nav rows. Also fires on live-turn and user-input changes. */
export function subscribeNavStatus(fn: () => void): () => void {
  loadUnread();
  listeners.add(fn);
  if (!unsubLive) unsubLive = subscribeLiveTurns(notify);
  if (listeners.size === 1) globalThis.addEventListener?.(USER_INPUT_EVENT, notify);
  return () => {
    listeners.delete(fn);
    if (!listeners.size) {
      unsubLive?.();
      unsubLive = null;
      globalThis.removeEventListener?.(USER_INPUT_EVENT, notify);
    }
  };
}

/** The chat on screen: its unread + error clear, and new replies there don't count as unread. */
export function setNavActiveSession(key: string | null): void {
  activeKey = key;
  if (!key) return;
  loadUnread();
  let changed = false;
  const u = findKey(unread, key);
  if (u) {
    unread.delete(u);
    saveUnread();
    changed = true;
  }
  const e = findKey(errors, key);
  if (e) {
    errors.delete(e);
    changed = true;
  }
  if (changed) notify();
}

function isFinalError(p: { state?: string; message?: unknown }): boolean {
  if (p.state === "error") return true;
  if (p.state !== "final") return false;
  const m = p.message as { errorMessage?: unknown; stopReason?: unknown } | undefined;
  return Boolean((typeof m?.errorMessage === "string" && m.errorMessage.trim()) || m?.stopReason === "error");
}

function isChatRowKey(key: string): boolean {
  return /^agent:[^:]+:(webchat-|groupchat-|quick-chat|cmo-chat|contact|secure-)/.test(key);
}

function isUserMessage(message: unknown): boolean {
  const m = message as { role?: unknown; groupChat?: { kind?: unknown } } | undefined;
  return m?.role === "user" || m?.groupChat?.kind === "user" || m?.groupChat?.kind === "status";
}

/** Feed every gateway event (idempotent: app-gateway and webchat may both call it). */
export function ingestNavEvent(event: string, payload: unknown): void {
  if (event === "chat") {
    const p = payload as { sessionKey?: string; runId?: string; state?: string; message?: unknown } | undefined;
    if (!p?.sessionKey) return;
    const key = p.sessionKey;
    if (p.state === "delta") {
      const e = findKey(errors, key);
      if (e) {
        errors.delete(e);
        notify();
      }
      return;
    }
    if (p.state !== "final" && p.state !== "error" && p.state !== "aborted") return;
    const id = `${key}|${p.runId ?? ""}|${p.state}`;
    if (seenFinals.has(id)) return;
    seenFinals.add(id);
    cap(seenFinals);
    if (/:gcmember-/.test(key)) return; // hidden member sessions are never nav rows
    const onScreen = activeKey !== null && sameChatSession(activeKey, key);
    if (isFinalError(p)) {
      if (!onScreen) errors.set(key, Date.now());
      cap(errors);
    } else if (p.state === "final" && !onScreen && !p.message && isChatRowKey(key)) {
      void probeErroredFinal(key);
    } else if (p.state === "final" && !onScreen && p.message && !isUserMessage(p.message)) {
      loadUnread();
      const k = findKey(unread, key) ?? key;
      unread.set(k, (unread.get(k) ?? 0) + 1);
      cap(unread);
      saveUnread();
    }
    notify();
    return;
  }
  if (event === "exec.approval.requested") {
    const p = payload as { id?: string; request?: { sessionKey?: string }; sessionKey?: string } | undefined;
    const key = p?.request?.sessionKey ?? p?.sessionKey;
    if (p?.id && key) {
      approvals.set(p.id, key);
      cap(approvals);
      notify();
    }
    return;
  }
  if (event === "exec.approval.resolved") {
    const id = (payload as { id?: string } | undefined)?.id;
    if (id && approvals.delete(id)) notify();
    return;
  }
  if (event === GROUP_CHAT_EVENT) {
    const e = payload as GroupChatEvent | undefined;
    if (!e) return;
    // Backup for the member's own chat/agent events: a turn that started shows
    // as working even before its first token; the end clears it at once.
    if (e.type === "turn.start" && e.memberKey) {
      if (!getLiveTurn(e.memberKey)) seedLiveTurn(e.memberKey, { runId: e.runId, startedAt: Date.now() });
    } else if (e.type === "turn.end") {
      for (const k of workingSessionKeys()) {
        if (groupIdOf(k) === groupIdOf(e.groupKey) && agentOfKey(k) === e.agentId && /:gcmember-/.test(k)) clearLiveTurn(k);
      }
      if (!e.ok && !(activeKey && sameChatSession(activeKey, e.groupKey))) {
        errors.set(e.groupKey, Date.now());
        notify();
      }
    } else if (e.type === "round.end") {
      // Every member's turn is over: no member keeps animating.
      for (const k of workingSessionKeys()) if (/:gcmember-/.test(k) && groupIdOf(k) === groupIdOf(e.groupKey)) clearLiveTurn(k);
    }
  }
}

function asNavTurn(t: LiveTurn | undefined): NavTurn | null {
  if (!t) return null;
  return { text: t.text, textAt: t.textAt, startedAt: t.startedAt, tools: t.tools, pending: t.runId.startsWith("pending:") };
}

function waitingFor(key: string): number {
  let n = pendingForSession(getUserInputState(), key).length;
  for (const k of approvals.values()) if (sameChatSession(k, key) || (groupIdOf(key) && groupIdOf(k) === groupIdOf(key))) n++;
  return n;
}

export type NavStatusOptions = {
  /** Display name for a member agent id (group rows). */
  nameOf?: (agentId: string) => string;
  /** Unread count from the server (contacts) — overrides the local count. */
  unread?: number;
  /** The open chat's own controller knows it's running (chatRunId) before the store does. */
  running?: boolean;
};

/** Live status of one nav row. */
export function navStatusFor(key: string, opts: NavStatusOptions = {}): NavStatus {
  loadUnread();
  const gid = /:groupchat-/.test(key) ? groupIdOf(key) : null;
  const members = gid
    ? workingSessionKeys()
        .filter((k) => /:gcmember-/.test(k) && groupIdOf(k) === gid)
        .map((k) => {
          const agentId = agentOfKey(k) ?? "agent";
          return { agentId, name: opts.nameOf?.(agentId) ?? agentId, turn: asNavTurn(getLiveTurn(k)) };
        })
    : [];
  let turn = asNavTurn(getLiveTurn(key));
  if (!turn && opts.running) turn = { pending: true };
  const u = findKey(unread, key);
  const e = findKey(errors, key);
  return deriveNavStatus({
    turn,
    members,
    waiting: waitingFor(key),
    error: Boolean(e),
    unread: opts.unread ?? (u ? unread.get(u)! : 0),
  });
}

/** Tests only. */
export function resetNavStatusForTest(): void {
  errors.clear();
  unread.clear();
  approvals.clear();
  seenFinals.clear();
  activeKey = null;
  listeners.clear();
  loaded = true;
  historyClient = null;
}
