/**
 * Loop guard for the embedded agent runner. Local (and some cloud) models can
 * repeat the same tool calls forever without ever answering. The guard hashes
 * every tool call (name + normalized args), and:
 *  - 2nd exact repeat: returns the cached result + "already ran this" note.
 *  - a repeating cycle (period 1..8) seen twice: appends a steering note that
 *    lists what was tried and tells the model to answer now.
 *  - the model ignores the steering (next call continues the cycle), a hard
 *    call cap, or N consecutive empty results: tools are withheld on the next
 *    model call so the model MUST write its final answer.
 */

import { createSubsystemLogger } from "../logging/subsystem.js";

const log = createSubsystemLogger("agent/loop-guard");

export type LoopGuardConfig = {
  enabled?: boolean;
  /** Hard cap on tool calls per run. Default 40 (local) / 200 (cloud). */
  maxToolCalls?: number;
  /** Consecutive empty results before forcing a final answer. Default 8. */
  maxEmptyResults?: number;
  /** Longest cycle period to detect. Default 8. */
  maxCyclePeriod?: number;
};

export type LoopGuardEvent = {
  kind: "exact-repeat" | "cycle" | "force-final";
  reason: "exact-repeat" | "cycle" | "hard-cap" | "empty-results";
  calls: number;
  period?: number;
  tools: string[];
  message: string;
};

const POLLING_TOOLS =
  /^(process|sleep|wait|wait_.+|.+_wait|subagents_events|subagent_inbox|sessions_yield)$/;

export const LOOP_GUARD_NOTICE = "Stopped repeating searches — answering with what it found.";

type ToolResultLike = {
  content?: Array<{ type?: string; text?: string }>;
  details?: unknown;
};

type ToolLike = {
  name: string;
  execute?: (...args: any[]) => Promise<any>;
};

export function resolveLoopGuardConfig(
  cfg: { agents?: { defaults?: { loopGuard?: LoopGuardConfig } } } | undefined,
  local: boolean,
): Required<LoopGuardConfig> {
  const c = cfg?.agents?.defaults?.loopGuard ?? {};
  return {
    enabled: c.enabled !== false,
    maxToolCalls: c.maxToolCalls ?? (local ? 40 : 200),
    maxEmptyResults: c.maxEmptyResults ?? 8,
    maxCyclePeriod: c.maxCyclePeriod ?? 8,
  };
}

function stable(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value.trim().replace(/\s+/g, " "));
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .filter((k) => o[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${stable(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export function hashToolCall(name: string, args: unknown): string {
  return `${name}:${stable(args)}`;
}

function resultText(res: ToolResultLike | undefined): string {
  return (res?.content ?? [])
    .map((p) => (p?.type === "text" ? (p.text ?? "") : ""))
    .join("\n")
    .trim();
}

export function isEmptyResult(res: ToolResultLike | undefined): boolean {
  const t = resultText(res);
  if (!t) return true;
  return /^(\(?no (output|results?|matches|files?)( found)?\)?\.?|\[\]|\{\}|null|exit code:? ?1\b.{0,40})$/i.test(
    t,
  );
}

function briefArgs(args: unknown): string {
  const s = stable(args);
  return s.length > 140 ? `${s.slice(0, 137)}...` : s;
}

export class LoopGuard {
  private readonly cfg: Required<LoopGuardConfig>;
  private readonly onEvent?: (e: LoopGuardEvent) => void;
  private readonly history: string[] = [];
  private readonly labels = new Map<string, string>();
  private readonly cache = new Map<string, ToolResultLike>();
  private readonly seen = new Map<string, number>();
  private emptyStreak = 0;
  private steered: { period: number; startIdx: number } | null = null;
  private final = false;
  private finalReason: LoopGuardEvent["reason"] | null = null;
  private calls = 0;
  private noNewInfo = 0;

  constructor(cfg: Required<LoopGuardConfig>, onEvent?: (e: LoopGuardEvent) => void) {
    this.cfg = cfg;
    this.onEvent = onEvent;
  }

  /** True once the guard has withheld tools / forced a final answer. */
  get forcedFinal(): boolean {
    return this.final;
  }
  get forcedReason(): LoopGuardEvent["reason"] | null {
    return this.finalReason;
  }
  get callCount(): number {
    return this.calls;
  }

  /** The model should get NO tools on its next call. */
  toolsDisabled(): boolean {
    return this.final;
  }

  /** Find a period p (1..max) whose trailing block repeats `min` times; returns {period, reps}. */
  private detectCycle(): { period: number; reps: number } | null {
    const h = this.history;
    for (let p = 1; p <= this.cfg.maxCyclePeriod; p++) {
      if (h.length < p * 2) continue;
      let reps = 1;
      while (h.length >= p * (reps + 1)) {
        const end = h.length - p * reps;
        let same = true;
        for (let i = 0; i < p; i++) {
          if (h[end - p + i] !== h[h.length - p + i]) {
            same = false;
            break;
          }
        }
        if (!same) break;
        reps++;
      }
      const min = p === 1 ? 3 : 2;
      if (reps >= min) return { period: p, reps };
    }
    return null;
  }

  private emit(e: LoopGuardEvent) {
    log.warn(
      `loop-guard ${e.kind} reason=${e.reason} calls=${e.calls}${e.period ? ` period=${e.period}` : ""} tools=${e.tools.join(",")}`,
    );
    try {
      this.onEvent?.(e);
    } catch {
      /* never break a run on notice delivery */
    }
  }

  private force(reason: LoopGuardEvent["reason"], period?: number) {
    if (this.final) return;
    this.final = true;
    this.finalReason = reason;
    this.emit({
      kind: "force-final",
      reason,
      calls: this.calls,
      period,
      tools: [...new Set(this.history.map((k) => k.split(":")[0]))],
      message: LOOP_GUARD_NOTICE,
    });
  }

  private summary(): string {
    const lines: string[] = [];
    for (const [key, n] of this.seen) {
      const res = this.cache.get(key);
      const t = resultText(res);
      lines.push(
        `- ${this.labels.get(key) ?? key} ×${n} → ${t ? `${t.length} chars` : "empty result"}`,
      );
      if (lines.length >= 12) break;
    }
    return lines.join("\n");
  }

  private note(res: ToolResultLike, text: string): ToolResultLike {
    return {
      ...res,
      content: [...(res.content ?? []), { type: "text", text: `\n\n[loop-guard] ${text}` }],
    };
  }

  /**
   * Run a call through the guard. `run` actually executes the tool.
   */
  async handle(
    name: string,
    args: unknown,
    run: () => Promise<ToolResultLike>,
  ): Promise<ToolResultLike> {
    if (this.final) {
      return {
        content: [
          {
            type: "text",
            text: "[loop-guard] Tools are disabled for this run. Write your final answer now using the results you already have.",
          },
        ],
      };
    }
    if (POLLING_TOOLS.test(name)) {
      // Polling / waiting tools legitimately repeat identical calls.
      this.calls++;
      if (this.calls > this.cfg.maxToolCalls) this.force("hard-cap");
      return run();
    }
    this.calls++;
    const key = hashToolCall(name, args);
    this.history.push(key);
    this.labels.set(key, `${name} ${briefArgs(args)}`);
    const n = (this.seen.get(key) ?? 0) + 1;
    this.seen.set(key, n);

    // Hard cap.
    if (this.calls > this.cfg.maxToolCalls) {
      this.force("hard-cap");
      return this.note(
        { content: [{ type: "text", text: "(not executed)" }] },
        "Tool-call limit reached. Write your final answer now from the results gathered so far.",
      );
    }

    let res: ToolResultLike;
    let cached = false;
    if (n >= 3 && this.cache.has(key)) {
      cached = true;
      res = this.note(
        this.cache.get(key)!,
        "You already ran this; result unchanged. Use what you have or try a different approach.",
      );
      this.emit({
        kind: "exact-repeat",
        reason: "exact-repeat",
        calls: this.calls,
        tools: [name],
        message: `Repeated ${name} call served from cache`,
      });
    } else {
      res = await run();
      this.cache.set(key, res);
    }

    // Empty / no-new-info streaks (cached repeats count as no new info).
    if (cached || isEmptyResult(res)) this.noNewInfo++;
    else this.noNewInfo = 0;
    this.emptyStreak = this.noNewInfo;

    // Cycle handling.
    const cyc = this.detectCycle();
    if (cyc) {
      if (
        this.steered &&
        this.steered.period === cyc.period &&
        this.history.length > this.steered.startIdx + 0
      ) {
        // Steered earlier and the model kept cycling.
        this.force("cycle", cyc.period);
        return this.note(
          res,
          "You are repeating the same tool calls. Tools are now disabled — write your final answer from the results already gathered (say plainly if nothing was found).",
        );
      }
      if (!this.steered) {
        this.steered = { period: cyc.period, startIdx: this.history.length };
        this.emit({
          kind: "cycle",
          reason: "cycle",
          calls: this.calls,
          period: cyc.period,
          tools: [...new Set(this.history.slice(-cyc.period).map((k) => k.split(":")[0]))],
          message: LOOP_GUARD_NOTICE,
        });
        return this.note(
          res,
          `You are repeating the same ${cyc.period} tool call(s) in a loop. What you tried and found so far:\n${this.summary()}\nDo NOT run these again. Answer the user now with what you have (say plainly if nothing was found).`,
        );
      }
    }

    if (this.emptyStreak >= this.cfg.maxEmptyResults) {
      this.force("empty-results");
      return this.note(
        res,
        "The last several tool calls returned nothing new. Tools are now disabled — write your final answer now.",
      );
    }
    return res;
  }

  wrapTool<T extends ToolLike>(tool: T): T {
    const exec = tool.execute;
    if (typeof exec !== "function") return tool;
    // Never gate the guard-neutral meta tools that only list other tools.
    const wrapped = Object.create(
      Object.getPrototypeOf(tool),
      Object.getOwnPropertyDescriptors(tool),
    );
    wrapped.execute = (toolCallId: unknown, params: unknown, ...rest: unknown[]) =>
      this.handle(tool.name, params, () => exec.call(tool, toolCallId, params, ...rest));
    return wrapped as T;
  }
}

/** Strip tools from the model request once the guard forced a final answer. */
export function wrapStreamFnLoopGuard<F extends (model: any, context: any, options?: any) => any>(
  streamFn: F,
  guard: LoopGuard,
): F {
  return ((model: unknown, context: any, options?: unknown) => {
    if (guard.toolsDisabled() && context) {
      const { tools: _omit, ...rest } = context as Record<string, unknown>;
      return streamFn(model, { ...rest, tools: [] }, options);
    }
    return streamFn(model, context, options);
  }) as F;
}
