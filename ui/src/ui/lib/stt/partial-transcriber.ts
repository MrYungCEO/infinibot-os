/**
 * Streaming speech-to-text on top of a one-shot STT engine.
 *
 * The VAD hands every 32 ms audio frame (16 kHz) to `push()`. While the
 * caller is speaking, the audio so far is re-transcribed every `intervalMs`
 * (adaptive: never faster than the engine answers) and each hypothesis goes
 * through the LocalAgreement-2 stabilizer shared with the gateway
 * (src/gateway/voice/voice-partial.ts): `onPartial` gets the stable words
 * (safe to act on: they are injected into the model ahead of the final
 * transcript) and the tentative tail (shown dimmed).
 *
 * At end of speech, `stop()` says how much of the voiced audio the last
 * hypothesis covered: when it covered all of it, the call may start the turn
 * on that hypothesis right away (speculative turn) while the final
 * transcript is still being made.
 *
 * One pass in flight at a time; nothing is transcribed after `stop()`.
 */

import { PartialStabilizer, type PartialUpdate } from "../../../../../src/gateway/voice/voice-partial.js";

export const PARTIAL_SAMPLE_RATE = 16_000;

export type PartialTranscriberDeps = {
  transcribe: (wav: Blob, signal: AbortSignal) => Promise<string>;
  encodeWav: (samples: Float32Array) => Blob;
  onPartial: (u: PartialUpdate & { audioMs: number; sttMs: number }) => void;
  now?: () => number;
  /** Minimum audio between passes (default 600 ms); slower engines stretch it. */
  intervalMs?: number;
  /** No pass before this much audio (default 450 ms). */
  minAudioMs?: number;
  /** Stop partial passes past this much audio; the final transcript covers the rest (default 25 s). */
  maxAudioMs?: number;
  /** Frames kept from before speech start (VAD pre-roll, default 8 ≈ 256 ms). */
  preRollFrames?: number;
  /** A frame counts as voiced at or above this speech probability (default 0.5). */
  voicedThreshold?: number;
  /** Whisper's stock hallucinations on breath / silence are never a partial. */
  isNoise?: (text: string) => boolean;
};

export type PartialTail = {
  /** Newest full hypothesis ("" when none came back). */
  text: string;
  stable: string;
  /** Audio the newest hypothesis was made from (ms from speech start, pre-roll included). */
  coveredMs: number;
  /** Position of the last voiced frame. */
  lastVoicedMs: number;
  totalMs: number;
  /** The newest hypothesis heard every voiced frame: a speculative turn may start on it. */
  complete: boolean;
  passes: number;
};

const msOf = (samples: number) => (samples / PARTIAL_SAMPLE_RATE) * 1000;

export class PartialTranscriber {
  private frames: Float32Array[] = [];
  private samples = 0;
  private preRoll: Float32Array[] = [];
  private active = false;
  private busy = false;
  private ctl: AbortController | null = null;
  private readonly stabilizer = new PartialStabilizer();
  private lastPassAt = 0;
  private interval: number;
  private lastVoiced = 0;
  private latest = { text: "", stable: "", coveredMs: 0 };
  private passes = 0;

  constructor(private readonly deps: PartialTranscriberDeps) {
    this.interval = deps.intervalMs ?? 600;
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  get isActive(): boolean {
    return this.active;
  }

  /** Speech started: begin a new utterance (pre-roll included). */
  start(): void {
    this.ctl?.abort();
    this.ctl = new AbortController();
    this.frames = [...this.preRoll];
    this.samples = this.frames.reduce((n, f) => n + f.length, 0);
    this.lastVoiced = this.samples;
    this.preRoll = [];
    this.stabilizer.reset();
    this.latest = { text: "", stable: "", coveredMs: 0 };
    this.lastPassAt = 0;
    this.interval = this.deps.intervalMs ?? 600;
    this.passes = 0;
    this.active = true;
  }

  /** One VAD frame (any time: before speech it only feeds the pre-roll). */
  push(frame: Float32Array, speechProb = 1): void {
    if (!this.active) {
      this.preRoll.push(frame);
      const keep = this.deps.preRollFrames ?? 8;
      if (this.preRoll.length > keep) this.preRoll.splice(0, this.preRoll.length - keep);
      return;
    }
    this.frames.push(frame);
    this.samples += frame.length;
    if (speechProb >= (this.deps.voicedThreshold ?? 0.5)) this.lastVoiced = this.samples;
    void this.maybePass();
  }

  private async maybePass(): Promise<void> {
    if (!this.active || this.busy) return;
    const audioMs = msOf(this.samples);
    if (audioMs < (this.deps.minAudioMs ?? 450)) return;
    if (audioMs > (this.deps.maxAudioMs ?? 25_000)) return;
    if (audioMs - this.lastPassAt < this.interval) return;
    const ctl = this.ctl;
    if (!ctl) return;
    this.busy = true;
    this.lastPassAt = audioMs;
    const pcm = new Float32Array(this.samples);
    let o = 0;
    for (const f of this.frames) {
      pcm.set(f, o);
      o += f.length;
    }
    const t0 = this.now();
    try {
      const text = (await this.deps.transcribe(this.deps.encodeWav(pcm), ctl.signal)).trim();
      const sttMs = this.now() - t0;
      // A slow engine must not queue passes behind itself.
      this.interval = Math.max(this.deps.intervalMs ?? 600, Math.round(sttMs * 1.25));
      if (ctl.signal.aborted || !this.active || ctl !== this.ctl) return;
      if (!text || this.deps.isNoise?.(text)) return;
      this.passes++;
      const u = this.stabilizer.push(text);
      this.latest = { text: u.text, stable: u.stable, coveredMs: audioMs };
      this.deps.onPartial({ ...u, audioMs, sttMs });
    } catch {
      /* a failed pass is skipped: the final transcript still comes */
    } finally {
      if (ctl === this.ctl) this.busy = false;
    }
  }

  /** End of speech: what the newest hypothesis covered. No more passes. */
  stop(): PartialTail {
    const tail: PartialTail = {
      text: this.latest.text,
      stable: this.latest.stable,
      coveredMs: Math.round(this.latest.coveredMs),
      lastVoicedMs: Math.round(msOf(this.lastVoiced)),
      totalMs: Math.round(msOf(this.samples)),
      complete: !!this.latest.text && this.latest.coveredMs >= msOf(this.lastVoiced),
      passes: this.passes,
    };
    this.active = false;
    this.busy = false;
    this.ctl?.abort();
    this.ctl = null;
    this.frames = [];
    this.samples = 0;
    return tail;
  }
}
