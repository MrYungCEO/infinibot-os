import { describe, expect, it } from "vitest";
import { resolveCallTarget } from "../views/voice-robovoice/call-target.js";
import { DEFAULT_VOICE_AGENT_KEY, defaultVoiceSessionKey, getDefaultVoiceAgentId, setDefaultVoiceAgentId } from "../voice-default-agent.js";

function mem() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
}

describe("default voice agent (hand-control voice → INFINI)", () => {
  it("defaults to INFINI ('main') and binds the call to its main chat session", () => {
    const s = mem();
    const id = getDefaultVoiceAgentId(s);
    expect(id).toBe("main");
    // Exactly what the hand-control voice hook passes to startVoiceCall → call-store.
    const target = resolveCallTarget({ agentId: id, sessionKey: defaultVoiceSessionKey(id) });
    expect(target).toEqual({ agentId: "main", sessionKey: "agent:main:main" });
  });

  it("honours the shared key, ignores junk, clearing returns to main", () => {
    const s = mem();
    setDefaultVoiceAgentId("cmo", s);
    expect(s.getItem(DEFAULT_VOICE_AGENT_KEY)).toBe("cmo");
    expect(resolveCallTarget({ agentId: getDefaultVoiceAgentId(s), sessionKey: defaultVoiceSessionKey(getDefaultVoiceAgentId(s)) })).toEqual({ agentId: "cmo", sessionKey: "agent:cmo:main" });
    s.setItem(DEFAULT_VOICE_AGENT_KEY, "bad id; drop");
    expect(getDefaultVoiceAgentId(s)).toBe("main");
    setDefaultVoiceAgentId(null, s);
    expect(getDefaultVoiceAgentId(s)).toBe("main");
  });
});
