/**
 * Speech-to-text engine choice — pure logic shared by every mic button.
 *
 *   on-device Whisper (free)   transformers.js in a Web Worker, WebGPU or WASM;
 *                              the model downloads once and is cached by the
 *                              browser. Audio never leaves the device.
 *   browser speech (free)      the Web Speech API — the browser's own speech
 *                              service (Chrome/Edge/Safari send audio to it).
 *   this InfiniBot (server)    POST /api/voice/stt — the gateway's engine: the
 *                              local whisper on a desktop, whisper.cpp tiny on a
 *                              cloud machine, or a provider key (Groq/OpenAI/
 *                              Deepgram) set in Setup › Voice.
 *
 * "auto" = on-device Whisper first; while its model is still downloading the
 * browser's speech service answers instantly (when there is one), then the
 * server. Nothing here touches the DOM, so it is unit-tested directly.
 */

import { formatGuardLog, guardTranscript } from "../../../../../src/shared/stt/transcript-guard.js";

export type SttEngineId = "whisper-local" | "browser" | "gateway";
export type SttEnginePref = "auto" | SttEngineId;
export type WhisperSize = "tiny" | "base";
export type WhisperSizePref = "auto" | WhisperSize;
export type WhisperDevice = "webgpu" | "wasm";

/** What this browser/device can do (filled by detectSttCaps in the browser). */
export interface SttCaps {
  /** getUserMedia + AudioContext exist (and the page is a secure context). */
  mic: boolean;
  /** WebAssembly + Worker: on-device Whisper can run at all. */
  wasm: boolean;
  /** navigator.gpu with an adapter: WebGPU inference. */
  webgpu: boolean;
  /** SpeechRecognition / webkitSpeechRecognition. */
  speechRecognition: boolean;
  /** navigator.deviceMemory in GB (Chrome only; null = unknown). */
  deviceMemoryGb: number | null;
  /** Phone/tablet (coarse pointer or a mobile UA). */
  mobile: boolean;
  /** navigator.connection.saveData. */
  saveData: boolean;
  /**
   * This InfiniBot runs its own full-size Whisper (a desktop/self-hosted gateway,
   * e.g. large-v3-turbo on the GPU), so "auto" sends audio there first. On-device
   * Whisper tiny/base is far less accurate and was silently answering every call
   * turn (2026-11-28). False on cloud builds (their server engine is tiny).
   */
  serverStt?: boolean;
}

export const ENGINE_LABEL: Record<SttEngineId, string> = {
  "whisper-local": "On-device Whisper",
  browser: "Browser speech",
  gateway: "This InfiniBot",
};

export const ENGINE_NOTE: Record<SttEngineId, string> = {
  "whisper-local": "Free · runs on this device · audio never leaves it",
  browser: "Free · uses your browser's speech service",
  gateway: "Runs on your InfiniBot (its own engine or your provider key)",
};

/** Hugging Face model ids (ONNX exports transformers.js loads). Multilingual on purpose. */
export const WHISPER_MODELS: Record<WhisperSize, { id: string; label: string; approxMb: Record<WhisperDevice, number> }> = {
  tiny: { id: "onnx-community/whisper-tiny", label: "Whisper tiny", approxMb: { webgpu: 80, wasm: 41 } },
  base: { id: "onnx-community/whisper-base", label: "Whisper base", approxMb: { webgpu: 150, wasm: 79 } },
};

/** Per-file precision: WebGPU keeps the encoder in fp32 (q-encoders lose accuracy on GPU); WASM uses q8. */
export function whisperDtype(device: WhisperDevice): Record<string, string> | string {
  return device === "webgpu" ? { encoder_model: "fp32", decoder_model_merged: "q4" } : "q8";
}

/** WebGPU when available, else WASM. */
export function pickWhisperDevice(caps: SttCaps): WhisperDevice {
  return caps.webgpu ? "webgpu" : "wasm";
}

/**
 * Model size for "auto": base only where it stays fast — a GPU, a desktop and
 * (when the browser says) at least 4 GB of memory. Phones, data-saver and
 * WASM-only devices get tiny.
 */
export function pickWhisperSize(pref: WhisperSizePref, caps: SttCaps): WhisperSize {
  if (pref === "tiny" || pref === "base") return pref;
  if (!caps.webgpu || caps.mobile || caps.saveData) return "tiny";
  if (caps.deviceMemoryGb !== null && caps.deviceMemoryGb < 4) return "tiny";
  return "base";
}

/** Can this engine run on this device at all? */
export function engineSupported(id: SttEngineId, caps: SttCaps): boolean {
  if (!caps.mic) return false;
  switch (id) {
    case "whisper-local":
      return caps.wasm;
    case "browser":
      return caps.speechRecognition;
    case "gateway":
      return true;
  }
}

/**
 * Ordered engines to try for one utterance. The first is the primary; the
 * rest are fallbacks when it fails. An explicit pick still falls back (a mic
 * should never be a dead end), but never to an engine the device lacks.
 */
export function engineChain(pref: SttEnginePref, caps: SttCaps): SttEngineId[] {
  const order: SttEngineId[] =
    pref === "auto" && caps.serverStt
      ? ["gateway", "whisper-local", "browser"]
      : pref === "auto" || pref === "whisper-local"
      ? ["whisper-local", "browser", "gateway"]
      : pref === "browser"
        ? ["browser", "whisper-local", "gateway"]
        : ["gateway", "whisper-local", "browser"];
  return order.filter((id) => engineSupported(id, caps));
}

/**
 * Should the browser's speech service listen alongside the recording? Yes when
 * it is the primary engine, or as the instant stand-in while on-device Whisper
 * is not loaded yet (first use: the model is still downloading).
 */
export function runBrowserAlongside(chain: SttEngineId[], whisperReady: boolean): boolean {
  if (!chain.includes("browser")) return false;
  if (chain[0] === "browser") return true;
  return chain[0] === "whisper-local" && !whisperReady;
}

export type SttFailureCode =
  | "no-mic-api"
  | "insecure"
  | "permission-denied"
  | "no-device"
  | "device-busy"
  | "too-short"
  | "no-speech"
  | "network"
  | "engine";

/** Plain-language error + what to do about it (shown under the mic). */
export function sttFailureText(code: SttFailureCode, detail?: string): { message: string; help?: string } {
  switch (code) {
    case "no-mic-api":
      return { message: "This browser can't record audio.", help: "Try Chrome, Edge, Safari or Firefox." };
    case "insecure":
      return { message: "The microphone needs a secure page.", help: "Open InfiniBot over https:// (or localhost)." };
    case "permission-denied":
      return {
        message: "Microphone access is blocked.",
        help: "Click the lock or camera icon in the address bar, allow the microphone, then try again.",
      };
    case "no-device":
      return { message: "No microphone was found.", help: "Plug one in or pick one in your system sound settings." };
    case "device-busy":
      return { message: "The microphone is in use by another app.", help: "Close the other app, then try again." };
    case "too-short":
      return { message: "Too short — hold the mic a little longer." };
    case "no-speech":
      return { message: "Didn't catch any words.", help: "Speak a bit closer to the mic." };
    case "network":
      return { message: "Couldn't reach the speech service.", help: detail };
    case "engine":
      return { message: detail ? `Speech-to-text failed: ${detail}` : "Speech-to-text failed." };
  }
}

/** Map a getUserMedia rejection to a failure code. */
export function micErrorCode(err: unknown): SttFailureCode {
  const name = (err as { name?: string } | null)?.name ?? "";
  const msg = String((err as { message?: string } | null)?.message ?? err);
  if (/NotAllowed|Security|denied|Permission/i.test(name + msg)) return "permission-denied";
  if (/NotFound|DevicesNotFound|Overconstrained/i.test(name)) return "no-device";
  if (/NotReadable|TrackStart|AbortError/i.test(name)) return "device-busy";
  return "engine";
}

/** Whisper/Web Speech sometimes emit only noise markers for silence: treat as no words. */
export function cleanTranscript(text: string): string {
  // Last line of defence for every engine (on-device Whisper, the gateway, the
  // browser recogniser): collapse repeat loops, drop sound tags and the classic
  // caption hallucinations ("Thank you for watching!"). See src/shared/stt.
  const r = guardTranscript(text);
  if (r.triggered) console.warn(formatGuardLog("ui", r));
  return r.text;
}

/** The engine "auto" resolves to on this device (what the settings call Recommended). */
export function autoEngine(caps: SttCaps): SttEngineId {
  return caps.serverStt ? "gateway" : "whisper-local";
}
