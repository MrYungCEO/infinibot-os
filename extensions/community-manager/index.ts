/**
 * Community Manager — first-party InfiniBot plugin (manifest v2) that runs any
 * Discord server. Everything community-specific lives here: the engine, the
 * store, the RPCs, the UI (ui/, compiled into the control UI as a lazy chunk),
 * the setup wizard, docs (docs/plugins/COMMUNITY-MANAGER.md), learn.json and
 * the listing assets. No server, channel, role id, brand, link or copy is built
 * in: each community's saved settings (templates are neutral starting points)
 * carry all of it. One install runs any number of communities (servers), each
 * with its own settings + data (src/communities.ts).
 *
 * It reuses core's Discord stack rather than opening its own connection:
 *   - events come from the Discord monitor through the community event bus
 *     (`discordCommunity.onEvent`: joins, guild messages, `cm:` components)
 *   - REST goes through core's Discord helpers (`discordCommunity.rest`)
 *   - approvals go to core's registry (`api.runtime.host.approvals`), so bans,
 *     kicks, long timeouts, mass DMs and @everyone show up in the dashboard,
 *     Telegram and mobile
 *
 * Contributes: the /community page + setup wizard (built into the control UI,
 * plugin-gated), `community-manager.*` RPCs, the `community` agent tool, the
 * `community` roster agent, one engine service and a setup check.
 *
 * Storage: `<stateDir>/plugin-data/community-manager/community.db` (+ one
 * `community-<id>.db` per extra community, listed in communities.json). The bot
 * token lives only in core config (`channels.discord.accounts.<id>.token`).
 *
 * Gating (plan §8): the plugin installs free for everyone; Pro features are
 * flagged off unless a marketplace entitlement for `community-manager` (or a
 * plan that includes it) or a signed grant is present.
 */

import fs from "node:fs";

import type { InfiniBotPluginApi } from "infinibot/plugin-sdk";
import { discordCommunity, pluginEntitlementFor } from "infinibot/plugin-sdk";

import { ApprovalGate, type ApprovalsLike } from "./src/approval-gate.js";
import { CommunityRegistry, communityDbFile, summarize } from "./src/communities.js";
import { DEFAULT_ACCOUNT_ID, DEFAULT_COMMUNITY_ID, PLUGIN_ID, RPC, TEMPLATE_IDS, type TemplateId } from "./src/contract.js";
import { defaultSettings } from "./src/defaults.js";
import { CommunityEngine } from "./src/engine.js";
import { createCommunityHandlers } from "./src/rpc.js";
import { CommunityStore, communityDataDir } from "./src/store.js";
import { templatePatch } from "./src/templates.js";
import { createConfigWriter, type ConfigWriter } from "./src/token-config.js";
import { createCommunityTool } from "./src/tool.js";

type Handlers = ReturnType<typeof createCommunityHandlers>;
type Slot = { id: string; store: CommunityStore; config: ConfigWriter; gate: ApprovalGate; engine: CommunityEngine | null; handlers: Handlers | null };

/** Methods served by the communities registry itself (not by one community's handlers). */
const REGISTRY_METHODS = new Set<string>([RPC.communities, RPC.communityCreate, RPC.communitySelect, RPC.communityRename, RPC.communityDelete]);

export default function register(api: InfiniBotPluginApi) {
  const host = api.runtime.host;
  const log = { info: (m: string) => api.logger.info(m), warn: (m: string) => api.logger.warn(m) };
  const dataDir = () => communityDataDir(api.runtime.state.resolveStateDir());
  let registry: CommunityRegistry | null = null;
  const reg = () => (registry ??= new CommunityRegistry(dataDir()));
  const approvals = (host?.approvals ?? null) as unknown as ApprovalsLike | null;
  const slots = new Map<string, Slot>();
  let running = false;
  let listening = false;

  const resolveId = (raw: unknown): string => {
    const id = typeof raw === "string" ? raw.trim() : "";
    if (id) {
      if (!reg().has(id)) throw new Error(`unknown community "${id}"`);
      return id;
    }
    return reg().active();
  };

  const slot = (id: string): Slot => {
    const existing = slots.get(id);
    if (existing) return existing;
    fs.mkdirSync(dataDir(), { recursive: true });
    const store = new CommunityStore(communityDbFile(dataDir(), id));
    const config = createConfigWriter({
      loadConfig: () => api.runtime.config.loadConfig() as Record<string, any>,
      writeConfigFile: (cfg) => api.runtime.config.writeConfigFile(cfg as never),
      resolveAccount: (cfg, accountId) => discordCommunity.resolveAccount(cfg as never, accountId),
      accountId: () => store.getSettings().accountId,
    });
    const s: Slot = { id, store, config, gate: new ApprovalGate(approvals, id), engine: null, handlers: null };
    slots.set(id, s);
    return s;
  };

  const engineOf = (sl: Slot): CommunityEngine => {
    sl.engine ??= new CommunityEngine({
      store: sl.store,
      rest: discordCommunity.rest,
      gate: sl.gate,
      token: () => sl.config.token(),
      alertOwner: host?.alertOwner ?? null,
      log,
      snowflakeToMs: discordCommunity.snowflakeToMs,
      // With several communities, a DM component (no guild id) is only handled by the community that knows the member.
      isolateDms: () => reg().list().length > 1,
      // 1:1 guide free-text replies run on the install's default model (keys stay in core).
      guideLlm: host?.runLLM
        ? async (system, user) => (await host.runLLM({ systemPrompt: system, userPrompt: user, maxTokens: 400 })).text
        : null,
    });
    return sl.engine;
  };

  const handlersOf = (sl: Slot): Handlers => {
    sl.handlers ??= createCommunityHandlers({
      communityId: sl.id,
      store: () => sl.store,
      engine: () => engineOf(sl),
      rest: discordCommunity.rest,
      config: sl.config,
      normalizeToken: discordCommunity.normalizeToken,
      intentsFromFlags: discordCommunity.intentsFromFlags,
      pro: () => {
        const ent = pluginEntitlementFor(PLUGIN_ID, Date.now(), { wildcard: true });
        return ent.state === "valid" || ent.state === "grace" ? { unlocked: true, source: ent.source } : { unlocked: false, source: null };
      },
      pendingApprovals: () =>
        (host?.approvals?.list({ status: "pending" }) ?? [])
          .filter((r) => sl.gate.owns(r.sourceRef as Record<string, string> | undefined))
          .map((r) => ({ id: r.id, title: r.title, summary: r.summary, createdAt: r.createdAt, sourceRef: r.sourceRef })),
      listening: () => listening,
    });
    return sl.handlers;
  };

  const started = new Set<string>();
  const startEngine = (sl: Slot) => {
    if (!running || started.has(sl.id)) return;
    engineOf(sl).start((fn) => discordCommunity.onEvent(fn));
    started.add(sl.id);
  };

  const summaries = () => {
    const active = reg().active();
    return reg().list().map((c) => summarize(c, slot(c.id).store.getSettings(), c.id === active));
  };

  // ── RPCs: every community-manager.* method resolves its community (params.communityId, else the active one) ──
  const template = createCommunityHandlers({
    store: () => {
      throw new Error("template only");
    },
    engine: () => {
      throw new Error("template only");
    },
  } as never);
  for (const method of Object.keys(template)) {
    if (REGISTRY_METHODS.has(method)) continue;
    api.registerGatewayMethod(method, async (opts) => {
      let sl: Slot;
      try {
        sl = slot(resolveId((opts.params as Record<string, unknown> | undefined)?.communityId));
      } catch (err) {
        opts.respond(false, undefined, { code: "INVALID_REQUEST", message: String(err instanceof Error ? err.message : err) });
        return;
      }
      await handlersOf(sl)[method]!(opts);
    });
  }

  const ok = (respond: (ok: boolean, payload?: unknown, err?: { code: string; message: string }) => void, payload: unknown) => respond(true, payload);
  const bad = (respond: (ok: boolean, payload?: unknown, err?: { code: string; message: string }) => void, err: unknown) =>
    respond(false, undefined, { code: "INVALID_REQUEST", message: String(err instanceof Error ? err.message : err) });

  api.registerGatewayMethod(RPC.communities, ({ respond }) => {
    try {
      ok(respond, { communities: summaries(), active: reg().active() });
    } catch (err) {
      bad(respond, err);
    }
  });

  // New community: a fresh, neutral settings row from the chosen template. It reuses the active
  // community's bot account unless another account id is given (one bot can join many servers).
  api.registerGatewayMethod(RPC.communityCreate, ({ params, respond }) => {
    try {
      const p = (params ?? {}) as Record<string, unknown>;
      const tpl = (TEMPLATE_IDS as string[]).includes(String(p.template)) ? (String(p.template) as TemplateId) : "generic";
      const accountRaw = typeof p.accountId === "string" ? p.accountId.trim().toLowerCase() : "";
      const accountId = /^[a-z0-9_-]{1,40}$/.test(accountRaw) ? accountRaw : slot(reg().active()).store.getSettings().accountId || DEFAULT_ACCOUNT_ID;
      const entry = reg().create(typeof p.name === "string" ? p.name : "");
      const sl = slot(entry.id);
      const base = defaultSettings();
      sl.store.saveSettings({ ...templatePatch(tpl, base), accountId });
      if (p.select !== false) reg().select(entry.id);
      startEngine(sl);
      ok(respond, { community: summarize(entry, sl.store.getSettings(), reg().active() === entry.id), communities: summaries() });
    } catch (err) {
      bad(respond, err);
    }
  });

  api.registerGatewayMethod(RPC.communitySelect, ({ params, respond }) => {
    try {
      reg().select(resolveId((params as Record<string, unknown> | undefined)?.communityId));
      ok(respond, { communities: summaries(), active: reg().active() });
    } catch (err) {
      bad(respond, err);
    }
  });

  api.registerGatewayMethod(RPC.communityRename, ({ params, respond }) => {
    try {
      const p = (params ?? {}) as Record<string, unknown>;
      reg().rename(resolveId(p.communityId), typeof p.name === "string" ? p.name : "");
      ok(respond, { communities: summaries() });
    } catch (err) {
      bad(respond, err);
    }
  });

  // Delete: stops its engine, closes its store and removes its database (the first community can't be deleted).
  api.registerGatewayMethod(RPC.communityDelete, ({ params, respond }) => {
    try {
      const p = (params ?? {}) as Record<string, unknown>;
      const id = resolveId(p.communityId);
      if (id === DEFAULT_COMMUNITY_ID) throw new Error("The first community can't be deleted: reset it instead.");
      if (p.confirm !== true) throw new Error("Pass confirm: true to delete this community and all of its data.");
      reg().remove(id);
      const sl = slots.get(id);
      sl?.engine?.stop();
      sl?.store.close();
      slots.delete(id);
      started.delete(id);
      const file = communityDbFile(dataDir(), id);
      for (const f of [file, `${file}-wal`, `${file}-shm`]) fs.rmSync(f, { force: true });
      ok(respond, { deleted: id, communities: summaries() });
    } catch (err) {
      bad(respond, err);
    }
  });

  api.registerTool(
    () =>
      createCommunityTool(
        (communityId) => engineOf(slot(resolveId(communityId))),
        () => summaries(),
      ),
    { name: "community" },
  );

  api.registerSetupCheck({
    id: "community-manager.connected",
    evaluate: () => {
      const sl = slot(reg().active());
      const s = sl.store.getSettings();
      const acct = sl.config.account();
      if (!acct.tokenConfigured) return { state: "needs-setup", reason: "Connect your Discord bot to start the Community Manager." };
      if (!s.guildId) return { state: "needs-setup", reason: "Pick the Discord server the Community Manager runs." };
      if (s.mode === "setup") return { state: "needs-setup", reason: "Finish the Community Manager setup and go live." };
      return { state: "ready" };
    },
  });

  api.registerService({
    id: "community-manager-engine",
    start: () => {
      running = true;
      for (const c of reg().list()) startEngine(slot(c.id));
      listening = true;
      log.info(`community-manager: engine listening for Discord community events (${reg().list().length} communities)`);
    },
    stop: () => {
      for (const sl of slots.values()) {
        sl.engine?.stop();
        sl.store.close();
      }
      slots.clear();
      started.clear();
      running = false;
      listening = false;
      registry = null;
    },
  });
}
