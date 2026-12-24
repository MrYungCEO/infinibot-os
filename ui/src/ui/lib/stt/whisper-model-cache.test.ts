import { describe, expect, it } from "vitest";

import { clearWhisperCache, DownloadProgress, filesForModel, isModelComplete, TRANSFORMERS_CACHE, whisperCacheStatus } from "./whisper-model-cache";
import { WhisperClient } from "./whisper-client";

const HF = "https://huggingface.co";
const tinyFiles = [
  `${HF}/onnx-community/whisper-tiny/resolve/main/config.json`,
  `${HF}/onnx-community/whisper-tiny/resolve/main/generation_config.json`,
  `${HF}/onnx-community/whisper-tiny/resolve/main/onnx/encoder_model_quantized.onnx`,
  `${HF}/onnx-community/whisper-tiny/resolve/main/onnx/decoder_model_merged_quantized.onnx`,
];

function fakeCaches(urls: string[]) {
  const store = new Set(urls);
  const opened: string[] = [];
  return {
    opened,
    store,
    open: async (name: string) => {
      opened.push(name);
      return {
        keys: async () => [...store].map((url) => ({ url })),
        delete: async (r: { url: string } | string) => store.delete(typeof r === "string" ? r : r.url),
      };
    },
  };
}

describe("on-device model cache", () => {
  it("finds a model's files by id and not its siblings", () => {
    const all = [...tinyFiles, `${HF}/onnx-community/whisper-base/resolve/main/config.json`];
    expect(filesForModel(all, "onnx-community/whisper-tiny")).toHaveLength(4);
    expect(filesForModel(all, "onnx-community/whisper-base")).toHaveLength(1);
  });
  it("complete = config + encoder + decoder weights", () => {
    expect(isModelComplete(tinyFiles)).toBe(true);
    expect(isModelComplete(tinyFiles.slice(0, 3))).toBe(false);
    expect(isModelComplete([])).toBe(false);
  });
  it("reports cached / not cached from Cache Storage", async () => {
    const c = fakeCaches(tinyFiles);
    expect(await whisperCacheStatus("tiny", c)).toMatchObject({ cached: true, files: 4 });
    expect(await whisperCacheStatus("base", c)).toMatchObject({ cached: false, files: 0 });
    expect(c.opened[0]).toBe(TRANSFORMERS_CACHE);
  });
  it("no Cache Storage (old browser / tests) = not cached, never throws", async () => {
    expect(await whisperCacheStatus("tiny", null)).toMatchObject({ cached: false });
  });
  it("clearing removes only that model", async () => {
    const other = `${HF}/onnx-community/whisper-base/resolve/main/config.json`;
    const c = fakeCaches([...tinyFiles, other]);
    expect(await clearWhisperCache("tiny", c)).toBe(4);
    expect([...c.store]).toEqual([other]);
  });
});

describe("download progress", () => {
  it("sums bytes across files", () => {
    const p = new DownloadProgress();
    expect(p.fraction).toBeNull();
    p.update({ status: "initiate", file: "a.onnx" });
    p.update({ status: "progress", file: "a.onnx", loaded: 50, total: 100 });
    p.update({ status: "progress", file: "b.onnx", loaded: 0, total: 300 });
    expect(p.fraction).toBeCloseTo(50 / 400);
    p.update({ status: "done", file: "a.onnx" });
    p.update({ status: "progress", file: "b.onnx", loaded: 300, total: 300 });
    expect(p.fraction).toBe(1);
  });
});

describe("WhisperClient (shared worker)", () => {
  function fakeWorker() {
    const sent: Array<Record<string, unknown>> = [];
    const w = {
      sent,
      onmessage: null as ((e: MessageEvent) => void) | null,
      onerror: null as ((e: ErrorEvent) => void) | null,
      postMessage: (m: Record<string, unknown>) => void sent.push(m),
      terminate: () => undefined,
      emit: (data: Record<string, unknown>) => w.onmessage?.({ data } as MessageEvent),
    };
    return w;
  }

  it("shows download progress, then ready; a second load is instant", async () => {
    const w = fakeWorker();
    const c = new WhisperClient(() => w);
    const phases: string[] = [];
    c.subscribe((s) => phases.push(`${s.phase}:${s.fraction ?? "-"}`));
    const ready = c.load("tiny", "wasm");
    expect(w.sent[0]).toEqual({ type: "load", size: "tiny", device: "wasm" });
    w.emit({ type: "progress", ev: { status: "progress", file: "enc.onnx", loaded: 10 * 1024 * 1024, total: 40 * 1024 * 1024 } });
    expect(c.state).toMatchObject({ phase: "downloading", loadedMb: 10, totalMb: 40 });
    w.emit({ type: "progress", ev: { status: "done", file: "enc.onnx" } });
    expect(c.state.phase).toBe("loading");
    w.emit({ type: "ready", device: "wasm", ms: 1234 });
    await ready;
    expect(c.state).toMatchObject({ phase: "ready", device: "wasm", loadMs: 1234 });
    await c.load("tiny", "wasm");
    expect(w.sent).toHaveLength(1);
    expect(phases.some((p) => p.startsWith("downloading:0.25"))).toBe(true);
  });

  it("records a WebGPU → WASM fallback", () => {
    const w = fakeWorker();
    const c = new WhisperClient(() => w);
    void c.load("base", "webgpu");
    w.emit({ type: "progress", ev: { status: "fallback", message: "no shader-f16" } });
    expect(c.state.device).toBe("wasm");
  });

  it("transcribe resolves by id; a load error rejects waiters", async () => {
    const w = fakeWorker();
    const c = new WhisperClient(() => w);
    const p = c.transcribe(new Float32Array(16000));
    const id = (w.sent[0] as { id: number }).id;
    w.emit({ type: "result", id, text: " hello " });
    expect(await p).toBe(" hello ");
    const ready = c.load("tiny", "wasm");
    w.emit({ type: "error", message: "network error" });
    await expect(ready).rejects.toThrow(/network/);
    expect(c.state.phase).toBe("error");
  });
});
