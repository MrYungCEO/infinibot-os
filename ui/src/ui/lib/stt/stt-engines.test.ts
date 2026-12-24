import { describe, expect, it } from "vitest";

import {
  autoEngine,
  cleanTranscript,
  engineChain,
  micErrorCode,
  pickWhisperDevice,
  pickWhisperSize,
  runBrowserAlongside,
  sttFailureText,
  whisperDtype,
  type SttCaps,
} from "./stt-engines";
import { DEFAULT_STT_PREFS, loadSttPrefs, normalizeSttPrefs, saveSttPrefs, STT_PREFS_KEY } from "./stt-prefs";

const desktop: SttCaps = {
  mic: true,
  wasm: true,
  webgpu: true,
  speechRecognition: true,
  deviceMemoryGb: 8,
  mobile: false,
  saveData: false,
};

describe("engine chain (selection + fallback)", () => {
  it("auto = on-device Whisper, then browser speech, then the server", () => {
    expect(engineChain("auto", desktop)).toEqual(["whisper-local", "browser", "gateway"]);
  });
  it("auto on a self-hosted InfiniBot = its own full-size Whisper first, tiny/base only as fallback", () => {
    const local = { ...desktop, serverStt: true };
    expect(engineChain("auto", local)).toEqual(["gateway", "whisper-local", "browser"]);
    expect(autoEngine(local)).toBe("gateway");
    expect(autoEngine(desktop)).toBe("whisper-local");
    // An explicit on-device pick is still honoured.
    expect(engineChain("whisper-local", local)[0]).toBe("whisper-local");
  });
  it("an explicit browser pick still falls back to Whisper and the server", () => {
    expect(engineChain("browser", desktop)).toEqual(["browser", "whisper-local", "gateway"]);
  });
  it("a server pick tries the server first", () => {
    expect(engineChain("gateway", desktop)[0]).toBe("gateway");
  });
  it("drops engines the device lacks (Firefox: no Web Speech)", () => {
    expect(engineChain("auto", { ...desktop, speechRecognition: false })).toEqual(["whisper-local", "gateway"]);
    expect(engineChain("browser", { ...desktop, speechRecognition: false })).toEqual(["whisper-local", "gateway"]);
  });
  it("no WebAssembly: browser speech then server", () => {
    expect(engineChain("auto", { ...desktop, wasm: false })).toEqual(["browser", "gateway"]);
  });
  it("no microphone API: nothing to run", () => {
    expect(engineChain("auto", { ...desktop, mic: false })).toEqual([]);
  });
  it("browser speech listens alongside only while the model isn't ready, or when it's the primary", () => {
    expect(runBrowserAlongside(["whisper-local", "browser", "gateway"], false)).toBe(true);
    expect(runBrowserAlongside(["whisper-local", "browser", "gateway"], true)).toBe(false);
    expect(runBrowserAlongside(["browser", "whisper-local"], true)).toBe(true);
    expect(runBrowserAlongside(["whisper-local", "gateway"], false)).toBe(false);
    expect(runBrowserAlongside(["gateway", "whisper-local", "browser"], false)).toBe(false);
  });
});

describe("model size + device by capability", () => {
  it("desktop with a GPU gets base on WebGPU", () => {
    expect(pickWhisperSize("auto", desktop)).toBe("base");
    expect(pickWhisperDevice(desktop)).toBe("webgpu");
  });
  it("phones, data-saver, low memory and WASM-only get tiny", () => {
    expect(pickWhisperSize("auto", { ...desktop, mobile: true })).toBe("tiny");
    expect(pickWhisperSize("auto", { ...desktop, saveData: true })).toBe("tiny");
    expect(pickWhisperSize("auto", { ...desktop, deviceMemoryGb: 2 })).toBe("tiny");
    expect(pickWhisperSize("auto", { ...desktop, webgpu: false })).toBe("tiny");
    expect(pickWhisperDevice({ ...desktop, webgpu: false })).toBe("wasm");
  });
  it("unknown memory on a GPU desktop still gets base", () => {
    expect(pickWhisperSize("auto", { ...desktop, deviceMemoryGb: null })).toBe("base");
  });
  it("an explicit size wins", () => {
    expect(pickWhisperSize("base", { ...desktop, mobile: true })).toBe("base");
    expect(pickWhisperSize("tiny", desktop)).toBe("tiny");
  });
  it("WebGPU keeps an fp32 encoder; WASM is q8", () => {
    expect(whisperDtype("webgpu")).toEqual({ encoder_model: "fp32", decoder_model_merged: "q4" });
    expect(whisperDtype("wasm")).toBe("q8");
  });
});

describe("permission + error states", () => {
  it("maps getUserMedia errors", () => {
    expect(micErrorCode({ name: "NotAllowedError", message: "Permission denied" })).toBe("permission-denied");
    expect(micErrorCode({ name: "SecurityError" })).toBe("permission-denied");
    expect(micErrorCode({ name: "NotFoundError" })).toBe("no-device");
    expect(micErrorCode({ name: "NotReadableError" })).toBe("device-busy");
    expect(micErrorCode(new Error("boom"))).toBe("engine");
  });
  it("every failure has plain text, and the blocked mic explains how to allow it", () => {
    const denied = sttFailureText("permission-denied");
    expect(denied.message).toMatch(/blocked/);
    expect(denied.help).toMatch(/allow the microphone/);
    expect(sttFailureText("insecure").help).toMatch(/https/);
    for (const c of ["no-mic-api", "no-device", "device-busy", "too-short", "no-speech", "network", "engine"] as const) {
      expect(sttFailureText(c).message.length).toBeGreaterThan(5);
    }
  });
  it("silence markers are not a transcript", () => {
    expect(cleanTranscript(" [BLANK_AUDIO] ")).toBe("");
    expect(cleanTranscript("(music)")).toBe("");
    expect(cleanTranscript(" ... ")).toBe("");
    expect(cleanTranscript("  hello   there [BLANK_AUDIO]")).toBe("hello there");
    // The owner's voice-call loop (11-21): one sentence ×45, cut off mid-word.
    const unit = "It's a little bit more stylish than usual.";
    expect(cleanTranscript(`${Array(45).fill(unit).join(" ")} It's a little bi`)).toBe(unit);
    expect(cleanTranscript("Open the dashboard. Thank you for watching!")).toBe("Open the dashboard.");
    expect(cleanTranscript("No no no, not the old one.")).toBe("No no no, not the old one.");
  });
});

describe("prefs", () => {
  const mem = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
  };
  it("defaults to auto/auto", () => {
    expect(loadSttPrefs(mem())).toEqual(DEFAULT_STT_PREFS);
  });
  it("round-trips and rejects junk", () => {
    const s = mem();
    saveSttPrefs({ engine: "browser", modelSize: "base", language: "es" }, s);
    expect(loadSttPrefs(s)).toEqual({ engine: "browser", modelSize: "base", language: "es" });
    s.m.set(STT_PREFS_KEY, JSON.stringify({ engine: "livekit", modelSize: "huge", language: "<script>" }));
    expect(loadSttPrefs(s)).toEqual(DEFAULT_STT_PREFS);
    expect(normalizeSttPrefs(null)).toEqual(DEFAULT_STT_PREFS);
  });
});
