/**
 * "Claude is always the default no matter what onboarding selects."
 *
 * Each test runs the onboarding finish for one brain choice through the real
 * RPC handler the onboarding brain step calls (cliRouting.connect for a
 * subscription CLI, voice.setup.brain {brainChoice:true} for a local model or
 * an API key), then checks what chat and coder spawns resolve to from the
 * config it wrote. No CLI or provider is called: the connection test and the
 * install/sign-in probes are stubbed.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// One in-memory infinibot.json shared by both config entry points.
const store = vi.hoisted(() => ({ file: {} as Record<string, unknown> }));
vi.mock("../../config/config.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../config/config.js")>();
  return {
    ...actual,
    // Schema validation only: plugin discovery isn't part of this test.
    validateConfigObjectWithPlugins: (raw: unknown) => actual.validateConfigObject(raw),
    loadConfig: () => structuredClone(store.file),
    readConfigFileSnapshot: async () => ({
      raw: JSON.stringify(store.file),
      parsed: structuredClone(store.file),
      valid: true,
    }),
    writeConfigFile: async (cfg: Record<string, unknown>) => {
      store.file = structuredClone(cfg);
    },
  };
});
vi.mock("../../config/io.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../config/io.js")>();
  return {
    ...actual,
    loadConfig: () => structuredClone(store.file),
    readConfigFileSnapshot: async () => ({
      raw: JSON.stringify(store.file),
      parsed: structuredClone(store.file),
      valid: true,
    }),
    writeConfigFile: async (cfg: Record<string, unknown>) => {
      store.file = structuredClone(cfg);
    },
  };
});
// The one-turn connection test would run the real CLI: it "answers".
vi.mock("../../agents/cli-routing-setup.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../agents/cli-routing-setup.js")>();
  return {
    ...actual,
    testCliProvider: async () => ({ ok: true as const, reply: "Ready", ms: 5 }),
  };
});
// Every CLI looks installed and signed in (no binaries are spawned).
vi.mock("../../agents/coder-install/status.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../agents/coder-install/status.js")>();
  return {
    ...actual,
    coderStatus: async () => ({ installed: true, auth: "signed-in", version: "1.0.0" }),
    invalidateCoderStatus: () => {},
  };
});

const { cliRoutingHandlers } = await import("./cli-routing.js");
const { voiceSetupHandlers } = await import("./voice-setup.js");
const { setCliRoutingBinResolver } = await import("../../agents/cli-routing.js");
const { resolveDefaultModelForAgent } = await import("../../agents/model-selection.js");
const { resolveAgentCoderBackends } = await import("../../agents/agent-integration-config.js");
const { getCoderBackendId } = await import("../../agents/coder-backend/registry.js");
const { validateConfigObject } = await import("../../config/validation.js");

type Res = { ok: boolean; payload?: any; error?: { code: string; message: string } };
async function call(
  handlers: Record<string, (o: never) => unknown>,
  method: string,
  params: unknown,
): Promise<Res> {
  let res: Res = { ok: false };
  await handlers[method]!({
    params,
    respond: (ok: boolean, payload?: unknown, error?: { code: string; message: string }) => {
      res = { ok, payload, error };
    },
  } as never);
  return res;
}

/** What the user ends up with: the chat brain (agent route) + the default coder. */
function resolved() {
  const cfg = structuredClone(store.file) as never;
  const chat = resolveDefaultModelForAgent({ cfg, agentId: "main" });
  return {
    chat: `${chat.provider}/${chat.model}`,
    coder: resolveAgentCoderBackends(cfg, "main").primary,
    registryCoder: getCoderBackendId(),
  };
}

function expectValid() {
  const v = validateConfigObject(store.file as never);
  expect(v.ok ? [] : v.issues).toEqual([]);
}

beforeEach(() => {
  // A fresh install: nothing chosen yet.
  store.file = { gateway: { mode: "local" } };
  setCliRoutingBinResolver((cmd) => `/usr/local/bin/${cmd}`);
  vi.stubEnv("SAAS_MODE", "");
  vi.stubEnv("CLOUD_MODE", "");
  vi.stubEnv("FLEET_TENANT_ID", "");
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () => new Response(JSON.stringify({ models: [{ name: "qwen3:8b" }] }), { status: 200 }),
    ),
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
afterAll(() => setCliRoutingBinResolver(undefined));

describe("nothing chosen", () => {
  it("Claude Code stays the default coder only when nothing was picked", () => {
    expect(resolved().coder).toBe("claude-code");
    expect(resolved().registryCoder).toBe("claude-code");
  });
});

describe("onboarding finish → chat brain + coder backend, per choice", () => {
  const subs = [
    { name: "Codex", provider: "codex-cli", chat: /^codex-cli\//, coder: "codex" },
    { name: "Gemini", provider: "gemini-cli", chat: /^gemini-cli\//, coder: "gemini" },
    { name: "Grok", provider: "grok-cli", chat: /^grok-cli\//, coder: "grok" },
  ] as const;

  for (const s of subs) {
    it(`${s.name}: chat and coder spawns both run on ${s.name}`, async () => {
      const res = await call(cliRoutingHandlers as never, "cliRouting.connect", {
        provider: s.provider,
      });
      expect(res.error).toBeUndefined();
      expect(res.ok).toBe(true);
      expect(res.payload?.ok).toBe(true);
      const r = resolved();
      expect(r.chat).toMatch(s.chat);
      expect(r.coder).toBe(s.coder);
      expect(r.registryCoder).toBe(s.coder);
      expect((store.file as any).onboarding.brain).toMatchObject({
        kind: "subscription",
        provider: s.provider,
      });
      // The chat picker reads cliRouting.status `active` / coder.backends.list `active`.
      expect(res.payload?.status?.active).toBe(s.provider);
      expectValid();
    });
  }

  it("Local: chat uses the local model even when a CLI was connected before", async () => {
    // An earlier pass connected Claude: routing on with claude-cli first.
    store.file = {
      gateway: { mode: "local" },
      cliRoutingEnabled: true,
      cliRouting: { providers: ["claude-cli", "codex-cli"] },
    };
    const res = await call(voiceSetupHandlers as never, "voice.setup.brain", {
      provider: "ollama",
      modelId: "qwen3:8b",
      brainChoice: true,
    });
    expect(res.ok).toBe(true);
    const r = resolved();
    expect(r.chat).toBe("ollama/qwen3:8b");
    expect((store.file as any).cliRoutingEnabled).toBe(false);
    expect((store.file as any).onboarding.brain).toMatchObject({
      kind: "local",
      model: "ollama/qwen3:8b",
    });
    // No CLI was chosen, so coders keep the built-in default.
    expect(r.coder).toBe("claude-code");
    expectValid();
  });

  it("API key: chat uses the key's model, not a previously connected CLI", async () => {
    store.file = {
      gateway: { mode: "local" },
      cliRoutingEnabled: true,
      cliRouting: { providers: ["claude-cli"] },
    };
    const res = await call(voiceSetupHandlers as never, "voice.setup.brain", {
      provider: "cloud",
      modelId: "openrouter/deepseek/deepseek-chat",
      brainChoice: true,
    });
    expect(res.ok).toBe(true);
    const r = resolved();
    expect(r.chat).toBe("openrouter/deepseek/deepseek-chat");
    expect((store.file as any).cliRoutingEnabled).toBe(false);
    expect((store.file as any).onboarding.brain).toMatchObject({ kind: "apikey" });
    expect(r.coder).toBe("claude-code");
    expectValid();
  });
});

describe("explicit choices and migration", () => {
  it("a coder picked in Setup › Coders is never replaced by an onboarding pick", async () => {
    store.file = {
      gateway: { mode: "local" },
      coder: { backend: "opencode", backendSetBy: "user" },
    };
    await call(cliRoutingHandlers as never, "cliRouting.connect", { provider: "codex-cli" });
    expect(resolved().chat).toMatch(/^codex-cli\//);
    expect(resolved().coder).toBe("opencode");
    expect((store.file as any).coder.backend).toBe("opencode");
  });

  it("an explicit user pick of Claude Code is kept too", async () => {
    store.file = {
      gateway: { mode: "local" },
      coder: { backend: "claude-code", backendSetBy: "user" },
    };
    await call(cliRoutingHandlers as never, "cliRouting.connect", { provider: "grok-cli" });
    expect(resolved().coder).toBe("claude-code");
  });

  it("migrates the bad stored default when onboarding recorded another CLI", () => {
    store.file = {
      coder: { backend: "claude-code" },
      cliRoutingEnabled: true,
      cliRouting: { providers: ["codex-cli"] },
      onboarding: { brain: { kind: "subscription", provider: "codex-cli" } },
    };
    expect(resolved().coder).toBe("codex");
  });

  it("leaves installs alone when onboarding recorded nothing", () => {
    store.file = {
      coder: { backend: "claude-code" },
      cliRoutingEnabled: true,
      cliRouting: { providers: ["grok-cli", "claude-cli"] },
    };
    expect(resolved().coder).toBe("claude-code");
  });

  it("the onboarding CLI stays the chat brain when its binary isn't detected", async () => {
    await call(cliRoutingHandlers as never, "cliRouting.connect", { provider: "codex-cli" });
    // Codex vanished from PATH; Claude Code is still installed.
    setCliRoutingBinResolver((cmd) => (cmd === "codex" ? undefined : `/usr/local/bin/${cmd}`));
    expect(resolved().chat).toMatch(/^codex-cli\//);
  });

  it("the Voice page's plain brain swap (no brainChoice) doesn't touch routing", async () => {
    store.file = {
      gateway: { mode: "local" },
      cliRoutingEnabled: true,
      cliRouting: { providers: ["grok-cli"] },
    };
    await call(voiceSetupHandlers as never, "voice.setup.brain", {
      provider: "cloud",
      modelId: "openrouter/deepseek/deepseek-chat",
    });
    expect((store.file as any).cliRoutingEnabled).toBe(true);
    expect((store.file as any).onboarding).toBeUndefined();
  });
});
