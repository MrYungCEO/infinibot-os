/**
 * Spatial reply audio: an agent's spoken reply comes FROM the agent.
 *
 * Web Audio graph per reply:
 *   AudioBufferSource → PannerNode (HRTF, inverse distance) → GainNode → analyser → destination
 * The PannerNode sits at the agent's head; the AudioListener follows the
 * listener point + camera orientation every frame (setPose), so the reply is
 * louder when you walk closer, quieter and panned as you walk away or turn —
 * also while it plays.
 *
 * `distanceGain` mirrors the Web Audio "inverse" model exactly, so the HUD,
 * the tests and the proof logs use the same number the browser applies.
 */
import type { Vec3 } from "./focus";

export interface SpatialOptions {
  refDistance: number;
  rolloffFactor: number;
  maxDistance: number;
}

export const SPATIAL_DEFAULTS: SpatialOptions = { refDistance: 2, rolloffFactor: 1.6, maxDistance: 25 };

/** Web Audio inverse distance model: ref / (ref + rolloff × (clamp(d, ref, max) − ref)). */
export function distanceGain(distance: number, o: SpatialOptions = SPATIAL_DEFAULTS): number {
  const d = Math.min(Math.max(distance, o.refDistance), o.maxDistance);
  return o.refDistance / (o.refDistance + o.rolloffFactor * (d - o.refDistance));
}

export interface ListenerPose {
  pos: Vec3;
  forward: Vec3;
  up: Vec3;
}

export interface PlayHandle {
  id: number;
  agentId: string;
  /** Resolves when playback ends or is stopped. */
  done: Promise<"ended" | "stopped">;
  stop(): void;
}

type Ctx = AudioContext;

/** Shared AudioContext (created on a user gesture; iOS needs resume() inside it). */
let sharedCtx: Ctx | null = null;
export function voiceAudioContext(): Ctx | null {
  if (sharedCtx) return sharedCtx;
  const C = (globalThis as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }).AudioContext ??
    (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!C) return null;
  sharedCtx = new C({ latencyHint: "interactive" });
  return sharedCtx;
}

/**
 * iOS / Safari audio unlock: resume the context and play one silent sample
 * from inside the user gesture that turned voice on.
 */
export async function unlockAudio(ctx: Ctx): Promise<void> {
  try {
    if (ctx.state !== "running") await ctx.resume();
    const b = ctx.createBuffer(1, 1, 22050);
    const s = ctx.createBufferSource();
    s.buffer = b;
    s.connect(ctx.destination);
    s.start(0);
  } catch {
    /* best effort */
  }
}

function setParam(p: AudioParam | undefined, v: number, ctx: Ctx): void {
  if (!p) return;
  try {
    p.setTargetAtTime(v, ctx.currentTime, 0.03);
  } catch {
    p.value = v;
  }
}

export class SpatialVoice {
  private seq = 0;
  private active: { h: PlayHandle; src: AudioBufferSourceNode; panner: PannerNode; gain: GainNode; analyser: AnalyserNode; resolve: (r: "ended" | "stopped") => void } | null = null;
  private buf = new Float32Array(2048);
  volume = 1;
  /** Extra output (e.g. a MediaStreamAudioDestinationNode for a proof recording). */
  monitor: AudioNode | null = null;

  constructor(
    readonly ctx: Ctx,
    readonly opts: SpatialOptions = SPATIAL_DEFAULTS,
  ) {}

  /** Update the AudioListener from the camera (every frame). */
  setPose(p: ListenerPose): void {
    const l = this.ctx.listener;
    const fl = Math.hypot(p.forward.x, p.forward.y, p.forward.z) || 1;
    const f = { x: p.forward.x / fl, y: p.forward.y / fl, z: p.forward.z / fl };
    if (l.positionX) {
      setParam(l.positionX, p.pos.x, this.ctx);
      setParam(l.positionY, p.pos.y, this.ctx);
      setParam(l.positionZ, p.pos.z, this.ctx);
      setParam(l.forwardX, f.x, this.ctx);
      setParam(l.forwardY, f.y, this.ctx);
      setParam(l.forwardZ, f.z, this.ctx);
      setParam(l.upX, p.up.x, this.ctx);
      setParam(l.upY, p.up.y, this.ctx);
      setParam(l.upZ, p.up.z, this.ctx);
    } else {
      // Older Safari: deprecated setters.
      const legacy = l as unknown as { setPosition?: (x: number, y: number, z: number) => void; setOrientation?: (...a: number[]) => void };
      legacy.setPosition?.(p.pos.x, p.pos.y, p.pos.z);
      legacy.setOrientation?.(f.x, f.y, f.z, p.up.x, p.up.y, p.up.z);
    }
  }

  /** Move the playing reply's source (the agent walks while talking). */
  setSourcePos(pos: Vec3): void {
    const a = this.active;
    if (!a) return;
    if (a.panner.positionX) {
      setParam(a.panner.positionX, pos.x, this.ctx);
      setParam(a.panner.positionY, pos.y, this.ctx);
      setParam(a.panner.positionZ, pos.z, this.ctx);
    } else (a.panner as unknown as { setPosition?: (x: number, y: number, z: number) => void }).setPosition?.(pos.x, pos.y, pos.z);
  }

  get playing(): PlayHandle | null {
    return this.active?.h ?? null;
  }

  /** RMS of what is actually coming out of the panner (post distance attenuation). */
  outputRms(): number {
    const a = this.active;
    if (!a) return 0;
    if (this.buf.length !== a.analyser.fftSize) this.buf = new Float32Array(a.analyser.fftSize);
    a.analyser.getFloatTimeDomainData(this.buf);
    let s = 0;
    for (let i = 0; i < this.buf.length; i++) s += this.buf[i]! * this.buf[i]!;
    return Math.sqrt(s / this.buf.length);
  }

  async decode(bytes: ArrayBuffer): Promise<AudioBuffer> {
    return await new Promise<AudioBuffer>((resolve, reject) => {
      const p = this.ctx.decodeAudioData(bytes, resolve, reject);
      if (p && typeof (p as Promise<AudioBuffer>).then === "function") (p as Promise<AudioBuffer>).then(resolve, reject);
    });
  }

  /** Play `buffer` from `pos`; stops (barges over) anything already playing. */
  play(agentId: string, buffer: AudioBuffer, pos: Vec3): PlayHandle {
    this.stop();
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const panner = ctx.createPanner();
    panner.panningModel = "HRTF";
    panner.distanceModel = "inverse";
    panner.refDistance = this.opts.refDistance;
    panner.rolloffFactor = this.opts.rolloffFactor;
    panner.maxDistance = this.opts.maxDistance;
    panner.coneInnerAngle = 360;
    const gain = ctx.createGain();
    gain.gain.value = this.volume;
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    src.connect(panner).connect(gain).connect(analyser).connect(ctx.destination);
    if (this.monitor) analyser.connect(this.monitor);
    let resolve!: (r: "ended" | "stopped") => void;
    const done = new Promise<"ended" | "stopped">((r) => (resolve = r));
    const h: PlayHandle = { id: ++this.seq, agentId, done, stop: () => this.stop(h.id) };
    this.active = { h, src, panner, gain, analyser, resolve };
    this.setSourcePos(pos);
    src.onended = () => this.finish(h.id, "ended");
    src.start();
    return h;
  }

  /** Stop the current reply (barge-in). With `id`, only if it is still that reply. */
  stop(id?: number): void {
    const a = this.active;
    if (!a || (id != null && a.h.id !== id)) return;
    try {
      a.src.onended = null;
      a.src.stop();
    } catch {
      /* already stopped */
    }
    this.finish(a.h.id, "stopped");
  }

  private finish(id: number, why: "ended" | "stopped"): void {
    const a = this.active;
    if (!a || a.h.id !== id) return;
    this.active = null;
    try {
      a.src.disconnect();
      a.panner.disconnect();
      a.gain.disconnect();
      a.analyser.disconnect();
    } catch {
      /* ignore */
    }
    a.resolve(why);
  }
}
