/// <reference lib="webworker" />
/**
 * On-device Whisper in a Web Worker (transformers.js + onnxruntime-web).
 * Keeps the 20 MB runtime and the model off the main thread so typing and
 * scrolling stay smooth while it loads or transcribes.
 *
 *   main → {type:"load", size, device, wasmPaths}
 *   main ← {type:"progress", ev} … {type:"ready", device, ms}
 *   main → {type:"transcribe", id, audio(Float32 16 kHz), language}
 *   main ← {type:"result", id, text, ms} | {type:"error", id?, message}
 */
import { env, pipeline } from "@huggingface/transformers";

import ortMjs from "ib-transformers-dist/ort-wasm-simd-threaded.jsep.mjs?url";
import ortWasm from "ib-transformers-dist/ort-wasm-simd-threaded.jsep.wasm?url";

import { transcribeGuarded, type AsrPipeline } from "./whisper-decode.js";
import { WHISPER_MODELS, whisperDtype, type WhisperDevice, type WhisperSize } from "./stt-engines.js";


const scope = self as unknown as DedicatedWorkerGlobalScope;

env.allowLocalModels = false;
env.useBrowserCache = true;
// Self-hosted runtime (same origin as the app): no CDN dependency.
const onnx = env.backends.onnx as unknown as { wasm: { wasmPaths: unknown; proxy?: boolean } };
onnx.wasm.wasmPaths = { mjs: new URL(ortMjs, scope.location.href).href, wasm: new URL(ortWasm, scope.location.href).href };

let asr: AsrPipeline | null = null;
let loaded: { size: WhisperSize; device: WhisperDevice } | null = null;
let loading: Promise<void> | null = null;

async function build(size: WhisperSize, device: WhisperDevice): Promise<AsrPipeline> {
  const make = pipeline as unknown as (task: string, model: string, opts: Record<string, unknown>) => Promise<AsrPipeline>;
  return make("automatic-speech-recognition", WHISPER_MODELS[size].id, {
    device,
    dtype: whisperDtype(device),
    progress_callback: (ev: unknown) => scope.postMessage({ type: "progress", ev }),
  });
}

async function load(size: WhisperSize, device: WhisperDevice): Promise<void> {
  if (loaded && loaded.size === size && asr) return;
  const started = performance.now();
  try {
    asr = await build(size, device);
    loaded = { size, device };
  } catch (err) {
    if (device !== "webgpu") throw err;
    // Some GPUs/drivers expose WebGPU but fail the shaders: run on WASM instead.
    scope.postMessage({ type: "progress", ev: { status: "fallback", message: String((err as Error)?.message ?? err) } });
    asr = await build(size, "wasm");
    loaded = { size, device: "wasm" };
  }
  // Warm-up pass: the first real utterance then runs at full speed.
  try {
    await asr(new Float32Array(16000), { chunk_length_s: 30 });
  } catch {
    /* warm-up is best effort */
  }
  scope.postMessage({ type: "ready", device: loaded.device, size, ms: Math.round(performance.now() - started) });
}

scope.onmessage = async (e: MessageEvent) => {
  const msg = e.data as
    | { type: "load"; size: WhisperSize; device: WhisperDevice }
    | { type: "transcribe"; id: number; audio: Float32Array; language?: string; partial?: boolean };
  if (msg.type === "load") {
    loading = load(msg.size, msg.device).catch((err) => {
      loading = null;
      scope.postMessage({ type: "error", message: String((err as Error)?.message ?? err) });
    });
    return;
  }
  if (msg.type === "transcribe") {
    try {
      if (loading) await loading;
      if (!asr) throw new Error("the speech model isn't loaded");
      const started = performance.now();
      const { text, stats } = await transcribeGuarded(asr, msg.audio, msg.language);
      if (stats.retries || stats.trimmed) console.info("[stt-guard] on-device whisper", stats);
      scope.postMessage({ type: "result", id: msg.id, text, partial: msg.partial === true, ms: Math.round(performance.now() - started), guard: stats });
    } catch (err) {
      scope.postMessage({ type: "error", id: msg.id, message: String((err as Error)?.message ?? err) });
    }
  }
};
