/**
 * ONE classifier for "the AI brain failed" errors — CLI coders (Claude Code,
 * Codex, Grok, Gemini, OpenCode) and API providers alike. Used by the chat
 * error card, Settings › Coders (Test / last error) and the gateway, so the
 * same raw error always gets the same friendly explanation and fix.
 *
 * Pure and dependency-free (imported by the gateway and the browser UI).
 * The raw text is always returned untouched in `raw` for "Show details".
 */

export type BrainErrorKind =
  | "tool_schema"
  | "model_unavailable"
  | "cli_outdated"
  | "signed_out"
  | "bad_key"
  | "billing"
  | "quota"
  | "outage"
  | "network"
  | "no_brain"
  | "unknown";

export type BrainErrorAction =
  | "restart_chat"
  | "pick_model"
  | "update_cli"
  | "sign_in"
  | "open_brain_setup"
  | "switch_brain"
  | "retry"
  | "wait";

export type BrainErrorInfo = {
  kind: BrainErrorKind;
  /** Short headline, plain words. */
  title: string;
  /** One or two sentences: what happened + what to do. */
  message: string;
  /** Fixes in priority order (first = the main button). */
  actions: BrainErrorAction[];
  /** CLI backend id (claude-code / codex / grok / gemini / opencode) when known. */
  backend?: string;
  /** Provider id for deep links (/setup?step=model&provider=<id>). */
  provider?: string;
  /** The model named in the error (or the one the turn used). */
  model?: string;
  /** Seconds until a limit resets, when the error says so. */
  retryAfterSec?: number;
  raw: string;
};

const CLI_LABELS: Record<string, string> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  grok: "Grok",
  "grok-build": "Grok",
  gemini: "Gemini CLI",
  opencode: "OpenCode",
};

const CLI_PROVIDER: Record<string, string> = {
  "claude-code": "anthropic",
  codex: "openai",
  grok: "xai",
  "grok-build": "xai",
  gemini: "google",
  opencode: "opencode",
};

/** Normalise the many spellings of a CLI id ("claude", "claude-cli", "Claude Code"). */
export function normalizeBrainBackend(raw: string | undefined | null): string | undefined {
  const v = String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-");
  if (!v) return undefined;
  if (/^claude(-code|-cli)?$|^cc$/.test(v)) return "claude-code";
  if (/^codex(-cli)?$/.test(v)) return "codex";
  if (/^grok(-build|-cli)?$/.test(v)) return "grok";
  if (/^gemini(-cli)?$/.test(v)) return "gemini";
  if (/^opencode(-cli)?$|^open-code$/.test(v)) return "opencode";
  return v;
}

export function brainBackendLabel(backend: string | undefined): string {
  return (backend && CLI_LABELS[backend]) || "Your AI";
}

function detectBackend(raw: string): string | undefined {
  const m = raw.match(/\b(Claude Code|Codex|Grok(?: Build)?|Gemini CLI|OpenCode)\b/i);
  return m ? normalizeBrainBackend(m[1]!.replace(/ build| cli/i, "")) : undefined;
}

function detectProvider(raw: string, backend?: string): string | undefined {
  if (/openrouter/i.test(raw)) return "openrouter";
  if (/anthropic|claude/i.test(raw)) return "anthropic";
  if (/openai|chatgpt|gpt-\d/i.test(raw)) return "openai";
  if (/\bx\.ai\b|xai|grok/i.test(raw)) return "xai";
  if (/google|gemini|vertex/i.test(raw)) return "google";
  return backend ? CLI_PROVIDER[backend] : undefined;
}

function detectModel(raw: string): string | undefined {
  const quoted = raw.match(/model[^"'`\n]{0,24}["'`]([\w.:/@-]{3,80})["'`]/i);
  if (quoted) return quoted[1];
  const bare = raw.match(
    /\b(claude-[\w.-]+|gpt-[\w.-]+|o\d-[\w.-]+|grok-[\w.-]+|gemini-[\w.-]+)\b/i,
  );
  return bare?.[1];
}

/** "try again in 2 hours" / "resets in 45 minutes" / "retry after 30s" → seconds. */
export function parseRetryAfterSec(raw: string): number | undefined {
  const m = raw.match(
    /(?:in|after|retry[- ]after:?)\s*(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b/i,
  );
  if (!m) return undefined;
  const n = parseFloat(m[1]!);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  const unit = m[2]!.toLowerCase();
  return Math.round(unit.startsWith("h") ? n * 3600 : unit.startsWith("m") ? n * 60 : n);
}

/** "about 2 hours" / "45 min" / "30 seconds". */
export function formatWait(sec: number): string {
  if (sec >= 5400) return `about ${Math.round(sec / 3600)} hours`;
  if (sec >= 3000) return "about an hour";
  if (sec >= 90) return `${Math.round(sec / 60)} min`;
  return `${Math.max(1, Math.round(sec))} seconds`;
}

// Order matters: the first rule that matches wins.
const RULES: Array<{ kind: BrainErrorKind; re: RegExp }> = [
  {
    kind: "tool_schema",
    re: /input_schema|tools\.\d+\.|does not support (?:oneOf|allOf|anyOf)|invalid (?:tool|function) (?:schema|parameters)|tool[_ ]?(?:definition|schema) (?:is )?invalid|Invalid schema for function/i,
  },
  {
    kind: "cli_outdated",
    re: /(?:please |you need to )?(?:update|upgrade) (?:to )?(?:the )?(?:latest|newer|new) (?:version|release)|(?:cli|client|version) (?:is )?(?:too old|outdated|no longer supported|deprecated)|unsupported (?:cli|client) version|requires (?:a )?newer version|minimum (?:supported )?version|unknown (?:option|argument|flag)[: ]+'?--|error: unknown option/i,
  },
  {
    kind: "model_unavailable",
    re: /model\b[^\n]{0,80}?(?:not found|not available|does not exist|is not supported|isn'?t supported|unavailable|deprecated|retired|has been (?:deprecated|removed|shut down)|not allowed)|(?:unknown|invalid|unsupported) model|no access to (?:the )?model|do(?:es)? not have access to (?:the )?model|model_not_found|not_found_error[^\n]{0,40}model|There's an issue with the selected model|selected model .{0,40}(?:may not exist|not have access)/i,
  },
  {
    kind: "no_brain",
    re: /no (?:model|provider|brain|ai) (?:is )?(?:configured|selected|set up)|no api key found for provider|choose (?:a|an) (?:ai|model) first/i,
  },
  {
    kind: "billing",
    re: /credit balance (?:is )?too low|insufficient (?:credits|balance|funds)|billing|payment (?:failed|required)|update your payment method|out of credits|add (?:usage )?credits|\b402\b/i,
  },
  {
    kind: "quota",
    re: /usage limit|rate[ _-]?limit|limit reached|hit your (?:usage )?limit|quota|too many requests|\b429\b|resource[_ ]exhausted|out of messages|try again (?:at|in|after)|overloaded_error.*rate/i,
  },
  {
    kind: "bad_key",
    re: /invalid (?:x-)?api[ _-]?key|incorrect api key|api key (?:is )?(?:invalid|missing|not valid|expired)|no api key|missing (?:an )?api key|authentication_error.*api key|permission_error|\b403\b/i,
  },
  {
    kind: "signed_out",
    re: /not (?:signed|logged) in|please (?:run )?\/?login|run `?\w+ (?:auth )?login|login required|sign in (?:again|to)|unauthori[sz]ed|\b401\b|invalid (?:credentials|token)|authentication (?:failed|required)|oauth token (?:has )?expired|credentials? (?:expired|not found)|session expired/i,
  },
  {
    kind: "outage",
    re: /\b5\d\d\b|overloaded|service unavailable|internal server error|bad gateway|gateway time-?out|api_error|server error|temporarily unavailable|capacity/i,
  },
  {
    kind: "network",
    re: /ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|socket hang up|network (?:error|is unreachable)|fetch failed|getaddrinfo|connection (?:error|refused|reset|closed)|offline|ERR_NETWORK/i,
  },
];

export function classifyBrainError(
  raw: string | undefined | null,
  ctx: { backend?: string; model?: string; provider?: string } = {},
): BrainErrorInfo {
  const text = String(raw ?? "").trim();
  const backend = normalizeBrainBackend(ctx.backend) ?? detectBackend(text);
  const label = brainBackendLabel(backend);
  const provider = ctx.provider ?? detectProvider(text, backend);
  const model = detectModel(text) ?? ctx.model;
  const kind = RULES.find((r) => r.re.test(text))?.kind ?? "unknown";
  const retryAfterSec = kind === "quota" ? parseRetryAfterSec(text) : undefined;
  const base = { kind, backend, provider, model, raw: text } as const;
  switch (kind) {
    case "tool_schema":
      return {
        ...base,
        title: "InfiniBot sent an incompatible tool definition",
        message: "We've fixed it on our side. Restart this chat to continue.",
        actions: ["restart_chat", "retry"],
      };
    case "model_unavailable":
      return {
        ...base,
        title: "This model isn't available",
        message: `${model ? `${model} isn't` : "This model isn't"} available on your plan or account. Pick another model.`,
        actions: ["pick_model", "switch_brain"],
      };
    case "cli_outdated":
      return {
        ...base,
        title: `${label} needs an update`,
        message: `Your ${label} is too old for this. Update it in one click, then try again.`,
        actions: ["update_cli", "retry"],
      };
    case "signed_out":
      return {
        ...base,
        title: "You're signed out",
        message: `${label} isn't signed in any more. Sign in again to continue.`,
        actions: ["sign_in", "open_brain_setup"],
      };
    case "bad_key":
      return {
        ...base,
        title: "Your API key didn't work",
        message: "The key is missing, wrong or has no access. Add a working key in AI Brain setup.",
        actions: ["open_brain_setup", "switch_brain"],
      };
    case "billing":
      return {
        ...base,
        title: "Your account is out of credits",
        message: "Add credits or a payment method with your provider, or switch to another brain.",
        actions: ["switch_brain", "open_brain_setup"],
      };
    case "quota":
      return {
        ...base,
        retryAfterSec,
        title: "You've hit your plan's limit for now",
        message: retryAfterSec
          ? `It resets in ${formatWait(retryAfterSec)}. Wait, or switch to another brain now.`
          : "Wait a little, or switch to another brain now.",
        actions: ["switch_brain", "wait"],
      };
    case "outage":
      return {
        ...base,
        title: "The AI service is having trouble",
        message: "This is on the provider's side. Try again in a moment, or switch brain.",
        actions: ["retry", "switch_brain"],
      };
    case "network":
      return {
        ...base,
        title: "Couldn't reach the AI service",
        message: "Check the internet connection, then try again.",
        actions: ["retry"],
      };
    case "no_brain":
      return {
        ...base,
        title: "No AI brain is set up",
        message: "Choose an AI brain to chat with.",
        actions: ["open_brain_setup"],
      };
    default:
      return {
        ...base,
        title: "That message didn't go through",
        message: "Try again. If it keeps happening, open Show details.",
        actions: ["retry", "switch_brain"],
      };
  }
}
