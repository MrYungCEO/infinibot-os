import { describe, expect, it } from "vitest";
import { agentModelChoices } from "./agents-management";

describe("agentModelChoices", () => {
  const providers = {
    "llamacpp-local": { baseUrl: "http://127.0.0.1:8090/v1", api: "openai-completions", models: [{ id: "qwen3.8-27b", name: "Qwen3.8 27B" }] },
    "llamacpp-worker": { baseUrl: "http://127.0.0.1:8091/v1", api: "openai-completions", models: [{ id: "qwen3.6-35b-a3b" }] },
    legacy: { models: { "old-model": {} } },
  };

  it("uses model ids from provider arrays (not array indexes)", () => {
    const out = agentModelChoices(providers);
    expect(out["llamacpp-local"]).toEqual(["qwen3.8-27b"]);
    expect(out["llamacpp-worker"]).toEqual(["qwen3.6-35b-a3b"]);
    expect(out.legacy).toEqual(["old-model"]);
  });

  it("adds allowed / pinned catalog models without duplicates", () => {
    const out = agentModelChoices(providers, {
      models: [
        { id: "qwen3.8-27b", provider: "llamacpp-local", allowed: true, pinned: true },
        { id: "huihui_ai/Qwen3.8-abliterated:latest", provider: "ollama", allowed: true, pinned: true },
        { id: "gpt-oss:20b", provider: "ollama-cloud", allowed: false },
      ],
    });
    expect(out["llamacpp-local"]).toEqual(["qwen3.8-27b"]);
    expect(out.ollama).toEqual(["huihui_ai/Qwen3.8-abliterated:latest"]);
    expect(out["ollama-cloud"]).toBeUndefined();
  });
});
