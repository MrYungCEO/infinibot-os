/**
 * <solidcraft-page> — the 3D CAD page (/solidcraft).
 *
 * Full page: SolidCraft status (honest install state + Install / Doctor),
 * designs (filter by kanban project), the live viewer, measurements,
 * versions with downloadable files, project link, and "Holo view".
 *
 * Embedded in a holographic HUD page panel (?embed=1&holo=panel): only the
 * transparent holographic viewer and a compact design switcher.
 */
import { css, html, LitElement, nothing } from "lit";

import { applyEmbedChrome, EMBED_CHROME_CSS, surfaceLockCss } from "../../../ui/src/ui/components/embed-host.js";
import "./viewer.js";
import { icon } from "./icons.js";
import { ago, type Client, type Design, fileUrl, fmtBox, fmtBytes, fmtVolume, type FrameEvent, type Status } from "./shared.js";

interface Project {
  id: string;
  name: string;
}

export function openHoloViewer(designId: string | null): void {
  window.dispatchEvent(new CustomEvent("solidcraft:open-holo", { detail: { designId } }));
}

export class SolidcraftPage extends LitElement {
  static properties = {
    client: { attribute: false },
    designs: { state: true },
    status: { state: true },
    projects: { state: true },
    selectedId: { state: true },
    projectFilter: { state: true },
    live: { state: true },
    busy: { state: true },
    note: { state: true },
    doctor: { state: true },
    installStage: { state: true },
    follow: { state: true },
  };

  declare client: Client | null;
  declare designs: Design[];
  declare status: Status | null;
  declare projects: Project[];
  declare selectedId: string;
  declare projectFilter: string;
  declare live: FrameEvent | null;
  declare busy: string;
  declare note: string;
  declare doctor: { ok: boolean; checks: Array<{ id: string; ok: boolean; detail: string; fix?: string }> } | null;
  declare installStage: string;
  declare follow: boolean;

  private unsub?: () => void;
  private boundClient: Client | null = null;
  private embedded = false;

  constructor() {
    super();
    this.client = null;
    this.designs = [];
    this.status = null;
    this.projects = [];
    this.selectedId = "";
    this.projectFilter = "";
    this.live = null;
    this.busy = "";
    this.note = "";
    this.doctor = null;
    this.installStage = "";
    this.follow = true;
  }

  connectedCallback(): void {
    super.connectedCallback();
    const q = new URLSearchParams(location.search);
    this.embedded = q.get("holo") === "panel";
    this.selectedId = q.get("design") ?? "";
    if (this.embedded) {
      this.setAttribute("embedded", "");
      // Chromeless + see-through: the holographic HUD shows this page in a panel frame.
      const a = "data-solidcraft-embed";
      applyEmbedChrome({
        attr: a,
        styleId: "solidcraft-embed-chrome",
        css: [
          EMBED_CHROME_CSS,
          surfaceLockCss(a, "transparent"),
          `html[${a}="1"],html[${a}="1"] body,html[${a}="1"] infinibot-app,html[${a}="1"] .shell,html[${a}="1"] .content,html[${a}="1"] main{background:transparent!important;background-image:none!important}`,
          `html[${a}="1"] .simple-mode-banner,html[${a}="1"] .hud-top-glow{display:none!important}`,
          `:root:root[${a}="1"][${a}="1"]{background:transparent!important;background-color:transparent!important}`,
          `html[${a}="1"] ib-mobile-nav,html[${a}="1"] ib-simple-back-to-chat,html[${a}="1"] solidcraft-holo-host{display:none!important}`,
        ].join(""),
      });
    }
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsub?.();
    this.unsub = undefined;
    this.boundClient = null;
  }

  protected updated(): void {
    if (this.client && this.client !== this.boundClient) {
      this.unsub?.();
      this.boundClient = this.client;
      void this.load();
      this.unsub = this.client.subscribe?.((evt) => this.onEvent(evt));
    }
  }

  private onEvent(evt: { event: string; payload?: unknown }): void {
    if (evt.event === "solidcraft.frame") {
      const f = evt.payload as FrameEvent;
      if (!f?.designId) return;
      if (this.follow && f.designId !== this.selectedId && !f.done) this.selectedId = f.designId;
      if (f.designId === this.selectedId) this.live = f;
      this.designs = this.designs.map((d) => (d.id === f.designId ? { ...d, rev: f.rev, liveUrl: f.url, measure: f.measure ?? d.measure, state: f.done ? (f.error ? "error" : "idle") : "building" } : d));
      if (!this.designs.some((d) => d.id === f.designId) || f.done) void this.load(false);
    } else if (evt.event === "solidcraft.designs.changed") {
      void this.load(false);
    } else if (evt.event === "solidcraft.install.progress") {
      const p = evt.payload as { stage?: string; bytes?: number; error?: string; version?: string };
      this.installStage = p.error ? `Install failed: ${p.error}` : p.stage === "downloading" && p.bytes ? `Downloading ${fmtBytes(p.bytes)}` : p.stage === "done" ? `Installed ${p.version ?? ""}` : `${p.stage ?? ""}…`;
      if (p.stage === "done" || p.error) void this.load();
    }
  }

  private async load(withProjects = true): Promise<void> {
    if (!this.client) return;
    try {
      const res = await this.client.request<{ designs: Design[]; status: Status }>("solidcraft.list", {});
      this.designs = res.designs;
      this.status = res.status;
      if (!this.selectedId && this.designs[0]) this.selectedId = this.designs[0].id;
      if (this.selectedId && !this.designs.some((d) => d.id === this.selectedId)) this.selectedId = this.designs[0]?.id ?? "";
    } catch (e) {
      this.note = `Could not load designs: ${e instanceof Error ? e.message : String(e)}`;
    }
    if (withProjects && !this.embedded) {
      try {
        const res = await this.client.request<unknown>("kanban.projects.list", {});
        const rows = (Array.isArray(res) ? res : ((res as { projects?: unknown[] })?.projects ?? [])) as Array<Record<string, unknown>>;
        this.projects = rows.map((r) => ({ id: String(r.id), name: String(r.name ?? r.title ?? r.id) })).filter((p) => p.id && p.name);
      } catch {
        this.projects = [];
      }
    }
  }

  private get selected(): Design | null {
    return this.designs.find((d) => d.id === this.selectedId) ?? null;
  }

  private async act(label: string, fn: () => Promise<unknown>): Promise<void> {
    this.busy = label;
    this.note = "";
    try {
      await fn();
      await this.load(false);
    } catch (e) {
      this.note = e instanceof Error ? e.message : String(e);
    } finally {
      this.busy = "";
    }
  }

  private newDesign(form: HTMLFormElement): void {
    const data = new FormData(form);
    const name = String(data.get("name") ?? "").trim();
    const project = String(data.get("project") ?? "");
    if (!name) return;
    void this.act("Creating", async () => {
      const r = await this.client!.request<{ design: Design }>("solidcraft.create", { name, ...(project ? { project } : {}) });
      this.selectedId = r.design.id;
      form.reset();
    });
  }

  static styles = css`
    :host { display: block; color: var(--text, #e6edf7); font-family: var(--font-body, system-ui); container-type: inline-size; }
    :host([embedded]) { position: fixed; inset: 0; background: transparent; }
    * { box-sizing: border-box; }
    .page { max-width: 1440px; margin: 0 auto; padding: 20px 20px 56px; display: flex; flex-direction: column; gap: 16px; }
    header { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
    h1 { margin: 0; font-size: 22px; font-weight: 650; letter-spacing: -0.01em; display: flex; align-items: center; gap: 10px; }
    h1 .mark { width: 34px; height: 34px; border-radius: 10px; display: grid; place-items: center; background: linear-gradient(140deg, color-mix(in srgb, var(--accent, #7dd3fc) 30%, transparent), color-mix(in srgb, #a78bfa 30%, transparent)); border: 1px solid color-mix(in srgb, var(--accent, #7dd3fc) 40%, transparent); }
    .sub { color: var(--muted, #94a3b8); font-size: 13px; }
    .spacer { flex: 1; }
    .pill { display: inline-flex; align-items: center; gap: 6px; padding: 5px 10px; border-radius: 999px; font-size: 12px; border: 1px solid var(--border, #24324f); background: var(--panel, #0d1424); }
    .pill.ok { border-color: color-mix(in srgb, #34d399 50%, transparent); color: #a7f3d0; }
    .pill.bad { border-color: color-mix(in srgb, var(--danger, #f87171) 50%, transparent); color: #fecaca; }
    button, .btn { all: unset; box-sizing: border-box; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 36px; padding: 0 14px; border-radius: 10px; font-size: 13px; font-weight: 550; border: 1px solid var(--border, #24324f); background: var(--panel, #0d1424); color: inherit; white-space: nowrap; }
    button:hover, .btn:hover { border-color: color-mix(in srgb, var(--accent, #7dd3fc) 55%, transparent); }
    button.primary { background: linear-gradient(135deg, color-mix(in srgb, var(--accent, #7dd3fc) 85%, #fff 0%), #8b9cf8); color: #06101f; border-color: transparent; }
    button:disabled { opacity: .5; cursor: default; }
    button:focus-visible, .btn:focus-visible, select:focus-visible, input:focus-visible { outline: 2px solid var(--accent, #7dd3fc); outline-offset: 2px; }
    .grid { display: grid; grid-template-columns: 320px minmax(0, 1fr); gap: 16px; align-items: start; }
    .card { border: 1px solid var(--border, #1f2a44); background: color-mix(in srgb, var(--panel, #0d1424) 92%, transparent); border-radius: 16px; padding: 14px; }
    .card h2 { margin: 0 0 10px; font-size: 13px; text-transform: uppercase; letter-spacing: .08em; color: var(--muted, #94a3b8); font-weight: 600; display: flex; align-items: center; gap: 8px; }
    .list { display: flex; flex-direction: column; gap: 6px; max-height: 56vh; overflow: auto; }
    .item { all: unset; box-sizing: border-box; cursor: pointer; display: grid; grid-template-columns: 1fr auto; gap: 2px 8px; padding: 10px 12px; border-radius: 12px; border: 1px solid transparent; }
    .item:hover { background: color-mix(in srgb, var(--accent, #7dd3fc) 7%, transparent); }
    .item[aria-current="true"] { border-color: color-mix(in srgb, var(--accent, #7dd3fc) 50%, transparent); background: color-mix(in srgb, var(--accent, #7dd3fc) 10%, transparent); }
    .item .n { font-weight: 600; font-size: 14px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .item .m { grid-column: 1 / -1; font-size: 12px; color: var(--muted, #94a3b8); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .state { font-size: 11px; padding: 2px 8px; border-radius: 999px; border: 1px solid var(--border, #24324f); align-self: center; }
    .state.building { color: #a7f3d0; border-color: color-mix(in srgb, #34d399 55%, transparent); }
    .state.error { color: #fecaca; border-color: color-mix(in srgb, var(--danger, #f87171) 55%, transparent); }
    form { display: flex; flex-direction: column; gap: 8px; margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--border, #1f2a44); }
    input, select { height: 38px; border-radius: 10px; border: 1px solid var(--border, #24324f); background: var(--bg, #070b14); color: inherit; padding: 0 10px; font: inherit; font-size: 13px; min-width: 0; }
    .main { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
    solidcraft-viewer { height: min(64vh, 640px); min-height: 360px; }
    .stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
    .stat { padding: 10px 12px; border-radius: 12px; border: 1px solid var(--border, #1f2a44); background: color-mix(in srgb, var(--panel, #0d1424) 80%, transparent); min-width: 0; }
    .stat b { display: block; font-size: 15px; margin-top: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .stat span { font-size: 11px; color: var(--muted, #94a3b8); text-transform: uppercase; letter-spacing: .06em; }
    .row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
    .versions { display: flex; flex-direction: column; gap: 8px; }
    .ver { display: grid; grid-template-columns: auto 1fr; gap: 4px 12px; padding: 10px 12px; border-radius: 12px; border: 1px solid var(--border, #1f2a44); }
    .ver img { grid-row: span 2; width: 96px; height: 64px; object-fit: cover; border-radius: 8px; background: #050a16; }
    .files { display: flex; gap: 6px; flex-wrap: wrap; }
    .files a { font-size: 12px; color: inherit; text-decoration: none; padding: 3px 8px; border-radius: 8px; border: 1px solid var(--border, #24324f); display: inline-flex; gap: 4px; align-items: center; }
    .files a:hover { border-color: var(--accent, #7dd3fc); }
    .note { padding: 10px 12px; border-radius: 12px; font-size: 13px; border: 1px solid color-mix(in srgb, var(--danger, #f87171) 45%, transparent); color: #fecaca; background: color-mix(in srgb, var(--danger, #f87171) 8%, transparent); }
    .install { display: flex; flex-direction: column; gap: 10px; }
    .install code { font-size: 12px; color: var(--muted, #94a3b8); word-break: break-all; }
    .checks { display: flex; flex-direction: column; gap: 6px; font-size: 13px; }
    .checks div { display: grid; grid-template-columns: 18px 120px 1fr; gap: 8px; align-items: start; }
    .checks .ok { color: #34d399; }
    .checks .bad { color: var(--danger, #f87171); }
    .muted { color: var(--muted, #94a3b8); font-size: 13px; }
    .embedbar { position: absolute; top: 8px; right: 8px; width: min(46%, 260px); display: flex; gap: 6px; z-index: 2; }
    .embedbar select { height: 32px; background: color-mix(in srgb, #050a16 70%, transparent); flex: 1; }
    :host([embedded]) solidcraft-viewer { position: absolute; inset: 0; height: auto; min-height: 0; }
    @container (max-width: 860px) {
      .grid { grid-template-columns: 1fr; }
      .list { max-height: 30vh; }
      .stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      solidcraft-viewer { height: 52vh; min-height: 300px; }
      .page { padding: 14px 12px 48px; }
    }
  `;

  private renderStatus() {
    const s = this.status;
    if (!s) return html`<span class="pill">Checking SolidCraft…</span>`;
    if (s.installed) return html`<span class="pill ok" title=${s.binary ?? ""}>${icon("check")}SolidCraft ${s.version}</span>`;
    return html`<span class="pill bad" title=${s.error ?? ""}>${icon("alert")}SolidCraft not installed</span>`;
  }

  private renderInstallCard() {
    const s = this.status;
    if (!s || s.installed) return nothing;
    return html`<div class="card install">
      <h2>${icon("alert")} SolidCraft is not installed</h2>
      <div class="muted">${s.error}</div>
      <div class="muted">Install downloads the official <b>solidcraft-cli</b> release from github.com/tangency-labs/solidcraft (Apache-2.0), checks its SHA-256 against the published SHA256SUMS.txt, and unpacks it into your home folder. No admin rights.</div>
      <code>${s.installRoot}</code>
      <div class="row">
        <button class="primary" ?disabled=${!!this.busy || s.installing} @click=${() => this.act("Installing", () => this.client!.request("solidcraft.install", {}))}>${icon("download")}Install SolidCraft</button>
        ${this.installStage ? html`<span class="muted">${this.installStage}</span>` : nothing}
      </div>
    </div>`;
  }

  private renderDoctor() {
    if (!this.doctor) return nothing;
    return html`<div class="card"><h2>${icon("check")} Doctor ${this.doctor.ok ? "· all checks pass" : "· problems found"}</h2>
      <div class="checks">${this.doctor.checks.map((c) => html`<div><span class=${c.ok ? "ok" : "bad"}>${icon(c.ok ? "check" : "alert")}</span><b>${c.id}</b><span>${c.detail}${c.fix ? html`<br /><span class="muted">${c.fix}</span>` : nothing}</span></div>`)}</div>
    </div>`;
  }

  private renderDetails(d: Design) {
    const m = this.live?.designId === d.id && this.live.measure ? this.live.measure : d.measure;
    return html`
      <div class="stats">
        <div class="stat"><span>Volume</span><b>${fmtVolume(m?.total_volume_mm3)}</b></div>
        <div class="stat"><span>Bodies</span><b>${m?.body_count ?? "-"}</b></div>
        <div class="stat"><span>Size</span><b>${fmtBox(m)}</b></div>
        <div class="stat"><span>Steps</span><b>${d.steps}</b></div>
      </div>
      ${d.lastError ? html`<div class="note">${d.lastError}</div>` : nothing}
      <div class="card">
        <h2>${icon("link")} Project</h2>
        <div class="row">
          <select aria-label="Kanban project" @change=${(e: Event) => {
            const v = (e.target as HTMLSelectElement).value;
            if (v) void this.act("Linking", () => this.client!.request("solidcraft.attach", { id: d.id, project: v }));
          }}>
            <option value="">${d.projectName ? `Linked: ${d.projectName}` : "Link to a project…"}</option>
            ${this.projects.map((p) => html`<option value=${p.id} ?selected=${false}>${p.name}</option>`)}
          </select>
          <button ?disabled=${!!this.busy || !d.liveFile} @click=${() => this.act("Saving version", () => this.client!.request("solidcraft.version", { id: d.id, note: "saved from 3D CAD page", formats: ["glb", "step", "stl"] }))}>${icon("layers")}Save version</button>
        </div>
        <div class="muted" style="margin-top:8px">${d.projectName ? `Each version attaches its STEP, mesh and preview to ${d.projectName}.` : "Link a kanban project and every saved version is attached to it."}</div>
      </div>
      <div class="card">
        <h2>${icon("layers")} Versions</h2>
        ${d.versions.length
          ? html`<div class="versions">${[...d.versions].reverse().map((v) => {
              const prev = v.files.find((f) => f.format === "png");
              return html`<div class="ver">
                ${prev ? html`<img alt="Version ${v.n} preview" src=${fileUrl(d.id, prev.file)} loading="lazy" />` : html`<span></span>`}
                <div><b>v${v.n}</b> <span class="muted">${v.note} · ${ago(v.at)} · ${fmtVolume(v.measure?.total_volume_mm3)}${v.attachmentIds?.length ? " · attached" : ""}</span></div>
                <div class="files">${v.files.filter((f) => f.format !== "png").map((f) => html`<a href=${fileUrl(d.id, f.file, true)} download>${icon("download")}${f.format.toUpperCase()} <span class="muted">${fmtBytes(f.bytes)}</span></a>`)}</div>
              </div>`;
            })}</div>`
          : html`<div class="muted">No versions yet. Agents freeze one with the solidcraft tool (version), or use Save version.</div>`}
      </div>`;
  }

  render() {
    const d = this.selected;
    const live = this.live && d && this.live.designId === d.id ? this.live : null;
    const building = !!live && !live.done;
    const label = live ? (live.done ? (live.error ? "Build failed" : `${d!.name} · rev ${live.rev}`) : `Step ${live.step}/${live.total} · ${live.label}`) : d ? `${d.name}${d.rev ? ` · rev ${d.rev}` : ""}` : "";
    const viewer = html`<solidcraft-viewer
      .url=${live?.url ?? d?.liveUrl ?? ""}
      ?holo=${this.embedded}
      ?building=${building}
      .label=${label}
      .progress=${building && live ? live.step / Math.max(live.total, 1) : -1}
      ?compact=${this.embedded}
    ></solidcraft-viewer>`;

    if (this.embedded) {
      return html`<div class="embedbar">
          <select aria-label="Design" @change=${(e: Event) => (this.selectedId = (e.target as HTMLSelectElement).value)}>
            ${this.designs.map((x) => html`<option value=${x.id} ?selected=${x.id === this.selectedId}>${x.name}</option>`)}
          </select>
        </div>
        ${this.status && !this.status.installed ? html`<div class="note" style="position:absolute;bottom:70px;left:8px;right:8px">${this.status.error}</div>` : nothing}
        ${viewer}`;
    }

    const filtered = this.designs.filter((x) => !this.projectFilter || x.projectId === this.projectFilter);
    return html`<div class="page">
      <header>
        <h1><span class="mark">${icon("cube")}</span>3D CAD</h1>
        ${this.renderStatus()}
        <span class="sub">Parametric parts built by agents with SolidCraft over MCP</span>
        <span class="spacer"></span>
        <button title="Follow live builds" aria-pressed=${this.follow} @click=${() => (this.follow = !this.follow)}>${icon("follow")}${this.follow ? "Following builds" : "Follow builds"}</button>
        <button @click=${() => this.act("Checking", async () => (this.doctor = await this.client!.request("solidcraft.doctor", {})))} ?disabled=${!!this.busy}>${icon("refresh")}${this.busy === "Checking" ? "Checking…" : "Doctor"}</button>
        <button class="primary" @click=${() => openHoloViewer(d?.id ?? null)}>${icon("holo")}Holo view</button>
      </header>
      ${this.note ? html`<div class="note">${this.note}</div>` : nothing}
      ${this.renderInstallCard()}
      ${this.renderDoctor()}
      <div class="grid">
        <aside class="card">
          <h2>${icon("cube")} Designs <span class="spacer"></span><span class="muted" style="text-transform:none;letter-spacing:0">${filtered.length}</span></h2>
          ${this.projects.length
            ? html`<select aria-label="Filter by project" style="width:100%;margin-bottom:8px" @change=${(e: Event) => (this.projectFilter = (e.target as HTMLSelectElement).value)}>
                <option value="">All projects</option>
                ${this.projects.filter((p) => this.designs.some((x) => x.projectId === p.id)).map((p) => html`<option value=${p.id}>${p.name}</option>`)}
              </select>`
            : nothing}
          <div class="list" role="list">
            ${filtered.length
              ? filtered.map((x) => html`<button class="item" role="listitem" aria-current=${x.id === this.selectedId} @click=${() => {
                  this.selectedId = x.id;
                  this.live = null;
                }}>
                  <span class="n">${x.name}</span>
                  <span class="state ${x.state}">${x.state === "building" ? "Building" : x.state === "error" ? "Error" : `v${x.versions.length}`}</span>
                  <span class="m">${x.projectName ? `${x.projectName} · ` : ""}${x.steps} steps · ${ago(x.updatedAt)}</span>
                </button>`)
              : html`<div class="muted">No designs yet. Ask an agent: "design a 40 × 30 mm mounting bracket with two M4 holes in SolidCraft".</div>`}
          </div>
          <form @submit=${(e: Event) => {
            e.preventDefault();
            this.newDesign(e.target as HTMLFormElement);
          }}>
            <input name="name" placeholder="New design name" aria-label="New design name" maxlength="120" />
            ${this.projects.length
              ? html`<select name="project" aria-label="Project"><option value="">No project</option>${this.projects.map((p) => html`<option value=${p.id}>${p.name}</option>`)}</select>`
              : nothing}
            <button type="submit" ?disabled=${!!this.busy}>${icon("plus")}Create design</button>
          </form>
        </aside>
        <section class="main">
          ${viewer}
          ${d ? this.renderDetails(d) : nothing}
        </section>
      </div>
    </div>`;
  }
}

if (!customElements.get("solidcraft-page")) customElements.define("solidcraft-page", SolidcraftPage);
