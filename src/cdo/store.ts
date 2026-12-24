/**
 * CDO store — one JSON file per state dir (`<stateDir>/cdo/state.json`),
 * cached in memory, written atomically (temp file + rename) after every
 * mutation. A corrupt file is moved aside and the store starts empty rather
 * than crashing the gateway.
 */

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { resolveStateDir } from "../config/paths.js";
import {
  DEFAULT_SETTINGS,
  OPEN_REQUEST_STATUSES,
  type CdoClient,
  type CdoCriterion,
  type CdoEvidence,
  type CdoIncident,
  type CdoMonitor,
  type CdoRemediation,
  type CdoRequest,
  type CdoRequestStatus,
  type CdoSettings,
  type CdoState,
} from "./types.js";

const HISTORY_CAP = 600; // ~50 h at 5-minute checks
const INCIDENT_CAP = 300;
const BRIEF_CAP = 60;
const LOG_CAP = 200;
const EVIDENCE_CAP = 200;

let dirOverride: string | null = null;
let cache: { file: string; state: CdoState } | null = null;

/** Tests: point the store at a temp dir (null resets). */
export function setCdoStoreDirForTests(dir: string | null): void {
  dirOverride = dir;
  cache = null;
}

export function cdoDir(): string {
  return dirOverride ?? path.join(resolveStateDir(), "cdo");
}

function stateFile(): string {
  return path.join(cdoDir(), "state.json");
}

function emptyState(): CdoState {
  return {
    version: 1,
    requests: [],
    monitors: [],
    clients: [],
    incidents: [],
    briefs: [],
    settings: { ...DEFAULT_SETTINGS },
  };
}

function normalize(raw: unknown): CdoState {
  const s = emptyState();
  if (!raw || typeof raw !== "object") return s;
  const r = raw as Partial<CdoState>;
  if (Array.isArray(r.requests)) s.requests = r.requests;
  if (Array.isArray(r.monitors)) s.monitors = r.monitors;
  if (Array.isArray(r.clients)) s.clients = r.clients;
  if (Array.isArray(r.incidents)) s.incidents = r.incidents;
  if (Array.isArray(r.briefs)) s.briefs = r.briefs;
  if (r.settings && typeof r.settings === "object") {
    s.settings = { ...DEFAULT_SETTINGS, ...r.settings };
  }
  return s;
}

export function loadCdoState(): CdoState {
  const file = stateFile();
  if (cache && cache.file === file) return cache.state;
  let state = emptyState();
  try {
    if (fs.existsSync(file)) state = normalize(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch {
    try {
      fs.renameSync(file, `${file}.corrupt-${Date.now()}`);
    } catch {
      /* best effort */
    }
    state = emptyState();
  }
  cache = { file, state };
  return state;
}

function persist(state: CdoState): void {
  const file = stateFile();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, file);
  cache = { file, state };
}

/** Run a mutation against the state and save it. Returns the mutator's value. */
export function mutateCdoState<T>(fn: (state: CdoState) => T): T {
  const state = loadCdoState();
  const out = fn(state);
  if (state.incidents.length > INCIDENT_CAP) state.incidents = state.incidents.slice(-INCIDENT_CAP);
  if (state.briefs.length > BRIEF_CAP) state.briefs = state.briefs.slice(-BRIEF_CAP);
  for (const m of state.monitors) {
    if (m.history.length > HISTORY_CAP) m.history = m.history.slice(-HISTORY_CAP);
  }
  for (const r of state.requests) {
    if (r.log.length > LOG_CAP) r.log = r.log.slice(-LOG_CAP);
    if (r.evidence.length > EVIDENCE_CAP) r.evidence = r.evidence.slice(-EVIDENCE_CAP);
  }
  persist(state);
  return out;
}

export function newId(prefix: string): string {
  return `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 10)}`;
}

// ── Requests ────────────────────────────────────────────────────────────────

const PRIORITIES = new Set(["low", "medium", "high", "critical"]);

export function createRequest(init: {
  title: string;
  ask?: string;
  clientId?: string;
  priority?: string;
  criteria?: Array<string | { text: string; check?: string }>;
  now?: number;
}): CdoRequest {
  const now = init.now ?? Date.now();
  const title = init.title.trim();
  if (!title) throw new Error("title is required");
  const criteria: CdoCriterion[] = (init.criteria ?? [])
    .map((c) => (typeof c === "string" ? { text: c } : c))
    .filter((c) => c && typeof c.text === "string" && c.text.trim())
    .map((c) => ({
      id: newId("ac"),
      text: c.text.trim(),
      ...(c.check ? { check: c.check } : {}),
      met: false,
      evidenceIds: [],
    }));
  const req: CdoRequest = {
    id: newId("req"),
    title,
    ask: (init.ask ?? title).trim(),
    ...(init.clientId ? { clientId: init.clientId } : {}),
    status: "accepted",
    priority: (PRIORITIES.has(init.priority ?? "")
      ? init.priority
      : "medium") as CdoRequest["priority"],
    criteria,
    evidence: [],
    runs: [],
    blockers: [],
    monitorIds: [],
    autoResumes: 0,
    createdAt: now,
    updatedAt: now,
    lastProgressAt: now,
    log: [{ at: now, text: `accepted with ${criteria.length} acceptance criteria` }],
  };
  mutateCdoState((s) => s.requests.push(req));
  return req;
}

export function getRequest(id: string): CdoRequest | undefined {
  return loadCdoState().requests.find((r) => r.id === id);
}

export function listRequests(filter?: { status?: string; open?: boolean }): CdoRequest[] {
  let rows = [...loadCdoState().requests];
  if (filter?.open) rows = rows.filter((r) => OPEN_REQUEST_STATUSES.has(r.status));
  if (filter?.status) rows = rows.filter((r) => r.status === filter.status);
  return rows.sort((a, b) => b.updatedAt - a.updatedAt);
}

function requireRequest(s: CdoState, id: string): CdoRequest {
  const r = s.requests.find((x) => x.id === id);
  if (!r) throw new Error(`unknown request ${id}`);
  return r;
}

export function updateRequest(
  id: string,
  fn: (r: CdoRequest) => void,
  opts: { progress?: boolean; logText?: string; now?: number } = {},
): CdoRequest {
  return mutateCdoState((s) => {
    const r = requireRequest(s, id);
    const now = opts.now ?? Date.now();
    fn(r);
    r.updatedAt = now;
    if (opts.progress) r.lastProgressAt = now;
    if (opts.logText) r.log.push({ at: now, text: opts.logText });
    return r;
  });
}

const STATUSES = new Set<CdoRequestStatus>([
  "accepted",
  "in_progress",
  "verifying",
  "blocked",
  "monitoring",
  "done",
  "failed",
  "cancelled",
]);

export function isRequestStatus(v: unknown): v is CdoRequestStatus {
  return typeof v === "string" && STATUSES.has(v as CdoRequestStatus);
}

export function addCriterion(id: string, text: string, check?: string): CdoRequest {
  return updateRequest(
    id,
    (r) => {
      r.criteria.push({
        id: newId("ac"),
        text: text.trim(),
        ...(check ? { check } : {}),
        met: false,
        evidenceIds: [],
      });
    },
    { logText: `criterion added: ${text.trim()}` },
  );
}

export function addEvidence(
  id: string,
  ev: Omit<CdoEvidence, "id" | "at"> & { at?: number },
): { request: CdoRequest; evidence: CdoEvidence } {
  let created!: CdoEvidence;
  const request = updateRequest(
    id,
    (r) => {
      created = {
        id: newId("ev"),
        kind: ev.kind,
        summary: ev.summary.trim(),
        ...(ev.ref ? { ref: ev.ref } : {}),
        ...(ev.criteria?.length ? { criteria: ev.criteria } : {}),
        ok: ev.ok,
        at: ev.at ?? Date.now(),
      };
      r.evidence.push(created);
      if (created.ok && created.criteria) {
        for (const cid of created.criteria) {
          const c = r.criteria.find((x) => x.id === cid);
          if (!c) continue;
          c.evidenceIds.push(created.id);
          c.met = true;
        }
      }
    },
    { progress: true, logText: `evidence (${ev.kind}, ${ev.ok ? "ok" : "FAIL"}): ${ev.summary}` },
  );
  return { request, evidence: created };
}

/** Criteria still unmet — a request can only close as done when this is empty. */
export function unmetCriteria(r: CdoRequest): CdoCriterion[] {
  return r.criteria.filter((c) => !c.met || c.evidenceIds.length === 0);
}

export function linkRun(id: string, runId: string, label?: string): CdoRequest {
  return updateRequest(
    id,
    (r) => {
      if (r.runs.some((x) => x.runId === runId)) return;
      r.runs.push({ runId, ...(label ? { label } : {}), linkedAt: Date.now() });
      if (r.status === "accepted") r.status = "in_progress";
    },
    { progress: true, logText: `run linked: ${runId}${label ? ` (${label})` : ""}` },
  );
}

export function addBlocker(id: string, question: string, askRef?: string): CdoRequest {
  return updateRequest(
    id,
    (r) => {
      r.blockers.push({
        id: newId("bl"),
        question: question.trim(),
        ...(askRef ? { askRef } : {}),
        askedAt: Date.now(),
        reminders: 0,
      });
      r.status = "blocked";
    },
    { progress: true, logText: `blocked: ${question.trim()}` },
  );
}

export function resolveBlocker(id: string, blockerId: string | undefined, answer?: string) {
  return updateRequest(
    id,
    (r) => {
      const open = r.blockers.filter((b) => !b.answeredAt);
      const targets = blockerId ? open.filter((b) => b.id === blockerId) : open;
      for (const b of targets) {
        b.answeredAt = Date.now();
        if (answer) b.answer = answer;
      }
      if (r.status === "blocked" && !r.blockers.some((b) => !b.answeredAt)) {
        r.status = "in_progress";
      }
    },
    { progress: true, logText: "blocker answered — continuing" },
  );
}

// ── Monitors ────────────────────────────────────────────────────────────────

export type MonitorInput = Partial<
  Pick<
    CdoMonitor,
    | "name"
    | "url"
    | "clientId"
    | "requestId"
    | "enabled"
    | "intervalSec"
    | "timeoutMs"
    | "maxLatencyMs"
    | "mustContain"
    | "keyPages"
    | "sslWarnDays"
    | "maxErrorRatePct"
    | "failThreshold"
    | "netlifySiteId"
    | "remediation"
    | "maxRemediations"
    | "alertChatId"
    | "test"
  >
>;

const REMEDIATION_KINDS = new Set([
  "http_hook",
  "netlify_rollback",
  "fly_restart",
  "systemd_restart",
  "agent",
]);

export function sanitizeRemediation(raw: unknown): CdoRemediation[] {
  if (!Array.isArray(raw)) return [];
  const out: CdoRemediation[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const kind = typeof r.kind === "string" ? r.kind : "";
    if (!REMEDIATION_KINDS.has(kind)) continue;
    const str = (k: string) => (typeof r[k] === "string" ? (r[k] as string).trim() : "");
    if (kind === "http_hook" && /^https?:\/\//.test(str("url"))) {
      out.push({
        kind,
        url: str("url"),
        method: r.method === "GET" ? "GET" : "POST",
        ...(str("label") ? { label: str("label") } : {}),
      });
    } else if (kind === "netlify_rollback" && str("siteId")) {
      out.push({ kind, siteId: str("siteId") });
    } else if (kind === "fly_restart" && /^[a-z0-9-]+$/.test(str("app"))) {
      out.push({ kind, app: str("app") });
    } else if (kind === "systemd_restart" && /^[A-Za-z0-9@._-]+$/.test(str("unit"))) {
      out.push({ kind, unit: str("unit") });
    } else if (kind === "agent") {
      out.push({ kind });
    }
  }
  return out;
}

function clampInt(v: unknown, min: number, max: number, dflt: number): number {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  if (!Number.isFinite(n)) return dflt;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function normalizeUrl(raw: string): string {
  const t = raw.trim();
  const withScheme = /^https?:\/\//i.test(t) ? t : `https://${t}`;
  const u = new URL(withScheme);
  return u.toString();
}

function applyMonitorInput(m: CdoMonitor, input: MonitorInput): void {
  if (input.name !== undefined) m.name = String(input.name).trim() || m.name;
  if (input.url !== undefined) m.url = normalizeUrl(String(input.url));
  if (input.clientId !== undefined) m.clientId = input.clientId || undefined;
  if (input.requestId !== undefined) m.requestId = input.requestId || undefined;
  if (input.enabled !== undefined) m.enabled = input.enabled !== false;
  if (input.intervalSec !== undefined)
    m.intervalSec = clampInt(input.intervalSec, 30, 86_400, m.intervalSec);
  if (input.timeoutMs !== undefined)
    m.timeoutMs = clampInt(input.timeoutMs, 1000, 60_000, m.timeoutMs);
  if (input.maxLatencyMs !== undefined)
    m.maxLatencyMs = clampInt(input.maxLatencyMs, 100, 60_000, m.maxLatencyMs);
  if (input.mustContain !== undefined) m.mustContain = input.mustContain?.trim() || undefined;
  if (input.keyPages !== undefined && Array.isArray(input.keyPages)) {
    m.keyPages = input.keyPages
      .filter((p) => p && typeof p.path === "string" && p.path.trim())
      .slice(0, 20)
      .map((p) => ({
        path: p.path.trim(),
        ...(p.mustContain ? { mustContain: String(p.mustContain) } : {}),
        ...(typeof p.expectStatus === "number" ? { expectStatus: p.expectStatus } : {}),
      }));
  }
  if (input.sslWarnDays !== undefined)
    m.sslWarnDays = clampInt(input.sslWarnDays, 1, 365, m.sslWarnDays);
  if (input.maxErrorRatePct !== undefined)
    m.maxErrorRatePct = clampInt(input.maxErrorRatePct, 1, 100, m.maxErrorRatePct);
  if (input.failThreshold !== undefined)
    m.failThreshold = clampInt(input.failThreshold, 1, 10, m.failThreshold);
  if (input.netlifySiteId !== undefined) m.netlifySiteId = input.netlifySiteId?.trim() || undefined;
  if (input.remediation !== undefined) m.remediation = sanitizeRemediation(input.remediation);
  if (input.maxRemediations !== undefined)
    m.maxRemediations = clampInt(input.maxRemediations, 0, 10, m.maxRemediations);
  if (input.alertChatId !== undefined) m.alertChatId = input.alertChatId?.trim() || undefined;
  if (input.test !== undefined) m.test = input.test === true || undefined;
}

export function addMonitor(input: MonitorInput & { url: string }): CdoMonitor {
  const now = Date.now();
  const url = normalizeUrl(input.url);
  const m: CdoMonitor = {
    id: newId("mon"),
    name: input.name?.trim() || new URL(url).host,
    url,
    enabled: true,
    intervalSec: 300,
    timeoutMs: 15_000,
    maxLatencyMs: 3000,
    keyPages: [],
    sslWarnDays: 21,
    maxErrorRatePct: 20,
    failThreshold: 2,
    remediation: [{ kind: "agent" }],
    maxRemediations: 2,
    createdAt: now,
    updatedAt: now,
    state: "unknown",
    consecutiveFailures: 0,
    history: [],
  };
  applyMonitorInput(m, input);
  mutateCdoState((s) => {
    if (s.monitors.some((x) => x.url === m.url && x.enabled && !x.test && !m.test)) {
      throw new Error(`a monitor for ${m.url} already exists`);
    }
    s.monitors.push(m);
    if (m.requestId) {
      const r = s.requests.find((x) => x.id === m.requestId);
      if (r && !r.monitorIds.includes(m.id)) r.monitorIds.push(m.id);
    }
  });
  return m;
}

export function updateMonitor(id: string, input: MonitorInput): CdoMonitor {
  return mutateCdoState((s) => {
    const m = s.monitors.find((x) => x.id === id);
    if (!m) throw new Error(`unknown monitor ${id}`);
    applyMonitorInput(m, input);
    m.updatedAt = Date.now();
    return m;
  });
}

export function deleteMonitor(id: string): boolean {
  return mutateCdoState((s) => {
    const before = s.monitors.length;
    s.monitors = s.monitors.filter((m) => m.id !== id);
    for (const r of s.requests) r.monitorIds = r.monitorIds.filter((x) => x !== id);
    return s.monitors.length !== before;
  });
}

export function getMonitor(id: string): CdoMonitor | undefined {
  return loadCdoState().monitors.find((m) => m.id === id);
}

export function listMonitors(): CdoMonitor[] {
  return [...loadCdoState().monitors];
}

export function getIncident(id: string): CdoIncident | undefined {
  return loadCdoState().incidents.find((i) => i.id === id);
}

// ── Clients ─────────────────────────────────────────────────────────────────

export type ClientInput = Partial<Omit<CdoClient, "id" | "createdAt" | "updatedAt">> & {
  id?: string;
};

export function upsertClient(input: ClientInput): CdoClient {
  return mutateCdoState((s) => {
    const now = Date.now();
    const byId = input.id ? s.clients.find((c) => c.id === input.id) : undefined;
    const byName =
      !byId && input.name
        ? s.clients.find((c) => c.name.toLowerCase() === input.name!.trim().toLowerCase())
        : undefined;
    const existing = byId ?? byName;
    if (!existing && !input.name?.trim()) throw new Error("name is required");
    const c: CdoClient = existing ?? {
      id: newId("cl"),
      name: input.name!.trim(),
      kind: "client",
      sites: [],
      repos: [],
      hosting: [],
      contacts: [],
      createdAt: now,
      updatedAt: now,
    };
    if (input.name?.trim()) c.name = input.name.trim();
    if (input.kind === "internal" || input.kind === "client") c.kind = input.kind;
    if (Array.isArray(input.sites)) c.sites = input.sites.filter((x) => x && x.url);
    if (Array.isArray(input.repos)) c.repos = input.repos.filter(Boolean);
    if (Array.isArray(input.hosting)) c.hosting = input.hosting.filter((x) => x && x.provider);
    if (Array.isArray(input.contacts)) c.contacts = input.contacts.filter((x) => x && x.name);
    if (input.crmClientId !== undefined) c.crmClientId = input.crmClientId || undefined;
    if (input.notes !== undefined) c.notes = input.notes || undefined;
    c.updatedAt = now;
    if (!existing) s.clients.push(c);
    return c;
  });
}

export function deleteClient(id: string): boolean {
  return mutateCdoState((s) => {
    const before = s.clients.length;
    s.clients = s.clients.filter((c) => c.id !== id);
    return before !== s.clients.length;
  });
}

export function listClients(): CdoClient[] {
  return [...loadCdoState().clients].sort((a, b) => a.name.localeCompare(b.name));
}

// ── Settings ────────────────────────────────────────────────────────────────

export function getSettings(): CdoSettings {
  return { ...loadCdoState().settings };
}

export function updateSettings(patch: Partial<CdoSettings>): CdoSettings {
  return mutateCdoState((s) => {
    const next = { ...s.settings };
    if (typeof patch.enabled === "boolean") next.enabled = patch.enabled;
    if (patch.alertChatId !== undefined) next.alertChatId = patch.alertChatId?.trim() || undefined;
    if (patch.briefHour !== undefined) next.briefHour = clampInt(patch.briefHour, 0, 23, 8);
    if (typeof patch.briefEnabled === "boolean") next.briefEnabled = patch.briefEnabled;
    if (patch.stallAfterMin !== undefined)
      next.stallAfterMin = clampInt(patch.stallAfterMin, 10, 10_080, next.stallAfterMin);
    if (patch.blockerRemindAfterMin !== undefined)
      next.blockerRemindAfterMin = clampInt(
        patch.blockerRemindAfterMin,
        15,
        10_080,
        next.blockerRemindAfterMin,
      );
    if (patch.maxAutoResumes !== undefined)
      next.maxAutoResumes = clampInt(patch.maxAutoResumes, 0, 10, next.maxAutoResumes);
    if (typeof patch.agentId === "string" && patch.agentId.trim())
      next.agentId = patch.agentId.trim();
    if (typeof patch.lastBriefDay === "string") next.lastBriefDay = patch.lastBriefDay;
    if (typeof patch.lastWatchdogAt === "number") next.lastWatchdogAt = patch.lastWatchdogAt;
    if (typeof patch.kanbanProjectId === "string" && patch.kanbanProjectId.trim())
      next.kanbanProjectId = patch.kanbanProjectId.trim();
    s.settings = next;
    return next;
  });
}
