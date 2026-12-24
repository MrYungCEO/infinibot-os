/**
 * Voice brain pin — the model the owner picked on the Voice page answers the
 * call, and only that model.
 *
 * 11-04 bug: the owner picked Grok (`grok-cli/default`). Grok Build hit its
 * free usage limit, and the agent run's model fallback chain (the CLI-routing
 * order grok-cli → claude-cli → …) silently re-ran the turn on
 * `claude-cli/sonnet`, so the call was answered by Claude Code. A picked brain
 * is now a strict pin (agentCommand `strictModel` → runWithModelFallback
 * `strict`): when it fails, the caller hears which brain failed and why, and
 * nothing else answers in its place.
 *
 * Pure and dependency-free (unit tested in node).
 */

/** `<provider>/<model>` → plain-language brain name ("Grok", "Claude", "OpenRouter · x-ai/grok-4"). */
const CLI_BRAIN_NAMES: Record<string, string> = {
  "claude-cli": "Claude",
  "codex-cli": "ChatGPT Codex",
  "gemini-cli": "Gemini",
  "grok-cli": "Grok",
  "opencode-cli": "OpenCode",
};

export function voiceBrainLabel(model: string): string {
  const ref = model.trim();
  const i = ref.indexOf("/");
  const provider = i < 0 ? ref : ref.slice(0, i);
  const name = i < 0 ? "" : ref.slice(i + 1);
  const cli = CLI_BRAIN_NAMES[provider];
  if (cli) return cli;
  return name ? name : provider || "the voice brain";
}

export type VoiceBrainFailureReason =
  | "rate_limit"
  | "auth"
  | "billing"
  | "timeout"
  | "model_not_found"
  | "unavailable"
  | "unknown";

/** Why a pinned brain's run failed, from a FailoverError (`.reason`) or its message. */
export function classifyVoiceBrainFailure(err: unknown): VoiceBrainFailureReason {
  const reason = (err as { reason?: unknown } | null)?.reason;
  if (
    reason === "rate_limit" ||
    reason === "auth" ||
    reason === "billing" ||
    reason === "timeout" ||
    reason === "model_not_found"
  )
    return reason;
  const msg = errorText(err);
  if (/\(rate_limit\)|usage limit|rate.?limit|too many requests|\b429\b|cooldown/i.test(msg))
    return "rate_limit";
  if (/\(billing\)|billing|insufficient (credit|quota|funds)|\b402\b/i.test(msg)) return "billing";
  if (
    /\(auth\)|signed.?out|not (logged|signed) in|unauthori[sz]ed|\b401\b|\b403\b|api key/i.test(msg)
  )
    return "auth";
  if (/\(timeout\)|timed? ?out|deadline/i.test(msg)) return "timeout";
  if (/\(model_not_found\)|model not found|unknown model|no such model/i.test(msg))
    return "model_not_found";
  if (/ENOENT|not installed|command not found|spawn .* failed/i.test(msg)) return "unavailable";
  return "unknown";
}

function errorText(err: unknown): string {
  if (err instanceof Error) {
    const cause = (err as Error & { cause?: unknown }).cause;
    return `${err.message}${cause instanceof Error ? ` ${cause.message}` : ""}`;
  }
  if (typeof err === "string") return err;
  const message = (err as { message?: unknown } | null)?.message;
  return typeof message === "string" ? message : "";
}

const REASON_PHRASE: Record<VoiceBrainFailureReason, string> = {
  rate_limit: "it has hit its usage limit for now",
  auth: "it isn't signed in",
  billing: "its account is out of credit",
  timeout: "it took too long to respond",
  model_not_found: "that model isn't available any more",
  unavailable: "it isn't installed on this computer",
  unknown: "it returned an error",
};

/**
 * What the caller hears when the pinned brain fails. Says which brain, why,
 * that nothing else answered, and what to do.
 */
export function voiceBrainFailureNotice(model: string, err: unknown): string {
  const name = voiceBrainLabel(model);
  const why = REASON_PHRASE[classifyVoiceBrainFailure(err)];
  return `${name} couldn't answer: ${why}. I didn't switch to another brain. Pick a different brain on the Voice page, or try again later.`;
}

/** One log line per voice turn: which backend / brain the turn resolved to. */
export function describeVoiceRouting(r: {
  backend: string;
  primaryModel?: string;
  brainPinned?: boolean;
  cliTarget?: { label?: string; cliType?: string } | null;
  callerIsOwner: boolean;
  provider: string;
}): string {
  const parts = [`provider=${r.provider}`, `owner=${r.callerIsOwner ? "yes" : "no"}`];
  if (r.cliTarget) {
    parts.push(
      `route=cli-session`,
      `cli=${r.cliTarget.cliType ?? "?"}`,
      `session="${r.cliTarget.label ?? ""}"`,
    );
  } else if (r.backend !== "gateway") {
    parts.push(`route=cli-backend`, `backend=${r.backend}`);
  } else {
    parts.push(
      `route=gateway`,
      `brain=${r.primaryModel ?? "agent-default"}`,
      ...(r.primaryModel ? [`pinned=${r.brainPinned ? "strict" : "no"}`] : []),
    );
  }
  return `[voice] turn routing: ${parts.join(" ")}`;
}

// ── last failure (shown on the Voice page's brain status) ───────────────────

export type VoiceBrainFailure = {
  model: string;
  reason: VoiceBrainFailureReason;
  message: string;
  notice: string;
  at: number;
};

let lastFailure: VoiceBrainFailure | null = null;

/** Remember the pinned brain's failure (process-local; cleared by a success or a new pick). */
export function recordVoiceBrainFailure(
  model: string,
  err: unknown,
  now = Date.now(),
): VoiceBrainFailure {
  lastFailure = {
    model,
    reason: classifyVoiceBrainFailure(err),
    message: errorText(err).slice(0, 400),
    notice: voiceBrainFailureNotice(model, err),
    at: now,
  };
  return lastFailure;
}

/** The pinned brain answered: drop its stale failure. */
export function clearVoiceBrainFailure(model?: string): void {
  if (!model || lastFailure?.model === model) lastFailure = null;
}

/** Last failure of the current brain within `maxAgeMs` (default 30 min), else null. */
export function lastVoiceBrainFailure(
  currentModel: string | null | undefined,
  now = Date.now(),
  maxAgeMs = 30 * 60_000,
): VoiceBrainFailure | null {
  if (!lastFailure || !currentModel || lastFailure.model !== currentModel) return null;
  return now - lastFailure.at <= maxAgeMs ? lastFailure : null;
}
