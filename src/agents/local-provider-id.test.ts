import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { InfinibotConfig } from "../config/config.js";
import { resolveAgentModelPrimary } from "./agent-scope.js";
import {
  isLocalModelRef,
  resolveCliRoutingDecision,
  setCliRoutingBinResolver,
} from "./cli-routing.js";
import { isLocalProviderId, isLocalProviderRef } from "./local-provider-id.js";

// Every CLI (including grok) "installed": a cloud rewrite would be possible for any non-local ref.
beforeEach(() => setCliRoutingBinResolver((cmd) => `/usr/bin/${cmd}`));
afterEach(() => setCliRoutingBinResolver(undefined));

const cfgFor = (model: string, extra: Record<string, unknown> = {}): InfinibotConfig =>
  ({
    agents: {
      defaults: { model: { primary: model, fallbacks: ["llamacpp-qwen4-dealign/qwen4"] } },
      list: [{ id: "main", default: true, model }],
    },
    cliRoutingEnabled: true,
    cliRouting: { order: ["grok-cli", "claude-cli", "codex-cli"] },
    models: {
      providers: {
        "basalt-qwen4": {
          baseUrl: "http://127.0.0.1:8095/v1",
          api: "openai-completions",
          models: [{ id: "qwen4-35b-a3b-nvfp4" }],
        },
      },
    },
    ...extra,
  }) as unknown as InfinibotConfig;

describe("basalt-* is a local provider in every route check", () => {
  it("names: basalt, basalt-<alias>, strata-*, llamacpp-* are local; hosted variants are not", () => {
    for (const id of [
      "basalt",
      "basalt-qwen4",
      "basalt-qwen4-35b-a3b-nvfp4",
      "strata-qwen4",
      "llamacpp-qwen4-dealign",
      "ollama",
    ])
      expect(isLocalProviderId(id)).toBe(true);
    for (const id of ["ollama-cloud", "grok-cli", "openrouter", "xai", "anthropic", "basaltcloud"])
      expect(isLocalProviderId(id)).toBe(false);
    expect(isLocalProviderRef("basalt-qwen4/qwen4-35b-a3b-nvfp4")).toBe(true);
    expect(isLocalProviderRef("grok-cli/default")).toBe(false);
  });

  it("cli-routing: an agent on basalt-qwen4 is never rewritten to grok-cli / a cloud model", () => {
    const ref = "basalt-qwen4/qwen4-35b-a3b-nvfp4";
    const cfg = cfgFor(ref);
    expect(isLocalModelRef(ref, cfg)).toBe(true);
    expect(resolveCliRoutingDecision({ cfg, agentId: "main", rawPrimary: ref })).toBeNull();
    expect(resolveAgentModelPrimary(cfg, "main")).toBe(ref);
  });

  it("cli-routing: a basalt ref is local even with no provider config (name alone)", () => {
    expect(isLocalModelRef("basalt-qwen4/qwen4")).toBe(true);
    expect(isLocalModelRef("basalt/qwen4")).toBe(true);
  });

  it("control: a cloud primary IS routed to the CLI order (so the test above is meaningful)", () => {
    const cfg = cfgFor("openrouter/qwen/qwen4");
    expect(resolveAgentModelPrimary(cfg, "main")).toMatch(/-cli\//);
  });
});
