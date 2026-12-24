/**
 * The open office mic: getUserMedia (echo cancellation + noise suppression),
 * a live level, VAD-segmented utterances (or push-to-talk), mute.
 *
 * Emits `start` when speech begins (the caller locks focus + barges in) and
 * `utterance` with a 16 kHz mono WAV when it ends. While a reply is playing
 * the speech threshold is raised (`ducking`) so the agent's own voice
 * leaking from the speakers doesn't count as you talking.
 */
import { concatChunks, encodeWav, resampleTo16k } from "../../../lib/stt/audio-capture";
import { Vad, type VadOptions } from "./vad";

export type MicError = "denied" | "no-device" | "insecure" | "unsupported" | "failed";

export function micErrorText(code: MicError, detail?: string): string {
  switch (code) {
    case "denied":
      return "Microphone blocked. Allow the mic for this site (address bar, lock icon), then turn Voice on again.";
    case "no-device":
      return "No microphone found. Plug one in or pick an input in your system settings.";
    case "insecure":
      return "The mic needs a secure page (https or localhost).";
    case "unsupported":
      return "This browser can't record audio.";
    default:
      return `Couldn't open the microphone${detail ? ` (${detail})` : ""}.`;
  }
}

export function classifyMicError(err: unknown): MicError {
  const name = (err as { name?: string })?.name ?? "";
  if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError") return "denied";
  if (name === "NotFoundError" || name === "DevicesNotFoundError" || name === "OverconstrainedError") return "no-device";
  return "failed";
}

export interface MicHandlers {
  onStart?: () => void;
  onUtterance?: (wav: Blob, info: { speechMs: number; seconds: number }) => void;
  onDiscard?: () => void;
  onLevel?: (level: number, speaking: boolean) => void;
}

export class OfficeMic {
  private stream: MediaStream | null = null;
  private src: MediaStreamAudioSourceNode | null = null;
  private proc: ScriptProcessorNode | null = null;
  private sink: GainNode | null = null;
  private chunks: Float32Array[] = [];
  private preRoll: Float32Array[] = [];
  private preRollSamples = 0;
  readonly vad: Vad;
  level = 0;
  muted = false;
  /** Push-to-talk: VAD start is ignored; pttDown()/pttUp() bracket the utterance. */
  pushToTalk = false;
  private pttActive = false;
  /** Raise the threshold while the agent's reply is playing. */
  ducking = false;
  private rate = 48000;

  constructor(
    private readonly ctx: AudioContext,
    private readonly h: MicHandlers,
    vadOpts: Partial<VadOptions> = {},
  ) {
    this.vad = new Vad(vadOpts);
  }

  get open(): boolean {
    return !!this.stream;
  }

  get speaking(): boolean {
    return this.vad.speaking || this.pttActive;
  }

  async start(): Promise<void> {
    if (this.stream) return;
    if (typeof window !== "undefined" && window.isSecureContext === false) throw Object.assign(new Error("insecure"), { code: "insecure" as MicError });
    if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error("unsupported"), { code: "unsupported" as MicError });
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    } catch (err) {
      throw Object.assign(new Error(err instanceof Error ? err.message : String(err)), { code: classifyMicError(err) });
    }
    this.stream = stream;
    this.rate = this.ctx.sampleRate;
    this.src = this.ctx.createMediaStreamSource(stream);
    // ScriptProcessor: deprecated but available everywhere (incl. iOS Safari), no worklet file to ship.
    this.proc = this.ctx.createScriptProcessor(2048, 1, 1);
    this.sink = this.ctx.createGain();
    this.sink.gain.value = 0;
    this.proc.onaudioprocess = (e) => this.onFrame(e.inputBuffer.getChannelData(0));
    this.src.connect(this.proc);
    this.proc.connect(this.sink).connect(this.ctx.destination);
    stream.getAudioTracks()[0]?.addEventListener("ended", () => this.stop());
  }

  /** Also feed the mic into `node` (proof recordings). */
  tap(node: AudioNode): void {
    this.src?.connect(node);
  }

  stop(): void {
    try {
      this.proc?.disconnect();
      this.src?.disconnect();
      this.sink?.disconnect();
    } catch {
      /* ignore */
    }
    if (this.proc) this.proc.onaudioprocess = null;
    for (const t of this.stream?.getTracks() ?? []) t.stop();
    this.stream = null;
    this.src = null;
    this.proc = null;
    this.sink = null;
    this.chunks = [];
    this.vad.reset();
    this.pttActive = false;
    this.level = 0;
    this.h.onLevel?.(0, false);
  }

  setMuted(m: boolean): void {
    this.muted = m;
    if (m) {
      this.vad.reset();
      this.chunks = [];
      this.pttActive = false;
    }
  }

  pttDown(): void {
    if (!this.stream || this.muted || this.pttActive) return;
    this.pttActive = true;
    this.chunks = [...this.preRoll];
    this.h.onStart?.();
  }

  pttUp(): void {
    if (!this.pttActive) return;
    this.pttActive = false;
    this.emit(Math.round((concatChunks(this.chunks).length / this.rate) * 1000));
  }

  private onFrame(input: Float32Array): void {
    const frame = new Float32Array(input);
    let s = 0;
    for (let i = 0; i < frame.length; i++) s += frame[i]! * frame[i]!;
    const r = Math.sqrt(s / frame.length);
    this.level = this.level * 0.6 + r * 0.4;
    const frameMs = (frame.length / this.rate) * 1000;
    this.h.onLevel?.(this.muted ? 0 : this.level, this.speaking);
    if (this.muted) return;
    // Pre-roll ring (~300 ms) so the first syllable survives the VAD start delay.
    this.preRoll.push(frame);
    this.preRollSamples += frame.length;
    const maxPre = (this.vad.o.preRollMs / 1000) * this.rate;
    while (this.preRollSamples - (this.preRoll[0]?.length ?? 0) > maxPre) this.preRollSamples -= this.preRoll.shift()!.length;
    if (this.pushToTalk) {
      if (this.pttActive) this.chunks.push(frame);
      return;
    }
    const eff = this.ducking ? r / 2.5 : r;
    const ev = this.vad.push(eff, frameMs);
    if (this.vad.speaking && ev?.type !== "start") this.chunks.push(frame);
    if (ev?.type === "start") {
      this.chunks = [...this.preRoll];
      this.h.onStart?.();
    } else if (ev?.type === "end") this.emit(ev.speechMs);
    else if (ev?.type === "discard") {
      this.chunks = [];
      this.h.onDiscard?.();
    }
  }

  private emit(speechMs: number): void {
    const all = concatChunks(this.chunks);
    this.chunks = [];
    if (all.length < this.rate * 0.3) {
      this.h.onDiscard?.();
      return;
    }
    const pcm = resampleTo16k(all, this.rate);
    this.h.onUtterance?.(encodeWav(pcm), { speechMs, seconds: pcm.length / 16000 });
  }
}
