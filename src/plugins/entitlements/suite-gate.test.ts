import { generateKeyPairSync, sign } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { normalizePluginsConfig, resolveEnableState } from "../config-state.js";
import { pluginAccessDecision } from "./access.js";

function makeKeypair() {
  return generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
}

function signSuiteJwt(payload: Record<string, unknown>, privateKeyPem: string): string {
  const h = Buffer.from(JSON.stringify({ alg: "EdDSA", typ: "JWT" }), "utf8").toString("base64url");
  const p = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = sign(null, Buffer.from(`${h}.${p}`, "utf8"), privateKeyPem).toString("base64url");
  return `${h}.${p}.${sig}`;
}

const PRO_PLUGINS = [
  "business-agency",
  "content-studio",
  "community-manager",
  "canvas-library",
  "discipline",
  "solidcraft",
] as const;

const OPEN_CORE_PLUGINS = [
  "memory-core",
  "memory-lancedb",
  "robovoice-bridge",
  "telegram",
  "discord",
  "slack",
  "google-antigravity-auth",
  "google-gemini-cli-auth",
] as const;

const savedEnv = {
  INFINIBOT_LICENSE_KEY: process.env.INFINIBOT_LICENSE_KEY,
  INFINIBOT_SUITE_PUBLIC_KEY_PEM: process.env.INFINIBOT_SUITE_PUBLIC_KEY_PEM,
  HOME: process.env.HOME,
};

const tempDirs: string[] = [];
function mkTmpHome(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "infinibot-suite-gate-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  while (tempDirs.length) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Pro plugin Suite License feature gate", () => {
  const noEnt = () => ({ state: "none" as const });

  it("gates all 6 Pro plugins when no Suite License is present", () => {
    const emptyHome = mkTmpHome();
    const env: NodeJS.ProcessEnv = { HOME: emptyHome };

    for (const id of PRO_PLUGINS) {
      const decision = pluginAccessDecision(id, { env, lookup: noEnt });
      expect(decision.loadable).toBe(false);
      expect(decision.status).toBe("locked-purchase");
      expect(decision.requires.purchase).toBe(true);
      expect(decision.requiredPlan).toBe("pro");
      expect(decision.reason).toContain("Suite Pro ($49/mo)");
      expect(decision.reason).toContain("InfiniBot + RoboVoice + FlyPic");
    }
  });

  it("keeps open-core extensions 100% free and ungated", () => {
    const emptyHome = mkTmpHome();
    const env: NodeJS.ProcessEnv = { HOME: emptyHome };

    for (const id of OPEN_CORE_PLUGINS) {
      const decision = pluginAccessDecision(id, { env, lookup: noEnt });
      expect(decision.loadable).toBe(true);
      expect(decision.status).toBe("free");
      expect(decision.requires.purchase).toBe(false);
    }
  });

  it("unlocks all 6 Pro plugins with a valid Suite Pro Ed25519 license", () => {
    const { publicKey, privateKey } = makeKeypair();
    const nowMs = Date.UTC(2026, 6, 1, 0, 0, 0);
    const token = signSuiteJwt(
      {
        sub: "user_pro",
        tier: "pro",
        apps: ["infinibot", "robovoice", "flypic"],
        exp: Math.floor(nowMs / 1000) + 86400,
      },
      privateKey,
    );
    const env: NodeJS.ProcessEnv = {
      HOME: mkTmpHome(),
      INFINIBOT_LICENSE_KEY: token,
      INFINIBOT_SUITE_PUBLIC_KEY_PEM: publicKey,
    };

    for (const id of PRO_PLUGINS) {
      const decision = pluginAccessDecision(id, { env, now: nowMs, lookup: noEnt });
      expect(decision.loadable).toBe(true);
      expect(decision.status).toBe("unlocked");
      expect(decision.source).toBe("plan:pro");
    }
  });

  it("blocks Pro plugins in resolveEnableState even when enabled in config, unless entitled", () => {
    const home = mkTmpHome();
    process.env.HOME = home;
    delete process.env.INFINIBOT_LICENSE_KEY;
    delete process.env.INFINIBOT_SUITE_PUBLIC_KEY_PEM;

    const cfg = normalizePluginsConfig({
      entries: {
        "business-agency": { enabled: true },
        "memory-core": { enabled: true },
        "robovoice-bridge": { enabled: true },
      },
    });

    const proState = resolveEnableState("business-agency", "bundled", cfg);
    expect(proState.enabled).toBe(false);
    expect(proState.reason).toContain("Suite Pro ($49/mo)");

    expect(resolveEnableState("memory-core", "bundled", cfg).enabled).toBe(true);
    expect(resolveEnableState("robovoice-bridge", "bundled", cfg).enabled).toBe(true);

    // Now activate a valid Suite Pro license in env and verify it unlocks
    const { publicKey, privateKey } = makeKeypair();
    const token = signSuiteJwt(
      {
        sub: "user_pro",
        tier: "pro",
        apps: ["infinibot", "robovoice", "flypic"],
        exp: Math.floor(Date.now() / 1000) + 86400,
      },
      privateKey,
    );
    process.env.INFINIBOT_LICENSE_KEY = token;
    process.env.INFINIBOT_SUITE_PUBLIC_KEY_PEM = publicKey;

    expect(resolveEnableState("business-agency", "bundled", cfg).enabled).toBe(true);
  });
});
