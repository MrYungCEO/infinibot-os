/**
 * Per-CLI model lists for the UI (chat model picker, Agent | CLI switcher,
 * voice brain picker). The gateway's `chat.cli.models` (src/agents/
 * cli-model-catalog.ts) is the source of truth — it merges each CLI's own
 * model cache. Older gateways without it get the built-in list below, which
 * mirrors the gateway's defaults (Claude Code: claude-opus-5-5).
 *
 * Pure helpers + one cached loader; unit-tested in cli-models.test.ts.
 */

import type { CliBackendId } from "./chat-route.js";

export type CliModelOption = { id: string; label: string };

export type CliModelEntry = {
  backend: CliBackendId;
  /** null = the CLI's own default (no --model). */
  defaultModel: string | null;
  defaultLabel: string;
  models: CliModelOption[];
  source: "builtin" | "cli-cache" | "fallback";
};

export const CLAUDE_CLI_DEFAULT_MODEL = "claude-opus-5-6";

/** Built-in lists, used until (or without) the gateway's chat.cli.models. */
export const FALLBACK_CLI_MODELS: Record<CliBackendId, CliModelEntry> = {
  "claude-code": {
    backend: "claude-code",
    defaultModel: CLAUDE_CLI_DEFAULT_MODEL,
    defaultLabel: "Claude Opus 5.6",
    models: [
      { id: "claude-opus-5-6", label: "Claude Opus 5.6" },
      { id: "claude-opus-5-5", label: "Claude Opus 5.5" },
      { id: "claude-sonnet-5-6", label: "Claude Sonnet 5.6" },
      { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
      { id: "claude-haiku-5-5", label: "Claude Haiku 5.5" },
    ],
    source: "fallback",
  },
  codex: { backend: "codex", defaultModel: null, defaultLabel: "Codex default", models: [], source: "fallback" },
  opencode: {
    backend: "opencode",
    defaultModel: null,
    defaultLabel: "OpenCode's configured model",
    models: [],
    source: "fallback",
  },
  gemini: {
    backend: "gemini",
    defaultModel: null,
    defaultLabel: "Gemini CLI default (auto)",
    models: [
      { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro" },
      { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash" },
      { id: "gemini-2.5-flash-lite", label: "Gemini 2.5 Flash-Lite" },
    ],
    source: "fallback",
  },
  grok: {
    backend: "grok",
    defaultModel: null,
    defaultLabel: "Grok Build default",
    models: [{ id: "grok-4.7", label: "Grok 4.7" }],
    source: "fallback",
  },
};

const BACKENDS = new Set<string>(Object.keys(FALLBACK_CLI_MODELS));

/** Parse a chat.cli.models response; unknown / malformed rows dropped. */
export function parseCliModels(raw: unknown): Partial<Record<CliBackendId, CliModelEntry>> {
  const out: Partial<Record<CliBackendId, CliModelEntry>> = {};
  const rows = (raw as { backends?: unknown } | null)?.backends;
  if (!Array.isArray(rows)) return out;
  for (const r of rows as Array<Record<string, unknown>>) {
    const backend = typeof r?.backend === "string" ? r.backend : "";
    if (!BACKENDS.has(backend)) continue;
    const models = Array.isArray(r.models)
      ? (r.models as Array<Record<string, unknown>>)
          .filter((m) => typeof m?.id === "string" && m.id)
          .map((m) => ({ id: String(m.id), label: typeof m.label === "string" && m.label ? m.label : String(m.id) }))
      : [];
    const defaultModel = typeof r.defaultModel === "string" && r.defaultModel ? r.defaultModel : null;
    out[backend as CliBackendId] = {
      backend: backend as CliBackendId,
      defaultModel,
      defaultLabel:
        typeof r.defaultLabel === "string" && r.defaultLabel
          ? r.defaultLabel
          : FALLBACK_CLI_MODELS[backend as CliBackendId].defaultLabel,
      models,
      source: r.source === "cli-cache" ? "cli-cache" : "builtin",
    };
  }
  return out;
}

/** Entry for one CLI: the gateway's, else the built-in one. */
export function cliModelEntry(
  backend: CliBackendId,
  loaded?: Partial<Record<CliBackendId, CliModelEntry>> | null,
): CliModelEntry {
  return loaded?.[backend] ?? FALLBACK_CLI_MODELS[backend];
}

/** What the thread will run: the picked model, else the CLI's default. */
export function effectiveCliModel(
  backend: CliBackendId,
  picked: string | null | undefined,
  loaded?: Partial<Record<CliBackendId, CliModelEntry>> | null,
): { id: string | null; label: string; picked: boolean } {
  const e = cliModelEntry(backend, loaded);
  const p = picked?.trim();
  if (p) return { id: p, label: e.models.find((m) => m.id === p)?.label ?? p, picked: true };
  return { id: e.defaultModel, label: e.defaultLabel, picked: false };
}

type Rpc = { request: <T>(method: string, params?: unknown) => Promise<T> };

let cache: { at: number; data: Partial<Record<CliBackendId, CliModelEntry>> } | null = null;
let inflight: Promise<Partial<Record<CliBackendId, CliModelEntry>>> | null = null;

/** chat.cli.models, cached 60 s; an older gateway (no method) gets {} (built-in lists). */
export async function loadCliModels(client: Rpc | null | undefined, force = false) {
  if (!client) return {};
  if (!force && cache && Date.now() - cache.at < 60_000) return cache.data;
  if (inflight) return inflight;
  inflight = client
    .request<unknown>("chat.cli.models", {})
    .then((r) => {
      const data = parseCliModels(r);
      cache = { at: Date.now(), data };
      return data;
    })
    .catch(() => ({}))
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** Last loaded catalogue (synchronous paint). */
export function cachedCliModels(): Partial<Record<CliBackendId, CliModelEntry>> {
  return cache?.data ?? {};
}

/** Test seam. */
export function resetCliModelsCacheForTest(): void {
  cache = null;
  inflight = null;
}
