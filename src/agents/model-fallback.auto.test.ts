/**
 * Gap 5: automatic fallback on subscription limit / timeout / missing
 * credentials — the user's other connected providers first, then the platform
 * low-cost model. An explicit pick runs alone unless it fails for one of those
 * reasons (autoFallbackOnLimit), and a format/unknown error never moves.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { InfinibotConfig } from "../config/config.js";
import { FailoverError } from "./failover-error.js";
import { resolveAutoFallbackCandidates, runWithModelFallback } from "./model-fallback.js";

vi.mock("./ollama-safety-net.js", () => ({
  getOllamaSafetyNetFallbacksAsync: vi.fn(async () => []),
  logOllamaSafetyNetExercised: vi.fn(),
}));

const cfg = {
  agents: { defaults: { model: { primary: "claude-cli/sonnet" } } },
} as InfinibotConfig;
const connected = () => [
  { provider: "claude-cli", model: "opus" },
  { provider: "openrouter", model: "openai/gpt-4o-mini" },
];

beforeEach(() => {
  delete process.env.INFINIBOT_AUTO_FALLBACK;
  delete process.env.INFINIBOT_PLATFORM_FALLBACK_MODEL;
});

describe("resolveAutoFallbackCandidates", () => {
  const failed = { provider: "claude-cli", model: "sonnet" };
  it("one candidate: another provider first", () => {
    const out = resolveAutoFallbackCandidates({
      cfg,
      failed,
      exclude: new Set(["claude-cli/sonnet"]),
      env: { INFINIBOT_PLATFORM_FALLBACK_MODEL: "openrouter/meta/llama-low" },
      resolveConnected: connected,
    });
    // Exactly one retry candidate.
    expect(out.map((c) => `${c.provider}/${c.model}`)).toEqual(["openrouter/openai/gpt-4o-mini"]);
  });
  it("INFINIBOT_AUTO_FALLBACK=0 disables it", () => {
    expect(
      resolveAutoFallbackCandidates({
        cfg,
        failed,
        exclude: new Set(),
        env: { INFINIBOT_AUTO_FALLBACK: "0" },
        resolveConnected: connected,
      }),
    ).toEqual([]);
  });
});

describe("runWithModelFallback auto fallback", () => {
  const limit = () => new FailoverError("5-hour usage limit reached", { reason: "rate_limit" });

  it("moves to a connected provider on a limit, even with no configured fallbacks", async () => {
    const tried: string[] = [];
    const res = await runWithModelFallback({
      cfg,
      provider: "claude-cli",
      model: "sonnet",
      resolveHealCandidates: connected,
      run: async (p, m) => {
        tried.push(`${p}/${m}`);
        if (p === "claude-cli") throw limit();
        return "ok";
      },
    });
    expect(res.result).toBe("ok");
    expect(res.provider).toBe("openrouter");
    expect(res.attempts[0]?.reason).toBe("rate_limit");
  });

  it("moves on timeout and on missing credentials", async () => {
    for (const reason of ["timeout", "auth"] as const) {
      const res = await runWithModelFallback({
        cfg,
        provider: "claude-cli",
        model: "sonnet",
        resolveHealCandidates: connected,
        run: async (p) => {
          if (p === "claude-cli") throw new FailoverError("x", { reason });
          return "ok";
        },
      });
      expect(res.provider).toBe("openrouter");
    }
  });

  it("does not move on a format/unknown error", async () => {
    await expect(
      runWithModelFallback({
        cfg,
        provider: "claude-cli",
        model: "sonnet",
        resolveHealCandidates: connected,
        run: async () => {
          throw new FailoverError("bad request", { reason: "format" });
        },
      }),
    ).rejects.toThrow(/bad request/);
  });

  it("strict pick fails visibly, unless autoFallbackOnLimit is set", async () => {
    const run = async (p: string) => {
      if (p === "claude-cli") throw limit();
      return "ok";
    };
    await expect(
      runWithModelFallback({
        cfg,
        provider: "claude-cli",
        model: "sonnet",
        strict: true,
        resolveHealCandidates: connected,
        run,
      }),
    ).rejects.toThrow(/usage limit/);
    const res = await runWithModelFallback({
      cfg,
      provider: "claude-cli",
      model: "sonnet",
      strict: true,
      autoFallbackOnLimit: true,
      resolveHealCandidates: connected,
      run,
    });
    expect(res.provider).toBe("openrouter");
  });

  it("platform model is the retry only when configured and nothing else is connected", () => {
    const only = resolveAutoFallbackCandidates({
      cfg,
      failed: { provider: "claude-cli", model: "sonnet" },
      exclude: new Set(["claude-cli/sonnet"]),
      env: { INFINIBOT_PLATFORM_FALLBACK_MODEL: "openrouter/meta/llama-low" },
      resolveConnected: () => [],
    });
    expect(only).toEqual([{ provider: "openrouter", model: "meta/llama-low" }]);
    expect(
      resolveAutoFallbackCandidates({
        cfg,
        failed: { provider: "claude-cli", model: "sonnet" },
        exclude: new Set(),
        env: {},
        resolveConnected: () => [],
      }),
    ).toEqual([]);
  });

  it("retries exactly once: a second failure is not chased down the list", async () => {
    const tried: string[] = [];
    await expect(
      runWithModelFallback({
        cfg,
        provider: "claude-cli",
        model: "sonnet",
        resolveHealCandidates: () => [
          { provider: "openrouter", model: "a" },
          { provider: "openai", model: "b" },
        ],
        run: async (p, m) => {
          tried.push(`${p}/${m}`);
          throw limit();
        },
      }),
    ).rejects.toThrow();
    expect(tried).toEqual(["claude-cli/sonnet", "openrouter/a"]);
  });

  it("autoFallback:false (thread pick / failover:false) never switches and suggests instead", async () => {
    const { onAgentEvent } = await import("../infra/agent-events.js");
    const events: Array<{ data: { message?: string } }> = [];
    const stop = onAgentEvent((e: never) => events.push(e));
    const tried: string[] = [];
    await expect(
      runWithModelFallback({
        cfg,
        provider: "claude-cli",
        model: "sonnet",
        runId: "r-block",
        autoFallback: false,
        resolveHealCandidates: connected,
        run: async (p, m) => {
          tried.push(`${p}/${m}`);
          throw limit();
        },
      }),
    ).rejects.toThrow(/usage limit/);
    stop();
    expect(tried).toEqual(["claude-cli/sonnet"]);
    const note = events.find((e) => /didn't switch models/.test(e.data?.message ?? ""));
    expect(note?.data.message).toContain("openrouter/openai/gpt-4o-mini");
  });
});
