/**
 * Schedule chat tools: `schedule_show`, `schedule_propose`, `wait_schedule_proposal`.
 *
 * Native agents get them from createInfiniBotTools; CLI brains (Claude Code,
 * Codex, Gemini, Grok, OpenCode) and external MCP clients get the same tools
 * through the InfiniBot MCP server (agent.tools.list / agent.tools.invoke).
 *
 *   schedule_show     render one or more schedules (cron jobs, workflow
 *                     schedules, daily review, reminders, posting, heartbeats…)
 *                     as an inline card in the asking chat. Returns the rows.
 *   schedule_propose  propose creating / updating / deleting a schedule. The
 *                     person reviews it in the custom schedule modal (cadence
 *                     presets or cron, time + timezone, target), edits it if
 *                     they like and confirms; only then is the cron job written.
 *                     Blocks up to waitSec, then returns {status:"pending"} —
 *                     keep waiting with wait_schedule_proposal.
 *
 * All three go through gateway RPCs (schedule_chat.*), so they work the same
 * from the gateway process, a sub-agent, or a CLI brain over MCP.
 */

import { Type } from "@sinclair/typebox";

import type { InfinibotConfig } from "../../config/config.js";
import { resolvePublicBaseUrl } from "../../notifications/links.js";
import type { ScheduleEntry } from "../../schedules/aggregate.js";
import type { ScheduleChatRecord } from "../../schedules/chat-registry.js";
import { describeTarget } from "../../schedules/draft.js";
import type { AnyAgentTool } from "./common.js";
import { jsonResult, readNumberParam, readStringParam } from "./common.js";
import { callGatewayTool } from "./gateway.js";

export const SCHEDULE_WAIT_MAX_SEC = 300;
const DEFAULT_WAIT_SEC = 240;

type ToolOpts = {
  agentSessionKey?: string;
  agentChannel?: string;
  config?: InfinibotConfig;
};

type Caller = (
  method: string,
  params: Record<string, unknown>,
  timeoutMs?: number,
) => Promise<unknown>;

const defaultCaller: Caller = (method, params, timeoutMs) =>
  callGatewayTool(method, { timeoutMs: timeoutMs ?? 30_000 }, params);

const CadenceSchema = Type.Object(
  {
    kind: Type.Union([Type.Literal("cron"), Type.Literal("every"), Type.Literal("at")]),
    expr: Type.Optional(
      Type.String({
        description:
          '5-field cron "min hour dom month dow", e.g. "0 9 * * 1" = every Monday 9:00, "0 9 * * *" = daily 9:00, "0 9 1 * *" = 1st of the month.',
      }),
    ),
    tz: Type.Optional(
      Type.String({ description: "IANA timezone (defaults to the owner's timezone)." }),
    ),
    everyMs: Type.Optional(Type.Number({ description: 'kind "every": interval in ms (≥ 60000).' })),
    at: Type.Optional(
      Type.String({
        description: 'kind "at": one-time ISO date-time, e.g. "2026-11-05T09:00:00-08:00".',
      }),
    ),
  },
  { description: "When it runs." },
);

const TargetSchema = Type.Object(
  {
    kind: Type.Union([Type.Literal("prompt"), Type.Literal("workflow"), Type.Literal("reminder")]),
    message: Type.Optional(
      Type.String({ description: 'kind "prompt": what the agent should do each run.' }),
    ),
    agentId: Type.Optional(
      Type.String({ description: "Agent that runs it (default: the default agent)." }),
    ),
    model: Type.Optional(Type.String()),
    channel: Type.Optional(
      Type.String({
        description: 'Deliver the output to a channel ("telegram", "discord", "last"…).',
      }),
    ),
    to: Type.Optional(Type.String({ description: "Recipient on that channel." })),
    workflowId: Type.Optional(Type.String({ description: 'kind "workflow": saved workflow id.' })),
    workflowName: Type.Optional(Type.String()),
    inputs: Type.Optional(Type.String({ description: "Workflow inputs (free text / JSON)." })),
    text: Type.Optional(
      Type.String({ description: 'kind "reminder": note posted into the main chat.' }),
    ),
  },
  { description: "What runs." },
);

const ShowSchema = Type.Object({
  jobId: Type.Optional(
    Type.String({ description: "One cron job id (e.g. right after you created it)." }),
  ),
  ids: Type.Optional(
    Type.Array(Type.String(), {
      description:
        'Schedule ids from schedules.list ("cron:<id>", "scheduled-task:<id>", "daily-review:summary"…).',
    }),
  ),
  source: Type.Optional(
    Type.String({
      description:
        'Only one source: "cron", "scheduled-task", "daily-review", "reminder", "content-posting", "heartbeat", "workflow-loop", "systemd", "goal", "queue".',
    }),
  ),
  bucket: Type.Optional(
    Type.String({
      description: 'Only "daily", "weekly", "monthly", "hourly", "custom", "once" or "event".',
    }),
  ),
  query: Type.Optional(
    Type.String({ description: "Text filter on name / target / cadence / workflow." }),
  ),
  title: Type.Optional(Type.String({ description: "Card headline." })),
  note: Type.Optional(Type.String({ description: "One line shown under the headline." })),
});

const ProposeSchema = Type.Object({
  action: Type.Optional(
    Type.Union([Type.Literal("create"), Type.Literal("update"), Type.Literal("delete")], {
      description: 'Default "create". update/delete need jobId.',
    }),
  ),
  jobId: Type.Optional(Type.String({ description: "Existing cron job id (update / delete)." })),
  name: Type.Optional(Type.String({ description: "Short schedule name." })),
  cadence: Type.Optional(CadenceSchema),
  target: Type.Optional(TargetSchema),
  enabled: Type.Optional(Type.Boolean()),
  note: Type.Optional(Type.String({ description: "Why / what it's for — shown in the modal." })),
  timeoutSec: Type.Optional(Type.Number({ description: "Proposal lifetime (default 1800)." })),
  waitSec: Type.Optional(
    Type.Number({
      description: `How long THIS call blocks (default ${DEFAULT_WAIT_SEC}, max ${SCHEDULE_WAIT_MAX_SEC}).`,
    }),
  ),
});

const WaitSchema = Type.Object({
  proposalId: Type.String({ minLength: 1 }),
  waitSec: Type.Optional(Type.Number()),
});

function clampWait(raw: number | undefined): number {
  return Math.max(0, Math.min(SCHEDULE_WAIT_MAX_SEC, raw ?? DEFAULT_WAIT_SEC));
}

function isNonUiChannel(channel: string | undefined): boolean {
  const c = (channel ?? "").trim().toLowerCase();
  return Boolean(c) && c !== "webchat" && c !== "internal";
}

export function scheduleProposalLink(id: string, cfg?: InfinibotConfig | null): string | null {
  const base = resolvePublicBaseUrl(cfg ?? null);
  return base ? `${base.replace(/\/+$/, "")}/chat?schedule=${encodeURIComponent(id)}` : null;
}

/** Compact rows for the agent (the card in chat shows the full thing). */
export function summarizeEntries(entries: ScheduleEntry[]) {
  return entries.map((e) => ({
    id: e.id,
    name: e.name,
    cadence: e.cadenceLabel,
    bucket: e.bucket,
    enabled: e.enabled,
    nextRun: e.nextRunAtMs ? new Date(e.nextRunAtMs).toISOString() : null,
    lastRun: e.lastRunAtMs ? new Date(e.lastRunAtMs).toISOString() : null,
    lastStatus: e.lastStatus,
    owner: e.owner,
    target: e.target,
    ...(e.workflowId ? { workflowId: e.workflowId } : {}),
  }));
}

/** What the agent sees for a proposal. */
export function describeProposalOutcome(rec: ScheduleChatRecord) {
  const base = { proposalId: rec.id, action: rec.action };
  if (rec.status === "pending") {
    return {
      ...base,
      status: "pending" as const,
      expiresAt: new Date(rec.expiresAt).toISOString(),
      instruction:
        "The schedule card is waiting in the user's chat. Don't create the job another way — call wait_schedule_proposal with this proposalId to keep waiting.",
    };
  }
  if (rec.status === "confirmed") {
    const entry = rec.entries?.[0];
    return {
      ...base,
      status: "confirmed" as const,
      jobId: rec.result?.jobId,
      edited: rec.result?.edited === true,
      ...(rec.draft ? { name: rec.draft.name, does: describeTarget(rec.draft.target) } : {}),
      ...(entry
        ? {
            cadence: entry.cadenceLabel,
            nextRun: entry.nextRunAtMs ? new Date(entry.nextRunAtMs).toISOString() : null,
          }
        : {}),
      instruction:
        rec.action === "delete"
          ? "Deleted. Tell the user in one line."
          : rec.result?.edited
            ? "Saved with the user's edits — describe the FINAL cadence/target above, not your original proposal."
            : "Saved. Tell the user in one line when it next runs.",
    };
  }
  return {
    ...base,
    status: rec.status,
    reason: rec.result?.reason ?? rec.result?.error,
    instruction:
      rec.status === "expired"
        ? "Nobody confirmed before it expired. Nothing was scheduled."
        : "The user declined. Nothing was scheduled; don't propose the same thing again right away.",
  };
}

function buildDraft(params: Record<string, unknown>): Record<string, unknown> | undefined {
  const cadence = params.cadence as Record<string, unknown> | undefined;
  const target = params.target as Record<string, unknown> | undefined;
  const name = readStringParam(params, "name");
  if (!cadence && !target && !name && typeof params.enabled !== "boolean") return undefined;
  return {
    ...(name ? { name } : {}),
    ...(cadence ? { cadence } : {}),
    ...(target ? { target } : {}),
    ...(typeof params.enabled === "boolean" ? { enabled: params.enabled } : {}),
  };
}

/**
 * Fire-and-forget schedule card after another tool (cron / scheduled_task)
 * created, changed or listed schedules, so the user sees it in chat whatever
 * tool the agent picked. Never throws, never delays the tool by more than 4 s.
 */
export async function postScheduleCardQuietly(
  card: { jobId?: string; ids?: string[]; source?: string; title?: string; note?: string },
  ctx: { sessionKey?: string; channel?: string },
  call: Caller = defaultCaller,
): Promise<string | null> {
  if (!ctx.sessionKey) return null;
  try {
    const rec = (await call(
      "schedule_chat.card",
      { ...card, sessionKey: ctx.sessionKey, channel: ctx.channel ?? null },
      4_000,
    )) as ScheduleChatRecord | null;
    return rec?.id ?? null;
  } catch {
    return null;
  }
}

export function createScheduleShowTool(
  opts: ToolOpts = {},
  call: Caller = defaultCaller,
): AnyAgentTool {
  return {
    label: "Show schedules",
    name: "schedule_show",
    description:
      "Show schedules to the user as an inline schedule card in their InfiniBot chat (cron jobs, scheduled workflows, scheduled agent tasks, Daily Review, reminders, Content Studio posting, agent heartbeats, system timers). " +
      "Use it whenever you list, create or change a schedule so the user SEES it: pass jobId right after creating one, or source / bucket / query to list. Returns the same rows so you can summarize them.",
    parameters: ShowSchema,
    execute: async (_id, args) => {
      const params = args as Record<string, unknown>;
      try {
        const rec = (await call("schedule_chat.card", {
          ...(readStringParam(params, "jobId") ? { jobId: readStringParam(params, "jobId") } : {}),
          ...(Array.isArray(params.ids) ? { ids: params.ids } : {}),
          ...(readStringParam(params, "source")
            ? { source: readStringParam(params, "source") }
            : {}),
          ...(readStringParam(params, "bucket")
            ? { bucket: readStringParam(params, "bucket") }
            : {}),
          ...(readStringParam(params, "query") ? { query: readStringParam(params, "query") } : {}),
          ...(readStringParam(params, "title") ? { title: readStringParam(params, "title") } : {}),
          ...(readStringParam(params, "note") ? { note: readStringParam(params, "note") } : {}),
          sessionKey: opts.agentSessionKey ?? null,
          channel: opts.agentChannel ?? null,
        })) as ScheduleChatRecord;
        const entries = rec.entries ?? [];
        return jsonResult({
          status: "shown",
          cardId: rec.id,
          ownerTimezone: rec.ownerTz,
          count: entries.length,
          schedules: summarizeEntries(entries),
          ...(isNonUiChannel(opts.agentChannel)
            ? {
                instruction:
                  "This channel has no cards: list the schedules in your reply (name, cadence, next run).",
              }
            : {}),
        });
      } catch (err) {
        return jsonResult({ status: "error", error: (err as Error).message });
      }
    },
  };
}

export function createScheduleProposeTool(
  opts: ToolOpts = {},
  call: Caller = defaultCaller,
): AnyAgentTool {
  return {
    label: "Propose a schedule",
    name: "schedule_propose",
    description:
      "Propose creating, changing or deleting a recurring/one-time schedule and let the user confirm it in InfiniBot's schedule modal (they can edit cadence presets or cron, time, timezone and what runs). " +
      'target.kind: "prompt" (an agent runs message; optional channel delivery), "workflow" (runs a saved workflow by workflowId), "reminder" (note into the main chat). ' +
      'cadence: {kind:"cron", expr:"0 9 * * 1", tz?} | {kind:"every", everyMs} | {kind:"at", at:ISO}. ' +
      'Returns {status:"confirmed", jobId, edited} (describe the final version) — or "pending" (call wait_schedule_proposal), "cancelled", "expired". ' +
      "Prefer this over writing cron jobs directly whenever a person is in the conversation.",
    parameters: ProposeSchema,
    execute: async (_id, args) => {
      const params = args as Record<string, unknown>;
      const action = readStringParam(params, "action") ?? "create";
      const waitSec = clampWait(readNumberParam(params, "waitSec"));
      let rec: ScheduleChatRecord;
      try {
        rec = (await call("schedule_chat.propose", {
          action,
          ...(readStringParam(params, "jobId") ? { jobId: readStringParam(params, "jobId") } : {}),
          ...(buildDraft(params) ? { draft: buildDraft(params) } : {}),
          ...(readStringParam(params, "note") ? { note: readStringParam(params, "note") } : {}),
          ...(readNumberParam(params, "timeoutSec")
            ? { timeoutSec: readNumberParam(params, "timeoutSec") }
            : {}),
          sessionKey: opts.agentSessionKey ?? null,
          channel: opts.agentChannel ?? null,
        })) as ScheduleChatRecord;
      } catch (err) {
        return jsonResult({ status: "error", error: (err as Error).message });
      }
      if (isNonUiChannel(opts.agentChannel)) {
        const link = scheduleProposalLink(rec.id, opts.config);
        return jsonResult({
          ...describeProposalOutcome(rec),
          link,
          instruction: `This channel has no schedule modal. Describe the schedule in your reply and send ${link ? `this link to review it: ${link}` : "the user to InfiniBot's chat to confirm it"}. Then call wait_schedule_proposal with proposalId ${rec.id}.`,
        });
      }
      if (waitSec <= 0) return jsonResult(describeProposalOutcome(rec));
      try {
        const done = (await call(
          "schedule_chat.wait",
          { id: rec.id, waitSec },
          (waitSec + 20) * 1000,
        )) as ScheduleChatRecord;
        return jsonResult(describeProposalOutcome(done ?? rec));
      } catch {
        return jsonResult(describeProposalOutcome(rec));
      }
    },
  };
}

export function createWaitScheduleProposalTool(call: Caller = defaultCaller): AnyAgentTool {
  return {
    label: "Wait for schedule confirmation",
    name: "wait_schedule_proposal",
    description:
      "Keep waiting for the user to confirm / edit / decline a schedule_propose proposalId. Blocks up to waitSec, then returns the same shape (status pending → call again). Survives reloads and gateway restarts.",
    parameters: WaitSchema,
    execute: async (_id, args) => {
      const params = args as Record<string, unknown>;
      const id = readStringParam(params, "proposalId", { required: true });
      const waitSec = clampWait(readNumberParam(params, "waitSec"));
      try {
        const rec = (await call(
          "schedule_chat.wait",
          { id, waitSec },
          (waitSec + 20) * 1000,
        )) as ScheduleChatRecord;
        return jsonResult(describeProposalOutcome(rec));
      } catch (err) {
        return jsonResult({ status: "error", error: (err as Error).message });
      }
    },
  };
}
