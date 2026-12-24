import { describe, expect, it } from "vitest";
import {
  applySystemPrompt,
  engineCapabilities,
  estimateMemoryMb,
  resolveThinking,
  sanitizeSettings,
  toOllamaLoadOptions,
  toOllamaRequest,
  toOpenAiPayload,
} from "./model-params.js";
import { parseOllamaDefaults } from "./model-catalog.js";
import { extractExecStart, readExecFlag, rewriteExecStart } from "./vllm-unit.js";

const FULL = {
  load: { contextLength: 16384, gpuLayers: 30, threads: 6, batchSize: 256, keepAlive: "1h" },
  inference: {
    temperature: 0.3,
    topP: 0.9,
    topK: 40,
    minP: 0.05,
    repeatPenalty: 1.1,
    presencePenalty: 0.2,
    frequencyPenalty: 0.1,
    seed: 7,
    maxTokens: 512,
    stop: ["END"],
  },
};

describe("capabilities", () => {
  it("marks what each engine can't honour", () => {
    const vllm = Object.fromEntries(engineCapabilities("vllm").map((p) => [p.key, p]));
    expect(vllm.gpuLayers?.supported).toBe(false);
    expect(vllm.threads?.supported).toBe(false);
    expect(vllm.keepAlive?.supported).toBe(false);
    expect(vllm.gpuLayers?.unsupportedReason).toBeTruthy();
    expect(vllm.topK?.supported).toBe(true);
    expect(vllm.contextLength?.applies).toBe("restart");
    const ollama = Object.fromEntries(engineCapabilities("ollama").map((p) => [p.key, p]));
    expect(ollama.gpuMemoryFraction?.supported).toBe(false);
    expect(ollama.contextLength?.applies).toBe("reload");
    const openai = Object.fromEntries(engineCapabilities("openai").map((p) => [p.key, p]));
    expect(openai.topK?.supported).toBe(false);
    expect(openai.temperature?.supported).toBe(true);
  });

  it("only Ollama carries the half-context note", () => {
    const hint = (e: "ollama" | "vllm") =>
      engineCapabilities(e).find((p) => p.key === "contextLength")?.hint;
    expect(hint("ollama")).toMatch(/half/);
    expect(hint("vllm")).not.toMatch(/half/);
  });

  it("thinking and max context follow the model", () => {
    const noThink = engineCapabilities("ollama", { thinking: false, maxContext: 8192 });
    expect(noThink.find((p) => p.key === "thinking")?.supported).toBe(false);
    expect(noThink.find((p) => p.key === "contextLength")?.max).toBe(8192);
  });
});

describe("sanitizeSettings", () => {
  it("drops options the engine ignores and clamps ranges", () => {
    const out = sanitizeSettings(
      { load: { gpuLayers: 10, contextLength: 99 }, inference: { temperature: 9, topK: "40" } },
      "vllm",
    );
    expect(out).toEqual({ load: { contextLength: 512 }, inference: { temperature: 2, topK: 40 } });
  });
  it("rejects junk", () => {
    expect(
      sanitizeSettings(
        { load: { keepAlive: "rm -rf" }, inference: { thinking: "maybe", seed: "x", stop: [] } },
        "ollama",
      ),
    ).toEqual({});
  });
  it("stop strings accept lines", () => {
    expect(sanitizeSettings({ inference: { stop: "a\n\nb" } }, "ollama").inference?.stop).toEqual([
      "a",
      "b",
    ]);
  });
});

describe("wire mapping", () => {
  it("Ollama gets native option names", () => {
    expect(toOllamaRequest(FULL)).toEqual({
      keepAlive: "1h",
      options: {
        num_ctx: 16384,
        num_gpu: 30,
        num_thread: 6,
        num_batch: 256,
        temperature: 0.3,
        top_p: 0.9,
        top_k: 40,
        min_p: 0.05,
        repeat_penalty: 1.1,
        presence_penalty: 0.2,
        frequency_penalty: 0.1,
        seed: 7,
        num_predict: 512,
        stop: ["END"],
      },
    });
  });
  it("an empty profile sends nothing, so every caller stays on the server default", () => {
    expect(toOllamaLoadOptions({})).toEqual({});
    expect(toOllamaRequest({}).options).toEqual({});
  });
  it("vLLM gets its own names and never Ollama's", () => {
    const p = toOpenAiPayload(FULL, "vllm");
    expect(p).toMatchObject({ top_k: 40, min_p: 0.05, repetition_penalty: 1.1, seed: 7 });
    expect(p).not.toHaveProperty("num_ctx");
    expect(p).not.toHaveProperty("repeat_penalty");
  });
  it("a generic OpenAI server gets only standard fields", () => {
    const p = toOpenAiPayload(FULL, "openai");
    expect(p).not.toHaveProperty("top_k");
    expect(p).toMatchObject({ temperature: 0.3, stop: ["END"] });
  });
  it("system prompt appends by default, replaces on request", () => {
    const i = { systemPrompt: "Be brief." };
    expect(applySystemPrompt("Base", { inference: i })).toBe("Base\n\nBe brief.");
    expect(applySystemPrompt("Base", { inference: { ...i, systemPromptMode: "replace" } })).toBe(
      "Be brief.",
    );
    expect(applySystemPrompt("Base", {})).toBe("Base");
  });
  it("thinking override beats the chat level", () => {
    expect(resolveThinking({ inference: { thinking: "off" } }, "high")).toBe(false);
    expect(resolveThinking({ inference: { thinking: "on" } }, "off")).toBe(true);
    expect(resolveThinking({}, "high")).toBe(true);
    expect(resolveThinking({}, "off")).toBe(false);
  });
});

describe("memory estimate", () => {
  const qwen = { fileBytes: 17_741_871_954, blockCount: 65, embeddingLength: 5120 };
  it("lands within 5% of the two loads measured on this host", () => {
    expect(estimateMemoryMb({ ...qwen, contextLength: 4096 })).toBeGreaterThan(18338 * 0.95);
    expect(estimateMemoryMb({ ...qwen, contextLength: 4096 })).toBeLessThan(18338 * 1.05);
    expect(estimateMemoryMb({ ...qwen, contextLength: 32768 })).toBeGreaterThan(20743 * 0.95);
    expect(estimateMemoryMb({ ...qwen, contextLength: 32768 })).toBeLessThan(20743 * 1.05);
  });
  it("won't guess without the model's sizes", () => {
    expect(estimateMemoryMb({ fileBytes: 1, contextLength: 4096 })).toBeNull();
  });
});

describe("Ollama defaults", () => {
  it("parses /api/show parameters", () => {
    expect(parseOllamaDefaults('top_p   0.95\ntop_k  20\nstop "x"\n')).toEqual({
      topP: 0.95,
      topK: 20,
    });
  });
});

describe("vLLM unit", () => {
  const UNIT = `[Service]
ExecStart=/venv/bin/vllm serve nvidia/X \\
    --max-model-len 98304 \\
    --gpu-memory-utilization 0.85
Restart=on-failure
`;
  it("joins continuation lines and takes the last ExecStart", () => {
    expect(extractExecStart(UNIT)).toBe(
      "/venv/bin/vllm serve nvidia/X --max-model-len 98304 --gpu-memory-utilization 0.85",
    );
    expect(extractExecStart(`${UNIT}\nExecStart=\nExecStart=/b`)).toBe("/b");
  });
  it("rewrites existing flags and adds missing ones", () => {
    const cmd = rewriteExecStart(extractExecStart(UNIT)!, {
      gpuMemoryFraction: 0.78,
      batchSize: 2048,
    });
    expect(readExecFlag(cmd, "--gpu-memory-utilization")).toBe(0.78);
    expect(readExecFlag(cmd, "--max-model-len")).toBe(98304);
    expect(cmd).toMatch(/--max-num-batched-tokens 2048$/);
  });
});
