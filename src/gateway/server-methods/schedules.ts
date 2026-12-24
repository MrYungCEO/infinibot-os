/**
 * Unified schedules + schedule chat RPCs.
 *
 *   schedules.list      {source?, bucket?, query?}   every schedule (src/schedules/aggregate.ts)
 *   schedules.preview   {cadence}                    label, bucket, next runs, error (modal live preview)
 *   schedules.run       {id}                         run now (cron / scheduled-task / daily-review)
 *   schedules.toggle    {id, enabled}                pause / resume
 *   schedules.remove    {id}                         delete (cron / scheduled-task / reminder)
 *   schedules.history   {id, limit?}                 recent runs
 *   schedules.draft     {id}                         editable ScheduleDraft for a cron job
 *
 *   schedule_chat.list    {status?, kind?, sessionKey?, limit?}
 *   schedule_chat.get     {id}
 *   schedule_chat.wait    {id, waitSec?}             long-poll ≤ 300 s
 *   schedule_chat.propose {action, draft?, jobId?, title?, note?, sessionKey?, timeoutSec?}
 *   schedule_chat.card    {title?, note?, ids?, source?, bucket?, query?, jobId?, sessionKey?}
 *   schedule_chat.cancel  {id, reason?}
 *   schedule_chat.confirm {id, draft?}               the person confirmed (approvals scope)
 *
 * `schedule_chat.confirm` sits in the approvals-scope set like
 * user_input.answer: an agent may PROPOSE a schedule but can't confirm its own.
 */

import fs from "node:fs";
import path from "node:path";

import { listAgentIds } from "../../agents/agent-scope.js";
import { loadConfig } from "../../config/config.js";
import type { CronJob } from "../../cron/types.js";
import { readCronRunLogEntries, resolveCronRunLogPath } from "../../cron/run-log.js";
import { parseAgentSessionKey } from "../../routing/session-key.js";
import {
  collectSchedules,
  cronJobToEntry,
  filterEntries,
  listInfinibotSystemdTimers,
  type ScheduleEntry,
  type ScheduleSourceDeps,
} from "../../schedules/aggregate.js";
import {
  cadenceBucket,
  cronError,
  describeCadence,
  nextRuns,
  resolveOwnerTimezone,
  type Cadence,
} from "../../schedules/cadence.js";
import {
  cancelScheduleProposal,
  confirmScheduleProposal,
  createScheduleProposal,
  getScheduleChatRecord,
  listScheduleChatRecords,
  postScheduleCard,
  waitForScheduleProposal,
  type ScheduleApplier,
  type ScheduleChatKind,
  type ScheduleChatStatus,
} from "../../schedules/chat-registry.js";
import { cronJobToDraft, draftToCronCreate, draftToCronPatch } from "../../schedules/draft.js";
import { ErrorCodes, errorShape } from "../protocol/index.js";
import type { GatewayRequestContext, GatewayRequestHandlers } from "./types.js";

export const SCHEDULES_READ_METHODS = [
  "schedules.list",
  "schedules.preview",
  "schedules.history",
  "schedules.draft",
  "schedule_chat.list",
  "schedule_chat.get",
  "schedule_chat.wait",
] as const;
export const SCHEDULES_WRITE_METHODS = [
  "schedules.run",
  "schedules.toggle",
  "schedules.remove",
  "schedule_chat.propose",
  "schedule_chat.card",
  "schedule_chat.cancel",
] as const;
/** Requires operator.approvals (or admin): only the person at the UI confirms. */
export const SCHEDULES_RESOLVE_METHODS = ["schedule_chat.confirm"] as const;

export const SCHEDULE_CHAT_WAIT_MAX_SEC = 300;

const bad = (message: string) => errorShape(ErrorCodes.INVALID_REQUEST, message);

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

function hostTz(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function safeConfig() {
  try {
    return loadConfig();
  } catch {
    return undefined;
  }
}

export function ownerTimezone(): string {
  return resolveOwnerTimezone(safeConfig());
}

/** Production readers for every source. Each one is lazy + best-effort. */
export function productionScheduleDeps(
  context: Pick<GatewayRequestContext, "cron">,
): ScheduleSourceDeps {
  const cfg = safeConfig();
  const nowMs = Date.now();
  return {
    nowMs,
    ownerTz: resolveOwnerTimezone(cfg),
    hostTz: hostTz(),
    listCronJobs: async () => (await context.cron.list({ includeDisabled: true })) as CronJob[],
    // Module-backed sources are loaded into `snap` by preload() first.
    listScheduledTasks: () => scheduledTasksSnapshot(),
    readDailyReviewConfig: () => dailyReviewSnapshot(),
    listAlerts: async () => {
      const { listAlerts } = await import("../../calendar/alerts.js");
      return (await listAlerts({ pending: true })) as never;
    },
    listPostingTargets: () => postingTargetsSnapshot(),
    listHeartbeats: () => (cfg ? heartbeatSnapshot(cfg) : []),
    lastHeartbeat: () => lastHeartbeatSnapshot(),
    listWorkflowLoops: () => workflowLoopSnapshot(),
    listGoalRuns: () => snap.goals ?? [],
    listQueueEntries: () => snap.queue ?? [],
    listSystemdTimers: () => listInfinibotSystemdTimers(nowMs),
  };
}

// Module caches filled by preload() (the readers above are sync for simplicity).
type Snap = {
  scheduledTasks?: ReturnType<NonNullable<ScheduleSourceDeps["listScheduledTasks"]>>;
  dailyReview?: ReturnType<NonNullable<ScheduleSourceDeps["readDailyReviewConfig"]>>;
  posting?: ReturnType<NonNullable<ScheduleSourceDeps["listPostingTargets"]>>;
  heartbeatMod?: typeof import("../../infra/heartbeat-runner.js");
  heartbeatEvents?: typeof import("../../infra/heartbeat-events.js");
  loops?: ReturnType<NonNullable<ScheduleSourceDeps["listWorkflowLoops"]>>;
  goals?: ReturnType<NonNullable<ScheduleSourceDeps["listGoalRuns"]>>;
  queue?: ReturnType<NonNullable<ScheduleSourceDeps["listQueueEntries"]>>;
};
const snap: Snap = {};

function scheduledTasksSnapshot() {
  return snap.scheduledTasks ?? [];
}
function dailyReviewSnapshot() {
  return snap.dailyReview ?? null;
}
function postingTargetsSnapshot() {
  return snap.posting ?? [];
}
function workflowLoopSnapshot() {
  return snap.loops ?? [];
}
function heartbeatSnapshot(cfg: NonNullable<ReturnType<typeof safeConfig>>) {
  const mod = snap.heartbeatMod;
  if (!mod) return [];
  return listAgentIds(cfg).map((agentId) => {
    const h = mod.resolveHeartbeatSummaryForAgent(cfg, agentId);
    return {
      agentId,
      enabled: h.enabled,
      everyMs: h.everyMs ?? null,
      ...(h.target ? { target: String(h.target) } : {}),
      ...(h.model ? { model: h.model } : {}),
    };
  });
}
function lastHeartbeatSnapshot() {
  const ev = snap.heartbeatEvents?.getLastHeartbeatEvent();
  return ev ? { ts: ev.ts, status: String(ev.status) } : null;
}

/** Load the async / module-backed sources into `snap` (each one may fail on its own). */
async function preload(): Promise<void> {
  await Promise.all([
    (async () => {
      try {
        const { getScheduledTaskService } =
          await import("../../autonomy/scheduled-tasks/runtime.js");
        const svc = getScheduledTaskService();
        snap.scheduledTasks = svc.store.listTasks().map((t) => {
          const run = svc.store.listRuns({ taskId: t.id, limit: 1 })[0];
          return {
            id: t.id,
            name: t.name,
            cron: t.cron,
            timezone: t.timezone,
            enabled: t.enabled,
            nextRunAt: t.nextRunAt,
            lastRunAt: t.lastRunAt,
            lastStatus:
              run?.status === "validating"
                ? "running"
                : run?.status === "delivered"
                  ? "ok"
                  : (run?.status ?? null),
            assignee: t.assignee as { kind: string; agentId?: string; backend?: string },
            instructions: t.instructions,
          };
        });
      } catch {
        snap.scheduledTasks = [];
      }
    })(),
    (async () => {
      try {
        const { loadConfig: loadDr } = await import("../../daily-review/util.js");
        snap.dailyReview = loadDr();
      } catch {
        snap.dailyReview = null;
      }
    })(),
    (async () => {
      try {
        // Only read Content Studio when its database exists (plugin in use);
        // never create it from here.
        const { resolvePluginDataDir } = await import("../../plugins/plugin-data.js");
        const { CONTENT_STUDIO_PLUGIN_ID } = await import("../../content-studio/methods.js");
        const dir = resolvePluginDataDir(CONTENT_STUDIO_PLUGIN_ID);
        if (!fs.existsSync(path.join(dir, "studio.db"))) {
          snap.posting = [];
          return;
        }
        const { getPostingRunner } = await import("../../content-studio/posting-service.js");
        const { listTargets } = await import("../../content-studio/posting-ops.js");
        snap.posting = listTargets(getPostingRunner(dir)).targets;
      } catch {
        snap.posting = [];
      }
    })(),
    (async () => {
      try {
        snap.heartbeatMod = await import("../../infra/heartbeat-runner.js");
        snap.heartbeatEvents = await import("../../infra/heartbeat-events.js");
      } catch {
        /* heartbeat module unavailable */
      }
    })(),
    (async () => {
      try {
        const { getGoalStore } = await import("../../autonomy/goals/store.js");
        snap.goals = getGoalStore().list({
          status: ["queued", "running", "checking", "paused"],
          limit: 100,
        }) as never;
      } catch {
        snap.goals = [];
      }
    })(),
    (async () => {
      try {
        const { getQueueStore } = await import("../../queue/store.js");
        snap.queue = getQueueStore().list({
          status: ["queued", "running", "paused", "blocked"],
          limit: 100,
        }) as never;
      } catch {
        snap.queue = [];
      }
    })(),
    (async () => {
      try {
        const { listDaemons } = await import("../../workflows/continuous-runner.js");
        snap.loops = listDaemons();
      } catch {
        snap.loops = [];
      }
    })(),
  ]);
}

export async function listAllSchedules(context: Pick<GatewayRequestContext, "cron">) {
  await preload();
  return collectSchedules(productionScheduleDeps(context));
}

function splitId(id: string): { source: string; sourceId: string } | null {
  const i = id.indexOf(":");
  if (i <= 0) return null;
  return { source: id.slice(0, i), sourceId: id.slice(i + 1) };
}

/** Confirmed proposal → cron service. */
export function cronApplier(context: Pick<GatewayRequestContext, "cron">): ScheduleApplier {
  return async ({ action, draft, jobId }) => {
    const tz = ownerTimezone();
    const deps = { nowMs: Date.now(), ownerTz: tz };
    if (action === "delete") {
      if (!jobId) throw new Error("jobId required");
      await context.cron.remove(jobId);
      return { jobId };
    }
    if (!draft) throw new Error("draft required");
    if (action === "update") {
      if (!jobId) throw new Error("jobId required");
      const job = (await context.cron.update(jobId, draftToCronPatch(draft))) as CronJob;
      return { jobId: job.id, entry: cronJobToEntry(job, deps) };
    }
    const job = (await context.cron.add(draftToCronCreate(draft))) as CronJob;
    return { jobId: job.id, entry: cronJobToEntry(job, deps) };
  };
}

function requesterFrom(params: Record<string, unknown> | undefined) {
  const sessionKey = str(params?.sessionKey) ?? null;
  return {
    sessionKey,
    agentId:
      str(params?.agentId) ??
      (sessionKey ? (parseAgentSessionKey(sessionKey)?.agentId ?? null) : null),
    label: str(params?.label) ?? null,
    channel: str(params?.channel) ?? null,
  };
}

async function findCronEntry(
  context: Pick<GatewayRequestContext, "cron">,
  jobId: string,
): Promise<{ job: CronJob; entry: ScheduleEntry } | null> {
  const jobs = (await context.cron.list({ includeDisabled: true })) as CronJob[];
  const job = jobs.find((j) => j.id === jobId);
  return job
    ? { job, entry: cronJobToEntry(job, { nowMs: Date.now(), ownerTz: ownerTimezone() }) }
    : null;
}

const CHAT_STATUSES = new Set([
  "pending",
  "confirmed",
  "cancelled",
  "expired",
  "failed",
  "shown",
  "all",
]);

export const schedulesHandlers: GatewayRequestHandlers = {
  "schedules.list": async ({ params, respond, context }) => {
    try {
      const res = await listAllSchedules(context);
      const entries = filterEntries(res.entries, {
        source: str(params?.source),
        bucket: str(params?.bucket),
        query: str(params?.query),
      });
      respond(true, { ...res, entries });
    } catch (err) {
      respond(false, undefined, errorShape(ErrorCodes.UNAVAILABLE, String(err)));
    }
  },

  "schedules.preview": ({ params, respond }) => {
    const c = (params?.cadence ?? {}) as Record<string, unknown>;
    const tz = ownerTimezone();
    let cadence: Cadence;
    if (c.kind === "every") cadence = { kind: "every", everyMs: Number(c.everyMs) || 0 };
    else if (c.kind === "at")
      cadence = {
        kind: "at",
        atMs: typeof c.atMs === "number" ? c.atMs : Date.parse(String(c.at ?? "")),
      };
    else
      cadence = {
        kind: "cron",
        expr: String(c.expr ?? ""),
        ...(str(c.tz) ? { tz: str(c.tz) } : {}),
      };
    const error =
      cadence.kind === "cron"
        ? cronError(cadence.expr, cadence.tz)
        : cadence.kind === "every"
          ? cadence.everyMs < 60_000
            ? "interval must be at least 1 minute"
            : null
          : cadence.kind === "at"
            ? Number.isFinite(cadence.atMs)
              ? cadence.atMs <= Date.now()
                ? "that time is in the past"
                : null
              : "pick a valid date and time"
            : null;
    respond(true, {
      ok: !error,
      ...(error ? { error } : {}),
      label: error ? "" : describeCadence(cadence, { ownerTz: tz }),
      bucket: cadenceBucket(cadence),
      upcoming: error ? [] : nextRuns(cadence, Date.now(), 5, tz),
      ownerTz: tz,
    });
  },

  "schedules.draft": async ({ params, respond, context }) => {
    const id = str(params?.id);
    const ref = id ? splitId(id) : null;
    const jobId = ref?.source === "cron" ? ref.sourceId : str(params?.jobId);
    if (!jobId) return respond(false, undefined, bad("only cron schedules have an editable draft"));
    const hit = await findCronEntry(context, jobId);
    if (!hit) return respond(false, undefined, bad(`schedule not found: ${jobId}`));
    respond(true, {
      jobId,
      draft: cronJobToDraft(hit.job),
      entry: hit.entry,
      ownerTz: ownerTimezone(),
    });
  },

  "schedules.run": async ({ params, respond, context }) => {
    const ref = splitId(str(params?.id) ?? "");
    if (!ref) return respond(false, undefined, bad("id required (<source>:<id>)"));
    try {
      if (ref.source === "cron") {
        // An isolated agent turn can run for minutes: start it and answer at once;
        // the row's lastRun / history pick up the outcome.
        const jobs = (await context.cron.list({ includeDisabled: true })) as CronJob[];
        if (!jobs.some((j) => j.id === ref.sourceId))
          return respond(false, undefined, bad(`schedule not found: ${ref.sourceId}`));
        void context.cron.run(ref.sourceId, "force").catch(() => undefined);
        return respond(true, { ok: true, result: { started: true } });
      }
      if (ref.source === "scheduled-task") {
        const { getScheduledTaskService } =
          await import("../../autonomy/scheduled-tasks/runtime.js");
        const run = getScheduledTaskService().runNow(ref.sourceId, "manual");
        return respond(true, { ok: true, result: { runId: run.id } });
      }
      if (ref.source === "daily-review") {
        const { refreshInChild } = await import("../../daily-review/service.js");
        const { today } = await import("../../daily-review/util.js");
        // Same child-process path as daily_review.summarize (never blocks the gateway).
        const date = today();
        void refreshInChild(
          ["summary", date, ...(ref.sourceId === "telegram" ? ["--send"] : [])],
          240_000,
        );
        const result = { started: true, date };
        return respond(true, { ok: true, result });
      }
      respond(false, undefined, bad(`${ref.source} schedules can't be run from here`));
    } catch (err) {
      respond(false, undefined, bad(String((err as Error)?.message ?? err)));
    }
  },

  "schedules.toggle": async ({ params, respond, context }) => {
    const ref = splitId(str(params?.id) ?? "");
    if (!ref) return respond(false, undefined, bad("id required (<source>:<id>)"));
    if (typeof params?.enabled !== "boolean")
      return respond(false, undefined, bad("enabled required"));
    const enabled = params.enabled;
    try {
      if (ref.source === "cron") {
        await context.cron.update(ref.sourceId, { enabled });
        return respond(true, { ok: true });
      }
      if (ref.source === "scheduled-task") {
        const { getScheduledTaskService } =
          await import("../../autonomy/scheduled-tasks/runtime.js");
        getScheduledTaskService().updateTask(ref.sourceId, { enabled } as never);
        return respond(true, { ok: true });
      }
      if (ref.source === "daily-review" && ref.sourceId === "telegram") {
        const { loadConfig: loadDr, saveConfig } = await import("../../daily-review/util.js");
        const cfg = loadDr();
        saveConfig({ ...cfg, telegram: { ...cfg.telegram, enabled } });
        return respond(true, { ok: true });
      }
      respond(false, undefined, bad(`${ref.source} schedules can't be paused from here`));
    } catch (err) {
      respond(false, undefined, bad(String((err as Error)?.message ?? err)));
    }
  },

  "schedules.remove": async ({ params, respond, context }) => {
    const ref = splitId(str(params?.id) ?? "");
    if (!ref) return respond(false, undefined, bad("id required (<source>:<id>)"));
    try {
      if (ref.source === "cron") {
        await context.cron.remove(ref.sourceId);
        return respond(true, { ok: true });
      }
      if (ref.source === "scheduled-task") {
        const { getScheduledTaskService } =
          await import("../../autonomy/scheduled-tasks/runtime.js");
        await getScheduledTaskService().deleteTask(ref.sourceId);
        return respond(true, { ok: true });
      }
      if (ref.source === "reminder") {
        const { cancelAlert } = await import("../../calendar/alerts.js");
        await cancelAlert(ref.sourceId);
        return respond(true, { ok: true });
      }
      respond(false, undefined, bad(`${ref.source} schedules can't be deleted from here`));
    } catch (err) {
      respond(false, undefined, bad(String((err as Error)?.message ?? err)));
    }
  },

  "schedules.history": async ({ params, respond, context }) => {
    const ref = splitId(str(params?.id) ?? "");
    if (!ref) return respond(false, undefined, bad("id required (<source>:<id>)"));
    const limit = Math.max(1, Math.min(100, typeof params?.limit === "number" ? params.limit : 20));
    try {
      if (ref.source === "cron") {
        const entries = await readCronRunLogEntries(
          resolveCronRunLogPath({ storePath: context.cronStorePath, jobId: ref.sourceId }),
          { limit, jobId: ref.sourceId },
        );
        const runs = entries
          .map((e) => ({
            at: e.runAtMs ?? e.ts,
            status: e.status ?? "ok",
            ...(e.durationMs !== undefined ? { durationMs: e.durationMs } : {}),
            ...(e.error ? { error: e.error } : {}),
            ...(e.summary ? { summary: e.summary } : {}),
          }))
          .sort((a, b) => b.at - a.at);
        return respond(true, { runs });
      }
      if (ref.source === "scheduled-task") {
        const { getScheduledTaskService } =
          await import("../../autonomy/scheduled-tasks/runtime.js");
        const runs = getScheduledTaskService()
          .store.listRuns({ taskId: ref.sourceId, limit })
          .map((r) => ({
            at: r.createdAt,
            status: r.status === "failed" ? "error" : r.status === "delivered" ? "ok" : "running",
            ...(r.error ? { error: r.error } : {}),
            summary: `${r.trigger} run`,
          }));
        return respond(true, { runs });
      }
      respond(true, { runs: [] });
    } catch (err) {
      respond(false, undefined, bad(String((err as Error)?.message ?? err)));
    }
  },

  // ── Schedule chat cards + proposals ──────────────────────────────────────

  "schedule_chat.list": ({ params, respond }) => {
    const status = str(params?.status);
    const kind = str(params?.kind);
    const records = listScheduleChatRecords({
      status:
        status && CHAT_STATUSES.has(status) ? (status as ScheduleChatStatus | "all") : "pending",
      ...(kind === "card" || kind === "proposal" ? { kind: kind as ScheduleChatKind } : {}),
      sessionKey: str(params?.sessionKey),
      limit: typeof params?.limit === "number" ? params.limit : 100,
    });
    respond(true, {
      records,
      pendingCount: listScheduleChatRecords({ status: "pending", kind: "proposal" }).length,
    });
  },

  "schedule_chat.get": ({ params, respond }) => {
    const id = str(params?.id);
    const rec = id ? getScheduleChatRecord(id) : null;
    if (!rec) return respond(false, undefined, bad(id ? "unknown id" : "id required"));
    respond(true, rec);
  },

  "schedule_chat.wait": async ({ params, respond }) => {
    const id = str(params?.id);
    if (!id) return respond(false, undefined, bad("id required"));
    const waitSec = Math.min(
      SCHEDULE_CHAT_WAIT_MAX_SEC,
      Math.max(0, typeof params?.waitSec === "number" ? params.waitSec : 60),
    );
    const rec = await waitForScheduleProposal(id, waitSec * 1000);
    if (!rec) return respond(false, undefined, bad("unknown id"));
    respond(true, rec);
  },

  "schedule_chat.propose": async ({ params, respond, context }) => {
    const action = str(params?.action) ?? "create";
    if (action !== "create" && action !== "update" && action !== "delete")
      return respond(false, undefined, bad('action must be "create", "update" or "delete"'));
    const tz = ownerTimezone();
    let jobId = str(params?.jobId);
    if (jobId?.startsWith("cron:")) jobId = jobId.slice(5);
    let entries: ScheduleEntry[] | undefined;
    let draft = params?.draft;
    if (action !== "create") {
      if (!jobId) return respond(false, undefined, bad(`${action} needs jobId (a cron job id)`));
      const hit = await findCronEntry(context, jobId);
      if (!hit) return respond(false, undefined, bad(`cron job not found: ${jobId}`));
      entries = [hit.entry];
      // update: start from the current job, then lay the agent's changes over it.
      if (action === "update") {
        const base = cronJobToDraft(hit.job) as unknown as Record<string, unknown>;
        const over = (draft && typeof draft === "object" ? draft : {}) as Record<string, unknown>;
        draft = {
          ...base,
          ...over,
          cadence: over.cadence ?? base.cadence,
          target: over.target
            ? { ...(base.target as object), ...(over.target as object) }
            : base.target,
        };
      }
    }
    try {
      const rec = createScheduleProposal({
        action,
        title: str(params?.title),
        note: str(params?.note),
        draft,
        jobId,
        entries,
        ownerTz: tz,
        requester: requesterFrom(params),
        timeoutMs: typeof params?.timeoutSec === "number" ? params.timeoutSec * 1000 : undefined,
      });
      respond(true, rec);
    } catch (err) {
      respond(false, undefined, bad((err as Error).message));
    }
  },

  "schedule_chat.card": async ({ params, respond, context }) => {
    try {
      const all = await listAllSchedules(context);
      const ids = Array.isArray(params?.ids)
        ? (params.ids as unknown[]).filter((v): v is string => typeof v === "string")
        : str(params?.jobId)
          ? [str(params?.jobId)!.replace(/^cron:/, "")]
          : undefined;
      const entries = filterEntries(all.entries, {
        source: str(params?.source),
        bucket: str(params?.bucket),
        query: str(params?.query),
        ids,
      });
      const rec = postScheduleCard({
        title:
          str(params?.title) ??
          (entries.length === 1 ? entries[0]!.name : `${entries.length} schedules`),
        note: str(params?.note),
        entries,
        ownerTz: all.ownerTz,
        requester: requesterFrom(params),
      });
      respond(true, rec);
    } catch (err) {
      respond(false, undefined, bad(String((err as Error)?.message ?? err)));
    }
  },

  "schedule_chat.cancel": ({ params, respond, client }) => {
    const id = str(params?.id);
    if (!id) return respond(false, undefined, bad("id required"));
    const fromUi =
      client?.connect?.client?.id === "infinibot-control-ui" ||
      client?.connect?.client?.mode === "webchat";
    const r = cancelScheduleProposal(id, str(params?.reason), fromUi ? "ui" : "agent");
    if (!r.ok) return respond(false, undefined, bad(r.error));
    respond(true, r.record);
  },

  "schedule_chat.confirm": async ({ params, respond, context }) => {
    const id = str(params?.id);
    if (!id) return respond(false, undefined, bad("id required"));
    const r = await confirmScheduleProposal(id, params?.draft, "ui", cronApplier(context));
    if (!r.ok) {
      // Apply / validation failure keeps the proposal open: the modal shows the message.
      return respond(true, {
        ok: false,
        error: r.error,
        ...(r.record ? { record: r.record } : {}),
      });
    }
    respond(true, { ok: true, record: r.record });
  },
};
