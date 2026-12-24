/**
 * <ib-project-hero> — the top of a project page: the project thumbnail (upload /
 * link / regenerate / live screenshot / reset) beside the build panel.
 * <ib-project-build> — the build panel on its own (the Workspace view embeds it
 * in compact mode): the project's workspace (open / create in one click),
 * "Spawn coder" (tagged with the projectId), live runs, recent commits, preview.
 *
 * Data: directories.list (workspace binding), subagents.list (runs; matched by
 * projectId, the project's kanban tasks, or the workspace path), git.log
 * (commits). Thumbnails go through projects/project-thumb.ts.
 */
import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";

import type { GatewayBrowserClient } from "../gateway";
import { icons } from "../icons";
import {
  linkProjectThumbnail,
  projectThumbState,
  regenerateProjectThumbnail,
  renderProjectThumb,
  resetProjectThumbnail,
  uploadProjectThumbnail,
  type ThumbProject,
} from "./project-thumb";
import { findProjectWorkspace, spawnProjectCoder, type DirectoryEntry, type ProjectRef } from "./project-workspace";

export type HeroProject = ThumbProject & ProjectRef & { productUrl?: string; status?: string };

interface RunRow {
  runId: string;
  label?: string;
  task?: string;
  status: string;
  projectId?: string;
  kanbanTaskId?: string;
  workdir?: string;
  coderBackend?: string;
  createdAt?: number;
  endedAt?: number;
}

interface CommitRow {
  short: string;
  message: string;
  date: string;
  author?: string;
}

function ago(ts: number | string | undefined): string {
  const t = typeof ts === "string" ? Date.parse(ts) : ts;
  if (!t || Number.isNaN(t)) return "";
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

/** Runs spawned from a project's page/workspace (so they list at once, even on a gateway without run→project tagging). */
function rememberedRuns(projectId: string): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(`ib.project-runs.${projectId}`) ?? "[]") as string[]);
  } catch {
    return new Set();
  }
}
function rememberRun(projectId: string, runId: string) {
  try {
    const next = [runId, ...rememberedRuns(projectId)].slice(0, 50);
    localStorage.setItem(`ib.project-runs.${projectId}`, JSON.stringify(next));
  } catch {
    /* storage unavailable */
  }
}

const LIVE = new Set(["running", "starting", "in_progress", "pending", "queued", "working"]);

const shared = css`
  :host {
    --ph-gold: var(--g-primary, #d4af37);
    --ph-line: color-mix(in srgb, var(--ph-gold) 22%, transparent);
    --ph-surface: color-mix(in srgb, #0d0c0a 82%, transparent);
    font-family: var(--glass-font, var(--font-body, Inter, system-ui, sans-serif));
    color: var(--text, #ece6d6);
  }
  * { box-sizing: border-box; }
  button { font: inherit; }
  :is(button, a, textarea, input):focus-visible { outline: 2px solid var(--ph-gold); outline-offset: 2px; }
  .ph-btn {
    display: inline-flex; align-items: center; gap: 8px; height: 40px; padding: 0 16px;
    border-radius: 12px; border: 1px solid var(--ph-line); background: rgba(255, 255, 255, 0.03);
    color: inherit; font-size: 14px; font-weight: 600; cursor: pointer; white-space: nowrap;
    transition: border-color 0.15s, background 0.15s, transform 0.15s;
  }
  .ph-btn:hover { border-color: color-mix(in srgb, var(--ph-gold) 55%, transparent); background: color-mix(in srgb, var(--ph-gold) 8%, transparent); }
  .ph-btn:disabled { opacity: 0.45; cursor: default; }
  .ph-btn svg { width: 17px; height: 17px; }
  .ph-btn--gold {
    background: linear-gradient(180deg, #f1d98e 0%, #d4af37 55%, #b38d22 100%); color: #15110a; border-color: transparent;
    box-shadow: 0 6px 22px -10px rgba(212, 175, 55, 0.7), inset 0 1px 0 rgba(255, 255, 255, 0.45);
  }
  .ph-btn--gold:hover { transform: translateY(-1px); background: linear-gradient(180deg, #f6e3a6 0%, #dcb846 55%, #bb9427 100%); }
  .ph-label { font-size: 11.5px; letter-spacing: 0.14em; text-transform: uppercase; color: color-mix(in srgb, var(--ph-gold) 80%, #fff 0%); font-weight: 650; }
  .ph-muted { color: color-mix(in srgb, currentColor 72%, transparent); }
  .ph-dot { width: 7px; height: 7px; border-radius: 50%; background: #6b6b70; flex: 0 0 auto; }
  .ph-dot--live { background: var(--ph-gold); box-shadow: 0 0 0 3px color-mix(in srgb, var(--ph-gold) 22%, transparent); animation: ph-pulse 1.6s ease-in-out infinite; }
  .ph-dot--ok { background: #3fb67a; }
  .ph-dot--bad { background: #e0604f; }
  @keyframes ph-pulse { 50% { opacity: 0.45; } }
  .ph-list { display: flex; flex-direction: column; gap: 2px; margin: 0; padding: 0; list-style: none; }
  .ph-row { display: grid; grid-template-columns: auto 1fr auto; align-items: center; gap: 10px; padding: 8px 10px; border-radius: 10px; font-size: 14px; min-width: 0; }
  .ph-row:hover { background: rgba(255, 255, 255, 0.035); }
  .ph-row-main { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ph-row code { font-family: var(--font-mono, ui-monospace, monospace); font-size: 12.5px; color: var(--ph-gold); }
  .ph-empty { font-size: 13.5px; padding: 8px 10px; }
`;

@customElement("ib-project-build")
export class ProjectBuildPanel extends LitElement {
  @property({ attribute: false }) client: GatewayBrowserClient | null = null;
  @property({ attribute: false }) project: HeroProject | null = null;
  /** Kanban task ids of this project — runs spawned for them belong here too. */
  @property({ attribute: false }) taskIds: string[] = [];
  @property({ type: Boolean, reflect: true }) compact = false;
  /** Set when embedded inside an open workspace (hides "Open in App Builder"). */
  @property({ attribute: false }) workspace: DirectoryEntry | null = null;

  @state() private ws: DirectoryEntry | null = null;
  @state() private wsLoaded = false;
  @state() private runs: RunRow[] = [];
  @state() private commits: CommitRow[] = [];
  @state() private commitsError = "";
  @state() private spawnOpen = false;
  @state() private spawnText = "";
  @state() private spawnBusy = false;
  @state() private spawnResult: { runId?: string; projectId?: string; error?: string } | null = null;
  @state() private opening = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private loadedFor = "";

  connectedCallback() {
    super.connectedCallback();
    this.timer = setInterval(() => void this.loadRuns(), 12_000);
  }
  disconnectedCallback() {
    super.disconnectedCallback();
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  protected willUpdate(changed: PropertyValues) {
    const key = `${this.project?.id ?? ""}|${this.workspace?.id ?? ""}|${this.client ? 1 : 0}`;
    if ((changed.has("project") || changed.has("client") || changed.has("workspace")) && key !== this.loadedFor && this.client && this.project) {
      this.loadedFor = key;
      void this.load();
    }
  }

  private get activeWs(): DirectoryEntry | null {
    return this.workspace ?? this.ws;
  }

  private async load() {
    const client = this.client;
    const p = this.project;
    if (!client || !p) return;
    if (this.workspace) {
      this.ws = this.workspace;
      this.wsLoaded = true;
    } else {
      try {
        this.ws = await findProjectWorkspace(client, p);
      } catch {
        this.ws = null;
      }
      this.wsLoaded = true;
    }
    await Promise.all([this.loadRuns(), this.loadCommits()]);
  }

  private async loadRuns() {
    const client = this.client;
    const p = this.project;
    if (!client || !p) return;
    try {
      const res = (await client.request("subagents.list", { limit: 100, includeCompleted: true, compact: true })) as { subagents?: RunRow[] };
      const ids = new Set([p.id, p.notionId, this.activeWs?.projectId].filter(Boolean) as string[]);
      const tasks = new Set(this.taskIds);
      const mine = new Set([...ids].flatMap((id) => [...rememberedRuns(id)]));
      const path = this.activeWs?.path?.replace(/\/+$/, "");
      this.runs = (res?.subagents ?? [])
        .filter(
          (r) =>
            mine.has(r.runId) ||
            (r.projectId && ids.has(r.projectId)) ||
            (r.kanbanTaskId && tasks.has(r.kanbanTaskId)) ||
            (path && r.workdir && r.workdir.replace(/\/+$/, "").startsWith(path)),
        )
        .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
    } catch {
      /* keep the last list */
    }
  }

  private async loadCommits() {
    const client = this.client;
    const path = this.activeWs?.path;
    this.commitsError = "";
    if (!client || !path) {
      this.commits = [];
      return;
    }
    try {
      const res = (await client.request("git.log", { cwd: path, limit: 5 })) as { commits?: CommitRow[] };
      this.commits = res?.commits ?? [];
    } catch (err) {
      this.commits = [];
      const msg = String((err as Error)?.message ?? err);
      this.commitsError = /not a git repository/i.test(msg)
        ? "Not a git repository yet"
        : /%an: not found|%h: not found/.test(msg)
          ? "Commit history arrives with the next gateway update"
          : "Commits unavailable";
    }
  }

  private openWorkspace() {
    if (!this.project) return;
    this.opening = true;
    this.dispatchEvent(
      new CustomEvent("open-workspace", {
        detail: { project: this.project, done: () => (this.opening = false) },
        bubbles: true,
        composed: true,
      }),
    );
    setTimeout(() => (this.opening = false), 8000);
  }

  private async spawn() {
    const client = this.client;
    const p = this.project;
    const task = this.spawnText.trim();
    if (!client || !p || !task || this.spawnBusy) return;
    this.spawnBusy = true;
    this.spawnResult = null;
    try {
      let ws = this.activeWs;
      if (!ws) {
        const { ensureProjectWorkspace } = await import("./project-workspace");
        ws = await ensureProjectWorkspace(client, p);
        this.ws = ws;
      }
      const res = await spawnProjectCoder(client, { task, workdir: ws.path, projectId: p.id, projectHint: p.name });
      this.spawnResult = { runId: res.runId, projectId: res.projectId ?? p.id };
      if (res.runId) {
        rememberRun(p.id, res.runId);
        if (ws.projectId && ws.projectId !== p.id) rememberRun(ws.projectId, res.runId);
      }
      this.spawnText = "";
      setTimeout(() => void this.loadRuns(), 1500);
    } catch (err) {
      this.spawnResult = { error: String((err as Error)?.message ?? err) };
    } finally {
      this.spawnBusy = false;
    }
  }

  private renderRun(r: RunRow) {
    const live = LIVE.has(r.status);
    const bad = /fail|error|kill|cancel/i.test(r.status);
    return html`<li class="ph-row" data-run-id=${r.runId} data-run-project=${r.projectId ?? ""}>
      <span class="ph-dot ${live ? "ph-dot--live" : bad ? "ph-dot--bad" : "ph-dot--ok"}"></span>
      <span class="ph-row-main" title=${r.task ?? r.label ?? ""}>${r.label || r.task || r.runId}</span>
      <span class="ph-muted" style="font-size:11px">${live ? "running" : r.status} · ${ago(r.endedAt ?? r.createdAt)}</span>
    </li>`;
  }

  render() {
    const p = this.project;
    if (!p) return nothing;
    const ws = this.activeWs;
    const liveRuns = this.runs.filter((r) => LIVE.has(r.status));
    const shownRuns = (this.compact ? this.runs.slice(0, 4) : this.runs.slice(0, 5));
    const preview = p.productUrl && /^https?:\/\//i.test(p.productUrl) ? p.productUrl : "";
    return html`
      <div class="pb">
        ${this.compact
          ? nothing
          : html`<div class="pb-ws">
              <div class="pb-ws-text">
                <span class="ph-label">App Builder</span>
                ${!this.wsLoaded
                  ? html`<span class="ph-muted pb-path">Checking…</span>`
                  : ws
                    ? html`<span class="pb-path" title=${ws.path}>${icons.folder}<span>${ws.path}</span></span>`
                    : html`<span class="ph-muted pb-path">No app yet. One click creates it with files, terminal and agents.</span>`}
              </div>
              <div class="pb-actions">
                <button class="ph-btn ph-btn--gold" data-testid="project-open-workspace" ?disabled=${this.opening} @click=${() => this.openWorkspace()}>
                  ${icons.terminal}${this.opening ? "Opening…" : ws ? "Open in App Builder" : "Create app"}
                </button>
                <button class="ph-btn" data-testid="project-spawn-coder" @click=${() => (this.spawnOpen = !this.spawnOpen)}>${icons.bot}Spawn coder</button>
                ${preview
                  ? html`<a class="ph-btn" href=${preview} target="_blank" rel="noopener" title=${preview}>${icons.externalLink}Preview</a>`
                  : nothing}
              </div>
            </div>`}
        ${this.spawnOpen || this.compact
          ? html`<div class="pb-spawn">
              <textarea
                rows=${this.compact ? 2 : 2}
                placeholder=${`Tell a coder what to build in ${p.name}…`}
                .value=${this.spawnText}
                @input=${(e: Event) => (this.spawnText = (e.target as HTMLTextAreaElement).value)}
                @keydown=${(e: KeyboardEvent) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    void this.spawn();
                  }
                }}
              ></textarea>
              <button class="ph-btn ph-btn--gold" data-testid="project-spawn-submit" ?disabled=${this.spawnBusy || !this.spawnText.trim()} @click=${() => void this.spawn()}>
                ${icons.bot}${this.spawnBusy ? "Spawning…" : "Spawn"}
              </button>
            </div>
            ${this.spawnResult
              ? this.spawnResult.error
                ? html`<div class="pb-note pb-note--bad">${this.spawnResult.error}</div>`
                : html`<div class="pb-note" data-testid="project-spawn-result" data-run-id=${this.spawnResult.runId ?? ""} data-project-id=${this.spawnResult.projectId ?? ""}>
                    Run <code>${(this.spawnResult.runId ?? "").slice(0, 18) || "started"}</code> tagged to project <code>${this.spawnResult.projectId}</code>
                  </div>`
              : nothing}`
          : nothing}
        <div class="pb-cols">
          <section>
            <div class="pb-head"><span class="ph-label">Live runs</span><span class="pb-count">${liveRuns.length ? `${liveRuns.length} running` : `${this.runs.length}`}</span></div>
            ${shownRuns.length
              ? html`<ul class="ph-list" data-testid="project-runs">${shownRuns.map((r) => this.renderRun(r))}</ul>`
              : html`<div class="ph-empty ph-muted">No coder runs for this project yet.</div>`}
          </section>
          <section>
            <div class="pb-head"><span class="ph-label">Recent commits</span></div>
            ${this.commits.length
              ? html`<ul class="ph-list" data-testid="project-commits">${this.commits.slice(0, this.compact ? 3 : 5).map(
                  (c) => html`<li class="ph-row"><code>${c.short}</code><span class="ph-row-main" title=${c.message}>${c.message}</span><span class="ph-muted" style="font-size:11px">${ago(c.date)}</span></li>`,
                )}</ul>`
              : html`<div class="ph-empty ph-muted">${ws ? this.commitsError || "No commits yet." : "Commits appear once the app exists."}</div>`}
          </section>
        </div>
      </div>
    `;
  }

  static styles = [
    shared,
    css`
      :host { display: block; min-width: 0; }
      .pb { display: flex; flex-direction: column; gap: 14px; min-width: 0; }
      .pb-ws { display: flex; align-items: center; gap: 16px; flex-wrap: wrap; justify-content: space-between; }
      .pb-ws-text { display: flex; flex-direction: column; gap: 5px; min-width: 0; flex: 1 1 220px; }
      .pb-path { display: inline-flex; align-items: center; gap: 6px; font-size: 14px; min-width: 0; }
      .pb-path svg { width: 14px; height: 14px; color: var(--ph-gold); flex: 0 0 auto; }
      .pb-path span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--font-mono, ui-monospace, monospace); font-size: 12.5px; }
      .pb-actions { display: flex; gap: 8px; flex-wrap: wrap; }
      .pb-actions a { text-decoration: none; }
      .pb-spawn { display: flex; gap: 8px; align-items: stretch; }
      .pb-spawn textarea {
        flex: 1; min-width: 0; resize: vertical; min-height: 38px; padding: 9px 12px; border-radius: 10px;
        border: 1px solid var(--ph-line); background: rgba(0, 0, 0, 0.28); color: inherit; font: inherit; font-size: 13px; outline: none;
      }
      .pb-spawn textarea:focus { border-color: color-mix(in srgb, var(--ph-gold) 60%, transparent); }
      .pb-spawn .ph-btn { height: auto; }
      .pb-note { font-size: 13.5px; padding: 7px 10px; border-radius: 8px; background: color-mix(in srgb, var(--ph-gold) 8%, transparent); border: 1px solid var(--ph-line); }
      .pb-note code { font-family: var(--font-mono, ui-monospace, monospace); color: var(--ph-gold); }
      .pb-note--bad { background: rgba(224, 96, 79, 0.1); border-color: rgba(224, 96, 79, 0.35); }
      .pb-cols { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; min-width: 0; }
      :host([compact]) .pb-cols { grid-template-columns: 1fr; }
      .pb-cols section { min-width: 0; border-radius: 16px; padding: 12px 8px 8px; background: linear-gradient(160deg, rgba(255,255,255,.04), rgba(255,255,255,.01)), rgba(10,9,8,.5); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--ph-gold) 16%, transparent); }
      .pb-head { display: flex; justify-content: space-between; align-items: center; padding: 0 8px 6px; }
      .pb-count { font-size: 12.5px; color: color-mix(in srgb, currentColor 55%, transparent); }
      @media (max-width: 720px) {
        .pb-cols { grid-template-columns: 1fr; }
        .pb-actions { width: 100%; }
        .pb-actions .ph-btn { flex: 1 1 auto; justify-content: center; }
      }
    `,
  ];
}

/** House title style: the last word fades white → gold. */
function titleWithGradient(name: string) {
  const words = name.trim().split(/\s+/);
  if (words.length < 2) return html`<span class="hero-grad">${name}</span>`;
  const last = words.pop();
  return html`${words.join(" ")} <span class="hero-grad">${last}</span>`;
}

@customElement("ib-project-hero")
export class ProjectHero extends LitElement {
  @property({ attribute: false }) client: GatewayBrowserClient | null = null;
  @property({ attribute: false }) project: HeroProject | null = null;
  @property({ attribute: false }) taskIds: string[] = [];

  @state() private menuOpen = false;
  @state() private linkOpen = false;
  @state() private linkValue = "";
  @state() private busy = "";
  @state() private note = "";
  @state() private error = "";

  private host = { requestUpdate: () => this.requestUpdate() };

  private async act(label: string, fn: () => Promise<string | void>) {
    if (this.busy) return;
    this.busy = label;
    this.error = "";
    this.note = "";
    try {
      const msg = await fn();
      if (msg) this.note = msg;
      this.menuOpen = false;
      this.linkOpen = false;
      this.dispatchEvent(new CustomEvent("thumbnail-changed", { detail: { projectId: this.project?.id }, bubbles: true, composed: true }));
    } catch (err) {
      this.error = String((err as Error)?.message ?? err);
    } finally {
      this.busy = "";
    }
  }

  private pickFile() {
    const input = this.renderRoot.querySelector<HTMLInputElement>("input[type=file]");
    input?.click();
  }

  render() {
    const p = this.project;
    const client = this.client;
    if (!p) return nothing;
    const t = projectThumbState(this.host, client, p);
    const sourceLabel =
      t.source === "generated" || t.generated ? "Generated cover" : t.source === "screenshot" ? "Live screenshot" : t.source === "link" ? "Image link" : "Custom image";
    const hasUrl = Boolean(p.productUrl && /^https?:\/\//i.test(p.productUrl));
    return html`
      <div class="hero">
        <div class="thumb-wrap" data-testid="project-hero-thumb">
          ${renderProjectThumb(this.host, client, p, { radius: "14px" })}
          <div class="thumb-bar">
            <span class="thumb-source" data-testid="project-thumb-source">${sourceLabel}</span>
            <button class="thumb-edit" data-testid="project-thumb-edit" aria-haspopup="menu" aria-expanded=${String(this.menuOpen)}
              @click=${(e: Event) => { e.stopPropagation(); this.menuOpen = !this.menuOpen; this.linkOpen = false; }}>
              ${icons.image}<span>${this.busy ? `${this.busy}…` : "Edit thumbnail"}</span>
            </button>
          </div>
          <input type="file" accept="image/*" hidden
            @change=${(e: Event) => {
              const el = e.target as HTMLInputElement;
              const f = el.files?.[0];
              el.value = "";
              if (f && client) void this.act("Uploading", () => uploadProjectThumbnail(this.host, client, p, f));
            }} />
          ${this.menuOpen && client
            ? html`<div class="menu" role="menu" data-testid="project-thumb-menu" @click=${(e: Event) => e.stopPropagation()}>
                <button role="menuitem" data-testid="thumb-upload" @click=${() => this.pickFile()}>${icons.upload ?? icons.image}<span>Upload image</span></button>
                <button role="menuitem" data-testid="thumb-link" @click=${() => (this.linkOpen = !this.linkOpen)}>${icons.link}<span>Use an image link</span></button>
                ${this.linkOpen
                  ? html`<div class="menu-link">
                      <input placeholder="https://…/image.png" .value=${this.linkValue} @input=${(e: Event) => (this.linkValue = (e.target as HTMLInputElement).value)}
                        @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter") void this.act("Saving", () => linkProjectThumbnail(this.host, client, p, this.linkValue)); }} />
                      <button class="ph-btn" @click=${() => void this.act("Saving", () => linkProjectThumbnail(this.host, client, p, this.linkValue))}>Save</button>
                    </div>`
                  : nothing}
                <button role="menuitem" data-testid="thumb-regenerate" @click=${() => void this.act("Generating", async () => { await regenerateProjectThumbnail(this.host, client, p, "cover"); return "New cover generated."; })}>${icons.sparkles}<span>Regenerate cover</span></button>
                <button role="menuitem" data-testid="thumb-screenshot" ?disabled=${!hasUrl} title=${hasUrl ? p.productUrl! : "Add a Product URL to screenshot the live site"}
                  @click=${() => void this.act("Capturing", async () => { const r = await regenerateProjectThumbnail(this.host, client, p, "screenshot"); return r.source === "screenshot" ? "Live screenshot saved." : r.note ?? ""; })}>${icons.camera ?? icons.monitor}<span>Screenshot live site</span></button>
                <div class="menu-sep" role="separator"></div>
                <button role="menuitem" class="menu-danger" data-testid="thumb-reset" ?disabled=${t.source === "generated"} @click=${() => void this.act("Resetting", async () => { await resetProjectThumbnail(this.host, client, p); return "Back to the generated cover."; })}>${icons.clockRotate ?? icons.x}<span>Reset to default</span></button>
              </div>`
            : nothing}
          ${this.error ? html`<div class="thumb-msg thumb-msg--bad" role="alert">${this.error}</div>` : this.note ? html`<div class="thumb-msg" data-testid="project-thumb-note">${this.note}</div>` : nothing}
        </div>
        <div class="hero-main">
          <div class="hero-eyebrow">Project${p.status ? html` · <span>${p.status}</span>` : nothing}</div>
          <h2 class="hero-title">${titleWithGradient(p.name)}</h2>
          ${p.description ? html`<p class="hero-lede">${p.description.length > 180 ? `${p.description.slice(0, 180)}…` : p.description}</p>` : nothing}
          <ib-project-build .client=${client} .project=${p} .taskIds=${this.taskIds}></ib-project-build>
        </div>
      </div>
    `;
  }

  connectedCallback() {
    super.connectedCallback();
    document.addEventListener("click", this.closeMenu);
  }
  disconnectedCallback() {
    super.disconnectedCallback();
    document.removeEventListener("click", this.closeMenu);
  }
  private closeMenu = () => {
    if (this.menuOpen) this.menuOpen = false;
  };

  static styles = [
    shared,
    css`
      :host { display: block; }
      .hero {
        display: grid; grid-template-columns: minmax(260px, 380px) 1fr; gap: 22px; align-items: start;
        padding: 16px; border-radius: 18px; border: 1px solid var(--ph-line);
        background:
          radial-gradient(120% 140% at 0% 0%, color-mix(in srgb, var(--ph-gold) 9%, transparent) 0%, transparent 55%),
          linear-gradient(180deg, rgba(255, 255, 255, 0.025), rgba(255, 255, 255, 0.01));
        box-shadow: 0 18px 44px -28px rgba(0, 0, 0, 0.8);
      }
      .thumb-wrap { position: relative; min-width: 0; }
      .hero-main { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
      .hero-eyebrow { font: 700 11.5px/1 var(--glass-font, inherit); letter-spacing: .14em; text-transform: uppercase; color: var(--ph-gold); }
      .hero-eyebrow span { color: color-mix(in srgb, #ece6d6 78%, transparent); }
      .hero-title { margin: 0; font: 800 36px/1.08 var(--glass-font, inherit); letter-spacing: -.025em; color: #fbf6ea; overflow-wrap: anywhere; }
      .hero-grad { background: linear-gradient(90deg, #fff7e2 0%, var(--ph-gold) 75%); -webkit-background-clip: text; background-clip: text; color: transparent; }
      .hero-lede { margin: -2px 0 4px; font-size: 14.5px; line-height: 1.5; color: color-mix(in srgb, #ece6d6 72%, transparent); max-width: 760px; }
      .thumb-wrap .ib-pthumb { box-shadow: 0 0 0 1px var(--ph-line), 0 14px 30px -18px rgba(0, 0, 0, 0.9); }
      .thumb-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 10px; }
      .thumb-source {
        font-size: 11.5px; letter-spacing: 0.14em; text-transform: uppercase; font-weight: 650;
        color: color-mix(in srgb, var(--ph-gold) 85%, #fff 0%);
      }
      .thumb-edit {
        display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 12px;
        border-radius: 999px; border: 1px solid var(--ph-line); background: rgba(255, 255, 255, 0.03); color: inherit;
        font-size: 13.5px; font-weight: 600; cursor: pointer; height: 36px; padding: 0 14px;
      }
      .thumb-edit:hover { border-color: var(--ph-gold); }
      .thumb-edit svg { width: 14px; height: 14px; }
      .menu {
        position: absolute; right: 0; top: calc(100% + 6px); z-index: 30; width: 250px; padding: 6px; border-radius: 12px;
        border: 1px solid var(--ph-line); background: rgba(18, 17, 15, 0.92); backdrop-filter: blur(18px) saturate(140%); box-shadow: 0 22px 48px -16px rgba(0, 0, 0, 0.85);
      }
      .menu > button {
        width: 100%; display: flex; align-items: center; gap: 10px; min-height: 44px; padding: 10px 12px; border: 0; border-radius: 10px;
        background: transparent; color: inherit; font-size: 14px; cursor: pointer; text-align: left;
      }
      .menu > button:hover:not(:disabled) { background: color-mix(in srgb, var(--ph-gold) 10%, transparent); }
      .menu > button:disabled { opacity: 0.62; cursor: default; }
      .menu > button svg { width: 15px; height: 15px; color: var(--ph-gold); }
      .menu-sep { height: 1px; margin: 4px 8px; background: var(--ph-line); }
      .menu > button.menu-danger:not(:disabled) { color: #f2a497; }
      .menu > button.menu-danger svg { color: #e0806f; }
      .menu-link { display: flex; gap: 6px; padding: 4px 6px 8px; }
      .menu-link input { flex: 1; min-width: 0; height: 32px; padding: 0 9px; border-radius: 8px; border: 1px solid var(--ph-line); background: rgba(0, 0, 0, 0.35); color: inherit; font: inherit; font-size: 12px; }
      .thumb-msg { margin-top: 8px; font-size: 13.5px; color: #e8d7a6; }
      .thumb-msg--bad { color: #f19a8c; }
      @media (max-width: 860px) {
        .hero { grid-template-columns: 1fr; padding: 12px; gap: 14px; }
        .hero-title { font-size: 24px; }
        .menu { left: 8px; right: 8px; width: auto; }
      }
    `,
  ];
}

declare global {
  interface HTMLElementTagNameMap {
    "ib-project-hero": ProjectHero;
    "ib-project-build": ProjectBuildPanel;
  }
}
