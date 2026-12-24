import { describe, expect, it } from "vitest";

import { resolveVoiceStreamBackend } from "./server-voice-stream.js";

describe("resolveVoiceStreamBackend (/api/voice/chat/stream CLI route)", () => {
  it("a saved voice_route picks its own backend instead of claude_coder's default", () => {
    expect(resolveVoiceStreamBackend(undefined, "grok")).toBe("grok");
    expect(resolveVoiceStreamBackend(undefined, "codex")).toBe("codex");
    expect(resolveVoiceStreamBackend(undefined, "opencode")).toBe("opencode");
    expect(resolveVoiceStreamBackend(undefined, "gemini")).toBe("gemini");
    expect(resolveVoiceStreamBackend(undefined, "claude_code")).toBe("claude-code");
  });

  it("the request's <agent-cli-selector> choice wins; junk is ignored", () => {
    expect(resolveVoiceStreamBackend("codex", "grok")).toBe("codex");
    expect(resolveVoiceStreamBackend("not-a-backend", "grok")).toBe("grok");
  });
});
