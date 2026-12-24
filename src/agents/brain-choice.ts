/**
 * The onboarding brain choice — the single source of truth for "what does
 * InfiniBot think with by default".
 *
 * Setup › AI brain (web onboarding, `infinibot onboard`, the chat picker's
 * "set up" path) records the pick in `onboarding.brain`:
 *
 *   { kind: "subscription", provider: "codex-cli" }   a subscription CLI
 *   { kind: "local",  model: "ollama/qwen3" }          a model on this computer
 *   { kind: "apikey", model: "openrouter/…" }          the user's own key
 *
 * Readers:
 *   - chat (agent route): subscription → cliRouting on with that CLI first;
 *     local / API key → cliRouting off (see applyBrainChoice in cli-routing-setup.ts)
 *   - default coder backend (claude_coder & co): resolveDefaultCoderBackendId()
 *   - the chat picker's initial selection (coder.backends.list `active`,
 *     cliRouting.status `active`)
 *
 * Claude Code stays the default only when nothing was chosen.
 *
 * Pure + type-only imports: the coder registry and agent config resolver
 * import this on hot paths.
 */

import type { InfinibotConfig } from "../config/types.infinibot.js";
import type { CoderBackendId } from "./coder-backend/types.js";

export type BrainChoiceKind = "subscription" | "local" | "apikey";

export type BrainChoiceRecord = {
  kind: BrainChoiceKind;
  provider?: string;
  model?: string;
  at?: number;
};

/** cliRouting provider id → coder backend id. */
const CLI_PROVIDER_TO_CODER: Record<string, CoderBackendId> = {
  "claude-cli": "claude-code",
  "codex-cli": "codex",
  "gemini-cli": "gemini",
  "grok-cli": "grok",
  "opencode-cli": "opencode",
};

export const DEFAULT_CODER_BACKEND: CoderBackendId = "claude-code";

const CODER_IDS = new Set<string>(["claude-code", "opencode", "codex", "gemini", "grok"]);

export function cliProviderToCoderBackend(provider: string | undefined): CoderBackendId | null {
  if (!provider) return null;
  return CLI_PROVIDER_TO_CODER[provider.trim().toLowerCase()] ?? null;
}

/** The recorded onboarding brain choice, or null when none was recorded. */
export function readBrainChoice(cfg: InfinibotConfig | undefined): BrainChoiceRecord | null {
  const raw = (cfg as { onboarding?: { brain?: unknown } } | undefined)?.onboarding?.brain;
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r.kind !== "subscription" && r.kind !== "local" && r.kind !== "apikey") return null;
  const out: BrainChoiceRecord = { kind: r.kind };
  if (typeof r.provider === "string" && r.provider.trim())
    out.provider = r.provider.trim().toLowerCase();
  if (typeof r.model === "string" && r.model.trim()) out.model = r.model.trim();
  if (typeof r.at === "number") out.at = r.at;
  return out;
}

/** The coder backend the onboarding choice implies (subscription CLIs only). */
export function brainChoiceCoderBackend(cfg: InfinibotConfig | undefined): CoderBackendId | null {
  const choice = readBrainChoice(cfg);
  if (choice?.kind !== "subscription") return null;
  return cliProviderToCoderBackend(choice.provider);
}

/**
 * The default coder backend (no per-call / per-agent override):
 *
 *   1. coder.backend set by the user (Setup › Coders)          → that
 *   2. coder.backend set to anything other than the old
 *      "claude-code" default                                    → that
 *   3. the onboarding brain choice is a subscription CLI        → its coder
 *      (this also migrates installs whose stored value is the
 *      bad "claude-code" default while onboarding recorded
 *      another CLI — without rewriting the file)
 *   4. coder.backend ("claude-code") or the built-in default    → claude-code
 */
export function resolveDefaultCoderBackendId(cfg: InfinibotConfig | undefined): CoderBackendId {
  const coder = (cfg as { coder?: { backend?: unknown; backendSetBy?: unknown } } | undefined)
    ?.coder;
  const stored =
    typeof coder?.backend === "string" && CODER_IDS.has(coder.backend)
      ? (coder.backend as CoderBackendId)
      : undefined;
  if (stored && coder?.backendSetBy === "user") return stored;
  if (stored && stored !== DEFAULT_CODER_BACKEND) return stored;
  return brainChoiceCoderBackend(cfg) ?? stored ?? DEFAULT_CODER_BACKEND;
}
