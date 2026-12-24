import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  cachedCliModels,
  cliModelEntry,
  effectiveCliModel,
  loadCliModels,
  parseCliModels,
  resetCliModelsCacheForTest,
} from "./cli-models";

describe("cli-models (UI)", () => {
  beforeEach(() => resetCliModelsCacheForTest());

  it("built-in Claude Code default is Opus 5.6", () => {
    expect(cliModelEntry("claude-code").defaultModel).toBe("claude-opus-5-6");
    expect(effectiveCliModel("claude-code", null)).toEqual({ id: "claude-opus-5-6", label: "Claude Opus 5.6", picked: false });
  });

  it("parses the gateway catalogue and drops unknown backends", () => {
    const parsed = parseCliModels({
      backends: [
        { backend: "grok", defaultModel: null, defaultLabel: "Grok Build default", models: [{ id: "grok-4.6", label: "Grok 4.6" }], source: "cli-cache" },
        { backend: "nope", models: [] },
      ],
    });
    expect(Object.keys(parsed)).toEqual(["grok"]);
    expect(effectiveCliModel("grok", "grok-4.6", parsed)).toEqual({ id: "grok-4.6", label: "Grok 4.6", picked: true });
    expect(effectiveCliModel("grok", null, parsed).label).toBe("Grok Build default");
  });

  it("loads once and caches; an older gateway gives built-ins", async () => {
    const request = vi.fn().mockResolvedValue({ backends: [{ backend: "codex", defaultModel: "gpt-5.5", models: [{ id: "gpt-5.5" }] }] });
    await loadCliModels({ request });
    await loadCliModels({ request });
    expect(request).toHaveBeenCalledTimes(1);
    expect(cachedCliModels().codex?.defaultModel).toBe("gpt-5.5");
    resetCliModelsCacheForTest();
    expect(await loadCliModels({ request: vi.fn().mockRejectedValue(new Error("unknown method")) })).toEqual({});
    expect(cliModelEntry("gemini", {}).models.length).toBeGreaterThan(0);
  });
});
