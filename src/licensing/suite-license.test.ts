import { generateKeyPairSync, sign } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  DEFAULT_SUITE_PUBLIC_KEY_PEM,
  SUITE_PLANS,
  SUITE_PRICING_URL,
  SUITE_PRO_PLUGIN_IDS,
  defaultSuiteLicensePath,
  hasSuiteEntitlement,
  isSuiteProPlugin,
  saveSuiteLicense,
  suiteLicenseCacheStamp,
  verifySuiteLicense,
  type SuiteLicensePayload,
} from "./suite-license.js";

function makeKeypair() {
  return generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
}

function signSuiteJwt(
  payload: Record<string, unknown>,
  privateKeyPem: string,
  header: Record<string, unknown> = { alg: "EdDSA", typ: "JWT" },
): string {
  const h = Buffer.from(JSON.stringify(header), "utf8").toString("base64url");
  const p = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = sign(null, Buffer.from(`${h}.${p}`, "utf8"), privateKeyPem).toString("base64url");
  return `${h}.${p}.${sig}`;
}

const tempDirs: string[] = [];
function mkTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "infinibot-suite-license-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("suite-license Ed25519 offline verifier", () => {
  const nowMs = Date.UTC(2026, 5, 1, 12, 0, 0);
  const nowSec = Math.floor(nowMs / 1000);

  it("exports SUITE_PLANS covering Free $0, Suite Pro $49/mo, and Agency $199/mo across all 3 apps", () => {
    expect(SUITE_PRICING_URL).toBe("https://cloud.infinibotos.com/pricing");
    expect(SUITE_PLANS.free.priceMonthlyUsd).toBe(0);
    expect(SUITE_PLANS.free.priceLabel).toBe("$0");
    expect(SUITE_PLANS.pro.name).toBe("Suite Pro");
    expect(SUITE_PLANS.pro.priceMonthlyUsd).toBe(49);
    expect(SUITE_PLANS.pro.priceLabel).toBe("$49/mo");
    expect(SUITE_PLANS.pro.apps).toEqual(["infinibot", "robovoice", "flypic"]);
    expect(SUITE_PLANS.agency.name).toBe("Agency");
    expect(SUITE_PLANS.agency.priceMonthlyUsd).toBe(199);
    expect(SUITE_PLANS.agency.priceLabel).toBe("$199/mo");
    expect(SUITE_PLANS.agency.apps).toEqual(["infinibot", "robovoice", "flypic"]);
    expect(DEFAULT_SUITE_PUBLIC_KEY_PEM).toContain("BEGIN PUBLIC KEY");
  });

  it("identifies the 6 closed-source Pro plugins and leaves open-core plugins ungated", () => {
    const expectedPro = [
      "business-agency",
      "content-studio",
      "community-manager",
      "canvas-library",
      "discipline",
      "solidcraft",
    ];
    expect([...SUITE_PRO_PLUGIN_IDS].sort()).toEqual([...expectedPro].sort());
    for (const id of expectedPro) {
      expect(isSuiteProPlugin(id)).toBe(true);
    }
    for (const openCore of [
      "memory-core",
      "memory-lancedb",
      "robovoice-bridge",
      "telegram",
      "discord",
      "slack",
      "google-antigravity-auth",
      "google-gemini-cli-auth",
    ]) {
      expect(isSuiteProPlugin(openCore)).toBe(false);
    }
  });

  it("returns missing when neither env nor disk license exists", () => {
    const dir = mkTmpDir();
    const licensePath = path.join(dir, "license.jwt");
    const res = verifySuiteLicense({ licensePath, env: {} });
    expect(res.valid).toBe(false);
    expect(res.state).toBe("missing");
    expect(res.payload).toBeNull();
    expect(res.reason).toBe("not_activated");
  });

  it("verifies a valid Ed25519 Suite Pro JWT from env INFINIBOT_LICENSE_KEY", () => {
    const { publicKey, privateKey } = makeKeypair();
    const payload: SuiteLicensePayload = {
      sub: "user_123",
      email: "founder@example.com",
      tier: "pro",
      apps: ["infinibot", "robovoice", "flypic"],
      iat: nowSec - 60,
      exp: nowSec + 3600,
    };
    const token = signSuiteJwt(payload, privateKey);
    const env = {
      INFINIBOT_LICENSE_KEY: token,
      INFINIBOT_SUITE_PUBLIC_KEY_PEM: publicKey,
    };

    const res = verifySuiteLicense({ env, now: nowMs });
    expect(res.valid).toBe(true);
    expect(res.state).toBe("valid");
    expect(res.source).toBe("env");
    expect(res.payload).toEqual(payload);

    expect(hasSuiteEntitlement("infinibot", "free", { env, now: nowMs })).toBe(true);
    expect(hasSuiteEntitlement("infinibot", "pro", { env, now: nowMs })).toBe(true);
    expect(hasSuiteEntitlement("robovoice", "pro", { env, now: nowMs })).toBe(true);
    expect(hasSuiteEntitlement("flypic", "pro", { env, now: nowMs })).toBe(true);
    expect(hasSuiteEntitlement("infinibot", "agency", { env, now: nowMs })).toBe(false);
  });

  it("enforces tier hierarchy (agency satisfies pro and agency) and app allowlist", () => {
    const { publicKey, privateKey } = makeKeypair();
    const token = signSuiteJwt(
      {
        sub: "agency_1",
        tier: "agency",
        apps: ["infinibot", "flypic"],
        exp: nowSec + 7200,
      },
      privateKey,
    );

    expect(hasSuiteEntitlement("infinibot", "pro", { token, publicKeyPem: publicKey, now: nowMs })).toBe(true);
    expect(hasSuiteEntitlement("infinibot", "agency", { token, publicKeyPem: publicKey, now: nowMs })).toBe(true);
    expect(hasSuiteEntitlement("flypic", "agency", { token, publicKeyPem: publicKey, now: nowMs })).toBe(true);
    expect(hasSuiteEntitlement("robovoice", "pro", { token, publicKeyPem: publicKey, now: nowMs })).toBe(false);
    // Free tier is always entitled even without a valid license
    expect(hasSuiteEntitlement("robovoice", "free", { env: {}, licensePath: path.join(mkTmpDir(), "none.jwt") })).toBe(true);
  });

  it("rejects expired, tampered, wrong-key, malformed, and unsupported-alg tokens", () => {
    const { publicKey, privateKey } = makeKeypair();
    const other = makeKeypair();

    // Expired
    const expiredToken = signSuiteJwt(
      { sub: "u1", tier: "pro", apps: ["infinibot"], exp: nowSec - 10 },
      privateKey,
    );
    const expired = verifySuiteLicense({ token: expiredToken, publicKeyPem: publicKey, now: nowMs });
    expect(expired.valid).toBe(false);
    expect(expired.state).toBe("expired");
    expect(expired.reason).toBe("license_expired");
    expect(hasSuiteEntitlement("infinibot", "pro", { token: expiredToken, publicKeyPem: publicKey, now: nowMs })).toBe(false);

    // Tampered payload
    const goodToken = signSuiteJwt(
      { sub: "u1", tier: "free", apps: ["infinibot"], exp: nowSec + 3600 },
      privateKey,
    );
    const [h, , s] = goodToken.split(".");
    const tamperedPayload = Buffer.from(
      JSON.stringify({ sub: "u1", tier: "agency", apps: ["infinibot"], exp: nowSec + 3600 }),
    ).toString("base64url");
    const tampered = verifySuiteLicense({
      token: `${h}.${tamperedPayload}.${s}`,
      publicKeyPem: publicKey,
      now: nowMs,
    });
    expect(tampered.valid).toBe(false);
    expect(tampered.state).toBe("invalid");
    expect(tampered.reason).toBe("bad_signature");

    // Wrong key
    const wrongKey = verifySuiteLicense({
      token: goodToken,
      publicKeyPem: other.publicKey,
      now: nowMs,
    });
    expect(wrongKey.valid).toBe(false);
    expect(wrongKey.reason).toBe("bad_signature");

    // Unsupported alg
    const badAlg = signSuiteJwt(
      { sub: "u1", tier: "pro", apps: ["infinibot"], exp: nowSec + 3600 },
      privateKey,
      { alg: "HS256", typ: "JWT" },
    );
    expect(verifySuiteLicense({ token: badAlg, publicKeyPem: publicKey, now: nowMs }).reason).toBe("unsupported_alg");

    // Malformed
    expect(verifySuiteLicense({ token: "not-a-jwt", publicKeyPem: publicKey }).reason).toBe("malformed_jwt");
  });

  it("saveSuiteLicense validates and writes ~/.infinibot/license.jwt with mode 0o600", () => {
    const dir = mkTmpDir();
    const licensePath = path.join(dir, ".infinibot", "license.jwt");
    const { publicKey, privateKey } = makeKeypair();

    // Invalid token must not be written
    const badSave = saveSuiteLicense("bad.token.here", { licensePath, publicKeyPem: publicKey, now: nowMs });
    expect(badSave.ok).toBe(false);
    expect(fs.existsSync(licensePath)).toBe(false);

    // Valid token is persisted with 0o600 and read back cleanly
    const token = signSuiteJwt(
      { sub: "u_disk", email: "pro@infinibot.dev", tier: "pro", apps: ["infinibot", "robovoice", "flypic"], exp: nowSec + 86400 },
      privateKey,
    );
    const saved = saveSuiteLicense(token, { licensePath, publicKeyPem: publicKey, now: nowMs });
    expect(saved.ok).toBe(true);
    expect(saved.path).toBe(licensePath);
    expect(saved.verification.valid).toBe(true);
    expect(saved.verification.source).toBe("file");

    const stat = fs.statSync(licensePath);
    expect(stat.mode & 0o777).toBe(0o600);

    const readBack = verifySuiteLicense({ licensePath, publicKeyPem: publicKey, env: {}, now: nowMs });
    expect(readBack.valid).toBe(true);
    expect(readBack.source).toBe("file");
    expect(readBack.payload?.sub).toBe("u_disk");

    expect(defaultSuiteLicensePath({ HOME: dir })).toBe(licensePath);
    expect(suiteLicenseCacheStamp({ licensePath, publicKeyPem: publicKey, env: {}, now: nowMs })).toMatch(/^suite:[0-9a-f]{16}:valid$/);
  });
});
