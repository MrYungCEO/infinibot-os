/**
 * Session-key helpers for sidebar agent contacts.
 *
 * Every pinned agent contact owns exactly ONE stable chat session:
 * `agent:<agentId>:contact`. The key is deterministic, so reopening the
 * contact, reloading the page, restarting the gateway or opening the UI on
 * another device always lands on the same conversation, and unpinning then
 * re-pinning restores its full history (unpin never touches the session).
 *
 * The key rest ("contact") deliberately matches none of the chat-list prefixes
 * (`webchat-`, `groupchat-`, …), so contact sessions never show up as
 * duplicates in the regular Chats lists.
 *
 * DOM-free and dependency-free: shared by the gateway and the control UI.
 */

/** Key rest of an agent contact's chat session. */
export const AGENT_CONTACT_SUFFIX = "contact";

const KEY_RE = /^agent:([^:]+):contact$/;
const AGENT_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** Agent ids are lowercase, path-safe (same shape normalizeAgentId produces). */
export function normalizeContactAgentId(value: string | null | undefined): string | null {
  const id = (value ?? "").trim().toLowerCase();
  return AGENT_ID_RE.test(id) ? id : null;
}

/** The one persistent session key for `agentId`'s contact chat. */
export function agentContactSessionKey(agentId: string): string {
  const id = normalizeContactAgentId(agentId);
  if (!id) throw new Error(`invalid agent id: ${JSON.stringify(agentId)}`);
  return `agent:${id}:${AGENT_CONTACT_SUFFIX}`;
}

/** True for an agent contact's chat session key. */
export function isAgentContactKey(key: string | null | undefined): boolean {
  return Boolean(key && KEY_RE.test(key));
}

/** `agent:cmo:contact` → "cmo"; null for any other key. */
export function agentIdFromContactKey(key: string | null | undefined): string | null {
  const m = key ? KEY_RE.exec(key) : null;
  return m ? m[1] : null;
}
