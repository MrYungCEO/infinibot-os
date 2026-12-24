/**
 * Member provider keys — the ONE key store a first-party plugin may read or
 * write for "bring your own key" generation (FlyPic engine in Content Studio).
 *
 * - Desktop / self-hosted: the main agent's auth profiles (Setup › AI brain),
 *   plus the member's own env vars (GEMINI_API_KEY, OPENROUTER_API_KEY, …).
 * - InfiniBot Cloud: the tenant's auth profiles (tenant-scoped store, encrypted
 *   at rest by the tenant KEK). The operator's env is never read in tenant
 *   scope — `resolveApiKeyForProvider` enforces that.
 *
 * There is deliberately no second key table. Keys are written as the
 * `<provider>:default` api_key profile, exactly like onboarding's saveKey, so a
 * Gemini key pasted in Content Studio also powers the chat brain and vice versa.
 */

import { ensureAuthProfileStore, saveAuthProfileStore } from "../agents/auth-profiles.js";
import { resolveApiKeyForProvider } from "../agents/model-auth.js";
import { loadConfig } from "../config/config.js";

export type MemberKey = { key: string; source: string };

/** The member's usable API key for an InfiniBot provider id (`google`, `openrouter`, …), or null. */
export async function readMemberProviderKey(provider: string): Promise<MemberKey | null> {
  try {
    let cfg: ReturnType<typeof loadConfig> | undefined;
    try {
      cfg = loadConfig();
    } catch {
      cfg = undefined;
    }
    const r = await resolveApiKeyForProvider({ provider, cfg });
    // OAuth logins (Gemini CLI, Codex, Claude Code) are not API keys and cannot call image APIs.
    if (!r.apiKey || r.mode === "oauth" || r.mode === "aws-sdk") return null;
    return { key: r.apiKey.trim(), source: r.source };
  } catch {
    return null;
  }
}

/** Save (replace) the member's API key for a provider in the same store onboarding uses. */
export function saveMemberProviderKey(provider: string, key: string): void {
  const store = ensureAuthProfileStore();
  store.profiles[`${provider}:default`] = { type: "api_key", provider, key: key.trim() };
  saveAuthProfileStore(store);
}

/** Remove every saved api_key/token profile for a provider (env keys are untouched). */
export function removeMemberProviderKey(provider: string): void {
  const store = ensureAuthProfileStore();
  for (const [id, cred] of Object.entries(store.profiles)) {
    if (cred.provider === provider && (cred.type === "api_key" || cred.type === "token")) {
      delete store.profiles[id];
    }
  }
  saveAuthProfileStore(store);
}

export const memberProviderKeys = {
  read: readMemberProviderKey,
  save: saveMemberProviderKey,
  remove: removeMemberProviderKey,
};

export type MemberProviderKeys = typeof memberProviderKeys;
