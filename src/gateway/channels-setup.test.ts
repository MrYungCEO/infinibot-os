import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ChannelPlugin } from "../channels/plugins/types.js";
import type { InfinibotConfig } from "../config/config.js";
import type { PluginRecord, PluginRegistry } from "../plugins/registry.js";
import { setActivePluginRegistry } from "../plugins/runtime.js";
import { createTestRegistry } from "../test-utils/channel-plugins.js";
import {
  applyChannelDraft,
  buildChannelSetupEntry,
  explainProbeFailure,
  listSetSecretPaths,
  listSetupChannelIds,
  resetChannelSetupCache,
  restoreChannelDraft,
  testAccountForDraft,
  testChannelConnection,
} from "./channels-setup.js";
import { resolveDiscordAccount } from "../discord/accounts.js";
import { buildGatewayReloadPlan } from "./config-reload.js";
import { REDACTED_SENTINEL } from "./server-methods/config-redact.js";

type FakeAccount = { accountId: string; token: string };

const probeCalls: string[] = [];

function fakeChannel(id: string, opts: { probe?: boolean } = {}): ChannelPlugin<FakeAccount> {
  return {
    id: id as never,
    meta: {
      id: id as never,
      label: "Fakechat",
      selectionLabel: "Fakechat",
      docsPath: `/channels/${id}`,
      blurb: "test",
    },
    capabilities: { chatTypes: ["direct"] },
    config: {
      listAccountIds: () => ["default"],
      resolveAccount: (cfg) => ({
        accountId: "default",
        token: String(
          (cfg.channels as Record<string, { token?: string }> | undefined)?.[id]?.token ?? "",
        ),
      }),
      isConfigured: (account) => Boolean(account.token),
    },
    status:
      opts.probe === false
        ? {}
        : {
            probeAccount: async ({ account }) => {
              probeCalls.push(account.token);
              if (account.token === "good.token") {
                return {
                  ok: true,
                  elapsedMs: 12,
                  bot: { id: "111", username: "fakebot" },
                  application: {
                    id: "222",
                    intents: {
                      messageContent: "disabled",
                      guildMembers: "disabled",
                      presence: "disabled",
                    },
                  },
                };
              }
              return { ok: false, status: 401, error: "getMe failed (401)", elapsedMs: 9 };
            },
          },
  } as ChannelPlugin<FakeAccount>;
}

function record(id: string, over: Partial<PluginRecord>): PluginRecord {
  return {
    id,
    name: id,
    source: `/nonexistent/${id}/index.ts`,
    origin: "bundled",
    enabled: true,
    status: "loaded",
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
    configSchema: false,
    ...over,
  } as PluginRecord;
}

function installRegistry(): PluginRegistry {
  const plugin = fakeChannel("fakechat");
  const registry = createTestRegistry([{ pluginId: "fakechat", plugin, source: "test" } as never]);
  registry.plugins.push(
    record("fakechat", { channelIds: ["fakechat"], declaredChannels: ["fakechat"] }),
    // Installed but turned off: no code loaded, only the manifest's channel.
    record("offchat", { enabled: false, status: "disabled", declaredChannels: ["offchat"] }),
  );
  setActivePluginRegistry(registry);
  return registry;
}

const cfgWith = (token?: string): InfinibotConfig =>
  ({ channels: token === undefined ? {} : { fakechat: { token } } }) as InfinibotConfig;

describe("channels setup", () => {
  beforeEach(() => {
    probeCalls.length = 0;
    resetChannelSetupCache();
    installRegistry();
  });
  afterEach(() => {
    setActivePluginRegistry(createTestRegistry());
  });

  it("lists running channels and installed-but-off ones", () => {
    const ids = listSetupChannelIds();
    expect(ids).toContain("fakechat");
    expect(ids).toContain("offchat");
  });

  it("reports an invalid token in plain English", async () => {
    const res = await testChannelConnection({ channelId: "fakechat", cfg: cfgWith("bad.token") });
    expect(res.ok).toBe(false);
    expect(res.configured).toBe(true);
    expect(res.status).toBe(401);
    expect(res.error).toMatch(/rejected this token \(401 Unauthorized\)/);
    expect(probeCalls).toEqual(["bad.token"]);
  });

  it("says what is missing when nothing is configured (no probe call)", async () => {
    const res = await testChannelConnection({ channelId: "fakechat", cfg: cfgWith() });
    expect(res.ok).toBe(false);
    expect(res.configured).toBe(false);
    expect(res.error).toMatch(/credentials/i);
    expect(probeCalls).toEqual([]);
  });

  it("returns the bot identity, app id and an intent warning on success", async () => {
    const res = await testChannelConnection({ channelId: "fakechat", cfg: cfgWith("good.token") });
    expect(res.ok).toBe(true);
    expect(res.identity).toEqual({ id: "111", name: "fakebot" });
    expect(res.details?.applicationId).toBe("222");
  });

  it("tests a draft on top of the saved config without writing it", async () => {
    const saved = cfgWith("bad.token");
    const draftCfg = applyChannelDraft(saved, "fakechat", { token: "good.token" });
    const res = await testChannelConnection({ channelId: "fakechat", cfg: draftCfg });
    expect(res.ok).toBe(true);
    expect((saved.channels as Record<string, { token: string }>).fakechat.token).toBe("bad.token");
  });

  it("restores the redaction sentinel from the saved value, and refuses one with no original", () => {
    const ok = restoreChannelDraft({ token: REDACTED_SENTINEL, name: "x" }, { token: "real" });
    expect(ok).toEqual({ ok: true, value: { token: "real", name: "x" } });
    const missing = restoreChannelDraft({ token: REDACTED_SENTINEL }, {});
    expect(missing.ok).toBe(false);
  });

  it("lists which secrets are saved without returning them", () => {
    const paths = listSetSecretPaths({
      token: "abc",
      dm: { policy: "open" },
      accounts: { work: { botToken: "xoxb-1" } },
      empty: "",
    });
    expect(paths.sort()).toEqual(["accounts.work.botToken", "token"]);
  });

  it("builds an entry that never contains secret values", async () => {
    const entry = await buildChannelSetupEntry("fakechat", cfgWith("super-secret-value"), null);
    expect(entry.pluginEnabled).toBe(true);
    expect(entry.loaded).toBe(true);
    expect(entry.canTest).toBe(true);
    expect(entry.secretsSet).toEqual(["token"]);
    expect(entry.status.configured).toBe(true);
    expect(JSON.stringify(entry)).not.toContain("super-secret-value");
  });

  it("marks an off plugin as not enabled and not loaded", async () => {
    const entry = await buildChannelSetupEntry("offchat", {} as InfinibotConfig, null);
    expect(entry.pluginEnabled).toBe(false);
    expect(entry.loaded).toBe(false);
  });

  it("explains timeouts, 403 and network errors", () => {
    expect(explainProbeFailure("discord", { error: "This operation was aborted" }).error).toMatch(
      /did not answer/,
    );
    expect(explainProbeFailure("discord", { status: 403 }).hint).toMatch(/Message Content Intent/);
    expect(
      explainProbeFailure("slack", { error: "getaddrinfo ENOTFOUND slack.com" }).error,
    ).toMatch(/Could not reach/);
  });
});

describe("which account a draft Test probes", () => {
  it("keeps an explicit account (Community Hub)", () => {
    expect(testAccountForDraft({ token: "x" }, {}, "community")).toBe("community");
  });
  it("probes the top-level (default) account when the draft changes top-level fields", () => {
    const saved = { accounts: { ycs: { token: "saved.real" } } };
    expect(testAccountForDraft({ ...saved, token: "typed.fake" }, saved, null)).toBe("default");
  });
  it("keeps the channel's own default when nothing top-level changed", () => {
    const saved = { accounts: { ycs: { token: "saved.real" } } };
    expect(testAccountForDraft({ ...saved }, saved, null)).toBeNull();
    expect(testAccountForDraft(null, saved, undefined)).toBeNull();
  });
  it("Discord with only a named account: the default account now sees the typed token, not the saved bot", () => {
    const saved = { accounts: { ycs: { token: "saved.real" } } };
    const draft = { ...saved, token: "typed.fake" };
    const cfg = applyChannelDraft(
      { channels: { discord: saved } } as InfinibotConfig,
      "discord",
      draft,
    );
    const id = testAccountForDraft(draft, saved, null);
    expect(resolveDiscordAccount({ cfg, accountId: id }).token).toBe("typed.fake");
    // The old behaviour (no account → first named account) tested the saved bot.
    expect(resolveDiscordAccount({ cfg, accountId: "ycs" }).token).toBe("saved.real");
  });
});

describe("channel reload rules", () => {
  beforeEach(() => installRegistry());
  afterEach(() => setActivePluginRegistry(createTestRegistry()));

  it("restarts only the channel whose plugin declared no prefixes", () => {
    const plan = buildGatewayReloadPlan(["channels.fakechat.token"]);
    expect(plan.restartGateway).toBe(false);
    expect([...plan.restartChannels]).toEqual(["fakechat"]);
  });

  it("does nothing for a channel whose plugin is off", () => {
    const plan = buildGatewayReloadPlan(["channels.offchat.token"]);
    expect(plan.restartGateway).toBe(false);
    expect(plan.restartChannels.size).toBe(0);
    expect(plan.noopPaths).toEqual(["channels.offchat.token"]);
  });

  it("still reloads the gateway to turn a plugin on", () => {
    const plan = buildGatewayReloadPlan(["plugins.entries.offchat.enabled"]);
    expect(plan.restartGateway).toBe(true);
  });
});
