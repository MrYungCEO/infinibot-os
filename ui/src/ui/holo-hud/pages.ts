/**
 * Holographic HUD — page catalog for the page picker.
 *
 * Every InfiniBot page from the nav catalog can become a live PANEL on the
 * HUD: a same-origin `?embed=1` frame (chromeless, see components/embed-host)
 * that hand control can drive (the bridge descends into same-origin frames,
 * and its safety guard still blocks destructive / payment / trading /
 * approval / secret actions inside them).
 *
 * Some pages are deliberately NOT embedded and show an honest compact card
 * with "Open full page" instead: heavy 3D/WebGL scenes, pages that grab the
 * microphone/camera, and pages that hold secrets.
 */
import { NAV_CATALOG_GROUPS, iconForTab, pathForTab, titleForTab, type Tab } from "../navigation.js";

export interface HoloPage {
  tab: string;
  title: string;
  group: string;
  route: string;
  /** Nav icon name (rendered by the layer through its own icon set when known). */
  icon: string;
  embed: boolean;
  /** Why it is not embedded (shown on the compact card). */
  reason?: string;
}

/** Pages that never run inside a HUD panel, and why. */
export const NO_EMBED: Record<string, string> = {
  voice: "Voice uses the microphone; it runs full screen so only one call is live.",
  mesh: "The 3D agent mesh needs the whole GPU; open it full page.",
  office: "The 3D office needs the whole GPU; open it full page.",
  browser: "The remote browser streams video; open it full page.",
  apikeys: "Holds API keys; open it full page with a real mouse.",
  access: "Holds access keys; open it full page with a real mouse.",
  transfer: "Backup and transfer can move secrets; open it full page.",
};

/** Business pages a plugin may contribute; listed when the route exists. */
const EXTRA: Array<{ tab: string; group: string }> = [
  { tab: "clients", group: "Business" },
  { tab: "opportunities", group: "Business" },
  { tab: "business-hq", group: "Business" },
  { tab: "hub", group: "Business" },
  { tab: "knowledge-graph", group: "Agents" },
];

let cache: HoloPage[] | null = null;

export function holoPages(basePath = ""): HoloPage[] {
  if (cache && !basePath) return cache;
  const out: HoloPage[] = [];
  const seen = new Set<string>();
  const add = (tab: string, group: string) => {
    if (seen.has(tab)) return;
    let route = "";
    let title = "";
    let icon = "holo";
    try {
      route = pathForTab(tab as Tab, basePath);
      title = titleForTab(tab as Tab);
      icon = String(iconForTab(tab as Tab) ?? "holo");
    } catch {
      return;
    }
    if (!route || !title) return;
    seen.add(tab);
    const reason = NO_EMBED[tab];
    out.push({ tab, title, group, route, icon, embed: !reason, ...(reason ? { reason } : {}) });
  };
  for (const g of NAV_CATALOG_GROUPS) for (const t of g.tabs) add(t, g.label);
  for (const e of EXTRA) add(e.tab, e.group);
  if (!basePath) cache = out;
  return out;
}

/** Search by title, tab id or group (voice transcripts included). */
export function searchPages(pages: HoloPage[], query: string): HoloPage[] {
  const q = query
    .toLowerCase()
    .replace(/\b(open|show|the|my|page|pages|panel|panels|and|please)\b/g, " ")
    .replace(/[^a-z0-9 -]+/g, " ")
    .trim();
  if (!q) return pages;
  const words = q.split(/\s+/).filter(Boolean);
  const score = (p: HoloPage) => {
    const hay = `${p.title} ${p.tab} ${p.group}`.toLowerCase();
    let s = 0;
    for (const w of words) {
      if (p.title.toLowerCase() === w || p.tab === w) s += 5;
      else if (p.title.toLowerCase().startsWith(w)) s += 3;
      else if (hay.includes(w)) s += 1;
      else if (w.length > 3 && hay.includes(w.slice(0, -1))) s += 1;
    }
    return s;
  };
  return pages
    .map((p) => ({ p, s: score(p) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .map((x) => x.p);
}

/** URL for a live panel: same origin, chromeless. */
export function embedUrl(route: string): string {
  const u = new URL(route, location.origin);
  u.searchParams.set("embed", "1");
  u.searchParams.set("holo", "panel");
  return u.pathname + u.search;
}

/** How many live page frames run at once per quality tier. */
export const LIVE_PAGE_CAP: Record<"high" | "balanced" | "lite", number> = { high: 3, balanced: 2, lite: 1 };

/**
 * Which page panels get a live frame: visible (not minimised) ones, most
 * recently focused first (highest z), up to the cap. The rest show a paused card.
 */
export function livePagePanels<T extends { id: string; source: string; z: number; min?: boolean; route?: string; embed?: boolean }>(panels: T[], cap: number): Set<string> {
  return new Set(
    panels
      .filter((p) => p.source === "page" && !p.min && p.embed !== false)
      .sort((a, b) => b.z - a.z)
      .slice(0, Math.max(0, cap))
      .map((p) => p.id),
  );
}
