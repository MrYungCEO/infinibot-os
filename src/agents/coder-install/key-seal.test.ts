/**
 * Coder CLI credentials on hosted workspaces: sealed at rest, opened only by
 * the workspace that stored them, never readable from another tenant's scope.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";

import { runWithUserId } from "../../config/paths.js";
import { isSealed, openCoderKey, sealCoderKey } from "./key-seal.js";
import { applyCoderSpawnEnv, coderKeyEnv, coderKeyNames, setCoderKey } from "./keys.js";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "ib-key-seal-test-"));
const ENV_KEYS = [
  "INFINIBOT_STATE_DIR",
  "INFINIBOT_AGENT_DIR",
  "FLEET_TENANT_ID",
  "BYOK_KEK",
  "BYOK_KEK_ID",
];
const saved: Record<string, string | undefined> = {};
const TOKEN = "sk-ant-oat01-test-token-value-0123456789";
let n = 0;

beforeEach(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  const state = path.join(TMP, `state-${n++}`);
  process.env.INFINIBOT_STATE_DIR = state;
  process.env.INFINIBOT_AGENT_DIR = path.join(state, "agents", "main", "agent");
  delete process.env.FLEET_TENANT_ID;
  delete process.env.BYOK_KEK;
  delete process.env.BYOK_KEK_ID;
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

afterAll(() => fs.rmSync(TMP, { recursive: true, force: true }));

function storeText(): string {
  return fs.readFileSync(path.join(process.env.INFINIBOT_AGENT_DIR!, "auth-profiles.json"), "utf8");
}

describe("coder key sealing", () => {
  it("local install: stored as before (plain), no data key file", () => {
    setCoderKey("claude-code", "CLAUDE_CODE_OAUTH_TOKEN", TOKEN);
    expect(storeText()).toContain(TOKEN);
    expect(coderKeyEnv("claude-code").CLAUDE_CODE_OAUTH_TOKEN).toBe(TOKEN);
    expect(fs.existsSync(path.join(process.env.INFINIBOT_AGENT_DIR!, "coder-keys.dek.json"))).toBe(
      false,
    );
  });

  it("fleet tenant Machine: the store never holds the token in the clear", () => {
    process.env.FLEET_TENANT_ID = "t_alpha";
    setCoderKey("claude-code", "CLAUDE_CODE_OAUTH_TOKEN", TOKEN);
    const text = storeText();
    expect(text).not.toContain(TOKEN);
    expect(text).toContain("ibseal:v1:");
    const dek = path.join(process.env.INFINIBOT_AGENT_DIR!, "coder-keys.dek.json");
    expect(fs.statSync(dek).mode & 0o777).toBe(0o600);
    expect(coderKeyEnv("claude-code").CLAUDE_CODE_OAUTH_TOKEN).toBe(TOKEN);
    expect(applyCoderSpawnEnv("claude-code", {}).CLAUDE_CODE_OAUTH_TOKEN).toBe(TOKEN);
  });

  it("a store copied to another tenant's Machine does not open there", () => {
    process.env.FLEET_TENANT_ID = "t_alpha";
    setCoderKey("grok-build", "XAI_API_KEY", "xai-test-key-0123456789");
    process.env.FLEET_TENANT_ID = "t_beta";
    expect(coderKeyEnv("grok-build")).toEqual({});
    expect(applyCoderSpawnEnv("grok", {}).XAI_API_KEY).toBeUndefined();
  });

  it("a sealed value moved to another variable does not open (AAD binds the name)", () => {
    process.env.FLEET_TENANT_ID = "t_alpha";
    const dir = path.join(TMP, "aad");
    fs.mkdirSync(dir, { recursive: true });
    const sealed = sealCoderKey(dir, "coder-cli:gemini:GEMINI_API_KEY", "AIzaSyX");
    expect(isSealed(sealed)).toBe(true);
    expect(openCoderKey(dir, "coder-cli:gemini:GEMINI_API_KEY", sealed)).toBe("AIzaSyX");
    expect(openCoderKey(dir, "coder-cli:grok-build:XAI_API_KEY", sealed)).toBeNull();
    // Tampering is rejected.
    expect(
      openCoderKey(dir, "coder-cli:gemini:GEMINI_API_KEY", `${sealed.slice(0, -4)}AAAA`),
    ).toBeNull();
  });

  it("scoped tenants on one gateway: B never sees or uses A's CLI credentials", () => {
    runWithUserId("tenant-a", () => setCoderKey("claude-code", "CLAUDE_CODE_OAUTH_TOKEN", TOKEN));
    runWithUserId("tenant-a", () => {
      expect(coderKeyNames("claude-code")).toEqual(["CLAUDE_CODE_OAUTH_TOKEN"]);
      expect(coderKeyEnv("claude-code").CLAUDE_CODE_OAUTH_TOKEN).toBe(TOKEN);
    });
    runWithUserId("tenant-b", () => {
      expect(coderKeyNames("claude-code")).toEqual([]);
      expect(applyCoderSpawnEnv("claude-code", {}).CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    });
    // And the operator's own (unscoped) store doesn't inherit it either.
    expect(coderKeyEnv("claude-code")).toEqual({});
  });
});
