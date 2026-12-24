/**
 * <office-asset-picker kind="agent-image" agentId="main">
 *
 * Shared image picker for the agent office + mesh map: upload any image
 * (drag-drop or file input, preview, progress) or make one with FlyPic
 * (prompt, style chips, Generate with progress, recent FlyPic library
 * images). Fires `asset-selected` {url, source, flypicJobId?} — bubbles and
 * composes, so hosts can listen on any ancestor.
 *
 * RPCs: office.asset.upload / office.asset.generate (office-client.ts) and
 * the FlyPic plugin's flypic.feed.list for the recent grid.
 */
import { LitElement, css, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";

import { gatewayCall } from "../gateway-client.js";
import { icons } from "../icons.js";
import {
  OFFICE_GENERATE_STYLES,
  createOfficeClient,
  fileToBase64,
  validateOfficeUpload,
  type OfficeAssetKind,
  type OfficeClient,
  type OfficeGenerateStyle,
} from "../views/office3d/office-client.js";

export const ASSET_SELECTED_EVENT = "asset-selected";
export type AssetSelectedDetail = {
  url: string;
  source: "upload" | "flypic" | "flypic-library";
  kind: OfficeAssetKind;
  agentId?: string;
  flypicJobId?: string;
};

type FeedItem = { id: string; url: string; prompt?: string; type?: string };
type FeedResult = { connected?: boolean; siteUrl?: string; items?: FeedItem[] };
type FeedRpc = (params: Record<string, unknown>) => Promise<FeedResult>;

const DEFAULT_STYLE: Record<OfficeAssetKind, OfficeGenerateStyle> = {
  "agent-image": "3d-avatar",
  background: "background-scene",
  decoration: "isometric-room",
};
const KIND_LABEL: Record<OfficeAssetKind, string> = {
  "agent-image": "agent image",
  background: "background",
  decoration: "decoration",
};
const PROMPT_HINT: Record<OfficeAssetKind, string> = {
  "agent-image": "A confident trader in a navy suit with gold accents",
  background: "Luxury penthouse office at night, city skyline",
  decoration: "Potted monstera plant in a brass planter",
};

@customElement("office-asset-picker")
export class OfficeAssetPicker extends LitElement {
  @property({ type: String }) kind: OfficeAssetKind = "agent-image";
  @property({ type: String, attribute: "agentid" }) agentId = "";
  @property({ type: String }) tab: "upload" | "flypic" = "upload";
  /** Injectable for tests/harnesses; defaults to the app gateway. */
  @property({ attribute: false }) client: OfficeClient | null = null;
  @property({ attribute: false }) feedRpc: FeedRpc | null = null;

  @state() private file: File | null = null;
  @state() private previewUrl = "";
  @state() private dragOver = false;
  @state() private uploadPhase: "idle" | "reading" | "uploading" | "done" = "idle";
  @state() private uploadPct = 0;
  @state() private uploadedUrl = "";
  @state() private prompt = "";
  @state() private genStyle: OfficeGenerateStyle | null = null;
  @state() private generating = false;
  @state() private genElapsed = 0;
  @state() private generated: { url: string; flypicJobId: string } | null = null;
  @state() private feed: FeedItem[] = [];
  @state() private feedState: "idle" | "loading" | "ready" | "disconnected" | "error" = "idle";
  @state() private error = "";

  private genTimer: ReturnType<typeof setInterval> | null = null;

  private get api(): OfficeClient {
    return this.client ?? (this.client = createOfficeClient());
  }
  private get activeStyle(): OfficeGenerateStyle {
    return this.genStyle ?? DEFAULT_STYLE[this.kind];
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    if (this.genTimer) clearInterval(this.genTimer);
    if (this.previewUrl) URL.revokeObjectURL(this.previewUrl);
  }

  override updated(changed: Map<string, unknown>): void {
    if (changed.has("tab") && this.tab === "flypic" && this.feedState === "idle") void this.loadFeed();
  }

  // ── upload ───────────────────────────────────────────────────────────────

  private pickFile(file: File | null | undefined) {
    if (!file) return;
    this.error = "";
    this.uploadedUrl = "";
    this.uploadPhase = "idle";
    const problem = validateOfficeUpload(file);
    if (problem) {
      this.error = problem;
      return;
    }
    if (this.previewUrl) URL.revokeObjectURL(this.previewUrl);
    this.file = file;
    this.previewUrl = URL.createObjectURL(file);
  }

  private onDrop(e: DragEvent) {
    e.preventDefault();
    this.dragOver = false;
    this.pickFile(e.dataTransfer?.files?.[0]);
  }

  private async upload() {
    if (!this.file) return;
    this.error = "";
    try {
      this.uploadPhase = "reading";
      this.uploadPct = 15;
      const dataBase64 = await fileToBase64(this.file);
      this.uploadPhase = "uploading";
      this.uploadPct = 55;
      const tick = setInterval(() => (this.uploadPct = Math.min(92, this.uploadPct + 6)), 250);
      try {
        const res = await this.api.assetUpload({
          kind: this.kind,
          ...(this.agentId ? { agentId: this.agentId } : {}),
          filename: this.file.name.replace(/[\\/]/g, "_") || "image",
          dataBase64,
          mime: this.file.type,
        });
        this.uploadPct = 100;
        this.uploadPhase = "done";
        this.uploadedUrl = res.url;
        this.select({ url: res.url, source: "upload" });
      } finally {
        clearInterval(tick);
      }
    } catch (err) {
      this.uploadPhase = "idle";
      this.uploadPct = 0;
      this.error = err instanceof Error ? err.message : String(err);
    }
  }

  // ── FlyPic ───────────────────────────────────────────────────────────────

  private async loadFeed() {
    this.feedState = "loading";
    try {
      const rpc: FeedRpc =
        this.feedRpc ?? ((p) => gatewayCall<FeedResult>("flypic.feed.list", p));
      const res = await rpc({ mediaType: "image", limit: 12 });
      if (res.connected === false) {
        this.feedState = "disconnected";
        return;
      }
      this.feed = (res.items ?? []).filter(
        (i) => typeof i.url === "string" && (/^https?:\/\//i.test(i.url) || /^\/(?!\/)/.test(i.url)),
      );
      this.feedState = "ready";
    } catch {
      this.feedState = "error";
    }
  }

  private async generate() {
    const prompt = this.prompt.trim();
    if (!prompt || this.generating) return;
    this.error = "";
    this.generated = null;
    this.generating = true;
    this.genElapsed = 0;
    const started = Date.now();
    this.genTimer = setInterval(() => (this.genElapsed = Math.round((Date.now() - started) / 1000)), 500);
    try {
      const res = await this.api.assetGenerate({
        kind: this.kind,
        ...(this.agentId ? { agentId: this.agentId } : {}),
        prompt,
        style: this.activeStyle,
      });
      this.generated = { url: res.url, flypicJobId: res.flypicJobId };
      this.select({ url: res.url, source: "flypic", flypicJobId: res.flypicJobId });
      void this.loadFeed();
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
    } finally {
      this.generating = false;
      if (this.genTimer) clearInterval(this.genTimer);
      this.genTimer = null;
    }
  }

  private select(d: Omit<AssetSelectedDetail, "kind" | "agentId">) {
    const detail: AssetSelectedDetail = { ...d, kind: this.kind, ...(this.agentId ? { agentId: this.agentId } : {}) };
    this.dispatchEvent(new CustomEvent<AssetSelectedDetail>(ASSET_SELECTED_EVENT, { detail, bubbles: true, composed: true }));
  }

  // ── render ───────────────────────────────────────────────────────────────

  override render() {
    return html`
      <div class="panel" part="panel">
        <header>
          <div class="title">
            <span class="badge">${icons.image}</span>
            <div>
              <h3>Choose ${KIND_LABEL[this.kind]}</h3>
              <p>${this.agentId ? html`For <b>${this.agentId}</b> · ` : nothing}Upload or create with FlyPic</p>
            </div>
          </div>
          <div class="tabs" role="tablist">
            <button role="tab" aria-selected=${this.tab === "upload"} class=${this.tab === "upload" ? "on" : ""} @click=${() => (this.tab = "upload")}>
              ${icons.upload}<span>Upload</span>
            </button>
            <button role="tab" aria-selected=${this.tab === "flypic"} class=${this.tab === "flypic" ? "on" : ""} @click=${() => (this.tab = "flypic")}>
              ${icons.sparkles}<span>FlyPic</span>
            </button>
          </div>
        </header>
        ${this.error ? html`<div class="err" role="alert">${icons.alertCircle}<span>${this.error}</span></div>` : nothing}
        ${this.tab === "upload" ? this.renderUpload() : this.renderFlypic()}
      </div>
    `;
  }

  private renderUpload() {
    const busy = this.uploadPhase === "reading" || this.uploadPhase === "uploading";
    return html`
      <label
        class="drop ${this.dragOver ? "over" : ""} ${this.previewUrl ? "has" : ""}"
        @dragover=${(e: DragEvent) => {
          e.preventDefault();
          this.dragOver = true;
        }}
        @dragleave=${() => (this.dragOver = false)}
        @drop=${this.onDrop}
      >
        <input
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          @change=${(e: Event) => this.pickFile((e.target as HTMLInputElement).files?.[0])}
        />
        ${this.previewUrl
          ? html`<img class="preview" src=${this.previewUrl} alt="Selected image preview" />
              <span class="file">${this.file?.name} · ${((this.file?.size ?? 0) / 1024 / 1024).toFixed(2)} MB</span>`
          : html`<span class="drop-icon">${icons.upload}</span>
              <strong>Drop an image here</strong>
              <span class="hint">or click to browse · PNG, JPEG, WebP, GIF · up to 15 MB</span>`}
      </label>
      ${this.uploadPhase !== "idle"
        ? html`<div class="progress" aria-label="Upload progress"><i style="width:${this.uploadPct}%"></i></div>
            <div class="status">${this.uploadPhase === "done" ? html`${icons.check} Saved and selected` : this.uploadPhase === "reading" ? "Reading file…" : "Uploading…"}</div>`
        : nothing}
      <div class="actions">
        ${this.previewUrl
          ? html`<button class="ghost" ?disabled=${busy} @click=${() => {
              this.file = null;
              if (this.previewUrl) URL.revokeObjectURL(this.previewUrl);
              this.previewUrl = "";
              this.uploadPhase = "idle";
            }}>${icons.x}<span>Clear</span></button>`
          : nothing}
        <button class="primary" ?disabled=${!this.file || busy || this.uploadPhase === "done"} @click=${this.upload}>
          ${busy ? html`<span class="spin">${icons.loader}</span>` : icons.check}<span>${this.uploadPhase === "done" ? "Selected" : "Use this image"}</span>
        </button>
      </div>
    `;
  }

  private renderFlypic() {
    return html`
      <div class="field">
        <textarea
          rows="3"
          placeholder=${PROMPT_HINT[this.kind]}
          .value=${this.prompt}
          ?disabled=${this.generating}
          @input=${(e: Event) => (this.prompt = (e.target as HTMLTextAreaElement).value)}
          @keydown=${(e: KeyboardEvent) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void this.generate();
          }}
        ></textarea>
      </div>
      <div class="chips" role="radiogroup" aria-label="Style">
        ${OFFICE_GENERATE_STYLES.map(
          (s) => html`<button role="radio" aria-checked=${this.activeStyle === s.id} class="chip ${this.activeStyle === s.id ? "on" : ""}" ?disabled=${this.generating} @click=${() => (this.genStyle = s.id)}>${s.label}</button>`,
        )}
      </div>
      <div class="actions">
        <button class="primary" ?disabled=${!this.prompt.trim() || this.generating} @click=${this.generate}>
          ${this.generating ? html`<span class="spin">${icons.loader}</span>` : icons.wand}
          <span>${this.generating ? `Generating… ${this.genElapsed}s` : "Generate"}</span>
        </button>
      </div>
      ${this.generating
        ? html`<div class="progress indeterminate" aria-label="Generating"><i></i></div>
            <div class="status">FlyPic is creating your ${KIND_LABEL[this.kind]} — usually 10–60 s</div>`
        : nothing}
      ${this.generated
        ? html`<div class="result">
            <img src=${this.generated.url} alt="Generated ${KIND_LABEL[this.kind]}" />
            <div class="status">${icons.check} Generated and selected</div>
          </div>`
        : nothing}
      <div class="section">
        <div class="section-head">
          <span>Recent from your FlyPic library</span>
          <button class="icon" title="Refresh" aria-label="Refresh library" @click=${this.loadFeed}>${icons.refresh}</button>
        </div>
        ${this.renderFeed()}
      </div>
    `;
  }

  private renderFeed() {
    if (this.feedState === "loading" && !this.feed.length) {
      return html`<div class="grid">${Array.from({ length: 6 }, () => html`<div class="tile skeleton"></div>`)}</div>`;
    }
    if (this.feedState === "disconnected") return html`<div class="empty">Connect FlyPic on the FlyPic page to see your library.</div>`;
    if (this.feedState === "error") return html`<div class="empty">Couldn't load your FlyPic library.</div>`;
    if (!this.feed.length) return html`<div class="empty">No FlyPic images yet. Generate one above.</div>`;
    return html`<div class="grid">
      ${this.feed.map(
        (item) => html`<button class="tile" title=${item.prompt ?? ""} @click=${() => this.select({ url: item.url, source: "flypic-library" })}>
          <img src=${item.url} alt=${item.prompt ?? "FlyPic image"} decoding="async" />
        </button>`,
      )}
    </div>`;
  }

  static override styles = css`
    :host {
      display: block;
      --op-gold: #d4af6a;
      --op-gold-soft: rgba(212, 175, 106, 0.14);
      --op-stroke: rgba(255, 255, 255, 0.08);
      --op-stroke-strong: rgba(255, 255, 255, 0.16);
      --op-text: var(--text, #f4f1ea);
      --op-muted: var(--muted, rgba(244, 241, 234, 0.58));
      color: var(--op-text);
      font: 14px/1.45 var(--font-sans, Inter, system-ui, sans-serif);
    }
    .panel {
      background: linear-gradient(160deg, rgba(28, 26, 22, 0.82), rgba(12, 12, 14, 0.88));
      border: 1px solid var(--op-stroke-strong);
      border-radius: 18px;
      padding: 18px;
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.06);
      backdrop-filter: blur(22px) saturate(140%);
      -webkit-backdrop-filter: blur(22px) saturate(140%);
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    header { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
    .title { display: flex; gap: 12px; align-items: center; min-width: 0; }
    .badge {
      width: 38px; height: 38px; border-radius: 12px; display: grid; place-items: center;
      background: var(--op-gold-soft); color: var(--op-gold); border: 1px solid rgba(212, 175, 106, 0.3);
      flex-shrink: 0;
    }
    h3 { margin: 0; font-size: 15px; font-weight: 600; letter-spacing: 0.01em; }
    header p { margin: 2px 0 0; color: var(--op-muted); font-size: 12.5px; }
    header p b { color: var(--op-text); font-weight: 600; }
    .tabs { display: inline-flex; padding: 3px; gap: 2px; border-radius: 12px; background: rgba(255, 255, 255, 0.04); border: 1px solid var(--op-stroke); }
    .tabs button {
      all: unset; cursor: pointer; display: inline-flex; align-items: center; gap: 6px;
      padding: 7px 12px; border-radius: 9px; color: var(--op-muted); font-size: 13px; font-weight: 500;
      transition: background 0.18s, color 0.18s;
    }
    .tabs button:hover { color: var(--op-text); }
    .tabs button.on { background: rgba(212, 175, 106, 0.16); color: var(--op-gold); box-shadow: inset 0 0 0 1px rgba(212, 175, 106, 0.28); }
    .tabs button:focus-visible, button:focus-visible, textarea:focus-visible, .drop:focus-within { outline: 2px solid var(--op-gold); outline-offset: 2px; }
    .err {
      display: flex; gap: 8px; align-items: flex-start; padding: 10px 12px; border-radius: 12px;
      background: rgba(239, 68, 68, 0.1); border: 1px solid rgba(239, 68, 68, 0.3); color: #fca5a5; font-size: 13px;
    }
    .drop {
      position: relative; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px;
      min-height: 200px; padding: 22px; border-radius: 14px; cursor: pointer; text-align: center;
      border: 1.5px dashed var(--op-stroke-strong);
      background: radial-gradient(120% 90% at 50% 0%, rgba(212, 175, 106, 0.08), transparent 60%), rgba(255, 255, 255, 0.02);
      transition: border-color 0.18s, background 0.18s;
    }
    .drop:hover, .drop.over { border-color: rgba(212, 175, 106, 0.6); background-color: rgba(212, 175, 106, 0.05); }
    .drop input { position: absolute; inset: 0; opacity: 0; cursor: pointer; }
    .drop-icon { width: 48px; height: 48px; border-radius: 14px; display: grid; place-items: center; background: var(--op-gold-soft); color: var(--op-gold); margin-bottom: 4px; }
    .drop-icon svg { width: 22px; height: 22px; }
    .drop strong { font-weight: 600; }
    .hint, .file { color: var(--op-muted); font-size: 12.5px; }
    .preview { max-width: 100%; max-height: 240px; border-radius: 10px; object-fit: contain; box-shadow: 0 10px 30px rgba(0, 0, 0, 0.4); }
    .progress { height: 4px; border-radius: 99px; background: rgba(255, 255, 255, 0.07); overflow: hidden; }
    .progress i { display: block; height: 100%; background: linear-gradient(90deg, #b8913f, var(--op-gold), #f1dca6); border-radius: inherit; transition: width 0.25s ease; }
    .progress.indeterminate { height: 5px; background: linear-gradient(90deg, rgba(212, 175, 106, 0.3), rgba(212, 175, 106, 0.55), rgba(212, 175, 106, 0.3)); box-shadow: 0 0 12px rgba(212, 175, 106, 0.25); }
    .progress.indeterminate i { width: 45%; animation: slide 1.3s ease-in-out infinite; }
    @keyframes slide { 0% { transform: translateX(-100%); } 100% { transform: translateX(260%); } }
    .status { display: flex; align-items: center; gap: 6px; color: var(--op-muted); font-size: 12.5px; }
    .actions { display: flex; justify-content: flex-end; gap: 8px; flex-wrap: wrap; }
    button.primary, button.ghost {
      all: unset; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 8px;
      min-height: 40px; padding: 0 16px; border-radius: 11px; font-weight: 600; font-size: 13.5px;
      transition: filter 0.18s, opacity 0.18s, transform 0.12s;
    }
    button.primary { color: #17130b; background: linear-gradient(180deg, #e9cf94, var(--op-gold) 55%, #b8913f); box-shadow: 0 8px 22px rgba(212, 175, 106, 0.25); }
    button.primary:hover:not([disabled]) { filter: brightness(1.06); }
    button.primary:active:not([disabled]) { transform: translateY(1px); }
    button.ghost { color: var(--op-text); background: rgba(255, 255, 255, 0.05); border: 1px solid var(--op-stroke-strong); }
    button[disabled] { opacity: 0.45; cursor: default; box-shadow: none; }
    .spin { display: inline-flex; animation: spin 1s linear infinite; }
    @keyframes spin { to { transform: rotate(360deg); } }
    textarea {
      box-sizing: border-box; width: 100%; resize: vertical; min-height: 84px; padding: 12px 14px; border-radius: 12px;
      background: rgba(0, 0, 0, 0.3); color: var(--op-text); border: 1px solid var(--op-stroke-strong); font: inherit;
    }
    textarea::placeholder { color: rgba(244, 241, 234, 0.35); }
    .chips { display: flex; flex-wrap: wrap; gap: 8px; }
    .chip {
      all: unset; cursor: pointer; padding: 7px 12px; border-radius: 99px; font-size: 12.5px; font-weight: 500; min-height: 20px;
      border: 1px solid var(--op-stroke-strong); color: rgba(244, 241, 234, 0.78); background: rgba(255, 255, 255, 0.03);
      transition: all 0.18s;
    }
    .chip:hover { color: var(--op-text); }
    .chip[disabled] { opacity: 0.75; }
    .chip.on { color: var(--op-gold); border-color: rgba(212, 175, 106, 0.5); background: var(--op-gold-soft); }
    .result { display: flex; flex-direction: column; gap: 8px; }
    .result img { width: 100%; max-height: 260px; object-fit: contain; border-radius: 12px; background: rgba(0, 0, 0, 0.3); }
    .section { border-top: 1px solid var(--op-stroke); padding-top: 12px; display: flex; flex-direction: column; gap: 10px; }
    .section-head { display: flex; align-items: center; justify-content: space-between; color: var(--op-muted); font-size: 12px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; }
    button.icon { all: unset; cursor: pointer; width: 30px; height: 30px; display: grid; place-items: center; border-radius: 8px; color: var(--op-muted); }
    button.icon:hover { color: var(--op-text); background: rgba(255, 255, 255, 0.06); }
    .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(96px, 1fr)); gap: 8px; }
    .tile {
      all: unset; cursor: pointer; aspect-ratio: 1; border-radius: 10px; overflow: hidden;
      border: 1px solid var(--op-stroke); background: rgba(255, 255, 255, 0.03); transition: transform 0.15s, border-color 0.15s;
    }
    .tile:hover { transform: translateY(-2px); border-color: rgba(212, 175, 106, 0.55); }
    .tile img { width: 100%; height: 100%; object-fit: cover; display: block; }
    .skeleton { cursor: default; background: linear-gradient(90deg, rgba(255,255,255,0.03), rgba(255,255,255,0.08), rgba(255,255,255,0.03)); background-size: 200% 100%; animation: shimmer 1.4s infinite; }
    @keyframes shimmer { to { background-position: -200% 0; } }
    .empty { color: var(--op-muted); font-size: 13px; padding: 14px; text-align: center; border-radius: 12px; background: rgba(255, 255, 255, 0.02); border: 1px dashed var(--op-stroke); }
    @media (max-width: 480px) {
      .panel { padding: 14px; border-radius: 16px; }
      header { align-items: flex-start; }
      .tabs { width: 100%; }
      .tabs button { flex: 1; justify-content: center; }
      .actions button.primary { flex: 1; }
      .grid { grid-template-columns: repeat(3, 1fr); }
    }
    @media (prefers-reduced-motion: reduce) {
      .progress.indeterminate i, .spin, .skeleton { animation: none; }
    }
  `;
}

declare global {
  interface HTMLElementTagNameMap {
    "office-asset-picker": OfficeAssetPicker;
  }
}
