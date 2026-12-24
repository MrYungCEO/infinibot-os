/**
 * The desktop operator loop: a lean, dedicated "desktop-operator" profile.
 *
 *   perceive (compact tree) → ONE streamed model call → act on each action line
 *   as it arrives → re-perceive only when the screen changed → … → done
 *
 * Tiny system prompt, only operator actions, no skills / memory / tool schema
 * injection. Budget ≈ 1 s per simple step on the local Basalt brain. Barge-in /
 * "stop" aborts through the turn's AbortSignal at every await.
 */

import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";

import type { DesktopAdapter, WindowRef } from "../control/adapter.js";
import { resolveBrain, streamActions, type BrainConfig, type BrainMessage } from "./brain.js";
import {
  actionKey,
  activeWindow,
  defaultHighlighter,
  execute,
  perceive,
  type ExecContext,
  type HighlightFn,
} from "./executor.js";
import { detectEarlyIntent } from "./intent.js";
import { describeSnapshot, Perception } from "./perception.js";
import { guardConfig } from "./safety.js";
import { TurnTrace } from "./trace.js";
import type { OpAction, TraceEntry } from "./types.js";

export const OPERATOR_PROFILE = {
  id: "desktop-operator",
  name: "Desktop operator",
  /** The only things the operator can do. */
  actions: [
    "click",
    "type",
    "key",
    "scroll",
    "drag",
    "menu",
    "open_url",
    "launch",
    "focus",
    "window",
    "wait",
    "confirm",
    "done",
    "fail",
  ],
  maxSteps: 12,
  stepBudgetMs: 1_000,
  highlightMs: 150,
} as const;

export const OPERATOR_SYSTEM_PROMPT = `You operate the user's computer. Output ONLY JSON lines, one action per line; each runs the moment you finish its line.
{"do":"click","id":"<id>"}
{"do":"type","id":"<id>","text":"hello","enter":true}   (no id = the focused field)
{"do":"key","keys":"ctrl+s"}
{"do":"scroll","id":"<id>","dy":5}
{"do":"menu","path":["File","Save"]}
{"do":"open_url","url":"https://example.com"}
{"do":"launch","app":"chrome"}
{"do":"focus","app":"chrome"}
{"do":"wait","ms":400}
{"do":"done","say":"short result for the user"}
{"do":"fail","say":"why"}
Example reply to "type hi and save": {"do":"type","id":"<id>","text":"hi"} newline {"do":"key","keys":"ctrl+s"} newline {"do":"done","say":"Saved."}
Rules: target elements by id from the list only. Emit every action you can do on the CURRENT screen. If your actions finish the task, add {"do":"done","say":"<max 8 words>"} as the LAST line of the same reply. Only if an action opens a new page, dialog or menu that you must read first, stop right after it (you get a fresh list). If the screen already shows what the task asked for, reply only with done. Never type passwords or codes.`;

/** "clicked "Invoice #1043" → now http://x/m/1043" (names, not ids: ids of old screens are meaningless). */
function historyLine(
  a: OpAction,
  out: { status: string; changed?: boolean },
  ctx: ExecContext,
): string {
  const el = "id" in a && typeof a.id === "string" ? ctx.seen.get(a.id) : undefined;
  const what =
    a.do === "click"
      ? `clicked ${el ? JSON.stringify(el.name.slice(0, 60)) : a.id}`
      : a.do === "type"
        ? `typed ${JSON.stringify(a.text.slice(0, 40))}${el ? ` into ${JSON.stringify(el.name.slice(0, 30))}` : ""}${a.enter ? " + Enter" : ""}`
        : a.do === "open_url"
          ? `opened ${a.url}`
          : JSON.stringify(a);
  return `- ${what}: ${out.status}${out.changed ? " (screen changed)" : ""}`;
}

export interface OperatorRequest {
  task: string;
  /** Voice call / chat this turn belongs to (cancel + confirm state). */
  callKey?: string;
  turnId?: string;
  signal?: AbortSignal;
  /** Speech start (ms epoch): trace times are measured from here when given. */
  speechStartAt?: number;
  /** Side effects allowed (final transcript in). Default true. A function is re-read before each act. */
  final?: boolean | (() => boolean);
  /** Resolves when the final transcript confirms (speculative turns). */
  waitFinal?: () => Promise<void>;
  /** Window prepared while the user was talking. */
  preparedWindow?: WindowRef | null;
  /** Actions the user already confirmed (resume after "yes"). */
  confirmedActions?: OpAction[];
  onTrace?: (e: TraceEntry) => void;
  onSay?: (text: string) => void;
}

export interface OperatorResult {
  status: "done" | "failed" | "blocked" | "needs_confirm" | "cancelled" | "error";
  say: string;
  turnId: string;
  steps: number;
  modelCalls: number;
  firstActionMs: number | null;
  totalMs: number;
  pending?: { action: OpAction; question: string };
  trace: TraceEntry[];
  traceFile: string | null;
}

export interface OperatorDeps {
  adapter: DesktopAdapter;
  perception: Perception;
  brain: BrainConfig;
  highlight: HighlightFn;
  traceDir: string | null;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  fetchFn?: typeof fetch;
  orbPrivacy?: { denyClasses?: string[]; denyTitles?: string[] };
}

let shared: Promise<OperatorDeps> | null = null;

function traceDirDefault(env: NodeJS.ProcessEnv): string {
  const base = env.INFINIBOT_STATE_DIR || path.join(os.homedir(), ".infinibot");
  return path.join(base, "desktop-operator", "traces");
}

/** Process-wide operator deps (resident helpers stay warm between turns). */
export function operatorDeps(env: NodeJS.ProcessEnv = process.env): Promise<OperatorDeps> {
  shared ??= (async () => {
    const { getDesktopAdapter } = await import("../control/adapter.js");
    const adapter = await getDesktopAdapter(env);
    const brain = await resolveBrain(env);
    let orbPrivacy: OperatorDeps["orbPrivacy"];
    try {
      const { loadOrbSettings } = await import("../orb/settings.js");
      orbPrivacy = loadOrbSettings().privacy;
    } catch {
      orbPrivacy = undefined;
    }
    return {
      adapter,
      perception: new Perception({ adapter, brain: async () => brain, env }),
      brain,
      highlight: defaultHighlighter(env),
      traceDir: traceDirDefault(env),
      env,
      platform: process.platform,
      ...(orbPrivacy ? { orbPrivacy } : {}),
    };
  })();
  shared.catch(() => {
    shared = null;
  });
  return shared;
}

export function setOperatorDepsForTests(d: OperatorDeps | null): void {
  shared = d ? Promise.resolve(d) : null;
}

/** Owner-defined site shortcuts ("mail" → their webmail) the model should prefer. */
function shortcutsLine(env: NodeJS.ProcessEnv): string {
  try {
    const j = env.INFINIBOT_OPERATOR_SITES
      ? (JSON.parse(env.INFINIBOT_OPERATOR_SITES) as Record<string, string>)
      : {};
    const pairs = Object.entries(j).filter(([, v]) => typeof v === "string");
    return pairs.length ? `Site shortcuts: ${pairs.map(([k, v]) => `${k}=${v}`).join(", ")}\n` : "";
  } catch {
    return "";
  }
}

export function userMessage(
  task: string,
  screen: string,
  history: string[],
  env: NodeJS.ProcessEnv = {},
): string {
  return `${shortcutsLine(env)}${screen}\n\nTask: ${task}${history.length ? `\nDone so far:\n${history.join("\n")}` : ""}`;
}

/** Run one operator turn. */
export async function runOperator(
  req: OperatorRequest,
  depsIn?: OperatorDeps,
): Promise<OperatorResult> {
  const deps = depsIn ?? (await operatorDeps());
  const turnId = req.turnId ?? `op-${randomUUID().slice(0, 8)}`;
  const t0 = req.speechStartAt ?? Date.now();
  const startedAt = Date.now();
  const trace = new TurnTrace(turnId, t0, deps.traceDir, req.onTrace);
  const ctl = new AbortController();
  const onAbort = () => ctl.abort(req.signal?.reason ?? new Error("stopped"));
  if (req.signal?.aborted) onAbort();
  req.signal?.addEventListener("abort", onAbort, { once: true });
  const isFinal = typeof req.final === "function" ? req.final : () => req.final !== false;
  const ctx: ExecContext = {
    adapter: deps.adapter,
    perception: deps.perception,
    trace,
    guard: guardConfig(deps.orbPrivacy),
    signal: ctl.signal,
    runId: turnId,
    highlight: deps.highlight,
    highlightMs: Number(deps.env.INFINIBOT_OPERATOR_HIGHLIGHT_MS ?? OPERATOR_PROFILE.highlightMs),
    platform: deps.platform,
    env: deps.env,
    isFinal,
    confirmed: new Set((req.confirmedActions ?? []).map(actionKey)),
    window: req.preparedWindow ?? null,
    snap: null,
    backend: null,
    seen: new Map(),
  };
  trace.add({ kind: "start", note: req.task.slice(0, 200) });
  const history: string[] = [];
  let modelCalls = 0;
  let emptyPlans = 0;
  let steps = 0;
  const finish = (
    status: OperatorResult["status"],
    say: string,
    extra: Partial<OperatorResult> = {},
  ): OperatorResult => {
    req.signal?.removeEventListener("abort", onAbort);
    trace.add({
      kind: status === "cancelled" ? "cancel" : status === "done" ? "done" : "error",
      note: say,
    });
    return {
      status,
      say,
      turnId,
      steps,
      modelCalls,
      firstActionMs: trace.firstActAt(),
      totalMs: Date.now() - startedAt,
      trace: trace.entries,
      traceFile: trace.file,
      ...extra,
    };
  };

  try {
    // Confirmed actions from a previous "should I…?" run first.
    for (const a of req.confirmedActions ?? []) {
      const s0 = await perceive(ctx, ctx.window ?? (await activeWindow(deps.adapter)));
      if ("blocked" in s0) return finish("blocked", `I can't touch that window: ${s0.blocked}.`);
      const out = await execute(ctx, a);
      history.push(`${JSON.stringify(a)} → ${out.status}`);
    }

    // The task names an app / site ("in notes …", "open mail in chrome …"): get
    // there deterministically (no model call), unless the voice prep already did.
    if (!req.preparedWindow && !(req.confirmedActions ?? []).length) {
      const intent = detectEarlyIntent(req.task, deps.env);
      if (intent) {
        const a: OpAction = intent.url
          ? { do: "open_url", url: intent.url }
          : { do: "launch", app: intent.app!.label };
        const out = await execute(ctx, a);
        history.push(historyLine(a, out as { status: string; changed?: boolean }, ctx));
      }
    } else if (req.preparedWindow) {
      await deps.adapter.focus(req.preparedWindow).catch(() => undefined);
    }

    while (steps < OPERATOR_PROFILE.maxSteps) {
      steps++;
      if (!ctx.snap || steps > 1) {
        const s = await perceive(ctx, ctx.window ?? (await activeWindow(deps.adapter)));
        if ("blocked" in s) return finish("blocked", `I won't touch that window: ${s.blocked}.`);
      }
      const others = (await deps.adapter.listWindows().catch(() => []))
        .filter((w) => w.id !== ctx.window?.id)
        .map((w) => w.app || w.title)
        .slice(0, 8);
      const screen =
        (others.length ? `Other windows: ${others.join(", ")}\n` : "") +
        (ctx.snap ? describeSnapshot(ctx.snap, req.task) : "Window: none\nElements:\n(none)");
      const messages: BrainMessage[] = [
        { role: "system", content: OPERATOR_SYSTEM_PROMPT },
        { role: "user", content: userMessage(req.task, screen, history, deps.env) },
      ];
      let outcome: { kind: "continue" } | { kind: "end"; result: OperatorResult } = {
        kind: "continue",
      };
      let acted = 0;
      const planT0 = Date.now();
      modelCalls++;
      const stream = await streamActions(
        // A retry after an unusable plan samples a little to escape a degenerate decode.
        emptyPlans > 0
          ? { ...deps.brain, extra: { ...deps.brain.extra, temperature: 0.4 } }
          : deps.brain,
        messages,
        async (a) => {
          if (ctl.signal.aborted) return false;
          if (acted === 0)
            trace.add({ kind: "plan", ms: Date.now() - planT0, note: "first action line" });
          acted++;
          let out = await execute(ctx, a);
          if (out.status === "needs_final" && req.waitFinal) {
            trace.add({ kind: "confirm", action: a, note: "waiting for the final transcript" });
            await req.waitFinal();
            out = await execute(ctx, a);
          }
          if (out.status === "missing" || out.status === "error" || out.status === "blocked")
            trace.add({
              kind: out.status === "blocked" ? "blocked" : "error",
              action: a,
              note: `outcome ${out.status}${"error" in out ? `: ${out.error}` : ""}${"id" in out ? ` ${out.id}` : ""}`,
            });
          history.push(historyLine(a, out, ctx));
          switch (out.status) {
            case "done":
              outcome = { kind: "end", result: finish("done", out.say || "Done.") };
              return false;
            case "fail":
              outcome = { kind: "end", result: finish("failed", out.say) };
              return false;
            case "blocked":
              outcome = { kind: "end", result: finish("blocked", out.reason) };
              return false;
            case "needs_confirm":
              trace.add({ kind: "confirm", action: a, note: out.question });
              outcome = {
                kind: "end",
                result: finish("needs_confirm", out.question, {
                  pending: { action: out.action, question: out.question },
                }),
              };
              return false;
            case "needs_final":
              outcome = {
                kind: "end",
                result: finish(
                  "needs_confirm",
                  "Say it again when you're done talking and I'll do it.",
                  {
                    pending: { action: out.action, question: "final transcript" },
                  },
                ),
              };
              return false;
            case "missing":
            case "error":
              // Stale ids / failed act: re-perceive and re-plan.
              return false;
            case "ok":
              // The screen changed under the plan: later ids may be stale.
              return !out.screenChanged;
          }
          return true;
        },
        ctl.signal,
        deps.fetchFn,
      );
      trace.add({
        kind: "plan",
        ms: stream.ms,
        note: `model call ${modelCalls}: ${stream.completionTokens ?? "?"} tokens, first token ${stream.firstTokenMs ?? "?"} ms, prompt ${stream.promptTokens ?? "?"}: ${stream.text.replace(/\s+/g, " ").slice(0, 160)}`,
      });
      const o = outcome as { kind: "continue" } | { kind: "end"; result: OperatorResult };
      if (o.kind === "end") return o.result;
      if (acted === 0) {
        // The local brain occasionally decodes garbage ("!!!!…"): re-plan once before giving up.
        if (++emptyPlans <= 1 && !ctl.signal.aborted) continue;
        return finish("failed", "I couldn't work out what to do on this screen.");
      }
    }
    return finish("failed", "That took too many steps; I stopped.");
  } catch (e) {
    if (ctl.signal.aborted) return finish("cancelled", "Stopped.");
    return finish("error", e instanceof Error ? e.message : String(e));
  }
}
