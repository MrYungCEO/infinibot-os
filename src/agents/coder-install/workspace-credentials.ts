/**
 * Workspace model-provider credentials for coder CLIs, and "is this CLI
 * signed in on disk?".
 *
 * Cloud tenants rarely have a Claude Code / Codex login. Many do have their
 * own model-provider key in the auth-profile store (Setup › AI brain). When a
 * coder has no stored coder key and no CLI login, applyCoderSpawnEnv hands it
 * that key through the env var the CLI reads:
 *
 *   claude-code  anthropic api_key (sk-ant-…)      → ANTHROPIC_API_KEY
 *   codex        openai api_key                    → OPENAI_API_KEY + CODEX_API_KEY
 *   opencode     openrouter / anthropic / openai / google api_key
 *                → OPENROUTER_API_KEY / ANTHROPIC_API_KEY / OPENAI_API_KEY /
 *                  GOOGLE_GENERATIVE_AI_API_KEY
 *
 * The store is read the same tenant-scoped way as coder keys (never merged
 * with the operator store), and the gateway's process.env is never read as a
 * credential source inside a tenant scope.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { AuthProfileStore } from "../auth-profiles/types.js";
import type { CoderBackendId } from "../coder-backend/types.js";
import { isTenantAuthScope, readScopedAuthStore } from "./scoped-auth-store.js";

type Mapping = { provider: string; envVars: string[]; accept?: (key: string) => boolean };

/** A real Anthropic API key. OAuth tokens (sk-ant-oat…) 401 as x-api-key. */
export function isAnthropicApiKey(key: string): boolean {
  return key.startsWith("sk-ant-") && !key.startsWith("sk-ant-oat");
}

const MAPPINGS: Partial<Record<CoderBackendId, Mapping[]>> = {
  "claude-code": [
    { provider: "anthropic", envVars: ["ANTHROPIC_API_KEY"], accept: isAnthropicApiKey },
  ],
  codex: [{ provider: "openai", envVars: ["OPENAI_API_KEY", "CODEX_API_KEY"] }],
  opencode: [
    { provider: "openrouter", envVars: ["OPENROUTER_API_KEY"] },
    { provider: "anthropic", envVars: ["ANTHROPIC_API_KEY"], accept: isAnthropicApiKey },
    { provider: "openai", envVars: ["OPENAI_API_KEY"] },
    { provider: "google", envVars: ["GOOGLE_GENERATIVE_AI_API_KEY"] },
  ],
};

/** Env vars a backend accepts as an API key (for the "env" check outside tenants). */
const ENV_KEYS: Partial<Record<CoderBackendId, string[]>> = {
  "claude-code": ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"],
  codex: ["OPENAI_API_KEY", "CODEX_API_KEY"],
  opencode: [
    "OPENROUTER_API_KEY",
    "ANTHROPIC_API_KEY",
    "OPENAI_API_KEY",
    "GOOGLE_GENERATIVE_AI_API_KEY",
    "GEMINI_API_KEY",
  ],
};

function pickProviderKey(
  store: AuthProfileStore,
  provider: string,
  accept?: (k: string) => boolean,
): string | undefined {
  const ids = Object.keys(store.profiles ?? {});
  const preferred = [
    store.lastGood?.[provider],
    ...(store.order?.[provider] ?? []),
    `${provider}:default`,
    ...ids,
  ].filter((id): id is string => Boolean(id));
  for (const id of preferred) {
    const cred = store.profiles[id];
    if (!cred || cred.provider !== provider || cred.type !== "api_key") continue;
    const key = typeof cred.key === "string" ? cred.key.trim() : "";
    if (!key || /\s/.test(key)) continue;
    if (accept && !accept(key)) continue;
    return key;
  }
  return undefined;
}

/**
 * Env vars to inject for `backend` from the active scope's model-provider
 * profiles. Internal: values are secrets, never return this over RPC.
 */
export function workspaceCredentialEnv(
  backend: CoderBackendId,
  store?: AuthProfileStore,
): Record<string, string> {
  const out: Record<string, string> = {};
  const mappings = MAPPINGS[backend];
  if (!mappings) return out;
  let s = store;
  if (!s) {
    try {
      s = readScopedAuthStore();
    } catch {
      return out;
    }
  }
  for (const m of mappings) {
    const key = pickProviderKey(s, m.provider, m.accept);
    if (!key) continue;
    for (const v of m.envVars) if (!out[v]) out[v] = key;
  }
  return out;
}

function nonEmptyFile(file: string): boolean {
  try {
    return fs.statSync(file).size > 0;
  } catch {
    return false;
  }
}

export type LoginProbeCtx = {
  env: NodeJS.ProcessEnv;
  home: string;
  platform: NodeJS.Platform;
};

function defaultCtx(): LoginProbeCtx {
  return { env: process.env, home: os.homedir(), platform: process.platform };
}

/**
 * "signed-in": the CLI's own login is on disk.
 * "unknown":   we can't tell (macOS keychain, a backend we don't probe) —
 *              callers treat this as usable so local behaviour never changes.
 * "none":      definitely no login on disk.
 */
export function cliLoginState(
  backend: CoderBackendId,
  over?: Partial<LoginProbeCtx>,
): "signed-in" | "unknown" | "none" {
  const ctx = { ...defaultCtx(), ...over };
  const home = ctx.home;
  switch (backend) {
    case "claude-code": {
      const dir = ctx.env.CLAUDE_CONFIG_DIR?.trim() || path.join(home, ".claude");
      if (nonEmptyFile(path.join(dir, ".credentials.json"))) return "signed-in";
      // macOS keeps the Claude login in the keychain, not on disk.
      return ctx.platform === "darwin" ? "unknown" : "none";
    }
    case "codex": {
      const dir = ctx.env.CODEX_HOME?.trim() || path.join(home, ".codex");
      return nonEmptyFile(path.join(dir, "auth.json")) ? "signed-in" : "none";
    }
    case "opencode": {
      const data = ctx.env.XDG_DATA_HOME?.trim() || path.join(home, ".local", "share");
      return nonEmptyFile(path.join(data, "opencode", "auth.json")) ? "signed-in" : "none";
    }
    default:
      return "unknown";
  }
}

/** True when the CLI's own login is (or may be) on disk. */
export function cliLoginOnDisk(backend: CoderBackendId, over?: Partial<LoginProbeCtx>): boolean {
  return cliLoginState(backend, over) !== "none";
}

/**
 * A usable key already in the gateway's own environment. Operator machines
 * only: inside a tenant scope the gateway env is never a credential source.
 */
export function gatewayEnvKeyNames(
  backend: CoderBackendId,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  if (isTenantAuthScope()) return [];
  const names = (ENV_KEYS[backend] ?? []).filter((k) => {
    const v = env[k]?.trim();
    if (!v) return false;
    if (k === "ANTHROPIC_API_KEY") return isAnthropicApiKey(v);
    return true;
  });
  if (
    backend === "claude-code" &&
    (env.CLAUDE_CODE_USE_BEDROCK === "1" || env.CLAUDE_CODE_USE_VERTEX === "1")
  ) {
    names.push(
      env.CLAUDE_CODE_USE_BEDROCK === "1" ? "CLAUDE_CODE_USE_BEDROCK" : "CLAUDE_CODE_USE_VERTEX",
    );
  }
  return names;
}
