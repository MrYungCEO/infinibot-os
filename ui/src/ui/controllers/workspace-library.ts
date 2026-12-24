/**
 * App Builder › Library: types, requests and small pure helpers for
 * <ib-ws-library>. Gateway RPCs: src/gateway/server-methods/workspace-library.ts.
 */
import type { AppViewState } from "../app-view-state.js";
import type { GatewayBrowserClient } from "../gateway.js";
import { forgeSrc } from "./workspace-forge.js";
import { getPreviewUrl, getWorkspaceState, reloadPreview, startWorkspaceServer } from "./workspace.js";
import { sendPreviewCommand } from "./workspace-live.js";

export type LibraryTab = "themes" | "components" | "motion" | "media";

export type LibraryPack = {
  id: string;
  name: string;
  description: string;
  keywords?: string[];
  bestFor?: string[];
  hoverStyle?: string;
  defaultMode?: "light" | "dark";
  fonts?: Record<string, string>;
  swatches?: Partial<Record<"light" | "dark", Record<string, string>>>;
  preview?: string | null;
  builtin?: boolean;
};
export type LibraryComponent = {
  id: string;
  library: string;
  name: string;
  license: string;
  licenseClass: string;
  category: string | null;
  tags?: string[];
  card?: string;
  sourceUrl?: string | null;
  preview: string | null;
};
export type LibraryHoverPick = { id: string; role: string };
export type LibraryItemView = {
  id: string;
  kind: "component" | "image";
  name: string;
  library?: string;
  license?: string;
  page: string;
  file: string;
  entrance?: string | null;
  hover?: LibraryHoverPick | null;
};
export type LibraryCreditView = { file: string; title: string | null; creator: string | null; licence: string; licenceName: string; licenceUrl: string | null; landing: string | null; required: boolean };
export type LibraryAppView = {
  supported: boolean;
  reason?: string;
  kind?: string;
  theme?: { id: string; name: string; mode: "light" | "dark"; brand?: string | null } | null;
  items?: LibraryItemView[];
  motions?: Array<{ id: string; page: string; selector: string; entrance?: string | null; hover?: LibraryHoverPick | null }>;
  credits?: LibraryCreditView[];
  undo?: string | null;
};
export type LibraryKey = { id: string; name: string; env: string; help: string; set: boolean };
export type LibraryStatus = { online: boolean; installed: boolean; keys: LibraryKey[]; app: LibraryAppView | null };
export type LibraryPreset = { id: string; name: string; roles: string[]; intensity: string; styles: string[]; desc: string };
export type LibraryPhoto = { ref: string; title: string | null; creator: string | null; source: string; licence: string; licenceName: string; licenceUrl: string | null; landing: string | null };
export type LibraryAppImage = { id: string; file: string; src: string; alt: string; missing: "empty" | "placeholder" | "not-found" | null; query: string };
export type LibraryJob = { id: string; prompt: string; status: "queued" | "preparing" | "generating" | "done" | "error"; etaSec: number | null; item: LibraryPhoto | null; error: string | null };
export type BrandMatchView = { colours: string[]; from: "app" | "logo"; matches: Array<{ id: string; mode: "light" | "dark"; reason: string; brand: string }> };
export type LibraryPlace = "end" | "start" | "before" | "after";
export type LibrarySelection = { selector: string; tag: string; text: string; html: string };

/** What the panel tells the App Builder after a change. */
export type LibraryChange = { selector?: string; label: string };

export const COMPONENT_CATEGORIES: Array<{ id: string; label: string }> = [
  { id: "", label: "Popular" },
  { id: "hero", label: "Hero" },
  { id: "pricing", label: "Pricing" },
  { id: "testimonial", label: "Reviews" },
  { id: "faq", label: "FAQ" },
  { id: "cta", label: "Call to action" },
  { id: "bento", label: "Features" },
  { id: "stats", label: "Numbers" },
  { id: "form", label: "Forms" },
  { id: "navigation", label: "Menus" },
  { id: "footer", label: "Footers" },
  { id: "gallery", label: "Galleries" },
  { id: "logo-cloud", label: "Logos" },
  { id: "background", label: "Backgrounds" },
  { id: "text-effect", label: "Text effects" },
  { id: "button", label: "Buttons" },
  { id: "card", label: "Cards" },
  { id: "chart", label: "Charts" },
  { id: "calendar", label: "Calendars" },
  { id: "table", label: "Tables" },
];

export const HOVER_ROLES: Array<{ id: string; label: string }> = [
  { id: "card", label: "Cards" },
  { id: "button", label: "Buttons" },
  { id: "media", label: "Photos" },
  { id: "link", label: "Links" },
  { id: "nav", label: "Menus" },
  { id: "stat", label: "Numbers" },
  { id: "row", label: "Lists" },
  { id: "icon", label: "Icons" },
  { id: "input", label: "Fields" },
  { id: "pricing", label: "Prices" },
];
export const ENTRANCE_ROLES: Array<{ id: string; label: string }> = [
  { id: "all", label: "All" },
  { id: "section", label: "Sections" },
  { id: "heading", label: "Headings" },
  { id: "card", label: "Cards" },
  { id: "grid", label: "Grids" },
  { id: "media", label: "Photos" },
  { id: "stat", label: "Numbers" },
  { id: "button", label: "Buttons" },
];

/** /v1/previews/... or generated/... → a URL the browser may load (through the gateway). */
export function libraryImage(ref: string | null | undefined, ticket?: string | null): string | null {
  if (!ref) return null;
  const path = ref.startsWith("/v1/previews/") ? `preview/${ref.slice(13)}` : ref.startsWith("generated/") ? ref : null;
  return path ? forgeSrc(`/api/workspace/library/${path}`, ticket) : null;
}

export function licenceTone(c: { licenseClass: string }): { label: string; free: boolean; hint: string } {
  if (c.licenseClass === "own") return { label: "InfiniBot", free: true, hint: "Made by InfiniBot. Use it anywhere." };
  if (c.licenseClass === "permissive") return { label: "Free", free: true, hint: "Open licence. Free for business use." };
  return { label: "Check licence", free: false, hint: "Free to use in your site, but you may not resell it as a component." };
}

/** The added section (if any) the user clicked in the preview. */
export function selectedItemId(sel: LibrarySelection | null): string | null {
  return sel ? (/^\[data-ib-item="([^"]+)"\]$/.exec(sel.selector.replace(/\\/g, ""))?.[1] ?? null) : null;
}

export function selectionLabel(sel: LibrarySelection): string {
  const text = sel.text.replace(/\s+/g, " ").trim();
  const names: Record<string, string> = { section: "Section", header: "Header", footer: "Footer", nav: "Menu", article: "Card", img: "Photo", button: "Button", a: "Link", h1: "Heading", h2: "Heading", h3: "Heading" };
  const name = names[sel.tag] ?? "Element";
  return text ? `${name}: ${text.length > 34 ? `${text.slice(0, 33).trimEnd()}…` : text}` : name;
}

export function pageLabel(page: string): string {
  return page === "/" ? "Home page" : page.replace(/^\//, "").replace(/\.html?$/i, "");
}

/** A fitting preset for the current style; avoids repeating the last pick. */
export function surprisePreset(presets: LibraryPreset[], role: string, style: string | null, last: string | null, random = Math.random): LibraryPreset | null {
  const byRole = presets.filter((p) => p.id !== "none" && (role === "all" || p.roles.includes(role)));
  const styled = style ? byRole.filter((p) => p.styles.includes(style)) : byRole;
  const fresh = (styled.length > 1 ? styled : byRole).filter((p) => p.id !== last);
  return fresh[Math.floor(random() * fresh.length)] ?? null;
}

/** Main colours of a picture (RGBA bytes), strongest first. Greys count only when nothing else is there. */
export function dominantColours(px: Uint8ClampedArray | number[], max = 4): string[] {
  const bins = new Map<string, { n: number; r: number; g: number; b: number; c: number }>();
  for (let i = 0; i < px.length; i += 4) {
    const [r, g, b, a] = [px[i]!, px[i + 1]!, px[i + 2]!, px[i + 3]!];
    if (a < 160) continue;
    const hi = Math.max(r, g, b);
    const lo = Math.min(r, g, b);
    if (lo > 238) continue;
    const key = `${r >> 5}.${g >> 5}.${b >> 5}`;
    const bin = bins.get(key) ?? { n: 0, r: 0, g: 0, b: 0, c: 0 };
    bin.n++;
    bin.r += r;
    bin.g += g;
    bin.b += b;
    bin.c += (hi - lo) / 255;
    bins.set(key, bin);
  }
  const hex = (v: number) => Math.round(v).toString(16).padStart(2, "0");
  const list = [...bins.values()]
    .map((b) => ({ rgb: [b.r / b.n, b.g / b.n, b.b / b.n] as const, score: b.n * (0.08 + (b.c / b.n) ** 1.2) }))
    .sort((a, b) => b.score - a.score);
  const out: Array<readonly [number, number, number]> = [];
  for (const { rgb } of list) {
    if (out.some((o) => Math.abs(o[0] - rgb[0]) + Math.abs(o[1] - rgb[1]) + Math.abs(o[2] - rgb[2]) < 90)) continue;
    out.push(rgb);
    if (out.length >= max) break;
  }
  return out.map((c) => `#${hex(c[0])}${hex(c[1])}${hex(c[2])}`);
}

export function jobText(job: LibraryJob): string {
  if (job.status === "queued") return job.etaSec ? `Waiting for the graphics card, about ${Math.max(1, Math.round(job.etaSec / 60))} min` : "Waiting for the graphics card";
  if (job.status === "preparing") return "Getting the image model ready";
  if (job.status === "generating") return "Making your picture";
  return job.status === "done" ? "Done" : (job.error ?? "Something went wrong");
}

// ── App Builder glue ─────────────────────────────────────────────────

export function setLibraryOpen(state: AppViewState, open: boolean): void {
  const ws = getWorkspaceState(state);
  ws.libraryOpen = open;
  ws.mobileSurface = open ? "library" : "chat";
  state.requestUpdate?.();
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Show a change: start the preview when it is off, reload it, then scroll to what was added. */
export async function showLibraryChange(state: AppViewState, client: GatewayBrowserClient, change: LibraryChange): Promise<void> {
  const ws = getWorkspaceState(state);
  const app = ws.selectedId;
  if (!getPreviewUrl(ws) || (ws.runtimeServer && ["stopped", "error"].includes(ws.runtimeServer.status))) {
    if (!ws.runtimeDetection?.missingDependencies) await startWorkspaceServer(state, client, false);
    for (let i = 0; i < 40 && ws.selectedId === app && ws.runtimeServer?.status !== "ready"; i++) await wait(400);
  }
  if (ws.selectedId !== app) return;
  reloadPreview(state);
  if (!change.selector) return;
  for (let i = 0; i < 12; i++) {
    await wait(i ? 500 : 900);
    if (ws.selectedId !== app) return;
    try {
      await sendPreviewCommand("highlight", { selector: change.selector, label: change.label, durationMs: 3200 }, 1500);
      return;
    } catch {
      /* page still loading */
    }
  }
}
