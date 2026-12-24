import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { InfinibotConfig } from "../config/config.js";
import { getModelSettings, setModelSettings } from "./model-settings-store.js";
import { toOllamaRequest } from "./model-params.js";
import { localContextOverride, resolveLocalRunControls } from "./runtime.js";

/**
 * One saved contextLength must drive both ends of a local run: the agent's
 * context budget (run.ts sets model.contextWindow from localContextOverride)
 * and the num_ctx Ollama loads with (run-controls → toOllamaRequest).
 */
const MODEL = "huihui_ai/Qwen3.8-abliterated:latest";
const cfg = {
  models: { providers: { ollama: { baseUrl: "http://127.0.0.1:11434/v1", models: [] } } },
} as unknown as InfinibotConfig;
const savedDir = process.env.INFINIBOT_STATE_DIR;
let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ib-ctx-e2e-"));
  process.env.INFINIBOT_STATE_DIR = dir;
});
afterEach(() => {
  if (savedDir === undefined) delete process.env.INFINIBOT_STATE_DIR;
  else process.env.INFINIBOT_STATE_DIR = savedDir;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("saved local context reaches the run budget and the Ollama request", () => {
  it("shipped profile with nothing saved", () => {
    expect(localContextOverride(cfg, "ollama", MODEL)).toBe(65_536);
    const local = resolveLocalRunControls({
      cfg,
      provider: "ollama",
      modelId: MODEL,
      baseUrl: "http://127.0.0.1:11434/v1",
    });
    expect(local).not.toBeNull();
    expect(toOllamaRequest(local!.settings).options.num_ctx).toBe(65_536);
  });

  it("saved 98304 → budget 98304 and num_ctx 98304", () => {
    setModelSettings("ollama", MODEL, "ollama", { load: { contextLength: 98_304 } });
    expect(getModelSettings("ollama", MODEL).load?.contextLength).toBe(98_304);
    expect(localContextOverride(cfg, "ollama", MODEL)).toBe(98_304);
    const local = resolveLocalRunControls({
      cfg,
      provider: "ollama",
      modelId: MODEL,
      baseUrl: "http://127.0.0.1:11434/v1",
    });
    expect(toOllamaRequest(local!.settings).options.num_ctx).toBe(98_304);
  });
});
