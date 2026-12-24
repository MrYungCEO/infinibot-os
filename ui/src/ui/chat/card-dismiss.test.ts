import { beforeEach, describe, expect, it } from "vitest";

import { _resetCardViews, canonicalSession, cardKey, getCardView, pruneEntries, resolveView, setCardView } from "./card-dismiss";

// Node test env: a minimal in-memory localStorage.
const mem = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, String(v)),
  removeItem: (k: string) => void mem.delete(k),
  clear: () => mem.clear(),
};

describe("chat card dismiss / collapse", () => {
  beforeEach(() => {
    mem.clear();
    _resetCardViews();
  });

  it("canonicalises session aliases", () => {
    expect(canonicalSession("main")).toBe("agent:main:main");
    expect(canonicalSession("agent:main:main")).toBe("agent:main:main");
    expect(canonicalSession("Agent:KV:contact")).toBe("agent:kv:contact");
    expect(canonicalSession("agent:kv")).toBe("agent:kv:main");
    expect(cardKey("main", "schedule", "sch_1")).toBe(cardKey("agent:main:main", "schedule", "sch_1"));
  });

  it("pending cards start open, resolved cards start as a chip", () => {
    expect(resolveView(undefined, false)).toBe("open");
    expect(resolveView(undefined, true)).toBe("chip");
    expect(resolveView("open", true)).toBe("open");
    expect(resolveView("dismissed", false)).toBe("dismissed");
  });

  it("persists across a reload and is shared by alias session keys", () => {
    setCardView("main", "schedule", "sch_a", "dismissed");
    _resetCardViews(); // simulate reload: re-read localStorage
    expect(getCardView("agent:main:main", "schedule", "sch_a", true)).toBe("dismissed");
    expect(getCardView("agent:main:main", "schedule", "sch_b", true)).toBe("chip");
    // Different session = different card state.
    expect(getCardView("agent:kv:main", "schedule", "sch_a", true)).toBe("chip");
  });

  it("caps stored entries, keeping the newest", () => {
    const map: Record<string, { v: "chip"; at: number }> = {};
    for (let i = 0; i < 10; i++) map[`k${i}`] = { v: "chip", at: i };
    expect(Object.keys(pruneEntries(map, 3)).sort()).toEqual(["k7", "k8", "k9"]);
  });
});
