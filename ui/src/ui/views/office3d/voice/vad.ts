/**
 * Energy VAD for the open office mic: segments speech into utterances.
 *
 * Pure (fed one RMS value per audio frame) so it is unit-tested. An adaptive
 * noise floor tracks the room; speech starts after `startMs` above the
 * threshold and ends after `silenceMs` (~700 ms) below it. Utterances shorter
 * than `minSpeechMs` are dropped as clicks / coughs; long ones are cut at
 * `maxMs`. A pre-roll keeps the first syllable.
 */

export interface VadOptions {
  silenceMs: number;
  startMs: number;
  minSpeechMs: number;
  maxMs: number;
  preRollMs: number;
  /** Absolute floor for the speech threshold (RMS, 0..1). */
  minThreshold: number;
  /** Threshold = max(minThreshold, noiseFloor × ratio). */
  ratio: number;
}

export const VAD_DEFAULTS: VadOptions = {
  silenceMs: 700,
  startMs: 120,
  minSpeechMs: 350,
  maxMs: 30_000,
  preRollMs: 300,
  minThreshold: 0.012,
  ratio: 3,
};

export type VadEvent = { type: "start" } | { type: "end"; speechMs: number; cut: boolean } | { type: "discard"; speechMs: number } | null;

export class Vad {
  readonly o: VadOptions;
  noiseFloor = 0.004;
  speaking = false;
  private above = 0;
  private below = 0;
  private speechMs = 0;
  private total = 0;

  constructor(opts: Partial<VadOptions> = {}) {
    this.o = { ...VAD_DEFAULTS, ...opts };
  }

  get threshold(): number {
    return Math.max(this.o.minThreshold, this.noiseFloor * this.o.ratio);
  }

  /** Feed one frame. Returns an event when an utterance starts / ends. */
  push(rms: number, frameMs: number): VadEvent {
    const loud = rms >= this.threshold;
    if (!this.speaking) {
      // Track the room while nobody speaks (slow rise, fast fall).
      const k = rms > this.noiseFloor ? 0.02 : 0.2;
      if (!loud) this.noiseFloor += (Math.max(rms, 0.0005) - this.noiseFloor) * k;
      this.above = loud ? this.above + frameMs : 0;
      if (this.above >= this.o.startMs) {
        this.speaking = true;
        this.speechMs = this.above;
        this.total = this.above;
        this.below = 0;
        return { type: "start" };
      }
      return null;
    }
    this.total += frameMs;
    if (loud) {
      this.speechMs += frameMs;
      this.below = 0;
    } else this.below += frameMs;
    if (this.below >= this.o.silenceMs || this.total >= this.o.maxMs) {
      const cut = this.total >= this.o.maxMs;
      const speechMs = this.speechMs;
      this.reset();
      return speechMs >= this.o.minSpeechMs ? { type: "end", speechMs, cut } : { type: "discard", speechMs };
    }
    return null;
  }

  /** Force-end (push-to-talk release / mute). */
  flush(): VadEvent {
    if (!this.speaking) return null;
    const speechMs = this.speechMs;
    this.reset();
    return speechMs >= this.o.minSpeechMs ? { type: "end", speechMs, cut: false } : { type: "discard", speechMs };
  }

  reset(): void {
    this.speaking = false;
    this.above = 0;
    this.below = 0;
    this.speechMs = 0;
    this.total = 0;
  }
}
