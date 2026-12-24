import type { LocalEngine } from "./model-params.js";
import type { ModelSpeed } from "./model-settings-store.js";

export type SpeedSample = {
  kind: "local_speed";
  phase: "live" | "final";
  runtimeId: string;
  engine: LocalEngine;
  model: string;
  /** engine = numbers the engine reported; measured = timed from the stream here. */
  source: "engine" | "measured";
  ttftMs?: number;
  /** Output tokens: streamed chunks while live, real counts when final. */
  outputTokens: number;
  tokensPerSec?: number;
  promptTokens?: number;
  promptTokensPerSec?: number;
  loadMs?: number;
  elapsedMs: number;
};

export type EngineTimings = {
  promptTokens?: number;
  promptEvalNs?: number;
  outputTokens?: number;
  evalNs?: number;
  loadNs?: number;
};

const LIVE_MIN_MS = 400;

function rate(tokens: number | undefined, ms: number | undefined): number | undefined {
  if (!tokens || !ms || ms <= 0) return undefined;
  return Math.round((tokens / ms) * 10_000) / 10;
}

/**
 * Timing for one model call. Before the first output nothing is claimed; a
 * rate needs at least two chunks. Final figures come from `engine` when the
 * engine reports them, otherwise from the stream and labelled measured.
 */
export function createSpeedMeter(params: {
  runtimeId: string;
  engine: LocalEngine;
  model: string;
  now?: () => number;
  emit: (s: SpeedSample) => void;
  persist?: (s: ModelSpeed) => void;
}) {
  const now = params.now ?? Date.now;
  const started = now();
  let first: number | undefined;
  let last: number | undefined;
  let chunks = 0;
  let lastEmit = 0;
  const base = { runtimeId: params.runtimeId, engine: params.engine, model: params.model };

  return {
    /** One streamed delta (text, reasoning or tool call). */
    chunk(): void {
      const t = now();
      first ??= t;
      last = t;
      chunks += 1;
      if (t - lastEmit < LIVE_MIN_MS) return;
      lastEmit = t;
      params.emit({
        kind: "local_speed",
        phase: "live",
        ...base,
        source: "measured",
        ttftMs: first - started,
        outputTokens: chunks,
        tokensPerSec: chunks > 1 ? rate(chunks - 1, t - first) : undefined,
        elapsedMs: t - started,
      });
    },
    finish(result: {
      engine?: EngineTimings;
      outputTokens?: number;
      promptTokens?: number;
    }): SpeedSample {
      const end = now();
      const e = result.engine;
      const hasEngine = Boolean(e?.evalNs && e.outputTokens);
      const output = e?.outputTokens ?? result.outputTokens ?? chunks;
      const prompt = e?.promptTokens ?? result.promptTokens;
      const measuredMs = first !== undefined && last !== undefined ? last - first : undefined;
      const sample: SpeedSample = {
        kind: "local_speed",
        phase: "final",
        ...base,
        source: hasEngine ? "engine" : "measured",
        ...(first !== undefined ? { ttftMs: first - started } : {}),
        outputTokens: output,
        tokensPerSec: hasEngine
          ? rate(e!.outputTokens, e!.evalNs! / 1e6)
          : // the first token's latency isn't generation time
            chunks > 1
            ? rate(Math.max(1, output - 1), measuredMs)
            : undefined,
        ...(prompt !== undefined ? { promptTokens: prompt } : {}),
        ...(e?.promptEvalNs
          ? { promptTokensPerSec: rate(e.promptTokens, e.promptEvalNs / 1e6) }
          : {}),
        ...(e?.loadNs ? { loadMs: Math.round(e.loadNs / 1e6) } : {}),
        elapsedMs: end - started,
      };
      params.emit(sample);
      if (sample.tokensPerSec !== undefined) {
        try {
          params.persist?.({
            at: end,
            runtimeId: sample.runtimeId,
            model: sample.model,
            engine: sample.engine,
            source: sample.source,
            tokensPerSec: sample.tokensPerSec,
            promptTokensPerSec: sample.promptTokensPerSec,
            outputTokens: sample.outputTokens,
            promptTokens: sample.promptTokens,
            ttftMs: sample.ttftMs,
            loadMs: sample.loadMs,
          });
        } catch {
          // a full disk must not fail the chat
        }
      }
      return sample;
    },
  };
}
