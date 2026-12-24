/**
 * Progressive injection for live voice calls: work that starts while the
 * caller is still talking.
 *
 *   client (streaming STT)                       gateway (this hub, one state per call)
 *   ─ partial {stable: "can you check the"} ──▶  prefill: the fast model sees system prompt +
 *                                                 history + the stable words (1 output token,
 *                                                 then dropped) → its KV / prompt cache is warm
 *   ─ partial {stable: "can you check the kanban"} ▶ grew ≥ N words → prefill again (one in
 *                                                 flight per call; the newest waits)
 *   ─ partial {stable: "can you check the calendar"} ▶ CORRECTION: "kanban" was stable and is
 *                                                 gone → every task derived from it is aborted
 *   ─ turn {message: final} ─────────────────────▶ commit(final): tasks whose prefix the final
 *                                                 transcript still starts with are kept (their
 *                                                 results may be reused); the rest are aborted
 *
 * Speculative TURNS (the client starts the turn on its last partial at end of
 * speech, before the final transcript exists) get a commit gate: the fast
 * model may already stream (the client holds the audio), but nothing with a
 * side effect — the hand-off to the full agent with its tools, a CLI route —
 * runs until the client confirms the final transcript matched (`confirm`).
 * A mismatch or barge-in rejects the gate and aborts the turn.
 *
 * Speculative tool work follows the same rule: `safe` (read-only, idempotent)
 * work may run from a stable prefix and is cancelled on correction; anything
 * else is only PLANNED from the prefix and dispatched after commit.
 *
 * Barge-in (`cancel`) aborts everything for the call at once.
 */

import { isWordPrefix, wordCount } from "./voice-partial.js";
import type { VoiceTurnMessage, VoiceTurnMode } from "./voice-llm-turn.js";

export type PrefillInput = {
  callKey: string;
  agentId: string;
  /** The stable words so far (the user message of the warm-up request). */
  text: string;
  history?: VoiceTurnMessage[];
  sessionKey?: string;
  provider: string;
  callerIsOwner: boolean;
  fastModel?: string;
};

export type PrefillOutcome = {
  ok: boolean;
  /** Request → first token (≈ prompt processing time of what was not cached yet). */
  ms: number;
  model?: string;
  /** Why no request was made (e.g. a remote model under the "local" policy). */
  skipped?: string;
  error?: string;
};

export type PrefillFn = (input: PrefillInput, signal: AbortSignal) => Promise<PrefillOutcome>;

export type PartialInput = {
  callKey: string;
  agentId: string;
  /** Increasing per call; a late (smaller) seq is ignored. */
  seq: number;
  stable: string;
  history?: VoiceTurnMessage[];
  sessionKey?: string;
  provider?: string;
  mode?: VoiceTurnMode;
  useCliRoute?: boolean;
  callerIsOwner?: boolean;
  fastModel?: string;
};

export type PartialAck = {
  accepted: boolean;
  reason?: string;
  stable: string;
  corrected: boolean;
  /** Speculative tasks aborted by this partial (correction). */
  cancelled: number;
  prefill: "started" | "queued" | "skipped";
  prefillReason?: string;
};

export type SpeculativeTaskSpec<T> = {
  /** Dedup key, e.g. `tool:<name>:<args>`. */
  key: string;
  /** The stable words this task was derived from. */
  prefix: string;
  /** Read-only / idempotent: may run before the final transcript. Otherwise only planned. */
  safe: boolean;
  run: (signal: AbortSignal) => Promise<T>;
};

export type SpeculateResult<T> =
  | { state: "running"; promise: Promise<T> }
  | { state: "planned" }
  | { state: "duplicate"; promise?: Promise<T> }
  | { state: "rejected"; reason: string };

export type CommitResult = {
  /** Anything was speculated for this utterance. */
  hadSpeculation: boolean;
  /** The final transcript starts with the last stable prefix. */
  hit: boolean;
  prefixWords: number;
  finalWords: number;
  prefills: number;
  corrections: number;
  /** The newest finished prefill extends into the final transcript (its cache is useful). */
  prefillWarm: boolean;
  lastPrefill?: PrefillOutcome;
  /** Aborted at commit: derived from words the final transcript does not start with. */
  cancelled: number;
  /** Results of safe tasks that still hold, by key. */
  reuse: Map<string, Promise<unknown>>;
  /** Unsafe tasks planned from a prefix that still holds: dispatch them now. */
  planned: string[];
};

type TaskState = "running" | "done" | "failed" | "cancelled" | "planned";

type Task = {
  key: string;
  prefix: string;
  safe: boolean;
  ctl: AbortController;
  state: TaskState;
  promise: Promise<unknown> | null;
};

type Gate = {
  promise: Promise<void>;
  resolve: () => void;
  reject: (e: Error) => void;
  settled: boolean;
};

type CallState = {
  callKey: string;
  agentId: string;
  seq: number;
  prefix: string;
  lastPrefillPrefix: string;
  prefillCtl: AbortController | null;
  prefillPrefix: string;
  pendingPrefill: PrefillInput | null;
  lastPrefill?: PrefillOutcome & { prefix: string };
  tasks: Map<string, Task>;
  corrections: number;
  prefills: number;
  touchedAt: number;
  gates: Map<string, Gate>;
  /** Confirms / rejects that arrived before the turn opened its gate. */
  early: Map<string, boolean>;
};

export class SpeculationCancelledError extends Error {
  constructor(reason: string) {
    super(`speculation cancelled: ${reason}`);
    this.name = "SpeculationCancelledError";
  }
}

export type SpeculationHubDeps = {
  prefill?: PrefillFn;
  /** Extra eligibility check for a prefill (return a skip reason, or null to go). */
  eligible?: (input: PartialInput) => string | null;
  now?: () => number;
  /** Words the stable prefix must gain before the next prefill (default 2). */
  minGrowthWords?: number;
  /** Words before the first prefill (default 2). */
  minWords?: number;
  /** Forget a call untouched this long (default 120 s). */
  ttlMs?: number;
  /** A speculative turn waits this long for its confirmation (default 15 s). */
  gateTimeoutMs?: number;
  log?: { info?: (m: string) => void; warn?: (m: string) => void };
};

export class VoiceSpeculationHub {
  private readonly calls = new Map<string, CallState>();

  constructor(private readonly deps: SpeculationHubDeps = {}) {}

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private state(callKey: string, agentId: string): CallState {
    this.sweep();
    let s = this.calls.get(callKey);
    if (!s) {
      s = {
        callKey,
        agentId,
        seq: 0,
        prefix: "",
        lastPrefillPrefix: "",
        prefillCtl: null,
        prefillPrefix: "",
        pendingPrefill: null,
        tasks: new Map(),
        corrections: 0,
        prefills: 0,
        touchedAt: this.now(),
        gates: new Map(),
        early: new Map(),
      };
      this.calls.set(callKey, s);
    }
    s.touchedAt = this.now();
    s.agentId = agentId || s.agentId;
    return s;
  }

  private sweep(): void {
    const ttl = this.deps.ttlMs ?? 120_000;
    const now = this.now();
    for (const [key, s] of this.calls) {
      if (now - s.touchedAt > ttl) this.cancel(key, "expired");
    }
  }

  /** Abort tasks whose prefix the new text does not start with. Returns how many. */
  private cancelDerivedFrom(s: CallState, text: string, reason: string): number {
    let n = 0;
    for (const [key, t] of s.tasks) {
      if (isWordPrefix(t.prefix, text)) continue;
      if (t.state === "running") {
        t.ctl.abort(new SpeculationCancelledError(reason));
        n++;
      } else if (t.state === "planned") n++;
      t.state = "cancelled";
      s.tasks.delete(key);
    }
    if (s.prefillCtl && !isWordPrefix(s.prefillPrefix, text)) {
      s.prefillCtl.abort(new SpeculationCancelledError(reason));
      s.prefillCtl = null;
      n++;
    }
    return n;
  }

  /** One stable-prefix update from the client's streaming STT. */
  partial(input: PartialInput): PartialAck {
    const s = this.state(input.callKey, input.agentId);
    const stable = input.stable.trim();
    if (input.seq <= s.seq) {
      return {
        accepted: false,
        reason: "stale seq",
        stable: s.prefix,
        corrected: false,
        cancelled: 0,
        prefill: "skipped",
      };
    }
    s.seq = input.seq;
    const corrected = !!s.prefix && !isWordPrefix(s.prefix, stable);
    let cancelled = 0;
    if (corrected) {
      s.corrections++;
      cancelled = this.cancelDerivedFrom(s, stable, "correction");
      // The cache holds the old words: the next prefill may go right away.
      if (!isWordPrefix(s.lastPrefillPrefix, stable)) s.lastPrefillPrefix = "";
      this.deps.log?.info?.(
        `voice speculation ${s.callKey}: correction "${s.prefix}" → "${stable}" (${cancelled} cancelled)`,
      );
    }
    s.prefix = stable;

    const skip = this.prefillSkipReason(input, s, stable);
    if (skip)
      return {
        accepted: true,
        stable,
        corrected,
        cancelled,
        prefill: "skipped",
        prefillReason: skip,
      };
    const pf: PrefillInput = {
      callKey: s.callKey,
      agentId: s.agentId,
      text: stable,
      history: input.history,
      sessionKey: input.sessionKey,
      provider: input.provider ?? "local",
      callerIsOwner: input.callerIsOwner ?? false,
      fastModel: input.fastModel,
    };
    if (s.prefillCtl) {
      // One prefill in flight per call (single-slot local servers): the newest waits.
      s.pendingPrefill = pf;
      return { accepted: true, stable, corrected, cancelled, prefill: "queued" };
    }
    this.startPrefill(s, pf);
    return { accepted: true, stable, corrected, cancelled, prefill: "started" };
  }

  private prefillSkipReason(input: PartialInput, s: CallState, stable: string): string | null {
    if (!this.deps.prefill) return "prefill off";
    if (input.useCliRoute) return "cli route";
    if (input.mode === "agent") return "agent mode";
    const words = wordCount(stable);
    if (words < (this.deps.minWords ?? 2)) return "too short";
    if (
      s.lastPrefillPrefix &&
      words - wordCount(s.lastPrefillPrefix) < (this.deps.minGrowthWords ?? 2)
    )
      return "not enough new words";
    return this.deps.eligible?.(input) ?? null;
  }

  private startPrefill(s: CallState, pf: PrefillInput): void {
    const prefill = this.deps.prefill;
    if (!prefill) return;
    const ctl = new AbortController();
    s.prefillCtl = ctl;
    s.prefillPrefix = pf.text;
    s.lastPrefillPrefix = pf.text;
    s.pendingPrefill = null;
    s.prefills++;
    const started = this.now();
    void prefill(pf, ctl.signal)
      .catch(
        (err: unknown) =>
          ({
            ok: false,
            ms: this.now() - started,
            error: err instanceof Error ? err.message : String(err),
          }) as PrefillOutcome,
      )
      .then((outcome) => {
        if (ctl.signal.aborted) return;
        s.lastPrefill = { ...outcome, prefix: pf.text };
        if (s.prefillCtl === ctl) s.prefillCtl = null;
        const next = s.pendingPrefill;
        if (
          next &&
          this.calls.get(s.callKey) === s &&
          wordCount(next.text) - wordCount(s.lastPrefillPrefix) >=
            (this.deps.minGrowthWords ?? 2) &&
          isWordPrefix(s.lastPrefillPrefix, next.text)
        ) {
          this.startPrefill(s, next);
        } else if (next && !isWordPrefix(s.lastPrefillPrefix, next.text)) {
          this.startPrefill(s, next);
        } else {
          s.pendingPrefill = null;
        }
      });
  }

  /**
   * Speculative work from a stable prefix, with cancel-on-correction.
   * Unsafe work is only planned (returned by `commit` when its prefix holds).
   */
  speculate<T>(callKey: string, agentId: string, spec: SpeculativeTaskSpec<T>): SpeculateResult<T> {
    const s = this.state(callKey, agentId);
    if (!isWordPrefix(spec.prefix, s.prefix))
      return { state: "rejected", reason: "prefix is not the current stable prefix" };
    const existing = s.tasks.get(spec.key);
    if (existing)
      return {
        state: "duplicate",
        ...(existing.promise ? { promise: existing.promise as Promise<T> } : {}),
      };
    const ctl = new AbortController();
    if (!spec.safe) {
      s.tasks.set(spec.key, {
        key: spec.key,
        prefix: spec.prefix,
        safe: false,
        ctl,
        state: "planned",
        promise: null,
      });
      return { state: "planned" };
    }
    const task: Task = {
      key: spec.key,
      prefix: spec.prefix,
      safe: true,
      ctl,
      state: "running",
      promise: null,
    };
    const promise = spec.run(ctl.signal).then(
      (v) => {
        if (task.state === "running") task.state = "done";
        return v;
      },
      (err: unknown) => {
        if (task.state === "running") task.state = "failed";
        throw err;
      },
    );
    // Nobody may be listening yet: never an unhandled rejection.
    promise.catch(() => undefined);
    task.promise = promise;
    s.tasks.set(spec.key, task);
    return { state: "running", promise };
  }

  /** The final transcript arrived: keep what still holds, abort the rest, reset for the next utterance. */
  commit(callKey: string, finalText: string): CommitResult {
    const s = this.calls.get(callKey);
    const empty: CommitResult = {
      hadSpeculation: false,
      hit: false,
      prefixWords: 0,
      finalWords: wordCount(finalText),
      prefills: 0,
      corrections: 0,
      prefillWarm: false,
      cancelled: 0,
      reuse: new Map(),
      planned: [],
    };
    if (!s || (!s.prefix && !s.tasks.size && !s.prefills)) return empty;
    const cancelled = this.cancelDerivedFrom(s, finalText, "final transcript differs");
    const reuse = new Map<string, Promise<unknown>>();
    const planned: string[] = [];
    for (const t of s.tasks.values()) {
      if (t.state === "planned") planned.push(t.key);
      else if (t.promise) reuse.set(t.key, t.promise);
    }
    const last = s.lastPrefill;
    const result: CommitResult = {
      hadSpeculation: true,
      hit: !!s.prefix && isWordPrefix(s.prefix, finalText),
      prefixWords: wordCount(s.prefix),
      finalWords: wordCount(finalText),
      prefills: s.prefills,
      corrections: s.corrections,
      prefillWarm: !!last?.ok && isWordPrefix(last.prefix, finalText),
      ...(last
        ? {
            lastPrefill: {
              ok: last.ok,
              ms: last.ms,
              model: last.model,
              skipped: last.skipped,
              error: last.error,
            },
          }
        : {}),
      cancelled,
      reuse,
      planned,
    };
    // A prefill still running at commit would only compete with the real request.
    s.prefillCtl?.abort(new SpeculationCancelledError("committed"));
    s.prefillCtl = null;
    s.pendingPrefill = null;
    // Next utterance starts clean (gates belong to turns and stay).
    s.prefix = "";
    s.lastPrefillPrefix = "";
    s.prefillPrefix = "";
    s.lastPrefill = undefined;
    s.tasks = new Map();
    s.corrections = 0;
    s.prefills = 0;
    return result;
  }

  // ── commit gate of a speculative turn ──────────────────────────────────

  /** A speculative turn waits here before anything with a side effect. */
  waitForCommit(callKey: string, turnId: string, signal?: AbortSignal): Promise<void> {
    const s = this.state(callKey, "");
    const early = s.early.get(turnId);
    if (early !== undefined) {
      s.early.delete(turnId);
      return early ? Promise.resolve() : Promise.reject(new SpeculationCancelledError("rejected"));
    }
    let gate = s.gates.get(turnId);
    if (!gate) {
      let resolve!: () => void;
      let reject!: (e: Error) => void;
      const promise = new Promise<void>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      promise.catch(() => undefined);
      const g: Gate = { promise, resolve, reject, settled: false };
      gate = g;
      s.gates.set(turnId, g);
      const timer = setTimeout(
        () => this.settle(s, turnId, new SpeculationCancelledError("confirmation timed out")),
        this.deps.gateTimeoutMs ?? 15_000,
      );
      (timer as { unref?: () => void }).unref?.();
      void promise.then(
        () => clearTimeout(timer),
        () => clearTimeout(timer),
      );
    }
    if (signal) {
      if (signal.aborted) this.settle(s, turnId, new SpeculationCancelledError("aborted"));
      else
        signal.addEventListener(
          "abort",
          () => this.settle(s, turnId, new SpeculationCancelledError("aborted")),
          { once: true },
        );
    }
    return gate.promise;
  }

  private settle(s: CallState, turnId: string, err?: Error): boolean {
    const gate = s.gates.get(turnId);
    if (!gate || gate.settled) return false;
    gate.settled = true;
    s.gates.delete(turnId);
    if (err) gate.reject(err);
    else gate.resolve();
    return true;
  }

  /** The client's final transcript matched the speculative turn's text: let it act. */
  confirm(callKey: string, turnId: string): boolean {
    const s = this.state(callKey, "");
    if (this.settle(s, turnId)) return true;
    s.early.set(turnId, true);
    return false;
  }

  /** The final transcript differed (or the caller spoke again): the speculative turn must not act. */
  reject(callKey: string, turnId: string): boolean {
    const s = this.state(callKey, "");
    if (this.settle(s, turnId, new SpeculationCancelledError("rejected"))) return true;
    s.early.set(turnId, false);
    return false;
  }

  /** Barge-in / call end: abort everything for this call. */
  cancel(callKey: string, reason = "cancelled"): number {
    const s = this.calls.get(callKey);
    if (!s) return 0;
    let n = 0;
    for (const t of s.tasks.values()) {
      if (t.state === "running") t.ctl.abort(new SpeculationCancelledError(reason));
      n++;
    }
    if (s.prefillCtl) {
      s.prefillCtl.abort(new SpeculationCancelledError(reason));
      n++;
    }
    for (const id of [...s.gates.keys()])
      if (this.settle(s, id, new SpeculationCancelledError(reason))) n++;
    this.calls.delete(callKey);
    return n;
  }

  /** Diagnostics (tests / status). */
  snapshot(callKey: string): {
    prefix: string;
    seq: number;
    prefills: number;
    corrections: number;
    tasks: Array<{ key: string; state: TaskState; prefix: string }>;
    prefillRunning: boolean;
    gates: number;
  } | null {
    const s = this.calls.get(callKey);
    if (!s) return null;
    return {
      prefix: s.prefix,
      seq: s.seq,
      prefills: s.prefills,
      corrections: s.corrections,
      tasks: [...s.tasks.values()].map((t) => ({ key: t.key, state: t.state, prefix: t.prefix })),
      prefillRunning: !!s.prefillCtl,
      gates: s.gates.size,
    };
  }
}

// ── which tool calls may run before the final transcript ─────────────────────

/** Voice tools that only read. */
const READ_ONLY_TOOLS = new Set([
  "web_search",
  "web_read",
  "memory_search",
  "memory_get",
  "sessions_list",
  "sessions_history",
  "agents_list",
  "subagents_list",
  "subagents_events",
  "session_status",
  "workload",
  "ui_state",
  "ui_find",
]);

/** Multi-action tools whose READ actions are safe. */
const READ_ACTION_TOOLS = new Set([
  "kanban",
  "notes",
  "calendar",
  "scheduled_task",
  "gmail",
  "daily_review",
  "desktop_screen",
]);
const READ_ACTIONS = new Set([
  "list",
  "get",
  "read",
  "search",
  "find",
  "status",
  "show",
  "view",
  "query",
  "look",
  "summary",
  "board",
  "today",
  "upcoming",
  "inbox",
]);

/**
 * A tool call a speculative turn may run before its transcript is confirmed:
 * read-only and idempotent, so running it on a partial that later turns out
 * wrong costs nothing but the call. Everything else waits for the commit gate.
 */
export function isSpeculativeSafeToolCall(name: string, args: unknown): boolean {
  if (READ_ONLY_TOOLS.has(name)) return true;
  if (!READ_ACTION_TOOLS.has(name)) return false;
  const action =
    args && typeof args === "object" ? (args as { action?: unknown }).action : undefined;
  return typeof action === "string" && READ_ACTIONS.has(action.trim().toLowerCase());
}
