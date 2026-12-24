import { describe, expect, it } from "vitest";
import { agentIdFromSessionKey, chatCallButtonState, chatCallFailure, isMainSessionKey, resolveCallTarget, sessionLabel } from "./call-target";

describe("call target (which chat a call is bound to)", () => {
  it("derives the agent from agent:<id>:… session keys", () => {
    expect(agentIdFromSessionKey("agent:main:webchat:xyz")).toBe("main");
    expect(agentIdFromSessionKey("agent:ops:main")).toBe("ops");
    expect(agentIdFromSessionKey("agent:main")).toBeNull();
    expect(agentIdFromSessionKey("webchat:xyz")).toBeNull();
    expect(agentIdFromSessionKey("")).toBeNull();
    expect(agentIdFromSessionKey(undefined)).toBeNull();
  });

  it("resolveCallTarget: session-only surfaces get the agent from the key", () => {
    expect(resolveCallTarget({ sessionKey: "agent:ops:webchat:1" })).toEqual({ agentId: "ops", sessionKey: "agent:ops:webchat:1" });
    expect(resolveCallTarget({ agentId: "ops", sessionKey: "agent:ops:grid:p2" })).toEqual({ agentId: "ops", sessionKey: "agent:ops:grid:p2" });
  });

  it("resolveCallTarget: no session → the agent (or fallback) on its main session", () => {
    expect(resolveCallTarget({})).toEqual({ agentId: "main" });
    expect(resolveCallTarget({ agentId: "coder" })).toEqual({ agentId: "coder" });
    expect(resolveCallTarget({}, "ops")).toEqual({ agentId: "ops" });
  });

  it("resolveCallTarget: a key that belongs to another agent is dropped (never write into another agent's chat)", () => {
    expect(resolveCallTarget({ agentId: "main", sessionKey: "agent:ops:webchat:1" })).toEqual({ agentId: "main" });
  });

  it("isMainSessionKey", () => {
    expect(isMainSessionKey("agent:main:main")).toBe(true);
    expect(isMainSessionKey("agent:main:webchat:x")).toBe(false);
    expect(isMainSessionKey("agent:ops:main", "main")).toBe(false);
    expect(isMainSessionKey(null)).toBe(true);
  });

  it("sessionLabel shows the part after the agent, or a known title", () => {
    expect(sessionLabel("agent:main:webchat:xyz")).toBe("webchat:xyz");
    expect(sessionLabel("agent:main:webchat:xyz", { "agent:main:webchat:xyz": "Launch plan" })).toBe("Launch plan");
    expect(sessionLabel(null)).toBe("main");
  });

  it("chat call button: this chat's call vs another chat's call", () => {
    expect(chatCallButtonState("agent:main:webchat:a", null)).toBe("idle");
    expect(chatCallButtonState("agent:main:webchat:a", { phase: "ended", sessionKey: "agent:main:webchat:a" })).toBe("idle");
    expect(chatCallButtonState("agent:main:webchat:a", { phase: "active", agentId: "main", sessionKey: "agent:main:webchat:a" })).toBe("this-call");
    expect(chatCallButtonState("agent:main:webchat:b", { phase: "active", agentId: "main", sessionKey: "agent:main:webchat:a" })).toBe("other-call");
    // An unbound call is the agent's main session.
    expect(chatCallButtonState("agent:main:main", { phase: "connecting", agentId: "main", sessionKey: null })).toBe("this-call");
    expect(chatCallButtonState("agent:main:webchat:a", { phase: "connecting", agentId: "main", sessionKey: null })).toBe("other-call");
  });
});

describe("chat call failure (no silent fallback to idle)", () => {
  const sk = "agent:coder:webchat-abc";
  it("a failed start from THIS chat is shown with a readable reason", () => {
    const call = { phase: "failed", agentId: "coder", sessionKey: sk, error: "Cloud STT requires an API key" };
    expect(chatCallFailure(sk, call)).toMatch(/Setup › Voice/);
    expect(chatCallButtonState(sk, call)).toBe("idle");
  });
  it("another chat's failure, a live call, or no error are not this chat's failure", () => {
    expect(chatCallFailure("agent:coder:other", { phase: "failed", agentId: "coder", sessionKey: sk, error: "x" })).toBeNull();
    expect(chatCallFailure(sk, { phase: "active", agentId: "coder", sessionKey: sk })).toBeNull();
    expect(chatCallFailure(sk, null)).toBeNull();
    expect(chatCallFailure(sk, { phase: "failed", agentId: "coder", sessionKey: sk, error: "boom" })).toBe("Call failed: boom");
  });
});

describe("voice setup errors on the chat call button", () => {
  const fail = (error: string) => chatCallFailure("agent:main:main", { phase: "failed", agentId: "main", sessionKey: "agent:main:main", error });
  it("maps setup and microphone failures to one actionable line", () => {
    expect(fail("speech-to-text is not configured")).toBe("Voice isn't ready. Start local voice or add a key in Setup › Voice.");
    expect(fail("NotAllowedError: Permission denied")).toBe("Allow the microphone for this site, then call again.");
    expect(fail("boom")).toBe("Call failed: boom");
    expect(fail("x")).not.toMatch(/robovoice|credit|top up/i);
  });
});
