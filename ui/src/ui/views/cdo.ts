/**
 * Chief Development Officer page (/cdo): the completion ledger (requests with
 * acceptance criteria + evidence), monitors (uptime, TLS, key pages, latency,
 * incidents), the client registry and the daily brief. Backed by cdo.* RPCs
 * (src/gateway/server-methods/cdo.ts). Work-glass styling in ./work-glass/cdo.css.
 */

import { html, nothing } from "lit";
import type { AppViewState } from "../app-view-state";
import type { GatewayBrowserClient } from "../gateway";
import { agentContactSessionKey } from "../chat/agent-contacts-store";
import { webchatPathForKey } from "../chat/chat-sessions";
import { icon } from "../icons";
import { inferBasePathFromPathname } from "../navigation";
import { wgAurora, wgEmpty, wgHero, wgStat } from "./work-glass";
import "./work-glass/cdo.css";

type Criterion = { id: string; text: string; check?: string; met: boolean; evidenceIds: string[] };
type Evidence = { id: string; kind: string; summary: string; ref?: string; ok: boolean; at: number };
type Request = {
  id: string;
  title: string;
  ask: string;
  status: string;
  priority: string;
  criteria: Criterion[];
  evidence: Evidence[];
  runs: Array<{ runId: string; label?: string; lastState?: string }>;
  blockers: Array<{ id: string; question: string; answeredAt?: number }>;
  monitorIds: string[];
  kanbanTaskId?: string;
  updatedAt: number;
};
type CheckSummary = { at: number; ok: boolean; state: string; status?: number; latencyMs?: number };
type Monitor = {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  test?: boolean;
  state: string;
  intervalSec: number;
  keyPages: Array<{ path: string; mustContain?: string }>;
  lastCheckAt?: number;
  lastResult?: { reasons: string[]; main: { status?: number; latencyMs?: number; error?: string } };
  sslExpiresAt?: number;
  openIncidentId?: string;
  history: CheckSummary[];
  remediation: Array<{ kind: string }>;
};
type Incident = {
  id: string;
  monitorName: string;
  severity: string;
  openedAt: number;
  resolvedAt?: number;
  test?: boolean;
  remediations: Array<{ kind: string; ok: boolean; detail: string }>;
};
type Client = {
  id: string;
  name: string;
  kind: string;
  sites: Array<{ url: string; label?: string; hosting?: string }>;
  repos: Array<{ path?: string; remote?: string; label?: string }>;
  hosting: Array<{ provider: string; ref: string }>;
  contacts: Array<{ name: string; role?: string }>;
};

const state = {
  loaded: false,
  loading: false,
  error: null as string | null,
  missing: false,
  requests: [] as Request[],
  monitors: [] as Monitor[],
  incidents: [] as Incident[],
  clients: [] as Client[],
  brief: "" as string,
  lastBriefAt: null as number | null,
  busy: "" as string,
  notice: "" as string,
  section: "requests" as "requests" | "monitors" | "clients" | "brief",
  openRequest: null as string | null,
  draft: { title: "", ask: "", criteria: "" },
  monDraft: { url: "", name: "", pages: "" },
  showNewRequest: false,
  showNewMonitor: false,
  /** Sections whose RPC has answered (empty states only after that). */
  got: { monitors: false, clients: false, brief: false },
};

/** Open the CDO's contact chat (same path the sidebar contacts use). */
function openCdoChat(): void {
  const key = agentContactSessionKey("cdo");
  const base = inferBasePathFromPathname(window.location.pathname);
  window.history.pushState({}, "", webchatPathForKey(key, base));
  window.dispatchEvent(new PopStateEvent("popstate"));
  window.dispatchEvent(new CustomEvent("infinibot:webchat-new", { detail: { key } }));
}

function rerender(app: AppViewState) {
  app.requestUpdate?.();
}

async function load(app: AppViewState, client: GatewayBrowserClient) {
  state.loading = true;
  state.error = null;
  rerender(app);
  // Each section loads on its own so one slow call never blanks the page.
  const part = async <T,>(method: string, params: Record<string, unknown>, apply: (r: T) => void) => {
    try {
      apply((await client.request(method, params)) as T);
      state.missing = false;
    } catch (e) {
      const msg = String(e);
      // An older gateway without cdo.* (UI shipped before the restart).
      if (/unknown method|not found|INVALID_REQUEST.*cdo\./i.test(msg)) state.missing = true;
      state.error = msg;
    } finally {
      rerender(app);
    }
  };
  await Promise.all([
    part<{ requests?: Request[] }>("cdo.requests.list", { limit: 200 }, (r) => {
      state.requests = r?.requests ?? [];
      state.loaded = true;
    }),
    part<{ monitors?: Monitor[] }>("cdo.monitors.list", { historyLimit: 60 }, (r) => ((state.monitors = r?.monitors ?? []), (state.got.monitors = true))),
    part<{ incidents?: Incident[] }>("cdo.incidents.list", { limit: 20 }, (r) => (state.incidents = r?.incidents ?? [])),
    part<{ clients?: Client[] }>("cdo.clients.list", {}, (r) => ((state.clients = r?.clients ?? []), (state.got.clients = true))),
    part<{ preview?: string; last?: { at: number } | null }>("cdo.brief.get", {}, (r) => {
      state.brief = r?.preview ?? "";
      state.got.brief = true;
      state.lastBriefAt = r?.last?.at ?? null;
    }),
  ]);
  state.loaded = true;
  state.loading = false;
  rerender(app);
}

async function act(
  app: AppViewState,
  client: GatewayBrowserClient,
  key: string,
  method: string,
  params: Record<string, unknown>,
  done?: string,
) {
  state.busy = key;
  state.notice = "";
  rerender(app);
  try {
    await client.request(method, params);
    if (done) state.notice = done;
    await load(app, client);
  } catch (e) {
    state.notice = String(e).replace(/^Error:\s*/, "");
  } finally {
    state.busy = "";
    rerender(app);
  }
}

function ago(ms?: number | null): string {
  if (!ms) return "never";
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86_400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86_400)}d ago`;
}

function uptime(m: Monitor): string {
  const day = m.history.filter((h) => h.at >= Date.now() - 86_400_000);
  if (!day.length) return "—";
  return `${Math.round((day.filter((h) => h.ok).length / day.length) * 1000) / 10}%`;
}

const STATUS_LABEL: Record<string, string> = {
  accepted: "Accepted",
  in_progress: "In progress",
  verifying: "Verifying",
  blocked: "Waiting on you",
  monitoring: "Monitoring",
  done: "Done · proven",
  failed: "Failed",
  cancelled: "Cancelled",
};

function renderRequest(r: Request, app: AppViewState) {
  const proven = r.criteria.filter((c) => c.met && c.evidenceIds.length > 0).length;
  const open = state.openRequest === r.id;
  const blocker = r.blockers.find((b) => !b.answeredAt);
  return html`<div class="wg-card cdo-req ${open ? "is-open" : ""}" data-status=${r.status}>
    <button
      class="cdo-req__head"
      aria-expanded=${open ? "true" : "false"}
      @click=${() => {
        state.openRequest = open ? null : r.id;
        rerender(app);
      }}
    >
      <span class="cdo-pill cdo-pill--${r.status}">${STATUS_LABEL[r.status] ?? r.status}</span>
      <span class="cdo-req__title">${r.title}</span>
      <span class="cdo-req__proof">${proven}/${r.criteria.length} proven</span>
      <span class="cdo-req__when">${ago(r.updatedAt)}</span>
    </button>
    ${blocker ? html`<div class="cdo-req__blocker">${icon("alert")} ${blocker.question}</div>` : nothing}
    ${open
      ? html`<div class="cdo-req__body">
          <p class="cdo-req__ask">“${r.ask}”</p>
          <div class="cdo-sub">Acceptance criteria</div>
          <ul class="cdo-criteria">
            ${r.criteria.map(
              (c) => html`<li class=${c.met ? "is-met" : ""}>
                <span class="cdo-check">${c.met ? icon("check") : icon("circle")}</span>
                <span>${c.text}</span>
                ${c.check ? html`<span class="cdo-tag">${c.check}</span>` : nothing}
              </li>`,
            )}
          </ul>
          ${r.evidence.length
            ? html`<div class="cdo-sub">Evidence</div>
                <ul class="cdo-evidence">
                  ${r.evidence
                    .slice(-8)
                    .reverse()
                    .map(
                      (e) => html`<li class=${e.ok ? "" : "is-fail"}>
                        <span class="cdo-tag">${e.kind}</span>
                        <span>${e.summary}</span>
                        ${e.ref
                          ? /^https?:\/\//.test(e.ref)
                            ? html`<a href=${e.ref} target="_blank" rel="noopener">${e.ref}</a>`
                            : html`<code>${e.ref}</code>`
                          : nothing}
                      </li>`,
                    )}
                </ul>`
            : nothing}
          ${r.runs.length
            ? html`<div class="cdo-sub">Runs</div>
                <div class="cdo-runs">
                  ${r.runs.map(
                    (x) => html`<span class="cdo-tag">${x.label ?? x.runId.slice(0, 12)} · ${x.lastState ?? "?"}</span>`,
                  )}
                </div>`
            : nothing}
        </div>`
      : nothing}
  </div>`;
}

function renderMonitor(m: Monitor, app: AppViewState, client: GatewayBrowserClient) {
  const last = m.lastResult?.main;
  const tlsDays = m.sslExpiresAt ? Math.floor((m.sslExpiresAt - Date.now()) / 86_400_000) : null;
  const bars = m.history.slice(-48);
  return html`<div class="wg-card cdo-mon ${m.enabled ? "" : "is-paused"}" data-state=${m.enabled ? m.state : "paused"}>
    <div class="cdo-mon__top">
      <span class="cdo-dot cdo-dot--${m.enabled ? m.state : "paused"}" aria-hidden="true"></span>
      <div class="cdo-mon__name">
        <div>${m.name}${m.test ? html` <span class="cdo-tag">TEST</span>` : nothing}${m.enabled ? nothing : html` <span class="cdo-tag">Paused</span>`}</div>
        <a href=${m.url} target="_blank" rel="noopener">${m.url}</a>
      </div>
      <button
        class="g-btn g-btn--ghost"
        ?disabled=${state.busy === `check:${m.id}`}
        @click=${() => act(app, client, `check:${m.id}`, "cdo.monitors.check", { id: m.id }, `Checked ${m.name}`)}
      >
        ${icon("refresh")} ${state.busy === `check:${m.id}` ? "Checking…" : "Check now"}
      </button>
    </div>
    <div class="cdo-bars" role="img" aria-label="Last ${bars.length} checks">
      ${bars.map(
        (h) => html`<span class="cdo-bar cdo-bar--${h.state}" title="${new Date(h.at).toLocaleString()} · ${h.status ?? "no response"} · ${h.latencyMs ?? "?"} ms"></span>`,
      )}
    </div>
    <div class="cdo-mon__meta">
      <span><b>${m.enabled ? m.state.toUpperCase() : "PAUSED"}</b></span>
      <span>uptime 24h <b>${uptime(m)}</b></span>
      <span>${last?.status ? `HTTP ${last.status}` : (last?.error ?? "—")}${typeof last?.latencyMs === "number" ? ` · ${last.latencyMs} ms` : ""}</span>
      <span>TLS <b>${tlsDays === null ? "—" : `${tlsDays} d`}</b></span>
      <span>every ${Math.round(m.intervalSec / 60)} min · ${ago(m.lastCheckAt)}</span>
      <span>${m.keyPages.length} key page${m.keyPages.length === 1 ? "" : "s"}</span>
    </div>
    ${m.enabled && m.state !== "up" && m.lastResult?.reasons?.length
      ? html`<div class="cdo-mon__why">${m.lastResult.reasons.join(" · ")}</div>`
      : nothing}
  </div>`;
}

function renderNewRequest(app: AppViewState, client: GatewayBrowserClient) {
  const d = state.draft;
  return html`<form
    class="wg-surface cdo-form"
    @submit=${(e: Event) => {
      e.preventDefault();
      const criteria = d.criteria
        .split("\n")
        .map((x) => x.replace(/^[-*\s]+/, "").trim())
        .filter(Boolean);
      void act(app, client, "new-request", "cdo.requests.create", {
        title: d.title,
        ask: d.ask || d.title,
        criteria,
      }, "Request accepted — the CDO is tracking it").then(() => {
        state.draft = { title: "", ask: "", criteria: "" };
        state.showNewRequest = false;
        rerender(app);
      });
    }}
  >
    <label>Title<input class="g-input" required .value=${d.title} @input=${(e: Event) => (d.title = (e.target as HTMLInputElement).value)} placeholder="Keep the Acme site up and fast" /></label>
    <label>The request<textarea class="g-input" rows="2" .value=${d.ask} @input=${(e: Event) => (d.ask = (e.target as HTMLTextAreaElement).value)} placeholder="Make sure our client's website is up and running smoothly"></textarea></label>
    <label>Acceptance criteria (one per line)<textarea class="g-input" rows="3" .value=${d.criteria} @input=${(e: Event) => (d.criteria = (e.target as HTMLTextAreaElement).value)} placeholder="Homepage returns 200 in under 2 s&#10;Checkout page renders (screenshot)"></textarea></label>
    <div class="cdo-form__actions">
      <button class="g-btn g-btn--primary" type="submit" ?disabled=${state.busy === "new-request"}>${icon("check")} Accept request</button>
      <button class="g-btn g-btn--ghost" type="button" @click=${() => ((state.showNewRequest = false), rerender(app))}>Cancel</button>
    </div>
  </form>`;
}

function renderNewMonitor(app: AppViewState, client: GatewayBrowserClient) {
  const d = state.monDraft;
  return html`<form
    class="wg-surface cdo-form"
    @submit=${(e: Event) => {
      e.preventDefault();
      const keyPages = d.pages
        .split(/[\n,]/)
        .map((x) => x.trim())
        .filter(Boolean)
        .map((p) => ({ path: p }));
      void act(app, client, "new-monitor", "cdo.monitors.add", {
        url: d.url,
        ...(d.name ? { name: d.name } : {}),
        keyPages,
      }, "Monitor added and checked").then(() => {
        state.monDraft = { url: "", name: "", pages: "" };
        state.showNewMonitor = false;
        rerender(app);
      });
    }}
  >
    <label>Site URL<input class="g-input" required .value=${d.url} @input=${(e: Event) => (d.url = (e.target as HTMLInputElement).value)} placeholder="https://example.com" /></label>
    <label>Name<input class="g-input" .value=${d.name} @input=${(e: Event) => (d.name = (e.target as HTMLInputElement).value)} placeholder="Acme storefront" /></label>
    <label>Key pages (paths, comma or one per line)<input class="g-input" .value=${d.pages} @input=${(e: Event) => (d.pages = (e.target as HTMLInputElement).value)} placeholder="/pricing, /login" /></label>
    <div class="cdo-form__actions">
      <button class="g-btn g-btn--primary" type="submit" ?disabled=${state.busy === "new-monitor"}>${icon("plus")} Start monitoring</button>
      <button class="g-btn g-btn--ghost" type="button" @click=${() => ((state.showNewMonitor = false), rerender(app))}>Cancel</button>
    </div>
  </form>`;
}

export function renderCdo(app: AppViewState, client: GatewayBrowserClient) {
  if (!state.loaded && !state.loading) void load(app, client);

  const open = state.requests.filter((r) => ["accepted", "in_progress", "verifying", "blocked"].includes(r.status));
  const proven = state.requests.filter((r) => r.status === "done" || r.status === "monitoring");
  const waiting = state.requests.filter((r) => r.status === "blocked");
  const prod = state.monitors.filter((m) => !m.test);
  const up = prod.filter((m) => m.state === "up").length;
  const openIncidents = state.incidents.filter((i) => !i.resolvedAt);

  const tabs: Array<[typeof state.section, string, number]> = [
    ["requests", "Requests", state.requests.length],
    ["monitors", "Monitors", state.monitors.length],
    ["clients", "Clients", state.clients.length],
    ["brief", "Daily brief", 0],
  ];

  return html`<div class="wg-page cdo">
    ${wgAurora()}
    ${wgHero({
      eyebrow: "Engineering · Chief Development Officer",
      title: html`Chief Development <span class="wg-gold">Officer</span>`,
      sub: "Hand it a request. It does the work, proves it with evidence, keeps it monitored and fixes problems itself.",
      actions: html`<button class="g-btn g-btn--ghost" @click=${() => openCdoChat()}>${icon("messageSquare")} Chat with the CDO</button>
        <button class="g-btn g-btn--primary" @click=${() => ((state.showNewRequest = !state.showNewRequest), (state.section = "requests"), rerender(app))}>${icon("plus")} New request</button>`,
    })}

    ${state.missing
      ? html`<div class="wg-surface cdo-note">The gateway hasn't loaded the CDO yet — it starts after the next InfiniBot update/restart.</div>`
      : nothing}

    <div class="wg-stats">
      ${wgStat("Open requests", open.length, waiting.length ? `${waiting.length} waiting on you` : "being worked")}
      ${wgStat("Done · proven", proven.length, "every criterion has evidence")}
      ${wgStat("Monitored", prod.length ? `${up}/${prod.length} up` : "0", openIncidents.length ? `${openIncidents.length} open incident(s)` : "no open incidents")}
      ${wgStat("Clients", state.clients.length, "sites · repos · hosting")}
    </div>

    ${state.notice ? html`<div class="wg-surface cdo-note" role="status">${state.notice}</div>` : nothing}

    <nav class="cdo-tabs" role="tablist">
      ${tabs.map(
        ([id, label, n]) => html`<button
          role="tab"
          aria-selected=${state.section === id ? "true" : "false"}
          class="cdo-tab ${state.section === id ? "is-active" : ""}"
          @click=${() => ((state.section = id), rerender(app))}
        >${label}${n ? html` <span class="cdo-count">${n}</span>` : nothing}</button>`,
      )}
    </nav>

    ${state.section === "requests"
      ? html`${state.showNewRequest ? renderNewRequest(app, client) : nothing}
          ${state.requests.length
            ? html`<div class="cdo-list">${state.requests.map((r) => renderRequest(r, app))}</div>`
            : state.loaded
              ? wgEmpty({
                  icon: icon("briefcase"),
                  title: "No requests yet",
                  body: "Ask the CDO in chat — “make sure our client's website is up and running smoothly” — or add one here.",
                })
              : html`<div class="wg-surface cdo-note" role="status">Loading the CDO ledger…</div>`}`
      : nothing}

    ${state.section === "monitors"
      ? html`<div class="cdo-row-actions">
            <button class="g-btn g-btn--primary" @click=${() => ((state.showNewMonitor = !state.showNewMonitor), rerender(app))}>${icon("plus")} Add monitor</button>
          </div>
          ${state.showNewMonitor ? renderNewMonitor(app, client) : nothing}
          ${state.monitors.length
            ? html`<div class="cdo-grid">${state.monitors.map((m) => renderMonitor(m, app, client))}</div>`
: !state.got.monitors
              ? html`<div class="wg-surface cdo-note" role="status">Loading monitors…</div>`
              : wgEmpty({ icon: icon("activity"), title: "Nothing monitored yet", body: "Add a site and the CDO checks uptime, TLS expiry, key pages and response time." })}
          ${state.incidents.length
            ? html`<div class="cdo-sub cdo-sub--section">Recent incidents</div>
                <div class="wg-surface cdo-incidents">
                  ${state.incidents.slice(0, 10).map(
                    (i) => html`<div class="cdo-incident">
                      <span class="cdo-dot cdo-dot--${i.resolvedAt ? "up" : i.severity}"></span>
                      <span>${i.test ? "TEST · " : ""}${i.monitorName} — ${i.severity}</span>
                      <span>${i.resolvedAt ? `resolved in ${Math.max(1, Math.round((i.resolvedAt - i.openedAt) / 60_000))} min` : "open"}</span>
                      <span>${i.remediations.at(-1)?.detail ?? ""}</span>
                      <span>${ago(i.openedAt)}</span>
                    </div>`,
                  )}
                </div>`
            : nothing}`
      : nothing}

    ${state.section === "clients"
      ? state.clients.length
        ? html`<div class="cdo-grid">
            ${state.clients.map(
              (c) => html`<div class="wg-card cdo-client">
                <div class="cdo-client__name">${c.name} <span class="cdo-tag">${c.kind}</span></div>
                ${c.sites.length ? html`<div class="cdo-client__row">${icon("globe")} ${c.sites.map((s) => html`<a href=${s.url} target="_blank" rel="noopener">${s.label ?? s.url}</a>`)}</div>` : nothing}
                ${c.repos.length ? html`<div class="cdo-client__row">${icon("folder")} ${c.repos.map((r) => html`<code>${r.label ?? r.path ?? r.remote}</code>`)}</div>` : nothing}
                ${c.hosting.length ? html`<div class="cdo-client__row">${icon("server")} ${c.hosting.map((h) => html`<span class="cdo-tag">${h.provider}: ${h.ref}</span>`)}</div>` : nothing}
                ${c.contacts.length ? html`<div class="cdo-client__row">${icon("users")} ${c.contacts.map((p) => p.name + (p.role ? ` (${p.role})` : "")).join(", ")}</div>` : nothing}
              </div>`,
            )}
          </div>`
        : !state.got.clients
          ? html`<div class="wg-surface cdo-note" role="status">Loading clients…</div>`
          : wgEmpty({ icon: icon("users"), title: "No clients yet", body: "The CDO fills this in as it learns your clients' sites, repos and hosting." })
      : nothing}

    ${state.section === "brief"
      ? html`<div class="wg-surface cdo-brief">
          <div class="cdo-row-actions">
            <span>Sent daily at the brief hour · last sent ${ago(state.lastBriefAt)}</span>
            <button class="g-btn g-btn--primary" ?disabled=${state.busy === "brief"} @click=${() => act(app, client, "brief", "cdo.brief.send", {}, "Brief sent to Telegram")}>${icon("send")} Send now</button>
          </div>
          <pre class="cdo-brief__text">${state.brief || (state.got.brief ? "No brief yet." : "Loading the brief…")}</pre>
        </div>`
      : nothing}

    ${state.error && !state.missing ? html`<div class="wg-surface cdo-note is-error">${state.error}</div>` : nothing}
  </div>`;
}
