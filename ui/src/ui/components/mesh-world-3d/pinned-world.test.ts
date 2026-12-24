import { describe, expect, it, vi } from "vitest";
import type { MeshAgent } from "../../views/agent-ops/activity-map";
import { MeshWorldModel } from "../../views/agent-ops/mesh-world-model";
import {
  PINNED_PLAZA_ID,
  contactStatus,
  defaultDockTab,
  docTiedToAgent,
  initials,
  keyboardInset,
  meshDeepLinkSearch,
  normalizeDockTab,
  onWorldIslandsChange,
  parseMeshDeepLink,
  placePinnedLabels,
  plazaSize,
  plazaSlot,
  registerWorldIsland,
  sheetHeight,
  sheetSnapFor,
  worldIslandById,
  worldIslands,
  withPinnedAgents,
  type PinnedContactLike,
} from "./pinned-world";

const NOW = 1_800_000_000_000;

function contact(id: string, extra: Partial<PinnedContactLike> = {}): PinnedContactLike {
  return { agentId: id, sessionKey: `agent:${id}:contact`, name: id.toUpperCase(), available: true, working: false, updatedAt: null, unread: 0, ...extra };
}

function agent(key: string, extra: Partial<MeshAgent> = {}): MeshAgent {
  return { sessionKey: key, agentId: key.split(":")[1] ?? "main", label: key, nodeId: "local", status: "running", progress: 0, ...extra };
}

function modelWith(agents: MeshAgent[], nodes: Array<{ id: string; name: string }> = []): MeshWorldModel {
  const m = new MeshWorldModel(() => NOW);
  m.loadSnapshot({
    nodes: [{ id: "local", name: "Local", role: "hub", status: "online", agentCount: 0 }, ...nodes.map((n) => ({ ...n, role: "peer", status: "online", agentCount: 0 }))] as never,
    agents,
  });
  return m;
}

describe("withPinnedAgents — every pinned agent is in the world", () => {
  it("places all 30 pinned agents (idle ones on the plaza, live ones where they work)", () => {
    const contacts = Array.from({ length: 30 }, (_, i) => contact(`a${i}`));
    const live = agent("agent:a3:contact", { agentId: "a3", status: "running", currentTask: "Writing" });
    const other = agent("agent:main:webchat-1", { agentId: "main" });
    const m = modelWith([live, other]);
    const r = withPinnedAgents(m.layout(NOW), { contacts, live: m.agents, now: NOW });
    const keys = new Set(r.layout.agents.map((p) => p.key));
    for (const c of contacts) expect(keys.has(c.sessionKey)).toBe(true);
    expect(r.pinned.size).toBe(30);
    expect(r.synthetic.size).toBe(29);
    // The live contact keeps its desk; the rest stand on the plaza.
    const a3 = r.layout.agents.find((p) => p.key === "agent:a3:contact")!;
    expect(a3.zoneId).not.toBe(PINNED_PLAZA_ID);
    expect(r.pinned.get("agent:a3:contact")!.status).toBe("working");
    expect(r.layout.agents.filter((p) => p.zoneId === PINNED_PLAZA_ID)).toHaveLength(29);
    // Non-pinned live runs still appear as today.
    expect(keys.has("agent:main:webchat-1")).toBe(true);
    const plaza = r.layout.zones.find((z) => z.id === PINNED_PLAZA_ID)!;
    expect(plaza.kind).toBe("island");
    expect(plaza.occupants).toBe(29);
    expect(r.layout.bounds.maxR).toBeGreaterThanOrEqual(plaza.r + plaza.h);
  });

  it("home spots are distinct and on the platform", () => {
    const n = 30;
    const size = plazaSize(n);
    const pts = Array.from({ length: n }, (_, i) => plazaSlot(i, n, size));
    for (let i = 0; i < n; i++) {
      expect(Math.hypot(pts[i].dc, pts[i].dr)).toBeLessThanOrEqual(size * 0.425 - 0.6 + 1e-6);
      for (let j = i + 1; j < n; j++) expect(Math.hypot(pts[i].dc - pts[j].dc, pts[i].dr - pts[j].dr)).toBeGreaterThan(0.9);
    }
  });

  it("a resting live contact goes home to the plaza instead of a rest pod", () => {
    const m = modelWith([agent("agent:cmo:contact", { agentId: "cmo", status: "completed", endedAt: NOW - 1000 })]);
    const before = m.layout(NOW).agents.find((p) => p.key === "agent:cmo:contact")!;
    expect(before.where).toBe("bed");
    const r = withPinnedAgents(m.layout(NOW), { contacts: [contact("cmo")], live: m.agents, now: NOW });
    const after = r.layout.agents.filter((p) => p.key === "agent:cmo:contact");
    expect(after).toHaveLength(1);
    expect(after[0].zoneId).toBe(PINNED_PLAZA_ID);
  });

  it("shows the federation node badge for agents running on another node", () => {
    const m = modelWith([agent("agent:ops:remote-1", { agentId: "ops", nodeId: "box2" })], [{ id: "box2", name: "Studio PC" }]);
    const r = withPinnedAgents(m.layout(NOW), { contacts: [contact("ops")], live: m.agents, nodeName: (id) => m.nodes.get(id)?.name, now: NOW });
    expect(r.pinned.get("agent:ops:contact")).toMatchObject({ nodeId: "box2", nodeLabel: "Studio PC" });
  });

  it("carries unread + in-call / speaking into the visuals", () => {
    const m = modelWith([]);
    const r = withPinnedAgents(m.layout(NOW), {
      contacts: [contact("cmo", { unread: 3 })],
      live: m.agents,
      extra: (id) => (id === "cmo" ? { inCall: true, speaking: 0.7 } : undefined),
      now: NOW,
    });
    expect(r.pinned.get("agent:cmo:contact")).toMatchObject({ unread: 3, status: "in-call", speaking: 0.7 });
  });

  it("no contacts and no islands: the layout passes through untouched", () => {
    const m = modelWith([agent("agent:main:x")]);
    const base = m.layout(NOW);
    expect(withPinnedAgents(base, { contacts: [], live: m.agents }).layout).toBe(base);
  });

  it("dedupes repeated contacts", () => {
    const m = modelWith([]);
    const r = withPinnedAgents(m.layout(NOW), { contacts: [contact("a"), contact("a")], live: m.agents, now: NOW });
    expect(r.layout.agents.filter((p) => p.key === "agent:a:contact")).toHaveLength(1);
  });
});

describe("pinned labels are never culled", () => {
  it("every pinned agent gets a tag or a chip, even when nothing fits", () => {
    const items = Array.from({ length: 30 }, (_, i) => ({ order: i, key: `k${i}` }));
    const forced: string[] = [];
    const modes = placePinnedLabels(items, { tryTag: () => false, tryChip: () => false, forceChip: (c) => forced.push(c.key) }, 22);
    expect(modes.size).toBe(30);
    expect([...modes.values()].every((m) => m === "chip")).toBe(true);
    expect(forced).toHaveLength(30);
  });

  it("first pinned agents keep full tags; crowded ones collapse to chips", () => {
    // A tiny screen packer: room for 5 tags, chips always fit.
    let room = 5;
    const items = Array.from({ length: 12 }, (_, i) => ({ order: 11 - i }));
    const modes = placePinnedLabels(items, { tryTag: () => room-- > 0, tryChip: () => true, forceChip: () => undefined }, 22);
    const tags = [...modes.entries()].filter(([, m]) => m === "tag").map(([c]) => c.order).sort((a, b) => a - b);
    expect(tags).toEqual([0, 1, 2, 3, 4]);
    expect([...modes.values()].filter((m) => m === "chip")).toHaveLength(7);
  });

  it("caps full tags (phones) so a crowded plaza reads as chips", () => {
    const items = Array.from({ length: 20 }, (_, i) => ({ order: i }));
    const modes = placePinnedLabels(items, { tryTag: () => true, tryChip: () => true, forceChip: () => undefined }, 10);
    expect([...modes.values()].filter((m) => m === "tag")).toHaveLength(10);
    expect(modes.size).toBe(20);
  });

  it("initials for chips", () => {
    expect(initials("Chief Marketing")).toBe("CM");
    expect(initials("cmo")).toBe("CM");
    expect(initials("x")).toBe("X");
  });
});

describe("contact status ring", () => {
  it("in-call > offline > working > online > idle", () => {
    const c = { available: true, working: false, updatedAt: NOW - 60_000 };
    expect(contactStatus(c, { now: NOW })).toBe("online");
    expect(contactStatus({ ...c, updatedAt: NOW - 3_600_000 }, { now: NOW })).toBe("idle");
    expect(contactStatus({ ...c, updatedAt: null }, { now: NOW })).toBe("idle");
    expect(contactStatus({ ...c, working: true }, { now: NOW })).toBe("working");
    expect(contactStatus(c, { liveWorking: true, now: NOW })).toBe("working");
    expect(contactStatus({ ...c, available: false, working: true }, { now: NOW })).toBe("offline");
    expect(contactStatus({ ...c, available: false }, { inCall: true, now: NOW })).toBe("in-call");
  });
});

describe("dock tabs + deep link", () => {
  it("parses /mesh?agent=<id>&tab=…", () => {
    expect(parseMeshDeepLink("?agent=cmo&tab=docs")).toEqual({ agentId: "cmo", tab: "docs" });
    expect(parseMeshDeepLink("?agent=CMO&tab=call")).toEqual({ agentId: "cmo", tab: "call" });
    expect(parseMeshDeepLink("?agent=main")).toEqual({ agentId: "main", tab: "chat" });
    expect(parseMeshDeepLink("?agent=main&tab=bogus")).toEqual({ agentId: "main", tab: "chat" });
    expect(parseMeshDeepLink("?agent=../etc")).toBeNull();
    expect(parseMeshDeepLink("")).toBeNull();
  });

  it("routes tabs", () => {
    expect(normalizeDockTab("activity")).toBe("activity");
    expect(normalizeDockTab("CALL")).toBe("call");
    expect(normalizeDockTab(null, "docs")).toBe("docs");
    expect(defaultDockTab(true)).toBe("chat");
    expect(defaultDockTab(false)).toBe("activity");
  });

  it("keeps the URL in sync with the open dock and preserves other params", () => {
    expect(meshDeepLinkSearch("?x=1", "cmo", "call")).toBe("?x=1&agent=cmo&tab=call");
    expect(meshDeepLinkSearch("?x=1&agent=cmo&tab=call", "main", "chat")).toBe("?x=1&agent=main&tab=chat");
    expect(meshDeepLinkSearch("?x=1&agent=cmo&tab=call", null, null)).toBe("?x=1");
    expect(meshDeepLinkSearch("?agent=cmo&tab=docs", null, null)).toBe("");
    // Round trip.
    expect(parseMeshDeepLink(meshDeepLinkSearch("", "ops", "docs"))).toEqual({ agentId: "ops", tab: "docs" });
  });
});

describe("registerWorldIsland extension point", () => {
  it("adds an island zone to the world and unregisters cleanly", () => {
    const fn = vi.fn();
    const off = onWorldIslandsChange(fn);
    const un = registerWorldIsland({ id: "infinitrade-mansion", name: "Infinitrade Mansion", subtitle: "Trading desk", size: 10, openTab: "infinitrade" });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(worldIslandById("island:infinitrade-mansion")?.name).toBe("Infinitrade Mansion");
    const m = modelWith([]);
    const r = withPinnedAgents(m.layout(NOW), { contacts: [contact("cmo")], live: m.agents, islands: worldIslands(), now: NOW });
    const z = r.layout.zones.find((zz) => zz.id === "island:infinitrade-mansion")!;
    expect(z).toMatchObject({ kind: "island", w: 10, h: 10, openTab: "infinitrade" });
    const plaza = r.layout.zones.find((zz) => zz.id === PINNED_PLAZA_ID)!;
    // Side by side, not overlapping.
    expect(z.c >= plaza.c + plaza.w || z.c + z.w <= plaza.c).toBe(true);
    un();
    expect(worldIslands()).toHaveLength(0);
    expect(fn).toHaveBeenCalledTimes(2);
    off();
  });

  it("rejects unsafe ids", () => {
    expect(() => registerWorldIsland({ id: "../x", name: "x" })).toThrow();
  });
});

describe("docs tied to an agent", () => {
  it("by tag, property or title", () => {
    expect(docTiedToAgent({ tags: ["agent:cmo"] }, "cmo")).toBe(true);
    expect(docTiedToAgent({ properties: { agent: "cmo" } }, "cmo")).toBe(true);
    expect(docTiedToAgent({ title: "CMO weekly plan" }, "cmo", "CMO")).toBe(true);
    expect(docTiedToAgent({ title: "Random" }, "cmo", "CMO")).toBe(false);
    expect(docTiedToAgent({ title: "ab notes" }, "ab", "ab")).toBe(false);
  });
});

describe("mobile bottom sheet", () => {
  it("snaps to the nearest height and follows flicks", () => {
    const vh = 844;
    expect(sheetSnapFor(sheetHeight("peek", vh) + 10, vh)).toBe("peek");
    expect(sheetSnapFor(sheetHeight("half", vh) - 20, vh)).toBe("half");
    expect(sheetSnapFor(vh - 40, vh)).toBe("full");
    // Fast flick up from half → full; down from half → peek.
    expect(sheetSnapFor(sheetHeight("half", vh), vh, -1.2)).toBe("full");
    expect(sheetSnapFor(sheetHeight("half", vh), vh, 1.2)).toBe("peek");
  });

  it("keyboard inset from visualViewport", () => {
    expect(keyboardInset(844, { height: 500, offsetTop: 0 })).toBe(344);
    expect(keyboardInset(844, { height: 820, offsetTop: 0 })).toBe(0);
    expect(keyboardInset(844, null)).toBe(0);
  });
});
