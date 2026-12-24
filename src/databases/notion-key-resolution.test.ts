import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { agentSecretRef, setAgentSecret } from "../agents/agent-secret-store.js";
import { runWithUserId } from "../config/paths.js";
import {
  getNotionConfig,
  resolveNotionApiKey,
  setNotionRuntimeOverride,
  type ResolveNotionKeyDeps,
} from "./notion-config.js";
import {
  checkNotionKey,
  clearNotionKeyCheckCache,
  noteNotionAuthFailure,
  notionConnectionStatus,
  notionErrorStatus,
  notionRpcError,
  NOTION_KEY_INVALID_CODE,
  NOTION_NOT_CONNECTED_CODE,
} from "./notion-key-check.js";

// Fake keys only — never real secrets.
const ENV_KEY = "ntn_env_stale_key_0001";
const FILE_KEY = "ntn_file_key_0002";
const VAULT_KEY = "ntn_vault_key_0003";
const PROFILE_KEY = "ntn_profile_key_0004";

let stateDir: string;

function deps(over: Partial<ResolveNotionKeyDeps> = {}): ResolveNotionKeyDeps {
  return {
    env: {},
    saas: false,
    sharedTenantScope: false,
    stateDir,
    readConfigKey: () => null,
    readAuthProfileKey: () => null,
    ...over,
  };
}

function putVault(value: string, agent = "main") {
  setAgentSecret(agentSecretRef(agent, "notion-api-key"), value, { stateDir });
}

beforeEach(() => {
  stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "notion-key-"));
  setNotionRuntimeOverride(null);
  clearNotionKeyCheckCache();
});

afterEach(() => {
  setNotionRuntimeOverride(null);
  fs.rmSync(stateDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("resolveNotionApiKey — SaaS (SAAS_MODE=1)", () => {
  it("never uses the process env key, even when it is the only key", () => {
    expect(resolveNotionApiKey(deps({ saas: true, env: { NOTION_API_KEY: ENV_KEY } }))).toBeNull();
  });

  it("uses the tenant's own infinibot.json key even when boot copied it into the env (old nulling bug)", () => {
    const r = resolveNotionApiKey(
      deps({ saas: true, env: { NOTION_API_KEY: FILE_KEY }, readConfigKey: () => FILE_KEY }),
    );
    expect(r).toEqual({ key: FILE_KEY, source: "config" });
  });

  it("a stale env key never beats the tenant's saved key", () => {
    const r = resolveNotionApiKey(
      deps({ saas: true, env: { NOTION_API_KEY: ENV_KEY }, readConfigKey: () => FILE_KEY }),
    );
    expect(r?.key).toBe(FILE_KEY);
  });

  it("vault (setup card / request_secret) → config → auth profile", () => {
    putVault(VAULT_KEY);
    expect(
      resolveNotionApiKey(
        deps({ saas: true, readConfigKey: () => FILE_KEY, readAuthProfileKey: () => PROFILE_KEY }),
      ),
    ).toEqual({ key: VAULT_KEY, source: "vault" });
    expect(
      resolveNotionApiKey(
        deps({
          saas: true,
          stateDir: fs.mkdtempSync(path.join(os.tmpdir(), "notion-empty-")),
          readAuthProfileKey: () => PROFILE_KEY,
        }),
      ),
    ).toEqual({ key: PROFILE_KEY, source: "auth-profile" });
  });

  it("finds a key saved by another agent's card (vault://agents/<id>/notion-api-key)", () => {
    putVault(VAULT_KEY, "acme-ceo");
    expect(resolveNotionApiKey(deps({ saas: true }))).toEqual({ key: VAULT_KEY, source: "vault" });
  });

  it("member on a shared gateway: no operator config key, no process-wide wizard override", () => {
    setNotionRuntimeOverride({ apiKey: "ntn_operator_override" });
    const r = resolveNotionApiKey(
      deps({
        saas: true,
        sharedTenantScope: true,
        env: { NOTION_API_KEY: ENV_KEY },
        readConfigKey: () => "ntn_operator_config",
      }),
    );
    expect(r).toBeNull();
    putVault(VAULT_KEY);
    expect(
      resolveNotionApiKey(deps({ saas: true, sharedTenantScope: true, readConfigKey: () => "x" })),
    ).toEqual({ key: VAULT_KEY, source: "vault" });
  });
});

describe("resolveNotionApiKey — self-hosted / desktop", () => {
  it("saved keys beat a stale env var: vault → config → auth profile → env", () => {
    const env = { NOTION_API_KEY: ENV_KEY };
    putVault(VAULT_KEY);
    expect(resolveNotionApiKey(deps({ env, readConfigKey: () => FILE_KEY }))?.source).toBe("vault");
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), "notion-empty-"));
    expect(
      resolveNotionApiKey(deps({ env, stateDir: empty, readConfigKey: () => FILE_KEY })),
    ).toEqual({ key: FILE_KEY, source: "config" });
    expect(
      resolveNotionApiKey(deps({ env, stateDir: empty, readAuthProfileKey: () => PROFILE_KEY })),
    ).toEqual({ key: PROFILE_KEY, source: "auth-profile" });
    expect(resolveNotionApiKey(deps({ env, stateDir: empty }))).toEqual({
      key: ENV_KEY,
      source: "env",
    });
  });

  it("the wizard's in-memory override wins (verify before save)", () => {
    putVault(VAULT_KEY);
    setNotionRuntimeOverride({ apiKey: "ntn_wizard_0005" });
    expect(resolveNotionApiKey(deps({ readConfigKey: () => FILE_KEY }))).toEqual({
      key: "ntn_wizard_0005",
      source: "wizard",
    });
  });

  it("sanitizes pasted junk and skips unusable values", () => {
    expect(resolveNotionApiKey(deps({ env: { NOTION_API_KEY: `  ${ENV_KEY}​ ` } }))?.key).toBe(
      ENV_KEY,
    );
    expect(
      resolveNotionApiKey(
        deps({ readConfigKey: () => "ntn_bad…", env: { NOTION_API_KEY: ENV_KEY } }),
      )?.source,
    ).toBe("env");
  });
});

describe("getNotionConfig uses the resolver", () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  it("self-hosted: env-only key still works (legacy installs)", () => {
    delete process.env.SAAS_MODE;
    process.env.NOTION_API_KEY = ENV_KEY;
    expect(getNotionConfig().apiKey).toBe(ENV_KEY);
  });
});

function res(status: number): Response {
  return new Response(status === 200 ? '{"object":"user"}' : '{"object":"error"}', { status });
}

describe("checkNotionKey — live GET /v1/users/me", () => {
  it("200 → valid, sends the key as a Bearer token to users/me, caches the answer", async () => {
    const fetchImpl = vi.fn(async () => res(200));
    expect(await checkNotionKey(FILE_KEY, { fetchImpl })).toBe("valid");
    expect(await checkNotionKey(FILE_KEY, { fetchImpl })).toBe("valid");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.notion.com/v1/users/me");
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${FILE_KEY}`);
  });

  it("401 → invalid", async () => {
    expect(await checkNotionKey(ENV_KEY, { fetchImpl: async () => res(401) })).toBe("invalid");
  });

  it("timeout / network error → unknown (never throws, never 'invalid')", async () => {
    const fetchImpl = vi.fn(
      (_u: unknown, init?: RequestInit) =>
        new Promise<Response>((_r, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("timeout", "TimeoutError")),
          );
        }),
    );
    expect(await checkNotionKey(FILE_KEY, { fetchImpl: fetchImpl as never, timeoutMs: 20 })).toBe(
      "unknown",
    );
  });

  it("429 / 5xx → unknown (rate limits don't flip a key to reconnect)", async () => {
    expect(await checkNotionKey("ntn_a", { fetchImpl: async () => res(429) })).toBe("unknown");
    expect(await checkNotionKey("ntn_b", { fetchImpl: async () => res(503) })).toBe("unknown");
  });

  it("a new key is checked fresh (cache is per key); concurrent checks share one request", async () => {
    const fetchImpl = vi.fn(async (_u: unknown, init?: RequestInit) =>
      res((init?.headers as Record<string, string>).Authorization.endsWith(ENV_KEY) ? 401 : 200),
    );
    expect(await checkNotionKey(ENV_KEY, { fetchImpl })).toBe("invalid");
    const [a, b] = await Promise.all([
      checkNotionKey(FILE_KEY, { fetchImpl }),
      checkNotionKey(FILE_KEY, { fetchImpl }),
    ]);
    expect([a, b]).toEqual(["valid", "valid"]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("unknown expires fast; valid is cached for minutes", async () => {
    let t = 0;
    const now = () => t;
    const fetchImpl = vi.fn(async () => res(503));
    await checkNotionKey(FILE_KEY, { fetchImpl, now });
    t += 31_000;
    await checkNotionKey(FILE_KEY, { fetchImpl, now });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("a 401 seen by any Notion call marks the key invalid without waiting for the TTL", async () => {
    const fetchImpl = vi.fn(async () => res(200));
    expect(await checkNotionKey(FILE_KEY, { fetchImpl })).toBe("valid");
    noteNotionAuthFailure(FILE_KEY);
    expect(await checkNotionKey(FILE_KEY, { fetchImpl })).toBe("invalid");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe("notionConnectionStatus", () => {
  it("no key → missing + needsReconnect, code NOT_CONFIGURED", async () => {
    const st = await notionConnectionStatus({ resolve: () => null });
    expect(st).toMatchObject({ configured: false, connected: false, needsReconnect: true });
    expect(st.code).toBe(NOTION_NOT_CONNECTED_CODE);
  });

  it("revoked key → configured but not connected, code NOTION_AUTH_FAILED", async () => {
    const st = await notionConnectionStatus({
      resolve: () => ({ key: ENV_KEY, source: "env" }),
      fetchImpl: async () => res(401),
    });
    expect(st).toMatchObject({
      configured: true,
      connected: false,
      needsReconnect: true,
      state: "invalid",
    });
    expect(st.code).toBe(NOTION_KEY_INVALID_CODE);
    expect(JSON.stringify(st)).not.toContain(ENV_KEY);
  });

  it("Notion unreachable → still connected (no false reconnect)", async () => {
    const st = await notionConnectionStatus({
      resolve: () => ({ key: FILE_KEY, source: "config" }),
      fetchImpl: async () => {
        throw new Error("ECONNRESET");
      },
    });
    expect(st).toMatchObject({ connected: true, needsReconnect: false, state: "unknown" });
  });
});

describe("Notion error mapping", () => {
  it("maps 'Notion API 401: …' and status-bearing errors to NOTION_AUTH_FAILED with a safe message", () => {
    expect(notionErrorStatus(new Error("Notion API 401: unauthorized"))).toBe(401);
    expect(notionErrorStatus(Object.assign(new Error("x"), { status: 401 }))).toBe(401);
    const e = notionRpcError(new Error('Notion API 401: {"message":"API token is invalid."}'));
    expect(e.code).toBe(NOTION_KEY_INVALID_CODE);
    expect(e.message).toMatch(/invalid or revoked/);
  });

  it("403 (page not shared) is NOT treated as a bad key", () => {
    expect(notionRpcError(new Error("Notion API 403: restricted_resource")).code).toBe(
      "INTERNAL_ERROR",
    );
  });
});

describe("vault search dirs", () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });
  const run = () =>
    resolveNotionApiKey({ readConfigKey: () => null, readAuthProfileKey: () => null });

  it("fleet tenant Machine: a member request finds the key the setup card stored in the Machine's root vault", () => {
    process.env.INFINIBOT_STATE_DIR = stateDir;
    process.env.SAAS_MODE = "1";
    process.env.FLEET_TENANT_ID = "t_test";
    putVault(VAULT_KEY); // root: <stateDir>/agent-secrets.json
    expect(runWithUserId("user_member", run)).toEqual({ key: VAULT_KEY, source: "vault" });
  });
});
