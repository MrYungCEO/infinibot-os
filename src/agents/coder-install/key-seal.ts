/**
 * At-rest sealing for coder CLI credentials on hosted workspaces.
 *
 * On InfiniBot Cloud a member can give their workspace a Claude Code token
 * (`claude setup-token`), a Gemini or xAI API key, etc. (coders.setKey). Those
 * values sit in the workspace's own auth-profile store on its own volume; here
 * they are additionally sealed with AES-256-GCM under a per-workspace data key:
 *
 *   - the data key is wrapped with the tenant KEK (BYOK_KEK, derived per tenant
 *     by the orchestrator and sealed out of process.env at boot) when the
 *     Machine has one (src/security/tenant-kek.ts);
 *   - otherwise it is a random key in a 0600 file next to the store, so a copy
 *     of the store alone never reveals a token.
 *
 * The AAD binds every sealed value to its tenant and env-var name, so a value
 * copied into another workspace's store (or to another variable) will not open.
 * Local installs (no tenant) keep plain values, exactly as before.
 */

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { DEFAULT_USER_ID, getScopedUserId } from "../../config/paths.js";
import {
  tenantKekConfigured,
  unwrapTenantDataKey,
  wrapTenantDataKey,
  type WrappedDataKey,
} from "../../security/tenant-kek.js";

const PREFIX = "ibseal:v1:";
const PURPOSE = "coder-cli-keys";
const DEK_FILE = "coder-keys.dek.json";

type DekFile = { v: 1; tenant: string; wrapped?: WrappedDataKey; raw?: string };

/** The workspace whose values get sealed, or null on a local install. */
export function sealingTenant(env: NodeJS.ProcessEnv = process.env): string | null {
  const fleet = env.FLEET_TENANT_ID?.trim();
  if (fleet) return `fleet:${fleet}`;
  const scoped = getScopedUserId();
  if (scoped && scoped !== DEFAULT_USER_ID) return `scoped:${scoped}`;
  return null;
}

export function isSealed(value: string): boolean {
  return value.startsWith(PREFIX);
}

function readDek(file: string): DekFile | null {
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as DekFile;
    return raw && raw.v === 1 ? raw : null;
  } catch {
    return null;
  }
}

function writeDek(file: string, payload: DekFile): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(payload), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** The data key for `tenant`, created on first use. `storeDir` = the auth store's folder. */
function dataKey(storeDir: string, tenant: string, create: boolean): Buffer | null {
  const file = path.join(storeDir, DEK_FILE);
  const kek = tenantKekConfigured();
  const cur = readDek(file);
  if (cur) {
    if (cur.tenant !== tenant) throw new Error("coder key store belongs to another workspace");
    if (cur.wrapped) return unwrapTenantDataKey(cur.wrapped, tenant, PURPOSE);
    if (cur.raw) {
      const key = Buffer.from(cur.raw, "base64");
      // A KEK arrived since: move the data key off the volume.
      if (kek) writeDek(file, { v: 1, tenant, wrapped: wrapTenantDataKey(key, tenant, PURPOSE) });
      return key;
    }
  }
  if (!create) return null;
  const key = randomBytes(32);
  writeDek(
    file,
    kek
      ? { v: 1, tenant, wrapped: wrapTenantDataKey(key, tenant, PURPOSE) }
      : { v: 1, tenant, raw: key.toString("base64") },
  );
  return key;
}

function aad(tenant: string, name: string): Buffer {
  return Buffer.from(`tenant:${tenant}|coder-key:${name}`, "utf8");
}

/** Seal `value` for storage, or return it unchanged on a local install. */
export function sealCoderKey(storeDir: string, name: string, value: string): string {
  const tenant = sealingTenant();
  if (!tenant) return value;
  const key = dataKey(storeDir, tenant, true)!;
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(aad(tenant, name));
  const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}${iv.toString("base64")}.${tag.toString("base64")}.${data.toString("base64")}`;
}

/**
 * Open a stored value. Plain (legacy / local) values come back as-is; a sealed
 * value that doesn't open here (other workspace, missing key, tampering) is null.
 */
export function openCoderKey(storeDir: string, name: string, stored: string): string | null {
  if (!isSealed(stored)) return stored;
  const tenant = sealingTenant();
  if (!tenant) return null;
  try {
    const key = dataKey(storeDir, tenant, false);
    if (!key) return null;
    const [iv, tag, data] = stored.slice(PREFIX.length).split(".");
    if (!iv || !tag || !data) return null;
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"));
    decipher.setAAD(aad(tenant, name));
    decipher.setAuthTag(Buffer.from(tag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]).toString(
      "utf8",
    );
  } catch {
    return null;
  }
}
