/**
 * ScheduleDraft — the editable shape behind the chat schedule modal and the
 * `schedule_propose` tool, plus pure conversions to / from the cron service
 * (src/cron/types.ts). One draft = one cron job:
 *
 *   target "prompt"    isolated agentTurn (optionally delivered to a channel)
 *   target "workflow"  isolated agentTurn that runs a saved workflow by id —
 *                      tagged `description: "workflow:<id>"` so the Schedule
 *                      page links it to the workflow exactly
 *   target "reminder"  main-session systemEvent (a note into the main chat)
 */

import type { CronJob, CronJobCreate, CronJobPatch, CronSchedule } from "../cron/types.js";
import { cronError, isValidTimezone, type Cadence } from "./cadence.js";

export type DraftCadence =
  | { kind: "cron"; expr: string; tz?: string }
  | { kind: "every"; everyMs: number }
  | { kind: "at"; atMs: number };

export type DraftTarget =
  | {
      kind: "prompt";
      message: string;
      agentId?: string;
      model?: string;
      channel?: string;
      to?: string;
    }
  | {
      kind: "workflow";
      workflowId: string;
      workflowName?: string;
      agentId?: string;
      inputs?: string;
    }
  | { kind: "reminder"; text: string };

export interface ScheduleDraft {
  name: string;
  cadence: DraftCadence;
  target: DraftTarget;
  enabled: boolean;
}

export const WORKFLOW_TAG = "workflow:";
const NAME_MAX = 120;
const TEXT_MAX = 8_000;

function str(v: unknown, max = TEXT_MAX): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

/** Loose input (tool args / RPC params / modal state) → validated draft. Throws with a readable message. */
export function normalizeDraft(raw: unknown, fallbackTz?: string): ScheduleDraft {
  if (!raw || typeof raw !== "object") throw new Error("schedule draft required");
  const r = raw as Record<string, unknown>;
  const c = (r.cadence ?? r.schedule ?? {}) as Record<string, unknown>;
  let cadence: DraftCadence;
  const kind = str(c.kind) || (c.expr ? "cron" : c.everyMs ? "every" : c.atMs || c.at ? "at" : "");
  if (kind === "cron") {
    const expr = str(c.expr, 120);
    const tz = str(c.tz, 64) || fallbackTz || undefined;
    const err = cronError(expr, tz);
    if (err) throw new Error(`cadence: ${err}`);
    cadence = { kind: "cron", expr, ...(tz ? { tz } : {}) };
  } else if (kind === "every") {
    const everyMs = Number(c.everyMs);
    if (!Number.isFinite(everyMs) || everyMs < 60_000)
      throw new Error("cadence: interval must be at least 1 minute");
    cadence = { kind: "every", everyMs: Math.floor(everyMs) };
  } else if (kind === "at") {
    const atMs =
      typeof c.atMs === "number" ? c.atMs : typeof c.at === "string" ? Date.parse(c.at) : NaN;
    if (!Number.isFinite(atMs)) throw new Error("cadence: pick a valid date and time");
    cadence = { kind: "at", atMs };
  } else {
    throw new Error('cadence.kind must be "cron", "every" or "at"');
  }
  if (cadence.kind === "cron" && cadence.tz && !isValidTimezone(cadence.tz))
    throw new Error(`unknown timezone "${cadence.tz}"`);

  const t = (r.target ?? {}) as Record<string, unknown>;
  const tkind = str(t.kind) || (t.workflowId ? "workflow" : t.text ? "reminder" : "prompt");
  let target: DraftTarget;
  if (tkind === "workflow") {
    const workflowId = str(t.workflowId, 200);
    if (!workflowId) throw new Error("target: workflowId required");
    target = {
      kind: "workflow",
      workflowId,
      ...(str(t.workflowName, 200) ? { workflowName: str(t.workflowName, 200) } : {}),
      ...(str(t.agentId, 64) ? { agentId: str(t.agentId, 64) } : {}),
      ...(str(t.inputs, 2_000) ? { inputs: str(t.inputs, 2_000) } : {}),
    };
  } else if (tkind === "reminder") {
    const text = str(t.text);
    if (!text) throw new Error("target: reminder text required");
    target = { kind: "reminder", text };
  } else {
    const message = str(t.message);
    if (!message) throw new Error("target: the prompt the agent should run is required");
    target = {
      kind: "prompt",
      message,
      ...(str(t.agentId, 64) ? { agentId: str(t.agentId, 64) } : {}),
      ...(str(t.model, 120) ? { model: str(t.model, 120) } : {}),
      ...(str(t.channel, 40) ? { channel: str(t.channel, 40) } : {}),
      ...(str(t.to, 200) ? { to: str(t.to, 200) } : {}),
    };
  }
  const name =
    str(r.name, NAME_MAX) ||
    (target.kind === "workflow"
      ? `Workflow: ${target.workflowName ?? target.workflowId}`
      : target.kind === "reminder"
        ? target.text.slice(0, 60)
        : target.message.slice(0, 60));
  return { name, cadence, target, enabled: r.enabled !== false };
}

export function workflowPrompt(t: Extract<DraftTarget, { kind: "workflow" }>): string {
  const label = t.workflowName ? `"${t.workflowName}"` : t.workflowId;
  const inputs = t.inputs ? ` Inputs: ${t.inputs}` : "";
  return `Run the workflow named ${label} using the workflows tool (action "run"). Workflow id: ${t.workflowId}.${inputs}`;
}

function toCronSchedule(c: DraftCadence): CronSchedule {
  if (c.kind === "cron") return { kind: "cron", expr: c.expr, ...(c.tz ? { tz: c.tz } : {}) };
  if (c.kind === "every") return { kind: "every", everyMs: c.everyMs };
  return { kind: "at", atMs: c.atMs };
}

/** Draft → cron.add params. Pure. */
export function draftToCronCreate(d: ScheduleDraft): CronJobCreate {
  const schedule = toCronSchedule(d.cadence);
  const base = {
    name: d.name,
    enabled: d.enabled,
    schedule,
    ...(d.cadence.kind === "at" ? { deleteAfterRun: true } : {}),
  };
  if (d.target.kind === "reminder") {
    return {
      ...base,
      sessionTarget: "main",
      wakeMode: "now",
      payload: { kind: "systemEvent", text: d.target.text },
    } as CronJobCreate;
  }
  if (d.target.kind === "workflow") {
    return {
      ...base,
      description: `${WORKFLOW_TAG}${d.target.workflowId}`,
      ...(d.target.agentId ? { agentId: d.target.agentId } : {}),
      sessionTarget: "isolated",
      wakeMode: "now",
      payload: { kind: "agentTurn", message: workflowPrompt(d.target) },
    } as CronJobCreate;
  }
  const t = d.target;
  return {
    ...base,
    ...(t.agentId ? { agentId: t.agentId } : {}),
    sessionTarget: "isolated",
    wakeMode: "now",
    payload: {
      kind: "agentTurn",
      message: t.message,
      ...(t.model ? { model: t.model } : {}),
      ...(t.channel || t.to
        ? { deliver: true, channel: (t.channel || "last") as never, ...(t.to ? { to: t.to } : {}) }
        : {}),
    },
  } as CronJobCreate;
}

/** Draft → cron.update patch (full replacement of the editable fields). Pure. */
export function draftToCronPatch(d: ScheduleDraft): CronJobPatch {
  const create = draftToCronCreate(d);
  const patch: CronJobPatch = {
    name: create.name,
    enabled: create.enabled,
    schedule: create.schedule,
    sessionTarget: create.sessionTarget,
    wakeMode: create.wakeMode,
    payload: create.payload,
    description: create.description ?? "",
  };
  if (create.agentId) patch.agentId = create.agentId;
  return patch;
}

const WORKFLOW_ID_RE = /Workflow id:\s*([\w\-./:]+?)\.?(?:\s|$)/;

/** Workflow id a cron job runs, from the tag or the legacy page-generated prompt. Pure. */
export function cronJobWorkflowId(job: Pick<CronJob, "description" | "payload">): string | null {
  if (job.description?.startsWith(WORKFLOW_TAG)) return job.description.slice(WORKFLOW_TAG.length);
  if (job.payload.kind === "agentTurn") {
    const m = WORKFLOW_ID_RE.exec(job.payload.message);
    if (m) return m[1]!;
  }
  return null;
}

/** Cron job → draft (for "edit" in the modal). Pure. */
export function cronJobToDraft(job: CronJob): ScheduleDraft {
  const s = job.schedule;
  const cadence: DraftCadence =
    s.kind === "cron"
      ? { kind: "cron", expr: s.expr, ...(s.tz ? { tz: s.tz } : {}) }
      : s.kind === "every"
        ? { kind: "every", everyMs: s.everyMs }
        : { kind: "at", atMs: s.atMs };
  let target: DraftTarget;
  const wf = cronJobWorkflowId(job);
  if (job.payload.kind === "systemEvent") target = { kind: "reminder", text: job.payload.text };
  else if (wf) {
    const name = /workflow named "([^"]+)"/.exec(job.payload.message)?.[1];
    target = {
      kind: "workflow",
      workflowId: wf,
      ...(name ? { workflowName: name } : {}),
      ...(job.agentId ? { agentId: job.agentId } : {}),
    };
  } else {
    const p = job.payload;
    target = {
      kind: "prompt",
      message: p.message,
      ...(job.agentId ? { agentId: job.agentId } : {}),
      ...(p.model ? { model: p.model } : {}),
      ...(p.deliver && p.channel ? { channel: String(p.channel) } : {}),
      ...(p.deliver && p.to ? { to: p.to } : {}),
    };
  }
  return { name: job.name, cadence, target, enabled: job.enabled };
}

export function draftCadence(d: ScheduleDraft): Cadence {
  return d.cadence;
}

/** One line for the card / tool result: what the schedule does. Pure. */
export function describeTarget(t: DraftTarget): string {
  if (t.kind === "workflow") return `Runs workflow ${t.workflowName ?? t.workflowId}`;
  if (t.kind === "reminder") return `Reminder in the main chat: ${t.text}`;
  const to = t.channel || t.to ? ` → ${t.channel ?? "last"}${t.to ? ` ${t.to}` : ""}` : "";
  return `${t.agentId ? `Agent ${t.agentId}` : "Agent"} runs: ${t.message}${to}`;
}
