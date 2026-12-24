/**
 * Holographic HUD — generic panel registry (pure, no DOM).
 *
 * A HoloSource turns one (or a few) read-only gateway RPCs into HoloItems.
 * Built-in sources cover projects, tasks, clients, opportunities, agents,
 * notes, schedule, connected apps and approvals (read-only). Anything else
 * (a plugin, a new store) registers its own with `registerHoloSource()`.
 *
 * Rules every source follows:
 *  - READ ONLY. Sources only call list/get/status methods. The HUD never
 *    resolves an approval, pays, trades, deletes or reveals a secret.
 *  - Real data only: an empty answer becomes an honest empty state, an error
 *    a short reason. Nothing is ever invented.
 *  - Sensitive values (emails, phones, money, keys) are flagged so privacy
 *    mode can hide them on screen (recording).
 */

export type Tone = "ok" | "warn" | "muted" | "live";

export interface HoloField {
  label: string;
  value: string;
  /** Hidden in privacy mode. */
  sensitive?: boolean;
}

export interface HoloItem {
  id: string;
  title: string;
  subtitle?: string;
  meta?: string;
  tone?: Tone;
  /** 0..1 */
  progress?: number;
  /** Detail-card fields (scalars only, already formatted). */
  fields: HoloField[];
  /** Title is itself sensitive (client / person names) — masked in privacy mode. */
  titleSensitive?: boolean;
  /** Route to open the full page for this item (falls back to the source route). */
  route?: string;
}

export interface HoloFetch {
  (method: string, params?: Record<string, unknown>): Promise<unknown>;
}

export interface HoloSource {
  id: string;
  title: string;
  /** Icon key from holo icons (SVG). */
  icon: string;
  /** One-line description shown in the radial menu / list_sources. */
  description: string;
  /** Full page for "Open full page". */
  route: string;
  /** Read the data. Must only call read-only methods. */
  load(fetch: HoloFetch): Promise<HoloItem[]>;
  /** Shown when load() returns []. Honest, short. */
  emptyText: string;
  /** Read-only note shown on the panel (e.g. approvals). */
  readOnlyNote?: string;
  /** Titles are people / companies → masked in privacy mode. */
  titlesSensitive?: boolean;
  /** Refresh interval while a panel is open, ms. */
  refreshMs?: number;
}

// ── helpers ─────────────────────────────────────────────────────────────────

const s = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" && Number.isFinite(v) ? String(v) : "");

/** First array found in a list payload (defensive about shapes). */
export function rowsOf(res: unknown, keys: string[] = []): Record<string, unknown>[] {
  if (Array.isArray(res)) return res.filter((r) => r && typeof r === "object") as Record<string, unknown>[];
  if (res && typeof res === "object") {
    for (const k of [...keys, "items", "rows", "data", "results", "list"]) {
      const v = (res as Record<string, unknown>)[k];
      if (Array.isArray(v)) return v.filter((r) => r && typeof r === "object") as Record<string, unknown>[];
    }
  }
  return [];
}

export function humanize(raw: string): string {
  const t = raw.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  if (!t) return "";
  return /[a-z]/.test(t) && t !== t.toLowerCase() ? t : t[0].toUpperCase() + t.slice(1).toLowerCase();
}

export function toneOf(raw: string): Tone {
  const x = raw.toLowerCase();
  if (/(running|working|in.?progress|live|streaming|active now)/.test(x)) return "live";
  if (/(done|complete|active|connected|configured|ok|won|healthy|enabled|ready)/.test(x)) return "ok";
  if (/(block|overdue|error|fail|late|risk|disconnected|lost|expired|pending)/.test(x)) return "warn";
  return "muted";
}

export function when(v: unknown, now = Date.now()): string {
  const t = typeof v === "number" ? (v < 1e12 ? v * 1000 : v) : Date.parse(s(v));
  if (!Number.isFinite(t) || t <= 0) return "";
  const d = t - now;
  const abs = Math.abs(d);
  const m = Math.round(abs / 60_000);
  const rel = m < 1 ? "now" : m < 60 ? `${m}m` : m < 60 * 24 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
  if (rel === "now") return "now";
  return d >= 0 ? `in ${rel}` : `${rel} ago`;
}

/** Keys whose values are private on a recording. */
export const SENSITIVE_KEY = /(email|phone|mobile|address|amount|price|revenue|value|budget|mrr|arr|cost|spend|balance|income|invoice|fee|salary|rate|token|key|secret|password|iban|card|whatsapp|telegram|handle)/i;
const SKIP_KEY = /^(id|_id|uuid|createdAt|updatedAt|created_at|updated_at|notionId|notion_id|thumbnail|cover|avatar|icon|color|order|position|sort|blocks|content|body|raw|meta|metadata|embedding|vector|options|telegram|sourceRef|details)$/i;
/** Never shown at all, not even unmasked. */
const SECRET_KEY = /(token|secret|password|apikey|api_key|private|credential|seed|mnemonic)/i;

/** Up to `max` scalar fields from a row, formatted, with sensitive flags. */
export function fieldsOf(row: Record<string, unknown>, max = 10, prefer: string[] = []): HoloField[] {
  const out: HoloField[] = [];
  const seen = new Set<string>();
  const keys = [...prefer.filter((k) => k in row), ...Object.keys(row)];
  for (const k of keys) {
    if (seen.has(k) || out.length >= max) continue;
    seen.add(k);
    if (SKIP_KEY.test(k) || SECRET_KEY.test(k)) continue;
    const v = row[k];
    let text = "";
    if (typeof v === "string") text = v.trim();
    else if (typeof v === "number" && Number.isFinite(v)) text = /(At|_at|date|due|time)$/i.test(k) && v > 1e9 ? when(v) : String(v);
    else if (typeof v === "boolean") text = v ? "Yes" : "No";
    else if (Array.isArray(v) && v.every((x) => typeof x === "string")) text = (v as string[]).slice(0, 6).join(", ");
    if (!text) continue;
    if (/(At|_at|date|due)$/i.test(k) && typeof v === "string" && !Number.isNaN(Date.parse(v))) text = when(v) || text;
    out.push({ label: humanize(k.replace(/([a-z])([A-Z])/g, "$1 $2")), value: text.length > 140 ? `${text.slice(0, 139)}…` : text, sensitive: SENSITIVE_KEY.test(k) || /\S+@\S+\.\S+/.test(text) || /^\$|[€£¥]|\bUSD\b/.test(text) });
  }
  return out;
}

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n));
}

function progressOf(r: Record<string, unknown>): number | undefined {
  const p = r.progress ?? r.percent ?? r.completion;
  if (typeof p !== "number" || !Number.isFinite(p)) return undefined;
  return clamp01(p > 1 ? p / 100 : p);
}

function titleOf(r: Record<string, unknown>): string {
  return s(r.name) || s(r.title) || s(r.label) || s(r.displayName) || s(r.company) || s(r.summary) || s(r.id);
}

/** Generic row → item (used by most sources). */
export function genericItem(r: Record<string, unknown>, opts: { route?: string; meta?: string; titleSensitive?: boolean; prefer?: string[] } = {}): HoloItem | null {
  const title = titleOf(r);
  if (!title) return null;
  const status = s(r.status) || s(r.stage) || s(r.state) || s(r.column);
  const progress = progressOf(r);
  const updated = when(r.updatedAt ?? r.updated_at ?? r.lastActivityAt ?? r.createdAt);
  return {
    id: s(r.id) || title,
    title: title.slice(0, 90),
    subtitle: (humanize(status) || s(r.description) || s(r.summary)).slice(0, 100) || undefined,
    meta: opts.meta ?? (updated ? `Updated ${updated}` : undefined),
    tone: toneOf(status),
    ...(progress !== undefined ? { progress } : {}),
    fields: fieldsOf(r, 10, opts.prefer ?? ["status", "stage", "priority", "owner", "assignee", "dueDate", "due"]),
    titleSensitive: opts.titleSensitive,
    route: opts.route,
  };
}

function list(rows: Record<string, unknown>[], map: (r: Record<string, unknown>) => HoloItem | null, max = 40): HoloItem[] {
  const out: HoloItem[] = [];
  for (const r of rows) {
    const it = map(r);
    if (it) out.push(it);
    if (out.length >= max) break;
  }
  return out;
}

/** Try methods in order; the first that answers wins. Errors of the last bubble up. */
async function firstOk(fetch: HoloFetch, calls: Array<[string, Record<string, unknown>?]>): Promise<unknown> {
  let last: unknown = null;
  for (const [m, p] of calls) {
    try {
      return await fetch(m, p ?? {});
    } catch (err) {
      last = err;
    }
  }
  throw last ?? new Error("unavailable");
}

// ── built-in sources ────────────────────────────────────────────────────────

const projects: HoloSource = {
  id: "projects",
  title: "Projects",
  icon: "projects",
  description: "Your projects and their progress",
  route: "/projects",
  emptyText: "No projects yet",
  refreshMs: 30_000,
  async load(fetch) {
    const res = await fetch("kanban.projects.list", {});
    const rows = rowsOf(res, ["projects"]).filter((r) => !r.archived && s(r.status).toLowerCase() !== "archived");
    return list(rows, (r) => genericItem(r, { route: "/projects", prefer: ["status", "client", "owner", "dueDate", "description"] }));
  },
};

const tasks: HoloSource = {
  id: "tasks",
  title: "Tasks",
  icon: "tasks",
  description: "Open tasks across your projects",
  route: "/projects",
  emptyText: "No open tasks",
  refreshMs: 20_000,
  async load(fetch) {
    const res = await fetch("kanban.tasks.list", {});
    const rows = rowsOf(res, ["tasks"]).filter((r) => !/^(done|complete|completed|archived|cancelled)$/i.test(s(r.status) || s(r.column)) && !r.archived);
    rows.sort((a, b) => Number(b.updatedAt ?? 0) - Number(a.updatedAt ?? 0));
    return list(rows, (r) => {
      const it = genericItem(r, { route: "/projects", prefer: ["status", "priority", "assignee", "agentId", "dueDate", "projectName"] });
      if (!it) return null;
      const due = when(r.dueDate ?? r.due);
      it.meta = due ? `Due ${due}` : humanize(s(r.priority)) || it.meta;
      return it;
    });
  },
};

const clients: HoloSource = {
  id: "clients",
  title: "Clients",
  icon: "clients",
  description: "Client accounts (names hidden in privacy mode)",
  route: "/clients",
  emptyText: "No clients yet",
  titlesSensitive: true,
  refreshMs: 60_000,
  async load(fetch) {
    const res = await firstOk(fetch, [["clients.list", {}], ["business.clients.list", {}]]);
    return list(rowsOf(res, ["clients"]), (r) => {
      const it = genericItem(r, { route: "/clients", titleSensitive: true, prefer: ["status", "company", "plan", "email", "phone", "value"] });
      if (it && s(r.company) && s(r.company) !== it.title) it.subtitle = s(r.company);
      return it;
    });
  },
};

const opportunities: HoloSource = {
  id: "opportunities",
  title: "Opportunities",
  icon: "opportunities",
  description: "Open deals and opportunities",
  route: "/opportunities",
  emptyText: "No opportunities logged",
  titlesSensitive: true,
  refreshMs: 60_000,
  async load(fetch) {
    const res = await fetch("opportunity.list", {});
    return list(rowsOf(res, ["opportunities"]), (r) => genericItem(r, { route: "/opportunities", titleSensitive: true, prefer: ["stage", "status", "value", "amount", "probability", "owner", "closeDate"] }));
  },
};

const agents: HoloSource = {
  id: "agents",
  title: "Agents",
  icon: "agents",
  description: "Your agents and what is running right now",
  route: "/agents",
  emptyText: "No agents configured",
  refreshMs: 8_000,
  async load(fetch) {
    const [agentsRes, runsRes] = await Promise.allSettled([fetch("agents.list", {}), fetch("subagents.list", { limit: 20 })]);
    const out: HoloItem[] = [];
    if (runsRes.status === "fulfilled") {
      for (const r of rowsOf(runsRes.value, ["subagents", "runs"])) {
        const live = r.live === true || /running|working|starting/i.test(s(r.status));
        if (!live) continue;
        const title = s(r.label) || s(r.task).slice(0, 60) || s(r.runId);
        if (!title) continue;
        const pct = typeof r.progress === "number" ? clamp01(r.progress / 100) : undefined;
        out.push({
          id: `run:${s(r.runId) || title}`,
          title,
          subtitle: (s(r.currentCheckpoint) || s(r.lastUpdate) || humanize(s(r.status))).slice(0, 100),
          meta: [s(r.backend), s(r.age)].filter(Boolean).join(" · ") || undefined,
          tone: "live",
          ...(pct !== undefined && pct > 0 ? { progress: pct } : {}),
          fields: fieldsOf(r, 8, ["status", "backend", "task", "currentCheckpoint", "startedBy", "age"]),
          route: "/subagents",
        });
        if (out.length >= 12) break;
      }
    }
    if (agentsRes.status === "fulfilled") {
      const rows = rowsOf(agentsRes.value, ["agents"]);
      for (const r of rows) {
        const identity = (r.identity && typeof r.identity === "object" ? r.identity : {}) as Record<string, unknown>;
        const title = s(identity.name) || s(r.name) || s(r.id);
        if (!title) continue;
        out.push({
          id: `agent:${s(r.id) || title}`,
          title,
          subtitle: (s(identity.theme) || s(r.description) || s(r.role) || s(r.model)).slice(0, 100) || undefined,
          meta: s(r.id) && s(r.id) !== title ? s(r.id) : undefined,
          tone: "muted",
          fields: fieldsOf(r, 8, ["id", "role", "model", "workspace"]),
          route: "/agents",
        });
        if (out.length >= 40) break;
      }
    } else if (runsRes.status === "rejected") {
      throw agentsRes.reason;
    }
    return out;
  },
};

const notes: HoloSource = {
  id: "notes",
  title: "Notes",
  icon: "notes",
  description: "Recent notes",
  route: "/notes",
  emptyText: "No notes yet",
  refreshMs: 60_000,
  async load(fetch) {
    const res = await fetch("notes.list", {});
    const rows = rowsOf(res, ["notes"]);
    rows.sort((a, b) => Date.parse(s(b.updatedAt) || "0") - Date.parse(s(a.updatedAt) || "0") || Number(b.updatedAt ?? 0) - Number(a.updatedAt ?? 0));
    return list(rows, (r) => {
      const it = genericItem(r, { route: "/notes", prefer: ["folder", "tags", "projectId"] });
      if (!it) return null;
      const body = s(r.content) || s(r.body) || s(r.text);
      if (body) {
        const plain = body.replace(/[#*_>`[\]()-]+/g, " ").replace(/\s+/g, " ").trim();
        it.subtitle = plain.slice(0, 100) || it.subtitle;
        it.fields.unshift({ label: "Excerpt", value: plain.slice(0, 280) });
      }
      return it;
    });
  },
};

const schedule: HoloSource = {
  id: "schedule",
  title: "Schedule",
  icon: "schedule",
  description: "What is coming up: calendar, recurring jobs",
  route: "/schedule",
  emptyText: "Nothing scheduled",
  refreshMs: 60_000,
  async load(fetch) {
    let rows: Record<string, unknown>[] = [];
    try {
      rows = rowsOf(await fetch("schedules.list", {}), ["entries", "schedules"]);
    } catch {
      rows = rowsOf(await fetch("cron.list", { includeDisabled: false }), ["jobs"]);
    }
    const now = Date.now();
    const nextOf = (r: Record<string, unknown>): number => {
      const st = (r.state && typeof r.state === "object" ? r.state : {}) as Record<string, unknown>;
      const v = r.nextRunAt ?? r.nextRun ?? r.next ?? r.start ?? r.startAt ?? r.startsAt ?? st.nextRunAtMs ?? r.at;
      const t = typeof v === "number" ? (v < 1e12 ? v * 1000 : v) : Date.parse(s(v));
      return Number.isFinite(t) ? t : Number.POSITIVE_INFINITY;
    };
    rows = rows.filter((r) => r.enabled !== false && nextOf(r) >= now - 60 * 60_000);
    rows.sort((a, b) => nextOf(a) - nextOf(b));
    return list(rows, (r) => {
      const it = genericItem(r, { route: "/schedule", prefer: ["kind", "source", "schedule", "cron", "agentId"] });
      if (!it) return null;
      const n = nextOf(r);
      it.meta = Number.isFinite(n) ? `${when(n)} · ${new Date(n).toLocaleString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" })}` : it.meta;
      const sched = r.schedule && typeof r.schedule === "object" ? s((r.schedule as Record<string, unknown>).expr) : s(r.schedule) || s(r.cron);
      it.subtitle = (humanize(s(r.kind) || s(r.source)) + (sched ? ` · ${sched}` : "")).replace(/^ · /, "") || it.subtitle;
      it.tone = Number.isFinite(n) && n - now < 60 * 60_000 ? "live" : "muted";
      return it;
    });
  },
};

const apps: HoloSource = {
  id: "apps",
  title: "Connected apps",
  icon: "apps",
  description: "Channels and MCP apps connected to InfiniBot",
  route: "/channels",
  emptyText: "No apps connected",
  refreshMs: 60_000,
  async load(fetch) {
    const [ch, mcp] = await Promise.allSettled([fetch("channels.status", {}), fetch("mcp.servers.list", {})]);
    const out: HoloItem[] = [];
    if (ch.status === "fulfilled" && ch.value && typeof ch.value === "object") {
      const v = ch.value as { channels?: Record<string, Record<string, unknown>>; channelLabels?: Record<string, string> };
      for (const [id, st] of Object.entries(v.channels ?? {})) {
        if (!st || typeof st !== "object") continue;
        const configured = st.configured === true || st.running === true || st.connected === true;
        if (!configured) continue;
        const running = st.running === true || st.connected === true;
        out.push({
          id: `ch:${id}`,
          title: v.channelLabels?.[id] || humanize(id),
          subtitle: running ? "Connected" : "Configured",
          meta: "Channel",
          tone: running ? "ok" : "muted",
          fields: fieldsOf(st, 8, ["running", "connected", "mode", "lastError"]),
          route: "/channels",
        });
      }
    }
    if (mcp.status === "fulfilled") {
      for (const r of rowsOf(mcp.value, ["servers"])) {
        const title = s(r.name) || s(r.id);
        if (!title) continue;
        const status = s(r.status) || (r.connected === true ? "connected" : r.connected === false ? "disconnected" : r.enabled === false ? "disabled" : "");
        const tools = Array.isArray(r.tools) ? r.tools.length : typeof r.toolCount === "number" ? r.toolCount : null;
        out.push({
          id: `mcp:${title}`,
          title,
          subtitle: humanize(status) || undefined,
          meta: tools !== null ? `${tools} tools` : "MCP app",
          tone: toneOf(status),
          fields: fieldsOf(r, 8, ["status", "transport", "type", "url"]),
          route: "/mcp",
        });
      }
    }
    if (!out.length && ch.status === "rejected" && mcp.status === "rejected") throw ch.reason;
    return out;
  },
};

const approvals: HoloSource = {
  id: "approvals",
  title: "Approvals",
  icon: "shield",
  description: "Pending approvals (view only)",
  route: "/overview",
  emptyText: "Nothing waiting for you",
  readOnlyNote: "View only. Decide with a real click in the Approvals inbox, never by gesture.",
  refreshMs: 15_000,
  async load(fetch) {
    const res = await fetch("approvals.list", { status: "pending", limit: 50 });
    return list(rowsOf(res, ["approvals"]), (r) => {
      const requester = (r.requester && typeof r.requester === "object" ? r.requester : {}) as Record<string, unknown>;
      const title = s(r.title) || s(r.summary) || s(r.id);
      if (!title) return null;
      const risk = s(r.risk);
      return {
        id: s(r.id) || title,
        title: title.slice(0, 90),
        subtitle: s(r.summary).slice(0, 100) || undefined,
        meta: [s(requester.label) || s(requester.agentId) || s(r.source), when(r.createdAt)].filter(Boolean).join(" · ") || undefined,
        tone: /high|critical/i.test(risk) ? "warn" : "muted",
        fields: [
          ...(risk ? [{ label: "Risk", value: humanize(risk) }] : []),
          ...(s(r.source) ? [{ label: "Source", value: humanize(s(r.source)) }] : []),
          ...(s(requester.label) || s(requester.agentId) ? [{ label: "Requested by", value: s(requester.label) || s(requester.agentId) }] : []),
          ...(r.expiresAt ? [{ label: "Expires", value: when(r.expiresAt) }] : []),
          ...(s(r.summary) ? [{ label: "Summary", value: s(r.summary).slice(0, 280) }] : []),
        ],
        route: "/overview",
      };
    });
  },
};

// ── registry ────────────────────────────────────────────────────────────────

const registry = new Map<string, HoloSource>();
for (const src of [projects, tasks, clients, opportunities, agents, notes, schedule, apps, approvals]) registry.set(src.id, src);

export const BUILTIN_SOURCE_IDS = [...registry.keys()];

/** Add (or replace) a data source. Returns an unregister function. */
export function registerHoloSource(src: HoloSource): () => void {
  if (!/^[a-z][a-z0-9_-]{1,40}$/.test(src.id)) throw new Error(`bad holo source id: ${src.id}`);
  registry.set(src.id, src);
  return () => {
    if (registry.get(src.id) === src) registry.delete(src.id);
  };
}

export function holoSource(id: string): HoloSource | undefined {
  return registry.get(id);
}

export function holoSources(): HoloSource[] {
  return [...registry.values()];
}

/** Fuzzy pick from free text ("show my tasks", "open clients panel"). */
export function matchHoloSource(text: string): HoloSource | undefined {
  const q = text.toLowerCase();
  const alias: Record<string, string[]> = {
    projects: ["project"],
    tasks: ["task", "todo", "to-do", "kanban"],
    clients: ["client", "customer", "crm"],
    opportunities: ["opportunit", "deal", "pipeline", "lead"],
    agents: ["agent", "coder", "running", "sub-agent", "subagent"],
    notes: ["note"],
    schedule: ["schedule", "calendar", "agenda", "cron", "upcoming"],
    apps: ["app", "channel", "integration", "connected", "mcp"],
    approvals: ["approval", "pending", "review"],
  };
  const direct = registry.get(q.trim());
  if (direct) return direct;
  for (const src of registry.values()) {
    const keys = alias[src.id] ?? [src.id, src.title.toLowerCase()];
    if (keys.some((k) => q.includes(k))) return src;
  }
  return undefined;
}

/** Error → short honest line for the panel. */
export function holoErrorText(err: unknown): string {
  const m = String((err as Error)?.message ?? err ?? "");
  if (/unknown method|not found|NOT_FOUND|unsupported/i.test(m)) return "Not set up on this InfiniBot yet";
  if (/forbidden|scope|unauthor|denied/i.test(m)) return "No access from here";
  if (/timeout|timed out/i.test(m)) return "Timed out — will retry";
  if (/not connected|disconnected|closed/i.test(m)) return "Gateway not connected";
  return "Couldn't load right now";
}
