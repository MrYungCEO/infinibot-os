/**
 * Read-only view of the auth-profile store for the active scope, used by the
 * workspace-credential mapping (workspace-credentials.ts). Same rules as the
 * coder-key store in keys.ts (openStore):
 *
 * Outside a tenant request this is the normal main-agent store. Inside a
 * scoped SaaS tenant request it is that tenant's own
 * `<state>/users/<ns>/agents/main/agent`, read as a plain file —
 * ensureAuthProfileStore(agentDir) would inherit and merge the main agent's
 * profiles, i.e. hand the operator's keys to a tenant.
 */

import fs from "node:fs";
import path from "node:path";

import { DEFAULT_USER_ID, getScopedUserId, resolveStateDir } from "../../config/paths.js";
import { DEFAULT_AGENT_ID } from "../../routing/session-key.js";
import { AUTH_STORE_VERSION } from "../auth-profiles/constants.js";
import { resolveAuthStorePath } from "../auth-profiles/paths.js";
import { ensureAuthProfileStore } from "../auth-profiles/store.js";
import type { AuthProfileStore } from "../auth-profiles/types.js";

/** True inside a scoped (non-owner) tenant request. */
export function isTenantAuthScope(): boolean {
  const scoped = getScopedUserId();
  return Boolean(scoped && scoped !== DEFAULT_USER_ID);
}

export function readScopedAuthStore(): AuthProfileStore {
  if (!isTenantAuthScope()) return ensureAuthProfileStore();
  const dir = path.join(resolveStateDir(), "agents", DEFAULT_AGENT_ID, "agent");
  try {
    const raw = JSON.parse(fs.readFileSync(resolveAuthStorePath(dir), "utf8")) as AuthProfileStore;
    if (raw && typeof raw.profiles === "object" && raw.profiles) return raw;
  } catch {
    /* no store yet */
  }
  return { version: AUTH_STORE_VERSION, profiles: {} };
}
