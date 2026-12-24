/**
 * Gapless voice playback for local calls.
 *
 * The call used to play every clip by swapping `<audio>.src`: each swap costs
 * a decode + start gap (~50-150 ms) and MP3 adds encoder padding, so speech
 * stuttered between pieces. Here every clip is decoded to an AudioBuffer,
 * trimmed of its own leading/trailing silence, and scheduled on ONE Web Audio
 * clock right after the previous clip, with a short natural pause. The whole
 * reply plays as one continuous stream into one `<audio>` element (so the
 * picked speaker / volume still apply).
 *
 * The pure parts (WAV parsing, silence trim, the scheduler with its underrun /
 * gap accounting) are exported for the unit tests and the call benchmark.
 */

import { applySink, clampVolume, loadAudioPrefs } from "./audio-output.js";
import { sampleLevels } from "./live-state.js";

// ── WAV ─────────────────────────────────────────────────────────────────────

export type Pcm = { sampleRate: number; samples: Float32Array<ArrayBuffer> };

/**
 * Parse a PCM16 / float32 mono-or-stereo WAV (streamed WAVs carry a bogus
 * data length: everything after the `data` header is used). Returns null for
 * anything that isn't a WAV, so the caller can use the browser decoder.
 */
export function parseWav(buf: ArrayBuffer): Pcm | null {
  if (buf.byteLength < 44) return null;
  const v = new DataView(buf);
  const tag = (o: number) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
  if (tag(0) !== "RIFF" || tag(8) !== "WAVE") return null;
  let off = 12;
  let fmt: { format: number; channels: number; rate: number; bits: number } | null = null;
  while (off + 8 <= buf.byteLength) {
    const id = tag(off);
    const size = v.getUint32(off + 4, true);
    const body = off + 8;
    if (id === "fmt ") {
      fmt = { format: v.getUint16(body, true), channels: v.getUint16(body + 2, true), rate: v.getUint32(body + 4, true), bits: v.getUint16(body + 14, true) };
    } else if (id === "data") {
      if (!fmt) return null;
      const end = Math.min(buf.byteLength, size > 0 && size < 0xfffff000 ? body + size : buf.byteLength);
      const bytesPer = fmt.bits / 8;
      const frame = bytesPer * fmt.channels;
      const frames = Math.floor((end - body) / frame);
      const out = new Float32Array(frames);
      for (let i = 0; i < frames; i++) {
        let s = 0;
        for (let c = 0; c < fmt.channels; c++) {
          const p = body + i * frame + c * bytesPer;
          if (fmt.format === 3 && fmt.bits === 32) s += v.getFloat32(p, true);
          else if (fmt.bits === 16) s += v.getInt16(p, true) / 32768;
          else return null;
        }
        out[i] = s / fmt.channels;
      }
      return { sampleRate: fmt.rate, samples: out };
    }
    off = body + size + (size & 1);
  }
  return null;
}

/** [start, end) sample range without leading/trailing silence (keeps `padS` around speech). */
export function trimSilence(samples: ArrayLike<number>, sampleRate: number, opts: { threshold?: number; padS?: number } = {}): [number, number] {
  const thr = opts.threshold ?? 0.012;
  const pad = Math.round((opts.padS ?? 0.02) * sampleRate);
  const win = Math.max(1, Math.round(0.005 * sampleRate));
  const loud = (i: number) => {
    let peak = 0;
    for (let j = i; j < Math.min(samples.length, i + win); j++) peak = Math.max(peak, Math.abs(samples[j]));
    return peak >= thr;
  };
  let start = 0;
  while (start < samples.length && !loud(start)) start += win;
  let end = samples.length;
  while (end > start && !loud(Math.max(start, end - win))) end -= win;
  if (start >= end) return [0, samples.length]; // all quiet: leave it alone
  return [Math.max(0, start - pad), Math.min(samples.length, end + pad)];
}

// ── Scheduler ───────────────────────────────────────────────────────────────

export type Placement = {
  /** Clock time the clip starts. */
  startAt: number;
  /** Silence between the previous clip's end and this one (seconds; 0 for a turn's first clip). */
  gapS: number;
  /** The previous clip ran out before this one was ready. */
  underrun: boolean;
};

export type SchedulerOptions = {
  /** Lead before the first clip of a turn (and after an underrun) — absorbs start jitter. */
  leadS?: number;
  /** Upper bound for the adaptive lead. */
  maxLeadS?: number;
  /** Tolerance before a late clip counts as an underrun. */
  toleranceS?: number;
};

/**
 * One audio clock for a reply. `place()` puts each clip right after the
 * previous one (plus the requested pause); when the next clip is late the
 * previous one already ran out — an underrun — and the lead grows a little so
 * the line rebuilds a cushion (adaptive jitter buffer).
 */
export class GaplessScheduler {
  private endAt = 0;
  private lead: number;
  private readonly baseLead: number;
  private readonly maxLead: number;
  private readonly tol: number;

  constructor(opts: SchedulerOptions = {}) {
    this.baseLead = opts.leadS ?? 0.06;
    this.lead = this.baseLead;
    this.maxLead = opts.maxLeadS ?? 0.3;
    this.tol = opts.toleranceS ?? 0.02;
  }

  /** When the scheduled audio ends (clock time). */
  get end(): number {
    return this.endAt;
  }

  get currentLeadS(): number {
    return this.lead;
  }

  /** True while scheduled audio is still playing at `now`. */
  busy(now: number): boolean {
    return now < this.endAt;
  }

  place(now: number, durationS: number, opts: { first?: boolean; pauseS?: number } = {}): Placement {
    const pause = Math.max(0, opts.pauseS ?? 0);
    let p: Placement;
    if (opts.first || this.endAt <= 0) {
      const startAt = Math.max(now + this.lead, this.endAt);
      p = { startAt, gapS: 0, underrun: false };
    } else {
      const wanted = this.endAt + pause;
      if (wanted >= now + 0.005) {
        p = { startAt: wanted, gapS: pause, underrun: false };
      } else {
        const startAt = now + this.lead;
        const gapS = startAt - this.endAt;
        const underrun = gapS > pause + this.tol;
        if (underrun) this.lead = Math.min(this.maxLead, this.lead + 0.05);
        p = { startAt, gapS, underrun };
      }
    }
    this.endAt = p.startAt + durationS;
    return p;
  }

  reset(): void {
    this.endAt = 0;
    this.lead = this.baseLead;
  }
}

/** Natural pause after a piece (with the 20 ms trim pads every gap stays ≤ 120 ms): longer after a sentence, short after a clause, none mid-sentence. */
export function pauseAfter(prevText: string | undefined): number {
  if (!prevText) return 0;
  const t = prevText.trim();
  if (/[.!?…]["')\]]*$/.test(t)) return 0.08;
  if (/[,;:—–]$/.test(t)) return 0.04;
  return 0.01;
}

// ── Browser player ──────────────────────────────────────────────────────────

/** A synthesized clip plus what produced it (from the gateway's X-TTS-* headers). */
export type SynthClip = Blob & { ttsEngine?: string; ttsMs?: number };

export type PlayOptions = { first?: boolean; pauseS?: number };
export type PlayResult = Placement & { durationS: number; startInMs: number };

/**
 * Gapless Web Audio player. `play()` resolves once the clip is SCHEDULED (so
 * the next one can be lined up behind it); `drain()` resolves when everything
 * scheduled has been heard.
 */
export function createGaplessPlayer(opts: { synth: (text: string, signal: AbortSignal, o?: { first?: boolean; engine?: string }) => Promise<SynthClip> }) {
  let ctx: AudioContext | null = null;
  let gain: GainNode | null = null;
  let analyser: AnalyserNode | null = null;
  let el: HTMLAudioElement | null = null;
  let buf: Uint8Array<ArrayBuffer> | null = null;
  const sched = new GaplessScheduler();
  const live = new Set<AudioBufferSourceNode>();
  let output = { deviceId: loadAudioPrefs().outputDeviceId, volume: loadAudioPrefs().volume };
  const drainWaiters = new Set<() => void>();

  const graph = (): AudioContext => {
    if (ctx) return ctx;
    ctx = new AudioContext({ latencyHint: "playback" });
    gain = ctx.createGain();
    gain.gain.value = clampVolume(output.volume);
    analyser = ctx.createAnalyser();
    analyser.fftSize = 64;
    analyser.smoothingTimeConstant = 0.5;
    buf = new Uint8Array(analyser.frequencyBinCount);
    gain.connect(analyser);
    // One continuous stream into one <audio> element so setSinkId (picked
    // speaker) works everywhere; plain destination when that isn't possible.
    try {
      const dest = ctx.createMediaStreamDestination();
      analyser.connect(dest);
      el = document.createElement("audio");
      el.setAttribute("playsinline", "");
      el.dataset.localVoiceCall = "1";
      el.srcObject = dest.stream;
      document.body.appendChild(el);
      void applySink(el, output.deviceId);
      void el.play().catch(() => undefined);
    } catch {
      el = null;
      analyser.connect(ctx.destination);
    }
    return ctx;
  };

  const notifyDrain = () => {
    if (live.size) return;
    for (const w of drainWaiters) w();
    drainWaiters.clear();
  };

  const decode = async (blob: Blob, c: AudioContext): Promise<AudioBuffer> => {
    const ab = await blob.arrayBuffer();
    const pcm = parseWav(ab);
    if (pcm) {
      const [s, e] = trimSilence(pcm.samples, pcm.sampleRate);
      const out = c.createBuffer(1, Math.max(1, e - s), pcm.sampleRate);
      out.copyToChannel(pcm.samples.subarray(s, e), 0);
      return out;
    }
    const decoded = await c.decodeAudioData(ab.slice(0));
    const ch = decoded.getChannelData(0);
    const [s, e] = trimSilence(ch, decoded.sampleRate);
    if (s === 0 && e === ch.length) return decoded;
    const out = c.createBuffer(decoded.numberOfChannels, Math.max(1, e - s), decoded.sampleRate);
    for (let i = 0; i < decoded.numberOfChannels; i++) out.copyToChannel(new Float32Array(decoded.getChannelData(i).subarray(s, e)), i);
    return out;
  };

  return {
    synth: opts.synth,
    async play(audio: Blob, signal: AbortSignal, po: PlayOptions = {}): Promise<PlayResult | void> {
      const c = graph();
      if (c.state === "suspended") await c.resume().catch(() => undefined);
      if (el?.paused) void el.play().catch(() => undefined);
      let ab: AudioBuffer;
      try {
        ab = await decode(audio, c);
      } catch {
        return; // undecodable clip: skip it, keep the reply going
      }
      if (signal.aborted) return;
      const p = sched.place(c.currentTime, ab.duration, po);
      const src = c.createBufferSource();
      src.buffer = ab;
      src.connect(gain!);
      live.add(src);
      const done = () => {
        live.delete(src);
        signal.removeEventListener("abort", stopOne);
        notifyDrain();
      };
      const stopOne = () => {
        try {
          src.stop();
        } catch {
          /* not started */
        }
        done();
      };
      src.onended = done;
      signal.addEventListener("abort", stopOne, { once: true });
      src.start(p.startAt);
      return { ...p, durationS: ab.duration, startInMs: Math.max(0, Math.round((p.startAt - c.currentTime) * 1000)) };
    },
    drain(signal: AbortSignal): Promise<void> {
      if (!live.size || signal.aborted) return Promise.resolve();
      return new Promise<void>((resolve) => {
        const fin = () => {
          drainWaiters.delete(fin);
          signal.removeEventListener("abort", fin);
          resolve();
        };
        drainWaiters.add(fin);
        signal.addEventListener("abort", fin, { once: true });
      });
    },
    stop() {
      for (const s of [...live]) {
        try {
          s.stop();
        } catch {
          /* not started */
        }
      }
      live.clear();
      sched.reset();
      notifyDrain();
    },
    level() {
      if (!analyser || !buf) return live.size ? 30 : 0;
      analyser.getByteFrequencyData(buf);
      return sampleLevels(buf).level;
    },
    playing: () => live.size > 0 && !!ctx && sched.busy(ctx.currentTime),
    async setOutput(deviceId: string, volume: number) {
      output = { deviceId, volume };
      graph();
      if (gain) gain.gain.value = clampVolume(volume);
      return el ? applySink(el, deviceId) : ("unsupported" as const);
    },
    unlock() {
      const c = graph();
      void c.resume().catch(() => undefined);
      if (el?.paused) void el.play().catch(() => undefined);
    },
  };
}
