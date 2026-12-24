/**
 * Timestamped file transcription on the gateway's own speech-to-text.
 *
 * decode (ffmpeg, any audio/video container) → chunks cut at pauses (≤ 28 s,
 * known sample offsets) → one verbose_json decode per chunk on the local
 * Speaches-compatible STT (stt-gpu / Speaches) → segments with absolute times.
 * Output formatters (SRT / timestamped text / markdown document) are pure.
 * No new engine: this is the same endpoint /api/voice/stt uses.
 */
import { planChunks } from "../../shared/stt/silence-trim.js";
import { decodeWithFfmpeg, encodeWav, resampleTo16k, decodeWav } from "./stt-guard.js";

export type TranscriptSegment = { start: number; end: number; text: string };

const RATE = 16_000;

/** Whisper's stock hallucinations on silence — never a real segment. */
const NOISE = /^(thanks? (you )?(for watching)?[.!]?|thank you[.!]?|you[.!]?|\.+|\[.*\]|\(.*\))$/i;

export function pad(n: number, w = 2): string {
  return String(Math.floor(n)).padStart(w, "0");
}

/** 3725.5 → 01:02:05,500 (srt) or 01:02:05.500 (vtt). */
export function formatTimestamp(sec: number, sep: "," | "." = ","): string {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  return `${pad(h)}:${pad(m)}:${pad(s)}${sep}${pad(ms % 1000, 3)}`;
}

/** Short clock for reading: 62.3 → 01:02, 3725 → 1:02:05. */
export function formatClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}:${pad(m)}:${pad(s % 60)}` : `${pad(m)}:${pad(s % 60)}`;
}

export function toSrt(segs: TranscriptSegment[]): string {
  return segs
    .map(
      (s, i) => `${i + 1}\n${formatTimestamp(s.start)} --> ${formatTimestamp(s.end)}\n${s.text}\n`,
    )
    .join("\n");
}

export function toTimestampedTxt(segs: TranscriptSegment[]): string {
  return segs.map((s) => `[${formatClock(s.start)}] ${s.text}`).join("\n") + "\n";
}

export function toPlainText(segs: TranscriptSegment[]): string {
  return segs
    .map((s) => s.text)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

export function toMarkdownDoc(
  title: string,
  segs: TranscriptSegment[],
  meta: { source: string; durationSec?: number; language?: string },
): string {
  const info = [
    `- Source: ${meta.source}`,
    meta.durationSec ? `- Duration: ${formatClock(meta.durationSec)}` : "",
    meta.language ? `- Language: ${meta.language}` : "",
    `- Segments: ${segs.length}`,
  ].filter(Boolean);
  return [
    `# Transcript: ${title}`,
    "",
    ...info,
    "",
    "## Timestamped transcript",
    "",
    segs.map((s) => `**[${formatClock(s.start)}]** ${s.text}`).join("\n\n"),
    "",
  ].join("\n");
}

/** Parse one verbose_json reply into absolute-time segments (offset = chunk start, s). */
export function segmentsFromVerbose(body: unknown, offset: number): TranscriptSegment[] {
  const j = body as { text?: string; segments?: Array<Record<string, unknown>> } | null;
  const out: TranscriptSegment[] = [];
  for (const s of j?.segments ?? []) {
    const text = String(s.text ?? "").trim();
    if (!text || NOISE.test(text)) continue;
    const nsp = Number(s.no_speech_prob ?? 0);
    const lp = Number(s.avg_logprob ?? 0);
    if (nsp > 0.8 && lp < -1) continue;
    const start = offset + (Number(s.start) || 0);
    const end = offset + (Number(s.end) || 0);
    out.push({ start, end: Math.max(end, start), text });
  }
  if (!out.length && j?.text?.trim() && !NOISE.test(j.text.trim()))
    out.push({ start: offset, end: offset, text: j.text.trim() });
  return out;
}

/**
 * Engines that return one long segment (stt-gpu gives ~20 s at a time) make poor
 * timestamps: split any segment longer than `maxSec` at sentence ends, spreading
 * its time over the sentences by length.
 */
export function splitLongSegment(seg: TranscriptSegment, maxSec = 10): TranscriptSegment[] {
  const dur = seg.end - seg.start;
  if (dur <= maxSec) return [seg];
  const parts =
    seg.text
      .match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g)
      ?.map((p) => p.trim())
      .filter(Boolean) ?? [];
  if (parts.length < 2) return [seg];
  const total = parts.reduce((n, p) => n + p.length, 0);
  let t = seg.start;
  const out: TranscriptSegment[] = [];
  for (const p of parts) {
    const end = t + (dur * p.length) / total;
    out.push({ start: t, end, text: p });
    t = end;
  }
  return out;
}

export type FileTranscribeOptions = {
  /** POST a multipart form to the STT and return the raw reply. */
  call: (fd: FormData) => Promise<{ ok: boolean; status: number; body: string }>;
  model: string;
  language?: string;
  prompt?: string;
  onProgress?: (done: number, total: number) => void;
};

export async function transcribeFileBytes(
  bytes: Buffer,
  opts: FileTranscribeOptions,
): Promise<{ segments: TranscriptSegment[]; durationSec: number }> {
  let samples: Float32Array | null = null;
  const wav = decodeWav(bytes);
  if (wav) samples = resampleTo16k(wav.samples, wav.rate);
  else samples = await decodeWithFfmpeg(bytes, 10 * 60_000).catch(() => null);
  if (!samples || samples.length === 0)
    throw new Error(
      "Could not read audio from this file (is it an audio or video file, and is ffmpeg installed?)",
    );
  const spans = planChunks(samples, RATE, { maxSec: 12 });
  const segments: TranscriptSegment[] = [];
  let done = 0;
  for (const [s, e] of spans) {
    const fd = new FormData();
    fd.append(
      "file",
      new Blob([new Uint8Array(encodeWav(samples.subarray(s, e)))], { type: "audio/wav" }),
      "audio.wav",
    );
    fd.append("model", opts.model);
    fd.append("response_format", "verbose_json");
    fd.append("temperature", "0");
    fd.append("vad_filter", "false");
    if (opts.language) fd.append("language", opts.language);
    if (opts.prompt) fd.append("prompt", opts.prompt);
    const r = await opts.call(fd);
    if (!r.ok) throw new Error(`Speech-to-text failed (HTTP ${r.status}): ${r.body.slice(0, 200)}`);
    let parsed: unknown;
    try {
      parsed = JSON.parse(r.body);
    } catch {
      parsed = { text: r.body };
    }
    segments.push(...segmentsFromVerbose(parsed, s / RATE).flatMap((x) => splitLongSegment(x)));
    opts.onProgress?.(++done, spans.length);
  }
  return { segments, durationSec: samples.length / RATE };
}
