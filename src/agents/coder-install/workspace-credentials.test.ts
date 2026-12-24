import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { resolveStateDir, runWithUserId } from "../../config/paths.js";
import { applyCoderSpawnEnv, setCoderKey } from "./keys.js";
import { chooseCoderLaunch, NO_CODER_REASON, type CoderReadiness } from "./readiness.js";
import {
  cliLoginOnDisk,
  cliLoginState,
  gatewayEnvKeyNames,
  isAnthropicApiKey,
  workspaceCredentialEnv,
} from "./workspace-credentials.js";

const ENV_KEYS = [
  "INFINIBOT_STATE_DIR",
  "INFINIBOT_AGENT_DIR",
  "SAAS_MODE",
  "HOME",
  "CLAUDE_CONFIG_DIR",
  "CODEX_HOME",
  "XDG_DATA_HOME",
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "CODEX_API_KEY",
  "OPENROUTER_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
];
const saved: Record<string, string | undefined> = {};
let root = "";
let stateDir = "";
let home = "";

const OPERATOR_ANTHROPIC = "sk-ant-api03-OPERATOR-operator-operator";
const TENANT_ANTHROPIC = "sk-ant-api03-TENANT-tenant-tenant-tenant";

function writeStore(agentDir: string, profiles: Record<string, unknown>) {
  fs.mkdirSync(agentDir, { recursive: true });
  fs.writeFileSync(
    path.join(agentDir, "auth-profiles.json"),
    JSON.stringify({ version: 1, profiles }),
  );
}
const tenantAgentDir = (ns: string) =>
  runWithUserId(ns, () => path.join(resolveStateDir(), "agents", "main", "agent"));

beforeEach(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  for (const k of ENV_KEYS) delete process.env[k];
  root = fs.mkdtempSync(path.join(os.tmpdir(), "ib-wscred-"));
  stateDir = path.join(root, "state");
  home = path.join(root, "home");
  fs.mkdirSync(home, { recursive: true });
  process.env.HOME = home;
  process.env.INFINIBOT_STATE_DIR = stateDir;
  process.env.INFINIBOT_AGENT_DIR = path.join(stateDir, "agents", "main", "agent");
  process.env.SAAS_MODE = "0";
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  fs.rmSync(root, { recursive: true, force: true });
});

describe("workspace credential mapping", () => {
  it("a tenant scope reads only the tenant store, never the operator store or env", () => {
    writeStore(process.env.INFINIBOT_AGENT_DIR!, {
      "anthropic:default": { type: "api_key", provider: "anthropic", key: OPERATOR_ANTHROPIC },
      "openai:default": { type: "api_key", provider: "openai", key: "sk-proj-operator-123456" },
    });
    writeStore(tenantAgentDir("tenant-a"), {
      "anthropic:default": { type: "api_key", provider: "anthropic", key: TENANT_ANTHROPIC },
    });
    // tenant-b has only the providers a typical cloud workspace has.
    writeStore(tenantAgentDir("tenant-b"), {
      "google:default": { type: "api_key", provider: "google", key: "AIza-tenant-b-google" },
      "ollama-cloud:default": { type: "api_key", provider: "ollama-cloud", key: "ollama-b-key" },
    });
    process.env.OPENAI_API_KEY = "sk-gateway-process-env";

    const a = runWithUserId("tenant-a", () => applyCoderSpawnEnv("claude-code", {}));
    expect(a.ANTHROPIC_API_KEY).toBe(TENANT_ANTHROPIC);
    const aCodex = runWithUserId("tenant-a", () => workspaceCredentialEnv("codex"));
    expect(aCodex).toEqual({}); // operator's openai key is NOT merged in

    const b = runWithUserId("tenant-b", () => workspaceCredentialEnv("claude-code"));
    expect(b).toEqual({});
    const bOc = runWithUserId("tenant-b", () => workspaceCredentialEnv("opencode"));
    expect(bOc).toEqual({ GOOGLE_GENERATIVE_AI_API_KEY: "AIza-tenant-b-google" });
    // The gateway env never counts as a tenant credential.
    expect(runWithUserId("tenant-b", () => gatewayEnvKeyNames("codex"))).toEqual([]);
    expect(gatewayEnvKeyNames("codex")).toEqual(["OPENAI_API_KEY"]);

    // On a tenant the workspace key wins over an inherited gateway env value.
    const env = runWithUserId("tenant-a", () =>
      applyCoderSpawnEnv("claude-code", { ANTHROPIC_API_KEY: OPERATOR_ANTHROPIC }),
    );
    expect(env.ANTHROPIC_API_KEY).toBe(TENANT_ANTHROPIC);
  });

  it("maps sk-ant API keys only (no OAuth tokens, no other strings)", () => {
    expect(isAnthropicApiKey(TENANT_ANTHROPIC)).toBe(true);
    expect(isAnthropicApiKey("sk-ant-oat01-abcdefghij")).toBe(false);
    expect(isAnthropicApiKey("ya29.some-google-token")).toBe(false);
    const dir = tenantAgentDir("tenant-c");
    writeStore(dir, {
      "anthropic:default": { type: "api_key", provider: "anthropic", key: "sk-ant-oat01-oauthtok" },
      "anthropic:other": { type: "api_key", provider: "anthropic", key: "not-an-anthropic-key" },
      "anthropic:tok": { type: "token", provider: "anthropic", token: TENANT_ANTHROPIC },
    });
    expect(runWithUserId("tenant-c", () => workspaceCredentialEnv("claude-code"))).toEqual({});
    writeStore(dir, {
      "anthropic:default": { type: "api_key", provider: "anthropic", key: "sk-ant-oat01-oauthtok" },
      "anthropic:work": { type: "api_key", provider: "anthropic", key: TENANT_ANTHROPIC },
      "openai:default": { type: "api_key", provider: "openai", key: "sk-proj-tenant-c-1234" },
      "openrouter:default": { type: "api_key", provider: "openrouter", key: "sk-or-v1-tenant-c" },
    });
    expect(runWithUserId("tenant-c", () => workspaceCredentialEnv("claude-code"))).toEqual({
      ANTHROPIC_API_KEY: TENANT_ANTHROPIC,
    });
    expect(runWithUserId("tenant-c", () => workspaceCredentialEnv("codex"))).toEqual({
      OPENAI_API_KEY: "sk-proj-tenant-c-1234",
      CODEX_API_KEY: "sk-proj-tenant-c-1234",
    });
    expect(runWithUserId("tenant-c", () => workspaceCredentialEnv("opencode"))).toEqual({
      OPENROUTER_API_KEY: "sk-or-v1-tenant-c",
      ANTHROPIC_API_KEY: TENANT_ANTHROPIC,
      OPENAI_API_KEY: "sk-proj-tenant-c-1234",
    });
  });

  it("no mapping when a CLI login is on disk or a coder key is stored", () => {
    writeStore(tenantAgentDir("tenant-d"), {
      "anthropic:default": { type: "api_key", provider: "anthropic", key: TENANT_ANTHROPIC },
      "openai:default": { type: "api_key", provider: "openai", key: "sk-proj-tenant-d-1234" },
    });
    fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
    fs.writeFileSync(path.join(home, ".claude", ".credentials.json"), '{"claudeAiOauth":{}}');
    expect(cliLoginState("claude-code", { platform: "linux" })).toBe("signed-in");
    const claude = runWithUserId("tenant-d", () => applyCoderSpawnEnv("claude-code", {}));
    expect(claude.ANTHROPIC_API_KEY).toBeUndefined();

    runWithUserId("tenant-d", () => setCoderKey("codex", "OPENAI_API_KEY", "sk-coder-key-codex-1"));
    const codex = runWithUserId("tenant-d", () => applyCoderSpawnEnv("codex", {}));
    expect(codex.OPENAI_API_KEY).toBe("sk-coder-key-codex-1");
    expect(codex.CODEX_API_KEY).toBeUndefined();
  });

  it("locally an already-exported key wins over the mapped one", () => {
    writeStore(process.env.INFINIBOT_AGENT_DIR!, {
      "openai:default": { type: "api_key", provider: "openai", key: "sk-proj-store-1234" },
    });
    const env = applyCoderSpawnEnv("codex", { OPENAI_API_KEY: "sk-exported-by-operator" });
    expect(env.OPENAI_API_KEY).toBe("sk-exported-by-operator");
    expect(env.CODEX_API_KEY).toBe("sk-proj-store-1234");
  });

  it("login probes honour relocated homes; macOS claude is 'unknown' (keychain)", () => {
    expect(cliLoginState("claude-code", { platform: "linux" })).toBe("none");
    expect(cliLoginState("claude-code", { platform: "darwin" })).toBe("unknown");
    expect(cliLoginOnDisk("claude-code", { platform: "darwin" })).toBe(true);
    const codexHome = path.join(root, "codex-home");
    fs.mkdirSync(codexHome);
    fs.writeFileSync(path.join(codexHome, "auth.json"), "{}");
    expect(cliLoginState("codex")).toBe("none");
    expect(cliLoginState("codex", { env: { CODEX_HOME: codexHome } })).toBe("signed-in");
    expect(cliLoginState("grok")).toBe("unknown");
  });
});

describe("chooseCoderLaunch", () => {
  const r = (backend: CoderReadiness["backend"], usable: boolean): CoderReadiness => ({
    backend,
    usable,
    installed: usable,
    auth: usable ? "cli-login" : "none",
    ...(usable ? {} : { reason: `${backend} isn't installed` }),
  });
  const probeOf = (ok: string[]) => {
    const calls: string[] = [];
    return {
      calls,
      probe: (b: CoderReadiness["backend"]) => {
        calls.push(b);
        return r(b, ok.includes(b));
      },
    };
  };

  it("primary usable → unchanged, nothing else probed", () => {
    const p = probeOf(["claude-code", "codex"]);
    const c = chooseCoderLaunch({ primary: "claude-code", fallback: "codex", probe: p.probe });
    expect(c).toMatchObject({ kind: "cli", primary: "claude-code", fallback: "codex" });
    expect(c.kind === "cli" && c.switchedFrom).toBeFalsy();
    expect(p.calls).toEqual(["claude-code"]);
  });

  it("primary not usable → fallback first, then another installed backend", () => {
    const p1 = probeOf(["opencode", "codex"]);
    expect(
      chooseCoderLaunch({ primary: "claude-code", fallback: "opencode", probe: p1.probe }),
    ).toMatchObject({ kind: "cli", primary: "opencode", switchedFrom: "claude-code" });
    expect(p1.calls).toEqual(["claude-code", "opencode"]);

    const p2 = probeOf(["codex"]);
    expect(chooseCoderLaunch({ primary: "claude-code", probe: p2.probe })).toMatchObject({
      kind: "cli",
      primary: "codex",
      switchedFrom: "claude-code",
    });
  });

  it("nothing usable → embedded with the plain reason", () => {
    const p = probeOf([]);
    const c = chooseCoderLaunch({ primary: "codex", fallback: "grok", probe: p.probe });
    expect(c.kind).toBe("embedded");
    expect(c.kind === "embedded" && c.reason).toBe(NO_CODER_REASON);
    expect(p.calls).toEqual(["codex", "grok", "claude-code", "opencode"]);
  });
});

import { isCoderAuthFailure } from "./readiness.js";

describe("isCoderAuthFailure", () => {
  it("spots expired / invalid CLI sign-ins", () => {
    expect(isCoderAuthFailure("Error: OAuth session expired and could not be refreshed")).toBe(
      true,
    );
    expect(isCoderAuthFailure('API Error: 401 {"type":"authentication_error"}')).toBe(true);
    expect(isCoderAuthFailure("Invalid API key · Please run /login")).toBe(true);
    expect(isCoderAuthFailure("Your access token could not be refreshed")).toBe(true);
  });
  it("ignores ordinary task failures", () => {
    expect(isCoderAuthFailure("tests failed: 3 of 10")).toBe(false);
    expect(isCoderAuthFailure("")).toBe(false);
    expect(isCoderAuthFailure(undefined)).toBe(false);
  });
});
