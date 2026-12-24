/**
 * ONE speech-to-text service for every mic button (main chat, contact and group
 * chats, Simple + Advanced composers, the Voice page, voice notes, the mic test,
 * dictation). A button creates an SttSession, calls start()/stop()/cancel() and
 * renders `state` — level meter, partial transcript, model download, errors —
 * so every mic behaves the same.
 *
 * Engines and their order come from stt-engines.ts; this file runs them:
 *   1. on-device Whisper (default) — transformers.js worker, model cached;
 *   2. the browser's speech service — runs alongside while Whisper's model is
 *      still downloading, so the first utterance is instant;
 *   3. this InfiniBot's /api/voice/stt — its own engine or a provider key.
 */
import { isCloudBuild } from "../../cloud/cloud-env.js";
import { gatewayHttpBase } from "../../gateway-http-auth.js";
import { voiceErrorText, voiceFetch, voiceNetworkText } from "../../voice-http.js";

import { decodeWav, encodeWav, openCapture, resampleTo16k, type Capture } from "./audio-capture.js";
import { listenWithBrowser, speechRecognitionCtor, type BrowserListen } from "./browser-speech.js";
import {
  ENGINE_LABEL,
  cleanTranscript,
  engineChain,
  micErrorCode,
  pickWhisperDevice,
  pickWhisperSize,
  runBrowserAlongside,
  sttFailureText,
  type SttCaps,
  type SttEngineId,
  type SttFailureCode,
} from "./stt-engines.js";
import { loadSttPrefs, type SttPrefs } from "./stt-prefs.js";
import { whisperClient, type WhisperClient, type WhisperState } from "./whisper-client.js";

export type SttPhase = "idle" | "requesting" | "recording" | "transcribing" | "error";

export interface SttSessionState {
  phase: SttPhase;
  level: number;
  seconds: number;
  /** Running transcript while recording (Web Speech interim / Whisper partial). */
  partial: string;
  /** Engine that produced the last transcript. */
  engine: SttEngineId | null;
  engineLabel: string | null;
  /** On-device model status (download progress on first use). */
  model: WhisperState;
  error: { code: SttFailureCode; message: string; help?: string } | null;
}

export interface SttDeps {
  caps: () => SttCaps;
  prefs: () => SttPrefs;
  openCapture: () => Promise<Capture>;
  whisper: WhisperClient;
  listen: typeof listenWithBrowser;
  transcribeOnGateway: (wav: Blob, signal?: AbortSignal) => Promise<string>;
  now: () => number;
  setInterval: (fn: () => void, ms: number) => unknown;
  clearInterval: (h: unknown) => void;
}

/** Browser capability probe (sync; WebGPU adapter presence is cached by probeWebGpu). */
let webGpuOk: boolean | null = null;
export async function probeWebGpu(): Promise<boolean> {
  if (webGpuOk !== null) return webGpuOk;
  const gpu = (globalThis.navigator as { gpu?: { requestAdapter(): Promise<unknown> } } | undefined)?.gpu;
  try {
    webGpuOk = Boolean(gpu && (await gpu.requestAdapter()));
  } catch {
    webGpuOk = false;
  }
  return webGpuOk;
}

export function detectSttCaps(): SttCaps {
  const nav = globalThis.navigator as (Navigator & { deviceMemory?: number; connection?: { saveData?: boolean } }) | undefined;
  const secure = globalThis.isSecureContext !== false;
  const mic = Boolean(secure && nav?.mediaDevices?.getUserMedia && (globalThis.AudioContext || (globalThis as { webkitAudioContext?: unknown }).webkitAudioContext));
  const mobile =
    /Android|iPhone|iPad|iPod|Mobile/i.test(nav?.userAgent ?? "") || Boolean(globalThis.matchMedia?.("(pointer: coarse)").matches);
  return {
    mic,
    wasm: typeof WebAssembly === "object" && typeof Worker === "function",
    webgpu: webGpuOk === true,
    speechRecognition: Boolean(speechRecognitionCtor()),
    deviceMemoryGb: typeof nav?.deviceMemory === "number" ? nav.deviceMemory : null,
    mobile,
    saveData: Boolean(nav?.connection?.saveData),
    serverStt: !isCloudBuild(),
  };
}

/** POST a WAV to this InfiniBot's speech-to-text. */
export async function transcribeOnGateway(wav: Blob, signal?: AbortSignal): Promise<string> {
  let res: Response;
  try {
    res = await voiceFetch(
      `${gatewayHttpBase()}/api/voice/stt`,
      () => {
        const form = new FormData();
        form.append("file", wav, "talk.wav");
        form.append("response_format", "json");
        return { method: "POST", body: form };
      },
      signal ? { signal } : undefined,
    );
  } catch (e) {
    throw new SttError("network", voiceNetworkText(e));
  }
  const data = (await res.json().catch(() => null)) as { text?: unknown } | null;
  if (!res.ok) throw new SttError("engine", voiceErrorText(data, `HTTP ${res.status}`));
  return typeof data?.text === "string" ? data.text : "";
}

export class SttError extends Error {
  constructor(
    readonly code: SttFailureCode,
    detail?: string,
  ) {
    super(sttFailureText(code, detail).message + (detail && code !== "engine" ? ` (${detail})` : ""));
  }
}

export function defaultSttDeps(): SttDeps {
  return {
    caps: detectSttCaps,
    prefs: () => loadSttPrefs(),
    openCapture: () => openCapture(),
    whisper: whisperClient(),
    listen: listenWithBrowser,
    transcribeOnGateway,
    now: () => performance.now(),
    setInterval: (fn, ms) => globalThis.setInterval(fn, ms),
    clearInterval: (h) => globalThis.clearInterval(h as ReturnType<typeof setInterval>),
  };
}

const MIN_SECONDS = 0.35;
const PARTIAL_EVERY_MS = 2500;

export class SttSession {
  state: SttSessionState;
  private capture: Capture | null = null;
  private browser: BrowserListen | null = null;
  private browserText = "";
  private chain: SttEngineId[] = [];
  private tick: unknown = null;
  private lastPartialAt = 0;
  private partialBusy = false;
  private unsubModel: (() => void) | null = null;
  private token = 0;

  constructor(
    private readonly onChange: (s: SttSessionState) => void,
    private readonly deps: SttDeps = defaultSttDeps(),
  ) {
    this.state = {
      phase: "idle",
      level: 0,
      seconds: 0,
      partial: "",
      engine: null,
      engineLabel: null,
      model: deps.whisper.state,
      error: null,
    };
    this.unsubModel = deps.whisper.subscribe((m) => this.set({ model: m }));
  }

  private set(patch: Partial<SttSessionState>) {
    this.state = { ...this.state, ...patch };
    this.onChange(this.state);
  }

  get busy(): boolean {
    return this.state.phase === "requesting" || this.state.phase === "recording" || this.state.phase === "transcribing";
  }

  /** The engines this device will try, in order (for labels / settings). */
  plannedChain(): SttEngineId[] {
    return engineChain(this.deps.prefs().engine, this.deps.caps());
  }

  /** Begin downloading the on-device model without recording (Settings › Download now). */
  preload(): Promise<void> {
    const caps = this.deps.caps();
    const prefs = this.deps.prefs();
    return this.deps.whisper.load(pickWhisperSize(prefs.modelSize, caps), pickWhisperDevice(caps));
  }

  private fail(code: SttFailureCode, detail?: string) {
    const t = sttFailureText(code, detail);
    this.cleanup();
    this.set({ phase: "error", level: 0, error: { code, ...t } });
  }

  async start(): Promise<void> {
    if (this.busy) return;
    const token = ++this.token;
    const caps = this.deps.caps();
    const prefs = this.deps.prefs();
    this.browserText = "";
    this.set({ phase: "requesting", partial: "", error: null, level: 0, seconds: 0, engine: null, engineLabel: null });
    if (globalThis.isSecureContext === false) return this.fail("insecure");
    if (!caps.mic) return this.fail("no-mic-api");
    this.chain = engineChain(prefs.engine, caps);
    if (!this.chain.length) return this.fail("no-mic-api");

    // First use: start the model download now so it overlaps with talking.
    if (this.chain[0] === "whisper-local" && !this.deps.whisper.ready) {
      void this.deps.whisper.load(pickWhisperSize(prefs.modelSize, caps), pickWhisperDevice(caps)).catch(() => undefined);
    }
    try {
      this.capture = await this.deps.openCapture();
    } catch (e) {
      if (token !== this.token) return;
      return this.fail(micErrorCode(e), (e as Error)?.message);
    }
    if (token !== this.token) {
      this.capture.cancel();
      return;
    }
    if (runBrowserAlongside(this.chain, this.deps.whisper.ready)) {
      this.browser = this.deps.listen({
        lang: prefs.language || undefined,
        onPartial: (t) => {
          this.browserText = t;
          if (this.state.phase === "recording") this.set({ partial: t });
        },
      });
    }
    this.lastPartialAt = this.deps.now();
    this.set({ phase: "recording" });
    this.tick = this.deps.setInterval(() => this.onTick(), 100);
  }

  private onTick() {
    const c = this.capture;
    if (!c || this.state.phase !== "recording") return;
    this.set({ level: c.level, seconds: c.seconds });
    // Live partials from on-device Whisper on a GPU (WASM is too slow to re-run every few seconds).
    const w = this.deps.whisper;
    if (
      !this.browser &&
      w.ready &&
      w.state.device === "webgpu" &&
      !this.partialBusy &&
      this.deps.now() - this.lastPartialAt > PARTIAL_EVERY_MS
    ) {
      this.partialBusy = true;
      this.lastPartialAt = this.deps.now();
      const lang = this.deps.prefs().language || undefined;
      void w
        .transcribe(c.snapshot(), { language: lang, partial: true })
        .then((t) => {
          if (this.state.phase === "recording") this.set({ partial: cleanTranscript(t) });
        })
        .catch(() => undefined)
        .finally(() => (this.partialBusy = false));
    }
  }

  /** Stop recording and transcribe. Resolves with the text ("" on failure — see state.error). */
  async stop(): Promise<string> {
    if (this.state.phase !== "recording" || !this.capture) return "";
    const token = this.token;
    const seconds = this.capture.seconds;
    const audio = this.capture.stop();
    this.capture = null;
    this.stopTick();
    this.set({ phase: "transcribing", level: 0, seconds });
    const browserPromise = this.browser ? this.browser.stop() : Promise.resolve("");
    this.browser = null;
    if (seconds < MIN_SECONDS) {
      void browserPromise;
      this.fail("too-short");
      return "";
    }
    const lang = this.deps.prefs().language || undefined;
    let lastErr: { code: SttFailureCode; detail?: string } | null = null;
    for (const engine of this.chain) {
      if (token !== this.token) return "";
      try {
        let text = "";
        if (engine === "whisper-local") {
          if (!this.deps.whisper.ready) {
            // Instant stand-in: the browser heard it while the model downloads.
            const heard = cleanTranscript(await browserPromise);
            if (heard) return this.finish(heard, "browser");
            await this.deps.whisper.load(
              pickWhisperSize(this.deps.prefs().modelSize, this.deps.caps()),
              pickWhisperDevice(this.deps.caps()),
            );
            if (token !== this.token) return "";
          }
          text = await this.deps.whisper.transcribe(audio, { language: lang });
        } else if (engine === "browser") {
          text = await browserPromise;
        } else {
          text = await this.deps.transcribeOnGateway(encodeWav(audio));
        }
        const clean = cleanTranscript(text);
        if (clean) return this.finish(clean, engine);
        lastErr ??= { code: "no-speech" };
      } catch (e) {
        lastErr = e instanceof SttError ? { code: e.code, detail: e.message } : { code: "engine", detail: (e as Error)?.message };
      }
    }
    this.fail(lastErr?.code ?? "no-speech", lastErr?.detail);
    return "";
  }

  private finish(text: string, engine: SttEngineId): string {
    this.set({ phase: "idle", partial: "", engine, engineLabel: ENGINE_LABEL[engine], error: null });
    return text;
  }

  /** Transcribe a finished clip (Voice page VAD utterance, voice note) with the same engine chain. */
  async transcribeAudio(audio: Float32Array): Promise<{ text: string; engine: SttEngineId | null }> {
    const caps = this.deps.caps();
    const prefs = this.deps.prefs();
    const chain = engineChain(prefs.engine, caps).filter((e) => e !== "browser");
    let lastErr: unknown = null;
    for (const engine of chain) {
      try {
        let text = "";
        if (engine === "whisper-local") {
          if (!this.deps.whisper.ready) {
            // Don't make a live call wait for a first download: let the server answer this one.
            void this.deps.whisper.load(pickWhisperSize(prefs.modelSize, caps), pickWhisperDevice(caps)).catch(() => undefined);
            if (chain.includes("gateway")) continue;
            await this.deps.whisper.load(pickWhisperSize(prefs.modelSize, caps), pickWhisperDevice(caps));
          }
          text = await this.deps.whisper.transcribe(audio, { language: prefs.language || undefined });
        } else {
          text = await this.deps.transcribeOnGateway(encodeWav(audio));
        }
        const clean = cleanTranscript(text);
        if (clean) return { text: clean, engine };
      } catch (e) {
        lastErr = e;
      }
    }
    if (lastErr) throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
    return { text: "", engine: null };
  }

  cancel(): void {
    this.token++;
    this.cleanup();
    this.set({ phase: "idle", level: 0, partial: "", error: null });
  }

  dismissError(): void {
    if (this.state.phase === "error") this.set({ phase: "idle", error: null });
  }

  private stopTick() {
    if (this.tick !== null) this.deps.clearInterval(this.tick);
    this.tick = null;
  }

  private cleanup() {
    this.stopTick();
    this.capture?.cancel();
    this.capture = null;
    this.browser?.abort();
    this.browser = null;
  }

  dispose(): void {
    this.cancel();
    this.unsubModel?.();
    this.unsubModel = null;
  }
}

let sharedSession: SttSession | null = null;
/** A headless session for callers without their own UI (Voice page, voice notes, mic test). */
export function sharedSttSession(): SttSession {
  sharedSession ??= new SttSession(() => undefined);
  return sharedSession;
}

/**
 * On-device Whisper for an already-recorded WAV, when the user's engine allows
 * it and the model is loaded. Returns null to say "use the server" — a live
 * call never waits for a first download (it starts the download for next time).
 */
export async function transcribeWavOnDevice(wav: Blob, deps: Pick<SttDeps, "caps" | "prefs" | "whisper"> = defaultSttDeps()): Promise<string | null> {
  const prefs = deps.prefs();
  const caps = deps.caps();
  if (prefs.engine === "gateway" || prefs.engine === "browser" || !caps.wasm) return null;
  // "auto" on a desktop/self-hosted InfiniBot = its own full-size Whisper, never tiny/base.
  if (prefs.engine === "auto" && caps.serverStt) return null;
  if (!deps.whisper.ready) {
    void deps.whisper.load(pickWhisperSize(prefs.modelSize, caps), pickWhisperDevice(caps)).catch(() => undefined);
    return null;
  }
  try {
    const parsed = decodeWav(await wav.arrayBuffer());
    if (!parsed) return null;
    const text = await deps.whisper.transcribe(resampleTo16k(parsed.samples, parsed.rate), { language: prefs.language || undefined });
    return cleanTranscript(text) || null;
  } catch {
    return null;
  }
}
