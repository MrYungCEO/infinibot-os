/**
 * Every schedule InfiniBot runs, in one list (`schedules.list`) — for the
 * Schedule page's "All schedules" + "Recurring" sections and the chat
 * schedule cards (`schedule_show`).
 *
 * Sources (each collector is best-effort: a failing source shows up in
 * `sources[]` with its error and never hides the others):
 *   cron            gateway cron service (scheduled_task tool / cron tool /
 *                   page editor, seeded oversight / SOP / report jobs) —
 *                   workflow-linked jobs are tagged with the workflow id
 *   scheduled-task  autonomy scheduled agent tasks (scheduledTasks.*)
 *   daily-review    Daily Review auto-summary + Telegram digest (config times)
 *   reminder        calendar event alerts (schedule.scheduleAlert, one-shot)
 *   content-posting Content Studio auto-posting per page + platform (read-only)
 *   heartbeat       per-agent heartbeat cadence (agents.*.heartbeat)
 *   workflow-loop   running continuous workflow daemons
 *   systemd         InfiniBot-owned systemd --user timers (infinibot-*.timer)
 *
 *   goal            active goal runs (goals.*): queued / running / checking / paused
 *   queue           active queue entries (queue.*): queued / running / paused / blocked
 *
 * Goal and queue runs execute once each, so they are bucketed "once": they show
 * in All schedules (and on the calendar when a next check is known), not in
 * the Recurring section.
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import type { CronJob } from "../cron/types.js";
import {
  cadenceBucket,
  describeCadence,
  nextRuns,
  type Cadence,
  type CadenceBucket,
} from "./cadence.js";
import { cronJobWorkflowId } from "./draft.js";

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

export const SOURCE_LABEL: Record<ScheduleSource, string> = {
  cron: "Cron job",
  "scheduled-task": "Scheduled agent task",
  "daily-review": "Daily Review",
  reminder: "Reminder",
  "content-posting": "Content posting",
  heartbeat: "Agent heartbeat",
  "workflow-loop": "Workflow loop",
  systemd: "System timer",
  goal: "Goal run",
  queue: "Queue run",
};

export type ScheduleAction = "run" | "toggle" | "edit" | "delete" | "history";

export interface ScheduleEntry {
  /** `<source>:<sourceId>` — stable across reloads. */
  id: string;
  source: ScheduleSource;
  sourceId: string;
  name: string;
  description?: string;
  cadence: Cadence;
  cadenceLabel: string;
  bucket: CadenceBucket;
  /** Timezone the cadence is evaluated in. */
  tz: string;
  enabled: boolean;
  nextRunAtMs: number | null;
  /** Upcoming runs for the calendar overlay (3, or ~6 weeks' worth for daily / weekly). */
  upcoming: number[];
  lastRunAtMs: number | null;
  lastStatus: "ok" | "error" | "skipped" | "running" | null;
  lastError?: string;
  /** Agent / backend that owns the run. */
  owner: string | null;
  /** What runs: prompt excerpt, workflow, channel… */
  target: string;
  workflowId?: string;
  category?: string;
  /** What the Schedule page may do with it. */
  actions: ScheduleAction[];
  /** Where to manage it when the page can't (control-UI path). */
  manageHref?: string;
}

export interface SourceStatus {
  source: ScheduleSource;
  count: number;
  error?: string;
}

export interface ScheduleListResult {
  entries: ScheduleEntry[];
  sources: SourceStatus[];
  ownerTz: string;
  generatedAt: number;
}

/** Injected readers so the collectors stay testable (production wiring in server-methods/schedules.ts). */
export interface ScheduleSourceDeps {
  nowMs: number;
  ownerTz: string;
  hostTz: string;
  listCronJobs?: () => Promise<CronJob[]>;
  listScheduledTasks?: () => Array<{
    id: string;
    name: string;
    cron: string;
    timezone: string;
    enabled: boolean;
    nextRunAt: number | null;
    lastRunAt: number | null;
    lastStatus?: string | null;
    assignee?: { kind: string; agentId?: string; backend?: string };
    instructions?: string;
  }>;
  readDailyReviewConfig?: () => {
    telegram: { enabled: boolean; time: string; channel?: string; target?: string };
    summary: { autoTime: string; model?: string };
  } | null;
  listAlerts?: () => Promise<AlertRow[]> | AlertRow[];
  listPostingTargets?: () => Array<{
    id: string;
    pageId: string;
    pageName: string;
    platform: string;
    handle: string;
    autoPosting: boolean;
    blocker: string | null;
    scheduleSummary: string;
    nextSlotAt: number | null;
    pending: number;
  }>;
  listHeartbeats?: () => Array<{
    agentId: string;
    enabled: boolean;
    everyMs: number | null;
    target?: string;
    model?: string;
  }>;
  lastHeartbeat?: () => { ts: number; status: string } | null;
  listWorkflowLoops?: () => Array<{
    runId: string;
    workflowId: string;
    paused?: boolean;
    stopped?: boolean;
    iterationCount?: number;
    intervalSec?: number;
    lastIterationAt?: number | null;
  }>;
  listGoalRuns?: () => Array<{
    id: string;
    title: string;
    status: string;
    target?: { kind: string; agentId?: string; backend?: string };
    limits?: { checkIntervalSec?: number };
    startedAt?: number | null;
    lastCheckAt?: number | null;
    reason?: string | null;
    iterations?: unknown[];
  }>;
  listQueueEntries?: () => Array<{
    id: string;
    title: string;
    status: string;
    phaseSpec?: Array<{ name: string; agent?: string }>;
    currentPhaseIdx?: number;
    startedAt?: number | null;
    updatedAt?: number;
    lastError?: string | null;
    priority?: number;
  }>;
  listSystemdTimers?: () => Promise<
    Array<{
      unit: string;
      activates?: string;
      nextMs: number | null;
      lastMs: number | null;
      everyLabel?: string;
    }>
  >;
}

type AlertRow = {
  id: string;
  eventTitle: string;
  fireAtMs: number;
  channel: string;
  message: string;
  firedAtMs?: number;
};

function clip(text: string, max = 160): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length <= max ? t : `${t.slice(0, max - 1)}…`;
}

function entry(
  base: Omit<ScheduleEntry, "id" | "cadenceLabel" | "bucket" | "upcoming" | "nextRunAtMs"> & {
    nextRunAtMs?: number | null;
  },
  deps: Pick<ScheduleSourceDeps, "nowMs" | "ownerTz">,
): ScheduleEntry {
  // Enough future runs to fill ~6 weeks of the calendar for daily / weekly cadences.
  const bucket = cadenceBucket(base.cadence);
  const count = bucket === "daily" ? 42 : bucket === "weekly" ? 24 : bucket === "custom" ? 12 : 3;
  const upcoming = base.enabled ? nextRuns(base.cadence, deps.nowMs, count, base.tz) : [];
  const next = base.nextRunAtMs ?? (base.enabled ? (upcoming[0] ?? null) : null);
  return {
    ...base,
    id: `${base.source}:${base.sourceId}`,
    cadenceLabel: describeCadence(base.cadence, { ownerTz: deps.ownerTz }),
    bucket,
    nextRunAtMs: next,
    upcoming: next && upcoming[0] !== next ? [next, ...upcoming].slice(0, count) : upcoming,
  };
}

/** Cron service job → entry. Pure (exported for the tools + tests). */
export function cronJobToEntry(
  job: CronJob,
  deps: Pick<ScheduleSourceDeps, "nowMs" | "ownerTz">,
): ScheduleEntry {
  const s = job.schedule;
  const cadence: Cadence =
    s.kind === "cron"
      ? { kind: "cron", expr: s.expr, ...(s.tz ? { tz: s.tz } : {}) }
      : s.kind === "every"
        ? { kind: "every", everyMs: s.everyMs, ...(s.anchorMs ? { anchorMs: s.anchorMs } : {}) }
        : { kind: "at", atMs: s.atMs };
  const workflowId = cronJobWorkflowId(job) ?? undefined;
  const p = job.payload;
  const target =
    p.kind === "systemEvent"
      ? `Main chat note: ${clip(p.text)}`
      : workflowId
        ? `Workflow ${workflowId}`
        : `${clip(p.message)}${p.deliver ? ` → ${p.channel ?? "last"}${p.to ? ` ${p.to}` : ""}` : ""}`;
  return entry(
    {
      source: "cron",
      sourceId: job.id,
      name: job.name,
      ...(job.description && !workflowId ? { description: job.description } : {}),
      cadence,
      tz: s.kind === "cron" ? (s.tz ?? deps.ownerTz) : deps.ownerTz,
      enabled: job.enabled,
      nextRunAtMs: job.enabled ? (job.state?.nextRunAtMs ?? null) : null,
      lastRunAtMs: job.state?.lastRunAtMs ?? null,
      lastStatus: job.state?.runningAtMs ? "running" : (job.state?.lastStatus ?? null),
      ...(job.state?.lastError ? { lastError: job.state.lastError } : {}),
      owner: job.agentId ?? (job.sessionTarget === "main" ? "main" : null),
      target,
      ...(workflowId ? { workflowId } : {}),
      ...(job.category ? { category: job.category } : {}),
      actions: ["run", "toggle", "edit", "delete", "history"],
    },
    deps,
  );
}

function hhmmToCron(hhmm: string): string | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return `${min} ${h} * * *`;
}

function formatEvery(ms: number): string {
  const m = Math.round(ms / 60_000);
  return m % 60 === 0 ? `${m / 60}h` : `${m}m`;
}

type Collector = { source: ScheduleSource; run: () => Promise<ScheduleEntry[]> | ScheduleEntry[] };

export function buildCollectors(deps: ScheduleSourceDeps): Collector[] {
  const d = { nowMs: deps.nowMs, ownerTz: deps.ownerTz };
  const out: Collector[] = [];

  if (deps.listCronJobs) {
    const list = deps.listCronJobs;
    out.push({
      source: "cron",
      run: async () => (await list()).map((j) => cronJobToEntry(j, d)),
    });
  }

  if (deps.listScheduledTasks) {
    const list = deps.listScheduledTasks;
    out.push({
      source: "scheduled-task",
      run: () =>
        list().map((t) =>
          entry(
            {
              source: "scheduled-task",
              sourceId: t.id,
              name: t.name,
              cadence: { kind: "cron", expr: t.cron, tz: t.timezone },
              tz: t.timezone,
              enabled: t.enabled,
              nextRunAtMs: t.enabled ? t.nextRunAt : null,
              lastRunAtMs: t.lastRunAt,
              lastStatus:
                t.lastStatus === "failed" || t.lastStatus === "error"
                  ? "error"
                  : t.lastStatus === "running"
                    ? "running"
                    : t.lastStatus
                      ? "ok"
                      : null,
              owner:
                t.assignee?.kind === "agent"
                  ? (t.assignee.agentId ?? null)
                  : (t.assignee?.backend ?? null),
              target: clip(t.instructions || "Repo review → work-suggestions report"),
              actions: ["run", "toggle", "delete", "history"],
              manageHref: `/autonomy?tab=scheduled&task=${encodeURIComponent(t.id)}`,
            },
            d,
          ),
        ),
    });
  }

  if (deps.readDailyReviewConfig) {
    const read = deps.readDailyReviewConfig;
    out.push({
      source: "daily-review",
      run: () => {
        const cfg = read();
        if (!cfg) return [];
        const rows: ScheduleEntry[] = [];
        const summaryCron = hhmmToCron(cfg.summary.autoTime);
        if (summaryCron)
          rows.push(
            entry(
              {
                source: "daily-review",
                sourceId: "summary",
                name: "Daily Review — AI end-of-day summary",
                cadence: { kind: "cron", expr: summaryCron, tz: deps.hostTz },
                tz: deps.hostTz,
                enabled: true,
                lastRunAtMs: null,
                lastStatus: null,
                owner: cfg.summary.model ? `model ${cfg.summary.model}` : null,
                target: "Summarize today's work into the Daily Review",
                actions: ["run", "edit"],
                manageHref: "/daily-review",
              },
              d,
            ),
          );
        const tgCron = hhmmToCron(cfg.telegram.time);
        if (tgCron)
          rows.push(
            entry(
              {
                source: "daily-review",
                sourceId: "telegram",
                name: "Daily Review — digest to Telegram",
                cadence: { kind: "cron", expr: tgCron, tz: deps.hostTz },
                tz: deps.hostTz,
                enabled: cfg.telegram.enabled,
                lastRunAtMs: null,
                lastStatus: null,
                owner: null,
                target: `Send the day's summary → ${cfg.telegram.channel ?? "telegram"}`,
                actions: ["run", "toggle", "edit"],
                manageHref: "/daily-review",
              },
              d,
            ),
          );
        return rows;
      },
    });
  }

  if (deps.listAlerts) {
    const list = deps.listAlerts;
    out.push({
      source: "reminder",
      run: async () =>
        (await list())
          .filter((a) => !a.firedAtMs)
          .map((a) =>
            entry(
              {
                source: "reminder",
                sourceId: a.id,
                name: `Reminder: ${a.eventTitle}`,
                cadence: { kind: "at", atMs: a.fireAtMs },
                tz: deps.ownerTz,
                enabled: true,
                nextRunAtMs: a.fireAtMs > deps.nowMs ? a.fireAtMs : null,
                lastRunAtMs: null,
                lastStatus: null,
                owner: null,
                target: `${clip(a.message, 100)} → ${a.channel}`,
                actions: ["delete"],
              },
              d,
            ),
          ),
    });
  }

  if (deps.listPostingTargets) {
    const list = deps.listPostingTargets;
    out.push({
      source: "content-posting",
      run: () =>
        list().map((t) =>
          entry(
            {
              source: "content-posting",
              sourceId: t.id,
              name: `${t.pageName} → ${t.platform}${t.handle ? ` @${t.handle}` : ""}`,
              cadence: { kind: "event", label: t.scheduleSummary || "Posting schedule" },
              tz: deps.ownerTz,
              enabled: t.autoPosting && !t.blocker,
              nextRunAtMs: t.autoPosting ? t.nextSlotAt : null,
              lastRunAtMs: null,
              lastStatus: null,
              ...(t.blocker ? { lastError: t.blocker } : {}),
              owner: "content-studio",
              target: `${t.pending} queued post${t.pending === 1 ? "" : "s"}`,
              actions: [],
              manageHref: `/content-studio?page=${encodeURIComponent(t.pageId)}&tab=posting`,
            },
            d,
          ),
        ),
    });
  }

  if (deps.listHeartbeats) {
    const list = deps.listHeartbeats;
    const last = deps.lastHeartbeat?.() ?? null;
    out.push({
      source: "heartbeat",
      run: () =>
        list()
          .filter((h) => h.enabled && h.everyMs)
          .map((h) =>
            entry(
              {
                source: "heartbeat",
                sourceId: h.agentId,
                name: `Heartbeat — ${h.agentId}`,
                cadence: { kind: "every", everyMs: h.everyMs! },
                tz: deps.ownerTz,
                enabled: true,
                // Heartbeat runner timing is private; show the cadence, not a guessed slot.
                nextRunAtMs: null,
                lastRunAtMs: last?.ts ?? null,
                lastStatus: last
                  ? last.status === "failed"
                    ? "error"
                    : last.status === "skipped"
                      ? "skipped"
                      : "ok"
                  : null,
                owner: h.agentId,
                target: `Check-in every ${formatEvery(h.everyMs!)}${h.target && h.target !== "none" ? ` → ${h.target}` : ""}`,
                actions: [],
                manageHref: `/agents?agent=${encodeURIComponent(h.agentId)}`,
              },
              d,
            ),
          ),
    });
  }

  if (deps.listWorkflowLoops) {
    const list = deps.listWorkflowLoops;
    out.push({
      source: "workflow-loop",
      run: () =>
        list()
          .filter((w) => !w.stopped)
          .map((w) =>
            entry(
              {
                source: "workflow-loop",
                sourceId: w.runId,
                name: `Workflow loop: ${w.workflowId}`,
                cadence: w.intervalSec
                  ? { kind: "every", everyMs: Math.max(60_000, w.intervalSec * 1000) }
                  : { kind: "event", label: "Continuous loop" },
                tz: deps.ownerTz,
                enabled: !w.paused,
                nextRunAtMs: null,
                lastRunAtMs: w.lastIterationAt ?? null,
                lastStatus: null,
                owner: null,
                target: `${w.iterationCount ?? 0} iteration${(w.iterationCount ?? 0) === 1 ? "" : "s"} so far`,
                workflowId: w.workflowId,
                actions: [],
                manageHref: `/workflows?run=${encodeURIComponent(w.runId)}`,
              },
              d,
            ),
          ),
    });
  }

  if (deps.listGoalRuns) {
    const list = deps.listGoalRuns;
    out.push({
      source: "goal",
      run: () =>
        list()
          .filter((g) => ["queued", "running", "checking", "paused"].includes(g.status))
          .map((g) => {
            const every = Math.max(30, g.limits?.checkIntervalSec ?? 120);
            const active = g.status === "running" || g.status === "checking";
            const base = (g.lastCheckAt ?? g.startedAt) || null;
            return {
              ...entry(
                {
                  source: "goal",
                  sourceId: g.id,
                  name: `Goal: ${g.title}`,
                  cadence: {
                    kind: "event",
                    label: `Goal run · checks every ${formatEvery(every * 1000)}`,
                  },
                  tz: deps.ownerTz,
                  enabled: g.status !== "paused",
                  nextRunAtMs: active && base ? base + every * 1000 : null,
                  lastRunAtMs: g.lastCheckAt ?? g.startedAt ?? null,
                  lastStatus: active ? "running" : null,
                  ...(g.reason ? { lastError: g.reason } : {}),
                  owner:
                    g.target?.kind === "agent"
                      ? (g.target.agentId ?? null)
                      : (g.target?.backend ?? null),
                  target: `${g.status} · ${g.iterations?.length ?? 0} iteration${(g.iterations?.length ?? 0) === 1 ? "" : "s"}`,
                  actions: [],
                  manageHref: `/autonomy?tab=goals&goal=${encodeURIComponent(g.id)}`,
                },
                d,
              ),
              bucket: "once" as const,
            };
          }),
    });
  }

  if (deps.listQueueEntries) {
    const list = deps.listQueueEntries;
    out.push({
      source: "queue",
      run: () =>
        list()
          .filter((q) => ["queued", "running", "paused", "blocked"].includes(q.status))
          .map((q) => {
            const phases = q.phaseSpec ?? [];
            const idx = Math.min(q.currentPhaseIdx ?? 0, Math.max(0, phases.length - 1));
            const phase = phases[idx];
            return {
              ...entry(
                {
                  source: "queue",
                  sourceId: q.id,
                  name: `Queue: ${q.title}`,
                  cadence: {
                    kind: "event",
                    label: `Queue run · phase ${phases.length ? idx + 1 : 0}/${phases.length}${phase ? ` (${phase.name})` : ""}`,
                  },
                  tz: deps.ownerTz,
                  enabled: q.status === "queued" || q.status === "running",
                  nextRunAtMs: null,
                  lastRunAtMs: q.startedAt ?? null,
                  lastStatus: q.status === "running" ? "running" : q.lastError ? "error" : null,
                  ...(q.lastError ? { lastError: q.lastError } : {}),
                  owner: phase?.agent ?? null,
                  target: `${q.status}${typeof q.priority === "number" && q.priority ? ` · priority ${q.priority}` : ""}`,
                  actions: [],
                  manageHref: `/autonomy?tab=queue&entry=${encodeURIComponent(q.id)}`,
                },
                d,
              ),
              bucket: "once" as const,
            };
          }),
    });
  }

  if (deps.listSystemdTimers) {
    const list = deps.listSystemdTimers;
    out.push({
      source: "systemd",
      run: async () =>
        (await list()).map((t) =>
          entry(
            {
              source: "systemd",
              sourceId: t.unit,
              name: t.unit.replace(/\.timer$/, ""),
              cadence: { kind: "event", label: t.everyLabel || "systemd timer" },
              tz: deps.hostTz,
              enabled: true,
              nextRunAtMs: t.nextMs,
              lastRunAtMs: t.lastMs,
              lastStatus: null,
              owner: "systemd --user",
              target: t.activates ? `Runs ${t.activates}` : "systemd unit",
              actions: [],
            },
            d,
          ),
        ),
    });
  }
  return out;
}

const SOURCE_RANK: Record<ScheduleSource, number> = {
  cron: 0,
  "scheduled-task": 1,
  "daily-review": 2,
  "content-posting": 3,
  reminder: 4,
  heartbeat: 5,
  "workflow-loop": 6,
  systemd: 7,
  goal: 8,
  queue: 9,
};

export async function collectSchedules(deps: ScheduleSourceDeps): Promise<ScheduleListResult> {
  const collectors = buildCollectors(deps);
  const settled = await Promise.all(
    collectors.map(async (c) => {
      try {
        const rows = await c.run();
        return { source: c.source, rows, error: undefined as string | undefined };
      } catch (err) {
        return {
          source: c.source,
          rows: [] as ScheduleEntry[],
          error: String((err as Error)?.message ?? err),
        };
      }
    }),
  );
  const entries = settled
    .flatMap((s) => s.rows)
    .sort((a, b) => {
      const an = a.nextRunAtMs ?? Number.MAX_SAFE_INTEGER;
      const bn = b.nextRunAtMs ?? Number.MAX_SAFE_INTEGER;
      if (an !== bn) return an - bn;
      return SOURCE_RANK[a.source] - SOURCE_RANK[b.source] || a.name.localeCompare(b.name);
    });
  return {
    entries,
    sources: settled.map((s) => ({
      source: s.source,
      count: s.rows.length,
      ...(s.error ? { error: s.error } : {}),
    })),
    ownerTz: deps.ownerTz,
    generatedAt: deps.nowMs,
  };
}

/** Filter for schedule_show / schedules.list. Pure. */
export function filterEntries(
  entries: ScheduleEntry[],
  f: { source?: string; bucket?: string; query?: string; ids?: string[]; owner?: string },
): ScheduleEntry[] {
  const q = f.query?.trim().toLowerCase();
  return entries.filter(
    (e) =>
      (!f.source || e.source === f.source) &&
      (!f.bucket || e.bucket === f.bucket) &&
      (!f.owner || (e.owner ?? "").toLowerCase() === f.owner.toLowerCase()) &&
      (!f.ids?.length || f.ids.includes(e.id) || f.ids.includes(e.sourceId)) &&
      (!q ||
        `${e.name} ${e.target} ${e.cadenceLabel} ${e.workflowId ?? ""}`.toLowerCase().includes(q)),
  );
}

// ── systemd --user timers (Linux; InfiniBot-owned units only) ───────────────

const TIMER_RE = /^(infinibot|openclaw|moltbot)[\w@.-]*\.timer$/i;
let timerCache: {
  at: number;
  rows: Awaited<ReturnType<NonNullable<ScheduleSourceDeps["listSystemdTimers"]>>>;
} | null = null;

function usecToMs(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.round(n / 1000) : null;
}

/** `systemctl --user list-timers --all --output=json`, InfiniBot units only, cached 60 s. */
export async function listInfinibotSystemdTimers(
  nowMs = Date.now(),
): Promise<Awaited<ReturnType<NonNullable<ScheduleSourceDeps["listSystemdTimers"]>>>> {
  if (process.platform !== "linux" || process.env.INFINIBOT_SCHEDULES_SYSTEMD === "0") return [];
  if (timerCache && nowMs - timerCache.at < 60_000) return timerCache.rows;
  const raw = await new Promise<string>((resolve) => {
    execFile(
      "systemctl",
      ["--user", "list-timers", "--all", "--output=json", "--no-pager"],
      { timeout: 2_500, maxBuffer: 1_000_000, env: systemctlUserEnv() },
      (err, stdout) => resolve(err ? "" : String(stdout)),
    );
  });
  let rows: Array<Record<string, unknown>> = [];
  try {
    rows = raw ? (JSON.parse(raw) as Array<Record<string, unknown>>) : [];
  } catch {
    rows = [];
  }
  const out = rows
    .filter((r) => typeof r.unit === "string" && TIMER_RE.test(r.unit))
    .map((r) => ({
      unit: String(r.unit),
      ...(typeof r.activates === "string" ? { activates: r.activates } : {}),
      nextMs: usecToMs(r.next),
      lastMs: usecToMs(r.last),
      everyLabel: timerCadenceLabel(String(r.unit)),
    }));
  timerCache = { at: nowMs, rows: out };
  return out;
}

/**
 * `systemctl --user` needs the user's runtime dir to find the user manager.
 * A gateway started without a login session (service wrappers, `env -i`)
 * has no XDG_RUNTIME_DIR, and the call fails silently, hiding every timer,
 * so fall back to the standard /run/user/<uid>.
 */
export function systemctlUserEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  if (env.XDG_RUNTIME_DIR) return env;
  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  if (uid === null) return env;
  const dir = `/run/user/${uid}`;
  return fs.existsSync(dir) ? { ...env, XDG_RUNTIME_DIR: dir } : env;
}

/** Read OnCalendar / OnUnitActiveSec from the installed unit for a readable cadence. */
function timerCadenceLabel(unit: string): string | undefined {
  const home = process.env.HOME;
  if (!home) return undefined;
  try {
    const text = fs.readFileSync(path.join(home, ".config", "systemd", "user", unit), "utf8");
    const cal = /^OnCalendar=(.+)$/m.exec(text)?.[1]?.trim();
    if (cal) return `systemd ${cal}`;
    const every = /^OnUnitActiveSec=(.+)$/m.exec(text)?.[1]?.trim();
    if (every) return `Every ${every}`;
  } catch {
    /* unit lives elsewhere */
  }
  return undefined;
}

export function _resetSystemdTimerCache(): void {
  timerCache = null;
}
