/**
 * channels.setup.list must answer without loading any off channel plugin.
 * On a Cloud member machine every channel plugin is off, and loading each one
 * in isolation inside the RPC took 21 s (and blocked the event loop long
 * enough to fail a Fly health check). Off plugins are inspected in a
 * background warm-up instead (skipped on Cloud), and opening one channel
 * (describe) still loads that one.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ChannelPlugin } from "../channels/plugins/types.js";
import type { InfinibotConfig } from "../config/config.js";
import type { PluginRecord, PluginRegistry } from "../plugins/registry.js";

const loads: string[] = [];

vi.mock("../plugins/loader.js", () => ({
  loadInfiniBotPlugins: (opts: { isolate?: { pluginId: string } }) => {
    const id = opts.isolate?.pluginId ?? "?";
    loads.push(id);
    const plugin = {
      id,
      meta: {
        id,
        label: `Loaded ${id}`,
        selectionLabel: id,
        docsPath: `/channels/${id}`,
        blurb: "x",
      },
      capabilities: { chatTypes: ["direct"] },
      config: {
        listAccountIds: () => ["default"],
        resolveAccount: () => ({ accountId: "default" }),
        isConfigured: () => false,
      },
      status: { probeAccount: async () => ({ ok: true }) },
    } as unknown as ChannelPlugin;
    return { plugins: [], channels: [{ pluginId: id, plugin, source: "test" }] } as never;
  },
}));
vi.mock("../plugins/hot-reload.js", () => ({ discardIsolatedPluginLoad: () => {} }));

const { setActivePluginRegistry } = await import("../plugins/runtime.js");
const { createTestRegistry } = await import("../test-utils/channel-plugins.js");
const {
  buildChannelSetupEntry,
  channelSetupWarmState,
  resetChannelSetupCache,
  warmChannelSetupCache,
} = await import("./channels-setup.js");
const { _rawChannelsSetupHandlers } = await import("./server-methods/channels-setup.js");

function offRecord(id: string, name: string): PluginRecord {
  return {
    id,
    name,
    description: `${name} channel`,
    source: `/nonexistent/${id}/index.ts`,
    origin: "bundled",
    enabled: false,
    status: "disabled",
    declaredChannels: [id],
    toolNames: [],
    hookNames: [],
    channelIds: [],
    providerIds: [],
    gatewayMethods: [],
    cliCommands: [],
    services: [],
    commands: [],
    httpHandlers: 0,
    hookCount: 0,
    configSchema: true,
  } as PluginRecord;
}

const OFF = ["alpha", "bravo", "charlie", "delta"];

let stateDir: string;
const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  loads.length = 0;
  resetChannelSetupCache();
  const registry: PluginRegistry = createTestRegistry();
  for (const id of OFF) registry.plugins.push(offRecord(id, id.toUpperCase()));
  setActivePluginRegistry(registry);
  stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "chsetup-fast-"));
  fs.writeFileSync(path.join(stateDir, "infinibot.json"), "{}");
  for (const k of [
    "INFINIBOT_STATE_DIR",
    "INFINIBOT_CONFIG_PATH",
    "INFINIBOT_DISABLE_CONFIG_CACHE",
    "SAAS_MODE",
  ]) {
    savedEnv[k] = process.env[k];
  }
  process.env.INFINIBOT_STATE_DIR = stateDir;
  process.env.INFINIBOT_CONFIG_PATH = path.join(stateDir, "infinibot.json");
  process.env.INFINIBOT_DISABLE_CONFIG_CACHE = "1";
  delete process.env.SAAS_MODE;
});

afterEach(async () => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  setActivePluginRegistry(createTestRegistry());
  fs.rmSync(stateDir, { recursive: true, force: true });
});

async function list(): Promise<{
  channels: Array<{ id: string; label: string; pending?: boolean; canTest: boolean }>;
  pending: boolean;
}> {
  let out: unknown;
  await _rawChannelsSetupHandlers["channels.setup.list"]({
    params: {},
    respond: (ok: boolean, payload: unknown) => {
      expect(ok).toBe(true);
      out = payload;
    },
    context: {},
  } as never);
  return out as never;
}

describe("channels.setup.list answers without loading off plugins", () => {
  it("builds an off channel's row from its manifest, marked pending, with no load", async () => {
    const entry = await buildChannelSetupEntry("alpha", {} as InfinibotConfig, null, {
      load: false,
    });
    expect(loads).toEqual([]);
    expect(entry).toMatchObject({
      id: "alpha",
      label: "ALPHA",
      pluginEnabled: false,
      loaded: false,
      pending: true,
    });
    expect(entry.loadError).toBeNull();
  });

  it("the default (describe/save path) still loads the plugin", async () => {
    const entry = await buildChannelSetupEntry("alpha", {} as InfinibotConfig, null);
    expect(loads).toEqual(["alpha"]);
    expect(entry.pending).toBeUndefined();
    expect(entry.canTest).toBe(true);
  });

  it("the RPC responds before any plugin is loaded, then the warm-up fills in the rest", async () => {
    const first = await list();
    // Nothing loaded synchronously inside the RPC.
    expect(loads).toEqual([]);
    expect(first.pending).toBe(true);
    expect(first.channels.map((c) => c.id).sort()).toEqual([...OFF].sort());
    expect(first.channels.every((c) => c.pending === true)).toBe(true);
    expect(channelSetupWarmState().running).toBe(true);

    await vi.waitFor(
      () => expect(channelSetupWarmState()).toEqual({ running: false, cached: OFF.length }),
      {
        timeout: 3000,
      },
    );
    expect([...loads].sort()).toEqual([...OFF].sort());

    const second = await list();
    expect(second.pending).toBe(false);
    expect(second.channels.every((c) => c.pending === undefined && c.canTest)).toBe(true);
    expect(loads.length).toBe(OFF.length); // no reloads
  });

  it("one warm-up at a time: a second request joins the running one", async () => {
    const a = warmChannelSetupCache({} as InfinibotConfig, OFF, { gapMs: 1 });
    const b = warmChannelSetupCache({} as InfinibotConfig, OFF, { gapMs: 1 });
    expect(b).toBe(a);
    await a;
    expect([...loads].sort()).toEqual([...OFF].sort());
  });

  it("yields to the event loop between plugin loads", async () => {
    const order: string[] = [];
    const p = warmChannelSetupCache({} as InfinibotConfig, OFF, { gapMs: 1 });
    const ticker = setInterval(() => order.push(`tick@${loads.length}`), 0);
    await p;
    clearInterval(ticker);
    // Some timer ran while only part of the plugins were loaded.
    expect(order.some((t) => t !== `tick@0` && t !== `tick@${OFF.length}`)).toBe(true);
  });
});
