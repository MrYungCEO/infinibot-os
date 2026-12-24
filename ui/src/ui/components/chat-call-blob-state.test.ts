import { describe, expect, it } from "vitest";

import { chatBlobPhase, chatBlobVisible } from "./chat-call-blob-state";

describe("chat call blob", () => {
  const key = "agent:main:webchat:abc";
  it("shows only for a live call bound to this chat, never for secure sessions", () => {
    expect(chatBlobVisible(key, { phase: "active", agentId: "main", sessionKey: key })).toBe(true);
    expect(chatBlobVisible(key, { phase: "connecting", agentId: "main", sessionKey: key })).toBe(true);
    expect(chatBlobVisible(key, { phase: "active", agentId: "main", sessionKey: "agent:main:webchat:other" })).toBe(false);
    expect(chatBlobVisible(key, { phase: "ended", agentId: "main", sessionKey: key })).toBe(false);
    expect(chatBlobVisible(key, null)).toBe(false);
  });
  it("maps lane energy to listening / speaking / processing / idle", () => {
    expect(chatBlobPhase(false, { user: 0.9, agent: 0 })).toBe("idle");
    expect(chatBlobPhase(true, { user: 0.6, agent: 0.1 })).toBe("listening");
    expect(chatBlobPhase(true, { user: 0.1, agent: 0.5 })).toBe("speaking");
    expect(chatBlobPhase(true, { user: 0.02, agent: 0.01 })).toBe("processing");
  });
});
