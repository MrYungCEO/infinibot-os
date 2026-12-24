/**
 * Data overlay cards (desktop orb phase 3) — pure model.
 *
 * A card request comes from the gateway (an agent's overlay_cards call, or the
 * automatic activity feed while agents use InfiniBot tools). When it carries no
 * items, the cards surface fetches them by kind through the gateway RPCs below.
 */

export type CardKind = "projects" | "tasks" | "clients" | "apps" | "notes" | "activity" | "custom";

export interface CardItem {
  id: string;
  title: string;
  subtitle?: string;
  meta?: string;
  /** 0..1 */
  progress?: number;
  status?: "ok" | "warn" | "muted";
}

export interface CardRequest {
  id: string;
  kind: CardKind;
  title: string;
  agent?: string;
  action?: string;
  items?: CardItem[];
  /** For fetched kinds: search text / projectId filter. */
  query?: string;
  projectId?: string;
  ttlMs?: number;
}

/** kind → the gateway RPC the cards surface reads (null = items only). */
export const CARD_SOURCES: Record<CardKind, { method: string; params?: Record<string, unknown> } | null> = {
  projects: { method: "kanban.projects.list" },
  tasks: { method: "kanban.tasks.list" },
  clients: { method: "clients.list" },
  apps: { method: "mcp.servers.list" },
  notes: { method: "notes.list" },
  activity: null,
  custom: null,
};

export const CARD_KINDS = Object.keys(CARD_SOURCES) as CardKind[];
const MAX_ITEMS = 5;

function arrayOf(res: unknown): Record<string, unknown>[] {
  if (Array.isArray(res)) return res as Record<string, unknown>[];
  if (res && typeof res === "object") {
    for (const k of ["items", "projects", "tasks", "clients", "apps", "servers", "notes", "rows", "data"]) {
      const v = (res as Record<string, unknown>)[k];
      if (Array.isArray(v)) return v as Record<string, unknown>[];
    }
  }
  return [];
}

const s = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");

function shortDate(v: unknown): string {
  const t = typeof v === "number" ? v : Date.parse(s(v));
  if (!Number.isFinite(t) || t <= 0) return "";
  return new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** "in_progress" / "IN-PROGRESS" → "In progress". */
export function humanize(raw: string): string {
  const t = raw.replace(/[_-]+/g, " ").trim();
  if (!t) return "";
  return /[a-z]/.test(t) && t !== t.toLowerCase() ? t : t[0].toUpperCase() + t.slice(1).toLowerCase();
}

/** Error from a card source → a short line for the card. */
export function cardErrorText(err: string): string {
  if (/unknown method|not found|NOT_FOUND/i.test(err)) return "Not set up on this InfiniBot yet";
  if (/forbidden|scope|unauthor/i.test(err)) return "No access from here";
  return "Couldn’t load right now";
}

function statusTone(raw: string): CardItem["status"] {
  const x = raw.toLowerCase();
  if (/(done|complete|active|connected|ok|won|live|running|healthy)/.test(x)) return "ok";
  if (/(block|overdue|error|fail|late|risk|disconnected|lost)/.test(x)) return "warn";
  return "muted";
}

/** Any InfiniBot list payload → up to 5 card rows (defensive about shapes). */
export function toCardItems(kind: CardKind, res: unknown, filter?: { query?: string; projectId?: string }): CardItem[] {
  let rows = arrayOf(res);
  if (filter?.projectId) rows = rows.filter((r) => s(r.projectId) === filter.projectId || s(r.project_id) === filter.projectId);
  const q = filter?.query?.toLowerCase().trim();
  const items: CardItem[] = [];
  for (const r of rows) {
    const title = s(r.name) || s(r.title) || s(r.label) || s(r.displayName) || s(r.company) || s(r.id);
    if (!title) continue;
    if (q && !JSON.stringify(r).toLowerCase().includes(q)) continue;
    const status = s(r.status) || s(r.stage) || s(r.state) || s(r.column) || (r.connected === true ? "connected" : r.connected === false ? "disconnected" : "");
    const due = shortDate(r.dueDate ?? r.due ?? r.deadline);
    const updated = shortDate(r.updatedAt ?? r.updated_at ?? r.lastActivityAt);
    const progress = typeof r.progress === "number" ? Math.max(0, Math.min(1, r.progress > 1 ? r.progress / 100 : r.progress)) : undefined;
    const meta =
      kind === "tasks" ? (due ? `Due ${due}` : s(r.priority)) : kind === "clients" ? s(r.email) || s(r.plan) || updated : kind === "apps" ? s(r.transport) || s(r.type) || `${Array.isArray(r.tools) ? r.tools.length + " tools" : ""}` : updated ? `Updated ${updated}` : "";
    items.push({
      id: s(r.id) || title,
      title: title.slice(0, 80),
      subtitle: (humanize(status) || s(r.description) || s(r.summary)).slice(0, 90) || undefined,
      meta: (kind === "tasks" && !due ? humanize(meta) : meta) || undefined,
      ...(progress !== undefined ? { progress } : {}),
      status: statusTone(status),
    });
    if (items.length >= MAX_ITEMS) break;
  }
  return items;
}

/** Validate an untrusted card request (from the gateway event). */
export function normalizeCardRequest(raw: unknown): CardRequest | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const kind = (CARD_KINDS as string[]).includes(s(r.kind)) ? (s(r.kind) as CardKind) : "custom";
  const title = s(r.title) || (kind === "custom" || kind === "activity" ? "" : kind[0].toUpperCase() + kind.slice(1));
  const items = Array.isArray(r.items)
    ? (r.items as unknown[])
        .map((x, i) => {
          const o = (x && typeof x === "object" ? x : { title: s(x) }) as Record<string, unknown>;
          const t = s(o.title) || s(o.name);
          return t ? ({ id: s(o.id) || String(i), title: t.slice(0, 80), subtitle: s(o.subtitle).slice(0, 90) || undefined, meta: s(o.meta).slice(0, 40) || undefined, status: statusTone(s(o.status)) } as CardItem) : null;
        })
        .filter((x): x is CardItem => x !== null)
        .slice(0, MAX_ITEMS)
    : undefined;
  if (!title && !items?.length) return null;
  const ttl = typeof r.ttlMs === "number" && Number.isFinite(r.ttlMs) ? Math.max(2000, Math.min(60_000, r.ttlMs)) : 9000;
  return {
    id: s(r.id) || `card-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    kind,
    title: title || "InfiniBot",
    agent: s(r.agent) || undefined,
    action: s(r.action) || undefined,
    items,
    query: s(r.query) || undefined,
    projectId: s(r.projectId) || undefined,
    ttlMs: ttl,
  };
}

/** Newest first, at most `max` cards, a re-sent id replaces its card. */
export function pushCard(stack: CardRequest[], card: CardRequest, max = 4): CardRequest[] {
  return [card, ...stack.filter((c) => c.id !== card.id)].slice(0, max);
}
