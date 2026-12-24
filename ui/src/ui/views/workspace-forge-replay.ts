/**
 * Workspace › Replay — the rendered replay video of a UI Forge run (or of an
 * imported Workspace timeline).
 *
 *   workspace.replay.status  { runId }            → { status, files: { '16x9' | '9x16' | '<v>.components' | '<v>.sections' } } (polled while rendering)
 *   workspace.replay.render  { runId, variant, overlay } → starts a niced CPU render
 *
 * Overlay toggle: each level is its own video (the boxes are baked into the frames) —
 *   Elements (default, full) · Components (section + component boxes) · Sections (section boxes only).
 *   workspace.replay.importProject { directoryId } → app's git history → ext-run (then Live / Replay apply)
 */
import { LitElement, css, html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";

import { forgeSrc, type ForgeReplayStatus } from "../controllers/workspace-forge.js";
import type { GatewayBrowserClient } from "../gateway.js";
import { icons } from "../icons.js";
import { forgeBaseStyles } from "./workspace-forge-styles.js";

type Variant = "16x9" | "9x16";
type Level = "sections" | "components" | "elements";
type FileKey = Variant | `${Variant}.components` | `${Variant}.sections`;
const fileKey = (v: Variant, l: Level): FileKey => (l === "elements" ? v : `${v}.${l}`);
const EMPTY_FILES = (): Partial<Record<FileKey, string | null>> => ({});

type ImportJob = { runId: string; state: "importing" | "done" | "error"; step: number; steps: number; message: string };

const VARIANT_KEY = "infinibot.workspace.replay.variant";
const LEVEL_KEY = "infinibot.workspace.replay.overlay";
const LEVEL_LABEL: Record<Level, string> = { sections: "Sections", components: "Components", elements: "Elements" };

@customElement("ib-ws-forge-replay")
export class WsForgeReplay extends LitElement {
  @property({ attribute: false }) client: GatewayBrowserClient | null = null;
  /** UI Forge run / ext-run; empty = a normal Workspace app (import mode). */
  @property() runId = "";
  @property() runTitle = "";
  @property() directoryId = "";
  @property() directoryName = "";
  @property() ticket: string | null = null;

  @state() private variant: Variant = (localStorage.getItem(VARIANT_KEY) as Variant) === "9x16" ? "9x16" : "16x9";
  @state() private status: ForgeReplayStatus | null = null;
  @state() private level: Level = ((): Level => {
    const v = localStorage.getItem(LEVEL_KEY);
    return v === "sections" || v === "components" ? v : "elements";
  })();
  @state() private files: Partial<Record<FileKey, string | null>> = EMPTY_FILES();
  @state() private loading = false;
  @state() private error: string | null = null;
  @state() private starting = false;
  @state() private job: ImportJob | null = null;

  private pollTimer: ReturnType<typeof setTimeout> | null = null;

  static styles = [
    forgeBaseStyles,
    css`
      :host { height: 100%; }
      .wrap { height: 100%; display: flex; flex-direction: column; }
      .hdr { display: flex; align-items: center; gap: 9px; padding: 10px 12px; border-bottom: 1px solid var(--fx-stroke); flex-wrap: wrap; }
      .hdr-title { min-width: 0; display: flex; flex-direction: column; gap: 3px; }
      .hdr-title strong { font-size: 15px; letter-spacing: -0.01em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 48vw; }
      .hdr-title span { font-size: 10px; color: var(--fx-dim); }
      .body {
        flex: 1; min-height: 0; overflow: auto; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 14px; padding: 18px;
        background:
          radial-gradient(ellipse at 50% 0%, color-mix(in srgb, var(--fx-gold) 9%, transparent), transparent 55%),
          radial-gradient(ellipse at 50% 120%, rgba(122, 162, 255, 0.06), transparent 60%),
          color-mix(in srgb, var(--g-bg, #070707) 94%, #000);
      }
      .screen {
        position: relative; border-radius: 16px; overflow: hidden; background: #000;
        border: 1px solid color-mix(in srgb, var(--fx-gold) 26%, rgba(255, 255, 255, 0.08));
        box-shadow: 0 40px 110px rgba(0, 0, 0, 0.7), 0 0 0 6px rgba(255, 255, 255, 0.018), 0 0 60px color-mix(in srgb, var(--fx-gold) 10%, transparent);
      }
      .screen[data-v="16x9"] { width: min(100%, calc((100vh - 290px) * 16 / 9), 1280px); aspect-ratio: 16 / 9; }
      .screen[data-v="9x16"] { height: min(calc(100vh - 290px), 860px); aspect-ratio: 9 / 16; max-width: 100%; }
      .screen video { display: block; width: 100%; height: 100%; object-fit: contain; background: #000; }
      .poster { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px; padding: 24px; text-align: center;
        background: repeating-linear-gradient(135deg, rgba(255,255,255,.012) 0 12px, transparent 12px 24px), linear-gradient(180deg, rgba(255,255,255,.02), transparent); }
      .poster strong { font-size: 15px; }
      .poster span { font-size: 11.5px; color: var(--fx-dim); max-width: 380px; line-height: 1.55; }
      .render-card { width: min(520px, 100%); padding: 12px 14px; border-radius: 13px; border: 1px solid var(--fx-stroke); background: var(--fx-glass-2); box-shadow: var(--fx-elev-1); display: grid; gap: 8px; }
      .render-card .row { display: flex; align-items: center; gap: 8px; font-size: 11px; color: var(--fx-dim); }
      .render-card .row b { color: var(--fx-fg); }
      .meta { display: flex; gap: 8px; align-items: center; justify-content: center; flex-wrap: wrap; font-size: 10.5px; color: var(--fx-dim); }
      .steps { display: grid; gap: 6px; text-align: left; font-size: 11.5px; color: var(--fx-dim); margin: 4px 0 6px; }
      .steps div { display: flex; gap: 8px; align-items: baseline; }
      .steps b { color: var(--fx-gold); font-size: 10px; min-width: 16px; }
      .dot-missing { width: 5px; height: 5px; border-radius: 50%; background: var(--fx-dim); opacity: .55; margin-left: 2px; display: inline-block; }
      @media (max-width: 760px) {
        .hdr-title strong { max-width: 70vw; }
        .body { padding: 10px; justify-content: flex-start; }
        .screen[data-v="16x9"] { width: 100%; }
        .screen[data-v="9x16"] { height: min(72vh, 700px); }
      }
    `,
  ];

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.stopPoll();
  }

  protected willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("runId") || changed.has("client") || changed.has("directoryId")) {
      this.stopPoll();
      this.status = null;
      this.files = EMPTY_FILES();
      this.error = null;
      if (this.client && this.runId) void this.refresh();
      else if (this.client && this.directoryId) void this.refreshImport();
    }
  }

  private stopPoll(): void {
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = null;
  }

  private schedule(fn: () => void, ms: number): void {
    this.stopPoll();
    this.pollTimer = setTimeout(fn, ms);
  }

  private async refresh(): Promise<void> {
    if (!this.client || !this.runId) return;
    const runId = this.runId;
    this.loading = !this.status;
    try {
      const res = await this.client.request<{ status: ForgeReplayStatus | null; files: Partial<Record<FileKey, string | null>> }>(
        "workspace.replay.status",
        { runId },
      );
      if (runId !== this.runId) return;
      this.status = res.status;
      this.files = res.files ?? EMPTY_FILES();
      this.error = null;
      if (res.status?.state === "rendering") this.schedule(() => void this.refresh(), 2000);
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
    } finally {
      this.loading = false;
    }
  }

  private async render_(force: boolean): Promise<void> {
    if (!this.client || !this.runId) return;
    this.starting = true;
    this.error = null;
    try {
      await this.client.request("workspace.replay.render", { runId: this.runId, variant: this.variant, overlay: this.level, force });
      this.status = { state: "rendering", progress: 0.01, message: "starting renderer" };
      this.schedule(() => void this.refresh(), 1200);
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
    } finally {
      this.starting = false;
    }
  }

  private async refreshImport(): Promise<void> {
    if (!this.client || !this.directoryId) return;
    try {
      const res = await this.client.request<{ job: ImportJob | null }>("workspace.replay.importStatus", { directoryId: this.directoryId });
      this.job = res.job;
      if (res.job?.state === "importing") this.schedule(() => void this.refreshImport(), 2000);
    } catch {
      /* older gateway: no status */
    }
  }

  private async startImport(): Promise<void> {
    if (!this.client || !this.directoryId) return;
    this.starting = true;
    this.error = null;
    try {
      const job = await this.client.request<ImportJob>("workspace.replay.importProject", { directoryId: this.directoryId });
      this.job = job;
      this.dispatchEvent(new CustomEvent("forge-imported", { detail: { runId: job.runId }, bubbles: true, composed: true }));
      this.schedule(() => void this.refreshImport(), 2000);
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
    } finally {
      this.starting = false;
    }
  }

  private setVariant(v: Variant): void {
    this.variant = v;
    try {
      localStorage.setItem(VARIANT_KEY, v);
    } catch {
      /* storage disabled */
    }
  }

  private setLevel(l: Level): void {
    this.level = l;
    try {
      localStorage.setItem(LEVEL_KEY, l);
    } catch {
      /* storage disabled */
    }
  }

  render(): TemplateResult {
    return html`<div class="fx-panel wrap" data-testid="forge-replay">${this.runId ? this.renderRun() : this.renderImport()}</div>`;
  }

  private renderRun(): TemplateResult {
    const file = forgeSrc(this.files[fileKey(this.variant, this.level)] ?? null, this.ticket);
    const rendering = this.status?.state === "rendering";
    const failed = this.status?.state === "error";
    const pct = Math.round((this.status?.progress ?? 0) * 100);
    const download = file ? `${file}${file.includes("?") ? "&" : "?"}download=1` : null;
    return html`
      <header class="hdr">
        <span class="fx-eyebrow">${icons.filmStrip}Replay</span>
        <div class="hdr-title"><strong title=${this.runTitle || this.runId}>${this.runTitle || this.runId}</strong><span>${this.runId}</span></div>
        <span class="fx-spacer"></span>
        <div class="fx-seg" aria-label="Aspect ratio">
          <button class=${this.variant === "16x9" ? "on" : ""} data-testid="replay-16x9" @click=${() => this.setVariant("16x9")}>${icons.monitor}16:9</button>
          <button class=${this.variant === "9x16" ? "on" : ""} data-testid="replay-9x16" @click=${() => this.setVariant("9x16")}>${icons.smartphone}9:16</button>
        </div>
        <div class="fx-seg" aria-label="Overlay depth" data-testid="replay-overlay">
          ${(["sections", "components", "elements"] as const).map(
            (l) => html`<button class=${this.level === l ? "on" : ""} data-testid=${`replay-overlay-${l}`}
              title=${l === "sections" ? "Section boxes only" : l === "components" ? "Sections + kit components and cards" : "Sections, components and elements (headings, buttons, stats, gaps)"}
              @click=${() => this.setLevel(l)}>${l === "sections" ? icons.layoutGrid : nothing}${LEVEL_LABEL[l]}${this.files[fileKey(this.variant, l)] ? nothing : html`<i class="dot-missing" title="not rendered yet"></i>`}</button>`,
          )}
        </div>
        <button class="fx-btn ${file ? "" : "fx-btn--gold"}" data-testid="replay-render" ?disabled=${rendering || this.starting}
          title=${file ? "Render this variant again from the latest run state" : "Render the replay on the CPU (takes a few minutes)"}
          @click=${() => void this.render_(Boolean(file))}>
          ${rendering || this.starting ? icons.loader : icons.clapperboard}${rendering ? "Rendering…" : file ? "Re-render" : "Render"}
        </button>
        ${download
          ? html`<a class="fx-btn fx-icon-btn" title="Download MP4" data-testid="replay-download" href=${download} download>${icons.download}</a>`
          : nothing}
      </header>
      ${this.error ? html`<div class="fx-err">${this.error}</div>` : nothing}
      <div class="body">
        <div class="screen" data-v=${this.variant}>
          ${file
            ? html`<video data-testid="replay-video" src=${file} controls playsinline preload="metadata"></video>`
            : html`<div class="poster">
                <span class="fx-empty-icon">${rendering ? icons.loader : icons.filmStrip}</span>
                <strong>${rendering ? "Rendering replay" : this.loading ? "Checking replay" : `No ${this.variant === "16x9" ? "16:9" : "9:16"} · ${LEVEL_LABEL[this.level]} replay yet`}</strong>
                <span>${rendering
                  ? "The CPU renderer stitches every round's screenshots, slot boxes and agent actions into a video. It keeps running if you leave."
                  : "Render turns this run's rounds, agent actions and score changes into a shareable video."}</span>
              </div>`}
        </div>
        ${rendering || failed
          ? html`<div class="render-card" data-testid="replay-progress">
              <div class="row"><b>${failed ? "Render failed" : `Rendering · ${pct}%`}</b><span class="fx-spacer"></span><span>${this.status?.message ?? ""}</span></div>
              ${failed ? nothing : html`<div class="fx-progress"><i style="width:${Math.max(2, pct)}%"></i></div>`}
            </div>`
          : file
            ? html`<div class="meta"><span>${this.variant === "16x9" ? "1920×1080 landscape" : "1080×1920 vertical"}</span><span>·</span><span>${LEVEL_LABEL[this.level]} overlay</span><span>·</span><span>H.264 MP4</span></div>`
            : nothing}
      </div>
    `;
  }

  private renderImport(): TemplateResult {
    const job = this.job;
    const importing = job?.state === "importing";
    const pct = job?.steps ? Math.round((job.step / job.steps) * 100) : 4;
    return html`
      <header class="hdr">
        <span class="fx-eyebrow">${icons.filmStrip}Replay</span>
        <div class="hdr-title"><strong>${this.directoryName || "This app"}</strong><span>Workspace app</span></div>
      </header>
      ${this.error ? html`<div class="fx-err">${this.error}</div>` : nothing}
      <div class="body">
        <div class="fx-empty" style="max-width:520px">
          <span class="fx-empty-icon">${icons.clockRotate}</span>
          <strong>Import this app's timeline</strong>
          <span>Replays are built from a run's history. Import turns this app's git commits and Claude Coder checkpoints into rounds, screenshots each step at 1440 and 390, then Live and Replay work just like a UI Forge run.</span>
          <div class="steps">
            <div><b>1</b>Up to 12 evenly sampled commits / agent checkpoints</div>
            <div><b>2</b>Each step built or served in a temp checkout, screenshotted headless (CPU)</div>
            <div><b>3</b>Temp checkouts deleted; only the PNGs are kept</div>
          </div>
          ${importing
            ? html`<div class="render-card" style="width:100%">
                <div class="row"><b>Importing · ${job!.step}/${job!.steps || "?"}</b><span class="fx-spacer"></span><span>${job!.message}</span></div>
                <div class="fx-progress"><i style="width:${pct}%"></i></div>
              </div>`
            : nothing}
          ${job?.state === "error" ? html`<div class="fx-err" style="margin:0">${job.message}</div>` : nothing}
          <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:center">
            <button class="fx-btn fx-btn--gold" data-testid="replay-import" ?disabled=${!this.directoryId || importing || this.starting} @click=${() => void this.startImport()}>
              ${importing || this.starting ? icons.loader : icons.download}${importing ? "Importing…" : job?.state === "done" ? "Import again" : "Import timeline"}
            </button>
            ${job?.runId
              ? html`<button class="fx-btn" @click=${() => this.dispatchEvent(new CustomEvent("forge-open-run", { detail: { runId: job.runId, stage: job.state === "done" ? "replay" : "live" }, bubbles: true, composed: true }))}>
                  ${icons.activity}${job.state === "done" ? "Open imported timeline" : "Watch import live"}
                </button>`
              : nothing}
          </div>
        </div>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "ib-ws-forge-replay": WsForgeReplay;
  }
}
