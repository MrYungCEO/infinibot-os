/**
 * 1:1 guide threads: criteria, guards, routing and the Discord calls (mocked REST — nothing
 * here ever reaches Discord).
 */
import { describe, expect, it } from "vitest";

import { ApprovalGate, type ApprovalsLike } from "./src/approval-gate.js";
import { RPC, RPC_SCOPES, type GuideSettings, type Settings } from "./src/contract.js";
import { defaultGuideSettings, defaultSettings } from "./src/defaults.js";
import { CommunityEngine, type DiscordPort } from "./src/engine.js";
import {
  cleanAiReply,
  detectMessageTrigger,
  guideVocab,
  evaluateGuideGuards,
  guideQuestionsLeft,
  guideRouteText,
  guideSummary,
  normalizeGuideSettings,
  StuckTracker,
  wantsHuman,
  wantsStop,
  type GuideGuardInput,
} from "./src/guide.js";
import { routeOffer } from "./src/routing.js";
import { createCommunityHandlers } from "./src/rpc.js";
import { CommunityStore } from "./src/store.js";
import { sampleFunnel } from "./test-fixtures/sample-funnel.js";
import { TEMPLATES } from "./src/templates.js";

/** The sample funnel with links on its offers (CTAs carry them). */
function sampleFunnelWithLinks() {
  const f = sampleFunnel();
  const links: Record<string, string> = { app: "https://app.example.test", academy: "https://academy.example.test" };
  return { ...f, offers: f.offers!.map((o) => ({ ...o, link: links[o.id] ?? null })) };
}
/** The sample community's own phrases for the guide criteria. */
const SAMPLE_GUIDE_WORDS = { gatedKeywords: ["prop firm", "funding"], qualifiedKeywords: ["got funded", "passed my challenge"] };
function sampleSettings(): Settings {
  const d = defaultSettings();
  return {
    ...d,
    ...sampleFunnelWithLinks(),
    compliance: { ...d.compliance, disclaimer: TEMPLATES.trading.disclaimer },
    moderation: { ...d.moderation, financialClaims: true },
    guide: { ...d.guide!, ...SAMPLE_GUIDE_WORDS },
  };
}

/**
 * The fixtures are an invented community ("Acme", see test-fixtures/sample-funnel.ts): a settings row saved before the
 * plugin went standalone, so it goes through the migration (account "acme", original greeting).
 * New installs default to account "community" and generic copy (see standalone.test.ts).
 */
function sampleStore(): CommunityStore {
  const st = new CommunityStore(":memory:");
  st.db.prepare("INSERT INTO cm_settings (k, v, updated_at) VALUES ('settings', ?, ?)").run(JSON.stringify({ accountId: "acme", mode: "setup", setupStep: 1, version: 1, ...sampleFunnelWithLinks(), moderation: { preset: "strict", minAccountAgeDays: 30, raidJoinsPerMinute: 6, blockInvites: true, extraBannedClaims: [], extraScamDomains: [], financialClaims: true } }), Date.now());
  return st;
}

const TOKEN = [btoa("1400000000000000000").replace(/=+$/, ""), "x".repeat(6), "x".repeat(38)].join(".");
const GUILD = "900000000000000001";
const GUIDE_CH = "1010";
const STAFF_CH = "1011";
const HELP_CH = "1012";
const GENERAL = "1013";
const TEST_ROLE = "3001";
const STAFF_ROLE = "3002";
const MEMBER = "700000000000000001";
const OTHER = "700000000000000002";

type Call = { fn: string; args: unknown[] };

/** Recording fake of the Discord REST port: threads get ids, getMember returns configured roles. */
function fakeRest(roles: Record<string, string[]> = {}, fail: Partial<Record<string, Error>> = {}) {
  const calls: Call[] = [];
  let n = 0;
  const rest = new Proxy({} as DiscordPort, {
    get: (_t, prop: string) => {
      if (prop === "formatModLogEmbed") return (action: string) => ({ embed: { title: action } });
      return async (...args: unknown[]) => {
        calls.push({ fn: prop, args: args.slice(1) });
        n += 1;
        if (fail[prop]) throw fail[prop];
        if (prop === "createPrivateThread") return { id: `thread-${n}`, name: String(args[2] ?? "") };
        if (prop === "sendMessage" || prop === "sendDM") return { id: `msg-${n}`, channelId: String(args[1] ?? "") };
        if (prop === "getMember") {
          const id = String(args[1]);
          return roles[id] ? { id, username: id, discriminator: "0", nick: null, roles: roles[id], joinedAt: "", avatar: null } : null;
        }
        return undefined;
      };
    },
  });
  return { rest, calls };
}

const approvals: ApprovalsLike = { create: () => ({ id: "ap", status: "pending" }), get: () => null, onEvent: () => () => {} };

function setup(opts: { guide?: Partial<GuideSettings>; settings?: Partial<Settings>; roles?: Record<string, string[]>; llm?: (s: string, u: string) => Promise<string>; fail?: Partial<Record<string, Error>> } = {}) {
  const store = sampleStore();
  const s = store.saveSettings({
    guildId: GUILD,
    guildName: "Acme",
    mode: "live",
    channelMap: { "start-here": "1001", support: "1002", "onboarding-desk": "1003", "mod-log": "1004", announcements: "1005", guide: GUIDE_CH, staff: STAFF_CH, help: HELP_CH },
    roleMap: { unverified: "2001", verified: "2002", "interest-premium": "2003", "interest-app": "2004", "interest-academy": "2005", staff: STAFF_ROLE },
    compliance: { ...store.getSettings().compliance, tradingChannelIds: ["1009"] },
    guide: { ...defaultGuideSettings(), mode: "test", testRoleId: TEST_ROLE, ...SAMPLE_GUIDE_WORDS, ...opts.guide },
    ...opts.settings,
  });
  const { rest, calls } = fakeRest(opts.roles ?? { [MEMBER]: [TEST_ROLE] }, opts.fail);
  const alerts: string[] = [];
  const engine = new CommunityEngine({
    store,
    rest,
    gate: new ApprovalGate(approvals),
    token: () => TOKEN,
    alertOwner: async (a) => void alerts.push(a.title),
    snowflakeToMs: () => Date.now() - 365 * 86_400_000,
    dmPacingMs: [0, 0],
    guideLlm: opts.llm ?? null,
  });
  return { store, engine, calls, alerts, s };
}

const msg = (content: string, author = MEMBER, channelId = GENERAL, memberRoleIds?: string[]) => ({
  kind: "message" as const,
  accountId: "acme",
  guildId: GUILD,
  channelId,
  messageId: `m-${Math.random()}`,
  author: { id: author, username: author === MEMBER ? "neo" : "other" },
  content,
  ...(memberRoleIds ? { memberRoleIds } : {}),
});
const press = (customId: string, values: string[] = [], user = MEMBER) => ({
  kind: "component" as const,
  accountId: "acme",
  guildId: GUILD,
  channelId: "thread-1",
  user: { id: user, username: user === MEMBER ? "neo" : "other" },
  customId,
  values,
});
const threadsOpened = (calls: Call[]) => calls.filter((c) => c.fn === "createPrivateThread");
const sentTo = (calls: Call[], ch: string) => calls.filter((c) => c.fn === "sendMessage" && c.args[0] === ch);

function guardInput(patch: Partial<GuideGuardInput> = {}, guide: Partial<GuideSettings> = {}): GuideGuardInput {
  const s = sampleSettings();
  return {
    settings: { ...s, channelMap: { guide: GUIDE_CH, staff: STAFF_CH }, roleMap: { staff: STAFF_ROLE }, compliance: { ...s.compliance, tradingChannelIds: ["1009"] }, guide: { ...defaultGuideSettings(), mode: "on", ...guide } },
    trigger: "help-request",
    member: { id: MEMBER },
    roleIds: [],
    channelId: GENERAL,
    teamIds: new Set(),
    prefs: { optedOutAt: null, lastOpenedAt: null, threadsTotal: 0 },
    openSession: false,
    humanThread: false,
    threadsLast24h: 0,
    now: Date.now(),
    ...patch,
  };
}

// ── criteria ─────────────────────────────────────────────────────────────

describe("guide criteria", () => {
  const all = defaultGuideSettings().triggers;
  const vocab = guideVocab({ ...sampleFunnelWithLinks(), guide: { ...defaultGuideSettings(), ...SAMPLE_GUIDE_WORDS } });
  const detect = (t: string, tr: GuideSettings["triggers"]) => detectMessageTrigger(t, tr, vocab);

  it("detects help / how-to, buying intent, trading / funding and qualified signals; plain chat is nothing", () => {
    expect(detect("how do I install the plugins?", all)?.trigger).toBe("help-request");
    expect(detect("how do I connect a model? it's not working", all)?.trigger).toBe("help-request");
    expect(detect("how much is the pro plan for Acme App?", all)?.trigger).toBe("buying-intent");
    expect(detect("where do I buy plugins", all)?.trigger).toBe("buying-intent");
    expect(detect("how do I join the premium desk?", all)?.trigger).toBe("trading-intent");
    expect(detect("anyone know a good prop firm for funding?", all)?.trigger).toBe("trading-intent");
    expect(detect("just got funded!! passed my challenge", all)?.trigger).toBe("qualified-signal");
    expect(detect("I just bought the pro plan", all)?.trigger).toBe("qualified-signal");
    expect(detect("gm everyone, great live yesterday", all)).toBeNull();
    expect(detect("lol trading is wild", all)).toBeNull(); // no question / intent
    expect(detect("", all)).toBeNull();
  });

  it("switched-off triggers never fire", () => {
    const off = { ...all, "buying-intent": false, "help-request": false };
    expect(detect("how much is the pro plan for Acme App?", off)).toBeNull();
    expect(detect("how do I connect a model?", off)).toBeNull();
  });

  it("stuck = same member asks twice inside the window with no reply from anyone else", () => {
    const t = new StuckTracker();
    const w = 30 * 60_000;
    expect(t.note("c", MEMBER, "anyone know when the next live is?", 0, w)).toBe(false);
    expect(t.note("c", MEMBER, "hello? when is the live?", 60_000, w)).toBe(true);
    // Somebody answered in between → not stuck.
    expect(t.note("c", MEMBER, "when is the live?", 0, w)).toBe(false);
    expect(t.note("c", OTHER, "tonight at 8", 10_000, w)).toBe(false);
    expect(t.note("c", MEMBER, "when is the live?", 20_000, w)).toBe(false);
    // Outside the window → starts over.
    const t2 = new StuckTracker();
    expect(t2.note("c", MEMBER, "when is the live?", 0, w)).toBe(false);
    expect(t2.note("c", MEMBER, "when is the live?", w + 1, w)).toBe(false);
  });

  it("human / stop phrases", () => {
    expect(wantsHuman("can I talk to a real person")).toBe(true);
    expect(wantsHuman("thanks that helps")).toBe(false);
    expect(wantsStop("stop")).toBe(true);
    expect(wantsStop("stop guiding me please")).toBe(true);
    expect(wantsStop("how do I stop a running agent?")).toBe(false);
  });
});

// ── guards ───────────────────────────────────────────────────────────────

describe("guide guards", () => {
  it("defaults are OFF (nothing reaches members until the owner turns it on)", () => {
    expect(defaultGuideSettings().mode).toBe("off");
    expect(defaultSettings().guide?.mode).toBe("off");
    expect(evaluateGuideGuards(guardInput({}, { mode: "off" }))).toMatchObject({ open: false, reason: "guide is off" });
    // A stored row from before this feature has no guide key → still off.
    const store = new CommunityStore(":memory:");
    store.db.prepare("INSERT INTO cm_settings (k, v, updated_at) VALUES ('settings', ?, 0)").run(JSON.stringify({ mode: "live", guildId: GUILD }));
    expect(store.getSettings().guide?.mode).toBe("off");
  });

  it("opens when every guard passes", () => {
    expect(evaluateGuideGuards(guardInput())).toEqual({ open: true, reason: "ok", trigger: "help-request" });
  });

  it("each guard blocks with its own reason", () => {
    const cases: Array<[Partial<GuideGuardInput>, Partial<GuideSettings>, RegExp]> = [
      [{}, { triggers: { ...defaultGuideSettings().triggers, "help-request": false } }, /switched off/],
      [{ member: { id: MEMBER, bot: true } }, {}, /bots/],
      [{ teamIds: new Set([MEMBER]) }, {}, /staff \(team/],
      [{ roleIds: [STAFF_ROLE] }, {}, /staff role/],
      [{ roleIds: ["50005"] }, { staffRoleIds: ["50005"] }, /staff role/],
      [{}, { mode: "test", testRoleId: TEST_ROLE }, /test mode/],
      [{ roleIds: ["90009"] }, { denyRoleIds: ["90009"] }, /deny-listed role/],
      [{ roleIds: [] }, { allowRoleIds: ["80008"] }, /none of the allowlisted roles/],
      [{ roleIds: null }, { allowRoleIds: ["80008"] }, /roles unknown/],
      [{ channelId: STAFF_CH }, {}, /never triggers/],
      [{ channelId: "70007" }, { denyChannelIds: ["70007"] }, /never triggers/],
      [{ channelId: "1009" }, {}, /trading channel/],
      [{ channelId: "60006" }, { allowChannelIds: ["50005"] }, /allowlist/],
      [{ prefs: { optedOutAt: 1, lastOpenedAt: null, threadsTotal: 0 } }, {}, /opted out/],
      [{ humanThread: true }, {}, /human staff thread/],
      [{ openSession: true }, {}, /already open/],
      [{ prefs: { optedOutAt: null, lastOpenedAt: null, threadsTotal: 3 } }, {}, /already had 3/],
      [{ prefs: { optedOutAt: null, lastOpenedAt: Date.now() - 3_600_000, threadsTotal: 1 } }, {}, /cooldown/],
      [{ threadsLast24h: 25 }, {}, /daily/],
      [{ trigger: "intake-complete", score: 10 }, { minIntakeScore: 30 }, /below 30/],
    ];
    for (const [patch, guide, re] of cases) {
      const d = evaluateGuideGuards(guardInput(patch, guide));
      expect(d.open, `${re}`).toBe(false);
      expect(d.reason).toMatch(re);
    }
    // No guide / help / start-here channel mapped.
    const noCh = guardInput();
    noCh.settings = { ...noCh.settings, channelMap: {} };
    expect(evaluateGuideGuards(noCh).reason).toMatch(/no guide channel/);
  });

  it("staff test mode: only the test role or listed ids", () => {
    expect(evaluateGuideGuards(guardInput({ roleIds: [TEST_ROLE] }, { mode: "test", testRoleId: TEST_ROLE })).open).toBe(true);
    expect(evaluateGuideGuards(guardInput({ roleIds: [] }, { mode: "test", testUserIds: [MEMBER] })).open).toBe(true);
    expect(evaluateGuideGuards(guardInput({ roleIds: [] }, { mode: "test", testRoleId: TEST_ROLE })).open).toBe(false);
  });

  it("manual skips channel rules, cooldown and caps — never opt-out, staff or an existing thread", () => {
    const busy = { prefs: { optedOutAt: null, lastOpenedAt: Date.now(), threadsTotal: 9 }, threadsLast24h: 999, channelId: STAFF_CH };
    expect(evaluateGuideGuards(guardInput({ ...busy, trigger: "manual" })).open).toBe(true);
    expect(evaluateGuideGuards(guardInput({ ...busy, trigger: "manual", prefs: { ...busy.prefs, optedOutAt: 1 } })).reason).toMatch(/opted out/);
    expect(evaluateGuideGuards(guardInput({ trigger: "manual", humanThread: true })).reason).toMatch(/human/);
    expect(evaluateGuideGuards(guardInput({ trigger: "manual", teamIds: new Set([MEMBER]) })).reason).toMatch(/staff/);
  });

  it("settings normalise: junk dropped, numbers clamped, ids validated", () => {
    const g = normalizeGuideSettings({ mode: "yolo", cooldownHours: -5, maxThreadsPerDay: 1e9, autoArchiveMinutes: 33, testRoleId: "abc", testUserIds: ["123", "x", "123"], triggers: { stuck: false, bogus: true }, token: "nope" });
    expect(g.mode).toBe("off");
    expect(g.cooldownHours).toBe(1);
    expect(g.maxThreadsPerDay).toBe(500);
    expect(g.autoArchiveMinutes).toBe(1440);
    expect(g.testRoleId).toBeNull();
    expect(g.testUserIds).toEqual(["123"]);
    expect(g.triggers.stuck).toBe(false);
    expect(g.triggers["help-request"]).toBe(true);
    expect(Object.keys(g)).not.toContain("token");
  });
});

// ── routing copy ─────────────────────────────────────────────────────────

describe("guide routing", () => {
  const s = sampleSettings();
  it("asks the interest question first, then the gated offer's questions only for interest in it", () => {
    expect(guideQuestionsLeft(s.questions, {}, false, s).map((q) => q.id)).toEqual(["goal"]);
    expect(guideQuestionsLeft(s.questions, { goal: "ai" }, false, s)).toEqual([]);
    expect(guideQuestionsLeft(s.questions, { goal: "trading" }, false, s).map((q) => q.id)).toEqual(["trading", "age"]);
    expect(guideQuestionsLeft(s.questions, {}, true, s).map((q) => q.id)).toEqual(["goal", "trading", "age"]);
  });

  it("route text always names an offer + link; minors and unfunded get the fallback, never the gated offer", () => {
    const minor = routeOffer(s.questions, { goal: "trading", trading: "active", age: "no" }, s);
    expect(minor.primaryOffer).toBe("academy");
    expect(guideRouteText(minor, [], s)).toMatch(/needs a minimum age first/);
    const unfunded = routeOffer(s.questions, { goal: "trading", trading: "learning-no-capital", age: "yes" }, s);
    expect(unfunded.primaryOffer).toBe("academy");
    expect(guideRouteText(unfunded, [], s)).toMatch(/needs a few requirements first/);
    const ok = routeOffer(s.questions, { goal: "trading", trading: "active", age: "yes" }, s);
    expect(ok.primaryOffer).toBe("premium");
    expect(guideRouteText(ok, ["Interest: Premium Desk"], s)).toMatch(/-# Risk disclaimer: Trading involves/);
    const none = routeOffer(s.questions, {}, s);
    expect(guideRouteText(none, [], s)).toMatch(/Acme App/);
  });

  it("AI replies lose @everyone, role pings and the hand-off token", () => {
    expect(cleanAiReply("hi @everyone <@&123> [HANDOFF]")).toEqual({ text: "hi @​everyone", handoff: true });
  });

  it("summary carries trigger, route, roles, counts and hand-off", () => {
    const out = guideSummary(
      { memberId: MEMBER, username: "neo", trigger: "stuck", triggerDetail: "when is the live", primaryOffer: "app", secondaryOffer: "academy-tools", routeReason: "interest", rolesGranted: ["Interest: Acme App"], aiTurns: 2, memberMessages: 3, humanJoined: false, handoffReason: "member asked for a human", threadId: "t1", createdAt: 0 },
      [{ role: "member", text: "can I talk to a human" }],
      "member is sorted",
      120_000,
      s,
    );
    expect(out).toMatch(/Stuck/);
    expect(out).toMatch(/Acme App → Academy Tools/);
    expect(out).toMatch(/Interest: Acme App/);
    expect(out).toMatch(/member 3 · AI replies 2/);
    expect(out).toMatch(/member asked for a human/);
  });
});

// ── engine + mocked Discord REST ─────────────────────────────────────────

describe("guide threads end to end (mocked Discord)", () => {
  it("guide OFF (the default): a help question opens nothing", async () => {
    const { engine, calls } = setup({ guide: { mode: "off" } });
    await engine.handleEvent(msg("how do I connect a model?", MEMBER, GENERAL, [TEST_ROLE]));
    expect(threadsOpened(calls)).toHaveLength(0);
    expect(calls.filter((c) => c.fn === "getMember")).toHaveLength(0);
  });

  it("staff test mode: the test-role member gets a private thread (member added, welcome + qualify menu); others don't", async () => {
    const { engine, calls, store } = setup();
    await engine.handleEvent(msg("how do I connect a model?", OTHER, GENERAL, []));
    expect(threadsOpened(calls)).toHaveLength(0);
    await engine.handleEvent(msg("how do I connect a model?", MEMBER, GENERAL, [TEST_ROLE]));
    const [open] = threadsOpened(calls);
    expect(open?.args).toEqual([GUIDE_CH, "Guide · neo", { autoArchiveMinutes: 1440 }]);
    expect(calls.find((c) => c.fn === "addThreadMember")?.args).toEqual(["thread-1", MEMBER]);
    const [welcome] = sentTo(calls, "thread-1");
    const text = String(welcome?.args[1]);
    expect(text).toMatch(/private 1:1 space/);
    expect(text).toMatch(/Your #1 goal/);
    const opts = welcome?.args[2] as { components: Array<{ components: Array<{ custom_id: string }> }>; allowedMentions: unknown };
    expect(opts.allowedMentions).toEqual({ users: [MEMBER], roles: [] });
    expect(opts.components[0]!.components[0]!.custom_id).toMatch(/^cmsel:g=guide_[a-z0-9]+;q=goal$/);
    expect(opts.components[1]!.components.map((b) => b.custom_id.split("c=")[1])).toEqual(["human", "done", "stop"]);
    const session = store.listGuideSessions({ open: true })[0]!;
    expect(session).toMatchObject({ memberId: MEMBER, trigger: "help-request", state: "qualifying", threadId: "thread-1" });
    // Per-user state: a second question does not open a second thread.
    await engine.handleEvent(msg("how do I install plugins?", MEMBER, GENERAL, [TEST_ROLE]));
    expect(threadsOpened(calls)).toHaveLength(1);
  });

  it("roles come from REST when the event has none (cached)", async () => {
    const { engine, calls } = setup({ roles: { [MEMBER]: [TEST_ROLE] } });
    await engine.handleEvent(msg("how do I connect a model?"));
    expect(calls.filter((c) => c.fn === "getMember")).toHaveLength(1);
    expect(threadsOpened(calls)).toHaveLength(1);
  });

  it("Shadow logs only; Shadow + liveModules ['guide'] acts", async () => {
    const shadow = setup({ settings: { mode: "shadow" } });
    await shadow.engine.handleEvent(msg("how do I connect a model?", MEMBER, GENERAL, [TEST_ROLE]));
    expect(threadsOpened(shadow.calls)).toHaveLength(0);
    expect(shadow.store.listActivity({ limit: 20 }).some((a) => a.dry && /would open a private 1:1 guide thread for @neo/.test(a.text))).toBe(true);
    const live = setup({ settings: { mode: "shadow", liveModules: ["guide"] } });
    await live.engine.handleEvent(msg("how do I connect a model?", MEMBER, GENERAL, [TEST_ROLE]));
    expect(threadsOpened(live.calls)).toHaveLength(1);
    const paused = setup({ settings: { paused: true } });
    await paused.engine.handleEvent(msg("how do I connect a model?", MEMBER, GENERAL, [TEST_ROLE]));
    expect(threadsOpened(paused.calls)).toHaveLength(0);
  });

  it("qualify in the thread: qualified trader → Premium Desk + its role + lead; under-18 → the fallback, no premium role", async () => {
    for (const [age, want, pulseRole] of [["yes", /Premium Desk/, true], ["no", /Learn free at Acme Academy/, false]] as const) {
      const { engine, calls, store } = setup();
      await engine.handleEvent(msg("how do I join the premium desk?", MEMBER, GENERAL, [TEST_ROLE]));
      const sid = store.listGuideSessions({ open: true })[0]!.id;
      const r1 = await engine.handleEvent(press(`cmsel:g=${sid};q=goal`, ["trading"]));
      expect(r1?.content).toMatch(/Trading: where are you/);
      expect(r1?.ephemeral).toBe(false);
      const r2 = await engine.handleEvent(press(`cmsel:g=${sid};q=trading`, ["active"]));
      expect(r2?.content).toMatch(/18 or older/);
      const r3 = await engine.handleEvent(press(`cmsel:g=${sid};q=age`, [age]));
      expect(r3?.content).toMatch(want);
      expect(r3?.content).toMatch(/Your best next step/);
      const roleCalls = calls.filter((c) => c.fn === "assignRole").map((c) => c.args[1]);
      expect(roleCalls.includes("2003")).toBe(pulseRole);
      const lead = store.latestLeadFor(GUILD, MEMBER)!;
      expect(lead.primaryOffer).toBe(pulseRole ? "premium" : "academy");
      expect(lead.threadId).toBe("thread-1");
      expect(store.getGuideSession(sid)!.state).toBe("routed");
    }
  });

  it("someone else can't answer or press the member's buttons; staff can close", async () => {
    const { engine, store, calls } = setup({ roles: { [MEMBER]: [TEST_ROLE], [OTHER]: [STAFF_ROLE] } });
    await engine.handleEvent(msg("how do I connect a model?", MEMBER, GENERAL, [TEST_ROLE]));
    const sid = store.listGuideSessions({ open: true })[0]!.id;
    expect((await engine.handleEvent(press(`cmsel:g=${sid};q=goal`, ["ai"], "700000000000000099")))?.content).toMatch(/Only the member/);
    expect((await engine.handleEvent(press(`cm:a=g;s=${sid};c=human`, [], "700000000000000099")))?.content).toMatch(/belong to the member/);
    expect((await engine.handleEvent(press(`cm:a=g;s=${sid};c=done`, [], OTHER)))?.content).toMatch(/Closing/);
    await engine.guide.settle();
    expect(store.getGuideSession(sid)!.state).toBe("closed");
    expect(calls.some((c) => c.fn === "archiveThread" && c.args[0] === "thread-1")).toBe(true);
  });

  it("finished onboarding → guide thread routed straight away (no questions left) with the entitled role", async () => {
    const { engine, calls, store } = setup();
    const user = { id: MEMBER, username: "neo" };
    await engine.handleEvent({ kind: "component", accountId: "acme", guildId: GUILD, channelId: "1001", user, customId: "cm:a=verify", values: [], memberRoleIds: [TEST_ROLE] });
    const answers: Record<string, string> = { goal: "ai", now: "business", budget: "200+", trading: "never", age: "yes" };
    for (const [q, v] of Object.entries(answers)) {
      await engine.handleEvent({ kind: "component", accountId: "acme", guildId: GUILD, channelId: "1001", user, customId: `cmsel:q=${q}`, values: [v] });
    }
    const guide = threadsOpened(calls).find((c) => c.args[0] === GUIDE_CH);
    expect(guide).toBeTruthy();
    const session = store.listGuideSessions({ open: true })[0]!;
    expect(session).toMatchObject({ trigger: "intake-complete", state: "routed", primaryOffer: "app" });
    const welcome = sentTo(calls, session.threadId!).at(-1)!;
    expect(String(welcome.args[1])).toMatch(/Your best next step: Acme App/);
    expect(String(welcome.args[1])).toMatch(/https:\/\/app\.example\.test/);
  });

  it("guards in the engine: team member, open ticket, opt-out, cooldown, daily cap", async () => {
    const team = setup();
    team.store.saveTeam([{ discordId: MEMBER, name: "Neo", role: "onboarder", offers: [], active: true }]);
    await team.engine.handleEvent(msg("how do I connect a model?", MEMBER, GENERAL, [TEST_ROLE]));
    expect(threadsOpened(team.calls)).toHaveLength(0);

    const ticket = setup();
    ticket.store.createTicket({ guildId: GUILD, memberId: MEMBER, username: "neo", category: "general", threadId: "t-9", state: "open" });
    await ticket.engine.handleEvent(msg("how do I connect a model?", MEMBER, GENERAL, [TEST_ROLE]));
    expect(threadsOpened(ticket.calls)).toHaveLength(0);

    // Stop → opt-out: closed + archived, never again.
    const stop = setup();
    await stop.engine.handleEvent(msg("how do I connect a model?", MEMBER, GENERAL, [TEST_ROLE]));
    const sid = stop.store.listGuideSessions({ open: true })[0]!.id;
    await stop.engine.handleEvent(press(`cm:a=g;s=${sid};c=stop`));
    await stop.engine.guide.settle();
    expect(stop.store.getGuideSession(sid)!.state).toBe("closed");
    expect(stop.store.guidePrefs(GUILD, MEMBER).optedOutAt).not.toBeNull();
    await stop.engine.handleEvent(msg("how do I install plugins?", MEMBER, GENERAL, [TEST_ROLE]));
    expect(threadsOpened(stop.calls)).toHaveLength(1);

    // Done → closed; a new trigger inside the cooldown opens nothing.
    const cool = setup();
    await cool.engine.handleEvent(msg("how do I connect a model?", MEMBER, GENERAL, [TEST_ROLE]));
    await cool.engine.handleEvent(press(`cm:a=g;s=${cool.store.listGuideSessions({ open: true })[0]!.id};c=done`));
    await cool.engine.guide.settle();
    await cool.engine.handleEvent(msg("how do I install plugins?", MEMBER, GENERAL, [TEST_ROLE]));
    expect(threadsOpened(cool.calls)).toHaveLength(1);

    const cap = setup({ guide: { mode: "on", maxThreadsPerDay: 1 }, roles: {} });
    await cap.engine.handleEvent(msg("how do I connect a model?", MEMBER, GENERAL, []));
    await cap.engine.handleEvent(msg("how do I connect a model?", OTHER, GENERAL, []));
    expect(threadsOpened(cap.calls)).toHaveLength(1);
  });

  it("stuck: asked twice with no reply → thread with the stuck trigger", async () => {
    const { engine, calls, store } = setup();
    await engine.handleEvent(msg("anyone know when the next live is?", MEMBER, GENERAL, [TEST_ROLE]));
    expect(threadsOpened(calls)).toHaveLength(0);
    await engine.handleEvent(msg("hello?? when is the live?", MEMBER, GENERAL, [TEST_ROLE]));
    expect(threadsOpened(calls)).toHaveLength(1);
    expect(store.listGuideSessions({ open: true })[0]!.trigger).toBe("stuck");
  });

  it("hand-off on request: staff role pinged (roles allowed only for that), owner alerted, AI then stays quiet", async () => {
    let llmCalls = 0;
    const { engine, calls, store, alerts } = setup({ llm: async () => (llmCalls++, "Sure — start free here: https://infinibotos.com") });
    await engine.handleEvent(msg("how do I connect a model?", MEMBER, GENERAL, [TEST_ROLE]));
    await engine.handleEvent(msg("can I talk to a real person?", MEMBER, "thread-1"));
    const handoff = sentTo(calls, "thread-1").at(-1)!;
    expect(String(handoff.args[1])).toContain(`<@&${STAFF_ROLE}>`);
    expect((handoff.args[2] as { allowedMentions: unknown }).allowedMentions).toEqual({ users: [MEMBER], roles: [STAFF_ROLE] });
    expect(alerts.some((a) => /hand-off: @neo/.test(a))).toBe(true);
    expect(store.listGuideSessions({ open: true })[0]!.state).toBe("handoff");
    const before = sentTo(calls, "thread-1").length;
    await engine.handleEvent(msg("ok thanks, anything else?", MEMBER, "thread-1"));
    expect(sentTo(calls, "thread-1").length).toBe(before);
    expect(llmCalls).toBe(0);
  });

  it("AI replies: sent with buttons; a banned claim is never sent and hands off; staff joining silences the AI", async () => {
    let reply = "Start with Acme App free: https://app.example.test — then grab tools at Acme Academy.";
    const { engine, calls, store } = setup({ llm: async () => reply });
    await engine.handleEvent(msg("how do I connect a model?", MEMBER, GENERAL, [TEST_ROLE]));
    await engine.handleEvent(msg("what should I do first?", MEMBER, "thread-1"));
    expect(String(sentTo(calls, "thread-1").at(-1)!.args[1])).toMatch(/Start with Acme App free/);
    expect(store.listGuideSessions({ open: true })[0]!.aiTurns).toBe(1);

    reply = "This strategy is guaranteed profit, risk-free.";
    await engine.handleEvent(msg("is gold desk worth it?", MEMBER, "thread-1"));
    const texts = sentTo(calls, "thread-1").map((c) => String(c.args[1]));
    expect(texts.some((t) => /guaranteed profit/i.test(t))).toBe(false);
    expect(store.listGuideSessions({ open: true })[0]!).toMatchObject({ state: "handoff", handoffReason: "AI reply blocked by the compliance filter" });

    const quiet = setup({ llm: async () => "hello" });
    await quiet.engine.handleEvent(msg("how do I connect a model?", MEMBER, GENERAL, [TEST_ROLE]));
    await quiet.engine.handleEvent(msg("I've got this one", OTHER, "thread-1"));
    const n = sentTo(quiet.calls, "thread-1").length;
    await quiet.engine.handleEvent(msg("thanks!", MEMBER, "thread-1"));
    expect(sentTo(quiet.calls, "thread-1").length).toBe(n);
    expect(quiet.store.listGuideSessions({ open: true })[0]!.humanJoined).toBe(true);
  });

  it("AI off → fixed reply; reply limit → hand-off", async () => {
    const { engine, calls, store } = setup({ guide: { aiReplies: false, maxAiTurns: 1 } });
    await engine.handleEvent(msg("how do I connect a model?", MEMBER, GENERAL, [TEST_ROLE]));
    await engine.handleEvent(msg("hmm ok", MEMBER, "thread-1"));
    expect(String(sentTo(calls, "thread-1").at(-1)!.args[1])).toMatch(/Pick an option in the menu above/);
    await engine.handleEvent(msg("and then?", MEMBER, "thread-1"));
    expect(store.listGuideSessions({ open: true })[0]!.handoffReason).toMatch(/reply limit/);
  });

  it("button presses answer at once; slow close work (AI gist) runs after the reply", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const llm = async (system: string) => (system.startsWith("Summarise") ? (await gate, "member wanted setup help") : "Start free: https://infinibotos.com");
    const { engine, store, calls } = setup({ llm });
    await engine.handleEvent(msg("how do I connect a model?", MEMBER, GENERAL, [TEST_ROLE]));
    await engine.handleEvent(msg("what first?", MEMBER, "thread-1"));
    const sid = store.listGuideSessions()[0]!.id;
    const reply = await engine.handleEvent(press(`cm:a=g;s=${sid};c=done`));
    expect(reply?.content).toMatch(/sorted/);
    // The reply came back while the summary is still waiting on the model.
    expect(store.getGuideSession(sid)!.state).not.toBe("closed");
    release();
    await engine.guide.settle();
    expect(store.getGuideSession(sid)!.state).toBe("closed");
    expect(store.getGuideSession(sid)!.summary).toMatch(/Gist: member wanted setup help/);
    expect(calls.some((c) => c.fn === "archiveThread")).toBe(true);
  });

  it("idle threads are archived with a transcript summary to staff (no mentions)", async () => {
    const { engine, calls, store } = setup();
    await engine.handleEvent(msg("how do I connect a model?", MEMBER, GENERAL, [TEST_ROLE]));
    store.db.prepare("UPDATE cm_guide_sessions SET updated_at = 0").run();
    await engine.tick(Date.now());
    expect(calls.some((c) => c.fn === "archiveThread" && c.args[0] === "thread-1")).toBe(true);
    const summary = sentTo(calls, STAFF_CH).at(-1)!;
    expect(String(summary.args[1])).toMatch(/1:1 guide closed/);
    expect((summary.args[2] as { allowedMentions: unknown }).allowedMentions).toEqual({ parse: [] });
    const closed = store.listGuideSessions()[0]!;
    expect(closed.state).toBe("closed");
    expect(closed.summary).toMatch(/Help \/ how-to|help/i);
  });

  it("a thread whose member can't be added is archived and no session is kept", async () => {
    const { engine, calls, store } = setup({ fail: { addThreadMember: new Error("Discord API error 403") } });
    await engine.handleEvent(msg("how do I connect a model?", MEMBER, GENERAL, [TEST_ROLE]));
    expect(calls.some((c) => c.fn === "archiveThread")).toBe(true);
    expect(store.listGuideSessions()).toHaveLength(0);
  });
});

// ── RPC ──────────────────────────────────────────────────────────────────

describe("guide RPCs", () => {
  async function call(handlers: Record<string, (o: never) => unknown>, method: string, params: Record<string, unknown> = {}) {
    let out: { ok: boolean; payload?: any; error?: any } = { ok: false };
    await handlers[method]!({ params, respond: (ok: boolean, payload?: unknown, error?: unknown) => (out = { ok, payload, error }) } as never);
    return out;
  }
  function rpc(ctx: ReturnType<typeof setup>) {
    return createCommunityHandlers({
      store: () => ctx.store,
      engine: () => ctx.engine,
      rest: {} as DiscordPort,
      config: { token: () => TOKEN, account: () => ({ tokenConfigured: true, tokenSource: "config", enabled: true, guildMembersIntent: true, discordPluginEnabled: true }) } as never,
      normalizeToken: (t) => t,
      intentsFromFlags: () => ({ guildMembers: "enabled", messageContent: "enabled", presence: "disabled" }),
      pro: () => ({ unlocked: true, source: "test" }),
      pendingApprovals: () => [],
      listening: () => true,
    }) as unknown as Record<string, (o: never) => unknown>;
  }

  it("scopes: settings admin, reads read, actions write", () => {
    expect(RPC_SCOPES[RPC.guideSaveConfig]).toBe("admin");
    expect(RPC_SCOPES[RPC.guideConfig]).toBe("read");
    expect(RPC_SCOPES[RPC.guideSignal]).toBe("write");
  });

  it("saveConfig normalises, logs the mode change and warns about Shadow / missing test role", async () => {
    const ctx = setup({ guide: { mode: "off", testRoleId: null }, settings: { mode: "shadow" } });
    const h = rpc(ctx);
    const r = await call(h, RPC.guideSaveConfig, { guide: { mode: "test", cooldownHours: 0 } });
    expect(r.ok).toBe(true);
    expect(r.payload.guide.mode).toBe("test");
    expect(r.payload.guide.cooldownHours).toBe(1);
    expect(r.payload.warnings.join(" ")).toMatch(/test role/);
    expect(r.payload.warnings.join(" ")).toMatch(/only logged/);
    expect(ctx.store.listActivity({ limit: 5 }).some((a) => /STAFF TEST/.test(a.text))).toBe(true);
    const cfg = await call(h, RPC.guideConfig);
    expect(cfg.payload.resolved.threadChannelId).toBe(GUIDE_CH);
    expect(cfg.payload.resolved.staffRoleIds).toContain(STAFF_ROLE);
  });

  it("guide.signal (a funded proof from another system) opens a qualified-signal thread; sessions + close + optOut", async () => {
    const ctx = setup({ guide: { mode: "on" }, roles: {} });
    const h = rpc(ctx);
    const r = await call(h, RPC.guideSignal, { userId: MEMBER, username: "neo", signal: "funded-proof", detail: "funding proof approved" });
    expect(r.payload).toMatchObject({ opened: true, reason: "opened" });
    expect(ctx.store.listGuideSessions()[0]!.trigger).toBe("qualified-signal");
    const again = await call(h, RPC.guideSignal, { userId: MEMBER, signal: "plan-purchase" });
    expect(again.payload).toMatchObject({ opened: false, reason: "a guide thread is already open" });
    const list = await call(h, RPC.guideSessions, { open: true });
    expect(list.payload.sessions).toHaveLength(1);
    const one = await call(h, RPC.guideSessions, { id: list.payload.sessions[0].id });
    expect(one.payload.transcript.length).toBeGreaterThan(0);
    const closed = await call(h, RPC.guideClose, { id: list.payload.sessions[0].id });
    expect(closed.payload.session.state).toBe("closed");
    const opt = await call(h, RPC.guideOptOut, { userId: MEMBER });
    expect(opt.payload.prefs.optedOutAt).not.toBeNull();
    expect((await call(h, RPC.guideSignal, { userId: "abc" })).ok).toBe(false);
  });
});
