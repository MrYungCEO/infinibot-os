import { beforeEach, describe, expect, it } from "vitest";

import {
  classifyVoiceBrainFailure,
  clearVoiceBrainFailure,
  describeVoiceRouting,
  lastVoiceBrainFailure,
  recordVoiceBrainFailure,
  voiceBrainFailureNotice,
  voiceBrainLabel,
} from "./voice-brain-pin.js";

beforeEach(() => clearVoiceBrainFailure());

describe("voice brain pin", () => {
  it("names brains in plain language", () => {
    expect(voiceBrainLabel("grok-cli/default")).toBe("Grok");
    expect(voiceBrainLabel("claude-cli/sonnet")).toBe("Claude");
    expect(voiceBrainLabel("codex-cli/default")).toBe("ChatGPT Codex");
    expect(voiceBrainLabel("openrouter/x-ai/grok-4")).toBe("x-ai/grok-4");
    expect(voiceBrainLabel("ollama/qwen3.8")).toBe("qwen3.8");
  });

  it("classifies failures from FailoverError.reason and from messages", () => {
    expect(classifyVoiceBrainFailure({ reason: "rate_limit" })).toBe("rate_limit");
    expect(
      classifyVoiceBrainFailure(
        new Error("You've reached your free Grok Build usage limit for now"),
      ),
    ).toBe("rate_limit");
    expect(
      classifyVoiceBrainFailure(
        new Error(
          "All models failed (1): grok-cli/default: Provider grok-cli is in cooldown (rate_limit)",
        ),
      ),
    ).toBe("rate_limit");
    expect(classifyVoiceBrainFailure(new Error("401 Unauthorized"))).toBe("auth");
    expect(classifyVoiceBrainFailure(new Error("spawn grok ENOENT"))).toBe("unavailable");
    expect(classifyVoiceBrainFailure(new Error("request timed out"))).toBe("timeout");
    expect(classifyVoiceBrainFailure(new Error("weird"))).toBe("unknown");
  });

  it("the spoken notice names the brain and the reason, and says nothing else answered", () => {
    const n = voiceBrainFailureNotice("grok-cli/default", { reason: "rate_limit" });
    expect(n).toMatch(/^Grok couldn't answer: it has hit its usage limit/);
    expect(n).toMatch(/didn't switch to another brain/);
    expect(n).not.toMatch(/Claude/);
  });

  it("remembers the last failure for the current brain only, and clears it on success", () => {
    const at = 1_000_000;
    recordVoiceBrainFailure("grok-cli/default", { reason: "rate_limit" }, at);
    expect(lastVoiceBrainFailure("grok-cli/default", at + 1000)).toMatchObject({
      model: "grok-cli/default",
      reason: "rate_limit",
    });
    expect(lastVoiceBrainFailure("claude-cli/sonnet", at + 1000)).toBeNull();
    expect(lastVoiceBrainFailure("grok-cli/default", at + 31 * 60_000)).toBeNull();
    clearVoiceBrainFailure("claude-cli/sonnet");
    expect(lastVoiceBrainFailure("grok-cli/default", at + 1000)).not.toBeNull();
    clearVoiceBrainFailure("grok-cli/default");
    expect(lastVoiceBrainFailure("grok-cli/default", at + 1000)).toBeNull();
  });

  it("logs the resolved route of a turn", () => {
    expect(
      describeVoiceRouting({
        backend: "gateway",
        primaryModel: "grok-cli/default",
        brainPinned: true,
        callerIsOwner: true,
        provider: "local",
      }),
    ).toBe(
      "[voice] turn routing: provider=local owner=yes route=gateway brain=grok-cli/default pinned=strict",
    );
    expect(
      describeVoiceRouting({ backend: "gateway", callerIsOwner: false, provider: "robovoice" }),
    ).toBe("[voice] turn routing: provider=robovoice owner=no route=gateway brain=agent-default");
    expect(
      describeVoiceRouting({
        backend: "gateway",
        callerIsOwner: true,
        provider: "local",
        cliTarget: { cliType: "grok", label: "Grok build" },
      }),
    ).toBe(
      '[voice] turn routing: provider=local owner=yes route=cli-session cli=grok session="Grok build"',
    );
    expect(
      describeVoiceRouting({ backend: "codex", callerIsOwner: true, provider: "local" }),
    ).toContain("route=cli-backend backend=codex");
  });
});
