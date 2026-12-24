/**
 * Microphone capture for speech-to-text: raw PCM (for on-device Whisper and the
 * server's WAV upload) plus a live input level for the meter. One stream per
 * recording; stop() releases the mic so the browser's "recording" dot goes away.
 */

export interface Capture {
  /** 0..1 RMS level of the last ~100 ms. */
  readonly level: number;
  readonly seconds: number;
  /** Audio so far, mono 16 kHz (for partial transcripts). */
  snapshot(): Float32Array;
  /** Stop recording and release the mic. Returns mono 16 kHz audio. */
  stop(): Float32Array;
  cancel(): void;
}

export const TARGET_RATE = 16000;

/** Linear resample to 16 kHz (speech band; good enough for Whisper). */
export function resampleTo16k(input: Float32Array, fromRate: number): Float32Array {
  if (fromRate === TARGET_RATE) return input;
  const ratio = fromRate / TARGET_RATE;
  const out = new Float32Array(Math.floor(input.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const i1 = Math.min(i0 + 1, input.length - 1);
    const t = pos - i0;
    out[i] = input[i0]! * (1 - t) + input[i1]! * t;
  }
  return out;
}

export function rms(buf: Float32Array): number {
  if (!buf.length) return 0;
  let s = 0;
  for (let i = 0; i < buf.length; i++) s += buf[i]! * buf[i]!;
  // Speech sits around 0.02–0.2 RMS: scale so normal talking fills the meter.
  return Math.min(1, Math.sqrt(s / buf.length) * 4);
}

export function concatChunks(chunks: readonly Float32Array[]): Float32Array {
  let n = 0;
  for (const c of chunks) n += c.length;
  const out = new Float32Array(n);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

/** 16-bit PCM WAV for the server upload. */
export function encodeWav(samples: Float32Array, rate = TARGET_RATE): Blob {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const str = (o: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i));
  };
  str(0, "RIFF");
  v.setUint32(4, 36 + samples.length * 2, true);
  str(8, "WAVE");
  str(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, "data");
  v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buf], { type: "audio/wav" });
}

/** Open the mic and start capturing. Throws the getUserMedia error as-is. */
export async function openCapture(stream?: MediaStream): Promise<Capture> {
  const media =
    stream ??
    (await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    }));
  const Ctx = (globalThis as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }).AudioContext ??
    (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext!;
  const ctx = new Ctx();
  if (ctx.state === "suspended") await ctx.resume().catch(() => undefined);
  const src = ctx.createMediaStreamSource(media);
  // ScriptProcessor is deprecated but runs everywhere (incl. iOS Safari) with no extra module file.
  const proc = ctx.createScriptProcessor(4096, 1, 1);
  const chunks: Float32Array[] = [];
  let level = 0;
  let total = 0;
  proc.onaudioprocess = (e) => {
    const data = e.inputBuffer.getChannelData(0);
    chunks.push(new Float32Array(data));
    total += data.length;
    level = rms(data);
  };
  const mute = ctx.createGain();
  mute.gain.value = 0;
  src.connect(proc);
  proc.connect(mute);
  mute.connect(ctx.destination);
  const rate = ctx.sampleRate;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    proc.onaudioprocess = null;
    try {
      src.disconnect();
      proc.disconnect();
      mute.disconnect();
    } catch {
      /* already gone */
    }
    media.getTracks().forEach((t) => t.stop());
    void ctx.close().catch(() => undefined);
  };
  return {
    get level() {
      return level;
    },
    get seconds() {
      return total / rate;
    },
    snapshot: () => resampleTo16k(concatChunks(chunks), rate),
    stop() {
      close();
      return resampleTo16k(concatChunks(chunks), rate);
    },
    cancel: close,
  };
}

/** Parse a PCM16 / float32 WAV into mono samples + its rate (Voice page VAD clips, voice notes). */
export function decodeWav(buf: ArrayBuffer): { samples: Float32Array; rate: number } | null {
  const v = new DataView(buf);
  if (buf.byteLength < 44 || v.getUint32(0, false) !== 0x52494646 || v.getUint32(8, false) !== 0x57415645) return null;
  let off = 12;
  let fmt = 1;
  let channels = 1;
  let rate = 16000;
  let bits = 16;
  while (off + 8 <= buf.byteLength) {
    const id = v.getUint32(off, false);
    const size = v.getUint32(off + 4, true);
    const body = off + 8;
    if (id === 0x666d7420) {
      fmt = v.getUint16(body, true);
      channels = v.getUint16(body + 2, true);
      rate = v.getUint32(body + 4, true);
      bits = v.getUint16(body + 14, true);
    } else if (id === 0x64617461) {
      const end = Math.min(buf.byteLength, body + size);
      const step = (bits / 8) * channels;
      const n = Math.floor((end - body) / step);
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const p = body + i * step;
        out[i] = fmt === 3 && bits === 32 ? v.getFloat32(p, true) : bits === 16 ? v.getInt16(p, true) / 0x8000 : 0;
      }
      return { samples: out, rate };
    }
    off = body + size + (size % 2);
  }
  return null;
}
