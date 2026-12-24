/**
 * Standalone plugin: migration of pre-standalone settings, invite-URL generation,
 * "Check my setup" against a mocked Discord REST, per-feature gating, Send a test,
 * Go live, undo and the setup helpers (auto-detect, create channel / role).
 * Discord is always a fake here; nothing leaves the process.
 */

import { describe, expect, it } from "vitest";

import { resolveDiscordPrivilegedIntentsFromFlags } from "../../src/discord/probe.js";
import { normalizeDiscordToken } from "../../src/discord/token.js";
import { ApprovalGate } from "./src/approval-gate.js";
import { FEATURES, RPC, type Feature, type Settings } from "./src/contract.js";
import { DEFAULT_WELCOME_DM, defaultSettings } from "./src/defaults.js";
import { CommunityEngine, type DiscordPort } from "./src/engine.js";
import {
  defaultFeatures,
  effectiveChannelPermissions,
  featureActState,
  invitePermissions,
  migrateSetupStep,
  P,
  permissionNames,
  SETUP_VERSION,
  suggestMapping,
} from "./src/features.js";
import { greetingButtons, greetingSteps } from "./src/greeting.js";
import { createCommunityHandlers } from "./src/rpc.js";
import { checkSetup } from "./src/setup-checks.js";
import { inviteUrl, sandboxRest } from "./src/setup.js";
import { CommunityStore } from "./src/store.js";
import { createConfigWriter } from "./src/token-config.js";

const TOKEN = [btoa("1400000000000000000").replace(/=+$/, ""), "x".repeat(6), "x".repeat(38)].join(".");
const GUILD = "900000000000000001";
const BOT_ID = "1400000000000000000";
const BOT_ROLE = "2999";
const MEMBERS_AND_CONTENT = (1 << 14) | (1 << 18);
const CH = { start: "1001", support: "1002", desk: "1003", modlog: "1004", ann: "1005", welcome: "1006", test: "1007", general: "1008", locked: "1010" };

/** A pre-standalone row (2026-11-03 shape, invented "Acme" data): full Live, greeting listed, no features key. */
const OWNER_ROW = {
  accountId: "acme",
  guildId: GUILD,
  guildName: "Acme Community",
  memberCount: 13639,
  mode: "live",
  paused: false,
  liveModules: ["greeting"],
  channelMap: { "start-here": CH.start, welcome: CH.welcome, announcements: CH.ann, support: CH.support, "onboarding-desk": CH.desk, "mod-log": CH.modlog, staff: CH.test },
  roleMap: { unverified: "2001", verified: "2002" },
  welcomeDm: "Welcome to Acme Community, {name}! Answer the onboarding questions in #welcome.",
  offerLinks: {},
  setupStep: 10,
  testRun: { ok: true, at: 1, steps: [] },
  version: 41,
};

function rawStore(row: Record<string, unknown> | null): CommunityStore {
  const st = new CommunityStore(":memory:");
  if (row) st.db.prepare("INSERT INTO cm_settings (k, v, updated_at) VALUES ('settings', ?, ?)").run(JSON.stringify(row), Date.now());
  return st;
}

type Call = { fn: string; args: unknown[] };

function fakeDiscord(opts: {
  flags?: number;
  botPublic?: boolean;
  rejectToken?: boolean;
  inGuild?: boolean;
  guildPerms?: string;
  channels?: Array<{ id: string; name: string; type?: number; overwrites?: Array<{ id: string; type: number; allow: string; deny: string }> }>;
  roles?: Array<{ id: string; name: string; position: number; permissions?: string; managed?: boolean }>;
} = {}) {
  const calls: Call[] = [];
  const { rest: sandbox } = sandboxRest();
  const everyone = (P.view | P.send | P.embed | P.history).toString();
  const botPerms = (P.manageRoles | P.manageMessages | P.moderate | P.kick | P.ban | P.createPrivateThreads | P.sendInThreads | P.manageThreads | P.manageChannels | P.mentionEveryone).toString();
  const channels = opts.channels ?? Object.entries(CH).map(([k, id]) => ({ id, name: k === "desk" ? "onboarding-desk" : k === "modlog" ? "mod-log" : k === "ann" ? "announcements" : k === "start" ? "start-here" : k === "test" ? "bot-test" : k, type: 0, overwrites: [] }));
  const roles = opts.roles ?? [
    { id: GUILD, name: "@everyone", position: 0, permissions: everyone },
    { id: "2001", name: "Unverified", position: 1 },
    { id: "2002", name: "Verified", position: 2 },
    { id: "2003", name: "Staff", position: 3 },
    { id: BOT_ROLE, name: "Helper", position: 5, permissions: botPerms, managed: true },
    { id: "2050", name: "Owner", position: 9, permissions: "8" },
  ];
  let n = 0;
  const own: Record<string, (...a: any[]) => Promise<unknown>> = {
    getCurrentUser: async (t: string) => {
      if (opts.rejectToken) throw new Error(`Discord API error 401: {"message":"401: Unauthorized","echo":"${t}"}`);
      return { id: BOT_ID, username: "Helper", globalName: "Helper", avatar: null, bot: true };
    },
    getCurrentApplication: async () => ({ id: BOT_ID, name: "Helper", flags: opts.flags ?? MEMBERS_AND_CONTENT, botPublic: opts.botPublic ?? false, botRequireCodeGrant: false, approximateGuildCount: 1 }),
    listBotGuilds: async () =>
      opts.inGuild === false ? [] : [{ id: GUILD, name: "Test Server", icon: null, owner: false, permissions: opts.guildPerms ?? (BigInt(everyone) | BigInt(botPerms)).toString(), memberCount: 42 }],
    listChannels: async () => channels.map((c) => ({ ...c, type: c.type ?? 0, position: 0 })),
    listRoles: async () => roles.map((r) => ({ color: 0, mentionable: false, managed: false, permissions: "0", ...r })),
    getMember: async (_o: unknown, id: string) => (id === BOT_ID ? { id, username: "Helper", discriminator: "0", nick: null, roles: [BOT_ROLE], joinedAt: "", avatar: null } : null),
    createChannel: async (_o: unknown, input: { name: string }) => {
      calls.push({ fn: "createChannel", args: [input] });
      return { id: `77${++n}`, name: input.name, type: 0, parentId: null };
    },
    createRole: async (_o: unknown, input: { name: string }) => {
      calls.push({ fn: "createRole", args: [input] });
      return { id: `88${++n}`, name: input.name, position: 1 };
    },
  };
  const rest = new Proxy(own, {
    get: (t, p: string) =>
      p in t
        ? t[p]
        : async (...args: unknown[]) => {
            calls.push({ fn: p, args: args.slice(1) });
            return (sandbox as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[p]!(...args);
          },
  }) as unknown as DiscordPort;
  return { rest, calls };
}

function fakeConfig(discordOn = true) {
  let cfg: Record<string, any> = { plugins: { entries: { discord: { enabled: discordOn } } } };
  const writes: Array<Record<string, any>> = [];
  const writer = createConfigWriter({
    loadConfig: () => structuredClone(cfg),
    writeConfigFile: async (next) => {
      cfg = structuredClone(next);
      writes.push(structuredClone(next));
    },
    resolveAccount: (c, id) => {
      const a = c.channels?.discord?.accounts?.[id] ?? {};
      return { enabled: a.enabled !== false, token: normalizeDiscordToken(a.token) ?? "", tokenSource: a.token ? "config" : "none", guildMembersIntent: a.intents?.guildMembers === true };
    },
    accountId: () => "community",
  });
  return { writer, writes, get: () => cfg };
}

async function call(handlers: Record<string, any>, method: string, params: Record<string, unknown> = {}) {
  let out: { ok: boolean; payload?: any; error?: any } = { ok: false };
  await handlers[method]!({ params, respond: (ok: boolean, payload?: unknown, error?: unknown) => (out = { ok, payload, error }) });
  return out;
}

/** A brand-new install (no settings row) wired to a fake Discord + config. */
function newInstall(discord = fakeDiscord(), opts: { discordOn?: boolean } = {}) {
  const store = rawStore(null);
  const config = fakeConfig(opts.discordOn ?? true);
  const engine = new CommunityEngine({ store, rest: discord.rest, gate: new ApprovalGate(null), token: () => config.writer.token(), snowflakeToMs: () => Date.now() - 400 * 86_400_000, dmPacingMs: [0, 0] });
  const handlers = createCommunityHandlers({
    store: () => store,
    engine: () => engine,
    rest: discord.rest,
    config: config.writer,
    normalizeToken: normalizeDiscordToken,
    intentsFromFlags: resolveDiscordPrivilegedIntentsFromFlags,
    pro: () => ({ unlocked: false, source: null }),
    pendingApprovals: () => [],
    listening: () => true,
  });
  return { store, config, engine, handlers, calls: discord.calls };
}

/** Token saved, server picked, the given features on and mapped, test mode started. */
async function readyInstall(features: Feature[] = ["greeting", "moderation", "tickets"]) {
  const h = newInstall();
  await call(h.handlers, RPC.saveToken, { token: TOKEN });
  await call(h.handlers, RPC.selectGuild, { guildId: GUILD });
  await call(h.handlers, RPC.saveFeatures, { features: Object.fromEntries(FEATURES.map((f) => [f, features.includes(f)])) });
  await call(h.handlers, RPC.saveMapping, {
    channelMap: { welcome: CH.welcome, "mod-log": CH.modlog, support: CH.support, test: CH.test, "start-here": CH.start, announcements: CH.ann, "onboarding-desk": CH.desk },
    roleMap: { unverified: "2001", verified: "2002", staff: "2003" },
  });
  const r = await call(h.handlers, RPC.goLive, { mode: "shadow" });
  expect(r.payload.ok, JSON.stringify(r.payload)).toBe(true);
  return h;
}

const base = { accountId: "community", guildId: GUILD };

// ── migration ──────────────────────────────────────────────────────────────

describe("migration: settings saved before the plugin went standalone", () => {
  it("a pre-standalone full-Live row keeps every module acting, its account, its copy and ids", () => {
    const s = rawStore(OWNER_ROW).getSettings();
    expect(s.accountId).toBe("acme");
    expect(s.setupVersion).toBe(SETUP_VERSION);
    expect(s.setupStep).toBe(8);
    expect(s.channelMap).toEqual(OWNER_ROW.channelMap);
    expect(s.welcomeDm).toBe(OWNER_ROW.welcomeDm);
    for (const f of FEATURES.filter((x) => x !== "guide")) {
      expect(s.features![f], f).toMatchObject({ on: true, live: true });
      expect(s.features![f].test?.ok).toBe(true);
      expect(featureActState(s, f).act).toBe(true);
    }
    // The guide had its own off switch (no guide key = off): it stays off.
    expect(s.features!.guide).toMatchObject({ on: false, live: false });
    expect(s.mode).toBe("live");
    // No built-in copy: an unset greeting line reads "read the rules" and there are no link buttons.
    expect(greetingSteps(s)).toMatch(/① Read <#\d+>: read the rules/);
    expect(greetingButtons(s)).toEqual([]);
  });

  it("Shadow + liveModules ['greeting'] → only the greeting is live; the rest is on in test mode", () => {
    const s = rawStore({ ...OWNER_ROW, mode: "shadow", liveModules: ["greeting"] }).getSettings();
    expect(s.features!.greeting).toMatchObject({ on: true, live: true });
    expect(s.features!.moderation).toMatchObject({ on: true, live: false, test: null });
    expect(featureActState(s, "moderation")).toEqual({ act: false, why: "shadow" });
    expect(s.mode).toBe("shadow");
    expect(s.liveModules).toEqual(["greeting"]);
  });

  it("a half-finished old wizard resumes at the matching new step", () => {
    expect(rawStore({ accountId: "acme", mode: "setup", setupStep: 5 }).getSettings().setupStep).toBe(6);
    expect(migrateSetupStep(2, "setup")).toBe(3);
    expect(migrateSetupStep(9, "setup")).toBe(7);
    expect(migrateSetupStep(4, "shadow")).toBe(8);
    const legacy = rawStore({ mode: "setup" }).getSettings();
    expect(legacy.accountId).toBe("community"); // no account saved → the neutral default
  });

  it("the first save persists the upgrade and behaviour stays the same", async () => {
    const store = rawStore(OWNER_ROW);
    store.saveSettings({ paused: false });
    const raw = JSON.parse((store.db.prepare("SELECT v FROM cm_settings").get() as { v: string }).v);
    expect(raw.setupVersion).toBe(SETUP_VERSION);
    expect(raw.features.greeting).toMatchObject({ on: true, live: true });
    expect(raw.accountId).toBe("acme");
    // The greeting line is materialised (empty = "read the rules") and survives later saves.
    expect(raw.greetingIntro).toBe("");
    store.saveSettings({ paused: false });
    expect(greetingSteps(store.getSettings())).toMatch(/read the rules/);
    // The engine still greets live (the row's own account).
    const d = fakeDiscord();
    const engine = new CommunityEngine({ store, rest: d.rest, gate: new ApprovalGate(null), token: () => TOKEN, snowflakeToMs: () => Date.now() - 400 * 86_400_000, dmPacingMs: [0, 0], greetBatchMs: 0 });
    await engine.handleEvent({ kind: "member_add", accountId: "acme", guildId: GUILD, user: { id: "500000000000000001", username: "maya", avatar: "a" }, joinedAt: null } as never);
    expect(d.calls.some((c) => c.fn === "sendMessage" && c.args[0] === CH.welcome)).toBe(true);
    expect(d.calls.some((c) => c.fn === "assignRole")).toBe(true);
  });

  it("a row saved before offers were user-defined keeps the offers its own questions point at", () => {
    const store = rawStore({
      ...OWNER_ROW,
      questions: [
        {
          id: "goal",
          label: "Why are you here?",
          type: "single",
          weight: 100,
          options: [
            { value: "a", label: "Widgets", points: 80, offer: "acme-widgets", role: "interest-acme-widgets" },
            { value: "b", label: "Gadgets", points: 60, offer: "acme_gadgets" },
            { value: "c", label: "Nothing", points: 0, offer: "none" },
          ],
        },
      ],
      offerLinks: { "acme-widgets": "https://acme.example/widgets", "acme-extra": "https://acme.example/extra" },
    });
    const s = store.getSettings();
    expect(s.offers!.map((o) => [o.id, o.label, o.link, o.roleKey])).toEqual([
      ["acme-widgets", "Acme widgets", "https://acme.example/widgets", "interest-acme-widgets"],
      ["acme_gadgets", "Acme gadgets", null, null],
      ["acme-extra", "Acme extra", "https://acme.example/extra", null],
    ]);
    expect(s.template).toBe("custom");
    // Once saved, the derived offers are the row's own (Customize edits them from there).
    store.saveSettings({ paused: false });
    const raw = JSON.parse((store.db.prepare("SELECT v FROM cm_settings").get() as { v: string }).v);
    expect(raw.offers.map((o: { id: string }) => o.id)).toEqual(["acme-widgets", "acme_gadgets", "acme-extra"]);
    // A brand-new install still starts from the neutral template.
    expect(rawStore(null).getSettings().offers!.some((o) => o.id.startsWith("acme"))).toBe(false);
  });

  it("older callers (control.liveModules / goLive) still map onto features", async () => {
    const store = rawStore({ ...OWNER_ROW, mode: "shadow", liveModules: [] });
    store.saveSettings({ liveModules: ["greeting", "tickets"] });
    let s = store.getSettings();
    expect(FEATURES.filter((f) => s.features![f].live)).toEqual(["greeting", "tickets"]);
    store.saveSettings({ mode: "live" });
    s = store.getSettings();
    expect(s.features!.moderation.live).toBe(true);
    expect(s.mode).toBe("live");
  });
});

describe("new install defaults (no owner config)", () => {
  it("generic account, copy and features; no brand, link or server name built in", () => {
    const s = rawStore(null).getSettings();
    expect(s.accountId).toBe("community");
    expect(s.welcomeDm).toBe(DEFAULT_WELCOME_DM);
    expect(s.welcomeDm).toContain("{server}");
    expect(s.welcomeDm).toMatch(/\{server\}/);
    expect(JSON.stringify(s)).not.toMatch(/https?:\/\//); // no link anywhere in a new install's settings
    expect(greetingSteps(s)).not.toMatch(/InfiniBot/);
    expect(greetingButtons(s)).toEqual([]);
    expect(FEATURES.filter((f) => s.features![f].on)).toEqual(["greeting", "moderation", "tickets"]);
    expect(FEATURES.some((f) => s.features![f].live)).toBe(false);
    expect(s.mode).toBe("setup");
    expect(defaultSettings().setupVersion).toBe(SETUP_VERSION);
  });

  it("custom greeting links render as buttons (https only, max 5)", () => {
    const btns = greetingButtons({ offerLinks: {}, greetingLinks: [{ label: "Site", url: "https://example.com" }, { label: "Bad", url: "javascript:alert(1)" }] }) as Array<{ components: Array<{ url: string }> }>;
    expect(btns[0]!.components.map((c) => c.url)).toEqual(["https://example.com"]);
  });
});

// ── invite URL ─────────────────────────────────────────────────────────────

describe("invite URL generation", () => {
  it("asks for exactly what the chosen features need, never Administrator", () => {
    const f = defaultFeatures(); // greeting, moderation, tickets
    const bits = BigInt(invitePermissions(f));
    expect(bits & P.administrator).toBe(0n);
    expect(permissionNames(bits)).toEqual(
      expect.arrayContaining(["View Channel", "Send Messages", "Manage Messages", "Timeout Members", "Ban Members", "Create Private Threads", "Manage Channels"]),
    );
    expect(bits & P.mentionEveryone).toBe(0n);
    const withCampaigns = BigInt(invitePermissions({ ...f, campaigns: { on: true, live: false, test: null } }));
    expect(withCampaigns & P.mentionEveryone).toBe(P.mentionEveryone);
    const greetOnly = BigInt(invitePermissions({ ...defaultFeatures(), moderation: { on: false, live: false, test: null }, tickets: { on: false, live: false, test: null } }, { setup: false }));
    expect(permissionNames(greetOnly)).toEqual(["View Channel", "Send Messages", "Embed Links", "Read Message History"]);
    expect(inviteUrl("123", invitePermissions(f))).toBe(`https://discord.com/oauth2/authorize?client_id=123&scope=bot+applications.commands&permissions=${invitePermissions(f)}`);
  });

  it("the setup.inviteUrl RPC follows the saved features", async () => {
    const h = newInstall();
    await call(h.handlers, RPC.saveToken, { token: TOKEN });
    const a = await call(h.handlers, RPC.inviteUrl);
    await call(h.handlers, RPC.saveFeatures, { features: { campaigns: true } });
    const b = await call(h.handlers, RPC.inviteUrl);
    expect(a.payload.inviteUrl).toContain(`client_id=${BOT_ID}`);
    expect(BigInt(b.payload.permissions) & P.mentionEveryone).toBe(P.mentionEveryone);
    expect(BigInt(a.payload.permissions) & P.mentionEveryone).toBe(0n);
    expect(JSON.stringify(a.payload)).not.toContain(TOKEN);
  });
});

// ── permissions maths ──────────────────────────────────────────────────────

describe("effective channel permissions", () => {
  const roles = [
    { id: GUILD, permissions: (P.view | P.send).toString() },
    { id: BOT_ROLE, permissions: P.manageMessages.toString() },
  ];
  it("@everyone deny, bot role allow and member overwrites apply in Discord's order", () => {
    const view = (overwrites: Array<{ id: string; type: number; allow: string; deny: string }>) =>
      effectiveChannelPermissions({ guildId: GUILD, botUserId: BOT_ID, botRoleIds: [BOT_ROLE], roles, overwrites });
    expect(view([]) & P.view).toBe(P.view);
    expect(view([{ id: GUILD, type: 0, allow: "0", deny: P.view.toString() }]) & P.view).toBe(0n);
    expect(view([{ id: GUILD, type: 0, allow: "0", deny: P.view.toString() }, { id: BOT_ROLE, type: 0, allow: P.view.toString(), deny: "0" }]) & P.view).toBe(P.view);
    expect(view([{ id: BOT_ID, type: 1, allow: "0", deny: P.send.toString() }]) & P.send).toBe(0n);
    const admin = effectiveChannelPermissions({ guildId: GUILD, botUserId: BOT_ID, botRoleIds: ["x"], roles: [{ id: "x", permissions: "8" }], overwrites: [{ id: GUILD, type: 0, allow: "0", deny: P.view.toString() }] });
    expect(admin & P.view).toBe(P.view);
  });
});

// ── Check my setup ─────────────────────────────────────────────────────────

describe("Check my setup (mocked Discord REST)", () => {
  const settings = (patch: Partial<Settings> = {}): Settings => ({
    ...defaultSettings(),
    guildId: GUILD,
    guildName: "Test Server",
    mode: "shadow",
    channelMap: { welcome: CH.welcome, "mod-log": CH.modlog, support: CH.support, test: CH.test },
    roleMap: { staff: "2003" },
    ...patch,
  });
  const run = (s: Settings, discord = fakeDiscord(), account = { tokenConfigured: true, discordPluginEnabled: true, guildMembersIntent: true }, token: string | null = TOKEN) =>
    checkSetup({ settings: s, token, account, rest: discord.rest, intentsFromFlags: resolveDiscordPrivilegedIntentsFromFlags, lastEventAt: Date.now() });

  it("all green for a correctly set up server", async () => {
    const r = await run(settings());
    const bad = r.items.filter((i) => i.state !== "ok");
    expect(bad, JSON.stringify(bad)).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.items.map((i) => i.id)).toEqual(expect.arrayContaining(["token", "intent-members", "intent-content", "public-bot", "discord-connection", "guild", "server-perms", "channel:welcome", "channel:mod-log", "channel:support", "role:staff"]));
  });

  it("no token → one red item pointing at step 2", async () => {
    const r = await run(settings(), fakeDiscord(), undefined, null);
    expect(r.items).toEqual([expect.objectContaining({ id: "token", state: "fail", fix: expect.objectContaining({ step: 2 }) })]);
  });

  it("a rejected token is red with a reset link, and never echoed", async () => {
    const r = await run(settings(), fakeDiscord({ rejectToken: true }));
    expect(r.items[0]).toMatchObject({ id: "token", state: "fail", fix: { href: "https://discord.com/developers/applications" } });
    expect(JSON.stringify(r)).not.toContain(TOKEN.split(".")[2]!);
  });

  it("intents off / public bot → fixes link to this bot's Developer Portal page", async () => {
    const r = await run(settings(), fakeDiscord({ flags: 0, botPublic: true }));
    const members = r.items.find((i) => i.id === "intent-members")!;
    expect(members.state).toBe("fail");
    expect(members.fix?.href).toBe(`https://discord.com/developers/applications/${BOT_ID}/bot`);
    expect(r.items.find((i) => i.id === "intent-content")?.state).toBe("fail");
    expect(r.items.find((i) => i.id === "public-bot")?.state).toBe("warn");
    expect(r.ok).toBe(false);
  });

  it("Discord connection off → one-click enable fix", async () => {
    const r = await run(settings(), fakeDiscord(), { tokenConfigured: true, discordPluginEnabled: false, guildMembersIntent: true });
    expect(r.items.find((i) => i.id === "discord-connection")).toMatchObject({ state: "fail", fix: { action: "enable-discord" } });
  });

  it("bot not in the server → re-invite link with the right permissions", async () => {
    const s = settings();
    const r = await run(s, fakeDiscord({ inGuild: false }));
    const g = r.items.find((i) => i.id === "guild")!;
    expect(g.state).toBe("fail");
    expect(g.fix?.href).toBe(inviteUrl(BOT_ID, invitePermissions(s.features!)));
  });

  it("missing server permissions are named, with a re-invite fix", async () => {
    const r = await run(settings(), fakeDiscord({ guildPerms: (P.view | P.send).toString() }));
    const p = r.items.find((i) => i.id === "server-perms")!;
    expect(p.state).toBe("fail");
    expect(p.detail).toMatch(/Ban Members/);
    expect(p.fix?.action).toBe("reinvite");
  });

  it("a channel the bot can't post in is red with a link to that channel", async () => {
    const d = fakeDiscord({
      channels: [
        { id: CH.welcome, name: "welcome", overwrites: [{ id: BOT_ID, type: 1, allow: "0", deny: P.send.toString() }] },
        { id: CH.modlog, name: "mod-log", overwrites: [{ id: GUILD, type: 0, allow: "0", deny: P.view.toString() }] },
        { id: CH.support, name: "support" },
        { id: CH.test, name: "bot-test" },
      ],
    });
    const r = await run(settings(), d);
    const w = r.items.find((i) => i.id === "channel:welcome")!;
    expect(w).toMatchObject({ state: "fail", fix: { href: `https://discord.com/channels/${GUILD}/${CH.welcome}` } });
    expect(w.detail).toMatch(/Send Messages/);
    expect(r.items.find((i) => i.id === "channel:mod-log")?.detail).toMatch(/View Channel/);
  });

  it("deleted channels, unmapped needs and roles above the bot each get a fix", async () => {
    const s = settings({ channelMap: { welcome: "404404404", support: CH.support }, roleMap: { verified: "2050" }, features: { ...defaultFeatures(), onboarding: { on: true, live: false, test: null } } });
    const r = await run(s);
    expect(r.items.find((i) => i.id === "channel:welcome")).toMatchObject({ state: "fail", fix: { action: "create-channel", purpose: "welcome" } });
    expect(r.items.find((i) => i.id === "need:moderation:mod-log")).toMatchObject({ state: "fail", fix: { action: "create-channel", purpose: "mod-log" } });
    expect(r.items.find((i) => i.id === "role:verified")).toMatchObject({ state: "fail" });
    expect(r.items.find((i) => i.id === "role:verified")?.detail).toMatch(/above the bot/);
    expect(r.items.find((i) => i.id === "role:unverified")).toMatchObject({ state: "fail", fix: { action: "create-role" } });
    expect(r.items.find((i) => i.id === "test-channel")?.state).toBe("warn");
  });
});

// ── feature gating ─────────────────────────────────────────────────────────

describe("feature gating", () => {
  const s = (patch: Partial<Settings>) => ({ ...defaultSettings(), mode: "shadow" as const, guildId: GUILD, ...patch });
  it("pause > setup > off > live > test mode", () => {
    const f = { ...defaultFeatures(), greeting: { on: true, live: true, test: null } };
    expect(featureActState(s({ features: f, paused: true }), "greeting")).toEqual({ act: false, why: "paused" });
    expect(featureActState(s({ features: f, mode: "setup" }), "greeting")).toEqual({ act: false, why: "setup" });
    expect(featureActState(s({ features: f }), "campaigns")).toEqual({ act: false, why: "off" });
    expect(featureActState(s({ features: f }), "greeting")).toEqual({ act: true, why: "live" });
    expect(featureActState(s({ features: f }), "moderation")).toEqual({ act: false, why: "shadow" });
  });

  it("the engine skips an off feature silently, logs a test-mode one, and acts on a live one", async () => {
    const h = await readyInstall(["greeting", "tickets"]);
    await call(h.handlers, RPC.featureTest, { feature: "greeting" });
    expect((await call(h.handlers, RPC.featureGoLive, { feature: "greeting" })).payload.ok).toBe(true);
    h.calls.length = 0;
    // moderation is off: a scam message is ignored and leaves no "would" noise
    await h.engine.handleEvent({ kind: "message", ...base, channelId: CH.general, messageId: "m1", author: { id: "500000000000000002", username: "spam" }, content: "free nitro https://discord-nitro.gift/x" } as never);
    expect(h.calls.some((c) => c.fn === "deleteMessage")).toBe(false);
    expect(h.store.listActivity().some((a) => /would delete/.test(a.text))).toBe(false);
    expect(h.store.listModActions({ limit: 50 })).toEqual([]); // no ban request filed for an off feature
    // tickets is in test mode: logged, not done
    await h.engine.handleEvent({ kind: "component", ...base, channelId: CH.start, user: { id: "500000000000000003", username: "help-me" }, customId: "cm:a=help", values: [] } as never);
    expect(h.calls.some((c) => c.fn === "createPrivateThread")).toBe(false);
    // greeting is live: the welcome post goes out
    await h.engine.handleEvent({ kind: "member_add", ...base, user: { id: "500000000000000004", username: "new", avatar: "a" }, joinedAt: null } as never);
    expect(h.calls.some((c) => c.fn === "sendMessage" && c.args[0] === CH.welcome)).toBe(true);
  });
});

// ── wizard + manage RPCs ───────────────────────────────────────────────────

describe("features: choose → Send a test → Go live → undo", () => {
  it("choosing features couples the guide's own switch", async () => {
    const h = newInstall();
    const r = await call(h.handlers, RPC.saveFeatures, { features: { guide: true, moderation: false } });
    expect(r.payload.features.guide.on).toBe(true);
    expect(r.payload.settings.guide.mode).toBe("test");
    expect(r.payload.features.moderation.on).toBe(false);
    const off = await call(h.handlers, RPC.saveFeatures, { features: { guide: false } });
    expect(off.payload.settings.guide.mode).toBe("off");
  });

  it("Go live is refused until a test passed; the test posts only to the test channel and is undoable", async () => {
    const h = await readyInstall();
    const blocked = await call(h.handlers, RPC.featureGoLive, { feature: "greeting" });
    expect(blocked.payload.ok).toBe(false);
    expect(blocked.payload.blockers.join(" ")).toMatch(/Send a test/);

    h.calls.length = 0;
    const t = await call(h.handlers, RPC.featureTest, { feature: "greeting" });
    expect(t.payload.test.ok, JSON.stringify(t.payload.test)).toBe(true);
    const sends = h.calls.filter((c) => c.fn === "sendMessage");
    expect(sends.map((c) => c.args[0])).toEqual([CH.test]);
    expect((sends[0]!.args[2] as { allowedMentions: { parse: string[] } }).allowedMentions.parse).toEqual([]);
    expect(h.calls.some((c) => c.fn === "sendDM" || c.fn === "assignRole")).toBe(false);

    const live = await call(h.handlers, RPC.featureGoLive, { feature: "greeting" });
    expect(live.payload.ok).toBe(true);
    expect(live.payload.features.greeting.live).toBe(true);
    expect((await call(h.handlers, RPC.status)).payload.liveModules).toEqual(["greeting"]);

    const acts = await call(h.handlers, RPC.actions);
    const undoable = acts.payload.actions.find((a: { kind: string }) => a.kind === "delete_message");
    expect(undoable).toMatchObject({ feature: "greeting", source: "test", undoneAt: null });
    h.calls.length = 0;
    const u = await call(h.handlers, RPC.undo, { id: undoable.id });
    expect(u.payload.ok).toBe(true);
    expect(h.calls.find((c) => c.fn === "deleteMessage")?.args.slice(0, 2)).toEqual([CH.test, undoable.ref.messageId]);
    expect((await call(h.handlers, RPC.actions)).payload.actions.find((a: { id: string }) => a.id === undoable.id).undoneAt).not.toBeNull();

    const back = await call(h.handlers, RPC.featureGoLive, { feature: "greeting", live: false });
    expect(back.payload.features.greeting.live).toBe(false);
  });

  it("each feature's test exercises its own Discord path", async () => {
    const h = await readyInstall(["greeting", "moderation", "tickets", "campaigns"]);
    h.calls.length = 0;
    expect((await call(h.handlers, RPC.featureTest, { feature: "moderation" })).payload.test.ok).toBe(true);
    expect(h.calls.map((c) => c.fn)).toEqual(expect.arrayContaining(["sendMessage", "deleteMessage"]));
    expect(h.calls.some((c) => c.fn === "sendMessage" && c.args[0] === CH.modlog)).toBe(true);
    expect(h.calls.some((c) => c.fn === "timeoutMember" || c.fn === "banMember")).toBe(false);
    h.calls.length = 0;
    expect((await call(h.handlers, RPC.featureTest, { feature: "tickets" })).payload.test.ok).toBe(true);
    expect(h.calls.find((c) => c.fn === "createPrivateThread")?.args[0]).toBe(CH.support);
    expect((await call(h.handlers, RPC.featureTest, { feature: "campaigns" })).payload.test.ok).toBe(true);
    // Onboarding is off → its test reports what's missing instead of posting.
    const onb = await call(h.handlers, RPC.featureTest, { feature: "disclaimer" });
    expect(onb.payload.test.ok).toBe(false);
    expect(onb.payload.test.detail).toMatch(/trading channel/);
  });

  it("timeouts and bans from moderation show up as undoable actions", async () => {
    const h = await readyInstall();
    h.store.createModAction({ actor: "agent", targetId: "500000000000000009", targetName: "spammer", action: "timeout", rule: "scam", reason: "x", evidence: null, status: "done", approvalId: null, durationMs: 3_600_000, guildId: GUILD } as never);
    const a = (await call(h.handlers, RPC.actions)).payload.actions.find((x: { kind: string }) => x.kind === "remove_timeout");
    expect(a).toMatchObject({ source: "engine", ref: { userId: "500000000000000009" } });
    h.calls.length = 0;
    expect((await call(h.handlers, RPC.undo, { id: a.id })).payload.ok).toBe(true);
    expect(h.calls.find((c) => c.fn === "removeTimeout")?.args[0]).toBe("500000000000000009");
    expect((await call(h.handlers, RPC.actions)).payload.actions.find((x: { id: string }) => x.id === a.id).undoneAt).not.toBeNull();
  });
});

describe("setup helpers", () => {
  it("auto-detect maps channels and roles by name without overwriting choices", () => {
    const r = suggestMapping(
      { channelMap: { welcome: "keep" }, roleMap: {} },
      {
        channels: [
          { id: "a", name: "👋・welcome", type: 0 },
          { id: "b", name: "rules", type: 0 },
          { id: "c", name: "mod-logs", type: 0 },
          { id: "d", name: "open-a-ticket", type: 0 },
          { id: "e", name: "bot-test", type: 0 },
          { id: "f", name: "voice", type: 2 },
        ],
        roles: [
          { id: "r1", name: "Unverified", managed: false },
          { id: "r2", name: "Members", managed: false },
          { id: "r3", name: "Mods", managed: false },
          { id: "r4", name: "Some Bot", managed: true },
        ],
      },
    );
    expect(r.channelMap).toMatchObject({ welcome: "keep", "start-here": "b", "mod-log": "c", support: "d", test: "e" });
    expect(r.roleMap).toEqual({ unverified: "r1", verified: "r2", moderator: "r3" });
  });

  it("create missing channel: staff channels are private (everyone denied, bot + staff allowed) and get mapped", async () => {
    const h = await readyInstall();
    const r = await call(h.handlers, RPC.createChannel, { purpose: "mod-log" });
    expect(r.ok).toBe(true);
    const input = h.calls.find((c) => c.fn === "createChannel")!.args[0] as { name: string; overwrites: Array<{ id: string; type: number; allow?: string; deny?: string }> };
    expect(input.name).toBe("mod-log");
    expect(input.overwrites).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: GUILD, type: 0, deny: P.view.toString() }),
      expect.objectContaining({ id: BOT_ID, type: 1 }),
      expect.objectContaining({ id: "2003", type: 0 }),
    ]));
    expect(r.payload.settings.channelMap["mod-log"]).toBe(r.payload.channel.id);
    const role = await call(h.handlers, RPC.createRole, { purpose: "tester" });
    expect(role.payload.settings.roleMap.tester).toBe(role.payload.role.id);
    expect((await call(h.handlers, RPC.createChannel, { purpose: "nope" })).ok).toBe(false);
  });

  it("the check RPC saves its result for the dashboard", async () => {
    const h = await readyInstall();
    const r = await call(h.handlers, RPC.check);
    expect(r.payload.ok, JSON.stringify(r.payload.items.filter((i: { state: string }) => i.state !== "ok"))).toBe(true);
    expect(h.store.getSettings().lastCheck?.ok).toBe(true);
  });

  it("Discord connection off: the token and the switch go in one config write (one restart)", async () => {
    const h = newInstall(fakeDiscord(), { discordOn: false });
    const refused = await call(h.handlers, RPC.saveToken, { token: TOKEN });
    expect(refused.payload).toMatchObject({ saved: false, needsRestart: true });
    expect(h.config.writes).toHaveLength(0);
    const ok = await call(h.handlers, RPC.saveToken, { token: TOKEN, allowRestart: true });
    expect(ok.payload).toMatchObject({ saved: true, restarting: true });
    expect(h.config.writes).toHaveLength(1);
    expect(h.config.get().plugins.entries.discord.enabled).toBe(true);
    expect(h.config.get().channels.discord.accounts.community.intents.guildMembers).toBe(true);
    expect(JSON.stringify(ok.payload)).not.toContain(TOKEN);
  });

  it("enableDiscord asks for confirmation before the restarting write", async () => {
    const h = newInstall(fakeDiscord(), { discordOn: false });
    expect((await call(h.handlers, RPC.enableDiscord)).payload.needsConfirm).toBe(true);
    expect(h.config.writes).toHaveLength(0);
    expect((await call(h.handlers, RPC.enableDiscord, { confirm: true })).payload.restarting).toBe(true);
    expect(h.config.get().plugins.entries.discord.enabled).toBe(true);
  });

  it("Start test mode keeps the user's feature choices", async () => {
    const h = await readyInstall(["greeting"]);
    const f = h.store.getSettings().features!;
    expect(FEATURES.filter((x) => f[x].on)).toEqual(["greeting"]);
    expect(h.store.getSettings().mode).toBe("shadow");
  });

  it("Start test mode no longer needs the dry run, but needs what the features use", async () => {
    const h = newInstall();
    await call(h.handlers, RPC.saveToken, { token: TOKEN });
    await call(h.handlers, RPC.selectGuild, { guildId: GUILD });
    const blocked = await call(h.handlers, RPC.goLive, { mode: "shadow" });
    expect(blocked.payload.ok).toBe(false);
    expect(blocked.payload.blockers.join(" ")).toMatch(/Welcome/);
    expect(blocked.payload.blockers.join(" ")).not.toMatch(/dry run/);
  });
});
