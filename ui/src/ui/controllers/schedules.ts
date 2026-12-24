/**
 * Unified schedules — client side of `schedules.*` (server: src/schedules/aggregate.ts).
 *
 * Every schedule InfiniBot runs (cron jobs, workflow schedules, scheduled agent
 * tasks, Daily Review, reminders, Content Studio posting, heartbeats, workflow
 * loops, system timers, active goal + queue runs) as one list for the Schedule page's "All schedules"
 * tab, the "Recurring" tab (Daily / Weekly / Monthly / Custom cron) and the
 * calendar overlay. Pure helpers are exported for tests and the chat cards.
 */

export type ScheduleSource =
  | "cron"
  | "scheduled-task"
  | "daily-review"
  | "reminder"
  | "content-posting"
  | "heartbeat"
  | "workflow-loop"
  | "systemd"
  | "goal"
  | "queue";

export type CadenceBucket = "hourly" | "daily" | "weekly" | "monthly" | "custom" | "once" | "event";
export type ScheduleAction = "run" | "toggle" | "edit" | "delete" | "history";

export type Cadence =
  | { kind: "cron"; expr: string; tz?: string }
  | { kind: "every"; everyMs: number; anchorMs?: number }
  | { kind: "at"; atMs: number }
  | { kind: "event"; label: string };

export interface ScheduleEntry {
  id: string;
  source: ScheduleSource;
  sourceId: string;
  name: string;
  description?: string;
  cadence: Cadence;
  cadenceLabel: string;
  bucket: CadenceBucket;
  tz: string;
  enabled: boolean;
  nextRunAtMs: number | null;
  upcoming: number[];
  lastRunAtMs: number | null;
  lastStatus: "ok" | "error" | "skipped" | "running" | null;
  lastError?: string;
  owner: string | null;
  target: string;
  workflowId?: string;
  category?: string;
  actions: ScheduleAction[];
  manageHref?: string;
}

export interface ScheduleRun {
  at: number;
  status: string;
  durationMs?: number;
  error?: string;
  summary?: string;
}

export const SOURCE_LABEL: Record<ScheduleSource, string> = {
  cron: "Cron job",
  "scheduled-task": "Agent task",
  "daily-review": "Daily Review",
  reminder: "Reminder",
  "content-posting": "Content posting",
  heartbeat: "Heartbeat",
  "workflow-loop": "Workflow loop",
  systemd: "System timer",
  goal: "Goal run",
  queue: "Queue run",
};

export const BUCKET_LABEL: Record<CadenceBucket, string> = {
  daily: "Daily",
  weekly: "Weekly",
  monthly: "Monthly",
  hourly: "Hourly & frequent",
  custom: "Custom cron",
  event: "Other cadences",
  once: "One-time",
};

/** Recurring section order (one-time schedules are not recurring). */
export const RECURRING_BUCKETS: CadenceBucket[] = ["daily", "weekly", "monthly", "hourly", "custom", "event"];

export interface SchedulesState {
  loading: boolean;
  error: string | null;
  entries: ScheduleEntry[];
  sources: Array<{ source: ScheduleSource; count: number; error?: string }>;
  ownerTz: string;
  loadedAt: number | null;
  filter: { source: ScheduleSource | ""; query: string };
  history: Record<string, ScheduleRun[] | "loading">;
  expanded: string | null;
  busyId: string | null;
  supported: boolean | null;
}

export function initialSchedulesState(): SchedulesState {
  return {
    loading: false,
    error: null,
    entries: [],
    sources: [],
    ownerTz: localTz(),
    loadedAt: null,
    filter: { source: "", query: "" },
    history: {},
    expanded: null,
    busyId: null,
    supported: null,
  };
}

export function localTz(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

// ── Pure helpers ───────────────────────────────────────────────────────────

/** Recurring groups in display order, empty groups dropped. Pure. */
export function groupRecurring(entries: ScheduleEntry[]): Array<{ bucket: CadenceBucket; label: string; entries: ScheduleEntry[] }> {
  return RECURRING_BUCKETS.map((bucket) => ({
    bucket,
    label: BUCKET_LABEL[bucket],
    entries: entries
      .filter((e) => e.bucket === bucket)
      .sort((a, b) => Number(b.enabled) - Number(a.enabled) || (a.nextRunAtMs ?? Infinity) - (b.nextRunAtMs ?? Infinity)),
  })).filter((g) => g.entries.length > 0);
}

/** Source + text filter for the page. Pure. */
export function filterSchedules(entries: ScheduleEntry[], filter: SchedulesState["filter"]): ScheduleEntry[] {
  const q = filter.query.trim().toLowerCase();
  return entries.filter(
    (e) =>
      (!filter.source || e.source === filter.source) &&
      (!q || `${e.name} ${e.target} ${e.cadenceLabel} ${e.owner ?? ""} ${e.workflowId ?? ""}`.toLowerCase().includes(q)),
  );
}

/** "in 3h", "in 2d", "5m ago". Pure. */
export function relTime(ms: number | null | undefined, now = Date.now()): string {
  if (!ms) return "—";
  const d = ms - now;
  const a = Math.abs(d);
  const unit =
    a < 60_000 ? `${Math.max(1, Math.round(a / 1000))}s` : a < 3_600_000 ? `${Math.round(a / 60_000)}m` : a < 86_400_000 ? `${Math.round(a / 3_600_000)}h` : `${Math.round(a / 86_400_000)}d`;
  return d >= 0 ? `in ${unit}` : `${unit} ago`;
}

/** Absolute time in the owner's timezone: "Mon, Nov 9, 9:00 AM". Pure. */
export function formatAt(ms: number | null | undefined, tz?: string): string {
  if (!ms) return "—";
  try {
    return new Date(ms).toLocaleString(undefined, {
      ...(tz ? { timeZone: tz } : {}),
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  } catch {
    return new Date(ms).toLocaleString();
  }
}

/** Upcoming runs inside [fromMs, toMs) as calendar-overlay items. Pure. */
export function occurrencesInRange(entries: ScheduleEntry[], fromMs: number, toMs: number): Array<{ entry: ScheduleEntry; at: number }> {
  const out: Array<{ entry: ScheduleEntry; at: number }> = [];
  for (const e of entries) {
    if (!e.enabled) continue;
    const times = new Set<number>([...(e.nextRunAtMs ? [e.nextRunAtMs] : []), ...e.upcoming]);
    // Fill an "every N" cadence across the range (bounded) so week/month views aren't sparse.
    if (e.cadence.kind === "every" && e.cadence.everyMs >= 3_600_000 && e.nextRunAtMs) {
      for (let t = e.nextRunAtMs; t < toMs && times.size < 62; t += e.cadence.everyMs) times.add(t);
    }
    for (const t of times) if (t >= fromMs && t < toMs) out.push({ entry: e, at: t });
  }
  return out.sort((a, b) => a.at - b.at);
}

/** Count per source, for the source filter chips. Pure. */
export function countBySource(entries: ScheduleEntry[]): Array<{ source: ScheduleSource; count: number }> {
  const m = new Map<ScheduleSource, number>();
  for (const e of entries) m.set(e.source, (m.get(e.source) ?? 0) + 1);
  return [...m.entries()].map(([source, count]) => ({ source, count }));
}

// ── Gateway calls ──────────────────────────────────────────────────────────

type RequestClient = {
  request<T = unknown>(method: string, params?: unknown): Promise<T>;
  supports?: (method: string) => boolean;
};

type Host = { schedulesState?: SchedulesState; requestUpdate?: () => void };

export function ensureSchedulesState(host: Host): SchedulesState {
  if (!host.schedulesState) host.schedulesState = initialSchedulesState();
  return host.schedulesState;
}

function msg(err: unknown): string {
  return (err instanceof Error ? err.message : String(err ?? "")).replace(/^Error:\s*/, "") || "Something went wrong.";
}

export async function loadSchedules(host: Host, client: RequestClient | null | undefined): Promise<void> {
  const s = ensureSchedulesState(host);
  if (!client) return;
  if (typeof client.supports === "function" && !client.supports("schedules.list")) {
    s.supported = false;
    host.requestUpdate?.();
    return;
  }
  s.loading = true;
  s.error = null;
  host.requestUpdate?.();
  try {
    const res = await client.request<{ entries?: ScheduleEntry[]; sources?: SchedulesState["sources"]; ownerTz?: string }>("schedules.list", {});
    s.entries = Array.isArray(res?.entries) ? res.entries : [];
    s.sources = Array.isArray(res?.sources) ? res.sources : [];
    if (res?.ownerTz) s.ownerTz = res.ownerTz;
    s.loadedAt = Date.now();
    s.supported = true;
  } catch (err) {
    s.error = msg(err);
  } finally {
    s.loading = false;
    host.requestUpdate?.();
  }
}

async function act(host: Host, client: RequestClient, id: string, method: string, params: Record<string, unknown>): Promise<boolean> {
  const s = ensureSchedulesState(host);
  s.busyId = id;
  s.error = null;
  host.requestUpdate?.();
  try {
    await client.request(method, { id, ...params });
    return true;
  } catch (err) {
    s.error = msg(err);
    return false;
  } finally {
    s.busyId = null;
    host.requestUpdate?.();
  }
}

export async function runSchedule(host: Host, client: RequestClient, e: ScheduleEntry): Promise<boolean> {
  const ok = await act(host, client, e.id, "schedules.run", {});
  if (ok) setTimeout(() => void loadSchedules(host, client), 1_500);
  return ok;
}

export async function toggleSchedule(host: Host, client: RequestClient, e: ScheduleEntry): Promise<boolean> {
  // Optimistic: flip now, the reload confirms (or reverts on error).
  const s = ensureSchedulesState(host);
  const prev = e.enabled;
  s.entries = s.entries.map((x) => (x.id === e.id ? { ...x, enabled: !prev } : x));
  const ok = await act(host, client, e.id, "schedules.toggle", { enabled: !prev });
  if (!ok) s.entries = s.entries.map((x) => (x.id === e.id ? { ...x, enabled: prev } : x));
  await loadSchedules(host, client);
  return ok;
}

export async function removeSchedule(host: Host, client: RequestClient, e: ScheduleEntry): Promise<boolean> {
  const ok = await act(host, client, e.id, "schedules.remove", {});
  if (ok) {
    const s = ensureSchedulesState(host);
    s.entries = s.entries.filter((x) => x.id !== e.id);
    await loadSchedules(host, client);
  }
  return ok;
}

export async function toggleHistory(host: Host, client: RequestClient, e: ScheduleEntry): Promise<void> {
  const s = ensureSchedulesState(host);
  if (s.expanded === e.id) {
    s.expanded = null;
    host.requestUpdate?.();
    return;
  }
  s.expanded = e.id;
  s.history[e.id] = "loading";
  host.requestUpdate?.();
  try {
    const res = await client.request<{ runs?: ScheduleRun[] }>("schedules.history", { id: e.id, limit: 15 });
    s.history[e.id] = Array.isArray(res?.runs) ? res.runs : [];
  } catch (err) {
    s.history[e.id] = [];
    s.error = msg(err);
  }
  host.requestUpdate?.();
}
