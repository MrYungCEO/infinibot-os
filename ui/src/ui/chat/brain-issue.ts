/**
 * Chat turn failed because of the AI brain (sign-in, key, quota, billing,
 * outage, no brain, model gone) → an inline card with the reason and
 * "Fix in AI Brain setup", which opens /setup?step=model (cloud:
 * /app/setup?step=model via withAppBase) focused on the failing provider,
 * then returns to the SAME chat with the draft intact and offers "Resend".
 *
 * Classification uses the gateway's stable errorCode first
 * (src/agents/turn-failure.ts), then the message text (older gateways, a
 * chat.send RPC that failed before a run started) through the shared
 * classifier (src/shared/brain-errors.ts, also used by the subscription card
 * variants and Settings); the local rules below only back it up.
 */
import { classifyBrainError, type BrainErrorKind } from "../../../../src/shared/brain-errors.js";

export type BrainIssueKind =
  | "signed_out"
  | "bad_key"
  | "no_brain"
  | "quota"
  | "billing"
  | "outage"
  | "model_unavailable"
  | "timeout"
  | "subscription";

export type BrainIssue = {
  kind: BrainIssueKind;
  /** The card's errorCode (subscription_* codes keep their in-place fixes). */
  code: string;
  title: string;
  /** One plain sentence: what is wrong. */
  reason: string;
  /** Provider / CLI backend id to focus in setup, when known. */
  provider?: string;
  /** In-place fix offered next to the setup link. */
  inline?: "sign_in" | "retry";
  message: string;
};

const TITLES: Record<BrainIssueKind, string> = {
  signed_out: "You're signed out of your AI account",
  bad_key: "Your AI brain's key isn't working",
  no_brain: "No AI brain is set up yet",
  quota: "Your AI provider says slow down",
  billing: "Your AI provider account needs attention",
  outage: "Your AI provider is having trouble",
  model_unavailable: "That model isn't available",
  timeout: "Your AI took too long to answer",
  subscription: "Your AI account needs a fix",
};

const REASONS: Record<BrainIssueKind, string> = {
  signed_out: "Your sign-in has expired, so the message couldn't be answered.",
  bad_key: "The provider rejected the API key (missing, wrong or revoked).",
  no_brain: "Pick a brain (your ChatGPT/Claude/Grok/Google account, an API key or a local model) and your message goes through.",
  quota: "You've hit the provider's rate limit or quota for now.",
  billing: "The provider says the account is out of credits or billing isn't set up.",
  outage: "The provider is down or overloaded right now. Trying again later, or another brain, works.",
  model_unavailable: "The selected model was retired or isn't on your plan.",
  timeout: "It didn't answer in time, even after one automatic retry. Send it again; if it keeps happening, reconnect it or pick another AI in AI brain setup.",
  subscription: "The AI account this chat uses couldn't answer.",
};

/** Server errorCode → kind. */
const CODE_KIND: Record<string, BrainIssueKind> = {
  no_credentials: "bad_key",
  no_brain: "no_brain",
  rate_limit: "quota",
  billing: "billing",
  provider_unavailable: "outage",
  model_unavailable: "model_unavailable",
  subscription_signed_out: "signed_out",
  subscription_limit: "quota",
  subscription_missing: "subscription",
  subscription_unsupported: "subscription",
  subscription_plan: "subscription",
  subscription_untrusted: "subscription",
  subscription_timeout: "timeout",
};

/** Shared classifier kinds that are about the brain (the rest: not this card). */
const SHARED_KIND: Partial<Record<BrainErrorKind, BrainIssueKind>> = {
  signed_out: "signed_out",
  bad_key: "bad_key",
  no_brain: "no_brain",
  quota: "quota",
  billing: "billing",
  outage: "outage",
  network: "outage",
  model_unavailable: "model_unavailable",
};

/** Text patterns (older gateways / RPC failures before a run). Order matters. */
const TEXT_RULES: Array<[RegExp, BrainIssueKind]> = [
  [/no (?:ai )?(?:brain|model|provider)s? (?:is )?(?:configured|set up|selected)|no model configured|pick a brain/i, "no_brain"],
  [/signed out|not (?:logged|signed) in|log ?in (?:again|required|expired)|session expired|token (?:has )?expired|re-?authenticate|please (?:run )?(?:\S+ )?login/i, "signed_out"],
  [/no api key|api key (?:not found|missing|is missing)|invalid (?:x-)?api[ _-]?key|incorrect api key|api key (?:is )?invalid|unauthori[sz]ed|\b401\b|\b403\b|forbidden|permission denied|authentication (?:failed|error)|invalid_api_key/i, "bad_key"],
  [/insufficient[_ ](?:quota|credits?|funds)|credit balance|out of credits|billing|payment required|\b402\b/i, "billing"],
  [/rate[ _-]?limit|too many requests|\b429\b|quota (?:exceeded|reached)|usage limit|limit reached/i, "quota"],
  [/model (?:not found|unavailable|does not exist|is not available)|unknown model|no such model|model_not_found|decommissioned|deprecated model/i, "model_unavailable"],
  [/overloaded|service unavailable|\b50[0234]\b|bad gateway|gateway timeout|internal server error|provider (?:is )?(?:down|unavailable)|outage|ECONNREFUSED|ENOTFOUND|fetch failed/i, "outage"],
];

const PROVIDER_ALIASES: Array<[RegExp, string]> = [
  [/\banthropic\b|x-api-key/i, "anthropic"],
  [/\bopenai\b|\bgpt-|\bchatgpt\b|\bcodex\b/i, "openai"],
  [/\bopenrouter\b/i, "openrouter"],
  [/\bxai\b|\bx\.ai\b|\bgrok\b/i, "xai"],
  [/\bgemini\b|\bgoogle\b/i, "google"],
  [/\bollama[- ]cloud\b/i, "ollama-cloud"],
  [/\bollama\b/i, "ollama"],
  [/\bgroq\b/i, "groq"],
  [/\bmistral\b/i, "mistral"],
  [/\bdeepseek\b/i, "deepseek"],
  [/\bclaude\b/i, "anthropic"],
];

/** Provider named in an error ("No API key found for provider \"openai\""), else from a model ref. */
export function detectProvider(message: string, modelRef?: string | null): string | undefined {
  const quoted = /provider[\s:"'`]+([a-z0-9][a-z0-9._-]*)/i.exec(message);
  if (quoted?.[1] && !/^(is|has|was|the|returned|error)$/i.test(quoted[1])) return quoted[1].toLowerCase();
  for (const [re, id] of PROVIDER_ALIASES) if (re.test(message)) return id;
  const ref = (modelRef ?? "").trim();
  if (ref.includes("/")) return ref.slice(0, ref.indexOf("/")).toLowerCase();
  return undefined;
}

export type BrainErrorInput = {
  errorCode?: string | null;
  errorMessage?: string | null;
  errorHint?: string | null;
};

/**
 * Is this failure about the brain (so the card + setup redirect apply)?
 * Returns null for everything else (context overflow, a tool error, a coder…).
 */
export function classifyBrainIssue(
  err: BrainErrorInput,
  ctx: { modelRef?: string | null; provider?: string | null } = {},
): BrainIssue | null {
  const code = (err.errorCode ?? "").trim();
  const message = [err.errorMessage, err.errorHint].filter(Boolean).join(" ").trim();
  let kind: BrainIssueKind | undefined = code ? CODE_KIND[code] : undefined;
  let sharedProvider: string | undefined;
  // The gateway's generic codes are coarse ("Please try again later" on a 503
  // reads as rate_limit): let the message text pick outage / quota / billing.
  if ((code === "rate_limit" || code === "provider_unavailable") && message) {
    try {
      const shared = classifyBrainError(message, { ...(ctx.provider ? { provider: ctx.provider } : {}) });
      const k = SHARED_KIND[shared.kind];
      if (k === "outage" || k === "quota" || k === "billing") kind = k;
      if (kind === "quota" && /insufficient[_ ]quota|billing|credit balance|out of credits|payment required/i.test(message)) kind = "billing";
      sharedProvider = shared.provider || undefined;
    } catch {
      /* keep the code's kind */
    }
  }
  if (!kind && (!code || code === "subscription_failed" || code === "subscription_timeout") && message) {
    try {
      const shared = classifyBrainError(message, { ...(ctx.provider ? { provider: ctx.provider } : {}) });
      kind = SHARED_KIND[shared.kind];
      // OpenAI's insufficient_quota / "check your plan and billing" is a billing problem, not a rate limit.
      if (kind === "quota" && /insufficient[_ ]quota|billing|credit balance|out of credits|payment required/i.test(message)) kind = "billing";
      sharedProvider = shared.provider || undefined;
    } catch {
      /* fall back to the local rules */
    }
  }
  if (!kind && (!code || code === "subscription_failed" || code === "subscription_timeout")) {
    for (const [re, k] of TEXT_RULES) {
      if (re.test(message)) {
        kind = k;
        break;
      }
    }
  }
  if (!kind) return null;
  const provider = ctx.provider || sharedProvider || detectProvider(message, ctx.modelRef) || undefined;
  return {
    kind,
    code: code || `brain_${kind}`,
    title: TITLES[kind],
    reason: REASONS[kind],
    ...(provider ? { provider } : {}),
    ...(kind === "signed_out" ? { inline: "sign_in" as const } : kind === "outage" || kind === "quota" || kind === "timeout" ? { inline: "retry" as const } : {}),
    message,
  };
}

/** True for a code the brain card owns (subscription_* plus the brain codes). */
export function isBrainIssueCode(code: unknown): boolean {
  return typeof code === "string" && (code in CODE_KIND || code.startsWith("subscription_"));
}

// ── redirect + return with the draft ────────────────────────────────────

export const BRAIN_FIX_KEY = "infinibot.chat.brainFix";
const BRAIN_FIX_TTL_MS = 60 * 60_000;

export type BrainFixStash = {
  sessionKey: string;
  /** The message that failed (offered by "Resend"). */
  text: string;
  /** Whatever was in the composer when the user left. */
  draft: string;
  kind: BrainIssueKind;
  reason: string;
  provider?: string;
  /** The chat URL to come back to (path + search). */
  returnTo: string;
  at: number;
  /** Set when the setup step reported the brain works again. */
  fixedAt?: number;
};

function store(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function saveBrainFix(s: Omit<BrainFixStash, "at"> & { at?: number }): void {
  try {
    store()?.setItem(BRAIN_FIX_KEY, JSON.stringify({ ...s, at: s.at ?? Date.now() }));
  } catch {
    /* storage blocked */
  }
}

export function loadBrainFix(now = Date.now()): BrainFixStash | null {
  try {
    const raw = store()?.getItem(BRAIN_FIX_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as BrainFixStash;
    if (!s?.sessionKey || typeof s.at !== "number" || now - s.at > BRAIN_FIX_TTL_MS) {
      clearBrainFix();
      return null;
    }
    return s;
  } catch {
    return null;
  }
}

export function clearBrainFix(): void {
  try {
    store()?.removeItem(BRAIN_FIX_KEY);
  } catch {
    /* storage blocked */
  }
}

export function markBrainFixed(now = Date.now()): BrainFixStash | null {
  const s = loadBrainFix(now);
  if (!s) return null;
  const next = { ...s, fixedAt: now };
  saveBrainFix(next);
  return next;
}

/** The setup route for an issue (relative; callers add the app base). */
export function brainSetupRoute(issue: Pick<BrainIssue, "kind" | "provider">): string {
  const q = new URLSearchParams({ step: "model" });
  if (issue.provider) q.set("provider", issue.provider);
  q.set("issue", issue.kind);
  q.set("from", "chat");
  return `/setup?${q.toString()}`;
}

/** Read ?provider= / ?issue= on the setup page (kept even after ?step is dropped). */
export function brainFixFocus(search = typeof window !== "undefined" ? window.location.search : ""): {
  provider?: string;
  issue?: BrainIssueKind;
} {
  const q = new URLSearchParams(search);
  const stash = loadBrainFix();
  const provider = q.get("provider") || stash?.provider || undefined;
  const issue = (q.get("issue") as BrainIssueKind | null) || stash?.kind || undefined;
  return { ...(provider ? { provider } : {}), ...(issue ? { issue } : {}) };
}

/** Fired on window when the setup step says the brain works (setup → chat return). */
export const BRAIN_FIX_DONE_EVENT = "ib:brain-fix-done";
