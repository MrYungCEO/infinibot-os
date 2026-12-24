/**
 * Gateway side of the Whisper anti-loop guard (see src/shared/stt/*).
 *
 *   prepareSttAudio()      bytes → 16 kHz mono WAV → lenient silence trim →
 *                          ≤ 28 s chunks cut at pauses
 *   transcribeSpeachesGuarded()  one Speaches decode per chunk, verbose_json, with
 *                          the temperature fallback Speaches doesn't do itself
 *                          (it pins temperature=0.0): a chunk whose segments
 *                          compress > 2.4 or score avg_logprob < -1 is retried
 *                          at 0.2 / 0.4 and the best attempt wins; silent
 *                          segments (no_speech_prob > 0.6 and avg_logprob < -1)
 *                          are dropped
 *   finishTranscript()     the deterministic post-filter, logged when it fires
 */
import { execFile } from "node:child_process";
import { existsSync, promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { deflateSync } from "node:zlib";

import { createSubsystemLogger } from "../../logging/subsystem.js";
import { planChunks, trimSilence, type TrimStats } from "../../shared/stt/silence-trim.js";
import { formatGuardLog, guardTranscript } from "../../shared/stt/transcript-guard.js";

const log = createSubsystemLogger("voice/stt-guard");
const RATE = 16000;

/** Whisper's compression ratio: utf-8 bytes / zlib bytes. */
export function compressionRatio(text: string): number {
  const b = Buffer.from(text, "utf8");
  if (!b.length) return 0;
  return b.length / Math.max(1, deflateSync(b).length);
}

/** PCM WAV (8/16/24/32-bit int or 32-bit float, any rate / channels) → mono Float32 + rate. */
export function decodeWav(buf: Buffer): { samples: Float32Array; rate: number } | null {
  if (
    buf.length < 44 ||
    buf.toString("ascii", 0, 4) !== "RIFF" ||
    buf.toString("ascii", 8, 12) !== "WAVE"
  )
    return null;
  let pos = 12;
  let fmt: { format: number; channels: number; rate: number; bits: number } | null = null;
  while (pos + 8 <= buf.length) {
    const id = buf.toString("ascii", pos, pos + 4);
    let size = buf.readUInt32LE(pos + 4);
    const body = pos + 8;
    if (id === "fmt ") {
      fmt = {
        format: buf.readUInt16LE(body),
        channels: buf.readUInt16LE(body + 2),
        rate: buf.readUInt32LE(body + 4),
        bits: buf.readUInt16LE(body + 14),
      };
      if (fmt.format === 0xfffe && size >= 26) fmt.format = buf.readUInt16LE(body + 24);
    } else if (id === "data" && fmt) {
      // Streamed WAVs (MediaRecorder / ffmpeg pipes) can carry a 0 / 0xFFFFFFFF size.
      if (size === 0 || size === 0xffffffff || body + size > buf.length) size = buf.length - body;
      const { format, channels, rate, bits } = fmt;
      const bps = bits / 8;
      if (!channels || !rate || ![8, 16, 24, 32].includes(bits)) return null;
      if (format !== 1 && !(format === 3 && bits === 32)) return null;
      const frames = Math.floor(size / (bps * channels));
      const out = new Float32Array(frames);
      for (let f = 0; f < frames; f++) {
        let acc = 0;
        for (let c = 0; c < channels; c++) {
          const o = body + (f * channels + c) * bps;
          let v: number;
          if (format === 3) v = buf.readFloatLE(o);
          else if (bits === 16) v = buf.readInt16LE(o) / 32768;
          else if (bits === 8) v = (buf[o]! - 128) / 128;
          else if (bits === 24) v = buf.readIntLE(o, 3) / 8388608;
          else v = buf.readInt32LE(o) / 2147483648;
          acc += v;
        }
        out[f] = acc / channels;
      }
      return { samples: out, rate };
    }
    pos = body + size + (size % 2);
  }
  return null;
}

export function encodeWav(samples: Float32Array, rate = RATE): Buffer {
  const buf = Buffer.alloc(44 + samples.length * 2);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + samples.length * 2, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!));
    buf.writeInt16LE(Math.round(s < 0 ? s * 0x8000 : s * 0x7fff), 44 + i * 2);
  }
  return buf;
}

/** Linear resample to 16 kHz (speech-grade; Whisper resamples internally anyway). */
export function resampleTo16k(samples: Float32Array, rate: number): Float32Array {
  if (rate === RATE) return samples;
  const ratio = rate / RATE;
  const out = new Float32Array(Math.floor(samples.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const x = i * ratio;
    const j = Math.floor(x);
    const f = x - j;
    out[i] = samples[j]! * (1 - f) + (samples[j + 1] ?? samples[j]!) * f;
  }
  return out;
}

function findFfmpeg(): string | null {
  const env = process.env.FFMPEG_BIN?.trim();
  if (env && existsSync(env)) return env;
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (dir && existsSync(path.join(dir, "ffmpeg"))) return path.join(dir, "ffmpeg");
  }
  return null;
}
let ffmpegCache: { at: number; bin: string | null } | null = null;
function ffmpegBin(): string | null {
  if (!ffmpegCache || Date.now() - ffmpegCache.at > 60_000)
    ffmpegCache = { at: Date.now(), bin: findFfmpeg() };
  return ffmpegCache.bin;
}

/**
 * Any container ffmpeg reads (webm/opus, ogg, m4a, mp3) → mono Float32 16 kHz.
 * Input goes through a temp file, not a pipe: MP4/M4A (the phone app's format)
 * keeps its index at the end and can't be read from a stream.
 */
export async function decodeWithFfmpeg(
  bytes: Buffer,
  timeoutMs = 20_000,
): Promise<Float32Array | null> {
  const bin = ffmpegBin();
  if (!bin) return null;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ib-stt-"));
  const input = path.join(dir, "in");
  try {
    await fs.writeFile(input, bytes);
    const out = await new Promise<Buffer | null>((resolve) => {
      execFile(
        bin,
        [
          "-nostdin",
          "-hide_banner",
          "-loglevel",
          "error",
          "-i",
          input,
          "-vn",
          "-ac",
          "1",
          "-ar",
          String(RATE),
          "-f",
          "f32le",
          "pipe:1",
        ],
        { encoding: "buffer", timeout: timeoutMs, maxBuffer: 512 * 1024 * 1024 },
        (err, stdout) => resolve(err || !stdout?.length ? null : (stdout as Buffer)),
      );
    });
    if (!out) return null;
    const samples = new Float32Array(Math.floor(out.length / 4));
    for (let i = 0; i < samples.length; i++) samples[i] = out.readFloatLE(i * 4);
    return samples;
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export type PreparedAudio = {
  /** WAV chunks to transcribe, in order. Just the original bytes when we couldn't decode. */
  chunks: Array<{ bytes: Buffer; encoding: string }>;
  decoded: boolean;
  nearSilent: boolean;
  trim?: TrimStats;
  prepMs: number;
};

/** Decode → trim → chunk. Never drops the audio: anything unreadable goes through untouched. */
export async function prepareSttAudio(bytes: Buffer, encoding = "wav"): Promise<PreparedAudio> {
  const started = Date.now();
  // Very long recordings (> ~40 MB) go through untouched rather than decoded in memory.
  if (bytes.length > 40 * 1024 * 1024)
    return { chunks: [{ bytes, encoding }], decoded: false, nearSilent: false, prepMs: 0 };
  let samples: Float32Array | null = null;
  const wav = decodeWav(bytes);
  if (wav) samples = resampleTo16k(wav.samples, wav.rate);
  else samples = await decodeWithFfmpeg(bytes).catch(() => null);
  if (!samples || samples.length === 0) {
    return {
      chunks: [{ bytes, encoding }],
      decoded: false,
      nearSilent: false,
      prepMs: Date.now() - started,
    };
  }
  const trimmed = trimSilence(samples, RATE);
  const spans = planChunks(trimmed.samples, RATE, { maxSec: 28 });
  // Unchanged short WAV: forward the caller's exact bytes.
  const chunks =
    !trimmed.changed && spans.length === 1 && wav && wav.rate === RATE
      ? [{ bytes, encoding: "wav" }]
      : spans.map(([s, e]) => ({
          bytes: encodeWav(trimmed.samples.subarray(s, e)),
          encoding: "wav",
        }));
  return {
    chunks,
    decoded: true,
    nearSilent: trimmed.nearSilent,
    trim: trimmed.stats,
    prepMs: Date.now() - started,
  };
}

/** Post-filter one finished transcript; logs every time it changes something. */
export function finishTranscript(
  text: string,
  ctx: { where: string; nearSilent?: boolean; extra?: Record<string, unknown> },
): string {
  const r = guardTranscript(text, { nearSilent: ctx.nearSilent, compressionRatio });
  if (r.triggered) log.warn(formatGuardLog(ctx.where, r, ctx.extra));
  return r.text;
}

type SpeachesSegment = {
  text?: string;
  avg_logprob?: number;
  compression_ratio?: number;
  no_speech_prob?: number;
};

/** Whisper's per-segment rules, applied to a Speaches verbose_json reply. */
export function scoreSpeachesReply(body: unknown): {
  text: string;
  needsFallback: boolean;
  worstCompression: number;
  avgLogprob: number;
  droppedSilent: number;
} {
  const j = (body ?? {}) as { text?: string; segments?: SpeachesSegment[] };
  const segs = Array.isArray(j.segments) ? j.segments : null;
  if (!segs) {
    const text = String(j.text ?? "");
    const c = compressionRatio(text);
    return { text, needsFallback: c > 2.4, worstCompression: c, avgLogprob: 0, droppedSilent: 0 };
  }
  let worst = 0;
  let lp = 0;
  let n = 0;
  let dropped = 0;
  let needs = false;
  const kept: string[] = [];
  for (const s of segs) {
    const logprob = typeof s.avg_logprob === "number" ? s.avg_logprob : 0;
    const noSpeech = typeof s.no_speech_prob === "number" ? s.no_speech_prob : 0;
    const comp =
      typeof s.compression_ratio === "number"
        ? s.compression_ratio
        : compressionRatio(String(s.text ?? ""));
    if (noSpeech > 0.6 && logprob < -1) {
      dropped++;
      continue;
    }
    if (comp > 2.4 || logprob < -1) needs = true;
    worst = Math.max(worst, comp);
    lp += logprob;
    n++;
    kept.push(String(s.text ?? "").trim());
  }
  return {
    text: kept.filter(Boolean).join(" "),
    needsFallback: needs,
    worstCompression: Math.round(worst * 100) / 100,
    avgLogprob: n ? Math.round((lp / n) * 1000) / 1000 : 0,
    droppedSilent: dropped,
  };
}

export const SPEACHES_FALLBACK_TEMPERATURES = [0, 0.2, 0.4];

export type SpeachesCall = (
  form: FormData,
) => Promise<{ ok: boolean; status: number; body: string; contentType: string | null }>;

/**
 * Transcribe prepared chunks on Speaches with the decoding safeguards it doesn't
 * expose. Returns the joined (not yet post-filtered) text, or the first upstream
 * failure so the caller can relay it.
 */
export async function transcribeSpeachesGuarded(
  prepared: PreparedAudio,
  opts: { model: string; language?: string; prompt?: string; call: SpeachesCall },
): Promise<
  | { ok: true; text: string; retries: number; attempts: Array<Record<string, unknown>> }
  | { ok: false; status: number; body: string; contentType: string | null }
> {
  const texts: string[] = [];
  const attempts: Array<Record<string, unknown>> = [];
  let retries = 0;
  // Digital silence (peak < -58 dBFS): there is nothing to hear — Whisper would only
  // invent text ("ლლლლ…", "Thank you."). Anything with even faint sound IS decoded.
  if (prepared.trim?.kept === "near-silent")
    return {
      ok: true,
      text: "",
      retries: 0,
      attempts: [{ skipped: "digital silence", peakDb: prepared.trim.peakDb }],
    };
  // Fallback is for loops in real speech; on near-silence a hotter retry only invents more.
  const temperatures = prepared.nearSilent ? [0] : SPEACHES_FALLBACK_TEMPERATURES;
  for (const [ci, chunk] of prepared.chunks.entries()) {
    const ext = ["mp3", "ogg", "webm"].includes(chunk.encoding) ? chunk.encoding : "wav";
    const mime = ext === "mp3" ? "audio/mpeg" : `audio/${ext}`;
    let best: ReturnType<typeof scoreSpeachesReply> | null = null;
    for (const temperature of temperatures) {
      const fd = new FormData();
      fd.append("file", new Blob([new Uint8Array(chunk.bytes)], { type: mime }), `audio.${ext}`);
      fd.append("model", opts.model);
      fd.append("response_format", "verbose_json");
      fd.append("temperature", String(temperature));
      if (opts.language) fd.append("language", opts.language);
      // Vocabulary bias (product names). Whisper reads it as preceding text, so it
      // spells "KinglyVault" / "InfiniBot" right instead of "King Leave Wall".
      if (opts.prompt) fd.append("prompt", opts.prompt);
      // Speaches' VAD is still OFF: it used to strip whole clips ("kept: <none>").
      // The lenient trim in prepareSttAudio() does the silence removal instead.
      fd.append("vad_filter", "false");
      const r = await opts.call(fd);
      if (!r.ok) {
        // A retry that fails keeps the earlier attempt; a first attempt that fails is the answer.
        if (best) break;
        return { ok: false, status: r.status, body: r.body, contentType: r.contentType };
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(r.body);
      } catch {
        parsed = { text: r.body };
      }
      const scored = scoreSpeachesReply(parsed);
      attempts.push({
        chunk: ci,
        temperature,
        cr: scored.worstCompression,
        lp: scored.avgLogprob,
        silentSegs: scored.droppedSilent,
      });
      const better =
        !best ||
        (best.needsFallback && !scored.needsFallback) ||
        (best.needsFallback === scored.needsFallback &&
          scored.worstCompression < best.worstCompression);
      if (better) best = scored;
      if (!scored.needsFallback) break;
      retries++;
    }
    if (best?.text) texts.push(best.text);
  }
  return { ok: true, text: texts.join(" "), retries, attempts };
}
