/**
 * Trigger secret storage + redaction.
 *
 * Secrets for triggers (webhook tokens, HMAC keys, poll API credentials) live
 * in an encrypted Secure Mode vault document (AES-256-GCM envelope, master key
 * from the OS keyring — see src/secure-mode/keyring.ts + vault.ts). The
 * workflow frontmatter only stores a reference:
 *
 *   secretRef: "vault:wft_abc123"   → value in the encrypted vault
 *   secretRef: "env:STRIPE_SECRET"  → value read from the gateway env
 *
 * Nothing in here ever logs a secret value.
 */

import { randomBytes } from "node:crypto";
import path from "node:path";

import { resolveMasterKey } from "../../secure-mode/keyring.js";
import { SecureVault } from "../../secure-mode/vault.js";

export const SECRET_STORE_NAME = "workflow-trigger-secrets";
export const REDACTED = "••••••";

export interface TriggerSecretStore {
  get(ref: string): Promise<string | undefined>;
  set(ref: string, value: string): Promise<void>;
  delete(ref: string): Promise<void>;
}

export function isEnvRef(ref: string | undefined): boolean {
  return typeof ref === "string" && ref.startsWith("env:");
}

export function newVaultRef(): string {
  return `vault:wft_${randomBytes(9).toString("base64url")}`;
}

export function generateSecret(): string {
  return randomBytes(24).toString("base64url");
}

/** Vault-backed store with an in-memory cache (webhooks verify per request). */
export class VaultTriggerSecretStore implements TriggerSecretStore {
  private vault: SecureVault | null = null;
  private cache: Record<string, string> | null = null;

  constructor(
    private readonly stateDir: string,
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {}

  private async open(): Promise<SecureVault> {
    if (this.vault) return this.vault;
    const { key } = await resolveMasterKey({ stateDir: this.stateDir, env: this.env });
    this.vault = new SecureVault(key, path.join(this.stateDir, "workflows", "secrets"));
    return this.vault;
  }

  private async load(): Promise<Record<string, string>> {
    if (this.cache) return this.cache;
    const vault = await this.open();
    this.cache = vault.readJson<Record<string, string>>(SECRET_STORE_NAME, {});
    return this.cache;
  }

  async get(ref: string): Promise<string | undefined> {
    if (isEnvRef(ref)) {
      const v = this.env[ref.slice(4)];
      return typeof v === "string" && v.length > 0 ? v : undefined;
    }
    const all = await this.load();
    return all[ref];
  }

  async set(ref: string, value: string): Promise<void> {
    if (isEnvRef(ref)) throw new Error("env: secret refs are read-only");
    const all = { ...(await this.load()), [ref]: value };
    (await this.open()).writeJson(SECRET_STORE_NAME, all);
    this.cache = all;
  }

  async delete(ref: string): Promise<void> {
    if (isEnvRef(ref)) return;
    const all = { ...(await this.load()) };
    if (!(ref in all)) return;
    delete all[ref];
    (await this.open()).writeJson(SECRET_STORE_NAME, all);
    this.cache = all;
  }
}

/** In-memory store for tests. */
export class MemoryTriggerSecretStore implements TriggerSecretStore {
  readonly data = new Map<string, string>();
  constructor(private readonly env: NodeJS.ProcessEnv = {}) {}
  async get(ref: string) {
    if (isEnvRef(ref)) return this.env[ref.slice(4)];
    return this.data.get(ref);
  }
  async set(ref: string, value: string) {
    this.data.set(ref, value);
  }
  async delete(ref: string) {
    this.data.delete(ref);
  }
}

const SENSITIVE_HEADER =
  /^(authorization|cookie|set-cookie|proxy-authorization|x-api-key|x-webhook-token|x-hub-signature(-256)?|x-signature(-256)?|stripe-signature|x-.*-(token|secret|signature|key))$/i;
const SENSITIVE_KEY = /(secret|password|passwd|token|api[_-]?key|authorization|signature)/i;

/** Redact sensitive headers from a header map (for payload previews / logs / capture). */
export function redactHeaders(
  headers: Record<string, string>,
  extra: string[] = [],
): Record<string, string> {
  const extraLower = new Set(extra.map((h) => h.toLowerCase()));
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    out[k] = SENSITIVE_HEADER.test(k) || extraLower.has(k.toLowerCase()) ? REDACTED : v;
  }
  return out;
}

/** Deep-redact obviously secret keys (used for API responses of trigger configs). */
export function redactSecretsDeep(value: unknown, depth = 0): unknown {
  if (depth > 8 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((v) => redactSecretsDeep(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (k === "secretRef") {
      out[k] = v; // a reference, not a secret
      continue;
    }
    out[k] =
      SENSITIVE_KEY.test(k) && typeof v === "string" ? REDACTED : redactSecretsDeep(v, depth + 1);
  }
  return out;
}

/** Mask a secret for display: keep the last 4 chars. */
export function maskSecret(secret: string | undefined): string | undefined {
  if (!secret) return undefined;
  return secret.length <= 4 ? REDACTED : `${REDACTED}${secret.slice(-4)}`;
}
