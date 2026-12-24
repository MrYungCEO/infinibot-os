/**
 * Act while the user is still talking.
 *
 * Streaming STT sends the STABLE prefix of the utterance (two hypotheses
 * agree). Once the app / site of a desktop task is stable ("open gmail in
 * chrome and …", "in notes type …"), the operator starts SAFE, REVERSIBLE
 * prep at once:
 *   - focus the app, or launch it
 *   - open the URL in the browser
 *   - pre-fetch the window's accessibility tree (resident helper cache)
 *   - pre-fill the brain's prompt cache with system prompt + screen
 * Nothing that sends, deletes, submits or types runs before the final
 * transcript: that is the turn's job, behind the commit gate.
 *
 * A correction (the stable prefix changed) cancels prep derived from it
 * (voice-speculation.ts aborts the task's signal).
 */

import type { WindowRef } from "../control/adapter.js";
import { execute, perceive, defaultHighlighter, type ExecContext } from "./executor.js";
import { describeSnapshot } from "./perception.js";
import {
  OPERATOR_SYSTEM_PROMPT,
  operatorDeps,
  userMessage,
  type OperatorDeps,
} from "./operator.js";
import { guardConfig } from "./safety.js";
import { TurnTrace } from "./trace.js";

export { detectEarlyIntent, type EarlyIntent } from "./intent.js";
import { type EarlyIntent } from "./intent.js";

export interface PrepState {
  window: WindowRef | null;
  intent: EarlyIntent;
  /** ms from first partial to prep done. */
  ms: number;
  at: number;
  prefilled: boolean;
  actions: string[];
}

const prepared = new Map<
  string,
  { at: number; p: Promise<PrepState | null>; intent: EarlyIntent }
>();

export function takePrepared(callKey: string): Promise<PrepState | null> | null {
  const hit = prepared.get(callKey);
  if (!hit || Date.now() - hit.at > 60_000) return null;
  return hit.p;
}

export function clearPrepared(callKey: string): void {
  prepared.delete(callKey);
}

/** Run the safe prep for an intent (idempotent per call + intent). */
export function startPrep(
  callKey: string,
  intent: EarlyIntent,
  stable: string,
  signal: AbortSignal,
  depsIn?: OperatorDeps,
): Promise<PrepState | null> {
  const prev = prepared.get(callKey);
  if (prev && prev.intent.key === intent.key) return prev.p;
  const t0 = Date.now();
  const p = (async (): Promise<PrepState | null> => {
    const deps = depsIn ?? (await operatorDeps());
    const trace = new TurnTrace(`prep-${callKey}-${t0}`, t0, deps.traceDir);
    const ctx: ExecContext = {
      adapter: deps.adapter,
      perception: deps.perception,
      trace,
      guard: guardConfig(deps.orbPrivacy),
      signal,
      runId: `prep-${t0}`,
      highlight: deps.highlight ?? defaultHighlighter(deps.env),
      highlightMs: 0,
      platform: deps.platform,
      env: deps.env,
      isFinal: () => false, // prep never has side effects
      confirmed: new Set(),
      window: null,
      snap: null,
      backend: null,
      seen: new Map(),
    };
    const actions: string[] = [];
    void deps.perception.warm();
    if (intent.url) {
      const out = await execute(ctx, { do: "open_url", url: intent.url });
      actions.push(`open_url ${intent.url} → ${out.status}`);
    } else if (intent.app) {
      const out = await execute(ctx, { do: "launch", app: intent.app.label });
      actions.push(`launch ${intent.app.label} → ${out.status}`);
    }
    if (signal.aborted) return null;
    const snap = ctx.snap ?? (await perceive(ctx).then((s) => ("blocked" in s ? null : s)));
    if (!intent.url && !intent.app) actions.push(`prefetch ${ctx.window?.app ?? "?"}`);
    let prefilled = false;
    if (snap && "elements" in snap) {
      // Warm the brain's prompt cache with exactly the prefix the turn will send.
      try {
        const screen = describeSnapshot(snap, stable);
        const res = await (deps.fetchFn ?? fetch)(
          `${deps.brain.baseUrl.replace(/\/$/, "")}/chat/completions`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              ...(deps.brain.apiKey ? { authorization: `Bearer ${deps.brain.apiKey}` } : {}),
            },
            body: JSON.stringify({
              model: deps.brain.model,
              messages: [
                { role: "system", content: OPERATOR_SYSTEM_PROMPT },
                { role: "user", content: userMessage(stable, screen, [], deps.env) },
              ],
              max_tokens: 1,
              temperature: 0,
              ...deps.brain.extra,
            }),
            signal,
          },
        );
        prefilled = res.ok;
        await res.text().catch(() => "");
      } catch {
        prefilled = false;
      }
    }
    trace.add({ kind: "early", note: actions.join("; ") || "prefetch", ms: Date.now() - t0 });
    return { window: ctx.window, intent, ms: Date.now() - t0, at: Date.now(), prefilled, actions };
  })().catch(() => null);
  prepared.set(callKey, { at: Date.now(), p, intent });
  return p;
}
