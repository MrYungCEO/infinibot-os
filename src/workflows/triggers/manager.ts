/**
 * WorkflowTriggerManager — owns every trigger of every user workflow.
 *
 *   fire(trigger, payload)
 *     → enabled? → filter (conditions + safe expression) → dedupe key
 *     → debounce (wait for quiet, keep last payload) → throttle (max 1 / N s)
 *     → startRun(workflowId, trigger context)  (src/workflows/runner.ts)
 *
 * Plus the per-type drivers:
 *   - schedule:  cron / interval timers (cron math from src/cron/schedule.ts)
 *   - poll:      periodic SSRF-guarded HTTP call + persisted new-item dedupe
 *   - app_event: in-process bus (./app-events.ts)
 *   - webhook:   resolved by the HTTP handler (src/gateway/workflow-trigger-http.ts)
 *   - manual:    `runNow` with an optional test payload
 *
 * Security: a trigger can only start the workflow it belongs to. The payload
 * is data — it can never select the agent, model, tools, execution mode, cwd
 * or body; those come from the workflow definition alone.
 */

import { randomBytes } from "node:crypto";

import { computeNextRunAtMs } from "../../cron/schedule.js";
import { NonceCache } from "../../flows/hook-auth.js";
import { WorkflowStore } from "../store.js";
import type { Workflow, WorkflowRun } from "../types.js";
import { onWorkflowAppEvent, APP_EVENT_TYPE_SET } from "./app-events.js";
import { evaluateFilter, validateExpression } from "./conditions.js";
import {
  executePollRequest,
  itemKey,
  POLL_DEFAULT_INTERVAL_SECONDS,
  POLL_MIN_INTERVAL_SECONDS,
  type FetchLike,
  type PollResponse,
} from "./poll.js";
import {
  generateSecret,
  isEnvRef,
  maskSecret,
  newVaultRef,
  redactSecretsDeep,
  type TriggerSecretStore,
} from "./secrets.js";
import { TriggerStateStore, type TriggerRuntimeState } from "./state-store.js";
import { renderTemplate } from "./template.js";
import {
  CONDITION_OPERATORS,
  TRIGGER_TYPES,
  type AnyTriggerDef,
  type ConditionGroup,
  type ConditionRule,
  type PollTriggerConfig,
  type TriggerExecutionStatus,
  type TriggerRunContext,
  type WebhookTriggerConfig,
} from "./types.js";

const MAX_TIMER_MS = 2_147_000_000;
const PAYLOAD_PREVIEW_CHARS = 280;
const CAPTURE_TTL_MS = 120_000;
const MIN_SCHEDULE_INTERVAL_SECONDS = 60;
const SENSITIVE_HEADER_NAME =
  /^(authorization|proxy-authorization|cookie|x-api-key)$|(token|secret|password|api[-_]?key)/i;

export interface StartRunResult {
  run: WorkflowRun;
}

export interface TriggerManagerDeps {
  stateDir: string;
  secrets: TriggerSecretStore;
  /** Start a workflow run with the trigger context. */
  startRun: (params: {
    workflow: Workflow;
    inputs: Record<string, unknown>;
    trigger: TriggerRunContext;
  }) => Promise<StartRunResult>;
  /** Wait until a run finishes (webhook "wait" response mode). */
  waitForRun?: (run: WorkflowRun, timeoutMs: number) => Promise<WorkflowRun>;
  fetchImpl?: FetchLike;
  allowPrivatePollHosts?: () => string[] | undefined;
  lookupFn?: Parameters<typeof executePollRequest>[1]["lookupFn"];
  now?: () => number;
  log?: { info: (m: string) => void; warn: (m: string) => void };
}

export interface FireResult {
  status: TriggerExecutionStatus;
  runId?: string;
  run?: WorkflowRun;
  detail?: string;
}

export interface CapturedRequest {
  at: string;
  payload: Record<string, unknown>;
}

interface IndexEntry {
  workflowId: string;
  trigger: AnyTriggerDef;
}

export class TriggerValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TriggerValidationError";
  }
}

export function newTriggerId(): string {
  return `wft_${randomBytes(9).toString("base64url").replace(/[-_]/g, "x")}`;
}

function preview(payload: unknown): string {
  let s: string;
  try {
    s = JSON.stringify(payload) ?? "";
  } catch {
    s = "";
  }
  return s.length > PAYLOAD_PREVIEW_CHARS ? `${s.slice(0, PAYLOAD_PREVIEW_CHARS)}…` : s;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

// ── Validation / normalization ───────────────────────────────────────

export function normalizeConditionNode(node: unknown, depth = 0): ConditionRule | ConditionGroup {
  if (depth > 8) throw new TriggerValidationError("condition groups nested too deeply");
  if (!isPlainObject(node)) throw new TriggerValidationError("condition must be an object");
  if (Array.isArray(node.rules)) {
    return {
      combinator: node.combinator === "or" ? "or" : "and",
      not: node.not === true ? true : undefined,
      rules: node.rules.map((r) => normalizeConditionNode(r, depth + 1)),
    };
  }
  const field = typeof node.field === "string" ? node.field.trim() : "";
  if (!field) throw new TriggerValidationError("condition rule needs a field");
  if (/(^|\.)(__proto__|prototype|constructor)(\.|$)/.test(field)) {
    throw new TriggerValidationError(`forbidden field path "${field}"`);
  }
  const op = node.op as ConditionRule["op"];
  if (!CONDITION_OPERATORS.includes(op))
    throw new TriggerValidationError(`unknown operator "${String(node.op)}"`);
  if (op === "regex") {
    const src = String(node.value ?? "");
    if (src.length > 500) throw new TriggerValidationError("regex too long");
    try {
      new RegExp(src);
    } catch {
      throw new TriggerValidationError(`invalid regex "${src}"`);
    }
  }
  const value = node.value;
  return {
    field,
    op,
    value:
      value === undefined ||
      ["string", "number", "boolean"].includes(typeof value) ||
      value === null
        ? (value as ConditionRule["value"])
        : String(value),
    ignoreCase: node.ignoreCase === true ? true : undefined,
  };
}

function clampInt(v: unknown, min: number, max: number, dflt: number): number {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return dflt;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

/** Validate + normalize a trigger definition coming from the API / UI / agent tool. */
export function normalizeTrigger(input: unknown, existing?: AnyTriggerDef): AnyTriggerDef {
  if (!isPlainObject(input)) throw new TriggerValidationError("trigger must be an object");
  const type = (input.type ?? existing?.type) as AnyTriggerDef["type"];
  if (!TRIGGER_TYPES.includes(type))
    throw new TriggerValidationError(`unknown trigger type "${String(type)}"`);
  if (existing && existing.type !== type)
    throw new TriggerValidationError("trigger type cannot change; create a new trigger");
  const id =
    existing?.id ??
    (typeof input.id === "string" && /^wft_[A-Za-z0-9]{6,32}$/.test(input.id)
      ? input.id
      : newTriggerId());
  const cfg = isPlainObject(input.config) ? input.config : {};
  const prevCfg = (existing?.config ?? {}) as Record<string, unknown>;
  const name =
    typeof input.name === "string" && input.name.trim()
      ? input.name.trim().slice(0, 120)
      : undefined;
  const enabled =
    input.enabled === undefined ? (existing?.enabled ?? true) : input.enabled !== false;

  let config: AnyTriggerDef["config"];
  switch (type) {
    case "webhook": {
      const auth =
        cfg.auth === "token" || cfg.auth === "hmac" || cfg.auth === "none" ? cfg.auth : "token";
      const methods = Array.isArray(cfg.methods)
        ? (cfg.methods.filter((m) => m === "GET" || m === "POST") as Array<"GET" | "POST">)
        : undefined;
      const headerName = (v: unknown) =>
        typeof v === "string" && /^[A-Za-z0-9-]{1,64}$/.test(v) ? v.toLowerCase() : undefined;
      const c: WebhookTriggerConfig = {
        methods: methods && methods.length ? methods : ["POST", "GET"],
        auth,
        tokenHeader: headerName(cfg.tokenHeader),
        signatureHeader: headerName(cfg.signatureHeader),
        // secretRef is server-managed: never accepted from the client.
        secretRef: typeof prevCfg.secretRef === "string" ? prevCfg.secretRef : undefined,
        responseMode: cfg.responseMode === "wait" ? "wait" : "immediate",
        responseTimeoutSeconds: clampInt(cfg.responseTimeoutSeconds, 1, 120, 30),
        maxBodyBytes: clampInt(cfg.maxBodyBytes, 1024, 1024 * 1024, 256 * 1024),
        rateLimitPerMinute: clampInt(cfg.rateLimitPerMinute, 1, 600, 60),
        signatureVersion: cfg.signatureVersion === "v1" ? "v1" : undefined,
        requireToken: cfg.requireToken === true ? true : undefined,
        // tokenRef is server-managed like secretRef.
        tokenRef: typeof prevCfg.tokenRef === "string" ? prevCfg.tokenRef : undefined,
        allowIps: Array.isArray(cfg.allowIps)
          ? cfg.allowIps
              .filter(
                (ip): ip is string =>
                  typeof ip === "string" && /^[0-9a-fA-F:.]{2,45}$/.test(ip.trim()),
              )
              .map((ip) => ip.trim())
              .slice(0, 50)
          : undefined,
      };
      if (c.signatureVersion === "v1" && c.auth !== "hmac") c.auth = "hmac";
      config = c;
      break;
    }
    case "schedule": {
      const mode = cfg.mode === "interval" ? "interval" : "cron";
      const timezone =
        typeof cfg.timezone === "string" && cfg.timezone.trim() ? cfg.timezone.trim() : undefined;
      if (mode === "cron") {
        const expr = typeof cfg.cron === "string" ? cfg.cron.trim() : "";
        if (!expr) throw new TriggerValidationError("schedule needs a cron expression");
        try {
          if (computeNextRunAtMs({ kind: "cron", expr, tz: timezone }, Date.now()) === undefined) {
            throw new Error("never fires");
          }
        } catch (e) {
          throw new TriggerValidationError(
            `invalid cron: ${e instanceof Error ? e.message : String(e)}`,
          );
        }
        config = { mode, cron: expr, timezone };
      } else {
        const sec = clampInt(cfg.intervalSeconds, MIN_SCHEDULE_INTERVAL_SECONDS, 366 * 86400, 3600);
        config = { mode, intervalSeconds: sec, timezone };
      }
      break;
    }
    case "poll": {
      const url = typeof cfg.url === "string" ? cfg.url.trim() : "";
      try {
        const u = new URL(url);
        if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("bad protocol");
      } catch {
        throw new TriggerValidationError("poll needs an absolute http(s) URL");
      }
      const headers: Record<string, string> = {};
      if (isPlainObject(cfg.headers)) {
        for (const [k, v] of Object.entries(cfg.headers)) {
          if (!k.trim()) continue;
          if (SENSITIVE_HEADER_NAME.test(k)) {
            throw new TriggerValidationError(
              `header "${k}" looks like a credential; use the auth settings so it is stored in the vault`,
            );
          }
          headers[k.trim()] = String(v);
        }
      }
      const authModes = ["none", "bearer", "api_key_header", "api_key_query", "basic"];
      const auth = authModes.includes(String(cfg.auth))
        ? (cfg.auth as PollTriggerConfig["auth"])
        : "none";
      const c: PollTriggerConfig = {
        method: cfg.method === "POST" ? "POST" : "GET",
        url,
        headers: Object.keys(headers).length ? headers : undefined,
        body: typeof cfg.body === "string" && cfg.body ? cfg.body.slice(0, 64 * 1024) : undefined,
        auth,
        authName:
          typeof cfg.authName === "string" && cfg.authName.trim() ? cfg.authName.trim() : undefined,
        username: typeof cfg.username === "string" && cfg.username ? cfg.username : undefined,
        secretRef:
          typeof cfg.secretRef === "string" && isEnvRef(cfg.secretRef)
            ? cfg.secretRef
            : typeof prevCfg.secretRef === "string"
              ? prevCfg.secretRef
              : undefined,
        intervalSeconds: clampInt(
          cfg.intervalSeconds,
          POLL_MIN_INTERVAL_SECONDS,
          86400,
          POLL_DEFAULT_INTERVAL_SECONDS,
        ),
        itemsPath:
          typeof cfg.itemsPath === "string" && cfg.itemsPath.trim()
            ? cfg.itemsPath.trim()
            : undefined,
        dedupe: cfg.dedupe === "hash" ? "hash" : "id",
        idField:
          typeof cfg.idField === "string" && cfg.idField.trim() ? cfg.idField.trim() : undefined,
        fireMode: cfg.fireMode === "batch" ? "batch" : "per_item",
        skipExistingOnFirstPoll: cfg.skipExistingOnFirstPoll !== false,
      };
      config = c;
      break;
    }
    case "app_event": {
      const event = typeof cfg.event === "string" ? cfg.event : "";
      if (!APP_EVENT_TYPE_SET.has(event))
        throw new TriggerValidationError(`unknown app event "${event}"`);
      config = { event };
      break;
    }
    case "manual": {
      config = { testPayload: isPlainObject(cfg.testPayload) ? cfg.testPayload : undefined };
      break;
    }
  }

  let filter: AnyTriggerDef["filter"];
  if (isPlainObject(input.filter)) {
    const f = input.filter;
    const conditions = f.conditions
      ? (normalizeConditionNode(f.conditions) as ConditionGroup)
      : undefined;
    if (conditions && !Array.isArray(conditions.rules))
      throw new TriggerValidationError("conditions must be a group");
    const expression =
      typeof f.expression === "string" && f.expression.trim() ? f.expression.trim() : undefined;
    if (expression) {
      const err = validateExpression(expression);
      if (err) throw new TriggerValidationError(`expression rejected: ${err}`);
    }
    if ((conditions && conditions.rules.length) || expression) {
      filter = {
        conditions: conditions && conditions.rules.length ? conditions : undefined,
        expression,
      };
    }
  }

  let rate: AnyTriggerDef["rate"];
  if (isPlainObject(input.rate)) {
    const r = input.rate;
    const throttleSeconds = r.throttleSeconds
      ? clampInt(r.throttleSeconds, 1, 7 * 86400, 0)
      : undefined;
    const debounceSeconds = r.debounceSeconds ? clampInt(r.debounceSeconds, 1, 3600, 0) : undefined;
    const dedupeKey =
      typeof r.dedupeKey === "string" && r.dedupeKey.trim()
        ? r.dedupeKey.trim().slice(0, 300)
        : undefined;
    const dedupeWindowSeconds = r.dedupeWindowSeconds
      ? clampInt(r.dedupeWindowSeconds, 1, 30 * 86400, 86400)
      : undefined;
    if (throttleSeconds || debounceSeconds || dedupeKey) {
      rate = { throttleSeconds, debounceSeconds, dedupeKey, dedupeWindowSeconds };
    }
  }

  return { id, type, name, enabled, config, filter, rate } as AnyTriggerDef;
}

// ── Manager ──────────────────────────────────────────────────────────

export class WorkflowTriggerManager {
  readonly state: TriggerStateStore;
  private readonly store: WorkflowStore;
  private index = new Map<string, IndexEntry>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private debounce = new Map<
    string,
    { timer: ReturnType<typeof setTimeout>; payload: Record<string, unknown> }
  >();
  private captures = new Map<string, { expiresAt: number; captured?: CapturedRequest }>();
  private webhookHits = new Map<string, number[]>();
  private unsubAppEvents: (() => void) | null = null;
  private started = false;
  private lastRescanMs = 0;

  constructor(private readonly deps: TriggerManagerDeps) {
    this.state = new TriggerStateStore(deps.stateDir);
    this.store = new WorkflowStore(deps.stateDir);
  }

  /** Replay cache for v1-signed webhooks (shared by /hooks/wf and KV relay delivery). */
  readonly hookNonces = new NonceCache();

  /** The vault-backed secret store (shared so flow saves and webhook checks see the same cache). */
  get secretStore(): TriggerSecretStore {
    return this.deps.secrets;
  }

  /** Runtime state of one trigger (next/last run). */
  runtimeState(triggerId: string): TriggerRuntimeState {
    return this.state.get(triggerId);
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  // ── Index ──

  /** Rebuild the trigger index from the workflow files. */
  rescan(): void {
    const next = new Map<string, IndexEntry>();
    for (const item of this.store.list()) {
      for (const t of item.triggers ?? []) {
        if (t && typeof t.id === "string") next.set(t.id, { workflowId: item.id, trigger: t });
      }
    }
    this.index = next;
    this.lastRescanMs = this.now();
    if (this.started) this.armAll();
  }

  /** Look up a trigger; rescans (at most every 5 s) on a miss so file edits are picked up. */
  resolve(triggerId: string): IndexEntry | undefined {
    const hit = this.index.get(triggerId);
    if (hit) return hit;
    if (this.now() - this.lastRescanMs > 5_000) {
      this.rescan();
      return this.index.get(triggerId);
    }
    return undefined;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.rescan();
    this.unsubAppEvents = onWorkflowAppEvent((type, payload) => this.onAppEvent(type, payload));
  }

  stop(): void {
    this.started = false;
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    for (const d of this.debounce.values()) clearTimeout(d.timer);
    this.debounce.clear();
    this.unsubAppEvents?.();
    this.unsubAppEvents = null;
  }

  private armAll(): void {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    for (const { trigger } of this.index.values()) {
      if (!trigger.enabled) continue;
      if (trigger.type === "schedule" || trigger.type === "poll") this.armTimer(trigger.id);
    }
  }

  private armTimer(triggerId: string): void {
    const entry = this.index.get(triggerId);
    if (!entry || !entry.trigger.enabled || !this.started) return;
    const t = entry.trigger;
    const now = this.now();
    let at: number | undefined;
    if (t.type === "schedule") {
      const c = t.config;
      at =
        c.mode === "cron" && c.cron
          ? computeNextRunAtMs({ kind: "cron", expr: c.cron, tz: c.timezone }, now)
          : now + Math.max(MIN_SCHEDULE_INTERVAL_SECONDS, c.intervalSeconds ?? 3600) * 1000;
    } else if (t.type === "poll") {
      at =
        now +
        Math.max(
          POLL_MIN_INTERVAL_SECONDS,
          t.config.intervalSeconds ?? POLL_DEFAULT_INTERVAL_SECONDS,
        ) *
          1000;
    }
    if (at === undefined) return;
    this.state.update(triggerId, (s) => {
      s.nextRunAtMs = at;
    });
    const delay = Math.min(MAX_TIMER_MS, Math.max(0, at - now));
    const timer = setTimeout(() => {
      this.timers.delete(triggerId);
      void this.onTimer(triggerId, at!).finally(() => this.armTimer(triggerId));
    }, delay);
    timer.unref?.();
    this.timers.set(triggerId, timer);
  }

  private async onTimer(triggerId: string, plannedAt: number): Promise<void> {
    const entry = this.index.get(triggerId);
    if (!entry || !entry.trigger.enabled) return;
    if (this.now() + 1000 < plannedAt) return; // long delay chunk; re-armed by caller
    try {
      if (entry.trigger.type === "schedule") {
        await this.fire(triggerId, {
          scheduledAt: new Date(plannedAt).toISOString(),
          firedAt: new Date().toISOString(),
        });
      } else if (entry.trigger.type === "poll") {
        await this.pollOnce(triggerId);
      }
    } catch (e) {
      this.deps.log?.warn(`trigger ${triggerId} timer failed: ${String(e)}`);
    }
  }

  private onAppEvent(type: string, payload: Record<string, unknown>): void {
    for (const { trigger } of this.index.values()) {
      if (trigger.type !== "app_event" || !trigger.enabled || trigger.config.event !== type)
        continue;
      void this.fire(trigger.id, { event: type, ...payload }).catch((e) =>
        this.deps.log?.warn(`app_event trigger ${trigger.id} failed: ${String(e)}`),
      );
    }
  }

  // ── Fire pipeline ──

  private record(
    triggerId: string,
    status: TriggerExecutionStatus,
    payload: unknown,
    extra: { runId?: string; detail?: string } = {},
  ) {
    this.state.recordExecution(triggerId, {
      at: new Date(this.now()).toISOString(),
      status,
      runId: extra.runId,
      detail: extra.detail,
      payloadPreview: preview(payload),
    });
  }

  /**
   * Run a payload through the trigger's filter / rate shaping and start the
   * workflow when it passes. `force` (manual "Run now") skips enabled,
   * throttle, debounce and dedupe but still applies nothing else.
   */
  async fire(
    triggerId: string,
    payload: Record<string, unknown>,
    opts: { force?: boolean; skipFilter?: boolean } = {},
  ): Promise<FireResult> {
    const entry = this.resolve(triggerId);
    if (!entry) return { status: "rejected", detail: "trigger not found" };
    const { trigger } = entry;
    if (!trigger.enabled && !opts.force) {
      this.record(triggerId, "rejected", payload, { detail: "trigger disabled" });
      return { status: "rejected", detail: "trigger disabled" };
    }

    if (!opts.skipFilter) {
      const f = evaluateFilter(trigger.filter, payload);
      if (!f.pass) {
        this.record(triggerId, "filtered", payload, { detail: f.reason });
        return { status: "filtered", detail: f.reason };
      }
    }

    if (!opts.force && trigger.rate?.dedupeKey) {
      const key = renderTemplate(trigger.rate.dedupeKey, payload);
      if (key && key !== trigger.rate.dedupeKey) {
        const windowMs = (trigger.rate.dedupeWindowSeconds ?? 86400) * 1000;
        if (this.state.checkDedupe(triggerId, key, windowMs, this.now())) {
          this.record(triggerId, "deduped", payload, {
            detail: `duplicate key ${key.slice(0, 80)}`,
          });
          return { status: "deduped", detail: "duplicate dedupe key" };
        }
      }
    }

    if (!opts.force && trigger.rate?.debounceSeconds) {
      const prev = this.debounce.get(triggerId);
      if (prev) clearTimeout(prev.timer);
      const timer = setTimeout(() => {
        const pending = this.debounce.get(triggerId);
        this.debounce.delete(triggerId);
        if (pending) {
          void this.startAfterThrottle(entry, pending.payload).catch((e) =>
            this.deps.log?.warn(`debounced trigger ${triggerId} failed: ${String(e)}`),
          );
        }
      }, trigger.rate.debounceSeconds * 1000);
      timer.unref?.();
      this.debounce.set(triggerId, { timer, payload });
      this.record(triggerId, "debounced", payload, {
        detail: `waiting ${trigger.rate.debounceSeconds}s of quiet`,
      });
      return { status: "debounced" };
    }

    return this.startAfterThrottle(entry, payload, opts.force);
  }

  private async startAfterThrottle(
    entry: IndexEntry,
    payload: Record<string, unknown>,
    force = false,
  ): Promise<FireResult> {
    const { trigger } = entry;
    const now = this.now();
    if (!force && trigger.rate?.throttleSeconds) {
      const last = this.state.get(trigger.id).lastRunAtMs;
      if (last !== undefined && now - last < trigger.rate.throttleSeconds * 1000) {
        const wait = Math.ceil((trigger.rate.throttleSeconds * 1000 - (now - last)) / 1000);
        this.record(trigger.id, "throttled", payload, { detail: `next allowed in ${wait}s` });
        return { status: "throttled", detail: `throttled (${wait}s left)` };
      }
    }
    const workflow = this.store.get(entry.workflowId);
    if (!workflow) {
      this.record(trigger.id, "error", payload, { detail: "workflow missing" });
      return { status: "error", detail: "workflow missing" };
    }
    const ctx: TriggerRunContext = {
      triggerId: trigger.id,
      type: trigger.type,
      name: trigger.name,
      firedAt: new Date(now).toISOString(),
      payload,
    };
    // Declared workflow inputs may be filled from the payload (body first).
    const inputs: Record<string, unknown> = {};
    const src = isPlainObject(payload.body) ? payload.body : payload;
    for (const def of workflow.inputs ?? []) {
      if (Object.prototype.hasOwnProperty.call(src, def.name)) inputs[def.name] = src[def.name];
    }
    this.state.update(trigger.id, (s) => {
      s.lastRunAtMs = now;
    });
    try {
      const { run } = await this.deps.startRun({ workflow, inputs, trigger: ctx });
      const ok = run.status !== "failed";
      this.record(trigger.id, ok ? "fired" : "error", payload, {
        runId: run.id,
        detail: ok ? undefined : run.error,
      });
      return {
        status: ok ? "fired" : "error",
        runId: run.id,
        run,
        detail: ok ? undefined : run.error,
      };
    } catch (e) {
      const detail = e instanceof Error ? e.message : String(e);
      this.record(trigger.id, "error", payload, { detail });
      return { status: "error", detail };
    }
  }

  /** Manual "Run now": fires regardless of enabled/rate, optionally bypassing the filter. */
  async runNow(
    triggerId: string,
    payload?: Record<string, unknown>,
    opts: { applyFilter?: boolean } = {},
  ): Promise<FireResult> {
    const entry = this.resolve(triggerId);
    if (!entry) return { status: "rejected", detail: "trigger not found" };
    const base =
      payload ??
      (entry.trigger.type === "manual" ? entry.trigger.config.testPayload : undefined) ??
      {};
    return this.fire(
      triggerId,
      { ...base, manual: true },
      { force: true, skipFilter: !opts.applyFilter },
    );
  }

  // ── Webhook support ──

  /** Sliding-window rate limit per trigger. Returns true when allowed. */
  allowWebhookHit(triggerId: string, perMinute: number): boolean {
    const now = this.now();
    const hits = (this.webhookHits.get(triggerId) ?? []).filter((t) => now - t < 60_000);
    if (hits.length >= perMinute) {
      this.webhookHits.set(triggerId, hits);
      return false;
    }
    hits.push(now);
    this.webhookHits.set(triggerId, hits);
    return true;
  }

  startCapture(triggerId: string, ttlMs = CAPTURE_TTL_MS): { listening: true; expiresAt: string } {
    const expiresAt = this.now() + Math.min(Math.max(ttlMs, 5_000), 10 * 60_000);
    this.captures.set(triggerId, { expiresAt });
    return { listening: true, expiresAt: new Date(expiresAt).toISOString() };
  }

  stopCapture(triggerId: string): void {
    this.captures.delete(triggerId);
  }

  getCapture(triggerId: string): {
    listening: boolean;
    expiresAt?: string;
    captured?: CapturedRequest;
  } {
    const c = this.captures.get(triggerId);
    if (!c) return { listening: false };
    const listening = !c.captured && c.expiresAt > this.now();
    return { listening, expiresAt: new Date(c.expiresAt).toISOString(), captured: c.captured };
  }

  /** If a test capture is armed, store the payload and return true (the request does not fire the workflow). */
  consumeCapture(triggerId: string, payload: Record<string, unknown>): boolean {
    const c = this.captures.get(triggerId);
    if (!c || c.captured || c.expiresAt <= this.now()) return false;
    c.captured = { at: new Date(this.now()).toISOString(), payload };
    return true;
  }

  async waitForRun(run: WorkflowRun, timeoutMs: number): Promise<WorkflowRun> {
    if (!this.deps.waitForRun) return run;
    return this.deps.waitForRun(run, timeoutMs);
  }

  async getSecret(triggerId: string): Promise<string | undefined> {
    const entry = this.resolve(triggerId);
    const ref = (entry?.trigger.config as { secretRef?: string } | undefined)?.secretRef;
    return ref ? this.deps.secrets.get(ref) : undefined;
  }

  // ── Poll ──

  private pollOptions() {
    return {
      secrets: this.deps.secrets,
      allowPrivateHosts: this.deps.allowPrivatePollHosts?.(),
      fetchImpl: this.deps.fetchImpl,
      lookupFn: this.deps.lookupFn,
    };
  }

  /** One poll cycle: request, find new items, fire. */
  async pollOnce(
    triggerId: string,
  ): Promise<{ newItems: number; fired: FireResult[]; primed: boolean }> {
    const entry = this.resolve(triggerId);
    if (!entry || entry.trigger.type !== "poll") throw new Error("not a poll trigger");
    const config = entry.trigger.config;
    let res: PollResponse;
    try {
      res = await executePollRequest(config, this.pollOptions());
    } catch (e) {
      this.record(triggerId, "error", {}, { detail: e instanceof Error ? e.message : String(e) });
      throw e;
    }
    if (!res.ok) {
      this.record(triggerId, "error", { status: res.status }, { detail: `HTTP ${res.status}` });
      return { newItems: 0, fired: [], primed: false };
    }
    const keyed = res.items.map((item) => ({ item, key: itemKey(item, config) }));
    const { fresh, wasPrimed } = this.state.markSeen(
      triggerId,
      keyed.map((k) => k.key),
    );
    const freshSet = new Set(fresh);
    const newItems = keyed.filter((k) => freshSet.has(k.key));
    if (!wasPrimed && config.skipExistingOnFirstPoll !== false) {
      this.record(
        triggerId,
        "filtered",
        { baseline: keyed.length },
        { detail: `baseline: ${keyed.length} existing item(s) recorded` },
      );
      return { newItems: 0, fired: [], primed: true };
    }
    const fired: FireResult[] = [];
    if (newItems.length === 0) return { newItems: 0, fired, primed: false };
    if (config.fireMode === "batch") {
      fired.push(
        await this.fire(triggerId, { items: newItems.map((n) => n.item), count: newItems.length }),
      );
    } else {
      for (const n of newItems) {
        fired.push(await this.fire(triggerId, { item: n.item, itemKey: n.key }));
      }
    }
    return { newItems: newItems.length, fired, primed: false };
  }

  /** "Test request": run the request for a (possibly unsaved) config without touching state. */
  async testPoll(
    rawConfig: unknown,
    triggerId?: string,
  ): Promise<PollResponse & { newItemKeys: string[]; itemKeys: string[] }> {
    const existing = triggerId ? this.resolve(triggerId)?.trigger : undefined;
    const t = normalizeTrigger(
      { type: "poll", config: rawConfig },
      existing?.type === "poll" ? existing : undefined,
    );
    const config = t.config as PollTriggerConfig;
    const res = await executePollRequest(config, this.pollOptions());
    const itemKeys = res.items.map((i) => itemKey(i, config));
    const seen = new Set(triggerId ? (this.state.get(triggerId).seen ?? []) : []);
    return { ...res, itemKeys, newItemKeys: itemKeys.filter((k) => !seen.has(k)) };
  }

  // ── CRUD (persisted in the workflow frontmatter) ──

  listForWorkflow(workflowId: string): AnyTriggerDef[] {
    return this.store.get(workflowId)?.triggers ?? [];
  }

  /** Public view of a trigger: config with secrets reduced to flags, plus runtime state. */
  async describe(trigger: AnyTriggerDef, workflowId: string): Promise<Record<string, unknown>> {
    const ref = (trigger.config as { secretRef?: string }).secretRef;
    let secretPreview: string | undefined;
    if (ref) {
      try {
        secretPreview = maskSecret(await this.deps.secrets.get(ref));
      } catch {
        secretPreview = undefined;
      }
    }
    const s: TriggerRuntimeState = this.state.get(trigger.id);
    return {
      ...(redactSecretsDeep(trigger) as Record<string, unknown>),
      workflowId,
      webhookPath: trigger.type === "webhook" ? `/hooks/wf/${trigger.id}` : undefined,
      hasSecret: Boolean(secretPreview),
      secretPreview,
      state: {
        lastFiredAt: s.lastFiredAt,
        lastStatus: s.lastStatus,
        lastEventAt: s.lastEventAt,
        lastError: s.lastError,
        nextRunAt: s.nextRunAtMs ? new Date(s.nextRunAtMs).toISOString() : undefined,
        seenCount: s.seen?.length,
        primed: s.primed,
        executions: s.executions.slice(0, 25),
      },
    };
  }

  async upsertTrigger(
    workflowId: string,
    input: unknown,
    opts: { secret?: string } = {},
  ): Promise<{ trigger: AnyTriggerDef; revealedSecret?: string }> {
    const wf = this.store.get(workflowId);
    if (!wf) throw new TriggerValidationError(`workflow "${workflowId}" not found`);
    const triggers = [...(wf.triggers ?? [])];
    const inputId = isPlainObject(input) && typeof input.id === "string" ? input.id : undefined;
    const idx = inputId ? triggers.findIndex((t) => t.id === inputId) : -1;
    if (inputId && idx < 0 && this.index.has(inputId)) {
      throw new TriggerValidationError("trigger id already belongs to another workflow");
    }
    const existing = idx >= 0 ? triggers[idx] : undefined;
    const trigger = normalizeTrigger(input, existing);
    let revealedSecret: string | undefined;

    // Secret management (vault). Only webhook token/hmac and poll credentials use one.
    const cfg = trigger.config as { secretRef?: string; auth?: string };
    const needsSecret =
      (trigger.type === "webhook" && cfg.auth !== "none") ||
      (trigger.type === "poll" && cfg.auth !== "none");
    if (needsSecret) {
      if (opts.secret !== undefined && opts.secret !== "") {
        if (!cfg.secretRef || isEnvRef(cfg.secretRef)) cfg.secretRef = newVaultRef();
        await this.deps.secrets.set(cfg.secretRef, opts.secret);
      } else if (!cfg.secretRef) {
        if (trigger.type === "poll")
          throw new TriggerValidationError("poll auth needs a credential (secret)");
        cfg.secretRef = newVaultRef();
        revealedSecret = generateSecret();
        await this.deps.secrets.set(cfg.secretRef, revealedSecret);
      }
    }

    if (idx >= 0) triggers[idx] = trigger;
    else triggers.push(trigger);
    this.store.update({ id: workflowId, triggers });
    this.rescan();
    return { trigger, revealedSecret };
  }

  async rotateSecret(triggerId: string): Promise<string> {
    const entry = this.resolve(triggerId);
    if (!entry || entry.trigger.type !== "webhook")
      throw new TriggerValidationError("only webhook secrets can be rotated");
    const secret = generateSecret();
    const { trigger } = await this.upsertTrigger(
      entry.workflowId,
      { ...entry.trigger },
      { secret },
    );
    void trigger;
    return secret;
  }

  async deleteTrigger(triggerId: string): Promise<boolean> {
    const entry = this.resolve(triggerId);
    if (!entry) return false;
    const wf = this.store.get(entry.workflowId);
    if (!wf) return false;
    const triggers = (wf.triggers ?? []).filter((t) => t.id !== triggerId);
    this.store.update({ id: entry.workflowId, triggers });
    const ref = (entry.trigger.config as { secretRef?: string }).secretRef;
    if (ref) await this.deps.secrets.delete(ref).catch(() => undefined);
    this.state.remove(triggerId);
    this.captures.delete(triggerId);
    const d = this.debounce.get(triggerId);
    if (d) clearTimeout(d.timer);
    this.debounce.delete(triggerId);
    this.rescan();
    return true;
  }

  /** Remove secrets/state for every trigger of a deleted workflow. */
  async forgetWorkflow(triggers: AnyTriggerDef[]): Promise<void> {
    for (const t of triggers) {
      const ref = (t.config as { secretRef?: string }).secretRef;
      if (ref) await this.deps.secrets.delete(ref).catch(() => undefined);
      this.state.remove(t.id);
    }
    this.rescan();
  }
}
