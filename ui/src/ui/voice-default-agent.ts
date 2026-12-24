/**
 * The one "default voice agent" setting shared by hand-control voice and the
 * desktop orb (lasso → voice). Default: "main" — the INFINI agent, which runs
 * on the default AI brain. Calls bind to that agent's main chat session
 * (`agent:<id>:main`) so the transcript lands in Infini's chat.
 */
export const DEFAULT_VOICE_AGENT_KEY = "infinibot.voice.defaultAgent.v1";
export const FALLBACK_VOICE_AGENT_ID = "main";

type Store = Pick<Storage, "getItem"> | null;

function ls(): Storage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function getDefaultVoiceAgentId(storage: Store = ls()): string {
  try {
    const v = storage?.getItem(DEFAULT_VOICE_AGENT_KEY)?.trim();
    return v && /^[A-Za-z0-9_.-]{1,64}$/.test(v) ? v : FALLBACK_VOICE_AGENT_ID;
  } catch {
    return FALLBACK_VOICE_AGENT_ID;
  }
}

export function setDefaultVoiceAgentId(id: string | null, storage: Pick<Storage, "setItem" | "removeItem"> | null = ls()): void {
  try {
    const v = id?.trim();
    if (!v || v === FALLBACK_VOICE_AGENT_ID) storage?.removeItem(DEFAULT_VOICE_AGENT_KEY);
    else storage?.setItem(DEFAULT_VOICE_AGENT_KEY, v);
  } catch {
    /* private mode */
  }
}

export function defaultVoiceSessionKey(agentId: string): string {
  return `agent:${agentId}:main`;
}
