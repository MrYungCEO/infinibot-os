/**
 * Streaming dictation for a text composer: speak → words appear in the input
 * while you talk (partials), the final transcript replaces them on stop.
 *
 * Built on the shared capture + the gateway's local speech-to-text — the same
 * engines every other mic uses. Every `partialEveryMs` the audio so far is
 * re-transcribed (one pass in flight at a time); `stop()` runs the final pass
 * through the caller's full engine chain (SttSession.transcribeAudio).
 */
import type { Capture } from "./audio-capture.js";

export type DictationPhase = "idle" | "starting" | "listening" | "finishing" | "error";

export type DictationDeps = {
  openCapture: () => Promise<Capture>;
  /** Quick pass for live partials (gateway STT). */
  transcribePartial: (audio: Float32Array) => Promise<string>;
  /** Final pass (user's engine chain). */
  transcribeFinal: (audio: Float32Array) => Promise<string>;
  setInterval: (fn: () => void, ms: number) => unknown;
  clearInterval: (h: unknown) => void;
};

export type DictationEvents = {
  onPhase: (p: DictationPhase, error?: string) => void;
  /** Composer text so far: base + spoken words. `final` once the last pass is in. */
  onText: (text: string, final: boolean) => void;
  onLevel?: (level: number) => void;
};

/** Join the existing draft and spoken words with one space. */
export function joinDraft(base: string, spoken: string): string {
  const s = spoken.trim();
  if (!s) return base;
  if (!base) return s;
  return /\s$/.test(base) ? base + s : `${base} ${s}`;
}

export class StreamingDictation {
  phase: DictationPhase = "idle";
  private cap: Capture | null = null;
  private tick: unknown = null;
  private busy = false;
  private base = "";
  private token = 0;
  private lastPartialLen = 0;

  constructor(
    private readonly deps: DictationDeps,
    private readonly ev: DictationEvents,
    private readonly partialEveryMs = 1200,
    private readonly minSeconds = 0.6,
  ) {}

  private set(p: DictationPhase, error?: string) {
    this.phase = p;
    this.ev.onPhase(p, error);
  }

  async start(currentDraft: string): Promise<void> {
    if (this.phase === "starting" || this.phase === "listening" || this.phase === "finishing") return;
    const token = ++this.token;
    this.base = currentDraft;
    this.lastPartialLen = 0;
    this.set("starting");
    try {
      const cap = await this.deps.openCapture();
      if (token !== this.token) {
        cap.cancel();
        return;
      }
      this.cap = cap;
    } catch (e) {
      this.set("error", (e as Error)?.message || "Microphone unavailable");
      return;
    }
    this.set("listening");
    this.tick = this.deps.setInterval(() => this.onTick(token), this.partialEveryMs);
  }

  private onTick(token: number) {
    const cap = this.cap;
    if (!cap || token !== this.token || this.phase !== "listening") return;
    this.ev.onLevel?.(cap.level);
    if (this.busy || cap.seconds < this.minSeconds) return;
    this.busy = true;
    void this.deps
      .transcribePartial(cap.snapshot())
      .then((text) => {
        if (token === this.token && this.phase === "listening" && text.trim()) {
          this.lastPartialLen = text.length;
          this.ev.onText(joinDraft(this.base, text), false);
        }
      })
      .catch(() => undefined)
      .finally(() => (this.busy = false));
  }

  private clearTick() {
    if (this.tick !== null) this.deps.clearInterval(this.tick);
    this.tick = null;
  }

  /** Stop listening and run the final pass. Resolves with the final composer text. */
  async stop(): Promise<string> {
    if (this.phase !== "listening" || !this.cap) return this.base;
    const token = this.token;
    this.clearTick();
    const seconds = this.cap.seconds;
    const audio = this.cap.stop();
    this.cap = null;
    if (seconds < this.minSeconds) {
      this.set("idle");
      this.ev.onText(this.base, true);
      return this.base;
    }
    this.set("finishing");
    try {
      const text = await this.deps.transcribeFinal(audio);
      if (token !== this.token) return this.base;
      const out = joinDraft(this.base, text);
      this.set("idle");
      this.ev.onText(out, true);
      return out;
    } catch (e) {
      this.set("error", (e as Error)?.message || "Transcription failed");
      this.ev.onText(this.base, true);
      return this.base;
    }
  }

  cancel(): void {
    this.token++;
    this.clearTick();
    this.cap?.cancel();
    this.cap = null;
    if (this.phase !== "idle") this.set("idle");
  }
}
