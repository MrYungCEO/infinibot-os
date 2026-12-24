/**
 * The on-device Whisper decode the worker runs (kept DOM-free so it can be
 * tested in Node against the same transformers.js pipeline).
 */
import { planChunks, trimSilence } from "../../../../../src/shared/stt/silence-trim.js";
import { collapseRepeats } from "../../../../../src/shared/stt/transcript-guard.js";

export type AsrPipeline = (
  audio: Float32Array,
  opts?: Record<string, unknown>,
) => Promise<{ text?: string } | Array<{ text?: string }>>;

/**
 * Anti-loop decode (src/shared/stt). Whisper loops on silence / room noise and a
 * loop runs until the token cap (448 ≈ 45 copies of a sentence, cut off
 * mid-word). So: lenient silence trim (never empties the clip), ≤ 28 s windows
 * cut at pauses instead of 30 s chunks merged by stride (which also dropped
 * words), a token budget that scales with each window's length, and one sampled
 * retry when a window still repeats itself. The text filter in cleanTranscript()
 * is the last line of defence.
 */
export async function transcribeGuarded(
  run: AsrPipeline,
  audio: Float32Array,
  language?: string,
): Promise<{ text: string; stats: { inSec: number; outSec: number; chunks: number; retries: number; trimmed: boolean } }> {
  const trimmed = trimSilence(audio, 16000);
  const spans = planChunks(trimmed.samples, 16000, { maxSec: 28 });
  const pieces: string[] = [];
  let retries = 0;
  for (const [s, e] of spans) {
    const chunk = trimmed.samples.subarray(s, e);
    const opts: Record<string, unknown> = {
      ...(language ? { language } : {}),
      task: "transcribe",
      return_timestamps: false,
      max_new_tokens: Math.min(440, Math.ceil((chunk.length / 16000) * 8) + 24),
    };
    const once = async (extra: Record<string, unknown> = {}) => {
      const out = await run(chunk, { ...opts, ...extra });
      return Array.isArray(out) ? out.map((o) => o.text ?? "").join(" ") : (out.text ?? "");
    };
    let text = await once();
    if (collapseRepeats(text).loops.length > 0) {
      retries++;
      const retry = await once({ do_sample: true, temperature: 0.4, top_k: 0 }).catch(() => text);
      if (collapseRepeats(retry).loops.length === 0) text = retry;
    }
    pieces.push(text.trim());
  }
  return {
    text: pieces.filter(Boolean).join(" "),
    stats: { inSec: trimmed.stats.inSec, outSec: trimmed.stats.outSec, chunks: spans.length, retries, trimmed: trimmed.changed },
  };
}

