/**
 * cliRouting.connect { provider, model }: the test turn uses `model`, and on
 * success routing + the model are saved in ONE config write (a hosted tenant's
 * gateway restarts on config writes, so a separate cliRouting.set first would
 * restart it before the test ran).
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const { writeConfigFile, testCliProvider } = vi.hoisted(() => ({
  writeConfigFile: vi.fn(async (_cfg: unknown) => {}),
  testCliProvider: vi.fn(async (_cfg: unknown, _id: string) => ({
    ok: true as const,
    reply: "Ready",
    ms: 900,
  })),
}));
vi.mock("../../config/config.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../config/config.js")>();
  return {
    ...actual,
    loadConfig: () => ({ cliRouting: { models: { "claude-cli": "sonnet" } } }),
    readConfigFileSnapshot: async () => ({ raw: "{}" }),
    validateConfigObjectWithPlugins: () => ({ ok: true }),
    writeConfigFile,
  };
});
vi.mock("../../agents/cli-routing-setup.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../agents/cli-routing-setup.js")>()),
  testCliProvider,
}));

import { cliRoutingHandlers } from "./cli-routing.js";

type Res = { ok: boolean; payload?: any; error?: { code: string; message: string } };
async function call(params: unknown): Promise<Res> {
  let res: Res = { ok: false };
  await cliRoutingHandlers["cliRouting.connect"]!({
    params,
    respond: (ok: boolean, payload?: unknown, error?: { code: string; message: string }) => {
      res = { ok, payload, error };
    },
  } as never);
  return res;
}

afterEach(() => {
  vi.unstubAllEnvs();
  writeConfigFile.mockClear();
  testCliProvider.mockClear();
});

describe("cliRouting.connect with a model", () => {
  it("tests with the model and saves it with routing in a single write", async () => {
    vi.stubEnv("FLEET_TENANT_ID", "t_1");
    const res = await call({ provider: "opencode-cli", model: "ollama-cloud/gpt-oss:120b" });
    expect(res.ok).toBe(true);
    expect(res.payload.ok).toBe(true);
    const testedCfg = testCliProvider.mock.calls[0]![0] as any;
    expect(testedCfg.cliRouting.models["opencode-cli"]).toBe("ollama-cloud/gpt-oss:120b");
    expect(testedCfg.cliRouting.models["claude-cli"]).toBe("sonnet");
    expect(writeConfigFile).toHaveBeenCalledTimes(1);
    const written = writeConfigFile.mock.calls[0]![0] as any;
    expect(written.cliRoutingEnabled).toBe(true);
    expect(written.cliRouting.providers[0]).toBe("opencode-cli");
    expect(written.cliRouting.models["opencode-cli"]).toBe("ollama-cloud/gpt-oss:120b");
  });

  it("a failed test writes nothing", async () => {
    vi.stubEnv("FLEET_TENANT_ID", "t_1");
    testCliProvider.mockResolvedValueOnce({
      ok: false,
      code: "subscription_failed",
      message: "no",
      ms: 1,
    } as never);
    const res = await call({ provider: "opencode-cli", model: "ollama-cloud/gpt-oss:120b" });
    expect(res.payload.ok).toBe(false);
    expect(writeConfigFile).not.toHaveBeenCalled();
  });

  it("rejects a non-string model", async () => {
    vi.stubEnv("FLEET_TENANT_ID", "t_1");
    const res = await call({ provider: "opencode-cli", model: 42 });
    expect(res.ok).toBe(false);
    expect(res.error?.code).toBe("INVALID_REQUEST");
    expect(testCliProvider).not.toHaveBeenCalled();
  });
});
