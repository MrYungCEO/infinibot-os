/**
 * <o3d-screen-modal> — the full control modal for a wall screen.
 *
 * Left/top: the screen's live model in crisp HTML (KPIs, segments, rows).
 * Main: the REAL app page for that data (Projects board, Reviews, Daily funnel,
 * Inbox, Reports, Overview, Content Studio, Infinitrade…) embedded as a
 * same-origin frame with the shell chrome (top bar + nav) hidden, so every
 * action on it — drag cards, approve/deny, reply, run fixes — goes through the
 * page's normal RPCs, approvals and permissions. Nothing is bypassed.
 *
 * Desktop: centred ~72vw × 82vh. Phone: full-screen sheet. Esc closes.
 */
import { LitElement, css, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { icons } from "../../../icons";
import { embedUrl } from "./links";
import { SOURCES, type SourceDef } from "./sources";
import { TONE } from "./painter";
import type { PanelModel, ScreenPlacement, WallScreenSourceId } from "./types";
import { WALL_SCREEN_SOURCE_IDS } from "./types";

/** CSS injected into the embedded app page: no top bar / nav, content fills the frame. */
export { embedUrl };
export const EMBED_CSS = `
.shell{grid-template-columns:0 minmax(0,1fr)!important;grid-template-rows:0 1fr!important}
.shell>.topbar,.shell>.nav,.shell>aside.nav,.nav-collapse-toggle{display:none!important}
.content{padding-top:12px!important}
learn-missions-panel,.hud-aurora,ib-floating-dock,.simple-mode-banner,ib-mobile-nav{display:none!important}
/* The parent window already shows proactive cards / toasts — don't double them inside the embed. */
proactive-presenter,proactive-toast,proactive-toast-stack{display:none!important}
.content{padding-bottom:16px!important}
`;

@customElement("o3d-screen-modal")
export class O3dScreenModal extends LitElement {
  @property({ type: Boolean, reflect: true }) open = false;
  @property({ type: Boolean, reflect: true }) mobile = false;
  @property({ attribute: false }) placement: ScreenPlacement | null = null;
  @property({ attribute: false }) def: SourceDef | null = null;
  @property({ attribute: false }) model: PanelModel | null = null;
  @property({ attribute: false }) note = "";
  @state() private frameReady = false;
  @state() private pane: "live" | "page" = "page";
  @state() private picking = false;
  private lastSrc = "";

  static override styles = css`
    :host {
      position: fixed;
      inset: 0;
      z-index: 2147483000;
      display: none;
      font-family: Inter, system-ui, -apple-system, sans-serif;
      color: #f3eee2;
    }
    :host([open]) {
      display: block;
    }
    .back {
      position: absolute;
      inset: 0;
      background: rgba(3, 4, 7, 0.62);
      backdrop-filter: blur(6px);
      -webkit-backdrop-filter: blur(6px);
      animation: fade 0.16s ease-out;
    }
    .dlg {
      position: absolute;
      left: 50%;
      top: 50%;
      width: min(1500px, 74vw);
      height: min(940px, 84vh);
      transform: translate(-50%, -50%);
      display: flex;
      flex-direction: column;
      background: linear-gradient(180deg, #0d1017, #07090d);
      border: 1px solid rgba(227, 193, 101, 0.45);
      border-radius: 18px;
      box-shadow: 0 30px 90px rgba(0, 0, 0, 0.65), 0 0 0 1px rgba(255, 255, 255, 0.04) inset;
      overflow: hidden;
      animation: rise 0.18s ease-out;
    }
    :host([mobile]) .dlg {
      padding-top: env(safe-area-inset-top);
      padding-bottom: env(safe-area-inset-bottom);
      inset: 0;
      left: 0;
      top: 0;
      width: 100%;
      height: 100%;
      transform: none;
      border-radius: 0;
      border: 0;
    }
    @keyframes fade {
      from {
        opacity: 0;
      }
    }
    @keyframes rise {
      from {
        opacity: 0;
        margin-top: 14px;
      }
    }
    header {
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 14px 16px 12px 18px;
      border-bottom: 1px solid rgba(255, 255, 255, 0.07);
      min-width: 0;
    }
    .ic {
      width: 38px;
      height: 38px;
      flex: none;
      border-radius: 10px;
      display: grid;
      place-items: center;
      color: #e3c165;
      background: rgba(227, 193, 101, 0.12);
    }
    .ic svg {
      width: 20px;
      height: 20px;
    }
    .tt {
      min-width: 0;
      flex: 1;
    }
    h2 {
      margin: 0;
      font-size: 17px;
      font-weight: 700;
      letter-spacing: 0.01em;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .sub {
      margin-top: 2px;
      font-size: 12px;
      color: #8d95a8;
      display: flex;
      gap: 8px;
      align-items: center;
      white-space: nowrap;
      overflow: hidden;
    }
    .dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      flex: none;
    }
    button,
    a.btn,
    select {
      all: unset;
      box-sizing: border-box;
      cursor: pointer;
      font: 600 12px Inter, system-ui, sans-serif;
      padding: 8px 11px;
      border-radius: 9px;
      color: #e9e3d3;
      border: 1px solid rgba(255, 255, 255, 0.12);
      background: rgba(255, 255, 255, 0.04);
      display: inline-flex;
      align-items: center;
      gap: 6px;
      white-space: nowrap;
    }
    button:hover,
    a.btn:hover {
      border-color: rgba(227, 193, 101, 0.7);
      color: #fff;
    }
    button svg,
    a.btn svg {
      width: 14px;
      height: 14px;
    }
    .x {
      padding: 8px;
    }
    .gold {
      background: rgba(227, 193, 101, 0.16);
      border-color: rgba(227, 193, 101, 0.6);
      color: #f3dc9a;
    }
    .body {
      flex: 1;
      display: grid;
      grid-template-columns: 340px 1fr;
      min-height: 0;
    }
    :host([mobile]) .body {
      grid-template-columns: 1fr;
      /* One pane at a time on phones (Live numbers | page tab). */
      grid-template-rows: minmax(0, 1fr);
    }
    .live {
      overflow: auto;
      padding: 16px;
      border-right: 1px solid rgba(255, 255, 255, 0.07);
      background: rgba(255, 255, 255, 0.015);
    }
    :host([mobile]) .live {
      border-right: 0;
      border-bottom: 1px solid rgba(255, 255, 255, 0.07);
    }
    :host([mobile]) .live.hide,
    :host([mobile]) .page.hide {
      display: none;
    }
    .k {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 8px;
      margin-bottom: 14px;
    }
    .kp {
      padding: 10px 11px 9px;
      border-radius: 11px;
      background: rgba(255, 255, 255, 0.04);
      border-left: 3px solid var(--t);
    }
    .kl {
      font-size: 10px;
      text-transform: uppercase;
      letter-spacing: 0.08em;
      color: #8d95a8;
    }
    .kv {
      font-size: 21px;
      font-weight: 700;
      color: #fff;
      margin-top: 3px;
      font-variant-numeric: tabular-nums;
    }
    .ks {
      font-size: 11px;
      color: var(--t);
      margin-top: 2px;
    }
    h3 {
      font-size: 10.5px;
      text-transform: uppercase;
      letter-spacing: 0.1em;
      color: #8d95a8;
      margin: 14px 0 8px;
    }
    .seg {
      display: grid;
      grid-template-columns: 96px 1fr 44px;
      gap: 8px;
      align-items: center;
      font-size: 12px;
      margin: 5px 0;
    }
    .bar {
      height: 7px;
      border-radius: 4px;
      background: rgba(255, 255, 255, 0.06);
      overflow: hidden;
    }
    .bar i {
      display: block;
      height: 100%;
      border-radius: 4px;
      background: var(--t);
    }
    .seg b {
      text-align: right;
      font-variant-numeric: tabular-nums;
    }
    .row {
      display: grid;
      grid-template-columns: 8px 1fr auto;
      gap: 9px;
      align-items: center;
      padding: 8px 9px;
      border-radius: 9px;
      font-size: 12.5px;
    }
    .row:nth-child(odd) {
      background: rgba(255, 255, 255, 0.035);
    }
    .row .m {
      display: block;
      color: #8d95a8;
      font-size: 11px;
      margin-top: 1px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .row .l {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .row .v {
      font-size: 10.5px;
      font-weight: 700;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: var(--t);
    }
    .msg {
      padding: 18px;
      border-radius: 12px;
      background: rgba(255, 255, 255, 0.04);
      font-size: 13px;
      line-height: 1.5;
    }
    .src {
      margin-top: 14px;
      font-size: 11px;
      color: #8d95a8;
      line-height: 1.6;
    }
    .src code {
      font-family: ui-monospace, Menlo, monospace;
      font-size: 10.5px;
      color: #c9c2b0;
    }
    .page {
      position: relative;
      min-height: 0;
      background: #07090d;
    }
    iframe {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      border: 0;
      background: transparent;
    }
    .loading {
      position: absolute;
      inset: 0;
      display: grid;
      place-items: center;
      color: #8d95a8;
      font-size: 13px;
    }
    .tabs {
      display: none;
      gap: 6px;
      padding: 8px 12px;
      border-bottom: 1px solid rgba(255, 255, 255, 0.07);
    }
    :host([mobile]) .tabs {
      display: flex;
    }
    .tabs button[aria-pressed="true"] {
      border-color: rgba(227, 193, 101, 0.7);
      color: #f3dc9a;
    }
    .picker {
      position: absolute;
      right: 16px;
      top: 62px;
      z-index: 3;
      width: 260px;
      padding: 6px;
      border-radius: 12px;
      background: #0d1017;
      border: 1px solid rgba(227, 193, 101, 0.45);
      box-shadow: 0 18px 50px rgba(0, 0, 0, 0.6);
    }
    .picker button {
      display: flex;
      width: 100%;
      border: 0;
      background: none;
      padding: 8px 10px;
    }
    .picker button:hover,
    .picker button[aria-current="true"] {
      background: rgba(227, 193, 101, 0.12);
    }
    .note {
      font-size: 11px;
      color: #f4b350;
      margin-left: 8px;
    }
    @media (max-width: 900px) {
      .hide-sm {
        display: none;
      }
    }
  `;

  override connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener("keydown", this.onKey, true);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener("keydown", this.onKey, true);
  }

  private onKey = (e: KeyboardEvent): void => {
    if (!this.open || e.key !== "Escape") return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (this.picking) this.picking = false;
    else this.close();
  };

  private close(): void {
    this.picking = false;
    this.dispatchEvent(new CustomEvent("close"));
  }

  /** The app zooms <body> (--ui-viewport-zoom, 0.7 by default): undo it so the modal really is ~74vw / full-screen. */
  private unzoom(): void {
    let z = 1;
    for (let el: Element | null = this.parentElement ?? (this.getRootNode() as ShadowRoot).host ?? null; el; ) {
      const v = parseFloat(getComputedStyle(el).zoom || "1");
      if (Number.isFinite(v) && v > 0) z *= v;
      el = el.parentElement ?? ((el.getRootNode() as ShadowRoot).host as Element | undefined) ?? null;
    }
    const want = z > 0 && Math.abs(z - 1) > 0.01 ? String(+(1 / z).toFixed(4)) : "";
    if (this.style.zoom !== want) this.style.zoom = want;
  }

  protected override updated(): void {
    if (this.open) this.unzoom();
    const src = this.open && this.def ? embedUrl(this.def.page.path) : "";
    if (src !== this.lastSrc) {
      this.lastSrc = src;
      this.frameReady = false;
    }
  }

  private onFrameLoad = (e: Event): void => {
    const f = e.target as HTMLIFrameElement;
    try {
      const doc = f.contentDocument;
      if (doc && !doc.getElementById("o3d-embed-css")) {
        const st = doc.createElement("style");
        st.id = "o3d-embed-css";
        st.textContent = EMBED_CSS;
        doc.head.appendChild(st);
      }
      // Esc inside the frame also returns to the 3D office.
      f.contentWindow?.addEventListener("keydown", (ev) => {
        if (ev.key === "Escape" && this.open) this.close();
      });
    } catch {
      /* cross-origin (shouldn't happen: same app) */
    }
    this.frameReady = true;
  };

  override render() {
    if (!this.open || !this.def || !this.placement) return nothing;
    const d = this.def;
    const m = this.model;
    const st = m?.state ?? "loading";
    const tone = st === "live" ? TONE.good : st === "loading" ? TONE.info : st === "error" ? TONE.bad : TONE.muted;
    const connect = st === "not-connected";
    const pagePath = connect ? d.connect.path : d.page.path;
    const src = embedUrl(pagePath);
    const full = embedUrl(pagePath).replace(/[?&]o3dEmbed=1$/, "");
    return html`
      <div class="back" @click=${() => this.close()}></div>
      <div class="dlg" role="dialog" aria-modal="true" aria-label=${d.title}>
        <header>
          <div class="ic">${icons[d.icon]}</div>
          <div class="tt">
            <h2>${d.title}</h2>
            <div class="sub">
              <span class="dot" style="background:${tone}"></span>
              <span>${this.placement.roomName}</span>
              <span>·</span>
              <span>${st === "live" ? `live · updated ${new Date(m!.updatedAt).toLocaleTimeString()}` : st.replace("-", " ")}</span>
              ${this.note ? html`<span class="note">${this.note}</span>` : nothing}
            </div>
          </div>
          <button title="Refresh the live numbers" @click=${() => this.dispatchEvent(new CustomEvent("refresh"))}>${icons.refresh}<span class="hide-sm">Refresh</span></button>
          <button title="Change what this wall screen shows" @click=${() => (this.picking = !this.picking)}>${icons.monitor}<span class="hide-sm">Screen shows…</span></button>
          <a class="btn gold" href=${full} target="_top" title="Open the full page" @click=${() => this.close()}>${icons.externalLink}<span class="hide-sm">${connect ? d.connect.label : `Open ${d.page.label}`}</span></a>
          <button class="x" title="Back to the office (Esc)" aria-label="Close" @click=${() => this.close()}>${icons.x}</button>
        </header>
        ${this.picking ? this.renderPicker() : nothing}
          <div class="tabs">
            <button aria-pressed=${this.pane === "live" ? "true" : "false"} @click=${() => (this.pane = "live")}>Live numbers</button>
            <button aria-pressed=${this.pane === "page" ? "true" : "false"} @click=${() => (this.pane = "page")}>${d.page.label}</button>
          </div>
        <div class="body">
          <section class="live ${this.mobile && this.pane !== "live" ? "hide" : ""}">${this.renderLive(m, d)}</section>
          <section class="page ${this.mobile && this.pane !== "page" ? "hide" : ""}">
            ${this.frameReady ? nothing : html`<div class="loading">Opening ${connect ? d.connect.label : d.page.label}…</div>`}
            <iframe title=${d.page.label} src=${src} @load=${this.onFrameLoad} allow="clipboard-read; clipboard-write; microphone; camera"></iframe>
          </section>
        </div>
      </div>
    `;
  }

  private renderPicker() {
    const cur = this.placement?.source;
    return html`<div class="picker" role="menu">
      ${WALL_SCREEN_SOURCE_IDS.map(
        (id: WallScreenSourceId) => html`<button role="menuitem" aria-current=${id === cur ? "true" : "false"} @click=${() => {
          this.picking = false;
          if (id !== cur) this.dispatchEvent(new CustomEvent("set-source", { detail: { source: id } }));
        }}>${icons[SOURCES[id].icon]} ${SOURCES[id].label}</button>`,
      )}
    </div>`;
  }

  private renderLive(m: PanelModel | null, d: SourceDef) {
    if (!m || m.state === "loading") return html`<div class="msg">Loading live data…</div>`;
    if (m.state !== "live")
      return html`<div class="msg"><b>${m.message ?? "Not connected"}</b><br />Connect it from <b>${d.connect.label}</b> (opened on the right).</div>
        ${this.renderSources(m)}`;
    return html`
      <div class="k">
        ${m.kpis.map((k) => html`<div class="kp" style="--t:${TONE[k.tone ?? "gold"]}"><div class="kl">${k.label}</div><div class="kv">${k.value}</div>${k.sub ? html`<div class="ks">${k.sub}</div>` : nothing}</div>`)}
      </div>
      ${m.segments?.length
        ? html`<h3>${m.segmentsTitle}</h3>
            ${(() => {
              const max = Math.max(1, ...m.segments!.map((s) => s.value));
              return m.segments!.map((s) => html`<div class="seg" style="--t:${TONE[s.tone ?? "info"]}"><span>${s.label}</span><div class="bar"><i style="width:${(s.value / max) * 100}%"></i></div><b>${s.value.toLocaleString("en-US")}</b></div>`);
            })()}`
        : nothing}
      ${m.rows.length
        ? html`<h3>${m.rowsTitle}</h3>
            ${m.rows.map((r) => html`<div class="row" style="--t:${TONE[r.tone ?? "muted"]}"><span class="dot" style="background:var(--t)"></span><span class="l">${r.label}${r.meta ? html`<span class="m">${r.meta}</span>` : nothing}</span>${r.value ? html`<span class="v">${r.value}</span>` : nothing}</div>`)}`
        : nothing}
      ${this.renderSources(m)}
    `;
  }

  private renderSources(m: PanelModel) {
    if (!m.sources.length) return nothing;
    return html`<div class="src">Data: ${m.sources.map((s, i) => html`${i ? " · " : ""}<code>${s.name}</code> ${s.ok ? "ok" : html`<span style="color:${TONE.warn}">not connected</span>`}`)}</div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "o3d-screen-modal": O3dScreenModal;
  }
}
