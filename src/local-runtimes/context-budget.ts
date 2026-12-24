/**
 * Context budget for a local-model run.
 *
 * llama-server rejects a request whose prompt + n_predict exceeds the slot's
 * context (owner log: 102,424 > 102,400), and a high thinking budget can eat
 * the whole reply so tool-call JSON comes out truncated. So:
 *
 *   replyReserve = maxTokens (which already contains the thinking budget)
 *   usable       = ctx − replyReserve − safetyMargin
 *   compactAt    = usable × compactRatio   (compact BEFORE crossing usable)
 *
 * and thinking is capped so at least `minAnswerTokens` of the reply budget is
 * left for the visible answer / tool-call JSON.
 */

export type ThinkLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh";

/** Thinking tokens we expect a level to spend (llama.cpp has no hard budget; we cap max_tokens). */
export const THINKING_BUDGET: Record<ThinkLevel, number> = {
  off: 0,
  minimal: 512,
  low: 1024,
  medium: 2048,
  high: 4096,
  xhigh: 8192,
};

export type ContextBudgetInput = {
  /** Context per llama.cpp slot (tokens). */
  contextWindow: number;
  /** Model's configured max output tokens (incl. thinking). */
  maxTokens: number;
  thinkLevel?: ThinkLevel | string;
  /** Tokens kept free for tokenizer drift between our estimate and the server. Default 2% (≥1024). */
  safetyMargin?: number;
  /** Reply tokens that must stay free for the answer / tool JSON after thinking. Default 2048. */
  minAnswerTokens?: number;
  /** Compact at this fraction of usable. Default 0.85. */
  compactRatio?: number;
};

export type ContextBudget = {
  contextWindow: number;
  /** n_predict / max_tokens to send. */
  maxTokens: number;
  /** Thinking the level may spend, capped so the answer still fits. */
  thinkingBudget: number;
  /** Effective level after capping (may drop high → low on a tiny reply budget). */
  thinkLevel: ThinkLevel;
  replyReserve: number;
  safetyMargin: number;
  /** Max prompt tokens for a request. */
  usablePrompt: number;
  /** Compact history once the prompt estimate crosses this. */
  compactAt: number;
};

const LEVELS: ThinkLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh"];

export function normalizeThinkLevel(level: string | undefined): ThinkLevel {
  const l = (level ?? "off").trim().toLowerCase();
  return (LEVELS as string[]).includes(l) ? (l as ThinkLevel) : "off";
}

export function computeContextBudget(input: ContextBudgetInput): ContextBudget {
  const ctx = Math.max(1024, Math.floor(input.contextWindow));
  const minAnswer = Math.max(256, input.minAnswerTokens ?? 2048);
  const safety = Math.max(input.safetyMargin ?? Math.max(1024, Math.round(ctx * 0.02)), 0);
  // The reply can never take more than a quarter of the window.
  let maxTokens = Math.min(Math.max(512, Math.floor(input.maxTokens)), Math.floor(ctx / 4));
  let level = normalizeThinkLevel(input.thinkLevel);
  let thinking = THINKING_BUDGET[level];
  // Raise max_tokens to fit thinking + answer when the window allows, else
  // lower the thinking level until the answer has room.
  if (thinking + minAnswer > maxTokens) {
    const want = thinking + minAnswer;
    if (want <= Math.floor(ctx / 4)) maxTokens = want;
    while (level !== "off" && THINKING_BUDGET[level] + minAnswer > maxTokens) {
      level = LEVELS[LEVELS.indexOf(level) - 1]!;
    }
    thinking = THINKING_BUDGET[level];
  }
  const replyReserve = maxTokens;
  const usablePrompt = Math.max(0, ctx - replyReserve - safety);
  const compactAt = Math.floor(usablePrompt * (input.compactRatio ?? 0.85));
  return {
    contextWindow: ctx,
    maxTokens,
    thinkingBudget: thinking,
    thinkLevel: level,
    replyReserve,
    safetyMargin: safety,
    usablePrompt,
    compactAt,
  };
}

/** Rough token estimate (~3.6 chars/token for mixed code+English on Qwen). */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3.6);
}

export function shouldCompact(budget: ContextBudget, promptTokens: number): boolean {
  return promptTokens >= budget.compactAt;
}

/** Would this request be rejected by the server (prompt + reply > ctx)? */
export function overflows(budget: ContextBudget, promptTokens: number): boolean {
  return promptTokens + budget.replyReserve > budget.contextWindow;
}

/**
 * A tool call the model cut off (stopReason "length" / unparsable JSON).
 * Returns the retry plan: one retry, thinking one-or-two levels lower and a
 * nudge to take a smaller step. null = don't retry.
 */
export function planTruncatedToolCallRetry(params: {
  stopReason?: string;
  argumentsJson?: string;
  attempt: number;
  thinkLevel: ThinkLevel | string;
}): { thinkLevel: ThinkLevel; nudge: string } | null {
  if (params.attempt >= 1) return null;
  const truncated =
    params.stopReason === "length" ||
    (typeof params.argumentsJson === "string" && !isCompleteJson(params.argumentsJson));
  if (!truncated) return null;
  const cur = normalizeThinkLevel(params.thinkLevel);
  const lower: ThinkLevel =
    cur === "xhigh" || cur === "high"
      ? "low"
      : cur === "medium" || cur === "low"
        ? "minimal"
        : "off";
  return {
    thinkLevel: lower,
    nudge:
      "Your last tool call was cut off before its arguments finished. Think less, and make a smaller step: one tool call with short arguments (split big file writes into several edits).",
  };
}

export function isCompleteJson(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  try {
    JSON.parse(t);
    return true;
  } catch {
    return false;
  }
}
