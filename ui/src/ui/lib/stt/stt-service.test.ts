import { describe, expect, it, vi } from "vitest";

import type { Capture } from "./audio-capture";
import { encodeWav, resampleTo16k, rms } from "./audio-capture";
import type { SttCaps } from "./stt-engines";
import { SttError, SttSession, transcribeWavOnDevice, type SttDeps } from "./stt-service";
import type { SttPrefs } from "./stt-prefs";
import { WhisperClient } from "./whisper-client";

const caps: SttCaps = { mic: true, wasm: true, webgpu: false, speechRecognition: true, deviceMemoryGb: 8, mobile: false, saveData: false };

function fakeCapture(seconds = 2): Capture {
  return {
    level: 0.4,
    seconds,
    snapshot: () => new Float32Array(16000 * seconds),
    stop: () => new Float32Array(16000 * seconds),
    cancel: vi.fn(),
  };
}

/** A WhisperClient whose worker answers on demand. */
function whisper(opts: { ready: boolean; text?: string; fail?: string; slowDownload?: boolean }) {
  const c = new WhisperClient(() => ({
    onmessage: null,
    onerror: null,
    terminate: () => undefined,
    postMessage(m: { type: string; id?: number }) {
      queueMicrotask(() => {
        if (m.type === "load" && !opts.slowDownload) this.onmessage?.({ data: { type: "ready", device: "wasm", ms: 5 } } as MessageEvent);
        if (m.type === "transcribe")
          this.onmessage?.({
            data: opts.fail ? { type: "error", id: m.id, message: opts.fail } : { type: "result", id: m.id, text: opts.text ?? "hello from whisper" },
          } as MessageEvent);
      });
    },
  }));
  if (opts.ready) c.state = { ...c.state, phase: "ready", size: "tiny", device: "wasm" };
  return c;
}

function deps(over: Partial<Omit<SttDeps, "prefs">> & { prefs?: Partial<SttPrefs> } = {}): SttDeps {
  const { prefs, ...rest } = over;
  return {
    caps: () => caps,
    prefs: () => ({ engine: "auto", modelSize: "auto", language: "", ...prefs }),
    openCapture: async () => fakeCapture(),
    whisper: whisper({ ready: true }),
    listen: () => null,
    transcribeOnGateway: async () => "hello from the server",
    now: () => 0,
    setInterval: () => 1,
    clearInterval: () => undefined,
    ...rest,
  };
}

async function talk(s: SttSession) {
  await s.start();
  return s.stop();
}

describe("self-hosted InfiniBot (serverStt)", () => {
  it("auto sends the utterance to the server, not the loaded on-device tiny model", async () => {
    const w = whisper({ ready: true, text: "tiny guess" });
    const s = new SttSession(() => undefined, deps({ caps: () => ({ ...caps, serverStt: true }), whisper: w }));
    expect(await talk(s)).toBe("hello from the server");
  });
  it("call turns skip on-device Whisper even when it is loaded", async () => {
    const wav = encodeWav(new Float32Array(16000), 16000);
    const d = { caps: () => ({ ...caps, serverStt: true }), prefs: () => ({ engine: "auto" as const, modelSize: "auto" as const, language: "" }), whisper: whisper({ ready: true }) };
    expect(await transcribeWavOnDevice(wav, d)).toBeNull();
  });
});

describe("SttSession", () => {
  it("default: on-device Whisper transcribes", async () => {
    const s = new SttSession(() => undefined, deps());
    expect(await talk(s)).toBe("hello from whisper");
    expect(s.state).toMatchObject({ phase: "idle", engine: "whisper-local", engineLabel: "On-device Whisper" });
  });

  it("first use: browser speech answers instantly while the model downloads", async () => {
    const w = whisper({ ready: false, slowDownload: true });
    const listen = vi.fn(() => ({ stop: async () => "instant words", abort: () => undefined, error: null }));
    const s = new SttSession(() => undefined, deps({ whisper: w, listen }));
    expect(await talk(s)).toBe("instant words");
    expect(listen).toHaveBeenCalledOnce();
    expect(s.state.engine).toBe("browser");
  });

  it("first use without Web Speech waits for the model, then uses it", async () => {
    const w = whisper({ ready: false, text: "after download" });
    const s = new SttSession(() => undefined, deps({ whisper: w, caps: () => ({ ...caps, speechRecognition: false }) }));
    expect(await talk(s)).toBe("after download");
    expect(w.state.phase).toBe("ready");
  });

  it("Whisper fails → falls back to the server", async () => {
    const s = new SttSession(() => undefined, deps({ whisper: whisper({ ready: true, fail: "out of memory" }) }));
    expect(await talk(s)).toBe("hello from the server");
    expect(s.state.engine).toBe("gateway");
  });

  it("everything fails → a clear error, not a hang", async () => {
    const s = new SttSession(
      () => undefined,
      deps({
        caps: () => ({ ...caps, speechRecognition: false }),
        whisper: whisper({ ready: true, fail: "x" }),
        transcribeOnGateway: async () => {
          throw new SttError("network", "offline");
        },
      }),
    );
    expect(await talk(s)).toBe("");
    expect(s.state.phase).toBe("error");
    expect(s.state.error?.code).toBe("network");
  });

  it("only silence → no-speech", async () => {
    const s = new SttSession(() => undefined, deps({ whisper: whisper({ ready: true, text: "[BLANK_AUDIO]" }), transcribeOnGateway: async () => "" }));
    expect(await talk(s)).toBe("");
    expect(s.state.error?.code).toBe("no-speech");
  });

  it("permission denied → explains how to allow the mic", async () => {
    const s = new SttSession(
      () => undefined,
      deps({
        openCapture: async () => {
          throw Object.assign(new Error("Permission denied"), { name: "NotAllowedError" });
        },
      }),
    );
    await s.start();
    expect(s.state.phase).toBe("error");
    expect(s.state.error).toMatchObject({ code: "permission-denied" });
    expect(s.state.error?.help).toMatch(/allow the microphone/);
  });

  it("no mic API → error", async () => {
    const s = new SttSession(() => undefined, deps({ caps: () => ({ ...caps, mic: false }) }));
    await s.start();
    expect(s.state.error?.code).toBe("no-mic-api");
  });

  it("too short", async () => {
    const s = new SttSession(() => undefined, deps({ openCapture: async () => fakeCapture(0.1) }));
    expect(await talk(s)).toBe("");
    expect(s.state.error?.code).toBe("too-short");
  });

  it("cancel releases the mic and drops the result", async () => {
    const cap = fakeCapture();
    const s = new SttSession(() => undefined, deps({ openCapture: async () => cap }));
    await s.start();
    expect(s.state.phase).toBe("recording");
    s.cancel();
    expect(cap.cancel).toHaveBeenCalled();
    expect(s.state.phase).toBe("idle");
    expect(await s.stop()).toBe("");
  });

  it("explicit server pick uses the server first", async () => {
    const s = new SttSession(() => undefined, deps({ prefs: { engine: "gateway" } }));
    expect(await talk(s)).toBe("hello from the server");
  });

  it("live browser partials show while recording", async () => {
    let onPartial: ((t: string) => void) | undefined;
    const states: string[] = [];
    const listen = vi.fn((o: { onPartial?: (t: string) => void }) => {
      onPartial = o.onPartial;
      return { stop: async () => "hi there", abort: () => undefined, error: null };
    });
    const s = new SttSession((st) => states.push(st.partial), deps({ prefs: { engine: "browser" }, listen }));
    await s.start();
    onPartial?.("hi th");
    expect(s.state.partial).toBe("hi th");
    expect(await s.stop()).toBe("hi there");
  });

  it("transcribeAudio (Voice page utterance) never waits on a first download when the server can answer", async () => {
    const s = new SttSession(() => undefined, deps({ whisper: whisper({ ready: false }) }));
    expect(await s.transcribeAudio(new Float32Array(16000))).toEqual({ text: "hello from the server", engine: "gateway" });
  });
});

describe("audio helpers", () => {
  it("resamples 48 kHz → 16 kHz", () => {
    expect(resampleTo16k(new Float32Array(48000), 48000).length).toBe(16000);
    const same = new Float32Array(10);
    expect(resampleTo16k(same, 16000)).toBe(same);
  });
  it("level meter: silence 0, speech > 0, clamped to 1", () => {
    expect(rms(new Float32Array(100))).toBe(0);
    expect(rms(new Float32Array(100).fill(0.05))).toBeGreaterThan(0.1);
    expect(rms(new Float32Array(100).fill(1))).toBe(1);
  });
  it("WAV header is 16-bit mono 16 kHz", async () => {
    const wav = encodeWav(new Float32Array(160));
    const b = new DataView(await wav.arrayBuffer());
    expect(wav.size).toBe(44 + 320);
    expect(b.getUint32(24, true)).toBe(16000);
    expect(b.getUint16(22, true)).toBe(1);
  });
});
