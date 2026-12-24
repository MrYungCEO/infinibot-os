/**
 * Holographic HUD — panel layout model (pure, no DOM).
 *
 * Panels are stored in viewport FRACTIONS (0..1) so a saved layout survives
 * window resizes and the 1440 → 390 jump. The layer converts to px.
 */

export interface HoloPanel {
  /** Unique instance id. */
  id: string;
  /** Registry source id, or "detail" for a detail card. */
  source: string;
  /** For detail cards: the item it shows. */
  itemId?: string;
  /** For detail cards: the list source the item came from. */
  parent?: string;
  /** For live page panels (source "page"): the app route and its title. */
  route?: string;
  label?: string;
  /** False when the page shows a compact card instead of a live frame. */
  embed?: boolean;
  /** Minimised into the tray. */
  min?: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
  pinned: boolean;
  z: number;
}

export interface HoloLayoutStore {
  v: 1;
  current: HoloPanel[];
  saved: Record<string, HoloPanel[]>;
  privacy: boolean;
  quality: QualityPref;
}

export type QualityTier = "high" | "balanced" | "lite";
export type QualityPref = QualityTier | "auto";

export const LAYOUT_KEY = "infinibot.holoHud.v1";
export const LAYOUT_SLOTS = ["Focus", "Ops", "Sales"] as const;

export const MIN_W = 0.16;
export const MIN_H = 0.18;
const MIN_W_PX = 260;
const MIN_H_PX = 180;

let seq = 1;
export function panelId(prefix = "p"): string {
  return `${prefix}${Date.now().toString(36)}${(seq++).toString(36)}`;
}

export function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

/** Keep a panel on screen and above its minimum size (in px for this viewport). */
export function fitPanel(p: HoloPanel, vw: number, vh: number): HoloPanel {
  const minW = Math.min(1, Math.max(MIN_W, MIN_W_PX / Math.max(1, vw)));
  const minH = Math.min(1, Math.max(MIN_H, MIN_H_PX / Math.max(1, vh)));
  const w = clamp(p.w, minW, 1);
  const h = clamp(p.h, minH, 1);
  return { ...p, w, h, x: clamp(p.x, 0, 1 - w), y: clamp(p.y, 0, 1 - h) };
}

/** Default panels the first time (and "Reset"): real data sources, phone-aware. */
export function defaultLayout(vw: number, vh: number): HoloPanel[] {
  const phone = vw < 700;
  if (phone) {
    return [
      // Below the hand-control strip (top) and above the HUD controls (bottom).
      { id: panelId(), source: "tasks", x: 0.03, y: 0.19, w: 0.94, h: 0.33, pinned: false, z: 1 },
      { id: panelId(), source: "agents", x: 0.03, y: 0.54, w: 0.94, h: 0.3, pinned: false, z: 2 },
    ].map((p) => fitPanel(p, vw, vh));
  }
  return [
    { id: panelId(), source: "projects", x: 0.03, y: 0.12, w: 0.25, h: 0.4, pinned: false, z: 1 },
    { id: panelId(), source: "tasks", x: 0.03, y: 0.55, w: 0.25, h: 0.38, pinned: false, z: 2 },
    { id: panelId(), source: "agents", x: 0.72, y: 0.12, w: 0.25, h: 0.4, pinned: false, z: 3 },
    { id: panelId(), source: "schedule", x: 0.72, y: 0.55, w: 0.25, h: 0.38, pinned: false, z: 4 },
  ].map((p) => fitPanel(p, vw, vh));
}

/** Where a newly summoned panel goes: centred on the point, nudged off panels that sit exactly there. */
export function placeNew(source: string, at: { x: number; y: number } | null, vw: number, vh: number, existing: HoloPanel[]): HoloPanel {
  const phone = vw < 700;
  const w = phone ? 0.94 : 0.26;
  const h = phone ? 0.42 : 0.42;
  const cx = at ? at.x / Math.max(1, vw) : 0.5;
  const cy = at ? at.y / Math.max(1, vh) : 0.5;
  let x = phone ? 0.03 : cx - w / 2;
  let y = cy - h / 2;
  for (let i = 0; i < 8 && existing.some((p) => Math.abs(p.x - x) < 0.02 && Math.abs(p.y - y) < 0.02); i += 1) {
    x += 0.025;
    y += 0.03;
  }
  const z = existing.reduce((m, p) => Math.max(m, p.z), 0) + 1;
  return fitPanel({ id: panelId(), source, x, y, w, h, pinned: false, z }, vw, vh);
}

export function bringToFront(panels: HoloPanel[], id: string): HoloPanel[] {
  const top = panels.reduce((m, p) => Math.max(m, p.z), 0);
  const cur = panels.find((p) => p.id === id);
  if (!cur || cur.z === top) return panels;
  return panels.map((p) => (p.id === id ? { ...p, z: top + 1 } : p));
}

/**
 * A fling = a fast release. Velocity in px/ms from the last ~120 ms of drag
 * samples. Pinned panels never fling. Returns the exit direction or null.
 */
export interface DragSample {
  x: number;
  y: number;
  t: number;
}
export const FLING_SPEED = 1.5; // px/ms (~1500 px/s)
export const FLING_MIN_TRAVEL = 140; // px over the whole drag

export function flingVelocity(samples: DragSample[], windowMs = 120): { vx: number; vy: number; speed: number } {
  if (samples.length < 2) return { vx: 0, vy: 0, speed: 0 };
  const last = samples[samples.length - 1];
  let first = samples[0];
  for (let i = samples.length - 2; i >= 0; i -= 1) {
    first = samples[i];
    if (last.t - samples[i].t >= windowMs) break;
  }
  const dt = Math.max(1, last.t - first.t);
  const vx = (last.x - first.x) / dt;
  const vy = (last.y - first.y) / dt;
  return { vx, vy, speed: Math.hypot(vx, vy) };
}

export function isFling(samples: DragSample[], pinned: boolean): { vx: number; vy: number } | null {
  if (pinned || samples.length < 3) return null;
  const travel = Math.hypot(samples[samples.length - 1].x - samples[0].x, samples[samples.length - 1].y - samples[0].y);
  const v = flingVelocity(samples);
  return v.speed >= FLING_SPEED && travel >= FLING_MIN_TRAVEL ? { vx: v.vx, vy: v.vy } : null;
}

/**
 * Snap a dropped panel to the screen edges and to neighbouring panels' edges
 * (side by side or stacked) when within `px`. Pure; fractions in, fractions out.
 */
export function snapPanel(p: HoloPanel, others: HoloPanel[], vw: number, vh: number, px = 18, gap = 10): HoloPanel {
  const tx = px / Math.max(1, vw);
  const ty = px / Math.max(1, vh);
  const gx = gap / Math.max(1, vw);
  const gy = gap / Math.max(1, vh);
  const top = 76 / Math.max(1, vh); // below the HUD chrome
  let { x, y } = p;
  const xs: number[] = [gx, 1 - p.w - gx];
  const ys: number[] = [top, 1 - p.h - gy];
  for (const o of others) {
    if (o.id === p.id || o.min) continue;
    xs.push(o.x + o.w + gx, o.x - p.w - gx, o.x);
    ys.push(o.y + o.h + gy, o.y - p.h - gy, o.y);
  }
  let bx = tx;
  for (const c of xs) if (Math.abs(c - x) < bx) {
    bx = Math.abs(c - x);
    x = c;
  }
  let by = ty;
  for (const c of ys) if (Math.abs(c - y) < by) {
    by = Math.abs(c - y);
    y = c;
  }
  return fitPanel({ ...p, x, y }, vw, vh);
}

// ── persistence ─────────────────────────────────────────────────────────────

function validPanel(x: unknown): HoloPanel | null {
  if (!x || typeof x !== "object") return null;
  const p = x as Record<string, unknown>;
  const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);
  if (typeof p.source !== "string" || !p.source) return null;
  return {
    id: typeof p.id === "string" && p.id ? p.id : panelId(),
    source: p.source,
    ...(typeof p.itemId === "string" ? { itemId: p.itemId } : {}),
    ...(typeof p.parent === "string" ? { parent: p.parent } : {}),
    ...(typeof p.route === "string" && p.route.startsWith("/") && !p.route.startsWith("//") ? { route: p.route.slice(0, 200) } : {}),
    ...(typeof p.label === "string" ? { label: p.label.slice(0, 60) } : {}),
    ...(p.embed === false ? { embed: false } : {}),
    ...(p.min === true ? { min: true } : {}),
    x: clamp(num(p.x, 0.1), 0, 1),
    y: clamp(num(p.y, 0.1), 0, 1),
    w: clamp(num(p.w, 0.25), MIN_W, 1),
    h: clamp(num(p.h, 0.4), MIN_H, 1),
    pinned: p.pinned === true,
    z: Math.max(0, Math.round(num(p.z, 1))),
  };
}

export function sanitizeStore(raw: unknown): HoloLayoutStore | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const panels = (v: unknown) => (Array.isArray(v) ? v.map(validPanel).filter((p): p is HoloPanel => !!p).slice(0, 16) : []);
  const saved: Record<string, HoloPanel[]> = {};
  if (r.saved && typeof r.saved === "object") {
    for (const [k, v] of Object.entries(r.saved as Record<string, unknown>).slice(0, 12)) {
      const name = k.trim().slice(0, 32);
      if (name) saved[name] = panels(v);
    }
  }
  const q = r.quality;
  return {
    v: 1,
    current: panels(r.current),
    saved,
    privacy: r.privacy === true,
    quality: q === "high" || q === "balanced" || q === "lite" || q === "auto" ? q : "auto",
  };
}

type KV = Pick<Storage, "getItem" | "setItem"> | null;
function storage(): KV {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function loadStore(kv: KV = storage()): HoloLayoutStore {
  try {
    const s = sanitizeStore(JSON.parse(kv?.getItem(LAYOUT_KEY) ?? "null"));
    if (s) return s;
  } catch {
    /* corrupt → defaults */
  }
  return { v: 1, current: [], saved: {}, privacy: false, quality: "auto" };
}

export function saveStore(s: HoloLayoutStore, kv: KV = storage()): void {
  try {
    kv?.setItem(LAYOUT_KEY, JSON.stringify(s));
  } catch {
    /* quota / private mode */
  }
}

// ── quality tiers ───────────────────────────────────────────────────────────

/**
 * Auto quality from measured paint FPS. Steps down fast (two bad windows),
 * steps up slowly (four good windows) so it does not oscillate.
 */
export class QualityGovernor {
  tier: QualityTier;
  private bad = 0;
  private good = 0;
  constructor(start: QualityTier = "high") {
    this.tier = start;
  }
  /** Feed one ~1 s FPS sample; returns the (possibly new) tier. */
  sample(fps: number): QualityTier {
    const order: QualityTier[] = ["lite", "balanced", "high"];
    const i = order.indexOf(this.tier);
    if (fps < 42) {
      this.bad += 1;
      this.good = 0;
      if (this.bad >= 2 && i > 0) {
        this.tier = order[i - 1];
        this.bad = 0;
      }
    } else if (fps >= 57) {
      this.good += 1;
      this.bad = 0;
      if (this.good >= 4 && i < order.length - 1) {
        this.tier = order[i + 1];
        this.good = 0;
      }
    } else {
      this.bad = 0;
      this.good = 0;
    }
    return this.tier;
  }
}

/** Mask for privacy mode: keeps length class, never the characters. */
export function maskValue(v: string): string {
  const n = Math.max(4, Math.min(12, v.length));
  return "•".repeat(n);
}

export function maskTitle(v: string): string {
  const words = v.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "••••";
  return words.map((w) => `${w[0].toUpperCase()}${"•".repeat(Math.max(2, Math.min(6, w.length - 1)))}`).join(" ");
}
