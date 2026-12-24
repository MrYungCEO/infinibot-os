/**
 * Fast board reads for the kanban agent tool.
 *
 * The tool used to page the whole Notion projects / tasks databases itself on
 * every list call (`queryAllPages`): ~12 pages for projects (1,100+ rows incl.
 * archived legacy rows) and 47+ pages for tasks at 3–8 s a page. That blew
 * through the MCP `agent.tools.invoke` timeout, so "what's in progress?"
 * failed. The board UI reads the same data through `kanban.projects.list` /
 * `kanban.tasks.list`, which sit behind a stale-while-revalidate cache that is
 * warm whenever the board has been open (≈50–75 ms). Agent reads now go
 * through those RPCs with a short budget; past it they answer from the local
 * SQLite store while the RPC keeps filling the cache for the next call.
 */

import { statusBucket, type StatusBucket, type StatusFilter } from "./kanban-status.js";

export type BoardRow = Record<string, unknown>;

export type BoardRead = {
  rows: BoardRow[];
  /** "board" = the kanban.*.list RPC (what the owner sees); "local" = SQLite fallback. */
  source: "board" | "local";
  ms: number;
  /** Why the board read was skipped (timeout / error text), when it was. */
  fallbackReason?: string;
};

/** Default budget for one board read before falling back to the local store. */
export const BOARD_READ_BUDGET_MS = 1_500;

/**
 * Race `call()` against `budgetMs`. On timeout or error, serve `local()`.
 * The slow call is left running (its result warms the shared list cache) and
 * its rejection is swallowed so it never surfaces as an unhandled rejection.
 */
export async function readBoardList(opts: {
  call: () => Promise<unknown>;
  local: () => BoardRow[];
  budgetMs?: number;
  now?: () => number;
}): Promise<BoardRead> {
  const now = opts.now ?? Date.now;
  const started = now();
  const budgetMs = opts.budgetMs ?? BOARD_READ_BUDGET_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pending = Promise.resolve()
    .then(opts.call)
    .then(
      (value) => ({ kind: "ok" as const, value }),
      (err: unknown) => ({
        kind: "error" as const,
        message: err instanceof Error ? err.message : String(err),
      }),
    );
  const timeout = new Promise<{ kind: "timeout" }>((resolve) => {
    timer = setTimeout(() => resolve({ kind: "timeout" }), budgetMs);
    (timer as { unref?: () => void }).unref?.();
  });
  const outcome = await Promise.race([pending, timeout]);
  if (timer) clearTimeout(timer);
  if (outcome.kind === "ok" && Array.isArray(outcome.value)) {
    return { rows: outcome.value as BoardRow[], source: "board", ms: now() - started };
  }
  const fallbackReason =
    outcome.kind === "timeout"
      ? `board list did not answer within ${budgetMs} ms`
      : outcome.kind === "error"
        ? outcome.message
        : "board list returned no rows array";
  let rows: BoardRow[] = [];
  try {
    rows = opts.local();
  } catch {
    rows = [];
  }
  return { rows, source: "local", ms: now() - started, fallbackReason };
}

/** Epoch ms from a number / numeric string / ISO string. */
export function toMs(v: unknown): number {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim()) {
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) return n;
    const t = Date.parse(v);
    if (Number.isFinite(t)) return t;
  }
  return 0;
}

/** Ids from Notion come with or without dashes; compare them normalised. */
export function normId(v: unknown): string {
  return typeof v === "string" ? v.trim().toLowerCase().replace(/-/g, "") : "";
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** An in-progress task counts as live work when touched within this window. */
export const ACTIVE_TASK_WINDOW_MS = 14 * DAY_MS;
/** Any open task touched this recently marks its project as being worked on. */
export const RECENT_TOUCH_WINDOW_MS = 3 * DAY_MS;
/** Default listings hide not-started rows with no activity for this long. */
export const STALE_PROJECT_MS = 90 * DAY_MS;

export type ProjectActivity = {
  id: unknown;
  name: unknown;
  status: unknown;
  statusBucket: StatusBucket | null;
  priority: unknown;
  progress: unknown;
  taskCount: unknown;
  parentProjectId: unknown;
  updatedAt: unknown;
  /** In-progress tasks touched within ACTIVE_TASK_WINDOW_MS. */
  activeTaskCount: number;
  /** Tasks not done/cancelled. */
  openTaskCount: number;
  /** Latest of the project's own edit time and any of its tasks' edit times. */
  lastActivityAt: string | null;
  /** Up to 3 in-progress task titles, newest first — "what's being worked on". */
  activeTasks: string[];
  /** Why the project counts as in progress (only set when it does). */
  inProgressReason?: "status" | "active_tasks" | "status+active_tasks";
  /** Days since last activity (only set when > 30, as a staleness hint). */
  idleDays?: number;
};

type TaskAgg = {
  active: Array<{ title: string; at: number }>;
  open: number;
  recentTouch: boolean;
  lastAt: number;
};

/**
 * Join projects with their tasks and work out which are actually in progress:
 * the project's own status says so, or it has in-progress tasks touched in the
 * last 14 days, or any open task touched in the last 3 days. Board project
 * statuses are often stale (most say "Not started"), so the task signal is
 * what makes the answer trustworthy.
 */
export function deriveProjectActivity(
  projects: BoardRow[],
  tasks: BoardRow[],
  nowMs: number,
): ProjectActivity[] {
  const byKey = new Map<string, TaskAgg>();
  const keyFor = new Map<string, string>();
  for (const p of projects) {
    const primary = normId(p.id);
    if (!primary) continue;
    for (const alias of [p.id, p.notionId, p.notionPageId]) {
      const k = normId(alias);
      if (k) keyFor.set(k, primary);
    }
  }
  for (const t of tasks) {
    const primary = keyFor.get(normId(t.projectId));
    if (!primary) continue;
    let agg = byKey.get(primary);
    if (!agg) {
      agg = { active: [], open: 0, recentTouch: false, lastAt: 0 };
      byKey.set(primary, agg);
    }
    const at = toMs(t.updatedAt);
    const bucket = statusBucket(t.status);
    const isDone = bucket === "done" || bucket === "cancelled" || t.done === true;
    if (at > agg.lastAt) agg.lastAt = at;
    if (isDone) continue;
    agg.open++;
    if (at && nowMs - at <= RECENT_TOUCH_WINDOW_MS) agg.recentTouch = true;
    if (bucket === "in_progress" && at && nowMs - at <= ACTIVE_TASK_WINDOW_MS) {
      agg.active.push({ title: String(t.title ?? t.name ?? "(untitled)"), at });
    }
  }

  return projects.map((p) => {
    const agg = byKey.get(normId(p.id));
    const bucket = statusBucket(p.status);
    const lastAt = Math.max(toMs(p.updatedAt), agg?.lastAt ?? 0);
    const active = (agg?.active ?? []).sort((a, b) => b.at - a.at);
    const byStatus = bucket === "in_progress";
    const byTasks = active.length > 0 || (agg?.recentTouch ?? false);
    const reason =
      byStatus && byTasks
        ? ("status+active_tasks" as const)
        : byStatus
          ? ("status" as const)
          : byTasks && bucket !== "cancelled"
            ? ("active_tasks" as const)
            : undefined;
    const idleDays = lastAt ? Math.floor((nowMs - lastAt) / DAY_MS) : undefined;
    return {
      id: p.id,
      name: p.name,
      status: p.status,
      statusBucket: bucket,
      priority: p.priority,
      progress: p.progress,
      taskCount: p.taskCount,
      parentProjectId: p.parentProjectId ?? null,
      updatedAt: p.updatedAt,
      activeTaskCount: active.length,
      openTaskCount: agg?.open ?? 0,
      lastActivityAt: lastAt ? new Date(lastAt).toISOString() : null,
      activeTasks: active.slice(0, 3).map((a) => a.title),
      ...(reason ? { inProgressReason: reason } : {}),
      ...(idleDays !== undefined && idleDays > 30 ? { idleDays } : {}),
    };
  });
}

/** Default-listing staleness: not started / backlog, nothing open, idle 90+ days. */
export function isStaleProject(p: ProjectActivity, nowMs: number): boolean {
  if (p.inProgressReason) return false;
  if (p.statusBucket !== null && p.statusBucket !== "todo" && p.statusBucket !== "backlog") {
    return false;
  }
  const last = p.lastActivityAt ? Date.parse(p.lastActivityAt) : 0;
  return !last || nowMs - last > STALE_PROJECT_MS;
}

/**
 * Apply a status filter to derived projects. For in_progress the derived
 * reason decides (status OR live tasks); other buckets match the status.
 * Results are ordered by most recent activity, with derived-active first
 * for in_progress so live work leads the answer.
 */
export function filterProjectsByStatus(
  rows: ProjectActivity[],
  filter: StatusFilter | null,
): ProjectActivity[] {
  const out = rows.filter((p) => {
    if (!filter) return true;
    if (filter.buckets.has("in_progress") && p.inProgressReason) return true;
    return p.statusBucket !== null && filter.buckets.has(p.statusBucket);
  });
  const lastOf = (p: ProjectActivity) => (p.lastActivityAt ? Date.parse(p.lastActivityAt) : 0);
  const liveRank = (p: ProjectActivity) =>
    filter?.buckets.has("in_progress") && p.inProgressReason && p.inProgressReason !== "status"
      ? 1
      : 0;
  return out.sort((a, b) => liveRank(b) - liveRank(a) || lastOf(b) - lastOf(a));
}
