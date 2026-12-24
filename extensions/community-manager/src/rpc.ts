/**
 * Gateway RPCs (`community-manager.*`). Every response is token-free: token
 * state is `{ configured, source }` and Discord errors pass through
 * `redactToken`.
 */

import type { GatewayRequestHandlerOptions } from "infinibot/plugin-sdk";

import {
  AGENT_ID,
  CHANNEL_PURPOSES,
  LEAD_STAGES,
  LIVE_MODULE_LABELS,
  LIVE_MODULES,
  NO_OFFER,
  RPC,
  TEMPLATE_IDS,
  type AnalyticsSummary,
  type ChannelPurpose,
  type HealthCheck,
  type IntakeQuestion,
  type Kpis,
  type LeadStage,
  type LeadTier,
  type LiveModule,
  type ModPreset,
  type Customization,
  type TemplateId,
  type RolePurpose,
  type RoutedOffer,
  type Settings,
  type StatusResponse,
  type TeamMember,
  type TicketState,
  type GuideTrigger,
  GUIDE_TRIGGER_LABELS,
  FEATURE_META,
  FEATURES,
  ROLE_PURPOSES,
  type Feature,
  type FeatureState,
  type UndoableAction,
} from "./contract.js";
import { PRESETS } from "./defaults.js";
import { runFeatureTest } from "./feature-tests.js";
import {
  channelCreateSpec,
  featuresOf,
  roleCreateSpec,
  goLiveBlockers,
  invitePermissions,
  P,
  suggestMapping,
  WIZARD_STEP_COUNT,
} from "./features.js";
import { checkSetup } from "./setup-checks.js";
import { guideChannelId, guideOf, guideSummaryChannelId, normalizeGuideSettings, staffRoleIds } from "./guide.js";
import type { CommunityEngine, DiscordPort } from "./engine.js";
import { validateQuestions } from "./scoring.js";
import { customizationOf, normalizeCustomization } from "./customize.js";
import { defaultRoute, offersOf, roleKeyOf, routingMatrix } from "./routing.js";
import { templatePatch, templateSummaries } from "./templates.js";
import {
  discoverGuild,
  listGuilds,
  mappingIssues,
  inviteUrl,
  redactToken,
  runTestRun,
  validateToken,
} from "./setup.js";
import { dayKey, type CommunityStore } from "./store.js";
import type { ConfigWriter } from "./token-config.js";

type Respond = GatewayRequestHandlerOptions["respond"];
type Handler = (opts: GatewayRequestHandlerOptions) => Promise<void> | void;

export type RpcDeps = {
  store: () => CommunityStore;
  engine: () => CommunityEngine;
  rest: DiscordPort;
  config: ConfigWriter;
  normalizeToken: (t: string) => string | undefined;
  intentsFromFlags: (flags: number) => { guildMembers: string; messageContent: string; presence: string };
  pro: () => { unlocked: boolean; source: string | null };
  pendingApprovals: () => Array<{ id: string; title: string; summary: string; createdAt: number; sourceRef?: Record<string, string> }>;
  listening: () => boolean;
  /** The community these handlers serve (see communities.ts). */
  communityId?: string;
};

function fail(respond: Respond, err: unknown, token?: string | null): void {
  const message = redactToken(err instanceof Error ? err.message : String(err), token ?? null);
  respond(false, undefined, { code: "INVALID_REQUEST", message });
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** Owner-supplied offer links: http(s) URLs only, ≤ 300 chars; anything else is dropped. */
function cleanOfferLinks(raw: unknown, prev: Settings["offerLinks"], s: Settings): Settings["offerLinks"] {
  if (!raw || typeof raw !== "object") return prev ?? {};
  const out: Settings["offerLinks"] = {};
  for (const o of offersOf(s).map((x) => x.id)) {
    const v = str((raw as Record<string, unknown>)[o]);
    if (v && v.length <= 300 && /^https?:\/\/\S+$/.test(v)) out[o] = v;
  }
  return out;
}

function kpis(store: CommunityStore, s: Settings, pendingApprovals: number): Kpis {
  const today = dayKey(Date.now());
  const g = s.guildId ?? "";
  const day = store.metricsSince(g || null, today)[0];
  const members = store.count("SELECT COUNT(*) n FROM cm_members WHERE guild_id = ?", g);
  const verified = store.count("SELECT COUNT(*) n FROM cm_members WHERE guild_id = ? AND verified_at IS NOT NULL", g);
  // "% of members with an assigned offer": everyone who finished intake must have a routed lead.
  const intakeDone = store.count("SELECT COUNT(*) n FROM cm_members WHERE guild_id = ? AND intake_done_at IS NOT NULL", g);
  const withOffer = store.count(
    `SELECT COUNT(DISTINCT m.discord_id) n FROM cm_members m JOIN cm_leads l ON l.guild_id = m.guild_id AND l.member_id = m.discord_id
     WHERE m.guild_id = ? AND m.intake_done_at IS NOT NULL AND l.offer != ?`,
    g,
    NO_OFFER,
  );
  return {
    joinsToday: day?.joins ?? 0,
    verifiedPct: members ? Math.round((verified / members) * 100) : null,
    messagesToday: day?.messages ?? 0,
    activeToday: day?.active ?? 0,
    hotLeadsOpen: store.count("SELECT COUNT(*) n FROM cm_leads WHERE tier = 'hot' AND stage NOT IN ('converted','lost')"),
    leadsOpen: store.count("SELECT COUNT(*) n FROM cm_leads WHERE stage NOT IN ('converted','lost')"),
    offerAssignedPct: intakeDone ? Math.round((withOffer / intakeDone) * 100) : null,
    ticketsOpen: store.count("SELECT COUNT(*) n FROM cm_tickets WHERE state NOT IN ('resolved','closed')"),
    modActions24h: store.count("SELECT COUNT(*) n FROM cm_mod_actions WHERE ts > ?", Date.now() - 86_400_000),
    pendingApprovals,
  };
}

export function createCommunityHandlers(deps: RpcDeps): Record<string, Handler> {
  const token = () => deps.config.token();

  const status = (): StatusResponse => {
    const store = deps.store();
    const s = store.getSettings();
    const acct = deps.config.account();
    const pending = deps.pendingApprovals().length;
    const health: HealthCheck[] = [
      { id: "token", label: "Bot token", state: acct.tokenConfigured ? "ok" : "fail", detail: acct.tokenConfigured ? `Saved (${acct.tokenSource})` : "Not connected" },
      { id: "intent", label: "Server Members intent (config)", state: acct.guildMembersIntent ? "ok" : "warn", detail: acct.guildMembersIntent ? "On for this account" : "Off — joins won't be seen" },
      { id: "discord-plugin", label: "Discord channel", state: acct.discordPluginEnabled ? "ok" : "warn", detail: acct.discordPluginEnabled ? "Enabled" : "Discord channel plugin is off (enable + restart to receive events)" },
      { id: "guild", label: "Server", state: s.guildId ? "ok" : "fail", detail: s.guildName ?? "No server picked" },
      {
        id: "guide",
        label: "1:1 guide threads",
        state: guideOf(s).mode === "off" ? "ok" : guideChannelId(s) ? "ok" : "warn",
        detail:
          guideOf(s).mode === "off"
            ? "Off"
            : `${guideOf(s).mode === "test" ? "Staff test mode" : "On"}${guideChannelId(s) ? "" : " — map a Guide / Help channel"}`,
      },
      {
        id: "mode",
        label: "Mode",
        state: s.paused ? "warn" : s.mode === "live" ? "ok" : "warn",
        detail: s.paused
          ? "Paused"
          : s.mode === "shadow" && s.liveModules?.length
            ? `shadow · live: ${s.liveModules.map((m) => LIVE_MODULE_LABELS[m]).join(", ")}`
            : s.mode === "shadow"
              ? "shadow (test mode: logs only)"
              : s.mode,
      },
    ];
    return {
      pluginId: "community-manager",
      communityId: deps.communityId ?? "default",
      accountId: s.accountId,
      mode: s.mode,
      paused: s.paused,
      liveModules: s.mode === "shadow" ? (s.liveModules ?? []) : [],
      setupStep: s.setupStep,
      guild: s.guildId ? { id: s.guildId, name: s.guildName, memberCount: s.memberCount } : null,
      connection: {
        tokenConfigured: acct.tokenConfigured,
        tokenSource: acct.tokenSource,
        accountEnabled: acct.enabled,
        guildMembersIntent: acct.guildMembersIntent,
        discordPluginEnabled: acct.discordPluginEnabled,
        lastEventAt: deps.engine().lastEventAt,
        listening: deps.listening(),
      },
      pro: deps.pro(),
      features: featuresOf(s),
      kpis: kpis(store, s, pending),
      health,
    };
  };

  const invitePerms = () => invitePermissions(featuresOf(deps.store().getSettings()));
  const rest = deps.rest as DiscordPort & Partial<Record<"createChannel" | "createRole" | "unbanMember" | "removeTimeout", (...a: any[]) => Promise<any>>>;
  const needDiscord = () => {
    const t = token();
    const s = deps.store().getSettings();
    if (!t) throw new Error("Connect the bot token first (step 2).");
    if (!s.guildId) throw new Error("Pick your server first (step 3).");
    return { t, s, o: { botToken: t, guildId: s.guildId } };
  };

  const advance = (store: CommunityStore, step: number, patch: Partial<Settings> = {}) => {
    const s = store.getSettings();
    return store.saveSettings({ ...patch, setupStep: Math.min(WIZARD_STEP_COUNT, Math.max(s.setupStep, step)) });
  };

  const handlers: Record<string, Handler> = {
    [RPC.status]: ({ respond }) => {
      try {
        respond(true, status());
      } catch (err) {
        fail(respond, err);
      }
    },

    [RPC.setupState]: ({ respond }) => {
      try {
        const store = deps.store();
        respond(true, { settings: store.getSettings(), team: store.listTeam(), status: status() });
      } catch (err) {
        fail(respond, err);
      }
    },

    // Step 1: check a pasted token (or the saved one) without saving it.
    [RPC.validateToken]: async ({ params, respond }) => {
      const pasted = str(params?.token);
      const t = pasted || token() || "";
      try {
        const result = await validateToken(t, { rest: deps.rest, normalize: deps.normalizeToken, intentsFromFlags: deps.intentsFromFlags, invitePermissions: invitePerms() });
        respond(true, { ...result, source: pasted ? "pasted" : t ? "saved" : "none" });
      } catch (err) {
        fail(respond, err, t);
      }
    },

    // Step 1: validate, then save to channels.discord.accounts.<id>.token (+ guildMembers intent).
    [RPC.saveToken]: async ({ params, respond }) => {
      const pasted = str(params?.token);
      try {
        const result = await validateToken(pasted, { rest: deps.rest, normalize: deps.normalizeToken, intentsFromFlags: deps.intentsFromFlags, invitePermissions: invitePerms() });
        if (!result.bot) {
          respond(true, { ...result, saved: false });
          return;
        }
        // channels.discord.* hot-reloads only while the Discord channel plugin
        // is loaded; otherwise the config write restarts the whole gateway
        // (which kills running coder runs). Refuse unless asked explicitly.
        if (!deps.config.account().discordPluginEnabled && params?.allowRestart !== true) {
          respond(true, {
            ...result,
            saved: false,
            needsRestart: true,
            error:
              "The Discord channel plugin is off, so saving the token now would restart the gateway. Turn on Discord in Plugins (one planned restart), then save again — or save and restart now.",
          });
          return;
        }
        const store = deps.store();
        // With allowRestart the Discord connection is switched on in the same write.
        const restarting = !deps.config.account().discordPluginEnabled;
        await deps.config.saveToken(store.getSettings().accountId, deps.normalizeToken(pasted) ?? "", result.bot.username, { enableDiscord: restarting });
        advance(store, 3);
        respond(true, { ...result, saved: true, restarting });
      } catch (err) {
        fail(respond, err, pasted);
      }
    },

    // Steps 2–3: guilds the bot is in (polled while waiting for the invite).
    [RPC.guilds]: async ({ respond }) => {
      const t = token();
      if (!t) return fail(respond, new Error("Connect the bot token first (step 1)."));
      try {
        respond(true, { guilds: await listGuilds(t, deps.rest) });
      } catch (err) {
        fail(respond, err, t);
      }
    },

    // Step 3: pick the server; binds it to the community agent.
    [RPC.selectGuild]: async ({ params, respond }) => {
      const t = token();
      const guildId = str(params?.guildId);
      if (!t) return fail(respond, new Error("Connect the bot token first (step 1)."));
      if (!/^\d{3,25}$/.test(guildId)) return fail(respond, new Error("guildId required"));
      // (step numbers below refer to the 8-step wizard: 4 = choose features)
      try {
        const guilds = await listGuilds(t, deps.rest);
        const g = guilds.find((x) => x.id === guildId);
        if (!g) return fail(respond, new Error("The bot isn't in that server yet — use the invite link first."));
        const store = deps.store();
        const s = advance(store, 4, { guildId: g.id, guildName: g.name, memberCount: g.memberCount });
        await deps.config.bindGuild(s.accountId, g.id, AGENT_ID);
        respond(true, { guild: g, settings: s });
      } catch (err) {
        fail(respond, err, t);
      }
    },

    // Step 4: channels + roles of the picked server.
    [RPC.discovery]: async ({ respond }) => {
      const t = token();
      const s = deps.store().getSettings();
      if (!t || !s.guildId) return fail(respond, new Error("Pick a server first (step 3)."));
      try {
        const me = await deps.rest.getCurrentUser(t);
        respond(true, await discoverGuild(t, s.guildId, me.id, deps.rest));
      } catch (err) {
        fail(respond, err, t);
      }
    },

    [RPC.saveMapping]: ({ params, respond }) => {
      try {
        const store = deps.store();
        const s = store.getSettings();
        const channelMap = cleanMap<ChannelPurpose>(params?.channelMap);
        const roleMap = cleanMap<RolePurpose>(params?.roleMap);
        const trading = Array.isArray(params?.tradingChannelIds)
          ? (params.tradingChannelIds as unknown[]).map(str).filter((x) => /^\d{3,25}$/.test(x))
          : s.compliance.tradingChannelIds;
        const issues = mappingIssues({ channelMap, roleMap, features: s.features, compliance: { ...s.compliance, tradingChannelIds: trading } });
        const next = store.saveSettings({
          channelMap,
          roleMap,
          compliance: { ...s.compliance, tradingChannelIds: trading },
          ...(issues.length ? {} : { setupStep: Math.max(s.setupStep, 6) }),
        });
        respond(true, { settings: next, issues });
      } catch (err) {
        fail(respond, err);
      }
    },

    [RPC.saveQuestions]: ({ params, respond }) => {
      try {
        const store = deps.store();
        const s = store.getSettings();
        const questions = (Array.isArray(params?.questions) ? params.questions : s.questions) as IntakeQuestion[];
        const welcomeDm = str(params?.welcomeDm) || s.welcomeDm;
        const offerLinks = cleanOfferLinks(params?.offerLinks, s.offerLinks, s);
        const issues = validateQuestions(questions).map((i) => i.message);
        if (issues.length) {
          respond(true, { settings: s, issues });
          return;
        }
        // Greeting copy (line ① + link buttons): https links only, max 5, labels ≤ 80 chars.
        const greeting: Partial<Settings> = {};
        if (typeof params?.greetingIntro === "string") greeting.greetingIntro = str(params.greetingIntro).slice(0, 200);
        if (Array.isArray(params?.greetingLinks)) {
          greeting.greetingLinks = (params.greetingLinks as Array<Record<string, unknown>>)
            .map((l) => ({ label: str(l?.label).slice(0, 80), url: str(l?.url) }))
            .filter((l) => l.label && l.url.length <= 300 && /^https:\/\/\S+$/.test(l.url))
            .slice(0, 5);
        }
        const next = store.saveSettings({ questions, welcomeDm, offerLinks, ...greeting, setupStep: Math.max(s.setupStep, 6) });
        respond(true, { settings: next, issues: [] });
      } catch (err) {
        fail(respond, err);
      }
    },

    [RPC.savePreset]: ({ params, respond }) => {
      try {
        const store = deps.store();
        const s = store.getSettings();
        const preset = (str(params?.preset) || s.moderation.preset) as ModPreset;
        if (!PRESETS[preset]) return fail(respond, new Error("preset must be relaxed, standard or strict"));
        const list = (v: unknown, fallback: string[]) =>
          Array.isArray(v) ? (v as unknown[]).map(str).filter(Boolean).slice(0, 200) : fallback;
        const c = (params?.compliance ?? {}) as Record<string, unknown>;
        const next = store.saveSettings({
          moderation: {
            ...PRESETS[preset],
            extraBannedClaims: list(params?.extraBannedClaims, s.moderation.extraBannedClaims),
            extraScamDomains: list(params?.extraScamDomains, s.moderation.extraScamDomains),
          },
          compliance: {
            ...s.compliance,
            disclaimer: str(c.disclaimer) || s.compliance.disclaimer,
            repostEvery: Number.isFinite(c.repostEvery) ? Math.max(5, Math.min(500, Number(c.repostEvery))) : s.compliance.repostEvery,
            blockedRegions: list(c.blockedRegions, s.compliance.blockedRegions),
          },
          setupStep: Math.max(s.setupStep, 7),
        });
        respond(true, { settings: next });
      } catch (err) {
        fail(respond, err);
      }
    },

    [RPC.saveTeam]: ({ params, respond }) => {
      try {
        const store = deps.store();
        const offers: string[] = offersOf(store.getSettings()).map((o) => o.id);
        const team: TeamMember[] = (Array.isArray(params?.team) ? (params.team as Array<Record<string, unknown>>) : [])
          .map((t) => ({
            discordId: str(t.discordId),
            name: str(t.name) || str(t.discordId),
            role: (["onboarder", "moderator", "manager"].includes(str(t.role)) ? str(t.role) : "onboarder") as TeamMember["role"],
            offers: Array.isArray(t.offers) ? (t.offers as unknown[]).map(str).filter((o): o is RoutedOffer => offers.includes(o)) : [],
            active: t.active !== false,
          }))
          .filter((t) => /^\d{3,25}$/.test(t.discordId));
        store.saveTeam(team);
        advance(store, 7);
        respond(true, { team: store.listTeam() });
      } catch (err) {
        fail(respond, err);
      }
    },

    // Step 9: sandboxed walk-through (never touches Discord).
    [RPC.testRun]: async ({ respond }) => {
      try {
        const store = deps.store();
        const result = await runTestRun(store.getSettings(), store.listTeam());
        const s = store.getSettings();
        store.saveSettings({ testRun: result, ...(result.ok ? { setupStep: Math.max(s.setupStep, WIZARD_STEP_COUNT) } : {}) });
        store.addActivity("system", `test run ${result.ok ? "passed" : "failed"} (${result.steps.filter((x) => x.ok).length}/${result.steps.length})`, true);
        respond(true, result);
      } catch (err) {
        fail(respond, err);
      }
    },

    // Step 9 "simulate join": feed a synthetic member through the real
    // engine. Shadow mode only, so it can never touch Discord; everything it
    // logs is tagged [simulated].
    [RPC.simulate]: async ({ params, respond }) => {
      try {
        const store = deps.store();
        const s = store.getSettings();
        if (s.mode !== "shadow" || s.paused) {
          return fail(respond, new Error("Simulation runs only in Shadow mode (nothing is sent to Discord)."));
        }
        const id = /^\d{3,25}$/.test(str(params?.userId)) ? str(params?.userId) : String(9_000_000_000_000_000 + Math.floor(Math.random() * 1e9));
        const user = { id, username: str(params?.username) || `sim-${id.slice(-4)}`, avatar: "sim" };
        const base = { accountId: s.accountId, guildId: s.guildId ?? "" };
        const engine = deps.engine();
        const kind = str(params?.kind) || "join";
        store.addActivity("system", `[simulated] ${kind} for @${user.username}`, true);
        if (kind === "join" || kind === "member") {
          await engine.handleEvent({ kind: "member_add", ...base, user, joinedAt: new Date().toISOString() });
        }
        if (kind === "member") {
          await engine.handleEvent({ kind: "component", ...base, channelId: s.channelMap["start-here"] ?? null, user, customId: "cm:a=verify", values: [] });
          const answers = (params?.answers ?? {}) as Record<string, string>;
          for (const q of s.questions) {
            const v = answers[q.id] ?? q.options[0]?.value ?? "";
            await engine.handleEvent({ kind: "component", ...base, channelId: s.channelMap["start-here"] ?? null, user, customId: `cmsel:q=${q.id}`, values: [v] });
          }
        }
        if (kind === "message") {
          await engine.handleEvent({ kind: "message", ...base, channelId: str(params?.channelId) || "0", messageId: `sim-${Date.now()}`, author: user, content: str(params?.content) });
        }
        if (kind === "help") {
          await engine.handleEvent({ kind: "component", ...base, channelId: s.channelMap["start-here"] ?? null, user, customId: "cm:a=help", values: [] });
        }
        respond(true, { ok: true, userId: id });
      } catch (err) {
        fail(respond, err);
      }
    },

    // Step 10: shadow (log only) or live. Live needs a passing test run.
    [RPC.goLive]: async ({ params, respond }) => {
      try {
        const store = deps.store();
        const s = store.getSettings();
        const mode = str(params?.mode) === "live" ? "live" : "shadow";
        // Shadow (= test mode: nothing acts until a feature goes live) only needs the basics.
        // "Live" (every feature at once, the older flow) also needs the sandbox dry run.
        const blockers = [
          ...(s.guildId ? [] : ["Pick a server (step 3)."]),
          ...(deps.config.account().tokenConfigured ? [] : ["Connect the bot token (step 2)."]),
          ...mappingIssues(s),
          ...(mode === "live" && !s.testRun?.ok ? ["Run the dry run until it passes."] : []),
        ];
        if (blockers.length) {
          respond(true, { ok: false, blockers });
          return;
        }
        // Explicit features so the user's on / off choices survive: "shadow" (Start test mode)
        // keeps every live switch as it is; "live" takes every feature that is on live at once.
        const cur = featuresOf(s);
        const features = Object.fromEntries(FEATURES.map((f) => [f, mode === "live" ? { ...cur[f], live: cur[f].on } : cur[f]])) as Record<Feature, FeatureState>;
        const next = store.saveSettings({ mode, features, paused: false, liveSince: s.liveSince ?? Date.now(), setupStep: WIZARD_STEP_COUNT });
        store.addActivity("system", `went ${mode === "live" ? "LIVE" : "into SHADOW mode"}`);
        let panel = false;
        if (mode === "live" && params?.postPanel === true) panel = await deps.engine().postVerifyPanel(next);
        respond(true, { ok: true, settings: next, verifyPanelPosted: panel });
      } catch (err) {
        fail(respond, err);
      }
    },

    // Kill switch.
    [RPC.pause]: ({ params, respond }) => {
      try {
        const store = deps.store();
        const paused = params?.paused !== false;
        const next = store.saveSettings({ paused });
        store.addActivity("system", paused ? "PAUSED — autonomous actions stopped" : "resumed");
        respond(true, { paused: next.paused, mode: next.mode });
      } catch (err) {
        fail(respond, err);
      }
    },

    // Per-module live list: in Shadow, only these modules act (e.g. ["greeting"]).
    // Hot: the engine reads settings on every event, so no restart is needed.
    [RPC.liveModules]: ({ params, respond }) => {
      try {
        const store = deps.store();
        const s = store.getSettings();
        if (!Array.isArray(params?.modules)) return fail(respond, new Error(`modules must be an array of: ${LIVE_MODULES.join(", ")}`));
        const raw = (params.modules as unknown[]).map(str);
        const unknown = raw.filter((m) => !LIVE_MODULES.includes(m as LiveModule));
        if (unknown.length) return fail(respond, new Error(`unknown module(s): ${unknown.join(", ")} (allowed: ${LIVE_MODULES.join(", ")})`));
        const modules = LIVE_MODULES.filter((m) => raw.includes(m));
        if (modules.length && s.mode === "setup") return fail(respond, new Error("Finish setup first: live modules run only in Shadow mode."));
        // Optional `channels`: purposes merged into the existing map (e.g. the greeting's
        // introductions / faq / lives), so callers don't have to resend the whole mapping.
        const known = new Set<string>(CHANNEL_PURPOSES.map((p) => p.id));
        const channels = Object.fromEntries(Object.entries(cleanMap<ChannelPurpose>(params?.channels)).filter(([k]) => known.has(k)));
        // Listed modules go live (and on); the others stay as chosen, in test mode.
        const cur = featuresOf(s);
        const features = Object.fromEntries(
          FEATURES.map((f) => [f, modules.includes(f) ? { ...cur[f], on: true, live: true } : { ...cur[f], live: false }]),
        ) as Record<Feature, FeatureState>;
        const next = store.saveSettings({
          features,
          ...(Object.keys(channels).length ? { channelMap: { ...s.channelMap, ...channels } } : {}),
        });
        store.addActivity(
          "system",
          modules.length ? `LIVE modules in Shadow: ${modules.map((m) => LIVE_MODULE_LABELS[m]).join(", ")}` : "no LIVE modules: Shadow logs everything",
        );
        respond(true, { mode: next.mode, paused: next.paused, liveModules: next.liveModules ?? [], channelMap: next.channelMap });
      } catch (err) {
        fail(respond, err);
      }
    },

    [RPC.activity]: ({ params, respond }) => {
      const afterId = Number(params?.afterId) || 0;
      const limit = Math.max(1, Math.min(300, Number(params?.limit) || 100));
      respond(true, { items: deps.store().listActivity({ afterId, limit }) });
    },

    [RPC.leads]: ({ params, respond }) => {
      const s = deps.store().getSettings();
      respond(true, { leads: deps.store().listLeads({ guildId: s.guildId, open: params?.open === true, limit: 300 }) });
    },

    [RPC.leadUpdate]: ({ params, respond }) => {
      const id = str(params?.id);
      const stage = str(params?.stage) as LeadStage;
      const patch: Record<string, unknown> = {};
      if (stage) {
        if (!LEAD_STAGES.includes(stage)) return fail(respond, new Error("unknown stage"));
        patch.stage = stage;
      }
      if (typeof params?.assigneeId === "string") {
        const member = deps.store().listTeam().find((t) => t.discordId === params.assigneeId);
        patch.assigneeId = member?.discordId ?? null;
        patch.assigneeName = member?.name ?? null;
      }
      const lead = deps.store().updateLead(id, patch, "dashboard");
      if (!lead) return fail(respond, new Error("lead not found"));
      deps.store().addActivity("lead", `lead @${lead.username} → ${lead.stage}${lead.assigneeName ? ` (${lead.assigneeName})` : ""}`);
      respond(true, { lead });
    },

    [RPC.modQueue]: ({ respond }) => {
      const store = deps.store();
      const approvals = deps.pendingApprovals();
      respond(true, {
        pending: store.listModActions({ status: "pending_approval" }),
        approvals,
        recent: store.listModActions({ limit: 50 }),
      });
    },

    [RPC.tickets]: ({ respond }) => {
      respond(true, { tickets: deps.store().listTickets({ limit: 200 }) });
    },

    [RPC.ticketUpdate]: ({ params, respond }) => {
      const state = str(params?.state) as TicketState;
      if (!["open", "waiting_member", "waiting_staff", "resolved", "closed"].includes(state)) return fail(respond, new Error("unknown state"));
      const t = deps.store().updateTicket(str(params?.id), state);
      if (!t) return fail(respond, new Error("ticket not found"));
      respond(true, { ticket: t });
    },

    [RPC.campaigns]: ({ respond }) => {
      respond(true, { campaigns: deps.store().listCampaigns() });
    },

    [RPC.campaignCreate]: ({ params, respond }) => {
      try {
        const title = str(params?.title);
        const content = str(params?.content);
        const at = Number(params?.scheduleAt);
        if (!title || !content) return fail(respond, new Error("title and content required"));
        if (!Number.isFinite(at)) return fail(respond, new Error("scheduleAt (ms) required"));
        const c = deps.store().createCampaign({
          title: title.slice(0, 120),
          content: content.slice(0, 1900),
          channelId: str(params?.channelId) || null,
          scheduleAt: at,
          status: "scheduled",
          pingsEveryone: /@(everyone|here)\b/.test(content),
        });
        deps.store().addActivity("campaign", `scheduled "${c.title}"${c.pingsEveryone ? " (needs approval: @everyone)" : ""}`);
        respond(true, { campaign: c });
      } catch (err) {
        fail(respond, err);
      }
    },

    [RPC.campaignCancel]: ({ params, respond }) => {
      const c = deps.store().getCampaign(str(params?.id));
      if (!c) return fail(respond, new Error("campaign not found"));
      if (c.status === "scheduled" || c.status === "pending_approval") deps.store().setCampaignStatus(c.id, "cancelled");
      respond(true, { campaign: deps.store().getCampaign(c.id) });
    },

    // ── customization (templates, offers, rules, auto-responses, persona, permissions) ──

    [RPC.templates]: ({ respond }) => respond(true, { templates: templateSummaries() }),

    [RPC.customization]: ({ respond }) => {
      try {
        respond(true, { customization: customizationOf(deps.store().getSettings(), deps.communityId ?? "default") });
      } catch (err) {
        fail(respond, err);
      }
    },

    [RPC.saveCustomization]: ({ params, respond }) => {
      try {
        const store = deps.store();
        const s = store.getSettings();
        const { patch, issues } = normalizeCustomization(params?.customization ?? params, s);
        const next = Object.keys(patch).length ? store.saveSettings(patch) : s;
        if (Object.keys(patch).length) store.addActivity("system", `customization saved (${Object.keys(patch).filter((k) => k !== "template").join(", ")})`);
        respond(true, { customization: customizationOf(next, deps.communityId ?? "default"), issues });
      } catch (err) {
        fail(respond, err);
      }
    },

    [RPC.applyTemplate]: ({ params, respond }) => {
      try {
        const id = str(params?.template) as TemplateId;
        if (!(TEMPLATE_IDS as string[]).includes(id)) return fail(respond, new Error("unknown template"));
        const store = deps.store();
        const s = store.getSettings();
        const next = store.saveSettings(templatePatch(id, s));
        store.addActivity("system", `template applied: ${id}`);
        respond(true, { customization: customizationOf(next, deps.communityId ?? "default"), settings: next });
      } catch (err) {
        fail(respond, err);
      }
    },

    // "Who goes where" for a draft (unsaved) offers + questions set, or the saved one.
    [RPC.previewRouting]: ({ params, respond }) => {
      try {
        const s = deps.store().getSettings();
        const draft = params?.customization ? normalizeCustomization(params.customization, s).patch : {};
        const merged = { ...s, ...draft } as Settings;
        respond(true, { rows: routingMatrix(merged.questions, merged), offers: offersOf(merged) });
      } catch (err) {
        fail(respond, err);
      }
    },

    [RPC.analytics]: ({ params, respond }) => {
      const store = deps.store();
      const s = store.getSettings();
      const days = Math.max(1, Math.min(90, Number(params?.days) || 14));
      const from = dayKey(Date.now() - (days - 1) * 86_400_000);
      const rows = store.metricsSince(s.guildId, from);
      const byDate = new Map(rows.map((r) => [r.date, r]));
      const series: AnalyticsSummary["days"] = [];
      for (let i = days - 1; i >= 0; i -= 1) {
        const date = dayKey(Date.now() - i * 86_400_000);
        const r = byDate.get(date);
        series.push({ date, joins: r?.joins ?? 0, verified: r?.verified ?? 0, messages: r?.messages ?? 0, active: r?.active ?? 0, leads: r?.leads ?? 0 });
      }
      // Legacy rows routed to "none" read as the default route, like rowToLead.
      const offers = offersOf(s);
      const def = defaultRoute(s).primaryOffer;
      const match = (o: string) => (o === def ? "offer IN (?, 'none')" : "offer = ?");
      const joined = store.count("SELECT COUNT(*) n FROM cm_members WHERE guild_id = ?", s.guildId ?? "");
      const funnel = offers.map(({ id: offer, label }) => ({
        offer,
        label,
        joined,
        leads: store.count(`SELECT COUNT(*) n FROM cm_leads WHERE ${match(offer)}`, offer),
        contacted: store.count(`SELECT COUNT(*) n FROM cm_leads WHERE ${match(offer)} AND stage != 'new'`, offer),
        converted: store.count(`SELECT COUNT(*) n FROM cm_leads WHERE ${match(offer)} AND stage = 'converted'`, offer),
      }));
      const tiers = { hot: 0, warm: 0, nurture: 0 } as Record<LeadTier, number>;
      for (const t of ["hot", "warm", "nurture"] as LeadTier[]) tiers[t] = store.count("SELECT COUNT(*) n FROM cm_leads WHERE tier = ?", t);
      const out: AnalyticsSummary = { days: series, funnel, tiers };
      respond(true, out);
    },

    // ── 1:1 guide threads ──

    [RPC.guideConfig]: ({ respond }) => {
      try {
        const store = deps.store();
        const s = store.getSettings();
        const g = guideOf(s);
        const st = s.paused ? "paused" : s.mode === "live" || (s.mode === "shadow" && (s.liveModules ?? []).includes("guide")) ? "acts" : "logs only";
        respond(true, {
          guide: g,
          triggers: GUIDE_TRIGGER_LABELS,
          resolved: {
            threadChannelId: guideChannelId(s),
            summaryChannelId: guideSummaryChannelId(s),
            staffRoleIds: staffRoleIds(s),
            engine: st,
          },
          openSessions: store.listGuideSessions({ open: true, limit: 500 }).length,
        });
      } catch (err) {
        fail(respond, err);
      }
    },

    [RPC.guideSaveConfig]: ({ params, respond }) => {
      try {
        const store = deps.store();
        const s = store.getSettings();
        const prev = guideOf(s);
        const raw = params?.guide && typeof params.guide === "object" ? params.guide : params;
        const next = normalizeGuideSettings(raw, prev);
        const saved = store.saveSettings({ guide: next });
        if (prev.mode !== next.mode) {
          store.addActivity(
            "guide",
            next.mode === "off" ? "1:1 guide threads OFF" : next.mode === "test" ? "1:1 guide threads in STAFF TEST mode (test role only)" : "1:1 guide threads ON for eligible members",
          );
        }
        const warnings: string[] = [];
        if (next.mode !== "off" && !guideChannelId(saved)) warnings.push("Map a Guide (or Help / Start here) channel: threads open there.");
        if (next.mode === "test" && !next.testRoleId && next.testUserIds.length === 0) warnings.push("Test mode needs a test role or test member ids — nobody will be guided.");
        if (next.mode !== "off" && saved.mode === "shadow" && !(saved.liveModules ?? []).includes("guide")) {
          warnings.push("The plugin is in Shadow and \"1:1 guide threads\" is not a live module: decisions are only logged.");
        }
        respond(true, { guide: guideOf(saved), warnings });
      } catch (err) {
        fail(respond, err);
      }
    },

    [RPC.guideSessions]: ({ params, respond }) => {
      try {
        const store = deps.store();
        const id = str(params?.id);
        if (id) {
          const session = store.getGuideSession(id);
          if (!session) return fail(respond, new Error("guide session not found"));
          respond(true, { session, transcript: store.guideMessages(id, 200) });
          return;
        }
        respond(true, { sessions: store.listGuideSessions({ open: params?.open === true, limit: Number(params?.limit) || 100 }) });
      } catch (err) {
        fail(respond, err);
      }
    },

    // Qualified-funnel signal from outside Discord (a purchase, a funding proof or another signal from your own systems)
    // or a manual "guide this member" from staff / the agent. Same guards as every trigger.
    [RPC.guideSignal]: async ({ params, respond }) => {
      try {
        const store = deps.store();
        const s = store.getSettings();
        const userId = str(params?.userId);
        if (!/^\d{3,25}$/.test(userId)) return fail(respond, new Error("userId (Discord id) required"));
        const signal = str(params?.signal) || "manual";
        const trigger: GuideTrigger = signal === "manual" ? "manual" : "qualified-signal";
        const detail = str(params?.detail).slice(0, 120) || (signal === "manual" ? "opened by staff" : signal);
        const member = s.guildId ? store.getMember(s.guildId, userId) : null;
        const username = str(params?.username) || member?.username || userId;
        const out = await deps.engine().guide.consider(s, { id: userId, username }, trigger, detail);
        respond(true, { opened: !!out.opened, reason: out.reason, session: out.opened });
      } catch (err) {
        fail(respond, err);
      }
    },

    [RPC.guideClose]: async ({ params, respond }) => {
      try {
        const store = deps.store();
        const session = store.getGuideSession(str(params?.id));
        if (!session) return fail(respond, new Error("guide session not found"));
        const closed = await deps.engine().guide.close(store.getSettings(), session, "staff");
        respond(true, { session: closed });
      } catch (err) {
        fail(respond, err);
      }
    },

    [RPC.guideOptOut]: ({ params, respond }) => {
      try {
        const store = deps.store();
        const s = store.getSettings();
        const userId = str(params?.userId);
        if (!s.guildId || !/^\d{3,25}$/.test(userId)) return fail(respond, new Error("userId (Discord id) and a server are required"));
        const optedOut = params?.optedOut !== false;
        store.setGuideOptOut(s.guildId, userId, optedOut);
        store.addActivity("guide", `${optedOut ? "opted out" : "opted back in"} <@${userId}> of 1:1 guide threads`);
        respond(true, { userId, prefs: store.guidePrefs(s.guildId, userId) });
      } catch (err) {
        fail(respond, err);
      }
    },

    // ── standalone setup + manage ──

    // One-click "Check my setup": green / red checklist with a fix per red item.
    [RPC.check]: async ({ respond }) => {
      try {
        const store = deps.store();
        const result = await checkSetup({
          settings: store.getSettings(),
          token: token(),
          account: deps.config.account(),
          rest: deps.rest,
          intentsFromFlags: deps.intentsFromFlags,
          lastEventAt: deps.engine().lastEventAt,
        });
        store.saveSettings({ lastCheck: result });
        respond(true, result);
      } catch (err) {
        fail(respond, err, token());
      }
    },

    // Auto-detect: best guesses for unmapped channels / roles from their names (not saved).
    [RPC.suggestMapping]: async ({ respond }) => {
      try {
        const { t, s } = needDiscord();
        const me = await deps.rest.getCurrentUser(t);
        const d = await discoverGuild(t, s.guildId!, me.id, deps.rest);
        respond(true, { ...suggestMapping(s, d), discovery: d });
      } catch (err) {
        fail(respond, err, token());
      }
    },

    // "Create missing channel": a sensible name; staff channels are private (bot + staff only).
    [RPC.createChannel]: async ({ params, respond }) => {
      try {
        const { t, s, o } = needDiscord();
        const purpose = str(params?.purpose) as ChannelPurpose;
        if (!CHANNEL_PURPOSES.some((p) => p.id === purpose)) return fail(respond, new Error("unknown channel purpose"));
        const def = channelCreateSpec(s, purpose);
        if (!rest.createChannel) return fail(respond, new Error("This InfiniBot version can't create channels yet: create it in Discord, then pick it."));
        const me = await deps.rest.getCurrentUser(t);
        const name = (str(params?.name) || def.name).toLowerCase().replace(/[^a-z0-9_-]+/g, "-").slice(0, 90) || def.name;
        const botAllow = (P.view | P.send | P.embed | P.history | P.createPrivateThreads | P.sendInThreads | P.manageThreads).toString();
        const overwrites: Array<{ id: string; type: 0 | 1; allow?: string; deny?: string }> = def.private
          ? [
              { id: s.guildId!, type: 0, deny: P.view.toString() },
              { id: me.id, type: 1, allow: botAllow },
              ...(["staff", "moderator"] as const)
                .map((r) => s.roleMap[r])
                .filter((x): x is string => Boolean(x))
                .map((id) => ({ id, type: 0 as const, allow: (P.view | P.send | P.history).toString() })),
            ]
          : [{ id: me.id, type: 1, allow: botAllow }];
        const ch = await rest.createChannel(o, { name, type: 0, topic: def.topic, overwrites, reason: "Community Manager setup" });
        const next = deps.store().saveSettings({ channelMap: { ...s.channelMap, [purpose]: ch.id } });
        deps.store().addActivity("system", `created #${ch.name} for ${purpose}`);
        respond(true, { channel: { id: ch.id, name: ch.name, type: 0, parentId: ch.parentId ?? null }, settings: next });
      } catch (err) {
        fail(respond, err, token());
      }
    },

    [RPC.createRole]: async ({ params, respond }) => {
      try {
        const { s, o } = needDiscord();
        const purpose = str(params?.purpose) as RolePurpose;
        const known = ROLE_PURPOSES.some((r) => r.id === purpose) || offersOf(s).some((x) => roleKeyOf(x) === purpose);
        if (!known) return fail(respond, new Error("unknown role purpose"));
        const def = roleCreateSpec(s, purpose);
        if (!rest.createRole) return fail(respond, new Error("This InfiniBot version can't create roles yet: create it in Discord, then pick it."));
        const role = await rest.createRole(o, { name: str(params?.name) || def.name, color: def.color, reason: "Community Manager setup" });
        const next = deps.store().saveSettings({ roleMap: { ...s.roleMap, [purpose]: role.id } });
        deps.store().addActivity("system", `created @${role.name} for ${purpose}`);
        respond(true, { role: { id: role.id, name: role.name, position: role.position, managed: false, aboveBot: false }, settings: next });
      } catch (err) {
        fail(respond, err, token());
      }
    },

    // The invite link with exactly the permissions the chosen features need.
    [RPC.inviteUrl]: async ({ respond }) => {
      const t = token();
      if (!t) return fail(respond, new Error("Connect the bot token first (step 2)."));
      try {
        const app = await deps.rest.getCurrentApplication(t);
        const perms = invitePerms();
        respond(true, { inviteUrl: inviteUrl(app.id, perms), permissions: perms, applicationId: app.id });
      } catch (err) {
        fail(respond, err, t);
      }
    },

    // Turn on the Discord connection. A plugins.* write restarts the gateway once.
    [RPC.enableDiscord]: async ({ params, respond }) => {
      try {
        if (deps.config.account().discordPluginEnabled) return respond(true, { enabled: true, restarting: false });
        if (params?.confirm !== true) {
          return respond(true, { enabled: false, restarting: false, needsConfirm: true, message: "InfiniBot restarts once (about 20 seconds). Running agents pick up where they left off." });
        }
        await deps.config.enableDiscord();
        respond(true, { enabled: true, restarting: true });
      } catch (err) {
        fail(respond, err);
      }
    },

    // Choose features (wizard step 4 / dashboard). Off = the engine skips it entirely.
    [RPC.saveFeatures]: ({ params, respond }) => {
      try {
        const store = deps.store();
        const s = store.getSettings();
        const cur = featuresOf(s);
        const raw = (params?.features ?? {}) as Record<string, unknown>;
        const next: Record<Feature, FeatureState> = { ...cur };
        for (const f of FEATURES) {
          if (!(f in raw)) continue;
          const v = raw[f];
          const on = typeof v === "boolean" ? v : (v as { on?: unknown })?.on === true;
          next[f] = { ...cur[f], on, live: on && cur[f].live };
        }
        const g = guideOf(s);
        const guide = next.guide.on ? (g.mode === "off" ? { ...g, mode: "test" as const } : g) : { ...g, mode: "off" as const };
        const saved = store.saveSettings({ features: next, guide, setupStep: Math.max(s.setupStep, 5) });
        const changed = FEATURES.filter((f) => cur[f].on !== next[f].on);
        if (changed.length) store.addActivity("system", `features: ${changed.map((f) => `${FEATURE_META[f].label} ${next[f].on ? "on" : "off"}`).join(", ")}`);
        respond(true, { features: featuresOf(saved), settings: saved, invitePermissions: invitePerms() });
      } catch (err) {
        fail(respond, err);
      }
    },

    // "Send a test" for one feature: real Discord, but only in the test channel / private threads.
    [RPC.featureTest]: async ({ params, respond }) => {
      try {
        const feature = str(params?.feature) as Feature;
        if (!FEATURES.includes(feature)) return fail(respond, new Error(`feature must be one of: ${FEATURES.join(", ")}`));
        const store = deps.store();
        const s = store.getSettings();
        const test = await runFeatureTest(feature, { settings: s, store, rest: deps.rest, token: token() });
        const f = featuresOf(store.getSettings());
        const saved = store.saveSettings({ features: { ...f, [feature]: { ...f[feature], test } } });
        respond(true, { feature, test, features: featuresOf(saved) });
      } catch (err) {
        fail(respond, err, token());
      }
    },

    // Per-feature Go live switch (after its test passed). live:false puts it back in test mode.
    [RPC.featureGoLive]: async ({ params, respond }) => {
      try {
        const feature = str(params?.feature) as Feature;
        if (!FEATURES.includes(feature)) return fail(respond, new Error(`feature must be one of: ${FEATURES.join(", ")}`));
        const live = params?.live !== false;
        const store = deps.store();
        const s = store.getSettings();
        if (live) {
          const blockers = goLiveBlockers(s, feature);
          if (blockers.length) return respond(true, { ok: false, blockers, features: featuresOf(s) });
        }
        const f = featuresOf(s);
        const g = guideOf(s);
        const guide = feature === "guide" ? { ...g, mode: live ? ("on" as const) : ("test" as const) } : g;
        const saved = store.saveSettings({ features: { ...f, [feature]: { ...f[feature], live } }, guide });
        store.addActivity("system", `${FEATURE_META[feature].label} ${live ? "is LIVE" : "back in test mode (logs only)"}`);
        let panel = false;
        if (live && feature === "onboarding" && params?.postPanel === true) panel = await deps.engine().postVerifyPanel(saved);
        respond(true, { ok: true, features: featuresOf(saved), mode: saved.mode, verifyPanelPosted: panel });
      } catch (err) {
        fail(respond, err);
      }
    },

    // Recent actions that can be undone: test posts / threads + timeouts and bans.
    [RPC.actions]: ({ params, respond }) => {
      try {
        const store = deps.store();
        const limit = Math.max(1, Math.min(200, Number(params?.limit) || 50));
        const out: UndoableAction[] = store.listUndo(limit).filter((u) => !u.id.startsWith("mod:"));
        for (const m of store.listModActions({ limit: 200 })) {
          if (!(m.action === "timeout" || m.action === "ban") || !m.targetId) continue;
          if (!(m.status === "done" || m.status === "approved")) continue;
          if (m.ts < Date.now() - 28 * 86_400_000) continue;
          const done = store.getUndo(`mod:${m.id}`);
          out.push({
            id: `mod:${m.id}`,
            ts: m.ts,
            feature: "moderation",
            label: `${m.action === "ban" ? "Ban" : "Timeout"} @${m.targetName ?? m.targetId} (${m.rule})`,
            kind: m.action === "ban" ? "unban" : "remove_timeout",
            ref: { userId: m.targetId },
            undoneAt: done?.undoneAt ?? null,
            source: "engine",
          });
        }
        out.sort((a, b) => b.ts - a.ts);
        respond(true, { actions: out.slice(0, limit) });
      } catch (err) {
        fail(respond, err);
      }
    },

    [RPC.undo]: async ({ params, respond }) => {
      try {
        const { o } = needDiscord();
        const store = deps.store();
        const id = str(params?.id);
        let action = store.getUndo(id);
        if (!action && id.startsWith("mod:")) {
          const m = store.listModActions({ limit: 500 }).find((x) => `mod:${x.id}` === id);
          if (m?.targetId && (m.action === "timeout" || m.action === "ban")) {
            action = store.addUndo({ feature: "moderation", label: `Undo ${m.action} @${m.targetName ?? m.targetId}`, kind: m.action === "ban" ? "unban" : "remove_timeout", ref: { userId: m.targetId }, source: "engine" });
            // keep the mod:<id> key so the list shows it as undone
            store.db.prepare("UPDATE cm_undo SET id = ? WHERE id = ?").run(id, action.id);
            action = store.getUndo(id);
          }
        }
        if (!action) return fail(respond, new Error("Nothing to undo with that id."));
        if (action.undoneAt) return respond(true, { ok: true, already: true, action });
        const r = action.ref;
        switch (action.kind) {
          case "delete_message":
            await deps.rest.deleteMessage(o, r.channelId!, r.messageId!, "Community Manager: undo");
            break;
          case "archive_thread":
            await deps.rest.archiveThread(o, r.threadId!, { locked: true, reason: "Community Manager: undo" });
            break;
          case "remove_role":
            await deps.rest.removeRole(o, r.userId!, r.roleId!, "Community Manager: undo");
            break;
          case "remove_timeout":
            if (!rest.removeTimeout) throw new Error("This InfiniBot version can't lift timeouts from here.");
            await rest.removeTimeout(o, r.userId!, "Community Manager: undo");
            break;
          case "unban":
            if (!rest.unbanMember) throw new Error("This InfiniBot version can't unban from here.");
            await rest.unbanMember(o, r.userId!, "Community Manager: undo");
            break;
        }
        store.markUndone(action.id);
        store.addActivity("system", `undone: ${action.label}`);
        respond(true, { ok: true, action: store.getUndo(action.id) });
      } catch (err) {
        fail(respond, err, token());
      }
    },
  };
  return handlers;
}

function cleanMap<K extends string>(raw: unknown): Partial<Record<K, string>> {
  const out: Partial<Record<K, string>> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === "string" && /^\d{3,25}$/.test(v.trim())) out[k as K] = v.trim();
  }
  return out;
}
