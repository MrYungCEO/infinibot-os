/**
 * Layer 3 of the essentials nav: EVERY page, grouped the way the new nav
 * thinks about it (essentials → modules → Settings). Feeds the Apps page's
 * "All features" list, the Essentials sidebar's ⌘K page search, and the
 * in-page tab strips of essentials / Settings sections.
 *
 * Built from src/shared/nav-model.ts + navigation.ts so nothing can drift:
 * a page that exists in TAB_PATHS but has no home is listed under "More"
 * (the route-coverage test keeps that group empty).
 */

import {
  NAV_ESSENTIALS,
  NAV_MODULES,
  SETTINGS_HOME_TAB,
  SETTINGS_SECTIONS,
  essentialById,
  navHomeForTab,
  settingsSectionById,
  type NavHome,
} from "../../../src/shared/nav-model.js";
import {
  TAB_PATHS,
  TAB_REDIRECTS,
  SUBVIEW_ROUTES,
  navSearchTermsForTab,
  titleForTab,
  type Tab,
} from "./navigation.js";
import { isTabAvailable, pluginNavLabel, pluginNavSections } from "./plugin-host.js";

export interface FeatureGroup {
  /** "essential:tasks", "module:business", "settings:ai", "more". */
  key: string;
  kind: NavHome["kind"] | "more";
  id: string;
  label: string;
  icon: string;
  blurb: string;
  tabs: Tab[];
}

/** A page you can land on directly (not a hard redirect to somewhere else). */
export function isLandingTab(tab: string): boolean {
  if (!(tab in TAB_PATHS)) return false;
  const t = tab as Tab;
  return !TAB_REDIRECTS[t] || Boolean(SUBVIEW_ROUTES[t]);
}

function landingTabs(list: readonly string[]): Tab[] {
  return [...new Set(list)].filter((t) => isLandingTab(t) && isTabAvailable(t)) as Tab[];
}

/** Every routable page, by its home in the new nav. */
export function allFeatureGroups(): FeatureGroup[] {
  const groups: FeatureGroup[] = [];
  const seen = new Set<string>();
  const add = (g: FeatureGroup) => {
    g.tabs = g.tabs.filter((t) => !seen.has(t));
    g.tabs.forEach((t) => seen.add(t));
    if (g.tabs.length) groups.push(g);
  };
  for (const e of NAV_ESSENTIALS) {
    add({
      key: `essential:${e.id}`,
      kind: "essential",
      id: e.id,
      label: e.label,
      icon: e.icon,
      blurb: e.blurb,
      tabs: landingTabs([e.tab, ...e.tabs, ...(e.also ?? [])]),
    });
  }
  const pluginTabs = pluginNavSections().flatMap((s) => s.items.map((i) => i.tab as string));
  for (const m of NAV_MODULES) {
    const prefixed = Object.keys(TAB_PATHS).filter((t) => m.prefixes?.some((p) => t.startsWith(p)));
    const fromPlugins = m.id === "plugins" ? pluginTabs.filter((t) => !navHomeForTab(t)) : [];
    add({
      key: `module:${m.id}`,
      kind: "module",
      id: m.id,
      label: m.label,
      icon: m.icon,
      blurb: m.blurb,
      tabs: landingTabs([...m.tabs, ...(m.also ?? []), ...prefixed, ...fromPlugins]),
    });
  }
  for (const s of SETTINGS_SECTIONS) {
    add({
      key: `settings:${s.id}`,
      kind: "settings",
      id: s.id,
      label: `Settings · ${s.label}`,
      icon: s.icon,
      blurb: s.blurb,
      tabs: landingTabs([...s.tabs, ...(s.also ?? [])]),
    });
  }
  const rest = landingTabs(Object.keys(TAB_PATHS)).filter((t) => !seen.has(t) && t !== SETTINGS_HOME_TAB);
  add({ key: "more", kind: "more", id: "more", label: "More", icon: "moreVertical", blurb: "Everything else.", tabs: rest });
  return groups;
}

export function featureLabel(tab: Tab): string {
  return pluginNavLabel(tab) ?? titleForTab(tab);
}

/** ⌘K over every page (essentials, modules, Settings, plugin pages). */
export function searchFeatures(query: string, limit = 8): Array<{ tab: Tab; label: string; group: string }> {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const out: Array<{ tab: Tab; label: string; group: string; rank: number }> = [];
  for (const g of allFeatureGroups()) {
    for (const tab of g.tabs) {
      const label = featureLabel(tab);
      const l = label.toLowerCase();
      let rank = -1;
      if (l.startsWith(q)) rank = 0;
      else if (l.includes(q)) rank = 1;
      else if (g.label.toLowerCase().includes(q)) rank = 2;
      else if (navSearchTermsForTab(tab).some((s) => s.toLowerCase().includes(q))) rank = 3;
      if (rank >= 0) out.push({ tab, label, group: g.label.replace(/^Settings · /, "Settings"), rank });
    }
  }
  return out
    .sort((a, b) => a.rank - b.rank)
    .slice(0, limit)
    .map(({ rank: _r, ...rest }) => rest);
}

/**
 * In-page tabs for the page on screen: the essential's tabs (Tasks → Projects
 * & board / Schedule) or the Settings section's pages. Empty when the page
 * isn't part of a multi-page essential or a Settings section.
 */
export function pageStripFor(tab: Tab): {
  key: string;
  title: string;
  items: Array<{ tab: Tab; label: string }>;
} | null {
  const home = navHomeForTab(tab);
  if (home?.kind === "essential") {
    const e = essentialById(home.id);
    if (!e || e.tabs.length < 2) return null;
    const items = landingTabs(e.tabs).map((t) => ({ tab: t, label: e.tabLabels?.[t] ?? featureLabel(t) }));
    return items.length > 1 ? { key: `essential:${e.id}`, title: e.label, items } : null;
  }
  if (home?.kind === "settings" && home.id !== "home") {
    const s = settingsSectionById(home.id);
    if (!s) return null;
    const items = landingTabs(s.tabs).map((t) => ({ tab: t, label: s.tabLabels[t] ?? featureLabel(t) }));
    return { key: `settings:${s.id}`, title: `Settings · ${s.label}`, items };
  }
  return null;
}

/** Which strip entry is "on" for the page on screen (sub-pages light their parent). */
export function activeStripTab(tab: Tab, items: ReadonlyArray<{ tab: Tab }>): Tab | null {
  if (items.some((i) => i.tab === tab)) return tab;
  return null;
}

/**
 * Where a module's entry opens: its first page that's on right now. A module
 * whose pages all come from a plugin that is off opens Plugins (turn it on
 * there) — never a dead page.
 */
export function moduleEntryTab(moduleId: string): Tab {
  const m = NAV_MODULES.find((x) => x.id === moduleId);
  const first = m?.tabs.find((t) => isLandingTab(t) && isTabAvailable(t));
  return (first ?? "plugins") as Tab;
}

/** True when none of a module's pages are on (its plugin is off). */
export function moduleNeedsPlugin(moduleId: string): boolean {
  const m = NAV_MODULES.find((x) => x.id === moduleId);
  return !m?.tabs.some((t) => isLandingTab(t) && isTabAvailable(t));
}
