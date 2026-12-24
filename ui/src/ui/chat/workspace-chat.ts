/**
 * Embedded workspace chat: InfiniBot's own chat (<webchat-view>) running inside
 * another surface, e.g. a Clothing OS client workspace, scoped to that workspace.
 *
 *  - Threads live in the normal gateway session store under their own key
 *    prefix: `agent:<agent>:webchat-osb-<scope>-<role>-<id>`. The embed lists only
 *    its scope; the main InfiniBot chat list leaves them out.
 *  - The picker shows the workspace's roles (personas) instead of the gateway's
 *    agent roster. The role is part of the key, so a thread keeps its role.
 *  - The first message of a thread carries the workspace facts in a
 *    `[Workspace context] … [Message] …` envelope (same shape as the KinglyVault
 *    one), so the agent answers as that brand. Bubbles, titles and previews
 *    strip it (chat/message-extract.ts, chat/chat-sessions.ts cleanUserText).
 */
import { WEBCHAT_SESSION_PREFIX } from "./chat-sessions";

export type WorkspaceRole = { id: string; name: string; short?: string };
export type WorkspaceStarter = { title: string; prompt: string };
export type WorkspaceFact = {
  label: string;
  value: string;
  hint?: string;
  icon?: unknown;
  tone?: "hot";
  /** Up to 3 small images (e.g. the products behind the number). */
  thumbs?: string[];
  /** Tapping the tile puts this ask in the composer. */
  prompt?: string;
};

export type WorkspaceChatConfig = {
  /** Stable workspace id (e.g. the client OS id); only [a-z0-9] are kept. */
  scope: string;
  /** Brand shown in the empty state ("Acme Store"). */
  brand: string;
  /** Gateway agent that runs the turns (default: the gateway default agent). */
  agentId?: string;
  roles: WorkspaceRole[];
  /** Role a new thread starts with (default: the first role). */
  initialRole?: string;
  /** Agent-only workspace facts for a new thread with this role. */
  context: (roleId: string) => string;
  /** Empty-state starters for this role. */
  starters?: (roleId: string) => WorkspaceStarter[];
  /** Role avatar (an SVG icon template); falls back to initials. */
  roleIcon?: (roleId: string) => unknown;
  /** Empty-state facts: what the agent can see in the workspace (label, value, short hint). */
  facts?: () => WorkspaceFact[];
  /** Wrap EVERY message (not just a thread's first) in the context envelope: live page state (e.g. the open indicator). */
  contextEveryTurn?: boolean;
  /** Called whenever the open thread changes (null = a new, unsent chat). */
  onThread?: (key: string | null) => void;
  /** Thread to open (a deep link, like /webchat/<key>); ignored unless it is this workspace's. */
  openKey?: string | null;
};

export const WORKSPACE_KEY_MARK = `${WEBCHAT_SESSION_PREFIX}osb-`;
const CONTEXT_TAG = "[Workspace context]";

export function workspaceScopeId(scope: string): string {
  return (scope || "workspace").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 16) || "workspace";
}

/** Key-rest prefix of one workspace's threads (for sessions.list `sessionPrefixes`). */
export function workspaceKeyPrefix(scope: string): string {
  return `${WORKSPACE_KEY_MARK}${workspaceScopeId(scope)}-`;
}

/** Is this an embedded-workspace thread (any workspace)? */
export function isWorkspaceChatKey(key: string | null | undefined): boolean {
  const m = /^agent:[^:]+:(.+)$/.exec(key ?? "");
  return Boolean(m?.[1]?.startsWith(WORKSPACE_KEY_MARK));
}

/** Is this thread one of `scope`'s? */
export function inWorkspace(key: string | null | undefined, scope: string): boolean {
  const m = /^agent:[^:]+:(.+)$/.exec(key ?? "");
  return Boolean(m?.[1]?.startsWith(workspaceKeyPrefix(scope)));
}

export function newWorkspaceChatKey(agentId: string, scope: string, roleId: string, now = Date.now(), rand = Math.random()): string {
  const id = (agentId || "main").trim() || "main";
  const role = (roleId || "chat").toLowerCase().replace(/[^a-z0-9-]/g, "") || "chat";
  const tail = Math.floor(rand * 36 * 36).toString(36).padStart(2, "0");
  return `agent:${id}:${workspaceKeyPrefix(scope)}${role}-${now.toString(36)}${tail}`;
}

/** The role baked into a workspace key (longest matching role id wins: ids may contain "-"). */
export function workspaceRoleFromKey(key: string | null | undefined, scope: string, roles: WorkspaceRole[]): string | null {
  const m = /^agent:[^:]+:(.+)$/.exec(key ?? "");
  const prefix = workspaceKeyPrefix(scope);
  if (!m?.[1]?.startsWith(prefix)) return null;
  const rest = m[1].slice(prefix.length);
  const hit = [...roles].sort((a, b) => b.id.length - a.id.length).find((r) => rest.startsWith(`${r.id}-`));
  return hit?.id ?? null;
}

/** What goes over the wire for a thread's first message. */
export function wrapWorkspaceContext(context: string, message: string): string {
  const ctx = context.trim();
  return ctx ? `${CONTEXT_TAG}\n${ctx}\n\n[Message]\n${message}` : message;
}

/** Short thread title from the first message (the gateway's derived title would be the envelope). */
export function workspaceThreadTitle(message: string, max = 48): string {
  const t = message.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const sp = cut.lastIndexOf(" ");
  return `${(sp > 24 ? cut.slice(0, sp) : cut).replace(/[,.;:!?-]+$/, "")}…`;
}

const LAST_KEY = "infinibot.workspaceChat.last.";

export function readWorkspaceLast(scope: string): string | null {
  try {
    const v = localStorage.getItem(LAST_KEY + workspaceScopeId(scope));
    return v && inWorkspace(v, scope) ? v : null;
  } catch {
    return null;
  }
}

export function writeWorkspaceLast(scope: string, key: string | null): void {
  try {
    if (key) localStorage.setItem(LAST_KEY + workspaceScopeId(scope), key);
    else localStorage.removeItem(LAST_KEY + workspaceScopeId(scope));
  } catch {
    /* storage blocked */
  }
}
