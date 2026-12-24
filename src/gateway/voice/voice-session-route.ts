/**
 * Which session a voice call runs on: ONE deterministic resolver for every
 * voice surface (Voice page, chat Call buttons, wake word, mobile, phone /
 * plugin providers) and every agent (main, specialists, product managers…).
 *
 * The bug it replaces: calling an agent landed in whatever
 * Claude session the Voice page's global "CLI session" route last pointed at,
 * because any call without an explicit chat binding fell through to that
 * route, whichever agent was called. Now the agent the caller dialled decides:
 *
 *   owner, `sessionKey` is a chat of THIS agent  → that chat ("bound")
 *   owner, no / foreign / unusable `sessionKey`  → the agent's own persistent
 *                                                  chat `agent:<id>:contact`
 *                                                  (the chat its sidebar row
 *                                                  and agent page open)
 *   owner, the client explicitly picked the CLI  → the routed CLI session
 *     session route (`useCliRoute`) and it is on   ("cli"; not saved to a chat)
 *   guest (not the owner)                        → that caller's own session
 *                                                  of this agent; never the
 *                                                  owner's chat
 *
 * Nothing here looks at "the last used session": the result is a pure
 * function of (agentId, sessionKey, owner?, explicit CLI pick, route on?).
 * The contact key is the same one the chat page persists in the session
 * store, so chat and voice share one transcript across calls, reconnects and
 * gateway restarts.
 */

import {
  agentContactSessionKey,
  normalizeContactAgentId,
} from "../../shared/agent-contacts/keys.js";

export type VoiceSessionKind = "bound" | "contact" | "cli" | "guest";

export type VoiceSessionRouteInput = {
  agentId: string;
  /** The chat the client asked to bind the call to (optional). */
  sessionKey?: string;
  callerIsOwner: boolean;
  /** The client explicitly picked the Voice page's "CLI session" contact. */
  useCliRoute?: boolean;
};

export type VoiceSessionRoute = {
  kind: VoiceSessionKind;
  /** Normalised agent id the call talks to. */
  agentId: string;
  /**
   * The chat session key the call's turns run on and are recorded in.
   * Undefined for "cli" (the CLI session answers) and "guest" (the provider's
   * per-caller session, voiceCallSessionKey).
   */
  sessionKey?: string;
  reason: string;
};

/** A key the owner's call to `agentId` may run on: that agent's, not a voice/sub-agent run. */
export function isBindableVoiceSession(agentId: string, sessionKey: string | undefined): boolean {
  const key = sessionKey?.trim();
  if (!key || key.length > 200) return false;
  if (!key.toLowerCase().startsWith(`agent:${agentId.toLowerCase()}:`)) return false;
  // Never another caller's voice session or a sub-agent's run.
  return !/:voicecall(?:-owner)?:|:subagent:/.test(key);
}

export function resolveVoiceCallSession(
  input: VoiceSessionRouteInput,
  opts: { cliRouteActive: boolean },
): VoiceSessionRoute {
  const agentId = normalizeContactAgentId(input.agentId) ?? (input.agentId.trim() || "main");
  if (!input.callerIsOwner) {
    return { kind: "guest", agentId, reason: "caller is not the owner: own caller session" };
  }
  const key = input.sessionKey?.trim();
  if (key && isBindableVoiceSession(agentId, key)) {
    return { kind: "bound", agentId, sessionKey: key, reason: "bound to the chat it started from" };
  }
  if (!key && input.useCliRoute && opts.cliRouteActive) {
    return { kind: "cli", agentId, reason: "CLI session contact picked explicitly" };
  }
  let contact: string | undefined;
  try {
    contact = agentContactSessionKey(agentId);
  } catch {
    contact = undefined;
  }
  if (!contact) {
    // An id the contact key can't carry: the agent's main chat, still never another agent's.
    return {
      kind: "contact",
      agentId,
      sessionKey: `agent:${agentId}:main`,
      reason: "agent id not contact-safe: agent main chat",
    };
  }
  return {
    kind: "contact",
    agentId,
    sessionKey: contact,
    reason: key
      ? `session ${key.slice(0, 60)} is not ${agentId}'s chat: agent's own chat`
      : "no chat named: agent's own persistent chat",
  };
}
