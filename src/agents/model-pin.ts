/**
 * Chat / channel turns and the model the user picked.
 *
 * 11-04 bug: with a CLI brain picked (Grok Build), turns that Grok could not
 * answer (usage limit) were re-run on the CLI-routing fallback chain and came
 * back from Claude Code, with nothing on screen saying so.
 *
 *   - A thread whose model the user picked (session modelOverride) on a
 *     subscription CLI is pinned: runWithModelFallback({ strict }) runs only
 *     that CLI, and its failure is shown.
 *   - Unpinned runs keep the configured fallback chain, but a reply from a
 *     different provider than the one requested is announced every time
 *     (`notice` event, kind "cli_fallback"), never silent.
 */

import { emitAgentEvent } from "../infra/agent-events.js";

/** Subscription CLI providers (claude-cli, codex-cli, gemini-cli, grok-cli, opencode-cli). */
const CLI_PROVIDER = /^(claude|codex|gemini|grok|opencode)-cli$/;

const CLI_LABELS: Record<string, string> = {
  "claude-cli": "Claude Code",
  "codex-cli": "Codex",
  "gemini-cli": "Gemini CLI",
  "grok-cli": "Grok Build",
  "opencode-cli": "OpenCode",
};

export function modelRefLabel(provider: string, model?: string): string {
  const cli = CLI_LABELS[provider];
  if (cli) return model && model !== "default" ? `${cli} (${model})` : cli;
  return model ? `${provider}/${model}` : provider;
}

/**
 * True when no other model may answer for this run: the requested model is a
 * subscription CLI, either the thread's pick (session modelOverride) or the
 * agent's brain from the CLI routing order. Its failure is shown instead of
 * being re-run on the next CLI (11-04: Grok usage limit → Claude answered).
 * `cliRouting.failover: true` restores cross-CLI failover for unpinned runs.
 */
export function isPinnedCliRun(params: {
  provider: string;
  model: string;
  entry?: { modelOverride?: string; providerOverride?: string } | null;
  cfg?: { cliRouting?: { failover?: boolean } } | null;
}): boolean {
  if (!CLI_PROVIDER.test(params.provider)) return false;
  const override = params.entry?.modelOverride?.trim();
  const overrideProvider = params.entry?.providerOverride?.trim();
  const isThreadPick =
    Boolean(override) &&
    (!overrideProvider || overrideProvider === params.provider) &&
    override === params.model;
  if (isThreadPick) return true;
  return params.cfg?.cliRouting?.failover !== true;
}

/** One log line per turn: requested → answered, pinned or not. */
export function describeTurnModel(params: {
  runId: string;
  sessionKey?: string;
  requested: { provider: string; model: string };
  used?: { provider: string; model: string };
  pinned: boolean;
}): string {
  const req = `${params.requested.provider}/${params.requested.model}`;
  const used = params.used ? `${params.used.provider}/${params.used.model}` : req;
  return `[model] run ${params.runId} requested=${req} answered=${used}${params.pinned ? " pinned=strict" : ""}${params.sessionKey ? ` session=${params.sessionKey}` : ""}`;
}

/**
 * Plain-language reason a model could not answer (shown to the user).
 * Maps the classified failover reason + provider to "Claude Code hit its usage
 * limit" instead of "rate_limit".
 */
export function plainFallbackReason(provider: string, reasonOrError?: string): string | undefined {
  const raw = reasonOrError?.trim();
  if (!raw) return undefined;
  const who = CLI_LABELS[provider] ?? provider;
  const text = raw.toLowerCase();
  if (
    text === "rate_limit" ||
    /usage limit|rate.?limit|quota|5-hour|too many requests/.test(text)
  ) {
    return `${who} hit its usage limit`;
  }
  if (text === "billing" || /credit|payment|billing/.test(text)) {
    return `${who} is out of credits`;
  }
  if (text === "timeout" || /timed? ?out|deadline/.test(text)) {
    return `${who} took too long to answer`;
  }
  if (
    text === "auth" ||
    /no credentials|no api key|unauthori[sz]ed|not signed in|log ?in/.test(text)
  ) {
    return `${who} isn't signed in (no valid credentials)`;
  }
  if (text === "model_not_found") return `${who} no longer offers that model`;
  return raw.replace(/\s+/g, " ").slice(0, 160);
}

/**
 * The reply came from another model than requested (configured fallback chain
 * or the automatic limit/timeout/no-credentials fallback): tell the user, every
 * time. Returns the message (null = same model).
 */
export function announceModelSwitch(params: {
  runId: string;
  sessionKey?: string;
  requested: { provider: string; model: string };
  used: { provider: string; model: string };
  reason?: string;
  /** runWithModelFallback attempts: the first failure is the reason. */
  attempts?: ReadonlyArray<{ reason?: string; error?: string }>;
  emit?: typeof emitAgentEvent;
}): string | null {
  if (params.requested.provider === params.used.provider) {
    // Same provider, other model: only a switch when a real failure caused it.
    if (params.requested.model === params.used.model || !params.attempts?.length) return null;
  }
  const first = params.attempts?.[0];
  const reason = plainFallbackReason(
    params.requested.provider,
    params.reason ?? first?.reason ?? first?.error,
  );
  const from = modelRefLabel(params.requested.provider, params.requested.model);
  const to = modelRefLabel(params.used.provider, params.used.model);
  const why = reason ? `${reason}, so ` : `${from} couldn't answer, so `;
  // Only agent-default / unpinned runs are ever switched, so never "you picked".
  const message = `${why}this reply came from ${to}.`;
  (params.emit ?? emitAgentEvent)({
    runId: params.runId,
    stream: "notice",
    ...(params.sessionKey ? { sessionKey: params.sessionKey } : {}),
    data: {
      kind: "cli_fallback",
      level: "warning",
      from,
      to,
      message,
    },
  });
  return message;
}

/**
 * May a failed run be retried once on another model automatically?
 * No when the user chose the model for this thread (session modelOverride), or
 * config explicitly sets cliRouting.failover:false (the setting,
 * commit 51e969873: a failed brain is shown, never silently replaced). Only the
 * agent's default brain / unpinned models may switch, and only for the
 * limit / timeout / no-credentials classes (see isAutoFallbackReason).
 */
export function resolveAutoFallbackPolicy(params: {
  provider: string;
  model: string;
  entry?: { modelOverride?: string; providerOverride?: string } | null;
  cfg?: { cliRouting?: { failover?: boolean } } | null;
}): { allowed: boolean; why: "default" | "thread-pick" | "failover-off" } {
  const override = params.entry?.modelOverride?.trim();
  const overrideProvider = params.entry?.providerOverride?.trim();
  if (
    override &&
    override === params.model &&
    (!overrideProvider || overrideProvider === params.provider)
  ) {
    return { allowed: false, why: "thread-pick" };
  }
  if (params.cfg?.cliRouting?.failover === false) return { allowed: false, why: "failover-off" };
  return { allowed: true, why: "default" };
}

/** Message shown instead of switching, when the model could not answer and may not be replaced. */
export function describeBlockedFallback(params: {
  provider: string;
  model: string;
  reason?: string;
  suggested?: { provider: string; model: string };
}): string {
  const from = modelRefLabel(params.provider, params.model);
  const why = plainFallbackReason(params.provider, params.reason) ?? `${from} couldn't answer`;
  const tail = params.suggested
    ? ` I didn't switch models because you chose ${from}. To continue now, pick ${modelRefLabel(params.suggested.provider, params.suggested.model)} in the model picker.`
    : ` I didn't switch models because you chose ${from}. Pick another model in the model picker to continue.`;
  return `${why}.${tail}`;
}
