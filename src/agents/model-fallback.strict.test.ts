/**
 * runWithModelFallback({ strict: true }) — a user-pinned model (Voice page
 * brain picker) runs alone. 11-04 repro: voice brain grok-cli/default hit
 * Grok's usage limit and the CLI-routing chain re-ran the turn on
 * claude-cli/sonnet, so a "Grok" call was answered by Claude Code.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { InfinibotConfig } from "../config/config.js";
import { setCliRoutingBinResolver } from "./cli-routing.js";
import { FailoverError } from "./failover-error.js";
import { runWithModelFallback } from "./model-fallback.js";

const safetyNet = vi.hoisted(() => ({ fallbacks: [] as string[] }));
vi.mock("./ollama-safety-net.js", () => ({
  getOllamaSafetyNetFallbacksAsync: vi.fn(async () => safetyNet.fallbacks),
  logOllamaSafetyNetExercised: vi.fn(),
}));

beforeEach(() => {
  safetyNet.fallbacks = ["ollama/gemma4:31b"];
  setCliRoutingBinResolver((cmd) =>
    ["grok", "claude"].includes(cmd) ? `/usr/bin/${cmd}` : undefined,
  );
});
afterEach(() => setCliRoutingBinResolver(undefined));

/** The owner's live shape: CLI routing on, Grok first, Claude Code next. */
const ownerCfg = (allTraffic = false): InfinibotConfig =>
  ({
    cliRoutingEnabled: true,
    cliRouting: {
      providers: ["grok-cli", "claude-cli", "codex-cli"],
      ...(allTraffic ? { allTraffic } : {}),
    },
    agents: {
      defaults: {
        model: { primary: "ollama-cloud/gpt-oss:120b", fallbacks: ["ollama-cloud/gpt-oss:20b"] },
      },
      list: [{ id: "main", default: true }],
    },
  }) as InfinibotConfig;

const grokLimit = () =>
  new FailoverError("You've reached your free Grok Build usage limit for now.", {
    reason: "rate_limit",
  });

describe("strict (pinned voice brain)", () => {
  it("baseline: without strict, a Grok rate limit falls back to claude-cli (the bug)", async () => {
    const tried: string[] = [];
    const res = await runWithModelFallback({
      cfg: ownerCfg(),
      provider: "grok-cli",
      model: "default",
      sessionKey: "agent:main:voicecall-owner:local:call-1",
      fallbacksOverride: ["claude-cli/sonnet", "codex-cli/default"],
      run: async (p, m) => {
        tried.push(`${p}/${m}`);
        if (p === "grok-cli") throw grokLimit();
        return "ok";
      },
    });
    expect(tried[0]).toBe("grok-cli/default");
    expect(res.provider).toBe("claude-cli");
  });

  it("strict: only the pinned model runs; its error reaches the caller", async () => {
    const tried: string[] = [];
    await expect(
      runWithModelFallback({
        cfg: ownerCfg(),
        provider: "grok-cli",
        model: "default",
        sessionKey: "agent:main:voicecall-owner:local:call-1",
        fallbacksOverride: ["claude-cli/sonnet", "codex-cli/default"],
        strict: true,
        run: async (p, m) => {
          tried.push(`${p}/${m}`);
          throw grokLimit();
        },
      }),
    ).rejects.toMatchObject({ reason: "rate_limit" });
    expect(tried).toEqual(["grok-cli/default"]);
  });

  it("strict: no Ollama safety net and no configured default appended", async () => {
    const tried: string[] = [];
    await expect(
      runWithModelFallback({
        cfg: ownerCfg(),
        provider: "openrouter",
        model: "x-ai/grok-4",
        strict: true,
        run: async (p, m) => {
          tried.push(`${p}/${m}`);
          throw new FailoverError("402 insufficient credit", { reason: "billing" });
        },
      }),
    ).rejects.toThrow(/insufficient credit/);
    expect(tried).toEqual(["openrouter/x-ai/grok-4"]);
  });

  it("strict: 'route all traffic' does not rewrite a pinned API brain onto the CLI chain", async () => {
    const tried: string[] = [];
    const res = await runWithModelFallback({
      cfg: ownerCfg(true),
      provider: "openrouter",
      model: "x-ai/grok-4",
      sessionKey: "agent:main:voicecall-owner:local:call-1",
      strict: true,
      run: async (p, m) => {
        tried.push(`${p}/${m}`);
        return "ok";
      },
    });
    expect(tried).toEqual(["openrouter/x-ai/grok-4"]);
    expect(res.provider).toBe("openrouter");
  });

  it("strict: a retired model is not self-healed onto another one", async () => {
    const tried: string[] = [];
    const heal = vi.fn(() => [{ provider: "anthropic", model: "claude-sonnet-5-5" }]);
    await expect(
      runWithModelFallback({
        cfg: ownerCfg(),
        provider: "openai",
        model: "gpt-retired",
        strict: true,
        resolveHealCandidates: heal as never,
        run: async (p, m) => {
          tried.push(`${p}/${m}`);
          throw new FailoverError("model not found", { reason: "model_not_found" });
        },
      }),
    ).rejects.toThrow(/model not found/);
    expect(tried).toEqual(["openai/gpt-retired"]);
    expect(heal).not.toHaveBeenCalled();
  });

  it("strict: a working pinned brain answers normally", async () => {
    const res = await runWithModelFallback({
      cfg: ownerCfg(),
      provider: "grok-cli",
      model: "default",
      strict: true,
      run: async () => "grok says hi",
    });
    expect(res).toMatchObject({ result: "grok says hi", provider: "grok-cli", model: "default" });
  });
});

/**
 * Matrix: every subscription CLI as the picked brain (voice brain / chat
 * thread pinned via model-pin.ts). A failure stays on that CLI; success
 * answers from that CLI.
 */
describe("strict matrix: every CLI backend", () => {
  const CLIS = ["claude-cli", "codex-cli", "opencode-cli", "gemini-cli", "grok-cli"] as const;
  beforeEach(() =>
    setCliRoutingBinResolver((cmd) =>
      ["grok", "claude", "codex", "opencode", "gemini"].includes(cmd)
        ? `/usr/bin/${cmd}`
        : undefined,
    ),
  );
  for (const provider of CLIS) {
    const others = CLIS.filter((c) => c !== provider).map((c) => `${c}/default`);
    it(`${provider}: a failure never reaches another model`, async () => {
      const tried: string[] = [];
      await expect(
        runWithModelFallback({
          cfg: ownerCfg(true),
          provider,
          model: "default",
          sessionKey: "agent:main:main",
          fallbacksOverride: others,
          strict: true,
          run: async (p, m) => {
            tried.push(`${p}/${m}`);
            throw new FailoverError(`${provider} usage limit`, { reason: "rate_limit" });
          },
        }),
      ).rejects.toMatchObject({ reason: "rate_limit" });
      expect(tried).toEqual([`${provider}/default`]);
    });
    it(`${provider}: answers itself when it works`, async () => {
      const res = await runWithModelFallback({
        cfg: ownerCfg(true),
        provider,
        model: "default",
        sessionKey: "agent:main:main",
        fallbacksOverride: others,
        strict: true,
        run: async (p) => `from ${p}`,
      });
      expect(res).toMatchObject({ provider, result: `from ${provider}` });
    });
  }
});
