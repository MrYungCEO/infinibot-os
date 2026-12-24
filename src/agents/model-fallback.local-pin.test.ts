import { describe, expect, it } from "vitest";
import type { InfinibotConfig } from "../config/config.js";
import { FailoverError } from "./failover-error.js";
import { runWithModelFallback } from "./model-fallback.js";

function cfg(fallbackFromLocal?: boolean): InfinibotConfig {
  return {
    agents: {
      defaults: {
        model: {
          primary: "llamacpp-qwen4/qwen4",
          fallbacks: ["openai/gpt-x"],
          ollamaSafetyNet: false,
        },
      },
    },
    localRuntimes: {
      ...(fallbackFromLocal !== undefined ? { fallbackFromLocal } : {}),
      runtimes: {
        "llamacpp-qwen4": {
          kind: "systemd",
          unit: "llamacpp-qwen4.service",
          baseUrl: "http://127.0.0.1:8092/v1",
          providers: ["llamacpp-qwen4"],
          models: ["qwen4"],
        },
      },
    },
  } as unknown as InfinibotConfig;
}

describe("local-pinned runs don't churn through fallbacks", () => {
  it("stays on the local model by default (no cloud/CLI attempts)", async () => {
    const tried: string[] = [];
    await expect(
      runWithModelFallback({
        cfg: cfg(),
        provider: "llamacpp-qwen4",
        model: "qwen4",
        run: async (p, m) => {
          tried.push(`${p}/${m}`);
          throw new FailoverError("not enough VRAM", { reason: "timeout", provider: p, model: m });
        },
      }),
    ).rejects.toThrow(/not enough VRAM/);
    expect(tried).toEqual(["llamacpp-qwen4/qwen4"]);
  });

  it("falls back only when the owner enabled fallbackFromLocal", async () => {
    const tried: string[] = [];
    const res = await runWithModelFallback({
      cfg: cfg(true),
      provider: "llamacpp-qwen4",
      model: "qwen4",
      runId: "r1",
      run: async (p, m) => {
        tried.push(`${p}/${m}`);
        if (p === "llamacpp-qwen4")
          throw new FailoverError("down", { reason: "timeout", provider: p, model: m });
        return "ok";
      },
    });
    expect(tried).toEqual(["llamacpp-qwen4/qwen4", "openai/gpt-x"]);
    expect(res.result).toBe("ok");
  });
});
