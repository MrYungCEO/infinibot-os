/**
 * Plugin updates on a RUNNING gateway, over the real handlers:
 *  - the plugin is swapped in place (no gateway restart), its RPC answers
 *    with the new code through the live dispatch table, settings + data kept;
 *  - a new version that fails to load / whose migration throws / whose
 *    service won't start is rolled back automatically (old files, old config,
 *    old code still answering);
 *  - a plugin that adds a chat channel asks for ONE restart instead (never forced);
 *  - errors carry the next step (unlock on KinglyVault, update InfiniBot, retry).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../infra/restart.js", () => ({
  scheduleGatewaySigusr1Restart: vi.fn(() => ({ scheduled: true, delayMs: 400 })),
}));

import { scheduleGatewaySigusr1Restart } from "../../infra/restart.js";
import { pluginGatewayHandlers } from "../../gateway/server-methods/plugins.js";
import {
  packageErrorDetails,
  pluginPackageHandlers,
  resetPluginPackageSessionsForTests,
} from "../../gateway/server-methods/plugins-packages.js";
import { livePluginGatewayHandlers } from "../../gateway/server-plugins.js";
import { resetPluginHostStateForTests } from "../host-state.js";
import { loadInfiniBotPlugins } from "../loader.js";
import { resolvePluginDataDir } from "../plugin-data.js";
import type { PluginRegistry } from "../registry.js";
import { setActivePluginRegistry, setGatewayPluginRegistry } from "../runtime.js";
import { startPluginServices } from "../services.js";
import { startMockRegistry, type MockPlugin, type MockRegistry } from "./mock-registry.js";
import { fixturePackageZip, type FixtureOptions } from "./package-fixtures.js";
import { PaymentRequiredError } from "./registry-client.js";
import { readUpdateState, resolvePackagePaths } from "./store.js";
import { PackageError } from "./zip-read.js";

const handlers = { ...pluginGatewayHandlers, ...pluginPackageHandlers };
const prevEnv = { ...process.env };
const temps: string[] = [];
let configPath = "";
let server: MockRegistry | null = null;
let registry: PluginRegistry;

function tempDir(prefix: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `ib-pkg-hot-${prefix}-`));
  temps.push(dir);
  return dir;
}

type Reply = { ok: boolean; payload?: any; error?: any };
async function call(method: string, params: Record<string, unknown> = {}): Promise<Reply> {
  let out: Reply = { ok: false };
  await handlers[method]!({
    req: { type: "req", id: "1", method, params } as any,
    params,
    client: null,
    isWebchatConnect: () => false,
    context: {} as any,
    respond: (ok: boolean, payload?: unknown, error?: unknown) => {
      out = { ok, payload, error };
    },
  });
  return out;
}

const readCfg = () => JSON.parse(fs.readFileSync(configPath, "utf-8"));
const writeCfg = (cfg: unknown) => fs.writeFileSync(configPath, JSON.stringify(cfg));

/** A plugin entry whose RPC reports its version; `extra` goes inside register(). */
function entry(version: string, extra = "", top = "") {
  return `${top}
export default {
  id: "demo-plugin",
  register(api) {
    api.registerGatewayMethod("demo-plugin.greet", ({ respond }) =>
      respond(true, { version: ${JSON.stringify(version)}, greeting: api.pluginConfig?.greeting ?? null }));
    api.registerTool({ name: "demo_plugin_greet", description: "d", parameters: { type: "object", properties: {} }, async execute() { return { content: [] }; } });
    api.registerHttpRoute({ path: "/plugins/demo-plugin/ui.js", publicAsset: true, handler: (_q, r) => r.end("") });
    ${extra}
  },
};
`;
}

function zipFor(
  version: string,
  opts: { extra?: string; top?: string; manifest?: Record<string, unknown> } = {},
) {
  const o: FixtureOptions = {
    version,
    files: { "index.js": entry(version, opts.extra, opts.top) },
    ...(opts.manifest ? { manifest: opts.manifest } : {}),
  };
  return fixturePackageZip(o);
}

/** The gateway: one registry, made the dispatch table, services started. */
async function boot() {
  registry = loadInfiniBotPlugins({ config: readCfg(), workspaceDir: tempDir("ws") });
  setActivePluginRegistry(registry);
  setGatewayPluginRegistry(registry);
  await startPluginServices({ registry, config: readCfg() });
  return registry;
}

/** Call a plugin RPC through the LIVE dispatch table, as a WS client would. */
async function rpc(method: string) {
  const table = livePluginGatewayHandlers(registry);
  const handler = table[method];
  if (!handler) return { missing: true } as any;
  let reply: any;
  await handler({ params: {}, respond: (_ok: boolean, p: unknown) => (reply = p) } as any);
  return reply;
}

async function installRunning(version: string, opts: Parameters<typeof zipFor>[1] = {}) {
  await useRegistry([{ releases: [{ zip: await zipFor(version, opts) }] }]);
  const review = await call("plugins.install.inspect", { registry: { id: "demo-plugin" } });
  expect(review.ok, JSON.stringify(review.error)).toBe(true);
  const commit = await call("plugins.install.commit", {
    reviewId: review.payload.reviewId,
    acceptedPermissions: review.payload.permissions.map((p: any) => p.key),
  });
  expect(commit.ok, JSON.stringify(commit.error)).toBe(true);
  const cfg = readCfg();
  cfg.plugins.entries = { "demo-plugin": { enabled: true, config: { greeting: "Yo" } } };
  writeCfg(cfg);
  await boot();
  expect(await rpc("demo-plugin.greet")).toEqual({ version, greeting: "Yo" });
}

async function useRegistry(plugins: MockPlugin[]) {
  if (server) await server.close();
  server = await startMockRegistry(plugins);
  process.env.INFINIBOT_PLUGIN_REGISTRY_URL = server.url;
  resetPluginPackageSessionsForTests();
  return server;
}

async function publish(...zips: Promise<Buffer>[]) {
  await useRegistry([{ releases: await Promise.all(zips).then((z) => z.map((zip) => ({ zip }))) }]);
  // The install remembers the registry it came from; the mock restarted on a new port.
  const cfg = readCfg();
  if (cfg.plugins?.installs?.["demo-plugin"])
    cfg.plugins.installs["demo-plugin"].registryUrl = server!.url;
  writeCfg(cfg);
  const check = await call("plugins.updates.check", { force: true });
  expect(check.ok, JSON.stringify(check.error)).toBe(true);
}

const listed = async (id: string) =>
  (await call("plugins.list")).payload.plugins.find((p: any) => p.id === id);

beforeAll(() => {
  process.env.INFINIBOT_DISABLE_CONFIG_CACHE = "1";
  process.env.INFINIBOT_DISABLE_PLUGIN_MANIFEST_CACHE = "1";
  process.env.INFINIBOT_BUNDLED_PLUGINS_DIR = tempDir("bundled");
});

afterAll(async () => {
  if (server) await server.close();
  process.env = prevEnv;
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});

beforeEach(() => {
  const state = tempDir("state");
  process.env.INFINIBOT_STATE_DIR = state;
  configPath = path.join(state, "infinibot.json");
  process.env.INFINIBOT_CONFIG_PATH = configPath;
  writeCfg({ plugins: { slots: { memory: "none" } } });
  resetPluginHostStateForTests();
  resetPluginPackageSessionsForTests();
  vi.mocked(scheduleGatewaySigusr1Restart).mockClear();
});

describe("plugin update on a running gateway", () => {
  it("swaps the plugin in place: new code answers, settings + data kept, no restart", async () => {
    const startsLog = path.join(tempDir("svc"), "starts.log");
    process.env.DEMO_STARTS_LOG = startsLog;
    await installRunning("1.0.0", {
      extra: `api.registerService({ id: "demo-svc", start: () => { require("node:fs").appendFileSync(process.env.DEMO_STARTS_LOG, "1.0.0\\n"); } });`,
      manifest: {
        contributes: {
          services: ["demo-svc"],
          rpc: [{ method: "demo-plugin.greet", scope: "read" }],
          tools: ["demo_plugin_greet"],
          http: ["/plugins/demo-plugin/ui.js"],
        },
      },
    });
    const dataDir = resolvePluginDataDir("demo-plugin");
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, "user-notes.json"), '{"keep":true}');
    await publish(
      zipFor("1.0.0"),
      zipFor("1.1.0", {
        extra: `api.registerService({ id: "demo-svc", start: () => { require("node:fs").appendFileSync(process.env.DEMO_STARTS_LOG, "1.1.0\\n"); } });`,
        manifest: {
          contributes: {
            services: ["demo-svc"],
            rpc: [{ method: "demo-plugin.greet", scope: "read" }],
            tools: ["demo_plugin_greet"],
            http: ["/plugins/demo-plugin/ui.js"],
          },
        },
      }),
    );
    expect((await listed("demo-plugin")).updateAvailable).toBe("1.1.0");

    const res = await call("plugins.update", { id: "demo-plugin" });
    expect(res.ok, JSON.stringify(res.error)).toBe(true);
    expect(res.payload).toMatchObject({
      status: "updated",
      version: "1.1.0",
      previousVersion: "1.0.0",
      restartRequired: false,
      reloaded: "hot",
    });
    expect(scheduleGatewaySigusr1Restart).not.toHaveBeenCalled();
    // Same registry object (what the WS dispatch + HTTP routes hold) now runs 1.1.0.
    expect(await rpc("demo-plugin.greet")).toEqual({ version: "1.1.0", greeting: "Yo" });
    expect(registry.plugins.filter((p) => p.id === "demo-plugin")).toHaveLength(1);
    expect(registry.httpRoutes.filter((r) => r.pluginId === "demo-plugin")).toHaveLength(1);
    expect(registry.tools.filter((t) => t.pluginId === "demo-plugin")).toHaveLength(1);
    expect(await listed("demo-plugin")).toMatchObject({ version: "1.1.0", status: "loaded" });
    // The service was stopped and started on the new code; the data folder is intact.
    expect(fs.readFileSync(startsLog, "utf8")).toBe("1.0.0\n1.1.0\n");
    expect(fs.readFileSync(path.join(dataDir, "user-notes.json"), "utf8")).toBe('{"keep":true}');
    expect(readCfg().plugins.entries["demo-plugin"]).toEqual({
      enabled: true,
      config: { greeting: "Yo" },
    });
  });

  it("a new version that throws on load is rolled back automatically; the old one keeps answering", async () => {
    await installRunning("1.0.0");
    const before = fs.readFileSync(
      path.join(resolvePackagePaths().extensionsDir, "demo-plugin", "infinibot.plugin.json"),
      "utf8",
    );
    await publish(
      zipFor("1.0.0"),
      zipFor("1.2.0", { top: 'throw new Error("boom: 1.2.0 is broken");' }),
    );

    const res = await call("plugins.update", { id: "demo-plugin" });
    expect(res.ok).toBe(false);
    expect(res.error.message).toMatch(/put the previous version back/);
    expect(res.error.details).toMatchObject({
      code: "load_failed",
      rolledBack: true,
      action: "retry",
    });
    expect(res.error.details.detail).toMatch(/boom: 1.2.0 is broken/);
    // Old code still answers, old files and old config are back.
    expect(await rpc("demo-plugin.greet")).toEqual({ version: "1.0.0", greeting: "Yo" });
    expect(await listed("demo-plugin")).toMatchObject({ version: "1.0.0", status: "loaded" });
    expect(
      fs.readFileSync(
        path.join(resolvePackagePaths().extensionsDir, "demo-plugin", "infinibot.plugin.json"),
        "utf8",
      ),
    ).toBe(before);
    expect(readCfg().plugins.installs["demo-plugin"].version).toBe("1.0.0");
    // The update stays offered (Retry is one click), with why it failed.
    expect(await listed("demo-plugin")).toMatchObject({ updateAvailable: "1.2.0" });
    expect(readUpdateState().plugins["demo-plugin"]?.lastFailure).toMatch(/boom/);
    // The running (restored) version is healthy: the failed candidate's errors don't mark it degraded.
    expect((await call("plugins.health", { id: "demo-plugin" })).payload.health).toMatchObject({
      state: "ok",
    });
    expect(readCfg().plugins.entries["demo-plugin"]).toEqual({
      enabled: true,
      config: { greeting: "Yo" },
    });
    // No half-installed copy is left behind (nothing extracted is left in staging).
    const staging = resolvePackagePaths().stagingDir;
    expect(
      (fs.existsSync(staging) ? fs.readdirSync(staging) : []).filter(
        (n) => !n.startsWith("pruned-"),
      ),
    ).toEqual([]);
  });

  it("after an auto-rollback the one-step rollback copy is still there", async () => {
    await installRunning("1.0.0");
    await publish(zipFor("1.0.0"), zipFor("1.1.0"));
    expect((await call("plugins.update", { id: "demo-plugin" })).payload.reloaded).toBe("hot");
    await publish(zipFor("1.1.0"), zipFor("1.2.0", { top: 'throw new Error("broken");' }));
    expect((await call("plugins.update", { id: "demo-plugin" })).error.details.code).toBe(
      "load_failed",
    );
    // 1.1.0 runs; rolling back to 1.0.0 (kept before the failed attempt) still works.
    const back = await call("plugins.rollback", { id: "demo-plugin" });
    expect(back.ok, JSON.stringify(back.error)).toBe(true);
    expect(back.payload).toMatchObject({ version: "1.0.0", from: "1.1.0", reloaded: "hot" });
    expect(await rpc("demo-plugin.greet")).toEqual({ version: "1.0.0", greeting: "Yo" });
  });

  it("a register() that throws is rolled back too", async () => {
    await installRunning("1.0.0");
    await publish(
      zipFor("1.0.0"),
      zipFor("1.3.0", { extra: 'throw new Error("register failed");' }),
    );
    const res = await call("plugins.update", { id: "demo-plugin" });
    expect(res.ok).toBe(false);
    expect(res.error.details).toMatchObject({ code: "load_failed", rolledBack: true });
    expect(await rpc("demo-plugin.greet")).toEqual({ version: "1.0.0", greeting: "Yo" });
  });

  it("runs the plugin's migrate hook once, from the old version; a failing migration restores data and rolls back", async () => {
    await installRunning("1.0.0");
    const dataDir = resolvePluginDataDir("demo-plugin");
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, "db.json"), '{"schema":1}');
    // 1.1.0 defines migrate(): rewrites the schema, told where it came from.
    await publish(
      zipFor("1.0.0"),
      fixturePackageZip({
        version: "1.1.0",
        files: {
          "index.js": entry("1.1.0").replace(
            "register(api) {",
            `migrate({ fromVersion, toVersion, dataDir }) {
      const fs = require("node:fs"); const p = require("node:path").join(dataDir, "db.json");
      const db = JSON.parse(fs.readFileSync(p, "utf8"));
      fs.writeFileSync(p, JSON.stringify({ ...db, schema: 2, from: fromVersion, to: toVersion }));
    },
    register(api) {`,
          ),
        },
      }),
    );
    const res = await call("plugins.update", { id: "demo-plugin" });
    expect(res.ok, JSON.stringify(res.error)).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(dataDir, "db.json"), "utf8"))).toEqual({
      schema: 2,
      from: "1.0.0",
      to: "1.1.0",
    });

    // 1.2.0's migration throws half-way: data restored, 1.1.0 keeps running.
    await publish(
      zipFor("1.1.0"),
      fixturePackageZip({
        version: "1.2.0",
        files: {
          "index.js": entry("1.2.0").replace(
            "register(api) {",
            `migrate({ dataDir }) {
      require("node:fs").writeFileSync(require("node:path").join(dataDir, "db.json"), "CORRUPT");
      throw new Error("migration exploded");
    },
    register(api) {`,
          ),
        },
      }),
    );
    const bad = await call("plugins.update", { id: "demo-plugin" });
    expect(bad.ok).toBe(false);
    expect(bad.error.details).toMatchObject({ code: "load_failed", rolledBack: true });
    expect(bad.error.details.detail).toMatch(/migration exploded/);
    expect(JSON.parse(fs.readFileSync(path.join(dataDir, "db.json"), "utf8"))).toMatchObject({
      schema: 2,
    });
    expect(await rpc("demo-plugin.greet")).toEqual({ version: "1.1.0", greeting: "Yo" });
  });

  it("a service that won't start on the new version rolls the update back", async () => {
    await installRunning("1.0.0");
    await publish(
      zipFor("1.0.0"),
      zipFor("1.4.0", {
        extra: `api.registerService({ id: "demo-svc", start: () => { throw new Error("port in use"); } });`,
        manifest: {
          contributes: {
            services: ["demo-svc"],
            rpc: [{ method: "demo-plugin.greet", scope: "read" }],
            tools: ["demo_plugin_greet"],
            http: ["/plugins/demo-plugin/ui.js"],
          },
        },
      }),
    );
    const res = await call("plugins.update", { id: "demo-plugin" });
    expect(res.ok).toBe(false);
    expect(res.error.details.detail).toMatch(/demo-svc: Error: port in use/);
    expect(await rpc("demo-plugin.greet")).toEqual({ version: "1.0.0", greeting: "Yo" });
    expect(registry.services.filter((s) => s.pluginId === "demo-plugin")).toHaveLength(0);
  });

  it("a plugin that adds a chat channel asks for ONE restart instead of swapping in place (never forced)", async () => {
    const channel = { channels: ["demo-chan"] };
    await installRunning("1.0.0", { manifest: channel });
    await publish(zipFor("1.0.0", { manifest: channel }), zipFor("1.1.0", { manifest: channel }));
    const res = await call("plugins.update", { id: "demo-plugin" });
    expect(res.ok, JSON.stringify(res.error)).toBe(true);
    expect(res.payload).toMatchObject({ status: "updated", restartRequired: true });
    expect(res.payload.restartReason).toMatch(/chat channel/);
    expect(scheduleGatewaySigusr1Restart).not.toHaveBeenCalled();
    expect(readUpdateState().pendingRestart).toEqual({ "demo-plugin": "1.1.0" });
    // The running copy is untouched until the owner restarts.
    expect(await rpc("demo-plugin.greet")).toEqual({ version: "1.0.0", greeting: "Yo" });
  });

  it("rollback of a running plugin is also in place", async () => {
    await installRunning("1.0.0");
    await publish(zipFor("1.0.0"), zipFor("1.1.0"));
    expect((await call("plugins.update", { id: "demo-plugin" })).payload.reloaded).toBe("hot");
    const back = await call("plugins.rollback", { id: "demo-plugin" });
    expect(back.payload).toMatchObject({
      version: "1.0.0",
      from: "1.1.0",
      reloaded: "hot",
      restartRequired: false,
    });
    expect(await rpc("demo-plugin.greet")).toEqual({ version: "1.0.0", greeting: "Yo" });
  });
});

describe("update errors carry the next step", () => {
  it("entitlement missing / expired → unlock on KinglyVault", () => {
    const d = packageErrorDetails(
      new PaymentRequiredError("infinitrade", "https://cloud.example/buy"),
    );
    expect(d).toMatchObject({
      code: "payment_required",
      action: "unlock",
      pluginId: "infinitrade",
    });
    expect(d.upgradeUrl).toBe("https://kinglyvault.com/infinibot-plugins");
  });

  it("host too old → update InfiniBot, with the version it needs", () => {
    const d = packageErrorDetails(
      new PackageError(
        "Infinitrade 2026.11.6 needs InfiniBot 2026.10.23 or newer (this is 2026.9.1)",
        "host",
      ),
    );
    expect(d).toMatchObject({ code: "host", action: "update-host", minHostVersion: "2026.10.23" });
    expect(typeof d.hostVersion).toBe("string");
  });

  it("offline → retry", () => {
    const d = packageErrorDetails(
      new PackageError(
        "could not reach the plugin registry (https://x): TypeError: fetch failed",
        "network",
      ),
    );
    expect(d).toMatchObject({ code: "network", action: "retry", retryable: true, offline: true });
  });
});
