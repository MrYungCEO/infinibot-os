import { describe, expect, it, vi } from "vitest";

import {
  AgentContactsController,
  agentContactSessionKey,
  chatKeyFromPathname,
  contactTitle,
  diffSelection,
  groupCatalog,
  moveId,
  withoutContactSessions,
  type AgentCatalogEntry,
} from "./agent-contacts-store";

const cat = (id: string, name: string, category: AgentCatalogEntry["category"], description = ""): AgentCatalogEntry => ({
  id,
  name,
  category,
  description,
  source: category === "main" ? "main" : category === "custom" ? "custom" : "roster",
  sessionKey: agentContactSessionKey(id),
});

const CATALOG = [
  cat("main", "INFINI", "main"),
  cat("coder", "ATLAS", "engineering", "Builds features"),
  cat("qa", "SENTRY", "engineering", "Tests everything"),
  cat("cmo", "CMO", "executive", "Growth strategy"),
  cat("my-helper", "Helper", "custom"),
];

describe("Chats list filtering", () => {
  it("drops agent-contact sessions and keeps every regular chat", () => {
    const rows = [
      { key: "agent:main:webchat-abc" },
      { key: "agent:cmo:contact" },
      { key: "agent:main:groupchat-team" },
      { key: "agent:coder:contact" },
      { key: "agent:cmo:cmo-chat" },
    ];
    expect(withoutContactSessions(rows).map((r) => r.key)).toEqual([
      "agent:main:webchat-abc",
      "agent:main:groupchat-team",
      "agent:cmo:cmo-chat",
    ]);
  });
});

describe("picker helpers", () => {
  it("groups by category in a stable order, A→Z inside", () => {
    const g = groupCatalog(CATALOG);
    expect(g.map((x) => x.id)).toEqual(["main", "custom", "executive", "engineering"]);
    expect(g.find((x) => x.id === "engineering")!.agents.map((a) => a.id)).toEqual(["coder", "qa"]);
  });

  it("search matches name, id, description and category", () => {
    expect(groupCatalog(CATALOG, "growth").flatMap((g) => g.agents.map((a) => a.id))).toEqual(["cmo"]);
    expect(groupCatalog(CATALOG, "sentry").flatMap((g) => g.agents.map((a) => a.id))).toEqual(["qa"]);
    expect(groupCatalog(CATALOG, "engineering").flatMap((g) => g.agents.map((a) => a.id))).toEqual(["coder", "qa"]);
    expect(groupCatalog(CATALOG, "zzz")).toEqual([]);
  });

  it("selection diff pins and unpins in one go", () => {
    expect(diffSelection(["coder", "qa"], new Set(["qa", "cmo", "main"]))).toEqual({ pin: ["cmo", "main"], unpin: ["coder"] });
    expect(diffSelection(["coder"], new Set(["coder"]))).toEqual({ pin: [], unpin: [] });
  });

  it("moveId reorders", () => {
    expect(moveId(["a", "b", "c"], "c", 0)).toEqual(["c", "a", "b"]);
    expect(moveId(["a", "b", "c"], "a", 9)).toEqual(["b", "c", "a"]);
    expect(moveId(["a", "b"], "x", 0)).toEqual(["a", "b"]);
  });

  it("titles prefer the label", () => {
    expect(contactTitle({ agentId: "cmo", name: "CMO", label: "Growth" })).toBe("Growth");
    expect(contactTitle({ agentId: "cmo", name: "CMO" })).toBe("CMO");
  });

  it("reads the open chat key from the route", () => {
    expect(chatKeyFromPathname("/webchat/agent%3Acmo%3Acontact")).toBe("agent:cmo:contact");
    expect(chatKeyFromPathname("/ui/webchat/agent%3Amain%3Awebchat-x/")).toBe("agent:main:webchat-x");
    expect(chatKeyFromPathname("/agents")).toBeNull();
  });
});

/** In-memory fake of the gateway's agentContacts.* RPCs. */
function fakeGateway() {
  let ids: string[] = [];
  const handlers = new Set<(e: { event?: string; payload?: unknown }) => void>();
  const request = vi.fn(async (method: string, params?: any) => {
    if (method === "agentContacts.list") {
      return {
        catalog: CATALOG,
        contacts: ids.map((id) => ({
          agentId: id,
          pinnedAt: 1,
          sessionKey: agentContactSessionKey(id),
          name: CATALOG.find((a) => a.id === id)?.name ?? id,
          available: true,
          readAt: 1,
          working: false,
          updatedAt: null,
          unread: id === "qa" ? 2 : 0,
        })),
      };
    }
    if (method === "agentContacts.pin") ids = [...ids, ...params.agentIds.filter((i: string) => !ids.includes(i))];
    if (method === "agentContacts.unpin") ids = ids.filter((i) => !params.agentIds.includes(i));
    if (method === "agentContacts.reorder") ids = params.agentIds;
    return { ok: true };
  });
  return {
    client: {
      request,
      subscribe: (fn: (e: { event?: string; payload?: unknown }) => void) => {
        handlers.add(fn);
        return () => void handlers.delete(fn);
      },
    } as unknown as Parameters<AgentContactsController["attach"]>[0],
    emit: (e: { event?: string; payload?: unknown }) => handlers.forEach((h) => h(e)),
    request,
    ids: () => ids,
  };
}

describe("AgentContactsController", () => {
  it("starts empty, applies a multi-select save, reorders and unpins", async () => {
    const gw = fakeGateway();
    const ctl = new AgentContactsController(() => null);
    ctl.attach(gw.client);
    await ctl.refresh();
    expect(ctl.state).toMatchObject({ loaded: true, supported: true, contacts: [] });

    await ctl.applySelection(new Set(["cmo", "coder", "qa"]));
    expect(gw.ids()).toEqual(["cmo", "coder", "qa"]);
    expect(ctl.state.contacts.map((c) => c.agentId)).toEqual(["cmo", "coder", "qa"]);

    await ctl.reorder(["qa", "cmo", "coder"]);
    expect(gw.ids()).toEqual(["qa", "cmo", "coder"]);

    await ctl.applySelection(new Set(["qa", "coder", "main"]));
    expect(gw.ids()).toEqual(["qa", "coder", "main"]);

    await ctl.unpin("coder");
    expect(ctl.state.contacts.map((c) => c.agentId)).toEqual(["qa", "main"]);
  });

  it("tracks the working dot from chat events and refetches on agentContacts.changed", async () => {
    vi.useFakeTimers();
    try {
      const gw = fakeGateway();
      const ctl = new AgentContactsController(() => null);
      ctl.attach(gw.client);
      await ctl.applySelection(new Set(["coder"]));
      gw.emit({ event: "chat", payload: { sessionKey: "agent:coder:contact", state: "delta" } });
      expect(ctl.state.contacts[0].working).toBe(true);
      gw.emit({ event: "chat", payload: { sessionKey: "agent:coder:contact", state: "final" } });
      expect(ctl.state.contacts[0].working).toBe(false);
      // Regular chats never touch contacts.
      gw.emit({ event: "chat", payload: { sessionKey: "agent:coder:webchat-x", state: "delta" } });
      expect(ctl.state.contacts[0].working).toBe(false);

      gw.request.mockClear();
      gw.emit({ event: "agentContacts.changed", payload: {} });
      await vi.advanceTimersByTimeAsync(400);
      expect(gw.request).toHaveBeenCalledWith("agentContacts.list", {});
    } finally {
      vi.useRealTimers();
    }
  });

  it("marks the open contact chat read", async () => {
    const gw = fakeGateway();
    const ctl = new AgentContactsController(() => "agent:qa:contact");
    ctl.attach(gw.client);
    await ctl.applySelection(new Set(["qa"]));
    expect(gw.request).toHaveBeenCalledWith("agentContacts.read", { agentId: "qa" });
    expect(ctl.state.contacts[0].unread).toBe(0);
  });

  it("hides itself on gateways without agentContacts.*", async () => {
    const ctl = new AgentContactsController(() => null);
    ctl.attach({ request: async () => Promise.reject(new Error("unknown method: agentContacts.list")) });
    await ctl.refresh();
    expect(ctl.state.supported).toBe(false);
  });
});
