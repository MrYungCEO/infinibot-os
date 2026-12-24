/**
 * Setup card state machine: every finished state keeps a way forward, the
 * status is a tag (never a button in the primary spot), runOffer reopens
 * declined/expired cards and is safe to double-press, and the open setup
 * modal comes back after a reload.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { channelFromAddParam } from "../components/channels-setup-hub";
import {
  _resetSetupOfferStore,
  attachSetupOfferClient,
  channelOfOffer,
  doneLabel,
  focusOffer,
  getSetupOfferState,
  offerCardView,
  rememberedFocus,
  runOffer,
  type SetupOfferRecord,
} from "./store";

// Node test env: a small in-memory localStorage.
const mem = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, String(v)),
  removeItem: (k: string) => void mem.delete(k),
  clear: () => mem.clear(),
});

function rec(over: Partial<SetupOfferRecord> = {}): SetupOfferRecord {
  return {
    id: "so_disc",
    kind: "connection",
    title: "Let InfiniBot use Discord",
    reason: "",
    assistantName: "InfiniBot",
    target: { id: "discord", name: "Discord", action: "connect", route: "/channels?add=discord", icon: "discord" },
    requester: { agentId: "infinitrade-analyst", sessionKey: "agent:infinitrade-analyst:main", label: null, channel: "webchat" },
    status: "pending",
    createdAt: 1,
    expiresAt: Date.now() + 60_000,
    ...over,
  };
}

function fakeClient(responses: Record<string, unknown>) {
  const calls: Array<[string, unknown]> = [];
  return {
    calls,
    request: vi.fn(async (method: string, params?: unknown) => {
      calls.push([method, params]);
      const r = responses[method];
      if (r instanceof Error) throw r;
      return typeof r === "function" ? (r as (p: unknown) => unknown)(params) : r;
    }),
  };
}

afterEach(() => {
  _resetSetupOfferStore();
  localStorage.clear();
});

describe("offerCardView (pure)", () => {
  it("pending: Connect + Not now; an error turns the primary into Try again", () => {
    expect(offerCardView(rec())).toEqual({
      primary: "Connect",
      primaryAction: "run",
      tag: null,
      link: { text: "Not now", action: "decline" },
    });
    expect(offerCardView(rec(), "Discord rejected this token (401 Unauthorized).").primary).toBe("Try again");
  });

  it("declined keeps Connect (reopen) with a muted Skipped tag — the tag is not the primary", () => {
    const v = offerCardView(rec({ status: "declined", result: { outcome: "declined", detail: "not now" } }));
    expect(v.primary).toBe("Connect");
    expect(v.primaryAction).toBe("reopen");
    expect(v.tag).toEqual({ text: "Skipped", tone: "muted" });
    expect(v.link).toBeNull();
  });

  it("expired never reads as a decline: 'Expired, tap to set up' + Connect", () => {
    const v = offerCardView(rec({ status: "expired", result: { outcome: "expired" } }));
    expect(v.primary).toBe("Connect");
    expect(v.primaryAction).toBe("reopen");
    expect(v.tag?.text).toBe("Expired, tap to set up");
    expect(doneLabel(rec({ status: "expired" }))).not.toMatch(/not now/i);
  });

  it("done: green Connected tag + Manage link, no primary button", () => {
    const v = offerCardView(rec({ status: "done", result: { outcome: "connected" } }));
    expect(v).toEqual({ primary: null, primaryAction: null, tag: { text: "Connected", tone: "ok" }, link: { text: "Manage", action: "manage" } });
  });

  it("sign-in and plugin labels carry over to the retry", () => {
    const signin = rec({ kind: "signin", target: { id: "discord.com", name: "Discord Developer Portal", action: "signin", url: "https://discord.com/login" }, status: "declined" });
    expect(offerCardView(signin).primary).toBe("Open sign-in page");
    const plug = rec({ kind: "plugin", target: { id: "community-manager", name: "Community Manager", action: "enable" }, status: "expired" });
    expect(offerCardView(plug).primary).toBe("Add");
  });
});

describe("runOffer", () => {
  it("declined Discord card: reopens on the server, then opens the setup modal", async () => {
    const declined = rec({ status: "declined", result: { outcome: "declined", detail: "not now" } });
    const c = fakeClient({ "setup_offer.reopen": { ...declined, status: "pending", result: undefined, reopenedAt: 5 } });
    _resetSetupOfferStore({ records: [declined] }, c);
    await runOffer(declined.id);
    expect(c.calls.map(([m]) => m)).toEqual(["setup_offer.reopen"]);
    const st = getSetupOfferState();
    expect(st.records[0]!.status).toBe("pending");
    expect(st.focusId).toBe(declined.id);
  });

  it("is idempotent: a double press reopens once", async () => {
    const declined = rec({ status: "expired" });
    let resolve!: (v: unknown) => void;
    const c = fakeClient({ "setup_offer.reopen": () => new Promise((r) => (resolve = r)) });
    _resetSetupOfferStore({ records: [declined] }, c);
    const a = runOffer(declined.id);
    const b = runOffer(declined.id);
    resolve({ ...declined, status: "pending" });
    await Promise.all([a, b]);
    expect(c.calls.filter(([m]) => m === "setup_offer.reopen")).toHaveLength(1);
  });

  it("a done card opens the modal in manage mode, no RPC", async () => {
    const done = rec({ status: "done", result: { outcome: "connected" } });
    const c = fakeClient({});
    _resetSetupOfferStore({ records: [done] }, c);
    await runOffer(done.id);
    expect(c.calls).toEqual([]);
    expect(getSetupOfferState().focusId).toBe(done.id);
  });

  it("a failed reopen leaves the card as it was and shows why", async () => {
    const declined = rec({ status: "declined" });
    const c = fakeClient({ "setup_offer.reopen": new Error("offer is already done") });
    _resetSetupOfferStore({ records: [declined] }, c);
    await runOffer(declined.id);
    expect(getSetupOfferState().records[0]!.status).toBe("declined");
    expect(getSetupOfferState().errors[declined.id]).toMatch(/already done/);
    expect(getSetupOfferState().focusId).toBeNull();
  });
});

describe("modal survives reload / session switch", () => {
  it("re-focuses the pending card whose modal was open", async () => {
    focusOffer("so_disc");
    expect(rememberedFocus()).toBe("so_disc");
    _resetSetupOfferStore();
    const c = fakeClient({ "setup_offer.list": { records: [rec()] } });
    attachSetupOfferClient(c);
    await vi.waitFor(() => expect(getSetupOfferState().records).toHaveLength(1));
    expect(getSetupOfferState().focusId).toBe("so_disc");
    focusOffer(null);
    expect(rememberedFocus()).toBeNull();
  });

  it("does not resurrect a modal for a card that finished meanwhile", async () => {
    focusOffer("so_disc");
    _resetSetupOfferStore();
    attachSetupOfferClient(fakeClient({ "setup_offer.list": { records: [rec({ status: "done" })] } }));
    await vi.waitFor(() => expect(getSetupOfferState().records).toHaveLength(1));
    expect(getSetupOfferState().focusId).toBeNull();
  });
});

describe("channel offers", () => {
  it("knows which channel a connection card sets up", () => {
    expect(channelOfOffer(rec())).toBe("discord");
    expect(channelOfOffer(rec({ target: { id: "telegram", name: "Telegram", action: "connect", route: "/channels?add=telegram" } }))).toBe("telegram");
    expect(channelOfOffer(rec({ target: { id: "gmail", name: "Gmail", action: "connect", route: "/emails?add=gmail" } }))).toBeNull();
  });

  it("/channels?add=<id> deep links open that channel's sheet", () => {
    expect(channelFromAddParam("?add=discord")).toBe("discord");
    expect(channelFromAddParam("?add=Slack")).toBe("slack");
    expect(channelFromAddParam("?add=gmail")).toBeNull();
    expect(channelFromAddParam("?add=<script>")).toBeNull();
    expect(channelFromAddParam("")).toBeNull();
  });
});

describe("older gateways (no setup_offer.reopen yet)", () => {
  it("opens the setup modal instead of failing", async () => {
    const declined = rec({ status: "declined" });
    const c = { ...fakeClient({}), supports: (m: string) => m !== "setup_offer.reopen" };
    _resetSetupOfferStore({ records: [declined] }, c);
    await runOffer(declined.id);
    expect(c.calls).toEqual([]);
    expect(getSetupOfferState().focusId).toBe(declined.id);
    expect(getSetupOfferState().errors[declined.id]).toBeUndefined();
  });
});

describe("modal after completion", () => {
  it("a channel flow stays open on its Connected step; other setups close", async () => {
    const { applyOffer, initialSetupOfferState } = await import("./store");
    const st = { ...initialSetupOfferState(), records: [rec()], focusId: "so_disc" };
    expect(applyOffer(st, rec({ status: "done", result: { outcome: "connected" } })).focusId).toBe("so_disc");
    const gmail = rec({ id: "so_g", target: { id: "gmail", name: "Gmail", action: "connect", route: "/emails?add=gmail" } });
    const st2 = { ...initialSetupOfferState(), records: [gmail], focusId: "so_g" };
    expect(applyOffer(st2, { ...gmail, status: "done" }).focusId).toBeNull();
    expect(applyOffer(st, rec({ status: "declined" })).focusId).toBeNull();
  });
});
