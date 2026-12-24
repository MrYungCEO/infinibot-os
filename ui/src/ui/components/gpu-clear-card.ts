/**
 * Clear GPU — the action behind "not enough VRAM".
 *
 *   <gpu-clear-card .message=${errorText}>           error card (chat / workspace / editor)
 *   <gpu-clear-card variant="panel">                 usage bar + list + Clear GPU (Local Models hub)
 *   <gpu-clear-card variant="popover">               compact list with per-item Stop (top-bar chip)
 *   <gpu-clear-host>                                 floating card for a turn parked on a VRAM shortfall
 *
 * Talks to `localRuntimes.gpu.list` / `localRuntimes.gpu.clear`. The gateway
 * decides what is safe (never the desktop, the gateway, a reserved run);
 * this component only shows the verdict and asks for explicit confirmation
 * before an unknown process is stopped.
 */

import { LitElement, css, html, nothing, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { icons } from "../icons";
import { getLocalRuntimesState, localRequest } from "../local-runtimes/store";

export type GpuHolderRow = {
  key: string;
  pid: number;
  name: string;
  label: string;
  kind: string;
  kindLabel: string;
  mb: number;
  protected: boolean;
  protectedReason?: string;
  locked: boolean;
  lockedBy?: string;
  lockedUntil?: number;
  clearable: boolean;
  needsConfirm: boolean;
  runtimeId?: string;
};

export type GpuSnapshotView = {
  gpu: { name: string; totalMb: number; usedMb: number; freeMb: number } | null;
  holders: GpuHolderRow[];
  reserved: { owner: string; reason?: string; until?: number } | null;
  need: { needMb: number; shortfallMb: number } | null;
};

type ClearResponse = {
  ok: boolean;
  message: string;
  cleared: Array<{ label: string; ok: boolean; error?: string }>;
  skipped: Array<{ label: string; reason: string }>;
  freeMbBefore: number | null;
  freeMbAfter: number | null;
  reserved?: { owner: string; until?: number } | null;
  retry?: { ok: boolean; error?: string };
};

export const GPU_SHORTFALL_EVENT = "ib-gpu-shortfall";
export const GPU_CLEARED_EVENT = "ib-gpu-cleared";

/** The gateway's VRAM-refusal text (src/local-runtimes/manager.ts). */
export function isVramError(text: string | null | undefined): boolean {
  return typeof text === "string" && /not enough VRAM/i.test(text);
}

/** `Couldn't start X: not enough VRAM: needs ~24576 MiB, at most 24225 MiB can be free (...)`. */
export function parseVramError(text: string): {
  label?: string;
  needMb?: number;
  reachMb?: number;
} {
  const label = text.match(/Couldn't start (.+?): not enough VRAM/i)?.[1];
  const need = text.match(/needs ~(\d+)\s*MiB/i)?.[1];
  const reach = text.match(/at most (\d+)\s*MiB/i)?.[1];
  return {
    label,
    needMb: need ? Number(need) : undefined,
    reachMb: reach ? Number(reach) : undefined,
  };
}

function runtimeForLabel(label: string | undefined): string | undefined {
  if (!label) return undefined;
  const rows = getLocalRuntimesState().status?.runtimes ?? [];
  return rows.find((r) => r.label === label || label.includes(r.label))?.id;
}

export function fmtMib(mb: number): string {
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`;
}

const KIND_ICON: Record<string, TemplateResult> = {
  "infinibot-runtime": icons.server,
  ollama: icons.layers,
  comfyui: icons.image,
  "voice-stt": icons.mic,
  "voice-tts": icons.volumeUp,
  gateway: icons.shieldCheck,
  desktop: icons.monitor,
  other: icons.activity,
};

const STYLES = css`
  :host {
    display: block;
    color: #f4f1ea;
    font-size: 12.5px;
    line-height: 1.45;
  }
  :host([variant="popover"]) {
    min-width: 300px;
  }
  .card {
    border: 1px solid rgba(212, 175, 55, 0.34);
    border-radius: 14px;
    background: linear-gradient(180deg, #18160f, #0d0c09);
    padding: 14px 16px;
    display: grid;
    gap: 11px;
    box-shadow: 0 14px 38px rgba(0, 0, 0, 0.45);
  }
  :host([variant="popover"]) .card {
    padding: 11px 12px;
    gap: 9px;
  }
  .head {
    display: flex;
    gap: 10px;
    align-items: flex-start;
  }
  .head .ic {
    width: 28px;
    height: 28px;
    border-radius: 8px;
    display: grid;
    place-items: center;
    color: #d4af37;
    background: rgba(212, 175, 55, 0.1);
    border: 1px solid rgba(212, 175, 55, 0.3);
    flex: none;
  }
  .head .ic svg {
    width: 16px;
    height: 16px;
  }
  h4 {
    margin: 0;
    font-size: 13.5px;
    color: #f7e7a6;
    font-weight: 700;
  }
  .sub {
    margin: 2px 0 0;
    color: rgba(244, 241, 234, 0.7);
    font-size: 12px;
  }
  .bar {
    height: 8px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.07);
    overflow: hidden;
    display: flex;
  }
  .bar i {
    display: block;
    height: 100%;
    background: linear-gradient(90deg, #8a6d1d, #d4af37);
  }
  .bar i.need {
    background: repeating-linear-gradient(45deg, rgba(251, 113, 133, 0.7), rgba(251, 113, 133, 0.7) 4px, transparent 4px, transparent 8px);
  }
  .barlbl {
    display: flex;
    justify-content: space-between;
    color: rgba(244, 241, 234, 0.62);
    font-size: 11px;
    font-variant-numeric: tabular-nums;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 5px;
  }
  li.row {
    display: grid;
    grid-template-columns: auto 1fr auto auto;
    gap: 9px;
    align-items: center;
    padding: 7px 9px;
    border-radius: 9px;
    border: 1px solid rgba(255, 255, 255, 0.07);
    background: rgba(255, 255, 255, 0.025);
  }
  li.row.off {
    opacity: 0.62;
  }
  .rowic {
    width: 18px;
    height: 18px;
    color: #d4af37;
  }
  .rowic svg {
    width: 16px;
    height: 16px;
  }
  .nm {
    min-width: 0;
  }
  .nm b {
    display: block;
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .nm small {
    color: rgba(244, 241, 234, 0.55);
    font-size: 11px;
  }
  .nm .why {
    display: flex;
    gap: 4px;
    align-items: center;
    color: rgba(212, 175, 55, 0.85);
  }
  .nm .why svg {
    width: 11px;
    height: 11px;
  }
  .mb {
    font-variant-numeric: tabular-nums;
    color: #f7e7a6;
    font-weight: 600;
  }
  .row input[type="checkbox"] {
    accent-color: #d4af37;
    width: 15px;
    height: 15px;
  }
  .btns {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  button {
    font: inherit;
    cursor: pointer;
    border-radius: 999px;
    padding: 7px 14px;
    font-size: 12px;
    font-weight: 700;
    display: inline-flex;
    gap: 6px;
    align-items: center;
    border: 1px solid rgba(212, 175, 55, 0.5);
    background: transparent;
    color: #d4af37;
  }
  button svg {
    width: 14px;
    height: 14px;
  }
  button.primary {
    background: linear-gradient(180deg, #e6c458, #c9a227);
    color: #14110a;
    border-color: transparent;
  }
  button:disabled {
    opacity: 0.5;
    cursor: progress;
  }
  button.mini {
    padding: 3px 10px;
    font-size: 11px;
  }
  button.danger {
    border-color: rgba(251, 113, 133, 0.6);
    color: #fda4af;
  }
  .note {
    margin: 0;
    padding: 8px 10px;
    border-radius: 9px;
    font-size: 11.5px;
    border: 1px solid rgba(212, 175, 55, 0.25);
    background: rgba(212, 175, 55, 0.06);
    color: rgba(247, 231, 166, 0.92);
  }
  .note.bad {
    border-color: rgba(251, 113, 133, 0.35);
    background: rgba(251, 113, 133, 0.07);
    color: #fda4af;
  }
  .note.ok {
    border-color: rgba(110, 231, 183, 0.35);
    background: rgba(110, 231, 183, 0.07);
    color: #a7f3d0;
  }
  .empty {
    color: rgba(244, 241, 234, 0.55);
    font-size: 12px;
  }
`;

@customElement("gpu-clear-card")
export class GpuClearCard extends LitElement {
  /** The gateway's error text: turns this into the error card. */
  @property() message = "";
  @property({ reflect: true }) variant: "error" | "panel" | "popover" = "error";
  /** Registry runtime to start after clearing (resolved from the message when unset). */
  @property({ attribute: "runtime-id" }) runtimeId = "";
  @property() model = "";
  @state() private snap: GpuSnapshotView | null = null;
  @state() private busy = false;
  @state() private choosing = false;
  @state() private picked = new Set<string>();
  @state() private confirmPid: number | null = null;
  @state() private result: ClearResponse | null = null;
  @state() private err = "";
  private timer: ReturnType<typeof setInterval> | null = null;

  static override styles = STYLES;

  override connectedCallback(): void {
    super.connectedCallback();
    void this.load();
    // Panel / popover stay live; the error card refreshes after each action.
    if (this.variant !== "error") this.timer = setInterval(() => void this.load(), 5000);
  }

  override disconnectedCallback(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    super.disconnectedCallback();
  }

  private get rid(): string {
    return this.runtimeId || runtimeForLabel(parseVramError(this.message).label) || "";
  }

  async load(): Promise<void> {
    try {
      const params = this.rid ? { runtimeId: this.rid, model: this.model || undefined } : {};
      this.snap = await localRequest<GpuSnapshotView>("localRuntimes.gpu.list", params);
      this.err = "";
    } catch (e) {
      this.err = e instanceof Error ? e.message : String(e);
    }
  }

  private async clear(params: Record<string, unknown>): Promise<void> {
    this.busy = true;
    this.result = null;
    try {
      const res = await localRequest<ClearResponse>("localRuntimes.gpu.clear", params);
      this.result = res;
      this.choosing = false;
      this.picked = new Set();
      this.confirmPid = null;
      await this.load();
      const retried = res.retry?.ok === true;
      this.dispatchEvent(
        new CustomEvent(GPU_CLEARED_EVENT, {
          bubbles: true,
          composed: true,
          detail: { ok: res.ok, retried, runtimeId: this.rid },
        }),
      );
      window.dispatchEvent(
        new CustomEvent(GPU_CLEARED_EVENT, { detail: { ok: res.ok, retried, runtimeId: this.rid } }),
      );
    } catch (e) {
      this.err = e instanceof Error ? e.message : String(e);
    } finally {
      this.busy = false;
    }
  }

  private clearAndRetry = (): void => {
    const { needMb } = parseVramError(this.message);
    void this.clear({
      ...(this.rid ? { retryRuntimeId: this.rid, model: this.model || undefined } : {}),
      ...(!this.rid && needMb ? { minFreeMb: needMb } : {}),
    });
  };

  private clearChosen = (): void => {
    void this.clear({
      targets: [...this.picked],
      confirmPids: this.confirmPid ? [this.confirmPid] : [],
      ...(this.rid ? { retryRuntimeId: this.rid, model: this.model || undefined } : {}),
    });
  };

  /** Panel button: everything safe that is not an InfiniBot runtime. */
  private clearAllSafe = (): void => {
    const keys = (this.snap?.holders ?? [])
      .filter((h) => h.clearable && h.kind !== "infinibot-runtime")
      .map((h) => h.key);
    if (keys.length) void this.clear({ targets: keys });
  };

  private stopOne(h: GpuHolderRow): void {
    if (h.needsConfirm && this.confirmPid !== h.pid) {
      this.confirmPid = h.pid;
      return;
    }
    void this.clear({ targets: [h.key], confirmPids: h.needsConfirm ? [h.pid] : [] });
  }

  private untilText(ms?: number): string {
    return ms ? ` until ~${new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : "";
  }

  private renderRow(h: GpuHolderRow, mode: "view" | "choose" | "stop") {
    const off = h.protected || h.locked;
    const why = h.locked
      ? `Reserved by ${h.lockedBy}${this.untilText(h.lockedUntil)}`
      : h.protected
        ? (h.protectedReason ?? "Protected")
        : h.needsConfirm
          ? "Unknown process: needs your confirm"
          : "";
    return html`<li class="row ${off ? "off" : ""}" data-gpu-holder=${h.key}>
      <span class="rowic" aria-hidden="true">${KIND_ICON[h.kind] ?? icons.activity}</span>
      <span class="nm"><b title=${h.label}>${h.label}</b>
        <small>${h.kindLabel} · pid ${h.pid}</small>
        ${why ? html`<small class="why">${off ? icons.lock : nothing}${why}</small>` : nothing}</span>
      <span class="mb">${fmtMib(h.mb)}</span>
      ${mode === "choose"
        ? html`<input type="checkbox" .checked=${this.picked.has(h.key)} ?disabled=${off}
            aria-label=${`Stop ${h.label}`}
            @change=${(e: Event) => {
              const next = new Set(this.picked);
              if ((e.target as HTMLInputElement).checked) next.add(h.key);
              else next.delete(h.key);
              this.picked = next;
              if (h.needsConfirm) this.confirmPid = (e.target as HTMLInputElement).checked ? h.pid : null;
            }} />`
        : mode === "stop" && !off
          ? html`<button class="mini ${h.needsConfirm ? "danger" : ""}" ?disabled=${this.busy}
              data-gpu-stop=${h.key} @click=${() => this.stopOne(h)}>
              ${h.needsConfirm && this.confirmPid === h.pid ? "Confirm stop" : "Stop"}</button>`
          : html`<span></span>`}
    </li>`;
  }

  private renderBar() {
    const g = this.snap?.gpu;
    if (!g) return nothing;
    const usedPct = Math.min(100, Math.round((g.usedMb / g.totalMb) * 100));
    const short = this.snap?.need?.shortfallMb ?? 0;
    const needPct = Math.min(100 - usedPct, Math.round((short / g.totalMb) * 100));
    return html`<div>
      <div class="bar" role="img" aria-label=${`GPU memory ${usedPct}% used`}>
        <i style=${`width:${usedPct}%`}></i>${needPct > 0 ? html`<i class="need" style=${`width:${needPct}%`}></i>` : nothing}
      </div>
      <div class="barlbl"><span>${fmtMib(g.usedMb)} used of ${fmtMib(g.totalMb)}</span><span>${fmtMib(g.freeMb)} free</span></div>
    </div>`;
  }

  private renderResult() {
    const r = this.result;
    if (this.err) return html`<p class="note bad">${this.err}</p>`;
    if (!r) return nothing;
    const retryFail = r.retry && !r.retry.ok ? r.retry.error : "";
    return html`<p class="note ${r.ok && !retryFail ? "ok" : "bad"}" data-gpu-result>
      ${r.reserved ? `GPU is reserved by ${r.reserved.owner}${this.untilText(r.reserved.until)}. Nothing was stopped.` : r.message}
      ${r.retry?.ok ? " The model started." : ""}${retryFail ? ` Retry failed: ${retryFail}` : ""}
    </p>`;
  }

  override render() {
    const s = this.snap;
    const holders = s?.holders ?? [];
    const reserved = s?.reserved;
    if (this.variant === "panel" || this.variant === "popover") {
      const popover = this.variant === "popover";
      const clearable = holders.filter((h) => h.clearable && h.kind !== "infinibot-runtime");
      return html`<div class="card" data-gpu-panel>
        <div class="head"><span class="ic">${icons.monitor}</span>
          <div><h4>${s?.gpu?.name ?? "GPU"}</h4>
            <p class="sub">${holders.length ? "What is holding VRAM right now" : "Nothing is holding VRAM"}</p></div></div>
        ${this.renderBar()}
        ${reserved ? html`<p class="note">GPU is reserved by ${reserved.owner}${this.untilText(reserved.until)}. It can't be cleared until that finishes.</p>` : nothing}
        ${holders.length
          ? html`<ul>${holders.map((h) => this.renderRow(h, popover || this.variant === "panel" ? "stop" : "view"))}</ul>`
          : html`<p class="empty">No GPU processes found.</p>`}
        ${this.renderResult()}
        <div class="btns">
          <button class="primary" data-gpu-clear-all ?disabled=${this.busy || !clearable.length || !!reserved}
            @click=${this.clearAllSafe}>${icons.zap}${this.busy ? "Clearing…" : "Clear GPU"}</button>
          <button ?disabled=${this.busy} @click=${() => void this.load()}>${icons.refresh}Refresh</button>
        </div>
      </div>`;
    }

    // error card
    const p = parseVramError(this.message);
    const need = s?.need?.needMb ?? p.needMb;
    const free = s?.gpu?.freeMb;
    const short = s?.need?.shortfallMb;
    const done = this.result?.ok && (this.result.retry?.ok ?? true);
    return html`<div class="card" data-gpu-error-card>
      <div class="head"><span class="ic">${icons.alert}</span>
        <div><h4>${p.label ? `${p.label} can't start: not enough GPU memory` : "Not enough GPU memory"}</h4>
          <p class="sub">${need ? `Needs about ${fmtMib(need)}` : "Needs more VRAM"}${free !== undefined ? `, ${fmtMib(free)} free` : ""}${short ? `, short by ${fmtMib(short)}` : ""}. Other things are using the GPU:</p></div></div>
      ${this.renderBar()}
      ${reserved ? html`<p class="note">GPU is reserved by ${reserved.owner}${this.untilText(reserved.until)}. Clear GPU is disabled until it finishes.</p>` : nothing}
      ${holders.length
        ? html`<ul>${holders.map((h) => this.renderRow(h, this.choosing ? "choose" : "view"))}</ul>`
        : s ? html`<p class="empty">No other GPU processes were found.</p>` : html`<p class="empty">Reading the GPU…</p>`}
      ${this.renderResult()}
      ${done
        ? nothing
        : html`<div class="btns">
            ${this.choosing
              ? html`<button class="primary" data-gpu-stop-chosen ?disabled=${this.busy || !this.picked.size || !!reserved}
                    @click=${this.clearChosen}>${icons.stop}${this.busy ? "Stopping…" : "Stop selected & retry"}</button>
                  <button ?disabled=${this.busy} @click=${() => (this.choosing = false)}>Cancel</button>`
              : html`<button class="primary" data-gpu-clear-retry ?disabled=${this.busy || !!reserved}
                    @click=${this.clearAndRetry}>${icons.zap}${this.busy ? "Clearing…" : "Clear GPU & retry"}</button>
                  <button data-gpu-choose ?disabled=${this.busy || !!reserved}
                    @click=${() => (this.choosing = true)}>${icons.squareCheck}Choose what to stop</button>`}
          </div>`}
    </div>`;
  }
}

/**
 * Floating card for a turn parked on a VRAM shortfall (agent `runtime_status`
 * notice with `gpuShortfall`) or a chat error with the VRAM text. One mount in
 * the app shell covers chat, workspace, video-editor chat and agent runs.
 */
@customElement("gpu-clear-host")
export class GpuClearHost extends LitElement {
  @state() private msg = "";
  @state() private runtimeId = "";
  private hideTimer: ReturnType<typeof setTimeout> | null = null;
  /** Several chips can mount a host; only the first one shows the card. */
  private static live: GpuClearHost[] = [];

  static override styles = css`
    :host {
      position: fixed;
      right: 18px;
      bottom: 18px;
      z-index: 2147483000;
      width: min(440px, calc(100vw - 24px));
      pointer-events: none;
    }
    .wrap {
      pointer-events: auto;
    }
    .x {
      position: absolute;
      top: 8px;
      right: 8px;
      z-index: 1;
      width: 24px;
      height: 24px;
      border-radius: 50%;
      border: 1px solid rgba(212, 175, 55, 0.4);
      background: rgba(11, 10, 8, 0.9);
      color: #d4af37;
      cursor: pointer;
      display: grid;
      place-items: center;
      padding: 0;
    }
    .x svg {
      width: 12px;
      height: 12px;
    }
    @media (max-width: 560px) {
      :host {
        right: 12px;
        left: 12px;
        bottom: 78px;
        width: auto;
      }
    }
  `;

  private onShortfall = (e: Event): void => {
    const d = (e as CustomEvent<{ message?: string; runtimeId?: string }>).detail ?? {};
    if (this.hideTimer) clearTimeout(this.hideTimer);
    this.msg = d.message ?? "Not enough VRAM";
    this.runtimeId = d.runtimeId ?? "";
  };

  private onCleared = (e: Event): void => {
    const d = (e as CustomEvent<{ ok?: boolean }>).detail;
    if (!d?.ok) return;
    this.hideTimer = setTimeout(() => (this.msg = ""), 6000);
  };

  override connectedCallback(): void {
    super.connectedCallback();
    GpuClearHost.live.push(this);
    window.addEventListener(GPU_SHORTFALL_EVENT, this.onShortfall);
    window.addEventListener(GPU_CLEARED_EVENT, this.onCleared);
  }

  override disconnectedCallback(): void {
    GpuClearHost.live = GpuClearHost.live.filter((h) => h !== this);
    window.removeEventListener(GPU_SHORTFALL_EVENT, this.onShortfall);
    window.removeEventListener(GPU_CLEARED_EVENT, this.onCleared);
    super.disconnectedCallback();
  }

  override render() {
    if (!this.msg || GpuClearHost.live[0] !== this) return nothing;
    return html`<div class="wrap" data-gpu-host>
      <button class="x" aria-label="Dismiss" @click=${() => (this.msg = "")}>${icons.x}</button>
      <gpu-clear-card .message=${this.msg} runtime-id=${this.runtimeId}></gpu-clear-card>
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "gpu-clear-card": GpuClearCard;
    "gpu-clear-host": GpuClearHost;
  }
}
