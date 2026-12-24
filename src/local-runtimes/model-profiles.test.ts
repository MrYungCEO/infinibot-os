import { describe, expect, it } from "vitest";
import {
  mergeOverProfile,
  SHIPPED_PROFILES,
  shippedProfile,
  shippedServerContext,
} from "./model-profiles.js";
import { engineCapabilities, sanitizeSettings } from "./model-params.js";

describe("shipped model profiles", () => {
  it("keys by engine and ignores :latest", () => {
    const id = "huihui_ai/Qwen3.8-abliterated";
    expect(shippedProfile("ollama", `${id}:latest`)).toEqual(shippedProfile("ollama", id));
    expect(shippedProfile("openai", id)).toEqual({});
  });

  it("gives an unknown Ollama brain room for the agent prompt, but not OCR or embedders", () => {
    expect(shippedProfile("ollama", "someone/new-model").load?.contextLength).toBeGreaterThan(
      33_320,
    );
    expect(shippedProfile("ollama", "glm-ocr")).toEqual({});
    expect(shippedProfile("ollama", "nomic-embed-text")).toEqual({});
  });

  it("every shipped value is one its engine honours", () => {
    for (const p of SHIPPED_PROFILES) {
      expect(sanitizeSettings(p.settings, p.engine)).toEqual(p.settings);
      expect(engineCapabilities(p.engine).length).toBeGreaterThan(0);
    }
  });

  it("saved values win field by field", () => {
    const merged = mergeOverProfile(
      { load: { contextLength: 65_536, keepAlive: "30m" }, inference: { thinking: "off" } },
      { load: { contextLength: 98_304 } },
    );
    expect(merged).toEqual({
      load: { contextLength: 98_304, keepAlive: "30m" },
      inference: { thinking: "off" },
    });
  });
});

describe("context follows the server's KV cache", () => {
  const id = "huihui_ai/Qwen3.8-abliterated:latest";
  it("f16 KV: 65536, the largest measured with GPU headroom", () => {
    expect(shippedProfile("ollama", id, { kvCacheType: "f16" }).load).toEqual({
      contextLength: 65_536,
      batchSize: 2048,
      keepAlive: "30m",
    });
  });
  it("q8_0 KV: 131072 (measured 100% GPU); other fields kept", () => {
    const p = shippedProfile("ollama", id, { kvCacheType: "q8_0" });
    expect(p.load?.contextLength).toBe(131_072);
    expect(p.inference?.thinking).toBe("off");
    expect(SHIPPED_PROFILES[0]?.settings.load?.contextLength).toBe(65_536); // not mutated
  });
  it("a saved context still wins over the q8 value", () => {
    const merged = mergeOverProfile(shippedProfile("ollama", id, { kvCacheType: "q8_0" }), {
      load: { contextLength: 81_920 },
    });
    expect(merged.load?.contextLength).toBe(81_920);
  });
  it("unmeasured models don't jump on q8", () => {
    expect(shippedProfile("ollama", "x/y", { kvCacheType: "q8_0" }).load?.contextLength).toBe(
      49_152,
    );
  });
});

describe("local compaction budget", () => {
  it("leaves the slim local prompt plenty of room in the f16 window", () => {
    const window = shippedProfile("ollama", "huihui_ai/Qwen3.8-abliterated", {
      kvCacheType: "f16",
    }).load?.contextLength;
    const reserve = 4096;
    // Slim local prompt measured ~20k tokens (docs/evidence/local-ctx-1104).
    expect((window ?? 0) - reserve).toBeGreaterThan(20_000 + 30_000);
  });
});

describe("llama.cpp profiles", () => {
  it("ships qwen3.8-27b for the llamacpp engine only, with a 131072 server context", () => {
    expect(shippedProfile("llamacpp", "qwen3.8-27b")).toEqual({ inference: { thinking: "off" } });
    expect(shippedServerContext("llamacpp", "qwen3.8-27b")).toBe(131_072);
    // the vLLM brain with the same id keeps its own (empty) profile
    expect(shippedProfile("vllm", "qwen3.8-27b")).toEqual({});
    expect(shippedServerContext("ollama", "huihui_ai/Qwen3.8-abliterated")).toBeUndefined();
  });

  it("131k leaves room for the 33.3k agent prompt plus long history", () => {
    for (const id of ["qwen3.8-27b", "qwen3.6-35b-a3b"]) {
      expect((shippedServerContext("llamacpp", id) ?? 0) - 4096).toBeGreaterThan(33_320 + 80_000);
    }
  });

  it("llama.cpp load options restart the unit (env drop-in), samplers stay per request", () => {
    const caps = Object.fromEntries(engineCapabilities("llamacpp").map((c) => [c.key, c]));
    expect(caps.contextLength.supported).toBe(true);
    expect(caps.contextLength.applies).toBe("restart");
    expect(caps.gpuMemoryFraction.supported).toBe(false);
    expect(caps.topK.unsupportedReason).toBeUndefined();
    expect(
      sanitizeSettings({ load: { contextLength: 4096 }, inference: { topK: 20 } }, "llamacpp"),
    ).toEqual({
      load: { contextLength: 4096 },
      inference: { topK: 20 },
    });
  });
});
