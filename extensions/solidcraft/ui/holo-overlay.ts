/**
 * <solidcraft-holo-overlay> — the transparent, draggable, resizable
 * holographic CAD viewer that floats over any page (and over the holographic
 * HUD's camera backdrop), following live MCP builds.
 *
 * Sits above the HUD stage (2147482900) and below the hand-control dock and
 * cursor (2147482990+), so hand control can drive it.
 */
import { css, html, LitElement, nothing, unsafeCSS } from "lit";

import { draggableOverlayStyles, makeDraggableOverlay, type DraggableOverlayHandle } from "../../../ui/src/ui/lib/draggable-overlay.js";
import "./viewer.js";
import { icon } from "./icons.js";
import type { Client, Design, FrameEvent } from "./shared.js";

const SIZE_KEY = "infinibot:solidcraft:holo-size";
const PREFS_KEY = "infinibot:solidcraft:holo-prefs";

export class SolidcraftHoloOverlay extends LitElement {
  static properties = {
    client: { attribute: false },
    designId: { type: String },
    designs: { state: true },
    frame: { state: true },
    follow: { state: true },
    glass: { state: true },
    status: { state: true },
  };

  declare client: Client | null;
  declare designId: string;
  declare designs: Design[];
  declare frame: FrameEvent | null;
  declare follow: boolean;
  /** 0 = fully transparent backdrop, 1 = frosted glass. */
  declare glass: number;
  declare status: string;

  private drag?: DraggableOverlayHandle;
  private unsub?: () => void;
  private resizing: { x: number; y: number; w: number; h: number } | null = null;

  constructor() {
    super();
    this.client = null;
    this.designId = "";
    this.designs = [];
    this.frame = null;
    this.status = "";
    let prefs: { follow?: boolean; glass?: number } = {};
    try {
      prefs = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}");
    } catch {
      /* defaults */
    }
    this.follow = prefs.follow !== false;
    this.glass = typeof prefs.glass === "number" ? prefs.glass : 0.4;
  }

  static styles = [
    unsafeCSS(draggableOverlayStyles),
    css`
      :host { position: fixed; z-index: 2147482950; right: 28px; top: 88px; width: 520px; height: 460px; min-width: 280px; min-height: 260px; max-width: calc(100vw - 16px); max-height: calc(100vh - 16px); display: block; color: #e0f2fe; font-family: var(--font-body, system-ui); }
      .shell { position: absolute; inset: 0; border-radius: 18px; overflow: hidden; display: flex; flex-direction: column;
        background: color-mix(in srgb, #040b18 calc(var(--glass) * 100%), transparent);
        backdrop-filter: blur(calc(var(--glass) * 14px));
        border: 1px solid color-mix(in srgb, var(--accent, #7dd3fc) 45%, transparent);
        box-shadow: 0 0 0 1px color-mix(in srgb, #a78bfa 18%, transparent) inset, 0 0 32px -6px color-mix(in srgb, var(--accent, #7dd3fc) 45%, transparent); }
      .shell::before { content: ""; position: absolute; inset: 0; pointer-events: none; z-index: 1; border-radius: inherit;
        background: linear-gradient(180deg, color-mix(in srgb, var(--accent, #7dd3fc) 10%, transparent), transparent 22%, transparent 78%, color-mix(in srgb, #a78bfa 10%, transparent)); }
      .corner { position: absolute; width: 18px; height: 18px; border-color: var(--accent, #7dd3fc); border-style: solid; z-index: 3; pointer-events: none; opacity: .9; }
      .tl { left: 6px; top: 6px; border-width: 2px 0 0 2px; border-top-left-radius: 8px; }
      .tr { right: 6px; top: 6px; border-width: 2px 2px 0 0; border-top-right-radius: 8px; }
      .bl { left: 6px; bottom: 6px; border-width: 0 0 2px 2px; border-bottom-left-radius: 8px; }
      header { position: relative; z-index: 4; display: flex; align-items: center; gap: 8px; padding: 10px 12px 8px 14px; background: linear-gradient(180deg, color-mix(in srgb, #030814 78%, transparent), color-mix(in srgb, #030814 35%, transparent)); border-bottom: 1px solid color-mix(in srgb, var(--accent, #7dd3fc) 22%, transparent); }
      .title { flex: 1; min-width: 0; display: flex; flex-direction: column; }
      .title b { font-size: 13px; letter-spacing: .12em; text-transform: uppercase; color: var(--accent, #7dd3fc); text-shadow: 0 0 12px color-mix(in srgb, var(--accent, #7dd3fc) 70%, transparent); }
      .title span { font-size: 12px; color: #bae6fd; opacity: .85; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
      button { all: unset; box-sizing: border-box; cursor: pointer; min-width: 36px; height: 36px; padding: 0 8px; border-radius: 10px; display: inline-flex; align-items: center; justify-content: center; gap: 6px; font-size: 12px; border: 1px solid color-mix(in srgb, var(--accent, #7dd3fc) 30%, transparent); background: color-mix(in srgb, #040b18 50%, transparent); }
      button:hover { border-color: var(--accent, #7dd3fc); }
      button[aria-pressed="true"] { background: color-mix(in srgb, var(--accent, #7dd3fc) 22%, transparent); }
      button:focus-visible, select:focus-visible { outline: 2px solid var(--accent, #7dd3fc); outline-offset: 1px; }
      select { height: 32px; border-radius: 10px; border: 1px solid color-mix(in srgb, var(--accent, #7dd3fc) 30%, transparent); background: color-mix(in srgb, #040b18 60%, transparent); color: inherit; padding: 0 8px; font: inherit; font-size: 12px; max-width: 46%; }
      .sub { position: relative; z-index: 4; display: flex; gap: 8px; align-items: center; padding: 6px 12px 6px 14px; font-size: 12px; background: color-mix(in srgb, #030814 35%, transparent); }
      .sub input { width: 70px; accent-color: var(--accent, #7dd3fc); }
      .sub .sp { flex: 1; }
      solidcraft-viewer { position: relative; flex: 1; min-height: 0; z-index: 2; border-radius: 0; }
      .grip { position: absolute; right: 2px; bottom: 2px; width: 28px; height: 28px; z-index: 5; cursor: nwse-resize; touch-action: none; display: grid; place-items: center; }
      .grip::after { content: ""; width: 14px; height: 14px; border-right: 2px solid var(--accent, #7dd3fc); border-bottom: 2px solid var(--accent, #7dd3fc); border-bottom-right-radius: 6px; }
      .msg { position: absolute; z-index: 4; left: 14px; right: 14px; bottom: 66px; font-size: 12px; padding: 8px 10px; border-radius: 10px; background: color-mix(in srgb, #3b0a0a 70%, transparent); border: 1px solid #f8717188; }
      .sub { white-space: nowrap; }
      @media (max-width: 600px) {
        :host { right: 8px; left: 8px; width: auto; top: 72px; height: 60vh; }
        select { max-width: none; flex: 1; min-width: 0; }
        .title { flex: 0 0 auto; }
        .title span { display: none; }
        .sub label input { width: 56px; }
      }
    `,
  ];

  connectedCallback(): void {
    super.connectedCallback();
    try {
      const s = JSON.parse(localStorage.getItem(SIZE_KEY) ?? "null") as { w: number; h: number } | null;
      if (s && window.innerWidth > 600) {
        this.style.width = `${Math.min(s.w, window.innerWidth - 16)}px`;
        this.style.height = `${Math.min(s.h, window.innerHeight - 16)}px`;
      }
    } catch {
      /* default size */
    }
    if (this.client) this.bind();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.drag?.destroy();
    this.unsub?.();
    this.unsub = undefined;
  }

  protected firstUpdated(): void {
    const handle = this.renderRoot.querySelector<HTMLElement>("header");
    this.drag = makeDraggableOverlay(this, "solidcraft-holo", { handle });
    // Phones: full-width sheet, never a desktop position or size.
    if (window.innerWidth <= 600) {
      this.drag.reset();
      this.style.removeProperty("width");
      this.style.removeProperty("height");
    }
  }

  protected updated(changed: Map<PropertyKey, unknown>): void {
    if (changed.has("client") && this.client && !this.unsub) this.bind();
    if (changed.has("follow") || changed.has("glass")) {
      try {
        localStorage.setItem(PREFS_KEY, JSON.stringify({ follow: this.follow, glass: this.glass }));
      } catch {
        /* private mode */
      }
    }
  }

  private bind(): void {
    if (!this.client) return;
    void this.load();
    this.unsub = this.client.subscribe?.((evt) => {
      if (evt.event === "solidcraft.frame") this.onFrame(evt.payload as FrameEvent);
      else if (evt.event === "solidcraft.designs.changed") void this.load();
    });
  }

  /** Called by the host too (it may have seen the frame first). */
  onFrame(f: FrameEvent | null): void {
    if (!f?.designId) return;
    if (this.follow && f.designId !== this.designId) this.designId = f.designId;
    if (f.designId === this.designId) this.frame = f;
  }

  private async load(): Promise<void> {
    try {
      const r = await this.client!.request<{ designs: Design[]; status: { installed: boolean; error: string | null } }>("solidcraft.list", {});
      this.designs = r.designs;
      this.status = r.status.installed ? "" : (r.status.error ?? "SolidCraft is not installed.");
      if (!this.designId && r.designs[0]) this.designId = r.designs[0].id;
    } catch (e) {
      this.status = e instanceof Error ? e.message : String(e);
    }
  }

  private close(): void {
    this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
  }

  private onGripDown(e: PointerEvent): void {
    e.preventDefault();
    e.stopPropagation();
    const r = this.getBoundingClientRect();
    // The app shell may zoom <body>; pointer pixels are zoomed, CSS sizes are not.
    const z = this.offsetWidth ? r.width / this.offsetWidth : 1;
    const left = parseFloat(this.style.left) || r.left / z;
    const top = parseFloat(this.style.top) || r.top / z;
    // Pin the top-left corner so resizing grows right/down.
    this.style.left = `${left}px`;
    this.style.top = `${top}px`;
    this.style.right = "auto";
    this.style.transform = "none";
    this.resizing = { x: e.clientX, y: e.clientY, w: this.offsetWidth, h: this.offsetHeight };
    const maxW = window.innerWidth / z - left - 4;
    const maxH = window.innerHeight / z - top - 4;
    const move = (ev: PointerEvent) => {
      if (!this.resizing) return;
      const w = Math.max(280, Math.min(maxW, this.resizing.w + (ev.clientX - this.resizing.x) / z));
      const h = Math.max(260, Math.min(maxH, this.resizing.h + (ev.clientY - this.resizing.y) / z));
      this.style.width = `${w}px`;
      this.style.height = `${h}px`;
    };
    const up = () => {
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", up, true);
      this.resizing = null;
      try {
        localStorage.setItem(SIZE_KEY, JSON.stringify({ w: this.offsetWidth, h: this.offsetHeight }));
      } catch {
        /* private mode */
      }
    };
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
  }

  render() {
    const d = this.designs.find((x) => x.id === this.designId) ?? null;
    const f = this.frame && this.frame.designId === this.designId ? this.frame : null;
    const building = !!f && !f.done;
    const url = f?.url ?? d?.liveUrl ?? "";
    const label = f ? (f.done ? (f.error ? "Build failed" : `rev ${f.rev}`) : `Step ${f.step}/${f.total} · ${f.label}`) : d?.rev ? `rev ${d.rev}` : "";
    return html`<div class="shell" style="--glass:${this.glass}">
      <i class="corner tl"></i><i class="corner tr"></i><i class="corner bl"></i>
      <header class="drag-overlay-handle">
        <div class="title"><b>Holo CAD</b><span>${d ? d.name : "No design"}${d?.projectName ? ` · ${d.projectName}` : ""}</span></div>
        <select aria-label="Design" @change=${(e: Event) => {
          this.designId = (e.target as HTMLSelectElement).value;
          this.frame = null;
        }}>
          ${this.designs.length ? nothing : html`<option value="">No designs</option>`}
          ${this.designs.map((x) => html`<option value=${x.id} ?selected=${x.id === this.designId}>${x.name}</option>`)}
        </select>
        <button title="Open the 3D CAD page" aria-label="Open the 3D CAD page" @click=${() => {
          window.history.pushState({}, "", `/solidcraft${d ? `?design=${encodeURIComponent(d.id)}` : ""}`);
          window.dispatchEvent(new PopStateEvent("popstate"));
        }}>${icon("external")}</button>
        <button title="Close" aria-label="Close holo viewer" @click=${() => this.close()}>${icon("close")}</button>
      </header>
      <div class="sub">
        <button aria-pressed=${this.follow} title="Switch to whatever an agent is building" @click=${() => (this.follow = !this.follow)}>${icon("follow")}Follow builds</button>
        <span class="sp"></span>
        <label>Glass <input type="range" min="0" max="0.9" step="0.05" .value=${String(this.glass)} @input=${(e: Event) => (this.glass = Number((e.target as HTMLInputElement).value))} aria-label="Backdrop opacity" /></label>
      </div>
      ${this.status ? html`<div class="msg">${this.status}</div>` : nothing}
      <solidcraft-viewer holo compact .url=${url} ?building=${building} .label=${label} .progress=${building && f ? f.step / Math.max(f.total, 1) : -1}></solidcraft-viewer>
      <div class="grip" title="Resize" @pointerdown=${(e: PointerEvent) => this.onGripDown(e)}></div>
    </div>`;
  }
}

if (!customElements.get("solidcraft-holo-overlay")) customElements.define("solidcraft-holo-overlay", SolidcraftHoloOverlay);
