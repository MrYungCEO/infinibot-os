/**
 * Who the Voice page calls: the owner's pinned agent contacts and recent chats.
 *
 * Every entry is a CHAT — its session key is the exact key that chat uses, so
 * a call from here runs on that chat and its whole transcript (caller's words,
 * spoken replies, tools) lands in it, the same as the Call button inside the
 * chat. Pinned contacts are `agent:<id>:contact` (agentContacts.*, stored on
 * the gateway); recent chats come from sessions.list.
 *
 * The pick is remembered (localStorage) and re-resolved after reloads and
 * gateway restarts. It never silently becomes another agent: a remembered
 * chat whose agent is gone is reported as missing.
 *
 * Pure, DOM-free: unit-tested in call-contacts.test.ts.
 */

export type CallContact = {
  /** The chat's session key — what the call binds to. "" = the Voice page's CLI session route. */
  key: string;
  agentId: string;
  label: string;
  /** Second line: agent name / last message. */
  sub?: string;
  kind: "contact" | "recent" | "agent" | "cli";
  pinned: boolean;
  lastAt: number | null;
  /** False when the agent was removed from the config. */
  available: boolean;
};

export type ContactRowIn = {
  agentId: string;
  sessionKey: string;
  name?: string;
  label?: string;
  available?: boolean;
  updatedAt?: number | null;
  pinnedAt?: number;
  lastMessagePreview?: string;
};

export type SessionRowIn = {
  key: string;
  label?: string;
  displayName?: string;
  derivedTitle?: string;
  updatedAt?: number | null;
  lastMessagePreview?: string;
};

export type AgentIn = { id: string; name: string };

const CONTACT_KEY = /^agent:([^:]+):contact$/;

/** `agent:<id>:…` → `<id>`. */
export function agentOfKey(key: string | null | undefined): string | null {
  const parts = (key ?? "").split(":");
  return parts[0] === "agent" && parts.length >= 3 && parts[1] ? parts[1] : null;
}

/** The agent's one persistent contact chat (src/shared/agent-contacts/keys.ts). */
export function contactKey(agentId: string): string {
  return `agent:${agentId.trim().toLowerCase()}:contact`;
}

function ts(v: number | null | undefined): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

function title(row: SessionRowIn): string {
  // displayName is often the raw key ("webchat:g-agent-main-…"): the derived title reads better.
  return (row.label || row.derivedTitle || row.displayName || "").trim();
}

/** Pinned contacts (most recently active first), then recent chats (most recent first). */
export function buildCallContacts(
  input: { contacts?: ContactRowIn[]; recent?: SessionRowIn[]; agents?: AgentIn[] },
  opts: { maxRecent?: number } = {},
): CallContact[] {
  const agentName = new Map((input.agents ?? []).map((a) => [a.id, a.name]));
  const known = (id: string) => agentName.size === 0 || agentName.has(id);
  const pinned: CallContact[] = (input.contacts ?? [])
    .filter((c) => c && typeof c.agentId === "string" && c.agentId)
    .map((c, i) => ({
      key: c.sessionKey || contactKey(c.agentId),
      agentId: c.agentId,
      label: (c.label || c.name || agentName.get(c.agentId) || c.agentId).trim(),
      sub: c.lastMessagePreview?.trim() || undefined,
      kind: "contact" as const,
      pinned: true,
      lastAt: ts(c.updatedAt) || null,
      available: c.available !== false,
      _order: i,
    }))
    .sort((a, b) => ts(b.lastAt) - ts(a.lastAt) || a._order - b._order)
    .map(({ _order, ...c }) => c);
  const seen = new Set(pinned.map((c) => c.key));
  const recent: CallContact[] = [];
  for (const r of [...(input.recent ?? [])].sort((a, b) => ts(b.updatedAt) - ts(a.updatedAt))) {
    if (!r?.key || seen.has(r.key)) continue;
    const agentId = agentOfKey(r.key);
    if (!agentId || !known(agentId)) continue;
    // Sub-agent / coder runs are not chats you call.
    if (/:subagent:|:voicecall(-owner)?:|:cron:/.test(r.key)) continue;
    seen.add(r.key);
    const contact = CONTACT_KEY.test(r.key);
    recent.push({
      key: r.key,
      agentId,
      label: contact ? agentName.get(agentId) ?? agentId : title(r) || "Chat",
      sub: contact ? r.lastMessagePreview?.trim() || undefined : agentName.get(agentId) ?? agentId,
      kind: "recent",
      pinned: false,
      lastAt: ts(r.updatedAt) || null,
      available: true,
    });
    if (recent.length >= (opts.maxRecent ?? 10)) break;
  }
  return [...pinned, ...recent];
}

export type SavedPick = { key: string; label?: string; agentId?: string };
export const CALL_PICK_STORAGE_KEY = "infinibot.voice.callTarget";

export type PickResolution =
  | { kind: "ok"; contact: CallContact }
  | { kind: "missing"; saved: SavedPick; reason: string }
  | { kind: "none" };

/**
 * The chat the Voice page will call. A remembered pick wins; when the list
 * doesn't show it (an unpinned contact, an older chat) it still resolves while
 * its agent exists. Nothing remembered → the top of the list.
 */
export function resolvePick(
  saved: SavedPick | null,
  list: CallContact[],
  agents: AgentIn[] | null,
): PickResolution {
  if (saved && typeof saved.key === "string") {
    if (saved.key === "") {
      const cli = list.find((c) => c.kind === "cli");
      if (cli) return { kind: "ok", contact: cli };
      return { kind: "missing", saved, reason: "CLI session routing is off" };
    }
    const hit = list.find((c) => c.key === saved.key);
    if (hit) {
      if (!hit.available) return { kind: "missing", saved, reason: `${hit.label} is no longer an agent here` };
      return { kind: "ok", contact: hit };
    }
    const agentId = agentOfKey(saved.key);
    if (!agentId) return { kind: "missing", saved, reason: "Not a chat this gateway knows" };
    if (agents === null) {
      // Agents not loaded yet: keep the pick as remembered.
      return { kind: "ok", contact: fromSaved(saved, agentId, "") };
    }
    const agent = agents.find((a) => a.id === agentId);
    if (!agent) return { kind: "missing", saved, reason: `Agent "${agentId}" no longer exists` };
    return { kind: "ok", contact: fromSaved(saved, agentId, agent.name) };
  }
  const first = list.find((c) => c.available && c.kind !== "cli");
  return first ? { kind: "ok", contact: first } : { kind: "none" };
}

function fromSaved(saved: SavedPick, agentId: string, agentName: string): CallContact {
  const contact = CONTACT_KEY.test(saved.key);
  return {
    key: saved.key,
    agentId,
    label: saved.label?.trim() || (contact ? agentName || agentId : "Chat"),
    sub: contact ? undefined : agentName || agentId,
    kind: contact ? "contact" : "recent",
    pinned: false,
    lastAt: null,
    available: true,
  };
}

/** An agent picked from the agent menu = that agent's contact chat. */
export function agentPick(agent: AgentIn): CallContact {
  return {
    key: contactKey(agent.id),
    agentId: agent.id,
    label: agent.name,
    kind: "agent",
    pinned: false,
    lastAt: null,
    available: true,
  };
}

export function readSavedPick(storage: Pick<Storage, "getItem"> | null = safeLocal()): SavedPick | null {
  try {
    const raw = storage?.getItem(CALL_PICK_STORAGE_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as SavedPick;
    return v && typeof v.key === "string" ? v : null;
  } catch {
    return null;
  }
}

export function writeSavedPick(c: CallContact | null, storage: Pick<Storage, "setItem" | "removeItem"> | null = safeLocal()): void {
  try {
    if (!c) storage?.removeItem(CALL_PICK_STORAGE_KEY);
    else storage?.setItem(CALL_PICK_STORAGE_KEY, JSON.stringify({ key: c.key, label: c.label, agentId: c.agentId }));
  } catch {
    /* private mode */
  }
}

function safeLocal(): Storage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

/** "3m", "2h", "Yesterday", "Mon 4" — short age for a row. */
export function shortAge(at: number | null, now = Date.now()): string {
  if (!at) return "";
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 2 * 86400) return "Yesterday";
  return new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
