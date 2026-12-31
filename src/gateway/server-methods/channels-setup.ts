/**
 * channels.setup.* — configure any messaging channel from the control UI
 * (Channels page + Connections / API keys page) without a manual config edit.
 *
 *   channels.setup.list      every channel (running or turned off) + status
 *   channels.setup.describe  one channel: full schema, redacted value, env
 *   channels.setup.test      probe a DRAFT config (unsaved) → plain-English result
 *   channels.setup.save      merge-patch channels.<id> (+ optionally turn the
 *                            plugin on); hot-applies by restarting only that
 *                            channel unless its plugin still has to be loaded
 *   channels.setup.restart   reconnect one channel now (stop + start)
 *
 * Secrets never leave the gateway: drafts may carry the redaction sentinel,
 * which is swapped for the saved value server-side.
 */
import { listChannelPlugins } from "../../channels/plugins/index.js";
import type { ChannelId } from "../../channels/plugins/types.js";
import {
  type InfinibotConfig,
  readConfigFileSnapshot,
  validateConfigObjectWithPlugins,
  writeConfigFile,
} from "../../config/config.js";
import { applyLegacyMigrations } from "../../config/legacy.js";
import { applyMergePatch } from "../../config/merge-patch.js";
import { scheduleGatewaySigusr1Restart } from "../../infra/restart.js";
import { proxyMethodsToMaster } from "../../federation/satellite-context.js";
import { isSaasMode } from "../../open-core/hosted-compat/config.js";
import {
  applyChannelDraft,
  buildChannelSetupEntry,
  type ChannelRuntimeView,
  describeChannelSetup,
  listSetupChannelIds,
  restoreChannelDraft,
  testAccountForDraft,
  testChannelConnection,
  warmChannelSetupCache,
} from "../channels-setup.js";
import {
  listDiscordAccountIds,
  resolveDefaultDiscordAccountId,
  resolveDiscordAccount,
} from "../../discord/accounts.js";
import { discordGuildChannels, discordSetupStatus } from "../discord-setup.js";
import { REDACTED_SENTINEL } from "./config-redact.js";
import { buildGatewayReloadPlan, diffConfigPaths } from "../config-reload.js";
import { ErrorCodes, errorShape } from "../protocol/index.js";
import type { GatewayRequestContext, GatewayRequestHandlers, RespondFn } from "./types.js";

type P = Record<string, unknown>;

function bad(respond: RespondFn, message: string, details?: unknown) {
  respond(
    false,
    undefined,
    errorShape(ErrorCodes.INVALID_REQUEST, message, details ? { details } : undefined),
  );
}

function channelParam(params: unknown): string {
  const raw = (params as P | undefined)?.channel;
  return typeof raw === "string" ? raw.trim().toLowerCase() : "";
}

function runtimeView(context: GatewayRequestContext | undefined): ChannelRuntimeView | null {
  try {
    return (context?.getRuntimeSnapshot?.() as unknown as ChannelRuntimeView) ?? null;
  } catch {
    return null;
  }
}

function knownChannel(id: string): boolean {
  return listSetupChannelIds().includes(id);
}

function isPlainObject(v: unknown): v is P {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

const SETUP_TIMEOUT_MS = 12_000;

export const _rawChannelsSetupHandlers: GatewayRequestHandlers = {
  "channels.setup.list": async ({ respond, context }) => {
    const snapshot = await readConfigFileSnapshot();
    const cfg = (snapshot.valid ? snapshot.config : {}) as InfinibotConfig;
    const runtime = runtimeView(context);
    const ids = listSetupChannelIds();
    const channels = [];
    for (const id of ids) {
      // Never load an off plugin's code inside the RPC (see warmChannelSetupCache).
      channels.push(await buildChannelSetupEntry(id, cfg, runtime, { load: false }));
    }
    const pending = channels.some((c) => c.pending);
    // Cloud member machines (shared CPU, every channel plugin off) skip the
    // warm-up: one plugin load can hold the event loop for seconds there, and
    // the hub only shows the name of an off channel. Opening a channel
    // (channels.setup.describe) still loads that one plugin.
    if (pending && !isSaasMode()) void warmChannelSetupCache(cfg, ids).catch(() => {});
    respond(true, { ts: Date.now(), configValid: snapshot.valid, channels, pending });
  },

  "channels.setup.describe": async ({ params, respond, context }) => {
    const channel = channelParam(params);
    if (!channel) return bad(respond, "channel required");
    if (!knownChannel(channel)) return bad(respond, `unknown channel "${channel}"`);
    const snapshot = await readConfigFileSnapshot();
    const cfg = (snapshot.valid ? snapshot.config : {}) as InfinibotConfig;
    respond(true, await describeChannelSetup(channel, cfg, runtimeView(context)));
  },

  "channels.setup.test": async ({ params, respond }) => {
    const channel = channelParam(params);
    if (!channel) return bad(respond, "channel required");
    if (!knownChannel(channel)) return bad(respond, `unknown channel "${channel}"`);
    const p = (params ?? {}) as P;
    if (p.draft !== undefined && p.draft !== null && !isPlainObject(p.draft)) {
      return bad(respond, "draft must be an object (the channels.<id> value)");
    }
    const snapshot = await readConfigFileSnapshot();
    const cfg = (snapshot.valid ? snapshot.config : {}) as InfinibotConfig;
    const saved = (cfg.channels as P | undefined)?.[channel];
    let draft: P | null = null;
    if (isPlainObject(p.draft)) {
      const restored = restoreChannelDraft(p.draft, saved);
      if (!restored.ok) {
        return bad(respond, `${restored.path} has no saved value yet: enter the real value`);
      }
      draft = restored.value;
    }
    const testCfg = applyChannelDraft(cfg, channel, draft);
    const accountId = testAccountForDraft(
      draft,
      saved,
      typeof p.accountId === "string" ? p.accountId : null,
    );
    const timeoutMs = typeof p.timeoutMs === "number" ? p.timeoutMs : 8000;
    const result = await Promise.race([
      testChannelConnection({ channelId: channel, cfg: testCfg, accountId, timeoutMs }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), SETUP_TIMEOUT_MS).unref?.()),
    ]);
    if (!result) {
      respond(true, {
        ok: false,
        configured: true,
        accountId: accountId ?? "default",
        error: "The test did not finish in time.",
        hint: "Check the network or server URL and try again.",
        status: null,
        elapsedMs: SETUP_TIMEOUT_MS,
        identity: null,
        details: null,
      });
      return;
    }
    respond(true, result);
  },

  "channels.setup.save": async ({ params, respond, context }) => {
    const channel = channelParam(params);
    if (!channel) return bad(respond, "channel required");
    if (!knownChannel(channel)) return bad(respond, `unknown channel "${channel}"`);
    const p = (params ?? {}) as P;
    const patch = p.patch;
    if (patch !== undefined && patch !== null && !isPlainObject(patch)) {
      return bad(respond, "patch must be an object (a merge patch for channels.<id>)");
    }
    const snapshot = await readConfigFileSnapshot();
    if (snapshot.exists && !snapshot.valid) {
      return bad(respond, "The config file has errors; fix it in Settings › Config first.", {
        issues: snapshot.issues,
      });
    }
    const current = (snapshot.config ?? {}) as InfinibotConfig;
    const saved = (current.channels as P | undefined)?.[channel];
    let restoredPatch: P = {};
    if (isPlainObject(patch)) {
      const restored = restoreChannelDraft(patch, saved);
      if (!restored.ok) {
        return bad(respond, `${restored.path} has no saved value yet: enter the real value`);
      }
      restoredPatch = restored.value;
    }
    const top: P = { channels: { [channel]: restoredPatch } };
    // Turning a channel on also turns its plugin on (the code must load).
    const entry = await buildChannelSetupEntry(channel, current, runtimeView(context));
    const enablePlugin = p.enable === true && entry.pluginId && !entry.pluginEnabled;
    if (enablePlugin && entry.pluginId) {
      top.plugins = { entries: { [entry.pluginId]: { enabled: true } } };
      const deny = current.plugins?.deny;
      if (Array.isArray(deny) && deny.includes(entry.pluginId)) {
        (top.plugins as P).deny = deny.filter((id) => id !== entry.pluginId);
      }
    }
    const merged = applyMergePatch(current, top);
    const migrated = applyLegacyMigrations(merged);
    const resolved = migrated.next ?? merged;
    const validated = validateConfigObjectWithPlugins(resolved);
    if (!validated.ok) {
      return bad(respond, "Those settings aren't valid", {
        issues: validated.issues.map((i) => ({ path: i.path, message: i.message })),
      });
    }
    const changedPaths = diffConfigPaths(current, validated.config);
    if (changedPaths.length === 0) {
      respond(true, { ok: true, changed: false, apply: "none", changedPaths: [] });
      return;
    }
    await writeConfigFile(validated.config);
    const plan = buildGatewayReloadPlan(changedPaths);
    const mode = validated.config.gateway?.reload?.mode ?? "hybrid";
    let apply: "channel-restart" | "gateway-restart" | "saved-only" | "none" = "none";
    let restart: unknown = null;
    if (enablePlugin) {
      // The plugin's code isn't loaded yet: one gateway reload loads it.
      apply = "gateway-restart";
      if (mode !== "restart" && mode !== "hybrid") {
        restart = scheduleGatewaySigusr1Restart({
          reason: `channels.setup.save ${channel} (turn on)`,
        });
      }
    } else if (plan.restartGateway) {
      apply = mode === "off" || mode === "hot" ? "saved-only" : "gateway-restart";
    } else if (plan.restartChannels.size > 0) {
      // The config watcher (hybrid / hot) restarts just these channels.
      apply =
        mode === "off" ? "saved-only" : mode === "restart" ? "gateway-restart" : "channel-restart";
    }
    respond(true, {
      ok: true,
      changed: true,
      apply,
      reloadMode: mode,
      changedPaths,
      restartChannels: [...plan.restartChannels],
      restartReasons: plan.restartReasons,
      restart,
      entry: await buildChannelSetupEntry(channel, validated.config, runtimeView(context)),
    });
  },

  "channels.setup.restart": async ({ params, respond, context }) => {
    const channel = channelParam(params);
    if (!channel) return bad(respond, "channel required");
    if (!listChannelPlugins().some((pl) => pl.id === channel)) {
      return bad(respond, `${channel} isn't running in this gateway yet: turn it on first`);
    }
    if (!context?.stopChannel || !context.startChannel) {
      return bad(respond, "channel restart is not available on this gateway");
    }
    const accountId =
      typeof (params as P)?.accountId === "string" ? String((params as P).accountId) : undefined;
    const started = Date.now();
    try {
      await context.stopChannel(channel as ChannelId, accountId);
      await context.startChannel(channel as ChannelId, accountId);
    } catch (err) {
      return bad(respond, `Restarting ${channel} failed: ${String(err)}`);
    }
    respond(true, { ok: true, channel, tookMs: Date.now() - started });
  },
};

/** Typed draft token wins; empty / the redaction sentinel means "use the saved one". */
function discordTokenFor(
  cfg: InfinibotConfig,
  p: P,
): { token: string; accountId: string; source: string } {
  const draft = typeof p.draftToken === "string" ? p.draftToken.trim() : "";
  const accountId = resolveDiscordAccountId(
    cfg,
    typeof p.accountId === "string" ? p.accountId : null,
  );
  if (draft && draft !== REDACTED_SENTINEL) return { token: draft, accountId, source: "draft" };
  const acc = resolveDiscordAccount({ cfg, accountId });
  return { token: acc.token, accountId: acc.accountId, source: acc.tokenSource };
}

/** The account the flow edits: asked-for → the only/default configured account. */
function resolveDiscordAccountId(cfg: InfinibotConfig, asked: string | null): string {
  if (asked?.trim()) return asked.trim();
  return resolveDefaultDiscordAccountId(cfg);
}

function discordAllowlist(cfg: InfinibotConfig, accountId: string): Record<string, string[]> {
  const d = (cfg.channels as P | undefined)?.discord as P | undefined;
  const acc = ((d?.accounts as P | undefined)?.[accountId] as P | undefined) ?? undefined;
  const guilds = ((acc?.guilds ?? d?.guilds) as Record<string, P> | undefined) ?? {};
  const out: Record<string, string[]> = {};
  for (const [gid, g] of Object.entries(guilds)) {
    const ch = (g?.channels as Record<string, P> | undefined) ?? {};
    out[gid] = Object.entries(ch)
      .filter(([, v]) => v?.allow !== false && v?.enabled !== false)
      .map(([cid]) => cid);
  }
  return out;
}

_rawChannelsSetupHandlers["channels.setup.discord.status"] = async ({
  params,
  respond,
  context,
}) => {
  const p = (params ?? {}) as P;
  const snapshot = await readConfigFileSnapshot();
  const cfg = (snapshot.valid ? snapshot.config : {}) as InfinibotConfig;
  const { token, accountId, source } = discordTokenFor(cfg, p);
  const status = await discordSetupStatus({
    token,
    timeoutMs: typeof p.timeoutMs === "number" ? p.timeoutMs : 8000,
  });
  const runtime = runtimeView(context);
  // channelAccounts.discord is an array or an id-keyed record depending on the snapshot.
  const rtAll = Object.values(
    (runtime?.channelAccounts?.discord ?? {}) as Record<string, P | undefined>,
  );
  const rt =
    rtAll.find((a) => a?.accountId === accountId) ?? (rtAll.length === 1 ? rtAll[0] : undefined);
  respond(true, {
    ...status,
    accountId,
    tokenSource: source,
    accounts: listDiscordAccountIds(cfg),
    runtime: rt
      ? {
          running: rt.running === true,
          connected: typeof rt.connected === "boolean" ? rt.connected : null,
          lastError: typeof rt.lastError === "string" ? rt.lastError : null,
          lastStartAt: typeof rt.lastStartAt === "number" ? rt.lastStartAt : null,
          lastInboundAt: typeof rt.lastInboundAt === "number" ? rt.lastInboundAt : null,
        }
      : null,
    allowlist: discordAllowlist(cfg, accountId),
    groupPolicy:
      (
        (((cfg.channels as P | undefined)?.discord as P | undefined)?.accounts as P | undefined)?.[
          accountId
        ] as P | undefined
      )?.groupPolicy ??
      ((cfg.channels as P | undefined)?.discord as P | undefined)?.groupPolicy ??
      null,
  });
};

_rawChannelsSetupHandlers["channels.setup.discord.channels"] = async ({ params, respond }) => {
  const p = (params ?? {}) as P;
  const guildId = typeof p.guildId === "string" ? p.guildId.trim() : "";
  if (!guildId) return bad(respond, "guildId required");
  const snapshot = await readConfigFileSnapshot();
  const cfg = (snapshot.valid ? snapshot.config : {}) as InfinibotConfig;
  const { token } = discordTokenFor(cfg, p);
  respond(true, await discordGuildChannels({ token, guildId }));
};

export const channelsSetupHandlers: GatewayRequestHandlers = proxyMethodsToMaster(
  _rawChannelsSetupHandlers,
  [
    "channels.setup.list",
    "channels.setup.describe",
    "channels.setup.test",
    "channels.setup.save",
    "channels.setup.restart",
    "channels.setup.discord.status",
    "channels.setup.discord.channels",
  ],
);
