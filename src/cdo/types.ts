/**
 * Chief Development Officer (CDO) — data model.
 *
 * The CDO is a roster agent (`cdo`) that takes development requests, does
 * them (itself or via coder sub-agents), proves them done with evidence and
 * keeps "keep X up" requests healthy with monitors. This module is the
 * backbone it works through:
 *
 *   - requests  — the completion ledger. Every accepted request has explicit
 *                 acceptance criteria, linked runs, evidence and a status; a
 *                 kanban task mirrors it. Nothing silently dies: the watchdog
 *                 re-checks open requests and resumes or escalates them.
 *   - monitors  — uptime / SSL expiry / key pages / response time / error
 *                 rate / deploy health for a URL, with safe auto-remediation
 *                 and Telegram alerts that carry the evidence.
 *   - clients   — the client registry the CDO maintains (sites, repos,
 *                 hosting, contacts).
 *   - incidents — one row per monitor outage (opened → remediated → resolved).
 *   - briefs    — the daily brief (done + verified, monitored, open risks).
 */

export type CdoRequestStatus =
  | "accepted"
  | "in_progress"
  | "verifying"
  | "blocked"
  | "monitoring"
  | "done"
  | "failed"
  | "cancelled";

export const OPEN_REQUEST_STATUSES: ReadonlySet<CdoRequestStatus> = new Set([
  "accepted",
  "in_progress",
  "verifying",
  "blocked",
]);

export type CdoCriterion = {
  id: string;
  text: string;
  /** How it is proven: http | screenshot | test | log | deploy | file | manual. */
  check?: string;
  met: boolean;
  evidenceIds: string[];
};

export type CdoEvidenceKind =
  | "http"
  | "screenshot"
  | "test"
  | "log"
  | "deploy"
  | "file"
  | "run"
  | "monitor"
  | "note";

export type CdoEvidence = {
  id: string;
  kind: CdoEvidenceKind;
  summary: string;
  /** URL, file path, run id, deploy id, command… */
  ref?: string;
  /** Criterion ids this evidence proves. */
  criteria?: string[];
  ok: boolean;
  at: number;
};

export type CdoBlocker = {
  id: string;
  question: string;
  /** ask_user / request_secret / approval id when the CDO asked through one. */
  askRef?: string;
  askedAt: number;
  /** Last time the watchdog reminded the owner. */
  remindedAt?: number;
  reminders: number;
  answeredAt?: number;
  answer?: string;
};

export type CdoRunLink = {
  runId: string;
  label?: string;
  linkedAt: number;
  /** Last state the watchdog saw (verification record state or run outcome). */
  lastState?: string;
  lastCheckedAt?: number;
  /** Set once the watchdog acted on this run's terminal state. */
  handledState?: string;
};

export type CdoLogEntry = { at: number; text: string };

export type CdoRequest = {
  id: string;
  title: string;
  /** The owner's words, verbatim. */
  ask: string;
  clientId?: string;
  status: CdoRequestStatus;
  priority: "low" | "medium" | "high" | "critical";
  criteria: CdoCriterion[];
  evidence: CdoEvidence[];
  runs: CdoRunLink[];
  blockers: CdoBlocker[];
  /** Monitor ids this request keeps healthy ("keep X up"). */
  monitorIds: string[];
  kanbanTaskId?: string;
  /** Kanban mirror attempts (it runs in the background, retried by the watchdog). */
  kanbanMirrorAttempts?: number;
  kanbanMirrorAt?: number;
  /** Watchdog resumes so far (bounded by settings.maxAutoResumes). */
  autoResumes: number;
  escalatedAt?: number;
  createdAt: number;
  updatedAt: number;
  /** Last real progress (evidence, run, status change) — drives stall detection. */
  lastProgressAt: number;
  closedAt?: number;
  log: CdoLogEntry[];
};

// ── Monitors ────────────────────────────────────────────────────────────────

export type CdoKeyPage = {
  path: string;
  /** Text the page must contain (case-insensitive). */
  mustContain?: string;
  /** Expected status (default: any 2xx/3xx). */
  expectStatus?: number;
};

export type CdoRemediation =
  /** POST (or GET) a hook URL — Netlify build hook, cache purge endpoint… */
  | { kind: "http_hook"; url: string; method?: "POST" | "GET"; label?: string }
  /** Restore the last deploy that was published while this monitor was healthy. */
  | { kind: "netlify_rollback"; siteId: string }
  /** Restart every machine of a Fly app (flyctl must be logged in). */
  | { kind: "fly_restart"; app: string }
  /** `systemctl --user restart <unit>` on this machine. */
  | { kind: "systemd_restart"; unit: string }
  /** Wake the CDO agent with the incident evidence to investigate and fix. */
  | { kind: "agent" };

export type CdoMonitor = {
  id: string;
  name: string;
  url: string;
  clientId?: string;
  requestId?: string;
  enabled: boolean;
  intervalSec: number;
  timeoutMs: number;
  /** Response time above this counts as degraded. */
  maxLatencyMs: number;
  /** Text the main URL must contain (case-insensitive). */
  mustContain?: string;
  keyPages: CdoKeyPage[];
  /** Warn when the TLS certificate expires within this many days. */
  sslWarnDays: number;
  /** Error rate (failed checks / checks in the last hour) above this → degraded. */
  maxErrorRatePct: number;
  /** Consecutive failed checks before an incident opens (flap guard). */
  failThreshold: number;
  /** Deploy health source (Netlify site id) — reads the published deploy. */
  netlifySiteId?: string;
  remediation: CdoRemediation[];
  /** Max remediation runs per incident. */
  maxRemediations: number;
  /** Telegram chat for alerts (default: settings.alertChatId). */
  alertChatId?: string;
  /** A test monitor (simulated failures): alerts are labelled TEST. */
  test?: boolean;
  createdAt: number;
  updatedAt: number;
  // ── Live state ──
  state: "unknown" | "up" | "degraded" | "down";
  consecutiveFailures: number;
  lastCheckAt?: number;
  /** Earlier re-check requested (after a remediation). */
  nextCheckAt?: number;
  lastOkAt?: number;
  lastResult?: CdoCheckResult;
  history: CdoCheckSummary[];
  openIncidentId?: string;
  sslExpiresAt?: number;
  sslAlertedForDays?: number;
  lastGoodDeployId?: string;
  currentDeployId?: string;
};

export type CdoProbe = {
  url: string;
  ok: boolean;
  status?: number;
  latencyMs?: number;
  error?: string;
  /** Problems found on an otherwise reachable page. */
  problems?: string[];
};

export type CdoCheckResult = {
  at: number;
  ok: boolean;
  state: "up" | "degraded" | "down";
  main: CdoProbe;
  pages: CdoProbe[];
  ssl?: { validTo?: number; daysLeft?: number; issuer?: string; error?: string };
  deploy?: { id?: string; state?: string; publishedAt?: string; error?: string };
  errorRatePct: number;
  reasons: string[];
};

export type CdoCheckSummary = {
  at: number;
  ok: boolean;
  state: "up" | "degraded" | "down";
  status?: number;
  latencyMs?: number;
};

export type CdoIncidentEvent = { at: number; text: string };

export type CdoIncident = {
  id: string;
  monitorId: string;
  monitorName: string;
  url: string;
  test?: boolean;
  openedAt: number;
  resolvedAt?: number;
  severity: "degraded" | "down";
  reasons: string[];
  remediations: Array<{ at: number; kind: string; ok: boolean; detail: string }>;
  alerts: Array<{ at: number; ok: boolean; chatId?: string; error?: string; text: string }>;
  events: CdoIncidentEvent[];
  escalated?: boolean;
};

// ── Client registry ─────────────────────────────────────────────────────────

export type CdoClient = {
  id: string;
  name: string;
  /** "internal" = the owner's own product/property. */
  kind: "client" | "internal";
  sites: Array<{ url: string; label?: string; hosting?: string }>;
  repos: Array<{ path?: string; remote?: string; deployBranch?: string; label?: string }>;
  hosting: Array<{ provider: string; ref: string; note?: string }>;
  contacts: Array<{
    name: string;
    role?: string;
    email?: string;
    phone?: string;
    telegram?: string;
  }>;
  /** CRM client id (Business HQ › Clients) when linked. */
  crmClientId?: string;
  notes?: string;
  createdAt: number;
  updatedAt: number;
};

// ── Brief + settings ────────────────────────────────────────────────────────

export type CdoBrief = {
  id: string;
  at: number;
  markdown: string;
  sent: boolean;
  sendError?: string;
};

export type CdoSettings = {
  /** Master switch for the background service (monitors, watchdog, brief). */
  enabled: boolean;
  /** Telegram chat for alerts + the daily brief (default: channels.telegram.defaultChatId). */
  alertChatId?: string;
  /** Local hour (0-23) the daily brief is sent. */
  briefHour: number;
  briefEnabled: boolean;
  /** Watchdog: request with no progress for this long counts as stalled. */
  stallAfterMin: number;
  /** Watchdog: remind about an unanswered blocker after this long. */
  blockerRemindAfterMin: number;
  /** Watchdog: automatic resumes per request before escalating to the owner. */
  maxAutoResumes: number;
  /** Agent the watchdog wakes to resume work. */
  agentId: string;
  lastBriefDay?: string;
  lastWatchdogAt?: number;
  /** Kanban project that holds CDO requests (resolved once, then reused). */
  kanbanProjectId?: string;
};

export const DEFAULT_SETTINGS: CdoSettings = {
  enabled: true,
  briefHour: 8,
  briefEnabled: true,
  stallAfterMin: 90,
  blockerRemindAfterMin: 240,
  maxAutoResumes: 3,
  agentId: "cdo",
};

export type CdoState = {
  version: 1;
  requests: CdoRequest[];
  monitors: CdoMonitor[];
  clients: CdoClient[];
  incidents: CdoIncident[];
  briefs: CdoBrief[];
  settings: CdoSettings;
};
