/**
 * "Change photo" sheet for a group chat: upload (file picker / phone camera /
 * library), crop to a circle (drag to move, slider to zoom), pick an agent's
 * avatar, or remove the photo (back to the member collage). The crop is
 * encoded in the browser to a ~512px WebP; the gateway re-validates and
 * re-encodes it (no SVG).
 */
import { LitElement, css, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";

import { icons } from "../../icons";
import type { GatewayAgentRow } from "../../types";
import { resolveBrandLogoUrl } from "../../controllers/app-branding";
import {
  clearGroupPhoto,
  cropRect,
  encodeCroppedPhoto,
  GROUP_PHOTO_ACCEPT,
  groupPhotoErrorText,
  groupPhotoUrl,
  loadImageUrl,
  loadPickedImage,
  setGroupPhoto,
  type CropState,
} from "../../chat/group-photo-store";

type Client = { request<T = unknown>(method: string, params?: unknown): Promise<T> };
const PREVIEW = 232;

@customElement("ib-group-photo-dialog")
export class GroupPhotoDialog extends LitElement {
  @property({ attribute: false }) client: Client | null = null;
  @property() groupKey = "";
  @property() groupTitle = "";
  @property({ attribute: false }) agents: GatewayAgentRow[] = [];
  @property({ attribute: false }) members: Array<{ id: string; name: string }> = [];
  @property() defaultAgentId: string | null = null;

  @state() private img: HTMLImageElement | null = null;
  @state() private crop: CropState = { scale: 1, dx: 0, dy: 0 };
  @state() private picking = false;
  @state() private busy = false;
  @state() private error: string | null = null;
  private drag: { x: number; y: number; dx: number; dy: number } | null = null;

  private close() {
    this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
  }

  private async pickFile(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    this.error = null;
    try {
      this.img = await loadPickedImage(file);
      this.crop = { scale: 1, dx: 0, dy: 0 };
      this.picking = false;
    } catch (err) {
      this.error = (err as Error).message;
    }
  }

  private async pickAgent(url: string) {
    this.error = null;
    try {
      this.img = await loadImageUrl(url);
      this.crop = { scale: 1, dx: 0, dy: 0 };
      this.picking = false;
    } catch (err) {
      this.error = (err as Error).message;
    }
  }

  private async save() {
    if (!this.client || !this.img) return;
    this.busy = true;
    this.error = null;
    try {
      const dataUrl = await encodeCroppedPhoto(this.img, this.crop);
      await setGroupPhoto(this.client, this.groupKey, dataUrl);
      this.close();
    } catch (err) {
      this.error = /tainted|SecurityError/i.test(String(err))
        ? "That avatar can't be used as a photo (it's hosted elsewhere). Upload it instead."
        : groupPhotoErrorText(err);
    } finally {
      this.busy = false;
    }
  }

  private async removePhoto() {
    if (!this.client) return;
    this.busy = true;
    this.error = null;
    try {
      await clearGroupPhoto(this.client, this.groupKey);
      this.close();
    } catch (err) {
      this.error = groupPhotoErrorText(err);
    } finally {
      this.busy = false;
    }
  }

  private onPointerDown(e: PointerEvent) {
    if (!this.img) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    this.drag = { x: e.clientX, y: e.clientY, dx: this.crop.dx, dy: this.crop.dy };
  }

  private onPointerMove(e: PointerEvent) {
    if (!this.drag || !this.img) return;
    const d = this.drag;
    const r = cropRect(this.img.naturalWidth, this.img.naturalHeight, PREVIEW, {
      ...this.crop,
      dx: d.dx + (e.clientX - d.x) / PREVIEW,
      dy: d.dy + (e.clientY - d.y) / PREVIEW,
    });
    // Store the clamped offset so the drag never "sticks" past the edge.
    const base = cropRect(this.img.naturalWidth, this.img.naturalHeight, PREVIEW, { ...this.crop, dx: 0, dy: 0 });
    this.crop = { ...this.crop, dx: (r.x - base.x) / PREVIEW, dy: (r.y - base.y) / PREVIEW };
  }

  private renderPreview() {
    const current = groupPhotoUrl(this.groupKey);
    if (this.img) {
      const r = cropRect(this.img.naturalWidth, this.img.naturalHeight, PREVIEW, this.crop);
      return html`<div
        class="crop"
        data-testid="group-photo-crop"
        @pointerdown=${(e: PointerEvent) => this.onPointerDown(e)}
        @pointermove=${(e: PointerEvent) => this.onPointerMove(e)}
        @pointerup=${() => (this.drag = null)}
        @pointercancel=${() => (this.drag = null)}
      >
        <img src=${this.img.src} alt="" draggable="false" style="left:${r.x}px;top:${r.y}px;width:${r.w}px;height:${r.h}px" />
        <span class="mask" aria-hidden="true"></span>
      </div>
      <label class="zoom">
        <span>${icons.image}</span>
        <input
          type="range"
          min="1"
          max="3"
          step="0.01"
          aria-label="Zoom"
          .value=${String(this.crop.scale)}
          @input=${(e: Event) => (this.crop = { ...this.crop, scale: Number((e.target as HTMLInputElement).value) })}
        />
      </label>
      <p class="hint">Drag to move · slide to zoom</p>`;
    }
    return html`<div class="crop crop--static">
      ${current
        ? html`<img class="current" src=${current} alt="Current group photo" />`
        : html`<span class="empty">${icons.users}<span>No photo — the chat shows its members</span></span>`}
    </div>`;
  }

  private renderAgentPicker() {
    const seen = new Set<string>();
    const opts: Array<{ id: string; name: string; url: string }> = [];
    const order = [...this.members.map((m) => m.id), ...this.agents.map((a) => a.id)];
    for (const id of order) {
      if (seen.has(id)) continue;
      seen.add(id);
      const a = this.agents.find((x) => x.id === id);
      const name = this.members.find((m) => m.id === id)?.name ?? a?.identity?.name ?? a?.name ?? id;
      const url = a?.identity?.avatarUrl ?? (id === this.defaultAgentId ? resolveBrandLogoUrl() : null);
      if (url && !/\.svg(\?|$)|^data:image\/svg/i.test(url)) opts.push({ id, name, url });
    }
    return html`<div class="pick" role="listbox" aria-label="Agent avatars">
      ${opts.length
        ? opts.map(
            (o) => html`<button class="pick-item" role="option" type="button" title=${o.name} @click=${() => void this.pickAgent(o.url)}>
              <img src=${o.url} alt="" /><span>${o.name}</span>
            </button>`,
          )
        : html`<p class="hint">None of your agents has a picture yet.</p>`}
    </div>`;
  }

  render() {
    const hasPhoto = Boolean(groupPhotoUrl(this.groupKey));
    const coarse = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
    return html`<div class="scrim" @click=${(e: Event) => e.target === e.currentTarget && this.close()}>
      <div class="sheet" role="dialog" aria-modal="true" aria-label="Group photo" data-testid="group-photo-dialog">
        <header>
          <h2>Group photo</h2>
          <button class="x" type="button" aria-label="Close" @click=${() => this.close()}>${icons.x}</button>
        </header>
        ${this.renderPreview()}
        <div class="actions">
          <label class="btn">
            ${icons.upload}<span>${coarse ? "Library" : "Upload"}</span>
            <input type="file" accept=${GROUP_PHOTO_ACCEPT} data-testid="group-photo-file" @change=${(e: Event) => void this.pickFile(e)} />
          </label>
          ${coarse
            ? html`<label class="btn">
                ${icons.camera}<span>Camera</span>
                <input type="file" accept="image/*" capture="environment" @change=${(e: Event) => void this.pickFile(e)} />
              </label>`
            : nothing}
          <button class="btn ${this.picking ? "btn--on" : ""}" type="button" @click=${() => (this.picking = !this.picking)}>
            ${icons.users}<span>Agent avatars</span>
          </button>
        </div>
        ${this.picking ? this.renderAgentPicker() : nothing}
        <p class="hint small">PNG, JPEG or WebP up to 15 MB. Saved as a 512 px square.</p>
        ${this.error ? html`<p class="err" role="alert">${this.error}</p>` : nothing}
        <footer>
          ${hasPhoto && !this.img
            ? html`<button class="btn btn--danger" type="button" ?disabled=${this.busy} data-testid="group-photo-remove" @click=${() => void this.removePhoto()}>${icons.trash}<span>Remove photo</span></button>`
            : html`<span></span>`}
          <span class="grow"></span>
          <button class="btn" type="button" @click=${() => this.close()}>Cancel</button>
          <button class="btn btn--primary" type="button" data-testid="group-photo-save" ?disabled=${!this.img || this.busy} @click=${() => void this.save()}>
            ${this.busy ? "Saving…" : "Save photo"}
          </button>
        </footer>
      </div>
    </div>`;
  }

  static styles = css`
    :host {
      position: fixed;
      inset: 0;
      z-index: 1000;
    }
    .scrim {
      position: absolute;
      inset: 0;
      background: rgba(0, 0, 0, 0.6);
      display: grid;
      place-items: center;
      padding: 16px;
    }
    .sheet {
      width: min(420px, 100%);
      max-height: calc(100dvh - 32px);
      overflow: auto;
      box-sizing: border-box;
      background: var(--bg-elevated, #15171b);
      color: var(--text, #e8e8e8);
      border: 1px solid color-mix(in srgb, var(--accent, #d4af37) 30%, transparent);
      border-radius: 16px;
      padding: 16px;
      box-shadow: 0 20px 60px rgba(0, 0, 0, 0.5);
      font-family: var(--font-sans, system-ui, sans-serif);
    }
    header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 12px;
    }
    h2 {
      margin: 0;
      font-size: 16px;
      font-weight: 650;
    }
    .x {
      background: none;
      border: 0;
      color: var(--muted, #9aa0aa);
      width: 36px;
      height: 36px;
      border-radius: 10px;
      cursor: pointer;
      display: grid;
      place-items: center;
    }
    .crop {
      position: relative;
      width: ${PREVIEW}px;
      height: ${PREVIEW}px;
      margin: 0 auto;
      border-radius: 14px;
      overflow: hidden;
      background: #0b0c0e;
      touch-action: none;
      cursor: grab;
    }
    .crop--static {
      cursor: default;
      display: grid;
      place-items: center;
    }
    .crop img {
      position: absolute;
      user-select: none;
      pointer-events: none;
    }
    .crop img.current {
      position: static;
      width: 100%;
      height: 100%;
      object-fit: cover;
      border-radius: 50%;
    }
    .mask {
      position: absolute;
      inset: 0;
      pointer-events: none;
      background: radial-gradient(circle at center, transparent 0 calc(50% - 1px), rgba(0, 0, 0, 0.55) 50%);
      box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.06);
    }
    .mask::after {
      content: "";
      position: absolute;
      inset: 0;
      border-radius: 50%;
      border: 1.5px solid color-mix(in srgb, var(--accent, #d4af37) 80%, transparent);
    }
    .empty {
      display: grid;
      justify-items: center;
      gap: 8px;
      color: var(--muted, #9aa0aa);
      font-size: 12.5px;
      text-align: center;
      padding: 0 24px;
    }
    .empty svg {
      width: 32px;
      height: 32px;
      color: var(--accent, #d4af37);
    }
    .zoom {
      display: flex;
      align-items: center;
      gap: 8px;
      width: ${PREVIEW}px;
      margin: 10px auto 0;
      color: var(--muted, #9aa0aa);
    }
    .zoom input {
      flex: 1;
      accent-color: var(--accent, #d4af37);
    }
    .hint {
      margin: 6px 0 0;
      text-align: center;
      font-size: 12px;
      color: var(--muted, #9aa0aa);
    }
    .hint.small {
      font-size: 11px;
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      justify-content: center;
      margin-top: 14px;
    }
    .btn {
      position: relative;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-height: 40px;
      padding: 0 14px;
      border-radius: 10px;
      border: 1px solid var(--border, rgba(255, 255, 255, 0.12));
      background: color-mix(in srgb, var(--text, #e8e8e8) 5%, transparent);
      color: var(--text, #e8e8e8);
      font: inherit;
      font-size: 13px;
      cursor: pointer;
    }
    .btn input[type="file"] {
      position: absolute;
      inset: 0;
      opacity: 0;
      cursor: pointer;
    }
    .btn--on {
      border-color: var(--accent, #d4af37);
      color: var(--accent, #d4af37);
    }
    .btn--primary {
      background: var(--accent, #d4af37);
      border-color: var(--accent, #d4af37);
      color: #14110a;
      font-weight: 650;
    }
    .btn--primary[disabled] {
      opacity: 0.5;
      cursor: default;
    }
    .btn--danger {
      color: var(--danger, #e5484d);
    }
    .pick {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(76px, 1fr));
      gap: 8px;
      margin-top: 12px;
    }
    .pick-item {
      display: grid;
      justify-items: center;
      gap: 4px;
      background: none;
      border: 1px solid transparent;
      border-radius: 10px;
      padding: 6px 4px;
      color: var(--text, #e8e8e8);
      font: inherit;
      font-size: 11px;
      cursor: pointer;
      min-height: 44px;
    }
    .pick-item:hover,
    .pick-item:focus-visible {
      border-color: color-mix(in srgb, var(--accent, #d4af37) 60%, transparent);
    }
    .pick-item img {
      width: 44px;
      height: 44px;
      border-radius: 50%;
      object-fit: cover;
      background: #0b0c0e;
    }
    .pick-item span {
      max-width: 100%;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .err {
      margin: 10px 0 0;
      color: var(--danger, #e5484d);
      font-size: 12.5px;
      text-align: center;
    }
    footer {
      display: flex;
      gap: 8px;
      align-items: center;
      margin-top: 16px;
    }
    .grow {
      flex: 1;
    }
    @media (max-width: 420px) {
      .sheet {
        padding: 14px;
      }
      footer .btn--danger span {
        display: none;
      }
    }
  `;
}

declare global {
  interface HTMLElementTagNameMap {
    "ib-group-photo-dialog": GroupPhotoDialog;
  }
}
