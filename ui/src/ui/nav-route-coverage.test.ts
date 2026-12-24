/**
 * Essentials nav (src/shared/nav-model.ts) route coverage: the nav shrank,
 * no page went away. Enumerates EVERY Tab id (TAB_PATHS) and every voice
 * `ui_navigate` page target and proves each one still resolves, has a home
 * in the new nav, and is reachable from Apps › All features / ⌘K.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  GOAL_DEFAULT_MODULES,
  MOBILE_TAB_BAR,
  NAV_ALIAS_PATHS,
  NAV_ESSENTIALS,
  NAV_MODULES,
  SETTINGS_SECTIONS,
  defaultModulesForGoal,
  goalForUseCases,
  moduleForTab,
  navHomeForTab,
  sanitizeModuleIds,
} from "../../../src/shared/nav-model.js";
import { allFeatureGroups, moduleEntryTab, pageStripFor, searchFeatures } from "./nav-catalog";
import { isTabAvailable } from "./plugin-host";
import {
  TAB_GROUPS,
  TAB_PATHS,
  TAB_REDIRECTS,
  inferBasePathFromPathname,
  matchRoute,
  pathForTab,
  resolveTabRedirect,
  tabFromPath,
  type Tab,
} from "./navigation";

const ALL_TABS = Object.keys(TAB_PATHS) as Tab[];
const here = dirname(fileURLToPath(import.meta.url));
const NAV_TARGETS = JSON.parse(
  readFileSync(resolve(here, "../../../src/ui-targets/generated/nav-targets.json"), "utf8"),
) as { targets: Array<{ id: string; kind: string; route?: string; tab?: string }> };

/** Plugin-gated tabs only exist while their plugin is loaded; the catalogue lists them then. */
function landedTabs(): Set<string> {
  return new Set(allFeatureGroups().flatMap((g) => g.tabs));
}

describe("every Tab id still resolves", () => {
  it(`enumerates all ${ALL_TABS.length} tabs`, () => {
    expect(ALL_TABS.length).toBeGreaterThan(150);
    expect(ALL_TABS).toContain("modules");
    expect(ALL_TABS).toContain("settings");
  });

  it.each(ALL_TABS)("%s: its URL opens a real page", (tab) => {
    const m = matchRoute(pathForTab(tab));
    expect(TAB_PATHS[m.tab as keyof typeof TAB_PATHS], `${tab} → ${m.tab}`).toBeTruthy();
    // Only legacy blanks may fall back to the dashboard.
    if (m.tab === "dashboard") expect(["dashboard", "overview", "systems", "image-studio"]).toContain(tab);
    expect(m.tab).toBe(resolveTabRedirect(tab) === tab ? tab : m.tab);
    // Same answer under a Cloud base path.
    expect(matchRoute(pathForTab(tab, "/app"), "/app").tab).toBe(m.tab);
    expect(tabFromPath(pathForTab(tab))).toBe(resolveTabRedirect(tab));
  });

  it.each(ALL_TABS)("%s: has a home in the essentials nav (essential, module or Settings)", (tab) => {
    const target = resolveTabRedirect(tab);
    expect(navHomeForTab(tab) ?? navHomeForTab(target), tab).not.toBeNull();
  });

  it("every available page is listed in Apps › All features (or redirects onto one that is)", () => {
    const listed = landedTabs();
    const missing = ALL_TABS.filter((t) => {
      const target = resolveTabRedirect(t);
      return !listed.has(t) && !listed.has(target) && !["settings"].includes(t);
    });
    // Plugin pages are gated until their plugin loads (isTabAvailable).
    const ungated = missing.filter((t) => isTabAvailable(t));
    expect(ungated).toEqual([]);
    // …and gated plugin pages still have a module home for when they load.
    for (const t of missing) expect(navHomeForTab(t), t).not.toBeNull();
  });

  it("nothing lands in the catch-all 'More' group", () => {
    expect(allFeatureGroups().find((g) => g.key === "more")).toBeUndefined();
  });

  it("legacy control-bus ids still open a real page", () => {
    for (const legacy of ["wallet", "trading", "moltbook"] as Tab[]) {
      expect(matchRoute(pathForTab(legacy)).tab).toBe("dashboard");
    }
  });

  it("the old hard redirects are unchanged", () => {
    expect(TAB_REDIRECTS.chat).toBe("grid");
    expect(TAB_REDIRECTS.robovoice).toBe("voice");
    expect(matchRoute("/oversight")).toEqual({ tab: "reviews", view: "oversight" });
    expect(matchRoute("/debug")).toEqual({ tab: "logs", view: "debug" });
  });
});

describe("deep links and new plain-word aliases", () => {
  it("entity deep links keep working", () => {
    expect(matchRoute("/tasks/fix-login--t123")).toMatchObject({ tab: "projects", detail: { kind: "task" } });
    expect(matchRoute("/projects/acme--p1")).toMatchObject({ tab: "projects", detail: { kind: "project" } });
    expect(matchRoute("/documents/plan--n1")).toMatchObject({ tab: "notes", detail: { kind: "note" } });
    expect(matchRoute("/app/clients/acme--c9", "/app")).toMatchObject({ tab: "clients" });
  });

  it.each(Object.entries(NAV_ALIAS_PATHS))("alias %s → %s", (path, tab) => {
    expect(matchRoute(path).tab).toBe(resolveTabRedirect(tab as Tab));
    expect(tabFromPath(path)).toBe(resolveTabRedirect(tab as Tab));
    expect(matchRoute(`/app${path}`, "/app").tab).toBe(resolveTabRedirect(tab as Tab));
    expect(inferBasePathFromPathname(path)).toBe("");
  });
});

describe("voice ui_navigate targets", () => {
  const pages = NAV_TARGETS.targets.filter((t) => t.kind === "page" && t.route);

  it("cover the new Apps and Settings pages", () => {
    expect(pages.map((p) => p.id)).toEqual(expect.arrayContaining(["page:modules", "page:settings"]));
  });

  it.each(pages.map((p) => [p.id, p.route!, p.tab] as const))("%s (%s) still resolves", (_id, route, tab) => {
    const path = route.split("?")[0]!;
    const m = matchRoute(path);
    expect(TAB_PATHS[m.tab as keyof typeof TAB_PATHS]).toBeTruthy();
    if (tab) expect(navHomeForTab(tab) ?? navHomeForTab(m.tab)).not.toBeNull();
  });
});

describe("the essentials", () => {
  it("are the owner's eight, in order", () => {
    expect(NAV_ESSENTIALS.map((e) => e.label)).toEqual(["Chat", "Voice", "Tasks", "Agents", "App Builder", "Memory", "Files", "Apps"]);
    for (const e of NAV_ESSENTIALS) expect(TAB_PATHS[e.tab as keyof typeof TAB_PATHS]).toBeTruthy();
  });

  it("mobile bottom bar: Chat, Voice, Tasks, Agents, More", () => {
    expect(MOBILE_TAB_BAR).toEqual(["chat", "voice", "tasks", "agents", "more"]);
  });

  it("Tasks / Agents / Memory / Files carry their pages as in-page tabs", () => {
    expect(pageStripFor("schedule")?.items.map((i) => i.tab)).toEqual(["projects", "schedule"]);
    expect(pageStripFor("mesh")?.items.map((i) => i.tab)).toEqual(["agents", "mesh", "activity"]);
    expect(pageStripFor("knowledge-graph" as Tab)).toBeNull(); // redirects into Memory's own sub-tab
    expect(pageStripFor("files")?.items.map((i) => i.tab)).toEqual(["notes", "files"]);
    expect(pageStripFor("webchat")).toBeNull();
  });

  it("Settings: 12 sidebar entries → 4 sections; Logs + Docs moved out", () => {
    const old = TAB_GROUPS.find((g) => g.label === "Settings")!.tabs as readonly string[];
    expect(old).toHaveLength(12);
    expect(SETTINGS_SECTIONS.map((s) => s.label)).toEqual(["Account & plan", "AI & models", "Connections", "Data & backup"]);
    for (const tab of old) {
      const home = navHomeForTab(tab);
      if (tab === "logs") expect(home).toEqual({ kind: "module", id: "owner" });
      else if (tab === "docs") expect(home).toEqual({ kind: "module", id: "home" });
      else expect(home?.kind, tab).toBe("settings");
    }
    expect(navHomeForTab("debug")).toEqual({ kind: "module", id: "owner" });
    expect(pageStripFor("apikeys")?.items.map((i) => i.tab)).toEqual(["setup", "apikeys"]);
  });
});

describe("modules", () => {
  it("about ten, each with icon, blurb and a preview", () => {
    expect(NAV_MODULES.length).toBeGreaterThanOrEqual(10);
    for (const m of NAV_MODULES) {
      expect(m.icon).toBeTruthy();
      expect(m.blurb.length).toBeGreaterThan(10);
      expect(m.preview.length).toBeGreaterThan(0);
    }
  });

  it("plugin pages belong to Plugins", () => {
    expect(moduleForTab("infinitrade-signals")?.id).toBe("plugins");
    expect(moduleForTab("solatrix-wallets")?.id).toBe("plugins");
    expect(moduleForTab("hub")?.id).toBe("business");
    expect(moduleForTab("webchat")).toBeNull();
  });

  it("onboarding goal picks the starting modules", () => {
    expect(defaultModulesForGoal(goalForUseCases(["money"]))).toEqual(["business", "content"]);
    expect(defaultModulesForGoal(goalForUseCases(["business"]))).toEqual(["business", "content"]);
    expect(defaultModulesForGoal(goalForUseCases(["automate"]))).toEqual(["automations", "inbox"]);
    expect(defaultModulesForGoal(goalForUseCases(["assistant"]))).toEqual(["automations", "inbox"]);
    expect(defaultModulesForGoal(goalForUseCases([]))).toEqual([]);
    expect(GOAL_DEFAULT_MODULES.basics).toEqual([]);
    expect(sanitizeModuleIds(["x", "coding", "business", "coding"])).toEqual(["business", "coding"]);
  });

  it("a module opens its first page that is on, else Plugins (never a dead page)", () => {
    for (const m of NAV_MODULES) {
      const t = moduleEntryTab(m.id);
      expect(isTabAvailable(t), `${m.id} → ${t}`).toBe(true);
    }
    expect(moduleEntryTab("coding")).toBe("terminals");
  });

  it("⌘K reaches pages outside the sidebar", () => {
    expect(searchFeatures("terminal").map((r) => r.tab)).toContain("terminals");
    expect(searchFeatures("logs").map((r) => r.tab)).toContain("logs");
    expect(searchFeatures("api keys").map((r) => r.tab)).toContain("apikeys");
  });
});
