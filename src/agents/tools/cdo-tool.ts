/**
 * `cdo` agent tool — the Chief Development Officer's working surface:
 * completion ledger (requests with acceptance criteria + evidence, mirrored
 * to kanban), monitors ("keep X up"), incidents, client registry, daily
 * brief and the watchdog. Every action proxies a `cdo.*` gateway RPC.
 */

import { Type } from "@sinclair/typebox";

import { stringEnum } from "../schema/typebox.js";
import { type AnyAgentTool, jsonResult, readStringParam } from "./common.js";
import { callGatewayTool } from "./gateway.js";

const ACTIONS = [
  "status",
  "request.create",
  "request.list",
  "request.get",
  "request.update",
  "request.add_criterion",
  "request.evidence",
  "request.link_run",
  "request.block",
  "request.unblock",
  "monitor.add",
  "monitor.list",
  "monitor.get",
  "monitor.update",
  "monitor.check",
  "monitor.delete",
  "incident.list",
  "incident.note",
  "client.list",
  "client.upsert",
  "client.delete",
  "brief.preview",
  "brief.send",
  "watchdog.run",
  "settings.get",
  "settings.set",
] as const;

const METHOD: Record<(typeof ACTIONS)[number], string> = {
  status: "cdo.status",
  "request.create": "cdo.requests.create",
  "request.list": "cdo.requests.list",
  "request.get": "cdo.requests.get",
  "request.update": "cdo.requests.update",
  "request.add_criterion": "cdo.requests.addCriterion",
  "request.evidence": "cdo.requests.evidence",
  "request.link_run": "cdo.requests.linkRun",
  "request.block": "cdo.requests.block",
  "request.unblock": "cdo.requests.unblock",
  "monitor.add": "cdo.monitors.add",
  "monitor.list": "cdo.monitors.list",
  "monitor.get": "cdo.monitors.get",
  "monitor.update": "cdo.monitors.update",
  "monitor.check": "cdo.monitors.check",
  "monitor.delete": "cdo.monitors.delete",
  "incident.list": "cdo.incidents.list",
  "incident.note": "cdo.incidents.note",
  "client.list": "cdo.clients.list",
  "client.upsert": "cdo.clients.upsert",
  "client.delete": "cdo.clients.delete",
  "brief.preview": "cdo.brief.get",
  "brief.send": "cdo.brief.send",
  "watchdog.run": "cdo.watchdog.run",
  "settings.get": "cdo.settings.get",
  "settings.set": "cdo.settings.set",
};

const Obj = (d: string) =>
  Type.Optional(Type.Object({}, { additionalProperties: true, description: d }));

const CdoToolSchema = Type.Object({
  action: stringEnum(ACTIONS),
  id: Type.Optional(
    Type.String({ description: "Request / monitor / incident / client id (per action)." }),
  ),
  title: Type.Optional(Type.String()),
  ask: Type.Optional(Type.String({ description: "The owner's request, verbatim." })),
  criteria: Type.Optional(
    Type.Array(Type.Unknown(), {
      description:
        "request.create: acceptance criteria — strings or {text, check} (check: http|screenshot|test|log|deploy|file|manual). request.evidence: criterion ids this evidence proves.",
    }),
  ),
  text: Type.Optional(Type.String({ description: "Criterion text / incident note." })),
  check: Type.Optional(Type.String()),
  status: Type.Optional(
    Type.String({
      description:
        "request.update: accepted|in_progress|verifying|blocked|monitoring|done|failed|cancelled. done/monitoring require passing evidence on every criterion.",
    }),
  ),
  note: Type.Optional(Type.String()),
  priority: Type.Optional(Type.String()),
  clientId: Type.Optional(Type.String()),
  kind: Type.Optional(
    Type.String({
      description: "Evidence kind: http|screenshot|test|log|deploy|file|run|monitor|note.",
    }),
  ),
  summary: Type.Optional(
    Type.String({ description: "Evidence: what was observed (status codes, counts, verdicts)." }),
  ),
  ref: Type.Optional(
    Type.String({
      description: "Evidence reference: URL, screenshot path, run id, deploy id, command.",
    }),
  ),
  ok: Type.Optional(Type.Boolean({ description: "Evidence passed (default true)." })),
  runId: Type.Optional(Type.String()),
  label: Type.Optional(Type.String()),
  question: Type.Optional(Type.String({ description: "request.block: the human-only question." })),
  askRef: Type.Optional(Type.String()),
  blockerId: Type.Optional(Type.String()),
  answer: Type.Optional(Type.String()),
  url: Type.Optional(Type.String({ description: "monitor.add: site URL." })),
  name: Type.Optional(Type.String()),
  requestId: Type.Optional(
    Type.String({ description: "monitor.add: request this monitor keeps healthy." }),
  ),
  monitor: Obj(
    "monitor.add / monitor.update fields: intervalSec, timeoutMs, maxLatencyMs, mustContain, keyPages [{path, mustContain?, expectStatus?}], sslWarnDays, maxErrorRatePct, failThreshold, netlifySiteId, remediation [{kind:'agent'}|{kind:'http_hook',url}|{kind:'netlify_rollback',siteId}|{kind:'fly_restart',app}|{kind:'systemd_restart',unit}], maxRemediations, alertChatId, enabled, test.",
  ),
  client: Obj(
    "client.upsert fields: name, kind (client|internal), sites [{url,label,hosting}], repos [{path,remote,deployBranch,label}], hosting [{provider,ref,note}], contacts [{name,role,email,phone,telegram}], crmClientId, notes.",
  ),
  settings: Obj(
    "settings.set fields: enabled, alertChatId, briefHour, briefEnabled, stallAfterMin, blockerRemindAfterMin, maxAutoResumes, agentId.",
  ),
  open: Type.Optional(Type.Boolean()),
  limit: Type.Optional(Type.Number()),
  force: Type.Optional(
    Type.Boolean({
      description: "request.update: close without full evidence (owner-approved only).",
    }),
  ),
  send: Type.Optional(Type.Boolean()),
});

export function createCdoTool(): AnyAgentTool {
  return {
    label: "CDO",
    name: "cdo",
    description:
      "Chief Development Officer workspace. Completion ledger: every accepted request gets explicit acceptance criteria, linked runs and evidence (mirrored to kanban); a request only closes as done when each criterion has passing evidence. Monitors keep sites up (uptime, TLS expiry, key pages, response time, error rate, Netlify deploy health) with safe auto-fix and Telegram alerts. Also: incidents, client registry (sites/repos/hosting/contacts), daily brief, watchdog.",
    parameters: CdoToolSchema,
    execute: async (_id, args) => {
      const p = (args ?? {}) as Record<string, unknown>;
      const action = readStringParam(p, "action", { required: true }) as (typeof ACTIONS)[number];
      const method = METHOD[action];
      if (!method) throw new Error(`unknown cdo action ${action}`);
      const { action: _a, monitor, client, settings, ...rest } = p;
      let payload: Record<string, unknown> = rest;
      if (action === "monitor.add" || action === "monitor.update") {
        payload = { ...rest, ...((monitor as Record<string, unknown>) ?? {}) };
      } else if (action === "client.upsert") {
        payload = {
          ...((client as Record<string, unknown>) ?? {}),
          ...(rest.id ? { id: rest.id } : {}),
          ...(rest.name ? { name: rest.name } : {}),
        };
      } else if (action === "settings.set") {
        payload = (settings as Record<string, unknown>) ?? {};
      } else if (action === "incident.note") {
        payload = { id: rest.id, text: rest.text ?? rest.note };
      }
      return jsonResult(await callGatewayTool(method, { timeoutMs: 90_000 }, payload));
    },
  };
}
