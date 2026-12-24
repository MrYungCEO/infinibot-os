/**
 * Voice ⇄ desktop operator glue.
 *
 *   /api/voice/partial (stable prefix) → operatorOnPartial: once the app / site
 *       is stable, safe prep starts (launch / focus / open URL / tree prefetch /
 *       prompt prefill) as a `safe` speculative task: a correction cancels it.
 *   /api/voice/turn (final or speculative) → maybeRunOperatorTurn: desktop
 *       tasks run in the lean operator instead of the chat agent. Side effects
 *       wait for the final transcript (commit gate); destructive / external acts
 *       ask "should I…?" and the next "yes" resumes exactly that action.
 *   barge-in / "stop" → cancelOperator: aborts the running loop at once.
 *
 * Routing: the voice fast path (voice-desktop/intent.ts, another branch) owns
 * simple one-step window intents; when its classifier is present only
 * "complex-desktop" utterances come here. Without it, a local heuristic decides.
 */

import type { VoiceSpeculationHub } from "./voice-speculation.js";

export type DesktopClass = "simple" | "window-multi" | "complex-desktop" | "none";

const QUESTION =
  /^\s*(what|why|how|who|when|where|which|is|are|do|does|can you tell|tell me|explain)\b/i;
const VERBS =
  /\b(click|tap|press|hit|type|write|enter|select|choose|pick|scroll|search|find|fill|save|submit|send|reply|compose|open|go to|navigate|close|check|uncheck|toggle|switch to|download|export|delete)\b/i;
const UI =
  /\b(button|link|tab|menu|field|box|window|page|site|email|emails|mail|message|inbox|invoice|invoices|file|document|doc|note|notes|dialog|setting|settings|chrome|browser|firefox|editor|notepad|gmail|youtube|calculator|terminal)\b/i;

/** Local fallback classifier (used when the fast path's classifier is absent). */
export function heuristicDesktopClass(text: string): DesktopClass {
  const t = text.trim();
  if (!t || QUESTION.test(t)) return "none";
  if (!VERBS.test(t)) return "none";
  if (!UI.test(t) && !/\b(in|on)\s+(chrome|notes|the browser|firefox)\b/i.test(t)) return "none";
  // In-app steps (click / type / search / save / select) or chained steps → operator.
  if (
    /\b(click|tap|press|type|write|select|choose|scroll|search|fill|save|submit|send|reply|export|download|delete|check)\b/i.test(
      t,
    ) ||
    /\b(and|then)\b/i.test(t)
  )
    return "complex-desktop";
  return "simple";
}

let fastPathClassifier: ((t: string) => DesktopClass) | null | undefined;

async function classifier(): Promise<(t: string) => DesktopClass> {
  if (fastPathClassifier === undefined) {
    try {
      // Owned by the voice-desktop fast path branch; absent here until it merges.
      const spec = "../../desktop/voice-desktop/intent.js";
      const m = (await import(/* @vite-ignore */ spec)) as {
        classifyDesktopUtterance?: (t: string) => DesktopClass;
      };
      fastPathClassifier =
        typeof m.classifyDesktopUtterance === "function" ? m.classifyDesktopUtterance : null;
    } catch {
      fastPathClassifier = null;
    }
  }
  return fastPathClassifier ?? heuristicDesktopClass;
}

export function setDesktopClassifierForTests(
  fn: ((t: string) => DesktopClass) | null | undefined,
): void {
  fastPathClassifier = fn;
}

/** Owner kill switch: voice.desktopOperator = false in config, or env. */
function operatorEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (/^(0|false|off|no)$/i.test(env.INFINIBOT_DESKTOP_OPERATOR ?? "")) return false;
  return true;
}

export async function isOperatorUtterance(text: string): Promise<boolean> {
  if (!operatorEnabled()) return false;
  const c = (await classifier())(text);
  if (c === "complex-desktop") return true;
  // Without the fast path in this build, the operator also does simple intents.
  return c === "simple" && (await classifier()) === heuristicDesktopClass;
}

// ── per-call state ────────────────────────────────────────────────────────────

interface CallOp {
  ctl: AbortController;
  task: string;
}
const running = new Map<string, CallOp>();
const pendingConfirm = new Map<
  string,
  { task: string; action: unknown; question: string; at: number }
>();
const firstPartialAt = new Map<string, number>();

/** Barge-in / call end / "stop": abort the operator for this call. */
export function cancelOperator(callKey: string, reason = "barge-in"): boolean {
  const op = running.get(callKey);
  if (!op) return false;
  op.ctl.abort(new Error(reason));
  running.delete(callKey);
  return true;
}

/** One stable-prefix update: start safe prep when the target is stable. */
export function operatorOnPartial(
  hub: VoiceSpeculationHub,
  input: { callKey: string; agentId: string; stable: string; corrected?: boolean },
): { prep: "started" | "duplicate" | "none" | "rejected" } {
  if (!operatorEnabled() || !input.stable.trim()) return { prep: "none" };
  if (!firstPartialAt.has(input.callKey)) firstPartialAt.set(input.callKey, Date.now());
  // "stop" while the operator runs.
  if (running.has(input.callKey) && /^\s*(stop|cancel|abort|never ?mind)\b/i.test(input.stable)) {
    cancelOperator(input.callKey, "stop");
    return { prep: "none" };
  }
  const inAppVerb = IN_APP_START.test(input.stable);
  if (
    !inAppVerb &&
    heuristicDesktopClass(`${input.stable} click`) === "none" &&
    !/\b(open|launch|go to|in|on)\b/i.test(input.stable)
  )
    return { prep: "none" };
  let intent: import("../../desktop/operator/early.js").EarlyIntent | null = null;
  // Synchronous detection keeps partial acks fast; the prep itself is async.
  try {
    intent = earlyMod?.detectEarlyIntent(input.stable) ?? null;
  } catch {
    intent = null;
  }
  if (!earlyMod) void loadEarly();
  // No app / site named ("click the blue Export button"): still pre-read the
  // focused window's tree and warm the prompt once the in-app verb is stable.
  if (!intent && (inAppVerb || heuristicDesktopClass(input.stable) === "complex-desktop"))
    intent = { key: "active" };
  if (!intent || !earlyMod) return { prep: "none" };
  const mod = earlyMod;
  const it = intent;
  const res = hub.speculate(input.callKey, input.agentId, {
    key: `desktop-operator:prep:${it.key}`,
    prefix: input.stable,
    safe: true,
    run: (signal) => mod.startPrep(input.callKey, it, input.stable, signal),
  });
  return {
    prep:
      res.state === "running"
        ? "started"
        : res.state === "duplicate"
          ? "duplicate"
          : res.state === "rejected"
            ? "rejected"
            : "none",
  };
}

/** "Click the blue…", "Type hello…": an in-app command, even before its target noun is stable. */
const IN_APP_START =
  /^\s*(click|tap|press|hit|type|select|choose|pick|scroll|search|fill|check|uncheck|toggle)\s+\S+/i;

let earlyMod: typeof import("../../desktop/operator/early.js") | null = null;
async function loadEarly() {
  earlyMod ??= await import("../../desktop/operator/early.js");
  return earlyMod;
}
/** Load the prep module ahead of the first partial (gateway start). */
export function preloadOperator(): Promise<void> {
  return loadEarly().then(() => undefined);
}

export interface OperatorTurnInput {
  message: string;
  callKey: string;
  signal: AbortSignal;
  /** Speculative turn: side effects wait for this. */
  waitFinal?: () => Promise<void>;
  onDelta: (text: string) => void;
}

export interface OperatorTurnResult {
  text: string;
  status: string;
  firstActionMs: number | null;
  totalMs: number;
  turnId: string;
  traceFile: string | null;
  prepMs?: number;
}

/** Run the operator when the utterance is a desktop task (or answers its question). Null = not ours. */
export async function maybeRunOperatorTurn(
  input: OperatorTurnInput,
): Promise<OperatorTurnResult | null> {
  const { message, callKey } = input;
  const pending = pendingConfirm.get(callKey);
  const { isAffirmative, isStopUtterance } = await import("../../desktop/operator/safety.js");
  if (running.has(callKey) && isStopUtterance(message)) {
    cancelOperator(callKey, "stop");
    input.onDelta("Stopped.");
    return {
      text: "Stopped.",
      status: "cancelled",
      firstActionMs: null,
      totalMs: 0,
      turnId: "",
      traceFile: null,
    };
  }
  let confirmed: unknown[] = [];
  let task = message;
  if (pending && Date.now() - pending.at < 120_000) {
    pendingConfirm.delete(callKey);
    if (isAffirmative(message)) {
      confirmed = [pending.action];
      task = pending.task;
    } else if (/^\s*(no|nope|don'?t|cancel|stop)\b/i.test(message)) {
      input.onDelta("Okay, I won't.");
      return {
        text: "Okay, I won't.",
        status: "declined",
        firstActionMs: null,
        totalMs: 0,
        turnId: "",
        traceFile: null,
      };
    }
  }
  if (!confirmed.length && !(await isOperatorUtterance(message))) return null;

  const early = await loadEarly();
  const prepP = early.takePrepared(callKey);
  const speechStartAt = firstPartialAt.get(callKey);
  firstPartialAt.delete(callKey);
  const prep = prepP
    ? await Promise.race([prepP, new Promise<null>((r) => setTimeout(() => r(null), 4_000))])
    : null;
  early.clearPrepared(callKey);

  cancelOperator(callKey, "superseded");
  const ctl = new AbortController();
  const onAbort = () => ctl.abort(input.signal.reason ?? new Error("cancelled"));
  input.signal.addEventListener("abort", onAbort, { once: true });
  running.set(callKey, { ctl, task });
  let final = !input.waitFinal;
  const waitFinal = input.waitFinal
    ? async () => {
        await input.waitFinal!();
        final = true;
      }
    : undefined;
  try {
    const { runOperator } = await import("../../desktop/operator/operator.js");
    const r = await runOperator({
      task,
      callKey,
      signal: ctl.signal,
      ...(speechStartAt ? { speechStartAt } : {}),
      final: () => final,
      ...(waitFinal ? { waitFinal } : {}),
      preparedWindow: prep?.window ?? null,
      confirmedActions: confirmed as never[],
    });
    if (r.status === "needs_confirm" && r.pending && r.pending.question !== "final transcript")
      pendingConfirm.set(callKey, {
        task,
        action: r.pending.action,
        question: r.pending.question,
        at: Date.now(),
      });
    input.onDelta(r.say);
    return {
      text: r.say,
      status: r.status,
      firstActionMs: r.firstActionMs,
      totalMs: r.totalMs,
      turnId: r.turnId,
      traceFile: r.traceFile,
      ...(prep ? { prepMs: prep.ms } : {}),
    };
  } finally {
    input.signal.removeEventListener("abort", onAbort);
    if (running.get(callKey)?.ctl === ctl) running.delete(callKey);
  }
}
