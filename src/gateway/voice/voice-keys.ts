/**
 * Cloud voice keys set directly in InfiniBot.
 *
 * Voice keys live in InfiniBot's existing secret store — the auth profiles
 * the API keys page writes (`<provider>:default`, type api_key) — so a key
 * pasted once on Setup › Voice or Setup › API keys serves both voice and
 * models. Lookup order everywhere (resolveSttApiKey / resolveTtsApiKey):
 *   voice.json apiKey (legacy wizard) → InfiniBot API keys → environment.
 *
 * Keys are never logged and never returned to the UI: status reports a masked
 * last-4 and where the key came from.
 */

import {
  ensureAuthProfileStore,
  saveAuthProfileStore,
  type AuthProfileStore,
} from "../../agents/auth-profiles.js";
import { exportAuthProfilesToEnv } from "../../agents/auth-profiles/env-export.js";
import { isSaasTenantScope } from "../../open-core/hosted-compat/tenant-config.js";

/** Cloud voice providers that can be used with a key. */
export const VOICE_KEY_PROVIDERS = [
  "openai",
  "elevenlabs",
  "groq",
  "deepgram",
  "cartesia",
] as const;
export type VoiceKeyProvider = (typeof VOICE_KEY_PROVIDERS)[number];

export function isVoiceKeyProvider(v: unknown): v is VoiceKeyProvider {
  return typeof v === "string" && (VOICE_KEY_PROVIDERS as readonly string[]).includes(v);
}

/** What each provider can do in the voice pipeline. */
export const VOICE_KEY_CAPABILITIES: Record<VoiceKeyProvider, Array<"stt" | "tts">> = {
  openai: ["stt", "tts"],
  elevenlabs: ["tts"],
  groq: ["stt"],
  deepgram: ["stt", "tts"],
  cartesia: ["tts"],
};

type StoreLoader = () => AuthProfileStore;
let loadStore: StoreLoader = () => ensureAuthProfileStore();
let cache: { at: number; store: AuthProfileStore } | null = null;

/** Tests: swap the store. */
export function __setVoiceKeyStoreForTests(fn: StoreLoader | null): void {
  loadStore = fn ?? (() => ensureAuthProfileStore());
  cache = null;
}

function store(): AuthProfileStore | null {
  // Hot path (every STT/TTS request): re-read at most every 2 s.
  if (cache && Date.now() - cache.at < 2000) return cache.store;
  try {
    cache = { at: Date.now(), store: loadStore() };
    return cache.store;
  } catch {
    return null;
  }
}

/** The key saved in InfiniBot for a voice provider (`<provider>:default` first). */
export function lookupVoiceKey(provider: string): string | undefined {
  const s = store();
  if (!s) return undefined;
  const ids = Object.keys(s.profiles)
    .filter((id) => {
      const p = s.profiles[id];
      return p?.type === "api_key" && p.provider?.toLowerCase() === provider.toLowerCase();
    })
    .sort((a, b) => (a.endsWith(":default") ? -1 : b.endsWith(":default") ? 1 : 0));
  for (const id of ids) {
    const p = s.profiles[id];
    if (p?.type === "api_key" && typeof p.key === "string" && p.key.trim()) return p.key.trim();
  }
  return undefined;
}

/** Save a voice key into InfiniBot's API keys (`<provider>:default`). */
export function saveVoiceKey(provider: VoiceKeyProvider, apiKey: string): void {
  const key = apiKey.trim();
  const s = ensureAuthProfileStore();
  s.profiles[`${provider}:default`] = { type: "api_key", provider, key };
  saveAuthProfileStore(s);
  // Same as the API keys page: spawned tools see the key too — self-hosted only.
  // On a cloud tenant the key stays in the member's sealed store, never the shared env.
  if (!isSaasTenantScope()) {
    try {
      exportAuthProfilesToEnv(s, { overwrite: true });
    } catch {
      /* env export is best effort */
    }
  }
  cache = null;
}

/** Remove the voice key InfiniBot saved for a provider. */
export function deleteVoiceKey(provider: VoiceKeyProvider): boolean {
  const s = ensureAuthProfileStore();
  const id = `${provider}:default`;
  if (!s.profiles[id]) return false;
  delete s.profiles[id];
  saveAuthProfileStore(s);
  cache = null;
  return true;
}

export function maskKey(key: string): string {
  if (!key || key.length < 8) return "••••";
  return `••••${key.slice(-4)}`;
}
