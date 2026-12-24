import { afterEach, describe, expect, it, vi } from "vitest";

import { cleanAssistantName, namedLines, readAssistantIntro, writeAssistantIntro } from "../onboarding/assistant-intro";
import {
  _resetSetupOfferStore,
  addLocalOffer,
  applyOffer,
  completeOffer,
  doneLabel,
  getSetupOfferState,
  handleSetupOfferGatewayEvent,
  initialSetupOfferState,
  offersForSession,
  primaryLabel,
  runOffer,
  sameOfferSession,
  smallPrint,
  type SetupOfferRecord,
} from "./store";

function rec(over: Partial<SetupOfferRecord> = {}): SetupOfferRecord {
  return {
    id: "so_1",
    kind: "connection",
    title: "Let Nova use Gmail",
    reason: "Connect Gmail and I'll find something I can take care of",
    assistantName: "Nova",
    target: { id: "gmail", name: "Gmail", action: "connect", route: "/emails?add=gmail" },
    requester: { agentId: "main", sessionKey: "agent:main:webchat:a", label: null, channel: "webchat" },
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

afterEach(() => _resetSetupOfferStore());

describe("setup offer store", () => {
  it("keeps cards per chat (alias-aware) and replaces them on gateway events", () => {
    _resetSetupOfferStore();
    expect(handleSetupOfferGatewayEvent("setup_offer.requested", { record: rec() })).toBe(true);
    expect(handleSetupOfferGatewayEvent("chat", {})).toBe(false);
    expect(offersForSession(getSetupOfferState(), "agent:main:webchat:a")).toHaveLength(1);
    expect(offersForSession(getSetupOfferState(), "webchat:a")).toHaveLength(1);
    expect(offersForSession(getSetupOfferState(), "agent:main:webchat:b")).toHaveLength(0);
    expect(sameOfferSession("main", "agent:main:main")).toBe(true);

    handleSetupOfferGatewayEvent("setup_offer.resolved", { record: rec({ status: "done", result: { outcome: "connected" } }) });
    const s = getSetupOfferState();
    expect(s.records).toHaveLength(1);
    expect(s.records[0]!.status).toBe("done");
  });

  it("closes the full setup modal when its card finishes", () => {
    const s = applyOffer({ ...initialSetupOfferState(), focusId: "so_1" }, rec({ status: "done" }));
    expect(s.focusId).toBeNull();
  });

  it("labels: buttons, done chips and the small print match the reference", () => {
    expect(primaryLabel(rec())).toBe("Connect");
    expect(primaryLabel(rec({ kind: "plugin", target: { id: "p", name: "P", action: "enable" } }))).toBe("Add");
    expect(primaryLabel(rec({ kind: "browser", target: { id: "chrome", name: "Chrome", action: "browser" } }))).toBe("Set up Chrome control");
    expect(doneLabel(rec({ status: "done", result: { outcome: "signed_in" } }))).toBe("Signed in");
    expect(smallPrint(rec())).toBe("Nova always asks before making changes. Disconnect any time.");
    expect(smallPrint(rec({ kind: "browser", target: { id: "c", name: "C", action: "browser" } }))).toMatch(/before submitting, buying or sending/);
  });

  it("Add on a plugin card turns it on, then completes (server verifies)", async () => {
    const plugin = rec({ id: "so_p", kind: "plugin", target: { id: "content-studio", name: "Content Studio", action: "enable" } });
    const client = fakeClient({
      "plugins.setEnabled": { ok: true },
      "setup_offer.complete": { ok: true, record: { ...plugin, status: "done", result: { outcome: "enabled" } } },
    });
    _resetSetupOfferStore({ records: [plugin] }, client as never);
    await runOffer("so_p");
    expect(client.calls.map((c) => c[0])).toEqual(["plugins.setEnabled", "setup_offer.complete"]);
    expect(client.calls[0]![1]).toEqual({ id: "content-studio", enabled: true });
    expect(getSetupOfferState().records[0]!.status).toBe("done");
  });

  it("a key card opens the secure request_secret modal, never a field in the card", async () => {
    const key = rec({ id: "so_k", target: { id: "github", name: "GitHub", action: "secret", secret: { name: "github-token" } } });
    const client = fakeClient({ "setup_offer.secret": { requestId: "uin_1" } });
    _resetSetupOfferStore({ records: [key] }, client as never);
    await runOffer("so_k");
    expect(client.calls).toEqual([["setup_offer.secret", { id: "so_k" }]]);
  });

  it("a not-yet-done check shows the server's hint instead of finishing", async () => {
    const b = rec({ id: "so_b", kind: "browser", target: { id: "chrome", name: "Chrome", action: "browser" } });
    const client = fakeClient({ "setup_offer.complete": { ok: false, error: "Chrome isn't connected yet." } });
    _resetSetupOfferStore({ records: [b] }, client as never);
    await runOffer("so_b");
    expect(getSetupOfferState().focusId).toBe("so_b"); // the full setup modal opens
    expect(await completeOffer("so_b")).toBe(false);
    expect(getSetupOfferState().errors.so_b).toMatch(/isn't connected/);
  });

  it("sign-in opens the page in their Chrome, falling back to a new tab", async () => {
    const s = rec({ id: "so_s", kind: "signin", target: { id: "youtube", name: "YouTube", action: "signin", url: "https://accounts.google.com/x" } });
    const open = vi.fn();
    vi.stubGlobal("window", { ...globalThis.window, open, dispatchEvent: () => true, location: { href: "http://x/" } });
    const client = fakeClient({ "setup_offer.signin.open": { ok: false, error: "chrome-not-connected" } });
    _resetSetupOfferStore({ records: [s] }, client as never);
    await runOffer("so_s");
    expect(open).toHaveBeenCalledWith("https://accounts.google.com/x", "_blank", "noopener");
    vi.unstubAllGlobals();
  });

  it("local first-chat cards finish without the server", async () => {
    _resetSetupOfferStore();
    addLocalOffer({ id: "local:x", kind: "connection", title: "Let Nova use Gmail", reason: "", assistantName: "Nova", target: { id: "gmail", name: "Gmail", action: "connect" } });
    expect(await completeOffer("local:x")).toBe(true);
    expect(getSetupOfferState().records[0]).toMatchObject({ status: "done", result: { outcome: "connected" } });
  });
});

describe("assistant intro", () => {
  it("cleans names and says the reference lines", () => {
    expect(cleanAssistantName("  <Nova>  ")).toBe("Nova");
    expect(cleanAssistantName("x".repeat(60))).toHaveLength(40);
    const l = namedLines("Nova");
    expect(l.hello).toBe("Nova it is!");
    expect(l.lines).toHaveLength(3);
    expect(l.lines.join(" ")).toMatch(/while you're away/);
    expect(l.lines.join(" ")).toMatch(/without your approval/);
    expect(l.offer).toMatch(/Connect Gmail/);
  });

  it("persists the step", () => {
    const mem = new Map<string, string>();
    const s = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
    expect(readAssistantIntro(s).step).toBe("name");
    writeAssistantIntro({ step: "named", name: "Nova", at: 1 }, s);
    expect(readAssistantIntro(s)).toMatchObject({ step: "named", name: "Nova" });
  });
});
