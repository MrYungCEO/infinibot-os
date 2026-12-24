/**
 * Workflow editor → "Triggers" section (n8n-style).
 *
 * Add / edit / delete triggers (webhook, schedule, poll API, app event,
 * manual), a condition builder with AND/OR groups + safe expression, rate
 * shaping, webhook URL + secret + "Listen for test event", poll "Test
 * request", "Run now", and each trigger's last status + recent executions.
 *
 * Talks to the gateway via `workflows.triggers.*` RPCs. Secrets are never
 * returned by list calls; "Reveal" calls `workflows.triggers.secret.reveal`.
 */

import { html, nothing, type TemplateResult } from "lit";
import type { GatewayBrowserClient } from "../gateway";
import type { AppViewState } from "../app-view-state";
import { icon, type IconName } from "../icons";
import { gatewayHttpOrigin } from "../gateway-http-auth";
import "./workflow-triggers.css";

// ── Types (mirror src/workflows/triggers/types.ts) ──

type TriggerType = "webhook" | "schedule" | "poll" | "app_event" | "manual";
type Op =
  | "equals"
  | "not_equals"
  | "contains"
  | "not_contains"
  | "regex"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "exists"
  | "not_exists"
  | "is_empty"
  | "is_not_empty";

interface Rule {
  field: string;
  op: Op;
  value?: string | number | boolean | null;
  ignoreCase?: boolean;
}
interface Group {
  combinator: "and" | "or";
  rules: Array<Rule | Group>;
  not?: boolean;
}
interface Execution {
  at: string;
  status: string;
  runId?: string;
  detail?: string;
  payloadPreview?: string;
}
interface TriggerView {
  id: string;
  type: TriggerType;
  name?: string;
  enabled: boolean;
  config: Record<string, any>;
  filter?: { conditions?: Group; expression?: string };
  rate?: { throttleSeconds?: number; debounceSeconds?: number; dedupeKey?: string; dedupeWindowSeconds?: number };
  webhookPath?: string;
  hasSecret?: boolean;
  secretPreview?: string;
  state?: {
    lastFiredAt?: string;
    lastStatus?: string;
    lastEventAt?: string;
    lastError?: string;
    nextRunAt?: string;
    seenCount?: number;
    executions?: Execution[];
  };
}
interface AppEventDesc {
  type: string;
  label: string;
  description: string;
  sample: Record<string, unknown>;
}
interface Draft {
  id?: string;
  type: TriggerType;
  name: string;
  enabled: boolean;
  config: Record<string, any>;
  conditions: Group;
  expression: string;
  throttleSeconds: string;
  debounceSeconds: string;
  dedupeKey: string;
  /** Poll credential / chosen webhook secret (write-only). */
  secret: string;
  headersText: string;
  testPayloadText: string;
}
interface PollTestResult {
  status: number;
  ok: boolean;
  request: { method: string; url: string; headers: Record<string, string> };
  items: unknown[];
  itemCount: number;
  newItemCount: number;
  body: unknown;
}

const OPS: Array<{ v: Op; label: string; unary?: boolean }> = [
  { v: "equals", label: "equals" },
  { v: "not_equals", label: "not equals" },
  { v: "contains", label: "contains" },
  { v: "not_contains", label: "does not contain" },
  { v: "regex", label: "matches regex" },
  { v: "gt", label: ">" },
  { v: "gte", label: ">=" },
  { v: "lt", label: "<" },
  { v: "lte", label: "<=" },
  { v: "exists", label: "exists", unary: true },
  { v: "not_exists", label: "does not exist", unary: true },
  { v: "is_empty", label: "is empty", unary: true },
  { v: "is_not_empty", label: "is not empty", unary: true },
];

const TYPE_META: Record<TriggerType, { label: string; icon: IconName; blurb: string }> = {
  webhook: { label: "Webhook", icon: "link", blurb: "A unique URL any service can call (POST / GET)." },
  schedule: { label: "Schedule", icon: "clock", blurb: "Cron expression or fixed interval, with timezone." },
  poll: { label: "Poll API", icon: "refresh", blurb: "Call an HTTP API on an interval; fire on new items." },
  app_event: { label: "App event", icon: "zap", blurb: "Gmail, kanban, channel messages, sub-agent runs." },
  manual: { label: "Manual", icon: "play", blurb: "Run now with an optional test payload." },
};

// ── View-local state ──

const ts: {
  workflowId: string | null;
  triggers: TriggerView[];
  loading: boolean;
  error: string | null;
  notice: string | null;
  appEvents: AppEventDesc[];
  picking: boolean;
  draft: Draft | null;
  saving: boolean;
  revealed: Record<string, string>;
  capture: { triggerId: string; listening: boolean; payload: Record<string, unknown> | null; expiresAt?: string } | null;
  captureTimer: number | null;
  pollTest: { loading: boolean; result: PollTestResult | null; error: string | null } | null;
  filterTest: { pass: boolean; reason?: string } | null;
  running: string | null;
} = {
  workflowId: null,
  triggers: [],
  loading: false,
  error: null,
  notice: null,
  appEvents: [],
  picking: false,
  draft: null,
  saving: false,
  revealed: {},
  capture: null,
  captureTimer: null,
  pollTest: null,
  filterTest: null,
  running: null,
};

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function ago(iso?: string): string {
  if (!iso) return "never";
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms)) return "—";
  if (ms < 0) return `in ${fmtSpan(-ms)}`;
  if (ms < 45_000) return "just now";
  return `${fmtSpan(ms)} ago`;
}
function fmtSpan(ms: number): string {
  const m = Math.round(ms / 60_000);
  if (m < 60) return `${Math.max(1, m)}m`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}h`;
  return `${Math.round(h / 24)}d`;
}

function statusChip(status?: string): TemplateResult {
  const map: Record<string, string> = {
    fired: "completed",
    filtered: "cancelled",
    deduped: "cancelled",
    throttled: "paused",
    debounced: "pending",
    rejected: "failed",
    error: "failed",
  };
  if (!status) return html`<span class="wfg-chip" data-s="cancelled"><i class="wfg-chip__dot"></i>Idle</span>`;
  return html`<span class="wfg-chip" data-s=${map[status] ?? "cancelled"}><i class="wfg-chip__dot"></i>${status}</span>`;
}

/** Flatten an object into dotted paths (for the field picker). */
export function flattenPaths(value: unknown, prefix = "", depth = 0, out: string[] = []): string[] {
  if (depth > 4 || out.length > 120) return out;
  if (Array.isArray(value)) {
    if (prefix) out.push(prefix);
    if (value.length) flattenPaths(value[0], `${prefix}[0]`, depth + 1, out);
    return out;
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const p = prefix ? `${prefix}.${k}` : k;
      if (v && typeof v === "object") flattenPaths(v, p, depth + 1, out);
      else out.push(p);
    }
    return out;
  }
  if (prefix) out.push(prefix);
  return out;
}

function samplePayloadFor(d: Draft): Record<string, unknown> | null {
  if (ts.capture?.payload && ts.capture.triggerId === d.id) return ts.capture.payload;
  if (d.type === "app_event") {
    const ev = ts.appEvents.find((e) => e.type === d.config.event);
    return ev ? { event: ev.type, ...ev.sample } : null;
  }
  if (d.type === "poll" && ts.pollTest?.result?.items?.length) {
    return d.config.fireMode === "batch"
      ? { items: ts.pollTest.result.items.slice(0, 3), count: ts.pollTest.result.items.length }
      : { item: ts.pollTest.result.items[0], itemKey: "id:…" };
  }
  if (d.type === "manual") {
    try {
      return d.testPayloadText.trim() ? JSON.parse(d.testPayloadText) : null;
    } catch {
      return null;
    }
  }
  if (d.type === "schedule") return { scheduledAt: new Date().toISOString(), firedAt: new Date().toISOString() };
  return null;
}

// ── RPC ──

async function loadTriggers(state: AppViewState, client: GatewayBrowserClient, workflowId: string) {
  ts.loading = true;
  ts.error = null;
  state.requestUpdate?.();
  try {
    const [list, catalog] = await Promise.all([
      client.request("workflows.triggers.list", { workflowId }) as Promise<{ triggers: TriggerView[] }>,
      ts.appEvents.length
        ? Promise.resolve(null)
        : (client.request("workflows.triggers.catalog", {}) as Promise<{ appEvents: AppEventDesc[] }>),
    ]);
    if (ts.workflowId !== workflowId) return;
    ts.triggers = list?.triggers ?? [];
    if (catalog?.appEvents) ts.appEvents = catalog.appEvents;
  } catch (e) {
    ts.error = errMsg(e);
  } finally {
    ts.loading = false;
    state.requestUpdate?.();
  }
}

function draftFrom(t?: TriggerView, type: TriggerType = "webhook"): Draft {
  const ty = t?.type ?? type;
  const defaults: Record<TriggerType, Record<string, any>> = {
    webhook: { auth: "token", methods: ["POST", "GET"], responseMode: "immediate", responseTimeoutSeconds: 30, rateLimitPerMinute: 60 },
    schedule: { mode: "cron", cron: "0 9 * * 1-5", timezone: Intl.DateTimeFormat().resolvedOptions().timeZone },
    poll: { method: "GET", url: "", auth: "none", intervalSeconds: 300, dedupe: "id", idField: "id", itemsPath: "", fireMode: "per_item", skipExistingOnFirstPoll: true },
    app_event: { event: ts.appEvents[0]?.type ?? "kanban.task.status_changed" },
    manual: {},
  };
  const config = { ...defaults[ty], ...(t?.config ?? {}) };
  return {
    id: t?.id,
    type: ty,
    name: t?.name ?? "",
    enabled: t?.enabled ?? true,
    config,
    conditions: structuredClone(t?.filter?.conditions ?? { combinator: "and", rules: [] }),
    expression: t?.filter?.expression ?? "",
    throttleSeconds: t?.rate?.throttleSeconds ? String(t.rate.throttleSeconds) : "",
    debounceSeconds: t?.rate?.debounceSeconds ? String(t.rate.debounceSeconds) : "",
    dedupeKey: t?.rate?.dedupeKey ?? "",
    secret: "",
    headersText: Object.entries((config.headers as Record<string, string>) ?? {})
      .map(([k, v]) => `${k}: ${v}`)
      .join("\n"),
    testPayloadText: config.testPayload ? JSON.stringify(config.testPayload, null, 2) : "",
  };
}

function draftToTrigger(d: Draft): Record<string, unknown> {
  const config: Record<string, any> = { ...d.config };
  if (d.type === "poll") {
    const headers: Record<string, string> = {};
    for (const line of d.headersText.split("\n")) {
      const i = line.indexOf(":");
      if (i > 0) headers[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    }
    config.headers = headers;
  }
  if (d.type === "manual") {
    config.testPayload = d.testPayloadText.trim() ? JSON.parse(d.testPayloadText) : undefined;
  }
  delete config.secretRef;
  return {
    id: d.id,
    type: d.type,
    name: d.name || undefined,
    enabled: d.enabled,
    config,
    filter: { conditions: d.conditions, expression: d.expression || undefined },
    rate: {
      throttleSeconds: Number(d.throttleSeconds) || undefined,
      debounceSeconds: Number(d.debounceSeconds) || undefined,
      dedupeKey: d.dedupeKey || undefined,
    },
  };
}

async function saveDraft(state: AppViewState, client: GatewayBrowserClient, workflowId: string) {
  const d = ts.draft;
  if (!d) return;
  ts.saving = true;
  ts.error = null;
  state.requestUpdate?.();
  try {
    const res = (await client.request("workflows.triggers.upsert", {
      workflowId,
      trigger: draftToTrigger(d),
      secret: d.secret || undefined,
    })) as { trigger: TriggerView; revealedSecret?: string };
    if (res.revealedSecret) {
      ts.revealed[res.trigger.id] = res.revealedSecret;
      ts.notice = "Secret generated and stored encrypted. Copy it now or reveal it later.";
    } else {
      ts.notice = "Trigger saved.";
    }
    ts.draft = draftFrom(res.trigger);
    await loadTriggers(state, client, workflowId);
  } catch (e) {
    ts.error = errMsg(e);
  } finally {
    ts.saving = false;
    state.requestUpdate?.();
  }
}

async function call<T>(state: AppViewState, fn: () => Promise<T>): Promise<T | undefined> {
  try {
    return await fn();
  } catch (e) {
    ts.error = errMsg(e);
    state.requestUpdate?.();
    return undefined;
  }
}

function stopCapturePolling() {
  if (ts.captureTimer !== null) {
    window.clearInterval(ts.captureTimer);
    ts.captureTimer = null;
  }
}

async function startCapture(state: AppViewState, client: GatewayBrowserClient, triggerId: string) {
  stopCapturePolling();
  const r = await call(state, () =>
    client.request("workflows.triggers.capture.start", { triggerId, ttlSeconds: 180 }) as Promise<{ expiresAt: string }>,
  );
  if (!r) return;
  ts.capture = { triggerId, listening: true, payload: null, expiresAt: r.expiresAt };
  state.requestUpdate?.();
  ts.captureTimer = window.setInterval(async () => {
    const c = (await client
      .request("workflows.triggers.capture.get", { triggerId })
      .catch(() => null)) as { listening: boolean; captured?: { payload: Record<string, unknown> } } | null;
    if (!c || !ts.capture || ts.capture.triggerId !== triggerId) return stopCapturePolling();
    if (c.captured) {
      ts.capture = { triggerId, listening: false, payload: c.captured.payload };
      stopCapturePolling();
    } else if (!c.listening) {
      ts.capture = { ...ts.capture, listening: false };
      stopCapturePolling();
    }
    state.requestUpdate?.();
  }, 1500);
}

// ── Render ──

export function renderTriggersSection(
  state: AppViewState,
  client: GatewayBrowserClient,
  workflowId: string,
): TemplateResult {
  if (ts.workflowId !== workflowId) {
    ts.workflowId = workflowId;
    ts.triggers = [];
    ts.draft = null;
    ts.picking = false;
    ts.capture = null;
    ts.pollTest = null;
    ts.filterTest = null;
    ts.notice = null;
    stopCapturePolling();
    void loadTriggers(state, client, workflowId);
  }
  const upd = () => state.requestUpdate?.();
  return html`
    <div class="wfg-drawer__section wft" data-testid="wf-triggers">
      <div class="wft-head">
        <h3 class="wfg-section-head">Triggers <span class="wfg-section-head__n">${ts.triggers.length}</span></h3>
        <button class="wfg-btn wfg-btn--primary wft-add" @click=${() => { ts.picking = !ts.picking; ts.draft = null; upd(); }}>
          ${icon("plus")} Add trigger
        </button>
      </div>
      <p class="wfg-hint wft-intro">
        Start this workflow automatically from a webhook, a schedule, an API poll or an InfiniBot event.
        The event payload is available in the body as <code>{{trigger.body.field}}</code>.
      </p>
      ${ts.error ? html`<div class="wfg-callout wfg-callout--bad" role="alert">${ts.error}</div>` : nothing}
      ${ts.notice ? html`<div class="wfg-callout wfg-callout--ok">${ts.notice}</div>` : nothing}
      ${ts.picking ? renderTypePicker(upd) : nothing}
      ${ts.loading && !ts.triggers.length ? html`<div class="wfg-skel wfg-skel--row"></div>` : nothing}
      ${!ts.loading && !ts.triggers.length && !ts.draft && !ts.picking
        ? html`<div class="wfg-empty-note">No triggers yet. This workflow only runs when you press Run.</div>`
        : nothing}
      <div class="wft-list">
        ${ts.triggers.map((t) => renderTriggerCard(t, state, client, workflowId))}
        ${ts.draft && !ts.draft.id ? renderEditor(ts.draft, state, client, workflowId) : nothing}
      </div>
    </div>
  `;
}

function renderTypePicker(upd: () => void) {
  return html`
    <div class="wft-picker" role="listbox" aria-label="Trigger type">
      ${(Object.keys(TYPE_META) as TriggerType[]).map(
        (type) => html`
          <button class="wft-type" role="option" @click=${() => {
            ts.draft = draftFrom(undefined, type);
            ts.picking = false;
            ts.pollTest = null;
            ts.filterTest = null;
            upd();
          }}>
            <span class="wft-type__icon">${icon(TYPE_META[type].icon)}</span>
            <span class="wft-type__t">${TYPE_META[type].label}</span>
            <span class="wft-type__d">${TYPE_META[type].blurb}</span>
          </button>`,
      )}
    </div>
  `;
}

function summary(t: TriggerView): string {
  const c = t.config;
  switch (t.type) {
    case "webhook":
      return `${(c.methods ?? ["POST", "GET"]).join(" / ")} · auth ${c.auth} · ${c.responseMode === "wait" ? "waits for result" : "responds 202"}`;
    case "schedule":
      return c.mode === "cron" ? `cron ${c.cron}${c.timezone ? ` (${c.timezone})` : ""}` : `every ${c.intervalSeconds}s`;
    case "poll":
      return `${c.method} ${c.url} · every ${c.intervalSeconds}s · dedupe by ${c.dedupe === "id" ? c.idField || "id" : "hash"}`;
    case "app_event":
      return ts.appEvents.find((e) => e.type === c.event)?.label ?? c.event;
    default:
      return "Run now from here or via the API";
  }
}

function renderTriggerCard(t: TriggerView, state: AppViewState, client: GatewayBrowserClient, workflowId: string) {
  const upd = () => state.requestUpdate?.();
  const editing = ts.draft?.id === t.id;
  const s = t.state ?? {};
  return html`
    <article class="wft-card ${editing ? "is-open" : ""} ${t.enabled ? "" : "is-off"}" data-type=${t.type}>
      <div class="wft-card__row">
        <span class="wft-card__icon">${icon(TYPE_META[t.type].icon)}</span>
        <div class="wft-card__main">
          <div class="wft-card__title">
            <strong>${t.name || TYPE_META[t.type].label}</strong>
            <span class="wft-pill">${TYPE_META[t.type].label}</span>
            ${t.enabled ? nothing : html`<span class="wft-pill wft-pill--off">Disabled</span>`}
            ${t.filter?.conditions?.rules?.length || t.filter?.expression ? html`<span class="wft-pill wft-pill--gold">${icon("filter")} Filter</span>` : nothing}
          </div>
          <div class="wft-card__sum">${summary(t)}</div>
          <div class="wft-card__meta">
            ${statusChip(s.lastStatus)}
            <span>Last fired ${ago(s.lastFiredAt)}</span>
            ${s.nextRunAt ? html`<span>Next ${ago(s.nextRunAt)}</span>` : nothing}
            ${typeof s.seenCount === "number" ? html`<span>${s.seenCount} items seen</span>` : nothing}
          </div>
        </div>
        <div class="wft-card__actions">
          <button class="wfg-btn" ?disabled=${ts.running === t.id} title="Run the workflow now with this trigger's test payload"
            @click=${async () => {
              ts.running = t.id;
              upd();
              const r = await call(state, () =>
                client.request("workflows.triggers.run", { triggerId: t.id, payload: ts.capture?.triggerId === t.id ? ts.capture.payload ?? undefined : undefined }) as Promise<{ status: string; runId?: string; detail?: string }>,
              );
              ts.running = null;
              if (r) ts.notice = r.runId ? `Run started: ${r.runId}` : `Not started: ${r.detail ?? r.status}`;
              await loadTriggers(state, client, workflowId);
            }}>${icon("play")} Run now</button>
          <button class="wfg-btn wfg-btn--icon" title=${editing ? "Close" : "Edit"} aria-label="Edit trigger"
            @click=${() => { ts.draft = editing ? null : draftFrom(t); ts.pollTest = null; ts.filterTest = null; upd(); }}>${icon(editing ? "chevronUp" : "edit")}</button>
          <button class="wfg-btn wfg-btn--icon wfg-btn--danger" title="Delete trigger" aria-label="Delete trigger"
            @click=${async () => {
              if (!confirm("Delete this trigger? Its webhook URL stops working immediately.")) return;
              await call(state, () => client.request("workflows.triggers.delete", { triggerId: t.id }));
              if (ts.draft?.id === t.id) ts.draft = null;
              await loadTriggers(state, client, workflowId);
            }}>${icon("trash")}</button>
        </div>
      </div>
      ${editing && ts.draft ? renderEditor(ts.draft, state, client, workflowId, t) : nothing}
      ${editing ? renderExecutions(s.executions ?? []) : nothing}
    </article>
  `;
}

function renderExecutions(execs: Execution[]) {
  return html`
    <div class="wft-block">
      <div class="wft-block__k">${icon("clockRotate")} Recent executions</div>
      ${execs.length
        ? html`<ul class="wft-execs">
            ${execs.slice(0, 10).map(
              (e) => html`<li>
                ${statusChip(e.status)}
                <span class="wft-execs__t">${new Date(e.at).toLocaleString()}</span>
                ${e.runId ? html`<code>${e.runId}</code>` : nothing}
                ${e.detail ? html`<span class="wft-execs__d">${e.detail}</span>` : nothing}
              </li>`,
            )}
          </ul>`
        : html`<div class="wfg-empty-note">No executions yet.</div>`}
    </div>
  `;
}

// ── Editor ──

function field(label: string, control: TemplateResult, hint?: string) {
  return html`<label class="wfg-field"><span class="wfg-label">${label}</span>${control}${hint ? html`<span class="wft-help">${hint}</span>` : nothing}</label>`;
}

function textInput(value: string, onInput: (v: string) => void, opts: { placeholder?: string; mono?: boolean; type?: string; list?: string } = {}) {
  return html`<input class="wfg-input ${opts.mono ? "wfg-input--mono" : ""}" type=${opts.type ?? "text"} list=${opts.list ?? ""}
    placeholder=${opts.placeholder ?? ""} .value=${value}
    @input=${(e: Event) => onInput((e.target as HTMLInputElement).value)} />`;
}

function select(value: string, options: Array<[string, string]>, onChange: (v: string) => void) {
  return html`<select class="wfg-input wfg-select" .value=${value} @change=${(e: Event) => onChange((e.target as HTMLSelectElement).value)}>
    ${options.map(([v, l]) => html`<option value=${v} ?selected=${v === value}>${l}</option>`)}
  </select>`;
}

function renderEditor(d: Draft, state: AppViewState, client: GatewayBrowserClient, workflowId: string, saved?: TriggerView) {
  const upd = () => state.requestUpdate?.();
  const setCfg = (k: string, v: unknown) => {
    d.config[k] = v;
    upd();
  };
  return html`
    <div class="wft-editor">
      <div class="wft-grid">
        ${field("Name", textInput(d.name, (v) => { d.name = v; upd(); }, { placeholder: TYPE_META[d.type].label }))}
        <label class="wft-toggle">
          <input type="checkbox" .checked=${d.enabled} @change=${(e: Event) => { d.enabled = (e.target as HTMLInputElement).checked; upd(); }} />
          <span>Enabled</span>
        </label>
      </div>
      ${d.type === "webhook" ? renderWebhookForm(d, state, client, saved, setCfg) : nothing}
      ${d.type === "schedule" ? renderScheduleForm(d, setCfg) : nothing}
      ${d.type === "poll" ? renderPollForm(d, state, client, saved, setCfg) : nothing}
      ${d.type === "app_event" ? renderAppEventForm(d, setCfg) : nothing}
      ${d.type === "manual" ? renderManualForm(d, upd) : nothing}
      ${renderConditionBuilder(d, state, client)}
      ${renderRateForm(d, upd)}
      <div class="wft-editor__foot">
        <button class="wfg-btn wfg-btn--ghost" @click=${() => { ts.draft = null; upd(); }}>Cancel</button>
        <button class="wfg-btn wfg-btn--primary" ?disabled=${ts.saving} @click=${() => void saveDraft(state, client, workflowId)}>
          ${icon("save")} ${ts.saving ? "Saving…" : d.id ? "Save trigger" : "Create trigger"}
        </button>
      </div>
    </div>
  `;
}

function copy(text: string) {
  void navigator.clipboard?.writeText(text).catch(() => undefined);
  ts.notice = "Copied to clipboard.";
}

function renderWebhookForm(d: Draft, state: AppViewState, client: GatewayBrowserClient, saved: TriggerView | undefined, setCfg: (k: string, v: unknown) => void) {
  const upd = () => state.requestUpdate?.();
  const url = saved?.webhookPath ? `${gatewayHttpOrigin()}${saved.webhookPath}` : null;
  const secret = saved ? ts.revealed[saved.id] : undefined;
  const cap = saved && ts.capture?.triggerId === saved.id ? ts.capture : null;
  const tokenHeader = d.config.tokenHeader || "x-webhook-token";
  const sigHeader = d.config.signatureHeader || "x-signature-256";
  return html`
    <div class="wft-block">
      <div class="wft-block__k">${icon("link")} Webhook URL</div>
      ${url
        ? html`<div class="wft-copyrow" data-testid="wf-webhook-url">
              <code class="wft-mono">${url}</code>
              <button class="wfg-btn wfg-btn--icon" title="Copy URL" aria-label="Copy URL" @click=${() => { copy(url); upd(); }}>${icon("copy")}</button>
            </div>
            ${d.config.auth !== "none"
              ? html`<div class="wft-copyrow">
                  <span class="wfg-label">Secret</span>
                  <code class="wft-mono">${secret ?? saved?.secretPreview ?? "not set"}</code>
                  ${secret
                    ? html`<button class="wfg-btn wfg-btn--icon" title="Copy secret" aria-label="Copy secret" @click=${() => { copy(secret); upd(); }}>${icon("copy")}</button>
                        <button class="wfg-btn wfg-btn--icon" title="Hide" aria-label="Hide secret" @click=${() => { delete ts.revealed[saved!.id]; upd(); }}>${icon("eyeOff")}</button>`
                    : html`<button class="wfg-btn" @click=${async () => {
                        const r = await call(state, () => client.request("workflows.triggers.secret.reveal", { triggerId: saved!.id }) as Promise<{ secret: string }>);
                        if (r) ts.revealed[saved!.id] = r.secret;
                        upd();
                      }}>${icon("eye")} Reveal</button>`}
                  <button class="wfg-btn" title="Generate a new secret (the old one stops working)" @click=${async () => {
                    if (!confirm("Rotate the secret? Callers using the old one will be rejected.")) return;
                    const r = await call(state, () => client.request("workflows.triggers.secret.rotate", { triggerId: saved!.id }) as Promise<{ secret: string }>);
                    if (r) { ts.revealed[saved!.id] = r.secret; ts.notice = "Secret rotated."; }
                    upd();
                  }}>${icon("refresh")} Rotate</button>
                </div>`
              : nothing}
            <pre class="wft-curl">${d.config.auth === "hmac"
              ? `BODY='{"email":"ada@example.com"}'\nSIG=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$SECRET" | cut -d' ' -f2)\ncurl -X POST '${url}' -H 'content-type: application/json' -H "${sigHeader}: sha256=$SIG" -d "$BODY"`
              : `curl -X POST '${url}' -H 'content-type: application/json'${d.config.auth === "token" ? ` -H '${tokenHeader}: $SECRET'` : ""} -d '{"email":"ada@example.com"}'`}</pre>`
        : html`<div class="wfg-hint">Save the trigger to get its URL${d.config.auth !== "none" ? " and secret" : ""}.</div>`}
    </div>
    <div class="wft-grid">
      ${field("Authentication", select(d.config.auth, [["token", "Secret token header"], ["hmac", "HMAC SHA-256 signature"], ["none", "None (anyone with the URL)"]], (v) => setCfg("auth", v)))}
      ${d.config.auth === "token" ? field("Token header", textInput(d.config.tokenHeader ?? "", (v) => setCfg("tokenHeader", v), { placeholder: "x-webhook-token", mono: true }), "Authorization: Bearer also works") : nothing}
      ${d.config.auth === "hmac" ? field("Signature header", textInput(d.config.signatureHeader ?? "", (v) => setCfg("signatureHeader", v), { placeholder: "x-signature-256", mono: true }), "sha256=<hex> of the raw body") : nothing}
      ${field("Response", select(d.config.responseMode, [["immediate", "Respond 202 with runId"], ["wait", "Wait for the workflow result"]], (v) => setCfg("responseMode", v)))}
      ${d.config.responseMode === "wait" ? field("Wait timeout (s)", textInput(String(d.config.responseTimeoutSeconds ?? 30), (v) => setCfg("responseTimeoutSeconds", Number(v)), { type: "number" })) : nothing}
      ${field("Requests / minute", textInput(String(d.config.rateLimitPerMinute ?? 60), (v) => setCfg("rateLimitPerMinute", Number(v)), { type: "number" }))}
    </div>
    ${saved
      ? html`<div class="wft-block wft-capture" data-testid="wf-webhook-capture">
          <div class="wft-block__k">${icon("radio")} Test event</div>
          <div class="wft-capture__row">
            ${cap?.listening
              ? html`<span class="wft-listen"><i></i>Listening for the next request…</span>
                  <button class="wfg-btn" @click=${async () => { stopCapturePolling(); await call(state, () => client.request("workflows.triggers.capture.stop", { triggerId: saved.id })); ts.capture = null; upd(); }}>${icon("stop")} Stop</button>`
              : html`<button class="wfg-btn" @click=${() => void startCapture(state, client, saved.id)}>${icon("radio")} Listen for test event</button>
                  <span class="wfg-hint">The next call to the URL is captured here instead of running the workflow.</span>`}
          </div>
          ${cap?.payload ? renderPayloadInspector(cap.payload, d, upd) : nothing}
        </div>`
      : nothing}
  `;
}

function renderPayloadInspector(payload: Record<string, unknown>, d: Draft, upd: () => void) {
  const paths = flattenPaths(payload).filter((p) => !p.startsWith("headers."));
  return html`
    <div class="wft-payload">
      <div class="wfg-label">Captured payload — click a field to add a condition</div>
      <div class="wft-fields">
        ${paths.slice(0, 40).map(
          (p) => html`<button class="wft-fieldchip" @click=${() => {
            d.conditions.rules.push({ field: p, op: "equals", value: String(readPath(payload, p) ?? "") });
            upd();
          }}>${icon("plus")} ${p}</button>`,
        )}
      </div>
      <pre class="wft-json">${JSON.stringify(orderedPayload(payload), null, 2)}</pre>
    </div>
  `;
}

/** Body first, headers last: the part people build conditions on is on top. */
function orderedPayload(p: Record<string, unknown>): Record<string, unknown> {
  const { body, query, method, path, headers, ...rest } = p;
  return { body, query, method, path, ...rest, headers };
}

function readPath(obj: unknown, path: string): unknown {
  let cur: any = obj;
  for (const seg of path.replace(/\[(\d+)\]/g, ".$1").split(".")) {
    if (cur == null || typeof cur !== "object" || !Object.prototype.hasOwnProperty.call(cur, seg)) return undefined;
    cur = cur[seg];
  }
  return cur;
}

function renderScheduleForm(d: Draft, setCfg: (k: string, v: unknown) => void) {
  return html`
    <div class="wft-grid">
      ${field("Mode", select(d.config.mode, [["cron", "Cron expression"], ["interval", "Fixed interval"]], (v) => setCfg("mode", v)))}
      ${d.config.mode === "cron"
        ? field("Cron", textInput(d.config.cron ?? "", (v) => setCfg("cron", v), { placeholder: "0 9 * * 1-5", mono: true }), "min hour day month weekday")
        : field("Every (seconds)", textInput(String(d.config.intervalSeconds ?? 3600), (v) => setCfg("intervalSeconds", Number(v)), { type: "number" }), "minimum 60")}
      ${field("Timezone", textInput(d.config.timezone ?? "", (v) => setCfg("timezone", v), { placeholder: "Asia/Bangkok", mono: true }))}
    </div>
  `;
}

function renderPollForm(d: Draft, state: AppViewState, client: GatewayBrowserClient, saved: TriggerView | undefined, setCfg: (k: string, v: unknown) => void) {
  const upd = () => state.requestUpdate?.();
  const pt = ts.pollTest;
  return html`
    <div class="wft-grid">
      ${field("Method", select(d.config.method, [["GET", "GET"], ["POST", "POST"]], (v) => setCfg("method", v)))}
      <div class="wft-span2">${field("URL", textInput(d.config.url ?? "", (v) => setCfg("url", v), { placeholder: "https://api.example.com/items", mono: true }))}</div>
      ${field("Every (seconds)", textInput(String(d.config.intervalSeconds ?? 300), (v) => setCfg("intervalSeconds", Number(v)), { type: "number" }), "minimum 60")}
      ${field("Auth", select(d.config.auth, [["none", "None"], ["bearer", "Bearer token"], ["api_key_header", "API key header"], ["api_key_query", "API key query param"], ["basic", "Basic auth"]], (v) => setCfg("auth", v)))}
      ${d.config.auth === "api_key_header" || d.config.auth === "api_key_query"
        ? field(d.config.auth === "api_key_header" ? "Header name" : "Query param", textInput(d.config.authName ?? "", (v) => setCfg("authName", v), { placeholder: d.config.auth === "api_key_header" ? "x-api-key" : "api_key", mono: true }))
        : nothing}
      ${d.config.auth === "basic" ? field("Username", textInput(d.config.username ?? "", (v) => setCfg("username", v))) : nothing}
      ${d.config.auth !== "none"
        ? field(
            "Credential",
            textInput(d.secret, (v) => { d.secret = v; upd(); }, { type: "password", placeholder: saved?.hasSecret ? `stored (${saved.secretPreview}) — leave blank to keep` : "stored encrypted in the vault" }),
            "Never saved in the workflow file",
          )
        : nothing}
      ${field("Items path", textInput(d.config.itemsPath ?? "", (v) => setCfg("itemsPath", v), { placeholder: "data.results", mono: true }), "blank = response root")}
      ${field("Only new items by", select(d.config.dedupe, [["id", "ID field"], ["hash", "Hash of the item"]], (v) => setCfg("dedupe", v)))}
      ${d.config.dedupe === "id" ? field("ID field", textInput(d.config.idField ?? "id", (v) => setCfg("idField", v), { mono: true })) : nothing}
      ${field("Fire", select(d.config.fireMode, [["per_item", "One run per new item"], ["batch", "One run with all new items"]], (v) => setCfg("fireMode", v)))}
    </div>
    <details class="wft-more">
      <summary>Headers and body</summary>
      <div class="wft-grid">
        <div class="wft-span2">${field("Headers (one per line, Name: value)", html`<textarea class="wfg-input wfg-input--mono" rows="3" .value=${d.headersText} @input=${(e: Event) => { d.headersText = (e.target as HTMLTextAreaElement).value; upd(); }}></textarea>`, "Credentials go in Auth, not here")}</div>
        ${d.config.method === "POST" ? html`<div class="wft-span2">${field("Body", html`<textarea class="wfg-input wfg-input--mono" rows="3" .value=${d.config.body ?? ""} @input=${(e: Event) => setCfg("body", (e.target as HTMLTextAreaElement).value)}></textarea>`)}</div>` : nothing}
      </div>
    </details>
    <div class="wft-block" data-testid="wf-poll-test">
      <div class="wft-capture__row">
        <button class="wfg-btn" ?disabled=${pt?.loading} @click=${async () => {
          ts.pollTest = { loading: true, result: null, error: null };
          upd();
          try {
            const cfg = draftToTrigger(d).config as Record<string, unknown>;
            if (d.secret) {
              ts.pollTest = { loading: false, result: null, error: "Save the trigger first so the credential is stored in the vault, then test." };
            } else {
              const res = (await client.request("workflows.triggers.poll.test", { config: cfg, triggerId: d.id })) as PollTestResult;
              ts.pollTest = { loading: false, result: res, error: null };
            }
          } catch (e) {
            ts.pollTest = { loading: false, result: null, error: errMsg(e) };
          }
          upd();
        }}>${icon("send")} ${pt?.loading ? "Requesting…" : "Test request"}</button>
        <span class="wfg-hint">Runs the request once. Nothing fires and nothing is marked as seen.</span>
      </div>
      ${pt?.error ? html`<div class="wfg-callout wfg-callout--bad">${pt.error}</div>` : nothing}
      ${pt?.result
        ? html`<div class="wft-polltest">
            <div class="wft-polltest__stats">
              <span class="wfg-chip" data-s=${pt.result.ok ? "completed" : "failed"}><i class="wfg-chip__dot"></i>HTTP ${pt.result.status}</span>
              <span><strong>${pt.result.itemCount}</strong> items extracted</span>
              <span><strong>${pt.result.newItemCount}</strong> would be new</span>
              <code class="wft-mono">${pt.result.request.method} ${pt.result.request.url}</code>
            </div>
            <div class="wfg-label">Extracted items</div>
            <pre class="wft-json">${JSON.stringify(pt.result.items.slice(0, 5), null, 2)}</pre>
          </div>`
        : nothing}
    </div>
  `;
}

function renderAppEventForm(d: Draft, setCfg: (k: string, v: unknown) => void) {
  const ev = ts.appEvents.find((e) => e.type === d.config.event);
  return html`
    <div class="wft-grid">
      <div class="wft-span2">${field("Event", select(d.config.event, ts.appEvents.map((e) => [e.type, e.label] as [string, string]), (v) => setCfg("event", v)))}</div>
    </div>
    ${ev
      ? html`<div class="wft-block"><div class="wfg-hint">${ev.description}</div><pre class="wft-json">${JSON.stringify(ev.sample, null, 2)}</pre></div>`
      : nothing}
  `;
}

function renderManualForm(d: Draft, upd: () => void) {
  return html`${field(
    "Test payload (JSON)",
    html`<textarea class="wfg-input wfg-input--mono" rows="4" placeholder='{"body": {"email": "ada@example.com"}}' .value=${d.testPayloadText}
      @input=${(e: Event) => { d.testPayloadText = (e.target as HTMLTextAreaElement).value; upd(); }}></textarea>`,
    "Used by Run now",
  )}`;
}

function isGroup(n: Rule | Group): n is Group {
  return Array.isArray((n as Group).rules);
}

function renderGroup(g: Group, d: Draft, upd: () => void, depth: number, onRemove?: () => void): TemplateResult {
  return html`
    <div class="wft-group" data-depth=${depth}>
      <div class="wft-group__head">
        <div class="wft-seg" role="group" aria-label="Combine rules">
          <button aria-pressed=${g.combinator === "and"} @click=${() => { g.combinator = "and"; upd(); }}>ALL (AND)</button>
          <button aria-pressed=${g.combinator === "or"} @click=${() => { g.combinator = "or"; upd(); }}>ANY (OR)</button>
        </div>
        <label class="wft-toggle wft-toggle--sm"><input type="checkbox" .checked=${!!g.not} @change=${(e: Event) => { g.not = (e.target as HTMLInputElement).checked || undefined; upd(); }} /><span>NOT</span></label>
        <span class="wfg-spacer"></span>
        ${onRemove ? html`<button class="wfg-btn wfg-btn--icon wfg-btn--ghost" aria-label="Remove group" @click=${onRemove}>${icon("x")}</button>` : nothing}
      </div>
      ${g.rules.map((r, i) =>
        isGroup(r)
          ? renderGroup(r, d, upd, depth + 1, () => { g.rules.splice(i, 1); upd(); })
          : renderRule(r, upd, () => { g.rules.splice(i, 1); upd(); }),
      )}
      <div class="wft-group__add">
        <button class="wfg-btn wfg-btn--ghost" @click=${() => { g.rules.push({ field: "body.", op: "equals", value: "" }); upd(); }}>${icon("plus")} Rule</button>
        ${depth < 2 ? html`<button class="wfg-btn wfg-btn--ghost" @click=${() => { g.rules.push({ combinator: "or", rules: [] }); upd(); }}>${icon("plus")} Group</button>` : nothing}
      </div>
    </div>
  `;
}

function renderRule(r: Rule, upd: () => void, onRemove: () => void) {
  const unary = OPS.find((o) => o.v === r.op)?.unary;
  return html`
    <div class="wft-rule">
      <input class="wfg-input wfg-input--mono" list="wft-paths" placeholder="body.email" .value=${r.field}
        @input=${(e: Event) => { r.field = (e.target as HTMLInputElement).value; upd(); }} aria-label="Field path" />
      <select class="wfg-input wfg-select" .value=${r.op} aria-label="Operator" @change=${(e: Event) => { r.op = (e.target as HTMLSelectElement).value as Op; upd(); }}>
        ${OPS.map((o) => html`<option value=${o.v} ?selected=${o.v === r.op}>${o.label}</option>`)}
      </select>
      ${unary
        ? html`<span class="wft-rule__na">—</span>`
        : html`<input class="wfg-input" placeholder="value" .value=${r.value == null ? "" : String(r.value)} aria-label="Value"
            @input=${(e: Event) => {
              const v = (e.target as HTMLInputElement).value;
              r.value = v !== "" && /^-?\d+(\.\d+)?$/.test(v) && ["gt", "gte", "lt", "lte"].includes(r.op) ? Number(v) : v;
              upd();
            }} />`}
      <button class="wfg-btn wfg-btn--icon wfg-btn--ghost" aria-label="Remove rule" @click=${onRemove}>${icon("x")}</button>
    </div>
  `;
}

function renderConditionBuilder(d: Draft, state: AppViewState, client: GatewayBrowserClient) {
  const upd = () => state.requestUpdate?.();
  const sample = samplePayloadFor(d);
  const paths = sample ? flattenPaths(sample) : [];
  return html`
    <div class="wft-block" data-testid="wf-condition-builder">
      <div class="wft-block__k">${icon("filter")} Conditions <span class="wfg-hint">Only fire when the payload matches</span></div>
      <datalist id="wft-paths">${paths.map((p) => html`<option value=${p}></option>`)}</datalist>
      ${renderGroup(d.conditions, d, upd, 0)}
      ${field(
        "Advanced expression (optional)",
        textInput(d.expression, (v) => { d.expression = v; upd(); }, { placeholder: 'body.amount > 100 && body.currency == "USD"', mono: true }),
        "Safe expression: == != > < >= <= && || ! contains matches startsWith in, len() lower() exists(). No code is executed.",
      )}
      <div class="wft-capture__row">
        <button class="wfg-btn" ?disabled=${!sample} title=${sample ? "Evaluate against the captured / sample payload" : "Capture a test event or run a poll test first"}
          @click=${async () => {
            const r = await call(state, () =>
              client.request("workflows.triggers.filter.test", { filter: { conditions: d.conditions, expression: d.expression || undefined }, payload: sample }) as Promise<{ pass: boolean; reason?: string }>,
            );
            ts.filterTest = r ?? null;
            upd();
          }}>${icon("checkCircle")} Test conditions</button>
        ${ts.filterTest
          ? html`<span class="wfg-chip" data-s=${ts.filterTest.pass ? "completed" : "failed"}><i class="wfg-chip__dot"></i>${ts.filterTest.pass ? "Would fire" : `Would not fire: ${ts.filterTest.reason ?? ""}`}</span>`
          : sample
            ? html`<span class="wfg-hint">Against ${ts.capture?.payload && ts.capture.triggerId === d.id ? "the captured event" : "the sample payload"}</span>`
            : nothing}
      </div>
    </div>
  `;
}

function renderRateForm(d: Draft, upd: () => void) {
  return html`
    <details class="wft-more" ?open=${!!(d.throttleSeconds || d.debounceSeconds || d.dedupeKey)}>
      <summary>Throttle, debounce and dedupe</summary>
      <div class="wft-grid">
        ${field("At most once per (s)", textInput(d.throttleSeconds, (v) => { d.throttleSeconds = v; upd(); }, { type: "number", placeholder: "off" }), "Throttle: extra events are dropped")}
        ${field("Debounce (s)", textInput(d.debounceSeconds, (v) => { d.debounceSeconds = v; upd(); }, { type: "number", placeholder: "off" }), "Wait for quiet, then fire once with the last event")}
        ${field("Dedupe key", textInput(d.dedupeKey, (v) => { d.dedupeKey = v; upd(); }, { placeholder: "{{body.id}}", mono: true }), "Same key within 24h fires once")}
      </div>
    </details>
  `;
}

/** Icon + label for the gallery card's trigger badge. */
export function primaryTriggerBadge(triggers: Array<{ type: string; enabled?: boolean }> | undefined): { icon: IconName; label: string } | null {
  const t = triggers?.find((x) => x.enabled !== false) ?? triggers?.[0];
  if (!t) return null;
  const meta = TYPE_META[t.type as TriggerType];
  if (!meta) return null;
  const n = triggers!.length;
  return { icon: meta.icon, label: n > 1 ? `${meta.label} + ${n - 1} more` : `${meta.label} trigger` };
}
