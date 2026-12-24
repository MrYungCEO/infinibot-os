import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  assistantNameFor,
  createBrowserConnectTool,
  createOfferSetupTool,
  createSuggestSetupTool,
  createWaitSetupOfferTool,
  describeSetupOffer,
} from "../agents/tools/setup-offer-tools.js";
import { BrowserExtensionGovernance } from "../browser/extension-governance.js";
import {
  _resetSetupOfferLinksForTest,
  _setSetupOfferSourcesForTest,
  _setSigninOpenerForTest,
  initSetupOfferLinks,
  setupOfferHandlers,
} from "../gateway/server-methods/setup-offers.js";
import {
  _resetUserInputRegistry,
  getUserInputRequest,
  markSecretStored,
} from "../user-input/registry.js";
import {
  CONNECTIONS,
  isOfferSatisfied,
  resolveOfferTarget,
  suggestSetup,
  taskWords,
  type CatalogSources,
} from "./catalog.js";
import { SETUP_ASSISTANT_LINES, SETUP_ASSISTANT_SHORT } from "./prompt.js";
import {
  _resetSetupOfferRegistry,
  cleanHttpsUrl,
  createSetupOffer,
  declineSetupOffer,
  getSetupOffer,
  listSetupOffers,
  loadSetupOfferRegistry,
  onSetupOfferEvent,
  waitForSetupOffer,
  type SetupOfferEvent,
} from "./registry.js";

let dir: string;

function fakeSources(
  over: Partial<{ browser: boolean; gmail: boolean; pluginOn: boolean; skillOn: boolean }> = {},
) {
  const st = { browser: false, gmail: false, pluginOn: false, skillOn: false, ...over };
  const src: CatalogSources & { st: typeof st } = {
    st,
    plugins: () => [
      {
        id: "content-studio",
        name: "Content Studio",
        description: "Plan, script and schedule YouTube videos and posts",
        enabled: st.pluginOn,
      },
      {
        id: "infinitrade",
        name: "InfiniTrade",
        description: "Trading desk and signal copier",
        enabled: false,
        locked: true,
        lockReason: "Included in Pro",
      },
    ],
    skills: () => [
      {
        key: "weather",
        name: "weather",
        description: "Get current weather and forecasts",
        enabled: st.skillOn,
        eligible: true,
      },
      {
        key: "notion",
        name: "notion",
        description: "Notion API for pages and databases",
        enabled: false,
        eligible: false,
      },
    ],
    connectionConnected: async (def) => (def.id === "gmail" ? st.gmail : false),
    browser: async () => ({
      connected: st.browser,
      cloud: false,
      profile: st.browser ? "My Chrome" : undefined,
    }),
  };
  return src;
}

async function call(method: keyof typeof setupOfferHandlers, params: Record<string, unknown>) {
  let res: { ok: boolean; payload?: unknown; error?: { message?: string } } = { ok: false };
  await setupOfferHandlers[method]({
    params,
    respond: (ok: boolean, payload?: unknown, error?: { message?: string }) => {
      res = { ok, payload, error };
    },
    client: { connect: { client: { id: "infinibot-control-ui", mode: "webchat" } } },
  } as never);
  return res;
}

function parse(result: unknown): Record<string, unknown> {
  const r = result as { content?: Array<{ text?: string }>; details?: unknown };
  if (r.details && typeof r.details === "object") return r.details as Record<string, unknown>;
  return JSON.parse(r.content?.[0]?.text ?? "{}");
}

const SESSION = "agent:main:webchat:abc";

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "setup-offers-"));
  _resetSetupOfferRegistry({ dir });
  _resetUserInputRegistry({ persist: false });
  _resetSetupOfferLinksForTest();
});

afterEach(() => {
  _resetSetupOfferRegistry({ persist: false });
  _setSetupOfferSourcesForTest(undefined);
  _setSigninOpenerForTest(null);
});

const FAKE_GH_TOKEN = ["ghp", "abcdefghijklmnopqrstuvwxyz0123456789ABCD"].join("_");

describe("setup offer registry", () => {
  it("creates, persists, reloads and resolves a card for the waiting agent", async () => {
    const events: SetupOfferEvent[] = [];
    onSetupOfferEvent((e) => events.push(e));
    const rec = createSetupOffer({
      kind: "connection",
      target: { id: "gmail", name: "Gmail", action: "connect", route: "/emails?add=gmail" },
      reason: "Connect Gmail and I'll find something I can take care of right away",
      assistantName: "Nova",
      requester: { sessionKey: SESSION },
    });
    expect(rec.title).toBe("Let Nova use Gmail");
    expect(events[0]?.type).toBe("requested");
    const file = JSON.parse(fs.readFileSync(path.join(dir, "offers.json"), "utf8"));
    expect(file.records[0].id).toBe(rec.id);

    // A gateway restart reloads the pending card.
    _resetSetupOfferRegistry({ dir });
    loadSetupOfferRegistry();
    expect(getSetupOffer(rec.id)?.status).toBe("pending");
    expect(listSetupOffers({ sessionKey: SESSION })).toHaveLength(1);

    const waiting = waitForSetupOffer(rec.id, 5_000);
    expect(declineSetupOffer(rec.id, undefined, "ui").ok).toBe(true);
    const done = await waiting;
    expect(done?.status).toBe("declined");
    expect(describeSetupOffer(done!).instruction).toMatch(/not now/i);
  });

  it("only accepts plain https sign-in pages and redacts secrets in the reason", () => {
    expect(cleanHttpsUrl("https://x.com/i/flow/login")).toBe("https://x.com/i/flow/login");
    expect(cleanHttpsUrl("http://x.com/")).toBeUndefined();
    expect(cleanHttpsUrl("https://user:pw@x.com/")).toBeUndefined();
    expect(cleanHttpsUrl("javascript:alert(1)")).toBeUndefined();
    expect(() =>
      createSetupOffer({
        kind: "signin",
        target: { id: "evil", name: "Evil", action: "signin", url: "http://evil" },
      }),
    ).toThrow(/https/);
    const rec = createSetupOffer({
      kind: "connection",
      target: {
        id: "github",
        name: "GitHub",
        action: "secret",
        secret: { name: "github-token", envVar: "GITHUB_TOKEN" },
      },
      reason: `use ${FAKE_GH_TOKEN} please`,
    });
    expect(rec.reason).not.toContain(FAKE_GH_TOKEN);
  });
});

describe("catalogue", () => {
  it("suggests the right connection, plugin, skill and the browser for a task", async () => {
    const src = fakeSources();
    const email = await suggestSetup("sort my email inbox and draft replies", { sources: src });
    expect(email[0]).toMatchObject({ kind: "connection", id: "gmail", state: "available" });

    const yt = await suggestSetup("plan my youtube videos for the channel", { sources: src });
    const ids = yt.map((s) => `${s.kind}:${s.id}`);
    expect(ids).toContain("signin:youtube");
    expect(ids).toContain("plugin:content-studio");

    const weather = await suggestSetup("what's the weather forecast tomorrow", { sources: src });
    expect(weather[0]).toMatchObject({ kind: "skill", id: "weather", state: "available" });

    const browser = await suggestSetup("fill this form on the website and book it", {
      sources: src,
    });
    expect(browser.some((s) => s.kind === "browser")).toBe(true);

    const trade = await suggestSetup("trading signal copier", { sources: src });
    expect(trade[0]).toMatchObject({ kind: "plugin", id: "infinitrade", state: "locked" });

    expect(taskWords("Can you help me with the")).toEqual([]);
  });

  it("resolves targets and checks the live state", async () => {
    const src = fakeSources({ gmail: true, pluginOn: true });
    const gmail = await resolveOfferTarget({ kind: "connection", id: "gmail" }, src);
    expect(gmail.ok && gmail.target).toMatchObject({
      action: "connect",
      route: "/emails?add=gmail",
    });
    expect(gmail.ok && (await isOfferSatisfied("connection", gmail.target, src))).toBe(true);

    const gh = await resolveOfferTarget({ kind: "connection", id: "github" }, src);
    expect(gh.ok && gh.target.secret).toMatchObject({
      name: "github-token",
      envVar: "GITHUB_TOKEN",
    });

    // A sign-in site named as a connection becomes a sign-in offer.
    const yt = await resolveOfferTarget({ kind: "connection", id: "youtube" }, src);
    expect(yt.ok && yt.kind).toBe("signin");
    const any = await resolveOfferTarget(
      { kind: "signin", url: "https://www.amazon.com/ap/signin", site: "Amazon" },
      src,
    );
    expect(any.ok && any.target).toMatchObject({
      name: "Amazon",
      url: "https://www.amazon.com/ap/signin",
    });

    const locked = await resolveOfferTarget({ kind: "plugin", id: "infinitrade" }, src);
    expect(locked.ok && locked.target).toMatchObject({ action: "buy", badge: "Paid" });
    const missing = await resolveOfferTarget({ kind: "plugin", id: "nope" }, src);
    expect(missing.ok && missing.target.action).toBe("install");

    expect((await resolveOfferTarget({ kind: "connection", id: "myspace" }, src)).ok).toBe(false);
    expect(
      CONNECTIONS.every((c) => c.connect.type !== "signin" || c.connect.url.startsWith("https://")),
    ).toBe(true);
  });
});

describe("agent tools (same for native and CLI brains over MCP)", () => {
  it("offer_setup shows a card, blocks, and returns the person's outcome", async () => {
    const src = fakeSources();
    _setSetupOfferSourcesForTest(src);
    const tool = createOfferSetupTool({
      agentSessionKey: SESSION,
      agentChannel: "webchat",
      sources: src,
    });
    const run = tool.execute("t1", {
      kind: "plugin",
      id: "content-studio",
      reason: "So I can plan your videos",
      waitSec: 5,
    });
    await new Promise((r) => setTimeout(r, 20));
    const card = listSetupOffers({ sessionKey: SESSION })[0]!;
    expect(card).toMatchObject({ kind: "plugin", title: "Let InfiniBot use Content Studio" });
    expect(card.target.note).toMatch(/restarts/);

    // Not on yet → the UI's "complete" is refused (verified, not trusted).
    const early = await call("setup_offer.complete", { id: card.id });
    expect((early.payload as { ok: boolean }).ok).toBe(false);

    src.st.pluginOn = true; // the card's Add button turned it on (plugins.setEnabled)
    const ok = await call("setup_offer.complete", { id: card.id });
    expect((ok.payload as { ok: boolean }).ok).toBe(true);
    const out = parse(await run);
    expect(out).toMatchObject({ status: "done", outcome: "enabled", target: "content-studio" });
  });

  it("returns already when nothing is needed, and a link from a non-UI channel", async () => {
    const src = fakeSources({ gmail: true });
    const tool = createOfferSetupTool({ agentSessionKey: SESSION, sources: src });
    expect(
      parse(await tool.execute("t", { kind: "connection", id: "gmail", reason: "mail" })),
    ).toMatchObject({
      status: "already",
    });
    const tg = createOfferSetupTool({
      agentSessionKey: "agent:main:telegram:1",
      agentChannel: "telegram",
      sources: src,
    });
    const res = parse(
      await tg.execute("t", { kind: "connection", id: "notion", reason: "docs", waitSec: 0 }),
    );
    expect(res.status).toBe("pending");
    expect(String(res.instruction)).toMatch(/can't show setup cards/);
  });

  it("browser_connect answers at once when Chrome is connected, else shows the install card", async () => {
    const src = fakeSources({ browser: true });
    const tool = createBrowserConnectTool({ agentSessionKey: SESSION, sources: src });
    expect(parse(await tool.execute("t", {}))).toMatchObject({
      status: "connected",
      profile: "My Chrome",
    });

    src.st.browser = false;
    _setSetupOfferSourcesForTest(src);
    const run = tool.execute("t", { waitSec: 5 });
    await new Promise((r) => setTimeout(r, 20));
    const card = listSetupOffers({ sessionKey: SESSION })[0]!;
    expect(card).toMatchObject({ kind: "browser", title: "Let InfiniBot use your Chrome" });
    src.st.browser = true; // the extension loaded and paired itself
    expect(
      ((await call("setup_offer.complete", { id: card.id })).payload as { ok: boolean }).ok,
    ).toBe(true);
    expect(parse(await run)).toMatchObject({ status: "done", outcome: "connected" });
  });

  it("sign in yourself: opens the page in their Chrome and continues on 'I'm signed in'", async () => {
    const src = fakeSources({ browser: true });
    _setSetupOfferSourcesForTest(src);
    const opened: string[] = [];
    _setSigninOpenerForTest(async (url) => {
      opened.push(url);
    });
    const tool = createOfferSetupTool({
      agentSessionKey: SESSION,
      agentChannel: "webchat",
      sources: src,
    });
    const res = parse(
      await tool.execute("t", {
        kind: "signin",
        id: "youtube",
        reason: "So I can read your Studio comments",
        waitSec: 0,
      }),
    );
    expect(res).toMatchObject({ status: "pending", kind: "signin", opened: true });
    expect(opened[0]).toMatch(/^https:\/\/accounts\.google\.com\//);
    const card = getSetupOffer(String(res.offerId))!;
    expect(card.title).toBe("Sign in to YouTube");
    expect(
      ((await call("setup_offer.complete", { id: card.id })).payload as { ok: boolean }).ok,
    ).toBe(true);
    const wait = parse(
      await createWaitSetupOfferTool().execute("t", { offerId: card.id, waitSec: 1 }),
    );
    expect(wait).toMatchObject({ status: "done", outcome: "signed_in" });
    expect(String(wait.instruction)).toMatch(/profile "chrome"/);

    // Chrome not connected → the card says so (no tab opened).
    src.st.browser = false;
    const r2 = parse(
      await tool.execute("t", {
        kind: "signin",
        url: "https://www.linkedin.com/login",
        reason: "x",
        waitSec: 0,
      }),
    );
    expect(r2).toMatchObject({ opened: false, openError: "chrome-not-connected" });
  });

  it("key connections open the request_secret modal and complete when the key is stored", async () => {
    const src = fakeSources();
    _setSetupOfferSourcesForTest(src);
    initSetupOfferLinks();
    const created = await call("setup_offer.offer", {
      kind: "connection",
      id: "github",
      reason: "PRs",
      sessionKey: SESSION,
    });
    const card = created.payload as { id: string };
    const sec = await call("setup_offer.secret", { id: card.id });
    const requestId = (sec.payload as { requestId: string }).requestId;
    expect(getUserInputRequest(requestId)?.secret).toMatchObject({
      name: "github-token",
      envVar: "GITHUB_TOKEN",
    });
    markSecretStored(requestId, {
      ref: "vault://agents/main/github-token",
      envVar: "GITHUB_TOKEN",
    });
    expect(getSetupOffer(card.id)).toMatchObject({
      status: "done",
      result: { outcome: "connected", envVar: "GITHUB_TOKEN" },
    });
  });

  it("suggest_setup returns ranked suggestions + an instruction", async () => {
    const tool = createSuggestSetupTool({ sources: fakeSources() });
    const out = parse(await tool.execute("t", { task: "reply to my gmail" }));
    expect((out.suggestions as Array<{ id: string }>)[0]?.id).toBe("gmail");
  });

  it("uses the name the person gave the assistant", () => {
    expect(
      assistantNameFor(
        { agents: { list: [{ id: "main", identity: { name: "Nova" } }] } } as never,
        SESSION,
      ),
    ).toBe("Nova");
    expect(assistantNameFor(undefined, SESSION)).toBe("InfiniBot");
  });
});

describe("browser auto-pair (one-click)", () => {
  it("pairs the next extension once while armed, never without it", () => {
    const gdir = fs.mkdtempSync(path.join(os.tmpdir(), "gov-"));
    const gov = new BrowserExtensionGovernance(path.join(gdir, "state.json"));
    expect(gov.autoPairArmed()).toBe(false);
    expect(() => gov.claimAutoPair({ extensionId: "abc" })).toThrow(/isn't open/);
    gov.armAutoPair("My Chrome");
    expect(gov.autoPairArmed()).toBe(true);
    const paired = gov.claimAutoPair({ extensionId: "abc" });
    expect(paired.token).toBeTruthy();
    expect(paired.profile.name).toBe("My Chrome");
    expect(gov.authenticate(paired.token)?.name).toBe("My Chrome");
    // Single use.
    expect(gov.autoPairArmed()).toBe(false);
    expect(() => gov.claimAutoPair({ extensionId: "abc" })).toThrow();
  });
});

describe("prompt guidance", () => {
  it("covers cards, the browser question and sign-ins for every brain", () => {
    const all = SETUP_ASSISTANT_LINES.join("\n");
    for (const s of [
      "suggest_setup",
      "offer_setup",
      "browser_connect",
      "signin",
      "request_secret",
      "ONE",
    ]) {
      expect(all).toContain(s);
    }
    expect(SETUP_ASSISTANT_SHORT).toMatch(/browser_connect/);
  });
});
