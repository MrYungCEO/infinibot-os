/**
 * cdo.* — the Chief Development Officer's completion ledger, monitors,
 * client registry, daily brief and watchdog (src/cdo/*).
 */

import { buildBrief, sendDailyBrief } from "../../cdo/brief.js";
import { wakeCdoAgent } from "../../cdo/bridges.js";
import { acceptRequest, CdoRuleError, recordEvidence, setRequestStatus } from "../../cdo/ledger.js";
import { checkMonitorNow } from "../../cdo/monitor-engine.js";
import {
  addBlocker,
  addCriterion,
  addMonitor,
  deleteClient,
  deleteMonitor,
  getMonitor,
  getRequest,
  getSettings,
  isRequestStatus,
  linkRun,
  listClients,
  listMonitors,
  listRequests,
  loadCdoState,
  mutateCdoState,
  resolveBlocker,
  updateMonitor,
  updateRequest,
  updateSettings,
  upsertClient,
  type MonitorInput,
} from "../../cdo/store.js";
import type { CdoEvidenceKind } from "../../cdo/types.js";
import { cdoServiceStatus } from "../../cdo/service.js";
import { runWatchdogPass } from "../../cdo/watchdog.js";
import { ErrorCodes, errorShape } from "../protocol/index.js";
import type { GatewayRequestHandlers, RespondFn } from "./types.js";

export { CDO_READ_METHODS, CDO_WRITE_METHODS } from "./cdo-methods.js";

type P = Record<string, unknown>;

const str = (p: P, k: string): string | undefined =>
  typeof p[k] === "string" && (p[k] as string).trim() ? (p[k] as string).trim() : undefined;

function bad(respond: RespondFn, message: string) {
  respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, message));
}

async function guard(respond: RespondFn, fn: () => Promise<unknown> | unknown) {
  try {
    respond(true, await fn());
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (err instanceof CdoRuleError || /^unknown |required|already exists|Invalid URL/.test(msg)) {
      bad(respond, msg);
    } else {
      respond(false, undefined, errorShape(ErrorCodes.UNAVAILABLE, msg));
    }
  }
}

function monitorView(m: ReturnType<typeof listMonitors>[number], historyLimit = 48) {
  return { ...m, history: m.history.slice(-historyLimit) };
}

const EVIDENCE_KINDS = new Set<CdoEvidenceKind>([
  "http",
  "screenshot",
  "test",
  "log",
  "deploy",
  "file",
  "run",
  "monitor",
  "note",
]);

export const cdoHandlers: GatewayRequestHandlers = {
  "cdo.status": ({ respond }) =>
    guard(respond, () => {
      const s = loadCdoState();
      const open = s.requests.filter((r) =>
        ["accepted", "in_progress", "verifying", "blocked"].includes(r.status),
      );
      return {
        service: { ...cdoServiceStatus },
        settings: s.settings,
        requests: {
          total: s.requests.length,
          open: open.length,
          blocked: s.requests.filter((r) => r.status === "blocked").length,
          done: s.requests.filter((r) => r.status === "done" || r.status === "monitoring").length,
        },
        monitors: {
          total: s.monitors.length,
          up: s.monitors.filter((m) => m.state === "up").length,
          degraded: s.monitors.filter((m) => m.state === "degraded").length,
          down: s.monitors.filter((m) => m.state === "down").length,
        },
        openIncidents: s.incidents.filter((i) => !i.resolvedAt).length,
        clients: s.clients.length,
        lastBrief: s.briefs.at(-1) ?? null,
      };
    }),

  "cdo.requests.list": ({ params, respond }) =>
    guard(respond, () => {
      const p = (params ?? {}) as P;
      const rows = listRequests({
        ...(str(p, "status") ? { status: str(p, "status") } : {}),
        ...(p.open === true ? { open: true } : {}),
      });
      const limit = typeof p.limit === "number" ? Math.max(1, Math.min(500, p.limit)) : 100;
      return { requests: rows.slice(0, limit), total: rows.length };
    }),

  "cdo.requests.get": ({ params, respond }) =>
    guard(respond, () => {
      const id = str((params ?? {}) as P, "id");
      if (!id) throw new CdoRuleError("id is required");
      const r = getRequest(id);
      if (!r) throw new CdoRuleError(`unknown request ${id}`);
      return { request: r };
    }),

  "cdo.requests.create": ({ params, respond }) =>
    guard(respond, async () => {
      const p = (params ?? {}) as P;
      const title = str(p, "title");
      if (!title) throw new CdoRuleError("title is required");
      const criteria = Array.isArray(p.criteria)
        ? (p.criteria as unknown[]).filter(
            (c): c is string | { text: string; check?: string } =>
              typeof c === "string" ||
              (!!c && typeof c === "object" && typeof (c as { text?: unknown }).text === "string"),
          )
        : [];
      return {
        request: await acceptRequest({
          title,
          ask: str(p, "ask"),
          clientId: str(p, "clientId"),
          priority: str(p, "priority"),
          criteria,
        }),
      };
    }),

  "cdo.requests.update": ({ params, respond }) =>
    guard(respond, async () => {
      const p = (params ?? {}) as P;
      const id = str(p, "id");
      if (!id) throw new CdoRuleError("id is required");
      if (!getRequest(id)) throw new CdoRuleError(`unknown request ${id}`);
      const title = str(p, "title");
      const priority = str(p, "priority");
      const clientId = typeof p.clientId === "string" ? p.clientId.trim() : undefined;
      if (title || priority || clientId !== undefined) {
        updateRequest(id, (r) => {
          if (title) r.title = title;
          if (priority && ["low", "medium", "high", "critical"].includes(priority))
            r.priority = priority as typeof r.priority;
          if (clientId !== undefined) r.clientId = clientId || undefined;
        });
      }
      const status = str(p, "status");
      if (status) {
        if (!isRequestStatus(status)) throw new CdoRuleError(`unknown status ${status}`);
        return {
          request: await setRequestStatus(id, status, {
            note: str(p, "note"),
            force: p.force === true,
          }),
        };
      }
      if (str(p, "note")) {
        return {
          request: updateRequest(id, () => {}, { progress: true, logText: str(p, "note") }),
        };
      }
      return { request: getRequest(id) };
    }),

  "cdo.requests.addCriterion": ({ params, respond }) =>
    guard(respond, () => {
      const p = (params ?? {}) as P;
      const id = str(p, "id");
      const text = str(p, "text");
      if (!id || !text) throw new CdoRuleError("id and text are required");
      return { request: addCriterion(id, text, str(p, "check")) };
    }),

  "cdo.requests.evidence": ({ params, respond }) =>
    guard(respond, async () => {
      const p = (params ?? {}) as P;
      const id = str(p, "id");
      const summary = str(p, "summary");
      if (!id || !summary) throw new CdoRuleError("id and summary are required");
      const kind = (str(p, "kind") ?? "note") as CdoEvidenceKind;
      if (!EVIDENCE_KINDS.has(kind)) throw new CdoRuleError(`unknown evidence kind ${kind}`);
      const criteria = Array.isArray(p.criteria)
        ? (p.criteria as unknown[]).filter((x): x is string => typeof x === "string")
        : str(p, "criterionId")
          ? [str(p, "criterionId")!]
          : [];
      return await recordEvidence(id, {
        kind,
        summary,
        ref: str(p, "ref"),
        criteria,
        ok: p.ok !== false,
      });
    }),

  "cdo.requests.linkRun": ({ params, respond }) =>
    guard(respond, () => {
      const p = (params ?? {}) as P;
      const id = str(p, "id");
      const runId = str(p, "runId");
      if (!id || !runId) throw new CdoRuleError("id and runId are required");
      return { request: linkRun(id, runId, str(p, "label")) };
    }),

  "cdo.requests.block": ({ params, respond }) =>
    guard(respond, () => {
      const p = (params ?? {}) as P;
      const id = str(p, "id");
      const question = str(p, "question");
      if (!id || !question) throw new CdoRuleError("id and question are required");
      return { request: addBlocker(id, question, str(p, "askRef")) };
    }),

  "cdo.requests.unblock": ({ params, respond }) =>
    guard(respond, () => {
      const p = (params ?? {}) as P;
      const id = str(p, "id");
      if (!id) throw new CdoRuleError("id is required");
      return { request: resolveBlocker(id, str(p, "blockerId"), str(p, "answer")) };
    }),

  "cdo.monitors.list": ({ params, respond }) =>
    guard(respond, () => {
      const p = (params ?? {}) as P;
      const historyLimit = typeof p.historyLimit === "number" ? p.historyLimit : 48;
      return { monitors: listMonitors().map((m) => monitorView(m, historyLimit)) };
    }),

  "cdo.monitors.get": ({ params, respond }) =>
    guard(respond, () => {
      const id = str((params ?? {}) as P, "id");
      if (!id) throw new CdoRuleError("id is required");
      const m = getMonitor(id);
      if (!m) throw new CdoRuleError(`unknown monitor ${id}`);
      const incidents = loadCdoState()
        .incidents.filter((i) => i.monitorId === id)
        .slice(-20);
      return { monitor: monitorView(m, 300), incidents };
    }),

  "cdo.monitors.add": ({ params, respond }) =>
    guard(respond, async () => {
      const p = (params ?? {}) as P & MonitorInput;
      const url = str(p, "url");
      if (!url) throw new CdoRuleError("url is required");
      const m = addMonitor({ ...p, url });
      if (m.requestId) {
        updateRequest(m.requestId, () => {}, { logText: `monitor ${m.id} watches ${m.url}` });
      }
      // First check right away so the caller gets a real baseline.
      const settings = getSettings();
      const first =
        p.checkNow === false
          ? null
          : await checkMonitorNow(m.id, {
              wakeAgent: (msg) => wakeCdoAgent(settings.agentId, msg),
            });
      return {
        monitor: monitorView(first?.monitor ?? m),
        ...(first ? { firstCheck: first.result } : {}),
      };
    }),

  "cdo.monitors.update": ({ params, respond }) =>
    guard(respond, () => {
      const p = (params ?? {}) as P & MonitorInput;
      const id = str(p, "id");
      if (!id) throw new CdoRuleError("id is required");
      return { monitor: monitorView(updateMonitor(id, p)) };
    }),

  "cdo.monitors.delete": ({ params, respond }) =>
    guard(respond, () => {
      const id = str((params ?? {}) as P, "id");
      if (!id) throw new CdoRuleError("id is required");
      return { deleted: deleteMonitor(id) };
    }),

  "cdo.monitors.check": ({ params, respond }) =>
    guard(respond, async () => {
      const id = str((params ?? {}) as P, "id");
      if (!id) throw new CdoRuleError("id is required");
      const settings = getSettings();
      const out = await checkMonitorNow(id, {
        wakeAgent: (msg) => wakeCdoAgent(settings.agentId, msg),
      });
      return {
        monitor: monitorView(out.monitor),
        result: out.result,
        incident: out.incident ?? null,
        events: out.events,
      };
    }),

  "cdo.incidents.list": ({ params, respond }) =>
    guard(respond, () => {
      const p = (params ?? {}) as P;
      let rows = [...loadCdoState().incidents].reverse();
      if (p.open === true) rows = rows.filter((i) => !i.resolvedAt);
      if (str(p, "monitorId")) rows = rows.filter((i) => i.monitorId === str(p, "monitorId"));
      return { incidents: rows.slice(0, typeof p.limit === "number" ? p.limit : 50) };
    }),

  "cdo.incidents.note": ({ params, respond }) =>
    guard(respond, () => {
      const p = (params ?? {}) as P;
      const id = str(p, "id");
      const text = str(p, "text");
      if (!id || !text) throw new CdoRuleError("id and text are required");
      return {
        incident: mutateCdoState((s) => {
          const inc = s.incidents.find((i) => i.id === id);
          if (!inc) throw new CdoRuleError(`unknown incident ${id}`);
          inc.events.push({ at: Date.now(), text });
          return inc;
        }),
      };
    }),

  "cdo.clients.list": ({ respond }) => guard(respond, () => ({ clients: listClients() })),

  "cdo.clients.upsert": ({ params, respond }) =>
    guard(respond, () => ({
      client: upsertClient((params ?? {}) as Parameters<typeof upsertClient>[0]),
    })),

  "cdo.clients.delete": ({ params, respond }) =>
    guard(respond, () => {
      const id = str((params ?? {}) as P, "id");
      if (!id) throw new CdoRuleError("id is required");
      return { deleted: deleteClient(id) };
    }),

  "cdo.brief.get": ({ respond }) =>
    guard(respond, () => ({ preview: buildBrief(), last: loadCdoState().briefs.at(-1) ?? null })),

  "cdo.brief.send": ({ params, respond }) =>
    guard(respond, async () => ({
      brief: await sendDailyBrief({ send: (params as P | undefined)?.send !== false }),
    })),

  "cdo.watchdog.run": ({ respond }) =>
    guard(respond, async () => ({ actions: await runWatchdogPass() })),

  "cdo.settings.get": ({ respond }) => guard(respond, () => ({ settings: getSettings() })),

  "cdo.settings.set": ({ params, respond }) =>
    guard(respond, () => ({
      settings: updateSettings((params ?? {}) as Parameters<typeof updateSettings>[0]),
    })),
};
