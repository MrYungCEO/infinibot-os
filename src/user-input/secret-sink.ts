/**
 * Where a secret typed into the agent "request secret" modal goes — the
 * EXISTING stores, so nothing new has to learn to read it:
 *
 *   provider API key → auth profile `<provider>:default` (type api_key), the
 *                      exact write Setup › AI brain does (auth.profiles.upsert):
 *                      the runtime, the API Keys page and the auth-order
 *                      fallback pick it up at once. On a cloud tenant this runs
 *                      inside the member's request scope, so it lands in the
 *                      tenant's own (sealed) store and is never exported into
 *                      the shared process env.
 *   named secret     → the per-agent encrypted secret store
 *                      (src/agents/agent-secret-store.ts, AES-256-GCM), under
 *                      `vault://agents/<agentId>/<name>`. With `envVar`, it is
 *                      also exported to process.env for the agent's tools /
 *                      exec (self-hosted only; skipped on cloud tenants) and
 *                      re-exported on gateway boot.
 *
 * The value only ever exists in this function's arguments. Errors are rebuilt
 * from fixed strings so a provider error that echoes the key can't leak it.
 */

import fs from "node:fs";
import path from "node:path";

import { agentSecretRef, getAgentSecret, setAgentSecret } from "../agents/agent-secret-store.js";
import { ensureAuthProfileStore, saveAuthProfileStore } from "../agents/auth-profiles.js";
import { exportAuthProfilesToEnv } from "../agents/auth-profiles/env-export.js";
import { resolveStateDir } from "../config/paths.js";
import { isSaasTenantScope } from "../open-core/hosted-compat/tenant-config.js";
import {
  getUserInputRequest,
  isAllowedSecretEnvVar,
  markSecretStored,
  type UserInputRecord,
  type UserInputVia,
} from "./registry.js";

export const SECRET_VALUE_MAX = 16_384;

/** Live check of a provider key. `null` = no live check exists for this provider. */
export type ProviderKeyCheck = (provider: string, apiKey: string) => Promise<boolean | null>;

export interface StoreSecretDeps {
  checkProviderKey?: ProviderKeyCheck;
  stateDir?: string;
  env?: NodeJS.ProcessEnv;
}

export type StoreSecretResult =
  | { ok: true; record: UserInputRecord }
  | { ok: false; code: "invalid" | "rejected" | "not_found" | "failed"; error: string };

function asStoreResult(r: ReturnType<typeof markSecretStored>): StoreSecretResult {
  return r.ok ? r : { ok: false, code: "invalid", error: r.error };
}

/** The default live check: the same model-list call as Setup's "Check key". */
export const defaultProviderKeyCheck: ProviderKeyCheck = async (provider, apiKey) => {
  const { fetchModelsFor } = await import("../gateway/server-methods/quickstart-providers.js");
  try {
    await fetchModelsFor(provider, { apiKey, endpoint: "" });
    return true;
  } catch (err) {
    if (/Unknown provider/.test(String((err as Error)?.message ?? ""))) return null;
    return false;
  }
};

function envIndexPath(stateDir?: string): string {
  return path.join(stateDir ?? resolveStateDir(), "user-input", "secret-env.json");
}

function readEnvIndex(stateDir?: string): Record<string, string> {
  try {
    const raw = JSON.parse(fs.readFileSync(envIndexPath(stateDir), "utf8"));
    return raw && typeof raw === "object" ? (raw as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function writeEnvIndex(index: Record<string, string>, stateDir?: string): void {
  const file = envIndexPath(stateDir);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify(index, null, 2), { mode: 0o600 });
}

/** Gateway boot: re-export named secrets that asked for an env var (self-hosted only). */
export function exportStoredSecretEnv(opts?: {
  stateDir?: string;
  env?: NodeJS.ProcessEnv;
}): string[] {
  if (isSaasTenantScope()) return [];
  const env = opts?.env ?? process.env;
  const out: string[] = [];
  for (const [name, ref] of Object.entries(readEnvIndex(opts?.stateDir))) {
    if (!isAllowedSecretEnvVar(name)) continue;
    const value = getAgentSecret(ref, { stateDir: opts?.stateDir });
    if (value) {
      env[name] = value;
      out.push(name);
    }
  }
  return out;
}

/**
 * Store the value for a pending secret request and resolve it with a
 * reference. `validate` runs the live check first (providers only); a key the
 * provider rejects is NOT stored and the request stays pending.
 */
export async function storeSecretForRequest(
  id: string,
  rawValue: unknown,
  opts: { validate?: boolean; via?: UserInputVia } = {},
  deps: StoreSecretDeps = {},
): Promise<StoreSecretResult> {
  const rec = getUserInputRequest(id);
  if (!rec || rec.kind !== "secret" || !rec.secret) {
    return { ok: false, code: "not_found", error: "unknown secret request" };
  }
  if (rec.status !== "pending") {
    return { ok: false, code: "invalid", error: `request is already ${rec.status}` };
  }
  const value = typeof rawValue === "string" ? rawValue.trim() : "";
  if (!value) return { ok: false, code: "invalid", error: "the secret is empty" };
  if (value.length > SECRET_VALUE_MAX || /[\r\n\0]/.test(value)) {
    return { ok: false, code: "invalid", error: "that doesn't look like a single-line secret" };
  }
  const spec = rec.secret;
  const via = opts.via ?? "ui";
  try {
    if (spec.target === "provider" && spec.provider) {
      let validated = false;
      if (opts.validate ?? spec.validate) {
        const check = await (deps.checkProviderKey ?? defaultProviderKeyCheck)(
          spec.provider,
          value,
        );
        if (check === false) {
          return {
            ok: false,
            code: "rejected",
            error: `${spec.provider} rejected this key. Check you copied all of it, or create a new one.`,
          };
        }
        validated = check === true;
      }
      const profileId = `${spec.provider}:default`;
      const store = ensureAuthProfileStore();
      store.profiles[profileId] = { type: "api_key", provider: spec.provider, key: value };
      saveAuthProfileStore(store);
      exportAuthProfilesToEnv(store, { overwrite: true });
      return asStoreResult(markSecretStored(id, { profileId, validated }, via));
    }
    const agentId = rec.requester.agentId || "main";
    const ref = agentSecretRef(agentId, spec.name ?? "secret");
    setAgentSecret(ref, value, { stateDir: deps.stateDir });
    let envVar: string | undefined;
    if (spec.envVar && isAllowedSecretEnvVar(spec.envVar)) {
      envVar = spec.envVar;
      if (!isSaasTenantScope()) {
        (deps.env ?? process.env)[envVar] = value;
        const index = readEnvIndex(deps.stateDir);
        index[envVar] = ref;
        writeEnvIndex(index, deps.stateDir);
      }
    }
    return asStoreResult(markSecretStored(id, { ref, ...(envVar ? { envVar } : {}) }, via));
  } catch {
    // Never echo the underlying error: some include the input.
    return { ok: false, code: "failed", error: "Could not save the secret on this gateway." };
  }
}
