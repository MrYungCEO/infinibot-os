/**
 * Declined / expired setup cards keep a way forward (setup_offer.reopen), the
 * "open a setup page in their Chrome" allowlist, and the agent being told when
 * a reopened card completes.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  _resetSetupOfferLinksForTest,
  _setSetupOfferSourcesForTest,
  _setSigninOpenerForTest,
  isAllowedSetupUrl,
  setupOfferHandlers,
} from "../gateway/server-methods/setup-offers.js";
import { peekSystemEvents, resetSystemEventsForTest } from "../infra/system-events.js";
import type { CatalogSources } from "./catalog.js";
import {
  _resetSetupOfferRegistry,
  completeSetupOffer,
  createSetupOffer,
  declineSetupOffer,
  getSetupOffer,
  onSetupOfferEvent,
  reopenSetupOffer,
  type SetupOfferEvent,
} from "./registry.js";

const SESSION = "agent:infinitrade-analyst:main";
let dir: string;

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

const sources = (discord: { ok: boolean }): CatalogSources => ({
  plugins: () => [],
  skills: () => [],
  connectionConnected: async (def) => def.id === "discord" && discord.ok,
  browser: async () => ({ connected: false, cloud: false }),
});

function discordCard() {
  return createSetupOffer({
    kind: "connection",
    target: {
      id: "discord",
      name: "Discord",
      action: "connect",
      route: "/channels?add=discord",
      icon: "discord",
    },
    reason: "To forward signals into your server",
    requester: { sessionKey: SESSION, agentId: "infinitrade-analyst" },
  });
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "setup-offers-reopen-"));
  _resetSetupOfferRegistry({ dir });
  _resetSetupOfferLinksForTest();
});

afterEach(() => {
  _resetSetupOfferRegistry({ persist: false });
  _setSetupOfferSourcesForTest(undefined);
  _setSigninOpenerForTest(null);
  vi.useRealTimers();
});

describe("reopenSetupOffer", () => {
  it("brings a declined card back to pending with a fresh expiry, and is idempotent", () => {
    const card = discordCard();
    declineSetupOffer(card.id, "not now", "ui");
    expect(getSetupOffer(card.id)?.status).toBe("declined");
    const events: SetupOfferEvent[] = [];
    onSetupOfferEvent((e) => events.push(e));

    const r = reopenSetupOffer(card.id);
    expect(r.ok).toBe(true);
    const rec = getSetupOffer(card.id)!;
    expect(rec.status).toBe("pending");
    expect(rec.result).toBeUndefined();
    expect(rec.previous?.status).toBe("declined");
    expect(rec.reopenedAt).toBeTypeOf("number");
    expect(rec.expiresAt - Date.now()).toBeGreaterThan(23 * 3600_000);
    expect(events.map((e) => e.type)).toEqual(["updated"]);

    // Second press: same record, no new event.
    const again = reopenSetupOffer(card.id);
    expect(again.ok && again.record.id).toBe(card.id);
    expect(events).toHaveLength(1);
  });

  it("reopens an expired card; never reopens a done one", () => {
    vi.useFakeTimers();
    const card = createSetupOffer({
      kind: "connection",
      target: { id: "discord", name: "Discord", action: "connect" },
      timeoutMs: 10_000,
    });
    vi.advanceTimersByTime(11_000);
    expect(getSetupOffer(card.id)?.status).toBe("expired");
    expect(reopenSetupOffer(card.id).ok).toBe(true);
    expect(getSetupOffer(card.id)?.status).toBe("pending");
    // The re-armed expiry is the long one (a day), not the original 10 s.
    vi.advanceTimersByTime(60_000);
    expect(getSetupOffer(card.id)?.status).toBe("pending");

    completeSetupOffer(card.id, "connected");
    const done = reopenSetupOffer(card.id);
    expect(done.ok).toBe(false);
    expect(getSetupOffer(card.id)?.status).toBe("done");
  });

  it("survives a gateway restart (persisted)", () => {
    const card = discordCard();
    declineSetupOffer(card.id, "not now", "ui");
    reopenSetupOffer(card.id);
    _resetSetupOfferRegistry({ dir });
    expect(getSetupOffer(card.id)?.status).toBe("pending");
  });
});

describe("setup_offer.reopen / complete over RPC", () => {
  it("declined → reopen → complete only when the live check passes, with the specific reason", async () => {
    const live = { ok: false };
    _setSetupOfferSourcesForTest(sources(live));
    const card = discordCard();
    await call("setup_offer.cancel", { id: card.id, reason: "not now" });
    const re = await call("setup_offer.reopen", { id: card.id });
    expect(re.ok).toBe(true);
    expect((re.payload as { status: string }).status).toBe("pending");

    const early = await call("setup_offer.complete", { id: card.id });
    expect((early.payload as { ok: boolean }).ok).toBe(false);
    expect(getSetupOffer(card.id)?.status).toBe("pending");

    live.ok = true;
    const ok = await call("setup_offer.complete", { id: card.id });
    expect((ok.payload as { ok: boolean }).ok).toBe(true);
    expect(getSetupOffer(card.id)?.status).toBe("done");
  });

  it("tells the asking agent's session when a reopened card completes", async () => {
    resetSystemEventsForTest();
    _setSetupOfferSourcesForTest(sources({ ok: true }));
    // Links are wired at gateway start.
    const { initSetupOfferLinks } = await import("../gateway/server-methods/setup-offers.js");
    initSetupOfferLinks();
    const card = discordCard();
    declineSetupOffer(card.id, "not now", "ui");
    reopenSetupOffer(card.id);
    await call("setup_offer.complete", { id: card.id });
    await new Promise((r) => setTimeout(r, 20));
    const queued = peekSystemEvents(SESSION);
    expect(queued.some((t) => /Discord is set up now/.test(t))).toBe(true);
  });

  it("unknown ids and done cards are refused", async () => {
    expect((await call("setup_offer.reopen", { id: "so_nope" })).ok).toBe(false);
    const card = discordCard();
    completeSetupOffer(card.id, "connected");
    const r = await call("setup_offer.reopen", { id: card.id });
    expect(r.ok).toBe(false);
    expect(r.error?.message).toMatch(/already done/);
  });
});

describe("setup_offer.open (setup pages in their Chrome)", () => {
  it("only opens allowlisted setup consoles", () => {
    expect(isAllowedSetupUrl("https://discord.com/developers/applications")).toBe(
      "https://discord.com/developers/applications",
    );
    expect(
      isAllowedSetupUrl("https://discord.com/oauth2/authorize?client_id=1&scope=bot"),
    ).toBeTruthy();
    expect(isAllowedSetupUrl("https://evil.example/discord.com")).toBeNull();
    expect(isAllowedSetupUrl("http://discord.com/developers")).toBeNull();
    expect(isAllowedSetupUrl("https://user:pw@discord.com/")).toBeNull();
    expect(isAllowedSetupUrl("javascript:alert(1)")).toBeNull();
  });

  it("opens in their Chrome when connected, says so when not", async () => {
    const opened: string[] = [];
    let connected = false;
    _setSigninOpenerForTest(
      async (url) => {
        opened.push(url);
      },
      async () => ({ connected, cloud: false }),
    );
    const card = discordCard();
    const url = "https://discord.com/developers/applications";
    const off = await call("setup_offer.open", { id: card.id, url });
    expect(off.payload).toMatchObject({ ok: false, error: "chrome-not-connected" });
    connected = true;
    const on = await call("setup_offer.open", { id: card.id, url });
    expect(on.payload).toMatchObject({ ok: true });
    expect(opened).toEqual([url]);
    const bad = await call("setup_offer.open", { id: card.id, url: "https://example.com/" });
    expect(bad.ok).toBe(false);
  });
});
