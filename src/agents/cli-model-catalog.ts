/**
 * Model lists + defaults for every subscription CLI (Claude Code, Codex,
 * OpenCode, Gemini CLI, Grok Build) — the one place chat CLI mode, group chat
 * CLI members, CLI routing (`claude-cli/…` model refs) and the voice brain
 * catalogue read "which models can this CLI run, and which one by default".
 *
 * Lists = a stable built-in set merged with the CLI's own model cache when it
 * has one (Codex `~/.codex/models_cache.json`, Grok `~/.grok/models_cache.json`),
 * so accounts see what their plan actually offers.
 *
 * Defaults:
 *   claude-code  claude-opus-5-6 (Opus 5.6; was 5.5 since 11-04)
 *   codex        first listed model in Codex's own cache (the CLI's configured
 *                default can be one the account rejects, e.g. gpt-5.6-sol)
 *   opencode / gemini / grok
 *                the CLI's own default (null = no --model flag)
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type CliModelBackend = "claude-code" | "codex" | "opencode" | "gemini" | "grok";

export const CLI_MODEL_BACKENDS: readonly CliModelBackend[] = [
  "claude-code",
  "codex",
  "opencode",
  "gemini",
  "grok",
];

export type CliModelOption = { id: string; label: string };

export type CliModelCatalogEntry = {
  backend: CliModelBackend;
  /** Model used when the user picked none. null = the CLI's own default (no --model). */
  defaultModel: string | null;
  /** Plain label for "no model picked" ("Claude Opus 5.5", "Gemini CLI default"). */
  defaultLabel: string;
  models: CliModelOption[];
  /** Where the list came from: built-in only, or merged with the CLI's own cache. */
  source: "builtin" | "cli-cache";
};

/** Claude Code's default model (claude-cli/<this> in CLI routing). */
export const CLAUDE_CLI_DEFAULT_MODEL = "claude-opus-5-6";

const BUILTIN: Record<CliModelBackend, CliModelOption[]> = {
  "claude-code": [
    { id: "claude-opus-5-6", label: "Claude Opus 5.6" },
    { id: "claude-opus-5-5", label: "Claude Opus 5.5" },
    { id: "claude-sonnet-5-6", label: "Claude Sonnet 5.6" },
    { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
    { id: "claude-haiku-5-5", label: "Claude Haiku 5.5" },
  ],
  codex: [],
  opencode: [],
  gemini: [
    { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro" },
    { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash" },
    { id: "gemini-2.5-flash-lite", label: "Gemini 2.5 Flash-Lite" },
  ],
  grok: [{ id: "grok-4.7", label: "Grok 4.7" }],
};

const CLI_DEFAULT_LABEL: Record<CliModelBackend, string> = {
  "claude-code": "Claude Code default",
  codex: "Codex default",
  opencode: "OpenCode's configured model",
  gemini: "Gemini CLI default (auto)",
  grok: "Grok Build default",
};

type ReadFile = (file: string) => string;

export type CliModelCatalogDeps = {
  home?: string;
  readFile?: ReadFile;
};

function readJson(file: string, read: ReadFile): unknown {
  try {
    return JSON.parse(read(file));
  } catch {
    return null;
  }
}

/** Codex: models_cache.json `models[]` with visibility "list" (hidden / review slugs skipped). */
function codexCacheModels(home: string, read: ReadFile): CliModelOption[] {
  const raw = readJson(path.join(home, ".codex", "models_cache.json"), read) as {
    models?: Array<{ slug?: unknown; display_name?: unknown; visibility?: unknown }>;
  } | null;
  const list = Array.isArray(raw?.models) ? raw.models : [];
  const out: CliModelOption[] = [];
  for (const m of list) {
    const id = typeof m.slug === "string" ? m.slug.trim() : "";
    if (!id || (m.visibility !== undefined && m.visibility !== "list")) continue;
    if (/chat|reserve|review|auto/i.test(id)) continue;
    out.push({
      id,
      label: typeof m.display_name === "string" && m.display_name ? m.display_name : id,
    });
  }
  return out;
}

/** Grok Build: models_cache.json `models{ id: { info: { name } } }`. */
function grokCacheModels(home: string, read: ReadFile): CliModelOption[] {
  const raw = readJson(path.join(home, ".grok", "models_cache.json"), read) as {
    models?: Record<string, { info?: { id?: unknown; name?: unknown } }>;
  } | null;
  const models = raw?.models && typeof raw.models === "object" ? raw.models : {};
  return Object.entries(models).map(([key, v]) => {
    const id = typeof v?.info?.id === "string" && v.info.id ? v.info.id : key;
    const label = typeof v?.info?.name === "string" && v.info.name ? v.info.name : id;
    return { id, label };
  });
}

function merge(a: CliModelOption[], b: CliModelOption[]): CliModelOption[] {
  const seen = new Set<string>();
  const out: CliModelOption[] = [];
  for (const m of [...a, ...b]) {
    if (seen.has(m.id)) continue;
    seen.add(m.id);
    out.push(m);
  }
  return out;
}

export function cliModelCatalogEntry(
  backend: CliModelBackend,
  deps: CliModelCatalogDeps = {},
): CliModelCatalogEntry {
  const home = deps.home ?? os.homedir();
  const read = deps.readFile ?? ((f: string) => fs.readFileSync(f, "utf-8"));
  const cached =
    backend === "codex"
      ? codexCacheModels(home, read)
      : backend === "grok"
        ? grokCacheModels(home, read)
        : [];
  const models = merge(cached, BUILTIN[backend]);
  const defaultModel =
    backend === "claude-code"
      ? CLAUDE_CLI_DEFAULT_MODEL
      : backend === "codex"
        ? (cached[0]?.id ?? null)
        : null;
  const defaultLabel = defaultModel
    ? (models.find((m) => m.id === defaultModel)?.label ?? defaultModel)
    : CLI_DEFAULT_LABEL[backend];
  return {
    backend,
    defaultModel,
    defaultLabel,
    models,
    source: cached.length ? "cli-cache" : "builtin",
  };
}

export function cliModelCatalog(deps: CliModelCatalogDeps = {}): CliModelCatalogEntry[] {
  return CLI_MODEL_BACKENDS.map((b) => cliModelCatalogEntry(b, deps));
}

/** The model a CLI turn runs when the user picked none (null = the CLI's own default). */
export function defaultCliModel(
  backend: CliModelBackend,
  deps: CliModelCatalogDeps = {},
): string | null {
  return cliModelCatalogEntry(backend, deps).defaultModel;
}

/**
 * Model for one CLI turn: the user's pick for this backend, else the
 * catalogue default. Never another backend's model.
 */
export function resolveCliTurnModel(
  backend: CliModelBackend,
  picked: string | null | undefined,
  deps: CliModelCatalogDeps = {},
): { model: string | null; source: "picked" | "default" | "cli-default" } {
  const p = picked?.trim();
  if (p) return { model: p, source: "picked" };
  const d = defaultCliModel(backend, deps);
  return d ? { model: d, source: "default" } : { model: null, source: "cli-default" };
}

/** CLI-routing provider id (`claude-cli`, `codex-cli`, …) → catalogue backend. */
export function cliBackendForProvider(providerId: string): CliModelBackend | null {
  const id = providerId.trim().toLowerCase().replace(/-cli$/, "");
  if (id === "claude" || id === "claude-code") return "claude-code";
  return (CLI_MODEL_BACKENDS as readonly string[]).includes(id) ? (id as CliModelBackend) : null;
}
