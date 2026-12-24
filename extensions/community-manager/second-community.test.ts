/**
 * End-to-end: a SECOND, unrelated community configured through the same RPCs the setup wizard
 * and the Customize page call, via the real plugin entry point (index.ts register()) on a fake host.
 *
 *   "Riverbend Book Club" — its own bot account + token, its own server, channel names, role
 *   names, offers, welcome copy, rules, auto-reply and AI persona — next to an untouched first
 *   community ("Acme"). Discord is a per-token fake; nothing leaves the process.
 *
 * Set CM_PROOF_DIR to also write the saved config (secrets redacted) as proof artifacts.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { discordCommunity } from "../../src/discord/community-seam.js";
import register from "./index.js";
import { DEFAULT_COMMUNITY_ID, RPC } from "./src/contract.js";
import {
  ACME,
  fakeDiscord,
  fakeHost,
  redact,
  RIVER,
  RIVER_GREETING,
  RIVER_QUESTIONS,
  RIVER_WELCOME_DM,
  TOKEN_ACME,
  TOKEN_RIVER,
} from "./test-fixtures/second-community.js";

describe("a second, unrelated community configured end to end", () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "cm-second-community-"));
  const discord = fakeDiscord();
  const realRest = discordCommunity.rest;
  const host = fakeHost(stateDir);
  let riverId = "";

  beforeAll(() => {
    (discordCommunity as { rest: unknown }).rest = discord.rest;
    register(host.api as never);
    for (const s of host.services) s.start();
  });
  afterAll(() => {
    for (const s of host.services) s.stop();
    (discordCommunity as { rest: unknown }).rest = realRest;
    fs.rmSync(stateDir, { recursive: true, force: true });
  });

  it("the first community (Acme) is set up on its own bot", async () => {
    expect((await host.call(RPC.saveToken, { token: TOKEN_ACME })).payload.saved).toBe(true);
    expect((await host.call(RPC.selectGuild, { guildId: ACME.id })).ok).toBe(true);
    const st = await host.call(RPC.setupState);
    expect(st.payload.settings).toMatchObject({ guildId: ACME.id, guildName: "Acme Community", template: "generic" });
  });

  it("New community → separate bot account + a template, and it becomes the active one", async () => {
    const r = await host.call(RPC.communityCreate, { name: "Riverbend Book Club", template: "creator", accountId: "cm-riverbend-book-club" });
    expect(r.ok, JSON.stringify(r.error)).toBe(true);
    riverId = r.payload.community.id;
    expect(riverId).toBe("riverbend-book-club");
    expect(r.payload.community).toMatchObject({ active: true, template: "creator", guildId: null });
    const st = await host.call(RPC.setupState);
    // Fresh, neutral row: no server, no channels, no roles, nothing copied from Acme.
    expect(st.payload.settings).toMatchObject({ accountId: "cm-riverbend-book-club", guildId: null, channelMap: {}, roleMap: {}, mode: "setup" });
  });

  it("wizard steps 2–3: its own token, then its own server", async () => {
    const tok = await host.call(RPC.saveToken, { token: TOKEN_RIVER });
    expect(tok.payload).toMatchObject({ saved: true });
    expect(JSON.stringify(tok.payload)).not.toContain(TOKEN_RIVER);
    // Saved under the community's own Discord account; Acme's token is untouched.
    const accounts = host.config().channels.discord.accounts;
    expect(accounts["cm-riverbend-book-club"].token).toBe(TOKEN_RIVER);
    expect(Object.values(accounts).some((a: any) => a.token === TOKEN_ACME)).toBe(true);

    const guilds = await host.call(RPC.guilds);
    expect(guilds.payload.guilds.map((g: { id: string }) => g.id)).toEqual([RIVER.id]); // only this bot's server
    const sel = await host.call(RPC.selectGuild, { guildId: RIVER.id });
    expect(sel.payload.settings).toMatchObject({ guildId: RIVER.id, guildName: "Riverbend Book Club", memberCount: 214 });
    expect(host.config().bindings).toEqual(
      expect.arrayContaining([expect.objectContaining({ match: expect.objectContaining({ accountId: "cm-riverbend-book-club", guildId: RIVER.id }) })]),
    );
  });

  it("wizard step 4: choose features", async () => {
    const r = await host.call(RPC.saveFeatures, {
      features: { greeting: true, onboarding: true, moderation: true, tickets: true, campaigns: true, autoreplies: true, disclaimer: false, guide: false },
    });
    expect(r.ok, JSON.stringify(r.error)).toBe(true);
    expect(r.payload.features.greeting.on).toBe(true);
    expect(r.payload.features.disclaimer.on).toBe(false);
  });

  it("wizard step 5: channels and roles with this server's own names", async () => {
    const sug = await host.call(RPC.suggestMapping);
    expect(sug.ok, JSON.stringify(sug.error)).toBe(true);
    const save = await host.call(RPC.saveMapping, {
      channelMap: {
        "start-here": "5101",
        welcome: "5102",
        introductions: "5102",
        announcements: "5103",
        help: "5104",
        support: "5105",
        "onboarding-desk": "5106",
        "mod-log": "5107",
        test: "5108",
        staff: "5106",
      },
      roleMap: { unverified: "6001", verified: "6002", staff: "6003", moderator: "6004", tester: "6003", "interest-monthly-pick": "6005" },
      tradingChannelIds: [],
    });
    expect(save.ok, JSON.stringify(save.error)).toBe(true);
    expect(save.payload.issues).toEqual([]);
    expect(save.payload.settings.channelMap["start-here"]).toBe("5101");
    expect(save.payload.settings.roleMap.verified).toBe("6002");
  });

  it("Customize: offers, welcome text, greeting, rules, auto-reply, persona, permissions, structure", async () => {
    const cur = (await host.call(RPC.customization)).payload.customization;
    const r = await host.call(RPC.saveCustomization, {
      customization: {
        ...cur,
        offers: [
          { id: "monthly-pick", label: "Monthly pick", step: "Read this month's book and join the Sunday chat", channelId: "5109", link: "https://riverbend.example/this-month", roleKey: "interest-monthly-pick", keywords: ["book of the month", "this month"] },
          { id: "volunteer", label: "Volunteer", step: "Help run a meeting or pick a book", channelId: "5106", keywords: ["volunteer", "help out"] },
        ],
        routing: { defaultPrimary: "monthly-pick", defaultSecondary: "volunteer" },
        questions: RIVER_QUESTIONS,
        welcomeDm: RIVER_WELCOME_DM,
        greetingIntro: RIVER_GREETING,
        greetingLinks: [{ label: "Reading calendar", url: "https://riverbend.example/calendar" }],
        rules: { title: "Club rules", items: ["Be kind about other people's taste", "Mark spoilers with ||spoiler||", "No piracy links"], showInStartHere: true },
        autoResponses: [{ id: "meeting-time", triggers: ["when is the meeting"], reply: "We meet on the last Sunday of every month at 7 pm. See #club-news for the link.", channelIds: [], enabled: true, cooldownSeconds: 60 }],
        persona: { name: "Page", tone: "warm, bookish and brief", instructions: "Never spoil a book's ending. Suggest books only from the club's past picks.", language: "en" },
        permissions: { managerRoleIds: ["6003"], ticketRoleIds: ["6003", "6004"], agent: { moderate: true, post: true, dm: false } },
        structure: { channels: { "start-here": "club-rules", welcome: "say-hello", announcements: "club-news" }, roles: { verified: "Reader", unverified: "Newcomer", staff: "Librarian" } },
        disclaimer: "",
      },
    });
    expect(r.ok, JSON.stringify(r.error)).toBe(true);
    expect(r.payload.issues, JSON.stringify(r.payload.issues)).toEqual([]);
    const c = r.payload.customization;
    expect(c.offers.map((o: { id: string }) => o.id)).toEqual(["monthly-pick", "volunteer"]);
    expect(c.welcomeDm).toBe(RIVER_WELCOME_DM);
    expect(c.greetingIntro).toBe(RIVER_GREETING);
    expect(c.rules.title).toBe("Club rules");
    expect(c.persona.name).toBe("Page");
    expect(c.autoResponses[0].reply).toContain("last Sunday");
    expect(c.permissions.agent.dm).toBe(false);
    expect(c.template).toBe("creator"); // the template it started from; every field above is the club's own
    expect(c.questions.map((q: { id: string }) => q.id)).toEqual(["reader", "found"]);
  });

  it("wizard step 7: Check my setup passes for this server, then Start test mode", async () => {
    const chk = await host.call(RPC.check);
    expect(chk.ok, JSON.stringify(chk.error)).toBe(true);
    const fails = chk.payload.items.filter((i: { state: string }) => i.state === "fail");
    expect(fails, JSON.stringify(fails)).toEqual([]);
    expect(JSON.stringify(chk.payload)).not.toContain(TOKEN_RIVER);
    // Interest roles are named after the club's own next step, not an internal id.
    expect(chk.payload.items.map((i: { label: string }) => i.label)).toContain("Interest: Monthly pick → @Book Picker");
    const go = await host.call(RPC.goLive, { mode: "shadow" });
    expect(go.payload.ok, JSON.stringify(go.payload.blockers)).toBe(true);
  });

  it("wizard step 8: Send a test (greeting) posts this community's own copy, only in its test channel", async () => {
    const before = discord.calls.length;
    const t = await host.call(RPC.featureTest, { feature: "greeting" });
    expect(t.ok, JSON.stringify(t.error)).toBe(true);
    expect(t.payload.test.ok, JSON.stringify(t.payload.test)).toBe(true);
    const sent = discord.calls.slice(before).filter((c) => c.fn === "sendMessage");
    expect(sent.length).toBeGreaterThan(0);
    for (const c of sent) {
      expect(c.guild).toBe(RIVER.id);
      expect(c.args[0]).toBe("5108"); // bot-sandbox
    }
    expect(JSON.stringify(sent)).toContain("tell us the last book you loved");
    const live = await host.call(RPC.featureGoLive, { feature: "greeting", live: true });
    expect(live.payload.ok, JSON.stringify(live.payload.blockers)).toBe(true);
  });

  it("a real join on Riverbend greets with Riverbend's copy, only in Riverbend's channels (nothing reaches Acme)", async () => {
    const before = discord.calls.length;
    await discordCommunity.emit({ kind: "member_add", accountId: "cm-riverbend-book-club", guildId: RIVER.id, user: { id: "5550000000000000001", username: "maya" }, joinedAt: new Date().toISOString() });
    const posted = discord.calls.slice(before).filter((c) => c.fn === "sendMessage");
    expect(posted.length).toBeGreaterThan(0);
    expect(posted.every((c) => c.guild === RIVER.id)).toBe(true);
    expect(posted.some((c) => c.args[0] === "5102")).toBe(true); // say-hello
    expect(JSON.stringify(posted)).toContain("tell us the last book you loved");
    expect(JSON.stringify(posted)).not.toMatch(/acme/i);
  });

  it("keyword auto-reply uses the community's own rule", async () => {
    const before = discord.calls.length;
    const t = await host.call(RPC.featureTest, { feature: "autoreplies" });
    expect(t.payload.test.ok, JSON.stringify(t.payload.test)).toBe(true);
    const sent = discord.calls.slice(before).filter((c) => c.fn === "sendMessage");
    expect(JSON.stringify(sent)).toContain("last Sunday of every month");
  });

  it("the first community is untouched, and both are listed", async () => {
    const list = await host.call(RPC.communities);
    expect(list.payload.communities.map((c: { id: string; guildName: string | null }) => [c.id, c.guildName])).toEqual([
      [DEFAULT_COMMUNITY_ID, "Acme Community"],
      [riverId, "Riverbend Book Club"],
    ]);
    const acme = await host.call(RPC.setupState, { communityId: DEFAULT_COMMUNITY_ID });
    expect(acme.payload.settings).toMatchObject({ guildId: ACME.id, channelMap: {}, roleMap: {}, template: "generic" });
    expect(acme.payload.settings.welcomeDm).not.toBe(RIVER_WELCOME_DM);
    const acmeCustom = await host.call(RPC.customization, { communityId: DEFAULT_COMMUNITY_ID });
    expect(acmeCustom.payload.customization.persona.name).not.toBe("Page");
  });

  it("writes the saved config (secrets redacted) when CM_PROOF_DIR is set", async () => {
    const dir = process.env.CM_PROOF_DIR;
    const river = (await host.call(RPC.setupState, { communityId: riverId })).payload;
    const custom = (await host.call(RPC.customization, { communityId: riverId })).payload.customization;
    const registry = JSON.parse(fs.readFileSync(path.join(stateDir, "plugin-data", "community-manager", "communities.json"), "utf8"));
    const core = redact(host.config());
    const out = {
      communities: registry,
      riverbend: {
        settings: redact({ ...river.settings, lastCheck: river.settings.lastCheck ? { ok: river.settings.lastCheck.ok, at: river.settings.lastCheck.at, items: `${river.settings.lastCheck.items?.length ?? 0} items` } : null }),
        customization: redact(custom),
        status: redact(river.status),
      },
      coreConfigDiscord: { channels: core.channels, bindings: core.bindings, plugins: core.plugins },
    };
    const text = JSON.stringify(out, null, 2);
    expect(text).not.toContain(TOKEN_RIVER);
    expect(text).not.toContain(TOKEN_ACME);
    if (dir) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "riverbend-saved-config.redacted.json"), `${text}\n`);
    }
  });
});
