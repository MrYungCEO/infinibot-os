/**
 * Pinned agents in the 3D Agent Mesh — DOM-free, three-free, unit-tested.
 *
 * Pinned agents are the sidebar agent contacts (chat/agent-contacts-store.ts):
 * each owns ONE stable chat session `agent:<id>:contact`. This module merges
 * them into the shared MeshWorldModel layout so EVERY pinned agent always has
 * an avatar in the 3D world, idle or busy:
 *
 *   - a contact whose session is live in the model keeps its live placement
 *     (it walks to its desk while it works) and is only marked as pinned;
 *   - every other contact stands at its home spot on the "Pinned agents"
 *     plaza island (a stable ring slot by pin order).
 *
 * It also owns the tiny island extension point (`registerWorldIsland`) other
 * features use to plug their own island into the 3D world (Infinitrade
 * mansion, …), the dock-tab / deep-link helpers (`/mesh?agent=<id>&tab=chat`)
 * and the contact status rules the scene draws as rings.
 */
import type { MeshAgent } from "../../views/agent-ops/activity-map";
import type { MeshWorldLayout, PlacedAgent, WorldZone } from "../../views/agent-ops/mesh-world-model";
import { propsFor } from "../../views/agent-ops/mesh-world-model";

// ── contact status ─────────────────────────────────────────────────────────

export type ContactStatus = "in-call" | "working" | "online" | "idle" | "offline";

/** The bits of an AgentContactRow this module reads (kept structural: no store import). */
export interface PinnedContactLike {
  agentId: string;
  sessionKey: string;
  name: string;
  label?: string;
  available: boolean;
  working: boolean;
  updatedAt: number | null;
  unread: number;
}

/** "Online" for this long after the contact chat last moved; idle after. */
export const CONTACT_ONLINE_MS = 15 * 60_000;

export function contactStatus(
  c: Pick<PinnedContactLike, "available" | "working" | "updatedAt">,
  opts: { inCall?: boolean; liveWorking?: boolean; now?: number } = {},
): ContactStatus {
  if (opts.inCall) return "in-call";
  if (!c.available) return "offline";
  if (c.working || opts.liveWorking) return "working";
  const now = opts.now ?? Date.now();
  return c.updatedAt && now - c.updatedAt < CONTACT_ONLINE_MS ? "online" : "idle";
}

export const CONTACT_STATUS_LABEL: Record<ContactStatus, string> = {
  "in-call": "On call",
  working: "Working",
  online: "Online",
  idle: "Idle",
  offline: "Offline",
};

/** Ring colours (hex ints) — the scene + the dock share them. */
export const CONTACT_STATUS_COLOR: Record<ContactStatus, number> = {
  "in-call": 0x22c55e,
  working: 0xf5c451,
  online: 0x38bdf8,
  idle: 0x9a9488,
  offline: 0x4b4b55,
};

/** What the scene needs per pinned avatar (keyed by the avatar's session key). */
export interface PinnedVisual {
  agentId: string;
  name: string;
  status: ContactStatus;
  unread: number;
  /** Federation node id when the agent runs on another node ("local" otherwise). */
  nodeId: string;
  nodeLabel: string | null;
  /** 0..1 live agent speech level while on a call. */
  speaking: number;
  /** Pin order (0 = first) — crowded plazas keep the first ones as full tags. */
  order: number;
}

// ── island extension point ─────────────────────────────────────────────────

export interface WorldIslandDef {
  /** Stable id (zone id becomes `island:<id>`). Lowercase, path-safe. */
  id: string;
  name: string;
  subtitle?: string;
  /** Hex edge in tiles (default 8). */
  size?: number;
  /** Accent (hex int). */
  accent?: number;
  /** Optional page to open from the island's panel (a tab id). */
  openTab?: string;
  /** Clicked in the world: return true when handled (the default zone panel stays closed). */
  onSelect?: () => boolean | void;
}

const islands = new Map<string, WorldIslandDef>();
const islandListeners = new Set<() => void>();

/**
 * Plug an island into the 3D Agent Mesh (e.g. the Infinitrade mansion). The
 * world lays registered islands out along the south edge next to the pinned
 * plaza; agents whose `pluginId`/`nodeId` don't match stay where they are.
 * Returns an unregister function. Safe to call before the 3D chunk mounts.
 */
export function registerWorldIsland(def: WorldIslandDef): () => void {
  const id = (def.id || "").trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id)) throw new Error(`invalid world island id: ${JSON.stringify(def.id)}`);
  const entry = { ...def, id };
  islands.set(id, entry);
  for (const fn of islandListeners) fn();
  return () => {
    if (islands.get(id) !== entry) return;
    islands.delete(id);
    for (const fn of islandListeners) fn();
  };
}

export function worldIslands(): WorldIslandDef[] {
  return [...islands.values()];
}

export function onWorldIslandsChange(fn: () => void): () => void {
  islandListeners.add(fn);
  return () => islandListeners.delete(fn);
}

export function worldIslandById(zoneId: string): WorldIslandDef | undefined {
  return zoneId.startsWith("island:") ? islands.get(zoneId.slice(7)) : undefined;
}

// ── layout merge ───────────────────────────────────────────────────────────

export const PINNED_PLAZA_ID = "pinned-plaza";

/** Plaza edge (tiles) for `n` pinned agents: room for two rings + the centre spire. */
export function plazaSize(n: number): number {
  return Math.max(8, Math.min(20, Math.round(6 + Math.sqrt(Math.max(1, n)) * 2.2)));
}

/** Home spot `i` of `n` on the plaza (tile offsets from its centre): rings of 8, 14, 20, … */
export function plazaSlot(i: number, n: number, size: number): { dc: number; dr: number } {
  let ring = 0;
  let start = 0;
  let cap = 8;
  while (i >= start + cap) {
    start += cap;
    ring++;
    cap = 8 + ring * 6;
  }
  const count = Math.max(1, Math.min(cap, n - start));
  const idx = i - start;
  const r0 = Math.max(2.8, size * 0.2);
  // Hex platform: stay inside its inradius (≈0.85 × half the edge).
  const r = Math.min(size * 0.425 - 0.6, r0 + ring * 1.7);
  // Start at the front (south, toward the default camera) and go round.
  const a = Math.PI / 2 + (idx / count) * Math.PI * 2 + ring * 0.21;
  return { dc: Math.cos(a) * r, dr: Math.sin(a) * r };
}

export interface PinnedMergeInput {
  contacts: readonly PinnedContactLike[];
  /** Live agents of the model (session key → agent). */
  live: ReadonlyMap<string, MeshAgent>;
  islands?: readonly WorldIslandDef[];
  /** Per-contact extras (call state, speaking level), keyed by agent id. */
  extra?: (agentId: string) => { inCall?: boolean; speaking?: number } | undefined;
  /** Federation node display names. */
  nodeName?: (nodeId: string) => string | undefined;
  now?: number;
}

export interface PinnedMergeResult {
  layout: MeshWorldLayout;
  /** Avatar session key → visual, for every pinned contact (all of them are placed). */
  pinned: Map<string, PinnedVisual>;
  /** Synthetic agents standing on the plaza (not in the live model), by session key. */
  synthetic: Map<string, MeshAgent>;
}

/**
 * Merge pinned contacts (+ registered islands) into a model layout.
 * Pure: the input layout is not mutated.
 */
export function withPinnedAgents(base: MeshWorldLayout, input: PinnedMergeInput): PinnedMergeResult {
  const now = input.now ?? Date.now();
  const zones = base.zones.map((z) => ({ ...z }));
  const agents = base.agents.slice();
  const links = base.links.slice();
  const pinned = new Map<string, PinnedVisual>();
  const synthetic = new Map<string, MeshAgent>();
  const contacts = dedupeContacts(input.contacts);
  const extraIslands = (input.islands ?? []).filter((d) => !zones.some((z) => z.id === `island:${d.id}`));
  if (!contacts.length && !extraIslands.length) return { layout: base, pinned, synthetic };

  // South edge, below the station + anything already laid out there.
  let maxR = base.bounds.maxR;
  let minC = base.bounds.minC;
  let maxC = base.bounds.maxC;
  const midC = 12;
  const placedAt = new Map(agents.map((p) => [p.key, p] as const));
  const zoneById = new Map(zones.map((z) => [z.id, z] as const));
  const row = maxR + 4;
  let cursorRight = midC;
  let cursorLeft = midC;

  if (contacts.length) {
    const size = plazaSize(contacts.length);
    const plaza: WorldZone = {
      id: PINNED_PLAZA_ID,
      kind: "island",
      name: "Pinned agents",
      subtitle: `${contacts.length} pinned`,
      c: midC - size / 2,
      r: row,
      w: size,
      h: size,
      accent: 0xd4af37,
      status: "online",
      occupants: 0,
      busy: 0,
      props: propsFor("island", size, size),
    };
    zones.push(plaza);
    zoneById.set(plaza.id, plaza);
    cursorRight = midC + size / 2 + 2;
    cursorLeft = midC - size / 2 - 2;
    links.push({ from: { c: midC, r: base.bounds.maxR }, to: { c: midC, r: row + size / 2 }, kind: "federation", zoneId: plaza.id });
    const center = { c: midC, r: row + size / 2 };

    contacts.forEach((c, i) => {
      const key = c.sessionKey;
      const ex = input.extra?.(c.agentId);
      const live = input.live.get(key);
      const remote = findRemote(input.live, c.agentId);
      const nodeId = live?.nodeId || remote?.nodeId || "local";
      const visual: PinnedVisual = {
        agentId: c.agentId,
        name: c.label || c.name || c.agentId,
        status: contactStatus(c, { inCall: ex?.inCall, liveWorking: !!live && isWorkingStatus(live.status), now }),
        unread: Math.max(0, c.unread | 0),
        nodeId,
        nodeLabel: nodeId !== "local" ? input.nodeName?.(nodeId) ?? nodeId : null,
        speaking: Math.max(0, Math.min(1, ex?.speaking ?? 0)),
        order: i,
      };
      pinned.set(key, visual);
      const existing = placedAt.get(key);
      if (existing) {
        // Live: keep its placement, but a resting contact goes home instead of a rest pod.
        if (existing.where !== "bed") return;
        const idx = agents.indexOf(existing);
        const zone = zoneById.get(existing.zoneId);
        if (zone) zone.occupants = Math.max(0, zone.occupants - 1);
        agents.splice(idx, 1);
      }
      const slot = plazaSlot(i, contacts.length, size);
      const agent: MeshAgent = live
        ? live
        : {
            sessionKey: key,
            agentId: c.agentId,
            label: visual.name,
            status: visual.status === "working" ? "running" : "idle",
            nodeId: "local",
            progress: 0,
            currentTask: visual.status === "working" ? "Replying in chat" : "",
          };
      if (!live) synthetic.set(key, agent);
      agents.push({
        key,
        agent,
        state: visual.status === "working" ? "working" : "idle",
        c: center.c + slot.dc,
        r: center.r + slot.dr,
        zoneId: PINNED_PLAZA_ID,
        where: "island",
      } satisfies PlacedAgent);
      plaza.occupants++;
      if (visual.status === "working") plaza.busy++;
    });
    maxR = Math.max(maxR, row + size);
    minC = Math.min(minC, plaza.c);
    maxC = Math.max(maxC, plaza.c + size);
  }

  // Registered islands: alternate right / left of the plaza along the same row.
  extraIslands.forEach((d, i) => {
    const size = Math.max(6, Math.min(16, d.size ?? 8));
    const right = i % 2 === 0;
    const c = right ? cursorRight : cursorLeft - size;
    if (right) cursorRight += size + 2;
    else cursorLeft -= size + 2;
    const z: WorldZone = {
      id: `island:${d.id}`,
      kind: "island",
      name: d.name,
      subtitle: d.subtitle ?? "",
      c,
      r: row,
      w: size,
      h: size,
      accent: d.accent ?? 0xd4af37,
      status: "online",
      openTab: d.openTab,
      occupants: 0,
      busy: 0,
      props: propsFor("island", size, size),
    };
    zones.push(z);
    links.push({ from: { c: midC, r: base.bounds.maxR }, to: { c: c + size / 2, r: row + size / 2 }, kind: "federation", zoneId: z.id });
    maxR = Math.max(maxR, row + size);
    minC = Math.min(minC, c);
    maxC = Math.max(maxC, c + size);
  });

  return {
    layout: { zones, agents, links, bounds: { minC, minR: base.bounds.minR, maxC, maxR } },
    pinned,
    synthetic,
  };
}

function dedupeContacts(list: readonly PinnedContactLike[]): PinnedContactLike[] {
  const seen = new Set<string>();
  const out: PinnedContactLike[] = [];
  for (const c of list) {
    if (!c?.sessionKey || seen.has(c.sessionKey)) continue;
    seen.add(c.sessionKey);
    out.push(c);
  }
  return out;
}

function findRemote(live: ReadonlyMap<string, MeshAgent>, agentId: string): MeshAgent | undefined {
  for (const a of live.values()) if (a.agentId === agentId && a.nodeId && a.nodeId !== "local") return a;
  return undefined;
}

function isWorkingStatus(status: string | undefined): boolean {
  const s = (status ?? "").toLowerCase();
  return s === "running" || s === "working" || s === "active" || s === "busy" || s === "streaming" || s === "thinking";
}

// ── label declutter: pinned tags never hide ─────────────────────────────────

export type PinnedLabelMode = "tag" | "chip";

/**
 * Declutter pinned agents' labels: in pin order, each gets its full name tag
 * when it fits (and fewer than `maxTags` tags are up), else a compact chip
 * when that fits, else a chip forced in anyway. Every input gets a mode —
 * a pinned agent's label is never hidden.
 */
export function placePinnedLabels<T extends { order: number }>(
  items: readonly T[],
  ops: { tryTag: (c: T) => boolean; tryChip: (c: T) => boolean; forceChip: (c: T) => void },
  maxTags: number,
): Map<T, PinnedLabelMode> {
  const out = new Map<T, PinnedLabelMode>();
  let tags = 0;
  for (const c of [...items].sort((a, b) => a.order - b.order)) {
    if (tags < maxTags && ops.tryTag(c)) {
      tags++;
      out.set(c, "tag");
      continue;
    }
    if (!ops.tryChip(c)) ops.forceChip(c);
    out.set(c, "chip");
  }
  return out;
}

/** Two-letter initials for a compact chip ("Chief Marketing" → "CM", "cmo" → "CM"). */
export function initials(name: string): string {
  const words = (name || "").trim().split(/[\s_-]+/).filter(Boolean);
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  const w = words[0] ?? "?";
  return w.slice(0, 2).toUpperCase();
}

// ── dock tabs + deep link ──────────────────────────────────────────────────

export type DockTab = "chat" | "call" | "docs" | "activity";
export const DOCK_TABS: readonly DockTab[] = ["chat", "call", "docs", "activity"];

export function normalizeDockTab(v: string | null | undefined, fallback: DockTab = "chat"): DockTab {
  const t = (v ?? "").trim().toLowerCase();
  return (DOCK_TABS as readonly string[]).includes(t) ? (t as DockTab) : fallback;
}

/** `?agent=<id>&tab=chat|call|docs|activity` → what to open (agent ids are normalised). */
export function parseMeshDeepLink(search: string): { agentId: string; tab: DockTab; key?: string } | null {
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  } catch {
    return null;
  }
  const raw = (params.get("agent") ?? "").trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(raw)) return null;
  // `key` = one specific run (session key), when an agent has several.
  const key = (params.get("key") ?? "").trim();
  return { agentId: raw, tab: normalizeDockTab(params.get("tab")), ...(key ? { key } : {}) };
}

/** Rewrite a URL's search for the open dock (null agent clears it). Keeps other params. */
export function meshDeepLinkSearch(search: string, agentId: string | null, tab: DockTab | null): string {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  if (agentId) {
    params.set("agent", agentId);
    if (tab) params.set("tab", tab);
    else params.delete("tab");
  } else {
    params.delete("agent");
    params.delete("tab");
  }
  params.delete("key");
  const s = params.toString();
  return s ? `?${s}` : "";
}

/** Default dock tab for an avatar: pinned contacts open on Chat, live runs on Activity. */
export function defaultDockTab(isPinned: boolean): DockTab {
  return isPinned ? "chat" : "activity";
}

/** Tag every doc created from the dock so the agent's Docs tab finds it again. */
export function agentDocTag(agentId: string): string {
  return `agent:${agentId}`;
}

/** Is this document tied to `agentId` (tag, `agent` property, or its title/path mentions the agent)? */
export function docTiedToAgent(
  doc: { tags?: string[]; properties?: Record<string, unknown>; title?: string },
  agentId: string,
  agentName?: string,
): boolean {
  if (doc.tags?.includes(agentDocTag(agentId))) return true;
  const prop = doc.properties?.agent;
  if (prop === agentId || (Array.isArray(prop) && prop.includes(agentId))) return true;
  const title = (doc.title ?? "").toLowerCase();
  const name = (agentName ?? "").trim().toLowerCase();
  return !!name && name.length >= 3 && title.includes(name);
}

// ── mobile bottom sheet ─────────────────────────────────────────────────────

export type SheetSnap = "peek" | "half" | "full";

/** Sheet height (px) for a snap inside a `vh` px tall host. */
export function sheetHeight(snap: SheetSnap, vh: number): number {
  // Full leaves the page's 2D/3D pill (top-left, ~56 px) visible above the sheet.
  if (snap === "full") return Math.max(240, vh - 58);
  if (snap === "half") return Math.round(Math.max(300, vh * 0.58));
  return Math.round(Math.max(200, Math.min(320, vh * 0.36)));
}

/** Where a released drag settles: a flick (|v| > 0.6 px/ms) goes one step that way, else the nearest snap. */
export function sheetSnapFor(height: number, vh: number, velocity = 0): SheetSnap {
  const order: SheetSnap[] = ["peek", "half", "full"];
  const hs = order.map((s) => sheetHeight(s, vh));
  let nearest = 0;
  for (let i = 1; i < hs.length; i++) if (Math.abs(hs[i] - height) < Math.abs(hs[nearest] - height)) nearest = i;
  if (Math.abs(velocity) > 0.6) {
    // velocity < 0 = finger moving up = taller.
    const cur = hs.findIndex((h, i) => i === hs.length - 1 || height < (h + hs[i + 1]) / 2);
    const next = velocity < 0 ? Math.min(order.length - 1, cur + 1) : Math.max(0, cur - 1);
    return order[next];
  }
  return order[nearest];
}

/** Keyboard inset (px) from window.visualViewport: how much of the layout viewport the keyboard covers. */
export function keyboardInset(innerHeight: number, vv: { height: number; offsetTop: number } | null | undefined): number {
  if (!vv) return 0;
  const inset = Math.round(innerHeight - vv.height - vv.offsetTop);
  return inset > 60 ? inset : 0;
}

// ── pin / unpin from the world (same store as the sidebar) ─────────────────

/** The slice of AgentContactsController the world uses (structural, for tests). */
export interface PinStore {
  state: { contacts: ReadonlyArray<{ agentId: string }> };
  applySelection(selected: Set<string>): Promise<void>;
  unpin(agentId: string): Promise<void>;
}

/** Pin / unpin `agentId` through the sidebar contacts store, so both lists stay one. */
export async function setAgentPinned(store: PinStore, agentId: string, pin: boolean): Promise<void> {
  const pinned = store.state.contacts.some((c) => c.agentId === agentId);
  if (pin === pinned) return;
  if (pin) {
    const ids = new Set(store.state.contacts.map((c) => c.agentId));
    ids.add(agentId);
    await store.applySelection(ids);
  } else await store.unpin(agentId);
}
