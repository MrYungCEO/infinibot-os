/**
 * Shared Offline Ed25519 Suite License Verifier.
 *
 * Zero external dependencies — uses Node's built-in `node:crypto` to verify
 * Ed25519-signed compact JWTs (`header.payload.signature`) for the unified
 * InfiniBot Suite (One Unified License = InfiniBot + RoboVoice + FlyPic).
 *
 * Resolution order:
 *   1. Explicit `options.token` (if passed)
 *   2. `process.env.INFINIBOT_LICENSE_KEY`
 *   3. `~/.infinibot/license.jwt` (or `options.licensePath` for tests)
 *
 * Public key override:
 *   - `options.publicKeyPem`
 *   - `process.env.INFINIBOT_SUITE_PUBLIC_KEY_PEM`
 *   - `DEFAULT_SUITE_PUBLIC_KEY_PEM` (embedded default)
 */

import { createHash, createPublicKey, verify as cryptoVerify } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type SuiteTier = "free" | "pro" | "agency";
export type SuiteApp = "infinibot" | "flypic" | "robovoice";

export interface SuiteLicensePayload {
  sub: string;
  email?: string;
  tier: SuiteTier;
  apps: SuiteApp[];
  exp: number;
  iat?: number;
}

export type SuiteLicenseState = "valid" | "missing" | "expired" | "invalid";

export interface SuiteLicenseVerification {
  valid: boolean;
  state: SuiteLicenseState;
  payload: SuiteLicensePayload | null;
  source: "arg" | "env" | "file" | null;
  path: string;
  reason?: string;
}

export interface VerifySuiteLicenseOptions {
  /** Explicit compact JWT to verify (overrides env and disk file). */
  token?: string;
  /** Override Ed25519 SPKI public key PEM (overrides env and embedded default). */
  publicKeyPem?: string;
  /** Override path to the license JWT file (defaults to `~/.infinibot/license.jwt`). */
  licensePath?: string;
  /** Environment map (defaults to `process.env`). */
  env?: NodeJS.ProcessEnv;
  /** Current timestamp in milliseconds (defaults to `Date.now()`). */
  now?: number;
}

export interface SaveSuiteLicenseOptions {
  /** Override Ed25519 SPKI public key PEM used to validate before writing. */
  publicKeyPem?: string;
  /** Override path to write the license JWT (defaults to `~/.infinibot/license.jwt`). */
  licensePath?: string;
  /** Environment map (defaults to `process.env`). */
  env?: NodeJS.ProcessEnv;
  /** Current timestamp in milliseconds (defaults to `Date.now()`). */
  now?: number;
  /** Skip cryptographic verification before persisting (tests/diagnostics only). */
  skipVerify?: boolean;
}

export interface SaveSuiteLicenseResult {
  ok: boolean;
  path: string;
  verification: SuiteLicenseVerification;
}

export interface SuitePlanInfo {
  id: SuiteTier;
  name: string;
  priceMonthlyUsd: number;
  priceLabel: string;
  apps: readonly SuiteApp[];
  tagline: string;
  summary: string;
  checkoutUrl: string;
}

export const SUITE_PRICING_URL = "https://cloud.infinibotos.com/pricing";

export const SUITE_UNIFIED_TAGLINE = "One Unified License = InfiniBot + RoboVoice + FlyPic";

export const SUITE_PLANS: Readonly<Record<SuiteTier, SuitePlanInfo>> = {
  free: {
    id: "free",
    name: "Free",
    priceMonthlyUsd: 0,
    priceLabel: "$0",
    apps: ["infinibot", "robovoice", "flypic"],
    tagline: "Open-core forever",
    summary:
      "Open-core InfiniBot, memory plugins, channels, auth providers, and local RoboVoice bridge.",
    checkoutUrl: SUITE_PRICING_URL,
  },
  pro: {
    id: "pro",
    name: "Suite Pro",
    priceMonthlyUsd: 49,
    priceLabel: "$49/mo",
    apps: ["infinibot", "robovoice", "flypic"],
    tagline: "Suite Pro ($49/mo) · Unlocks InfiniBot + RoboVoice + FlyPic",
    summary:
      "One Unified License = InfiniBot + RoboVoice + FlyPic. Unlocks all 6 Pro plugins in InfiniBot plus full RoboVoice and FlyPic access.",
    checkoutUrl: SUITE_PRICING_URL,
  },
  agency: {
    id: "agency",
    name: "Agency",
    priceMonthlyUsd: 199,
    priceLabel: "$199/mo",
    apps: ["infinibot", "robovoice", "flypic"],
    tagline: "Agency ($199/mo) · Unlocks InfiniBot + RoboVoice + FlyPic for teams",
    summary:
      "One Unified License = InfiniBot + RoboVoice + FlyPic for multi-client agencies, higher capacity, and priority support.",
    checkoutUrl: SUITE_PRICING_URL,
  },
};

/**
 * Closed-source / commercial Pro plugins bundled in `extensions/` that require
 * a valid Suite Pro (or Agency) entitlement for `infinibot`.
 *
 * Open-core extensions (`memory-core`, `memory-lancedb`, `robovoice-bridge`,
 * channels, auth plugins, etc.) are intentionally NOT in this set and remain
 * 100% free and ungated.
 */
export const SUITE_PRO_PLUGIN_IDS: ReadonlySet<string> = new Set([
  "business-agency",
  "content-studio",
  "community-manager",
  "canvas-library",
  "discipline",
  "solidcraft",
]);

export function isSuiteProPlugin(pluginId: string): boolean {
  return SUITE_PRO_PLUGIN_IDS.has(pluginId);
}

/**
 * Embedded Ed25519 SPKI public key used to verify offline Suite License JWTs.
 *
 * PRODUCTION KEY SWAP:
 * Replace this placeholder PEM with the production Ed25519 public key before
 * cutting a release, or override at runtime via `INFINIBOT_SUITE_PUBLIC_KEY_PEM`.
 * The matching Ed25519 private key lives exclusively on the license issuer
 * (Whop webhook / cloud.infinibotos.com) and is never committed to this repo.
 */
export const DEFAULT_SUITE_PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEArvq3OtKgscJWEjHtAi/cY3Q8jf69B0PpWZFN1nLwoa4=
-----END PUBLIC KEY-----`;

const VALID_TIERS: ReadonlySet<string> = new Set<SuiteTier>(["free", "pro", "agency"]);
const VALID_APPS: ReadonlySet<string> = new Set<SuiteApp>(["infinibot", "flypic", "robovoice"]);

const TIER_RANK: Readonly<Record<SuiteTier, number>> = {
  free: 0,
  pro: 1,
  agency: 2,
};

function resolveHomeDir(env: NodeJS.ProcessEnv): string {
  const fromEnv = env.HOME?.trim() || env.USERPROFILE?.trim();
  return fromEnv || os.homedir();
}

export function defaultSuiteLicensePath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(resolveHomeDir(env), ".infinibot", "license.jwt");
}

function resolvePublicKeyPem(options?: {
  publicKeyPem?: string;
  env?: NodeJS.ProcessEnv;
}): string {
  if (options?.publicKeyPem?.trim()) return options.publicKeyPem.trim();
  const env = options?.env ?? process.env;
  const fromEnv = env.INFINIBOT_SUITE_PUBLIC_KEY_PEM?.trim();
  if (fromEnv) return fromEnv;
  return DEFAULT_SUITE_PUBLIC_KEY_PEM;
}

function base64UrlDecode(segment: string): Buffer | null {
  if (!segment || !/^[A-Za-z0-9_-]+$/.test(segment)) return null;
  const pad = segment.length % 4 === 0 ? "" : "=".repeat(4 - (segment.length % 4));
  try {
    return Buffer.from(segment.replace(/-/g, "+").replace(/_/g, "/") + pad, "base64");
  } catch {
    return null;
  }
}

function parsePayload(raw: unknown): SuiteLicensePayload | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;

  if (typeof obj.sub !== "string" || obj.sub.trim().length === 0) return null;
  if (obj.email !== undefined && typeof obj.email !== "string") return null;
  if (typeof obj.tier !== "string" || !VALID_TIERS.has(obj.tier)) return null;
  if (!Array.isArray(obj.apps) || obj.apps.length === 0) return null;

  const apps: SuiteApp[] = [];
  for (const entry of obj.apps) {
    if (typeof entry !== "string" || !VALID_APPS.has(entry)) return null;
    if (!apps.includes(entry as SuiteApp)) {
      apps.push(entry as SuiteApp);
    }
  }

  if (typeof obj.exp !== "number" || !Number.isFinite(obj.exp)) return null;
  if (obj.iat !== undefined && (typeof obj.iat !== "number" || !Number.isFinite(obj.iat))) {
    return null;
  }

  return {
    sub: obj.sub.trim(),
    ...(obj.email !== undefined ? { email: obj.email } : {}),
    tier: obj.tier as SuiteTier,
    apps,
    exp: obj.exp,
    ...(obj.iat !== undefined ? { iat: obj.iat } : {}),
  };
}

function readTokenSource(options?: VerifySuiteLicenseOptions): {
  token: string | null;
  source: "arg" | "env" | "file" | null;
  licensePath: string;
} {
  const env = options?.env ?? process.env;
  const licensePath = options?.licensePath ?? defaultSuiteLicensePath(env);

  if (typeof options?.token === "string") {
    const trimmed = options.token.trim();
    return { token: trimmed || null, source: trimmed ? "arg" : null, licensePath };
  }

  const fromEnv = env.INFINIBOT_LICENSE_KEY?.trim();
  if (fromEnv) {
    return { token: fromEnv, source: "env", licensePath };
  }

  try {
    const fromFile = fs.readFileSync(licensePath, "utf8").trim();
    if (fromFile) {
      return { token: fromFile, source: "file", licensePath };
    }
  } catch {
    // Missing or unreadable file — treated as no license installed.
  }

  return { token: null, source: null, licensePath };
}

/**
 * Verify a compact Ed25519 Suite License JWT from `options.token`,
 * `INFINIBOT_LICENSE_KEY`, or `~/.infinibot/license.jwt`.
 */
export function verifySuiteLicense(
  options: VerifySuiteLicenseOptions = {},
): SuiteLicenseVerification {
  const { token, source, licensePath } = readTokenSource(options);
  if (!token) {
    return {
      valid: false,
      state: "missing",
      payload: null,
      source: null,
      path: licensePath,
      reason: "not_activated",
    };
  }

  const parts = token.split(".");
  if (parts.length !== 3) {
    return {
      valid: false,
      state: "invalid",
      payload: null,
      source,
      path: licensePath,
      reason: "malformed_jwt",
    };
  }

  const headerBuf = base64UrlDecode(parts[0]);
  const payloadBuf = base64UrlDecode(parts[1]);
  const sigBuf = base64UrlDecode(parts[2]);
  if (!headerBuf || !payloadBuf || !sigBuf) {
    return {
      valid: false,
      state: "invalid",
      payload: null,
      source,
      path: licensePath,
      reason: "invalid_encoding",
    };
  }

  let header: unknown;
  let rawPayload: unknown;
  try {
    header = JSON.parse(headerBuf.toString("utf8"));
    rawPayload = JSON.parse(payloadBuf.toString("utf8"));
  } catch {
    return {
      valid: false,
      state: "invalid",
      payload: null,
      source,
      path: licensePath,
      reason: "invalid_json",
    };
  }

  if (
    !header ||
    typeof header !== "object" ||
    Array.isArray(header) ||
    (header as { alg?: unknown }).alg !== "EdDSA"
  ) {
    return {
      valid: false,
      state: "invalid",
      payload: null,
      source,
      path: licensePath,
      reason: "unsupported_alg",
    };
  }

  const pem = resolvePublicKeyPem(options);
  let signatureOk = false;
  try {
    const publicKey = createPublicKey(pem);
    signatureOk = cryptoVerify(
      null,
      Buffer.from(`${parts[0]}.${parts[1]}`, "utf8"),
      publicKey,
      sigBuf,
    );
  } catch {
    return {
      valid: false,
      state: "invalid",
      payload: null,
      source,
      path: licensePath,
      reason: "invalid_public_key",
    };
  }

  if (!signatureOk) {
    return {
      valid: false,
      state: "invalid",
      payload: null,
      source,
      path: licensePath,
      reason: "bad_signature",
    };
  }

  const payload = parsePayload(rawPayload);
  if (!payload) {
    return {
      valid: false,
      state: "invalid",
      payload: null,
      source,
      path: licensePath,
      reason: "invalid_payload",
    };
  }

  const nowSec = Math.floor((options.now ?? Date.now()) / 1000);
  if (nowSec >= payload.exp) {
    return {
      valid: false,
      state: "expired",
      payload,
      source,
      path: licensePath,
      reason: "license_expired",
    };
  }

  return {
    valid: true,
    state: "valid",
    payload,
    source,
    path: licensePath,
  };
}

/**
 * Returns `true` when the active Suite License unlocks `app` at or above
 * `requiredTier`. `"free"` is always entitled with no license required.
 */
export function hasSuiteEntitlement(
  app: SuiteApp,
  requiredTier: SuiteTier,
  options: VerifySuiteLicenseOptions = {},
): boolean {
  if (requiredTier === "free") return true;
  const result = verifySuiteLicense(options);
  if (!result.valid || !result.payload) return false;
  if (!result.payload.apps.includes(app)) return false;
  return TIER_RANK[result.payload.tier] >= TIER_RANK[requiredTier];
}

/**
 * Validate and atomically persist a Suite License JWT to `~/.infinibot/license.jwt`
 * (or `options.licensePath`) with owner-only permissions (`0o600`).
 */
export function saveSuiteLicense(
  token: string,
  options: SaveSuiteLicenseOptions = {},
): SaveSuiteLicenseResult {
  const env = options.env ?? process.env;
  const targetPath = options.licensePath ?? defaultSuiteLicensePath(env);
  const trimmed = token.trim();

  const verification = verifySuiteLicense({
    token: trimmed,
    publicKeyPem: options.publicKeyPem,
    licensePath: targetPath,
    env,
    now: options.now,
  });

  if (!options.skipVerify && !verification.valid) {
    return { ok: false, path: targetPath, verification };
  }

  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, `${trimmed}\n`, { mode: 0o600 });
  fs.renameSync(tmpPath, targetPath);
  try {
    fs.chmodSync(targetPath, 0o600);
  } catch {
    // Best effort on platforms that do not enforce POSIX file modes.
  }

  return {
    ok: true,
    path: targetPath,
    verification: { ...verification, source: "file", path: targetPath },
  };
}

/**
 * Stable cache stamp for the plugin loader: changes whenever the active Suite
 * License token or its valid/expired state changes.
 */
export function suiteLicenseCacheStamp(options: VerifySuiteLicenseOptions = {}): string {
  const { token } = readTokenSource(options);
  if (!token) return "suite:none";
  const digest = createHash("sha256").update(token).digest("hex").slice(0, 16);
  const state = verifySuiteLicense({ ...options, token }).state;
  return `suite:${digest}:${state}`;
}
