import { describe, expect, it } from "vitest";
import {
  CLAUDE_CLI_DEFAULT_MODEL,
  cliBackendForProvider,
  cliModelCatalog,
  cliModelCatalogEntry,
  resolveCliTurnModel,
} from "./cli-model-catalog.js";
import { CLI_ROUTING_PROVIDERS } from "./cli-routing.js";

const files: Record<string, string> = {
  "/h/.codex/models_cache.json": JSON.stringify({
    models: [
      { slug: "gpt-5.5", display_name: "GPT-5.5", visibility: "list" },
      { slug: "gpt-5.5-hidden", visibility: "hide" },
      { slug: "codex-auto-review", visibility: "list" },
    ],
  }),
  "/h/.grok/models_cache.json": JSON.stringify({
    models: {
      "grok-build": { info: { id: "grok-build", name: "Grok Build" } },
      "grok-4.6": { info: {} },
    },
  }),
};
const deps = {
  home: "/h",
  readFile: (f: string) => {
    if (!(f in files)) throw new Error("ENOENT");
    return files[f];
  },
};
const noCache = {
  home: "/none",
  readFile: () => {
    throw new Error("ENOENT");
  },
};

describe("cli-model-catalog", () => {
  it("Claude Code defaults to Opus 5.6 everywhere", () => {
    expect(CLAUDE_CLI_DEFAULT_MODEL).toBe("claude-opus-5-6");
    expect(cliModelCatalogEntry("claude-code", noCache).defaultModel).toBe("claude-opus-5-6");
    expect(CLI_ROUTING_PROVIDERS.find((p) => p.coderId === "claude-code")?.defaultModel).toBe(
      "claude-opus-5-6",
    );
    expect(resolveCliTurnModel("claude-code", null, noCache)).toEqual({
      model: "claude-opus-5-6",
      source: "default",
    });
  });

  it("each CLI lists its own models, merged with the CLI's cache", () => {
    const codex = cliModelCatalogEntry("codex", deps);
    expect(codex.models.map((m) => m.id)).toEqual(["gpt-5.5"]);
    expect(codex.defaultModel).toBe("gpt-5.5");
    expect(codex.source).toBe("cli-cache");
    const grok = cliModelCatalogEntry("grok", deps);
    expect(grok.models).toEqual([
      { id: "grok-build", label: "Grok Build" },
      { id: "grok-4.6", label: "grok-4.6" },
      { id: "grok-4.7", label: "Grok 4.7" },
    ]);
    expect(grok.defaultModel).toBeNull();
    expect(cliModelCatalog(deps).map((e) => e.backend)).toEqual([
      "claude-code",
      "codex",
      "opencode",
      "gemini",
      "grok",
    ]);
  });

  it("a pick for one backend is used; no pick = that backend's default, never another's", () => {
    expect(resolveCliTurnModel("grok", "grok-4.6", deps)).toEqual({
      model: "grok-4.6",
      source: "picked",
    });
    expect(resolveCliTurnModel("grok", "", deps)).toEqual({ model: null, source: "cli-default" });
    expect(resolveCliTurnModel("gemini", undefined, noCache).model).toBeNull();
  });

  it("maps routing provider ids to backends", () => {
    expect(cliBackendForProvider("claude-cli")).toBe("claude-code");
    expect(cliBackendForProvider("grok-cli")).toBe("grok");
    expect(cliBackendForProvider("codex-cli")).toBe("codex");
    expect(cliBackendForProvider("anthropic")).toBeNull();
  });
});
