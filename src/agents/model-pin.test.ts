import { describe, expect, it, vi } from "vitest";
import {
  announceModelSwitch,
  describeBlockedFallback,
  plainFallbackReason,
  resolveAutoFallbackPolicy,
  describeTurnModel,
  isPinnedCliRun,
  modelRefLabel,
} from "./model-pin.js";

describe("isPinnedCliRun", () => {
  it("pins a thread whose picked model is a subscription CLI", () => {
    for (const provider of ["claude-cli", "codex-cli", "gemini-cli", "grok-cli", "opencode-cli"]) {
      expect(
        isPinnedCliRun({
          provider,
          model: "default",
          entry: { modelOverride: "default", providerOverride: provider },
        }),
      ).toBe(true);
    }
  });

  it("pins the agent's CLI-routing brain too (no thread pick): Grok never comes back from Claude", () => {
    expect(isPinnedCliRun({ provider: "grok-cli", model: "default", entry: {} })).toBe(true);
    expect(
      isPinnedCliRun({
        provider: "grok-cli",
        model: "default",
        entry: null,
        cfg: { cliRouting: {} },
      }),
    ).toBe(true);
  });

  it("cliRouting.failover: true restores cross-CLI failover for unpinned runs only", () => {
    const cfg = { cliRouting: { failover: true } };
    expect(
      isPinnedCliRun({
        provider: "grok-cli",
        model: "default",
        entry: {},
        cfg,
      }),
    ).toBe(false);
    expect(
      isPinnedCliRun({
        provider: "grok-cli",
        model: "default",
        entry: { modelOverride: "default", providerOverride: "grok-cli" },
        cfg,
      }),
    ).toBe(true);
  });

  it("does not pin API providers", () => {
    expect(
      isPinnedCliRun({
        provider: "anthropic",
        model: "x",
        entry: { modelOverride: "x", providerOverride: "anthropic" },
      }),
    ).toBe(false);
    expect(
      isPinnedCliRun({
        provider: "claude-cli",
        model: "default",
        entry: { modelOverride: "default", providerOverride: "grok-cli" },
        cfg: { cliRouting: { failover: true } },
      }),
    ).toBe(false);
  });
});

describe("announceModelSwitch", () => {
  it("announces when another provider answered (never silent)", () => {
    const emit = vi.fn();
    const msg = announceModelSwitch({
      runId: "r1",
      sessionKey: "s1",
      requested: { provider: "grok-cli", model: "default" },
      used: { provider: "claude-cli", model: "sonnet" },
      attempts: [{ reason: "rate_limit" }],
      emit,
    });
    expect(msg).toContain("Grok Build hit its usage limit");
    expect(msg).toContain("Claude Code (sonnet)");
    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({
        runId: "r1",
        stream: "notice",
        data: expect.objectContaining({ kind: "cli_fallback" }),
      }),
    );
  });

  it("is quiet when the requested provider answered", () => {
    const emit = vi.fn();
    expect(
      announceModelSwitch({
        runId: "r1",
        requested: { provider: "grok-cli", model: "default" },
        used: { provider: "grok-cli", model: "default" },
        emit,
      }),
    ).toBeNull();
    expect(emit).not.toHaveBeenCalled();
  });
});

describe("labels + log line", () => {
  it("labels CLIs plainly", () => {
    expect(modelRefLabel("grok-cli", "default")).toBe("Grok Build");
    expect(modelRefLabel("claude-cli", "claude-opus-5-5")).toBe("Claude Code (claude-opus-5-5)");
    expect(modelRefLabel("openai", "gpt-5")).toBe("openai/gpt-5");
  });
  it("logs requested and answered", () => {
    expect(
      describeTurnModel({
        runId: "r",
        requested: { provider: "grok-cli", model: "default" },
        pinned: true,
      }),
    ).toBe("[model] run r requested=grok-cli/default answered=grok-cli/default pinned=strict");
  });
});

describe("plainFallbackReason", () => {
  it("speaks plain language for limit / timeout / credentials", () => {
    expect(plainFallbackReason("claude-cli", "rate_limit")).toBe("Claude Code hit its usage limit");
    expect(plainFallbackReason("codex-cli", "timeout")).toBe("Codex took too long to answer");
    expect(plainFallbackReason("openrouter", "auth")).toBe(
      "openrouter isn't signed in (no valid credentials)",
    );
    expect(plainFallbackReason("x", undefined)).toBeUndefined();
  });
});

describe("resolveAutoFallbackPolicy", () => {
  const base = { provider: "claude-cli", model: "sonnet" };
  it("allows the agent's default brain / unpinned models", () => {
    expect(resolveAutoFallbackPolicy({ ...base, entry: null, cfg: {} }).allowed).toBe(true);
    expect(
      resolveAutoFallbackPolicy({
        ...base,
        cfg: { cliRouting: { failover: true } },
      }).allowed,
    ).toBe(true);
  });
  it("blocks a thread modelOverride pick", () => {
    const r = resolveAutoFallbackPolicy({
      ...base,
      entry: { modelOverride: "sonnet" },
      cfg: {},
    });
    expect(r).toEqual({ allowed: false, why: "thread-pick" });
  });
  it("blocks when config explicitly sets cliRouting.failover:false (11-04 decision)", () => {
    const r = resolveAutoFallbackPolicy({
      ...base,
      cfg: { cliRouting: { failover: false } },
    });
    expect(r).toEqual({ allowed: false, why: "failover-off" });
  });
});

describe("notes", () => {
  it("a switch note never claims the user picked the model", () => {
    const msg = announceModelSwitch({
      runId: "r",
      requested: { provider: "claude-cli", model: "sonnet" },
      used: { provider: "openrouter", model: "x" },
      attempts: [{ reason: "rate_limit" }],
      emit: vi.fn(),
    });
    expect(msg).toBe("Claude Code hit its usage limit, so this reply came from openrouter/x.");
    expect(msg).not.toMatch(/You picked/i);
  });
  it("blocked fallback explains and suggests", () => {
    const msg = describeBlockedFallback({
      provider: "claude-cli",
      model: "sonnet",
      reason: "rate_limit",
      suggested: { provider: "openrouter", model: "x" },
    });
    expect(msg).toContain("hit its usage limit");
    expect(msg).toContain("you chose");
    expect(msg).toContain("openrouter/x");
  });
});
