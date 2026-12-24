/**
 * Which brain answers a voice turn — one precedence for every path (the
 * turn itself and the streaming-STT prefill):
 *
 *   1. explicit-request  the turn already names its model (primaryModel)
 *   2. voice-page        the brain picked on the Voice page (voice-cli-route)
 *   3. chat-selection    the model / CLI the owner picked IN THE CHAT the call
 *                        runs on (session entry modelOverride + providerOverride:
 *                        the chat model picker, /model) — bound chats and the
 *                        agent's own contact chat alike
 *   4. agent-default     the agent's configured primary, with the configured
 *                        fallback chain
 *
 * 1–3 are explicit choices: they become a strict pin (withVoiceModel →
 * brainPinned → agentCommand strictModel), so the turn is answered by that
 * brain or says it failed — it is NEVER silently re-run on the next model of
 * the fallback chain (it used to: a chat set to Claude Code still had its
 * calls answered by the local fallback, because voice turns only
 * read the Voice-page pin and the fast step ran on the agent's primary).
 * Only 4 may fall back, and only when the primary actually fails.
 *
 * Guests never get the owner's picks (their turns stay on the agent default).
 */

export type VoiceBrainSource =
  | "explicit-request"
  | "voice-page"
  | "chat-selection"
  | "agent-default";

export type VoiceBrainPick = {
  /** `provider/model`; undefined = the agent's default with its fallback chain. */
  model?: string;
  source: VoiceBrainSource;
  /** The chat whose selection was used (chat-selection only). */
  sessionKey?: string;
};

export type ChatBrainSelection = { provider?: string; model: string };

/** `provider/model` of a stored chat selection (provider defaults to the agent's). */
export function chatSelectionRef(
  sel: ChatBrainSelection | null | undefined,
  defaultProvider?: string,
): string | undefined {
  const model = sel?.model?.trim();
  if (!model) return undefined;
  const provider = sel?.provider?.trim() || defaultProvider?.trim();
  if (!provider) return model.includes("/") ? model : undefined;
  // A stored override may already carry its provider ("claude-cli/sonnet").
  return model.startsWith(`${provider}/`) ? model : `${provider}/${model}`;
}

/** Pure precedence (unit tested). */
export function pickVoiceBrain(p: {
  callerIsOwner: boolean;
  requestModel?: string;
  voicePageModel?: string;
  chatSessionKey?: string;
  chatSelection?: ChatBrainSelection | null;
  defaultProvider?: string;
}): VoiceBrainPick {
  const requested = p.requestModel?.trim();
  if (requested) return { model: requested, source: "explicit-request" };
  if (!p.callerIsOwner) return { source: "agent-default" };
  const page = p.voicePageModel?.trim();
  if (page) return { model: page, source: "voice-page" };
  const chat = chatSelectionRef(p.chatSelection, p.defaultProvider);
  if (chat)
    return {
      model: chat,
      source: "chat-selection",
      ...(p.chatSessionKey ? { sessionKey: p.chatSessionKey } : {}),
    };
  return { source: "agent-default" };
}

/** The owner's explicit model pick stored on a chat session (null = none). Reads the session store only. */
export async function loadChatBrainSelection(
  sessionKey: string,
  agentId: string,
): Promise<{ selection: ChatBrainSelection | null; defaultProvider?: string }> {
  const [{ loadSessionEntryReadonly }, { resolveDefaultModelForAgent }] = await Promise.all([
    import("../session-utils.js"),
    import("../../agents/model-selection.js"),
  ]);
  const { cfg, entry } = loadSessionEntryReadonly(sessionKey);
  const model = entry?.modelOverride?.trim();
  let defaultProvider: string | undefined;
  try {
    defaultProvider = resolveDefaultModelForAgent({ cfg, agentId }).provider;
  } catch {
    defaultProvider = undefined;
  }
  if (!model) return { selection: null, defaultProvider };
  const provider = entry?.providerOverride?.trim();
  return { selection: { model, ...(provider ? { provider } : {}) }, defaultProvider };
}

/** One log line per voice turn: which brain was asked for, why, and which model served it. */
export function describeVoiceBrain(p: {
  callKey: string;
  agentId: string;
  sessionKey?: string;
  pick: VoiceBrainPick;
  served?: string;
  path?: string;
}): string {
  const asked = p.pick.model ?? "agent default (fallback chain)";
  const pinned = p.pick.source === "agent-default" ? "" : " pinned: no fallback";
  return `[voice] brain call=${p.callKey} agent=${p.agentId} session=${p.sessionKey ?? "-"} requested=${asked} source=${p.pick.source}${pinned} served=${p.served ?? "-"} path=${p.path ?? "-"}`;
}
