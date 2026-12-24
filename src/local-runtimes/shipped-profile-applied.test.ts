import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  getModelSettings,
  getSavedModelSettings,
  ollamaLoadProfile,
  resetModelSettings,
  setModelSettings,
} from "./model-settings-store.js";
import { toOllamaRequest } from "./model-params.js";

const MODEL = "huihui_ai/Qwen3.8-abliterated:latest";
const saved = process.env.INFINIBOT_STATE_DIR;
let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ib-profile-"));
  process.env.INFINIBOT_STATE_DIR = dir;
});
afterEach(() => {
  if (saved === undefined) delete process.env.INFINIBOT_STATE_DIR;
  else process.env.INFINIBOT_STATE_DIR = saved;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("picking a model gets its shipped profile", () => {
  it("reaches the wire with nothing saved", () => {
    expect(getSavedModelSettings("ollama", MODEL)).toEqual({});
    expect(ollamaLoadProfile("ollama", MODEL)).toEqual({ num_ctx: 65_536, num_batch: 2048 });
    const req = toOllamaRequest(getModelSettings("ollama", MODEL));
    expect(req.options).toMatchObject({ num_ctx: 65_536, num_batch: 2048 });
    expect(req.keepAlive).toBe("30m");
    expect(getModelSettings("ollama", MODEL).inference?.thinking).toBe("off");
  });

  it("is keyed per engine: the same id on another engine gets none of it", () => {
    expect(getModelSettings("my-server", MODEL, "openai")).toEqual({});
  });

  it("a saved value wins for that field only, and reset returns to shipped", () => {
    setModelSettings("ollama", MODEL, "ollama", { load: { contextLength: 98_304 } });
    expect(ollamaLoadProfile("ollama", MODEL)).toEqual({ num_ctx: 98_304, num_batch: 2048 });
    // The same saved value reaches the native request (num_ctx).
    expect(toOllamaRequest(getModelSettings("ollama", MODEL)).options.num_ctx).toBe(98_304);
    resetModelSettings("ollama", MODEL);
    expect(ollamaLoadProfile("ollama", MODEL).num_ctx).toBe(65_536);
  });
});
