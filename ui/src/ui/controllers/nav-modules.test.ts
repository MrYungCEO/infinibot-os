import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  NAV_MODULES_CACHE_KEY,
  __resetNavModulesForTests,
  hydrateNavModules,
  isModulePinned,
  navGoal,
  isPagePinned,
  pinnedModuleIds,
  pinnedPageTabs,
  reorderPagePins,
  setModulePinned,
  setPagePinned,
} from "./nav-modules";

class MemStorage {
  map = new Map<string, string>();
  getItem(k: string) {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.map.set(k, v);
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
}

let storage: MemStorage;
beforeEach(() => {
  storage = new MemStorage();
  vi.stubGlobal("localStorage", storage);
  __resetNavModulesForTests();
});
afterEach(() => vi.unstubAllGlobals());

const client = (impl: (method: string, params?: unknown) => unknown) => ({
  request: vi.fn(async (method: string, params?: unknown) => impl(method, params)) as never,
});

describe("pinned modules", () => {
  it("takes the gateway's per-user pins + goal and caches them", async () => {
    await hydrateNavModules(client(() => ({ pinned: ["content", "business", "bogus"], goal: "money" })));
    expect(pinnedModuleIds()).toEqual(["content", "business"]);
    expect(navGoal()).toBe("money");
    expect(JSON.parse(storage.getItem(NAV_MODULES_CACHE_KEY)!).pinned).toEqual(["content", "business"]);
  });

  it("an older gateway without ui.modules.* keeps the local copy", async () => {
    __resetNavModulesForTests(["coding"]);
    await hydrateNavModules(client(() => Promise.reject(new Error("unknown method: ui.modules.get"))));
    expect(pinnedModuleIds()).toEqual(["coding"]);
  });

  it("Add to sidebar is optimistic and saved with ui.modules.pin", async () => {
    const c = client(() => ({ ok: true }));
    await setModulePinned("research", true, c);
    expect(isModulePinned("research")).toBe(true);
    expect((c.request as any).mock.calls[0]).toEqual(["ui.modules.pin", { id: "research", pinned: true }]);
    await setModulePinned("research", false, c);
    expect(isModulePinned("research")).toBe(false);
  });

  it("a stale ui.modules.get answer does not undo a pin made meanwhile", async () => {
    let answer: (v: unknown) => void = () => {};
    const slow = client((m) => (m === "ui.modules.get" ? new Promise((r) => (answer = r)) : { ok: true }));
    const p = hydrateNavModules(slow);
    await setModulePinned("coding", true, slow);
    answer({ pinned: [], goal: "basics" });
    await p;
    expect(pinnedModuleIds()).toEqual(["coding"]);
  });
});

describe("page pins (Pin to Simple view)", () => {
  it("pins a page through the same ui.modules.pin RPC, keeps modules separate, survives hydrate", async () => {
    const calls: unknown[] = [];
    const c = client((m, p) => {
      calls.push([m, p]);
      return m === "ui.modules.get" ? { pinned: ["coding", "page:workflows"], goal: "basics" } : {};
    });
    await setModulePinned("coding", true, c);
    await setPagePinned("workflows", true, c);
    expect(calls).toContainEqual(["ui.modules.pin", { id: "page:workflows", pinned: true }]);
    expect(pinnedModuleIds()).toEqual(["coding"]);
    expect(pinnedPageTabs()).toEqual(["workflows"]);
    expect(isPagePinned("workflows")).toBe(true);
    await hydrateNavModules(c);
    expect(pinnedPageTabs()).toEqual(["workflows"]);
    expect(JSON.parse(storage.getItem(NAV_MODULES_CACHE_KEY)!).pinned).toEqual(["coding", "page:workflows"]);
  });

  it("reorders and unpins", async () => {
    const calls: unknown[] = [];
    const c = client((m, p) => (calls.push([m, p]), {}));
    await setPagePinned("workflows", true, c);
    await setPagePinned("terminals", true, c);
    await reorderPagePins(["terminals", "workflows"], c);
    expect(pinnedPageTabs()).toEqual(["terminals", "workflows"]);
    expect(calls.at(-1)).toEqual(["ui.modules.set", { pinned: ["page:terminals", "page:workflows"] }]);
    await setPagePinned("terminals", false, c);
    expect(pinnedPageTabs()).toEqual(["workflows"]);
  });
});
