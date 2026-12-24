/**
 * The Codex CLI's login + model list, read from its own files so InfiniBot
 * only runs models the signed-in account can use.
 *
 *   ~/.codex/auth.json          auth_mode ("chatgpt" | API key) and, on a
 *                               ChatGPT login, the plan in the id_token claim
 *                               `https://api.openai.com/auth`.chatgpt_plan_type
 *   ~/.codex/models_cache.json  the models Codex fetched for THIS account
 *   ~/.codex/config.toml        the user's default `model = "…"`
 *
 * Why: with a ChatGPT login, Codex answers 400 "The 'gpt-5.6-sol' model is
 * not supported when using Codex with a ChatGPT account" for any model
 * outside the account's list (config.toml default, a stale picker id, …).
 * resolveCodexModel() swaps such a model for a supported one before the CLI
 * runs and returns a plain note for the user.
 *
 * Pure apart from the file reads (all injectable for tests).
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type CodexAuthMode = "chatgpt" | "apikey" | "none";

export type CodexAccount = {
  authMode: CodexAuthMode;
  /** ChatGPT plan ("free", "plus", "pro", "prolite", "team", …) when known. */
  planType?: string;
};

export type CodexModel = {
  slug: string;
  label: string;
  /** "list" = shown in Codex's own picker; "hide" = valid but hidden. */
  visibility: string;
  priority: number;
};

export type CodexFiles = {
  /** Default $CODEX_HOME or ~/.codex. */
  codexHome?: string;
  readFile?: (file: string) => string;
};

export function codexHomeDir(files?: CodexFiles): string {
  return files?.codexHome ?? process.env.CODEX_HOME ?? path.join(os.homedir(), ".codex");
}

function reader(files?: CodexFiles): (file: string) => string | null {
  const read = files?.readFile ?? ((f: string) => fs.readFileSync(f, "utf-8"));
  return (f) => {
    try {
      return read(f);
    } catch {
      return null;
    }
  };
}

function decodeJwtPayload(token: unknown): Record<string, unknown> | null {
  if (typeof token !== "string") return null;
  const part = token.split(".")[1];
  if (!part) return null;
  try {
    const json = Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString(
      "utf-8",
    );
    const v = JSON.parse(json) as unknown;
    return v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** How Codex is signed in, and on which ChatGPT plan. Never throws. */
export function readCodexAccount(files?: CodexFiles): CodexAccount {
  const raw = reader(files)(path.join(codexHomeDir(files), "auth.json"));
  if (!raw) return { authMode: "none" };
  let auth: Record<string, unknown>;
  try {
    auth = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return { authMode: "none" };
  }
  const tokens = (auth.tokens ?? {}) as Record<string, unknown>;
  const mode = typeof auth.auth_mode === "string" ? auth.auth_mode.toLowerCase() : "";
  const hasKey = typeof auth.OPENAI_API_KEY === "string" && auth.OPENAI_API_KEY.trim() !== "";
  if (mode === "chatgpt" || (!mode && tokens.id_token)) {
    const claims = decodeJwtPayload(tokens.id_token);
    const authClaim = (claims?.["https://api.openai.com/auth"] ?? {}) as Record<string, unknown>;
    const plan =
      typeof authClaim.chatgpt_plan_type === "string" ? authClaim.chatgpt_plan_type : undefined;
    return { authMode: "chatgpt", ...(plan ? { planType: plan.toLowerCase() } : {}) };
  }
  if (mode === "apikey" || mode === "api_key" || hasKey) return { authMode: "apikey" };
  return { authMode: "none" };
}

/** The account's models from Codex's own cache, best first. [] when there is no cache. */
export function readCodexModels(files?: CodexFiles): CodexModel[] {
  const raw = reader(files)(path.join(codexHomeDir(files), "models_cache.json"));
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray((parsed as { models?: unknown })?.models)
      ? (parsed as { models: unknown[] }).models
      : [];
  const out: CodexModel[] = [];
  list.forEach((m, i) => {
    if (!m || typeof m !== "object") return;
    const r = m as Record<string, unknown>;
    const slug = typeof r.slug === "string" ? r.slug.trim() : typeof r.id === "string" ? r.id : "";
    if (!slug) return;
    out.push({
      slug,
      label: typeof r.display_name === "string" && r.display_name ? r.display_name : slug,
      visibility: typeof r.visibility === "string" ? r.visibility : "list",
      priority: typeof r.priority === "number" ? r.priority : 1000 + i,
    });
  });
  return out.sort((a, b) => a.priority - b.priority);
}

/** Models to OFFER in pickers: the ones Codex itself lists (no hidden / review / reserve slugs). */
export function codexPickerModels(models: CodexModel[]): CodexModel[] {
  return models.filter(
    (m) => m.visibility === "list" && !/(?:^|-)(?:chat|reserve|review|auto)(?:-|$)/i.test(m.slug),
  );
}

/** The top-level `model = "…"` from ~/.codex/config.toml (null when unset). */
export function readCodexConfigModel(files?: CodexFiles): string | null {
  const raw = reader(files)(path.join(codexHomeDir(files), "config.toml"));
  if (!raw) return null;
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim();
    if (t.startsWith("[")) break; // only the root table
    const m = /^model\s*=\s*["']([^"']+)["']/.exec(t);
    if (m?.[1]) return m[1].trim();
  }
  return null;
}

/** Does Codex know `[mcp_servers.<name>]` in the user's config? (Overriding an unknown server breaks the config.) */
export function codexConfigHasMcpServer(name: string, files?: CodexFiles): boolean {
  const raw = reader(files)(path.join(codexHomeDir(files), "config.toml"));
  if (!raw) return false;
  const re = new RegExp(`^\\s*\\[\\s*mcp_servers\\.(?:"${name}"|${name})\\s*\\]`, "m");
  return re.test(raw);
}

export type CodexModelResolution = {
  /** Model to pass with --model; null = let Codex use its own default. */
  model: string | null;
  /** Set when the requested / configured model was swapped (plain English). */
  note?: string;
  /** The model that was rejected, when one was swapped. */
  replaced?: string;
};

function planLabel(account: CodexAccount): string {
  if (account.authMode !== "chatgpt") return "this Codex login";
  return account.planType
    ? `your ChatGPT ${account.planType === "free" ? "Free" : account.planType} plan`
    : "your ChatGPT account";
}

/**
 * The model one Codex turn should run.
 *
 *   requested (picker / CLI routing) → kept when the account's list has it
 *   else config.toml's default       → kept when the list has it (no --model)
 *   else                             → the account's first listed model, with a note
 *
 * Only a ChatGPT login is checked against the cache (API-key logins can run
 * any API model, and the cache describes the ChatGPT account). No cache = no
 * opinion: the CLI runs what it was given.
 */
export function resolveCodexModel(params: {
  requested?: string | null;
  account: CodexAccount;
  models: CodexModel[];
  configModel?: string | null;
}): CodexModelResolution {
  const requested = params.requested?.trim() || null;
  if (params.account.authMode !== "chatgpt" || params.models.length === 0) {
    return { model: requested };
  }
  const known = new Set(params.models.map((m) => m.slug));
  if (requested && known.has(requested)) return { model: requested };
  const configModel = params.configModel?.trim() || null;
  const configOk = !configModel || known.has(configModel);
  const fallback =
    (configModel && configOk ? configModel : null) ??
    codexPickerModels(params.models)[0]?.slug ??
    params.models[0]?.slug ??
    null;
  const rejected = requested ?? (configOk ? null : configModel);
  if (!rejected) return { model: null }; // nothing asked, config default is fine
  if (!fallback) return { model: requested };
  const label = params.models.find((m) => m.slug === fallback)?.label ?? fallback;
  return {
    model: fallback,
    replaced: rejected,
    note: `Codex can't use "${rejected}" on ${planLabel(params.account)}, so this reply used ${label} (${fallback}) instead. Pick another model from the ChatGPT brain's model list to change it.`,
  };
}

/** "model is not supported / not found" errors from Codex (and other CLIs). */
export function isUnsupportedModelError(text: string): boolean {
  return /model_not_found|model[^\n]{0,80}(?:is not supported|not supported when|not found|does not exist|is not available)|unknown model|invalid model/i.test(
    text,
  );
}

/** Plain-English text for a Codex "model not supported" failure. */
export function describeUnsupportedCodexModel(params: {
  rawError: string;
  account: CodexAccount;
  models: CodexModel[];
}): string {
  const m = /['"`]([\w.:-]+)['"`]\s+model/i.exec(params.rawError);
  const which = m?.[1] ? `"${m[1]}"` : "the selected model";
  const offer = codexPickerModels(params.models)
    .slice(0, 4)
    .map((x) => x.slug);
  return `Codex refused ${which}: it isn't available on ${planLabel(params.account)}.${
    offer.length ? ` Models this account can use: ${offer.join(", ")}.` : ""
  } Pick one in the ChatGPT brain's model list.`;
}

/**
 * Native image generation (Codex's built-in `image_gen` tool).
 *
 * Verified 2026-11-05 on Codex 0.160: on a ChatGPT FREE plan the tool is not
 * offered at all (exec, app-server and the TUI all lack it), while the same
 * install produced images on a paid plan in August. API-key logins don't
 * get the ChatGPT tool either. Unknown paid plans: assume available.
 */
export function codexNativeImageAvailable(account: CodexAccount): {
  available: boolean;
  reason?: string;
} {
  if (account.authMode === "none")
    return { available: false, reason: "Codex isn't signed in to ChatGPT" };
  if (account.authMode === "apikey")
    return {
      available: false,
      reason:
        "Codex is signed in with an API key, and built-in image generation needs a ChatGPT login",
    };
  if (account.planType === "free")
    return {
      available: false,
      reason: "built-in image generation isn't included in the ChatGPT Free plan",
    };
  return { available: true };
}
