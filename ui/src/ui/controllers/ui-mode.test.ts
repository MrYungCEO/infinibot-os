import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ADVANCED_FEATURES,
  SIMPLE_NAV_ITEMS,
  SIMPLE_SETTINGS_TAB,
  UI_MODE_CACHE_KEY,
  __resetUiModeForTests,
  discoverFeature,
  filterTabsForMode,
  getUiMode,
  hydrateUiMode,
  isSimpleTab,
  onUiModeChange,
  setUiMode,
  showSimpleModeBanner,
} from "./ui-mode";
import { TAB_GROUPS, type Tab } from "../navigation";
import { moduleForTab } from "../../../../src/shared/nav-model.js";

class MemStorage {
  map = new Map<string, string>();
  getItem(k: string) {
    return this.map.has(k) ? this.map.get(k)! : null;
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
  __resetUiModeForTests(null);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const client = (impl: (method: string, params?: unknown) => unknown) => ({
  request: vi.fn(async (method: string, params?: unknown) => impl(method, params)) as never,
});

describe("mode persistence", () => {
  it("defaults to the calm Simple shell before the gateway answers", () => {
    expect(getUiMode()).toBe("simple");
  });

  it("takes the gateway's per-user answer and caches it locally", async () => {
    const c = client(() => ({ mode: "advanced", source: "default-existing" }));
    await hydrateUiMode(c);
    expect(getUiMode()).toBe("advanced");
    expect(storage.getItem(UI_MODE_CACHE_KEY)).toBe("advanced");
  });

  it("the server wins over a stale cache (switched on another device)", async () => {
    storage.setItem(UI_MODE_CACHE_KEY, "simple");
    __resetUiModeForTests("simple");
    await hydrateUiMode(client(() => ({ mode: "advanced" })));
    expect(getUiMode()).toBe("advanced");
  });

  it("an older gateway without ui.mode.* defaults to Simple", async () => {
    await hydrateUiMode(client(() => Promise.reject(new Error("unknown method: ui.mode.get"))));
    expect(getUiMode()).toBe("simple");
  });

  it("a network error keeps the cached choice", async () => {
    __resetUiModeForTests("simple");
    await hydrateUiMode(client(() => Promise.reject(new Error("socket closed"))));
    expect(getUiMode()).toBe("simple");
  });

  it("a switch made while the first ui.mode.get is in flight is not undone by its stale answer", async () => {
    let answer: (v: unknown) => void = () => {};
    const slow = client((method) =>
      method === "ui.mode.get" ? new Promise((r) => (answer = r)) : { ok: true },
    );
    const pending = hydrateUiMode(slow);
    await setUiMode("simple", slow);
    answer({ mode: "advanced" });
    await pending;
    expect(getUiMode()).toBe("simple");
  });

  it("setUiMode is optimistic, cached and persisted with ui.mode.set", async () => {
    const seen: string[] = [];
    onUiModeChange((m) => seen.push(m));
    const c = client(() => ({ ok: true }));
    expect(await setUiMode("advanced", c)).toBe(true);
    expect(getUiMode()).toBe("advanced");
    expect(storage.getItem(UI_MODE_CACHE_KEY)).toBe("advanced");
    expect((c.request as any).mock.calls[0]).toEqual(["ui.mode.set", { mode: "advanced" }]);
    expect(seen).toEqual(["advanced"]);
  });
});

describe("essentials nav", () => {
  const allSidebarTabs = TAB_GROUPS.flatMap((g) => g.tabs as readonly Tab[]);

  it("Essentials: Chat, Voice, Tasks, Agents, App Builder, Memory, Files, Apps", () => {
    expect(SIMPLE_NAV_ITEMS.map((i) => i.label)).toEqual([
      "Chat",
      "Voice",
      "Tasks",
      "Agents",
      "App Builder",
      "Memory",
      "Files",
      "Apps",
    ]);
    expect(SIMPLE_NAV_ITEMS.map((i) => i.tab)).toEqual([
      "webchat",
      "voice",
      "projects",
      "agents",
      "workspace",
      "memory",
      "notes",
      "modules",
    ]);
    expect(SIMPLE_SETTINGS_TAB).toBe("settings");
  });

  it("owner tools are no longer essentials", () => {
    for (const tab of ["cdo", "logs", "terminals", "hub", "infinitrade"] as Tab[]) {
      expect(isSimpleTab(tab)).toBe(false);
    }
    for (const tab of ["agents", "mesh", "memory", "schedule", "files", "voice", "apikeys", "channels"] as Tab[]) {
      expect(isSimpleTab(tab)).toBe(true);
    }
  });

  it("filtering keeps essentials + Settings in Essentials, everything in Show everything", () => {
    const simple = filterTabsForMode(allSidebarTabs, "simple");
    expect(simple).toEqual(expect.arrayContaining(["webchat", "voice", "projects", "agents", "memory", "notes", "files", "setup"]));
    expect(simple).not.toContain("terminals");
    expect(filterTabsForMode(allSidebarTabs, "advanced")).toEqual(allSidebarTabs);
  });
});

describe("no Simple-mode banner", () => {
  it("never shows: every page opens cleanly from ⌘K, Apps and deep links", () => {
    for (const tab of ["terminals", "infinitrade", "webchat", "mesh"] as Tab[]) {
      expect(showSimpleModeBanner(tab, "simple")).toBe(false);
      expect(showSimpleModeBanner(tab, "advanced")).toBe(false);
    }
  });
});

describe("discovery", () => {
  it("suggests the module a message asks for", () => {
    expect(discoverFeature("Can you help me trade forex today?", "simple")?.module).toBe("plugins");
    expect(discoverFeature("I want an AI receptionist to answer phone calls", "simple")?.id).toBe("phones");
    expect(discoverFeature("automate this every morning", "simple")?.module).toBe("automations");
    expect(discoverFeature("Reply to my emails", "simple")?.module).toBe("inbox");
  });
  it("stays quiet for everyday chat, in Show everything, and for pinned modules", () => {
    expect(discoverFeature("Write a poem about the sea", "simple")).toBeNull();
    expect(discoverFeature("Summarise this document", "simple")).toBeNull();
    expect(discoverFeature("Can you help me trade forex today?", "advanced")).toBeNull();
    expect(discoverFeature("Reply to my emails", "simple", ["inbox"])).toBeNull();
  });
  it("every feature opens a real page in the module it names", () => {
    for (const f of ADVANCED_FEATURES) {
      if (f.module) expect([f.module, "inbox"]).toContain(moduleForTab(f.tab)?.id ?? (f.tab === "channels" ? "inbox" : null));
      else expect(isSimpleTab(f.tab)).toBe(true);
    }
  });
});
